// Version 2.1: LR and e-way bill, pump and shop accounts, FASTag tolls, money to save, moving in from other books.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { clientFor, freshDatabase } from './helpers.js';

const drop = await freshDatabase('features');
const { today } = await import('../src/config/env.js');
const { pool, query } = await import('../src/config/db.js');
const { migrate } = await import('../src/config/migrate.js');
const { default: app } = await import('../src/app.js');
const { parseMoment } = await import('../src/services/tollService.js');

let server; let base; let as; let owner; const users = {}; let seq = 0;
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
async function login(role, extra = {}) {
  seq += 1;
  const made = ok(await owner.post('/users', { name: role, email: `${role}${seq}@example.com`, role, ...extra }), 201);
  await query('UPDATE users SET must_change_password = FALSE WHERE id = $1', [made.user.id]);
  return as(ok(await as().post('/auth/login', { login: `${role}${seq}@example.com`, password: made.temporary_password })).token);
}

before(async () => {
  await migrate({ log() {} });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
  as = clientFor(base);
  const made = ok(await as().post('/auth/setup', { code: '12345678', name: 'Papa', email: 'o@example.com', password: 'coal-trucks-42' }), 201);
  owner = as(made.token);
  for (const role of ['dispatcher', 'accountant']) users[role] = await login(role);
});
after(async () => { server.close(); server.closeAllConnections(); await pool.end(); await drop(); });

const ago = (minutes) => new Date(Date.now() - minutes * 60000 + 19800000).toISOString().slice(0, 19).replace('T', ' ');
const costs = async (id) => { const r = await one('SELECT diesel_litres, diesel_cost, toll, other_expenses FROM expenses WHERE trip_id = $1', [id]); return Object.values(r).map(Number); };
const shop = async (extra = {}) => { seq += 1; return ok(await owner.post('/suppliers', { name: `Pump ${seq}`, kind: 'pump', ...extra }), 201); };
const owes = async (id) => Number(ok(await owner.get(`/suppliers/${id}`)).balance);
const other = async (kind, vehicle) => Number((await one('SELECT COALESCE(SUM(amount), 0) AS s FROM other_costs WHERE kind = $1 AND vehicle_id = $2', [kind, vehicle])).s);

test('a pump slip fills the trip it belongs to, and leaves with it', async () => {
  const pump = await shop({ opening_balance: 1000 }); const t = await trip({ status: 'in_transit', trip_date: day(-1) });
  const slip = ok(await owner.post(`/suppliers/${pump.id}/bills`, { entry_date: today(), vehicle_id: t.vehicle_id, litres: 100, amount: 9450.5, bill_no: 'S-1' }), 201);
  assert.equal(slip.lr_number, t.lr_number);
  assert.deepEqual(await costs(t.id), [100, 9450.5, 0, 0]);
  assert.equal(await owes(pump.id), 10450.5);
  refused(await owner.post(`/suppliers/${pump.id}/bills`, { entry_date: today(), vehicle_id: t.vehicle_id, litres: 100, amount: 9450.5, bill_no: 's-1' }), 409, /already recorded/);
  ok(await owner.del(`/suppliers/entries/${slip.id}`));
  assert.deepEqual(await costs(t.id), [0, 0, 0, 0]);
  assert.equal(await owes(pump.id), 1000);
});

test('diesel typed on the trip before its slip arrives is not counted twice', async () => {
  const pump = await shop(); const t = await trip({ expense: { diesel_litres: 150, diesel_cost: 14000 } });
  const a = ok(await owner.post(`/suppliers/${pump.id}/bills`, { entry_date: day(-1), vehicle_id: t.vehicle_id, litres: 90, amount: 8400 }), 201);
  const b = ok(await owner.post(`/suppliers/${pump.id}/bills`, { entry_date: day(-1), vehicle_id: t.vehicle_id, litres: 60, amount: 5600 }), 201);
  const c = ok(await owner.post(`/suppliers/${pump.id}/bills`, { entry_date: day(-1), vehicle_id: t.vehicle_id, litres: 40, amount: 3700 }), 201);
  assert.deepEqual([a.went_to, b.went_to, c.went_to], ['typed', 'typed', 'trip']);
  assert.deepEqual((await costs(t.id)).slice(0, 2), [190, 17700]);
  assert.equal(await owes(pump.id), 17700, 'the pump is owed for all three');
  assert.equal(await other('shops', t.vehicle_id), 0);
});

