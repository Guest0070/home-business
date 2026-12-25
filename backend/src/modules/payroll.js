import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { today } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { can } from '../config/permissions.js';
import { validate } from '../middleware/validate.js';
import { postBankEntry, removeBankEntry } from '../services/bankLinks.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { toPaisa } from '../utils/money.js';
import { insertRow } from './fleet.js';

// One line for each driver and month: what he earned, what is cut and what he is paid. A paid line does not change.
const router = Router();
router.use(allow('salary.view'));
const monthOf = (text) => { if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(text || '')) throw new ApiError(400, 'Choose a month'); return `${text}-01`; };

/** The figures the office starts from. Everything here comes from what is already recorded. */
async function draft(client, month, driverIds = null) {
  return (await client.query(`
    WITH m AS (SELECT $1::date AS a, ($1::date + INTERVAL '1 month - 1 day')::date AS b)
    SELECT d.id AS driver_id, d.name, d.phone, COALESCE(d.salary, 0) AS salary, d.is_active, EXTRACT(DAY FROM m.b)::INT AS month_days,
      COALESCE((SELECT COUNT(DISTINCT g)::INT FROM driver_status_history h, generate_series(GREATEST(h.start_date, m.a)::timestamp, LEAST(COALESCE(h.end_date, CURRENT_DATE), m.b)::timestamp, '1 day') g WHERE h.driver_id = d.id AND h.status = 'vacation'), 0) AS leave_days,
      COALESCE((SELECT COUNT(*)::INT FROM trips t WHERE t.driver_id = d.id AND t.status IN ('in_transit', 'delivered', 'closed') AND t.trip_date BETWEEN m.a AND m.b), 0) AS trips,
      COALESCE((SELECT SUM(e.driver_allowance) FROM trips t JOIN expenses e ON e.trip_id = t.id WHERE t.driver_id = d.id AND t.status IN ('in_transit', 'delivered', 'closed') AND t.trip_date BETWEEN m.a AND m.b), 0) AS bhatta,
      COALESCE((SELECT SUM(p.amount) FROM driver_salary_payments p WHERE p.driver_id = d.id AND p.sheet_id IS NULL AND p.payment_date BETWEEN m.a AND m.b), 0) AS paid_before,
      COALESCE(c.balance, 0) AS cash_held, COALESCE(c.challan_recovery, 0) AS challans, l.balance AS loan_balance, LEAST(GREATEST(l.balance, 0), l.monthly_cut) AS loan_due
    FROM m, drivers d LEFT JOIN driver_cash c ON c.driver_id = d.id JOIN driver_loan_balances l ON l.driver_id = d.id
    WHERE ($2::uuid[] IS NULL AND ((d.is_active AND d.salary > 0) OR EXISTS (SELECT 1 FROM trips t WHERE t.driver_id = d.id AND d.salary > 0 AND t.trip_date BETWEEN m.a AND m.b))) OR d.id = ANY($2::uuid[]) ORDER BY d.name`, [month, driverIds])).rows
    .map((r) => { const leaveCut = Math.round(Number(r.salary) / r.month_days * r.leave_days); return { ...r, leave_cut: leaveCut, loan_cut: Math.max(Math.min(Number(r.loan_due), Number(r.salary) - leaveCut - Number(r.paid_before)), 0) }; });
}
const sheets = `SELECT s.*, d.name, d.phone, a.account_name, s.month = (SELECT MAX(month) FROM salary_sheets x WHERE x.driver_id = s.driver_id) AS latest
  FROM salary_sheets s JOIN drivers d ON d.id = s.driver_id LEFT JOIN bank_accounts a ON a.id = s.bank_account_id`;

