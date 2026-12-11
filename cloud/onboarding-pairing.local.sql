BEGIN;

CREATE TABLE IF NOT EXISTS onboarding_reader_pairing (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES onboarding_customers (id),
  warehouse_id text NOT NULL,
  code_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  credential_hash text UNIQUE,
  last_seen_at timestamptz
);

GRANT SELECT, INSERT, UPDATE, DELETE ON onboarding_reader_pairing TO onboarding_local_web;

COMMIT;
