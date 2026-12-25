-- Version 2.3: planning, papers to share, follow-up, payroll, tyres, service, safety, credit notes and stronger sign-in.
ALTER TABLE factories ADD COLUMN shortage_allow_pct NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (shortage_allow_pct BETWEEN 0 AND 20);
ALTER TABLE vehicles ADD COLUMN wheels SMALLINT CHECK (wheels IN (6, 10, 12, 14, 16, 18, 22));
ALTER TABLE mines ADD COLUMN closed_weekday SMALLINT CHECK (closed_weekday BETWEEN 0 AND 6);
ALTER TABLE invoices ADD COLUMN dispute_note TEXT;
ALTER TABLE company_settings ADD COLUMN insurance_phone VARCHAR(40), ADD COLUMN require_two_step BOOLEAN NOT NULL DEFAULT FALSE;
-- A trip keeps the allowance it was unloaded under, so changing a party's limit later does not rewrite old losses. Without one yet, the party's present limit counts.
ALTER TABLE trips ADD COLUMN shortage_allow_pct NUMERIC(5,2);
CREATE FUNCTION keep_shortage_allowance() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'INSERT' OR NEW.received_tons IS NULL OR NEW.factory_id IS DISTINCT FROM OLD.factory_id OR (OLD.received_tons IS NULL AND NEW.received_tons IS NOT NULL) THEN
    NEW.shortage_allow_pct := CASE WHEN NEW.received_tons IS NOT NULL THEN (SELECT NULLIF(shortage_allow_pct, 0) FROM factories WHERE id = NEW.factory_id) END;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trips_shortage_allowance BEFORE INSERT OR UPDATE OF received_tons, factory_id ON trips FOR EACH ROW EXECUTE FUNCTION keep_shortage_allowance();
-- trips from before a party had any limit take its first one, and keep that
CREATE FUNCTION first_shortage_allowance() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN
  UPDATE trips SET shortage_allow_pct = OLD.shortage_allow_pct WHERE factory_id = OLD.id AND shortage_allow_pct IS NULL AND received_tons IS NOT NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER factories_shortage_allowance AFTER UPDATE OF shortage_allow_pct ON factories FOR EACH ROW WHEN (OLD.shortage_allow_pct > 0 AND NEW.shortage_allow_pct IS DISTINCT FROM OLD.shortage_allow_pct) EXECUTE FUNCTION first_shortage_allowance();
ALTER TABLE trips ADD COLUMN start_override TEXT, ADD COLUMN start_override_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE attachments DROP CONSTRAINT attachments_entity_type_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_entity_type_check CHECK (entity_type IN ('trip', 'vehicle', 'driver', 'challan', 'maintenance', 'compliance', 'order', 'accident', 'check', 'claim'));

-- freight that is agreed for a mine and party from a date on, and the diesel price it was agreed at
CREATE TABLE freight_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mine_id UUID NOT NULL REFERENCES mines(id) ON DELETE CASCADE, factory_id UUID NOT NULL REFERENCES factories(id) ON DELETE CASCADE,
  from_date DATE NOT NULL, rate NUMERIC(12,2) NOT NULL CHECK (rate > 0),
  base_diesel NUMERIC(8,2) CHECK (base_diesel > 0), diesel_share NUMERIC(5,2) CHECK (diesel_share BETWEEN 0 AND 100), notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (mine_id, factory_id, from_date), CHECK ((base_diesel IS NULL) = (diesel_share IS NULL))
);
CREATE TABLE diesel_prices (price_on DATE PRIMARY KEY, price NUMERIC(8,2) NOT NULL CHECK (price > 0), created_by UUID REFERENCES users(id) ON DELETE SET NULL);

-- when a paper went out, and by whom
CREATE TABLE paper_sends (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), kind VARCHAR(20) NOT NULL CHECK (kind IN ('lr', 'invoice', 'bundle', 'statement', 'reminder', 'credit_note')),
  entity_id TEXT NOT NULL, sent_to VARCHAR(160), sent_by UUID REFERENCES users(id) ON DELETE SET NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_paper_sends ON paper_sends(entity_id, sent_at);

CREATE TABLE party_followups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), factory_id UUID NOT NULL REFERENCES factories(id) ON DELETE CASCADE,
  note TEXT NOT NULL, promised_amount NUMERIC(14,2) CHECK (promised_amount > 0), promised_on DATE, next_on DATE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_followups_party ON party_followups(factory_id, created_at DESC);

