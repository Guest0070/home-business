import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import { clientFor, freshDatabase } from './helpers.js';

const drop = await freshDatabase('api');
const { today } = await import('../src/config/env.js');
const { pool, query } = await import('../src/config/db.js');
const { migrate } = await import('../src/config/migrate.js');
const { default: app } = await import('../src/app.js');
const { resetAttempts } = await import('../src/services/authService.js');

let server; let as; let owner; const users = {}; const ids = {};
const day = (offset) => { const d = new Date(`${today()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
const ok = (res, status = 200) => { assert.equal(res.status, status, JSON.stringify(res.body)); return res.body; };
const refused = (res, status, words) => { assert.equal(res.status, status, JSON.stringify(res.body)); if (words) assert.match(res.body.message, words); };
const near = (a, b) => assert.ok(Math.abs(Number(a) - b) < 0.011, `${a} should be ${b}`);
const truck = async (no, extra = {}) => ok(await owner.post('/vehicles', { vehicle_no: no, ownership: 'own', ...extra }), 201).id;
const driver = async (name, extra = {}) => ok(await owner.post('/drivers', { name, ...extra }), 201).id;
const trip = async (extra = {}) => ok(await owner.post('/trips', { trip_date: today(), vehicle_id: ids.truck, driver_id: ids.driver, mine_id: ids.mine, factory_id: ids.party, weight_tons: 30, rate_per_ton: 1000, ...extra }), 201);
const move = (id, status, extra = {}) => owner.post(`/trips/${id}/status`, { status, ...extra });
async function sheet(name, header, rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(name);
  ws.addRow(header);
  rows.forEach((r) => ws.addRow(r));
  const form = new FormData();
  form.append('file', new Blob([await wb.xlsx.writeBuffer()]), 'file.xlsx');
  return form;
}
const csv = (text, fields = {}) => { const form = new FormData(); Object.entries(fields).forEach(([k, v]) => form.append(k, v)); form.append('file', new Blob([text]), 'statement.csv'); return form; };

before(async () => {
  await migrate({ log() {} });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  as = clientFor(`http://127.0.0.1:${server.address().port}/api`);
});
after(async () => { server.close(); server.closeAllConnections(); await pool.end(); await drop(); });

test('first run needs the setup code, and only works once', async () => {
  assert.equal(ok(await as().get('/auth/setup')).needed, true);
  const form = { name: 'Papa', email: 'Owner@Example.com', password: 'coal-trucks-42', company_name: 'Agrawal Roadlines' };
  refused(await as().post('/auth/setup', { ...form, code: '00000000' }), 403);
  refused(await as().post('/auth/setup', { ...form, password: 'short', code: '12345678' }), 400);
  owner = as(ok(await as().post('/auth/setup', { ...form, code: '12345678' }), 201).token);
  refused(await as().post('/auth/setup', { ...form, code: '12345678' }), 409);
  assert.equal(ok(await owner.get('/settings')).company_name, 'Agrawal Roadlines');
});

test('nobody can register themselves, and nothing opens without a login', async () => {
  assert.equal((await as().post('/auth/register', { name: 'Stranger', email: 's@x.com', password: 'password12', role: 'company' })).status, 401);
  for (const path of ['/board', '/trips', '/drivers', '/banking/accounts', '/payments', '/workspace/trips', '/google/status', '/users', '/files/00000000-0000-4000-8000-000000000000']) {
    assert.equal((await as().get(path)).status, 401, path);
  }
  assert.equal((await as('garbage').get('/trips')).status, 401);
});

test('logins: temporary password, forced change, roles, switching off', async () => {
  for (const role of ['manager', 'accountant', 'dispatcher', 'viewer']) {
    const made = ok(await owner.post('/users', { name: `The ${role}`, email: `${role}@example.com`, role }), 201);
    const first = ok(await as().post('/auth/login', { login: `${role}@example.com`, password: made.temporary_password }));
    assert.equal(first.user.must_change_password, true);
    refused(await as(first.token).get('/trips'), 403, /new password/);
    refused(await as(first.token).post('/auth/password', { current_password: made.temporary_password, new_password: 'Admin@12345' }), 400);
    const changed = ok(await as(first.token).post('/auth/password', { current_password: made.temporary_password, new_password: `good-${role}-pass` }));
    assert.equal((await as(first.token).get('/auth/me')).status, 401, 'old session ends');
    users[role] = as(changed.token);
    users[`${role}Id`] = made.user.id;
    ok(await users[role].get('/trips'));
  }
  refused(await users.manager.get('/users'), 403);
  refused(await users.manager.put('/settings', {}), 403);
  const list = ok(await owner.get('/users'));
  assert.ok(list.every((u) => !('password_hash' in u)));
  const me = list.find((u) => u.role === 'admin');
  refused(await owner.put(`/users/${me.id}`, { name: 'Papa', email: 'owner@example.com', role: 'viewer', is_active: true }), 409, /only owner/);
  ok(await owner.put(`/users/${users.viewerId}`, { name: 'Gone', email: 'viewer@example.com', role: 'viewer', is_active: false }));
  assert.equal((await users.viewer.get('/trips')).status, 401, 'works at once');
  ok(await owner.put(`/users/${users.viewerId}`, { name: 'Back', email: 'viewer@example.com', role: 'viewer', is_active: true }));
  users.viewer = as(ok(await as().post('/auth/login', { login: 'viewer@example.com', password: 'good-viewer-pass' })).token);
});

