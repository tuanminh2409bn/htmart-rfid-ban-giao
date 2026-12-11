import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { onboardingTenantCredentials } from './onboarding.local.mjs';
import { prepareCustomerDatabase } from './onboarding-provision.local.mjs';

const registry = 'prod_onboarding';
const registryRole = 'rfid_prod_onboarding_web';
const secret = /^[A-Za-z0-9_-]{43}$/;
const registryFiles = ['onboarding.local.sql', 'onboarding-license.local.sql', 'onboarding-directory.local.sql',
  'onboarding-readers.local.sql', 'onboarding-pairing.local.sql', 'onboarding-production.sql'];

export async function provisionProductionOnboarding(admin, config, slots) {
  const { registryPassword, credentialSeed } = config;
  if (!secret.test(registryPassword ?? '') || !secret.test(credentialSeed ?? '') ||
      !slots.length || new Set(slots).size !== slots.length || slots.some(slot => !/^prod_onboard_[0-9]{3}$/.test(slot))) {
    throw Error('Cần cấu hình và các mã sổ production hợp lệ.');
  }
  const control = new pg.Client({ ...admin, database: 'postgres' });
  await control.connect();
  try {
    await control.query("SELECT pg_advisory_lock(hashtext('htmart.setup.production.onboarding'))");
    const role = await control.query('SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname=$1', [registryRole]);
    if (!role.rowCount) {
      await control.query(`CREATE ROLE ${registryRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
        PASSWORD ${pg.escapeLiteral(registryPassword)}`);
    } else if (!role.rows[0].rolcanlogin || role.rows[0].rolsuper || role.rows[0].rolcreatedb ||
        role.rows[0].rolcreaterole || role.rows[0].rolbypassrls) {
      throw Error('Role đăng ký khách production có quyền ngoài phạm vi.');
    }
    if (!(await control.query('SELECT 1 FROM pg_database WHERE datname=$1', [registry])).rowCount) {
      await control.query(`CREATE DATABASE ${registry} WITH ALLOW_CONNECTIONS false`);
    }
    await control.query(`REVOKE ALL ON DATABASE ${registry} FROM PUBLIC`);
    await control.query(`GRANT CONNECT ON DATABASE ${registry} TO ${registryRole}`);
    await control.query(`ALTER DATABASE ${registry} ALLOW_CONNECTIONS true`);
    const catalog = new pg.Client({ ...admin, database: registry });
    await catalog.connect();
    try {
      if (!(await catalog.query("SELECT to_regclass('public.onboarding_customers') AS name")).rows[0].name) {
        await catalog.query('BEGIN');
        for (const name of registryFiles) {
          const sql = await readFile(new URL('./' + name, import.meta.url), 'utf8');
          await catalog.query(sql.replaceAll('onboarding_local_web', registryRole).replace(/^BEGIN;\s*/, '').replace(/\s*COMMIT;\s*$/, ''));
        }
        await catalog.query('COMMIT');
      }
      await catalog.query(await readFile(new URL('./onboarding-hardware-production.sql', import.meta.url), 'utf8'));
      await catalog.query(await readFile(new URL('./onboarding-site-devices.sql', import.meta.url), 'utf8'));
      await catalog.query(await readFile(new URL('./onboarding-receipt-work.sql', import.meta.url), 'utf8'));
      const check = new pg.Client({ ...admin, database: registry, user: registryRole, password: registryPassword });
      await check.connect();
      try {
        await check.query('SELECT slot_id FROM onboarding_slots LIMIT 1');
        await check.query('SELECT operator_id FROM onboarding_operator_sessions LIMIT 1');
        const { rows: outside } = await check.query(`SELECT datname FROM pg_database
          WHERE datname IN ('prod_htmart', 'prod_devices') AND has_database_privilege(current_user, datname, 'CONNECT')`);
        if (outside.length) throw Error('Role đăng ký khách có thể kết nối sổ HTMart hoặc registry mTLS.');
      } finally { await check.end(); }
      for (const slot of slots) {
        const entry = await catalog.query('SELECT 1 FROM onboarding_slots WHERE slot_id=$1', [slot]);
        if (entry.rowCount) continue;
        await prepareCustomerDatabase(admin, onboardingTenantCredentials(slot, credentialSeed));
        await catalog.query('INSERT INTO onboarding_slots(slot_id) VALUES ($1)', [slot]);
      }
    } finally { await catalog.end(); }
  } finally { await control.end(); }
}

if (import.meta.main) {
  const { RFID_ADMIN_FILE, RFID_ONBOARDING_PRODUCTION_FILE, PGHOST, PGPORT } = process.env;
  if (process.env.RFID_ENVIRONMENT !== 'production' || PGHOST !== '127.0.0.1' ||
      !Number.isInteger(Number(PGPORT)) || Number(PGPORT) < 1024 || !RFID_ADMIN_FILE || !RFID_ONBOARDING_PRODUCTION_FILE) {
    throw Error('Cần Cloud SQL Auth Proxy trên loopback và tệp quản trị được cấp cho production.');
  }
  const admin = { host: PGHOST, port: Number(PGPORT), user: 'postgres',
    password: (await readFile(RFID_ADMIN_FILE, 'utf8')).trim(), connectionTimeoutMillis: 7000 };
  const config = JSON.parse(await readFile(RFID_ONBOARDING_PRODUCTION_FILE, 'utf8'));
  await provisionProductionOnboarding(admin, config, process.argv.slice(2));
  console.log('Đã đối chiếu registry và sổ trống dành cho onboarding production.');
}
