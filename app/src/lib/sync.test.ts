import { beforeEach, describe, expect, it } from 'vitest';
import { InventoryDB } from './db';
import { adjustStock, createItem, deleteItem, normaliseAllergens, updateItem, ValidationError } from './repo';
import { NetworkError, PermanentError, type RemoteApi } from './remote';
import { PULL_TOKEN, SyncEngine } from './sync';
import { daysUntil, expiryLabel, expiryStatus, type Item, type ItemFields, type Movement, type NewItem } from './types';

/** In-memory server with the same rules as supabase/schema.sql. */
class FakeServer implements RemoteApi {
  items = new Map<string, Item>();
  movements = new Map<string, Movement>();
  calls: string[] = [];
  down = false;
  failNext = 0;
  private clock = Date.parse('2026-01-01T00:00:00Z');

  private tick() {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }
  private guard(name: string) {
    this.calls.push(name);
    if (this.down) throw new NetworkError('Failed to fetch');
    if (this.failNext > 0) {
      this.failNext--;
      throw new NetworkError('flaky');
    }
  }
  private touch(i: Item) {
    i.version += 1;
    i.updated_at = this.tick();
  }

  async createItem(item: NewItem) {
    this.guard(`create:${item.sku}`);
    if (this.items.has(item.id)) return; // on conflict (id) do nothing
    if ([...this.items.values()].some((i) => i.sku === item.sku)) throw new PermanentError('23505: duplicate sku');
    this.items.set(item.id, { ...item, version: 1, updated_at: this.tick(), deleted_at: null });
  }
  async updateItem(id: string, patch: Partial<ItemFields>) {
    this.guard(`update:${id}`);
    const i = this.items.get(id);
    if (!i) return;
    Object.assign(i, patch);
    this.touch(i);
  }
  async softDeleteItem(id: string) {
    this.guard(`delete:${id}`);
    const i = this.items.get(id);
    if (!i) return;
    i.deleted_at ??= this.tick();
    this.touch(i);
  }
  async insertMovement(m: Movement) {
    this.guard(`move:${m.id}`);
    if (this.movements.has(m.id)) return; // idempotent: trigger does not fire again
    const i = this.items.get(m.item_id);
    if (!i) throw new PermanentError('23503: item missing');
    this.movements.set(m.id, m);
    i.quantity += m.delta;
    this.touch(i);
  }
  async pullItems(since: string | null) {
    this.guard('pull');
    return [...this.items.values()]
      .filter((i) => !since || i.updated_at >= since)
      .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
      .map((i) => ({ ...i }));
  }
}

let n = 0;
let db: InventoryDB;
let server: FakeServer;
let online: boolean;
let engine: SyncEngine;

const base = {
  barcode: null,
  location: 'MAIN',
  category: 'Dairy',
  unit: 'bottle',
  storage: 'chilled' as const,
  expiry_date: '2026-12-31',
  allergens: 'milk',
  supplier: 'Northfield Dairy Co.',
  reorder_point: 5,
};

beforeEach(async () => {
  db = new InventoryDB(`test-${++n}`);
  server = new FakeServer();
  online = true;
  engine = new SyncEngine(db, server, { isOnline: () => online });
});

