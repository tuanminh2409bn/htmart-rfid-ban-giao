BEGIN;

CREATE TABLE IF NOT EXISTS onboarding_site_devices (
  id text PRIMARY KEY,
  customer_id text NOT NULL,
  warehouse_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('printer', 'fx9600', 'tc22r')),
  hardware_id text,
  fingerprint text CHECK (fingerprint IS NULL OR fingerprint ~ '^[a-f0-9]{64}$'),
  credential_hash text CHECK (credential_hash IS NULL OR credential_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (kind, hardware_id),
  FOREIGN KEY (customer_id, warehouse_id) REFERENCES onboarding_warehouses (customer_id, id),
  CHECK ((kind = 'tc22r') = (hardware_id IS NULL)),
  CHECK ((kind = 'fx9600') = (fingerprint IS NOT NULL)),
  CHECK ((kind = 'printer') = (credential_hash IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS onboarding_site_devices_customer ON onboarding_site_devices (customer_id);

CREATE TABLE IF NOT EXISTS onboarding_site_device_codes (
  code_hash text PRIMARY KEY CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  customer_id text NOT NULL,
  warehouse_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('printer', 'fx9600')),
  expires_at timestamptz NOT NULL,
  device_id text REFERENCES onboarding_site_devices (id),
  receipt_hash text CHECK (receipt_hash IS NULL OR receipt_hash ~ '^[a-f0-9]{64}$'),
  FOREIGN KEY (customer_id, warehouse_id) REFERENCES onboarding_warehouses (customer_id, id),
  CHECK ((device_id IS NULL) = (receipt_hash IS NULL))
);

CREATE INDEX IF NOT EXISTS onboarding_site_device_codes_expiry ON onboarding_site_device_codes (expires_at);

GRANT SELECT, INSERT ON onboarding_site_devices TO rfid_prod_onboarding_web;
GRANT SELECT, INSERT, UPDATE (device_id, receipt_hash), DELETE ON onboarding_site_device_codes TO rfid_prod_onboarding_web;

COMMIT;
