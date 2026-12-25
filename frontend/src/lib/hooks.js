import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

export const Session = createContext(null);
export const useSession = () => useContext(Session);
export const useCan = () => { const { user } = useSession(); return (permission) => user.permissions.includes(permission); };

const parse = () => {
  const [path, search = ''] = window.location.hash.replace(/^#\/?/, '').split('?');
  return { parts: path.split('/').filter(Boolean).map(decodeURIComponent), params: new URLSearchParams(search) };
};
export function useRoute() {
  const [current, setCurrent] = useState(parse);
  useEffect(() => {
    const update = () => setCurrent(parse());
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return current;
}
export const go = (path) => { window.location.hash = path.startsWith('/') ? path : `/${path}`; };

/** Loads a path and keeps the last good answer on screen while it refreshes. */
export function useLoad(path, { every = 0 } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: Boolean(path) });
  const latest = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    latest.current += 1;
    const mine = latest.current;
    setState((s) => ({ ...s, loading: true }));
    try {
      const data = await api.get(path);
      if (mine === latest.current) setState({ data, error: null, loading: false, path });
    } catch (error) {
      if (mine === latest.current) setState((s) => ({ ...s, data: s.path === path ? s.data : null, error, loading: false })); // old figures must not stand under new dates
    }
  }, [path]);
  useEffect(() => { load(); return () => { latest.current += 1; }; }, [load]);
  useEffect(() => {
    if (!every) return undefined;
    const timer = setInterval(() => { if (!document.hidden) load(); }, every);
    return () => clearInterval(timer);
  }, [every, load]);
  return { ...state, reload: load };
}

export function useDebounced(value, delay = 300) {
  const [out, setOut] = useState(value);
  useEffect(() => { const t = setTimeout(() => setOut(value), delay); return () => clearTimeout(t); }, [value, delay]);
  return out;
}
