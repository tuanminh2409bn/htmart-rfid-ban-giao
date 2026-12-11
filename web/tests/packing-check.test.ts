import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSimulatedPackingReadSource,
  PACKING_PREVIEW_SAMPLE,
  parseCustomEpcsText,
  type SimulatedPackingReadScenario,
} from '../src/components/packing/preview/simulatedReadSource.ts';
import { htmartApi } from '../src/lib/api.ts';
import { createAsyncSequenceGuard } from '../src/lib/dependencies.ts';
import { ApiError } from '../src/lib/errors.ts';
import {
  computePackingReceiptFingerprint,
  evaluatePackingConfirmation,
  evaluatePackingReceiptEligibility,
  executePackingReadAndCheck,
  formatPackingError,
  isPackingResultConsistentWithReceipt,
  PackingReadError,
  summarizePackingCheckResult,
  type BoundPackingAttempt,
  type PackingReadSource,
} from '../src/lib/packing-check.ts';
import type { PackingCheckResult, ReceiptDetail } from '../src/lib/types';

const BASE_RECEIPT: ReceiptDetail = {
  id: PACKING_PREVIEW_SAMPLE.receiptId,
  warehouseId: PACKING_PREVIEW_SAMPLE.warehouseId,
  type: 'outbound',
  status: 'draft',
  lines: [
    {
      sku: PACKING_PREVIEW_SAMPLE.sku,
      expected: 1,
      scanned: 0,
      itemIds: [PACKING_PREVIEW_SAMPLE.itemId],
    },
  ],
};

test('Kiểm đơn đóng gói: kiểm tra đủ điều kiện phiếu xuất (đúng kho, nháp/chờ duyệt, đủ cá thể, có quyền)', () => {
  const okDraft = evaluatePackingReceiptEligibility(BASE_RECEIPT, 'KHO-TRUNG', true);
  assert.equal(okDraft.eligible, true);
  assert.equal(okDraft.totalExpectedItems, 1);

  const okPending = evaluatePackingReceiptEligibility(
    { ...BASE_RECEIPT, status: 'pending' },
    'KHO-TRUNG',
    true,
  );
  assert.equal(okPending.eligible, true);

  const wrongWarehouse = evaluatePackingReceiptEligibility(BASE_RECEIPT, 'KHO-KHAC', true);
  assert.equal(wrongWarehouse.eligible, false);
  assert.equal(wrongWarehouse.code, 'WRONG_WAREHOUSE');

  const viewerBlocked = evaluatePackingReceiptEligibility(BASE_RECEIPT, 'KHO-TRUNG', false);
  assert.equal(viewerBlocked.eligible, false);
  assert.equal(viewerBlocked.code, 'FORBIDDEN_ROLE');

  const postedBlocked = evaluatePackingReceiptEligibility(
    { ...BASE_RECEIPT, status: 'posted' },
    'KHO-TRUNG',
    true,
  );
  assert.equal(postedBlocked.eligible, false);
  assert.equal(postedBlocked.code, 'INVALID_STATUS');

  const inboundBlocked = evaluatePackingReceiptEligibility(
    { ...BASE_RECEIPT, type: undefined },
    'KHO-TRUNG',
    true,
  );
  assert.equal(inboundBlocked.eligible, false);
  assert.equal(inboundBlocked.code, 'NOT_OUTBOUND');

  const untrackedBlocked = evaluatePackingReceiptEligibility(
    {
      ...BASE_RECEIPT,
      lines: [{ sku: 'SKU-A', expected: 2, scanned: 0, itemIds: ['CT-IN-QR-A'] }],
    },
    'KHO-TRUNG',
    true,
  );
  assert.equal(untrackedBlocked.eligible, false);
  assert.equal(untrackedBlocked.code, 'UNTRACKED_ITEMS');
  assert.deepEqual(untrackedBlocked.incompleteSkus, ['SKU-A']);
});

