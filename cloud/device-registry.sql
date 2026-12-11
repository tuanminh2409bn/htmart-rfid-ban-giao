CREATE TABLE IF NOT EXISTS device_grants (
  fingerprint text PRIMARY KEY CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  tenant_id text NOT NULL,
  device_id text NOT NULL,
  warehouse_id text NOT NULL,
  receipt_ids text[] NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
