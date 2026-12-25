import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { formKey, keepForm, readForm } from '../lib/drafts.js';
import { date, money, moneyExact, number, tons, toPaisa } from '../lib/format.js';
import { useDebounced, useLoad, useSession } from '../lib/hooks.js';
import { nameOptions, useMasters } from '../lib/masters.js';
import { Button, Field, FormDialog, Loaded, Notice, Page, Panel, Table, useFeedback } from '../ui.jsx';
import './money-pages.css';

const num = (v) => Number(v || 0);
/** The whole sum in one place. `trip` is what is spent because the trip runs, so it can be compared with real trips. */
function work(v) {
  const km = num(v.km); const load = num(v.tons);
  const run = num(v.empty_return) ? km * 2 : km;
  const lines = [
    ['Diesel', num(v.kmpl) > 0 ? run / num(v.kmpl) * num(v.diesel_price) : NaN, `${number(run)} km at ${number(v.kmpl, 2)} km a litre, ${moneyExact(v.diesel_price)} a litre`],
    ['Toll', run * num(v.toll_per_km), `${number(run)} km at ${moneyExact(v.toll_per_km)}`],
    ['Bhatta', num(v.allowance)], ['Other', num(v.other)],
    ['Fixed cost of the truck', num(v.days) * num(v.fixed_day), `${number(v.days, 1)} days at ${money(v.fixed_day)}`]
  ].map(([name, amount, how]) => ({ name, amount: toPaisa(amount), how }));
  const cost = toPaisa(lines.reduce((s, l) => s + l.amount, 0));
  const profit = toPaisa(num(v.profit_rupees) ? num(v.profit) : cost * num(v.profit) / 100);
  const ready = km > 0 && load > 0 && num(v.kmpl) > 0 && num(v.diesel_price) > 0 && Number.isFinite(cost);
  return { lines, cost, trip: toPaisa(cost - lines[4].amount), profit, even: toPaisa(cost / load), rate: toPaisa((cost + profit) / load), ready };
}
/** A saved rate as this form knows it. The fixed cost may have been saved in its three parts. */
const reopened = (q) => ({ ...q.inputs, fixed_day: q.inputs.fixed_day ?? num(q.inputs.emi) + num(q.inputs.salary) + num(q.inputs.repairs), km: q.km, tons: q.tons });
const tripCost = (q) => work(reopened(q)).trip;
const boxes = ['km', 'tons', 'kmpl', 'diesel_price', 'toll_per_km', 'allowance', 'other', 'days', 'fixed_day', 'empty_return', 'profit', 'profit_rupees'];

function SaveQuote({ values, sum, onClose, onSaved }) {
  const lists = useMasters('mines', 'factories');
  const { toast } = useFeedback();
  if (!lists) return null;
  return <FormDialog title="Save this rate" note={`${moneyExact(sum.rate)} a ton for ${number(values.km)} km`} onClose={onClose} initial={{}}
    fields={[{ name: 'name', label: 'Name', required: true, wide: true, max: 160, placeholder: 'Gevra to the new plant at Raigarh' }, { name: 'mine_id', label: 'Mine', type: 'picker', options: nameOptions(lists.mines), hint: 'With mine and party set, the first ten real trips are compared' }, { name: 'factory_id', label: 'Party', type: 'picker', options: nameOptions(lists.factories) }]}
    onSave={async (f) => { await api.post('/quotes', { ...f, km: num(values.km), tons: num(values.tons), rate: sum.rate, cost: sum.cost, inputs: Object.fromEntries(boxes.map((k) => [k, num(values[k])])) }); toast('Saved'); onSaved(); }} />;
}
const against = (real, planned) => { const by = toPaisa(real - planned); return by === 0 ? 'as planned' : `${money(Math.abs(by))} ${by > 0 ? 'more' : 'less'} than planned`; };

