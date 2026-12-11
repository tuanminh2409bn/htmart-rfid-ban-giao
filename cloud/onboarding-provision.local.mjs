import { readFile } from 'node:fs/promises';
import pg from 'pg';

export async function prepareCustomerDatabase(provisioner, { database, user, password }) {
  const dbName = pg.escapeIdentifier(database);
  const roleName = pg.escapeIdentifier(user);
  const control = new pg.Client({ ...provisioner, database: 'postgres' });
  await control.connect();
  try {
    if (!(await control.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [user])).rowCount) {
      await control.query(`CREATE ROLE ${roleName} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
        PASSWORD ${pg.escapeLiteral(password)}`);
    }
    if (!(await control.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount) {
      await control.query(`CREATE DATABASE ${dbName} WITH ALLOW_CONNECTIONS false`);
    }
    await control.query(`REVOKE ALL ON DATABASE ${dbName} FROM PUBLIC`);
    await control.query(`ALTER DATABASE ${dbName} ALLOW_CONNECTIONS true`);

    const db = new pg.Client({ ...provisioner, database });
    await db.connect();
    try {
      await db.query('BEGIN');
      await db.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
      await db.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
      await db.query(`GRANT USAGE ON SCHEMA public TO ${roleName}`);
      await db.query(`GRANT SELECT, INSERT ON journal TO ${roleName}`);
      await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO ${roleName}`);
      await db.query(`GRANT USAGE ON SEQUENCE journal_seq_seq TO ${roleName}`);
      await db.query('COMMIT');
    } finally {
      await db.end();
    }
    await control.query(`GRANT CONNECT ON DATABASE ${dbName} TO ${roleName}`);
  } finally {
    await control.end();
  }

  const check = new pg.Client({ host: provisioner.host, port: provisioner.port, database, user, password,
    connectionTimeoutMillis: provisioner.connectionTimeoutMillis });
  await check.connect();
  try {
    await check.query('SELECT 1 FROM journal LIMIT 1');
  } finally {
    await check.end();
  }
}
