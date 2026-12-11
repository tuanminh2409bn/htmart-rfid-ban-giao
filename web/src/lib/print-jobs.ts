import { isValidIdentifier, MAX_API_BODY_BYTES, measureJsonPayloadBytes } from './dependencies.ts';
import type { StorageLike } from './receipts.ts';
import type {
  AccountRole,
  CreatePrintJobRequest,
  PrintJob,
  PrintJobStatus,
  PrintTarget,
  RejectPrintJobRequest,
} from './types';

export const SIMULATED_PRINTER_ID = 'ZT411R-SIM';
export const TEMPLATE_NUMERIC_12 = 'ZT411R-203-B12-N12-v1';
export const TEMPLATE_DEVONE_12 = 'ZT411R-203-B12-v1';

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const NUMERIC_12_BARCODE_PATTERN = /^[0-9]{12}$/;
const DEVONE_12_BARCODE_PATTERN = /^DEVONE-[A-Z0-9-]{5}$/;
const EPC_96_HEX_PATTERN = /^[0-9A-Fa-f]{24}$/;

export interface PrintJobStatusPresentation {
  label: string;
  code: PrintJobStatus;
  pillClass: 'info' | 'preview' | 'error' | 'neutral' | 'approved';
  description: string;
}

export const PRINT_JOB_STATUS_META: Record<PrintJobStatus, PrintJobStatusPresentation> = {
  queued: {
    label: 'Đang chờ',
    code: 'queued',
    pillClass: 'info',
    description: 'Tác vụ đã được ghi nhận trên máy chủ và đang chờ đưa tới máy in.',
  },
  dispatching: {
    label: 'Đang gửi',
    code: 'dispatching',
    pillClass: 'info',
    description: 'Đang chuyển lệnh in tới máy tính tại kho.',
  },
  sending: {
    label: 'Đang gửi',
    code: 'sending',
    pillClass: 'info',
    description: 'Đang gửi tem tới máy in.',
  },
  awaiting_readback: {
    label: 'Chờ đọc lại',
    code: 'awaiting_readback',
    pillClass: 'preview',
    description: 'Đọc lại mã vạch và EPC của cùng một tem bằng máy cầm tay.',
  },
  needs_check: {
    label: 'Cần đối chiếu',
    code: 'needs_check',
    pillClass: 'error',
    description: 'Cần kiểm tra đầu ra thực tế tại máy in hoặc đối chiếu kết quả đọc lại trước khi xử lý tiếp.',
  },
  not_sent: {
    label: 'Chưa in',
    code: 'not_sent',
    pillClass: 'neutral',
    description: 'Lệnh chưa được gửi tới máy in. Đối chiếu nhật ký trước khi phát hành tem thay.',
  },
  voided: {
    label: 'Tem lỗi',
    code: 'voided',
    pillClass: 'error',
    description: 'Máy in báo tem lỗi (void). Cần cách ly tem cũ trước khi tạo tem thay.',
  },
  rejected: {
    label: 'Tem lỗi',
    code: 'rejected',
    pillClass: 'error',
    description: 'Tem đầu ra đã bị loại thủ công. Cần cách ly tem cũ trước khi tạo tem thay.',
  },
  assigned: {
    label: 'Đã gán',
    code: 'assigned',
    pillClass: 'approved',
    description: 'Mã vạch và EPC đọc từ tem khớp với yêu cầu in.',
  },
};

export const PRINT_JOB_POLLING_STATUSES: ReadonlySet<PrintJobStatus> = new Set([
  'queued',
  'dispatching',
  'sending',
  'awaiting_readback',
]);

export const PRINT_JOB_FAST_POLL_STATUSES: ReadonlySet<PrintJobStatus> = new Set([
  'queued',
  'dispatching',
  'sending',
]);

export const PRINT_JOB_REJECTABLE_STATUSES: ReadonlySet<PrintJobStatus> = new Set([
  'awaiting_readback',
  'needs_check',
]);

