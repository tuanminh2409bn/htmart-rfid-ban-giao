import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { text } from 'node:stream/consumers';
import { moPhieuThu } from './tc22r-phieu-thu.mjs';
import { moKiemKeThu } from './tc22r-kiem-ke-thu.mjs';
import { docBaoCaoFx9600 } from './fx9600-report.mjs';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { xuatCsvTonTheoCaThe } from './bao-cao-csv.mjs';
import { taoSoNhapKho } from './nhap-kho.mjs';
import { moPhienFx9600, phatLai } from './phat-lai-fx9600.mjs';

test('RFID và mã vạch tính một lần trên phiếu nhập, điều chuyển và xuất', () => {
  const so = taoSoNhapKho();
  const item = { id: 'SOMI-01', sku: 'AO-SOMI', epc: '000000000000000000002103', barcode: '000000002103' };
  so.taoSku({ sku: item.sku, barcodes: ['2100'] });
  so.taoItem(item);
  so.taoItem({ ...item, id: 'SOMI-02', epc: '2104', barcode: '000000002104' });
  const line = { sku: item.sku, quantity: 1, itemIds: [item.id] };
  for (const [type, warehouseId, destinationWarehouseId] of [
    ['inbound', 'A'], ['transfer', 'A', 'B'], ['outbound', 'B'],
  ]) {
    so.taoPhieu({ id: type, type, warehouseId, destinationWarehouseId, lines: [line] });
    assert.throws(() => so.quet(type, { requestId: 'outside', epc: '2104' }), /ITEM_NOT_ON_RECEIPT/);
    assert.throws(() => so.quet(type, { requestId: 'unknown', epc: '2105' }), /UNKNOWN_EPC/);
    assert.equal(so.quet(type, { requestId: 'rfid', epc: item.epc }).scanned, 1);
    assert.equal(so.quet(type, { requestId: 'barcode', barcode: item.barcode }).scanned, 1);
    assert.throws(() => so.quet(type, { requestId: 'rfid', barcode: item.barcode }), /IDEMPOTENCY_CONFLICT/);
    assert.equal(so.quet(type, { requestId: 'rfid', epc: item.epc }).scanned, 1);
    so.guiDuyet(type);
    so.chot(type, { requestId: `post-${type}` });
  }
  assert.deepEqual(so.xemTon('A').movements.map(row => row.quantity), [1, -1]);
  assert.deepEqual(so.xemTon('B').movements.map(row => row.quantity), [1, -1]);
});

test('F11 tồn theo cá thể tách tồn số lượng và chỉ xuất mã tem có hiệu lực', () => {
  const so = taoSoNhapKho();
  const sku = '00042';
  const itemId = 'CT-01';
  const warehouseId = 'KHO-A';
  const initial = { barcode: '000101', epc: '00000000000000000000000A' };
  const replacement = { barcode: '=1+1,"Mẫu"', epc: '00000000000000000000000B' };
  so.taoSku({ sku, barcodes: ['000012'] });
  so.taoItem({ id: itemId, sku, ...initial });
  so.ghiNhapDanhMuc('MAU', warehouseId, [{ type: 'opening', sku, quantity: 1, itemId }]);
  so.taoPhieu({ id: 'NHAP-SO-LUONG', warehouseId, lines: [{ sku, quantity: 2 }] });
  so.quet('NHAP-SO-LUONG', { requestId: 'quet-1', barcode: '000012' });
  so.quet('NHAP-SO-LUONG', { requestId: 'quet-2', barcode: '000012' });
  so.guiDuyet('NHAP-SO-LUONG');
  so.chot('NHAP-SO-LUONG', { requestId: 'chot-1' });
  const report = (item) => ({ warehouseId, rows: [{
    sku, quantity: 3, trackedQuantity: 1, untrackedQuantity: 2, items: [{ itemId, ...item }],
  }] });
  assert.deepEqual(so.baoCaoTonTheoCaThe(warehouseId, sku), report({ ...initial, tagStatus: 'active' }));
  so.giuChoTemThay(itemId, replacement);
  const pending = so.baoCaoTonTheoCaThe(warehouseId, sku);
  assert.deepEqual(pending, report({ barcode: null, epc: null, tagStatus: 'pendingVerification' }));
  assert.match(xuatCsvTonTheoCaThe(pending), /,item,1,CT-01,,,pendingVerification\r\n/);
  so.xacNhanTem(itemId);
  const active = so.baoCaoTonTheoCaThe(warehouseId, sku);
  assert.deepEqual(active, report({ ...replacement, tagStatus: 'active' }));
  assert.equal(xuatCsvTonTheoCaThe(active),
    'warehouseId,sku,rowType,quantity,itemId,barcode,epc,tagStatus\r\n' +
    'KHO-A,00042,item,1,CT-01,"\'=1+1,""Mẫu""",00000000000000000000000B,active\r\n' +
    'KHO-A,00042,quantityOnly,2,,,,\r\n');
});

