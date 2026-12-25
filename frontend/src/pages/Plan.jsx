import { AlertTriangle, GripVertical, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { addDays, date, fullDate, route, stages, today, tons } from '../lib/format.js';
import { go, useCan, useLoad, useRoute, useSession } from '../lib/hooks.js';
import { copyText, printPage } from '../lib/phone.js';
import { Button, Empty, Loaded, matches, Page, Panel, Plate, SearchBox, Tabs, Tag, useFeedback } from '../ui.jsx';
import { readable } from './ops.jsx';
import './fleet-pages.css';

const weekday = (day) => new Date(`${day}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long' });
const dayName = (day) => (day === today() ? 'today' : day === addDays(today(), 1) ? 'tomorrow' : `${weekday(day)}, ${date(day)}`);
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const read = (key) => { try { return JSON.parse(sessionStorage.getItem(key)) || []; } catch { return []; } };

/** What the truck is doing, in the words the planner thinks in. */
const standing = (t, day) => {
  if (t.current_trip_id) return `${stages[t.current_trip_status]} to ${t.current_to || 'party not set'}, ${t.free_on < today() ? `was due ${date(t.free_on)}` : `due back ${t.free_on === day ? 'that day' : date(t.free_on)}`}`;
  if (t.idle_days === null) return 'Free, no trips yet';
  return t.idle_days > 0 ? `Free for ${count(t.idle_days, 'day')}` : 'Free since today';
};
const late = (t, day) => t.current_trip_id && t.free_on > day;

const Problems = ({ list }) => (list.length ? <ul className="plan-problems">{list.map((p) => <li key={p}><AlertTriangle size={14} aria-hidden />{readable(p)}</li>)}</ul> : null);

/** Everything to know before sending this truck that day. */
const notes = (t, day) => [...t.problems, ...(late(t, day) ? [`Due back only on ${date(t.free_on)}`] : []), ...(t.booked ? [`Already planned for ${date(t.booked)}`] : [])];

function TruckCard({ truck, day, picked, onPick, onDrag }) {
  const problems = [...notes(truck, day), ...(truck.pending_challans ? [count(truck.pending_challans, 'unpaid challan')] : [])];
  return (
    <li draggable={Boolean(onPick)} onDragStart={(e) => onDrag(e, truck.id)}>
      <div className="plan-truck" role={onPick ? 'checkbox' : undefined} aria-checked={onPick ? picked : undefined} aria-label={onPick ? [truck.vehicle_no, standing(truck, day), ...problems].join(', ') : undefined} tabIndex={onPick ? 0 : undefined}
        onClick={onPick && (() => onPick(truck.id))} onKeyDown={onPick && ((e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); onPick(truck.id); } })}>
        {onPick && <GripVertical className="plan-grip" size={16} aria-hidden />}
        <div><Plate small no={truck.vehicle_no} market={truck.ownership === 'market'} />{Number(truck.capacity_tons) > 0 && <span className="quiet"> {tons(truck.capacity_tons)}</span>}<small>{standing(truck, day)}</small><Problems list={problems} /></div>
        {onPick && <i className="plan-box" aria-hidden />}
      </div>
    </li>
  );
}

function Row({ row, truck, day, drivers, twice, onDriver, onRemove, onDrag }) {
  const driver = drivers.find((d) => d.id === row.driver_id);
  const away = driver && driver.status === 'on_duty' && !(truck.current_trip_id && truck.last_driver_id === driver.id) ? [`${driver.name} is on another truck now`] : [];
  const problems = [...notes(truck, day), ...(driver?.problems || []), ...away, ...(driver && twice ? [`${driver.name} is on this plan twice`] : [])];
  return (
    <li className="plan-row" draggable onDragStart={(e) => onDrag(e, truck.id)}>
      <Plate small no={truck.vehicle_no} market={truck.ownership === 'market'} />
      <select aria-label={`Driver for ${truck.vehicle_no}`} aria-invalid={!row.driver_id || undefined} value={row.driver_id} onChange={(e) => onDriver(truck.id, e.target.value)}>
        <option value="">Choose a driver</option>{drivers.map((d) => <option key={d.id} value={d.id}>{d.name}{d.problems.length ? ' (see note)' : d.status === 'on_duty' ? ' (on a trip)' : ''}</option>)}
      </select>
      <button type="button" className="icon-btn" aria-label={`Take ${truck.vehicle_no} off this order`} onClick={() => onRemove(truck.id)}><X size={18} /></button>
      <Problems list={problems} />
    </li>
  );
}

function OrderCard({ order, day, rows, saved, picked, onPlace, children }) {
  const [over, setOver] = useState(false);
  const planned = rows + saved.length;
  const inTime = !order.last_day || order.last_day >= day;
  const need = inTime ? order.trucks_a_day : order.loads_left; // past its target date everything that is left is needed
  const extra = planned > order.loads_left;
  return (
    <section className={`plan-order${over ? ' over' : ''}${picked ? ' may-drop' : ''}`} aria-label={`D.O. ${order.do_number}`}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(true); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); setOver(false); onPlace(order.id, e.dataTransfer.getData('text/plain').split(',')); }}
      onClick={(e) => { if (picked && !e.target.closest('a, button, select, .plan-row')) onPlace(order.id); }}>
      <header>
        <div><h3>{route(order.mine_name, order.factory_name)}</h3><p><a href={`#/orders/${order.id}`}>{order.do_number}</a>, {tons(Math.round(order.pending_tons))} left{inTime ? order.last_day ? `, until ${date(order.last_day)}` : '' : `, valid until ${date(order.valid_until)}`} {['high', 'urgent'].includes(order.priority) && <Tag value={order.priority} />}</p></div>
        <div className="plan-need"><b>{planned}</b><span>{need > 0 ? <>of {need} needed</> : 'planned'}</span></div>
      </header>
      {need > 0 && <div className="plan-meter" aria-hidden><i style={{ width: `${Math.min(100, planned / need * 100)}%` }} /></div>}
      {order.mine_closed && <p className="plan-closed"><AlertTriangle size={16} aria-hidden />The mine is closed on {weekday(day)}s.</p>}
      {extra && <p className="plan-closed"><AlertTriangle size={16} aria-hidden />Only {count(order.loads_left, 'load')} left on this order.</p>}
      {saved.length > 0 && <ul className="plan-saved">{saved.map((t) => <li key={t.id}><a href={`#/trips/${t.id}`}>{t.vehicle_no}</a> {t.driver_name} <span className="quiet">{t.status === 'planned' ? 'saved' : stages[t.status].toLowerCase()}</span></li>)}</ul>}
      {rows > 0 && <ul className="plan-rows">{children}</ul>}
      {picked > 0 && <Button kind="primary" onClick={() => onPlace(order.id)}>Put {count(picked, 'truck')} here</Button>}
    </section>
  );
}