test('password guessing is stopped', async () => {
  for (let i = 0; i < 8; i += 1) refused(await as().post('/auth/login', { login: 'owner@example.com', password: `no${i}` }), 401);
  refused(await as().post('/auth/login', { login: 'owner@example.com', password: 'coal-trucks-42' }), 429);
  resetAttempts();
  ok(await as().post('/auth/login', { email: 'owner@example.com', password: 'coal-trucks-42' }));
});

test('masters: create, edit, clean truck numbers, duplicate messages', async () => {
  ids.truck = await truck('cg 04-ab 1234');
  assert.equal(ok(await owner.get(`/vehicles/${ids.truck}`)).vehicle_no, 'CG04AB1234');
  refused(await owner.post('/vehicles', { vehicle_no: 'CG04AB1234', ownership: 'own' }), 409, /already/);
  ids.driver = await driver('Raju Kumar', { salary: 22000, phone: '9000000101' });
  ids.mine = ok(await owner.post('/mines', { name: 'Gevra' }), 201).id;
  ids.party = ok(await owner.post('/factories', { name: 'Shakti Steel', state_code: '22' }), 201).id;
  refused(await owner.put(`/factories/${ids.party}`, { name: 'Shakti Steel', gstin: 'WRONG' }), 400, /GSTIN/);
  ok(await owner.post('/routes', { mine_id: ids.mine, factory_id: ids.party, distance_km: 200, expected_diesel_litres: 60 }), 201);
  refused(await users.viewer.post('/mines', { name: 'X mine' }), 403);
});

test('a trip keeps its date and moves through its stages, freeing truck and driver', async () => {
  const t = await trip({ expense: { diesel_litres: 60, diesel_cost: 5400, toll: 500 } });
  assert.equal(t.trip_date, today(), 'the date must not slip a day');
  assert.equal(t.status, 'planned');
  assert.match(t.lr_number, /^LR-\d{8}-0001$/);
  assert.equal(Number(t.distance_km), 200);
  near(t.profit, 24100);
  ok(await move(t.id, 'loading'));
  assert.equal(ok(await owner.get(`/vehicles/${ids.truck}`)).status, 'on_trip');
  refused(await owner.post('/trips', { trip_date: today(), vehicle_id: ids.truck, driver_name: 'Someone Else', status: 'in_transit' }), 409, /still on trip/);
  refused(await move(t.id, 'closed'), 409);
  ok(await move(t.id, 'in_transit', { weight_tons: 31 }));
  ok(await owner.post(`/trips/${t.id}/halts`, { halt_type: 'breakdown', location: 'Bilaspur' }), 201);
  refused(await owner.post(`/trips/${t.id}/halts`, { halt_type: 'breakdown' }), 409);
  const done = ok(await move(t.id, 'delivered', { received_tons: 30.8 }));
  near(done.shortage_tons, 0.2);
  const full = ok(await owner.get(`/trips/${t.id}`));
  assert.ok(full.halts[0].ended_at, 'delivery ends the halt');
  assert.ok(full.history.length > 3 && full.history.every((h) => h.user_name === 'Papa'), 'every change has a name on it');
  assert.equal(ok(await owner.get(`/vehicles/${ids.truck}`)).status, 'available');
  assert.equal(ok(await owner.get(`/drivers/${ids.driver}`)).status, 'available');
  ok(await move(t.id, 'closed'));
  refused(await owner.patch(`/trips/${t.id}/costs`, { toll: 1 }), 409, /[Rr]eopen/);
  refused(await owner.patch(`/workspace/trips/${t.id}`, { field: 'weight_tons', value: 5 }), 409, /[Rr]eopen/);
  refused(await users.dispatcher.post(`/trips/${t.id}/status`, { status: 'delivered' }), 403);
  ok(await users.manager.post(`/trips/${t.id}/status`, { status: 'delivered' }));
  ids.trip = t.id;
  ids.lr = t.lr_number;
});

test('reusing an LR number is refused and changes nothing', async () => {
  refused(await owner.post('/trips', { trip_date: today(), lr_number: ids.lr, vehicle_id: ids.truck, driver_name: 'Raju Kumar', weight_tons: 1 }), 409, /LR number/);
  near(ok(await owner.get(`/trips/${ids.trip}`)).weight_tons, 31);
});

test('editing a trip can clear a field, and leaves what was not sent', async () => {
  const t = await trip({ trip_date: day(-2), notes: 'call before unloading', expense: { toll: 700 } });
  assert.equal(t.status, 'delivered', 'old paperwork goes straight in');
  const base = { trip_date: t.trip_date, vehicle_id: ids.truck, driver_id: ids.driver };
  const kept = ok(await owner.put(`/trips/${t.id}`, { ...base, weight_tons: 25 }));
  assert.equal(kept.notes, 'call before unloading');
  near(kept.toll, 700);
  assert.equal(ok(await owner.put(`/trips/${t.id}`, { ...base, notes: '' })).notes, null);
  refused(await owner.put(`/trips/${t.id}`, { ...base, trip_date: '2026-02-31' }), 400, /date/i);
  refused(await owner.put(`/trips/${t.id}`, { ...base, weight_tons: -4 }), 400);
  refused(await move(t.id, 'cancelled'), 400, /why/);
  ok(await move(t.id, 'cancelled', { reason: 'entered twice' }));
  near(ok(await owner.get(`/trips/${t.id}`)).freight, 0);
  ok(await owner.del(`/trips/${t.id}`));
});

