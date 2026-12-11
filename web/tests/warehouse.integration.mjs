import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { htmartApi } from '../src/lib/api.ts';
import { matchesTransferReceipt, validateCreateTransferReceiptInput } from '../src/lib/receipts.ts';

const repo = new URL('../../', import.meta.url);
const web = new URL('../', import.meta.url);
const run = promisify(execFile);
const fetchHttp = globalThis.fetch;
const warehouseA = 'KHO-A';
const warehouseB = 'KHO-B';

test('API01 tra cứu qua Next.js giữ nguyên số 0 đầu và kiểm quyền kho', async t => {
  const bench = await startBench(t, '--hai-kho');
  const viewerB = await bench.login('xem-b');
  const onlyA = await bench.login('nv-a');
  const lookup = (warehouse, query, auth) => fetch(`/api/backend/v1/warehouses/${warehouse}/catalog/lookup?${query}`,
    { headers: auth ? { Authorization: 'Bearer ' + auth } : {} });
  const forA = await lookup(warehouseA, 'serial=000101', onlyA);
  assert.equal(forA.status, 200);
  assert.equal(forA.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await forA.json(), { kind: 'item', product: {
    sku: 'SKU-THU-U12', barcodes: ['000012'], name: 'Vật tư giả U12', unit: 'chiếc', group: 'THU',
  }, item: { itemId: 'CA-THE-A', warehouseId: warehouseA, barcode: '000101', epc: '00000000000000000000000A' } });
  for (const [query, warehouse, token, status, code] of [
    ['serial=000101', warehouseA, undefined, 401, 'AUTH_REQUIRED'],
    ['serial=000101', warehouseA, viewerB, 403, 'FORBIDDEN'],
    ['serial=000101', warehouseB, viewerB, 404, 'CATALOG_LOOKUP_NOT_FOUND'],
    ['sku=SKU-THU-U12&sku=SKU-THU-U12', warehouseA, onlyA, 400, 'INVALID_LOOKUP_QUERY'],
  ]) {
    const response = await lookup(warehouse, query, token);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { code });
  }
});

test('API02 duyệt qua Next.js giữ đúng một lần cập nhật sau mất phản hồi và khởi động lại', async t => {
  const bench = await startBench(t, '--hai-kho');
  const manager = await bench.login('duyet-a');
  const worker = await bench.login('nv-a');
  const stockBefore = await htmartApi.getWarehouseStock(manager, warehouseA);
  const input = { id: 'API02-PROXY', warehouseId: warehouseA, formatVersion: 2, csv: [
    'type,sku,barcode,itemId,epc,quantity,name,unit,group',
    'sku-update,SKU-THU-U12,,,,,Tên thử qua web,hộp,API02',
    'barcode,SKU-THU-U12,000013,,,,,,',
  ].join('\n') };
  const preview = await htmartApi.createCatalogImport(worker, input);
  assert.deepEqual(preview.rows.map(row => row.error), [undefined, undefined]);
  assert.equal(preview.rows[0].previous.revision, 0);
  const choice = { requestId: 'API02-MAT-PHAN-HOI', lines: [2, 3] };
  const path = `/catalog-imports/${input.id}/approve`;
  await assert.rejects(htmartApi.approveCatalogImport(worker, input.id, choice), { status: 403 });

  bench.dropNextResponse(path);
  await assert.rejects(htmartApi.approveCatalogImport(manager, input.id, choice), { status: 502 });
  await bench.restart();
  await assert.rejects(htmartApi.getCatalogImport(manager, input.id), { status: 401 });
  const restored = await bench.login('duyet-a');
  const saved = await htmartApi.getCatalogImport(restored, input.id);
  assert.equal(saved.status, 'approved');
  assert.deepEqual(await htmartApi.approveCatalogImport(restored, input.id, choice), saved);
  bench.assertReplay(path, choice, 2);
  assert.deepEqual(saved.approval.catalogChanges.map(change => change.type), ['sku-update', 'barcode']);
  assert.equal(saved.approval.catalogChanges[0].after.revision, 1);
  const later = await htmartApi.createCatalogImport(restored, { ...input, id: 'API02-PROXY-DOC-LAI' });
  assert.equal(later.rows[0].previous.revision, 1);
  assert.equal(later.rows[1].error.code, 'BARCODE_IN_USE');
  const response = await fetch(`/api/backend/v1/warehouses/${warehouseA}/catalog/lookup?barcode=000013`,
    { headers: { Authorization: 'Bearer ' + restored } });
  assert.equal(response.status, 200);
  const lookup = await response.json();
  assert.deepEqual(lookup, { kind: 'sku', product: {
    sku: 'SKU-THU-U12', name: 'Tên thử qua web', unit: 'hộp', group: 'API02', barcodes: ['000012', '000013'],
  } });
  assert.deepEqual(await htmartApi.getWarehouseStock(restored, warehouseA), stockBefore);

  if (process.env.HTMART_API02_EVIDENCE_DIR) {
    const dir = process.env.HTMART_API02_EVIDENCE_DIR;
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'mat-phan-hoi-qua-web.json'), JSON.stringify({ executedAt: new Date().toISOString(),
      environment: 'Next.js production, backend loopback, SQLite giả', clientStatus: 502, firstBackendStatus: 200,
      restarted: true, identicalRequests: 2, saved, verifiedRevision: later.rows[0].previous.revision,
      lookup, stockUnchanged: true }, null, 2) + '\n');
  }
});

test('API03/API04 chuyển kệ qua Next.js khi mất phản hồi và phát lại SQLite', async t => {
  const bench = await startBench(t, '--hai-kho');
  const manager = await bench.login('duyet-a');
  const worker = await bench.login('nv-a');
  const viewer = await bench.login('xem-b');
  const root = `/v1/warehouses/${warehouseA}`;
  const stock = root + '/stock-by-location';
  const path = root + '/item-locations';
  const request = (token, route, body) => fetch('/api/backend' + route, { method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const before = await htmartApi.getWarehouseStock(worker, warehouseA);
  for (const locationId of ['01', '02']) {
    const input = { locationId, name: 'Kệ ' + locationId, requestId: 'tao-ke-' + locationId };
    assert.equal((await request(manager, root + '/locations', input)).status, 201);
  }
  assert.equal((await request(viewer, stock)).status, 403);
  const assign = { itemId: 'CA-THE-A', requestId: 'gan-ke-01', fromLocationId: null, toLocationId: '01' };
  assert.equal((await request(worker, path, assign)).status, 200);
  const move = { ...assign, requestId: 'doi-ke-02', fromLocationId: '01', toLocationId: '02' };
  bench.dropNextResponse(path);
  const failed = await request(worker, path, move);
  assert.equal(failed.status, 502);
  await bench.restart();
  const resumed = await bench.login('nv-a');
  const retry = await request(resumed, path, move);
  assert.equal(retry.status, 200);
  const acknowledged = await retry.json();
  assert.deepEqual(acknowledged, { ...move, warehouseId: warehouseA });
  bench.assertReplay(path, move, 2);
  const result = await request(resumed, stock + '?locationId=02');
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const atShelf = await result.json();
  assert.deepEqual(atShelf.items.map(item => [item.itemId, item.locationId, item.locationName, item.barcode, item.epc]), [
    ['CA-THE-A', '02', 'Kệ 02', '000101', '00000000000000000000000A'],
  ]);
  assert.equal(atShelf.total, 1);
  assert.deepEqual(await htmartApi.getWarehouseStock(resumed, warehouseA), before);

  const dir = process.env.HTMART_API0304_EVIDENCE_DIR;
  if (dir) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'mat-phan-hoi-qua-web.json'), JSON.stringify({ executedAt: new Date().toISOString(),
      environment: 'Next.js production, backend loopback, SQLite giả', clientStatus: 502, firstBackendStatus: 200,
      restarted: true, identicalRequests: 2, acknowledged, atShelf, stockUnchanged: true }, null, 2) + '\n');
  }
});

