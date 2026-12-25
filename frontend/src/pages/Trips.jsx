import { AlertTriangle, Ban } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { api, queryString } from '../lib/api.js';
import { addDays, date, dateTime, haltTypes, money, moneyExact, moneyShort, number, route, since, stages, today, tons, words } from '../lib/format.js';
import { go, useCan, useDebounced, useLoad, useRoute } from '../lib/hooks.js';
import { driverOptions, nameOptions, orderOptions, truckOptions, useMasters } from '../lib/masters.js';
import { Button, Dialog, editable, Facts, Files, FormDialog, ImportDialog, Loaded, MoreMenu, Notice, Page, Panel, Plate, SearchBox, Table, Tabs, Tag, useFeedback, Warn } from '../ui.jsx';
import { CashForm } from './Drivers.jsx';
import { TripRoad } from '../motion.jsx';
import LorryReceipt from './LorryReceipt.jsx';
import { readable, startTrip } from './ops.jsx';
import './fleet-pages.css';

const costKeys = ['diesel_litres', 'diesel_cost', 'driver_allowance', 'toll', 'other_expenses', 'hire_charges', 'diesel_by_driver', 'toll_by_driver'];
const tripKeys = ['trip_date', 'lr_number', 'vehicle_id', 'driver_id', 'delivery_order_id', 'mine_id', 'factory_id', 'distance_km', 'weight_tons', 'rate_per_ton', 'received_tons', 'return_party_id', 'return_from_name', 'return_to_name', 'return_weight_tons', 'return_rate_per_ton', 'return_notes', 'notes', 'goods', 'eway_bill_no', 'eway_valid_until'];
const blankZero = (v) => (Number(v) === 0 ? '' : v);

/** One day for every 200 km or part of it, counted to midnight of the next day. */
const ewayHint = (km) => (Number(km) > 0 ? `For ${number(km)} km, a bill made today normally ends on ${date(addDays(today(), Math.ceil(Number(km) / 200)))}. Copy the date from the bill.` : 'Copy it from the bill. You are warned the day before.');

/** Everything that speaks against sending this truck and driver, before the form is saved. */
function ReadyCheck({ form, km }) {
  const can = useCan();
  const path = form.vehicle_id ? `/trips/ready${queryString({ vehicle_id: form.vehicle_id, driver_id: form.driver_id, order_id: form.delivery_order_id, mine_id: form.mine_id, factory_id: form.factory_id, km, tons: form.weight_tons })}` : null;
  const load = useLoad(useDebounced(path));
  const r = load.data;
  if (!path) return null;
  if (!r) return <p className="quiet">{load.error ? `The papers could not be checked. ${load.error.message}` : 'Checking papers and licence…'}</p>;
  const bad = r.hard.length + r.stop.length;
  const known = km || form.delivery_order_id || (form.mine_id && form.factory_id);
  const back = known ? `Back by ${date(r.until)}, by the usual days of this route. ` : '';
  if (!bad && !r.warn.length) return <details className="ready fine"><summary>All fine{form.driver_id ? '' : ' with the truck'}</summary><p>{back}Insurance, fitness, permit and PUC {form.driver_id ? 'and the driver’s licence ' : ''}{known ? 'last until then' : 'are valid today'}. No unpaid challans and no open report on brakes or tyres.</p></details>;
  const later = form.status === 'planned' ? 'You can plan it now. This has to be settled before it starts.' : can('trips.approve') ? 'When you save, you are asked for a reason to allow it.' : 'Only the owner or a manager can allow it. You can save the trip as planned.';
  return (
    <div className={`ready ${bad ? 'stop' : 'warn'}`} role="status">
      <strong>{r.hard.length ? 'This truck cannot start' : r.stop.length ? 'Not ready to start' : 'Good to go, but look at this'}</strong>
      <ul>{[...r.hard, ...r.stop].map((x) => <li key={x}><Ban size={15} aria-hidden />{readable(x)}</li>)}{r.warn.map((x) => <li key={x} className="soft"><AlertTriangle size={15} aria-hidden />{readable(x)}</li>)}</ul>
      {r.hard.length > 0 ? <small>{can('fleet.write') ? <a href="#/workshop/reports">Driver reports</a> : 'Ask the office to answer the driver’s report.'}</small> : r.stop.length > 0 && <small>{back}{later}</small>}
    </div>
  );
}
/** What the rate list says, when nobody has typed a rate and the order has none. */
function ListRate({ mine, party, day, saved, set }) {
  const load = useLoad(mine && party && day ? `/rates/for${queryString({ mine_id: mine, factory_id: party, date: day })}` : null);
  if (!load.data?.rate) return null;
  const by = load.data.diesel_price ? `, at diesel ${moneyExact(load.data.diesel_price)}` : '';
  return saved ? <>The rate list says {moneyExact(load.data.rate)}{by}. <button type="button" className="link-btn" onClick={() => set(load.data.rate)}>Use it</button></> : <>Left blank, it becomes {moneyExact(load.data.rate)} from the rate list{by}.</>;
}
/** Loaded against received, and how much of it is more than the party lets pass. */
const shortText = (t) => { const over = Number(t.shortage_over_tons || 0); const all = Number(t.shortage_tons); return over >= all ? tons(all) : over > 0 ? `${tons(all)}, ${tons(over)} above the party’s limit` : `${tons(all)}, within the party’s limit`; };

