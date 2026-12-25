-- More rules no screen, spreadsheet or import can bypass.

-- Deleting a mine or party used to blank it on its delivery orders. Now it is refused, and the app archives it instead.
ALTER TABLE delivery_orders DROP CONSTRAINT IF EXISTS delivery_orders_mine_id_fkey, DROP CONSTRAINT IF EXISTS delivery_orders_factory_id_fkey;
ALTER TABLE delivery_orders
  ADD CONSTRAINT delivery_orders_mine_id_fkey FOREIGN KEY (mine_id) REFERENCES mines(id) ON DELETE RESTRICT,
  ADD CONSTRAINT delivery_orders_factory_id_fkey FOREIGN KEY (factory_id) REFERENCES factories(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION guard_trip() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  billed TEXT;
BEGIN
  -- Computed columns are still empty in NEW at this point, so they are left out of the comparison.
  IF OLD.status IN ('closed', 'cancelled') AND NEW.status = OLD.status
     AND (to_jsonb(NEW) - 'updated_at' - 'pod_received' - 'hired_owner' - 'freight' - 'return_freight') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'pod_received' - 'hired_owner' - 'freight' - 'return_freight') THEN
    RAISE EXCEPTION 'Trip % is %. Reopen it before changing it.', COALESCE(OLD.lr_number, ''), OLD.status USING ERRCODE = 'TMS01';
  END IF;
  IF (NEW.weight_tons, NEW.rate_per_ton, NEW.factory_id, NEW.mine_id) IS DISTINCT FROM (OLD.weight_tons, OLD.rate_per_ton, OLD.factory_id, OLD.mine_id)
     AND EXISTS (SELECT 1 FROM invoice_lines WHERE trip_id = OLD.id AND leg = 'out' AND is_active) THEN
    RAISE EXCEPTION 'Trip % is on an invoice. Cancel that invoice before changing weight, rate, mine or party.', COALESCE(OLD.lr_number, '') USING ERRCODE = 'TMS01';
  END IF;
  IF (NEW.return_weight_tons, NEW.return_rate_per_ton, NEW.return_party_id) IS DISTINCT FROM (OLD.return_weight_tons, OLD.return_rate_per_ton, OLD.return_party_id)
     AND EXISTS (SELECT 1 FROM invoice_lines WHERE trip_id = OLD.id AND leg = 'return' AND is_active) THEN
    RAISE EXCEPTION 'The return load of trip % is on an invoice. Cancel that invoice first.', COALESCE(OLD.lr_number, '') USING ERRCODE = 'TMS01';
  END IF;
  IF (NEW.trip_date, NEW.lr_number, NEW.vehicle_id) IS DISTINCT FROM (OLD.trip_date, OLD.lr_number, OLD.vehicle_id)
     OR (NEW.status IN ('planned', 'loading', 'cancelled') AND NEW.status <> OLD.status) THEN
    SELECT i.invoice_no INTO billed FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.trip_id = OLD.id AND l.is_active LIMIT 1;
    IF billed IS NOT NULL THEN
      RAISE EXCEPTION 'Trip % is on invoice %. Cancel the invoice first.', COALESCE(OLD.lr_number, ''), billed USING ERRCODE = 'TMS01';
    END IF;
  END IF;
  IF NEW.return_weight_tons * NEW.return_rate_per_ton > 0 AND NEW.return_party_id IS NULL
     AND (NEW.return_weight_tons, NEW.return_rate_per_ton, NEW.return_party_id) IS DISTINCT FROM (OLD.return_weight_tons, OLD.return_rate_per_ton, OLD.return_party_id) THEN
    RAISE EXCEPTION 'Choose who pays for the return load first, so it reaches their account.' USING ERRCODE = 'TMS01';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION guard_expense() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  -- An insert that meets an existing row becomes an update, and is judged there.
  IF TG_OP = 'INSERT' THEN
    IF EXISTS (SELECT 1 FROM trips WHERE id = NEW.trip_id AND status IN ('closed', 'cancelled'))
       AND NOT EXISTS (SELECT 1 FROM expenses WHERE trip_id = NEW.trip_id) THEN
      RAISE EXCEPTION 'This trip is closed. Reopen it before changing its costs.' USING ERRCODE = 'TMS01';
    END IF;
  ELSIF (to_jsonb(NEW) - 'updated_at' - 'total_expense') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'total_expense')
     AND EXISTS (SELECT 1 FROM trips WHERE id = OLD.trip_id AND status IN ('closed', 'cancelled')) THEN
    RAISE EXCEPTION 'This trip is closed. Reopen it before changing its costs.' USING ERRCODE = 'TMS01';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER expenses_guard ON expenses;
