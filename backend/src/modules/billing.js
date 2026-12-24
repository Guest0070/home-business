import { Router } from 'express';
import { z } from 'zod';
import { today } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { validate } from '../middleware/validate.js';
import { postBankEntry, removeBankEntry } from '../services/bankLinks.js';
import { cancelInvoice, createInvoice, deleteReceipt, recordReceipt, releaseOldPayment } from '../services/billingService.js';
import { buildReconciliationTemplateWorkbook, importReconciliationWorkbook, previewReconciliationWorkbook } from '../services/reconciliationService.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { sendWorkbook, uploadFile } from '../utils/upload.js';
import { insertRow } from './fleet.js';

const excel = uploadFile(['.xlsx']);
const orNull = (value) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : null);

// ---------------------------------------------------------------- payments received
export const paymentRoutes = Router();
paymentRoutes.use(allow('money.view'));
paymentRoutes.get('/', handle(async (req) => (await query(
  `SELECT p.*, f.name AS factory_name, o.do_number, t.lr_number, a.account_name AS bank_account_name,
    (SELECT string_agg(i.invoice_no, ', ' ORDER BY i.seq) FROM payment_invoice_allocations x JOIN invoices i ON i.id = x.invoice_id WHERE x.payment_id = p.id) AS invoice_nos,
    p.amount - COALESCE((SELECT SUM(amount) FROM payment_invoice_allocations WHERE payment_id = p.id), 0) AS on_account
   FROM payments p JOIN factories f ON f.id = p.factory_id LEFT JOIN delivery_orders o ON o.id = p.delivery_order_id LEFT JOIN trips t ON t.id = p.trip_id
   LEFT JOIN bank_accounts a ON a.id = p.bank_account_id WHERE ($1::uuid IS NULL OR p.factory_id = $1)
   ORDER BY p.payment_date DESC, p.created_at DESC LIMIT 1000`, [orNull(req.query.factoryId)])).rows));
paymentRoutes.post('/', allow('billing.write'), validate(body({
  factory_id: f.optUuid(), delivery_order_id: f.optUuid(), bank_account_id: f.optUuid(), payment_date: f.date(), amount: f.number0(), tds_amount: f.number0(), shortage_amount: f.number0(),
  mode: f.optText(40), reference_no: f.optText(120), narration: f.optText(500), notes: f.optText(),
  allocations: z.array(z.object({ invoice_id: z.guid(), amount: z.coerce.number().positive() })).max(200).optional()
})), handle((req) => withTransaction((c) => recordReceipt(c, req.body, req.user.id)), 201));
paymentRoutes.delete('/:id', allow('billing.write'), validate(idParam), handle((req) => withTransaction((c) => deleteReceipt(c, req.params.id))));
paymentRoutes.post('/:id/use', allow('billing.write'), validate(idParam), handle((req) => withTransaction((c) => releaseOldPayment(c, req.params.id))));
paymentRoutes.get('/ledger', handle(async () => (await query('SELECT * FROM party_ledger WHERE is_active OR pending_balance <> 0 ORDER BY pending_balance DESC, factory_name')).rows));
paymentRoutes.get('/ageing', handle(async () => (await query(
  `SELECT factory_id, factory_name, SUM(balance) AS total, COALESCE(SUM(balance) FILTER (WHERE days_overdue = 0), 0) AS not_due,
    COALESCE(SUM(balance) FILTER (WHERE days_overdue BETWEEN 1 AND 30), 0) AS d30, COALESCE(SUM(balance) FILTER (WHERE days_overdue BETWEEN 31 AND 60), 0) AS d60,
    COALESCE(SUM(balance) FILTER (WHERE days_overdue BETWEEN 61 AND 90), 0) AS d90, COALESCE(SUM(balance) FILTER (WHERE days_overdue > 90), 0) AS older
   FROM invoice_status WHERE status = 'issued' AND balance > 0 GROUP BY factory_id, factory_name ORDER BY total DESC`)).rows));
