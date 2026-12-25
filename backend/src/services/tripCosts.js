import { ApiError } from '../utils/apiError.js';
import { toPaisa } from '../utils/money.js';

/** The trip a truck was on that day: started by then, and not delivered before it. */
export async function tripOn(client, vehicleId, date) {
  return (await client.query(
    `SELECT id, status, lr_number, driver_id FROM trips WHERE vehicle_id = $1 AND status <> 'cancelled' AND trip_date <= $2::date
       AND COALESCE(delivered_at::date, CASE WHEN status IN ('planned', 'loading', 'in_transit') THEN CURRENT_DATE ELSE trip_date END) >= $2::date
     ORDER BY trip_date DESC, created_at DESC LIMIT 1`, [vehicleId, date])).rows[0] || null;
}

/**
 * Moves a trip's own cost figures up or down by a slip, so the slip and the trip never tell two stories.
 * Going down below zero means someone has since typed the cost by hand: then a person has to look.
 */
export async function addToTrip(client, tripId, changes) {
  await client.query('SELECT id FROM trips WHERE id = $1 FOR UPDATE', [tripId]);
  await client.query('INSERT INTO expenses (trip_id) VALUES ($1) ON CONFLICT (trip_id) DO NOTHING', [tripId]);
  const row = (await client.query('SELECT * FROM expenses WHERE trip_id = $1', [tripId])).rows[0];
  const next = Object.fromEntries(Object.entries(changes).filter(([, by]) => Number(by)).map(([key, by]) => [key, toPaisa(Number(row[key]) + Number(by))]));
  if (Object.values(next).some((value) => value < 0)) throw new ApiError(409, 'The trip’s costs were changed by hand after this slip and are now lower than it. Correct the trip’s costs first.');
  const keys = Object.keys(next);
  if (keys.length) await client.query(`UPDATE expenses SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE trip_id = $1`, [tripId, ...Object.values(next)]);
}
/** Which figures of a trip one slip fills. */
export const slipCosts = (slip, sign = 1) => (slip.item === 'diesel' ? { diesel_cost: sign * slip.amount, diesel_litres: sign * Number(slip.litres || 0) } : { other_expenses: sign * slip.amount });

const claimsOf = async (client, tripId) => (await client.query(`SELECT COALESCE(SUM(amount) FILTER (WHERE kind = 'toll'), 0) AS toll, COALESCE(SUM(amount) FILTER (WHERE kind = 'diesel'), 0) AS diesel_cost, COALESCE(SUM(litres) FILTER (WHERE kind = 'diesel'), 0) AS diesel_litres,
  COALESCE(SUM(amount) FILTER (WHERE kind NOT IN ('toll', 'diesel')), 0) AS other_expenses FROM expense_claims WHERE trip_id = $1 AND status = 'accepted'`, [tripId])).rows[0];
const tollSum = async (client, tripId) => Number((await client.query("SELECT COALESCE(SUM(amount), 0) AS s FROM toll_charges WHERE trip_id = $1 AND cost_on = 'trip'", [tripId])).rows[0].s);
/**
 * Runs a change to a trip's FASTag lines and keeps the trip's toll equal to their sum.
 * A toll someone typed by hand is never touched: it already covers those lines.
 */
export async function changeTolls(client, tripId, change) {
  await client.query('SELECT id FROM trips WHERE id = $1 FOR UPDATE', [tripId]);
  const typed = Number((await client.query('SELECT toll FROM expenses WHERE trip_id = $1', [tripId])).rows[0]?.toll || 0);
  // toll a driver paid in cash and the office accepted is in the figure too, and is neither typed nor FASTag
  const claimed = Number((await claimsOf(client, tripId)).toll);
  const before = toPaisa(await tollSum(client, tripId) + claimed);
  await change();
  const after = toPaisa(await tollSum(client, tripId) + claimed);
  if (typed !== before || before === after) return typed !== before;
  await client.query('INSERT INTO expenses (trip_id, toll) VALUES ($1, $2) ON CONFLICT (trip_id) DO UPDATE SET toll = EXCLUDED.toll, updated_at = NOW()', [tripId, after]);
  return false;
}

/** A cancelled trip counts nowhere, but the diesel and tolls were still paid. They move to the truck, whoever typed them. */
export async function releaseCosts(client, tripId) {
  await client.query('SELECT id FROM trips WHERE id = $1 FOR UPDATE', [tripId]);
  const slips = (await client.query('SELECT * FROM supplier_entries WHERE trip_id = $1', [tripId])).rows;
  const tolls = (await client.query("SELECT COALESCE(SUM(amount), 0) AS s FROM toll_charges WHERE trip_id = $1 AND cost_on = 'trip'", [tripId])).rows[0].s;
  if (!slips.length && !Number(tolls)) return;
  const has = (await client.query('SELECT * FROM expenses WHERE trip_id = $1', [tripId])).rows[0];
  const out = { toll: -Number(tolls), diesel_cost: 0, diesel_litres: 0, other_expenses: 0 };
  for (const slip of slips) for (const [key, by] of Object.entries(slipCosts(slip, -1))) out[key] += by;
  const claims = await claimsOf(client, tripId); // what the driver paid stays with the trip, in case it is opened again
  if (has) await addToTrip(client, tripId, Object.fromEntries(Object.entries(out).map(([key, by]) => [key, Math.max(by, -Math.max(Number(has[key]) - Number(claims[key]), 0))])));
  await client.query('UPDATE supplier_entries SET trip_id = NULL, on_trip = FALSE WHERE trip_id = $1', [tripId]);
  await client.query("UPDATE toll_charges SET trip_id = NULL, cost_on = 'truck' WHERE trip_id = $1", [tripId]);
}
