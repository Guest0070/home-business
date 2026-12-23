import { useEffect, useRef, useState } from 'react';
import { date, money, moneyShort } from './lib/format.js';

function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(640);
  useEffect(() => { const o = new ResizeObserver(([e]) => setWidth(Math.max(260, e.contentRect.width))); o.observe(ref.current); return () => o.disconnect(); }, []);
  return [ref, width];
}
const niceStep = (span) => { const raw = span / 4; const p = 10 ** Math.floor(Math.log10(raw || 1)); return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw); };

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
              <path d={shape(mid - bar - 1, Number(r.freight))} fill="var(--chart-1)" /><path d={shape(mid + 1, Number(r.expenses))} fill="var(--chart-2)" />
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
  return <ul className={`bars${names ? ' names' : ''}`}>{items.map((x) => <li key={x.key}><span>{x.label}</span><div className="track"><i className={Number(x.value) < 0 ? 'minus' : ''} style={{ width: `${Math.abs(Number(x.value)) / max * 100}%` }} /></div><b>{format(x.value)}</b></li>)}</ul>;
}
