import { Router } from 'express';
import { z } from 'zod';
import { today } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { can } from '../config/permissions.js';
import { validate } from '../middleware/validate.js';
import { assertMayUnlink, postBankEntry, removeBankEntry } from '../services/bankLinks.js';
import { addToTrip, slipCosts, tripOn } from '../services/tripCosts.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { insertRow, updateRow } from './fleet.js';

// Pumps, tyre shops and workshops that give credit: what was taken, what was paid, what is owed.
const router = Router();
router.use(allow('cash.view'));
const supplierShape = {
  name: f.text(160, 2), kind: z.enum(['pump', 'tyres', 'workshop', 'spares', 'other']).default('pump'), phone: f.optText(40), gstin: f.gstin(),
  opening_balance: z.preprocess((v) => (v === '' || v === null || v === undefined ? 0 : v), z.coerce.number().min(-1e9).max(1e9)), notes: f.optText(), is_active: f.bool(true)
};
const lineShape = {
  entry_date: f.date(), amount: f.amount(), item: z.enum(['diesel', 'tyres', 'spares', 'repair', 'other']).default('diesel'), litres: f.optNumber(0.01, 5000),
  vehicle_id: f.optUuid(), trip_id: f.optUuid(), bill_no: f.optText(80), notes: f.optText()
};

router.get('/', handle(async (req) => (await query(`SELECT * FROM supplier_ledger ${req.query.all === 'true' ? '' : 'WHERE is_active OR balance <> 0'} ORDER BY balance DESC, name`)).rows));
router.post('/', allow('cash.write'), validate(body(supplierShape)), handle((req) => withTransaction((c) => insertRow(c, 'suppliers', req.body)), 201));
router.put('/:id', allow('cash.write'), validate(idParam), validate(body(supplierShape)), handle((req) => updateRow({ query }, 'suppliers', req.params.id, { ...req.body, updated_at: new Date() }, 'Account')));
router.delete('/:id', allow('cash.write'), validate(idParam), handle(async (req) => {
  const used = (await query('SELECT EXISTS (SELECT 1 FROM supplier_entries WHERE supplier_id = $1) OR EXISTS (SELECT 1 FROM maintenance_jobs WHERE supplier_id = $1) AS used', [req.params.id])).rows[0].used;
  const row = await query(used ? 'UPDATE suppliers SET is_active = FALSE, updated_at = NOW() WHERE id = $1 RETURNING id' : 'DELETE FROM suppliers WHERE id = $1 RETURNING id', [req.params.id]);
  if (!row.rows[0]) throw new ApiError(404, 'Account not found');
  return { mode: used ? 'archived' : 'deleted', message: used ? 'It has entries, so it was archived instead of deleted' : 'Account deleted' };
}));

router.get('/:id', validate(idParam), handle(async (req) => {
  const supplier = (await query('SELECT * FROM supplier_ledger WHERE id = $1', [req.params.id])).rows[0];
  if (!supplier) throw new ApiError(404, 'Account not found');
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
  const from = isDate(req.query.from) ? req.query.from : null;
  const to = isDate(req.query.to) ? req.query.to : null;
  const lines = (await query(
    `SELECT * FROM (
       SELECT e.id, 'entry' AS source, e.entry_date AS date, e.kind, e.item, e.bill_no, e.litres, e.amount, v.vehicle_no, e.trip_id, t.lr_number, e.on_trip, e.reference_no, e.notes, a.account_name, e.created_at
       FROM supplier_entries e LEFT JOIN vehicles v ON v.id = e.vehicle_id LEFT JOIN trips t ON t.id = e.trip_id LEFT JOIN bank_accounts a ON a.id = e.bank_account_id WHERE e.supplier_id = $1
       UNION ALL
       SELECT j.id, 'job', j.opened_on, 'bill', 'repair', j.bill_no, NULL, j.total_cost, v.vehicle_no, NULL, NULL, FALSE, NULL, j.description, NULL, j.created_at
       FROM maintenance_jobs j JOIN vehicles v ON v.id = j.vehicle_id WHERE j.supplier_id = $1 AND j.total_cost > 0
     ) x ORDER BY date, created_at`, [supplier.id])).rows;
  let balance = Number(supplier.opening_balance);
  let opening = balance;
  const entries = [];
  for (const line of lines) {
    balance = Math.round((balance + (line.kind === 'bill' ? 1 : -1) * Number(line.amount)) * 100) / 100;
    if (from && line.date < from) opening = balance;
    else if (!to || line.date <= to) entries.push({ ...line, balance });
  }
  return { ...supplier, from, to, opening, closing: entries.at(-1)?.balance ?? opening, entries };
}));

