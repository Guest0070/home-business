import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { query, withTransaction } from '../config/db.js';
import { ApiError } from '../utils/apiError.js';
import { openWorkbook } from '../utils/upload.js';
import { normaliseText, parseDateText as parseDateValue } from '../utils/excelValues.js';

function parseAmount(value, label) {
  const text = normaliseText(value).replace(/[,₹\s]|rs\.?|inr/gi, '').replace(/(cr|dr)$/i, '');
  if (!text || text === '-') return null;
  const amount = Number(text);
  if (!Number.isFinite(amount) || (amount < 0 && label !== 'balance')) throw new Error(`${label} must be a non-negative number`);
  return amount;
}

function parseDirection(value) {
  const text = normaliseText(value).toLowerCase();
  if (!text) return null;
  if (['credit', 'cr', 'deposit'].includes(text)) return 'credit';
  if (['debit', 'dr', 'withdrawal'].includes(text)) return 'debit';
  throw new Error('direction must be credit or debit');
}

export function parseCsv(text) {
  const rows = [];
  let current = '';
  let row = [];
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];

    if (char === '"') {
      if (inQuotes && next === '"') {
        current += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      row.push(current);
      current = '';
    } else if ((char === '\n' || char === '\r') && !inQuotes) {
      if (char === '\r' && next === '\n') index += 1;
      row.push(current);
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      current = '';
    } else {
      current += char;
    }
  }

  if (current !== '' || row.length) {
    row.push(current);
    if (row.some((cell) => cell !== '')) rows.push(row);
  }

  return rows;
}

export function buildBankStatementHash(bankAccountId, row) {
  const payload = [
    bankAccountId,
    row.entry_date,
    row.value_date || '',
    row.direction,
    row.amount?.toFixed(2) || '0.00',
    (row.narration || '').trim().toLowerCase(),
    (row.reference_no || '').trim().toLowerCase(),
    row.balance_after === null || row.balance_after === undefined ? '' : Number(row.balance_after).toFixed(2),
    ...(row.repeat ? [row.repeat] : [])
  ].join('|');
  return createHash('sha256').update(payload).digest('hex');
}

function resolveHeader(headerMap, aliases) {
  return aliases.find((alias) => headerMap.has(alias)) || null;
}

// Banks name these columns differently and print address lines above the table,
// so the header row is searched for and names are compared without punctuation.
const headerNames = {
  date: ['entry_date', 'transaction_date', 'txn_date', 'tran_date', 'trans_date', 'post_date', 'date'],
  narration: ['narration', 'description', 'particulars', 'remarks', 'transaction_remarks', 'transaction_details', 'details'],
  reference: ['reference_no', 'reference', 'ref_no', 'ref', 'utr', 'cheque_no', 'chq_ref_no', 'chq_ref_number', 'ref_no_cheque_no', 'cheque_number', 'chq_no', 'tran_id', 'utr_no'],
  direction: ['direction', 'dr_cr', 'cr_dr', 'type'],
  debit: ['debit', 'debit_amount', 'withdrawal', 'withdrawals', 'withdrawal_amt', 'withdrawal_amount', 'withdrawal_amount_inr', 'withdrawal_dr', 'dr'],
  credit: ['credit', 'credit_amount', 'deposit', 'deposits', 'deposit_amt', 'deposit_amount', 'deposit_amount_inr', 'deposit_cr', 'cr'],
  amount: ['amount', 'transaction_amount', 'amount_inr'],
  valueDate: ['value_date', 'value_dt'],
  balance: ['balance', 'closing_balance', 'balance_inr', 'running_balance', 'available_balance']
};
const headerKey = (value) => normaliseText(value).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

function findHeaders(sheet) {
  for (let number = 1; number <= Math.min(sheet.rowCount, 40); number += 1) {
    const map = new Map();
    sheet.getRow(number).eachCell((cell, column) => { if (!map.has(headerKey(cell.value))) map.set(headerKey(cell.value), column); });
    if (resolveHeader(map, headerNames.date) && resolveHeader(map, headerNames.narration)) return { headerMap: map, headerRow: number };
  }
  throw new ApiError(400, 'No table found. The statement needs a date column and a narration or description column.');
}