export const PRINT_JOB_REPLACEABLE_STATUSES: ReadonlySet<PrintJobStatus> = new Set([
  'not_sent',
  'voided',
  'needs_check',
  'rejected',
  'assigned',
]);

export function canOperatePrintJobs(role: AccountRole): boolean {
  return role === 'operator' || role === 'manager' || role === 'admin';
}

export function isSimulatedPrintTarget(printerId: string | undefined): boolean {
  return printerId === SIMULATED_PRINTER_ID;
}

export function isPrintJobPollingStatus(status: PrintJobStatus): boolean {
  return PRINT_JOB_POLLING_STATUSES.has(status);
}

export function isPrintJobFastPollStatus(status: PrintJobStatus): boolean {
  return PRINT_JOB_FAST_POLL_STATUSES.has(status);
}

export function isPrintJobLockedToOtherWarehouse(
  job: Pick<PrintJob, 'warehouseId'>,
  activeWarehouseId: string,
): boolean {
  return Boolean(job.warehouseId && activeWarehouseId && job.warehouseId !== activeWarehouseId);
}

export function canRejectPrintJob(
  job: Pick<PrintJob, 'status' | 'warehouseId' | 'replacedByJobId'>,
  activeWarehouseId: string,
  role: AccountRole,
): boolean {
  if (!canOperatePrintJobs(role)) return false;
  if (job.replacedByJobId) return false;
  if (isPrintJobLockedToOtherWarehouse(job, activeWarehouseId)) return false;
  return PRINT_JOB_REJECTABLE_STATUSES.has(job.status);
}

export function requiredReplacementDisposition(
  status: PrintJobStatus,
): 'not_printed' | 'quarantined' | null {
  if (status === 'not_sent') return 'not_printed';
  if (
    status === 'voided' ||
    status === 'needs_check' ||
    status === 'rejected' ||
    status === 'assigned'
  ) {
    return 'quarantined';
  }
  return null;
}

export function canReplacePrintJob(
  job: Pick<PrintJob, 'status' | 'warehouseId' | 'replacedByJobId'>,
  activeWarehouseId: string,
  role: AccountRole,
): boolean {
  if (!canOperatePrintJobs(role)) return false;
  if (job.replacedByJobId) return false;
  if (isPrintJobLockedToOtherWarehouse(job, activeWarehouseId)) return false;
  return PRINT_JOB_REPLACEABLE_STATUSES.has(job.status);
}

export function validateBarcodeForTemplate(barcode: string, templateId: string): string | null {
  if (typeof barcode !== 'string' || barcode.length === 0) {
    return 'Nhập mã vạch (giữ nguyên số 0 đầu nếu có).';
  }
  if (barcode.trim() !== barcode || CONTROL_CHAR_PATTERN.test(barcode)) {
    return 'Mã vạch không được chứa khoảng trắng ở đầu/cuối hoặc ký tự điều khiển.';
  }
  if (templateId === TEMPLATE_NUMERIC_12) {
    if (!NUMERIC_12_BARCODE_PATTERN.test(barcode)) {
      return 'Mẫu tem này yêu cầu mã vạch gồm đúng 12 chữ số (giữ nguyên số 0 đầu).';
    }
    return null;
  }
  if (templateId === TEMPLATE_DEVONE_12) {
    if (!DEVONE_12_BARCODE_PATTERN.test(barcode)) {
      return 'Mẫu tem này yêu cầu mã vạch 12 ký tự dạng DEVONE-XXXXX (chữ in hoa, số hoặc gạch ngang).';
    }
    return null;
  }
  if (barcode.length > 128) {
    return 'Mã vạch không được vượt quá 128 ký tự.';
  }
  return null;
}

