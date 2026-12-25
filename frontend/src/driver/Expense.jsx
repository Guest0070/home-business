import { useEffect, useRef, useState } from 'react';
import { formKey, forgetForm, keepForm, readForm } from '../lib/drafts.js';
import { date, money, number } from '../lib/format.js';
import { Button, Tag } from '../ui.jsx';
import { newRef, PhotoField, Screen, useKept } from './parts.jsx';
import { kindPictures } from './pictures.jsx';

const blank = { trip: '', kind: '', amount: '', litres: '', notes: '' };
const tones = { unsent: 'blue', waiting: 'amber', accepted: 'green', refused: 'red' };

export function Expense({ t, other, user, trips, jobs, run, busy }) {
  const [key] = useState(() => formKey(user.id, 'driver-expense'));
  const [form, setForm] = useState(() => ({ ...blank, ...readForm(key) }));
  const [photo, setPhoto] = useState(null);
  const [ref, setRef] = useState(newRef);
  const list = useKept('/me/claims', 'claims', user.id);
  useEffect(() => { keepForm(key, blank, form); }, [key, form]);
  const waiting = jobs.filter((j) => j.path.endsWith('/claim'));
  const { reload } = list;
  const before = useRef(waiting.length);
  useEffect(() => { if (waiting.length < before.current) reload(); before.current = waiting.length; }, [waiting.length, reload]);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const trip = trips.find((x) => x.id === form.trip) || trips[0];
  const bad = form.amount !== '' && !(Number(form.amount) >= 1 && Number(form.amount) <= 200000);
  const badLitres = form.kind === 'diesel' && form.litres !== '' && !(Number(form.litres) >= 0.1 && Number(form.litres) <= 2000);
  const send = async (event) => {
    event.preventDefault();
    const body = { kind: form.kind, amount: Number(form.amount), ref, ...(form.kind === 'diesel' && form.litres && { litres: Number(form.litres) }), ...(form.notes.trim() && { notes: form.notes.trim() }) };
    if (!(await run(trip.id)('claim', body, photo))) return;
    forgetForm(key); setForm(blank); setPhoto(null); setRef(newRef()); reload();
  };
  const tripName = (x) => [date(x.trip_date), x.factory_name || x.lr_number].filter(Boolean).join(', ');
  // A repeat of something the office already has is not shown twice.
  const rows = [...waiting.map((j) => ({ id: j.body.ref, status: 'unsent', spent_at: j.at, ...j.body })).reverse(), ...(list.data || [])];
  return (
    <Screen title={t.expense} t={t}>
      {!trip ? <section className="job"><p>{t.noTrip}</p></section> : (
        <form className="job" onSubmit={send}>
          <fieldset className="pics"><legend>{t.kindQ}</legend>{Object.entries(kindPictures).map(([kind, Picture]) => <label key={kind} className="pic-btn"><input type="radio" name="kind" value={kind} checked={form.kind === kind} onChange={() => set({ kind })} /><Picture /><b>{t.kinds[kind]}</b><small>{other.kinds[kind]}</small></label>)}</fieldset>
          <label className="field"><span>{t.amount}</span><input type="number" inputMode="decimal" step="any" min="0" value={form.amount} aria-invalid={bad || undefined} onChange={(e) => set({ amount: e.target.value })} />{bad && <small className="text-red">{t.amountBad}</small>}</label>
          {form.kind === 'diesel' && <label className="field"><span>{t.litres}</span><input type="number" inputMode="decimal" step="any" min="0" value={form.litres} aria-invalid={badLitres || undefined} onChange={(e) => set({ litres: e.target.value })} /></label>}
          <PhotoField label={t.billPhoto} again={t.newPhoto} remove={t.dropPhoto} bad={t.badPhoto} value={photo} onChange={setPhoto} />
          <label className="field"><span>{t.note} <small>({t.optional})</small></span><input value={form.notes} maxLength={300} onChange={(e) => set({ notes: e.target.value })} /></label>
          {trips.length > 1 && <label className="field"><span>{t.forTrip}</span><select value={trip.id} onChange={(e) => set({ trip: e.target.value })}>{trips.map((x) => <option key={x.id} value={x.id}>{tripName(x)}</option>)}</select></label>}
          <Button kind="primary" className="big" type="submit" disabled={busy || !form.kind || !form.amount || bad || badLitres}>{t.sendExpense}</Button>
        </form>
      )}
      <section className="job"><strong>{t.expenses}</strong>
        {rows.length === 0 && <p className="quiet">{list.error && !list.data ? t.offline : t.noExpenses}</p>}
        <ul className="claims">{rows.map((c) => <li key={c.id}><div><b>{t.kinds[c.kind]}{c.litres ? `, ${number(c.litres, 1)} l` : ''}</b><small>{date(new Date(Date.parse(c.spent_at) + 19800000).toISOString())}{c.notes ? `, ${c.notes}` : ''}</small>{c.reason && <small className={c.status === 'refused' ? 'text-red' : ''}>{c.reason}</small>}</div><div className="right"><b>{money(c.amount)}</b><Tag tone={tones[c.status]}>{t.states[c.status]}</Tag></div></li>)}</ul>
      </section>
    </Screen>
  );
}