test('API04 hàng số lượng qua Next.js giữ đúng kệ sau mất phản hồi chuyển kệ và chốt xuất', async t => {
  const bench = await startBench(t, '--hai-kho');
  const manager = await bench.login('duyet-a');
  const worker = await bench.login('nv-a');
  const sku = 'SKU-THU-U12';
  const root = `/v1/warehouses/${warehouseA}`;
  const quantityMove = root + '/quantity-locations';
  const request = (token, path, body) => fetch('/api/backend' + path, { method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  async function json(token, path, body, status = 200) {
    const response = await request(token, path, body);
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  for (const locationId of ['01', '02']) {
    await json(manager, root + '/locations', { locationId, name: 'Kệ ' + locationId, requestId: 'sl-tao-' + locationId }, 201);
  }

  async function scanAndSubmit(id, count) {
    const path = '/receipts/' + id;
    for (let i = 1; i <= count; i++) await json(worker, path + '/scans', { requestId: `${id}-${i}`, barcode: '000012' });
    await json(worker, path + '/submit', {});
    return path + '/post';
  }
  await json(worker, '/receipts', { id: 'SL-WEB-NHAP', warehouseId: warehouseA, lines: [{ sku, quantity: 8 }] }, 201);
  await json(manager, await scanAndSubmit('SL-WEB-NHAP', 8), { requestId: 'chot-sl-nhap' });

  const assign = { sku, quantity: 6, fromLocationId: null, toLocationId: '01', requestId: 'sl-gan-01' };
  await json(worker, quantityMove, assign);
  const move = { ...assign, quantity: 4, fromLocationId: '01', toLocationId: '02', requestId: 'sl-chuyen-02' };
  bench.dropNextResponse(quantityMove);
  await json(worker, quantityMove, move, 502);
  const outbound = await json(worker, '/v1/receipts', { id: 'SL-WEB-XUAT', type: 'outbound', warehouseId: warehouseA,
    lines: [{ sku, quantity: 2, sourceLocationId: '02' }] }, 201);
  assert.equal(outbound.lines[0].sourceLocationId, '02');
  const postPath = await scanAndSubmit(outbound.id, 2);
  const post = { requestId: 'sl-xuat-chot' };
  bench.dropNextResponse(postPath);
  await json(manager, postPath, post, 502);

  await bench.restart();
  const restoredManager = await bench.login('duyet-a');
  const restoredWorker = await bench.login('nv-a');
  assert.deepEqual(await json(restoredWorker, quantityMove, move), { ...move, warehouseId: warehouseA });
  const replayed = await json(restoredManager, postPath, post);
  assert.equal(replayed.status, 'posted');
  bench.assertReplay(quantityMove, move, 2);
  bench.assertReplay(postPath, post, 2);

  const saved = await json(restoredWorker, root + '/quantity-by-location?sku=' + sku);
  assert.deepEqual(saved.rows.map(row => [row.locationId, row.quantity]), [[null, 2], ['01', 2], ['02', 2]]);
  const stock = await htmartApi.getWarehouseStock(restoredWorker, warehouseA);
  assert.deepEqual(stock.balances, [{ sku, quantity: 7 }]);
  assert.deepEqual(stock.movements.filter(row => row.receiptId === outbound.id), [
    { receiptId: outbound.id, sku, quantity: -2, locationId: '02' },
  ]);
  const dir = process.env.HTMART_API04_BULK_EVIDENCE_DIR;
  if (dir) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'mat-phan-hoi-qua-web.json'), JSON.stringify({ executedAt: new Date().toISOString(),
      environment: 'Next.js production, backend loopback, SQLite giả', clientStatuses: [502, 502], upstreamStatuses: [200, 200],
      restarted: true, replays: { move, post }, rows: saved.rows, stock, receipt: replayed }, null, 2) + '\n');
  }
});

test('F11 P33 xác nhận cảnh báo qua Next.js sau mất phản hồi, CSV giữ đúng lịch sử', async t => {
  const bench = await startBench(t, '--hai-kho', '--p33-simulation');
  const manager = await bench.login('duyet-a');
  const worker = await bench.login('nv-a');
  const viewer = await bench.login('xem-b');
  const root = `/v1/warehouses/${warehouseA}`;
  const ack = root + '/tag-alerts/acknowledge';
  const request = (token, path, body) => fetch('/api/backend' + path, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  async function json(token, path, body, status = 200) {
    const response = await request(token, path, body);
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  const filters = { status: 'acknowledged' };
  const exportHistory = token => htmartApi.exportTagAlertsCsv(token, warehouseA, filters);
  const point = { pointId: 'CUA-WEB', readerId: 'DOC-WEB', zoneId: 'VUNG-WEB' };
  const initialStock = await htmartApi.getWarehouseStock(worker, warehouseA);
  await json(manager, root + '/control-points', { ...point, requestId: 'tao-cua-web' }, 201);
  const epc = '0000000000000000000000AB';
  const initial = await json(manager, root + '/control-points/simulated-reads', {
    ...point, eventId: 'P33-WEB-TEM-LA', epc, direction: 'exit', at: new Date().toISOString(),
  });
  assert.equal(initial.reason, 'unknownTag');
  assert.equal((await htmartApi.listTagAlerts(worker, warehouseA, { status: 'open', page: 1, limit: 1 })).total, 1);
  assert.deepEqual((await htmartApi.listTagAlerts(worker, warehouseA, { status: 'open', page: 2, limit: 1 })).rows, []);
  await assert.rejects(htmartApi.listTagAlerts(viewer, warehouseA), { status: 403, code: 'FORBIDDEN' });
  const body = { pointId: point.pointId, alertId: initial.alertId, requestId: 'web-xac-nhan-p33', note: 'Đã kiểm tem tại cửa thử' };
  bench.dropNextResponse(ack);
  await assert.rejects(htmartApi.acknowledgeTagAlert(worker, warehouseA, body), { status: 502 });
  const before = await htmartApi.listTagAlerts(worker, warehouseA, filters);
  const csv = await exportHistory(worker);
  assert.equal(csv.filename, `tag-alerts-${warehouseA}.csv`);
  await bench.restart();
  const reopened = await bench.login('nv-a');
  assert.deepEqual(await htmartApi.acknowledgeTagAlert(reopened, warehouseA, body), before.rows[0]);
  bench.assertReplay(ack, body, 2);
  const after = await htmartApi.listTagAlerts(reopened, warehouseA, filters);
  assert.deepEqual(after, before);
  assert.equal(after.rows.length, 1);
  assert.deepEqual(after.rows[0].history.map(row => row.type), ['opened', 'acknowledged']);
  assert.equal(after.rows[0].history[1].actorId, 'nv-a');
  assert.deepEqual(await exportHistory(reopened), csv);
  assert.ok(csv.csv.includes(epc));
  assert.ok(csv.csv.includes(body.note));
  assert.deepEqual(await htmartApi.getWarehouseStock(reopened, warehouseA), initialStock);

  const dir = process.env.HTMART_P33_EVIDENCE_DIR;
  if (dir) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'mat-phan-hoi-qua-web.json'), JSON.stringify({ executedAt: new Date().toISOString(),
      environment: 'Next.js production, backend loopback, SQLite giả', clientStatus: 502, firstBackendStatus: 200,
      restarted: true, identicalRequests: 2, reportAfterRestart: after, csvMatchedAfterRestart: true, stockUnchanged: true,
    }, null, 2) + '\n');
  }
});

