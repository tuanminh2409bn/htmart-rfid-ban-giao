import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, formatApiError } from '../src/lib/errors.ts';
import type { StorageLike } from '../src/lib/receipts.ts';
import {
  buildTagAlertKey,
  calculateTagAlertPageCount,
  canAcknowledgeTagAlert,
  formatTagAlertDateTimeVi,
  formatTagAlertDirection,
  formatTagAlertId,
  formatTagAlertReason,
  formatTagAlertSource,
  getLatestTagAlertAck,
  readTagAlertAckRetries,
  reconcileTagAlertRetriesWithRows,
  TAG_ALERT_STATUS_META,
  validateAcknowledgeTagAlertInput,
  validateTagAlertNote,
  writeTagAlertAckRetries,
} from '../src/lib/tag-alerts.ts';
import type { TagAlert } from '../src/lib/types.ts';

test('Số cảnh báo trên màn hình giữ nguyên mã dùng để đối chiếu trong kho', () => {
  assert.equal(formatTagAlertId('P33-104'), '#104');
  assert.equal(formatTagAlertId('P33-KHO-01'), 'P33-KHO-01');
  assert.equal(formatTagAlertId('CUA-0007'), 'CUA-0007');
});

function createMemoryStorage(): StorageLike {
  const backing = new Map<string, string>();
  return {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => {
      backing.set(key, value);
    },
    removeItem: (key) => {
      backing.delete(key);
    },
  };
}

function makeTagAlert(overrides: Partial<TagAlert> = {}): TagAlert {
  return {
    id: 'P33-1',
    source: 'simulation',
    kind: 'tag',
    decision: 'alert',
    status: 'open',
    reason: 'unknownTag',
    evidence: {
      warehouseId: 'KHO-A',
      pointId: 'CUA-KHO-A',
      readerId: 'DOC-THU',
      zoneId: 'VUNG-THU',
      eventId: 'EVT-01',
      epc: '0000000000000000000000AA',
      direction: 'unknown',
      at: '2026-12-05T02:30:00.000Z',
      itemId: null,
      sku: null,
      tagStatus: null,
      itemWarehouseId: null,
      pos: null,
    },
    history: [{ type: 'opened', at: '2026-12-05T02:30:00.000Z' }],
    ...overrides,
  };
}

test('tag-alerts labels, roles, Vietnam timezone formatting, and pagination count', () => {
  assert.equal(canAcknowledgeTagAlert('operator'), true);
  assert.equal(canAcknowledgeTagAlert('manager'), true);
  assert.equal(canAcknowledgeTagAlert('admin'), true);
  assert.equal(canAcknowledgeTagAlert('viewer'), false);

  assert.equal(TAG_ALERT_STATUS_META.open.label, 'Đang mở');
  assert.equal(TAG_ALERT_STATUS_META.acknowledged.label, 'Đã xác nhận');

  assert.equal(formatTagAlertReason('unknownTag').label, 'Tem lạ');
  assert.equal(formatTagAlertReason('tagPendingVerification').label, 'Tem chờ xác minh');
  assert.equal(formatTagAlertReason('tagReplaced').label, 'Tem đã thay');
  assert.equal(formatTagAlertReason('tagWrongWarehouse').label, 'Tem sai kho');

  assert.equal(formatTagAlertDirection('unknown'), 'Chưa xác định chiều');
  assert.equal(formatTagAlertDirection('entry'), 'Vào');
  assert.equal(formatTagAlertDirection('exit'), 'Ra');

  assert.equal(formatTagAlertSource('simulation'), 'Mô phỏng');

  // 2026-12-05T02:30:00.000Z -> 09:30:00 05/12/2026 in Asia/Ho_Chi_Minh (UTC+7)
  const formatted = formatTagAlertDateTimeVi('2026-12-05T02:30:00.000Z');
  assert.match(formatted, /09:30:00/);
  assert.match(formatted, /05\/12\/2026/);

  assert.equal(calculateTagAlertPageCount(0, 20), 1);
  assert.equal(calculateTagAlertPageCount(20, 20), 1);
  assert.equal(calculateTagAlertPageCount(21, 20), 2);
});

test('composite keying distinguishes identical alert IDs across different control points', () => {
  const keyPoint1 = buildTagAlertKey('KHO-A', 'CUA-1', 'P33-1');
  const keyPoint2 = buildTagAlertKey('KHO-A', 'CUA-2', 'P33-1');
  const keyOtherWh = buildTagAlertKey('KHO-B', 'CUA-1', 'P33-1');

  assert.notEqual(keyPoint1, keyPoint2);
  assert.notEqual(keyPoint1, keyOtherWh);
});

