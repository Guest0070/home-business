-- Rebuilt whenever this file changes. Keep all derived numbers here so every
-- screen, export and report agrees.
CREATE VIEW trip_financials AS
SELECT
  t.id, t.trip_date, t.lr_number, t.status, t.loaded_at, t.delivered_at, t.closed_at, t.cancel_reason, t.pod_received,
  t.driver_id, t.driver_name, d.phone AS driver_phone, d.status AS driver_status,
  t.vehicle_id, v.vehicle_no, CASE WHEN t.hired_owner IS NULL THEN 'own' ELSE 'market' END AS ownership, COALESCE(t.hired_owner, v.owner_name) AS owner_name, v.ownership AS truck_ownership,
  t.delivery_order_id, dord.do_number,
  t.mine_id, m.name AS mine_name, t.factory_id, f.name AS factory_name,
  t.route_id, t.distance_km, t.weight_tons, t.rate_per_ton, t.received_tons,
  CASE WHEN t.received_tons IS NOT NULL AND t.weight_tons IS NOT NULL THEN GREATEST(t.weight_tons - t.received_tons, 0) END AS shortage_tons,
  -- only what is above the party's allowed percentage is a loss
  CASE WHEN t.received_tons IS NOT NULL AND t.weight_tons IS NOT NULL THEN GREATEST(ROUND(t.weight_tons * (1 - COALESCE(t.shortage_allow_pct, f.shortage_allow_pct, 0) / 100), 3) - t.received_tons, 0) END AS shortage_over_tons,
  COALESCE(t.shortage_allow_pct, f.shortage_allow_pct, 0) AS shortage_allow_pct, t.start_override,
  t.eway_bill_no, t.eway_valid_until, t.goods,
  t.return_party_id, COALESCE(rp.name, t.return_party_name) AS return_party_name,
  t.return_from_name, t.return_to_name, t.return_weight_tons, t.return_rate_per_ton, t.return_notes, t.notes,
  t.created_at, GREATEST(t.updated_at, e.updated_at) AS updated_at,
  x.outward_freight, x.return_freight, x.outward_freight + x.return_freight AS freight,
  COALESCE(e.diesel_litres, 0) AS diesel_litres, COALESCE(e.diesel_cost, 0) AS diesel_cost,
  COALESCE(e.driver_allowance, 0) AS driver_allowance, COALESCE(e.toll, 0) AS toll,
  COALESCE(e.other_expenses, 0) AS other_expenses, COALESCE(e.hire_charges, 0) AS hire_charges,
  COALESCE(e.diesel_by_driver, FALSE) AS diesel_by_driver, COALESCE(e.toll_by_driver, FALSE) AS toll_by_driver,
  COALESCE(e.total_expense, 0) AS total_expense,
  ROUND(x.outward_freight + x.return_freight - COALESCE(e.total_expense, 0), 2) AS profit,
  CASE WHEN COALESCE(e.diesel_litres, 0) > 0 THEN ROUND(t.distance_km / e.diesel_litres, 2) END AS mileage,
  COALESCE(e.diesel_litres > 0 AND (
    t.distance_km / NULLIF(e.diesel_litres, 0) < s.min_kmpl
    OR e.diesel_litres > r.expected_diesel_litres * 1.2), FALSE) AS abnormal_diesel,
  EXISTS (SELECT 1 FROM invoice_lines il WHERE il.trip_id = t.id AND il.leg = 'out' AND il.is_active) AS invoiced,
  EXISTS (SELECT 1 FROM invoice_lines il WHERE il.trip_id = t.id AND il.leg = 'return' AND il.is_active) AS return_invoiced
FROM trips t
CROSS JOIN company_settings s
JOIN vehicles v ON v.id = t.vehicle_id
CROSS JOIN LATERAL (SELECT
  CASE WHEN t.status = 'cancelled' THEN 0 ELSE COALESCE(t.freight, 0) END AS outward_freight,
  CASE WHEN t.status = 'cancelled' THEN 0 ELSE COALESCE(t.return_freight, 0) END AS return_freight) x