test('In tem qua Next.js chọn đúng kho và gửi lại cùng tác vụ sau mất phản hồi', async t => {
  const bench = await startBench(t, '--hai-kho', '--print-simulation');
  const operator = await bench.login('nv-a');
  const wrongWarehouse = await bench.login('duyet-b');
  const targets = await htmartApi.listPrintTargets(operator, warehouseA);
  assert.deepEqual(targets.printers, [{ warehouseId: warehouseA, printerId: 'ZT411R-SIM', templateId: 'ZT411R-203-B12-N12-v1' }]);
  assert.deepEqual(await htmartApi.listPrintTargets(wrongWarehouse, warehouseB), { printers: [] });
  await assert.rejects(htmartApi.listPrintTargets(wrongWarehouse, warehouseA), { status: 403 });
  const job = { ...targets.printers[0], id: 'IN-WEB-THU', itemId: 'CT-IN-WEB-THU', sku: 'SKU-THU-U12',
    barcode: '000000003142', expectedEpc: '000000000000000000000ABC' };
  async function waitForPrint(token, id) {
    let current = await htmartApi.getPrintJob(token, id);
    for (let attempt = 0; attempt < 20 && ['queued', 'sending'].includes(current.status); attempt++) {
      await wait(25);
      current = await htmartApi.getPrintJob(token, id);
    }
    assert.equal(current.status, 'awaiting_readback');
    return current;
  }
  await assert.rejects(htmartApi.createPrintJob(wrongWarehouse, job), { status: 403 });
  await assert.rejects(htmartApi.getPrintJob(operator, job.id), { status: 404 });
  bench.dropNextResponse('/print-jobs');
  await assert.rejects(htmartApi.createPrintJob(operator, job), { status: 502 });
  const printed = await waitForPrint(operator, job.id);
  assert.equal(printed.confirmation.after.valid - printed.intent.before.valid, 1);
  assert.deepEqual(await htmartApi.createPrintJob(operator, job), printed);
  bench.assertReplay('/print-jobs', job, 2);
  await assert.rejects(htmartApi.createPrintJob(operator, { ...job, barcode: '000000003143' }), { status: 409 });
  await assert.rejects(htmartApi.getPrintJob(wrongWarehouse, job.id), { status: 403 });
  const path = `/print-jobs/${job.id}/verify`;
  const readback = { requestId: 'doc-in-web-thu', deviceId: 'TC22R', decoder: 'CODE128',
    barcode: job.barcode, epcs: [job.expectedEpc] };
  bench.dropNextResponse(path);
  await assert.rejects(htmartApi.verifyPrintJob(operator, job.id, readback), { status: 502 });
  await bench.restart();
  const reopened = await bench.login('nv-a');
  const assigned = await htmartApi.getPrintJob(reopened, job.id);
  assert.equal(assigned.status, 'assigned');
  assert.deepEqual(assigned.readback, readback);
  assert.deepEqual(await htmartApi.verifyPrintJob(reopened, job.id, readback), assigned);
  bench.assertReplay(path, readback, 2);

  const broken = { ...job, id: 'IN-WEB-LOI', itemId: 'CT-IN-WEB-LOI',
    barcode: '000000003144', expectedEpc: '000000000000000000000ABD' };
  await htmartApi.createPrintJob(reopened, broken);
  await waitForPrint(reopened, broken.id);
  assert.equal((await htmartApi.rejectPrintJob(reopened, broken.id,
    { requestId: 'loai-tem-web-thu', reason: 'Mã vạch in bị nhòe' })).status, 'rejected');
  const replacement = { ...broken, id: 'IN-WEB-THAY', replacesJobId: broken.id, reason: 'Đã cách ly tem lỗi',
    barcode: '000000003145', expectedEpc: '000000000000000000000ABE', oldLabelDisposition: 'quarantined' };
  assert.equal((await htmartApi.createPrintJob(reopened, replacement)).replacesJobId, broken.id);
  assert.equal((await htmartApi.getPrintJob(reopened, broken.id)).replacedByJobId, replacement.id);

  const dir = process.env.HTMART_PRINT_UI_EVIDENCE_DIR;
  if (dir) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'in-tem-qua-proxy.json'), JSON.stringify({
      executedAt: new Date().toISOString(), printer: 'simulation', wrongWarehouseHttp: 403, conflictingJobHttp: 409,
      upstreamAcceptedThenResponseLost: ['create', 'verify'], identicalCreateRequests: 2, identicalVerifyRequests: 2,
      printerCounterDelta: printed.confirmation.after.valid - printed.intent.before.valid,
      readback: { barcode: job.barcode, epcs: [job.expectedEpc], statusAfterRestart: assigned.status }, replacement,
    }, null, 2) + '\n');
  }
});

