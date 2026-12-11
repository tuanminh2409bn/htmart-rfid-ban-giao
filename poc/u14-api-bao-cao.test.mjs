import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { docTrangTinh } from './doc-xlsx-thu.mjs';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { taoTaiKhoanThu } from './tai-khoan-thu.mjs';
import { taoSoTaiKhoan } from './tai-khoan.mjs';

const khoA = '/warehouses/KHO-A';
const khoB = '/warehouses/KHO-B';
const at = '2026-12-04T02:00:00.000Z';
const ky = 'fromDate=2026-12-04&toDate=2026-12-04';
const now = () => new Date(at);
const skuSoLuong = '00042';
const skuCaThe = '00043';
const apiA = '/v1' + khoA;
const apiB = '/v1' + khoB;
const skuName = 'Mẫu số lượng đã duyệt';
const tagAlerts = apiA + '/reports/tag-alerts';
const point = { pointId: 'U14-CUA', readerId: 'U14-DAU-DOC', zoneId: 'U14-VUNG' };
const tem = [1, 2, 3].map(n => ({
  itemId: `U14-CT-${n}`, barcode: `00010${n}`, epc: String(n).padStart(24, '0'),
}));

async function langNghe(t, server) {
  let closed;
  const close = () => closed ??= server[Symbol.asyncDispose]();
  t.after(close);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { base: `http://127.0.0.1:${server.address().port}`, close };
}

function gui(base, token, path, body) {
  const headers = token ? { Authorization: 'Bearer ' + token } : {};
  const signal = AbortSignal.timeout(5000);
  return fetch(base + path, body === undefined ? { headers, signal } : {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal,
  });
}

async function docJson(response, status, path) {
  const result = await response.json();
  assert.equal(response.status, status, `${path} ${JSON.stringify(result)}`);
  return result;
}

function client(base, token) {
  return async (path, body, status = 200) => docJson(await gui(base, token, path, body), status, path);
}

async function nhapDanhMuc(duyet, xem) {
  const id = 'U14-DAU-KY';
  const path = '/catalog-imports/' + id;
  const csv = [
    'type,sku,barcode,itemId,epc,quantity,name,unit,group',
    'sku,00042,000420,,,,Mẫu số lượng,cái,U14',
    'barcode,00042,000421,,,,,,',
    'sku,00043,000430,,,,Mẫu cá thể,cái,U14',
    ...tem.map(({ itemId, barcode, epc }) => `item,00043,${barcode},${itemId},${epc},,,,`),
    'opening,00042,,,,4,,,',
    ...tem.map(({ itemId }) => `opening,00043,,${itemId},,1,,,`),
  ].join('\n');
  const fixture = { id, warehouseId: 'KHO-A', csv };
  assert.equal((await xem('/catalog-imports', fixture, 403)).code, 'FORBIDDEN');
  const preview = await duyet('/catalog-imports', fixture, 201);
  assert.ok(preview.rows.every(row => row.error === undefined), JSON.stringify(preview.rows));
  const approval = { requestId: 'u14-duyet-danh-muc', lines: preview.rows.map(row => row.line) };
  const applied = await duyet(path + '/approve', approval);
  assert.deepEqual(await duyet(path + '/approve', approval), applied);
  assert.equal((await duyet(path)).approval.actorId, 'duyet-a');
  return { id, actorId: applied.approval.actorId, approvedRows: preview.rows.length };
}

