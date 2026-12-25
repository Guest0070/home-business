import { Router } from 'express';
import { z } from 'zod';
import { today } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { can } from '../config/permissions.js';
import { validate } from '../middleware/validate.js';
import { rateFor } from '../services/rates.js';
import { addDays, papersEnding } from '../services/readiness.js';
import { saveTrip } from '../services/tripService.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { insertRow, updateRow } from './fleet.js';

const isDate = (v) => f.date().safeParse(v).success;

// ---------------------------------------------------------------- tomorrow's plan
export const planRoutes = Router();
planRoutes.use(allow('ops.view'));
planRoutes.get('/', handle(async (req) => {
  const date = isDate(req.query.date) ? req.query.date : addDays(today(), 1);
  const [orders, trucks, planned, drivers] = await Promise.all([
    query(`SELECT o.id, o.do_number, o.mine_id, o.factory_id, o.mine_name, o.factory_name, o.pending_tons, o.valid_until, o.tracking_status, o.priority, p.trucks_a_day, p.recent_a_day, p.avg_load, p.loads_left, p.last_day, m.closed_weekday = EXTRACT(DOW FROM $1::date) AS mine_closed
      FROM delivery_order_progress o JOIN order_plan p ON p.id = o.id LEFT JOIN mines m ON m.id = o.mine_id WHERE o.pending_tons > 0 AND (o.valid_until IS NULL OR o.valid_until >= $1)
      ORDER BY p.recent_a_day < p.trucks_a_day DESC NULLS LAST, p.last_day NULLS LAST, o.do_number`, [date]),
    // when a truck on the road should be free: the usual days of its route, counted from the day it left
    query(`SELECT v.id, v.vehicle_no, v.ownership, v.status, v.capacity_tons, v.current_trip_id, v.current_trip_status, v.current_to, v.idle_days, v.last_driver_id, v.pending_challans, t.trip_date, r.days AS usual_days,
        CASE WHEN v.current_trip_id IS NULL THEN NULL ELSE t.trip_date + COALESCE(r.days, CEIL(COALESCE(t.distance_km, 300) / 300.0)::INT) END AS free_on,
        (SELECT MAX(h.checked_at) FROM truck_checks h WHERE h.vehicle_id = v.id AND h.status = 'open' AND h.faults && ARRAY['brakes', 'tyres']) IS NOT NULL AS bad_check,
        (SELECT x.delivered_at FROM trips x WHERE x.vehicle_id = v.id AND x.delivered_at IS NOT NULL ORDER BY x.delivered_at DESC LIMIT 1) AS last_delivered_at
      FROM vehicle_overview v LEFT JOIN trips t ON t.id = v.current_trip_id
      LEFT JOIN LATERAL (SELECT CEIL(AVG(d))::INT AS days FROM (SELECT GREATEST(x.delivered_at::date - x.trip_date, 0) AS d FROM trips x WHERE x.mine_id = t.mine_id AND x.factory_id = t.factory_id AND x.delivered_at IS NOT NULL ORDER BY x.trip_date DESC LIMIT 20) y) r ON TRUE
      WHERE v.is_active ORDER BY v.idle_days DESC NULLS FIRST, v.vehicle_no`),
    query("SELECT id, lr_number, status, vehicle_id, vehicle_no, driver_id, driver_name, driver_phone, delivery_order_id, do_number, mine_name, factory_name FROM trip_financials WHERE trip_date = $1 AND status IN ('planned', 'loading', 'in_transit') ORDER BY mine_name, vehicle_no", [date]),
    query("SELECT id, name, phone, status, vacation_from, vacation_to FROM drivers WHERE is_active AND status <> 'inactive' ORDER BY name")
  ]);
  const until = addDays(date, 2);
  const ending = await papersEnding({ query }, trucks.rows.map((t) => t.id), drivers.rows.map((d) => d.id), until);
  const day = new Date(`${date}T05:00:00+05:30`).getTime();
  return {
    date, orders: orders.rows, planned: planned.rows,
    trucks: trucks.rows.map((t) => ({
      ...t, usual_days: undefined,
      problems: [...ending.truck(t.id), ...(t.status === 'repair' ? ['In the workshop'] : []), ...(t.bad_check ? ['Driver reported bad brakes or tyres'] : []),
        ...(t.last_delivered_at && day - new Date(t.last_delivered_at).getTime() < 8 * 3600000 && day > new Date(t.last_delivered_at).getTime() ? ['Unloaded less than 8 hours before 5 am'] : [])]
    })),
    drivers: drivers.rows.map((d) => ({ ...d, problems: [...ending.driver(d.id), ...(d.vacation_from <= date && d.vacation_to >= date ? [`On leave until ${d.vacation_to}`] : [])] }))
  };
}));
planRoutes.post('/', allow('trips.write'), validate(body({ date: f.date(), rows: z.array(z.object({ vehicle_id: z.guid(), driver_id: z.guid('Choose a driver'), delivery_order_id: z.guid() })).min(1, 'Put at least one truck on an order').max(200) })), handle((req) => withTransaction(async (client) => {
  const { date, rows } = req.body;
  if (date < today()) throw new ApiError(400, 'That day has passed');
  for (const key of ['vehicle_id', 'driver_id']) if (new Set(rows.map((r) => r[key])).size < rows.length) throw new ApiError(400, `The same ${key === 'vehicle_id' ? 'truck' : 'driver'} is on the plan twice`);
  await client.query('SELECT pg_advisory_xact_lock(724506)');
  const clash = (await client.query("SELECT vehicle_no, driver_name, vehicle_id = ANY($2::uuid[]) AS truck FROM trip_financials WHERE trip_date = $1 AND status = 'planned' AND (vehicle_id = ANY($2::uuid[]) OR driver_id = ANY($3::uuid[])) LIMIT 1", [date, rows.map((r) => r.vehicle_id), rows.map((r) => r.driver_id)])).rows[0];
  if (clash) throw new ApiError(409, `${clash.truck ? clash.vehicle_no : clash.driver_name} is already planned for that day`);
  for (const r of rows) await saveTrip(client, { ...r, trip_date: date, status: 'planned' }, req.user.id);
  return { planned: rows.length };
}), 201));

