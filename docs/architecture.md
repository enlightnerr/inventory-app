# Architecture

```
Tablet PWA (React, IndexedDB via Dexie, outbox)        hosted on Vercel
   |  HTTPS, supabase-js, user JWT (anon key + RLS)
Supabase: Auth + Postgres + REST                       system of record
   |  sync.py every 5 min (GitHub Actions) or on demand, service-role key
Databricks: bronze -> silver -> gold views -> SQL dashboard
```

## Where data lives

| Layer | Role | Notes |
|---|---|---|
| Tablet IndexedDB | Cache + outbox | All reads come from here, so the app works offline. Cleared on sign-out. |
| Supabase `items` | Current state, source of truth | Food & beverage fields: category, unit, storage (ambient/chilled/frozen), best-before date, allergens, supplier. `updated_at` and `version` set by triggers. Soft deletes only. |
| Supabase `stock_movements` | Append-only ledger of quantity deltas | Reasons: receive, pick, adjust, waste. Client-generated `id` makes inserts idempotent. |
| Databricks bronze | Every row version received | Merged on `(id, version)` / `id`, so reruns add nothing. |
| Databricks silver | One row per item / movement | `MERGE` keeps the newest version; `deleted_at` carried through. |
| Databricks gold | Views for the dashboard | `current_stock` hides deleted items and adds `days_to_expiry` / `expiry_status`; `movement_summary` per day and reason; `waste_summary` per day and category. |

## Write path (tablet)

1. A user action writes to IndexedDB **and** appends to the `outbox` in one transaction.
2. The UI re-renders from IndexedDB immediately (optimistic).
3. The sync engine pushes the outbox in `seq` order:
   - `item.create`: upsert, ignoring an existing id (safe to resend).
   - `item.update`: only the fields that changed (last write wins per field).
   - `item.delete`: sets `deleted_at`; the server stamps the real time.
   - `movement`: insert with `ON CONFLICT (id) DO NOTHING`; a trigger adds `delta` to `items.quantity` only for rows actually inserted.
4. A network error stops the push and keeps the order. A permanent error (for example a duplicate SKU) moves the entry to a `failed` list shown in the sync badge, so the queue never gets stuck.
5. When the outbox is empty, the engine pulls `items` with `updated_at >= token - 60 s` (the overlap catches late commits). Items that gained a new local change meanwhile are skipped and come back on the next pull.

Triggers in `supabase/schema.sql` guarantee:

- Clients cannot set `quantity` directly; it changes only through movements.
- `updated_at` is always server time, so a tablet's clock cannot break the watermark.
- A deleted item cannot be revived by a stale write.
- Movements cannot be updated or deleted.
- RLS allows `select/insert/update` for authenticated users only; `delete` is not granted at all.

## Sync job (Supabase to Databricks)

`sync/sync.py`, one run:

1. Read watermarks from `meta.sync_state` (`items` by `updated_at`, `stock_movements` by `received_at`, the server receive time, so offline movements that arrive late are not missed).
2. Fetch rows at or after `watermark - 5 min` (all rows on the first run).
3. Merge into bronze, deduplicated.
4. `MERGE` silver from bronze over the same window, taking the newest version per id.
5. Move the watermark to the newest timestamp seen, only after both merges succeed.

Before step 3, the run adds any columns that the Databricks tables are missing (tables created by an older version) and re-creates the gold views, so a deployed sync upgrades itself.

A rerun re-reads the overlap window and changes nothing. A run that dies after step 3 is completed by the next run, because step 4 reads from bronze, not from memory.

## Security

- The browser has only the **anon** key; RLS makes it useless without a signed-in user.
- The **service_role** key is used only by `sync.py` (GitHub secret or local `sync/.env`).
- `.env` files are gitignored; only `.env.example` files are committed.

## Known limits

- Item fields use last write wins: two tablets editing the same item's name offline, the later sync wins.
- Quantity can go negative if two tablets pick the last units offline; the ledger keeps both movements.
- Pull is polling (30 s and on reconnect), not realtime.
- GitHub cron runs every 5 minutes at best, and often starts late. Run `sync.py` by hand for a live demo.
- A rejected offline create (duplicate SKU) stays visible locally until sign-out; the badge lists it.
- Expiry is tracked per product, not per batch: `expiry_date` is the best-before of the oldest stock on hand, updated by hand when that stock is used up. Full lot tracking (several batches per product, each with its own date and quantity, FEFO picking) is the next step if needed.
- Quantities are whole numbers. For loose produce or meat sold by weight, count in a whole unit (kg, tray, case).
- Waste is counted in each product's own unit, so the dashboard compares waste *events* across categories, not units. Adding a unit cost would allow waste in money.
