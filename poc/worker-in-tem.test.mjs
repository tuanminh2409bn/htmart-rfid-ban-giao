import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { mayInMoPhong } from './worker-in-tem.mjs';
import { inMotTem } from './zt411-usb.mjs';

const sample = JSON.parse(readFileSync(new URL('./zt411-test3-20261127.json', import.meta.url)));
const job = {
  id: 'job-t3', itemId: 'item-t3', sku: 'ZT411R-POC', barcode: sample.barcode, expectedEpc: sample.expectedEpc,
  printerId: 'ZT411R-SIM', templateId: 'ZT411R-203-B12-v1',
};
const path = '/print-jobs/' + job.id;
const readback = {
  requestId: 'scan-don', deviceId: 'TC22R', decoder: sample.barcodeRead.decoder,
  barcode: sample.barcodeRead.value, epcs: [sample.independentRead.epc],
};
const receipt = { id: 'pn-01', warehouseId: 'KHO-A', lines: [{ sku: job.sku, quantity: 1, itemIds: [job.itemId] }] };

function thuMuc(t) {
  const dir = mkdtempSync(join(tmpdir(), 'htmart-worker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function client(base) {
  return async (path, body, status = 200) => {
    const response = await fetch(base + path, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
}

async function mo(t, tepNhatKy, mayIn) {
  const server = taoMayChuNhapKho({ tepNhatKy, mayIn });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let closing;
  const close = () => closing ??= server[Symbol.asyncDispose]();
  t.after(close);
  return { api: client('http://127.0.0.1:' + server.address().port), close };
}

async function choTrangThai(api, url, status) {
  for (let i = 0; i < 100; i++) {
    const current = await api(url);
    if (current.status === status) return current;
    await wait(10);
  }
  assert.fail('Chờ quá hạn: ' + status);
}

async function taoSku(api) {
  return api('/skus', { sku: job.sku, barcodes: ['0000123'] }, 201);
}

test('in mô phỏng đúng ZPL đã thử, khóa dữ liệu trùng và chỉ kích hoạt cá thể sau lượt TC22R khớp cả hai mã', async t => {
  const db = join(thuMuc(t), 'poc.sqlite');
  const sim = mayInMoPhong();
  let sends = 0;
  const { api, close } = await mo(t, db, { id: sim.id, inTem(...args) { sends++; return sim.inTem(...args); } });
  await taoSku(api);
  await Promise.all([api('/print-jobs', job), api('/print-jobs', job)]);
  const printed = await choTrangThai(api, path, 'awaiting_readback');
  assert.equal(printed.intent.zpl, sample.zpl);
  assert.equal(printed.intent.before.valid, 12);
  assert.equal(printed.confirmation.after.valid, 13);
  assert.equal(printed.confirmation.after.void, 0);
  assert.equal(printed.confirmation.relativeDarknessRestored, '0');
  for (const field of ['itemId', 'sku', 'printerId', 'templateId', 'barcode', 'expectedEpc']) {
    const different = field === 'expectedEpc' ? '1234' : 'DIFFERENT';
    assert.equal((await api('/print-jobs', { ...job, [field]: different }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  }
  assert.equal((await api('/receipts', receipt, 422)).code, 'UNKNOWN_ITEM');
  const legacy = { id: job.itemId, sku: job.sku, barcode: job.barcode, epc: job.expectedEpc };
  assert.equal((await api('/items', legacy, 409)).code, 'ITEM_IN_USE');
  assert.equal((await api('/items', { ...legacy, id: 'other' }, 409)).code, 'BARCODE_IN_USE');
  assert.equal((await api('/items', { ...legacy, id: 'other', barcode: 'other' }, 409)).code, 'EPC_IN_USE');
  assert.equal((await api('/print-jobs', { ...job, id: 'new' }, 409)).code, 'ITEM_IN_USE');
  assert.equal((await api('/print-jobs', { ...job, id: 'new', printerId: 'WRONG' }, 422)).code, 'PRINTER_MISMATCH');
  assert.equal((await api('/print-jobs', { ...job, id: 'new', templateId: 'WRONG' }, 422)).code, 'UNKNOWN_LABEL_TEMPLATE');
  await api('/receipts', { ...receipt, id: 'pn-sku', lines: [{ sku: job.sku, quantity: 1 }] }, 201);
  assert.equal((await api('/receipts/pn-sku/scans', { requestId: 'scan', barcode: job.barcode }, 422)).code, 'TAG_NOT_VERIFIED');
  await api(path + '/verify', { ...readback, deviceId: 'FX9600' }, 422);
  await api(path + '/verify', { ...readback, decoder: 'QR' }, 422);
  const noisy = sample.journalEvents[0].body.observations.map(row => row.epc);
  for (const [requestId, barcode, epcs] of [
    ['barcode-sai', 'OTHER', readback.epcs], ['epc-sai', job.barcode, [noisy[1]]],
    ['tem-ben-canh', job.barcode, noisy], ['trong', job.barcode, []],
  ]) {
    const result = await api(path + '/verify', { ...readback, requestId, barcode, epcs });
    assert.equal(result.status, 'needs_check');
    await api('/receipts', receipt, 422);
  }
  const assigned = await api(path + '/verify', readback);
  assert.equal(assigned.status, 'assigned');
  await api('/receipts', receipt, 201);
  assert.deepEqual(await api('/warehouses/KHO-A/stock'), { balances: [], movements: [] });
  await close();
  const restored = await mo(t, db);
  assert.deepEqual(await restored.api('/print-jobs', job), assigned);
  assert.deepEqual(await restored.api(path + '/verify', readback), assigned);
  assert.equal((await restored.api(path + '/verify', { ...readback, barcode: 'OTHER' }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await restored.api('/receipts/pn-01/scans', { requestId: 's', barcode: job.barcode })).scanned, 1);
  assert.equal(sends, 1);
});

test('cả hai yêu cầu cùng tới lúc máy đang in và mất ACK sau encode vẫn chỉ phát một ZPL', async t => {
  const db = join(thuMuc(t), 'poc.sqlite');
  const sending = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.after(() => finish.resolve());
  let writes = 0;
  const mayIn = {
    id: job.printerId,
    inTem(payload, truocKhiGui) {
      return inMotTem({
        trangThai: () => ({ ...sample.printerBefore, bufferFull: false, partialFormat: false }),
        async gui() {
          writes++;
          sending.resolve();
          await finish.promise;
          throw new Error('Mất phản hồi USB sau encode');
        },
      }, payload, truocKhiGui);
    },
  };
  const { api, close } = await mo(t, db, mayIn);
  await taoSku(api);
  await api('/print-jobs', job);
  await sending.promise;
  const duplicates = await Promise.all([api('/print-jobs', job), api('/print-jobs', job)]);
  assert.deepEqual(duplicates.map(j => j.status), ['sending', 'sending']);
  await api(path + '/verify', readback, 409);
  finish.resolve();
  const uncertain = await choTrangThai(api, path, 'needs_check');
  assert.match(uncertain.printError, /Mất phản hồi USB/);
  await close();
  const restarted = await mo(t, db, mayIn);
  assert.deepEqual(await restarted.api('/print-jobs', job), uncertain);
  assert.equal((await restarted.api(path + '/verify', readback)).status, 'assigned');
  assert.equal(writes, 1);
});

test('SIGKILL sau khi gửi ZPL giữ cả tác vụ lẫn ý định in, khởi động lại không gửi lần hai', async t => {
  const dir = thuMuc(t);
  const db = join(dir, 'poc.sqlite');
  const output = join(dir, 'may-in.zpl');
  const http = new URL('./nhap-kho-http.mjs', import.meta.url).href;
  const usb = new URL('./zt411-usb.mjs', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { appendFileSync } from 'node:fs';
    import { taoMayChuNhapKho } from ${JSON.stringify(http)};
    import { inMotTem } from ${JSON.stringify(usb)};
    const mayIn = {
      id: 'ZT411R-SIM', inTem(job, before) {
        return inMotTem({
          trangThai: () => (${JSON.stringify({ ...sample.printerBefore, bufferFull: false, partialFormat: false })}),
          gui(zpl) {
            appendFileSync(process.argv[2], zpl, { flush: true });
            process.kill(process.pid, 'SIGKILL');
          }
        }, job, before);
      },
    };
    const server = taoMayChuNhapKho({ tepNhatKy: process.argv[1], mayIn });
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));
  `, db, output], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  t.after(() => child.kill());
  const [port] = await once(child.stdout, 'data');
  const api = client('http://127.0.0.1:' + port.toString().trim());
  await taoSku(api);
  // The HTTP response can also be lost when the process is killed.
  try { await api('/print-jobs', job); } catch (error) { assert.equal(error.cause?.code, 'UND_ERR_SOCKET'); }
  assert.deepEqual(await exited, [null, 'SIGKILL']);
  assert.equal(readFileSync(output, 'utf8'), sample.zpl);
  const disk = new DatabaseSync(db, { readOnly: true });
  try {
    const rows = disk.prepare('SELECT path, body FROM nhat_ky_nhap_kho ORDER BY seq').all();
    assert.deepEqual(rows.map(r => r.path), ['/skus', '/print-jobs', '@print-worker']);
    assert.deepEqual(JSON.parse(rows[1].body), job);
    assert.equal(JSON.parse(rows[2].body).intent.zpl, sample.zpl);
  } finally { disk.close(); }
  let writes = 0;
  const restored = await mo(t, db, { id: job.printerId, inTem() { writes++; throw new Error('Unexpected send'); } });
  assert.equal((await restored.api('/print-jobs', job)).status, 'needs_check');
  await restored.api('/receipts', receipt, 422);
  assert.equal((await restored.api(path + '/verify', readback)).status, 'assigned');
  assert.equal(writes, 0);
});

test('worker yêu cầu SQLite, từ chối tem sai và giữ lỗi trước khi gửi riêng với mất phản hồi', async t => {
  const ram = await mo(t);
  assert.equal((await ram.api('/print-jobs', job, 503)).code, 'PRINT_STORAGE_REQUIRED');
  const { api } = await mo(t, join(thuMuc(t), 'poc.sqlite'), {
    id: job.printerId, inTem() { throw new Error('Chưa thấy máy in'); },
  });
  await taoSku(api);
  for (const invalid of [{ barcode: '^XA' }, { expectedEpc: '1234' }, { expectedEpc: null }]) {
    const status = invalid.expectedEpc === null ? 400 : 422;
    await api('/print-jobs', { ...job, ...invalid }, status);
  }
  await api('/print-jobs', job);
  assert.equal((await choTrangThai(api, path, 'not_sent')).printError, 'Chưa thấy máy in');
  await api(path + '/verify', readback, 409);
});

test('ZT411R báo VOID thì giữ kết quả và chặn gán dù gói đọc trùng mã dự kiến', async t => {
  const db = join(thuMuc(t), 'poc.sqlite');
  const printerStatus = { ...sample.printerBefore, bufferFull: false, partialFormat: false };
  let sends = 0;
  const mayIn = {
    id: job.printerId,
    inTem(payload, truocKhiGui) {
      return inMotTem({
        trangThai: () => ({ ...printerStatus }),
        gui() { sends++; printerStatus.void++; },
      }, payload, truocKhiGui);
    },
  };
  const { api, close } = await mo(t, db, mayIn);
  await taoSku(api);
  await api('/print-jobs', job);
  const voided = await choTrangThai(api, path, 'voided');
  assert.equal(voided.printerAfter.void, 1);
  assert.equal(voided.printerAfter.valid, voided.intent.before.valid);
  await close();
  const restored = await mo(t, db, mayIn);
  assert.deepEqual(await restored.api('/print-jobs', job), voided);
  await restored.api(path + '/verify', readback, 409);
  await restored.api('/receipts', receipt, 422);
  assert.equal(sends, 1);
});

function temThu(barcode, itemId = barcode) {
  return { ...job, id: 'job-' + barcode, itemId, barcode, expectedEpc: Buffer.from(barcode).toString('hex').toUpperCase() };
}

function temThay(theCu, barcode, oldLabelDisposition = 'quarantined') {
  return {
    ...temThu(barcode, theCu.itemId), replacesJobId: theCu.id,
    reason: 'Đã kiểm tra đầu ra trên bàn', oldLabelDisposition,
  };
}

function duongDan(tem) {
  return '/print-jobs/' + tem.id;
}

function lanDoc(tem, requestId = 'read-' + tem.id) {
  return { ...readback, requestId, barcode: tem.barcode, epcs: [tem.expectedEpc] };
}

test('lô tiếp tục qua VOID và mất ACK, rồi chỉ in một tem thay thế cho mỗi tác vụ đã cách ly', async t => {
  const db = join(thuMuc(t), 'poc.sqlite');
  const evidence = JSON.parse(readFileSync(new URL('./zt411-worker-20261127.json', import.meta.url)));
  const failed = evidence.attempts[0];
  const first = temThu(failed.barcode);
  const second = temThu('DEVONE-B1-02');
  const third = temThu('DEVONE-B1-03');
  const replacement = temThay(first, 'DEVONE-B1-04');
  const recovery = temThay(second, 'DEVONE-B1-05');
  let printerStatus = { ...failed.printerBefore };
  const writes = [];
  const mayIn = {
    id: job.printerId,
    inTem(payload, truocKhiGui) {
      return inMotTem({
        trangThai: () => ({ ...printerStatus }),
        gui() {
          writes.push(payload.id);
          if (payload.id === first.id) {
            printerStatus = { ...failed.printerAfter };
          } else {
            printerStatus.valid++;
            if (payload.id === second.id) throw new Error('Mất phản hồi sau encode');
          }
        },
        khoiPhucDoDam(value) { printerStatus.relativeDarkness = value; },
      }, payload, truocKhiGui);
    },
  };
  const { api, close } = await mo(t, db, mayIn);
  await taoSku(api);
  for (const label of [first, second, third]) await api('/print-jobs', label);
  assert.deepEqual((await choTrangThai(api, duongDan(first), 'voided')).printerAfter, failed.printerAfter);
  await choTrangThai(api, duongDan(second), 'needs_check');
  await choTrangThai(api, duongDan(third), 'awaiting_readback');
  assert.deepEqual(writes, [first.id, second.id, third.id]);
  await api(duongDan(third) + '/verify', lanDoc(third));
  await close();

  const restored = await mo(t, db, mayIn);
  const retry = restored.api;
  assert.equal((await retry('/print-jobs', second)).status, 'needs_check');
  assert.equal((await retry('/print-jobs', { ...recovery, oldLabelDisposition: 'not_printed' }, 409)).code, 'OLD_LABEL_NOT_QUARANTINED');
  assert.equal((await retry('/print-jobs', { ...recovery, reason: '' }, 400)).code, 'INVALID_REPRINT_REASON');
  assert.equal((await retry('/print-jobs', { ...recovery, itemId: third.itemId }, 409)).code, 'REPRINT_ITEM_MISMATCH');
  const copies = await Promise.all([retry('/print-jobs', replacement), retry('/print-jobs', replacement)]);
  assert(copies.every(copy => copy.id === replacement.id));
  const saved = await choTrangThai(retry, duongDan(replacement), 'awaiting_readback');
  assert.equal(saved.replacesJobId, first.id);
  assert.equal((await retry(duongDan(first))).replacedByJobId, replacement.id);
  assert.equal((await retry('/print-jobs', { ...replacement, reason: 'Lý do khác' }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await retry('/print-jobs', temThay(first, 'DEVONE-B1-06'), 409)).code, 'PRINT_JOB_ALREADY_REPLACED');
  await retry('/print-jobs', recovery);
  await choTrangThai(retry, duongDan(recovery), 'awaiting_readback');
  assert.equal((await retry(duongDan(second) + '/verify', lanDoc(second), 409)).code, 'INVALID_PRINT_JOB_STATUS');
  assert.equal((await retry(duongDan(recovery) + '/verify', lanDoc(second))).status, 'needs_check');
  await retry(duongDan(recovery) + '/verify', lanDoc(recovery));
  await retry(duongDan(replacement) + '/verify', lanDoc(replacement));
  await retry('/receipts', {
    ...receipt, lines: [{ sku: job.sku, quantity: 3, itemIds: [first.itemId, second.itemId, third.itemId] }],
  }, 201);
  for (const label of [replacement, recovery, third]) {
    await retry('/receipts/pn-01/scans', { requestId: label.id, barcode: label.barcode });
  }
  assert.deepEqual(writes, [first.id, second.id, third.id, replacement.id, recovery.id]);
  assert.equal((await retry('/receipts/pn-01')).lines[0].scanned, 3);
  assert.deepEqual(await retry('/warehouses/KHO-A/stock'), { balances: [], movements: [] });
  await restored.close();

  const restarted = await mo(t, db, mayIn);
  assert.equal((await restarted.api('/print-jobs', recovery)).status, 'assigned');
  assert.equal((await restarted.api(duongDan(second))).replacedByJobId, recovery.id);
  assert.equal((await restarted.api('/receipts/pn-01')).lines[0].scanned, 3);
  assert.equal(writes.length, 5);
});

test('đổi tem đã gán loại cả barcode và EPC cũ trên phiếu đang mở, giữ nguyên cá thể và sổ kho', async t => {
  const { api } = await mo(t, join(thuMuc(t), 'poc.sqlite'));
  const newLabel = temThay(job, 'DEVONE-B2-01');
  const observed = (label, runId) => ({
    deviceId: 'TC22R', runId, requestId: label.id,
    observations: [{ runId, epc: label.expectedEpc }],
  });
  const taoPhien = (id, epc) => api('/scan-sessions', {
    id, deviceId: 'TC22R', runIds: [id], expectedEpcs: [epc],
  }, 201);
  const receiptPath = '/receipts/pn-01';
  await taoSku(api);
  await api('/print-jobs', job);
  await choTrangThai(api, path, 'awaiting_readback');
  await api(path + '/verify', readback);
  await api('/receipts', receipt, 201);
  await taoPhien('old', job.expectedEpc);
  await api(receiptPath + '/scan-sessions', { sessionId: 'old' });
  assert.equal((await api('/print-jobs', { ...newLabel, barcode: job.barcode }, 409)).code, 'BARCODE_IN_USE');
  assert.equal((await api('/print-jobs', { ...newLabel, expectedEpc: job.expectedEpc }, 409)).code, 'EPC_IN_USE');
  await api('/print-jobs', newLabel);
  assert.equal((await api(receiptPath + '/submit', {}, 422)).code, 'UNVERIFIED_RECEIPT_ITEMS');
  await choTrangThai(api, duongDan(newLabel), 'awaiting_readback');
  await api(duongDan(newLabel) + '/verify', lanDoc(newLabel));
  assert.equal((await api(receiptPath + '/scans', { requestId: 'old-barcode', barcode: job.barcode }, 422)).code, 'TAG_RETIRED');
  await api('/scan-sessions/old/observations', observed(job, 'old'));
  assert.equal((await api(receiptPath)).lines[0].scanned, 0);
  await taoPhien('new', newLabel.expectedEpc);
  await api(receiptPath + '/scan-sessions', { sessionId: 'new' });
  await api('/scan-sessions/new/observations', observed(newLabel, 'new'));
  const scan = await api(receiptPath + '/scans', { requestId: 'new-barcode', barcode: newLabel.barcode });
  assert.equal(scan.scanned, 1);
  await api(receiptPath + '/submit', {});
  const post = { requestId: 'post-01' };
  const latestLabel = temThay(newLabel, 'DEVONE-B2-02');
  await api('/print-jobs', latestLabel);
  assert.equal((await api(receiptPath + '/post', post, 422)).code, 'UNVERIFIED_RECEIPT_ITEMS');
  await choTrangThai(api, duongDan(latestLabel), 'awaiting_readback');
  await api(duongDan(latestLabel) + '/verify', lanDoc(latestLabel));
  await api(receiptPath + '/post', post);
  await api(receiptPath + '/post', post);
  const stock = await api('/warehouses/KHO-A/stock');
  assert.deepEqual(stock.movements, [{ receiptId: receipt.id, sku: job.sku, quantity: 1 }]);
});

test('tái in lỗi trước khi gửi yêu cầu xác nhận chưa in', async t => {
  const sim = mayInMoPhong();
  let calls = 0;
  const { api } = await mo(t, join(thuMuc(t), 'poc.sqlite'), {
    id: sim.id, inTem(...args) {
      if (calls++ === 0) throw new Error('USB chưa kết nối');
      return sim.inTem(...args);
    },
  });
  await taoSku(api);
  await api('/print-jobs', job);
  await choTrangThai(api, path, 'not_sent');
  const replacement = temThay(job, 'DEVONE-B3-01', 'not_printed');
  await api('/print-jobs', replacement);
  await choTrangThai(api, duongDan(replacement), 'awaiting_readback');
  assert.equal((await api(duongDan(replacement) + '/verify', lanDoc(replacement))).status, 'assigned');
  assert.equal(calls, 2);
});

test('cá thể đã xác minh đi qua nhập, xuất và điều chuyển trong PoC, tồn A=55/B=30 qua khởi động lại', async t => {
  const db = join(thuMuc(t), 'poc.sqlite');
  const { api, close } = await mo(t, db);
  await taoSku(api);
  await api('/print-jobs', job);
  await choTrangThai(api, path, 'awaiting_readback');
  await api(path + '/verify', readback);
  const items = [{ id: job.itemId, barcode: job.barcode, epc: job.expectedEpc }];
  for (let n = 1; n < 100; n++) {
    const fake = { id: 'u08-' + n, barcode: 'U08-SERIAL-' + n, epc: n.toString(16).padStart(24, '0') };
    await api('/items', { ...fake, sku: job.sku }, 201);
    items.push(fake);
  }

  async function duyet(id, items, fields = {}) {
    await api('/receipts', {
      id, warehouseId: 'KHO-A', ...fields,
      lines: [{ sku: job.sku, quantity: items.length, itemIds: items.map(item => item.id) }],
    }, 201);
    for (const item of items) {
      await api('/receipts/' + id + '/scans', { requestId: item.id, barcode: item.barcode });
    }
    await api('/receipts/' + id + '/submit', {});
  }

  const post = (id, requestId, status = 200) => api('/receipts/' + id + '/post', { requestId }, status);
  await duyet('U08-NHAP', items);
  await post('U08-NHAP', 'g-nhap');
  await duyet('U08-XUAT', items.slice(85), { type: 'outbound' });
  await post('U08-XUAT', 'g-xuat');
  await duyet('U08-CHUYEN', items.slice(0, 30), { type: 'transfer', destinationWarehouseId: 'KHO-B' });
  await duyet('U08-XUAT-TRUNG', items.slice(0, 1), { type: 'outbound' });
  const [first, retry] = await Promise.all([post('U08-CHUYEN', 'g-chuyen'), post('U08-CHUYEN', 'g-chuyen')]);
  assert.deepEqual(first, retry);
  assert.equal(first.destinationWarehouseId, 'KHO-B');
  assert.equal((await post('U08-XUAT-TRUNG', 'g-xuat-trung', 409)).code, 'ITEM_NOT_AT_WAREHOUSE');

  const stockA = { balances: [{ sku: job.sku, quantity: 55 }], movements: [
    { receiptId: 'U08-NHAP', sku: job.sku, quantity: 100 },
    { receiptId: 'U08-XUAT', sku: job.sku, quantity: -15 },
    { receiptId: 'U08-CHUYEN', sku: job.sku, quantity: -30 },
  ] };
  const stockB = { balances: [{ sku: job.sku, quantity: 30 }], movements: [
    { receiptId: 'U08-CHUYEN', sku: job.sku, quantity: 30 },
  ] };
  assert.deepEqual(await api('/warehouses/KHO-A/stock'), stockA);
  assert.deepEqual(await api('/warehouses/KHO-B/stock'), stockB);
  await close();

  const restarted = await mo(t, db);
  assert.deepEqual(await restarted.api('/receipts/U08-CHUYEN/post', { requestId: 'g-chuyen' }), first);
  assert.deepEqual(await restarted.api('/warehouses/KHO-A/stock'), stockA);
  assert.deepEqual(await restarted.api('/warehouses/KHO-B/stock'), stockB);
});

test('máy báo tem hợp lệ nhưng người vận hành báo hỏng, lưu lý do và chỉ cho thay khi đã cách ly', async t => {
  const db = join(thuMuc(t), 'poc.sqlite');
  const { api, close } = await mo(t, db);
  await taoSku(api);
  await api('/print-jobs', job);
  await choTrangThai(api, path, 'awaiting_readback');
  const replacement = temThay(job, 'DEVONE-B5-01');
  assert.equal((await api('/print-jobs', replacement, 409)).code, 'INVALID_PRINT_JOB_STATUS');
  const reason = { requestId: 'bao-tem-hong', reason: 'Mặt tem hỏng, trước khi đọc lại' };
  const rejected = await api(path + '/reject', reason);
  assert.equal(rejected.status, 'rejected');
  assert.deepEqual(rejected.rejection, reason);
  assert.deepEqual(await api(path + '/reject', reason), rejected);
  assert.equal((await api(path + '/reject', { ...reason, reason: 'khác' }, 409)).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await api(path + '/verify', readback, 409)).code, 'INVALID_PRINT_JOB_STATUS');
  await close();

  const { api: restored } = await mo(t, db);
  assert.deepEqual(await restored(path), rejected);
  assert.equal((await restored('/print-jobs', { ...replacement, oldLabelDisposition: 'not_printed' }, 409)).code, 'OLD_LABEL_NOT_QUARANTINED');
  await restored('/print-jobs', replacement);
  await choTrangThai(restored, duongDan(replacement), 'awaiting_readback');
  assert.equal((await restored(duongDan(replacement) + '/verify', lanDoc(replacement))).status, 'assigned');
});

test('mẫu 12 chữ số phát lại bộ đếm VOID thật của U7-05, chặn gán và chặn dùng cá thể sau restart', async t => {
  const evidence = JSON.parse(readFileSync(new URL('./zt411-u7-sample-20261130.json', import.meta.url)));
  const source = evidence.labels.find(label => label.job.id === 'job-u7-05').job;
  const templateId = 'ZT411R-203-B12-N12-v1';
  const numeric = { ...job, barcode: '000026120302', expectedEpc: 'D32612030000000000000002', templateId };
  const db = join(thuMuc(t), 'numeric.sqlite');
  let sends = 0;
  const printer = {
    id: job.printerId, templateId,
    inTem(payload, beforeSend) {
      return inMotTem({
        trangThai: () => sends ? source.printerAfter : source.intent.before,
        gui() { sends++; },
        khoiPhucDoDam(value) { assert.equal(value, source.intent.before.relativeDarkness); },
      }, payload, beforeSend);
    },
  };
  const server = await mo(t, db, printer);
  await taoSku(server.api);
  await server.api('/print-jobs', numeric);
  const failed = await choTrangThai(server.api, path, 'voided');
  assert.equal(failed.intent.before.valid, failed.printerAfter.valid);
  assert.equal(failed.printerAfter.void, failed.intent.before.void + 1);
  await server.close();
  const restored = await mo(t, db, printer);
  assert.deepEqual(await restored.api('/print-jobs', numeric), failed);
  assert.equal((await restored.api(path + '/verify', {
    ...readback, barcode: numeric.barcode, epcs: [numeric.expectedEpc],
  }, 409)).code, 'INVALID_PRINT_JOB_STATUS');
  assert.equal((await restored.api('/receipts', receipt, 422)).code, 'UNKNOWN_ITEM');
  assert.equal((await restored.api('/warehouses/KHO-A/stock')).movements.length, 0);
  assert.equal(sends, 1);
});