LEFT JOIN drivers d ON d.id = t.driver_id
LEFT JOIN delivery_orders dord ON dord.id = t.delivery_order_id
LEFT JOIN mines m ON m.id = t.mine_id
LEFT JOIN factories f ON f.id = t.factory_id
LEFT JOIN factories rp ON rp.id = t.return_party_id
LEFT JOIN routes r ON r.id = t.route_id
LEFT JOIN expenses e ON e.trip_id = t.id;

-- Each billable leg of a trip that has left the mine.
CREATE VIEW billable_legs AS
SELECT t.id AS trip_id, 'out'::text AS leg, t.factory_id, t.trip_date, t.lr_number, v.vehicle_no, t.status,
  m.name AS from_name, f.name AS to_name, t.weight_tons AS tons, t.rate_per_ton, t.freight AS amount
FROM trips t JOIN vehicles v ON v.id = t.vehicle_id LEFT JOIN mines m ON m.id = t.mine_id JOIN factories f ON f.id = t.factory_id
WHERE t.status IN ('in_transit', 'delivered', 'closed') AND t.freight > 0
UNION ALL
SELECT t.id, 'return', t.return_party_id, t.trip_date, t.lr_number, v.vehicle_no, t.status,
  t.return_from_name, t.return_to_name, t.return_weight_tons, t.return_rate_per_ton, t.return_freight
FROM trips t JOIN vehicles v ON v.id = t.vehicle_id
WHERE t.status IN ('in_transit', 'delivered', 'closed') AND t.return_freight > 0 AND t.return_party_id IS NOT NULL;

CREATE VIEW invoice_status AS
SELECT i.*, f.name AS factory_name, f.phone AS factory_phone,
  COALESCE(a.paid, 0) AS paid_amount, COALESCE(c.credited, 0) AS credited_amount,
  CASE WHEN i.status = 'cancelled' THEN 0 ELSE i.total_amount - COALESCE(c.credited, 0) - COALESCE(a.paid, 0) END AS balance,
  CASE WHEN i.status = 'cancelled' THEN 'cancelled'
    WHEN i.total_amount - COALESCE(c.credited, 0) - COALESCE(a.paid, 0) <= 0 THEN 'paid'
    WHEN i.due_date < CURRENT_DATE THEN 'overdue'
    WHEN COALESCE(a.paid, 0) > 0 THEN 'part_paid' ELSE 'unpaid' END AS payment_status,
  CASE WHEN i.status = 'issued' AND i.total_amount - COALESCE(c.credited, 0) > COALESCE(a.paid, 0) THEN GREATEST(CURRENT_DATE - i.due_date, 0) ELSE 0 END AS days_overdue,
  (SELECT COUNT(*)::INT FROM invoice_lines l WHERE l.invoice_id = i.id) AS line_count
FROM invoices i
JOIN factories f ON f.id = i.factory_id
LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM payment_invoice_allocations GROUP BY invoice_id) a ON a.invoice_id = i.id
LEFT JOIN (SELECT invoice_id, SUM(CASE WHEN kind = 'credit' THEN total_amount ELSE -total_amount END) AS credited FROM credit_notes GROUP BY invoice_id) c ON c.invoice_id = i.id;

CREATE VIEW party_ledger AS
SELECT f.id AS factory_id, f.name AS factory_name, f.phone, f.is_active,
  COALESCE(b.freight, 0) AS freight_billing, COALESCE(g.tax, 0) AS gst_billing,
  COALESCE(b.freight, 0) + COALESCE(g.tax, 0) AS total_billing,
  COALESCE(n.credited, 0) AS credit_notes, COALESCE(p.shortage, 0) AS shortage_deductions, COALESCE(p.tds, 0) AS tds_deductions,
  COALESCE(b.freight, 0) + COALESCE(g.tax, 0) - COALESCE(n.credited, 0) - COALESCE(p.shortage, 0) - COALESCE(p.tds, 0) AS net_billing,
  COALESCE(p.received, 0) AS payments_received,
  COALESCE(b.freight, 0) + COALESCE(g.tax, 0) - COALESCE(n.credited, 0) - COALESCE(p.shortage, 0) - COALESCE(p.tds, 0) - COALESCE(p.received, 0) AS pending_balance,
  COALESCE(b.uninvoiced, 0) AS uninvoiced_freight, COALESCE(o.overdue, 0) AS overdue_amount