test('a slip for a closed trip, or for no trip, counts on the truck and nowhere else', async () => {
  const pump = await shop(); const t = await trip(); ok(await move(t.id, 'closed'));
  assert.equal(ok(await owner.post(`/suppliers/${pump.id}/bills`, { entry_date: day(-1), vehicle_id: t.vehicle_id, litres: 10, amount: 900 }), 201).went_to, 'truck');
  assert.deepEqual(await costs(t.id), [0, 0, 0, 0]);
  assert.equal(await other('shops', t.vehicle_id), 900);
  const report = ok(await owner.get(`/reports/summary?from=${day(-1)}&to=${today()}`)).trucks.find((v) => v.vehicle_id === t.vehicle_id);
  assert.equal(Number(report.net_profit), Number(t.freight) - 900);
});

test('a cancelled trip hands its diesel and tolls to the truck, and takes none back when restored', async () => {
  const pump = await shop(); const t = await trip({ status: 'in_transit', trip_date: today() }); const v = await one('SELECT vehicle_no FROM vehicles WHERE id = $1', [t.vehicle_id]);
  ok(await owner.post(`/suppliers/${pump.id}/bills`, { entry_date: today(), vehicle_id: t.vehicle_id, litres: 50, amount: 4700 }), 201);
  ok(await owner.post('/tolls/import', csv(`Transaction Date,Vehicle No,Plaza Name,Amount\n${ago(20)},${v.vehicle_no},Bilaspur,260\n`)));
  assert.deepEqual(await costs(t.id), [50, 4700, 260, 0]);
  ok(await move(t.id, 'cancelled', { reason: 'mine shut' }));
  assert.deepEqual([await other('shops', t.vehicle_id), await other('tolls', t.vehicle_id)], [4700, 260]);
  ok(await move(t.id, 'planned'));
  assert.deepEqual(await costs(t.id), [0, 0, 0, 0]);
  assert.equal(await owes(pump.id), 4700);
});

test('a pasted pump bill: good rows saved once, the rest explained', async () => {
  const pump = await shop(); const t = await trip(); const v = await one('SELECT vehicle_no FROM vehicles WHERE id = $1', [t.vehicle_id]);
  const rows = [{ entry_date: day(-1), vehicle_no: v.vehicle_no.toLowerCase(), litres: '120', amount: '11280', bill_no: '71' }, { entry_date: day(-1), vehicle_no: 'XX00AA0000', litres: 1, amount: 1 }, { entry_date: day(3), vehicle_no: v.vehicle_no, litres: 5, amount: 400 }, { entry_date: day(-1), vehicle_no: v.vehicle_no, litres: 'x', amount: 400 }];
  const first = ok(await owner.post(`/suppliers/${pump.id}/bills/bulk`, { rows }), 200);
  assert.deepEqual([first.added, first.trip, first.total, first.skipped.length], [1, 1, 11280, 3]);
  const again = ok(await owner.post(`/suppliers/${pump.id}/bills/bulk`, { rows: rows.slice(0, 1) }));
  assert.deepEqual([again.added, again.skipped[0].reason], [0, 'Already recorded']);
});

