import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../config/db.js';
import { can, redact } from '../config/permissions.js';
import { validate } from '../middleware/validate.js';
import { checkReady } from '../services/readiness.js';
import { releaseCosts } from '../services/tripCosts.js';
import { getTripRow, moveTrip, saveExpenses, saveTrip } from '../services/tripService.js';
import { sendTripExport, buildTripTemplateWorkbook, importTripsFromWorkbook, previewTripWorkbook } from '../services/tripExcelService.js';
import { lrData } from '../services/paperData.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { sendWorkbook, uploadFile } from '../utils/upload.js';

const router = Router();
const excel = uploadFile(['.xlsx']);
const tripStatus = z.enum(['planned', 'loading', 'in_transit', 'delivered', 'closed', 'cancelled']);
const positive = () => z.preprocess((v) => (v === '' ? null : v), z.union([z.null(), z.coerce.number().positive('Must be more than zero').max(100000)]).optional());
const money = () => z.preprocess((v) => (v === '' ? null : v), z.union([z.null(), z.coerce.number().min(0).max(1e7)]).optional());
const text = (max) => z.union([z.null(), z.string().trim().max(max)]).optional();
const ref = () => z.preprocess((v) => (v === '' ? null : v), z.union([z.null(), z.guid('Choose one from the list')]).optional());

const expense = z.object({
  diesel_litres: f.optNumber(), diesel_cost: f.optNumber(), driver_allowance: f.optNumber(), toll: f.optNumber(),
  other_expenses: f.optNumber(), hire_charges: f.optNumber(), diesel_by_driver: z.boolean().optional(), toll_by_driver: z.boolean().optional()
});
const tripShape = {
  trip_date: f.date(), lr_number: text(80), vehicle_id: f.uuid(), driver_id: ref(), driver_name: text(120),
  delivery_order_id: ref(), mine_id: ref(), factory_id: ref(), distance_km: positive(), weight_tons: positive(), rate_per_ton: money(),
  received_tons: money(), return_party_id: ref(), return_party_name: text(160), return_from_name: text(160), return_to_name: text(160),
  return_weight_tons: positive(), return_rate_per_ton: money(), return_notes: text(2000), notes: text(2000), goods: text(120), eway_bill_no: z.union([z.null(), z.string().transform((v) => v.replace(/\s/g, '')).pipe(z.string().regex(/^(\d{12})?$/, 'An e-way bill number has 12 digits'))]).optional(), eway_valid_until: z.preprocess((v) => (v === '' ? null : v), z.union([z.null(), f.date()]).optional()), expense: expense.optional(), start_reason: f.optText(300), updated_at: z.string().max(40).optional()
};

/** A dispatcher cannot see rates, so a rate or hire they send is ignored rather than wiping the real one. */
function withoutHiddenMoney(user, input) {
  if (can(user, 'money.view')) return input;
  const copy = { ...input, expense: { ...input.expense } };
  delete copy.rate_per_ton;
  delete copy.return_rate_per_ton;
  delete copy.expense.hire_charges;
  return copy;
}

router.use(allow('ops.view'));

