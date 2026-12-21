// Minimal hash router: #/  #/item/<id>  #/new?barcode=...  #/scan
import { useEffect, useState } from 'react';

export type Route =
  | { name: 'list' }
  | { name: 'item'; id: string }
  | { name: 'new'; barcode?: string }
  | { name: 'scan' };

export function parse(hash: string): Route {
  const [path, query = ''] = hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'item' && parts[1]) return { name: 'item', id: parts[1] };
  if (parts[0] === 'new') return { name: 'new', barcode: new URLSearchParams(query).get('barcode') ?? undefined };
  if (parts[0] === 'scan') return { name: 'scan' };
  return { name: 'list' };
}

export function go(to: string, opts: { replace?: boolean } = {}) {
  if (opts.replace) window.location.replace(`#${to}`);
  else window.location.hash = to;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parse(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