test('paying a shop reaches the bank book, workshop jobs can go on its account', async () => {
  const account = await bank(); const s = await shop({ kind: 'workshop' }); const v = await truck();
  const job = { vehicle_id: v.id, opened_on: day(-2), closed_on: day(-1), description: 'Clutch', parts_cost: 6000, labour_cost: 1500, supplier_id: s.id };
  refused(await owner.post('/maintenance', { ...job, bank_account_id: account.id }), 400, /not both/);
  ok(await owner.post('/maintenance', job), 201);
  assert.equal(await owes(s.id), 7500);
  assert.equal(await other('workshop', v.id) + await other('shops', v.id), 7500, 'one cost, not two');
  const paid = ok(await owner.post(`/suppliers/${s.id}/payments`, { entry_date: today(), amount: 7000, bank_account_id: account.id }), 201);
  ok(await owner.post(`/suppliers/${s.id}/payments`, { entry_date: today(), amount: 500, kind: 'discount' }), 201);
  assert.deepEqual([await owes(s.id), await balance(account.id)], [0, -7000]);
  refused(await users.dispatcher.del(`/suppliers/entries/${paid.id}`), 403);
  refused(await users.dispatcher.post(`/suppliers/${s.id}/payments`, { entry_date: today(), amount: 5, bank_account_id: account.id }), 403);
  ok(await owner.del(`/suppliers/entries/${paid.id}`));
  assert.deepEqual([await owes(s.id), await balance(account.id)], [7000, 0]);
  const page = ok(await owner.get(`/suppliers/${s.id}?from=${today()}`));
  assert.deepEqual([Number(page.opening), Number(page.closing)], [7500, 7000]);
  assert.equal(ok(await owner.del(`/suppliers/${s.id}`)).mode, 'archived');
});

test('FASTag statement: tolls find their trip by time, once', async () => {
  const v = await truck(); const d = await driver(); const p = await party();
  const make = async (back, hours) => { const t = ok(await owner.post('/trips', { trip_date: day(back), vehicle_id: v.id, driver_id: d.id, factory_id: p.id, weight_tons: 10, rate_per_ton: 100, status: 'delivered' }), 201); await query("UPDATE trips SET loaded_at = $2::timestamptz, delivered_at = $2::timestamptz + $3 * INTERVAL '1 hour' WHERE id = $1", [t.id, `${day(back)}T10:00:00+05:30`, hours]); return t; };
  const a = await make(-10, 20); const b = await make(-5, 10);
  const nice = v.vehicle_no.replace(/^(..)(..)(..)/, '$1 $2 $3 ');
  const text = `ICICI FASTag\nCustomer,Test\nTransaction Date Time,Vehicle No.,Transaction Type,Toll Plaza Name,Amount (Rs.),Transaction ID\n`
    + `"${day(-10).split('-').reverse().join('-')} 14:05:10",${nice},Debit,Lohara,"1,260.00",T1\n${day(-9).split('-').reverse().join('/')} 11:40 PM,${nice},Debit,Lohara,300,T2\n`
    + `${day(-5)} 11:00:00,${nice},Debit,Baloda,200,T3\n${day(-7)} 23:00:00,${nice},Debit,Raigarh,90,T4\n${day(-6)},${nice},Recharge,Bank,5000,T5\n${day(-5)} 12:00:00,ZZ99ZZ9999,Debit,Baloda,200,T6\n`;
  const preview = ok(await owner.post('/tolls/import/preview', csv(text)));
  assert.deepEqual([preview.created, preview.failed, preview.no_trip], [4, 1, 1]);
  const done = ok(await owner.post('/tolls/import', csv(text)));
  assert.deepEqual([(await costs(a.id))[2], (await costs(b.id))[2], await other('tolls', v.id)], [1560, 200, 90]);
  assert.equal(ok(await owner.post('/tolls/import', csv(text))).duplicates, 4);
  const leaks = ok(await owner.get(`/reports/leaks?from=${day(-12)}&to=${today()}`)).lines.find((l) => l.key === 'bare');
  assert.equal(Number(leaks.rows.find((r) => r.label === v.vehicle_no).amount), 90);
  ok(await owner.del(`/tolls/batch/${done.batch_id}`));
  assert.deepEqual([(await costs(a.id))[2], (await costs(b.id))[2], await other('tolls', v.id)], [0, 0, 0]);
});