test('dispatchers never see or change money', async () => {
  const list = ok(await users.dispatcher.get('/trips'));
  for (const key of ['freight', 'profit', 'rate_per_ton', 'total_expense']) assert.ok(!(key in list.rows[0]) && !(key in list), key);
  assert.ok(!('salary' in ok(await users.dispatcher.get('/drivers'))[0]));
  assert.equal(ok(await users.dispatcher.get('/board')).money, null);
  const cols = ok(await users.dispatcher.get('/workspace/trips'));
  assert.ok(!cols.table.columns.some((c) => c.key === 'profit') && !('profit' in cols.rows[0]));
  refused(await users.dispatcher.patch(`/workspace/trips/${ids.trip}`, { field: 'rate_per_ton', value: 1 }), 400);
  for (const path of ['/payments', '/invoices', '/hire', '/banking/accounts', '/reports/summary', '/exports/payments', '/workspace/banking', '/drivers/salary-payments', '/settings/audit']) {
    assert.equal((await users.dispatcher.get(path)).status, 403, path);
  }
  const t = await trip({ trip_date: day(-1) });
  ok(await users.dispatcher.put(`/trips/${t.id}`, { trip_date: day(-1), vehicle_id: ids.truck, driver_id: ids.driver, weight_tons: 28, rate_per_ton: 1 }));
  near(ok(await owner.get(`/trips/${t.id}`)).rate_per_ton, 1000);
  ok(await users.dispatcher.put(`/drivers/${ids.driver}`, { name: 'Raju Kumar', phone: '9000000101' }));
  near(ok(await owner.get(`/drivers/${ids.driver}`)).salary, 22000);
  refused(await users.viewer.patch(`/workspace/trips/${ids.trip}`, { field: 'notes', value: 'x' }), 403);
});

test('a truck with an expired PUC cannot start, and a renewal clears it', async () => {
  const v = await truck('CG04PU0001');
  const d = await driver('Mohan Sahu');
  ok(await owner.post('/compliance', { vehicle_id: v, document_type: 'pollution_certificate', due_date: day(-1) }), 201);
  const t = ok(await owner.post('/trips', { trip_date: today(), vehicle_id: v, driver_id: d }), 201);
  refused(await move(t.id, 'loading'), 409, /PUC/);
  ok(await owner.post('/compliance', { vehicle_id: v, document_type: 'pollution_certificate', due_date: day(180) }), 201);
  ok(await move(t.id, 'loading'));
  assert.equal(ok(await owner.get(`/compliance?vehicleId=${v}`)).length, 1, 'the old paper is retired');
  ok(await owner.put(`/drivers/${d}`, { name: 'Mohan Sahu', license_expiry: day(-3) }));
  ok(await move(t.id, 'planned'));
  refused(await move(t.id, 'loading'), 409, /licence expired/);
  const pdf = await owner.get('/compliance/expiry-pdf');
  assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
});

test('return loads reach the paying party, and one trip number is never lost', async () => {
  refused(await owner.post('/trips', { trip_date: day(-1), vehicle_id: ids.truck, driver_id: ids.driver, return_weight_tons: 20, return_rate_per_ton: 500 }), 400, /return load/);
  await trip({ trip_date: day(-1), return_party_name: 'Fresh Cement', return_from_name: 'Raipur', return_weight_tons: 20, return_rate_per_ton: 500 });
  const fresh = ok(await owner.get('/payments/ledger')).find((p) => p.factory_name === 'Fresh Cement');
  near(fresh.pending_balance, 10000);
  const made = await Promise.all(Array.from({ length: 6 }, () => trip({ trip_date: day(-1) })));
  assert.equal(new Set(made.map((t) => t.lr_number)).size, 6);
});

test('two identical payments both reach the bank book; deleting one removes one', async () => {
  ids.bank = ok(await owner.post('/banking/accounts', { account_name: 'Main', bank_name: 'SBI', opening_balance: 1000 }), 201).id;
  const pay = { factory_id: ids.party, bank_account_id: ids.bank, payment_date: today(), amount: 5000 };
  const a = ok(await owner.post('/payments', pay), 201);
  ok(await owner.post('/payments', pay), 201);
  const balance = async () => Number(ok(await owner.get('/banking/accounts'))[0].current_balance);
  assert.equal(await balance(), 11000);
  refused(await owner.del(`/banking/transactions/${ok(await owner.get('/banking/transactions'))[0].id}`), 409, /payment/);
  ok(await owner.del(`/payments/${a.id}`));
  assert.equal(await balance(), 6000);
  refused(await owner.post('/payments', { ...pay, amount: 0 }), 400);
});

