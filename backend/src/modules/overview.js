import { Router } from 'express';
import { z } from 'zod';
import { today } from '../config/env.js';
import { query } from '../config/db.js';
import { can, redact } from '../config/permissions.js';
import { validate } from '../middleware/validate.js';
import { loadAlerts } from '../services/alertService.js';
import { applyExportPreset, loadDataset, toCsv } from '../services/exportService.js';
import { backupStatus, outsideKey, outsideTest, runBackup } from '../services/backupService.js';
import { ApiError } from '../utils/apiError.js';
import { body, f } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { updateRow } from './fleet.js';
import { loadStatistics } from './statistics.js';
import { financialYear } from '../services/billingService.js';
import { loadLeaks } from '../services/leaks.js';

// ---------------------------------------------------------------- today
export const boardRoutes = Router();
boardRoutes.use(allow('ops.view'));
boardRoutes.get('/', handle(async (req) => {
  const money = can(req.user, 'money.view');
  const [trucks, planned, papers, alerts, day, cash] = await Promise.all([
    query(`SELECT v.id, v.vehicle_no, v.ownership, v.status, v.current_trip_id, v.current_lr, v.current_trip_status, v.current_driver, v.current_from, v.current_to, v.current_trip_date, v.idle_days,
        v.dispatch_compliance_status, v.dispatch_compliance_reason, EXISTS (SELECT 1 FROM trip_halt_logs h WHERE h.trip_id = v.current_trip_id AND h.ended_at IS NULL) AS halted
      FROM vehicle_overview v WHERE v.is_active ORDER BY v.vehicle_no`),
    query("SELECT id, trip_date, lr_number, vehicle_no, driver_name, mine_name, factory_name FROM trip_financials WHERE status = 'planned' ORDER BY trip_date LIMIT 50"),
    query("SELECT id, trip_date, lr_number, vehicle_no, driver_name, factory_name, weight_tons, received_tons, pod_received, (delivered_at)::date AS delivered_on FROM trip_financials WHERE status = 'delivered' AND NOT pod_received ORDER BY delivered_at DESC NULLS LAST LIMIT 60"),
    loadAlerts(req.user),
    query("SELECT COUNT(*) FILTER (WHERE trip_date = CURRENT_DATE)::INT AS trips_today, COALESCE(SUM(weight_tons) FILTER (WHERE trip_date = CURRENT_DATE), 0) AS tons_today, COUNT(*) FILTER (WHERE delivered_at::date = CURRENT_DATE)::INT AS delivered_today FROM trips WHERE status <> 'cancelled'"),
    money ? query(`SELECT
        (SELECT COALESCE(SUM(profit), 0) FROM trip_financials WHERE status IN ('in_transit', 'delivered', 'closed') AND date_trunc('month', trip_date) = date_trunc('month', CURRENT_DATE)) AS month_profit,
        (SELECT COALESCE(SUM(profit), 0) FROM trip_financials WHERE status IN ('in_transit', 'delivered', 'closed') AND trip_date >= date_trunc('month', CURRENT_DATE) - INTERVAL '1 month' AND trip_date <= CURRENT_DATE - INTERVAL '1 month') AS last_month_same_days,
        (SELECT COALESCE(SUM(pending_balance), 0) FROM party_ledger WHERE pending_balance > 0) AS receivable,
        (SELECT COALESCE(SUM(overdue_amount), 0) FROM party_ledger) AS overdue,
        (SELECT COALESCE(SUM(uninvoiced_freight), 0) FROM party_ledger) AS unbilled,
        (SELECT COALESCE(SUM(balance), 0) FROM hire_ledger WHERE balance > 0) AS hire_payable,
        (SELECT COALESCE(SUM(balance), 0) FROM supplier_ledger WHERE balance > 0) AS shop_payable,
        (SELECT COALESCE(SUM(current_balance), 0) FROM bank_account_balances WHERE is_active) AS bank_balance`) : { rows: [null] }
  ]);
  return { date: today(), trucks: trucks.rows, planned: planned.rows, papersPending: papers.rows, alerts, today: day.rows[0], money: cash.rows[0] };
}));
boardRoutes.get('/alerts', handle((req) => loadAlerts(req.user)));