test('P31 giữ xác nhận cảnh báo qua Next.js khi mất phản hồi và khởi động lại', async t => {
  const bench = await startBench(t, '--p31-canh-bao');
  const operator = await bench.login('nv-a');
  const viewer = await bench.login('xem-b');
  const manager = await bench.login('duyet-a');
  const path = '/warehouses/KHO-A/stock-alerts/acknowledge';
  const initial = await htmartApi.listStockAlerts(manager, warehouseA);
  assert.deepEqual(initial.alerts.map(alert => [alert.status, alert.quantity]), [['open', 1], ['recovered', 2]]);
  const alertId = initial.alerts[0].id;
  const body = { alertId, requestId: 'p31-phan-hoi-mat', note: 'Kho đang bổ sung hàng' };
  await assert.rejects(htmartApi.listStockAlerts(viewer, warehouseA), { status: 403 });
  await assert.rejects(htmartApi.acknowledgeStockAlert(viewer, warehouseB, body), { status: 403 });
  assert.deepEqual((await htmartApi.listStockAlerts(viewer, warehouseB)).alerts.map(alert =>
    [alert.status, alert.quantity]), [['open', 2]]);
  await htmartApi.setStockAlertRule(manager, warehouseA, { sku: 'SKU-THU-U12', threshold: 1, requestId: 'nguong-khong-doi' });
  assert.deepEqual(await htmartApi.listStockAlerts(manager, warehouseA), initial);

  bench.dropNextResponse(path);
  await assert.rejects(htmartApi.acknowledgeStockAlert(operator, warehouseA, body), { status: 502 });
  const acknowledged = await htmartApi.acknowledgeStockAlert(operator, warehouseA, body);
  bench.assertReplay(path, body, 2);
  assert.equal(acknowledged.status, 'acknowledged');
  assert.equal(acknowledged.history.filter(event => event.type === 'acknowledged').length, 1);
  assert.equal(acknowledged.history.at(-1).actorId, 'nv-a');
  await bench.restart();
  let expired = false;
  await assert.rejects(htmartApi.listStockAlerts(operator, warehouseA, { onUnauthorized: () => { expired = true; } }),
    { status: 401 });
  assert.equal(expired, true);
  const restored = await bench.login('nv-a');
  assert.deepEqual(await htmartApi.acknowledgeStockAlert(restored, warehouseA, body), acknowledged);
  assert.deepEqual((await htmartApi.listStockAlerts(restored, warehouseA)).alerts, [acknowledged, initial.alerts[1]]);
  bench.assertReplay(path, body, 3);
});

test('F11 theo kỳ dùng cùng bộ lọc JSON và CSV qua proxy Next.js, giữ quyền và dữ liệu sau restart', async t => {
  const bench = await startBench(t, '--f11-theo-ky');
  const filters = { sku: '00042', fromDate: '2026-11-27', toDate: '2026-11-27' };
  const header = 'warehouseId,sku,opening,inbound,outbound,transferIn,transferOut,adjustment,closing\r\n';
  async function verify() {
    const manager = await bench.login('duyet-a');
    const viewer = await bench.login('xem-b');
    for (const [day, token, warehouseId, row, csvRow] of [
      ['27', manager, warehouseA, { opening: 100, inbound: 25, outbound: 40, transferOut: 30, closing: 55 }, '100,25,40,0,30,0,55'],
      ['27', viewer, warehouseB, { opening: 0, transferIn: 30, closing: 30 }, '0,0,0,30,0,0,30'],
      ['28', manager, warehouseA, { opening: 55, transferOut: -30, adjustment: -1, closing: 84 }, '55,0,0,0,-30,-1,84'],
      ['28', viewer, warehouseB, { opening: 30, transferIn: -30, closing: 0 }, '30,0,0,-30,0,0,0'],
    ]) {
      const period = { ...filters, fromDate: `2026-11-${day}`, toDate: `2026-11-${day}` };
      assert.deepEqual(await htmartApi.getStockMovementReport(token, warehouseId, period), {
        warehouseId, rows: [{ sku: '00042', inbound: 0, outbound: 0, transferIn: 0, transferOut: 0, adjustment: 0, ...row }],
      });
      assert.deepEqual(await htmartApi.exportStockMovementReportCsv(token, warehouseId, period), {
        csv: header + `${warehouseId},00042,${csvRow}\r\n`, filename: `stock-movements-${warehouseId}.csv`,
      });
    }
    await assert.rejects(htmartApi.getStockMovementReport(viewer, warehouseA, filters), { status: 403, code: 'FORBIDDEN' });
    await assert.rejects(htmartApi.exportStockMovementReportCsv(viewer, warehouseA, filters), { status: 403, code: 'FORBIDDEN' });
    await assert.rejects(htmartApi.getStockMovementReport(manager, warehouseA, { sku: '00042', fromDate: filters.fromDate }), {
      status: 400, code: 'INVALID_REPORT_FILTER',
    });
  }
  await verify();
  await bench.restart();
  await verify();
});

test('F11 báo cáo chênh lệch kiểm kê dùng chung phiên và quyền qua proxy Next.js', async t => {
  const bench = await startBench(t, '--f11-kiem-ke');
  const { countId, openCountId, warehouseBCountId, missing, extra, misplaced } = bench.inventory;
  const both = await bench.login('duyet-ab');
  const onlyA = await bench.login('duyet-a');
  const onlyB = await bench.login('xem-b');
  const filters = { countId };
  const report = await htmartApi.getInventoryDiscrepancyReport(both, warehouseA, filters);
  assert.equal(report.warehouseId, warehouseA);
  const [session] = report.sessions;
  assert.equal(report.sessions.length, 1);
  assert.equal(session.countId, countId);
  assert.equal(session.status, 'posted');
  assert.deepEqual([session.expectedCount, session.observedCount, session.matchedCount], [2, 3, 1]);
  const detail = await htmartApi.getInventoryCount(both, countId);
  assert.equal(session.postedAt, detail.approval.at);
  assert.deepEqual(session.rows, [
    { type: 'missing', itemId: missing.id, adjustment: { fromWarehouseId: warehouseA, toWarehouseId: null } },
    { type: 'extra', itemId: extra.id, adjustment: { fromWarehouseId: null, toWarehouseId: warehouseA } },
    { type: 'misplaced', itemId: misplaced.id, otherWarehouseId: warehouseB,
      adjustment: { fromWarehouseId: warehouseB, toWarehouseId: warehouseA } },
    { type: 'unknownBarcode', code: '000099' },
    { type: 'unknownEpc', code: 'DEAD' },
  ]);
  const { csv, filename } = await htmartApi.exportInventoryDiscrepancyReportCsv(both, warehouseA, filters);
  assert.equal(filename, `inventory-discrepancies-${warehouseA}.csv`);
  assert.ok(csv.includes(`,misplaced,${misplaced.id},,KHO-B,true,KHO-B,KHO-A\r\n`));
  assert.ok(csv.includes(',unknownBarcode,,000099,,false,,\r\n'));
  assert.equal(csv.trimEnd().split('\r\n').length, session.rows.length + 1);

  const restricted = await htmartApi.getInventoryDiscrepancyReport(onlyA, warehouseA, filters);
  assert.deepEqual(restricted.sessions, [{ ...session, observedCount: 2, rows: session.rows.filter(row => row.type !== 'misplaced') }]);
  const restrictedCsv = await htmartApi.exportInventoryDiscrepancyReportCsv(onlyA, warehouseA, filters);
  assert.equal(restrictedCsv.csv.trimEnd().split('\r\n').length, restricted.sessions[0].rows.length + 1);
  assert.ok(!restrictedCsv.csv.includes(misplaced.id) && !restrictedCsv.csv.includes(warehouseB));
  assert.deepEqual((await htmartApi.getInventoryDiscrepancyReport(onlyA, warehouseA)).sessions.map(entry => [entry.countId, entry.status]), [
    [countId, 'posted'], [openCountId, 'open'],
  ]);
  assert.deepEqual((await htmartApi.getInventoryDiscrepancyReport(onlyB, warehouseB)).sessions.map(entry => [entry.countId, entry.rows]), [
    [warehouseBCountId, []],
  ]);
  assert.deepEqual(await htmartApi.getInventoryDiscrepancyReport(onlyB, warehouseB, filters), { warehouseId: warehouseB, sessions: [] });
  await assert.rejects(htmartApi.getInventoryDiscrepancyReport(onlyB, warehouseA, filters), { status: 403, code: 'FORBIDDEN' });
  await assert.rejects(htmartApi.exportInventoryDiscrepancyReportCsv(onlyB, warehouseA, filters), { status: 403, code: 'FORBIDDEN' });
  await assert.rejects(htmartApi.getInventoryDiscrepancyReport(onlyA, warehouseA, { countId: '' }), { status: 400, code: 'INVALID_ID' });
});

