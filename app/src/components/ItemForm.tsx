import { useState, type FormEvent } from 'react';
import type { ItemFields } from '../lib/types';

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
        Barcode
        <input value={v.barcode ?? ''} onChange={(e) => set('barcode', e.target.value)} inputMode="numeric" />
      </label>
      <label>
        Location
        <input value={v.location ?? ''} onChange={(e) => set('location', e.target.value)} placeholder="MAIN" />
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
