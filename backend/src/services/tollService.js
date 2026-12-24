import { createHash, randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { today } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { ApiError } from '../utils/apiError.js';
import { normaliseText, parseDateText } from '../utils/excelValues.js';
import { openWorkbook } from '../utils/upload.js';
import { parseCsv } from './bankStatementService.js';
import { changeTolls } from './tripCosts.js';

// Every bank words its FASTag statement differently, so columns are found by name and the table can start on any of the first rows.
const names = {
  when: ['transaction_date_time', 'transaction_date_and_time', 'date_time', 'txn_date_time', 'reader_read_time', 'transaction_time', 'txn_time', 'transaction_date', 'txn_date', 'date'],
  time: ['time', 'transaction_time', 'txn_time'],
  vehicle: ['vehicle_no', 'vehicle_number', 'vehicle_reg_no', 'vehicle_registration_number', 'vehicle_registration_no', 'registration_number', 'licence_plate_no', 'license_plate_no', 'vrn', 'vehicle', 'truck', 'truck_no'],
  plaza: ['plaza_name', 'toll_plaza_name', 'toll_plaza', 'plaza', 'merchant_name', 'location', 'description', 'transaction_description', 'particulars', 'remarks', 'narration'],
  amount: ['debit_amount', 'debit', 'dr_amount', 'amount_dr', 'toll_amount', 'transaction_amount', 'txn_amount', 'amount', 'amount_rs', 'amount_inr'],
  credit: ['credit_amount', 'credit', 'cr_amount', 'amount_cr'],
  type: ['transaction_type', 'txn_type', 'type', 'dr_cr', 'debit_credit', 'activity', 'nature'],
  reference: ['transaction_id', 'transaction_reference_number', 'transaction_reference_no', 'txn_id', 'unique_transaction_id', 'reference_no', 'reference_id', 'rrn', 'tag_transaction_id', 'transaction_no']
};
const key = (value) => normaliseText(value).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const plain = (text) => String(text ?? '').replace(/[^A-Z0-9]/gi, '').toUpperCase();

/** '24-12-2026 10:22:33', '24/12/2026 10:22 PM' or an Excel date, as India time. */
export function parseMoment(value, timeValue) {
  if (value instanceof Date) return `${value.toISOString().slice(0, 19)}+05:30`;
  const clock = timeValue instanceof Date ? timeValue.toISOString().slice(11, 19) : normaliseText(timeValue);
  const text = `${normaliseText(value)} ${clock}`.trim();
  const m = text.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(am|pm)?/i);
  const date = parseDateText((m ? text.slice(0, m.index) : text).replace(/[T,\s]+$/, ''));
  if (!date) throw new Error('has no date');
  if (!m) return `${date}T12:00:00+05:30`;
  let hour = Number(m[1]);
  if (m[4]) hour = (hour % 12) + (m[4].toLowerCase() === 'pm' ? 12 : 0);
  if (hour > 23 || Number(m[2]) > 59) throw new Error('has a time that does not exist');
  return `${date}T${String(hour).padStart(2, '0')}:${m[2]}:${m[3] || '00'}+05:30`;
}

async function readRows(buffer, fileName) {
  let sheet;
  if (fileName.toLowerCase().endsWith('.csv')) {
    sheet = new ExcelJS.Workbook().addWorksheet('Tolls');
    parseCsv(buffer.toString('utf8').replace(/^\ufeff/, '')).forEach((record) => sheet.addRow(record));
  } else [sheet] = (await openWorkbook(buffer)).worksheets;
  if (!sheet) throw new ApiError(400, 'The file has no sheet');
  let columns; let top = 0;
  for (let n = 1; n <= Math.min(sheet.rowCount, 40) && !columns; n += 1) {
    const found = new Map();
    sheet.getRow(n).eachCell((cell, at) => { if (!found.has(key(cell.value))) found.set(key(cell.value), at); });
    const at = Object.fromEntries(Object.entries(names).map(([name, options]) => [name, found.get(options.find((o) => found.has(o)))]));
    if (at.when && at.vehicle && at.amount) { columns = at; top = n; }
  }
  if (!columns) throw new ApiError(400, 'No toll table found. The file needs a date, a vehicle number and an amount column.');
  const rows = [];
  const today0 = today();
  sheet.eachRow((line, rowNumber) => {
    if (rowNumber <= top) return;
    const get = (name) => (columns[name] ? line.getCell(columns[name]).value : null);
    if (!normaliseText(get('vehicle')) && !normaliseText(get('amount'))) return;
    const row = { rowNumber, vehicle_no: plain(normaliseText(get('vehicle'))), plaza: normaliseText(get('plaza')).slice(0, 160) || null, reference_no: normaliseText(get('reference')).slice(0, 120) || null, errors: [], warnings: [] };
    const kind = normaliseText(get('type'));
    const amount = Number(normaliseText(get('amount')).replace(/[₹,\s]|rs\.?|inr/gi, '').replace(/\(?dr\)?$/i, ''));
    // Recharges and refunds are money coming in, not tolls.
    if (/credit|recharge|top.?up|refund|reversal|^cr$|cashback/i.test(kind) || (!amount && Number(normaliseText(get('credit')).replace(/[^\d.]/g, '')))) return;
    if (/recharge|top.?up/i.test(row.plaza || '')) return;
    try { row.paid_at = parseMoment(get('when'), columns.time === columns.when ? null : get('time')); } catch (error) { row.errors.push(`The date ${error.message}`); }
    if (row.paid_at?.slice(0, 10) > today0) row.errors.push('The date is in the future');
    row.amount = Math.abs(amount);
    if (!Number.isFinite(amount) || !row.amount || row.amount > 100000) row.errors.push('The amount could not be read');
    rows.push(row);
  });
  if (!rows.length) throw new ApiError(400, 'No toll lines were found under the headings');
  return rows;
}

