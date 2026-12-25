import { AlertTriangle, Phone } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api.js';
import { date, dateTime, number, today, words } from '../lib/format.js';
import { useCan, useLoad, useRoute } from '../lib/hooks.js';
import { Button, Dialog, Empty, FormDialog, Loaded, matches, Panel, Plate, SearchBox, Table, Tag, useFeedback } from '../ui.jsx';
import { Photo } from './ops.jsx';

// ================================================================ service by kilometres
/** Days until a service, with kilometres turned into days at 300 a day, the same as the server's alerts. */
const nearness = (d) => (d.done_on === null ? Infinity : Math.min(d.km_left === null ? Infinity : d.km_left / 300, d.days_left ?? Infinity));
export const itemsLeft = (due) => due.map((d) => ({ ...d, near: nearness(d) })).sort((a, b) => a.near - b.near);
const leftText = (d) => {
  if (d.done_on === null) return 'never recorded';
  const byKm = d.km_left !== null && d.km_left / 300 <= (d.days_left ?? Infinity);
  const n = byKm ? d.km_left : d.days_left;
  const unit = byKm ? ' km' : Math.abs(n) === 1 ? ' day' : ' days';
  return `${number(Math.abs(n))}${unit} ${n < 0 ? 'late' : 'left'}`;
};
const toneOf = (d) => (d.near < 0 ? 'late' : (d.km_left !== null && d.km_left <= 1000) || (d.days_left !== null && d.days_left <= 7) ? 'soon' : d.done_on === null ? 'none' : '');
export const Left = ({ item }) => <span className={`left ${toneOf(item)}`} title={item.done_on ? `Last done ${date(item.done_on)} at ${number(item.done_km)} km` : undefined}>{['late', 'soon'].includes(toneOf(item)) && <AlertTriangle size={14} aria-hidden />}<b>{item.name}</b> {leftText(item)}</span>;