test('Ca 1, 2, 3: tổng hợp đủ (trùng tem), thiếu tem và có EPC ngoài phiếu từ PackingCheckResult', async (t) => {
  let scenario: SimulatedPackingReadScenario = 'exact-duplicate';
  const readSource = createSimulatedPackingReadSource({
    getScenario: () => scenario,
    delayMs: 0,
  });

  const sentBodies: string[][] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/backend/receipts/PX-CA-THE/packing-check');
    assert.equal(init.method, 'POST');
    const body = JSON.parse(String(init.body)) as { epcs: string[] };
    sentBodies.push(body.epcs);

    const unique = [...new Set(body.epcs)];
    const hasValid = unique.includes(PACKING_PREVIEW_SAMPLE.validEpc);
    const unexpectedEpcs = unique.filter((epc) => epc !== PACKING_PREVIEW_SAMPLE.validEpc);
    const missingItemIds = hasValid ? [] : [PACKING_PREVIEW_SAMPLE.itemId];

    const result: PackingCheckResult = {
      receiptId: BASE_RECEIPT.id,
      warehouseId: BASE_RECEIPT.warehouseId,
      readCount: unique.length,
      lines: [
        {
          sku: PACKING_PREVIEW_SAMPLE.sku,
          expected: 1,
          matched: hasValid ? 1 : 0,
          missingItemIds,
        },
      ],
      unexpectedEpcs,
      ready: missingItemIds.length === 0 && unexpectedEpcs.length === 0,
    };
    return Response.json(result, { status: 200 });
  });

  const eligibility = evaluatePackingReceiptEligibility(BASE_RECEIPT, 'KHO-TRUNG', true);

  // Ca 1: Đủ và trùng tem (2× cùng EPC hợp lệ -> readCount 1, khớp 1/1, ready true)
  const attempt1 = await executePackingReadAndCheck({
    token: 'phien-thu',
    warehouseId: 'KHO-TRUNG',
    receipt: BASE_RECEIPT,
    attemptId: 'LUOT-1',
    signal: new AbortController().signal,
    readSource,
    checkPacking: htmartApi.checkPacking,
  });
  assert.deepEqual(sentBodies[0], [PACKING_PREVIEW_SAMPLE.validEpc, PACKING_PREVIEW_SAMPLE.validEpc]);
  const summary1 = summarizePackingCheckResult(attempt1.result);
  assert.equal(summary1.readCount, 1);
  assert.equal(summary1.totalExpected, 1);
  assert.equal(summary1.totalMatched, 1);
  assert.equal(summary1.totalMissing, 0);
  assert.equal(summary1.unexpectedCount, 0);
  assert.equal(summary1.verdict, 'ready');
  assert.equal(
    evaluatePackingConfirmation({
      receipt: BASE_RECEIPT,
      selectedWarehouseId: 'KHO-TRUNG',
      eligibility,
      attempt: attempt1,
      hasFollowupReadError: false,
      busy: false,
    }).canConfirm,
    true,
  );

  // Ca 2: Thiếu tem (danh sách EPC rỗng -> thiếu CT-IN-QR-A, khóa xác nhận)
  scenario = 'missing';
  const attempt2 = await executePackingReadAndCheck({
    token: 'phien-thu',
    warehouseId: 'KHO-TRUNG',
    receipt: BASE_RECEIPT,
    attemptId: 'LUOT-2',
    signal: new AbortController().signal,
    readSource,
    checkPacking: htmartApi.checkPacking,
  });
  assert.deepEqual(sentBodies[1], []);
  const summary2 = summarizePackingCheckResult(attempt2.result);
  assert.equal(summary2.totalMissing, 1);
  assert.deepEqual(attempt2.result.lines[0].missingItemIds, ['CT-IN-QR-A']);
  assert.equal(summary2.verdict, 'missing');
  assert.match(summary2.guidance, /Bổ sung 1 cá thể còn thiếu rồi đọc lại/);
  assert.equal(
    evaluatePackingConfirmation({
      receipt: BASE_RECEIPT,
      selectedWarehouseId: 'KHO-TRUNG',
      eligibility,
      attempt: attempt2,
      hasFollowupReadError: false,
      busy: false,
    }).canConfirm,
    false,
  );

  // Ca 3: Có EPC ngoài phiếu (EPC hợp lệ + 234567890123456789012345 -> khớp 1/1, 1 EPC ngoài phiếu, khóa xác nhận)
  scenario = 'unexpected';
  const attempt3 = await executePackingReadAndCheck({
    token: 'phien-thu',
    warehouseId: 'KHO-TRUNG',
    receipt: BASE_RECEIPT,
    attemptId: 'LUOT-3',
    signal: new AbortController().signal,
    readSource,
    checkPacking: htmartApi.checkPacking,
  });
  const summary3 = summarizePackingCheckResult(attempt3.result);
  assert.equal(summary3.readCount, 2);
  assert.equal(summary3.totalMatched, 1);
  assert.equal(summary3.totalMissing, 0);
  assert.equal(summary3.unexpectedCount, 1);
  assert.deepEqual(attempt3.result.unexpectedEpcs, ['234567890123456789012345']);
  assert.equal(summary3.verdict, 'unexpected');
  assert.match(summary3.guidance, /Lấy 1 tem ngoài phiếu ra khỏi vùng đọc rồi đọc lại/);
  assert.equal(
    evaluatePackingConfirmation({
      receipt: BASE_RECEIPT,
      selectedWarehouseId: 'KHO-TRUNG',
      eligibility,
      attempt: attempt3,
      hasFollowupReadError: false,
      busy: false,
    }).canConfirm,
    false,
  );
});

