import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, queryString } from '../lib/api.js';
import { date, dateTime, stages, words } from '../lib/format.js';
import { useCan, useDebounced, useLoad } from '../lib/hooks.js';
import { Button, Dialog, Loaded, Notice, Page, Panel, SearchBox, Table, Tag, useFeedback } from '../ui.jsx';

const show = (value, column) => {
  if (value === null || value === undefined || value === '') return '';
  if (['money', 'number'].includes(column.type)) return Number(value).toLocaleString('en-IN', { maximumFractionDigits: column.type === 'money' ? 2 : 3 });
  if (column.type === 'boolean') return value ? 'Yes' : 'No';
  if (column.type === 'date') return date(value);
  return column.key === 'status' ? stages[value] || words(value) : column.conditional || column.type === 'enum' ? words(value) : String(value);
};
const tone = (value, column) => {
  const c = column.conditional;
  if (c === 'profit') return Number(value) < 0 ? 'bad' : '';
  if (c === 'warning') return value ? 'warnc' : '';
  if (c === 'days') return Number(value) < 0 ? 'bad' : Number(value) <= 7 ? 'warnc' : '';
  if (c) return ['overdue', 'expired', 'behind', 'cancelled', 'blocked'].includes(value) ? 'bad' : ['due_soon', 'warning'].includes(value) ? 'warnc' : '';
  return '';
};

/** People write 1,200 and 24/12/2026. The server wants 1200 and 2026-12-24. */
const asTyped = (column, value) => {
  if (typeof value !== 'string') return value;
  if (['number', 'money'].includes(column.type)) return value.replace(/[₹,\s]/g, '').replace(/[०-९]/g, (d) => '०१२३४५६७८९'.indexOf(d));
  const d = column.type === 'date' && value.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  return d ? `${d[3]}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}` : value;
};
/** Excel wraps a cell that has a line break in quotes, so lines cannot simply be split. */
export function pastedCells(text) {
  const rows = [[]];
  const pattern = /(?:"((?:[^"]|"")*)"|([^\t\r\n]*))(\t|\r?\n|$)/gy;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    rows[rows.length - 1].push(m[1] === undefined ? m[2] : m[1].replaceAll('""', '"'));
    if (!m[3] || pattern.lastIndex >= text.length) break;
    if (m[3] !== '\t') rows.push([]);
  }
  return rows;
}

