import { useEffect, useRef, useState } from 'react';
import { date, money, moneyShort } from './lib/format.js';

export function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(640);
  useEffect(() => { const o = new ResizeObserver(([e]) => setWidth(Math.max(260, e.contentRect.width))); o.observe(ref.current); return () => o.disconnect(); }, []);
  return [ref, width];
}
export const niceStep = (span) => { const raw = span / 4; const p = 10 ** Math.floor(Math.log10(raw || 1)); return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw); };

/** Freight and costs side by side for each day or month; hover or tap for the exact figures. */
export function EarningsChart({ rows }) {
  const [ref, width] = useWidth();
  const [at, setAt] = useState(null);
  const monthly = rows[0]?.unit === 'month';
  const name = (r) => (monthly ? new Date(`${r.day}T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) : date(r.day));
  const height = 230; const left = 58; const bottom = 24; const top = 8;
  const max = Math.max(1, ...rows.flatMap((r) => [Number(r.freight), Number(r.expenses)]));
  const step = niceStep(max);
  const ceil = Math.ceil(max / step) * step;
  const y = (v) => top + (height - top - bottom) * (1 - v / ceil);
  const band = (width - left) / rows.length;
  const bar = Math.min(22, Math.max(1.5, (band - Math.min(6, band * 0.3)) / 2 - 1));
  const every = Math.ceil(rows.length / Math.floor((width - left) / 62));
  const shape = (x, v) => { const h = Math.max(0, y(0) - y(v)); const r = Math.min(4, bar / 2, h); return `M${x},${y(0)}v${-(h - r)}q0,${-r} ${r},${-r}h${bar - 2 * r}q${r},0 ${r},${r}v${h - r}z`; };
  return (
    <div className="chart" ref={ref} onMouseLeave={() => setAt(null)}>
      <div className="legend"><span><i style={{ background: 'var(--chart-1)' }} />Freight</span><span><i style={{ background: 'var(--chart-2)' }} />Trip costs</span></div>
      <svg viewBox={`0 0 ${width} ${height}`} height={height} role="img" aria-label={`Freight and trip costs, ${name(rows[0])} to ${name(rows.at(-1))}. The figures are in the tables below.`}>
        {Array.from({ length: Math.round(ceil / step) + 1 }, (_, i) => i * step).map((v) => <g key={v}><line className={v ? 'grid' : 'zero'} x1={left} x2={width} y1={y(v)} y2={y(v)} /><text x={left - 8} y={y(v) + 4} textAnchor="end">{moneyShort(v)}</text></g>)}
        {rows.map((r, i) => {
          const mid = left + band * (i + 0.5);
          return (
            <g key={r.day} onMouseEnter={() => setAt(i)} onClick={() => setAt(i)}>
              <rect x={left + band * i} y={top} width={band} height={height - top} fill={at === i ? 'var(--raised)' : 'transparent'} />
              <path className="grow" style={{ '--i': i / rows.length }} d={shape(mid - bar - 1, Number(r.freight))} fill="var(--chart-1)" /><path className="grow" style={{ '--i': i / rows.length }} d={shape(mid + 1, Number(r.expenses))} fill="var(--chart-2)" />
              {i % every === 0 && <text x={mid} y={height - 6} textAnchor="middle">{name(r)}</text>}
            </g>
          );
        })}
      </svg>
      {at !== null && rows[at] && <div className="tip" style={{ left: `clamp(0px, ${left + band * at - 60}px, calc(100% - 170px))` }}><strong>{name(rows[at])}</strong><br />{rows[at].trips} trips<br />Freight {money(rows[at].freight)}<br />Costs {money(rows[at].expenses)}<br />Left over {money(rows[at].profit)}</div>}
    </div>
  );
}
/** items: [{ key, label, value }]. Loss-making rows use the second colour and carry a minus sign. */
export function Bars({ items, format = moneyShort, names }) {
  const max = Math.max(1, ...items.map((x) => Math.abs(Number(x.value))));
  return <ul className={`bars${names ? ' names' : ''}`}>{items.map((x, i) => <li key={x.key} style={{ '--i': i / items.length }}><span>{x.label}</span><div className="track">{Number(x.value) !== 0 && <i className={Number(x.value) < 0 ? 'minus' : ''} style={{ width: `${Math.abs(Number(x.value)) / max * 100}%` }} />}</div><b>{format(x.value)}</b></li>)}</ul>;
}

const monthName = (iso, style = { month: 'short' }) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', style);
/** One measure for each month. The current month is drawn lighter because it is not finished. */
export function MonthBars({ rows, field, label, format }) {
  const [ref, width] = useWidth();
  const [at, setAt] = useState(null);
  const values = rows.map((r) => (r[field] === null ? null : Number(r[field])));
  const height = 250; const left = 62; const bottom = 40; const top = 22;
  const high = Math.max(0, ...values); const low = Math.min(0, ...values);
  const step = niceStep(high - low || 1);
  const ceil = Math.ceil((high || 1) / step) * step; const floor = Math.floor(low / step) * step;
  const y = (v) => top + (height - top - bottom) * ((ceil - v) / (ceil - floor));
  const band = (width - left) / rows.length;
  const bar = Math.min(44, band * 0.66);
  const wide = band >= 46;
  const shape = (x, v) => { const h = Math.abs(y(0) - y(v)); const r = Math.min(4, h); const up = v >= 0 ? -1 : 1; return `M${x},${y(0)}v${up * (h - r)}q0,${up * r} ${r},${up * r}h${bar - 2 * r}q${r},0 ${r},${-up * r}v${-up * (h - r)}z`; };
  const last = rows.length - 1;
  return (
    <div className="chart" ref={ref} onMouseLeave={() => setAt(null)}>
      <svg viewBox={`0 0 ${width} ${height}`} height={height} role="img" aria-label={`${label} for each of the last ${rows.length} months. The same figures are in the monthly table.`}>
        {Array.from({ length: Math.round((ceil - floor) / step) + 1 }, (_, i) => floor + i * step).map((v) => <g key={v}><line className={Math.abs(v) > step / 1e6 ? 'grid' : 'zero'} x1={left} x2={width} y1={y(v)} y2={y(v)} /><text x={left - 8} y={y(v) + 4} textAnchor="end">{format(v)}</text></g>)}
        {rows.map((r, i) => {
          const mid = left + band * (i + 0.5);
          const v = values[i];
          return (
            <g key={r.month} onMouseEnter={() => setAt(i)} onClick={() => setAt(i)}>
              <rect x={left + band * i} y={top - 14} width={band} height={height - top + 14} fill={at === i ? 'var(--raised)' : 'transparent'} />
              {v !== null && v !== 0 && <path key={field} className={v < 0 ? 'grow down' : 'grow'} style={{ '--i': i / rows.length }} d={shape(mid - bar / 2, v)} fill={i === last ? 'color-mix(in srgb, var(--chart-1) 45%, var(--panel))' : 'var(--chart-1)'} />}
              {wide && v !== null && v !== 0 && (i === last || v === high) && <text className="value" x={mid} y={y(Math.max(0, v)) - 5} textAnchor="middle">{format(v)}</text>}
              {(wide || i % 2 === last % 2) && <text x={mid} y={height - 22} textAnchor="middle">{monthName(r.month)}</text>}
              {(i === 0 || r.month.slice(5, 7) === '01') && <text x={mid} y={height - 6} textAnchor="middle">{r.month.slice(0, 4)}</text>}
              {i === last && r.month.slice(5, 7) !== '01' && <text x={width} y={height - 6} textAnchor="end">so far</text>}
            </g>
          );
        })}
      </svg>
      {at !== null && <div className="tip" style={{ left: `clamp(0px, ${left + band * at - 40}px, calc(100% - 150px))` }}><strong>{monthName(rows[at].month, { month: 'long', year: 'numeric' })}</strong><br />{label} {values[at] === null ? 'not known' : format(values[at])}<br />{rows[at].trips} trips</div>}
    </div>
  );
}

/** Half a year of days, darker for more trips. Shows quiet Sundays, rain weeks and gaps at a glance. */
export function DayGrid({ days }) {
  const [at, setAt] = useState(null);
  const max = Math.max(1, ...days.map((d) => d.trips));
  const level = (v) => (v ? Math.max(1, Math.ceil(v / max * 4)) : 0);
  const shade = (l) => (l ? `color-mix(in srgb, var(--chart-1) ${[0, 25, 50, 75, 100][l]}%, var(--panel))` : 'var(--grey-bg)');
  const weeks = Math.ceil(days.length / 7);
  const shown = at === null ? null : days[at];
  return (
    <div>
      <div className="daygrid-scroll"><div className="daygrid" style={{ '--weeks': weeks }} role="img" aria-label={`Trips on each day of the last ${weeks} weeks. The busiest day had ${max}.`} onMouseLeave={() => setAt(null)}>
        {['Mon', 'Wed', 'Fri', 'Sun'].map((d, i) => <span key={d} style={{ gridColumn: 1, gridRow: 2 + i * 2 }}>{d}</span>)}
        {days.map((d, i) => { const column = Math.floor(i / 7) + 2; return [d.day.endsWith('-01') || i === 0 ? i !== 0 || Number(d.day.slice(8)) < 20 ? <span key={`m${d.day}`} style={{ gridRow: 1, gridColumn: `${column} / span 3` }}>{monthName(d.day)}</span> : null : null, <i key={d.day} style={{ '--i': column / weeks, gridColumn: column, gridRow: i % 7 + 2, background: shade(level(d.trips)) }} data-at={at === i || undefined} onMouseEnter={() => setAt(i)} onClick={() => setAt(i)} />]; })}
      </div></div>
      <div className="daygrid-foot"><span>{shown ? `${new Date(`${shown.day}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}: ${shown.trips} trips, ${Math.round(shown.tons)} t` : 'Point at or tap a day'}</span><span className="key">0 {[0, 1, 2, 3, 4].map((l) => <i key={l} style={{ background: shade(l) }} />)} {max} trips</span></div>
    </div>
  );
}

/** Each own truck as a dot: how often it was out, and what it left over. */
export function TruckDots({ trucks, onOpen }) {
  const [ref, width] = useWidth();
  const [at, setAt] = useState(null);
  const dots = trucks.filter((t) => t.days > 0).map((t) => ({ ...t, x: t.busy / t.days * 100, y: Number(t.net_profit) }));
  if (!dots.length) return null;
  const height = 300; const left = 62; const bottom = 42; const top = 12;
  const maxX = Math.min(100, Math.ceil(Math.max(20, ...dots.map((d) => d.x)) / 10) * 10);
  const high = Math.max(1, ...dots.map((d) => d.y)); const low = Math.min(0, ...dots.map((d) => d.y));
  const step = niceStep(high - low);
  const ceil = Math.ceil(high / step) * step; const floor = Math.floor(low / step) * step;
  const x = (v) => left + (width - left - 14) * v / maxX; const y = (v) => top + (height - top - bottom) * (ceil - v) / (ceil - floor);
  const mean = (key) => dots.reduce((s, d) => s + d[key], 0) / dots.length;
  const spot = at === null ? null : dots[at];
  // Trucks can sit close together, so the nearest dot answers instead of whichever is on top.
  const nearest = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - box.left) * width / box.width; const py = (e.clientY - box.top) * height / box.height;
    const [i, gap] = dots.map((d, k) => [k, Math.hypot(x(d.x) - px, y(d.y) - py)]).sort((a, b) => a[1] - b[1])[0];
    return gap <= 28 ? i : null;
  };
  return (
    <div className="chart" ref={ref} onMouseLeave={() => setAt(null)}>
      <svg viewBox={`0 0 ${width} ${height}`} height={height} style={{ cursor: spot ? 'pointer' : undefined }} onMouseMove={(e) => setAt(nearest(e))} onClick={(e) => { const i = nearest(e); if (i !== null && i === at) onOpen(dots[i]); else setAt(i); }} role="img" aria-label="Own trucks by days in use and money left over. The same figures are in the table beside it.">
        {Array.from({ length: Math.round((ceil - floor) / step) + 1 }, (_, i) => floor + i * step).map((v) => <g key={v}><line className={Math.abs(v) > step / 1e6 ? 'grid' : 'zero'} x1={left} x2={width} y1={y(v)} y2={y(v)} /><text x={left - 8} y={y(v) + 4} textAnchor="end">{moneyShort(v)}</text></g>)}
        {Array.from({ length: maxX / 10 + 1 }, (_, i) => i * 10).filter((v) => width > 480 || v % 20 === 0).map((v) => <text key={v} x={x(v)} y={height - 24} textAnchor="middle">{v}%</text>)}
        <text x={(left + width) / 2} y={height - 5} textAnchor="middle">Days out on a trip</text>
        <line className="mean" x1={x(mean('x'))} x2={x(mean('x'))} y1={top} y2={y(floor)} /><line className="mean" x1={left} x2={width} y1={y(mean('y'))} y2={y(mean('y'))} />
        {dots.map((d, i) => <circle key={d.vehicle_id} className="dot" style={{ '--i': i / dots.length }} cx={x(d.x)} cy={y(d.y)} r={at === i ? 8 : 6} fill={d.y < 0 ? 'var(--chart-2)' : 'var(--chart-1)'} stroke="var(--panel)" strokeWidth={2} />)}
      </svg>
      <p className="quiet">Dashed lines are the average truck. Low and right means busy but not earning.</p>
      {spot && <div className="tip" style={{ left: `clamp(0px, ${x(spot.x) - 60}px, calc(100% - 180px))`, top: y(spot.y) > height / 2 ? 0 : 'auto', bottom: y(spot.y) > height / 2 ? 'auto' : 70 }}><strong>{spot.vehicle_no}</strong><br />Out {spot.busy} of {spot.days} days<br />Left over {money(spot.y)}<br />{spot.trips} trips{spot.kmpl ? `, ${spot.kmpl} km/l` : ''}</div>}
    </div>
  );
}