paymentRoutes.get('/statement/:id', validate(idParam), handle(async (req) => {
  const party = (await query('SELECT f.*, l.pending_balance, l.uninvoiced_freight, l.overdue_amount FROM factories f JOIN party_ledger l ON l.factory_id = f.id WHERE f.id = $1', [req.params.id])).rows[0];
  if (!party) throw new ApiError(404, 'Party not found');
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
  const from = isDate(req.query.from) ? req.query.from : '1900-01-01';
  const to = isDate(req.query.to) ? req.query.to : today();
  const entries = (await query(
    `SELECT * FROM (
      SELECT b.trip_date AS date, 'freight' AS kind, CONCAT_WS(' ', b.lr_number, b.vehicle_no, CASE WHEN b.leg = 'return' THEN '(return load)' END) AS detail,
        ROUND(b.tons, 3) || ' t at ' || b.rate_per_ton AS note, b.amount AS debit, 0::numeric AS credit, 1 AS o FROM billable_legs b WHERE b.factory_id = $1
      UNION ALL SELECT invoice_date, 'gst', 'GST on ' || invoice_no, NULL, total_amount - taxable_amount, 0, 2 FROM invoices WHERE factory_id = $1 AND status = 'issued' AND total_amount > taxable_amount
      UNION ALL SELECT payment_date, payment_type, CASE payment_type WHEN 'receipt' THEN 'Payment received' WHEN 'tds' THEN 'TDS deducted' ELSE 'Shortage deducted' END,
        CONCAT_WS(', ', reference_no, narration), 0, amount, 3 FROM payments WHERE factory_id = $1
     ) x WHERE date <= $2 ORDER BY date, o, detail`, [party.id, to])).rows;
  let balance = 0;
  let opening = 0;
  const rows = [];
  for (const e of entries) {
    balance = Math.round((balance + Number(e.debit) - Number(e.credit)) * 100) / 100;
    if (e.date < from) opening = balance;
    else rows.push({ ...e, balance });
  }
  return { party, from: from === '1900-01-01' ? null : from, to, opening, closing: balance, entries: rows };
}));
paymentRoutes.get('/reconciliation/template', handle(async (_q, res) => sendWorkbook(res, await buildReconciliationTemplateWorkbook(), 'shortage-template.xlsx')));
paymentRoutes.post(['/reconciliation/import/preview', '/reconciliation/preview'], allow('billing.write'), excel, handle((req) => previewReconciliationWorkbook(req.file.buffer)));
paymentRoutes.post('/reconciliation/import', allow('billing.write'), excel, handle((req) => importReconciliationWorkbook(req.file.buffer, req.user.id)));

// ---------------------------------------------------------------- invoices
export const invoiceRoutes = Router();
invoiceRoutes.use(allow('money.view'));
invoiceRoutes.get('/', handle(async (req) => (await query(
  // every invoice still to be paid, however old, plus the newest 1,000
  `SELECT * FROM (SELECT s.*, ROW_NUMBER() OVER (ORDER BY invoice_date DESC, seq DESC) AS place FROM invoice_status s WHERE ($1::uuid IS NULL OR factory_id = $1)) x
   WHERE place <= 1000 OR balance > 0 ORDER BY place`, [orNull(req.query.factoryId)])).rows));
const unbilled = 'NOT EXISTS (SELECT 1 FROM invoice_lines l WHERE l.trip_id = b.trip_id AND l.leg = b.leg AND l.is_active)';
invoiceRoutes.get('/unbilled/parties', handle(async () => (await query(
  `SELECT b.factory_id AS id, p.name, COUNT(*)::INT AS loads, SUM(b.amount) AS amount, MIN(b.trip_date) AS oldest
   FROM billable_legs b JOIN factories p ON p.id = b.factory_id WHERE ${unbilled} GROUP BY b.factory_id, p.name ORDER BY amount DESC, p.name`)).rows));
invoiceRoutes.get('/unbilled', handle(async (req) => (await query(
  `SELECT b.*, p.name AS party_name FROM billable_legs b JOIN factories p ON p.id = b.factory_id
   WHERE ($1::uuid IS NULL OR b.factory_id = $1) AND ${unbilled}
   ORDER BY b.trip_date, b.lr_number, p.name LIMIT 5000`, [orNull(req.query.factoryId)])).rows));
