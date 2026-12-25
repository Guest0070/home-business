// Version 2.3: planning, rates, collections, payroll, tyres, service, safety, credit notes, stronger sign-in and the copy outside.
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import jwt from 'jsonwebtoken';
import { clientFor, freshDatabase } from './helpers.js';

const drop = await freshDatabase('first21');
const files = await mkdtemp(path.join(os.tmpdir(), 'tms21-'));
process.env.BACKUP_DIR = path.join(files, 'backups');
const { today } = await import('../src/config/env.js');
const { pool, query } = await import('../src/config/db.js');
const { migrate } = await import('../src/config/migrate.js');
const { default: app } = await import('../src/app.js');
const { resetAttempts } = await import('../src/services/authService.js');
const { codeAt, stepNow } = await import('../src/services/twoStep.js');
const { copyKey, decryptFile, encryptFile, outsideStatus } = await import('../src/services/outsideCopy.js');
const { backupTrouble } = await import('../src/services/backupService.js');

let server; let base; let as; let owner; const users = {}; let seq = 0;
const day = (offset, from = today()) => { const d = new Date(`${from}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
const month = (offset) => { const d = new Date(`${today().slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + offset); return d.toISOString().slice(0, 7); };
const ok = (res, status = 200) => { assert.equal(res.status, status, JSON.stringify(res.body)); return res.body; };
const refused = (res, status, words) => { assert.equal(res.status, status, JSON.stringify(res.body)); if (words) assert.match(res.body.message, words); return res.body; };
const one = async (sql, args) => (await query(sql, args)).rows[0];
const truck = async (extra = {}) => { seq += 1; return ok(await owner.post('/vehicles', { vehicle_no: `FT${String(seq % 100).padStart(2, '0')}ZZ${1000 + seq}`, ownership: 'own', ...extra }), 201); };
const driver = async (extra = {}) => { seq += 1; return ok(await owner.post('/drivers', { name: `Driver ${seq}`, ...extra }), 201); };
const party = async (extra = {}) => { seq += 1; return ok(await owner.post('/factories', { name: `Party ${seq}`, ...extra }), 201); };
const mine = async (extra = {}) => { seq += 1; return ok(await owner.post('/mines', { name: `Mine ${seq}`, ...extra }), 201); };
const order = async (extra = {}) => { seq += 1; return ok(await owner.post('/delivery-orders', { do_number: `D-${seq}`, issue_date: day(-10), total_tons: 1000, ...extra }), 201); };
const bank = async () => { seq += 1; return ok(await owner.post('/banking/accounts', { account_name: `Bank ${seq}`, bank_name: 'SBI', opening_balance: 0 }), 201); };
const balance = async (id) => Number((await one('SELECT current_balance AS b FROM bank_account_balances WHERE bank_account_id = $1', [id])).b);
async function trip(extra = {}) {
  return ok(await owner.post('/trips', { trip_date: day(-1), vehicle_id: extra.vehicle_id || (await truck()).id, driver_id: extra.driver_id || (await driver()).id, factory_id: extra.factory_id || (await party()).id, weight_tons: 10, rate_per_ton: 100, status: 'delivered', ...extra }), 201);
}
const move = (id, status, extra = {}) => owner.post(`/trips/${id}/status`, { status, ...extra });
const paper = async (vehicle, type, due) => ok(await owner.post('/compliance', { vehicle_id: vehicle, document_type: type, due_date: due }), 201);
const costs = async (id) => { const r = await one('SELECT diesel_litres, diesel_cost, toll, other_expenses FROM expenses WHERE trip_id = $1', [id]); return Object.values(r).map(Number); };
const cash = async (id) => Number((await one('SELECT balance FROM driver_cash WHERE driver_id = $1', [id])).balance);
const alerts = async (who, kind) => ok(await who.get('/board/alerts')).filter((a) => a.kind === kind);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('a photo')]);
const form = (fields, file) => { const f = new FormData(); Object.entries(fields).forEach(([k, v]) => f.append(k, v)); if (file) f.append('file', new Blob([file]), 'bill.jpg'); return f; };
async function excel(rows) {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Sheet1'); const keys = [...new Set(rows.flatMap(Object.keys))];
  ws.addRow(keys); for (const r of rows) ws.addRow(keys.map((k) => r[k] ?? ''));
  const f = new FormData(); f.append('file', new Blob([await wb.xlsx.writeBuffer()]), 'file.xlsx'); return f;
}
async function login(role, extra = {}) {
  seq += 1; const email = `${role}${seq}@example.com`;
  const made = ok(await owner.post('/users', { name: role, email, role, ...extra }), 201);
  await query('UPDATE users SET must_change_password = FALSE WHERE id = $1', [made.user.id]);
  const session = ok(await as().post('/auth/login', { login: email, password: made.temporary_password }));
  return Object.assign(as(session.token), { id: made.user.id, email, password: made.temporary_password, token: session.token });
}
const invoice = async (t, extra = {}) => ok(await owner.post('/invoices', { factory_id: t.factory_id, invoice_date: today(), gst_mode: 'none', legs: [{ trip_id: t.id, leg: 'out' }], ...extra }), 201);
const due = async (id) => Number(ok(await owner.get(`/invoices/${id}`)).balance);

before(async () => {
  await migrate({ log() {} });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
  as = clientFor(base);
  owner = as(ok(await as().post('/auth/setup', { code: '12345678', name: 'Papa', email: 'o@example.com', password: 'coal-trucks-42' }), 201).token);
  for (const role of ['manager', 'accountant', 'dispatcher', 'viewer']) users[role] = await login(role);
  users.driver = await login('driver', { driver_id: (await driver({ name: 'Phone Driver' })).id });
});
after(async () => { server.close(); server.closeAllConnections(); await pool.end(); await drop(); await rm(files, { recursive: true, force: true }); });

