import { CircleGauge, ClipboardCheck, ClipboardList, Clock, FileWarning, HandCoins, HardDriveDownload, IdCard, Landmark, OctagonX, PhoneCall, ReceiptIndianRupee, ShieldAlert, TimerReset, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { date, fullDate, moneyShort, route, since, tons } from '../lib/format.js';
import { go, useCan, useLoad } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { Button, Empty, Loaded, Page, Panel, Plate, Table, Tag, useFeedback } from '../ui.jsx';
import { Count, Lorry, useGlide } from '../motion.jsx';
import { TripForm } from './Trips.jsx';
import { readable } from './ops.jsx';
import './fleet-pages.css';

const daysOut = (from, now) => Math.round((new Date(now) - new Date(from)) / 86400000);

function Load({ truck, today }) {
  const days = daysOut(truck.current_trip_date, today);
  return (
    <div className="load" data-glide={truck.id}>
      <div className="top"><Plate no={truck.vehicle_no} id={truck.id} market={truck.ownership === 'market'} />{truck.halted ? <span className="pulse"><Tag tone="red">Stopped</Tag></span> : days > 0 && <span className="quiet">day {days + 1}</span>}</div>
      <p><a href={`#/trips/${truck.current_trip_id}`}>{route(truck.current_from, truck.current_to)}</a></p><p>{truck.current_driver}</p>
    </div>
  );
}

/** The day in a few lines, ready to send on WhatsApp. */
function summary(b, company) {
  const count = (f) => b.trucks.filter(f).length;
  const stopped = b.trucks.filter((t) => t.halted);
  return [
    `*${company || 'Fleet'}: ${fullDate(b.date)}*`,
    `On the road ${count((t) => t.current_trip_status === 'in_transit')}, loading ${count((t) => t.current_trip_status === 'loading')}, free ${count((t) => ['available', 'standby'].includes(t.status))}, workshop ${count((t) => t.status === 'repair')}`,
    `Trips today ${b.today.trips_today} (${tons(b.today.tons_today)}), delivered ${b.today.delivered_today}`,
    stopped.length && `Stopped: ${stopped.map((t) => `${t.vehicle_no} (${t.current_driver})`).join(', ')}`,
    b.money && `To collect ${moneyShort(b.money.receivable)}, late ${moneyShort(b.money.overdue)}`,
    ...b.alerts.filter((a) => a.severity === 'high' && a.kind !== 'halt').slice(0, 8).map((a) => `• ${a.vehicle_no ? `${a.vehicle_no}: ` : ''}${a.title}`)
  ].filter(Boolean).join('\n');
}

/** For each kind of alert: its picture, and the line for a pile of them. */
const kinds = {
  halt: [OctagonX, 'trucks have stopped'], paper: [FileWarning, 'papers have expired or end soon'], slow: [Clock, 'trips are taking too long'], order: [ClipboardList, 'delivery orders need trucks'], licence: [IdCard, 'driving licences end soon'], challan: [ShieldAlert, 'challans'],
  service: [CircleGauge, 'services are due'], eway: [TimerReset, 'e-way bills need extending'], invoice: [ReceiptIndianRupee, 'invoices are late'], emi: [Landmark, 'EMIs are due'], promise: [PhoneCall, 'parties to call'], claim: [HandCoins, 'driver expenses'], check: [ClipboardCheck, 'reports from drivers'], accident: [TriangleAlert, 'accident steps are due'], backup: [HardDriveDownload, 'backup problems']
};
/** Many alerts of one kind become one line that opens, so a pile of services cannot hide a truck that has stopped. */
function pile(alerts) {
  const out = [];
  const groups = new Map();
  for (const a of alerts) {
    const key = `${a.kind}-${a.severity}`;
    if (!groups.has(key)) { const g = { key, kind: a.kind, severity: a.severity, list: [] }; groups.set(key, g); out.push(g); }
    groups.get(key).list.push(a);
  }
  return out.flatMap((g) => (g.list.length > 3 ? [g] : g.list.map((a) => ({ ...g, key: `${a.kind}${a.id}`, list: [a] }))));
}
const Alert = ({ a, plain }) => { const Icon = kinds[a.kind]?.[0] || TriangleAlert; return <a href={a.link} className={`alert ${a.severity}`}>{!plain && <Icon size={18} aria-hidden />}<div>{a.vehicle_no && <Plate small no={a.vehicle_no} />}<span>{a.title}{a.since ? `, ${since(a.since)}` : ''}</span><small>{readable(a.detail)}</small></div></a>; };
function Alerts({ alerts }) {
  const [all, setAll] = useState(false);
  const lines = pile(alerts);
  return <>
    <ul className="alert-list">{lines.slice(0, all ? undefined : 9).map((g) => {
      if (g.list.length === 1) return <li key={g.key}><Alert a={g.list[0]} /></li>;
      const [Icon, text] = kinds[g.kind] || [TriangleAlert, 'things to look at'];
      const trucks = [...new Set(g.list.map((a) => a.vehicle_no).filter(Boolean))];
      return <li key={g.key}><details className={g.severity}><summary className={`alert ${g.severity}`}><Icon size={18} aria-hidden /><div><span><b>{g.list.length}</b> {text}</span><small>{trucks.length ? `${trucks.slice(0, 3).join(', ')}${trucks.length > 3 ? ` and ${trucks.length - 3} more` : ''}` : `${g.list[0].title} and ${g.list.length - 1} more`}</small></div></summary><ul>{g.list.map((a) => <li key={a.id}><Alert a={a} plain /></li>)}</ul></details></li>;
    })}</ul>
    {lines.length > 9 && <div className="more"><Button onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${lines.length - 9} more`}</Button></div>}
  </>;
}

export default function Today() {
  const board = useLoad('/board', { every: 60000 });
  const settings = useLoad('/settings');
  const can = useCan();
  const { attempt } = useFeedback();
  const [adding, setAdding] = useState(false);
  const lanes = useMemo(() => {
    const trucks = board.data?.trucks || [];
    return {
      road: trucks.filter((t) => t.current_trip_status === 'in_transit').sort((a, b) => Number(b.halted) - Number(a.halted) || String(a.current_trip_date).localeCompare(b.current_trip_date)),
      loading: trucks.filter((t) => t.current_trip_status === 'loading'),
      free: trucks.filter((t) => ['available', 'standby'].includes(t.status) && !t.current_trip_id).sort((a, b) => (b.idle_days ?? 999) - (a.idle_days ?? 999)),
      shop: trucks.filter((t) => t.status === 'repair' && !t.current_trip_id)
    };
  }, [board.data]);
  const yard = useGlide(board.data);
  return (
    <Page title="Today" note={board.data && fullDate(board.data.date)} actions={<>
      {board.data && <a className="btn btn-plain" target="_blank" rel="noreferrer" href={`https://wa.me/?text=${encodeURIComponent(summary(board.data, settings.data?.company_name))}`}>Send summary on WhatsApp</a>}
      {can('trips.write') && <a className="btn btn-plain" href="#/plan">Plan tomorrow</a>}{can('trips.write') && <Button kind="primary" onClick={() => setAdding(true)}>New trip</Button>}</>}>
      <Loaded load={board}>{(b) => (
        <div className="stack">
          {b.trucks.length === 0 ? <Panel><Empty action={can('fleet.write') && <a className="btn btn-primary" href="#/trucks">Add trucks</a>}>Add your trucks first. You can type them in or load an Excel file. Then every truck shows up here, sorted by what it is doing.</Empty></Panel> : (
            <div className="yard" ref={yard}>
              <section className="lane lane-road"><h2><b>{lanes.road.length}</b> on the road{lanes.road.length > 0 && <span className="way-strip"><Lorry rolling /></span>}</h2><div className="loads">{lanes.road.map((t) => <Load key={t.id} truck={t} today={b.date} />)}</div></section>
              <section className="lane"><h2><b>{lanes.loading.length}</b> loading</h2><div className="loads">{lanes.loading.map((t) => <Load key={t.id} truck={t} today={b.date} />)}</div></section>
              <section className="lane lane-free"><h2><b>{lanes.free.length}</b> free</h2><div className="plates">{lanes.free.map((t) => (
                <span key={t.id} className="idle" data-glide={t.id}><Plate no={t.vehicle_no} id={t.id} market={t.ownership === 'market'} />
                  {t.dispatch_compliance_status === 'blocked' ? <small className="text-red" title={t.dispatch_compliance_reason}>papers expired</small> : <small className={t.idle_days > (settings.data?.idle_days || 3) ? 'text-amber' : ''}>{t.idle_days === null ? 'no trips yet' : t.idle_days <= 0 ? 'since today' : `${t.idle_days} day${t.idle_days === 1 ? '' : 's'}`}</small>}</span>))}</div></section>
              <section className="lane"><h2><b>{lanes.shop.length}</b> in workshop</h2><div className="plates">{lanes.shop.map((t) => <span key={t.id} data-glide={t.id}><Plate no={t.vehicle_no} id={t.id} /></span>)}</div></section>
            </div>
          )}
          {b.money && (
            <div className="figures">
              <a href="#/reports"><span>Trip profit this month</span><strong><Count id="today.month_profit">{moneyShort(b.money.month_profit)}</Count></strong><small>{moneyShort(b.money.last_month_same_days)} by this day last month</small></a>
              <a href="#/payments"><span>Parties owe you</span><strong><Count id="today.receivable">{moneyShort(b.money.receivable)}</Count></strong><small className={Number(b.money.overdue) ? 'text-red' : ''}>{moneyShort(b.money.overdue)} is late</small></a>
              <a href="#/invoices"><span>Delivered, not billed</span><strong><Count id="today.unbilled">{moneyShort(b.money.unbilled)}</Count></strong><small>Make the invoices</small></a>
              <a href="#/hired"><span>You owe truck owners</span><strong><Count id="today.hire_payable">{moneyShort(b.money.hire_payable)}</Count></strong></a>
              {Number(b.money.shop_payable) > 0 && <a href="#/shops"><span>You owe pumps and shops</span><strong><Count id="today.shop_payable">{moneyShort(b.money.shop_payable)}</Count></strong></a>}
              {can('bank.view') && <a href="#/bank"><span>In the bank</span><strong><Count id="today.bank_balance">{moneyShort(b.money.bank_balance)}</Count></strong></a>}
            </div>
          )}
          <div className="cols cols-2">
            <Panel title="Needs attention" flush note={b.alerts.length ? `${b.alerts.length} open` : undefined}>
              {b.alerts.length === 0 ? <Empty>Nothing is waiting on you.</Empty> : <Alerts alerts={b.alerts} />}
            </Panel>
            <div className="stack">
              {b.planned.length > 0 && <Panel title="Planned" flush actions={<a href="#/plan">Tomorrow’s plan</a>}><Table rows={b.planned} onRow={(t) => go(`/trips/${t.id}`)} columns={[{ key: 'v', label: 'Truck', render: (t) => <Plate small no={t.vehicle_no} /> }, { key: 'r', label: 'Route', render: (t) => <>{route(t.mine_name, t.factory_name)}<small>{t.driver_name}</small></> }, { key: 'd', label: 'Date', render: (t) => date(t.trip_date) }]} /></Panel>}
              <Panel title="Unloading slips to collect" note="Without the slip the party can hold back payment." flush>
                <Table rows={b.papersPending} max={8} empty="All slips are in." onRow={(t) => go(`/trips/${t.id}`)} columns={[
                  { key: 'v', label: 'Truck', main: true, render: (t) => <><Plate small no={t.vehicle_no} /> <span className="quiet">{t.driver_name}</span></> }, { key: 'p', label: 'Party', render: (t) => <>{t.factory_name || '–'}<small>{t.lr_number}</small></> }, { key: 'd', label: 'Delivered', render: (t) => date(t.delivered_on || t.trip_date) },
                  can('trips.write') && { key: 'x', label: '', action: true, render: (t) => <Button onClick={async () => { if (await attempt(() => api.patch(`/trips/${t.id}/papers`, { pod_received: true }), `Slip received for ${t.vehicle_no}`)) board.reload(); }}>Got it</Button> }
                ]} />
              </Panel>
            </div>
          </div>
        </div>
      )}</Loaded>
      {adding && <TripForm onClose={() => setAdding(false)} onSaved={(t) => { setAdding(false); go(`/trips/${t.id}`); }} />}
    </Page>
  );
}
