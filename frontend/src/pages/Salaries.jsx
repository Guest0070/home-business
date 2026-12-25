import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { forgetForm, formKey, keepForm, readForm } from '../lib/drafts.js';
import { amountInWords, date, fullDate, money as whole, moneyExact, toPaisa, today } from '../lib/format.js';
import { go, useCan, useLoad, useSession } from '../lib/hooks.js';
import { bankOptions, driverOptions, useMasters } from '../lib/masters.js';
import { printPage } from '../lib/phone.js';
import { Button, FormDialog, Loaded, matches, Notice, Page, Panel, SearchBox, Table, Tabs, Tag, useFeedback } from '../ui.jsx';
import './money-pages.css';

const money = (v) => (Number.isInteger(Number(v)) ? whole(v) : moneyExact(v));
const monthName = (m) => new Date(`${m.slice(0, 7)}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const step = (m, by) => { const [y, n] = m.split('-').map(Number); return new Date(Date.UTC(y, n - 1 + by, 1)).toISOString().slice(0, 7); };
const thisMonth = () => today().slice(0, 7);
/** In the first half of a month people are still paying the one before. */
const usual = () => (today().slice(8) <= '15' ? step(thisMonth(), -1) : thisMonth());
const isMonth = (t) => /^\d{4}-(0[1-9]|1[0-2])$/.test(t || '');
const top = (tab) => <Tabs value={tab} onChange={(t) => go(t === 'loans' ? '/salaries/loans' : '/salaries')} items={[['sheet', 'Month sheet'], ['loans', 'Loans to drivers']]} />;

/** The same sum as backend/src/modules/payroll.js. The server refuses the payment if the two differ. */
function work(row, typed = {}) {
  const n = (key, start) => (typed[key] === undefined ? Number(start) : Number(typed[key] || 0));
  const v = { leave_cut: n('leave_cut', row.leave_cut), extra: n('extra', 0), extra_note: (typed.extra_note || '').trim(), loan_cut: n('loan_cut', row.loan_cut), cash_cut: n('cash_cut', 0), paid_before: n('paid_before', row.paid_before) };
  const net = toPaisa(Number(row.salary) - v.leave_cut + v.extra - v.loan_cut - v.cash_cut - v.paid_before);
  const held = Math.max(Number(row.cash_held), 0);
  const problem = [v.leave_cut, v.extra, v.loan_cut, v.cash_cut, v.paid_before].some((x) => x < 0) ? 'An amount cannot be below zero'
    : v.loan_cut > Number(row.loan_balance) ? `He owes only ${money(row.loan_balance)} on his loan`
      : v.cash_cut > held ? `He is holding only ${money(held)}`
        : v.paid_before > Number(row.paid_before) ? `Only ${money(row.paid_before)} was paid to him in this month`
        : v.extra && !v.extra_note ? 'Say what the extra is for'
          : net < 0 ? 'The cuts are more than his salary. Move part of them to the next month.' : '';
  return { ...v, net, problem };
}
const Amount = ({ label, value, onChange }) => <span className="with-unit pay-in"><i aria-hidden>₹</i><input type="number" inputMode="decimal" min="0" step="any" aria-label={label} value={value} onWheel={(e) => e.currentTarget.blur()} onFocus={(e) => e.currentTarget.select()} onChange={(e) => onChange(e.target.value)} /></span>;

function Sheet({ month }) {
  const load = useLoad(`/salaries/${month}`);
  const can = useCan();
  const { user } = useSession();
  const { attempt, confirm, toast } = useFeedback();
  const write = can('salary.write');
  const banks = useMasters(can('bank.write') ? 'banks' : '');
  const [key] = useState(() => formKey(user.id, 'salaries', month));
  const [typed, setTyped] = useState(() => readForm(key) || {});
  const [ticked, setTicked] = useState(() => new Set());
  const [paidOn, setPaidOn] = useState(today());
  const [bank, setBank] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => { keepForm(key, {}, typed); }, [key, typed]);
  const open = load.data?.open || [];
  const paid = load.data?.paid || [];
  const sums = Object.fromEntries(open.map((r) => [r.driver_id, work(r, typed[r.driver_id])]));
  const set = (id, patch) => setTyped((all) => ({ ...all, [id]: { ...all[id], ...patch } }));
  const fine = open.filter((r) => !sums[r.driver_id].problem);
  const chosen = fine.filter((r) => ticked.has(r.driver_id));
  const stopped = open.filter((r) => ticked.has(r.driver_id) && sums[r.driver_id].problem);
  const total = toPaisa(chosen.reduce((s, r) => s + sums[r.driver_id].net, 0));
  const tick = (id) => setTicked((s) => { const next = new Set(s); if (!next.delete(id)) next.add(id); return next; });
  const every = fine.length > 0 && fine.every((r) => ticked.has(r.driver_id));
  const accounts = bankOptions(banks?.banks);
  const pay = async () => {
    const from = accounts.find(([id]) => id === bank)?.[1];
    if (!(await confirm({ title: `Pay ${moneyExact(total)} to ${chosen.length} ${chosen.length === 1 ? 'driver' : 'drivers'}?`, body: `Salaries of ${monthName(month)}, ${from ? `from ${from}` : 'in cash'}, dated ${fullDate(paidOn)}. This records the payment here. It does not move money at your bank.`, action: 'Record as paid', danger: false }))) return;
    setBusy(true); setProblem('');
    try {
      const done = await api.post(`/salaries/${month}`, { paid_on: paidOn, bank_account_id: bank, rows: chosen.map((r) => { const { net, problem: _p, ...v } = sums[r.driver_id]; return { driver_id: r.driver_id, ...v, paid_seen: Number(r.paid_before), expect: net }; }) });
      toast(`${done.paid} paid, ${moneyExact(done.total)} in all`);
      setTyped((all) => Object.fromEntries(Object.entries(all).filter(([id]) => !ticked.has(id))));
      setTicked(new Set());
      if (chosen.length === open.length) forgetForm(key);
    } catch (e) { setProblem(e.message); }
    await load.reload();
    setBusy(false);
  };
  const reopen = async (s) => { if (await confirm({ title: `Open ${monthName(month)} again for ${s.name}?`, body: `The payment of ${moneyExact(s.net)} is removed${s.account_name ? ', also from the bank book' : ''}, and the loan and cash cuts are undone. You can then pay him again.`, action: 'Open again' }) && await attempt(() => api.del(`/salaries/slip/${s.id}`))) load.reload(); };
  const field = (r, name, label, start) => (write ? <Amount label={`${label} for ${r.name}`} value={typed[r.driver_id]?.[name] ?? (Number(start) || '')} onChange={(v) => set(r.driver_id, { [name]: v })} /> : money(start));
  const sum = (key2) => toPaisa(open.reduce((s, r) => s + sums[r.driver_id][key2], 0));
  return (
    <Page title="Salaries" note={`${monthName(month)}${month === thisMonth() ? '. This month is not over, so leave and trips can still change.' : ''}`} actions={<div className="actions month-step"><Button aria-label="Month before" icon={ChevronLeft} onClick={() => go(`/salaries/${step(month, -1)}`)} /><input type="month" aria-label="Month" value={month} max={thisMonth()} onChange={(e) => isMonth(e.target.value) && e.target.value > '2000' && go(`/salaries/${e.target.value}`)} /><Button aria-label="Next month" icon={ChevronRight} disabled={month >= thisMonth()} onClick={() => go(`/salaries/${step(month, 1)}`)} /></div>}>
      {top('sheet')}
      <Loaded load={load}>{() => <div className="stack">
        <Notice>{problem}</Notice>
        <Panel title={open.length ? `To pay: ${open.length}` : 'To pay'} flush className="pay-sheet" note={open.length ? 'Bhatta is shown for information. It was already paid with the trips.' : undefined} actions={open.length > 6 && <SearchBox value={search} onChange={setSearch} placeholder="Driver" />}>
          {write && fine.length > 0 && <label className="check pay-all"><input type="checkbox" checked={every} onChange={() => setTicked(every ? new Set() : new Set(fine.map((r) => r.driver_id)))} /><span>Tick all {fine.length}</span></label>}
          <Table rows={open.filter((r) => matches(search, r.name, r.phone))} rowKey={(r) => r.driver_id} max={300} tone={(r) => (sums[r.driver_id].problem ? 'red' : '')}
            empty={paid.length ? 'Everyone is paid for this month.' : 'No driver with a salary in this month. Write each driver’s salary on his page under Drivers.'}
            foot={open.length > 1 && !search ? { n: 'All drivers', s: money(open.reduce((s, r) => s + Number(r.salary), 0)), l: money(sum('leave_cut')), e: money(sum('extra')), o: money(sum('loan_cut')), c: money(sum('cash_cut')), p: money(sum('paid_before')), t: money(sum('net')) } : undefined}
            columns={[
              { key: 'n', label: 'Driver', main: true, render: (r) => <div className="pay-who">{write && <input type="checkbox" aria-label={`Pay ${r.name}`} checked={ticked.has(r.driver_id) && !sums[r.driver_id].problem} disabled={Boolean(sums[r.driver_id].problem)} onChange={() => tick(r.driver_id)} />}<div><a href={`#/drivers/${r.driver_id}`}>{r.name}</a>{!r.is_active && <> <Tag>Archived</Tag></>}<small>{r.trips} trips, bhatta {money(r.bhatta)}</small>{sums[r.driver_id].problem && <small className="text-red">{sums[r.driver_id].problem}</small>}</div></div> },
              { key: 's', label: 'Salary', num: true, render: (r) => money(r.salary) },
              { key: 'l', label: 'Leave cut', num: true, render: (r) => <>{field(r, 'leave_cut', 'Leave cut', r.leave_cut)}<small>{r.leave_days ? `${r.leave_days} of ${r.month_days} days` : 'no leave'}</small></> },
              { key: 'e', label: 'Extra', num: true, render: (r) => <>{field(r, 'extra', 'Extra', 0)}{sums[r.driver_id].extra > 0 && write && <input className="pay-why" aria-label={`Reason for the extra for ${r.name}`} placeholder="What for?" maxLength={200} value={typed[r.driver_id]?.extra_note || ''} onChange={(e) => set(r.driver_id, { extra_note: e.target.value })} />}</> },
              { key: 'o', label: 'Loan cut', num: true, render: (r) => (Number(r.loan_balance) > 0 ? <>{field(r, 'loan_cut', 'Loan cut', r.loan_cut)}<small>owes {money(r.loan_balance)}</small></> : <span className="quiet">no loan</span>) },
              { key: 'c', label: 'Cash cut', num: true, render: (r) => (Number(r.cash_held) > 0 ? <>{field(r, 'cash_cut', 'Cash cut', 0)}<small>holds {money(r.cash_held)}{write && Number(typed[r.driver_id]?.cash_cut || 0) !== Number(r.cash_held) && <button type="button" className="link-btn" onClick={() => set(r.driver_id, { cash_cut: String(Number(r.cash_held)) })}>cut all</button>}</small>{Number(r.challans) > 0 && <small>{money(r.challans)} of it for challans</small>}</> : <span className="quiet">{Number(r.cash_held) < 0 ? <>you owe {money(-r.cash_held)}</> : 'none'}</span>) },
              { key: 'p', label: 'Paid already', num: true, render: (r) => (Number(r.paid_before) ? <>{field(r, 'paid_before', 'Paid already', r.paid_before)}{write && sums[r.driver_id].paid_before > 0 && <small><button type="button" className="link-btn" onClick={() => set(r.driver_id, { paid_before: '0' })}>was for an earlier month</button></small>}</> : '–') },
              { key: 't', label: 'To pay', num: true, render: (r) => <strong className={sums[r.driver_id].net < 0 ? 'text-red' : ''}>{money(sums[r.driver_id].net)}</strong> }]} />
        </Panel>
        {write && open.length > 0 && <div className="pay-bar">
          <div><strong>{chosen.length ? moneyExact(total) : 'Tick the drivers to pay'}</strong>{chosen.length > 0 && <span>{chosen.length} {chosen.length === 1 ? 'driver' : 'drivers'}</span>}{stopped.length > 0 && <span className="text-red">{stopped.map((r) => r.name).join(', ')} left out, see the red line</span>}</div>
          {can('bank.write') && <label className="field"><span>Paid from</span><select value={bank} onChange={(e) => setBank(e.target.value)}><option value="">Cash</option>{accounts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>}
          <label className="field"><span>Paid on</span><input type="date" value={paidOn} max={today()} onChange={(e) => setPaidOn(e.target.value)} /></label>
          <Button kind="primary" busy={busy} disabled={!chosen.length || !paidOn} onClick={pay}>Pay ticked</Button>
        </div>}
        {paid.length > 0 && <Panel title={`Paid: ${paid.length}`} note={`${moneyExact(paid.reduce((s, r) => s + Number(r.net), 0))} in all`} flush><Table rows={paid} max={300} onRow={(s) => go(`/salaries/slip/${s.id}`)} columns={[{ key: 'n', label: 'Driver', main: true, render: (s) => <strong>{s.name}</strong> }, { key: 'd', label: 'Paid on', render: (s) => <>{date(s.paid_on)}<small>{s.account_name || 'Cash'}</small></> }, { key: 's', label: 'Salary', num: true, render: (s) => money(s.salary) }, { key: 'c', label: 'Cuts', num: true, render: (s) => money(toPaisa(Number(s.leave_cut) + Number(s.loan_cut) + Number(s.cash_cut))) }, { key: 'e', label: 'Extra', num: true, render: (s) => (Number(s.extra) ? <>{money(s.extra)}<small>{s.extra_note}</small></> : '–') }, { key: 'a', label: 'Paid', num: true, render: (s) => <strong>{money(s.net)}</strong> },
          { key: 'x', label: '', action: true, render: (s) => <div className="actions row-actions"><a className="btn btn-plain" href={`#/salaries/slip/${s.id}`}>Slip</a>{write && user.role === 'admin' && s.latest && <Button kind="quiet" onClick={() => reopen(s)}>Open again</Button>}</div> }]} /></Panel>}
      </div>}</Loaded>
    </Page>
  );
}

