import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';
import test from 'node:test';
import { docLoEpcDongGoi, kiemDongGoiTaiBan } from './kiem-dong-goi.mjs';
import { taoBanDongGoiThu } from './kiem-dong-goi-web.mjs';
import { taoSoNhapKho } from './nhap-kho.mjs';

const warehouseId = 'KHO-A';
const receiptId = 'PX-BAN';
const baseEpc = '0000000000000000000000';
const items = [
  { id: 'CT-A', sku: 'A', barcode: '0001', epc: baseEpc + 'A1' },
  { id: 'CT-B', sku: 'B', barcode: '0002', epc: baseEpc + 'B1' },
  { id: 'CT-THUA', sku: 'A', barcode: '0003', epc: baseEpc + 'A2' },
  { id: 'CT-KHO-KHAC', sku: 'A', barcode: '0004', epc: baseEpc + 'A3' },
  { id: 'CT-SAI-BIEN-THE', sku: 'C', barcode: '0005', epc: baseEpc + 'C1' },
];

function seed() {
  const so = taoSoNhapKho();
  for (const sku of ['A', 'B', 'C']) so.taoSku({ sku, barcodes: [sku] });
  for (const item of items) so.taoItem(item);
  so.ghiNhapDanhMuc('MO-A', warehouseId, items.filter(item => item.id !== 'CT-KHO-KHAC').map(({ sku, id }) => ({
    type: 'opening', sku, quantity: 1, itemId: id,
  })));
  so.ghiNhapDanhMuc('MO-B', 'KHO-B', [{ type: 'opening', sku: 'A', quantity: 1, itemId: 'CT-KHO-KHAC' }]);
  so.taoPhieu({ id: receiptId, warehouseId, type: 'outbound', lines: items.slice(0, 2).map(({ sku, id }) => ({
    sku, quantity: 1, itemIds: [id],
  })) });
  return so;
}

test('đóng gói phân biệt thiếu, thừa cùng SKU, sai biến thể, sai kho và tem đã thay', () => {
  const so = seed();
  const receiptBefore = so.xemPhieu(receiptId);
  const stockBefore = so.baoCaoTonTheoCaThe(warehouseId);
  const [a, b, extra, otherWarehouse, differentVariant] = items;
  assert.equal(so.kiemDongGoi(receiptId, { epcs: [a.epc, a.epc, b.epc] }).ready, true);
  const mismatch = so.kiemDongGoi(receiptId, { epcs: [a.epc, extra.epc, otherWarehouse.epc] });
  assert.equal(mismatch.ready, false);
  assert.deepEqual(mismatch.lines[1].missingItemIds, [b.id]);
  assert.deepEqual(mismatch.unexpectedEpcs, [extra.epc, otherWarehouse.epc]);
  const variantMismatch = so.kiemDongGoi(receiptId, { epcs: [a.epc, differentVariant.epc] });
  assert.deepEqual(variantMismatch.lines[1].missingItemIds, [b.id]);
  assert.deepEqual(variantMismatch.unexpectedEpcs, [differentVariant.epc]);
  assert.deepEqual(so.xemPhieu(receiptId), receiptBefore);
  assert.deepEqual(so.baoCaoTonTheoCaThe(warehouseId), stockBefore);

  const replacement = { barcode: '0011', epc: baseEpc + 'A9' };
  so.giuChoTemThay(a.id, replacement);
  so.xacNhanTem(a.id);
  assert.equal(so.kiemDongGoi(receiptId, { epcs: [a.epc, b.epc] }).ready, false);
  assert.equal(so.kiemDongGoi(receiptId, { epcs: [replacement.epc, b.epc] }).ready, true);
});

