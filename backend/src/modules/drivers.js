import { Router } from 'express';
import { z } from 'zod';
import { today } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { can, redact } from '../config/permissions.js';
import { validate } from '../middleware/validate.js';
import { assertMayUnlink, postBankEntry, removeBankEntry } from '../services/bankLinks.js';
import { recordDriverStatus } from '../services/driverStatus.js';
import { buildDriverExportWorkbook, buildDriverTemplateWorkbook, importDriversFromWorkbook, previewDriverWorkbook } from '../services/driverExcelService.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { sendWorkbook, uploadFile } from '../utils/upload.js';
import { insertRow, updateRow } from './fleet.js';

const router = Router();
const excel = uploadFile(['.xlsx']);
const driverShape = {
  name: f.text(120, 2), phone: f.optText(40), license_no: f.optText(80), license_expiry: f.optDate(), salary: f.optNumber(), per_trip_allowance: f.optNumber(),
  notes: f.optText(), is_active: f.bool(true)
};

const listSql = `
  WITH spells AS (
    SELECT driver_id, status, GREATEST(start_date, date_trunc('month', CURRENT_DATE)::date) AS s, LEAST(COALESCE(end_date, CURRENT_DATE), CURRENT_DATE) AS e FROM driver_status_history),
  days AS (SELECT driver_id, SUM(e - s + 1) FILTER (WHERE status = 'on_duty')::INT AS duty_days, SUM(e - s + 1) FILTER (WHERE status = 'vacation')::INT AS leave_days FROM spells WHERE e >= s GROUP BY driver_id),
  pay AS (SELECT p.driver_id, SUM(p.amount) AS total, SUM(p.amount + COALESCE(s.loan_cut + s.cash_cut, 0)) FILTER (WHERE COALESCE(s.month, date_trunc('month', payment_date)::date) = date_trunc('month', CURRENT_DATE)::date) AS month, MAX(payment_date) AS last
    FROM driver_salary_payments p LEFT JOIN salary_sheets s ON s.id = p.sheet_id GROUP BY p.driver_id)
  SELECT d.*, v.vehicle_no AS current_vehicle_no, COALESCE(p.total_trips, 0) AS total_trips, p.mileage, COALESCE(p.abnormal_diesel_trips, 0) AS abnormal_diesel_trips,
    COALESCE(p.total_profit, 0) AS total_profit, COALESCE(days.duty_days, 0) AS duty_days, COALESCE(days.leave_days, 0) AS leave_days,
    COALESCE(pay.total, 0) AS total_salary_paid, COALESCE(pay.month, 0) AS current_month_salary_paid, pay.last AS last_salary_payment_date,
    CASE WHEN EXISTS (SELECT 1 FROM salary_sheets x WHERE x.driver_id = d.id AND x.month = date_trunc('month', CURRENT_DATE)::date) THEN 0 ELSE GREATEST(d.salary - COALESCE(pay.month, 0), 0) END AS current_month_salary_pending, c.balance AS cash_balance, u.id AS login_id
  FROM drivers d LEFT JOIN vehicles v ON v.id = d.current_vehicle_id LEFT JOIN driver_performance p ON p.driver_id = d.id
  LEFT JOIN days ON days.driver_id = d.id LEFT JOIN pay ON pay.driver_id = d.id LEFT JOIN driver_cash c ON c.driver_id = d.id LEFT JOIN users u ON u.driver_id = d.id`;
const clean = (user, rows) => redact(user, rows).map((row) => { if (!can(user, 'cash.view')) delete row.cash_balance; return row; });

router.use(allow('ops.view'));
router.get('/', handle(async (req) => clean(req.user, (await query(`${listSql} ${req.query.all === 'true' ? '' : 'WHERE d.is_active'} ORDER BY d.name`)).rows)));
router.get('/template', allow('salary.view'), handle(async (_q, res) => sendWorkbook(res, await buildDriverTemplateWorkbook(), 'driver-import-template.xlsx')));
router.get('/export', allow('salary.view'), handle(async (_q, res) => sendWorkbook(res, await buildDriverExportWorkbook(), 'drivers.xlsx')));
router.post('/import/preview', allow('salary.view'), allow('drivers.write'), excel, handle((req) => previewDriverWorkbook(req.file.buffer)));
router.post('/import', allow('salary.view'), allow('drivers.write'), excel, handle((req) => importDriversFromWorkbook(req.file.buffer)));

