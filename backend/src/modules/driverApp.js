import { Router } from 'express';
import { z } from 'zod';
import { timezone } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { validate } from '../middleware/validate.js';
import { moveTrip } from '../services/tripService.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { cashStatement } from './drivers.js';
import { detectType, fileUpload, optionalFile, storeFile } from './files.js';
import { checkPoints, saveReading } from './upkeep.js';
import { endHalt, startHalt } from './trips.js';

// What a driver sees on his own phone: his trips and his cash, nothing else.
const router = Router();
router.use(allow('driver.self'));
router.use((req, _res, next) => (req.user.driver_id ? next() : next(new ApiError(403, 'This login is not linked to a driver yet. Ask the office.'))));

const columns = `t.id, t.trip_date, t.lr_number, t.status, t.vehicle_no, t.mine_name, t.factory_name, t.distance_km, t.weight_tons, t.received_tons, t.do_number, t.notes, t.eway_bill_no, t.eway_valid_until, t.loaded_at, t.delivered_at,
  (SELECT row_to_json(h) FROM (SELECT halt_type, started_at FROM trip_halt_logs WHERE trip_id = t.id AND ended_at IS NULL LIMIT 1) h) AS halt,
  EXISTS (SELECT 1 FROM truck_checks k WHERE k.trip_id = t.id AND k.checked_at::date = CURRENT_DATE) AS checked_today,
  (SELECT row_to_json(c) FROM (SELECT k.status, k.faults, k.answer FROM truck_checks k WHERE k.trip_id = t.id AND k.status <> 'ok' ORDER BY k.checked_at DESC LIMIT 1) c) AS report,
  (SELECT COUNT(*)::INT FROM attachments a WHERE a.entity_type = 'trip' AND a.entity_id = t.id) AS photos`;
// The phone keeps updates while there is no signal and sends them later, with the time they happened.
// The same update can arrive twice when only the answer was lost, so a repeat is accepted quietly.
const happened = z.string().datetime({ offset: true }).optional();
const whenHappened = (text, tripDate) => { const time = Date.parse(text || ''); return time <= Date.now() && time > Date.now() - 30 * 86400000 && (!tripDate || time > Date.parse(tripDate) - 86400000) ? new Date(time) : null; };
const openHalt = async (id) => (await query('SELECT * FROM trip_halt_logs WHERE trip_id = $1 AND ended_at IS NULL', [id])).rows[0];
async function ownTrip(req) {
  const row = (await query('SELECT id, status, trip_date FROM trips WHERE id = $1 AND driver_id = $2', [req.params.id, req.user.driver_id])).rows[0];
  if (!row) throw new ApiError(404, 'This trip is not yours');
  return row;
}
router.get('/', handle(async (req) => {
  const [current, recent, cash, office] = await Promise.all([
    query(`SELECT ${columns} FROM trip_financials t WHERE t.driver_id = $1 AND t.status IN ('planned', 'loading', 'in_transit') ORDER BY CASE t.status WHEN 'in_transit' THEN 1 WHEN 'loading' THEN 2 ELSE 3 END, t.trip_date`, [req.user.driver_id]),
    query(`SELECT ${columns} FROM trip_financials t WHERE t.driver_id = $1 AND t.status IN ('delivered', 'closed') ORDER BY t.trip_date DESC, t.created_at DESC LIMIT 15`, [req.user.driver_id]),
    query('SELECT balance FROM driver_cash WHERE driver_id = $1', [req.user.driver_id]),
    query('SELECT company_name, phone, insurance_phone FROM company_settings')
  ]);
  return { current: current.rows, recent: recent.rows, cash_balance: cash.rows[0]?.balance || 0, office: office.rows[0] };
}));
router.get('/cash', handle((req) => cashStatement(req.user.driver_id)));
router.post('/trips/:id/status', validate(idParam), validate(body({
  status: z.enum(['loading', 'in_transit', 'delivered']), weight_tons: f.optNumber(0.1, 200), received_tons: f.optNumber(0, 200), at: happened
})), handle(async (req) => {
  const trip = await ownTrip(req);
  if (trip.status === req.body.status) {
    // The office was quicker, or this is the same update again. What the driver knows and the office left blank is still saved.
    const field = { in_transit: 'weight_tons', delivered: 'received_tons' }[trip.status];
    const value = field && req.body[field];
    if (value !== undefined && value !== null) await query(`UPDATE trips SET ${field} = $1, updated_at = NOW() WHERE id = $2 AND ${field} IS NULL`, [value, trip.id]);
    return { ok: true, repeated: true };
  }
  const forward = { planned: ['loading'], loading: ['in_transit'], in_transit: ['delivered'] };
  if (!forward[trip.status]?.includes(req.body.status)) throw new ApiError(409, 'The office has already changed this trip. Refresh the page.');
  await withTransaction((client) => moveTrip(client, trip.id, req.body, { at: whenHappened(req.body.at, trip.trip_date) }));
  return { ok: true };
}));
router.post('/trips/:id/halt', validate(idParam), validate(body({ halt_type: z.enum(['breakdown', 'rto_stop', 'loading_delay', 'unloading_delay', 'other']), location: f.optText(240), notes: f.optText(500), at: happened })), handle(async (req) => {
  await ownTrip(req);
  const at = whenHappened(req.body.at);
  const again = at && (await query('SELECT * FROM trip_halt_logs WHERE trip_id = $1 AND reported_by = $2 AND started_at = $3', [req.params.id, req.user.id, at])).rows[0];
  if (again) return again; // sent twice, and the stop may be over by now
  const mine = async () => { const open = await openHalt(req.params.id); return open?.halt_type === req.body.halt_type && open.reported_by === req.user.id ? open : null; };
  return (await mine()) || startHalt(req.params.id, { ...req.body, at }, req.user.id).catch(async (error) => {
    const twin = error.statusCode === 409 && await mine(); // the same report arrived twice at the same moment
    if (twin) return twin;
    throw error;
  });
}, 201));
router.post('/trips/:id/halt/end', validate(idParam), validate(body({ at: happened })), handle(async (req) => {
  await ownTrip(req);
  return (await openHalt(req.params.id)) ? endHalt(req.params.id, whenHappened(req.body.at)) : { ok: true, repeated: true };
}));
router.post('/trips/:id/photo', validate(idParam), fileUpload, handle(async (req) => {
  const trip = await ownTrip(req);
  return storeFile({ entityType: 'trip', entityId: trip.id, label: req.body.label || 'Photo from driver', file: req.file, userId: req.user.id, once: true });
}, 201));