function readWorkbookRows(sheet) {
  const { headerMap, headerRow } = findHeaders(sheet);

  const rows = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber <= headerRow) return;

    const get = (aliases) => {
      const key = resolveHeader(headerMap, aliases);
      if (!key) return '';
      return row.getCell(headerMap.get(key)).value;
    };

    const entryDateRaw = get(headerNames.date);
    const narrationRaw = get(headerNames.narration);
    const referenceRaw = get(headerNames.reference);
    const directionRaw = get(headerNames.direction);
    const debitRaw = get(headerNames.debit);
    const creditRaw = get(headerNames.credit);
    const amountRaw = get(headerNames.amount);
    const valueDateRaw = get(headerNames.valueDate);
    const balanceRaw = get(headerNames.balance);

    const anything = [entryDateRaw, narrationRaw, referenceRaw, directionRaw, debitRaw, creditRaw, amountRaw, valueDateRaw, balanceRaw]
      .some((value) => normaliseText(value));
    if (!anything) return;
    // Opening and closing balance lines, totals and footers have no amount moving.
    if (![debitRaw, creditRaw, amountRaw].some((value) => normaliseText(value)) || /^(opening|closing) balance|^(grand )?totals?( (debits?|credits?|withdrawals?|deposits?|amount))*:?$/i.test(normaliseText(narrationRaw))) return;
    if (!normaliseText(entryDateRaw)) return;

    const rowData = {
      rowNumber,
      entry_date: null,
      value_date: null,
      direction: null,
      amount: null,
      narration: normaliseText(narrationRaw) || null,
      reference_no: normaliseText(referenceRaw) || null,
      balance_after: null,
      errors: [],
      warnings: []
    };

    try { rowData.entry_date = parseDateValue(entryDateRaw); } catch (error) { rowData.errors.push(`entry_date ${error.message}`); }
    try { rowData.value_date = parseDateValue(valueDateRaw); } catch (error) { rowData.errors.push(`value_date ${error.message}`); }
    try { rowData.balance_after = parseAmount(balanceRaw, 'balance'); } catch (error) { rowData.errors.push(error.message); }

    let direction = null;
    let amount = null;
    // A "Type" column often says NEFT or UPI. It only matters when there are no separate debit and credit columns.
    if (![debitRaw, creditRaw].some((value) => Number(normaliseText(value).replace(/[^\d.]/g, '')))) {
      try { direction = parseDirection(directionRaw); } catch (error) { rowData.errors.push(error.message); }
    }

    try {
      const debit = parseAmount(debitRaw, 'debit');
      const credit = parseAmount(creditRaw, 'credit');
      const directAmount = parseAmount(amountRaw, 'amount');

      if (debit) {
        direction = 'debit';
        amount = debit;
      } else if (credit) {
        direction = 'credit';
        amount = credit;
      } else if (directAmount && direction) {
        amount = directAmount;
      }
    } catch (error) {
      rowData.errors.push(error.message);
    }

    rowData.direction = direction;
    rowData.amount = amount;

    if (!rowData.narration) rowData.errors.push('narration is required');
    if (!rowData.entry_date) rowData.errors.push('entry_date is required');
    if (!rowData.direction || rowData.amount === null) {
      rowData.errors.push('statement row must include either debit or credit amount');
    }

    rows.push(rowData);
  });

  return rows;
}

async function loadStatementRows(buffer, originalName) {
  if (originalName.toLowerCase().endsWith('.csv')) {
    const records = parseCsv(buffer.toString('utf8').replace(/^\ufeff/, ''));
    if (!records.length) throw new ApiError(400, 'CSV statement is empty');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Statement');
    records.forEach((record) => sheet.addRow(record));
    return readWorkbookRows(sheet);
  }

  const workbook = await openWorkbook(buffer);
  const sheet = workbook.getWorksheet('Statement') || workbook.worksheets[0];
  if (!sheet) throw new ApiError(400, 'Workbook has no sheets');
  return readWorkbookRows(sheet);
}

function buildSummary(rows) {
  return {
    totalRows: rows.length,
    creates: rows.filter((row) => row.action === 'create' && row.errors.length === 0).length,
    matched: rows.filter((row) => row.action === 'match').length,
    duplicates: rows.filter((row) => row.action === 'duplicate').length,
    failed: rows.filter((row) => row.errors.length > 0).length,
    rows
  };
}