describe('outbox', () => {
  it('pushes operations in the order they were made', async () => {
    const a = await createItem(db, { ...base, sku: 'A', name: 'Alpha', quantity: 10 });
    await adjustStock(db, a.id, -3, 'pick', 'dev');
    await updateItem(db, a.id, { name: 'Alpha 2' });
    await adjustStock(db, a.id, 5, 'receive', 'dev');
    await deleteItem(db, a.id);

    await engine.syncNow();

    expect(server.calls.filter((c) => c !== 'pull').map((c) => c.split(':')[0])).toEqual([
      'create',
      'move',
      'update',
      'move',
      'delete',
    ]);
    const s = server.items.get(a.id)!;
    expect(s.quantity).toBe(12);
    expect(s.name).toBe('Alpha 2');
    expect(s.deleted_at).not.toBeNull();
    expect(await db.outbox.count()).toBe(0);
  });

  it('keeps everything queued while offline and sends it on reconnect', async () => {
    const a = await createItem(db, { ...base, sku: 'A', name: 'Alpha', quantity: 10 });
    await engine.syncNow();

    online = false;
    await adjustStock(db, a.id, -3, 'pick', 'dev');
    await engine.syncNow();
    expect(engine.status.state).toBe('offline');
    expect(engine.status.pending).toBe(1);
    expect((await db.items.get(a.id))!.quantity).toBe(7); // optimistic local value
    expect(server.items.get(a.id)!.quantity).toBe(10);

    online = true;
    await engine.syncNow();
    expect(server.items.get(a.id)!.quantity).toBe(7);
    expect(server.movements.size).toBe(1);
    expect(engine.status.state).toBe('synced');
  });

  it('stops at a network failure without reordering, then resumes', async () => {
    const a = await createItem(db, { ...base, sku: 'A', name: 'Alpha', quantity: 0 });
    await adjustStock(db, a.id, 1, 'receive', 'dev');
    await adjustStock(db, a.id, 2, 'receive', 'dev');

    server.failNext = 2; // the next two server calls fail with a network error
    await engine.syncNow();
    expect(await db.outbox.count()).toBe(3);
    expect(engine.status.state).toBe('offline');

    await engine.syncNow(); // second failure
    await engine.syncNow();
    expect(await db.outbox.count()).toBe(0);
    expect(server.items.get(a.id)!.quantity).toBe(3);
  });

  it('moves a permanently rejected entry aside so the queue keeps flowing', async () => {
    server.items.set('x', {
      ...base, id: 'x', sku: 'DUP', name: 'Taken',
      quantity: 1, reorder_point: 1, version: 1, updated_at: '2026-01-01T00:00:00.000Z', deleted_at: null,
    });
    await createItem(db, { ...base, sku: 'DUP', name: 'Clash', quantity: 0 });
    const ok = await createItem(db, { ...base, sku: 'OK', name: 'Fine', quantity: 0 });

    await engine.syncNow();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.failed.count()).toBe(1);
    expect(server.items.has(ok.id)).toBe(true);
    expect(engine.status.state).toBe('error');
  });
});

describe('idempotency', () => {
  it('applies a movement once even if it is pushed twice', async () => {
    const a = await createItem(db, { ...base, sku: 'A', name: 'Alpha', quantity: 10 });
    const m = await adjustStock(db, a.id, -3, 'pick', 'dev');
    await engine.syncNow();

    // simulate a lost acknowledgement: same outbox entry sent again
    await db.outbox.add({ itemId: a.id, op: { kind: 'movement', movement: m }, created_at: m.created_at, attempts: 0 });
    await engine.syncNow();

    expect(server.movements.size).toBe(1);
    expect(server.items.get(a.id)!.quantity).toBe(7);
    expect((await db.items.get(a.id))!.quantity).toBe(7);
  });

  it('re-sending an item create is a no-op', async () => {
    const a = await createItem(db, { ...base, sku: 'A', name: 'Alpha', quantity: 4 });
    const entry = (await db.outbox.toArray())[0];
    await engine.syncNow();
    const { seq: _s, ...again } = entry;
    await db.outbox.add(again);
    await engine.syncNow();
    expect(server.items.size).toBe(1);
    expect(await db.failed.count()).toBe(0);
    expect(server.items.get(a.id)!.quantity).toBe(4);
  });
});

describe('pull', () => {
  it('brings in changes from other devices, including deletes, and advances the token', async () => {
    const a = await createItem(db, { ...base, sku: 'A', name: 'Alpha', quantity: 10 });
    await engine.syncNow();
    const t1 = await db.getMeta(PULL_TOKEN);

    // another tablet edits, adjusts and deletes
    await server.updateItem(a.id, { name: 'Renamed elsewhere' });
    await server.insertMovement({ id: 'm-other', item_id: a.id, delta: -4, reason: 'pick', device_id: 'other', created_at: '' });
    await server.softDeleteItem(a.id);

    await engine.syncNow();
    const local = (await db.items.get(a.id))!;
    expect(local.name).toBe('Renamed elsewhere');
    expect(local.quantity).toBe(6);
    expect(local.deleted_at).not.toBeNull();
    expect((await db.getMeta(PULL_TOKEN))! > t1!).toBe(true);
  });

  it('does not overwrite an item that still has unsent local changes', async () => {
    const a = await createItem(db, { ...base, sku: 'A', name: 'Alpha', quantity: 10 });
    await engine.syncNow();
    await adjustStock(db, a.id, -2, 'pick', 'dev'); // queued, not pushed
    await server.updateItem(a.id, { name: 'Remote name' });

    const applied = await engine.pull();
    expect(applied).toBe(0);
    expect((await db.items.get(a.id))!.quantity).toBe(8);
  });

  it('server wins for item fields after both sides edited (last write wins)', async () => {
    const a = await createItem(db, { ...base, sku: 'A', name: 'Alpha', quantity: 1 });
    await engine.syncNow();
    await updateItem(db, a.id, { name: 'Local' });
    await engine.syncNow(); // local pushed later -> it is the last write
    expect(server.items.get(a.id)!.name).toBe('Local');
    expect((await db.items.get(a.id))!.name).toBe('Local');
    expect((await db.items.get(a.id))!.version).toBeGreaterThan(1);
  });
});