/** One box that finds trucks, drivers, trips, orders, parties, invoices and challans. */
boardRoutes.get('/find', handle(async (req) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  if (q.length < 2) return [];
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const tight = `%${q.replace(/[^a-z0-9]/gi, '') || '~'}%`;
  const part = (kind, sql, args = [like]) => query(sql, args).then((r) => r.rows.map((row) => ({ kind, ...row })));
  const found = await Promise.all([
    part('truck', "SELECT id, vehicle_no AS title, COALESCE(owner_name, '') AS detail, status::text AS status FROM vehicles WHERE is_active AND (vehicle_no ILIKE $2 OR owner_name ILIKE $1) ORDER BY vehicle_no LIMIT 6", [like, tight]),
    part('driver', "SELECT id, name AS title, COALESCE(phone, '') AS detail, status::text AS status FROM drivers WHERE is_active AND (name ILIKE $1 OR phone ILIKE $1 OR license_no ILIKE $1) ORDER BY name LIMIT 5"),
    part('trip', "SELECT id, lr_number AS title, CONCAT_WS(', ', vehicle_no, driver_name, factory_name) AS detail, status::text AS status, trip_date AS date FROM trip_financials WHERE lr_number ILIKE $1 OR vehicle_no ILIKE $2 OR driver_name ILIKE $1 ORDER BY trip_date DESC, created_at DESC LIMIT 6", [like, tight]),
    part('order', "SELECT id, do_number AS title, CONCAT_WS(' to ', mine_name, factory_name) AS detail, tracking_status AS status FROM delivery_order_progress WHERE do_number ILIKE $1 OR factory_name ILIKE $1 ORDER BY issue_date DESC LIMIT 4"),
    part('challan', "SELECT c.id, c.challan_no AS title, v.vehicle_no AS detail, c.status FROM traffic_challans c JOIN vehicles v ON v.id = c.vehicle_id WHERE c.challan_no ILIKE $1 ORDER BY c.offence_date DESC LIMIT 4"),
    can(req.user, 'cash.view') ? part('shop', "SELECT id, name AS title, COALESCE(phone, '') AS detail FROM suppliers WHERE is_active AND name ILIKE $1 ORDER BY name LIMIT 4") : [],
    can(req.user, 'money.view') ? part('party', "SELECT id, name AS title, COALESCE(gstin, phone, '') AS detail FROM factories WHERE is_active AND (name ILIKE $1 OR gstin ILIKE $1) ORDER BY name LIMIT 5") : [],
    can(req.user, 'money.view') ? part('invoice', "SELECT id, invoice_no AS title, factory_name AS detail, payment_status AS status, invoice_date AS date FROM invoice_status WHERE invoice_no ILIKE $1 OR factory_name ILIKE $1 ORDER BY invoice_date DESC, seq DESC LIMIT 5") : []
  ]);
  return found.flat();
}));

