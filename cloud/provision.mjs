// Apply to the configured tenant databases through a local Cloud SQL Auth Proxy.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { deploymentEnvironment, validateTenantDatabases } from './environment.mjs';

const admin = { host: '127.0.0.1', port: Number(process.env.PGPORT), user: 'postgres',
  password: readFileSync(process.env.RFID_ADMIN_FILE, 'utf8'), connectionTimeoutMillis: 15000 };
const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const { tenants } = JSON.parse(readFileSync(process.env.RFID_CONFIG_FILE, 'utf8'));
validateTenantDatabases(deploymentEnvironment(), tenants);
const control = new pg.Client({ ...admin, database: 'postgres' });
await control.connect();
try {
  for (const { id, database, user, password } of tenants) {
    const databaseName = pg.escapeIdentifier(database);
    const userName = pg.escapeIdentifier(user);
    if (!(await control.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [user])).rowCount) {
      await control.query('CREATE ROLE ' + userName + ' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ' + pg.escapeLiteral(password));
    }
    if (!(await control.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount) {
      await control.query('CREATE DATABASE ' + databaseName);
    }
    await control.query('REVOKE ALL ON DATABASE ' + databaseName + ' FROM PUBLIC');
    await control.query('GRANT CONNECT ON DATABASE ' + databaseName + ' TO ' + userName);
    const db = new pg.Client({ ...admin, database });
    await db.connect();
    try {
      await db.query('BEGIN');
      await db.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
      await db.query('GRANT USAGE ON SCHEMA public TO ' + userName);
      await db.query(schema);
      await db.query('GRANT SELECT,INSERT ON journal TO ' + userName);
      await db.query('GRANT SELECT,INSERT,UPDATE,DELETE ON sessions TO ' + userName);
      await db.query('GRANT USAGE ON SEQUENCE journal_seq_seq TO ' + userName);
      await db.query('COMMIT');
      console.log(id, 'schema ready');
    } finally { await db.end(); }
  }
} finally { await control.end(); }
