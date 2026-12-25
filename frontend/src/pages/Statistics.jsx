import { useState } from 'react';
import { Count } from '../motion.jsx';
import { Bars, DayGrid, MonthBars, TruckDots } from '../charts.jsx';
import { queryString } from '../lib/api.js';
import { date, haltTypes, money, moneyShort, number, route, tons } from '../lib/format.js';
import { go, useLoad } from '../lib/hooks.js';
import { DateRange, Empty, Loaded, Page, Panel, Plate, presets, Table } from '../ui.jsx';

const percent = (v) => `${number(v, 0)}%`;
const known = (v, show) => (v === null || v === undefined ? '–' : show(v));
// name, label, how to show it, which direction is good (0: neither), note
const headline = [
  ['trips', 'Trips', (v) => number(v), 1], ['tons', 'Coal moved', (v) => `${number(v)} t`, 1], ['freight', 'Freight', moneyShort, 1], ['profit', 'Trip profit', moneyShort, 1],
  ['margin', 'Profit from each ₹100', (v) => `₹${number(v, 1)}`, 1], ['truck_use', 'Days own trucks were out', (v) => `${number(v, 1)}%`, 1], ['kmpl', 'Diesel average', (v) => `${v} km/l`, 1],
  ['trip_hours', 'Loading to delivery', (v) => `${number(v, 1)} h`, -1], ['short_kg_per_ton', 'Coal short per ton', (v) => `${number(v, 1)} kg`, -1], ['days_to_pay', 'Parties pay in', (v) => `${v} days`, -1]
];
const measures = [
  ['profit', 'Trip profit', moneyShort], ['freight', 'Freight', moneyShort], ['trips', 'Trips', (v) => number(v)], ['tons', 'Tons', (v) => number(v)], ['truck_use', 'Days trucks were out', percent],
  ['cost_per_ton', 'Cost per ton', money], ['kmpl', 'Diesel average, km/l', (v) => number(v, 2)], ['diesel_price', 'Diesel price per litre', (v) => `₹${number(v, 1)}`], ['shortage', 'Coal short, tons', (v) => number(v, 1)]
];

// Averages and percentages read better as "was 18%" than as a percentage of a percentage.
const totals = ['trips', 'tons', 'freight', 'profit'];
function Change({ now, before, good, was }) {
  if (before === null || before === undefined || now === null || now === undefined || !Number(before)) return <small>&nbsp;</small>;
  const change = Math.round((Number(now) - Number(before)) / Math.abs(Number(before)) * 100);
  if (Math.abs(change) < 1) return <small>Same as before</small>;
  return <small className={`change ${Math.sign(change) === good ? 'better' : 'worse'}`}>{change > 0 ? '▲' : '▼'} {was ? `was ${was(before)}` : `${number(Math.abs(change))}% ${change > 0 ? 'more' : 'less'}`}</small>;
}