// ---- what he spent, and how his truck is
/** Looked at before anything is saved, or he would hear “refused” for an expense the office already has. */
const realPhoto = (req, _res, next) => next(req.file && !detectType(req.file.buffer) ? new ApiError(400, 'Only photos and PDF files can be attached') : undefined);
router.get('/claims', handle(async (req) => (await query("SELECT c.id, c.kind, c.amount, c.litres, c.notes, c.spent_at, c.status, c.reason, c.trip_id, t.lr_number FROM expense_claims c JOIN trips t ON t.id = c.trip_id WHERE c.driver_id = $1 ORDER BY c.created_at DESC LIMIT 40", [req.user.driver_id])).rows));
const claimShape = body({ kind: z.enum(['toll', 'diesel', 'repair', 'food', 'loading', 'police', 'other']), amount: f.amount(), litres: f.optNumber(0.1, 2000), notes: f.optText(300), ref: f.text(60, 8), at: happened });
/** Sent from the phone's waiting list, so the same one can come twice: `ref` is made once on the phone. */
router.post('/trips/:id/claim', validate(idParam), optionalFile, realPhoto, validate(claimShape), handle(async (req) => {
  const trip = await ownTrip(req);
  if (req.body.amount > 200000) throw new ApiError(400, 'Check the amount');
  const row = (await query(`INSERT INTO expense_claims (driver_id, trip_id, kind, amount, litres, notes, spent_at, client_ref) VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7, NOW()),$8) ON CONFLICT (client_ref) DO NOTHING RETURNING id`,
    [req.user.driver_id, trip.id, req.body.kind, req.body.amount, req.body.kind === 'diesel' ? req.body.litres ?? null : null, req.body.notes ?? null, whenHappened(req.body.at, trip.trip_date), req.body.ref])).rows[0]
    || (await query('SELECT id FROM expense_claims WHERE client_ref = $1 AND driver_id = $2', [req.body.ref, req.user.driver_id])).rows[0];
  if (row && req.file) await storeFile({ entityType: 'claim', entityId: row.id, label: 'Bill', file: req.file, userId: req.user.id, once: true });
  return { ok: true };
}, 201));
router.post('/trips/:id/check', validate(idParam), optionalFile, realPhoto, validate(body({ faults: z.preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v ?? []), z.array(z.enum(checkPoints)).max(8)), notes: f.optText(500), odometer_km: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().int().min(0).max(5e6).optional()), ref: f.text(60, 8), at: happened })), handle(async (req) => {
  await ownTrip(req);
  const { faults, notes, odometer_km: km, ref } = req.body;
  const at = whenHappened(req.body.at) || new Date();
  const row = await withTransaction(async (client) => {
    const truck = (await client.query('SELECT vehicle_id FROM trips WHERE id = $1', [req.params.id])).rows[0].vehicle_id;
    const made = (await client.query('INSERT INTO truck_checks (vehicle_id, driver_id, trip_id, checked_at, faults, notes, odometer_km, status, client_ref) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (client_ref) DO NOTHING RETURNING id',
      [truck, req.user.driver_id, req.params.id, at, faults, notes ?? null, km ?? null, faults.length || notes ? 'open' : 'ok', ref])).rows[0];
    // a meter typed wrong must not lose the report about the brakes
    if (made && km) { await client.query('SAVEPOINT meter'); await saveReading(client, { vehicleId: truck, date: new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(at), km, source: 'driver', userId: req.user.id }).catch(() => client.query('ROLLBACK TO SAVEPOINT meter')); }
    return made || (await client.query('SELECT id FROM truck_checks WHERE client_ref = $1 AND driver_id = $2', [ref, req.user.driver_id])).rows[0];
  });
  if (row && req.file) await storeFile({ entityType: 'check', entityId: row.id, label: faults.join(', ') || 'Truck', file: req.file, userId: req.user.id, once: true });
  return { ok: true };
}, 201));
router.get('/salary', handle(async (req) => ({
  slips: (await query('SELECT id, month, salary, leave_days, leave_cut, extra, extra_note, loan_cut, cash_cut, paid_before, net, paid_on FROM salary_sheets WHERE driver_id = $1 ORDER BY month DESC LIMIT 24', [req.user.driver_id])).rows,
  loan: Number((await query('SELECT balance FROM driver_loan_balances WHERE driver_id = $1', [req.user.driver_id])).rows[0]?.balance || 0)
})));
export default router;
