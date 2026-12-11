import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { taoDuLieuKhoThu, taoTaiKhoanThu } from './tai-khoan-thu.mjs';
import { taoSoTaiKhoan } from './tai-khoan.mjs';

const a = 'KHO-A';
const b = 'KHO-B';
const pointId = 'CUA-THU';
const readerId = 'DAU-DOC-THU';
const zoneId = 'VUNG-CUA';
const root = warehouseId => `/v1/warehouses/${warehouseId}`;
const points = wh => root(wh) + '/control-points';
const reads = wh => points(wh) + '/simulated-reads';
const ack = wh => root(wh) + '/tag-alerts/acknowledge';
const report = wh => root(wh) + '/reports/tag-alerts';
const beforeBoundary = '2026-12-03T16:59:59.999Z';
const atStart = '2026-12-03T17:00:00.000Z';
const afterStart = '2026-12-03T17:00:01.000Z';
const wrongEpc = '00000000000000000000000B';
const unknownEpc = '0000000000000000000000AA';
const note = '=đối chiếu, "tem mẫu"';
const configuration = { pointId, readerId, zoneId, requestId: 'THU-CUA-1' };

async function bench(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-p33-f11-'));
  const closeAll = [];
  const { records, nhanThongTin } = await taoTaiKhoanThu({ haiKho: true });
  t.after(async () => {
    try { await Promise.all(closeAll.map(close => close())); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
  let at = '2026-12-04T03:00:00.000Z';
  async function open(p33Simulation, tenant = 'trial') {
    const server = taoMayChuNhapKho({ tepNhatKy: join(dir, `${tenant}.sqlite`), taiKhoan: taoSoTaiKhoan(records),
      p33Simulation, gioMayChu: () => new Date(at) });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    let closed;
    const close = () => closed ??= server[Symbol.asyncDispose]();
    closeAll.push(close);
    const base = `http://127.0.0.1:${server.address().port}`;
    const client = token => async (path, body, status = 200, csv = false) => {
      const headers = token ? { Authorization: 'Bearer ' + token } : {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers,
        body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
      const result = csv ? await response.text() : await response.json();
      assert.equal(response.status, status, `${path} ${JSON.stringify(result)}`);
      if (path.startsWith('/v1/')) assert.equal(response.headers.get('cache-control'), 'no-store');
      if (csv) {
        assert.match(response.headers.get('content-type'), /^text\/csv\b/);
        assert.equal(response.headers.get('content-disposition'), `attachment; filename="tag-alerts-${a}.csv"`);
      }
      return result;
    };
    const login = async id => (await client()('/auth/login', nhanThongTin.find(user => user.id === id))).token;
    return { base, client, login, close };
  }
  return { open, setClock(value) { at = value; } };
}

function event(eventId, epc, at, overrides = {}) {
  return { pointId, readerId, zoneId, eventId, epc, direction: 'exit', at, ...overrides };
}

async function verifyLabel(request, job) {
  const path = '/print-jobs/' + job.id;
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await request(path)).status === 'awaiting_readback') {
      const result = await request(path + '/verify', { requestId: 'verify-' + job.id, deviceId: 'TC22R', decoder: 'CODE128',
        barcode: job.barcode, epcs: [job.expectedEpc] });
      assert.equal(result.status, 'assigned');
      return;
    }
    await wait(10);
  }
  assert.fail(`Máy in mô phỏng chưa xong ${job.id}`);
}

test('F11 P33 lọc và xuất cảnh báo đúng kho, lưu xác nhận và tái tạo lịch sử SQLite', async t => {
  const { open, setClock } = await bench(t);
  const first = await open(true);
  const [adminToken, managerToken, workerToken, viewerToken] = await Promise.all(['admin-thu', 'duyet-a', 'nv-a', 'xem-b'].map(first.login));
  const admin = first.client(adminToken);
  const manager = first.client(managerToken);
  const worker = first.client(workerToken);
  const viewer = first.client(viewerToken);
  await taoDuLieuKhoThu(first.base, adminToken);
  const stockPath = wh => `/warehouses/${wh}/stock`;
  const initialStock = await Promise.all([admin(stockPath(a)), admin(stockPath(b))]);
  assert.deepEqual(await first.client()(report(a), undefined, 401), { code: 'AUTH_REQUIRED' });
  assert.deepEqual(await viewer(report(a) + '/export', undefined, 403), { code: 'FORBIDDEN' });
  assert.deepEqual(await worker(points(a), configuration, 403), { code: 'FORBIDDEN' });
  const point = await manager(points(a), configuration, 201);
  assert.deepEqual(point, { pointId, readerId, zoneId, warehouseId: a, source: 'simulation' });
  assert.deepEqual(await manager(points(a), configuration, 201), point);
  assert.deepEqual(await manager(points(a), { ...configuration, zoneId: 'VUNG-KHAC' }, 409), { code: 'IDEMPOTENCY_CONFLICT' });
  const pointB = await admin(points(b), configuration, 201);
  assert.equal(pointB.warehouseId, b);

  const raw = event('TEM-LA-TRUOC-NGAY', unknownEpc, beforeBoundary);
  assert.deepEqual(await worker(reads(a), raw, 403), { code: 'FORBIDDEN' });
  assert.deepEqual(await manager(reads(b), raw, 403), { code: 'FORBIDDEN' });
  assert.deepEqual(await manager(reads(a), { ...raw, readerId: 'SAI-DAU-DOC' }, 403), { code: 'CONTROL_POINT_WRONG_READER' });
  assert.deepEqual(await manager(reads(a), { ...raw, at: '2026-12-08T01:00:00.000Z' }, 400), { code: 'INVALID_CONTROL_POINT_TIME' });
  const unknown = await manager(reads(a), raw);
  assert.equal(unknown.reason, 'unknownTag');
  assert.equal(unknown.source, 'simulation');
  assert.deepEqual(await manager(reads(a), raw), unknown);
  assert.deepEqual(await manager(reads(a), { ...raw, epc: wrongEpc }, 409), { code: 'IDEMPOTENCY_CONFLICT' });
  const repeat = await manager(reads(a), event('TEM-LA-LAP', unknownEpc, afterStart));
  assert.deepEqual([repeat.reason, repeat.alertId], ['repeat', unknown.alertId]);
  const wrong = await manager(reads(a), event('SAI-KHO', wrongEpc, atStart));
  assert.deepEqual([wrong.reason, wrong.evidence.itemId, wrong.evidence.sku, wrong.evidence.itemWarehouseId],
    ['tagWrongWarehouse', null, null, null]);
  assert.equal((await manager(reads(a), event('TEM-DUNG', '00000000000000000000000A', afterStart))).reason, 'tagValid');
  const otherAlert = await admin(reads(b), event('SAI-KHO', unknownEpc, atStart));
  assert.equal(otherAlert.alertId, unknown.alertId);

  const old = { id: 'P33-IN-1', itemId: 'P33-CA-THE', sku: 'SKU-THU-U12', barcode: 'DEVONE-P3-01',
    expectedEpc: '000000000000000000000091', templateId: 'ZT411R-203-B12-v1', printerId: 'ZT411R-SIM' };
  await admin('/print-jobs', old);
  const pending = await manager(reads(a), event('TEM-CHO', old.expectedEpc, afterStart));
  assert.equal(pending.reason, 'tagPendingVerification');
  assert.equal(pending.evidence.itemId, null);
  await verifyLabel(admin, old);
  const replacement = { ...old, id: 'P33-IN-2', barcode: 'DEVONE-P3-02', expectedEpc: '000000000000000000000092',
    replacesJobId: old.id, reason: 'Cách ly tem cũ', oldLabelDisposition: 'quarantined' };
  await admin('/print-jobs', replacement);
  await verifyLabel(admin, replacement);
  const replaced = await manager(reads(a), event('TEM-DA-THAY', old.expectedEpc, '2026-12-03T17:00:02.000Z'));
  assert.equal(replaced.reason, 'tagReplaced');
  assert.equal((await admin(report(a) + '?status=open')).rows.find(row => row.id === wrong.alertId).evidence.itemWarehouseId, b);
  assert.deepEqual((await viewer(report(b))).rows.map(row => row.evidence.epc), [unknownEpc]);

  const command = { pointId, alertId: wrong.alertId, requestId: 'P33-XAC-NHAN-1', note };
  assert.deepEqual(await viewer(ack(b), { ...command, alertId: otherAlert.alertId }, 403), { code: 'FORBIDDEN' });
  const confirmed = await worker(ack(a), { ...command, actorId: 'admin-thu', at: '2000-01-01T00:00:00.000Z' });
  assert.equal(confirmed.source, 'simulation');
  assert.equal(confirmed.status, 'acknowledged');
  assert.deepEqual(confirmed.history, [{ type: 'opened', at: atStart },
    { type: 'acknowledged', actorId: 'nv-a', at: '2026-12-04T03:00:00.000Z', note }]);
  assert.equal(confirmed.evidence.itemWarehouseId, null);
  setClock('2026-12-04T03:00:10.000Z');
  assert.deepEqual(await worker(ack(a), command), confirmed);
  assert.deepEqual(await worker(ack(a), { ...command, note: 'khác' }, 409), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.deepEqual(await worker(ack(a), { ...command, requestId: 'P33-XAC-NHAN-2' }, 409), { code: 'CONTROL_POINT_ALERT_NOT_OPEN' });

  const onDay = '?fromDate=2026-12-04&toDate=2026-12-04';
  const all = await worker(report(a) + onDay);
  assert.deepEqual(all.rows.map(row => row.reason), ['tagReplaced', 'tagPendingVerification', 'tagWrongWarehouse']);
  const fullReport = await worker(report(a));
  assert.deepEqual(fullReport.rows.map(row => row.reason), [...all.rows.map(row => row.reason), 'unknownTag']);
  const page = await worker(report(a) + onDay + '&status=open&limit=1&page=2');
  assert.deepEqual([page.total, page.rows[0].reason, page.page, page.limit], [2, 'tagPendingVerification', 2, 1]);
  assert.deepEqual((await worker(report(a) + '?fromDate=2026-12-03&toDate=2026-12-03')).rows.map(row => row.reason), ['unknownTag']);
  assert.equal((await worker(report(a) + '?status=closed', undefined, 400)).code, 'INVALID_REPORT_FILTER');
  assert.equal((await worker(report(a) + '?fromDate=2026-12-04', undefined, 400)).code, 'INVALID_REPORT_FILTER');
  const filter = onDay + '&status=acknowledged';
  assert.deepEqual((await worker(report(a) + filter)).rows, [confirmed]);
  const csv = await worker(report(a) + '/export' + filter, undefined, 200, true);
  assert.match(csv, /00000000000000000000000B/);
  assert.match(csv, /2026-12-04T03:00:00\.000Z,nv-a,"'=đối chiếu, ""tem mẫu"""\r\n$/);
  assert.doesNotMatch(csv, /KHO-B|CA-THE-B|tagReplaced|tagPendingVerification/);
  assert.equal(csv.trimEnd().split('\r\n').length, 2);
  assert.deepEqual(await Promise.all([admin(stockPath(a)), admin(stockPath(b))]), initialStock);
  await first.close();

  const reopened = await open(false);
  const [newWorker, newAdmin] = await Promise.all(['nv-a', 'admin-thu'].map(reopened.login)).then(tokens => tokens.map(reopened.client));
  assert.deepEqual(await newAdmin(reads(a), raw, 404), { code: 'NOT_FOUND' });
  assert.deepEqual(await newWorker(ack(a), command), confirmed);
  assert.deepEqual(await newWorker(report(a) + onDay), all);
  assert.deepEqual(await newWorker(report(a)), fullReport);
  assert.equal(await newWorker(report(a) + '/export' + filter, undefined, 200, true), csv);
  assert.deepEqual(await Promise.all([newAdmin(stockPath(a)), newAdmin(stockPath(b))]), initialStock);
  const { entries } = await newAdmin('/audit-log?requestId=' + command.requestId);
  assert.deepEqual(entries.map(entry => [entry.requestKind, entry.actorId, entry.resourceId]), [
    ['retry', 'nv-a', wrong.alertId], ['retry', 'nv-a', wrong.alertId], ['first', 'nv-a', wrong.alertId],
  ]);
  const otherTenant = await open(true, 'other');
  assert.deepEqual(await otherTenant.client(adminToken)(report(a), undefined, 401), { code: 'AUTH_REQUIRED' });
  const otherAdmin = otherTenant.client(await otherTenant.login('admin-thu'));
  await otherAdmin(points(a), configuration, 201);
  assert.deepEqual((await otherAdmin(report(a))).rows, []);

  const dir = process.env.HTMART_P33_EVIDENCE_DIR;
  if (dir) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'canh-bao-tem.json'), JSON.stringify({ executedAt: new Date().toISOString(), runtime: process.version,
      environment: 'Hai kho giả, SQLite cục bộ, nguồn mô phỏng', fullReport, report: all, confirmed, page, initialStock,
      tenantIsolated: true, matchedAfterRestart: true, stockUnchanged: true, audit: entries.map(entry => ({
        actorId: entry.actorId, requestKind: entry.requestKind, warehouseIds: entry.warehouseIds,
      })),
    }, null, 2) + '\n');
    await writeFile(join(dir, 'tag-alerts-KHO-A.csv'), csv);
  }
});