FROM factories f
LEFT JOIN (
  SELECT bl.factory_id, SUM(bl.amount) AS freight, SUM(bl.amount) FILTER (WHERE il.id IS NULL) AS uninvoiced
  FROM billable_legs bl LEFT JOIN invoice_lines il ON il.trip_id = bl.trip_id AND il.leg = bl.leg AND il.is_active
  GROUP BY bl.factory_id) b ON b.factory_id = f.id
LEFT JOIN (SELECT factory_id, SUM(total_amount - taxable_amount) AS tax FROM invoices WHERE status = 'issued' GROUP BY factory_id) g ON g.factory_id = f.id
LEFT JOIN (SELECT factory_id, SUM(CASE WHEN kind = 'credit' THEN total_amount ELSE -total_amount END) AS credited FROM credit_notes GROUP BY factory_id) n ON n.factory_id = f.id
LEFT JOIN (SELECT factory_id, SUM(balance) AS overdue FROM invoice_status WHERE payment_status = 'overdue' GROUP BY factory_id) o ON o.factory_id = f.id
LEFT JOIN (
  SELECT factory_id, SUM(amount) FILTER (WHERE payment_type = 'receipt') AS received,
    SUM(amount) FILTER (WHERE payment_type = 'shortage_deduction') AS shortage,
    SUM(amount) FILTER (WHERE payment_type = 'tds') AS tds
  FROM payments GROUP BY factory_id) p ON p.factory_id = f.id;

CREATE VIEW delivery_order_progress AS
SELECT o.id, o.do_number, o.issue_date, o.mine_id, m.name AS mine_name, o.factory_id, f.name AS factory_name,
  o.total_tons, o.rate_per_ton, o.dispatch_target_date, o.valid_until, o.broker_name, o.priority, o.status, o.notes,
  o.created_at, o.updated_at,
  x.lifted AS delivered_tons, GREATEST(o.total_tons - x.lifted, 0) AS pending_tons, x.trip_count,
  ROUND(x.lifted / o.total_tons * 100, 2) AS completion_percent,
  CASE WHEN o.status = 'cancelled' THEN 'cancelled'
    WHEN o.status = 'completed' OR x.lifted >= o.total_tons THEN 'completed'
    WHEN o.valid_until < CURRENT_DATE THEN 'expired'
    WHEN o.dispatch_target_date < CURRENT_DATE THEN 'behind' ELSE 'on_track' END AS tracking_status,
  o.valid_until - CURRENT_DATE AS days_left
FROM delivery_orders o
LEFT JOIN mines m ON m.id = o.mine_id
LEFT JOIN factories f ON f.id = o.factory_id
CROSS JOIN LATERAL (SELECT COALESCE(ROUND(SUM(weight_tons), 3), 0) AS lifted, COUNT(*)::INT AS trip_count
  FROM trips WHERE delivery_order_id = o.id AND status <> 'cancelled') x;

CREATE VIEW driver_performance AS
SELECT driver_id, MAX(driver_name) AS driver_name, COUNT(*)::INT AS total_trips,
  ROUND(SUM(profit), 2) AS total_profit, ROUND(AVG(profit), 2) AS average_profit,
  ROUND(SUM(distance_km) FILTER (WHERE diesel_litres > 0) / NULLIF(SUM(diesel_litres) FILTER (WHERE distance_km IS NOT NULL), 0), 2) AS mileage,
  COUNT(*) FILTER (WHERE abnormal_diesel)::INT AS abnormal_diesel_trips
FROM trip_financials WHERE status IN ('in_transit', 'delivered', 'closed') AND driver_id IS NOT NULL
GROUP BY driver_id;

-- Accepted road expenses are also inside the trip's costs, so driver cash takes them out there and counts each one once, for the man who paid.
CREATE VIEW trip_claims AS
SELECT trip_id, SUM(amount) FILTER (WHERE kind = 'diesel') AS diesel, SUM(amount) FILTER (WHERE kind = 'toll') AS toll, SUM(amount) FILTER (WHERE kind NOT IN ('diesel', 'toll')) AS other
FROM expense_claims WHERE status = 'accepted' GROUP BY trip_id;

