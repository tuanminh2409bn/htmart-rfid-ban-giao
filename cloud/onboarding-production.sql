CREATE TABLE onboarding_slots (
  slot_id text PRIMARY KEY CHECK (slot_id ~ '^prod_onboard_[0-9]{3}$'),
  customer_id text UNIQUE REFERENCES onboarding_customers (id)
);

CREATE TABLE onboarding_operator_sessions (
  operator_id text PRIMARY KEY,
  token_hash char(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL
);

GRANT SELECT, UPDATE (customer_id) ON onboarding_slots TO rfid_prod_onboarding_web;
GRANT SELECT, INSERT, UPDATE, DELETE ON onboarding_operator_sessions TO rfid_prod_onboarding_web;