describe('food & beverage fields', () => {
  it('sends the new fields to the server on create and on edit', async () => {
    const a = await createItem(db, { ...base, sku: 'MILK', name: 'Milk', allergens: ' Milk ,milk', quantity: 4 });
    await updateItem(db, a.id, { expiry_date: '2027-01-05', storage: 'frozen' });
    await engine.syncNow();
    const s = server.items.get(a.id)!;
    expect(s).toMatchObject({
      category: 'Dairy',
      unit: 'bottle',
      storage: 'frozen',
      expiry_date: '2027-01-05',
      allergens: 'milk',
      supplier: 'Northfield Dairy Co.',
    });
  });

  it('fills defaults when the caller leaves fields out', async () => {
    const { category: _c, unit: _u, storage: _s, expiry_date: _e, allergens: _a, supplier: _p, ...old } = base;
    const a = await createItem(db, { ...(old as typeof base), sku: 'OLD', name: 'Old form', quantity: 1 });
    expect(a).toMatchObject({ unit: 'each', storage: 'ambient', category: null, expiry_date: null });
  });

  it('rejects a bad storage value or date', async () => {
    await expect(
      createItem(db, { ...base, sku: 'X', name: 'X', storage: 'warm' as never, quantity: 0 }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      createItem(db, { ...base, sku: 'Y', name: 'Y', expiry_date: '31/12/2026', quantity: 0 }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('records waste as a movement like any other', async () => {
    const a = await createItem(db, { ...base, sku: 'W', name: 'Yogurt', quantity: 10 });
    await engine.syncNow();
    await adjustStock(db, a.id, -3, 'waste', 'dev');
    await engine.syncNow();
    expect(server.items.get(a.id)!.quantity).toBe(7);
    expect([...server.movements.values()].map((m) => m.reason)).toEqual(['waste']);
  });

  it('normalises allergens', () => {
    expect(normaliseAllergens('Milk;  Gluten, milk ,')).toBe('milk, gluten');
    expect(normaliseAllergens('  ')).toBeNull();
  });

  it('computes days to expiry and the status in local calendar days', () => {
    const today = new Date(2026, 11, 21, 23, 30); // late evening must not round into tomorrow
    expect(daysUntil('2026-12-21', today)).toBe(0);
    expect(daysUntil('2026-12-28', today)).toBe(7);
    expect(daysUntil('2026-12-20', today)).toBe(-1);
    expect(daysUntil('2027-01-01', today)).toBe(11);
    expect(expiryStatus({ expiry_date: '2026-12-20' }, today)).toBe('expired');
    expect(expiryStatus({ expiry_date: '2026-12-28' }, today)).toBe('soon');
    expect(expiryStatus({ expiry_date: '2026-12-29' }, today)).toBe('ok');
    expect(expiryStatus({ expiry_date: null }, today)).toBe('none');
    expect(expiryLabel({ expiry_date: '2026-12-22' }, today)).toBe('Expires tomorrow');
    expect(expiryLabel({ expiry_date: '2026-12-19' }, today)).toBe('Expired 2d ago');
  });
});

describe('upgrade from the first release', () => {
  it('forgets the pull token so every item is re-read with its new columns', async () => {
    const Dexie = (await import('dexie')).default;
    const name = `upgrade-${++n}`;
    const v1 = new Dexie(name);
    v1.version(1).stores({ items: 'id, sku, barcode, name, updated_at', movements: 'id, item_id, created_at', outbox: '++seq, itemId', failed: '++seq, itemId', meta: 'key' });
    await v1.table('meta').put({ key: PULL_TOKEN, value: '2026-12-01T00:00:00Z' });
    await v1.table('meta').put({ key: 'last_synced_at', value: '2026-12-01T00:00:00Z' });
    v1.close();

    const v2 = new InventoryDB(name);
    expect(await v2.getMeta(PULL_TOKEN)).toBeNull();
    expect(await v2.getMeta('last_synced_at')).toBe('2026-12-01T00:00:00Z');
  });
});
