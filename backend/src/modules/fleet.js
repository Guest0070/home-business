import { Router } from 'express';
import { z } from 'zod';
import { today } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { can } from '../config/permissions.js';
import { validate } from '../middleware/validate.js';
import { assertMayUnlink, postBankEntry, removeBankEntry } from '../services/bankLinks.js';
import { syncAssignments } from '../services/driverStatus.js';
import { buildExpiryPdf } from '../services/expiryPdf.js';
import { buildVehicleExportWorkbook, buildVehicleTemplateWorkbook, importVehiclesFromWorkbook, previewVehicleWorkbook } from '../services/vehicleExcelService.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { sendWorkbook, uploadFile } from '../utils/upload.js';

const excel = uploadFile(['.xlsx']);
const nullify = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === undefined ? null : v]));

async function insertRow(client, table, row) {
  const data = nullify(row);
  const keys = Object.keys(data);
  return (await client.query(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, Object.values(data))).rows[0];
}
async function updateRow(client, table, id, row, label) {
  const data = nullify(row);
  const keys = Object.keys(data);
  const result = await client.query(`UPDATE ${table} SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')} WHERE id = $${keys.length + 1} RETURNING *`, [...Object.values(data), id]);
  if (!result.rows[0]) throw new ApiError(404, `${label} not found`);
  return result.rows[0];
}
const db = { query };

/** Deletes a record nobody uses, or hides it when history depends on it. */
async function removeOrArchive(table, id, label) {
  try {
    const gone = await query(`DELETE FROM ${table} WHERE id = $1 RETURNING id`, [id]);
    if (table === 'vehicles') await query("DELETE FROM attachments WHERE entity_type = 'vehicle' AND entity_id = $1", [id]);
    if (!gone.rows[0]) throw new ApiError(404, `${label} not found`);
    return { mode: 'deleted', message: `${label} deleted` };
  } catch (error) {
    if (error.code !== '23503') throw error;
    await query(`UPDATE ${table} SET is_active = FALSE WHERE id = $1`, [id]);
    return { mode: 'archived', message: `${label} has history, so it was archived instead of deleted` };
  }
}

// ---------------------------------------------------------------- trucks
export const vehicleRoutes = Router();
const vehicleShape = {
  vehicle_no: z.string().trim().min(4, 'Enter the truck number').max(40).transform((v) => v.toUpperCase().replace(/[\s-]+/g, '')),
  ownership: z.enum(['own', 'market']), owner_name: f.optText(140), owner_phone: f.optText(40),
  chassis_last5: z.preprocess((v) => v || undefined, z.string().regex(/^[A-Za-z0-9]{5}$/, 'Exactly 5 characters').optional()),
  capacity_tons: f.optNumber(0.1, 200), gps_provider: f.optText(40), gps_vehicle_ref: f.optText(120), wheels: z.preprocess((v) => (v === '' || v === null ? undefined : Number(v)), z.union([6, 10, 12, 14, 16, 18, 22].map((n) => z.literal(n))).optional()), notes: f.optText(), is_active: f.bool(true)
};
const vehicleStatus = z.object({ status: z.enum(['available', 'standby', 'repair']) });