router.get('/loans', handle(async () => ({
  loans: (await query('SELECT l.*, d.name, a.account_name FROM driver_loans l JOIN drivers d ON d.id = l.driver_id LEFT JOIN bank_accounts a ON a.id = l.bank_account_id ORDER BY l.given_on DESC, l.created_at DESC')).rows,
  balances: (await query('SELECT b.*, d.name FROM driver_loan_balances b JOIN drivers d ON d.id = b.driver_id WHERE b.given > 0 ORDER BY b.balance DESC, d.name')).rows
})));
router.post('/loans', allow('salary.write'), validate(body({ driver_id: f.uuid(), given_on: f.date(), amount: f.amount(), monthly_cut: f.amount(), bank_account_id: f.optUuid(), notes: f.optText() })), handle((req) => withTransaction(async (client) => {
  if (req.body.bank_account_id && !can(req.user, 'bank.write')) throw new ApiError(403, 'Your login cannot post to a bank account');
  if (req.body.given_on > today()) throw new ApiError(400, 'The date is in the future');
  if (req.body.monthly_cut > req.body.amount) throw new ApiError(400, 'The monthly cut is more than the loan');
  const row = await insertRow(client, 'driver_loans', { ...req.body, created_by: req.user.id });
  const name = (await client.query('SELECT name FROM drivers WHERE id = $1', [row.driver_id])).rows[0].name;
  await postBankEntry(client, { kind: 'driver_loan', id: row.id, accountId: row.bank_account_id, date: row.given_on, direction: 'debit', amount: row.amount, narration: `Loan to ${name}`, userId: req.user.id });
  return row;
}), 201));
router.delete('/loans/:id', allow('salary.write'), validate(idParam), handle((req) => withTransaction(async (client) => {
  // wait for a salary that is being paid right now, because it may cut this loan
  await client.query('SELECT id FROM drivers WHERE id = (SELECT driver_id FROM driver_loans WHERE id = $1) FOR UPDATE', [req.params.id]);
  const row = (await client.query('DELETE FROM driver_loans WHERE id = $1 RETURNING driver_id', [req.params.id])).rows[0];
  if (!row) throw new ApiError(404, 'Loan not found');
  if (Number((await client.query('SELECT balance FROM driver_loan_balances WHERE driver_id = $1', [row.driver_id])).rows[0].balance) < 0) throw new ApiError(409, 'Part of this loan has already been cut from his salary, so it stays');
  await removeBankEntry(client, 'driver_loan', req.params.id);
  return { message: 'Loan deleted' };
})));

