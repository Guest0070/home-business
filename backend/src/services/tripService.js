import { today } from '../config/env.js';
import { ApiError } from '../utils/apiError.js';
import { checkReady, openFault } from './readiness.js';
import { rateFor } from './rates.js';
import { recordDriverStatus, syncAssignments } from './driverStatus.js';
import { releaseCosts } from './tripCosts.js';

const given = (value) => value !== undefined && value !== null && String(value).trim() !== '';
const active = ['loading', 'in_transit'];

export const nextStatuses = {
  planned: ['loading', 'in_transit', 'cancelled'],
  loading: ['in_transit', 'planned', 'cancelled'],
  in_transit: ['delivered', 'loading', 'cancelled'],
  delivered: ['closed', 'in_transit', 'cancelled'],
  closed: ['delivered'],
  cancelled: ['planned']
};

async function nextLrNumber(client, tripDate) {
  await client.query('SELECT pg_advisory_xact_lock(724503)');
  const stem = `LR-${tripDate.replaceAll('-', '')}-`;
  const last = await client.query(
    "SELECT MAX(SUBSTRING(lr_number FROM LENGTH($1) + 1)::INT) AS n FROM trips WHERE lr_number LIKE $1 || '%' AND SUBSTRING(lr_number FROM LENGTH($1) + 1) ~ '^[0-9]{1,8}$'", [stem]
  );
  return `${stem}${String((last.rows[0].n || 0) + 1).padStart(4, '0')}`;
}

async function byIdOrName(client, table, id, name, label) {
  if (given(id)) {
    const row = (await client.query(`SELECT id, name FROM ${table} WHERE id = $1`, [id])).rows[0];
    if (!row) throw new ApiError(400, `${label} was not found`);
    return row;
  }
  if (given(name)) {
    const row = (await client.query(`SELECT id, name FROM ${table} WHERE LOWER(name) = LOWER($1)`, [name.trim()])).rows[0];
    if (!row) throw new ApiError(400, `${label} ${name} was not found`);
    return row;
  }
  return null;
}

async function resolveVehicle(client, input) {
  const id = given(input.vehicle_id) ? input.vehicle_id
    : (await client.query("SELECT id FROM vehicles WHERE UPPER(REGEXP_REPLACE(vehicle_no, '[[:space:]-]', '', 'g')) = $1 ORDER BY UPPER(vehicle_no) = UPPER($2) DESC LIMIT 1", [String(input.vehicle_no || '').toUpperCase().replace(/[\s-]/g, ''), String(input.vehicle_no || '').trim()])).rows[0]?.id;
  const row = id && (await client.query('SELECT * FROM vehicle_overview WHERE id = $1', [id])).rows[0];
  if (!row) throw new ApiError(400, given(input.vehicle_no) ? `Truck ${input.vehicle_no} was not found` : 'Choose a truck');
  return row;
}

async function resolveDriver(client, input, old) {
  // A trip keeps the driver it had, even after he was archived or shares his name with someone.
  if (old && (given(input.driver_id) ? input.driver_id === old.driver_id : String(input.driver_name || '').trim().toLowerCase() === (old.driver_name || '').toLowerCase())) {
    return { id: old.driver_id, name: old.driver_name };
  }
  if (given(input.driver_id)) {
    const row = (await client.query('SELECT id, name, status FROM drivers WHERE id = $1 AND is_active', [input.driver_id])).rows[0];
    if (!row) throw new ApiError(400, 'That driver was not found');
    return row;
  }
  const name = String(input.driver_name || '').trim();
  if (!name) throw new ApiError(400, 'Choose a driver');
  const matches = (await client.query('SELECT id, name, status FROM drivers WHERE LOWER(name) = LOWER($1) AND is_active', [name])).rows;
  if (matches.length > 1) throw new ApiError(400, `There are ${matches.length} drivers called ${name}. Pick the right one from the list.`);
  if (matches[0]) return matches[0];
  const created = (await client.query('INSERT INTO drivers (name) VALUES ($1) RETURNING id, name, status', [name])).rows[0];
  await recordDriverStatus(client, { driverId: created.id, status: 'available' });
  return created;
}

