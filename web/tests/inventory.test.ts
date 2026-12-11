import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearInventoryRetryField,
  collectInventoryReconciliationWarehouses,
  getAdjustableInventoryItemIds,
  parseObservationLines,
  readInventoryRetryState,
  validateCreateInventoryCountInput,
  validateInventoryObservationInput,
  validatePostInventoryCountInput,
  writeInventoryRetryState,
} from '../src/lib/inventory.ts';
import type { StorageLike } from '../src/lib/receipts.ts';
import type { InventoryCountDetail } from '../src/lib/types.ts';

test('U10 kiểm tra đầu vào mở phiên, quan sát barcode/EPC giữ số 0 đầu và chốt điều chỉnh', () => {
  assert.equal(validateCreateInventoryCountInput({ id: 'KK-A-01', warehouseId: 'KHO-A' }).ok, true);
  assert.equal(validateCreateInventoryCountInput({ id: 'ma co dau cach', warehouseId: 'KHO-A' }).ok, false);
  assert.equal(validateCreateInventoryCountInput({ id: 'KK-A-01', warehouseId: '' }).ok, false);

  assert.deepEqual(parseObservationLines('000101\r\n\nDEVONE-L1-07\n'), ['000101', 'DEVONE-L1-07']);

  const obsOk = validateInventoryObservationInput({
    requestId: 'KKQ-1',
    barcodes: ['000101', 'BARCODE-LA'],
    epcs: ['4445564f4e452d4c312d3037'],
  });
  assert.equal(obsOk.ok, true);
  if (obsOk.ok) {
    assert.deepEqual(obsOk.payload, {
      requestId: 'KKQ-1',
      barcodes: ['000101', 'BARCODE-LA'],
      epcs: ['4445564F4E452D4C312D3037'],
    });
  }

  // Empty observation and odd-length hex EPC rejected
  assert.equal(
    validateInventoryObservationInput({ requestId: 'KKQ-2', barcodes: [], epcs: [] }).ok,
    false,
  );
  assert.equal(
    validateInventoryObservationInput({ requestId: 'KKQ-3', barcodes: [], epcs: ['ABC'] }).ok,
    false,
  );

  // Post adjustment validation: allows empty list (close without stock changes), rejects matched/unknown items
  const allowed = new Set(['THIEU-U10', 'DEVONE-L1-06', 'DEVONE-L1-09']);
  const postEmpty = validatePostInventoryCountInput({
    requestId: 'KKC-1',
    reason: '  Đóng phiên không điều chỉnh  ',
    adjustItemIds: [],
    allowedItemIds: allowed,
  });
  assert.equal(postEmpty.ok, true);
  if (postEmpty.ok) {
    assert.equal(postEmpty.payload.reason, 'Đóng phiên không điều chỉnh');
    assert.deepEqual(postEmpty.payload.adjustItemIds, []);
  }

  assert.equal(
    validatePostInventoryCountInput({
      requestId: 'KKC-2',
      reason: '   ',
      adjustItemIds: ['THIEU-U10'],
      allowedItemIds: allowed,
    }).ok,
    false,
  );
  assert.equal(
    validatePostInventoryCountInput({
      requestId: 'KKC-3',
      reason: 'Sai cá thể khớp',
      adjustItemIds: ['DEVONE-L1-07'],
      allowedItemIds: allowed,
    }).ok,
    false,
  );
});

test('U10 lưu giữ lựa chọn điều chỉnh, lý do và mã yêu cầu qua thử lại theo tài khoản và mã phiên', () => {
  const backing = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => { backing.set(key, value); },
    removeItem: (key) => { backing.delete(key); },
  };

  writeInventoryRetryState(storage, {
    version: 1,
    actorId: 'duyet-ab',
    countId: 'kk-01',
    warehouseId: 'KHO-A',
    pendingObservation: { requestId: 'KKQ-01', barcodes: ['000101'], epcs: ['DEAD'] },
    pendingPost: {
      requestId: 'KKC-01',
      reason: 'Đối chiếu cá thể lệch U10',
      adjustItemIds: ['DEVONE-L1-06', 'DEVONE-L1-09', 'THIEU-U10'],
    },
  });

  const restored = readInventoryRetryState(storage, 'duyet-ab', 'kk-01');
  assert.deepEqual(restored?.pendingObservation, {
    requestId: 'KKQ-01',
    barcodes: ['000101'],
    epcs: ['DEAD'],
  });
  assert.deepEqual(restored?.pendingPost, {
    requestId: 'KKC-01',
    reason: 'Đối chiếu cá thể lệch U10',
    adjustItemIds: ['DEVONE-L1-06', 'DEVONE-L1-09', 'THIEU-U10'],
  });
  assert.equal(readInventoryRetryState(storage, 'duyet-a', 'kk-01'), null);

  clearInventoryRetryField(storage, 'duyet-ab', 'kk-01', 'pendingObservation');
  assert.equal(readInventoryRetryState(storage, 'duyet-ab', 'kk-01')?.pendingObservation, undefined);
  assert.equal(readInventoryRetryState(storage, 'duyet-ab', 'kk-01')?.pendingPost?.requestId, 'KKC-01');

  clearInventoryRetryField(storage, 'duyet-ab', 'kk-01', 'pendingPost');
  assert.equal(readInventoryRetryState(storage, 'duyet-ab', 'kk-01'), null);
});

test('U10 gom danh sách cá thể điều chỉnh hợp lệ và các kho liên quan cần đối chiếu', () => {
  const detail: InventoryCountDetail = {
    id: 'kk-01',
    warehouseId: 'KHO-A',
    status: 'posted',
    expectedCount: 2,
    observedCount: 3,
    matched: ['DEVONE-L1-07'],
    missing: ['THIEU-U10'],
    extra: ['DEVONE-L1-06'],
    misplaced: [{ itemId: 'DEVONE-L1-09', warehouseId: 'KHO-B' }],
    unknown: { barcodes: ['BARCODE-LA'], epcs: ['DEAD'] },
    approval: {
      requestId: 'KKC-01',
      reason: 'Chốt lệch',
      actorId: 'duyet-ab',
      at: '2026-11-30T03:00:00.000Z',
      adjustments: [
        { itemId: 'DEVONE-L1-06', fromWarehouseId: null, toWarehouseId: 'KHO-A' },
        { itemId: 'DEVONE-L1-09', fromWarehouseId: 'KHO-B', toWarehouseId: 'KHO-A' },
        { itemId: 'THIEU-U10', fromWarehouseId: 'KHO-A', toWarehouseId: null },
      ],
    },
  };

  assert.deepEqual([...getAdjustableInventoryItemIds(detail)].sort(), [
    'DEVONE-L1-06',
    'DEVONE-L1-09',
    'THIEU-U10',
  ]);
  assert.deepEqual(collectInventoryReconciliationWarehouses(detail), ['KHO-A', 'KHO-B']);
});
