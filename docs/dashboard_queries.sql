-- Databricks SQL dashboard: "Inventory overview"
-- Create one dataset per query below (Dashboards -> Create dashboard -> Data -> Create from SQL),
-- then add the widget noted above each query. Replace `inventory` if you used another catalog.

-- 1) Counter: "Total items"  (value: total_items)
SELECT COUNT(*) AS total_items
FROM inventory.gold.current_stock;

-- 2) Counter: "Units on hand"  (value: units_on_hand)
SELECT COALESCE(SUM(quantity), 0) AS units_on_hand
FROM inventory.gold.current_stock;

-- 3) Counter: "Low-stock items"  (value: low_stock_items)
SELECT COUNT(*) AS low_stock_items
FROM inventory.gold.current_stock
WHERE low_stock;

-- 4) Table: "Low stock"  (sort by shortfall descending)
SELECT
  sku,
  name,
  location,
  quantity,
  reorder_point,
  reorder_point - quantity AS shortfall,
  updated_at
FROM inventory.gold.current_stock
WHERE low_stock
ORDER BY shortfall DESC, name;

-- 5) Bar chart (stacked): "Movements over time"  (x: day, y: units_moved, group by: reason)
SELECT day, reason, movements, units_moved, net_units
FROM inventory.gold.movement_summary
WHERE day >= date_sub(current_date(), 30)
ORDER BY day, reason;

-- 6) Bar chart (horizontal): "Top moved items, last 30 days"  (x: units_moved, y: name)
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

-- 8) Counter (small): "Last sync"
SELECT MAX(updated_at) AS last_sync, MAX(watermark) AS newest_source_change
FROM inventory.meta.sync_state;
