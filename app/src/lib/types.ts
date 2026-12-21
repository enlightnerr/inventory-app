export type Reason = 'receive' | 'pick' | 'adjust' | 'waste';

export type Storage = 'ambient' | 'chilled' | 'frozen';

export const STORAGE: { value: Storage; label: string }[] = [
  { value: 'ambient', label: 'Ambient' },
  { value: 'chilled', label: 'Chilled' },
  { value: 'frozen', label: 'Frozen' },
];

export const CATEGORIES = [
  'Beverages',
  'Dairy',
  'Bakery',
  'Produce',
  'Meat & Seafood',
  'Frozen',
  'Dry goods',
  'Sauces & Condiments',
  'Packaging',
] as const;

export const UNITS = ['each', 'case', 'pack', 'bottle', 'can', 'kg', 'L', 'tray', 'bag'] as const;

export interface Item {
  id: string;
  sku: string;
  name: string;
  barcode: string | null;
  location: string | null;
  category: string | null;
  unit: string | null;
  storage: Storage | null;
  /** Best-before / use-by date of the oldest stock on hand, YYYY-MM-DD. */
  expiry_date: string | null;
  allergens: string | null;
  supplier: string | null;
  quantity: number;
  reorder_point: number;
  version: number; // 0 = created locally, not yet confirmed by the server
  updated_at: string;
  deleted_at: string | null;
}

/** Fields a user can edit directly. Quantity is never edited, only adjusted by deltas. */
export type ItemFields = Pick<
  Item,
  | 'sku'
  | 'name'
  | 'barcode'
  | 'location'
  | 'category'
  | 'unit'
  | 'storage'
  | 'expiry_date'
  | 'allergens'
  | 'supplier'
  | 'reorder_point'
>;

export type NewItem = ItemFields & Pick<Item, 'id' | 'quantity'>;

export interface Movement {
  id: string; // client-generated, idempotency key
  item_id: string;
  delta: number;
  reason: Reason;
  device_id: string;
  created_at: string;
}

export type OutboxOp =
  | { kind: 'item.create'; item: NewItem }
  | { kind: 'item.update'; id: string; patch: Partial<ItemFields> }
  | { kind: 'item.delete'; id: string }
  | { kind: 'movement'; movement: Movement };

export interface OutboxEntry {
  seq?: number; // auto-increment: defines push order
  itemId: string;
  op: OutboxOp;
  created_at: string;
  attempts: number;
  last_error?: string;
}

export interface FailedEntry extends OutboxEntry {
  failed_at: string;
}

export const isLowStock = (i: Pick<Item, 'quantity' | 'reorder_point'>) => i.quantity <= i.reorder_point;

/** Items expiring within this many days are flagged. */
export const EXPIRY_WARN_DAYS = 7;

/** Whole days from today (local calendar) to a YYYY-MM-DD date; negative once past. */
export function daysUntil(date: string, today: Date = new Date()): number {
  const [y, m, d] = date.split('-').map(Number);
  const target = Date.UTC(y, m - 1, d);
  const base = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((target - base) / 86_400_000);
}

export type ExpiryStatus = 'expired' | 'soon' | 'ok' | 'none';

export function expiryStatus(i: Pick<Item, 'expiry_date'>, today: Date = new Date()): ExpiryStatus {
  if (!i.expiry_date) return 'none';
  const days = daysUntil(i.expiry_date, today);
  if (days < 0) return 'expired';
  if (days <= EXPIRY_WARN_DAYS) return 'soon';
  return 'ok';
}

export function expiryLabel(i: Pick<Item, 'expiry_date'>, today: Date = new Date()): string | null {
  if (!i.expiry_date) return null;
  const days = daysUntil(i.expiry_date, today);
  if (days < 0) return `Expired ${-days}d ago`;
  if (days === 0) return 'Expires today';
  if (days === 1) return 'Expires tomorrow';
  return `Expires in ${days}d`;
}
