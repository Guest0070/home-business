import { AlertTriangle, CircleHelp } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { addDays, date, fullDate, money, moneyExact, number, today } from '../lib/format.js';
import { go, useCan, useLoad } from '../lib/hooks.js';
import { truckOptions, useMasters } from '../lib/masters.js';
import { Button, Dialog, Empty, Facts, FormDialog, Loaded, matches, Notice, Page, Panel, Plate, SearchBox, Table, Tabs, Tag, useFeedback } from '../ui.jsx';
import { still } from '../motion.jsx';
import './fleet-pages.css';

/** Same table as wheelsOf in backend/src/modules/upkeep.js: axles with one tyre a side, then axles with two. */
const layouts = { 6: [1, 1], 10: [1, 2], 12: [2, 2], 14: [3, 2], 16: [2, 3], 18: [1, 4], 22: [1, 5] };
const axlesOf = (count) => { const [single, double] = layouts[count] || layouts[12]; return Array.from({ length: single + double }, (_, i) => ({ n: i + 1, wheels: i < single ? [`${i + 1}L`, `${i + 1}R`] : [`${i + 1}LO`, `${i + 1}LI`, `${i + 1}RI`, `${i + 1}RO`] })); };
export const wheelsOf = (count) => [...axlesOf(count).flatMap((a) => a.wheels), 'S1', 'S2'];
export const wheelName = (p) => { if (!p) return ''; if (p[0] === 'S') return `Spare ${p[1]}`; const [, axle, side, inner] = p.match(/^(\d)([LR])([OI]?)$/) || []; return axle ? `Axle ${axle} ${side === 'L' ? 'left' : 'right'}${inner ? (inner === 'O' ? ' outer' : ' inner') : ''}` : p; };

const worn = (t) => t.last_depth !== null && Number(t.last_depth) < 3;
const unchecked = (t) => !t.checked_on || t.checked_on < addDays(today(), -45);
export const tyreState = (t) => (worn(t) ? 'worn' : unchecked(t) ? 'unchecked' : 'good');
const stateText = (t) => (worn(t) ? `Worn, ${Number(t.last_depth)} mm` : !t.checked_on ? 'Never checked' : unchecked(t) ? `Not checked since ${date(t.checked_on)}` : t.last_depth === null ? `Checked ${date(t.checked_on)}` : `${Number(t.last_depth)} mm`);
function State({ tyre }) {
  const s = tyreState(tyre);
  return <span className={`tyre-state ${s}`}>{s === 'worn' ? <AlertTriangle size={14} aria-hidden /> : s === 'unchecked' ? <CircleHelp size={14} aria-hidden /> : null}{stateText(tyre)}</span>;
}
const places = { store: 'In store', truck: 'On a truck', retread: 'Away for retreading', scrap: 'Scrapped' };
const perKm = (v) => (v ? `₹${Number(v).toFixed(2)}` : '–');

