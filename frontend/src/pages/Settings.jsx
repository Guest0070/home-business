import { useState } from 'react';
import { api } from '../lib/api.js';
import { dateTime, money, number, route, words } from '../lib/format.js';
import { go, useCan, useLoad, useSession } from '../lib/hooks.js';
import { driverOptions, nameOptions, useMasters } from '../lib/masters.js';
import { Button, Dialog, editable, Facts, Field, FormDialog, Loaded, matches, Notice, Page, Panel, SearchBox, Table, Tabs, Tag, useFeedback } from '../ui.jsx';
import { ChangePassword } from './SignIn.jsx';
import { Security } from './TwoStep.jsx';

function Company() {
  const load = useLoad('/settings');
  return <Loaded load={load}>{(row) => <CompanyForm row={row} />}</Loaded>;
}
const companyKeys = ['company_name', 'address', 'phone', 'email', 'gstin', 'pan', 'state_code', 'invoice_prefix', 'invoice_footer', 'gst_mode', 'gst_rate', 'sac_code', 'credit_days', 'min_kmpl', 'idle_days', 'slow_trip_days', 'invoice_start', 'goods_name', 'lr_terms', 'insurance_phone', 'require_two_step'];
/** Changes a few settings and leaves the rest as they are on the server now. */
const saveSettings = async (change) => api.put('/settings', { ...editable(await api.get('/settings'), companyKeys), ...change });
function CompanyForm({ row }) {
  const can = useCan();
  const { toast } = useFeedback();
  const [form, setForm] = useState(() => editable(row, companyKeys));
  const [errors, setErrors] = useState({});
  const [problem, setProblem] = useState('');
  const locked = !can('settings.write');
  const fields = [
    { name: 'company_name', label: 'Company name', required: true }, { name: 'phone', label: 'Phone', hint: 'Drivers call this number from their phone' }, { name: 'address', label: 'Address', type: 'textarea', wide: true }, { name: 'email', label: 'Email' }, { name: 'insurance_phone', label: 'Insurance phone', type: 'tel', max: 40, hint: 'Shown to drivers on the accident page, also without signal' }, { name: 'gstin', label: 'GSTIN', upper: true, max: 15 }, { name: 'pan', label: 'PAN', upper: true, max: 10 }, { name: 'state_code', label: 'GST state code', max: 2, hint: 'Only if you have no GSTIN. Chhattisgarh is 22.' },
    { heading: 'Invoices' }, { name: 'invoice_prefix', label: 'Invoice numbers start with', upper: true, max: 5, required: true, hint: `They look like ${form.invoice_prefix}/26-27/0001 and restart each April` }, { name: 'credit_days', label: 'Usual days to pay', type: 'number', required: true }, { name: 'gst_mode', label: 'GST on freight', type: 'select', options: [['rcm', 'Party pays it (reverse charge)'], ['forward', 'You charge it'], ['none', 'No GST']], hint: 'Ask your CA which one you are registered for.' }, { name: 'gst_rate', label: 'GST rate, %', type: 'number', required: true }, { name: 'sac_code', label: 'SAC code', required: true }, { name: 'invoice_footer', label: 'Printed at the bottom', type: 'textarea', wide: true, hint: 'Bank details for payment, jurisdiction, terms' },
    { name: 'invoice_start', label: 'Go on from invoice number', type: 'number', hint: 'Only if you move here in the middle of the year. Write the number your next invoice should have, such as 215.' },
    { heading: 'Lorry receipts' }, { name: 'goods_name', label: 'Goods', hint: 'Printed on every LR, unless a trip says otherwise' }, { name: 'lr_terms', label: 'Terms printed on the LR', type: 'textarea', wide: true, hint: 'Copy them from your printed LR book' },
    { heading: 'Warnings' }, { name: 'min_kmpl', label: 'Flag diesel below, km/l', type: 'number', required: true }, { name: 'slow_trip_days', label: 'Flag a trip not delivered after, days', type: 'number', required: true }, { name: 'idle_days', label: 'Highlight a truck free for over, days', type: 'number', required: true }
  ];
  const save = async (e) => { e.preventDefault(); setProblem(''); setErrors({}); const { require_two_step: _elsewhere, ...typed } = form; try { await saveSettings(typed); toast('Settings saved'); } catch (error) { setErrors(error.fields || {}); setProblem(error.message); } };
  return <Panel><form className="form-grid" onSubmit={save} noValidate>{fields.map((x) => (x.heading ? <h3 key={x.heading} className="wide">{x.heading}</h3> : <Field key={x.name} field={{ ...x, disabled: locked }} value={form[x.name]} form={form} error={errors[x.name]} onChange={(v) => setForm({ ...form, [x.name]: v })} />))}<Notice>{problem}</Notice>{locked ? <p className="quiet wide">Only the owner can change these.</p> : <div className="wide"><Button kind="primary" type="submit">Save settings</Button></div>}</form></Panel>;
}