test('a toll typed by hand is left alone by the FASTag file', async () => {
  const t = await trip({ status: 'in_transit', trip_date: today(), expense: { toll: 500 } }); const v = await one('SELECT vehicle_no FROM vehicles WHERE id = $1', [t.vehicle_id]);
  const done = ok(await owner.post('/tolls/import', csv(`Date,Time,Vehicle,Plaza,Debit,Credit\n${ago(30).replace(' ', ',')},${v.vehicle_no},A,250,\n${ago(28).replace(' ', ',')},${v.vehicle_no},A,250,\n${ago(27).replace(' ', ',')},${v.vehicle_no},Wallet,,900\n`)));
  assert.deepEqual([done.created, done.kept_typed], [2, [t.lr_number]]);
  assert.equal((await costs(t.id))[2], 500);
  assert.equal(await other('tolls', t.vehicle_id), 0);
  const twice = ok(await owner.get(`/reports/leaks?from=${today()}&to=${today()}`)).lines.find((l) => l.key === 'twice');
  assert.equal(twice.rows.filter((r) => r.label === v.vehicle_no).length, 1);
});

test('dates in FASTag files are India time', () => {
  assert.equal(parseMoment('24-12-2026 10:22:33'), '2026-12-24T10:22:33+05:30');
  assert.equal(parseMoment('24/12/2026 12:05 AM'), '2026-12-24T00:05:00+05:30');
  assert.equal(parseMoment('24 Dec 2026', '9:05 pm'), '2026-12-24T21:05:00+05:30');
  assert.equal(parseMoment(new Date('2026-12-24T10:22:33Z')), '2026-12-24T10:22:33+05:30');
  assert.equal(parseMoment('2026-12-24T10:22:33'), '2026-12-24T10:22:33+05:30');
  assert.throws(() => parseMoment('24/12/2026 25:10'));
});

test('LR and e-way bill: number checked, alert before it ends, no rates on the paper', async () => {
  const t = await trip({ status: 'in_transit', trip_date: today(), goods: 'Steam coal G11' });
  refused(await users.dispatcher.patch(`/trips/${t.id}/eway`, { eway_bill_no: '123' }), 400, /12 digits/);
  ok(await users.dispatcher.patch(`/trips/${t.id}/eway`, { eway_bill_no: '1234 5678 9012', eway_valid_until: day(1) }));
  const mine = async () => ok(await owner.get('/board/alerts')).find((a) => a.kind === 'eway' && a.link.endsWith(t.id));
  assert.equal((await mine()).severity, 'medium');
  ok(await users.dispatcher.patch(`/trips/${t.id}/eway`, { eway_bill_no: '123456789012', eway_valid_until: today() }));
  assert.equal((await mine()).severity, 'high');
  const paper = ok(await users.dispatcher.get(`/trips/${t.id}/lr`));
  assert.deepEqual([paper.trip.goods, paper.trip.eway_bill_no], ['Steam coal G11', '123456789012']);
  assert.doesNotMatch(JSON.stringify(paper), /rate|freight|profit/);
  ok(await owner.put(`/trips/${t.id}`, { trip_date: today(), vehicle_id: t.vehicle_id, driver_id: t.driver_id, factory_id: t.factory_id }));
  assert.equal(ok(await owner.get(`/trips/${t.id}`)).eway_bill_no, '123456789012', 'an older phone that does not know the field keeps it');
  ok(await move(t.id, 'delivered'));
  assert.equal(await mine(), undefined);
});