/** Checks that only matter when a truck is about to move, not when old paperwork is typed in. */
async function assertCanMove(client, trip, vehicle, override = {}) {
  // Two people starting the same truck or driver at the same moment: the second one waits here, then sees the clash.
  await client.query('SELECT id FROM vehicles WHERE id = $1 FOR NO KEY UPDATE', [vehicle.id]);
  await client.query('SELECT id FROM drivers WHERE id = $1 FOR NO KEY UPDATE', [trip.driver_id]);
  if (!vehicle.is_active) throw new ApiError(409, `${vehicle.vehicle_no} is archived`);
  if (vehicle.status === 'repair') throw new ApiError(409, `${vehicle.vehicle_no} is in the workshop`);
  const clash = (await client.query(
    `SELECT t.lr_number, t.vehicle_id, t.driver_name FROM trips t
     WHERE t.id IS DISTINCT FROM $1 AND t.status IN ('loading', 'in_transit') AND (t.vehicle_id = $2 OR t.driver_id = $3) LIMIT 1`,
    [trip.id || null, vehicle.id, trip.driver_id]
  )).rows[0];
  if (clash) {
    const who = clash.vehicle_id === vehicle.id ? vehicle.vehicle_no : clash.driver_name;
    throw new ApiError(409, `${who} is still on trip ${clash.lr_number || ''}. Mark that one delivered first.`);
  }
  const driver = (await client.query('SELECT name, status, vacation_from, vacation_to, license_expiry FROM drivers WHERE id = $1', [trip.driver_id])).rows[0];
  if (driver?.status === 'inactive') throw new ApiError(409, `${driver.name} is marked inactive`);
  if (driver?.vacation_from <= today() && driver?.vacation_to >= today()) throw new ApiError(409, `${driver.name} is on leave until ${driver.vacation_to}`);
  const ready = await checkReady(client, { vehicleId: vehicle.id, driverId: trip.driver_id, mineId: trip.mine_id, factoryId: trip.factory_id, km: trip.distance_km });
  if (ready.hard.length) throw new ApiError(409, `${vehicle.vehicle_no} cannot start: ${ready.hard.join('. ')}`);
  if (!ready.stop.length) return null;
  const why = `${vehicle.vehicle_no} cannot start: ${ready.stop.join('. ')}. The trip should be back by ${ready.until}.`;
  if (!override.reason) throw new ApiError(409, why, { notReady: ready.stop });
  if (!override.allowed) throw new ApiError(403, `${why} Only the owner or a manager can allow it.`);
  return `${override.reason} (${ready.stop.join('; ')})`;
}

const expenseNumbers = ['diesel_litres', 'diesel_cost', 'driver_allowance', 'toll', 'other_expenses', 'hire_charges'];
const expenseFlags = ['diesel_by_driver', 'toll_by_driver'];

export async function saveExpenses(client, tripId, input = {}) {
  await client.query('SELECT id FROM trips WHERE id = $1 FOR UPDATE', [tripId]); // two people adding costs at once must not undo each other
  const row = (await client.query('SELECT * FROM expenses WHERE trip_id = $1', [tripId])).rows[0];
  const values = [
    ...expenseNumbers.map((key) => (given(input[key]) ? Number(input[key]) : Number(row?.[key] || 0))),
    ...expenseFlags.map((key) => (typeof input[key] === 'boolean' ? input[key] : Boolean(row?.[key])))
  ];
  const columns = [...expenseNumbers, ...expenseFlags];
  await client.query(
    `INSERT INTO expenses (trip_id, ${columns.join(', ')}) VALUES ($1, ${columns.map((_, i) => `$${i + 2}`).join(', ')})
     ON CONFLICT (trip_id) DO UPDATE SET ${columns.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}, updated_at = NOW()`,
    [tripId, ...values]
  );
}

export const getTripRow = async (client, id) => (await client.query('SELECT * FROM trip_financials WHERE id = $1', [id])).rows[0];

/**
 * Creates a trip, or changes the one in `existingId`.
 * With `partial`, anything left out keeps its old value (used by Excel updates);
 * otherwise the form is the whole truth and a blank clears the field.
 */
