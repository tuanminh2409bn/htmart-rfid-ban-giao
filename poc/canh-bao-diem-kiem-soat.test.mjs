import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { taoDiemKiemSoat } from './canh-bao-diem-kiem-soat.mjs';
import { LoiNhapKho, taoSoNhapKho } from './nhap-kho.mjs';
import { moSoPos } from './pos-p32.mjs';

const point = { pointId: 'DIEM-THU', readerId: 'DAU-DOC-MAU', zoneId: 'VUNG-CUA', warehouseId: 'KHO-A' };
const line = { orderId: '0001', lineId: '0002', posItemId: '0003' };
const scope = { source: 'POS-MAU', storeId: 'CUA-HANG-MAU' };
const epc = '00000000000000000000001A';
const at = '2026-12-01T03:00:00.000Z';
const read = { readerId: point.readerId, zoneId: point.zoneId, epc, direction: 'exit', eventId: 'DOC-1', at };

function setup(t, rawStatus, options = {}) {
  const kho = taoSoNhapKho();
  kho.taoSku({ sku: '00042', barcodes: ['000012'] });
  kho.taoItem({ id: 'MON-A', sku: '00042', epc, barcode: '000101' });
  kho.ghiNhapDanhMuc('DAU-KY-MAU', point.warehouseId, [{ type: 'opening', sku: '00042', itemId: 'MON-A', quantity: 1 }]);
  const pos = moSoPos({ ...scope, saleLinks: [{ localItemId: 'MON-A', ...line }] });
  t.after(() => pos.dong());
  const event = { ...scope, ...line, kind: 'payment', eventId: 'PAY-1', version: 1, asOf: at, rawStatus };
  if (rawStatus) pos.nhan(event);
  const gate = taoDiemKiemSoat({ ...point, traTem: kho.traTrangThaiTem, traThanhToan: pos.traThanhToan, ...options });
  return { gate, kho, pos, event };
}

test('P33 tra P32 cho lượt ra đã xác định, giữ bằng chứng và số dư kho', (t) => {
  const { gate, kho } = setup(t, 'pending');
  const before = kho.xemTon('KHO-A');
  const result = gate.nhan(read);
  assert.equal(result.decision, 'alert');
  assert.equal(result.reason, 'unpaid');
  const [alert] = gate.lietKe();
  assert.equal(alert.id, result.alertId);
  assert.deepEqual(alert.evidence, {
    ...read, pointId: point.pointId, warehouseId: point.warehouseId,
    itemId: 'MON-A', sku: '00042', pos: {
      status: 'unpaid', reason: 'pending', eventId: 'PAY-1', version: 1, asOf: at,
    },
  });
  assert.deepEqual(kho.xemTon('KHO-A'), before);
});

test('P33 chốt từng lượt ra, bỏ đọc lặp và mở lượt mới sau khi quay lại', (t) => {
  const { gate, pos, event } = setup(t, 'pending');
  const first = gate.nhan(read);
  pos.nhan({ ...event, rawStatus: 'captured', eventId: 'PAY-2', version: 2, asOf: '2026-12-01T03:00:01.000Z' });
  assert.deepEqual(gate.nhan({ ...read, epc: epc.toLowerCase() }), first);
  assert.throws(() => gate.nhan({ ...read, direction: 'entry' }), { message: 'IDEMPOTENCY_CONFLICT' });
  const repeated = gate.nhan({ ...read, eventId: 'DOC-2', at: '2026-12-01T03:00:02.000Z' });
  assert.equal(repeated.decision, 'ignored');
  assert.equal(repeated.reason, 'repeat');
  assert.equal(repeated.alertId, first.alertId);
  assert.equal(gate.nhan({ ...read, eventId: 'DOC-3', direction: 'entry', at: '2026-12-01T03:00:03.000Z' }).reason, 'entry');
  assert.equal(gate.nhan({ ...read, eventId: 'DOC-CU', at: '2026-12-01T03:00:01.000Z' }).reason, 'outOfOrder');
  assert.equal(gate.nhan({ ...read, eventId: 'DOC-4', at: '2026-12-01T03:00:04.000Z' }).decision, 'clear');
  assert.equal(gate.lietKe().length, 1);
});

