import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  Gauge,
  History,
  LayoutDashboard,
  RefreshCw,
  Save,
  Search,
  Sheet,
  Sparkles,
  UploadCloud,
  Workflow
} from 'lucide-react';
import { api, downloadApiFile } from '../api/client.js';
import SpreadsheetGrid from '../components/SpreadsheetGrid.jsx';

const money = (value) => `Rs ${Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

function useDebouncedValue(value, delay = 350) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function buildParams({ search, page, pageSize, sortBy, sortDir, quickFilter }) {
  const params = new URLSearchParams();
  if (search) params.set('search', search);
  params.set('page', String(page));
  params.set('pageSize', String(pageSize));
  if (sortBy) params.set('sortBy', sortBy);
  if (sortDir) params.set('sortDir', sortDir);
  if (quickFilter) params.set('quickFilter', quickFilter);
  return params;
}

function groupTables(tables) {
  return tables.reduce((groups, table) => {
    const key = table.group || 'Other';
    groups[key] = groups[key] || [];
    groups[key].push(table);
    return groups;
  }, {});
}

export default function Workspace({ setPage }) {
  const [tables, setTables] = useState([]);
  const [activeTableKey, setActiveTableKey] = useState('trips');
  const [rows, setRows] = useState([]);
  const [page, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  const [quickFilter, setQuickFilter] = useState('');
  const [sortBy, setSortBy] = useState('');
  const [sortDir, setSortDir] = useState('asc');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [selectedRowIds, setSelectedRowIds] = useState(new Set());
  const [views, setViews] = useState([]);
  const [viewName, setViewName] = useState('');
  const [historyRow, setHistoryRow] = useState(null);
  const [history, setHistory] = useState([]);
  const [undoStack, setUndoStack] = useState([]);
  const [insights, setInsights] = useState(null);
  const [sheetsStatus, setSheetsStatus] = useState(null);
  const [automation, setAutomation] = useState(null);
  const [syncPreview, setSyncPreview] = useState(null);
  const [sheetJob, setSheetJob] = useState({
    name: '',
    sheet_name_pattern: '',
    folder_name: 'Coal TMS',
    schedule_label: 'Manual export',
    sync_mode: 'export_only'
  });

  const activeTable = useMemo(
    () => tables.find((table) => table.key === activeTableKey) || tables[0],
    [tables, activeTableKey]
  );
  const activeConnectedSheet = useMemo(
    () => (sheetsStatus?.connectedSheets || []).find((sheet) => sheet.table_key === activeTableKey),
    [sheetsStatus, activeTableKey]
  );
  const tableGroups = useMemo(() => groupTables(tables), [tables]);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    let live = true;
    async function loadShell() {
      setError('');
      try {
        const [tableResult, insightResult, sheetsResult, automationResult] = await Promise.all([
          api('/workspace/tables'),
          api('/workspace/insights'),
          api('/google/status'),
          api('/workspace/automation/blueprint')
        ]);
        if (!live) return;
        setTables(tableResult.tables);
        setInsights(insightResult);
        setSheetsStatus(sheetsResult);
        setAutomation(automationResult);
      } catch (loadError) {
        if (live) setError(loadError.message);
      }
    }
    loadShell();
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!activeTableKey) return;
    let live = true;
    async function loadRows() {
      setLoading(true);
      setError('');
      try {
        const params = buildParams({
          search: debouncedSearch,
          page,
          pageSize,
          sortBy,
          sortDir,
          quickFilter
        });
        const result = await api(`/workspace/${activeTableKey}?${params.toString()}`);
        if (!live) return;
        setRows(result.rows);
        setTotal(result.total);
        setSelectedRowIds(new Set());
      } catch (loadError) {
        if (live) setError(loadError.message);
      } finally {
        if (live) setLoading(false);
      }
    }
    loadRows();
    return () => {
      live = false;
    };
  }, [activeTableKey, debouncedSearch, page, pageSize, sortBy, sortDir, quickFilter]);

  useEffect(() => {
    if (!activeTableKey) return;
    api(`/workspace/${activeTableKey}/views`)
      .then(setViews)
      .catch(() => setViews([]));
  }, [activeTableKey]);

  function switchTable(key) {
    setActiveTableKey(key);
    setPageNumber(1);
    setQuickFilter('');
    setSortBy('');
    setSortDir('asc');
    setMessage('');
    setUndoStack([]);
    setSyncPreview(null);
  }

  function sortColumn(key) {
    setSortBy((current) => {
      if (current !== key) {
        setSortDir('asc');
        return key;
      }
      setSortDir((direction) => direction === 'asc' ? 'desc' : 'asc');
      return key;
    });
  }

  async function saveCell(rowId, field, value, { trackUndo = true } = {}) {
    const previousRow = rows.find((row) => row.id === rowId);
    const previousValue = previousRow?.[field];
    if (String(previousValue ?? '') === String(value ?? '')) return;
    const result = await api(`/workspace/${activeTableKey}/${rowId}`, {
      method: 'PATCH',
      body: { field, value }
    });
    setRows((current) => current.map((row) => row.id === rowId ? result.row : row));
    if (trackUndo) {
      setUndoStack((current) => [{ rowId, field, oldValue: previousValue, newValue: value }, ...current].slice(0, 30));
    }
    setMessage(`Saved ${field}`);
  }

  async function pasteCells(startRow, startCol, matrix) {
    if (!activeTable) return;
    const operations = [];
    matrix.forEach((line, rowOffset) => {
      line.forEach((value, colOffset) => {
        const row = rows[startRow + rowOffset];
        const column = activeTable.columns[startCol + colOffset];
        if (row && column?.editable) operations.push({ rowId: row.id, field: column.key, value });
      });
    });
    if (operations.length > 200) {
      setError('Paste is limited to 200 editable cells at once for safety.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      for (const operation of operations) {
        await saveCell(operation.rowId, operation.field, operation.value);
      }
      setMessage(`Pasted ${operations.length} cells`);
    } catch (pasteError) {
      setError(pasteError.message);
    } finally {
      setLoading(false);
    }
  }

  async function undoLast() {
    const [last, ...rest] = undoStack;
    if (!last) {
      setMessage('Nothing to undo');
      return;
    }
    setUndoStack(rest);
    await saveCell(last.rowId, last.field, last.oldValue, { trackUndo: false });
    setMessage(`Undo restored ${last.field}`);
  }

  async function saveView() {
    if (!viewName.trim()) {
      setError('Give this saved view a name.');
      return;
    }
    const saved = await api(`/workspace/${activeTableKey}/views`, {
      method: 'POST',
      body: {
        name: viewName.trim(),
        view_config: { search, quickFilter, sortBy, sortDir, pageSize }
      }
    });
    setViews((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
    setViewName('');
    setMessage('Saved view');
  }

  function applyView(view) {
    const config = view.view_config || {};
    setSearch(config.search || '');
    setQuickFilter(config.quickFilter || '');
    setSortBy(config.sortBy || '');
    setSortDir(config.sortDir || 'asc');
    setPageSize(config.pageSize || 100);
    setPageNumber(1);
  }

  async function openHistory(row) {
    setHistoryRow(row);
    setHistory([]);
    const result = await api(`/workspace/${activeTableKey}/${row.id}/history`);
    setHistory(result);
  }

  function exportCurrent() {
    const params = buildParams({
      search: debouncedSearch,
      page: 1,
      pageSize: 5000,
      sortBy,
      sortDir,
      quickFilter
    });
    downloadApiFile(`/workspace/${activeTableKey}/export.csv?${params.toString()}`, `${activeTableKey}-workspace.csv`)
      .catch((downloadError) => setError(downloadError.message));
  }

  async function refreshGoogleStatus() {
    const status = await api('/google/status');
    setSheetsStatus(status);
    return status;
  }

  async function connectGoogle() {
    try {
      const result = await api('/google/auth-url');
      window.open(result.url, '_blank', 'noopener,noreferrer');
      setMessage('Google sign-in opened. Come back here after approving access, then press Refresh.');
    } catch (connectError) {
      setError(connectError.message);
    }
  }

  async function createSheetJob(event) {
    event.preventDefault();
    if (!activeTable) return;
    try {
      const created = await api(`/google/connected-sheets/${activeTable.key}`, {
        method: 'POST',
        body: {
          name: sheetJob.name || `Coal TMS - ${activeTable.label}`,
          sync_mode: 'two_way_preview',
          view_config: { search, quickFilter, sortBy, sortDir, pageSize }
        }
      });
      await refreshGoogleStatus();
      setSheetJob({
        name: '',
        sheet_name_pattern: '',
        folder_name: 'Coal TMS',
        schedule_label: 'Manual export',
        sync_mode: 'export_only'
      });
      setMessage(`Linked Google Sheet created: ${created.connectedSheet.name}`);
    } catch (sheetError) {
      setError(sheetError.message);
    }
  }

  async function pushSheet() {
    if (!activeConnectedSheet) return;
    try {
      const result = await api(`/google/connected-sheets/${activeConnectedSheet.id}/push`, { method: 'POST' });
      await refreshGoogleStatus();
      setMessage(`Pushed ${result.rowsExported || 0} rows to Google Sheets.`);
    } catch (pushError) {
      setError(pushError.message);
    }
  }

  async function previewSheetSync() {
    if (!activeConnectedSheet) return;
    try {
      const result = await api(`/google/connected-sheets/${activeConnectedSheet.id}/preview`, { method: 'POST' });
      setSyncPreview(result);
      setMessage('Sheet sync preview is ready.');
    } catch (previewError) {
      setError(previewError.message);
    }
  }

  async function confirmSheetSync() {
    if (!activeConnectedSheet || !syncPreview?.previewId) return;
    try {
      const result = await api(`/google/connected-sheets/${activeConnectedSheet.id}/confirm`, {
        method: 'POST',
        body: { preview_id: syncPreview.previewId }
      });
      setSyncPreview(null);
      await refreshGoogleStatus();
      setMessage(`${result.created || 0} created and ${result.updated || 0} updated from Google Sheets.`);
      setPageNumber(1);
    } catch (confirmError) {
      setError(confirmError.message);
    }
  }

  return (
    <div className="workspace-page space-y-4">
      <section className="workspace-hero glass glass-card">
        <div>
          <div className="workspace-kicker">Dual Mode Transport OS</div>
          <h2>Spreadsheet operations without losing the dashboard brain.</h2>
          <p>
            PostgreSQL remains the source of truth. This mode gives dispatch, accounts, and owners an Excel-familiar way to clean, filter, edit, export, audit, and scale daily logistics work.
          </p>
        </div>
        <div className="workspace-mode-actions">
          <button className="btn-muted" onClick={() => setPage('dashboard')}>
            <LayoutDashboard size={16} /> Dashboard Mode
          </button>
          <button className="btn-primary">
            <Sheet size={16} /> Spreadsheet Mode
          </button>
        </div>
      </section>

      <div className="workspace-insight-grid">
        <div className="workspace-insight-card">
          <Gauge size={18} />
          <span>Avg CPT</span>
          <strong>{money(insights?.avg_cost_per_ton)}</strong>
        </div>
        <div className="workspace-insight-card">
          <Sparkles size={18} />
          <span>Avg EPK</span>
          <strong>{money(insights?.avg_earning_per_km)}</strong>
        </div>
        <div className="workspace-insight-card">
          <Workflow size={18} />
          <span>Exceptions</span>
          <strong>{Number(insights?.delivery_pressure || 0) + Number(insights?.document_pressure || 0) + Number(insights?.diesel_flags || 0)}</strong>
        </div>
        <div className="workspace-insight-card">
          <Bot size={18} />
          <span>Sheets Sync</span>
          <strong>{sheetsStatus?.connected ? 'Connected' : 'Needs OAuth'}</strong>
        </div>
      </div>

      {error && <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
      {message && <div className="rounded border px-3 py-2 text-sm" style={{ borderColor: 'var(--border)', color: 'var(--text)' }}>{message}</div>}

      <div className="workspace-layout">
        <aside className="workspace-side glass glass-card">
          <div className="workspace-side-title">Operational Sheets</div>
          {Object.entries(tableGroups).map(([group, items]) => (
            <section key={group}>
              <div className="workspace-group-label">{group}</div>
              <div className="space-y-1">
                {items.map((table) => (
                  <button
                    key={table.key}
                    className={`workspace-table-button ${activeTableKey === table.key ? 'workspace-table-active' : ''}`}
                    onClick={() => switchTable(table.key)}
                  >
                    <span>{table.label}</span>
                    <small>{table.description}</small>
                  </button>
                ))}
              </div>
            </section>
          ))}

          <div className="workspace-side-title mt-5">Saved Views</div>
          <div className="space-y-2">
            <div className="flex gap-2">
              <input placeholder="View name" value={viewName} onChange={(event) => setViewName(event.target.value)} />
              <button className="btn-muted px-3" onClick={saveView} title="Save current view">
                <Save size={16} />
              </button>
            </div>
            {views.length === 0 ? (
              <div className="workspace-muted">Save search, filter, sort, and row size as a view.</div>
            ) : views.map((view) => (
              <button key={view.id} className="workspace-view-button" onClick={() => applyView(view)}>
                {view.name}
              </button>
            ))}
          </div>
        </aside>

        <section className="workspace-main glass glass-card">
          <div className="workspace-toolbar">
            <div>
              <h3>{activeTable?.label || 'Workspace'}</h3>
              <p>{activeTable?.description}</p>
            </div>
            <div className="workspace-toolbar-actions">
              <button className="btn-muted" onClick={() => setPageNumber(1)}>
                <RefreshCw size={16} /> Refresh
              </button>
              <button className="btn-muted" onClick={undoLast}>
                Undo
              </button>
              <button className="btn-primary" onClick={exportCurrent}>
                <Download size={16} /> CSV
              </button>
            </div>
          </div>

          <div className="workspace-filters">
            <label className="workspace-search">
              <Search size={16} />
              <input placeholder="Search this sheet..." value={search} onChange={(event) => {
                setSearch(event.target.value);
                setPageNumber(1);
              }} />
            </label>
            <select value={quickFilter} onChange={(event) => {
              setQuickFilter(event.target.value);
              setPageNumber(1);
            }}>
              <option value="">All rows</option>
              {Object.entries(activeTable?.quickFilters || {}).map(([key, filter]) => (
                <option key={key} value={key}>{filter.label}</option>
              ))}
            </select>
            <select value={pageSize} onChange={(event) => {
              setPageSize(Number(event.target.value));
              setPageNumber(1);
            }}>
              <option value={50}>50 rows</option>
              <option value={100}>100 rows</option>
              <option value={200}>200 rows</option>
              <option value={500}>500 rows</option>
            </select>
          </div>

          <SpreadsheetGrid
            table={activeTable}
            rows={rows}
            loading={loading}
            sortBy={sortBy}
            sortDir={sortDir}
            selectedRowIds={selectedRowIds}
            setSelectedRowIds={setSelectedRowIds}
            onSort={sortColumn}
            onSaveCell={saveCell}
            onPasteCells={pasteCells}
            onOpenHistory={openHistory}
            onUndo={undoLast}
          />

          <div className="workspace-pager">
            <span>{total.toLocaleString('en-IN')} rows / page {page} of {totalPages}</span>
            <div className="flex gap-2">
              <button className="btn-muted px-3 py-2" disabled={page <= 1} onClick={() => setPageNumber((current) => Math.max(1, current - 1))}>Previous</button>
              <button className="btn-muted px-3 py-2" disabled={page >= totalPages} onClick={() => setPageNumber((current) => Math.min(totalPages, current + 1))}>Next</button>
            </div>
          </div>
        </section>
      </div>

      <section className="workspace-roadmap glass glass-card">
        <div>
          <h3><Workflow size={17} /> Automation Foundation</h3>
          <p>{automation?.triggers?.length || 0} trigger types and {automation?.actions?.length || 0} action types are modeled for the workflow engine.</p>
        </div>
        <form className="workspace-sheet-job" onSubmit={createSheetJob}>
          <h3><Sheet size={17} /> Google Sheets Connected Mode</h3>
          <p>
            {sheetsStatus?.mode || 'Google Sheets is an operational input and collaboration layer. PostgreSQL stays authoritative.'}
          </p>
          <div className="workspace-sheet-job-grid">
            {!sheetsStatus?.configured && (
              <div className="workspace-sync-warning">
                <AlertTriangle size={16} />
                Add Google OAuth environment variables before connecting live Sheets.
              </div>
            )}
            {sheetsStatus?.configured && !sheetsStatus?.connected && (
              <button className="btn-primary" type="button" onClick={connectGoogle}>
                <Cloud size={16} /> Connect Google
              </button>
            )}
            <button className="btn-muted" type="button" onClick={refreshGoogleStatus}>
              <RefreshCw size={16} /> Refresh
            </button>
            {activeConnectedSheet ? (
              <>
                <button className="btn-muted" type="button" onClick={() => window.open(activeConnectedSheet.spreadsheet_url, '_blank', 'noopener,noreferrer')}>
                  <ExternalLink size={16} /> Open Sheet
                </button>
                <button className="btn-muted" type="button" onClick={pushSheet}>
                  <UploadCloud size={16} /> Push App Data
                </button>
                <button className="btn-primary" type="button" onClick={previewSheetSync}>
                  Update From Sheets
                </button>
              </>
            ) : (
              <>
                <input
                  placeholder={`Coal TMS - ${activeTable?.label || 'Sheet'}`}
                  value={sheetJob.name}
                  onChange={(event) => setSheetJob({ ...sheetJob, name: event.target.value })}
                />
                <button className="btn-muted" type="submit" disabled={!sheetsStatus?.configured || !sheetsStatus?.connected}>
                  Create Linked Google Sheet
                </button>
              </>
            )}
          </div>
          <div className="workspace-muted">
            {(sheetsStatus?.connectedSheets || []).length} connected sheets / {activeConnectedSheet?.last_status || 'no sheet linked for this table'}
          </div>
          {syncPreview && (
            <div className="workspace-sync-preview">
              <div className="workspace-sync-preview-head">
                <strong>Sync Preview</strong>
                {syncPreview.summary.conflicts || syncPreview.summary.invalidRows ? (
                  <span className="text-amber-700">Review needed</span>
                ) : (
                  <span className="text-emerald-700">Ready</span>
                )}
              </div>
              <div className="workspace-sync-counts">
                <span>New {syncPreview.summary.newRecords}</span>
                <span>Updated {syncPreview.summary.updatedRecords}</span>
                <span>Deleted {syncPreview.summary.deletedRecords}</span>
                <span>Invalid {syncPreview.summary.invalidRows}</span>
                <span>Conflicts {syncPreview.summary.conflicts}</span>
              </div>
              {(syncPreview.invalidRows?.length > 0 || syncPreview.conflicts?.length > 0) && (
                <div className="workspace-sync-issues">
                  {[...(syncPreview.invalidRows || []), ...(syncPreview.conflicts || [])].slice(0, 5).map((item) => (
                    <div key={`${item.rowNumber}-${item.reason}`}>
                      Row {item.rowNumber}: {item.reason}
                    </div>
                  ))}
                </div>
              )}
              <button
                className="btn-primary"
                type="button"
                disabled={syncPreview.summary.invalidRows > 0 || syncPreview.summary.conflicts > 0}
                onClick={confirmSheetSync}
              >
                <CheckCircle2 size={16} /> Confirm Sync To PostgreSQL
              </button>
            </div>
          )}
        </form>
        <div>
          <h3><History size={17} /> Audit Trail</h3>
          <p>Inline edits are logged per cell with user, table, row, field, old value, and new value.</p>
        </div>
      </section>

      {historyRow && (
        <div className="workspace-modal-backdrop" onClick={() => setHistoryRow(null)}>
          <div className="workspace-modal glass glass-card" onClick={(event) => event.stopPropagation()}>
            <div className="workspace-modal-head">
              <div>
                <h3>Row History</h3>
                <p>Right-click any row cell to reopen this audit view.</p>
              </div>
              <button className="btn-muted" onClick={() => setHistoryRow(null)}>Close</button>
            </div>
            {history.length === 0 ? (
              <div className="workspace-muted">No cell edits recorded for this row yet.</div>
            ) : (
              <div className="workspace-history-list">
                {history.map((item) => (
                  <article key={item.id}>
                    <strong>{item.field_name}</strong>
                    <span>{item.old_value || '-'} to {item.new_value || '-'}</span>
                    <small>{item.edited_by_name || 'User'} / {new Date(item.created_at).toLocaleString('en-IN')}</small>
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
