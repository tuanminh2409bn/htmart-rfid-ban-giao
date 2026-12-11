import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { bamMatKhau, taoSoTaiKhoan } from './tai-khoan.mjs';

const warehouseId = 'KHO-A';
const receiptId = 'PX-DONG-GOI';
const route = `/internal/packing-trial/receipts/${receiptId}`;
const epc = '000000000000000000000ABC';
const password = 'fixture-dong-goi-noi-bo';

async function taoCaThu(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-packing-trial-'));
  const ledgerFile = join(dir, 'ledger.sqlite');
  const passwordHash = await bamMatKhau(password);
  const accounts = [
    { id: 'quan-ly', role: 'admin', warehouseIds: ['KHO-A', 'KHO-B'], passwordHash },
    { id: 'nv-a', role: 'operator', warehouseIds: ['KHO-A'], passwordHash },
    { id: 'nv-b', role: 'operator', warehouseIds: ['KHO-B'], passwordHash },
    { id: 'xem-a', role: 'viewer', warehouseIds: ['KHO-A'], passwordHash },
  ];
  let server;
  const stop = async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  };
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  async function start(packingTrial = true) {
    await stop();
    server = taoMayChuNhapKho({ packingTrial, taiKhoan: taoSoTaiKhoan(accounts), tepNhatKy: ledgerFile });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  async function call(path, token, body, status = 200) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, `${path} ${JSON.stringify(data)}`);
    return data;
  }
  const login = async id => (await call('/auth/login', undefined, { id, password })).token;
  await start();
  const admin = await login('quan-ly');
  await call('/skus', admin, { sku: 'SKU-A', barcodes: ['00041'] }, 201);
  await call('/items', admin, { id: 'CA-THE-A', sku: 'SKU-A', barcode: '00042', epc }, 201);
  const lines = [{ sku: 'SKU-A', quantity: 1, itemIds: ['CA-THE-A'] }];
  await call('/receipts', admin, { id: 'PN-MO', warehouseId, lines }, 201);
  await call('/receipts/PN-MO/scans', admin, { requestId: 'SCAN-PN', barcode: '00042' });
  await call('/receipts/PN-MO/submit', admin, {});
  await call('/receipts/PN-MO/post', admin, { requestId: 'POST-PN' });
  await call('/receipts', admin, { id: receiptId, warehouseId, type: 'outbound', lines }, 201);
  return { start, stop, call, login, admin, ledgerFile };
}