export function validateExpectedEpc(
  rawEpc: string,
): { normalized: string; error?: undefined } | { normalized?: undefined; error: string } {
  if (typeof rawEpc !== 'string' || rawEpc.length === 0) {
    return { error: 'Nhập mã EPC dự kiến gồm đúng 24 ký tự hex (giữ nguyên số 0 đầu).' };
  }
  if (rawEpc.trim() !== rawEpc || CONTROL_CHAR_PATTERN.test(rawEpc)) {
    return { error: 'Mã EPC không được chứa khoảng trắng ở đầu/cuối hoặc ký tự điều khiển.' };
  }
  if (!EPC_96_HEX_PATTERN.test(rawEpc)) {
    return {
      error: 'Mã EPC dự kiến phải gồm đúng 24 ký tự thập lục phân (0-9, A-F), giữ nguyên số 0 đầu.',
    };
  }
  return { normalized: rawEpc.toUpperCase() };
}

export function validatePrintReason(
  rawReason: string,
  fieldLabel: string,
): { normalized: string; error?: undefined } | { normalized?: undefined; error: string } {
  const normalized = rawReason.trim();
  if (!normalized) {
    return { error: `Nhập ${fieldLabel} (1 đến 256 ký tự trên một dòng).` };
  }
  if (normalized.length > 256) {
    return { error: `${fieldLabel} không được vượt quá 256 ký tự (hiện ${normalized.length}).` };
  }
  if (CONTROL_CHAR_PATTERN.test(normalized)) {
    return { error: `${fieldLabel} phải viết trên một dòng và không chứa ký tự điều khiển.` };
  }
  return { normalized };
}

export interface CreatePrintJobFormInput {
  id: string;
  warehouseId: string;
  target: PrintTarget | null;
  itemId: string;
  sku: string;
  barcode: string;
  expectedEpc: string;
}

export interface ValidationFieldErrors {
  target?: string;
  id?: string;
  itemId?: string;
  sku?: string;
  barcode?: string;
  expectedEpc?: string;
  reason?: string;
  confirmation?: string;
}

export function validateCreatePrintJobInput(
  input: CreatePrintJobFormInput,
):
  | { payload: CreatePrintJobRequest; fieldErrors: ValidationFieldErrors; error?: undefined }
  | { payload?: undefined; fieldErrors: ValidationFieldErrors; error: string } {
  const fieldErrors: ValidationFieldErrors = {};

  if (!input.warehouseId || !isValidIdentifier(input.warehouseId)) {
    fieldErrors.target = 'Chưa chọn kho làm việc hợp lệ.';
  } else if (!input.target || input.target.warehouseId !== input.warehouseId) {
    fieldErrors.target = 'Hãy chọn máy in hợp lệ thuộc kho đang làm việc.';
  }

  const trimmedId = input.id.trim();
  if (!isValidIdentifier(trimmedId)) {
    fieldErrors.id =
      'Mã tác vụ chỉ gồm chữ cái không dấu, chữ số, dấu gạch ngang (-) hoặc gạch dưới (_), tối đa 64 ký tự.';
  }

  const trimmedItemId = input.itemId.trim();
  if (!isValidIdentifier(trimmedItemId)) {
    fieldErrors.itemId =
      'Mã cá thể chỉ gồm chữ cái không dấu, chữ số, dấu gạch ngang (-) hoặc gạch dưới (_), tối đa 64 ký tự.';
  }

  const trimmedSku = input.sku.trim();
  if (!isValidIdentifier(trimmedSku)) {
    fieldErrors.sku =
      'Mã SKU chỉ gồm chữ cái không dấu, chữ số, dấu gạch ngang (-) hoặc gạch dưới (_), tối đa 64 ký tự.';
  }

  const templateId = input.target?.templateId ?? TEMPLATE_NUMERIC_12;
  const barcodeError = validateBarcodeForTemplate(input.barcode, templateId);
  if (barcodeError) {
    fieldErrors.barcode = barcodeError;
  }

  const epcCheck = validateExpectedEpc(input.expectedEpc);
  if (epcCheck.error) {
    fieldErrors.expectedEpc = epcCheck.error;
  }

  const firstError =
    fieldErrors.target ??
    fieldErrors.id ??
    fieldErrors.itemId ??
    fieldErrors.sku ??
    fieldErrors.barcode ??
    fieldErrors.expectedEpc;

  if (firstError || !input.target || !epcCheck.normalized) {
    return {
      fieldErrors,
      error: firstError ?? 'Vui lòng kiểm tra lại thông tin tác vụ in.',
    };
  }

  const payload: CreatePrintJobRequest = {
    id: trimmedId,
    warehouseId: input.target.warehouseId,
    printerId: input.target.printerId,
    templateId: input.target.templateId,
    itemId: trimmedItemId,
    sku: trimmedSku,
    barcode: input.barcode,
    expectedEpc: epcCheck.normalized,
  };

  if (measureJsonPayloadBytes(payload) > MAX_API_BODY_BYTES) {
    return {
      fieldErrors,
      error: 'Nội dung yêu cầu vượt giới hạn 16 KiB.',
    };
  }

  return { payload, fieldErrors: {} };
}

