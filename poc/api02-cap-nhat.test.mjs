import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { taoDuLieuKhoThu, taoTaiKhoanThu } from './tai-khoan-thu.mjs';
import { taoSoTaiKhoan } from './tai-khoan.mjs';

const kho = 'KHO-A';
const sku = 'SKU-THU-U12';
const epc = '00000000000000000000000A';
const old = { revision: 0, name: 'Vật tư giả U12', unit: 'chiếc', group: 'THU' };
const updated = { revision: 1, name: 'Vật tư mẫu mới', unit: 'hộp', group: '' };
const alias = '000013';
const csv = (...rows) => ['type,sku,barcode,itemId,epc,quantity,name,unit,group', ...rows].join('\n');
const update = (name, unit = updated.unit, group = updated.group, code = sku) =>
  `sku-update,${code},,,,,${name},${unit},${group}`;
const addBarcode = barcode => `barcode,${sku},${barcode},,,,,,`;
const imports = '/catalog-imports';
const batch = id => `${imports}/${id}`;
const stock = warehouseId => `/warehouses/${warehouseId}/stock`;
const lookup = (kind, value) => `/v1/warehouses/${kho}/catalog/lookup?${new URLSearchParams({ [kind]: value })}`;

async function bench(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-api02-'));
  const openServers = [];
  t.after(async () => {
    try { await Promise.all(openServers.map(server => server.close())); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
  async function open(name, accounts) {
    const server = taoMayChuNhapKho({ tepNhatKy: join(dir, `${name}.sqlite`), taiKhoan: taoSoTaiKhoan(accounts.records) });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    let closed;
    const close = () => closed ??= server[Symbol.asyncDispose]();
    const base = `http://127.0.0.1:${server.address().port}`;
    function client(token) {
      return async (path, body, status = 200, { text = false } = {}) => {
        const headers = token ? { Authorization: 'Bearer ' + token } : {};
        const method = body === undefined ? 'GET' : 'POST';
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(base + path, { headers, method, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
        const result = text ? await response.text() : await response.json();
        assert.equal(response.status, status, `${path} ${JSON.stringify(result)}`);
        return result;
      };
    }
    async function login(id) {
      const { password } = accounts.nhanThongTin.find(profile => profile.id === id);
      const { token } = await client()('/auth/login', { id, password });
      return { token, request: client(token) };
    }
    const result = { close, login, client, base };
    openServers.push(result);
    return result;
  }
  return open;
}

async function taoPhienQuet(request, id) {
  const runId = 'doc-' + id;
  await request('/scan-sessions', { id, deviceId: 'RF-THU', warehouseId: kho, runIds: [runId], expectedEpcs: [epc] }, 201);
  await request(`/scan-sessions/${id}/observations`, { runId, deviceId: 'RF-THU', requestId: runId, observations: [{ runId, epc }] });
  return `/warehouses/${kho}/reports/scan-history/${id}`;
}

test('API02 duyệt thông tin và barcode SKU đúng khách, giữ lịch sử và từ chối bản xem trước đã cũ', async t => {
  const open = await bench(t);
  const [accountsA, accountsB] = await Promise.all([taoTaiKhoanThu({ haiKho: true }), taoTaiKhoanThu({ haiKho: true })]);
  const [a, b] = await Promise.all([open('khach-a', accountsA), open('khach-b', accountsB)]);
  const [{ request: admin, token }, { request: user }, { request: manager, token: managerToken }, { request: otherKho },
    { request: viewer }, { request: adminB, token: tokenB }] = await Promise.all([
    a.login('admin-thu'), a.login('nv-a'), a.login('duyet-a'), a.login('duyet-b'), a.login('xem-b'), b.login('admin-thu'),
  ]);
  await Promise.all([taoDuLieuKhoThu(a.base, token), taoDuLieuKhoThu(b.base, tokenB)]);
  const stockBefore = await Promise.all([admin(stock(kho)), admin(stock('KHO-B')), adminB(stock(kho))]);
  const productBefore = (await user(lookup('sku', sku))).product;
  const itemBefore = (await user(lookup('epc', epc))).item;
  const history = await taoPhienQuet(user, 'API02-LICH-SU');
  const historyBefore = await user(history);
  assert.equal(historyBefore.rows[0].productName, old.name);

  const input = { id: 'API02-MAU', warehouseId: kho, formatVersion: 2,
    csv: csv(update(updated.name), addBarcode(alias), addBarcode('000101')) };
  const approver = batch(input.id) + '/approve';
  const approval = { requestId: 'API02-DUYET', lines: [2, 3] };
  const denied = { code: 'FORBIDDEN' };
  assert.deepEqual(await otherKho(imports, input, 403), denied);
  assert.deepEqual(await viewer(imports, { ...input, warehouseId: 'KHO-B' }, 403), denied);
  assert.deepEqual(await b.client(managerToken)(imports, input, 401), { code: 'AUTH_REQUIRED' });
  assert.deepEqual(await adminB(batch(input.id), undefined, 404), { code: 'CATALOG_IMPORT_NOT_FOUND' });
  const preview = await user(imports, input, 201);
  assert.equal(preview.formatVersion, 2);
  assert.equal(preview.status, 'preview');
  assert.deepEqual(preview.rows.map(row => row.previous ?? row.error?.code), [old, undefined, 'BARCODE_IN_USE']);
  assert.deepEqual(await user(imports, input, 201), preview);
  assert.deepEqual(await manager(imports, { ...input, formatVersion: 1 }, 409), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.deepEqual(await otherKho(batch(input.id), undefined, 403), denied);
  assert.deepEqual(await user(approver, approval, 403), denied);
  assert.deepEqual(await otherKho(approver, approval, 403), denied);
  assert.deepEqual(await manager(approver, { ...approval, lines: [2, 3, 4] }, 422), { code: 'INVALID_IMPORT_SELECTION' });
  assert.deepEqual((await user(lookup('sku', sku))).product, productBefore);
  assert.equal((await user(lookup('barcode', alias), undefined, 404)).code, 'CATALOG_LOOKUP_NOT_FOUND');

  const stale = { ...input, id: 'API02-XEM-CU', csv: csv(update('Bản xem trước cũ'), addBarcode('000014')) };
  assert.deepEqual((await user(imports, stale, 201)).rows[0].previous, old);
  const approved = await manager(approver, approval);
  const changes = [{ type: 'sku-update', line: 2, sku, before: old, after: updated }, { type: 'barcode', line: 3, sku, barcode: alias }];
  assert.deepEqual(approved.approval.catalogChanges, changes);
  assert.equal(approved.approval.actorId, 'duyet-a');
  assert.deepEqual(await manager(approver, approval), approved);
  assert.deepEqual(await manager(approver, { ...approval, lines: [2] }, 409), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.deepEqual(await manager(batch(stale.id) + '/approve', approval, 409), { code: 'IDEMPOTENCY_CONFLICT' });
  const staleError = await manager(batch(stale.id) + '/approve', { requestId: 'API02-DUYET-CU', lines: [2, 3] }, 409);
  assert.deepEqual(staleError, { code: 'CATALOG_IMPORT_CONFLICT', details: { errors: [
    { line: 2, code: 'CATALOG_SKU_CHANGED', details: { expectedRevision: 0, currentRevision: 1 } },
  ] } });
  assert.equal((await user(lookup('barcode', '000014'), undefined, 404)).code, 'CATALOG_LOOKUP_NOT_FOUND');

  const productAfter = { ...productBefore, name: updated.name, unit: updated.unit, group: '', barcodes: ['000012', alias] };
  assert.deepEqual(await user(lookup('barcode', alias)), { kind: 'sku', product: productAfter });
  assert.deepEqual(await user(lookup('epc', epc)), { kind: 'item', product: productAfter, item: itemBefore });
  assert.deepEqual((await adminB(lookup('sku', sku))).product, productBefore);
  assert.equal((await adminB(lookup('barcode', alias), undefined, 404)).code, 'CATALOG_LOOKUP_NOT_FOUND');
  const newHistory = await taoPhienQuet(user, 'API02-QUET-SAU');
  assert.equal((await user(newHistory)).rows[0].productName, updated.name);
  assert.deepEqual(await user(history), historyBefore);
  assert.deepEqual(await Promise.all([admin(stock(kho)), admin(stock('KHO-B')), adminB(stock(kho))]), stockBefore);
  const exported = await manager(batch(input.id) + '/export', undefined, 200, { text: true });
  assert.equal(exported, csv(update(updated.name), addBarcode(alias)).replaceAll('\n', '\r\n') + '\r\n');
  await a.close();

  const restored = await open('khach-a', accountsA);
  const { request: resumed } = await restored.login('duyet-a');
  const { request: restoredAdmin } = await restored.login('admin-thu');
  assert.deepEqual(await resumed(approver, approval), approved);
  assert.deepEqual(await resumed(lookup('barcode', alias)), { kind: 'sku', product: productAfter });
  assert.deepEqual(await resumed(history), historyBefore);
  assert.deepEqual(await restoredAdmin(stock(kho)), stockBefore[0]);
  const { entries } = await restoredAdmin('/audit-log?requestId=' + approval.requestId);
  assert.deepEqual(entries.map(entry => [entry.requestKind, entry.actorId, entry.warehouseIds]), [
    ['retry', 'duyet-a', [kho]], ['retry', 'duyet-a', [kho]], ['first', 'duyet-a', [kho]],
  ]);
  assert.deepEqual(entries.map(entry => entry.changes.catalogChanges), [changes, changes, changes]);

  if (process.env.HTMART_API02_EVIDENCE_DIR) {
    const dir = process.env.HTMART_API02_EVIDENCE_DIR;
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'duyet-cap-nhat.json'), JSON.stringify({ executedAt: new Date().toISOString(), runtime: process.version,
      environment: 'Hai khách giả, hai SQLite, HTTP loopback', preview, approved, productBefore, productAfter, staleError,
      stockBefore, stockUnchanged: true, tenantIsolated: true, oldScanNameAfterRestart: historyBefore.rows[0].productName,
      audit: entries.map(({ requestKind, actorId, warehouseIds, sequence }) => ({ requestKind, actorId, warehouseIds, sequence })),
    }, null, 2) + '\n');
    await writeFile(join(dir, 'API02-MAU.csv'), exported);
  }
});

test('API02 giữ định dạng cũ, từ chối trùng mã phát sinh khi duyệt và chặn ghi tồn qua định dạng cập nhật', async t => {
  const open = await bench(t);
  const accounts = await taoTaiKhoanThu();
  const { base, login } = await open('kiem-xung-dot', accounts);
  const { request, token } = await login('admin-thu');
  await taoDuLieuKhoThu(base, token);
  await request('/skus', { sku: 'SKU-KHAC', barcodes: ['SKU-KHAC'] }, 201);
  const legacy = { id: 'API02-DINH-DANG-CU', warehouseId: kho, csv: csv(update(updated.name), addBarcode(alias)) };
  assert.equal((await request(imports, legacy, 201)).rows[0].error.code, 'INVALID_CATALOG_ROW_TYPE');
  assert.deepEqual(await request(imports, { ...legacy, id: 'INVALID-VERSION', formatVersion: '2' }, 400),
    { code: 'INVALID_CATALOG_FORMAT_VERSION' });
  const invalid = await request(imports, { id: 'API02-LOI-DONG', warehouseId: kho, formatVersion: 2, csv: csv(
    update(updated.name), update('Dòng sửa trùng SKU'), update('Tên thử', 'hộp', 'THU', 'MA-LA'),
    update('Thiếu đơn vị', '', '', 'SKU-KHAC'), `opening,${sku},,,,7,,,`, addBarcode('000102'),
  ) }, 201);
  assert.deepEqual(invalid.rows.map(row => row.error?.code), [undefined, 'SKU_UPDATE_ALREADY_LISTED', 'UNKNOWN_SKU',
    'INVALID_CATALOG_FIELD', 'INVALID_CATALOG_ROW_TYPE', 'BARCODE_IN_USE']);
  const waiting = { ...legacy, id: 'API02-MA-DEN-TRUOC', formatVersion: 2 };
  assert.ok((await request(imports, waiting, 201)).rows.every(row => !row.error));
  const before = await request(stock(kho));
  await request('/skus', { sku: 'SKU-CHIEM-MA', barcodes: [alias] }, 201);
  const rejected = await request(batch(waiting.id) + '/approve', { requestId: 'API02-TRUNG-MA', lines: [2, 3] }, 409);
  assert.deepEqual(rejected, { code: 'CATALOG_IMPORT_CONFLICT', details: { errors: [{ line: 3, code: 'BARCODE_IN_USE' }] } });
  assert.equal((await request(batch(waiting.id))).status, 'preview');
  assert.equal((await request(lookup('sku', sku))).product.name, old.name);
  assert.deepEqual(await request(stock(kho)), before);
});
