import { IndianRupee, ReceiptText, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { shrinkPhoto } from '../lib/api.js';
import { Lorry, still, Tick } from '../motion.jsx';
import { date, money, today, tons } from '../lib/format.js';
import { useLoad, useRoute, useSession } from '../lib/hooks.js';
import { useOutbox, withWaiting } from '../lib/outbox.js';
import { Button, Notice, Plate, useFeedback } from '../ui.jsx';
import { Check } from './Check.jsx';
import { Expense } from './Expense.jsx';
import { Help, keepNumbers } from './Help.jsx';
import { Salary } from './Salary.jsx';
import { explain, text } from './words.js';
import './driver.css';

function Job({ trip, t, run, busy, offerCheck }) {
  const [weight, setWeight] = useState('');
  const [halt, setHalt] = useState(null);
  const bad = weight !== '' && !(Number(weight) >= 0.1 && Number(weight) <= 200); // checked here, because with no signal the office can only refuse it hours later
  const go = (status, extra) => run('status', { status, ...extra });
  const photo = async (event) => { const file = event.target.files[0]; event.target.value = ''; if (file) await run('photo', { label: trip.status === 'in_transit' ? 'Unloading slip' : 'Loading slip' }, await shrinkPhoto(file)); };
  return (
    <section className="job">
      <span className="quiet">{t[trip.status]}, {date(trip.trip_date)}</span><Plate no={trip.vehicle_no} />
      <p className="way">{trip.mine_name || '–'} <small style={{ display: 'inline' }}>{t.to}</small> {trip.factory_name || '–'}<small>{[trip.lr_number, trip.distance_km && `${Number(trip.distance_km)} km`, trip.weight_tons && tons(trip.weight_tons)].filter(Boolean).join(', ')}</small></p>
      {trip.eway_bill_no && ['loading', 'in_transit'].includes(trip.status) && <div className={`eway${trip.eway_valid_until && trip.eway_valid_until <= today() ? ' ends' : ''}`}><span>{t.eway}</span><b>{trip.eway_bill_no.replace(/(\d{4})(?=\d)/g, '$1 ')}</b>{trip.eway_valid_until && <small>{t.until(date(trip.eway_valid_until))}{trip.eway_valid_until <= today() ? `. ${t.ewayEnds}` : ''}</small>}</div>}
      {trip.notes && <Notice tone="blue">{trip.notes}</Notice>}
      {offerCheck && <div className="check-offer"><strong>{t.check}</strong><p>{t.checkWhy}</p><a className="btn btn-primary big" href={`#/check/${trip.id}`}>{t.checkGo}</a></div>}
      {trip.report && trip.status !== 'in_transit' && <p className={trip.report.status === 'open' ? 'text-red' : 'text-green'}>{trip.report.faults.map((x) => t.points[x] || x).join(', ') || t.check}: {trip.report.status === 'open' ? t.states.waiting : trip.report.answer}</p>}
      {trip.checked_today && !trip.report && ['planned', 'loading'].includes(trip.status) && <small className="text-green">{t.checkDone}</small>}
      {trip.halt ? <><Notice>{t.halts[trip.halt.halt_type]}</Notice><Button kind="primary" className="big" disabled={busy} onClick={() => run('halt/end')}>{t.moving}</Button></> : halt ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); run('halt', halt); }}><label className="field"><span>{t.why}</span><select value={halt.halt_type} onChange={(e) => setHalt({ ...halt, halt_type: e.target.value })}>{Object.entries(t.halts).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label><label className="field"><span>{t.where}</span><input value={halt.location} maxLength={200} onChange={(e) => setHalt({ ...halt, location: e.target.value })} /></label><Button kind="danger" className="big" type="submit" disabled={busy}>{t.send}</Button><Button onClick={() => setHalt(null)}>{t.back}</Button></form>
      ) : <>
        {trip.status === 'planned' && <Button kind="primary" className="big" disabled={busy} onClick={() => go('loading')}>{t.startLoading}</Button>}
        {trip.status !== 'planned' && <label className="field"><span>{trip.status === 'loading' ? t.loadedQ : t.receivedQ}</span><input type="number" inputMode="decimal" step="any" min="0" value={weight} aria-invalid={bad || undefined} onChange={(e) => setWeight(e.target.value)} /><small className={bad ? 'text-red' : ''}>{bad ? t.tooMuch : t.slip}</small></label>}
        {trip.status === 'loading' && <Button kind="primary" className="big" disabled={busy || !weight || bad} onClick={() => go('in_transit', { weight_tons: weight })}>{t.left}</Button>}
        {trip.status === 'in_transit' && <Button kind="primary" className="big" disabled={busy || !weight || bad} onClick={() => go('delivered', { received_tons: weight })}>{t.delivered}</Button>}
        {trip.status !== 'planned' && <div className="pair"><label className="btn btn-plain">{t.photo}<input type="file" accept="image/*" capture="environment" hidden disabled={busy} onChange={photo} /></label><Button onClick={() => setHalt({ halt_type: 'breakdown', location: '' })}>{t.stopped}</Button></div>}
      </>}
      {trip.photos > 0 && <small className="quiet">{trip.photos} {t.photos}</small>}
    </section>
  );
}
const tripsKey = 'tms_driver_trips';
const refusedKey = 'tms_driver_refused_';
const subPages = ['expense', 'check', 'help', 'salary'];
export default function DriverApp() {
  const { user, signOut } = useSession();
  const [lang, setLang] = useState(() => { try { return localStorage.getItem('tms_driver_lang') || 'hi'; } catch { return 'hi'; } });
  const load = useLoad('/me', { every: 60000 });
  const [showCash, setShowCash] = useState(false);
  const cash = useLoad(showCash ? '/me/cash' : null);
  const { toast, confirm } = useFeedback();
  const [busy, setBusy] = useState(false);
  const [arrived, setArrived] = useState(0);
  useEffect(() => { if (!arrived) return undefined; const end = setTimeout(() => setArrived(0), 1900); return () => clearTimeout(end); }, [arrived]);
  const t = text[lang];
  const other = text[lang === 'hi' ? 'en' : 'hi'];
  const { parts } = useRoute();
  const at = parts.join('/');
  useEffect(() => { window.scrollTo(0, 0); }, [at]);
  const { reload } = load;
  const refusedNow = useRef(false);
  // What the office refused stays on screen until the driver has read it.
  const [refusals, setRefusals] = useState(() => { try { return JSON.parse(localStorage.getItem(refusedKey + user.id)) || []; } catch { return []; } });
  useEffect(() => { try { if (refusals.length) localStorage.setItem(refusedKey + user.id, JSON.stringify(refusals)); else localStorage.removeItem(refusedKey + user.id); } catch { /* private window */ } }, [refusals, user.id]);
  const refused = useCallback((message, job) => { refusedNow.current = true; setRefusals((list) => [...list.slice(-9), { id: `${job.id}-${job.at}`, what: job.path.split('/')[4], message }]); window.scrollTo(0, 0); reload(); }, [reload]);
  const outbox = useOutbox(user.id, { onSent: reload, onRefused: refused });
  const run = (tripId) => async (what, body, file) => {
    setBusy(true);
    refusedNow.current = false;
    let fine = true;
    try { const sent = await outbox.add(`/me/trips/${tripId}/${what}`, body, file); if (sent) { if (!refusedNow.current) { toast(what === 'photo' ? t.sent : t.saved); if (body?.status === 'delivered') setArrived((n) => n + 1); } } else toast(t.kept); } catch (error) { fine = false; toast(error.message, 'red'); }
    setBusy(false);
    return fine && !refusedNow.current; // a form keeps what was typed when the office said no
  };
  const leave = async () => { if (!outbox.jobs.length || await confirm({ title: t.waiting(outbox.jobs.length), body: t.unsent, action: t.out })) signOut(); };
  const swap = () => { const next = lang === 'hi' ? 'en' : 'hi'; setLang(next); try { localStorage.setItem('tms_driver_lang', next); } catch { /* private window */ } };
  // The last answer stays on the phone, so the trip is there even when the app opens with no signal.
  const [known] = useState(() => { try { const k = JSON.parse(localStorage.getItem(tripsKey)); return k?.user === user.id ? k.data : null; } catch { return null; } });
  useEffect(() => { if (load.data) try { localStorage.setItem(tripsKey, JSON.stringify({ user: user.id, data: load.data })); } catch { /* storage full or private window */ } }, [load.data, user.id]);
  const d = withWaiting(load.data || known, outbox.jobs);
  useEffect(() => { if (load.data?.office) keepNumbers(load.data.office); }, [load.data]);
  const trips = d ? [...d.current, ...d.recent.slice(0, 5)] : [];
  const checked = new Set((d?.current || []).filter((x) => x.checked_today).map((x) => x.vehicle_no)); // two trips with one truck need one check
  const toCheck = (d?.current || []).find((x) => ['planned', 'loading'].includes(x.status) && !checked.has(x.vehicle_no));
  const balance = Number(d?.cash_balance || 0);
  const kinds = { advance: t.given, returned: t.returned, spent: t.spent, challan: t.fine };
  return (
    <div className="drv" lang={lang}>
      {arrived > 0 && !still() && <div key={arrived} className="arrived" aria-hidden="true"><Tick /><Lorry rolling /></div>}
      <header><strong>{t.hello}, {user.name}</strong><button type="button" onClick={swap}>{t.other}</button></header>
      <main>
        {!parts[0] && load.error && <Notice tone={load.error.offline ? 'amber' : 'red'}>{load.error.offline ? t.offline : load.error.message}</Notice>}
        {parts[0] !== 'help' && refusals.map((r) => { const plain = explain(lang, r.message); return <Notice key={r.id}><span className="waiting"><span><strong>{t.refused}: {t.did[r.what] || r.what}</strong><br />{plain || r.message}{plain && <small className="said">{r.message}</small>}</span><Button onClick={() => setRefusals((list) => list.filter((x) => x.id !== r.id))}>{t.ok}</Button></span></Notice>; })}
        {parts[0] !== 'help' && outbox.jobs.length > 0 && <Notice tone="blue"><span className="waiting">{t.waiting(outbox.jobs.length)}<Button onClick={async () => { if (await outbox.flush() === 0) toast(t.saved); }}>{t.tryNow}</Button></span></Notice>}
        {parts[0] === 'help' && <Help onPhoto={trips[0] && ((file) => run(trips[0].id)('photo', { label: 'Accident' }, file))} />}
        {d && parts[0] === 'expense' && <Expense t={t} other={other} user={user} trips={trips} jobs={outbox.jobs} run={run} busy={busy} />}
        {d && parts[0] === 'check' && <Check key={parts[1]} t={t} other={other} trip={d.current.find((x) => x.id === parts[1])} office={d.office} run={run} busy={busy} />}
        {parts[0] === 'salary' && <Salary t={t} lang={lang} user={user} />}
        {!subPages.includes(parts[0]) && d && <>
          {d.current.length === 0 && <section className="job"><p>{t.none}</p><Button className="big" onClick={load.reload}>{t.refresh}</Button></section>}
          {d.current.map((trip) => <Job key={trip.id + trip.status + Boolean(trip.halt)} trip={trip} t={t} run={run(trip.id)} busy={busy} offerCheck={trip === toCheck} />)}
          <nav className="drv-tiles"><a href="#/expense"><ReceiptText className="pic" strokeWidth={1.7} aria-hidden /><b>{t.expense}</b><small>{other.expense}</small></a><a href="#/salary"><IndianRupee className="pic" strokeWidth={1.7} aria-hidden /><b>{t.salary}</b><small>{other.salary}</small></a><a className="alarm" href="#/help"><TriangleAlert className="pic" strokeWidth={1.7} aria-hidden /><span><b>{t.help}</b><small>{other.help}. {t.helpSmall}</small></span></a></nav>
          {d.office?.phone && <a className="btn btn-plain big" href={`tel:${d.office.phone}`}>{t.call}</a>}
          <section className="job"><div className="cash"><span>{balance < 0 ? t.owed : t.cash}</span><strong>{money(Math.abs(balance))}</strong></div>{showCash && cash.data ? <ul className="past">{cash.data.entries.slice(0, 20).map((e) => <li key={e.kind + e.id}><span>{date(e.date)}, {kinds[e.kind]}</span><b>{money(e.amount)}</b></li>)}</ul> : <Button onClick={() => setShowCash(true)}>{t.details}</Button>}</section>
          {d.recent.length > 0 && <section className="job"><strong>{t.past}</strong><ul className="past">{d.recent.map((x) => <li key={x.id}><span>{date(x.trip_date)}, {x.factory_name || x.lr_number}</span><b>{tons(x.received_tons ?? x.weight_tons)}</b></li>)}</ul></section>}
        </>}
        {!subPages.includes(parts[0]) && <Button kind="quiet" onClick={leave}>{t.out}</Button>}
      </main>
    </div>
  );
}
