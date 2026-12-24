import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { date } from './lib/format.js';
import { go, useDebounced, useLoad } from './lib/hooks.js';
import { matches, Plate, Tag } from './ui.jsx';

const kinds = {
  truck: ['Truck', (r) => `/trucks/${r.id}`], driver: ['Driver', (r) => `/drivers/${r.id}`], trip: ['Trip', (r) => `/trips/${r.id}`], order: ['D.O.', (r) => `/orders/${r.id}`],
  shop: ['Shop', (r) => `/shops/${r.id}`], challan: ['Challan', () => '/challans'], party: ['Party', (r) => `/payments/${r.id}`], invoice: ['Invoice', (r) => `/invoices/${r.id}`]
};
/** Ctrl+K: type any part of a truck number, name, LR, party or invoice, and press Enter. */
export default function Find({ screens, onNewTrip, onClose }) {
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const query = useDebounced(text.trim(), 180);
  const path = query.length > 1 ? `/board/find?q=${encodeURIComponent(query)}` : null;
  const load = useLoad(path);
  // Only answers for what is typed now. Enter pressed early waits for them.
  const pending = text.trim().length > 1 && (query !== text.trim() || (load.path !== path && !load.error));
  const hurry = useRef(false);
  const ref = useRef(null);
  useEffect(() => { const node = ref.current; if (!node.open) node.showModal(); return () => node.close(); }, []);
  const places = [...(onNewTrip ? [{ key: 'new', title: 'New trip', run: onNewTrip }] : []), ...screens.map(([key, label]) => ({ key: `s${key}`, title: label, path: `/${key}` }))].filter((p) => matches(text, p.title));
  const found = !pending && text.trim().length > 1 ? (load.data || []).map((r) => ({ key: r.kind + r.id, ...r, path: kinds[r.kind][1](r) })) : [];
  const rows = [...found, ...places.map((p) => ({ ...p, kind: p.run ? 'action' : 'screen' }))];
  const open = (row) => { if (!row) return; onClose(); if (row.run) row.run(); else go(row.path); };
  useEffect(() => { setActive(0); }, [text, load.data]);
  useEffect(() => { if (!pending && hurry.current) { hurry.current = false; open(found[0] || rows[0]); } }, [pending]);
  useEffect(() => { ref.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }); }, [active]);
  return (
    <dialog ref={ref} className="dialog find" aria-label="Find anything" onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <label className="find-input"><Search size={20} aria-hidden /><input autoFocus value={text} placeholder="Truck, driver, LR, party, invoice…" aria-label="Find anything" autoComplete="off" onChange={(e) => { hurry.current = false; setText(e.target.value); }} onKeyDown={(e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, rows.length - 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); } else if (e.key === 'Enter') { e.preventDefault(); if (pending) hurry.current = true; else open(rows[active]); }
      }} /></label>
      {rows.length > 0 ? <ul>{rows.map((r, i) => <li key={r.key}><a href={r.path ? `#${r.path}` : '#/'} data-active={i === active} onMouseMove={() => setActive(i)} onClick={(e) => { e.preventDefault(); open(r); }}><div>{r.kind === 'truck' ? <Plate no={r.title} /> : <strong>{r.title}</strong>}{r.detail && <small>{r.detail}{r.date ? `, ${date(r.date)}` : ''}</small>}</div>{r.status && <Tag value={r.status} />}<span className="kind">{kinds[r.kind]?.[0] || (r.kind === 'action' ? 'Do' : 'Screen')}</span></a></li>)}</ul> : <p>{load.loading || query !== text.trim() ? 'Looking…' : 'Nothing matches. Try a few digits of the truck or part of the name.'}</p>}
    </dialog>
  );
}
