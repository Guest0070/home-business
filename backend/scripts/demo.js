// Fills an EMPTY database with made-up trucks, trips and bills so you can try the app.
import '../src/config/env.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import bcrypt from 'bcryptjs';
import { today } from '../src/config/env.js';
import { pool, query, withTransaction } from '../src/config/db.js';
import { migrate } from '../src/config/migrate.js';
import { insertRow } from '../src/modules/fleet.js';
import { wheelsOf } from '../src/modules/upkeep.js';
import { createInvoice, createNote, recordReceipt } from '../src/services/billingService.js';
import { recordDriverStatus } from '../src/services/driverStatus.js';
import { moveTrip, saveTrip } from '../src/services/tripService.js';
import { toPaisa } from '../src/utils/money.js';

let seed = 20261223;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (list) => list[Math.floor(rnd() * list.length)];
const between = (a, b, dp = 0) => Number((a + rnd() * (b - a)).toFixed(dp));
const day = (offset) => { const d = new Date(`${today()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };

try {
  await migrate();
  if ((await query('SELECT 1 FROM trips LIMIT 1')).rows[0] || (await query('SELECT 1 FROM vehicles LIMIT 1')).rows[0]) throw new Error('This database already has trucks or trips. Demo data only goes into an empty one.');
  const password = process.env.DEMO_PASSWORD || randomBytes(6).toString('hex');
  const hash = await bcrypt.hash(password, 10);
  await withTransaction(async (c) => {
    await c.query("UPDATE company_settings SET company_name = 'Demo Roadlines', address = 'Transport Nagar, Raipur, Chhattisgarh 492001', phone = '9000000000', gstin = '22AAAAA0000A1Z5', state_code = '22', invoice_footer = 'Payment within the due date. Subject to Raipur jurisdiction.'");
    const user = async (name, email, role, extra = {}) => insertRow(c, 'users', { name, email, role, password_hash: hash, ...extra });
    const owner = await user('Demo Owner', 'owner@demo.local', 'admin');
    await user('Demo Dispatch', 'dispatch@demo.local', 'dispatcher');
    await user('Demo Accounts', 'accounts@demo.local', 'accountant');

    const mines = [];
    for (const [name, location] of [['Gevra', 'Korba'], ['Dipka', 'Korba'], ['Kusmunda', 'Korba'], ['Chhal', 'Raigarh']]) mines.push(await insertRow(c, 'mines', { name, location }));
    const parties = [];
    for (const [name, gstin, days] of [['Shakti Ispat', '22AABCS1111A1Z1', 15], ['Mahanadi Power', '22AABCM2222B1Z2', 30], ['Eastern Cement', '20AAACE3333C1Z3', 45], ['Balaji Sponge Iron', '22AABCB4444D1Z4', 20]]) {
      parties.push(await insertRow(c, 'factories', { name, gstin, state_code: gstin.slice(0, 2), credit_days: days, phone: '9000000200', address: 'Industrial Area' }));
    }
    for (const m of mines) for (const p of parties) await insertRow(c, 'routes', { mine_id: m.id, factory_id: p.id, distance_km: between(90, 320), expected_diesel_litres: null });
    await c.query('UPDATE routes SET expected_diesel_litres = ROUND(distance_km / 3.2)');

    const names = ['Raju Kumar', 'Sanjay Yadav', 'Mohan Sahu', 'Dilip Verma', 'Santosh Patel', 'Ramesh Nishad', 'Vijay Singh', 'Anil Dewangan', 'Manoj Tiwari', 'Kishan Lal', 'Bablu Khan', 'Suresh Rathore', 'Pappu Gond', 'Deepak Sinha', 'Hari Om', 'Imran Ali', 'Jagdish Sahu', 'Lakhan Netam', 'Naresh Kurre', 'Omprakash', 'Prakash Das', 'Rohit Sen', 'Shyam Lal', 'Tulsi Ram', 'Umesh Pal', 'Wasim Khan', 'Yogesh Sahu', 'Arjun Markam'];
    const drivers = [];
    for (const [i, name] of names.entries()) {
      const d = await insertRow(c, 'drivers', { name, phone: `90000${String(300 + i).padStart(5, '0')}`, license_no: `CG04 2015${String(1000 + i)}`, license_expiry: day(i === 4 ? 12 : between(100, 1500)), salary: between(16, 22) * 1000, per_trip_allowance: 600 });
      await c.query('UPDATE drivers SET created_at = NOW() - INTERVAL \'460 days\' WHERE id = $1', [d.id]);
      await recordDriverStatus(c, { driverId: d.id, status: 'available', startDate: day(-460) });
      drivers.push(d);
    }
    const trucks = [];
    for (let i = 0; i < 28; i += 1) {
      const market = i >= 23;
      trucks.push(await insertRow(c, 'vehicles', {
        vehicle_no: `${market ? pick(['JH10', 'OD09']) : 'CG04'}${pick(['MK', 'NB', 'LT', 'PC'])}${between(1000, 9999)}`, ownership: market ? 'market' : 'own', owner_name: market ? pick(['Ramesh Transport', 'Gupta Carriers']) : null, capacity_tons: 35, chassis_last5: String(between(10000, 99999))
      }));
    }
    for (const [i, t] of trucks.entries()) {
      for (const type of ['insurance', 'road_tax', 'fitness', 'all_india_permit', 'pollution_certificate']) {
        let due = between(25, 330);
        if (i === 3 && type === 'pollution_certificate') due = -1;
        if (i === 7 && type === 'insurance') due = 4;
        if (i === 11 && type === 'fitness') due = 9;
        if (i === 15 && type === 'all_india_permit') due = 6;
        await insertRow(c, 'vehicle_compliance_items', { vehicle_id: t.id, document_type: type, due_date: day(due), issue_date: day(due - 365), reference_no: `DEMO-${between(10000, 99999)}` });
      }
    }
    const orders = [];
    for (let i = 0; i < 6; i += 1) {
      orders.push(await insertRow(c, 'delivery_orders', {
        do_number: `DO-${1041 + i}`, issue_date: day(-45 + i * 6), mine_id: pick(mines).id, factory_id: parties[i % 4].id, total_tons: [1500, 2400, 1800, 3000, 2000, 1200][i], rate_per_ton: between(780, 1350),
        dispatch_target_date: day(-4 + i * 4), valid_until: day([-2, 2, 9, 16, 22, 30][i]), priority: ['high', 'normal', 'urgent', 'normal', 'normal', 'low'][i], broker_name: pick([null, 'Agarwal Coal Movers'])
      }));
    }
    const bank = await insertRow(c, 'bank_accounts', { account_name: 'Current account', bank_name: 'Demo Bank', account_number_last4: '4417', opening_balance: 1850000 });

    const tripIds = [];
    // Thirteen months of work: slower in the rains, busier since October, diesel and rates creeping up.
    const season = [0.95, 0.95, 1, 0.95, 0.9, 0.75, 0.55, 0.5, 0.65, 0.9, 1, 1];
    for (let back = 400; back >= 0; back -= 1) {
      const pace = back > 80 ? season[Number(day(-back).slice(5, 7)) - 1] * 0.92 : 1;
      const drift = 1 - back * 0.00018;
      const order = orders.filter((o) => o.issue_date <= day(-back));
      for (const [i, truck] of trucks.entries()) {
        if ((i + back) % 4 !== 0 || rnd() > 0.82 * pace * (i % 7 === 5 ? 0.6 : 1) || (back < 4 && [3, 9, 18, 21].includes(i))) continue;
        const o = order.length && rnd() < 0.55 ? pick(order) : null;
        const weight = between(27, 34.5, 2);
        const market = truck.ownership === 'market';
        const party = o ? parties.find((p) => p.id === o.factory_id) : pick(parties);
        const mine = o ? mines.find((m) => m.id === o.mine_id) : pick(mines);
        const km = Number((await c.query('SELECT distance_km FROM routes WHERE mine_id = $1 AND factory_id = $2', [mine.id, party.id])).rows[0].distance_km);
        const litres = Math.round(km / (between(2.9, 3.9, 2) * (i === 6 ? 0.82 : 1)) * (rnd() < 0.05 ? 1.5 : 1));
        const rate = Math.round((420 + km * 3.4) * drift);
        const saved = await saveTrip(c, {
          trip_date: day(-back), vehicle_id: truck.id, driver_id: drivers[i].id, mine_id: mine.id, factory_id: party.id, delivery_order_id: o?.id, weight_tons: weight, rate_per_ton: rate,
          status: back === 0 ? pick(['planned', 'loading', 'in_transit']) : back <= 2 ? pick(['in_transit', 'in_transit', 'delivered']) : 'delivered',
          ...(back > 2 ? { received_tons: Number((weight - (rnd() < 0.3 ? between(0.05, 0.6, 2) : 0)).toFixed(2)) } : {}),
          ...(rnd() < 0.15 && !market ? { return_party_id: pick(parties).id, return_from_name: party.name, return_to_name: 'Raipur', return_weight_tons: between(15, 25, 1), return_rate_per_ton: between(300, 520) } : {}),
          expense: market ? { hire_charges: Math.round(weight * rate * 0.9) } : { diesel_litres: litres, diesel_cost: Math.round(litres * 94.2 * drift), toll: Math.round(km * 2.1), driver_allowance: 600, other_expenses: pick([0, 0, 150, 300]) }
        }, owner.id).catch((error) => { if (error.statusCode === 409) return null; throw error; });
        if (!saved) continue;
        const t = saved.trip;
        if (t.status === 'delivered') {
          await c.query("UPDATE trips SET loaded_at = trip_date::timestamp + INTERVAL '9 hours', delivered_at = LEAST(trip_date::timestamp + INTERVAL '9 hours' + $3 * INTERVAL '1 hour', NOW()), pod_received = $2 WHERE id = $1", [t.id, back > 6 || rnd() < 0.4, between(km / 16, km / 9 + 8, 1)]);
          if (back > 30) await moveTrip(c, t.id, { status: 'closed' });
        }
        tripIds.push({ ...t, back, market });
        if (!market && back < 20 && rnd() < 0.5) await insertRow(c, 'driver_advances', { driver_id: t.driver_id, trip_id: t.id, entry_date: t.trip_date, amount: pick([1000, 1500, 2000]), created_by: owner.id });
      }
    }
    await c.query("UPDATE trips SET loaded_at = trip_date::timestamp + INTERVAL '9 hours' WHERE status = 'in_transit'");
    for (const [from, until] of [...Array.from({ length: 12 }, (_, i) => [400 - i * 30, 371 - i * 30]), [40, 20], [19, 8]]) {
      for (const p of parties) {
        const legs = (await c.query('SELECT b.trip_id, b.leg FROM billable_legs b WHERE b.factory_id = $1 AND b.trip_date BETWEEN $2 AND $3 AND b.status <> \'in_transit\' AND NOT EXISTS (SELECT 1 FROM invoice_lines l WHERE l.trip_id = b.trip_id AND l.leg = b.leg)', [p.id, day(-from), day(-until)])).rows;
        if (legs.length) await createInvoice(c, { factory_id: p.id, invoice_date: day(-until + 1), legs }, owner.id);
      }
    }
    for (const inv of (await c.query('SELECT * FROM invoices ORDER BY invoice_date, seq')).rows) {
      const paidOn = day(Math.round((new Date(inv.invoice_date) - new Date(today())) / 86400000) + between(10, 40));
      if (paidOn > today() || rnd() < (inv.invoice_date < day(-120) ? 0.03 : 0.2)) continue;
      const tds = Math.round(Number(inv.total_amount) * 0.02);
      await recordReceipt(c, { factory_id: inv.factory_id, payment_date: paidOn, amount: Number(inv.total_amount) - tds, tds_amount: tds, bank_account_id: bank.id, reference_no: `UTR${between(100000, 999999)}` }, owner.id);
    }
    for (const owner_name of ['Ramesh Transport', 'Gupta Carriers']) await insertRow(c, 'hire_payments', { owner_name, payment_date: day(-12), amount: 350000, bank_account_id: null, created_by: owner.id });
    for (let i = 0; i < 14; i += 1) {
      const t = trucks[i % 9];
      const paid = i > 8;
      await insertRow(c, 'traffic_challans', { challan_no: `CG${between(1e9, 9e9)}`, vehicle_id: t.id, driver_id: drivers[i % 9].id, offence_date: day(-between(3, 60)), offence: pick(['Overloading', 'No parking', 'Over speeding', 'Signal jump']), location: pick(['Bilaspur', 'Korba', 'Raipur']), amount: pick([500, 1000, 2000, 5000]), status: paid ? 'paid' : 'pending', paid_on: paid ? day(-2) : null, paid_amount: paid ? 1000 : null });
    }
    const jobs = [[9, -3, null, 'repair', 'Gearbox noise, opened at workshop', 18500], [18, -1, null, 'tyres', 'Two rear tyres', 41000], [2, -20, -19, 'service', 'Engine oil and filters', 9200], [5, -34, -31, 'repair', 'Clutch plate', 22400], [12, -9, -8, 'battery', 'New battery', 14500]];
    for (const [i, open, close, category, description, cost] of jobs) {
      await insertRow(c, 'maintenance_jobs', { vehicle_id: trucks[i].id, opened_on: day(open), closed_on: close === null ? null : day(close), category, description, parts_cost: cost, vendor: 'Sharma Motors', next_due_date: category === 'service' ? day(3) : null, created_by: owner.id });
      if (close === null) await c.query("UPDATE vehicles SET status = 'repair' WHERE id = $1", [trucks[i].id]);
    }
    const moving = (await c.query("SELECT id FROM trips WHERE status = 'in_transit' ORDER BY id LIMIT 1")).rows[0];
    if (moving) await insertRow(c, 'trip_halt_logs', { trip_id: moving.id, halt_type: 'breakdown', location: 'Near Bilaspur bypass', started_at: new Date(Date.now() - 3 * 3600e3) });
    for (let i = 0; i < 26; i += 1) {
      const t = pick(tripIds.filter((x) => x.back > 3 && x.back < 200));
      const start = new Date(`${day(-t.back)}T14:00:00+05:30`);
      await insertRow(c, 'trip_halt_logs', { trip_id: t.id, halt_type: pick(['breakdown', 'loading_delay', 'loading_delay', 'unloading_delay', 'rto_stop']), started_at: start, ended_at: new Date(start.getTime() + between(1, 9) * 3600e3) });
    }
    for (const back of [60, 95, 140, 180, 230, 290, 350]) await insertRow(c, 'maintenance_jobs', { vehicle_id: pick(trucks.slice(0, 23)).id, opened_on: day(-back), closed_on: day(-back + 1), category: pick(['repair', 'tyres', 'service']), description: pick(['Brake work', 'Tyre change', 'Service']), parts_cost: between(8, 60) * 1000, vendor: 'Sharma Motors', created_by: owner.id });
    const loan = await insertRow(c, 'bank_loans', { bank_account_id: bank.id, loan_name: 'Four tippers', lender_name: 'Demo Finance', principal_amount: 9200000, outstanding_amount: 6100000, emi_amount: 218000, interest_rate: 10.5, next_due_date: day(4) });
    for (let i = 0; i < 6; i += 1) await insertRow(c, 'bank_loan_installments', { loan_id: loan.id, due_date: day(4 + i * 30), amount: 218000 });
    // Pumps on credit, FASTag tolls and e-way bills. The slips and tolls are the ones already counted in the trips above.
    const pumps = [];
    for (const [name, phone, opening] of [['Jai Ambe Fuels, Korba', '9000000401', 84000], ['Highway Service Station', '9000000402', 0]]) pumps.push(await insertRow(c, 'suppliers', { name, kind: 'pump', phone, opening_balance: opening }));
    const tyres = await insertRow(c, 'suppliers', { name: 'Raipur Tyre House', kind: 'tyres', phone: '9000000403', opening_balance: 0 });
    await insertRow(c, 'suppliers', { name: 'Sharma Motors', kind: 'workshop', phone: '9000000404', opening_balance: 0 });
    const recent = (await c.query("SELECT t.id, t.trip_date, t.vehicle_id, t.status, t.loaded_at, t.delivered_at, t.distance_km, e.diesel_litres, e.diesel_cost, e.toll, v.ownership FROM trips t JOIN expenses e ON e.trip_id = t.id JOIN vehicles v ON v.id = t.vehicle_id WHERE t.trip_date >= $1 ORDER BY t.trip_date, t.lr_number", [day(-60)])).rows;
    const batch = randomUUID();
    const plazas = ['Bagdeva', 'Lohara', 'Tarpongi', 'Bilaspur Bypass', 'Chapa', 'Raigarh Road'];
    const toll = (trip, vehicleId, at, plaza, amount) => insertRow(c, 'toll_charges', { vehicle_id: vehicleId, trip_id: trip, paid_at: at, plaza, amount, reference_no: `FT${between(1e9, 9e9)}`, cost_on: trip ? 'trip' : 'truck', line_hash: randomUUID(), batch_id: batch, created_by: owner.id });
    let slip = 7100;
    for (const t of recent) {
      const ends = new Date(`${t.trip_date}T00:00:00Z`);
      ends.setUTCDate(ends.getUTCDate() + Math.ceil(Number(t.distance_km) / 200));
      await c.query('UPDATE trips SET eway_bill_no = $2, eway_valid_until = $3 WHERE id = $1 AND status <> \'closed\' AND status <> \'planned\'', [t.id, `6${between(1e10, 9.9e10)}`, ends.toISOString().slice(0, 10)]);
      if (t.ownership === 'market' || t.status === 'planned') continue;
      if (Number(t.diesel_cost) > 0 && rnd() < 0.8) await insertRow(c, 'supplier_entries', { supplier_id: pumps[rnd() < 0.65 ? 0 : 1].id, kind: 'bill', item: 'diesel', entry_date: t.trip_date, vehicle_id: t.vehicle_id, trip_id: t.id, on_trip: true, litres: t.diesel_litres, amount: t.diesel_cost, bill_no: String(slip += between(1, 6)), created_by: owner.id });
      if (t.loaded_at && Number(t.toll) > 0) {
        const start = new Date(t.loaded_at).getTime(); const stop = Math.min(t.delivered_at ? new Date(t.delivered_at).getTime() : Date.now(), Date.now());
        const first = Math.round(Number(t.toll) * 0.55);
        if (stop > start) for (const [part, amount] of [[0.3, first], [0.75, Number(t.toll) - first]]) await toll(t.id, t.vehicle_id, new Date(start + (stop - start) * part), pick(plazas), amount);
      }
    }
    for (const [back, i] of [[34, 5], [33, 5], [26, 12], [17, 5], [9, 20]]) await toll(null, trucks[i].id, new Date(`${day(-back)}T23:40:00+05:30`), pick(plazas), pick([165, 290, 340]));
    for (const minute of ['10', '14']) await toll(null, trucks[14].id, new Date(`${day(-13)}T06:${minute}:00+05:30`), 'Lohara', 340);
    for (const [pump, back, share] of [[0, 32, 0.4], [0, 14, 0.3], [1, 21, 0.6]]) {
      const taken = Number((await c.query("SELECT SUM(amount) AS s FROM supplier_entries WHERE supplier_id = $1 AND kind = 'bill'", [pumps[pump].id])).rows[0].s);
      await insertRow(c, 'supplier_entries', { supplier_id: pumps[pump].id, kind: 'payment', entry_date: day(-back), amount: Math.round(taken * share / 1000) * 1000, reference_no: `UTR${between(100000, 999999)}`, created_by: owner.id });
    }
    await insertRow(c, 'supplier_entries', { supplier_id: tyres.id, kind: 'bill', item: 'tyres', entry_date: day(-6), vehicle_id: trucks[8].id, amount: 38500, bill_no: 'RT-219', created_by: owner.id });
    await c.query("UPDATE trips SET eway_valid_until = $1 WHERE id = (SELECT id FROM trips WHERE status = 'in_transit' ORDER BY id DESC LIMIT 1)", [today()]);
    await c.query("UPDATE company_settings SET lr_terms = 'Goods are carried at the owner''s risk. Report any shortage on the day of unloading.'");
    const busy = (await c.query("SELECT driver_id FROM trips WHERE status = 'in_transit' LIMIT 1")).rows[0];
    if (busy) await user('Demo Driver', null, 'driver', { phone: '9000000999', driver_id: busy.driver_id });
    // ---- version 2.3. Everything below only adds to what is above, so the figures of the older screens stay as they were.
    const rows = async (sql, args = []) => (await c.query(sql, args)).rows;
    const at = (offset, time = '10:00') => new Date(`${day(offset)}T${time}:00+05:30`);
    await c.query("UPDATE company_settings SET insurance_phone = '9000000500'");
    for (const [i, pct] of [[0, 0.5], [1, 1], [2, 0.25]]) await c.query('UPDATE factories SET shortage_allow_pct = $1 WHERE id = $2', [pct, parties[i].id]);
    await c.query('UPDATE mines SET closed_weekday = 0 WHERE id = $1', [mines[2].id]);
    for (const [i, t] of trucks.entries()) { t.wheels = [12, 12, 14, 12, 10][i % 5]; await c.query('UPDATE vehicles SET wheels = $1 WHERE id = $2', [t.wheels, t.id]); }

    for (const m of mines) for (const [i, p] of parties.entries()) {
      if (m === mines[3] && i > 1) continue; // two routes without a rate, so the list shows what is missing
      const km = Number((await rows('SELECT distance_km FROM routes WHERE mine_id = $1 AND factory_id = $2', [m.id, p.id]))[0].distance_km);
      const rate = Math.round(420 + km * 3.4);
      await insertRow(c, 'freight_rates', { mine_id: m.id, factory_id: p.id, from_date: day(-240), rate: Math.round(rate * 0.95), created_by: owner.id });
      await insertRow(c, 'freight_rates', { mine_id: m.id, factory_id: p.id, from_date: day(-60), rate, created_by: owner.id, ...(m === mines[0] && i === 1 ? { base_diesel: 92, diesel_share: 40, notes: 'As per contract: 40% of freight moves with diesel' } : {}) });
    }
    for (const [back, price] of [[60, 92], [41, 92.6], [22, 93.4], [9, 94.2]]) await insertRow(c, 'diesel_prices', { price_on: day(-back), price, created_by: owner.id });
    for (const [i, tons, days, target] of [[0, 1450, 9, 8], [1, 1100, 13, 12]]) await insertRow(c, 'delivery_orders', { do_number: `DO-${1047 + i}`, issue_date: day(-5), mine_id: mines[i * 2].id, factory_id: parties[i].id, total_tons: tons, rate_per_ton: null, dispatch_target_date: day(target), valid_until: day(days), priority: i ? 'normal' : 'urgent' });

    // payments were typed in on the day they came, not all today, or every promise would look kept
    await c.query("UPDATE payments SET created_at = LEAST(payment_date::timestamp + INTERVAL '17 hours', NOW())");
    const late = await rows(`SELECT s.factory_id AS id, SUM(s.balance) AS due FROM invoice_status s WHERE s.balance > 0 AND s.status = 'issued' GROUP BY s.factory_id
      ORDER BY EXISTS (SELECT 1 FROM payments p WHERE p.factory_id = s.factory_id AND p.payment_date >= $1::date), due DESC`, [day(-7)]);
    const note = (who, back, text, extra) => who && insertRow(c, 'party_followups', { factory_id: who.id, note: text, created_by: owner.id, created_at: at(-back, '16:30'), ...extra });
    await note(late[0], 19, 'Accounts head on leave, call again next week', { next_on: day(-12) });
    if (late[0]) await note(late[0], 7, 'Mr Verma will release half this week', { promised_amount: Math.max(Math.round(late[0].due * 0.4 / 10000) * 10000, 10000), promised_on: day(-2), next_on: day(-2) });
    if (late[1]) await note(late[1], 4, 'Cheque is signed, bank transfer today', { promised_amount: Math.max(Math.round(late[1].due * 0.3 / 10000) * 10000, 10000), promised_on: today(), next_on: today() });
    await note(late[2], 3, 'Wants the unloading slips of last month first', { next_on: day(2) });
    const open = await rows("SELECT id, taxable_amount, factory_id FROM invoice_status WHERE status = 'issued' AND paid_amount = 0 AND invoice_date <= $1 ORDER BY invoice_date DESC, seq DESC", [day(-3)]);
    if (open[0]) await createNote(c, open[0].id, { kind: 'credit', note_date: day(-2), amount: 4850, reason: 'Shortage agreed after billing' }, owner.id);
    if (open.length > 2) await c.query("UPDATE invoices SET dispute_note = 'Party says one trip was billed at the old rate' WHERE id = $1", [open.at(-1).id]);

    // What drivers typed on the road. The accepted ones are already inside the costs of their trips.
    const claim = (t, kind, amount, extra = {}) => insertRow(c, 'expense_claims', { driver_id: t.driver_id, trip_id: t.id, kind, amount, client_ref: randomUUID(), ...extra });
    const going = await rows("SELECT t.id, t.driver_id, t.vehicle_id, t.trip_date, t.eway_valid_until FROM trips t WHERE t.status = 'in_transit' AND t.hired_owner IS NULL ORDER BY t.driver_id = $1 DESC, t.lr_number", [busy?.driver_id || null]);
    for (const [i, [kind, amount, notes, litres]] of [['toll', 340, 'FASTag did not work'], ['repair', 850, 'Puncture near Bilaspur'], ['diesel', 2826, null, 30], ['food', 220, null]].entries()) {
      if (!going.length) break;
      const made = await claim(going[i % going.length], kind, amount, { notes, litres, spent_at: new Date(Date.now() - (i + 1) * 2700e3) });
      const photo = { toll: 'toll', repair: 'puncture', diesel: 'diesel' }[kind];
      if (!photo) continue;
      const data = await readFile(new URL(`./demo-photos/${photo}.jpg`, import.meta.url));
      await insertRow(c, 'attachments', { entity_type: 'claim', entity_id: made.id, label: 'Bill', file_name: `${photo}.jpg`, mime_type: 'image/jpeg', size_bytes: data.length, data });
    }
    const spent = await rows(`SELECT t.id, t.driver_id, t.trip_date, e.other_expenses FROM trips t JOIN expenses e ON e.trip_id = t.id WHERE t.status = 'delivered' AND t.hired_owner IS NULL AND e.other_expenses > 0
      ORDER BY EXISTS (SELECT 1 FROM driver_advances a WHERE a.trip_id = t.id) DESC, t.lr_number DESC LIMIT 4`);
    for (const [i, t] of spent.entries()) {
      const when = at(Math.round((new Date(t.trip_date) - new Date(today())) / 86400000), '18:20');
      await claim(t, ['loading', 'repair', 'police', 'loading'][i], t.other_expenses, { spent_at: when, created_at: when, status: 'accepted', decided_by: owner.id, decided_at: new Date(when.getTime() + 15 * 3600e3) });
    }
    if (spent[0]) await claim(spent[0], 'food', 1800, { spent_at: at(-4, '20:00'), created_at: at(-4, '20:00'), status: 'refused', reason: 'Food is part of the bhatta', decided_by: owner.id, decided_at: at(-3) });

    // Two closed months of salary and one loan
    const first = (n) => { const d = new Date(`${today().slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
    const loanTo = drivers[2];
    await insertRow(c, 'driver_loans', { driver_id: loanTo.id, given_on: first(-3), amount: 20000, monthly_cut: 2500, notes: 'Sister’s wedding', created_by: owner.id });
    for (const n of [-2, -1]) {
      const month = first(n); const group = randomUUID();
      const paidOn = [`${first(n + 1).slice(0, 7)}-05`, today()].sort()[0];
      const label = new Date(`${month}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
      const monthDays = Math.round((new Date(first(n + 1)) - new Date(month)) / 86400000);
      for (const [i, d] of drivers.entries()) {
        const salary = Number(d.salary); const leave = i % 9 === 4 ? 3 : 0; const bonus = n === -1 && i === 6 ? 1000 : 0;
        const line = { salary, leave_days: leave, leave_cut: Math.round(salary / monthDays * leave), extra: bonus, extra_note: bonus ? 'Festival bonus' : null, loan_cut: d === loanTo ? 2500 : 0 };
        const net = salary - line.leave_cut + bonus - line.loan_cut;
        const sheet = await insertRow(c, 'salary_sheets', { driver_id: d.id, month, ...line, net, group_id: group, paid_on: paidOn, created_by: owner.id });
        await insertRow(c, 'driver_salary_payments', { driver_id: d.id, payment_date: paidOn, amount: net, narration: `Salary ${label} ${d.name}`, sheet_id: sheet.id, created_by: owner.id });
      }
    }

    // Meters, services and tyres. The meter runs a little under twice the loaded distance, because the way back counts too.
    const own = trucks.filter((t) => t.ownership === 'own');
    const driven = new Map(own.map((t) => [t.id, []]));
    for (const r of await rows("SELECT vehicle_id, trip_date, distance_km FROM trips WHERE status IN ('in_transit', 'delivered', 'closed') AND distance_km > 0")) driven.get(r.vehicle_id)?.push(r);
    for (const t of own) t.meter = between(60, 380) * 1000;
    const kmAt = (t, date) => t.meter + Math.round(driven.get(t.id).filter((r) => r.trip_date <= date).reduce((s, r) => s + Number(r.distance_km) * 1.9, 0));
    const plan = await rows('SELECT id, name FROM service_items ORDER BY name');
    for (const [i, t] of own.entries()) {
      for (const back of [58, 31, i % 6 + 2]) await insertRow(c, 'odometer_readings', { vehicle_id: t.id, read_on: day(-back), km: kmAt(t, day(-back)), source: i % 3 ? 'driver' : 'office', created_by: owner.id });
      if (i > 17) continue; // the last few have no service written down yet
      for (const item of plan) {
        const back = { 'Engine oil and filter': i === 3 ? 372 : 40 + i * 9, 'Diesel filter': 40 + i * 9, 'Air filter': 60 + i * 8, Greasing: i === 5 ? 37 : i === 8 ? 26 : 3 + i, 'Brake check': i === 11 ? 86 : 10 + i * 4 }[item.name] ?? 20;
        await insertRow(c, 'service_done', { vehicle_id: t.id, item_id: item.id, done_on: day(-back), km: kmAt(t, day(-back)), created_by: owner.id });
      }
    }
    let serial = 48210;
    const brandPrices = { MRF: 24800, Apollo: 23500, 'JK Tyre': 22100, CEAT: 21900 };
    const tyre = (brand, bought, extra) => insertRow(c, 'tyres', { serial_no: `${brand.slice(0, 2).toUpperCase()}${serial += between(3, 40)}`, brand, size: '10.00 R20', bought_on: day(-bought), price: brandPrices[brand], created_by: owner.id, ...extra });
    const event = (t, kind, back, extra) => insertRow(c, 'tyre_events', { tyre_id: t.id, kind, happened_on: day(-back), created_by: owner.id, ...extra });
    for (const [n, t] of [own[0], own[1], own[2], own[4]].entries()) for (const [i, position] of wheelsOf(t.wheels).entries()) {
      const back = position.startsWith('S') ? 90 : 60 + n * 70 + Math.floor(i / 4) * 35;
      const brand = Object.keys(brandPrices)[(n + Math.floor(i / 4)) % 4];
      const depth = Number(Math.max(16 - back / 26 - rnd() * 2, n === 3 && i === 5 ? 0 : 3.4).toFixed(1));
      const made = await tyre(brand, back + 4, { place: 'truck', vehicle_id: t.id, position, fitted_on: day(-back), fitted_km: kmAt(t, day(-back)), last_depth: n === 3 && i === 5 ? 1.8 : depth, last_pressure: n === 1 && i === 2 ? 88 : between(112, 122), checked_on: day(-6) });
      await event(made, 'fit', back, { vehicle_id: t.id, position, km: made.fitted_km });
      await event(made, 'check', 6, { vehicle_id: t.id, position, depth: made.last_depth, pressure: made.last_pressure });
    }
    for (let i = 0; i < 5; i += 1) await tyre(i < 3 ? 'MRF' : 'Apollo', 6);
    for (const [i, [place, end, from, to, notes]] of [['store', 'remove', 210, 25, 'Kept as a spare'], ['store', 'remove', 260, 70, null], ['retread', 'retread', 300, 11, 'Sent to Raipur Tyre House'], ['scrap', 'burst', 280, 33, 'Burst near Korba'], ['scrap', 'scrap', 380, 48, 'Side wall cut']].entries()) {
      const t = own[6 + i]; const position = ['2LO', '3RI', '2RI', '1L', '3LO'][i]; const a = kmAt(t, day(-from)); const b = kmAt(t, day(-to));
      const again = i === 1; // came back from retreading and waits in the store
      const made = await tyre(['CEAT', 'MRF', 'Apollo', 'JK Tyre', 'CEAT'][i], from + 5, { place, run_km: b - a, retreads: again ? 1 : 0, retread_cost: again ? 6200 : 0, last_depth: again ? 13 : 4, checked_on: day(-to), notes });
      await event(made, 'fit', from, { vehicle_id: t.id, position, km: a });
      await event(made, end, to, { vehicle_id: t.id, position, km: b, ran_km: b - a, notes });
      if (again) { await event(made, 'retread', 66, {}); await event(made, 'back', 52, { amount: 6200 }); }
    }

    // What drivers say about their trucks, and two accidents
    const [resting] = await rows("SELECT id, last_driver_id FROM vehicle_overview WHERE ownership = 'own' AND status = 'available' AND current_trip_id IS NULL AND dispatch_compliance_status <> 'blocked' ORDER BY vehicle_no LIMIT 1");
    const check = (extra) => insertRow(c, 'truck_checks', { client_ref: randomUUID(), ...extra });
    if (resting) await check({ vehicle_id: resting.id, driver_id: resting.last_driver_id, checked_at: new Date(Date.now() - 5 * 3600e3), faults: ['brakes'], notes: 'Pulls to the left when braking', status: 'open' });
    await check({ vehicle_id: own[2].id, driver_id: drivers[2].id, checked_at: at(-8, '06:40'), faults: ['lights'], notes: 'Left head lamp off', status: 'done', answer: 'Bulb changed at Sharma Motors', answered_by: owner.id, answered_at: at(-8, '09:10') });
    await check({ vehicle_id: own[2].id, driver_id: drivers[2].id, checked_at: at(-31, '06:15'), faults: ['lights', 'mirrors'], status: 'done', answer: 'Wiring repaired', answered_by: owner.id, answered_at: at(-30) });
    for (const t of going.slice(1, 5)) await check({ vehicle_id: t.vehicle_id, driver_id: t.driver_id, trip_id: t.id, checked_at: new Date(Math.min(at(0, '06:10').getTime(), Date.now() - 600e3)) });
    await insertRow(c, 'accidents', { vehicle_id: own[9].id, driver_id: drivers[9].id, happened_on: day(-6), place: 'Pali turn, Korba road', what_happened: 'Car came from the wrong side. Front bumper and radiator damaged.', injured: false, police_ref: 'Pali PS, GD 114', claim_no: 'DEMO-CL-2291', damage_cost: 86000, next_step: 'Surveyor visits the workshop', next_on: day(1), created_by: owner.id });
    await insertRow(c, 'accidents', { vehicle_id: own[14].id, driver_id: drivers[14].id, happened_on: day(-120), place: 'Dipka mine gate', what_happened: 'Reversed into the gate post while waiting to load.', damage_cost: 32000, claim_no: 'DEMO-CL-1874', claim_received: 24500, status: 'closed', created_by: owner.id });

    // One bill that ends tomorrow and one nobody has typed in yet. One that ends today is already there.
    const papersOf = going.filter((t) => t.eway_valid_until !== today()).slice(-2);
    if (papersOf[0]) await c.query('UPDATE trips SET eway_valid_until = $1 WHERE id = $2', [day(1), papersOf[0].id]);
    if (papersOf[1]) await c.query('UPDATE trips SET eway_bill_no = NULL, eway_valid_until = NULL WHERE id = $1', [papersOf[1].id]);
    // the same sum as on the screen: diesel and toll both ways, bhatta, other, and the truck's fixed cost for each day
    const q = { kmpl: 3.4, diesel_price: 94.2, toll_per_km: 2.1, allowance: 600, other: 150, days: 4, fixed_day: 1530, empty_return: 1, profit: 15, profit_rupees: 0 };
    const [km, load] = [410, 32];
    const cost = toPaisa(toPaisa(km * 2 / q.kmpl * q.diesel_price) + toPaisa(km * 2 * q.toll_per_km) + q.allowance + q.other + q.days * q.fixed_day);
    await insertRow(c, 'quotes', { name: 'Raigarh to Nagpur plant', km, tons: load, rate: toPaisa((cost + toPaisa(cost * q.profit / 100)) / load), cost, inputs: q, created_by: owner.id });
    await c.query('DELETE FROM audit_log');
  });
  console.log(`Demo data is ready. Password for every demo login: ${password}\n  owner@demo.local, accounts@demo.local, dispatch@demo.local, and driver 9000000999\nDelete this database before using the app for real.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