// ================================================================ the truck, seen from above
function Wheel({ x, y, place, tyre, chosen, onPick }) {
  const state = tyre ? tyreState(tyre) : 'empty';
  const label = `${wheelName(place)}: ${tyre ? `${tyre.serial_no}, ${stateText(tyre)}` : 'no tyre recorded'}`;
  return (
    <g role="button" tabIndex={0} aria-label={label} aria-pressed={chosen} className={`wheel-spot ${state}${chosen ? ' chosen' : ''}`} transform={`translate(${x} ${y})`} onClick={() => onPick(place)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(place); } }}>
      <title>{label}</title>
      <rect className="reach" x="-17" y="-32" width="34" height="64" />
      <rect className="rubber" x="-14" y="-28" width="28" height="56" rx="6" />
      {tyre && <path className="tread" d="M-14-19l6 4M-14-9l6 4M-14 13l6 4M-14 23l6 4M14-19l-6 4M14-9l-6 4M14 13l-6 4M14 23l-6 4" />}
      {state === 'worn' && <path className="mark" d="M0-23l8 14H-8zM0-18v4M0-11.500v.5" />}
      {state === 'unchecked' && <text className="ask" y="-9">?</text>}
      <text className="mm" y={tyre ? 7 : 5}>{!tyre ? '+' : tyre.last_depth === null ? '–' : Number(tyre.last_depth)}</text>
      {tyre?.last_depth != null && <text className="unit" y="18">mm</text>}
    </g>
  );
}
function TruckDrawing({ wheels, fitted, chosen, onPick }) {
  const axles = axlesOf(wheels);
  const single = axles.filter((a) => a.wheels.length === 2).length;
  const trailer = wheels >= 18; // a tractor pulling a trailer: its last three axles sit under the trailer
  const at = [];
  axles.forEach((a, i) => { const before = at[i - 1]; const gap = i === single || (trailer && i === axles.length - 3); at.push(i === 0 ? 104 : before + (gap ? (i === single && !trailer ? 104 : 92) : 68)); });
  const end = at[at.length - 1] + 48;
  const height = end + 92;
  const spot = (place, x, y) => <Wheel key={place} x={x} y={y} place={place} tyre={fitted.get(place)} chosen={chosen === place} onPick={onPick} />;
  const bodyTop = trailer ? at[Math.max(1, axles.length - 4)] - 74 : 132;
  return (
    <svg className="rig" viewBox={`0 0 280 ${height}`} role="group" aria-label={`Wheels of the truck from above, front at the top. ${wheels} wheels and two spares.`}>
      <path className="frame" d={`M116 70V${end - 8}M164 70V${end - 8}`} />
      {at.map((y, i) => <path key={y} className="axle" d={axles[i].wheels.length === 2 ? `M52 ${y}H228` : `M34 ${y}H246`} />)}
      <path className="body" d={`M84 ${bodyTop}h112a6 6 0 0 1 6 6V${end - 6}a6 6 0 0 1-6 6H84a6 6 0 0 1-6-6V${bodyTop + 6}a6 6 0 0 1 6-6z`} />
      <path className="ribs" d={Array.from({ length: Math.floor((end - bodyTop - 24) / 34) }, (_, i) => `M86 ${bodyTop + 26 + i * 34}H194`).join('')} />
      <path className="cab" d="M90 20q50-12 100 0q8 3 8 12v74q0 8-8 8H90q-8 0-8-8V32q0-9 8-12z" />
      <path className="glass" d="M94 40q46-12 92 0l-6 18H100z" />
      <path className="cab-line" d="M94 74h92M80 38l-10 4v14M200 38l10 4v14" />
      <text className="front" x="140" y="96">FRONT</text>
      {axles.map((a, i) => (a.wheels.length === 2 ? [spot(a.wheels[0], 52, at[i]), spot(a.wheels[1], 228, at[i])] : [spot(a.wheels[0], 22, at[i]), spot(a.wheels[1], 55, at[i]), spot(a.wheels[2], 225, at[i]), spot(a.wheels[3], 258, at[i])]))}
      <text className="front" x="140" y={end + 24}>SPARES</text>
      {spot('S1', 118, end + 60)}{spot('S2', 162, end + 60)}
    </svg>
  );
}

// ================================================================ moving and checking a tyre
const moves = {
  fit: { button: 'Fit on a truck', title: 'Fit on a truck', done: 'Fitted' }, check: { button: 'Check', title: 'Depth and pressure', done: 'Check saved' }, remove: { button: 'Take off', title: 'Take off, into the store', done: 'Moved to the store' },
  retread: { button: 'Send for retreading', title: 'Send for retreading', done: 'Sent for retreading' }, back: { button: 'Came back', title: 'Came back from retreading', done: 'Back in the store' }, burst: { button: 'It burst', title: 'The tyre burst', done: 'Marked as burst' }, scrap: { button: 'Scrap', title: 'Scrap this tyre', done: 'Scrapped' }
};
const allowed = { truck: ['check', 'remove', 'retread', 'burst', 'scrap'], store: ['fit', 'check', 'retread', 'scrap'], retread: ['back', 'scrap'], scrap: [] };
const meterHint = (trucks, id) => { const m = trucks?.find((t) => t.id === id); return m?.read_on ? `About ${number(m.km_now)} km now. Last reading ${number(m.read_km)} on ${date(m.read_on)}.` : 'Read it from the dashboard'; };

