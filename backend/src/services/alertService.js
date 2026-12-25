import { timezone, today } from '../config/env.js';
import { query } from '../config/db.js';
import { can } from '../config/permissions.js';
import { loadCollections } from '../modules/collections.js';
import { backupTrouble } from './backupService.js';

const papers = {
  insurance: 'Insurance', road_tax: 'Road tax', fitness: 'Fitness', all_india_permit: 'National permit', pollution_certificate: 'PUC', mining_certificate: 'Mining certificate'
};
const halts = { breakdown: 'Breakdown', rto_stop: 'Stopped by RTO', loading_delay: 'Waiting to load', unloading_delay: 'Waiting to unload', other: 'Stopped' };
const inDays = (n) => (n < 0 ? `${-n} day${n === -1 ? '' : 's'} ago` : n === 0 ? 'today' : `in ${n} day${n === 1 ? '' : 's'}`);

/** The phone shows each id once. On the last day the e-way notice comes again at 4 pm, when extending opens, and at 10 pm. */
const hourNow = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hour12: false }).format(new Date())) % 24;
const slot = (days) => { if (days !== 0) return ''; const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hour12: false }).format(new Date())); return hour >= 22 ? '-c' : hour >= 16 ? '-b' : ''; };
/** Everything that needs someone to act, worst first. `link` is where to fix it. */
export async function loadAlerts(user) {
  const money = can(user, 'money.view');
  const jobs = [
    query(`SELECT h.id, h.trip_id, h.halt_type, h.location, h.started_at, t.lr_number, t.driver_name, v.vehicle_no FROM trip_halt_logs h JOIN trips t ON t.id = h.trip_id JOIN vehicles v ON v.id = t.vehicle_id WHERE h.ended_at IS NULL ORDER BY h.started_at`)
      .then((r) => r.rows.map((x) => ({ kind: 'halt', severity: 'high', id: x.id, vehicle_no: x.vehicle_no, title: halts[x.halt_type] || 'Stopped', detail: [x.driver_name, x.location, x.lr_number].filter(Boolean).join(', '), since: x.started_at, link: `#/trips/${x.trip_id}` }))),
    query(`SELECT * FROM (SELECT DISTINCT ON (c.vehicle_id, c.document_type) c.* FROM compliance_reminders c JOIN vehicles v ON v.id = c.vehicle_id WHERE v.is_active AND c.status <> 'completed' ORDER BY c.vehicle_id, c.document_type, c.due_date DESC) x WHERE reminder_state IN ('overdue', 'due_soon') ORDER BY due_date`)
      .then((r) => r.rows.map((x) => ({ kind: 'paper', severity: x.days_left <= 2 ? 'high' : 'medium', id: x.id, vehicle_no: x.vehicle_no, title: `${papers[x.document_type]} ${x.days_left < 0 ? 'expired' : 'expires'} ${inDays(x.days_left)}`, detail: x.due_date, link: `#/papers?truck=${x.vehicle_no}` }))),
    query(`SELECT t.id, t.lr_number, t.driver_name, v.vehicle_no, m.name AS mine, f.name AS party, CURRENT_DATE - COALESCE(t.loaded_at::date, t.trip_date) AS days FROM trips t JOIN vehicles v ON v.id = t.vehicle_id LEFT JOIN mines m ON m.id = t.mine_id LEFT JOIN factories f ON f.id = t.factory_id, company_settings s
        WHERE t.status IN ('in_transit', 'loading') AND CURRENT_DATE - COALESCE(t.loaded_at::date, t.trip_date) > s.slow_trip_days AND NOT EXISTS (SELECT 1 FROM trip_halt_logs h WHERE h.trip_id = t.id AND h.ended_at IS NULL) ORDER BY days DESC`)
      .then((r) => r.rows.map((x) => ({ kind: 'slow', severity: 'medium', id: x.id, vehicle_no: x.vehicle_no, title: `Still not delivered after ${x.days} days`, detail: [x.driver_name, [x.mine, x.party].filter(Boolean).join(' to ')].filter(Boolean).join(', '), link: `#/trips/${x.id}` }))),
    query("SELECT id, do_number, factory_name, pending_tons, tracking_status, days_left FROM delivery_order_progress WHERE status = 'open' AND pending_tons > 0 AND (tracking_status IN ('expired', 'behind') OR days_left BETWEEN 0 AND 2) ORDER BY days_left NULLS LAST")
      .then((r) => r.rows.map((x) => ({ kind: 'order', severity: x.tracking_status === 'expired' ? 'high' : 'medium', id: x.id, title: `D.O. ${x.do_number} ${x.tracking_status === 'expired' ? `expired ${inDays(x.days_left)}` : x.tracking_status === 'behind' ? 'is past its target date' : `expires ${inDays(x.days_left)}`}`, detail: `${Number(x.pending_tons).toLocaleString('en-IN')} t left to lift${x.factory_name ? `, ${x.factory_name}` : ''}`, link: `#/orders/${x.id}` }))),
    query("SELECT o.id, o.do_number, o.factory_name, p.trucks_a_day, p.recent_a_day, p.last_day FROM order_plan p JOIN delivery_order_progress o ON o.id = p.id WHERE p.recent_a_day < p.trucks_a_day * 0.7 AND o.tracking_status = 'on_track' AND o.days_left BETWEEN 3 AND 20 AND o.issue_date < CURRENT_DATE - 3")
      .then((r) => r.rows.map((x) => ({ kind: 'order', severity: 'medium', id: `${x.id}-pace`, title: `D.O. ${x.do_number} is falling behind`, detail: `Needs ${x.trucks_a_day} truck${x.trucks_a_day === 1 ? '' : 's'} a day, getting ${Number(x.recent_a_day)}${x.factory_name ? `, ${x.factory_name}` : ''}`, link: `#/orders/${x.id}` }))),
    query("SELECT id, name, license_expiry, license_expiry - CURRENT_DATE AS days FROM drivers WHERE is_active AND license_expiry <= CURRENT_DATE + 30 ORDER BY license_expiry")
      .then((r) => r.rows.map((x) => ({ kind: 'licence', severity: x.days <= 0 ? 'high' : 'medium', id: x.id, title: `${x.name}'s driving licence ${x.days < 0 ? 'expired' : 'expires'} ${inDays(x.days)}`, detail: x.license_expiry, link: `#/drivers/${x.id}` }))),
    query("SELECT COUNT(*)::INT AS n, COALESCE(SUM(amount), 0) AS total, COUNT(DISTINCT vehicle_id)::INT AS trucks FROM traffic_challans WHERE status = 'pending'")
      .then((r) => (r.rows[0].n ? [{ kind: 'challan', severity: 'medium', id: 'challans', title: `${r.rows[0].n} unpaid challan${r.rows[0].n === 1 ? '' : 's'}`, detail: `₹${Number(r.rows[0].total).toLocaleString('en-IN')} on ${r.rows[0].trucks} truck${r.rows[0].trucks === 1 ? '' : 's'}`, link: '#/challans' }] : [])),
    query(`SELECT * FROM (SELECT DISTINCT ON (j.vehicle_id, j.category) j.id, j.vehicle_id, j.next_due_date, j.category, v.vehicle_no, j.next_due_date - CURRENT_DATE AS days FROM maintenance_jobs j JOIN vehicles v ON v.id = j.vehicle_id WHERE v.is_active ORDER BY j.vehicle_id, j.category, j.opened_on DESC) x WHERE next_due_date <= CURRENT_DATE + 7 ORDER BY next_due_date`)
      .then((r) => r.rows.map((x) => ({ kind: 'service', severity: x.days < -7 ? 'high' : 'medium', id: x.id, vehicle_no: x.vehicle_no, title: `Next ${x.category} was due ${inDays(x.days)}`.replace(/was due (today|in)/, 'is due $1'), detail: x.next_due_date, link: '#/workshop' })))
  ];
  jobs.push(query(`SELECT t.id, t.lr_number, t.driver_name, t.eway_bill_no, t.eway_valid_until, t.eway_valid_until - CURRENT_DATE AS days, v.vehicle_no FROM trips t JOIN vehicles v ON v.id = t.vehicle_id
      WHERE t.status IN ('loading', 'in_transit') AND t.eway_valid_until <= CURRENT_DATE + 1 ORDER BY t.eway_valid_until`)
    .then((r) => r.rows.map((x) => ({ kind: 'eway', severity: x.days <= 0 ? 'high' : 'medium', id: `${x.id}-${x.eway_valid_until}${slot(x.days)}`, trip_id: x.id, vehicle_no: x.vehicle_no, title: `E-way bill ${x.days < 0 ? `ended ${inDays(x.days)}` : x.days === 0 ? 'ends tonight' : 'ends tomorrow night'}`, detail: [x.driver_name, x.lr_number, x.days < -1 || (x.days === -1 && hourNow() >= 8) ? 'too late to extend, ask the supplier for a new one' : 'extend it before the truck moves on'].filter(Boolean).join(', '), link: '#/eway' }))));
  if (money) {
    jobs.push(query("SELECT id, invoice_no, factory_name, balance, days_overdue FROM invoice_status WHERE payment_status = 'overdue' ORDER BY days_overdue DESC")
      .then((r) => r.rows.map((x) => ({ kind: 'invoice', severity: x.days_overdue > 30 ? 'high' : 'medium', id: x.id, title: `${x.factory_name} owes ₹${Number(x.balance).toLocaleString('en-IN')}`, detail: `${x.invoice_no}, ${x.days_overdue} days late`, link: `#/invoices/${x.id}` }))));
  }
  if (can(user, 'bank.view')) {
    jobs.push(query("SELECT id, loan_name, amount, due_date - CURRENT_DATE AS days FROM loan_installment_list WHERE is_active AND status IN ('due', 'overdue') AND due_date <= CURRENT_DATE + reminder_days ORDER BY due_date")
      .then((r) => r.rows.map((x) => ({ kind: 'emi', severity: x.days <= 0 ? 'high' : 'medium', id: x.id, title: `EMI ${x.days < 0 ? 'was due' : 'due'} ${inDays(x.days)}: ${x.loan_name}`, detail: `₹${Number(x.amount).toLocaleString('en-IN')}`, link: '#/bank/loans' }))));
  }
  if (money) jobs.push(loadCollections().then((rows) => rows.filter((x) => !x.kept && (x.broken || x.due_today || x.next_on === today())).map((x) => ({ kind: 'promise', severity: x.broken ? 'high' : 'medium', id: `${x.id}-${x.next_on}`, title: x.broken ? `${x.name} did not pay as promised` : x.due_today ? `${x.name} promised to pay today` : `Call ${x.name} today`, detail: [x.promised_amount && `₹${Number(x.promised_amount).toLocaleString('en-IN')} by ${x.promised_on}`, x.note].filter(Boolean).join(', '), link: `#/collections/${x.id}` }))));
  if (can(user, 'cash.write')) jobs.push(query("SELECT COUNT(*)::INT AS n, SUM(amount) AS total FROM expense_claims WHERE status = 'waiting'")
    .then((r) => (r.rows[0].n ? [{ kind: 'claim', severity: 'medium', id: 'claims', title: `${r.rows[0].n} driver expense${r.rows[0].n === 1 ? '' : 's'} to check`, detail: `₹${Number(r.rows[0].total).toLocaleString('en-IN')}`, link: '#/claims' }] : [])));
  jobs.push(query(`SELECT c.id, c.faults, c.notes, v.vehicle_no, d.name FROM truck_checks c JOIN vehicles v ON v.id = c.vehicle_id LEFT JOIN drivers d ON d.id = c.driver_id WHERE c.status = 'open' ORDER BY c.checked_at`)
    .then((r) => r.rows.map((x) => ({ kind: 'check', severity: x.faults.some((k) => ['brakes', 'tyres'].includes(k)) ? 'high' : 'medium', id: x.id, vehicle_no: x.vehicle_no, title: `Driver reports: ${x.faults.join(', ') || 'something is wrong'}`, detail: [x.name, x.notes].filter(Boolean).join(', '), link: '#/workshop/reports' }))));
  jobs.push(query('SELECT * FROM service_due WHERE done_km IS NOT NULL AND (km_left <= 1000 OR days_left <= 7) ORDER BY LEAST(km_left / 300.0, days_left)')
    .then((r) => r.rows.map((x) => { const late = x.km_left < 0 || x.days_left < 0; const byKm = x.km_left !== null && x.km_left <= 1000; return { kind: 'service', severity: late && (x.km_left < -2000 || x.days_left < -15) ? 'high' : 'medium', id: `${x.vehicle_id}-${x.item_id}`, vehicle_no: x.vehicle_no, title: `${x.name} ${late ? 'is overdue' : 'is due soon'}`, detail: byKm ? `${Math.abs(x.km_left).toLocaleString('en-IN')} km ${x.km_left < 0 ? 'over' : 'left'}` : `${Math.abs(x.days_left)} days ${x.days_left < 0 ? 'over' : 'left'}`, link: '#/workshop/service' }; })));
  if (can(user, 'fleet.write')) jobs.push(query("SELECT a.id, a.next_step, a.next_on, a.next_on - CURRENT_DATE AS days, v.vehicle_no FROM accidents a JOIN vehicles v ON v.id = a.vehicle_id WHERE a.status = 'open' AND a.next_on <= CURRENT_DATE + 2")
    .then((r) => r.rows.map((x) => ({ kind: 'accident', severity: x.days <= 0 ? 'high' : 'medium', id: x.id, vehicle_no: x.vehicle_no, title: `Accident: next step ${x.days < 0 ? `was due ${inDays(x.days)}` : `is due ${inDays(x.days)}`}`, detail: x.next_step || '', link: `#/accidents/${x.id}` }))));
  if (can(user, 'settings.write')) jobs.push(backupTrouble().then((t) => (t ? [{ kind: 'backup', severity: 'high', id: `backup-${today()}`, ...t, link: '#/settings/backups' }] : [])));
  const all = (await Promise.all(jobs)).flat();
  return all.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1));
}
