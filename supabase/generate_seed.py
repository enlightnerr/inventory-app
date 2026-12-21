"""Generate supabase/seed.sql: a food & beverage catalogue with 14 days of history.

    python supabase/generate_seed.py

Deterministic: ids are UUIDv5 and the history uses a fixed random seed, so
re-running produces the same file and re-running the SQL inserts nothing new.
Best-before dates are relative to the day the SQL runs (current_date + n), so a
demo always has some stock expiring soon and a few lines already expired.
"""

from __future__ import annotations

import random
import uuid
from pathlib import Path

NS = uuid.UUID("6f1c2b1e-8a43-4c1f-9d7e-3b8f0a6c5d21")

# sku, name, category, unit, storage, location, best-before in days (None = no date),
# allergens, supplier, target quantity, reorder point
ITEMS = [
    # Beverages
    ("BEV-COLA-330", "Cola 330 ml can (24)", "Beverages", "case", "ambient", "BEV-01", 210, None, "Summit Beverages", 64, 20),
    ("BEV-LEMN-330", "Sparkling Lemonade 330 ml can (24)", "Beverages", "case", "ambient", "BEV-01", 180, None, "Summit Beverages", 12, 15),
    ("BEV-WTR-500", "Still Spring Water 500 ml (24)", "Beverages", "case", "ambient", "BEV-02", 365, None, "Clearbrook Springs", 88, 30),
    ("BEV-SPWT-750", "Sparkling Water 750 ml glass (12)", "Beverages", "case", "ambient", "BEV-02", 300, None, "Clearbrook Springs", 26, 10),
    ("BEV-OJ-1L", "Orange Juice not-from-concentrate 1 L", "Beverages", "bottle", "chilled", "CHL-01", 5, None, "Sunrise Orchards", 40, 24),
    ("BEV-APJ-1L", "Cloudy Apple Juice 1 L", "Beverages", "bottle", "chilled", "CHL-01", 12, None, "Sunrise Orchards", 18, 24),
    ("BEV-CBRW-250", "Cold Brew Coffee 250 ml", "Beverages", "bottle", "chilled", "CHL-02", 3, "milk", "Roastery Lane", 30, 12),
    ("BEV-ICET-500", "Peach Iced Tea 500 ml (12)", "Beverages", "case", "ambient", "BEV-03", 150, None, "Summit Beverages", 9, 10),
    ("BEV-ENRG-250", "Energy Drink 250 ml can (24)", "Beverages", "case", "ambient", "BEV-03", 240, None, "Summit Beverages", 31, 12),
    ("BEV-OATM-1L", "Barista Oat Drink 1 L (6)", "Beverages", "case", "ambient", "BEV-04", 120, "oats, gluten", "Oakfield Plant Foods", 22, 8),
    # Dairy
    ("DAI-MILK-2L", "Whole Milk 2 L", "Dairy", "bottle", "chilled", "CHL-03", 4, "milk", "Northfield Dairy Co.", 36, 30),
    ("DAI-SKIM-2L", "Skimmed Milk 2 L", "Dairy", "bottle", "chilled", "CHL-03", 6, "milk", "Northfield Dairy Co.", 14, 20),
    ("DAI-YOG-500", "Greek Yogurt 500 g", "Dairy", "each", "chilled", "CHL-04", 9, "milk", "Northfield Dairy Co.", 28, 18),
    ("DAI-BUTR-250", "Salted Butter 250 g", "Dairy", "each", "chilled", "CHL-04", 45, "milk", "Northfield Dairy Co.", 48, 20),
    ("DAI-CHED-1K", "Mature Cheddar block 1 kg", "Dairy", "each", "chilled", "CHL-05", 60, "milk", "Valley Creamery", 11, 8),
    ("DAI-MOZZ-125", "Fresh Mozzarella 125 g", "Dairy", "each", "chilled", "CHL-05", -1, "milk", "Valley Creamery", 6, 10),
    ("DAI-CRM-1L", "Double Cream 1 L", "Dairy", "bottle", "chilled", "CHL-03", 7, "milk", "Northfield Dairy Co.", 10, 8),
    # Bakery
    ("BAK-SOUR-800", "Sourdough Loaf 800 g", "Bakery", "each", "ambient", "BAK-01", 2, "gluten", "Riverbend Bakery", 18, 12),
    ("BAK-BRIO-6", "Brioche Buns (6)", "Bakery", "pack", "ambient", "BAK-01", 4, "gluten, eggs, milk", "Riverbend Bakery", 7, 10),
    ("BAK-CROI-12", "All-butter Croissants (12)", "Bakery", "pack", "frozen", "FRZ-02", 90, "gluten, milk, eggs", "Riverbend Bakery", 25, 10),
    ("BAK-WRAP-8", "Wholemeal Tortilla Wraps (8)", "Bakery", "pack", "ambient", "BAK-02", 21, "gluten", "Riverbend Bakery", 30, 12),
    # Produce
    ("PRO-BAN-KG", "Bananas", "Produce", "kg", "ambient", "PRO-01", 3, None, "Green Valley Produce", 24, 15),
    ("PRO-TOM-KG", "Vine Tomatoes", "Produce", "kg", "chilled", "CHL-06", 5, None, "Green Valley Produce", 13, 10),
    ("PRO-LET-EA", "Romaine Lettuce", "Produce", "each", "chilled", "CHL-06", 1, None, "Green Valley Produce", 20, 15),
    ("PRO-AVO-4", "Ripe Avocados (4)", "Produce", "pack", "ambient", "PRO-01", 2, None, "Green Valley Produce", 5, 8),
    ("PRO-LEM-KG", "Lemons", "Produce", "kg", "chilled", "CHL-06", 14, None, "Green Valley Produce", 9, 5),
    # Meat & Seafood
    ("MEA-CHKB-KG", "Chicken Breast fillets", "Meat & Seafood", "kg", "chilled", "CHL-07", 3, None, "Coldline Foods", 16, 12),
    ("MEA-BEEF-KG", "Beef Mince 15% fat", "Meat & Seafood", "kg", "chilled", "CHL-07", -2, None, "Coldline Foods", 4, 8),
    ("SEA-SALM-KG", "Salmon fillets skin-on", "Meat & Seafood", "kg", "chilled", "CHL-08", 2, "fish", "Harbor Seafoods", 7, 6),
    ("SEA-PRWN-1K", "Cooked King Prawns 1 kg", "Meat & Seafood", "bag", "frozen", "FRZ-01", 200, "crustaceans", "Harbor Seafoods", 19, 8),
    # Frozen
    ("FRZ-PEAS-1K", "Garden Peas 1 kg", "Frozen", "bag", "frozen", "FRZ-01", 300, None, "Coldline Foods", 42, 15),
    ("FRZ-FRIE-2K", "Straight-cut Fries 2.5 kg", "Frozen", "bag", "frozen", "FRZ-03", 270, None, "Coldline Foods", 14, 20),
    ("FRZ-ICEC-5L", "Vanilla Ice Cream 5 L tub", "Frozen", "each", "frozen", "FRZ-03", 180, "milk, eggs", "Valley Creamery", 8, 6),
    # Dry goods
    ("DRY-PAST-5K", "Penne Pasta 5 kg", "Dry goods", "bag", "ambient", "DRY-A1", 400, "gluten", "Golden Mill Foods", 23, 10),
    ("DRY-RICE-10K", "Basmati Rice 10 kg", "Dry goods", "bag", "ambient", "DRY-A1", 500, None, "Golden Mill Foods", 12, 6),
    ("DRY-FLOR-16K", "Strong White Flour 16 kg", "Dry goods", "bag", "ambient", "DRY-A2", 200, "gluten", "Golden Mill Foods", 5, 6),
    ("DRY-OLIV-5L", "Extra Virgin Olive Oil 5 L", "Dry goods", "bottle", "ambient", "DRY-A3", 540, None, "Mediterra Imports", 17, 6),
    # Sauces & Condiments
    ("SAU-KETC-5L", "Tomato Ketchup 5 L", "Sauces & Condiments", "bottle", "ambient", "DRY-B1", 250, None, "Mediterra Imports", 9, 4),
    ("SAU-MAYO-5L", "Mayonnaise 5 L", "Sauces & Condiments", "bottle", "ambient", "DRY-B1", 120, "eggs, mustard", "Mediterra Imports", 3, 4),
    ("SAU-PEST-190", "Basil Pesto 190 g (6)", "Sauces & Condiments", "pack", "chilled", "CHL-02", 20, "milk, nuts", "Mediterra Imports", 11, 6),
    # Packaging
    ("PKG-CUP-12OZ", "Compostable Hot Cups 12 oz (1000)", "Packaging", "case", "ambient", "PKG-01", None, None, "PackRight Supplies", 8, 4),
    ("PKG-LID-12OZ", "Hot Cup Lids 12 oz (1000)", "Packaging", "case", "ambient", "PKG-01", None, None, "PackRight Supplies", 2, 4),
    ("PKG-BOX-KRFT", "Kraft Takeaway Boxes (200)", "Packaging", "case", "ambient", "PKG-02", None, None, "PackRight Supplies", 15, 5),
]

