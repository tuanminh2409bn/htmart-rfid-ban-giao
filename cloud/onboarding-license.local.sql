BEGIN;

-- PostgreSQL named the last table CHECK onboarding_customers_check3 in the original local schema.
ALTER TABLE onboarding_customers
  DROP CONSTRAINT IF EXISTS onboarding_customers_check3,
  ADD COLUMN IF NOT EXISTS access_expires_at timestamptz;

CREATE TABLE IF NOT EXISTS onboarding_printers (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES onboarding_customers (id),
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen_at timestamptz
);

GRANT SELECT, INSERT, UPDATE ON onboarding_printers TO onboarding_local_web;

COMMIT;