export default function Statistics() {
  const [[from, to], setRange] = useState(() => presets()['Last 3 months']);
  const [measure, setMeasure] = useState('profit');
  const load = useLoad(`/reports/statistics${queryString({ from, to })}`);
  return (
    <Page title="Statistics" actions={<DateRange from={from} to={to} onChange={(a, b) => setRange([a, b])} />}>
      <Loaded load={load}>{(s) => {
        const [, label, format] = measures.find(([k]) => k === measure);
        // Months before the first trip are not zero, there was just no data yet.
        const first = s.months.findIndex((m) => m.trips > 0);
        const months = first < 0 ? [] : s.months.slice(Math.min(first, s.months.length - 3));
        const due = [['not_billed', 'Delivered, not billed'], ['not_due', 'Billed, not due yet'], ['d1_30', '1 to 30 days late'], ['d31_60', '31 to 60 days late'], ['d61_90', '61 to 90 days late'], ['d90', 'More than 90 days late']].map(([k, l]) => ({ key: k, label: l, value: s.ageing[k] }));
        const freight = s.parties.reduce((sum, p) => sum + Number(p.freight), 0);
        if (!months.length) return <Panel><Empty>Statistics appear here once you have trips.</Empty></Panel>;
        return <div className="stack">
          <div><div className="figures figures-5">{headline.map(([k, l, show, good]) => <div key={k}><span>{l}</span><strong><Count id={`stats.${k}`}>{known(s.now[k], show)}</Count></strong>{s.earlier && <Change now={s.now[k]} before={s.earlier[k]} good={good} was={totals.includes(k) ? null : show} />}</div>)}</div>
            <p className="quiet compare">{s.earlier ? `Compared with the ${s.days} days before, ${date(s.before.from)} to ${date(s.before.to)}.` : `There are no trips in the ${s.days} days before this, so there is nothing to compare with.`}</p></div>

          <div className="cols cols-wide"><Panel title="Month by month" actions={<select aria-label="What to show" value={measure} onChange={(e) => setMeasure(e.target.value)}>{measures.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}>
            <MonthBars rows={months} field={measure} label={label} format={format} />
            {s.pace && ['profit', 'freight', 'trips'].includes(measure) && <p className="quiet">If the rest of this month goes like its first {s.pace.day} days, it ends near {format(s.pace[measure])}.</p>}</Panel>
            <Panel title="What stands out" note="In the dates chosen above">{s.findings.length ? <ul className="findings">{s.findings.map((f) => <li key={f.text}>{f.link ? <a href={`#${f.link}`}>{f.text}</a> : f.text}</li>)}</ul> : <p className="quiet">No trips in this period.</p>}</Panel></div>

          <Panel title="Which trucks earn their keep" note="Own trucks. Profit is after repairs and challans.">{s.trucks.some((t) => t.trips) ? <div className="cols cols-2"><TruckDots trucks={s.trucks} onOpen={(t) => go(`/trucks/${t.vehicle_id}`)} />
            <div className="scroll-list"><Table rows={s.trucks} rowKey={(t) => t.vehicle_id} onRow={(t) => go(`/trucks/${t.vehicle_id}`)} max={200} columns={[{ key: 'v', label: 'Truck', main: true, render: (t) => <Plate small no={t.vehicle_no} /> }, { key: 'u', label: 'Days out', num: true, render: (t) => (t.days ? `${t.busy} of ${t.days}` : '–') }, { key: 'k', label: 'km/l', num: true, render: (t) => t.kmpl || '–' }, { key: 'd', label: 'Left over a day', num: true, render: (t) => (t.days ? money(t.net_profit / t.days) : '–') }, { key: 'n', label: 'Left over', num: true, render: (t) => <strong className={Number(t.net_profit) < 0 ? 'text-red' : ''}>{money(t.net_profit)}</strong> }]} /></div></div> : <p className="quiet">Own trucks made no trips in this period.</p>}</Panel>

          <Panel title="Trips on each day" note="Last 26 weeks"><DayGrid days={s.calendar} /></Panel>

          <div className="cols cols-2"><Panel title="Money still to come" note="As of today, for all dates"><Bars names items={due} /></Panel>
            <Panel title="Extra diesel" note={`${number(s.diesel.extra_litres)} litres over what the routes expect, about ${money(s.diesel.extra_cost)}`}>{s.drivers.length ? <Bars names items={s.drivers.map((d) => ({ key: d.driver_id, label: <a href={`#/drivers/${d.driver_id}`}>{d.driver_name}</a>, value: d.extra_cost }))} /> : <p className="quiet">None, or your routes have no expected litres yet. Set them in Settings, Places.</p>}</Panel></div>

          <Panel flush title="Parties"><Table rows={s.parties} rowKey={(p) => p.factory_id} onRow={(p) => go(`/payments/${p.factory_id}`)} columns={[{ key: 'n', label: 'Party', main: true, render: (p) => p.factory_name }, { key: 's', label: 'Share of freight', num: true, render: (p) => (freight ? percent(p.freight / freight * 100) : '–') }, { key: 'f', label: 'Freight', num: true, render: (p) => money(p.freight) }, { key: 'd', label: 'Pays in', num: true, render: (p) => (p.days_to_pay === null ? '–' : `${p.days_to_pay} days`) }, { key: 'c', label: 'You allow', num: true, render: (p) => `${p.credit_days} days` }, { key: 'o', label: 'Owes now', num: true, render: (p) => money(p.pending_balance) }, { key: 'l', label: 'Late', num: true, render: (p) => <span className={Number(p.overdue_amount) > 0 ? 'text-red' : ''}>{money(p.overdue_amount)}</span> }]} /></Panel>

          <div className="cols cols-wide"><Panel flush title="Routes"><Table rows={s.routes} rowKey={(r) => r.mine_name + r.factory_name} max={12} columns={[{ key: 'r', label: 'Route', main: true, render: (r) => route(r.mine_name, r.factory_name) }, { key: 't', label: 'Trips', num: true, render: (r) => r.trips }, { key: 'h', label: 'Loading to delivery', num: true, render: (r) => known(r.hours, (v) => `${number(v, 1)} h`) }, { key: 's', label: 'Short per ton', num: true, render: (r) => known(r.short_kg_per_ton, (v) => `${number(v, 1)} kg`) }, { key: 'p', label: 'Profit per trip', num: true, render: (r) => money(r.profit_per_trip) }]} /></Panel>
            <Panel title="Time lost on the way" note="From stops marked on trips">{s.halts.length ? <Bars names items={s.halts.map((h) => ({ key: h.halt_type, label: `${haltTypes[h.halt_type] || h.halt_type} (${h.times})`, value: h.hours }))} format={(v) => `${number(v)} h`} /> : <p className="quiet">No stops were marked in this period.</p>}</Panel></div>

          <details className="panel fold"><summary>All the monthly figures</summary><Table rows={[...months].reverse()} rowKey={(m) => m.month} columns={[{ key: 'm', label: 'Month', main: true, render: (m) => `${new Date(`${m.month}T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })}${m === months.at(-1) ? ', so far' : ''}` }, { key: 't', label: 'Trips', num: true, render: (m) => m.trips }, { key: 'w', label: 'Tons', num: true, render: (m) => number(m.tons) }, { key: 'f', label: 'Freight', num: true, render: (m) => money(m.freight) }, { key: 'e', label: 'Trip costs', num: true, render: (m) => money(m.expenses) }, { key: 'p', label: 'Trip profit', num: true, render: (m) => money(m.profit) }, { key: 'u', label: 'Trucks out', num: true, render: (m) => known(m.truck_use, percent) }, { key: 'c', label: 'Cost per ton', num: true, render: (m) => known(m.cost_per_ton, money) }, { key: 'k', label: 'km/l', num: true, render: (m) => m.kmpl || '–' }, { key: 'd', label: 'Diesel price', num: true, render: (m) => known(m.diesel_price, (v) => `₹${v}`) }, { key: 's', label: 'Coal short', num: true, render: (m) => tons(m.shortage) }]} /></details>
        </div>;
      }}</Loaded>
    </Page>
  );
}