router.get('/', validate(z.object({
  body: z.any().optional(), params: z.any().optional(),
  query: z.object({
    from: f.optDate(), to: f.optDate(), status: f.optText(80), vehicleId: f.optUuid(), driverId: f.optUuid(), factoryId: f.optUuid(),
    orderId: f.optUuid(), search: f.optText(80), papers: f.optText(10), diesel: f.optText(5),
    page: z.coerce.number().int().min(1).max(10000).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50)
  })
})), handle(async (req) => {
  const q = req.query;
  const where = [];
  const values = [];
  const add = (sql, value) => { values.push(value); where.push(sql.replaceAll('?', `$${values.length}`)); };
  if (q.from) add('trip_date >= ?', q.from);
  if (q.to) add('trip_date <= ?', q.to);
  if (q.status) add('status::text = ANY(?::text[])', q.status.split(','));
  if (q.vehicleId) add('vehicle_id = ?', q.vehicleId);
  if (q.driverId) add('driver_id = ?', q.driverId);
  if (q.factoryId) add('(factory_id = ? OR return_party_id = ?)', q.factoryId);
  if (q.orderId) add('delivery_order_id = ?', q.orderId);
  if (q.search) add("CONCAT_WS(' ', lr_number, vehicle_no, driver_name, mine_name, factory_name, do_number, return_party_name) ILIKE '%' || ? || '%'", q.search);
  if (q.papers === 'pending') where.push("status = 'delivered' AND NOT pod_received");
  if (q.diesel) where.push('abnormal_diesel');
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows, totals] = await Promise.all([
    query(`SELECT * FROM trip_financials ${whereSql} ORDER BY trip_date DESC, created_at DESC, id LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`, values),
    query(`SELECT COUNT(*)::INT AS total, COALESCE(SUM(weight_tons) FILTER (WHERE status <> 'cancelled'), 0) AS tons, COALESCE(SUM(freight), 0) AS freight,
      COALESCE(SUM(total_expense) FILTER (WHERE status <> 'cancelled'), 0) AS total_expense, COALESCE(SUM(profit) FILTER (WHERE status <> 'cancelled'), 0) AS profit
      FROM trip_financials ${whereSql}`, values)
  ]);
  return { rows: redact(req.user, rows.rows), ...redact(req.user, totals.rows[0]), page: q.page, pageSize: q.pageSize };
}));

router.get('/template', allow('trips.write'), handle(async (_req, res) => sendWorkbook(res, await buildTripTemplateWorkbook(), 'trip-import-template.xlsx')));
router.get('/export', allow('money.view'), handle(async (_req, res) => sendTripExport(res)));
router.post('/import/preview', allow('money.view'), allow('trips.write'), excel, handle((req) => previewTripWorkbook(req.file.buffer)));
router.post('/import', allow('money.view'), allow('trips.write'), excel, handle((req) => importTripsFromWorkbook(req.file.buffer, req.user.id)));

router.post('/', allow('trips.write'), validate(body({ ...tripShape, status: tripStatus.exclude(['closed', 'cancelled']).optional() })), handle(async (req) => {
  const saved = await withTransaction((client) => saveTrip(client, withoutHiddenMoney(req.user, req.body), req.user.id, { canApprove: can(req.user, 'trips.approve') }));
  return redact(req.user, saved.trip);
}, 201));

/** What stands against sending this truck and driver, shown while the form is being filled. */
router.get('/ready', validate(z.object({
  body: z.any().optional(), params: z.any().optional(),
  query: z.object({ vehicle_id: f.uuid(), driver_id: f.optUuid(), mine_id: f.optUuid(), factory_id: f.optUuid(), order_id: f.optUuid(), km: f.optNumber(), tons: f.optNumber() })
})), handle(async (req) => {
  const q = req.query;
  const order = q.order_id ? (await query('SELECT mine_id, factory_id FROM delivery_orders WHERE id = $1', [q.order_id])).rows[0] : null;
  return checkReady({ query }, { vehicleId: q.vehicle_id, driverId: q.driver_id, mineId: order?.mine_id || q.mine_id, factoryId: order?.factory_id || q.factory_id, km: q.km, tons: q.tons });
}));

/** Moving trucks by the hour their e-way bill ends. A bill ends at midnight of its last day. */
router.get('/eway', handle(async () => (await query(
  `SELECT t.id, t.lr_number, t.trip_date, t.status, t.vehicle_no, t.driver_name, t.driver_phone, t.mine_name, t.factory_name, t.distance_km, t.eway_bill_no, t.eway_valid_until,
     (t.eway_valid_until + 1)::timestamptz AS ends_at, (t.eway_valid_until + 1)::timestamptz - INTERVAL '8 hours' AS extend_from, (t.eway_valid_until + 1)::timestamptz + INTERVAL '8 hours' AS extend_until,
     (SELECT h.location FROM trip_halt_logs h WHERE h.trip_id = t.id AND h.ended_at IS NULL LIMIT 1) AS stopped_at
   FROM trip_financials t WHERE t.status IN ('loading', 'in_transit') ORDER BY t.eway_valid_until NULLS FIRST, t.trip_date`)).rows));

