import { useState, type FormEvent } from 'react';
import { CATEGORIES, STORAGE, UNITS, type ItemFields, type Storage } from '../lib/types';

export interface FormValues extends ItemFields {
  quantity: number;
}

interface Props {
  initial: FormValues;
  showQuantity: boolean;
  submitLabel: string;
  onSubmit: (v: FormValues) => Promise<void>;
  onCancel: () => void;
}

export default function ItemForm({ initial, showQuantity, submitLabel, onSubmit, onCancel }: Props) {
  const [v, setV] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof FormValues>(k: K, val: FormValues[K]) => setV((p) => ({ ...p, [k]: val }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit(v);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  // keep a category that is not in the list (e.g. typed on another device) selectable
  const categories = v.category && !CATEGORIES.includes(v.category as never) ? [...CATEGORIES, v.category] : CATEGORIES;

  return (
    <form className="form-grid" onSubmit={submit}>
      <label>
        Name
        <input value={v.name} onChange={(e) => set('name', e.target.value)} required />
      </label>
      <label>
        SKU
        <input value={v.sku} onChange={(e) => set('sku', e.target.value)} required autoCapitalize="characters" />
      </label>
      <label>
        Category
        <select value={v.category ?? ''} onChange={(e) => set('category', e.target.value || null)}>
          <option value="">—</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>
      <label>
        Barcode
        <input value={v.barcode ?? ''} onChange={(e) => set('barcode', e.target.value)} inputMode="numeric" />
      </label>
      <label>
        Unit
        <input
          value={v.unit ?? ''}
          onChange={(e) => set('unit', e.target.value)}
          list="unit-options"
          placeholder="each"
        />
        <datalist id="unit-options">
          {UNITS.map((u) => (
            <option key={u} value={u} />
          ))}
        </datalist>
      </label>
      <label>
        Storage
        <select value={v.storage ?? 'ambient'} onChange={(e) => set('storage', e.target.value as Storage)}>
          {STORAGE.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Location
        <input value={v.location ?? ''} onChange={(e) => set('location', e.target.value)} placeholder="MAIN" />
      </label>
      <label>
        Best before (oldest stock)
        <input type="date" value={v.expiry_date ?? ''} onChange={(e) => set('expiry_date', e.target.value || null)} />
      </label>
      <label>
        Supplier
        <input value={v.supplier ?? ''} onChange={(e) => set('supplier', e.target.value)} />
      </label>
      <label>
        Allergens
        <input
          value={v.allergens ?? ''}
          onChange={(e) => set('allergens', e.target.value)}
          placeholder="e.g. milk, gluten, nuts"
        />
      </label>
      <label>
        Reorder point
        <input
          type="number"
          min={0}
          inputMode="numeric"
          value={v.reorder_point}
          onChange={(e) => set('reorder_point', Number(e.target.value))}
        />
      </label>
      {showQuantity && (
        <label>
          Starting quantity
          <input
            type="number"
            min={0}
            inputMode="numeric"
            value={v.quantity}
            onChange={(e) => set('quantity', Number(e.target.value))}
          />
        </label>
      )}
      {error && <p className="error span-all">{error}</p>}
      <div className="actions span-all">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn primary" disabled={busy}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