// ---------------------------------------------------------------- agreed freight rates
export const rateRoutes = Router();
rateRoutes.use(allow('money.view'));
const rateShape = { mine_id: f.uuid(), factory_id: f.uuid(), from_date: f.date(), rate: f.amount(), base_diesel: f.optNumber(1, 500), diesel_share: f.optNumber(0, 100), notes: f.optText(500) };
rateRoutes.get('/', handle(async () => {
  const [rows, prices] = await Promise.all([
    query(`SELECT r.*, m.name AS mine_name, p.name AS factory_name, u.name AS by_name, r.id = (SELECT id FROM freight_rates x WHERE x.mine_id = r.mine_id AND x.factory_id = r.factory_id AND x.from_date <= CURRENT_DATE ORDER BY x.from_date DESC LIMIT 1) AS current,
        (SELECT COUNT(*)::INT FROM trips t WHERE t.mine_id = r.mine_id AND t.factory_id = r.factory_id AND t.status <> 'cancelled' AND t.trip_date > CURRENT_DATE - 30) AS trips_30
      FROM freight_rates r JOIN mines m ON m.id = r.mine_id JOIN factories p ON p.id = r.factory_id LEFT JOIN users u ON u.id = r.created_by ORDER BY m.name, p.name, r.from_date DESC`),
    query('SELECT d.*, u.name AS by_name FROM diesel_prices d LEFT JOIN users u ON u.id = d.created_by ORDER BY price_on DESC LIMIT 60')
  ]);
  const rates = await Promise.all(rows.rows.map(async (r) => (r.current ? { ...r, now: (await rateFor({ query }, r.mine_id, r.factory_id, today())).rate } : r)));
  return { rates, prices: prices.rows };
}));
rateRoutes.get('/for', handle(async (req) => (await rateFor({ query }, req.query.mine_id, req.query.factory_id, isDate(req.query.date) ? req.query.date : today())) || {}));
const pair = (b) => { if ((b.base_diesel === undefined) !== (b.diesel_share === undefined)) throw new ApiError(400, 'A diesel rule needs both the diesel price and the share of freight'); return b; };
// the owner or a manager agrees freight; accounts may look
rateRoutes.post('/', allow('trips.approve'), validate(body(rateShape)), handle((req) => insertRow({ query }, 'freight_rates', { ...pair(req.body), created_by: req.user.id }), 201));
rateRoutes.put('/:id', allow('trips.approve'), validate(idParam), validate(body(rateShape)), handle((req) => updateRow({ query }, 'freight_rates', req.params.id, { ...pair(req.body), base_diesel: req.body.base_diesel ?? null, diesel_share: req.body.diesel_share ?? null, created_by: req.user.id }, 'Rate')));
rateRoutes.delete('/:id', allow('trips.approve'), validate(idParam), handle(async (req) => { if (!(await query('DELETE FROM freight_rates WHERE id = $1 RETURNING id', [req.params.id])).rows[0]) throw new ApiError(404, 'Rate not found'); return { message: 'Rate deleted. Trips already made keep theirs.' }; }));
rateRoutes.post('/diesel', allow('billing.write'), validate(body({ price_on: f.date(), price: f.amount() })), handle(async (req) => {
  if (req.body.price > 500) throw new ApiError(400, 'Enter the price of one litre');
  return (await query('INSERT INTO diesel_prices (price_on, price, created_by) VALUES ($1,$2,$3) ON CONFLICT (price_on) DO UPDATE SET price = EXCLUDED.price, created_by = EXCLUDED.created_by RETURNING *', [req.body.price_on, req.body.price, req.user.id])).rows[0];
}, 201));