/** Diesel someone typed on the trip by hand is usually this same slip. True when what was typed still has room for it. */
async function typedAlready(client, tripId, line) {
  if (line.item !== 'diesel') return false;
  const by = line.litres ? 'litres' : 'amount';
  const row = (await client.query(
    `SELECT COALESCE((SELECT ${line.litres ? 'diesel_litres' : 'diesel_cost'} FROM expenses WHERE trip_id = $1), 0) AS typed, COALESCE((SELECT SUM(${by}) FROM supplier_entries WHERE trip_id = $1 AND item = 'diesel'), 0) AS slips`, [tripId])).rows[0];
  return Number(row.typed) - Number(row.slips) >= line[by] * 0.98;
}
/**
 * Finds the trip and puts the slip's cost where it belongs, once:
 * 'trip'  it fills the trip's diesel, 'typed' the trip already had it, 'truck' no trip (or a closed one) can take it.
 */
async function addSlip(client, supplierId, line, userId) {
  let trip = null;
  if (line.trip_id) {
    trip = (await client.query('SELECT id, status, lr_number, vehicle_id FROM trips WHERE id = $1', [line.trip_id])).rows[0];
    if (!trip || (line.vehicle_id && trip.vehicle_id !== line.vehicle_id)) throw new ApiError(400, 'That trip belongs to a different truck');
  } else if (line.vehicle_id) trip = await tripOn(client, line.vehicle_id, line.entry_date);
  if (trip) await client.query('SELECT id FROM trips WHERE id = $1 FOR UPDATE', [trip.id]);
  const typed = trip && trip.status !== 'cancelled' && await typedAlready(client, trip.id, line);
  if (trip && !typed && ['closed', 'cancelled'].includes(trip.status)) trip = null;
  const row = await insertRow(client, 'supplier_entries', { ...line, supplier_id: supplierId, kind: 'bill', vehicle_id: line.vehicle_id || trip?.vehicle_id, trip_id: trip?.id, on_trip: Boolean(trip && !typed), created_by: userId });
  if (row.on_trip) await addToTrip(client, trip.id, slipCosts(row));
  return { ...row, lr_number: trip?.lr_number || null, went_to: typed ? 'typed' : trip ? 'trip' : 'truck' };
}
const mustExist = async (client, id) => { const row = (await client.query('SELECT id, name FROM suppliers WHERE id = $1 FOR UPDATE', [id])).rows[0]; if (!row) throw new ApiError(404, 'Account not found'); return row; };
const notLater = (date) => { if (date > today()) throw new ApiError(400, 'The date is in the future'); };

router.post('/:id/bills', allow('cash.write'), validate(idParam), validate(body(lineShape)), handle((req) => withTransaction(async (client) => {
  await mustExist(client, req.params.id);
  const line = req.body;
  notLater(line.entry_date);
  if (line.item !== 'diesel') delete line.litres;
  return addSlip(client, req.params.id, line, req.user.id);
}), 201));

