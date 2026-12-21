-- Databricks SQL dashboard: "Inventory overview" (food & beverage)
-- `python sync/create_dashboard.py` builds and publishes this dashboard for you. To build it by hand,
-- create one dataset per query below (Dashboards -> Create dashboard -> Data -> Create from SQL),
-- then add the widget noted above each query. Replace `inventory` if you used another catalog.

-- 1) Counters: "Products", "Low stock", "Expired or expiring (7 days)", "Waste events (30 days)"
SELECT
  COUNT(*) AS total_items,
  COUNT_IF(low_stock) AS low_stock_items,
  COUNT_IF(expiry_status IN ('expired', 'expiring')) AS expiring_items,
  (SELECT COALESCE(SUM(waste_events), 0) FROM inventory.gold.waste_summary
    WHERE day >= date_sub(current_date(), 30)) AS waste_events_30d
FROM inventory.gold.current_stock;

-- 2) Table: "Expired and expiring within 7 days"  (use or discount first; FEFO pick list)
SELECT sku, name, category, location, storage, quantity, unit, expiry_date, days_to_expiry, expiry_status
FROM inventory.gold.current_stock
WHERE expiry_status IN ('expired', 'expiring')
ORDER BY expiry_date, name;

-- 3) Bar chart (stacked): "Movements over time"  (x: day, y: units_moved, group by: reason)
--    Reasons: receive, pick, adjust, waste.
SELECT day, reason, movements, units_moved, net_units
FROM inventory.gold.movement_summary
WHERE day >= date_sub(current_date(), 30)
ORDER BY day, reason;

-- 4) Bar chart (horizontal): "Waste by category, last 30 days"  (x: waste_events, y: category)
--    Units differ per product (kg, case, bottle), so compare events across categories and
--    units_wasted only within one product.
SELECT category, SUM(waste_events) AS waste_events, SUM(units_wasted) AS units_wasted
FROM inventory.gold.waste_summary
WHERE day >= date_sub(current_date(), 30)
GROUP BY category
ORDER BY waste_events DESC;

-- 5) Table: "Low stock (reorder)"  (sort by shortfall descending; grouped by supplier for ordering)
SELECT
  name,
  category,
  quantity,
  unit,
  reorder_point,
  reorder_point - quantity AS shortfall,
  supplier
FROM inventory.gold.current_stock
WHERE low_stock
ORDER BY shortfall DESC, name;

-- 6) Bar chart (horizontal): "Top moved products, last 30 days"  (x: units_moved, y: name)
SELECT
  i.sku,
  i.name,
  SUM(ABS(m.delta)) AS units_moved,
  COUNT(*) AS movements
FROM inventory.silver.movements m
JOIN inventory.silver.items i ON i.id = m.item_id
WHERE m.created_at >= date_sub(current_date(), 30)
GROUP BY i.sku, i.name
ORDER BY units_moved DESC
LIMIT 10;

-- 7) Table: "Recent changes (incl. deletes)"  (shows the app's edits arriving)
SELECT
  sku,
  name,
  quantity,
  version,
  updated_at,
  deleted_at,
  CASE WHEN deleted_at IS NOT NULL THEN 'deleted' ELSE 'active' END AS status
FROM inventory.silver.items
ORDER BY updated_at DESC
LIMIT 20;

-- 8) Table: "Allergen register"  (which products carry which allergens)
SELECT name, category, allergens, supplier
FROM inventory.gold.current_stock
WHERE allergens IS NOT NULL
ORDER BY category, name;

-- 9) Counter (small): "Last sync"
SELECT MAX(updated_at) AS last_sync, MAX(watermark) AS newest_source_change
FROM inventory.meta.sync_state;
