import { useState } from 'react';
import { api } from '../lib/api.js';
import { date, fullDate, money, number, route, today, tons } from '../lib/format.js';
import { go, useCan, useLoad } from '../lib/hooks.js';
import { bankOptions, driverOptions, useMasters } from '../lib/masters.js';
import { Button, editable, Facts, Files, FormDialog, ImportDialog, Loaded, matches, MoreMenu, Page, Panel, Plate, SearchBox, Table, Tabs, Tag, useFeedback, Warn } from '../ui.jsx';

/** Money handed to a driver, or given back by him. */
export function CashForm({ driver, trip, kind = 'advance', onClose, onSaved }) {
  const can = useCan();
  const lists = useMasters(!driver && 'drivers', can('bank.write') && 'banks', 'routes');
  const { toast } = useFeedback();
  if (!lists) return null;
  return (
    <FormDialog title={kind === 'advance' ? 'Give an advance' : 'Cash given back'} note={[driver?.name, trip?.lr_number].filter(Boolean).join(', ')} onClose={onClose} initial={{ entry_date: today(), driver_id: driver?.id || '' }}
      fields={[!driver && { name: 'driver_id', label: 'Driver', type: 'picker', required: true, options: driverOptions(lists.drivers) }, { name: 'amount', label: 'Amount', type: 'money', required: true }, { name: 'entry_date', label: 'Date', type: 'date', required: true }, can('bank.write') && { name: 'bank_account_id', label: kind === 'advance' ? 'Paid from' : 'Put into', type: 'select', blank: 'Cash', options: bankOptions(lists.banks) }, { name: 'reference_no', label: 'UPI or reference number' }, { name: 'notes', label: 'Notes', wide: true }]}
      onSave={async (f) => { await api.post('/drivers/cash', { ...f, kind, trip_id: trip?.id }); toast(kind === 'advance' ? 'Advance recorded' : 'Cash recorded'); onSaved(); }} />
  );
}
function SalaryForm({ driver, onClose, onSaved }) {
  const can = useCan();
  const lists = useMasters(!driver && 'drivers', can('bank.write') && 'banks', 'routes');
  const { toast } = useFeedback();
  if (!lists) return null;
  const pending = Number(driver?.current_month_salary_pending) || '';
  return <FormDialog title="Pay salary" note={driver?.name} onClose={onClose} initial={{ payment_date: today(), driver_id: driver?.id || '', amount: pending }} saveLabel="Record salary"
    fields={[!driver && { name: 'driver_id', label: 'Driver', type: 'picker', required: true, options: driverOptions(lists.drivers), then: (_v, o) => ({ amount: Number(o?.row?.current_month_salary_pending) || '' }) }, { name: 'amount', label: 'Amount', type: 'money', required: true, hint: 'Starts at what is left for this month' }, { name: 'payment_date', label: 'Paid on', type: 'date', required: true }, { name: 'bank_account_id', label: 'Paid from', type: 'select', blank: 'Cash', options: bankOptions(lists.banks) }, { name: 'reference_no', label: 'Reference number' }, { name: 'narration', label: 'Note', wide: true, placeholder: 'December salary' }]}
    onSave={async (f) => { await api.post('/drivers/salary-payments', f); toast('Salary recorded'); onSaved(); }} />;
}
function DriverForm({ driver, onClose, onSaved }) {
  const can = useCan();
  const { toast } = useFeedback();
  return <FormDialog title={driver ? 'Edit driver' : 'Add driver'} onClose={onClose} initial={{ is_active: true, ...(driver && { ...editable(driver, ['name', 'phone', 'license_no', 'license_expiry', 'salary', 'per_trip_allowance', 'notes']), is_active: driver.is_active }) }}
    fields={[{ name: 'name', label: 'Name', required: true }, { name: 'phone', label: 'Phone', type: 'tel' }, { name: 'license_no', label: 'Driving licence number', upper: true }, { name: 'license_expiry', label: 'Licence expires on', type: 'date' }, can('salary.view') && { name: 'salary', label: 'Monthly salary', type: 'money' }, { name: 'per_trip_allowance', label: 'Usual bhatta per trip', type: 'money' }, { name: 'notes', label: 'Notes', type: 'textarea', wide: true }]}
    onSave={async (f) => { const saved = driver ? await api.put(`/drivers/${driver.id}`, f) : await api.post('/drivers', f); toast(`${saved.name} saved`); onSaved(saved); }} />;
}
const booked = (d) => d.status === 'available' && d.vacation_from > today();
const LeaveForm = ({ driver, onClose, onSaved }) => <FormDialog title={`Leave for ${driver.name}`} initial={{ vacation_from: today() }} onClose={onClose} fields={[{ name: 'vacation_from', label: 'First day', type: 'date', required: true }, { name: 'vacation_to', label: 'Last day', type: 'date', required: true, hint: 'He is marked free by himself after this' }, { name: 'notes', label: 'Reason', wide: true }]} onSave={async (f) => { await api.patch(`/drivers/${driver.id}/status`, { ...f, status: 'vacation' }); onSaved(); }} />;

