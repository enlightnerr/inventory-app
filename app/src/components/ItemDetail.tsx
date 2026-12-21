import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, deviceId } from '../lib/db';
import { adjustStock, deleteItem, updateItem } from '../lib/repo';
import { go } from '../lib/router';
import { useSync } from '../lib/app-context';
import { expiryLabel, expiryStatus, isLowStock, type Reason } from '../lib/types';
import ItemForm from './ItemForm';

const REASONS: { value: Reason; label: string }[] = [
  { value: 'receive', label: 'Receive' },
  { value: 'pick', label: 'Pick' },
  { value: 'adjust', label: 'Adjust' },
  { value: 'waste', label: 'Waste' },
];

export default function ItemDetail({ id }: { id: string }) {
  const sync = useSync();
  const item = useLiveQuery(() => db.items.get(id).then((i) => i ?? null), [id]);
  const pendingOps = useLiveQuery(() => db.outbox.where('itemId').equals(id).count(), [id]);
  const history = useLiveQuery(
    () => db.movements.where('item_id').equals(id).reverse().sortBy('created_at').then((m) => m.slice(0, 8)),
    [id],
  );
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (item === undefined) return <p className="muted">Loading…</p>;
  if (item === null || item.deleted_at) {
    return (
      <div className="empty">
        <p>This item does not exist or was deleted.</p>
        <button className="btn" onClick={() => go('/')}>
          Back to items
        </button>
      </div>
    );
  }

  return (
    <section className="detail">
      <div className="card">
        <div className="detail-head">
          <button className="btn ghost" onClick={() => go('/')}>
            ← Items
          </button>
          {pendingOps ? <span className="tag pending">Not synced</span> : null}
        </div>
        {editing ? (
          <>
            <h2>Edit item</h2>
            <ItemForm
              initial={{
                ...item,
                category: item.category ?? null,
                unit: item.unit ?? 'each',
                storage: item.storage ?? 'ambient',
                expiry_date: item.expiry_date ?? null,
                allergens: item.allergens ?? null,
                supplier: item.supplier ?? null,
              }}
              showQuantity={false}
              submitLabel="Save"
              onCancel={() => setEditing(false)}
              onSubmit={async (v) => {
                const { quantity: _q, ...fields } = v;
                await updateItem(db, id, fields);
                void sync.notifyLocalChange();
                setEditing(false);
              }}
            />
          </>
        ) : (
          <>
            <h2>{item.name}</h2>
            <dl className="facts">
              <div>
                <dt>SKU</dt>
                <dd>{item.sku}</dd>
              </div>
              <div>
                <dt>Barcode</dt>
                <dd>{item.barcode || '—'}</dd>
              </div>
              <div>
                <dt>Category</dt>
                <dd>{item.category || '—'}</dd>
              </div>
              <div>
                <dt>Location</dt>
                <dd>{item.location || 'MAIN'}</dd>
              </div>
              <div>
                <dt>Storage</dt>
                <dd className="capitalize">{item.storage || 'ambient'}</dd>
              </div>
              <div>
                <dt>Best before</dt>
                <dd>
                  {item.expiry_date ? (
                    <>
                      {new Date(item.expiry_date + 'T00:00:00').toLocaleDateString()}{' '}
                      {expiryStatus(item) !== 'ok' && (
                        <span className={`tag ${expiryStatus(item) === 'expired' ? 'danger' : 'warn'}`}>
                          {expiryLabel(item)}
                        </span>
                      )}
                    </>
                  ) : (
                    '—'
                  )}
                </dd>
              </div>
              <div>
                <dt>Supplier</dt>
                <dd>{item.supplier || '—'}</dd>
              </div>
              <div>
                <dt>Allergens</dt>
                <dd>{item.allergens || 'None listed'}</dd>
              </div>
              <div>
                <dt>Reorder point</dt>
                <dd>
                  {item.reorder_point} {item.unit ?? 'each'}
                </dd>
              </div>
            </dl>
            <div className="actions">
              <button className="btn" onClick={() => setEditing(true)}>
                Edit
              </button>
              <button className="btn danger" onClick={() => setConfirmDelete(true)}>
                Delete
              </button>
            </div>
          </>
        )}
      </div>

      <StockAdjuster
        quantity={item.quantity}
        unit={item.unit ?? 'each'}
        low={isLowStock(item)}
        onApply={async (delta, reason) => {
          await adjustStock(db, id, delta, reason, deviceId());
          void sync.notifyLocalChange();
        }}
      />

      {history && history.length > 0 && (
        <div className="card">
          <h3>Recent changes on this tablet</h3>
          <ul className="history">
            {history.map((m) => (
              <li key={m.id}>
                <span className={m.delta > 0 ? 'pos' : 'neg'}>{m.delta > 0 ? `+${m.delta}` : m.delta}</span>
                <span>{m.reason}</span>
                <span className="muted">{new Date(m.created_at).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {confirmDelete && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="card modal">
            <h3>Delete {item.name}?</h3>
            <p>It will be hidden from the app. Its history is kept for reporting.</p>
            <div className="actions">
              <button className="btn" onClick={() => setConfirmDelete(false)}>
                Cancel
              </button>
              <button
                className="btn danger"
                onClick={async () => {
                  await deleteItem(db, id);
                  void sync.notifyLocalChange();
                  go('/');
                }}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function StockAdjuster({
  quantity,
  unit,
  low,
  onApply,
}: {
  quantity: number;
  unit: string;
  low: boolean;
  onApply: (delta: number, reason: Reason) => Promise<void>;
}) {
  const [delta, setDelta] = useState(0);
  const [reason, setReason] = useState<Reason | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  // default reason follows the direction unless the user picked one
  const effectiveReason: Reason = reason ?? (delta >= 0 ? 'receive' : 'pick');

  // receiving adds stock; picking and waste remove it
  const wrongWay =
    (effectiveReason === 'receive' && delta < 0) || ((effectiveReason === 'pick' || effectiveReason === 'waste') && delta > 0);

  async function apply() {
    if (!delta || wrongWay) return;
    await onApply(delta, effectiveReason);
    setFlash(`${delta > 0 ? '+' : ''}${delta} (${effectiveReason}) saved`);
    setDelta(0);
    setReason(null);
    setTimeout(() => setFlash(null), 2500);
  }

  return (
    <div className="card adjuster">
      <div className="on-hand">
        <span className="muted">On hand</span>
        <span className={`qty-big ${low ? 'low' : ''}`}>{quantity}</span>
        <span className="muted">{unit}</span>
        {low && <span className="tag warn">Low stock</span>}
      </div>

      <div className="stepper">
        <button className="btn step minus" onClick={() => setDelta((d) => d - 10)} aria-label="Minus 10">
          −10
        </button>
        <button className="btn step minus" onClick={() => setDelta((d) => d - 1)} aria-label="Minus 1">
          −1
        </button>
        <output className={`delta ${delta > 0 ? 'pos' : delta < 0 ? 'neg' : ''}`} aria-live="polite">
          {delta > 0 ? `+${delta}` : delta}
        </output>
        <button className="btn step plus" onClick={() => setDelta((d) => d + 1)} aria-label="Plus 1">
          +1
        </button>
        <button className="btn step plus" onClick={() => setDelta((d) => d + 10)} aria-label="Plus 10">
          +10
        </button>
      </div>

      <div className="segmented" role="radiogroup" aria-label="Reason">
        {REASONS.map((r) => (
          <button
            key={r.value}
            role="radio"
            aria-checked={effectiveReason === r.value}
            className={`btn ${effectiveReason === r.value ? 'active' : ''}`}
            onClick={() => setReason(r.value)}
          >
            {r.label}
          </button>
        ))}
      </div>

      <div className="actions">
        <button className="btn" disabled={!delta} onClick={() => setDelta(0)}>
          Reset
        </button>
        <button className="btn primary big" disabled={!delta || wrongWay} onClick={apply}>
          {delta ? `Apply ${delta > 0 ? '+' : ''}${delta} → ${quantity + delta}` : 'Apply'}
        </button>
      </div>
      {wrongWay && (
        <p className="error">
          {effectiveReason === 'receive' ? 'Receiving adds stock: use +.' : `${effectiveReason === 'waste' ? 'Waste' : 'Picking'} removes stock: use −.`}
        </p>
      )}
      {flash && <p className="flash">{flash}</p>}
    </div>
  );
}