function Planner({ data, day, reload }) {
  const { user } = useSession();
  const can = useCan();
  const { attempt } = useFeedback();
  const [said, setSaid] = useState(''); // in the bar, because a message on top would cover the button that comes next
  const key = `tms_plan_${user.id}_${day}`;
  const [rows, setRows] = useState(() => read(key));
  const [picked, setPicked] = useState([]);
  const [search, setSearch] = useState('');
  const [side, setSide] = useState('trucks');
  const [busy, setBusy] = useState(false);
  const write = can('trips.write') && day >= today();
  const trucks = useMemo(() => new Map(data.trucks.map((t) => [t.id, t])), [data.trucks]);
  const orders = useMemo(() => new Set(data.orders.map((o) => o.id)), [data.orders]);
  const saved = useMemo(() => new Set(data.planned.map((t) => t.vehicle_id)), [data.planned]);
  // someone else may have planned the same truck, or the order may be finished, since this was put together
  const live = rows.filter((r) => trucks.has(r.vehicle_id) && orders.has(r.delivery_order_id) && !saved.has(r.vehicle_id));
  useEffect(() => { try { if (live.length) sessionStorage.setItem(key, JSON.stringify(live)); else sessionStorage.removeItem(key); } catch { /* private window */ } }, [key, live]);
  const onPlan = new Set(live.map((r) => r.vehicle_id));
  const busyDrivers = (list) => new Set([...list.map((r) => r.driver_id), ...data.planned.map((t) => t.driver_id)]);

  const place = (orderId, ids = picked) => {
    const moving = ids.filter((id) => trucks.has(id) && !saved.has(id));
    if (!moving.length || !write) return;
    setRows((all) => {
      const next = all.filter((r) => !saved.has(r.vehicle_id));
      for (const id of moving) {
        const at = next.findIndex((r) => r.vehicle_id === id);
        if (at >= 0) next[at] = { ...next[at], delivery_order_id: orderId };
        else { const usual = trucks.get(id).last_driver_id; next.push({ vehicle_id: id, delivery_order_id: orderId, driver_id: data.drivers.some((d) => d.id === usual) && !busyDrivers(next).has(usual) ? usual : '' }); }
      }
      return next;
    });
    setPicked([]);
    const order = data.orders.find((o) => o.id === orderId);
    setSaid(`${moving.length === 1 ? trucks.get(moving[0]).vehicle_no : count(moving.length, 'truck')} put on ${order.do_number}`);
  };
  const remove = (id) => setRows((all) => all.filter((r) => r.vehicle_id !== id));
  const pick = (id) => setPicked((all) => (all.includes(id) ? all.filter((x) => x !== id) : [...all, id]));
  const drag = (e, id) => { const ids = picked.includes(id) ? picked : [id]; e.dataTransfer.setData('text/plain', ids.join()); e.dataTransfer.effectAllowed = 'move'; };
  const missing = live.filter((r) => !r.driver_id);
  const save = async () => {
    if (missing.length) { setSide('orders'); setTimeout(() => { const box = document.querySelector('.plan-row select[aria-invalid]'); box?.scrollIntoView({ block: 'center' }); box?.focus({ preventScroll: true }); }, 50); return; }
    setBusy(true);
    const done = await attempt(() => api.post('/plan', { date: day, rows: live }), (r) => `${count(r.planned, 'trip')} planned. Drivers see them on their phones.`);
    setBusy(false);
    if (done) { setRows([]); try { sessionStorage.removeItem(key); } catch { /* private window */ } go(`/plan/list?date=${day}`); }
    reload();
  };
  const shown = data.trucks.filter((t) => !onPlan.has(t.id) && !saved.has(t.id) && matches(search, t.vehicle_no, t.current_to));
  const groups = [
    ['Free now', shown.filter((t) => !t.current_trip_id && t.status !== 'repair')],
    [`Back by ${dayName(day)}`, shown.filter((t) => t.current_trip_id && !late(t, day)).sort((a, b) => a.free_on.localeCompare(b.free_on))],
    ['Not back in time, or in the workshop', shown.filter((t) => late(t, day) || (!t.current_trip_id && t.status === 'repair'))]
  ];
  const free = groups[0][1].length + groups[1][1].length;
  return (
    <>
      <div className="plan-switch"><Tabs value={side} onChange={setSide} items={[['trucks', 'Trucks', free], ['orders', 'Orders and plan', live.length + data.planned.length]]} /></div>
      <div className={`plan show-${side}`}>
        <div className="plan-orders">
          {data.orders.length === 0 && <Panel><Empty action={can('orders.write') && <a className="btn btn-primary" href="#/orders">Delivery orders</a>}>No open order has coal left for this day. Add a delivery order first, then put trucks on it.</Empty></Panel>}
          {data.orders.map((o) => {
            const mine = live.filter((r) => r.delivery_order_id === o.id);
            return <OrderCard key={o.id} order={o} day={day} rows={mine.length} saved={data.planned.filter((t) => t.delivery_order_id === o.id)} picked={picked.length} onPlace={place}>
              {mine.map((r) => <Row key={r.vehicle_id} row={r} truck={trucks.get(r.vehicle_id)} day={day} drivers={data.drivers} twice={r.driver_id && live.filter((x) => x.driver_id === r.driver_id).length > 1} onDrag={drag} onRemove={remove} onDriver={(id, driver) => setRows((all) => all.map((x) => (x.vehicle_id === id ? { ...x, driver_id: driver } : x)))} />)}
            </OrderCard>;
          })}
          {data.planned.some((t) => !orders.has(t.delivery_order_id)) && <Panel title="Other trips that day"><ul className="plan-saved">{data.planned.filter((t) => !orders.has(t.delivery_order_id)).map((t) => <li key={t.id}><a href={`#/trips/${t.id}`}>{t.vehicle_no}</a> {t.driver_name}, {route(t.mine_name, t.factory_name)}</li>)}</ul></Panel>}
        </div>
        <Panel flush className="plan-trucks" title={`${free} trucks to send`} note="Longest free first">
          <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); e.dataTransfer.getData('text/plain').split(',').forEach(remove); }}>
            <div className="plan-search"><SearchBox value={search} onChange={setSearch} placeholder="Truck number" /></div>
            {groups.map(([title, list], i) => list.length > 0 && <details key={title} open={i < 2 || Boolean(search)}><summary>{title} <em>{list.length}</em></summary><ul>{list.map((t) => <TruckCard key={t.id} truck={t} day={day} picked={picked.includes(t.id)} onPick={write ? pick : undefined} onDrag={drag} />)}</ul></details>)}
            {shown.length === 0 && <Empty>{search ? 'No truck matches.' : 'Every truck is on the plan.'}</Empty>}
          </div>
        </Panel>
      </div>
      {write && (picked.length > 0 || live.length > 0) && (
        <div className="plan-bar" role="region" aria-label="Plan">
          {picked.length > 0 ? <>
            <div className="plan-bar-top"><strong>{picked.length === 1 ? <Plate small no={trucks.get(picked[0])?.vehicle_no} /> : count(picked.length, 'truck')}<span className="wide-only"> chosen. Now choose the order.</span><span className="narrow-only"> on which order?</span></strong><Button kind="quiet" onClick={() => setPicked([])}>Clear</Button></div>
            <div className="plan-choose narrow-only">{data.orders.map((o) => { const n = live.filter((r) => r.delivery_order_id === o.id).length + data.planned.filter((t) => t.delivery_order_id === o.id).length; return <button key={o.id} type="button" onClick={() => place(o.id)}><b>{route(o.mine_name, o.factory_name)}</b><small>{o.do_number}, {o.trucks_a_day > 0 ? `${n} of ${o.trucks_a_day} planned` : `${n} planned`}{o.mine_closed ? <span className="text-red">, mine closed</span> : ''}</small></button>; })}</div>
          </> : <div className="plan-bar-top"><span role="status">{missing.length ? <span className="text-red">{missing.length === 1 ? `Choose a driver for ${trucks.get(missing[0].vehicle_id).vehicle_no}` : `${missing.length} trucks have no driver`}</span> : said || 'Not saved yet'}</span><div className="actions"><Button kind="quiet" onClick={() => { setRows([]); setSaid(''); }}>Clear all</Button><Button kind="primary" busy={busy} onClick={save}>Plan {count(live.length, 'trip')}</Button></div></div>}
        </div>
      )}
    </>
  );
}

