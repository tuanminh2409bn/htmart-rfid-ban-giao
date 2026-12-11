import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import postgres from 'pg';
import { bamMatKhau } from '../poc/tai-khoan.mjs';
import { prepareCustomerDatabase } from './onboarding-provision.local.mjs';
import { provisionProductionOnboarding } from './provision-onboarding.mjs';

const exec = promisify(execFile);
const secret = () => randomBytes(32).toString('base64url');

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

test('onboarding production dùng sổ cấp sẵn, giữ phiên quản trị và tách khỏi sổ HTMart', { timeout: 40000 }, async t => {
  const bin = process.env.RFID_TEST_PG_BIN;
  assert.ok(bin, 'Cần PostgreSQL 16 trong RFID_TEST_PG_BIN.');
  const dir = await mkdtemp('/tmp/rfid-prod-onboarding-');
  const cluster = join(dir, 'pg');
  const pg = { host: '127.0.0.1', port: await freePort(), user: 'postgres', password: secret() };
  const apiPort = await freePort();
  const origin = `http://127.0.0.1:${apiPort}`;
  const passwordFile = join(dir, 'pw');
  const files = { config: join(dir, 'tenants.json'), onboarding: join(dir, 'onboarding.json') };
  let started = false;
  let child;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  t.after(async () => {
    await stop();
    if (started) await exec(join(bin, 'pg_ctl'), ['-D', cluster, '-m', 'fast', '-w', 'stop']);
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(passwordFile, pg.password, { mode: 0o600 });
  await exec(join(bin, 'initdb'), ['-D', cluster, '-U', 'postgres', '--no-locale', '--encoding=UTF8',
    '--auth-local=trust', '--auth-host=scram-sha-256', '--pwfile=' + passwordFile]);
  await exec(join(bin, 'pg_ctl'), ['-D', cluster, '-l', join(dir, 'pg.log'),
    '-o', `-h 127.0.0.1 -p ${pg.port} -k ${dir}`, '-w', 'start']);
  started = true;
  const existing = { id: 'htmart-admin', password: secret() };
  const practice = { id: 'htmart', database: 'prod_htmart', user: 'app_prod_htmart', password: secret(), accounts: [
    { id: existing.id, role: 'admin', warehouseIds: ['KHO-HTMART'], passwordHash: await bamMatKhau(existing.password) },
  ] };
  await prepareCustomerDatabase(pg, practice);
  await writeFile(files.config, JSON.stringify({ tenants: [practice] }), { mode: 0o600 });
  const operator = { id: 'quan-tri-htmart', password: secret() };
  const kitCode = secret();
  const printerOnlyCode = secret();
  const scopedKitCode = secret();
  const config = { siteEnrollment: true, operator: { id: operator.id, passwordHash: await bamMatKhau(operator.password) },
    registryPassword: secret(), credentialSeed: secret(), hardwareKit: {
      codeHash: createHash('sha256').update(kitCode).digest('hex'),
      readerId: 'TC22R-01', printerId: 'ZT411R-01', printerSerial: '99J260602708',
    }, hardwareKits: [{
      codeHash: createHash('sha256').update(printerOnlyCode).digest('hex'), printerId: 'ZT411R-02', printerSerial: '99J260602709',
      tenantId: 'khach-b', warehouseId: 'KHO-TRUNG',
    }, {
      codeHash: createHash('sha256').update(scopedKitCode).digest('hex'), printerId: 'ZT411R-03', printerSerial: '99J260602710',
      tenantId: 'khach-b', warehouseId: 'KHO-TRUNG',
    }] };
  await writeFile(files.onboarding, JSON.stringify(config), { mode: 0o600 });
  await provisionProductionOnboarding(pg, config, ['prod_onboard_001', 'prod_onboard_002']);
  await provisionProductionOnboarding(pg, config, ['prod_onboard_001', 'prod_onboard_002']);

  const env = { ...process.env, RFID_ENVIRONMENT: 'production', PGHOST: pg.host, PGPORT: String(pg.port),
    RFID_API_PORT: String(apiPort), RFID_CONFIG_FILE: files.config, RFID_ONBOARDING_LOCAL_FILE: '',
    RFID_ONBOARDING_PRODUCTION_FILE: files.onboarding, RFID_DEVICE_GATEWAY: '0', RFID_PRINT_CONNECTORS: '[]',
    HTMART_PACKING_CLOUD: '1' };
  async function call(path, { token, body, status = 200, base = origin } = {}) {
    const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    const json = await response.json();
    assert([status].flat().includes(response.status), `${path} returned ${response.status} ${json.code ?? ''}`);
    return json;
  }
  async function start() {
    child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('./', import.meta.url), env,
      stdio: ['ignore', 'ignore', 'inherit'] });
    for (let i = 0; i < 60 && child.exitCode === null; i++) {
      try { if ((await fetch(origin + '/auth/me')).status === 401) return; } catch {}
      await wait(100);
    }
    throw Error('Máy chủ production thử không khởi động.');
  }
  await start();
  const platform = (await call('/onboarding/auth/login', { body: operator })).token;
  const a = { id: 'khach-a', name: 'Khách A', adminId: 'quan-tri-a' };
  const b = { id: 'khach-b', name: 'Khách B', adminId: 'quan-tri-b' };
  await call('/onboarding/customers', { status: 401 });
  const customers = await Promise.all([a, a, b].map(body => call('/onboarding/customers', { token: platform, body })));
  assert.ok(customers.every(row => row.status === 'awaiting-key'));
  assert.deepEqual(customers[0], customers[1]);
  assert.equal((await call('/onboarding/customers', { token: platform, status: 409,
    body: { id: 'khach-c', name: 'Khách C', adminId: 'quan-tri-c' } })).code, 'ONBOARDING_CAPACITY_REACHED');
  await stop();
  await start();
  assert.equal((await call('/onboarding/customers', { token: platform })).customers.length, 2);
  const viewKey = (customerId, token = platform, status = 200) =>
    call('/onboarding/keys/view', { token, body: { customerId }, status });
  assert.equal((await viewKey(a.id)).keyStatus, 'none');
  await call('/onboarding/keys/view', { body: { customerId: a.id }, status: 401 });
  await viewKey('khach-khong-ton-tai', platform, 404);
  for (const customer of [a, b]) {
    const expiresAt = new Date(Date.now() + 3600_000).toISOString();
    const { key } = await call('/onboarding/keys/issue', { token: platform, body: { customerId: customer.id, keyVersion: 0, expiresAt } });
    const pending = await viewKey(customer.id);
    assert.equal(pending.key, key);
    assert.equal(pending.keyStatus, 'available');
    assert.equal(pending.customer.keyExpiresAt, expiresAt);
    assert.equal(pending.customer.activatedAt, null);
    let activationKey = key;
    if (customer === a) {
      await stop();
      await start();
      assert.equal((await viewKey(customer.id)).key, key);
    } else {
      // Existing production records contain only the digest of a randomly issued Key.
      const legacyKey = secret();
      const registry = new postgres.Client({ ...pg, database: 'prod_onboarding' });
      await registry.connect();
      await registry.query('UPDATE onboarding_customers SET key_hash=$2 WHERE id=$1',
        [customer.id, createHash('sha256').update(legacyKey).digest('hex')]).finally(() => registry.end());
      const legacy = await viewKey(customer.id);
      assert.equal(legacy.key, null);
      assert.equal(legacy.keyStatus, 'unavailable');
      assert.equal(legacy.customer.keyExpiresAt, expiresAt);
      activationKey = legacyKey;
    }
    const password = secret();
    const claim = { customerId: customer.id, adminId: customer.adminId, password, key: activationKey };
    await call('/onboarding/activate', { body: claim });
    await call('/onboarding/activate', { body: claim, status: 401 });
    const token = (await call('/auth/login', { body: { id: customer.adminId, password } })).token;
    await viewKey(customer.id, token, 403);
    const consumed = await viewKey(customer.id);
    assert.equal(consumed.key, null);
    assert.equal(consumed.keyStatus, 'none');
    assert.ok(consumed.customer.activatedAt);
    assert.equal(consumed.customer.accessExpiresAt, expiresAt);
    assert.deepEqual((await call('/customer-directory', { token })).warehouses, []);
    await call('/customer-warehouses', { token, body: { id: 'KHO-TRUNG', name: 'Kho ' + customer.id } });
    const employee = { id: 'nv-' + customer.id, password: secret() };
    await call('/customer-staff', { token, body: { ...employee, name: 'Nhân viên', assignments: [{ warehouseId: 'KHO-TRUNG', role: 'operator' }] } });
    const staff = (await call('/auth/login', { body: employee })).token;
    await call('/customer-directory', { token: staff, status: 403 });
    assert.deepEqual((await call('/auth/me', { token: staff })).warehouseRoles, { 'KHO-TRUNG': 'operator' });
    customer.staff = staff;
    customer.token = token;
    customer.password = password;
  }
  const expiresAt = new Date(Date.now() + 7200_000).toISOString();
  const renewal = { customerId: b.id, keyVersion: 1, expiresAt };
  const firstRenewal = await call('/onboarding/keys/issue', { token: platform, body: renewal });
  const replacement = await call('/onboarding/keys/issue', { token: platform, body: { ...renewal, keyVersion: firstRenewal.keyVersion } });
  assert.notEqual(firstRenewal.key, replacement.key);
  assert.equal((await viewKey(b.id)).key, replacement.key);
  assert.ok((await viewKey(b.id)).customer.activatedAt);
  const expiryFixture = new postgres.Client({ ...pg, database: 'prod_onboarding' });
  await expiryFixture.connect();
  await expiryFixture.query("UPDATE onboarding_customers SET key_expires_at=clock_timestamp()-interval '1 hour' WHERE id=$1", [b.id])
    .finally(() => expiryFixture.end());
  const expiredKey = await viewKey(b.id);
  assert.equal(expiredKey.key, null);
  assert.equal(expiredKey.keyStatus, 'expired');
  await call('/onboarding/keys/revoke', { token: platform, body: { customerId: b.id, keyVersion: replacement.keyVersion } });
  assert.equal((await viewKey(b.id)).keyStatus, 'none');
  const peerPort = await freePort();
  const peerOrigin = `http://127.0.0.1:${peerPort}`;
  const peer = spawn(process.execPath, ['server.mjs'], { cwd: new URL('./', import.meta.url),
    env: { ...env, RFID_API_PORT: String(peerPort) }, stdio: ['ignore', 'ignore', 'inherit'] });
  async function stopPeer() {
    if (peer.exitCode !== null || peer.signalCode !== null) return;
    const exited = once(peer, 'exit');
    peer.kill();
    await exited;
  }
  try {
    let ready = false;
    for (let i = 0; i < 60 && peer.exitCode === null; i++) {
      try { ready = (await fetch(peerOrigin + '/auth/me')).status === 401; } catch {}
      if (ready) break;
      await wait(100);
    }
    assert(ready, 'Máy chủ thứ hai chưa sẵn sàng');
    assert.equal((await call('/auth/me', { token: a.token, base: peerOrigin })).role, 'admin');
    const changeRoute = '/onboarding/change-password';
    const newPassword = secret();
    const change = { id: a.adminId, currentPassword: a.password, newPassword };
    await call(changeRoute, { body: { ...change, currentPassword: secret() }, status: 401 });
    await call(changeRoute, { body: { ...change, id: operator.id, currentPassword: operator.password }, status: 401 });
    await call(changeRoute, { body: { ...change, newPassword: 'short' }, status: 400 });
    assert.equal((await call('/auth/me', { token: a.token })).role, 'admin');
    const changed = await Promise.all([origin, peerOrigin].map(base => call(changeRoute, { body: change, base, status: [200, 401] })));
    assert.deepEqual(changed.map(result => result.status ?? result.code).sort(), ['INVALID_LOGIN', 'password-changed']);
    for (const base of [origin, peerOrigin]) {
      await call('/auth/me', { token: a.token, status: 401, base });
      await call('/auth/login', { body: { id: a.adminId, password: a.password }, status: 401, base });
    }
    await call(changeRoute, { body: change, status: 401 });
    assert.equal((await call('/auth/me', { token: b.token })).role, 'admin');
    assert.deepEqual((await call('/auth/me', { token: a.staff })).warehouseRoles, { 'KHO-TRUNG': 'operator' });
    a.token = (await call('/auth/login', { body: { id: a.adminId, password: newPassword }, base: peerOrigin })).token;
    assert.deepEqual((await call('/customer-directory', { token: a.token })).warehouses.map(w => w.id), ['KHO-TRUNG']);
  } finally {
    await stopPeer();
  }
  const kit = { code: kitCode, warehouseId: 'KHO-TRUNG' };
  assert.deepEqual(await call('/customer-devices', { token: a.token }), { devices: [], canEnrollAtSite: true });
  await call('/customer-devices/claim-kit', { token: a.staff, body: kit, status: 403 });
  await call('/customer-devices/claim-kit', { token: a.token, body: { ...kit, warehouseId: 'KHO-SA' }, status: 409 });
  await call('/customer-devices/claim-kit', { token: a.token, body: { ...kit, code: secret() }, status: 400 });
  const claimed = await call('/customer-devices/claim-kit', { token: a.token, body: kit });
  assert.equal(claimed.canClaimKit, true);
  assert.equal(claimed.connector.warehouseId, 'KHO-TRUNG');
  assert.equal(claimed.connector.printerId, '99J260602708');
  assert.deepEqual(claimed.devices.map(device => device.id).sort(), ['TC22R-01', 'ZT411R-01']);
  assert.deepEqual(await call('/customer-devices/claim-kit', { token: a.token, body: kit }), claimed);
  await call('/customer-devices/claim-kit', { token: b.token, body: kit, status: 409 });
  assert.deepEqual((await call('/customer-devices', { token: b.token })).devices, []);
  const printerOnly = { code: printerOnlyCode, warehouseId: 'KHO-TRUNG' };
  await call('/customer-devices/claim-kit', { token: a.token, body: printerOnly, status: 403 });
  await call('/customer-devices/claim-kit', { token: b.token, body: { ...printerOnly, warehouseId: 'KHO-KHAC' }, status: 403 });
  const secondPrinter = await call('/customer-devices/claim-kit', { token: b.token, body: printerOnly });
  assert.deepEqual(secondPrinter.devices.map(device => device.id), ['ZT411R-02']);
  assert.equal(secondPrinter.devices[0].status, 'waiting-for-connector');
  assert.equal(secondPrinter.connector.printerId, '99J260602709');
  assert.deepEqual(await call('/customer-devices/claim-kit', { token: b.token, body: printerOnly }), secondPrinter);
  await call('/customer-devices/activate', { token: a.token, body: { deviceId: 'ZT411R-02' }, status: 404 });
  const secondTargets = await call('/warehouses/KHO-TRUNG/print-targets', { token: b.token });
  assert.deepEqual(secondTargets.printers.map(printer => printer.printerId), ['99J260602709']);
  const { code } = await call('/customer-devices/pairing', { token: a.token, body: { deviceId: 'TC22R-01' } });
  const credential = secret();
  await call('/paired-reader/redeem', { body: { code, credential } });
  await call('/customer-devices/pairing', { token: b.token, body: { deviceId: 'TC22R-01' }, status: 404 });
  const binding = await fetch(origin + '/paired-reader/ready', { headers: { authorization: 'Bearer reader.' + credential } });
  assert.equal(binding.status, 200);
  assert.equal((await binding.json()).warehouseName, 'Kho khach-a');
  await call('/customer-devices/activate', { token: a.token, body: { deviceId: 'ZT411R-01' } });
  const poll = await fetch(origin + '/print-connector/claim', { method: 'POST',
    headers: { authorization: 'Bearer ' + claimed.connector.token, 'content-type': 'application/json' },
    body: JSON.stringify({ dispatchId: 'print-check-empty' }) });
  assert.equal(poll.status, 200);
  assert.equal((await poll.json()).job, null);
  await call('/skus', { token: a.token, body: { sku: 'SKU-A', barcodes: ['SKU-A'] }, status: 201 });
  await call('/receipts', { token: a.token, body: { id: 'PN-A', warehouseId: 'KHO-TRUNG', lines: [{ sku: 'SKU-A', quantity: 1 }] }, status: 201 });
  await call('/receipts/PN-A', { token: b.token, status: 404 });
  const pairToken = 'reader.' + credential;
  const scan = { barcode: 'SKU-A', requestId: 'QR-SCAN-PROD' };
  await call('/paired-reader/receipts/PN-A/scans', { token: pairToken, body: scan });
  await call('/paired-reader/receipts/PN-A/scans', { token: pairToken, body: scan });
  assert.equal((await call('/receipts/PN-A', { token: a.token })).lines[0].scanned, 1);
  const { printers: [printer] } = await call('/warehouses/KHO-TRUNG/print-targets', { token: a.token });
  const job = { ...printer, id: 'IN-QR-A', itemId: 'CT-IN-QR-A', sku: 'SKU-A',
    barcode: '000026120708', expectedEpc: '000000000000000000000ABC' };
  await call('/print-jobs', { token: a.token, body: job });
  const dispatchId = randomUUID();
  const work = await call('/print-connector/claim', { token: claimed.connector.token, body: { dispatchId } });
  assert.equal(work.job.id, job.id);
  assert.equal(work.send, true);
  const counters = { errors: '0 00000000 00000000', warnings: '0 00000000 00000000', queued: 0,
    bufferFull: false, partialFormat: false, valid: 26, void: 5, rfidStatus: 'RFID OK' };
  await call('/print-connector/result', { token: claimed.connector.token, body: {
    jobId: job.id, dispatchId, outcome: 'printed', before: counters, after: { ...counters, valid: 27 },
  } });
  const readback = { requestId: 'QR-DOC-LAI-PROD', deviceId: 'TC22R', decoder: 'CODE128',
    barcode: job.barcode, epcs: [job.expectedEpc] };
  const assigned = await call('/paired-reader/print-jobs/IN-QR-A/verify', { token: pairToken, body: readback });
  assert.equal(assigned.status, 'assigned');
  assert.deepEqual(await call('/paired-reader/print-jobs/IN-QR-A/verify', { token: pairToken, body: readback }), assigned);
  await call('/print-jobs/IN-QR-A', { token: b.token, status: 404 });

  const incoming = '/receipts/PN-CA-THE';
  await call('/receipts', { token: a.token, status: 201, body: {
    id: 'PN-CA-THE', warehouseId: 'KHO-TRUNG', lines: [{ sku: job.sku, quantity: 1, itemIds: [job.itemId] }],
  } });
  await call('/paired-reader' + incoming + '/scans', { token: pairToken, body: { requestId: 'QR-NHAP-CT', barcode: job.barcode } });
  await call(incoming + '/submit', { token: a.token, body: {} });
  await call(incoming + '/post', { token: a.token, body: { requestId: 'QR-CHOT-NHAP-CT' } });
  await call('/customer-warehouses', { token: a.token, body: { id: 'KHO-KHAC', name: 'Kho khác' } });
  for (const [token, id, warehouseId] of [
    [a.token, 'KK-TRUNG', 'KHO-TRUNG'], [a.token, 'KK-SAI-KHO', 'KHO-KHAC'],
    [b.token, 'KK-TRUNG', 'KHO-TRUNG'], [b.token, 'KK-CHI-B', 'KHO-TRUNG'],
  ]) {
    await call('/inventory-counts', { token, status: 201, body: { id, warehouseId } });
  }
  const count = '/paired-reader/inventory-counts/KK-TRUNG';
  const emptyCount = {
    id: 'KK-TRUNG', warehouseId: 'KHO-TRUNG', status: 'open',
    expectedCount: 1, observedCount: 0, matchedCount: 0, missingCount: 1, extraCount: 0,
    unknownBarcodeCount: 0, unknownEpcCount: 0,
  };
  await call(count, { status: 401 });
  assert.deepEqual(await call(count, { token: pairToken }), emptyCount);
  await call('/paired-reader/inventory-counts/KK-SAI-KHO', { token: pairToken, status: 403 });
  await call('/paired-reader/inventory-counts/KK-CHI-B', { token: pairToken, status: 404 });
  await call('/paired-reader/inventory-counts', { token: pairToken, body: {}, status: 403 });
  const observations = { requestId: 'KK-LO-1', epcs: [job.expectedEpc, job.expectedEpc, '234567890123456789012345'] };
  await call('/paired-reader/inventory-counts/KK-SAI-KHO/observations', { token: pairToken, body: observations, status: 403 });
  const counted = { ...emptyCount, observedCount: 1, matchedCount: 1, missingCount: 0, unknownEpcCount: 1 };
  assert.deepEqual(await call(count + '/observations', { token: pairToken, body: observations }), counted);
  await stop();
  await start();
  assert.deepEqual(await call(count + '/observations', { token: pairToken, body: observations }), counted);
  await call(count + '/observations', { token: pairToken, body: { ...observations, epcs: [job.expectedEpc] }, status: 409 });
  assert.deepEqual(await call(count + '/observations', { token: pairToken, body: {
    requestId: 'KK-LO-2', barcodes: [job.barcode],
  } }), counted);
  await call(count + '/post', { token: pairToken, body: { requestId: 'KK-CHOT', reason: 'Ca thử', adjustItemIds: [] }, status: 403 });
  const onWeb = await call('/inventory-counts/KK-TRUNG', { token: a.token });
  assert.deepEqual(onWeb.matched, [job.itemId]);
  assert.equal(onWeb.observedCount, 1);
  assert.equal((await call('/inventory-counts/KK-TRUNG', { token: b.token })).observedCount, 0);
  assert.equal((await call('/inventory-counts/KK-TRUNG/post', { token: a.token, body: {
    requestId: 'KK-CHOT-WEB', reason: 'Đã đối chiếu', adjustItemIds: [],
  } })).status, 'posted');
  assert.deepEqual(await call(count + '/observations', { token: pairToken, body: observations }), { ...counted, status: 'posted' });
  await call(count + '/observations', { token: pairToken, body: { ...observations, requestId: 'KK-LO-MOI' }, status: 409 });

  const packing = '/receipts/PX-CA-THE/packing-check';
  const outbound = await call('/receipts', { token: a.token, status: 201, body: {
    id: 'PX-CA-THE', type: 'outbound', warehouseId: 'KHO-TRUNG',
    lines: [{ sku: job.sku, quantity: 1, itemIds: [job.itemId] }],
  } });
  const stockBeforePacking = await call('/warehouses/KHO-TRUNG/stock', { token: a.token });
  const check = { epcs: [job.expectedEpc, job.expectedEpc, '234567890123456789012345'] };
  await call(packing, { token: b.token, body: check, status: 404 });
  await call('/paired-reader' + packing, { token: pairToken, body: check, status: 403 });
  await call(incoming + '/packing-check', { token: a.token, body: check, status: 409 });
  const none = await call(packing, { token: a.staff, body: { epcs: [] } });
  assert.equal(none.ready, false);
  assert.deepEqual(none.lines, [{ sku: job.sku, expected: 1, matched: 0, missingItemIds: [job.itemId] }]);
  const tooMany = await call(packing, { token: a.staff, body: check });
  assert.equal(tooMany.ready, false);
  assert.equal(tooMany.readCount, 2);
  assert.deepEqual(tooMany.unexpectedEpcs, ['234567890123456789012345']);
  assert.deepEqual(tooMany.lines, [{ sku: job.sku, expected: 1, matched: 1, missingItemIds: [] }]);
  const ready = await call(packing, { token: a.staff, body: { epcs: [job.expectedEpc, job.expectedEpc] } });
  assert.equal(ready.ready, true);
  assert.equal(ready.readCount, 1);
  assert.deepEqual(await call('/receipts/PX-CA-THE', { token: a.token }), outbound);
  assert.deepEqual(await call('/warehouses/KHO-TRUNG/stock', { token: a.token }), stockBeforePacking);

  const basket = '/warehouses/KHO-TRUNG/checkout-preview';
  await call('/warehouses/KHO-KHAC/checkout-preview', { token: a.staff, body: check, status: 403 });
  await call('/paired-reader' + basket, { token: pairToken, body: check, status: 403 });
  const unknownBasket = await call(basket, { token: b.staff, body: check });
  assert.deepEqual(unknownBasket.lines, []);
  assert.equal(unknownBasket.readyForPricing, false);
  const mixedBasket = await call(basket, { token: a.staff, body: check });
  const saleLine = { sku: job.sku, quantity: 1, itemIds: [job.itemId] };
  assert.deepEqual(mixedBasket.lines, [saleLine]);
  assert.deepEqual(mixedBasket.unavailableEpcs, ['234567890123456789012345']);
  assert.equal(mixedBasket.readyForPricing, false);
  const validBasket = await call(basket, { token: a.staff, body: { epcs: [job.expectedEpc, job.expectedEpc] } });
  assert.deepEqual(validBasket, {
    warehouseId: 'KHO-TRUNG', readCount: 1, lines: [saleLine], unavailableEpcs: [], readyForPricing: true,
  });
  assert.equal((await call(basket, { token: a.staff, body: { epcs: [] } })).readyForPricing, false);
  assert.deepEqual(await call('/warehouses/KHO-TRUNG/stock', { token: a.token }), stockBeforePacking);

  const workflow = '/internal/packing-trial/receipts/PX-CA-THE';
  const warehouseId = 'KHO-TRUNG';
  await call(workflow, { status: 401 });
  await call(workflow, { token: b.staff, status: 404 });
  await call('/paired-reader' + workflow, { token: pairToken, status: 403 });
  const otherWarehouse = { id: 'nv-kho-khac', password: secret() };
  await call('/customer-warehouses', { token: a.token, body: { id: 'KHO-KHAC', name: 'Kho khác' } });
  await call('/customer-staff', { token: a.token, body: {
    ...otherWarehouse, name: 'Nhân viên kho khác', assignments: [{ warehouseId: 'KHO-KHAC', role: 'operator' }],
  } });
  const other = (await call('/auth/login', { body: otherWarehouse })).token;
  await call(workflow, { token: other, status: 403 });
  await call(workflow + '/check', { token: other, status: 403, body: { warehouseId, epcs: check.epcs } });
  assert.equal((await call(workflow, { token: a.staff })).status, 'unchecked');
  assert.equal((await call(workflow + '/check', { token: a.staff, body: { warehouseId, epcs: check.epcs } })).readId, null);
  const checkPacking = () => call(workflow + '/check', { token: a.staff, body: { warehouseId, epcs: [job.expectedEpc] } });
  const first = await checkPacking();
  assert.equal(first.ready, true);
  assert.ok(first.readId);
  await stop();
  await start();
  const confirm = readId => call(workflow + '/confirm', { token: a.staff, body: { warehouseId, readId } });
  const discardedResponse = await fetch(origin + workflow + '/confirm', {
    method: 'POST', headers: { authorization: 'Bearer ' + a.staff, 'content-type': 'application/json' },
    body: JSON.stringify({ warehouseId, readId: first.readId }), signal: AbortSignal.timeout(5000),
  });
  assert.equal(discardedResponse.status, 200);
  await discardedResponse.body.cancel();
  await stop();
  await start();
  const [saved, retry] = await Promise.all([confirm(first.readId), confirm(first.readId)]);
  assert.deepEqual(retry, saved);
  assert.equal(saved.id, first.readId);
  await call('/receipts/PX-CA-THE/scans', { token: a.staff, body: { requestId: 'PX-NHAN-EPC', barcode: job.barcode } });
  const handover = (confirmationId, status = 200) =>
    call(workflow + '/handover', { token: a.staff, status, body: { warehouseId, confirmationId } });
  assert.equal((await call(workflow, { token: a.staff })).status, 'stale');
  assert.equal((await handover(saved.id, 409)).code, 'PACKING_RECHECK_REQUIRED');
  const second = await checkPacking();
  const fresh = await confirm(second.readId);
  assert.notEqual(fresh.receiptRevision, saved.receiptRevision);
  await call(workflow + '/handover', { token: other, status: 403, body: { warehouseId, confirmationId: fresh.id } });
  const handed = await handover(fresh.id);
  assert.deepEqual(await handover(fresh.id), handed);
  assert.equal((await call(workflow, { token: a.staff })).status, 'handed-over');
  assert.deepEqual(await call('/warehouses/KHO-TRUNG/stock', { token: a.token }), stockBeforePacking);
  const registry = new postgres.Client({ ...pg, database: 'prod_onboarding' });
  await registry.connect();
  const { rows: [slot] } = await registry.query('SELECT slot_id FROM onboarding_slots WHERE customer_id=$1', [a.id])
    .finally(() => registry.end());
  const ledger = new postgres.Client({ ...pg, database: slot.slot_id });
  await ledger.connect();
  const { rows: events } = await ledger.query("SELECT body->>'kind' AS kind FROM journal WHERE path='@packing-trial' ORDER BY seq")
    .finally(() => ledger.end());
  assert.deepEqual(events.map(event => event.kind), ['read', 'confirm', 'read', 'confirm', 'handover']);

  const oldSession = (await call('/auth/login', { body: existing })).token;
  assert.deepEqual((await call('/auth/me', { token: oldSession })).warehouseIds, ['KHO-HTMART']);
  await call('/customer-directory', { token: oldSession, status: 404 });
  await call('/onboarding/auth/logout', { token: platform, body: {} });
  await call('/onboarding/customers', { token: platform, status: 401 });
  const siteRoute = '/customer-devices/enrollment';
  const redeemRoute = '/device-enrollment/redeem';
  const issueAt = (account, kind) => call(siteRoute, { token: account.token, body: { kind, warehouseId: 'KHO-TRUNG' } });
  await call(siteRoute, { token: a.staff, body: { kind: 'printer', warehouseId: 'KHO-TRUNG' }, status: 403 });
  await call(siteRoute, { token: a.token, body: { kind: 'printer', warehouseId: 'KHO-SAI' }, status: 409 });
  const printCode = await issueAt(a, 'printer');
  const printSetup = { code: printCode.code, credential: secret(), hardwareId: 'NEWZT411R1', model: 'ZT411R', dpi: 203 };
  await call(redeemRoute, { body: { ...printSetup, dpi: 600 }, status: 400 });
  await call(redeemRoute, { body: { ...printSetup, hardwareId: '99J260602708' }, status: 409 });
  const [freshPrinter, secondReply] = await Promise.all([call(redeemRoute, { body: printSetup }), call(redeemRoute, { body: printSetup })]);
  assert.deepEqual(secondReply, freshPrinter);
  assert.equal(freshPrinter.customerId, a.id);
  assert.equal(freshPrinter.warehouseId, 'KHO-TRUNG');
  assert.deepEqual(await call(redeemRoute, { body: printSetup }), freshPrinter);
  await call(redeemRoute, { body: { ...printSetup, credential: secret() }, status: 401 });
  const otherPrinterCode = await issueAt(b, 'printer');
  await call(redeemRoute, { body: { ...printSetup, code: otherPrinterCode.code }, status: 409 });
  assert.equal((await call('/print-connector/claim', { token: freshPrinter.token, body: { dispatchId: 'SITE-PRINT-PING' } })).job, null);

  const fixed = await issueAt(a, 'fx9600');
  const fixedSetup = { code: fixed.code, credential: secret(), model: 'FX9600', hardwareId: '001570cd3b0d', fingerprint: 'a'.repeat(64) };
  const newFixed = await call(redeemRoute, { body: fixedSetup });
  assert.equal(newFixed.kind, 'fx9600');
  assert.equal(newFixed.token, undefined);
  await call(redeemRoute, { body: { ...fixedSetup, fingerprint: 'b'.repeat(64) }, status: 401 });
  assert.equal((await call('/customer-devices', { token: a.token })).devices.find(device => device.id === newFixed.deviceId).status, 'registered');
  assert.equal((await call('/customer-devices', { token: b.token })).devices.some(device => device.id === newFixed.deviceId), false);

  const newQr = await issueAt(a, 'tc22r');
  const newPairedSecret = secret();
  const atSite = await call('/paired-reader/redeem', { body: { code: newQr.code, credential: newPairedSecret } });
  assert.equal(atSite.deviceId, newQr.deviceId);
  assert.equal(atSite.warehouseId, 'KHO-TRUNG');
  const activeHandheld = await call('/paired-reader/ready', { token: 'reader.' + newPairedSecret });
  assert.equal(activeHandheld.deviceId, newQr.deviceId);
  await call('/customer-devices/revoke', { token: a.token, body: { deviceId: newQr.deviceId } });
  await call('/paired-reader/ready', { token: 'reader.' + newPairedSecret, status: 401 });

  const unclaimedKit = new postgres.Client({ ...pg, database: 'prod_onboarding' });
  await unclaimedKit.connect();
  const released = await unclaimedKit.query('DELETE FROM onboarding_hardware_kits WHERE id=$1', ['TC22R-01'])
    .finally(() => unclaimedKit.end());
  assert.equal(released.rowCount, 1);
  const unclaimedCode = await issueAt(a, 'printer');
  const ownPrinter = await call(redeemRoute, { body: { ...printSetup, code: unclaimedCode.code, hardwareId: '99J260602708' } });
  assert.equal(ownPrinter.customerId, a.id);
  assert.equal(ownPrinter.warehouseId, 'KHO-TRUNG');
  await call('/customer-devices/claim-kit', { token: b.token, body: kit, status: 409 });
  const anotherCode = await issueAt(b, 'printer');
  await call(redeemRoute, { body: { ...printSetup, code: anotherCode.code, hardwareId: ownPrinter.printerId }, status: 409 });
  const otherWarehouseCode = await call(siteRoute, { token: a.token, body: { kind: 'printer', warehouseId: 'KHO-KHAC' } });
  await call(redeemRoute, { body: { ...printSetup, code: otherWarehouseCode.code, hardwareId: ownPrinter.printerId }, status: 409 });

  const scopedSerial = '99J260602710';
  const wrongOwnerCode = await issueAt(a, 'printer');
  await call(redeemRoute, { body: { ...printSetup, code: wrongOwnerCode.code, hardwareId: scopedSerial }, status: 409 });
  const scopedCode = await issueAt(b, 'printer');
  const [siteResult, kitResult] = await Promise.all([
    call(redeemRoute, { body: { ...printSetup, code: scopedCode.code, hardwareId: scopedSerial }, status: [200, 409] }),
    call('/customer-devices/claim-kit', { token: b.token, body: { ...kit, code: scopedKitCode }, status: [200, 409] }),
  ]);
  assert.equal([siteResult, kitResult].filter(result => result.code === 'SITE_DEVICE_ALREADY_REGISTERED').length, 1);
  const scopedDevices = (await call('/customer-devices', { token: b.token })).devices.filter(device => device.printerId === scopedSerial);
  assert.equal(scopedDevices.length, 1);

  env.HTMART_PACKING_CUSTOMER = 'khach-b';
  await stop();
  await start();
  await call(workflow, { token: a.staff, status: 404 });
  assert.deepEqual(await call('/warehouses/KHO-TRUNG/stock', { token: a.token }), stockBeforePacking);

  const companyReader = await issueAt(a, 'tc22r');
  const transferCredential = secret();
  await call('/paired-reader/redeem', { body: { code: companyReader.code, credential: transferCredential } });
  const transferReader = 'reader.' + transferCredential;
  const transfer = '/receipts/PDC-CA-THE';
  await call('/receipts', { token: a.token, status: 201, body: {
    id: 'PDC-CA-THE', type: 'transfer', warehouseId: 'KHO-TRUNG', destinationWarehouseId: 'KHO-KHAC', lines: [saleLine],
  } });
  const epcScan = { epc: job.expectedEpc, requestId: 'CHUYEN-RFID' };
  await call('/paired-reader' + transfer + '/scans', { token: transferReader, body: epcScan, status: 403 });
  await call(transfer + '/receipt-work', { token: a.staff, body: {}, status: 403 });
  const receiptWork = await call(transfer + '/receipt-work', { token: a.token, body: {} });
  const openWork = '/paired-reader/receipt-work';
  await call(openWork, { token: a.token, body: { code: receiptWork.code }, status: 401 });
  const otherSite = await call(siteRoute, { token: b.token, body: { kind: 'tc22r' } });
  const otherCredential = secret();
  const otherBinding = await call('/paired-reader/redeem', { body: { code: otherSite.code, credential: otherCredential } });
  assert.equal(otherBinding.customerId, b.id);
  await call(openWork, { token: 'reader.' + otherCredential, body: { code: receiptWork.code }, status: 403 });
  const opened = await call(openWork, { token: transferReader, body: { code: receiptWork.code } });
  assert.equal(opened.warehouseId, 'KHO-TRUNG');
  assert.equal(opened.destinationWarehouseId, 'KHO-KHAC');
  const sameCompanyQr = await call(siteRoute, { token: a.token, body: { kind: 'tc22r' } });
  const sameCompanyCredential = secret();
  await call('/paired-reader/redeem', { body: { code: sameCompanyQr.code, credential: sameCompanyCredential } });
  await call(openWork, { token: 'reader.' + sameCompanyCredential, body: { code: receiptWork.code }, status: 403 });
  const transferScan = '/paired-reader' + transfer + '/scans';
  const delegatedScan = { ...epcScan, workCode: receiptWork.code };
  await call('/paired-reader/receipts/PX-CA-THE/scans', { token: transferReader, body: delegatedScan, status: 403 });
  await call('/paired-reader' + transfer + '/post', { token: transferReader, body: delegatedScan, status: 403 });
  const assignmentPath = '/customer-staff/assignments';
  const originalOperator = (await call('/customer-directory', { token: a.token })).staff.find(row => row.id === 'nv-' + a.id);
  const operatorWithBoth = await call(assignmentPath, { token: a.token, body: {
    ...originalOperator, assignments: [...originalOperator.assignments, { warehouseId: 'KHO-KHAC', role: 'operator' }],
  } });
  const operatorWork = await call(transfer + '/receipt-work', { token: a.staff, body: {} });
  await call(openWork, { token: transferReader, body: { code: operatorWork.code } });
  await call(assignmentPath, { token: a.token, body: { ...operatorWithBoth, assignments: originalOperator.assignments } });
  await call(transferScan, { token: transferReader, body: { ...epcScan, workCode: operatorWork.code }, status: 403 });
  assert.equal((await call(transferScan, { token: transferReader, body: delegatedScan })).scanned, 1);
  await stop();
  await start();
  assert.equal((await call(transferScan, { token: transferReader, body: delegatedScan })).scanned, 1);
  assert.equal((await call(transferScan, { token: transferReader,
    body: { barcode: job.barcode, requestId: 'CHUYEN-MA-VACH', workCode: receiptWork.code } })).scanned, 1);
  assert.deepEqual(await call('/warehouses/KHO-TRUNG/stock', { token: a.token }), stockBeforePacking);
  await call(transfer + '/submit', { token: a.token, body: {} });
  await call(transfer + '/post', { token: a.token, body: { requestId: 'CHOT-PDC-CA-THE' } });
  for (const [warehouse, quantity] of [['KHO-TRUNG', -1], ['KHO-KHAC', 1]]) {
    const stock = await call(`/warehouses/${warehouse}/stock`, { token: a.token });
    assert.deepEqual(stock.movements.filter(row => row.receiptId === 'PDC-CA-THE').map(row => [row.sku, row.quantity]),
      [[job.sku, quantity]]);
  }
  const destination = await call(`/warehouses/KHO-KHAC/reports/stock-by-item?sku=${job.sku}`, { token: a.token });
  assert.equal(destination.rows[0].items[0].itemId, job.itemId);
  const written = new postgres.Client({ ...pg, database: slot.slot_id });
  await written.connect();
  const { rows: [event] } = await written.query("SELECT body FROM journal WHERE path='@authorized' AND body->'audit'->>'requestId'=$1 ORDER BY seq LIMIT 1", [epcScan.requestId])
    .finally(() => written.end());
  assert.equal(event.body.body.barcode, job.barcode);
  assert.equal(event.body.body.epc, job.expectedEpc);
  assert.equal(event.body.body.workCode, undefined);
  assert.equal(event.body.audit.onBehalfOf, a.adminId);
});
