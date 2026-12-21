import { createContext, useContext, useEffect, useState } from 'react';
import type { SyncEngine, SyncStatus } from './sync';

export const SyncContext = createContext<SyncEngine | null>(null);

export function useSync(): SyncEngine {
  const s = useContext(SyncContext);
  if (!s) throw new Error('SyncContext missing');
  return s;
}

export function useSyncStatus(): SyncStatus {
  const engine = useSync();
  const [status, setStatus] = useState(engine.status);
  useEffect(() => engine.subscribe(setStatus), [engine]);
  return status;
}