vehicleRoutes.use(allow('ops.view'));
vehicleRoutes.get('/', handle(async (req) => (await query(`SELECT * FROM vehicle_overview ${req.query.all === 'true' ? '' : 'WHERE is_active'} ORDER BY vehicle_no`)).rows));
vehicleRoutes.get('/template', allow('fleet.write'), handle(async (_q, res) => sendWorkbook(res, await buildVehicleTemplateWorkbook(), 'truck-import-template.xlsx')));
vehicleRoutes.get('/export', handle(async (_q, res) => sendWorkbook(res, await buildVehicleExportWorkbook(), 'trucks.xlsx')));
vehicleRoutes.post('/import/preview', allow('fleet.write'), excel, handle((req) => previewVehicleWorkbook(req.file.buffer)));
vehicleRoutes.post('/import', allow('fleet.write'), excel, handle((req) => importVehiclesFromWorkbook(req.file.buffer)));
/** What every truck did, day by day: trips, workshop, and the gaps between. */
vehicleRoutes.get('/timeline', handle(async (req) => {
  const days = Math.min(62, Math.max(7, Number.parseInt(req.query.days, 10) || 21));
  const from = (await query('SELECT CURRENT_DATE - $1::int AS d', [days - 1])).rows[0].d;
  const [vehicles, trips, jobs] = await Promise.all([
    query('SELECT id, vehicle_no, ownership, status FROM vehicles WHERE is_active ORDER BY vehicle_no'),
    query(`SELECT * FROM (SELECT t.id, t.vehicle_id, t.lr_number, t.status, t.trip_date AS start_date, t.driver_name, m.name AS mine_name, f.name AS factory_name,
        GREATEST(t.trip_date, CASE WHEN t.status IN ('loading', 'in_transit') THEN CURRENT_DATE ELSE COALESCE(t.delivered_at::date, t.trip_date) END) AS end_date
      FROM trips t LEFT JOIN mines m ON m.id = t.mine_id LEFT JOIN factories f ON f.id = t.factory_id WHERE t.status NOT IN ('cancelled', 'planned')) x
      WHERE end_date >= $1 AND start_date <= CURRENT_DATE ORDER BY start_date`, [from]),
    query('SELECT id, vehicle_id, description, opened_on AS start_date, COALESCE(closed_on, CURRENT_DATE) AS end_date FROM maintenance_jobs WHERE off_road AND COALESCE(closed_on, CURRENT_DATE) >= $1 AND opened_on <= CURRENT_DATE', [from])
  ]);
  return { from, to: today(), days, vehicles: vehicles.rows, trips: trips.rows, jobs: jobs.rows };
}));
vehicleRoutes.get('/:id', validate(idParam), handle(async (req) => {
  const vehicle = (await query('SELECT * FROM vehicle_overview WHERE id = $1', [req.params.id])).rows[0];
  if (!vehicle) throw new ApiError(404, 'Truck not found');
  const [papers, jobs, challans, trips, totals] = await Promise.all([
    query('SELECT * FROM compliance_reminders WHERE vehicle_id = $1 ORDER BY status, due_date', [vehicle.id]),
    query("SELECT j.*, b.bank_account_id FROM maintenance_jobs j LEFT JOIN bank_transactions b ON b.link_kind = 'maintenance' AND b.link_id = j.id WHERE j.vehicle_id = $1 ORDER BY j.opened_on DESC LIMIT 30", [vehicle.id]),
    query('SELECT * FROM traffic_challans WHERE vehicle_id = $1 ORDER BY offence_date DESC LIMIT 30', [vehicle.id]),
    query('SELECT id, trip_date, lr_number, status, driver_name, mine_name, factory_name, weight_tons FROM trip_financials WHERE vehicle_id = $1 ORDER BY trip_date DESC, created_at DESC LIMIT 15', [vehicle.id]),
    can(req.user, 'money.view') ? query(
      `SELECT (SELECT COUNT(*)::INT FROM trips WHERE vehicle_id = $1 AND status <> 'cancelled' AND trip_date > CURRENT_DATE - 90) AS trips,
        (SELECT COALESCE(SUM(profit), 0) FROM trip_financials WHERE vehicle_id = $1 AND status IN ('in_transit', 'delivered', 'closed') AND trip_date > CURRENT_DATE - 90) AS trip_profit,
        (SELECT COALESCE(SUM(amount), 0) FROM other_costs WHERE vehicle_id = $1 AND kind = 'workshop' AND cost_date > CURRENT_DATE - 90) AS workshop,
        (SELECT COALESCE(SUM(amount), 0) FROM other_costs WHERE vehicle_id = $1 AND kind = 'challans' AND cost_date > CURRENT_DATE - 90) AS challans,
        (SELECT COALESCE(SUM(amount), 0) FROM other_costs WHERE vehicle_id = $1 AND kind IN ('tolls', 'shops', 'driver_expenses') AND cost_date > CURRENT_DATE - 90) AS other`, [vehicle.id]) : { rows: [null] }
  ]);
  return { ...vehicle, papers: papers.rows, jobs: jobs.rows, challans: challans.rows, trips: trips.rows, last90: totals.rows[0] };
}));
vehicleRoutes.post('/', allow('fleet.write'), validate(body(vehicleShape)), handle((req) => withTransaction((c) => insertRow(c, 'vehicles', req.body)), 201));
vehicleRoutes.put('/:id', allow('fleet.write'), validate(idParam), validate(body(vehicleShape)), handle((req) => updateRow(db, 'vehicles', req.params.id, { ...req.body, updated_at: new Date() }, 'Truck')));
vehicleRoutes.patch('/:id/status', allow('fleet.write'), validate(idParam), validate(z.object({ body: vehicleStatus, query: z.any().optional(), params: z.any().optional() })), handle((req) => withTransaction(async (client) => {
  const busy = await client.query("SELECT lr_number FROM trips WHERE vehicle_id = $1 AND status IN ('loading', 'in_transit') LIMIT 1", [req.params.id]);
  const now = (await client.query('SELECT status FROM vehicles WHERE id = $1', [req.params.id])).rows[0]?.status;
  if (busy.rows[0] && now === 'repair' && req.body.status === 'available') return updateRow(client, 'vehicles', req.params.id, { status: 'on_trip', updated_at: new Date() }, 'Truck'); // repaired on the road
  if (busy.rows[0] && req.body.status !== 'repair') throw new ApiError(409, `This truck is on trip ${busy.rows[0].lr_number || ''}. Mark the trip delivered to free it.`);
  return updateRow(client, 'vehicles', req.params.id, { status: req.body.status, updated_at: new Date() }, 'Truck');
})));
vehicleRoutes.delete('/:id', allow('fleet.write'), validate(idParam), handle(async (req) => {
  const busy = await query("SELECT 1 FROM trips WHERE vehicle_id = $1 AND status IN ('loading', 'in_transit')", [req.params.id]);
  if (busy.rows[0]) throw new ApiError(409, 'This truck is on a trip');
  const papers = await query('SELECT 1 FROM vehicle_compliance_items WHERE vehicle_id = $1 LIMIT 1', [req.params.id]);
  if (papers.rows[0]) {
    await query('UPDATE vehicles SET is_active = FALSE, updated_at = NOW() WHERE id = $1', [req.params.id]);
    return { mode: 'archived', message: 'Truck has papers on file, so it was archived instead of deleted' };
  }
  return removeOrArchive('vehicles', req.params.id, 'Truck');
}));