-- What each driver is holding: cash given, less cash returned, less what he spent on trips.
CREATE VIEW driver_cash AS
SELECT d.id AS driver_id, d.name AS driver_name, d.phone,
  COALESCE(a.given, 0) AS advances_given, COALESCE(a.returned, 0) AS cash_returned, COALESCE(s.spent, 0) + COALESCE(k.claimed, 0) AS trip_spend,
  COALESCE(c.fines, 0) AS challan_recovery,
  COALESCE(a.given, 0) - COALESCE(a.returned, 0) - COALESCE(s.spent, 0) - COALESCE(k.claimed, 0) + COALESCE(c.fines, 0) AS balance
FROM drivers d
LEFT JOIN (SELECT driver_id, SUM(amount) FILTER (WHERE kind = 'advance') AS given, SUM(amount) FILTER (WHERE kind = 'returned') AS returned
  FROM driver_advances GROUP BY driver_id) a ON a.driver_id = d.id
LEFT JOIN (SELECT t.driver_id, SUM(e.driver_allowance + e.other_expenses - COALESCE(c.other, 0)
    + CASE WHEN e.diesel_by_driver THEN e.diesel_cost - COALESCE(c.diesel, 0) ELSE 0 END + CASE WHEN e.toll_by_driver THEN e.toll - COALESCE(c.toll, 0) ELSE 0 END) AS spent
  FROM trips t JOIN expenses e ON e.trip_id = t.id LEFT JOIN trip_claims c ON c.trip_id = t.id
  WHERE t.status <> 'cancelled' AND t.hired_owner IS NULL AND EXISTS (SELECT 1 FROM driver_advances da WHERE da.trip_id = t.id AND da.driver_id = t.driver_id)
  GROUP BY t.driver_id) s ON s.driver_id = d.id
LEFT JOIN (SELECT driver_id, SUM(amount) AS claimed FROM expense_claims WHERE status = 'accepted' GROUP BY driver_id) k ON k.driver_id = d.id
LEFT JOIN (SELECT driver_id, SUM(paid_amount) AS fines FROM traffic_challans
  WHERE status = 'paid' AND recover_from_driver AND driver_id IS NOT NULL GROUP BY driver_id) c ON c.driver_id = d.id;

CREATE VIEW hire_ledger AS
WITH owed AS (
  SELECT LOWER(t.hired_owner) AS owner_key, MIN(t.hired_owner) AS owner_name, MAX(v.owner_phone) AS owner_phone,
    COUNT(*)::INT AS trips, SUM(e.hire_charges) AS hire
  FROM trips t JOIN vehicles v ON v.id = t.vehicle_id JOIN expenses e ON e.trip_id = t.id
  WHERE t.hired_owner IS NOT NULL AND t.status <> 'cancelled' AND e.hire_charges > 0 GROUP BY 1),
paid AS (
  SELECT LOWER(TRIM(owner_name)) AS owner_key, MIN(owner_name) AS owner_name,
    SUM(amount) FILTER (WHERE kind = 'payment') AS paid, SUM(amount) FILTER (WHERE kind = 'tds') AS tds,
    SUM(amount) FILTER (WHERE kind = 'deduction') AS deducted
  FROM hire_payments GROUP BY 1)
SELECT COALESCE(o.owner_key, p.owner_key) AS id, COALESCE(o.owner_name, p.owner_name) AS owner_name, o.owner_phone,
  COALESCE(o.trips, 0) AS trips, COALESCE(o.hire, 0) AS hire_total, COALESCE(p.paid, 0) AS paid,
  COALESCE(p.tds, 0) AS tds, COALESCE(p.deducted, 0) AS deducted,
  COALESCE(o.hire, 0) - COALESCE(p.paid, 0) - COALESCE(p.tds, 0) - COALESCE(p.deducted, 0) AS balance
FROM owed o FULL JOIN paid p ON p.owner_key = o.owner_key;

-- What the business owes each pump and shop: old balance, credit slips and workshop jobs, less what was paid.
CREATE VIEW supplier_ledger AS
SELECT s.id, s.name, s.kind, s.phone, s.gstin, s.notes, s.is_active, s.opening_balance,
  COALESCE(e.bills, 0) + COALESCE(j.jobs, 0) AS bills, COALESCE(e.paid, 0) AS paid, COALESCE(e.discounts, 0) AS discounts, COALESCE(e.litres, 0) AS litres,
  s.opening_balance + COALESCE(e.bills, 0) + COALESCE(j.jobs, 0) - COALESCE(e.paid, 0) - COALESCE(e.discounts, 0) AS balance,
  GREATEST(e.last_bill, j.last_job) AS last_bill, e.last_paid