// ---------------------------------------------------------------- a rate for a new route
export const quoteRoutes = Router();
quoteRoutes.use(allow('money.view'));
quoteRoutes.get('/basis', handle(async (req) => {
  const km = Math.min(Math.max(Number(req.query.km) || 0, 1), 5000);
  const own = "ownership = 'own' AND status IN ('delivered', 'closed') AND distance_km > 0 AND trip_date > CURRENT_DATE - 180";
  const figures = `COUNT(*)::INT AS trips, ROUND(SUM(distance_km) FILTER (WHERE diesel_litres > 0) / NULLIF(SUM(diesel_litres), 0), 2) AS kmpl, ROUND(SUM(diesel_cost) FILTER (WHERE diesel_litres > 0) / NULLIF(SUM(diesel_litres) FILTER (WHERE diesel_cost > 0), 0), 2) AS diesel_price,
    ROUND(SUM(toll) / NULLIF(SUM(distance_km), 0), 2) AS toll_per_km, ROUND(AVG(driver_allowance)) AS allowance, ROUND(AVG(other_expenses)) AS other, ROUND(AVG(GREATEST(delivered_at::date - trip_date, 0) * 2 + 1), 1) AS days, ROUND(AVG(weight_tons), 1) AS tons`;
  const [near, all, fixed] = await Promise.all([
    query(`SELECT ${figures} FROM trip_financials WHERE ${own} AND distance_km BETWEEN $1::numeric * 0.7 AND $1::numeric * 1.3`, [km]),
    query(`SELECT ${figures} FROM trip_financials WHERE ${own}`),
    query(`WITH n AS (SELECT GREATEST(COUNT(*), 1) AS trucks FROM vehicles WHERE is_active AND ownership = 'own')
      SELECT ROUND((SELECT COALESCE(SUM(o.amount), 0) FROM other_costs o JOIN vehicles v ON v.id = o.vehicle_id WHERE v.ownership = 'own' AND cost_date > CURRENT_DATE - 180) / 180 / n.trucks) AS repairs,
        ROUND((SELECT COALESCE(SUM(emi_amount), 0) FROM bank_loans WHERE is_active) / 30 / n.trucks) AS emi, ROUND((SELECT COALESCE(SUM(salary), 0) FROM drivers WHERE is_active) / 30 / n.trucks) AS salary FROM n`)
  ]);
  const enough = near.rows[0].trips >= 5;
  const fixedCosts = { ...fixed.rows[0], emi: can(req.user, 'bank.view') ? fixed.rows[0].emi : 0, salary: can(req.user, 'salary.view') ? fixed.rows[0].salary : 0 };
  // today's price says more about a new rate than the average of half a year
  const price = (await query('SELECT price FROM diesel_prices WHERE price_on > CURRENT_DATE - 30 AND price_on <= CURRENT_DATE ORDER BY price_on DESC LIMIT 1')).rows[0]?.price;
  return { ...(enough ? near.rows[0] : all.rows[0]), ...(price && { diesel_price: price }), similar: enough, fixed: fixedCosts };
}));
quoteRoutes.get('/', handle(async () => (await query(
  `SELECT q.*, m.name AS mine_name, p.name AS factory_name, u.name AS by_name, r.trips, r.cost_real, r.rate_real FROM quotes q LEFT JOIN mines m ON m.id = q.mine_id LEFT JOIN factories p ON p.id = q.factory_id LEFT JOIN users u ON u.id = q.created_by
   LEFT JOIN LATERAL (SELECT COUNT(*)::INT AS trips, ROUND(AVG(total_expense)) AS cost_real, ROUND(AVG(rate_per_ton), 2) AS rate_real FROM (SELECT total_expense, rate_per_ton FROM trip_financials t WHERE t.mine_id = q.mine_id AND t.factory_id = q.factory_id AND t.ownership = 'own' AND t.status IN ('delivered', 'closed') AND t.trip_date >= q.created_at::date ORDER BY t.trip_date LIMIT 10) x) r ON TRUE
   ORDER BY q.created_at DESC LIMIT 100`)).rows));