export default function Quotes() {
  const { user } = useSession();
  const [key] = useState(() => formKey(user.id, 'quote'));
  const [typed, setTyped] = useState(() => readForm(key) || {});
  const [saving, setSaving] = useState(false);
  const { attempt, confirm } = useFeedback();
  const km = useDebounced(typed.km, 400);
  const basis = useLoad(num(km) > 0 ? `/quotes/basis?km=${num(km)}` : null);
  const saved = useLoad('/quotes');
  useEffect(() => { keepForm(key, {}, typed); }, [key, typed]);
  const b = basis.data;
  const start = b ? { ...Object.fromEntries(['kmpl', 'diesel_price', 'toll_per_km', 'allowance', 'other', 'days', 'tons'].map((k) => [k, b[k] === null ? '' : String(Number(b[k]))])), fixed_day: String(num(b.fixed.repairs) + num(b.fixed.emi) + num(b.fixed.salary)) } : {};
  const values = { empty_return: '0', profit: '10', profit_rupees: '0', ...start, ...typed };
  const sum = work(values);
  const set = (name) => (v) => setTyped((t) => ({ ...t, [name]: v }));
  const field = (name, label, more = {}) => <Field field={{ name, label, type: 'number', optional: false, ...more }} value={values[name] ?? ''} onChange={set(name)} />;
  const changed = b && Object.keys(start).some((k) => typed[k] !== undefined && typed[k] !== start[k]);
  const reuse = (q) => { setTyped(Object.fromEntries(Object.entries(reopened(q)).filter(([k]) => boxes.includes(k)).map(([k, v]) => [k, String(Number(v))]))); window.scrollTo(0, 0); };
  const remove = async (q) => { if (await confirm({ title: `Delete “${q.name}”?`, action: 'Delete' }) && await attempt(() => api.del(`/quotes/${q.id}`))) saved.reload(); };
  return (
    <Page title="Rate for a new route" note="Type the distance and the load. Your own past trips fill in the rest, and you can change every figure.">
      <div className="stack">
        <div className="cols cols-main">
          <Panel title="The trip" actions={changed && <Button kind="quiet" onClick={() => setTyped(({ km: k, tons: t, profit, profit_rupees, empty_return }) => JSON.parse(JSON.stringify({ km: k, tons: t, profit, profit_rupees, empty_return })))}>Use my averages again</Button>}>
            <div className="form-grid quote-grid">
              {field('km', 'Distance one way, km')}{field('tons', 'Load, tons')}
              {basis.error && <Notice>{basis.error.message}</Notice>}
              {b && <Notice tone={b.trips === 0 ? 'amber' : b.similar ? 'green' : 'amber'}>{b.trips === 0 ? 'You have no finished trips of your own trucks to learn from yet, so fill in the figures yourself.' : b.similar ? `Averages of ${b.trips} trips of about this distance, in the last six months.` : `You have fewer than five trips of about this distance, so these are averages of all ${b.trips} trips in the last six months. Check them with care.`}</Notice>}
              {b && <>
                {field('kmpl', 'Km per litre')}{field('diesel_price', 'Diesel price, one litre', { type: 'money' })}{field('toll_per_km', 'Toll for each km', { type: 'money' })}{field('allowance', 'Bhatta', { type: 'money' })}{field('other', 'Other costs of the trip', { type: 'money' })}
                {field('days', 'Days for the round trip', { hint: b.days ? `Your trips there and back take about ${number(b.days, 1)} days, counting the way back like the way there.` : undefined })}
                {field('fixed_day', 'Fixed cost of a truck, one day', { type: 'money', hint: [num(b.fixed.salary) && `salary ${money(b.fixed.salary)}`, num(b.fixed.emi) && `EMI ${money(b.fixed.emi)}`, num(b.fixed.repairs) && `repairs ${money(b.fixed.repairs)}`].filter(Boolean).join(', ') || undefined })}
                {field('empty_return', 'Coming back empty', { type: 'select', options: [['0', 'Diesel and toll above already cover it'], ['1', 'Add the same km again']], hint: 'Km per litre from your trips is one-way distance over all the diesel written on the trip. If those slips include the way back, do not add it again.' })}
                <div className="field"><label htmlFor="quote-profit">Profit you want</label><div className="quote-profit"><input id="quote-profit" type="number" inputMode="decimal" min="0" step="any" value={values.profit} onWheel={(e) => e.currentTarget.blur()} onChange={(e) => set('profit')(e.target.value)} /><select aria-label="Profit in" value={values.profit_rupees} onChange={(e) => set('profit_rupees')(e.target.value)}><option value="0">% on the cost</option><option value="1">₹ a trip</option></select></div></div>
              </>}
            </div>
          </Panel>
          <Panel title="The rate" className="quote-out">
            {!b ? <p className="quiet">{basis.loading && num(km) > 0 ? 'Looking at your trips…' : 'Type the distance to begin.'}</p> : !sum.ready ? <p className="quiet">Fill in the distance, load, km per litre and diesel price.</p> : <>
              <p className="quote-rate"><strong>{moneyExact(sum.rate)}</strong><span>a ton, for {money(sum.profit)} profit a trip</span></p>
              <p className="quote-even">Below <strong>{moneyExact(sum.even)}</strong> a ton you lose money.</p>
              <table className="quote-lines"><tbody>{sum.lines.map((l) => <tr key={l.name}><th scope="row">{l.name}{l.how && <small>{l.how}</small>}</th><td>{money(l.amount)}</td></tr>)}<tr className="total"><th scope="row">Cost of the trip</th><td>{money(sum.cost)}</td></tr><tr><th scope="row">Profit</th><td>{money(sum.profit)}</td></tr><tr className="total"><th scope="row">Freight for {tons(values.tons)}</th><td>{money(sum.cost + sum.profit)}</td></tr></tbody></table>
              <Button kind="primary" onClick={() => setSaving(true)}>Save this rate</Button></>}
          </Panel>
        </div>
        <Loaded load={saved}>{(rows) => <Panel title="Saved rates" flush><Table rows={rows} empty="Nothing saved yet. Save a rate before you send it to a party, and later see how the real trips went." columns={[
          { key: 'n', label: 'Name', main: true, render: (q) => <><strong>{q.name}</strong><small>{[q.mine_name && q.factory_name && `${q.mine_name} to ${q.factory_name}`, date(q.created_at), q.by_name].filter(Boolean).join(', ')}</small></> },
          { key: 'k', label: 'Trip', render: (q) => <>{number(q.km)} km<small>{tons(q.tons)}</small></> },
          { key: 'r', label: 'Rate', num: true, render: (q) => <><strong>{moneyExact(q.rate)}</strong><small>cost {money(q.cost)}</small></> },
          { key: 'c', label: 'First real trips', render: (q) => (!q.mine_id || !q.factory_id ? <span className="quiet">Set mine and party to compare</span> : !q.trips ? <span className="quiet">No trips yet</span> : <span className={Number(q.cost_real) > tripCost(q) * 1.05 ? 'text-red' : ''}>{money(q.cost_real)} a trip, {against(Number(q.cost_real), tripCost(q))}<small>{q.trips} {q.trips === 1 ? 'trip' : 'trips'}, without the fixed cost. Rate got {q.rate_real === null ? 'not written' : moneyExact(q.rate_real)}</small></span>) },
          { key: 'x', label: '', action: true, render: (q) => <div className="actions row-actions"><Button kind="quiet" onClick={() => reuse(q)}>Open</Button><Button kind="quiet" onClick={() => remove(q)}>Delete</Button></div> }]} /></Panel>}</Loaded>
      </div>
      {saving && <SaveQuote values={values} sum={sum} onClose={() => setSaving(false)} onSaved={() => { setSaving(false); saved.reload(); }} />}
    </Page>
  );
}
