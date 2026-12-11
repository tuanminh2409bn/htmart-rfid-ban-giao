import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { taoSoNhapKho } from './nhap-kho.mjs';
import { moNhatKy } from './nhat-ky-nhap-kho.mjs';
import { moSoPos } from './pos-p32.mjs';

const scope = { source: 'POS-MAU', storeId: 'CUA-HANG-MAU' };
const lineA = { orderId: '000301', lineId: '00001', posItemId: '000901' };
const lineB = { ...lineA, posItemId: '000902' };
const catalogLinks = [{ externalSkuId: '000052', sku: '00042' }];
const saleLinks = [{ localItemId: 'P32-A', ...lineA }, { localItemId: 'P32-B', ...lineB }];
const options = { ...scope, freshnessMs: 300000, catalogLinks, saleLinks };
const payment = {
  ...scope, ...lineA, kind: 'payment', eventId: 'MAU-2', version: 2,
  asOf: '2026-12-01T10:01:00+07:00', rawStatus: 'captured',
};
const catalog = { ...scope, kind: 'catalog', eventId: 'CAT-1', version: 1,
  externalSkuId: '000052', name: 'Hàng mẫu', barcode: '000012' };
const at = '2026-12-01T10:03:00+07:00';

async function dbMau(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-p32-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'pos.sqlite');
}

test('P32 chỉ gắn thanh toán cho đúng cá thể trên dòng có hai món cùng SKU', () => {
  const pos = moSoPos(options);
  assert.equal(pos.nhan(catalog), 'applied');
  assert.equal(pos.traDanhMuc('000052').sku, '00042');
  assert.equal(pos.traDanhMuc('000052').snapshot.barcode, '000012');
  assert.equal(pos.nhan(payment), 'applied');
  assert.equal(pos.traThanhToan('P32-A', at).status, 'paid');
  assert.equal(pos.traThanhToan('P32-B', at).reason, 'missing');
  assert.equal(pos.traThanhToan('P32-C', at).reason, 'unlinked');
  assert.equal(pos.nhan({ ...payment, ...lineB, eventId: 'MAU-B', version: 1, rawStatus: 'pending' }), 'applied');
  assert.equal(pos.traThanhToan('P32-B', at).status, 'unpaid');
  assert.equal(pos.traThanhToan('P32-A', at).status, 'paid');
  pos.dong();
});

test('P32 giữ phiên bản danh mục, bảo toàn ánh xạ SKU và chặn trường ngoài phạm vi', () => {
  const pos = moSoPos(options);
  const newer = { ...catalog, eventId: 'CAT-2', version: 2, name: 'Tên từ POS' };
  assert.equal(pos.nhan(newer), 'applied');
  assert.equal(pos.nhan(catalog), 'older');
  assert.equal(pos.nhan(newer), 'duplicate');
  assert.throws(() => pos.nhan({ ...newer, sku: '99999' }), { message: 'INVALID_POS_EVENT' });
  assert.throws(() => pos.nhan({ ...newer, balances: [99] }), { message: 'INVALID_POS_EVENT' });
  const view = pos.traDanhMuc('000052');
  assert.deepEqual(view, { sku: '00042', status: 'current', snapshot: newer });
  view.snapshot.name = 'Sửa từ bên gọi';
  assert.equal(pos.traDanhMuc('000052').snapshot.name, 'Tên từ POS');
  assert.equal(pos.nhan({ ...newer, eventId: 'CAT-X', name: 'Khác' }), 'conflict');
  assert.equal(pos.traDanhMuc('000052').status, 'conflict');
  assert.equal(pos.nhan({ ...newer, eventId: 'CAT-3', version: 3 }), 'applied');
  assert.equal(pos.traDanhMuc('000052').status, 'current');
  pos.dong();
});

