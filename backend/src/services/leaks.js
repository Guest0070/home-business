import { query } from '../config/db.js';

const n = (v) => Number(v || 0);
const left = "t.status IN ('in_transit', 'delivered', 'closed')";
const total = (rows, k = 'amount') => Math.round(rows.reduce((s, r) => s + n(r[k]), 0));

/**
 * Where money goes that should not. Each line has a fixed rule, says how it was worked out and links to where it can be fixed.
 * group: lost (gone or earned less), stuck (yours, but not with you), check (needs a person to look).
 */
export async function loadLeaks(from, to) {
  const args = [from, to];
  const [diesel, shortage, losing, idle, bare, twice, unbilled, late, norate, slips, cash, fines] = await Promise.all([
    query(`SELECT t.id, t.lr_number, t.vehicle_no, t.driver_name, t.trip_date, ROUND(t.diesel_litres - r.expected_diesel_litres) AS litres, ROUND((t.diesel_litres - r.expected_diesel_litres) * t.diesel_cost / t.diesel_litres) AS amount
      FROM trip_financials t JOIN routes r ON r.id = t.route_id WHERE ${left} AND t.trip_date BETWEEN $1 AND $2 AND t.diesel_litres > r.expected_diesel_litres * 1.05 AND t.diesel_cost > 0 ORDER BY amount DESC`, args),
    query(`SELECT t.id, t.lr_number, t.vehicle_no, t.driver_name, t.trip_date, t.shortage_over_tons AS tons, ROUND(t.shortage_over_tons * t.rate_per_ton) AS amount FROM trip_financials t
      WHERE ${left} AND t.trip_date BETWEEN $1 AND $2 AND t.shortage_over_tons > 0 AND t.rate_per_ton > 0 ORDER BY amount DESC`, args),
    query(`SELECT t.id, t.lr_number, t.vehicle_no, t.driver_name, t.trip_date, -t.profit AS amount FROM trip_financials t WHERE ${left} AND t.trip_date BETWEEN $1 AND $2 AND t.freight > 0 AND t.profit < 0 ORDER BY amount DESC`, args),
    query(`WITH span AS (SELECT $1::date AS a, LEAST($2::date, CURRENT_DATE) AS b),
      own AS (SELECT v.id, v.vehicle_no, GREATEST((SELECT a FROM span), LEAST(v.created_at::date, (SELECT MIN(trip_date) FROM trips WHERE vehicle_id = v.id AND status <> 'cancelled'))) AS since FROM vehicles v WHERE v.ownership = 'own' AND v.is_active),
      busy AS (SELECT DISTINCT o.id, g::date AS day FROM own o JOIN trips t ON t.vehicle_id = o.id AND t.status NOT IN ('cancelled', 'planned') AND t.trip_date <= (SELECT b FROM span),
        generate_series(GREATEST(t.trip_date, o.since)::timestamp, LEAST(CASE WHEN t.status IN ('loading', 'in_transit') THEN CURRENT_DATE ELSE GREATEST(t.delivered_at::date, t.trip_date) END, (SELECT b FROM span))::timestamp, '1 day') g),
      shop AS (SELECT DISTINCT o.id, g::date AS day FROM own o JOIN maintenance_jobs j ON j.vehicle_id = o.id AND j.off_road, generate_series(GREATEST(j.opened_on, o.since)::timestamp, LEAST(COALESCE(j.closed_on, CURRENT_DATE), (SELECT b FROM span))::timestamp, '1 day') g),
      day AS (SELECT o.id, o.vehicle_no, GREATEST((SELECT b FROM span) - o.since + 1, 0) AS days, (SELECT COUNT(*) FROM busy WHERE id = o.id) AS busy, (SELECT COUNT(*) FROM shop s WHERE s.id = o.id AND NOT EXISTS (SELECT 1 FROM busy x WHERE x.id = s.id AND x.day = s.day)) AS shop FROM own o),
      worth AS (SELECT GREATEST(SUM(t.profit), 0) / NULLIF((SELECT SUM(busy) FROM day), 0) AS a_day FROM trip_financials t JOIN own o ON o.id = t.vehicle_id WHERE ${left} AND t.trip_date BETWEEN $1 AND $2)
      SELECT id, vehicle_no, days, busy, shop, days - busy - shop AS idle, ROUND((SELECT a_day FROM worth)) AS a_day FROM day WHERE days >= 7 AND days - busy - shop > 0 ORDER BY idle DESC, vehicle_no`, args),
    query(`SELECT c.vehicle_id AS id, v.vehicle_no, COUNT(*)::INT AS times, MIN(c.paid_at) AS first_at, MAX(c.paid_at) AS last_at, string_agg(DISTINCT c.plaza, ', ') AS plazas, SUM(c.amount) AS amount
      FROM toll_charges c JOIN vehicles v ON v.id = c.vehicle_id WHERE c.trip_id IS NULL AND c.paid_at::date BETWEEN $1 AND $2 GROUP BY c.vehicle_id, v.vehicle_no ORDER BY amount DESC`, args),
    query(`SELECT c.id, v.vehicle_no, c.plaza, c.paid_at, c.amount FROM toll_charges c JOIN vehicles v ON v.id = c.vehicle_id WHERE c.paid_at::date BETWEEN $1 AND $2 AND c.plaza IS NOT NULL AND EXISTS (
      SELECT 1 FROM toll_charges o WHERE o.vehicle_id = c.vehicle_id AND o.id <> c.id AND LOWER(o.plaza) = LOWER(c.plaza) AND o.amount = c.amount AND (o.paid_at, o.id) < (c.paid_at, c.id) AND c.paid_at - o.paid_at <= INTERVAL '15 minutes') ORDER BY c.paid_at DESC`, args),
    query(`SELECT b.factory_id AS id, p.name, COUNT(*)::INT AS loads, MIN(b.trip_date) AS oldest, SUM(b.amount) AS amount FROM billable_legs b JOIN factories p ON p.id = b.factory_id
      WHERE b.trip_date <= CURRENT_DATE - 7 AND b.status <> 'in_transit' AND NOT EXISTS (SELECT 1 FROM invoice_lines l WHERE l.trip_id = b.trip_id AND l.leg = b.leg AND l.is_active) GROUP BY b.factory_id, p.name ORDER BY amount DESC`),
    query("SELECT factory_id AS id, factory_name AS name, COUNT(*)::INT AS invoices, MAX(days_overdue) AS days, SUM(balance) AS amount FROM invoice_status WHERE payment_status = 'overdue' GROUP BY factory_id, factory_name ORDER BY amount DESC"),
    query(`SELECT t.id, t.lr_number, t.vehicle_no, t.trip_date, t.weight_tons AS tons, t.factory_name AS name, (SELECT x.rate_per_ton FROM trips x WHERE x.factory_id = t.factory_id AND x.mine_id = t.mine_id AND x.rate_per_ton > 0 AND x.trip_date <= t.trip_date ORDER BY x.trip_date DESC LIMIT 1) * t.weight_tons AS amount
      FROM trip_financials t WHERE t.status IN ('delivered', 'closed') AND COALESCE(t.rate_per_ton, 0) = 0 AND t.factory_id IS NOT NULL ORDER BY t.trip_date`),
    query("SELECT t.id, t.lr_number, t.vehicle_no, t.driver_name, t.trip_date, t.factory_name AS name, t.freight AS amount FROM trip_financials t WHERE t.status = 'delivered' AND NOT t.pod_received AND t.delivered_at < CURRENT_DATE - 7 ORDER BY t.trip_date"),
    query(`SELECT c.driver_id AS id, c.driver_name AS name, c.balance AS amount FROM driver_cash c WHERE c.balance > 0 AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.driver_id = c.driver_id AND t.status IN ('planned', 'loading', 'in_transit')) ORDER BY amount DESC`),
    query(`SELECT v.id, v.vehicle_no, COUNT(*)::INT AS times, SUM(c.paid_amount) AS amount FROM traffic_challans c JOIN vehicles v ON v.id = c.vehicle_id WHERE c.status = 'paid' AND NOT c.recover_from_driver AND c.paid_on BETWEEN $1 AND $2 GROUP BY v.id, v.vehicle_no ORDER BY amount DESC`, args)
  ]);
  const tripRow = (detail) => (r) => ({ label: r.vehicle_no, plate: true, detail: detail(r), date: r.trip_date, amount: r.amount, link: `/trips/${r.id}` });
  const days = (x) => `${x} day${Number(x) === 1 ? '' : 's'}`;
  const lines = [
    { key: 'diesel', group: 'lost', title: 'Diesel above what the route needs', rule: 'Litres over the route’s expected litres, at the price paid on that trip. Trips within 5% are left out.', link: '/statistics', rows: diesel.rows.map(tripRow((r) => `${n(r.litres)} litres extra, ${r.driver_name}`)) },
    { key: 'shortage', group: 'lost', title: 'Coal that did not arrive', rule: 'Tons short beyond what the party allows, at the trip’s freight rate. If the party also charges you for the coal, the loss is bigger.', link: '/reports', rows: shortage.rows.map(tripRow((r) => `${n(r.tons)} t short, ${r.driver_name}`)) },
    { key: 'losing', group: 'lost', title: 'Trips that cost more than they earned', rule: 'Trips with freight where diesel, toll, bhatta and hire came to more.', link: '/trips', rows: losing.rows.map(tripRow((r) => [r.lr_number, r.driver_name].filter(Boolean).join(', '))) },
    { key: 'fines', group: 'lost', title: 'Challans you paid', rule: 'Paid in these dates and not recovered from the driver.', link: '/challans', rows: fines.rows.map((r) => ({ label: r.vehicle_no, plate: true, detail: `${r.times} challan${r.times === 1 ? '' : 's'}`, amount: r.amount, link: `/trucks/${r.id}` })) },
    { key: 'idle', group: 'lost', title: 'Own trucks standing free', rule: idle.rows[0] ? `Days with no trip and not in the workshop. On a day out, an own truck leaves about ₹${n(idle.rows[0].a_day).toLocaleString('en-IN')} before repairs, if there is a load for it.` : '', link: '/statistics', rows: idle.rows.map((r) => ({ label: r.vehicle_no, plate: true, detail: `free ${days(r.idle)} of ${r.days}`, link: `/trucks/${r.id}` })) },
    { key: 'late', group: 'stuck', now: true, title: 'Invoices past their due date', rule: 'As of today, whatever dates are chosen above.', link: '/invoices', rows: late.rows.map((r) => ({ label: r.name, detail: `${r.invoices} invoice${r.invoices === 1 ? '' : 's'}, up to ${days(r.days)} late`, amount: r.amount, link: `/payments/${r.id}` })) },
    { key: 'unbilled', group: 'stuck', now: true, title: 'Delivered over a week ago, not billed', rule: 'The party’s days to pay only start once you send the invoice.', link: '/invoices/new', rows: unbilled.rows.map((r) => ({ label: r.name, detail: `${r.loads} load${r.loads === 1 ? '' : 's'}, oldest`, date: r.oldest, amount: r.amount, link: `/invoices/new?party=${r.id}` })) },
    { key: 'slips', group: 'stuck', now: true, title: 'Unloading slip missing for over a week', rule: 'Without the slip a party can hold back the freight of that trip.', link: '/trips?papers=pending', rows: slips.rows.map(tripRow((r) => [r.name, r.driver_name].filter(Boolean).join(', '))) },
    { key: 'cash', group: 'stuck', now: true, title: 'Your cash with drivers who are on no trip', rule: 'Advances less what was spent and given back.', link: '/drivers', rows: cash.rows.map((r) => ({ label: r.name, detail: '', amount: r.amount, link: `/drivers/${r.id}` })) },
    { key: 'bare', group: 'check', title: 'Toll paid while the truck had no trip', rule: 'The truck passed a toll, but no trip was recorded then. Either a trip was not entered, or the truck ran for someone else.', link: '/tolls', rows: bare.rows.map((r) => ({ label: r.vehicle_no, plate: true, detail: `${r.times} time${r.times === 1 ? '' : 's'}: ${r.plazas || 'plaza not named'}, last on`, date: new Date(r.last_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), amount: r.amount, link: `/tolls?search=${r.vehicle_no}` })) },
    { key: 'twice', group: 'check', title: 'Same toll charged twice', rule: 'The same plaza and amount within 15 minutes. You can ask your FASTag bank for a refund.', link: '/tolls', rows: twice.rows.map((r) => ({ label: r.vehicle_no, plate: true, detail: r.plaza, date: new Date(r.paid_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), amount: r.amount, link: `/tolls?search=${r.vehicle_no}` })) },
    { key: 'norate', group: 'check', now: true, guess: true, title: 'Delivered with no freight rate', rule: 'These trips cannot be billed. The amount uses the last rate on the same route, where there is one.', link: '/trips', rows: norate.rows.map(tripRow((r) => [r.name, `${n(r.tons)} t`].filter(Boolean).join(', '))) }
  ].map((line) => ({ ...line, count: line.rows.length, amount: total(line.rows), rows: line.rows.slice(0, 40), ...(line.key === 'idle' && { days: total(idle.rows, 'idle') }) }));
  return { from, to, lines, lost: total(lines.filter((l) => l.group === 'lost' && !l.guess)), stuck: total(lines.filter((l) => l.group === 'stuck' && l.key !== 'slips')) };
}
