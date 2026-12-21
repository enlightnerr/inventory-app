"""Tests for sync.py.

Pure helpers run with plain pytest. The MERGE tests execute the real SQL that
sync.py sends to Databricks against DuckDB (which supports MERGE INTO), with a
few dialect substitutions. Run:  pip install -r requirements-dev.txt && pytest
"""

from __future__ import annotations

import re
import sys
from datetime import timedelta
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import sync  # noqa: E402


# --------------------------------------------------------------------------- #
# pure helpers
# --------------------------------------------------------------------------- #

@pytest.mark.parametrize(
    "raw",
    [
        "2026-12-21T10:00:00.123456+00:00",
        "2026-12-21T10:00:00.123456Z",
        "2026-12-21 10:00:00.123456+00",
        "2026-12-21T11:00:00.123456+01:00",
    ],
)
def test_parse_ts_normalises_to_utc(raw):
    assert sync.iso(sync.parse_ts(raw)) == "2026-12-21T10:00:00.123456+00:00"


def test_window_start():
    assert sync.window_start(None) is None
    assert sync.window_start("2026-12-21T10:00:00+00:00", full=True) is None
    start = sync.parse_ts(sync.window_start("2026-12-21T10:00:00+00:00"))
    assert start == sync.parse_ts("2026-12-21T10:00:00+00:00") - sync.OVERLAP


def test_next_watermark_takes_max_and_never_goes_back():
    rows = [{"updated_at": "2026-12-21T10:00:01Z"}, {"updated_at": "2026-12-21T10:00:03Z"}, {"updated_at": None}]
    assert sync.next_watermark(None, rows, "updated_at") == "2026-12-21T10:00:03.000000+00:00"
    assert sync.next_watermark("2026-12-21T11:00:00Z", rows, "updated_at") == "2026-12-21T11:00:00.000000+00:00"
    assert sync.next_watermark(None, [], "updated_at") is None
    assert sync.next_watermark("2026-12-21T11:00:00Z", [], "updated_at") == "2026-12-21T11:00:00.000000+00:00"


def test_values_clause_and_chunking_respect_param_limit():
    rows = [sync.normalise(item(i), sync.ITEM_COLS) for i in range(100)]
    parts = list(sync.chunks(rows, sync.ITEM_COLS))
    assert sum(len(p) for p in parts) == 100
    for p in parts:
        sql, params = sync.values_clause(p, sync.ITEM_COLS)
        assert len(params) <= sync.MAX_PARAMS
        assert sql.count("(CAST(") == len(p)
        assert f"CAST(:p0_{sync.ITEM_COLS.index('updated_at')} AS TIMESTAMP)" in sql
        assert f"CAST(:p0_{sync.ITEM_COLS.index('expiry_date')} AS DATE)" in sql


def test_setup_statements_rename_catalog():
    text = Path(sync.__file__).with_name("databricks_setup.sql").read_text()
    stmts = sync.setup_statements(text, "workspace")
    assert stmts[0] == "CREATE CATALOG IF NOT EXISTS workspace"
    assert all("inventory." not in s for s in stmts)
    assert any("workspace.gold.current_stock" in s for s in stmts)


# --------------------------------------------------------------------------- #
# MERGE logic on DuckDB
# --------------------------------------------------------------------------- #

duckdb = pytest.importorskip("duckdb")

T0 = sync.parse_ts("2026-12-21T10:00:00Z")


def ts(seconds: int) -> str:
    return sync.iso(T0 + timedelta(seconds=seconds))


def item(
    i: int,
    version: int = 1,
    t: int = 0,
    qty: int = 10,
    deleted: int | None = None,
    name: str | None = None,
    expiry: str | None = None,
    category: str | None = "Dairy",
):
    return {
        "id": f"00000000-0000-0000-0000-{i:012d}",
        "sku": f"SKU-{i}",
        "name": name or f"Item {i}",
        "barcode": None,
        "location": "MAIN",
        "category": category,
        "unit": "each",
        "storage": "chilled",
        "expiry_date": expiry,
        "allergens": "milk",
        "supplier": "Test Supplier",
        "quantity": qty,
        "reorder_point": 5,
        "version": version,
        "updated_at": ts(t),
        "deleted_at": ts(deleted) if deleted is not None else None,
    }