/** Sunday evening, one pass over all dashboards. Each truck is saved by itself, so one wrong number does not hold back the rest. */
function Readings({ trucks, onClose, onSaved }) {
  const { toast } = useFeedback();
  const [bad, setBad] = useState({});
  const [saved, setSaved] = useState({});
  const list = trucks.filter((t) => !saved[t.id]);
  return <FormDialog title="Enter meter readings" note="Fill the trucks you have. Leave the rest empty." wide saveLabel="Save readings" onClose={() => (Object.keys(saved).length ? onSaved() : onClose())} initial={{ read_on: today() }} fields={[{ name: 'read_on', label: 'Read on', type: 'date', required: true }]}
    onSave={async (f) => {
      const filled = list.filter((t) => (f[t.id] ?? '') !== '');
      if (!filled.length) throw new Error('Write at least one reading');
      const wrong = {}; const done = {};
      for (const t of filled) await api.post('/service/readings', { read_on: f.read_on, rows: [{ vehicle_id: t.id, km: f[t.id] }] }).then(() => { done[t.id] = true; }, (e) => { if (e.offline) throw e; wrong[t.id] = e.message; });
      setBad(wrong); setSaved((s) => ({ ...s, ...done }));
      const n = Object.keys(done).length;
      if (Object.keys(wrong).length) throw new Error(`${n ? `${n} saved. ` : ''}Correct the ${Object.keys(wrong).length === 1 ? 'one' : Object.keys(wrong).length} marked in red.`);
      toast(`${n} reading${n === 1 ? '' : 's'} saved`); onSaved();
    }}>
    {(form, set) => <ul className="wide meter-grid">{list.map((t) => { const v = Number(form[t.id]); const odd = form[t.id] && t.read_on && (v < t.read_km ? `Less than ${number(t.read_km)} on ${date(t.read_on)}` : v > t.km_now + 15000 ? 'Much more than expected' : ''); return <li key={t.id} className={bad[t.id] ? 'field-bad' : ''}><label htmlFor={`m${t.id}`}><Plate small no={t.vehicle_no} /></label><input id={`m${t.id}`} type="number" inputMode="numeric" min="0" step="1" placeholder={t.read_on ? `about ${number(t.km_now)}` : 'km'} aria-invalid={bad[t.id] ? true : undefined} value={form[t.id] ?? ''} onChange={(e) => { setBad((b) => ({ ...b, [t.id]: '' })); set({ [t.id]: e.target.value }); }} />{(bad[t.id] || odd) && <small className={bad[t.id] ? 'text-red' : 'text-amber'}>{bad[t.id] || odd}</small>}</li>; })}</ul>}
  </FormDialog>;
}
function Done({ truck, trucks, items, onClose, onSaved }) {
  const { toast } = useFeedback();
  const active = items.filter((i) => i.is_active);
  return <FormDialog title="Record a service" note={truck?.vehicle_no} onClose={onClose} initial={{ vehicle_id: truck?.id || '', done_on: today() }}
    fields={(f) => { const t = trucks.find((x) => x.id === f.vehicle_id); return [!truck && { name: 'vehicle_id', label: 'Truck', type: 'picker', required: true, options: trucks.map((x) => ({ id: x.id, label: x.vehicle_no })) }, { name: 'done_on', label: 'Done on', type: 'date', required: true }, { name: 'km', label: 'Meter reading, km', type: 'number', required: true, hint: t?.read_on ? `About ${number(t.km_now)} km now` : 'Read it from the dashboard' }, { heading: 'What was done', note: 'Only these start again from zero' }, ...active.map((i) => ({ name: `i${i.id}`, label: i.name, type: 'check', wide: false }))]; }}
    onSave={async (f) => { const done = active.filter((i) => f[`i${i.id}`]); if (!done.length) throw new Error('Tick what was done'); await api.post('/service/done', { vehicle_id: f.vehicle_id, done_on: f.done_on, km: f.km, item_ids: done.map((i) => i.id) }); toast('Service recorded'); onSaved(); }} />;
}
const every = (i) => [i.every_km && `${number(i.every_km)} km`, i.every_days && `${i.every_days} days`].filter(Boolean).join(' or ');
function PlanDialog({ items, onClose, onChanged }) {
  const { toast } = useFeedback();
  const [edit, setEdit] = useState(null);
  if (edit) return <FormDialog key={edit.id || 'new'} title={edit.id ? 'Edit service' : 'Add a service'} onClose={() => setEdit(null)} initial={{ name: edit.name || '', every_km: edit.every_km || '', every_days: edit.every_days || '', is_active: edit.is_active ?? true }}
    fields={[{ name: 'name', label: 'What is done', required: true, max: 80, wide: true }, { name: 'every_km', label: 'After how many km', type: 'number' }, { name: 'every_days', label: 'After how many days', type: 'number', hint: 'Fill one or both. Whichever comes first counts.' }, edit.id && { name: 'is_active', label: 'In use', type: 'check', hint: 'Untick to stop watching this service' }]}
    onSave={async (f) => { if (edit.id) await api.put(`/service/items/${edit.id}`, f); else await api.post('/service/items', f); toast('Plan saved'); onChanged(); setEdit(null); }} />;
  return <Dialog title="Service plan" note="The same plan is used for all your own trucks." onClose={onClose} foot={<><Button onClick={onClose}>Close</Button><Button kind="primary" onClick={() => setEdit({})}>Add a service</Button></>}><Table rows={items} onRow={setEdit} empty="No services in the plan yet." columns={[{ key: 'n', label: 'Service', main: true, render: (i) => <>{i.name} {!i.is_active && <Tag>Not in use</Tag>}</> }, { key: 'e', label: 'Every', render: every }]} /></Dialog>;
}
export function Service() {
  const { params } = useRoute();
  const load = useLoad('/service');
  const can = useCan();
  const [search, setSearch] = useState(params.get('truck') || '');
  const [only, setOnly] = useState(false);
  const [open, setOpen] = useState(null);
  const write = can('fleet.write');
  const done = () => { setOpen(null); load.reload(); };
  return <>
    <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Truck number" /><label className="check"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />Only what is due</label>{write && load.data && <><Button kind="primary" onClick={() => setOpen({ readings: true })}>Enter meter readings</Button><Button onClick={() => setOpen({ done: true })}>Record a service</Button><Button kind="quiet" onClick={() => setOpen({ plan: true })}>Edit the plan</Button></>}</div>
    <Loaded load={load}>{(d) => {
      const by = new Map();
      for (const x of itemsLeft(d.due)) by.set(x.vehicle_id, [...(by.get(x.vehicle_id) || []), x]);
      const rows = d.trucks.map((t) => { const list = by.get(t.id) || []; return { ...t, known: list.filter((x) => x.done_on !== null), never: list.filter((x) => x.done_on === null), near: list[0]?.near ?? Infinity }; })
        .filter((t) => matches(search, t.vehicle_no) && (!only || t.known.some((x) => ['late', 'soon'].includes(toneOf(x))))).sort((a, b) => (a.near === b.near ? a.vehicle_no.localeCompare(b.vehicle_no) : a.near - b.near));
      return <Panel flush><Table rows={rows} tone={(t) => (t.near < 0 ? 'red' : t.known.some((x) => toneOf(x) === 'soon') ? 'amber' : '')} empty={only ? 'No service is due.' : 'No trucks match. Your own trucks show here.'} columns={[
        { key: 'v', label: 'Truck', main: true, render: (t) => <Plate small no={t.vehicle_no} id={t.id} /> }, { key: 'm', label: 'Meter', render: (t) => (t.read_on ? <span className="meter-at">{number(t.km_now)} km<small>{number(t.read_km)} on {date(t.read_on)}</small></span> : <span className="quiet">No reading yet</span>) },
        { key: 's', label: 'Left to each service', render: (t) => <div className="lefts">{t.known.map((x) => <Left key={x.item_id} item={x} />)}{t.never.length > 0 && <span className="left none">{t.known.length ? `Never recorded: ${t.never.map((x) => x.name.toLowerCase()).join(', ')}` : 'Record the last services to start counting'}</span>}</div> },
        write && { key: 'x', label: '', action: true, render: (t) => <Button onClick={() => setOpen({ done: true, truck: t })}>Record</Button> }]} /></Panel>;
    }}</Loaded>
    {open?.readings && <Readings trucks={load.data.trucks} onClose={() => setOpen(null)} onSaved={done} />}
    {open?.done && <Done truck={open.truck} trucks={load.data.trucks} items={load.data.items} onClose={() => setOpen(null)} onSaved={done} />}
    {open?.plan && <PlanDialog items={load.data.items} onClose={() => setOpen(null)} onChanged={load.reload} />}
  </>;
}

