import { useEffect, useMemo, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { db } from './lib/db';
import { SupabaseRemote } from './lib/remote';
import { supabase, supabaseConfigured } from './lib/supabase';
import { SyncEngine } from './lib/sync';
import { SyncContext } from './lib/app-context';
import { go, useRoute } from './lib/router';
import Login from './components/Login';
import ItemList from './components/ItemList';
import ItemDetail from './components/ItemDetail';
import NewItem from './components/NewItem';
import Scanner from './components/Scanner';
import SyncBadge from './components/SyncBadge';

export default function App() {
  if (!supabaseConfigured || !supabase) {
    return (
      <main className="center-screen">
        <div className="card narrow">
          <h1>Inventory</h1>
          <p>
            Supabase is not configured. Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> in{' '}
            <code>app/.env.local</code> (or the Vercel project settings) and rebuild.
          </p>
        </div>
      </main>
    );
  }
  return <AuthGate />;
}

function AuthGate() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    supabase!.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase!.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  if (session === undefined) return <main className="center-screen">Loading…</main>;
  if (!session) return <Login />;
  return <Shell email={session.user.email ?? ''} />;
}

function Shell({ email }: { email: string }) {
  const engine = useMemo(() => new SyncEngine(db, new SupabaseRemote(supabase!)), []);
  const route = useRoute();

  useEffect(() => engine.start(), [engine]);

  async function signOut() {
    const pending = await db.outbox.count();
    if (pending > 0 && !confirm(`${pending} change(s) have not synced yet and will be lost. Sign out anyway?`)) return;
    await Promise.all([db.items.clear(), db.movements.clear(), db.outbox.clear(), db.failed.clear(), db.meta.clear()]);
    await supabase!.auth.signOut({ scope: 'local' });
    go('/');
  }

  return (
    <SyncContext.Provider value={engine}>
      <header className="topbar">
        <a className="brand" href="#/">
          <img src="/icons/icon-192.png" alt="" width={32} height={32} />
          Inventory
        </a>
        <div className="topbar-actions">
          <SyncBadge />
          <button className="btn" onClick={() => go('/scan')} aria-label="Scan barcode">
            Scan
          </button>
          <button className="btn ghost" onClick={signOut} title={email}>
            Sign out
          </button>
        </div>
      </header>
      <main className="content">
        {route.name === 'list' && <ItemList />}
        {route.name === 'item' && <ItemDetail id={route.id} />}
        {route.name === 'new' && <NewItem barcode={route.barcode} />}
        {route.name === 'scan' && <Scanner />}
      </main>
    </SyncContext.Provider>
  );
}
