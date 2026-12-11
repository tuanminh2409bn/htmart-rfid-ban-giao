import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { generateKeyPairSync, sign, X509Certificate } from 'node:crypto';
import { Agent, request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { maHoaNoiDungGiayPhep } from './f15-giay-phep.mjs';
import { taoDuLieuKhoThu, taoTaiKhoanThu } from './tai-khoan-thu.mjs';

const cli = fileURLToPath(new URL('./ban-cai-tham-chieu.mjs', import.meta.url));
const run = promisify(execFile);
const env = { ...process.env, HTMART_POC_ACCOUNTS: '', HTMART_POC_DB: '', HTMART_REFERENCE_PORT: '0',
  HTMART_TC22R_TLS_CONFIG: '', HTMART_PRINTER_MODE: '', HTMART_ZT411R_SERIAL: '', HTMART_LABEL_TEMPLATE: '',
  HTMART_REFERENCE_ID: '', HTMART_F15_CUSTOMER_ID: '', HTMART_F15_PUBLIC_KEY: '', HTMART_F15_LICENSE: '',
  HTMART_F15_POLICY: '', HTMART_F15_POLICY_STATE: '', HTMART_PRINTER_WAREHOUSE_ID: '', HTMART_PACKING_TRIAL: '' };

function chay(args, configuration = {}) {
  return run(process.execPath, [cli, ...args], { env: { ...env, ...configuration }, timeout: 5000 });
}

async function taoThuMucThu(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-reference-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function taoGiayPhepThu(dir, installationId) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const now = Math.floor(Date.now() / 1000);
  const claims = { licenseId: 'F15-THU-01', customerId: 'KH-THU', installationId,
    planId: 'KHO-THU', notBefore: now - 60, expiresAt: now + 3600 };
  const keyFile = join(dir, 'f15-public.pem');
  const licenseFile = join(dir, 'f15.license');
  function ky(overrides = {}, signer = privateKey) {
    const text = maHoaNoiDungGiayPhep({ ...claims, ...overrides });
    return text + '.' + sign(null, Buffer.from(text), signer).toString('base64url');
  }
  await writeFile(keyFile, publicKey.export({ type: 'spki', format: 'pem' }));
  await writeFile(licenseFile, ky() + '\n');
  return { claims, ky, config: { HTMART_F15_CUSTOMER_ID: claims.customerId, HTMART_F15_PUBLIC_KEY: keyFile,
    HTMART_F15_LICENSE: licenseFile } };
}

async function moMayChu(t, accounts, db, configuration = {}) {
  const license = configuration.HTMART_F15_LICENSE ? {} :
    (await taoGiayPhepThu(await taoThuMucThu(t), configuration.HTMART_REFERENCE_ID)).config;
  const child = spawn(process.execPath, [cli, 'start'], {
    env: { ...env, HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: db, ...license, ...configuration },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'close');
  let stderr = '';
  child.stderr.on('data', data => { stderr += data; });
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    return exited;
  }
  t.after(stop);
  const lines = createInterface({ input: child.stdout });
  const addresses = await Promise.race([
    (async () => {
      const result = {};
      for await (const line of lines) {
        result.base ??= line.match(/http:\/\/127\.0\.0\.1:\d+$/)?.[0];
        result.device ??= line.match(/https:\/\/127\.0\.0\.1:\d+$/)?.[0];
        if (result.base && (result.device || !configuration.HTMART_TC22R_TLS_CONFIG)) return result;
      }
      throw new Error('Chưa thấy địa chỉ backend: ' + stderr);
    })(),
    exited.then(([code]) => { throw new Error(`Backend không khởi động (${code}): ${stderr}`); }),
  ]);
  return { ...addresses, stop };
}

function mayKhach(base, token) {
  return async (path, body, status = 200) => {
    const response = await fetch(base + path, {
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(5000),
    });
    const result = await response.json();
    assert.equal(response.status, status, result.code);
    return result;
  };
}

test('LAN giữ xác nhận đóng gói khi phục hồi sổ và yêu cầu kiểm lại nếu phiếu thay đổi', async t => {
  const dir = await taoThuMucThu(t);
  const accounts = join(dir, 'accounts.json');
  const db = join(dir, 'warehouse.sqlite');
  const backup = join(dir, 'backup');
  const restored = join(dir, 'restored');
  const { records, nhanThongTin } = await taoTaiKhoanThu();
  await writeFile(accounts, JSON.stringify(records), { mode: 0o600 });
  const storage = { HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: db };
  const referenceId = (await chay(['init'], storage)).stdout.trim();
  const { config: trust } = await taoGiayPhepThu(dir, referenceId);
  const options = { ...trust, HTMART_REFERENCE_ID: referenceId, HTMART_PACKING_TRIAL: '1', NODE_ENV: 'test' };
  const login = async ({ base }, id) => {
    const credentials = nhanThongTin.find(user => user.id === id);
    const { token } = await mayKhach(base)('/auth/login', credentials);
    return { call: mayKhach(base, token), token };
  };
  const warehouseId = 'KHO-A';
  const receiptId = 'PX-DONG-GOI-LAN';
  const route = '/internal/packing-trial/receipts/' + receiptId;
  let server = await moMayChu(t, accounts, db, options);
  const admin = await login(server, 'admin-thu');
  await taoDuLieuKhoThu(server.base, admin.token);
  let worker = (await login(server, 'nv-a')).call;
  const stock = await worker('/warehouses/' + warehouseId + '/stock');
  await worker('/receipts', {
    id: receiptId, warehouseId, type: 'outbound',
    lines: [{ sku: 'SKU-THU-U12', quantity: 1, itemIds: ['CA-THE-A'] }],
  }, 201);
  const batch = { warehouseId, epcs: ['00000000000000000000000A'] };
  const check = await worker(route + '/check', batch);
  const confirm = { warehouseId, readId: check.readId };
  const saved = await worker(route + '/confirm', confirm);
  await server.stop();
  await chay(['backup', backup], { ...storage, HTMART_REFERENCE_ID: referenceId });
  await chay(['restore', backup, restored]);

  server = await moMayChu(t, join(restored, 'accounts.json'), join(restored, 'warehouse.sqlite'), options);
  worker = (await login(server, 'nv-a')).call;
  assert.deepEqual((await worker(route)).confirmation, saved);
  assert.deepEqual(await worker(route + '/confirm', confirm), saved);
  const denied = (await login(server, 'xem-b')).call;
  await denied(route, undefined, 403);
  await worker('/receipts/' + receiptId + '/scans', { requestId: 'LAN-SCAN', barcode: '000101' });
  await worker('/receipts/' + receiptId + '/submit', {});
  const prior = { warehouseId, confirmationId: saved.id };
  assert.equal((await worker(route + '/handover', prior, 409)).code, 'PACKING_RECHECK_REQUIRED');
  assert.equal((await worker(route)).status, 'stale');
  const checkedAgain = await worker(route + '/check', batch);
  const confirmedAgain = await worker(route + '/confirm', { warehouseId, readId: checkedAgain.readId });
  const handed = await worker(route + '/handover', { warehouseId, confirmationId: confirmedAgain.id });
  assert.equal((await worker(route)).handover.confirmationId, handed.confirmationId);
  assert.deepEqual(await worker('/warehouses/' + warehouseId + '/stock'), stock);
  await server.stop();
  server = await moMayChu(t, join(restored, 'accounts.json'), join(restored, 'warehouse.sqlite'), {
    ...options, NODE_ENV: 'production',
  });
  worker = (await login(server, 'nv-a')).call;
  await worker(route, undefined, 404);
  assert.equal((await worker('/receipts/' + receiptId)).status, 'pending');
});

test('F15 kiểm giấy phép khi khởi động bản cài và giữ nguyên SQLite khi từ chối', async t => {
  const dir = await taoThuMucThu(t);
  const accounts = join(dir, 'accounts.json');
  const db = join(dir, 'warehouse.sqlite');
  const { records, nhanThongTin } = await taoTaiKhoanThu();
  await writeFile(accounts, JSON.stringify(records));
  const config = { HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: db };
  config.HTMART_REFERENCE_ID = (await chay(['init'], config)).stdout.trim();

  async function tuChoi(expected, licenseConfig) {
    await assert.rejects(chay(['start'], { ...config, ...licenseConfig }), {
      code: 1, stdout: '', stderr: new RegExp('\\[' + expected + '\\]'),
    });
  }
  await tuChoi('LICENSE_REQUIRED', {});
  const { claims, ky, config: trust } = await taoGiayPhepThu(dir, config.HTMART_REFERENCE_ID);
  const issued = ky();
  const login = base => mayKhach(base)('/auth/login', nhanThongTin.find(user => user.role === 'admin'));
  const active = await moMayChu(t, accounts, db, { ...config, ...trust });
  const admin = await login(active.base);
  await mayKhach(active.base, admin.token)('/skus', { sku: 'F15-THU', barcodes: ['000123'] }, 201);
  assert.deepEqual(await active.stop(), [0, null]);
  const dbBefore = await readFile(db);

  const otherDb = join(dir, 'other.sqlite');
  const wrongInstallation = (await chay(['init'], { ...config, HTMART_POC_DB: otherDb, HTMART_REFERENCE_ID: '' })).stdout.trim();
  const modified = maHoaNoiDungGiayPhep({ ...claims, planId: 'BI-SUA' }) + '.' + issued.split('.').at(-1);
  const wrongKey = generateKeyPairSync('ed25519').privateKey;
  const invalidKey = join(dir, 'invalid.pem');
  await writeFile(invalidKey, 'NOI-DUNG_KHONG_IN');
  for (const [name, expected, license, overrides] of [
    ['sai mã khách', 'WRONG_CUSTOMER', ky({ customerId: 'KH-KHAC' })],
    ['sai bản cài', 'WRONG_INSTALLATION', ky({ installationId: wrongInstallation })],
    ['đã hết hạn', 'EXPIRED', ky({ expiresAt: claims.notBefore + 1 })],
    ['chưa có hiệu lực', 'NOT_YET_VALID', ky({ notBefore: claims.expiresAt, expiresAt: null })],
    ['nội dung bị sửa', 'BAD_SIGNATURE', modified],
    ['chữ ký từ khóa khác', 'BAD_SIGNATURE', ky({}, wrongKey)],
    ['tệp vượt kích cỡ', 'INVALID_FORMAT', 'a'.repeat(4096)],
    ['khóa tin cậy sai dạng', 'INVALID_TRUST_KEY', issued, { HTMART_F15_PUBLIC_KEY: invalidKey }],
    ['thiếu tệp giấy phép', 'INPUT_ERROR', issued, { HTMART_F15_LICENSE: join(dir, 'missing.license') }],
    ['thiếu đường dẫn khóa', 'LICENSE_REQUIRED', issued, { HTMART_F15_PUBLIC_KEY: '' }],
    ['thiếu mã khách', 'LICENSE_REQUIRED', issued, { HTMART_F15_CUSTOMER_ID: '' }],
  ]) {
    await t.test(name, async () => {
      await writeFile(trust.HTMART_F15_LICENSE, license + '\r\n');
      await tuChoi(expected, { ...trust, ...overrides });
      assert.deepEqual(await readFile(db), dbBefore);
    });
  }

  await writeFile(trust.HTMART_F15_LICENSE, ky({ expiresAt: claims.notBefore + 1 }) + '\n');
  await chay(['backup', join(dir, 'backup')], { ...config, ...trust });
  await chay(['restore', join(dir, 'backup'), join(dir, 'restore')], { ...config, ...trust });
  await writeFile(trust.HTMART_F15_LICENSE, ky({ expiresAt: null }) + '\r\n');
  const restored = await moMayChu(t, join(dir, 'restore', 'accounts.json'), join(dir, 'restore', 'warehouse.sqlite'),
    { HTMART_REFERENCE_ID: config.HTMART_REFERENCE_ID, ...trust });
  const restoredAdmin = await login(restored.base);
  assert.equal((await mayKhach(restored.base, restoredAdmin.token)('/receipts', {
    id: 'PN-F15', warehouseId: 'A', lines: [{ sku: 'F15-THU', quantity: 1 }],
  }, 201)).lines[0].sku, 'F15-THU');
});

test('bản cài dừng khi thiếu xác thực, thiếu SQLite hoặc cấu hình sai, chưa mở cổng và chưa tạo DB', async t => {
  const dir = await taoThuMucThu(t);
  const accounts = join(dir, 'accounts.json');
  const db = join(dir, 'warehouse.sqlite');
  const { records } = await taoTaiKhoanThu();
  await writeFile(accounts, JSON.stringify(records));
  const referenceId = 'c0199bf5-d316-4edb-82cc-2cbf8fd8e990';
  const { config: trust } = await taoGiayPhepThu(dir, referenceId);
  for (const [config, message] of [
    [{ HTMART_POC_DB: db }, /HTMART_POC_ACCOUNTS/],
    [{ HTMART_POC_ACCOUNTS: accounts }, /HTMART_POC_DB/],
    [{ HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: ':memory:' }, /HTMART_POC_DB/],
    [{ HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: db, HTMART_REFERENCE_PORT: '65536' }, /HTMART_REFERENCE_PORT/],
    [{ HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: db, HTMART_REFERENCE_ID: referenceId, ...trust,
      HTMART_TC22R_TLS_CONFIG: join(dir, 'missing.json') }, /HTMART_TC22R_TLS_CONFIG/],
  ]) {
    await assert.rejects(chay(['start'], config), { code: 1, stdout: '', stderr: message });
  }
  await writeFile(accounts, 'noi-dung-thu-khong-duoc-in');
  await assert.rejects(chay(['start'], { HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: db }), error =>
    error.code === 1 && error.stdout === '' && /HTMART_POC_ACCOUNTS/.test(error.stderr) &&
    !error.stderr.includes('noi-dung-thu-khong-duoc-in'));
  await assert.rejects(access(db), { code: 'ENOENT' });
});

test('HTTPS TC22R giới hạn phiếu và tác vụ in theo chứng chỉ, giữ lượt đo qua đổi chứng chỉ và khởi động lại', async t => {
  const dir = await taoThuMucThu(t);
  const openssl = (...args) => run('openssl', args, { cwd: dir });
  await openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-sha256', '-days', '2', '-subj', '/CN=HTMart Test CA', '-keyout', 'ca.key', '-out', 'ca.pem');
  async function cap(name, ext) {
    await writeFile(join(dir, name + '.ext'), ext + '\n');
    await openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes',
      '-subj', '/CN=' + name, '-keyout', name + '.key', '-out', name + '.csr');
    await openssl('x509', '-req', '-sha256', '-days', '1', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-set_serial',
      String(++serial), '-in', name + '.csr', '-extfile', name + '.ext', '-out', name + '.pem');
    const cert = await readFile(join(dir, name + '.pem'));
    return { cert, key: await readFile(join(dir, name + '.key')), fingerprint: new X509Certificate(cert).fingerprint256 };
  }
  let serial = 0;
  await cap('server', 'extendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1');
  const a = await cap('a', 'extendedKeyUsage=clientAuth');
  const b = await cap('b', 'extendedKeyUsage=clientAuth');
  const renewal = await cap('renewal', 'extendedKeyUsage=clientAuth');
  await writeFile(join(dir, 'ca-index.txt'), '');
  await writeFile(join(dir, 'ca-serial.txt'), '20\n');
  await writeFile(join(dir, 'ca.cnf'), `[ca]
default_ca = lab_ca
[lab_ca]
certificate = ca.pem
private_key = ca.key
database = ca-index.txt
serial = ca-serial.txt
new_certs_dir = .
default_md = sha256
policy = lab_policy
[lab_policy]
commonName = supplied
[client]
extendedKeyUsage = clientAuth
`);
  await openssl('ca', '-batch', '-config', 'ca.cnf', '-extensions', 'client', '-startdate', '20200101000000Z',
    '-enddate', '20200102000000Z', '-in', 'renewal.csr', '-out', 'expired.pem', '-notext');
  const expired = { ...renewal, cert: await readFile(join(dir, 'expired.pem')) };
  const accounts = join(dir, 'accounts.json');
  const db = join(dir, 'warehouse.sqlite');
  const config = join(dir, 'tls.json');
  const registry = join(dir, 'devices.json');
  const { records, nhanThongTin } = await taoTaiKhoanThu({ haiKho: true });
  await writeFile(accounts, JSON.stringify(records));
  await writeFile(config, JSON.stringify({ host: '127.0.0.1', port: 0,
    key: 'server.key', cert: 'server.pem', clientCa: 'ca.pem', registry: 'devices.json' }));
  const grantA = { deviceId: 'TC-A', fingerprint: a.fingerprint, warehouseId: 'KHO-A', receiptIds: ['PN-A', 'IN-OTHER'],
    printJobIds: ['IN-MTLS'] };
  const grantB = { deviceId: 'TC-B', fingerprint: b.fingerprint, warehouseId: 'KHO-B', receiptIds: ['PN-B', 'PN-A'],
    printJobIds: ['IN-MTLS'] };
  const grantExpired = { ...grantA, deviceId: 'TC-EXPIRED',
    fingerprint: new X509Certificate(expired.cert).fingerprint256 };
  async function updateRegistry(data) {
    await writeFile(registry + '.tmp', JSON.stringify(data));
    await rename(registry + '.tmp', registry);
  }
  await updateRegistry([grantA, grantB, grantExpired]);
  const referenceId = (await chay(['init'], { HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: db })).stdout.trim();
  const printerConfig = { HTMART_PRINTER_MODE: 'sim', HTMART_LABEL_TEMPLATE: 'ZT411R-203-B12-N12-v1',
    HTMART_PRINTER_WAREHOUSE_ID: 'KHO-A' };
  let backend = await moMayChu(t, accounts, db, { ...printerConfig, HTMART_TC22R_TLS_CONFIG: config, HTMART_REFERENCE_ID: referenceId });
  const ca = await readFile(join(dir, 'ca.pem'));
  const agent = new Agent({ keepAlive: true, maxCachedSessions: 0 });
  t.after(() => agent.destroy());
  const scan = { requestId: 'u11-01', barcode: '000123' };
  const pathA = '/receipts/PN-A/scans';
  const pathB = '/receipts/PN-B/scans';
  async function gui(identity, path, body, status, bearer) {
    const response = await new Promise((resolve, reject) => {
      const req = request(backend.device + path, { ca, cert: identity?.cert, key: identity?.key, agent,
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) },
        signal: AbortSignal.timeout(3000) }, async res => {
        try {
          const json = await new Response(res).text();
          resolve({ status: res.statusCode, value: json ? JSON.parse(json) : undefined });
        } catch (error) { reject(error); }
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
    assert.equal(response.status, status, response.value?.code);
    return response.value;
  }
  async function login(id) {
    const { password } = nhanThongTin.find(user => user.id === id);
    const { token } = await mayKhach(backend.base)('/auth/login', { id, password });
    return { token, call: mayKhach(backend.base, token) };
  }
  const admin = await login('admin-thu');
  await admin.call('/skus', { sku: 'SKU-DEVICE', barcodes: ['000123'] }, 201);
  for (const [id, warehouseId] of [['PN-A', 'KHO-A'], ['PN-A2', 'KHO-A'], ['PN-B', 'KHO-B']]) {
    await admin.call('/receipts', { id, warehouseId, lines: [{ sku: 'SKU-DEVICE', quantity: 1 }] }, 201);
  }
  await assert.rejects(gui(undefined, pathA, scan, 200, admin.token));
  await assert.rejects(gui(expired, pathA, scan, 200));
  await gui(renewal, pathA, scan, 401);
  await gui(a, '/ready', undefined, 204);
  await gui(a, '/receipts/PN-A/post', { requestId: 'chot-01' }, 404, admin.token);
  await gui(a, '/receipts/PN-A2/scans', scan, 403);
  await gui(a, pathB, scan, 403);
  await gui(b, pathA, scan, 403);
  await gui(b, pathB, { ...scan, requestId: 'b-01' }, 200);
  const first = await gui(a, pathA, scan, 200);
  assert.equal(first.scanned, 1);

  const jobPath = '/print-jobs/IN-MTLS';
  const verifyPath = jobPath + '/verify';
  const barcode = '000026120305';
  const epc = '000000000000000000000ABC';
  const readback = { requestId: 'doc-lai-01', barcode, epcs: [epc], decoder: 'CODE128', deviceId: 'TC22R' };
  await admin.call('/print-jobs', { id: 'IN-MTLS', sku: 'SKU-DEVICE', warehouseId: 'KHO-A',
    itemId: 'ITEM-MTLS', barcode, expectedEpc: epc, printerId: 'ZT411R-SIM', templateId: printerConfig.HTMART_LABEL_TEMPLATE });
  assert.equal((await admin.call(jobPath)).status, 'awaiting_readback');
  await assert.rejects(gui(undefined, verifyPath, readback, 200, admin.token));
  await gui(renewal, verifyPath, readback, 401);
  await gui(a, '/print-jobs/IN-OTHER/verify', readback, 403);
  await gui(a, '/receipts/IN-MTLS/scans', scan, 403);
  await gui(b, verifyPath, readback, 403);
  await gui(a, jobPath, undefined, 404);
  await gui(a, jobPath + '/reject', {}, 404);
  await gui(a, verifyPath, { ...readback, epcs: [epc, epc] }, 422);
  await gui(a, verifyPath, { ...readback, epcs: [epc, 'F'.repeat(24)] }, 422);
  assert.equal((await gui(a, verifyPath, { ...readback, requestId: 'sai-code128', barcode: '000026120306' }, 200)).status, 'needs_check');
  assert.equal((await gui(a, verifyPath, { ...readback, requestId: 'sai-epc', epcs: ['F'.repeat(24)] }, 200)).status, 'needs_check');
  const assigned = await gui(a, verifyPath, readback, 200);
  assert.equal(assigned.status, 'assigned');
  assert.deepEqual(assigned.readback, readback);
  assert.deepEqual(await admin.call(jobPath), assigned);
  await updateRegistry([grantB, { ...grantA, fingerprint: renewal.fingerprint }]);
  await gui(a, '/ready', undefined, 401);
  await gui(a, verifyPath, readback, 401);
  assert.deepEqual(await gui(renewal, pathA, scan, 200), first);
  await updateRegistry([grantB, grantB]);
  await gui(b, '/ready', undefined, 503);
  await updateRegistry([grantB, { ...grantA, fingerprint: renewal.fingerprint }]);
  await backend.stop();
  backend = await moMayChu(t, accounts, db, { HTMART_TC22R_TLS_CONFIG: config, HTMART_REFERENCE_ID: referenceId });
  assert.deepEqual(await gui(renewal, pathA, scan, 200), first);
  assert.deepEqual(await gui(renewal, verifyPath, readback, 200), assigned);
  assert.equal((await gui(renewal, verifyPath, { ...readback, epcs: ['F'.repeat(24)] }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await gui(renewal, pathA, { ...scan, barcode: '000124' }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  const operator = (await login('nv-a')).call;
  const manager = (await login('duyet-a')).call;
  await operator('/receipts/PN-A/submit', {});
  const post = { requestId: 'chot-01' };
  await operator('/receipts/PN-A/post', post, 403);
  await manager('/receipts/PN-A/post', post);
  await manager('/receipts/PN-A/post', post);
  assert.deepEqual((await manager('/warehouses/KHO-A/stock')).movements,
    [{ receiptId: 'PN-A', sku: 'SKU-DEVICE', quantity: 1 }]);
  const audit = await (await login('admin-thu')).call('/audit-log');
  assert.deepEqual(audit.entries.filter(entry => entry.requestId === scan.requestId).map(entry => entry.actorId),
    ['device:TC-A', 'device:TC-A', 'device:TC-A']);
});

test('bản cài sạch chạy phiếu có quyền, giữ sổ sau restart và phục hồi độc lập từ bản sao', async t => {
  const dir = await taoThuMucThu(t);
  const accounts = join(dir, 'accounts.json');
  const db = join(dir, 'warehouse.sqlite');
  const backup = join(dir, 'backup');
  const restore = join(dir, 'restore');
  const { nhanThongTin, records } = await taoTaiKhoanThu();
  const supplied = records.map(record => ({ ...record, fieldUnused: 'khong-duoc-sao-luu' }));
  await writeFile(accounts, JSON.stringify(supplied), { mode: 0o600 });
  const config = { HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: db };
  const receipt = '/receipts/PN-THAM-CHIEU';
  const stock = '/warehouses/KHO-A/stock';

  async function login(base, id) {
    const { password } = nhanThongTin.find(user => user.id === id);
    const { token } = await mayKhach(base)('/auth/login', { id, password });
    return mayKhach(base, token);
  }

  async function snapshot(base) {
    const admin = await login(base, 'admin-thu');
    return { receipt: await admin(receipt), stock: await admin(stock), audit: await admin('/audit-log') };
  }

  config.HTMART_REFERENCE_ID = (await chay(['init'], config)).stdout.trim();
  let backend = await moMayChu(t, accounts, db, config);
  assert.equal((await mayKhach(backend.base)(stock, undefined, 401)).code, 'AUTH_REQUIRED');
  const viewer = await login(backend.base, 'xem-b');
  assert.equal((await viewer(stock, undefined, 403)).code, 'FORBIDDEN');
  const admin = await login(backend.base, 'admin-thu');
  await admin('/skus', { sku: 'SKU-THAM-CHIEU', barcodes: ['000123'] }, 201);
  const operator = await login(backend.base, 'nv-a');
  await operator('/receipts', {
    id: 'PN-THAM-CHIEU', warehouseId: 'KHO-A', lines: [{ sku: 'SKU-THAM-CHIEU', quantity: 1 }],
  }, 201);
  await operator(receipt + '/scans', { requestId: 'quet-01', barcode: '000123' });
  await operator(receipt + '/submit', {});
  const post = { requestId: 'chot-01' };
  await operator(receipt + '/post', post, 403);
  const manager = await login(backend.base, 'duyet-a');
  await manager(receipt + '/post', post);
  const expected = await snapshot(backend.base);
  assert.equal(expected.receipt.status, 'posted');
  assert.deepEqual(expected.stock, {
    balances: [{ sku: 'SKU-THAM-CHIEU', quantity: 1 }],
    movements: [{ receiptId: 'PN-THAM-CHIEU', sku: 'SKU-THAM-CHIEU', quantity: 1 }],
  });
  assert.deepEqual(expected.audit.entries.slice(-1).map(({ actorId, action, requestId }) => ({ actorId, action, requestId })), [
    { actorId: 'duyet-a', action: receipt + '/post', requestId: 'chot-01' },
  ]);
  await assert.rejects(chay(['backup', backup], config), { code: 1, stderr: /đang được sử dụng/ });
  await assert.rejects(access(backup), { code: 'ENOENT' });
  assert.deepEqual(await backend.stop(), [0, null]);

  backend = await moMayChu(t, accounts, db, config);
  assert.deepEqual(await snapshot(backend.base), expected);
  await backend.stop();
  await chay(['backup', backup], config);
  assert.deepEqual((await readdir(backup)).sort(), ['accounts.json', 'warehouse.sqlite']);
  assert.deepEqual(JSON.parse(await readFile(join(backup, 'accounts.json'), 'utf8')), records);
  assert.equal((await stat(backup)).mode & 0o777, 0o700);
  assert.equal((await stat(join(backup, 'warehouse.sqlite'))).mode & 0o777, 0o600);

  await rename(db, join(dir, 'source-closed.sqlite'));
  await rename(accounts, join(dir, 'source-accounts.json'));
  await chay(['restore', backup, restore]);
  await assert.rejects(chay(['restore', backup, restore]), { code: 1, stderr: /đã tồn tại/ });
  backend = await moMayChu(t, join(restore, 'accounts.json'), join(restore, 'warehouse.sqlite'), { HTMART_REFERENCE_ID: config.HTMART_REFERENCE_ID });
  assert.deepEqual(await snapshot(backend.base), expected);
  assert.equal((await mayKhach(backend.base)(stock, undefined, 401)).code, 'AUTH_REQUIRED');
  const restoredViewer = await login(backend.base, 'xem-b');
  assert.equal((await restoredViewer(stock, undefined, 403)).code, 'FORBIDDEN');
});

test('bản cài từ chối phục hồi SQLite hỏng và không để lại thư mục phục hồi dở', async t => {
  const backup = await taoThuMucThu(t);
  const restore = join(backup, 'restore');
  const { records } = await taoTaiKhoanThu();
  await writeFile(join(backup, 'accounts.json'), JSON.stringify(records), { mode: 0o600 });
  await writeFile(join(backup, 'warehouse.sqlite'), 'Khong phai SQLite');
  await assert.rejects(chay(['restore', backup, restore]), { code: 1, stderr: /tính toàn vẹn/ });
  await assert.rejects(access(restore), { code: 'ENOENT' });
});

test('khởi tạo riêng, khởi động và sao lưu chỉ chấp nhận đúng định danh sổ', async t => {
  const dir = await taoThuMucThu(t);
  const accounts = join(dir, 'accounts.json');
  const db = join(dir, 'first.sqlite');
  const config = { HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: db, HTMART_REFERENCE_ID: 'c0199bf5-d316-4edb-82cc-2cbf8fd8e990' };
  const other = { ...config, HTMART_POC_DB: join(dir, 'other.sqlite'), HTMART_REFERENCE_ID: '22fc4361-56a6-4c7b-bc8d-24567fccca3a' };
  const { records } = await taoTaiKhoanThu();
  await writeFile(accounts, JSON.stringify(records));
  Object.assign(config, (await taoGiayPhepThu(dir, config.HTMART_REFERENCE_ID)).config);
  await assert.rejects(chay(['start'], config), { code: 1, stdout: '' });
  await assert.rejects(access(db), { code: 'ENOENT' });
  const init = async cfg => (await chay(['init'], { ...cfg, HTMART_REFERENCE_ID: '' })).stdout.trim();
  config.HTMART_REFERENCE_ID = await init(config);
  Object.assign(config, (await taoGiayPhepThu(dir, config.HTMART_REFERENCE_ID)).config);
  other.HTMART_REFERENCE_ID = await init(other);
  assert.notEqual(config.HTMART_REFERENCE_ID, other.HTMART_REFERENCE_ID);
  await assert.rejects(init(config), { code: 1 });
  await assert.rejects(chay(['init'], config), { code: 1 });
  const wrong = { ...config, HTMART_POC_DB: other.HTMART_POC_DB };
  await assert.rejects(chay(['start'], wrong), { code: 1, stdout: '', stderr: /Không mở được SQLite/ });
  await assert.rejects(chay(['backup', join(dir, 'copy')], wrong), { code: 1 });
  await assert.rejects(access(join(dir, 'copy')), { code: 'ENOENT' });
  await assert.rejects(chay(['bind-legacy'], wrong), { code: 1 });
  for (const options of [{ HTMART_PRINTER_MODE: 'mistake' }, { HTMART_PRINTER_MODE: 'usb' },
    { HTMART_PRINTER_MODE: 'sim', HTMART_ZT411R_SERIAL: 'ABC123' }]) {
    await assert.rejects(chay(['start'], { ...config, ...options }), { code: 1, stderr: /máy in/i });
  }
  const free = await moMayChu(t, accounts, db, config);
  await free.stop();
});

test('in mặc định tắt, mẫu mã số giữ số 0 đầu và chỉ được gửi khi chọn đúng đích cùng mẫu', async t => {
  const dir = await taoThuMucThu(t);
  const accounts = join(dir, 'accounts.json');
  const db = join(dir, 'db.sqlite');
  const { records, nhanThongTin } = await taoTaiKhoanThu();
  await writeFile(accounts, JSON.stringify(records));
  const config = { HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: db };
  config.HTMART_REFERENCE_ID = (await chay(['init'], config)).stdout.trim();
  const job = { id: 'J1', itemId: 'QA1', sku: 'SKU', barcode: '000000001234', expectedEpc: '000000000000000000000ABC',
    templateId: 'ZT411R-203-B12-N12-v1', printerId: 'ZT411R-SIM' };
  async function open(extra) {
    const server = await moMayChu(t, accounts, db, { ...config, ...extra });
    const login = await mayKhach(server.base)('/auth/login', nhanThongTin.find(u => u.role === 'admin'));
    return { api: mayKhach(server.base, login.token), stop: server.stop };
  }
  let server = await open({});
  await server.api('/skus', { sku: 'SKU', barcodes: ['SKU'] }, 201);
  assert.equal((await server.api('/print-jobs', job, 503)).code, 'PRINT_DISABLED');
  await server.stop();
  server = await open({ HTMART_PRINTER_MODE: 'sim' });
  assert.equal((await server.api('/print-jobs', job, 422)).code, 'UNKNOWN_LABEL_TEMPLATE');
  await server.stop();
  server = await open({ HTMART_PRINTER_MODE: 'sim', HTMART_LABEL_TEMPLATE: job.templateId });
  assert.equal((await server.api('/print-jobs', { ...job, printerId: 'WRONG' }, 422)).code, 'PRINTER_MISMATCH');
  assert.equal((await server.api('/print-jobs', { ...job, barcode: '00000000^XZ1' }, 422)).code, 'INVALID_LABEL_DATA');
  await server.api('/print-jobs', job);
  const printed = await server.api('/print-jobs/J1');
  assert.equal(printed.status, 'awaiting_readback');
  assert.match(printed.intent.zpl, /\^FD000000001234\^FS/);
  const verified = await server.api('/print-jobs/J1/verify', { requestId: 'v1', decoder: 'CODE128', deviceId: 'TC22R',
    barcode: job.barcode, epcs: [job.expectedEpc] });
  assert.equal(verified.status, 'assigned');
  await server.stop();
  server = await open({});
  assert.equal((await server.api('/print-jobs/J1')).status, 'assigned');
});

test('máy in cục bộ theo kho xuất hiện đúng đích và chỉ nhận việc của kho đã gán', async t => {
  const dir = await taoThuMucThu(t);
  const accounts = join(dir, 'accounts.json');
  const db = join(dir, 'db.sqlite');
  const { records, nhanThongTin } = await taoTaiKhoanThu({ haiKho: true });
  await writeFile(accounts, JSON.stringify(records));
  const config = { HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: db };
  config.HTMART_REFERENCE_ID = (await chay(['init'], config)).stdout.trim();
  const templateId = 'ZT411R-203-B12-N12-v1';
  const printerId = 'ZT411R-SIM';
  const backend = await moMayChu(t, accounts, db, { ...config, HTMART_PRINTER_WAREHOUSE_ID: 'KHO-A',
    HTMART_PRINTER_MODE: 'sim', HTMART_LABEL_TEMPLATE: templateId });
  async function login(id) {
    const result = await mayKhach(backend.base)('/auth/login', nhanThongTin.find(user => user.id === id));
    return mayKhach(backend.base, result.token);
  }
  const admin = await login('admin-thu');
  const a = await login('nv-a');
  const b = await login('duyet-b');
  const target = '/warehouses/KHO-A/print-targets';
  assert.deepEqual(await a(target), { printers: [{ warehouseId: 'KHO-A', templateId, printerId }] });
  assert.equal((await b(target, undefined, 403)).code, 'FORBIDDEN');
  assert.deepEqual(await b('/warehouses/KHO-B/print-targets'), { printers: [] });
  await admin('/skus', { sku: 'SKU-IN-LOCAL', barcodes: ['IN-LOCAL'] }, 201);
  const job = { id: 'IN-LOCAL', itemId: 'CT-IN-LOCAL', sku: 'SKU-IN-LOCAL',
    barcode: '000000001234', expectedEpc: '000000000000000000000ABC', templateId, printerId, warehouseId: 'KHO-A' };
  assert.equal((await b('/print-jobs', job, 403)).code, 'FORBIDDEN');
  assert.equal((await b('/print-jobs', { ...job, warehouseId: 'KHO-B' }, 422)).code, 'PRINTER_MISMATCH');
  await a('/print-jobs', job);
  const printed = await a('/print-jobs/IN-LOCAL');
  assert.equal(printed.status, 'awaiting_readback');
  const repeat = await a('/print-jobs', job);
  assert.deepEqual(repeat.intent, printed.intent);
  assert.equal((await a('/print-jobs/IN-LOCAL/verify', { requestId: 'DOC-LOCAL', decoder: 'CODE128',
    deviceId: 'TC22R', barcode: job.barcode, epcs: [job.expectedEpc] })).status, 'assigned');
});

test('phục hồi sổ cũ rồi gắn định danh một lần, giữ dữ liệu cũ và từ chối phục hồi nhầm sổ', async t => {
  const dir = await taoThuMucThu(t);
  const accounts = join(dir, 'accounts.json');
  const db = join(dir, 'warehouse.sqlite');
  const { records, nhanThongTin } = await taoTaiKhoanThu();
  await writeFile(accounts, JSON.stringify(records));
  const { moNhatKy, dauNhatKyCoTaiKhoan } = await import('./nhat-ky-nhap-kho.mjs');
  const journal = moNhatKy(db, () => {});
  journal.ghi(dauNhatKyCoTaiKhoan, {});
  journal.ghi('/skus', { sku: 'LEGACY', barcodes: ['123'] });
  journal.dong();
  const original = await readFile(db);
  const restored = join(dir, 'restored');
  await chay(['restore', dir, restored]);
  const restoredDb = join(restored, 'warehouse.sqlite');
  const config = { HTMART_POC_DB: restoredDb, HTMART_POC_ACCOUNTS: join(restored, 'accounts.json') };
  const id = (await chay(['bind-legacy'], config)).stdout.trim();
  await assert.rejects(chay(['bind-legacy'], config), { code: 1 });
  await assert.rejects(chay(['restore', restored, join(dir, 'wrong')], {
    HTMART_REFERENCE_ID: 'dcac3ba0-a362-4368-b28c-b1ff949e7943',
  }), { code: 1 });
  await assert.rejects(access(join(dir, 'wrong')), { code: 'ENOENT' });
  const server = await moMayChu(t, config.HTMART_POC_ACCOUNTS, restoredDb, { HTMART_REFERENCE_ID: id });
  const login = await mayKhach(server.base)('/auth/login', nhanThongTin.find(u => u.role === 'admin'));
  const receipt = await mayKhach(server.base, login.token)('/receipts', { id: 'PN', warehouseId: 'A',
    lines: [{ sku: 'LEGACY', quantity: 1 }] }, 201);
  assert.equal(receipt.lines[0].sku, 'LEGACY');
  assert.deepEqual(await readFile(db), original);
});

test('hai bản tham chiếu cùng máy giữ riêng phiên, phiếu và việc in khi mã nghiệp vụ trùng nhau', async t => {
  async function taoKhachThu() {
    const dir = await taoThuMucThu(t);
    const accounts = join(dir, 'accounts.json');
    const db = join(dir, 'warehouse.sqlite');
    const { records, nhanThongTin } = await taoTaiKhoanThu();
    await writeFile(accounts, JSON.stringify(records), { mode: 0o600 });
    const { stdout } = await chay(['init'], { HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: db });
    const server = await moMayChu(t, accounts, db, {
      HTMART_REFERENCE_ID: stdout.trim(), HTMART_PRINTER_MODE: 'sim', HTMART_LABEL_TEMPLATE: 'ZT411R-203-B12-N12-v1',
    });
    const admin = nhanThongTin.find(user => user.role === 'admin');
    const { token } = await mayKhach(server.base)('/auth/login', { id: admin.id, password: admin.password });
    const api = mayKhach(server.base, token);
    await api('/skus', { sku: 'SKU-CHUNG', barcodes: ['00042'] }, 201);
    await api('/receipts', { id: 'PN-01', warehouseId: 'KHO-A', lines: [{ sku: 'SKU-CHUNG', quantity: 1 }] }, 201);
    return { api, token, base: server.base };
  }

  const [a, b] = await Promise.all([taoKhachThu(), taoKhachThu()]);
  const phieu = '/receipts/PN-01';
  await mayKhach(b.base, a.token)(phieu, undefined, 401);
  await mayKhach(a.base, b.token)(phieu, undefined, 401);
  const luot = { requestId: 'QUET-01', barcode: '00042' };
  await a.api(phieu + '/scans', luot);
  assert.equal((await b.api(phieu)).lines[0].scanned, 0);
  await b.api(phieu + '/scans', luot);
  await a.api(phieu + '/submit', {});
  await a.api(phieu + '/post', { requestId: 'CHOT-01' });
  const stock = '/warehouses/KHO-A/stock';
  assert.deepEqual((await a.api(stock)).balances, [{ sku: 'SKU-CHUNG', quantity: 1 }]);
  assert.deepEqual((await b.api(stock)).movements, []);

  const job = { id: 'IN-01', sku: 'SKU-CHUNG', itemId: 'ITEM-01', printerId: 'ZT411R-SIM',
    templateId: 'ZT411R-203-B12-N12-v1', barcode: '000000001234', expectedEpc: '000000000000000000000ABC' };
  await a.api('/print-jobs', job);
  assert.equal((await b.api('/print-jobs/IN-01', undefined, 404)).code, 'PRINT_JOB_NOT_FOUND');
  const other = { ...job, barcode: '000000005678', expectedEpc: '000000000000000000000DEF' };
  await b.api('/print-jobs', other);
  for (const [client, expected] of [[a, job], [b, other]]) {
    const printed = await client.api('/print-jobs/IN-01');
    assert.equal(printed.status, 'awaiting_readback');
    assert.equal(printed.expectedEpc, expected.expectedEpc);
    assert.ok(printed.intent.zpl.includes('^FD' + expected.barcode + '^FS'));
  }
});
