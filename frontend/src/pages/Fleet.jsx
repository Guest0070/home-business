import { useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { copyText } from '../lib/phone.js';
import { addDays, date, fullDate, money, moneyShort, number, papers, route, stages, today, tons, words } from '../lib/format.js';
import { go, useCan, useLoad, useRoute } from '../lib/hooks.js';
import { bankOptions, driverOptions, truckOptions, useMasters } from '../lib/masters.js';
import { Button, Dialog, editable, Facts, Files, FormDialog, ImportDialog, Loaded, matches, MoreMenu, Notice, Page, Panel, Plate, SearchBox, Table, Tabs, Tag, useFeedback } from '../ui.jsx';

// ================================================================ trucks
function TruckForm({ truck, onClose, onSaved }) {
  const { toast } = useFeedback();
  return (
    <FormDialog title={truck ? 'Edit truck' : 'Add truck'} onClose={onClose} initial={{ ownership: 'own', is_active: true, ...(truck && { ...editable(truck, ['vehicle_no', 'ownership', 'owner_name', 'owner_phone', 'chassis_last5', 'capacity_tons', 'gps_provider', 'gps_vehicle_ref', 'notes']), is_active: truck.is_active }) }}
      fields={(f) => [
        { name: 'vehicle_no', label: 'Truck number', required: true, upper: true, placeholder: 'CG04AB1234' }, { name: 'ownership', label: 'Whose truck', type: 'select', options: [['own', 'Our own'], ['market', 'Hired from the market']] },
        f.ownership === 'market' && { name: 'owner_name', label: 'Owner', required: true, hint: 'Hire is added up under this name' }, f.ownership === 'market' && { name: 'owner_phone', label: 'Owner’s phone', type: 'tel' },
        { name: 'capacity_tons', label: 'Carries, tons', type: 'number' }, { name: 'chassis_last5', label: 'Last 5 of chassis number', max: 5, upper: true, hint: 'Asked for on challan and road tax sites' },
        { name: 'gps_provider', label: 'GPS company' }, { name: 'gps_vehicle_ref', label: 'GPS device or ID' }, { name: 'notes', label: 'Notes', type: 'textarea', wide: true }, truck && { name: 'is_active', label: 'In use', type: 'check', hint: 'Untick to archive a truck you sold. Its history stays.' }
      ]}
      onSave={async (f) => { const saved = truck ? await api.put(`/vehicles/${truck.id}`, f) : await api.post('/vehicles', f); toast(`${saved.vehicle_no} saved`); onSaved(saved); }} />
  );
}
function TruckDetail({ id }) {
  const load = useLoad(`/vehicles/${id}`);
  const can = useCan();
  const { attempt, confirm } = useFeedback();
  const [open, setOpen] = useState(null);
  const v = load.data;
  const done = () => { setOpen(null); load.reload(); };
  const status = async (s, text) => { if (await attempt(() => api.patch(`/vehicles/${id}/status`, { status: s }), text)) load.reload(); };
  return (
    <Page back={['trucks', '#/trucks']} title={v ? <><Plate no={v.vehicle_no} market={v.ownership === 'market'} /><Tag value={v.is_active ? v.status : 'inactive'}>{v.is_active ? undefined : 'Archived'}</Tag></> : 'Truck'} note={v && (v.ownership === 'market' ? `Hired from ${v.owner_name || 'owner not set'}${v.owner_phone ? `, ${v.owner_phone}` : ''}` : undefined)} actions={v && can('fleet.write') && <>
      <Button onClick={() => setOpen({ job: true })}>Send to workshop</Button><Button onClick={() => setOpen({ edit: true })}>Edit</Button></>}>
      <Loaded load={load}>{() => (
        <div className="stack">
          {v.dispatch_compliance_status !== 'clear' && <Notice tone={v.dispatch_compliance_status === 'blocked' ? 'red' : 'amber'}>{v.dispatch_compliance_reason}. {v.dispatch_compliance_status === 'blocked' && 'It cannot start a trip until the new paper is added.'}</Notice>}
          <Panel><Facts items={[['Now', v.current_trip_id ? <a key="a" href={`#/trips/${v.current_trip_id}`}>{stages[v.current_trip_status]}, {route(v.current_from, v.current_to)}</a> : v.status === 'repair' ? 'In workshop' : v.idle_days > 0 ? `Free for ${v.idle_days} days` : 'Free'], ['Carries', tons(v.capacity_tons)], ['Chassis ends in', v.chassis_last5],
            ['GPS', v.gps_provider || v.gps_vehicle_ref ? <a key="g" target="_blank" rel="noreferrer" href="https://wheelseye.com/portal/">{[v.gps_provider, v.gps_vehicle_ref].filter(Boolean).join(', ')}</a> : '–'], ['Unpaid challans', v.pending_challans ? `${v.pending_challans}, ${money(v.pending_challan_amount)}` : 'None', v.pending_challans ? 'red' : ''],
            v.last90 && ['Last 90 days, after repairs and challans', money(v.last90.trip_profit - v.last90.workshop - v.last90.challans)], v.last90 && ['Trips in 90 days', v.last90.trips]]} />{v.notes && <p style={{ marginTop: 12 }}>{v.notes}</p>}
            {can('fleet.write') && !v.current_trip_id && v.is_active && v.status !== 'repair' && <div className="actions" style={{ marginTop: 14 }}>{v.status === 'standby' ? <Button onClick={() => status('available', 'Truck is free')}>Take off standby</Button> : <Button onClick={() => status('standby', 'Truck is on standby')}>Keep on standby</Button>}<Button kind="quiet" onClick={async () => { if (await confirm({ title: `Remove ${v.vehicle_no}?`, body: 'If it has any history it is archived, not deleted.', action: 'Remove truck' }) && await attempt(() => api.del(`/vehicles/${id}`))) go('/trucks'); }}>Remove truck</Button></div>}</Panel>
          <div className="cols cols-2">
            <Panel title="Papers" actions={can('fleet.write') && <Button onClick={() => setOpen({ paper: {} })}>Add paper</Button>} flush><Table rows={v.papers.filter((p) => p.status !== 'completed')} empty="No papers added. Add the insurance, fitness, permit and PUC dates to get reminders." onRow={can('fleet.write') ? (p) => setOpen({ paper: p }) : undefined} columns={[{ key: 'a', label: 'Paper', render: (p) => <>{papers[p.document_type]}<small>{p.reference_no}</small></> }, { key: 'b', label: 'Expires', render: (p) => fullDate(p.due_date) }, { key: 'c', label: 'State', render: (p) => <Tag value={p.reminder_state} tone={p.reminder_state === 'overdue' ? 'red' : undefined}>{p.reminder_state === 'overdue' ? 'Expired' : undefined}</Tag> }]} /></Panel>
            <Panel title="Workshop" flush><Table rows={v.jobs} empty="No workshop jobs yet." onRow={can('fleet.write') ? (j) => setOpen({ job: j }) : undefined} columns={[{ key: 'a', label: 'Job', render: (j) => <>{j.description}<small>{j.vendor}</small></> }, { key: 'b', label: 'Date', render: (j) => <>{date(j.opened_on)}{!j.closed_on && <small className="text-red">still open</small>}</> }, { key: 'c', label: 'Cost', num: true, render: (j) => money(j.total_cost) }]} /></Panel>
            <Panel title="Recent trips" flush actions={<a href={`#/trips?search=${v.vehicle_no}`}>All trips</a>}><Table rows={v.trips} empty="No trips yet." onRow={(t) => go(`/trips/${t.id}`)} columns={[{ key: 'a', label: 'Date', render: (t) => <>{date(t.trip_date)}<small>{t.lr_number}</small></> }, { key: 'b', label: 'Route', render: (t) => <>{route(t.mine_name, t.factory_name)}<small>{t.driver_name}</small></> }, { key: 'c', label: 'Stage', render: (t) => <Tag value={t.status} /> }]} /></Panel>
            <Panel title="Challans" flush><Table rows={v.challans} empty="No challans." columns={[{ key: 'a', label: 'Challan', render: (c) => <>{c.challan_no}<small>{c.offence}</small></> }, { key: 'b', label: 'Date', render: (c) => date(c.offence_date) }, { key: 'c', label: 'Amount', num: true, render: (c) => money(c.amount) }, { key: 'd', label: 'State', render: (c) => <Tag value={c.status} /> }]} /></Panel>
          </div>
          <Panel><Files type="vehicle" id={id} canAdd={can('fleet.write')} label="RC and other papers" /></Panel>
        </div>
      )}</Loaded>
      {open?.edit && <TruckForm truck={v} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.paper && <PaperForm paper={{ vehicle_id: id, vehicle_no: v.vehicle_no, ...open.paper }} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.job && <JobForm job={open.job === true ? { vehicle_id: id } : { ...open.job, vehicle_no: v.vehicle_no }} onClose={() => setOpen(null)} onSaved={done} />}
    </Page>
  );
}
const dayNumber = (text) => Date.UTC(...text.split('-').map((n, i) => Number(n) - (i === 1 ? 1 : 0))) / 86400000;
/** One row per truck, one column per day. White gaps are days the truck earned nothing. */
function Timeline() {
  const [days, setDays] = useState(21);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('idle');
  const load = useLoad(`/vehicles/timeline?days=${days}`);
  return (
    <><div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Truck number" /><select aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={14}>Last 14 days</option><option value={21}>Last 21 days</option><option value={31}>Last 31 days</option></select><select aria-label="Order" value={sort} onChange={(e) => setSort(e.target.value)}><option value="idle">Most idle first</option><option value="no">By truck number</option></select>
      <span className="time-legend legend" style={{ margin: 0 }}><span><i />Trip</span><span><i className="shop" />Workshop</span><span><i className="gap" />Idle</span></span></div>
      <Loaded load={load}>{(d) => {
        const first = dayNumber(d.from);
        const span = (x) => { const a = Math.max(0, dayNumber(x.start_date) - first); const b = Math.min(d.days - 1, dayNumber(x.end_date) - first); return [a, b]; };
        const rows = d.vehicles.filter((v) => matches(search, v.vehicle_no)).map((v) => {
          const trips = d.trips.filter((t) => t.vehicle_id === v.id); const jobs = d.jobs.filter((j) => j.vehicle_id === v.id);
          const used = new Set([...trips, ...jobs].flatMap((x) => { const [a, b] = span(x); return Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i); }));
          return { v, trips, jobs, idle: d.days - used.size };
        }).sort((a, b) => (sort === 'idle' ? b.idle - a.idle : 0) || a.v.vehicle_no.localeCompare(b.v.vehicle_no));
        const total = rows.reduce((s, r) => s + r.idle, 0);
        return <Panel flush title={rows.length ? `${Math.round(100 - total / (rows.length * d.days) * 100)}% of truck days in use` : undefined} note={rows.length ? `${total} idle days across ${rows.length} trucks` : undefined}><div className="time"><div className="time-in" style={{ '--days': d.days }}>
          <div className="time-row time-head"><span /><div className="time-days">{Array.from({ length: d.days }, (_, i) => { const day = addDays(d.from, i); return <span key={day} className={day === d.to ? 'now' : ''}>{Number(day.slice(8))}<br />{i === 0 || day.endsWith('-01') ? new Date(`${day}T00:00:00`).toLocaleDateString('en-IN', { month: 'short' }) : ''}</span>; })}</div></div>
          {rows.map(({ v, trips, jobs, idle }) => <div key={v.id} className="time-row"><div title={`${idle} idle days`}><Plate small no={v.vehicle_no} id={v.id} market={v.ownership === 'market'} /></div><div className="time-days">
            {jobs.map((j) => { const [a, b] = span(j); return <a key={j.id} className="shop" href={`#/trucks/${v.id}`} style={{ gridColumn: `${a + 1} / ${b + 2}` }} title={`Workshop: ${j.description}`}>Workshop</a>; })}
            {trips.map((t) => { const [a, b] = span(t); return <a key={t.id} className={['loading', 'in_transit'].includes(t.status) ? 'moving' : ''} href={`#/trips/${t.id}`} style={{ gridColumn: `${a + 1} / ${b + 2}` }} title={`${t.lr_number}: ${route(t.mine_name, t.factory_name)}, ${t.driver_name}, ${stages[t.status].toLowerCase()}`}>{b > a ? t.factory_name : ''}</a>; })}
          </div></div>)}</div></div></Panel>;
      }}</Loaded></>
  );
}
function TruckList() {
  const [all, setAll] = useState(false);
  const load = useLoad(`/vehicles${all ? '?all=true' : ''}`);
  const can = useCan();
  const { attempt } = useFeedback();
  const [tab, setTab] = useState('all');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState('');
  const groups = { all: () => true, free: (v) => ['available', 'standby'].includes(v.status), on_trip: (v) => v.status === 'on_trip', repair: (v) => v.status === 'repair', market: (v) => v.ownership === 'market' };
  const count = (k) => load.data?.filter(groups[k]).length;
  return (
    <Page title="Trucks" actions={<><MoreMenu label="Excel">{can('fleet.write') && <Button onClick={() => setOpen('import')}>Load trucks from Excel</Button>}<Button onClick={() => attempt(() => api.download('/vehicles/export', 'trucks.xlsx'))}>Save all as Excel</Button></MoreMenu>{can('fleet.write') && <Button kind="primary" onClick={() => setOpen('new')}>Add truck</Button>}</>}>
      <Tabs value={tab} onChange={setTab} items={[['all', 'All', count('all')], ['free', 'Free', count('free')], ['on_trip', 'On a trip', count('on_trip')], ['repair', 'Workshop', count('repair')], ['market', 'Hired', count('market')], ['time', 'Day by day']]} />
      {tab === 'time' ? <Timeline /> : <>
      <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Truck number, owner or driver" /><label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Show archived</label></div>
      <Loaded load={load}>{(rows) => <Panel flush><Table rows={rows.filter((v) => groups[tab](v) && matches(search, v.vehicle_no, v.owner_name, v.current_driver))} onRow={(v) => go(`/trucks/${v.id}`)} empty="No trucks here." tone={(v) => ({ blocked: 'red', warning: 'amber' }[v.dispatch_compliance_status])} columns={[
        { key: 'v', label: 'Truck', main: true, render: (v) => <Plate no={v.vehicle_no} market={v.ownership === 'market'} /> }, { key: 's', label: 'State', render: (v) => <Tag value={v.is_active ? v.status : 'inactive'}>{v.is_active ? undefined : 'Archived'}</Tag> },
        { key: 'n', label: 'Doing', render: (v) => (v.current_trip_id ? <>{route(v.current_from, v.current_to)}<small>{v.current_driver}</small></> : v.idle_days === null ? 'No trips yet' : v.idle_days <= 0 ? 'Back today' : `Idle ${v.idle_days} days`) },
        { key: 'd', label: 'PUC and permit', render: (v) => (v.dispatch_compliance_status === 'clear' ? (v.next_dispatch_doc_due ? `Until ${date(v.next_dispatch_doc_due)}` : 'Not added') : <span className={v.dispatch_compliance_status === 'blocked' ? 'text-red' : 'text-amber'}>{date(v.next_dispatch_doc_due)}</span>) },
        { key: 'c', label: 'Challans', num: true, render: (v) => (v.pending_challans ? money(v.pending_challan_amount) : '–') }, { key: 'o', label: 'Owner', render: (v) => (v.ownership === 'market' ? v.owner_name || '–' : 'Our own') }
      ]} /></Panel>}</Loaded></>}
      {open === 'new' && <TruckForm onClose={() => setOpen('')} onSaved={() => { setOpen(''); load.reload(); }} />}
      {open === 'import' && <ImportDialog title="Load trucks from Excel" note="A truck number you already have is updated, any other is added." base="/vehicles/import" template={['/vehicles/template', 'truck-template.xlsx']} onClose={() => setOpen('')} onDone={() => { setOpen(''); load.reload(); }} />}
    </Page>
  );
}
export function Trucks({ parts }) { return parts[0] ? <TruckDetail key={parts[0]} id={parts[0]} /> : <TruckList />; }