test('F11 lịch sử quét tải nguyên tệp Excel qua Next.js và giữ quyền sau khởi động lại', async t => {
  const bench = await startBench(t, '--f11-lich-su-quet');
  const { sessionId, emptySessionId, warehouseBSessionId } = bench.scanHistory;
  async function verify() {
    const manager = await bench.login('duyet-a');
    const viewer = await bench.login('xem-b');
    const list = await htmartApi.listScanHistory(manager, warehouseA);
    assert.deepEqual(list.sessions.map(({ sessionId: id }) => id), [sessionId, emptySessionId]);
    assert.deepEqual((await htmartApi.listScanHistory(viewer, warehouseB)).sessions.map(s => s.sessionId), [warehouseBSessionId]);
    const report = await htmartApi.getScanHistoryReport(manager, warehouseA, sessionId);
    assert.equal(report.rows.length, 100);
    assert.equal(report.rows.reduce((sum, row) => sum + row.readCount, 0), 1000);
    assert.equal(report.rows[0].epc, '000000000000000000000001');
    assert.equal(report.rows[0].sku, '00042');
    assert.ok(report.rows.slice(-2).every(row => row.itemId === null && row.productName === null));
    const { workbook, filename } = await htmartApi.exportScanHistoryXlsx(manager, warehouseA, sessionId);
    assert.equal(filename, `scan-history-${warehouseA}-${sessionId}.xlsx`);
    assert.equal(workbook.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const bytes = Buffer.from(await workbook.arrayBuffer());
    assert.equal(bytes.readUInt32LE(0), 0x04034b50);
    assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
    await assert.rejects(htmartApi.getScanHistoryReport(viewer, warehouseA, sessionId), { status: 403, code: 'FORBIDDEN' });
    await assert.rejects(htmartApi.exportScanHistoryXlsx(viewer, warehouseA, sessionId), { status: 403, code: 'FORBIDDEN' });
    await assert.rejects(htmartApi.getScanHistoryReport(viewer, warehouseB, sessionId), { status: 404, code: 'SCAN_SESSION_NOT_FOUND' });
    return { report, bytes };
  }
  const first = await verify();
  await bench.restart();
  assert.deepEqual(await verify(), first);
});

async function startBench(t, ...fixtureFlags) {
  const p33Simulation = fixtureFlags.includes('--p33-simulation');
  const printSimulation = fixtureFlags.includes('--print-simulation');
  const flags = fixtureFlags.filter(flag => !['--p33-simulation', '--print-simulation'].includes(flag));
  const { stdout } = await run(process.execPath, ['poc/tai-khoan-thu.mjs', ...flags], { cwd: repo });
  const { dir, accounts, credentials, tepNhatKy, inventory, scanHistory } = JSON.parse(stdout);
  const users = new Map(JSON.parse(await readFile(credentials, 'utf8')).map(({ id, password }) => [id, { id, password }]));
  let backend;
  let backendExit;
  let backendOrigin;
  let droppedPath;
  const droppedRequests = [];
  const requests = [];

  async function startBackend() {
    backend = spawn(process.execPath, ['--input-type=module', '-e', `
      import { readFileSync } from 'node:fs';
      import { taoMayChuNhapKho } from './poc/nhap-kho-http.mjs';
      import { taoSoTaiKhoan } from './poc/tai-khoan.mjs';
      import { mayInMoPhong } from './poc/worker-in-tem.mjs';
      import { mauSo12 } from './poc/zt411-usb.mjs';
      const taiKhoan = taoSoTaiKhoan(JSON.parse(readFileSync(process.env.HTMART_POC_ACCOUNTS, 'utf8')));
      const options = ${printSimulation} ? { mayIn: mayInMoPhong(mauSo12), localPrintWarehouse: 'KHO-A',
        printTargets: [{ warehouseId: 'KHO-A', printerId: 'ZT411R-SIM', templateId: mauSo12 }] } : {};
      const server = taoMayChuNhapKho({ taiKhoan, tepNhatKy: process.env.HTMART_POC_DB, p33Simulation: ${p33Simulation}, ...options });
      server.listen(0, '127.0.0.1', () => process.send(server.address().port));
    `], {
      cwd: repo, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      env: { ...process.env, HTMART_POC_DB: tepNhatKy, HTMART_POC_ACCOUNTS: accounts },
    });
    backendExit = once(backend, 'exit');
    const port = await Promise.race([
      once(backend, 'message').then(([value]) => value),
      backendExit.then(([code]) => { throw new Error('Backend không khởi động: ' + code); }),
    ]);
    backendOrigin = 'http://127.0.0.1:' + port;
  }

  const faultProxy = createServer(async (req, res) => {
    try {
      const body = req.method === 'POST' ? await new Response(req).text() : undefined;
      const upstream = await fetchHttp(backendOrigin + req.url, {
        method: req.method, body, signal: AbortSignal.timeout(5000),
        headers: Object.fromEntries(['authorization', 'content-type', 'accept']
          .filter(name => req.headers[name]).map(name => [name, req.headers[name]])),
      });
      const payload = Buffer.from(await upstream.arrayBuffer());
      const request = { path: req.url, method: req.method, body, status: upstream.status };
      requests.push(request);
      if (req.method === 'POST' && req.url === droppedPath && upstream.ok) {
        droppedPath = undefined;
        droppedRequests.push(request);
        res.destroy();
        return;
      }
      res.writeHead(upstream.status, Object.fromEntries(upstream.headers)).end(payload);
    } catch {
      res.writeHead(502, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ code: 'BACKEND_UNREACHABLE' }));
    }
  });

  let next;
  let nextExit;
  t.after(async () => {
    if (next?.kill()) await nextExit;
    if (faultProxy.listening) await faultProxy[Symbol.asyncDispose]();
    if (backend?.kill()) await backendExit;
    await rm(dir, { recursive: true, force: true });
  });
  await startBackend();
  faultProxy.listen(0, '127.0.0.1');
  await once(faultProxy, 'listening');
  next = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '0'], {
    cwd: web, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HTMART_API_ORIGIN: 'http://127.0.0.1:' + faultProxy.address().port },
  });
  nextExit = once(next, 'exit');
  const origin = await Promise.race([
    new Promise(resolve => {
      let output = '';
      next.stdout.on('data', chunk => {
        output += chunk;
        const url = /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
        if (url && output.includes('Ready in')) resolve(url);
      });
    }),
    nextExit.then(([code]) => { throw new Error('Next.js không khởi động: ' + code + '. Chạy npm run build trước.'); }),
  ]);
  t.mock.method(globalThis, 'fetch', (input, options) => fetchHttp(origin + input, options));

  return {
    inventory,
    scanHistory,
    async login(id) {
      const user = users.get(id);
      assert.ok(user, 'Không có tài khoản thử ' + id);
      return (await htmartApi.login(user)).token;
    },
    dropNextResponse(path) { droppedPath = path; },
    assertReplay(path, payload, count) {
      const original = droppedRequests.find(entry => entry.path === path);
      assert.ok(original, 'Chưa làm mất phản hồi ' + path);
      assert.deepEqual(JSON.parse(original.body), payload);
      assert.deepEqual(requests.filter(entry => entry.path === path && entry.body === original.body && entry.status === 200),
        Array(count).fill(original));
    },
    async restart() {
      assert.equal(backend.kill('SIGKILL'), true);
      assert.deepEqual(await backendExit, [null, 'SIGKILL']);
      await startBackend();
    },
  };
}