function LoanForm({ onClose, onSaved }) {
  const can = useCan();
  const lists = useMasters('drivers', can('bank.write') && 'banks');
  const { toast } = useFeedback();
  if (!lists) return null;
  return <FormDialog title="New loan" onClose={onClose} saveLabel="Save loan" initial={{ given_on: today() }}
    fields={(f) => { const months = Number(f.amount) > 0 && Number(f.monthly_cut) > 0 ? Math.ceil(f.amount / f.monthly_cut) : 0; return [{ name: 'driver_id', label: 'Driver', type: 'picker', required: true, options: driverOptions(lists.drivers) }, { name: 'given_on', label: 'Given on', type: 'date', required: true }, { name: 'amount', label: 'Loan', type: 'money', required: true }, { name: 'monthly_cut', label: 'Cut each month', type: 'money', required: true, hint: months ? `Paid back in ${months} ${months === 1 ? 'month' : 'months'}` : 'Taken from his salary until the loan is paid back' }, can('bank.write') && { name: 'bank_account_id', label: 'Paid from', type: 'select', blank: 'Cash', options: bankOptions(lists.banks) }, { name: 'notes', label: 'Notes', wide: true }]; }}
    onSave={async (f) => { await api.post('/salaries/loans', f); toast('Loan saved'); onSaved(); }} />;
}
function Loans() {
  const load = useLoad('/salaries/loans');
  const can = useCan();
  const write = can('salary.write');
  const [open, setOpen] = useState(false);
  const { attempt, confirm } = useFeedback();
  const remove = async (l) => { if (await confirm({ title: `Delete the loan of ${money(l.amount)} to ${l.name}?`, body: l.account_name ? 'Its entry in the bank book goes too.' : 'Use this only for a loan that was entered by mistake.', action: 'Delete loan' }) && await attempt(() => api.del(`/salaries/loans/${l.id}`))) load.reload(); };
  return (
    <Page title="Salaries" note={load.data?.balances.length ? `Drivers owe ${money(load.data.balances.reduce((s, b) => s + Number(b.balance), 0))} on loans` : undefined} actions={write && <Button kind="primary" onClick={() => setOpen(true)}>New loan</Button>}>
      {top('loans')}
      <Loaded load={load}>{(d) => (d.loans.length === 0 ? <Panel><div className="empty"><p>No loans yet. When you lend a driver money, add it here and a part is cut from his salary each month by itself.</p></div></Panel> : <div className="cols cols-2">
        <Panel title="What each driver owes" flush><Table rows={d.balances} rowKey={(b) => b.driver_id} columns={[{ key: 'n', label: 'Driver', main: true, render: (b) => <a href={`#/drivers/${b.driver_id}`}>{b.name}</a> }, { key: 'g', label: 'Given', num: true, render: (b) => money(b.given) }, { key: 'r', label: 'Paid back', num: true, render: (b) => money(b.repaid) }, { key: 'm', label: 'Each month', num: true, render: (b) => (Number(b.balance) > 0 ? money(b.monthly_cut) : '–') }, { key: 'b', label: 'Still owes', num: true, render: (b) => (Number(b.balance) > 0 ? <strong>{money(b.balance)}</strong> : <Tag tone="green">Paid back</Tag>) }]} /></Panel>
        <Panel title="Loans given" flush><Table rows={d.loans} columns={[{ key: 'n', label: 'Driver', main: true, render: (l) => <>{l.name}<small>{l.notes}</small></> }, { key: 'd', label: 'Given on', render: (l) => <>{date(l.given_on)}<small>{l.account_name || 'Cash'}</small></> }, { key: 'a', label: 'Loan', num: true, render: (l) => <>{money(l.amount)}<small>{money(l.monthly_cut)} a month</small></> }, write && { key: 'x', label: '', action: true, render: (l) => <Button kind="quiet" onClick={() => remove(l)}>Delete</Button> }]} /></Panel>
      </div>)}</Loaded>
      {open && <LoanForm onClose={() => setOpen(false)} onSaved={() => { setOpen(false); load.reload(); }} />}
    </Page>
  );
}