export interface ReplacementPrintJobFormInput {
  id: string;
  previousJob: PrintJob;
  target: PrintTarget | null;
  barcode: string;
  expectedEpc: string;
  reason: string;
  confirmedDisposition: boolean;
}

export function validateReplacementPrintJobInput(
  input: ReplacementPrintJobFormInput,
):
  | { payload: CreatePrintJobRequest; fieldErrors: ValidationFieldErrors; error?: undefined }
  | { payload?: undefined; fieldErrors: ValidationFieldErrors; error: string } {
  const fieldErrors: ValidationFieldErrors = {};
  const previousWarehouseId = input.previousJob.warehouseId ?? '';

  const disposition = requiredReplacementDisposition(input.previousJob.status);
  if (!disposition || input.previousJob.replacedByJobId) {
    return {
      fieldErrors,
      error: 'Trạng thái hiện tại của tác vụ cũ không cho phép tạo tem thay.',
    };
  }

  if (!input.target || (previousWarehouseId && input.target.warehouseId !== previousWarehouseId)) {
    fieldErrors.target = 'Hãy chọn máy in thuộc đúng kho của tác vụ trước.';
  }

  const trimmedId = input.id.trim();
  if (!isValidIdentifier(trimmedId) || trimmedId === input.previousJob.id) {
    fieldErrors.id = 'Mã tác vụ tem thay phải hợp lệ và khác mã tác vụ trước.';
  }

  const templateId = input.target?.templateId ?? input.previousJob.templateId;
  const barcodeError = validateBarcodeForTemplate(input.barcode, templateId);
  if (barcodeError) {
    fieldErrors.barcode = barcodeError;
  }

  const epcCheck = validateExpectedEpc(input.expectedEpc);
  if (epcCheck.error) {
    fieldErrors.expectedEpc = epcCheck.error;
  }

  const reasonCheck = validatePrintReason(input.reason, 'lý do tạo tem thay');
  if (reasonCheck.error) {
    fieldErrors.reason = reasonCheck.error;
  }

  if (!input.confirmedDisposition) {
    fieldErrors.confirmation =
      disposition === 'not_printed'
        ? 'Cần xác nhận đã đối chiếu nhật ký và tem cũ chưa được in.'
        : 'Cần xác nhận “Đã cách ly tem cũ” trước khi phát hành tem thay.';
  }

  const firstError =
    fieldErrors.target ??
    fieldErrors.id ??
    fieldErrors.barcode ??
    fieldErrors.expectedEpc ??
    fieldErrors.reason ??
    fieldErrors.confirmation;

  if (firstError || !input.target || !epcCheck.normalized || !reasonCheck.normalized) {
    return {
      fieldErrors,
      error: firstError ?? 'Vui lòng kiểm tra lại thông tin tạo tem thay.',
    };
  }

  const payload: CreatePrintJobRequest = {
    id: trimmedId,
    warehouseId: previousWarehouseId || input.target.warehouseId,
    printerId: input.target.printerId,
    templateId: input.target.templateId,
    itemId: input.previousJob.itemId,
    sku: input.previousJob.sku,
    barcode: input.barcode,
    expectedEpc: epcCheck.normalized,
    replacesJobId: input.previousJob.id,
    reason: reasonCheck.normalized,
    oldLabelDisposition: disposition,
  };

  if (measureJsonPayloadBytes(payload) > MAX_API_BODY_BYTES) {
    return {
      fieldErrors,
      error: 'Nội dung yêu cầu vượt giới hạn 16 KiB.',
    };
  }

  return { payload, fieldErrors: {} };
}

