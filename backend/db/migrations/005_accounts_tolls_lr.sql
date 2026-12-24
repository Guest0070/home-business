-- ---------------------------------------------------------------- LR and e-way bill
ALTER TABLE trips ADD COLUMN eway_bill_no VARCHAR(20);
ALTER TABLE trips ADD COLUMN eway_valid_until DATE;
ALTER TABLE trips ADD COLUMN goods VARCHAR(120);
ALTER TABLE company_settings ADD COLUMN goods_name VARCHAR(120) NOT NULL DEFAULT 'Coal';
ALTER TABLE company_settings ADD COLUMN lr_terms TEXT;

-- ---------------------------------------------------------------- moving in from other books
ALTER TABLE company_settings ADD COLUMN invoice_start INT CHECK (invoice_start BETWEEN 1 AND 9999);
ALTER TABLE company_settings ADD COLUMN invoice_start_fy VARCHAR(5);
-- Money received before there were invoices paid for work of that time, so it must not pay off new invoices by itself.
ALTER TABLE payments ADD COLUMN from_old_books BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE payments p SET from_old_books = TRUE
WHERE p.group_id IS NULL AND p.trip_id IS NULL
  AND p.created_at < (SELECT applied_at FROM schema_migrations WHERE name = '003_operations.sql')
  AND NOT EXISTS (SELECT 1 FROM payment_invoice_allocations a WHERE a.payment_id = p.id);

-- ---------------------------------------------------------------- pumps, tyre shops, workshops on credit
CREATE TABLE suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(160) NOT NULL,
  kind VARCHAR(20) NOT NULL DEFAULT 'pump' CHECK (kind IN ('pump', 'tyres', 'workshop', 'spares', 'other')),
  phone VARCHAR(40),
  gstin VARCHAR(20),
  opening_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX suppliers_name_key ON suppliers (LOWER(name));
CREATE TABLE supplier_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  entry_date DATE NOT NULL,
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('bill', 'payment', 'discount')),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  item VARCHAR(20) CHECK (item IN ('diesel', 'tyres', 'spares', 'repair', 'other')),
  litres NUMERIC(10,2) CHECK (litres > 0),
  vehicle_id UUID REFERENCES vehicles(id) ON DELETE RESTRICT,
  trip_id UUID REFERENCES trips(id) ON DELETE RESTRICT,
  on_trip BOOLEAN NOT NULL DEFAULT FALSE,
  bill_no VARCHAR(80),
  bank_account_id UUID REFERENCES bank_accounts(id) ON DELETE SET NULL,
  reference_no VARCHAR(120),
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (kind = 'bill' OR (item IS NULL AND trip_id IS NULL AND vehicle_id IS NULL)),
  CHECK (NOT on_trip OR trip_id IS NOT NULL)
);
CREATE INDEX idx_supplier_entries_supplier ON supplier_entries (supplier_id, entry_date);
CREATE INDEX idx_supplier_entries_vehicle ON supplier_entries (vehicle_id, entry_date);
CREATE INDEX idx_supplier_entries_trip ON supplier_entries (trip_id);
-- The same slip number from the same shop is the same slip.
CREATE UNIQUE INDEX supplier_entries_bill_key ON supplier_entries (supplier_id, LOWER(bill_no)) WHERE kind = 'bill' AND bill_no IS NOT NULL;
ALTER TABLE maintenance_jobs ADD COLUMN supplier_id UUID REFERENCES suppliers(id) ON DELETE RESTRICT;
CREATE INDEX idx_maintenance_jobs_supplier ON maintenance_jobs (supplier_id);

-- ---------------------------------------------------------------- FASTag
CREATE TABLE toll_charges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT,
  trip_id UUID REFERENCES trips(id) ON DELETE SET NULL,
  paid_at TIMESTAMPTZ NOT NULL,
  plaza VARCHAR(160),
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  reference_no VARCHAR(120),
  -- 'trip': inside that trip's toll. 'truck': no open trip to carry it, so it counts as the truck's own cost.
  cost_on VARCHAR(10) NOT NULL DEFAULT 'truck' CHECK (cost_on IN ('trip', 'truck')),
  line_hash VARCHAR(64) NOT NULL UNIQUE,
  batch_id UUID NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_toll_charges_vehicle ON toll_charges (vehicle_id, paid_at);
CREATE INDEX idx_toll_charges_trip ON toll_charges (trip_id);
CREATE INDEX idx_toll_charges_batch ON toll_charges (batch_id);
CREATE INDEX idx_toll_charges_paid_at ON toll_charges (paid_at);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['suppliers', 'supplier_entries'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION write_audit()', t || '_audit', t);
  END LOOP;
END $$;
