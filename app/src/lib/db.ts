import Dexie, { type Table } from 'dexie';
import type { FailedEntry, Item, Movement, OutboxEntry } from './types';

export class InventoryDB extends Dexie {
  items!: Table<Item, string>;
  movements!: Table<Movement, string>;
  outbox!: Table<OutboxEntry, number>;
  failed!: Table<FailedEntry, number>;
  meta!: Table<{ key: string; value: string }, string>;

  constructor(name = 'inventis') {
    super(name);
    this.version(1).stores({
      items: 'id, sku, barcode, name, updated_at',
      movements: 'id, item_id, created_at',
      outbox: '++seq, itemId',
      failed: '++seq, itemId',
      meta: 'key',
    });
    // v2: food & beverage fields on items. Forget the pull token so the next
    // sync re-reads every item with its new columns.
    this.version(2)
      .stores({})
      .upgrade((tx) => tx.table('meta').delete('pull_token'));
  }

  async getMeta(key: string): Promise<string | null> {
    return (await this.meta.get(key))?.value ?? null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    await this.meta.put({ key, value });
  }
}

export const db = new InventoryDB();

export function deviceId(): string {
  const k = 'inventis.device_id';
  let id = localStorage.getItem(k);
  if (!id) {
    id = 'tab-' + crypto.randomUUID().slice(0, 8);
    localStorage.setItem(k, id);
  }
  return id;
}
