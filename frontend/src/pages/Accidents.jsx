import { useState } from 'react';
import { api } from '../lib/api.js';
import { addDays, date, fullDate, money, today } from '../lib/format.js';
import { go, useCan, useLoad } from '../lib/hooks.js';
import { driverOptions, truckOptions, useMasters } from '../lib/masters.js';
import { Button, editable, Empty, Facts, Files, FormDialog, Loaded, matches, Notice, Page, Panel, Plate, SearchBox, Table, Tabs, Tag, useFeedback, Warn } from '../ui.jsx';
import './fleet-pages.css';

const next = (a) => (a.next_on ? a.next_on < today() ? <Warn>Was due {date(a.next_on)}</Warn> : a.next_on === today() ? 'Today' : a.next_on === addDays(today(), 1) ? 'Tomorrow' : date(a.next_on) : 'No date');

function AccidentForm({ accident, onClose, onSaved }) {
  const lists = useMasters('vehicles', 'drivers');
  const can = useCan();
  const { toast } = useFeedback();
  const all = can('trips.approve');
  if (!lists) return null;
  const trucks = truckOptions(lists.vehicles).map(({ id, label }) => ({ id, label }));
  if (accident && !trucks.some((t) => t.id === accident.vehicle_id)) trucks.push({ id: accident.vehicle_id, label: accident.vehicle_no });
  const drivers = driverOptions(lists.drivers);
  if (accident?.driver_id && !drivers.some((d) => d.id === accident.driver_id)) drivers.push({ id: accident.driver_id, label: accident.driver_name });
  return <FormDialog wide title={accident ? 'Edit accident' : 'Report an accident'} onClose={onClose}
    initial={accident ? { ...editable(accident, ['vehicle_id', 'driver_id', 'happened_on', 'place', 'what_happened', 'next_step', 'next_on', 'status', ...(all ? ['police_ref', 'claim_no'] : [])]), ...(all && { injured: accident.injured, damage_cost: Number(accident.damage_cost) || '', claim_received: Number(accident.claim_received) || '' }) } : { happened_on: today(), status: 'open', next_step: 'Tell the insurance company', next_on: today() }}
    fields={(f) => [
      { name: 'vehicle_id', label: 'Truck', type: 'picker', required: true, options: trucks }, { name: 'happened_on', label: 'Date', type: 'date', required: true }, { name: 'place', label: 'Place' },
      { name: 'driver_id', label: 'Driver', type: 'picker', options: drivers, hint: accident ? undefined : 'Leave blank to fill it from that day’s trip' }, { name: 'what_happened', label: 'What happened', type: 'textarea', required: true, wide: true }, (all || !accident) && { name: 'injured', label: 'Someone was hurt', type: 'check' },
      { heading: 'What is to be done next' }, f.status !== 'closed' && { name: 'next_step', label: 'Next step', placeholder: 'Surveyor visit, police report, claim papers' }, f.status !== 'closed' && { name: 'next_on', label: 'On which day', type: 'date', required: true, hint: 'You are reminded two days before' },
      accident && { name: 'status', label: 'Is it finished?', type: 'select', options: [['open', 'Still open'], ['closed', 'Finished, nothing left to do']] },
      all && { heading: 'Police, claim and cost', note: 'Only the owner and managers see these' }, all && { name: 'police_ref', label: 'Police report number' }, all && { name: 'claim_no', label: 'Insurance claim number' }, all && { name: 'damage_cost', label: 'Cost of the damage', type: 'money' }, all && { name: 'claim_received', label: 'Received from insurance', type: 'money' }
    ]}
    onSave={async (f) => { const saved = accident ? await api.put(`/accidents/${accident.id}`, f) : await api.post('/accidents', f); toast(accident ? 'Accident saved' : 'Accident recorded. Now add the photos.'); onSaved(saved); }} />;
}

