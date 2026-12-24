-- ---------------------------------------------------------------- users
UPDATE users SET role = 'manager' WHERE role = 'company';
UPDATE users SET role = 'dispatcher' WHERE role = 'user';
ALTER TABLE users ALTER COLUMN role SET DEFAULT 'viewer';
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ADD COLUMN phone VARCHAR(20) UNIQUE;
ALTER TABLE users ADD COLUMN driver_id UUID UNIQUE REFERENCES drivers(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN token_version INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN last_login_at TIMESTAMPTZ;
ALTER TABLE users ADD CONSTRAINT users_login_present CHECK (email IS NOT NULL OR phone IS NOT NULL);
-- Accounts that still have the password that shipped with the app must replace it.
UPDATE users SET must_change_password = TRUE
WHERE email = 'admin@coal-tms.local' AND password_hash = crypt('Admin@12345', password_hash);

-- ---------------------------------------------------------------- company
CREATE TABLE company_settings (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  company_name VARCHAR(160) NOT NULL DEFAULT 'My Transport Company',
  address TEXT,
  phone VARCHAR(40),
  email VARCHAR(180),
  gstin VARCHAR(15),
  pan VARCHAR(10),
  state_code VARCHAR(2),
  invoice_prefix VARCHAR(5) NOT NULL DEFAULT 'INV',
  invoice_footer TEXT,
  gst_mode VARCHAR(10) NOT NULL DEFAULT 'rcm' CHECK (gst_mode IN ('rcm', 'forward', 'none')),
  gst_rate NUMERIC(5,2) NOT NULL DEFAULT 5 CHECK (gst_rate >= 0 AND gst_rate <= 40),
  sac_code VARCHAR(8) NOT NULL DEFAULT '996511',
  credit_days INT NOT NULL DEFAULT 30 CHECK (credit_days >= 0),
  min_kmpl NUMERIC(5,2) NOT NULL DEFAULT 2.5 CHECK (min_kmpl > 0),
  idle_days INT NOT NULL DEFAULT 3 CHECK (idle_days > 0),
  slow_trip_days INT NOT NULL DEFAULT 3 CHECK (slow_trip_days > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO company_settings (id) VALUES (1);

ALTER TABLE factories ADD COLUMN gstin VARCHAR(15);
ALTER TABLE factories ADD COLUMN state_code VARCHAR(2);
ALTER TABLE factories ADD COLUMN credit_days INT CHECK (credit_days IS NULL OR credit_days >= 0);
ALTER TABLE factories ADD COLUMN email VARCHAR(180);

ALTER TABLE vehicles ADD COLUMN owner_phone VARCHAR(40);
ALTER TABLE vehicles ADD COLUMN capacity_tons NUMERIC(8,2) CHECK (capacity_tons IS NULL OR capacity_tons > 0);
ALTER TABLE vehicles ADD COLUMN notes TEXT;
ALTER TABLE drivers ADD COLUMN license_expiry DATE;

-- ---------------------------------------------------------------- trips
CREATE TYPE trip_status AS ENUM ('planned', 'loading', 'in_transit', 'delivered', 'closed', 'cancelled');
ALTER TABLE trips ADD COLUMN status trip_status NOT NULL DEFAULT 'delivered';
ALTER TABLE trips ADD COLUMN loaded_at TIMESTAMPTZ;
ALTER TABLE trips ADD COLUMN delivered_at TIMESTAMPTZ;
ALTER TABLE trips ADD COLUMN closed_at TIMESTAMPTZ;
ALTER TABLE trips ADD COLUMN cancel_reason TEXT;
ALTER TABLE trips ADD COLUMN received_tons NUMERIC(10,3) CHECK (received_tons IS NULL OR received_tons >= 0);
ALTER TABLE trips ADD COLUMN pod_received BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE trips ADD COLUMN return_party_id UUID REFERENCES factories(id) ON DELETE RESTRICT;

-- Return loads used to be a typed name, so their freight never reached the party ledger.
INSERT INTO factories (name)
SELECT DISTINCT ON (LOWER(TRIM(return_party_name))) TRIM(return_party_name)
FROM trips
WHERE TRIM(COALESCE(return_party_name, '')) <> ''
  AND NOT EXISTS (SELECT 1 FROM factories f WHERE LOWER(f.name) = LOWER(TRIM(trips.return_party_name)))
ON CONFLICT (name) DO NOTHING;
UPDATE trips t SET return_party_id = f.id
FROM factories f
WHERE TRIM(COALESCE(t.return_party_name, '')) <> '' AND LOWER(f.name) = LOWER(TRIM(t.return_party_name));

-- A trip dated in the future has not started.
UPDATE trips SET status = 'planned' WHERE trip_date > CURRENT_DATE;
-- Only a truck's newest trip, if it began in the last three days, can still be on the road.
UPDATE trips t SET status = 'in_transit'
WHERE t.trip_date BETWEEN CURRENT_DATE - 3 AND CURRENT_DATE
  AND NOT EXISTS (
    SELECT 1 FROM trips n WHERE n.vehicle_id = t.vehicle_id AND n.trip_date <= CURRENT_DATE
      AND (n.trip_date, n.created_at, n.id) > (t.trip_date, t.created_at, t.id));
UPDATE trips SET delivered_at = trip_date::timestamptz WHERE status = 'delivered';
UPDATE vehicles v SET status = 'available'
WHERE status = 'on_trip' AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.vehicle_id = v.id AND t.status = 'in_transit');
UPDATE drivers d SET status = 'available'
WHERE status = 'on_duty' AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.driver_id = d.id AND t.status = 'in_transit');
UPDATE vehicles v SET status = 'on_trip'
WHERE status IN ('available', 'standby') AND EXISTS (SELECT 1 FROM trips t WHERE t.vehicle_id = v.id AND t.status = 'in_transit');
UPDATE drivers d SET status = 'on_duty'
WHERE status = 'available' AND EXISTS (SELECT 1 FROM trips t WHERE t.driver_id = d.id AND t.status = 'in_transit');
ALTER TABLE trips ALTER COLUMN status SET DEFAULT 'planned';
CREATE INDEX idx_trips_status ON trips(status);
CREATE INDEX idx_trips_return_party ON trips(return_party_id);

-- ---------------------------------------------------------------- trip costs
ALTER TABLE expenses DROP COLUMN total_expense;
ALTER TABLE expenses ADD COLUMN hire_charges NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (hire_charges >= 0);
ALTER TABLE expenses ADD COLUMN diesel_by_driver BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE expenses ADD COLUMN toll_by_driver BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE expenses ADD COLUMN total_expense NUMERIC(14,2)
  GENERATED ALWAYS AS (diesel_cost + driver_allowance + toll + other_expenses + hire_charges) STORED;

-- ---------------------------------------------------------------- bank links
ALTER TABLE bank_transactions ADD COLUMN link_kind VARCHAR(30);
ALTER TABLE bank_transactions ADD COLUMN link_id UUID;
ALTER TABLE bank_transactions ADD COLUMN matched_at TIMESTAMPTZ;
-- One entry per payment. If the old app wrote two, the later one stays in the bank book for you to check, but is not tied to the payment.
UPDATE bank_transactions b SET link_kind = 'payment', link_id = payment_id
WHERE payment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM bank_transactions o WHERE o.payment_id = b.payment_id AND (o.created_at, o.id) < (b.created_at, b.id));
UPDATE bank_transactions SET matched_at = created_at WHERE source_type = 'statement';
CREATE UNIQUE INDEX idx_bank_transactions_link ON bank_transactions(link_kind, link_id) WHERE link_id IS NOT NULL;
-- A second identical payment used to be dropped from the bank book. Put those entries back.
INSERT INTO bank_transactions (bank_account_id, entry_date, direction, amount, narration, reference_no, source_type, payment_id, link_kind, link_id, created_by)
SELECT p.bank_account_id, p.payment_date, 'credit', p.amount, COALESCE(p.narration, p.notes, 'Payment received'), p.reference_no, 'payment', p.id, 'payment', p.id, p.created_by
FROM payments p
WHERE p.bank_account_id IS NOT NULL AND p.payment_type = 'receipt'
  AND NOT EXISTS (SELECT 1 FROM bank_transactions b WHERE b.payment_id = p.id);
