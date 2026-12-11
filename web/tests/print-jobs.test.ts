import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, formatApiError } from '../src/lib/errors.ts';
import {
  canOperatePrintJobs,
  canRejectPrintJob,
  canReplacePrintJob,
  doesPayloadMatchStoredJob,
  doesReadbackMatchExpected,
  isPrintJobFastPollStatus,
  isPrintJobLockedToOtherWarehouse,
  isPrintJobPollingStatus,
  isSimulatedPrintTarget,
  PRINT_JOB_STATUS_META,
  readPrintPendingState,
  readRecentSessionPrintJobs,
  requiredReplacementDisposition,
  SIMULATED_PRINTER_ID,
  TEMPLATE_DEVONE_12,
  TEMPLATE_NUMERIC_12,
  upsertRecentSessionPrintJob,
  validateBarcodeForTemplate,
  validateCreatePrintJobInput,
  validateExpectedEpc,
  validateRejectPrintJobInput,
  validateReplacementPrintJobInput,
  writePrintPendingState,
  writeRecentSessionPrintJobs,
} from '../src/lib/print-jobs.ts';
import type { StorageLike } from '../src/lib/receipts.ts';
import type { PrintJob, PrintTarget } from '../src/lib/types.ts';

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

const TARGET_A: PrintTarget = {
  warehouseId: 'KHO-A',
  printerId: SIMULATED_PRINTER_ID,
  templateId: TEMPLATE_NUMERIC_12,
};

function makeJob(overrides: Partial<PrintJob> = {}): PrintJob {
  return {
    id: 'IN-20261205-001',
    warehouseId: 'KHO-A',
    printerId: SIMULATED_PRINTER_ID,
    templateId: TEMPLATE_NUMERIC_12,
    itemId: 'CT-GEMINI-01',
    sku: 'SKU-THU-U12',
    barcode: '000000003142',
    expectedEpc: '000000000000000000000ABC',
    status: 'awaiting_readback',
    ...overrides,
  };
}

test('print-jobs role, status labels, polling, and simulated printer helpers', () => {
  assert.equal(canOperatePrintJobs('operator'), true);
  assert.equal(canOperatePrintJobs('manager'), true);
  assert.equal(canOperatePrintJobs('admin'), true);
  assert.equal(canOperatePrintJobs('viewer'), false);

  assert.equal(isSimulatedPrintTarget('ZT411R-SIM'), true);
  assert.equal(isSimulatedPrintTarget('ZT411R-REAL-01'), false);

  assert.equal(PRINT_JOB_STATUS_META.queued.label, 'Đang chờ');
  assert.equal(PRINT_JOB_STATUS_META.dispatching.label, 'Đang gửi');
  assert.equal(PRINT_JOB_STATUS_META.sending.label, 'Đang gửi');
  assert.equal(PRINT_JOB_STATUS_META.awaiting_readback.label, 'Chờ đọc lại');
  assert.equal(PRINT_JOB_STATUS_META.needs_check.label, 'Cần đối chiếu');
  assert.equal(PRINT_JOB_STATUS_META.not_sent.label, 'Chưa in');
  assert.equal(PRINT_JOB_STATUS_META.voided.label, 'Tem lỗi');
  assert.equal(PRINT_JOB_STATUS_META.rejected.label, 'Tem lỗi');
  assert.equal(PRINT_JOB_STATUS_META.assigned.label, 'Đã gán');

  assert.equal(isPrintJobPollingStatus('queued'), true);
  assert.equal(isPrintJobPollingStatus('dispatching'), true);
  assert.equal(isPrintJobPollingStatus('sending'), true);
  assert.equal(isPrintJobPollingStatus('awaiting_readback'), true);
  assert.equal(isPrintJobPollingStatus('needs_check'), false);
  assert.equal(isPrintJobPollingStatus('assigned'), false);
  assert.equal(isPrintJobPollingStatus('rejected'), false);

  assert.equal(isPrintJobFastPollStatus('sending'), true);
  assert.equal(isPrintJobFastPollStatus('awaiting_readback'), false);
});

