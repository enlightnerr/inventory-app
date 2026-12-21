# Demo script (10 minutes)

Audience: operations manager. Goal: show that a tablet works on the floor without Wi-Fi and that every change, deletions included, reaches the Databricks dashboard.

## Before the meeting (15 minutes earlier)

- [ ] Tablet charged, app installed to the home screen, signed in as the demo user, badge says **Synced**.
- [ ] Laptop: terminal open in `sync/` with `.env` filled, run `python sync.py` once to confirm it works.
- [ ] Databricks dashboard open in a browser tab and refreshed.
- [ ] Supabase Table Editor open on `items` (optional third screen).
- [ ] A printed barcode for an existing item (for example `5012345000039`, Packing Tape) and one unknown barcode.
- [ ] Mobile hotspot ready as a Wi-Fi fallback.

## Walkthrough

**0:00 to 1:00, the problem.** Stock counts live in spreadsheets and reach reporting days late. This demo: a tablet app on the floor, a cloud database, and Databricks reporting, all connected.

**1:00 to 2:00, login and list.** Open the app from the home screen. Point out the low-stock count and the orange items. Search "tape" and then a SKU.

**2:00 to 3:30, scan.** Tap **Scan**, scan the printed barcode: the item opens. Scan the unknown barcode: the app offers **Create item** with the barcode filled in. Add it (name "Demo Widget", SKU `DEMO-1`, quantity 12).

**3:30 to 5:30, offline.** Turn on airplane mode. The badge changes to **Offline**. Open Packing Tape, tap **−1** three times, reason **Pick**, **Apply**. The quantity drops at once, and the badge shows **Offline · 1 pending**. Edit an item's location. Delete `DEMO-1` (confirm). Badge: 3 pending. Message: the warehouse Wi-Fi drops all the time, and nobody loses work.

**5:30 to 6:30, reconnect.** Turn off airplane mode. Watch the badge go **Syncing…** then **Synced**. Optionally show the new row in Supabase `stock_movements`.

**6:30 to 7:30, the pipeline.** On the laptop run `python sync.py`. Read out the log lines: rows pulled, watermark moved. Run it again: nothing new, no duplicates (idempotent).

**7:30 to 9:00, the dashboard.** Refresh it. Show:
- Units on hand dropped by 3, and Packing Tape is in the low-stock table.
- Movements over time: today's bar includes the pick.
- Recent changes: `DEMO-1` shows `deleted`; it is gone from current stock but kept in history.

**9:00 to 10:00, roadmap.**
- Multi-site: a `site_id` column, per-site RLS, a site picker.
- Real-time CDC (AWS DMS or Debezium into Databricks) replacing the 5-minute batch.
- Demand forecasting on `silver.movements` to suggest reorder points.
- MDM rollout: one product master shared with ERP and purchasing.

## If something fails

| Problem | Fallback |
|---|---|
| Venue Wi-Fi down | Tablet and laptop on the phone hotspot. The app itself does not need a network to demo the offline part. |
| No network at all | Do the whole tablet part offline (it is the point of the demo). Show the dashboard from screenshots taken before the meeting (`docs/screenshots/`, take them during the dry run). |
| Camera will not scan | Type the barcode in the manual field under the viewfinder, or search by name. |
| Sync job error | Show the last GitHub Actions run (`sync.yml`), which has synced every 5 minutes. Rerun it with **Run workflow**. |
| Databricks warehouse cold | Start the warehouse 5 minutes before the meeting; the first query can take about 30 s. |
| Badge stuck on Pending | Tap the badge, then **Sync now**. It lists any rejected change and why. |
