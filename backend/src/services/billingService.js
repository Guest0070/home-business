import { randomUUID } from 'node:crypto';
import { today } from '../config/env.js';
import { postBankEntry, removeBankEntry } from './bankLinks.js';
import { ApiError } from '../utils/apiError.js';
import { toPaisa } from '../utils/money.js';

const round = toPaisa;

/** Indian financial year of a date, as '26-27'. */
export function financialYear(date) {
  const [year, month] = date.split('-').map(Number);
  const start = month >= 4 ? year : year - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

/** One change to a party's account at a time. Always taken before its invoices, payments or trips are touched. */
const lockParty = (client, id) => client.query('SELECT id FROM factories WHERE id = $1 FOR NO KEY UPDATE', [id]);

/** Sets every unused rupee a party has paid against its oldest unpaid invoices. */
export async function settleOldestFirst(client, factoryId) {
  await lockParty(client, factoryId);
  const credits = (await client.query(
    `SELECT p.id, p.amount - COALESCE((SELECT SUM(amount) FROM payment_invoice_allocations WHERE payment_id = p.id), 0) AS free
     FROM payments p WHERE p.factory_id = $1 AND NOT p.from_old_books ORDER BY p.payment_date, p.created_at, p.id`, [factoryId])).rows.map((r) => ({ id: r.id, free: round(r.free) })).filter((r) => r.free > 0);
  const invoices = (await client.query(
    "SELECT id, balance FROM invoice_status WHERE factory_id = $1 AND status = 'issued' AND balance > 0 ORDER BY invoice_date, seq", [factoryId])).rows;
  for (const invoice of invoices) {
    let due = round(invoice.balance);
    while (due > 0 && credits.length) {
      const credit = credits[0];
      const amount = Math.min(due, credit.free);
      await client.query(
        'INSERT INTO payment_invoice_allocations (payment_id, invoice_id, amount) VALUES ($1,$2,$3) ON CONFLICT (payment_id, invoice_id) DO UPDATE SET amount = payment_invoice_allocations.amount + EXCLUDED.amount',
        [credit.id, invoice.id, amount]
      );
      due = round(due - amount);
      credit.free = round(credit.free - amount);
      if (credit.free <= 0) credits.shift();
    }
    if (!credits.length) break;
  }
}

export async function recordReceipt(client, input, userId) {
  let factoryId = input.factory_id;
  if (input.delivery_order_id) {
    const order = (await client.query('SELECT factory_id FROM delivery_orders WHERE id = $1', [input.delivery_order_id])).rows[0];
    if (!order) throw new ApiError(400, 'That delivery order was not found');
    if (factoryId && order.factory_id && factoryId !== order.factory_id) throw new ApiError(400, 'That D.O. belongs to a different party');
    factoryId = factoryId || order.factory_id;
  }
  const party = factoryId && (await client.query('SELECT id, name FROM factories WHERE id = $1 FOR NO KEY UPDATE', [factoryId])).rows[0];
  if (!party) throw new ApiError(400, 'Choose the party that paid');
  const parts = [['receipt', input.amount], ['tds', input.tds_amount], ['shortage_deduction', input.shortage_amount]].filter(([, amount]) => Number(amount) > 0);
  if (!parts.length) throw new ApiError(400, 'Enter the amount received');

  const group = randomUUID();
  const rows = [];
  for (const [type, amount] of parts) {
    rows.push((await client.query(
      `INSERT INTO payments (factory_id, delivery_order_id, bank_account_id, payment_date, amount, mode, reference_no, narration, notes, created_by, payment_type, group_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [party.id, input.delivery_order_id || null, type === 'receipt' ? input.bank_account_id || null : null, input.payment_date, amount,
        type === 'receipt' ? input.mode || 'bank' : type, type === 'receipt' ? input.reference_no || null : null, input.narration || null, input.notes || null, userId, type, group])).rows[0]);
  }
  const receipt = rows.find((r) => r.payment_type === 'receipt');
  if (receipt) {
    await postBankEntry(client, {
      kind: 'payment', id: receipt.id, accountId: receipt.bank_account_id, date: receipt.payment_date, direction: 'credit', amount: receipt.amount,
      narration: receipt.narration || `Received from ${party.name}`, reference: receipt.reference_no, userId
    });
  }

  // Invoices the user ticked come first; whatever is left settles the oldest.
  const pool = rows.map((r) => ({ id: r.id, free: round(r.amount) }));
  for (const wanted of input.allocations || []) {
    const invoice = (await client.query('SELECT invoice_no, factory_id, status, balance FROM invoice_status WHERE id = $1', [wanted.invoice_id])).rows[0];
    if (!invoice || invoice.factory_id !== party.id || invoice.status !== 'issued') throw new ApiError(400, 'One of the invoices does not belong to this party');
    let left = round(wanted.amount);
    if (left > round(invoice.balance)) throw new ApiError(400, `Invoice ${invoice.invoice_no} has only ${invoice.balance} left to pay`);
    for (const credit of pool) {
      const amount = Math.min(left, credit.free);
      if (amount <= 0) continue;
      await client.query('INSERT INTO payment_invoice_allocations (payment_id, invoice_id, amount) VALUES ($1,$2,$3)', [credit.id, wanted.invoice_id, amount]);
      credit.free = round(credit.free - amount);
      left = round(left - amount);
    }
    if (left > 0) throw new ApiError(400, 'The amounts set against invoices are more than the payment');
  }
  await settleOldestFirst(client, party.id);
  return receipt || rows[0];
}

export async function deleteReceipt(client, id) {
  const found = (await client.query('SELECT factory_id FROM payments WHERE id = $1', [id])).rows[0];
  if (found) await lockParty(client, found.factory_id);
  const payment = found && (await client.query('SELECT * FROM payments WHERE id = $1', [id])).rows[0];
  if (!payment) throw new ApiError(404, 'Payment not found');
  const rows = payment.group_id ? (await client.query('SELECT id FROM payments WHERE group_id = $1', [payment.group_id])).rows : [payment];
  for (const row of rows) {
    await removeBankEntry(client, 'payment', row.id);
    await client.query('DELETE FROM payments WHERE id = $1', [row.id]);
  }
  await settleOldestFirst(client, payment.factory_id);
  return { message: rows.length > 1 ? 'Payment and its deductions deleted' : 'Payment deleted' };
}

/** Lets money from before the upgrade pay off invoices after all, for a party that had really paid ahead. */
export async function releaseOldPayment(client, id) {
  const row = (await client.query('UPDATE payments SET from_old_books = FALSE WHERE id = $1 AND from_old_books RETURNING factory_id', [id])).rows[0];
  if (!row) throw new ApiError(409, 'This payment is already in use');
  await settleOldestFirst(client, row.factory_id);
  return { message: 'The payment now pays off the oldest invoices' };
}

export async function createInvoice(client, input, userId) {
  const company = (await client.query('SELECT * FROM company_settings')).rows[0];
  const party = (await client.query('SELECT * FROM factories WHERE id = $1', [input.factory_id])).rows[0];
  if (!party) throw new ApiError(400, 'Choose a party');
  await lockParty(client, party.id);
  await client.query('SELECT pg_advisory_xact_lock(724504)');

  const wanted = new Set(input.legs.map((l) => `${l.trip_id}:${l.leg}`));
  // Hold the trips still, so nobody changes a weight or rate while it is being billed.
  await client.query('SELECT id FROM trips WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [input.legs.map((l) => l.trip_id)]);
  const legs = (await client.query(
    `SELECT b.* FROM billable_legs b WHERE b.factory_id = $1 AND b.trip_id = ANY($2::uuid[])
       AND NOT EXISTS (SELECT 1 FROM invoice_lines l WHERE l.trip_id = b.trip_id AND l.leg = b.leg AND l.is_active)
     ORDER BY b.trip_date, b.lr_number, b.leg`, [party.id, input.legs.map((l) => l.trip_id)])).rows.filter((l) => wanted.has(`${l.trip_id}:${l.leg}`));
  if (legs.length !== wanted.size) throw new ApiError(409, 'Some of these trips are already billed or have changed. Refresh and choose again.');
  const lastTrip = legs.reduce((max, l) => (l.trip_date > max ? l.trip_date : max), '');
  if (input.invoice_date < lastTrip) throw new ApiError(400, 'The invoice date is before one of its trips');

  const mode = input.gst_mode || company.gst_mode;
  const rate = mode === 'none' ? 0 : Number(input.gst_rate ?? company.gst_rate);
  const sellerState = company.gstin?.slice(0, 2) || company.state_code;
  const buyerState = party.gstin?.slice(0, 2) || party.state_code;
  if (mode === 'forward') {
    if (!company.gstin) throw new ApiError(400, 'Add your GSTIN in Settings before charging GST');
    if (!buyerState) throw new ApiError(400, `Add a GSTIN or state code for ${party.name}, so the right GST is charged`);
  }
  const taxable = round(legs.reduce((sum, l) => sum + Number(l.amount), 0));
  const charged = mode === 'forward';
  const local = sellerState === buyerState;
  const half = charged && local ? round(taxable * rate / 200) : 0;
  const igst = charged && !local ? round(taxable * rate / 100) : 0;

  const fy = financialYear(input.invoice_date);
  // Someone who moves here in the middle of a year goes on from his own last number.
  const start = company.invoice_start_fy === fy ? Number(company.invoice_start || 1) : 1;
  const seq = Math.max(start, (await client.query('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM invoices WHERE fy = $1', [fy])).rows[0].n);
  const invoiceNo = `${company.invoice_prefix}/${fy}/${String(seq).padStart(4, '0')}`;
  const days = input.credit_days ?? party.credit_days ?? company.credit_days;
  const seller = {
    name: company.company_name, address: company.address, phone: company.phone, email: company.email, gstin: company.gstin, pan: company.pan,
    state_code: sellerState, sac_code: company.sac_code, footer: company.invoice_footer
  };
  const buyer = { name: party.name, address: party.address, phone: party.phone, gstin: party.gstin, state_code: buyerState };
  const invoice = (await client.query(
    `INSERT INTO invoices (invoice_no, fy, seq, factory_id, invoice_date, due_date, gst_mode, gst_rate, taxable_amount, cgst, sgst, igst, total_amount, seller, buyer, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$5::date + $6::int,$7,$8,$9,$10,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
    [invoiceNo, fy, seq, party.id, input.invoice_date, days, mode, rate, taxable, half, igst, round(taxable + half * 2 + igst), seller, buyer, input.notes || null, userId])).rows[0];
  for (const [index, l] of legs.entries()) {
    await client.query(
      `INSERT INTO invoice_lines (invoice_id, trip_id, leg, line_no, trip_date, lr_number, vehicle_no, from_name, to_name, tons, rate_per_ton, amount)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [invoice.id, l.trip_id, l.leg, index + 1, l.trip_date, l.lr_number, l.vehicle_no, l.from_name, l.to_name, l.tons, l.rate_per_ton, l.amount]);
  }
  await settleOldestFirst(client, party.id);
  return invoice;
}

export async function cancelInvoice(client, id, reason) {
  const found = (await client.query('SELECT factory_id FROM invoices WHERE id = $1', [id])).rows[0];
  if (!found) throw new ApiError(404, 'Invoice not found');
  await lockParty(client, found.factory_id);
  if ((await client.query('SELECT 1 FROM credit_notes WHERE invoice_id = $1 LIMIT 1', [id])).rows[0]) throw new ApiError(409, 'A credit or debit note was made for this invoice, so it can no longer be cancelled. Correct it with another note.');
  const row = (await client.query("UPDATE invoices SET status = 'cancelled', cancel_reason = $1 WHERE id = $2 AND status = 'issued' RETURNING *", [reason, id])).rows[0];
  if (!row) throw new ApiError(409, 'That invoice is already cancelled');
  await client.query('UPDATE invoice_lines SET is_active = FALSE WHERE invoice_id = $1', [id]);
  await client.query('DELETE FROM payment_invoice_allocations WHERE invoice_id = $1', [id]);
  await settleOldestFirst(client, row.factory_id);
  return row;
}

/** Corrects a bill the party has already booked: a credit note takes money off it, a debit note adds to it. The bill itself stays as it was. */
export async function createNote(client, invoiceId, input, userId) {
  const found = (await client.query('SELECT factory_id FROM invoices WHERE id = $1', [invoiceId])).rows[0];
  if (!found) throw new ApiError(404, 'Invoice not found');
  await lockParty(client, found.factory_id);
  await client.query('SELECT pg_advisory_xact_lock(724505)');
  const invoice = (await client.query('SELECT * FROM invoice_status WHERE id = $1', [invoiceId])).rows[0];
  if (invoice.status !== 'issued') throw new ApiError(409, 'That invoice is cancelled');
  if (input.note_date < invoice.invoice_date) throw new ApiError(400, 'The note is dated before its invoice');
  if (input.note_date > today()) throw new ApiError(400, 'The note date is in the future');
  const taxable = round(input.amount);
  const used = (await client.query("SELECT COALESCE(SUM(s * taxable_amount), 0) AS n, COALESCE(SUM(s * cgst), 0) AS half, COALESCE(SUM(s * igst), 0) AS igst FROM (SELECT *, CASE WHEN kind = 'credit' THEN 1 ELSE -1 END AS s FROM credit_notes WHERE invoice_id = $1) x", [invoiceId])).rows[0];
  if (input.kind === 'credit' && taxable > round(invoice.taxable_amount - used.n)) throw new ApiError(400, `Only ₹${round(invoice.taxable_amount - used.n).toLocaleString('en-IN')} before tax is left on this invoice`);
  // the note carries GST the same way its invoice did
  const local = Number(invoice.cgst) > 0; const across = Number(invoice.igst) > 0;
  // many small notes must not give back more GST than was charged, and the last one gives back exactly the rest
  const tax = (on, rate, left) => { if (!on) return 0; const exact = round(taxable * rate); return input.kind === 'debit' ? exact : taxable === round(invoice.taxable_amount - used.n) ? round(left) : Math.min(exact, round(left)); };
  const half = tax(local, invoice.gst_rate / 200, invoice.cgst - used.half);
  const igst = tax(across, invoice.gst_rate / 100, invoice.igst - used.igst);
  const fy = financialYear(input.note_date);
  const seq = (await client.query('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM credit_notes WHERE fy = $1 AND kind = $2', [fy, input.kind])).rows[0].n;
  const note = (await client.query(
    `INSERT INTO credit_notes (kind, note_no, fy, seq, invoice_id, factory_id, note_date, reason, taxable_amount, cgst, sgst, igst, total_amount, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$12,$13) RETURNING *`,
    [input.kind, `${input.kind === 'credit' ? 'CN' : 'DN'}/${fy}/${String(seq).padStart(4, '0')}`, fy, seq, invoiceId, invoice.factory_id, input.note_date, input.reason, taxable, half, igst, round(taxable + half * 2 + igst), userId])).rows[0];
  // money already set against the invoice may now be more than it is worth: the newest part is freed for other bills
  let over = -round((await client.query('SELECT balance FROM invoice_status WHERE id = $1', [invoiceId])).rows[0].balance);
  for (const a of over > 0 ? (await client.query('SELECT a.payment_id, a.amount FROM payment_invoice_allocations a JOIN payments p ON p.id = a.payment_id WHERE a.invoice_id = $1 ORDER BY p.payment_date DESC, p.created_at DESC', [invoiceId])).rows : []) {
    const cut = Math.min(over, round(a.amount));
    if (cut === round(a.amount)) await client.query('DELETE FROM payment_invoice_allocations WHERE payment_id = $1 AND invoice_id = $2', [a.payment_id, invoiceId]);
    else await client.query('UPDATE payment_invoice_allocations SET amount = amount - $1 WHERE payment_id = $2 AND invoice_id = $3', [cut, a.payment_id, invoiceId]);
    over = round(over - cut);
    if (over <= 0) break;
  }
  await settleOldestFirst(client, invoice.factory_id);
  return note;
}