test('validateCreatePrintJobInput preserves leading zeros and rejects mismatched warehouse target or invalid barcode/EPC', () => {
  const ok = validateCreatePrintJobInput({
    id: 'IN-GEMINI-01',
    warehouseId: 'KHO-A',
    target: TARGET_A,
    itemId: 'CT-GEMINI-01',
    sku: 'SKU-THU-U12',
    barcode: '000000003142',
    expectedEpc: '000000000000000000000abc',
  });
  assert.equal(ok.error, undefined);
  assert.equal(ok.payload?.barcode, '000000003142');
  assert.equal(ok.payload?.expectedEpc, '000000000000000000000ABC');
  assert.equal(ok.payload?.printerId, 'ZT411R-SIM');
  assert.equal(ok.payload?.templateId, 'ZT411R-203-B12-N12-v1');

  // Warehouse B cannot submit using Warehouse A target.
  const wrongWh = validateCreatePrintJobInput({
    id: 'IN-GEMINI-02',
    warehouseId: 'KHO-B',
    target: TARGET_A,
    itemId: 'CT-GEMINI-01',
    sku: 'SKU-THU-U12',
    barcode: '000000003142',
    expectedEpc: '000000000000000000000ABC',
  });
  assert.ok(wrongWh.error);
  assert.ok(wrongWh.fieldErrors.target);

  // Invalid barcode for ZT411R-203-B12-N12-v1 (must be 12 ASCII digits).
  assert.ok(validateBarcodeForTemplate('3142', TEMPLATE_NUMERIC_12));
  assert.ok(validateBarcodeForTemplate('00000000314A', TEMPLATE_NUMERIC_12));
  assert.equal(validateBarcodeForTemplate('000000003142', TEMPLATE_NUMERIC_12), null);
  assert.equal(validateBarcodeForTemplate('DEVONE-00001', TEMPLATE_DEVONE_12), null);
  assert.ok(validateBarcodeForTemplate('000000003142', TEMPLATE_DEVONE_12));

  // Invalid EPC (must be 24 hex chars).
  assert.ok(validateExpectedEpc('000000000000000000000AB').error);
  assert.ok(validateExpectedEpc('000000000000000000000ABG').error);
  assert.equal(validateExpectedEpc('000000000000000000000abc').normalized, '000000000000000000000ABC');
});

test('warehouse lock, reject rules, replacement dispositions, and readback comparison', () => {
  const awaiting = makeJob({ status: 'awaiting_readback' });
  assert.equal(isPrintJobLockedToOtherWarehouse(awaiting, 'KHO-A'), false);
  assert.equal(isPrintJobLockedToOtherWarehouse(awaiting, 'KHO-B'), true);

  assert.equal(canRejectPrintJob(awaiting, 'KHO-A', 'operator'), true);
  assert.equal(canRejectPrintJob(awaiting, 'KHO-B', 'operator'), false);
  assert.equal(canRejectPrintJob(awaiting, 'KHO-A', 'viewer'), false);
  assert.equal(canRejectPrintJob(makeJob({ status: 'awaiting_readback', replacedByJobId: 'IN-2' }), 'KHO-A', 'operator'), false);
  assert.equal(canRejectPrintJob(makeJob({ status: 'assigned' }), 'KHO-A', 'operator'), false);

  assert.equal(requiredReplacementDisposition('not_sent'), 'not_printed');
  assert.equal(requiredReplacementDisposition('voided'), 'quarantined');
  assert.equal(requiredReplacementDisposition('needs_check'), 'quarantined');
  assert.equal(requiredReplacementDisposition('rejected'), 'quarantined');
  assert.equal(requiredReplacementDisposition('assigned'), 'quarantined');
  assert.equal(requiredReplacementDisposition('awaiting_readback'), null);

  assert.equal(canReplacePrintJob(makeJob({ status: 'rejected' }), 'KHO-A', 'operator'), true);
  assert.equal(canReplacePrintJob(makeJob({ status: 'rejected' }), 'KHO-B', 'operator'), false);
  assert.equal(canReplacePrintJob(makeJob({ status: 'rejected', replacedByJobId: 'IN-THAY' }), 'KHO-A', 'operator'), false);

  const rejectedJob = makeJob({ status: 'rejected' });
  const missingConfirm = validateReplacementPrintJobInput({
    id: 'IN-THAY-01',
    previousJob: rejectedJob,
    target: TARGET_A,
    barcode: '000000003145',
    expectedEpc: '000000000000000000000ABE',
    reason: 'Tem lỗi bị nhòe mã vạch',
    confirmedDisposition: false,
  });
  assert.ok(missingConfirm.error);
  assert.ok(missingConfirm.fieldErrors.confirmation);

  const okReplace = validateReplacementPrintJobInput({
    id: 'IN-THAY-01',
    previousJob: rejectedJob,
    target: TARGET_A,
    barcode: '000000003145',
    expectedEpc: '000000000000000000000abe',
    reason: '  Đã cách ly tem lỗi  ',
    confirmedDisposition: true,
  });
  assert.equal(okReplace.error, undefined);
  assert.equal(okReplace.payload?.oldLabelDisposition, 'quarantined');
  assert.equal(okReplace.payload?.replacesJobId, rejectedJob.id);
  assert.equal(okReplace.payload?.itemId, rejectedJob.itemId);
  assert.equal(okReplace.payload?.sku, rejectedJob.sku);
  assert.equal(okReplace.payload?.reason, 'Đã cách ly tem lỗi');
  assert.equal(okReplace.payload?.expectedEpc, '000000000000000000000ABE');

  const okNotSentReplace = validateReplacementPrintJobInput({
    id: 'IN-THAY-02',
    previousJob: makeJob({ status: 'not_sent' }),
    target: TARGET_A,
    barcode: '000000003146',
    expectedEpc: '000000000000000000000ABF',
    reason: 'Đã đối chiếu nhật ký máy in chưa in tem cũ',
    confirmedDisposition: true,
  });
  assert.equal(okNotSentReplace.payload?.oldLabelDisposition, 'not_printed');

  const rejectOk = validateRejectPrintJobInput('LOAI-1', '  Mã vạch in bị mờ  ');
  assert.equal(rejectOk.body?.reason, 'Mã vạch in bị mờ');
  assert.ok(validateRejectPrintJobInput('LOAI-1', 'Dòng 1\nDòng 2').error);

  const matched = doesReadbackMatchExpected(
    makeJob({
      readback: {
        requestId: 'DOC-1',
        deviceId: 'TC22R',
        decoder: 'CODE128',
        barcode: '000000003142',
        epcs: ['000000000000000000000ABC'],
      },
    }),
  );
  assert.equal(matched.fullyMatched, true);

  const extraEpc = doesReadbackMatchExpected(
    makeJob({
      readback: {
        requestId: 'DOC-2',
        deviceId: 'TC22R',
        decoder: 'CODE128',
        barcode: '000000003142',
        epcs: ['000000000000000000000ABC', '000000000000000000000ABD'],
      },
    }),
  );
  assert.equal(extraEpc.barcodeMatched, true);
  assert.equal(extraEpc.epcMatched, false);
  assert.equal(extraEpc.fullyMatched, false);
});