function MoveForm({ kind, tyre, truckId, position, vehicles = [], tyres = [], meters, onClose, onSaved }) {
  const { toast } = useFeedback();
  const onTruck = tyre.place === 'truck';
  const free = (id) => { const v = vehicles.find((x) => x.id === id); const used = new Set(tyres.filter((t) => t.vehicle_id === id).map((t) => t.position)); return wheelsOf(v?.wheels || 12).filter((p) => !used.has(p)); };
  const leaving = ['remove', 'retread', 'burst', 'scrap'].includes(kind);
  return <FormDialog title={moves[kind].title} note={[tyre.serial_no, tyre.brand, onTruck && `${tyre.vehicle_no}, ${wheelName(tyre.position).toLowerCase()}`].filter(Boolean).join(', ')} saveLabel="Save" onClose={onClose} initial={{ happened_on: today(), vehicle_id: truckId || '', position: position || '' }}
    fields={(f) => [
      kind === 'fit' && !truckId && { name: 'vehicle_id', label: 'Truck', type: 'picker', required: true, options: truckOptions(vehicles).map(({ id, label }) => ({ id, label })), then: () => ({ position: '' }) },
      kind === 'fit' && !position && f.vehicle_id && { name: 'position', label: 'Wheel', type: 'select', required: true, blank: free(f.vehicle_id).length ? 'Choose the wheel' : 'Every wheel has a tyre. Take one off first.', options: free(f.vehicle_id).map((p) => [p, wheelName(p)]) },
      kind === 'check' && { name: 'depth', label: 'Tread depth, mm', type: 'number', hint: 'Under 3 mm counts as worn' }, kind === 'check' && { name: 'pressure', label: 'Pressure, PSI', type: 'number' },
      { name: 'happened_on', label: 'Date', type: 'date', required: true },
      (kind === 'fit' || (leaving && onTruck)) && { name: 'km', label: 'Meter reading, km', type: 'number', required: true, hint: meterHint(meters, kind === 'fit' ? f.vehicle_id : tyre.vehicle_id) },
      kind === 'back' && { name: 'amount', label: 'Cost of retreading', type: 'money' }, kind !== 'fit' && { name: 'notes', label: 'Notes', wide: true, placeholder: kind === 'retread' ? 'Which workshop' : undefined }
    ]}
    onSave={async (f) => { await api.post(`/tyres/${tyre.id}/move`, { ...f, kind }); toast(`${tyre.serial_no}: ${moves[kind].done.toLowerCase()}`); onSaved(); }} />;
}
/** Walking round the truck with a gauge: every wheel on one page. */
function CheckAll({ truck, wheels, fitted, onClose, onSaved }) {
  const { toast } = useFeedback();
  const list = wheelsOf(wheels).filter((p) => fitted.has(p));
  return <FormDialog title="Check all wheels" note={truck.vehicle_no} wide onClose={onClose} initial={{ happened_on: today() }} fields={[{ name: 'happened_on', label: 'Date', type: 'date', required: true }]}
    onSave={async (f) => {
      const filled = list.filter((p) => (f[`d${p}`] ?? '') !== '' || (f[`p${p}`] ?? '') !== '');
      if (!filled.length) throw new Error('Write the depth or pressure of at least one tyre');
      for (const p of filled) await api.post(`/tyres/${fitted.get(p).id}/move`, { kind: 'check', happened_on: f.happened_on, depth: f[`d${p}`], pressure: f[`p${p}`] }).catch((e) => { onSaved(true); throw new Error(`${wheelName(p)}: ${e.message}`); });
      toast(`${filled.length} tyre${filled.length === 1 ? '' : 's'} checked`); onSaved();
    }}>
    {(form, set) => <div className="wide"><table className="check-grid"><thead><tr><th>Wheel</th><th>Depth, mm</th><th>PSI</th></tr></thead><tbody>{list.map((p) => <tr key={p}><td>{wheelName(p)}<small>{fitted.get(p).serial_no}{fitted.get(p).last_depth !== null && `, was ${Number(fitted.get(p).last_depth)} mm`}</small></td>{['d', 'p'].map((k) => <td key={k}><input type="number" inputMode="decimal" step={k === 'd' ? '0.1' : '1'} min="0" max={k === 'd' ? 40 : 250} aria-label={`${k === 'd' ? 'Depth' : 'Pressure'}, ${wheelName(p)}`} value={form[k + p] ?? ''} onChange={(e) => set({ [k + p]: e.target.value })} /></td>)}</tr>)}</tbody></table></div>}
  </FormDialog>;
}
const serials = (text = '') => [...new Set(text.toUpperCase().split(/[\s,;]+/).filter(Boolean))];
function AddTyres({ truck, position, meters, brands, onClose, onSaved }) {
  const can = useCan();
  const shops = useMasters(can('cash.write') ? 'shops' : '');
  const { toast } = useFeedback();
  return <FormDialog title={truck ? 'Fit a tyre that is not in the app yet' : 'Add tyres'} note={truck ? `${truck.vehicle_no}, ${wheelName(position).toLowerCase()}` : 'Type or scan the numbers. They go into the store.'} onClose={onClose} initial={{ bought_on: today() }} saveLabel={truck ? 'Add and fit' : 'Add tyres'}
    fields={(f) => { const n = serials(f.serial_nos).length; return [
      truck ? { name: 'serial_nos', label: 'Serial number', required: true, upper: true, max: 40 } : { name: 'serial_nos', label: 'Serial numbers', type: 'textarea', required: true, wide: true, placeholder: 'One in each line, or with spaces between', hint: n ? `${n} tyre${n === 1 ? '' : 's'}${n > 100 ? '. Add up to 100 at a time.' : ''}` : 'Up to 100 at a time' },
      { name: 'brand', label: 'Brand', hint: brands.length ? `So far: ${brands.slice(0, 5).join(', ')}` : undefined }, { name: 'size', label: 'Size', placeholder: '10.00 R20' }, { name: 'bought_on', label: truck ? 'Fitted on' : 'Bought on', type: 'date', required: true },
      can('cash.view') && { name: 'price', label: 'Price of one tyre', type: 'money', hint: n > 1 && Number(f.price) > 0 ? `${money(n * f.price)} for ${n}` : undefined }, { name: 'start_km', label: 'Already run, km', type: 'number', hint: 'For tyres that were used before' },
      truck && { name: 'km', label: 'Meter reading, km', type: 'number', required: true, hint: meterHint(meters, truck.id) },
      shops?.shops?.length > 0 && { name: 'supplier_id', label: 'Add the bill to a shop', type: 'select', blank: 'No bill', options: shops.shops.map((s) => [s.id, s.name]), hint: f.supplier_id && Number(f.price) > 0 ? `${money(n * f.price)} is added to what you owe them` : 'If the shop gave them on credit' }, f.supplier_id && { name: 'bill_no', label: 'Bill number' }, { name: 'notes', label: 'Notes', wide: true }
    ]; }}
    onSave={async (f) => { const r = await api.post('/tyres', { ...f, ...(truck && { vehicle_id: truck.id, position, serial_nos: f.serial_nos.trim().replace(/\s+/g, '-') }) }); toast(`${r.added} tyre${r.added === 1 ? '' : 's'} added`); onSaved(); }} />;
}

