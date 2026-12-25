import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api.js';
import { addDays, date, money, moneyExact, number, route, today, tons, words } from '../lib/format.js';
import { go, useCan, useLoad } from '../lib/hooks.js';
import { nameOptions, useMasters } from '../lib/masters.js';
import { Button, editable, Facts, Files, FormDialog, ImportDialog, Loaded, matches, MoreMenu, Page, Panel, Plate, SearchBox, Table, Tabs, Tag, useFeedback } from '../ui.jsx';
import './fleet-pages.css';

const Progress = ({ order }) => <div title={`${number(order.completion_percent, 1)}% lifted`}><div style={{ height: 8, background: 'var(--grey-bg)', borderRadius: 4, overflow: 'hidden', minWidth: 90 }}><i style={{ display: 'block', height: '100%', width: `${Math.min(100, order.completion_percent)}%`, background: 'var(--chart-1)' }} /></div><small className="quiet">{tons(order.delivered_tons)} of {tons(order.total_tons)}</small></div>;

const longDay = (day) => new Date(`${day}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long' });
/** Trucks to send each day against what the last three days brought. An order from this week has no pace yet. */
function paceOf(o) {
  if (o.status !== 'open' || !(Number(o.pending_tons) > 0) || !o.loads_left) return null;
  const need = o.trucks_a_day;
  if (!(need > 0)) return { text: `${o.loads_left} more load${o.loads_left === 1 ? '' : 's'}${o.last_day ? '' : '. Add a last date to see how many a day'}` };
  const got = Number(o.recent_a_day);
  const fresh = o.issue_date > addDays(today(), -3);
  return { text: `Send ${need} truck${need === 1 ? '' : 's'} a day until ${longDay(o.last_day)}`, got: fresh ? null : got, tone: fresh || got >= need ? '' : got < need / 2 ? 'red' : 'amber' };
}
function Pace({ order }) {
  const p = paceOf(order);
  if (!p) return '–';
  return <div className={`pace ${p.tone || ''}`}><strong>{p.text}</strong>{p.got !== undefined && p.got !== null && <small>{p.tone && <AlertTriangle size={13} aria-hidden />}{p.tone === 'red' ? 'Far behind' : p.tone ? 'Behind' : 'On pace'}, {number(p.got, 1)} a day in the last 3 days</small>}</div>;
}

/** An order can be inside its dates and still get too few trucks. */
const OrderState = ({ order }) => { const slow = order.tracking_status === 'on_track' && paceOf(order)?.tone; return slow ? <Tag tone={slow}>Falling behind</Tag> : <Tag value={order.tracking_status} />; };

function OrderForm({ order, onClose, onSaved }) {
  const lists = useMasters('mines', 'factories');
  const can = useCan();
  const { toast } = useFeedback();
  if (!lists) return null;
  return (
    <FormDialog title={order ? `Edit D.O. ${order.do_number}` : 'New delivery order'} onClose={onClose}
      initial={{ issue_date: today(), priority: 'normal', status: 'open', ...(order && editable(order, ['do_number', 'issue_date', 'mine_id', 'factory_id', 'total_tons', 'rate_per_ton', 'dispatch_target_date', 'valid_until', 'broker_name', 'priority', 'status', 'notes'])) }}
      fields={[
        { name: 'do_number', label: 'D.O. number', required: true, upper: true }, { name: 'issue_date', label: 'Issued on', type: 'date', required: true },
        { name: 'mine_id', label: 'Mine', type: 'picker', options: nameOptions(lists.mines) }, { name: 'factory_id', label: 'Party', type: 'picker', options: nameOptions(lists.factories) },
        { name: 'total_tons', label: 'Quantity, tons', type: 'number', required: true }, can('money.view') && { name: 'rate_per_ton', label: 'Freight rate per ton', type: 'money', hint: 'Filled into each trip on this D.O.' },
        { name: 'dispatch_target_date', label: 'Finish lifting by', type: 'date' }, { name: 'valid_until', label: 'Valid until', type: 'date' },
        { name: 'priority', label: 'Priority', type: 'select', options: ['low', 'normal', 'high', 'urgent'].map((p) => [p, words(p)]) }, { name: 'broker_name', label: 'Broker' },
        order && { name: 'status', label: 'Status', type: 'select', options: [['open', 'Open'], ['completed', 'Completed'], ['cancelled', 'Cancelled']] }, { name: 'notes', label: 'Notes', type: 'textarea', wide: true }
      ]}
      onSave={async (f) => { const saved = order ? await api.put(`/delivery-orders/${order.id}`, f) : await api.post('/delivery-orders', f); toast(`D.O. ${saved.do_number} saved`); onSaved(saved); }} />
  );
}
function Detail({ id }) {
  const load = useLoad(`/delivery-orders/${id}`);
  const can = useCan();
  const [editing, setEditing] = useState(false);
  const { attempt, confirm } = useFeedback();
  const o = load.data;
  return (
    <Page back={['delivery orders', '#/orders']} title={o ? `D.O. ${o.do_number}` : 'Delivery order'} note={o && route(o.mine_name, o.factory_name)} actions={o && can('orders.write') && <>
      {o.trips.length === 0 && <Button kind="quiet" onClick={async () => { if (await confirm({ title: `Delete D.O. ${o.do_number}?`, action: 'Delete D.O.' }) && await attempt(() => api.del(`/delivery-orders/${id}`))) go('/orders'); }}>Delete</Button>}<Button onClick={() => setEditing(true)}>Edit</Button></>}>
      <Loaded load={load}>{() => (
        <div className="stack">
          {paceOf(o) && <div className={`pace-box ${paceOf(o).tone || ''}`}><Pace order={o} />{can('trips.write') && <a className="btn btn-plain" href="#/plan">Plan trucks</a>}</div>}
          <Panel><Progress order={o} /><br /><Facts items={[['Left to lift', tons(o.pending_tons)], ['Loads left', o.status === 'open' && o.loads_left !== null ? `${o.loads_left}, at ${number(o.avg_load, 1)} t each` : '–'], ['State', <OrderState key="t" order={o} />], ['Valid until', date(o.valid_until)], ['Finish by', date(o.dispatch_target_date)], can('money.view') && ['Rate', o.rate_per_ton ? moneyExact(o.rate_per_ton) : '–'], ['Broker', o.broker_name], ['Priority', words(o.priority || 'normal')]]} />{o.notes && <p style={{ marginTop: 12 }}>{o.notes}</p>}</Panel>
          <Panel title={`${o.trip_count} trips`} flush><Table rows={o.trips} empty="No trips on this D.O. yet. Choose it when you add a trip." onRow={(t) => go(`/trips/${t.id}`)} columns={[{ key: 'd', label: 'Date', render: (t) => <>{date(t.trip_date)}<small>{t.lr_number}</small></> }, { key: 'v', label: 'Truck', main: true, render: (t) => <><Plate small no={t.vehicle_no} /> <Tag value={t.status} /></> }, { key: 'n', label: 'Driver', render: (t) => t.driver_name }, { key: 'w', label: 'Loaded', num: true, render: (t) => tons(t.weight_tons) }, { key: 'x', label: 'Received', num: true, render: (t) => tons(t.received_tons) }, can('money.view') && { key: 'f', label: 'Freight', num: true, render: (t) => money(t.freight) }]} /></Panel>
          <Panel><Files type="order" id={id} canAdd={can('orders.write')} label="D.O. copy and other papers" /></Panel>
        </div>
      )}</Loaded>
      {editing && <OrderForm order={o} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load.reload(); }} />}
    </Page>
  );
}
function List() {
  const load = useLoad('/delivery-orders');
  const can = useCan();
  const { attempt } = useFeedback();
  const [tab, setTab] = useState('open');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState('');
  return (
    <Page title="Delivery orders" actions={<>{can('money.view') && <MoreMenu label="Excel">{can('orders.write') && <Button onClick={() => setOpen('import')}>Load D.O.s from Excel</Button>}<Button onClick={() => attempt(() => api.download('/delivery-orders/export', 'delivery-orders.xlsx'))}>Save all as Excel</Button></MoreMenu>}{can('orders.write') && <Button kind="primary" onClick={() => setOpen('new')}>New D.O.</Button>}</>}>
      <Tabs value={tab} onChange={setTab} items={[['open', 'Open', load.data?.filter((o) => o.status === 'open').length], ['done', 'Finished'], ['all', 'All']]} />
      <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="D.O., mine, party or broker" /></div>
      <Loaded load={load}>{(rows) => <Panel flush><Table onRow={(o) => go(`/orders/${o.id}`)} tone={(o) => ({ expired: 'red', behind: 'amber' }[o.tracking_status] || paceOf(o)?.tone)} empty={tab === 'open' ? 'No open delivery orders.' : 'Nothing here.'}
        rows={rows.filter((o) => (tab === 'all' || (tab === 'open') === (o.status === 'open')) && matches(search, o.do_number, o.mine_name, o.factory_name, o.broker_name))} columns={[
          { key: 'n', label: 'D.O.', main: true, render: (o) => <><strong>{o.do_number}</strong> {['high', 'urgent'].includes(o.priority) && <Tag value={o.priority} />}<small>{date(o.issue_date)}</small></> }, { key: 'r', label: 'Route', render: (o) => route(o.mine_name, o.factory_name) },
          { key: 'p', label: 'Lifted', render: (o) => <Progress order={o} /> }, { key: 'l', label: 'Left', num: true, render: (o) => tons(o.pending_tons) }, tab !== 'done' && { key: 'a', label: 'Trucks each day', render: (o) => <Pace order={o} /> }, { key: 'v', label: 'Valid until', render: (o) => <>{date(o.valid_until)}{o.status === 'open' && o.days_left !== null && <small>{o.days_left < 0 ? `${-o.days_left} days ago` : `${o.days_left} days left`}</small>}</> },
          { key: 's', label: 'State', render: (o) => <OrderState order={o} /> }
        ]} /></Panel>}</Loaded>
      {open === 'new' && <OrderForm onClose={() => setOpen('')} onSaved={(o) => go(`/orders/${o.id}`)} />}
      {open === 'import' && <ImportDialog title="Load delivery orders" note="A D.O. number you already have is updated. Mines and parties must exist first." base="/delivery-orders/import" template={['/delivery-orders/template', 'do-template.xlsx']} onClose={() => setOpen('')} onDone={() => { setOpen(''); load.reload(); }} />}
    </Page>
  );
}
export default function Orders({ parts }) { return parts[0] ? <Detail key={parts[0]} id={parts[0]} /> : <List />; }