export function validateRejectPrintJobInput(
  requestId: string,
  rawReason: string,
):
  | { body: RejectPrintJobRequest; error?: undefined }
  | { body?: undefined; error: string } {
  if (!isValidIdentifier(requestId)) {
    return { error: 'Mã yêu cầu loại tem không hợp lệ.' };
  }
  const reasonCheck = validatePrintReason(rawReason, 'lý do loại tem lỗi');
  if (reasonCheck.error || !reasonCheck.normalized) {
    return { error: reasonCheck.error ?? 'Lý do loại tem lỗi không hợp lệ.' };
  }
  const body: RejectPrintJobRequest = {
    requestId,
    reason: reasonCheck.normalized,
  };
  if (measureJsonPayloadBytes(body) > MAX_API_BODY_BYTES) {
    return { error: 'Nội dung yêu cầu vượt giới hạn 16 KiB.' };
  }
  return { body };
}

export function doesPayloadMatchStoredJob(
  payload: CreatePrintJobRequest,
  job: PrintJob,
): boolean {
  return (
    job.id === payload.id &&
    job.warehouseId === payload.warehouseId &&
    job.printerId === payload.printerId &&
    job.templateId === payload.templateId &&
    job.itemId === payload.itemId &&
    job.sku === payload.sku &&
    job.barcode === payload.barcode &&
    job.expectedEpc.toUpperCase() === payload.expectedEpc.toUpperCase() &&
    (job.replacesJobId ?? undefined) === (payload.replacesJobId ?? undefined) &&
    (job.reason ?? undefined) === (payload.reason ?? undefined) &&
    (job.oldLabelDisposition ?? undefined) === (payload.oldLabelDisposition ?? undefined)
  );
}

export function doesReadbackMatchExpected(job: PrintJob): {
  hasReadback: boolean;
  barcodeMatched: boolean;
  epcMatched: boolean;
  fullyMatched: boolean;
} {
  if (!job.readback) {
    return {
      hasReadback: false,
      barcodeMatched: false,
      epcMatched: false,
      fullyMatched: false,
    };
  }
  const barcodeMatched = job.readback.barcode === job.barcode;
  const epcMatched =
    job.readback.epcs.length === 1 &&
    job.readback.epcs[0].toUpperCase() === job.expectedEpc.toUpperCase();
  return {
    hasReadback: true,
    barcodeMatched,
    epcMatched,
    fullyMatched: barcodeMatched && epcMatched,
  };
}

export interface PendingPrintJobSubmission {
  kind: 'create' | 'replace';
  actorId: string;
  warehouseId: string;
  payload: CreatePrintJobRequest;
  checkedNotFound: boolean;
  savedAt: string;
}

export interface PendingRejectPrintJob {
  actorId: string;
  warehouseId: string;
  jobId: string;
  requestId: string;
  reason: string;
  reloadedSinceFailure: boolean;
  savedAt: string;
}

export interface RecentSessionPrintJob {
  id: string;
  warehouseId: string;
  printerId: string;
  templateId: string;
  itemId: string;
  sku: string;
  status: PrintJobStatus;
  replacesJobId?: string;
  replacedByJobId?: string;
  updatedAt: string;
}

