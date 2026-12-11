import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { printConnectors } from '../cloud/print-connector.mjs';
import { chayKetNoiIn, moKetNoiIn } from './ket-noi-in-kho.mjs';
import { taoDichVuNhapKho } from './nhap-kho-http.mjs';
import { mauSo12, taoTem } from './zt411-usb.mjs';

const target = { warehouseId: 'KHO-A', printerId: 'ZT411RA', templateId: mauSo12 };
const connectorA = { id: 'depot-a', ...target };
const template = { id: 'JOB1', sku: 'DEMO', itemId: 'ITEM1', barcode: '000026120302',
  expectedEpc: '0123456789ABCDEF12345678', ...target };
const clear = '0 00000000 00000000';
const before = { valid: 23, void: 5, errors: clear, warnings: clear, queued: 0, bufferFull: false,
  partialFormat: false, rfidStatus: '', darkness: 20 };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ket-noi-in-kho-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const actor = { id: 'admin', isAdmin: true, canOperate: true, warehouseIds: ['KHO-A'] };
  const actors = {
    admin: actor,
    a: { id: 'a', canOperate: true, warehouseIds: ['KHO-A'] },
    b: { id: 'b', canOperate: true, warehouseIds: ['KHO-B'] },
    view: { id: 'v', canOperate: false, warehouseIds: ['KHO-A'] },
  };
  const options = { tepNhatKy: join(dir, 'cloud.sqlite'), printTargets: [target],
    taiKhoan: { xacThuc: auth => actors[auth], danhSachKho: () => ['KHO-A', 'KHO-B'] } };
  let service = taoDichVuNhapKho(options);
  t.after(() => service.dong());
  return {
    journal: join(dir, 'local.sqlite'),
    async web(url, body, who = 'admin', expected = 200) {
      const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
      Object.assign(req, { headers: { authorization: who, 'content-type': 'application/json' },
        url, method: body === undefined ? 'GET' : 'POST' });
      let data;
      await service.phucVu(req, { setHeader() {}, writeHead(status) { this.status = status; return this; },
        end(raw) { data = JSON.parse(raw); assert.equal(this.status, expected, `${url}: ${raw}`); } });
      return data;
    },
    call: (operation, body, grant = connectorA) => service.printConnector(operation, grant, body),
    async restart() { await service.dong(); service = taoDichVuNhapKho(options); },
  };
}

const createSku = f => f.web('/skus', { sku: template.sku, barcodes: ['DEMO'] }, 'admin', 201);