router.get('/slip/:id', validate(idParam), handle(async (req) => { const row = (await query(`${sheets} WHERE s.id = $1`, [req.params.id])).rows[0]; if (!row) throw new ApiError(404, 'Salary slip not found'); return row; }));
router.delete('/slip/:id', allow('salary.write'), validate(idParam), handle((req) => withTransaction(async (client) => {
  const row = (await client.query('SELECT * FROM salary_sheets WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
  if (!row) throw new ApiError(404, 'Salary slip not found');
  if (req.user.role !== 'admin') throw new ApiError(403, 'Only the owner can reopen a paid month');
  if ((await client.query('SELECT 1 FROM salary_sheets WHERE driver_id = $1 AND month > $2', [row.driver_id, row.month])).rows[0]) throw new ApiError(409, 'A later month is already paid. Put the correction in the next month instead.');
  for (const p of (await client.query('SELECT id FROM driver_salary_payments WHERE sheet_id = $1', [row.id])).rows) await removeBankEntry(client, 'salary', p.id);
  await client.query('DELETE FROM salary_sheets WHERE id = $1', [row.id]);
  return { message: 'The month is open again for this driver' };
})));

router.get('/:month', handle(async (req) => {
  const month = monthOf(req.params.month);
  const [open, paid] = await Promise.all([draft({ query }, month), query(`${sheets} WHERE s.month = $1 ORDER BY d.name`, [month])]);
  const done = new Set(paid.rows.map((r) => r.driver_id));
  return { month, open: open.filter((r) => !done.has(r.driver_id)), paid: paid.rows };
}));
router.post('/:month', allow('salary.write'), validate(z.object({ query: z.any(), params: z.any(), body: z.object({
  paid_on: f.date(), bank_account_id: f.optUuid(),
  rows: z.array(z.object({ driver_id: z.guid(), leave_cut: f.number0(), extra: f.number0(), extra_note: f.optText(200), loan_cut: f.number0(), cash_cut: f.number0(), paid_before: f.optNumber(), paid_seen: f.optNumber(), expect: f.number0() })).min(1, 'Tick at least one driver').max(300)
}) })), handle((req) => withTransaction(async (client) => {
  const month = monthOf(req.params.month);
  const input = req.body;
  if (month > today()) throw new ApiError(400, 'That month has not started');
  if (input.paid_on > today()) throw new ApiError(400, 'The payment date is in the future');
  if (input.bank_account_id && !can(req.user, 'bank.write')) throw new ApiError(403, 'Your login cannot post to a bank account');
  const ids = input.rows.map((r) => r.driver_id);
  await client.query('SELECT id FROM drivers WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids]);
  const paid = (await client.query('SELECT d.name FROM salary_sheets s JOIN drivers d ON d.id = s.driver_id WHERE s.month = $1 AND s.driver_id = ANY($2::uuid[]) LIMIT 1', [month, ids])).rows[0];
  if (paid) throw new ApiError(409, `${paid.name} is already paid for that month. Open the sheet again.`);
  const base = new Map((await draft(client, month, ids)).map((r) => [r.driver_id, r]));
  const label = new Date(`${month}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const group = randomUUID();
  let total = 0;
  for (const r of input.rows) {
    const b = base.get(r.driver_id);
    if (!b) throw new ApiError(400, 'That driver was not found');
    if (r.loan_cut > Number(b.loan_balance)) throw new ApiError(400, `${b.name} owes only ₹${Number(b.loan_balance)} on his loan`);
    if (r.cash_cut > Math.max(Number(b.cash_held), 0)) throw new ApiError(400, `${b.name} is holding only ₹${Math.max(Number(b.cash_held), 0)} of your cash`);
    if (r.extra && !r.extra_note) throw new ApiError(400, `Say what the extra amount for ${b.name} is for`);
    // `paid_seen` is what the screen showed: a payment typed in since then must be looked at, not skipped
    if (r.paid_seen !== undefined && toPaisa(r.paid_seen) !== Number(b.paid_before)) throw new ApiError(409, `The figures for ${b.name} changed while you had the sheet open. Look at them again.`);
    // A payment made this month for an earlier month is left out by lowering this. It still belongs to this month only, so no other month picks it up.
    const paidBefore = toPaisa(r.paid_before ?? b.paid_before);
    if (paidBefore > Number(b.paid_before)) throw new ApiError(400, `Only ₹${Number(b.paid_before).toLocaleString('en-IN')} was paid to ${b.name} in this month`);
    const net = toPaisa(Number(b.salary) - r.leave_cut + r.extra - r.loan_cut - r.cash_cut - paidBefore);
    if (net < 0) throw new ApiError(400, `The cuts for ${b.name} are more than his salary. Move part of them to the next month.`);
    if (net !== toPaisa(r.expect)) throw new ApiError(409, `The figures for ${b.name} changed while you had the sheet open. Look at them again.`);
    const sheet = await insertRow(client, 'salary_sheets', { driver_id: b.driver_id, month, salary: b.salary, leave_days: b.leave_days, leave_cut: r.leave_cut, extra: r.extra, extra_note: r.extra_note, loan_cut: r.loan_cut, cash_cut: r.cash_cut, paid_before: paidBefore, net, group_id: group, paid_on: input.paid_on, bank_account_id: input.bank_account_id, created_by: req.user.id });
    if (r.cash_cut) await insertRow(client, 'driver_advances', { driver_id: b.driver_id, entry_date: input.paid_on, kind: 'returned', amount: r.cash_cut, notes: `Cut from salary of ${label}`, sheet_id: sheet.id, created_by: req.user.id });
    if (net > 0) {
      const pay = await insertRow(client, 'driver_salary_payments', { driver_id: b.driver_id, payment_date: input.paid_on, amount: net, bank_account_id: input.bank_account_id, narration: `Salary ${label} ${b.name}`, sheet_id: sheet.id, created_by: req.user.id });
      await postBankEntry(client, { kind: 'salary', id: pay.id, accountId: input.bank_account_id, date: input.paid_on, direction: 'debit', amount: net, narration: pay.narration, userId: req.user.id });
    }
    total = toPaisa(total + net);
  }
  return { paid: input.rows.length, total };
}), 201));
export default router;
