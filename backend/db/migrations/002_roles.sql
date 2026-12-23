-- New roles. Enum values must be committed before they can be used, so the
-- conversion of existing users happens in 003.
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'manager';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'accountant';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'dispatcher';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'viewer';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'driver';
ALTER TYPE bank_transaction_source ADD VALUE IF NOT EXISTS 'expense';
