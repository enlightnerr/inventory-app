import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db';
import { go } from '../lib/router';
import { isLowStock, type Item } from '../lib/types';

export function matches(item: Item, q: string): boolean {
  if (!q) return true;
  const s = q.trim().toLowerCase();
  return (
    item.name.toLowerCase().includes(s) ||
    item.sku.toLowerCase().includes(s) ||
    (item.barcode ?? '').toLowerCase().includes(s)
  );
}

export default function ItemList() {
  const [q, setQ] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const all = useLiveQuery(() => db.items.filter((i) => !i.deleted_at).toArray(), []);

  const items = useMemo(
    () =>
      (all ?? [])
        .filter((i) => matches(i, q) && (!lowOnly || isLowStock(i)))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [all, q, lowOnly],
  );
  const lowCount = (all ?? []).filter(isLowStock).length;

  return (
    <section>
      <div className="toolbar">
        <input
          className="search"
          type="search"
          placeholder="Search name, SKU or barcode"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search items"
        />
        <button className={`btn chip ${lowOnly ? 'active' : ''}`} onClick={() => setLowOnly((v) => !v)}>
          Low stock <span className="count">{lowCount}</span>
        </button>
        <button className="btn primary" onClick={() => go('/new')}>
          + Add item
        </button>
      </div>

      {all === undefined ? (
        <p className="muted">Loading…</p>
      ) : all.length === 0 ? (
        <div className="empty">
          <p>No items on this tablet yet.</p>
          <p className="muted">They appear after the first sync. Check the badge at the top.</p>
        </div>
      ) : items.length === 0 ? (
        <div className="empty">
          <p>No items match “{q}”.</p>
          {q && (
            <button className="btn" onClick={() => go(`/new?barcode=${encodeURIComponent(q.trim())}`)}>
              Create item with barcode {q.trim()}
            </button>
          )}
        </div>
      ) : (
        <ul className="item-grid">
          {items.map((i) => (
            <li key={i.id}>
              <a className={`item-card ${isLowStock(i) ? 'low' : ''}`} href={`#/item/${i.id}`}>
                <div className="item-main">
                  <strong>{i.name}</strong>
                  <span className="muted">
                    {i.sku} · {i.location ?? 'MAIN'}
                  </span>
                </div>
                <div className="item-qty">
                  <span className="qty">{i.quantity}</span>
                  {isLowStock(i) && <span className="tag warn">Low</span>}
                </div>
              </a>
            </li>
          ))}
        </ul>
      )}
      <p className="muted small footer-note">
        {items.length} of {all?.length ?? 0} items
      </p>
    </section>
  );
}
