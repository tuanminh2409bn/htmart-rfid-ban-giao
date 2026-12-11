import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { createServer } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';
import { bamMatKhau } from '../poc/tai-khoan.mjs';
import { dichMtlsFx9600 } from '../poc/fx9600-cau-noi-thu.mjs';
import { moDiemThuIoT } from '../poc/fx9600-iot-https.mjs';
import { customerDirectoryApi, onboardingApi } from '../web/src/lib/api.ts';
import { localOnboarding } from './onboarding.local.mjs';

const run = promisify(execFile);
const cloud = new URL('./', import.meta.url);
const web = new URL('../web/', import.meta.url);
const randomSecret = () => randomBytes(32).toString('base64url');

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

async function fixtureCertificates(dir) {
  const caFile = join(dir, 'ca.pem');
  const caKey = join(dir, 'ca.key');
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', caKey, '-out', caFile,
    '-days', '1', '-subj', '/CN=HTMart local test CA']);
  async function issue(name, serial, extensions) {
    const keyFile = join(dir, name + '.key');
    const certFile = join(dir, name + '.pem');
    const extFile = join(dir, name + '.ext');
    const csrFile = join(dir, name + '.csr');
    await writeFile(extFile, extensions + '\n');
    await run('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', csrFile, '-subj', '/CN=' + name]);
    await run('openssl', ['x509', '-req', '-in', csrFile, '-CA', caFile, '-CAkey', caKey, '-set_serial', String(serial),
      '-days', '1', '-out', certFile, '-extfile', extFile]);
    const cert = await readFile(certFile);
    return { certFile, keyFile, cert, key: await readFile(keyFile),
      fingerprint: new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase() };
  }
  const [server, handheld, fixed, unassigned] = await Promise.all([
    issue('reader-gateway', 101, 'extendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1'),
    issue('tc22r-test', 102, 'extendedKeyUsage=clientAuth'),
    issue('fx9600-test', 103, 'extendedKeyUsage=clientAuth'),
    issue('unassigned-test', 104, 'extendedKeyUsage=clientAuth'),
  ]);
  return { caFile, ca: await readFile(caFile), server, handheld, fixed, unassigned };
}

function callTls(origin, path, ca, credentials = {}, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = httpsRequest(new URL(path, origin), { ca, cert: credentials.cert, key: credentials.key,
      method: data ? 'POST' : 'GET', signal: AbortSignal.timeout(5000),
      headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
    req.once('error', reject);
    req.end(data);
  });
}

test('luồng thử từ chối production, gateway thiết bị và PostgreSQL ngoài loopback', () => {
  const local = { environment: 'test', host: '127.0.0.1', port: 55432, configuredDatabases: [] };
  for (const change of [{ environment: 'production' }, { deviceGateway: true }, { host: '10.0.0.1' },
    { configuredDatabases: ['test_onboard_khach'] }]) {
    assert.throws(() => localOnboarding({}, { ...local, ...change }), /PostgreSQL cục bộ trên loopback/);
  }
});