// ---------------------------------------------------------------- mines, parties, routes
function masterRouter(table, label, shape, write) {
  const router = Router();
  router.use(allow('ops.view'));
  router.get('/', handle(async (req) => (await query(`SELECT * FROM ${table} ${req.query.all === 'true' ? '' : 'WHERE is_active'} ORDER BY name`)).rows));
  router.post('/', allow(...write), validate(body(shape)), handle((req) => withTransaction((c) => insertRow(c, table, req.body)), 201));
  router.put('/:id', allow(...write), validate(idParam), validate(body(shape)), handle((req) => updateRow(db, table, req.params.id, req.body, label)));
  router.delete('/:id', allow(...write), validate(idParam), handle((req) => removeOrArchive(table, req.params.id, label)));
  return router;
}
export const mineRoutes = masterRouter('mines', 'Mine', { name: f.text(160, 2), location: f.optText(200), closed_weekday: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().int().min(0).max(6).optional()), is_active: f.bool(true) }, ['fleet.write', 'billing.write']);
export const factoryRoutes = masterRouter('factories', 'Party', {
  name: f.text(160, 2), contact_name: f.optText(120), phone: f.optText(40), email: f.optText(180), address: f.optText(), gstin: f.gstin(), state_code: f.stateCode(),
  credit_days: f.optNumber(0, 365), shortage_allow_pct: z.preprocess((v) => (v === '' || v === null ? 0 : v), z.coerce.number().min(0).max(20).optional()), is_active: f.bool(true)
}, ['fleet.write', 'billing.write']);

export const routeRoutes = Router();
const routeShape = { mine_id: f.uuid(), factory_id: f.uuid(), distance_km: f.amount(), expected_diesel_litres: f.optNumber(0.1, 5000) };
routeRoutes.use(allow('ops.view'));
routeRoutes.get('/', handle(async () => (await query(
  'SELECT r.*, m.name AS mine_name, f.name AS factory_name FROM routes r JOIN mines m ON m.id = r.mine_id JOIN factories f ON f.id = r.factory_id ORDER BY m.name, f.name')).rows));