const roles = [['admin', 'Owner', 'Everything, including logins and settings'], ['manager', 'Manager', 'Everything except logins and settings'], ['accountant', 'Accounts', 'Bills, payments, bank, salaries and reports. Can add trips.'], ['dispatcher', 'Dispatch', 'Trips, trucks, drivers, papers, challans and driver cash. No rates, profit, bank or salaries.'], ['viewer', 'View only', 'Sees trips and trucks, changes nothing, no money'], ['driver', 'Driver', 'His own trips and cash on his phone, in Hindi or English']];
function Logins() {
  const load = useLoad('/users');
  const lists = useMasters('drivers');
  const { user: me } = useSession();
  const { attempt, confirm } = useFeedback();
  const [open, setOpen] = useState(null);
  const [secret, setSecret] = useState(null);
  const reset = async (u) => { if (!(await confirm({ title: `Reset the password for ${u.name}?`, body: 'His old password stops working and he is signed out everywhere.', action: 'Reset password' }))) return; const r = await attempt(() => api.post(`/users/${u.id}/reset-password`)); if (r) setSecret({ name: u.name, login: u.email || u.phone, password: r.temporary_password }); };
  return (
    <Loaded load={load}>{(rows) => <>
      <Panel flush title="Logins" note="Give each person their own. The history then shows who did what." actions={<Button kind="primary" onClick={() => setOpen({})}>Add login</Button>}><Table rows={rows} columns={[{ key: 'n', label: 'Name', main: true, render: (u) => <><strong>{u.name}</strong> {!u.is_active && <Tag tone="red">Switched off</Tag>}<small>{[u.email, u.phone].filter(Boolean).join(', ')}</small></> }, { key: 'r', label: 'Role', render: (u) => <>{u.role_label}{u.driver_name && <small>{u.driver_name}</small>}</> }, { key: 'l', label: 'Last signed in', render: (u) => (u.last_login_at ? dateTime(u.last_login_at) : 'Never') }, { key: 'x', label: '', action: true, render: (u) => <div className="actions"><Button kind="quiet" onClick={() => setOpen(u)}>Edit</Button>{u.id !== me.id && <Button kind="quiet" onClick={() => reset(u)}>Reset password</Button>}</div> }]} /></Panel>
      {open && <FormDialog title={open.id ? 'Edit login' : 'Add login'} onClose={() => setOpen(null)} initial={{ role: 'dispatcher', is_active: true, ...(open.id && { ...editable(open, ['name', 'email', 'phone', 'role', 'driver_id']), is_active: open.is_active }) }}
        fields={(f) => [{ name: 'name', label: 'Name', required: true }, { name: 'role', label: 'Role', type: 'select', options: roles.map(([v, l]) => [v, l]), hint: roles.find(([v]) => v === f.role)[2] }, f.role === 'driver' && { name: 'driver_id', label: 'Which driver', type: 'picker', required: true, options: driverOptions(lists?.drivers), then: (_v, o) => ({ ...(o?.row?.phone && !f.phone ? { phone: o.row.phone } : {}), ...(o?.label && !f.name ? { name: o.label } : {}) }) }, { name: 'phone', label: 'Phone', type: 'tel', hint: 'He can sign in with this' }, { name: 'email', label: 'Email', type: 'email', hint: 'Phone or email, at least one' }, open.id && { name: 'is_active', label: 'Can sign in', type: 'check' }]}
        onSave={async (f) => { if (open.id) await api.put(`/users/${open.id}`, f); else { const r = await api.post('/users', f); setSecret({ name: f.name, login: f.phone || f.email, password: r.temporary_password }); } setOpen(null); load.reload(); }} />}
      {secret && <Dialog title={`Login for ${secret.name}`} note="Shown once. He chooses his own password when he first signs in." onClose={() => setSecret(null)} foot={<><a className="btn btn-plain" target="_blank" rel="noreferrer" href={`https://wa.me/?text=${encodeURIComponent(`Coal TMS login\n${window.location.origin}\nLogin: ${secret.login}\nFirst password: ${secret.password}`)}`}>Send on WhatsApp</a><Button kind="primary" onClick={() => setSecret(null)}>Done</Button></>}><p>Login: <strong>{secret.login}</strong></p><p>First password: <strong style={{ fontSize: 22 }}>{secret.password}</strong></p></Dialog>}
    </>}</Loaded>
  );
}

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function Places() {
  const mines = useLoad('/mines'); const parties = useLoad('/factories'); const routes = useLoad('/routes');
  const can = useCan();
  const { attempt, confirm } = useFeedback();
  const [open, setOpen] = useState(null);
  const [search, setSearch] = useState('');
  const write = can('fleet.write') || can('billing.write');
  const done = () => { setOpen(null); mines.reload(); parties.reload(); routes.reload(); };
  const remove = (path, name) => async () => { if (await confirm({ title: `Remove ${name}?`, body: 'If trips use it, it is archived and stays in old records.', action: 'Remove' }) && await attempt(() => api.del(path))) done(); };
  const actions = (row, kind, path, name) => write && <div className="actions"><Button kind="quiet" onClick={() => setOpen({ kind, row })}>Edit</Button><Button kind="quiet" onClick={remove(`${path}/${row.id}`, name)}>Remove</Button></div>;
  const save = (path, row) => async (f) => { if (row?.id) await api.put(`${path}/${row.id}`, { ...f, is_active: true }); else await api.post(path, f); done(); };
  return (
    <div className="stack">
      <div className="toolbar" style={{ margin: 0 }}><SearchBox value={search} onChange={setSearch} placeholder="Party, mine or route" /></div>
      <Loaded load={parties}>{(rows) => <Panel flush title="Parties" note="Factories and anyone else who pays you freight" actions={write && <Button onClick={() => setOpen({ kind: 'party' })}>Add party</Button>}><Table rows={rows.filter((p) => matches(search, p.name, p.gstin, p.contact_name))} max={30} empty="No parties yet." columns={[{ key: 'n', label: 'Party', render: (p) => <><strong>{p.name}</strong><small>{[p.contact_name, p.phone].filter(Boolean).join(', ')}</small></> }, { key: 'g', label: 'GSTIN', render: (p) => p.gstin || '–' }, { key: 'c', label: 'Days to pay', num: true, render: (p) => p.credit_days ?? 'usual' }, { key: 's', label: 'Shortage allowed', num: true, render: (p) => (Number(p.shortage_allow_pct) ? `${number(p.shortage_allow_pct, 2)}%` : 'none') }, { key: 'x', label: '', action: true, render: (p) => actions(p, 'party', '/factories', p.name) }]} /></Panel>}</Loaded>
      <div className="cols cols-2">
        <Loaded load={mines}>{(rows) => <Panel flush title="Mines" actions={write && <Button onClick={() => setOpen({ kind: 'mine' })}>Add mine</Button>}><Table rows={rows.filter((m) => matches(search, m.name, m.location))} max={30} empty="No mines yet." columns={[{ key: 'n', label: 'Mine', render: (m) => <>{m.name}<small>{[m.location, m.closed_weekday !== null && m.closed_weekday !== undefined && `closed on ${weekdays[m.closed_weekday]}`].filter(Boolean).join(', ')}</small></> }, { key: 'x', label: '', action: true, render: (m) => actions(m, 'mine', '/mines', m.name) }]} /></Panel>}</Loaded>
        <Loaded load={routes}>{(rows) => <Panel flush title="Routes" note="Fills in distance and checks diesel" actions={can('fleet.write') && <Button onClick={() => setOpen({ kind: 'route' })}>Add route</Button>}><Table rows={rows.filter((r) => matches(search, r.mine_name, r.factory_name))} max={30} empty="No routes yet." columns={[{ key: 'n', label: 'Route', render: (r) => route(r.mine_name, r.factory_name) }, { key: 'd', label: 'km', num: true, render: (r) => number(r.distance_km) }, { key: 'l', label: 'Diesel, l', num: true, render: (r) => (r.expected_diesel_litres ? number(r.expected_diesel_litres) : '–') }, can('fleet.write') && { key: 'x', label: '', action: true, render: (r) => actions(r, 'route', '/routes', route(r.mine_name, r.factory_name)) }]} /></Panel>}</Loaded>
      </div>
      {open?.kind === 'party' && <FormDialog title={open.row ? 'Edit party' : 'Add party'} initial={open.row ? editable(open.row, ['name', 'contact_name', 'phone', 'email', 'address', 'gstin', 'state_code', 'credit_days', 'shortage_allow_pct']) : { shortage_allow_pct: 0 }} onClose={() => setOpen(null)} onSave={(f) => save('/factories', open.row)({ ...f, shortage_allow_pct: f.shortage_allow_pct === '' ? 0 : f.shortage_allow_pct })} fields={[{ name: 'name', label: 'Name', required: true, hint: 'As it should print on invoices' }, { name: 'gstin', label: 'GSTIN', upper: true, max: 15 }, { name: 'contact_name', label: 'Contact person' }, { name: 'phone', label: 'Phone', type: 'tel' }, { name: 'email', label: 'Email' }, { name: 'credit_days', label: 'Days to pay', type: 'number' }, { name: 'shortage_allow_pct', label: 'Allowed shortage, %', type: 'number', hint: 'Shortage up to this much is not counted as a loss' }, { name: 'state_code', label: 'GST state code', max: 2, hint: 'Only if there is no GSTIN' }, { name: 'address', label: 'Address', type: 'textarea', wide: true }]} />}
      {open?.kind === 'mine' && <FormDialog title={open.row ? 'Edit mine' : 'Add mine'} initial={open.row ? editable(open.row, ['name', 'location', 'closed_weekday']) : {}} onClose={() => setOpen(null)} onSave={save('/mines', open.row)} fields={[{ name: 'name', label: 'Name', required: true }, { name: 'location', label: 'Place' }, { name: 'closed_weekday', label: 'Closed every week on', type: 'select', blank: 'Open all days', options: weekdays.map((d, i) => [i, d]), hint: 'Left out when the app counts trucks needed each day' }]} />}
      {open?.kind === 'route' && <FormDialog title={open.row ? 'Edit route' : 'Add route'} initial={open.row ? editable(open.row, ['mine_id', 'factory_id', 'distance_km', 'expected_diesel_litres']) : {}} onClose={() => setOpen(null)} onSave={save('/routes', open.row)} fields={[{ name: 'mine_id', label: 'From mine', type: 'picker', required: true, options: nameOptions(mines.data) }, { name: 'factory_id', label: 'To party', type: 'picker', required: true, options: nameOptions(parties.data) }, { name: 'distance_km', label: 'Distance, km', type: 'number', required: true }, { name: 'expected_diesel_litres', label: 'Normal diesel, litres', type: 'number', hint: 'A trip using over 20% more is flagged' }]} />}
    </div>
  );
}