// ---------------------------------------------------------------- reports
export const reportRoutes = Router();
const range = z.object({ body: z.any().optional(), params: z.any().optional(), query: z.object({ from: f.optDate(), to: f.optDate() }).passthrough() });
reportRoutes.use(allow('reports.view'));
reportRoutes.get('/summary', validate(range), handle(async (req) => {
  const to = req.query.to || today();
  const from = req.query.from || `${to.slice(0, 7)}-01`;
  const args = [from, to];
  const live = "status IN ('in_transit', 'delivered', 'closed') AND trip_date BETWEEN $1 AND $2";
  const [totals, daily, trucks, drivers, routes, parties, costs] = await Promise.all([
    query(`SELECT COUNT(*)::INT AS trips, COALESCE(SUM(weight_tons), 0) AS tons, COALESCE(SUM(freight), 0) AS freight, COALESCE(SUM(total_expense), 0) AS expenses, COALESCE(SUM(profit), 0) AS profit,
      COALESCE(SUM(shortage_tons), 0) AS shortage_tons, ROUND(SUM(distance_km) FILTER (WHERE diesel_litres > 0) / NULLIF(SUM(diesel_litres) FILTER (WHERE distance_km IS NOT NULL), 0), 2) AS kmpl,
      ROUND(SUM(total_expense) / NULLIF(SUM(weight_tons), 0), 2) AS cost_per_ton FROM trip_financials WHERE ${live}`, args),
    query(`WITH span AS (SELECT CASE WHEN $2::date - $1::date > 92 THEN 'month' ELSE 'day' END AS unit)
      SELECT to_char(g, 'YYYY-MM-DD') AS day, span.unit, COALESCE(SUM(t.freight), 0) AS freight, COALESCE(SUM(t.total_expense), 0) AS expenses, COALESCE(SUM(t.profit), 0) AS profit, COUNT(t.id)::INT AS trips
      FROM span, generate_series(date_trunc((SELECT unit FROM span), $1::date::timestamp), $2::date::timestamp, ('1 ' || (SELECT unit FROM span))::interval) g
      LEFT JOIN trip_financials t ON date_trunc((SELECT unit FROM span), t.trip_date::timestamp) = g AND t.status IN ('in_transit', 'delivered', 'closed') AND t.trip_date BETWEEN $1 AND $2 GROUP BY g, span.unit ORDER BY g`, args),
    query(`SELECT v.id AS vehicle_id, v.vehicle_no, v.ownership, COALESCE(t.trips, 0) AS trips, COALESCE(t.km, 0) AS distance_km, COALESCE(t.freight, 0) AS freight, COALESCE(t.expenses, 0) AS expenses,
        COALESCE(o.workshop, 0) AS workshop, COALESCE(o.challans, 0) AS challans, COALESCE(o.tolls, 0) + COALESCE(o.shops, 0) AS other, COALESCE(t.profit, 0) - COALESCE(o.cost, 0) AS net_profit, t.kmpl
      FROM vehicles v
      LEFT JOIN (SELECT vehicle_id, COUNT(*)::INT AS trips, SUM(distance_km) AS km, SUM(freight) AS freight, SUM(total_expense) AS expenses, SUM(profit) AS profit,
        ROUND(SUM(distance_km) FILTER (WHERE diesel_litres > 0) / NULLIF(SUM(diesel_litres) FILTER (WHERE distance_km IS NOT NULL), 0), 2) AS kmpl FROM trip_financials WHERE ${live} GROUP BY vehicle_id) t ON t.vehicle_id = v.id
      LEFT JOIN (SELECT vehicle_id, SUM(amount) AS cost, SUM(amount) FILTER (WHERE kind = 'workshop') AS workshop, SUM(amount) FILTER (WHERE kind = 'challans') AS challans,
        SUM(amount) FILTER (WHERE kind = 'tolls') AS tolls, SUM(amount) FILTER (WHERE kind IN ('shops', 'driver_expenses')) AS shops FROM other_costs WHERE cost_date BETWEEN $1 AND $2 GROUP BY vehicle_id) o ON o.vehicle_id = v.id
      WHERE t.vehicle_id IS NOT NULL OR o.vehicle_id IS NOT NULL ORDER BY net_profit DESC`, args),
    query(`SELECT driver_id, MAX(driver_name) AS driver_name, COUNT(*)::INT AS trips, COALESCE(SUM(distance_km), 0) AS distance_km, COALESCE(SUM(profit), 0) AS profit, COALESCE(SUM(shortage_tons), 0) AS shortage_tons,
      ROUND(SUM(distance_km) FILTER (WHERE diesel_litres > 0) / NULLIF(SUM(diesel_litres) FILTER (WHERE distance_km IS NOT NULL), 0), 2) AS kmpl, COUNT(*) FILTER (WHERE abnormal_diesel)::INT AS diesel_flags
      FROM trip_financials WHERE ${live} GROUP BY COALESCE(driver_id::text, driver_name), driver_id ORDER BY trips DESC`, args),
    query(`SELECT COALESCE(mine_name, 'No mine') AS mine_name, COALESCE(factory_name, 'No party') AS factory_name, COUNT(*)::INT AS trips, COALESCE(SUM(weight_tons), 0) AS tons, COALESCE(SUM(freight), 0) AS freight, COALESCE(SUM(profit), 0) AS profit,
      ROUND(SUM(total_expense) / NULLIF(SUM(weight_tons), 0), 2) AS cost_per_ton, ROUND(SUM(freight) / NULLIF(SUM(distance_km), 0), 2) AS freight_per_km FROM trip_financials WHERE ${live} GROUP BY mine_name, factory_name ORDER BY profit DESC`, args),
    query(`SELECT p.name AS factory_name, COUNT(DISTINCT b.trip_id)::INT AS trips, SUM(b.tons) AS tons, SUM(b.amount) AS freight, l.pending_balance FROM billable_legs b JOIN factories p ON p.id = b.factory_id JOIN party_ledger l ON l.factory_id = p.id
      WHERE b.trip_date BETWEEN $1 AND $2 GROUP BY p.id, p.name, l.pending_balance ORDER BY freight DESC`, args),
    query(`SELECT COALESCE(SUM(diesel_cost), 0) AS diesel, COALESCE(SUM(toll), 0) AS toll, COALESCE(SUM(driver_allowance), 0) AS allowance, COALESCE(SUM(hire_charges), 0) AS hire, COALESCE(SUM(other_expenses), 0) AS other,
      ${['workshop', 'challans', 'tolls', 'shops'].map((kind) => `(SELECT COALESCE(SUM(amount), 0) FROM other_costs WHERE kind IN ('${kind}'${kind === 'shops' ? ", 'driver_expenses'" : ''}) AND cost_date BETWEEN $1 AND $2) AS ${kind === 'tolls' ? 'loose_tolls' : kind}`).join(', ')},
      ${can(req.user, 'salary.view') ? '(SELECT COALESCE(SUM(amount), 0) FROM driver_salary_payments WHERE payment_date BETWEEN $1 AND $2) + (SELECT COALESCE(SUM(loan_cut + cash_cut), 0) FROM salary_sheets WHERE paid_on BETWEEN $1 AND $2)' : 'NULL'} AS salaries FROM trip_financials WHERE ${live}`, args)
  ]);
  return { from, to, totals: totals.rows[0], daily: daily.rows, trucks: trucks.rows, drivers: drivers.rows, routes: routes.rows, parties: parties.rows, costs: costs.rows[0] };
}));