ALTER TABLE driver_salary_payments ADD COLUMN bank_account_id UUID REFERENCES bank_accounts(id) ON DELETE SET NULL;
ALTER TABLE bank_loan_installments ADD COLUMN principal_part NUMERIC(14,2);
UPDATE bank_loan_installments SET principal_part = amount WHERE status = 'paid';

-- ---------------------------------------------------------------- driver cash account
CREATE TABLE driver_advances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id UUID NOT NULL REFERENCES drivers(id) ON DELETE RESTRICT,
  trip_id UUID REFERENCES trips(id) ON DELETE SET NULL,
  entry_date DATE NOT NULL,
  kind VARCHAR(10) NOT NULL DEFAULT 'advance' CHECK (kind IN ('advance', 'returned')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  bank_account_id UUID REFERENCES bank_accounts(id) ON DELETE SET NULL,
  reference_no VARCHAR(120),
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_driver_advances_driver ON driver_advances(driver_id, entry_date DESC);
CREATE INDEX idx_driver_advances_trip ON driver_advances(trip_id);

-- ---------------------------------------------------------------- hired trucks
CREATE TABLE hire_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_name VARCHAR(140) NOT NULL,
  trip_id UUID REFERENCES trips(id) ON DELETE SET NULL,
  payment_date DATE NOT NULL,
  kind VARCHAR(10) NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment', 'tds', 'deduction')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  mode VARCHAR(40) NOT NULL DEFAULT 'bank',
  bank_account_id UUID REFERENCES bank_accounts(id) ON DELETE SET NULL,
  reference_no VARCHAR(120),
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_hire_payments_owner ON hire_payments(LOWER(owner_name), payment_date DESC);

-- ---------------------------------------------------------------- challans
CREATE TABLE traffic_challans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  challan_no VARCHAR(60) NOT NULL UNIQUE,
  vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT,
  driver_id UUID REFERENCES drivers(id) ON DELETE SET NULL,
  trip_id UUID REFERENCES trips(id) ON DELETE SET NULL,
  offence_date DATE NOT NULL,
  offence VARCHAR(240),
  location VARCHAR(160),
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'contested', 'waived')),
  paid_on DATE,
  paid_amount NUMERIC(12,2) CHECK (paid_amount IS NULL OR paid_amount >= 0),
  payment_ref VARCHAR(120),
  recover_from_driver BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (status <> 'paid' OR (paid_on IS NOT NULL AND paid_amount IS NOT NULL))
);
CREATE INDEX idx_challans_vehicle ON traffic_challans(vehicle_id, offence_date DESC);
CREATE INDEX idx_challans_status ON traffic_challans(status);

