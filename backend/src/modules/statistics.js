import { today } from '../config/env.js';
import { query } from '../config/db.js';

const n = (value) => Number(value || 0);
const shift = (iso, days) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const span = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;

// The days each own truck was out on a trip, and the days it could have been.
// A truck counts from its first trip or the day it was added, whichever is earlier.
const useSql = `
  own AS MATERIALIZED (SELECT v.id, v.vehicle_no, LEAST(v.created_at::date, (SELECT MIN(trip_date) FROM trips WHERE vehicle_id = v.id AND status <> 'cancelled')) AS since FROM vehicles v WHERE v.ownership = 'own' AND v.is_active),
  days AS MATERIALIZED (SELECT o.id, g::date AS day FROM own o, generate_series(GREATEST(o.since, $1::date)::timestamp, LEAST($2::date, CURRENT_DATE)::timestamp, '1 day') g),
  busy AS MATERIALIZED (SELECT DISTINCT t.vehicle_id AS id, g::date AS day FROM trips t JOIN own o ON o.id = t.vehicle_id, generate_series(GREATEST(t.trip_date, $1::date)::timestamp,
      LEAST(CASE WHEN t.status IN ('loading', 'in_transit') THEN CURRENT_DATE ELSE GREATEST(t.delivered_at::date, t.trip_date) END, $2::date)::timestamp, '1 day') g
    WHERE t.status NOT IN ('cancelled', 'planned') AND t.trip_date <= $2 AND (t.status IN ('loading', 'in_transit') OR GREATEST(t.delivered_at::date, t.trip_date) >= $1))`;
// Only trips that have left the mine, the same ones that parties owe money for.
const live = "status IN ('in_transit', 'delivered', 'closed') AND trip_date BETWEEN $1 AND $2";
const kmpl = 'ROUND(SUM(distance_km) FILTER (WHERE diesel_litres > 0) / NULLIF(SUM(diesel_litres) FILTER (WHERE distance_km IS NOT NULL), 0), 2)';

async function headline(from, to) {
  const args = [from, to];
  const [trips, use, pay] = await Promise.all([
    query(`SELECT COUNT(*)::INT AS trips, COALESCE(SUM(weight_tons), 0) AS tons, COALESCE(SUM(freight), 0) AS freight, COALESCE(SUM(profit), 0) AS profit, ROUND(SUM(profit) * 100 / NULLIF(SUM(freight), 0), 1) AS margin, ${kmpl} AS kmpl,
      ROUND((AVG(EXTRACT(EPOCH FROM delivered_at - loaded_at)) FILTER (WHERE delivered_at > loaded_at) / 3600)::numeric, 1) AS trip_hours, COUNT(*) FILTER (WHERE delivered_at > loaded_at)::INT AS timed_trips,
      ROUND(SUM(shortage_tons) * 1000 / NULLIF(SUM(weight_tons) FILTER (WHERE shortage_tons IS NOT NULL), 0), 1) AS short_kg_per_ton FROM trip_financials WHERE ${live}`, args),
    query(`WITH ${useSql} SELECT ROUND((SELECT COUNT(*) FROM busy) * 100.0 / NULLIF((SELECT COUNT(*) FROM days), 0), 1) AS truck_use`, args),
    query(`SELECT ROUND(SUM((p.payment_date - i.invoice_date) * a.amount) / NULLIF(SUM(a.amount), 0), 0) AS days_to_pay FROM payment_invoice_allocations a JOIN payments p ON p.id = a.payment_id JOIN invoices i ON i.id = a.invoice_id
      WHERE p.payment_type = 'receipt' AND p.payment_date BETWEEN $1 AND $2`, args)
  ]);
  const { timed_trips: timed, ...rest } = trips.rows[0];
  // A handful of timed trips says nothing about the average.
  return { ...rest, trip_hours: timed >= 5 ? rest.trip_hours : null, ...use.rows[0], ...pay.rows[0] };
}

