// Sync engine: push the outbox (in order), then pull server changes since the
// last token. Reads in the UI always come from IndexedDB.
import type { InventoryDB } from './db';
import { NetworkError, PermanentError, type RemoteApi } from './remote';
import type { OutboxEntry } from './types';

export type SyncState = 'synced' | 'pending' | 'syncing' | 'offline' | 'error';

export interface SyncStatus {
  state: SyncState;
  pending: number;
  failed: number;
  lastSyncedAt: string | null;
  message: string | null;
}

export const PULL_TOKEN = 'pull_token';
export const LAST_SYNC = 'last_synced_at';

export interface SyncOptions {
  isOnline?: () => boolean;
  intervalMs?: number;
}

export class SyncEngine {
  private listeners = new Set<(s: SyncStatus) => void>();
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private networkDown = false;
  private syncing = false;
  status: SyncStatus = { state: 'synced', pending: 0, failed: 0, lastSyncedAt: null, message: null };

  constructor(
    private db: InventoryDB,
    private remote: RemoteApi,
    private opts: SyncOptions = {},
  ) {}

  private online() {
    return (this.opts.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine)))();
  }

  subscribe(fn: (s: SyncStatus) => void): () => void {
    this.listeners.add(fn);
    fn(this.status);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private async publish(message?: string | null) {
    const pending = await this.db.outbox.count();
    const failed = await this.db.failed.count();
    const lastSyncedAt = await this.db.getMeta(LAST_SYNC);
    const state: SyncState = this.syncing
      ? 'syncing'
      : !this.online() || this.networkDown
        ? 'offline'
        : pending > 0
          ? 'pending'
          : failed > 0
            ? 'error'
            : 'synced';
    this.status = { state, pending, failed, lastSyncedAt, message: message === undefined ? this.status.message : message };
    this.listeners.forEach((l) => l(this.status));
  }

  /** Call after a local write: refreshes the badge and syncs if online. */
  async notifyLocalChange() {
    await this.publish();
    void this.syncNow();
  }

  /** Runs one push+pull cycle. Concurrent calls coalesce into one extra run. */
  syncNow(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.cycle();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private async cycle() {
    if (!this.online()) {
      await this.publish();
      return;
    }
    this.syncing = true;
    await this.publish();
    let message: string | null = null;
    try {
      if (await this.push()) {
        await this.pull();
        await this.db.setMeta(LAST_SYNC, new Date().toISOString());
      }
      this.networkDown = false;
    } catch (e) {
      this.networkDown = e instanceof NetworkError || e instanceof TypeError;
      message = e instanceof Error ? e.message : String(e);
    } finally {
      this.syncing = false;
    }
    await this.publish(message);
  }

  /**
   * Pushes outbox entries strictly in seq order. A transient failure stops the
   * push (order is preserved and it is retried later). A permanent failure moves
   * that entry to `failed` so it cannot block the queue. Returns true when the
   * outbox is empty afterwards.
   */
  async push(): Promise<boolean> {
    for (;;) {
      const entry = await this.db.outbox.orderBy('seq').first();
      if (!entry) return true;
      try {
        await this.apply(entry);
        await this.db.outbox.delete(entry.seq!);
      } catch (e) {
        if (e instanceof PermanentError) {
          await this.db.transaction('rw', this.db.outbox, this.db.failed, async () => {
            await this.db.outbox.delete(entry.seq!);
            const { seq: _seq, ...rest } = entry;
            await this.db.failed.add({ ...rest, last_error: e.message, failed_at: new Date().toISOString() });
          });
          continue;
        }
        await this.db.outbox.update(entry.seq!, {
          attempts: entry.attempts + 1,
          last_error: e instanceof Error ? e.message : String(e),
        });
        throw e;
      }
    }
  }

  private apply(entry: OutboxEntry): Promise<void> {
    const op = entry.op;
    switch (op.kind) {
      case 'item.create':
        return this.remote.createItem(op.item);
      case 'item.update':
        return this.remote.updateItem(op.id, op.patch);
      case 'item.delete':
        return this.remote.softDeleteItem(op.id);
      case 'movement':
        return this.remote.insertMovement(op.movement);
    }
  }

  /**
   * Pulls server rows changed since the token. Server rows win (last-write-wins),
   * except for items that still have unsent local changes: those are skipped and
   * will come back on a later pull, after the local change is pushed.
   */
  async pull(): Promise<number> {
    const token = await this.db.getMeta(PULL_TOKEN);
    const rows = await this.remote.pullItems(token);
    if (rows.length === 0) return 0;
    let applied = 0;
    await this.db.transaction('rw', this.db.items, this.db.outbox, this.db.meta, async () => {
      const busy = new Set((await this.db.outbox.toArray()).map((e) => e.itemId));
      const fresh = rows.filter((r) => !busy.has(r.id));
      await this.db.items.bulkPut(fresh);
      applied = fresh.length;
      const maxTs = rows.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), token ?? '');
      if (maxTs) await this.db.setMeta(PULL_TOKEN, maxTs);
    });
    return applied;
  }

  start() {
    const kick = () => void this.syncNow();
    const onVisible = () => document.visibilityState === 'visible' && kick();
    window.addEventListener('online', kick);
    window.addEventListener('offline', kick);
    document.addEventListener('visibilitychange', onVisible);
    this.timer = setInterval(kick, this.opts.intervalMs ?? 30_000);
    kick();
    return () => {
      window.removeEventListener('online', kick);
      window.removeEventListener('offline', kick);
      document.removeEventListener('visibilitychange', onVisible);
      if (this.timer) clearInterval(this.timer);
    };
  }
}
