import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../config/db.js';
import { validate } from '../middleware/validate.js';
import { postBankEntry, removeBankEntry } from '../services/bankLinks.js';
import { importBankStatement, previewBankStatement } from '../services/bankStatementService.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { uploadFile } from '../utils/upload.js';
import { insertRow, updateRow } from './fleet.js';

const router = Router();
const statementFile = uploadFile(['.xlsx', '.csv']);
const isUuid = (v) => /^[0-9a-f-]{36}$/i.test(v || '');
router.use(allow('bank.view'));

const accountShape = {
  account_name: f.text(140, 2), bank_name: f.text(140, 2), account_holder_name: f.optText(160),
  account_number_last4: z.preprocess((v) => v || undefined, z.string().regex(/^\d{4}$/, 'Only the last 4 digits').optional()),
  ifsc_code: f.optText(30), opening_balance: z.preprocess((v) => (v === '' || v === null ? 0 : v), z.coerce.number().default(0)), zoho_account_name: f.optText(160), tally_ledger_name: f.optText(160), is_active: f.bool(true)
};
router.get('/accounts', handle(async (req) => (await query(`SELECT bank_account_id AS id, * FROM bank_account_balances ${req.query.all === 'true' ? '' : 'WHERE is_active'} ORDER BY account_name`)).rows));
router.post('/accounts', allow('bank.write'), validate(body(accountShape)), handle((req) => withTransaction((c) => insertRow(c, 'bank_accounts', req.body)), 201));
router.put('/accounts/:id', allow('bank.write'), validate(idParam), validate(body(accountShape)), handle((req) => updateRow({ query }, 'bank_accounts', req.params.id, { ...req.body, updated_at: new Date() }, 'Account')));
router.delete('/accounts/:id', allow('bank.write'), validate(idParam), handle(async (req) => {
  const used = (await query('SELECT EXISTS (SELECT 1 FROM bank_transactions WHERE bank_account_id = $1) OR EXISTS (SELECT 1 FROM payments WHERE bank_account_id = $1) OR EXISTS (SELECT 1 FROM bank_loans WHERE bank_account_id = $1) AS used', [req.params.id])).rows[0].used;
  const row = await query(used ? 'UPDATE bank_accounts SET is_active = FALSE WHERE id = $1 RETURNING id' : 'DELETE FROM bank_accounts WHERE id = $1 RETURNING id', [req.params.id]);
  if (!row.rows[0]) throw new ApiError(404, 'Account not found');
  return { mode: used ? 'archived' : 'deleted', message: used ? 'Account has entries, so it was archived instead of deleted' : 'Account deleted' };
}));

router.get('/transactions', handle(async (req) => (await query(
  `SELECT t.*, a.account_name, a.bank_name FROM bank_transactions t JOIN bank_accounts a ON a.id = t.bank_account_id
   WHERE ($1::uuid IS NULL OR t.bank_account_id = $1) AND ($2::date IS NULL OR t.entry_date >= $2) AND ($3::date IS NULL OR t.entry_date <= $3)
     AND (NOT $4 OR t.matched_at IS NULL) ORDER BY t.entry_date DESC, t.created_at DESC LIMIT 1500`,
  [isUuid(req.query.accountId) ? req.query.accountId : null, req.query.from || null, req.query.to || null, req.query.unmatched === 'true'])).rows));
router.post('/transactions', allow('bank.write'), validate(body({
  bank_account_id: f.uuid(), entry_date: f.date(), value_date: f.optDate(), direction: z.enum(['credit', 'debit']), amount: f.amount(), narration: f.text(500, 2), reference_no: f.optText(120), allow_duplicate: f.bool(false)
})), handle((req) => withTransaction(async (client) => {
  const { allow_duplicate: force, ...row } = req.body;
  if (!force) {
    const same = await client.query('SELECT 1 FROM bank_transactions WHERE bank_account_id = $1 AND entry_date = $2 AND direction = $3 AND amount = $4 AND LOWER(narration) = LOWER($5) LIMIT 1', [row.bank_account_id, row.entry_date, row.direction, row.amount, row.narration]);
    if (same.rows[0]) throw new ApiError(409, 'An identical entry is already in this account', { duplicate: true });
  }
  return insertRow(client, 'bank_transactions', { ...row, source_type: 'manual', created_by: req.user.id });
}), 201));
router.delete('/transactions/:id', allow('bank.write'), validate(idParam), handle(async (req) => {
  const row = (await query('SELECT link_kind FROM bank_transactions WHERE id = $1', [req.params.id])).rows[0];
  if (!row) throw new ApiError(404, 'Entry not found');
  if (row.link_kind) throw new ApiError(409, `This entry came from a ${row.link_kind} record. Delete that record instead.`);
  await query('DELETE FROM bank_transactions WHERE id = $1', [req.params.id]);
  return { message: 'Entry deleted' };
}));

const accountFromForm = (req) => { if (!isUuid(req.body.bank_account_id)) throw new ApiError(400, 'Choose which account this statement is for'); return req.body.bank_account_id; };
router.post(['/statement/import/preview', '/statement/preview'], allow('bank.write'), statementFile, handle((req) => previewBankStatement(req.file.buffer, req.file.originalname, accountFromForm(req))));
router.post('/statement/import', allow('bank.write'), statementFile, handle((req) => importBankStatement(req.file.buffer, req.file.originalname, accountFromForm(req), req.user.id)));

