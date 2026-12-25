import { useState } from 'react';
import { api } from '../lib/api.js';
import { amountInWords, date, fullDate, money, moneyExact, moneyShort, number, route, today, tons, toPaisa } from '../lib/format.js';
import { go, useCan, useLoad, useRoute } from '../lib/hooks.js';
import { printPage, tooBigForApp } from '../lib/phone.js';
import { bankOptions, nameOptions, useMasters } from '../lib/masters.js';
import { Button, DateRange, Empty, Facts, FormDialog, Dialog, ImportDialog, Loaded, matches, MoreMenu, Notice, Page, Panel, Plate, presets, SearchBox, Table, Tabs, Tag, useFeedback } from '../ui.jsx';
import { fileSize, SendDialog, SentLine } from './SendPaper.jsx';

const gstModes = [['rcm', 'Party pays the GST (reverse charge)'], ['forward', 'You charge GST'], ['none', 'No GST']];

// ================================================================ invoices
function NewInvoice() {
  const { params } = useRoute();
  const [party, setParty] = useState(params.get('party') || '');
  const parties = useLoad('/invoices/unbilled/parties');
  const wanted = party ? `/invoices/unbilled?factoryId=${party}` : null;
  const list = useLoad(wanted);
  // Never show the loads of the party chosen before.
  const load = !party || !parties.data ? parties : list.path === wanted || list.error ? list : { ...list, data: null };
  const settings = useLoad('/settings');
  const { attempt } = useFeedback();
  const [off, setOff] = useState(new Set());
  const [form, setForm] = useState({ invoice_date: today() });
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);
  const groups = parties.data || [];
  const group = party && groups.find((g) => g.id === party);
  const key = (l) => `${l.trip_id}:${l.leg}`;
  const legs = ((group && list.data) || []).filter((l) => !until || l.trip_date <= until);
  const chosen = legs.filter((l) => !off.has(key(l)));
  const tooMany = chosen.length > 500;
  const taxable = toPaisa(chosen.reduce((s, l) => s + Number(l.amount), 0));
  const mode = form.gst_mode || settings.data?.gst_mode || 'rcm';
  const rate = form.gst_rate ?? settings.data?.gst_rate ?? 5;
  const gst = mode === 'forward' ? toPaisa(taxable * Number(rate) / 100) : 0;
  const save = async () => {
    setBusy(true);
    const saved = await attempt(() => api.post('/invoices', { ...form, factory_id: party, gst_mode: mode, gst_rate: rate, legs: chosen.map((l) => ({ trip_id: l.trip_id, leg: l.leg })) }), (i) => `Invoice ${i.invoice_no} made`);
    setBusy(false);
    if (saved) go(`/invoices/${saved.id}`);
  };
  return (
    <Page back={['invoices', '#/invoices']} title="New invoice" note={group ? undefined : 'Choose a party. Only trips that have left the mine, have a rate and are not billed yet are listed.'}>
      <Loaded load={load}>{() => (!group ? (
        <Panel flush><Table rows={groups} onRow={(g) => { setParty(g.id); setOff(new Set()); }} empty="Every trip with a rate is already billed." columns={[{ key: 'n', label: 'Party', render: (g) => <strong>{g.name}</strong> }, { key: 'c', label: 'Loads', num: true, render: (g) => g.loads }, { key: 'o', label: 'Oldest', render: (g) => date(g.oldest) }, { key: 'a', label: 'Not billed', num: true, render: (g) => money(g.amount) }]} /></Panel>
      ) : (
        <div className="cols cols-main">
          <Panel flush title={group.name} note={`${chosen.length} of ${legs.length} loads chosen`} actions={<><label className="actions"><span className="quiet">Trips up to</span><input type="date" style={{ width: 'auto' }} value={until} onChange={(e) => setUntil(e.target.value)} /></label><Button onClick={() => setOff(chosen.length ? new Set(legs.map(key)) : new Set())}>{chosen.length ? 'Choose none' : 'Choose all'}</Button><Button onClick={() => setParty('')}>Other party</Button></>}>
            <Table rows={legs} rowKey={key} max={300} columns={[{ key: 'x', label: 'Bill', render: (l) => <input type="checkbox" aria-label={`Bill ${l.lr_number}`} checked={!off.has(key(l))} onChange={() => setOff((s) => { const n = new Set(s); if (n.has(key(l))) n.delete(key(l)); else n.add(key(l)); return n; })} /> }, { key: 'd', label: 'Date', render: (l) => <>{date(l.trip_date)}<small>{l.lr_number}</small></> }, { key: 'v', label: 'Truck', main: true, render: (l) => <><Plate small no={l.vehicle_no} /> {l.status === 'in_transit' && <Tag value="in_transit" />}</> }, { key: 'r', label: 'Route', render: (l) => <>{route(l.from_name, l.to_name)}{l.leg === 'return' && <small>Return load</small>}</> }, { key: 't', label: 'Tons', num: true, render: (l) => tons(l.tons, false) }, { key: 'p', label: 'Rate', num: true, render: (l) => moneyExact(l.rate_per_ton) }, { key: 'a', label: 'Amount', num: true, render: (l) => money(l.amount) }]} />
          </Panel>
          <Panel title="Invoice">
            <div className="stack" style={{ gap: 12 }}>
              <label className="field"><span>Invoice date</span><input type="date" value={form.invoice_date} onChange={(e) => setForm({ ...form, invoice_date: e.target.value })} /></label>
              <label className="field"><span>GST</span><select value={mode} onChange={(e) => setForm({ ...form, gst_mode: e.target.value })}>{gstModes.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select><small>Starts from your choice in Settings. Your CA can tell you which applies.</small></label>
              {mode !== 'none' && <label className="field"><span>GST rate, %</span><input type="number" min="0" step="any" value={rate} onChange={(e) => setForm({ ...form, gst_rate: e.target.value })} /></label>}
              <label className="field"><span>Days to pay</span><input type="number" min="0" placeholder="Party’s usual days" value={form.credit_days ?? ''} onChange={(e) => setForm({ ...form, credit_days: e.target.value })} /></label>
              <label className="field"><span>Note on the invoice</span><input value={form.notes || ''} maxLength={1000} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
              <Facts items={[['Freight', moneyExact(taxable)], ['GST charged', moneyExact(gst)], ['Total', moneyExact(taxable + gst)]]} />
              {tooMany && <Notice tone="amber">One invoice holds up to 500 loads, and {chosen.length} are chosen. Use “Trips up to” to bill them in parts.</Notice>}
              <Button kind="primary" busy={busy} disabled={!chosen.length || tooMany} onClick={save}>Make invoice</Button>
            </div>
          </Panel>
        </div>
      ))}</Loaded>
    </Page>
  );
}
function InvoicePaper({ i }) {
  const s = i.seller; const b = i.buyer;
  return (
    <article className="paper">
      <div className="two"><div><h1>{s.name}</h1><p>{s.address}</p><p>{[s.phone, s.email].filter(Boolean).join(', ')}</p>{s.gstin && <p>GSTIN {s.gstin}</p>}{s.pan && <p>PAN {s.pan}</p>}</div><div style={{ textAlign: 'right' }}><h1>{i.gst_mode === 'none' ? 'Bill' : 'Tax invoice'}</h1><p><strong>{i.invoice_no}</strong></p><p>Date {fullDate(i.invoice_date)}</p><p>Due {fullDate(i.due_date)}</p>{i.status === 'cancelled' && <p className="void">Cancelled</p>}</div></div>
      <p style={{ marginTop: 16 }}><strong>Bill to: {b.name}</strong></p><p>{b.address}</p>{b.gstin && <p>GSTIN {b.gstin}</p>}{b.state_code && <p>Place of supply: state code {b.state_code}</p>}
      <table><thead><tr><th>No.</th><th>Date</th><th>LR</th><th>Truck</th><th>From, to</th><th className="num">Tons</th><th className="num">Rate</th><th className="num">Amount</th></tr></thead>
        <tbody>{i.lines.map((l) => <tr key={l.id}><td>{l.line_no}</td><td>{date(l.trip_date)}</td><td>{l.lr_number}</td><td>{l.vehicle_no}</td><td>{route(l.from_name, l.to_name)}</td><td className="num">{number(l.tons, 3)}</td><td className="num">{moneyExact(l.rate_per_ton)}</td><td className="num">{moneyExact(l.amount)}</td></tr>)}</tbody>
        <tfoot><tr><th colSpan={5}>Transport of goods by road, SAC {s.sac_code}</th><th className="num">{number(i.lines.reduce((t, l) => t + Number(l.tons), 0), 3)}</th><th /><th className="num">{moneyExact(i.taxable_amount)}</th></tr></tfoot></table>
      <table className="sum"><tbody><tr><td>Freight</td><td className="num">{moneyExact(i.taxable_amount)}</td></tr>{Number(i.cgst) > 0 && <><tr><td>CGST {i.gst_rate / 2}%</td><td className="num">{moneyExact(i.cgst)}</td></tr><tr><td>SGST {i.gst_rate / 2}%</td><td className="num">{moneyExact(i.sgst)}</td></tr></>}{Number(i.igst) > 0 && <tr><td>IGST {Number(i.gst_rate)}%</td><td className="num">{moneyExact(i.igst)}</td></tr>}<tr><th>Total</th><th className="num">{moneyExact(i.total_amount)}</th></tr></tbody></table>
      <p>{amountInWords(i.total_amount)}</p>
      <p style={{ marginTop: 8 }}>{i.gst_mode === 'rcm' ? `Tax is payable on reverse charge: Yes. GST at ${Number(i.gst_rate)}% is to be paid by the recipient.` : 'Tax is payable on reverse charge: No.'}</p>
      {i.notes && <p>{i.notes}</p>}
      <div className="two" style={{ marginTop: 34 }}><p style={{ whiteSpace: 'pre-line' }}>{s.footer}</p><p style={{ textAlign: 'right' }}>For {s.name}<br /><br /><br />Authorised signatory</p></div>
    </article>
  );
}
const noteNames = { credit: 'Credit note', debit: 'Debit note' };
/** The printed credit or debit note. Seller and party are read from the invoice, as they were on the day it was made. */
function NotePaper({ n, i }) {
  const s = i.seller; const b = i.buyer;
  return (
    <article className="paper">
      <div className="two"><div><h1>{s.name}</h1><p>{s.address}</p><p>{[s.phone, s.email].filter(Boolean).join(', ')}</p>{s.gstin && <p>GSTIN {s.gstin}</p>}{s.pan && <p>PAN {s.pan}</p>}</div><div style={{ textAlign: 'right' }}><h1>{noteNames[n.kind]}</h1><p><strong>{n.note_no}</strong></p><p>Date {fullDate(n.note_date)}</p></div></div>
      <p style={{ marginTop: 16 }}><strong>Bill to: {b.name}</strong></p><p>{b.address}</p>{b.gstin && <p>GSTIN {b.gstin}</p>}{b.state_code && <p>Place of supply: state code {b.state_code}</p>}
      <table><tbody><tr><th>For invoice</th><td>{i.invoice_no} of {fullDate(i.invoice_date)}</td></tr><tr><th>Reason</th><td>{n.reason}</td></tr><tr><th>Service</th><td>Transport of goods by road, SAC {s.sac_code}</td></tr></tbody></table>
      <table className="sum"><tbody><tr><td>{n.kind === 'credit' ? 'Taken off the freight' : 'Added to the freight'}</td><td className="num">{moneyExact(n.taxable_amount)}</td></tr>{Number(n.cgst) > 0 && <><tr><td>CGST {i.gst_rate / 2}%</td><td className="num">{moneyExact(n.cgst)}</td></tr><tr><td>SGST {i.gst_rate / 2}%</td><td className="num">{moneyExact(n.sgst)}</td></tr></>}{Number(n.igst) > 0 && <tr><td>IGST {Number(i.gst_rate)}%</td><td className="num">{moneyExact(n.igst)}</td></tr>}<tr><th>Total</th><th className="num">{moneyExact(n.total_amount)}</th></tr></tbody></table>
      <p>{amountInWords(n.total_amount)}</p>
      {i.gst_mode === 'rcm' && <p style={{ marginTop: 8 }}>Tax is payable on reverse charge: Yes. GST at {Number(i.gst_rate)}% is to be paid by the recipient.</p>}
      <p>{n.kind === 'credit' ? 'This amount is taken off what you owe on the invoice above.' : 'This amount is added to what you owe on the invoice above.'}</p>
      <p style={{ textAlign: 'right', marginTop: 34 }}>For {s.name}<br /><br /><br />Authorised signatory</p>
    </article>
  );
}
function NoteDetail({ id, noteId }) {
  const load = useLoad(`/invoices/${id}`);
  const sends = useLoad(`/papers/sent/${noteId}`);
  const [sending, setSending] = useState(false);
  const i = load.data;
  const n = i?.notes_made.find((x) => x.id === noteId);
  return (
    <div className="printing-paper"><Page back={['the invoice', `#/invoices/${id}`]} title={n ? n.note_no : 'Note'} note={i?.factory_name} actions={n && <><Button onClick={() => printPage()}>Print or save PDF</Button><Button kind="primary" onClick={() => setSending(true)}>Send</Button></>}>
      <Loaded load={load}>{() => (n ? <div className="stack"><SentLine sends={sends.data} /><NotePaper n={n} i={i} /></div> : <Empty>This note was not found on the invoice.</Empty>)}</Loaded>
      {sending && <SendDialog title={`Send the ${noteNames[n.kind].toLowerCase()}`} path={`/papers/note/${n.id}`} name={n.note_no.replaceAll('/', '-')} kind="credit_note" id={n.id} to={i.factory_name} phone={i.factory_phone}
        message={`Namaste, here is ${noteNames[n.kind].toLowerCase()} ${n.note_no} for ${moneyExact(n.total_amount)} against invoice ${i.invoice_no}. Reason: ${n.reason}.\n${i.seller.name}`} onClose={() => setSending(false)} onSent={() => { setSending(false); sends.reload(); }} />}
    </Page></div>
  );
}
function CorrectBill({ i, onClose, onSaved }) {
  const { toast } = useFeedback();
  const left = toPaisa(Number(i.taxable_amount) + i.notes_made.reduce((s, n) => s + (n.kind === 'credit' ? -1 : 1) * Number(n.taxable_amount), 0));
  const gst = (f) => { const a = Number(f.amount || 0); const rate = Number(i.gst_rate); return Number(i.cgst) > 0 ? toPaisa(a * rate / 200) * 2 : Number(i.igst) > 0 ? toPaisa(a * rate / 100) : 0; };
  return <FormDialog title="Correct this bill" note={`${i.invoice_no} stays as it is. A note with its own number corrects what the party owes.`} onClose={onClose} initial={{ kind: 'credit', note_date: today(), amount: '', reason: '' }} saveLabel="Make the note"
    fields={(f) => [{ name: 'kind', label: 'What is needed', type: 'select', options: [['credit', 'They were billed too much (credit note)'], ['debit', 'They were billed too little (debit note)']], wide: true },
      { name: 'amount', label: f.kind === 'credit' ? 'Take off, before GST' : 'Add, before GST', type: 'money', required: true, hint: Number(f.amount) > 0 && gst(f) > 0 ? `With GST ${moneyExact(Number(f.amount) + gst(f))}` : f.kind === 'credit' ? `Up to ${moneyExact(left)}` : undefined },
      { name: 'note_date', label: 'Date of the note', type: 'date', required: true }, { name: 'reason', label: 'Reason', required: true, wide: true, max: 300, placeholder: 'Rate typed wrong on LR 0012', hint: 'The party sees this on the note.' }]}
    onSave={async (f) => { const n = await api.post(`/invoices/${i.id}/notes`, f); toast(`${noteNames[n.kind]} ${n.note_no} made`); onSaved(n); }} />;
}
/** Says what will be missing before anything is downloaded, so the clerk can go and get it first. */
function WithSlips({ i, onClose, onSend }) {
  const load = useLoad(`/papers/bundle/${i.id}/check`);
  const { attempt } = useFeedback();
  const [busy, setBusy] = useState(false);
  const c = load.data;
  const big = c && tooBigForApp(c.size_bytes);
  const trips = (list, why) => <ul className="slip-list">{list.map((t, k) => <li key={t.file_id || k}><a href={`#/trips/${t.trip_id}`}>{t.lr_number || 'Trip'}</a><Plate small no={t.vehicle_no} /><span className="quiet">{date(t.trip_date)}</span>{why && <small>{t.label || t.file_name}: {t.reason}</small>}</li>)}</ul>;
  const get = async () => { setBusy(true); const done = await attempt(() => api.download(`/papers/bundle/${i.id}`, `${i.invoice_no.replaceAll('/', '-')} with slips.pdf`), 'Downloaded'); setBusy(false); if (done) onClose(); };
  return (
    <Dialog title="Invoice with all slips" note="One file: the invoice, then each trip in date order with its LR and slips." onClose={onClose} foot={c && <><Button onClick={onClose}>Close</Button><Button disabled={big || busy} onClick={onSend}>Send</Button><Button kind="primary" busy={busy} disabled={big} onClick={get}>{c.missing.length || c.cannot.length ? 'Download anyway' : 'Download'}</Button></>}>
      <Loaded load={load}>{() => <div className="stack">
        {big && <Notice tone="amber">This file is too big for the phone app. Download it on the office computer.</Notice>}
        {!c.missing.length && !c.cannot.length && <Notice tone="green">Every trip has its slip.</Notice>}
        <Facts items={[['Trips', c.trips], ['Slips found', c.slips], ['Trips without a slip', c.missing.length, c.missing.length ? 'red' : ''], ['Size, about', fileSize(c.size_bytes + 100000 + c.trips * 3000)]]} />
        {c.missing.length > 0 && <div><h3>No unloading slip</h3><p className="quiet">Open the trip and add the photo. If you download now, these are named on the page after the invoice.</p>{trips(c.missing)}</div>}
        {c.cannot.length > 0 && <div><h3>Slips that cannot be joined</h3>{trips(c.cannot, true)}</div>}
      </div>}</Loaded>
    </Dialog>
  );
}
function InvoiceDetail({ id }) {
  const load = useLoad(`/invoices/${id}`);
  const can = useCan();
  const { attempt, confirm } = useFeedback();
  const [open, setOpen] = useState('');
  const i = load.data;
  const shut = () => setOpen('');
  const after = () => { shut(); load.reload(); };
  const issued = i?.status === 'issued';
  const write = can('billing.write') && issued;
  const remind = i && `https://wa.me/${String(i.factory_phone || '').replace(/\D/g, '').replace(/^(\d{10})$/, '91$1')}?text=${encodeURIComponent(`Namaste, invoice ${i.invoice_no} of ${fullDate(i.invoice_date)} for ${moneyExact(i.total_amount)} has ${moneyExact(i.balance)} left to pay. ${i.days_overdue > 0 ? `It was due on ${fullDate(i.due_date)}. Please let us know when we can expect the payment.` : `It is due on ${fullDate(i.due_date)}.`}\n${i.seller.name}`)}`;
  const dispute = async () => {
    const note = await confirm({ title: `Is ${i.invoice_no} in dispute?`, body: 'It is left out of payment reminders until you clear it.', reason: 'What does the party say?', action: 'Mark as in dispute', cancel: 'Go back', danger: false });
    if (note && await attempt(() => api.patch(`/invoices/${id}/dispute`, { note }), 'Marked as in dispute')) load.reload();
  };
  const cancel = async () => { const reason = await confirm({ title: `Cancel invoice ${i.invoice_no}?`, body: 'Its trips can then be billed again. The number is kept and never reused. Any payment on it moves to the party’s other invoices. If the party has already booked this bill, correct it with a note instead.', reason: 'Why is it cancelled?', action: 'Cancel invoice', cancel: 'Keep invoice' }); if (reason && await attempt(() => api.post(`/invoices/${id}/cancel`, { reason }), 'Invoice cancelled')) load.reload(); };
  const credited = Number(i?.credited_amount || 0);
  const invoiceNo = i?.invoice_no.replaceAll('/', '-');
  return (
    <div className="printing-paper"><Page back={['invoices', '#/invoices']} title={i ? <>{i.invoice_no}<Tag value={i.payment_status} />{i.dispute_note && <Tag tone="amber">In dispute</Tag>}</> : 'Invoice'} note={i?.factory_name} actions={i && <>
      <MoreMenu>
        <Button kind="quiet" onClick={() => setOpen('slips')}>Download with slips</Button>
        {write && <Button kind="quiet" onClick={() => setOpen('correct')}>Correct this bill</Button>}
        {write && !i.dispute_note && <Button kind="quiet" onClick={dispute}>In dispute</Button>}
        {Number(i.balance) > 0 && !i.dispute_note && <a className="btn btn-quiet" href={remind} target="_blank" rel="noreferrer">Remind on WhatsApp</a>}
        {write && !i.notes_made.length && <Button kind="quiet" onClick={cancel}>Cancel invoice</Button>}
      </MoreMenu>
      {can('billing.write') && Number(i.balance) > 0 && <Button onClick={() => setOpen('pay')}>Record payment</Button>}<Button onClick={() => printPage()}>Print or save PDF</Button><Button kind="primary" onClick={() => setOpen('send')}>Send</Button></>}>
      <Loaded load={load}>{() => <div className="stack">{i.cancel_reason && <Notice>Cancelled: {i.cancel_reason}</Notice>}
        {i.dispute_note && <div className="no-print"><Notice tone="amber"><div className="actions" style={{ justifyContent: 'space-between' }}><span>In dispute: {i.dispute_note}</span>{write && <Button onClick={async () => { if (await attempt(() => api.patch(`/invoices/${id}/dispute`, { note: '' }), 'No longer in dispute')) load.reload(); }}>Settled</Button>}</div></Notice></div>}
        <SentLine sends={i.sends} />
        <div className="no-print"><Panel><Facts items={[['Total', moneyExact(i.total_amount)], credited !== 0 && [credited > 0 ? 'Taken off by notes' : 'Added by notes', moneyExact(Math.abs(credited))], ['Paid', moneyExact(i.paid_amount)], ['Left', moneyExact(i.balance), i.payment_status === 'overdue' ? 'red' : ''], ['Due', fullDate(i.due_date)], ...i.payments.map((p) => [`${{ receipt: 'Received', tds: 'TDS', shortage_deduction: 'Shortage' }[p.payment_type]}, ${date(p.payment_date)}`, moneyExact(p.amount)])]} /></Panel></div>
        {i.notes_made.length > 0 && <div className="no-print"><Panel flush title="Credit and debit notes"><Table rows={i.notes_made} onRow={(n) => go(`/invoices/${id}/notes/${n.id}`)} columns={[{ key: 'n', label: 'Note', main: true, render: (n) => <><strong>{n.note_no}</strong> <Tag tone={n.kind === 'credit' ? 'green' : 'amber'}>{noteNames[n.kind]}</Tag></> }, { key: 'd', label: 'Date', render: (n) => date(n.note_date) }, { key: 'r', label: 'Reason', render: (n) => n.reason }, { key: 'a', label: 'With GST', num: true, render: (n) => `${n.kind === 'credit' ? '−' : '+'}${moneyExact(n.total_amount)}` }]} /></Panel></div>}
        <InvoicePaper i={i} /></div>}</Loaded>
      {open === 'pay' && <PaymentForm party={{ id: i.factory_id }} invoice={i} onClose={shut} onSaved={after} />}
      {open === 'correct' && <CorrectBill i={i} onClose={shut} onSaved={after} />}
      {open === 'slips' && <WithSlips i={i} onClose={shut} onSend={() => setOpen('bundle')} />}
      {(open === 'send' || open === 'bundle') && <SendDialog title={open === 'send' ? 'Send the invoice' : 'Send the invoice with slips'} path={`/papers/${open === 'send' ? 'invoice' : 'bundle'}/${id}`} name={open === 'send' ? invoiceNo : `${invoiceNo} with slips`} kind={open === 'send' ? 'invoice' : 'bundle'} id={id} to={i.factory_name} phone={i.factory_phone}
        message={`Namaste, here is invoice ${i.invoice_no} of ${fullDate(i.invoice_date)} for ${moneyExact(i.total_amount)}${open === 'bundle' ? ', with the LRs and slips' : ''}. It is due on ${fullDate(i.due_date)}.\n${i.seller.name}`} onClose={shut} onSent={after} />}
    </Page></div>
  );
}
function InvoiceList() {
  const load = useLoad('/invoices');
  const can = useCan();
  const [tab, setTab] = useState('open');
  const [search, setSearch] = useState('');
  const open = (i) => i.status === 'issued' && Number(i.balance) > 0;
  const test = { open, overdue: (i) => i.payment_status === 'overdue', paid: (i) => i.payment_status === 'paid', all: () => true };
  const rows = (load.data || []).filter((i) => test[tab](i) && matches(search, i.invoice_no, i.factory_name));
  return (
    <Page title="Invoices" actions={can('billing.write') && <a className="btn btn-primary" href="#/invoices/new">New invoice</a>}>
      <Tabs value={tab} onChange={setTab} items={[['open', 'To be paid', load.data?.filter(open).length], ['overdue', 'Late', load.data?.filter(test.overdue).length], ['paid', 'Paid'], ['all', 'All']]} />
      <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Invoice number or party" /></div>
      <Loaded load={load}>{() => <Panel flush title={rows.length ? `${moneyShort(rows.reduce((s, i) => s + Number(i.balance), 0))} left to collect` : undefined}><Table rows={rows} onRow={(i) => go(`/invoices/${i.id}`)} tone={(i) => (i.payment_status === 'overdue' ? 'red' : '')} empty="No invoices here." columns={[{ key: 'n', label: 'Invoice', main: true, render: (i) => <><strong>{i.invoice_no}</strong> <Tag value={i.payment_status} />{i.dispute_note && <> <Tag tone="amber">In dispute</Tag></>}<small>{date(i.invoice_date)}, {i.line_count} loads</small></> }, { key: 'p', label: 'Party', render: (i) => i.factory_name }, { key: 'd', label: 'Due', render: (i) => <>{date(i.due_date)}{i.days_overdue > 0 && <small className="text-red">{i.days_overdue} days late</small>}</> }, { key: 't', label: 'Total', num: true, render: (i) => <>{money(i.total_amount)}{Number(i.credited_amount) !== 0 && <small>{Number(i.credited_amount) > 0 ? '−' : '+'}{money(Math.abs(i.credited_amount))} by note</small>}</> }, { key: 'b', label: 'Left', num: true, render: (i) => money(i.balance) }]} /></Panel>}</Loaded>
    </Page>
  );
}
export function Invoices({ parts }) { return parts[0] === 'new' ? <NewInvoice /> : parts[1] === 'notes' && parts[2] ? <NoteDetail key={parts[2]} id={parts[0]} noteId={parts[2]} /> : parts[0] ? <InvoiceDetail key={parts[0]} id={parts[0]} /> : <InvoiceList />; }