function costFields({ market, seeMoney }) {
  return [
    market && seeMoney && { name: 'hire_charges', label: 'Truck hire you pay', type: 'money', hint: 'Shows up in Hired trucks as owed to the owner' },
    { name: 'diesel_litres', label: 'Diesel, litres', type: 'number' }, { name: 'diesel_cost', label: 'Diesel cost', type: 'money' }, { name: 'toll', label: 'Toll', type: 'money' },
    { name: 'driver_allowance', label: 'Driver bhatta', type: 'money' }, { name: 'other_expenses', label: 'Other costs', type: 'money' },
    !market && { name: 'diesel_by_driver', label: 'Driver paid for the diesel in cash', type: 'check', wide: false }, !market && { name: 'toll_by_driver', label: 'Driver paid the toll in cash', type: 'check', wide: false }
  ];
}

export function TripForm({ trip, copy, onClose, onSaved }) {
  const can = useCan();
  const lists = useMasters('vehicles', 'drivers', 'mines', 'factories', 'orders', 'routes');
  const { toast, confirm } = useFeedback();
  const seeMoney = can('money.view');
  const put = useRef(null); // lets a hint fill a field
  const [seen] = useState(trip?.updated_at); // the page behind refreshes by itself, but this form shows the trip as it was when it opened
  if (!lists) return <Dialog title={trip ? 'Edit trip' : 'New trip'} onClose={onClose}><p className="quiet">Loading trucks and drivers…</p></Dialog>;
  const source = trip || copy;
  const initial = { ...editable(source, [...tripKeys, ...costKeys]) };
  costKeys.forEach((k) => { initial[k] = typeof source?.[k] === 'boolean' ? source[k] : blankZero(initial[k]); });
  if (!trip) Object.assign(initial, { trip_date: today(), status: 'loading', lr_number: '', received_tons: '', ...(copy ? { eway_bill_no: '', eway_valid_until: '', weight_tons: '', diesel_litres: '', diesel_cost: '' } : {}) });
  const truck = (id) => lists.vehicles.find((v) => v.id === id);
  const orders = orderOptions(lists.orders);
  if (source?.delivery_order_id && !orders.some((o) => o.id === source.delivery_order_id)) orders.push({ id: source.delivery_order_id, label: source.do_number });
  const vehicles = truckOptions(lists.vehicles);
  if (trip && !truck(trip.vehicle_id)) vehicles.push({ id: trip.vehicle_id, label: trip.vehicle_no, hint: 'Archived' });
  const drivers = driverOptions(lists.drivers);
  if (trip?.driver_id && !drivers.some((d) => d.id === trip.driver_id)) drivers.push({ id: trip.driver_id, label: trip.driver_name, hint: 'Archived' });

  const fields = (f) => {
    const order = lists.orders.find((o) => o.id === f.delivery_order_id);
    const path = lists.routes.find((r) => r.mine_id === f.mine_id && r.factory_id === f.factory_id);
    const past = f.trip_date < today();
    const market = truck(f.vehicle_id)?.ownership === 'market' || (trip?.ownership === 'market' && f.vehicle_id === trip.vehicle_id);
    const checks = trip ? trip.status === 'planned' || (['loading', 'in_transit'].includes(trip.status) && (f.vehicle_id !== trip.vehicle_id || f.driver_id !== trip.driver_id)) : f.status !== 'delivered';
    const showReturn = f.show_return || f.return_party_id || Number(f.return_weight_tons) > 0;
    return [
      { name: 'trip_date', label: 'Date', type: 'date', required: true, then: (v) => (!trip && v < today() ? { status: 'delivered' } : {}) },
      { name: 'vehicle_id', label: 'Truck', type: 'picker', required: true, options: vehicles, then: (_v, option, now) => { const usual = lists.drivers.find((d) => d.id === option?.row?.last_driver_id || d.current_vehicle_id === option?.id); return usual && !now.driver_id && !now.driver_name && usual.status !== 'vacation' ? { driver_id: usual.id } : {}; } },
      { name: 'driver_id', label: 'Driver', type: 'picker', required: true, options: drivers, custom: (now) => ({ label: 'Add new driver', value: now.driver_id ? '' : now.driver_name }), then: (_v, option) => ({ driver_name: option?.custom || '' }), hint: !f.driver_id && f.driver_name ? 'New driver, added when you save' : undefined },
      !trip && { name: 'status', label: 'Where is it now?', type: 'select', options: past ? [['delivered', 'Already delivered'], ['in_transit', 'Still on the road']] : [['planned', 'Planned, not started'], ['loading', 'Loading at the mine'], ['in_transit', 'On the road'], ['delivered', 'Already delivered']] },
      { name: 'delivery_order_id', label: 'Delivery order', type: 'picker', options: orders, then: (_v, option) => (option?.row ? { mine_id: option.row.mine_id || '', factory_id: option.row.factory_id || '', ...(option.row.rate_per_ton ? { rate_per_ton: option.row.rate_per_ton } : {}) } : {}), hint: order && Number(f.weight_tons) > Number(order.pending_tons) && !trip ? `Only ${tons(order.pending_tons)} is left on this D.O.` : undefined },
      checks && { name: 'ready', node: <ReadyCheck form={f} km={f.distance_km || path?.distance_km} /> },
      { name: 'lr_number', label: 'LR number', placeholder: 'Blank gives the next number', upper: true },
      order?.mine_id ? null : { name: 'mine_id', label: 'From mine', type: 'picker', options: nameOptions(lists.mines) },
      order?.factory_id ? null : { name: 'factory_id', label: 'To party', type: 'picker', options: nameOptions(lists.factories) },
      { name: 'distance_km', label: 'Distance, km', type: 'number', placeholder: path ? `${number(path.distance_km)} from the route` : '', hint: f.mine_id && f.factory_id && !path ? 'No route saved for this pair. Add one in Settings to fill this by itself.' : undefined },
      { name: 'weight_tons', label: 'Loaded weight, tons', type: 'number' },
      seeMoney && { name: 'rate_per_ton', label: 'Rate per ton', type: 'money', hint: Number(f.weight_tons) * Number(f.rate_per_ton) > 0 ? `Freight ${money(f.weight_tons * f.rate_per_ton)}` : f.rate_per_ton === '' && !order?.rate_per_ton && f.mine_id && f.factory_id ? <ListRate mine={f.mine_id} party={f.factory_id} day={f.trip_date} saved={Boolean(trip) && trip.mine_id === f.mine_id && trip.factory_id === f.factory_id} set={(rate) => put.current?.({ rate_per_ton: rate })} /> : undefined },
      (trip?.received_tons || ['delivered', 'closed'].includes(trip?.status) || f.status === 'delivered') && { name: 'received_tons', label: 'Received at party, tons', type: 'number' },
      { heading: 'E-way bill' }, { name: 'eway_bill_no', label: 'E-way bill number', max: 20, placeholder: '12 digits' }, { name: 'eway_valid_until', label: 'Valid until', type: 'date', hint: ewayHint(f.distance_km || path?.distance_km) }, { name: 'goods', label: 'Goods on the LR', placeholder: 'As set in Settings' },
      { heading: 'Trip costs', note: 'Add these later if you do not have them yet' }, ...costFields({ market, seeMoney }),
      { heading: 'Return load' },
      !showReturn && { name: 'show_return', label: 'The truck also carried a load back', type: 'check' },
      showReturn && { name: 'return_party_id', label: 'Who pays for it', type: 'picker', options: nameOptions(lists.factories) }, showReturn && { name: 'return_from_name', label: 'From' }, showReturn && { name: 'return_to_name', label: 'To' },
      showReturn && { name: 'return_weight_tons', label: 'Weight, tons', type: 'number' }, showReturn && seeMoney && { name: 'return_rate_per_ton', label: 'Rate per ton', type: 'money' }, showReturn && { name: 'return_notes', label: 'What was carried' },
      { name: 'notes', label: 'Notes', type: 'textarea', wide: true }
    ];
  };
  return (
    <FormDialog wide title={trip ? `Edit trip ${trip.lr_number}` : 'New trip'} initial={initial} fields={fields} draftKey={trip || copy ? undefined : 'tms_trip_draft'} saveLabel={trip ? 'Save changes' : 'Save trip'} onClose={onClose}
      onSave={async (f) => {
        const input = Object.fromEntries(tripKeys.map((k) => [k, f[k]]));
        input.expense = Object.fromEntries(costKeys.filter((k) => seeMoney || k !== 'hire_charges').map((k) => [k, typeof f[k] === 'boolean' ? f[k] : f[k] === '' ? 0 : f[k]]).filter(([k, v]) => !k.endsWith('_by_driver') || typeof v === 'boolean'));
        if (!seeMoney) { delete input.rate_per_ton; delete input.return_rate_per_ton; }
        if (!f.driver_id) { delete input.driver_id; input.driver_name = f.driver_name; }
        if (trip) input.updated_at = seen;
        else input.status = f.trip_date < today() && !['delivered', 'in_transit'].includes(f.status) ? 'delivered' : f.status; // a draft can be from yesterday
        const send = (reason) => { const all = reason ? { ...input, start_reason: reason } : input; return trip ? api.put(`/trips/${trip.id}`, all) : api.post('/trips', all); };
        const saved = await startTrip(send, { can, confirm, otherwise: trip ? 'Choose another truck or driver, or ask them to make this change.' : 'Save the trip as planned, then ask them to start it.' });
        toast(trip ? 'Trip saved' : `Trip ${saved.lr_number} saved`);
        onSaved(saved);
      }}>{(_form, set) => { put.current = set; return null; }}</FormDialog>
  );
}

