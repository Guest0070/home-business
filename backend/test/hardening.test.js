// Faults found by the December 2026 bug hunt. Each test failed on version 2.0.0.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import { clientFor, freshDatabase } from './helpers.js';

const drop = await freshDatabase('hardening');
const { today } = await import('../src/config/env.js');
const { pool, query, withTransaction } = await import('../src/config/db.js');
const { migrate } = await import('../src/config/migrate.js');
const { default: app } = await import('../src/app.js');
const { createInvoice, cancelInvoice, recordReceipt } = await import('../src/services/billingService.js');
const { moveTrip, saveExpenses, saveTrip } = await import('../src/services/tripService.js');
const { endFinishedLeave } = await import('../src/modules/drivers.js');
const { resetAttempts } = await import('../src/services/authService.js');

let server; let base; let as; let owner; let ownerId; const users = {}; let seq = 0;
const day = (offset) => { const d = new Date(`${today()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
const ok = (res, status = 200) => { assert.equal(res.status, status, JSON.stringify(res.body)); return res.body; };
const refused = (res, status, words) => { assert.equal(res.status, status, JSON.stringify(res.body)); if (words) assert.match(res.body.message, words); };
const one = async (sql, args) => (await query(sql, args)).rows[0];
const truck = async (extra = {}) => { seq += 1; return ok(await owner.post('/vehicles', { vehicle_no: `HT${String(seq).padStart(2, '0')}ZZ${1000 + seq}`, ownership: 'own', ...extra }), 201); };
const driver = async (extra = {}) => { seq += 1; return ok(await owner.post('/drivers', { name: `Test Driver ${seq}`, ...extra }), 201); };
const party = async (extra = {}) => { seq += 1; return ok(await owner.post('/factories', { name: `Test Party ${seq}`, ...extra }), 201); };
const bank = async () => { seq += 1; return ok(await owner.post('/banking/accounts', { account_name: `Bank ${seq}`, bank_name: 'SBI', opening_balance: 0 }), 201); };
const balance = async (id) => Number((await one('SELECT current_balance AS b FROM bank_account_balances WHERE bank_account_id = $1', [id])).b);
/** A trip of its own truck, driver and party, delivered unless a stage is given. */
async function trip(extra = {}) {
  const p = extra.factory_id || (await party()).id;
  return ok(await owner.post('/trips', { trip_date: day(-1), vehicle_id: (await truck()).id, driver_id: (await driver()).id, factory_id: p, weight_tons: 10, rate_per_ton: 100, status: 'delivered', ...extra }), 201);
}
const move = (id, status, extra = {}) => owner.post(`/trips/${id}/status`, { status, ...extra });
const bill = (t, extra = {}) => owner.post('/invoices', { factory_id: t.factory_id, invoice_date: today(), gst_mode: 'none', legs: [{ trip_id: t.id, leg: 'out' }], ...extra });
const csv = (text, fields = {}) => { const form = new FormData(); Object.entries(fields).forEach(([k, v]) => form.append(k, v)); form.append('file', new Blob([text]), 'statement.csv'); return form; };
async function sheet(name, header, rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(name);
  ws.addRow(header);
  rows.forEach((r) => ws.addRow(r));
  const form = new FormData();
  form.append('file', new Blob([await wb.xlsx.writeBuffer()]), 'file.xlsx');
  return form;
}
async function login(role, extra = {}) {
  seq += 1;
  const made = ok(await owner.post('/users', { name: role, email: `${role}${seq}@example.com`, role, ...extra }), 201);
  await query('UPDATE users SET must_change_password = FALSE WHERE id = $1', [made.user.id]);
  return as(ok(await as().post('/auth/login', { login: `${role}${seq}@example.com`, password: made.temporary_password })).token);
}

/** Waits after one step, so a second person can get in between. */
const pauseAfter = (client, step) => ({
  query: async (sql, args) => {
    const result = await client.query(sql, args);
    if (step.test(sql)) await new Promise((r) => { setTimeout(r, 500); });
    return result;
  }
});

before(async () => {
  await migrate({ log() {} });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
  as = clientFor(base);
  const made = ok(await as().post('/auth/setup', { code: '12345678', name: 'Papa', email: 'o@example.com', password: 'coal-trucks-42' }), 201);
  owner = as(made.token);
  ownerId = made.user.id;
  for (const role of ['dispatcher', 'accountant']) users[role] = await login(role);
});
after(async () => { server.close(); server.closeAllConnections(); await pool.end(); await drop(); });

test('money typed in after its statement line was imported is counted once', async () => {
  const account = await bank(); const p = await party();
  ok(await owner.post('/banking/statement/import', csv(`Date,Description,Debit,Credit\n${day(-2)},NEFT UTR991,,5000\n`, { bank_account_id: account.id })));
  const paid = ok(await owner.post('/payments', { factory_id: p.id, payment_date: day(-1), amount: 5000, bank_account_id: account.id, reference_no: 'UTR991' }), 201);
  assert.equal(await balance(account.id), 5000);
  ok(await owner.del(`/payments/${paid.id}`));
  ok(await owner.post('/payments', { factory_id: p.id, payment_date: day(-1), amount: 5000, bank_account_id: account.id }), 201);
  assert.equal(await balance(account.id), 5000, 'deleted and typed again');
  ok(await owner.post('/payments', { factory_id: p.id, payment_date: day(-1), amount: 5000, bank_account_id: account.id }), 201);
  assert.equal(await balance(account.id), 10000, 'a second real payment still counts');
});

test('a billed trip cannot step back, change its printed details, or lose its return payer', async () => {
  const t = await trip({ status: 'in_transit', trip_date: today() });
  ok(await bill(t), 201);
  refused(await move(t.id, 'loading'), 409, /invoice/);
  const form = { trip_date: today(), vehicle_id: t.vehicle_id, driver_id: t.driver_id, factory_id: t.factory_id };
  refused(await owner.put(`/trips/${t.id}`, { ...form, trip_date: day(-3) }), 409, /invoice/);
  refused(await owner.put(`/trips/${t.id}`, { ...form, lr_number: 'OTHER-1' }), 409, /invoice/);
  ok(await owner.put(`/trips/${t.id}`, { ...form, notes: 'still editable' }));
  const free = await trip();
  ok(await owner.patch(`/workspace/trips/${free.id}`, { field: 'return_weight_tons', value: 5 }));
  refused(await owner.patch(`/workspace/trips/${free.id}`, { field: 'return_rate_per_ton', value: 50 }), 409, /return load/);
});

test('a closed trip takes no new costs, even when it had none', async () => {
  const t = await trip();
  await query('DELETE FROM expenses WHERE trip_id = $1', [t.id]);
  ok(await move(t.id, 'closed'));
  ok(await owner.patch(`/trips/${t.id}/papers`, { pod_received: true })); // the slip can still turn up later
  refused(await owner.patch(`/trips/${t.id}/costs`, { toll: 500 }), 409, /closed/);
  refused(await owner.patch(`/workspace/trip_costs/${t.id}`, { field: 'toll', value: 500 }), 409, /closed/);
});

test('a trip cannot change while it is being billed', async () => {
  const t = await trip();
  const invoiceDone = withTransaction(async (real) => {
    const c = pauseAfter(real, /FROM billable_legs/);
    const invoice = await createInvoice(c, { factory_id: t.factory_id, invoice_date: today(), gst_mode: 'none', legs: [{ trip_id: t.id, leg: 'out' }] }, ownerId);
    return invoice;
  });
  await new Promise((r) => { setTimeout(r, 150); });
  const edit = withTransaction((c) => saveTrip(c, { weight_tons: 20 }, ownerId, { existingId: t.id, partial: true })).then(() => 'saved', (e) => e.code || e.message);
  const invoice = await invoiceDone;
  assert.equal(await edit, 'TMS01');
  assert.equal(Number((await one('SELECT freight FROM trips WHERE id = $1', [t.id])).freight), Number(invoice.taxable_amount));
});

test('cancelling an invoice while a payment arrives leaves nothing on the cancelled invoice', async () => {
  const t = await trip(); const invoice = ok(await bill(t), 201);
  const cancelling = withTransaction((c) => cancelInvoice(pauseAfter(c, /DELETE FROM payment_invoice/), invoice.id, 'wrong'));
  await new Promise((r) => { setTimeout(r, 150); });
  const paying = withTransaction((c) => recordReceipt(c, { factory_id: t.factory_id, payment_date: today(), amount: 500 }, ownerId));
  await Promise.all([cancelling, paying]);
  assert.equal(Number((await one('SELECT COUNT(*) AS n FROM payment_invoice_allocations WHERE invoice_id = $1', [invoice.id])).n), 0);
});

test('half a paisa of GST is rounded up', async () => {
  ok(await owner.put('/settings', { company_name: 'Test Roadlines', gstin: '22AAAAA0000A1Z5', invoice_prefix: 'INV', gst_mode: 'rcm', gst_rate: 5, sac_code: '9965', credit_days: 30, min_kmpl: 2, idle_days: 3, slow_trip_days: 3 }));
  const near = await trip({ factory_id: (await party({ state_code: '22' })).id, weight_tons: 1, rate_per_ton: 1281.4 });
  assert.equal(Number(ok(await bill(near, { gst_mode: 'forward' }), 201).cgst), 32.04);
  const far = await trip({ factory_id: (await party({ state_code: '27' })).id, weight_tons: 1, rate_per_ton: 1281.7 });
  assert.equal(Number(ok(await bill(far, { gst_mode: 'forward' }), 201).igst), 64.09);
});

test('no unpaid invoice and no unbilled party is left off a long list', async () => {
  const p = await party({ name: 'Zz Last Party' });
  const old = ok(await bill(await trip({ factory_id: p.id }), { invoice_date: today() }), 201);
  await query(`INSERT INTO invoices (invoice_no, fy, seq, factory_id, invoice_date, due_date, gst_mode, gst_rate, taxable_amount, total_amount, seller, buyer, status)
    SELECT 'X/' || n, 'xx', n, $1, CURRENT_DATE + 1, CURRENT_DATE + 1, 'none', 0, 1, 1, '{}', '{}', 'cancelled' FROM generate_series(1, 1005) n`, [p.id]);
  assert.ok(ok(await owner.get('/invoices')).some((i) => i.id === old.id));
  const v = await truck(); const d = await driver(); const many = await party({ name: 'Aa First Party' });
  await query(`INSERT INTO trips (trip_date, lr_number, vehicle_id, driver_id, driver_name, factory_id, weight_tons, rate_per_ton, status)
    SELECT CURRENT_DATE - 2, 'M-' || n, $1, $2, 'x', $3, 1, 1, 'delivered' FROM generate_series(1, 2005) n`, [v.id, d.id, many.id]);
  const waiting = await trip({ factory_id: p.id });
  const parties = ok(await owner.get('/invoices/unbilled/parties'));
  assert.equal(parties.find((x) => x.id === many.id).loads, 2005);
  assert.equal(parties.find((x) => x.id === p.id).loads, 1);
  assert.deepEqual(ok(await owner.get(`/invoices/unbilled?factoryId=${p.id}`)).map((l) => l.trip_id), [waiting.id]);
});

test('challan amounts keep their value however they are pasted', async () => {
  const v = await truck();
  const rows = ['Rs. 500', 'Rs.1,500', '₹ 2,000/-', '750.50'].map((amount, i) => ({ challan_no: `CHN-${i}`, vehicle_no: v.vehicle_no, offence_date: day(-1), amount }));
  assert.equal(ok(await owner.post('/challans/bulk', { rows })).added, 4);
  assert.deepEqual((await query("SELECT amount FROM traffic_challans WHERE challan_no LIKE 'CHN-%' ORDER BY challan_no")).rows.map((r) => Number(r.amount)), [500, 1500, 2000, 750.5]);
});

test('a party used only by a delivery order is archived, not blanked', async () => {
  const p = await party(); const mine = ok(await owner.post('/mines', { name: 'Only DO Mine' }), 201);
  const o = ok(await owner.post('/delivery-orders', { do_number: 'DO-KEEP', issue_date: today(), mine_id: mine.id, factory_id: p.id, total_tons: 100 }), 201);
  assert.equal(ok(await owner.del(`/factories/${p.id}`)).mode, 'archived');
  assert.equal(ok(await owner.del(`/mines/${mine.id}`)).mode, 'archived');
  const row = await one('SELECT mine_id, factory_id FROM delivery_orders WHERE id = $1', [o.id]);
  assert.deepEqual([row.mine_id, row.factory_id], [mine.id, p.id]);
});

test('a form opened before someone else saved does not undo their change', async () => {
  const t = await trip({ status: 'loading', trip_date: today(), weight_tons: null });
  const opened = ok(await owner.get(`/trips/${t.id}`));
  ok(await move(t.id, 'in_transit', { weight_tons: 29.5 }));
  const form = { trip_date: today(), vehicle_id: t.vehicle_id, driver_id: t.driver_id, factory_id: t.factory_id, weight_tons: '', updated_at: opened.updated_at };
  refused(await owner.put(`/trips/${t.id}`, form), 409, /changed this trip/);
  const fresh = ok(await owner.get(`/trips/${t.id}`));
  assert.equal(Number(fresh.weight_tons), 29.5);
  ok(await owner.patch(`/trips/${t.id}/costs`, { toll: 90 }));
  refused(await owner.put(`/trips/${t.id}`, { ...form, updated_at: fresh.updated_at }), 409);
  ok(await owner.put(`/trips/${t.id}`, { ...form, weight_tons: 29.5, updated_at: ok(await owner.get(`/trips/${t.id}`)).updated_at }));
});

test('an old trip keeps its driver after he was archived', async () => {
  const d = await driver({ name: 'Left Us' }); const t = await trip({ driver_id: d.id });
  ok(await owner.del(`/drivers/${d.id}`));
  ok(await owner.put(`/trips/${t.id}`, { trip_date: t.trip_date, vehicle_id: t.vehicle_id, driver_id: d.id, factory_id: t.factory_id, weight_tons: 11 }));
  ok(await owner.post('/trips/import', await sheet('Trips', ['trip_date', 'vehicle_no', 'lr_number', 'driver_name', 'toll'], [[t.trip_date, t.vehicle_no, t.lr_number, 'Left Us', 40]])));
  assert.equal(Number((await one("SELECT COUNT(*) AS n FROM drivers WHERE name = 'Left Us'")).n), 1);
  assert.equal((await one('SELECT driver_id FROM trips WHERE id = $1', [t.id])).driver_id, d.id);
});

test('the weight a driver sends late still arrives', async () => {
  const d = await driver(); const his = await login('driver', { driver_id: d.id });
  const t = await trip({ status: 'loading', trip_date: today(), driver_id: d.id, weight_tons: null });
  ok(await move(t.id, 'in_transit'));
  ok(await his.post(`/me/trips/${t.id}/status`, { status: 'in_transit', weight_tons: 31.2 }));
  ok(await move(t.id, 'delivered'));
  ok(await his.post(`/me/trips/${t.id}/status`, { status: 'delivered', received_tons: 31 }));
  const row = await one('SELECT weight_tons, received_tons FROM trips WHERE id = $1', [t.id]);
  assert.deepEqual([Number(row.weight_tons), Number(row.received_tons)], [31.2, 31]);
});

test('dispatch cannot reach into the bank book through other records', async () => {
  const account = await bank(); const v = await truck(); const d = await driver();
  const job = ok(await owner.post('/maintenance', { vehicle_id: v.id, opened_on: today(), description: 'Clutch', parts_cost: 900, bank_account_id: account.id }), 201);
  const cash = ok(await owner.post('/drivers/cash', { driver_id: d.id, entry_date: today(), amount: 100, bank_account_id: account.id }), 201);
  const { dispatcher } = users;
  refused(await dispatcher.del(`/drivers/cash/${cash.id}`), 403);
  refused(await dispatcher.del(`/maintenance/${job.id}`), 403);
  refused(await dispatcher.put(`/maintenance/${job.id}`, { vehicle_id: v.id, opened_on: today(), description: 'Clutch', parts_cost: 100 }), 403);
  ok(await dispatcher.put(`/maintenance/${job.id}`, { vehicle_id: v.id, opened_on: today(), description: 'Clutch plate', parts_cost: 900 }));
  assert.equal(await balance(account.id), -1000);
  assert.equal(ok(await owner.get(`/vehicles/${v.id}`)).jobs[0].bank_account_id, account.id, 'the truck page knows the account, so saving from there keeps it');
});

test('guesses sent together, or written differently, count as the same guesses', async () => {
  const d = await driver();
  ok(await owner.post('/users', { name: 'Phone', phone: '9812345678', role: 'driver', driver_id: d.id }), 201);
  resetAttempts();
  const ways = ['9812345678', '98123 45678', '+91 9812345678', '(981)2345678', '09812345678'];
  const tries = await Promise.all(Array.from({ length: 20 }, (_, i) => as().post('/auth/login', { login: ways[i % ways.length], password: `wrong-${i}` })));
  assert.equal(tries.filter((r) => r.status === 401).length, 8);
  resetAttempts();
  for (let i = 0; i < 62; i += 1) ok(await as().post('/auth/login', { login: 'o@example.com', password: 'coal-trucks-42' }));
});

test('losing the database in the middle of a save does not end the server', async (t) => {
  const crashes = [];
  const note = (error) => crashes.push(error.message);
  process.prependListener('uncaughtException', note);
  t.after(() => process.off('uncaughtException', note));
  const cut = withTransaction(async (c) => {
    const { pid } = (await c.query('SELECT pg_backend_pid() AS pid')).rows[0];
    await query('SELECT pg_terminate_backend($1)', [pid]);
    await new Promise((r) => { setTimeout(r, 200); });
    await c.query('SELECT 1');
  });
  await assert.rejects(cut);
  assert.deepEqual(crashes, []);
  ok(await owner.get('/board'));
});

test('leave booked for later waits for its day, and old leave is counted once', async () => {
  const d = await driver();
  ok(await owner.patch(`/drivers/${d.id}/status`, { status: 'vacation', vacation_from: day(5), vacation_to: day(9) }));
  assert.equal(ok(await owner.get(`/drivers/${d.id}`)).status, 'available');
  const t = await trip({ status: 'loading', trip_date: today(), driver_id: d.id });
  ok(await move(t.id, 'in_transit')); ok(await move(t.id, 'delivered'));
  const after = ok(await owner.get(`/drivers/${d.id}`));
  assert.deepEqual([after.vacation_from, after.vacation_to], [day(5), day(9)], 'a trip today does not cancel it');
  const e = await driver();
  await query("DELETE FROM driver_status_history WHERE driver_id = $1", [e.id]);
  await query("INSERT INTO driver_status_history (driver_id, status, start_date, end_date) VALUES ($1, 'on_duty', $2, $3), ($1, 'available', $4, NULL)", [e.id, day(-20), day(-11), day(-10)]);
  ok(await owner.patch(`/drivers/${e.id}/status`, { status: 'vacation', vacation_from: day(-15), vacation_to: day(-8) }));
  const { history } = ok(await owner.get(`/drivers/${e.id}`));
  assert.deepEqual(history.map((h) => [h.status, h.start_date, h.end_date]).reverse(), [['on_duty', day(-20), day(-16)], ['vacation', day(-15), day(-8)], ['available', day(-7), null]]);
});

test('one truck cannot be started on two trips at the same moment', async () => {
  const v = await truck(); const trips = [];
  for (let i = 0; i < 6; i += 1) trips.push(await trip({ vehicle_id: v.id, status: 'planned', trip_date: today() }));
  const slow = withTransaction((c) => moveTrip(pauseAfter(c, /FROM trips t\s+WHERE t.id IS DISTINCT/), trips[0].id, { status: 'loading' }));
  await new Promise((r) => { setTimeout(r, 150); });
  const results = await Promise.all(trips.slice(1).map((t) => move(t.id, 'loading')));
  await slow;
  assert.equal(results.filter((r) => r.status === 200).length, 0);
});

test('costs added by two people at once are both kept', async () => {
  const t = await trip();
  await Promise.all(Object.entries({ toll: 10, diesel_cost: 20, other_expenses: 30, driver_allowance: 40, diesel_litres: 5 }).map(([k, v]) => owner.patch(`/trips/${t.id}/costs`, { [k]: v })));
  assert.equal(Number((await one('SELECT total_expense FROM expenses WHERE trip_id = $1', [t.id])).total_expense), 100);
});

test('a truck or driver on the road cannot be hidden, and an archived driver loses his login', async () => {
  const t = await trip({ status: 'in_transit', trip_date: today() });
  const v = await one('SELECT * FROM vehicles WHERE id = $1', [t.vehicle_id]);
  refused(await owner.put(`/vehicles/${v.id}`, { vehicle_no: v.vehicle_no, ownership: 'own', is_active: false }), 409, /on trip/);
  const d = await driver(); const his = await login('driver', { driver_id: d.id });
  ok(await his.get('/me'));
  ok(await owner.put(`/drivers/${d.id}`, { name: d.name, is_active: false }));
  refused(await his.get('/me'), 401);
});

test('slips of a closed trip are safe from dispatch', async () => {
  const t = await trip(); const form = new FormData();
  form.append('file', new Blob([Buffer.from('%PDF-1.4 slip')]), 'slip.pdf');
  const file = ok(await owner.post(`/files/trip/${t.id}`, form), 201);
  ok(await move(t.id, 'closed'));
  refused(await users.dispatcher.del(`/files/${file.id}`), 403);
});

test('a corrected shortage sheet corrects the deduction', async () => {
  const t = await trip({ weight_tons: 30, rate_per_ton: 100 });
  const send = async (weight) => ok(await owner.post('/payments/reconciliation/import', await sheet('Reconciliation', ['lr_number', 'factory_weight_tons'], [[t.lr_number, weight]])));
  const cut = async () => (await query("SELECT amount FROM payments WHERE trip_id = $1", [t.id])).rows.map((r) => Number(r.amount));
  await send(29); assert.deepEqual(await cut(), [100]);
  assert.equal((await send(29.5)).updated, 1); assert.deepEqual(await cut(), [50]);
  assert.equal((await send(29.5)).duplicates, 1);
  refused(await move(t.id, 'cancelled', { reason: 'test' }), 409, /shortage/);
  await send(30); assert.deepEqual(await cut(), []);
  ok(await move(t.id, 'closed'));
  assert.equal((await send(28)).failed, 1); assert.deepEqual(await cut(), []);
  const v = await truck(); const same = { vehicle_id: v.id };
  await trip(same); await trip(same);
  assert.equal(ok(await owner.post('/payments/reconciliation/import', await sheet('Reconciliation', ['vehicle_no', 'trip_date', 'factory_weight_tons'], [[v.vehicle_no, day(-1), 9]]))).failed, 1);
});

test('statements with a Type column, and shops called Total, are read', async () => {
  const account = await bank();
  const text = `Date,Description,Type,Debit,Credit\n${day(-3)},TOTAL ENERGIES FUEL,UPI,700,\n${day(-3)},From party,NEFT,,900\n${day(-3)},Total,,700,900\n`;
  const result = ok(await owner.post('/banking/statement/import', csv(text, { bank_account_id: account.id })));
  assert.deepEqual([result.created, result.failed], [2, 0]);
  assert.equal(await balance(account.id), 200);
});

test('the same request sent again gets the first answer', async () => {
  const p = await party(); const { token } = ok(await as().post('/auth/login', { login: 'o@example.com', password: 'coal-trucks-42' }));
  const pay = (id) => fetch(`${base}/payments`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-request-id': id }, body: JSON.stringify({ factory_id: p.id, payment_date: today(), amount: 10 }) }).then((r) => r.json());
  const [a, b] = await Promise.all([pay('one'), pay('one')]);
  assert.equal(a.id, b.id);
  assert.equal((await pay('one')).id, a.id);
  assert.notEqual((await pay('two')).id, a.id);
});

test('Excel: a broken formula is a problem, not a blank, and a licence can be added to a known driver', async () => {
  const t = await trip();
  assert.equal(ok(await owner.post('/trips/import', await sheet('Trips', ['trip_date', 'vehicle_no', 'driver_name', 'lr_number', 'toll'], [[t.trip_date, t.vehicle_no, t.driver_name, t.lr_number, { error: '#REF!' }]]))).failed, 1);
  const d = await driver({ name: 'No Licence Yet', phone: '9000011111' });
  ok(await owner.post('/drivers/import', await sheet('Drivers', ['name', 'phone', 'license_no'], [['No Licence Yet', '9000011111', 'CG-77']])));
  assert.deepEqual((await query("SELECT id, license_no FROM drivers WHERE name = 'No Licence Yet'")).rows, [{ id: d.id, license_no: 'CG-77' }]);
});

test('an old truck file does not take a truck out of the workshop', async () => {
  const v = await truck();
  ok(await owner.post('/maintenance', { vehicle_id: v.id, opened_on: today(), description: 'Gearbox' }), 201);
  ok(await owner.post('/vehicles/import', await sheet('Vehicles', ['vehicle_no', 'status'], [[v.vehicle_no, 'available']])));
  assert.equal((await one('SELECT status FROM vehicles WHERE id = $1', [v.id])).status, 'repair');
});

test('a space in a money cell is a blank, and too-long text is explained', async () => {
  const t = await trip();
  refused(await owner.patch(`/workspace/trip_costs/${t.id}`, { field: 'toll', value: ' ' }), 400, /blank/);
  refused(await owner.patch(`/workspace/trips/${t.id}`, { field: 'rate_per_ton', value: '1e30' }), 400);
});

test('going back from delivered clears the slip tick, and a truck mended on the road is on its trip again', async () => {
  const t = await trip({ status: 'in_transit', trip_date: today() });
  ok(await owner.patch(`/vehicles/${t.vehicle_id}/status`, { status: 'repair' }));
  assert.equal(ok(await owner.patch(`/vehicles/${t.vehicle_id}/status`, { status: 'available' })).status, 'on_trip');
  ok(await move(t.id, 'delivered')); ok(await owner.patch(`/trips/${t.id}/papers`, { pod_received: true }));
  ok(await move(t.id, 'in_transit')); ok(await move(t.id, 'delivered'));
  assert.equal(ok(await owner.get(`/trips/${t.id}`)).pod_received, false);
});

test('a trip delivered from the office gets the time it was delivered, not the time it left', async () => {
  const t = await trip({ status: 'loading', trip_date: day(-1) });
  ok(await move(t.id, 'in_transit'));
  await query("UPDATE trips SET loaded_at = NOW() - INTERVAL '30 hours' WHERE id = $1", [t.id]);
  ok(await move(t.id, 'delivered'));
  const { hours } = await one('SELECT EXTRACT(EPOCH FROM delivered_at - loaded_at) / 3600 AS hours FROM trips WHERE id = $1', [t.id]);
  assert.ok(Number(hours) > 29.9);
});

test('changing a D.O. does not move the freight of trips already made on it', async () => {
  const a = await party(); const b = await party();
  const o = ok(await owner.post('/delivery-orders', { do_number: 'DO-MOVE', issue_date: day(-2), factory_id: a.id, total_tons: 100 }), 201);
  const t = await trip({ delivery_order_id: o.id, factory_id: a.id });
  ok(await owner.put(`/delivery-orders/${o.id}`, { do_number: 'DO-MOVE', issue_date: day(-2), factory_id: b.id, total_tons: 100 }));
  ok(await owner.put(`/trips/${t.id}`, { trip_date: t.trip_date, vehicle_id: t.vehicle_id, driver_id: t.driver_id, delivery_order_id: o.id, factory_id: a.id, weight_tons: 10, rate_per_ton: 100, notes: 'only a note' }));
  assert.equal((await one('SELECT factory_id FROM trips WHERE id = $1', [t.id])).factory_id, a.id);
  assert.equal((await trip({ delivery_order_id: o.id })).factory_id, b.id, 'a new trip follows the D.O.');
});

test('cash given to one driver never counts for another', async () => {
  const a = await driver(); const b = await driver();
  const t = await trip({ driver_id: a.id, expense: { driver_allowance: 400 } });
  ok(await owner.post('/drivers/cash', { driver_id: a.id, trip_id: t.id, entry_date: today(), amount: 1000 }), 201);
  ok(await owner.put(`/trips/${t.id}`, { trip_date: t.trip_date, vehicle_id: t.vehicle_id, driver_id: b.id, factory_id: t.factory_id, weight_tons: 10 }));
  const held = async (d) => Number((await one('SELECT balance FROM driver_cash WHERE driver_id = $1', [d.id])).balance);
  assert.deepEqual([await held(a), await held(b)], [1000, 0]);
});

test('what was owed for a hired truck stays owed when the truck changes hands', async () => {
  const v = await truck({ ownership: 'market' }); const t = await trip({ vehicle_id: v.id, expense: { hire_charges: 20000 } });
  ok(await move(t.id, 'closed'));
  const owed = async () => (await query('SELECT owner_name, balance FROM hire_ledger WHERE balance <> 0 ORDER BY owner_name')).rows.map((r) => [r.owner_name, Number(r.balance)]);
  assert.deepEqual(await owed(), [[v.vehicle_no, 20000]]);
  const save = async (patch) => ok(await owner.put(`/vehicles/${v.id}`, { vehicle_no: v.vehicle_no, ownership: 'market', ...patch }));
  await save({ owner_name: 'Ramesh Roadways' });
  assert.deepEqual(await owed(), [['Ramesh Roadways', 20000]], 'a name filled in later is the same owner');
  ok(await owner.post('/hire/payments', { owner_name: 'Ramesh Roadways', payment_date: today(), amount: 5000 }), 201);
  await save({ owner_name: 'Suresh' });
  assert.deepEqual(await owed(), [['Ramesh Roadways', 15000]]);
  await save({ ownership: 'own', owner_name: '' });
  assert.deepEqual(await owed(), [['Ramesh Roadways', 15000]]);
  assert.equal(ok(await owner.get('/hire/statement?owner=ramesh%20roadways')).trips.length, 1);
});

test('a driver update sent twice is kept once, and an old one keeps its time', async () => {
  const d = await driver(); const his = await login('driver', { driver_id: d.id });
  const t = await trip({ status: 'in_transit', trip_date: day(-9), driver_id: d.id });
  const at = new Date(Date.now() - 8 * 86400000).toISOString();
  const stop = { halt_type: 'breakdown', at };
  for (const r of await Promise.all([1, 2, 3, 4].map(() => his.post(`/me/trips/${t.id}/halt`, stop)))) ok(r, 201);
  ok(await his.post(`/me/trips/${t.id}/halt/end`, {}));
  await his.post(`/me/trips/${t.id}/halt`, stop);
  const halts = (await query('SELECT * FROM trip_halt_logs WHERE trip_id = $1', [t.id])).rows;
  assert.equal(halts.length, 1);
  assert.ok(halts[0].ended_at);
  assert.equal(halts[0].started_at.toISOString(), at);
  const photo = () => { const form = new FormData(); form.append('file', new Blob([Buffer.from('%PDF-1.4 same')]), 'a.pdf'); return his.post(`/me/trips/${t.id}/photo`, form); };
  await Promise.all([photo(), photo(), photo(), photo()]);
  assert.equal(Number((await one("SELECT COUNT(*) AS n FROM attachments WHERE entity_id = $1", [t.id])).n), 1);
});

test('files and values that make no sense are explained, not a server error', async () => {
  for (const path of ['/trips/import/preview', '/vehicles/import/preview', '/drivers/import/preview', '/payments/reconciliation/preview', '/delivery-orders/import/preview']) {
    const form = new FormData(); form.append('file', new Blob(['not a workbook']), 'x.xlsx');
    refused(await owner.post(path, form), 400, /could not be opened/);
  }
  refused(await owner.post('/mines', { name: 'Bad\u0000name' }), 400);
  ok(await owner.get('/workspace/trips?quickFilter=__proto__'));
  const t = await trip();
  refused(await bill(t, { invoice_date: '2126-05-01' }), 400, /year/);
});

test('a truck stored with spaces, and a trip saved without an LR, survive an Excel round trip', async () => {
  const v = await truck(); await query("UPDATE vehicles SET vehicle_no = 'CG 04 SP 7777' WHERE id = $1", [v.id]);
  const row = ['CG04SP7777', day(-1), 'Test Driver 1', 10];
  assert.equal(ok(await owner.post('/trips/import', await sheet('Trips', ['lr_number', 'vehicle_no', 'trip_date', 'driver_name', 'weight_tons'], [['', ...row]]))).created, 1);
  await query('UPDATE trips SET lr_number = NULL WHERE vehicle_id = $1', [v.id]);
  assert.equal(ok(await owner.post('/trips/import', await sheet('Trips', ['lr_number', 'vehicle_no', 'trip_date', 'driver_name', 'weight_tons'], [['', 'CG 04 SP 7777', day(-1), 'Test Driver 1', 10]]))).failed, 1);
});

test('every import dialog asks for an address the server has', async () => {
  const pages = new URL('../../frontend/src/pages/', import.meta.url);
  const bases = (await Promise.all((await readdir(pages)).map((name) => readFile(new URL(name, pages), 'utf8')))).flatMap((text) => [...text.matchAll(/<ImportDialog[^]*?base="([^"]+)"/g)].map((m) => m[1]));
  assert.ok(bases.length >= 6);
  for (const address of bases.flatMap((base) => [base, `${base}/preview`])) refused(await owner.post(address, new FormData()), 400, /file/i);
});

test('a hired truck entered as our own by mistake still ends up owed', async () => {
  const v = await truck(); const t = await trip({ vehicle_id: v.id });
  ok(await owner.put(`/vehicles/${v.id}`, { vehicle_no: v.vehicle_no, ownership: 'market', owner_name: 'Late Owner' }));
  assert.equal(ok(await owner.get(`/trips/${t.id}`)).truck_ownership, 'market');
  ok(await owner.patch(`/trips/${t.id}/costs`, { hire_charges: 7000 }));
  assert.equal(Number((await one("SELECT balance FROM hire_ledger WHERE owner_name = 'Late Owner'")).balance), 7000);
});

test('a cost typed in the spreadsheet survives a cost form saved at the same moment', async () => {
  const t = await trip();
  const form = withTransaction((c) => saveExpenses(pauseAfter(c, /SELECT \* FROM expenses/), t.id, { diesel_cost: 300 }));
  await new Promise((r) => { setTimeout(r, 150); });
  ok(await owner.patch(`/workspace/trip_costs/${t.id}`, { field: 'toll', value: 80 }));
  await form;
  const row = await one('SELECT toll, diesel_cost FROM expenses WHERE trip_id = $1', [t.id]);
  assert.deepEqual([Number(row.toll), Number(row.diesel_cost)], [80, 300]);
});

test('a D.O. that gets its party later passes it on, and Excel cannot type over it', async () => {
  const o = ok(await owner.post('/delivery-orders', { do_number: 'DO-LATER', issue_date: day(-3), total_tons: 100 }), 201);
  const v = await truck(); const d = await driver();
  const t = ok(await owner.post('/trips', { trip_date: day(-1), vehicle_id: v.id, driver_id: d.id, delivery_order_id: o.id, weight_tons: 10, rate_per_ton: 100, status: 'delivered' }), 201);
  const p = await party();
  ok(await owner.put(`/delivery-orders/${o.id}`, { do_number: 'DO-LATER', issue_date: day(-3), factory_id: p.id, total_tons: 100 }));
  ok(await owner.put(`/trips/${t.id}`, { trip_date: t.trip_date, vehicle_id: v.id, driver_id: d.id, delivery_order_id: o.id, factory_id: '', weight_tons: 10, rate_per_ton: 100 }));
  const its = async () => (await one('SELECT factory_id FROM trips WHERE id = $1', [t.id])).factory_id;
  assert.equal(await its(), p.id);
  const result = ok(await owner.post('/trips/import', await sheet('Trips', ['trip_date', 'vehicle_no', 'driver_name', 'lr_number', 'do_number', 'factory_name', 'toll'], [[t.trip_date, v.vehicle_no, t.driver_name, t.lr_number, 'DO-LATER', 'Nobody Knows Ltd', 5]])));
  assert.equal(result.updated, 1);
  assert.equal(await its(), p.id);
});

test('booked leave survives an Excel round trip, and begins after a trip that ran into it', async () => {
  const d = await driver();
  ok(await owner.patch(`/drivers/${d.id}/status`, { status: 'vacation', vacation_from: day(5), vacation_to: day(9) }));
  ok(await owner.post('/drivers/import', await sheet('Drivers', ['name', 'status'], [[d.name, 'available']])));
  assert.equal(ok(await owner.get(`/drivers/${d.id}`)).vacation_from, day(5));
  await query("UPDATE drivers SET vacation_from = $1, vacation_to = $2 WHERE id = $3", [day(-4), day(3), d.id]);
  await query('DELETE FROM driver_status_history WHERE driver_id = $1', [d.id]);
  await query("INSERT INTO driver_status_history (driver_id, status, start_date, end_date) VALUES ($1, 'on_duty', $2, $3), ($1, 'available', $4, NULL)", [d.id, day(-8), day(-2), day(-1)]);
  await endFinishedLeave();
  const row = ok(await owner.get(`/drivers/${d.id}`));
  assert.equal(row.status, 'vacation');
  assert.deepEqual(row.history.map((h) => [h.status, h.start_date, h.end_date]).reverse(), [['on_duty', day(-8), day(-2)], ['vacation', day(-1), day(3)]]);
  refused(await owner.patch(`/drivers/${d.id}/status`, { status: 'vacation', vacation_from: day(20), vacation_to: day(22) }), 409, /on leave now/);
});

test('a shortage sheet and an invoice for the same party wait for each other', async () => {
  const p = await party(); const a = await trip({ factory_id: p.id, weight_tons: 30 }); const b = await trip({ factory_id: p.id, weight_tons: 30 });
  const billing = withTransaction((c) => createInvoice(pauseAfter(c, /FROM factories WHERE id = \$1 FOR NO KEY/), { factory_id: p.id, invoice_date: today(), gst_mode: 'none', legs: [{ trip_id: a.id, leg: 'out' }, { trip_id: b.id, leg: 'out' }] }, ownerId));
  await new Promise((r) => { setTimeout(r, 150); });
  const loaded = owner.post('/payments/reconciliation/import', await sheet('Reconciliation', ['lr_number', 'factory_weight_tons'], [[a.lr_number, 29], [b.lr_number, 28]]));
  await billing;
  assert.equal(ok(await loaded).created, 2);
  assert.equal(Number((await one('SELECT SUM(balance) AS b FROM invoice_status WHERE factory_id = $1', [p.id])).b), 5700);
});