test('Điều chuyển U12 A → B qua Next.js giữ đúng hai bút toán sau mất phản hồi và khởi động lại', async t => {
  const bench = await startBench(t, '--hai-kho');
  const operator = await bench.login('nv-ab');
  const manager = await bench.login('duyet-ab');
  const limitedManagers = [await bench.login('duyet-a'), await bench.login('duyet-b')];
  const sku = 'SKU-THU-U12';
  const id = 'PDC-U12-01';
  const path = '/receipts/' + id;
  const validated = validateCreateTransferReceiptInput({
    id, warehouseId: warehouseA, destinationWarehouseId: warehouseB,
    lines: [{ sku, itemIdsText: 'CA-THE-A' }],
  });
  assert.ok(validated.ok);
  const payload = validated.payload;
  for (const token of limitedManagers) {
    await assert.rejects(htmartApi.createTransferReceipt(token, payload), { status: 403, code: 'FORBIDDEN' });
  }
  await assert.rejects(htmartApi.createTransferReceipt(operator, { ...payload, destinationWarehouseId: warehouseA }),
    { status: 422, code: 'SAME_WAREHOUSE' });

  bench.dropNextResponse('/receipts');
  await assert.rejects(htmartApi.createTransferReceipt(operator, payload), { status: 502, code: 'BACKEND_UNREACHABLE' });
  const draft = await htmartApi.getReceipt(operator, id);
  assert.equal(draft.status, 'draft');
  assert.equal(matchesTransferReceipt(draft, payload), true);
  assert.deepEqual(draft.lines[0].missingItems.map(item => [item.id, item.barcode]), [['CA-THE-A', '000101']]);
  await assert.rejects(htmartApi.submitReceipt(operator, id), { status: 422, code: 'RECEIPT_INCOMPLETE' });
  await assert.rejects(htmartApi.scanReceiptBarcode(operator, id, { requestId: 'u12-sku', barcode: '000012' }),
    { status: 422, code: 'ITEM_BARCODE_REQUIRED' });
  await assert.rejects(htmartApi.scanReceiptBarcode(operator, id, { requestId: 'u12-ngoai-phieu', barcode: '000102' }),
    { status: 422, code: 'ITEM_NOT_ON_RECEIPT' });
  const scan = { requestId: 'u12-quet', barcode: '000101' };
  bench.dropNextResponse(path + '/scans');
  await assert.rejects(htmartApi.scanReceiptBarcode(operator, id, scan), { status: 502, code: 'BACKEND_UNREACHABLE' });
  assert.deepEqual(await htmartApi.scanReceiptBarcode(operator, id, scan), { sku, expected: 1, scanned: 1 });
  bench.assertReplay(path + '/scans', scan, 2);
  assert.equal((await htmartApi.scanReceiptBarcode(operator, id, { ...scan, requestId: 'u12-quet-lap' })).scanned, 1);
  assert.equal((await htmartApi.submitReceipt(operator, id)).status, 'pending');

  const post = { requestId: 'u12-chot' };
  for (const token of limitedManagers) {
    await assert.rejects(htmartApi.getReceipt(token, id), { status: 403, code: 'FORBIDDEN' });
    await assert.rejects(htmartApi.scanReceiptBarcode(token, id, scan), { status: 403, code: 'FORBIDDEN' });
    await assert.rejects(htmartApi.submitReceipt(token, id), { status: 403, code: 'FORBIDDEN' });
    await assert.rejects(htmartApi.postReceipt(token, id, post), { status: 403, code: 'FORBIDDEN' });
  }
  await assert.rejects(htmartApi.postReceipt(operator, id, post), { status: 403, code: 'FORBIDDEN' });
  const initial = { sku, opening: 1, inbound: 0, outbound: 0, transferIn: 0, transferOut: 0, adjustment: 0, closing: 1 };
  async function assertStocks(token, posted) {
    for (const [warehouseId, quantity, report] of [
      [warehouseA, -1, { ...initial, transferOut: 1, closing: 0 }],
      [warehouseB, 1, { ...initial, transferIn: 1, closing: 2 }],
    ]) {
      const stock = await htmartApi.getWarehouseStock(token, warehouseId);
      assert.deepEqual(stock.balances, [{ sku, quantity: posted ? report.closing : 1 }]);
      assert.deepEqual(stock.movements.filter(row => row.receiptId === id), posted ? [{ receiptId: id, sku, quantity }] : []);
      const expected = posted ? report : initial;
      assert.deepEqual(await htmartApi.getStockMovementReport(token, warehouseId, { sku }), { warehouseId, rows: [expected] });
      const { csv } = await htmartApi.exportStockMovementReportCsv(token, warehouseId, { sku });
      assert.equal(csv, 'warehouseId,sku,opening,inbound,outbound,transferIn,transferOut,adjustment,closing\r\n' +
        [warehouseId, ...Object.values(expected)].join(',') + '\r\n');
    }
  }
  async function assertTransactions(token, restrictedTokens = limitedManagers) {
    for (const [i, warehouseId, counterparty, quantity, type] of [
      [0, warehouseA, warehouseB, -1, 'transferOut'],
      [1, warehouseB, warehouseA, 1, 'transferIn'],
    ]) {
      const list = await htmartApi.getStockTransactionReport(token, warehouseId, { sku });
      assert.equal(list.warehouseId, warehouseId);
      assert.deepEqual(list.rows.map(row => row.type), ['opening', type]);
      const { sequence, postedAt } = list.rows[1];
      const day = new Date(Date.parse(postedAt) + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const filters = { sku, fromDate: day, toDate: day };
      const allowed = await htmartApi.getStockTransactionReport(token, warehouseId, filters);
      assert.deepEqual(allowed.rows.filter(row => row.receiptId === id),
        [{ receiptId: id, sku, quantity, type, sequence, postedAt, counterpartyWarehouseId: counterparty }]);

      const local = await htmartApi.getStockTransactionReport(restrictedTokens[i], warehouseId, filters);
      const redact = ({ counterpartyWarehouseId, ...row }) => row;
      assert.deepEqual(local.rows, allowed.rows.map(redact));
      const { csv, filename } = await htmartApi.exportStockTransactionReportCsv(restrictedTokens[i], warehouseId, filters);
      assert.equal(filename, `stock-transactions-${warehouseId}.csv`);
      assert.ok(csv.includes([warehouseId, sequence, postedAt, type, sku, quantity, '', id, '', '', '', ''].join(',') + '\r\n'));
      assert.ok(!csv.includes(counterparty));
      assert.equal(csv.trimEnd().split('\r\n').length, local.rows.length + 1);
      await assert.rejects(htmartApi.getStockTransactionReport(restrictedTokens[i], counterparty, filters), { status: 403 });
      await assert.rejects(htmartApi.exportStockTransactionReportCsv(restrictedTokens[i], counterparty, filters), { status: 403 });
    }
  }
  async function assertItemStock(token, posted) {
    const itemA = { itemId: 'CA-THE-A', barcode: '000101', epc: '00000000000000000000000A', tagStatus: 'active' };
    const itemB = { itemId: 'CA-THE-B', barcode: '000102', epc: '00000000000000000000000B', tagStatus: 'active' };
    for (const [warehouseId, items] of [
      [warehouseA, posted ? [] : [itemA]], [warehouseB, posted ? [itemA, itemB] : [itemB]],
    ]) {
      const filters = { sku };
      const report = await htmartApi.getStockByItemReport(token, warehouseId, filters);
      assert.deepEqual(report, { warehouseId, rows: items.length ? [{
        sku, quantity: items.length, trackedQuantity: items.length, untrackedQuantity: 0, items,
      }] : [] });
      const file = await htmartApi.exportStockByItemReportCsv(token, warehouseId, filters);
      assert.deepEqual(file, {
        filename: `stock-by-item-${warehouseId}.csv`,
        csv: 'warehouseId,sku,rowType,quantity,itemId,barcode,epc,tagStatus\r\n' +
          items.map(item => [
            warehouseId, sku, 'item', 1, item.itemId, item.barcode, item.epc, item.tagStatus,
          ].join(',') + '\r\n').join(''),
      });
    }
  }
  await assertStocks(manager, false);
  await assertItemStock(manager, false);
  bench.dropNextResponse(path + '/post');
  await assert.rejects(htmartApi.postReceipt(manager, id, post), { status: 502, code: 'BACKEND_UNREACHABLE' });
  const posted = await htmartApi.getReceipt(manager, id);
  assert.equal(posted.status, 'posted');
  assert.equal(matchesTransferReceipt(posted, payload), true);
  assert.deepEqual(await htmartApi.postReceipt(manager, id, post), posted);
  await assertStocks(manager, true);
  await assertTransactions(manager);
  await assertItemStock(manager, true);
  await bench.restart();
  await assert.rejects(htmartApi.getReceipt(manager, id), { status: 401, code: 'AUTH_REQUIRED' });
  const restored = await bench.login('duyet-ab');
  assert.deepEqual(await htmartApi.getReceipt(restored, id), posted);
  assert.deepEqual(await htmartApi.postReceipt(restored, id, post), posted);
  bench.assertReplay(path + '/post', post, 3);
  await assertStocks(restored, true);
  await assertItemStock(restored, true);
  const restoredLimits = [await bench.login('duyet-a'), await bench.login('duyet-b')];
  await assertTransactions(restored, restoredLimits);
  const viewer = await bench.login('xem-b');
  assert.deepEqual(await htmartApi.getStockByItemReport(viewer, warehouseB, { sku }),
    await htmartApi.getStockByItemReport(restored, warehouseB, { sku }));
  await assert.rejects(htmartApi.getStockByItemReport(viewer, warehouseA, { sku }), { status: 403 });
  await assert.rejects(htmartApi.exportStockByItemReportCsv(viewer, warehouseA, { sku }), { status: 403 });

  for (const warehouseId of [warehouseA, warehouseB]) {
    const id = 'DOI-CHIEU-' + warehouseId;
    const count = await htmartApi.createInventoryCount(restored, { id, warehouseId });
    assert.equal(count.expectedCount, warehouseId === warehouseA ? 0 : 2);
    const { matched, misplaced } = await htmartApi.recordInventoryObservations(restored, id, {
      requestId: 'doi-chieu-cua-kho', barcodes: ['000101'],
    });
    if (warehouseId === warehouseA) {
      assert.deepEqual(misplaced, [{ itemId: 'CA-THE-A', warehouseId: warehouseB }]);
    } else {
      assert.deepEqual(matched, ['CA-THE-A']);
    }
  }
});

test('U10 qua Next.js phân loại đủ chênh lệch, lọc theo quyền và khôi phục điều chỉnh đã lưu', async t => {
  const bench = await startBench(t, '--u10');
  const { countId, label, missing, extra, misplaced } = bench.inventory;
  const path = '/inventory-counts/' + countId;
  const operator = await bench.login('nv-ab');
  const manager = await bench.login('duyet-ab');
  const managerA = await bench.login('duyet-a');
  const viewerB = await bench.login('xem-b');
  const count = await htmartApi.getInventoryCount(operator, countId);
  assert.equal(count.status, 'open');
  assert.equal(count.expectedCount, 2);
  assert.deepEqual(count.missing, [label.id, missing.id]);
  await assert.rejects(htmartApi.getInventoryCount(viewerB, countId), { status: 403, code: 'FORBIDDEN' });

  const stocks = token => Promise.all([warehouseA, warehouseB].map(id => htmartApi.getWarehouseStock(token, id)));
  const before = await stocks(manager);
  assert.deepEqual(before.map(stock => stock.balances[0].quantity), [2, 1]);
  const initialScan = await htmartApi.recordInventoryObservations(operator, countId, {
    requestId: 'u10-barcode', barcodes: [label.barcode],
  });
  const recorded = JSON.parse(await readFile(new URL('../../poc/tc22r-kiem-ke-u10-20261127.json', import.meta.url), 'utf8'));
  assert.equal(recorded.observations[0].barcodes[0], label.barcode);
  assert.equal(recorded.observations[1].epcs[0], label.epc);
  const rfid = {
    requestId: 'u10-epcs',
    barcodes: ['BARCODE-LA'],
    epcs: [recorded.observations[1].epcs[0], label.epc, extra.epc, misplaced.epc, 'DEAD'],
  };
  assert.equal(initialScan.observedCount, 1);
  bench.dropNextResponse(path + '/observations');
  await assert.rejects(htmartApi.recordInventoryObservations(operator, countId, rfid), { status: 502, code: 'BACKEND_UNREACHABLE' });
  const result = await htmartApi.recordInventoryObservations(operator, countId, rfid);
  bench.assertReplay(path + '/observations', rfid, 2);
  assert.equal(result.observedCount, 3);
  assert.deepEqual(result.matched, [label.id]);
  assert.deepEqual(result.missing, [missing.id]);
  assert.deepEqual(result.extra, [extra.id]);
  assert.deepEqual(result.misplaced, [{ itemId: misplaced.id, warehouseId: warehouseB }]);
  assert.deepEqual(result.unknown, { barcodes: ['BARCODE-LA'], epcs: ['DEAD'] });
  const restrictedView = await htmartApi.getInventoryCount(managerA, countId);
  assert.deepEqual(restrictedView.misplaced, []);
  assert.equal(restrictedView.observedCount, 2);
  await assert.rejects(htmartApi.recordInventoryObservations(operator, countId, { ...rfid, barcodes: [] }),
    { status: 409, code: 'IDEMPOTENCY_CONFLICT' });

  const post = { requestId: 'u10-chot', reason: 'Đối chiếu cá thể lệch U10', adjustItemIds: [missing.id, extra.id, misplaced.id] };
  await assert.rejects(htmartApi.postInventoryCount(operator, countId, post), { status: 403, code: 'FORBIDDEN' });
  await assert.rejects(htmartApi.postInventoryCount(managerA, countId, post), { status: 403, code: 'FORBIDDEN' });
  await assert.rejects(htmartApi.postInventoryCount(manager, countId, { ...post, adjustItemIds: [label.id] }),
    { status: 422, code: 'INVALID_INVENTORY_ADJUSTMENT_ITEM' });
  assert.deepEqual(await stocks(manager), before);

  const staleId = 'U10-ANH-TON-CU';
  await htmartApi.createInventoryCount(operator, { id: staleId, warehouseId: warehouseA });
  bench.dropNextResponse(path + '/post');
  await assert.rejects(htmartApi.postInventoryCount(manager, countId, post), { status: 502, code: 'BACKEND_UNREACHABLE' });
  await bench.restart();
  await assert.rejects(htmartApi.getInventoryCount(manager, countId), { status: 401, code: 'AUTH_REQUIRED' });
  const restored = await bench.login('duyet-ab');
  const posted = await htmartApi.getInventoryCount(restored, countId);
  assert.equal(posted.status, 'posted');
  assert.equal(posted.approval.actorId, 'duyet-ab');
  assert.equal(posted.approval.reason, post.reason);
  assert.deepEqual(posted.approval.adjustments, [
    { itemId: extra.id, fromWarehouseId: null, toWarehouseId: warehouseA },
    { itemId: misplaced.id, fromWarehouseId: warehouseB, toWarehouseId: warehouseA },
    { itemId: missing.id, fromWarehouseId: warehouseA, toWarehouseId: null },
  ]);
  assert.deepEqual(await htmartApi.postInventoryCount(restored, countId, post), posted);
  bench.assertReplay(path + '/post', post, 2);
  await assert.rejects(htmartApi.postInventoryCount(restored, staleId, { ...post, requestId: 'u10-chot-cu', adjustItemIds: [] }),
    { status: 409, code: 'INVENTORY_SNAPSHOT_STALE' });

  const stock = await stocks(restored);
  for (const [index, [warehouse, closing, adjustments]] of [
    [warehouseA, 3, [[extra.id, 1], [misplaced.id, 1], [missing.id, -1]]],
    [warehouseB, 0, [[misplaced.id, -1]]],
  ].entries()) {
    assert.deepEqual(stock[index].balances, [{ sku: label.sku, quantity: closing }]);
    assert.deepEqual(stock[index].movements.slice(before[index].movements.length),
      adjustments.map(([itemId, quantity]) => ({ itemId, quantity, inventoryCountId: countId, sku: label.sku })));
    const { rows } = await htmartApi.getStockMovementReport(restored, warehouse, { sku: label.sku });
    assert.deepEqual(rows.map(row => [row.adjustment, row.closing]), [[index === 0 ? 1 : -1, closing]]);
  }
});

test('xuất và chuyển tồn theo số lượng qua Next.js giữ đúng hai kho sau phát lại', async t => {
  const bench = await startBench(t, '--hai-kho', '--f11');
  const manager = await bench.login('duyet-ab');
  const staff = await bench.login('nv-ab');
  const sku = '00043';
  const lines = [{ sku, quantity: 2 }];
  await htmartApi.createTransferReceipt(staff, { id: 'BULK-T', warehouseId: warehouseA, destinationWarehouseId: warehouseB, lines });
  async function scanAndPost(id, n) {
    for (let i = 0; i < n; i++) {
      const body = { requestId: 's' + i, barcode: '001001' };
      await htmartApi.scanReceiptBarcode(staff, id, body);
      assert.equal((await htmartApi.scanReceiptBarcode(staff, id, body)).scanned, i + 1);
    }
    await htmartApi.submitReceipt(staff, id);
    await assert.rejects(htmartApi.postReceipt(staff, id, { requestId: 'p-' + id }), { status: 403 });
    await htmartApi.postReceipt(manager, id, { requestId: 'p-' + id });
    await htmartApi.postReceipt(manager, id, { requestId: 'p-' + id });
  }
  await scanAndPost('BULK-T', 2);
  await htmartApi.createOutboundReceipt(staff, { id: 'BULK-O', warehouseId: warehouseB, lines: [{ sku, quantity: 1 }] });
  await scanAndPost('BULK-O', 1);
  const beforeCount = await htmartApi.getStockByItemReport(manager, warehouseB);
  const epcs = beforeCount.rows.flatMap(row => row.items.map(item => item.epc));
  const count = await htmartApi.createInventoryCount(staff, { id: 'COUNT-BULK', warehouseId: warehouseB });
  assert.equal(count.expectedCount, epcs.length);
  assert.ok(epcs.length > 0);
  const scanned = await htmartApi.recordInventoryObservations(staff, count.id, { requestId: 'RF-1', epcs });
  assert.equal(scanned.matched.length, epcs.length);
  assert.deepEqual(scanned.missing, []);
  await htmartApi.postInventoryCount(manager, count.id, { requestId: 'count-b', reason: 'Đối chiếu tem kho B', adjustItemIds: [] });
  assert.deepEqual(await htmartApi.getStockByItemReport(manager, warehouseB), beforeCount);
  await bench.restart();
  const restored = await bench.login('duyet-ab');
  for (const [wh, expected] of [[warehouseA, 5], [warehouseB, 1]]) {
    const page = await htmartApi.getWarehouseStockPage(restored, wh, { limit: 1, balancePage: 1, movementPage: 1, sku, ref: 'BULK-T' });
    assert.deepEqual(page.balances, [{ sku, quantity: expected }]);
    assert.equal(page.totals.movements, 1);
    assert.equal(page.movements[0].quantity, wh === warehouseA ? -2 : 2);
    assert.equal(page.totals.units, String(expected));
    const { rows } = await htmartApi.getStockByItemReport(restored, wh, { sku });
    assert.deepEqual(rows.map(row => [row.quantity, row.trackedQuantity, row.untrackedQuantity]), [[expected, 0, expected]]);
  }
});
