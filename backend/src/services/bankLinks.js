import { can } from '../config/permissions.js';
import { ApiError } from '../utils/apiError.js';

const sources = { payment: 'payment', installment: 'loan' };

/** Writes the bank book entry that belongs to a payment, salary, advance, and so on. */
export async function postBankEntry(client, { kind, id, accountId, date, direction, amount, narration, reference, userId }) {
  if (!accountId || !(Number(amount) > 0)) return;
  const account = await client.query('SELECT 1 FROM bank_accounts WHERE id = $1 AND is_active', [accountId]);
  if (!account.rows[0]) throw new ApiError(400, 'That bank account was not found');
  // The statement may have been imported before this was typed in. That line is this money, so link it instead of counting it twice.
  const already = await client.query(
    `UPDATE bank_transactions SET link_kind = $1, link_id = $2, payment_id = $3 WHERE id = (
       SELECT id FROM bank_transactions WHERE bank_account_id = $4 AND direction = $5 AND amount = $6 AND matched_at IS NOT NULL AND link_kind IS NULL
         AND ABS(entry_date - $7::date) <= 5
       ORDER BY ($8::text IS NOT NULL AND POSITION(LOWER($8) IN LOWER(CONCAT_WS(' ', reference_no, narration))) > 0) DESC, ABS(entry_date - $7::date), created_at LIMIT 1 FOR UPDATE)
     RETURNING id`,
    [kind, id, kind === 'payment' ? id : null, accountId, direction, amount, date, reference || null]
  );
  if (already.rows[0]) return;
  await client.query(
    `INSERT INTO bank_transactions (bank_account_id, entry_date, direction, amount, narration, reference_no, source_type, payment_id, link_kind, link_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [accountId, date, direction, amount, narration, reference || null, sources[kind] || 'expense', kind === 'payment' ? id : null, kind, id, userId]
  );
}

/** A record that is in the bank book may only be undone by someone who may change the bank book. */
export async function assertMayUnlink(client, user, kind, id) {
  if (can(user, 'bank.write')) return;
  const linked = await client.query('SELECT 1 FROM bank_transactions WHERE link_kind = $1 AND link_id = $2', [kind, id]);
  if (linked.rows[0]) throw new ApiError(403, 'This was paid from a bank account. Ask someone who handles the bank book to change it.');
}

/** Takes it out again. An entry already matched to a bank statement stays, because the money did move. */
export async function removeBankEntry(client, kind, id) {
  await client.query('DELETE FROM bank_transactions WHERE link_kind = $1 AND link_id = $2 AND matched_at IS NULL', [kind, id]);
  await client.query('UPDATE bank_transactions SET link_kind = NULL, link_id = NULL, payment_id = NULL WHERE link_kind = $1 AND link_id = $2', [kind, id]);
}