FROM suppliers s
LEFT JOIN (SELECT supplier_id, SUM(amount) FILTER (WHERE kind = 'bill') AS bills, SUM(amount) FILTER (WHERE kind = 'payment') AS paid, SUM(amount) FILTER (WHERE kind = 'discount') AS discounts,
    SUM(litres) AS litres, MAX(entry_date) FILTER (WHERE kind = 'bill') AS last_bill, MAX(entry_date) FILTER (WHERE kind = 'payment') AS last_paid FROM supplier_entries GROUP BY supplier_id) e ON e.supplier_id = s.id
LEFT JOIN (SELECT supplier_id, SUM(total_cost) AS jobs, MAX(opened_on) AS last_job FROM maintenance_jobs WHERE supplier_id IS NOT NULL GROUP BY supplier_id) j ON j.supplier_id = s.id;

-- Costs that belong to a truck, or to the business, but to no trip. Every report adds these the same way.
CREATE VIEW other_costs AS
SELECT vehicle_id, opened_on AS cost_date, 'workshop'::text AS kind, total_cost AS amount FROM maintenance_jobs WHERE total_cost > 0
UNION ALL SELECT vehicle_id, paid_on, 'challans', paid_amount FROM traffic_challans WHERE status = 'paid' AND NOT recover_from_driver AND paid_amount > 0
UNION ALL SELECT vehicle_id, paid_at::date, 'tolls', amount FROM toll_charges WHERE cost_on = 'truck'
UNION ALL SELECT vehicle_id, entry_date, 'shops', amount FROM supplier_entries WHERE kind = 'bill' AND trip_id IS NULL
-- a cancelled trip counts nowhere, but the driver's accepted expenses on it were still paid
UNION ALL SELECT t.vehicle_id, (c.spent_at)::date, 'driver_expenses', c.amount FROM expense_claims c JOIN trips t ON t.id = c.trip_id WHERE c.status = 'accepted' AND t.status = 'cancelled';

CREATE VIEW bank_account_balances AS
SELECT a.id AS bank_account_id, a.account_name, a.bank_name, a.account_holder_name, a.account_number_last4, a.ifsc_code,
  a.zoho_account_name, a.tally_ledger_name, a.is_active, a.opening_balance,
  COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 'credit'), 0) AS total_credit,
  COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 'debit'), 0) AS total_debit,
  a.opening_balance + COALESCE(SUM(CASE WHEN t.direction = 'credit' THEN t.amount ELSE -t.amount END), 0) AS current_balance,
  COUNT(t.id) FILTER (WHERE t.matched_at IS NULL)::INT AS unmatched_entries
FROM bank_accounts a LEFT JOIN bank_transactions t ON t.bank_account_id = a.id
GROUP BY a.id;

CREATE VIEW loan_installment_list AS
SELECT i.id, i.loan_id, i.due_date, i.amount, i.principal_part, i.paid_on, i.notes, i.created_at,
  CASE WHEN i.status = 'due' AND i.due_date < CURRENT_DATE THEN 'overdue' ELSE i.status::text END AS status,
  l.loan_name, l.lender_name, l.narration, l.tally_ledger_name, l.is_active, l.reminder_days, a.account_name
FROM bank_loan_installments i JOIN bank_loans l ON l.id = i.loan_id LEFT JOIN bank_accounts a ON a.id = l.bank_account_id;

CREATE VIEW loan_schedule_status AS
SELECT l.id, l.loan_name, l.lender_name, l.bank_account_id, a.account_name, l.principal_amount, l.outstanding_amount,
  l.emi_amount, l.interest_rate, l.next_due_date, l.end_date, l.reminder_days, l.narration, l.zoho_loan_name, l.tally_ledger_name, l.is_active,
  COUNT(i.id) FILTER (WHERE i.status = 'overdue')::INT AS overdue_installments,
  COUNT(i.id) FILTER (WHERE i.status = 'due')::INT AS due_installments,
  COUNT(i.id) FILTER (WHERE i.status = 'paid')::INT AS paid_installments,
  MIN(i.due_date) FILTER (WHERE i.status IN ('due', 'overdue')) AS next_installment_due