test('invoices: numbering, GST split, no double billing, oldest settled first', async () => {
  const party = ok(await owner.post('/factories', { name: 'Eastern Cement', gstin: '20AAACE1234F1Z5', credit_days: 10 }), 201).id;
  const t1 = await trip({ factory_id: party, trip_date: day(-6) });
  const t2 = await trip({ factory_id: party, trip_date: day(-5), weight_tons: 10 });
  const bill = (legs, extra = {}) => owner.post('/invoices', { factory_id: party, invoice_date: today(), legs, ...extra });
  refused(await bill([{ trip_id: t1.id, leg: 'out' }], { gst_mode: 'forward' }), 400, /GSTIN/);
  const settings = ok(await owner.get('/settings'));
  ok(await owner.put('/settings', { ...settings, gstin: '22AAAAA0000A1Z5' }));
  refused(await bill([{ trip_id: t1.id, leg: 'out' }], { invoice_date: day(-8) }), 400, /before/);
  const one = ok(await bill([{ trip_id: t1.id, leg: 'out' }], { gst_mode: 'forward', gst_rate: 5 }), 201);
  assert.match(one.invoice_no, /^INV\/\d\d-\d\d\/0001$/);
  assert.ok(one.invoice_no.length <= 16);
  near(one.igst, 1500); near(one.cgst, 0); near(one.total_amount, 31500);
  refused(await bill([{ trip_id: t1.id, leg: 'out' }]), 409, /already billed/);
  const two = ok(await bill([{ trip_id: t2.id, leg: 'out' }]), 201);
  near(two.total_amount, 10000); near(two.igst, 0);
  refused(await owner.put(`/trips/${t1.id}`, { trip_date: day(-6), vehicle_id: ids.truck, driver_id: ids.driver, weight_tons: 12 }), 409, /invoice/);

  ok(await owner.post('/payments', { factory_id: party, payment_date: today(), amount: 32000, tds_amount: 600 }), 201);
  const find = async (id) => ok(await owner.get('/invoices')).find((i) => i.id === id);
  assert.equal((await find(one.id)).payment_status, 'paid');
  near((await find(two.id)).balance, 8900);
  const ledger = ok(await owner.get('/payments/ledger')).find((p) => p.factory_id === party);
  near(ledger.pending_balance, 41500 - 32600);
  const statement = ok(await owner.get(`/payments/statement/${party}`));
  near(statement.closing, 8900);

  ok(await owner.post(`/invoices/${one.id}/cancel`, { reason: 'wrong rate' }));
  assert.equal((await find(two.id)).payment_status, 'paid', 'freed money moves to the next invoice');
  const three = ok(await bill([{ trip_id: t1.id, leg: 'out' }]), 201);
  assert.match(three.invoice_no, /0003$/, 'a cancelled number is never reused');
  near(three.total_amount - Number((await find(three.id)).balance), 22600);
});

test('GST inside the state splits in two', async () => {
  const t = await trip({ trip_date: day(-3), rate_per_ton: 333.33 });
  const inv = ok(await owner.post('/invoices', { factory_id: ids.party, invoice_date: today(), gst_mode: 'forward', gst_rate: 5, legs: [{ trip_id: t.id, leg: 'out' }] }), 201);
  near(inv.taxable_amount, 9999.9); near(inv.cgst, 250); near(inv.sgst, 250);
});

test('bank statement: bank wording, balances, ticking off, no double entry', async () => {
  const text = [
    'State Bank of India,,,,,', 'Account statement,,,,,', 'Txn Date,Value Date,Description,Ref No./Cheque No.,Debit,Credit,Balance',
    `${today().split('-').reverse().join('/')},,SHAKTI STEEL NEFT,UTR991,,"5,000.00","6,000.00"`,
    `${today().split('-').reverse().join('/')},,ATM CASH,,200.00,0.00,5800`,
    `${today().split('-').reverse().join('/')},,ATM CASH,,200.00,0.00,5800`,
    ',,Closing Balance,,,,5600'
  ].join('\n');
  const preview = ok(await owner.post('/banking/statement/preview', csv(text, { bank_account_id: ids.bank })));
  assert.deepEqual([preview.matched, preview.creates, preview.failed], [1, 2, 0], JSON.stringify(preview.rows));
  ok(await owner.post('/banking/statement/import', csv(text, { bank_account_id: ids.bank })));
  assert.equal(Number(ok(await owner.get('/banking/accounts'))[0].current_balance), 5600);
  const again = ok(await owner.post('/banking/statement/preview', csv(text, { bank_account_id: ids.bank })));
  assert.equal(again.duplicates, 3);
  const matched = ok(await owner.get('/banking/transactions')).find((t) => t.link_kind === 'payment');
  refused(await owner.patch(`/workspace/banking/${matched.id}`, { field: 'amount', value: 1 }), 409);
});