routeRoutes.post('/', allow('fleet.write'), validate(body(routeShape)), handle((req) => withTransaction((c) => insertRow(c, 'routes', req.body)), 201));
routeRoutes.put('/:id', allow('fleet.write'), validate(idParam), validate(body(routeShape)), handle((req) => updateRow(db, 'routes', req.params.id, req.body, 'Route')));
routeRoutes.delete('/:id', allow('fleet.write'), validate(idParam), handle(async (req) => {
  if (!(await query('DELETE FROM routes WHERE id = $1 RETURNING id', [req.params.id])).rows[0]) throw new ApiError(404, 'Route not found');
  return { mode: 'deleted', message: 'Route deleted' };
}));

// ---------------------------------------------------------------- papers
export const complianceRoutes = Router();
export const documentTypes = ['insurance', 'road_tax', 'fitness', 'all_india_permit', 'pollution_certificate', 'mining_certificate'];
const paperShape = {
  vehicle_id: f.uuid(), document_type: z.enum(documentTypes), reference_no: f.optText(120), provider_name: f.optText(140), issue_date: f.optDate(), due_date: f.date(),
  reminder_days: z.coerce.number().int().min(0).max(365).default(15), status: z.enum(['active', 'completed']).default('active'), notes: f.optText()
};
const checkDates = (row) => { if (row.issue_date && row.issue_date > row.due_date) throw new ApiError(400, 'The expiry date is before the issue date'); };
complianceRoutes.use(allow('ops.view'));
complianceRoutes.get('/', handle(async (req) => (await query(
  `SELECT * FROM compliance_reminders WHERE ($1::uuid IS NULL OR vehicle_id = $1) AND ($2 OR status <> 'completed') ORDER BY due_date, vehicle_no`,
  [req.query.vehicleId || null, req.query.all === 'true'])).rows));