test('bàn chỉ lấy EPC của lượt đã hoàn tất, bỏ báo cáo muộn từ ROSpec khác', async () => {
  const source = JSON.parse(await readFile(new URL('./fx9600-live-khoi-phuc-lot-01.json', import.meta.url)));
  assert.equal(docLoEpcDongGoi(source).length, 10);
  assert.throws(() => docLoEpcDongGoi({ ...source, status: 'interrupted' }), /chưa hoàn tất/i);
  assert.throws(() => docLoEpcDongGoi({ ...source, remaining_rospecs: [source.ro_spec_id] }), /ROSpec/i);
  const run = Buffer.alloc(4);
  run.writeUInt32BE(source.ro_spec_id);
  const sameRun = '89' + run.toString('hex');
  const wrongAntenna = source.raw_reports.find(hex => hex.includes(sameRun + '810001'));
  assert.ok(wrongAntenna);
  assert.throws(() => docLoEpcDongGoi({ ...source, raw_reports: [wrongAntenna.replace(sameRun + '810001', sameRun + '810002')] }), /anten/i);
});

async function apiThu(t, { wrongWarehouse = false, changed = false, denied = false } = {}) {
  const so = seed();
  const requests = [];
  const server = createServer(async (req, res) => {
    const body = req.method === 'POST' ? JSON.parse(await text(req)) : undefined;
    requests.push({ method: req.method, path: req.url, body, auth: req.headers.authorization });
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && denied) {
      res.writeHead(403).end(JSON.stringify({ code: 'FORBIDDEN' }));
      return;
    }
    const receipt = so.xemPhieu(receiptId);
    if (req.method === 'GET') {
      if (wrongWarehouse) receipt.warehouseId = 'KHO-B';
      if (changed && requests.length > 2) receipt.lines[0].itemIds = ['CT-THUA'];
    }
    res.end(JSON.stringify(req.method === 'POST' ? so.kiemDongGoi(receiptId, body) : receipt));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, token: 'operator-fixture', warehouseId, receiptId, requests };
}

test('bàn kiểm quyền trước khi đọc, gửi EPC vào tuyến đối chiếu hiện có và không chốt phiếu', async t => {
  const api = await apiThu(t);
  const epcs = items.slice(0, 2).map(item => item.epc);
  const report = await kiemDongGoiTaiBan(api, async () => epcs);
  assert.equal(report.ready, true);
  const posts = api.requests.filter(req => req.method === 'POST');
  assert.deepEqual(posts.map(req => req.body), [{ epcs: [] }, { epcs }]);
  assert.ok(posts.every(req => req.path === `/receipts/${receiptId}/packing-check` && req.auth === 'Bearer operator-fixture'));
});

test('bàn không bật đầu đọc với kho sai hoặc thiếu quyền, bỏ kết quả nếu phiếu đổi giữa lượt', async t => {
  for (const options of [{ wrongWarehouse: true }, { denied: true }, { changed: true }]) {
    const api = await apiThu(t, options);
    let read = false;
    await assert.rejects(kiemDongGoiTaiBan(api, async () => { read = true; return []; }), /kho|403|thay đổi/i);
    assert.equal(read, options.changed === true);
    assert.ok(!api.requests.some((req, index) => index > 1 && req.method === 'POST'));
  }
});