test('loans: month ends, interest, and undoing a paid EMI', async () => {
  const loan = ok(await owner.post('/banking/loans', { bank_account_id: ids.bank, loan_name: 'Tipper 1', lender_name: 'HDFC', principal_amount: 120000, interest_rate: 12, emi_amount: 11200, next_due_date: '2026-01-31', end_date: '2026-04-30' }), 201);
  const list = ok(await owner.get('/banking/loans'));
  assert.deepEqual(list.installments.map((i) => i.due_date), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  assert.equal(list.installments[0].status, 'overdue');
  const emi = list.installments[0].id;
  const owed = async () => Number(ok(await owner.get('/banking/loans')).loans[0].outstanding_amount);
  ok(await owner.patch(`/banking/installments/${emi}`, { status: 'paid' }));
  ok(await owner.patch(`/banking/installments/${emi}`, { status: 'paid' }));
  near(await owed(), 110000);
  assert.equal(Number(ok(await owner.get('/banking/accounts'))[0].current_balance), 5600 - 11200);
  ok(await owner.patch(`/banking/installments/${emi}`, { status: 'due' }));
  near(await owed(), 120000);
  assert.equal(Number(ok(await owner.get('/banking/accounts'))[0].current_balance), 5600);
  ok(await owner.del(`/banking/loans/${loan.id}`));
});

test('driver cash account: advance, trip spend, cash back', async () => {
  const d = await driver('Sanjay Yadav');
  const t = await trip({ driver_id: d, trip_date: day(-1), expense: { driver_allowance: 700, other_expenses: 300, toll: 400, toll_by_driver: true, diesel_cost: 5000 } });
  ok(await users.dispatcher.post('/drivers/cash', { driver_id: d, trip_id: t.id, entry_date: day(-1), amount: 3000 }), 201);
  near(ok(await owner.get(`/drivers/${d}/cash`)).balance, 1600);
  refused(await owner.post('/drivers/cash', { driver_id: ids.driver, trip_id: t.id, entry_date: today(), amount: 5 }), 400, /different driver/);
  ok(await owner.post('/drivers/cash', { driver_id: d, entry_date: today(), kind: 'returned', amount: 1600 }), 201);
  near(ok(await owner.get(`/drivers/${d}/cash`)).balance, 0);
});

test('hired trucks: what the owner is owed', async () => {
  const v = await truck('JH10MK4567', { ownership: 'market', owner_name: 'Ramesh Transport' });
  const d = await driver('Market Driver');
  const t = await trip({ vehicle_id: v, driver_id: d, trip_date: day(-1), expense: { hire_charges: 25000 } });
  near(t.profit, 5000);
  ok(await owner.post('/hire/payments', { owner_name: 'ramesh transport', payment_date: today(), amount: 20000 }), 201);
  ok(await owner.post('/hire/payments', { owner_name: 'Ramesh Transport', payment_date: today(), amount: 250, kind: 'tds' }), 201);
  near(ok(await owner.get('/hire/statement?owner=Ramesh%20Transport')).balance, 4750);
});

test('challans: paste many, find the driver, pay together', async () => {
  const res = ok(await owner.post('/challans/bulk', { rows: [
    { challan_no: 'cg1', vehicle_no: 'CG-04-AB-1234', offence_date: day(-6), amount: '₹2,000' }, { challan_no: 'CG2', vehicle_no: 'CG04AB1234', offence_date: day(-90), amount: 500 },
    { challan_no: 'CG2', vehicle_no: 'CG04AB1234', offence_date: day(-1), amount: 500 }, { challan_no: 'CG3', vehicle_no: 'XX00', offence_date: day(-1), amount: 500 }
  ] }));
  assert.equal(res.added, 2);
  assert.equal(res.skipped.length, 2);
  const list = ok(await owner.get('/challans?status=pending'));
  assert.equal(list.find((c) => c.challan_no === 'CG1').driver_name, 'Raju Kumar');
  assert.equal(list.find((c) => c.challan_no === 'CG2').driver_name, null);
  const paid = ok(await owner.post('/challans/pay', { items: list.map((c) => ({ id: c.id, paid_amount: c.amount })), paid_on: today(), payment_ref: 'PARIVAHAN-1' }));
  assert.equal(paid.total, 2500);
  refused(await owner.post('/challans/pay', { items: [{ id: list[0].id, paid_amount: 1 }], paid_on: today() }), 409);
});

test('workshop takes a truck off the road and gives it back', async () => {
  const v = await truck('CG04WS0001');
  const job = ok(await owner.post('/maintenance', { vehicle_id: v, opened_on: today(), description: 'Clutch plate', parts_cost: 8000 }), 201);
  assert.equal(ok(await owner.get(`/vehicles/${v}`)).status, 'repair');
  refused(await owner.post('/trips', { trip_date: today(), vehicle_id: v, driver_name: 'New Man', status: 'loading' }), 409, /workshop/);
  ok(await owner.put(`/maintenance/${job.id}`, { vehicle_id: v, opened_on: today(), closed_on: today(), description: 'Clutch plate', parts_cost: 8000, labour_cost: 1500 }));
  assert.equal(ok(await owner.get(`/vehicles/${v}`)).status, 'available');
  near(ok(await owner.get('/reports/summary')).trucks.find((r) => r.vehicle_id === v).net_profit, -9500);
});

test('the driver app shows a driver his own trips only', async () => {
  const mine = await trip({ trip_date: today() });
  const other = ok(await owner.post('/trips', { trip_date: today(), vehicle_id: await truck('CG04ZZ0009'), driver_id: await driver('Another Man') }), 201);
  const made = ok(await owner.post('/users', { name: 'Raju', phone: '+91 90000 00101', role: 'driver', driver_id: ids.driver }), 201);
  let session = ok(await as().post('/auth/login', { login: '9000000101', password: made.temporary_password }));
  session = ok(await as(session.token).post('/auth/password', { current_password: made.temporary_password, new_password: 'raju77' }));
  const raju = as(session.token);
  const home = ok(await raju.get('/me'));
  assert.deepEqual(home.current.map((t) => t.id), [mine.id]);
  assert.ok(!('freight' in home.current[0]));
  for (const path of ['/trips', '/board', '/drivers', '/vehicles', '/settings', '/workspace/tables', `/files/trip/${mine.id}`]) assert.equal((await raju.get(path)).status, 403, path);
  refused(await raju.post(`/me/trips/${other.id}/status`, { status: 'loading' }), 404);
  ok(await raju.post(`/me/trips/${mine.id}/status`, { status: 'loading' }));
  refused(await raju.post(`/me/trips/${mine.id}/status`, { status: 'delivered' }), 409);
  ok(await raju.post(`/me/trips/${mine.id}/status`, { status: 'in_transit', weight_tons: 29.5 }));
  ok(await raju.post(`/me/trips/${mine.id}/halt`, { halt_type: 'rto_stop' }), 201);
  ok(await raju.post(`/me/trips/${mine.id}/halt/end`));
  const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
  const form = (bytes, name) => { const x = new FormData(); x.append('file', new Blob([bytes]), name); return x; };
  const photo = ok(await raju.post(`/me/trips/${mine.id}/photo`, form(png, 'slip.png')), 201);
  refused(await raju.post(`/me/trips/${mine.id}/photo`, form(Buffer.from('<script>'), 'evil.png')), 400);
  assert.equal((await raju.get(`/files/${photo.id}`)).status, 200);
  assert.equal((await owner.get(`/files/${photo.id}`)).headers.get('content-type'), 'image/png');
  ok(await raju.post(`/me/trips/${mine.id}/status`, { status: 'delivered', received_tons: 29.4 }));
  const seen = await query("SELECT u.name FROM audit_log a JOIN users u ON u.id = a.user_id WHERE a.table_name = 'trips' AND a.row_id = $1 ORDER BY a.id DESC LIMIT 1", [mine.id]);
  assert.equal(seen.rows[0].name, 'Raju');
});

test('trip Excel: Indian dates, update by LR, bad rows reported, good rows saved', async () => {
  const head = ['trip_date', 'lr_number', 'vehicle_no', 'driver_name', 'weight_tons', 'rate_per_ton', 'toll'];
  const file = () => sheet('Trips', head, [
    [day(-4).split('-').reverse().join('/'), 'BOOK-1', 'CG04 AB 1234', 'Raju Kumar', '28.5', '1,100', 300], ['', ids.lr, '', '', '', '', 999],
    ['31/02/2026', 'BOOK-2', 'CG04AB1234', 'Raju Kumar', 1, 1, 1], [day(-4), 'BOOK-1', 'CG04AB1234', 'Raju Kumar', 1, 1, 1]
  ]);
  const preview = ok(await owner.post('/trips/import/preview', await file()));
  assert.deepEqual([preview.creates, preview.updates, preview.failed], [1, 1, 2], JSON.stringify(preview.rows.map((r) => r.errors)));
  ok(await owner.post('/trips/import', await file()));
  const row = ok(await owner.get('/trips?search=BOOK-1')).rows[0];
  assert.equal(row.trip_date, day(-4));
  near(row.freight, 31350);
  near(ok(await owner.get(`/trips/${ids.trip}`)).toll, 999);
  const who = await query("SELECT u.name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE a.table_name = 'trips' AND a.row_id = $1", [row.id]);
  assert.equal(who.rows[0].name, 'Papa', 'uploads are attributed too');
  for (const path of ['/trips/template', '/trips/export', '/vehicles/export', '/vehicles/template', '/drivers/export', '/drivers/template', '/delivery-orders/template', '/delivery-orders/export', '/payments/reconciliation/template']) {
    assert.equal((await owner.get(path)).body.subarray(0, 2).toString(), 'PK', path);
  }
});

test('shortage sheet deducts once and records the received weight', async () => {
  const t = await trip({ trip_date: day(-7), weight_tons: 30 });
  const file = () => sheet('Reconciliation', ['lr_number', 'factory_weight_tons'], [[t.lr_number, 29.5]]);
  assert.equal(ok(await owner.post('/payments/reconciliation/import', await file())).created, 1);
  assert.equal(ok(await owner.post('/payments/reconciliation/import', await file())).duplicates, 1);
  near(ok(await owner.get(`/trips/${t.id}`)).shortage_tons, 0.5);
  near(ok(await owner.get('/payments/ledger')).find((p) => p.factory_id === ids.party).shortage_deductions, 500);
});

test('other Excel imports work', async () => {
  const v = await sheet('Vehicles', ['vehicle_no', 'ownership'], [['CG 04 XL 0001', 'own'], ['CG04AB1234', '']]);
  assert.deepEqual([1, 1], (({ created, updated }) => [created, updated])(ok(await owner.post('/vehicles/import', v))));
  const d = await sheet('Drivers', ['name', 'phone', 'status', 'vacation_from', 'vacation_to'], [['Leave Man', '9111111111', 'vacation', today(), day(5)]]);
  assert.equal(ok(await owner.post('/drivers/import', d)).created, 1);
  const o = await sheet('DeliveryOrders', ['do_number', 'issue_date', 'mine_name', 'factory_name', 'total_tons', 'valid_until'], [['DO-9', day(-10), 'Gevra', 'Shakti Steel', '1,000', day(-1)]]);
  assert.equal(ok(await owner.post('/delivery-orders/import', o)).created, 1);
});

test('delivery order progress ignores cancelled trips', async () => {
  const order = ok(await owner.post('/delivery-orders', { do_number: 'do-1', issue_date: day(-5), mine_id: ids.mine, factory_id: ids.party, total_tons: 100, rate_per_ton: 900, valid_until: day(3) }), 201);
  const a = ok(await owner.post('/trips', { trip_date: day(-1), vehicle_id: ids.truck, driver_id: ids.driver, delivery_order_id: order.id, weight_tons: 40 }), 201);
  near(a.rate_per_ton, 900);
  const b = ok(await owner.post('/trips', { trip_date: day(-1), vehicle_id: ids.truck, driver_id: ids.driver, delivery_order_id: order.id, weight_tons: 60 }), 201);
  ok(await move(b.id, 'cancelled', { reason: 'not loaded' }));
  near(ok(await owner.get(`/delivery-orders/${order.id}`)).pending_tons, 60);
  refused(await owner.del(`/delivery-orders/${order.id}`), 409);
});

test('leave days are counted once', async () => {
  const d = await driver('Holiday Man');
  ok(await owner.patch(`/drivers/${d}/status`, { status: 'vacation', vacation_from: today(), vacation_to: day(4) }));
  ok(await owner.patch(`/drivers/${d}/status`, { status: 'available' }));
  const { history } = ok(await owner.get(`/drivers/${d}`));
  assert.equal(history.length, 1);
  assert.equal(history[0].status, 'available');
});

test('every sheet, export and report opens', async () => {
  const { tables } = ok(await owner.get('/workspace/tables'));
  assert.equal(tables.length, 9);
  for (const t of tables) {
    ok(await owner.get(`/workspace/${t.key}`));
    for (const c of t.columns) ok(await owner.get(`/workspace/${t.key}?sortBy=${c.key}&search=a`));
    for (const q of Object.keys(t.quickFilters)) ok(await owner.get(`/workspace/${t.key}?quickFilter=${q}`));
    ok(await owner.get(`/workspace/${t.key}/export.csv`));
  }
  for (const kind of ['trip-profit', 'truck-profit', 'driver-performance', 'diesel-usage', 'delivery-orders', 'payments', 'salary-payments', 'bank-accounts', 'bank-transactions', 'bank-loans', 'loan-installments', 'compliance-reminders', 'vehicles', 'challans', 'workshop', 'invoices', 'invoice-lines', 'party-ledger', 'hire-ledger', 'driver-cash']) {
    ok(await owner.get(`/exports/${kind}?from=${day(-30)}&to=${today()}`));
    ok(await owner.get(`/exports/${kind}`));
  }
  for (const path of ['/board', '/board/alerts', '/reports/summary', `/reports/summary?from=${day(-200)}&to=${today()}`, '/payments/ageing', '/compliance/matrix', '/drivers/cash', '/settings/audit', '/settings/backups', '/google/status', '/invoices/unbilled']) ok(await owner.get(path));
  const cell = ok(await owner.patch(`/workspace/trip_costs/${ids.trip}`, { field: 'toll', value: '650' }));
  near(cell.row.toll, 650);
  assert.equal(ok(await owner.get(`/workspace/trip_costs/${ids.trip}/history`)).length, 1);
});

test('money adds up the same way everywhere', async () => {
  const report = ok(await owner.get(`/reports/summary?from=${day(-400)}&to=${day(1)}`));
  const list = ok(await owner.get('/trips?pageSize=1'));
  near(report.totals.freight, Number(list.freight));
  near(report.totals.profit, Number(list.profit));
  near(report.daily.reduce((s, d) => s + Number(d.profit), 0), Number(report.totals.profit));
  for (const party of ok(await owner.get('/payments/ledger'))) {
    near(ok(await owner.get(`/payments/statement/${party.factory_id}?to=${day(1)}`)).closing, Number(party.pending_balance));
  }
});

test('one search finds everything a role may see', async () => {
  const kinds = async (who, q) => new Set(ok(await who.get(`/board/find?q=${encodeURIComponent(q)}`)).map((r) => r.kind));
  assert.ok((await kinds(owner, 'cg04 ab-1234')).has('truck'));
  assert.deepEqual([...(await kinds(owner, 'Shakti'))].sort(), ['invoice', 'order', 'party']);
  assert.deepEqual([...(await kinds(users.dispatcher, 'Shakti'))], ['order']);
  assert.equal(ok(await owner.get('/board/find?q=%25%25')).length, 0, 'wildcards are plain text');
});

test('the timeline covers trips and workshop days', async () => {
  const t = ok(await owner.get('/vehicles/timeline?days=14'));
  assert.equal(t.from, day(-13));
  assert.ok(t.trips.length > 3 && t.trips.every((x) => x.end_date >= x.start_date) && t.jobs.length > 0);
});

test('statistics agree with the trips they come from', async () => {
  const from = day(-20); const to = day(0);
  const s = ok(await owner.get(`/reports/statistics?from=${from}&to=${to}`));
  const report = ok(await owner.get(`/reports/summary?from=${from}&to=${to}`)).totals;
  for (const key of ['trips', 'tons', 'freight', 'profit', 'kmpl']) assert.equal(Number(s.now[key]), Number(report[key]), key);
  assert.deepEqual([s.days, s.before.from, s.before.to], [21, day(-41), day(-21)]);

  // Count the days each truck was out again, one trip at a time.
  const trips = ok(await owner.get(`/trips?from=${from}&to=${to}&pageSize=200`)).rows;
  const older = ok(await owner.get(`/trips?to=${day(-21)}&pageSize=200`)).rows;
  assert.ok(trips.length && trips.length < 200 && older.length < 200);
  const indiaDay = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  for (const truck of s.trucks) {
    const out = new Set();
    for (const t of [...trips, ...older]) {
      if (t.vehicle_id !== truck.vehicle_id || ['planned', 'cancelled'].includes(t.status)) continue;
      const end = ['loading', 'in_transit'].includes(t.status) ? to : t.delivered_at ? indiaDay(t.delivered_at) : t.trip_date;
      for (let i = -20; i <= 0; i += 1) if (day(i) >= t.trip_date && (day(i) <= end || day(i) === t.trip_date)) out.add(day(i));
    }
    assert.equal(truck.busy, out.size, truck.vehicle_no);
    assert.ok(truck.busy <= truck.days);
  }
  assert.ok(s.trucks.some((t) => t.busy > 1), 'some truck was out for days');
  const invoices = ok(await owner.get('/invoices'));
  const owed = (list) => list.reduce((sum, i) => sum + Number(i.balance), 0).toFixed(2);
  assert.equal((['not_due', 'd1_30', 'd31_60', 'd61_90', 'd90'].reduce((sum, k) => sum + Number(s.ageing[k]), 0)).toFixed(2), owed(invoices.filter((i) => Number(i.balance) > 0)));
  assert.equal(s.months.length, 13);
  assert.equal((await owner.get(`/reports/statistics?from=${to}&to=${from}`)).status, 400);
  assert.equal((await users.dispatcher.get('/reports/statistics')).status, 403);
  const empty = ok(await owner.get('/reports/statistics?from=2015-01-01&to=2015-02-01'));
  assert.equal(empty.earlier, null); assert.equal(empty.now.trips, 0);
});

test('updates kept on a phone without signal arrive once, with their own time', async () => {
  const driver = ok(await owner.post('/drivers', { name: 'Offline Driver', phone: '9811111111', license_no: 'OFF-1' }), 201);
  const truck = ok(await owner.post('/vehicles', { vehicle_no: 'CG04ZZ0001', ownership: 'own' }), 201);
  const login = ok(await owner.post('/users', { name: 'Offline Driver', phone: '9811111111', role: 'driver', driver_id: driver.id }), 201);
  const first = ok(await as().post('/auth/login', { login: '9811111111', password: login.temporary_password, device: 'app' }));
  const session = ok(await as(first.token).post('/auth/password', { current_password: login.temporary_password, new_password: 'truck-driver' }));
  const claims = JSON.parse(Buffer.from(session.token.split('.')[1], 'base64url'));
  assert.equal(claims.exp - claims.iat, 30 * 86400, 'the app stays signed in for 30 days, also after a new password');
  const phone = as(session.token);
  const t = ok(await owner.post('/trips', { trip_date: day(0), vehicle_id: truck.id, driver_id: driver.id, weight_tons: 30, status: 'planned' }), 201);
  const id = t.trip?.id || t.id;
  const notices = ok(await phone.get('/notices'));
  assert.deepEqual(notices.map((x) => x.id), [`trip-${id}`]);
  assert.ok(ok(await owner.get('/notices')).every((x) => x.id && x.title && x.link.startsWith('/')));

  const ago = (hours) => new Date(Date.now() - hours * 3600e3).toISOString();
  const send = async (path, body, status = 200) => { ok(await phone.post(`/me/trips/${id}${path}`, body), status); return ok(await phone.post(`/me/trips/${id}${path}`, body), status); };
  await send('/status', { status: 'loading', at: ago(9) });
  const left = ago(8);
  await send('/status', { status: 'in_transit', weight_tons: 29.5, at: left });
  await send('/halt', { halt_type: 'breakdown', at: ago(6) }, 201);
  await send('/halt/end', { at: ago(4) });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const photo = () => { const form = new FormData(); form.append('file', new Blob([png]), 'slip.png'); return form; };
  const one = ok(await phone.post(`/me/trips/${id}/photo`, photo()), 201);
  assert.equal(ok(await phone.post(`/me/trips/${id}/photo`, photo()), 201).id, one.id);
  await send('/status', { status: 'delivered', received_tons: 29.4, at: ago(1) });
  const saved = ok(await owner.get(`/trips/${id}`));
  assert.equal(new Date(saved.loaded_at).toISOString(), left);
  const hours = (a, b) => Math.round((new Date(b) - new Date(a)) / 3600e3);
  assert.equal(hours(saved.loaded_at, saved.delivered_at), 7);
  assert.equal(saved.halts.length, 1);
  assert.equal(hours(saved.halts[0].started_at, saved.halts[0].ended_at), 2);

  // A phone with a wrong clock cannot write the future or last year.
  const next = ok(await owner.post('/trips', { trip_date: day(0), vehicle_id: truck.id, driver_id: driver.id, weight_tons: 30, status: 'loading' }), 201);
  const nextId = next.trip?.id || next.id;
  ok(await phone.post(`/me/trips/${nextId}/status`, { status: 'in_transit', weight_tons: 30, at: '2031-01-01T00:00:00Z' }));
  assert.ok(Math.abs(Date.now() - new Date(ok(await owner.get(`/trips/${nextId}`)).loaded_at)) < 60000);
  ok(await move(nextId, 'delivered', { received_tons: 30 }));
});

test('amounts in the trips file are numbers Excel can add', async () => {
  const res = await owner.get('/trips/export');
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(res.body);
  const sheet = book.getWorksheet('Trips');
  assert.ok(sheet.rowCount > 5);
  const column = sheet.getRow(1).values.indexOf('weight_tons');
  assert.ok(column > 0 && sheet.getRow(1).font.bold);
  for (let i = 2; i <= sheet.rowCount; i += 1) assert.ok([null, 'number'].includes(sheet.getRow(i).getCell(column).value === null ? null : typeof sheet.getRow(i).getCell(column).value));
});

test('hostile text stays text', async () => {
  ok(await owner.post('/mines', { name: "=cmd|'/c calc'!A1" }), 201);
  await trip({ trip_date: day(-1), notes: '=HYPERLINK("http://x")' });
  const out = (await owner.get('/exports/trip-profit')).body.toString();
  assert.ok(out.includes(`"'=HYPERLINK(""http://x"")"`));
  assert.equal((await owner.get("/workspace/trips?sortBy=id;DROP TABLE trips&search=' OR 1=1 --")).status, 200);
  assert.equal((await owner.get('/trips/not-a-uuid')).status, 400);
});
