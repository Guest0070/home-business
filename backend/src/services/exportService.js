import { query } from '../config/db.js';
import { ApiError } from '../utils/apiError.js';

function buildDateWhere(column, filters = {}) {
  const values = [];
  const clauses = [];

  if (filters.from) {
    values.push(filters.from);
    clauses.push(`${column} >= $${values.length}`);
  }

  if (filters.to) {
    values.push(filters.to);
    clauses.push(`${column} <= $${values.length}`);
  }

  return {
    values,
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  };
}

function formatDateValue(value) {
  if (!value) return '';
  return String(value).slice(0, 10);
}

export function toCsv(rows) {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  const escape = (value) => {
    if (value === null || value === undefined) return '';
    let text = value instanceof Date ? value.toISOString() : String(value);
    // A cell that starts like a formula would run when the file is opened in Excel.
    if (/^[=+\-@\t]/.test(text) && Number.isNaN(Number(text))) text = `'${text}`;
    if (/[",\n\r]/.test(text)) {
      return `"${text.replaceAll('"', '""')}"`;
    }
    return text;
  };

  return [
    headers.join(','),
    ...rows.map((row) => headers.map((header) => escape(row[header])).join(','))
  ].join('\n');
}

function mapSalesBookPreset(kind, rows) {
  if (kind === 'payments') {
    return rows.map((row) => ({
      Date: formatDateValue(row.payment_date),
      Customer: row.factory_name,
      'Deposit To': row.bank_account_name || '',
      'Payment Number': row.reference_no || row.id,
      'Reference Number': row.do_number || '',
      Amount: row.amount,
      Description: row.narration || row.notes || '',
      'Mode': row.mode
    }));
  }

  if (kind === 'bank-transactions') {
    return rows.map((row) => ({
      Date: formatDateValue(row.entry_date),
      Account: row.zoho_account_name || row.account_name,
      Description: row.narration,
      Deposits: row.direction === 'credit' ? row.amount : '',
      Withdrawals: row.direction === 'debit' ? row.amount : '',
      Reference: row.reference_no || '',
      Balance: row.balance_after || ''
    }));
  }

  return rows;
}

function mapLedgerVoucherPreset(kind, rows) {
  if (kind === 'payments') {
    return rows.map((row) => ({
      Date: formatDateValue(row.payment_date),
      // TDS and shortage are not money received, so they must not enter Tally as receipts
      'Voucher Type': row.payment_type === 'receipt' ? 'Receipt' : 'Journal',
      'Ledger Name': { tds: 'TDS Receivable', shortage_deduction: 'Shortage and deductions' }[row.payment_type] || row.tally_ledger_name || row.bank_account_name || 'Cash',
      'Contra Ledger': row.factory_name,
      Amount: row.amount,
      'Dr/Cr': 'Cr',
      Narration: row.narration || row.notes || '',
      Reference: row.reference_no || row.do_number || ''
    }));
  }

  if (kind === 'bank-transactions') {
    return rows.map((row) => ({
      Date: formatDateValue(row.entry_date),
      'Voucher Type': row.direction === 'credit' ? 'Receipt' : 'Payment',
      'Ledger Name': row.tally_ledger_name || row.account_name,
      Amount: row.amount,
      'Dr/Cr': row.direction === 'credit' ? 'Cr' : 'Dr',
      Narration: row.narration,
      Reference: row.reference_no || ''
    }));
  }

  if (kind === 'loan-installments') {
    return rows.map((row) => ({
      Date: formatDateValue(row.due_date),
      'Voucher Type': 'Journal',
      'Ledger Name': row.tally_ledger_name || row.loan_name,
      Amount: row.amount,
      'Dr/Cr': row.status === 'paid' ? 'Cr' : 'Dr',
      Narration: row.narration || row.notes || '',
      Reference: row.lender_name
    }));
  }

  return rows;
}

export function applyExportPreset(kind, rows, preset = 'standard') {
  const normalizedPreset = String(preset || 'standard').toLowerCase();
  if (normalizedPreset === 'zoho' || normalizedPreset === 'sales-book') {
    return mapSalesBookPreset(kind, rows);
  }
  if (normalizedPreset === 'tally' || normalizedPreset === 'ledger-voucher') {
    return mapLedgerVoucherPreset(kind, rows);
  }
  return rows;
}

// Trips that have left the mine: the same ones as in Reports and in what parties owe.
const left = "status IN ('in_transit', 'delivered', 'closed')";

export async function loadDataset(kind, filters = {}) {
  if (kind === 'trip-profit') {
    const { where, values } = buildDateWhere('trip_date', filters);
    return query(`SELECT trip_date, lr_number, status, vehicle_no, ownership, driver_name, do_number, mine_name, factory_name, distance_km, weight_tons, received_tons, shortage_tons, rate_per_ton, outward_freight, return_party_name, return_freight, freight, diesel_litres, diesel_cost, driver_allowance, toll, other_expenses, hire_charges, total_expense, profit, mileage, abnormal_diesel, notes FROM trip_financials ${where} ORDER BY trip_date DESC, created_at DESC`, values).then((result) => result.rows);
  }

  if (kind === 'truck-profit') {
    const { where, values } = buildDateWhere('trip_date', filters);
    return query(
      `SELECT vehicle_id, vehicle_no, ownership, COUNT(*)::INT AS trips,
        ROUND(SUM(freight), 2) AS freight,
        ROUND(SUM(total_expense), 2) AS expenses,
        ROUND(SUM(profit), 2) AS profit,
        COALESCE((SELECT SUM(amount) FROM other_costs o WHERE o.vehicle_id = trip_financials.vehicle_id ${filters.from ? 'AND cost_date >= $1' : ''} ${filters.to ? `AND cost_date <= $${filters.from ? 2 : 1}` : ''}), 0) AS workshop_challans_tolls_shops,
        ROUND(SUM(distance_km), 2) AS distance_km
       FROM trip_financials
       ${where ? `${where} AND ${left}` : `WHERE ${left}`}
       GROUP BY vehicle_id, vehicle_no, ownership
       ORDER BY profit DESC`,
      values
    ).then((result) => result.rows);
  }

  if (kind === 'driver-performance') {
    const { where, values } = buildDateWhere('trip_date', filters);
    return query(
      `SELECT
        driver_id,
        MAX(driver_name) AS driver_name,
        COUNT(*)::INT AS total_trips,
        ROUND(SUM(profit), 2) AS total_profit,
        ROUND(AVG(profit), 2) AS average_profit,
        ROUND(SUM(distance_km) FILTER (WHERE diesel_litres > 0) / NULLIF(SUM(diesel_litres) FILTER (WHERE distance_km IS NOT NULL), 0), 2) AS mileage,
        COUNT(*) FILTER (WHERE abnormal_diesel)::INT AS abnormal_diesel_trips
       FROM trip_financials
       ${where ? `${where} AND ${left}` : `WHERE ${left}`}
       GROUP BY COALESCE(driver_id::text, driver_name), driver_id
       ORDER BY total_profit DESC, mileage DESC NULLS LAST`,
      values
    ).then((result) => result.rows);
  }

  if (kind === 'diesel-usage') {
    const { where, values } = buildDateWhere('trip_date', filters);
    return query(
      `SELECT lr_number, trip_date, vehicle_no, driver_name, mine_name, factory_name,
        distance_km, diesel_litres, mileage, abnormal_diesel
       FROM trip_financials
       ${where ? `${where} AND ${left}` : `WHERE ${left}`}
       ORDER BY abnormal_diesel DESC, trip_date DESC`,
      values
    ).then((result) => result.rows);
  }

  if (kind === 'delivery-orders') {
    const { where, values } = buildDateWhere('issue_date', filters);
    return query(
      `SELECT *
       FROM delivery_order_progress
       ${where}
       ORDER BY issue_date DESC, do_number DESC`,
      values
    ).then((result) => result.rows);
  }

  if (kind === 'credit-notes') {
    const { where, values } = buildDateWhere('n.note_date', filters);
    return query(`SELECT n.note_no, n.kind, n.note_date, i.invoice_no, i.invoice_date, f.name AS factory_name, f.gstin, n.reason, n.taxable_amount, n.cgst, n.sgst, n.igst, n.total_amount
      FROM credit_notes n JOIN invoices i ON i.id = n.invoice_id JOIN factories f ON f.id = n.factory_id ${where} ORDER BY n.note_date DESC, n.created_at DESC`, values).then((r) => r.rows);
  }

  if (kind === 'payments') {
    const { where, values } = buildDateWhere('p.payment_date', filters);
    return query(
      `SELECT
        p.id,
        p.payment_date,
        p.payment_type,
        p.amount,
        p.mode,
        p.reference_no,
        p.notes,
        p.narration,
        f.name AS factory_name,
        dord.do_number,
        ba.account_name AS bank_account_name,
        ba.zoho_account_name,
        ba.tally_ledger_name
       FROM payments p
       JOIN factories f ON f.id = p.factory_id
       LEFT JOIN delivery_orders dord ON dord.id = p.delivery_order_id
       LEFT JOIN bank_accounts ba ON ba.id = p.bank_account_id
       ${where}
       ORDER BY p.payment_date DESC, p.created_at DESC`,
      values
    ).then((result) => result.rows);
  }

  if (kind === 'salary-payments') {
    const { where, values } = buildDateWhere('p.payment_date', filters);
    return query(
      `SELECT
        p.id,
        p.payment_date,
        p.amount,
        p.reference_no,
        p.narration,
        p.notes,
        d.name AS driver_name,
        d.salary AS driver_salary
       FROM driver_salary_payments p
       JOIN drivers d ON d.id = p.driver_id
       ${where}
       ORDER BY p.payment_date DESC, p.created_at DESC`,
      values
    ).then((result) => result.rows);
  }

  if (kind === 'bank-transactions') {
    const { where, values } = buildDateWhere('t.entry_date', filters);
    return query(
      `SELECT
        t.id,
        t.entry_date,
        t.value_date,
        t.direction,
        t.amount,
        t.narration,
        t.reference_no,
        t.balance_after,
        t.source_type,
        a.account_name,
        a.bank_name,
        a.zoho_account_name,
        a.tally_ledger_name
       FROM bank_transactions t
       JOIN bank_accounts a ON a.id = t.bank_account_id
       ${where}
       ORDER BY t.entry_date DESC, t.created_at DESC`,
      values
    ).then((result) => result.rows);
  }

  if (kind === 'bank-accounts') {
    return query(
      `SELECT
        bank_account_id AS id,
        account_name,
        bank_name,
        account_holder_name,
        account_number_last4,
        ifsc_code,
        opening_balance,
        current_balance,
        zoho_account_name,
        tally_ledger_name
       FROM bank_account_balances
       ORDER BY account_name, bank_name`
    ).then((result) => result.rows);
  }

  if (kind === 'bank-loans') {
    const { where, values } = buildDateWhere('COALESCE(next_installment_due, next_due_date)', filters);
    return query(
      `SELECT *
       FROM loan_schedule_status
       ${where}
       ORDER BY next_installment_due NULLS LAST, lender_name, loan_name`,
      values
    ).then((result) => result.rows);
  }

  if (kind === 'loan-installments') {
    const { where, values } = buildDateWhere('due_date', filters);
    return query(`SELECT id, due_date, amount, principal_part, status, paid_on, notes, loan_name, lender_name, narration, tally_ledger_name, account_name FROM loan_installment_list ${where} ORDER BY due_date, loan_name`, values).then((result) => result.rows);
  }

  if (kind === 'compliance-reminders') {
    const { where, values } = buildDateWhere('due_date', filters);
    return query(
      `SELECT *
       FROM compliance_reminders
       ${where}
       ORDER BY due_date ASC, vehicle_no`,
      values
    ).then((result) => result.rows);
  }

  if (kind === 'vehicles') {
    return query(
      `SELECT vehicle_no, ownership, owner_name, chassis_last5, status, is_active
       FROM vehicles
       ORDER BY vehicle_no`
    ).then((result) => result.rows);
  }

  const plain = {
    challans: ['offence_date', "SELECT c.challan_no, v.vehicle_no, c.offence_date, c.offence, c.location, c.amount, c.status, c.paid_on, c.paid_amount, c.payment_ref, d.name AS driver_name, c.recover_from_driver FROM traffic_challans c JOIN vehicles v ON v.id = c.vehicle_id LEFT JOIN drivers d ON d.id = c.driver_id"],
    workshop: ['opened_on', 'SELECT v.vehicle_no, j.opened_on, j.closed_on, j.category, j.description, j.vendor, j.bill_no, j.odometer_km, j.parts_cost, j.labour_cost, j.total_cost, j.next_due_date FROM maintenance_jobs j JOIN vehicles v ON v.id = j.vehicle_id'],
    invoices: ['invoice_date', "SELECT invoice_no, invoice_date, due_date, factory_name, buyer->>'gstin' AS gstin, status, gst_mode, gst_rate, taxable_amount, cgst, sgst, igst, total_amount, credited_amount, paid_amount, balance, payment_status FROM invoice_status"],
    'invoice-lines': ['invoice_date', 'SELECT i.invoice_no, i.invoice_date, i.status, i.factory_name, l.line_no, l.trip_date, l.lr_number, l.vehicle_no, l.from_name, l.to_name, l.tons, l.rate_per_ton, l.amount FROM invoice_lines l JOIN invoice_status i ON i.id = l.invoice_id'],
    'party-ledger': [null, 'SELECT factory_name, freight_billing, gst_billing, credit_notes, shortage_deductions, tds_deductions, payments_received, pending_balance, uninvoiced_freight, overdue_amount FROM party_ledger ORDER BY factory_name'],
    'supplier-ledger': [null, 'SELECT name, kind, phone, gstin, opening_balance, bills, paid, discounts, balance, litres FROM supplier_ledger ORDER BY name'],
    'supplier-entries': ['entry_date', 'SELECT e.entry_date, s.name AS supplier, e.kind, e.item, e.bill_no, v.vehicle_no, t.lr_number, e.litres, e.amount, e.reference_no, e.notes FROM supplier_entries e JOIN suppliers s ON s.id = e.supplier_id LEFT JOIN vehicles v ON v.id = e.vehicle_id LEFT JOIN trips t ON t.id = e.trip_id'],
    tolls: ['paid_at::date', 'SELECT c.paid_at::date AS date, to_char(c.paid_at, \'HH24:MI\') AS time, v.vehicle_no, c.plaza, c.amount, t.lr_number, c.reference_no FROM toll_charges c JOIN vehicles v ON v.id = c.vehicle_id LEFT JOIN trips t ON t.id = c.trip_id'],
    'hire-ledger': [null, 'SELECT owner_name, owner_phone, trips, hire_total, paid, tds, deducted, balance FROM hire_ledger ORDER BY owner_name'],
    'driver-cash': [null, 'SELECT driver_name, phone, advances_given, cash_returned, trip_spend, challan_recovery, balance FROM driver_cash WHERE advances_given <> 0 OR balance <> 0 ORDER BY driver_name']
  }[kind];
  if (plain) {
    const [dateColumn, sql] = plain;
    if (!dateColumn) return (await query(sql)).rows;
    const { where, values } = buildDateWhere(dateColumn, filters);
    return (await query(`${sql} ${where} ORDER BY ${dateColumn} DESC`, values)).rows;
  }

  throw new ApiError(400, `Unsupported export kind: ${kind}`);
}