-- a credit note takes something off an invoice, a debit note adds to it; the invoice itself never changes
CREATE TABLE credit_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), kind VARCHAR(6) NOT NULL CHECK (kind IN ('credit', 'debit')), note_no VARCHAR(40) NOT NULL UNIQUE, fy VARCHAR(5) NOT NULL, seq INT NOT NULL,
  invoice_id UUID NOT NULL REFERENCES invoices(id), factory_id UUID NOT NULL REFERENCES factories(id), note_date DATE NOT NULL, reason TEXT NOT NULL,
  taxable_amount NUMERIC(14,2) NOT NULL CHECK (taxable_amount > 0), cgst NUMERIC(14,2) NOT NULL DEFAULT 0, sgst NUMERIC(14,2) NOT NULL DEFAULT 0, igst NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(14,2) NOT NULL, created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (kind, fy, seq)
);
CREATE INDEX idx_credit_notes_invoice ON credit_notes(invoice_id);

-- what a driver spent on the road and typed on his phone; it counts only once the office accepts it
CREATE TABLE expense_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), driver_id UUID NOT NULL REFERENCES drivers(id), trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  kind VARCHAR(12) NOT NULL CHECK (kind IN ('toll', 'diesel', 'repair', 'food', 'loading', 'police', 'other')), amount NUMERIC(12,2) NOT NULL CHECK (amount > 0), asked NUMERIC(12,2), litres NUMERIC(8,2) CHECK (litres > 0),
  notes TEXT, spent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), status VARCHAR(10) NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'accepted', 'refused')), reason TEXT,
  decided_by UUID REFERENCES users(id) ON DELETE SET NULL, decided_at TIMESTAMPTZ, client_ref VARCHAR(60) UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_claims_status ON expense_claims(status, created_at);

CREATE TABLE driver_loans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), driver_id UUID NOT NULL REFERENCES drivers(id), given_on DATE NOT NULL, amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  monthly_cut NUMERIC(12,2) NOT NULL CHECK (monthly_cut > 0), bank_account_id UUID REFERENCES bank_accounts(id) ON DELETE SET NULL, notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- one line for each driver and month, written when the month is closed for him
CREATE TABLE salary_sheets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), driver_id UUID NOT NULL REFERENCES drivers(id), month DATE NOT NULL CHECK (EXTRACT(DAY FROM month) = 1),
  salary NUMERIC(12,2) NOT NULL, leave_days INT NOT NULL DEFAULT 0, leave_cut NUMERIC(12,2) NOT NULL DEFAULT 0, extra NUMERIC(12,2) NOT NULL DEFAULT 0, extra_note TEXT,
  loan_cut NUMERIC(12,2) NOT NULL DEFAULT 0, cash_cut NUMERIC(12,2) NOT NULL DEFAULT 0, paid_before NUMERIC(12,2) NOT NULL DEFAULT 0, net NUMERIC(12,2) NOT NULL CHECK (net >= 0),
  group_id UUID NOT NULL DEFAULT gen_random_uuid(), paid_on DATE NOT NULL, bank_account_id UUID REFERENCES bank_accounts(id) ON DELETE SET NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (driver_id, month)
);
ALTER TABLE driver_salary_payments ADD COLUMN sheet_id UUID REFERENCES salary_sheets(id) ON DELETE CASCADE;
ALTER TABLE driver_advances ADD COLUMN sheet_id UUID REFERENCES salary_sheets(id) ON DELETE CASCADE;

CREATE TABLE odometer_readings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE, read_on DATE NOT NULL, km INT NOT NULL CHECK (km BETWEEN 0 AND 5000000),
  source VARCHAR(12) NOT NULL DEFAULT 'office', created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (vehicle_id, read_on)
);
CREATE TABLE service_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name VARCHAR(80) NOT NULL UNIQUE, every_km INT CHECK (every_km > 0), every_days INT CHECK (every_days > 0), is_active BOOLEAN NOT NULL DEFAULT TRUE,
  CHECK (every_km IS NOT NULL OR every_days IS NOT NULL)
);
INSERT INTO service_items (name, every_km, every_days) VALUES ('Engine oil and filter', 40000, 365), ('Diesel filter', 40000, NULL), ('Air filter', 40000, NULL), ('Greasing', 5000, 30), ('Brake check', 20000, 90);
CREATE TABLE service_done (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE, item_id UUID NOT NULL REFERENCES service_items(id) ON DELETE CASCADE,
  done_on DATE NOT NULL, km INT NOT NULL CHECK (km >= 0), created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_service_done ON service_done(vehicle_id, item_id, done_on DESC);

CREATE TABLE tyres (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), serial_no VARCHAR(40) NOT NULL, brand VARCHAR(60), size VARCHAR(30), bought_on DATE NOT NULL, price NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  start_km INT NOT NULL DEFAULT 0 CHECK (start_km >= 0), retreads INT NOT NULL DEFAULT 0, retread_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
  place VARCHAR(10) NOT NULL DEFAULT 'store' CHECK (place IN ('store', 'truck', 'retread', 'scrap')), vehicle_id UUID REFERENCES vehicles(id), position VARCHAR(8),
  fitted_on DATE, fitted_km INT, run_km INT NOT NULL DEFAULT 0, last_depth NUMERIC(4,1), last_pressure INT, checked_on DATE, notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((place = 'truck') = (vehicle_id IS NOT NULL AND position IS NOT NULL))
);
CREATE UNIQUE INDEX tyres_serial_key ON tyres(UPPER(serial_no));
CREATE UNIQUE INDEX tyres_wheel_key ON tyres(vehicle_id, position) WHERE place = 'truck';
CREATE TABLE tyre_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tyre_id UUID NOT NULL REFERENCES tyres(id) ON DELETE CASCADE, happened_on DATE NOT NULL,
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('fit', 'remove', 'check', 'retread', 'back', 'scrap', 'burst')), vehicle_id UUID REFERENCES vehicles(id) ON DELETE SET NULL, position VARCHAR(8), km INT, ran_km INT,
  depth NUMERIC(4,1), pressure INT, amount NUMERIC(12,2), notes TEXT, created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_tyre_events ON tyre_events(tyre_id, happened_on DESC, created_at DESC);