// ---- cash held by drivers
router.get('/cash', allow('cash.view'), handle(async () => (await query('SELECT * FROM driver_cash WHERE advances_given <> 0 OR balance <> 0 ORDER BY ABS(balance) DESC, driver_name')).rows));
export async function cashStatement(driverId) {
  const [summary, entries] = await Promise.all([
    query('SELECT * FROM driver_cash WHERE driver_id = $1', [driverId]),
    query(`SELECT * FROM (
        SELECT a.id, a.entry_date AS date, a.kind, a.amount, t.lr_number, a.reference_no, a.notes, a.created_at FROM driver_advances a LEFT JOIN trips t ON t.id = a.trip_id WHERE a.driver_id = $1
        UNION ALL
        SELECT t.id, t.trip_date, 'spent', e.driver_allowance + e.other_expenses - COALESCE(c.other, 0) + CASE WHEN e.diesel_by_driver THEN e.diesel_cost - COALESCE(c.diesel, 0) ELSE 0 END + CASE WHEN e.toll_by_driver THEN e.toll - COALESCE(c.toll, 0) ELSE 0 END,
          t.lr_number, NULL, NULL, t.created_at FROM trips t JOIN expenses e ON e.trip_id = t.id LEFT JOIN trip_claims c ON c.trip_id = t.id
          WHERE t.driver_id = $1 AND t.status <> 'cancelled' AND t.hired_owner IS NULL AND EXISTS (SELECT 1 FROM driver_advances da WHERE da.trip_id = t.id AND da.driver_id = $1)
        UNION ALL
        SELECT c.id, c.spent_at::date, 'spent', c.amount, t.lr_number, NULL, CONCAT_WS(', ', INITCAP(c.kind), c.notes), c.created_at FROM expense_claims c JOIN trips t ON t.id = c.trip_id WHERE c.driver_id = $1 AND c.status = 'accepted'
        UNION ALL
        SELECT id, paid_on, 'challan', paid_amount, NULL, challan_no, offence, created_at FROM traffic_challans WHERE driver_id = $1 AND status = 'paid' AND recover_from_driver
      ) x WHERE amount > 0 ORDER BY date DESC, created_at DESC LIMIT 200`, [driverId])
  ]);
  if (!summary.rows[0]) throw new ApiError(404, 'Driver not found');
  return { ...summary.rows[0], entries: entries.rows };
}
router.post('/cash', allow('cash.write'), validate(body({
  driver_id: f.uuid(), trip_id: f.optUuid(), entry_date: f.date(), kind: z.enum(['advance', 'returned']).default('advance'), amount: f.amount(),
  bank_account_id: f.optUuid(), reference_no: f.optText(120), notes: f.optText()
})), handle((req) => withTransaction(async (client) => {
  if (req.body.bank_account_id && !can(req.user, 'bank.write')) throw new ApiError(403, 'Your login cannot post to a bank account');
  if (req.body.trip_id) {
    const trip = (await client.query('SELECT driver_id FROM trips WHERE id = $1', [req.body.trip_id])).rows[0];
    if (trip?.driver_id !== req.body.driver_id) throw new ApiError(400, 'That trip belongs to a different driver');
  }
  const row = await insertRow(client, 'driver_advances', { ...req.body, created_by: req.user.id });
  const driver = (await client.query('SELECT name FROM drivers WHERE id = $1', [row.driver_id])).rows[0];
  await postBankEntry(client, {
    kind: 'advance', id: row.id, accountId: row.bank_account_id, date: row.entry_date, direction: row.kind === 'advance' ? 'debit' : 'credit', amount: row.amount,
    narration: `${row.kind === 'advance' ? 'Advance to' : 'Cash back from'} ${driver.name}`, reference: row.reference_no, userId: req.user.id
  });
  return row;
}), 201));
router.delete('/cash/:id', allow('cash.write'), validate(idParam), handle((req) => withTransaction(async (client) => {
  await assertMayUnlink(client, req.user, 'advance', req.params.id);
  if ((await client.query('SELECT sheet_id FROM driver_advances WHERE id = $1', [req.params.id])).rows[0]?.sheet_id) throw new ApiError(409, 'This was cut from his salary. Reopen that month for the driver instead.');
  if (!(await client.query('DELETE FROM driver_advances WHERE id = $1 RETURNING id', [req.params.id])).rows[0]) throw new ApiError(404, 'Entry not found');
  await removeBankEntry(client, 'advance', req.params.id);
  return { message: 'Entry deleted' };
})));
router.get('/:id/cash', allow('cash.view'), validate(idParam), handle((req) => cashStatement(req.params.id)));

// ---- salary
router.get('/salary-payments', allow('salary.view'), handle(async () => (await query(
  'SELECT p.*, d.name AS driver_name, d.salary AS driver_salary, a.account_name FROM driver_salary_payments p JOIN drivers d ON d.id = p.driver_id LEFT JOIN bank_accounts a ON a.id = p.bank_account_id ORDER BY p.payment_date DESC, p.created_at DESC LIMIT 500')).rows));