function List() {
  const { params } = useRoute();
  const can = useCan();
  const { attempt } = useFeedback();
  const [filter, setFilter] = useState({ status: params.get('status') || '', from: '', to: '', papers: params.get('papers') || '', diesel: '' });
  const [search, setSearch] = useState(params.get('search') || '');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState('');
  const [filters, setFilters] = useState(false);
  const active = [filter.from, filter.to, filter.papers, filter.diesel].filter(Boolean).length;
  const seen = useDebounced(search);
  const load = useLoad(`/trips${queryString({ ...filter, search: seen, page })}`);
  const set = (patch) => { setFilter((f) => ({ ...f, ...patch })); setPage(1); };
  const seeMoney = can('money.view');
  return (
    <Page title="Trips" actions={<>
      {seeMoney && <MoreMenu label="Excel">{can('trips.write') && <Button onClick={() => setOpen('import')}>Load trips from Excel</Button>}<Button onClick={() => attempt(() => api.download('/trips/export', `trips-${today()}.xlsx`))}>Save all as Excel</Button></MoreMenu>}
      {can('trips.write') && <Button kind="primary" onClick={() => setOpen('new')}>New trip</Button>}</>}>
      <Tabs value={filter.status} onChange={(status) => set({ status, papers: '' })} items={[['', 'All'], ['planned', 'Planned'], ['loading,in_transit', 'Moving'], ['delivered', 'Delivered'], ['closed', 'Closed'], ['cancelled', 'Cancelled']]} />
      <div className={`toolbar filters${filters ? ' shown' : ''}`}>
        <SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="LR, truck, driver, party or D.O." /><Button className="filter-toggle" aria-expanded={filters} onClick={() => setFilters(!filters)}>Filters{active ? ` (${active})` : ''}</Button>
        <input type="date" aria-label="From date" value={filter.from} onChange={(e) => set({ from: e.target.value })} /><span className="quiet">to</span><input type="date" aria-label="To date" value={filter.to} onChange={(e) => set({ to: e.target.value })} />
        <Button onClick={() => set({ from: addDays(today(), -6), to: today() })}>Last 7 days</Button>
        <label className="check"><input type="checkbox" checked={filter.papers === 'pending'} onChange={(e) => set({ papers: e.target.checked ? 'pending' : '', status: '' })} />Slip not received</label>
        <label className="check"><input type="checkbox" checked={Boolean(filter.diesel)} onChange={(e) => set({ diesel: e.target.checked ? '1' : '' })} />High diesel</label>
      </div>
      <Loaded load={load}>{(data) => (
        <Panel flush title={`${number(data.total)} trips, ${tons(data.tons)}`} note={seeMoney ? `Freight ${moneyShort(data.freight)}, costs ${moneyShort(data.total_expense)}, profit ${moneyShort(data.profit)}` : undefined}>
          <Table rows={data.rows} onRow={(t) => go(`/trips/${t.id}`)} empty="No trips match. Clear a filter, or add a new trip." tone={(t) => (t.abnormal_diesel ? 'amber' : '')} columns={[
            { key: 'd', label: 'Date', render: (t) => <>{date(t.trip_date)}<small>{t.lr_number}</small></> },
            { key: 'v', label: 'Truck', main: true, render: (t) => <><Plate small no={t.vehicle_no} market={t.ownership === 'market'} /> <Tag value={t.status} /></> },
            { key: 'n', label: 'Driver', render: (t) => t.driver_name }, { key: 'r', label: 'Route', render: (t) => <>{route(t.mine_name, t.factory_name)}{t.return_party_name && <small>Return load for {t.return_party_name}</small>}{t.do_number && <small>D.O. {t.do_number}</small>}</> },
            { key: 'w', label: 'Loaded', num: true, render: (t) => <>{tons(t.weight_tons)}{Number(t.shortage_tons) > 0 && <small className={Number(t.shortage_over_tons) > 0 ? 'text-red' : ''}>{tons(t.shortage_tons)} short{Number(t.shortage_over_tons) > 0 && Number(t.shortage_over_tons) < Number(t.shortage_tons) ? `, ${tons(t.shortage_over_tons)} above limit` : ''}</small>}</> },
            seeMoney && { key: 'f', label: 'Freight', num: true, render: (t) => money(t.freight) }, seeMoney && { key: 'e', label: 'Costs', num: true, render: (t) => money(t.total_expense) },
            seeMoney && { key: 'p', label: 'Profit', num: true, render: (t) => <span className={Number(t.profit) < 0 ? 'text-red' : ''}>{money(t.profit)}</span> }
          ]} />
          {data.total > data.pageSize && <div className="more actions"><Button disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</Button><span className="quiet">Page {page} of {Math.ceil(data.total / data.pageSize)}</span><Button disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>Older</Button></div>}
        </Panel>
      )}</Loaded>
      {open === 'new' && <TripForm onClose={() => setOpen('')} onSaved={(t) => { setOpen(''); go(`/trips/${t.id}`); }} />}
      {open === 'import' && <ImportDialog title="Load trips from Excel" note="A row with an LR number you already have updates that trip. Any other row adds a trip." base="/trips/import" template={['/trips/template', 'trip-template.xlsx']} onClose={() => setOpen('')} onDone={() => { setOpen(''); load.reload(); }} />}
    </Page>
  );
}