function Grid({ table, rows: incoming, sort, onSort, onSave, onPaste, onUndo, onHistory }) {
  const [at, setAt] = useState([0, 0]);
  const [edit, setEdit] = useState(null);
  // A search or sort that answers while someone is typing waits until that cell is done.
  const still = useRef(incoming);
  if (!edit) still.current = incoming;
  const rows = still.current;
  const box = useRef(null);
  const finished = useRef(false);
  const cols = table.columns;
  const offsets = useMemo(() => { let left = 0; return cols.map((c) => { if (!c.pinned) return null; const x = left; left += c.width || 128; return x; }); }, [cols]);
  const move = (r, c) => { const next = [Math.max(0, Math.min(rows.length - 1, at[0] + r)), Math.max(0, Math.min(cols.length - 1, at[1] + c))]; setAt(next); requestAnimationFrame(() => box.current?.querySelector('td.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })); };
  const start = (r, c, seed) => { const col = cols[c]; if (!col?.editable || !rows[r]) return; finished.current = false; setEdit({ row: rows[r], c, value: seed ?? (rows[r][col.key] ?? '') }); };
  const commit = (direction) => { if (finished.current || !edit) return; finished.current = true; const { row, c, value } = edit; setEdit(null); box.current?.focus(); onSave(row, cols[c], value); // the row itself, because the list may have been sorted or searched meanwhile
     if (direction) move(...direction); };
  const cancel = () => { finished.current = true; setEdit(null); box.current?.focus(); };
  const key = (e) => {
    if (edit) return;
    const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); onUndo(); } else if (arrows[e.key]) { e.preventDefault(); move(...arrows[e.key]); } else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); start(...at); } else if (e.key === 'Delete' && cols[at[1]]?.editable) { e.preventDefault(); onSave(rows[at[0]], cols[at[1]], ''); } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); start(...at, e.key === ' ' || ['enum', 'boolean', 'date'].includes(cols[at[1]]?.type) ? undefined : e.key); }
  };
  const editor = (col) => {
    const common = { autoFocus: true, value: String(edit.value ?? ''), onBlur: () => commit(), onKeyDown: (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); commit([1, 0]); } else if (e.key === 'Tab') { e.preventDefault(); commit([0, e.shiftKey ? -1 : 1]); } else if (e.key === 'Escape') cancel(); }, 'aria-label': col.label };
    if (col.type === 'enum' || col.type === 'boolean') return <select {...common} onChange={(e) => setEdit({ ...edit, value: e.target.value })}>{(col.type === 'boolean' ? ['true', 'false'] : ['', ...col.options]).map((o) => <option key={o} value={o}>{o === 'true' ? 'Yes' : o === 'false' ? 'No' : words(o)}</option>)}</select>;
    return <input {...common} type={col.type === 'date' ? 'date' : 'text'} inputMode={['number', 'money'].includes(col.type) ? 'decimal' : undefined} onChange={(e) => setEdit({ ...edit, value: e.target.value })} />;
  };
  return (
    <div className="sheet-wrap" ref={box} tabIndex={0} role="grid" aria-label={table.label} aria-rowcount={rows.length} onKeyDown={key} onPaste={(e) => { if (edit) return; e.preventDefault(); onPaste(at[0], at[1], pastedCells(e.clipboardData.getData('text/plain'))); }}>
      <table className="sheet"><thead><tr>{cols.map((c, i) => <th key={c.key} className={c.pinned ? 'pin' : ''} style={{ minWidth: c.width, maxWidth: c.width, left: offsets[i] ?? undefined }}><button type="button" tabIndex={-1} onClick={() => onSort(c.key)}>{c.label}{sort.sortBy === c.key ? (sort.sortDir === 'desc' ? ' ▼' : ' ▲') : ''}</button></th>)}</tr></thead>
        <tbody>{rows.map((row, r) => <tr key={row.id}>{cols.map((c, i) => { const editing = edit?.row.id === row.id && edit.c === i; const active = at[0] === r && at[1] === i; return <td key={c.key} role="gridcell" aria-selected={active} className={[c.pinned && 'pin', active && 'active', editing && 'editing', !c.editable && 'fixed', ['number', 'money'].includes(c.type) && 'right', tone(row[c.key], c)].filter(Boolean).join(' ')} style={{ minWidth: c.width, maxWidth: c.width, left: offsets[i] ?? undefined }} title={c.editable ? undefined : 'Changed on its own screen'} onClick={() => { setAt([r, i]); if (!edit) box.current.focus(); }} onDoubleClick={() => start(r, i)} onContextMenu={(e) => { e.preventDefault(); onHistory(row); }}>{editing ? editor(c) : show(row[c.key], c)}</td>; })}</tr>)}</tbody></table>
      {!rows.length && <p className="empty">No rows match.</p>}
    </div>
  );
}