test('Ca 4: đổi phiếu khi đang đọc hủy lượt cũ và bỏ phản hồi đến muộn của phiếu A', async () => {
  const receiptB: ReceiptDetail = { ...BASE_RECEIPT, id: 'PX-CA-THE-B' };
  const seqGuard = createAsyncSequenceGuard();
  let activeReceiptId = BASE_RECEIPT.id;
  const deferredA: { resolve?: (value: PackingCheckResult) => void } = {};

  const ignoreAbortSource: PackingReadSource = {
    id: 'late-source',
    mode: 'simulation',
    label: 'Nguồn trả chậm',
    hardwareConnected: false,
    hardwareStatusText: 'Chưa kết nối',
    async readEpcs() {
      return { epcs: [PACKING_PREVIEW_SAMPLE.validEpc], source: 'simulation', completed: true };
    },
  };

  const controllerA = new AbortController();
  const seqA = seqGuard.next();
  const promiseA = executePackingReadAndCheck({
    token: 'phien-thu',
    warehouseId: 'KHO-TRUNG',
    receipt: BASE_RECEIPT,
    attemptId: 'LUOT-A',
    signal: controllerA.signal,
    readSource: ignoreAbortSource,
    checkPacking: () =>
      new Promise<PackingCheckResult>((resolve) => {
        deferredA.resolve = resolve;
      }),
  });

  // Đổi sang phiếu B khi lượt của phiếu A chưa xong
  activeReceiptId = receiptB.id;
  seqGuard.invalidate();
  controllerA.abort();

  // Phản hồi của phiếu A về muộn sau khi phiếu B đã mở
  deferredA.resolve?.({
    receiptId: BASE_RECEIPT.id,
    warehouseId: 'KHO-TRUNG',
    readCount: 1,
    lines: [{ sku: 'SKU-A', expected: 1, matched: 1, missingItemIds: [] }],
    unexpectedEpcs: [],
    ready: true,
  });

  await assert.rejects(promiseA, (error: unknown) => error instanceof DOMException && error.name === 'AbortError');
  assert.equal(seqGuard.isCurrent(seqA), false);

  // Ngay cả nếu không abort, khóa theo mã phiếu vẫn chặn gán nhầm kết quả phiếu A sang phiếu B
  const staleAttemptFromA: BoundPackingAttempt = {
    attemptId: 'LUOT-A',
    warehouseId: 'KHO-TRUNG',
    receiptId: BASE_RECEIPT.id,
    receiptFingerprint: computePackingReceiptFingerprint(BASE_RECEIPT),
    source: 'simulation',
    sourceLabel: 'Mô phỏng',
    checkedAt: '2026-12-08T10:00:00.000Z',
    result: {
      receiptId: BASE_RECEIPT.id,
      warehouseId: 'KHO-TRUNG',
      readCount: 1,
      lines: [{ sku: 'SKU-A', expected: 1, matched: 1, missingItemIds: [] }],
      unexpectedEpcs: [],
      ready: true,
    },
  };
  assert.equal(activeReceiptId, 'PX-CA-THE-B');
  const checkOnB = evaluatePackingConfirmation({
    receipt: receiptB,
    selectedWarehouseId: 'KHO-TRUNG',
    eligibility: evaluatePackingReceiptEligibility(receiptB, 'KHO-TRUNG', true),
    attempt: staleAttemptFromA,
    hasFollowupReadError: false,
    busy: false,
  });
  assert.equal(checkOnB.canConfirm, false);
  assert.equal(checkOnB.reason, 'RECEIPT_CHANGED');
});