// ================================================================ one truck
function TruckWheels({ id }) {
  const load = useLoad('/tyres');
  const trucks = useLoad('/vehicles');
  const service = useLoad('/service');
  const can = useCan();
  const [chosen, setChosen] = useState('');
  const [open, setOpen] = useState(null);
  const truck = trucks.data?.find((v) => v.id === id);
  const wheels = truck?.wheels || 12;
  const all = load.data?.tyres || [];
  const fitted = useMemo(() => new Map((load.data?.tyres || []).filter((t) => t.vehicle_id === id).map((t) => [t.position, t])), [load.data, id]);
  const store = all.filter((t) => t.place === 'store');
  // on a phone the details open below the drawing, so the page goes there
  const choose = (p) => { setChosen(p); setTimeout(() => document.querySelector('.wheel-open')?.scrollIntoView({ block: window.innerWidth < 900 ? 'center' : 'nearest', behavior: still() ? 'auto' : 'smooth' }), 30); };
  const tyre = fitted.get(chosen);
  const write = can('fleet.write');
  const done = (stay) => { if (stay !== true) setOpen(null); load.reload(); service.reload(); };
  const list = wheelsOf(wheels).map((p) => ({ id: p, position: p, tyre: fitted.get(p) }));
  const lost = [...fitted.values()].filter((t) => !wheelsOf(wheels).includes(t.position));
  if (trucks.data && !truck) return <Page title="Truck" back={['tyres', '#/tyres']}><Panel><Empty>This truck is not in the list, or it is archived.</Empty></Panel></Page>;
  return (
    <Page title={truck ? <><Plate no={truck.vehicle_no} id={id} market={truck.ownership === 'market'} />Tyres</> : 'Tyres'} back={['tyres', '#/tyres']} note={truck && `${wheels} wheels${truck.wheels ? '' : ' assumed. Set the number on the truck’s page if it is different'}. Tap a wheel.`} actions={write && fitted.size > 0 && <Button kind="primary" onClick={() => setOpen({ all: true })}>Check all wheels</Button>}>
      <Loaded load={load.data && !trucks.data ? trucks : load}>{() => (
        <div className="rig-cols">
          <Panel><TruckDrawing wheels={wheels} fitted={fitted} chosen={chosen} onPick={choose} />
            <ul className="rig-key"><li><i className="good" />Good</li><li><i className="worn">!</i>Worn, under 3 mm</li><li><i className="unchecked">?</i>Not checked for 45 days</li><li><i className="empty">+</i>Not recorded</li></ul></Panel>
          <div className="stack">
            {chosen && <Panel className="wheel-open" title={wheelName(chosen)} actions={tyre && <a href={`#/tyres/${tyre.id}`}>Full history</a>}>
              {tyre ? <><Facts items={[['Serial number', tyre.serial_no], ['Brand', tyre.brand], ['State', <State key="s" tyre={tyre} />], ['Pressure', tyre.last_pressure ? `${tyre.last_pressure} PSI` : '–'], ['Has run', `${number(tyre.ran)} km`], ['Fitted on', fullDate(tyre.fitted_on)], tyre.cost_per_km !== undefined && ['Cost for each km', perKm(tyre.cost_per_km)]]} />
                {write && <div className="actions" style={{ marginTop: 14 }}>{allowed.truck.map((k) => <Button key={k} kind={k === 'check' ? 'primary' : ['burst', 'scrap'].includes(k) ? 'quiet' : 'plain'} onClick={() => setOpen({ kind: k, tyre })}>{moves[k].button}</Button>)}</div>}</>
                : <><p className="quiet">No tyre is recorded here.</p>{write && <div className="actions" style={{ marginTop: 12 }}>{store.length > 0 && <Button kind="primary" onClick={() => setOpen({ choose: true })}>Fit one from the store ({store.length})</Button>}<Button onClick={() => setOpen({ add: true })}>Write the tyre that is there</Button></div>}</>}
            </Panel>}
            {lost.length > 0 && <Notice tone="amber">{lost.map((t) => `${t.serial_no} (${wheelName(t.position).toLowerCase()})`).join(', ')} does not fit this number of wheels. Correct the wheels on the truck’s page, or <a href={`#/tyres/${lost[0].id}`}>take it off</a>.</Notice>}
            <Panel flush title={`${fitted.size} of ${wheelsOf(wheels).length} recorded`}><Table rows={list} onRow={(r) => choose(r.position)} tone={(r) => (r.tyre && worn(r.tyre) ? 'red' : '')} columns={[{ key: 'w', label: 'Wheel', main: true, render: (r) => wheelName(r.position) }, { key: 't', label: 'Tyre', render: (r) => (r.tyre ? <>{r.tyre.serial_no}<small>{r.tyre.brand}</small></> : <span className="quiet">Not recorded</span>) }, { key: 's', label: 'State', render: (r) => (r.tyre ? <State tyre={r.tyre} /> : '–') }, { key: 'k', label: 'Has run', num: true, render: (r) => (r.tyre ? `${number(r.tyre.ran)} km` : '–') }]} /></Panel>
          </div>
        </div>
      )}</Loaded>
      {open?.kind && <MoveForm {...open} meters={service.data?.trucks} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.fit && <MoveForm kind="fit" tyre={open.fit} truckId={id} position={chosen} meters={service.data?.trucks} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.all && <CheckAll truck={truck} wheels={wheels} fitted={fitted} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.add && <AddTyres truck={truck} position={chosen} meters={service.data?.trucks} brands={load.data.brands.map((b) => b.brand).filter((b) => b !== 'No brand')} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.choose && <Dialog title="Fit from the store" note={wheelName(chosen)} onClose={() => setOpen(null)}><Table rows={store} onRow={(t) => setOpen({ fit: t })} columns={[{ key: 's', label: 'Serial number', main: true, render: (t) => t.serial_no }, { key: 'b', label: 'Brand', render: (t) => <>{t.brand || '–'}<small>{t.size}</small></> }, { key: 'r', label: 'Has run', num: true, render: (t) => <>{number(t.ran)} km{t.retreads > 0 && <small>retreaded {t.retreads} times</small>}</> }]} /></Dialog>}
    </Page>
  );
}