// ================================================================ payments received
export function PaymentForm({ party, invoice, onClose, onSaved }) {
  const can = useCan();
  const lists = useMasters('factories', can('bank.write') && 'banks');
  const { toast } = useFeedback();
  if (!lists) return null;
  return (
    <FormDialog title="Record a payment" note={invoice ? `For ${invoice.invoice_no}, ${moneyExact(invoice.balance)} left` : 'It pays off the party’s oldest invoices first.'} onClose={onClose} initial={{ payment_date: today(), factory_id: party?.id || '', mode: 'bank', amount: invoice ? invoice.balance : '' }}
      fields={(f) => [!party && { name: 'factory_id', label: 'Party', type: 'picker', required: true, options: nameOptions(lists.factories) }, { name: 'amount', label: 'Amount received', type: 'money' }, { name: 'payment_date', label: 'Received on', type: 'date', required: true },
        { name: 'tds_amount', label: 'TDS they deducted', type: 'money', hint: 'Counts as paid. Match it with their TDS certificate.' }, { name: 'shortage_amount', label: 'Cut for shortage', type: 'money', hint: Number(f.tds_amount) + Number(f.shortage_amount) > 0 ? `Clears ${moneyExact(Number(f.amount || 0) + Number(f.tds_amount || 0) + Number(f.shortage_amount || 0))} in all` : undefined },
        { name: 'mode', label: 'How', type: 'select', options: [['bank', 'Bank transfer'], ['upi', 'UPI'], ['cheque', 'Cheque'], ['cash', 'Cash']] }, can('bank.write') && f.mode !== 'cash' && { name: 'bank_account_id', label: 'Into account', type: 'select', blank: 'Not in the bank book', options: bankOptions(lists.banks) }, { name: 'reference_no', label: 'UTR or cheque number', hint: 'Helps match your bank statement' }, { name: 'narration', label: 'Note', wide: true }]}
      onSave={async (f) => { const total = Number(f.amount || 0) + Number(f.tds_amount || 0) + Number(f.shortage_amount || 0); await api.post('/payments', { ...f, bank_account_id: f.mode === 'cash' ? '' : f.bank_account_id, allocations: invoice ? [{ invoice_id: invoice.id, amount: Math.min(total, Number(invoice.balance)) }].filter((a) => a.amount > 0) : undefined }); toast('Payment recorded'); onSaved(); }} />
  );
}
const typeLabels = { receipt: 'Received', tds: 'TDS', shortage_deduction: 'Shortage' };
function Statement({ id }) {
  const [[from, to], setRange] = useState(() => presets()['This financial year']);
  const load = useLoad(`/payments/statement/${id}?from=${from}&to=${to}`);
  const settings = useLoad('/settings');
  const can = useCan();
  const [paying, setPaying] = useState(false);
  const [sending, setSending] = useState(false);
  const sends = useLoad(`/papers/sent/${id}`);
  const s = load.data;
  return (
    <div className="printing-paper"><Page back={['payments', '#/payments']} title={s?.party.name || 'Party account'} note={s && [s.party.phone, s.party.gstin].filter(Boolean).join(', ')} actions={<>{Number(s?.party.uninvoiced_freight) > 0 && can('billing.write') && <a className="btn btn-plain" href={`#/invoices/new?party=${id}`}>Bill {moneyShort(s.party.uninvoiced_freight)}</a>}{can('billing.write') && <Button onClick={() => setPaying(true)}>Record payment</Button>}<Button onClick={() => printPage()}>Print or save PDF</Button>{s && <Button kind="primary" onClick={() => setSending(true)}>Send</Button>}</>}>
      <div className="toolbar"><DateRange from={from} to={to} onChange={(a, b) => setRange([a, b])} /></div>
      {sends.data?.length > 0 && <div style={{ marginBottom: 12 }}><SentLine sends={sends.data} /></div>}
      <Loaded load={load}>{() => (
        <article className="paper"><div className="two"><div><h1>{settings.data?.company_name}</h1><p>{settings.data?.address}</p></div><div style={{ textAlign: 'right' }}><h1>Account statement</h1><p>{s.party.name}</p><p>{s.from ? `${fullDate(s.from)} to ${fullDate(s.to)}` : `Until ${fullDate(s.to)}`}</p></div></div>
          <table><thead><tr><th>Date</th><th>Details</th><th className="num">Billed</th><th className="num">Paid or cut</th><th className="num">Balance</th></tr></thead><tbody><tr><td /><td>Opening balance</td><td /><td /><td className="num">{moneyExact(s.opening)}</td></tr>{s.entries.map((e, n) => <tr key={n}><td>{fullDate(e.date)}</td><td>{e.detail}{e.note && <><br /><small>{e.note}</small></>}</td><td className="num">{Number(e.debit) ? moneyExact(e.debit) : ''}</td><td className="num">{Number(e.credit) ? moneyExact(e.credit) : ''}</td><td className="num">{moneyExact(e.balance)}</td></tr>)}</tbody><tfoot><tr><th colSpan={4}>{Number(s.closing) >= 0 ? 'To be paid' : 'Paid in advance'}</th><th className="num">{moneyExact(Math.abs(s.closing))}</th></tr></tfoot></table></article>
      )}</Loaded>
      {sending && <SendDialog title="Send the account statement" path={`/papers/statement/${id}?from=${from}&to=${to}`} name={`Statement ${s.party.name} ${s.to}`} kind="statement" id={id} to={s.party.name} phone={s.party.phone}
        message={`Namaste, here is your account statement ${s.from ? `from ${fullDate(s.from)} to` : 'until'} ${fullDate(s.to)}. ${Number(s.closing) >= 0 ? `${moneyExact(s.closing)} is to be paid.` : `You have paid ${moneyExact(-s.closing)} in advance.`}\n${settings.data?.company_name || ''}`} onClose={() => setSending(false)} onSent={() => { setSending(false); sends.reload(); }} />}
      {paying && <PaymentForm party={{ id }} onClose={() => setPaying(false)} onSaved={() => { setPaying(false); load.reload(); }} />}
    </Page></div>
  );
}
function PartyAccounts() {
  const load = useLoad('/payments/ledger');
  const age = useLoad('/payments/ageing');
  const [search, setSearch] = useState('');
  return (
    <div className="stack">
      <div className="toolbar" style={{ margin: 0 }}><SearchBox value={search} onChange={setSearch} placeholder="Party" /></div>
      <Loaded load={load}>{(rows) => <Panel flush><Table rows={rows.filter((r) => matches(search, r.factory_name) && (search || Number(r.total_billing) || Number(r.payments_received)))} rowKey={(r) => r.factory_id} onRow={(r) => go(`/payments/${r.factory_id}`)} empty="No billing yet." columns={[{ key: 'n', label: 'Party', render: (r) => <strong>{r.factory_name}</strong> }, { key: 'b', label: 'Freight and GST', num: true, render: (r) => money(r.total_billing) }, rows.some((r) => Number(r.credit_notes)) && { key: 'c', label: 'Credit notes', num: true, render: (r) => (Number(r.credit_notes) ? money(r.credit_notes) : '–') }, { key: 'd', label: 'TDS and shortage', num: true, render: (r) => money(Number(r.tds_deductions) + Number(r.shortage_deductions)) }, { key: 'r', label: 'Received', num: true, render: (r) => money(r.payments_received) }, { key: 'u', label: 'Not billed yet', num: true, render: (r) => money(r.uninvoiced_freight) }, { key: 'o', label: 'Late', num: true, render: (r) => <span className={Number(r.overdue_amount) ? 'text-red' : ''}>{money(r.overdue_amount)}</span> }, { key: 'p', label: 'They owe', num: true, render: (r) => <strong>{money(r.pending_balance)}</strong> }]} /></Panel>}</Loaded>
      {age.data?.length > 0 && <Panel flush title="How late are unpaid invoices?"><Table rows={age.data} rowKey={(r) => r.factory_id} columns={[{ key: 'n', label: 'Party', render: (r) => r.factory_name }, ...[['not_due', 'Not due yet'], ['d30', '1 to 30 days'], ['d60', '31 to 60'], ['d90', '61 to 90'], ['older', 'Over 90'], ['total', 'Total']].map(([k, label]) => ({ key: k, label, num: true, render: (r) => (Number(r[k]) ? <span className={['d60', 'd90', 'older'].includes(k) ? 'text-red' : ''}>{money(r[k])}</span> : '–') }))]} /></Panel>}
    </div>
  );
}
export function Payments({ parts }) {
  const load = useLoad(parts[0] ? null : '/payments');
  const can = useCan();
  const { attempt, confirm } = useFeedback();
  const [tab, setTab] = useState('parties');
  const [open, setOpen] = useState('');
  const [search, setSearch] = useState('');
  const [changes, setChanges] = useState(0);
  const reload = () => { setChanges((n) => n + 1); load.reload(); };
  if (parts[0]) return <Statement key={parts[0]} id={parts[0]} />;
  return (
    <Page title="Payments" actions={can('billing.write') && <><Button onClick={() => setOpen('shortage')}>Load shortage sheet</Button><Button kind="primary" onClick={() => setOpen('new')}>Record payment</Button></>}>
      <Tabs value={tab} onChange={setTab} items={[['parties', 'Party accounts'], ['received', 'Payments received']]} />
      {tab === 'parties' ? <PartyAccounts key={changes} /> : <><div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Party, reference or invoice" /></div><Loaded load={load}>{(rows) => <Panel flush><Table rows={rows.filter((p) => matches(search, p.factory_name, p.reference_no, p.invoice_nos, p.narration))} empty="No payments yet." columns={[{ key: 'd', label: 'Date', render: (p) => date(p.payment_date) }, { key: 'n', label: 'Party', main: true, render: (p) => <>{p.factory_name} <Tag tone={p.payment_type === 'receipt' ? 'green' : 'amber'}>{typeLabels[p.payment_type]}</Tag><small>{p.narration}</small></> }, { key: 'r', label: 'Reference', render: (p) => <>{p.reference_no || '–'}<small>{p.bank_account_name}</small></> }, { key: 'i', label: 'Paid off', render: (p) => <>{p.invoice_nos || '–'}{p.from_old_books ? <small>From the old books, kept off new invoices</small> : Number(p.on_account) > 0 && <small>{money(p.on_account)} not used yet</small>}</> }, { key: 'a', label: 'Amount', num: true, render: (p) => money(p.amount) }, can('billing.write') && { key: 'x', label: '', action: true, render: (p) => <div className="actions">{p.from_old_books && <Button kind="quiet" onClick={async () => { if (await confirm({ title: `Use this ${money(p.amount)} for invoices?`, body: `It came in before invoices were made here. Say yes only if ${p.factory_name} really paid this ahead. It then pays off their oldest invoices.`, action: 'Use it for invoices', danger: false }) && await attempt(() => api.post(`/payments/${p.id}/use`))) reload(); }}>Use for invoices</Button>}<Button kind="quiet" onClick={async () => { if (await confirm({ title: `Delete this payment from ${p.factory_name}?`, body: 'TDS and shortage recorded with it go too, and its bank entry.', action: 'Delete payment' }) && await attempt(() => api.del(`/payments/${p.id}`))) reload(); }}>Delete</Button></div> }]} /></Panel>}</Loaded></>}
      {open === 'new' && <PaymentForm onClose={() => setOpen('')} onSaved={() => { setOpen(''); reload(); }} />}
      {open === 'shortage' && <ImportDialog title="Load a shortage sheet" note="From the party’s weighbridge. Each LR’s received weight is saved, and any shortage is deducted at that trip’s rate." base="/payments/reconciliation/import" template={['/payments/reconciliation/template', 'shortage-template.xlsx']} onClose={() => setOpen('')} onDone={() => { setOpen(''); reload(); }} />}
    </Page>
  );
}

// ================================================================ hired trucks
function HirePayment({ owner, onClose, onSaved }) {
  const can = useCan();
  const lists = useMasters('vehicles', can('bank.write') && 'banks');
  const { toast } = useFeedback();
  if (!lists) return null;
  return <FormDialog title="Pay a truck owner" note={owner} onClose={onClose} initial={{ owner_name: owner || '', payment_date: today(), kind: 'payment', mode: 'bank' }} saveLabel="Record payment"
    fields={(f) => [!owner && { name: 'owner_name', label: 'Owner', type: 'select', required: true, blank: 'Choose', options: [...new Set(lists.vehicles.filter((v) => v.ownership === 'market').map((v) => v.owner_name || v.vehicle_no))].sort().map((n) => [n, n]) }, { name: 'kind', label: 'What is it', type: 'select', options: [['payment', 'Payment'], ['tds', 'TDS you held back'], ['deduction', 'Cut for shortage or damage']] }, { name: 'amount', label: 'Amount', type: 'money', required: true }, { name: 'payment_date', label: 'Date', type: 'date', required: true }, can('bank.write') && f.kind === 'payment' && { name: 'bank_account_id', label: 'Paid from', type: 'select', blank: 'Cash', options: bankOptions(lists.banks) }, { name: 'reference_no', label: 'Reference number' }, { name: 'notes', label: 'Notes', wide: true }]}
    onSave={async (f) => { await api.post('/hire/payments', f); toast('Recorded'); onSaved(); }} />;
}
function HireDetail({ owner }) {
  const load = useLoad(`/hire/statement?owner=${encodeURIComponent(owner)}`);
  const can = useCan();
  const { attempt, confirm } = useFeedback();
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const sends = useLoad(`/papers/sent/${encodeURIComponent(`hire:${owner}`)}`);
  const company = useLoad('/settings');
  const h = load.data;
  return (
    <Page back={['hired trucks', '#/hired']} title={h?.owner_name || owner} note={h?.owner_phone} actions={h && <>{can('billing.write') && <Button onClick={() => setOpen(true)}>Record payment</Button>}<Button kind="primary" onClick={() => setSending(true)}>Send account</Button></>}>
      <Loaded load={load}>{() => <div className="stack"><SentLine sends={sends.data} /><Panel><Facts items={[['Hire for trips', money(h.hire_total)], ['Paid', money(h.paid)], ['TDS held', money(h.tds)], ['Other cuts', money(h.deducted)], [Number(h.balance) < 0 ? 'Paid ahead' : 'You owe', money(Math.abs(h.balance)), Number(h.balance) > 0 ? 'red' : '']]} /></Panel><div className="cols cols-2"><Panel flush title="Trips"><Table rows={h.trips} onRow={(t) => go(`/trips/${t.id}`)} columns={[{ key: 'd', label: 'Date', render: (t) => <>{date(t.trip_date)}<small>{t.lr_number}</small></> }, { key: 'v', label: 'Truck', main: true, render: (t) => <Plate small no={t.vehicle_no} market /> }, { key: 'r', label: 'Route', render: (t) => route(t.mine_name, t.factory_name) }, { key: 'h', label: 'Hire', num: true, render: (t) => money(t.hire_charges) }]} /></Panel><Panel flush title="Payments"><Table rows={h.payments} empty="Nothing paid yet." columns={[{ key: 'd', label: 'Date', render: (p) => date(p.payment_date) }, { key: 'k', label: 'What', main: true, render: (p) => <>{{ payment: 'Payment', tds: 'TDS', deduction: 'Cut' }[p.kind]}<small>{[p.account_name, p.reference_no, p.notes].filter(Boolean).join(', ')}</small></> }, { key: 'a', label: 'Amount', num: true, render: (p) => money(p.amount) }, can('billing.write') && { key: 'x', label: '', action: true, render: (p) => <Button kind="quiet" onClick={async () => { if (await confirm({ title: `Delete ${money(p.amount)} paid on ${date(p.payment_date)}?`, action: 'Delete payment' }) && await attempt(() => api.del(`/hire/payments/${p.id}`))) load.reload(); }}>Delete</Button> }]} /></Panel></div></div>}</Loaded>
      {sending && <SendDialog title="Send the hire account" path={`/papers/hire?owner=${encodeURIComponent(h.owner_name)}`} name={`Hire ${h.owner_name} ${today()}`} kind="hire" id={h.owner_name} to={h.owner_name} phone={h.owner_phone}
        message={`Namaste, here is your truck hire account until ${fullDate(today())}. ${Number(h.balance) >= 0 ? `${moneyExact(h.balance)} is to be paid to you.` : `${moneyExact(-h.balance)} is paid ahead.`}\n${company.data?.company_name || ''}`} onClose={() => setSending(false)} onSent={() => { setSending(false); sends.reload(); }} />}
      {open && <HirePayment owner={h.owner_name} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); load.reload(); }} />}
    </Page>
  );
}
export function Hired({ parts }) {
  const load = useLoad(parts[0] ? null : '/hire');
  const can = useCan();
  const [open, setOpen] = useState(false);
  if (parts[0]) return <HireDetail key={parts[0]} owner={parts[0]} />;
  return (
    <Page title="Hired trucks" note="What you owe the owners of market trucks. It comes from the truck hire on each trip." actions={can('billing.write') && <Button kind="primary" onClick={() => setOpen(true)}>Record payment</Button>}>
      <Loaded load={load}>{(rows) => <Panel flush>{rows.length ? <Table rows={rows} onRow={(h) => go(`/hired/${encodeURIComponent(h.owner_name)}`)} columns={[{ key: 'n', label: 'Owner', render: (h) => <><strong>{h.owner_name}</strong><small>{h.owner_phone}</small></> }, { key: 't', label: 'Trips', num: true, render: (h) => h.trips }, { key: 'h', label: 'Hire', num: true, render: (h) => money(h.hire_total) }, { key: 'p', label: 'Paid and cut', num: true, render: (h) => money(Number(h.paid) + Number(h.tds) + Number(h.deducted)) }, { key: 'b', label: 'You owe', num: true, render: (h) => <strong>{money(h.balance)}</strong> }]} /> : <Empty>No hire recorded. Add a truck as “Hired from the market”, then fill in Truck hire on its trips.</Empty>}</Panel>}</Loaded>
      {open && <HirePayment onClose={() => setOpen(false)} onSaved={() => { setOpen(false); load.reload(); }} />}
    </Page>
  );
}