function Detail({ id }) {
  const load = useLoad('/accidents');
  const can = useCan();
  const [open, setOpen] = useState(false);
  const a = load.data?.find((x) => x.id === id);
  const write = can('fleet.write');
  return (
    <Page back={['accidents', '#/accidents']} title={a ? <><Plate no={a.vehicle_no} id={a.vehicle_id} />{fullDate(a.happened_on)}<Tag value={a.status}>{a.status === 'open' ? 'Open' : 'Finished'}</Tag></> : 'Accident'} note={a?.place} actions={a && write && <Button onClick={() => setOpen(true)}>{a.status === 'open' ? 'Edit or finish' : 'Edit'}</Button>}>
      <Loaded load={load}>{() => (a ? (
        <div className="stack">
          {a.status === 'open' && <Notice tone={a.next_on < today() ? 'red' : a.next_on <= addDays(today(), 2) ? 'amber' : 'blue'}><strong>Next: {a.next_step || 'step not written'}</strong>, {a.next_on ? `${a.next_on < today() ? 'was due ' : 'by '}${fullDate(a.next_on)}` : 'no date'}.</Notice>}
          <div className="cols cols-2">
            <Panel title="What happened"><p className="keep-lines">{a.what_happened}</p><div style={{ marginTop: 14 }}><Facts items={[['Driver', a.driver_id ? <a href={`#/drivers/${a.driver_id}`}>{a.driver_name}</a> : 'Not known'], ['Trip', a.trip_id ? <a href={`#/trips/${a.trip_id}`}>{a.lr_number}</a> : 'Not on a trip'], 'injured' in a && ['Anyone hurt', a.injured ? 'Yes' : 'No', a.injured ? 'red' : '']]} /></div></Panel>
            {'damage_cost' in a && <Panel title="Police, claim and cost" note="Only the owner and managers see this"><Facts items={[['Police report', a.police_ref || 'Not entered'], ['Claim number', a.claim_no || 'Not entered'], ['Cost of the damage', money(a.damage_cost)], ['Received from insurance', money(a.claim_received)], Number(a.damage_cost) > 0 && [a.damage_cost - a.claim_received > 0 ? 'Paid by you so far' : 'Fully paid by insurance', money(Math.max(0, a.damage_cost - a.claim_received)), a.damage_cost - a.claim_received > 0 ? 'red' : 'green']]} /></Panel>}
          </div>
          <Panel><Files type="accident" id={id} canAdd={write} label="Photos, police report and claim papers" /></Panel>
        </div>
      ) : <Panel><Empty>This accident is not in the list.</Empty></Panel>)}</Loaded>
      {open && <AccidentForm accident={a} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); load.reload(); }} />}
    </Page>
  );
}

function List() {
  const load = useLoad('/accidents');
  const can = useCan();
  const [tab, setTab] = useState('open');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const seeMoney = load.data?.some((a) => 'damage_cost' in a);
  return (
    <Page title="Accidents" note="Every open one has a next step with a date, so no claim is missed." actions={can('fleet.write') && <Button kind="primary" onClick={() => setAdding(true)}>Report an accident</Button>}>
      <Tabs value={tab} onChange={setTab} items={[['open', 'Open', load.data?.filter((a) => a.status === 'open').length], ['closed', 'Finished'], ['all', 'All']]} />
      <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Truck, driver or place" /></div>
      <Loaded load={load}>{(rows) => <Panel flush><Table rows={rows.filter((a) => (tab === 'all' || a.status === tab) && matches(search, a.vehicle_no, a.driver_name, a.place, a.what_happened))} onRow={(a) => go(`/accidents/${a.id}`)} tone={(a) => (a.overdue ? 'red' : '')} empty={search ? 'Nothing matches.' : tab === 'open' ? 'No open accidents. If one happens, report it here with photos on the same day.' : 'Nothing here.'} columns={[
        { key: 'v', label: 'Truck', main: true, render: (a) => <><Plate small no={a.vehicle_no} /> {tab === 'all' && <Tag value={a.status}>{a.status === 'open' ? 'Open' : 'Finished'}</Tag>}</> }, { key: 'd', label: 'Date', render: (a) => <>{date(a.happened_on)}<small>{a.place}</small></> }, { key: 'w', label: 'What happened', render: (a) => <span className="two-lines">{a.what_happened}</span> }, { key: 'p', label: 'Driver', render: (a) => a.driver_name || '–' },
        { key: 'n', label: 'Next step', render: (a) => (a.status === 'open' ? <>{next(a)}<small>{a.next_step}</small></> : '–') }, seeMoney && { key: 'c', label: 'Damage', num: true, render: (a) => <>{Number(a.damage_cost) ? money(a.damage_cost) : '–'}{Number(a.claim_received) > 0 && <small>{money(a.claim_received)} received</small>}</> }]} /></Panel>}</Loaded>
      {adding && <AccidentForm onClose={() => setAdding(false)} onSaved={(a) => go(`/accidents/${a.id}`)} />}
    </Page>
  );
}
export default function Accidents({ parts }) { return parts[0] ? <Detail key={parts[0]} id={parts[0]} /> : <List />; }
