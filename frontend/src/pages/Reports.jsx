import { Count } from '../motion.jsx';
import { useState } from 'react';
import { Bars, EarningsChart } from '../charts.jsx';
import { api, queryString } from '../lib/api.js';
import { fullDate, money, moneyExact, moneyShort, number, route, tons } from '../lib/format.js';
import { go, useCan, useLoad } from '../lib/hooks.js';
import { printPage } from '../lib/phone.js';
import { Button, DateRange, Empty, Loaded, Page, Panel, Plate, presets, Table, Tabs, useFeedback } from '../ui.jsx';

const exports = [
  ['trip-profit', 'Trips with profit', 'money.view'], ['truck-profit', 'Truck profit', 'money.view'], ['driver-performance', 'Drivers', 'money.view'], ['diesel-usage', 'Diesel use', 'reports.view'], ['invoices', 'Invoices, for GST filing', 'money.view'], ['invoice-lines', 'Invoice lines', 'money.view'], ['payments', 'Payments received', 'money.view'], ['party-ledger', 'Party balances', 'money.view'], ['hire-ledger', 'Truck owners', 'money.view'],
  ['bank-transactions', 'Bank book', 'bank.view'], ['loan-installments', 'Loan EMIs', 'bank.view'], ['salary-payments', 'Salaries paid', 'salary.view'], ['driver-cash', 'Cash with drivers', 'cash.view'], ['supplier-ledger', 'Pump and shop balances', 'cash.view'], ['supplier-entries', 'Pump and shop slips and payments', 'cash.view'], ['tolls', 'FASTag tolls', 'cash.view'], ['delivery-orders', 'Delivery orders', 'money.view'], ['challans', 'Challans', 'ops.view'], ['workshop', 'Workshop', 'ops.view'], ['compliance-reminders', 'Papers', 'ops.view']
];
const bookkeeping = ['payments', 'bank-transactions'];

