import { today } from '../config/env.js';

const papers = { insurance: 'Insurance', fitness: 'Fitness certificate', all_india_permit: 'National permit', pollution_certificate: 'PUC' };
export const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const nice = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Whole days the last trips on this route took to arrive. Without any, about 300 km a day. */
export async function tripDays(client, { mineId, factoryId, km }) {
  const past = mineId && factoryId ? (await client.query(
    `SELECT CEIL(AVG(d))::INT AS days, COUNT(*)::INT AS n FROM (SELECT GREATEST(delivered_at::date - trip_date, 0) AS d FROM trips
       WHERE mine_id = $1 AND factory_id = $2 AND delivered_at IS NOT NULL AND status <> 'cancelled' ORDER BY trip_date DESC LIMIT 20) x`, [mineId, factoryId])).rows[0] : null;
  if (past?.n) return Math.min(past.days, 15);
  return Math.min(Math.ceil(Number(km || 0) / 300), 15);
}

/** Papers and licences that end before `until`, for several trucks and drivers at once. */
export async function papersEnding(client, vehicleIds, driverIds, until) {
  const trucks = await client.query(`SELECT vehicle_id, document_type, due_date FROM (SELECT DISTINCT ON (vehicle_id, document_type) vehicle_id, document_type, due_date FROM vehicle_compliance_items
      WHERE vehicle_id = ANY($1::uuid[]) AND document_type = ANY($2) AND status <> 'completed' ORDER BY vehicle_id, document_type, due_date DESC) x WHERE due_date < $3 ORDER BY due_date`, [vehicleIds, Object.keys(papers), until]);
  const drivers = await client.query('SELECT id, name, license_expiry FROM drivers WHERE id = ANY($1::uuid[]) AND license_expiry < $2', [driverIds, until]);
  const line = (date, what) => `${what} ${date < today() ? 'ended' : 'ends'} on ${nice(date)}`;
  return {
    truck: (id) => trucks.rows.filter((r) => r.vehicle_id === id).map((r) => line(r.due_date, papers[r.document_type])),
    driver: (id) => drivers.rows.filter((r) => r.id === id).map((r) => line(r.license_expiry, `${r.name}'s driving licence`))
  };
}

/** Brakes or tyres a driver reported and nobody answered. No reason gets past this. */
export async function openFault(client, vehicleId) {
  const row = (await client.query("SELECT faults FROM truck_checks WHERE vehicle_id = $1 AND status = 'open' AND faults && ARRAY['brakes', 'tyres'] ORDER BY checked_at DESC LIMIT 1", [vehicleId])).rows[0];
  return row ? [`The driver reported bad ${row.faults.filter((x) => ['brakes', 'tyres'].includes(x)).join(' and ')}. Answer his report under Workshop first`] : [];
}

/**
 * Everything that speaks against sending this truck and driver out now.
 * `stop` lines block the trip unless the owner or a manager gives a reason; `warn` lines are only shown.
 */
export async function checkReady(client, { vehicleId, driverId, mineId, factoryId, km, tons }) {
  const days = await tripDays(client, { mineId, factoryId, km });
  const until = addDays(today(), days * 2); // there and back
  const ending = await papersEnding(client, [vehicleId], driverId ? [driverId] : [], until);
  const truck = await client.query('SELECT capacity_tons, pending_challans, dispatch_compliance_status, dispatch_compliance_reason FROM vehicle_overview WHERE id = $1', [vehicleId]);
  const v = truck.rows[0] || {};
  const stop = [...ending.truck(vehicleId), ...(driverId ? ending.driver(driverId) : [])];
  // PUC and permit need two days in hand, as before
  if (v.dispatch_compliance_status === 'blocked' && !stop.some((s) => /^(PUC|National permit)/.test(s))) stop.push(v.dispatch_compliance_reason);
  const warn = [];
  if (Number(tons) > Number(v.capacity_tons) && Number(v.capacity_tons) > 0) warn.push(`${Number(tons)} t is more than this truck’s ${Number(v.capacity_tons)} t`);
  if (v.pending_challans > 0) warn.push(`${v.pending_challans} unpaid challan${v.pending_challans === 1 ? '' : 's'}`);
  return { until, days, hard: await openFault(client, vehicleId), stop, warn };
}
