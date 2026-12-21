# Tablet Inventory MVP

Build a small, deployable, end-to-end inventory demo for a manager showcase.
Tablet app (offline-capable PWA) -> Supabase (Postgres) -> Databricks (Delta + dashboard).

Work autonomously. Ask me only when blocked on credentials or an account I must create.
Never commit secrets. Use `.env` files (gitignored) and commit only `.env.example`.

## Goal

A manager can open a link on a tablet, scan or search items, add, edit, delete and adjust
stock (also offline), then see the same changes appear in a Databricks dashboard,
including deletions.

## Architecture

```
Tablet PWA (IndexedDB, offline queue)
   |  HTTPS (supabase-js)
Supabase: Auth + Postgres + REST
   |  sync job (Python, incremental by updated_at)
Databricks: bronze -> silver (MERGE, soft deletes) -> gold view -> SQL dashboard
```

## Stack (do not substitute without asking)

- App: React + Vite + TypeScript, PWA via `vite-plugin-pwa`, offline store with Dexie
- Scanning: `BarcodeDetector` API with `@zxing/browser` fallback; manual entry always works
- Backend: Supabase (Auth, Postgres, row-level security)
- Sync: Python 3.11 script using `supabase` and `databricks-sql-connector`
- Analytics: Databricks (Free Edition is fine), Delta tables, one SQL dashboard
- Hosting: Vercel for the PWA. Optional: GitHub Actions cron for the sync job

## Repo layout

```
/app        React PWA
/supabase   schema.sql, seed.sql
/sync       sync.py, requirements.txt, databricks_setup.sql
/docs       DEMO_SCRIPT.md, architecture.md
README.md
```

## Data model (supabase/schema.sql)

```sql
create table items (
  id uuid primary key default gen_random_uuid(),
  sku text unique not null,
  name text not null,
  barcode text,
  location text default 'MAIN',
  quantity integer not null default 0,
  reorder_point integer not null default 10,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table stock_movements (
  id uuid primary key,              -- client-generated, idempotency key
  item_id uuid references items(id),
  delta integer not null,
  reason text,                      -- receive | pick | adjust
  device_id text,
  created_at timestamptz not null default now()
);
```

Requirements:
- Trigger on `items` to set `updated_at = now()` and increment `version` on update.
- Deletes are soft: set `deleted_at`. The app never hard-deletes.
- Quantity changes are sent as deltas and recorded in `stock_movements`; a trigger or RPC
  applies them to `items.quantity`. Inserting the same movement `id` twice must be a no-op.
- Enable RLS on both tables. Authenticated users can read and write. Anonymous cannot.
- `seed.sql`: 40 realistic items (use warehouse or retail products) with varied quantities,
  several below `reorder_point`.

## App requirements (/app)

1. Login with Supabase email and password. Create one demo user.
2. Item list: search by name, SKU or barcode. Low-stock items flagged.
3. Item detail and edit. Add item. Delete item (soft delete, with confirm).
4. Stock adjust with big +/- buttons and a reason. Tablet-first UI: large tap targets,
   works in landscape and portrait.
5. Scan button opens camera, matches barcode to item, or offers to create one.
6. Offline-first: all reads come from IndexedDB. All writes go to local DB plus an outbox
   queue. A sync engine pushes the outbox when online, then pulls changes since the last
   sync token (`updated_at`). Last-write-wins is fine for item fields; quantity uses deltas.
7. Visible sync status badge: Synced / Pending (n) / Offline.
8. Installable PWA (manifest, icons, service worker) that loads while offline.

Keep UI clean and simple. No UI library required; plain CSS is fine.

## Sync job requirements (/sync)

`sync.py` runs on demand and on a schedule:

1. Read the watermark from a Databricks table `inventory.meta.sync_state`.
2. Pull rows from Supabase where `updated_at > watermark` for `items`, and new rows from
   `stock_movements`. Include soft-deleted rows.
3. Append the raw rows to `inventory.bronze.items_raw` and `inventory.bronze.movements_raw`
   with an ingest timestamp.
4. `MERGE INTO inventory.silver.items` on `id`: update when matched and newer, insert when
   not matched, and carry `deleted_at` through.
5. Create gold views:
   - `inventory.gold.current_stock` (non-deleted items, quantity, low_stock flag)
   - `inventory.gold.movement_summary` (movements per day and per reason)
6. Update the watermark only after a successful merge. The job must be idempotent.
7. Config via env vars: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `DATABRICKS_HOST`,
   `DATABRICKS_HTTP_PATH`, `DATABRICKS_TOKEN`.

`databricks_setup.sql` creates the catalog or schema and the tables.

## Dashboard

Build a Databricks SQL dashboard with: total items, units on hand, low-stock table,
movements over time, and top moved items. Export or document the queries in
`/docs/dashboard_queries.sql` so it can be recreated.