test('P32 chặn nguồn/cửa hàng sai và sự kiện sai định dạng trước khi nhận', () => {
  const pos = moSoPos(options);
  assert.throws(() => pos.nhan({ ...payment, source: 'POS-KHAC' }), { message: 'POS_SCOPE_MISMATCH' });
  assert.throws(() => pos.nhan({ ...payment, storeId: 'CUA-HANG-KHAC' }), { message: 'POS_SCOPE_MISMATCH' });
  assert.throws(() => pos.nhan({ ...payment, version: 0 }), { message: 'INVALID_POS_VERSION' });
  assert.throws(() => pos.nhan({ ...payment, asOf: '2026-02-29T10:00:00+07:00' }), { message: 'INVALID_POS_TIME' });
  assert.throws(() => pos.nhan({ ...payment, asOf: '2026-12-01T10:00:00' }), { message: 'INVALID_POS_TIME' });
  assert.throws(() => pos.nhan({ ...payment, posItemId: 901 }), { message: 'INVALID_ID' });
  assert.equal(pos.traThanhToan('P32-A', at).reason, 'missing');
  assert.equal(pos.nhan(payment), 'applied');
  assert.equal(pos.nhan({ ...payment, asOf: '2026-12-01T03:01:00Z' }), 'duplicate');
  pos.dong();
});

test('P32 khóa cả hai đối tượng khi một mã sự kiện xuất hiện ở hai món', () => {
  const pos = moSoPos(options);
  pos.nhan(payment);
  assert.equal(pos.nhan({ ...payment, ...lineB }), 'conflict');
  assert.equal(pos.traThanhToan('P32-A', at).reason, 'conflict');
  assert.equal(pos.traThanhToan('P32-B', at).reason, 'conflict');
  assert.equal(pos.nhan({ ...payment, ...lineB, eventId: 'MAU-B-1', version: 1 }), 'applied');
  assert.equal(pos.traThanhToan('P32-B', at).reason, 'conflict');
  assert.equal(pos.nhan({ ...payment, ...lineB, eventId: 'MAU-B-3', version: 3 }), 'applied');
  assert.equal(pos.traThanhToan('P32-B', at).status, 'paid');
  assert.equal(pos.traThanhToan('P32-A', at).reason, 'conflict');
  pos.dong();
});

test('P32 từ chối ánh xạ một mã bán sang hai cá thể hoặc một cá thể sang hai dòng', () => {
  assert.throws(() => moSoPos({ ...options, saleLinks: [saleLinks[0], { localItemId: 'P32-B', ...lineA }] }),
    { message: 'POS_LINK_CONFLICT' });
  assert.throws(() => moSoPos({ ...options, saleLinks: [saleLinks[0], { localItemId: 'P32-A', ...lineB }] }),
    { message: 'POS_LINK_CONFLICT' });
});

test('P32 khôi phục hỗn hợp danh mục, sự kiện đến trước ánh xạ và hủy đến trước paid', async (t) => {
  const tepNhatKy = await dbMau(t);
  const pos = moSoPos({ ...options, saleLinks: [], tepNhatKy });
  pos.nhan(catalog);
  const voided = { ...payment, eventId: 'MAU-3', version: 3, rawStatus: 'voided' };
  pos.nhan(voided);
  assert.equal(pos.nhan(payment), 'older');
  pos.dong();
  assert.throws(() => moSoPos({ ...options, tepNhatKy, storeId: 'CUA-HANG-KHAC' }), /Không khôi phục được/);
  const reopened = moSoPos({ ...options, tepNhatKy });
  try {
    assert.equal(reopened.nhan(payment), 'duplicate');
    assert.equal(reopened.nhan(voided), 'duplicate');
    assert.equal(reopened.traThanhToan('P32-A', at).reason, 'voided');
    assert.equal(reopened.traThanhToan('P32-B', at).reason, 'missing');
    assert.equal(reopened.traDanhMuc('000052').snapshot.name, catalog.name);
  } finally {
    reopened.dong();
  }
});

