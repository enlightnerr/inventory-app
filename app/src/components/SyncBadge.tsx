import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db';
import { useSync, useSyncStatus } from '../lib/app-context';
import type { SyncStatus } from '../lib/sync';

export function badgeText(s: SyncStatus): string {
  switch (s.state) {
    case 'offline':
      return s.pending ? `Offline · ${s.pending} pending` : 'Offline';
    case 'syncing':
      return s.pending ? `Syncing ${s.pending}…` : 'Syncing…';
    case 'pending':
      return `Pending (${s.pending})`;
    case 'error':
      return `${s.failed} rejected`;
    default:
      return 'Synced';
  }
}

export default function SyncBadge() {
  const engine = useSync();
  const status = useSyncStatus();
  const [open, setOpen] = useState(false);
  const failed = useLiveQuery(() => db.failed.toArray(), []);

  return (
    <div className="badge-wrap">
      <button className={`badge ${status.state}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="dot" />
        {badgeText(status)}
      </button>
      {open && (
        <div className="card popover" role="dialog" aria-label="Sync status">
          <p>
            <strong>{badgeText(status)}</strong>
          </p>
          <p className="muted small">
            Last synced: {status.lastSyncedAt ? new Date(status.lastSyncedAt).toLocaleString() : 'never'}
          </p>
          {status.message && <p className="error small">{status.message}</p>}
          {failed && failed.length > 0 && (
            <>
              <p className="small">These changes were rejected by the server:</p>
              <ul className="failed small">
                {failed.map((f) => (
                  <li key={f.seq}>
                    <code>{f.op.kind}</code> {f.last_error}
                  </li>
                ))}
              </ul>
              <button
                className="btn small-btn"
                onClick={async () => {
                  await db.failed.clear();
                  await engine.notifyLocalChange();
                }}
              >
                Dismiss
              </button>
            </>
          )}
          <button className="btn primary block" onClick={() => void engine.syncNow()}>
            Sync now
          </button>
        </div>
      )}
    </div>
  );
}