-- ---------------------------------------------------------------- workshop
CREATE TABLE maintenance_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT,
  opened_on DATE NOT NULL,
  closed_on DATE,
  category VARCHAR(40) NOT NULL DEFAULT 'repair',
  description TEXT NOT NULL,
  vendor VARCHAR(160),
  odometer_km INT CHECK (odometer_km IS NULL OR odometer_km >= 0),
  parts_cost NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (parts_cost >= 0),
  labour_cost NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (labour_cost >= 0),
  total_cost NUMERIC(12,2) GENERATED ALWAYS AS (parts_cost + labour_cost) STORED,
  off_road BOOLEAN NOT NULL DEFAULT TRUE,
  next_due_date DATE,
  bill_no VARCHAR(80),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (closed_on IS NULL OR closed_on >= opened_on)
);
CREATE INDEX idx_maintenance_vehicle ON maintenance_jobs(vehicle_id, opened_on DESC);

-- ---------------------------------------------------------------- invoices
CREATE TABLE invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_no VARCHAR(16) NOT NULL UNIQUE,
  fy VARCHAR(5) NOT NULL,
  seq INT NOT NULL,
  factory_id UUID NOT NULL REFERENCES factories(id) ON DELETE RESTRICT,
  invoice_date DATE NOT NULL,
  due_date DATE NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'cancelled')),
  gst_mode VARCHAR(10) NOT NULL,
  gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  taxable_amount NUMERIC(14,2) NOT NULL,
  cgst NUMERIC(14,2) NOT NULL DEFAULT 0,
  sgst NUMERIC(14,2) NOT NULL DEFAULT 0,
  igst NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(14,2) NOT NULL,
  seller JSONB NOT NULL,
  buyer JSONB NOT NULL,
  notes TEXT,
  cancel_reason TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (fy, seq)
);
CREATE INDEX idx_invoices_factory ON invoices(factory_id, invoice_date DESC);
CREATE TABLE invoice_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE RESTRICT,
  leg VARCHAR(8) NOT NULL CHECK (leg IN ('out', 'return')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  line_no INT NOT NULL,
  trip_date DATE NOT NULL,
  lr_number VARCHAR(80),
  vehicle_no VARCHAR(40) NOT NULL,
  from_name VARCHAR(160),
  to_name VARCHAR(160),
  tons NUMERIC(10,3) NOT NULL,
  rate_per_ton NUMERIC(12,2) NOT NULL,
  amount NUMERIC(14,2) NOT NULL
);
-- One leg of a trip can sit on one live invoice only.
CREATE UNIQUE INDEX idx_invoice_lines_leg ON invoice_lines(trip_id, leg) WHERE is_active;
CREATE INDEX idx_invoice_lines_invoice ON invoice_lines(invoice_id);
CREATE TABLE payment_invoice_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  UNIQUE (payment_id, invoice_id)
);
CREATE INDEX idx_payment_invoice_alloc_invoice ON payment_invoice_allocations(invoice_id);
-- Receipt, tax deducted and shortage from one remittance share a group.
ALTER TABLE payments ADD COLUMN group_id UUID;