const PRINT_PENDING_STORAGE_PREFIX = 'htmart.print.pending.v1';
const PRINT_RECENT_STORAGE_PREFIX = 'htmart.print.recent.v1';
const MAX_RECENT_SESSION_JOBS = 16;

function pendingStorageKey(actorId: string, warehouseId: string): string {
  return `${PRINT_PENDING_STORAGE_PREFIX}:${actorId}:${warehouseId}`;
}

function recentStorageKey(actorId: string): string {
  return `${PRINT_RECENT_STORAGE_PREFIX}:${actorId}`;
}

export interface PrintPendingState {
  submission: PendingPrintJobSubmission | null;
  reject: PendingRejectPrintJob | null;
}

export function readPrintPendingState(
  storage: StorageLike | null | undefined,
  actorId: string,
  warehouseId: string,
): PrintPendingState {
  if (!storage || !actorId || !warehouseId) {
    return { submission: null, reject: null };
  }
  try {
    const raw = storage.getItem(pendingStorageKey(actorId, warehouseId));
    if (!raw) return { submission: null, reject: null };
    const parsed = JSON.parse(raw) as Partial<PrintPendingState>;
    const submission =
      parsed.submission &&
      parsed.submission.actorId === actorId &&
      parsed.submission.warehouseId === warehouseId &&
      parsed.submission.payload?.id
        ? parsed.submission
        : null;
    const reject =
      parsed.reject &&
      parsed.reject.actorId === actorId &&
      parsed.reject.warehouseId === warehouseId &&
      parsed.reject.jobId &&
      parsed.reject.requestId
        ? parsed.reject
        : null;
    return { submission, reject };
  } catch {
    return { submission: null, reject: null };
  }
}

export function writePrintPendingState(
  storage: StorageLike | null | undefined,
  actorId: string,
  warehouseId: string,
  state: PrintPendingState,
): void {
  if (!storage || !actorId || !warehouseId) return;
  try {
    const key = pendingStorageKey(actorId, warehouseId);
    if (!state.submission && !state.reject) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify(state));
  } catch {
    // Ignore storage quota or restricted-mode errors.
  }
}

export function readRecentSessionPrintJobs(
  storage: StorageLike | null | undefined,
  actorId: string,
): RecentSessionPrintJob[] {
  if (!storage || !actorId) return [];
  try {
    const raw = storage.getItem(recentStorageKey(actorId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RecentSessionPrintJob =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.status === 'string' &&
        typeof item.itemId === 'string',
    );
  } catch {
    return [];
  }
}

export function upsertRecentSessionPrintJob(
  current: RecentSessionPrintJob[],
  job: PrintJob,
  fallbackWarehouseId = '',
  nowIso = new Date().toISOString(),
): RecentSessionPrintJob[] {
  const summary: RecentSessionPrintJob = {
    id: job.id,
    warehouseId: job.warehouseId ?? fallbackWarehouseId,
    printerId: job.printerId,
    templateId: job.templateId,
    itemId: job.itemId,
    sku: job.sku,
    status: job.status,
    ...(job.replacesJobId ? { replacesJobId: job.replacesJobId } : {}),
    ...(job.replacedByJobId ? { replacedByJobId: job.replacedByJobId } : {}),
    updatedAt: nowIso,
  };
  const filtered = current.filter((item) => item.id !== job.id);
  return [summary, ...filtered].slice(0, MAX_RECENT_SESSION_JOBS);
}

export function writeRecentSessionPrintJobs(
  storage: StorageLike | null | undefined,
  actorId: string,
  jobs: RecentSessionPrintJob[],
): void {
  if (!storage || !actorId) return;
  try {
    const key = recentStorageKey(actorId);
    if (jobs.length === 0) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify(jobs.slice(0, MAX_RECENT_SESSION_JOBS)));
  } catch {
    // Ignore storage quota errors.
  }
}
