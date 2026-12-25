import { useState } from 'react';
import { niceStep, useWidth } from '../charts.jsx';
import { date, money, moneyShort } from '../lib/format.js';
import { useLoad } from '../lib/hooks.js';
import { Empty, Loaded, Notice, Page, Panel, Tag } from '../ui.jsx';
import './money-pages.css';

const span = (w) => `${date(w.from)} to ${date(w.to)}`;
/** The lowest point inside a week. On the same day money out is counted first, to be on the safe side. */
function lowest(week, start) {
  let now = start; let low = { amount: start, date: week.from };
  for (const r of [...week.rows].sort((a, b) => a.date.localeCompare(b.date) || b.side.localeCompare(a.side))) { now += r.side === 'in' ? r.amount : -r.amount; if (now < low.amount) low = { amount: now, date: r.date }; }
  return low;
}

/** Steps: each week goes up by what comes in, down by what goes out, and carries its balance to the next. */
function WeekSteps({ start, weeks }) {
  const [ref, width] = useWidth();
  const [at, setAt] = useState(null);
  const height = 270; const left = 62; const bottom = 26; const topGap = 24;
  const steps = weeks.map((w, i) => { const open = i ? weeks[i - 1].balance : start; return { ...w, open, peak: open + w.in }; });
  const all = [0, start, ...steps.flatMap((s) => [s.peak, s.balance])];
  const step = niceStep(Math.max(...all) - Math.min(...all) || 1);
  const ceil = Math.ceil(Math.max(...all) / step) * step || step; const floor = Math.floor(Math.min(...all) / step) * step;
  const y = (v) => topGap + (height - topGap - bottom) * (ceil - v) / (ceil - floor);
  const band = (width - left) / 4; const bar = Math.min(30, band * 0.24);
  // something too small to see still gets a thin mark; nothing at all lets the balance line run on
  const block = (x, from, to, colour, name) => {
    if (from === to) return <path key={name} className={`level${from < 0 ? ' below' : ''}`} d={`M${x - 2},${y(from)}h${bar + 4}`} />;
    const h = Math.max(Math.abs(y(from) - y(to)), 2.5);
    return <rect key={name} className="grow" x={x} y={Math.min(y(from), y(to))} width={bar} height={h} rx={Math.min(3, h / 2)} fill={colour} />;
  };
  return (
    <div className="chart" ref={ref} onMouseLeave={() => setAt(null)}>
      <div className="legend"><span><i style={{ background: 'var(--chart-1)' }} />Money in</span><span><i style={{ background: 'var(--chart-2)' }} />Money out</span><span><i className="line-key" />Bank balance</span></div>
      <svg viewBox={`0 0 ${width} ${height}`} height={height} role="img" aria-label={`Bank balance over four weeks, from ${moneyShort(start)} to ${moneyShort(weeks[3].balance)}. The figures are in the weeks below.`}>
        {floor < 0 && <rect x={left} y={y(0)} width={width - left} height={y(floor) - y(0)} fill="var(--red-bg)" />}
        {Array.from({ length: Math.round((ceil - floor) / step) + 1 }, (_, i) => floor + i * step).map((v) => <g key={v}><line className={Math.abs(v) > step / 1e6 ? 'grid' : 'zero'} x1={left} x2={width} y1={y(v)} y2={y(v)} /><text x={left - 8} y={y(v) + 4} textAnchor="end">{moneyShort(v)}</text></g>)}
        {steps.map((s, i) => { const x0 = left + band * i; const mid = x0 + band * 0.42; const xi = mid - bar - 1; const xo = mid + 1; return (
          <g key={s.from} onMouseEnter={() => setAt(i)} onClick={() => setAt(i)}>
            <rect x={x0} y={topGap - 20} width={band} height={height - topGap + 20} fill={at === i ? 'color-mix(in srgb, var(--line) 35%, transparent)' : 'transparent'} />
            {block(xi, s.open, s.peak, 'var(--chart-1)', 'in')}{block(xo, s.peak, s.balance, 'var(--chart-2)', 'out')}
            <path className={`level${s.balance < 0 ? ' below' : ''}`} d={`M${xo + bar + 2},${y(s.balance)}H${i < 3 ? x0 + band * 1.42 - bar - 3 : width}`} />
            <path className={`level${s.open < 0 ? ' below' : ''}`} d={`M${i ? xi - 2 : left},${y(s.open)}H${xi - 2}`} />
            <text className={`value${s.balance < 0 ? ' below' : ''}`} x={x0 + band - 4} y={y(s.balance) + (s.balance < s.open ? 17 : -7)} textAnchor="end">{moneyShort(s.balance)}</text>
            <text x={mid} y={height - 6} textAnchor="middle">{date(s.from).replace(/ \d{4}$/, '')}</text>
          </g>); })}
      </svg>
      {at !== null && <div className="tip" style={{ left: `clamp(0px, ${left + band * at - 20}px, calc(100% - 180px))` }}><strong>{span(steps[at])}</strong><br />Starts at {money(steps[at].open)}<br />In {money(steps[at].in)}<br />Out {money(steps[at].out)}<br />Ends at {money(steps[at].balance)}</div>}
    </div>
  );
}
const Lines = ({ title, rows, total, empty }) => (
  <div><h3>{title} <span>{money(total)}</span></h3>{rows.length === 0 ? <p className="quiet">{empty}</p> : <ul className="flow">{rows.map((r, i) => <li key={`${r.link}${r.name}${i}`}><a href={`#${r.link}`}>{r.name}</a><span>{!r.sure && <Tag>Guess</Tag>} <b>{money(r.amount)}</b><small>{date(r.date)}</small></span></li>)}</ul>}</div>
);
export default function Cashflow() {
  const load = useLoad('/cashflow');
  return (
    <Page title="Next four weeks" note="What should come in and go out, and what is left in the bank. Parties are expected on the day they usually pay, not on the due date.">
      <Loaded load={load}>{({ start, weeks }) => {
        const lows = weeks.map((w, i) => lowest(w, i ? weeks[i - 1].balance : start));
        const bad = weeks.findIndex((w) => w.balance < 0);
        const dip = weeks.findIndex((w, i) => w.balance >= 0 && lows[i].amount < 0);
        const biggest = bad >= 0 && weeks[bad].rows.filter((r) => r.side === 'out')[0];
        if (!weeks.some((w) => w.rows.length) && !start) return <Panel><Empty>Nothing to show yet. Add your bank accounts, invoices, loans and shops, and the next four weeks fill in by themselves.</Empty></Panel>;
        return <div className="stack">
          {bad >= 0 && <Notice>The bank goes below zero in the week of {span(weeks[bad])}. You will be about {money(-weeks[bad].balance)} short.{biggest && ` The biggest payment that week is ${biggest.name}, ${money(biggest.amount)}.`} Ask parties to pay earlier, or move a payment.</Notice>}
          {dip >= 0 && (bad < 0 || dip < bad) && <Notice tone="amber">Around {date(lows[dip].date)} the bank may drop to {money(lows[dip].amount)} for a few days, before money comes in that week.</Notice>}
          <Panel title={`${money(start)} in the bank now`} note={<><a href="#/bank">All bank accounts together</a></>}><WeekSteps start={start} weeks={weeks} /></Panel>
          <p className="quiet">“Guess” means the day or the amount is not fixed. EMIs and promised payments are not guesses. Bills in dispute are left out.</p>
          {weeks.map((w, i) => <Panel key={w.from} className={w.balance < 0 ? 'week-red' : ''} title={span(w)} note={i === 0 ? 'This week' : undefined} actions={<p className={`week-end${w.balance < 0 ? ' text-red' : ''}`}>{w.balance < 0 ? 'Short at the end' : 'Left at the end'} <strong>{money(w.balance)}</strong></p>}>
            <div className="cols cols-2"><Lines title="In" total={w.in} rows={w.rows.filter((r) => r.side === 'in')} empty="Nothing expected." /><Lines title="Out" total={w.out} rows={w.rows.filter((r) => r.side === 'out')} empty="Nothing to pay." /></div></Panel>)}
        </div>;
      }}</Loaded>
    </Page>
  );
}
