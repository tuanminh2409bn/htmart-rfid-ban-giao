import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALERTS_PER_PAGE,
  canAcknowledgeStockAlert,
  canSetStockAlertRule,
  filterStockAlerts,
  formatAlertDateTimeVi,
  getLatestAcknowledgement,
  paginateItems,
  pruneResolvedAlertAckRetries,
  readAlertRetryState,
  savePendingAlertAckRetry,
  savePendingAlertRuleRetry,
  STOCK_ALERT_STATUS_META,
  summarizeStockAlerts,
  validateAcknowledgeStockAlertInput,
  validateSetStockAlertRuleInput,
} from '../src/lib/alerts.ts';
import { ApiError, formatApiError, isRetryableApiError } from '../src/lib/errors.ts';
import type { StorageLike } from '../src/lib/receipts.ts';
import type { StockAlert } from '../src/lib/types.ts';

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

function makeAlert(overrides: Partial<StockAlert> & { id: string }): StockAlert {
  return {
    sku: 'SKU-THU-U12',
    quantity: 1,
    threshold: 1,
    status: 'open',
    history: [
      {
        type: 'opened',
        at: '2026-11-30T17:00:00.000Z',
        quantity: 1,
        threshold: 1,
      },
    ],
    ...overrides,
  };
}

test('P31 phân quyền đặt ngưỡng và xác nhận theo vai trò và nhãn trạng thái tiếng Việt', () => {
  assert.equal(canSetStockAlertRule('admin'), true);
  assert.equal(canSetStockAlertRule('manager'), true);
  assert.equal(canSetStockAlertRule('operator'), false);
  assert.equal(canSetStockAlertRule('viewer'), false);

  assert.equal(canAcknowledgeStockAlert('admin'), true);
  assert.equal(canAcknowledgeStockAlert('manager'), true);
  assert.equal(canAcknowledgeStockAlert('operator'), true);
  assert.equal(canAcknowledgeStockAlert('viewer'), false);

  assert.equal(STOCK_ALERT_STATUS_META.open.label, 'Đang mở');
  assert.equal(STOCK_ALERT_STATUS_META.acknowledged.label, 'Đã xác nhận');
  assert.equal(STOCK_ALERT_STATUS_META.recovered.label, 'Đã phục hồi');
});

test('P31 kiểm tra đầu vào đặt ngưỡng và xác nhận cảnh báo theo hợp đồng backend', () => {
  // Valid leading-zero SKU and threshold = 0
  const ruleZero = validateSetStockAlertRuleInput({
    sku: ' 00042 ',
    thresholdText: '0',
    requestId: 'NGUONG-1',
  });
  assert.equal(ruleZero.ok, true);
  if (ruleZero.ok) {
    assert.deepEqual(ruleZero.payload, { sku: '00042', threshold: 0, requestId: 'NGUONG-1' });
  }

  // Reject negative, decimal, empty, unsafe integer, invalid SKU
  assert.equal(
    validateSetStockAlertRuleInput({ sku: 'SKU-1', thresholdText: '-1', requestId: 'NGUONG-2' }).ok,
    false,
  );
  assert.equal(
    validateSetStockAlertRuleInput({ sku: 'SKU-1', thresholdText: '1.5', requestId: 'NGUONG-3' }).ok,
    false,
  );
  assert.equal(
    validateSetStockAlertRuleInput({ sku: 'SKU-1', thresholdText: '', requestId: 'NGUONG-4' }).ok,
    false,
  );
  assert.equal(
    validateSetStockAlertRuleInput({
      sku: 'SKU-1',
      thresholdText: '9007199254740992',
      requestId: 'NGUONG-5',
    }).ok,
    false,
  );
  assert.equal(
    validateSetStockAlertRuleInput({ sku: 'SKU có dấu', thresholdText: '5', requestId: 'NGUONG-6' }).ok,
    false,
  );

  // Valid single-line note up to 256 characters
  const ackOk = validateAcknowledgeStockAlertInput({
    alertId: 'LOW-2',
    note: '  Kho đang bổ sung hàng  ',
    requestId: 'XACNHAN-1',
  });
  assert.equal(ackOk.ok, true);
  if (ackOk.ok) {
    assert.deepEqual(ackOk.payload, {
      alertId: 'LOW-2',
      requestId: 'XACNHAN-1',
      note: 'Kho đang bổ sung hàng',
    });
  }

  // Reject blank, multiline, control characters, > 256 characters
  assert.equal(
    validateAcknowledgeStockAlertInput({ alertId: 'LOW-2', note: '   ', requestId: 'XACNHAN-2' }).ok,
    false,
  );
  assert.equal(
    validateAcknowledgeStockAlertInput({
      alertId: 'LOW-2',
      note: 'Dòng 1\nDòng 2',
      requestId: 'XACNHAN-3',
    }).ok,
    false,
  );
  assert.equal(
    validateAcknowledgeStockAlertInput({
      alertId: 'LOW-2',
      note: 'Có\ttab',
      requestId: 'XACNHAN-4',
    }).ok,
    false,
  );
  assert.equal(
    validateAcknowledgeStockAlertInput({
      alertId: 'LOW-2',
      note: 'a'.repeat(257),
      requestId: 'XACNHAN-5',
    }).ok,
    false,
  );
});