CREATE TABLE truck_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE, driver_id UUID REFERENCES drivers(id), trip_id UUID REFERENCES trips(id) ON DELETE SET NULL,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), faults TEXT[] NOT NULL DEFAULT '{}', notes TEXT, odometer_km INT, status VARCHAR(10) NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'open', 'done')),
  answer TEXT, answered_by UUID REFERENCES users(id) ON DELETE SET NULL, answered_at TIMESTAMPTZ, client_ref VARCHAR(60) UNIQUE
);
CREATE INDEX idx_truck_checks ON truck_checks(vehicle_id, checked_at DESC);

CREATE TABLE accidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), vehicle_id UUID NOT NULL REFERENCES vehicles(id), driver_id UUID REFERENCES drivers(id), trip_id UUID REFERENCES trips(id) ON DELETE SET NULL,
  happened_on DATE NOT NULL, place TEXT, what_happened TEXT NOT NULL, injured BOOLEAN NOT NULL DEFAULT FALSE, police_ref VARCHAR(120), claim_no VARCHAR(120),
  damage_cost NUMERIC(14,2) NOT NULL DEFAULT 0, claim_received NUMERIC(14,2) NOT NULL DEFAULT 0, next_step TEXT, next_on DATE, status VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE quotes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name VARCHAR(160) NOT NULL, mine_id UUID REFERENCES mines(id) ON DELETE SET NULL, factory_id UUID REFERENCES factories(id) ON DELETE SET NULL,
  km NUMERIC(8,1) NOT NULL, tons NUMERIC(8,3) NOT NULL, rate NUMERIC(12,2) NOT NULL, cost NUMERIC(12,2) NOT NULL, inputs JSONB NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- sign-in: a code from the phone, the devices that are signed in, and codes for a lost phone
ALTER TABLE users ADD COLUMN totp_secret TEXT, ADD COLUMN totp_on BOOLEAN NOT NULL DEFAULT FALSE, ADD COLUMN totp_last BIGINT NOT NULL DEFAULT 0, ADD COLUMN recovery_codes TEXT[] NOT NULL DEFAULT '{}';
-- the history is read by managers too, so the secret behind the codes must never reach it
CREATE OR REPLACE FUNCTION write_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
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
    AND k NOT IN ('id', 'updated_at', 'created_at', 'created_by', 'password_hash', 'token_version', 'last_login_at', 'statement_hash', 'totp_secret', 'totp_last', 'recovery_codes');
  IF diff <> '{}'::jsonb THEN
    rid := CASE WHEN TG_TABLE_NAME = 'expenses' THEN COALESCE(n ->> 'trip_id', o ->> 'trip_id')
                ELSE COALESCE(n ->> 'id', o ->> 'id') END;
    INSERT INTO audit_log (table_name, row_id, action, changes, user_id)
    VALUES (TG_TABLE_NAME, rid, LOWER(TG_OP), diff, NULLIF(current_setting('app.user_id', TRUE), '')::uuid);
  END IF;
  RETURN NULL;
END $$;
CREATE TABLE user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, device VARCHAR(160), ip VARCHAR(60),
  trust_hash TEXT, trusted_until TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), ended_at TIMESTAMPTZ
);
CREATE INDEX idx_user_sessions ON user_sessions(user_id, last_seen_at DESC);

DO $$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['freight_rates', 'credit_notes', 'expense_claims', 'driver_loans', 'salary_sheets', 'tyres', 'accidents'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION write_audit()', t || '_audit', t);
  END LOOP;
END $$;