def move(i: int, item_i: int, delta: int, t: int, reason: str | None = None):
    return {
        "id": f"m-{i}",
        "item_id": f"00000000-0000-0000-0000-{item_i:012d}",
        "delta": delta,
        "reason": reason or ("pick" if delta < 0 else "receive"),
        "device_id": "test",
        "created_at": ts(t),
        "received_at": ts(t),
    }


def to_duck(sql: str) -> str:
    sql = re.sub(r":(\w+)", r"$\1", sql)
    sql = sql.replace("current_timestamp()", "now()")
    sql = sql.replace("USING DELTA", "")
    sql = sql.replace("DESCRIBE TABLE", "DESCRIBE")
    sql = sql.replace("datediff(DAY,", "datediff('day',")
    sql = re.sub(r"date_add\(current_date\(\), (\d+)\)", r"(current_date + \1)", sql)
    sql = sql.replace("current_date()", "current_date")
    # DuckDB TIMESTAMP has no zone; feed it UTC wall time
    return sql.replace("AS TIMESTAMP)", "AS TIMESTAMPTZ)::TIMESTAMP")


class DuckCursor:
    def __init__(self, con):
        self.con = con

    def execute(self, sql, params=None):
        self.con.execute(to_duck(sql), params or {})

    def fetchall(self):
        return self.con.fetchall()


@pytest.fixture
def cur():
    con = duckdb.connect()
    con.execute("SET TimeZone = 'UTC'")
    con.execute("ATTACH ':memory:' AS inventory")
    text = Path(sync.__file__).with_name("databricks_setup.sql").read_text()
    for stmt in sync.setup_statements(text, "inventory"):
        if stmt.startswith("CREATE CATALOG"):
            continue
        con.execute(to_duck(stmt))
    return DuckCursor(con)


def run_once(cur, items, moves, since=None):
    """The same sequence sync.run() performs, minus the Supabase fetch."""
    sync.load_bronze(cur, "inventory", "items", items, sync.ITEM_COLS)
    sync.load_bronze(cur, "inventory", "stock_movements", moves, sync.MOVE_COLS)
    cur.execute(sync.silver_items_merge_sql("inventory"), {"since": since or sync.EPOCH})
    cur.execute(sync.silver_movements_merge_sql("inventory"), {"since": since or sync.EPOCH})


def q(cur, sql):
    cur.execute(sql)
    return cur.fetchall()


def test_insert_then_newer_update(cur):
    run_once(cur, [item(1, version=1, t=0, qty=10)], [])
    run_once(cur, [item(1, version=3, t=5, qty=7, name="Renamed")], [])
    assert q(cur, "SELECT name, quantity, version FROM inventory.silver.items") == [("Renamed", 7, 3)]


def test_older_version_never_overwrites(cur):
    run_once(cur, [item(1, version=3, t=5, qty=7)], [])
    run_once(cur, [item(1, version=2, t=3, qty=99)], [])
    assert q(cur, "SELECT quantity, version FROM inventory.silver.items") == [(7, 3)]


def test_batch_with_several_versions_takes_latest(cur):
    run_once(cur, [item(1, version=1, t=0, qty=10), item(1, version=2, t=1, qty=8), item(1, version=4, t=2, qty=5)], [])
    assert q(cur, "SELECT quantity, version FROM inventory.silver.items") == [(5, 4)]
    assert q(cur, "SELECT count(*) FROM inventory.bronze.items_raw") == [(3,)]


def test_soft_delete_is_carried_through(cur):
    run_once(cur, [item(1), item(2)], [])
    run_once(cur, [item(2, version=2, t=10, deleted=10)], [])
    assert q(cur, "SELECT count(*) FROM inventory.silver.items") == [(2,)]
    assert q(cur, "SELECT count(*) FROM inventory.silver.items WHERE deleted_at IS NOT NULL") == [(1,)]
    assert [r[0] for r in q(cur, "SELECT sku FROM inventory.gold.current_stock")] == ["SKU-1"]


def test_running_twice_creates_no_duplicates(cur):
    items = [item(i, qty=i) for i in range(1, 31)]
    moves = [move(i, 1 + i % 5, -1, i) for i in range(50)]
    run_once(cur, items, moves)
    run_once(cur, items, moves)  # overlap window re-reads the same rows
    assert q(cur, "SELECT count(*), count(DISTINCT id) FROM inventory.silver.items") == [(30, 30)]
    assert q(cur, "SELECT count(*), count(DISTINCT id) FROM inventory.silver.movements") == [(50, 50)]
    assert q(cur, "SELECT count(*) FROM inventory.bronze.items_raw") == [(30,)]
    assert q(cur, "SELECT count(*) FROM inventory.bronze.movements_raw") == [(50,)]