complianceRoutes.get('/matrix', handle(async () => {
  const [vehicles, papers] = await Promise.all([
    query('SELECT id, vehicle_no, ownership FROM vehicles WHERE is_active ORDER BY vehicle_no'),
    query("SELECT DISTINCT ON (vehicle_id, document_type) id, vehicle_id, document_type, due_date, days_left, reminder_state, reference_no FROM compliance_reminders WHERE status <> 'completed' ORDER BY vehicle_id, document_type, due_date DESC")
  ]);
  return { documentTypes, vehicles: vehicles.rows, papers: papers.rows };
}));
complianceRoutes.get('/expiry-pdf', handle(async (req, res) => {
  const month = req.query.month || today().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ApiError(400, 'Choose a month');
  const rows = (await query("SELECT * FROM compliance_reminders WHERE status <> 'completed' AND due_date >= $1::date AND due_date < $1::date + INTERVAL '1 month' ORDER BY due_date, vehicle_no", [`${month}-01`])).rows;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="document-expiry-${month}.pdf"`);
  res.send(buildExpiryPdf(month, rows));
}));
complianceRoutes.post('/', allow('fleet.write'), validate(body(paperShape)), handle((req) => withTransaction(async (client) => {
  checkDates(req.body);
  const created = await insertRow(client, 'vehicle_compliance_items', req.body);
  // A renewal replaces the paper it renews, so the old one stops raising alerts.
  await client.query("UPDATE vehicle_compliance_items SET status = 'completed', updated_at = NOW() WHERE vehicle_id = $1 AND document_type = $2 AND id <> $3 AND status <> 'completed' AND due_date <= $4",
    [created.vehicle_id, created.document_type, created.id, created.due_date]);
  return created;
}), 201));
complianceRoutes.put('/:id', allow('fleet.write'), validate(idParam), validate(body(paperShape)), handle((req) => {
  checkDates(req.body);
  return updateRow(db, 'vehicle_compliance_items', req.params.id, { ...req.body, updated_at: new Date() }, 'Paper');
}));
complianceRoutes.delete('/:id', allow('fleet.write'), validate(idParam), handle(async (req) => withTransaction(async (client) => {
  if (!(await client.query('DELETE FROM vehicle_compliance_items WHERE id = $1 RETURNING id', [req.params.id])).rows[0]) throw new ApiError(404, 'Paper not found');
  await client.query("DELETE FROM attachments WHERE entity_type = 'compliance' AND entity_id = $1", [req.params.id]);
  return { message: 'Paper deleted' };
})));

// ---------------------------------------------------------------- challans
export const challanRoutes = Router();
const challanShape = {
  challan_no: z.string().trim().min(3, 'Enter the challan number').max(60).transform((v) => v.toUpperCase()), vehicle_id: f.uuid(), driver_id: f.optUuid(), offence_date: f.date(),
  offence: f.optText(240), location: f.optText(160), amount: f.number0(), recover_from_driver: f.bool(false), notes: f.optText()
};
/** The trip that truck was on that day tells us who was driving. */
async function whoWasDriving(client, vehicleId, date) {
  return (await client.query(
    `SELECT id AS trip_id, driver_id FROM trips WHERE vehicle_id = $1 AND status <> 'cancelled' AND trip_date <= $2::date
      AND COALESCE(delivered_at::date, CASE WHEN status IN ('loading', 'in_transit') THEN CURRENT_DATE ELSE trip_date END) >= $2::date
     ORDER BY trip_date DESC, created_at DESC LIMIT 1`, [vehicleId, date])).rows[0] || {};
}
async function addChallan(client, input, userId) {
  const guess = await whoWasDriving(client, input.vehicle_id, input.offence_date);
  return insertRow(client, 'traffic_challans', { ...input, driver_id: input.driver_id || guess.driver_id, trip_id: guess.trip_id, created_by: userId });
}
challanRoutes.use(allow('ops.view'));
challanRoutes.get('/', handle(async (req) => (await query(
  `SELECT c.*, v.vehicle_no, v.ownership, d.name AS driver_name, t.lr_number FROM traffic_challans c JOIN vehicles v ON v.id = c.vehicle_id
   LEFT JOIN drivers d ON d.id = c.driver_id LEFT JOIN trips t ON t.id = c.trip_id
   WHERE ($1::text IS NULL OR c.status = $1) ORDER BY c.offence_date DESC, c.created_at DESC LIMIT 1000`, [req.query.status || null])).rows));
challanRoutes.post('/', allow('fleet.write', 'cash.write'), validate(body(challanShape)), handle((req) => withTransaction((c) => addChallan(c, req.body, req.user.id)), 201));
challanRoutes.post('/bulk', allow('fleet.write', 'cash.write'), validate(body({
  rows: z.array(z.object({ challan_no: z.string(), vehicle_no: z.string(), offence_date: z.string(), amount: z.any().optional(), offence: z.any().optional(), location: z.any().optional() })).min(1, 'Paste at least one row').max(300)
})), handle((req) => withTransaction(async (client) => {
  const vehicles = new Map((await client.query('SELECT id, vehicle_no FROM vehicles')).rows.map((v) => [v.vehicle_no.replace(/[^A-Z0-9]/gi, '').toUpperCase(), v.id]));
  const known = new Set((await client.query('SELECT challan_no FROM traffic_challans')).rows.map((r) => r.challan_no));
  const result = { added: 0, skipped: [] };
  for (const [index, raw] of req.body.rows.entries()) {
    const skip = (reason) => result.skipped.push({ row: index + 1, challan_no: raw.challan_no, reason });
    const vehicleId = vehicles.get(raw.vehicle_no.replace(/[^A-Z0-9]/gi, '').toUpperCase());
    const parsed = z.object(challanShape).safeParse({ ...raw, vehicle_id: vehicleId, amount: String(raw.amount ?? '').replace(/₹|rs\.?|inr|[,\s]|\/-?$/gi, '') });
    if (!vehicleId) skip(`Truck ${raw.vehicle_no || '(blank)'} is not in the list`);
    else if (!parsed.success) skip(parsed.error.issues[0].message);
    else if (known.has(parsed.data.challan_no)) skip('Already recorded');
    else {
      await addChallan(client, parsed.data, req.user.id);
      known.add(parsed.data.challan_no);
      result.added += 1;
    }
  }
  return result;
})));
challanRoutes.post('/pay', allow('cash.write'), validate(body({
  items: z.array(z.object({ id: z.guid(), paid_amount: z.coerce.number().min(0).max(1e7) })).min(1, 'Choose at least one challan').max(300),
  paid_on: f.date(), payment_ref: f.optText(120), bank_account_id: f.optUuid()
})), handle((req) => withTransaction(async (client) => {
  if (req.body.bank_account_id && !can(req.user, 'bank.write')) throw new ApiError(403, 'Your login cannot post to a bank account');
  let total = 0;
  for (const item of req.body.items) {
    const row = (await client.query(
      `UPDATE traffic_challans SET status = 'paid', paid_on = $1, paid_amount = $2, payment_ref = $3, updated_at = NOW()
       WHERE id = $4 AND status IN ('pending', 'contested') RETURNING *, (SELECT vehicle_no FROM vehicles v WHERE v.id = vehicle_id) AS vehicle_no`,
      [req.body.paid_on, item.paid_amount, req.body.payment_ref || null, item.id])).rows[0];
    if (!row) throw new ApiError(409, 'One of these challans is already settled. Refresh the list and try again.');
    total += Number(item.paid_amount);
    await postBankEntry(client, {
      kind: 'challan', id: row.id, accountId: req.body.bank_account_id, date: req.body.paid_on, direction: 'debit', amount: item.paid_amount,
      narration: `Challan ${row.challan_no} ${row.vehicle_no}`, reference: req.body.payment_ref, userId: req.user.id
    });
  }
  return { paid: req.body.items.length, total };
})));
challanRoutes.put('/:id', allow('fleet.write', 'cash.write'), validate(idParam), validate(body(challanShape)), handle((req) => updateRow(db, 'traffic_challans', req.params.id, { ...req.body, updated_at: new Date() }, 'Challan')));
challanRoutes.patch('/:id/status', allow('cash.write'), validate(idParam), validate(body({ status: z.enum(['pending', 'contested', 'waived']) })), handle((req) => withTransaction(async (client) => {
  await assertMayUnlink(client, req.user, 'challan', req.params.id);
  await removeBankEntry(client, 'challan', req.params.id);
  return updateRow(client, 'traffic_challans', req.params.id, { status: req.body.status, paid_on: null, paid_amount: null, payment_ref: null, updated_at: new Date() }, 'Challan');
})));
challanRoutes.delete('/:id', allow('fleet.write', 'cash.write'), validate(idParam), handle((req) => withTransaction(async (client) => {
  const row = (await client.query('DELETE FROM traffic_challans WHERE id = $1 RETURNING status', [req.params.id])).rows[0];
  if (!row) throw new ApiError(404, 'Challan not found');
  if (row.status === 'paid') throw new ApiError(409, 'A paid challan cannot be deleted. Mark it unpaid first.');
  return { message: 'Challan deleted' };
})));

// ---------------------------------------------------------------- workshop
export const maintenanceRoutes = Router();
const jobShape = {
  vehicle_id: f.uuid(), opened_on: f.date(), closed_on: f.optDate(), category: z.enum(['service', 'repair', 'tyres', 'battery', 'accident', 'body', 'other']).default('repair'),
  description: f.text(1000, 2), vendor: f.optText(160), odometer_km: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().int().min(0).max(5e6).optional()),
  parts_cost: f.number0(), labour_cost: f.number0(), off_road: f.bool(true), next_due_date: f.optDate(), bill_no: f.optText(80), bank_account_id: f.optUuid(), supplier_id: f.optUuid()
};
async function syncWorkshop(client, vehicleId) {
  const open = await client.query('SELECT 1 FROM maintenance_jobs WHERE vehicle_id = $1 AND closed_on IS NULL AND off_road LIMIT 1', [vehicleId]);
  if (open.rows[0]) await client.query("UPDATE vehicles SET status = 'repair', updated_at = NOW() WHERE id = $1 AND status <> 'repair'", [vehicleId]);
  else {
    await client.query("UPDATE vehicles SET status = 'available', updated_at = NOW() WHERE id = $1 AND status = 'repair'", [vehicleId]);
    await syncAssignments(client, { vehicleIds: [vehicleId] });
  }
}
async function saveJob(client, input, user, id = null) {
  const { bank_account_id: accountId, ...row } = input;
  if (accountId && row.supplier_id) throw new ApiError(400, 'Choose either the bank it was paid from or the shop it is owed to, not both');
  if (row.odometer_km !== undefined) {
    const seen = (await client.query('SELECT MAX(km) AS km FROM odometer_readings WHERE vehicle_id = $1 AND read_on <= $2', [row.vehicle_id, row.opened_on])).rows[0].km;
    if (seen !== null && row.odometer_km < seen) throw new ApiError(400, `The meter already showed ${seen.toLocaleString('en-IN')} km by then. Check the odometer figure.`);
  }
  if (row.closed_on && row.closed_on < row.opened_on) throw new ApiError(400, 'The finish date is before the start date');
  const before = id ? (await client.query('SELECT vehicle_id FROM maintenance_jobs WHERE id = $1', [id])).rows[0] : null;
  const saved = id ? await updateRow(client, 'maintenance_jobs', id, { ...row, updated_at: new Date() }, 'Job') : await insertRow(client, 'maintenance_jobs', { ...row, created_by: user.id });
  if (!can(user, 'bank.write')) {
    const linked = (await client.query("SELECT amount FROM bank_transactions WHERE link_kind = 'maintenance' AND link_id = $1 AND matched_at IS NULL", [saved.id])).rows[0];
    if (linked && Number(linked.amount) !== Number(saved.total_cost)) throw new ApiError(403, 'This bill was paid from a bank account, so its cost can only be changed by someone who handles the bank book.');
  } else {
    const linked = (await client.query("SELECT bank_account_id, entry_date, matched_at FROM bank_transactions WHERE link_kind = 'maintenance' AND link_id = $1", [saved.id])).rows[0];
    if (!linked?.matched_at) {
      await removeBankEntry(client, 'maintenance', saved.id);
      await postBankEntry(client, { kind: 'maintenance', id: saved.id, accountId, date: linked?.entry_date || saved.closed_on || saved.opened_on, direction: 'debit', amount: saved.total_cost, narration: `Workshop: ${saved.description}`.slice(0, 200), reference: saved.bill_no, userId: user.id });
    }
  }
  await syncWorkshop(client, saved.vehicle_id);
  if (before && before.vehicle_id !== saved.vehicle_id) await syncWorkshop(client, before.vehicle_id);
  return saved;
}
maintenanceRoutes.use(allow('ops.view'));
maintenanceRoutes.get('/', handle(async () => (await query(
  `SELECT j.*, v.vehicle_no, b.bank_account_id FROM maintenance_jobs j JOIN vehicles v ON v.id = j.vehicle_id
   LEFT JOIN bank_transactions b ON b.link_kind = 'maintenance' AND b.link_id = j.id
   ORDER BY (j.closed_on IS NULL) DESC, j.opened_on DESC, j.created_at DESC LIMIT 1000`)).rows));
maintenanceRoutes.post('/', allow('fleet.write'), validate(body(jobShape)), handle((req) => withTransaction((c) => saveJob(c, req.body, req.user)), 201));
maintenanceRoutes.put('/:id', allow('fleet.write'), validate(idParam), validate(body(jobShape)), handle((req) => withTransaction((c) => saveJob(c, req.body, req.user, req.params.id))));
maintenanceRoutes.delete('/:id', allow('fleet.write'), validate(idParam), handle((req) => withTransaction(async (client) => {
  await assertMayUnlink(client, req.user, 'maintenance', req.params.id);
  const row = (await client.query('DELETE FROM maintenance_jobs WHERE id = $1 RETURNING vehicle_id', [req.params.id])).rows[0];
  if (!row) throw new ApiError(404, 'Job not found');
  await removeBankEntry(client, 'maintenance', req.params.id);
  await client.query("DELETE FROM attachments WHERE entity_type = 'maintenance' AND entity_id = $1", [req.params.id]);
  await syncWorkshop(client, row.vehicle_id);
  return { message: 'Job deleted' };
})));

export { insertRow, updateRow };