FROM bank_loans l LEFT JOIN bank_accounts a ON a.id = l.bank_account_id LEFT JOIN loan_installment_list i ON i.loan_id = l.id
GROUP BY l.id, a.account_name;

CREATE VIEW compliance_reminders AS
SELECT c.id, c.vehicle_id, v.vehicle_no, v.ownership, v.owner_name, v.chassis_last5, c.document_type, c.reference_no,
  c.provider_name, c.issue_date, c.due_date, c.reminder_days, c.status, c.notes, c.updated_at,
  c.due_date - CURRENT_DATE AS days_left,
  CASE WHEN c.status = 'completed' THEN 'completed' WHEN c.due_date < CURRENT_DATE THEN 'overdue'
    WHEN c.due_date <= CURRENT_DATE + c.reminder_days THEN 'due_soon' ELSE 'ok' END AS reminder_state
FROM vehicle_compliance_items c JOIN vehicles v ON v.id = c.vehicle_id;

-- A truck may not start a trip when its PUC or national permit has under two days left.
CREATE VIEW vehicle_overview AS
SELECT v.*, dd.next_due AS next_dispatch_doc_due,
  CASE WHEN dd.next_due <= CURRENT_DATE + 2 THEN 'blocked' WHEN dd.next_due <= CURRENT_DATE + 7 THEN 'warning' ELSE 'clear' END AS dispatch_compliance_status,
  CASE WHEN dd.next_due < CURRENT_DATE THEN 'PUC or national permit has expired'
    WHEN dd.next_due <= CURRENT_DATE + 2 THEN 'PUC or national permit expires within 2 days'
    WHEN dd.next_due <= CURRENT_DATE + 7 THEN 'PUC or national permit expires within 7 days' END AS dispatch_compliance_reason,
  cur.id AS current_trip_id, cur.lr_number AS current_lr, cur.status AS current_trip_status, cur.driver_name AS current_driver,
  cur.trip_date AS current_trip_date, cur.mine_name AS current_from, cur.factory_name AS current_to,
  las.last_trip_date, CURRENT_DATE - las.last_trip_date AS idle_days,
  (SELECT t.driver_id FROM trips t WHERE t.vehicle_id = v.id AND t.status <> 'cancelled' ORDER BY t.trip_date DESC, t.created_at DESC LIMIT 1) AS last_driver_id,
  COALESCE(ch.n, 0)::INT AS pending_challans, COALESCE(ch.amt, 0) AS pending_challan_amount
FROM vehicles v
LEFT JOIN (SELECT vehicle_id, MIN(due_date) AS next_due FROM (
    SELECT DISTINCT ON (vehicle_id, document_type) vehicle_id, due_date FROM vehicle_compliance_items
    WHERE document_type IN ('pollution_certificate', 'all_india_permit') AND status <> 'completed'
    ORDER BY vehicle_id, document_type, due_date DESC) latest GROUP BY vehicle_id) dd ON dd.vehicle_id = v.id
LEFT JOIN LATERAL (SELECT tf.id, tf.lr_number, tf.status, tf.driver_name, tf.trip_date, m.name AS mine_name, f.name AS factory_name
  FROM trips tf LEFT JOIN mines m ON m.id = tf.mine_id LEFT JOIN factories f ON f.id = tf.factory_id
  WHERE tf.vehicle_id = v.id AND tf.status IN ('loading', 'in_transit') ORDER BY tf.trip_date DESC, tf.created_at DESC LIMIT 1) cur ON TRUE
LEFT JOIN (SELECT vehicle_id, MAX(COALESCE((delivered_at)::date, trip_date)) AS last_trip_date FROM trips WHERE status NOT IN ('cancelled', 'planned') GROUP BY vehicle_id) las ON las.vehicle_id = v.id
LEFT JOIN (SELECT vehicle_id, COUNT(*) AS n, SUM(amount) AS amt FROM traffic_challans WHERE status = 'pending' GROUP BY vehicle_id) ch ON ch.vehicle_id = v.id;