// ================================================================ papers
export function PaperForm({ paper, onClose, onSaved }) {
  const { toast, attempt, confirm } = useFeedback();
  const lists = useMasters('vehicles');
  const renewing = paper.id && paper.renew;
  const editing = paper.id && !paper.renew;
  return (
    <FormDialog title={renewing ? `Renew ${papers[paper.document_type]}` : editing ? `Edit ${papers[paper.document_type]}` : 'Add paper'} note={paper.vehicle_no} onClose={onClose}
      initial={{ document_type: 'insurance', reminder_days: 15, status: 'active', ...editable(paper, ['vehicle_id']), ...(paper.document_type && { document_type: paper.document_type }), ...(paper.id && editable(paper, ['provider_name', 'reminder_days'])), ...(editing && editable(paper, ['reference_no', 'issue_date', 'due_date', 'notes'])), ...(renewing && { issue_date: today() }) }}
      fields={[!paper.vehicle_id && { name: 'vehicle_id', label: 'Truck', type: 'picker', required: true, options: truckOptions(lists?.vehicles).map(({ id, label }) => ({ id, label })) }, !paper.document_type && { name: 'document_type', label: 'Paper', type: 'select', options: Object.entries(papers) },
        { name: 'due_date', label: 'Expires on', type: 'date', required: true }, { name: 'issue_date', label: 'Issued on', type: 'date' }, { name: 'reference_no', label: 'Policy or certificate number' }, { name: 'provider_name', label: 'Issued by' }, { name: 'reminder_days', label: 'Remind me, days before', type: 'number', optional: false }, { name: 'notes', label: 'Notes', type: 'textarea', wide: true }]}
      onSave={async (f) => { if (editing) await api.put(`/compliance/${paper.id}`, f); else await api.post('/compliance', f); toast(renewing ? 'Renewed. The old paper is closed.' : 'Paper saved'); onSaved(); }}>
      {editing && <div className="wide stack"><Files type="compliance" id={paper.id} canAdd label="Scan or photo" /><div><Button kind="quiet" onClick={async () => { if (await confirm({ title: 'Delete this paper?', body: 'To record a renewal, use Renew instead. That keeps the old one on file.', action: 'Delete paper' }) && await attempt(() => api.del(`/compliance/${paper.id}`))) onSaved(); }}>Delete this paper</Button></div></div>}
    </FormDialog>
  );
}
export function Papers() {
  const { params } = useRoute();
  const load = useLoad('/compliance/matrix');
  const can = useCan();
  const { attempt } = useFeedback();
  const [search, setSearch] = useState(params.get('truck') || '');
  const [only, setOnly] = useState(false);
  const [open, setOpen] = useState(null);
  const [month, setMonth] = useState(today().slice(0, 7));
  const grid = useMemo(() => new Map((load.data?.papers || []).map((p) => [`${p.vehicle_id}${p.document_type}`, p])), [load.data]);
  const write = can('fleet.write');
  const cell = (v, type) => {
    const p = grid.get(`${v.id}${type}`);
    const text = p ? fullDate(p.due_date) : 'Not added';
    return <td key={type}><button type="button" className={p?.reminder_state || 'none'} disabled={!write} title={p ? `${p.days_left < 0 ? `Expired ${-p.days_left} days ago` : `${p.days_left} days left`}` : undefined} onClick={() => setOpen({ vehicle_id: v.id, vehicle_no: v.vehicle_no, document_type: type, ...p, choose: Boolean(p) })}>{text}</button></td>;
  };
  return (
    <Page title="Papers" note="Red has expired, amber expires soon. A truck cannot start a trip when its PUC or national permit has under 2 days left." actions={<><input type="month" aria-label="Month to print" value={month} onChange={(e) => setMonth(e.target.value)} style={{ width: 'auto' }} /><Button onClick={() => attempt(() => api.download(`/compliance/expiry-pdf?month=${month}`, `papers-expiring-${month}.pdf`))}>Expiry list, PDF</Button>{write && <Button kind="primary" onClick={() => setOpen({})}>Add paper</Button>}</>}>
      <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Truck number" /><label className="check"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />Only trucks that need something</label></div>
      <Loaded load={load}>{(data) => {
        const rows = data.vehicles.filter((v) => matches(search, v.vehicle_no) && (!only || data.documentTypes.some((t) => ['overdue', 'due_soon'].includes(grid.get(`${v.id}${t}`)?.reminder_state))));
        return <Panel flush><div className="table-wrap"><table className="matrix"><thead><tr><th>Truck</th>{data.documentTypes.map((t) => <th key={t}>{papers[t]}</th>)}</tr></thead><tbody>{rows.map((v) => <tr key={v.id}><td><Plate small no={v.vehicle_no} id={v.id} market={v.ownership === 'market'} /></td>{data.documentTypes.map((t) => cell(v, t))}</tr>)}</tbody></table>{!rows.length && <p className="empty">No trucks match.</p>}</div></Panel>;
      }}</Loaded>
      {open?.choose && <Dialog title={papers[open.document_type]} note={open.vehicle_no} onClose={() => setOpen(null)} foot={<><Button onClick={() => setOpen({ ...open, choose: false })}>Correct it</Button><Button kind="primary" onClick={() => setOpen({ ...open, choose: false, renew: true })}>Renew</Button></>}><Facts items={[['Expires', fullDate(open.due_date)], ['Days left', open.days_left, open.days_left < 0 ? 'red' : ''], ['Number', open.reference_no]]} /></Dialog>}
      {open && !open.choose && <PaperLoader paper={open} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); load.reload(); }} />}
    </Page>
  );
}
/** The grid holds a few columns only. Fetch the whole paper before editing, so nothing is blanked. */
function PaperLoader({ paper, ...rest }) {
  const full = useLoad(paper.id ? `/compliance?vehicleId=${paper.vehicle_id}&all=true` : null);
  if (paper.id && !full.data) return null;
  return <PaperForm paper={{ ...paper, ...full.data?.find((p) => p.id === paper.id) }} {...rest} />;
}

