import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { taoTaiKhoanThu } from './tai-khoan-thu.mjs';
import { taoSoTaiKhoan } from './tai-khoan.mjs';
import { mayInMoPhong } from './worker-in-tem.mjs';
import { mauSo12 } from './zt411-usb.mjs';

const khoA = 'KHO-A';
const khoB = 'KHO-B';
const sku = '00042';
const barcode = '000101';
const epc = '00000000000000000000001A';
const barcodes = ['000420', '00042+ALT & 1'];
const notFound = { code: 'CATALOG_LOOKUP_NOT_FOUND' };
const traCuu = (warehouseId, query = '') =>
  `/v1/warehouses/${warehouseId}/catalog/lookup${query ? '?' + query : ''}`;
const theoMa = (warehouseId, field, value) => traCuu(warehouseId, new URLSearchParams({ [field]: value }));

async function thuMuc(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-api01-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function mo(t, tepNhatKy, accounts) {
  const app = taoMayChuNhapKho({ tepNhatKy, taiKhoan: taoSoTaiKhoan(accounts.records), mayIn: mayInMoPhong(mauSo12) });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  let closed;
  const close = () => closed ??= app[Symbol.asyncDispose]();
  t.after(close);
  const origin = `http://127.0.0.1:${app.address().port}`;
  function client(token) {
    return async (path, body, status = 200) => {
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(origin + path, { headers, body: JSON.stringify(body),
        method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(5000) });
      const result = await response.json();
      assert.equal(response.status, status, `${path} ${JSON.stringify(result)}`);
      if (path.startsWith('/v1/')) assert.equal(response.headers.get('cache-control'), 'no-store');
      return result;
    };
  }
  async function login(id) {
    const { password } = accounts.nhanThongTin.find(profile => profile.id === id);
    const { token } = await client()('/auth/login', { id, password });
    return { request: client(token), token };
  }
  return { client, login, close };
}

async function taoMau(request, tenant) {
  const itemId = 'CT-' + tenant;
  const id = 'API01-MAU';
  const product = { sku, barcodes, name: `Cà phê giả ${tenant}`, unit: 'hộp', group: 'API01' };
  const csv = [
    'type,sku,barcode,itemId,epc,quantity,name,unit,group',
    `sku,${sku},${barcodes[0]},,,,${product.name},${product.unit},${product.group}`,
    `barcode,${sku},${barcodes[1]},,,,,,`,
    `item,${sku},${barcode},${itemId},${epc},,,,`,
    `opening,${sku},,${itemId},,1,,,`,
    `item,${sku},000109,CT-CHO-NHAP,00000000000000000000009A,,,,`,
  ].join('\n');
  const { rows } = await request('/catalog-imports', { id, warehouseId: khoA, csv }, 201);
  assert.ok(rows.every(row => !row.error));
  await request('/catalog-imports/' + id + '/approve', { requestId: id, lines: rows.map(row => row.line) });
  return { product, item: { itemId, barcode, epc, warehouseId: khoA } };
}

async function chotPhieu(request, fields, item) {
  const path = '/receipts/' + fields.id;
  await request('/receipts', { ...fields, lines: [{ sku, quantity: 1, itemIds: [item.itemId] }] }, 201);
  await request(path + '/scans', { requestId: 'scan-' + fields.id, barcode: item.barcode });
  await request(path + '/submit', {});
  assert.equal((await request(path + '/post', { requestId: 'post-' + fields.id })).status, 'posted');
}

async function luuBangChung(name, value) {
  const dir = process.env.HTMART_API01_EVIDENCE_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), JSON.stringify({ executedAt: new Date().toISOString(), runtime: process.version, ...value }, null, 2) + '\n');
}