router.post('/salary-payments', allow('salary.write'), validate(body({
  driver_id: f.uuid(), payment_date: f.date(), amount: f.amount(), bank_account_id: f.optUuid(), reference_no: f.optText(120), narration: f.optText(500), notes: f.optText()
})), handle((req) => withTransaction(async (client) => {
  const driver = (await client.query('SELECT name FROM drivers WHERE id = $1 FOR UPDATE', [req.body.driver_id])).rows[0];
  if (!driver) throw new ApiError(400, 'That driver was not found');
  if ((await client.query("SELECT 1 FROM salary_sheets WHERE driver_id = $1 AND month = date_trunc('month', $2::date)::date", [req.body.driver_id, req.body.payment_date])).rows[0]) throw new ApiError(409, 'That month is already paid and closed for him. Put the extra in the next month’s sheet, or record it as a loan.');
  const row = await insertRow(client, 'driver_salary_payments', { ...req.body, narration: req.body.narration || `Salary ${driver.name}`, created_by: req.user.id });
  await postBankEntry(client, { kind: 'salary', id: row.id, accountId: row.bank_account_id, date: row.payment_date, direction: 'debit', amount: row.amount, narration: row.narration, reference: row.reference_no, userId: req.user.id });
  return row;
}), 201));
router.delete('/salary-payments/:id', allow('salary.write'), validate(idParam), handle((req) => withTransaction(async (client) => {
  if ((await client.query('SELECT sheet_id FROM driver_salary_payments WHERE id = $1', [req.params.id])).rows[0]?.sheet_id) throw new ApiError(409, 'This was paid with the monthly sheet. Reopen that month for the driver instead.');
  const counted = await client.query("SELECT 1 FROM driver_salary_payments p JOIN salary_sheets s ON s.driver_id = p.driver_id AND s.month = date_trunc('month', p.payment_date)::date AND s.created_at >= p.created_at AND s.paid_before > 0 WHERE p.id = $1", [req.params.id]);
  if (counted.rows[0]) throw new ApiError(409, 'This was already taken off his salary when that month was paid. Reopen that month for the driver first.');
  if (!(await client.query('DELETE FROM driver_salary_payments WHERE id = $1 RETURNING id', [req.params.id])).rows[0]) throw new ApiError(404, 'Payment not found');
  await removeBankEntry(client, 'salary', req.params.id);
  return { message: 'Salary payment deleted' };
})));

