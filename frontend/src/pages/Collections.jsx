import { MessageCircle, Phone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { date, dateTime, fullDate, money, moneyExact, moneyShort, today } from '../lib/format.js';
import { go, useCan, useLoad } from '../lib/hooks.js';
import { useMasters } from '../lib/masters.js';
import { copyText } from '../lib/phone.js';
import { Button, Dialog, Facts, FormDialog, Loaded, matches, Notice, Page, Panel, SearchBox, Table, Tabs, Tag, useFeedback } from '../ui.jsx';
import './money-pages.css';

const late = (i) => Number(i.days_overdue) > 0 && !i.dispute_note;
const slashDate = (iso) => String(iso).slice(0, 10).split('-').reverse().join('/');
const waNumber = (phone) => String(phone || '').replace(/\D/g, '').replace(/^0(\d{10})$/, '$1').replace(/^(\d{10})$/, '91$1');
const reminder = (list, party, us) => {
  const total = moneyExact(list.reduce((s, i) => s + Number(i.balance), 0));
  return {
    en: [`Namaste${party.contact_name ? ` ${party.contact_name}` : ''},`, '', `These bills to ${party.name} are past their due date:`, '', ...list.map((i, n) => `${n + 1}. ${i.invoice_no} of ${fullDate(i.invoice_date)}: ${moneyExact(i.balance)} left, ${i.days_overdue} ${Number(i.days_overdue) === 1 ? 'day' : 'days'} late`), '', `Total: ${total}`, '', 'Please tell us which day we can expect the payment.', '', 'Thank you,', us].join('\n'),
    hi: [`नमस्ते${party.contact_name ? ` ${party.contact_name}` : ''},`, '', `${party.name} के इन बिलों के भुगतान की तारीख निकल चुकी है:`, '', ...list.map((i, n) => `${n + 1}. बिल ${i.invoice_no}, तारीख ${slashDate(i.invoice_date)}: ${moneyExact(i.balance)} बाकी, ${i.days_overdue} दिन की देरी`), '', `कुल बाकी: ${total}`, '', 'कृपया बताएँ कि भुगतान किस दिन मिलेगा।', '', 'धन्यवाद,', us].join('\n')
  };
};

function MessageDialog({ party, onClose }) {
  const load = useLoad(`/collections/${party.id}`);
  const settings = useLoad('/settings');
  const { attempt } = useFeedback();
  const [language, setLanguage] = useState(() => { try { return localStorage.getItem('tms_reminder_language') || 'en'; } catch { return 'en'; } });
  const [text, setText] = useState(null);
  const ready = load.data && (settings.data || settings.error);
  useEffect(() => { if (ready && !text) setText(reminder(load.data.invoices.filter(late), party, settings.data?.company_name || '')); }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (v) => { setLanguage(v); try { localStorage.setItem('tms_reminder_language', v); } catch { /* private window */ } };
  const invoices = load.data?.invoices || [];
  const list = invoices.filter(late);
  const disputed = invoices.filter((i) => i.dispute_note);
  const number = waNumber(party.phone);
  return (
    <Dialog title={`Message to ${party.name}`} onClose={onClose} note={number ? `Goes to ${party.phone}. Nothing is sent until you press send in WhatsApp.` : 'No phone number is saved for this party. WhatsApp will ask whom to send it to.'}
      foot={list.length > 0 && text && <><Button onClick={() => attempt(() => copyText(text[language]), 'Message copied')}>Copy</Button><a className="btn btn-primary" target="_blank" rel="noreferrer" href={`https://wa.me/${number}?text=${encodeURIComponent(text[language])}`}><MessageCircle size={16} aria-hidden />Open WhatsApp</a></>}>
      <Loaded load={load}>{() => (list.length === 0 ? <p>No bill is late right now{disputed.length ? ', apart from the ones in dispute' : ''}, so there is nothing to remind them about.</p> : text && <>
        <Tabs value={language} onChange={choose} items={[['en', 'English'], ['hi', 'हिंदी']]} />
        <textarea rows={14} aria-label="Message" lang={language} value={text[language]} onChange={(e) => setText({ ...text, [language]: e.target.value })} />
      </>)}</Loaded>
      {disputed.length > 0 && <Notice tone="amber">Left out because they are in dispute: {disputed.map((i) => `${i.invoice_no} (${money(i.balance)})`).join(', ')}. The message does not mention them.</Notice>}
    </Dialog>
  );
}
function TalkForm({ party, onClose, onSaved }) {
  const { toast } = useFeedback();
  return <FormDialog title="Write down the talk" note={party.name} saveLabel="Save talk" onClose={onClose} initial={{}}
    fields={(f) => [{ name: 'note', label: 'What they said', type: 'textarea', wide: true, required: true, max: 1000, placeholder: 'Spoke to accounts. Cheque will be signed on Friday.' },
      { name: 'promised_amount', label: 'Amount promised', type: 'money', hint: 'Leave empty if they named only a day' }, { name: 'promised_on', label: 'Promised for', type: 'date', required: Number(f.promised_amount) > 0 },
      { name: 'next_on', label: 'Call again on', type: 'date', required: !f.promised_on, hint: f.promised_on && !f.next_on ? `Left empty, it becomes ${date(f.promised_on)}` : undefined }]}
    onSave={async (f) => {
      if (f.next_on && f.next_on < today()) throw Object.assign(new Error('The next call must be today or later'), { fields: { next_on: 'Choose today or later' } });
      await api.post(`/collections/${party.id}`, f); toast('Talk saved'); onSaved();
    }} />;
}
const Call = ({ phone, primary }) => (phone ? <a className={`btn btn-${primary ? 'primary' : 'plain'}`} href={`tel:${String(phone).replace(/[^\d+]/g, '')}`}><Phone size={16} aria-hidden />Call</a> : null);
const promise = (p) => (p.promised_on ? <>{p.promised_amount ? money(p.promised_amount) : 'Payment'} by {date(p.promised_on)}</> : null);
const State = ({ p }) => (p.kept ? <Tag tone="green">Paid as promised</Tag> : p.broken ? <Tag tone="red">Promise broken</Tag> : p.due_today ? <Tag tone="amber">Promised today</Tag> : null);
const callNow = (p) => !(p.kept && Number(p.late) <= 0) && (p.broken || p.due_today || !p.next_on || p.next_on <= today());

function Detail({ id }) {
  const load = useLoad(`/collections/${id}`);
  const all = useLoad('/collections');
  const names = useMasters('factories');
  const can = useCan();
  const [open, setOpen] = useState('');
  const party = all.data?.find((p) => p.id === id) || names?.factories.find((p) => p.id === id);
  const write = can('billing.write');
  const sum = (rows) => rows.reduce((s, i) => s + Number(i.balance), 0);
  return (
    <Page back={['follow-up', '#/collections']} title={party ? <>{party.name}<State p={party} /></> : 'Follow-up'} note={party && [party.contact_name, party.phone || 'No phone number saved'].filter(Boolean).join(', ')}
      actions={party && <><a className="btn btn-plain" href={`#/payments/${id}`}>Account</a><Button icon={MessageCircle} onClick={() => setOpen('message')}>WhatsApp</Button><Call phone={party.phone} primary={!write} />{write && <Button kind="primary" onClick={() => setOpen('talk')}>Write down a talk</Button>}</>}>
      <Loaded load={load}>{(d) => { const overdue = d.invoices.filter(late); const disputed = d.invoices.filter((i) => i.dispute_note); return (
        <div className="stack">
          {party?.broken && <Notice>They promised {promise(party)}. Since then {Number(party.paid_since) > 0 ? `only ${money(party.paid_since)} has come` : 'nothing has come'}.</Notice>}
          <Panel><Facts items={[['Late', money(sum(overdue)), overdue.length ? 'red' : ''], ['Oldest', overdue.length ? `${Math.max(...overdue.map((i) => Number(i.days_overdue)))} days late` : 'Nothing late'], ['Billed and not paid', money(sum(d.invoices))], disputed.length > 0 && ['In dispute', money(sum(disputed))], ['Promised', party && promise(party)], ['Next call', party?.next_on ? <span className={party.next_on < today() ? 'text-red' : ''}>{date(party.next_on)}</span> : 'No day set']]} /></Panel>
          <div className="cols cols-2">
            <Panel title="Talks" flush>{d.notes.length === 0 ? <div className="empty"><p>No talks written down yet. After each call, note what they said and when to call next.</p></div> : <ul className="talks">{d.notes.map((n) => <li key={n.id}><p>{n.note}</p>{n.promised_on && <p><strong>Promised {n.promised_amount ? money(n.promised_amount) : 'payment'} by {date(n.promised_on)}</strong></p>}<small>{[dateTime(n.created_at), n.by_name, n.next_on && `next call ${date(n.next_on)}`].filter(Boolean).join(', ')}</small></li>)}</ul>}</Panel>
            <Panel title="Unpaid bills" flush><Table rows={d.invoices} onRow={(i) => go(`/invoices/${i.id}`)} tone={(i) => (late(i) ? 'red' : '')} empty="Every bill is paid." columns={[{ key: 'n', label: 'Invoice', main: true, render: (i) => <><strong>{i.invoice_no}</strong><small>{date(i.invoice_date)}</small></> }, { key: 'd', label: 'Due', render: (i) => <>{date(i.due_date)}{i.dispute_note ? <small className="text-amber">In dispute: {i.dispute_note}</small> : late(i) && <small className="text-red">{i.days_overdue} days late</small>}</> }, { key: 'b', label: 'Left', num: true, render: (i) => money(i.balance) }]} /></Panel>
          </div>
        </div>); }}</Loaded>
      {open === 'message' && <MessageDialog party={party} onClose={() => setOpen('')} />}
      {open === 'talk' && <TalkForm party={party} onClose={() => setOpen('')} onSaved={() => { setOpen(''); load.reload(); all.reload(); }} />}
    </Page>
  );
}
function List() {
  const load = useLoad('/collections');
  const can = useCan();
  const [tab, setTab] = useState('all');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(null);
  const all = load.data || [];
  const test = { all: () => true, call: callNow, broken: (p) => p.broken };
  const total = all.reduce((s, p) => s + Number(p.late), 0);
  return (
    <Page title="Follow-up" note={load.data && (total ? `${moneyShort(total)} is late${all.some((p) => Number(p.disputed) > 0) ? `, and ${moneyShort(all.reduce((s, p) => s + Number(p.disputed), 0))} more is in dispute` : ''}. Broken promises come first.` : undefined)}>
      <Tabs value={tab} onChange={setTab} items={[['all', 'All', all.length], ['call', 'Call today', all.filter(callNow).length], ['broken', 'Broken promises', all.filter((p) => p.broken).length]]} />
      {all.length > 6 && <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder="Party or phone" /></div>}
      <Loaded load={load}>{(rows) => <Panel flush><Table rows={rows.filter((p) => test[tab](p) && matches(search, p.name, p.phone, p.contact_name))} onRow={(p) => go(`/collections/${p.id}`)} tone={(p) => (p.broken ? 'red' : p.due_today ? 'amber' : '')}
        empty={tab === 'broken' ? 'No promise is broken.' : tab === 'call' ? 'Nobody to call today.' : 'Nobody is late. A party appears here when a bill passes its due date.'} columns={[
          { key: 'n', label: 'Party', main: true, render: (p) => <><strong>{p.name}</strong> <State p={p} /><small>{[p.contact_name, p.phone].filter(Boolean).join(', ')}</small></> },
          { key: 'l', label: 'Late', num: true, render: (p) => <><strong>{money(p.late)}</strong><small>{p.oldest_days > 0 ? `${p.oldest_days} days, ${p.invoices} ${p.invoices === 1 ? 'bill' : 'bills'}` : 'nothing late'}</small>{Number(p.disputed) > 0 && <small className="text-amber">{money(p.disputed)} in dispute</small>}</> },
          { key: 'p', label: 'Promised', render: (p) => <>{promise(p) || '–'}{p.broken && <small className="text-red">{Number(p.paid_since) > 0 ? `only ${money(p.paid_since)} came` : 'nothing came'}</small>}</> },
          { key: 'x', label: 'Next call', render: (p) => (p.next_on ? <span className={p.next_on < today() ? 'text-red' : ''}>{p.next_on === today() ? 'Today' : date(p.next_on)}</span> : <span className="text-amber">No day set</span>) },
          { key: 't', label: 'Last talk', render: (p) => (p.note ? <span className="talk-last">{p.note}<small>{[dateTime(p.noted_at), p.by_name].filter(Boolean).join(', ')}</small></span> : 'None yet') },
          { key: 'a', label: '', action: true, render: (p) => <div className="actions row-actions"><Call phone={p.phone} /><Button icon={MessageCircle} aria-label={`WhatsApp message to ${p.name}`} onClick={() => setOpen({ kind: 'message', party: p })}>WhatsApp</Button>{can('billing.write') && <Button onClick={() => setOpen({ kind: 'talk', party: p })}>Note</Button>}</div> }]} /></Panel>}</Loaded>
      {open?.kind === 'message' && <MessageDialog party={open.party} onClose={() => setOpen(null)} />}
      {open?.kind === 'talk' && <TalkForm party={open.party} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); load.reload(); }} />}
    </Page>
  );
}
export default function Collections({ parts }) { return parts[0] ? <Detail key={parts[0]} id={parts[0]} /> : <List />; }
