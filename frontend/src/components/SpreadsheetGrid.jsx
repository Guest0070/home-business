import { useEffect, useMemo, useRef, useState } from 'react';

function formatValue(value, column) {
  if (value === null || value === undefined || value === '') return '';
  if (column.type === 'money') return `Rs ${Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  if (column.type === 'number') return Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  if (column.type === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

function cellTone(value, column) {
  if (column.conditional === 'profit') {
    const number = Number(value || 0);
    if (number < 0) return 'sheet-cell-danger';
    if (number > 0) return 'sheet-cell-good';
  }
  if (column.conditional === 'warning' && value) return 'sheet-cell-warning';
  if (column.conditional === 'days') {
    const number = Number(value);
    if (Number.isFinite(number) && number < 0) return 'sheet-cell-danger';
    if (Number.isFinite(number) && number <= 7) return 'sheet-cell-warning';
  }
  if (column.conditional === 'dispatch') {
    if (value === 'blocked') return 'sheet-cell-danger';
    if (value === 'warning') return 'sheet-cell-warning';
    if (value === 'clear') return 'sheet-cell-good';
  }
  if (column.conditional === 'status') {
    if (['overdue', 'expired', 'behind', 'cancelled'].includes(String(value))) return 'sheet-cell-danger';
    if (['due_soon', 'warning', 'open'].includes(String(value))) return 'sheet-cell-warning';
    if (['ok', 'clear', 'completed'].includes(String(value))) return 'sheet-cell-good';
  }
  return '';
}

function parsePaste(text) {
  return text
    .replace(/\r/g, '')
    .split('\n')
    .filter((line, index, list) => line.length || index < list.length - 1)
    .map((line) => line.split('\t'));
}

export default function SpreadsheetGrid({
  table,
  rows,
  loading,
  sortBy,
  sortDir,
  selectedRowIds,
  setSelectedRowIds,
  onSort,
  onSaveCell,
  onPasteCells,
  onOpenHistory,
  onUndo
}) {
  const [activeCell, setActiveCell] = useState({ row: 0, col: 0 });
  const [editing, setEditing] = useState(null);
  const cellRefs = useRef(new Map());
  const columns = table?.columns || [];

  const pinnedOffsets = useMemo(() => {
    let left = 42;
    const map = {};
    columns.forEach((column) => {
      if (column.pinned) {
        map[column.key] = left;
        left += column.width || 128;
      }
    });
    return map;
  }, [columns]);

  useEffect(() => {
    const key = `${activeCell.row}:${activeCell.col}`;
    const node = cellRefs.current.get(key);
    if (node && document.activeElement !== node && !editing) node.focus();
  }, [activeCell, editing, rows.length, columns.length]);

  function move(rowDelta, colDelta) {
    setActiveCell((current) => ({
      row: Math.max(0, Math.min(rows.length - 1, current.row + rowDelta)),
      col: Math.max(0, Math.min(columns.length - 1, current.col + colDelta))
    }));
  }

  function startEdit(rowIndex, colIndex, seedValue) {
    const row = rows[rowIndex];
    const column = columns[colIndex];
    if (!row || !column?.editable) return;
    setEditing({
      rowIndex,
      colIndex,
      rowId: row.id,
      field: column.key,
      type: column.type,
      options: column.options || [],
      value: seedValue ?? row[column.key] ?? ''
    });
  }

  async function commitEdit() {
    if (!editing) return;
    const current = editing;
    setEditing(null);
    await onSaveCell(current.rowId, current.field, current.value);
  }

  function cancelEdit() {
    setEditing(null);
  }

  function handleKeyDown(event, rowIndex, colIndex) {
    const column = columns[colIndex];
    if (event.ctrlKey && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      onUndo();
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      move(0, 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      move(0, -1);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(1, 0);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1, 0);
    } else if (event.key === 'Tab') {
      event.preventDefault();
      if (event.shiftKey) move(0, -1);
      else move(0, 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (column?.editable) startEdit(rowIndex, colIndex);
      else move(1, 0);
    } else if (event.key === 'F2') {
      event.preventDefault();
      startEdit(rowIndex, colIndex);
    } else if (column?.editable && event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      startEdit(rowIndex, colIndex, event.key);
    }
  }

  function handlePaste(event, rowIndex, colIndex) {
    const text = event.clipboardData.getData('text/plain');
    if (!text) return;
    const matrix = parsePaste(text);
    if (!matrix.length) return;
    event.preventDefault();
    onPasteCells(rowIndex, colIndex, matrix);
  }

  function toggleRow(rowId) {
    setSelectedRowIds((current) => {
      const next = new Set(current);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  }

  function toggleAll() {
    setSelectedRowIds((current) => {
      if (current.size === rows.length) return new Set();
      return new Set(rows.map((row) => row.id));
    });
  }

  return (
    <div className="sheet-grid-shell">
      <div className="sheet-status-line">
        <span>{loading ? 'Loading rows...' : `${rows.length.toLocaleString('en-IN')} rows loaded`}</span>
        <span>Enter edits / Tab moves / Ctrl+Z undo / paste from Excel</span>
      </div>
      <div className="sheet-grid-scroll">
        <table className="sheet-grid">
          <thead>
            <tr>
              <th className="sheet-row-select sheet-sticky-select">
                <input
                  type="checkbox"
                  checked={rows.length > 0 && selectedRowIds.size === rows.length}
                  onChange={toggleAll}
                  aria-label="Select all visible rows"
                />
              </th>
              {columns.map((column) => (
                <th
                  key={column.key}
                  className={column.pinned ? 'sheet-pinned-col' : ''}
                  style={{
                    minWidth: column.width || 128,
                    width: column.width || 128,
                    left: column.pinned ? pinnedOffsets[column.key] : undefined
                  }}
                >
                  <button className="sheet-head-button" onClick={() => onSort(column.key)}>
                    <span>{column.label}</span>
                    {column.editable && <span className="sheet-edit-dot" title="Editable" />}
                    {sortBy === column.key && <span>{sortDir === 'desc' ? 'DESC' : 'ASC'}</span>}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length + 1} className="sheet-empty">
                  {loading ? 'Loading workspace...' : 'No rows match this view.'}
                </td>
              </tr>
            ) : rows.map((row, rowIndex) => (
              <tr key={row.id} className={selectedRowIds.has(row.id) ? 'sheet-row-selected' : ''}>
                <td className="sheet-row-select sheet-sticky-select">
                  <input
                    type="checkbox"
                    checked={selectedRowIds.has(row.id)}
                    onChange={() => toggleRow(row.id)}
                    aria-label={`Select row ${rowIndex + 1}`}
                  />
                </td>
                {columns.map((column, colIndex) => {
                  const isActive = activeCell.row === rowIndex && activeCell.col === colIndex;
                  const isEditing = editing?.rowId === row.id && editing.field === column.key;
                  const tone = cellTone(row[column.key], column);
                  return (
                    <td
                      key={column.key}
                      ref={(node) => {
                        const refKey = `${rowIndex}:${colIndex}`;
                        if (node) cellRefs.current.set(refKey, node);
                        else cellRefs.current.delete(refKey);
                      }}
                      tabIndex={isActive ? 0 : -1}
                      className={[
                        column.pinned ? 'sheet-pinned-col' : '',
                        isActive ? 'sheet-cell-active' : '',
                        column.editable ? 'sheet-cell-editable' : '',
                        tone
                      ].filter(Boolean).join(' ')}
                      style={{
                        minWidth: column.width || 128,
                        width: column.width || 128,
                        left: column.pinned ? pinnedOffsets[column.key] : undefined
                      }}
                      onClick={() => setActiveCell({ row: rowIndex, col: colIndex })}
                      onDoubleClick={() => startEdit(rowIndex, colIndex)}
                      onKeyDown={(event) => handleKeyDown(event, rowIndex, colIndex)}
                      onPaste={(event) => handlePaste(event, rowIndex, colIndex)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        onOpenHistory(row);
                      }}
                    >
                      {isEditing ? (
                        column.type === 'enum' || column.type === 'boolean' ? (
                          <select
                            className="sheet-cell-input"
                            autoFocus
                            value={String(editing.value)}
                            onChange={(event) => setEditing({ ...editing, value: event.target.value })}
                            onBlur={commitEdit}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') commitEdit();
                              if (event.key === 'Escape') cancelEdit();
                            }}
                          >
                            {column.type === 'boolean'
                              ? ['true', 'false'].map((option) => <option key={option} value={option}>{option}</option>)
                              : column.options.map((option) => <option key={option} value={option}>{option}</option>)}
                          </select>
                        ) : (
                          <input
                            className="sheet-cell-input"
                            autoFocus
                            type={column.type === 'date' ? 'date' : 'text'}
                            value={editing.value ?? ''}
                            onChange={(event) => setEditing({ ...editing, value: event.target.value })}
                            onBlur={commitEdit}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') commitEdit();
                              if (event.key === 'Escape') cancelEdit();
                            }}
                          />
                        )
                      ) : (
                        <span>{formatValue(row[column.key], column)}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