test('API01 tra đúng bốn loại mã, chặn dữ liệu ngoài kho và tách hai khách trùng mã', async t => {
  const dir = await thuMuc(t);
  const [accountsA, accountsB] = await Promise.all([taoTaiKhoanThu({ haiKho: true }), taoTaiKhoanThu({ haiKho: true })]);
  const dbA = join(dir, 'khach-a.sqlite');
  const [a, b] = await Promise.all([mo(t, dbA, accountsA), mo(t, join(dir, 'khach-b.sqlite'), accountsB)]);
  const [{ request: admin }, { request: onlyA, token: tokenA }, { request: onlyB }, { request: adminB },
    { request: userB, token: tokenB }] = await Promise.all([
    a.login('admin-thu'), a.login('nv-a'), a.login('xem-b'), b.login('admin-thu'), b.login('duyet-a'),
  ]);
  const [mauA, mauB] = await Promise.all([taoMau(admin, 'KHACH-A'), taoMau(adminB, 'KHACH-B')]);
  const bySku = theoMa(khoA, 'sku', sku);
  const byEpc = theoMa(khoA, 'epc', epc.toLowerCase());
  const bySerial = theoMa(khoA, 'serial', barcode);
  const lookups = [];
  for (const [field, value, expected] of [
    ['sku', sku, { kind: 'sku', product: mauA.product }],
    ['barcode', barcodes[0], { kind: 'sku', product: mauA.product }],
    ['barcode', barcodes[1], { kind: 'sku', product: mauA.product }],
    ['barcode', barcode, { kind: 'item', ...mauA }],
    ['serial', barcode, { kind: 'item', ...mauA }],
    ['epc', epc.toLowerCase(), { kind: 'item', ...mauA }],
  ]) {
    const result = await onlyA(theoMa(khoA, field, value));
    assert.deepEqual(result, expected);
    lookups.push({ field, value, result });
  }
  const tenantB = await userB(bySerial);
  assert.deepEqual(tenantB, { kind: 'item', ...mauB });
  assert.deepEqual(await userB(byEpc), tenantB);
  // Authentication happens before a lookup, even with a valid identifier.
  const errors = [];
  for (const [name, request, path, status, code] of [
    ['missing-token', a.client(), bySku, 401, 'AUTH_REQUIRED'],
    ['invalid-token', a.client('A'.repeat(43)), bySku, 401, 'AUTH_REQUIRED'],
    ['tenant-a-token-on-b', b.client(tokenA), bySerial, 401, 'AUTH_REQUIRED'],
    ['tenant-b-token-on-a', a.client(tokenB), byEpc, 401, 'AUTH_REQUIRED'],
    ['warehouse-outside-grant', onlyB, bySku, 403, 'FORBIDDEN'],
    ['unknown-warehouse', admin, theoMa('KHO-UNKNOWN', 'sku', sku), 404, 'WAREHOUSE_NOT_FOUND'],
    ['item-in-other-warehouse', onlyB, theoMa(khoB, 'serial', barcode), 404, notFound.code],
    ['item-in-other-warehouse-as-admin', admin, theoMa(khoB, 'epc', epc), 404, notFound.code],
    ['unknown-serial', onlyA, theoMa(khoA, 'serial', '000199'), 404, notFound.code],
    ['unknown-sku', onlyA, theoMa(khoA, 'sku', '42'), 404, notFound.code],
    ['unknown-epc', onlyA, theoMa(khoA, 'epc', '1A'), 404, notFound.code],
    ['unstocked-item', onlyA, theoMa(khoA, 'serial', '000109'), 404, notFound.code],
    ['sku-barcode-as-serial', onlyA, theoMa(khoA, 'serial', barcodes[0]), 404, notFound.code],
    ['missing-query', onlyA, traCuu(khoA), 400, 'INVALID_LOOKUP_QUERY'],
    ['duplicate-key', onlyA, traCuu(khoA, 'sku=00042&sku=00042'), 400, 'INVALID_LOOKUP_QUERY'],
    ['two-selectors', onlyA, traCuu(khoA, 'sku=00042&serial=000101'), 400, 'INVALID_LOOKUP_QUERY'],
    ['untrusted-tenant-param', onlyA, traCuu(khoA, 'sku=00042&tenantId=KHACH-B'), 400, 'INVALID_LOOKUP_QUERY'],
    ['bad-encoding', onlyA, traCuu(khoA, 'barcode=%FF'), 400, 'INVALID_LOOKUP_QUERY'],
    ['invalid-sku', onlyA, theoMa(khoA, 'sku', '../00042'), 400, 'INVALID_ID'],
    ['invalid-barcode', onlyA, theoMa(khoA, 'barcode', ' 000101'), 400, 'INVALID_BARCODE'],
    ['invalid-epc', onlyA, theoMa(khoA, 'epc', '00XZ'), 400, 'INVALID_EPC'],
  ]) {
    const result = await request(path, undefined, status);
    assert.deepEqual(result, { code });
    errors.push({ name, status, code });
  }
  assert.deepEqual(await onlyB(theoMa(khoB, 'sku', sku)), { kind: 'sku', product: mauA.product });
  assert.equal((await admin(bySku, {}, 404)).code, 'NOT_FOUND');

  const moving = { id: 'API01-CHUYEN', type: 'transfer', warehouseId: khoA, destinationWarehouseId: khoB };
  await chotPhieu(admin, moving, mauA.item);
  assert.deepEqual(await onlyA(bySerial, undefined, 404), notFound);
  assert.deepEqual(await userB(bySerial), tenantB);
  const moved = theoMa(khoB, 'serial', barcode);
  const received = { kind: 'item', ...mauA, item: { ...mauA.item, warehouseId: khoB } };
  const before = await admin('/audit-log');
  assert.deepEqual(await onlyB(moved), received);
  assert.deepEqual(await admin('/audit-log'), before);
  await a.close();

  const reopened = await mo(t, dbA, accountsA);
  assert.deepEqual(await reopened.client(tokenA)(bySku, undefined, 401), { code: 'AUTH_REQUIRED' });
  const { request: restoredB } = await reopened.login('xem-b');
  assert.deepEqual(await restoredB(moved), received);
  await restoredB('/auth/logout', {});
  assert.deepEqual(await restoredB(moved, undefined, 401), { code: 'AUTH_REQUIRED' });
  await luuBangChung('tra-cuu-va-phan-quyen.json', { environment: 'Hai backend HTTP loopback, hai SQLite và tài khoản giả',
    lookups, errors, tenantB, moved: received, checkedAfterRestart: true, lookupWritesToAudit: false });
});