reportRoutes.get('/statistics', validate(range), handle((req) => {
  if (req.query.from && req.query.to && req.query.from > req.query.to) throw new ApiError(400, 'The first date is after the last date');
  return loadStatistics(req.query.from, req.query.to);
}));

reportRoutes.get('/leaks', validate(range), handle((req) => {
  const to = req.query.to || today();
  const from = req.query.from || `${to.slice(0, 7)}-01`;
  if (from > to) throw new ApiError(400, 'The first date is after the last date');
  return loadLeaks(from, to);
}));

export const exportRoutes = Router();
const exportPermission = {
  'trip-profit': 'money.view', 'truck-profit': 'money.view', 'driver-performance': 'money.view', 'diesel-usage': 'reports.view', 'delivery-orders': 'money.view', payments: 'money.view',
  'salary-payments': 'salary.view', 'bank-accounts': 'bank.view', 'bank-transactions': 'bank.view', 'bank-loans': 'bank.view', 'loan-installments': 'bank.view',
  'compliance-reminders': 'ops.view', vehicles: 'ops.view', challans: 'ops.view', workshop: 'ops.view', invoices: 'money.view', 'invoice-lines': 'money.view', 'party-ledger': 'money.view', 'hire-ledger': 'money.view', 'driver-cash': 'cash.view', 'supplier-ledger': 'cash.view', 'supplier-entries': 'cash.view', tolls: 'cash.view', 'credit-notes': 'money.view'
};
exportRoutes.get('/:kind', validate(range), handle(async (req, res) => {
  const needed = exportPermission[req.params.kind];
  if (!needed) throw new ApiError(404, 'There is no such export');
  if (!can(req.user, needed)) throw new ApiError(403, 'Your login is not allowed to export this');
  const rows = applyExportPreset(req.params.kind, redact(req.user, await loadDataset(req.params.kind, req.query)), req.query.preset);
  if (req.query.format === 'json') return rows;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.kind}.csv"`);
  res.send(`\ufeff${toCsv(rows)}`);
  return undefined;
}));

