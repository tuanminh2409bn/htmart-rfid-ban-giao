import assert from 'node:assert/strict';
import test from 'node:test';
import { htmartApi } from '../src/lib/api.ts';
import { formatSignedQuantity } from '../src/lib/dependencies.ts';
import { ApiError, formatApiError } from '../src/lib/errors.ts';
import {
  buildStockMovementFilters,
  buildStockMovementReportKey,
  formatReportDateVi,
  normalizeReportSkuFilter,
  summarizeStockMovementRows,
  validateReportDateRange,
} from '../src/lib/report.ts';

const reportPath = '/api/backend/warehouses/KHO-A/reports/stock-movements';

test('F11 đọc và tải báo cáo cùng kho, giữ nguyên số 0 đầu của SKU', async (t) => {
  const report = {
    warehouseId: 'KHO-A',
    rows: [{ sku: '00042', opening: 100, inbound: 25, outbound: 40, transferIn: 0, transferOut: 30, adjustment: 0, closing: 55 }],
  };
  const csv = 'KHO-A,00042,100,25,40,0,30,0,55\r\n';
  const controller = new AbortController();
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    requests.push(path);
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer token-thu');
    assert.equal(options.cache, 'no-store');
    if (path.includes('/export')) {
      assert.equal(options.signal, controller.signal);
      assert.match(new Headers(options.headers).get('accept') ?? '', /text\/csv/);
      return new Response(csv, { headers: { 'Content-Disposition': 'attachment; filename="stock-movements-KHO-A.csv"' } });
    }
    return Response.json(report);
  });

  assert.deepEqual(await htmartApi.getStockMovementReport('token-thu', 'KHO-A'), report);
  assert.deepEqual(await htmartApi.getStockMovementReport('token-thu', 'KHO-A', { sku: '00042' }), report);
  assert.deepEqual(await htmartApi.exportStockMovementReportCsv('token-thu', 'KHO-A', {
    sku: '00042', signal: controller.signal,
  }), { csv, filename: 'stock-movements-KHO-A.csv' });
  const filters = { sku: '00042', fromDate: '2026-11-27', toDate: '2026-11-28', signal: controller.signal };
  assert.deepEqual(await htmartApi.getStockMovementReport('token-thu', 'KHO-A', filters), report);
  assert.deepEqual(await htmartApi.exportStockMovementReportCsv('token-thu', 'KHO-A', filters), {
    csv, filename: 'stock-movements-KHO-A.csv',
  });
  const query = '?sku=00042&fromDate=2026-11-27&toDate=2026-11-28';
  assert.deepEqual(requests, [reportPath, reportPath + '?sku=00042', reportPath + '/export?sku=00042',
    reportPath + query, reportPath + '/export' + query,
  ]);
});

test('F11 giữ phiên khi ngoài quyền kho, chỉ báo hết phiên khi nhận 401', async (t) => {
  let unauthorized = 0;
  const onUnauthorized = () => { unauthorized++; };
  t.mock.method(globalThis, 'fetch', async (path: string) => path.endsWith('/export')
    ? Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 })
    : Response.json({ code: 'FORBIDDEN' }, { status: 403 }));

  await assert.rejects(htmartApi.getStockMovementReport('token-thu', 'KHO-A', { onUnauthorized }), {
    code: 'FORBIDDEN', status: 403,
  });
  assert.equal(unauthorized, 0);
  await assert.rejects(htmartApi.exportStockMovementReportCsv('token-thu', 'KHO-A', { onUnauthorized }), {
    code: 'AUTH_REQUIRED', status: 401,
  });
  assert.equal(unauthorized, 1);
});

test('F11 chuẩn hóa bộ lọc SKU giữ số 0 đầu, tổng hợp dòng và giữ dấu điều chỉnh', () => {
  assert.equal(normalizeReportSkuFilter(''), undefined);
  assert.equal(normalizeReportSkuFilter('   '), undefined);
  assert.equal(normalizeReportSkuFilter(' 00042 '), '00042');
  assert.equal(normalizeReportSkuFilter('00043'), '00043');

  const totals = summarizeStockMovementRows([
    { sku: '00042', opening: 100, inbound: 25, outbound: 40, transferIn: 0, transferOut: 30, adjustment: -1, closing: 54 },
    { sku: '00043', opening: 7, inbound: 0, outbound: 0, transferIn: 0, transferOut: 0, adjustment: 2, closing: 9 },
  ]);
  assert.deepEqual(totals, {
    opening: 107n,
    inbound: 25n,
    outbound: 40n,
    transferIn: 0n,
    transferOut: 30n,
    adjustment: 1n,
    closing: 63n,
  });

  assert.equal(formatSignedQuantity(0), '0');
  assert.equal(formatSignedQuantity(2), '+2');
  assert.equal(formatSignedQuantity(-1), '−1');
  assert.equal(formatSignedQuantity(-1n), '−1');
});

