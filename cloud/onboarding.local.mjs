import { createHash, createHmac } from 'node:crypto';
import pg from 'pg';
import { LoiNhapKho } from '../poc/nhap-kho.mjs';
import { bamMatKhau, passwordHopLe, taoSoTaiKhoan } from '../poc/tai-khoan.mjs';
import { prepareCustomerDatabase } from './onboarding-provision.local.mjs';
import { localOnboardingPrinters } from './onboarding-printers.local.mjs';
import { identityLock, localOnboardingDirectory } from './onboarding-directory.local.mjs';
import { localOnboardingReaders } from './onboarding-readers.local.mjs';
import { productionHardware } from './onboarding-hardware.mjs';
import { combineDeviceDirectories, siteDeviceEnrollment } from './onboarding-site-devices.mjs';
import { Tenant } from './tenant.mjs';
import { receiptWork } from './onboarding-receipt-work.mjs';

const customerId = /^[a-z][a-z0-9-]{1,31}$/;
const accountId = /^[A-Za-z0-9_-]{1,64}$/;
const secret = /^[A-Za-z0-9_-]{43}$/;
const customerColumns = 'id, name, admin_id, ready_at, key_version, key_expires_at, activated_at, access_expires_at';
const readyEpoch = 'EXTRACT(EPOCH FROM ready_at)::text';
const keyDigest = key => createHash('sha256').update(key).digest('hex');

function overview(row) {
  let status = 'awaiting-key';
  if (!row.ready_at) status = 'preparing';
  else if (row.activated_at) status = row.access_expires_at > row.server_time ? 'active' : 'access-expired';
  else if (row.key_expires_at) status = row.key_expires_at > row.server_time ? 'awaiting-activation' : 'key-expired';
  return { id: row.id, name: row.name, adminId: row.admin_id, status, keyVersion: row.key_version,
    keyExpiresAt: row.key_expires_at, activatedAt: row.activated_at, accessExpiresAt: row.access_expires_at };
}

export function localOnboarding(config, { environment, host, port, deviceGateway, tenants, logins, configuredDatabases, connectors }) {
  if (environment !== 'test' || host !== '127.0.0.1' || deviceGateway ||
      !Number.isInteger(port) || port < 1024 || port > 65535 ||
      configuredDatabases.some(database => database.startsWith('test_onboard_'))) {
    throw Error('Luồng cấp khách thử chỉ chạy với PostgreSQL cục bộ trên loopback.');
  }
  return onboardingService(config, { host, port, tenants, logins, connectors }, false);
}

export function productionOnboarding(config, { environment, host, port, deviceGateway, tenants, logins, configuredDatabases, connectors, packingTrial }) {
  if (environment !== 'production' || deviceGateway || !host || !Number.isInteger(port) || port < 1024 || port > 65535 ||
      configuredDatabases.some(database => database === 'prod_onboarding' || database.startsWith('prod_onboard_')) ||
      config.provisionerPassword !== undefined || config.readerTls !== undefined) {
    throw Error('Cấu hình cấp khách production cần sổ riêng đã chuẩn bị và chỉ chạy trên cổng web.');
  }
  return onboardingService(config, { host, port, tenants, logins, connectors, packingTrial }, true);
}

export function onboardingTenantCredentials(database, seed) {
  return { database, user: 'app_' + database, password: createHmac('sha256', seed).update(database).digest('base64url') };
}