const byMine = (trips) => { const groups = new Map(); for (const t of trips) { const k = t.mine_name || 'Mine not set'; groups.set(k, [...(groups.get(k) || []), t]); } return [...groups]; };
const asText = (company, mine, day, trips) => [`*${company || 'Trucks'}: ${mine}, ${fullDate(day)}*`, ...trips.map((t, i) => `${i + 1}. ${t.vehicle_no}, ${[t.driver_name, t.driver_phone].filter(Boolean).join(' ')}, ${[t.do_number && `D.O. ${t.do_number}`, t.factory_name].filter(Boolean).join(', ')}`), count(trips.length, 'truck')].join('\n');

/** The paper or message the mine gets: which truck comes, who drives it and for which order. */
function DayList({ data, day }) {
  const settings = useLoad('/settings');
  const { toast } = useFeedback();
  const company = settings.data?.company_name;
  const copy = async (text) => { try { await copyText(text); toast('List copied'); } catch { toast('This browser did not allow copying', 'red'); } };
  if (!data.planned.length) return <Panel><Empty action={<a className="btn btn-primary" href={`#/plan?date=${day}`}>Plan trips</a>}>No trips are planned for {dayName(day)} yet.</Empty></Panel>;
  return <div className="copies">{byMine(data.planned).map(([mine, trips]) => {
    const text = asText(company, mine, day, trips);
    return (
      <div key={mine} className="paper plan-paper">
        <div className="actions no-print"><a className="btn btn-primary" target="_blank" rel="noreferrer" href={`https://wa.me/?text=${encodeURIComponent(text)}`}>Send on WhatsApp</a><Button onClick={() => copy(text)}>Copy as text</Button></div>
        <h1>{mine}</h1><p>{company ? `${company}. ` : ''}Trucks for {weekday(day)}, {fullDate(day)}</p>
        <table><thead><tr><th>No.</th><th>Truck</th><th>Driver</th><th>Phone</th><th>Order</th><th>To</th></tr></thead><tbody>{trips.map((t, i) => <tr key={t.id}><td>{i + 1}</td><td><b>{t.vehicle_no}</b></td><td>{t.driver_name}</td><td>{t.driver_phone || '–'}</td><td>{t.do_number || '–'}</td><td>{t.factory_name || '–'}</td></tr>)}</tbody></table>
        <p>{count(trips.length, 'truck')}</p>
      </div>
    );
  })}</div>;
}

