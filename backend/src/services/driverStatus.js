import { today } from '../config/env.js';

/** Ends the driver's current spell and starts a new one, without counting any day twice. */
export async function recordDriverStatus(client, { driverId, status, startDate = today(), endDate = null, notes = null }) {
  const last = (await client.query(
    'SELECT * FROM driver_status_history WHERE driver_id = $1 ORDER BY start_date DESC, created_at DESC LIMIT 1', [driverId]
  )).rows[0];
  if (last && last.status === status && last.start_date === startDate) {
    await client.query('UPDATE driver_status_history SET end_date = $1, notes = COALESCE($2, notes) WHERE id = $3', [endDate, notes, last.id]);
    return;
  }
  // Make room for the new spell: cut every older one it overlaps, and keep what is left on either side.
  const overlap = (await client.query(
    'SELECT * FROM driver_status_history WHERE driver_id = $1 AND COALESCE(end_date, $2::date) >= $2::date AND ($3::date IS NULL OR start_date <= $3::date)', [driverId, startDate, endDate]
  )).rows;
  for (const spell of overlap) {
    const after = endDate && endDate < today() && (!spell.end_date || spell.end_date > endDate);
    if (after) {
      await client.query('INSERT INTO driver_status_history (driver_id, status, start_date, end_date, notes) VALUES ($1,$2,$3::date + 1,$4,$5)', [driverId, spell.status, endDate, spell.end_date, spell.notes]);
    }
    if (spell.start_date >= startDate) await client.query('DELETE FROM driver_status_history WHERE id = $1', [spell.id]);
    else await client.query('UPDATE driver_status_history SET end_date = ($1::date - 1) WHERE id = $2', [startDate, spell.id]);
  }
  await client.query(
    'INSERT INTO driver_status_history (driver_id, status, start_date, end_date, notes) VALUES ($1,$2,$3,$4,$5)',
    [driverId, status, startDate, endDate, notes]
  );
}

/** Truck and driver follow their trips: busy while one is loading or on the road, free otherwise. */
export async function syncAssignments(client, { vehicleIds = [], driverIds = [] }) {
  for (const id of new Set(vehicleIds.filter(Boolean))) {
    await client.query(
      `UPDATE vehicles v SET status = CASE WHEN x.busy THEN 'on_trip' ELSE 'available' END::vehicle_status, updated_at = NOW()
       FROM (SELECT EXISTS (SELECT 1 FROM trips WHERE vehicle_id = $1 AND status IN ('loading', 'in_transit')) AS busy) x
       WHERE v.id = $1 AND ((x.busy AND v.status IN ('available', 'standby')) OR (NOT x.busy AND v.status = 'on_trip'))`, [id]
    );
  }
  for (const id of new Set(driverIds.filter(Boolean))) {
    const active = (await client.query(
      "SELECT vehicle_id FROM trips WHERE driver_id = $1 AND status IN ('loading', 'in_transit') ORDER BY trip_date DESC, created_at DESC LIMIT 1", [id]
    )).rows[0];
    const driver = (await client.query('SELECT status, current_vehicle_id FROM drivers WHERE id = $1', [id])).rows[0];
    if (!driver) continue;
    if (active && (driver.status !== 'on_duty' || driver.current_vehicle_id !== active.vehicle_id)) {
      await client.query(
        "UPDATE drivers SET status = 'on_duty', current_vehicle_id = $1, vacation_from = CASE WHEN vacation_from > $3 THEN vacation_from END, vacation_to = CASE WHEN vacation_from > $3 THEN vacation_to END, updated_at = NOW() WHERE id = $2", // leave booked for later stays booked
        [active.vehicle_id, id, today()]
      );
      if (driver.status !== 'on_duty') await recordDriverStatus(client, { driverId: id, status: 'on_duty', notes: 'Started a trip' });
    } else if (!active && driver.status === 'on_duty') {
      await client.query("UPDATE drivers SET status = 'available', updated_at = NOW() WHERE id = $1", [id]);
      await recordDriverStatus(client, { driverId: id, status: 'available', notes: 'Trip finished' });
    }
  }
}