test('pending retry storage, payload reconciliation, recent session jobs, and print error messages', () => {
  const storage = createMemoryStorage();
  const payload = {
    id: 'IN-RETRY-1',
    warehouseId: 'KHO-A',
    printerId: 'ZT411R-SIM',
    templateId: TEMPLATE_NUMERIC_12,
    itemId: 'CT-GEMINI-01',
    sku: 'SKU-THU-U12',
    barcode: '000000003142',
    expectedEpc: '000000000000000000000ABC',
  };

  assert.equal(doesPayloadMatchStoredJob(payload, makeJob({ id: 'IN-RETRY-1' })), true);
  assert.equal(doesPayloadMatchStoredJob(payload, makeJob({ id: 'IN-RETRY-1', barcode: '000000003143' })), false);

  writePrintPendingState(storage, 'nv-a', 'KHO-A', {
    submission: {
      kind: 'create',
      actorId: 'nv-a',
      warehouseId: 'KHO-A',
      payload,
      checkedNotFound: false,
      savedAt: '2026-12-05T03:00:00.000Z',
    },
    reject: null,
  });

  // Scoped strictly to actor + warehouse.
  assert.equal(readPrintPendingState(storage, 'nv-a', 'KHO-A').submission?.payload.id, 'IN-RETRY-1');
  assert.equal(readPrintPendingState(storage, 'nv-a', 'KHO-B').submission, null);
  assert.equal(readPrintPendingState(storage, 'duyet-a', 'KHO-A').submission, null);

  let recent = upsertRecentSessionPrintJob([], makeJob({ id: 'IN-1' }));
  recent = upsertRecentSessionPrintJob(recent, makeJob({ id: 'IN-2', status: 'assigned' }));
  recent = upsertRecentSessionPrintJob(recent, makeJob({ id: 'IN-1', status: 'rejected' }));
  writeRecentSessionPrintJobs(storage, 'nv-a', recent);
  const loadedRecent = readRecentSessionPrintJobs(storage, 'nv-a');
  assert.equal(loadedRecent.length, 2);
  assert.equal(loadedRecent[0].id, 'IN-1');
  assert.equal(loadedRecent[0].status, 'rejected');

  assert.match(formatApiError(new ApiError({ status: 502, code: 'UPSTREAM_ERROR' }), 'print'), /tra cứu tác vụ/i);
  assert.match(formatApiError(new ApiError({ status: 409, code: 'IDEMPOTENCY_CONFLICT' }), 'print'), /đối chiếu/i);
  assert.match(formatApiError(new ApiError({ status: 403, code: 'FORBIDDEN' }), 'print'), /không có quyền/i);
});
