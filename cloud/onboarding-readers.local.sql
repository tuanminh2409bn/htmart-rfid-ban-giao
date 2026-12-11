BEGIN;

CREATE TABLE IF NOT EXISTS onboarding_readers (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES onboarding_customers (id),
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen_at timestamptz
);

GRANT SELECT, INSERT, UPDATE ON onboarding_readers TO onboarding_local_web;

COMMIT;
