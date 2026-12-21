// The server side of the sync engine. `RemoteApi` is an interface so tests can
// use an in-memory fake; `SupabaseRemote` is the real implementation.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Item, ItemFields, Movement, NewItem } from './types';

/** Thrown for errors retrying will not fix (constraint violation, bad data). */
export class PermanentError extends Error {}

/** The server could not be reached. */
export class NetworkError extends Error {}

export interface RemoteApi {
  createItem(item: NewItem): Promise<void>;
  updateItem(id: string, patch: Partial<ItemFields>): Promise<void>;
  softDeleteItem(id: string): Promise<void>;
  insertMovement(m: Movement): Promise<void>;
  /** Items changed at or after `since` (server time), including soft-deleted ones. */
  pullItems(since: string | null): Promise<Item[]>;
}

// Rows committed by slower transactions can carry a slightly older updated_at
// than rows we already saw. Re-reading a short window makes that safe.
export const PULL_OVERLAP_MS = 60_000;
const PAGE = 1000;

interface PgError {
  code?: string;
  message: string;
}

function raise(error: PgError | null): void {
  if (!error) return;
  // 22xxx data exception, 23xxx integrity violation, 42xxx syntax/permission
  if (error.code && /^(22|23|42)/.test(error.code)) throw new PermanentError(`${error.code}: ${error.message}`);
  if (!error.code) throw new NetworkError(error.message || 'Network error');
  throw new Error(`${error.code}: ${error.message}`);
}

export class SupabaseRemote implements RemoteApi {
  constructor(private sb: SupabaseClient) {}

  async createItem(item: NewItem) {
    const { error } = await this.sb.from('items').upsert(item, { onConflict: 'id', ignoreDuplicates: true });
    raise(error);
  }

  async updateItem(id: string, patch: Partial<ItemFields>) {
    const { error } = await this.sb.from('items').update(patch).eq('id', id);
    raise(error);
  }

  async softDeleteItem(id: string) {
    // the server trigger stamps the real deleted_at
    const { error } = await this.sb.from('items').update({ deleted_at: new Date().toISOString() }).eq('id', id);
    raise(error);
  }

  async insertMovement(m: Movement) {
    // same id twice -> ON CONFLICT DO NOTHING -> the quantity trigger does not fire again
    const { error } = await this.sb.from('stock_movements').upsert(m, { onConflict: 'id', ignoreDuplicates: true });
    raise(error);
  }

  async pullItems(since: string | null): Promise<Item[]> {
    const from = since ? new Date(new Date(since).getTime() - PULL_OVERLAP_MS).toISOString() : null;
    const rows: Item[] = [];
    for (let offset = 0; ; offset += PAGE) {
      let q = this.sb.from('items').select('*').order('updated_at').order('id').range(offset, offset + PAGE - 1);
      if (from) q = q.gte('updated_at', from);
      const { data, error } = await q;
      raise(error);
      rows.push(...((data ?? []) as Item[]));
      if (!data || data.length < PAGE) return rows;
    }
  }
}