router.get('/:id', validate(idParam), handle(async (req) => {
  const trip = (await query('SELECT * FROM trip_financials WHERE id = $1', [req.params.id])).rows[0];
  if (!trip) throw new ApiError(404, 'Trip not found');
  const [halts, advances, invoices, files, history, slips, tolls] = await Promise.all([
    query('SELECT * FROM trip_halt_logs WHERE trip_id = $1 ORDER BY started_at DESC', [trip.id]),
    can(req.user, 'cash.view') ? query('SELECT * FROM driver_advances WHERE trip_id = $1 ORDER BY entry_date, created_at', [trip.id]) : { rows: [] },
    can(req.user, 'money.view') ? query('SELECT i.id, i.invoice_no, i.invoice_date, i.status, l.leg FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.trip_id = $1 ORDER BY i.created_at DESC', [trip.id]) : { rows: [] },
    query("SELECT id, label, file_name, mime_type, size_bytes, created_at FROM attachments WHERE entity_type = 'trip' AND entity_id = $1 ORDER BY created_at", [trip.id]),
    can(req.user, 'audit.view') ? query(
      `SELECT a.id, a.action, a.changes, a.created_at, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
       WHERE a.table_name IN ('trips', 'expenses') AND a.row_id = $1 ORDER BY a.id DESC LIMIT 60`, [trip.id]) : { rows: [] },
    can(req.user, 'cash.view') ? query(`SELECT e.id, e.entry_date, e.item, e.litres, e.amount, e.bill_no, e.on_trip, s.id AS supplier_id, s.name AS supplier_name FROM supplier_entries e JOIN suppliers s ON s.id = e.supplier_id WHERE e.trip_id = $1 ORDER BY e.entry_date, e.created_at`, [trip.id]) : { rows: [] },
    can(req.user, 'cash.view') ? query('SELECT id, paid_at, plaza, amount, cost_on FROM toll_charges WHERE trip_id = $1 ORDER BY paid_at', [trip.id]) : { rows: [] }
  ]);
  return { ...redact(req.user, trip), halts: halts.rows, advances: advances.rows, invoices: invoices.rows, attachments: files.rows, history: history.rows, slips: slips.rows, tolls: tolls.rows };
}));

router.put('/:id', allow('trips.write'), validate(idParam), validate(body(tripShape)), handle(async (req) => {
  const saved = await withTransaction((client) => saveTrip(client, withoutHiddenMoney(req.user, req.body), req.user.id, { existingId: req.params.id, canApprove: can(req.user, 'trips.approve') }));
  return redact(req.user, saved.trip);
}));

router.post('/:id/status', allow('trips.write'), validate(idParam), validate(body({
  status: tripStatus, weight_tons: positive(), received_tons: money(), reason: f.optText(300), start_reason: f.optText(300)
})), handle(async (req) => {
  if (req.body.status === 'cancelled' && !can(req.user, 'trips.approve')) {
    const row = (await query('SELECT status FROM trips WHERE id = $1', [req.params.id])).rows[0];
    if (row && !['planned', 'loading'].includes(row.status)) throw new ApiError(403, 'Only the owner or a manager can cancel a trip that has left');
  }
  return redact(req.user, await withTransaction((client) => moveTrip(client, req.params.id, req.body, { canApprove: can(req.user, 'trips.approve'), userId: req.user.id })));
}));

router.patch('/:id/costs', allow('trips.write', 'cash.write'), validate(idParam), validate(body(expense.shape)), handle(async (req) => withTransaction(async (client) => {
  if (!(await client.query('SELECT 1 FROM trips WHERE id = $1', [req.params.id])).rows[0]) throw new ApiError(404, 'Trip not found');
  await saveExpenses(client, req.params.id, withoutHiddenMoney(req.user, { expense: req.body }).expense);
  return redact(req.user, await getTripRow(client, req.params.id));
})));

/** The bilty that travels with the load. Everything GST asks a transporter to put on it, and no rates. */
router.get('/:id/lr', validate(idParam), handle((req) => lrData(req.params.id)));

router.patch('/:id/eway', allow('trips.write'), validate(idParam), validate(body({ eway_bill_no: tripShape.eway_bill_no, eway_valid_until: tripShape.eway_valid_until })), handle(async (req) => {
  const trip = (await query('SELECT trip_date FROM trips WHERE id = $1', [req.params.id])).rows[0];
  if (trip && req.body.eway_valid_until && req.body.eway_valid_until < trip.trip_date) throw new ApiError(400, 'The e-way bill cannot end before the trip began');
  const row = (await query('UPDATE trips SET eway_bill_no = $1, eway_valid_until = $2, updated_at = NOW() WHERE id = $3 RETURNING id', [req.body.eway_bill_no || null, req.body.eway_valid_until || null, req.params.id])).rows[0];
  if (!row) throw new ApiError(404, 'Trip not found');
  return { ok: true };
}));

