import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { freshDatabase } from './helpers.js';

const drop = await freshDatabase('upgrade');
const { pool, query } = await import('../src/config/db.js');
const { migrate } = await import('../src/config/migrate.js');
after(async () => { await pool.end(); await drop(); });

test('a database from the old version upgrades without losing anything', async () => {
  await pool.query(await readFile(new URL('../db/migrations/001_baseline.sql', import.meta.url), 'utf8'));
  await pool.query(`
    INSERT INTO users (name, email, password_hash, role) VALUES ('System Admin', 'admin@coal-tms.local', crypt('Admin@12345', gen_salt('bf', 4)), 'admin'), ('Clerk', 'c@x.com', 'h', 'user'), ('Partner', 'p@x.com', 'h', 'company');
    INSERT INTO vehicles (vehicle_no, ownership, status) VALUES ('OLD1', 'own', 'on_trip'), ('NEW1', 'own', 'on_trip');
    INSERT INTO drivers (name, status) VALUES ('A', 'on_duty'), ('B', 'on_duty');
    INSERT INTO factories (name) VALUES ('Party');
    INSERT INTO trips (trip_date, lr_number, vehicle_id, driver_id, driver_name, factory_id, weight_tons, rate_per_ton, return_party_name, return_weight_tons, return_rate_per_ton)
      SELECT CURRENT_DATE - 40, 'L1', v.id, d.id, 'A', f.id, 10, 100, ' New Party ', 5, 100 FROM vehicles v, drivers d, factories f WHERE v.vehicle_no = 'OLD1' AND d.name = 'A';
    INSERT INTO trips (trip_date, lr_number, vehicle_id, driver_id, driver_name, factory_id, weight_tons, rate_per_ton)
      SELECT CURRENT_DATE - n, 'L' || (9 - n), v.id, d.id, 'B', f.id, 10, 100 FROM vehicles v, drivers d, factories f, generate_series(1, 2) n WHERE v.vehicle_no = 'NEW1' AND d.name = 'B';
    INSERT INTO expenses (trip_id, toll, diesel_cost) SELECT id, 10, 90 FROM trips;
    INSERT INTO bank_accounts (account_name, bank_name) VALUES ('Main', 'SBI');
    INSERT INTO payments (factory_id, bank_account_id, payment_date, amount) SELECT f.id, a.id, CURRENT_DATE, 500 FROM factories f, bank_accounts a, generate_series(1, 2);
    INSERT INTO bank_transactions (bank_account_id, entry_date, direction, amount, narration, source_type, payment_id) SELECT bank_account_id, CURRENT_DATE, 'credit', 500, 'x', 'payment', id FROM payments LIMIT 1;
    INSERT INTO bank_transactions (bank_account_id, entry_date, direction, amount, narration, source_type, payment_id) SELECT bank_account_id, CURRENT_DATE, 'credit', 500, 'written twice', 'payment', payment_id FROM bank_transactions;
    INSERT INTO vehicles (vehicle_no, ownership, status) VALUES ('IDLE1', 'market', 'available');
    INSERT INTO trips (trip_date, lr_number, vehicle_id, driver_name, factory_id, weight_tons, rate_per_ton)
      SELECT CURRENT_DATE + d, 'M' || d, v.id, 'C', f.id, 1, 1 FROM vehicles v, factories f, (VALUES (0), (5)) x(d) WHERE v.vehicle_no = 'IDLE1';
    CREATE VIEW party_ledger AS SELECT 1 AS old_shape;`);
  await migrate({ log() {} });
  await migrate({ log() {} });
  const one = async (sql) => (await query(sql)).rows;
  assert.deepEqual((await one('SELECT role::text FROM users ORDER BY name')).map((r) => r.role), ['dispatcher', 'manager', 'admin']);
  assert.equal((await one("SELECT must_change_password AS m FROM users WHERE role = 'admin'"))[0].m, true);
  assert.deepEqual(await one('SELECT lr_number, status::text FROM trips ORDER BY lr_number'), [{ lr_number: 'L1', status: 'delivered' }, { lr_number: 'L7', status: 'delivered' }, { lr_number: 'L8', status: 'in_transit' }, { lr_number: 'M0', status: 'in_transit' }, { lr_number: 'M5', status: 'planned' }]);
  assert.deepEqual((await one('SELECT status::text AS s FROM vehicles ORDER BY vehicle_no')).map((r) => r.s), ['on_trip', 'on_trip', 'available']);
  assert.deepEqual((await one('SELECT status::text AS s FROM drivers ORDER BY name')).map((r) => r.s), ['available', 'on_duty']);
  assert.equal(Number((await one("SELECT pending_balance AS b FROM party_ledger WHERE factory_name = 'New Party'"))[0].b), 500, 'return freight now reaches a ledger');
  assert.equal(Number((await one('SELECT current_balance AS b FROM bank_account_balances'))[0].b), 1500, 'the lost bank entry is back, and an entry written twice is left for a person to judge');
  assert.deepEqual((await one('SELECT from_old_books AS o FROM payments')).map((r) => r.o), [true, true], 'money from before invoices does not pay new ones by itself');
  assert.equal((await one("SELECT hired_owner FROM trips WHERE lr_number = 'M0'"))[0].hired_owner, 'IDLE1');
  assert.equal(Number((await one('SELECT SUM(total_expense) AS t FROM trip_financials'))[0].t), 300);
});
