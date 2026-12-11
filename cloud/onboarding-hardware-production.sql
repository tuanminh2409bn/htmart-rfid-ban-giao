CREATE TABLE IF NOT EXISTS onboarding_hardware_kits (
  id text PRIMARY KEY,
  customer_id text NOT NULL,
  warehouse_id text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (customer_id, warehouse_id) REFERENCES onboarding_warehouses (customer_id, id)
);

GRANT SELECT, INSERT ON onboarding_hardware_kits TO rfid_prod_onboarding_web;
