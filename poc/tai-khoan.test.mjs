import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { docTrangTinh } from './doc-xlsx-thu.mjs';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { moNhatKy } from './nhat-ky-nhap-kho.mjs';
import { taoSoTaiKhoan } from './tai-khoan.mjs';
import { taoDuLieuBaoCaoF11, taoDuLieuKhoThu, taoDuLieuLichSuQuet, taoTaiKhoanThu } from './tai-khoan-thu.mjs';
import { moKiemKeThu } from './tc22r-kiem-ke-thu.mjs';

async function moMayChu(t, options) {
  const server = taoMayChuNhapKho(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let closed;
  const close = () => closed ??= server[Symbol.asyncDispose]();
  t.after(close);
  const base = 'http://127.0.0.1:' + server.address().port;
  const client = token => async (path, data, status = 200) => {
    const headers = token ? { Authorization: 'Bearer ' + token } : {};
    const response = await fetch(base + path, data === undefined ? { headers } : {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
  return { base, client, close };
}

test('P31 giữ từng đợt cảnh báo tồn thấp, quyền và lịch sử qua replay SQLite', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'htmart-p31-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const tepNhatKy = join(temp, 'kiem-thu.sqlite');
  const { records, nhanThongTin } = await taoTaiKhoanThu({ haiKho: true });
  const open = () => moMayChu(t, { tepNhatKy, taiKhoan: taoSoTaiKhoan(records) });
  const login = async (server, id) =>
    (await server.client()('/auth/login', nhanThongTin.find(user => user.id === id))).token;
  const server = await open();
  const adminToken = await login(server, 'admin-thu');
  const admin = server.client(adminToken);
  const manager = server.client(await login(server, 'duyet-a'));
  const operator = server.client(await login(server, 'nv-a'));
  const viewer = server.client(await login(server, 'xem-b'));
  await taoDuLieuKhoThu(server.base, adminToken);
  const sku = 'SKU-THU-U12';
  const a = '/warehouses/KHO-A/stock-alerts';
  const b = '/warehouses/KHO-B/stock-alerts';
  const inbound = '/receipts/P31-NHAP';
  await admin('/receipts', { id: 'P31-NHAP', warehouseId: 'KHO-A', lines: [{ sku, quantity: 1 }] }, 201);
  await admin(inbound + '/scans', { barcode: '000012', requestId: 'p31-nhap-scan' });
  await admin(inbound + '/submit', {});
  await admin(inbound + '/post', { requestId: 'p31-nhap-chot' });
  assert.deepEqual(await manager(a), { warehouseId: 'KHO-A', rules: [], alerts: [] });
  assert.equal((await server.client()(a, undefined, 401)).code, 'AUTH_REQUIRED');
  await viewer(a, undefined, 403);
  await manager(b, undefined, 403);
  const rule = { sku, threshold: 1, requestId: 'nguong-a' };
  await operator(a + '/rules', rule, 403);
  await manager(b + '/rules', rule, 403);
  await manager(a + '/rules', { ...rule, threshold: -1 }, 400);
  await manager(a + '/rules', { ...rule, sku: 'MISSING' }, 422);
  await manager(a + '/rules', rule);
  const bRule = { ...rule, requestId: 'nguong-b' };
  const firstBRule = await admin(b + '/rules', bRule);
  assert.deepEqual(await manager(a), { warehouseId: 'KHO-A', rules: [{ sku, threshold: 1, quantity: 2 }], alerts: [] });
  assert.equal((await viewer(b)).alerts.length, 1);
  await admin(b + '/rules', { ...bRule, threshold: 0, requestId: 'nguong-b-moi' });
  assert.deepEqual(await admin(b + '/rules', bRule), firstBRule);
  const afterRuleChange = await viewer(b);
  assert.equal(afterRuleChange.rules[0].threshold, 0);
  assert.equal(afterRuleChange.alerts[0].status, 'recovered');

  async function chuyen(id) {
    const before = await manager(a);
    const path = '/receipts/' + id;
    await admin('/receipts', {
      id, warehouseId: 'KHO-A', destinationWarehouseId: 'KHO-B', type: 'transfer', lines: [{ sku, quantity: 1, itemIds: ['CA-THE-A'] }],
    }, 201);
    await admin(path + '/scans', { requestId: id + '-scan', barcode: '000101' });
    await admin(path + '/submit', {});
    assert.deepEqual(await manager(a), before);
    const post = { requestId: id + '-post' };
    await admin(path + '/post', post);
    await admin(path + '/post', post);
    return path;
  }
  const transfer = await chuyen('P31-CHUYEN-1');
  const first = (await manager(a)).alerts;
  assert.deepEqual(first.map(({ quantity, status }) => [quantity, status]), [[1, 'open']]);
  const confirm = { alertId: first[0].id, requestId: 'xu-ly-a', note: 'Chờ hàng bổ sung' };
  await viewer(b + '/acknowledge', confirm, 403);
  await operator(b + '/acknowledge', confirm, 403);
  await operator(a + '/acknowledge', { ...confirm, note: ' ' }, 400);
  const acknowledged = await operator(a + '/acknowledge', { ...confirm, actorId: 'spoof', at: 'spoof' });
  assert.equal(acknowledged.status, 'acknowledged');
  assert.notEqual(acknowledged.history.at(-1).at, 'spoof');
  assert.deepEqual(await operator(a + '/acknowledge', confirm), acknowledged);
  await operator(a + '/acknowledge', { ...confirm, note: 'Đổi ghi chú' }, 409);
  assert.deepEqual(acknowledged.history.map(({ type, actorId, note }) => [type, actorId, note]), [
    ['opened', undefined, undefined], ['acknowledged', 'nv-a', confirm.note],
  ]);

  await admin(transfer + '/reverse', { requestId: 'p31-dao', reason: 'Hoàn lại kho A' });
  const recovered = (await manager(a)).alerts;
  assert.deepEqual(recovered.map(({ quantity, status }) => [quantity, status]), [[2, 'recovered']]);
  await chuyen('P31-CHUYEN-2');
  const final = await manager(a);
  assert.deepEqual(final.alerts.map(({ id, quantity, status, history }) => [id, quantity, status, history.map(e => e.type)]), [
    [final.alerts[0].id, 1, 'open', ['opened']], [confirm.alertId, 2, 'recovered', ['opened', 'acknowledged', 'recovered']],
  ]);
  assert.notEqual(final.alerts[0].id, confirm.alertId);
  assert.deepEqual(final.rules, [{ sku, threshold: 1, quantity: 1 }]);
  await server.close();

  const restored = await open();
  const restoredManager = restored.client(await login(restored, 'duyet-a'));
  const restoredAdmin = restored.client(await login(restored, 'admin-thu'));
  await restoredAdmin('/receipts/P31-CHUYEN-2/post', { requestId: 'P31-CHUYEN-2-post' });
  assert.deepEqual(await restoredManager(a), final);
});

test('F11 lịch sử quét xuất đúng 100 EPC, bảo vệ dữ liệu kho và khôi phục thông tin tại thời điểm quét', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'htmart-f11-lich-su-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const tepNhatKy = join(temp, 'poc.sqlite');
  const { records, nhanThongTin } = await taoTaiKhoanThu({ haiKho: true });
  const open = () => moMayChu(t, { tepNhatKy, taiKhoan: taoSoTaiKhoan(records) });
  const login = async (server, id) => (await server.client()('/auth/login', nhanThongTin.find(user => user.id === id))).token;
  const first = await open();
  const adminToken = await login(first, 'admin-thu');
  const admin = first.client(adminToken);
  const { sessionId, emptySessionId, warehouseBSessionId, epcs, notScanned, firstBatch } = await taoDuLieuLichSuQuet(first.base, adminToken);
  const reportA = '/warehouses/KHO-A/reports/scan-history';
  const reportB = '/warehouses/KHO-B/reports/scan-history';
  const detail = `${reportA}/${sessionId}`;
  const scan = `/scan-sessions/${sessionId}/observations`;
  await first.client()(detail, undefined, 401);
  await first.client()(detail + '/export', undefined, 401);
  for (let i = 0; i < 3; i++) assert.equal((await admin(scan, firstBatch)).acceptedRecords, 100);

  const move = '/receipts/LS-CHUYEN';
  const attached = 'LS-PHIEN-PHIEU-CHUYEN';
  await admin('/receipts', {
    id: 'LS-CHUYEN', type: 'transfer', warehouseId: 'KHO-A', destinationWarehouseId: 'KHO-B',
    lines: [{ sku: '00042', quantity: 1, itemIds: ['LS-001'] }],
  }, 201);
  await admin('/scan-sessions', {
    id: attached, deviceId: 'DEMO-RFID', warehouseId: 'KHO-A', runIds: ['chuyen-ab'], expectedEpcs: [epcs[0]],
  }, 201);
  await admin(move + '/scan-sessions', { sessionId: attached });
  await admin(move + '/scans', { requestId: 'ls-chuyen-quet', barcode: '000001' });
  await admin(move + '/submit', {});
  await admin(move + '/post', { requestId: 'ls-chuyen-chot' });

  async function download(server, token, path, id) {
    const response = await fetch(server.base + path + '/export', { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.equal(response.headers.get('content-disposition'), `attachment; filename="scan-history-KHO-A-${id}.xlsx"`);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return Buffer.from(await response.arrayBuffer());
  }

  async function verify(server, adminAuth) {
    const managerToken = await login(server, 'duyet-a');
    const viewerToken = await login(server, 'xem-b');
    const a = server.client(managerToken);
    const b = server.client(viewerToken);
    const full = server.client(adminAuth);
    const list = await a(reportA);
    assert.deepEqual(list.sessions.map(({ sessionId }) => sessionId).sort(), [sessionId, emptySessionId].sort());
    assert.ok(list.sessions.every(entry => !('rows' in entry)));
    assert.deepEqual((await b(reportB)).sessions.map(entry => entry.sessionId), [warehouseBSessionId]);
    await b(reportA, undefined, 403);
    await a(reportA + '?other=x', undefined, 400);
    for (const suffix of ['', '/export']) {
      await b(detail + suffix, undefined, 403);
      await b(`${reportB}/${sessionId}${suffix}`, undefined, 404);
      await a(`${reportA}/${attached}${suffix}`, undefined, 403);
      await a(`${reportA}/khong-co-phien${suffix}`, undefined, 404);
    }
    const visible = await a(detail);
    assert.deepEqual([visible.warehouseId, visible.sessionId, visible.deviceId, visible.totalReads, visible.epcCount],
      ['KHO-A', sessionId, 'DEMO-RFID', 1000, 100]);
    assert.deepEqual(visible.rows.map(row => row.epc), epcs);
    assert.ok(visible.rows.every(row => row.readCount === 10));
    assert.deepEqual(visible.rows[0], {
      epc: epcs[0], itemId: 'LS-001', sku: '00042', productName: '=Mẫu A & <tem RFID>', status: 'matched', readCount: 10,
    });
    assert.deepEqual(visible.rows.slice(-2), epcs.slice(-2).map(epc => ({
      epc, itemId: null, sku: null, productName: null, status: 'unexpected', readCount: 10,
    })));
    assert.equal((await full(detail)).rows[98].productName, 'Sản phẩm riêng kho B');
    assert.deepEqual((await a(`${reportA}/${emptySessionId}`)).rows, []);
    const xlsx = await download(server, managerToken, detail, sessionId);
    const xml = docTrangTinh(xlsx);
    assert.equal([...xml.matchAll(/<row /g)].length, 101);
    assert.match(xml, /<c r="D2" t="inlineStr"><is><t[^>]*>000000000000000000000001<\/t>/);
    assert.match(xml, /<c r="F2" t="inlineStr"><is><t[^>]*>00042<\/t>/);
    assert.match(xml, /=Mẫu A &amp; &lt;tem RFID&gt;/);
    assert.doesNotMatch(xml, /<f[ >]|>00043<|Sản phẩm riêng kho B|LS-099/);
    assert.ok(!xml.includes(notScanned));
    assert.equal([...docTrangTinh(await download(server, managerToken, `${reportA}/${emptySessionId}`, emptySessionId)).matchAll(/<row /g)].length, 1);
    return { visible, xlsx };
  }
  const before = await verify(first, adminToken);
  await first.close();
  const restored = await open();
  const restoredToken = await login(restored, 'admin-thu');
  await restored.client(restoredToken)(scan, firstBatch);
  assert.deepEqual(await verify(restored, restoredToken), before);
});

test('F11 chênh lệch kiểm kê lọc theo kho và phiên, khớp CSV và giữ quyền sau phục hồi', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'htmart-f11-kiem-ke-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const tepNhatKy = join(temp, 'poc.sqlite');
  const { records, nhanThongTin } = await taoTaiKhoanThu({ haiKho: true });
  const open = () => moMayChu(t, { tepNhatKy, taiKhoan: taoSoTaiKhoan(records) });
  const login = async (server, id) => (await server.client()('/auth/login', nhanThongTin.find(user => user.id === id))).token;
  const first = await open();
  const adminToken = await login(first, 'admin-thu');
  const admin = first.client(adminToken);
  const { countId, label, missing, extra, misplaced } = await moKiemKeThu(first.base, 'F11-KIEM-KE', adminToken);
  const receipt = '/inventory-counts/' + countId;
  const reportA = '/warehouses/KHO-A/reports/inventory-discrepancies';
  const reportB = '/warehouses/KHO-B/reports/inventory-discrepancies';
  const filter = '?countId=' + countId;
  const csvHeader = 'warehouseId,countId,status,postedAt,expectedCount,observedCount,matchedCount,type,itemId,code,otherWarehouseId,adjusted,fromWarehouseId,toWarehouseId\r\n';
  async function download(server, token, path) {
    const response = await fetch(server.base + path, { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/csv/);
    assert.match(response.headers.get('content-disposition'), /^attachment; filename="inventory-discrepancies-KHO-[AB]\.csv"$/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.text();
  }

  await first.client()(reportA + filter, undefined, 401);
  await first.client()(reportA + '/export' + filter, undefined, 401);
  const scan = {
    requestId: 'f11-kiem-ke-quet', barcodes: [label.barcode, '000099', '=MAU("A,B")'],
    epcs: [label.epc, extra.epc, misplaced.epc, 'DEAD'],
  };
  const scanned = await admin(receipt + '/observations', scan);
  const unknownRows = [
    { type: 'unknownBarcode', code: '000099' },
    { type: 'unknownBarcode', code: '=MAU("A,B")' },
    { type: 'unknownEpc', code: 'DEAD' },
  ];
  const rows = [
    { type: 'missing', itemId: missing.id },
    { type: 'extra', itemId: extra.id },
    { type: 'misplaced', itemId: misplaced.id, otherWarehouseId: 'KHO-B' },
    ...unknownRows,
  ];
  const summary = { countId, expectedCount: scanned.expectedCount, observedCount: scanned.observedCount, matchedCount: scanned.matched.length };
  assert.deepEqual(await admin(reportA + filter), { warehouseId: 'KHO-A', sessions: [{ ...summary, status: 'open', rows }] });
  const post = { requestId: 'f11-kiem-ke-chot', reason: 'Đối chiếu F11', adjustItemIds: [missing.id, extra.id, misplaced.id] };
  const posted = await admin(receipt + '/post', post);
  await admin('/inventory-counts', { id: 'F11-A-MO', warehouseId: 'KHO-A' }, 201);
  await admin('/inventory-counts', { id: 'F11-B-RONG', warehouseId: 'KHO-B' }, 201);
  const adjustments = new Map(posted.approval.adjustments.map(({ itemId, ...value }) => [itemId, value]));
  const session = { ...summary, status: 'posted', postedAt: posted.approval.at,
    rows: rows.map(row => adjustments.has(row.itemId) ? { ...row, adjustment: adjustments.get(row.itemId) } : row),
  };
  async function verify(server, adminAuth) {
    const managerToken = await login(server, 'duyet-a');
    const viewerToken = await login(server, 'xem-b');
    const a = server.client(managerToken);
    const b = server.client(viewerToken);
    const privileged = server.client(adminAuth);
    for (const suffix of ['', '/export']) {
      await b(reportA + suffix + filter, undefined, 403);
      await a(reportA + suffix + filter + '&countId=F11-A-MO', undefined, 400);
      await a(reportA + suffix + '?other=x', undefined, 400);
      await a(reportA + suffix + '?countId=', undefined, 400);
    }
    assert.deepEqual(await b(reportB + filter), { warehouseId: 'KHO-B', sessions: [] });
    assert.equal(await download(server, viewerToken, reportB + '/export' + filter), csvHeader);
    assert.deepEqual(await b(reportB), { warehouseId: 'KHO-B', sessions: [{
      countId: 'F11-B-RONG', status: 'open', expectedCount: 0, observedCount: 0, matchedCount: 0, rows: [],
    }] });
    assert.equal(await download(server, viewerToken, reportB + '/export'), csvHeader + 'KHO-B,F11-B-RONG,open,,0,0,0,,,,,,,\r\n');
    assert.deepEqual((await a(reportA)).sessions.map(entry => entry.countId).sort(), ['F11-A-MO', countId]);
    assert.deepEqual(await privileged(reportA + filter), { warehouseId: 'KHO-A', sessions: [session] });
    const restricted = (await a(reportA + filter)).sessions[0];
    assert.deepEqual(restricted, { ...session, observedCount: 2, rows: session.rows.filter(row => row.type !== 'misplaced') });
    assert.doesNotMatch(JSON.stringify(restricted), /DEVONE-L1-09|KHO-B/);
    const csv = await download(server, adminAuth, reportA + '/export' + filter);
    const restrictedCsv = await download(server, managerToken, reportA + '/export' + filter);
    const prefix = `KHO-A,${countId},posted,${session.postedAt},2,3,1`;
    assert.equal(csv, csvHeader + [
      `${prefix},missing,${missing.id},,,true,KHO-A,`, `${prefix},extra,${extra.id},,,true,,KHO-A`,
      `${prefix},misplaced,${misplaced.id},,KHO-B,true,KHO-B,KHO-A`,
      `${prefix},unknownBarcode,,000099,,false,,`, `${prefix},unknownBarcode,,"'=MAU(""A,B"")",,false,,`,
      `${prefix},unknownEpc,,DEAD,,false,,`,
    ].join('\r\n') + '\r\n');
    assert.equal(restrictedCsv, csv.replace(`${prefix},misplaced,${misplaced.id},,KHO-B,true,KHO-B,KHO-A\r\n`, '')
      .replaceAll(prefix, `KHO-A,${countId},posted,${session.postedAt},2,2,1`));
    for (const [warehouse, expected] of [['KHO-A', [1, 1, -1]], ['KHO-B', [-1]]]) {
      const stock = await privileged(`/warehouses/${warehouse}/stock`);
      assert.deepEqual(stock.movements.filter(row => row.inventoryCountId === countId).map(row => row.quantity), expected);
    }
  }
  await verify(first, adminToken);
  await first.close();
  const restored = await open();
  const restoredToken = await login(restored, 'admin-thu');
  assert.deepEqual(await restored.client(restoredToken)(receipt + '/post', post), posted);
  await verify(restored, restoredToken);
});

test('U12 bốn vai trò chỉ đọc, thao tác và duyệt đúng kho, nhật ký lưu danh tính thật qua khởi động lại', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'htmart-u12-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const tepNhatKy = join(temp, 'poc.sqlite');
  const { records, nhanThongTin } = await taoTaiKhoanThu();
  const [adminInfo, managerInfo, operatorInfo, viewerInfo] = nhanThongTin;
  const server = await moMayChu(t, { tepNhatKy, taiKhoan: taoSoTaiKhoan(records) });
  const guest = server.client();
  const stockA = '/warehouses/KHO-A/stock';
  const stockB = '/warehouses/KHO-B/stock';
  assert.equal((await guest(stockA, undefined, 401)).code, 'AUTH_REQUIRED');
  assert.equal((await guest('/auth/login', { id: adminInfo.id, password: adminInfo.password + 'sai' }, 401)).code, 'INVALID_LOGIN');

  const clients = [];
  const tokens = [];
  for (const { id, password, role, warehouseIds } of nhanThongTin) {
    const session = await guest('/auth/login', { id, password, role: 'admin', warehouseIds: ['KHO-A', 'KHO-B'] });
    assert.deepEqual(session.account, { id, role, warehouseIds });
    clients.push(server.client(session.token));
    tokens.push(session.token);
  }
  const [admin, manager, operator, viewer] = clients;
  await taoDuLieuKhoThu(server.base, tokens[0]);
  assert.deepEqual((await manager(stockA)).balances, [{ sku: 'SKU-THU-U12', quantity: 1 }]);
  assert.equal((await manager(stockB, undefined, 403)).code, 'FORBIDDEN');
  assert.equal((await viewer(stockA, undefined, 403)).code, 'FORBIDDEN');
  assert.deepEqual((await viewer(stockB)).balances, [{ sku: 'SKU-THU-U12', quantity: 1 }]);
  assert.equal((await viewer('/catalog-imports/U12-MAU-B')).status, 'approved');
  await viewer('/catalog-imports/U12-MAU-A', undefined, 403);
  await operator('/catalog-imports/U12-MAU-A/approve', { requestId: 'duyet-xong', lines: [2] }, 403);
  await operator('/items', { id: 'ghi-trai-quyen', sku: 'SKU-THU-U12', barcode: '000009', epc: 'ABCD' }, 403);

  const receipt = body => ({
    warehouseId: 'KHO-A',
    lines: [{ sku: 'SKU-THU-U12', quantity: 1, itemIds: ['CA-THE-A'] }],
    ...body,
  });
  const receiptA = receipt({ id: 'PHIEU-A', type: 'outbound' });
  await viewer('/receipts', { ...receiptA, warehouseId: 'KHO-B' }, 403);
  await operator('/receipts', { ...receiptA, warehouseId: 'KHO-B' }, 403);
  await operator('/receipts', { ...receiptA, type: 'transfer', destinationWarehouseId: 'KHO-B' }, 403);
  await operator('/receipts', receipt({ id: 'GIA-MAO', lines: [
    { sku: 'SKU-THU-U12', quantity: 1, itemIds: ['CA-THE-B'] },
  ] }), 403);
  await operator('/receipts', receiptA, 201);
  const path = '/receipts/' + receiptA.id;
  await viewer(path, undefined, 403);
  await operator(path + '/scans', { requestId: 'scan-u12', barcode: '000101', actorId: 'gia-mao', at: 'gia-mao' });
  await operator(path + '/submit', {});
  await operator(path + '/post', { requestId: 'post-u12' }, 403);
  await operator(path + '/cancel', { requestId: 'cancel-khong-quyen', reason: 'Thử không quyền' }, 403);
  assert.equal((await manager(path + '/post', { requestId: 'post-u12' })).status, 'posted');
  await operator(path + '/reverse', { requestId: 'dao-trai-quyen', reason: 'Thử không quyền' }, 403);
  const reason = 'Đảo phiếu mẫu U12';
  const reversed = await manager(path + '/reverse', { requestId: 'dao-u12', reason, actorId: 'gia-mao', at: 'gia-mao' });
  assert.equal(reversed.correction.actorId, managerInfo.id);
  assert.equal(reversed.correction.reason, reason);
  assert.equal((await manager(stockA)).balances[0].quantity, 1);

  const transfer = receipt({ id: 'CHUYEN-AB', type: 'transfer', destinationWarehouseId: 'KHO-B' });
  await admin('/receipts', transfer, 201);
  await admin('/scan-sessions', { id: 'QUET-A', warehouseId: 'KHO-A', deviceId: 'TC22R', runIds: ['r1'],
    expectedEpcs: ['00000000000000000000000A'],
  }, 201);
  await admin('/scan-sessions', { id: 'QUET-B', warehouseId: 'KHO-B', deviceId: 'TC22R', runIds: ['r2'],
    expectedEpcs: ['00000000000000000000000A'],
  }, 201);
  await operator('/scan-sessions/QUET-B', undefined, 403);
  assert.equal((await admin('/receipts/CHUYEN-AB/scan-sessions', { sessionId: 'QUET-B' }, 409)).code, 'SCAN_WAREHOUSE_MISMATCH');
  await admin('/receipts/CHUYEN-AB/scan-sessions', { sessionId: 'QUET-A' });
  await manager('/receipts/CHUYEN-AB', undefined, 403);
  await manager('/receipts/CHUYEN-AB/post', { requestId: 'quan-ly-mot-kho' }, 403);
  await operator('/scan-sessions/QUET-A/observations', { requestId: 'doc-u12', deviceId: 'TC22R', runId: 'r1',
    observations: [{ runId: 'r1', epc: '00000000000000000000000A' }],
  }, 403);
  assert.equal((await admin('/receipts/CHUYEN-AB')).lines[0].scanned, 0);

  const count = '/inventory-counts/KK-A';
  await operator('/inventory-counts', { id: 'KK-A', warehouseId: 'KHO-A' }, 201);
  const observation = await operator(count + '/observations', { requestId: 'quad', barcodes: ['000102'] });
  assert.deepEqual(observation.misplaced, []);
  assert.equal(observation.observedCount, 0);
  assert.deepEqual((await admin(count)).misplaced, [{ itemId: 'CA-THE-B', warehouseId: 'KHO-B' }]);
  await manager(count + '/post', { requestId: 'kk-u12', reason: 'CA-THE-B quét ở A', adjustItemIds: ['CA-THE-B'] }, 403);

  await manager('/audit-log', undefined, 403);
  const log = await admin('/audit-log');
  const reversedEntry = log.entries.find(row => row.requestId === 'dao-u12');
  assert.equal(reversedEntry.actorId, managerInfo.id);
  assert.deepEqual(reversedEntry.warehouseIds, ['KHO-A']);
  assert.equal(reversedEntry.changes.reason, reason);
  const scannedEntry = log.entries.find(row => row.requestId === 'scan-u12');
  assert.equal(scannedEntry.actorId, operatorInfo.id);
  assert.match(scannedEntry.at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(scannedEntry.changes.scanned, 1);
  assert(!log.entries.some(row => row.requestId === 'dao-trai-quyen'));

  await server.close();
  const database = await readFile(tepNhatKy);
  for (const entry of nhanThongTin) assert.equal(database.includes(entry.password), false);
  for (const token of tokens) assert.equal(database.includes(token), false);
  assert.throws(() => taoMayChuNhapKho({ tepNhatKy }), error =>
    /Nhật ký có phân quyền/.test(error.cause?.message ?? ''));

  const restarted = await moMayChu(t, { tepNhatKy, taiKhoan: taoSoTaiKhoan(records) });
  await restarted.client(tokens[0])('/audit-log', undefined, 401);
  const newSession = await restarted.client()('/auth/login', { id: adminInfo.id, password: adminInfo.password });
  const adminAfter = restarted.client(newSession.token);
  assert.deepEqual(await adminAfter('/audit-log'), log);
  assert.equal((await adminAfter(path)).status, 'reversed');
  assert.equal((await adminAfter(stockA)).balances[0].quantity, 1);
  const newViewer = await restarted.client()('/auth/login', { id: viewerInfo.id, password: viewerInfo.password });
  await restarted.client(newViewer.token)('/auth/logout', {});
  await restarted.client(newViewer.token)(stockB, undefined, 401);
});

test('phiên đăng nhập hết hạn và mỗi tài khoản chỉ giữ phiên mới nhất', async () => {
  const { records, nhanThongTin } = await taoTaiKhoanThu();
  const credentials = nhanThongTin[0];
  let time = 0;
  const store = taoSoTaiKhoan(records, () => time);
  const login = () => store.dangNhap(credentials);
  const auth = ({ token }) => store.xacThuc('Bearer ' + token);
  const old = await login();
  const active = await login();
  assert.equal(auth(old), undefined);
  assert.equal(auth(active).id, credentials.id);
  time = Date.parse(active.expiresAt);
  assert.equal(auth(active), undefined);
});

test('luồng F01 qua HTTP cho nhân viên nhập CSV, quản lý duyệt và đối chiếu tồn theo kho', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'htmart-f01-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const tepNhatKy = join(temp, 'poc.sqlite');
  const { records, nhanThongTin } = await taoTaiKhoanThu();
  const server = await moMayChu(t, { tepNhatKy, taiKhoan: taoSoTaiKhoan(records) });
  async function dangNhap(env, role) {
    const { id, password } = nhanThongTin.find(user => user.role === role);
    return (await env.client()('/auth/login', { id, password })).token;
  }
  const adminToken = await dangNhap(server, 'admin');
  const operatorToken = await dangNhap(server, 'operator');
  const managerToken = await dangNhap(server, 'manager');
  const viewerToken = await dangNhap(server, 'viewer');
  const admin = server.client(adminToken);
  const operator = server.client(operatorToken);
  const manager = server.client(managerToken);
  const viewer = server.client(viewerToken);
  const listA = '/warehouses/KHO-A/catalog-imports';
  const listB = '/warehouses/KHO-B/catalog-imports';
  const stockA = '/warehouses/KHO-A/stock';
  const stockB = '/warehouses/KHO-B/stock';

  for (const path of ['/auth/me', '/warehouses', listA]) {
    assert.equal((await server.client()(path, undefined, 401)).code, 'AUTH_REQUIRED');
  }
  assert.deepEqual(await operator('/auth/me'), {
    id: 'nv-a', role: 'operator', warehouseIds: ['KHO-A'],
    capabilities: { canImportCatalog: true, canApproveCatalogImport: false },
  });
  assert.deepEqual((await manager('/auth/me')).capabilities, {
    canImportCatalog: true, canApproveCatalogImport: true,
  });
  assert.deepEqual((await viewer('/auth/me')).capabilities, {
    canImportCatalog: false, canApproveCatalogImport: false,
  });
  assert.deepEqual(await admin('/warehouses'), { warehouses: [{ id: 'KHO-A' }, { id: 'KHO-B' }] });
  assert.deepEqual(await operator('/warehouses'), { warehouses: [{ id: 'KHO-A' }] });
  assert.deepEqual(await viewer('/warehouses'), { warehouses: [{ id: 'KHO-B' }] });
  assert.deepEqual(await operator(listA), { imports: [] });
  assert.equal((await operator(listB, undefined, 403)).code, 'FORBIDDEN');

  await taoDuLieuKhoThu(server.base, adminToken);
  const beforeA = await operator(stockA);
  const beforeB = await viewer(stockB);
  const csv = await readFile(new URL('./f03-ton-dau-ky-mau.csv', import.meta.url), 'utf8');
  const batchId = 'F01-CSV-THU';
  const path = '/catalog-imports/' + batchId;
  await viewer('/catalog-imports', { id: batchId, warehouseId: 'KHO-B', csv }, 403);
  await operator('/catalog-imports', { id: batchId, warehouseId: 'KHO-B', csv }, 403);

  const preview = await operator('/catalog-imports', { id: batchId, warehouseId: 'KHO-A', csv }, 201);
  assert.equal(preview.rows[0].values.sku, '00042');
  assert.equal(preview.rows[0].values.barcode, '000420');
  assert.deepEqual(preview.rows.filter(row => row.error).map(row => [row.line, row.error.code]), [[5, 'BARCODE_IN_USE']]);
  assert.deepEqual(await operator(stockA), beforeA);
  const beforeApproval = {
    id: batchId, status: 'preview', rowCount: 4, errorCount: 1, approvedCount: 0,
  };
  assert.deepEqual((await manager(listA)).imports[0], beforeApproval);
  assert.deepEqual((await viewer(listB)).imports.map(row => row.id), ['U12-MAU-B']);
  assert.deepEqual(await manager(path), preview);

  const approval = { requestId: 'F01-DUYET-CSV-THU', lines: [2, 3, 4] };
  await operator(path + '/approve', approval, 403);
  await viewer(path, undefined, 403);
  const approved = await manager(path + '/approve', approval);
  assert.equal(approved.approval.actorId, 'duyet-a');
  assert.deepEqual(await manager(path + '/approve', approval), approved);
  const summary = { ...beforeApproval, status: 'approved', approvedCount: 3 };
  assert.deepEqual((await operator(listA)).imports[0], summary);

  const stockAfter = await operator(stockA);
  assert.deepEqual(stockAfter.balances, [...beforeA.balances, { sku: '00042', quantity: 3 }]);
  assert.deepEqual(stockAfter.movements.slice(beforeA.movements.length), [{ catalogImportId: batchId, sku: '00042', quantity: 3 }]);
  assert.deepEqual(await viewer(stockB), beforeB);
  const download = await fetch(server.base + path + '/export', { headers: { Authorization: 'Bearer ' + operatorToken } });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-type'), /^text\/csv/);
  assert.deepEqual((await download.text()).trimEnd().split('\r\n'), csv.trimEnd().split('\n').slice(0, 4));

  await server.close();
  const restarted = await moMayChu(t, { tepNhatKy, taiKhoan: taoSoTaiKhoan(records) });
  await restarted.client(operatorToken)('/auth/me', undefined, 401);
  const staffAfter = restarted.client(await dangNhap(restarted, 'operator'));
  assert.deepEqual((await staffAfter(listA)).imports[0], summary);
  assert.deepEqual(await staffAfter(path), approved);
  assert.deepEqual(await staffAfter(stockA), stockAfter);
});

test('F11 đối chiếu báo cáo nhập xuất tồn JSON và CSV với sổ U08, phân quyền và phục hồi', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'htmart-f11-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const tepNhatKy = join(temp, 'poc.sqlite');
  const { records, nhanThongTin } = await taoTaiKhoanThu();
  const open = () => moMayChu(t, { tepNhatKy, taiKhoan: taoSoTaiKhoan(records) });
  const server = await open();
  async function login(env, role) {
    const { id, password } = nhanThongTin.find(user => user.role === role);
    return (await env.client()('/auth/login', { id, password })).token;
  }
  const adminToken = await login(server, 'admin');
  const admin = server.client(adminToken);
  const managerToken = await login(server, 'manager');
  const manager = server.client(managerToken);
  const viewerToken = await login(server, 'viewer');
  const viewer = server.client(viewerToken);
  const reportA = '/warehouses/KHO-A/reports/stock-movements';
  const reportB = '/warehouses/KHO-B/reports/stock-movements';
  const filter = '?sku=00042';
  const exportA = reportA + '/export';
  const exportB = reportB + '/export';

  await server.client()(reportA, undefined, 401);
  await server.client()(exportA, undefined, 401);
  await viewer(reportA, undefined, 403);
  await viewer(exportA + filter, undefined, 403);
  await manager(reportB, undefined, 403);
  assert.deepEqual(await viewer(reportB), { warehouseId: 'KHO-B', rows: [] });
  await manager(reportA + '?sku=00042&sku=00043', undefined, 400);
  await manager(reportA + '?sku=', undefined, 400);
  await manager(reportA + '?other=00042', undefined, 400);

  const { transfer, post, sampleItemId } = await taoDuLieuBaoCaoF11(server.base, adminToken, managerToken);
  await admin(transfer + '/post', post);

  const row = (amounts = {}) => ({
    sku: '00042', opening: 0, inbound: 0, outbound: 0, transferIn: 0, transferOut: 0, adjustment: 0, closing: 0,
    ...amounts,
  });
  const a = row({ opening: 100, inbound: 25, outbound: 40, transferOut: 30, closing: 55 });
  const b = row({ transferIn: 30, closing: 30 });
  assert.deepEqual(await manager(reportA + filter), { warehouseId: 'KHO-A', rows: [a] });
  assert.deepEqual(await manager(reportA), { warehouseId: 'KHO-A', rows: [a, row({ sku: '00043', opening: 7, closing: 7 })] });
  assert.deepEqual(await manager(reportA + '?sku=missing'), { warehouseId: 'KHO-A', rows: [] });
  assert.deepEqual(await viewer(reportB), { warehouseId: 'KHO-B', rows: [b] });
  assert.equal((await manager('/warehouses/KHO-A/stock')).balances.find(row => row.sku === '00042').quantity, a.closing);
  assert.equal((await viewer('/warehouses/KHO-B/stock')).balances[0].quantity, b.closing);

  const header = 'warehouseId,sku,opening,inbound,outbound,transferIn,transferOut,adjustment,closing\r\n';
  const download = await fetch(server.base + exportB + filter, { headers: { Authorization: 'Bearer ' + viewerToken } });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-type'), /^text\/csv/);
  assert.match(download.headers.get('content-disposition'), /stock-movements-KHO-B\.csv/);
  assert.equal(await download.text(), header + 'KHO-B,00042,0,0,0,30,0,0,30\r\n');
  const filteredDownload = await fetch(server.base + exportA + filter, { headers: { Authorization: 'Bearer ' + managerToken } });
  assert.equal(filteredDownload.status, 200);
  assert.equal(await filteredDownload.text(), header + 'KHO-A,00042,100,25,40,0,30,0,55\r\n');

  const byItemA = '/warehouses/KHO-A/reports/stock-by-item';
  const byItemB = '/warehouses/KHO-B/reports/stock-by-item';
  const itemsA = (await manager(byItemA)).rows;
  const itemsB = (await viewer(byItemB + filter)).rows;
  assert.deepEqual(itemsA.map(({ sku, quantity, trackedQuantity, untrackedQuantity }) =>
    [sku, quantity, trackedQuantity, untrackedQuantity]), [['00042', 55, 55, 0], ['00043', 7, 0, 7]]);
  assert.deepEqual(itemsA[1].items, []);
  assert.equal(itemsA[0].items.length, 55);
  assert.equal(itemsA[0].items.some(item => item.itemId === sampleItemId || item.itemId === 'CT-1'), false);
  assert.deepEqual(itemsB.map(({ sku, quantity, trackedQuantity, untrackedQuantity }) =>
    [sku, quantity, trackedQuantity, untrackedQuantity]), [['00042', 30, 30, 0]]);
  assert.equal(new Set(itemsB[0].items.map(item => item.itemId)).size, 30);
  assert.deepEqual(itemsB[0].items[0], {
    itemId: 'CT-41', barcode: '000041', epc: '000000000000000000000029', tagStatus: 'active',
  });
  const itemHeader = 'warehouseId,sku,rowType,quantity,itemId,barcode,epc,tagStatus\r\n';
  async function inventoryCsv(path, token) {
    const response = await fetch(server.base + path, { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(response.status, 200);
    return response.text();
  }
  assert.equal(await inventoryCsv(byItemB + '/export' + filter, viewerToken),
    itemHeader + itemsB[0].items.map(row => ['KHO-B', '00042', 'item', 1, ...Object.values(row)].join(',') + '\r\n').join(''));
  assert.equal(await inventoryCsv(byItemA + '/export?sku=00043', managerToken),
    itemHeader + 'KHO-A,00043,quantityOnly,7,,,,\r\n');
  assert.equal(await inventoryCsv(byItemA + '/export?sku=missing', managerToken), itemHeader);
  assert.deepEqual(await manager(byItemA + '?sku=42'), { warehouseId: 'KHO-A', rows: [] });
  for (const endpoint of [byItemA, byItemA + '/export']) {
    await server.client()(endpoint, undefined, 401);
    await viewer(endpoint + filter, undefined, 403);
    for (const query of ['?sku=', '?sku=00042&sku=00042', '?fromDate=2026-11-27']) {
      await manager(endpoint + query, undefined, 400);
    }
  }

  const reverse = { requestId: 'f11-dao', reason: 'Đảo lần điều chuyển thử' };
  const reversed = await admin(transfer + '/reverse', reverse);
  assert.deepEqual(await admin(transfer + '/reverse', reverse), reversed);
  assert.deepEqual((await manager(reportA + filter)).rows, [{ ...a, transferOut: 0, closing: 85 }]);
  assert.deepEqual((await viewer(reportB)).rows, [row()]);
  const afterReverse = (await manager(byItemA + filter)).rows[0];
  assert.equal(afterReverse.items.length, 85);
  assert.equal(afterReverse.items.filter(item => item.itemId === sampleItemId).length, 1);
  assert.deepEqual((await viewer(byItemB)).rows, []);

  const count = '/inventory-counts/F11-KIEM-KE';
  await manager('/inventory-counts', { id: 'F11-KIEM-KE', warehouseId: 'KHO-A' }, 201);
  await manager(count + '/post', { requestId: 'f11-kkiem', reason: 'Thiếu một cá thể thử', adjustItemIds: [sampleItemId] });
  const aAfterCount = { ...a, transferOut: 0, adjustment: -1, closing: 84 };
  assert.deepEqual((await manager(reportA + filter)).rows, [aAfterCount]);
  const inventoryAfterCount = await manager(byItemA + filter);
  assert.equal(inventoryAfterCount.rows[0].items.length, 84);
  assert.equal(inventoryAfterCount.rows[0].items.some(item => item.itemId === sampleItemId), false);

  await server.close();
  const restored = await open();
  const restoredManager = restored.client(await login(restored, 'manager'));
  const restoredViewer = restored.client(await login(restored, 'viewer'));
  assert.deepEqual((await restoredManager(reportA + filter)).rows, [aAfterCount]);
  assert.deepEqual((await restoredViewer(reportB)).rows, [row()]);
  assert.deepEqual(await restoredManager(byItemA + filter), inventoryAfterCount);
});

test('F11 theo kỳ dùng ngày Việt Nam, khớp sổ hai kho và giữ mốc qua thử lại và phục hồi', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'htmart-f11-ky-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const tepNhatKy = join(temp, 'poc.sqlite');
  const { records, nhanThongTin } = await taoTaiKhoanThu();
  let at = '2026-11-26T16:00:00.000Z';
  const open = () => moMayChu(t, { tepNhatKy, taiKhoan: taoSoTaiKhoan(records), gioMayChu: () => new Date(at) });
  const login = async (server, role) => (await server.client()('/auth/login', nhanThongTin.find(user => user.role === role))).token;
  const first = await open();
  const [adminToken, managerToken] = await Promise.all([login(first, 'admin'), login(first, 'manager')]);
  await taoDuLieuBaoCaoF11(first.base, adminToken, managerToken, value => { at = value; });

  const reportA = '/warehouses/KHO-A/reports/stock-movements';
  const reportB = '/warehouses/KHO-B/reports/stock-movements';
  const day = date => `?fromDate=2026-11-${date}&toDate=2026-11-${date}`;
  const sku = '&sku=00042';
  const row = values => ({ sku: '00042', opening: 0, inbound: 0, outbound: 0, transferIn: 0, transferOut: 0, adjustment: 0, closing: 0, ...values });
  const rowA = row({ opening: 100, inbound: 25, outbound: 40, transferOut: 30, closing: 55 });
  const rowB = row({ transferIn: 30, closing: 30 });
  const nextA = row({ opening: 55, transferOut: -30, adjustment: -1, closing: 84 });
  const nextB = row({ opening: 30, transferIn: -30 });
  async function verify(server) {
    const [manager, viewer] = await Promise.all([login(server, 'manager'), login(server, 'viewer')]);
    const a = server.client(manager);
    const b = server.client(viewer);
    assert.deepEqual(await a(reportA + day(27) + sku), { warehouseId: 'KHO-A', rows: [rowA] });
    assert.deepEqual(await b(reportB + day(27) + sku), { warehouseId: 'KHO-B', rows: [rowB] });
    assert.deepEqual((await a(reportA + day(27))).rows, [rowA,
      row({ sku: '00043', opening: 7, closing: 7 }), row({ sku: '00044', adjustment: 3, closing: 3 }),
    ]);
    assert.deepEqual((await a(reportA + day(26) + '&sku=00044')).rows, []);
    assert.deepEqual((await a(reportA + day(26) + sku)).rows, [row({ adjustment: 100, closing: 100 })]);
    assert.deepEqual((await a(reportA + day(28) + sku)).rows, [nextA]);
    assert.deepEqual((await b(reportB + day(28) + sku)).rows, [nextB]);
    assert.deepEqual((await a(reportA + '?fromDate=2026-11-27&toDate=2026-11-28' + sku)).rows, [
      row({ opening: 100, inbound: 25, outbound: 40, adjustment: -1, closing: 84 }),
    ]);
    assert.deepEqual((await a(reportA + day(29) + sku)).rows, [row({ opening: 84, closing: 84 })]);
    assert.equal((await a('/warehouses/KHO-A/stock')).balances.find(entry => entry.sku === '00042').quantity, nextA.closing);
    assert.equal((await b('/warehouses/KHO-B/stock')).balances.find(entry => entry.sku === '00042').quantity, nextB.closing);
    for (const [path, token, line] of [
      [reportA, manager, 'KHO-A,00042,100,25,40,0,30,0,55'],
      [reportB, viewer, 'KHO-B,00042,0,0,0,30,0,0,30'],
    ]) {
      const download = await fetch(server.base + path + '/export' + day(27) + sku, { headers: { Authorization: 'Bearer ' + token } });
      assert.equal(download.status, 200);
      assert.equal(await download.text(), 'warehouseId,sku,opening,inbound,outbound,transferIn,transferOut,adjustment,closing\r\n' + line + '\r\n');
    }
    await b(reportA + day(27) + sku, undefined, 403);
    await b(reportA + '/export' + day(27) + sku, undefined, 403);

    const transactionsA = '/warehouses/KHO-A/reports/stock-transactions';
    const transactionsB = '/warehouses/KHO-B/reports/stock-transactions';
    const transactions = await a(transactionsA + day(27) + sku);
    assert.equal(transactions.warehouseId, 'KHO-A');
    assert.deepEqual(transactions.rows.map(({ type, receiptId, quantity, postedAt }) => [
      type, receiptId, quantity, postedAt,
    ]), [
      ['inbound', 'F11-NHAP', 25, '2026-11-26T17:00:00.000Z'],
      ['outbound', 'F11-XUAT', -40, '2026-11-27T02:00:00.000Z'],
      ['transferOut', 'F11-CHUYEN', -30, '2026-11-27T06:00:00.000Z'],
    ]);
    assert.equal(transactions.rows.some(row => row.counterpartyWarehouseId !== undefined), false);
    assert.equal(transactions.rows.reduce((sum, row) => sum + row.quantity, rowA.opening), rowA.closing);
    const sameSkuAll = await a(transactionsA + '?sku=00042');
    assert.deepEqual(sameSkuAll.rows.slice(0, 100).map(row => [row.type, row.catalogImportId, row.quantity]),
      Array.from({ length: 100 }, () => ['opening', 'F11-DAU-KY', 1]));
    assert.deepEqual(transactions.rows.map(row => row.sequence), sameSkuAll.rows.slice(100, 103).map(row => row.sequence));
    assert.deepEqual((await a(transactionsA + day(28) + sku)).rows.map(row => [
      row.type, row.quantity, row.reversalRequestId, row.inventoryCountId, row.itemId,
    ]), [
      ['transferOut', 30, 'f11-dao', undefined, undefined],
      ['adjustment', -1, undefined, 'F11-KIEM-KE', 'CT-41'],
    ]);
    assert.deepEqual((await b(transactionsB + day(27) + sku)).rows.map(row => [row.type, row.quantity]), [['transferIn', 30]]);
    assert.deepEqual((await a(transactionsA + day(29) + sku)).rows, []);
    const admin = server.client(await login(server, 'admin'));
    assert.equal((await admin(transactionsA + day(27) + sku)).rows.at(-1).counterpartyWarehouseId, 'KHO-B');
    await b(transactionsA + day(27) + sku, undefined, 403);
    await b(transactionsA + '/export' + day(27) + sku, undefined, 403);
    await server.client()(transactionsA, undefined, 401);
    const download = await fetch(server.base + transactionsA + '/export' + day(27) + sku, {
      headers: { Authorization: 'Bearer ' + manager },
    });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-disposition'), 'attachment; filename="stock-transactions-KHO-A.csv"');
    assert.equal(await download.text(),
      'warehouseId,sequence,postedAt,type,sku,quantity,catalogImportId,receiptId,inventoryCountId,itemId,reversalRequestId,counterpartyWarehouseId\r\n' +
      transactions.rows.map(row =>
        ['KHO-A', row.sequence, row.postedAt, row.type, row.sku, row.quantity, '', row.receiptId, '', '', '', ''].join(',') + '\r\n',
      ).join(''));
  }
  await verify(first);
  const invalid = [
    '?fromDate=2026-11-27', '?toDate=2026-11-27', '?fromDate=&toDate=2026-11-27',
    '?fromDate=2026-02-29&toDate=2026-03-01', '?fromDate=2026-11-28&toDate=2026-11-27',
    '?fromDate=2026-11-27T00:00:00Z&toDate=2026-11-27', day(27) + '&fromDate=2026-11-27',
  ];
  const checkInvalid = first.client(await login(first, 'manager'));
  for (const query of invalid) {
    const transactions = '/warehouses/KHO-A/reports/stock-transactions';
    for (const path of [reportA, reportA + '/export', transactions, transactions + '/export']) {
      assert.equal((await checkInvalid(path + query, undefined, 400)).code, 'INVALID_REPORT_FILTER');
    }
  }
  await first.close();
  at = '2026-12-01T01:00:00.000Z';
  const restored = await open();
  const manager = restored.client(await login(restored, 'manager'));
  await manager('/receipts/F11-NHAP/post', { requestId: 'f11-nhap', at: '2000-01-01T00:00:00.000Z' });
  await verify(restored);
});

test('F11 đọc mốc audit cũ và báo rõ bút toán cũ thiếu mốc, giữ báo cáo toàn lịch sử', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'htmart-f11-legacy-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const tepNhatKy = join(temp, 'poc.sqlite');
  const journal = moNhatKy(tepNhatKy, () => {});
  for (const sku of ['00001', '00002', '00003']) {
    journal.ghi('/skus', { sku, barcodes: [sku] });
    journal.ghi('/receipts', { id: sku, warehouseId: 'KHO-A', lines: [{ sku, quantity: 1 }] });
    journal.ghi(`/receipts/${sku}/scans`, { requestId: sku, barcode: sku });
    journal.ghi(`/receipts/${sku}/submit`, {});
  }
  journal.ghi('/receipts/00001/post', { requestId: '00001', at: '2026-11-27T00:00:00.000Z' });
  journal.ghi('@authorized', {
    path: '/receipts/00002/post', body: { requestId: '00002', at: '2000-01-01T00:00:00.000Z' },
    audit: { at: '2026-11-27T00:00:00.000Z' },
  });
  journal.dong();
  const raw = await moMayChu(t, { tepNhatKy, gioMayChu: () => new Date('2026-11-27T00:00:00.000Z') });
  await raw.client()('/receipts/00003/post', { requestId: '00003', at: '2000-01-01T00:00:00.000Z' });
  await raw.close();

  const { records, nhanThongTin } = await taoTaiKhoanThu();
  const secured = await moMayChu(t, { tepNhatKy, taiKhoan: taoSoTaiKhoan(records) });
  const { token } = await secured.client()('/auth/login', nhanThongTin.find(user => user.role === 'manager'));
  const manager = secured.client(token);
  const path = '/warehouses/KHO-A/reports/stock-movements';
  const period = '?fromDate=2026-11-27&toDate=2026-11-27';
  assert.deepEqual((await manager(path)).rows.map(({ sku, closing }) => [sku, closing]), [['00001', 1], ['00002', 1], ['00003', 1]]);
  assert.deepEqual(await manager(path + period, undefined, 422), {
    code: 'REPORT_POSTING_TIME_UNKNOWN', details: { sku: '00001' },
  });
  assert.equal((await manager(path + '/export' + period, undefined, 422)).code, 'REPORT_POSTING_TIME_UNKNOWN');
  const transactions = '/warehouses/KHO-A/reports/stock-transactions';
  assert.deepEqual((await manager(transactions)).rows.map(({ sku, postedAt }) => [sku, postedAt]), [
    ['00001', null], ['00002', '2026-11-27T00:00:00.000Z'], ['00003', '2026-11-27T00:00:00.000Z'],
  ]);
  assert.equal((await manager(transactions + period, undefined, 422)).code, 'REPORT_POSTING_TIME_UNKNOWN');
  assert.equal((await manager(transactions + '/export' + period, undefined, 422)).code, 'REPORT_POSTING_TIME_UNKNOWN');
  assert.equal((await manager(transactions + period + '&sku=00002')).rows[0].quantity, 1);
  for (const sku of ['00002', '00003']) {
    const { rows } = await manager(path + period + '&sku=' + sku);
    assert.equal(rows[0].inbound, 1);
    assert.equal(rows[0].closing, 1);
  }

  const adminToken = (await secured.client()('/auth/login', nhanThongTin.find(user => user.role === 'admin'))).token;
  const admin = secured.client(adminToken);
  await admin('/skus', { sku: '-00004', barcodes: ['00004'] }, 201);
  await admin('/receipts', { id: '-00004', warehouseId: 'KHO-A', lines: [{ sku: '-00004', quantity: 1 }] }, 201);
  await admin('/receipts/-00004/scans', { requestId: 'legacy-scan', barcode: '00004' });
  await admin('/receipts/-00004/submit', {});
  await admin('/receipts/-00004/post', { requestId: 'legacy-post' });
  const filtered = await admin(transactions + '?sku=-00004');
  assert.equal(filtered.rows[0].sku, '-00004');
  assert.equal(filtered.rows[0].receiptId, '-00004');
  const download = await fetch(secured.base + transactions + '/export?sku=-00004', {
    headers: { Authorization: 'Bearer ' + adminToken },
  });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('cache-control'), 'no-store');
  assert.match(await download.text(), /,inbound,'-00004,1,,'-00004,,,,\r\n$/);
});

test('20 tài khoản đổi ca cùng lúc, giới hạn lỗi của một tài khoản tách khỏi người khác', async () => {
  const { records, nhanThongTin } = await taoTaiKhoanThu();
  const { password } = nhanThongTin.find(user => user.id === records[0].id);
  const group = Array.from({ length: 20 }, (_, i) => ({ ...records[0], id: 'shift-' + i }));
  let clock = 0;
  const auth = taoSoTaiKhoan(group, () => clock);
  const sessions = await Promise.all(group.map(({ id }) => auth.dangNhap({ id, password })));
  for (const [i, session] of sessions.entries()) assert.equal(auth.xacThuc('Bearer ' + session.token).id, group[i].id);
  for (let i = 0; i < 12; i++) await assert.rejects(auth.dangNhap({ id: group[0].id, password: 'sai' }), { status: 401 });
  await assert.rejects(auth.dangNhap({ id: group[0].id, password }), { status: 429 });
  assert.equal((await auth.dangNhap({ id: group[1].id, password })).account.id, group[1].id);
  clock += 60_001;
  assert.equal((await auth.dangNhap({ id: group[0].id, password })).account.id, group[0].id);
});

test('phân trang tồn kho và nhật ký giữ phạm vi, tổng, số thứ tự và mã gửi lại qua khởi động', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-paging-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { records, nhanThongTin } = await taoTaiKhoanThu();
  const open = () => moMayChu(t, { tepNhatKy: join(dir, 'db'), taiKhoan: taoSoTaiKhoan(records) });
  const login = async (s, id) => s.client((await s.client()('/auth/login', nhanThongTin.find(u => u.id === id))).token);
  let server = await open();
  let admin = await login(server, 'admin-thu');
  for (const n of [1, 2, 3]) {
    const sku = 'M' + n, id = 'PX' + n, path = '/receipts/' + id;
    await admin('/skus', { sku, barcodes: [sku] }, 201);
    await admin('/receipts', { id, warehouseId: 'KHO-A', lines: [{ sku, quantity: 1 }] }, 201);
    for (let i = 0; i < 2; i++) await admin(path + '/scans', { requestId: 'shared', barcode: sku });
    await admin(path + '/submit', {});
    await admin(path + '/post', { requestId: 'post-' + id });
  }
  async function check() {
    const stock = '/warehouses/KHO-A/stock?limit=1&balancePage=2&movementPage=2&sku=m';
    const page = await admin(stock);
    assert.deepEqual(page.balances, [{ sku: 'M2', quantity: 1 }]);
    assert.deepEqual(page.movements, [{ sku: 'M2', quantity: 1, receiptId: 'PX2', entryNo: 2 }]);
    assert.deepEqual(page.totals, { skus: 3, units: '3', movements: 3, allMovements: 3 });
    const filtered = await admin('/warehouses/KHO-A/stock?limit=1&ref=px3');
    assert.equal(filtered.movements[0].entryNo, 3);
    assert.deepEqual(filtered.totals, { skus: 3, units: '3', movements: 1, allMovements: 3 });
    const audit = '/audit-log?requestId=shared&receiptId=PX2&limit=1';
    const newest = await admin(audit);
    assert.equal(newest.entries[0].requestKind, 'retry');
    const older = await admin(audit + '&before=' + newest.nextBefore);
    assert.equal(older.entries[0].requestKind, 'first');
    assert.equal(older.nextBefore, null);
    assert.equal((await admin('/audit-log?requestId=shared')).entries.filter(e => e.requestKind === 'first').length, 3);
    const viewer = await login(server, 'xem-b');
    await viewer(stock, undefined, 403);
    await viewer(audit, undefined, 403);
    const future = await admin('/audit-log?receiptId=PX2&fromDate=2100-01-01');
    assert.deepEqual(future, { entries: [], nextBefore: null });
    await admin('/audit-log?fromDate=2026-12-04&toDate=2026-12-03', undefined, 400);
    await admin('/audit-log?before=-1', undefined, 400);
    await admin('/warehouses/KHO-A/stock?limit=9000', undefined, 400);
  }
  await check();
  await server.close();
  server = await open();
  admin = await login(server, 'admin-thu');
  await check();
});
