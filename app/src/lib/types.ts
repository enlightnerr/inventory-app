export type Reason = 'receive' | 'pick' | 'adjust';

export interface Item {
  id: string;
  sku: string;
  name: string;
  barcode: string | null;
  location: string | null;
  quantity: number;
  reorder_point: number;
  version: number; // 0 = created locally, not yet confirmed by the server
  updated_at: string;
  deleted_at: string | null;
}

/** Fields a user can edit directly. Quantity is never edited, only adjusted by deltas. */
export type ItemFields = Pick<Item, 'sku' | 'name' | 'barcode' | 'location' | 'reorder_point'>;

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
