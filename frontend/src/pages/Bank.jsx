import { useState } from 'react';
import { api, queryString } from '../lib/api.js';
import { date, fullDate, money, moneyExact, moneyShort, today } from '../lib/format.js';
import { go, useCan, useLoad } from '../lib/hooks.js';
import { bankOptions } from '../lib/masters.js';
import { Button, editable, Empty, Facts, FormDialog, ImportDialog, Loaded, matches, Page, Panel, SearchBox, Table, Tabs, Tag, useFeedback } from '../ui.jsx';

function AccountForm({ account, onClose, onSaved }) {
  return <FormDialog title={account ? 'Edit account' : 'Add bank account'} onClose={onClose} initial={account ? editable(account, ['account_name', 'bank_name', 'account_holder_name', 'account_number_last4', 'ifsc_code', 'opening_balance', 'zoho_account_name', 'tally_ledger_name']) : {}}
    fields={[{ name: 'account_name', label: 'Name it', required: true, placeholder: 'SBI current' }, { name: 'bank_name', label: 'Bank', required: true }, { name: 'account_number_last4', label: 'Last 4 digits', max: 4, hint: 'Only these. Never the full number.' }, { name: 'opening_balance', label: 'Balance on the day you start', type: 'number', min: -1e9 }, { name: 'account_holder_name', label: 'Account holder' }, { name: 'ifsc_code', label: 'IFSC', upper: true }, { name: 'tally_ledger_name', label: 'Name in Tally', hint: 'Used in the Tally export' }, { name: 'zoho_account_name', label: 'Name in Zoho Books' }]}
    onSave={async (f) => { if (account) await api.put(`/banking/accounts/${account.id}`, f); else await api.post('/banking/accounts', f); onSaved(); }} />;
}
function EntryForm({ accounts, onClose, onSaved }) {
  const { confirm } = useFeedback();
  return <FormDialog title="Add bank entry" note="For charges, fuel cards, transfers and anything not recorded elsewhere in the app." onClose={onClose} initial={{ entry_date: today(), direction: 'debit', bank_account_id: accounts[0]?.id || '' }}
    fields={[{ name: 'bank_account_id', label: 'Account', type: 'select', options: bankOptions(accounts) }, { name: 'direction', label: 'Direction', type: 'select', options: [['debit', 'Money out'], ['credit', 'Money in']] }, { name: 'amount', label: 'Amount', type: 'money', required: true }, { name: 'entry_date', label: 'Date', type: 'date', required: true }, { name: 'narration', label: 'What for', required: true, wide: true }, { name: 'reference_no', label: 'Reference number' }]}
    onSave={async (f) => { try { await api.post('/banking/transactions', f); } catch (error) { if (!error.details?.duplicate || !(await confirm({ title: 'The same entry is already there', body: 'Same account, date, amount and wording. Add it a second time?', action: 'Add it again', danger: false }))) throw error; await api.post('/banking/transactions', { ...f, allow_duplicate: true }); } onSaved(); }} />;
}
function Book({ accounts, reloadAccounts }) {
  const [filter, setFilter] = useState({ accountId: '', from: '', to: '', unmatched: false });
  const load = useLoad(`/banking/transactions${queryString(filter)}`);
  const can = useCan();
  const { attempt, confirm } = useFeedback();
  const [open, setOpen] = useState('');
  const [statementFor, setStatementFor] = useState(accounts[0]?.id);
  const [search, setSearch] = useState('');
  const done = () => { setOpen(''); load.reload(); reloadAccounts(); };
  const from = { payment: 'Party payment', installment: 'Loan EMI', salary: 'Salary', advance: 'Driver cash', hire: 'Truck hire', challan: 'Challan', maintenance: 'Workshop' };
  return (
    <>
      <div className="toolbar">
        <select aria-label="Account" value={filter.accountId} onChange={(e) => setFilter({ ...filter, accountId: e.target.value })}><option value="">All accounts</option>{bankOptions(accounts).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <SearchBox value={search} onChange={setSearch} placeholder="Wording, reference or amount" /><input type="date" aria-label="From" value={filter.from} onChange={(e) => setFilter({ ...filter, from: e.target.value })} /><span className="quiet">to</span><input type="date" aria-label="To" value={filter.to} onChange={(e) => setFilter({ ...filter, to: e.target.value })} />
        <label className="check"><input type="checkbox" checked={filter.unmatched} onChange={(e) => setFilter({ ...filter, unmatched: e.target.checked })} />Not seen in a bank statement</label>
        {can('bank.write') && <><Button onClick={() => setOpen('statement')}>Load bank statement</Button><Button kind="primary" onClick={() => setOpen('entry')}>Add entry</Button></>}
      </div>
      <Loaded load={load}>{(rows) => <Panel flush><Table rows={rows.filter((t) => matches(search, t.narration, t.reference_no, t.amount))} empty="No entries. Load a bank statement, or record a payment into this account." columns={[{ key: 'd', label: 'Date', render: (t) => date(t.entry_date) }, { key: 'n', label: 'Details', main: true, render: (t) => <>{t.narration}<small>{[from[t.link_kind], t.reference_no, !filter.accountId && t.account_name].filter(Boolean).join(', ')}</small></> }, { key: 'm', label: 'Statement', render: (t) => (t.matched_at ? <Tag tone="green">Matched</Tag> : <Tag>Not yet</Tag>) }, { key: 'o', label: 'Out', num: true, render: (t) => (t.direction === 'debit' ? moneyExact(t.amount) : '') }, { key: 'i', label: 'In', num: true, render: (t) => (t.direction === 'credit' ? moneyExact(t.amount) : '') }, can('bank.write') && { key: 'x', label: '', action: true, render: (t) => (!t.link_kind ? <Button kind="quiet" onClick={async () => { if (await confirm({ title: 'Delete this entry?', body: t.narration, action: 'Delete entry' }) && await attempt(() => api.del(`/banking/transactions/${t.id}`))) done(); }}>Delete</Button> : null) }]} /></Panel>}</Loaded>
      {open === 'entry' && <EntryForm accounts={accounts} onClose={() => setOpen('')} onSaved={done} />}
      {open === 'statement' && <ImportDialog key={statementFor} title="Load a bank statement" note="Excel (.xlsx) or CSV from net banking. Payments you already recorded are ticked off, not added again." accept=".xlsx,.csv" base="/banking/statement/import" fields={{ bank_account_id: statementFor }} onClose={() => setOpen('')} onDone={done}
        extra={<label className="field"><span>Which account is it for?</span><select value={statementFor} onChange={(e) => setStatementFor(e.target.value)}>{bankOptions(accounts).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>} />}
    </>
  );
}
function Loans({ accounts }) {
  const load = useLoad('/banking/loans');
  const can = useCan();
  const { attempt, confirm } = useFeedback();
  const [open, setOpen] = useState(null);
  const write = can('bank.write');
  const done = () => { setOpen(null); load.reload(); };
  return (
    <Loaded load={load}>{({ loans, installments }) => (
      <div className="stack">
        <Panel flush title="Loans" actions={write && <Button kind="primary" onClick={() => setOpen({ add: true })}>Add loan</Button>}><Table rows={loans} empty="No loans added." columns={[{ key: 'n', label: 'Loan', main: true, render: (l) => <><strong>{l.loan_name}</strong><small>{l.lender_name}</small></> }, { key: 'e', label: 'EMI', num: true, render: (l) => money(l.emi_amount) }, { key: 'd', label: 'Next EMI', render: (l) => date(l.next_installment_due) }, { key: 'r', label: 'EMIs left', num: true, render: (l) => l.due_installments + l.overdue_installments }, { key: 'o', label: 'Still owed', num: true, render: (l) => <>{money(l.outstanding_amount)}<small>of {money(l.principal_amount)}</small></> }, write && { key: 'x', label: '', action: true, render: (l) => <Button kind="quiet" onClick={async () => { if (await confirm({ title: `Remove ${l.loan_name}?`, body: 'If any EMI is paid it is archived instead.', action: 'Remove loan' }) && await attempt(() => api.del(`/banking/loans/${l.id}`))) load.reload(); }}>Remove</Button> }]} /></Panel>
        <Panel flush title="EMIs"><Table max={12} rows={[...installments].sort((a, b) => Number(a.status === 'paid') - Number(b.status === 'paid') || a.due_date.localeCompare(b.due_date))} tone={(i) => (i.status === 'overdue' ? 'red' : '')} empty="Add a loan with its EMI and next date to see the list." columns={[{ key: 'd', label: 'Due', render: (i) => fullDate(i.due_date) }, { key: 'n', label: 'Loan', main: true, render: (i) => <>{i.loan_name} <Tag value={i.status} /></> }, { key: 'a', label: 'Amount', num: true, render: (i) => <>{money(i.amount)}{i.principal_part && <small>{money(i.principal_part)} off the loan</small>}</> }, write && { key: 'x', label: '', action: true, render: (i) => (i.status === 'paid' ? <Button kind="quiet" onClick={() => attempt(() => api.patch(`/banking/installments/${i.id}`, { status: 'due' }), 'Marked unpaid').then(load.reload)}>Not paid</Button> : <Button onClick={() => setOpen({ emi: i })}>Mark paid</Button>) }]} /></Panel>
        {open?.add && <FormDialog title="Add loan" onClose={() => setOpen(null)} initial={{ reminder_days: 7 }} fields={[{ name: 'loan_name', label: 'What is it for', required: true, placeholder: 'Four tippers' }, { name: 'lender_name', label: 'Bank or finance company', required: true }, { name: 'principal_amount', label: 'Loan amount', type: 'money', required: true }, { name: 'outstanding_amount', label: 'Still owed today', type: 'money', hint: 'Blank means the full amount' }, { name: 'emi_amount', label: 'EMI', type: 'money' }, { name: 'interest_rate', label: 'Interest, % a year', type: 'number', hint: 'Used to split each EMI into interest and principal' }, { name: 'next_due_date', label: 'Next EMI date', type: 'date' }, { name: 'end_date', label: 'Last EMI date', type: 'date' }, { name: 'bank_account_id', label: 'EMI goes from', type: 'select', blank: 'Not in the bank book', options: bankOptions(accounts) }, { name: 'reminder_days', label: 'Remind me, days before', type: 'number' }]} onSave={async (f) => { await api.post('/banking/loans', f); done(); }} />}
        {open?.emi && <FormDialog title="Mark EMI paid" note={`${open.emi.loan_name}, ${money(open.emi.amount)}`} saveLabel="Mark paid" onClose={() => setOpen(null)} initial={{ paid_on: today() }} fields={[{ name: 'paid_on', label: 'Paid on', type: 'date', required: true, hint: open.emi.account_name ? `Also goes in the ${open.emi.account_name} book` : undefined }]} onSave={async (f) => { await api.patch(`/banking/installments/${open.emi.id}`, { ...f, status: 'paid' }); done(); }} />}
      </div>
    )}</Loaded>
  );
}
export default function Bank({ parts }) {
  const load = useLoad('/banking/accounts');
  const can = useCan();
  const { attempt, confirm } = useFeedback();
  const [open, setOpen] = useState(null);
  const tab = parts[0] === 'loans' ? 'loans' : parts[0] === 'entries' ? 'entries' : 'accounts';
  return (
    <Page title="Bank and loans" note={load.data?.length ? `${moneyShort(load.data.reduce((s, a) => s + Number(a.current_balance), 0))} across ${load.data.length} account${load.data.length === 1 ? '' : 's'}` : undefined} actions={tab === 'accounts' && can('bank.write') && <Button kind="primary" onClick={() => setOpen({})}>Add account</Button>}>
      <Tabs value={tab} onChange={(t) => go(`/bank/${t}`)} items={[['accounts', 'Accounts'], ['entries', 'Bank book'], ['loans', 'Loans and EMIs']]} />
      <Loaded load={load}>{(accounts) => (tab === 'loans' ? <Loans accounts={accounts} /> : !accounts.length ? <Panel><Empty action={can('bank.write') && <Button kind="primary" onClick={() => setOpen({})}>Add account</Button>}>Add your bank account to keep a book of money in and out.</Empty></Panel> : tab === 'entries' ? <Book accounts={accounts} reloadAccounts={load.reload} /> : (
        <div className="cols cols-2">{accounts.map((a) => <Panel key={a.id} title={a.account_name} note={`${a.bank_name}${a.account_number_last4 ? `, ending ${a.account_number_last4}` : ''}`} actions={can('bank.write') && <><Button kind="quiet" onClick={async () => { if (await confirm({ title: `Remove ${a.account_name}?`, body: 'If it has entries it is archived instead.', action: 'Remove account' }) && await attempt(() => api.del(`/banking/accounts/${a.id}`))) load.reload(); }}>Remove</Button><Button onClick={() => setOpen(a)}>Edit</Button></>}><Facts items={[['Balance', moneyExact(a.current_balance), Number(a.current_balance) < 0 ? 'red' : ''], ['Money in', money(a.total_credit)], ['Money out', money(a.total_debit)], ['Not in a statement yet', a.unmatched_entries]]} /></Panel>)}</div>
      ))}</Loaded>
      {open && <AccountForm account={open.id ? open : null} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); load.reload(); }} />}
    </Page>
  );
}
