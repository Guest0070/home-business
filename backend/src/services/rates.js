import { toPaisa } from '../utils/money.js';

/** The agreed rate for a mine and party on a date. With a diesel rule, it moves with the diesel price of that day. */
export async function rateFor(client, mineId, factoryId, date) {
  if (!mineId || !factoryId) return null;
  const row = (await client.query('SELECT * FROM freight_rates WHERE mine_id = $1 AND factory_id = $2 AND from_date <= $3 ORDER BY from_date DESC LIMIT 1', [mineId, factoryId, date])).rows[0];
  if (!row) return null;
  if (!row.base_diesel) return { ...row, base: Number(row.rate), rate: Number(row.rate) };
  const diesel = (await client.query('SELECT price, price_on FROM diesel_prices WHERE price_on <= $1 ORDER BY price_on DESC LIMIT 1', [date])).rows[0];
  if (!diesel) return { ...row, base: Number(row.rate), rate: Number(row.rate) };
  const change = (Number(diesel.price) - Number(row.base_diesel)) / Number(row.base_diesel);
  return { ...row, base: Number(row.rate), diesel_price: Number(diesel.price), diesel_on: diesel.price_on, rate: toPaisa(Number(row.rate) * (1 + change * Number(row.diesel_share) / 100)) };
}