-- ---------------------------------------------------------------- photos and papers
CREATE TABLE attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type VARCHAR(20) NOT NULL CHECK (entity_type IN ('trip', 'vehicle', 'driver', 'challan', 'maintenance', 'compliance')),
  entity_id UUID NOT NULL,
  label VARCHAR(80),
  file_name VARCHAR(200) NOT NULL,
  mime_type VARCHAR(60) NOT NULL,
  size_bytes INT NOT NULL,
  data BYTEA NOT NULL,
  uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_attachments_entity ON attachments(entity_type, entity_id, created_at);

-- ---------------------------------------------------------------- who changed what
CREATE TABLE audit_log (
  id BIGSERIAL PRIMARY KEY,
  table_name VARCHAR(60) NOT NULL,
  row_id TEXT NOT NULL,
  action VARCHAR(6) NOT NULL,
  changes JSONB NOT NULL,
  user_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_audit_row ON audit_log(table_name, row_id, id DESC);
CREATE INDEX idx_audit_time ON audit_log(created_at DESC);

CREATE FUNCTION write_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  o JSONB := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  n JSONB := CASE WHEN TG_OP = 'DELETE' THEN '{}'::jsonb ELSE to_jsonb(NEW) END;
  diff JSONB;
  rid TEXT;
BEGIN
  SELECT COALESCE(jsonb_object_agg(k, jsonb_build_array(o -> k, n -> k)), '{}'::jsonb) INTO diff
  FROM (SELECT jsonb_object_keys(o || n) AS k) keys
  WHERE (o -> k) IS DISTINCT FROM (n -> k)
    AND COALESCE(o -> k, 'null'::jsonb) IS DISTINCT FROM COALESCE(n -> k, 'null'::jsonb)
    AND k NOT IN ('id', 'updated_at', 'created_at', 'created_by', 'password_hash', 'token_version', 'last_login_at', 'statement_hash');
  IF diff <> '{}'::jsonb THEN
    rid := CASE WHEN TG_TABLE_NAME = 'expenses' THEN COALESCE(n ->> 'trip_id', o ->> 'trip_id')
                ELSE COALESCE(n ->> 'id', o ->> 'id') END;
    INSERT INTO audit_log (table_name, row_id, action, changes, user_id)
    VALUES (TG_TABLE_NAME, rid, LOWER(TG_OP), diff, NULLIF(current_setting('app.user_id', TRUE), '')::uuid);
  END IF;
  RETURN NULL;
END $$;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['users', 'company_settings', 'vehicles', 'drivers', 'mines', 'factories', 'routes',
    'delivery_orders', 'trips', 'expenses', 'payments', 'invoices', 'bank_accounts', 'bank_transactions',
    'bank_loans', 'bank_loan_installments', 'driver_salary_payments', 'driver_advances', 'hire_payments',
    'traffic_challans', 'maintenance_jobs', 'vehicle_compliance_items'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION write_audit()', t || '_audit', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- rules no screen can bypass
CREATE FUNCTION guard_trip() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('closed', 'cancelled') AND NEW.status = OLD.status
     AND (to_jsonb(NEW) - 'updated_at' - 'pod_received') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'pod_received') THEN
    RAISE EXCEPTION 'Trip % is %. Reopen it before changing it.', COALESCE(OLD.lr_number, ''), OLD.status USING ERRCODE = 'TMS01';
  END IF;
  IF (NEW.weight_tons, NEW.rate_per_ton, NEW.factory_id) IS DISTINCT FROM (OLD.weight_tons, OLD.rate_per_ton, OLD.factory_id)
     AND EXISTS (SELECT 1 FROM invoice_lines WHERE trip_id = OLD.id AND leg = 'out' AND is_active) THEN
    RAISE EXCEPTION 'Trip % is on an invoice. Cancel that invoice before changing weight, rate or party.', COALESCE(OLD.lr_number, '') USING ERRCODE = 'TMS01';
  END IF;
  IF (NEW.return_weight_tons, NEW.return_rate_per_ton, NEW.return_party_id) IS DISTINCT FROM (OLD.return_weight_tons, OLD.return_rate_per_ton, OLD.return_party_id)
     AND EXISTS (SELECT 1 FROM invoice_lines WHERE trip_id = OLD.id AND leg = 'return' AND is_active) THEN
    RAISE EXCEPTION 'The return load of trip % is on an invoice. Cancel that invoice first.', COALESCE(OLD.lr_number, '') USING ERRCODE = 'TMS01';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trips_guard BEFORE UPDATE ON trips FOR EACH ROW EXECUTE FUNCTION guard_trip();

CREATE FUNCTION guard_expense() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at')
     AND EXISTS (SELECT 1 FROM trips WHERE id = OLD.trip_id AND status IN ('closed', 'cancelled')) THEN
    RAISE EXCEPTION 'This trip is closed. Reopen it before changing its costs.' USING ERRCODE = 'TMS01';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER expenses_guard BEFORE UPDATE ON expenses FOR EACH ROW EXECUTE FUNCTION guard_expense();