test('Ca 5: đổi kho, đổi trạng thái, đổi danh sách cá thể hoặc lượt đọc sau bị lỗi đều làm hết quyền xác nhận', () => {
  const cleanAttempt: BoundPackingAttempt = {
    attemptId: 'LUOT-OK',
    warehouseId: 'KHO-TRUNG',
    receiptId: 'PX-CA-THE',
    receiptFingerprint: computePackingReceiptFingerprint(BASE_RECEIPT),
    source: 'simulation',
    sourceLabel: 'Mô phỏng',
    checkedAt: '2026-12-08T10:00:00.000Z',
    result: {
      receiptId: 'PX-CA-THE',
      warehouseId: 'KHO-TRUNG',
      readCount: 1,
      lines: [{ sku: 'SKU-A', expected: 1, matched: 1, missingItemIds: [] }],
      unexpectedEpcs: [],
      ready: true,
    },
  };
  const okEligibility = evaluatePackingReceiptEligibility(BASE_RECEIPT, 'KHO-TRUNG', true);
  assert.equal(isPackingResultConsistentWithReceipt(cleanAttempt.result, BASE_RECEIPT), true);

  // 1. Đổi kho
  const afterWarehouseSwitch = evaluatePackingConfirmation({
    receipt: BASE_RECEIPT,
    selectedWarehouseId: 'KHO-PHU',
    eligibility: evaluatePackingReceiptEligibility(BASE_RECEIPT, 'KHO-PHU', true),
    attempt: cleanAttempt,
    hasFollowupReadError: false,
    busy: false,
  });
  assert.equal(afterWarehouseSwitch.canConfirm, false);
  assert.equal(afterWarehouseSwitch.isPreviousReference, true);
  assert.equal(afterWarehouseSwitch.reason, 'WAREHOUSE_CHANGED');

  // 2. Làm mới phiếu phát hiện trạng thái đổi (draft -> pending hoặc pending -> posted)
  const mutatedStatusReceipt: ReceiptDetail = { ...BASE_RECEIPT, status: 'pending' };
  const afterStatusChange = evaluatePackingConfirmation({
    receipt: mutatedStatusReceipt,
    selectedWarehouseId: 'KHO-TRUNG',
    eligibility: evaluatePackingReceiptEligibility(mutatedStatusReceipt, 'KHO-TRUNG', true),
    attempt: cleanAttempt,
    hasFollowupReadError: false,
    busy: false,
  });
  assert.equal(afterStatusChange.canConfirm, false);
  assert.equal(afterStatusChange.isPreviousReference, true);
  assert.equal(afterStatusChange.reason, 'RECEIPT_MUTATED');

  // 3. Làm mới phiếu phát hiện danh sách cá thể đổi dù tổng số lượng vẫn là 1
  const mutatedItemsReceipt: ReceiptDetail = {
    ...BASE_RECEIPT,
    lines: [{ sku: 'SKU-A', expected: 1, scanned: 0, itemIds: ['CT-IN-QR-KHAC'] }],
  };
  const afterItemsChange = evaluatePackingConfirmation({
    receipt: mutatedItemsReceipt,
    selectedWarehouseId: 'KHO-TRUNG',
    eligibility: evaluatePackingReceiptEligibility(mutatedItemsReceipt, 'KHO-TRUNG', true),
    attempt: cleanAttempt,
    hasFollowupReadError: false,
    busy: false,
  });
  assert.equal(afterItemsChange.canConfirm, false);
  assert.equal(afterItemsChange.isPreviousReference, true);
  assert.equal(afterItemsChange.reason, 'RECEIPT_MUTATED');

  // 4. Lượt đọc sau bị lỗi / mất mạng -> giữ kết quả cũ làm "Kết quả lượt trước" nhưng khóa xác nhận
  const afterReadError = evaluatePackingConfirmation({
    receipt: BASE_RECEIPT,
    selectedWarehouseId: 'KHO-TRUNG',
    eligibility: okEligibility,
    attempt: cleanAttempt,
    hasFollowupReadError: true,
    busy: false,
  });
  assert.equal(afterReadError.canConfirm, false);
  assert.equal(afterReadError.isPreviousReference, true);
  assert.equal(afterReadError.reason, 'FOLLOWUP_READ_FAILED');

  // 5. Đã đánh dấu hết hiệu lực do đổi kho dù chọn quay lại kho cũ -> vẫn khóa xác nhận
  const invalidatedAttempt: BoundPackingAttempt = {
    ...cleanAttempt,
    invalidatedReason: 'Đã đổi kho làm việc (KHO-TRUNG → KHO-PHU) sau lượt đọc trước.',
  };
  const afterSwitchBack = evaluatePackingConfirmation({
    receipt: BASE_RECEIPT,
    selectedWarehouseId: 'KHO-TRUNG',
    eligibility: okEligibility,
    attempt: invalidatedAttempt,
    hasFollowupReadError: false,
    busy: false,
  });
  assert.equal(afterSwitchBack.canConfirm, false);
  assert.equal(afterSwitchBack.isPreviousReference, true);
});

