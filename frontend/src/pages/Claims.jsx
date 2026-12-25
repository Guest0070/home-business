import { FileText, ImageOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { date, dateTime, money as whole, moneyExact, number, route, toPaisa } from '../lib/format.js';
import { useCan, useLoad } from '../lib/hooks.js';
import { inApp, saveFile } from '../lib/phone.js';
import { Button, Dialog, Empty, Loaded, Notice, Page, Plate, Tabs, Tag, useFeedback } from '../ui.jsx';
import './money-pages.css';

/** Paise show only when there are some, because the photo beside it shows them too. */
const money = (v) => (Number.isInteger(Number(v)) ? whole(v) : moneyExact(v));
const kinds = { toll: 'Toll', diesel: 'Diesel', repair: 'Repair', food: 'Food', loading: 'Loading', police: 'Police', other: 'Other' };
const reasons = ['No bill', 'Already written on the trip', 'Photo cannot be read', 'Amount is too high', 'Not a company expense'];

function Photo({ file, onOpen }) {
  const [url, setUrl] = useState('');
  const [bad, setBad] = useState(false);
  const pdf = file.mime_type === 'application/pdf';
  useEffect(() => {
    if (pdf) return undefined;
    let live = true; let made = '';
    api.blob(`/files/${file.id}`).then((b) => { if (live) { made = URL.createObjectURL(b); setUrl(made); } }).catch(() => { if (live) setBad(true); });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [file.id, pdf]);
  return <button type="button" className="claim-photo" aria-label={pdf ? 'Open the bill' : 'Open the photo'} onClick={() => onOpen(file)}>{url ? <img src={url} alt="" /> : pdf ? <FileText size={26} aria-hidden /> : bad ? <ImageOff size={26} aria-hidden /> : <i className="spin" aria-hidden />}</button>;
}
function Viewer({ view, onClose }) {
  return <Dialog title={view.title} wide onClose={onClose} foot={<Button onClick={() => saveFile(view.blob, `bill.${view.mime_type === 'application/pdf' ? 'pdf' : 'jpg'}`)}>Save file</Button>}>{view.mime_type === 'application/pdf' ? <iframe className="viewer" title="Bill" src={view.url} /> : <img className="viewer" src={view.url} alt={view.title} />}</Dialog>;
}
function RefuseDialog({ claim, onClose, onDone }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const { attempt } = useFeedback();
  const send = async (reason) => { setBusy(true); const done = await attempt(() => api.post(`/claims/${claim.id}/refuse`, { reason })); setBusy(false); if (done) onDone(); };
  return (
    <Dialog title={`Refuse ${money(claim.amount)}?`} note={`${claim.driver_name} sees the reason on the phone.`} onClose={onClose} foot={<><Button onClick={onClose}>Go back</Button><Button kind="danger" busy={busy} disabled={text.trim().length < 2} onClick={() => send(text.trim())}>Refuse</Button></>}>
      <div className="chips">{reasons.map((r) => <button key={r} type="button" aria-pressed={text === r} onClick={() => setText(r)}>{r}</button>)}</div>
      <label className="field"><span>Reason</span><input value={text} maxLength={300} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && text.trim().length >= 2 && !busy) send(text.trim()); }} /></label>
    </Dialog>
  );
}
/** What the trip already holds for this cost, so the same money is not written twice. */
function Already({ c, twin }) {
  const [field, name] = c.kind === 'diesel' ? ['trip_diesel', 'diesel'] : c.kind === 'toll' ? ['trip_toll', 'toll'] : ['trip_other', 'other costs'];
  const has = Number(c[field] || 0);
  return (
    <div className="claim-check">
      {twin && <Notice tone="amber">The same amount was also sent for this trip on {dateTime(twin.spent_at)}{twin.status === 'accepted' ? ' and accepted' : ''}. Check that it is not one bill sent twice.</Notice>}
      {c.trip_status === 'cancelled' && <p>This trip was cancelled, so the cost goes to the truck.</p>}
      {c.status === 'waiting' && (has > 0 ? <p className="text-amber">The trip already has <strong>{money(has)}</strong> for {name}. Accepting makes it {money(has + Number(c.amount))}.</p> : <p className="quiet">Nothing is written for {name} on this trip yet.</p>)}
    </div>
  );
}