async function enrichRows(bankAccountId, rows) {
  const accountResult = await query('SELECT id, account_name FROM bank_accounts WHERE id = $1', [bankAccountId]);
  const account = accountResult.rows[0];
  if (!account) throw new ApiError(400, 'Selected bank account was not found');

  // Two real, identical lines in one file are both kept.
  const counts = new Map();
  for (const row of rows) {
    if (row.errors.length) continue;
    const hash = buildBankStatementHash(bankAccountId, row);
    const n = counts.get(hash) || 0;
    counts.set(hash, n + 1);
    if (n) row.repeat = n;
  }

  const hashes = rows
    .filter((row) => row.errors.length === 0)
    .map((row) => buildBankStatementHash(bankAccountId, row));

  const existingResult = hashes.length
    ? await query('SELECT statement_hash FROM bank_transactions WHERE statement_hash = ANY($1::text[])', [hashes])
    : { rows: [] };
  const existingHashes = new Set(existingResult.rows.map((row) => row.statement_hash));

  // A payment or expense already typed into the app is ticked off, not entered a second time.
  const open = (await query('SELECT id, entry_date, direction, amount, narration, reference_no FROM bank_transactions WHERE bank_account_id = $1 AND matched_at IS NULL', [bankAccountId])).rows;
  const findOpen = (row) => {
    const day = (text) => new Date(`${text}T00:00:00Z`).getTime() / 86400000;
    const candidates = open.filter((e) => !e.used && e.direction === row.direction && Number(e.amount) === row.amount && Math.abs(day(e.entry_date) - day(row.entry_date)) <= 5);
    const reference = (e) => e.reference_no && `${row.reference_no || ''} ${row.narration || ''}`.toLowerCase().includes(e.reference_no.toLowerCase());
    candidates.sort((x, y) => Number(Boolean(reference(y))) - Number(Boolean(reference(x))) || Math.abs(day(x.entry_date) - day(row.entry_date)) - Math.abs(day(y.entry_date) - day(row.entry_date)));
    if (candidates[0]) candidates[0].used = true;
    return candidates[0] || null;
  };

  return rows.map((row) => {
    const statementHash = row.errors.length ? null : buildBankStatementHash(bankAccountId, row);
    const action = row.errors.length
      ? 'error'
      : existingHashes.has(statementHash)
        ? 'duplicate'
        : 'create';
    const entry = action === 'create' ? findOpen(row) : null;
    if (entry) {
      row.warnings.push(`Ticks off your entry "${entry.narration}" of ${entry.entry_date}`);
      return { ...row, statement_hash: statementHash, action: 'match', match_id: entry.id, preview_text: `${row.entry_date} | ${row.direction} | ${row.amount} | ${row.narration}`, bank_account_name: account.account_name };
    }

    if (action === 'duplicate') {
      row.warnings.push('Already imported earlier, will be skipped');
    }

    return {
      ...row,
      statement_hash: statementHash,
      action,
      preview_text: `${row.entry_date} | ${row.direction || ''} | ${row.amount || ''} | ${row.narration || ''}`,
      bank_account_name: account.account_name
    };
  });
}

export async function previewBankStatement(buffer, originalName, bankAccountId) {
  const rows = await enrichRows(bankAccountId, await loadStatementRows(buffer, originalName));
  if (rows.length === 0) throw new ApiError(400, 'No statement rows found');
  return buildSummary(rows);
}

export async function importBankStatement(buffer, originalName, bankAccountId, userId) {
  const summary = await previewBankStatement(buffer, originalName, bankAccountId);
  await withTransaction(async (client) => {
    for (const row of summary.rows) {
      if (row.errors.length || row.action === 'duplicate') continue;
      if (row.action === 'match') {
        const ticked = await client.query('UPDATE bank_transactions SET matched_at = NOW(), statement_hash = $1, value_date = COALESCE(value_date, $2), reference_no = COALESCE(reference_no, $3), balance_after = COALESCE($4, balance_after) WHERE id = $5 AND matched_at IS NULL',
          [row.statement_hash, row.value_date || row.entry_date, row.reference_no, row.balance_after, row.match_id]);
        if (ticked.rowCount) continue; // otherwise someone removed that entry meanwhile, so the line is added below
      }
      await client.query(
        `INSERT INTO bank_transactions (
          bank_account_id, entry_date, value_date, direction, amount,
          narration, reference_no, balance_after, source_type, statement_hash, created_by, matched_at
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'statement',$9,$10,NOW())`,
        [
          bankAccountId,
          row.entry_date,
          row.value_date || null,
          row.direction,
          row.amount,
          row.narration,
          row.reference_no,
          row.balance_after,
          row.statement_hash,
          userId
        ]
      );
    }
  });

  return {
    totalRows: summary.totalRows,
    created: summary.creates,
    matched: summary.matched,
    duplicates: summary.duplicates,
    failed: summary.failed,
    errors: summary.rows.filter((row) => row.errors.length).map((row) => ({
      row: row.rowNumber,
      errors: row.errors
    }))
  };
}