-- Where each truck's meter stands today: the newest reading, plus the trips driven since.
CREATE VIEW vehicle_km AS
SELECT v.id AS vehicle_id, r.read_on, r.km AS read_km,
  COALESCE(r.km, 0) + COALESCE((SELECT ROUND(SUM(t.distance_km))::INT FROM trips t WHERE t.vehicle_id = v.id AND t.status IN ('in_transit', 'delivered', 'closed') AND t.trip_date > COALESCE(r.read_on, '1900-01-01')), 0) AS km_now
FROM vehicles v LEFT JOIN LATERAL (SELECT read_on, km FROM odometer_readings WHERE vehicle_id = v.id ORDER BY read_on DESC LIMIT 1) r ON TRUE;

CREATE VIEW service_due AS
SELECT v.id AS vehicle_id, v.vehicle_no, i.id AS item_id, i.name, i.every_km, i.every_days, d.done_on, d.km AS done_km, k.km_now, k.read_on,
  d.km + i.every_km - k.km_now AS km_left, d.done_on + i.every_days - CURRENT_DATE AS days_left
FROM vehicles v CROSS JOIN service_items i JOIN vehicle_km k ON k.vehicle_id = v.id
LEFT JOIN LATERAL (SELECT done_on, km FROM service_done WHERE vehicle_id = v.id AND item_id = i.id ORDER BY done_on DESC, created_at DESC LIMIT 1) d ON TRUE
WHERE v.is_active AND v.ownership = 'own' AND i.is_active;

CREATE VIEW driver_loan_balances AS
SELECT d.id AS driver_id, COALESCE(l.given, 0) AS given, COALESCE(c.cut, 0) AS repaid, COALESCE(l.given, 0) - COALESCE(c.cut, 0) AS balance, COALESCE(l.monthly, 0) AS monthly_cut
FROM drivers d LEFT JOIN (SELECT driver_id, SUM(loan_cut) AS cut FROM salary_sheets GROUP BY driver_id) c ON c.driver_id = d.id
-- the oldest loan is paid back first, and a loan that is paid back no longer asks for its cut
LEFT JOIN LATERAL (SELECT SUM(x.amount) AS given, SUM(x.monthly_cut) FILTER (WHERE x.so_far > COALESCE(c.cut, 0)) AS monthly
  FROM (SELECT amount, monthly_cut, SUM(amount) OVER (ORDER BY given_on, created_at, id) AS so_far FROM driver_loans WHERE driver_id = d.id) x) l ON TRUE;

-- How many trucks an open order needs each day from now to its last date, against what it got in the last three days.
CREATE VIEW order_plan AS
SELECT o.id, a.avg_load, d.work_days, r.recent_a_day,
  CASE WHEN o.pending_tons <= 0 THEN 0 WHEN d.work_days > 0 THEN CEIL(o.pending_tons / a.avg_load / d.work_days)::INT END AS trucks_a_day,
  CEIL(o.pending_tons / a.avg_load)::INT AS loads_left, LEAST(o.valid_until, CASE WHEN o.dispatch_target_date >= CURRENT_DATE THEN o.dispatch_target_date END) AS last_day
FROM delivery_order_progress o
LEFT JOIN mines m ON m.id = o.mine_id
CROSS JOIN LATERAL (SELECT COALESCE(
    (SELECT AVG(weight_tons) FROM (SELECT weight_tons FROM trips t WHERE t.mine_id = o.mine_id AND t.factory_id = o.factory_id AND t.weight_tons > 0 AND t.status <> 'cancelled' ORDER BY trip_date DESC LIMIT 20) x),
    (SELECT AVG(capacity_tons) FROM vehicles WHERE is_active AND ownership = 'own'), 25) AS avg_load) a
CROSS JOIN LATERAL (SELECT COUNT(*)::INT AS work_days FROM generate_series(CURRENT_DATE, LEAST(o.valid_until, CASE WHEN o.dispatch_target_date >= CURRENT_DATE THEN o.dispatch_target_date END), '1 day') g
  WHERE m.closed_weekday IS NULL OR EXTRACT(DOW FROM g) <> m.closed_weekday) d
CROSS JOIN LATERAL (SELECT ROUND(COUNT(*) / 3.0, 1) AS recent_a_day FROM trips t WHERE t.delivery_order_id = o.id AND t.status NOT IN ('cancelled', 'planned') AND t.trip_date BETWEEN CURRENT_DATE - 3 AND CURRENT_DATE - 1) r
WHERE o.status = 'open';