// ================================================================ challans
// Excel puts tabs between columns. Without them commas separate, so the ones inside an amount like 12,500 come out first.
const cellsOf = (line) => (line.includes('\t') ? line.split('\t') : line.replace(/(^|[\s,;₹.])(\d{1,3}(?:,\d{2,3})*,\d{3})(?!\d)/g, (_all, before, n) => before + n.replaceAll(',', '')).split(/\s*[,;]\s*|\s{2,}/));
const amountIn = (cell) => { const n = cell.replace(/₹|rs\.?|[,\s]|\/-?$/gi, ''); return /^\d{2,7}(\.\d+)?$/.test(n) ? n : ''; };
const readPaste = (text) => text.split('\n').map((line) => cellsOf(line).map((c) => c.trim())).filter((c) => c.length >= 3 && c.some((x) => /\d/.test(x))).map((cells) => {
  const row = { challan_no: '', vehicle_no: '', offence_date: '', amount: '', offence: '' };
  for (const c of cells) {
    const d = c.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    if (!row.vehicle_no && /^[A-Z]{2}[\s-]?\d{1,2}[\s-]?[A-Z]{0,3}[\s-]?\d{3,4}$/i.test(c)) row.vehicle_no = c.toUpperCase();
    else if (!row.offence_date && (d || /^\d{4}-\d{2}-\d{2}/.test(c))) row.offence_date = d ? `${d[3].length === 2 ? '20' : ''}${d[3]}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}` : c.slice(0, 10);
    else if (!row.amount && amountIn(c)) row.amount = amountIn(c);
    else if (!row.challan_no && /\d/.test(c) && /^[\w/-]{5,}$/.test(c)) row.challan_no = c;
    else if (!row.offence) row.offence = c;
  }
  return row;
});