test('money from the old books waits until someone says it may be used', async () => {
  const p = await party();
  await query("INSERT INTO payments (factory_id, payment_date, amount, from_old_books) VALUES ($1, $2, 700, TRUE)", [p.id, day(-90)]);
  const invoice = ok(await bill(await trip({ factory_id: p.id })), 201);
  assert.equal(Number(ok(await owner.get(`/invoices/${invoice.id}`)).balance), 1000);
  const old = ok(await owner.get(`/payments?factoryId=${p.id}`))[0];
  assert.equal(old.from_old_books, true);
  ok(await owner.post(`/payments/${old.id}/use`));
  assert.equal(Number(ok(await owner.get(`/invoices/${invoice.id}`)).balance), 300);
  refused(await owner.post(`/payments/${old.id}/use`), 409);
});

test('invoice numbers can go on from the old book', async () => {
  const settings = ok(await owner.get('/settings')); const save = (extra) => owner.put('/settings', { ...settings, address: '', ...extra });
  ok(await save({ invoice_start: 215 }));
  assert.match(ok(await bill(await trip()), 201).invoice_no, /\/0215$/);
  assert.match(ok(await bill(await trip()), 201).invoice_no, /\/0216$/);
  ok(await save({ invoice_start: 215, company_name: 'Saved again' }));
  refused(await save({ invoice_start: 10 }), 400, /already exists/);
});

test('reports count only trips that have left the mine', async () => {
  const before = ok(await owner.get(`/reports/summary?from=${today()}&to=${today()}`)).totals;
  const t = await trip({ status: 'planned', trip_date: today(), expense: { toll: 5 } });
  const same = ok(await owner.get(`/reports/summary?from=${today()}&to=${today()}`)).totals;
  assert.deepEqual([same.trips, same.freight], [before.trips, before.freight]);
  ok(await move(t.id, 'in_transit'));
  assert.equal(Number(ok(await owner.get(`/reports/summary?from=${today()}&to=${today()}`)).totals.freight), Number(before.freight) + 1000);
});

test('money to save: every line opens, adds up, and names no figure to people without access', async () => {
  const r = await one('SELECT id FROM routes LIMIT 1'); assert.equal(r, undefined);
  const mine = ok(await owner.post('/mines', { name: 'Leak Mine' }), 201); const p = await party();
  ok(await owner.post('/routes', { mine_id: mine.id, factory_id: p.id, distance_km: 200, expected_diesel_litres: 60 }), 201);
  const t = await trip({ mine_id: mine.id, factory_id: p.id, received_tons: 9, expense: { diesel_litres: 80, diesel_cost: 8000 } });
  const page = ok(await owner.get(`/reports/leaks?from=${day(-3)}&to=${today()}`));
  const row = (k) => page.lines.find((l) => l.key === k).rows.find((x) => x.link === `/trips/${t.id}`);
  assert.deepEqual([Number(row('diesel').amount), Number(row('shortage').amount), Number(row('losing').amount)], [2000, 100, 7000]);
  assert.equal(page.lost, page.lines.filter((l) => l.group === 'lost' && !l.guess).reduce((s, l) => s + l.amount, 0));
  refused(await users.dispatcher.get('/reports/leaks'), 403);
  refused(await owner.get(`/reports/leaks?from=${today()}&to=${day(-3)}`), 400);
});

test('a trip form opened before a slip arrived cannot wipe the slip', async () => {
  const pump = await shop(); const t = await trip({ status: 'in_transit', trip_date: today(), weight_tons: 12 });
  const seen = ok(await owner.get(`/trips/${t.id}`));
  ok(await owner.post(`/suppliers/${pump.id}/bills`, { entry_date: today(), vehicle_id: t.vehicle_id, litres: 10, amount: 950 }), 201);
  refused(await owner.put(`/trips/${t.id}`, { trip_date: t.trip_date, vehicle_id: t.vehicle_id, driver_id: t.driver_id, updated_at: seen.updated_at, expense: { diesel_litres: 0, diesel_cost: 0 } }), 409, /Someone else/);
  assert.deepEqual((await costs(t.id)).slice(0, 2), [10, 950]);
});
