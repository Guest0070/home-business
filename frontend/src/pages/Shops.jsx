import { useMemo, useState } from 'react';
import { api, queryString } from '../lib/api.js';
import { date, fullDate, money, moneyExact, moneyShort, number, today } from '../lib/format.js';
import { go, useCan, useLoad } from '../lib/hooks.js';
import { bankOptions, truckOptions, useMasters } from '../lib/masters.js';
import { readSlips } from '../lib/paste.js';
import { printPage } from '../lib/phone.js';
import { Button, DateRange, Dialog, editable, Facts, FormDialog, Loaded, matches, MoreMenu, Notice, Page, Panel, Plate, presets, SearchBox, Table, Tag, useFeedback } from '../ui.jsx';

const shopKinds = [['pump', 'Diesel pump'], ['tyres', 'Tyre shop'], ['workshop', 'Workshop'], ['spares', 'Spare parts'], ['other', 'Other']];
const kindName = Object.fromEntries(shopKinds);
const items = [['diesel', 'Diesel'], ['tyres', 'Tyres'], ['spares', 'Spare parts'], ['repair', 'Repair'], ['other', 'Other']];
const itemName = Object.fromEntries(items);
const usual = { pump: 'diesel', tyres: 'tyres', workshop: 'repair', spares: 'spares', other: 'other' };

function ShopForm({ shop, onClose, onSaved }) {
  const { toast } = useFeedback();
  return <FormDialog title={shop ? 'Edit account' : 'Add pump or shop'} onClose={onClose} initial={{ kind: 'pump', is_active: true, opening_balance: '', ...(shop && { ...editable(shop, ['name', 'kind', 'phone', 'gstin', 'notes']), opening_balance: Number(shop.opening_balance) || '', is_active: shop.is_active }) }}
    fields={[{ name: 'name', label: 'Name', required: true }, { name: 'kind', label: 'What it is', type: 'select', options: shopKinds }, { name: 'phone', label: 'Phone', type: 'tel' }, { name: 'gstin', label: 'GSTIN', upper: true, max: 15 },
      { name: 'opening_balance', label: 'You already owe', type: 'money', min: -1e9, hint: 'From your old book, before the first slip here' }, { name: 'notes', label: 'Notes', type: 'textarea', wide: true }, shop && { name: 'is_active', label: 'In use', type: 'check' }]}
    onSave={async (f) => { const saved = shop ? await api.put(`/suppliers/${shop.id}`, f) : await api.post('/suppliers', f); toast(`${saved.name} saved`); onSaved(saved); }} />;
}

