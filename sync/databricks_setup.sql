-- Databricks setup for the food & beverage inventory.
-- Run once with `python sync.py --setup` (or in the SQL editor for a brand-new catalog).
-- Tables created by an older version are upgraded by sync.py itself: it adds missing
-- columns and then re-creates the views, so do not run this file by hand to upgrade.
-- If your workspace cannot create catalogs, set DATABRICKS_CATALOG=workspace
-- (sync.py --setup rewrites the catalog name) or replace `inventory` below.

CREATE CATALOG IF NOT EXISTS inventory;
CREATE SCHEMA IF NOT EXISTS inventory.meta;
CREATE SCHEMA IF NOT EXISTS inventory.bronze;
CREATE SCHEMA IF NOT EXISTS inventory.silver;
CREATE SCHEMA IF NOT EXISTS inventory.gold;

-- One watermark per source table. Only moved forward after a successful merge.
CREATE TABLE IF NOT EXISTS inventory.meta.sync_state (
  source STRING NOT NULL,
  watermark STRING,            -- ISO-8601 UTC of the newest source row merged
  rows_last_run BIGINT,
  updated_at TIMESTAMP
) USING DELTA;

-- Bronze: every distinct row version received from Supabase (append-only history).
CREATE TABLE IF NOT EXISTS inventory.bronze.items_raw (
  id STRING,
  sku STRING,
  name STRING,
  barcode STRING,
  location STRING,
  category STRING,
  unit STRING,
  storage STRING,
  expiry_date DATE,
  allergens STRING,
  supplier STRING,
  quantity INT,
  reorder_point INT,
  version INT,
  updated_at TIMESTAMP,
  deleted_at TIMESTAMP,
  _ingested_at TIMESTAMP
) USING DELTA;

CREATE TABLE IF NOT EXISTS inventory.bronze.movements_raw (
  id STRING,
  item_id STRING,
  delta INT,
  reason STRING,
  device_id STRING,
  created_at TIMESTAMP,
  received_at TIMESTAMP,
  _ingested_at TIMESTAMP
) USING DELTA;

-- Silver: current state, one row per id. Soft-deleted items stay with deleted_at set.
CREATE TABLE IF NOT EXISTS inventory.silver.items (
  id STRING NOT NULL,
  sku STRING,
  name STRING,
  barcode STRING,
  location STRING,
  category STRING,
  unit STRING,
  storage STRING,
  expiry_date DATE,
  allergens STRING,
  supplier STRING,
  quantity INT,
  reorder_point INT,
  version INT,
  updated_at TIMESTAMP,
  deleted_at TIMESTAMP,
  _merged_at TIMESTAMP
) USING DELTA;

CREATE TABLE IF NOT EXISTS inventory.silver.movements (
  id STRING NOT NULL,
  item_id STRING,
  delta INT,
  reason STRING,
  device_id STRING,
  created_at TIMESTAMP,
  received_at TIMESTAMP,
  _merged_at TIMESTAMP
) USING DELTA;

-- Gold: what the dashboard reads.
CREATE OR REPLACE VIEW inventory.gold.current_stock AS
SELECT
  id,
  sku,
  name,
  barcode,
  location,
  category,
  COALESCE(unit, 'each') AS unit,
  COALESCE(storage, 'ambient') AS storage,
  expiry_date,
  datediff(DAY, current_date(), expiry_date) AS days_to_expiry,
  CASE
    WHEN expiry_date IS NULL THEN 'no date'
    WHEN expiry_date < current_date() THEN 'expired'
    WHEN expiry_date <= date_add(current_date(), 7) THEN 'expiring'
    ELSE 'ok'
  END AS expiry_status,
  allergens,
  supplier,
  quantity,
  reorder_point,
  quantity <= reorder_point AS low_stock,
  updated_at
FROM inventory.silver.items
WHERE deleted_at IS NULL;

CREATE OR REPLACE VIEW inventory.gold.movement_summary AS
SELECT
  CAST(created_at AS DATE) AS day,
  reason,
  COUNT(*) AS movements,
  SUM(delta) AS net_units,
  SUM(ABS(delta)) AS units_moved
FROM inventory.silver.movements
GROUP BY CAST(created_at AS DATE), reason;

-- Waste (spoiled, damaged, expired) per day and category, in each item's own unit.
CREATE OR REPLACE VIEW inventory.gold.waste_summary AS
SELECT
  CAST(m.created_at AS DATE) AS day,
  COALESCE(i.category, 'Uncategorised') AS category,
  COUNT(*) AS waste_events,
  SUM(-m.delta) AS units_wasted
FROM inventory.silver.movements m
JOIN inventory.silver.items i ON i.id = m.item_id
WHERE m.reason = 'waste'
GROUP BY CAST(m.created_at AS DATE), COALESCE(i.category, 'Uncategorised');