const nextStep = { planned: ['loading', 'Start loading'], loading: ['in_transit', 'Loaded, truck has left'], in_transit: ['delivered', 'Mark delivered'], delivered: ['closed', 'Close trip'] };
const back = { loading: ['planned', 'Back to planned'], in_transit: ['loading', 'Back to loading'], delivered: ['in_transit', 'Not delivered yet'] };

function historyLine(entry) {
  const show = (v) => (v === null || v === undefined || v === '' ? 'blank' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : /^\d{4}-\d\d-\d\dT/.test(v) ? dateTime(v) : stages[v] || String(v));
  const skip = /(_id|_at|total_expense|^freight|return_freight)$/;
  const lines = Object.entries(entry.changes).filter(([k]) => !skip.test(k));
  if (entry.action === 'insert') return 'Created';
  return lines.map(([k, [from, to]]) => `${words(k)}: ${show(from)} to ${show(to)}`).join('. ') || 'Updated';
}

const claimKinds = { toll: 'Toll', diesel: 'Diesel', repair: 'Repair', food: 'Food', loading: 'Loading', police: 'Police', other: 'Other' };
/** What the driver spent and typed on his phone. The office answers these under Driver expenses. */
function TripClaims({ trip }) {
  const load = useLoad('/claims');
  const rows = (load.data || []).filter((c) => c.trip_id === trip.id && c.status !== 'refused');
  if (!rows.length) return null;
  return <Panel title="Typed by the driver" note="Accepted ones are already in the costs above" actions={<a href="#/claims">Driver expenses</a>} flush><Table rows={rows} columns={[{ key: 'k', label: 'For', main: true, render: (c) => <>{claimKinds[c.kind]}<small>{[c.litres && `${number(c.litres, 1)} litres`, c.notes].filter(Boolean).join(', ')}</small></> }, { key: 's', label: 'State', render: (c) => <Tag tone={c.status === 'accepted' ? 'green' : 'amber'}>{c.status === 'accepted' ? 'Accepted' : 'Waiting'}</Tag> }, { key: 'd', label: 'Spent', render: (c) => dateTime(c.spent_at) }, { key: 'a', label: 'Amount', num: true, render: (c) => moneyExact(c.amount) }]} /></Panel>;
}