test('P33 bỏ lượt đọc ngoài vùng và tem hợp lệ chưa xác định chiều', (t) => {
  const { gate } = setup(t, 'pending', { traThanhToan: () => assert.fail('Không được tra POS') });
  assert.throws(() => gate.nhan({ ...read, readerId: 'DOC-KHAC' }), { message: 'CONTROL_POINT_WRONG_READER' });
  assert.equal(gate.nhan({ ...read, zoneId: 'VUNG-NGOAI' }).reason, 'outsideZone');
  assert.equal(gate.nhan({ ...read, eventId: 'DOC-2', direction: 'unknown' }).reason, 'directionUnknown');
  assert.deepEqual(gate.lietKe(), []);
});

test('P33 không cập nhật lượt qua khi nhận EPC, chiều hoặc mốc giờ không hợp lệ', (t) => {
  const { gate } = setup(t, 'captured');
  assert.throws(() => gate.nhan(null), { message: 'INVALID_CONTROL_POINT_EVENT' });
  assert.throws(() => gate.nhan({ ...read, epc: 'EPC-LA' }), { message: 'INVALID_EPC' });
  assert.throws(() => gate.nhan({ ...read, direction: 'other' }), { message: 'INVALID_CONTROL_POINT_DIRECTION' });
  assert.throws(() => gate.nhan({ ...read, at: '2026-02-29T03:00:00.000Z' }), { message: 'INVALID_CONTROL_POINT_TIME' });
  assert.equal(gate.nhan(read).decision, 'clear');
  assert.equal(gate.nhan({ ...read, eventId: 'DOC-2', direction: 'entry' }).reason, 'outOfOrder');
});

test('P33 mở lượt mới đúng biên cửa sổ chống lặp', (t) => {
  const { gate } = setup(t, 'pending', { repeatWindowMs: 5000 });
  assert.equal(gate.nhan(read).decision, 'alert');
  assert.equal(gate.nhan({ ...read, eventId: 'DOC-2', at: '2026-12-01T03:00:04.999Z' }).reason, 'repeat');
  assert.equal(gate.nhan({ ...read, eventId: 'DOC-3', at: '2026-12-01T03:00:05.000Z' }).decision, 'alert');
  assert.equal(gate.lietKe().length, 2);
});

test('P33 đưa thiếu, quá hạn, hoàn tiền và mất POS vào yêu cầu kiểm tra', async (t) => {
  await t.test('thiếu dữ liệu', t => {
    const { gate } = setup(t);
    assert.equal(gate.nhan(read).decision, 'review');
    assert.equal(gate.lietKe()[0].evidence.pos.reason, 'missing');
  });
  await t.test('quá hạn', t => {
    const { gate } = setup(t, 'captured');
    assert.equal(gate.nhan({ ...read, at: '2026-12-01T03:05:00.001Z' }).decision, 'review');
    assert.equal(gate.lietKe()[0].evidence.pos.reason, 'stale');
  });
  await t.test('đã hoàn tiền', t => {
    const { gate } = setup(t, 'refunded');
    assert.equal(gate.nhan(read).decision, 'review');
    assert.equal(gate.lietKe()[0].evidence.pos.reason, 'refunded');
  });
  await t.test('P32 ngừng phục vụ', t => {
    const { gate } = setup(t, 'captured', {
      traThanhToan() { throw new LoiNhapKho('POS_STORAGE_UNAVAILABLE', 503); },
    });
    assert.equal(gate.nhan(read).decision, 'review');
    assert.equal(gate.lietKe()[0].evidence.pos.reason, 'unavailable');
  });
});