test('note validation and acknowledge payload validation enforce 1..256 single-line trimmed rule', () => {
  assert.ok(validateTagAlertNote('   ').error);
  assert.ok(validateTagAlertNote('Dòng 1\nDòng 2').error);
  assert.ok(validateTagAlertNote('a'.repeat(257)).error);
  assert.equal(validateTagAlertNote('  Đã kiểm tem tại cửa  ').note, 'Đã kiểm tem tại cửa');

  const validBody = validateAcknowledgeTagAlertInput({
    pointId: 'CUA-KHO-A',
    alertId: 'P33-1',
    requestId: 'P33-ACK-001',
    note: '  Đã đối chiếu tem lạ  ',
  });
  assert.equal(validBody.error, undefined);
  assert.equal(validBody.body?.note, 'Đã đối chiếu tem lạ');
});

test('lost-ACK retry persistence is scoped by actor + warehouse + pointId + alertId and reconciles on reload', () => {
  const storage = createMemoryStorage();
  const key1 = buildTagAlertKey('KHO-A', 'CUA-1', 'P33-1');
  const key2 = buildTagAlertKey('KHO-A', 'CUA-2', 'P33-1');

  writeTagAlertAckRetries(storage, 'nv-a', 'KHO-A', {
    [key1]: {
      actorId: 'nv-a',
      warehouseId: 'KHO-A',
      pointId: 'CUA-1',
      alertId: 'P33-1',
      requestId: 'P33-REQ-1',
      note: 'Đã kiểm tại cửa 1',
      reloadedSinceFailure: false,
      savedAt: '2026-12-05T03:00:00.000Z',
    },
    [key2]: {
      actorId: 'nv-a',
      warehouseId: 'KHO-A',
      pointId: 'CUA-2',
      alertId: 'P33-1',
      requestId: 'P33-REQ-2',
      note: 'Đã kiểm tại cửa 2',
      reloadedSinceFailure: false,
      savedAt: '2026-12-05T03:00:00.000Z',
    },
  });

  // Scoped strictly to actor and warehouse.
  const loaded = readTagAlertAckRetries(storage, 'nv-a', 'KHO-A');
  assert.equal(Object.keys(loaded).length, 2);
  assert.deepEqual(readTagAlertAckRetries(storage, 'nv-a', 'KHO-B'), {});
  assert.deepEqual(readTagAlertAckRetries(storage, 'duyet-a', 'KHO-A'), {});

  // Reload shows CUA-1/P33-1 is now acknowledged while CUA-2/P33-1 is still open.
  const reloadedRows: TagAlert[] = [
    makeTagAlert({
      id: 'P33-1',
      status: 'acknowledged',
      evidence: { ...makeTagAlert().evidence, pointId: 'CUA-1' },
      history: [
        { type: 'opened', at: '2026-12-05T02:30:00.000Z' },
        { type: 'acknowledged', at: '2026-12-05T03:01:00.000Z', actorId: 'nv-a', note: 'Đã kiểm tại cửa 1' },
      ],
    }),
    makeTagAlert({
      id: 'P33-1',
      status: 'open',
      evidence: { ...makeTagAlert().evidence, pointId: 'CUA-2' },
    }),
  ];

  const latestAck = getLatestTagAlertAck(reloadedRows[0]);
  assert.equal(latestAck?.actorId, 'nv-a');
  assert.equal(latestAck?.note, 'Đã kiểm tại cửa 1');

  const { next, resolvedKeys } = reconcileTagAlertRetriesWithRows(loaded, reloadedRows, 'KHO-A', true);
  assert.deepEqual(resolvedKeys, [key1]);
  assert.equal(Object.keys(next).length, 1);
  assert.equal(next[key2].requestId, 'P33-REQ-2');
  assert.equal(next[key2].reloadedSinceFailure, true);

  const partial = reconcileTagAlertRetriesWithRows(loaded, [reloadedRows[0]], 'KHO-A', true);
  assert.deepEqual(partial.resolvedKeys, [key1]);
  assert.equal(partial.next[key2].reloadedSinceFailure, false,
    'A pending alert omitted by the filter or pagination must stay locked');

  assert.match(formatApiError(new ApiError({ status: 502, code: 'UPSTREAM_ERROR' }), 'tag-alerts'), /tải lại báo cáo/i);
  assert.match(formatApiError(new ApiError({ status: 403, code: 'FORBIDDEN' }), 'tag-alerts'), /không có quyền/i);
});