async function moBanThu(t, config, read) {
  const server = taoBanDongGoiThu(config, read).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/read`;
}

test('bàn thử kiểm kho và quyền ở backend trước khi cho đọc tem', async t => {
  const api = await apiThu(t, { denied: true });
  let reads = 0;
  const path = await moBanThu(t, api, async () => { reads++; return []; });
  const headers = { Authorization: 'Bearer operator-fixture' };
  assert.equal((await fetch(`${path}/KHO-B/${receiptId}`, { method: 'POST', headers })).status, 403);
  assert.equal((await fetch(`${path}/${warehouseId}/${receiptId}`, { method: 'POST' })).status, 401);
  assert.equal(api.requests.length, 0);
  const denied = await fetch(`${path}/${warehouseId}/${receiptId}`, { method: 'POST', headers });
  assert.equal(denied.status, 403);
  assert.equal(reads, 0);
});

test('bàn tiếp tục đọc được sau khi FX9600 mất kết nối mà không mở lại bộ nối', async t => {
  const api = await apiThu(t);
  const epcs = items.slice(0, 2).map(item => item.epc);
  let readerOnline = false;
  const path = await moBanThu(t, api, async () => {
    if (!readerOnline) throw Error('FX9600 đang tắt');
    return epcs;
  });
  const read = () => fetch(`${path}/${warehouseId}/${receiptId}`, {
    method: 'POST', headers: { Authorization: 'Bearer operator-fixture' },
  });
  const unavailable = await read();
  assert.equal(unavailable.status, 502);
  assert.deepEqual(await unavailable.json(), { code: 'PACKING_READER_UNAVAILABLE' });
  readerOnline = true;
  const recovered = await read();
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), { warehouseId, receiptId, epcs });
});

test('bàn cloud chỉ bật đầu đọc cho đúng origin, phiên khách và kho', async t => {
  const site = 'https://htmart-rfid.web.app';
  const origin = site + '/api/backend';
  const receipt = seed().xemPhieu(receiptId);
  const epcs = items.slice(0, 2).map(item => item.epc);
  const browser = fetch;
  let cloudCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.startsWith(origin + '/receipts/' + receiptId));
    assert.equal(options.headers.Authorization, 'Bearer khach-a.fixture');
    cloudCalls++;
    return Response.json(options.method === 'GET' ? receipt : { warehouseId, receiptId, ready: false });
  });
  let reads = 0;
  const path = await moBanThu(t, { origin, warehouseId, tenantId: 'khach-a' }, async () => { reads++; return epcs; });
  const route = `${path}/${warehouseId}/${receiptId}`;
  const preflight = await browser(route, { method: 'OPTIONS', headers: {
    Origin: site, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization',
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), site);
  assert.equal(preflight.headers.get('Access-Control-Allow-Headers'), 'Authorization');
  for (const [src, tenant, warehouse] of [
    ['https://other.example', 'khach-a', warehouseId],
    [site, 'khach-b', warehouseId],
    [site, 'khach-a', 'KHO-B'],
  ]) {
    const denied = await browser(`${path}/${warehouse}/${receiptId}`, {
      method: 'POST', headers: { Origin: src, Authorization: 'Bearer ' + tenant + '.fixture' },
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('Access-Control-Allow-Origin'), src === site ? site : null);
  }
  assert.equal(cloudCalls, 0);
  assert.equal(reads, 0);
  const result = await browser(route, { method: 'POST', headers: { Origin: site, Authorization: 'Bearer khach-a.fixture' } });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { warehouseId, receiptId, epcs });
  assert.equal(cloudCalls, 3);
  assert.equal(reads, 1);
});

test('bàn thử chỉ nhận một lượt, hủy lượt dở và trả EPC cho lượt kế tiếp', async t => {
  const api = await apiThu(t);
  const started = Promise.withResolvers();
  const canceled = Promise.withResolvers();
  let reads = 0;
  const expectedEpcs = [items[0].epc, items[1].epc];
  const path = await moBanThu(t, api, async (_reader, signal) => {
    if (++reads !== 1) return expectedEpcs;
    started.resolve();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    canceled.resolve();
    signal.throwIfAborted();
  });
  const route = `${path}/${warehouseId}/${receiptId}`;
  const options = { method: 'POST', headers: { Authorization: 'Bearer operator-fixture' } };
  const controller = new AbortController();
  const first = assert.rejects(fetch(route, { ...options, signal: controller.signal }), { name: 'AbortError' });
  await started.promise;
  const busy = await fetch(route, options);
  assert.equal(busy.status, 409);
  assert.deepEqual(await busy.json(), { code: 'PACKING_READER_BUSY' });
  controller.abort();
  await first;
  await canceled.promise;
  const retry = await fetch(route, options);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { warehouseId, receiptId, epcs: expectedEpcs });
  assert.ok(api.requests.filter(req => req.method === 'POST').every(req => req.body.epcs.length === 0));
});