const landed = (r) => ({ trip: `Added to trip ${r.lr_number}`, typed: `Trip ${r.lr_number} already had this diesel, so its cost stays the same`, truck: r.vehicle_id ? 'No open trip that day, so it counts on the truck' : 'Slip saved' }[r.went_to]);
/** Slips come in bundles, so the form stays open for the next one. */
function SlipForm({ shop, onClose, onSaved }) {
  const lists = useMasters('vehicles');
  const { toast } = useFeedback();
  const [next, setNext] = useState({ n: 0, entry_date: today() });
  if (!lists) return null;
  return <FormDialog key={next.n} title={next.n ? `Next slip (${next.n} saved)` : 'Add slip'} note={shop.name} saveLabel="Save slip" onClose={onClose} initial={{ entry_date: next.entry_date, item: usual[shop.kind] }}
    fields={(f) => [{ name: 'vehicle_id', label: 'Truck', type: 'picker', options: truckOptions(lists.vehicles), required: f.item === 'diesel', hint: 'The cost goes to the trip it was on that day' }, { name: 'entry_date', label: 'Date on the slip', type: 'date', required: true }, { name: 'item', label: 'What was taken', type: 'select', options: items },
      f.item === 'diesel' && { name: 'litres', label: 'Litres', type: 'number' }, { name: 'amount', label: 'Amount', type: 'money', required: true, hint: f.item === 'diesel' && Number(f.litres) > 0 && Number(f.amount) > 0 ? `${moneyExact(f.amount / f.litres)} a litre` : undefined }, { name: 'bill_no', label: 'Slip or bill number' }, { name: 'notes', label: 'Notes', wide: true }]}
    onSave={async (f) => { const r = await api.post(`/suppliers/${shop.id}/bills`, f); toast(landed(r)); onSaved(); setNext({ n: next.n + 1, entry_date: f.entry_date }); }} />;
}
function PasteSlips({ shop, onClose, onSaved }) {
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => readSlips(text), [text]);
  const save = async () => { setBusy(true); setProblem(''); try { setResult(await api.post(`/suppliers/${shop.id}/bills/bulk`, { rows })); } catch (e) { setProblem(e.message); } setBusy(false); };
  const missing = <span className="text-red">missing</span>;
  if (result) return (
    <Dialog title={`${result.added} slips added, ${money(result.total)}`} onClose={onSaved} foot={<Button kind="primary" onClick={onSaved}>Done</Button>}>
      <Facts items={[['Added to trips', result.trip], ['Trip already had the diesel', result.typed], ['No open trip, on the truck', result.truck]]} />
      {result.skipped.length > 0 && <><h3>Left out</h3><Table rows={result.skipped} rowKey={(r) => r.row} columns={[{ key: 'row', label: 'Row' }, { key: 'vehicle_no', label: 'Truck' }, { key: 'amount', label: 'Amount', num: true }, { key: 'reason', label: 'Why' }]} /></>}
    </Dialog>
  );
  return (
    <Dialog title="Paste the pump’s bill" wide onClose={onClose} note="Copy the rows from Excel or WhatsApp. The columns can be in any order: date, truck, litres, amount, slip number. Slips you already have are left out." foot={<><Notice>{problem}</Notice><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={busy} disabled={!rows.length || rows.length > 500} onClick={save}>Add {rows.length || ''} slips</Button></>}>
      <textarea rows={6} autoFocus aria-label="Pasted rows" value={text} onChange={(e) => setText(e.target.value)} placeholder={'12/12/2026\tCG04AB1234\t120\t11280\t7112'} />
      {rows.length > 500 && <Notice tone="amber">Paste up to 500 rows at a time.</Notice>}
      {rows.length > 0 && <Table rows={rows} rowKey={(_r, i) => i} max={50} foot={{ a: money(rows.reduce((s, r) => s + Number(r.amount), 0)), d: `${rows.length} rows` }} columns={[{ key: 'd', label: 'Date', render: (r) => (r.entry_date ? fullDate(r.entry_date) : missing) }, { key: 'v', label: 'Truck', main: true, render: (r) => (r.vehicle_no ? <Plate small no={r.vehicle_no.replace(/[\s-]/g, '')} /> : missing) }, { key: 'l', label: 'Litres', num: true, render: (r) => (r.litres ? number(r.litres, 2) : 'not given') }, { key: 'a', label: 'Amount', num: true, render: (r) => (r.amount ? money(r.amount) : missing) }, { key: 'b', label: 'Slip', render: (r) => r.bill_no || '–' }]} />}
    </Dialog>
  );
}
function PayShop({ shop, onClose, onSaved }) {
  const can = useCan();
  const banks = useMasters(can('bank.write') ? 'banks' : '');
  const { toast } = useFeedback();
  return <FormDialog title="Record payment" note={`${shop.name}, you owe ${moneyExact(shop.balance)}`} onClose={onClose} initial={{ entry_date: today(), kind: 'payment', amount: Number(shop.balance) > 0 ? shop.balance : '' }}
    fields={(f) => [{ name: 'kind', label: 'What is it', type: 'select', options: [['payment', 'Payment'], ['discount', 'Discount they gave']] }, { name: 'amount', label: 'Amount', type: 'money', required: true }, { name: 'entry_date', label: 'Date', type: 'date', required: true }, f.kind === 'payment' && can('bank.write') && { name: 'bank_account_id', label: 'Paid from', type: 'select', blank: 'Cash, or not from a bank account', options: bankOptions(banks?.banks) }, { name: 'reference_no', label: 'UTR or cheque number' }, { name: 'notes', label: 'Notes', wide: true }]}
    onSave={async (f) => { await api.post(`/suppliers/${shop.id}/payments`, f); toast('Recorded'); onSaved(); }} />;
}

