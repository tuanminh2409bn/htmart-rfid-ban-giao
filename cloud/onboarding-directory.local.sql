BEGIN;

CREATE TABLE IF NOT EXISTS onboarding_warehouses (
  customer_id text NOT NULL REFERENCES onboarding_customers (id),
  id text NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (customer_id, id)
);

CREATE TABLE IF NOT EXISTS onboarding_staff (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES onboarding_customers (id),
  name text NOT NULL,
  password_hash jsonb NOT NULL,
  assignments jsonb NOT NULL CHECK (jsonb_typeof(assignments) = 'array'),
  version integer NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS onboarding_staff_customer_idx ON onboarding_staff (customer_id, id);

GRANT SELECT, INSERT ON onboarding_warehouses TO onboarding_local_web;
GRANT SELECT, INSERT, UPDATE ON onboarding_staff TO onboarding_local_web;

COMMIT;