test('F11 cộng chính xác số lượng hợp lệ của nhiều SKU vượt giới hạn số nguyên an toàn', () => {
  const limit = Number.MAX_SAFE_INTEGER;
  const totals = summarizeStockMovementRows([
    { sku: 'A', opening: limit, inbound: 0, outbound: 0, transferIn: 0, transferOut: 0, adjustment: 0, closing: limit },
    { sku: 'B', opening: 2, inbound: 0, outbound: 0, transferIn: 0, transferOut: 0, adjustment: 0, closing: 2 },
  ]);
  assert.equal(String(totals.closing), '9007199254740993');
});

test('F11 kiểm tra bộ lọc ngày, bỏ cả hai ngày khi xem toàn bộ lịch sử và tính khóa theo kho/SKU/kỳ', () => {
  assert.deepEqual(validateReportDateRange('', ''), { ok: true });
  assert.deepEqual(validateReportDateRange('   ', '   '), { ok: true });

  const missingTo = validateReportDateRange('2026-11-27', '');
  assert.equal(missingTo.ok, false);
  assert.equal(missingTo.field, 'toDate');

  const missingFrom = validateReportDateRange('', '2026-11-27');
  assert.equal(missingFrom.ok, false);
  assert.equal(missingFrom.field, 'fromDate');

  const reversed = validateReportDateRange('2026-11-28', '2026-11-27');
  assert.equal(reversed.ok, false);
  assert.equal(reversed.field, 'fromDate');

  const invalidLeap = validateReportDateRange('2026-02-29', '2026-03-01');
  assert.equal(invalidLeap.ok, false);
  assert.equal(invalidLeap.field, 'fromDate');

  const invalidYearZero = validateReportDateRange('0000-01-01', '2026-11-27');
  assert.equal(invalidYearZero.ok, false);

  assert.deepEqual(validateReportDateRange('2026-11-27', '2026-11-27'), {
    ok: true,
    fromDate: '2026-11-27',
    toDate: '2026-11-27',
  });
  assert.deepEqual(validateReportDateRange('2026-11-27', '2026-11-28'), {
    ok: true,
    fromDate: '2026-11-27',
    toDate: '2026-11-28',
  });

  const allHistoryWithSku = buildStockMovementFilters(' 00042 ');
  assert.deepEqual(allHistoryWithSku, { sku: '00042' });
  assert.equal('fromDate' in allHistoryWithSku, false);
  assert.equal('toDate' in allHistoryWithSku, false);

  const periodOnly = buildStockMovementFilters('   ', '2026-11-27', '2026-11-28');
  assert.deepEqual(periodOnly, { fromDate: '2026-11-27', toDate: '2026-11-28' });
  assert.equal('sku' in periodOnly, false);

  const keyAllA = buildStockMovementReportKey('KHO-A', { sku: '00042' });
  const keyDay27A = buildStockMovementReportKey('KHO-A', {
    sku: '00042',
    fromDate: '2026-11-27',
    toDate: '2026-11-27',
  });
  const keyDay28A = buildStockMovementReportKey('KHO-A', {
    sku: '00042',
    fromDate: '2026-11-28',
    toDate: '2026-11-28',
  });
  const keyDay27B = buildStockMovementReportKey('KHO-B', {
    sku: '00042',
    fromDate: '2026-11-27',
    toDate: '2026-11-27',
  });
  assert.equal(new Set([keyAllA, keyDay27A, keyDay28A, keyDay27B]).size, 4);

  assert.equal(formatReportDateVi('2026-11-27'), '27/11/2026');
  assert.match(
    formatApiError(new ApiError({ status: 422, code: 'REPORT_POSTING_TIME_UNKNOWN' }), 'general'),
    /xóa bộ lọc ngày/i,
  );
});
