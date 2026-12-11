BEGIN;

CREATE TABLE IF NOT EXISTS onboarding_receipt_work (
  code_hash text PRIMARY KEY CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  customer_id text NOT NULL REFERENCES onboarding_customers (id),
  account_id text NOT NULL,
  receipt_id text NOT NULL,
  claim_until timestamptz NOT NULL,
  device_id text,
  expires_at timestamptz NOT NULL,
  CHECK (claim_until <= expires_at)
);

CREATE INDEX IF NOT EXISTS onboarding_receipt_work_expiry ON onboarding_receipt_work (expires_at);
GRANT SELECT, INSERT, UPDATE (device_id), DELETE ON onboarding_receipt_work TO rfid_prod_onboarding_web;

COMMIT;