function GoogleSheets({ table, onChanged }) {
  const load = useLoad('/google/status');
  const { attempt } = useFeedback();
  const [preview, setPreview] = useState(null);
  const s = load.data;
  const linked = s?.connectedSheets.find((x) => x.table_key === table.key);
  if (!s) return null;
  if (!s.configured) return <Panel title="Google Sheets"><p className="quiet">Not set up on this server. backend/.env.example on the server lists the Google settings it needs.</p></Panel>;
  const issues = preview ? [...preview.invalidRows, ...preview.conflicts] : [];
  return (
    <Panel title="Google Sheets" note={linked ? `${linked.name}, last sent ${dateTime(linked.last_pushed_at)}` : 'Work on this list in a linked Google Sheet. Nothing comes back without your say.'} actions={!s.connected ? <Button onClick={() => attempt(async () => { window.open((await api.get('/google/auth-url')).url, '_blank', 'noopener'); }, 'Sign in on the Google page, then refresh this one')}>Connect Google</Button> : linked ? <><a className="btn btn-plain" href={linked.spreadsheet_url} target="_blank" rel="noreferrer">Open</a><Button onClick={() => attempt(() => api.post(`/google/connected-sheets/${linked.id}/push`), (r) => `${r.rowsExported} rows sent`).then(load.reload)}>Send app data</Button><Button onClick={() => attempt(async () => setPreview(await api.post(`/google/connected-sheets/${linked.id}/preview`)))}>Check for changes</Button></> : <Button onClick={() => attempt(() => api.post(`/google/connected-sheets/${table.key}`), 'Google Sheet created').then(load.reload)}>Create linked sheet</Button>}>
      {preview && <div className="stack"><p>{preview.summary.newRecords} new, {preview.summary.updatedRecords} changed, {preview.summary.deletedRecords} removed in the sheet (never deleted here).</p>{issues.length > 0 && <Notice>{issues.slice(0, 6).map((i) => <div key={`${i.rowNumber}${i.reason}`}>Row {i.rowNumber}: {i.reason}</div>)}</Notice>}<div className="actions"><Button onClick={() => setPreview(null)}>Close</Button><Button kind="primary" disabled={issues.length > 0} onClick={() => attempt(() => api.post(`/google/connected-sheets/${linked.id}/confirm`, { preview_id: preview.previewId }), (r) => (r.message.includes('could not') ? r.message : `${r.created} added, ${r.updated} changed`)).then((r) => { if (r) { setPreview(null); load.reload(); onChanged(); } })}>Bring changes into the app</Button></div></div>}
    </Panel>
  );
}