def test_low_stock_flag_and_movement_summary(cur):
    run_once(cur, [item(1, qty=3), item(2, qty=50)], [move(1, 1, -2, 0), move(2, 1, 5, 1), move(3, 2, -1, 2)])
    assert sorted(q(cur, "SELECT sku, low_stock FROM inventory.gold.current_stock")) == [("SKU-1", True), ("SKU-2", False)]
    summary = dict((r[0], r[1:]) for r in q(cur, "SELECT reason, movements, units_moved FROM inventory.gold.movement_summary"))
    assert summary == {"pick": (2, 3), "receive": (1, 5)}


def test_next_run_completes_a_run_that_failed_after_bronze(cur):
    # run 1 loads bronze, then "crashes" before the silver merge
    sync.load_bronze(cur, "inventory", "items", [item(1)], sync.ITEM_COLS)
    assert q(cur, "SELECT count(*) FROM inventory.silver.items") == [(0,)]
    # run 2 re-reads the same window (watermark never moved); bronze dedupes, silver catches up
    run_once(cur, [item(1)], [])
    assert q(cur, "SELECT count(*) FROM inventory.silver.items") == [(1,)]
    assert q(cur, "SELECT count(*) FROM inventory.bronze.items_raw") == [(1,)]


def test_watermark_written_and_read(cur):
    sync.write_watermark(cur, "inventory", "items", "2026-12-21T10:00:00.000000+00:00", 3)
    sync.write_watermark(cur, "inventory", "items", "2026-12-21T11:00:00.000000+00:00", 1)
    marks = sync.read_watermarks(cur, "inventory")
    assert marks == {"items": "2026-12-21T11:00:00.000000+00:00", "stock_movements": None}


def days_from_today(n: int) -> str:
    from datetime import date
    return (date.today() + timedelta(days=n)).isoformat()


def test_food_fields_reach_silver_and_expiry_status(cur):
    run_once(
        cur,
        [
            item(1, expiry=days_from_today(-1)),
            item(2, expiry=days_from_today(3)),
            item(3, expiry=days_from_today(60)),
            item(4, expiry=None),
        ],
        [],
    )
    rows = q(cur, "SELECT sku, expiry_status, days_to_expiry FROM inventory.gold.current_stock ORDER BY sku")
    assert rows == [("SKU-1", "expired", -1), ("SKU-2", "expiring", 3), ("SKU-3", "ok", 60), ("SKU-4", "no date", None)]
    assert q(cur, "SELECT DISTINCT category, unit, storage, allergens FROM inventory.silver.items") == [
        ("Dairy", "each", "chilled", "milk")
    ]


def test_waste_summary_by_category(cur):
    run_once(
        cur,
        [item(1, category="Dairy"), item(2, category="Bakery"), item(3, category=None)],
        [
            move(1, 1, -2, 0, "waste"),
            move(2, 1, -3, 1, "waste"),
            move(3, 2, -1, 2, "waste"),
            move(4, 3, -4, 3, "waste"),
            move(5, 1, -9, 4, "pick"),  # not waste
        ],
    )
    rows = sorted(q(cur, "SELECT category, waste_events, units_wasted FROM inventory.gold.waste_summary"))
    assert rows == [("Bakery", 1, 1), ("Dairy", 2, 5), ("Uncategorised", 1, 4)]


def test_ensure_schema_upgrades_tables_from_the_first_release(cur):
    # simulate tables created before the food & beverage columns existed
    for table in ("inventory.bronze.items_raw", "inventory.silver.items"):
        for col in sync.ADDED_ITEM_COLS:
            cur.execute(f"ALTER TABLE {table} DROP COLUMN {col}")
    assert sync.missing_columns(sync.table_columns(cur, "inventory.silver.items")) == sync.ADDED_ITEM_COLS

    assert sync.ensure_schema(cur, "inventory") is True
    sync.refresh_views(cur, "inventory")
    assert sync.ensure_schema(cur, "inventory") is False  # second run: nothing to add

    run_once(cur, [item(1, expiry=days_from_today(2))], [])
    assert q(cur, "SELECT sku, expiry_status FROM inventory.gold.current_stock") == [("SKU-1", "expiring")]