test('Ca 6: định dạng lỗi 404 chung, 403 thiếu quyền, 409/422/400 nghiệp vụ, mất mạng và lỗi nguồn đọc', () => {
  const err404 = formatPackingError(new ApiError({ status: 404, code: 'RECEIPT_NOT_FOUND' }), 'open');
  assert.equal(err404.message, 'Không tìm thấy hoặc không có quyền mở phiếu này.');

  const err403 = formatPackingError(new ApiError({ status: 403, code: 'FORBIDDEN' }), 'open');
  assert.equal(err403.status, 403);
  assert.match(err403.title, /Thiếu quyền/);

  const err409 = formatPackingError(
    new ApiError({ status: 409, code: 'PACKING_OUTBOUND_REQUIRED' }),
    'read',
  );
  assert.equal(err409.shouldRefreshReceipt, true);
  assert.match(err409.message, /phiếu xuất/);

  const err422 = formatPackingError(
    new ApiError({ status: 422, code: 'PACKING_TRACKED_ITEMS_REQUIRED' }),
    'read',
  );
  assert.equal(err422.shouldRefreshReceipt, true);
  assert.match(err422.message, /cá thể/);

  const err400 = formatPackingError(
    new ApiError({ status: 400, code: 'INVALID_PACKING_EPCS' }),
    'read',
  );
  assert.equal(err400.retryable, true);
  assert.match(err400.message, /EPC/);

  const errNet = formatPackingError(
    new ApiError({ status: 0, code: 'NETWORK_ERROR', isNetworkError: true }),
    'read',
  );
  assert.equal(errNet.retryable, true);

  const errDisconnected = formatPackingError(
    new PackingReadError('READER_DISCONNECTED', 'Chưa nối FX9600', 'Kiểm tra kết nối'),
    'read',
  );
  assert.equal(errDisconnected.code, 'READER_DISCONNECTED');
  assert.equal(errDisconnected.retryable, true);

  assert.deepEqual(
    parseCustomEpcsText(' 000000000000000000000ABC \n\n234567890123456789012345\r\n'),
    ['000000000000000000000ABC', '234567890123456789012345'],
  );
});