// ================================================================ what drivers report
function Answer({ report, onClose, onSaved }) {
  const { toast } = useFeedback();
  const serious = report.faults.some((x) => ['brakes', 'tyres'].includes(x));
  return <FormDialog title="Answer the report" note={`${report.vehicle_no}: ${report.faults.join(', ') || report.notes}`} saveLabel="Send answer" onClose={onClose} initial={{ answer: '', workshop: serious, off_road: serious }}
    fields={(f) => [{ name: 'answer', label: 'What you decided', type: 'textarea', required: true, wide: true, placeholder: 'Pads changed, he can go', hint: serious ? (f.workshop && f.off_road ? 'The truck may start again when the workshop job is finished' : 'The truck may start again once you answer') : undefined }, { name: 'workshop', label: 'Make a workshop job from it', type: 'check' }, f.workshop && { name: 'off_road', label: 'The truck cannot run until this is finished', type: 'check', hint: 'Not used when the truck is on a trip now' }]}
    onSave={async (f) => { await api.post(`/checks/${report.id}/answer`, { answer: f.answer, workshop: Boolean(f.workshop), off_road: Boolean(f.workshop && f.off_road) }); toast(f.workshop ? 'Answered, and a workshop job was made' : 'Answered'); onSaved(); }} />;
}
const nth = (n) => (n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`);
export function Reports({ onAnswered }) {
  const { params } = useRoute();
  const [which, setWhich] = useState('open');
  const [search, setSearch] = useState(params.get('truck') || '');
  const [open, setOpen] = useState(null);
  const load = useLoad(`/checks${which === 'all' ? '?all=true' : ''}`);
  const can = useCan();
  return <>
    <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Truck, driver or fault" /><select aria-label="Which reports" value={which} onChange={(e) => setWhich(e.target.value)}><option value="open">To answer</option><option value="done">Answered</option><option value="all">All checks, also the good ones</option></select></div>
    <Loaded load={load}>{(all) => {
      const rows = all.filter((c) => (which === 'all' || c.status === which) && matches(search, c.vehicle_no, c.driver_name, ...c.faults, c.notes));
      if (!rows.length) return <Panel><Empty>{which === 'open' ? 'No report is waiting. Drivers check their truck on the phone before a trip, and anything they mark red comes here.' : 'Nothing here.'}</Empty></Panel>;
      return <ul className="reports">{rows.map((c) => (
        <li key={c.id} className={`panel report ${c.status === 'open' ? (c.faults.some((x) => ['brakes', 'tyres'].includes(x)) ? 'red' : 'amber') : ''}`}>
          <div className="report-head"><Plate small no={c.vehicle_no} id={c.vehicle_id} />{c.faults.map((x) => <Tag key={x} tone={['brakes', 'tyres'].includes(x) ? 'red' : 'amber'}>{words(x)}</Tag>)}{!c.faults.length && <Tag tone={c.status === 'ok' ? 'green' : 'amber'}>{c.status === 'ok' ? 'All good' : 'Note'}</Tag>}{c.faults.length > 0 && c.times > 1 && <span className="again"><AlertTriangle size={14} aria-hidden />{nth(c.times)} time in 60 days</span>}</div>
          <p className="quiet">{c.driver_name || 'Driver not known'}, {dateTime(c.checked_at)}{c.odometer_km ? `, meter ${number(c.odometer_km)} km` : ''}</p>
          {c.notes && <p>{c.notes}</p>}
          {c.photos?.length > 0 && <div className="photos">{c.photos.map((p) => <Photo key={p.id} file={p} label={`${c.vehicle_no}, ${p.label || 'photo'}`} />)}</div>}
          {c.answer && <p><strong>Answer:</strong> {c.answer} <span className="quiet">{[c.answered_by_name, dateTime(c.answered_at)].filter(Boolean).join(', ')}</span></p>}
          {c.status === 'open' && <div className="actions">{can('fleet.write') && <Button kind="primary" onClick={() => setOpen(c)}>Answer</Button>}{c.driver_phone && <a className="btn btn-plain" href={`tel:${c.driver_phone}`}><Phone size={16} aria-hidden />Call driver</a>}</div>}
        </li>))}</ul>;
    }}</Loaded>
    {open && <Answer report={open} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); load.reload(); onAnswered(); }} />}
  </>;
}