test('xác nhận lô đủ đúng một lần qua restart, phiếu đổi phải kiểm lại trước khi bàn giao', async t => {
  const { start, stop, call, login, admin, ledgerFile } = await taoCaThu(t);
  let worker = await login('nv-a');
  assert.equal((await call(route, worker)).status, 'unchecked');
  const stock = await call('/warehouses/KHO-A/stock', worker);
  const check = epcs => call(route + '/check', worker, { warehouseId, epcs });
  const missing = await check([]);
  assert.equal(missing.ready, false);
  assert.equal(missing.readId, null);
  const full = await check([epc, epc]);
  assert.equal(full.readCount, 1);
  const confirm = { warehouseId, readId: full.readId };
  const [saved, retry] = await Promise.all([call(route + '/confirm', worker, confirm), call(route + '/confirm', worker, confirm)]);
  assert.deepEqual(retry, saved);
  assert.equal(saved.actorId, 'nv-a');
  assert.equal(typeof saved.receiptRevision, 'string');
  assert.ok(saved.at);
  const inFlightRead = await check([epc]);
  await call(route + '/confirm', admin, { warehouseId, readId: inFlightRead.readId }, 409);
  await call('/receipts/' + receiptId + '/scans', admin, { requestId: 'SCAN-PX', barcode: '00042' });
  await call('/receipts/' + receiptId + '/submit', admin, {});
  await call(route + '/confirm', worker, { warehouseId, readId: inFlightRead.readId }, 409);
  assert.equal((await call(route, worker)).status, 'stale');
  assert.equal((await call(route + '/handover', worker, { warehouseId, confirmationId: saved.id }, 409)).code, 'PACKING_RECHECK_REQUIRED');

  await start();
  worker = await login('nv-a');
  assert.deepEqual(await call(route + '/confirm', worker, confirm), saved);
  const updated = await check([epc]);
  const fresh = await call(route + '/confirm', worker, { warehouseId, readId: updated.readId });
  assert.notEqual(fresh.receiptRevision, saved.receiptRevision);
  assert.equal((await call(route + '/handover', worker, { warehouseId, confirmationId: saved.id }, 409)).code, 'PACKING_RECHECK_REQUIRED');
  const handover = { warehouseId, confirmationId: fresh.id };
  const handed = await call(route + '/handover', worker, handover);
  assert.equal(handed.confirmationId, fresh.id);
  assert.deepEqual(await call(route + '/handover', worker, handover), handed);
  await start();
  worker = await login('nv-a');
  assert.deepEqual(await call(route + '/handover', worker, handover), handed);
  assert.equal((await call(route, worker)).status, 'handed-over');
  assert.equal((await call('/receipts/' + receiptId, worker)).status, 'pending');
  assert.deepEqual(await call('/warehouses/KHO-A/stock', worker), stock);
  await start(false);
  await call(route, await login('nv-a'), undefined, 404);
  await stop();
  const ledger = new DatabaseSync(ledgerFile, { readOnly: true });
  try {
    const rows = ledger.prepare('SELECT body FROM nhat_ky_nhap_kho WHERE path = ? ORDER BY seq').all('@packing-trial');
    assert.deepEqual(rows.map(({ body }) => {
      const { kind, record } = JSON.parse(body);
      return [kind, record.id ?? record.confirmationId];
    }), [['confirm', saved.id], ['confirm', fresh.id], ['handover', fresh.id]]);
  } finally {
    ledger.close();
  }
});

test('bàn thử kiểm quyền ở kho, phiên đối chiếu và từ chối khi tắt tính năng', async t => {
  const { start, call, login } = await taoCaThu(t);
  const worker = await login('nv-a');
  const denied = await login('nv-b');
  const viewer = await login('xem-a');
  await call(route, denied, undefined, 403);
  await call(route + '/check', viewer, { warehouseId, epcs: [epc] }, 403);
  await call(route + '/check', worker, { warehouseId: 'KHO-B', epcs: [epc] }, 403);
  await call(route + '/confirm', worker, { warehouseId, readId: 'MA-GIA' }, 409);
  await call(route + '/handover', worker, { warehouseId, confirmationId: 'MA-GIA' }, 409);
  await start(false);
  await call(route, await login('nv-a'), undefined, 404);
});

test('bàn giao kiểm lại EPC còn ở kho nguồn dù nội dung phiếu chưa đổi', async t => {
  const { call, login, admin } = await taoCaThu(t);
  const worker = await login('nv-a');
  const reading = await call(route + '/check', worker, { warehouseId, epcs: [epc] });
  const saved = await call(route + '/confirm', worker, { warehouseId, readId: reading.readId });
  const original = await call('/receipts/' + receiptId, worker);
  await call('/receipts', admin, {
    id: 'DC-CA-THE', warehouseId, destinationWarehouseId: 'KHO-B', type: 'transfer',
    lines: [{ sku: 'SKU-A', quantity: 1, itemIds: ['CA-THE-A'] }],
  }, 201);
  await call('/receipts/DC-CA-THE/scans', admin, { barcode: '00042', requestId: 'SCAN-DC' });
  await call('/receipts/DC-CA-THE/submit', admin, {});
  await call('/receipts/DC-CA-THE/post', admin, { requestId: 'POST-DC' });
  assert.deepEqual(await call('/receipts/' + receiptId, worker), original);
  assert.equal((await call(route, worker)).status, 'stale');
  await call(route + '/handover', worker, { warehouseId, confirmationId: saved.id }, 409);
});