// ---------------------------------------------------------------- loans
/** The same day each month, or the last day when a month is too short for it. */
export function addMonths(dateText, months) {
  const [y, m, d] = dateText.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, lastDay));
  return first.toISOString().slice(0, 10);
}
const loanShape = {
  bank_account_id: f.optUuid(), loan_name: f.text(160, 2), lender_name: f.text(160, 2), sanction_date: f.optDate(), disbursement_date: f.optDate(), principal_amount: f.amount(), outstanding_amount: f.optNumber(),
  emi_amount: f.optNumber(1), interest_rate: f.optNumber(0, 100), next_due_date: f.optDate(), end_date: f.optDate(), reminder_days: z.coerce.number().int().min(0).max(90).default(7),
  narration: f.optText(), zoho_loan_name: f.optText(160), tally_ledger_name: f.optText(160), is_active: f.bool(true)
};
router.get('/loans', handle(async (req) => {
  const all = req.query.all === 'true';
  const [loans, installments] = await Promise.all([
    query(`SELECT * FROM loan_schedule_status ${all ? '' : 'WHERE is_active'} ORDER BY next_installment_due NULLS LAST, loan_name`),
    query(`SELECT * FROM loan_installment_list ${all ? '' : 'WHERE is_active'} ORDER BY due_date, loan_name`)
  ]);
  return { loans: loans.rows, installments: installments.rows };
}));
router.post('/loans', allow('bank.write'), validate(body(loanShape)), handle((req) => withTransaction(async (client) => {
  const input = req.body;
  if (input.end_date && input.next_due_date && input.end_date < input.next_due_date) throw new ApiError(400, 'The last EMI date is before the next EMI date');
  const loan = await insertRow(client, 'bank_loans', { ...input, outstanding_amount: input.outstanding_amount ?? input.principal_amount, repayment_day: input.next_due_date ? Number(input.next_due_date.slice(8)) : undefined });
  if (loan.next_due_date && loan.emi_amount) {
    for (let i = 0; i < 480; i += 1) {
      const due = addMonths(loan.next_due_date, i);
      if (i > 0 && (!loan.end_date || due > loan.end_date)) break;
      await client.query('INSERT INTO bank_loan_installments (loan_id, due_date, amount) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [loan.id, due, loan.emi_amount]);
    }
  }
  return loan;
}), 201));
router.patch('/installments/:id', allow('bank.write'), validate(idParam), validate(body({ status: z.enum(['due', 'paid', 'skipped']), paid_on: f.optDate(), notes: f.optText() })), handle((req) => withTransaction(async (client) => {
  const row = (await client.query(
    `SELECT i.*, l.outstanding_amount, l.interest_rate, l.bank_account_id, l.loan_name FROM bank_loan_installments i JOIN bank_loans l ON l.id = i.loan_id WHERE i.id = $1 FOR UPDATE`, [req.params.id])).rows[0];
  if (!row) throw new ApiError(404, 'EMI not found');
  const { status } = req.body;
  if (row.status === status) return row;
  let principal = null;
  if (row.status === 'paid') {
    await client.query('UPDATE bank_loans SET outstanding_amount = outstanding_amount + $1, updated_at = NOW() WHERE id = $2', [row.principal_part ?? row.amount, row.loan_id]);
    await removeBankEntry(client, 'installment', row.id);
  }
  const paidOn = status === 'paid' ? req.body.paid_on || (await client.query('SELECT CURRENT_DATE AS d')).rows[0].d : null;
  if (status === 'paid') {
    // Only the principal reduces the loan. The month's interest does not.
    const outstanding = Number(row.outstanding_amount);
    const interest = Math.round(outstanding * Number(row.interest_rate || 0) / 12) / 100;
    principal = Math.min(Math.max(Number(row.amount) - interest, 0), outstanding);
    await client.query('UPDATE bank_loans SET outstanding_amount = outstanding_amount - $1, updated_at = NOW() WHERE id = $2', [principal, row.loan_id]);
    await postBankEntry(client, { kind: 'installment', id: row.id, accountId: row.bank_account_id, date: paidOn, direction: 'debit', amount: row.amount, narration: `EMI ${row.loan_name}`, userId: req.user.id });
  }
  return (await client.query('UPDATE bank_loan_installments SET status = $1, paid_on = $2, principal_part = $3, notes = COALESCE($4, notes) WHERE id = $5 RETURNING *', [status, paidOn, principal, req.body.notes || null, row.id])).rows[0];
})));
router.delete('/loans/:id', allow('bank.write'), validate(idParam), handle((req) => withTransaction(async (client) => {
  const paid = await client.query("SELECT 1 FROM bank_loan_installments WHERE loan_id = $1 AND status = 'paid' LIMIT 1", [req.params.id]);
  if (paid.rows[0]) {
    await client.query('UPDATE bank_loans SET is_active = FALSE, updated_at = NOW() WHERE id = $1', [req.params.id]);
    return { mode: 'archived', message: 'Loan has paid EMIs, so it was archived instead of deleted' };
  }
  if (!(await client.query('DELETE FROM bank_loans WHERE id = $1 RETURNING id', [req.params.id])).rows[0]) throw new ApiError(404, 'Loan not found');
  return { mode: 'deleted', message: 'Loan deleted' };
})));
export default router;