test('P33 phân biệt tem lạ, tem chưa xác minh và tem cũ đã thay ở trong vùng', (t) => {
  const { gate, kho } = setup(t, 'captured', { traThanhToan: () => assert.fail('F09 không cần tra POS') });
  const nextEpc = '00000000000000000000001B';
  kho.giuChoTemThay('MON-A', { epc: nextEpc, barcode: '000102' });
  assert.equal(gate.nhan({ ...read, epc: nextEpc, direction: 'unknown' }).reason, 'tagPendingVerification');
  kho.xacNhanTem('MON-A');
  assert.equal(gate.nhan({ ...read, eventId: 'DOC-2', direction: 'entry' }).reason, 'tagReplaced');
  assert.equal(gate.nhan({ ...read, eventId: 'DOC-3', epc: '0000000000000000000000FF' }).reason, 'unknownTag');
  assert.deepEqual(gate.lietKe().map(alert => alert.kind), ['tag', 'tag', 'tag']);
  assert.equal(kho.thongTinTemLucQuet(epc), undefined);
  assert.equal(kho.thongTinTemLucQuet(nextEpc).itemId, 'MON-A');
});

test('P33 cảnh báo tem đang hiệu lực nhưng cá thể thuộc kho khác', (t) => {
  const { gate, kho } = setup(t, 'captured', { traThanhToan: () => assert.fail('F09 không cần tra POS') });
  const other = { id: 'MON-B', sku: '00042', epc: '00000000000000000000001B', barcode: '000102' };
  kho.taoItem(other);
  kho.ghiNhapDanhMuc('DAU-KY-MAU-B', 'KHO-B', [{ type: 'opening', sku: other.sku, itemId: other.id, quantity: 1 }]);
  const result = gate.nhan({ ...read, epc: other.epc });
  assert.equal(result.reason, 'tagWrongWarehouse');
  assert.equal(result.evidence.itemWarehouseId, 'KHO-B');
  assert.equal(result.evidence.warehouseId, 'KHO-A');
  assert.equal(result.evidence.tagStatus, 'active');
});

test('P33 xác nhận xử lý có người, lý do và lịch sử, gửi lại giữ đúng kết quả', (t) => {
  const { gate } = setup(t, 'pending');
  const { alertId } = gate.nhan(read);
  const command = { alertId, requestId: 'XL-1', actorId: 'NV-MAU', note: 'Đã kiểm tại quầy', at };
  assert.throws(() => gate.xacNhan({ ...command, note: '' }), { message: 'INVALID_CONTROL_POINT_NOTE' });
  assert.throws(() => gate.xacNhan({ ...command, at: '2026-12-01T02:59:00.000Z' }), { message: 'INVALID_CONTROL_POINT_TIME' });
  const done = gate.xacNhan(command);
  assert.equal(done.status, 'acknowledged');
  assert.deepEqual(done.history, [
    { type: 'opened', at },
    { type: 'acknowledged', at, actorId: 'NV-MAU', note: 'Đã kiểm tại quầy' },
  ]);
  assert.deepEqual(gate.xacNhan(command), done);
  assert.deepEqual(gate.xacNhan({ ...command, at: '2026-12-01T03:00:05.000Z' }), done);
  assert.throws(() => gate.xacNhan({ ...command, note: 'Nội dung khác' }), { message: 'IDEMPOTENCY_CONFLICT' });
  assert.throws(() => gate.xacNhan({ ...command, requestId: 'XL-2' }), { message: 'CONTROL_POINT_ALERT_NOT_OPEN' });
});

test('P33 hai lần chạy kịch bản cho cùng kết quả, bằng chứng và sổ kho', () => {
  const file = fileURLToPath(new URL('./p33-thu.mjs', import.meta.url));
  const run = () => {
    const result = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const report = run();
  assert.equal(run(), report);
  const { decisions, alerts, stock } = JSON.parse(report);
  assert.deepEqual(decisions.map(row => row.reason), [
    'paid', 'paymentUnknown', 'repeat', 'entry', 'outsideZone', 'paymentUnknown',
    'unpaid', 'unknownTag', 'tagPendingVerification', 'paymentUnknown', 'paymentUnknown',
  ]);
  assert.equal(alerts.filter(alert => alert.kind === 'tag').length, 2);
  assert.equal(alerts.filter(alert => alert.status === 'acknowledged').length, 1);
  assert.deepEqual(stock.balances, [{ sku: '00042', quantity: 4 }]);
  assert.equal(stock.movements.length, 1);
});