test('P32 giữ paid đã ghi khi tiến trình chết trước ACK rồi POS gửi lại', async (t) => {
  const tepNhatKy = await dbMau(t);
  const module = new URL('./pos-p32.mjs', import.meta.url);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { moSoPos } from ${JSON.stringify(module.href)};
    const pos = moSoPos(${JSON.stringify({ ...options, tepNhatKy })});
    pos.nhan(${JSON.stringify(payment)});
    process.kill(process.pid, 'SIGKILL');
  `], { timeout: 5000, encoding: 'utf8' });
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  assert.equal(child.stdout, '');
  const pos = moSoPos({ ...options, tepNhatKy });
  try {
    assert.equal(pos.nhan(payment), 'duplicate');
    assert.equal(pos.traThanhToan('P32-A', at).status, 'paid');
    assert.equal(pos.traThanhToan('P32-A', '2026-12-01T10:06:01+07:00').reason, 'stale');
  } finally {
    pos.dong();
  }
});

test('P32 từ chối mở nhật ký kho có sẵn', async (t) => {
  const tepNhatKy = await dbMau(t);
  const warehouse = moNhatKy(tepNhatKy, () => {});
  warehouse.ghi('/skus', { sku: '00042', barcodes: ['000012'] });
  warehouse.dong();
  assert.throws(() => moSoPos({ ...options, tepNhatKy }), /Không khôi phục được/);
  const records = [];
  const reopened = moNhatKy(tepNhatKy, (path) => records.push(path));
  reopened.dong();
  assert.deepEqual(records, ['/skus']);
});

test('P32 chạy công cụ diễn tập hai lần với các cá thể cùng SKU và sổ kho mẫu', async (t) => {
  const tepNhatKy = await dbMau(t);
  const soKho = taoSoNhapKho();
  soKho.taoSku({ sku: '00042', barcodes: ['000012'] });
  const items = [
    soKho.taoItem({ id: 'P32-A', sku: '00042', barcode: '000101', epc: '0000000000000000000000A1' }),
    soKho.taoItem({ id: 'P32-B', sku: '00042', barcode: '000102', epc: '0000000000000000000000A2' }),
  ];
  const receiptId = 'PN-P32-MAU';
  soKho.taoPhieu({
    id: receiptId, warehouseId: 'KHO-A', lines: [{ sku: '00042', quantity: 2, itemIds: items.map(item => item.id) }],
  });
  for (const { id, barcode } of items) soKho.quet(receiptId, { requestId: id, barcode });
  soKho.guiDuyet(receiptId);
  const posted = soKho.chot(receiptId, { requestId: 'CHOT-P32' });

  const cli = fileURLToPath(new URL('./pos-p32-thu.mjs', import.meta.url));
  const run = () => {
    const execution = spawnSync(process.execPath, [cli, tepNhatKy], { encoding: 'utf8', timeout: 5000 });
    assert.equal(execution.status, 0, execution.stderr);
    return JSON.parse(execution.stdout);
  };
  const first = run();
  const replay = run();
  assert.deepEqual(first.outcomes.map(row => row.outcome),
    ['applied', 'older', 'applied', 'applied', 'older', 'applied', 'duplicate']);
  assert.deepEqual(replay.outcomes.map(row => row.outcome), Array(7).fill('duplicate'));
  assert.deepEqual(replay.catalog, first.catalog);
  assert.deepEqual(replay.payments, first.payments);
  assert.deepEqual(first.payments.map(({ itemId, status, reason }) => [itemId, status, reason]), [
    [items[0].id, 'paid', 'captured'], [items[1].id, 'unknown', 'refunded'],
    ['P32-C', 'unpaid', 'pending'], ['P32-D', 'unknown', 'unlinked'],
  ]);
  assert.deepEqual(soKho.xemTon('KHO-A'), {
    balances: [{ sku: '00042', quantity: 2 }],
    movements: [{ receiptId, sku: '00042', quantity: 2 }],
  });
  assert.deepEqual(soKho.xemPhieu(receiptId), posted);
});
