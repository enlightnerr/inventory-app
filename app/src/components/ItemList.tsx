import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db';
import { go } from '../lib/router';
import { expiryLabel, expiryStatus, isLowStock, type Item } from '../lib/types';

export function matches(item: Item, q: string): boolean {
  if (!q) return true;
  const s = q.trim().toLowerCase();
  return [item.name, item.sku, item.barcode, item.category, item.supplier].some((f) =>
    (f ?? '').toLowerCase().includes(s),
  );
}

const isExpiring = (i: Item) => {
  const s = expiryStatus(i);
  return s === 'expired' || s === 'soon';
};

type Filter = 'all' | 'low' | 'expiring';

export default function ItemList() {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [category, setCategory] = useState<string | null>(null);
  const all = useLiveQuery(() => db.items.filter((i) => !i.deleted_at).toArray(), []);

  const items = useMemo(
    () =>
      (all ?? [])
        .filter(
          (i) =>
            matches(i, q) &&
            (!category || i.category === category) &&
            (filter === 'all' || (filter === 'low' ? isLowStock(i) : isExpiring(i))),
        )
        .sort((a, b) =>
          // expiring view: soonest first; otherwise alphabetical
          filter === 'expiring'
            ? (a.expiry_date ?? '').localeCompare(b.expiry_date ?? '')
            : a.name.localeCompare(b.name),
        ),
    [all, q, filter, category],
  );
  const lowCount = (all ?? []).filter(isLowStock).length;
  const expiringCount = (all ?? []).filter(isExpiring).length;
  const categories = useMemo(
    () => [...new Set((all ?? []).map((i) => i.category).filter((c): c is string => !!c))].sort(),
    [all],
  );
  const toggle = (f: Filter) => setFilter((cur) => (cur === f ? 'all' : f));

  return (
    <section>
      <div className="toolbar">
        <input
          className="search"
          type="search"
          placeholder="Search name, SKU, barcode or supplier"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search items"
        />
        <button className={`btn chip ${filter === 'low' ? 'active' : ''}`} onClick={() => toggle('low')}>
          Low stock <span className="count">{lowCount}</span>
        </button>
        <button className={`btn chip ${filter === 'expiring' ? 'active' : ''}`} onClick={() => toggle('expiring')}>
          Expiring <span className="count danger">{expiringCount}</span>
        </button>
        <button className="btn primary" onClick={() => go('/new')}>
          + Add item
        </button>
      </div>

      {categories.length > 1 && (
        <div className="category-bar" role="group" aria-label="Category">
          <button className={`btn chip small ${!category ? 'active' : ''}`} onClick={() => setCategory(null)}>
            All
          </button>
          {categories.map((c) => (
            <button
              key={c}
              className={`btn chip small ${category === c ? 'active' : ''}`}
              onClick={() => setCategory((cur) => (cur === c ? null : c))}
            >
              {c}
            </button>
          ))}
        </div>
      )}

      {all === undefined ? (
        <p className="muted">Loading…</p>
      ) : all.length === 0 ? (
        <div className="empty">
          <p>No items on this tablet yet.</p>
          <p className="muted">They appear after the first sync. Check the badge at the top.</p>
        </div>
      ) : items.length === 0 ? (
        <div className="empty">
          <p>{q ? `No items match “${q}”.` : 'No items in this view.'}</p>
          {q && (
            <button className="btn" onClick={() => go(`/new?barcode=${encodeURIComponent(q.trim())}`)}>
              Create item with barcode {q.trim()}
            </button>
          )}
        </div>
      ) : (
        <ul className="item-grid">
          {items.map((i) => {
            const exp = expiryStatus(i);
            const low = isLowStock(i);
            return (
              <li key={i.id}>
                <a
                  className={`item-card ${exp === 'expired' ? 'expired' : low || exp === 'soon' ? 'low' : ''}`}
                  href={`#/item/${i.id}`}
                >
                  <div className="item-main">
                    <strong>{i.name}</strong>
                    <span className="muted">
                      {i.sku} · {i.location ?? 'MAIN'}
                      {i.category ? ` · ${i.category}` : ''}
                    </span>
                    <span className="item-tags">
                      {i.storage && i.storage !== 'ambient' && (
                        <span className={`tag ${i.storage}`}>{i.storage}</span>
                      )}
                      {(exp === 'expired' || exp === 'soon') && (
                        <span className={`tag ${exp === 'expired' ? 'danger' : 'warn'}`}>{expiryLabel(i)}</span>
                      )}
                    </span>
                  </div>
                  <div className="item-qty">
                    <span className="qty">{i.quantity}</span>
                    <span className="muted small">{i.unit ?? 'each'}</span>
                    {low && <span className="tag warn">Low</span>}
                  </div>
                </a>
              </li>
            );
          })}
        </ul>
      )}
      <p className="muted small footer-note">
        {items.length} of {all?.length ?? 0} items
      </p>
    </section>
  );
}