function PasteChallans({ onClose, onSaved }) {
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  const [problem, setProblem] = useState('');
  const rows = useMemo(() => readPaste(text), [text]);
  const save = async () => { try { setProblem(''); setResult(await api.post('/challans/bulk', { rows })); } catch (e) { setProblem(e.message); } };
  if (result) return <Dialog title={`${result.added} challans added`} onClose={onSaved} foot={<Button kind="primary" onClick={onSaved}>Done</Button>}>{result.skipped.length > 0 ? <Table rows={result.skipped} rowKey={(r) => r.row} columns={[{ key: 'row', label: 'Row' }, { key: 'challan_no', label: 'Challan' }, { key: 'reason', label: 'Left out because' }]} /> : <p>All rows were saved.</p>}</Dialog>;
  return (
    <Dialog title="Paste many challans" wide onClose={onClose} note="Copy the rows from Excel or the challan site. The columns can be in any order: challan number, truck, date, amount, offence." foot={<><Notice>{problem}</Notice><Button onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!rows.length} onClick={save}>Add {rows.length || ''} challans</Button></>}>
      <textarea rows={6} autoFocus aria-label="Pasted rows" value={text} onChange={(e) => setText(e.target.value)} placeholder={'CG1234567890\tCG04AB1234\t12/12/2026\t2000\tOverloading'} />
      {rows.length > 0 && <Table rows={rows} rowKey={(_r, i) => i} max={50} columns={[{ key: 'challan_no', label: 'Challan', render: (r) => r.challan_no || <span className="text-red">missing</span> }, { key: 'v', label: 'Truck', render: (r) => (r.vehicle_no ? <Plate small no={r.vehicle_no.replace(/[\s-]/g, '')} /> : <span className="text-red">missing</span>) }, { key: 'd', label: 'Date', render: (r) => (r.offence_date ? fullDate(r.offence_date) : <span className="text-red">missing</span>) }, { key: 'a', label: 'Amount', num: true, render: (r) => money(r.amount) }, { key: 'offence', label: 'Offence' }]} />}
    </Dialog>
  );
}
function PayChallans({ chosen, onClose, onSaved }) {
  const can = useCan();
  const banks = useMasters(can('bank.write') ? 'banks' : '');
  const { toast } = useFeedback();
  const [amounts, setAmounts] = useState(() => Object.fromEntries(chosen.map((c) => [c.id, c.amount])));
  const total = chosen.reduce((s, c) => s + Number(amounts[c.id] || 0), 0);
  return (
    <FormDialog title={`Record payment for ${chosen.length} challan${chosen.length === 1 ? '' : 's'}`} note={`${money(total)} in total. Pay on the government site first, then record it here.`} saveLabel={`Record ${money(total)}`} onClose={onClose} initial={{ paid_on: today() }}
      fields={[{ name: 'paid_on', label: 'Paid on', type: 'date', required: true }, { name: 'payment_ref', label: 'Receipt or transaction number' }, can('bank.write') && { name: 'bank_account_id', label: 'Paid from', type: 'select', blank: 'Cash, or not from a bank account', options: bankOptions(banks?.banks) }]}
      onSave={async (f) => { const r = await api.post('/challans/pay', { ...f, items: chosen.map((c) => ({ id: c.id, paid_amount: amounts[c.id] || 0 })) }); toast(`${r.paid} challans marked paid, ${money(r.total)}`); onSaved(); }}>
      <div className="wide"><Table rows={chosen} columns={[{ key: 'v', label: 'Truck', main: true, render: (c) => <Plate small no={c.vehicle_no} /> }, { key: 'n', label: 'Challan', render: (c) => c.challan_no }, { key: 'a', label: 'Paid', num: true, render: (c) => <input type="number" min="0" aria-label={`Amount paid for ${c.challan_no}`} style={{ width: 110 }} value={amounts[c.id]} onChange={(e) => setAmounts({ ...amounts, [c.id]: e.target.value })} /> }]} /></div>
    </FormDialog>
  );
}
function ChallanForm({ challan, onClose, onSaved }) {
  const lists = useMasters('vehicles', 'drivers');
  if (!lists) return null;
  return <FormDialog title={challan ? 'Edit challan' : 'Add challan'} onClose={onClose} initial={challan ? { ...editable(challan, ['challan_no', 'vehicle_id', 'driver_id', 'offence_date', 'offence', 'location', 'amount', 'notes']), recover_from_driver: challan.recover_from_driver } : { offence_date: today() }}
    fields={[{ name: 'challan_no', label: 'Challan number', required: true, upper: true }, { name: 'vehicle_id', label: 'Truck', type: 'picker', required: true, options: truckOptions(lists.vehicles) }, { name: 'offence_date', label: 'Date', type: 'date', required: true }, { name: 'amount', label: 'Amount', type: 'money', required: true }, { name: 'offence', label: 'Offence' }, { name: 'location', label: 'Place' },
      { name: 'driver_id', label: 'Driver', type: 'picker', options: driverOptions(lists.drivers), hint: challan ? undefined : 'Leave blank to fill it from that day’s trip' }, { name: 'recover_from_driver', label: 'The driver has to pay this back', type: 'check', hint: 'Once paid, it is added to his cash account' }, { name: 'notes', label: 'Notes', type: 'textarea', wide: true }]}
    onSave={async (f) => { if (challan) await api.put(`/challans/${challan.id}`, f); else await api.post('/challans', f); onSaved(); }}>{challan && <div className="wide"><Files type="challan" id={challan.id} canAdd label="Challan photo or receipt" /></div>}</FormDialog>;
}
export function Challans() {
  const load = useLoad('/challans');
  const can = useCan();
  const { attempt, confirm, toast } = useFeedback();
  const [tab, setTab] = useState('pending');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState(new Set());
  const [open, setOpen] = useState(null);
  const write = can('fleet.write') || can('cash.write');
  const pay = can('cash.write');
  const rows = (load.data || []).filter((c) => (tab === 'all' || c.status === tab) && matches(search, c.challan_no, c.vehicle_no, c.driver_name, c.offence));
  const chosen = (load.data || []).filter((c) => picked.has(c.id) && c.status === 'pending');
  const done = () => { setOpen(null); setPicked(new Set()); load.reload(); };
  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const status = async (c, value, text) => { if (await attempt(() => api.patch(`/challans/${c.id}/status`, { status: value }), text)) load.reload(); };
  const copy = async () => { try { await copyText(chosen.map((c) => `${c.vehicle_no}\t${c.challan_no}\t${c.amount}`).join('\n')); toast('Truck and challan numbers copied'); } catch { toast('This browser did not allow copying', 'red'); } };
  return (
    <Page title="Challans" actions={<><a className="btn btn-plain" href="https://echallan.parivahan.gov.in/index/accused-challan" target="_blank" rel="noreferrer">Open the e-challan site</a>{write && <Button onClick={() => setOpen({ paste: true })}>Paste many</Button>}{write && <Button kind="primary" onClick={() => setOpen({ form: true })}>Add challan</Button>}</>}>
      <Tabs value={tab} onChange={(t) => { setTab(t); setPicked(new Set()); }} items={[['pending', 'Unpaid', load.data?.filter((c) => c.status === 'pending').length], ['paid', 'Paid'], ['contested', 'Contested'], ['all', 'All']]} />
      <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Truck, challan, driver or offence" />
        {tab === 'pending' && pay && rows.length > 0 && <Button onClick={() => setPicked(picked.size ? new Set() : new Set(rows.map((c) => c.id)))}>{picked.size ? 'Clear choice' : 'Choose all'}</Button>}
        {chosen.length > 0 && <><strong>{chosen.length} chosen, {money(chosen.reduce((s, c) => s + Number(c.amount), 0))}</strong><Button onClick={copy}>Copy numbers</Button><Button kind="primary" onClick={() => setOpen({ pay: true })}>Record payment</Button></>}</div>
      <Loaded load={load}>{() => <Panel flush title={tab === 'pending' && rows.length ? `${money(rows.reduce((s, c) => s + Number(c.amount), 0))} unpaid` : undefined}><Table rows={rows} empty={tab === 'pending' ? 'No unpaid challans.' : 'Nothing here.'} columns={[
        tab === 'pending' && pay && { key: 'x', label: 'Pay', render: (c) => <input type="checkbox" aria-label={`Choose ${c.challan_no}`} checked={picked.has(c.id)} onChange={() => toggle(c.id)} /> },
        { key: 'v', label: 'Truck', main: true, render: (c) => <Plate small no={c.vehicle_no} id={c.vehicle_id} /> }, { key: 'n', label: 'Challan', render: (c) => <>{c.challan_no}<small>{[c.offence, c.location].filter(Boolean).join(', ')}</small></> }, { key: 'd', label: 'Date', render: (c) => date(c.offence_date) },
        { key: 'w', label: 'Driver', render: (c) => <>{c.driver_name || '–'}{c.recover_from_driver && <small>to be recovered</small>}</> }, { key: 'a', label: 'Amount', num: true, render: (c) => <>{money(c.status === 'paid' ? c.paid_amount : c.amount)}{c.status === 'paid' && <small>{date(c.paid_on)}{c.payment_ref ? `, ${c.payment_ref}` : ''}</small>}</> }, tab === 'all' && { key: 's', label: 'State', render: (c) => <Tag value={c.status} /> },
        write && { key: 'e', label: '', action: true, render: (c) => <div className="actions">{c.status !== 'paid' && <Button kind="quiet" onClick={() => setOpen({ form: true, challan: c })}>Edit</Button>}{pay && c.status === 'pending' && <Button kind="quiet" onClick={() => status(c, 'contested', 'Marked as contested')}>Contest</Button>}{pay && c.status !== 'pending' && <Button kind="quiet" onClick={() => status(c, 'pending', 'Marked as unpaid')}>Mark unpaid</Button>}{c.status !== 'paid' && <Button kind="quiet" onClick={async () => { if (await confirm({ title: `Delete challan ${c.challan_no}?`, action: 'Delete challan' }) && await attempt(() => api.del(`/challans/${c.id}`))) load.reload(); }}>Delete</Button>}</div> }
      ]} /></Panel>}</Loaded>
      {open?.paste && <PasteChallans onClose={() => setOpen(null)} onSaved={done} />}{open?.pay && <PayChallans chosen={chosen} onClose={() => setOpen(null)} onSaved={done} />}{open?.form && <ChallanForm challan={open.challan} onClose={() => setOpen(null)} onSaved={done} />}
    </Page>
  );
}

