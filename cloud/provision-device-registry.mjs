// Provision the device allowlist database through Cloud SQL Auth Proxy.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { deploymentEnvironment, validateDeviceRegistry } from './environment.mjs';

const { registry } = JSON.parse(readFileSync(process.env.RFID_DEVICE_CONFIG_FILE, 'utf8'));
validateDeviceRegistry(deploymentEnvironment(), registry);
const databaseName = pg.escapeIdentifier(registry.database);
const userName = pg.escapeIdentifier(registry.user);
const admin = { host: '127.0.0.1', port: Number(process.env.PGPORT), user: 'postgres',
  password: readFileSync(process.env.RFID_ADMIN_FILE, 'utf8'), connectionTimeoutMillis: 15000 };
const db = new pg.Client({ ...admin, database: 'postgres' });
await db.connect();
try {
  if (!(await db.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [registry.user])).rowCount) {
    await db.query('CREATE ROLE ' + userName + ' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ' + pg.escapeLiteral(registry.password));
  }
  if (!(await db.query('SELECT 1 FROM pg_database WHERE datname=$1', [registry.database])).rowCount) {
    await db.query('CREATE DATABASE ' + databaseName);
  }
  await db.query('REVOKE ALL ON DATABASE ' + databaseName + ' FROM PUBLIC');
  await db.query('GRANT CONNECT ON DATABASE ' + databaseName + ' TO ' + userName);
} finally { await db.end(); }
const registryDb = new pg.Client({ ...admin, database: registry.database });
await registryDb.connect();
try {
  await registryDb.query('BEGIN');
  await registryDb.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
  await registryDb.query('GRANT USAGE ON SCHEMA public TO ' + userName);
  await registryDb.query(readFileSync(new URL('./device-registry.sql', import.meta.url), 'utf8'));
  await registryDb.query('GRANT SELECT ON device_grants TO ' + userName);
  await registryDb.query('COMMIT');
} finally { await registryDb.end(); }
