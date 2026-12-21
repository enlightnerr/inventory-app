"""Create (or update) and publish the "Inventory overview" dashboard via the Databricks API.

    python create_dashboard.py

Uses DATABRICKS_HOST, DATABRICKS_HTTP_PATH (for the warehouse id), DATABRICKS_TOKEN and
DATABRICKS_CATALOG from the environment or sync/.env. The queries match docs/dashboard_queries.sql.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request

from sync import env, load_dotenv

TITLE = "Inventory overview"


def api(method: str, path: str, body: dict | None = None) -> dict:
    host = env("DATABRICKS_HOST").replace("https://", "").rstrip("/")
    req = urllib.request.Request(
        f"https://{host}{path}",
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {env('DATABRICKS_TOKEN')}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{method} {path} -> {e.code}: {e.read().decode()[:800]}")


def datasets(c: str) -> list[dict]:
    q = {
        "kpis": f"""SELECT COUNT(*) AS total_items,
       COALESCE(SUM(quantity), 0) AS units_on_hand,
       COUNT_IF(low_stock) AS low_stock_items
FROM {c}.gold.current_stock""",
        "low_stock": f"""SELECT sku, name, location, quantity, reorder_point,
       reorder_point - quantity AS shortfall
FROM {c}.gold.current_stock
WHERE low_stock
ORDER BY shortfall DESC, name""",
        "movements": f"""SELECT day, reason, movements, units_moved, net_units
FROM {c}.gold.movement_summary
WHERE day >= date_sub(current_date(), 30)""",
        "top_items": f"""SELECT i.name, SUM(ABS(m.delta)) AS units_moved, COUNT(*) AS movements
FROM {c}.silver.movements m
JOIN {c}.silver.items i ON i.id = m.item_id
WHERE m.created_at >= date_sub(current_date(), 30)
GROUP BY i.name
ORDER BY units_moved DESC
LIMIT 10""",
        "recent": f"""SELECT sku, name, quantity, version, updated_at,
       CASE WHEN deleted_at IS NOT NULL THEN 'deleted' ELSE 'active' END AS status
FROM {c}.silver.items
ORDER BY updated_at DESC
LIMIT 20""",
    }
    names = {
        "kpis": "KPIs",
        "low_stock": "Low stock",
        "movements": "Movements per day",
        "top_items": "Top moved items",
        "recent": "Recent changes",
    }
    return [{"name": k, "displayName": names[k], "queryLines": [v]} for k, v in q.items()]


def fields(*cols: str) -> list[dict]:
    return [{"name": col, "expression": f"`{col}`"} for col in cols]


def widget(name: str, dataset: str, flds: list[dict], spec: dict, pos: tuple[int, int, int, int], disagg=True) -> dict:
    x, y, w, h = pos
    return {
        "widget": {
            "name": name,
            "queries": [{"name": "main_query", "query": {"datasetName": dataset, "fields": flds, "disaggregated": disagg}}],
            "spec": spec,
        },
        "position": {"x": x, "y": y, "width": w, "height": h},
    }


def counter(name: str, col: str, title: str, pos) -> dict:
    return widget(
        name, "kpis", fields(col),
        {"version": 2, "widgetType": "counter", "encodings": {"value": {"fieldName": col, "displayName": title}},
         "frame": {"showTitle": True, "title": title}},
        pos,
    )


def table(name: str, dataset: str, cols: list[tuple[str, str]], title: str, pos) -> dict:
    return widget(
        name, dataset, fields(*[c for c, _ in cols]),
        {"version": 2, "widgetType": "table",
         "encodings": {"columns": [{"fieldName": c, "displayName": d} for c, d in cols]},
         "frame": {"showTitle": True, "title": title}},
        pos,
    )


def layout() -> list[dict]:
    return [
        counter("total_items", "total_items", "Total items", (0, 0, 2, 3)),
        counter("units_on_hand", "units_on_hand", "Units on hand", (2, 0, 2, 3)),
        counter("low_stock_items", "low_stock_items", "Low-stock items", (4, 0, 2, 3)),
        widget(
            "movements_chart", "movements",
            [{"name": "day", "expression": "`day`"},
             {"name": "reason", "expression": "`reason`"},
             {"name": "sum(units_moved)", "expression": "SUM(`units_moved`)"}],
            {"version": 3, "widgetType": "bar",
             "encodings": {
                 "x": {"fieldName": "day", "scale": {"type": "temporal"}, "displayName": "Day"},
                 "y": {"fieldName": "sum(units_moved)", "scale": {"type": "quantitative"}, "displayName": "Units moved"},
                 "color": {"fieldName": "reason", "scale": {"type": "categorical"}, "displayName": "Reason"}},
             "frame": {"showTitle": True, "title": "Movements over time (units, last 30 days)"}},
            (0, 3, 4, 7), disagg=False,
        ),
        widget(
            "top_items_chart", "top_items", fields("name", "units_moved"),
            {"version": 3, "widgetType": "bar",
             "encodings": {
                 "x": {"fieldName": "units_moved", "scale": {"type": "quantitative"}, "displayName": "Units moved"},
                 "y": {"fieldName": "name", "scale": {"type": "categorical", "sort": {"by": "x-reversed"}}, "displayName": "Item"}},
             "frame": {"showTitle": True, "title": "Top moved items (30 days)"}},
            (4, 3, 2, 7),
        ),
        table("low_stock_table", "low_stock",
              [("sku", "SKU"), ("name", "Name"), ("location", "Location"), ("quantity", "On hand"),
               ("reorder_point", "Reorder at"), ("shortfall", "Short by")],
              "Low stock", (0, 10, 3, 8)),
        table("recent_table", "recent",
              [("sku", "SKU"), ("name", "Name"), ("quantity", "Qty"), ("status", "Status"), ("updated_at", "Updated")],
              "Recent changes (incl. deletes)", (3, 10, 3, 8)),
    ]


def main() -> None:
    load_dotenv()
    catalog = os.environ.get("DATABRICKS_CATALOG", "inventory")
    warehouse_id = env("DATABRICKS_HTTP_PATH").rstrip("/").split("/")[-1]
    me = api("GET", "/api/2.0/preview/scim/v2/Me")["userName"]
    serialized = json.dumps({
        "datasets": datasets(catalog),
        "pages": [{"name": "overview", "displayName": "Overview", "layout": layout()}],
    })

    existing = [d for d in api("GET", "/api/2.0/lakeview/dashboards?page_size=100").get("dashboards", [])
                if d.get("display_name") == TITLE]
    if existing:
        dash_id = existing[0]["dashboard_id"]
        api("PATCH", f"/api/2.0/lakeview/dashboards/{dash_id}",
            {"display_name": TITLE, "warehouse_id": warehouse_id, "serialized_dashboard": serialized})
        print(f"updated dashboard {dash_id}")
    else:
        dash_id = api("POST", "/api/2.0/lakeview/dashboards", {
            "display_name": TITLE, "warehouse_id": warehouse_id,
            "serialized_dashboard": serialized, "parent_path": f"/Users/{me}",
        })["dashboard_id"]
        print(f"created dashboard {dash_id}")

    api("POST", f"/api/2.0/lakeview/dashboards/{dash_id}/published",
        {"warehouse_id": warehouse_id, "embed_credentials": True})
    host = env("DATABRICKS_HOST").replace("https://", "").rstrip("/")
    print(f"published: https://{host}/dashboardsv3/{dash_id}/published")


if __name__ == "__main__":
    main()