test('connector giảm nhịp khi xác nhận hàng đợi rỗng, lấy lại nhịp nhanh khi có việc hoặc mất ACK', async () => {
  const completed = { jobId: 'JOB1', outcome: 'printed' };
  const missedAck = new Error('Mất ACK sau in');
  const replies = [null, null, null, null, completed, null, null, null, missedAck, completed];
  const waits = [];
  const results = [];
  const errors = [];
  await chayKetNoiIn({
    async xuLy() {
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    daDung: () => replies.length === 0,
    baoKetQua: result => results.push(result),
    baoLoi: error => errors.push(error),
    doi: async ms => waits.push(ms),
  });
  assert.deepEqual(waits, [2000, 2000, 5000, 5000, 2000, 2000, 2000, 5000, 2000]);
  assert.deepEqual(results, [completed, completed]);
  assert.deepEqual(errors, [missedAck]);
});

test('connector --once xử lý ngay một lần và truyền lỗi cho người vận hành', async () => {
  let calls = 0;
  let waits = 0;
  const options = { motLan: true, doi: async () => { waits++; } };
  await chayKetNoiIn({ ...options, async xuLy() { calls++; return null; } });
  await assert.rejects(chayKetNoiIn({ ...options, async xuLy() {
    calls++;
    throw new Error('Lỗi vận hành');
  } }), /Lỗi vận hành/);
  assert.equal(calls, 2);
  assert.equal(waits, 0);
});

test('quyền tài khoản và connector tách kho, khách và serial', async t => {
  const f = fixture(t);
  const secret = randomBytes(32).toString('base64url');
  const registry = printConnectors([{ ...connectorA, tenantId: 'test-a', tokenHash: createHash('sha256').update(secret).digest('hex') }],
    new Set(['test-a', 'test-b']));
  assert.deepEqual(registry.targets('test-a'), [target]);
  assert.deepEqual(registry.targets('test-b'), []);
  assert.equal(registry.authorize('Bearer print.depot-a.' + secret).tenantId, 'test-a');
  assert.throws(() => registry.authorize('Bearer print.depot-b.' + secret), /PRINT_CONNECTOR_AUTH_REQUIRED/);
  await createSku(f);
  await f.web('/warehouses/KHO-A/print-targets', undefined, 'b', 403);
  await f.web('/print-jobs', template, 'b', 403);
  await f.web('/print-jobs', template, 'view', 403);
  await f.web('/print-jobs', { ...template, printerId: 'WRONG' }, 'a', 422);
  assert.equal((await f.web('/print-jobs', template, 'a')).status, 'queued');
  await f.web('/print-jobs/JOB1', undefined, 'b', 403);
  await f.web('/print-jobs/JOB1/verify', {}, 'b', 403);
  assert.deepEqual(f.call('claim', { dispatchId: 'wrong-a' }, { ...connectorA, warehouseId: 'KHO-B' }), { job: null, send: false });
  assert.deepEqual(f.call('claim', { dispatchId: 'wrong-b' }, { ...connectorA, printerId: 'OTHER' }), { job: null, send: false });
  assert.equal(f.call('claim', { dispatchId: 'd1' }).send, true);
  await f.restart();
  assert.equal(f.call('claim', { dispatchId: 'd1' }).send, false);
  assert.deepEqual(f.call('claim', { dispatchId: 'd2' }), { job: null, send: false });
  assert.throws(() => f.call('result', { jobId: template.id, dispatchId: 'd1', outcome: 'not_sent' },
    { ...connectorA, warehouseId: 'KHO-B' }), /FORBIDDEN_PRINT_CONNECTOR_SCOPE/);
  await f.web('/print-jobs/JOB1/verify', { requestId: 'scan', deviceId: 'TC22R', decoder: 'CODE128',
    barcode: template.barcode, epcs: [template.expectedEpc] }, 'a', 409);
});

test('in một lần, mất phản hồi USB và ACK kết quả, khởi động lại và đọc lại', async t => {
  const f = fixture(t);
  await createSku(f);
  await f.web('/print-jobs', template, 'a');
  let writes = 0;
  const printer = { id: target.printerId, templateId: mauSo12, async inTem(job, prepare) {
    await prepare({ ...taoTem(job.barcode, 20, job.expectedEpc, job.templateId), before });
    writes++;
    throw new Error('Mất phản hồi sau USB');
  } };
  const options = { warehouseId: target.warehouseId, scope: 'local-A', journal: f.journal, printer };
  const first = moKetNoiIn({ ...options, api(operation, body) {
    const result = f.call(operation, body);
    if (operation === 'result') throw new Error('Mất ACK');
    return result;
  } });
  try {
    assert.throws(() => moKetNoiIn({ ...options, api: f.call }), /locked/);
    await assert.rejects(first.xuLy(), /Mất ACK/);
  } finally { first.dong(); }
  await f.restart();
  const recovered = moKetNoiIn({ ...options, api: f.call });
  try {
    assert.equal((await recovered.xuLy()).outcome, 'unknown');
    assert.equal((await f.web('/print-jobs', template, 'a')).status, 'needs_check');
    assert.equal(await recovered.xuLy(), null);
    assert.equal(writes, 1);
    const scan = { requestId: 'r1', deviceId: 'TC22R', decoder: 'CODE128', barcode: template.barcode };
    assert.equal((await f.web('/print-jobs/JOB1/verify', { ...scan, epcs: [] }, 'a')).status, 'needs_check');
    const correct = { ...scan, requestId: 'r2', epcs: [template.expectedEpc] };
    assert.equal((await f.web('/print-jobs/JOB1/verify', correct, 'a')).status, 'assigned');
    assert.equal((await f.web('/print-jobs/JOB1/verify', correct, 'a')).status, 'assigned');
  } finally { recovered.dong(); }
});

test('mất ACK khi nhận việc thì không gửi USB, xác nhận VOID chặn gán và đòi cách ly', async t => {
  const f = fixture(t);
  await createSku(f);
  await f.web('/print-jobs', template, 'a');
  let writes = 0;
  const printer = { id: target.printerId, templateId: mauSo12, async inTem(job, prepare) {
    await prepare({ ...taoTem(job.barcode, 20, job.expectedEpc, job.templateId), before });
    writes++;
    throw Object.assign(new Error('NO TAG FOUND'), { printerAfter: { ...before, void: 6, rfidStatus: '02000400 NO TAG FOUND' } });
  } };
  let lose = true;
  const agent = moKetNoiIn({ warehouseId: target.warehouseId, scope: 'local-A', journal: f.journal, printer, api(operation, body) {
    const result = f.call(operation, body);
    if (lose) { lose = false; throw new Error('Mất ACK nhận việc'); }
    return result;
  } });
  try {
    await assert.rejects(agent.xuLy(), /Mất ACK nhận việc/);
    assert.equal((await agent.xuLy()).outcome, 'not_sent');
    assert.equal(writes, 0);
    const replacement = { ...template, id: 'JOB2', replacesJobId: template.id, oldLabelDisposition: 'not_printed',
      reason: 'Thử lỗi trước USB', barcode: '000026120303', expectedEpc: '0123456789ABCDEF12345679' };
    await f.web('/print-jobs', replacement, 'a');
    assert.equal((await agent.xuLy()).outcome, 'voided');
    await f.restart();
    assert.equal((await f.web('/print-jobs/JOB2', undefined, 'a')).status, 'voided');
    await f.web('/print-jobs/JOB2/verify', { requestId: 'scan', deviceId: 'TC22R', decoder: 'CODE128',
      barcode: replacement.barcode, epcs: [replacement.expectedEpc] }, 'a', 409);
    const third = { ...template, id: 'JOB3', replacesJobId: 'JOB2', reason: 'Đã lấy tem khỏi vùng sử dụng',
      barcode: '000026120304', expectedEpc: '0123456789ABCDEF12345680' };
    await f.web('/print-jobs', { ...third, oldLabelDisposition: 'not_printed' }, 'a', 409);
    assert.equal((await f.web('/print-jobs', { ...third, oldLabelDisposition: 'quarantined' }, 'a')).status, 'queued');
    assert.equal(writes, 1);
  } finally { agent.dong(); }
});
