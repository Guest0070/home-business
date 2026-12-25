// What goes on each paper. The screens and the PDFs both read it here, so they can never disagree.
import { query } from '../config/db.js';
import { today } from '../config/env.js';
import { ApiError } from '../utils/apiError.js';

export const companyRow = async () => (await query('SELECT * FROM company_settings')).rows[0];

/** Holds no rate or amount: a lorry receipt never shows one, whoever asks. */
export async function lrData(id) {
  const trip = (await query(`SELECT t.id, t.lr_number, t.trip_date, t.status, t.vehicle_no, t.driver_name, t.driver_phone, t.mine_name, t.factory_name, t.weight_tons, t.do_number, t.eway_bill_no, t.eway_valid_until, t.distance_km, t.loaded_at,
      COALESCE(NULLIF(t.goods, ''), s.goods_name) AS goods, d.license_no, m.location AS mine_location, p.address AS party_address, p.gstin AS party_gstin, p.phone AS party_phone, p.state_code AS party_state
    FROM trip_financials t CROSS JOIN company_settings s LEFT JOIN drivers d ON d.id = t.driver_id LEFT JOIN mines m ON m.id = t.mine_id LEFT JOIN factories p ON p.id = t.factory_id WHERE t.id = $1`, [id])).rows[0];
  if (!trip) throw new ApiError(404, 'Trip not found');
  const company = (await query('SELECT company_name, address, phone, email, gstin, pan, gst_mode, lr_terms FROM company_settings')).rows[0];
  return { trip, company };
}

export async function invoiceData(id) {
  const invoice = (await query('SELECT * FROM invoice_status WHERE id = $1', [id])).rows[0];
  if (!invoice) throw new ApiError(404, 'Invoice not found');
  return { ...invoice, lines: (await query('SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY line_no', [id])).rows };
}

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
export async function partyStatement(id, range = {}) {
  const party = (await query('SELECT f.*, l.pending_balance, l.uninvoiced_freight, l.overdue_amount FROM factories f JOIN party_ledger l ON l.factory_id = f.id WHERE f.id = $1', [id])).rows[0];
  if (!party) throw new ApiError(404, 'Party not found');
  const from = isDate(range.from) ? range.from : '1900-01-01';
  const to = isDate(range.to) ? range.to : today();
  const entries = (await query(
    `SELECT * FROM (
      SELECT b.trip_date AS date, 'freight' AS kind, CONCAT_WS(' ', b.lr_number, b.vehicle_no, CASE WHEN b.leg = 'return' THEN '(return load)' END) AS detail,
        ROUND(b.tons, 3) || ' t at ' || b.rate_per_ton AS note, b.amount AS debit, 0::numeric AS credit, 1 AS o FROM billable_legs b WHERE b.factory_id = $1
      UNION ALL SELECT invoice_date, 'gst', 'GST on ' || invoice_no, NULL, total_amount - taxable_amount, 0, 2 FROM invoices WHERE factory_id = $1 AND status = 'issued' AND total_amount > taxable_amount
      UNION ALL SELECT n.note_date, n.kind || '_note', CASE n.kind WHEN 'credit' THEN 'Credit note ' ELSE 'Debit note ' END || n.note_no, i.invoice_no || ', ' || n.reason,
        CASE n.kind WHEN 'debit' THEN n.total_amount ELSE 0 END, CASE n.kind WHEN 'credit' THEN n.total_amount ELSE 0 END, 3 FROM credit_notes n JOIN invoices i ON i.id = n.invoice_id WHERE n.factory_id = $1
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
}

export async function hireStatement(name, limit = 300) {
  const owner = String(name || '').trim();
  const [summary, trips, payments] = await Promise.all([
    query('SELECT * FROM hire_ledger WHERE id = LOWER($1)', [owner]),
    query(`SELECT id, trip_date, lr_number, vehicle_no, mine_name, factory_name, weight_tons, hire_charges, status FROM trip_financials
      WHERE ownership = 'market' AND status <> 'cancelled' AND hire_charges > 0 AND LOWER(owner_name) = LOWER($1) ORDER BY trip_date DESC LIMIT $2`, [owner, limit]),
    query('SELECT p.*, t.lr_number, a.account_name FROM hire_payments p LEFT JOIN trips t ON t.id = p.trip_id LEFT JOIN bank_accounts a ON a.id = p.bank_account_id WHERE LOWER(TRIM(p.owner_name)) = LOWER($1) ORDER BY p.payment_date DESC, p.created_at DESC LIMIT $2', [owner, limit])
  ]);
  if (!summary.rows[0]) throw new ApiError(404, 'No hire recorded for that owner');
  return { ...summary.rows[0], trips: trips.rows, payments: payments.rows };
}