async function langNghe(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

async function setup(t) {
  return clientJson(await langNghe(t, taoMayChuNhapKho()));
}

function clientJson(base, headers = {}) {
  return async (path, data, status = 200) => {
    const response = await fetch(base + path, data === undefined ? { headers } : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(data),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
}

async function khoiDongBackend(t, tepNhatKy, actors = {}) {
  const module = new URL('./nhap-kho-http.mjs', import.meta.url);
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { taoMayChuNhapKho } from ${JSON.stringify(module.href)};
    const actors = ${JSON.stringify(actors)};
    const server = taoMayChuNhapKho({
      tepNhatKy: process.argv[1],
      xacThucNguoiDung: authorization => Object.hasOwn(actors, authorization) ? actors[authorization] : undefined,
    });
    server.prependListener('request', (request, response) => {
      if (request.headers['x-test-crash-before-ack'] !== '1') return;
      const end = response.end;
      response.end = function (...args) {
        if (response.statusCode === 200) process.kill(process.pid, 'SIGKILL');
        return end.apply(this, args);
      };
    });
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));
  `, tepNhatKy], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'close');
  const stderr = text(child.stderr);
  const stop = async () => {
    child.kill('SIGKILL');
    return exited;
  };
  t.after(stop);
  const port = await Promise.race([
    once(child.stdout, 'data').then(([chunk]) => Number(chunk.toString().trim())),
    exited.then(async () => { throw new Error(await stderr); }),
  ]);
  assert(Number.isInteger(port) && port > 0);
  return { base: `http://127.0.0.1:${port}`, stop, exited };
}

async function taoPhieu(api, id = 'PN-01', quantity = 2) {
  await api('/receipts', {
    id,
    warehouseId: 'KHO-A',
    lines: [{ sku: 'AO-01', quantity }],
  }, 201);
}

test('nhập hai món cùng barcode, gửi lại thao tác quét và chốt, tồn chỉ tăng hai', async (t) => {
  const api = await setup(t);
  await api('/skus', { sku: 'AO-01', barcodes: ['000123', 'ALT-123'] }, 201);
  await taoPhieu(api);
  const path = '/receipts/PN-01';
  const first = { requestId: 'scan-1', barcode: '000123' };
  assert.deepEqual(await api(`${path}/scans`, first), await api(`${path}/scans`, first));
  await api(`${path}/scans`, { requestId: 'scan-2', barcode: '000123' });
  assert.deepEqual(await api('/warehouses/KHO-A/stock'), { balances: [], movements: [] });
  assert.equal((await api(`${path}/submit`, {})).status, 'pending');

  const post = { requestId: 'post-1' };
  const posted = await Promise.all([api(`${path}/post`, post), api(`${path}/post`, post)]);
  assert.deepEqual(posted[0], posted[1]);
  assert.equal(posted[0].status, 'posted');
  assert.deepEqual(await api('/warehouses/KHO-A/stock'), {
    balances: [{ sku: 'AO-01', quantity: 2 }],
    movements: [{ receiptId: 'PN-01', sku: 'AO-01', quantity: 2 }],
  });
  assert.deepEqual(await api('/warehouses/KHO-B/stock'), { balances: [], movements: [] });
});

test('báo lệch phiếu, giữ số 0 đầu, chặn dùng một khóa cho nội dung khác', async (t) => {
  const api = await setup(t);
  await api('/skus', { sku: 'AO-01', barcodes: ['000123', 'ALT-123'] }, 201);
  await api('/skus', { sku: 'AO-02', barcodes: ['123'] }, 201);
  assert.equal((await api('/skus', { sku: 'AO-03', barcodes: ['000123'] }, 409)).code, 'BARCODE_IN_USE');
  await taoPhieu(api);
  const path = '/receipts/PN-01';
  assert.equal((await api(`${path}/post`, { requestId: 'post-1' }, 409)).code, 'INVALID_RECEIPT_STATUS');
  assert.equal((await api(`${path}/scans`, { requestId: 'unknown', barcode: '00123' }, 422)).code, 'UNKNOWN_BARCODE');
  assert.equal((await api(`${path}/scans`, { requestId: 'other', barcode: '123' }, 422)).code, 'SKU_NOT_ON_RECEIPT');
  await api(`${path}/scans`, { requestId: 'scan-1', barcode: '000123' });
  assert.equal((await api(`${path}/scans`, { requestId: 'scan-1', barcode: 'ALT-123' }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await api(`${path}/submit`, {}, 422)).code, 'RECEIPT_INCOMPLETE');
  await api(`${path}/scans`, { requestId: 'scan-2', barcode: 'ALT-123' });
  assert.equal((await api(`${path}/scans`, { requestId: 'scan-3', barcode: 'ALT-123' }, 422)).code, 'QUANTITY_EXCEEDED');
  await api(`${path}/submit`, {});
  await api(`${path}/post`, { requestId: 'post-1' });
  await taoPhieu(api, 'PN-02', 1);
  await api('/receipts/PN-02/scans', { requestId: 'scan-1', barcode: 'ALT-123' });
  await api('/receipts/PN-02/submit', {});
  assert.equal((await api('/receipts/PN-02/post', { requestId: 'post-1' }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await api(`${path}/post`, { requestId: 'post-2' }, 409)).code, 'INVALID_RECEIPT_STATUS');
});

test('RFID tách thiết bị và lượt đọc, đồng thời đối chiếu EPC duy nhất trong phiên', async (t) => {
  const api = await setup(t);
  const session = { id: 'phien-1', deviceId: 'FX9600-test', runIds: ['11', '12'], expectedEpcs: ['00AB', '00CD'] };
  await api('/scan-sessions', session, 201);
  const path = '/scan-sessions/phien-1';
  const scans = `${path}/observations`;
  const first = {
    deviceId: session.deviceId, runId: '11', requestId: 'report-1',
    observations: [
      { runId: '11', epc: '00ab', antenna: 1, rssi: -50, readCount: 2 },
      { runId: '12', epc: '00CD', readCount: 8 },
      { runId: '11', epc: 'C001' },
    ],
  };
  const results = await Promise.all([api(scans, first), api(scans, first)]);
  assert.deepEqual(results[0], { runId: '11', acceptedRecords: 2, otherRunRecords: 1 });
  assert.deepEqual(results[0], results[1]);
  const afterFirst = await api(path);
  assert.deepEqual(afterFirst.comparison, {
    soLuotDoc: 3, soEpcKhop: 1, soLuotLap: 1, thieu: ['00CD'], ngoaiMau: ['C001'],
  });
  assert.deepEqual(await api('/scan-sessions', session, 201), afterFirst);
  assert.equal((await api('/scan-sessions', { ...session, expectedEpcs: ['00AB', '00DD'] }, 409)).code,
    'SCAN_SESSION_IN_USE');

  assert.equal((await api(scans, { ...first, deviceId: 'FX9600-khac' }, 409)).code, 'SCAN_DEVICE_MISMATCH');
  assert.equal((await api(scans, { ...first, runId: '13' }, 409)).code, 'SCAN_RUN_MISMATCH');
  assert.equal((await api(scans, { ...first, observations: [{ runId: '11', epc: '00CD' }] }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await api('/scan-sessions', { ...session, id: 'phien-trung' }, 409)).code, 'SCAN_RUN_IN_USE');
  await api('/scan-sessions', { ...session, id: 'phien-khac', deviceId: 'FX9600-khac' }, 201);
  assert.equal((await api('/scan-sessions/phien-khac')).comparison.soEpcKhop, 0);

  assert.equal((await api(scans, {
    ...first, requestId: 'report-2', runId: '12',
    observations: [{ runId: '12', epc: '00CD' }, { runId: '12', epc: '00AB', readCount: 0 }],
  }, 400)).code, 'INVALID_READ_COUNT');
  assert.equal((await api(path)).runs[1].comparison.soLuotDoc, 0);
  await api(scans, {
    ...first, requestId: 'report-2', runId: '12',
    observations: [{ runId: '12', epc: '00CD' }, { runId: '12', epc: '00AB' }],
  });
  const result = await api(path);
  assert.equal(result.otherRunRecords, 1);
  assert.deepEqual(result.runs.map(({ comparison }) => comparison.soEpcKhop), [1, 2]);
  assert.deepEqual(result.comparison, {
    soLuotDoc: 5, soEpcKhop: 2, soLuotLap: 2, thieu: [], ngoaiMau: ['C001'],
  });
  assert.deepEqual(await api('/warehouses/KHO-A/stock'), { balances: [], movements: [] });
});

test('phát hai báo cáo FX9600 thật qua HTTP, loại ROSpec đến muộn và gộp đủ 10 EPC', async (t) => {
  const api = await setup(t);
  const { captures } = JSON.parse(readFileSync(new URL('./fx9600-lot-01-readback.json', import.meta.url), 'utf8'));
  const expectedEpcs = readFileSync(new URL('./zt411-lot-01.tsv', import.meta.url), 'utf8')
    .trimEnd().split(/\r?\n/).slice(1).map((row) => row.split('\t')[1]);
  const deviceId = 'FX96008358E5';
  const runIds = captures.map((capture) => String(capture.ro_spec_id));
  await api('/scan-sessions', { id: 'lot-01', deviceId, runIds, expectedEpcs }, 201);
  const path = '/scan-sessions/lot-01';
  for (const capture of captures) {
    const runId = String(capture.ro_spec_id);
    const observations = capture.raw_reports.flatMap(docBaoCaoFx9600);
    const onRun = observations.filter((record) => record.runId === runId);
    assert.deepEqual(onRun.map(({ epc, antenna, rssi, readCount }) => ({
      epc, port: antenna, rssi, tag_seen_count: readCount,
    })), capture.records);
    const otherRuns = {};
    for (const record of observations) {
      if (record.runId !== runId) otherRuns[record.runId] = (otherRuns[record.runId] ?? 0) + 1;
    }
    assert.deepEqual(otherRuns, capture.other_spec_reports);
    const payload = { deviceId, runId, requestId: `report-${runId}`, observations };
    const ack = await api(`${path}/observations`, payload);
    assert.equal(ack.acceptedRecords, capture.records.length);
    assert.equal(ack.otherRunRecords, Object.values(capture.other_spec_reports).reduce((sum, count) => sum + count, 0));
    const { comparison } = (await api(path)).runs.find((run) => run.runId === runId);
    assert.deepEqual(comparison, {
      soLuotDoc: capture.total_reads, soEpcKhop: capture.matched,
      soLuotLap: capture.total_reads - capture.unique, thieu: capture.missing, ngoaiMau: capture.unexpected,
    });
    assert.deepEqual(await api(`${path}/observations`, payload), ack);
  }
  const snapshot = await api(path);
  assert.equal(snapshot.otherRunRecords, 3);
  assert.deepEqual(snapshot.comparison, {
    soLuotDoc: 2918, soEpcKhop: 10, soLuotLap: 2908, thieu: [], ngoaiMau: [],
  });
});

test('decoder LLRP giữ số 0 đầu, chấp nhận báo cáo trống và từ chối dữ liệu hỏng', () => {
  assert.deepEqual(docBaoCaoFx9600('00f0001000f1000700080a8900000001').map(({ runId, epc }) => ({ runId, epc })),
    [{ runId: '1', epc: '0A' }]);
  assert.deepEqual(docBaoCaoFx9600(''), []);
  assert.throws(() => docBaoCaoFx9600('00xz'), /dạng hex/);
  assert.throws(() => docBaoCaoFx9600('00f0001000f1000700080a89000000'), /TLV/);
  assert.throws(() => docBaoCaoFx9600('00f0000b00f1000700080a'), /thiếu ROSpecID/);
});

test('backend nhận trọn gói LLRP và dùng chung khóa với đường nhận observations', async (t) => {
  const api = await setup(t);
  const deviceId = 'FX9600-test';
  const runId = '1';
  const path = '/scan-sessions/llrp';
  await api('/scan-sessions', { id: 'llrp', deviceId, runIds: [runId], expectedEpcs: ['0A'] }, 201);
  const payload = { deviceId, runId, requestId: 'r1', reportHex: '00f0001000f1000700080a8900000001' };
  const reports = path + '/llrp-reports';
  for (const reportHex of [null, 'xx', payload.reportHex + '00f0']) {
    assert.equal((await api(reports, { ...payload, reportHex }, 400)).code, 'INVALID_LLRP_REPORT');
  }
  assert.equal((await api(path)).comparison.soLuotDoc, 0);
  const observations = [{ epc: '0A', runId }];
  const ack = await api(path + '/observations', { deviceId, runId, requestId: 'r1', observations });
  assert.deepEqual(await api(reports, payload), ack);
  assert.equal((await api(reports, { ...payload, reportHex: '' }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await api(reports, { ...payload, deviceId: 'FX-khac' }, 409)).code, 'SCAN_DEVICE_MISMATCH');
  assert.equal((await api(reports, { ...payload, runId: '2' }, 409)).code, 'SCAN_RUN_MISMATCH');
  assert.deepEqual(await api(reports, { ...payload, requestId: 'r2', reportHex: '' }),
    { runId, acceptedRecords: 0, otherRunRecords: 0 });
  assert.equal((await api(path)).comparison.soLuotDoc, 1);
});

test('phát lại FX9600 qua HTTP sau khi mất ACK và gián đoạn giữa hai lượt', async (t) => {
  const backend = await langNghe(t, taoMayChuNhapKho());
  const attempts = [];
  let sessionId;
  let matPhanHoi = true;
  let gianDoan = true;
  const proxy = createServer(async (request, response) => {
    const body = request.method === 'POST' ? await text(request) : undefined;
    if (request.url === '/scan-sessions') sessionId = JSON.parse(body).id;
    const isReport = request.url.endsWith('/llrp-reports');
    if (isReport) {
      attempts.push(body);
      if (gianDoan && JSON.parse(body).runId === '35530') {
        response.writeHead(503).end();
        return;
      }
    }
    const ack = await fetch(backend + request.url, {
      method: request.method, body, headers: { 'Content-Type': 'application/json' },
    });
    const result = await ack.text();
    if (isReport && matPhanHoi && ack.ok) {
      matPhanHoi = false;
      response.destroy();
      return;
    }
    response.writeHead(ack.status).end(result);
  });
  const base = await langNghe(t, proxy);
  await assert.rejects(phatLai([], base), /35530-1.*HTTP 503/);
  assert.deepEqual(attempts.map((body) => JSON.parse(body).requestId),
    ['390833-1', '390833-1', '35530-1', '35530-1', '35530-1']);
  assert.equal(attempts[0], attempts[1]);
  assert.equal(new Set(attempts.slice(2)).size, 1);
  const partial = await (await fetch(backend + '/scan-sessions/' + sessionId)).json();
  assert.deepEqual(partial.runs.map(({ comparison }) => comparison.soLuotDoc), [1415, 0]);

  gianDoan = false;
  const result = await phatLai([], base);
  assert.deepEqual(result.runs.map(({ comparison }) => comparison.soEpcKhop), [8, 9]);
  assert.deepEqual(result.comparison, { soLuotDoc: 2918, soEpcKhop: 10, soLuotLap: 2908, thieu: [], ngoaiMau: [] });
  assert.equal(result.otherRunRecords, 3);
  assert.deepEqual(await phatLai([], base), result);
});

test('tệp một lượt có phần hex quá 16 KiB vẫn phát được khi các quan sát vừa giới hạn', async (t) => {
  const { captures } = JSON.parse(readFileSync(new URL('./fx9600-lot-01-readback.json', import.meta.url)));
  const capture = captures[0];
  const largeParameter = '03ff2004' + '00'.repeat(8192);
  const dir = await mkdtemp(join(tmpdir(), 'rfid-replay-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'capture.json');
  await writeFile(file, JSON.stringify({ raw_reports: [largeParameter + capture.raw_reports[0]] }));
  const base = await langNghe(t, taoMayChuNhapKho());
  const args = [file, String(capture.ro_spec_id)];
  const result = await phatLai(args, base);
  assert.equal(result.comparison.soLuotDoc, capture.total_reads);
  assert.equal(result.comparison.soEpcKhop, capture.matched);
  assert.equal(result.otherRunRecords, 2);
  assert.deepEqual(await phatLai(args, base), result);
});

test('backend ghi nhận 1.000 lượt đọc từ 100 EPC qua nhiều yêu cầu HTTP', async (t) => {
  const api = await setup(t);
  const expectedEpcs = Array.from({ length: 100 }, (_, index) => index.toString(16).padStart(24, '0'));
  const deviceId = 'FX9600-test';
  const runId = '123';
  const path = '/scan-sessions/lot-100';
  await api('/scan-sessions', { id: 'lot-100', deviceId, runIds: [runId], expectedEpcs }, 201);
  const observations = expectedEpcs.map((epc) => ({ runId, epc })).reverse();
  await Promise.all(Array.from({ length: 10 }, (_, index) => api(`${path}/observations`, {
    deviceId, runId, requestId: `report-${index}`, observations,
  })));
  assert.deepEqual((await api(path)).comparison, {
    soLuotDoc: 1000, soEpcKhop: 100, soLuotLap: 900, thieu: [], ngoaiMau: [],
  });
});

test('phát lại lượt FX9600 bị ngắt và lượt phục hồi từ hai tệp thực, giữ số đếm riêng', async (t) => {
  const base = await langNghe(t, taoMayChuNhapKho());
  for (const [file, reads] of [
    ['fx9600-live-ngat-lot-01.json', 515],
    ['fx9600-live-khoi-phuc-lot-01.json', 1617],
  ]) {
    const capture = new URL(file, import.meta.url);
    const result = await phatLai([capture], base);
    assert.equal(result.otherRunRecords, 3);
    assert.deepEqual(result.comparison, {
      soLuotDoc: reads, soEpcKhop: 10, soLuotLap: reads - 10, thieu: [], ngoaiMau: [],
    });
    assert.deepEqual(await phatLai([capture], base), result);
  }
});

test('phiếu nhập RFID lô 01 báo đúng tem thiếu, 1.621 lượt đọc thành 10 món và một dòng sổ', async (t) => {
  const base = await langNghe(t, taoMayChuNhapKho());
  const api = clientJson(base);
  const sku = 'SKU-LOT-01';
  const path = '/receipts/PN-LOT-01';
  const items = readFileSync(new URL('./zt411-lot-01.tsv', import.meta.url), 'utf8')
    .trimEnd().split(/\r?\n/).slice(1).map((row) => {
      const [barcode, epc] = row.split('\t');
      return { id: barcode, sku, barcode, epc };
    });
  await api('/skus', { sku, barcodes: ['SKU-LOT-01'] }, 201);
  for (const item of items) await api('/items', item, 201);
  const lines = [{ sku, quantity: items.length, itemIds: items.map((item) => item.id) }];
  await api('/receipts', { id: 'PN-LOT-01', warehouseId: 'KHO-A', lines }, 201);

  const { captures } = JSON.parse(readFileSync(new URL('./fx9600-lot-01-readback.json', import.meta.url)));
  const partial = captures.find((capture) => capture.ro_spec_id === 35530);
  const runId = String(partial.ro_spec_id);
  const first = await moPhienFx9600([runId], base);
  await api(path + '/scan-sessions', { sessionId: first.id });
  for (const [i, hex] of partial.raw_reports.entries()) await first.gui(runId, i + 1, hex);
  const incomplete = await api(path + '/submit', {}, 422);
  assert.equal(incomplete.code, 'RECEIPT_INCOMPLETE');
  assert.equal(incomplete.details[0].scanned, 9);
  assert.deepEqual(incomplete.details[0].missingItems, [items[6]]);
  assert.equal((await api(path + '/scans', { requestId: 'serial-01', barcode: items[0].barcode })).scanned, 9);

  const file = new URL('./fx9600-live-lot-01.json', import.meta.url);
  const full = await phatLai([file], base);
  assert.equal(full.comparison.soLuotDoc, 1621);
  const applied = await api(path + '/scan-sessions', { sessionId: full.id });
  assert.equal(applied.lines[0].scanned, 10);
  assert.deepEqual(applied.lines[0].missingItems, []);
  const again = await api(path + '/scans', { requestId: 'serial-07', barcode: items[6].barcode });
  assert.equal(again.scanned, 10);
  assert.deepEqual(await api(path + '/scan-sessions', { sessionId: full.id }), applied);
  assert.equal((await api(path + '/submit', {})).status, 'pending');
  const stock = '/warehouses/KHO-A/stock';
  assert.deepEqual(await api(stock), { balances: [], movements: [] });
  const post = { requestId: 'chot-lot-01' };
  const [a, b] = await Promise.all([api(path + '/post', post), api(path + '/post', post)]);
  assert.equal(a.status, 'posted');
  assert.deepEqual(a, b);
  assert.deepEqual(await phatLai([file], base), full);
  assert.deepEqual(await api(path + '/post', post), a);
  assert.deepEqual(await api(path), a);
  const postedStock = await api(stock);
  assert.deepEqual(postedStock, {
    balances: [{ sku, quantity: 10 }], movements: [{ receiptId: 'PN-LOT-01', sku, quantity: 10 }],
  });
  t.diagnostic(`Lượt 35530 thiếu ${incomplete.details[0].missingItems[0].barcode}. ` +
    `Lượt đủ có ${full.comparison.soLuotDoc} lần đọc, phiếu ghi nhận ${again.scanned} món. ` +
    `Sau chốt và phát lại, tồn ${postedStock.balances[0].quantity}, sổ có ${postedStock.movements.length} dòng.`);
});

test('phiếu chỉ nhận đúng EPC của phiên, phân biệt barcode chung và barcode cá thể', async (t) => {
  const api = await setup(t);
  const sku = 'SP';
  await api('/skus', { sku, barcodes: ['CHUNG'] }, 201);
  const items = [
    { id: 'i1', sku, barcode: '001', epc: '00AA' },
    { id: 'i2', sku, barcode: '002', epc: '00BB' },
    { id: 'i3', sku, barcode: '003', epc: '00CC' },
  ];
  for (const item of items) await api('/items', item, 201);
  const lines = [{ sku, quantity: 2, itemIds: ['i1', 'i2'] }];
  for (const id of ['PN', 'PN2']) await api('/receipts', { id, warehouseId: 'K', lines }, 201);
  const path = '/receipts/PN';
  const session = { id: 's1', deviceId: 'fx', runIds: ['1'], expectedEpcs: ['00aa'] };
  await api('/scan-sessions', session, 201);
  await api('/scan-sessions', { ...session, id: 's2', runIds: ['2'], expectedEpcs: ['00AA', '00CC'] }, 201);
  assert.equal((await api(path + '/scan-sessions', { sessionId: 's2' }, 422)).code, 'SCAN_MANIFEST_MISMATCH');
  assert.equal((await api(path + '/scan-sessions', { sessionId: 'missing' }, 404)).code, 'SCAN_SESSION_NOT_FOUND');

  const link = { sessionId: 's1' };
  assert.equal((await api(path + '/scan-sessions', { ...link, matched: ['00BB'] })).lines[0].scanned, 0);
  assert.equal((await api('/receipts/PN2/scan-sessions', link, 409)).code, 'SCAN_SESSION_ASSIGNED');
  const scans = path + '/scans';
  assert.equal((await api(scans, { requestId: 'x', barcode: 'CHUNG' }, 422)).code, 'ITEM_BARCODE_REQUIRED');
  assert.equal((await api(scans, { requestId: 'x', barcode: '003' }, 422)).code, 'ITEM_NOT_ON_RECEIPT');
  const batch = { deviceId: 'fx', runId: '1', requestId: 'r', observations: [
    { runId: '1', epc: '00BB' }, { runId: '99', epc: '00AA' },
  ] };
  await api('/scan-sessions/s1/observations', batch);
  assert.equal((await api(path)).lines[0].scanned, 0);
  const barcode = { requestId: 'b1', barcode: '001' };
  const one = await api(scans, barcode);
  assert.equal(one.scanned, 1);
  assert.deepEqual(await api(scans, { ...barcode, requestId: 'b2' }), one);
  assert.equal((await api(scans, { ...barcode, barcode: '002' }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  await api('/scan-sessions/s1/observations', {
    ...batch, requestId: 'r2', observations: [{ runId: '1', epc: '00AA', readCount: 800 }],
  });
  const receipt = await api(path);
  assert.equal(receipt.lines[0].scanned, one.scanned);
  assert.deepEqual(receipt.lines[0].missingItems, [items[1]]);
  assert.equal((await api(scans, { requestId: 'b3', barcode: '002' })).scanned, 2);
  await api(path + '/submit', {});
  assert.equal((await api(path + '/scan-sessions', { sessionId: 's2' }, 409)).code, 'INVALID_RECEIPT_STATUS');
});

test('mã cá thể duy nhất, danh sách phiếu sai bị từ chối toàn bộ', async (t) => {
  const api = await setup(t);
  await api('/skus', { sku: 'A', barcodes: ['SKU-A'] }, 201);
  await api('/skus', { sku: 'B', barcodes: ['SKU-B'] }, 201);
  const item = { id: 'i1', sku: 'A', barcode: '001', epc: '00ab' };
  assert.deepEqual(await api('/items', item, 201), { ...item, epc: '00AB' });
  assert.equal((await api('/items', item, 409)).code, 'ITEM_IN_USE');
  const next = { id: 'i2', sku: 'B', barcode: '002', epc: '00CD' };
  assert.equal((await api('/items', { ...next, epc: '00AB' }, 409)).code, 'EPC_IN_USE');
  assert.equal((await api('/items', { ...next, barcode: '001' }, 409)).code, 'BARCODE_IN_USE');
  assert.equal((await api('/items', { ...next, barcode: 'SKU-B' }, 409)).code, 'BARCODE_IN_USE');
  assert.equal((await api('/skus', { sku: 'C', barcodes: ['001'] }, 409)).code, 'BARCODE_IN_USE');
  await api('/items', next, 201);
  const receipt = { id: 'PN', warehouseId: 'K' };
  for (const [itemIds, quantity, status, code] of [
    [['i1'], 2, 400, 'ITEM_QUANTITY_MISMATCH'],
    [['i1', 'i1'], 2, 400, 'DUPLICATE_RECEIPT_ITEM'],
    [['i1', 'missing'], 2, 422, 'UNKNOWN_ITEM'],
    [['i1', 'i2'], 2, 422, 'ITEM_SKU_MISMATCH'],
  ]) {
    const res = await api('/receipts', { ...receipt, lines: [{ sku: 'A', quantity, itemIds }] }, status);
    assert.equal(res.code, code);
  }
  await api('/receipts', { ...receipt, lines: [{ sku: 'A', quantity: 1, itemIds: ['i1'] }] }, 201);
});

test('hai phiếu đồng thời chốt cùng cá thể chỉ một phiếu được ghi sổ', async (t) => {
  const base = await langNghe(t, taoMayChuNhapKho());
  const api = clientJson(base);
  await api('/skus', { sku: 'A', barcodes: ['A'] }, 201);
  await api('/skus', { sku: 'B', barcodes: ['B'] }, 201);
  await api('/items', { id: 'i1', sku: 'A', barcode: '001', epc: '00AA' }, 201);
  const ids = ['PN1', 'PN2'];
  const lines = [{ sku: 'B', quantity: 1 }, { sku: 'A', quantity: 1, itemIds: ['i1'] }];
  for (const id of ids) {
    await api('/receipts', { id, warehouseId: id, lines }, 201);
    await api('/receipts/' + id + '/scans', { requestId: 'qty', barcode: 'B' });
    await api('/receipts/' + id + '/scans', { requestId: 'item', barcode: '001' });
    await api('/receipts/' + id + '/submit', {});
  }
  const responses = await Promise.all(ids.map((id) => fetch(base + '/receipts/' + id + '/post', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: id }),
  })));
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const winner = ids[responses.findIndex((r) => r.ok)];
  const loser = ids.find((id) => id !== winner);
  const failure = await responses.find((r) => !r.ok).json();
  assert.deepEqual(failure, { code: 'ITEM_ALREADY_RECEIVED', details: { id: 'i1', receiptId: winner } });
  assert.deepEqual(await api('/warehouses/' + loser + '/stock'), { balances: [], movements: [] });
  assert.equal((await api('/receipts/' + loser)).status, 'pending');
  assert.deepEqual((await api('/warehouses/' + winner + '/stock')).movements,
    lines.map(({ sku }) => ({ receiptId: winner, sku, quantity: 1 })));
});

test('TC22R đối chiếu từng cặp barcode và EPC thực của lô 01 qua HTTP', async (t) => {
  const api = await setup(t);
  const { pairs } = JSON.parse(readFileSync(new URL('./tc22r-lot-01-pairs.json', import.meta.url)));
  const manifest = readFileSync(new URL('./zt411-lot-01.tsv', import.meta.url), 'utf8')
    .trimEnd().split(/\r?\n/).slice(1).map((row) => row.split('\t'));
  const byBarcode = new Map(manifest);
  assert.deepEqual(pairs.map((p) => p.barcode).sort(), [...byBarcode.keys()].sort());

  const sku = 'LOT-01';
  await api('/skus', { sku, barcodes: [sku] }, 201);
  for (const [barcode, epc] of manifest) await api('/items', { id: barcode, sku, barcode, epc }, 201);
  await api('/receipts', { id: 'PN-TC22R', warehouseId: 'KHO-A',
    lines: [{ sku, quantity: manifest.length, itemIds: [...byBarcode.keys()] }] }, 201);
  const path = '/receipts/PN-TC22R';
  const session = { id: 'tc22-lot-01', deviceId: 'TC22R',
    runIds: pairs.map((p) => p.barcode), expectedEpcs: [...byBarcode.values()] };
  await api('/scan-sessions', session, 201);
  await api(path + '/scan-sessions', { sessionId: session.id });

  for (const [index, p] of pairs.entries()) {
    assert.equal(p.decoder, 'CODE128');
    assert.equal(p.unique_tags, 1);
    assert.equal(p.epc, byBarcode.get(p.barcode), p.barcode);
    const scan = await api(path + '/scans', { barcode: p.barcode, requestId: 'bc-' + p.barcode });
    assert.equal(scan.scanned, index + 1);
    const batch = { deviceId: session.deviceId, runId: p.barcode, requestId: 'rf-' + p.barcode,
      observations: [{ runId: p.barcode, epc: p.epc, readCount: p.reads, rssi: p.rssi }] };
    await api('/scan-sessions/tc22-lot-01/observations', batch);
    assert.equal((await api(path)).lines[0].scanned, index + 1);
  }
  assert.deepEqual((await api(path)).lines[0].missingItems, []);
  const snapshot = await api('/scan-sessions/tc22-lot-01');
  assert.equal(snapshot.comparison.soEpcKhop, manifest.length);
  assert.equal(snapshot.comparison.soLuotDoc, pairs.reduce((n, p) => n + p.reads, 0));
  assert.deepEqual(snapshot.comparison.ngoaiMau, []);
});

test('phát lại gói Android đã mất phản hồi, loại EPC ngoài phiếu và chỉ ghi sổ một lần', async (t) => {
  const base = await langNghe(t, taoMayChuNhapKho());
  const api = clientJson(base);
  const proof = JSON.parse(readFileSync(new URL('./tc22r-android-lot-01.json', import.meta.url)));
  const { receipt, session } = await moPhieuThu(base, proof.bench);
  const receiptPath = '/receipts/' + receipt;
  const { path, body } = proof.offline.queuedEnvelope;
  await api(receiptPath + '/scans', { barcode: proof.barcode.value, requestId: 'barcode-07' });
  await api(path, { deviceId: 'TC22R', requestId: 'rfid-07', runId: 'single',
    observations: [{ runId: 'single', epc: proof.single.epc }] });
  assert.equal((await api(receiptPath)).lines[0].scanned, 1);
  assert.deepEqual(await api(path, body), await api(path, body));
  const lot = (await api('/scan-sessions/' + session)).runs.find(run => run.runId === 'lot');
  assert.deepEqual(lot.comparison, proof.lot.comparison);
  assert.equal((await api(receiptPath)).lines[0].scanned, 10);
  await api(receiptPath + '/submit', {});
  const post = { requestId: proof.posting.requestId };
  assert.deepEqual(await api(receiptPath + '/post', post), await api(receiptPath + '/post', post));
  assert.deepEqual(await api('/warehouses/KHO-A/stock'), proof.stockAfter);
});

test('nhật ký giữ lô TC22R qua khởi động lại và mất phản hồi chốt', { timeout: 10_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-tc22-restart-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = join(dir, 'nhap-kho.sqlite');
  const original = await khoiDongBackend(t, journal);
  const api = clientJson(original.base);
  const proof = JSON.parse(readFileSync(new URL('./tc22r-android-lot-01.json', import.meta.url)));
  const { receipt, session } = await moPhieuThu(original.base, proof.bench);
  const receiptPath = '/receipts/' + receipt;
  const scanPath = '/scan-sessions/' + session;
  const stockPath = '/warehouses/KHO-A/stock';
  const barcode = { barcode: proof.barcode.value, requestId: 'barcode-07' };
  const scanned = await api(receiptPath + '/scans', barcode);
  const { path, body } = proof.offline.queuedEnvelope;
  const accepted = await api(path, body);
  const savedSession = await api(scanPath);
  const savedReceipt = await api(receiptPath);
  assert.equal(savedReceipt.lines[0].scanned, 10);
  assert.deepEqual(await api(stockPath), proof.stockBefore);
  await original.stop();

  const restored = await khoiDongBackend(t, journal);
  const afterRestart = clientJson(restored.base);
  assert.deepEqual(await afterRestart(receiptPath), savedReceipt);
  assert.deepEqual(await afterRestart(scanPath), savedSession);
  assert.deepEqual(await afterRestart(receiptPath + '/scans', barcode), scanned);
  assert.deepEqual(await afterRestart(path, body), accepted);
  assert.equal((await afterRestart(path, { ...body, observations: [] }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await afterRestart(receiptPath + '/submit', {})).status, 'pending');

  const post = { requestId: proof.posting.requestId };
  await assert.rejects(fetch(restored.base + receiptPath + '/post', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-crash-before-ack': '1' },
    body: JSON.stringify(post),
  }), TypeError);
  assert.deepEqual(await restored.exited, [null, 'SIGKILL']);

  const restarted = await khoiDongBackend(t, journal);
  const afterCrash = clientJson(restarted.base);
  const posted = await afterCrash(receiptPath);
  assert.equal(posted.status, 'posted');
  assert.equal(posted.lines[0].scanned, 10);
  assert.deepEqual(await afterCrash(receiptPath + '/post', post), posted);
  assert.deepEqual(await afterCrash(path, body), accepted);
  assert.deepEqual(await afterCrash(scanPath), savedSession);
  assert.deepEqual(await afterCrash(stockPath), proof.stockAfter);
  await restarted.stop();
});

test('nhật ký FX9600 giữ ba lượt qua khởi động lại và khóa khi backend đang dùng', { timeout: 10_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-fx9600-restart-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = join(dir, 'nhap-kho.sqlite');
  const original = await khoiDongBackend(t, journal);
  const captures = [
    ['fx9600-live-ngat-lot-01.json', 515],
    ['fx9600-live-khoi-phuc-lot-01.json', 1617],
    ['fx9600-live-lot-01.json', 1621],
  ];
  const snapshots = [];
  for (const [filename, reads] of captures) {
    const file = new URL(filename, import.meta.url);
    const snapshot = await phatLai([file], original.base);
    assert.deepEqual(snapshot.comparison, {
      soLuotDoc: reads, soEpcKhop: 10, soLuotLap: reads - 10, thieu: [], ngoaiMau: [],
    });
    snapshots.push({ file, snapshot });
  }
  await assert.rejects(khoiDongBackend(t, journal), /database is locked/);
  await original.stop();

  const restarted = await khoiDongBackend(t, journal);
  const api = clientJson(restarted.base);
  for (const { file, snapshot } of snapshots) {
    assert.deepEqual(await api('/scan-sessions/' + snapshot.id), snapshot);
    assert.deepEqual(await phatLai([file], restarted.base), snapshot);
  }
  await restarted.stop();
});

const actorsSuaPhieu = {
  'Bearer token-test-duyet': { id: 'duyet-thu', canCorrectReceipts: true, canAdjustInventory: true, canApproveCatalogImport: true, warehouseIds: ['KHO-A', 'KHO-B'] },
  'Bearer token-test-kho-a': { id: 'quan-ly-a', canCorrectReceipts: true, canAdjustInventory: true, warehouseIds: ['KHO-A'] },
  'Bearer token-test-readonly': { id: 'chi-xem', canCorrectReceipts: false, warehouseIds: ['KHO-A', 'KHO-B'] },
};
const credentialDuyet = { Authorization: 'Bearer token-test-duyet' };

async function danhMucThu(api, count, pairs = []) {
  await api('/skus', { sku: 'SKU-U08', barcodes: ['SKU-U08'] }, 201);
  const items = [];
  for (let index = 1; index <= count; index++) {
    const id = 'ITEM-' + String(index).padStart(3, '0');
    const pair = pairs[index - 1];
    const barcode = pair?.barcode ?? id;
    const epc = pair?.epc ?? index.toString(16).padStart(24, '0');
    items.push(await api('/items', { id, sku: 'SKU-U08', barcode, epc }, 201));
  }
  return items;
}

async function lapPhieuCaThe(api, id, items, fields = {}) {
  const path = '/receipts/' + id;
  await api('/receipts', {
    id, warehouseId: 'KHO-A', ...fields,
    lines: [{ sku: 'SKU-U08', quantity: items.length, itemIds: items.map(({ id }) => id) }],
  }, 201);
  for (const item of items) await api(path + '/scans', { requestId: item.id, barcode: item.barcode });
  await api(path + '/submit', {});
  return path;
}

test('U08 theo PL02 đạt A=55/B=30, hủy và đảo có quyền, khôi phục lần đảo mất ACK', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-u08-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = join(dir, 'nhap-kho.sqlite');
  const original = await khoiDongBackend(t, journal, actorsSuaPhieu);
  const api = clientJson(original.base);
  const manager = clientJson(original.base, credentialDuyet);
  const items = await danhMucThu(api, 125);
  const stockA = '/warehouses/KHO-A/stock';
  const stockB = '/warehouses/KHO-B/stock';
  const soDu = async client => Promise.all([stockA, stockB].map(async route => (await client(route)).balances[0]?.quantity ?? 0));

  const opening = await lapPhieuCaThe(api, 'DAU-KY', items.slice(0, 100));
  await api(opening + '/post', { requestId: 'post-dau-ky' });
  assert.deepEqual(await soDu(api), [100, 0]);

  const inbound = await lapPhieuCaThe(api, 'U08-NHAP', items.slice(100));
  await api(inbound + '/post', { requestId: 'post-nhap' });
  assert.deepEqual(await soDu(api), [125, 0]);
  const outbound = await lapPhieuCaThe(api, 'U08-XUAT', items.slice(0, 40), { type: 'outbound' });
  await api(outbound + '/post', { requestId: 'post-xuat' });
  assert.deepEqual(await soDu(api), [85, 0]);
  const transfer = { type: 'transfer', destinationWarehouseId: 'KHO-B' };
  const moved = items.slice(40, 70);
  const cancelled = await lapPhieuCaThe(api, 'U08-HUY', moved.slice(0, 1), transfer);
  const cancel = { requestId: 'huy-1', reason: 'Hủy phiếu thử trước khi chốt' };
  assert.equal((await api(cancelled + '/cancel', cancel, 401)).code, 'AUTH_REQUIRED');
  const record = await manager(cancelled + '/cancel', { ...cancel, actorId: 'gia-mao', at: 'gia-mao' });
  assert.equal(record.status, 'cancelled');
  assert.equal(record.correction.actorId, 'duyet-thu');
  assert.match(record.correction.at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(record.correction.reason, cancel.reason);
  assert.equal((await manager(cancelled + '/post', { requestId: 'post-huy' }, 409)).code, 'INVALID_RECEIPT_STATUS');
  assert.deepEqual(await soDu(api), [85, 0]);

  const path = await lapPhieuCaThe(api, 'U08-CHUYEN', moved, transfer);
  await api(path + '/post', { requestId: 'post-chuyen' });
  assert.deepEqual(await soDu(api), [55, 30]);
  const reverse = { requestId: 'dao-1', reason: 'Đảo giao dịch thử theo PL02' };
  for (const credential of ['Bearer token-test-readonly', 'Bearer token-test-kho-a']) {
    const restricted = clientJson(original.base, { Authorization: credential });
    assert.equal((await restricted(path + '/reverse', reverse, 403)).code, 'FORBIDDEN_RECEIPT_CORRECTION');
  }
  assert.equal((await manager(path + '/reverse', { ...reverse, reason: '  ' }, 400)).code, 'INVALID_CORRECTION_REASON');
  assert.deepEqual(await soDu(api), [55, 30]);

  await assert.rejects(fetch(original.base + path + '/reverse', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...credentialDuyet, 'x-test-crash-before-ack': '1' },
    body: JSON.stringify(reverse),
  }), TypeError);
  assert.deepEqual(await original.exited, [null, 'SIGKILL']);

  const savedJournal = new DatabaseSync(journal, { readOnly: true });
  try {
    const saved = savedJournal.prepare(
      "SELECT path, body FROM nhat_ky_nhap_kho WHERE path LIKE '%/cancel' OR path LIKE '%/reverse' ORDER BY seq",
    ).all();
    assert.deepEqual(saved.map(row => row.path), [cancelled + '/cancel', path + '/reverse']);
    assert.deepEqual(JSON.parse(saved[0].body), { ...cancel, actorId: 'duyet-thu', at: record.correction.at });
    const { at, ...correction } = JSON.parse(saved[1].body);
    assert.match(at, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(correction, { ...reverse, actorId: 'duyet-thu' });
  } finally {
    savedJournal.close();
  }

  const restored = await khoiDongBackend(t, journal, actorsSuaPhieu);
  const replay = clientJson(restored.base, credentialDuyet);
  const reversal = await replay(path);
  assert.equal(reversal.status, 'reversed');
  assert.equal(reversal.correction.actorId, 'duyet-thu');
  assert.equal(reversal.correction.reason, reverse.reason);
  assert.deepEqual(await replay(path + '/reverse', reverse), reversal);
  assert.equal((await replay(path + '/reverse', { ...reverse, reason: 'Khác' }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await replay(path + '/reverse', { ...reverse, requestId: 'moi' }, 409)).code, 'INVALID_RECEIPT_STATUS');
  assert.deepEqual(await replay(cancelled + '/cancel', cancel), record);
  assert.deepEqual(await soDu(replay), [85, 0]);
  assert.deepEqual((await replay(stockA)).movements.map(movement => movement.quantity), [100, 25, -40, -30, 30]);
  assert.deepEqual((await replay(stockB)).movements, [
    { receiptId: 'U08-CHUYEN', sku: 'SKU-U08', quantity: 30 },
    { receiptId: 'U08-CHUYEN', sku: 'SKU-U08', quantity: -30, reversalRequestId: reverse.requestId },
  ]);
  const repeat = await lapPhieuCaThe(replay, 'U08-CHUYEN-LAI', moved, transfer);
  await replay(repeat + '/post', { requestId: 'post-chuyen-lai' });
  assert.deepEqual(await soDu(replay), [55, 30]);
});

test('chặn đảo giao dịch cá thể đã có giao dịch sau và khôi phục được vị trí qua chuỗi đảo', async t => {
  const server = taoMayChuNhapKho({
    xacThucNguoiSuaPhieu: authorization => actorsSuaPhieu[authorization],
  });
  const api = clientJson(await langNghe(t, server), credentialDuyet);
  const items = await danhMucThu(api, 2);
  const transactions = [
    ['NHAP-1', items, {}],
    ['XUAT-1', items, { type: 'outbound' }],
    ['NHAP-2', items.slice(1), {}],
    ['XUAT-2', items.slice(1), { type: 'outbound' }],
  ];
  for (const [id, rows, fields] of transactions) {
    const path = await lapPhieuCaThe(api, id, rows, fields);
    await api(path + '/post', { requestId: 'post-' + id });
  }
  const stock = '/warehouses/KHO-A/stock';
  const snapshot = await api(stock);
  const revert = (id, status = 200) => api('/receipts/' + id + '/reverse', {
    requestId: 'dao-' + id, reason: 'Đảo chứng từ thử',
  }, status);
  assert.equal((await revert('XUAT-1', 409)).code, 'ITEM_MOVED_SINCE_POST');
  assert.deepEqual(await api(stock), snapshot);
  for (const [id, balance] of [['XUAT-2', 1], ['NHAP-2', 0], ['XUAT-1', 2], ['NHAP-1', 0]]) {
    assert.equal((await revert(id)).status, 'reversed');
    assert.equal((await api(stock)).balances[0].quantity, balance);
  }
});

test('U09 hai yêu cầu đồng thời cùng xuất một cá thể, sổ chỉ ghi một lần', async t => {
  const base = await langNghe(t, taoMayChuNhapKho());
  const api = clientJson(base);
  const items = await danhMucThu(api, 1);
  const inbound = await lapPhieuCaThe(api, 'U09-DAU-KY', items);
  await api(inbound + '/post', { requestId: 'u09-nhap' });
  const left = await lapPhieuCaThe(api, 'U09-XUAT-1', items, { type: 'outbound' });
  const right = await lapPhieuCaThe(api, 'U09-XUAT-2', items, { type: 'outbound' });
  const responses = await Promise.all([left, right].map((path, index) => fetch(base + path + '/post', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: 'u09-xuat-' + index }),
  })));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const winner = await responses.find(response => response.ok).json();
  const conflict = await responses.find(response => !response.ok).json();
  assert.equal(winner.status, 'posted');
  assert.deepEqual(conflict, {
    code: 'ITEM_NOT_AT_WAREHOUSE', details: { id: items[0].id, warehouseId: 'KHO-A' },
  });
  assert.deepEqual(await api('/warehouses/KHO-A/stock'), {
    balances: [{ sku: 'SKU-U08', quantity: 0 }],
    movements: [
      { receiptId: 'U09-DAU-KY', sku: 'SKU-U08', quantity: 1 },
      { receiptId: winner.id, sku: 'SKU-U08', quantity: -1 },
    ],
  });
});

test('U10 kiểm kê barcode và EPC không đếm đôi, chỉ người có quyền ở các kho liên quan mới điều chỉnh', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-u10-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = join(dir, 'nhap-kho.sqlite');
  const backend = await khoiDongBackend(t, journal, actorsSuaPhieu);
  const api = clientJson(backend.base);
  const { pairs } = JSON.parse(readFileSync(new URL('./tc22r-lot-01-pairs.json', import.meta.url), 'utf8'));
  const sample = pairs.slice(0, 4);
  assert.equal(sample.length, 4);
  const [matched, missing, extra, misplaced] = await danhMucThu(api, sample.length, sample);
  const stockA = '/warehouses/KHO-A/stock';
  const stockB = '/warehouses/KHO-B/stock';
  const openingA = await lapPhieuCaThe(api, 'DAU-A', [matched, missing]);
  await api(openingA + '/post', { requestId: 'post-a' });
  const openingB = await lapPhieuCaThe(api, 'DAU-B', [misplaced], { warehouseId: 'KHO-B' });
  await api(openingB + '/post', { requestId: 'post-b' });
  const beforeA = await api(stockA);
  const beforeB = await api(stockB);

  const session = { id: 'KK-U10', warehouseId: 'KHO-A' };
  const path = '/inventory-counts/' + session.id;
  assert.equal((await api('/inventory-counts', session, 201)).expectedCount, 2);
  const first = { requestId: 'tc22r-barcode', barcodes: [matched.barcode, extra.barcode] };
  await api(path + '/observations', first);
  const next = {
    requestId: 'tc22r-rfid', epcs: [matched.epc, matched.epc, extra.epc, misplaced.epc, 'dead'],
    barcodes: ['BARCODE-LA'],
  };
  const report = await api(path + '/observations', next);
  assert.equal(report.expectedCount, 2);
  assert.equal(report.observedCount, 3);
  assert.deepEqual(report.matched, [matched.id]);
  assert.deepEqual(report.missing, [missing.id]);
  assert.deepEqual(report.extra, [extra.id]);
  assert.deepEqual(report.misplaced, [{ itemId: misplaced.id, warehouseId: 'KHO-B' }]);
  assert.deepEqual(report.unknown, { barcodes: ['BARCODE-LA'], epcs: ['DEAD'] });
  assert.deepEqual(await api(path + '/observations', next), report);
  assert.equal((await api(path + '/observations', { ...next, barcodes: [] }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(await api(stockA), beforeA);
  assert.deepEqual(await api(stockB), beforeB);

  const adjustment = { requestId: 'chot-kk', reason: 'Đối chiếu lại các cá thể lệch', adjustItemIds: [missing.id, extra.id, misplaced.id] };
  assert.equal((await api(path + '/post', adjustment, 401)).code, 'AUTH_REQUIRED');
  for (const credential of ['Bearer token-test-readonly', 'Bearer token-test-kho-a']) {
    const restricted = clientJson(backend.base, { Authorization: credential });
    assert.equal((await restricted(path + '/post', adjustment, 403)).code, 'FORBIDDEN_INVENTORY_ADJUSTMENT');
  }
  const manager = clientJson(backend.base, credentialDuyet);
  assert.equal((await manager(path + '/post', { ...adjustment, adjustItemIds: ['DEAD'] }, 422)).code, 'INVALID_INVENTORY_ADJUSTMENT_ITEM');
  assert.deepEqual(await api(stockA), beforeA);
  assert.deepEqual(await api(stockB), beforeB);

  await assert.rejects(fetch(backend.base + path + '/post', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...credentialDuyet, 'x-test-crash-before-ack': '1' },
    body: JSON.stringify({ ...adjustment, actorId: 'gia-mao' }),
  }), TypeError);
  assert.deepEqual(await backend.exited, [null, 'SIGKILL']);
  const restarted = await khoiDongBackend(t, journal, actorsSuaPhieu);
  const replay = clientJson(restarted.base, credentialDuyet);
  const posted = await replay(path);
  assert.equal(posted.status, 'posted');
  assert.equal(posted.approval.actorId, 'duyet-thu');
  assert.deepEqual(posted.approval.adjustments, [
    { itemId: missing.id, fromWarehouseId: 'KHO-A', toWarehouseId: null },
    { itemId: extra.id, fromWarehouseId: null, toWarehouseId: 'KHO-A' },
    { itemId: misplaced.id, fromWarehouseId: 'KHO-B', toWarehouseId: 'KHO-A' },
  ]);
  assert.deepEqual(await replay(path + '/post', adjustment), posted);
  assert.equal((await replay(path + '/observations', { requestId: 'doc-muon', epcs: [extra.epc] }, 409)).code, 'INVALID_INVENTORY_COUNT_STATUS');
  const afterA = await replay(stockA);
  const afterB = await replay(stockB);
  assert.deepEqual(afterA.balances, [{ sku: 'SKU-U08', quantity: 3 }]);
  assert.deepEqual(afterB.balances, [{ sku: 'SKU-U08', quantity: 0 }]);
  assert.deepEqual(afterA.movements.slice(beforeA.movements.length).map(movement => movement.quantity), [-1, 1, 1]);
  assert.deepEqual(afterB.movements.slice(beforeB.movements.length), [
    { inventoryCountId: session.id, itemId: misplaced.id, sku: misplaced.sku, quantity: -1 },
  ]);
  assert.deepEqual(await replay(path + '/post', adjustment), posted);
  assert.deepEqual(await replay(stockA), afterA);
});

test('kiểm kê chặn ghi sổ nếu kho hoặc cá thể đã thay đổi sau lúc chụp tồn', async t => {
  const base = await langNghe(t, taoMayChuNhapKho({
    xacThucNguoiDung: authorization => actorsSuaPhieu[authorization],
  }));
  const api = clientJson(base, credentialDuyet);
  const [a, extra, c] = await danhMucThu(api, 3);
  const opening = await lapPhieuCaThe(api, 'DAU-A', [a]);
  await api(opening + '/post', { requestId: 'da' });
  const path = '/inventory-counts/KK-STALE';
  await api('/inventory-counts', { id: 'KK-STALE', warehouseId: 'KHO-A' }, 201);
  await api(path + '/observations', { requestId: 'scan', barcodes: [a.barcode, extra.barcode] });
  const moved = await lapPhieuCaThe(api, 'NHAP-B', [extra], { warehouseId: 'KHO-B' });
  await api(moved + '/post', { requestId: 'db' });
  const body = { requestId: 'chot-stale', reason: 'Chốt lại theo mẫu', adjustItemIds: [extra.id] };
  assert.equal((await api(path + '/post', body, 409)).code, 'INVENTORY_SNAPSHOT_STALE');
  const addA = await lapPhieuCaThe(api, 'NHAP-A', [c]);
  await api(addA + '/post', { requestId: 'da-2' });
  assert.equal((await api(path + '/post', { ...body, adjustItemIds: [] }, 409)).code, 'INVENTORY_SNAPSHOT_STALE');
  assert.equal((await api(path)).status, 'open');
  assert.deepEqual((await api('/warehouses/KHO-A/stock')).balances, [{ sku: 'SKU-U08', quantity: 2 }]);
  assert.deepEqual((await api('/warehouses/KHO-B/stock')).balances, [{ sku: 'SKU-U08', quantity: 1 }]);
});

test('phát lại gói kiểm kê U10 thật từ TC22R giữ một cá thể và một lần điều chỉnh', async t => {
  const proof = JSON.parse(readFileSync(new URL('./tc22r-kiem-ke-u10-20261127.json', import.meta.url), 'utf8'));
  const token = 'Bearer fixture-u10';
  const server = taoMayChuNhapKho({
    xacThucNguoiDung: auth => auth === token
      ? { id: proof.approved.approval.actorId, canAdjustInventory: true, warehouseIds: ['KHO-A', 'KHO-B'] }
      : undefined,
  });
  const base = await langNghe(t, server);
  const api = clientJson(base);
  const manager = clientJson(base, { Authorization: token });
  const path = '/inventory-counts/' + proof.bench.countId;
  assert.deepEqual(await moKiemKeThu(base, proof.bench.bench), proof.bench);
  assert.deepEqual(await api(path), proof.reportBefore);

  const [barcode, rfid, retry] = proof.observations;
  assert.deepEqual(rfid, retry);
  assert.deepEqual(await api(path + '/observations', barcode), proof.reportAfterBarcode);
  assert.deepEqual(await api(path + '/observations', rfid), proof.reportAfterRfid);
  assert.deepEqual(await api(path + '/observations', retry), proof.reportAfterRfid);
  const stocks = () => Promise.all(['A', 'B'].map(kho => api('/warehouses/KHO-' + kho + '/stock')));
  assert.deepEqual(await stocks(), proof.stocksBefore);
  assert.equal((await api(path + '/post', proof.adjustment, 401)).code, proof.unauthorized.code);

  const posted = await manager(path + '/post', proof.adjustment);
  assert.deepEqual(posted, { ...proof.approved, approval: { ...proof.approved.approval, at: posted.approval.at } });
  assert.deepEqual(await manager(path + '/post', proof.adjustment), posted);
  assert.deepEqual(await stocks(), proof.stocksAfter);
});

const csvHeader = 'type,sku,barcode,itemId,epc,quantity,name,unit,group';
const csvActors = {
  ...actorsSuaPhieu,
  'Bearer token-nhap-csv': { id: 'nhap-csv-thu', canImportCatalog: true, warehouseIds: ['KHO-A'] },
  'Bearer token-duyet-kho-b': { id: 'duyet-b', canApproveCatalogImport: true, warehouseIds: ['KHO-B'] },
};

test('U01 CSV giữ số 0 đầu, báo lỗi theo dòng và chỉ ghi những dòng được duyệt sau mất ACK', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-u01-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = join(dir, 'nhap-kho.sqlite');
  const original = await khoiDongBackend(t, journal, csvActors);
  const api = clientJson(original.base);
  const operatorHeaders = { Authorization: 'Bearer token-nhap-csv' };
  const operator = clientJson(original.base, operatorHeaders);
  const approver = clientJson(original.base, credentialDuyet);
  const csv = '\uFEFF' + [
    csvHeader,
    'sku,00042,000001,,,,"Bộ, quà ""A""",hộp,THU',
    'barcode,00042,000002,,,,,,',
    'item,00042,000101,00007,0000000000000000000000ab,,,,',
    'opening,00042,,00007,,1,,,',
    'item,00042,000102,00008,0000000000000000000000AB,,,,',
    'barcode,00042,000001,,,,,,',
    'opening,00042,,,,-1,,,',
    'item,99999,000103,00009,AA,,,,',
    'sku,00043,000003,,,,SKU phụ,cái,',
    'opening,00043,,,,3,,,',
    'sku,00044,000004,,,,Hàng đếm,cái,',
    'opening,00044,,,,2,,,',
    'sku,thiếu-cột',
  ].join('\r\n');
  const body = { id: 'u01-csv', warehouseId: 'KHO-A', csv };
  const path = '/catalog-imports/' + body.id;
  const stock = '/warehouses/KHO-A/stock';
  assert.equal((await api('/catalog-imports', body, 401)).code, 'AUTH_REQUIRED');
  const preview = await operator('/catalog-imports', body, 201);
  assert.equal(preview.status, 'preview');
  assert.deepEqual(preview.rows.filter(row => row.error).map(({ line, error }) => [line, error.code]), [
    [6, 'EPC_IN_USE'], [7, 'BARCODE_IN_USE'], [8, 'INVALID_OPENING_QUANTITY'], [9, 'UNKNOWN_SKU'], [14, 'CSV_COLUMN_COUNT'],
  ]);
  assert.equal(preview.rows[0].values.sku, '00042');
  assert.equal(preview.rows[0].values.barcode, '000001');
  assert.equal(preview.rows[0].values.name, 'Bộ, quà "A"');
  assert.equal(preview.rows.find(row => row.line === 6).error.details.firstLine, 4);
  assert.deepEqual(await operator('/catalog-imports', body, 201), preview);
  assert.deepEqual(await api(stock), { balances: [], movements: [] });
  assert.equal((await api('/items', { id: 'CHECK', sku: '00042', barcode: 'UNUSED', epc: 'FF' }, 422)).code, 'UNKNOWN_SKU');

  const choice = { requestId: 'u01-approve', lines: [2, 3, 4, 5, 12, 13] };
  assert.equal((await operator(path + '/approve', choice, 403)).code, 'FORBIDDEN_CATALOG_IMPORT');
  const outside = clientJson(original.base, { Authorization: 'Bearer token-duyet-kho-b' });
  assert.equal((await outside(path + '/approve', choice, 403)).code, 'FORBIDDEN_CATALOG_IMPORT');
  assert.equal((await approver(path + '/approve', { ...choice, lines: [6] }, 422)).code, 'INVALID_IMPORT_SELECTION');
  assert.equal((await approver(path + '/approve', { ...choice, lines: [2, 5] }, 409)).code, 'CATALOG_IMPORT_CONFLICT');
  assert.deepEqual(await api(stock), { balances: [], movements: [] });
  await assert.rejects(fetch(original.base + path + '/approve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...credentialDuyet, 'x-test-crash-before-ack': '1' },
    body: JSON.stringify({ ...choice, actorId: 'gia-mao' }),
  }), TypeError);
  assert.deepEqual(await original.exited, [null, 'SIGKILL']);

  const restored = await khoiDongBackend(t, journal, csvActors);
  const replay = clientJson(restored.base, credentialDuyet);
  const imported = await replay(path);
  assert.equal(imported.status, 'approved');
  assert.equal(imported.approval.actorId, 'duyet-thu');
  assert.deepEqual(imported.approval.lines, choice.lines);
  assert.deepEqual(await replay(path + '/approve', choice), imported);
  assert.equal((await replay(path + '/approve', { ...choice, lines: [2] }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  const stockResult = await replay(stock);
  assert.deepEqual(stockResult.balances, [{ sku: '00042', quantity: 1 }, { sku: '00044', quantity: 2 }]);
  assert.deepEqual(stockResult.movements.map(row => [row.catalogImportId, row.quantity]), [['u01-csv', 1], ['u01-csv', 2]]);
  const countOnly = '/receipts/nhap-ma-phu';
  await replay('/receipts', { id: 'nhap-ma-phu', warehouseId: 'KHO-A', lines: [{ sku: '00042', quantity: 1 }] }, 201);
  assert.equal((await replay(countOnly + '/scans', { requestId: 'ma-phu', barcode: '000002' })).scanned, 1);
  const receipt = '/receipts/xuat-u01';
  await replay('/receipts', { id: 'xuat-u01', warehouseId: 'KHO-A', type: 'outbound',
    lines: [{ sku: '00042', quantity: 1, itemIds: ['00007'] }],
  }, 201);
  await replay(receipt + '/scans', { requestId: 'scan-u01', barcode: '000101' });
  await replay(receipt + '/submit', {});
  await replay(receipt + '/post', { requestId: 'post-u01' });
  assert.equal((await replay(stock)).balances[0].quantity, 0);
  const exportResponse = await fetch(restored.base + path + '/export', { headers: operatorHeaders });
  assert.equal(exportResponse.status, 200);
  assert.match(exportResponse.headers.get('content-type'), /^text\/csv/);
  const exported = await exportResponse.text();
  const csvExport = exported.trimEnd().split('\r\n');
  const originalLines = csv.slice(1).split('\r\n');
  assert.deepEqual(csvExport, [csvHeader, ...choice.lines.map(line => originalLines[line - 1])]);
  const fresh = await khoiDongBackend(t, join(dir, 'export.sqlite'), csvActors);
  const importAgain = clientJson(fresh.base, operatorHeaders);
  const freshPreview = await importAgain('/catalog-imports', { ...body, csv: exported }, 201);
  assert.deepEqual(freshPreview.rows.map(row => row.values), preview.rows.filter(row => choice.lines.includes(row.line)).map(row => row.values));
  const freshManager = clientJson(fresh.base, credentialDuyet);
  await freshManager(path + '/approve', { requestId: 'duyet-file-xuat', lines: freshPreview.rows.map(row => row.line) });
  assert.deepEqual(await freshManager(stock), stockResult);
});

test('nhập danh mục từ chối tệp hỏng và kiểm lại xung đột phát sinh trước khi ghi cả lô', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-u01-conflict-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { base } = await khoiDongBackend(t, join(dir, 'nhap-kho.sqlite'), csvActors);
  const operator = clientJson(base, { Authorization: 'Bearer token-nhap-csv' });
  const approver = clientJson(base, credentialDuyet);
  const path = '/catalog-imports/u01-conflict';
  const csv = [csvHeader, 'sku,NEW,00022,,,,"Tên hàng",cái,', 'opening,NEW,,,,5,,,'].join('\n');
  const body = { id: 'u01-conflict', warehouseId: 'KHO-A', csv };
  assert.equal((await operator('/catalog-imports', { ...body, csv: csvHeader + '\n"sku' }, 400)).code, 'INVALID_CSV');
  const preview = await operator('/catalog-imports', body, 201);
  assert.equal(preview.rows.filter(row => row.error).length, 0);
  assert.equal((await operator(path + '/export', undefined, 409)).code, 'CATALOG_IMPORT_NOT_APPROVED');
  await approver('/skus', { sku: 'OTHER', barcodes: ['00022'] }, 201);
  assert.equal((await approver(path + '/approve', { requestId: 'stale', lines: [2, 3] }, 409)).code, 'CATALOG_IMPORT_CONFLICT');
  assert.deepEqual(await approver(path), preview);
  assert.deepEqual(await approver('/warehouses/KHO-A/stock'), { balances: [], movements: [] });
  assert.equal((await approver('/items', { id: 'CHECK', sku: 'NEW', barcode: 'UNUSED', epc: 'FF' }, 422)).code, 'UNKNOWN_SKU');
});

test('tồn cùng SKU theo số lượng và theo tem tách riêng qua xuất, chuyển, tranh tồn và đảo phiếu', () => {
  const so = taoSoNhapKho();
  const sku = 'MIX', at = '2026-12-03T00:00:00.000Z';
  so.taoSku({ sku, barcodes: ['BULK'] });
  so.taoItem({ sku, id: 'TAG', barcode: 'TAGCODE', epc: '000000000000000000000001' });
  so.ghiNhapDanhMuc('OPEN', 'A', [{ type: 'opening', sku, itemId: 'TAG', quantity: 1 },
    { type: 'opening', sku, quantity: 2 }], at);
  function draft(id, type, warehouseId, quantity, destinationWarehouseId) {
    so.taoPhieu({ id, type, warehouseId, destinationWarehouseId, lines: [{ sku, quantity }] });
    for (let i = 0; i < quantity; i++) so.quet(id, { requestId: 's' + i, barcode: 'BULK' });
    so.guiDuyet(id);
  }
  const post = id => so.chot(id, { requestId: 'post-' + id }, at);
  const reverse = id => so.suaPhieu(id, { requestId: 'rev-' + id, reason: 'Doi chieu', actorId: 'manager', at }, 'reversed');
  const balance = wh => so.baoCaoTonTheoCaThe(wh, sku).rows.map(r => [r.quantity, r.trackedQuantity, r.untrackedQuantity]);
  draft('T', 'transfer', 'A', 2, 'B');
  draft('OUT-A', 'outbound', 'A', 1);
  post('T'); post('T');
  assert.throws(() => post('OUT-A'), /INSUFFICIENT_UNTRACKED_STOCK/);
  assert.deepEqual(balance('A'), [[1, 1, 0]]);
  assert.deepEqual(balance('B'), [[2, 0, 2]]);
  draft('OUT-B', 'outbound', 'B', 1);
  post('OUT-B');
  so.taoItem({ sku, id: 'TAG-B', barcode: 'TAGCODEB', epc: '000000000000000000000002' });
  so.taoPhieu({ id: 'IN-B', warehouseId: 'B', lines: [{ sku, quantity: 1, itemIds: ['TAG-B'] }] });
  so.quet('IN-B', { requestId: 's', barcode: 'TAGCODEB' });
  so.guiDuyet('IN-B'); post('IN-B');
  assert.deepEqual(balance('B'), [[2, 1, 1]]);
  assert.throws(() => reverse('T'), /INSUFFICIENT_UNTRACKED_STOCK/);
  assert.deepEqual(balance('A'), [[1, 1, 0]]);
  reverse('OUT-B'); reverse('T'); reverse('T');
  assert.deepEqual(balance('A'), [[3, 1, 2]]);
  assert.deepEqual(balance('B'), [[1, 1, 0]]);
  assert.equal(so.khoCuaItem('TAG-B'), 'B');
  assert.equal(so.khoCuaItem('TAG'), 'A');
  assert.throws(() => draft('TOO-MANY', 'outbound', 'A', 3), /INSUFFICIENT_UNTRACKED_STOCK/);
});

test('trang tồn cộng số lượng chính xác khi tổng nhiều SKU vượt số nguyên an toàn', () => {
  const so = taoSoNhapKho();
  for (const sku of ['A', 'B', 'C']) so.taoSku({ sku, barcodes: [sku] });
  so.ghiNhapDanhMuc('OPEN', 'K', ['A', 'B', 'C'].map(sku => ({ type: 'opening', sku, quantity: Number.MAX_SAFE_INTEGER })));
  const view = so.trangTon('K', { limit: 1, balancePage: 2, movementPage: 3, sku: '', ref: '' });
  assert.equal(view.balances[0].sku, 'B');
  assert.equal(view.movements[0].entryNo, 3);
  assert.equal(view.totals.units, (3n * BigInt(Number.MAX_SAFE_INTEGER)).toString());
});
