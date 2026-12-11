CREATE TABLE onboarding_customers (
  id text PRIMARY KEY,
  name text NOT NULL,
  admin_id text NOT NULL UNIQUE,
  ready_at timestamptz,
  key_version integer NOT NULL DEFAULT 0,
  key_hash text,
  key_expires_at timestamptz,
  password_hash jsonb,
  activated_at timestamptz,
  CHECK ((key_hash IS NULL) = (key_expires_at IS NULL)),
  CHECK ((password_hash IS NULL) = (activated_at IS NULL)),
  CHECK (ready_at IS NOT NULL OR (key_hash IS NULL AND activated_at IS NULL)),
  CHECK (activated_at IS NULL OR key_hash IS NULL)
);

CREATE TABLE onboarding_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id text NOT NULL REFERENCES onboarding_customers (id),
  action text NOT NULL,
  actor_id text NOT NULL,
  key_version integer NOT NULL,
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO onboarding_local_web;
GRANT SELECT, INSERT, UPDATE ON onboarding_customers TO onboarding_local_web;
GRANT INSERT ON onboarding_audit TO onboarding_local_web;
GRANT USAGE ON SEQUENCE onboarding_audit_id_seq TO onboarding_local_web;