async function doiChieuDanhMucVaViTri({ op, managerA, managerAB, b }) {
  const updateId = 'U14-DOI-DANH-MUC';
  const csv = [
    'type,sku,barcode,itemId,epc,quantity,name,unit,group',
    `sku-update,${skuSoLuong},,,,,${skuName},hộp,U14`,
    `barcode,${skuSoLuong},000422,,,,,,`,
  ].join('\n');
  const preview = await op('/catalog-imports', { id: updateId, warehouseId: 'KHO-A', formatVersion: 2, csv }, 201);
  assert.ok(preview.rows.every(row => !row.error));
  const approved = await managerA(`/catalog-imports/${updateId}/approve`, { requestId: 'u14-doi-danh-muc', lines: [2, 3] });
  assert.deepEqual(approved.approval.catalogChanges.map(row => row.type), ['sku-update', 'barcode']);
  assert.equal(approved.approval.catalogChanges[0].after.revision, 1);

  const query = key => apiA + '/catalog/lookup?' + key;
  const product = (await op(query('sku=00042'))).product;
  assert.deepEqual(product, { sku: skuSoLuong, name: skuName, unit: 'hộp', group: 'U14', barcodes: ['000420', '000421', '000422'] });
  assert.deepEqual(await op(query('barcode=000422')), { kind: 'sku', product });
  const item = await op(query('serial=' + tem[0].barcode));
  assert.deepEqual(item.item, { ...tem[0], warehouseId: 'KHO-A' });
  assert.deepEqual(await op(query('epc=' + tem[0].epc)), item);
  assert.equal((await b(query('sku=00042'), undefined, 403)).code, 'FORBIDDEN');

  const locationId = '01';
  const [shelfA, shelfB] = await Promise.all([
    managerA(apiA + '/locations', { locationId, name: 'Kệ A', requestId: 'u14-ke-a' }, 201),
    managerAB(apiB + '/locations', { locationId, name: 'Kệ B', requestId: 'u14-ke-b' }, 201),
  ]);
  assert.deepEqual((await op(apiA + '/locations?limit=1')).locations, [shelfA]);
  assert.deepEqual((await b(apiB + '/locations?limit=1')).locations, [shelfB]);
  assert.equal((await b(apiA + '/locations', undefined, 403)).code, 'FORBIDDEN');
  await op(apiA + '/item-locations', { itemId: tem[0].itemId, fromLocationId: null, toLocationId: locationId, requestId: 'u14-vi-tri-tem' });
  await op(apiA + '/quantity-locations', { sku: skuSoLuong, quantity: 3, fromLocationId: null,
    toLocationId: locationId, requestId: 'u14-vi-tri-so-luong' });
  return { lookup: { product, item }, update: approved.approval, shelves: [shelfA, shelfB] };
}

async function danhDauCanhBao(manager, operator) {
  await manager(apiA + '/control-points', { ...point, requestId: 'u14-tao-cua' }, 201);
  const event = await manager(apiA + '/control-points/simulated-reads', {
    ...point, eventId: 'U14-TEM-LA', direction: 'exit', at, epc: '0000000000000000000000FE',
  });
  assert.equal(event.reason, 'unknownTag');
  const request = { pointId: point.pointId, alertId: event.alertId, requestId: 'u14-xu-ly-tem-la', note: 'Đã kiểm tem giả' };
  const result = await operator(apiA + '/tag-alerts/acknowledge', request);
  assert.deepEqual(result.history, [{ type: 'opened', at }, { type: 'acknowledged', at, actorId: 'nv-a', note: request.note }]);
  return { request, result };
}

async function lapPhieu(operator, type, { id, sku, barcodes, itemIds, destinationWarehouseId, sourceLocationId }) {
  const path = '/receipts/' + id;
  const body = { id, type, warehouseId: 'KHO-A', destinationWarehouseId,
    lines: [{ sku, quantity: barcodes.length, itemIds, sourceLocationId }] };
  assert.equal((await operator(sourceLocationId ? '/v1/receipts' : '/receipts', body, 201)).status, 'draft');
  assert.equal((await operator(path)).status, 'draft');
  if (type === 'inbound') {
    const wrong = await operator(path + '/scans', { requestId: 'u14-barcode-la', barcode: '000499' }, 422);
    assert.equal(wrong.code, 'UNKNOWN_BARCODE');
  }
  for (const [index, barcode] of barcodes.entries()) {
    const scan = { requestId: `${id}-${index + 1}`, barcode };
    const result = await operator(path + '/scans', scan);
    assert.deepEqual(result, { sku, expected: barcodes.length, scanned: index + 1 });
    assert.deepEqual(await operator(path + '/scans', scan), result);
  }
  assert.equal((await operator(path + '/submit', {})).status, 'pending');
  return { path, post: { requestId: `${id}-post` } };
}

