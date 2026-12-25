import { Router } from 'express';
import { z } from 'zod';
import { today } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { can } from '../config/permissions.js';
import { validate } from '../middleware/validate.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { insertRow, updateRow } from './fleet.js';

const km = () => z.coerce.number({ error: 'Enter the meter reading' }).int('Whole kilometres only').min(0).max(5e6);
const optKm = () => z.preprocess((v) => (v === '' || v === null ? undefined : v), km().optional());
const notLater = (date) => { if (date > today()) throw new ApiError(400, 'The date is in the future'); };

// ---------------------------------------------------------------- meter readings
/** A meter only goes up, so a reading must fit between the ones before and after it. */
export async function saveReading(client, { vehicleId, date, km: value, source = 'office', userId }) {
  await client.query('SELECT id FROM vehicles WHERE id = $1 FOR NO KEY UPDATE', [vehicleId]);
  const near = (await client.query(
    `SELECT (SELECT km FROM odometer_readings WHERE vehicle_id = $1 AND read_on < $2 ORDER BY read_on DESC LIMIT 1) AS before,
      (SELECT km FROM odometer_readings WHERE vehicle_id = $1 AND read_on > $2 ORDER BY read_on LIMIT 1) AS after,
      (SELECT $3::int - km > 1500 * GREATEST($2::date - read_on, 1) FROM odometer_readings WHERE vehicle_id = $1 AND read_on <= $2 ORDER BY read_on DESC LIMIT 1) AS jump`, [vehicleId, date, value])).rows[0];
  // one digit too many on the phone would block every true reading after it
  if (source === 'driver' && near.jump) throw new ApiError(400, 'That is more than a truck can run since the last reading');
  if (source === 'driver') {
    const same = (await client.query('SELECT km, source FROM odometer_readings WHERE vehicle_id = $1 AND read_on = $2', [vehicleId, date])).rows[0];
    if (same && (same.source === 'office' || value < same.km)) throw new ApiError(400, 'There is already a reading for that day');
    if (near.before === null && value > 1500000) throw new ApiError(400, 'That is more than a truck runs in its life');
  }
  if (near.before !== null && value < near.before) throw new ApiError(400, `The meter already showed ${near.before.toLocaleString('en-IN')} km before that day`);
  if (near.after !== null && value > near.after) throw new ApiError(400, `The meter showed only ${near.after.toLocaleString('en-IN')} km after that day`);
  await client.query('INSERT INTO odometer_readings (vehicle_id, read_on, km, source, created_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (vehicle_id, read_on) DO UPDATE SET km = EXCLUDED.km, source = EXCLUDED.source, created_by = EXCLUDED.created_by', [vehicleId, date, value, source, userId]);
}

// ---------------------------------------------------------------- service by kilometres
export const serviceRoutes = Router();
serviceRoutes.use(allow('ops.view'));
serviceRoutes.get('/', handle(async () => {
  const [due, items, readings] = await Promise.all([
    query('SELECT * FROM service_due ORDER BY vehicle_no, name'),
    query('SELECT * FROM service_items ORDER BY is_active DESC, name'),
    query("SELECT v.id, v.vehicle_no, k.km_now, k.read_on, k.read_km FROM vehicles v JOIN vehicle_km k ON k.vehicle_id = v.id WHERE v.is_active AND v.ownership = 'own' ORDER BY v.vehicle_no")
  ]);
  return { due: due.rows, items: items.rows, trucks: readings.rows };
}));
serviceRoutes.post('/readings', allow('fleet.write'), validate(body({ rows: z.array(z.object({ vehicle_id: z.guid(), km: km() })).min(1).max(300), read_on: f.date() })), handle((req) => withTransaction(async (client) => {
  notLater(req.body.read_on);
  for (const r of req.body.rows) await saveReading(client, { vehicleId: r.vehicle_id, date: req.body.read_on, km: r.km, userId: req.user.id });
  return { saved: req.body.rows.length };
}), 201));
serviceRoutes.post('/done', allow('fleet.write'), validate(body({ vehicle_id: f.uuid(), item_ids: z.array(z.guid()).min(1, 'Choose what was done').max(30), done_on: f.date(), km: km() })), handle((req) => withTransaction(async (client) => {
  notLater(req.body.done_on);
  await saveReading(client, { vehicleId: req.body.vehicle_id, date: req.body.done_on, km: req.body.km, userId: req.user.id });
  for (const id of new Set(req.body.item_ids)) await insertRow(client, 'service_done', { vehicle_id: req.body.vehicle_id, item_id: id, done_on: req.body.done_on, km: req.body.km, created_by: req.user.id });
  return { saved: req.body.item_ids.length };
}), 201));
const itemShape = { name: f.text(80, 2), every_km: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().int().min(500).max(500000).optional()), every_days: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().int().min(1).max(3650).optional()), is_active: f.bool(true) };
const needsOne = (b) => { if (!b.every_km && !b.every_days) throw new ApiError(400, 'Enter kilometres, days, or both'); return b; };
serviceRoutes.post('/items', allow('fleet.write'), validate(body(itemShape)), handle((req) => insertRow({ query }, 'service_items', needsOne(req.body)), 201));
serviceRoutes.put('/items/:id', allow('fleet.write'), validate(idParam), validate(body(itemShape)), handle((req) => updateRow({ query }, 'service_items', req.params.id, needsOne(req.body), 'Service')));