test('P31 định dạng thời điểm lịch sử theo giờ Việt Nam (UTC+7)', () => {
  // 2026-11-30T17:05:09.000Z in UTC+7 is 00:05:09 on 01/12/2026
  const formatted = formatAlertDateTimeVi('2026-11-30T17:05:09.000Z');
  assert.match(formatted, /00:05:09/);
  assert.match(formatted, /01\/12\/2026/);
  assert.equal(formatAlertDateTimeVi('khong-hop-le'), 'khong-hop-le');
});

test('P31 giữ nguyên requestId và nội dung thử lại tách biệt theo tài khoản và kho', () => {
  const storage = createMemoryStorage();

  savePendingAlertRuleRetry(storage, 'duyet-a', 'KHO-A', {
    sku: 'SKU-THU-U12',
    threshold: 3,
    requestId: 'NGUONG-RETRY-1',
  });
  savePendingAlertAckRetry(storage, 'nv-a', 'KHO-A', 'LOW-2', {
    alertId: 'LOW-2',
    requestId: 'XACNHAN-RETRY-1',
    note: 'Đã đặt bổ sung hàng',
  });

  // Scoped strictly to actorId + warehouseId
  assert.deepEqual(readAlertRetryState(storage, 'duyet-a', 'KHO-A')?.pendingRule, {
    sku: 'SKU-THU-U12',
    threshold: 3,
    requestId: 'NGUONG-RETRY-1',
  });
  assert.equal(readAlertRetryState(storage, 'duyet-a', 'KHO-B'), null);
  assert.equal(readAlertRetryState(storage, 'nv-a', 'KHO-B'), null);
  assert.deepEqual(readAlertRetryState(storage, 'nv-a', 'KHO-A')?.pendingAcks?.['LOW-2'], {
    alertId: 'LOW-2',
    requestId: 'XACNHAN-RETRY-1',
    note: 'Đã đặt bổ sung hàng',
  });

  // Prune pending acks whose alerts are no longer open
  const { remaining, resolvedAlertIds } = pruneResolvedAlertAckRetries(
    {
      'LOW-2': { alertId: 'LOW-2', requestId: 'XACNHAN-RETRY-1', note: 'Đã đặt bổ sung hàng' },
      'LOW-3': { alertId: 'LOW-3', requestId: 'XACNHAN-RETRY-2', note: 'Đang theo dõi' },
    },
    [
      makeAlert({ id: 'LOW-3', status: 'open' }),
      makeAlert({ id: 'LOW-2', status: 'acknowledged' }),
    ],
  );
  assert.deepEqual(resolvedAlertIds, ['LOW-2']);
  assert.deepEqual(Object.keys(remaining), ['LOW-3']);

  // Clear persisted retry state cleanly
  savePendingAlertRuleRetry(storage, 'duyet-a', 'KHO-A', null);
  assert.equal(readAlertRetryState(storage, 'duyet-a', 'KHO-A'), null);
});