async function xacMinhTem(request, job) {
  const path = '/print-jobs/' + job.id;
  for (let i = 0; i < 100; i++) {
    const { status } = await request(path);
    if (status === 'awaiting_readback') {
      const confirmed = await request(path + '/verify', { requestId: 'xac-minh-' + job.id, deviceId: 'TC22R',
        decoder: 'CODE128', barcode: job.barcode, epcs: [job.expectedEpc] });
      assert.equal(confirmed.status, 'assigned');
      return;
    }
    await wait(10);
  }
  assert.fail(`Máy in mô phỏng chưa sẵn sàng đọc lại ${job.id}.`);
}

test('API01 chỉ tra được tem hiệu lực tại kho hiện tại sau thay tem, xuất kho và đảo phiếu', async t => {
  const dir = await thuMuc(t);
  const accounts = await taoTaiKhoanThu({ haiKho: true });
  const { login } = await mo(t, join(dir, 'tem.sqlite'), accounts);
  const { request } = await login('admin-thu');
  const product = { sku, barcodes: ['000420'], name: null, unit: null, group: null };
  await request('/skus', { sku, barcodes: product.barcodes }, 201);
  const job = { id: 'API01-IN', itemId: 'API01-ITEM', sku, barcode: '000000000021',
    expectedEpc: '000000000000000000000021', printerId: 'ZT411R-SIM', templateId: mauSo12 };
  const replacement = { ...job, id: 'API01-IN-THAY', barcode: '000000000022', expectedEpc: '000000000000000000000022',
    replacesJobId: job.id, reason: 'Cách ly tem cũ trong diễn tập', oldLabelDisposition: 'quarantined' };
  const states = [];
  async function kiem(stage, label, visible) {
    const item = { itemId: label.itemId, warehouseId: khoA, barcode: label.barcode, epc: label.expectedEpc };
    const result = visible ? { kind: 'item', product, item } : notFound;
    for (const [field, value] of [['barcode', item.barcode], ['serial', item.barcode], ['epc', item.epc]]) {
      const status = visible ? 200 : 404;
      assert.deepEqual(await request(theoMa(khoA, field, value), undefined, status), result);
    }
    states.push({ stage, label: label.id, status: visible ? 200 : 404, result });
  }
  await request('/print-jobs', job);
  await kiem('chờ đọc lại lần đầu', job, false);
  await xacMinhTem(request, job);
  await kiem('đã xác minh nhưng chưa nhập kho', job, false);
  await chotPhieu(request, { id: 'API01-NHAP', warehouseId: khoA }, job);
  await kiem('đã nhập kho', job, true);
  const stockBefore = await request(`/warehouses/${khoA}/stock`);
  await request('/print-jobs', replacement);
  await kiem('chờ xác minh tem thay, mã cũ', job, false);
  await kiem('chờ xác minh tem thay, mã mới', replacement, false);
  await xacMinhTem(request, replacement);
  await kiem('đã thay, mã cũ', job, false);
  await kiem('đã thay, mã mới', replacement, true);
  assert.deepEqual(await request(`/warehouses/${khoA}/stock`), stockBefore);
  await chotPhieu(request, { id: 'API01-XUAT', type: 'outbound', warehouseId: khoA }, replacement);
  await kiem('đã xuất kho', replacement, false);
  await request('/receipts/API01-XUAT/reverse', { requestId: 'API01-DAO', reason: 'Hoàn lại cá thể giả' });
  await kiem('đã đảo phiếu xuất', replacement, true);
  await luuBangChung('vong-doi-tem.json', { environment: 'HTTP loopback, SQLite và máy in mô phỏng', states });
});