## Deployment

- Deploy `/app` to Vercel. Put the Supabase URL and anon key in Vercel env vars.
- Provide the exact commands to deploy and to run the sync, in this README.
- Optional: `.github/workflows/sync.yml` running `sync.py` every 5 minutes, with secrets
  in GitHub Actions secrets.

## Acceptance tests (verify each and report results)

1. Add an item in the app. It shows in Supabase, then in `silver.items` after sync.
2. Adjust stock by -3 offline. Reconnect. The quantity and a movement row appear in
   Supabase and Databricks.
3. Delete an item. It is hidden in the app and absent from `gold.current_stock`, but
   still present in silver with `deleted_at` set.
4. Run `sync.py` twice in a row. No duplicates and no errors.
5. Lighthouse PWA check passes, and the app loads in airplane mode.

## Demo script

Write `/docs/DEMO_SCRIPT.md`, a 10-minute walkthrough:
login -> scan or search -> adjust offline -> reconnect and watch the sync badge ->
run the sync -> open the dashboard and show the same changes -> roadmap
(multi-site, real-time CDC with DMS or Debezium, forecasting, MDM rollout).
Include a fallback plan if Wi-Fi fails.

## Working agreement

- Start by outputting a short plan, then build in this order: schema and seed, app core,
  offline sync, scanning, sync job, dashboard queries, deployment, docs.
- Commit after each milestone with clear messages.
- Add a few tests for the sync engine (outbox ordering, idempotency) and for the merge logic.
- If an account or token is needed (Supabase, Databricks, Vercel), stop and tell me
  exactly what to create and which env var to set.
- Finish by printing: the live app URL, how to run the sync, and any known limits.

## Out of scope

Multi-site, role management beyond logged-in users, real-time CDC, forecasting, native apps.

---

# Runbook

## 1. Supabase (database)

1. Create a project at https://supabase.com (any region near you).
2. SQL Editor: run `supabase/schema.sql`, then `supabase/seed.sql`.
3. Authentication -> Users -> **Add user**: e.g. `demo@inventry.test` with a password, "Auto confirm" on.
4. Project Settings -> API: copy the **Project URL**, the **anon** key and the **service_role** key.

## 2. App (local)

```bash
cd app
cp .env.example .env.local      # fill VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npm install
npm run dev                     # http://localhost:5173
npm test                        # sync engine tests
npm run build && npm run preview   # production build with the service worker
```

## 3. Deploy the app to Vercel

Dashboard: **Add New -> Project**, import this repo, **Root Directory = `app`** (framework Vite is detected),
add env vars `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, **Deploy**.

CLI alternative:

```bash
npm i -g vercel
cd app
vercel link                                   # once; pick or create the project
vercel env add VITE_SUPABASE_URL production
vercel env add VITE_SUPABASE_ANON_KEY production
vercel --prod
```

Then in Supabase -> Authentication -> URL Configuration, set **Site URL** to the Vercel URL.

## 4. Databricks

1. Create a workspace (Databricks Free Edition works).
2. SQL Warehouses -> your warehouse -> **Connection details**: copy *Server hostname* and *HTTP path*.
3. Settings -> Developer -> Access tokens -> **Generate new token**.
4. Create the objects, either by running `sync/databricks_setup.sql` in the SQL editor or with `python sync.py --setup` (below).
   If creating a catalog is not allowed, set `DATABRICKS_CATALOG=workspace`.
5. Dashboard: `python create_dashboard.py` (in `sync/`, same `.env`) creates and publishes "Inventory overview".
   To build it by hand instead, use the queries in `docs/dashboard_queries.sql`.

## 5. Run the sync

```bash
cd sync
python -m venv .venv
. .venv/bin/activate              # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env              # fill in the five values
python sync.py --setup            # first time: create tables, then sync
python sync.py                    # every later run (incremental, idempotent)
python sync.py --full             # optional: re-read everything
```

Tests: `pip install -r requirements-dev.txt && pytest -q`.

## 6. Scheduled sync (GitHub Actions)

Repo -> Settings -> Secrets and variables -> Actions -> **New repository secret** for each of
`SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `DATABRICKS_HOST`, `DATABRICKS_HTTP_PATH`, `DATABRICKS_TOKEN`
(optional variable `DATABRICKS_CATALOG`). `.github/workflows/sync.yml` then runs every 5 minutes;
trigger it by hand from the Actions tab with **Run workflow**.

## Known limits

See `docs/architecture.md#known-limits`. In short: last write wins for item fields, polling instead of
realtime, GitHub cron can start late. Lighthouse 12 and later no longer has a "PWA" category: check
installability in Chrome DevTools -> Application -> Manifest, and offline loading with DevTools -> Network -> Offline.
