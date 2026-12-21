"""Incremental sync: Supabase (Postgres) -> Databricks (bronze -> silver -> gold).

    python sync.py            # incremental run
    python sync.py --setup    # create catalog/schemas/tables/views, then run
    python sync.py --full     # ignore the watermark and re-read everything (still idempotent)

Env: SUPABASE_URL, SUPABASE_SERVICE_KEY, DATABRICKS_HOST, DATABRICKS_HTTP_PATH,
DATABRICKS_TOKEN, optional DATABRICKS_CATALOG (default "inventory").

Idempotency:
  * bronze is merged on (id, version) for items and on id for movements, so
    re-reading the same rows never duplicates them;
  * silver is merged from bronze over the run's time window, so a run that died
    after loading bronze is completed by the next run;
  * the watermark moves only after both silver merges succeed, and each run
    re-reads OVERLAP before the watermark to catch late-committed rows.
"""

from __future__ import annotations

import argparse
import logging
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable

log = logging.getLogger("sync")

OVERLAP = timedelta(minutes=5)
PAGE_SIZE = 1000
MAX_PARAMS = 250  # named parameters per statement; keep statements small
EPOCH = "1970-01-01T00:00:00+00:00"

ITEM_COLS = [
    "id", "sku", "name", "barcode", "location",
    "category", "unit", "storage", "expiry_date", "allergens", "supplier",
    "quantity", "reorder_point", "version", "updated_at", "deleted_at",
]
MOVE_COLS = ["id", "item_id", "delta", "reason", "device_id", "created_at", "received_at"]
TS_COLS = {"updated_at", "deleted_at", "created_at", "received_at"}
INT_COLS = {"quantity", "reorder_point", "version", "delta"}
DATE_COLS = {"expiry_date"}

# Columns added after the first release. Existing Databricks tables get them
# automatically (ensure_schema), so a deployed sync upgrades itself.
ADDED_ITEM_COLS = {
    "category": "STRING",
    "unit": "STRING",
    "storage": "STRING",
    "expiry_date": "DATE",
    "allergens": "STRING",
    "supplier": "STRING",
}

SOURCES = {
    # source name: (supabase table, watermark column, columns)
    "items": ("items", "updated_at", ITEM_COLS),
    "stock_movements": ("stock_movements", "received_at", MOVE_COLS),
}


# --------------------------------------------------------------------------- #
# Pure helpers (unit-tested in tests/test_sync.py)
# --------------------------------------------------------------------------- #

def parse_ts(value: str | None) -> datetime | None:
    if value is None or value == "":
        return None
    v = value.strip().replace(" ", "T", 1).replace("Z", "+00:00")
    # Python 3.11 handles any fraction length; normalise to UTC
    dt = datetime.fromisoformat(v)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="microseconds")


def window_start(watermark: str | None, full: bool = False) -> str | None:
    """Where to start reading: watermark minus the overlap, or None for everything."""
    if full or not watermark:
        return None
    return iso(parse_ts(watermark) - OVERLAP)


def next_watermark(current: str | None, rows: Iterable[dict], column: str) -> str | None:
    """Newest timestamp seen, never moving backwards."""
    best = parse_ts(current) if current else None
    for r in rows:
        ts = parse_ts(r.get(column))
        if ts and (best is None or ts > best):
            best = ts
    return iso(best) if best else None


def normalise(row: dict, cols: list[str]) -> dict:
    out: dict[str, Any] = {}
    for c in cols:
        v = row.get(c)
        if c in TS_COLS:
            ts = parse_ts(v) if isinstance(v, str) else v
            out[c] = iso(ts) if ts else None
        elif c in INT_COLS:
            out[c] = None if v is None else int(v)
        elif c in DATE_COLS:
            out[c] = None if not v else str(v)[:10]  # YYYY-MM-DD
        else:
            out[c] = None if v is None else str(v)
    return out