/** Plain sentences for the few things that stand out. Each has a fixed rule, so the same data always says the same thing. */
function findings({ now, trucks, parties, ageing, diesel, days }) {
  const out = [];
  const freight = parties.reduce((s, p) => s + n(p.freight), 0);
  const top = parties[0];
  if (top && parties.length > 1 && n(top.freight) / freight >= 0.35) out.push({ text: `${top.factory_name} gives you ${Math.round(n(top.freight) * 100 / freight)}% of your freight. If they stop or pay late, it hurts.`, link: `/payments/${top.factory_id}` });
  const idle = trucks.filter((t) => t.days >= 14 && t.busy / t.days < 0.35);
  if (idle.length) out.push({ text: `${idle.length} of ${trucks.length} own trucks ${idle.length === 1 ? 'was' : 'were'} out on less than 35% of days. The least used is ${idle.sort((a, b) => a.busy / a.days - b.busy / b.days)[0].vehicle_no}.`, link: '/trucks' });
  const losing = trucks.filter((t) => n(t.net_profit) < 0);
  if (losing.length) out.push({ text: `${losing.length} own ${losing.length === 1 ? 'truck' : 'trucks'} lost money after repairs, challans and shop bills: ${losing.slice(0, 3).map((t) => t.vehicle_no).join(', ')}${losing.length > 3 ? ' and more' : ''}.`, link: '/reports' });
  const thirsty = now.kmpl ? trucks.filter((t) => t.trips >= 5 && t.kmpl && n(t.kmpl) < n(now.kmpl) * 0.9).sort((a, b) => a.kmpl - b.kmpl) : [];
  if (thirsty.length) out.push({ text: `${thirsty[0].vehicle_no} gives ${thirsty[0].kmpl} km/l and the average is ${now.kmpl}. Check the engine, tyres and diesel bills.`, link: `/trucks/${thirsty[0].vehicle_id}` });
  if (n(diesel.extra_cost) > 0 && n(diesel.extra_cost) >= n(diesel.cost) * 0.02) out.push({ text: `Trips used ${Math.round(n(diesel.extra_litres)).toLocaleString('en-IN')} litres more than their routes expect, about ₹${Math.round(n(diesel.extra_cost)).toLocaleString('en-IN')}.`, link: '/trips' });
  const old = n(ageing.d61_90) + n(ageing.d90);
  if (old > 0) out.push({ text: `₹${Math.round(old).toLocaleString('en-IN')} is more than 60 days late.`, link: '/payments' });
  const slow = parties.filter((p) => p.days_to_pay && p.credit_days && n(p.days_to_pay) > n(p.credit_days) + 7).sort((a, b) => (b.days_to_pay - b.credit_days) - (a.days_to_pay - a.credit_days))[0];
  if (slow) out.push({ text: `${slow.factory_name} pays in ${slow.days_to_pay} days on average. You allow ${slow.credit_days}.`, link: `/payments/${slow.factory_id}` });
  if (!out.length && now.trips && days >= 14) out.push({ text: 'Nothing unusual in this period.' });
  return out;
}

