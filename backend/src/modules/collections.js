import { Router } from 'express';
import { today } from '../config/env.js';
import { query } from '../config/db.js';
import { validate } from '../middleware/validate.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { insertRow } from './fleet.js';

// Who is late, what they promised, and when to call next.
const router = Router();
router.use(allow('money.view'));

const listSql = `
  SELECT p.id, p.name, p.phone, p.contact_name, x.due, x.late, x.oldest_days, x.invoices, x.disputed, n.note, n.promised_amount, n.promised_on, n.next_on, n.created_at AS noted_at, n.by_name,
    COALESCE(got.amount, 0) AS paid_since,
    n.promised_on < CURRENT_DATE AND COALESCE(got.settled, 0) < COALESCE(n.promised_amount, 0.01) AS broken,
    n.promised_on IS NOT NULL AND COALESCE(got.settled, 0) >= COALESCE(n.promised_amount, 0.01) AS kept,
    n.promised_on = CURRENT_DATE AND COALESCE(got.settled, 0) < COALESCE(n.promised_amount, 0.01) AS due_today
  FROM factories p
  JOIN (SELECT factory_id, SUM(balance) AS due, COALESCE(SUM(balance) FILTER (WHERE days_overdue > 0 AND dispute_note IS NULL), 0) AS late, MAX(days_overdue) FILTER (WHERE dispute_note IS NULL) AS oldest_days,
      COUNT(*) FILTER (WHERE days_overdue > 0 AND dispute_note IS NULL)::INT AS invoices, COALESCE(SUM(balance) FILTER (WHERE dispute_note IS NOT NULL), 0) AS disputed
    FROM invoice_status WHERE status = 'issued' AND balance > 0 GROUP BY factory_id) x ON x.factory_id = p.id
  LEFT JOIN LATERAL (SELECT c.*, u.name AS by_name FROM party_followups c LEFT JOIN users u ON u.id = c.created_by WHERE c.factory_id = p.id ORDER BY c.created_at DESC LIMIT 1) n ON TRUE
  LEFT JOIN LATERAL (SELECT SUM(amount) FILTER (WHERE payment_type = 'receipt') AS amount, SUM(amount) FILTER (WHERE payment_type IN ('receipt', 'tds')) AS settled FROM payments WHERE factory_id = p.id AND created_at > n.created_at) got ON TRUE`;
export const loadCollections = async () => (await query(
  `SELECT * FROM (${listSql}) y WHERE late > 0 OR disputed > 0 OR broken OR due_today OR next_on IS NOT NULL ORDER BY broken DESC NULLS LAST, due_today DESC NULLS LAST, late DESC, name`)).rows;

router.get('/', handle(loadCollections));
router.get('/:id', validate(idParam), handle(async (req) => {
  const [invoices, notes] = await Promise.all([
    query("SELECT id, invoice_no, invoice_date, due_date, total_amount, balance, days_overdue, dispute_note FROM invoice_status WHERE factory_id = $1 AND status = 'issued' AND balance > 0 ORDER BY invoice_date, seq", [req.params.id]),
    query('SELECT c.*, u.name AS by_name FROM party_followups c LEFT JOIN users u ON u.id = c.created_by WHERE c.factory_id = $1 ORDER BY c.created_at DESC LIMIT 50', [req.params.id])
  ]);
  return { invoices: invoices.rows, notes: notes.rows };
}));
router.post('/:id', allow('billing.write'), validate(idParam), validate(body({ note: f.text(1000, 2), promised_amount: f.optNumber(1), promised_on: f.optDate(), next_on: f.optDate() })), handle(async (req) => {
  if (req.body.promised_amount && !req.body.promised_on) throw new ApiError(400, 'Enter the day they promised to pay');
  if (req.body.promised_on && req.body.promised_on < today()) throw new ApiError(400, 'The promised day has already passed');
  return insertRow({ query }, 'party_followups', { ...req.body, next_on: req.body.next_on || req.body.promised_on, factory_id: req.params.id, created_by: req.user.id });
}, 201));
export default router;