/** A month's slips pasted from the pump's bill. Good rows are saved, the others come back with a reason. */
router.post('/:id/bills/bulk', allow('cash.write'), validate(idParam), validate(body({
  rows: z.array(z.object({ entry_date: z.string(), vehicle_no: z.string(), litres: z.any().optional(), amount: z.any(), bill_no: z.any().optional() })).min(1, 'Paste at least one row').max(500)
})), handle((req) => withTransaction(async (client) => {
  const supplier = await mustExist(client, req.params.id);
  const plain = (text) => String(text ?? '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
  const vehicles = new Map((await client.query('SELECT id, vehicle_no FROM vehicles')).rows.map((v) => [plain(v.vehicle_no), v.id]));
  const seen = new Set((await client.query("SELECT entry_date, vehicle_id, amount, COALESCE(litres, 0) AS litres, bill_no FROM supplier_entries WHERE supplier_id = $1 AND kind = 'bill'", [supplier.id])).rows
    .flatMap((r) => [`${r.entry_date}|${r.vehicle_id}|${Number(r.amount)}|${Number(r.litres)}`, r.bill_no && `#${r.bill_no.toLowerCase()}`]));
  const result = { added: 0, trip: 0, typed: 0, truck: 0, total: 0, skipped: [] };
  for (const [index, raw] of req.body.rows.entries()) {
    const skip = (reason) => result.skipped.push({ row: index + 1, vehicle_no: raw.vehicle_no, amount: raw.amount, reason });
    const vehicleId = vehicles.get(plain(raw.vehicle_no));
    const parsed = z.object(lineShape).safeParse({ entry_date: raw.entry_date, vehicle_id: vehicleId, litres: raw.litres ?? '', amount: raw.amount, bill_no: raw.bill_no ? String(raw.bill_no) : '' });
    if (!vehicleId) { skip(`Truck ${raw.vehicle_no || '(blank)'} is not in the list`); continue; }
    if (!parsed.success) { skip(parsed.error.issues[0].message); continue; }
    const line = parsed.data;
    const same = [`${line.entry_date}|${vehicleId}|${line.amount}|${line.litres || 0}`, line.bill_no && `#${line.bill_no.toLowerCase()}`];
    if (line.entry_date > today()) skip('The date is in the future');
    else if (line.bill_no ? seen.has(same[1]) : seen.has(same[0])) skip('Already recorded');
    else {
      const row = await addSlip(client, supplier.id, line, req.user.id);
      same.forEach((key) => seen.add(key));
      result.added += 1;
      result[row.went_to] += 1;
      result.total = Math.round((result.total + line.amount) * 100) / 100;
    }
  }
  return result;
})));

router.post('/:id/payments', allow('cash.write'), validate(idParam), validate(body({
  entry_date: f.date(), kind: z.enum(['payment', 'discount']).default('payment'), amount: f.amount(), bank_account_id: f.optUuid(), reference_no: f.optText(120), notes: f.optText()
})), handle((req) => withTransaction(async (client) => {
  const supplier = await mustExist(client, req.params.id);
  const input = { ...req.body, bank_account_id: req.body.kind === 'payment' ? req.body.bank_account_id : undefined };
  if (input.bank_account_id && !can(req.user, 'bank.write')) throw new ApiError(403, 'Your login cannot post to a bank account');
  const row = await insertRow(client, 'supplier_entries', { ...input, supplier_id: supplier.id, created_by: req.user.id });
  await postBankEntry(client, { kind: 'supplier', id: row.id, accountId: row.bank_account_id, date: row.entry_date, direction: 'debit', amount: row.amount, narration: `Paid to ${supplier.name}`, reference: row.reference_no, userId: req.user.id });
  return row;
}), 201));
router.delete('/entries/:id', allow('cash.write'), validate(idParam), handle((req) => withTransaction(async (client) => {
  const row = (await client.query('SELECT * FROM supplier_entries WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
  if (!row) throw new ApiError(404, 'Entry not found');
  await assertMayUnlink(client, req.user, 'supplier', row.id);
  if (row.on_trip) await addToTrip(client, row.trip_id, slipCosts(row, -1)); // refused by the database once the trip is closed
  await client.query('DELETE FROM supplier_entries WHERE id = $1', [row.id]);
  await removeBankEntry(client, 'supplier', row.id);
  return { message: 'Entry deleted' };
})));
export default router;