// ---------------------------------------------------------------- tyres
export const tyreRoutes = Router();
tyreRoutes.use(allow('ops.view'));
/** Wheels by axle from the front: single axles have one tyre a side, the others two. */
const layouts = { 6: [1, 1], 10: [1, 2], 12: [2, 2], 14: [3, 2], 16: [2, 3], 18: [1, 4], 22: [1, 5] };
export function wheelsOf(count) {
  const [single, double] = layouts[count] || layouts[12];
  const out = [];
  for (let axle = 1; axle <= single + double; axle += 1) out.push(...(axle <= single ? [`${axle}L`, `${axle}R`] : [`${axle}LO`, `${axle}LI`, `${axle}RI`, `${axle}RO`]));
  return [...out, 'S1', 'S2'];
}
const tyreSql = `SELECT t.*, v.vehicle_no, v.wheels, t.run_km + CASE WHEN t.place = 'truck' AND t.position NOT LIKE 'S%' AND k.read_on IS NOT NULL THEN GREATEST(k.km_now - t.fitted_km, 0) ELSE 0 END AS ran,
  t.price + t.retread_cost AS cost, EXISTS (SELECT 1 FROM tyre_events b WHERE b.tyre_id = t.id AND b.kind = 'burst') AS burst FROM tyres t LEFT JOIN vehicles v ON v.id = t.vehicle_id LEFT JOIN vehicle_km k ON k.vehicle_id = t.vehicle_id`;
