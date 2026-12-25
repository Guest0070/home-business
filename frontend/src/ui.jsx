import { AlertTriangle, ChevronDown, FileText, Paperclip, Search, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { api, shrinkPhoto } from './lib/api.js';
import { forgetForm, formKey, keepForm, readForm } from './lib/drafts.js';
import { Session } from './lib/hooks.js';
import { inApp, saveFile } from './lib/phone.js';
import { stages, today, words } from './lib/format.js';
import { Tick, useMarker } from './motion.jsx';

// ---------------------------------------------------------------- number plate
/** Trucks always appear as their number plate, so the eye finds them on any screen. */
export function Plate({ no, id, small, market }) {
  const match = String(no || '').match(/^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/);
  const inner = <>{match ? <>{match[1]}{match[2]} <b>{match[3]} {match[4]}</b></> : no || 'No truck'}</>;
  const className = `plate${small ? ' plate-small' : ''}${market ? ' plate-market' : ''}`;
  return id ? <a className={className} href={`#/trucks/${id}`} title={market ? 'Hired truck' : undefined}>{inner}</a> : <span className={className} title={market ? 'Hired truck' : undefined}>{inner}</span>;
}

const tones = {
  planned: 'grey', loading: 'amber', in_transit: 'blue', delivered: 'green', closed: 'grey', cancelled: 'red', available: 'green', standby: 'grey', on_trip: 'blue', repair: 'red', on_duty: 'blue', vacation: 'amber', inactive: 'grey',
  paid: 'green', unpaid: 'grey', part_paid: 'amber', overdue: 'red', pending: 'amber', contested: 'grey', waived: 'grey', due: 'grey', skipped: 'grey', due_soon: 'amber', ok: 'green', completed: 'green', open: 'blue', on_track: 'green', behind: 'amber', expired: 'red', urgent: 'red', high: 'amber'
};
const labels = { ...stages, on_trip: 'On a trip', repair: 'In workshop', available: 'Free', vacation: 'On leave', part_paid: 'Part paid', ok: 'Valid', due_soon: 'Expiring' };
export const Tag = ({ value, children, tone }) => <span className={`tag tag-${tone || tones[value] || 'grey'}`}>{children || labels[value] || words(value)}</span>;

// ---------------------------------------------------------------- basics
export function Button({ kind = 'plain', busy, icon: Icon, children, className = '', ...rest }) {
  return <button type="button" {...rest} className={`btn btn-${kind} ${className}`} disabled={busy || rest.disabled}>{Icon && <Icon size={16} aria-hidden />}{busy ? <><i className="spin" aria-hidden />Working…</> : children}</button>;
}
/** Less-used actions, tucked behind one button. */
export function MoreMenu({ children, label = 'More' }) {
  const ref = useRef(null);
  useEffect(() => { const shut = (e) => { if (!ref.current?.contains(e.target)) ref.current?.removeAttribute('open'); }; document.addEventListener('pointerdown', shut); return () => document.removeEventListener('pointerdown', shut); }, []);
  return <details className="menu" ref={ref} onKeyDown={(e) => { if (e.key === 'Escape') { ref.current.removeAttribute('open'); ref.current.querySelector('summary').focus(); } }}><summary className="btn btn-plain">{label}<ChevronDown size={15} aria-hidden /></summary><div onClick={() => ref.current.removeAttribute('open')}>{children}</div></details>;
}
export const Notice = ({ tone = 'red', children }) => (children ? <div className={`notice notice-${tone}`} role={tone === 'red' ? 'alert' : 'status'}>{children}</div> : null);
export function Panel({ title, note, actions, children, flush, className = '' }) {
  return (
    <section className={`panel ${className}`}>
      {(title || actions) && <header className="panel-head"><div><h2>{title}</h2>{note && <p>{note}</p>}</div>{actions && <div className="actions">{actions}</div>}</header>}
      <div className={flush ? 'panel-flush' : 'panel-body'}>{children}</div>
    </section>
  );
}
export function Page({ title, note, actions, children, back }) {
  useEffect(() => { document.title = `${typeof title === 'string' ? title : 'Trip'} · Coal TMS`; }, [title]);
  return (
    <>
      <header className="page-head">
        <div>{back && <a className="back" href={back[1]}>Back to {back[0]}</a>}<h1>{title}</h1>{note && <p>{note}</p>}</div>
        {actions && <div className="actions no-print">{actions}</div>}
      </header>
      {children}
    </>
  );
}
export const Empty = ({ children, action }) => <div className="empty"><p>{children}</p>{action}</div>;
/** Shows an error, a first-load placeholder, or the content. */
export function Loaded({ load, children }) {
  if (load.data) return <>{load.error && <Notice>{load.error.message}</Notice>}{children(load.data)}</>;
  if (load.error) return <div className="empty"><p>{load.error.message}</p><Button onClick={load.reload}>Try again</Button></div>;
  return <div className="skeleton" aria-label="Loading"><i /><i /><i /></div>;
}
export function Tabs({ items, value, onChange }) {
  const ref = useMarker('[aria-selected="true"]', value);
  useEffect(() => { const row = ref.current; const tab = row?.querySelector('[aria-selected="true"]'); if (tab && (tab.offsetLeft + tab.offsetWidth > row.scrollLeft + row.clientWidth || tab.offsetLeft < row.scrollLeft)) row.scrollLeft = tab.offsetLeft - 16; }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="tabs no-print" role="tablist" ref={ref}>{items.filter(Boolean).map(([id, label, count]) => <button key={id} type="button" role="tab" aria-selected={id === value} onClick={() => onChange(id)}>{label}{count ? <em>{count}</em> : null}</button>)}</div>;
}
export const Facts = ({ items }) => <dl className="facts">{items.filter(Boolean).map(([label, value, tone]) => <div key={label}><dt>{label}</dt><dd className={tone ? `text-${tone}` : ''}>{value ?? '–'}</dd></div>)}</dl>;

// ---------------------------------------------------------------- table
/** columns: { key, label, render, num, main, hide }. On a phone each row becomes a card led by the `main` column. */
export function Table({ columns, rows, onRow, empty = 'Nothing here yet.', rowKey = (r, i) => r.id || i, foot, tone, max = 200 }) {
  const [shown, setShown] = useState(max);
  const cols = columns.filter(Boolean);
  if (!rows.length) return <Empty>{empty}</Empty>;
  const cell = (c, row) => (c.render ? c.render(row) : row[c.key] ?? '–');
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr>{cols.map((c) => <th key={c.key} className={c.num ? 'num' : ''}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.slice(0, shown).map((row, i) => (
            <tr key={rowKey(row, i)} className={`${onRow ? 'clickable' : ''} ${tone?.(row) ? `row-${tone(row)}` : ''}`}
              onClick={onRow ? (e) => { if (!e.target.closest('a, button, input, select, label')) onRow(row); } : undefined}>
              {cols.map((c, at) => (
                <td key={c.key} data-label={c.label} className={`${c.num ? 'num' : ''} ${c.main || (at === 0 && !cols.some((x) => x.main)) ? 'main' : ''} ${c.action ? 'action' : ''}`}>
                  {onRow && at === 0 ? <button type="button" className="row-open" onClick={() => onRow(row)}>{cell(c, row)}</button> : cell(c, row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {foot && <tfoot><tr>{cols.map((c) => <td key={c.key} data-label={c.label} className={c.num ? 'num' : ''}>{foot[c.key]}</td>)}</tr></tfoot>}
      </table>
      {rows.length > shown && <div className="more"><Button onClick={() => setShown(shown + max)}>Show {Math.min(max, rows.length - shown)} more of {rows.length}</Button></div>}
    </div>
  );
}
export function SearchBox({ value, onChange, placeholder = 'Search' }) {
  return <label className="search"><Search size={16} aria-hidden /><input type="search" value={value} placeholder={placeholder} aria-label={placeholder} onChange={(e) => onChange(e.target.value)} /></label>;
}
export const matches = (text, ...values) => !text.trim() || values.join(' ').toLowerCase().replace(/\s+/g, ' ').includes(text.trim().toLowerCase()) || values.join('').toLowerCase().replace(/\s+/g, '').includes(text.toLowerCase().replace(/\s+/g, ''));

// ---------------------------------------------------------------- dialogs
/** `locked` keeps a window open until its own button is pressed, for things that are shown only once. */
export function Dialog({ title, note, onClose, children, wide, foot, locked }) {
  const ref = useRef(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = locked ? () => {} : onClose;
  useEffect(() => {
    const node = ref.current;
    const before = document.activeElement;
    if (!node.open) node.showModal();
    const cancel = (e) => { e.preventDefault(); close.current(); };
    node.addEventListener('cancel', cancel);
    return () => { node.removeEventListener('cancel', cancel); node.close(); if (before?.isConnected && before !== document.body) before.focus({ preventScroll: true }); };
  }, []);
  return (
    <dialog ref={ref} className={`dialog${wide ? ' dialog-wide' : ''}`} aria-labelledby={titleId}>
      <header><div><h2 id={titleId}>{title}</h2>{note && <p>{note}</p>}</div>{!locked && <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><X size={20} /></button>}</header>
      <div className="dialog-body">{children}</div>
      {foot && <footer>{foot}</footer>}
    </dialog>
  );
}

function Toast({ toast, old, onDone }) {
  const [leaving, setLeaving] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => { const t = setTimeout(() => setLeaving(true), toast.tone === 'red' ? 8000 : 3500); return () => clearTimeout(t); }, [toast.tone]);
  useEffect(() => { if (!leaving) return undefined; const t = setTimeout(() => done.current(), 180); return () => clearTimeout(t); }, [leaving]);
  return <div className={`toast toast-${toast.tone}${old ? ' old' : ''}${leaving ? ' leaving' : ''}`} role="status">{toast.tone === 'green' && <Tick />}{toast.message}<button type="button" aria-label="Dismiss" onClick={() => setLeaving(true)}><X size={16} /></button></div>;
}
/** An open form covers the whole page, so messages are lifted above it, newest last. */
function Toasts({ list, onDone }) {
  const ref = useRef(null);
  const newest = list[list.length - 1].id;
  useEffect(() => { const node = ref.current; if (!node.showPopover) return; if (node.matches(':popover-open')) node.hidePopover(); node.showPopover(); }, [newest]);
  return <div ref={ref} className="toasts" popover="manual">{list.map((t) => <Toast key={t.id} toast={t} old={t.id !== newest} onDone={() => onDone(t.id)} />)}</div>;
}

const Feedback = createContext(null);
export const useFeedback = () => useContext(Feedback);
/** toast('Saved') and await confirm({ title, action }) for the whole app. */
export function FeedbackProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const [ask, setAsk] = useState(null);
  const [text, setText] = useState('');
  const show = useCallback((message, tone = 'green') => setToasts((list) => [...list.filter((t) => t.message !== message).slice(-3), { message, tone, id: Math.random() }]), []);
  const confirm = useCallback((options) => new Promise((resolve) => { setText(''); setAsk({ ...options, resolve }); }), []);
  /** Runs something that can fail, then says what happened. Returns undefined when it failed. */
  const attempt = useCallback(async (work, success) => {
    try {
      const result = await work();
      const message = typeof success === 'function' ? success(result) : success ?? result?.message;
      if (message) show(message);
      return result ?? true;
    } catch (error) {
      show(error.message, 'red');
      return undefined;
    }
  }, [show]);
  const value = useMemo(() => ({ toast: show, confirm, attempt }), [show, confirm, attempt]);
  const answer = (result) => { ask.resolve(result); setAsk(null); };
  return (
    <Feedback.Provider value={value}>
      {children}
      {ask && (
        <Dialog title={ask.title} onClose={() => answer(false)} foot={<><Button onClick={() => answer(false)}>{ask.cancel || 'Go back'}</Button><Button kind={ask.danger === false ? 'primary' : 'danger'} disabled={ask.reason && text.trim().length < 3} onClick={() => answer(ask.reason ? text.trim() : true)}>{ask.action}</Button></>}>
          {ask.body && <p>{ask.body}</p>}
          {ask.reason && <label className="field"><span>{ask.reason}</span><input autoFocus value={text} maxLength={300} onChange={(e) => setText(e.target.value)} /></label>}
        </Dialog>
      )}
      {toasts.length > 0 && <Toasts list={toasts} onDone={(id) => setToasts((all) => all.filter((t) => t.id !== id))} />}
    </Feedback.Provider>
  );
}

// ---------------------------------------------------------------- choosing from a list
/** Type to find. options: [{ id, label, hint, tone, disabled }] */
export function Picker({ options, value, onChange, placeholder = 'Type to search', id, custom, invalid }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const [missed, setMissed] = useState('');
  const listId = useId();
  const box = useRef(null);
  const chosen = options.find((o) => o.id === value);
  const found = useMemo(() => options.filter((o) => matches(text, o.label, o.hint || '')).slice(0, 60), [options, text]);
  const choose = (option) => { if (option?.disabled) return; onChange(option?.id || '', option); setText(''); setOpen(false); };
  useEffect(() => { box.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }); }, [active, open]);
  const showing = open ? text : (chosen?.label || (custom && typeof custom.value === 'string' ? custom.value : ''));
  return (
    <div className="picker" ref={box} data-missed={missed || undefined} onBlur={(e) => {
      if (box.current.contains(e.relatedTarget)) return;
      if (open && text.trim()) {
        const exact = found.find((o) => o.label.toLowerCase().replace(/\s/g, '') === text.toLowerCase().replace(/\s/g, ''));
        if (exact) choose(exact); else if (custom) custom.onChange(text.trim()); else if (found.length === 1) choose(found[0]);
        else setMissed(text.trim());
      }
      setOpen(false); setText('');
    }}>
      <input id={id} role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-invalid={invalid || undefined} autoComplete="off" placeholder={open && chosen ? chosen.label : placeholder} value={showing}
        onFocus={() => { setOpen(true); setActive(0); setMissed(''); }} onClick={() => setOpen(true)}
        onChange={(e) => { setText(e.target.value); setOpen(true); setActive(0); if (!e.target.value && !open) onChange('', null); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, found.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === 'Enter' && open) { e.preventDefault(); if (found[active]) choose(found[active]); else if (custom && text.trim()) { custom.onChange(text.trim()); setOpen(false); } }
          else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
        }} />
      {value && !open ? <button type="button" className="picker-clear" aria-label="Clear" onClick={() => choose(null)}><X size={15} /></button> : <ChevronDown className="picker-arrow" size={16} aria-hidden />}
      {missed && !open && <small className="text-red">“{missed}” is not in the list. Choose one, or leave this empty.</small>}
      {open && (
        <ul id={listId} role="listbox">
          {found.map((o, i) => <li key={o.id} role="option" aria-selected={o.id === value} aria-disabled={o.disabled || undefined} data-active={i === active} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); choose(o); }}><span>{o.label}</span>{o.hint && <small className={o.tone ? `text-${o.tone}` : ''}>{o.hint}</small>}</li>)}
          {!found.length && <li className="none">{custom && text.trim() ? `${custom.label} “${text.trim()}”` : 'No match'}</li>}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- forms
/** ₹1,500/- or १५०० from a message or bill, as a number the field accepts. Blank when it is not a number. */
const plainNumber = (text) => { const t = text.replace(/[०-९]/g, (d) => '०१२३४५६७८९'.indexOf(d)).replace(/₹|rs\.?|inr|[,\s]|\/-?$/gi, ''); return /^\d+(\.\d+)?$/.test(t) ? t : ''; };
/** One field from a description: { name, label, type, options, hint, required, wide, ... } */
export function Field({ field, value, onChange, error, form }) {
  const id = useId();
  const { type = 'text', label, hint } = field;
  const note = typeof hint === 'function' ? hint(form) : hint;
  const common = { id, value: value ?? '', 'aria-invalid': error ? true : undefined, 'aria-describedby': note || error ? `${id}-note` : undefined, required: field.required, placeholder: field.placeholder, disabled: field.disabled };
  let control;
  if (type === 'check') {
    return <label className={`check${field.wide === false ? '' : ' wide'}`}><input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} /><span>{label}{note && <small>{note}</small>}</span></label>;
  }
  if (type === 'select') {
    control = <select {...common} onChange={(e) => onChange(e.target.value)}>{field.blank !== undefined && <option value="">{field.blank}</option>}{field.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
  } else if (type === 'picker') {
    control = <Picker id={id} options={field.options || []} value={value} placeholder={field.placeholder} custom={field.custom && { ...field.custom(form), onChange: (name) => onChange('', { custom: name }) }} invalid={Boolean(error)} onChange={(v, option) => onChange(v, option)} />;
  } else if (type === 'textarea') control = <textarea rows={3} {...common} onChange={(e) => onChange(e.target.value)} />;
  else if (type === 'number' || type === 'money') {
    control = <div className={type === 'money' ? 'with-unit' : undefined}>{type === 'money' && <i aria-hidden>₹</i>}<input {...common} type="number" inputMode="decimal" step="any" min={field.min ?? 0} data-name={field.name} onWheel={(e) => e.currentTarget.blur()} onChange={(e) => onChange(e.target.value)} onPaste={(e) => { const n = plainNumber(e.clipboardData.getData('text/plain')); if (n) { e.preventDefault(); onChange(n); } }} /></div>;
  } else control = <input {...common} type={type} data-name={field.name} maxLength={field.max || 500} autoComplete={field.autoComplete || 'off'} onChange={(e) => onChange(field.upper ? e.target.value.toUpperCase() : e.target.value)} />;
  return (
    <div className={`field${field.wide ? ' wide' : ''}${error ? ' field-bad' : ''}`}>
      <label htmlFor={id}>{label}{!field.required && field.optional !== false && type !== 'select' ? <small> optional</small> : null}</label>
      {control}
      {(error || note) && <small id={`${id}-note`} className={error ? 'text-red' : ''}>{error || note}</small>}
    </div>
  );
}

const readDraft = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
/**
 * A form in a dialog. `fields` may be a list or a function of the current values.
 * onSave gets the values and may throw: messages land beside the right field.
 */
export function FormDialog({ title, note, fields, initial = {}, onSave, onClose, saveLabel = 'Save', wide, draftKey, children, onChange }) {
  const user = useContext(Session)?.user;
  const [start] = useState(initial);
  const [auto] = useState(() => (draftKey ? null : formKey(user?.id, window.location.hash.split('?')[0], title, note ?? '', initial)));
  const [draft] = useState(() => (draftKey ? readDraft(draftKey) : readForm(auto)));
  const secret = useRef([]);
  const [form, setForm] = useState({ ...initial, ...draft });
  const [errors, setErrors] = useState({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(Boolean(draft));
  const { confirm } = useFeedback();
  const formId = useId();
  const set = useCallback((patch) => {
    setDirty(true);
    setProblem('');
    setForm((f) => { const next = { ...f, ...(typeof patch === 'function' ? patch(f) : patch) }; return onChange ? { ...next, ...onChange(next, f) } : next; });
  }, [onChange]);
  useEffect(() => { if (draftKey && dirty) try { localStorage.setItem(draftKey, JSON.stringify(form)); } catch { /* storage full */ } }, [draftKey, dirty, form]);
  useEffect(() => { if (auto && dirty) keepForm(auto, start, form, secret.current); }, [auto, dirty, form, start]);
  const forget = () => { forgetForm(auto); if (draftKey) try { localStorage.removeItem(draftKey); } catch { /* nothing to clear */ } };
  const list = (typeof fields === 'function' ? fields(form) : fields).filter(Boolean);
  secret.current = list.filter((x) => x.type === 'password').map((x) => x.name);
  const leave = async () => {
    if (busy) return; // wait for the answer, so a failed save is never missed
    if (dirty && !(await confirm({ title: 'Leave without saving?', body: draftKey ? 'What you typed stays here for next time.' : 'What you typed will be lost.', action: 'Leave', cancel: 'Keep editing' }))) return;
    if (!draftKey) forgetForm(auto);
    onClose();
  };
  const submit = async (event) => {
    event.preventDefault();
    const missing = Object.fromEntries(list.filter((x) => x.required && (form[x.name] === '' || form[x.name] === undefined || form[x.name] === null) && !x.custom?.(form)?.value).map((x) => [x.name, x.type === 'picker' ? 'Choose one from the list' : 'This is required']));
    // The browser hands over a blank for something it cannot read, such as 1500/- or half a date. Never save that as nothing.
    for (const input of event.currentTarget.querySelectorAll('input')) if (input.validity.badInput) missing[input.dataset.name] = input.type === 'date' ? 'Finish the date' : 'Write only the number, like 1500';
    const missed = event.currentTarget.querySelector('[data-missed]');
    setErrors(missing);
    if (missed) { setProblem(`“${missed.dataset.missed}” is not in the list. Choose one, or clear that field.`); missed.querySelector('input').focus(); return; }
    if (Object.keys(missing).length) { setProblem('Fill in the marked fields.'); return; }
    setBusy(true);
    setProblem('');
    try {
      await onSave(form);
      forget();
    } catch (error) {
      setErrors(error.fields || {});
      setProblem(error.message);
      setBusy(false);
    }
  };
  return (
    <Dialog title={title} note={note} wide={wide} onClose={leave} foot={<><Notice>{problem}</Notice>{draft && <Button kind="quiet" onClick={() => { forget(); setForm({ ...initial }); setDirty(false); }}>Start again</Button>}<Button disabled={busy} onClick={leave}>Cancel</Button><Button kind="primary" type="submit" form={formId} busy={busy}>{saveLabel}</Button></>}>
      <form id={formId} onSubmit={submit} noValidate className="form-grid">
        {draft && <Notice tone="blue">Picked up where you left off.</Notice>}
        {list.map((x) => (x.heading
          ? <h3 key={x.heading} className="wide">{x.heading}{x.note && <small>{x.note}</small>}</h3>
          : x.node ? <div key={x.name} className="wide">{x.node}</div>
            : <Field key={x.name} field={x} value={form[x.name]} form={form} error={errors[x.name] || errors[`expense.${x.name}`]} onChange={(v, option) => { setErrors({}); set((f) => ({ [x.name]: v, ...(x.then?.(v, option, f) || {}) })); }} />))}
        {typeof children === 'function' ? children(form, set) : children}
      </form>
    </Dialog>
  );
}
/** Values ready for the form: null becomes blank. */
export const editable = (row, keys) => Object.fromEntries(keys.map((k) => [k, row?.[k] ?? '']));

export const presets = () => {
  const t = today();
  const [y, m] = t.split('-').map(Number);
  const iso = (year, month, d) => { const x = new Date(Date.UTC(year, month - 1, d)); return x.toISOString().slice(0, 10); };
  const fy = m >= 4 ? y : y - 1;
  return { 'This month': [iso(y, m, 1), t], 'Last month': [iso(y, m - 1, 1), iso(y, m, 0)], 'Last 3 months': [iso(y, m - 2, 1), t], 'Last 12 months': [iso(y - 1, m, Number(t.slice(8)) + 1), t], 'This financial year': [iso(fy, 4, 1), t] };
};
/** While a year is typed the browser reports years 0002, 0020 and 0202. Only a real one is passed on. */
function DateBox({ label, value, onChange, ...rest }) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  return <input type="date" aria-label={label} value={text} {...rest} onChange={(e) => { const v = e.target.value; setText(v); if (!v || (v >= '2000' && v < '2100')) onChange(v); }} />;
}
export function DateRange({ from, to, onChange }) {
  const options = presets();
  const current = Object.keys(options).find((k) => options[k][0] === from && options[k][1] === to) || '';
  return (
    <div className="range">
      <select aria-label="Period" value={current} onChange={(e) => e.target.value && onChange(...options[e.target.value])}><option value="">Chosen dates</option>{Object.keys(options).map((k) => <option key={k}>{k}</option>)}</select>
      <DateBox label="From" value={from} max={to || undefined} onChange={(v) => onChange(v, to)} /><span>to</span><DateBox label="To" value={to} min={from || undefined} onChange={(v) => onChange(from, v)} />
    </div>
  );
}

// ---------------------------------------------------------------- photos and papers
export function Files({ type, id, canAdd, label = 'Photos and papers' }) {
  const [files, setFiles] = useState(null);
  const [trouble, setTrouble] = useState('');
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState(null);
  const { attempt, confirm } = useFeedback();
  const load = useCallback(() => api.get(`/files/${type}/${id}`).then((list) => { setFiles(list); setTrouble(''); }).catch((error) => setTrouble(error.message)), [type, id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => () => { if (view) URL.revokeObjectURL(view.url); }, [view]);
  const add = async (event) => {
    const chosen = [...event.target.files];
    event.target.value = '';
    setBusy(true);
    for (const file of chosen) await attempt(async () => api.upload(`/files/${type}/${id}`, await shrinkPhoto(file)), `${file.name} added`);
    setBusy(false);
    load();
  };
  const open = (file) => attempt(async () => {
    const blob = await api.blob(`/files/${file.id}`);
    // Android's web view cannot show a PDF, so the phone opens it in its own viewer.
    if (inApp && file.mime_type === 'application/pdf') await saveFile(blob, file.file_name);
    else setView({ ...file, blob, url: URL.createObjectURL(blob) });
  }, null);
  const remove = async () => {
    if (!(await confirm({ title: `Remove ${view.file_name}?`, action: 'Remove file' }))) return;
    if (await attempt(() => api.del(`/files/${view.id}`))) { setView(null); load(); }
  };
  return (
    <div className="files">
      <div className="files-head"><strong>{label}</strong>{canAdd && <label className="btn btn-plain"><Paperclip size={16} aria-hidden />{busy ? 'Adding…' : 'Add photo or PDF'}<input type="file" hidden multiple accept="image/jpeg,image/png,image/webp,application/pdf" disabled={busy} onChange={add} /></label>}</div>
      {trouble && <Notice>{trouble}</Notice>}
      {files?.length === 0 && <p className="quiet">None yet.</p>}
      <ul>{files?.map((file) => <li key={file.id}><button type="button" onClick={() => open(file)}><FileText size={16} aria-hidden /><span>{file.label || file.file_name}</span></button></li>)}</ul>
      {view && <Dialog title={view.label || view.file_name} wide onClose={() => setView(null)} foot={<>{canAdd && <Button kind="quiet" onClick={remove}>Remove</Button>}<Button onClick={() => saveFile(view.blob, view.file_name)}>Save file</Button></>}>{view.mime_type === 'application/pdf' ? <iframe className="viewer" title={view.file_name} src={view.url} /> : <img className="viewer" src={view.url} alt={view.label || view.file_name} />}</Dialog>}
    </div>
  );
}

// ---------------------------------------------------------------- Excel import
export function ImportDialog({ title, base, template, accept = '.xlsx', fields = {}, onDone, onClose, note, extra }) {
  const [preview, setPreview] = useState(null);
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const { toast, attempt } = useFeedback();
  const run = async (work) => { setBusy(true); setProblem(''); try { await work(); } catch (error) { setProblem(error.message); } setBusy(false); };
  const read = (event) => { const chosen = event.target.files[0]; event.target.value = ''; if (chosen) run(async () => { setPreview(null); setPreview(await api.upload(`${base}/preview`, chosen, fields)); setFile(chosen); }); };
  const ready = preview ? preview.rows.filter((r) => !r.errors?.length && !['duplicate', 'skip'].includes(r.action)).length : 0;
  const save = () => run(async () => {
    const result = await api.upload(base, file, fields);
    const parts = [result.created && `${result.created} added`, result.updated && `${result.updated} updated`, result.matched && `${result.matched} ticked off`, result.duplicates && `${result.duplicates} already there`, result.failed && `${result.failed} not saved`].filter(Boolean);
    toast(parts.join(', ') || 'Nothing to change', result.failed ? 'amber' : 'green');
    onDone(result);
  });
  const names = { create: 'New', update: 'Update', match: 'Tick off', duplicate: 'Already there', skip: 'No change', error: 'Problem' };
  return (
    <Dialog title={title} note={note} wide onClose={onClose} foot={<><Notice>{problem}</Notice><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={busy} disabled={!ready} onClick={save}>{ready ? `Save ${ready} row${ready === 1 ? '' : 's'}` : 'Save'}</Button></>}>
      {extra}
      <div className="actions">
        <label className="btn btn-plain">{file ? 'Choose another file' : 'Choose file'}<input type="file" hidden accept={accept} onChange={read} disabled={busy} /></label>
        {template && <Button kind="quiet" onClick={() => attempt(() => api.download(template[0], template[1]))}>Download the blank template</Button>}
        {busy && !preview && <span className="quiet">Reading the file…</span>}
      </div>
      {preview && (
        <>
          <p>{preview.totalRows} rows read. {preview.failed ? <strong className="text-red">{preview.failed} have a problem and will be left out.</strong> : 'No problems found.'}</p>
          <Table rows={[...preview.rows].sort((a, b) => Number(Boolean(b.errors?.length)) - Number(Boolean(a.errors?.length)))} rowKey={(r) => r.rowNumber} max={50} columns={[
            { key: 'rowNumber', label: 'Row' }, { key: 'action', label: 'What happens', render: (r) => <Tag tone={r.errors?.length ? 'red' : { create: 'green', update: 'blue', match: 'blue' }[r.action]}>{r.errors?.length ? 'Problem' : names[r.action]}</Tag> },
            { key: 'what', label: 'Entry', render: (r) => r.preview_text || r.do_number || r.vehicle_no || r.name || r.lr_number || '–' },
            { key: 'why', label: 'Notes', render: (r) => (r.errors?.length ? <span className="text-red">{r.errors.join('. ')}</span> : (r.warnings || []).join('. ')) }
          ]} />
        </>
      )}
    </Dialog>
  );
}
export const Warn = ({ children }) => <span className="warn"><AlertTriangle size={14} aria-hidden />{children}</span>;