function Detail({ id }) {
  const load = useLoad(`/trips/${id}`, { every: 60000 });
  const can = useCan();
  const { attempt, confirm } = useFeedback();
  const [open, setOpen] = useState('');
  const t = load.data;
  const costsBefore = useMemo(() => t || {}, [open]); // what the costs form started from, so only real changes are sent
  const done = () => { setOpen(''); load.reload(); };
  const move = async (status, extra, message) => { if (await attempt(() => startTrip((reason) => api.post(`/trips/${id}/status`, { status, ...extra, ...(reason && { start_reason: reason }) }), { can, confirm, otherwise: 'Ask them to start this trip.' }), message || `Trip is now ${stages[status].toLowerCase()}`)) done(); };
  if (!t) return <Page title="Trip" back={['trips', '#/trips']}><Loaded load={load}>{() => null}</Loaded></Page>;
  const seeMoney = can('money.view');
  const write = can('trips.write') && !['closed', 'cancelled'].includes(t.status);
  const halt = t.halts.find((h) => !h.ended_at);
  const order = ['planned', 'loading', 'in_transit', 'delivered', 'closed'];
  const next = nextStep[t.status];
  const step = async () => {
    if (next[0] === 'loading') move('loading');
    else if (next[0] === 'closed') { if (await confirm({ title: 'Close this trip?', body: 'Its weight and costs are then locked. A manager can reopen it.', action: 'Close trip', danger: false })) move('closed'); }
    else setOpen(next[0]);
  };
  const spent = Number(t.driver_allowance) + Number(t.other_expenses) + (t.diesel_by_driver ? Number(t.diesel_cost) : 0) + (t.toll_by_driver ? Number(t.toll) : 0);
  const given = t.advances.reduce((sum, a) => sum + (a.kind === 'advance' ? 1 : -1) * Number(a.amount), 0);
  return (
    <Page back={['trips', '#/trips']} title={<><Plate no={t.vehicle_no} id={t.vehicle_id} market={t.ownership === 'market'} />{route(t.mine_name, t.factory_name)}</>} note={`${t.lr_number}, ${date(t.trip_date)}, ${t.driver_name}`} actions={<>
      {t.driver_phone && <a className="btn btn-plain" href={`tel:${t.driver_phone}`}>Call driver</a>}{write && <Button onClick={() => setOpen('edit')}>Edit</Button>}
      {next && write && <Button kind="primary" onClick={step}>{next[1]}</Button>}</>}>
      <div className="stack">
        {t.status === 'cancelled' ? <Notice>Cancelled: {t.cancel_reason}</Notice> : <TripRoad key={id} id={id} stage={order.indexOf(t.status)} stages={order} halted={Boolean(halt)}><ol className="steps" style={{ padding: 0, listStyle: 'none' }}>{order.map((s) => <li key={s} className={s === t.status ? 'now' : order.indexOf(s) < order.indexOf(t.status) ? 'done' : ''} aria-current={s === t.status ? 'step' : undefined}>{stages[s]}{s === 'in_transit' && t.loaded_at && <small className="quiet"><br />{dateTime(t.loaded_at)}</small>}{s === 'delivered' && t.delivered_at && <small className="quiet"><br />{dateTime(t.delivered_at)}</small>}</li>)}</ol></TripRoad>}
        {t.start_override && <Notice tone="amber">Allowed to start with a reason: {readable(t.start_override)}</Notice>}
        {halt && <Notice>{haltTypes[halt.halt_type]} for {since(halt.started_at)}{halt.location ? `, ${halt.location}` : ''}. {halt.notes} {write && <Button onClick={() => attempt(() => api.post(`/trips/${id}/halts/end`), 'Marked as moving again').then(done)}>Moving again</Button>}</Notice>}
        <div className="cols cols-main">
          <div className="stack">
            <Panel title="Load">
              <Facts items={[['Loaded', tons(t.weight_tons)], ['Received', tons(t.received_tons)], ['Short', Number(t.shortage_tons) > 0 ? shortText(t) : t.received_tons ? 'None' : '–', Number(t.shortage_over_tons) > 0 ? 'red' : ''], ['Distance', t.distance_km ? `${number(t.distance_km)} km` : '–'],
                ['Delivery order', t.do_number ? <a href={`#/orders/${t.delivery_order_id}`}>{t.do_number}</a> : '–'], ['Unloading slip', t.pod_received ? 'Received' : ['delivered', 'closed'].includes(t.status) ? <Warn>Not yet</Warn> : '–'],
                ['Diesel average', t.mileage ? <span className={t.abnormal_diesel ? 'text-red' : ''}>{t.mileage} km/l{t.abnormal_diesel ? ', high use' : ''}</span> : '–']]} />
              {t.notes && <p style={{ marginTop: 12 }}>{t.notes}</p>}
            </Panel>
            <Panel title="LR and e-way bill" actions={<>{write && <Button onClick={() => setOpen('eway')}>{t.eway_bill_no ? 'Change e-way bill' : 'Add e-way bill'}</Button>}<a className="btn btn-plain" href={`#/trips/${id}/lr`}>Print LR</a></>}>
              <Facts items={[['LR number', t.lr_number], ['E-way bill', t.eway_bill_no || (['loading', 'in_transit'].includes(t.status) ? <Warn>Not added</Warn> : '–')], ['Valid until', t.eway_valid_until ? date(t.eway_valid_until) : '–', ['loading', 'in_transit'].includes(t.status) && t.eway_valid_until && t.eway_valid_until <= today() ? 'red' : '']]} />
              {t.status === 'in_transit' && t.eway_valid_until && t.eway_valid_until <= today() && <p className="text-red" style={{ marginTop: 8 }}>{t.eway_valid_until < today() ? 'It has ended.' : 'It ends tonight.'} It can be extended from 8 hours before it ends until 8 hours after. <a href="#/eway">See the hours</a></p>}
            </Panel>
            {t.return_party_name && <Panel title="Return load"><Facts items={[['Party', t.return_party_name], ['Route', route(t.return_from_name, t.return_to_name)], ['Weight', tons(t.return_weight_tons)], seeMoney && ['Freight', money(t.return_freight)], t.return_notes && ['Carried', t.return_notes]]} /></Panel>}
            <Panel title="Costs" actions={write && <Button onClick={() => setOpen('costs')}>Edit costs</Button>} flush>
              <Table rowKey={(r) => r[0]} rows={[['Diesel', t.diesel_cost, `${number(t.diesel_litres, 1)} litres${t.diesel_by_driver ? ', paid by driver' : ''}`], ['Toll', t.toll, t.toll_by_driver ? 'paid by driver' : ''], ['Driver bhatta', t.driver_allowance], ['Other', t.other_expenses], t.ownership === 'market' && seeMoney && ['Truck hire', t.hire_charges, t.owner_name]].filter(Boolean)}
                columns={[{ key: 'a', label: 'Cost', render: (r) => <>{r[0]}{r[2] && <small>{r[2]}</small>}</> }, { key: 'b', label: 'Amount', num: true, render: (r) => moneyExact(r[1]) }]} foot={seeMoney ? { a: 'Total', b: moneyExact(t.total_expense) } : undefined} />
            </Panel>
            {can('cash.view') && t.ownership === 'own' && <TripClaims trip={t} />}
            {(t.slips?.length > 0 || t.tolls?.length > 0) && <Panel title="Slips and FASTag behind these costs" flush><Table rowKey={(r) => r.id} max={20} rows={[...t.slips.map((x) => ({ id: x.id, when: date(x.entry_date), what: <a href={`#/shops/${x.supplier_id}`}>{x.supplier_name}</a>, note: [words(x.item), x.litres && `${number(x.litres, 1)} litres`, x.bill_no].filter(Boolean).join(', '), amount: x.amount })), ...t.tolls.map((x) => ({ id: x.id, when: dateTime(x.paid_at), what: x.plaza || 'Toll', note: 'FASTag', amount: x.amount }))]}
              columns={[{ key: 'w', label: 'When', render: (r) => r.when }, { key: 'n', label: 'Where', main: true, render: (r) => <>{r.what}<small>{r.note}</small></> }, { key: 'a', label: 'Amount', num: true, render: (r) => moneyExact(r.amount) }]} /></Panel>}
            <Panel><Files type="trip" id={id} canAdd={can('trips.write')} label="Loading slip, unloading slip, photos" /></Panel>
          </div>
          <div className="stack">
            {seeMoney && <Panel title="Money"><Facts items={[['Freight', money(t.freight)], ['Rate', t.rate_per_ton ? `${moneyExact(t.rate_per_ton)} a ton` : <Warn>Not set</Warn>], ['Costs', money(t.total_expense)], ['Profit', money(t.profit), Number(t.profit) < 0 ? 'red' : 'green']]} />
              <p style={{ marginTop: 12 }}>{t.invoices.length ? t.invoices.map((i) => <span key={i.id + i.leg}><a href={`#/invoices/${i.id}`}>{i.invoice_no}</a>{i.status === 'cancelled' ? ' (cancelled) ' : ' '}</span>) : <span className="quiet">Not on an invoice yet.</span>}</p></Panel>}
            {can('cash.view') && t.ownership === 'own' && <Panel title="Driver’s cash" actions={can('cash.write') && t.driver_id && t.status !== 'cancelled' && <Button onClick={() => setOpen('cash')}>Give advance</Button>}>
              <Facts items={[['Given', money(given)], ['Spent on trip', money(spent)], given > 0 && ['Left with him', money(given - spent), given - spent < 0 ? 'red' : '']]} />{given === 0 && <p className="quiet" style={{ marginTop: 8 }}>No advance recorded for this trip.</p>}</Panel>}
            <Panel title="Stops" actions={write && !halt && ['loading', 'in_transit'].includes(t.status) && <Button onClick={() => setOpen('halt')}>Truck has stopped</Button>}>{t.halts.length ? t.halts.map((h) => <p key={h.id}>{haltTypes[h.halt_type]}, {dateTime(h.started_at)}{h.ended_at ? ` to ${dateTime(h.ended_at)}` : ''} <span className="quiet">{h.location}</span></p>) : <p className="quiet">None recorded.</p>}</Panel>
            <Panel title="More">
              <div className="actions">
                {['delivered', 'closed'].includes(t.status) && can('trips.write') && <Button onClick={() => attempt(() => api.patch(`/trips/${id}/papers`, { pod_received: !t.pod_received }), t.pod_received ? 'Slip marked as missing' : 'Slip received').then(done)}>{t.pod_received ? 'Slip not received' : 'Slip received'}</Button>}
                {can('trips.write') && <Button onClick={() => setOpen('copy')}>Same trip again</Button>}
                {back[t.status] && write && <Button kind="quiet" onClick={() => move(back[t.status][0])}>{back[t.status][1]}</Button>}
                {t.status === 'closed' && can('trips.approve') && <Button onClick={() => move('delivered', {}, 'Trip reopened')}>Reopen trip</Button>}
                {t.status === 'cancelled' && can('trips.approve') && <><Button onClick={() => move('planned', {}, 'Trip restored')}>Restore trip</Button><Button kind="quiet" onClick={async () => { if (await confirm({ title: `Delete trip ${t.lr_number}?`, body: 'It is removed for good, with its photos.', action: 'Delete trip' }) && await attempt(() => api.del(`/trips/${id}`), 'Trip deleted')) go('/trips'); }}>Delete</Button></>}
                {write && (can('trips.approve') || ['planned', 'loading'].includes(t.status)) && <Button kind="quiet" onClick={async () => { const reason = await confirm({ title: `Cancel trip ${t.lr_number}?`, body: 'It stops counting in tons, freight and profit.', reason: 'Why is it cancelled?', action: 'Cancel trip', cancel: 'Keep trip' }); if (reason) move('cancelled', { reason }); }}>Cancel trip</Button>}
              </div>
            </Panel>
            {t.history.length > 0 && <Panel title="Who changed what"><ul className="stack" style={{ gap: 8 }}>{t.history.slice(0, 15).map((h) => <li key={h.id}>{historyLine(h)}<br /><small className="quiet">{h.user_name || 'System'}, {dateTime(h.created_at)}</small></li>)}</ul></Panel>}
          </div>
        </div>
      </div>
      {open === 'edit' && <TripForm trip={t} onClose={() => setOpen('')} onSaved={done} />}
      {open === 'copy' && <TripForm copy={t} onClose={() => setOpen('')} onSaved={(saved) => { setOpen(''); go(`/trips/${saved.id}`); }} />}
      {open === 'cash' && <CashForm driver={{ id: t.driver_id, name: t.driver_name }} trip={t} onClose={() => setOpen('')} onSaved={done} />}
      {open === 'costs' && <FormDialog title="Trip costs" initial={Object.fromEntries(costKeys.map((k) => [k, typeof costsBefore[k] === 'boolean' ? costsBefore[k] : blankZero(costsBefore[k] ?? '')]))} fields={costFields({ market: t.ownership === 'market' || t.truck_ownership === 'market', seeMoney })} onClose={() => setOpen('')} onSave={async (f) => { await api.patch(`/trips/${id}/costs`, Object.fromEntries(Object.entries(f).filter(([k]) => seeMoney || k !== 'hire_charges').map(([k, v]) => [k, v === '' ? 0 : v]).filter(([k, v]) => (typeof v === 'boolean' ? v !== Boolean(costsBefore[k]) : Number(v) !== Number(costsBefore[k] || 0))))); done(); }} />}
      {open === 'eway' && <FormDialog title="E-way bill" note={t.lr_number} initial={{ eway_bill_no: t.eway_bill_no || '', eway_valid_until: t.eway_valid_until || '' }} fields={[{ name: 'eway_bill_no', label: 'E-way bill number', max: 20, placeholder: '12 digits' }, { name: 'eway_valid_until', label: 'Valid until', type: 'date', hint: ewayHint(t.distance_km) }]} onClose={() => setOpen('')} onSave={async (f) => { await api.patch(`/trips/${id}/eway`, f); done(); }} />}
      {open === 'halt' && <FormDialog title="The truck has stopped" initial={{ halt_type: 'breakdown' }} fields={[{ name: 'halt_type', label: 'Why', type: 'select', options: Object.entries(haltTypes) }, { name: 'location', label: 'Where' }, { name: 'notes', label: 'What happened', type: 'textarea', wide: true }]} onClose={() => setOpen('')} onSave={async (f) => { await api.post(`/trips/${id}/halts`, f); done(); }} />}
      {open === 'in_transit' && <FormDialog title="Truck has left the mine" saveLabel="Truck has left" initial={{ weight_tons: t.weight_tons || '' }} fields={[{ name: 'weight_tons', label: 'Loaded weight, tons', type: 'number', hint: 'From the loading slip' }]} onClose={() => setOpen('')} onSave={async (f) => { await api.post(`/trips/${id}/status`, { status: 'in_transit', ...f }); done(); }} />}
      {open === 'delivered' && <FormDialog title="Mark delivered" saveLabel="Mark delivered" initial={{ received_tons: '' }} fields={[{ name: 'received_tons', label: 'Received weight, tons', type: 'number', hint: (f) => { const gap = Number(t.weight_tons) - Number(f.received_tons); return f.received_tons && t.weight_tons ? (gap > 0 ? `${tons(gap)} short of the loaded ${tons(t.weight_tons)}` : 'No shortage') : 'From the unloading slip. You can add it later.'; } }]} onClose={() => setOpen('')} onSave={async (f) => { await api.post(`/trips/${id}/status`, { status: 'delivered', ...f }); done(); }} />}
    </Page>
  );
}
export default function Trips({ parts }) { return parts[1] === 'lr' ? <LorryReceipt key={parts[0]} id={parts[0]} /> : parts[0] ? <Detail key={parts[0]} id={parts[0]} /> : <List />; }