const kindLabels = { advance: 'Advance given', returned: 'Cash given back', spent: 'Spent on trip', challan: 'Challan to recover' };
export function CashEntries({ data, onDelete }) {
  return <Table rows={data.entries} rowKey={(e) => e.kind + e.id} empty="No cash given to this driver yet." columns={[{ key: 'd', label: 'Date', render: (e) => date(e.date) }, { key: 'k', label: 'What', main: true, render: (e) => <>{kindLabels[e.kind]}<small>{[e.lr_number, e.reference_no, e.notes].filter(Boolean).join(', ')}</small></> }, { key: 'g', label: 'With driver', num: true, render: (e) => (['advance', 'challan'].includes(e.kind) ? money(e.amount) : '') }, { key: 's', label: 'Spent or returned', num: true, render: (e) => (['spent', 'returned'].includes(e.kind) ? money(e.amount) : '') },
    onDelete && { key: 'x', label: '', action: true, render: (e) => (['advance', 'returned'].includes(e.kind) ? <Button kind="quiet" onClick={() => onDelete(e)}>Delete</Button> : null) }]} />;
}
const balanceText = (value) => (Number(value) > 0 ? 'He is holding this' : Number(value) < 0 ? 'You owe him this' : 'Settled');

function Detail({ id }) {
  const load = useLoad(`/drivers/${id}`);
  const can = useCan();
  const cash = useLoad(can('cash.view') ? `/drivers/${id}/cash` : null);
  const { attempt, confirm } = useFeedback();
  const [open, setOpen] = useState('');
  const d = load.data;
  const done = () => { setOpen(''); load.reload(); cash.reload(); };
  const write = can('drivers.write');
  return (
    <Page back={['drivers', '#/drivers']} title={d ? <>{d.name}<Tag value={d.status} /></> : 'Driver'} note={d?.phone} actions={d && <>{d.phone && <a className="btn btn-plain" href={`tel:${d.phone}`}>Call</a>}{write && d.status === 'available' && <Button onClick={() => setOpen('leave')}>Give leave</Button>}{write && booked(d) && <Button onClick={() => attempt(() => api.patch(`/drivers/${id}/status`, { status: 'available' }), 'Booked leave cancelled').then(done)}>Cancel booked leave</Button>}{write && ['vacation', 'inactive'].includes(d.status) && <Button onClick={() => attempt(() => api.patch(`/drivers/${id}/status`, { status: 'available' }), `${d.name} is back`).then(done)}>Back to work</Button>}{write && <Button onClick={() => setOpen('edit')}>Edit</Button>}</>}>
      <Loaded load={load}>{() => (
        <div className="stack">
          <Panel><Facts items={[['Truck', d.current_vehicle_no ? <Plate key="p" small no={d.current_vehicle_no} id={d.current_vehicle_id} /> : '–'], ['Licence', d.license_no], ['Licence expires', d.license_expiry ? (d.license_expiry < today() ? <Warn key="w">{fullDate(d.license_expiry)}</Warn> : fullDate(d.license_expiry)) : 'Not added'], ['Trips', number(d.total_trips)], ['Diesel average', d.mileage ? `${d.mileage} km/l` : '–'], ['High diesel trips', d.abnormal_diesel_trips, d.abnormal_diesel_trips > 2 ? 'red' : ''], ['Days on trips this month', d.duty_days], ['Leave this month', d.leave_days], can('salary.view') && ['Salary', money(d.salary)], can('salary.view') && ['Left to pay this month', money(d.current_month_salary_pending)], ['Phone login', d.login_id ? 'Yes' : 'No, add one in Settings'], booked(d) && ['Leave booked', `${date(d.vacation_from)} to ${date(d.vacation_to)}`]]} />{d.notes && <p style={{ marginTop: 12 }}>{d.notes}</p>}
            <div className="actions" style={{ marginTop: 14 }}>{can('salary.write') && <Button onClick={() => setOpen('salary')}>Pay salary</Button>}{can('salary.view') && <a className="btn btn-plain" href="#/salaries">Month sheet</a>}{write && <Button kind="quiet" onClick={async () => { if (await confirm({ title: `Remove ${d.name}?`, body: 'If he has trips or payments he is archived, and his login stops working.', action: 'Remove driver' }) && await attempt(() => api.del(`/drivers/${id}`))) go('/drivers'); }}>Remove driver</Button>}</div></Panel>
          <div className="cols cols-2">
            {cash.data && <Panel title={`Cash: ${money(Math.abs(cash.data.balance))}`} note={balanceText(cash.data.balance)} flush actions={can('cash.write') && <><Button onClick={() => setOpen('returned')}>Cash back</Button><Button onClick={() => setOpen('advance')}>Give advance</Button></>}><CashEntries data={cash.data} onDelete={can('cash.write') ? async (e) => { if (await confirm({ title: `Delete this entry of ${money(e.amount)}?`, action: 'Delete entry' }) && await attempt(() => api.del(`/drivers/cash/${e.id}`))) done(); } : undefined} /></Panel>}
            <Panel title="Trips" flush><Table rows={d.trips} onRow={(t) => go(`/trips/${t.id}`)} empty="No trips yet." columns={[{ key: 'd', label: 'Date', render: (t) => <>{date(t.trip_date)}<small>{t.lr_number}</small></> }, { key: 'v', label: 'Truck', main: true, render: (t) => <><Plate small no={t.vehicle_no} /> <Tag value={t.status} /></> }, { key: 'r', label: 'Route', render: (t) => route(t.mine_name, t.factory_name) }, { key: 'w', label: 'Loaded', num: true, render: (t) => tons(t.weight_tons) }, { key: 'm', label: 'km/l', num: true, render: (t) => <span className={t.abnormal_diesel ? 'text-red' : ''}>{t.mileage || '–'}</span> }]} /></Panel>
            <Panel title="Duty and leave" flush><Table rows={d.history} columns={[{ key: 's', label: 'State', render: (h) => <Tag value={h.status} /> }, { key: 'f', label: 'From', render: (h) => date(h.start_date) }, { key: 't', label: 'To', render: (h) => (h.end_date ? date(h.end_date) : 'now') }, { key: 'n', label: 'Note', render: (h) => h.notes || '' }]} max={12} /></Panel>
            <Panel><Files type="driver" id={id} canAdd={write} label="Licence and photos" /></Panel>
          </div>
        </div>
      )}</Loaded>
      {open === 'edit' && <DriverForm driver={d} onClose={() => setOpen('')} onSaved={done} />}{open === 'leave' && <LeaveForm driver={d} onClose={() => setOpen('')} onSaved={done} />}{open === 'salary' && <SalaryForm driver={d} onClose={() => setOpen('')} onSaved={done} />}{['advance', 'returned'].includes(open) && <CashForm driver={d} kind={open} onClose={() => setOpen('')} onSaved={done} />}
    </Page>
  );
}
function Cash() {
  const load = useLoad('/drivers/cash');
  return <Loaded load={load}>{(rows) => <Panel flush title="Cash with drivers" note="Advances, less cash given back, less what each man spent on trips where he had an advance."><Table rows={rows} rowKey={(r) => r.driver_id} onRow={(r) => go(`/drivers/${r.driver_id}`)} empty="No advances recorded yet." columns={[{ key: 'n', label: 'Driver', render: (r) => r.driver_name }, { key: 'g', label: 'Given', num: true, render: (r) => money(r.advances_given) }, { key: 's', label: 'Spent on trips', num: true, render: (r) => money(r.trip_spend) }, { key: 'b', label: 'Given back', num: true, render: (r) => money(r.cash_returned) }, { key: 'c', label: 'Challans to recover', num: true, render: (r) => money(r.challan_recovery) }, { key: 't', label: 'Balance', num: true, render: (r) => <>{money(Math.abs(r.balance))}<small>{balanceText(r.balance)}</small></> }]} /></Panel>}</Loaded>;
}
function Salaries() {
  const load = useLoad('/drivers/salary-payments');
  const can = useCan();
  const [open, setOpen] = useState(false);
  const { attempt, confirm } = useFeedback();
  return <Loaded load={load}>{(rows) => <><Panel flush title="Salary paid" note="To pay everyone for a month with leave, loans and cash worked out, use the month sheet." actions={<><a className="btn btn-plain" href="#/salaries">Open month sheet</a>{can('salary.write') && <Button kind="primary" onClick={() => setOpen(true)}>Pay salary</Button>}</>}><Table rows={rows} empty="No salary recorded yet." columns={[{ key: 'd', label: 'Date', render: (p) => date(p.payment_date) }, { key: 'n', label: 'Driver', main: true, render: (p) => <>{p.driver_name}<small>{p.narration}</small></> }, { key: 'b', label: 'From', render: (p) => p.account_name || 'Cash' }, { key: 'r', label: 'Reference', render: (p) => p.reference_no || '–' }, { key: 'a', label: 'Amount', num: true, render: (p) => money(p.amount) }, can('salary.write') && { key: 'x', label: '', action: true, render: (p) => (p.sheet_id ? <a href={`#/salaries/slip/${p.sheet_id}`}>Slip</a> : <Button kind="quiet" onClick={async () => { if (await confirm({ title: `Delete ${money(p.amount)} paid to ${p.driver_name}?`, action: 'Delete payment' }) && await attempt(() => api.del(`/drivers/salary-payments/${p.id}`))) load.reload(); }}>Delete</Button>) }]} /></Panel>{open && <SalaryForm onClose={() => setOpen(false)} onSaved={() => { setOpen(false); load.reload(); }} />}</>}</Loaded>;
}
function List() {
  const [all, setAll] = useState(false);
  const load = useLoad(`/drivers${all ? '?all=true' : ''}`);
  const can = useCan();
  const { attempt } = useFeedback();
  const [tab, setTab] = useState('list');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState('');
  return (
    <Page title="Drivers" actions={<>{can('salary.view') && <MoreMenu label="Excel">{can('drivers.write') && <Button onClick={() => setOpen('import')}>Load drivers from Excel</Button>}<Button onClick={() => attempt(() => api.download('/drivers/export', 'drivers.xlsx'))}>Save all as Excel</Button></MoreMenu>}{can('drivers.write') && <Button kind="primary" onClick={() => setOpen('new')}>Add driver</Button>}</>}>
      <Tabs value={tab} onChange={setTab} items={[['list', 'All drivers', load.data?.length], can('cash.view') && ['cash', 'Cash with drivers'], can('salary.view') && ['salary', 'Salaries']]} />
      {tab === 'cash' && <Cash />}{tab === 'salary' && <Salaries />}
      {tab === 'list' && <><div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Name, phone, licence or truck" /><label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Show archived</label></div>
        <Loaded load={load}>{(rows) => <Panel flush><Table rows={rows.filter((d) => matches(search, d.name, d.phone, d.license_no, d.current_vehicle_no))} onRow={(d) => go(`/drivers/${d.id}`)} empty="No drivers match." columns={[{ key: 'n', label: 'Driver', main: true, render: (d) => <><strong>{d.name}</strong> <Tag value={d.is_active ? d.status : 'inactive'}>{d.is_active ? undefined : 'Archived'}</Tag><small>{d.phone}</small></> }, { key: 'v', label: 'Truck', render: (d) => (d.current_vehicle_no ? <Plate small no={d.current_vehicle_no} /> : '–') }, { key: 't', label: 'Trips', num: true, render: (d) => number(d.total_trips) }, { key: 'm', label: 'km/l', num: true, render: (d) => <>{d.mileage || '–'}{d.abnormal_diesel_trips > 0 && <small className="text-red">{d.abnormal_diesel_trips} high</small>}</> }, { key: 'l', label: 'Licence until', render: (d) => (d.license_expiry ? <span className={d.license_expiry < today() ? 'text-red' : ''}>{date(d.license_expiry)}</span> : 'Not added') }, can('cash.view') && { key: 'c', label: 'Cash balance', num: true, render: (d) => money(d.cash_balance) }, can('salary.view') && { key: 's', label: 'Salary left', num: true, render: (d) => money(d.current_month_salary_pending) }]} /></Panel>}</Loaded></>}
      {open === 'new' && <DriverForm onClose={() => setOpen('')} onSaved={(d) => go(`/drivers/${d.id}`)} />}
      {open === 'import' && <ImportDialog title="Load drivers from Excel" note="Drivers are matched by licence number, or by name and phone." base="/drivers/import" template={['/drivers/template', 'driver-template.xlsx']} onClose={() => setOpen('')} onDone={() => { setOpen(''); load.reload(); }} />}
    </Page>
  );
}
export default function Drivers({ parts }) { return parts[0] ? <Detail key={parts[0]} id={parts[0]} /> : <List />; }