// ================================================================ one tyre
const eventNames = { fit: 'Fitted', remove: 'Taken off', check: 'Checked', retread: 'Sent for retreading', back: 'Back from retreading', scrap: 'Scrapped', burst: 'Burst' };
function TyreDetail({ id }) {
  const load = useLoad(`/tyres/${id}`);
  const can = useCan();
  const others = useLoad(can('fleet.write') ? '/tyres' : null);
  const lists = useMasters('vehicles');
  const service = useLoad('/service');
  const [kind, setKind] = useState('');
  const t = load.data;
  const seeCost = can('cash.view');
  return (
    <Page title={t ? <>{t.serial_no}<Tag tone={{ truck: 'blue', store: 'green', retread: 'amber', scrap: 'grey' }[t.place]}>{places[t.place]}</Tag></> : 'Tyre'} back={t?.vehicle_id ? [`tyres of ${t.vehicle_no}`, `#/tyres/truck/${t.vehicle_id}`] : ['tyres', '#/tyres']} note={t && [t.brand, t.size].filter(Boolean).join(', ')}
      actions={t && lists && others.data && can('fleet.write') && <>{allowed[t.place].map((k) => <Button key={k} kind={k === allowed[t.place][0] ? 'primary' : ['burst', 'scrap'].includes(k) ? 'quiet' : 'plain'} onClick={() => setKind(k)}>{moves[k].button}</Button>)}<Button kind="quiet" onClick={() => setKind('edit')}>Correct</Button></>}>
      <Loaded load={load}>{() => (
        <div className="stack">
          <Panel><Facts items={[t.vehicle_id && ['Truck', <Plate key="p" small no={t.vehicle_no} id={t.vehicle_id} />], t.position && ['Wheel', wheelName(t.position)], ['State', t.place === 'scrap' ? 'Scrapped' : <State key="s" tyre={t} />], ['Has run', `${number(t.ran)} km`], ['Bought on', fullDate(t.bought_on)], ['Retreaded', t.retreads ? `${t.retreads} time${t.retreads === 1 ? '' : 's'}` : 'Never'], seeCost && ['Cost so far', Number(t.cost) ? moneyExact(t.cost) : 'Not given'], seeCost && ['Cost for each km', t.cost_per_km ? perKm(t.cost_per_km) : 'After 1,000 km']]} />{t.notes && <p style={{ marginTop: 12 }}>{t.notes}</p>}</Panel>
          <Panel title="History" flush><Table rows={t.events} empty="Nothing has happened to this tyre yet." columns={[{ key: 'k', label: 'What', main: true, render: (e) => <>{eventNames[e.kind]}{e.notes && <small>{e.notes}</small>}</> }, { key: 'd', label: 'Date', render: (e) => fullDate(e.happened_on) }, { key: 'v', label: 'Truck and wheel', render: (e) => (e.vehicle_no ? <><Plate small no={e.vehicle_no} id={e.vehicle_id} /><small>{wheelName(e.position)}</small></> : '–') }, { key: 'm', label: 'Meter', num: true, render: (e) => (e.km !== null ? `${number(e.km)} km` : '–') },
            { key: 'r', label: 'Found', render: (e) => [e.ran_km !== null && `ran ${number(e.ran_km)} km`, e.depth !== null && `${Number(e.depth)} mm`, e.pressure !== null && `${e.pressure} PSI`, seeCost && e.amount !== null && money(e.amount)].filter(Boolean).join(', ') || '–' }]} /></Panel>
        </div>
      )}</Loaded>
      {kind === 'edit' && <FormDialog title="Correct this tyre" initial={{ serial_no: t.serial_no, brand: t.brand, size: t.size, bought_on: t.bought_on, price: t.price, notes: t.notes }} fields={[{ name: 'serial_no', label: 'Serial number', required: true }, { name: 'brand', label: 'Brand' }, { name: 'size', label: 'Size' }, { name: 'bought_on', label: 'Bought on', type: 'date', required: true }, can('cash.view') && { name: 'price', label: 'Price', type: 'money', hint: 'Used for cost per km. It does not change a shop’s bill.' }, { name: 'notes', label: 'Notes', wide: true }].filter(Boolean)} onClose={() => setKind('')} onSave={async (f) => { await api.put(`/tyres/${id}`, f); setKind(''); load.reload(); others.reload(); }} />}
      {kind && kind !== 'edit' && <MoveForm kind={kind} tyre={t} vehicles={lists.vehicles} tyres={others.data?.tyres} meters={service.data?.trucks} onClose={() => setKind('')} onSaved={() => { setKind(''); load.reload(); others.reload(); }} />}
    </Page>
  );
}