CREATE TRIGGER expenses_guard BEFORE INSERT OR UPDATE ON expenses FOR EACH ROW EXECUTE FUNCTION guard_expense();

-- Archiving by form, sheet or Excel follows the same rules as the archive button.
CREATE FUNCTION guard_archive() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  lr TEXT;
BEGIN
  IF TG_TABLE_NAME = 'vehicles' THEN
    SELECT COALESCE(lr_number, '') INTO lr FROM trips WHERE vehicle_id = OLD.id AND status IN ('loading', 'in_transit') LIMIT 1;
  ELSE
    SELECT COALESCE(lr_number, '') INTO lr FROM trips WHERE driver_id = OLD.id AND status IN ('loading', 'in_transit') LIMIT 1;
  END IF;
  IF lr IS NOT NULL THEN
    RAISE EXCEPTION '% is on trip %. Mark it delivered before archiving.', CASE WHEN TG_TABLE_NAME = 'vehicles' THEN to_jsonb(OLD) ->> 'vehicle_no' ELSE to_jsonb(OLD) ->> 'name' END, lr USING ERRCODE = 'TMS01';
  END IF;
  IF TG_TABLE_NAME = 'drivers' THEN
    UPDATE users SET is_active = FALSE, token_version = token_version + 1 WHERE driver_id = OLD.id AND is_active;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vehicles_archive_guard BEFORE UPDATE ON vehicles FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active) EXECUTE FUNCTION guard_archive();
CREATE TRIGGER drivers_archive_guard BEFORE UPDATE ON drivers FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active) EXECUTE FUNCTION guard_archive();

-- Whose truck a trip used is part of the trip. Selling a truck, or changing its owner, used to rewrite what every old trip owed.
ALTER TABLE trips ADD COLUMN hired_owner VARCHAR(140);
ALTER TABLE trips DISABLE TRIGGER USER;
UPDATE trips t SET hired_owner = COALESCE(NULLIF(TRIM(v.owner_name), ''), v.vehicle_no) FROM vehicles v WHERE v.id = t.vehicle_id AND v.ownership = 'market';
ALTER TABLE trips ENABLE TRIGGER USER;
CREATE FUNCTION trip_owner() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id THEN
    SELECT CASE WHEN ownership = 'market' THEN COALESCE(NULLIF(TRIM(owner_name), ''), vehicle_no) END INTO NEW.hired_owner FROM vehicles WHERE id = NEW.vehicle_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trips_owner BEFORE INSERT OR UPDATE ON trips FOR EACH ROW EXECUTE FUNCTION trip_owner();
-- An owner's name filled in later is the same owner, so the account that stood under the truck number moves to the name.
CREATE FUNCTION owner_named() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  UPDATE trips SET hired_owner = TRIM(NEW.owner_name) WHERE vehicle_id = NEW.id AND hired_owner = OLD.vehicle_no;
  UPDATE hire_payments SET owner_name = TRIM(NEW.owner_name) WHERE LOWER(TRIM(owner_name)) = LOWER(OLD.vehicle_no);
  RETURN NULL;
END $$;
CREATE TRIGGER vehicles_owner_named AFTER UPDATE ON vehicles FOR EACH ROW
  WHEN (NULLIF(TRIM(OLD.owner_name), '') IS NULL AND NULLIF(TRIM(NEW.owner_name), '') IS NOT NULL) EXECUTE FUNCTION owner_named();
-- A truck entered as our own by mistake, then corrected: once a trip has a hire amount, somebody is owed it.
CREATE FUNCTION hire_needs_owner() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  UPDATE trips t SET hired_owner = COALESCE(NULLIF(TRIM(v.owner_name), ''), v.vehicle_no)
  FROM vehicles v WHERE t.id = NEW.trip_id AND t.hired_owner IS NULL AND v.id = t.vehicle_id AND v.ownership = 'market';
  RETURN NULL;
END $$;
CREATE TRIGGER expenses_hire_owner AFTER INSERT OR UPDATE ON expenses FOR EACH ROW WHEN (NEW.hire_charges > 0) EXECUTE FUNCTION hire_needs_owner();