export default function Claims() {
  const load = useLoad('/claims', { every: 60000 });
  const can = useCan();
  const write = can('cash.write');
  const { attempt } = useFeedback();
  const [tab, setTab] = useState('waiting');
  const [at, setAt] = useState(0);
  const [amounts, setAmounts] = useState({});
  const [busy, setBusy] = useState('');
  const [refusing, setRefusing] = useState(null);
  const [view, setView] = useState(null);
  const [last, setLast] = useState(null);
  const list = useRef(null);
  const all = load.data || [];
  const rows = useMemo(() => { const r = all.filter((c) => c.status === tab); return tab === 'waiting' ? r.sort((a, b) => (a.created_at < b.created_at ? -1 : 1)) : r; }, [all, tab]);
  const spot = Math.min(at, Math.max(rows.length - 1, 0));
  useEffect(() => () => { if (view) URL.revokeObjectURL(view.url); }, [view]);
  const amountOf = (c) => amounts[c.id] ?? String(Number(c.amount));
  const twin = (c) => all.find((x) => x.id !== c.id && x.trip_id === c.trip_id && x.kind === c.kind && Number(x.amount) === Number(c.amount) && x.status !== 'refused');

  const accept = async (c) => {
    const amount = toPaisa(amountOf(c));
    if (busy || !(amount > 0)) return;
    setBusy(c.id);
    if (await attempt(() => api.post(`/claims/${c.id}/accept`, { amount }), null)) setLast({ ...c, amount, did: 'Accepted' });
    await load.reload();
    setBusy('');
  };
  const undo = async (c) => {
    if (busy) return;
    setBusy(c.id);
    if (await attempt(() => api.post(`/claims/${c.id}/undo`), tab === 'waiting' ? null : 'Back in the waiting list')) { setLast(null); setAmounts(({ [c.id]: _gone, ...rest }) => rest); }
    await load.reload();
    setBusy('');
  };
  const open = (c, file) => attempt(async () => {
    const blob = await api.blob(`/files/${file.id}`);
    if (inApp && file.mime_type === 'application/pdf') await saveFile(blob, 'bill.pdf'); // Android's web view cannot show a PDF
    else setView({ ...file, blob, url: URL.createObjectURL(blob), title: `${kinds[c.kind]}, ${money(c.amount)}, ${c.driver_name}` });
  }, null);

  const keys = useRef(null);
  keys.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]') || e.target.closest('input, textarea, select')) return;
    const c = rows[spot];
    const move = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[e.key];
    if (move) { e.preventDefault(); const next = Math.min(Math.max(spot + move, 0), rows.length - 1); setAt(next); list.current?.children[next]?.scrollIntoView({ block: 'nearest' }); return; }
    const key = e.key.toLowerCase();
    if (key === 'p' && c?.photos?.[0]) open(c, c.photos[0]);
    else if (!write) return;
    else if (key === 'u' && last) undo(last);
    else if (tab !== 'waiting' || !c) return;
    else if (key === 'a') accept(c);
    else if (key === 'r') { e.preventDefault(); setRefusing(c); }
    else if (key === 'e') { e.preventDefault(); list.current?.children[spot]?.querySelector('input')?.select(); }
  };
  useEffect(() => { const press = (e) => keys.current(e); window.addEventListener('keydown', press); return () => window.removeEventListener('keydown', press); }, []);

  const count = (s) => all.filter((c) => c.status === s).length;
  const waiting = all.filter((c) => c.status === 'waiting').reduce((s, c) => s + Number(c.amount), 0);
  return (
    <Page title="Driver expenses" note={waiting ? `${money(waiting)} is waiting. It counts on the trip only after you accept it.` : 'What drivers spent on the road. It counts on the trip only after you accept it.'}>
      <Tabs value={tab} onChange={(t) => { setTab(t); setAt(0); }} items={[['waiting', 'Waiting', count('waiting')], ['accepted', 'Accepted', count('accepted')], ['refused', 'Refused', count('refused')]]} />
      {write && tab === 'waiting' && rows.length > 0 && <p className="claim-keys quiet"><kbd>↑</kbd> <kbd>↓</kbd> move, <kbd>A</kbd> accept, <kbd>R</kbd> refuse, <kbd>E</kbd> change amount, <kbd>P</kbd> photo, <kbd>U</kbd> undo the last one</p>}
      <Loaded load={load}>{() => (rows.length === 0
        ? <Empty>{tab === 'waiting' ? 'Nothing to check. When a driver adds an expense on the phone, it waits here with its photo.' : tab === 'accepted' ? 'Nothing accepted yet.' : 'Nothing refused.'}</Empty>
        : <ul className="claims" ref={list}>{rows.map((c, i) => (
          <li key={c.id} className="claim panel" data-at={i === spot || undefined} onPointerDown={() => setAt(i)}>
            <div className="claim-photos">{c.photos?.length ? c.photos.map((p) => <Photo key={p.id} file={p} onOpen={(file) => open(c, file)} />) : <span className="claim-photo none">No photo</span>}</div>
            <div className="claim-text">
              <h2>{kinds[c.kind]} <span>{money(c.amount)}</span>{c.litres && <small>{number(c.litres, 2)} litres, {money(c.amount / c.litres)} a litre</small>}</h2>
              <p><a href={`#/drivers/${c.driver_id}`}>{c.driver_name}</a>, {dateTime(c.spent_at)}</p>
              {c.notes && <p>“{c.notes}”</p>}
              <p className="claim-trip"><Plate small no={c.vehicle_no} /> <a href={`#/trips/${c.trip_id}`}>{c.lr_number || 'Trip'}</a> <span className="quiet">{date(c.trip_date)}, {route(c.mine_name, c.factory_name)}</span></p>
              <Already c={c} twin={c.status === 'refused' ? null : twin(c)} />
              {c.status !== 'waiting' && <p><Tag tone={c.status === 'accepted' ? 'green' : 'red'}>{c.status === 'accepted' ? 'Accepted' : 'Refused'}</Tag> {[c.reason, c.decided_by_name, dateTime(c.decided_at)].filter(Boolean).join(', ')}</p>}
            </div>
            {write && <div className="claim-do">{c.status === 'waiting' ? <>
              <label className="field"><span>Amount to accept</span><span className="with-unit"><i aria-hidden>₹</i><input type="number" inputMode="decimal" min="0" step="any" value={amountOf(c)} onWheel={(e) => e.currentTarget.blur()} onChange={(e) => setAmounts({ ...amounts, [c.id]: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.currentTarget.blur(); accept(c); } if (e.key === 'Escape') e.currentTarget.blur(); }} /></span></label>
              <Button onClick={() => setRefusing(c)}>Refuse</Button><Button kind="primary" busy={busy === c.id} disabled={!(Number(amountOf(c)) > 0)} onClick={() => accept(c)}>Accept</Button></>
              : <Button busy={busy === c.id} onClick={() => undo(c)}>Undo</Button>}</div>}
          </li>))}</ul>)}</Loaded>
      {last && tab === 'waiting' && <div className="claim-last" role="status"><span>{last.did} {money(last.amount)} from {last.driver_name}</span><button type="button" disabled={Boolean(busy)} onClick={() => undo(last)}>Undo</button></div>}
      {refusing && <RefuseDialog claim={refusing} onClose={() => setRefusing(null)} onDone={() => { setLast({ ...refusing, did: 'Refused' }); setRefusing(null); load.reload(); }} />}
      {view && <Viewer view={view} onClose={() => setView(null)} />}
    </Page>
  );
}