router.patch('/:id/papers', allow('trips.write'), validate(idParam), validate(body({ pod_received: z.boolean() })), handle(async (req) => {
  const row = (await query("UPDATE trips SET pod_received = $1 WHERE id = $2 AND status IN ('delivered', 'closed') RETURNING id", [req.body.pod_received, req.params.id])).rows[0];
  if (!row) throw new ApiError(409, 'Papers can be marked once the trip is delivered');
  return { ok: true };
}));

router.post('/:id/halts', allow('trips.write'), validate(idParam), validate(body({
  halt_type: z.enum(['breakdown', 'rto_stop', 'loading_delay', 'unloading_delay', 'other']).default('breakdown'), location: f.optText(240), notes: f.optText()
})), handle((req) => startHalt(req.params.id, req.body, req.user.id), 201));
router.post('/:id/halts/end', allow('trips.write'), validate(idParam), handle((req) => endHalt(req.params.id)));

router.delete('/:id', allow('trips.approve'), validate(idParam), handle(async (req) => withTransaction(async (client) => {
  const trip = (await client.query('SELECT * FROM trips WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
  if (!trip) throw new ApiError(404, 'Trip not found');
  if (!['planned', 'cancelled'].includes(trip.status)) throw new ApiError(409, 'Cancel the trip first. Only planned or cancelled trips can be deleted.');
  const linked = await client.query(
    `SELECT 1 WHERE EXISTS (SELECT 1 FROM invoice_lines WHERE trip_id = $1) OR EXISTS (SELECT 1 FROM payments WHERE trip_id = $1)
      OR EXISTS (SELECT 1 FROM payment_trip_allocations WHERE trip_id = $1) OR EXISTS (SELECT 1 FROM driver_advances WHERE trip_id = $1)
      OR EXISTS (SELECT 1 FROM hire_payments WHERE trip_id = $1) OR EXISTS (SELECT 1 FROM expense_claims WHERE trip_id = $1 AND status <> 'refused')`, [trip.id]);
  if (linked.rows[0]) throw new ApiError(409, 'Money is recorded against this trip, so it stays as cancelled');
  if (trip.status === 'planned') await releaseCosts(client, trip.id);
  await client.query("DELETE FROM attachments WHERE entity_type = 'trip' AND entity_id = $1", [trip.id]);
  await client.query('DELETE FROM trips WHERE id = $1', [trip.id]);
  return { ok: true };
})));

export async function startHalt(tripId, input, userId) {
  return withTransaction(async (client) => {
    const trip = (await client.query('SELECT status FROM trips WHERE id = $1 FOR UPDATE', [tripId])).rows[0];
    if (!trip) throw new ApiError(404, 'Trip not found');
    if (!['loading', 'in_transit'].includes(trip.status)) throw new ApiError(409, 'Only a trip that is loading or on the road can be stopped');
    const row = await client.query(
      `INSERT INTO trip_halt_logs (trip_id, halt_type, location, notes, reported_by, started_at)
       SELECT $1, $2, $3, $4, $5, COALESCE($6::timestamptz, NOW()) WHERE NOT EXISTS (SELECT 1 FROM trip_halt_logs WHERE trip_id = $1 AND ended_at IS NULL) RETURNING *`,
      [tripId, input.halt_type, input.location || null, input.notes || null, userId, input.at || null]
    );
    if (!row.rows[0]) throw new ApiError(409, 'This trip is already marked as stopped');
    return row.rows[0];
  });
}
export async function endHalt(tripId, at = null) {
  const row = await query('UPDATE trip_halt_logs SET ended_at = GREATEST(COALESCE($2::timestamptz, NOW()), started_at) WHERE trip_id = $1 AND ended_at IS NULL RETURNING *', [tripId, at]);
  if (!row.rows[0]) throw new ApiError(409, 'This trip is not marked as stopped');
  return row.rows[0];
}

export default router;