const tableNames = { trips: 'Trip', expenses: 'Trip costs', payments: 'Payment', invoices: 'Invoice', bank_transactions: 'Bank entry', bank_accounts: 'Bank account', bank_loans: 'Loan', bank_loan_installments: 'EMI', vehicles: 'Truck', drivers: 'Driver', driver_salary_payments: 'Salary', driver_advances: 'Driver cash', hire_payments: 'Truck hire payment', traffic_challans: 'Challan', maintenance_jobs: 'Workshop job', vehicle_compliance_items: 'Paper', delivery_orders: 'Delivery order', factories: 'Party', mines: 'Mine', routes: 'Route', suppliers: 'Pump or shop', expense_claims: 'Driver expense', supplier_entries: 'Pump or shop entry', users: 'Login', company_settings: 'Settings' };
function History() {
  const [table, setTable] = useState('');
  const [before, setBefore] = useState('');
  const load = useLoad(`/settings/audit?${new URLSearchParams({ ...(table && { table }), ...(before && { before }) })}`);
  const value = (v) => (v === null || v === undefined || v === '' ? 'blank' : typeof v === 'object' ? '…' : /^\d{4}-\d\d-\d\dT/.test(v) ? dateTime(v) : String(v).slice(0, 60));
  return <><div className="toolbar"><select aria-label="Kind" value={table} onChange={(e) => { setTable(e.target.value); setBefore(''); }}><option value="">Everything</option>{Object.entries(tableNames).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>{before && <Button onClick={() => setBefore('')}>Newest</Button>}</div>
    <Loaded load={load}>{(rows) => <Panel flush><Table rows={rows} empty="No changes recorded yet." columns={[{ key: 'd', label: 'When', render: (h) => <>{dateTime(h.created_at)}<small>{h.user_name || 'System'}</small></> }, { key: 't', label: 'What', render: (h) => <>{tableNames[h.table_name] || words(h.table_name)} <Tag tone={{ insert: 'green', delete: 'red' }[h.action]}>{{ insert: 'added', update: 'changed', delete: 'deleted' }[h.action]}</Tag></> }, { key: 'c', label: 'Details', main: true, render: (h) => Object.entries(h.changes).filter(([k]) => !/_id$/.test(k)).slice(0, 8).map(([k, [a, b]]) => (h.action === 'update' ? `${words(k)}: ${value(a)} to ${value(b)}` : `${words(k)} ${value(h.action === 'insert' ? b : a)}`)).join('. ') }]} />{rows.length === 100 && <div className="more"><Button onClick={() => setBefore(rows.at(-1).id)}>Older</Button></div>}</Panel>}</Loaded></>;
}
function OutsideCopy({ outside: o, reload }) {
  const { attempt } = useFeedback();
  const [testing, setTesting] = useState(false);
  const [key, setKey] = useState(null);
  const [how, setHow] = useState(false);
  const test = async () => { setTesting(true); await attempt(() => api.post('/settings/backups/test'), 'The outside copy was restored and checked'); setTesting(false); reload(); };
  const show = async () => { const r = await attempt(() => api.post('/settings/backups/key'), null); if (r) setKey(r.key); };
  const result = o.test?.full ? `Restored in full: ${number(o.test.trips)} trips, ${number(o.test.invoices)} invoices, payments of ${money(o.test.payments)}` : o.test?.note;
  return (
    <Panel title="Copy outside the building" note="Fire, theft or a virus can take this computer and its backups together. A locked copy elsewhere survives." actions={o.on ? <><Button onClick={show}>Show the key</Button><Button kind="primary" busy={testing} disabled={!o.last_copy} onClick={test}>Test it now</Button></> : <Button onClick={() => setHow(!how)} aria-expanded={how}>{how ? 'Hide the steps' : 'How to set it up'}</Button>}>
      <div className="stack">
        {!o.on && <Notice tone="amber">Not set up. Every backup is on this one computer.</Notice>}
        {o.on && o.error && <Notice>The last try{o.failed_at ? `, ${dateTime(o.failed_at)},` : ''} failed. {o.error}</Notice>}
        {o.on && o.test_error && <Notice>The restore test{o.test_failed_at ? ` of ${dateTime(o.test_failed_at)}` : ''} failed. {o.test_error}</Notice>}
        {o.on && <>
          <Facts items={[['Last copy', o.last_copy ? dateTime(o.last_copy) : 'None yet', o.last_copy ? undefined : 'red'], ['Size', o.size ? `${number(o.size / 1048576, 1)} MB` : '–'], ['Kept in', (o.places || [o.folder, o.bucket]).filter(Boolean).join(' and ')], ['Last good test', o.last_test ? dateTime(o.last_test) : 'Never']]} />
          {result && <p className="text-green">{result}</p>}
          <p className="quiet">{o.last_copy ? 'A copy goes out after every backup, and a test runs by itself once a month. A copy opens only with the key, so write the key on paper.' : 'Press “Back up now” below. The first copy goes out with it.'}</p>
        </>}
        {!o.on && how && <>
          <p>It needs a storage account in the owner’s own name, not in the name of whoever sets it up. Cloudflare R2, Backblaze B2, Amazon S3 and Wasabi all work. A pen drive or a shared folder on another computer works too, if it stays somewhere else.</p>
          <p>Add these lines to <code>backend/.env</code> on the server and restart the app. Use the first line for a folder or disk, the others for a storage account, or both.</p>
          <pre className="env-lines">{'BACKUP_COPY_DIR=\n\nBACKUP_S3_ENDPOINT=\nBACKUP_S3_BUCKET=\nBACKUP_S3_KEY=\nBACKUP_S3_SECRET=\nBACKUP_S3_REGION='}</pre>
          <p className="quiet">Then come back here, press “Back up now”, write the key on paper, and press “Test it now”.</p>
        </>}
      </div>
      {key && <Dialog title="The key to your outside copies" onClose={() => setKey(null)} foot={<Button kind="primary" onClick={() => setKey(null)}>I have written it down</Button>}><p className="key-text">{key}</p><p>Write it on paper and keep it in two places, such as your home and a bank locker. Not on this computer and not in a phone photo.</p><p><strong>Without this key nobody can open the copies.</strong></p></Dialog>}
    </Panel>
  );
}
function Backups() {
  const load = useLoad('/settings/backups');
  const { attempt } = useFeedback();
  const [busy, setBusy] = useState(false);
  return <Loaded load={load}>{(b) => <div className="stack">{b.outside && <OutsideCopy outside={b.outside} reload={load.reload} />}<Panel title="Backups on this computer" note={b.automatic ? `One is made every day while the server is on. The newest ${b.keep} are kept.` : 'Automatic backups are switched off in backend/.env.'} flush actions={<Button kind="primary" busy={busy} onClick={async () => { setBusy(true); await attempt(() => api.post('/settings/backups'), (r) => (r.outside?.on && !r.outside.error ? 'Backup made and copied outside' : 'Backup made')); setBusy(false); load.reload(); }}>Back up now</Button>}><div className="panel-body stack"><Notice>{b.last_error}</Notice>{b.outside?.on ? <p className="quiet">Kept in {b.folder}</p> : <Notice tone="amber">These files sit on the same computer as the app, in {b.folder}. If that disk fails, both are lost. Until the outside copy is set up, copy the folder to a pen drive every week.</Notice>}</div><Table rows={b.files} rowKey={(x) => x.name} empty="No backups yet." columns={[{ key: 'n', label: 'File', render: (x) => x.name }, { key: 'd', label: 'Made', render: (x) => dateTime(x.created_at) }, { key: 's', label: 'Size', num: true, render: (x) => `${number(x.size / 1048576, 1)} MB` }]} /></Panel></div>}</Loaded>;
}
function PhoneApp() {
  if (import.meta.env.VITE_DEMO) return <Panel title="Android app"><p>In the installed app, this page helps you put the Android app on your drivers’ phones.</p></Panel>;
  const here = window.location.origin;
  const host = window.location.hostname;
  const thisPc = ['localhost', '127.0.0.1', '::1'].includes(host);
  const office = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  return (
    <Panel title="Android app" note="Same screens and logins, with notifications, and drivers can work without signal.">
      <div className="stack">
        {thisPc ? <Notice tone="amber">Phones cannot use this address. Open this page with the “Phones and PCs” address that the start script prints, then come back here.</Notice>
          : <>{office && <Notice tone="amber">{here} works only on the office Wi-Fi. Drivers on the road need an internet address for the server. The README explains how, under “Use it from outside the office”.</Notice>}
            <p>1. Open this page on the phone: <strong>{here}/app.html</strong></p><p>2. Install the app from there, then press <strong>Connect the app</strong>.</p><p>3. Sign in with the same login as here. Drivers sign in with their phone number.</p>
            <div className="actions" style={{ justifyContent: 'flex-start' }}><a className="btn btn-primary" target="_blank" rel="noreferrer" href={`https://wa.me/?text=${encodeURIComponent(`Coal TMS app / ऐप\n${here}/app.html`)}`}>Send the page on WhatsApp</a><a className="btn btn-plain" href="/app.html">Open the page</a></div></>}
      </div>
    </Panel>
  );
}
export default function Settings({ parts }) {
  const can = useCan();
  const { accept } = useSession();
  const { toast } = useFeedback();
  const [changing, setChanging] = useState(false);
  const tab = parts[0] || (can('money.view') ? 'company' : 'places');
  if (changing) return <ChangePassword onCancel={() => setChanging(false)} onDone={(r) => { accept(r); setChanging(false); toast('Password changed. Other devices are signed out.'); }} />;
  return (
    <Page title="Settings" actions={<Button onClick={() => setChanging(true)}>Change my password</Button>}>
      <Tabs value={tab} onChange={(t) => go(`/settings/${t}`)} items={[can('money.view') && ['company', 'Company'], ['places', 'Parties, mines, routes'], ['security', 'Sign in and devices'], can('users.manage') && ['logins', 'Logins'], can('audit.view') && ['history', 'History'], can('settings.write') && ['backups', 'Backups'], ['phone', 'Phone app']]} />
      {tab === 'company' && <Company />}{tab === 'places' && <Places />}{tab === 'logins' && can('users.manage') && <Logins />}{tab === 'security' && <Security saveSettings={saveSettings} canManage={can('users.manage') && can('settings.write')} />}{tab === 'history' && <History />}{tab === 'backups' && <Backups />}{tab === 'phone' && <PhoneApp />}
    </Page>
  );
}