// ================================================================ workshop
const kinds = [['service', 'Service'], ['repair', 'Repair'], ['tyres', 'Tyres'], ['battery', 'Battery'], ['accident', 'Accident'], ['body', 'Body work'], ['other', 'Other']];
export function JobForm({ job = {}, onClose, onSaved }) {
  const can = useCan();
  const lists = useMasters('vehicles', can('bank.write') && 'banks');
  const { toast, attempt, confirm } = useFeedback();
  if (!lists) return null;
  return (
    <FormDialog title={job.id ? 'Workshop job' : 'New workshop job'} note={job.vehicle_no} onClose={onClose} initial={{ opened_on: today(), category: 'repair', off_road: true, vehicle_id: job.vehicle_id || '', ...(job.id && { ...editable(job, ['opened_on', 'closed_on', 'category', 'description', 'vendor', 'odometer_km', 'next_due_date', 'bill_no', 'bank_account_id']), parts_cost: Number(job.parts_cost) || '', labour_cost: Number(job.labour_cost) || '', off_road: job.off_road }) }}
      fields={(f) => [!job.id && { name: 'vehicle_id', label: 'Truck', type: 'picker', required: true, options: truckOptions(lists.vehicles) }, { name: 'category', label: 'Kind of work', type: 'select', options: kinds }, { name: 'description', label: 'What is being done', required: true, wide: true }, { name: 'opened_on', label: 'Went in on', type: 'date', required: true }, { name: 'closed_on', label: 'Finished on', type: 'date', hint: 'Fill this to put the truck back on the road' },
        { name: 'off_road', label: 'The truck cannot run until this is finished', type: 'check' }, { name: 'parts_cost', label: 'Parts', type: 'money' }, { name: 'labour_cost', label: 'Labour', type: 'money', hint: `Total ${money(Number(f.parts_cost) + Number(f.labour_cost))}` }, { name: 'vendor', label: 'Workshop or shop' }, { name: 'bill_no', label: 'Bill number' }, { name: 'odometer_km', label: 'Odometer, km', type: 'number' },
        { name: 'next_due_date', label: 'Next due on', type: 'date', hint: 'You get a reminder a week before' }, can('bank.write') && { name: 'bank_account_id', label: 'Paid from', type: 'select', blank: 'Cash, or not paid yet', options: bankOptions(lists.banks) }]}
      onSave={async (f) => { if (job.id) await api.put(`/maintenance/${job.id}`, { ...f, vehicle_id: job.vehicle_id }); else await api.post('/maintenance', f); toast(f.closed_on ? 'Job finished' : 'Job saved'); onSaved(); }}>
      {job.id && <div className="wide stack"><Files type="maintenance" id={job.id} canAdd label="Bills and photos" /><div><Button kind="quiet" onClick={async () => { if (await confirm({ title: 'Delete this job?', body: 'Its cost stops counting against the truck.', action: 'Delete job' }) && await attempt(() => api.del(`/maintenance/${job.id}`))) onSaved(); }}>Delete this job</Button></div></div>}
    </FormDialog>
  );
}
export function Workshop() {
  const load = useLoad('/maintenance');
  const can = useCan();
  const [tab, setTab] = useState('open');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(null);
  const month = today().slice(0, 7);
  const rows = (load.data || []).filter((j) => (tab === 'open' ? !j.closed_on : tab === 'due' ? j.next_due_date && j.next_due_date <= addDays(today(), 30) : true) && matches(search, j.vehicle_no, j.description, j.vendor, j.category));
  const spent = (load.data || []).filter((j) => j.opened_on.startsWith(month)).reduce((s, j) => s + Number(j.total_cost), 0);
  return (
    <Page title="Workshop" note={load.data && `${moneyShort(spent)} spent this month`} actions={can('fleet.write') && <Button kind="primary" onClick={() => setOpen({})}>New job</Button>}>
      <Tabs value={tab} onChange={setTab} items={[['open', 'In workshop now', load.data?.filter((j) => !j.closed_on).length], ['due', 'Next due'], ['all', 'All jobs']]} />
      <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Truck, work or workshop" /></div>
      <Loaded load={load}>{() => <Panel flush><Table rows={rows} empty={tab === 'open' ? 'No trucks in the workshop.' : 'Nothing here.'} onRow={can('fleet.write') ? setOpen : undefined} columns={[{ key: 'v', label: 'Truck', main: true, render: (j) => <Plate small no={j.vehicle_no} /> }, { key: 'w', label: 'Work', render: (j) => <>{j.description}<small>{[words(j.category), j.vendor].filter(Boolean).join(', ')}</small></> }, { key: 'o', label: 'In', render: (j) => date(j.opened_on) }, { key: 'c', label: 'Out', render: (j) => (j.closed_on ? date(j.closed_on) : <Tag tone="red">Still in</Tag>) }, { key: 'k', label: 'Odometer', num: true, render: (j) => (j.odometer_km ? `${number(j.odometer_km)} km` : '–') }, { key: 'n', label: 'Next due', render: (j) => date(j.next_due_date) }, { key: 't', label: 'Cost', num: true, render: (j) => money(j.total_cost) }]} /></Panel>}</Loaded>
      {open && <JobForm job={open} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); load.reload(); }} />}
    </Page>
  );
}