export default function Plan({ parts }) {
  const { params } = useRoute();
  const asked = params.get('date') || '';
  const day = /^20\d\d-\d\d-\d\d$/.test(asked) ? asked : addDays(today(), 1);
  const load = useLoad(`/plan?date=${day}`);
  const other = useLoad('/trips?status=planned&pageSize=200');
  const list = parts[0] === 'list';
  const data = useMemo(() => {
    if (load.data?.date !== day) return null;
    const booked = new Map((other.data?.rows || []).filter((t) => t.trip_date !== day && t.trip_date >= addDays(today(), -1)).map((t) => [t.vehicle_id, t.trip_date]));
    return { ...load.data, trucks: load.data.trucks.map((t) => ({ ...t, booked: booked.get(t.id) })) };
  }, [load.data, other.data, day]);
  const move = (d) => go(`/plan${list ? '/list' : ''}?date=${d}`);
  const title = day === addDays(today(), 1) ? 'Tomorrow’s plan' : day === today() ? 'Today’s plan' : `Plan for ${date(day)}`;
  return (
    <div className={list ? 'printing-paper' : undefined}>
      <Page title={list ? `List for ${dayName(day)}` : title} back={list ? ['the plan', `#/plan?date=${day}`] : undefined} note={data ? `${fullDate(day)}, ${weekday(day)}. ${data.planned.length ? `${count(data.planned.length, 'trip')} saved.` : 'Choose trucks, then the order they go on. On a computer you can also drag them.'}` : undefined}
        actions={<><Button aria-label="Day before" onClick={() => move(addDays(day, -1))}>‹</Button><input type="date" aria-label="Day" value={day} style={{ width: 'auto' }} onChange={(e) => { if (e.target.value >= '2020') move(e.target.value); }} /><Button aria-label="Next day" onClick={() => move(addDays(day, 1))}>›</Button>
          {list ? <Button onClick={printPage}>Print</Button> : data?.planned.length > 0 && <a className="btn btn-plain" href={`#/plan/list?date=${day}`}>List for the mine</a>}</>}>
        <Loaded load={{ ...load, data }}>{() => (list ? <DayList data={data} day={day} /> : <Planner key={day} data={data} day={day} reload={load.reload} />)}</Loaded>
      </Page>
    </div>
  );
}