test('P31 lọc, tổng hợp, lấy xác nhận mới nhất và phân trang danh sách dài', () => {
  const alerts: StockAlert[] = Array.from({ length: 25 }, (_, index) => {
    const id = `LOW-${25 - index}`;
    const status = index % 3 === 0 ? 'open' : index % 3 === 1 ? 'acknowledged' : 'recovered';
    return makeAlert({
      id,
      sku: index < 5 ? '00042' : 'SKU-THU-U12',
      status,
      history:
        status === 'open'
          ? [{ type: 'opened', at: '2026-12-01T01:00:00.000Z', quantity: 1, threshold: 2 }]
          : [
              { type: 'opened', at: '2026-12-01T01:00:00.000Z', quantity: 1, threshold: 2 },
              {
                type: 'acknowledged',
                at: '2026-12-01T02:00:00.000Z',
                quantity: 1,
                threshold: 2,
                actorId: 'nv-a',
                note: `Ghi chú ${id}`,
              },
            ],
    });
  });

  const summary = summarizeStockAlerts(alerts);
  assert.deepEqual(summary, { total: 25, open: 9, acknowledged: 8, recovered: 8 });

  const filtered = filterStockAlerts(alerts, { status: 'open', query: '00042' });
  assert.deepEqual(
    filtered.map((item) => item.id),
    ['LOW-25', 'LOW-22'],
  );

  assert.equal(getLatestAcknowledgement(alerts[0]), null);
  assert.equal(getLatestAcknowledgement(alerts[1])?.actorId, 'nv-a');
  assert.equal(getLatestAcknowledgement(alerts[1])?.note, 'Ghi chú LOW-24');

  const page1 = paginateItems(alerts, 1, ALERTS_PER_PAGE);
  assert.equal(page1.page, 1);
  assert.equal(page1.pageCount, 3);
  assert.equal(page1.items.length, 10);
  assert.equal(page1.startIndex, 0);
  assert.equal(page1.endIndex, 10);

  const page3 = paginateItems(alerts, 99, ALERTS_PER_PAGE);
  assert.equal(page3.page, 3);
  assert.equal(page3.items.length, 5);
  assert.equal(page3.startIndex, 20);
  assert.equal(page3.endIndex, 25);
});

test('P31 thông báo lỗi tiếng Việt và nhận diện lỗi có thể thử lại', () => {
  const err502 = new ApiError({ status: 502, code: 'HTTP_502' });
  assert.equal(isRetryableApiError(err502), true);
  assert.match(formatApiError(err502, 'alerts'), /Tải lại danh sách cảnh báo trước khi thử lại/);
  assert.doesNotMatch(formatApiError(err502, 'alerts'), /HTTP|502/);

  const err403 = new ApiError({ status: 403, code: 'FORBIDDEN' });
  assert.equal(isRetryableApiError(err403), false);
  assert.match(formatApiError(err403, 'alerts'), /không có quyền/i);

  const err409NotOpen = new ApiError({ status: 409, code: 'STOCK_ALERT_NOT_OPEN' });
  assert.equal(isRetryableApiError(err409NotOpen), false);
  assert.match(formatApiError(err409NotOpen, 'alerts'), /đã được xác nhận hoặc tồn đã phục hồi/i);

  const err422Sku = new ApiError({ status: 422, code: 'UNKNOWN_SKU' });
  assert.match(formatApiError(err422Sku, 'alerts'), /chưa có trong danh mục/i);

  const err400Note = new ApiError({ status: 400, code: 'INVALID_STOCK_ALERT_NOTE' });
  assert.match(formatApiError(err400Note, 'alerts'), /1 đến 256 ký tự/);
});