export default function Sheet() {
  const tables = useLoad('/workspace/tables');
  const can = useCan();
  const { toast, attempt } = useFeedback();
  const [key, setKey] = useState('trips');
  const [view, setView] = useState({ search: '', quickFilter: '', sortBy: '', sortDir: 'asc', page: 1 });
  const search = useDebounced(view.search);
  const load = useLoad(`/workspace/${key}${queryString({ ...view, search, pageSize: 100 })}`);
  const views = useLoad(`/workspace/${key}/views`);
  const [rows, setRows] = useState([]);
  const undo = useRef([]);
  const [history, setHistory] = useState(null);
  const [name, setName] = useState('');
  const latest = useRef([]);
  const line = useRef(Promise.resolve());
  const showRows = (list) => { latest.current = list; setRows(list); };
  useEffect(() => { if (load.data) showRows(load.data.rows); }, [load.data]);
  const table = load.data?.table.key === key ? load.data.table : null;
  const set = (patch) => setView((v) => ({ ...v, page: 1, ...patch }));
  // One save at a time, in the order they were typed, each compared with what the last one left behind.
  const save = useCallback((edited, column, typed, remember = true) => { const work = async () => {
    const value = asTyped(column, typed);
    const row = latest.current.find((r) => r.id === edited.id) || edited;
    const old = row[column.key];
    if (String(old ?? '') === String(value ?? '')) return true;
    const result = await attempt(() => api.patch(`/workspace/${key}/${row.id}`, { field: column.key, value }));
    if (!result) return false;
    showRows(latest.current.map((r) => (r.id === row.id ? result.row : r)));
    if (remember) undo.current = [{ row: result.row, column, old, made: result.row[column.key] }, ...undo.current].slice(0, 600);
    return true;
  }; line.current = line.current.then(work, work); return line.current; }, [attempt, key]);
  const paste = async (r, c, cells) => {
    const work = cells.flatMap((line, y) => line.map((value, x) => ({ row: rows[r + y], column: table.columns[c + x], value: value.trim() }))).filter((w) => w.row && w.column?.editable);
    if (work.length > 300) { toast('Paste up to 300 cells at a time', 'red'); return; }
    let done = 0;
    for (const w of work) { if (!(await save(w.row, w.column, w.value))) break; done += 1; }
    toast(done === work.length ? `${done} cells pasted` : `Stopped after ${done} of ${work.length} cells. Fix that cell and paste the rest.`, done === work.length ? 'green' : 'red');
  };
  const undoing = useRef(Promise.resolve());
  const undoLast = () => { undoing.current = undoing.current.then(async () => { await line.current; const last = undo.current.shift(); if (!last) { toast('Nothing to undo', 'amber'); return; } const now = latest.current.find((r) => r.id === last.row.id) || last.row; if (String(now[last.column.key] ?? '') !== String(last.made ?? '')) { toast(`${last.column.label} was changed again since, so it was left alone`, 'amber'); return; } if (await save(now, last.column, last.old, false)) toast(`${last.column.label} put back`); else undo.current.unshift(last); }).catch(() => {}); };
  return (
    <Page title="Spreadsheet" note="Click a cell and type. Enter moves down, Tab moves right, Ctrl+Z undoes, and you can paste from Excel. Grey cells are changed on their own screen. Right-click a row to see its past edits.">
      <Loaded load={tables}>{({ tables: list }) => <div className="stack">
        <div className="toolbar" style={{ margin: 0 }}>
          <select aria-label="Sheet" value={key} onChange={(e) => { setKey(e.target.value); undo.current = []; setView({ search: '', quickFilter: '', sortBy: '', sortDir: 'asc', page: 1 }); }}>{list.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select>
          <SearchBox value={view.search} onChange={(v) => set({ search: v })} />
          <select aria-label="Filter" value={view.quickFilter} onChange={(e) => set({ quickFilter: e.target.value })}><option value="">All rows</option>{Object.entries(table?.quickFilters || {}).map(([k, q]) => <option key={k} value={k}>{q.label}</option>)}</select>
          {views.data?.length > 0 && <select aria-label="Saved views" value="" onChange={(e) => { const v = views.data.find((x) => x.id === e.target.value); if (v) set(v.view_config); }}><option value="">Saved views</option>{views.data.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>}
          <Button onClick={undoLast}>Undo</Button><Button onClick={() => setName(' ')}>Save this view</Button><Button onClick={() => attempt(() => api.download(`/workspace/${key}/export.csv${queryString({ ...view, page: '' })}`, `${key}.csv`))}>CSV</Button>
        </div>
        {load.error && <Notice>{load.error.message}</Notice>}
        {table && <Grid key={key} table={table} rows={rows} sort={view} onSort={(k) => set({ sortBy: k, sortDir: view.sortBy === k && view.sortDir === 'asc' ? 'desc' : 'asc' })} onSave={save} onPaste={paste} onUndo={undoLast} onHistory={(row) => attempt(async () => setHistory(await api.get(`/workspace/${key}/${row.id}/history`)))} />}
        {load.data && <div className="actions"><Button disabled={view.page <= 1} onClick={() => set({ page: view.page - 1 })}>Previous</Button><span className="quiet">{load.data.total} rows, page {load.data.page} of {load.data.totalPages}</span><Button disabled={view.page >= load.data.totalPages} onClick={() => set({ page: view.page + 1 })}>Next</Button></div>}
        {can('google.sync') && table && <GoogleSheets key={`g${key}`} table={table} onChanged={load.reload} />}
      </div>}</Loaded>
      {history && <Dialog title="Edits made in this sheet" onClose={() => setHistory(null)}><Table rows={history} empty="This row has not been edited here." columns={[{ key: 'f', label: 'Cell', render: (h) => words(h.field_name) }, { key: 'c', label: 'Change', render: (h) => <>{h.old_value || 'blank'} to <strong>{h.new_value || 'blank'}</strong></> }, { key: 'w', label: 'Who', render: (h) => <>{h.edited_by_name}<small>{dateTime(h.created_at)}</small></> }]} /></Dialog>}
      {name && <Dialog title="Save this view" note="Keeps the search, filter and sorting." onClose={() => setName('')} foot={<Button kind="primary" disabled={name.trim().length < 2} onClick={async () => { const { page, ...config } = view; if (await attempt(() => api.post(`/workspace/${key}/views`, { name: name.trim(), view_config: config }), 'View saved')) { setName(''); views.reload(); } }}>Save view</Button>}><label className="field"><span>Name</span><input autoFocus value={name.trimStart()} onChange={(e) => setName(e.target.value || ' ')} /></label>{views.data?.map((v) => <div key={v.id} className="actions"><Tag>{v.name}</Tag><Button kind="quiet" onClick={() => attempt(() => api.del(`/workspace/${key}/views/${v.id}`), 'View deleted').then(views.reload)}>Delete</Button></div>)}</Dialog>}
    </Page>
  );
}
