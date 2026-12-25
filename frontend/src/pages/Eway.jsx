import { Clock, ExternalLink, FileWarning, Phone, TimerOff } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api.js';
import { addDays, date, number, route, stages, today } from '../lib/format.js';
import { useCan, useLoad } from '../lib/hooks.js';
import { Button, Empty, FormDialog, Loaded, matches, Page, Panel, Plate, SearchBox, Tag, useFeedback } from '../ui.jsx';
import { CopyButton } from './ops.jsx';
import './fleet-pages.css';

const site = 'https://ewaybillgst.gov.in';
const dayOf = (at) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(at));
/** "4 pm today", "8 am tomorrow", "8 am on 27 Dec" */
const hour = (at) => {
  const time = new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', timeZone: 'Asia/Kolkata' }).toLowerCase();
  const day = dayOf(at);
  return `${time} ${day === today() ? 'today' : day === addDays(today(), 1) ? 'tomorrow' : day === addDays(today(), -1) ? 'yesterday' : `on ${date(day)}`}`;
};
const ends = (t) => { const d = t.eway_valid_until; return d < today() ? `Ended at midnight, ${date(d)}` : d === today() ? 'Ends tonight at 12' : d === addDays(today(), 1) ? 'Ends tomorrow night at 12' : `Ends at midnight, ${date(d)}`; };
/** Ordinary cargo gets one day for every 200 km or part of it. */
const daysFor = (km) => (Number(km) > 0 ? Math.ceil(Number(km) / 200) : 0);
const suggest = (trip, km) => { const n = daysFor(km); return n ? addDays(trip.eway_valid_until > today() ? trip.eway_valid_until : today(), n) : ''; };

function stateOf(t, now) {
  if (!t.eway_bill_no || !t.eway_valid_until) return 'missing';
  if (now > new Date(t.extend_until).getTime()) return 'over';
  if (now >= new Date(t.extend_from).getTime()) return 'open';
  return t.eway_valid_until === today() ? 'today' : 'later';
}
const groups = [
  ['missing', 'No bill, or no end date', 'Write the number and date from the bill, so you are warned in time.', FileWarning],
  ['over', 'Ended, and too late to extend', 'The truck should not move on this bill. Ask the party or the mine for a new one.', TimerOff],
  ['open', 'Extend now', 'The e-way bill site accepts it at this hour.', Clock],
  ['today', 'Ends tonight', 'Extend it once the time comes, if the truck will not arrive before midnight.', Clock],
  ['later', 'Ends later', undefined, Clock]
];

function BillForm({ trip, state, onClose, onSaved }) {
  const { toast } = useFeedback();
  const extending = ['open', 'over', 'today'].includes(state);
  const first = trip.eway_valid_until && !extending ? trip.eway_valid_until : suggest(trip, trip.distance_km) || trip.eway_valid_until || '';
  const hint = (f) => { const day = suggest(trip, f.km_left); return day ? `For ${number(f.km_left)} km it is usually ${date(day)}. Use the date the site shows.` : 'Copy it from the bill.'; };
  return <FormDialog title={state === 'missing' ? 'Add e-way bill' : state === 'later' ? 'Change e-way bill' : 'Save the new date'} note={`${trip.vehicle_no}, ${trip.lr_number}`} onClose={onClose} initial={{ eway_bill_no: trip.eway_bill_no || '', km_left: trip.distance_km ? Number(trip.distance_km) : '', eway_valid_until: first }}
    fields={[{ name: 'eway_bill_no', label: 'E-way bill number', required: true, max: 20, placeholder: '12 digits', wide: true }, { name: 'km_left', label: state === 'missing' ? 'Distance, km' : 'Distance left, km', type: 'number', hint: 'One day for each 200 km, ordinary cargo', then: (km) => { const day = suggest(trip, km); return day ? { eway_valid_until: day } : {}; } }, { name: 'eway_valid_until', label: 'Valid until', type: 'date', required: true, hint }]}
    onSave={async (f) => { await api.patch(`/trips/${trip.id}/eway`, { eway_bill_no: f.eway_bill_no, eway_valid_until: f.eway_valid_until }); toast(`${trip.vehicle_no}: valid until ${date(f.eway_valid_until)}`); onSaved(); }} />;
}

function Bill({ trip: t, state, write, onEdit }) {
  return (
    <li className={`ebill ebill-${state}`}>
      <div className="ebill-truck"><CopyButton text={t.vehicle_no} what="Truck number"><Plate small no={t.vehicle_no} /></CopyButton><small><a href={`#/trips/${t.id}`}>{t.lr_number}</a>, {stages[t.status].toLowerCase()}{t.stopped_at !== null && <> <Tag tone="red">Stopped{t.stopped_at ? ` at ${t.stopped_at}` : ''}</Tag></>}</small><small>{route(t.mine_name, t.factory_name)}{t.distance_km ? `, ${number(t.distance_km)} km` : ''}</small></div>
      <div className="ebill-when">
        {t.eway_bill_no ? <CopyButton text={t.eway_bill_no} what="Bill number"><b>{t.eway_bill_no.replace(/(\d{4})(?=\d)/g, '$1 ')}</b></CopyButton> : <strong className="text-red">No bill number</strong>}
        {t.eway_valid_until ? <><span className={['over', 'open'].includes(state) ? 'text-red' : ''}>{ends(t)}</span><small>{state === 'over' ? `It could be extended until ${hour(t.extend_until)}` : `Extend between ${hour(t.extend_from)} and ${hour(t.extend_until)}`}</small></> : <span className="text-red">No end date</span>}
      </div>
      <div className="actions">{t.driver_phone ? <a className="btn btn-plain" href={`tel:${t.driver_phone}`}><Phone size={16} aria-hidden />{t.driver_name}</a> : <span className="quiet">{t.driver_name}, no phone</span>}
        {write && <Button kind={['missing', 'open', 'over'].includes(state) ? 'primary' : 'plain'} onClick={() => onEdit(t, state)}>{state === 'missing' ? 'Add bill' : state === 'later' ? 'Change' : 'Save new date'}</Button>}</div>
    </li>
  );
}

export default function Eway() {
  const load = useLoad('/trips/eway', { every: 60000 });
  const can = useCan();
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(null);
  const now = Date.now();
  return (
    <Page title="E-way bills" note="Trucks that are loading or on the road, by when their bill ends. A bill ends at midnight of its last day." actions={<a className="btn btn-plain" href={site} target="_blank" rel="noreferrer"><ExternalLink size={16} aria-hidden />Open the e-way bill site</a>}>
      <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Truck, driver, bill or party" /></div>
      <Loaded load={load}>{(all) => {
        const rows = all.filter((t) => matches(search, t.vehicle_no, t.driver_name, t.eway_bill_no, t.factory_name, t.lr_number)).map((t) => ({ t, state: stateOf(t, now) }));
        if (!rows.length) return <Panel><Empty>{all.length ? 'No truck matches.' : 'No truck is loading or on the road. Bills show here once a trip starts.'}</Empty></Panel>;
        return <div className="stack">{groups.map(([key, title, note, Icon]) => { const list = rows.filter((r) => r.state === key); return list.length > 0 && <Panel key={key} flush className={`ebills-${key}`} title={<span className="with-icon"><Icon size={19} aria-hidden />{title} ({list.length})</span>} note={note}><ul>{list.map(({ t }) => <Bill key={t.id} trip={t} state={key} write={can('trips.write')} onEdit={(trip, state) => setOpen({ trip, state })} />)}</ul></Panel>; })}</div>;
      }}</Loaded>
      {open && <BillForm {...open} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); load.reload(); }} />}
    </Page>
  );
}