def chunks(rows: list[dict], cols: list[str]) -> Iterable[list[dict]]:
    size = max(1, MAX_PARAMS // len(cols))
    for i in range(0, len(rows), size):
        yield rows[i : i + size]


def values_clause(rows: list[dict], cols: list[str]) -> tuple[str, dict[str, Any]]:
    """`VALUES (...), (...)` with one named parameter per cell, typed via CAST."""
    params: dict[str, Any] = {}
    tuples = []
    for i, row in enumerate(rows):
        cells = []
        for j, c in enumerate(cols):
            p = f"p{i}_{j}"
            params[p] = row[c]
            if c in TS_COLS:
                cells.append(f"CAST(:{p} AS TIMESTAMP)")
            elif c in INT_COLS:
                cells.append(f"CAST(:{p} AS INT)")
            elif c in DATE_COLS:
                cells.append(f"CAST(:{p} AS DATE)")
            else:
                cells.append(f"CAST(:{p} AS STRING)")
        tuples.append("(" + ", ".join(cells) + ")")
    return "VALUES " + ",\n".join(tuples), params


def bronze_merge_sql(catalog: str, source: str, values_sql: str) -> str:
    if source == "items":
        cols, table, on = ITEM_COLS, "items_raw", "t.id = s.id AND t.version = s.version"
    else:
        cols, table, on = MOVE_COLS, "movements_raw", "t.id = s.id"
    col_list = ", ".join(cols)
    return (
        f"MERGE INTO {catalog}.bronze.{table} AS t\n"
        f"USING (SELECT * FROM ({values_sql}) AS v({col_list})) AS s\n"
        f"ON {on}\n"
        f"WHEN NOT MATCHED THEN INSERT ({col_list}, _ingested_at)\n"
        f"VALUES ({', '.join('s.' + c for c in cols)}, current_timestamp())"
    )


def silver_items_merge_sql(catalog: str) -> str:
    upd = ", ".join(f"{c} = s.{c}" for c in ITEM_COLS if c != "id")
    cols = ", ".join(ITEM_COLS)
    return f"""
MERGE INTO {catalog}.silver.items AS t
USING (
  SELECT {cols} FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY id ORDER BY version DESC, updated_at DESC) AS rn
    FROM {catalog}.bronze.items_raw
    WHERE updated_at >= CAST(:since AS TIMESTAMP)
  ) AS ranked WHERE rn = 1
) AS s
ON t.id = s.id
WHEN MATCHED AND (s.version > t.version OR (s.version = t.version AND s.updated_at > t.updated_at))
  THEN UPDATE SET {upd}, _merged_at = current_timestamp()
WHEN NOT MATCHED
  THEN INSERT ({cols}, _merged_at) VALUES ({', '.join('s.' + c for c in ITEM_COLS)}, current_timestamp())
""".strip()


def silver_movements_merge_sql(catalog: str) -> str:
    cols = ", ".join(MOVE_COLS)
    return f"""
MERGE INTO {catalog}.silver.movements AS t
USING (
  SELECT {cols} FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY id ORDER BY _ingested_at) AS rn
    FROM {catalog}.bronze.movements_raw
    WHERE received_at >= CAST(:since AS TIMESTAMP)
  ) AS ranked WHERE rn = 1
) AS s
ON t.id = s.id
WHEN NOT MATCHED
  THEN INSERT ({cols}, _merged_at) VALUES ({', '.join('s.' + c for c in MOVE_COLS)}, current_timestamp())
""".strip()


def is_view(stmt: str) -> bool:
    return stmt.upper().startswith("CREATE OR REPLACE VIEW")


def missing_columns(existing: Iterable[str]) -> dict[str, str]:
    have = {c.lower() for c in existing}
    return {c: t for c, t in ADDED_ITEM_COLS.items() if c not in have}


def setup_statements(sql_text: str, catalog: str) -> list[str]:
    if catalog != "inventory":
        sql_text = re.sub(r"\binventory\.", f"{catalog}.", sql_text)
        sql_text = re.sub(r"CREATE CATALOG IF NOT EXISTS inventory;", f"CREATE CATALOG IF NOT EXISTS {catalog};", sql_text)
    no_comments = "\n".join(line for line in sql_text.splitlines() if not line.strip().startswith("--"))
    return [s.strip() for s in no_comments.split(";") if s.strip()]


# --------------------------------------------------------------------------- #
# I/O
# --------------------------------------------------------------------------- #

def env(name: str, default: str | None = None) -> str:
    v = os.environ.get(name, default)
    if not v:
        sys.exit(f"Missing environment variable {name} (see sync/.env.example)")
    return v


def load_dotenv() -> None:
    """Minimal .env loader so local runs work without extra packages."""
    path = Path(__file__).with_name(".env")
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def fetch(sb, table: str, column: str, since: str | None) -> list[dict]:
    rows: list[dict] = []
    offset = 0
    while True:
        q = sb.table(table).select("*").order(column).order("id").range(offset, offset + PAGE_SIZE - 1)
        if since:
            q = q.gte(column, since)
        data = q.execute().data or []
        rows.extend(data)
        if len(data) < PAGE_SIZE:
            return rows
        offset += PAGE_SIZE


def read_watermarks(cur, catalog: str) -> dict[str, str | None]:
    cur.execute(f"SELECT source, watermark FROM {catalog}.meta.sync_state")
    found = {r[0]: r[1] for r in cur.fetchall()}
    return {s: found.get(s) for s in SOURCES}


def write_watermark(cur, catalog: str, source: str, watermark: str | None, count: int) -> None:
    cur.execute(
        f"""
MERGE INTO {catalog}.meta.sync_state AS t
USING (SELECT CAST(:source AS STRING) AS source, CAST(:wm AS STRING) AS watermark, CAST(:n AS BIGINT) AS n) AS s
ON t.source = s.source
WHEN MATCHED THEN UPDATE SET watermark = s.watermark, rows_last_run = s.n, updated_at = current_timestamp()
WHEN NOT MATCHED THEN INSERT (source, watermark, rows_last_run, updated_at)
  VALUES (s.source, s.watermark, s.n, current_timestamp())
""",
        {"source": source, "wm": watermark, "n": count},
    )


def table_columns(cur, table: str) -> list[str]:
    cur.execute(f"DESCRIBE TABLE {table}")
    cols = []
    for row in cur.fetchall():
        name = (row[0] or "").strip()
        if not name or name.startswith("#"):  # partition / detail sections follow a blank or '#' row
            break
        cols.append(name)
    return cols


def ensure_schema(cur, catalog: str) -> bool:
    """Add columns introduced after the tables were created. Returns True if anything changed."""
    changed = False
    for table in (f"{catalog}.bronze.items_raw", f"{catalog}.silver.items"):
        for col, typ in missing_columns(table_columns(cur, table)).items():
            log.info("schema: adding %s.%s %s", table, col, typ)
            cur.execute(f"ALTER TABLE {table} ADD COLUMN {col} {typ}")
            changed = True
    return changed


def refresh_views(cur, catalog: str) -> None:
    text = Path(__file__).with_name("databricks_setup.sql").read_text()
    for stmt in setup_statements(text, catalog):
        if is_view(stmt):
            cur.execute(stmt)


def load_bronze(cur, catalog: str, source: str, rows: list[dict], cols: list[str]) -> None:
    norm = [normalise(r, cols) for r in rows]
    for part in chunks(norm, cols):
        values_sql, params = values_clause(part, cols)
        cur.execute(bronze_merge_sql(catalog, source, values_sql), params)


def run(full: bool = False, setup: bool = False) -> dict[str, int]:
    from databricks import sql as dbsql
    from supabase import create_client

    catalog = os.environ.get("DATABRICKS_CATALOG", "inventory")
    sb = create_client(env("SUPABASE_URL"), env("SUPABASE_SERVICE_KEY"))
    conn = dbsql.connect(
        server_hostname=env("DATABRICKS_HOST").replace("https://", "").rstrip("/"),
        http_path=env("DATABRICKS_HTTP_PATH"),
        access_token=env("DATABRICKS_TOKEN"),
    )
    counts: dict[str, int] = {}
    try:
        with conn.cursor() as cur:
            if setup:
                text = Path(__file__).with_name("databricks_setup.sql").read_text()
                for stmt in setup_statements(text, catalog):
                    if not is_view(stmt):  # views last: they need the upgraded columns
                        log.info("setup: %s", stmt.splitlines()[0][:80])
                        cur.execute(stmt)

            # tables created by an older version get the new columns; views follow
            if ensure_schema(cur, catalog) or setup:
                log.info("setup: refreshing gold views")
                refresh_views(cur, catalog)

            marks = read_watermarks(cur, catalog)
            plan = {}
            for source, (table, column, cols) in SOURCES.items():
                since = window_start(marks[source], full)
                rows = fetch(sb, table, column, since)
                log.info("%s: %d rows since %s", source, len(rows), since or "the beginning")
                load_bronze(cur, catalog, source, rows, cols)
                plan[source] = (since, rows, column)
                counts[source] = len(rows)

            # silver from bronze over each window (covers rows loaded by a failed earlier run)
            cur.execute(silver_items_merge_sql(catalog), {"since": plan["items"][0] or EPOCH})
            cur.execute(silver_movements_merge_sql(catalog), {"since": plan["stock_movements"][0] or EPOCH})

            # only now move the watermarks
            for source, (_since, rows, column) in plan.items():
                wm = next_watermark(marks[source], rows, column)
                write_watermark(cur, catalog, source, wm, len(rows))
                log.info("%s: watermark -> %s", source, wm)
    finally:
        conn.close()
    return counts


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--setup", action="store_true", help="create Databricks objects first")
    ap.add_argument("--full", action="store_true", help="ignore the watermark")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    for noisy in ("databricks", "urllib3", "httpx"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    load_dotenv()
    counts = run(full=args.full, setup=args.setup)
    log.info("done: %s", ", ".join(f"{k}={v}" for k, v in counts.items()))


if __name__ == "__main__":
    main()