function onboardingService(config, { host, port, tenants, logins, connectors, packingTrial }, production) {
  const { operator, registryPassword, provisionerPassword, credentialSeed } = config;
  if (!operator || !accountId.test(operator.id ?? '') || logins.has(operator.id) ||
      ![registryPassword, credentialSeed].every(value => typeof value === 'string' && secret.test(value)) ||
      (!production && !secret.test(provisionerPassword ?? ''))) {
    throw Error('Cấu hình cấp khách không hợp lệ.');
  }
  const operators = taoSoTaiKhoan([{ id: operator.id, passwordHash: operator.passwordHash, role: 'admin', warehouseIds: [] }]);
  const connection = { host, port, connectionTimeoutMillis: 5000 };
  const provisioner = { ...connection, user: 'postgres', password: provisionerPassword };
  const registry = new pg.Pool({ ...connection, database: production ? 'prod_onboarding' : 'htmart_onboarding_local',
    user: production ? 'rfid_prod_onboarding_web' : 'onboarding_local_web',
    password: registryPassword, max: 4, idleTimeoutMillis: 30000 });
  registry.on('error', error => console.error('Onboarding PostgreSQL idle connection', error.code));
  const activatedTenants = new Map();
  const configuredPrinters = config.printers ?? [];
  const configuredReaders = config.readers ?? [];
  const hardware = production ? productionHardware(registry, config.hardwareKit, credentialSeed,
    configuredPrinters, configuredReaders, connectors, config.hardwareKits) : undefined;
  const site = production && (config.siteEnrollment === true || process.env.HTMART_SITE_ENROLLMENT === '1')
    ? siteDeviceEnrollment(registry, (db, serial, tenantId, warehouseId) => connectors.hasPrinter(serial)
      || configuredPrinters.some(entry => entry.printerId === serial)
      || hardware?.printerReserved(db, serial, tenantId, warehouseId)) : undefined;
  const printers = localOnboardingPrinters(registry, configuredPrinters, tenants, connectors,
    combineDeviceDirectories(hardware?.printers, site?.printers));
  const directory = localOnboardingDirectory(registry, id => id === operator.id || logins.has(id), printers.warehouses);
  const readers = localOnboardingReaders(registry, configuredReaders, tenants, printers, directory,
    combineDeviceDirectories(hardware?.readers, site?.handhelds));

  async function requireAccess(id) {
    const access = await registry.query('SELECT 1 FROM onboarding_customers WHERE id=$1 AND access_expires_at>clock_timestamp()', [id]);
    if (!access.rowCount) throw new LoiNhapKho('LICENSE_EXPIRED', 403);
  }

  function tenantConfig(id, slot) {
    return { id, ...onboardingTenantCredentials(production ? slot : 'test_onboard_' + id.replaceAll('-', '_'), credentialSeed) };
  }

  async function markCustomerReady(db, id, actorId) {
    const { rows: [ready] } = await db.query(`WITH ready AS (
        UPDATE onboarding_customers SET ready_at=clock_timestamp() WHERE id=$1 RETURNING ${customerColumns}
      ), audit AS (
        INSERT INTO onboarding_audit (customer_id, action, actor_id, key_version)
        SELECT id, 'database-ready', $2, key_version FROM ready
      ) SELECT ready.*, clock_timestamp() AS server_time FROM ready`, [id, actorId]);
    return overview(ready);
  }

  async function createCustomer({ id, name, adminId }, actorId) {
    if (typeof id !== 'string' || !customerId.test(id) || (!production && id === 'htmart') || tenants.has(id) ||
        typeof adminId !== 'string' || !accountId.test(adminId) || adminId === operator.id || logins.has(adminId) ||
        typeof name !== 'string' || !name.trim() || name.trim().length > 120 || /[\x00-\x1f\x7f]/.test(name)) {
      throw new LoiNhapKho('INVALID_CUSTOMER', 400);
    }
    name = name.trim();
    const db = await registry.connect();
    try {
      // Hold one session lock across CREATE DATABASE and the registry update so retries resume the same customer.
      await db.query("SELECT pg_advisory_lock(hashtext('htmart.local.onboarding'), hashtext($1))", [id]);
      await db.query('BEGIN');
      await db.query(identityLock);
      await db.query(`WITH created AS (
          INSERT INTO onboarding_customers (id, name, admin_id) SELECT $1, $2, $3
          WHERE NOT EXISTS (SELECT 1 FROM onboarding_staff WHERE id=$3)
          ON CONFLICT DO NOTHING RETURNING id, key_version
        ) INSERT INTO onboarding_audit (customer_id, action, actor_id, key_version)
          SELECT id, 'customer-created', $4, key_version FROM created`, [id, name, adminId, actorId]);
      const { rows: [saved] } = await db.query(`SELECT ${customerColumns}, clock_timestamp() AS server_time
        FROM onboarding_customers WHERE id=$1`, [id]);
      if (!saved || saved.name !== name || saved.admin_id !== adminId) throw new LoiNhapKho('CUSTOMER_CONFLICT', 409);
      if (production && !saved.ready_at) {
        const slot = await db.query(`WITH available AS (
            SELECT slot_id FROM onboarding_slots WHERE customer_id IS NULL ORDER BY slot_id LIMIT 1 FOR UPDATE
          ) UPDATE onboarding_slots AS slots SET customer_id=$1 FROM available
            WHERE slots.slot_id=available.slot_id RETURNING slots.slot_id`, [id]);
        if (!slot.rowCount) throw new LoiNhapKho('ONBOARDING_CAPACITY_REACHED', 409);
        const ready = await markCustomerReady(db, id, actorId);
        await db.query('COMMIT');
        return ready;
      }
      await db.query('COMMIT');
      if (saved.ready_at) return overview(saved);

      await prepareCustomerDatabase(provisioner, tenantConfig(id));
      return await markCustomerReady(db, id, actorId);
    } finally {
      // Close the connection to release its advisory lock even if the database became unreachable.
      db.release(true);
    }
  }

  async function changeKey({ customerId: id, keyVersion, expiresAt }, actorId, issue) {
    if (typeof id !== 'string' || !customerId.test(id) || !Number.isInteger(keyVersion) || keyVersion < 0 || keyVersion > 2147483647) {
      throw new LoiNhapKho('INVALID_KEY_REQUEST', 400);
    }
    if (issue && (typeof expiresAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(expiresAt) ||
        !Number.isFinite(Date.parse(expiresAt)) || new Date(expiresAt).toISOString() !== expiresAt || Date.parse(expiresAt) <= Date.now())) {
      throw new LoiNhapKho('INVALID_KEY_EXPIRY', 400);
    }
    let key;
    let scope;
    if (issue) {
      const result = await registry.query(`SELECT id, admin_id, ${readyEpoch} AS ready_epoch
        FROM onboarding_customers WHERE id=$1 AND key_version=$2 AND ready_at IS NOT NULL`, [id, keyVersion]);
      scope = result.rows[0];
      if (!scope) throw new LoiNhapKho('KEY_STATE_CHANGED', 409);
      key = deriveOnboardingKey(scope, keyVersion + 1, expiresAt);
    }
    const { rows: [changed] } = await registry.query(`WITH changed AS (
        UPDATE onboarding_customers SET key_version=key_version+1, key_hash=$3, key_expires_at=$6
        WHERE id=$1 AND key_version=$2 AND ready_at IS NOT NULL
          AND ($7::text IS NULL OR ${readyEpoch}=$7)
          AND ($6::timestamptz IS NULL OR ($6>clock_timestamp() AND (access_expires_at IS NULL OR $6>access_expires_at)))
          AND ($3::text IS NOT NULL OR key_hash IS NOT NULL) RETURNING ${customerColumns}
      ), audit AS (
        INSERT INTO onboarding_audit (customer_id, action, actor_id, key_version)
        SELECT id, $4, $5, key_version FROM changed
      ) SELECT changed.*, clock_timestamp() AS server_time FROM changed`,
    [id, keyVersion, key ? keyDigest(key) : null, issue ? 'key-issued' : 'key-revoked', actorId,
      issue ? expiresAt : null, scope?.ready_epoch ?? null]);
    if (!changed) throw new LoiNhapKho('KEY_STATE_CHANGED', 409);
    return { ...overview(changed), ...(key ? { key } : {}) };
  }

  function deriveOnboardingKey(row, version, expiry) {
    // Keep the database hash-only. The customer creation timestamp also separates reused IDs.
    return createHmac('sha256', credentialSeed)
      .update(JSON.stringify(['htmart-onboarding-key-v1', row.id, row.admin_id, row.ready_epoch, version, expiry]))
      .digest('base64url');
  }

  async function viewKey({ customerId: id }, actorId) {
    if (typeof id !== 'string' || !customerId.test(id)) throw new LoiNhapKho('INVALID_KEY_REQUEST', 400);
    const { rows: [row] } = await registry.query(`SELECT ${customerColumns}, key_hash, ${readyEpoch} AS ready_epoch,
      clock_timestamp() AS server_time FROM onboarding_customers WHERE id=$1`, [id]);
    if (!row) throw new LoiNhapKho('ONBOARDING_CUSTOMER_NOT_FOUND', 404);
    const customer = overview(row);
    if (!row.key_hash) return { customer, key: null, keyStatus: 'none' };
    if (row.key_expires_at <= row.server_time) return { customer, key: null, keyStatus: 'expired' };
    const key = deriveOnboardingKey(row, row.key_version, row.key_expires_at.toISOString());
    if (keyDigest(key) !== row.key_hash) return { customer, key: null, keyStatus: 'unavailable' };
    const audited = await registry.query(`INSERT INTO onboarding_audit (customer_id, action, actor_id, key_version)
      SELECT id, 'key-viewed', $3, key_version FROM onboarding_customers
      WHERE id=$1 AND key_version=$2 AND key_hash=$4 AND key_expires_at>clock_timestamp()`,
    [id, row.key_version, actorId, row.key_hash]);
    if (!audited.rowCount) throw new LoiNhapKho('KEY_STATE_CHANGED', 409);
    return { customer, key, keyStatus: 'available' };
  }

  async function activate({ customerId: id, adminId, key, password, renewal }) {
    if (typeof id !== 'string' || !customerId.test(id) || typeof adminId !== 'string' || !accountId.test(adminId) ||
        typeof key !== 'string' || !secret.test(key) || !passwordHopLe(password) ||
        (renewal !== undefined && typeof renewal !== 'boolean')) {
      throw new LoiNhapKho('INVALID_ACTIVATION', 400);
    }
    const match = 'id=$1 AND admin_id=$2 AND key_hash=$3 AND key_expires_at>clock_timestamp()';
    const binding = [id, adminId, keyDigest(key)];
    const { rows: [valid] } = await registry.query(`SELECT activated_at, password_hash FROM onboarding_customers WHERE ${match}`, binding);
    if (!valid) throw new LoiNhapKho('ACTIVATION_KEY_INVALID', 401);
    if (renewal !== undefined && renewal !== Boolean(valid.activated_at)) {
      throw new LoiNhapKho('ACTIVATION_MODE_MISMATCH', 400);
    }

    if (valid.activated_at) {
      const tenant = await findTenant('id', id);
      try {
        await tenant.accounts.kiemTraMatKhau({ id: adminId, password }, valid.password_hash);
      } catch (error) {
        if (error instanceof LoiNhapKho && error.message === 'INVALID_LOGIN') throw new LoiNhapKho('ACTIVATION_KEY_INVALID', 401);
        throw error;
      }
    }

    const passwordHash = valid.activated_at ? null : await bamMatKhau(password);
    const activated = await registry.query(`WITH activated AS (
        UPDATE onboarding_customers SET password_hash=COALESCE(password_hash, $4),
          activated_at=COALESCE(activated_at, clock_timestamp()), access_expires_at=key_expires_at,
          key_hash=NULL, key_expires_at=NULL
        WHERE ${match} AND password_hash IS NOT DISTINCT FROM $6::jsonb
          AND (access_expires_at IS NULL OR key_expires_at>access_expires_at)
        RETURNING id, admin_id, key_version
      ) INSERT INTO onboarding_audit (customer_id, action, actor_id, key_version)
        SELECT id, $5, admin_id, key_version FROM activated`,
    [...binding, passwordHash, valid.activated_at ? 'access-renewed' : 'customer-activated', valid.password_hash]);
    if (!activated.rowCount) throw new LoiNhapKho('ACTIVATION_KEY_INVALID', 401);
    return { status: 'active' };
  }

  async function findActivatedCustomer(field, value) {
    const slots = production ? 'JOIN onboarding_slots AS slots ON slots.customer_id=customer.id' : '';
    const { rows: [row] } = await registry.query(`SELECT customer.id, customer.admin_id, customer.password_hash
      ${production ? ', slots.slot_id' : ''} FROM onboarding_customers AS customer ${slots}
      WHERE customer.${field}=$1 AND customer.activated_at IS NOT NULL`, [value]);
    return row;
  }

  async function adminPasswordHash(row) {
    const result = await registry.query(`SELECT password_hash FROM onboarding_customers
      WHERE id=$1 AND admin_id=$2 AND activated_at IS NOT NULL`, [row.id, row.admin_id]);
    return result.rows[0]?.password_hash;
  }

  function tenantFor(row) {
    if (!activatedTenants.has(row.id)) {
      const accounts = [{ id: row.admin_id, passwordHash: row.password_hash, role: 'admin', warehouseIds: printers.warehouses(row.id) }];
      activatedTenants.set(row.id, new Tenant({ ...tenantConfig(row.id, row.slot_id), accounts }, host, port, [],
        { directory, requireAccess: () => requireAccess(row.id), packingTrial: packingTrial?.(row.id),
          managedAdmin: { id: row.admin_id, passwordHash: () => adminPasswordHash(row) } }));
    }
    return activatedTenants.get(row.id);
  }

  async function findTenant(field, value) {
    const row = await findActivatedCustomer(field, value);
    return row && tenantFor(row);
  }

  async function changePassword({ id, currentPassword, newPassword }) {
    if (typeof id !== 'string' || !accountId.test(id) || !passwordHopLe(newPassword) || currentPassword === newPassword) {
      throw new LoiNhapKho('INVALID_PASSWORD_CHANGE', 400);
    }
    if (!passwordHopLe(currentPassword)) throw new LoiNhapKho('INVALID_LOGIN', 401);
    const row = await findActivatedCustomer('admin_id', id);
    if (!row) throw new LoiNhapKho('INVALID_LOGIN', 401);
    const tenant = tenantFor(row);
    await tenant.accounts.kiemTraMatKhau({ id, password: currentPassword }, row.password_hash);
    const newHash = await bamMatKhau(newPassword);

    return tenant.withAdminSessionLock(async db => {
      if ((await adminPasswordHash(row))?.hash !== row.password_hash.hash) throw new LoiNhapKho('INVALID_LOGIN', 401);
      // Revoke the existing session first. If the registry write fails, the current password still works.
      await db.query('DELETE FROM sessions WHERE account_id=$1', [id]);
      const changed = await registry.query(`WITH changed AS (
          UPDATE onboarding_customers SET password_hash=$4::jsonb
          WHERE id=$1 AND admin_id=$2 AND password_hash=$3::jsonb RETURNING id, admin_id, key_version
        ) INSERT INTO onboarding_audit (customer_id, action, actor_id, key_version)
          SELECT id, 'password-changed', admin_id, key_version FROM changed`, [row.id, id, row.password_hash, newHash]);
      if (!changed.rowCount) throw new LoiNhapKho('INVALID_LOGIN', 401);
      return { status: 'password-changed' };
    });
  }

  function operatorTokenHash(authorization) {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization ?? '')?.[1];
    return token ? keyDigest(token) : undefined;
  }

  async function operatorActor(authorization) {
    if (!production) return operators.xacThuc(authorization);
    const hash = operatorTokenHash(authorization);
    if (!hash) return;
    const { rows: [session] } = await registry.query(`SELECT operator_id AS id FROM onboarding_operator_sessions
      WHERE operator_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp()`, [operator.id, hash]);
    return session;
  }

  async function listDevices(id) {
    const [print, scan, fixed] = await Promise.all([printers.list(id), readers.list(id), site?.fixed.forTenant(id)]);
    const canClaimKit = hardware && (!site || print.devices.some(device => hardware.printers.hasId(device.id)));
    return { devices: [...print.devices, ...scan, ...fixed ?? []], ...(canClaimKit ? { canClaimKit: true } : {}),
      ...(site ? { canEnrollAtSite: true } : {}) };
  }

  return {
    printers,
    directory,
    readers,
    readerTls: config.readerTls,
    receiptWork: site && receiptWork(registry),
    redeemSiteDevice: site && (body => site.redeem(body)),
    listDevices,
    async issueSiteDevice(id, body) {
      if (!site) throw new LoiNhapKho('NOT_FOUND', 404);
      await requireAccess(id);
      const request = await site.issue(id, body);
      if (request.kind === 'tc22r') return { kind: 'tc22r', ...await readers.issuePairing(id, request.id) };
      return request;
    },
    async claimHardwareKit(id, body) {
      if (!hardware) throw new LoiNhapKho('NOT_FOUND', 404);
      await requireAccess(id);
      const { connector, activateId } = await hardware.claim(id, body, Boolean(site));
      if (activateId) await printers.activate(id, activateId);
      return { ...(await listDevices(id)), connector };
    },
    activateDevice(id, deviceId) {
      return readers.hasId(deviceId) ? readers.activate(id, deviceId) : printers.activate(id, deviceId);
    },
    async tenantByLogin(id) {
      if (typeof id !== 'string' || !accountId.test(id)) return;
      const admin = await findTenant('admin_id', id);
      if (admin) return admin;
      const owner = await directory.owner(id);
      if (owner) return activatedTenants.get(owner) ?? findTenant('id', owner);
    },
    async tenantById(id) {
      const tenant = activatedTenants.get(id) ?? await findTenant('id', id);
      if (tenant) {
        const targets = await printers.targets(id);
        tenant.printTargets.splice(0, tenant.printTargets.length, ...targets);
      }
      return tenant;
    },
    async request(method, path, body, authorization) {
      if (method === 'POST' && path === '/onboarding/activate') return activate(body);
      if (method === 'POST' && path === '/onboarding/change-password') return changePassword(body);
      if (method === 'POST' && path === '/onboarding/auth/login') {
        const login = await operators.dangNhap(body);
        if (production) {
          await registry.query(`INSERT INTO onboarding_operator_sessions(operator_id, token_hash, expires_at) VALUES ($1,$2,$3)
            ON CONFLICT (operator_id) DO UPDATE SET token_hash=EXCLUDED.token_hash, expires_at=EXCLUDED.expires_at`,
          [operator.id, keyDigest(login.token), login.expiresAt]);
        }
        return { ...login, account: { id: login.account.id, role: 'htmart-manager' } };
      }
      const actor = await operatorActor(authorization);
      if (!actor) {
        if (authorization && !/^Bearer [A-Za-z0-9_-]{43}$/i.test(authorization)) throw new LoiNhapKho('FORBIDDEN', 403);
        throw new LoiNhapKho('AUTH_REQUIRED', 401);
      }
      if (method === 'POST' && path === '/onboarding/auth/logout') {
        if (!production) return operators.dangXuat(authorization);
        await registry.query('DELETE FROM onboarding_operator_sessions WHERE operator_id=$1 AND token_hash=$2',
          [actor.id, operatorTokenHash(authorization)]);
        return { status: 'logged-out' };
      }
      if (method === 'POST' && path === '/onboarding/customers') return createCustomer(body, actor.id);
      if (method === 'GET' && path === '/onboarding/customers') {
        const { rows } = await registry.query(`SELECT ${customerColumns}, clock_timestamp() AS server_time
          FROM onboarding_customers ORDER BY id`);
        return { customers: rows.map(overview) };
      }
      if (method === 'POST' && path === '/onboarding/keys/issue') return changeKey(body, actor.id, true);
      if (method === 'POST' && path === '/onboarding/keys/revoke') return changeKey(body, actor.id, false);
      if (method === 'POST' && path === '/onboarding/keys/view') return viewKey(body, actor.id);
      throw new LoiNhapKho('NOT_FOUND', 404);
    },
  };
}
