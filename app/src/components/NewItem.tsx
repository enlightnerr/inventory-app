import { db } from '../lib/db';
import { createItem } from '../lib/repo';
import { go } from '../lib/router';
import { useSync } from '../lib/app-context';
import ItemForm from './ItemForm';

export default function NewItem({ barcode }: { barcode?: string }) {
  const sync = useSync();
  return (
    <section className="card">
      <h2>Add item</h2>
      <ItemForm
        initial={{
          name: '',
          sku: '',
          barcode: barcode ?? '',
          location: 'MAIN',
          category: null,
          unit: 'each',
          storage: 'ambient',
          expiry_date: null,
          allergens: null,
          supplier: null,
          reorder_point: 10,
          quantity: 0,
        }}
        showQuantity
        submitLabel="Add item"
        onCancel={() => history.back()}
        onSubmit={async (v) => {
          const item = await createItem(db, v);
          void sync.notifyLocalChange();
          go(`/item/${item.id}`, { replace: true });
        }}
      />
    </section>
  );
}
