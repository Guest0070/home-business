import { useState } from 'react';
import { api, queryString } from '../lib/api.js';
import { dateTime, money, moneyExact, number } from '../lib/format.js';
import { useCan, useDebounced, useLoad, useRoute } from '../lib/hooks.js';
import { Button, DateRange, Facts, ImportDialog, Loaded, Page, Panel, Plate, SearchBox, Table, Tabs, Tag, useFeedback } from '../ui.jsx';

export default function Tolls() {
  const { params } = useRoute();
  const [[from, to], setRange] = useState(['', '']);
  const [search, setSearch] = useState(params.get('search') || '');
  const [tab, setTab] = useState('all');
  const [open, setOpen] = useState(false);
  const seen = useDebounced(search);
  const load = useLoad(`/tolls${queryString({ from, to, search: seen, loose: tab === 'loose' ? 'true' : '' })}`);
  const can = useCan();
  const { attempt, confirm, toast } = useFeedback();
  const write = can('cash.write');
  const last = load.data?.last;
  const undo = async () => { if (await confirm({ title: `Take back the last file, ${last.count} tolls?`, body: `${money(last.amount)} read on ${dateTime(last.at)}. They also leave their trips.`, action: 'Take back' }) && await attempt(() => api.del(`/tolls/batch/${last.batch_id}`))) load.reload(); };
  const done = (result) => {
    setOpen(false);
    load.reload();
    if (result?.kept_typed?.length) toast(`${result.kept_typed.length} trip${result.kept_typed.length === 1 ? '' : 's'} already had a toll typed in, which was kept: ${result.kept_typed.slice(0, 5).join(', ')}`, 'amber');
  };
  return (
    <Page title="FASTag tolls" note="Load the statement from your FASTag bank. Each toll goes to the trip the truck was on at that hour." actions={write && <>{last && <Button onClick={undo}>Take back last file</Button>}<Button kind="primary" onClick={() => setOpen(true)}>Load FASTag statement</Button></>}>
      <Tabs value={tab} onChange={setTab} items={[['all', 'All'], ['loose', 'No trip at that time']]} />
      <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Truck or toll plaza" /><DateRange from={from} to={to} onChange={(a, b) => setRange([a, b])} />{(from || to) && <Button onClick={() => setRange(['', ''])}>All dates</Button>}</div>
      <Loaded load={load}>{(d) => <div className="stack">
        {d.totals.count > 0 && <Panel><Facts items={[['Tolls', number(d.totals.count)], ['Amount', money(d.totals.amount)], ['With no trip', `${number(d.totals.loose)}, ${money(d.totals.loose_amount)}`, d.totals.loose ? 'red' : '']]} /></Panel>}
        <Panel flush note={d.rows.length < d.totals.count ? `The newest ${d.rows.length} are listed. Choose dates to see the others.` : undefined} title={d.rows.length < d.totals.count ? 'Newest first' : undefined}><Table rows={d.rows} empty={last ? 'No tolls match.' : 'Download the statement as Excel or CSV from your FASTag bank’s site, then load it here.'} tone={(r) => (r.trip_id ? '' : 'amber')} columns={[
          { key: 'v', label: 'Truck', main: true, render: (r) => <Plate small no={r.vehicle_no} id={r.vehicle_id} /> }, { key: 'd', label: 'When', render: (r) => dateTime(r.paid_at) }, { key: 'p', label: 'Toll plaza', render: (r) => <>{r.plaza || '–'}<small>{r.reference_no}</small></> },
          { key: 't', label: 'Trip', render: (r) => (r.trip_id ? <><a href={`#/trips/${r.trip_id}`}>{r.lr_number}</a><small>{r.driver_name}</small></> : <Tag tone="amber">No trip</Tag>) }, { key: 'a', label: 'Amount', num: true, render: (r) => moneyExact(r.amount) },
          write && { key: 'x', label: '', action: true, render: (r) => <Button kind="quiet" onClick={async () => { if (await confirm({ title: `Delete this toll of ${moneyExact(r.amount)}?`, action: 'Delete toll' }) && await attempt(() => api.del(`/tolls/${r.id}`))) load.reload(); }}>Delete</Button> }]} /></Panel>
      </div>}</Loaded>
      {open && <ImportDialog title="Load FASTag statement" note="Excel (.xlsx) or CSV from any FASTag bank. It needs a date, a vehicle number and an amount. Recharges and tolls you already loaded are left out." accept=".xlsx,.csv" base="/tolls/import" onClose={() => setOpen(false)} onDone={done} />}
    </Page>
  );
}