function Statement({ id }) {
  const [[from, to], setRange] = useState(() => presets()['This financial year']);
  const load = useLoad(`/suppliers/${id}${queryString({ from, to })}`);
  const settings = useLoad('/settings');
  const can = useCan();
  const { attempt, confirm } = useFeedback();
  const [open, setOpen] = useState('');
  const s = load.data;
  const write = can('cash.write');
  const done = () => { setOpen(''); load.reload(); };
  const remove = async (e) => { if (await confirm({ title: `Delete this ${e.kind === 'bill' ? 'slip' : 'payment'} of ${moneyExact(e.amount)}?`, body: e.on_trip ? `Its cost also leaves trip ${e.lr_number}.` : e.account_name ? 'Its entry in the bank book goes too.' : undefined, action: 'Delete' }) && await attempt(() => api.del(`/suppliers/entries/${e.id}`))) load.reload(); };
  const drop = async () => { if (await confirm({ title: `Remove ${s.name}?`, body: 'If it has entries it is archived, not deleted.', action: 'Remove account' }) && await attempt(() => api.del(`/suppliers/${id}`))) go('/shops'); };
  const what = (e) => (e.kind === 'bill' ? [itemName[e.item], e.litres && `${number(e.litres, 2)} litres`].filter(Boolean).join(', ') : e.kind === 'payment' ? 'Paid' : 'Discount');
  return (
    <div className="printing-paper"><Page back={['pumps and shops', '#/shops']} title={s?.name || 'Account'} note={s && [kindName[s.kind], s.phone].filter(Boolean).join(', ')} actions={s && <>
      <MoreMenu><Button onClick={() => printPage()}>Print or save PDF</Button>{write && <Button onClick={() => setOpen('edit')}>Edit account</Button>}{write && <Button onClick={drop}>Remove account</Button>}</MoreMenu>
      {write && <Button onClick={() => setOpen('paste')}>Paste their bill</Button>}{write && <Button onClick={() => setOpen('pay')}>Record payment</Button>}{write && <Button kind="primary" onClick={() => setOpen('slip')}>Add slip</Button>}</>}>
      <div className="toolbar"><DateRange from={from} to={to} onChange={(a, b) => setRange([a, b])} /></div>
      <Loaded load={load}>{() => <>
        <div className="stack no-print">
          <Panel><Facts items={[[Number(s.balance) < 0 ? 'Paid ahead' : 'You owe now', moneyExact(Math.abs(s.balance)), Number(s.balance) > 0 ? 'red' : ''], ['Taken in these dates', money(s.entries.filter((e) => e.kind === 'bill').reduce((t, e) => t + Number(e.amount), 0))], ['Paid in these dates', money(s.entries.filter((e) => e.kind === 'payment').reduce((t, e) => t + Number(e.amount), 0))], ['Diesel in these dates', `${number(s.entries.reduce((t, e) => t + Number(e.litres || 0), 0))} litres`]]} />{s.notes && <p style={{ marginTop: 12 }}>{s.notes}</p>}</Panel>
          <Panel flush><Table rows={[...s.entries].reverse()} empty="Nothing between these dates. Add a slip, or paste the pump’s bill." columns={[
            { key: 'd', label: 'Date', render: (e) => <>{date(e.date)}<small>{e.bill_no}</small></> }, { key: 'w', label: 'What', main: true, render: (e) => <>{e.kind === 'bill' ? what(e) : <Tag tone="green">{what(e)}</Tag>}<small>{[e.account_name, e.reference_no, e.notes].filter(Boolean).join(', ')}</small></> },
            { key: 'v', label: 'Truck', render: (e) => (e.vehicle_no ? <><Plate small no={e.vehicle_no} />{e.trip_id ? <small><a href={`#/trips/${e.trip_id}`}>{e.lr_number}</a></small> : <small>{e.source === 'job' ? 'workshop job' : 'no trip'}</small>}</> : '–') },
            { key: 't', label: 'Taken', num: true, render: (e) => (e.kind === 'bill' ? moneyExact(e.amount) : '–') }, { key: 'p', label: 'Paid', num: true, render: (e) => (e.kind === 'bill' ? '–' : moneyExact(e.amount)) }, { key: 'b', label: 'You owe', num: true, render: (e) => moneyExact(e.balance) },
            write && { key: 'x', label: '', action: true, render: (e) => (e.source === 'job' ? <a href="#/workshop">Open workshop</a> : <Button kind="quiet" onClick={() => remove(e)}>Delete</Button>) }]} /></Panel>
        </div>
        <article className="paper only-print"><div className="two"><div><h1>{settings.data?.company_name}</h1><p>{settings.data?.address}</p></div><div style={{ textAlign: 'right' }}><h1>Account statement</h1><p>{s.name}</p><p>{fullDate(from)} to {fullDate(to)}</p></div></div>
          <table><thead><tr><th>Date</th><th>Slip</th><th>Truck</th><th>Details</th><th className="num">Taken</th><th className="num">Paid</th><th className="num">Balance</th></tr></thead><tbody><tr><td /><td /><td /><td>Opening balance</td><td /><td /><td className="num">{moneyExact(s.opening)}</td></tr>{s.entries.map((e) => <tr key={e.id}><td>{fullDate(e.date)}</td><td>{e.bill_no || e.reference_no}</td><td>{e.vehicle_no}</td><td>{what(e)}</td><td className="num">{e.kind === 'bill' ? moneyExact(e.amount) : ''}</td><td className="num">{e.kind === 'bill' ? '' : moneyExact(e.amount)}</td><td className="num">{moneyExact(e.balance)}</td></tr>)}</tbody><tfoot><tr><th colSpan={6}>{Number(s.closing) >= 0 ? 'To be paid' : 'Paid ahead'}</th><th className="num">{moneyExact(Math.abs(s.closing))}</th></tr></tfoot></table></article>
      </>}</Loaded>
      {open === 'slip' && <SlipForm shop={s} onClose={() => setOpen('')} onSaved={load.reload} />}
      {open === 'paste' && <PasteSlips shop={s} onClose={() => setOpen('')} onSaved={done} />}
      {open === 'pay' && <PayShop shop={s} onClose={() => setOpen('')} onSaved={done} />}
      {open === 'edit' && <ShopForm shop={s} onClose={() => setOpen('')} onSaved={done} />}
    </Page></div>
  );
}