export async function loadStatistics(fromGiven, toGiven) {
  const to = toGiven || today();
  const from = fromGiven || shift(to, -89);
  const days = Math.max(1, span(from, to));
  const before = [shift(from, -days), shift(from, -1)];
  const args = [from, to];
  const [now, earlier, months, monthUse, calendar, trucks, parties, ageing, diesel, drivers, halts, routes, pace] = await Promise.all([
    headline(from, to), headline(...before),
    query(`WITH t AS (SELECT date_trunc('month', trip_date::timestamp) AS month, COUNT(*)::INT AS trips, SUM(weight_tons) AS tons, SUM(freight) AS freight, SUM(total_expense) AS expenses, SUM(profit) AS profit,
        ROUND(SUM(total_expense) / NULLIF(SUM(weight_tons), 0), 0) AS cost_per_ton, ${kmpl} AS kmpl, ROUND(SUM(diesel_cost) FILTER (WHERE diesel_litres > 0) / NULLIF(SUM(diesel_litres) FILTER (WHERE diesel_cost > 0), 0), 2) AS diesel_price, SUM(shortage_tons) AS shortage
        FROM trip_financials WHERE status IN ('in_transit', 'delivered', 'closed') AND trip_date BETWEEN (date_trunc('month', CURRENT_DATE::timestamp) - INTERVAL '12 months')::date AND CURRENT_DATE GROUP BY 1)
      SELECT to_char(g, 'YYYY-MM-DD') AS month, COALESCE(trips, 0) AS trips, COALESCE(tons, 0) AS tons, COALESCE(freight, 0) AS freight, COALESCE(expenses, 0) AS expenses, COALESCE(profit, 0) AS profit, cost_per_ton, kmpl, diesel_price, COALESCE(shortage, 0) AS shortage
      FROM generate_series(date_trunc('month', CURRENT_DATE::timestamp) - INTERVAL '12 months', date_trunc('month', CURRENT_DATE::timestamp), '1 month') g LEFT JOIN t ON t.month = g ORDER BY g`),
    query(`WITH ${useSql}, d AS (SELECT to_char(day, 'YYYY-MM-01') AS month, COUNT(*) AS n FROM days GROUP BY 1), b AS (SELECT to_char(day, 'YYYY-MM-01') AS month, COUNT(*) AS n FROM busy GROUP BY 1)
      SELECT d.month, ROUND(COALESCE(b.n, 0) * 100.0 / d.n, 1) AS truck_use FROM d LEFT JOIN b USING (month)`, [`${shift(`${today().slice(0, 7)}-01`, -366).slice(0, 7)}-01`, today()]),
    query(`SELECT to_char(g, 'YYYY-MM-DD') AS day, COUNT(t.id)::INT AS trips, COALESCE(SUM(t.weight_tons), 0) AS tons FROM generate_series(date_trunc('week', CURRENT_DATE::timestamp) - INTERVAL '25 weeks', CURRENT_DATE::timestamp, '1 day') g
      LEFT JOIN trips t ON t.trip_date = g::date AND t.status NOT IN ('cancelled', 'planned') GROUP BY g ORDER BY g`),
    query(`WITH ${useSql} SELECT o.id AS vehicle_id, o.vehicle_no, COALESCE(d.n, 0) AS days, COALESCE(b.n, 0) AS busy,
        COALESCE(t.trips, 0) AS trips, t.kmpl, COALESCE(t.freight, 0) AS freight, COALESCE(m.workshop, 0) AS workshop,
        COALESCE(t.profit, 0) - COALESCE(m.cost, 0) AS net_profit
      FROM own o LEFT JOIN (SELECT id, COUNT(*)::INT AS n FROM days GROUP BY id) d ON d.id = o.id LEFT JOIN (SELECT id, COUNT(*)::INT AS n FROM busy GROUP BY id) b ON b.id = o.id
      LEFT JOIN (SELECT vehicle_id, COUNT(*)::INT AS trips, SUM(freight) AS freight, SUM(profit) AS profit, ${kmpl} AS kmpl FROM trip_financials WHERE ${live} GROUP BY vehicle_id) t ON t.vehicle_id = o.id
      LEFT JOIN (SELECT vehicle_id, SUM(amount) AS cost, SUM(amount) FILTER (WHERE kind = 'workshop') AS workshop FROM other_costs WHERE cost_date BETWEEN $1 AND $2 GROUP BY vehicle_id) m ON m.vehicle_id = o.id ORDER BY net_profit DESC, o.vehicle_no`, args),
    query(`SELECT p.id AS factory_id, p.name AS factory_name, COALESCE(p.credit_days, (SELECT credit_days FROM company_settings)) AS credit_days, COALESCE(b.freight, 0) AS freight, COALESCE(b.trips, 0) AS trips, l.pending_balance, l.overdue_amount, d.days_to_pay
      FROM factories p JOIN party_ledger l ON l.factory_id = p.id
      LEFT JOIN (SELECT factory_id, SUM(amount) AS freight, COUNT(DISTINCT trip_id)::INT AS trips FROM billable_legs WHERE trip_date BETWEEN $1 AND $2 GROUP BY factory_id) b ON b.factory_id = p.id
      LEFT JOIN (SELECT i.factory_id, ROUND(SUM((y.payment_date - i.invoice_date) * a.amount) / NULLIF(SUM(a.amount), 0), 0)::INT AS days_to_pay FROM payment_invoice_allocations a JOIN payments y ON y.id = a.payment_id JOIN invoices i ON i.id = a.invoice_id
        WHERE y.payment_type = 'receipt' AND y.payment_date BETWEEN $1 AND $2 GROUP BY i.factory_id) d ON d.factory_id = p.id
      WHERE b.freight > 0 OR l.pending_balance <> 0 OR d.days_to_pay IS NOT NULL ORDER BY freight DESC, p.name`, args),
    query(`SELECT COALESCE(SUM(balance) FILTER (WHERE days_overdue = 0), 0) AS not_due, COALESCE(SUM(balance) FILTER (WHERE days_overdue BETWEEN 1 AND 30), 0) AS d1_30, COALESCE(SUM(balance) FILTER (WHERE days_overdue BETWEEN 31 AND 60), 0) AS d31_60,
      COALESCE(SUM(balance) FILTER (WHERE days_overdue BETWEEN 61 AND 90), 0) AS d61_90, COALESCE(SUM(balance) FILTER (WHERE days_overdue > 90), 0) AS d90, (SELECT COALESCE(SUM(uninvoiced_freight), 0) FROM party_ledger) AS not_billed FROM invoice_status WHERE balance > 0`),
    query(`SELECT COALESCE(SUM(t.diesel_litres), 0) AS litres, COALESCE(SUM(t.diesel_cost), 0) AS cost, COALESCE(SUM(x.extra), 0) AS extra_litres, COALESCE(ROUND(SUM(x.extra * t.diesel_cost / t.diesel_litres), 0), 0) AS extra_cost
      FROM trip_financials t JOIN routes r ON r.id = t.route_id CROSS JOIN LATERAL (SELECT GREATEST(t.diesel_litres - r.expected_diesel_litres, 0) AS extra) x WHERE t.diesel_litres > 0 AND r.expected_diesel_litres > 0 AND t.${live.replace(' AND trip_date', ' AND t.trip_date')}`, args),
    query(`SELECT t.driver_id, MAX(t.driver_name) AS driver_name, COUNT(*)::INT AS trips, ROUND(SUM(GREATEST(t.diesel_litres - r.expected_diesel_litres, 0)), 0) AS extra_litres,
        ROUND(SUM(GREATEST(t.diesel_litres - r.expected_diesel_litres, 0) * t.diesel_cost / NULLIF(t.diesel_litres, 0)), 0) AS extra_cost
      FROM trip_financials t JOIN routes r ON r.id = t.route_id WHERE r.expected_diesel_litres > 0 AND t.driver_id IS NOT NULL AND t.${live.replace(' AND trip_date', ' AND t.trip_date')} GROUP BY t.driver_id
      HAVING SUM(GREATEST(t.diesel_litres - r.expected_diesel_litres, 0)) >= 1 ORDER BY extra_cost DESC NULLS LAST LIMIT 8`, args),
    query(`SELECT halt_type, COUNT(*)::INT AS times, ROUND((SUM(EXTRACT(EPOCH FROM COALESCE(ended_at, NOW()) - started_at)) / 3600)::numeric, 0) AS hours FROM trip_halt_logs WHERE started_at::date BETWEEN $1 AND $2 GROUP BY halt_type ORDER BY hours DESC`, args),
    query(`SELECT mine_name, factory_name, COUNT(*)::INT AS trips, ROUND((AVG(EXTRACT(EPOCH FROM delivered_at - loaded_at)) FILTER (WHERE delivered_at > loaded_at) / 3600)::numeric, 1) AS hours, ROUND(SUM(profit) / COUNT(*), 0) AS profit_per_trip,
      ROUND(SUM(shortage_tons) * 1000 / NULLIF(SUM(weight_tons) FILTER (WHERE shortage_tons IS NOT NULL), 0), 1) AS short_kg_per_ton
      FROM trip_financials WHERE ${live} AND mine_name IS NOT NULL AND factory_name IS NOT NULL GROUP BY mine_name, factory_name ORDER BY trips DESC LIMIT 30`, args),
    query(`SELECT EXTRACT(DAY FROM CURRENT_DATE)::INT AS day, EXTRACT(DAY FROM date_trunc('month', CURRENT_DATE) + INTERVAL '1 month - 1 day')::INT AS days, COALESCE(SUM(freight), 0) AS freight, COALESCE(SUM(profit), 0) AS profit, COUNT(*)::INT AS trips
      FROM trip_financials WHERE status IN ('in_transit', 'delivered', 'closed') AND trip_date BETWEEN date_trunc('month', CURRENT_DATE)::date AND CURRENT_DATE`)
  ]);
  const use = new Map(monthUse.rows.map((r) => [r.month, r.truck_use]));
  const p = pace.rows[0];
  const scale = p.days / p.day;
  const data = { now, trucks: trucks.rows, parties: parties.rows, ageing: ageing.rows[0], diesel: diesel.rows[0], days };
  return {
    from, to, days, before: { from: before[0], to: before[1] }, now, earlier: earlier.trips ? earlier : null,
    months: months.rows.map((m) => ({ ...m, truck_use: use.get(m.month) ?? null })), calendar: calendar.rows, trucks: trucks.rows, parties: parties.rows, ageing: ageing.rows[0], diesel: diesel.rows[0], drivers: drivers.rows, halts: halts.rows, routes: routes.rows,
    // A straight-line guess, only once a week of the month has passed.
    pace: p.day >= 7 && p.day < p.days && p.trips ? { day: p.day, days: p.days, trips: Math.round(p.trips * scale), freight: Math.round(n(p.freight) * scale), profit: Math.round(n(p.profit) * scale) } : null,
    findings: findings(data)
  };
}