async function matPhanHoiSauKhiChot(t, base, token, { path, post }) {
  let upstream;
  let proxyError;
  const proxy = await langNghe(t, createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== path + '/post') return res.writeHead(404).end();
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks));
      upstream = await docJson(await gui(base, token, req.url, payload), 200, req.url);
      res.destroy();
    } catch (error) {
      proxyError = error;
      res.writeHead(502).end();
    }
  }));
  try {
    await assert.rejects(gui(proxy.base, undefined, path + '/post', post), TypeError);
    assert.ifError(proxyError);
    assert.equal(upstream?.status, 'posted');
    return upstream;
  } finally {
    await proxy.close();
  }
}

async function xuat(base, token, path, filename) {
  const response = await gui(base, token, path);
  assert.equal(response.status, 200, path);
  assert.equal(response.headers.get('content-disposition'), `attachment; filename="${filename}"`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  if (filename.endsWith('.csv')) {
    assert.match(response.headers.get('content-type'), /^text\/csv\b/);
    return response.text();
  }
  assert.equal(response.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  return Buffer.from(await response.arrayBuffer());
}

const dongCsv = text => text.trimEnd().split('\r\n').slice(1).map(row => row.split(','));

async function doiChieuBaoCao({ base, a, b, ab, aToken, abToken, bToken, countId, confirmedAlert }) {
  const rootA = khoA + '/reports/';
  const rootB = khoB + '/reports/';
  const filter = `?sku=${skuSoLuong}&${ky}`;
  const nx = await a(rootA + 'stock-movements' + filter);
  assert.deepEqual(nx, { warehouseId: 'KHO-A', rows: [{ sku: skuSoLuong,
    opening: 4, inbound: 3, outbound: 2, transferIn: 0, transferOut: 0, adjustment: 0, closing: 5 }] });
  assert.deepEqual((await b(rootB + 'stock-movements?' + ky)).rows, [{ sku: skuCaThe,
    opening: 0, inbound: 0, outbound: 0, transferIn: 1, transferOut: 0, adjustment: 0, closing: 1 }]);
  assert.deepEqual((await a(rootA + 'stock-movements?sku=00040&' + ky)).rows, []);
  assert.equal((await a(rootA + 'stock-movements?fromDate=2026-12-04', undefined, 400)).code, 'INVALID_REPORT_FILTER');
  const nxFile = 'stock-movements-KHO-A.csv';
  const nxCsv = await xuat(base, aToken, rootA + 'stock-movements/export' + filter, nxFile);
  assert.equal(nxCsv, 'warehouseId,sku,opening,inbound,outbound,transferIn,transferOut,adjustment,closing\r\n' +
    'KHO-A,00042,4,3,2,0,0,0,5\r\n');

  const itemFilter = '?sku=' + skuCaThe;
  const itemsA = await a(rootA + 'stock-by-item' + itemFilter);
  const itemsB = await b(rootB + 'stock-by-item' + itemFilter);
  for (const [result, warehouseId, expected] of [[itemsA, 'KHO-A', tem[0]], [itemsB, 'KHO-B', tem[1]]]) {
    assert.equal(result.warehouseId, warehouseId);
    assert.equal(result.rows.length, 1);
    const [row] = result.rows;
    assert.deepEqual([row.sku, row.quantity, row.trackedQuantity, row.untrackedQuantity], [skuCaThe, 1, 1, 0]);
    assert.deepEqual(row.items.map(({ itemId, barcode, epc }) => ({ itemId, barcode, epc })), [expected]);
  }
  const itemFile = 'stock-by-item-KHO-B.csv';
  const itemCsv = await xuat(base, bToken, rootB + 'stock-by-item/export' + itemFilter, itemFile);
  assert.deepEqual(dongCsv(itemCsv), [['KHO-B', skuCaThe, 'item', '1', tem[1].itemId, tem[1].barcode, tem[1].epc,
    itemsB.rows[0].items[0].tagStatus]]);

  const txnPath = rootA + 'stock-transactions';
  const transactions = await a(txnPath + '?' + ky);
  assert.deepEqual(transactions.rows.map(({ sequence, type, sku, quantity, receiptId, inventoryCountId }) =>
    [sequence, type, sku, quantity, receiptId ?? inventoryCountId]), [
    [5, 'inbound', skuSoLuong, 3, 'U14-NHAP'], [6, 'outbound', skuSoLuong, -2, 'U14-XUAT'],
    [7, 'transferOut', skuCaThe, -1, 'U14-CHUYEN'], [8, 'adjustment', skuCaThe, -1, countId],
  ]);
  assert.equal(transactions.rows[2].counterpartyWarehouseId, undefined);
  assert.equal((await ab(txnPath + '?' + ky)).rows[2].counterpartyWarehouseId, 'KHO-B');
  const txnFile = 'stock-transactions-KHO-A.csv';
  const txnCsv = await xuat(base, aToken, txnPath + '/export?' + ky, txnFile);
  const txnFields = ['sequence', 'postedAt', 'type', 'sku', 'quantity', 'catalogImportId', 'receiptId',
    'inventoryCountId', 'itemId', 'reversalRequestId', 'counterpartyWarehouseId'];
  assert.deepEqual(dongCsv(txnCsv), transactions.rows.map(row => ['KHO-A', ...txnFields.map(key => String(row[key] ?? ''))]));

  const countFilter = '?countId=' + countId;
  const countPath = rootA + 'inventory-discrepancies';
  const count = await ab(countPath + countFilter);
  const countRow = count.sessions[0];
  assert.equal(count.sessions.length, 1);
  assert.deepEqual([countRow.countId, countRow.status, countRow.expectedCount, countRow.observedCount, countRow.matchedCount],
    [countId, 'posted', 2, 2, 1]);
  assert.deepEqual(countRow.rows, [
    { type: 'missing', itemId: tem[2].itemId, adjustment: { fromWarehouseId: 'KHO-A', toWarehouseId: null } },
    { type: 'misplaced', itemId: tem[1].itemId, otherWarehouseId: 'KHO-B' },
    { type: 'unknownEpc', code: 'DEAD' },
  ]);
  assert.deepEqual((await a(countPath + countFilter)).sessions[0].rows.map(row => row.type), ['missing', 'unknownEpc']);
  assert.deepEqual((await a(countPath + '?countId=U14-NOT-FOUND')).sessions, []);
  const countFile = 'inventory-discrepancies-KHO-A.csv';
  const countCsv = await xuat(base, abToken, countPath + '/export' + countFilter, countFile);
  assert.deepEqual(dongCsv(countCsv), [
    ['missing', tem[2].itemId, '', '', 'true', 'KHO-A', ''],
    ['misplaced', tem[1].itemId, '', 'KHO-B', 'false', '', ''],
    ['unknownEpc', '', 'DEAD', '', 'false', '', ''],
  ].map(row => ['KHO-A', countId, 'posted', at, '2', '2', '1', ...row]));

  const id = 'U14-RFID';
  const deviceId = 'U14-DAU-DOC-GIA';
  const runId = 'u14-doc-1';
  await a('/scan-sessions', { id, warehouseId: 'KHO-A', deviceId, runIds: [runId], expectedEpcs: [tem[0].epc] }, 201);
  const scanPath = `/scan-sessions/${id}/observations`;
  const batch = { deviceId, runId, requestId: 'u14-doc-tem', observations: [
    { runId, epc: tem[0].epc, readCount: 3 }, { runId, epc: 'DEAD', readCount: 1 },
  ] };
  const reads = await a(scanPath, batch);
  assert.deepEqual(await a(scanPath, batch), reads);
  const scanReport = rootA + 'scan-history';
  const summary = { sessionId: id, warehouseId: 'KHO-A', deviceId, totalReads: 4, epcCount: 2 };
  assert.deepEqual((await a(scanReport)).sessions, [summary]);
  assert.deepEqual((await b(rootB + 'scan-history')).sessions, []);
  const scan = await a(`${scanReport}/${id}`);
  assert.deepEqual(scan, { ...summary, rows: [
    { epc: tem[0].epc, itemId: tem[0].itemId, sku: skuCaThe, productName: 'Mẫu cá thể', status: 'matched', readCount: 3 },
    { epc: 'DEAD', itemId: null, sku: null, productName: null, status: 'unexpected', readCount: 1 },
  ] });
  const scanFile = `scan-history-KHO-A-${id}.xlsx`;
  const scanXlsx = await xuat(base, aToken, `${scanReport}/${id}/export`, scanFile);
  const xml = docTrangTinh(scanXlsx);
  assert.equal([...xml.matchAll(/<row /g)].length, 3);
  for (const [index, row] of scan.rows.entries()) {
    const rowNo = index + 2;
    assert.ok(xml.includes(`<c r="D${rowNo}" t="inlineStr"><is><t xml:space="preserve">${row.epc}</t>`));
    assert.ok(xml.includes(`<c r="I${rowNo}"><v>${row.readCount}</v></c>`));
  }
  assert.ok(xml.includes(`<c r="F2" t="inlineStr"><is><t xml:space="preserve">${skuCaThe}</t>`));
  const tagFilter = '?' + ky + '&status=acknowledged';
  const tagHistory = await a(tagAlerts + tagFilter);
  assert.deepEqual(tagHistory, { warehouseId: 'KHO-A', page: 1, limit: 50, total: 1, rows: [confirmedAlert] });
  assert.deepEqual((await b(apiB + '/reports/tag-alerts')).rows, []);
  const tagFile = 'tag-alerts-KHO-A.csv';
  const tagCsv = await xuat(base, aToken, tagAlerts + '/export' + tagFilter, tagFile);
  assert.deepEqual(dongCsv(tagCsv), [[
    'KHO-A', point.pointId, confirmedAlert.id, 'simulation', 'acknowledged', 'unknownTag', 'U14-TEM-LA',
    point.readerId, point.zoneId, 'exit', '0000000000000000000000FE', '', '', '', '', at, at, 'nv-a', 'Đã kiểm tem giả',
  ]]);
  for (const path of [rootA + 'stock-movements/export' + filter, rootA + 'stock-by-item/export' + itemFilter,
    txnPath + '/export?' + ky, countPath + '/export' + countFilter, `${scanReport}/${id}/export`, tagAlerts + '/export' + tagFilter]) {
    assert.equal((await b(path, undefined, 403)).code, 'FORBIDDEN');
  }
  return {
    data: { nx, itemsA, itemsB, transactions, count, scan, tagHistory },
    files: { [nxFile]: nxCsv, [itemFile]: itemCsv, [txnFile]: txnCsv, [countFile]: countCsv, [scanFile]: scanXlsx, [tagFile]: tagCsv },
  };
}

test('U14 tự diễn tập API và báo cáo trên hai kho giả, giữ đúng sổ sau mất phản hồi', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-u14-'));
  const tepNhatKy = join(dir, 'u14.sqlite');
  const { records, nhanThongTin } = await taoTaiKhoanThu({ haiKho: true });
  let gio = () => new Date('2026-12-03T09:00:00.000Z');
  let referenceId;
  const open = p33Simulation => langNghe(t, taoMayChuNhapKho({ tepNhatKy, referenceId, taiKhoan: taoSoTaiKhoan(records),
    p33Simulation, gioMayChu: () => gio() }));
  async function login(base, id) {
    const { password } = nhanThongTin.find(profile => profile.id === id);
    return (await client(base)('/auth/login', { id, password })).token;
  }
  let first;
  let restored;
  try {
    const accounts = join(dir, 'accounts.json');
    await writeFile(accounts, JSON.stringify(records), { mode: 0o600 });
    const cli = fileURLToPath(new URL('./ban-cai-tham-chieu.mjs', import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [cli, 'init'], { env: {
      ...process.env, HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: tepNhatKy, HTMART_REFERENCE_ID: '',
    }, timeout: 8000 });
    referenceId = stdout.trim();
    first = await open(true);
    const [opToken, opABToken, managerABToken, bToken, managerAToken] = await Promise.all(
      ['nv-a', 'nv-ab', 'duyet-ab', 'xem-b', 'duyet-a'].map(id => login(first.base, id)),
    );
    const op = client(first.base, opToken);
    const opAB = client(first.base, opABToken);
    const managerAB = client(first.base, managerABToken);
    const viewerB = client(first.base, bToken);
    const managerA = client(first.base, managerAToken);
    const badToken = 'u14-token-khong-hop-le';
    const invalid = await client(first.base, badToken)(khoA + '/stock', undefined, 401);
    assert.equal(invalid.code, 'AUTH_REQUIRED');
    assert.equal((await viewerB(khoA + '/stock', undefined, 403)).code, 'FORBIDDEN');
    assert.deepEqual((await managerA('/warehouses')).warehouses, [{ id: 'KHO-A' }]);
    assert.deepEqual((await viewerB('/warehouses')).warehouses, [{ id: 'KHO-B' }]);
    const catalog = await nhapDanhMuc(managerA, viewerB);
    const openingApis = await doiChieuDanhMucVaViTri({ op, managerA, managerAB, b: viewerB });

    gio = now;
    const confirmed = await danhDauCanhBao(managerA, op);
    const inbound = await lapPhieu(op, 'inbound', { id: 'U14-NHAP', sku: skuSoLuong, barcodes: ['000420', '000421', '000422'] });
    assert.equal((await op(inbound.path + '/post', inbound.post, 403)).code, 'FORBIDDEN');
    const inboundPost = await managerA(inbound.path + '/post', inbound.post);
    assert.equal(inboundPost.status, 'posted');
    assert.deepEqual(await managerA(inbound.path + '/post', inbound.post), inboundPost);
    const outbound = await lapPhieu(op, 'outbound', { id: 'U14-XUAT', sku: skuSoLuong, barcodes: ['000420', '000420'], sourceLocationId: '01' });
    const outboundPost = await managerA(outbound.path + '/post', outbound.post);
    assert.equal(outboundPost.status, 'posted');
    assert.equal(outboundPost.lines[0].sourceLocationId, '01');
    assert.equal((await viewerB(outbound.path, undefined, 403)).code, 'FORBIDDEN');
    const transfer = await lapPhieu(opAB, 'transfer', { id: 'U14-CHUYEN', sku: skuCaThe,
      itemIds: [tem[1].itemId], barcodes: [tem[1].barcode], destinationWarehouseId: 'KHO-B' });
    assert.equal((await managerA(transfer.path + '/post', transfer.post, 403)).code, 'FORBIDDEN');
    assert.equal((await viewerB(transfer.path, undefined, 403)).code, 'FORBIDDEN');
    const dropped = await matPhanHoiSauKhiChot(t, first.base, managerABToken, transfer);
    await first.close();

    restored = await open(false);
    const { base } = restored;
    assert.equal((await client(base, managerABToken)('/auth/me', undefined, 401)).code, 'AUTH_REQUIRED');
    const [aToken, abToken, viewerBToken, operatorToken] = await Promise.all(
      ['duyet-a', 'duyet-ab', 'xem-b', 'nv-a'].map(id => login(base, id)),
    );
    const a = client(base, aToken);
    const ab = client(base, abToken);
    const b = client(base, viewerBToken);
    const operator = client(base, operatorToken);
    assert.deepEqual(await operator(apiA + '/tag-alerts/acknowledge', confirmed.request), confirmed.result);
    assert.deepEqual(await ab(transfer.path), dropped);
    const retries = await Promise.all(Array.from({ length: 3 }, () => ab(transfer.path + '/post', transfer.post)));
    for (const result of retries) assert.deepEqual(result, dropped);
    const conflict = await ab(inbound.path + '/post', transfer.post, 409);
    assert.equal(conflict.code, 'IDEMPOTENCY_CONFLICT');

    const countId = 'U14-KIEM-KE';
    const countPath = '/inventory-counts/' + countId;
    const created = await operator('/inventory-counts', { id: countId, warehouseId: 'KHO-A' }, 201);
    assert.equal(created.expectedCount, 2);
    const countScan = { requestId: 'u14-kiem-ke-quet', barcodes: [tem[0].barcode], epcs: [tem[0].epc, tem[1].epc, 'DEAD'] };
    const observed = await operator(countPath + '/observations', countScan);
    assert.deepEqual(observed.matched, [tem[0].itemId]);
    assert.deepEqual(observed.missing, [tem[2].itemId]);
    assert.equal(observed.observedCount, 1);
    assert.deepEqual(observed.unknown, { barcodes: [], epcs: ['DEAD'] });
    assert.deepEqual(await operator(countPath + '/observations', countScan), observed);
    assert.deepEqual((await ab(countPath)).misplaced, [{ itemId: tem[1].itemId, warehouseId: 'KHO-B' }]);
    const adjust = { requestId: 'u14-kiem-ke-chot', reason: 'Đối chiếu thiếu một cá thể giả', adjustItemIds: [tem[2].itemId] };
    assert.equal((await operator(countPath + '/post', adjust, 403)).code, 'FORBIDDEN');
    const postedCount = await ab(countPath + '/post', adjust);
    assert.equal(postedCount.status, 'posted');
    assert.deepEqual(await ab(countPath + '/post', adjust), postedCount);

    const stockA = await a(khoA + '/stock');
    const stockB = await b(khoB + '/stock');
    assert.deepEqual(stockA.balances, [{ sku: skuSoLuong, quantity: 5 }, { sku: skuCaThe, quantity: 1 }]);
    assert.deepEqual(stockB.balances, [{ sku: skuCaThe, quantity: 1 }]);
    const quantityByLocation = await a(apiA + '/quantity-by-location?sku=' + skuSoLuong);
    const itemsByLocation = await a(apiA + '/stock-by-location?locationId=01');
    assert.deepEqual(quantityByLocation.rows.map(row => [row.locationId, row.quantity]), [[null, 4], ['01', 1]]);
    assert.deepEqual(itemsByLocation.items.map(({ itemId, locationId }) => [itemId, locationId]), [[tem[0].itemId, '01']]);
    assert.deepEqual((await b(apiB + '/stock-by-location?unassigned=true')).items.map(({ itemId, locationId }) =>
      [itemId, locationId]), [[tem[1].itemId, null]]);
    const page1 = await a(khoA + '/stock?limit=1&balancePage=1&movementPage=7');
    const page2 = await a(khoA + '/stock?limit=1&balancePage=2&movementPage=8');
    assert.deepEqual([...page1.balances, ...page2.balances], stockA.balances);
    assert.deepEqual([...page1.movements, ...page2.movements].map(row => row.entryNo), [7, 8]);
    assert.deepEqual(page1.totals, { skus: 2, movements: 8, allMovements: 8, units: '6' });
    assert.deepEqual(page2.totals, page1.totals);
    const ledger = await a(khoA + '/stock?limit=3&sku=00043&ref=U14-CHUYEN');
    assert.deepEqual(ledger.movements.map(row => [row.receiptId, row.quantity]), [['U14-CHUYEN', -1]]);
    assert.deepEqual(stockB.movements.map(row => [row.receiptId, row.quantity]), [['U14-CHUYEN', 1]]);
    assert.equal((await a(khoA + '/stock?limit=0', undefined, 400)).code, 'INVALID_REPORT_FILTER');

    const reports = await doiChieuBaoCao({ base, a, b, ab, aToken, abToken, bToken: viewerBToken, countId, confirmedAlert: confirmed.result });
    const evidenceDir = process.env.HTMART_U14_EVIDENCE_DIR;
    if (evidenceDir) {
      await mkdir(evidenceDir, { recursive: true });
      const files = Object.entries(reports.files);
      await Promise.all(files.map(([name, contents]) => writeFile(join(evidenceDir, name), contents)));
      const evidence = {
        executedAt: new Date().toISOString(), fixtureClock: at, runtime: process.version,
        environment: 'HTTP loopback, SQLite mới qua init bản tham chiếu, đồng hồ thử cố định, hai kho giả, thiết bị và POS mô phỏng',
        apiGroups: ['API01', 'API02', 'API03', 'API04', 'API05', 'API06', 'API07', 'API08'],
        reportGroups: ['stock-movements', 'stock-by-item', 'inventory-discrepancies', 'stock-transactions', 'scan-history/tag-alerts'],
        errors: { badToken: { status: 401, code: invalid.code }, wrongWarehouse: { status: 403, code: 'FORBIDDEN' },
          requestConflict: { status: 409, code: conflict.code }, invalidPagination: { status: 400, code: 'INVALID_REPORT_FILTER' } },
        catalog, openingApis, receipts: [inboundPost, outboundPost, dropped], count: postedCount,
        lostReply: { backendStatus: 200, clientReceivedResponse: false, restart: true, identicalRetries: retries.length },
        stock: { khoA: stockA, khoB: stockB, page1, page2, quantityByLocation, itemsByLocation }, reports: reports.data,
        exports: Object.fromEntries(files.map(([name, contents]) => [name, createHash('sha256').update(contents).digest('hex')])),
      };
      await writeFile(join(evidenceDir, 'ket-qua-u14.json'), JSON.stringify(evidence, null, 2) + '\n');
    }
  } finally {
    try {
      await Promise.all([first?.close(), restored?.close()]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});
