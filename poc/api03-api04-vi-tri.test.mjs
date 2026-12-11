import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { taoDuLieuKhoThu, taoTaiKhoanThu } from './tai-khoan-thu.mjs';
import { taoSoTaiKhoan } from './tai-khoan.mjs';

const a = 'KHO-A';
const b = 'KHO-B';
const sku = 'SKU-THU-U12';
const itemA = { itemId: 'CA-THE-A', sku, barcode: '000101', epc: '00000000000000000000000A', tagStatus: 'active' };
const itemB = { itemId: 'CA-THE-B', sku, barcode: '000102', epc: '00000000000000000000000B', tagStatus: 'active' };
const shelf1 = 'KE-01';
const shelf2 = 'KE-02';
const stock = warehouseId => `/warehouses/${warehouseId}/stock`;
const endpoint = warehouseId => `/v1/warehouses/${warehouseId}`;
const shelves = warehouseId => endpoint(warehouseId) + '/locations';
const placement = warehouseId => endpoint(warehouseId) + '/item-locations';
const items = warehouseId => endpoint(warehouseId) + '/stock-by-location';
const view = (item, locationId = null, locationName = 'Chưa gán vị trí') => ({ ...item, locationId, locationName });

async function testBench(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-api03-api04-'));
  const closed = [];
  t.after(async () => {
    try { await Promise.all(closed.map(close => close())); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
  const accounts = await taoTaiKhoanThu({ haiKho: true });
  return async function open() {
    const server = taoMayChuNhapKho({ tepNhatKy: join(dir, 'vi-tri.sqlite'), taiKhoan: taoSoTaiKhoan(accounts.records) });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    let closing;
    const close = () => closing ??= server[Symbol.asyncDispose]();
    closed.push(close);
    const base = `http://127.0.0.1:${server.address().port}`;
    const client = token => async (path, body, status = 200) => {
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(base + path, { headers, method: body === undefined ? 'GET' : 'POST',
        body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
      const result = await response.json();
      assert.equal(response.status, status, `${path} ${JSON.stringify(result)}`);
      if (path.startsWith('/v1/')) assert.equal(response.headers.get('cache-control'), 'no-store');
      return result;
    };
    const login = async id => (await client()('/auth/login', accounts.nhanThongTin.find(user => user.id === id))).token;
    return { base, login, client, close };
  };
}

async function lapPhieu(request, fields, item) {
  const path = `/receipts/${fields.id}`;
  await request('/receipts', { ...fields, lines: [{ sku: item.sku, quantity: 1, itemIds: [item.itemId] }] }, 201);
  await request(path + '/scans', { requestId: 'scan-' + fields.id, barcode: item.barcode });
  await request(path + '/submit', {});
  await request(path + '/post', { requestId: 'post-' + fields.id });
  return path;
}

async function luuBangChung(name, data, directoryVariable = 'HTMART_API0304_EVIDENCE_DIR') {
  const dir = process.env[directoryVariable];
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), JSON.stringify({ executedAt: new Date().toISOString(), runtime: process.version,
    environment: 'Hai kho giả, backend loopback, SQLite', ...data }, null, 2) + '\n');
}

test('API03/API04 tách kệ hai kho, chuyển kệ một lần và giữ đúng tồn khi mở lại SQLite', async t => {
  const open = await testBench(t);
  const original = await open();
  const [adminToken, managerToken, workerToken, viewerToken] = await Promise.all(
    ['admin-thu', 'duyet-a', 'nv-a', 'xem-b'].map(original.login),
  );
  const admin = original.client(adminToken);
  const manager = original.client(managerToken);
  const worker = original.client(workerToken);
  const viewerB = original.client(viewerToken);
  await taoDuLieuKhoThu(original.base, adminToken);
  await admin('/skus', { sku: 'SKU-SO-LUONG', barcodes: ['000001'] }, 201);
  await admin('/receipts', { id: 'API04-SO-LUONG', warehouseId: a, lines: [{ sku: 'SKU-SO-LUONG', quantity: 1 }] }, 201);
  await admin('/receipts/API04-SO-LUONG/scans', { requestId: 'api04-scan', barcode: '000001' });
  await admin('/receipts/API04-SO-LUONG/submit', {});
  await admin('/receipts/API04-SO-LUONG/post', { requestId: 'api04-post' });
  const stockBefore = await Promise.all([admin(stock(a)), admin(stock(b))]);

  assert.deepEqual(await original.client()(shelves(a), undefined, 401), { code: 'AUTH_REQUIRED' });
  assert.deepEqual(await worker(shelves(a)), { warehouseId: a, locations: [], page: 1, limit: 50, total: 0 });
  assert.deepEqual(await worker(items(a) + '?unassigned=true'), { warehouseId: a, items: [view(itemA)], page: 1, limit: 50, total: 1 });
  assert.deepEqual(await viewerB(items(b)), { warehouseId: b, items: [view(itemB)], page: 1, limit: 50, total: 1 });
  assert.deepEqual(await viewerB(shelves(a), undefined, 403), { code: 'FORBIDDEN' });
  assert.deepEqual(await viewerB(items(a), undefined, 403), { code: 'FORBIDDEN' });
  assert.deepEqual(await admin(shelves('KHO-LA'), undefined, 404), { code: 'WAREHOUSE_NOT_FOUND' });

  const createA = { locationId: shelf1, name: 'Kệ nhận hàng A', requestId: 'api03-ke-a-1' };
  assert.deepEqual(await worker(shelves(a), createA, 403), { code: 'FORBIDDEN' });
  assert.deepEqual(await manager(shelves(b), createA, 403), { code: 'FORBIDDEN' });
  const s1 = await manager(shelves(a), createA, 201);
  assert.deepEqual(s1, { locationId: shelf1, name: createA.name, warehouseId: a });
  assert.deepEqual(await manager(shelves(a), createA, 201), s1);
  assert.deepEqual(await manager(shelves(a), { ...createA, name: 'Tên khác' }, 409), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.deepEqual(await manager(shelves(a), { ...createA, requestId: 'api03-trung-ma' }, 409), { code: 'LOCATION_IN_USE' });
  assert.deepEqual(await manager(shelves(a), { locationId: 'KE-03', name: ' ', requestId: 'api03-ten-loi' }, 400),
    { code: 'INVALID_LOCATION_NAME' });
  const s2 = await manager(shelves(a), { locationId: shelf2, name: 'Kệ chọn hàng A', requestId: 'api03-ke-a-2' }, 201);
  const sB = await admin(shelves(b), { ...createA, name: 'Kệ nhận hàng B', requestId: 'api03-ke-b-1' }, 201);
  assert.deepEqual(await worker(shelves(a) + '?limit=1&page=2'), { warehouseId: a, locations: [s2], page: 2, limit: 1, total: 2 });
  assert.deepEqual(await worker(shelves(a) + '?locationId=KE-01'), { warehouseId: a, locations: [s1], page: 1, limit: 50, total: 1 });
  assert.deepEqual(await viewerB(shelves(b)), { warehouseId: b, locations: [sB], page: 1, limit: 50, total: 1 });

  const assign = { requestId: 'api04-gan-a', itemId: itemA.itemId, fromLocationId: null, toLocationId: shelf1 };
  const put = { ...assign, warehouseId: a };
  assert.deepEqual(await viewerB(placement(b), { ...assign, itemId: itemB.itemId }, 403), { code: 'FORBIDDEN' });
  assert.deepEqual(await worker(placement(a), { ...assign, requestId: createA.requestId }, 409), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.deepEqual(await worker(placement(a), { ...assign, itemId: itemB.itemId }, 404), { code: 'ITEM_NOT_IN_WAREHOUSE' });
  assert.deepEqual(await worker(placement(a), { ...assign, toLocationId: 'KE-LA' }, 404), { code: 'LOCATION_NOT_FOUND' });
  assert.deepEqual(await worker(placement(a), { ...assign, fromLocationId: undefined }, 400), { code: 'INVALID_ID' });
  assert.deepEqual(await worker(placement(a), assign), put);
  assert.deepEqual(await worker(items(a) + '?locationId=KE-01&sku=' + sku),
    { warehouseId: a, items: [view(itemA, shelf1, s1.name)], page: 1, limit: 50, total: 1 });
  assert.deepEqual(await worker(items(a) + '?locationId=KE-01&unassigned=true', undefined, 400), { code: 'INVALID_REPORT_FILTER' });

  const move = { ...assign, requestId: 'api04-doi-ke', fromLocationId: shelf1, toLocationId: shelf2 };
  assert.deepEqual(await worker(placement(a), { ...move, requestId: 'api04-vi-tri-cu', fromLocationId: null }, 409),
    { code: 'ITEM_LOCATION_CHANGED', details: { currentLocationId: shelf1 } });
  assert.deepEqual(await worker(placement(a), move), { ...move, warehouseId: a });
  assert.deepEqual(await worker(placement(a), { ...move, toLocationId: shelf1 }, 409), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.deepEqual(await worker(placement(a), assign), put);
  const after = { warehouseId: a, items: [view(itemA, shelf2, s2.name)], page: 1, limit: 50, total: 1 };
  assert.deepEqual(await worker(items(a)), after);
  assert.deepEqual(await worker(items(a) + '?locationId=KE-01'), { warehouseId: a, items: [], page: 1, limit: 50, total: 0 });
  assert.deepEqual(await worker(items(a) + '?locationId=KE-02&page=2&limit=1'), { warehouseId: a, items: [], page: 2, limit: 1, total: 1 });
  assert.deepEqual(await worker(items(a) + '?sku=SKU-SO-LUONG'), { warehouseId: a, items: [], page: 1, limit: 50, total: 0 });
  assert.deepEqual(await Promise.all([admin(stock(a)), admin(stock(b))]), stockBefore);
  await original.close();

  const resumed = await open();
  assert.deepEqual(await resumed.client(workerToken)(items(a), undefined, 401), { code: 'AUTH_REQUIRED' });
  const [resumedAdmin, resumedWorker] = await Promise.all(['admin-thu', 'nv-a'].map(resumed.login)).then(tokens => tokens.map(resumed.client));
  assert.deepEqual(await resumedWorker(placement(a), move), { ...move, warehouseId: a });
  assert.deepEqual(await resumedWorker(items(a)), after);
  assert.deepEqual(await Promise.all([resumedAdmin(stock(a)), resumedAdmin(stock(b))]), stockBefore);
  const { entries } = await resumedAdmin('/audit-log?requestId=' + move.requestId);
  assert.deepEqual(entries.map(entry => [entry.requestKind, entry.actorId, entry.resourceId, entry.changes.fromLocationId,
    entry.changes.toLocationId]), [['retry', 'nv-a', itemA.itemId, shelf1, shelf2], ['first', 'nv-a', itemA.itemId, shelf1, shelf2]]);

  await luuBangChung('vi-tri-va-ton.json', { shelves: [s1, s2, sB], beforeAssignment: view(itemA),
    afterRestart: after, stockBefore, stockUnchanged: true,
    audit: entries.map(({ requestKind, actorId, resourceId, changes }) => ({ requestKind, actorId, resourceId, changes })),
  });
});

test('API04 không mang kệ sang kho đích và phục hồi đúng kệ cũ khi đảo phiếu', async t => {
  const open = await testBench(t);
  const first = await open();
  const token = await first.login('admin-thu');
  let admin = first.client(token);
  await taoDuLieuKhoThu(first.base, token);
  await admin(shelves(a), { locationId: shelf1, name: 'Kệ nguồn', requestId: 'api03-nguon' }, 201);
  await admin(shelves(b), { locationId: shelf1, name: 'Kệ đích', requestId: 'api03-dich' }, 201);
  const assign = { itemId: itemA.itemId, fromLocationId: null, toLocationId: shelf1, requestId: 'api04-gan-nguon' };
  await admin(placement(a), assign);
  const path = await lapPhieu(admin, { id: 'API04-CHUYEN-KHO', warehouseId: a, destinationWarehouseId: b, type: 'transfer' }, itemA);
  assert.deepEqual((await admin(items(a))).items, []);
  const beforeDestinationAssignment = (await admin(items(b) + '?unassigned=true')).items;
  assert.deepEqual(beforeDestinationAssignment, [view(itemA), view(itemB)]);
  assert.deepEqual((await admin(items(b) + '?locationId=KE-01')).items, []);
  await admin(placement(b), { ...assign, requestId: 'api04-gan-dich' });
  const afterDestinationAssignment = (await admin(items(b) + '?locationId=KE-01')).items;
  assert.deepEqual(afterDestinationAssignment, [view(itemA, shelf1, 'Kệ đích')]);
  await first.close();
  const restored = await open();
  admin = restored.client(await restored.login('admin-thu'));
  await admin(path + '/reverse', { requestId: 'api04-dao-phieu', reason: 'Trả cá thể về đúng kho và kệ trước chuyển' });
  const afterReversal = (await admin(items(a) + '?locationId=KE-01')).items;
  assert.deepEqual(afterReversal, [view(itemA, shelf1, 'Kệ nguồn')]);
  assert.deepEqual((await admin(items(b))).items, [view(itemB)]);
  assert.deepEqual((await admin(stock(a))).balances, [{ sku, quantity: 1 }]);
  assert.deepEqual((await admin(stock(b))).balances, [{ sku, quantity: 1 }]);
  await luuBangChung('dieu-chuyen-va-dao.json', { beforeDestinationAssignment, afterDestinationAssignment, afterReversal,
    restartedBeforeReversal: true, reconciledWarehouseBalances: { [a]: 1, [b]: 1 } });
});

test('API04 hàng số lượng đối soát theo kệ khi gán, đổi kệ, xuất, chuyển kho và đảo phiếu', async t => {
  const open = await testBench(t);
  const first = await open();
  const [adminToken, workerToken, viewerToken] = await Promise.all(['admin-thu', 'nv-a', 'xem-b'].map(first.login));
  let admin = first.client(adminToken);
  const worker = first.client(workerToken);
  const viewer = first.client(viewerToken);
  await taoDuLieuKhoThu(first.base, adminToken);
  const quantityAt = warehouseId => endpoint(warehouseId) + '/quantity-by-location';
  const quantityMoves = warehouseId => endpoint(warehouseId) + '/quantity-locations';
  const beforeRead = await admin(quantityAt(a));
  assert.deepEqual(beforeRead, { warehouseId: a, rows: [], page: 1, limit: 50, total: 0 });

  const inbound = { id: 'SL-NHAP', warehouseId: a, lines: [{ sku, quantity: 10 }] };
  async function prepare(request, path, input) {
    const created = await request(path, input, 201);
    const receipt = '/receipts/' + input.id;
    for (let i = 1; i <= input.lines[0].quantity; i++) {
      await request(receipt + '/scans', { requestId: `scan-${input.id}-${i}`, barcode: '000012' });
    }
    await request(receipt + '/submit', {});
    return { receipt, created };
  }
  const { receipt: inlet } = await prepare(worker, '/receipts', inbound);
  await admin(inlet + '/post', { requestId: 'SL-NHAP-CHOT' });
  await admin(shelves(a), { locationId: shelf1, name: 'Kệ A1', requestId: 'SL-KE-A1' }, 201);
  await admin(shelves(a), { locationId: shelf2, name: 'Kệ A2', requestId: 'SL-KE-A2' }, 201);
  await admin(shelves(b), { locationId: shelf1, name: 'Kệ B1', requestId: 'SL-KE-B1' }, 201);

  const counts = async (warehouse, query = '') => (await admin(quantityAt(warehouse) + query)).rows.map(({ locationId, quantity }) =>
    [locationId, quantity]);
  const reconciled = [];
  async function reconcile(stage, expectedA, expectedB) {
    const results = [];
    for (const [warehouse, placement] of [[a, expectedA], [b, expectedB]]) {
      const rows = await counts(warehouse);
      assert.deepEqual(rows, placement);
      const { balances, movements } = await admin(stock(warehouse));
      const { rows: [report] } = await admin(`/warehouses/${warehouse}/reports/stock-by-item?sku=${sku}`);
      const bulkTotal = rows.reduce((sum, [, quantity]) => sum + quantity, 0);
      assert.equal(bulkTotal, report.untrackedQuantity);
      assert.deepEqual([report.trackedQuantity, report.quantity], [1, bulkTotal + 1]);
      assert.deepEqual(balances, [{ sku, quantity: bulkTotal + 1 }]);
      results.push({ warehouseId: warehouse, locationQuantities: rows, bulkTotal, balances, movements: movements.length });
    }
    reconciled.push({ stage, warehouses: results });
  }
  await reconcile('Tồn cũ chờ gán', [[null, 10]], []);
  const stockBeforePlacement = await admin(stock(a));
  const assign = { sku, quantity: 6, fromLocationId: null, toLocationId: shelf1, requestId: 'SL-GAN' };
  const move = { ...assign, quantity: 2, fromLocationId: shelf1, toLocationId: shelf2, requestId: 'SL-DOI-KE' };
  assert.deepEqual(await viewer(quantityAt(a), undefined, 403), { code: 'FORBIDDEN' });
  assert.deepEqual(await worker(quantityMoves(b), assign, 403), { code: 'FORBIDDEN' });
  assert.deepEqual(await worker(quantityMoves(a), { ...assign, quantity: 1.5 }, 400), { code: 'INVALID_QUANTITY' });
  assert.deepEqual(await worker(quantityMoves(a), { ...assign, quantity: 11 }, 409),
    { code: 'INSUFFICIENT_LOCATION_STOCK', details: { warehouseId: a, sku, locationId: null } });
  assert.deepEqual(await worker(quantityMoves(a), assign), { ...assign, warehouseId: a });
  assert.deepEqual(await worker(quantityMoves(a), move), { ...move, warehouseId: a });
  assert.deepEqual(await worker(quantityMoves(a), move), { ...move, warehouseId: a });
  assert.deepEqual(await worker(quantityMoves(a), { ...move, quantity: 1 }, 409), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.deepEqual(await admin(stock(a)), stockBeforePlacement);
  const split = [[null, 4], [shelf1, 4], [shelf2, 2]];
  await reconcile('Gán và chuyển kệ', split, []);
  assert.deepEqual(await counts(a, '?unassigned=true'), [[null, 4]]);
  assert.deepEqual(await counts(a, `?sku=${sku}&locationId=${shelf2}`), [[shelf2, 2]]);
  const page = await worker(quantityAt(a) + '?limit=1&page=2');
  assert.deepEqual(page, { warehouseId: a, rows: [{ sku, quantity: 4, locationId: shelf1, locationName: 'Kệ A1' }], page: 2, limit: 1, total: 3 });

  function outbound(id, quantity, sourceLocationId) {
    return { id, warehouseId: a, type: 'outbound', lines: [{ sku, quantity, sourceLocationId }] };
  }
  assert.deepEqual(await worker('/receipts', outbound('SL-CU', 1, shelf1), 422), { code: 'UNEXPECTED_RECEIPT_LOCATION' });
  const legacy = await worker('/receipts', outbound('SL-CU', 5), 409);
  assert.deepEqual(legacy, { code: 'INSUFFICIENT_LOCATION_STOCK', details: { warehouseId: a, sku, locationId: null } });
  assert.deepEqual(await worker('/v1/receipts', outbound('SL-KE-SAI', 1, 'KE-LA'), 404), { code: 'LOCATION_NOT_FOUND' });
  assert.deepEqual(await worker('/v1/receipts', { ...inbound, id: 'SL-NHAP-CO-KE',
    lines: [{ sku, quantity: 1, sourceLocationId: shelf1 }] }, 422), { code: 'UNEXPECTED_RECEIPT_LOCATION' });
  const selected = await prepare(worker, '/v1/receipts', outbound('SL-XUAT', 3, shelf1));
  const competed = await prepare(worker, '/v1/receipts', outbound('SL-XUAT-TRANH', 3, shelf1));
  assert.equal(selected.created.lines[0].sourceLocationId, shelf1);
  const posted = await admin(selected.receipt + '/post', { requestId: 'SL-XUAT-CHOT' });
  assert.deepEqual(await admin(selected.receipt + '/post', { requestId: 'SL-XUAT-CHOT' }), posted);
  assert.equal((await admin(stock(a))).movements.at(-1).locationId, shelf1);
  const insufficient = { code: 'INSUFFICIENT_LOCATION_STOCK', details: { warehouseId: a, sku, locationId: shelf1 } };
  assert.deepEqual(await admin(competed.receipt + '/post', { requestId: 'SL-XUAT-TRANH-CHOT' }, 409), insufficient);
  await reconcile('Chốt xuất từ kệ 1', [[null, 4], [shelf1, 1], [shelf2, 2]], []);
  const reverseOut = { requestId: 'SL-XUAT-DAO', reason: 'Hoàn lại kệ đã xuất' };
  await admin(selected.receipt + '/reverse', reverseOut);
  await reconcile('Đảo xuất', split, []);

  const transferInput = { ...outbound('SL-CHUYEN', 2, shelf2), type: 'transfer', destinationWarehouseId: b };
  assert.deepEqual(await worker('/v1/receipts', transferInput, 403), { code: 'FORBIDDEN' });
  const { receipt: transfer } = await prepare(admin, '/v1/receipts', transferInput);
  await admin(transfer + '/post', { requestId: 'SL-CHUYEN-CHOT' });
  await reconcile('Chuyển kho A sang B', [[null, 4], [shelf1, 4]], [[null, 2]]);
  const putAtB = { ...assign, quantity: 1, requestId: 'SL-GAN-KHO-B' };
  await admin(quantityMoves(b), putAtB);
  const reverseTransfer = { requestId: 'SL-CHUYEN-DAO', reason: 'Hoàn lại kệ nguồn' };
  const failedReverse = await admin(transfer + '/reverse', reverseTransfer, 409);
  assert.deepEqual(failedReverse, { code: 'INSUFFICIENT_LOCATION_STOCK', details: { warehouseId: b, sku, locationId: null } });
  await reconcile('Chặn đảo khi hàng kho B đã lên kệ', [[null, 4], [shelf1, 4]], [[null, 1], [shelf1, 1]]);
  await admin(quantityMoves(b), { ...putAtB, fromLocationId: shelf1, toLocationId: null, requestId: 'SL-BO-GAN-KHO-B' });
  const reversed = await admin(transfer + '/reverse', reverseTransfer);
  assert.deepEqual(await admin(transfer + '/reverse', reverseTransfer), reversed);
  await first.close();

  const restored = await open();
  admin = restored.client(await restored.login('admin-thu'));
  assert.deepEqual(await admin(quantityMoves(a), move), { ...move, warehouseId: a });
  assert.deepEqual(await admin(transfer + '/reverse', reverseTransfer), reversed);
  await reconcile('Đảo chuyển kho và mở lại SQLite', split, []);
  const { entries } = await admin('/audit-log?receiptId=SL-CHUYEN');
  assert.ok(entries.some(entry => entry.action === '/v1/receipts'));
  await luuBangChung('ton-so-luong-theo-ke.json', { sku, reconciled, insufficient, failedReverse,
    replayedAfterRestart: true, receipt: reversed }, 'HTMART_API04_BULK_EVIDENCE_DIR');
});