router.get('/:id', validate(idParam), handle(async (req) => {
  const row = (await query(`${listSql} WHERE d.id = $1`, [req.params.id])).rows[0];
  if (!row) throw new ApiError(404, 'Driver not found');
  const [history, trips] = await Promise.all([
    query('SELECT * FROM driver_status_history WHERE driver_id = $1 ORDER BY start_date DESC, created_at DESC LIMIT 40', [row.id]),
    query('SELECT id, trip_date, lr_number, status, vehicle_no, mine_name, factory_name, weight_tons, mileage, abnormal_diesel FROM trip_financials WHERE driver_id = $1 ORDER BY trip_date DESC, created_at DESC LIMIT 20', [row.id])
  ]);
  return { ...clean(req.user, [row])[0], history: history.rows, trips: trips.rows };
}));
/** Someone who cannot see salaries must not blank them by saving the form. */
const keepSalary = (user, input) => { const copy = { ...input, salary: input.salary ?? 0, per_trip_allowance: input.per_trip_allowance ?? 0 }; if (!can(user, 'salary.view')) delete copy.salary; return copy; };
router.post('/', allow('drivers.write'), validate(body(driverShape)), handle((req) => withTransaction(async (client) => {
  const row = await insertRow(client, 'drivers', keepSalary(req.user, req.body));
  await recordDriverStatus(client, { driverId: row.id, status: 'available' });
  return redact(req.user, row);
}), 201));
router.put('/:id', allow('drivers.write'), validate(idParam), validate(body(driverShape)), handle(async (req) => redact(req.user, await updateRow({ query }, 'drivers', req.params.id, { ...keepSalary(req.user, req.body), updated_at: new Date() }, 'Driver'))));
router.patch('/:id/status', allow('drivers.write'), validate(idParam), validate(body({
  status: z.enum(['available', 'vacation', 'inactive']), vacation_from: f.optDate(), vacation_to: f.optDate(), notes: f.optText(300)
})), handle((req) => withTransaction(async (client) => {
  const { status, vacation_from: from, vacation_to: to, notes } = req.body;
  const busy = (await client.query("SELECT lr_number FROM trips WHERE driver_id = $1 AND status IN ('loading', 'in_transit') LIMIT 1", [req.params.id])).rows[0];
  if (busy) throw new ApiError(409, `This driver is on trip ${busy.lr_number || ''}. Mark it delivered first.`);
  if (status === 'vacation' && (!from || !to || to < from)) throw new ApiError(400, 'Enter the first and last day of leave');
  // Leave that starts later is only noted now, and leave already over only goes into his history. Neither changes what he is doing today.
  if (status === 'vacation' && (from > today() || to < today())) {
    const now = (await client.query('SELECT status FROM drivers WHERE id = $1', [req.params.id])).rows[0]?.status;
    if (now === 'vacation' && from > today()) throw new ApiError(409, 'He is on leave now. Mark him back at work first, then book the next leave.');
    const row = await updateRow(client, 'drivers', req.params.id, { updated_at: new Date(), ...(from > today() && { vacation_from: from, vacation_to: to }) }, 'Driver');
    if (to < today()) await recordDriverStatus(client, { driverId: row.id, status, startDate: from, endDate: to, notes });
    return redact(req.user, row);
  }
  const row = await updateRow(client, 'drivers', req.params.id, {
    status, vacation_from: status === 'vacation' ? from : null, vacation_to: status === 'vacation' ? to : null, updated_at: new Date(), ...(status === 'inactive' ? { current_vehicle_id: null } : {})
  }, 'Driver');
  await recordDriverStatus(client, { driverId: row.id, status, startDate: status === 'vacation' ? from : today(), endDate: status === 'vacation' ? to : null, notes });
  return redact(req.user, row);
})));
router.delete('/:id', allow('drivers.write'), validate(idParam), handle((req) => withTransaction(async (client) => {
  const used = (await client.query(
    `SELECT EXISTS (SELECT 1 FROM trips WHERE driver_id = $1) OR EXISTS (SELECT 1 FROM driver_salary_payments WHERE driver_id = $1)
      OR EXISTS (SELECT 1 FROM driver_advances WHERE driver_id = $1) OR EXISTS (SELECT 1 FROM traffic_challans WHERE driver_id = $1)
      OR EXISTS (SELECT 1 FROM driver_loans WHERE driver_id = $1) OR EXISTS (SELECT 1 FROM salary_sheets WHERE driver_id = $1) OR EXISTS (SELECT 1 FROM accidents WHERE driver_id = $1) OR EXISTS (SELECT 1 FROM truck_checks WHERE driver_id = $1) OR EXISTS (SELECT 1 FROM expense_claims WHERE driver_id = $1) AS used`, [req.params.id])).rows[0].used;
  if (used) {
    await updateRow(client, 'drivers', req.params.id, { is_active: false, status: 'inactive', current_vehicle_id: null, updated_at: new Date() }, 'Driver');
    await client.query('UPDATE users SET is_active = FALSE, token_version = token_version + 1 WHERE driver_id = $1', [req.params.id]);
    await recordDriverStatus(client, { driverId: req.params.id, status: 'inactive' });
    return { mode: 'archived', message: 'Driver has history, so he was archived instead of deleted' };
  }
  if (!(await client.query('DELETE FROM drivers WHERE id = $1 RETURNING id', [req.params.id])).rows[0]) throw new ApiError(404, 'Driver not found');
  await client.query("DELETE FROM attachments WHERE entity_type = 'driver' AND entity_id = $1", [req.params.id]);
  return { mode: 'deleted', message: 'Driver deleted' };
})));

/** Called on start and once a day: leave that begins today starts, and drivers whose leave has ended become available again. */
export async function endFinishedLeave() {
  await withTransaction(async (client) => {
    const back = await client.query("UPDATE drivers SET status = 'available', vacation_from = NULL, vacation_to = NULL, updated_at = NOW() WHERE status = 'vacation' AND vacation_to < CURRENT_DATE RETURNING id");
    for (const { id } of back.rows) await recordDriverStatus(client, { driverId: id, status: 'available', notes: 'Back from leave' });
    await client.query("UPDATE drivers SET vacation_from = NULL, vacation_to = NULL WHERE vacation_to < CURRENT_DATE AND status <> 'vacation'");
    const away = await client.query(`UPDATE drivers SET status = 'vacation', updated_at = NOW() WHERE status = 'available' AND CURRENT_DATE BETWEEN vacation_from AND vacation_to RETURNING id, vacation_to,
      LEAST(CURRENT_DATE, GREATEST(vacation_from, (SELECT MAX(COALESCE(end_date, CURRENT_DATE - 1)) + 1 FROM driver_status_history h WHERE h.driver_id = drivers.id AND h.status = 'on_duty'))) AS begins`); // a trip can run into the leave
    for (const d of away.rows) await recordDriverStatus(client, { driverId: d.id, status: 'vacation', startDate: d.begins, endDate: d.vacation_to });
  });
}
export default router;