invoiceRoutes.get('/:id', validate(idParam), handle(async (req) => {
  const invoice = (await query('SELECT * FROM invoice_status WHERE id = $1', [req.params.id])).rows[0];
  if (!invoice) throw new ApiError(404, 'Invoice not found');
  const [lines, payments] = await Promise.all([
    query('SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY line_no', [invoice.id]),
    query('SELECT p.payment_date, p.payment_type, p.reference_no, a.amount FROM payment_invoice_allocations a JOIN payments p ON p.id = a.payment_id WHERE a.invoice_id = $1 ORDER BY p.payment_date', [invoice.id])
  ]);
  return { ...invoice, lines: lines.rows, payments: payments.rows };
}));
invoiceRoutes.post('/', allow('billing.write'), validate(body({
  factory_id: f.uuid(), invoice_date: f.date(), credit_days: f.optNumber(0, 365), gst_mode: z.enum(['rcm', 'forward', 'none']).optional(), gst_rate: f.optNumber(0, 40), notes: f.optText(1000),
  legs: z.array(z.object({ trip_id: z.guid(), leg: z.enum(['out', 'return']) })).min(1, 'Choose at least one trip').max(500)
})), handle((req) => withTransaction((c) => createInvoice(c, req.body, req.user.id)), 201));
invoiceRoutes.post('/:id/cancel', allow('billing.write'), validate(idParam), validate(body({ reason: f.text(300, 3) })), handle((req) => withTransaction((c) => cancelInvoice(c, req.params.id, req.body.reason))));

// ---------------------------------------------------------------- hired trucks
export const hireRoutes = Router();
hireRoutes.use(allow('money.view'));
hireRoutes.get('/', handle(async () => (await query('SELECT * FROM hire_ledger ORDER BY balance DESC, owner_name')).rows));
hireRoutes.get('/statement', handle(async (req) => {
  const owner = String(req.query.owner || '').trim();
  const [summary, trips, payments] = await Promise.all([
    query('SELECT * FROM hire_ledger WHERE id = LOWER($1)', [owner]),
    query(`SELECT id, trip_date, lr_number, vehicle_no, mine_name, factory_name, weight_tons, hire_charges, status FROM trip_financials
      WHERE ownership = 'market' AND status <> 'cancelled' AND hire_charges > 0 AND LOWER(owner_name) = LOWER($1) ORDER BY trip_date DESC LIMIT 300`, [owner]),
    query('SELECT p.*, t.lr_number, a.account_name FROM hire_payments p LEFT JOIN trips t ON t.id = p.trip_id LEFT JOIN bank_accounts a ON a.id = p.bank_account_id WHERE LOWER(TRIM(p.owner_name)) = LOWER($1) ORDER BY p.payment_date DESC, p.created_at DESC LIMIT 300', [owner])
  ]);
  if (!summary.rows[0]) throw new ApiError(404, 'No hire recorded for that owner');
  return { ...summary.rows[0], trips: trips.rows, payments: payments.rows };
}));
hireRoutes.post('/payments', allow('billing.write'), validate(body({
  owner_name: f.text(140, 2), trip_id: f.optUuid(), payment_date: f.date(), kind: z.enum(['payment', 'tds', 'deduction']).default('payment'), amount: f.amount(), mode: z.string().max(40).default('bank'),
  bank_account_id: f.optUuid(), reference_no: f.optText(120), notes: f.optText()
})), handle((req) => withTransaction(async (client) => {
  const input = { ...req.body, bank_account_id: req.body.kind === 'payment' ? req.body.bank_account_id : undefined };
  const row = await insertRow(client, 'hire_payments', { ...input, created_by: req.user.id });
  await postBankEntry(client, { kind: 'hire', id: row.id, accountId: row.bank_account_id, date: row.payment_date, direction: 'debit', amount: row.amount, narration: `Truck hire ${row.owner_name}`, reference: row.reference_no, userId: req.user.id });
  return row;
}), 201));
hireRoutes.delete('/payments/:id', allow('billing.write'), validate(idParam), handle((req) => withTransaction(async (client) => {
  if (!(await client.query('DELETE FROM hire_payments WHERE id = $1 RETURNING id', [req.params.id])).rows[0]) throw new ApiError(404, 'Payment not found');
  await removeBankEntry(client, 'hire', req.params.id);
  return { message: 'Hire payment deleted' };
})));
