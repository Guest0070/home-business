import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../config/db.js';
import { validate } from '../middleware/validate.js';
import { moveTrip } from '../services/tripService.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { cashStatement } from './drivers.js';
import { fileUpload, storeFile } from './files.js';
import { endHalt, startHalt } from './trips.js';

// What a driver sees on his own phone: his trips and his cash, nothing else.
const router = Router();
router.use(allow('driver.self'));
router.use((req, _res, next) => (req.user.driver_id ? next() : next(new ApiError(403, 'This login is not linked to a driver yet. Ask the office.'))));

const columns = `t.id, t.trip_date, t.lr_number, t.status, t.vehicle_no, t.mine_name, t.factory_name, t.distance_km, t.weight_tons, t.received_tons, t.do_number, t.notes, t.eway_bill_no, t.eway_valid_until, t.loaded_at, t.delivered_at,
  (SELECT row_to_json(h) FROM (SELECT halt_type, started_at FROM trip_halt_logs WHERE trip_id = t.id AND ended_at IS NULL LIMIT 1) h) AS halt,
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
    query('SELECT company_name, phone FROM company_settings')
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
export default router;