quoteRoutes.post('/', validate(body({ name: f.text(160, 2), mine_id: f.optUuid(), factory_id: f.optUuid(), km: f.amount(), tons: f.amount(), rate: f.amount(), cost: f.amount(), inputs: z.record(z.string().max(40), z.number()) })), handle((req) => insertRow({ query }, 'quotes', { ...req.body, created_by: req.user.id }), 201));
quoteRoutes.delete('/:id', validate(idParam), handle(async (req) => { await query('DELETE FROM quotes WHERE id = $1', [req.params.id]); return { message: 'Quote deleted' }; }));

// ---------------------------------------------------------------- cash expected and to be paid
export const cashflowRoutes = Router();
cashflowRoutes.use(allow('bank.view'), allow('money.view'));
cashflowRoutes.get('/', handle(async (req) => {
  const now = today();
  const last = addDays(now, 27);
  const [banks, habits, invoices, unbilled, emis, shops, hire, salaries, running, promises] = await Promise.all([
    query('SELECT COALESCE(SUM(current_balance), 0) AS b FROM bank_account_balances WHERE is_active'),
    // how long each party really takes, by money: from the invoice date to the day each part was received
    query(`SELECT i.factory_id, ROUND(SUM((p.payment_date - i.invoice_date) * a.amount) / SUM(a.amount))::INT AS days FROM payment_invoice_allocations a JOIN invoices i ON i.id = a.invoice_id JOIN payments p ON p.id = a.payment_id
      WHERE p.payment_type = 'receipt' AND p.payment_date > CURRENT_DATE - 365 AND p.payment_date >= i.invoice_date GROUP BY i.factory_id`),
    query("SELECT id, invoice_no, factory_id, factory_name, invoice_date, due_date, balance FROM invoice_status WHERE status = 'issued' AND balance > 0 AND dispute_note IS NULL"),
    query(`SELECT l.factory_id, l.factory_name, LEAST(l.uninvoiced_freight, l.pending_balance - COALESCE((SELECT SUM(balance) FROM invoice_status i WHERE i.factory_id = l.factory_id AND i.status = 'issued'), 0)) AS amount
      FROM party_ledger l WHERE l.uninvoiced_freight > 0` /* less what they already paid ahead */),
    query("SELECT id, loan_name, due_date, amount FROM loan_installment_list WHERE is_active AND status IN ('due', 'overdue') AND due_date <= $1", [last]),
    query('SELECT id, name, balance FROM supplier_ledger WHERE balance > 0'),
    query('SELECT id, owner_name, balance FROM hire_ledger WHERE balance > 0'),
    query(`SELECT COALESCE(SUM(GREATEST(d.salary - LEAST(GREATEST(l.balance, 0), l.monthly_cut) - COALESCE((SELECT SUM(p.amount) FROM driver_salary_payments p WHERE p.driver_id = d.id AND p.sheet_id IS NULL AND p.payment_date >= date_trunc('month', CURRENT_DATE)), 0), 0))
        FILTER (WHERE NOT EXISTS (SELECT 1 FROM salary_sheets s WHERE s.driver_id = d.id AND s.month = date_trunc('month', CURRENT_DATE)::date)), 0) AS monthly, COALESCE(SUM(d.salary) FILTER (WHERE NOT EXISTS (SELECT 1 FROM salary_sheets s WHERE s.driver_id = d.id AND s.month = date_trunc('month', CURRENT_DATE - INTERVAL '1 month')::date)
        AND NOT EXISTS (SELECT 1 FROM driver_salary_payments p WHERE p.driver_id = d.id AND p.payment_date > CURRENT_DATE - 25)), 0) AS late
      FROM drivers d JOIN driver_loan_balances l ON l.driver_id = d.id WHERE d.is_active`),
    // money that leaves with the trucks each week, without what is bought on credit
    query(`SELECT GREATEST(COALESCE(SUM(total_expense - hire_charges), 0) - COALESCE((SELECT SUM(amount) FROM supplier_entries WHERE kind = 'bill' AND on_trip AND entry_date > CURRENT_DATE - 56), 0), 0) / 8 AS weekly
      FROM trip_financials WHERE status IN ('in_transit', 'delivered', 'closed') AND trip_date > CURRENT_DATE - 56`),
    query(`SELECT DISTINCT ON (c.factory_id) c.factory_id, c.promised_on, c.promised_amount - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.factory_id = c.factory_id AND p.payment_type IN ('receipt', 'tds') AND p.created_at > c.created_at), 0) AS amount
      FROM party_followups c WHERE c.promised_on >= CURRENT_DATE ORDER BY c.factory_id, c.created_at DESC`)
  ]);
  const usual = new Map(habits.rows.map((h) => [h.factory_id, h.days]));
  // a promise covers only its own amount, the oldest invoices first; without an amount it covers all of them
  const promised = new Map(promises.rows.map((p) => [p.factory_id, { on: p.promised_on, left: p.amount === null ? Infinity : Math.max(Number(p.amount), 0) }]));
  const lines = [];
  const add = (date, side, kind, name, amount, sure, link) => { if (Number(amount) > 0 && date <= last) lines.push({ date: date < now ? now : date, side, kind, name, amount: Math.round(Number(amount)), sure, link }); };
  for (const i of [...invoices.rows].sort((a, b) => (a.due_date < b.due_date ? -1 : 1))) {
    const promise = promised.get(i.factory_id);
    const sure = Math.min(Number(i.balance), promise?.left || 0);
    if (sure > 0) { promise.left -= sure; add(promise.on, 'in', 'invoice', `${i.factory_name}, ${i.invoice_no}`, sure, true, `/invoices/${i.id}`); }
    const day = usual.has(i.factory_id) ? addDays(i.invoice_date, usual.get(i.factory_id)) : i.due_date;
    // already later than he usually is: nobody knows the day, so it is put two weeks out
    add(day < now ? addDays(now, 14) : day, 'in', 'invoice', `${i.factory_name}, ${i.invoice_no}`, i.balance - sure, false, `/invoices/${i.id}`);
  }
  for (const u of unbilled.rows) add(addDays(now, 3 + (usual.get(u.factory_id) ?? 30)), 'in', 'unbilled', `${u.factory_name}, not billed yet`, u.amount, false, `/invoices/new?party=${u.factory_id}`);
  for (const e of emis.rows) add(e.due_date, 'out', 'emi', `EMI ${e.loan_name}`, e.amount, true, '/bank/loans');
  for (const s of shops.rows) add(addDays(now, 7), 'out', 'shop', s.name, s.balance, false, `/shops/${s.id}`);
  for (const h of hire.rows) add(addDays(now, 7), 'out', 'hire', `Truck hire ${h.owner_name}`, h.balance, false, '/hired');
  const nextMonth = addDays(`${now.slice(0, 7)}-28`, 4).slice(0, 7);
  if (can(req.user, 'salary.view')) {
    if (Number(salaries.rows[0].late) > 0 && now.slice(8) <= '15') add(addDays(now, 2), 'out', 'salary', 'Driver salaries of last month', salaries.rows[0].late, false, '/salaries');
    add(`${nextMonth}-05`, 'out', 'salary', 'Driver salaries of this month', salaries.rows[0].monthly, false, '/salaries');
  }
  for (let w = 0; w < 4; w += 1) add(addDays(now, w * 7 + 3), 'out', 'running', 'Diesel in cash, toll and bhatta (your average week)', running.rows[0].weekly, false, '/reports');
  const start = Number(banks.rows[0].b);
  let balance = start;
  const weeks = [0, 1, 2, 3].map((w) => {
    const from = addDays(now, w * 7); const to = addDays(from, 6);
    const rows = lines.filter((l) => l.date >= from && l.date <= to).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : b.amount - a.amount));
    const sum = (side) => rows.filter((r) => r.side === side).reduce((t, r) => t + r.amount, 0);
    const money = { from, to, in: sum('in'), out: sum('out'), rows };
    balance = Math.round(balance + money.in - money.out);
    return { ...money, balance };
  });
  return { start, weeks };
}));