// ================================================================ all tyres
function Register() {
  const load = useLoad('/tyres');
  const trucks = useLoad('/vehicles');
  const can = useCan();
  const [tab, setTab] = useState('trucks');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const tyres = load.data?.tyres || [];
  const at = (place) => tyres.filter((t) => t.place === place);
  const seeMoney = can('cash.view');
  const rows = useMemo(() => {
    const by = new Map();
    for (const t of load.data?.tyres || []) if (t.vehicle_id) by.set(t.vehicle_id, [...(by.get(t.vehicle_id) || []), t]);
    return (trucks.data || []).filter((v) => v.ownership === 'own' || by.has(v.id)).map((v) => { const mine = by.get(v.id) || []; return { ...v, all: wheelsOf(v.wheels || 12).length, on: mine.length, worn: mine.filter(worn).length, unchecked: mine.filter((t) => !worn(t) && unchecked(t)).length }; })
      .sort((a, b) => b.worn - a.worn || b.unchecked - a.unchecked || b.on - a.on || a.vehicle_no.localeCompare(b.vehicle_no));
  }, [load.data, trucks.data]);
  const list = at(tab).filter((t) => matches(search, t.serial_no, t.brand, t.size));
  return (
    <Page title="Tyres" note={load.data && tyres.length > 0 ? `${tyres.length - at('scrap').length} tyres in use or in store` : undefined} actions={can('fleet.write') && <Button kind="primary" onClick={() => setAdding(true)}>Add tyres</Button>}>
      <Tabs value={tab} onChange={setTab} items={[['trucks', 'On trucks', at('truck').length], ['store', 'Store', at('store').length], ['retread', 'Retreading', at('retread').length], ['scrap', 'Scrapped'], ['brands', 'Brands']]} />
      {tab !== 'brands' && <div className="toolbar"><SearchBox value={search} onChange={setSearch} placeholder={tab === 'trucks' ? 'Truck or serial number' : 'Serial number or brand'} /></div>}
      <Loaded load={load}>{(d) => (tab === 'trucks' ? <Panel flush>{trucks.data && <Table rows={rows.filter((v) => matches(search, v.vehicle_no) || tyres.some((t) => t.vehicle_id === v.id && matches(search, t.serial_no)))} onRow={(v) => go(`/tyres/truck/${v.id}`)} tone={(v) => (v.worn ? 'red' : v.unchecked ? 'amber' : '')} empty="No truck matches." columns={[
        { key: 'v', label: 'Truck', main: true, render: (v) => <Plate small no={v.vehicle_no} market={v.ownership === 'market'} /> }, { key: 'o', label: 'Tyres recorded', render: (v) => (v.on ? `${v.on} of ${v.all}` : <span className="quiet">None yet</span>) }, { key: 'w', label: 'Worn', render: (v) => (v.worn ? <span className="tyre-state worn"><AlertTriangle size={14} aria-hidden />{v.worn} worn</span> : '–') }, { key: 'u', label: 'To check', render: (v) => (v.unchecked ? <span className="tyre-state unchecked"><CircleHelp size={14} aria-hidden />{v.unchecked} to check</span> : '–') }]} />}</Panel>
        : tab === 'brands' ? <Panel flush title="Which brand lasts" note="Counted once a tyre has run 1,000 km and has a price. Cheapest for each km first."><Table rows={d.brands} rowKey={(b) => b.brand} empty="Add tyres with their brand first." columns={[{ key: 'b', label: 'Brand', main: true, render: (b) => b.brand }, { key: 't', label: 'Tyres', num: true, render: (b) => b.tyres }, { key: 'k', label: 'Km run', num: true, render: (b) => number(b.km) }, seeMoney && { key: 'c', label: 'Cost for each km', num: true, render: (b) => (b.cost_per_km ? perKm(b.cost_per_km) : <span className="quiet">not enough km</span>) }]} /></Panel>
          : <Panel flush><Table rows={list} onRow={(t) => go(`/tyres/${t.id}`)} empty={{ store: 'The store is empty. Add tyres with their serial numbers, then fit them truck by truck.', retread: 'No tyre is away for retreading.', scrap: 'No tyre has been scrapped.' }[tab]} columns={[{ key: 's', label: 'Serial number', main: true, render: (t) => <strong>{t.serial_no}</strong> }, { key: 'b', label: 'Brand', render: (t) => <>{t.brand || '–'}<small>{t.size}</small></> }, tab !== 'scrap' && { key: 'n', label: 'Kind', render: (t) => (t.retreads ? <Tag tone="blue">Retreaded {t.retreads > 1 ? `${t.retreads} times` : ''}</Tag> : t.ran > 0 ? <Tag>Used</Tag> : <Tag tone="green">New</Tag>) }, { key: 'd', label: 'Depth', render: (t) => (t.last_depth === null ? '–' : `${Number(t.last_depth)} mm`) }, { key: 'k', label: 'Has run', num: true, render: (t) => `${number(t.ran)} km` }, seeMoney && { key: 'c', label: 'Cost', num: true, render: (t) => <>{Number(t.cost) ? money(t.cost) : '–'}{t.cost_per_km && <small>{perKm(t.cost_per_km)} a km</small>}</> }]} /></Panel>)}</Loaded>
      {adding && <AddTyres brands={(load.data?.brands || []).map((b) => b.brand).filter((b) => b !== 'No brand')} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); setTab('store'); load.reload(); }} />}
    </Page>
  );
}
export default function Tyres({ parts }) { return parts[0] === 'truck' && parts[1] ? <TruckWheels key={parts[1]} id={parts[1]} /> : parts[0] ? <TyreDetail key={parts[0]} id={parts[0]} /> : <Register />; }