// ---------------------------------------------------------------- settings, history, backups
export const settingsRoutes = Router();
settingsRoutes.get('/', allow('ops.view'), handle(async (req) => {
  const row = (await query('SELECT * FROM company_settings')).rows[0];
  if (row.invoice_start_fy !== financialYear(today())) row.invoice_start = null; // a start number is for one year only
  return can(req.user, 'money.view') ? row : { company_name: row.company_name, min_kmpl: row.min_kmpl };
}));
settingsRoutes.put('/', allow('settings.write'), validate(body({
  company_name: f.text(160, 2), address: f.optText(500), phone: f.optText(40), email: f.optText(180), gstin: f.gstin(),
  pan: z.preprocess((v) => (typeof v === 'string' ? v.trim().toUpperCase() || undefined : v ?? undefined), z.string().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'PAN should look like AAAAA0000A').optional()),
  state_code: f.stateCode(), invoice_prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,5}$/, 'Up to 5 letters or numbers'), invoice_footer: f.optText(1000), gst_mode: z.enum(['rcm', 'forward', 'none']), gst_rate: z.coerce.number().min(0).max(40),
  sac_code: z.string().trim().regex(/^\d{4,8}$/, '4 to 8 digits'), credit_days: z.coerce.number().int().min(0).max(365), min_kmpl: z.coerce.number().min(0.5).max(20), idle_days: z.coerce.number().int().min(1).max(60), slow_trip_days: z.coerce.number().int().min(1).max(60),
  goods_name: f.optText(120), lr_terms: f.optText(2000), invoice_start: f.optNumber(1, 9999), insurance_phone: f.optText(40), require_two_step: z.boolean().optional()
})), handle(async (req) => {
  const { invoice_start: start, goods_name: goods, ...row } = req.body;
  const fy = financialYear(today());
  const now = (await query('SELECT invoice_start, invoice_start_fy, (SELECT COALESCE(MAX(seq), 0) FROM invoices WHERE fy = $1) AS used FROM company_settings', [fy])).rows[0];
  const kept = now.invoice_start_fy === fy ? now.invoice_start : null;
  if (start && start !== kept && start <= now.used) throw new ApiError(400, `Invoice ${now.used} of this year already exists, so the next number cannot start at ${start}`);
  return updateRow({ query }, 'company_settings', 1, { ...row, goods_name: goods || 'Coal', invoice_start: start ?? null, invoice_start_fy: start ? fy : null, updated_at: new Date() }, 'Settings');
}));
settingsRoutes.get('/audit', allow('audit.view'), handle(async (req) => (await query(
  `SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE ($1::text IS NULL OR a.table_name = $1) AND ($2::bigint IS NULL OR a.id < $2) ORDER BY a.id DESC LIMIT 100`,
  [req.query.table || null, /^\d{1,18}$/.test(req.query.before || '') ? req.query.before : null])).rows.map((row) => {
  if (can(req.user, 'salary.view')) return row;
  const { salary, ...changes } = row.changes;
  return { ...row, changes };
})));
settingsRoutes.get('/backups', allow('settings.write'), handle(() => backupStatus()));
settingsRoutes.post('/backups', allow('settings.write'), handle(() => runBackup(), 201));
settingsRoutes.post('/backups/key', allow('settings.write'), handle(async () => ({ key: await outsideKey() })));
settingsRoutes.post('/backups/test', allow('settings.write'), handle(async () => { await outsideTest(); return backupStatus(); }));
