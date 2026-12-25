import { useState } from 'react';
import { api } from '../lib/api.js';
import { date, fullDate, moneyExact, number, today, toPaisa } from '../lib/format.js';
import { useCan, useLoad } from '../lib/hooks.js';
import { nameOptions, useMasters } from '../lib/masters.js';
import { Button, Dialog, editable, FormDialog, Loaded, matches, Page, Panel, SearchBox, Table, Tag, useFeedback } from '../ui.jsx';
import './money-pages.css';

const rupees = (v) => (Number.isInteger(Number(v)) ? `₹${number(v)}` : moneyExact(v));
/** Diesel price in force on a day, from the list the server sends newest first. */
const priceOn = (prices, day) => prices.find((p) => p.price_on <= day);
/** Same rule as backend/src/services/rates.js */
const moved = (rate, base, share, price) => toPaisa(Number(rate) * (1 + (Number(price) - Number(base)) / Number(base) * Number(share) / 100));
const upDown = (change) => `${number(Math.abs(change), 2)}% ${change >= 0 ? 'more' : 'less'}`;
function why(r, diesel) {
  if (!r.base_diesel) return 'Fixed, it does not move with diesel.';
  if (!diesel) return 'It moves with diesel, but no diesel price is entered yet, so the agreed rate is used.';
  const change = (Number(diesel.price) - Number(r.base_diesel)) / Number(r.base_diesel) * 100;
  if (Math.abs(change) < 1e-9) return `Diesel is still ${rupees(r.base_diesel)} a litre, the same as when the rate was agreed.`;
  return `Diesel was ${rupees(r.base_diesel)} when this was agreed and is ${rupees(diesel.price)} now, ${upDown(change)}. ${number(r.diesel_share, 2)}% of the freight moves with diesel, so the rate is ${upDown(change * r.diesel_share / 100)}.`;
}