export default function Reports() {
  const [[from, to], setRange] = useState(() => presets()['This month']);
  const [tab, setTab] = useState('overview');
  const load = useLoad(`/reports/summary${queryString({ from, to })}`);
  const can = useCan();
  const { attempt } = useFeedback();
  const save = (kind, preset) => attempt(() => api.download(`/exports/${kind}${queryString({ from, to, preset })}`, `${kind}${preset ? `-${preset}` : ''}-${from}-to-${to}.csv`));
  return (
    <Page title="Reports" note={`${fullDate(from)} to ${fullDate(to)}`} actions={<><DateRange from={from} to={to} onChange={(a, b) => setRange([a, b])} /><Button onClick={() => printPage()}>Print</Button></>}>
      <Tabs value={tab} onChange={setTab} items={[['overview', 'Overview'], ['trucks', 'Trucks'], ['drivers', 'Drivers'], ['routes', 'Routes and parties'], ['files', 'Save as CSV']]} />
      {tab === 'files' ? <Panel flush title="Save any list for Excel, Tally or your CA" note="Uses the dates chosen above."><Table rows={exports.filter(([, , p]) => can(p))} rowKey={(r) => r[0]} columns={[{ key: 'n', label: 'List', render: (r) => r[1] }, { key: 'x', label: '', action: true, render: (r) => <div className="actions"><Button onClick={() => save(r[0])}>CSV</Button>{(bookkeeping.includes(r[0]) || r[0] === 'loan-installments') && <Button onClick={() => save(r[0], 'tally')}>Tally columns</Button>}{bookkeeping.includes(r[0]) && <Button onClick={() => save(r[0], 'zoho')}>Zoho columns</Button>}</div> }]} /></Panel> : <Loaded load={load}>{(r) => {
        const t = r.totals;
        const extra = Number(r.costs.workshop) + Number(r.costs.challans) + Number(r.costs.salaries || 0) + Number(r.costs.loose_tolls || 0) + Number(r.costs.shops || 0);
        const costs = [['diesel', 'Diesel'], ['hire', 'Truck hire'], ['toll', 'Toll'], ['allowance', 'Driver bhatta'], ['other', 'Other trip costs'], ['workshop', 'Workshop'], ['salaries', 'Driver salaries'], ['challans', 'Challans'], ['shops', 'Slips with no trip'], ['loose_tolls', 'Tolls with no trip']].filter(([k]) => Number(r.costs[k]) > 0).map(([k, label]) => ({ key: k, label, value: r.costs[k] })).sort((a, b) => b.value - a.value);
        if (!t.trips && !costs.length) return <Panel><Empty>No trips between these dates. Choose a longer period above.</Empty></Panel>;
        return <>
          {tab === 'overview' && <div className="stack">
            <div className="figures"><div><span>Freight earned</span><strong><Count id="reports.1">{moneyShort(t.freight)}</Count></strong><small>{number(t.trips)} trips, {tons(t.tons)}</small></div><div><span>Trip profit</span><strong><Count id="reports.2">{moneyShort(t.profit)}</Count></strong><small>after diesel, toll, bhatta, hire</small></div><div><span>Left after everything</span><strong className={Number(t.profit) - extra < 0 ? 'text-red' : ''}><Count id="reports.3">{moneyShort(Number(t.profit) - extra)}</Count></strong><small>also workshop, salaries, challans</small></div><div><span>Cost per ton</span><strong><Count id="reports.4">{money(t.cost_per_ton)}</Count></strong></div><div><span>Diesel average</span><strong><Count id="reports.5">{`${t.kmpl || '–'} km/l`}</Count></strong></div><div><span>Coal short</span><strong><Count id="reports.6">{tons(t.shortage_tons)}</Count></strong></div></div>
            {r.daily.length > 1 && <Panel title="Freight and trip costs"><EarningsChart rows={r.daily} /></Panel>}
            <div className="cols cols-2"><Panel title="Where the money goes">{costs.length ? <Bars names items={costs} /> : <p className="quiet">No costs recorded.</p>}</Panel><Panel title="Best trucks" note="After repairs, challans and costs with no trip"><Bars items={r.trucks.slice(0, 8).map((v) => ({ key: v.vehicle_id, label: <Plate small no={v.vehicle_no} id={v.vehicle_id} />, value: v.net_profit }))} /></Panel></div>
            <p className="quiet">Loan EMIs, insurance and office costs are not included. Your CA’s accounts will differ.</p></div>}
          {tab === 'trucks' && <Panel flush><Table rows={r.trucks} rowKey={(v) => v.vehicle_id} onRow={(v) => go(`/trucks/${v.vehicle_id}`)} max={100} columns={[{ key: 'v', label: 'Truck', main: true, render: (v) => <Plate small no={v.vehicle_no} market={v.ownership === 'market'} /> }, { key: 't', label: 'Trips', num: true, render: (v) => v.trips }, { key: 'k', label: 'km', num: true, render: (v) => number(v.distance_km) }, { key: 'l', label: 'km/l', num: true, render: (v) => v.kmpl || '–' }, { key: 'f', label: 'Freight', num: true, render: (v) => money(v.freight) }, { key: 'e', label: 'Trip costs', num: true, render: (v) => money(v.expenses) }, { key: 'w', label: 'Workshop', num: true, render: (v) => money(v.workshop) }, { key: 'c', label: 'Challans', num: true, render: (v) => money(v.challans) }, { key: 'o', label: 'Tolls and slips with no trip', num: true, render: (v) => money(v.other) }, { key: 'n', label: 'Left over', num: true, render: (v) => <strong className={Number(v.net_profit) < 0 ? 'text-red' : ''}>{money(v.net_profit)}</strong> }]} /></Panel>}
          {tab === 'drivers' && <Panel flush><Table rows={r.drivers} rowKey={(d, i) => d.driver_id || i} onRow={(d) => d.driver_id && go(`/drivers/${d.driver_id}`)} max={100} columns={[{ key: 'n', label: 'Driver', render: (d) => d.driver_name }, { key: 't', label: 'Trips', num: true, render: (d) => d.trips }, { key: 'k', label: 'km', num: true, render: (d) => number(d.distance_km) }, { key: 'l', label: 'km/l', num: true, render: (d) => d.kmpl || '–' }, { key: 'h', label: 'High diesel trips', num: true, render: (d) => <span className={d.diesel_flags ? 'text-red' : ''}>{d.diesel_flags}</span> }, { key: 's', label: 'Coal short', num: true, render: (d) => tons(d.shortage_tons) }, { key: 'p', label: 'Trip profit', num: true, render: (d) => money(d.profit) }]} /></Panel>}
          {tab === 'routes' && <div className="stack"><Panel flush title="Routes"><Table rows={r.routes} rowKey={(x) => x.mine_name + x.factory_name} columns={[{ key: 'r', label: 'Route', render: (x) => route(x.mine_name, x.factory_name) }, { key: 't', label: 'Trips', num: true, render: (x) => x.trips }, { key: 'w', label: 'Tons', num: true, render: (x) => tons(x.tons, false) }, { key: 'c', label: 'Cost per ton', num: true, render: (x) => moneyExact(x.cost_per_ton) }, { key: 'k', label: 'Freight per km', num: true, render: (x) => moneyExact(x.freight_per_km) }, { key: 'p', label: 'Profit', num: true, render: (x) => money(x.profit) }]} /></Panel><Panel flush title="Parties"><Table rows={r.parties} rowKey={(x) => x.factory_name} columns={[{ key: 'n', label: 'Party', render: (x) => x.factory_name }, { key: 't', label: 'Trips', num: true, render: (x) => x.trips }, { key: 'w', label: 'Tons', num: true, render: (x) => tons(x.tons, false) }, { key: 'f', label: 'Freight', num: true, render: (x) => money(x.freight) }, { key: 'b', label: 'They owe now', num: true, render: (x) => money(x.pending_balance) }]} /></Panel></div>}
        </>;
      }}</Loaded>}
    </Page>
  );
}