test('qua proxy Next.js, HTMart cấp hai khách và tách dữ liệu, Key, phiên, quyền PostgreSQL', { timeout: 60000 }, async t => {
  const bin = process.env.RFID_TEST_PG_BIN;
  assert.ok(bin, 'Đặt RFID_TEST_PG_BIN tới thư mục có initdb và pg_ctl của PostgreSQL 16.');
  const temp = await mkdtemp('/tmp/rfid-onboarding-');
  const data = join(temp, 'db');
  const passwordFile = join(temp, 'password');
  const fixtureFile = join(temp, 'tenants.json');
  const onboardingFile = join(temp, 'onboarding.json');
  const pgPort = await freePort();
  const apiPort = await freePort();
  const readerPort = await freePort();
  const readerOrigin = `https://127.0.0.1:${readerPort}`;
  const origin = `http://127.0.0.1:${apiPort}`;
  const provisionerPassword = randomSecret();
  const registryPassword = randomSecret();
  const credentialSeed = randomSecret();
  const deviceSecret = randomSecret();
  const printer = { id: 'zebra-thu-a', tenantId: 'gia-lap-a', warehouseId: 'KHO-TRUNG', printerId: 'ZEBRATHUA',
    tokenHash: createHash('sha256').update(deviceSecret).digest('hex') };
  const postgres = { host: '127.0.0.1', port: pgPort, user: 'postgres', password: provisionerPassword };
  const appEnv = { ...process.env, NODE_ENV: 'test', RFID_ENVIRONMENT: 'test', PGHOST: postgres.host, PGPORT: String(pgPort),
    RFID_API_PORT: String(apiPort), RFID_CONFIG_FILE: fixtureFile, RFID_ONBOARDING_LOCAL_FILE: onboardingFile,
    RFID_DEVICE_GATEWAY: '0', RFID_PRINT_CONNECTORS: '[]', NEXT_TELEMETRY_DISABLED: '1' };
  let postgresStarted = false;
  let backend;
  let next;

  async function stop(child) {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
  t.after(async () => {
    await Promise.all([stop(next), stop(backend)]);
    try {
      if (postgresStarted) await run(join(bin, 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop']);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
  const tls = await fixtureCertificates(temp);
  const handheld = { id: 'TC22R-THU-A', kind: 'tc22r', tenantId: 'gia-lap-a', warehouseId: 'KHO-TRUNG', fingerprint: tls.handheld.fingerprint };
  const paired = { id: 'TC22R-QR-A', kind: 'tc22r', tenantId: 'gia-lap-a', warehouseId: 'KHO-TRUNG', pairing: 'qr' };
  const fixed = { id: 'FX9600-THU-A', kind: 'fx9600', tenantId: 'gia-lap-a', warehouseId: 'KHO-XEM', fingerprint: tls.fixed.fingerprint };

  await writeFile(passwordFile, provisionerPassword, { mode: 0o600 });
  await run(join(bin, 'initdb'), ['-D', data, '-U', 'postgres', '--no-locale', '--encoding=UTF8',
    '--auth-local=trust', '--auth-host=scram-sha-256', '--pwfile=' + passwordFile]);
  await run(join(bin, 'pg_ctl'), ['-D', data, '-l', join(temp, 'postgres.log'),
    '-o', `-h 127.0.0.1 -p ${pgPort} -k ${temp}`, '-w', 'start']);
  postgresStarted = true;

  const platform = { id: 'quan-tri-htmart-thu', password: randomSecret() };
  const practiceAdmin = { id: 'htmart-admin', password: randomSecret() };
  const practiceStaff = { id: 'htmart-nv-kho', password: randomSecret() };
  const operator = { id: platform.id, passwordHash: await bamMatKhau(platform.password) };
  const practice = { id: 'htmart', database: 'test_practice', user: 'app_test_practice', password: randomSecret(), accounts: [] };
  for (const [user, role] of [[practiceAdmin, 'admin'], [practiceStaff, 'operator']]) {
    practice.accounts.push({ id: user.id, role, warehouseIds: ['KHO-HTMART'], passwordHash: await bamMatKhau(user.password) });
  }
  await writeFile(fixtureFile, JSON.stringify({ tenants: [practice] }), { mode: 0o600 });
  await run(process.execPath, ['provision.mjs'], { cwd: cloud, env: { ...appEnv, RFID_ADMIN_FILE: passwordFile } });

  async function connect(options, fn) {
    const client = new pg.Client({ ...postgres, ...options });
    await client.connect();
    try { return await fn(client); } finally { await client.end(); }
  }
  const registry = fn => connect({ database: 'htmart_onboarding_local' }, fn);
  await connect({ database: 'postgres' }, async db => {
    await db.query(`CREATE ROLE onboarding_local_web LOGIN PASSWORD ${pg.escapeLiteral(registryPassword)}`);
    await db.query('CREATE DATABASE htmart_onboarding_local');
    await db.query('REVOKE CONNECT ON DATABASE htmart_onboarding_local, postgres, template1 FROM PUBLIC');
    await db.query('GRANT CONNECT ON DATABASE htmart_onboarding_local TO onboarding_local_web');
  });
  await registry(async db => {
    await db.query(await readFile(new URL('onboarding.local.sql', cloud), 'utf8'));
    await db.query(await readFile(new URL('onboarding-license.local.sql', cloud), 'utf8'));
    await db.query(await readFile(new URL('onboarding-directory.local.sql', cloud), 'utf8'));
    await db.query(await readFile(new URL('onboarding-readers.local.sql', cloud), 'utf8'));
    await db.query(await readFile(new URL('onboarding-pairing.local.sql', cloud), 'utf8'));
  });

  async function startBackend(password) {
    await writeFile(onboardingFile, JSON.stringify({ operator, registryPassword, provisionerPassword: password, credentialSeed,
      printers: [printer], readers: [handheld, fixed, paired], readerTls: { port: readerPort, caFile: tls.caFile,
        certFile: tls.server.certFile, keyFile: tls.server.keyFile } }), { mode: 0o600 });
    backend = spawn(process.execPath, ['server.mjs'], { cwd: cloud, env: appEnv, stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    backend.stderr.on('data', chunk => { errors += chunk; });
    for (let attempt = 0; attempt < 120 && backend.exitCode === null; attempt++) {
      try {
        if ((await fetch(origin + '/auth/me', { signal: AbortSignal.timeout(500) })).status === 401) return;
      } catch { /* the loopback server is still starting */ }
      await wait(50);
    }
    throw Error('Backend không khởi động được. ' + errors);
  }

  // Fail provisioning once, after the registry has reserved the customer's identity.
  await startBackend(randomSecret());
  next = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '0'], {
    cwd: web, env: { ...appEnv, HTMART_API_ORIGIN: origin, HTMART_ONBOARDING_LOCAL: '1' }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const proxy = await new Promise((resolve, reject) => {
    let output = '';
    next.once('exit', code => reject(Error(`Next.js dừng với mã ${code}. Chạy npm run build trong web trước.`)));
    next.stdout.on('data', chunk => {
      output += chunk;
      const url = /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
      if (url && output.includes('Ready in')) resolve(url + '/api/backend');
    });
  });
  const fetchHttp = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input, options) => {
    const url = typeof input === 'string' && input.startsWith('/api/backend/') ? new URL(input, proxy) : input;
    return fetchHttp(url, options);
  });
  function api(token) {
    return async (path, body, expected = 200) => {
      const response = await fetch(proxy + path, { method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(9000) });
      const json = await response.json();
      assert.equal(response.status, expected, `${path} ${json.code ?? ''}`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return json;
    };
  }
  for (const [path, heading] of [['/admin', 'Quản lý khách hàng'], ['/onboarding/customers', null],
    ['/', 'kích hoạt tài khoản/đổi mật khẩu'], ['/onboarding/activate?change=1', 'Đổi mật khẩu'],
    ['/onboarding/activate?renew=1', 'Gia hạn quyền sử dụng'],
    ['/onboarding/warehouse-staff', 'Đăng nhập bằng tài khoản quản trị công ty'],
    ['/preview/onboarding', null], ['/preview/onboarding/warehouse-staff', null]]) {
    const response = await fetch(new URL(path, proxy));
    assert.equal(response.status, heading ? 200 : 404);
    if (heading) assert.ok((await response.text()).includes(heading));
  }
  const publicApi = api();
  const customers = '/onboarding/customers';
  const issue = '/onboarding/keys/issue';
  const revoke = '/onboarding/keys/revoke';
  const login = '/auth/login';
  const activation = '/onboarding/activate';
  const a = { id: 'gia-lap-a', name: 'Khách giả A', adminId: 'quan-tri-a' };
  const b = { id: 'gia-lap-b', name: 'Khách giả B', adminId: 'quan-tri-b' };
  const aLogin = { id: a.adminId, password: randomSecret() };
  const bLogin = { id: b.adminId, password: randomSecret() };
  const expiresAt = new Date(Date.now() + 6 * 3600_000).toISOString();
  const connector = api(`print.${printer.id}.${deviceSecret}`);

  await publicApi(customers, undefined, 401);
  const platformSession = await onboardingApi.login(platform);
  assert.deepEqual(platformSession.account, { id: platform.id, role: 'htmart-manager' });
  let manager = api(platformSession.token);
  await manager('/auth/me', undefined, 401);
  await publicApi(login, platform, 401);
  await manager(customers, a, 503);
  assert.equal((await manager(customers)).customers[0].status, 'preparing');
  await manager(issue, { customerId: a.id, keyVersion: 0, expiresAt }, 409);

  await stop(backend);
  await startBackend(provisionerPassword);
  const onUnauthorized = t.mock.fn();
  await assert.rejects(onboardingApi.listCustomers(platformSession.token, { onUnauthorized }), { status: 401, code: 'AUTH_REQUIRED' });
  assert.equal(onUnauthorized.mock.callCount(), 1);
  const { token: managerToken } = await onboardingApi.login(platform);
  manager = api(managerToken);
  const [aReady, aRepeated] = await Promise.all([onboardingApi.createCustomer(managerToken, a), onboardingApi.createCustomer(managerToken, a)]);
  assert.equal(aReady.status, 'awaiting-key');
  assert.deepEqual(aReady, aRepeated);
  const bReady = await manager(customers, b);
  assert.equal(bReady.status, 'awaiting-key');
  await manager(customers, { ...a, name: 'Tên khách xung đột' }, 409);
  await manager(customers, { ...b, id: 'trung-tai-khoan', adminId: a.adminId }, 409);
  await manager(customers, { ...b, id: 'trung-thuc-hanh', adminId: practiceAdmin.id }, 400);
  await publicApi(login, aLogin, 401);

  await manager(issue, { customerId: a.id, keyVersion: 0, expiresAt: '2000-01-01T00:00:00.000Z' }, 400);
  const firstA = await onboardingApi.issueKey(managerToken, { customerId: a.id, keyVersion: 0, expiresAt });
  const firstB = await manager(issue, { customerId: b.id, keyVersion: 0, expiresAt });
  assert.equal(firstA.keyExpiresAt, expiresAt);
  const claimA = { customerId: a.id, adminId: a.adminId, password: aLogin.password };
  const claimB = { customerId: b.id, adminId: b.adminId, password: bLogin.password };
  await publicApi(activation, { ...claimB, key: firstA.key }, 401);
  await publicApi(activation, { ...claimA, adminId: b.adminId, key: firstA.key }, 401);
  const secondA = await manager(issue, { customerId: a.id, keyVersion: firstA.keyVersion, expiresAt });
  await manager(issue, { customerId: a.id, keyVersion: firstA.keyVersion, expiresAt }, 409);
  await publicApi(activation, { ...claimA, key: firstA.key }, 401);
  const revoked = await onboardingApi.revokeKey(managerToken, { customerId: a.id, keyVersion: secondA.keyVersion });
  assert.equal(revoked.status, 'awaiting-key');
  await publicApi(activation, { ...claimA, key: secondA.key }, 401);
  await registry(db => db.query("UPDATE onboarding_customers SET key_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [b.id]));
  assert.equal((await manager(customers)).customers.find(row => row.id === b.id).status, 'key-expired');
  await publicApi(activation, { ...claimB, key: firstB.key }, 401);
  const finalA = await manager(issue, { customerId: a.id, keyVersion: revoked.keyVersion, expiresAt });
  const finalB = await manager(issue, { customerId: b.id, keyVersion: firstB.keyVersion, expiresAt });
  const attempts = await Promise.all(Array.from({ length: 2 }, () => fetch(proxy + activation, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...claimA, key: finalA.key }), signal: AbortSignal.timeout(9000),
  })));
  assert.deepEqual(attempts.map(result => result.status).sort(), [200, 401]);
  for (const result of attempts) await result.json();
  assert.deepEqual(await onboardingApi.activate({ ...claimB, key: finalB.key }), { status: 'active' });
  await publicApi(activation, { ...claimB, key: finalB.key }, 401);
  await manager(revoke, { customerId: a.id, keyVersion: finalA.keyVersion }, 409);
  const list = await onboardingApi.listCustomers(managerToken);
  assert.deepEqual(list.customers.map(row => row.status), ['active', 'active']);
  assert.ok(list.customers.every(row => row.accessExpiresAt === expiresAt));
  assert.ok(list.customers.every(row => row.key === undefined && row.key_hash === undefined && row.password_hash === undefined));

  const [aSession, bSession, practiceAdminSession, practiceStaffSession] = await Promise.all(
    [aLogin, bLogin, practiceAdmin, practiceStaff].map(user => publicApi(login, user)));
  const clientA = api(aSession.token);
  const clientB = api(bSession.token);
  for (const token of [aSession.token, bSession.token, practiceAdminSession.token, practiceStaffSession.token]) {
    await api(token)(customers, undefined, 403);
    await api(token)(issue, { customerId: a.id, keyVersion: finalA.keyVersion, expiresAt }, 403);
  }
  await assert.rejects(onboardingApi.listCustomers(practiceAdminSession.token, { onUnauthorized }), { status: 403, code: 'FORBIDDEN' });
  assert.equal(onUnauthorized.mock.callCount(), 1);
  assert.deepEqual((await api(practiceAdminSession.token)('/warehouses')).warehouses, [{ id: 'KHO-HTMART' }]);
  assert.equal((await api(practiceStaffSession.token)('/auth/me')).role, 'operator');
  await api(practiceStaffSession.token)('/audit-log', undefined, 403);

  assert.deepEqual(await onboardingApi.listCustomerDevices(bSession.token), { devices: [] });
  assert.equal((await onboardingApi.listCustomerDevices(aSession.token)).devices[0].status, 'available');
  await clientB('/customer-devices/activate', { deviceId: printer.id }, 404);
  const claimPath = '/print-connector/claim';
  await connector(claimPath, { dispatchId: randomUUID() }, 401);
  const linked = await onboardingApi.activateCustomerDevice(aSession.token, printer.id);
  assert.equal(linked.status, 'waiting-for-connector');
  assert.deepEqual(await onboardingApi.activateCustomerDevice(aSession.token, printer.id), linked);
  await api(`print.${printer.id}.${randomSecret()}`)(claimPath, { dispatchId: randomUUID() }, 401);
  assert.deepEqual(await connector(claimPath, { dispatchId: randomUUID() }), { job: null, send: false });
  assert.equal((await onboardingApi.listCustomerDevices(aSession.token)).devices[0].status, 'connector-online');
  const targets = await clientA(`/warehouses/${printer.warehouseId}/print-targets`);
  assert.deepEqual(targets.printers.map(target => target.printerId), [printer.printerId]);
  await manager(issue, { customerId: a.id, keyVersion: finalA.keyVersion, expiresAt }, 409);
  await assert.rejects(callTls(readerOrigin, '/ready', tls.ca));
  assert.equal((await callTls(readerOrigin, '/ready', tls.ca, tls.unassigned)).status, 401);
  const pendingHandheld = await callTls(readerOrigin, '/ready', tls.ca, tls.handheld);
  assert.equal(pendingHandheld.status, 409);
  assert.equal(pendingHandheld.headers['x-htmart-enrollment'], 'pending');
  assert.equal((await callTls(readerOrigin, '/receipts/PN-TRUNG/scans', tls.ca, tls.handheld, {})).status, 401);
  await clientB('/customer-devices/activate', { deviceId: handheld.id }, 404);
  assert.equal((await onboardingApi.activateCustomerDevice(aSession.token, handheld.id)).status, 'waiting-for-device');
  assert.equal((await callTls(readerOrigin, '/ready', tls.ca, tls.handheld)).status, 204);
  await assert.rejects(onboardingApi.activateCustomerDevice(aSession.token, fixed.id), { status: 409, code: 'DEVICE_WAREHOUSE_REQUIRED' });

  const sku = 'SKU-TRUNG';
  const warehouse = 'KHO-TRUNG';
  const input = { id: 'PN-TRUNG', warehouseId: warehouse, lines: [{ sku, quantity: 1 }] };
  for (const [buyer, other, account, ownReceipt] of [[clientA, clientB, aLogin, 'PN-RIENG-A'], [clientB, clientA, bLogin, 'PN-RIENG-B']]) {
    assert.equal((await buyer('/auth/me')).id, account.id);
    await buyer('/skus', { sku, barcodes: [sku] }, 201);
    await buyer('/receipts', input, 201);
    await buyer('/receipts', { ...input, id: ownReceipt }, 201);
    await other('/receipts/' + ownReceipt, undefined, 404);
    await other('/receipts/' + ownReceipt + '/scans', { requestId: 'KHAC-KHACH', barcode: sku }, 404);
  }
  const receiptPath = '/receipts/' + input.id;
  await clientA(receiptPath + '/scans', { requestId: 'QUET-THU', barcode: sku });
  await clientA(receiptPath + '/submit', {});
  await clientA(receiptPath + '/post', { requestId: 'CHOT-THU' });
  assert.equal((await clientB(receiptPath)).lines[0].scanned, 0);
  for (const [buyer, quantity] of [[clientA, 1], [clientB, 0]]) {
    const stock = await buyer(`/warehouses/${warehouse}/stock`);
    const report = await buyer(`/warehouses/${warehouse}/reports/stock-movements?sku=${sku}`);
    assert.equal(stock.movements.filter(row => row.receiptId === input.id).length, quantity);
    assert.equal(report.rows.find(row => row.sku === sku)?.closing ?? 0, quantity);
  }

  const viewWarehouse = { id: 'KHO-XEM', name: 'Kho danh mục khách A' };
  const privateWarehouse = { id: 'KHO-RIENG', name: 'Kho riêng khách A' };
  const staffLogin = { id: 'nv-a-tu-quan', password: randomSecret() };
  await assert.rejects(customerDirectoryApi.list(practiceStaffSession.token), { status: 404 });
  const firstWarehouse = await customerDirectoryApi.createWarehouse(aSession.token, viewWarehouse);
  assert.deepEqual(firstWarehouse, viewWarehouse);
  assert.deepEqual(await customerDirectoryApi.createWarehouse(aSession.token, viewWarehouse), firstWarehouse);
  await assert.rejects(customerDirectoryApi.createWarehouse(aSession.token, { ...viewWarehouse, name: 'Kho trùng' }),
    { status: 409, code: 'WAREHOUSE_ID_IN_USE' });
  await customerDirectoryApi.createWarehouse(aSession.token, privateWarehouse);
  await customerDirectoryApi.createWarehouse(bSession.token, { ...viewWarehouse, name: 'Kho cùng mã khách B' });
  const assignments = [{ warehouseId: warehouse, role: 'manager' }, { warehouseId: viewWarehouse.id, role: 'viewer' }];
  await assert.rejects(customerDirectoryApi.createStaff(aSession.token, { ...staffLogin, name: 'Người thử',
    assignments: [{ warehouseId: warehouse, role: 'admin' }] }), { status: 400, code: 'INVALID_WAREHOUSE_ASSIGNMENTS' });
  const staff = await customerDirectoryApi.createStaff(aSession.token, { ...staffLogin, name: 'Người thử', assignments });
  assert.deepEqual(staff, { id: staffLogin.id, name: 'Người thử', assignments, version: 0 });
  await assert.rejects(customerDirectoryApi.createStaff(bSession.token, { ...staffLogin, name: 'Người khác',
    assignments: [{ warehouseId: viewWarehouse.id, role: 'viewer' }] }), { status: 409, code: 'STAFF_ID_IN_USE' });
  await manager(customers, { ...a, id: 'trung-nhan-vien', adminId: staff.id }, 409);
  const secondDirectory = await customerDirectoryApi.list(bSession.token);
  assert.deepEqual(secondDirectory.staff, []);
  assert.ok(secondDirectory.warehouses.some(wh => wh.id === viewWarehouse.id && wh.name === 'Kho cùng mã khách B'));
  assert.ok(secondDirectory.warehouses.every(wh => wh.id !== privateWarehouse.id));

  const staffSession = await publicApi(login, staffLogin);
  const staffApi = api(staffSession.token);
  const profile = await staffApi('/auth/me');
  assert.deepEqual(profile.warehouseRoles, { [warehouse]: 'manager', [viewWarehouse.id]: 'viewer' });
  assert.deepEqual((await staffApi('/warehouses')).warehouses, [{ id: warehouse }, { id: viewWarehouse.id }]);
  await assert.rejects(customerDirectoryApi.createWarehouse(staffSession.token, { id: 'KHO-GIA', name: 'Kho vượt quyền' }),
    { status: 403 });
  await assert.rejects(customerDirectoryApi.updateAssignments(bSession.token, { id: staff.id, version: staff.version, assignments: [] }),
    { status: 404, code: 'STAFF_NOT_FOUND' });
  const sameIdA = { id: 'PN-PQ-A', warehouseId: warehouse, lines: [{ sku, quantity: 1 }] };
  const sameIdView = { ...sameIdA, id: 'PN-PQ-XEM', warehouseId: viewWarehouse.id };
  const separateReceipt = { ...sameIdA, id: 'PN-PQ-RIENG', warehouseId: privateWarehouse.id };
  await staffApi('/receipts', sameIdA, 201);
  await staffApi('/receipts', sameIdView, 403);
  await clientA('/receipts', sameIdView, 201);
  await clientA('/receipts', separateReceipt, 201);
  const scanInput = { requestId: 'DOC-TC22R-THU', barcode: sku };
  assert.equal((await callTls(readerOrigin, `/receipts/${sameIdView.id}/scans`, tls.ca, tls.handheld, scanInput)).status, 403);
  assert.equal((await callTls(readerOrigin, '/receipts/PN-RIENG-A/post', tls.ca, tls.handheld, scanInput)).status, 403);
  assert.equal((await callTls(readerOrigin, '/receipts/PN-RIENG-A/scans', tls.ca, tls.handheld, scanInput)).status, 200);
  assert.equal((await clientA('/receipts/PN-RIENG-A')).lines[0].scanned, 1);
  assert.equal((await clientB('/receipts/PN-RIENG-B')).lines[0].scanned, 0);
  assert.equal((await onboardingApi.activateCustomerDevice(aSession.token, fixed.id)).status, 'waiting-for-device');
  assert.equal((await callTls(readerOrigin, '/receipts/PN-RIENG-A/scans', tls.ca, tls.fixed, scanInput)).status, 403);
  const epc = '000000000000000000000123';
  const fxSession = { id: 'FX-PHIEN-XEM', runIds: ['FX-LUOT-1'], warehouseId: viewWarehouse.id, deviceId: fixed.id, expectedEpcs: [epc] };
  await clientA('/scan-sessions', fxSession, 201);
  await clientA('/scan-sessions', { ...fxSession, id: 'FX-PHIEN-SAI-KHO', runIds: ['FX-LUOT-SAI'], warehouseId: warehouse }, 201);
  assert.equal((await callTls(readerOrigin, '/scan-sessions/FX-PHIEN-SAI-KHO/observations', tls.ca, tls.fixed, {})).status, 403);
  assert.equal((await callTls(readerOrigin, '/scan-sessions/FX-PHIEN-XEM/observations', tls.ca, tls.handheld, {})).status, 403);
  const destination = dichMtlsFx9600({ origin: readerOrigin, sessionId: fxSession.id, ca: tls.ca, cert: tls.fixed.cert, key: tls.fixed.key });
  const bridge = await moDiemThuIoT({ host: '127.0.0.1', readerIp: '127.0.0.1', port: 0, runId: fxSession.runIds[0],
    cert: tls.server.cert, key: tls.server.key, destination });
  if (!bridge.server.listening) await once(bridge.server, 'listening');
  t.after(() => bridge.server[Symbol.asyncDispose]());
  const rawIoT = { type: 'SIMPLE', timestamp: new Date().toISOString(), data: { idHex: epc, antenna: 1, reads: 1 } };
  const bridgeOrigin = `https://127.0.0.1:${bridge.server.address().port}`;
  assert.equal((await callTls(bridgeOrigin, bridge.path, tls.ca, {}, rawIoT)).status, 200);
  assert.equal((await callTls(bridgeOrigin, bridge.path, tls.ca, {}, rawIoT)).status, 200);
  const comparison = (await clientA('/scan-sessions/' + fxSession.id)).runs[0].comparison;
  assert.equal(comparison.soLuotDoc, 1);
  assert.equal(comparison.soEpcKhop, 1);
  assert.deepEqual((await onboardingApi.listCustomerDevices(aSession.token)).devices.map(row => row.status),
    ['connector-online', 'device-online', 'device-online', 'available']);
  const pairPath = '/customer-devices/pairing';
  const redeemPath = '/paired-reader/redeem';
  const pairInput = { deviceId: paired.id };
  await clientB(pairPath, pairInput, 404);
  await staffApi(pairPath, pairInput, 403);
  const staleQr = await clientA(pairPath, pairInput);
  const expiredQr = await clientA(pairPath, pairInput);
  await registry(db => db.query("UPDATE onboarding_reader_pairing SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [paired.id]));
  const credential = randomSecret();
  await publicApi(redeemPath, { code: staleQr.code, credential }, 401);
  await publicApi(redeemPath, { code: expiredQr.code, credential }, 401);
  const qr = await clientA(pairPath, pairInput);
  const pairedApi = api(`reader.${credential}`);
  const identity = { deviceId: paired.id, customerId: a.id, warehouseId: warehouse, warehouseName: warehouse };
  await pairedApi('/paired-reader/ready', undefined, 401);
  const redeemed = await Promise.all([
    publicApi(redeemPath, { code: qr.code, credential }),
    publicApi(redeemPath, { code: qr.code, credential }),
  ]);
  assert.deepEqual(redeemed, [identity, identity]);
  assert.equal((await onboardingApi.listCustomerDevices(aSession.token)).devices.find(device => device.id === paired.id).status, 'device-online');
  await publicApi(redeemPath, { code: qr.code, credential: randomSecret() }, 401);
  await clientA(pairPath, pairInput, 409);
  assert.deepEqual(await pairedApi('/paired-reader/ready'), identity);
  await pairedApi('/paired-reader/receipts/' + sameIdView.id + '/scans', { barcode: sku, requestId: 'QR-SAI-KHO' }, 403);
  await clientA('/receipts', { ...input, id: 'PN-QR-THU' }, 201);
  await pairedApi('/paired-reader/receipts/PN-QR-THU/scans', { barcode: sku, requestId: 'QR-SCAN-01' });
  assert.equal((await clientA('/receipts/PN-QR-THU')).lines[0].scanned, 1);
  await pairedApi('/paired-reader/receipts/PN-QR-THU/post', { requestId: 'QR-CHOT' }, 403);
  const printJob = { ...targets.printers[0], id: 'IN-QR-THU', itemId: 'CT-IN-QR-THU', sku,
    barcode: '000026120707', expectedEpc: '000000000000000000000ABC' };
  await clientA('/print-jobs', printJob);
  const dispatchId = randomUUID();
  const claim = await connector(claimPath, { dispatchId });
  assert.equal(claim.job.id, printJob.id);
  assert.equal(claim.send, true);
  const counters = { errors: '0 00000000 00000000', warnings: '0 00000000 00000000', queued: 0,
    bufferFull: false, partialFormat: false, valid: 26, void: 5, rfidStatus: 'RFID OK' };
  await connector('/print-connector/result', { jobId: printJob.id, dispatchId, outcome: 'printed',
    before: counters, after: { ...counters, valid: 27 } });
  const verify = '/print-jobs/' + printJob.id + '/verify';
  const readback = { requestId: 'QR-DOC-LAI', deviceId: 'TC22R', decoder: 'CODE128',
    barcode: printJob.barcode, epcs: [printJob.expectedEpc] };
  await clientB(verify, readback, 404);
  await pairedApi('/paired-reader' + verify, { ...readback, deviceId: 'FX9600' }, 422);
  const assigned = await pairedApi('/paired-reader' + verify, readback);
  assert.equal(assigned.status, 'assigned');
  assert.deepEqual(assigned.readback, readback);
  assert.deepEqual(await pairedApi('/paired-reader' + verify, readback), assigned);
  assert.equal((await staffApi('/receipts/' + sameIdView.id)).warehouseId, viewWarehouse.id);
  await staffApi('/receipts/' + separateReceipt.id, undefined, 403);
  await staffApi('/receipts/' + sameIdView.id + '/scans', { requestId: 'QUYEN-XEM', barcode: sku }, 403);
  await staffApi('/receipts/' + sameIdA.id + '/scans', { requestId: 'QUYEN-DUYET', barcode: sku });
  await staffApi('/receipts/' + sameIdA.id + '/submit', {});
  assert.equal((await staffApi('/receipts/' + sameIdA.id + '/post', { requestId: 'CHOT-THEO-KHO' })).status, 'posted');
  await staffApi('/receipts', { id: 'DC-BI-CHAN', warehouseId: warehouse, destinationWarehouseId: viewWarehouse.id,
    type: 'transfer', lines: [{ sku, quantity: 1 }] }, 403);
  const limited = await customerDirectoryApi.updateAssignments(aSession.token, { id: staff.id, version: staff.version,
    assignments: [{ warehouseId: warehouse, role: 'operator' }] });
  assert.deepEqual((await staffApi('/auth/me')).warehouseRoles, { [warehouse]: 'operator' });
  await staffApi('/receipts/' + sameIdView.id, undefined, 403);
  await staffApi('/receipts/' + sameIdA.id + '/post', { requestId: 'CHOT-THEO-KHO' }, 403);
  await assert.rejects(customerDirectoryApi.updateAssignments(aSession.token, { id: staff.id, version: staff.version, assignments }),
    { status: 409, code: 'STAFF_STATE_CHANGED' });
  await customerDirectoryApi.updateAssignments(aSession.token, { id: staff.id, version: limited.version, assignments: [] });
  await staffApi('/auth/me', undefined, 401);
  await publicApi(login, staffLogin, 401);
  for (const [own, other] of [[a, b], [b, a]]) {
    const name = id => 'test_onboard_' + id.replaceAll('-', '_');
    const database = name(own.id);
    const role = { user: 'app_' + database, password: createHmac('sha256', credentialSeed).update(database).digest('base64url') };
    await connect({ ...role, database }, async db => {
      assert.ok((await db.query('SELECT count(*)::int AS count FROM journal')).rows[0].count > 0);
      await assert.rejects(db.query('DELETE FROM journal'), { code: '42501' });
    });
    await assert.rejects(connect({ ...role, database: name(other.id) }, () => {}), { code: '42501' });
    await assert.rejects(connect({ ...role, database: 'htmart_onboarding_local' }, () => {}), { code: '42501' });
  }

  const queuedReceipt = 'PN-QR-GIA-HAN';
  await clientA('/receipts', { ...input, id: queuedReceipt }, 201);
  const queuedScanPath = `/paired-reader/receipts/${queuedReceipt}/scans`;
  const queuedScan = { requestId: 'QR-CHO-GIA-HAN', barcode: sku };

  // Force the clock boundary on one customer's access without waiting six hours.
  await registry(db => db.query("UPDATE onboarding_customers SET access_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [a.id]));
  assert.deepEqual(await publicApi(login, aLogin, 403), { code: 'LICENSE_EXPIRED' });
  await assert.rejects(customerDirectoryApi.list(aSession.token), { status: 403, code: 'LICENSE_EXPIRED' });
  assert.deepEqual(await pairedApi('/paired-reader/ready', undefined, 403), { code: 'LICENSE_EXPIRED' });
  assert.deepEqual(await pairedApi(queuedScanPath, queuedScan, 403), { code: 'LICENSE_EXPIRED' });
  const expiredReader = await fetch(proxy + '/paired-reader/ready', { headers: { Authorization: `Bearer reader.${credential}` } });
  assert.equal(expiredReader.headers.get('x-htmart-license'), 'expired');
  await expiredReader.json();
  assert.equal((await customerDirectoryApi.list(bSession.token)).warehouses.find(row => row.id === viewWarehouse.id)?.name,
    'Kho cùng mã khách B');
  await clientA(receiptPath, undefined, 403);
  await clientA('/skus', { sku: 'SAU-HET-HAN', barcodes: [] }, 403);
  await clientA('/customer-devices/activate', { deviceId: printer.id }, 403);
  await connector(claimPath, { dispatchId: randomUUID() }, 403);
  assert.equal((await callTls(readerOrigin, '/ready', tls.ca, tls.handheld)).status, 403);
  const lockedScan = await callTls(readerOrigin, '/receipts/PN-RIENG-A/scans', tls.ca, tls.handheld, scanInput);
  assert.equal(lockedScan.status, 403);
  assert.equal(lockedScan.headers['x-htmart-license'], 'expired');
  assert.equal((await callTls(readerOrigin, '/ready', tls.ca, tls.fixed)).status, 403);
  assert.equal((await clientB(receiptPath)).lines[0].scanned, 0);
  assert.equal((await manager(customers)).customers.find(row => row.id === a.id).status, 'access-expired');

  const renewalExpiresAt = new Date(Date.now() + 27 * 3600_000).toISOString();
  const renewal = await onboardingApi.issueKey(managerToken, { customerId: a.id, keyVersion: finalA.keyVersion, expiresAt: renewalExpiresAt });
  assert.equal(renewal.status, 'access-expired');
  await clientA(receiptPath, undefined, 403);
  await publicApi(activation, { ...claimA, key: renewal.key, renewal: false }, 400);
  await publicApi(activation, { ...claimA, key: renewal.key, renewal: true, password: randomSecret() }, 401);
  assert.deepEqual(await onboardingApi.activate({ ...claimA, key: renewal.key, renewal: true }), { status: 'active' });
  await publicApi(activation, { ...claimA, key: renewal.key, renewal: true }, 401);
  assert.equal((await manager(customers)).customers.find(row => row.id === a.id).accessExpiresAt, renewalExpiresAt);
  assert.equal((await clientA(receiptPath)).lines[0].scanned, 1);
  assert.deepEqual(await connector(claimPath, { dispatchId: randomUUID() }), { job: null, send: false });
  assert.equal((await callTls(readerOrigin, '/ready', tls.ca, tls.fixed)).status, 204);
  assert.deepEqual(await pairedApi('/paired-reader/ready'), identity);
  const resentScan = await pairedApi(queuedScanPath, queuedScan);
  assert.equal(resentScan.scanned, 1);
  assert.deepEqual(await pairedApi(queuedScanPath, queuedScan), resentScan);
  assert.equal((await clientA('/receipts/' + queuedReceipt)).lines[0].scanned, 1);
  await clientB('/receipts/' + queuedReceipt, undefined, 404);
  await clientB('/customer-devices/revoke', pairInput, 404);
  await clientA('/customer-devices/revoke', pairInput);
  await pairedApi('/paired-reader/ready', undefined, 401);

  assert.deepEqual(await onboardingApi.logout(managerToken), { status: 'logged-out' });
  await manager(customers, undefined, 401);
  await stop(backend);
  await startBackend(provisionerPassword);
  assert.equal((await customerDirectoryApi.list(aSession.token)).staff[0].assignments.length, 0);
  assert.equal((await clientA('/auth/me')).id, aLogin.id);
  assert.equal((await clientB(receiptPath)).lines[0].scanned, 0);
  assert.equal((await clientA(receiptPath)).lines[0].scanned, 1);
  await clientA('/auth/logout', {});
  await clientA('/auth/me', undefined, 401);
  assert.equal((await clientB('/auth/me')).id, bLogin.id);
  const audit = await registry(db => db.query('SELECT action, customer_id FROM onboarding_audit ORDER BY id'));
  for (const customer of [a, b]) {
    const entries = audit.rows.filter(row => row.customer_id === customer.id);
    for (const action of ['customer-created', 'database-ready', 'customer-activated']) {
      assert.equal(entries.filter(row => row.action === action).length, 1);
    }
  }
});