function RateForm({ row, pair, prices, onClose, onSaved }) {
  const lists = useMasters('mines', 'factories');
  const { toast } = useFeedback();
  if (!lists) return null;
  return <FormDialog title={row ? 'Change rate' : 'Add rate'} wide={false} onClose={onClose} saveLabel="Save rate" note={row ? 'Trips already made keep the rate they have. To change the rate from a new day, add a new one instead.' : 'New trips on this route take this rate from the day you choose. Trips already made keep theirs.'}
    initial={row ? editable({ ...row, rate: Number(row.rate), base_diesel: row.base_diesel && Number(row.base_diesel), diesel_share: row.diesel_share && Number(row.diesel_share) }, ['mine_id', 'factory_id', 'from_date', 'rate', 'base_diesel', 'diesel_share', 'notes']) : { from_date: today(), ...(pair && { mine_id: pair.mine_id, factory_id: pair.factory_id, base_diesel: pair.base_diesel ? Number(priceOn(prices, today())?.price || pair.base_diesel) : '', diesel_share: pair.diesel_share ? Number(pair.diesel_share) : '' }) }}
    fields={(f) => { const d = priceOn(prices, today()); const rule = Number(f.rate) > 0 && Number(f.base_diesel) > 0 && f.diesel_share !== '' && f.diesel_share !== undefined && f.diesel_share !== null; return [
      { name: 'mine_id', label: 'Mine', type: 'picker', required: true, options: nameOptions(lists.mines) }, { name: 'factory_id', label: 'Party', type: 'picker', required: true, options: nameOptions(lists.factories) },
      { name: 'rate', label: 'Rate for one ton', type: 'money', required: true }, { name: 'from_date', label: 'From', type: 'date', required: true },
      { heading: 'Diesel rule', note: 'Only if the contract says so' },
      { name: 'base_diesel', label: 'Diesel price when agreed', type: 'money', required: Number(f.diesel_share) > 0, hint: d ? `Latest price is ${rupees(d.price)}, from ${date(d.price_on)}` : 'For one litre' },
      { name: 'diesel_share', label: 'Share that moves with diesel, %', type: 'number', required: Number(f.base_diesel) > 0, hint: rule ? `If diesel rises by ₹1, the rate rises by ${moneyExact(toPaisa(Number(f.rate) / Number(f.base_diesel) * Number(f.diesel_share) / 100))}${d ? `. Today it would be ${moneyExact(moved(f.rate, f.base_diesel, f.diesel_share, d.price))}` : ''}` : 'Often 30 to 50' },
      { name: 'notes', label: 'Notes', wide: true, placeholder: 'Agreed with whom, letter number' }]; }}
    onSave={async (f) => { if (row) await api.put(`/rates/${row.id}`, f); else await api.post('/rates', f); toast('Rate saved'); onSaved(); }} />;
}
function DieselForm({ onClose, onSaved }) {
  const { toast } = useFeedback();
  return <FormDialog title="Diesel price" note="A second price for the same day replaces the first." onClose={onClose} saveLabel="Save price" initial={{ price_on: today() }} fields={[{ name: 'price', label: 'Price of one litre', type: 'money', required: true }, { name: 'price_on', label: 'From', type: 'date', required: true }]}
    onSave={async (f) => { await api.post('/rates/diesel', f); toast('Diesel price saved'); onSaved(); }} />;
}
function History({ group, diesel, canWrite, onClose, onNew, onEdit, onDelete }) {
  return (
    <Dialog title={`${group.mine_name} to ${group.factory_name}`} note="Newest first. Old trips keep the rate they were made with." wide onClose={onClose} foot={<>{canWrite && <Button kind="primary" onClick={onNew}>New rate</Button>}</>}>
      {group.current && <p>{why(group.current, diesel)}</p>}
      <Table rows={group.rows} columns={[{ key: 'f', label: 'From', main: true, render: (r) => <>{fullDate(r.from_date)} {r.current ? <Tag tone="green">Now</Tag> : r.from_date > today() ? <Tag tone="blue">Starts later</Tag> : null}</> }, { key: 'r', label: 'Agreed rate', num: true, render: (r) => rupees(r.rate) }, { key: 'd', label: 'Diesel rule', render: (r) => (r.base_diesel ? `${number(r.diesel_share, 2)}% moves, from ${rupees(r.base_diesel)}` : 'None') }, { key: 'b', label: 'By', render: (r) => <>{r.by_name || '–'}<small>{date(r.created_at)}</small></> }, { key: 'n', label: 'Notes', render: (r) => r.notes || '–' },
        canWrite && { key: 'x', label: '', action: true, render: (r) => <div className="actions row-actions"><Button kind="quiet" onClick={() => onEdit(r)}>Change</Button><Button kind="quiet" onClick={() => onDelete(r)}>Delete</Button></div> }]} />
    </Dialog>
  );
}
export default function Rates() {
  const load = useLoad('/rates');
  const can = useCan();
  const agree = can('trips.approve');
  const { attempt, confirm } = useFeedback();
  const [search, setSearch] = useState('');
  const [pair, setPair] = useState('');
  const [open, setOpen] = useState(null);
  const { rates = [], prices = [] } = load.data || {};
  const diesel = priceOn(prices, today());
  const groups = Object.values(rates.reduce((all, r) => { const id = `${r.mine_id}${r.factory_id}`; all[id] ??= { id, mine_id: r.mine_id, factory_id: r.factory_id, mine_name: r.mine_name, factory_name: r.factory_name, trips: r.trips_30, rows: [] }; all[id].rows.push(r); return all; }, {}))
    .map((g) => ({ ...g, current: g.rows.find((r) => r.current), next: g.rows.filter((r) => r.from_date > today()).at(-1) }));
  const shown = groups.find((g) => g.id === pair);
  const saved = () => { setOpen(null); load.reload(); };
  const remove = async (r) => { if (await confirm({ title: `Delete the rate of ${rupees(r.rate)} from ${date(r.from_date)}?`, body: 'Trips already made keep their rate. New trips use the rate before it, if there is one.', action: 'Delete rate' }) && await attempt(() => api.del(`/rates/${r.id}`))) load.reload(); };
  return (
    <Page title="Freight rates" note="A new trip takes the rate of its mine and party on its day. Trips already made keep the rate they were made with." actions={<>{can('billing.write') && <Button onClick={() => setOpen({ kind: 'diesel' })}>Add diesel price</Button>}{agree && <Button kind="primary" onClick={() => setOpen({ kind: 'rate' })}>Add rate</Button>}</>}>
      <Loaded load={load}>{() => <div className="cols cols-main">
        <div>{groups.length > 6 && <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Mine or party" /></div>}
          <Panel flush><Table rows={groups.filter((g) => matches(search, g.mine_name, g.factory_name))} onRow={(g) => setPair(g.id)} empty={agree ? 'No rates yet. Add the agreed rate for each mine and party, and nobody has to type it on a trip again.' : 'No rates yet. The owner or a manager adds them.'} columns={[
            { key: 'n', label: 'Route', main: true, render: (g) => <><strong>{g.mine_name} to {g.factory_name}</strong><small>{g.trips} {g.trips === 1 ? 'trip' : 'trips'} in 30 days</small></> },
            { key: 'a', label: 'Agreed', num: true, render: (g) => (g.current ? <>{rupees(g.current.rate)}<small>from {date(g.current.from_date)}</small></> : '–') },
            { key: 't', label: 'Today', num: true, render: (g) => (g.current ? <strong>{rupees(g.current.now)}</strong> : <span className="quiet">not started</span>) },
            { key: 'w', label: 'How it was worked out', render: (g) => <span className="rate-why">{g.current ? why(g.current, diesel) : ''}{g.next && <> <Tag tone="blue">{rupees(g.next.rate)} from {date(g.next.from_date)}</Tag></>}</span> }]} /></Panel></div>
        <Panel title="Diesel price" note={diesel ? `${rupees(diesel.price)} a litre now` : undefined} flush><Table rows={prices} rowKey={(p) => p.price_on} max={10} empty="No price yet. Enter today’s price if any contract moves with diesel." columns={[{ key: 'd', label: 'From', main: true, render: (p) => fullDate(p.price_on) }, { key: 'p', label: 'One litre', num: true, render: (p) => { const before = prices[prices.indexOf(p) + 1]; const by = before && toPaisa(p.price - before.price); return <>{moneyExact(p.price)}{by ? <small>{by > 0 ? 'up' : 'down'} {moneyExact(Math.abs(by))}</small> : null}</>; } }, { key: 'b', label: 'By', render: (p) => p.by_name || '–' }]} /></Panel>
      </div>}</Loaded>
      {shown && !open && <History group={shown} diesel={diesel} canWrite={agree} onClose={() => setPair('')} onNew={() => setOpen({ kind: 'rate', pair: shown.current || shown.rows[0] })} onEdit={(row) => setOpen({ kind: 'rate', row })} onDelete={remove} />}
      {open?.kind === 'rate' && <RateForm row={open.row} pair={open.pair} prices={prices} onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.kind === 'diesel' && <DieselForm onClose={() => setOpen(null)} onSaved={saved} />}
    </Page>
  );
}