SHORT_LIFE_DAYS = 30  # lines with a shorter best-before also see some waste


def q(v: str | None) -> str:
    return "null" if v is None else "'" + v.replace("'", "''") + "'"


def main() -> None:
    rng = random.Random(42)
    item_rows, move_rows = [], []
    for n, (sku, name, cat, unit, storage, loc, life, allergens, supplier, target, reorder) in enumerate(ITEMS):
        item_id = uuid.uuid5(NS, "item:" + sku)
        moves, total = [], 0
        for k in range(rng.randint(4, 8)):
            day = rng.randint(1, 14)
            hour = rng.randint(6, 18)
            roll = rng.random()
            perishable = life is not None and life <= SHORT_LIFE_DAYS
            if perishable and roll < 0.18:
                reason, delta = "waste", -rng.randint(1, 4)
            elif roll < 0.45:
                reason, delta = "receive", rng.randint(6, 30)
            elif roll < 0.92:
                reason, delta = "pick", -rng.randint(2, 14)
            else:
                reason, delta = "adjust", rng.choice([-2, -1, 1, 2])
            total += delta
            mid = uuid.uuid5(NS, f"move:{sku}:{k}")
            moves.append(
                f"('{mid}', '{item_id}', {delta}, '{reason}', 'seed', "
                f"date_trunc('day', now()) - interval '{day} days' + interval '{hour} hours')"
            )
        start = target - total  # the movement trigger adds the deltas back on insert
        expiry = "null" if life is None else f"current_date + {life}"
        barcode = f"50601234{n + 1:04d}"
        barcode += str((10 - sum(int(d) * (3 if i % 2 else 1) for i, d in enumerate(barcode)) % 10) % 10)  # EAN-13 check digit
        item_rows.append(
            f"('{item_id}', {q(sku)}, {q(name)}, '{barcode}', {q(loc)}, {q(cat)}, {q(unit)}, {q(storage)}, "
            f"{expiry}, {q(allergens)}, {q(supplier)}, {start}, {reorder})"
        )
        move_rows.extend(moves)

    items_sql, moves_sql = ",\n".join(item_rows), ",\n".join(move_rows)
    sql = f"""-- Food & beverage inventory: seed data (generated by supabase/generate_seed.py; do not edit by hand)
-- {len(ITEMS)} items across beverages, dairy, bakery, produce, meat & seafood, frozen, dry goods,
-- sauces and packaging, with 14 days of history including waste. Run after schema.sql.
-- Re-running is safe: existing rows are skipped. The movement trigger applies each delta, so
-- final quantities land on the intended values (several are at or below their reorder point).
-- Best-before dates are relative to today: a few lines are expired and several expire this week.

insert into public.items (id, sku, name, barcode, location, category, unit, storage, expiry_date, allergens, supplier, quantity, reorder_point) values
{items_sql}
on conflict (id) do nothing;

insert into public.stock_movements (id, item_id, delta, reason, device_id, created_at) values
{moves_sql}
on conflict (id) do nothing;
"""
    Path(__file__).with_name("seed.sql").write_text(sql, encoding="utf-8", newline="\n")
    print(f"wrote seed.sql: {len(ITEMS)} items, {len(move_rows)} movements")


if __name__ == "__main__":
    main()
