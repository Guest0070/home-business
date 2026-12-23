import { ApiError } from '../utils/apiError.js';

const sources = { payment: 'payment', installment: 'loan' };

/** Writes the bank book entry that belongs to a payment, salary, advance, and so on. */
export async function postBankEntry(client, { kind, id, accountId, date, direction, amount, narration, reference, userId }) {
  if (!accountId || !(Number(amount) > 0)) return;
  const account = await client.query('SELECT 1 FROM bank_accounts WHERE id = $1 AND is_active', [accountId]);
  if (!account.rows[0]) throw new ApiError(400, 'That bank account was not found');
  await client.query(
    `INSERT INTO bank_transactions (bank_account_id, entry_date, direction, amount, narration, reference_no, source_type, payment_id, link_kind, link_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [accountId, date, direction, amount, narration, reference || null, sources[kind] || 'expense', kind === 'payment' ? id : null, kind, id, userId]
  );
}

/** Takes it out again. An entry already matched to a bank statement stays, because the money did move. */
export async function removeBankEntry(client, kind, id) {
  await client.query('DELETE FROM bank_transactions WHERE link_kind = $1 AND link_id = $2 AND matched_at IS NULL', [kind, id]);
  await client.query('UPDATE bank_transactions SET link_kind = NULL, link_id = NULL, payment_id = NULL WHERE link_kind = $1 AND link_id = $2', [kind, id]);
}