const withCost = (row) => ({ ...row, cost_per_km: Number(row.cost) > 0 && row.ran > 1000 ? Math.round(row.cost / row.ran * 1000) / 1000 : null });
const hidePrice = (t) => { for (const key of ['price', 'retread_cost', 'cost', 'cost_per_km', 'amount']) delete t[key]; };
tyreRoutes.get('/', handle(async (req) => {
  const rows = (await query(`${tyreSql} ORDER BY v.vehicle_no NULLS FIRST, t.position, t.serial_no`)).rows.map(withCost);
  const money = can(req.user, 'cash.view');
  const brands = new Map();
  for (const t of rows) {
    const b = brands.get(t.brand || 'No brand') || { brand: t.brand || 'No brand', tyres: 0, km: 0, cost: 0, burst: 0 };
    b.tyres += 1;
    if (t.burst) b.burst += 1;
    if (t.ran > 1000 && Number(t.cost) > 0) { b.km += t.ran; b.cost += Number(t.cost); }
    brands.set(b.brand, b);
  }
  const list = [...brands.values()].map((b) => ({ ...b, cost_per_km: money && b.km ? Math.round(b.cost / b.km * 1000) / 1000 : null })).sort((a, b) => (a.cost_per_km ?? 1e9) - (b.cost_per_km ?? 1e9));
  if (!money) rows.forEach(hidePrice);
  return { tyres: rows, brands: list.map((b) => (money ? b : { brand: b.brand, tyres: b.tyres, km: b.km, burst: b.burst })) };
}));
tyreRoutes.get('/:id', validate(idParam), handle(async (req) => {
  const tyre = (await query(`${tyreSql} WHERE t.id = $1`, [req.params.id])).rows[0];
  if (!tyre) throw new ApiError(404, 'Tyre not found');
  const full = { ...withCost(tyre), events: (await query('SELECT e.*, v.vehicle_no FROM tyre_events e LEFT JOIN vehicles v ON v.id = e.vehicle_id WHERE e.tyre_id = $1 ORDER BY e.happened_on DESC, e.created_at DESC', [tyre.id])).rows };
  if (!can(req.user, 'cash.view')) [full, ...full.events].forEach(hidePrice);
  return full;
}));
const depth = () => f.optNumber(0, 40); const pressure = () => z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().int().min(0).max(250).optional());
async function fit(client, tyre, { vehicle_id: vehicleId, position, km: value, happened_on: date }, userId) {
  const truck = (await client.query('SELECT vehicle_no, wheels FROM vehicles WHERE id = $1', [vehicleId])).rows[0];
  if (!truck) throw new ApiError(400, 'Choose a truck');
  if (!wheelsOf(truck.wheels).includes(position)) throw new ApiError(400, `${truck.vehicle_no} has no such wheel`);
  await saveReading(client, { vehicleId, date, km: value, userId });
  await client.query("UPDATE tyres SET place = 'truck', vehicle_id = $1, position = $2, fitted_on = $3, fitted_km = $4 WHERE id = $5", [vehicleId, position, date, value, tyre.id]);
  await insertRow(client, 'tyre_events', { tyre_id: tyre.id, happened_on: date, kind: 'fit', vehicle_id: vehicleId, position, km: value, created_by: userId });
}
tyreRoutes.post('/', allow('fleet.write'), validate(body({
  serial_nos: z.string().trim().min(1, 'Enter at least one serial number').max(4000), brand: f.optText(60), size: f.optText(30), bought_on: f.date(), price: f.number0(), start_km: optKm(), notes: f.optText(500), supplier_id: f.optUuid(), bill_no: f.optText(80),
  vehicle_id: f.optUuid(), position: f.optText(8), km: optKm()
})), handle((req) => withTransaction(async (client) => {
  const { serial_nos: text, supplier_id: supplier, bill_no: billNo, vehicle_id: vehicleId, position, km: meter, start_km: start, ...row } = req.body;
  notLater(row.bought_on);
  const serials = [...new Set(text.split(/[\s,;]+/).map((x) => x.toUpperCase()).filter(Boolean))];
  if (!serials.length) throw new ApiError(400, 'Enter at least one serial number');
  if (serials.length > 100 || serials.some((x) => x.length > 40)) throw new ApiError(400, 'Up to 100 serial numbers of 40 letters at a time');
  if (vehicleId && serials.length > 1) throw new ApiError(400, 'Fit tyres one at a time');
  if (vehicleId && (!position || meter === undefined)) throw new ApiError(400, 'Choose the wheel and enter the meter reading');
  if (supplier && !can(req.user, 'cash.write')) throw new ApiError(403, 'Your login cannot add a bill to a shop');
  if (supplier && !(row.price > 0)) throw new ApiError(400, 'Enter the price of one tyre, so the bill can be added to the shop');
  const made = [];
  for (const serial of serials) made.push(await insertRow(client, 'tyres', { ...row, serial_no: serial, start_km: start || 0, run_km: start || 0, created_by: req.user.id }));
  if (supplier) await insertRow(client, 'supplier_entries', { supplier_id: supplier, entry_date: row.bought_on, kind: 'bill', item: 'tyres', amount: row.price * serials.length, bill_no: billNo, vehicle_id: vehicleId, notes: `${serials.length} tyre${serials.length === 1 ? '' : 's'}: ${serials.join(', ')}`.slice(0, 1000), created_by: req.user.id });
  if (vehicleId) await fit(client, made[0], { vehicle_id: vehicleId, position, km: meter, happened_on: row.bought_on }, req.user.id);
  return { added: made.length };
}), 201));
/** A serial number typed wrong must be correctable, or the tyre can never be proved to be yours. */
tyreRoutes.put('/:id', allow('fleet.write'), validate(idParam), validate(body({ serial_no: f.text(40, 1), brand: f.optText(60), size: f.optText(30), bought_on: f.date(), price: f.optNumber(), notes: f.optText(500) })), handle(async (req) => {
  notLater(req.body.bought_on);
  const row = { ...req.body, serial_no: req.body.serial_no.toUpperCase().replace(/\s/g, '') };
  if (row.price === undefined || !can(req.user, 'cash.view')) delete row.price;
  await updateRow({ query }, 'tyres', req.params.id, row, 'Tyre');
  return { ok: true };
}));
const goesTo = { remove: 'store', burst: 'scrap', scrap: 'scrap', retread: 'retread' };
tyreRoutes.post('/:id/move', allow('fleet.write'), validate(idParam), validate(body({
  kind: z.enum(['fit', 'remove', 'check', 'retread', 'back', 'scrap', 'burst']), happened_on: f.date(), vehicle_id: f.optUuid(), position: f.optText(8), km: optKm(), depth: depth(), pressure: pressure(), amount: f.optNumber(), notes: f.optText(500)
})), handle((req) => withTransaction(async (client) => {
  const input = req.body;
  notLater(input.happened_on);
  const tyre = (await client.query('SELECT * FROM tyres WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
  if (!tyre) throw new ApiError(404, 'Tyre not found');
  if (tyre.place === 'scrap') throw new ApiError(409, 'This tyre was scrapped');
  if (tyre.place === 'retread' && input.kind === 'retread') throw new ApiError(409, 'This tyre is already away for retreading');
  if (tyre.place !== 'truck' && input.kind !== 'check') { // it cannot have been in two places on the same day
    const since = (await client.query("SELECT MAX(happened_on) AS d FROM tyre_events WHERE tyre_id = $1 AND kind <> 'check'", [tyre.id])).rows[0].d;
    if (since && input.happened_on < since) throw new ApiError(400, `It has been ${tyre.place === 'store' ? 'in the store' : 'away'} only since ${since}`);
    if (input.happened_on < tyre.bought_on) throw new ApiError(400, `It was bought on ${tyre.bought_on}`);
  }
  if (input.kind === 'fit') {
    if (tyre.place !== 'store') throw new ApiError(409, tyre.place === 'truck' ? 'This tyre is on a truck. Take it off first.' : 'This tyre is away for retreading');
    if (!input.vehicle_id || !input.position || input.km === undefined) throw new ApiError(400, 'Choose the truck and wheel, and enter the meter reading');
    await fit(client, tyre, input, req.user.id);
    return { ok: true };
  }
  const event = { tyre_id: tyre.id, happened_on: input.happened_on, kind: input.kind, vehicle_id: tyre.vehicle_id, position: tyre.position, km: input.km, depth: input.depth, pressure: input.pressure, amount: input.amount, notes: input.notes, created_by: req.user.id };
  if (input.kind === 'check') {
    if (input.depth === undefined && input.pressure === undefined) throw new ApiError(400, 'Enter the depth or the pressure');
    await client.query('UPDATE tyres SET last_depth = COALESCE($1, last_depth), last_pressure = COALESCE($2, last_pressure), checked_on = $3 WHERE id = $4', [input.depth ?? null, input.pressure ?? null, input.happened_on, tyre.id]);
  } else if (input.kind === 'back') {
    if (tyre.place !== 'retread') throw new ApiError(409, 'This tyre is not away for retreading');
    await client.query("UPDATE tyres SET place = 'store', retreads = retreads + 1, retread_cost = retread_cost + $1 WHERE id = $2", [input.amount || 0, tyre.id]);
  } else {
    if (tyre.place === 'truck') {
      if (input.km === undefined) throw new ApiError(400, 'Enter the meter reading');
      if (input.km < tyre.fitted_km || input.happened_on < tyre.fitted_on) throw new ApiError(400, `It was fitted on ${tyre.fitted_on} at ${tyre.fitted_km.toLocaleString('en-IN')} km`);
      await saveReading(client, { vehicleId: tyre.vehicle_id, date: input.happened_on, km: input.km, userId: req.user.id });
      event.ran_km = tyre.position.startsWith('S') ? 0 : input.km - tyre.fitted_km; // a spare does not run
    } else if (['remove', 'burst'].includes(input.kind)) throw new ApiError(409, 'This tyre is not on a truck');
    await client.query('UPDATE tyres SET place = $1, vehicle_id = NULL, position = NULL, fitted_on = NULL, fitted_km = NULL, run_km = run_km + $2 WHERE id = $3', [goesTo[input.kind], event.ran_km || 0, tyre.id]);
  }
  await insertRow(client, 'tyre_events', event);
  return { ok: true };
})));

// ---------------------------------------------------------------- what drivers report about their trucks
export const checkRoutes = Router();
export const checkPoints = ['tyres', 'brakes', 'lights', 'oil', 'water', 'mirrors', 'tarpaulin', 'papers'];
checkRoutes.use(allow('ops.view'));
checkRoutes.get('/', handle(async (req) => (await query(
  `SELECT c.*, v.vehicle_no, d.name AS driver_name, d.phone AS driver_phone, u.name AS answered_by_name,
     (SELECT json_agg(json_build_object('id', a.id, 'mime_type', a.mime_type, 'label', a.label)) FROM attachments a WHERE a.entity_type = 'check' AND a.entity_id = c.id) AS photos,
     (SELECT COUNT(*)::INT FROM truck_checks o WHERE o.vehicle_id = c.vehicle_id AND o.faults && c.faults AND o.checked_at BETWEEN c.checked_at - INTERVAL '60 days' AND c.checked_at) AS times
   FROM truck_checks c JOIN vehicles v ON v.id = c.vehicle_id LEFT JOIN drivers d ON d.id = c.driver_id LEFT JOIN users u ON u.id = c.answered_by
   WHERE ($1::uuid IS NULL OR c.vehicle_id = $1) AND ($2 OR c.status <> 'ok') ORDER BY c.status = 'open' DESC, c.checked_at DESC LIMIT 300`,
  [/^[0-9a-f-]{36}$/i.test(req.query.vehicleId || '') ? req.query.vehicleId : null, req.query.all === 'true'])).rows));
checkRoutes.post('/:id/answer', allow('fleet.write'), validate(idParam), validate(body({ answer: f.text(500, 2), workshop: f.bool(false), off_road: f.bool(false) })), handle((req) => withTransaction(async (client) => {
  const check = (await client.query("UPDATE truck_checks SET status = 'done', answer = $1, answered_by = $2, answered_at = NOW() WHERE id = $3 AND status = 'open' RETURNING *", [req.body.answer, req.user.id, req.params.id])).rows[0];
  if (!check) throw new ApiError(409, 'Someone has already answered this report');
  if (req.body.workshop) {
    const busy = (await client.query("SELECT 1 FROM trips WHERE vehicle_id = $1 AND status IN ('loading', 'in_transit')", [check.vehicle_id])).rows[0];
    await insertRow(client, 'maintenance_jobs', { vehicle_id: check.vehicle_id, opened_on: today(), category: check.faults.includes('tyres') ? 'tyres' : 'repair', description: `From the driver’s check: ${check.faults.join(', ')}${check.notes ? `. ${check.notes}` : ''}`.slice(0, 1000), odometer_km: check.odometer_km, off_road: req.body.off_road && !busy, created_by: req.user.id });
    if (req.body.off_road && !busy) await client.query("UPDATE vehicles SET status = 'repair', updated_at = NOW() WHERE id = $1", [check.vehicle_id]);
  }
  return { ok: true };
})));

// ---------------------------------------------------------------- accidents
export const accidentRoutes = Router();
accidentRoutes.use(allow('ops.view'));
const secret = ['injured', 'police_ref', 'claim_no', 'claim_received', 'damage_cost'];
const seen = (user, row) => { if (can(user, 'trips.approve')) return row; const copy = { ...row }; for (const key of secret) delete copy[key]; return copy; };
accidentRoutes.get('/', handle(async (req) => (await query(
  `SELECT a.*, v.vehicle_no, d.name AS driver_name, t.lr_number, a.next_on < CURRENT_DATE AND a.status = 'open' AS overdue FROM accidents a JOIN vehicles v ON v.id = a.vehicle_id LEFT JOIN drivers d ON d.id = a.driver_id LEFT JOIN trips t ON t.id = a.trip_id
   ORDER BY a.status = 'open' DESC, a.next_on NULLS LAST, a.happened_on DESC LIMIT 500`)).rows.map((r) => seen(req.user, r))));
const accidentShape = {
  vehicle_id: f.uuid(), driver_id: f.optUuid(), happened_on: f.date(), place: f.optText(300), what_happened: f.text(3000, 3), injured: f.bool(false), police_ref: f.optText(120), claim_no: f.optText(120),
  damage_cost: f.number0(), claim_received: f.number0(), next_step: f.optText(500), next_on: f.optDate(), status: z.enum(['open', 'closed']).default('open')
};
const accidentRow = (user, input, isNew) => {
  notLater(input.happened_on);
  if (input.status === 'open' && !input.next_on) throw new ApiError(400, 'Enter the date of the next step, so the claim is not forgotten');
  const row = { ...input };
  if (!can(user, 'trips.approve')) for (const key of secret) if (!(isNew && key === 'injured')) delete row[key];
  return row;
};
accidentRoutes.post('/', allow('fleet.write'), validate(body(accidentShape)), handle((req) => withTransaction(async (client) => {
  const row = accidentRow(req.user, req.body, true);
  const trip = (await client.query("SELECT id, driver_id FROM trips WHERE vehicle_id = $1 AND status <> 'cancelled' AND trip_date <= $2 AND COALESCE(delivered_at::date, CURRENT_DATE) >= $2::date ORDER BY trip_date DESC LIMIT 1", [row.vehicle_id, row.happened_on])).rows[0];
  return seen(req.user, await insertRow(client, 'accidents', { ...row, driver_id: row.driver_id || trip?.driver_id, trip_id: trip?.id, created_by: req.user.id }));
}), 201));
accidentRoutes.put('/:id', allow('fleet.write'), validate(idParam), validate(body(accidentShape)), handle(async (req) => seen(req.user, await updateRow({ query }, 'accidents', req.params.id, { ...accidentRow(req.user, req.body, false), updated_at: new Date() }, 'Accident'))));