/** The last trip that had started by then, unless it was delivered more than two days before: the empty way back still belongs to it. */
const tripAt = `SELECT id, status, lr_number FROM trips WHERE vehicle_id = $1 AND status NOT IN ('planned', 'cancelled')
  AND COALESCE(loaded_at - INTERVAL '6 hours', trip_date::timestamptz) <= $2::timestamptz
  AND (status IN ('loading', 'in_transit') OR COALESCE(delivered_at, trip_date::timestamptz + INTERVAL '1 day') + INTERVAL '2 days' >= $2::timestamptz)
  ORDER BY COALESCE(loaded_at, trip_date::timestamptz) DESC LIMIT 1`;

async function enrich(rows) {
  const vehicles = new Map((await query('SELECT id, vehicle_no FROM vehicles')).rows.map((v) => [plain(v.vehicle_no), v]));
  const copies = new Map();
  for (const row of rows) {
    const vehicle = vehicles.get(row.vehicle_no);
    if (!vehicle) row.errors.push(`Truck ${row.vehicle_no || '(blank)'} is not in the list`);
    if (row.errors.length) continue;
    row.vehicle_id = vehicle.id;
    const text = row.reference_no ? `ref|${row.vehicle_no}|${row.reference_no.toLowerCase()}|${row.amount}` : `${row.vehicle_no}|${row.paid_at}|${(row.plaza || '').toLowerCase()}|${row.amount}`;
    const n = copies.get(text) || 0; // two equal lines in one file are two tolls
    copies.set(text, n + 1);
    row.line_hash = createHash('sha256').update(`${text}|${n}`).digest('hex');
  }
  const good = rows.filter((r) => !r.errors.length);
  const known = new Set((await query('SELECT line_hash FROM toll_charges WHERE line_hash = ANY($1::text[])', [good.map((r) => r.line_hash)])).rows.map((r) => r.line_hash));
  for (const row of good) {
    if (known.has(row.line_hash)) { row.action = 'duplicate'; continue; }
    row.action = 'create';
    row.trip = (await query(tripAt, [row.vehicle_id, row.paid_at])).rows[0] || null;
    if (!row.trip) row.warnings.push('This truck was on no recorded trip then');
  }
  for (const row of rows) {
    row.action ||= 'error';
    row.preview_text = [row.vehicle_no, row.paid_at?.slice(0, 16).replace('T', ' '), row.plaza, `₹${row.amount || '?'}`, row.trip?.lr_number].filter(Boolean).join(' | ');
  }
  return rows;
}
const summary = (rows) => ({
  totalRows: rows.length, failed: rows.filter((r) => r.errors.length).length, duplicates: rows.filter((r) => r.action === 'duplicate').length,
  created: rows.filter((r) => r.action === 'create').length, no_trip: rows.filter((r) => r.action === 'create' && !r.trip).length, rows
});
export const previewTolls = async (buffer, name) => summary(await enrich(await readRows(buffer, name)));

export async function importTolls(buffer, name, userId) {
  const { rows, ...counts } = await previewTolls(buffer, name);
  const batch = randomUUID();
  const typed = [];
  await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(724505)'); // one toll file at a time
    const add = (row, tripId, costOn) => client.query(
      `INSERT INTO toll_charges (vehicle_id, trip_id, paid_at, plaza, amount, reference_no, cost_on, line_hash, batch_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (line_hash) DO NOTHING`,
      [row.vehicle_id, tripId, row.paid_at, row.plaza, row.amount, row.reference_no, costOn, row.line_hash, batch, userId]);
    const byTrip = new Map();
    for (const row of rows.filter((r) => r.action === 'create')) {
      if (!row.trip) await add(row, null, 'truck');
      else byTrip.set(row.trip.id, [...(byTrip.get(row.trip.id) || []), row]);
    }
    for (const id of [...byTrip.keys()].sort()) {
      const lines = byTrip.get(id);
      const trip = (await client.query('SELECT t.status, t.lr_number, COALESCE(e.toll, 0) AS toll FROM trips t LEFT JOIN expenses e ON e.trip_id = t.id WHERE t.id = $1 FOR UPDATE OF t', [id])).rows[0];
      if (!trip || trip.status === 'cancelled') { for (const row of lines) await add(row, null, 'truck'); continue; }
      if (trip.status === 'closed') { // its costs are locked: a toll typed before covers these lines, otherwise the truck carries them
        for (const row of lines) await add(row, id, Number(trip.toll) > 0 ? 'trip' : 'truck');
        continue;
      }
      if (await changeTolls(client, id, async () => { for (const row of lines) await add(row, id, 'trip'); })) typed.push(trip.lr_number);
    }
  });
  return { ...counts, batch_id: batch, kept_typed: typed, errors: rows.filter((r) => r.errors.length).map((r) => ({ row: r.rowNumber, errors: r.errors })) };
}

export async function removeTolls(client, where, value) {
  const rows = (await client.query(`SELECT id, trip_id, cost_on FROM toll_charges WHERE ${where} = $1`, [value])).rows;
  if (!rows.length) throw new ApiError(404, 'These tolls were already removed');
  const trips = [...new Set(rows.filter((r) => r.trip_id && r.cost_on === 'trip').map((r) => r.trip_id))].sort();
  for (const id of trips) await changeTolls(client, id, () => client.query(`DELETE FROM toll_charges WHERE ${where} = $1 AND trip_id = $2`, [value, id]));
  await client.query(`DELETE FROM toll_charges WHERE ${where} = $1`, [value]);
  return { message: `${rows.length} toll${rows.length === 1 ? '' : 's'} removed` };
}
