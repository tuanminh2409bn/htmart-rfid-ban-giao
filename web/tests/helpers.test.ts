import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeBatchDependencies,
  createAsyncSequenceGuard,
  expandLinesWithDependencies,
  findMissingDependencies,
  isValidIdentifier,
  MAX_API_BODY_BYTES,
  measureJsonPayloadBytes,
  partitionBatchRows,
} from '../src/lib/dependencies.ts';
import { ApiError, extractConflictErrors, formatApiError, formatRowError } from '../src/lib/errors.ts';
import type { ApprovalConflictItem, CatalogImportRow } from '../src/lib/types.ts';

const f01SampleRows: CatalogImportRow[] = [
  {
    line: 2,
    values: {
      type: 'sku',
      sku: '00042',
      barcode: '000420',
      itemId: '',
      epc: '',
      quantity: '',
      name: 'Thùng, mẫu "A"',
      unit: 'thùng',
      group: 'THU',
    },
  },
  {
    line: 3,
    values: {
      type: 'barcode',
      sku: '00042',
      barcode: '000421',
      itemId: '',
      epc: '',
      quantity: '',
      name: '',
      unit: '',
      group: '',
    },
  },
  {
    line: 4,
    values: {
      type: 'opening',
      sku: '00042',
      barcode: '',
      itemId: '',
      epc: '',
      quantity: '3',
      name: '',
      unit: '',
      group: '',
    },
  },
  {
    line: 5,
    values: {
      type: 'barcode',
      sku: '00042',
      barcode: '000421',
      itemId: '',
      epc: '',
      quantity: '',
      name: '',
      unit: '',
      group: '',
    },
    error: { code: 'BARCODE_IN_USE', details: { firstLine: 3 } },
  },
];

test('phân tích phụ thuộc giữa dòng tồn đầu kỳ, mã vạch và dòng danh mục SKU', () => {
  const deps = analyzeBatchDependencies(f01SampleRows);
  assert.deepEqual(deps.get(2)?.dependsOn, []);
  assert.deepEqual(deps.get(2)?.dependedBy, [3, 4]);
  assert.deepEqual(deps.get(3)?.dependsOn, [{ line: 2, kind: 'sku', code: '00042' }]);
  assert.deepEqual(deps.get(4)?.dependsOn, [{ line: 2, kind: 'sku', code: '00042' }]);
  assert.deepEqual(deps.get(5)?.dependsOn, []);

  const missing = findMissingDependencies(f01SampleRows, new Set([4]));
  assert.equal(missing.length, 1);
  assert.equal(missing[0].line, 4);
  assert.deepEqual(missing[0].missing, [{ line: 2, kind: 'sku', code: '00042' }]);

  const expanded = expandLinesWithDependencies(f01SampleRows, [4]);
  assert.deepEqual([...expanded].sort((a, b) => a - b), [2, 4]);
});

test('phân tích phụ thuộc cho dòng tồn đầu kỳ theo cá thể RFID', () => {
  const rows: CatalogImportRow[] = [
    {
      line: 2,
      values: {
        type: 'sku',
        sku: '00042',
        barcode: '000001',
        itemId: '',
        epc: '',
        quantity: '',
        name: 'Bộ quà',
        unit: 'hộp',
        group: 'THU',
      },
    },
    {
      line: 3,
      values: {
        type: 'item',
        sku: '00042',
        barcode: '000101',
        itemId: '00007',
        epc: '0000000000000000000000ab',
        quantity: '',
        name: '',
        unit: '',
        group: '',
      },
    },
    {
      line: 4,
      values: {
        type: 'opening',
        sku: '00042',
        barcode: '',
        itemId: '00007',
        epc: '',
        quantity: '1',
        name: '',
        unit: '',
        group: '',
      },
    },
  ];
  const expanded = expandLinesWithDependencies(rows, [4]);
  assert.deepEqual([...expanded].sort((a, b) => a - b), [2, 3, 4]);
});

test('dùng chung tập lỗi khi có 1 lỗi CSV và 3 xung đột duyệt: đếm đúng 4 lỗi và loại khỏi Hợp lệ', () => {
  const conflicts = new Map<number, ApprovalConflictItem>([
    [2, { line: 2, code: 'SKU_IN_USE' }],
    [3, { line: 3, code: 'BARCODE_IN_USE' }],
    [4, { line: 4, code: 'OPENING_WOULD_CHANGE_EXISTING_STOCK' }],
  ]);

  const partitioned = partitionBatchRows(f01SampleRows, conflicts);
  assert.equal(partitioned.errorRows.length, 4);
  assert.deepEqual(
    partitioned.errorRows.map((r) => r.line),
    [2, 3, 4, 5],
  );
  assert.equal(partitioned.validRows.length, 0);
  assert.equal(partitioned.selectableLines.size, 0);

  // Partial conflict keeps unaffected valid lines selectable while excluding conflicted ones.
  const partial = partitionBatchRows(
    f01SampleRows,
    new Map<number, ApprovalConflictItem>([[3, { line: 3, code: 'BARCODE_IN_USE' }]]),
  );
  assert.deepEqual(
    partial.errorRows.map((r) => r.line),
    [3, 5],
  );
  assert.deepEqual(
    partial.validRows.map((r) => r.line),
    [2, 4],
  );
  assert.equal(partial.selectableLines.has(3), false);
  assert.equal(partial.selectableLines.has(2), true);
  assert.equal(partial.selectableLines.has(4), true);
});

test('chọn tệp liên tiếp chỉ áp dụng kết quả của lần chọn mới nhất', () => {
  const guard = createAsyncSequenceGuard();
  const firstRead = guard.next();
  const secondRead = guard.next();

  assert.equal(guard.isCurrent(firstRead), false);
  assert.equal(guard.isCurrent(secondRead), true);

  guard.invalidate();
  assert.equal(guard.isCurrent(secondRead), false);
});

test('ánh xạ thông báo lỗi tiếng Việt, kiểm tra mã 64 ký tự và giới hạn 16 KiB', () => {
  assert.match(formatRowError('BARCODE_IN_USE', { firstLine: 3 }), /dòng 3/);
  assert.match(formatApiError(new ApiError({ status: 413, code: 'BODY_TOO_LARGE' }), 'import'), /16 KiB/);
  assert.match(formatApiError(new ApiError({ status: 401, code: 'AUTH_REQUIRED' })), /hết hạn/);
  assert.match(formatApiError(new ApiError({ status: 403, code: 'FORBIDDEN' })), /không có quyền/);
  assert.match(
    formatApiError(new ApiError({ status: 502, code: 'BACKEND_UNREACHABLE', isNetworkError: true })),
    /Kiểm tra mạng rồi thử lại/,
  );

  const conflict = new ApiError({
    status: 409,
    code: 'CATALOG_IMPORT_CONFLICT',
    details: { errors: [{ line: 4, code: 'UNKNOWN_SKU' }] },
  });
  assert.equal(extractConflictErrors(conflict).get(4)?.code, 'UNKNOWN_SKU');

  const id64 = 'F01_LO_NHAP_DANH_MUC_VA_TON_DAU_KY_KHO_A_KIEM_THU_64_KY_TU_00001';
  assert.equal(id64.length, 64);
  assert.equal(isValidIdentifier(id64), true);
  assert.equal(isValidIdentifier(`${id64}X`), false);
  assert.equal(isValidIdentifier('lo co dau cach'), false);
  assert.equal(
    measureJsonPayloadBytes({ id: 'A', warehouseId: 'KHO-A', csv: 'x'.repeat(MAX_API_BODY_BYTES) }) >
      MAX_API_BODY_BYTES,
    true,
  );
});