function Slip({ id }) {
  const load = useLoad(`/salaries/slip/${id}`);
  const settings = useLoad('/settings');
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);
  const s = load.data;
  const pdf = async () => {
    setBusy(true);
    try { await api.download(`/papers/salary/${id}`, `salary-${s.month.slice(0, 7)}-${s.name.replace(/[^\p{L}\p{N}]+/gu, '-')}.pdf`); } catch (e) { toast(e.offline ? e.message : 'The PDF could not be made. Press Print and choose Save as PDF.', 'red'); }
    setBusy(false);
  };
  const line = (label, value, note) => <tr key={label}><td>{label}{note && <><br /><small>{note}</small></>}</td><td className="num">{value}</td></tr>;
  const minus = (v) => `− ${moneyExact(v)}`;
  return (
    <div className="printing-paper"><Page back={['the month sheet', `#/salaries/${s ? s.month.slice(0, 7) : ''}`]} title={s ? `${s.name}, ${monthName(s.month)}` : 'Salary slip'} actions={s && <><Button onClick={() => printPage()}>Print</Button><Button kind="primary" busy={busy} onClick={pdf}>Open PDF</Button></>}>
      <Loaded load={load}>{() => <article className="paper pay-slip">
        <div className="two"><div><h1>{settings.data?.company_name}</h1><p>{settings.data?.address}</p></div><div className="pay-slip-side"><h1>Salary slip</h1><p>{monthName(s.month)}</p></div></div>
        <p style={{ marginTop: 14 }}><strong>{s.name}</strong>{s.phone && <>, {s.phone}</>}</p>
        <table><thead><tr><th>Details</th><th className="num">Amount</th></tr></thead><tbody>
          {line('Salary for the month', moneyExact(s.salary))}
          {Number(s.extra) > 0 && line('Extra', moneyExact(s.extra), s.extra_note)}
          {(Number(s.leave_cut) > 0 || s.leave_days > 0) && line('Cut for leave', minus(s.leave_cut), `${s.leave_days} ${s.leave_days === 1 ? 'day' : 'days'}`)}
          {Number(s.loan_cut) > 0 && line('Loan paid back', minus(s.loan_cut))}
          {Number(s.cash_cut) > 0 && line('Company cash he was holding', minus(s.cash_cut))}
          {Number(s.paid_before) > 0 && line('Paid earlier', minus(s.paid_before))}
        </tbody><tfoot><tr><th>Paid now</th><th className="num">{moneyExact(s.net)}</th></tr></tfoot></table>
        <p>{amountInWords(s.net)}</p><p>Paid on {fullDate(s.paid_on)}, {s.account_name ? `from ${s.account_name}` : 'in cash'}</p>
        <div className="two" style={{ marginTop: 56 }}><p>Driver’s signature</p><p className="pay-slip-side">For {settings.data?.company_name}</p></div>
      </article>}</Loaded>
    </Page></div>
  );
}
export default function Salaries({ parts }) {
  if (parts[0] === 'loans') return <Loans />;
  if (parts[0] === 'slip' && parts[1]) return <Slip key={parts[1]} id={parts[1]} />;
  const month = isMonth(parts[0]) ? parts[0] : usual();
  return <Sheet key={month} month={month} />;
}