function List() {
  const [all, setAll] = useState(false);
  const load = useLoad(`/suppliers${all ? '?all=true' : ''}`);
  const can = useCan();
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const owed = (load.data || []).reduce((s, r) => s + Math.max(0, Number(r.balance)), 0);
  return (
    <Page title="Pumps and shops" note={load.data?.length ? `You owe ${moneyShort(owed)} in all` : undefined} actions={can('cash.write') && <Button kind="primary" onClick={() => setOpen(true)}>Add pump or shop</Button>}>
      <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Name or phone" /><label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Show archived</label></div>
      <Loaded load={load}>{(rows) => <Panel flush><Table rows={rows.filter((r) => matches(search, r.name, r.phone, kindName[r.kind]))} onRow={(r) => go(`/shops/${r.id}`)} empty="Add the pumps, tyre shops and workshops that give you credit. Each slip then fills the trip’s diesel by itself, and you can check their monthly bill in a minute." columns={[
        { key: 'n', label: 'Name', main: true, render: (r) => <><strong>{r.name}</strong>{!r.is_active && <> <Tag>Archived</Tag></>}<small>{kindName[r.kind]}</small></> }, { key: 'p', label: 'Phone', render: (r) => r.phone || '–' }, { key: 'l', label: 'Last slip', render: (r) => date(r.last_bill) }, { key: 't', label: 'Taken so far', num: true, render: (r) => money(r.bills) }, { key: 'a', label: 'Paid so far', num: true, render: (r) => money(r.paid) }, { key: 'b', label: 'You owe', num: true, render: (r) => <strong>{money(r.balance)}</strong> }]} /></Panel>}</Loaded>
      {open && <ShopForm onClose={() => setOpen(false)} onSaved={(s) => { setOpen(false); go(`/shops/${s.id}`); }} />}
    </Page>
  );
}
export default function Shops({ parts }) { return parts[0] ? <Statement key={parts[0]} id={parts[0]} /> : <List />; }