export async function saveTrip(client, input, userId, { existingId = null, partial = false, canApprove = false } = {}) {
  const old = existingId ? (await client.query('SELECT * FROM trips WHERE id = $1 FOR UPDATE', [existingId])).rows[0] : null;
  if (existingId && !old) throw new ApiError(404, 'Trip not found');
  if (old && ['closed', 'cancelled'].includes(old.status)) throw new ApiError(409, `Trip ${old.lr_number || ''} is ${old.status}. Reopen it before changing it.`);
  if (old && input.updated_at) {
    const now = (await getTripRow(client, old.id)).updated_at;
    if (new Date(input.updated_at).getTime() !== now.getTime()) throw new ApiError(409, 'Someone else changed this trip while you had it open. Close this form, look at the trip again, then make your change.');
  }
  const pick = (key) => (given(input[key]) ? input[key] : (old && (partial || input[key] === undefined) ? old[key] : null));

  const vehicle = given(input.vehicle_id) || given(input.vehicle_no) || !old ? await resolveVehicle(client, input) : await resolveVehicle(client, { vehicle_id: old.vehicle_id });
  const driver = given(input.driver_id) || given(input.driver_name) || !old ? await resolveDriver(client, input, old) : { id: old.driver_id, name: old.driver_name };

  let order = null;
  const orderId = given(input.do_number) ? null : pick('delivery_order_id');
  if (orderId || given(input.do_number)) {
    order = (await client.query(
      orderId ? 'SELECT * FROM delivery_orders WHERE id = $1' : 'SELECT * FROM delivery_orders WHERE LOWER(do_number) = LOWER($1)', [orderId || input.do_number.trim()]
    )).rows[0];
    if (!order) throw new ApiError(400, 'That delivery order was not found');
    if (order.status === 'cancelled' && order.id !== old?.delivery_order_id) throw new ApiError(400, `D.O. ${order.do_number} is cancelled`);
  }
  // A D.O. sets the mine and party when it is chosen. Changing the D.O. later must not move the freight of trips already made on it.
  const same = order && order.id === old?.delivery_order_id;
  const fromOrder = (key) => order?.[key] && ((same && old[key]) || order[key]);
  const mine = await byIdOrName(client, 'mines', fromOrder('mine_id') || (given(input.mine_name) ? null : pick('mine_id')), input.mine_name, 'Mine');
  const party = await byIdOrName(client, 'factories', fromOrder('factory_id') || (given(input.factory_name) ? null : pick('factory_id')), input.factory_name, 'Party');
  const route = mine && party ? (await client.query('SELECT * FROM routes WHERE mine_id = $1 AND factory_id = $2', [mine.id, party.id])).rows[0] : null;
  const sameRoute = old && old.mine_id === (mine?.id ?? null) && old.factory_id === (party?.id ?? null);

  let returnParty = null;
  if (given(input.return_party_id)) returnParty = await byIdOrName(client, 'factories', input.return_party_id, null, 'Return party');
  else if (given(input.return_party_name)) {
    returnParty = (await client.query('SELECT id, name FROM factories WHERE LOWER(name) = LOWER($1)', [input.return_party_name.trim()])).rows[0]
      || (await client.query('INSERT INTO factories (name) VALUES ($1) RETURNING id, name', [input.return_party_name.trim()])).rows[0];
  } else if (old && (partial || (input.return_party_id === undefined && input.return_party_name === undefined)) && old.return_party_id) {
    returnParty = { id: old.return_party_id, name: old.return_party_name };
  }

  const tripDate = pick('trip_date');
  if (!tripDate) throw new ApiError(400, 'Enter the trip date');
  const listed = sameRoute ? null : (await rateFor(client, mine?.id, party?.id, tripDate))?.rate;
  // Someone who cannot see rates moved the trip to another route: the old route's rate must not go along if this one has its own.
  const rerouted = old && !sameRoute && input.rate_per_ton === undefined ? order?.rate_per_ton ?? listed : null;
  const status = old ? old.status : (input.status || (tripDate < today() ? 'delivered' : 'planned'));
  const row = {
    trip_date: tripDate,
    lr_number: given(input.lr_number) ? String(input.lr_number).trim() : old?.lr_number || await nextLrNumber(client, tripDate),
    vehicle_id: vehicle.id, driver_id: driver.id, driver_name: driver.name,
    mine_id: mine?.id || null, factory_id: party?.id || null, delivery_order_id: order?.id || null,
    route_id: route?.id || (sameRoute ? old.route_id : null),
    distance_km: given(input.distance_km) ? input.distance_km : (sameRoute && old.distance_km) || route?.distance_km || null,
    weight_tons: pick('weight_tons'),
    rate_per_ton: given(input.rate_per_ton) ? input.rate_per_ton : (rerouted ?? pick('rate_per_ton') ?? order?.rate_per_ton ?? listed ?? null),
    received_tons: pick('received_tons'),
    return_party_id: returnParty?.id || null, return_party_name: returnParty?.name || null,
    return_from_name: pick('return_from_name'), return_to_name: pick('return_to_name'),
    return_weight_tons: pick('return_weight_tons'), return_rate_per_ton: pick('return_rate_per_ton'), return_notes: pick('return_notes'),
    notes: pick('notes'), goods: pick('goods'), eway_bill_no: pick('eway_bill_no'), eway_valid_until: pick('eway_valid_until')
  };
  if (Number(row.return_weight_tons) * Number(row.return_rate_per_ton) > 0 && !row.return_party_id) {
    throw new ApiError(400, 'Choose who pays for the return load, so it reaches their account');
  }

  let id = old?.id;
  const override = { reason: given(input.start_reason) ? String(input.start_reason).trim() : null, allowed: canApprove };
  if (old) {
    const moved = active.includes(status) && (old.vehicle_id !== row.vehicle_id || old.driver_id !== row.driver_id);
    if (moved) {
      const allowed = await assertCanMove(client, { ...row, id }, vehicle, override);
      if (allowed) Object.assign(row, { start_override: allowed, start_override_by: userId });
    }
    const keys = Object.keys(row);
    await client.query(`UPDATE trips SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}, updated_at = NOW() WHERE id = $${keys.length + 1}`, [...Object.values(row), id]);
  } else {
    if (!vehicle.is_active) throw new ApiError(409, `${vehicle.vehicle_no} is archived`);
    const allowed = active.includes(status) ? await assertCanMove(client, row, vehicle, override) : null;
    const full = {
      ...row, status, created_by: userId, start_override: allowed, start_override_by: allowed ? userId : null,
      loaded_at: status === 'in_transit' ? new Date() : null,
      delivered_at: status === 'delivered' ? `${tripDate}T12:00:00` : null
    };
    const keys = Object.keys(full);
    id = (await client.query(`INSERT INTO trips (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(full))).rows[0].id;
  }
  await saveExpenses(client, id, input.expense);
  await syncAssignments(client, { vehicleIds: [vehicle.id, old?.vehicle_id], driverIds: [driver.id, old?.driver_id] });
  return { action: old ? 'update' : 'create', trip: await getTripRow(client, id) };
}

export async function moveTrip(client, id, { status, weight_tons: weight, received_tons: received, reason, start_reason: startReason }, { canApprove = false, at = null, userId = null } = {}) {
  const trip = (await client.query('SELECT * FROM trips WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!trip) throw new ApiError(404, 'Trip not found');
  if (trip.status === status) return getTripRow(client, id);
  if (!nextStatuses[trip.status].includes(status)) throw new ApiError(409, `A ${trip.status.replace('_', ' ')} trip cannot be marked ${status.replace('_', ' ')}`);
  if (['closed', 'cancelled'].includes(trip.status) && !canApprove) throw new ApiError(403, 'Only the owner or a manager can reopen this trip');
  if (active.includes(status) && !active.includes(trip.status)) {
    const allowed = await assertCanMove(client, trip, await resolveVehicle(client, { vehicle_id: trip.vehicle_id }), { reason: startReason, allowed: canApprove });
    if (allowed) await client.query('UPDATE trips SET start_override = $1, start_override_by = $2 WHERE id = $3', [allowed, userId, id]);
  }
  // The driver checks his truck at the mine, after the trip was already marked as loading.
  if (trip.status === 'loading' && status === 'in_transit') {
    const fault = await openFault(client, trip.vehicle_id);
    if (fault.length) throw new ApiError(409, `This truck cannot leave: ${fault[0]}.`);
  }
  if (status === 'cancelled') {
    if (!given(reason)) throw new ApiError(400, 'Say why the trip is cancelled');
    const billed = await client.query('SELECT i.invoice_no FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.trip_id = $1 AND l.is_active', [id]);
    if (billed.rows[0]) throw new ApiError(409, `This trip is on invoice ${billed.rows[0].invoice_no}. Cancel the invoice first.`);
    const cut = await client.query("SELECT 1 FROM payments WHERE trip_id = $1 AND payment_type = 'shortage_deduction' LIMIT 1", [id]);
    if (cut.rows[0]) throw new ApiError(409, 'A shortage deduction is recorded for this trip. Delete it under Payments first.');
    await releaseCosts(client, id);
  }
  const newWeight = given(weight) ? Number(weight) : trip.weight_tons;
  if (status === 'closed' && !(Number(newWeight) > 0)) throw new ApiError(400, 'Enter the loaded weight before closing the trip');
  await client.query(
    `UPDATE trips SET status = $1::trip_status, weight_tons = $2, received_tons = COALESCE($3, received_tons),
      loaded_at = CASE WHEN $1::text = 'in_transit' THEN COALESCE(loaded_at, $6::timestamptz, NOW()) WHEN $1::text IN ('planned', 'loading') THEN NULL ELSE loaded_at END,
      delivered_at = CASE WHEN $1::text = 'delivered' THEN COALESCE(delivered_at, GREATEST(COALESCE($6::timestamptz, NOW()), loaded_at)) WHEN $1::text IN ('planned', 'loading', 'in_transit') THEN NULL ELSE delivered_at END,
      pod_received = CASE WHEN $1::text IN ('planned', 'loading', 'in_transit') THEN FALSE ELSE pod_received END,
      closed_at = CASE WHEN $1::text = 'closed' THEN NOW() ELSE NULL END,
      cancel_reason = CASE WHEN $1::text = 'cancelled' THEN $4 ELSE NULL END, updated_at = NOW()
     WHERE id = $5`,
    [status, newWeight, given(received) ? received : null, reason || null, id, at]
  );
  if (!active.includes(status)) await client.query('UPDATE trip_halt_logs SET ended_at = GREATEST(COALESCE($2::timestamptz, NOW()), started_at) WHERE trip_id = $1 AND ended_at IS NULL', [id, at]);
  await syncAssignments(client, { vehicleIds: [trip.vehicle_id], driverIds: [trip.driver_id] });
  return getTripRow(client, id);
}
