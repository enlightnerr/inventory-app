// Local writes. Every change is applied to IndexedDB and appended to the outbox
// in the same transaction, so the UI updates instantly and nothing is lost offline.
import type { InventoryDB } from './db';
import { STORAGE, type Item, type ItemFields, type Movement, type OutboxOp, type Reason, type Storage } from './types';

const now = () => new Date().toISOString();

export class ValidationError extends Error {}

function clean(fields: Partial<ItemFields>): Partial<ItemFields> {
  const out: Partial<ItemFields> = {};
  if (fields.sku !== undefined) out.sku = fields.sku.trim().toUpperCase();
  if (fields.name !== undefined) out.name = fields.name.trim();
  if (fields.barcode !== undefined) out.barcode = fields.barcode?.trim() || null;
  if (fields.location !== undefined) out.location = fields.location?.trim() || 'MAIN';
  if (fields.reorder_point !== undefined) out.reorder_point = Math.max(0, Math.round(fields.reorder_point));
  if (fields.category !== undefined) out.category = fields.category?.trim() || null;
  if (fields.unit !== undefined) out.unit = fields.unit?.trim() || 'each';
  if (fields.storage !== undefined) {
    const s = (fields.storage ?? 'ambient') as Storage;
    if (!STORAGE.some((o) => o.value === s)) throw new ValidationError('Storage must be ambient, chilled or frozen.');
    out.storage = s;
  }
  if (fields.expiry_date !== undefined) {
    const d = fields.expiry_date?.trim() || null;
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new ValidationError('Best-before date must be YYYY-MM-DD.');
    out.expiry_date = d;
  }
  if (fields.allergens !== undefined) out.allergens = normaliseAllergens(fields.allergens);
  if (fields.supplier !== undefined) out.supplier = fields.supplier?.trim() || null;
  return out;
}

/** "Milk,  gluten ,milk" -> "milk, gluten" */
export function normaliseAllergens(raw: string | null | undefined): string | null {
  const parts = (raw ?? '')
    .split(/[,;]/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  return parts.length ? [...new Set(parts)].join(', ') : null;
}

/** Defaults for fields an older form or caller may not send. */
const DEFAULTS: Pick<ItemFields, 'category' | 'unit' | 'storage' | 'expiry_date' | 'allergens' | 'supplier'> = {
  category: null,
  unit: 'each',
  storage: 'ambient',
  expiry_date: null,
  allergens: null,
  supplier: null,
};

async function assertSkuFree(db: InventoryDB, sku: string, selfId?: string) {
  const clash = await db.items.where('sku').equals(sku).first();
  if (clash && clash.id !== selfId) {
    throw new ValidationError(
      clash.deleted_at ? `SKU ${sku} belonged to a deleted item; use another SKU.` : `SKU ${sku} already exists.`,
    );
  }
}

async function enqueue(db: InventoryDB, itemId: string, op: OutboxOp) {
  await db.outbox.add({ itemId, op, created_at: now(), attempts: 0 });
}

export async function createItem(
  db: InventoryDB,
  input: ItemFields & { quantity: number },
): Promise<Item> {
  const f = clean({ ...DEFAULTS, ...input }) as ItemFields;
  if (!f.sku || !f.name) throw new ValidationError('SKU and name are required.');
  const item: Item = {
    id: crypto.randomUUID(),
    ...DEFAULTS,
    ...f,
    quantity: Math.round(input.quantity) || 0,
    version: 0,
    updated_at: now(),
    deleted_at: null,
  };
  await db.transaction('rw', db.items, db.outbox, async () => {
    await assertSkuFree(db, item.sku);
    await db.items.add(item);
    const { version: _v, updated_at: _u, deleted_at: _d, ...newItem } = item;
    await enqueue(db, item.id, { kind: 'item.create', item: newItem });
  });
  return item;
}

export async function updateItem(db: InventoryDB, id: string, fields: Partial<ItemFields>): Promise<void> {
  const patch = clean(fields);
  if (patch.sku === '' || patch.name === '') throw new ValidationError('SKU and name are required.');
  await db.transaction('rw', db.items, db.outbox, async () => {
    const current = await db.items.get(id);
    if (!current || current.deleted_at) throw new ValidationError('Item not found.');
    if (patch.sku) await assertSkuFree(db, patch.sku, id);
    // send only fields that actually changed (last-write-wins per field)
    const changed: Partial<ItemFields> = {};
    for (const k of Object.keys(patch) as (keyof ItemFields)[]) {
      if (patch[k] !== current[k]) (changed as Record<string, unknown>)[k] = patch[k];
    }
    if (Object.keys(changed).length === 0) return;
    await db.items.update(id, { ...changed, updated_at: now() });
    await enqueue(db, id, { kind: 'item.update', id, patch: changed });
  });
}

export async function deleteItem(db: InventoryDB, id: string): Promise<void> {
  await db.transaction('rw', db.items, db.outbox, async () => {
    const current = await db.items.get(id);
    if (!current || current.deleted_at) return;
    await db.items.update(id, { deleted_at: now(), updated_at: now() });
    await enqueue(db, id, { kind: 'item.delete', id });
  });
}

export async function adjustStock(
  db: InventoryDB,
  itemId: string,
  delta: number,
  reason: Reason,
  device: string,
): Promise<Movement> {
  delta = Math.round(delta);
  if (!delta) throw new ValidationError('Change must not be zero.');
  const movement: Movement = {
    id: crypto.randomUUID(),
    item_id: itemId,
    delta,
    reason,
    device_id: device,
    created_at: now(),
  };
  await db.transaction('rw', db.items, db.movements, db.outbox, async () => {
    const current = await db.items.get(itemId);
    if (!current || current.deleted_at) throw new ValidationError('Item not found.');
    await db.items.update(itemId, { quantity: current.quantity + delta });
    await db.movements.add(movement);
    await enqueue(db, itemId, { kind: 'movement', movement });
  });
  return movement;
}