// ---------------------------------------------------------------- who may do what
test('every new route answers only the roles it is meant for, and never with a crash', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const office = ['admin', 'manager', 'accountant']; const ops = ['admin', 'manager', 'accountant', 'dispatcher', 'viewer']; const cashiers = ['admin', 'manager', 'accountant', 'dispatcher']; const fleet = ['admin', 'manager', 'dispatcher']; const bosses = ['admin', 'manager'];
  const rules = [
    ['get', '/claims', cashiers], ['post', `/claims/${id}/accept`, cashiers], ['post', `/claims/${id}/refuse`, cashiers], ['post', `/claims/${id}/undo`, cashiers],
    ['get', '/collections', office], ['get', `/collections/${id}`, office], ['post', `/collections/${id}`, office],
    ['get', '/salaries/loans', office], ['post', '/salaries/loans', office], ['del', `/salaries/loans/${id}`, office], ['get', `/salaries/${month(0)}`, office], ['post', `/salaries/${month(0)}`, office], ['get', `/salaries/slip/${id}`, office], ['del', `/salaries/slip/${id}`, office],
    ['get', '/plan', ops], ['post', '/plan', cashiers], ['get', '/trips/eway', ops], ['get', '/trips/ready', ops],
    ['get', '/rates', office], ['get', '/rates/for', office], ['post', '/rates', bosses], ['put', `/rates/${id}`, bosses], ['del', `/rates/${id}`, bosses], ['post', '/rates/diesel', office],
    ['get', '/quotes', office], ['get', '/quotes/basis?km=100', office], ['post', '/quotes', office], ['del', `/quotes/${id}`, office], ['get', '/cashflow', office],
    ['get', '/tyres', ops], ['get', `/tyres/${id}`, ops], ['post', '/tyres', fleet], ['post', `/tyres/${id}/move`, fleet],
    ['get', '/service', ops], ['post', '/service/readings', fleet], ['post', '/service/done', fleet], ['post', '/service/items', fleet], ['put', `/service/items/${id}`, fleet],
    ['get', '/checks', ops], ['post', `/checks/${id}/answer`, fleet], ['get', '/accidents', ops], ['post', '/accidents', fleet], ['put', `/accidents/${id}`, fleet],
    ['post', `/invoices/${id}/notes`, office], ['patch', `/invoices/${id}/dispute`, office], ['get', '/exports/credit-notes?format=json', office],
    ['post', '/settings/backups/test', ['admin']], ['post', `/users/${id}/clear-two-step`, ['admin']],
    ['get', '/me', ['driver']], ['get', '/me/claims', ['driver']], ['get', '/me/salary', ['driver']], ['post', `/me/trips/${id}/claim`, ['driver']], ['post', `/me/trips/${id}/check`, ['driver']],
    ['get', '/auth/devices', ['admin', 'manager', 'accountant', 'dispatcher', 'viewer', 'driver']]
  ];
  const all = { admin: owner, ...users }; const wrong = [];
  for (const [method, url, allowed] of rules) {
    assert.equal((await as()[method](url, method === 'get' || method === 'del' ? undefined : {})).status, 401, url);
    for (const [role, who] of Object.entries(all)) {
      const res = await who[method](url, method === 'get' || method === 'del' ? undefined : {});
      if ((res.status !== 403) !== allowed.includes(role)) wrong.push(`${role} ${method} ${url}: ${res.status}`);
      if (res.status >= 500 && !url.includes('backups')) wrong.push(`${role} ${method} ${url} crashed: ${res.status}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('nonsense gets a plain refusal, not a crash', async () => {
  const id = '00000000-0000-4000-8000-000000000001'; const v = await truck(); const d = await driver();
  const list = [
    ['get', '/trips/ready'], ['get', '/trips/ready?vehicle_id=x'], ['get', '/plan?date=2026-02-31'], ['get', '/plan?date=x'], ['get', '/rates/for?mine_id=x&factory_id=y'], ['get', '/rates/for?date=9999-99-99'], ['get', '/quotes/basis?km=x'], ['get', '/quotes/basis?km=1e99'],
    ['get', '/salaries/2026-13'], ['get', '/salaries/x'], ['get', '/checks?vehicleId=x'], ['get', '/claims?status=x'], ['get', '/collections/x'],
    ['post', `/collections/${id}`, { note: 'hello' }], ['post', '/rates', { mine_id: id, factory_id: id, from_date: today(), rate: 5 }], ['post', '/rates/diesel', { price_on: today(), price: 1e9 }],
    ['post', '/quotes', { name: 'x y', km: 1e10, tons: 1, rate: 1, cost: 1, inputs: {} }], ['post', '/tyres', { serial_nos: ' , ', bought_on: today() }], ['post', '/tyres', { serial_nos: 'A1', bought_on: today(), price: 1, supplier_id: id }],
    ['post', '/service/readings', { rows: [{ vehicle_id: id, km: 10 }], read_on: today() }], ['post', '/service/done', { vehicle_id: v.id, item_ids: [id], done_on: today(), km: 10 }], ['post', '/service/items', { name: 'Oil', every_km: 5 }],
    ['post', '/accidents', { vehicle_id: id, happened_on: today(), what_happened: 'bump', next_on: today() }], ['post', '/plan', { date: today(), rows: [{ vehicle_id: v.id, driver_id: d.id, delivery_order_id: id }] }],
    ['post', '/salaries/loans', { driver_id: id, given_on: today(), amount: 10, monthly_cut: 5 }], ['post', `/salaries/${month(-1)}`, { paid_on: today(), rows: [{ driver_id: id, expect: 0 }] }]
  ];
  const bad = [];
  for (const [method, url, data] of list) { const res = await owner[method](url, data); if (res.status >= 500 || (method === 'post' && res.status < 400)) bad.push([url, res.status, res.body.message]); }
  assert.deepEqual(bad, []);
});

// ---------------------------------------------------------------- shortage limits
test('only what is above the party’s limit is a loss, on every page and in the sheet import', async () => {
  const p = await party({ shortage_allow_pct: 1 }); const m = await mine();
  const inside = await trip({ factory_id: p.id, mine_id: m.id, weight_tons: 30, received_tons: 29.8 });
  const above = await trip({ factory_id: p.id, mine_id: m.id, weight_tons: 30, received_tons: 29.2 });
  const over = async (id) => { const r = await one('SELECT shortage_tons, shortage_over_tons FROM trip_financials WHERE id = $1', [id]); return Object.values(r).map(Number); };
  assert.deepEqual([await over(inside.id), await over(above.id)], [[0.2, 0], [0.8, 0.5]]);
  const lines = ok(await owner.get(`/reports/leaks?from=${day(-2)}&to=${today()}`)).lines.find((l) => l.key === 'shortage').rows;
  assert.equal(lines.find((r) => r.link === `/trips/${inside.id}`), undefined);
  assert.equal(Number(lines.find((r) => r.link === `/trips/${above.id}`).amount), 50);
  const a = await trip({ factory_id: p.id, weight_tons: 30 }); const b = await trip({ factory_id: p.id, weight_tons: 30 }); const free = await trip({ weight_tons: 30 });
  const rows = [a, b, free].map((t, i) => ({ lr_number: t.lr_number, factory_weight_tons: [29.7, 29.2, 29.7][i] }));
  const preview = ok(await owner.post('/payments/reconciliation/import/preview', await excel(rows)));
  assert.deepEqual(preview.rows.map((r) => Number(r.deduction_amount)), [0, 50, 30]);
  ok(await owner.post('/payments/reconciliation/import', await excel(rows)));
  assert.deepEqual((await query("SELECT amount FROM payments WHERE factory_id = $1 AND payment_type = 'shortage_deduction'", [p.id])).rows.map((r) => Number(r.amount)), [50]);
  const full = { name: p.name, shortage_allow_pct: '' };
  assert.equal(Number(ok(await owner.put(`/factories/${p.id}`, full)).shortage_allow_pct), 0, 'an emptied box means no allowance');
  ok(await owner.put(`/factories/${p.id}`, { name: p.name, shortage_allow_pct: 0.5 }));
  assert.equal(Number(ok(await owner.put(`/factories/${p.id}`, { name: p.name })).shortage_allow_pct), 0.5, 'an older screen that does not know the field keeps it');
  refused(await owner.put(`/factories/${p.id}`, { name: p.name, shortage_allow_pct: 21 }), 400);
});

// ---------------------------------------------------------------- ready check
test('an ended paper stops the trip, whoever starts it and from wherever', async () => {
  const v = await truck(); const d = await driver(); const p = await party(); await paper(v.id, 'insurance', day(-1));
  const start = { trip_date: today(), vehicle_id: v.id, driver_id: d.id, factory_id: p.id, status: 'in_transit' };
  assert.deepEqual(refused(await owner.post('/trips', start), 409, /Insurance ended/).details.notReady.length, 1);
  refused(await users.dispatcher.post('/trips', { ...start, start_reason: 'they know us' }), 403, /owner or a manager/);
  refused(await owner.post('/trips', { ...start, start_reason: '   ' }), 409);
  const sheet = { lr_number: '', trip_date: today().split('-').reverse().join('/'), vehicle_no: v.vehicle_no, driver_name: d.name, factory_name: p.name, status: 'in transit', weight_tons: 10 };
  const imported = ok(await owner.post('/trips/import', await excel([sheet])));
  assert.deepEqual([imported.created, imported.failed], [0, 1]); assert.match(imported.errors[0].errors[0], /Insurance ended/);
  // planned, then started
  const t = ok(await users.dispatcher.post('/trips', { ...start, status: 'planned' }), 201);
  refused(await users.dispatcher.post(`/trips/${t.id}/status`, { status: 'loading' }), 409, /Insurance/);
  refused(await users.dispatcher.post(`/trips/${t.id}/status`, { status: 'in_transit', start_reason: 'x y z' }), 403);
  // a good truck on the road is not swapped for the bad one
  const good = await trip({ status: 'in_transit', trip_date: today() });
  refused(await owner.put(`/trips/${good.id}`, { trip_date: today(), vehicle_id: v.id, driver_id: good.driver_id }), 409, /Insurance/);
  const gone = ok(await move(t.id, 'in_transit', { start_reason: 'Renewed, paper comes tonight' }));
  assert.match(gone.start_override, /Renewed, paper comes tonight \(Insurance ended/);
  assert.equal((await one('SELECT start_override_by AS u FROM trips WHERE id = $1', [t.id])).u, ok(await owner.get('/auth/me')).user.id);
  assert.match(ok(await owner.get(`/trips/${t.id}`)).start_override, /Renewed/);
});

test('papers and licence must last there and back', async () => {
  const v = await truck(); const d = await driver({ license_expiry: day(5) }); const p = await party(); const m = await mine(); await paper(v.id, 'fitness', day(5));
  const ask = async (km) => ok(await owner.get(`/trips/ready?vehicle_id=${v.id}&driver_id=${d.id}&mine_id=${m.id}&factory_id=${p.id}&km=${km}`));
  assert.deepEqual([(await ask(300)).stop, (await ask(300)).until], [[], day(2)]);
  const far = await ask(900);
  assert.deepEqual([far.until, far.stop.length], [day(6), 2]);
  assert.match(far.stop.join(), /Fitness certificate ends.*driving licence ends/);
  // real trips on this route count more than the distance
  for (const n of [20, 15]) { const t = await trip({ mine_id: m.id, factory_id: p.id, trip_date: day(-n) }); await query("UPDATE trips SET delivered_at = trip_date + 1 + INTERVAL '10 hours' WHERE id = $1", [t.id]); }
  assert.deepEqual([(await ask(900)).days, (await ask(900)).stop], [1, []]);
  const heavy = await truck({ capacity_tons: 20 });
  assert.match(ok(await owner.get(`/trips/ready?vehicle_id=${heavy.id}&tons=25`)).warn.join(), /25 t is more/);
  // PUC needs two days in hand even for a short trip
  await paper(heavy.id, 'pollution_certificate', day(2));
  assert.match(ok(await owner.get(`/trips/ready?vehicle_id=${heavy.id}`)).stop.join(), /PUC/);
});

test('bad brakes stop the truck until the office answers, and no reason helps', async () => {
  const d = await driver(); const phone = await login('driver', { driver_id: d.id }); const v = await truck(); const p = await party();
  const t = ok(await owner.post('/trips', { trip_date: today(), vehicle_id: v.id, driver_id: d.id, factory_id: p.id, weight_tons: 10, status: 'loading' }), 201);
  const ref = 'phone-check-0001';
  ok(await phone.post(`/me/trips/${t.id}/check`, form({ faults: 'brakes,lights', notes: 'soft pedal', odometer_km: 120000, ref }, jpeg)), 201);
  ok(await phone.post(`/me/trips/${t.id}/check`, form({ faults: 'brakes,lights', notes: 'soft pedal', odometer_km: 120000, ref }, jpeg)), 201);
  const mineOnly = ok(await owner.get(`/checks?vehicleId=${v.id}`));
  assert.deepEqual([mineOnly.length, mineOnly[0].status, mineOnly[0].photos.length], [1, 'open', 1]);
  refused(await phone.post(`/me/trips/${t.id}/status`, { status: 'in_transit' }), 409, /bad brakes/);
  refused(await move(t.id, 'in_transit', { start_reason: 'go anyway' }), 409, /Answer his report/);
  ok(await move(t.id, 'planned'));
  refused(await move(t.id, 'loading', { start_reason: 'go anyway' }), 409, /bad brakes/);
  assert.equal((await alerts(users.viewer, 'check')).find((a) => a.vehicle_no === v.vehicle_no).severity, 'high');
  ok(await users.dispatcher.post(`/checks/${mineOnly[0].id}/answer`, { answer: 'Pads changed', workshop: true, off_road: true }));
  refused(await users.dispatcher.post(`/checks/${mineOnly[0].id}/answer`, { answer: 'Pads changed' }), 409, /already answered/);
  assert.equal((await one('SELECT status FROM vehicles WHERE id = $1', [v.id])).status, 'repair');
  const job = await one('SELECT * FROM maintenance_jobs WHERE vehicle_id = $1', [v.id]);
  assert.deepEqual([job.odometer_km, /brakes, lights/.test(job.description)], [120000, true]);
  ok(await owner.put(`/maintenance/${job.id}`, { vehicle_id: v.id, opened_on: today(), closed_on: today(), description: 'Pads' }));
  ok(await move(t.id, 'in_transit'));
  // on the road: a report opens a job but does not park the truck in the workshop
  ok(await phone.post(`/me/trips/${t.id}/check`, { faults: [], notes: 'smoke from the engine', ref: 'phone-check-0002' }), 201);
  const again = ok(await owner.get(`/checks?vehicleId=${v.id}`)).find((c) => c.status === 'open');
  assert.match((await alerts(owner, 'check')).find((a) => a.vehicle_no === v.vehicle_no).title, /Driver reports: \w/);
  ok(await owner.post(`/checks/${again.id}/answer`, { answer: 'Come in tonight', workshop: true, off_road: true }));
  assert.equal((await one('SELECT status FROM vehicles WHERE id = $1', [v.id])).status, 'on_trip');
  ok(await phone.post(`/me/trips/${t.id}/check`, { faults: [], ref: 'phone-check-0003' }), 201);
  assert.equal(ok(await phone.get('/me')).current[0].checked_today, true);
  assert.equal(ok(await owner.get(`/checks?vehicleId=${v.id}`)).length, 2, 'all fine is not in the list of reports');
  assert.equal(ok(await owner.get(`/checks?vehicleId=${v.id}&all=true`)).length, 3);
  refused(await users.driver.post(`/me/trips/${t.id}/check`, { faults: [], ref: 'phone-check-0004' }), 404, /not yours/);
});

// ---------------------------------------------------------------- freight rates
test('the agreed rate fills a trip only when nothing better is known, and moves with diesel to the paisa', async () => {
  const m = await mine(); const p = await party(); const v = await truck(); const d = await driver();
  const make = async (extra) => Number(ok(await owner.post('/trips', { trip_date: today(), vehicle_id: v.id, driver_id: d.id, mine_id: m.id, factory_id: p.id, weight_tons: 10, ...extra }), 201).rate_per_ton);
  assert.equal(await make({}), 0, 'no list, no rate');
  const rate = (extra) => owner.post('/rates', { mine_id: m.id, factory_id: p.id, from_date: day(-30), rate: 1000, ...extra });
  ok(await rate(), 201);
  refused(await rate(), 409, /already a rate/);
  ok(await rate({ from_date: day(-5), rate: 1281.4, base_diesel: 90, diesel_share: 40 }), 201);
  refused(await rate({ from_date: day(-4), base_diesel: 90 }), 400, /both/);
  assert.equal(await make({ trip_date: day(-10) }), 1000);
  assert.equal(await make({}), 1281.4, 'no diesel price known yet');
  ok(await users.accountant.post('/rates/diesel', { price_on: day(-3), price: 94.35 }), 201);
  const wanted = Math.round((1281.4 * (1 + (4.35 / 90) * 0.4)) * 100) / 100;
  assert.equal(await make({}), wanted);
  assert.equal(await make({ trip_date: day(-4) }), 1281.4, 'diesel of that day, not of today');
  const shown = ok(await owner.get(`/rates/for?mine_id=${m.id}&factory_id=${p.id}`));
  assert.deepEqual([shown.rate, shown.base, shown.diesel_price], [wanted, 1281.4, 94.35]);
  assert.equal(await make({ rate_per_ton: 900 }), 900);
  const priced = await order({ mine_id: m.id, factory_id: p.id, rate_per_ton: 1500 }); const bare = await order({ mine_id: m.id, factory_id: p.id });
  assert.deepEqual([await make({ delivery_order_id: priced.id }), await make({ delivery_order_id: bare.id })], [1500, wanted]);
  // old trips keep theirs, whatever happens to the list
  const old = ok(await owner.post('/trips', { trip_date: today(), vehicle_id: v.id, driver_id: d.id, mine_id: m.id, factory_id: p.id, weight_tons: 10 }), 201);
  ok(await owner.post('/rates/diesel', { price_on: today(), price: 120 }), 201);
  ok(await owner.put(`/trips/${old.id}`, { trip_date: today(), vehicle_id: v.id, driver_id: d.id, mine_id: m.id, factory_id: p.id, weight_tons: 11 }));
  assert.equal(Number((await one('SELECT rate_per_ton AS r FROM trips WHERE id = $1', [old.id])).r), wanted);
  // a dispatcher never sees the rate, but the trip gets it, and gets the other one when he picks another party
  const other = await party(); ok(await rate({ factory_id: other.id, rate: 700 }), 201);
  const his = ok(await users.dispatcher.post('/trips', { trip_date: today(), vehicle_id: v.id, driver_id: d.id, mine_id: m.id, factory_id: p.id, weight_tons: 10 }), 201);
  assert.equal(his.rate_per_ton, undefined);
  ok(await users.dispatcher.put(`/trips/${his.id}`, { trip_date: today(), vehicle_id: v.id, driver_id: d.id, mine_id: m.id, factory_id: other.id, weight_tons: 10 }));
  assert.equal(Number((await one('SELECT rate_per_ton AS r FROM trips WHERE id = $1', [his.id])).r), 700);
  const list = ok(await owner.get('/rates')).rates.filter((r) => r.factory_id === p.id);
  assert.deepEqual(list.map((r) => r.current), [true, false]);
  assert.equal(list[0].by_name, 'Papa');
  assert.ok((await one("SELECT COUNT(*)::int AS n FROM audit_log WHERE table_name = 'freight_rates'")).n >= 3);
});

// ---------------------------------------------------------------- order plan and tomorrow
test('trucks a day: pending tons over the usual load, without the day the mine is shut', async () => {
  const shut = new Date(`${day(2)}T00:00:00Z`).getUTCDay();
  const m = await mine({ closed_weekday: shut }); const p = await party();
  for (const n of [1, 2, 3]) await trip({ mine_id: m.id, factory_id: p.id, trip_date: day(-n - 20), weight_tons: 24 + n });
  const o = await order({ mine_id: m.id, factory_id: p.id, total_tons: 1000, valid_until: day(4) });
  const plan = async (id) => ok(await owner.get(`/delivery-orders/${id}`));
  let now = await plan(o.id); // 5 days, one of them shut: 1000 / 26 / 4 = 9.6
  assert.deepEqual([Number(now.avg_load), now.trucks_a_day, now.loads_left, now.last_day, Number(now.recent_a_day)], [26, 10, 39, day(4), 0]);
  for (const n of [1, 2]) await trip({ delivery_order_id: o.id, trip_date: day(-n), weight_tons: 26 });
  now = await plan(o.id); // 948 left
  assert.deepEqual([now.trucks_a_day, Number(now.recent_a_day)], [10, 0.7]);
  ok(await owner.put(`/delivery-orders/${o.id}`, { do_number: o.do_number, issue_date: o.issue_date, mine_id: m.id, factory_id: p.id, total_tons: 1000, valid_until: day(4), dispatch_target_date: day(1) }));
  assert.equal((await plan(o.id)).trucks_a_day, 19, 'the target date comes first');
  const loose = await order({ mine_id: m.id, factory_id: p.id }); const ended = await order({ valid_until: day(-1) });
  assert.deepEqual([(await plan(loose.id)).trucks_a_day, (await plan(ended.id)).trucks_a_day], [null, null]);
  assert.match((await alerts(owner, 'order')).find((a) => a.id === `${o.id}-pace`)?.title || '', /falling behind/);
  const listed = ok(await owner.get('/plan')).orders;
  assert.ok(listed.find((x) => x.id === o.id) && !listed.find((x) => x.id === ended.id));
  assert.equal(ok(await owner.get(`/plan?date=${day(2)}`)).orders.find((x) => x.id === o.id).mine_closed, true);
});

test('tomorrow’s plan: made together or not at all, no truck or driver twice', async () => {
  const [a, b] = [await truck(), await truck()]; const [x, y] = [await driver(), await driver({ license_expiry: day(1) })]; const o = await order({ mine_id: (await mine()).id, factory_id: (await party()).id });
  const row = (v, d) => ({ vehicle_id: v.id, driver_id: d.id, delivery_order_id: o.id }); const post = (rows, date = day(1)) => users.dispatcher.post('/plan', { date, rows });
  refused(await post([row(a, x), row(a, y)]), 400, /same truck/); refused(await post([row(a, x), row(b, x)]), 400, /same driver/); refused(await post([row(a, x)], day(-1)), 400, /passed/);
  ok(await post([row(a, x)]), 201);
  refused(await post([row(b, y), row(a, y)]), 400);
  refused(await post([row(b, x)]), 409, /already planned/); refused(await post([row(a, y)]), 409, new RegExp(a.vehicle_no));
  const both = await Promise.all([post([row(b, y)]), post([row(b, y)])]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  const page = ok(await owner.get('/plan'));
  assert.equal(page.planned.filter((t) => [a.id, b.id].includes(t.vehicle_id)).length, 2);
  assert.match(page.drivers.find((d) => d.id === y.id).problems.join(), /licence/);
  await query("INSERT INTO truck_checks (vehicle_id, faults, status) VALUES ($1, '{tyres}', 'open')", [a.id]);
  assert.match(ok(await owner.get('/plan')).trucks.find((v) => v.id === a.id).problems.join(), /bad brakes or tyres/);
  const phone = await login('driver', { driver_id: x.id });
  assert.equal(ok(await phone.get('/me')).current.length, 1, 'the driver sees it the same evening');
  assert.doesNotMatch(JSON.stringify(ok(await users.viewer.get('/plan'))), /rate_per_ton|freight|profit/);
});

test('e-way bills of moving trucks, the missing ones first', async () => {
  const t = {}; for (const [k, until] of [['none', null], ['tonight', today()], ['later', day(3)]]) { t[k] = await trip({ status: 'in_transit', trip_date: today() }); if (until) ok(await owner.patch(`/trips/${t[k].id}/eway`, { eway_bill_no: '123456789012', eway_valid_until: until })); }
  const done = await trip({ status: 'in_transit', trip_date: today() }); ok(await move(done.id, 'delivered'));
  const list = ok(await users.viewer.get('/trips/eway')); const at = (k) => list.findIndex((r) => r.id === t[k].id);
  assert.ok(at('none') < at('tonight') && at('tonight') < at('later') && !list.some((r) => r.id === done.id));
  assert.equal(new Date(list[at('tonight')].ends_at).toISOString(), new Date(`${day(1)}T00:00:00+05:30`).toISOString());
  assert.equal(new Date(list[at('tonight')].extend_from).toISOString(), new Date(`${today()}T16:00:00+05:30`).toISOString());
});

// ---------------------------------------------------------------- collections
test('a broken promise comes back to the top, a kept one does not, a disputed bill is left out', async () => {
  const late = async (extra) => { const p = await party(extra); const t = await trip({ factory_id: p.id, trip_date: day(-40) }); return { ...p, invoice: await invoice(t, { invoice_date: day(-39), credit_days: 5 }) }; };
  const [a, b, c, d] = [await late(), await late(), await late(), await late()];
  const find = async (p) => ok(await owner.get('/collections')).find((r) => r.id === p.id);
  assert.deepEqual([Number((await find(a)).late), (await find(a)).oldest_days, (await find(a)).broken], [1000, 34, null]);
  const say = (p, extra) => owner.post(`/collections/${p.id}`, { note: 'He said so', ...extra });
  refused(await say(a, { promised_amount: 500 }), 400, /day they promised/); refused(await say(a, { promised_on: day(-1) }), 400, /passed/);
  assert.equal(ok(await say(a, { promised_amount: 800, promised_on: today() }), 201).next_on, today());
  assert.equal((await find(a)).due_today, true);
  assert.match((await alerts(owner, 'promise')).find((x) => x.link.endsWith(a.id)).title, /promised to pay today/);
  const passed = (p, days = 2) => query('UPDATE party_followups SET promised_on = CURRENT_DATE - 1, created_at = NOW() - $2 * INTERVAL \'1 day\' WHERE factory_id = $1', [p.id, days]);
  await passed(a);
  assert.deepEqual([(await find(a)).broken, (await alerts(owner, 'promise')).find((x) => x.link.endsWith(a.id)).severity], [true, 'high']);
  ok(await owner.post('/payments', { factory_id: a.id, payment_date: today(), amount: 300 }), 201);
  assert.deepEqual([(await find(a)).broken, Number((await find(a)).paid_since)], [true, 300]);
  ok(await owner.post('/payments', { factory_id: a.id, payment_date: today(), amount: 490, tds_amount: 10 }), 201);
  assert.equal((await find(a)).broken, false, 'the tax he paid for us is part of what he promised');
  ok(await say(b, { promised_on: today() }), 201); await passed(b);
  assert.equal((await find(b)).broken, true, 'a promise without an amount');
  ok(await say(b, {}), 201);
  assert.equal((await find(b)).broken, null, 'a new talk replaces the old promise');
  ok(await owner.patch(`/invoices/${c.invoice.id}/dispute`, { note: 'Rate is wrong' }));
  assert.deepEqual([Number((await find(c)).late), Number((await find(c)).disputed)], [0, 1000]);
  assert.equal(ok(await owner.get(`/collections/${c.id}`)).invoices[0].dispute_note, 'Rate is wrong');
  ok(await owner.patch(`/invoices/${c.invoice.id}/dispute`, { note: '' }));
  assert.equal(Number((await find(c)).late), 1000);
  ok(await say(d, { promised_amount: 1000, promised_on: today() }), 201);
  ok(await owner.post('/payments', { factory_id: d.id, payment_date: today(), amount: 1000 }), 201);
  assert.equal(await find(d), undefined, 'nothing left to ask for');
  const order1 = ok(await owner.get('/collections')).map((r) => r.broken === true);
  assert.deepEqual(order1, [...order1].sort((x, y) => Number(y) - Number(x)));
});

// ---------------------------------------------------------------- driver expenses
async function onRoad(extra = {}) {
  const d = await driver(); const phone = await login('driver', { driver_id: d.id }); const t = await trip({ driver_id: d.id, status: 'in_transit', trip_date: today(), expense: { driver_allowance: 0 }, ...extra });
  let n = 0;
  const claim = async (kind, amount, more = {}) => { n += 1; const ref = more.ref || `claim-${d.id}-${n}`; ok(await phone.post(`/me/trips/${t.id}/claim`, { kind, amount, ref, ...more }), 201); return one('SELECT * FROM expense_claims WHERE client_ref = $1', [ref]); };
  return { d, phone, t, claim, accept: (c, amount) => users.dispatcher.post(`/claims/${c.id}/accept`, amount === undefined ? {} : { amount }) };
}
test('a driver’s expense counts once it is accepted, once, and can be taken back', async () => {
  const { d, phone, t, claim, accept } = await onRoad();
  const a = await claim('toll', 340); const diesel = await claim('diesel', 2826, { litres: 30 }); const food = await claim('food', 220, { litres: 5 });
  assert.deepEqual([await costs(t.id), await cash(d.id), food.litres], [[0, 0, 0, 0], 0, null]);
  const again = await claim('toll', 340, { ref: a.client_ref });
  assert.deepEqual([again.id, ok(await phone.get('/me/claims')).length], [a.id, 3], 'sent twice by the phone, saved once');
  const asked = (await alerts(users.dispatcher, 'claim'))[0]; assert.match(asked.title, /3 driver expenses/); assert.equal((await alerts(users.viewer, 'claim')).length, 0);
  assert.deepEqual((await Promise.all([accept(a), accept(a), accept(a)])).map((r) => r.status).sort(), [200, 409, 409]);
  ok(await accept(diesel)); const cut = ok(await accept(food, 200)); assert.match(cut.reason, /Asked for ₹220/);
  assert.deepEqual([await costs(t.id), await cash(d.id)], [[30, 2826, 340, 200], -(340 + 2826 + 200)]);
  ok(await users.dispatcher.post(`/claims/${food.id}/undo`)); refused(await users.dispatcher.post(`/claims/${food.id}/undo`), 409, /still waiting/);
  assert.deepEqual([await costs(t.id), await cash(d.id)], [[30, 2826, 340, 0], -3166]);
  refused(await users.dispatcher.post(`/claims/${food.id}/refuse`, {}), 400);
  ok(await users.dispatcher.post(`/claims/${food.id}/refuse`, { reason: 'Food is in the bhatta' })); refused(await accept(food), 409);
  assert.equal(ok(await phone.get('/me/claims')).find((c) => c.id === food.id).reason, 'Food is in the bhatta');
  ok(await users.dispatcher.patch(`/trips/${t.id}/costs`, { toll: 100 }));
  refused(await users.dispatcher.post(`/claims/${a.id}/undo`), 409, /changed by hand/);
  refused(await users.driver.post(`/me/trips/${t.id}/claim`, { kind: 'toll', amount: 5, ref: 'someone-elses' }), 404, /not yours/);
  refused(await phone.post(`/me/trips/${t.id}/claim`, { kind: 'toll', amount: 200001, ref: 'too-much-money' }), 400, /Check the amount/);
  ok(await phone.post(`/me/trips/${t.id}/claim`, form({ kind: 'repair', amount: 850, ref: 'with-a-photo-1' }, jpeg)), 201); ok(await phone.post(`/me/trips/${t.id}/claim`, form({ kind: 'repair', amount: 850, ref: 'with-a-photo-1' }, jpeg)), 201);
  const seen = ok(await users.dispatcher.get('/claims?status=waiting')).find((c) => c.kind === 'repair' && c.trip_id === t.id);
  assert.equal(seen.photos.length, 1);
  refused(await users.viewer.get(`/files/${seen.photos[0].id}`), 403); refused(await users.viewer.get(`/files/claim/${seen.id}`), 403);
  assert.equal((await users.dispatcher.get(`/files/${seen.photos[0].id}`)).status, 200);
});

test('driver cash counts every rupee once, with and without an advance, whoever is marked as the payer', async () => {
  for (const advance of [0, 5000]) for (const byDriver of [false, true]) {
    const { d, t, claim, accept } = await onRoad({ expense: { driver_allowance: 600, diesel_cost: 1000, diesel_litres: 10, toll: 200, other_expenses: 50, diesel_by_driver: byDriver, toll_by_driver: byDriver } });
    if (advance) ok(await owner.post('/drivers/cash', { driver_id: d.id, trip_id: t.id, entry_date: today(), amount: advance }), 201);
    const typed = advance ? 650 + (byDriver ? 1200 : 0) : 0; // without an advance the office paid, or he is owed it another way
    assert.equal(await cash(d.id), advance - typed, `before: ${advance} ${byDriver}`);
    for (const [kind, amount, more] of [['diesel', 700, { litres: 7 }], ['toll', 90], ['police', 40]]) ok(await accept(await claim(kind, amount, more)));
    assert.equal(await cash(d.id), advance - typed - 830, `after: ${advance} ${byDriver}`);
    const page = ok(await owner.get(`/drivers/${d.id}/cash`));
    const sum = page.entries.reduce((s, e) => s + (['advance', 'challan'].includes(e.kind) ? 1 : -1) * Number(e.amount), 0);
    assert.equal(sum, Number(page.balance), 'the lines add up to the balance');
  }
});

test('a cancelled trip’s accepted expenses are a cost of the truck, and the trip is not deleted over them', async () => {
  const { d, t, claim, accept } = await onRoad();
  ok(await accept(await claim('repair', 850)));
  const other = async () => Number((await one("SELECT COALESCE(SUM(amount), 0) AS s FROM other_costs WHERE kind = 'driver_expenses' AND vehicle_id = $1", [t.vehicle_id])).s);
  assert.equal(await other(), 0);
  ok(await move(t.id, 'cancelled', { reason: 'mine shut' }));
  assert.deepEqual([await other(), await cash(d.id)], [850, -850]);
  const row = ok(await owner.get(`/reports/summary?from=${today()}&to=${today()}`)).trucks.find((v) => v.vehicle_id === t.vehicle_id);
  assert.deepEqual([Number(row.other), Number(row.net_profit)], [850, -850]);
  refused(await owner.del(`/trips/${t.id}`), 409, /Money is recorded/);
  ok(await move(t.id, 'planned'));
  assert.deepEqual([await other(), (await costs(t.id))[3]], [0, 850]);
  const shut = await onRoad(); const waiting = await shut.claim('toll', 50); ok(await move(shut.t.id, 'delivered')); ok(await move(shut.t.id, 'closed'));
  refused(await shut.accept(waiting), 409, /closed/);
});

// ---------------------------------------------------------------- salary
const sheetRow = (r, extra = {}) => { const row = { driver_id: r.driver_id, leave_cut: r.leave_cut, extra: 0, loan_cut: Number(r.loan_cut), cash_cut: 0, ...extra }; return { ...row, expect: row.expect ?? Math.round((Number(r.salary) - row.leave_cut + row.extra - row.loan_cut - row.cash_cut - Number(r.paid_before)) * 100) / 100 }; };
const open = async (m, id) => ok(await owner.get(`/salaries/${m}`)).open.find((r) => r.driver_id === id);
const pay = (m, rows, extra = {}, who = owner) => who.post(`/salaries/${m}`, { paid_on: today(), rows, ...extra });
test('the salary sheet: leave, loan, cash, what was paid already, and one closed month at a time', async () => {
  const last = month(-1); const before2 = month(-2); const first = `${last}-01`; const days = Number(day(-1, `${month(0)}-01`).slice(8));
  const d = await driver({ salary: 18000 }); const account = await bank();
  await query("UPDATE driver_status_history SET start_date = $2 WHERE driver_id = $1", [d.id, `${before2}-01`]);
  ok(await owner.patch(`/drivers/${d.id}/status`, { status: 'vacation', vacation_from: day(4, first), vacation_to: day(6, first) }));
  ok(await users.accountant.post('/salaries/loans', { driver_id: d.id, given_on: day(9, first), amount: 5000, monthly_cut: 2000, bank_account_id: account.id }), 201);
  assert.equal(await balance(account.id), -5000);
  ok(await owner.post('/drivers/cash', { driver_id: d.id, entry_date: day(2, first), amount: 1500 }), 201);
  ok(await owner.post('/drivers/salary-payments', { driver_id: d.id, payment_date: day(14, first), amount: 3000 }), 201);
  await trip({ driver_id: d.id, trip_date: day(10, first), expense: { driver_allowance: 600 } });
  const r = await open(last, d.id); const leaveCut = Math.round(18000 / days * 3);
  assert.deepEqual([r.leave_days, r.leave_cut, Number(r.loan_cut), Number(r.paid_before), Number(r.cash_held), r.trips, Number(r.bhatta)], [3, leaveCut, 2000, 3000, 1500, 1, 600]);
  const good = sheetRow(r, { cash_cut: 1000, extra: 500, extra_note: 'Festival' }); const net = 18000 - leaveCut + 500 - 2000 - 1000 - 3000;
  assert.equal(good.expect, net);
  refused(await pay(last, [{ ...good, expect: net + 1 }]), 409, /changed while/); refused(await pay(last, [{ ...good, extra_note: '' }]), 400, /what the extra/);
  refused(await pay(last, [sheetRow(r, { cash_cut: 1600 })]), 400, /holding only/); refused(await pay(last, [sheetRow(r, { loan_cut: 5001 })]), 400, /owes only/);
  refused(await pay(last, [sheetRow(r, { leave_cut: 18000, expect: 0 })]), 400, /more than his salary/); refused(await pay(month(1), [good]), 400, /not started/); refused(await pay(last, [good], { paid_on: day(1) }), 400, /future/);
  const twins = await Promise.all([1, 2, 3].map(() => pay(last, [good], { bank_account_id: account.id }, users.accountant)));
  assert.deepEqual(twins.map((x) => x.status).sort(), [201, 409, 409]);
  assert.deepEqual([await balance(account.id), await cash(d.id)], [-5000 - net, 500]);
  assert.equal(await open(last, d.id), undefined);
  const slip = ok(await owner.get(`/salaries/${last}`)).paid.find((x) => x.driver_id === d.id);
  assert.deepEqual([Number(slip.net), slip.latest, Number((await one('SELECT balance FROM driver_loan_balances WHERE driver_id = $1', [d.id])).balance)], [net, true, 3000]);
  assert.equal(Number(ok(await owner.get(`/salaries/slip/${slip.id}`)).cash_cut), 1000);
  // a closed month is not changed from the side
  const pieces = (await query('SELECT id, sheet_id FROM driver_salary_payments WHERE driver_id = $1 ORDER BY sheet_id NULLS FIRST', [d.id])).rows;
  refused(await owner.del(`/drivers/salary-payments/${pieces[1].id}`), 409, /Reopen that month/); refused(await owner.del(`/drivers/salary-payments/${pieces[0].id}`), 409, /month/);
  refused(await owner.del(`/drivers/cash/${(await one("SELECT id FROM driver_advances WHERE driver_id = $1 AND kind = 'returned'", [d.id])).id}`), 409, /cut from his salary/);
  refused(await owner.del(`/salaries/loans/${(await one('SELECT id FROM driver_loans WHERE driver_id = $1', [d.id])).id}`), 409, /already been cut/);
  // the driver sees his own
  const phone = await login('driver', { driver_id: d.id }); const his = ok(await phone.get('/me/salary'));
  assert.deepEqual([his.slips.length, Number(his.slips[0].net), his.loan], [1, net, 3000]); assert.equal(ok(await users.driver.get('/me/salary')).slips.length, 0);
  // only the owner reopens, and only the last month
  refused(await users.manager.del(`/salaries/slip/${slip.id}`), 403, /Only the owner/);
  const now = await open(month(0), d.id); assert.deepEqual([Number(now.paid_before), Number(now.loan_cut)], [0, 2000], 'last month’s payment is not taken for this month’s');
  ok(await pay(month(0), [sheetRow(now)]), 201);
  refused(await owner.del(`/salaries/slip/${slip.id}`), 409, /later month/);
  ok(await owner.del(`/salaries/slip/${(await one('SELECT id FROM salary_sheets WHERE driver_id = $1 ORDER BY month DESC LIMIT 1', [d.id])).id}`));
  ok(await owner.del(`/salaries/slip/${slip.id}`));
  assert.deepEqual([await balance(account.id), await cash(d.id), (await open(last, d.id)).leave_days], [-5000, 1500, 3]);
  ok(await owner.del(`/drivers/salary-payments/${pieces[0].id}`));
});

test('a single payment made this month for an earlier month can be left out, and no other month counts it', async () => {
  const d = await driver({ salary: 10000 }); const [a, b, c] = [month(-2), month(-1), month(0)];
  const single = ok(await owner.post('/drivers/salary-payments', { driver_id: d.id, payment_date: `${b}-05`, amount: 9000 }), 201);
  assert.deepEqual([Number((await open(a, d.id)).paid_before), Number((await open(b, d.id)).paid_before), Number((await open(c, d.id)).paid_before)], [0, 9000, 0]);
  const r = await open(b, d.id); const row = (extra) => sheetRow(r, { paid_before: 0, expect: 10000, ...extra });
  refused(await pay(b, [row({ paid_before: 9001, expect: 999 })]), 400, /Only ₹9,000/); refused(await pay(b, [row({ paid_before: -1 })]), 400); refused(await pay(b, [row({ paid_before: 2000 })]), 409, /changed/);
  refused(await pay(b, [row({ paid_seen: 0 })]), 409, /changed/);
  ok(await pay(b, [row({ paid_seen: 9000 })]), 201);
  const slip = ok(await owner.get(`/salaries/${b}`)).paid.find((x) => x.driver_id === d.id); assert.deepEqual([Number(slip.paid_before), Number(slip.net)], [0, 10000]);
  assert.deepEqual([Number((await open(a, d.id)).paid_before), Number((await open(c, d.id)).paid_before)], [0, 0], 'it stays out of the months around it');
  // opened again, the choice is made again from the full figure; without a choice the server's figure counts
  ok(await owner.del(`/salaries/slip/${slip.id}`)); assert.equal(Number((await open(b, d.id)).paid_before), 9000);
  ok(await pay(b, [row({ paid_before: 4000, expect: 6000 })]), 201); refused(await owner.del(`/drivers/salary-payments/${single.id}`), 409, /already taken off/);
  ok(await owner.del(`/salaries/slip/${ok(await owner.get(`/salaries/${b}`)).paid.find((x) => x.driver_id === d.id).id}`)); ok(await pay(b, [sheetRow(r)]), 201);
  assert.equal(Number(ok(await owner.get(`/salaries/${b}`)).paid.find((x) => x.driver_id === d.id).net), 1000);
});

test('a repaid loan stops asking for its cut', async () => {
  const d = await driver({ salary: 10000 }); const loan = (amount, cut) => owner.post('/salaries/loans', { driver_id: d.id, given_on: `${month(-2)}-02`, amount, monthly_cut: cut });
  refused(await loan(1000, 1001), 400, /more than the loan/);
  ok(await loan(3000, 3000), 201);
  ok(await pay(month(-2), [sheetRow(await open(month(-2), d.id))]), 201);
  assert.equal(Number((await one('SELECT balance FROM driver_loan_balances WHERE driver_id = $1', [d.id])).balance), 0);
  ok(await loan(8000, 500), 201);
  assert.equal(Number((await open(month(-1), d.id)).loan_cut), 500);
});

// ---------------------------------------------------------------- credit and debit notes
test('credit and debit notes: GST split as on the bill, limits, and every balance agrees', async () => {
  const settings = ok(await owner.get('/settings')); ok(await owner.put('/settings', { ...settings, gstin: '22AAAAA0000A1Z5', address: 'x' }));
  const agree = async (p, inv) => { const party1 = await one('SELECT * FROM party_ledger WHERE factory_id = $1', [p.id]); const st = ok(await owner.get(`/payments/statement/${p.id}`)); const sum = Number((await one('SELECT SUM(balance) - (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE factory_id = $1) + (SELECT COALESCE(SUM(a.amount), 0) FROM payment_invoice_allocations a JOIN payments y ON y.id = a.payment_id WHERE y.factory_id = $1) AS b FROM invoice_status WHERE factory_id = $1', [p.id])).b); assert.deepEqual([Number(party1.pending_balance), Number(st.closing)], [sum, sum]); return inv && due(inv.id); };
  const note = (inv, kind, amount, extra = {}) => owner.post(`/invoices/${inv.id}/notes`, { kind, amount, note_date: today(), reason: 'Shortage agreed', ...extra });
  const near = await party({ gstin: '22AABCS1111A1Z1' }); const far = await party({ gstin: '27AABCS1111A1Z1' });
  const a = await invoice(await trip({ factory_id: near.id }), { gst_mode: 'forward', gst_rate: 5 }); const b = await invoice(await trip({ factory_id: far.id }), { gst_mode: 'forward', gst_rate: 5 });
  const n = ok(await note(a, 'credit', 100.5), 201); assert.deepEqual([n.taxable_amount, n.cgst, n.sgst, n.igst, n.total_amount].map(Number), [100.5, 2.51, 2.51, 0, 105.52]);
  const m = ok(await note(b, 'credit', 100), 201); assert.deepEqual([m.cgst, m.igst, m.total_amount].map(Number), [0, 5, 105]);
  assert.match(n.note_no, /^CN\/\d\d-\d\d\/0001$/); assert.match(m.note_no, /0002$/); assert.match(ok(await note(b, 'debit', 40), 201).note_no, /^DN\/\d\d-\d\d\/0001$/);
  assert.deepEqual([await agree(near, a), await agree(far, b)], [1050 - 105.52, 1050 - 105 + 42]);
  refused(await note(a, 'credit', 899.51), 400, /899\.5 before tax/); refused(await note(a, 'credit', 5, { note_date: day(-1) }), 400, /before its invoice/); refused(await note(a, 'credit', 5, { note_date: day(1) }), 400, /future/);
  refused(await owner.post(`/invoices/${a.id}/cancel`, { reason: 'wrong party' }), 409, /credit or debit note/);
  assert.equal(ok(await owner.get(`/invoices/${a.id}`)).notes_made.length, 1);
  const file = ok(await owner.get('/exports/credit-notes?format=json')); assert.equal(file.length, 3); assert.equal(file.find((x) => x.note_no === n.note_no).invoice_no, a.invoice_no);
  const book = ok(await owner.get('/exports/party-ledger?format=json')).find((x) => x.factory_name === near.name);
  assert.equal(Number(book.pending_balance), Math.round((Number(book.freight_billing) + Number(book.gst_billing) - Number(book.credit_notes) - Number(book.payments_received)) * 100) / 100, 'the file adds up');
  // a paid invoice that shrinks frees its money for the next bill
  const p = await party(); const one1 = await invoice(await trip({ factory_id: p.id })); ok(await owner.post('/payments', { factory_id: p.id, payment_date: today(), amount: 1000 }), 201);
  const two = await invoice(await trip({ factory_id: p.id }));
  assert.deepEqual([await due(one1.id), await due(two.id)], [0, 1000]);
  ok(await note(one1, 'credit', 250), 201); assert.deepEqual([await due(one1.id), await due(two.id)], [0, 750]); await agree(p);
  // many at once never take more than the bill
  const rush = await Promise.all([1, 2, 3, 4].map(() => note(two, 'credit', 400))); assert.deepEqual(rush.map((r) => r.status).sort(), [201, 201, 400, 400]); await agree(p);
  ok(await note(two, 'credit', 200), 201); await agree(p);
  const gone = await invoice(await trip()); ok(await owner.post(`/invoices/${gone.id}/cancel`, { reason: 'wrong party' })); refused(await note(gone, 'credit', 1), 409, /cancelled/);
});

// ---------------------------------------------------------------- tyres
test('a tyre is in one place at a time, and its kilometres and cost follow it', async () => {
  const v = await truck({ wheels: 10 }); const w = await truck(); const s = ok(await owner.post('/suppliers', { name: 'Tyre House', kind: 'tyres' }), 201);
  assert.equal(ok(await users.dispatcher.post('/tyres', { serial_nos: 'aa1, AA2\naa1 AA3', brand: 'MRF', bought_on: day(-60), price: 20000, supplier_id: s.id, bill_no: 'B9' }), 201).added, 3);
  assert.equal(Number(ok(await owner.get(`/suppliers/${s.id}`)).balance), 60000);
  refused(await owner.post('/tyres', { serial_nos: 'Aa2', bought_on: today(), price: 1 }), 409, /already in the list/);
  const id = async (serial) => (await one('SELECT id FROM tyres WHERE serial_no = $1', [serial])).id; const [a, b, c] = [await id('AA1'), await id('AA2'), await id('AA3')];
  const mv = (t, kind, back, extra = {}) => users.dispatcher.post(`/tyres/${t}/move`, { kind, happened_on: day(-back), ...extra }); const at = (vehicle, position, km) => ({ vehicle_id: vehicle.id, position, km });
  refused(await mv(a, 'fit', 50, at(v, '5L', 1000)), 400, /no such wheel/); refused(await mv(a, 'fit', 50, { vehicle_id: v.id, position: '1L' }), 400, /meter/); refused(await mv(a, 'fit', 70, at(v, '1L', 1000)), 400, /bought/);
  ok(await mv(a, 'fit', 50, at(v, '1L', 100000)));
  refused(await owner.put(`/tyres/${c}`, { serial_no: 'aa1', bought_on: day(-60) }), 409, /already in the list/);
  ok(await users.dispatcher.put(`/tyres/${c}`, { serial_no: 'aa3x', brand: 'MRF', bought_on: day(-60) }));
  assert.deepEqual(Object.values(await one('SELECT serial_no, price::float FROM tyres WHERE id = $1', [c])), ['AA3X', 20000], 'a price left out stays');
  ok(await owner.put(`/tyres/${c}`, { serial_no: 'AA3', brand: 'MRF', bought_on: day(-60) }));
  refused(await mv(a, 'fit', 49, at(w, '1L', 5)), 409, /Take it off first/); refused(await mv(b, 'fit', 49, at(v, '1L', 100100)), 409, /already a tyre on that wheel/);
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM odometer_readings WHERE vehicle_id = $1", [v.id])).n, 1, 'a refused move leaves no meter reading');
  refused(await mv(b, 'fit', 40, at(v, '1R', 99999)), 400, /already showed/);
  ok(await mv(b, 'fit', 40, at(v, 'S1', 101000)));
  refused(await mv(a, 'remove', 30, {}), 400, /meter/); refused(await mv(a, 'remove', 55, { km: 100000 }), 400, /It was fitted/);
  ok(await mv(a, 'remove', 30, { km: 112000 })); ok(await mv(b, 'remove', 30, { km: 112000 })); refused(await mv(a, 'remove', 29, { km: 112000 }), 409, /not on a truck/);
  const see = async (t, who = owner) => ok(await who.get(`/tyres/${t}`));
  assert.deepEqual([(await see(a)).ran, (await see(b)).ran, (await see(a)).cost_per_km], [12000, 0, 1.667], 'a spare runs nothing');
  refused(await mv(a, 'fit', 35, at(w, '1L', 5000)), 400, /since/);
  ok(await mv(a, 'retread', 28)); refused(await mv(a, 'retread', 28), 409); refused(await mv(a, 'fit', 27, at(w, '1L', 5000)), 409, /away for retreading/); refused(await mv(b, 'back', 27), 409, /not away/);
  ok(await mv(a, 'back', 20, { amount: 4000 }));
  assert.deepEqual([(await see(a)).retreads, Number((await see(a)).cost), (await see(a)).cost_per_km], [1, 24000, 2]);
  ok(await mv(a, 'fit', 10, at(w, '1L', 50000))); ok(await mv(a, 'check', 5, { depth: 7.5, pressure: 110 })); refused(await mv(a, 'check', 5), 400, /depth or the pressure/);
  await trip({ vehicle_id: w.id, trip_date: day(-3), distance_km: 200 }); assert.equal((await see(a)).ran, 12200, 'trips since the last reading count');
  ok(await mv(a, 'burst', 0, { km: 51000 })); assert.deepEqual([(await see(a)).ran, (await see(a)).place], [13000, 'scrap']); refused(await mv(a, 'fit', 0, at(v, '1L', 120000)), 409, /scrapped/);
  assert.equal(ok(await owner.get('/tyres')).brands.find((x) => x.brand === 'MRF').burst, 1);
  // two people, one wheel
  const race = await Promise.all([mv(b, 'fit', 1, at(v, '2LO', 113000)), mv(c, 'fit', 1, at(v, '2LO', 113000))]); assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  // bought and fitted in one step
  refused(await owner.post('/tyres', { serial_nos: 'BB1 BB2', bought_on: today(), price: 9, vehicle_id: v.id, position: '1L', km: 113500 }), 400, /one at a time/);
  ok(await owner.post('/tyres', { serial_nos: 'BB1', bought_on: today(), price: 9, vehicle_id: v.id, position: '1L', km: 113500, start_km: 4000 }), 201); assert.equal((await see(await id('BB1'))).ran, 4000);
  // prices are for people who handle cash
  assert.doesNotMatch(JSON.stringify([ok(await users.viewer.get('/tyres')), await see(a, users.viewer)]), /price|cost|amount|20000|4000\.00/);
  assert.match(JSON.stringify(await see(a, users.dispatcher)), /retread_cost/);
});

// ---------------------------------------------------------------- meters and service
test('a meter only goes up, and services are due by kilometres or by days', async () => {
  const v = await truck(); const read = (km, back, who = users.dispatcher) => who.post('/service/readings', { rows: [{ vehicle_id: v.id, km }], read_on: day(-back) });
  ok(await read(100000, 40), 201); refused(await read(99999, 30), 400, /already showed 1,00,000/); ok(await read(105000, 10), 201); refused(await read(105001, 20), 400, /only 1,05,000/); ok(await read(105100, 10), 201); refused(await read(1, -1), 400, /future/);
  const items = ok(await owner.get('/service')).items; const item = (name) => items.find((i) => i.name === name).id;
  const mine1 = async (name) => ok(await owner.get('/service')).due.find((d) => d.vehicle_id === v.id && d.name === name);
  assert.deepEqual([(await mine1('Greasing')).km_left, (await alerts(owner, 'service')).some((a) => a.vehicle_no === v.vehicle_no)], [null, false], 'never done, so nobody is nagged');
  ok(await users.dispatcher.post('/service/done', { vehicle_id: v.id, item_ids: [item('Greasing'), item('Brake check'), item('Greasing')], done_on: day(-10), km: 105100 }), 201);
  assert.equal((await one('SELECT COUNT(*)::int AS n FROM service_done WHERE vehicle_id = $1', [v.id])).n, 2);
  assert.deepEqual([(await mine1('Greasing')).km_left, (await mine1('Greasing')).days_left, (await mine1('Diesel filter')).km_left], [5000, 20, null]);
  await trip({ vehicle_id: v.id, trip_date: day(-2), distance_km: 4300 });
  assert.equal((await mine1('Greasing')).km_left, 700);
  const told = (await alerts(owner, 'service')).filter((a) => a.vehicle_no === v.vehicle_no); assert.equal(told.length, 1); assert.match(`${told[0].title} ${told[0].detail}`, /Greasing is due soon 700 km left/);
  ok(await read(113000, 0), 201); assert.deepEqual([(await mine1('Greasing')).km_left, (await alerts(owner, 'service')).find((a) => a.vehicle_no === v.vehicle_no).severity], [-2900, 'high']);
  const custom = ok(await owner.post('/service/items', { name: 'Coolant', every_days: 5 }), 201); refused(await owner.post('/service/items', { name: 'Nothing' }), 400, /kilometres, days/); refused(await owner.post('/service/items', { name: 'Coolant', every_days: 5 }), 409);
  ok(await owner.post('/service/done', { vehicle_id: v.id, item_ids: [custom.id], done_on: day(-10), km: 105100 }), 201); assert.deepEqual([(await mine1('Coolant')).km_left, (await mine1('Coolant')).days_left], [null, -5]);
  ok(await owner.put(`/service/items/${custom.id}`, { name: 'Coolant', every_days: 5, is_active: false })); assert.equal(await mine1('Coolant'), undefined);
  // one slip of the driver's finger must not spoil the meter for good
  const d = await driver(); const phone = await login('driver', { driver_id: d.id }); const t = await trip({ vehicle_id: v.id, driver_id: d.id, status: 'loading', trip_date: today() });
  await query('UPDATE odometer_readings SET read_on = read_on - 1 WHERE vehicle_id = $1 AND read_on = CURRENT_DATE', [v.id]);
  ok(await phone.post(`/me/trips/${t.id}/check`, { faults: [], odometer_km: 1130500, ref: 'typed-a-zero-more' }), 201);
  assert.equal((await one('SELECT km_now FROM vehicle_km WHERE vehicle_id = $1', [v.id])).km_now, 113000);
  ok(await phone.post(`/me/trips/${t.id}/check`, { faults: [], odometer_km: 113400, ref: 'typed-it-right-now' }), 201);
  assert.deepEqual(await one('SELECT km, source FROM odometer_readings WHERE vehicle_id = $1 ORDER BY read_on DESC LIMIT 1', [v.id]), { km: 113400, source: 'driver' });
});

// ---------------------------------------------------------------- accidents
test('an accident: next step always dated, injuries and court papers only for the owner and manager', async () => {
  const t = await trip({ status: 'in_transit', trip_date: today() }); const shape = { vehicle_id: t.vehicle_id, happened_on: today(), what_happened: 'Hit a gate', injured: true, police_ref: 'FIR 77', claim_no: 'CL-9', damage_cost: 5000 };
  refused(await users.dispatcher.post('/accidents', shape), 400, /next step/);
  const a = ok(await users.dispatcher.post('/accidents', { ...shape, next_step: 'Call surveyor', next_on: day(-1) }), 201);
  assert.deepEqual([a.driver_id, a.trip_id, a.injured, a.police_ref], [t.driver_id, t.id, undefined, undefined]);
  const row = async (who) => ok(await who.get('/accidents')).find((x) => x.id === a.id);
  assert.deepEqual([(await row(owner)).injured, (await row(owner)).police_ref, (await row(owner)).overdue], [true, null, true], 'the injury is kept, what a dispatcher may not enter is not');
  for (const who of [users.dispatcher, users.accountant, users.viewer]) assert.doesNotMatch(JSON.stringify(await row(who)), /injured|police_ref|claim_no|damage_cost|claim_received/);
  ok(await users.manager.put(`/accidents/${a.id}`, { ...shape, next_on: day(1), next_step: 'Survey' }));
  ok(await users.dispatcher.put(`/accidents/${a.id}`, { ...shape, police_ref: 'x', injured: false, damage_cost: 1, next_on: day(1), next_step: 'Survey at 10' }));
  assert.deepEqual([(await row(owner)).police_ref, Number((await row(owner)).damage_cost), (await row(owner)).injured, (await row(owner)).next_step], ['FIR 77', 5000, true, 'Survey at 10']);
  assert.equal((await alerts(users.dispatcher, 'accident')).some((x) => x.id === a.id), true); assert.equal((await alerts(users.viewer, 'accident')).length, 0);
  const court = ok(await owner.post(`/files/accident/${a.id}`, form({ label: 'FIR' }, jpeg)), 201); const his = ok(await users.dispatcher.post(`/files/accident/${a.id}`, form({ label: 'Photo' }, jpeg)), 201);
  assert.deepEqual([ok(await users.dispatcher.get(`/files/accident/${a.id}`)).map((f) => f.id), ok(await users.manager.get(`/files/accident/${a.id}`)).length], [[his.id], 2]);
  refused(await users.dispatcher.get(`/files/${court.id}`), 403); refused(await users.dispatcher.del(`/files/${court.id}`), 403); assert.equal((await users.dispatcher.get(`/files/${his.id}`)).status, 200);
  ok(await owner.put(`/accidents/${a.id}`, { ...shape, status: 'closed', claim_received: 4000 })); assert.equal((await alerts(owner, 'accident')).some((x) => x.id === a.id), false);
});

// ---------------------------------------------------------------- two-step sign in
const secrets = new Map();
const code = async (who, drift = 0) => codeAt(secrets.get(who.id), stepNow() + drift);
const unused = (who) => query('UPDATE users SET totp_last = 0 WHERE id = $1', [who.id]);
async function turnOn(who) { const s = ok(await who.post('/auth/two-step/start')); secrets.set(who.id, s.secret); assert.match(s.image, /^data:image/); return ok(await who.post('/auth/two-step/finish', { code: await code(who), password: who.password })).codes; }
const enter = (who, extra = {}) => as().post('/auth/login', { login: who.email, password: who.password, ...extra });
test('two-step sign in: codes, printed codes, trusted devices and signing a device out', async () => {
  const u = await login('manager'); ok(await u.post('/auth/two-step/start')); refused(await u.post('/auth/two-step/finish', { code: '000000', password: u.password }), 400, /does not match/);
  assert.equal(ok(await enter(u)).needs_code, undefined, 'not on until a code has worked');
  const printed = await turnOn(u); assert.equal(printed.length, 10); refused(await u.post('/auth/two-step/start'), 409);
  const used = await code(u); const step = ok(await enter(u)); assert.deepEqual([step.needs_code, step.token, step.user], [true, undefined, undefined]);
  refused(await as(step.ticket).get('/auth/me'), 401); refused(await as(step.ticket).get('/board'), 401);
  refused(await as().post('/auth/login/code', { ticket: u.token, code: used }), 401); refused(await as().post('/auth/login/code', { ticket: 'x', code: used }), 401, /password again/);
  refused(await as().post('/auth/login/code', { ticket: step.ticket, code: used }), 400, /already used/);
  await unused(u); const both = await Promise.all([1, 2].map(async () => as().post('/auth/login/code', { ticket: step.ticket, code: await code(u) }))); assert.deepEqual(both.map((r) => r.status).sort(), [200, 400], 'one code, one login');
  // printed codes
  const p = ok(await as().post('/auth/login/code', { ticket: step.ticket, code: printed[0].toUpperCase().replace('-', ' ') })); assert.equal(p.codes_left, 9); refused(await as().post('/auth/login/code', { ticket: step.ticket, code: printed[0] }), 400);
  // a trusted device skips the code until it is signed out
  await unused(u); const t = ok(await as().post('/auth/login/code', { ticket: step.ticket, code: await code(u), trust: true })); assert.ok(t.trust);
  assert.ok(ok(await enter(u, { trust: t.trust })).token); assert.equal(ok(await enter(u, { trust: 'made-up' })).needs_code, true); assert.equal(ok(await enter(users.viewer, { trust: t.trust })).needs_code, undefined);
  const device = as(t.token); const list = ok(await device.get('/auth/devices')); assert.equal(list.filter((d) => d.this_one).length, 1); const here = list.find((d) => d.this_one); assert.equal(here.trusted, true);
  refused(await users.viewer.del(`/auth/devices/${here.id}`), 404); ok(await u.del(`/auth/devices/${here.id}`)); refused(await device.get('/auth/me'), 401); assert.equal(ok(await enter(u, { trust: t.trust })).needs_code, true);
  // nothing secret comes out anywhere
  const log = JSON.stringify([ok(await owner.get('/settings/audit?table=users')), ok(await owner.get('/users')), ok(await users.manager.get('/settings/audit'))]); assert.doesNotMatch(log, new RegExp(`${secrets.get(u.id)}|totp_secret|recovery_codes|trust_hash|password_hash`));
  // new printed codes and off again need the password
  refused(await u.post('/auth/two-step/codes', { password: 'wrong' }), 400); const fresh = ok(await u.post('/auth/two-step/codes', { password: u.password })).codes; refused(await as().post('/auth/login/code', { ticket: step.ticket, code: printed[1] }), 400); ok(await as().post('/auth/login/code', { ticket: step.ticket, code: fresh[0] }));
  refused(await u.post('/auth/two-step/stop', { password: 'wrong' }), 400); ok(await u.post('/auth/two-step/stop', { password: u.password })); assert.ok(ok(await enter(u)).token);
});

test('guessing the code locks after a few tries, and a lost phone is cleared by the owner', async () => {
  resetAttempts(); const u = await login('dispatcher'); await turnOn(u); await unused(u); const { ticket } = ok(await enter(u)); const guess = () => as().post('/auth/login/code', { ticket, code: '123456' });
  const tries = []; for (let i = 0; i < 7; i += 1) tries.push((await guess()).status); assert.deepEqual(tries, [400, 400, 400, 400, 400, 400, 429]);
  refused(await as().post('/auth/login/code', { ticket, code: await code(u) }), 429, /Too many wrong codes/); resetAttempts();
  ok(await owner.post(`/users/${u.id}/clear-two-step`)); refused(await u.get('/auth/me'), 401); refused(await as().post('/auth/login/code', { ticket, code: await code(u) }), 400); assert.ok(ok(await enter(u)).token);
});

test('when the owner asks for it, owner and accounts must set it up before anything else', async () => {
  const settings = ok(await owner.get('/settings')); const save = (extra) => owner.put('/settings', { ...settings, address: 'x', ...extra }); const boss = await login('admin'); const clerk = await login('accountant'); const desk = await login('dispatcher');
  ok(await save({ require_two_step: true }));
  for (const who of [boss, clerk]) { assert.equal(refused(await who.get('/board'), 403, /two-step/).details.mustSetTwoStep, true); assert.equal(ok(await who.get('/auth/me')).user.must_set_two_step, true); assert.equal(ok(await enter(who)).user.must_set_two_step, true); }
  ok(await desk.get('/board')); await turnOn(clerk); ok(await clerk.get('/board')); assert.equal(ok(await clerk.get('/auth/me')).user.must_set_two_step, false);
  await turnOn(boss); const { require_two_step: drop1, ...older } = settings; ok(await boss.put('/settings', { ...older, address: 'x' })); assert.equal(ok(await boss.get('/settings')).require_two_step, true, 'an older screen does not switch it off'); assert.equal(drop1, false);
  ok(await boss.put('/settings', { ...older, address: 'x', require_two_step: false })); ok(await owner.get('/board'));
});

test('old logins go on working, and a new password signs the other devices out', async () => {
  const u = await login('viewer'); const row = await one('SELECT token_version AS v FROM users WHERE id = $1', [u.id]);
  const old = as(jwt.sign({ id: u.id, v: row.v }, process.env.JWT_SECRET, { expiresIn: '1h' })); ok(await old.get('/board')); assert.equal(ok(await old.get('/auth/devices')).filter((d) => d.this_one).length, 0);
  const second = as(ok(await enter(u)).token); const changed = ok(await u.post('/auth/password', { current_password: u.password, new_password: 'a-brand-new-one-7' }));
  refused(await second.get('/auth/me'), 401); refused(await old.get('/auth/me'), 401); refused(await u.get('/auth/me'), 401);
  const now = as(changed.token); ok(await now.get('/board')); assert.deepEqual(ok(await now.get('/auth/devices')).map((d) => d.this_one), [true]);
  // the owner resets a lost phone: its trust ends with it
  u.password = 'a-brand-new-one-7'; await query('UPDATE user_sessions SET trust_hash = $2, trusted_until = NOW() + INTERVAL \'1 day\' WHERE user_id = $1', [u.id, 'x']); ok(await owner.post(`/users/${u.id}/reset-password`));
  assert.equal((await one('SELECT COUNT(*)::int AS n FROM user_sessions WHERE user_id = $1 AND (ended_at IS NULL OR trust_hash IS NOT NULL)', [u.id])).n, 0);
});

// ---------------------------------------------------------------- the copy outside
/** A small S3: checks the signature the way Amazon does, then keeps the file. */
function smallStorage(secret) {
  const kept = new Map(); const mac = (k, t) => createHmac('sha256', k).update(t).digest(); const sha = (t) => createHash('sha256').update(t).digest('hex');
  const s = http.createServer(async (req, res) => {
    const parts = []; for await (const p of req) parts.push(p); const data = Buffer.concat(parts);
    const [, key, scope, names, given] = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\S+), SignedHeaders=(\S+), Signature=(\w+)$/.exec(req.headers.authorization) || []; const [date, region] = (scope || '').split('/');
    const canonical = [req.method, req.url, '', ...names.split(';').map((n) => `${n}:${req.headers[n]}`), '', names, req.headers['x-amz-content-sha256']].join('\n');
    const wanted = mac(mac(mac(mac(mac(`AWS4${secret}`, date), region), 's3'), 'aws4_request'), ['AWS4-HMAC-SHA256', req.headers['x-amz-date'], scope, sha(canonical)].join('\n')).toString('hex');
    if (key !== 'AKID' || given !== wanted || sha(data) !== req.headers['x-amz-content-sha256']) { res.writeHead(403); res.end('<Error><Code>SignatureDoesNotMatch</Code></Error>'); return; }
    if (req.method === 'PUT') { kept.set(req.url, data); res.end(); } else if (kept.has(req.url)) res.end(kept.get(req.url)); else { res.writeHead(404); res.end('<Error><Code>NoSuchKey</Code></Error>'); }
  });
  return new Promise((done) => { s.listen(0, '127.0.0.1', () => done({ kept, url: `http://127.0.0.1:${s.address().port}`, stop: () => { s.close(); s.closeAllConnections(); } })); });
}
test('the outside copy opens only with its key', async () => {
  const from = path.join(files, 'plain'); const locked = path.join(files, 'locked'); const back = path.join(files, 'back'); const data = Buffer.from('coal '.repeat(60000)); await writeFile(from, data);
  await encryptFile(from, locked, 'ABCD-EFGH-JKMN'); const seen = await readFile(locked); assert.equal(seen.includes('coal coal'), false);
  await decryptFile(locked, back, 'abcd efgh jkmn'); assert.deepEqual(await readFile(back), data);
  await assert.rejects(decryptFile(locked, `${back}2`, 'ABCD-EFGH-JKMX'), /key is wrong/); seen[5000] ^= 1; await writeFile(locked, seen); await assert.rejects(decryptFile(locked, `${back}2`, 'ABCD-EFGH-JKMN'), /damaged/);
  await assert.rejects(decryptFile(from, `${back}2`, 'x'), /not an encrypted/); await writeFile(from, 'CTMS1'); await assert.rejects(decryptFile(from, `${back}2`, 'x'), /not an encrypted/); assert.deepEqual((await readdir(files)).filter((f) => f === 'back2'), [], 'a wrong key leaves nothing behind');
});

test('a backup also goes to a second folder and to a storage account, and a test brings it back', async () => {
  const folder = process.env.BACKUP_DIR; const disk = path.join(files, 'disk');
  refused(await owner.post('/settings/backups/test'), 409, /no outside copy/);
  process.env.BACKUP_COPY_DIR = disk; const missing = ok(await owner.post('/settings/backups'), 201);
  assert.match(missing.outside.error, /plugged in/); assert.equal(missing.files.length, 1, 'the backup itself is fine'); assert.match((await alerts(owner, 'backup'))[0].title, /outside the building failed/); assert.equal((await alerts(users.manager, 'backup')).length, 0);
  const { mkdir } = await import('node:fs/promises'); await mkdir(disk); const storage = await smallStorage('shh');
  try {
    Object.assign(process.env, { BACKUP_S3_ENDPOINT: `${storage.url}/`, BACKUP_S3_BUCKET: 'coal', BACKUP_S3_KEY: 'AKID', BACKUP_S3_SECRET: 'wrong' });
    assert.match(ok(await owner.post('/settings/backups'), 201).outside.error, /403 \(SignatureDoesNotMatch\)/);
    process.env.BACKUP_S3_SECRET = 'shh'; const done = ok(await owner.post('/settings/backups'), 201).outside; assert.deepEqual([done.error, done.places], [null, [disk, 'coal']]);
    const key = ok(await owner.post('/settings/backups/key')).key; assert.match(key, /^([A-Z2-9]{4}-){5}[A-Z2-9]{4}$/); assert.equal(key, await copyKey(folder)); refused(await users.manager.post('/settings/backups/key'), 403); assert.doesNotMatch(JSON.stringify(ok(await owner.get('/settings/backups'))), new RegExp(`${key}|shh`));
    assert.deepEqual(await readFile(path.join(disk, done.name)), storage.kept.get(`/coal/${done.name}`));
    const trips = (await one('SELECT COUNT(*)::int AS n FROM trips')).n;
    assert.equal(ok(await owner.post('/settings/backups/test')).outside.test.trips, trips, 'from the folder');
    delete process.env.BACKUP_COPY_DIR; const again = ok(await owner.post('/settings/backups/test')).outside; assert.deepEqual([again.test.full, again.test.trips], [true, trips], 'from the storage account');
    assert.equal(await one("SELECT 1 FROM pg_database WHERE datname LIKE '%restore_test'"), undefined); assert.equal(await backupTrouble(), null);
    process.env.BACKUP_KEY = 'ANOTHER-KEY'; refused(await owner.post('/settings/backups/test'), 503, /key is wrong/); assert.match((await backupTrouble()).title, /could not be restored/); delete process.env.BACKUP_KEY; ok(await owner.post('/settings/backups/test'));
    assert.deepEqual((await readdir(folder)).filter((f) => /\.(part|test)$/.test(f)), []);
    const state = path.join(folder, 'outside.json'); await writeFile(state, JSON.stringify({ ...JSON.parse(await readFile(state, 'utf8')), last_copy: new Date(Date.now() - 3 * 86400000).toISOString() })); assert.match((await backupTrouble()).title, /No .*copy/); assert.equal((await outsideStatus(folder)).on, true);
  } finally { storage.stop(); for (const k of Object.keys(process.env)) if (/^BACKUP_(COPY|S3|KEY$)/.test(k)) delete process.env[k]; }
});

// ---------------------------------------------------------------- four weeks of money
test('cash expected and to be paid: each amount once, in its week, a promise only for what was promised', async () => {
  const flow = async () => ok(await owner.get('/cashflow')); const p = await party(); const total = (f, side) => f.weeks.reduce((s, w) => s + w[side], 0);
  const lines = (f, name) => f.weeks.flatMap((w, i) => w.rows.filter((r) => r.name.includes(name)).map((r) => [i, r.date, r.amount, r.sure]));
  const start = await flow(); const inv = await invoice(await trip({ factory_id: p.id, weight_tons: 100 }), { credit_days: 9 }); await trip({ factory_id: p.id, weight_tons: 3 });
  let f = await flow(); assert.deepEqual(lines(f, inv.invoice_no), [[1, day(9), 10000, false]]); assert.equal(total(f, 'in') - total(start, 'in'), 10000, 'the unbilled trip comes only after the four weeks');
  ok(await owner.post(`/collections/${p.id}`, { note: 'Half on Friday', promised_amount: 4000, promised_on: day(2) }), 201); f = await flow();
  assert.deepEqual(lines(f, inv.invoice_no).sort(), [[0, day(2), 4000, true], [1, day(9), 6000, false]]);
  ok(await owner.post('/payments', { factory_id: p.id, payment_date: today(), amount: 1500 }), 201); f = await flow();
  assert.deepEqual(lines(f, inv.invoice_no).filter((l) => l[3]), [[0, day(2), 2500, true]], 'what he has paid since is no longer expected');
  assert.equal(lines(f, inv.invoice_no).reduce((s, l) => s + l[2], 0), 8500, 'and the whole balance is there once');
  // the oldest bill takes the promise first, and a promise without an amount covers everything
  const q = await party(); const [q1, q2] = [await invoice(await trip({ factory_id: q.id, trip_date: day(-6) }), { invoice_date: day(-5), credit_days: 15 }), await invoice(await trip({ factory_id: q.id }), { credit_days: 12 })];
  ok(await owner.post(`/collections/${q.id}`, { note: 'x y', promised_amount: 1200, promised_on: day(1) }), 201); f = await flow();
  assert.deepEqual([lines(f, q1.invoice_no), lines(f, q2.invoice_no).sort()], [[[0, day(1), 1000, true]], [[0, day(1), 200, true], [1, day(12), 800, false]]]);
  ok(await owner.post(`/collections/${q.id}`, { note: 'All of it', promised_on: day(3) }), 201); f = await flow();
  assert.deepEqual([lines(f, q1.invoice_no), lines(f, q2.invoice_no)], [[[0, day(3), 1000, true]], [[0, day(3), 1000, true]]]);
  ok(await owner.patch(`/invoices/${inv.id}/dispute`, { note: 'Not agreed' })); assert.deepEqual(lines(await flow(), inv.invoice_no), []); ok(await owner.patch(`/invoices/${inv.id}/dispute`, {}));
  const account = await bank(); ok(await owner.post('/banking/transactions', { bank_account_id: account.id, entry_date: today(), direction: 'credit', amount: 777, narration: 'Opening' }), 201);
  ok(await owner.post('/banking/loans', { loan_name: 'Truck', lender_name: 'HDFC', principal_amount: 100000, emi_amount: 5000, next_due_date: day(10), end_date: day(200) }), 201);
  const shop = ok(await owner.post('/suppliers', { name: 'Flow Pump', kind: 'pump', opening_balance: 900 }), 201); f = await flow();
  assert.equal(f.start, start.start + 777); assert.deepEqual([lines(f, 'EMI Truck')[0], lines(f, shop.name)[0]], [[1, day(10), 5000, true], [1, day(7), 900, false]]);
  let running = f.start; for (const w of f.weeks) { running = Math.round(running + w.in - w.out); assert.equal(w.balance, running); assert.equal(w.rows.reduce((s, r) => s + (r.side === 'in' ? r.amount : 0), 0), w.in); }
  assert.deepEqual([f.weeks[0].from, f.weeks[3].to], [today(), day(27)]);
});

test('a quote starts from what trips really cost, and is compared with the trips that follow', async () => {
  const m = await mine(); const p = await party();
  for (let i = 0; i < 5; i += 1) await trip({ mine_id: m.id, factory_id: p.id, distance_km: 2000, expense: { diesel_litres: 500, diesel_cost: 47000, toll: 1000, driver_allowance: 700 } });
  const b = ok(await owner.get('/quotes/basis?km=2100')); assert.deepEqual([b.similar, Number(b.kmpl), Number(b.diesel_price), Number(b.toll_per_km), Number(b.allowance)], [true, 4, 120, 0.5, 700]);
  const q = ok(await owner.post('/quotes', { name: 'New plant', mine_id: m.id, factory_id: p.id, km: 2000, tons: 30, rate: 1500, cost: 40000, inputs: { kmpl: 4 } }), 201); await query('UPDATE quotes SET created_at = NOW() - INTERVAL \'3 days\' WHERE id = $1', [q.id]);
  const row = ok(await owner.get('/quotes')).find((x) => x.id === q.id); assert.deepEqual([row.trips, Number(row.cost_real), Number(row.rate_real)], [5, 48700, 100]); ok(await owner.del(`/quotes/${q.id}`));
});

test('each role hears only what it may see', async () => {
  await query("INSERT INTO party_followups (factory_id, note, next_on) SELECT factory_id, 'call', CURRENT_DATE FROM invoice_status WHERE balance > 0 AND status = 'issued' LIMIT 1");
  const kinds = async (who) => new Set(ok(await who.get('/board/alerts')).map((a) => a.kind));
  const [o, m, a, d, v] = [await kinds(owner), await kinds(users.manager), await kinds(users.accountant), await kinds(users.dispatcher), await kinds(users.viewer)];
  for (const k of ['promise', 'invoice']) assert.deepEqual([o.has(k), m.has(k), a.has(k), d.has(k), v.has(k)], [true, true, true, false, false], k);
  for (const k of ['check', 'eway', 'service', 'order']) for (const s of [o, m, a, d, v]) assert.equal(s.has(k), true, k);
  assert.equal(v.has('claim'), false); assert.equal(d.has('claim'), true); refused(await users.driver.get('/board/alerts'), 403);
  // forty old bills do not hide the brakes
  const p = await party(); for (let i = 0; i < 41; i += 1) await query("INSERT INTO invoices (invoice_no, fy, seq, factory_id, invoice_date, due_date, gst_mode, gst_rate, taxable_amount, total_amount, seller, buyer) VALUES ($1, '20-21', $2, $3, '2020-05-01', '2020-05-20', 'none', 0, 10, 10, '{}', '{}')", [`OLD/${i}`, i + 1, p.id]);
  await query("INSERT INTO party_followups (factory_id, note, promised_on, next_on, created_at) VALUES ($1, 'Tomorrow', CURRENT_DATE - 1, CURRENT_DATE - 1, NOW() - INTERVAL '3 days')", [p.id]);
  const phone = ok(await owner.get('/notices')); assert.ok(phone.some((n) => n.id.startsWith('check-'))); assert.ok(phone.some((n) => n.id.startsWith('promise-'))); assert.equal(new Set(phone.map((n) => n.id)).size, phone.length);
  assert.equal(ok(await users.viewer.get('/notices')).some((n) => /promise|invoice|emi/.test(n.id)), false);
});

// ---------------------------------------------------------------- found in the review before release
const claimOf = async (t, kind, amount) => (await one('INSERT INTO expense_claims (driver_id, trip_id, kind, amount) VALUES ($1,$2,$3,$4) RETURNING id', [t.driver_id, t.id, kind, amount])).id;
const fastag = async (t, amount, at) => { const f = new FormData(); f.append('file', new Blob([`Date,Time,Vehicle No,Plaza,Amount\n${t.trip_date.split('-').reverse().join('/')},${at},${t.vehicle_no},Plaza,${amount}\n`]), 's.csv'); return ok(await owner.post('/tolls/import', f)); };
test('toll the driver paid in cash and FASTag toll add up in any order, and survive a cancelled trip', async () => {
  const t = await trip(); const toll = async () => (await costs(t.id))[2];
  const c = await claimOf(t, 'toll', 300); ok(await owner.post(`/claims/${c}/accept`, { amount: 250 }));
  await fastag(t, 2000, '10:00'); assert.equal(await toll(), 2250);
  await fastag(t, 700, '11:00'); assert.equal(await toll(), 2950);
  ok(await move(t.id, 'cancelled', { reason: 'test' })); assert.equal(await toll(), 250);
  ok(await move(t.id, 'planned')); assert.equal(Number(ok(await owner.post(`/claims/${c}/undo`, {})).amount), 300, 'what he asked for is back'); assert.equal(await toll(), 0);
});
test('a closed month asks for no more salary and takes no loose payment', async () => {
  const d = await driver({ salary: 18000 }); const m = month(0); const r = await open(m, d.id);
  const before = ok(await owner.get('/cashflow')).weeks.flatMap((w) => w.rows).find((x) => x.name === 'Driver salaries of this month')?.amount || 0;
  ok(await pay(m, [sheetRow(r, { leave_cut: 5000 })]), 201);
  assert.equal(Number(ok(await owner.get(`/drivers/${d.id}`)).current_month_salary_pending), 0);
  refused(await owner.post('/drivers/salary-payments', { driver_id: d.id, payment_date: today(), amount: 100 }), 409, /already paid and closed/);
  const after = ok(await owner.get('/cashflow')).weeks.flatMap((w) => w.rows).find((x) => x.name === 'Driver salaries of this month')?.amount || 0;
  if (before) assert.equal(before - after, 18000);
});
test('money a party paid ahead is not expected again', async () => {
  const t = await trip({ weight_tons: 10, rate_per_ton: 500 }); const p = (await one('SELECT name FROM factories WHERE id = $1', [t.factory_id])).name;
  const expected = async () => { const f = await one('SELECT uninvoiced_freight FROM party_ledger WHERE factory_id = $1', [t.factory_id]); assert.equal(Number(f.uninvoiced_freight), 5000); return ok(await owner.get('/cashflow')).weeks.flatMap((w) => w.rows).filter((x) => x.name.startsWith(p)).reduce((s, x) => s + x.amount, 0); };
  await query("UPDATE factories SET credit_days = 5 WHERE id = $1", [t.factory_id]);
  ok(await owner.post('/payments', { factory_id: t.factory_id, payment_date: today(), amount: 5000 }), 201); assert.equal(await expected(), 0);
});
test('many small credit notes never give back more GST than was charged', async () => {
  await query("UPDATE company_settings SET gstin = '22AAAAA0000A1Z5'"); const p = await party({ state_code: '22' }); const t = await trip({ factory_id: p.id, weight_tons: 1, rate_per_ton: 10 });
  const i = ok(await owner.post('/invoices', { factory_id: p.id, invoice_date: today(), gst_mode: 'forward', gst_rate: 5, legs: [{ trip_id: t.id, leg: 'out' }] }), 201); assert.equal(Number(i.total_amount), 10.5);
  for (let n = 0; n < 50; n += 1) ok(await owner.post(`/invoices/${i.id}/notes`, { kind: 'credit', note_date: today(), amount: 0.2, reason: 'small' }), 201);
  assert.equal(await due(i.id), 0);
});
test('a driver never lowers a meter reading of the day', async () => {
  const { saveReading } = await import('../src/modules/upkeep.js'); const v = await truck(); const read = async () => Number((await one('SELECT km FROM odometer_readings WHERE vehicle_id = $1', [v.id])).km);
  await assert.rejects(saveReading({ query }, { vehicleId: v.id, date: today(), km: 4500000, source: 'driver' }), /life/);
  ok(await owner.post('/service/readings', { read_on: today(), rows: [{ vehicle_id: v.id, km: 100000 }] }), 201);
  await assert.rejects(saveReading({ query }, { vehicleId: v.id, date: today(), km: 5, source: 'driver' }), /already a reading/); assert.equal(await read(), 100000);
});
test('two-step sign in needs the password, and signs other devices out; a reset frees only that person', async () => {
  const u = await login('dispatcher'); const twin = as(ok(await enter(u)).token); ok(await twin.get('/board'));
  const s = ok(await u.post('/auth/two-step/start')); secrets.set(u.id, s.secret);
  refused(await u.post('/auth/two-step/finish', { code: await code(u) }), 400); refused(await u.post('/auth/two-step/finish', { code: await code(u), password: 'wrong-one' }), 400, /password is wrong/);
  ok(await u.post('/auth/two-step/finish', { code: await code(u), password: u.password })); refused(await twin.get('/board'), 401); ok(await u.get('/board'));
  for (let n = 0; n < 9; n += 1) await as().post('/auth/login', { login: 'nobody@example.com', password: 'x' });
  ok(await owner.post(`/users/${u.id}/reset-password`)); refused(await as().post('/auth/login', { login: 'nobody@example.com', password: 'x' }), 429); resetAttempts();
});
test('the bill of an answered expense stays, and a driver with only expenses is archived', async () => {
  const t = await trip(); const c = await claimOf(t, 'food', 90); const f = ok(await users.dispatcher.post(`/files/claim/${c}`, form({}, jpeg)), 201);
  ok(await owner.post(`/claims/${c}/accept`, {})); refused(await users.dispatcher.del(`/files/${f.id}`), 403, /already answered/); ok(await owner.del(`/files/${f.id}`));
});
test('a new limit for a party leaves old losses as they were, and a planned trip keeps a truck idle', async () => {
  const p = await party(); const t = await trip({ factory_id: p.id, weight_tons: 100, received_tons: 99 }); const over = async () => Number((await one('SELECT shortage_over_tons AS n FROM trip_financials WHERE id = $1', [t.id])).n);
  const set = async (v) => ok(await owner.put(`/factories/${p.id}`, { name: p.name, shortage_allow_pct: v }));
  assert.equal(await over(), 1); await set(0.5); assert.equal(await over(), 0.5, 'the first limit also counts for trips already there'); await set(2); assert.equal(await over(), 0.5, 'a later one does not');
  const n = await trip({ factory_id: p.id, weight_tons: 100, received_tons: 98.5 }); assert.equal(Number((await one('SELECT shortage_over_tons AS n FROM trip_financials WHERE id = $1', [n.id])).n), 0);
  const idle = async () => (await one('SELECT idle_days FROM vehicle_overview WHERE id = $1', [t.vehicle_id])).idle_days; await query("UPDATE trips SET trip_date = CURRENT_DATE - 9, delivered_at = CURRENT_DATE - 8 WHERE id = $1", [t.id]);
  assert.equal(await idle(), 8); await trip({ vehicle_id: t.vehicle_id, trip_date: day(1), status: 'planned' }); assert.equal(await idle(), 8);
});
