import { useState } from 'react';
import { queryString } from '../lib/api.js';
import { date, fullDate, money, moneyShort, number } from '../lib/format.js';
import { go, useLoad } from '../lib/hooks.js';
import { Count } from '../motion.jsx';
import { printPage } from '../lib/phone.js';
import { Button, DateRange, Loaded, Page, Panel, Plate, presets, Table } from '../ui.jsx';

const groups = [
  ['lost', 'Gone, or earned less than it could', 'In the dates above.'],
  ['stuck', 'Yours, but not with you yet', 'As it stands today.'],
  ['check', 'Someone should look at these', 'Each may have a good reason.']
];
function Line({ line }) {
  const dated = line.rows.some((r) => r.date);
  return (
    <details className="leak">
      <summary><span><strong>{line.title}</strong><small>{line.count} {line.count === 1 ? 'entry' : 'entries'}{line.rule ? `. ${line.rule}` : ''}</small></span><b>{line.amount ? <>{line.guess && <em>about </em>}{money(line.amount)}</> : line.days ? `${number(line.days)} days` : '–'}</b></summary>
      <Table rows={line.rows} rowKey={(_r, i) => i} max={10} onRow={(r) => go(r.link)} columns={[{ key: 'l', label: line.rows[0].plate ? 'Truck' : 'Name', main: true, render: (r) => (r.plate ? <Plate small no={r.label} /> : <strong>{r.label}</strong>) }, { key: 'd', label: 'Details', render: (r) => <>{r.detail || '–'}{dated && r.date && !line.rows[0].link.startsWith('/trips/') ? ` ${date(r.date)}` : ''}</> }, dated && line.rows[0].link.startsWith('/trips/') && { key: 'w', label: 'Date', render: (r) => date(r.date) }, line.amount > 0 && { key: 'a', label: 'Amount', num: true, render: (r) => (Number(r.amount) ? money(r.amount) : '–') }]} />
      <p className="leak-foot">{line.count > line.rows.length && `The ${line.rows.length} biggest of ${line.count} are listed. `}<a href={`#${line.link}`}>Open the full screen</a></p>
    </details>
  );
}
/** Money that went out, or has not come in, and that someone can do something about. */
export default function Leaks() {
  const [[from, to], setRange] = useState(() => presets()['Last 3 months']);
  const load = useLoad(`/reports/leaks${queryString({ from, to })}`);
  return (
    <Page title="Money to save" note={`${fullDate(from)} to ${fullDate(to)}`} actions={<><DateRange from={from} to={to} onChange={(a, b) => setRange([a, b])} /><Button onClick={() => printPage()}>Print</Button></>}>
      <Loaded load={load}>{(d) => {
        const clean = d.lines.filter((l) => !l.count);
        return <div className="stack">
          <div className="figures"><div><span>Gone in these dates</span><strong className={d.lost ? 'text-red' : ''}><Count id="save.lost">{moneyShort(d.lost)}</Count></strong><small>diesel, shortage, losses and challans</small></div><div><span>Stuck today</span><strong className={d.stuck ? 'text-amber' : ''}><Count id="save.stuck">{moneyShort(d.stuck)}</Count></strong><small>late, not billed, or with drivers</small></div></div>
          {groups.map(([key, title, note]) => { const lines = d.lines.filter((l) => l.group === key && l.count).sort((a, b) => b.amount - a.amount); return lines.length > 0 && <Panel key={key} flush title={title} note={note}>{lines.map((l) => <Line key={l.key} line={l} />)}</Panel>; })}
          {clean.length > 0 && <Panel title="Nothing found here"><ul className="clean">{clean.map((l) => <li key={l.key}>{l.title}</li>)}</ul></Panel>}
          <p className="quiet">One trip can be in more than one line, such as extra diesel and a loss, so the lines are not meant to be added up to a single exact figure.</p>
        </div>;
      }}</Loaded>
    </Page>
  );
}
