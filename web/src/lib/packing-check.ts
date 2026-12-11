import {
  formatNumberVi,
  isValidIdentifier,
  MAX_API_BODY_BYTES,
  measureJsonPayloadBytes,
} from './dependencies.ts';
import { ApiError, formatApiError, isAbortError, isRetryableApiError } from './errors.ts';
import { describeReceiptType, RECEIPT_STATUS_META } from './receipts.ts';
import type { PackingCheckResult, ReceiptDetail } from './types';

export type PackingReadMode = 'simulation' | 'hardware';

export type PackingReadErrorCode =
  | 'READER_DISCONNECTED'
  | 'READ_FAILED'
  | 'READ_INCOMPLETE'
  | 'READ_PAYLOAD_TOO_LARGE';

export class PackingReadError extends Error {
  readonly code: PackingReadErrorCode;
  readonly nextStep: string;

  constructor(code: PackingReadErrorCode, message: string, nextStep: string) {
    super(message);
    this.name = 'PackingReadError';
    this.code = code;
    this.nextStep = nextStep;
  }
}

export interface PackingReadRequest {
  warehouseId: string;
  receiptId: string;
  attemptId: string;
  signal: AbortSignal;
}

export interface PackingReadBatch {
  epcs: string[];
  source: 'simulation' | 'fx9600' | 'replay';
  completed: boolean;
  sourceLabel?: string;
}

/**
 * Điểm nối mỏng giữa giao diện Kiểm đơn đóng gói và nguồn đọc EPC (mô phỏng hoặc đầu đọc FX9600 thật).
 * Codex có thể thay thế `readSource` bằng bộ nối FX9600 mà không cần sửa state machine của màn hình.
 */
export interface PackingReadSource {
  id: string;
  mode: PackingReadMode;
  label: string;
  hardwareConnected: boolean;
  hardwareStatusText: string;
  readEpcs: (request: PackingReadRequest) => Promise<PackingReadBatch>;
}

export type PackingIneligibilityCode =
  | 'NOT_OUTBOUND'
  | 'WRONG_WAREHOUSE'
  | 'FORBIDDEN_ROLE'
  | 'INVALID_STATUS'
  | 'UNTRACKED_ITEMS';

export type PackingReceiptEligibility =
  | {
      eligible: true;
      totalExpectedItems: number;
      totalSkus: number;
    }
  | {
      eligible: false;
      code: PackingIneligibilityCode;
      title: string;
      detail: string;
      nextStep: string;
      totalExpectedItems: number;
      totalSkus: number;
      incompleteSkus?: string[];
    };

export interface BoundPackingAttempt {
  attemptId: string;
  warehouseId: string;
  receiptId: string;
  receiptFingerprint: string;
  source: PackingReadBatch['source'];
  sourceLabel: string;
  checkedAt: string;
  result: PackingCheckResult;
  invalidatedReason?: string;
}

export type PackingVerdictKind =
  | 'ready'
  | 'missing'
  | 'unexpected'
  | 'missing_and_unexpected'
  | 'not_ready';

export interface PackingCheckSummary {
  readCount: number;
  totalExpected: number;
  totalMatched: number;
  totalMissing: number;
  unexpectedCount: number;
  ready: boolean;
  verdict: PackingVerdictKind;
  shortLabel: string;
  headline: string;
  guidance: string;
}

export type PackingAttemptStaleReason =
  | 'WAREHOUSE_CHANGED'
  | 'RECEIPT_CHANGED'
  | 'RECEIPT_MUTATED'
  | 'FOLLOWUP_READ_FAILED'
  | 'RECEIPT_INELIGIBLE'
  | 'RESULT_NOT_READY'
  | 'NO_ATTEMPT';

export interface PackingConfirmationEvaluation {
  canConfirm: boolean;
  isPreviousReference: boolean;
  reason: PackingAttemptStaleReason | null;
  reasonText: string | null;
}

export interface FormattedPackingError {
  status: number;
  code: string;
  title: string;
  message: string;
  nextStep: string;
  retryable: boolean;
  shouldRefreshReceipt: boolean;
}

export function isValidPackingReceiptId(rawId: string): boolean {
  return isValidIdentifier(rawId.trim());
}

export function computePackingReceiptFingerprint(receipt: ReceiptDetail): string {
  const normalizedLines = [...receipt.lines]
    .sort((a, b) => a.sku.localeCompare(b.sku))
    .map((line) => ({
      sku: line.sku,
      expected: line.expected,
      itemIds: Array.isArray(line.itemIds) ? [...line.itemIds].sort() : null,
    }));

  return JSON.stringify({
    id: receipt.id,
    warehouseId: receipt.warehouseId,
    type: receipt.type ?? 'inbound',
    status: receipt.status,
    lines: normalizedLines,
  });
}

export function countExpectedReceiptItems(receipt: ReceiptDetail): number {
  return receipt.lines.reduce((sum, line) => sum + Math.max(0, line.expected), 0);
}

export function evaluatePackingReceiptEligibility(
  receipt: ReceiptDetail,
  selectedWarehouseId: string,
  canOperate: boolean,
): PackingReceiptEligibility {
  const totalExpectedItems = countExpectedReceiptItems(receipt);
  const totalSkus = receipt.lines.length;

  if (receipt.type !== 'outbound') {
    return {
      eligible: false,
      code: 'NOT_OUTBOUND',
      title: 'Chứng từ không phải phiếu xuất kho',
      detail: `Mã ${receipt.id} (kho ${receipt.warehouseId}) là ${describeReceiptType(receipt.type)}. Màn hình Kiểm đơn đóng gói chỉ áp dụng cho phiếu xuất kho.`,
      nextStep: 'Nhập mã một phiếu xuất kho thuộc kho đang chọn hoặc chuyển sang đúng màn chứng từ.',
      totalExpectedItems,
      totalSkus,
    };
  }

  if (!selectedWarehouseId || receipt.warehouseId !== selectedWarehouseId) {
    return {
      eligible: false,
      code: 'WRONG_WAREHOUSE',
      title: `Phiếu thuộc kho ${receipt.warehouseId}, khác kho đang chọn (${selectedWarehouseId || 'chưa chọn'})`,
      detail: `Không cho phép đối chiếu phiếu của kho khác để tránh nhầm hàng tại bàn đóng gói.`,
      nextStep: selectedWarehouseId
        ? `Chuyển bộ chọn kho sang ${receipt.warehouseId} (nếu được phân quyền) hoặc nhập mã phiếu xuất thuộc kho ${selectedWarehouseId}.`
        : `Chọn đúng kho ${receipt.warehouseId} rồi mở lại phiếu.`,
      totalExpectedItems,
      totalSkus,
    };
  }

  if (!canOperate) {
    return {
      eligible: false,
      code: 'FORBIDDEN_ROLE',
      title: 'Tài khoản không có quyền thao tác kiểm đóng gói',
      detail: `Tài khoản hiện tại chỉ có quyền xem tại kho ${selectedWarehouseId}, không thể gửi lượt đọc đối chiếu đóng gói.`,
      nextStep: 'Đăng nhập bằng tài khoản Nhân viên kho hoặc Quản lý kho được cấp quyền tại kho này.',
      totalExpectedItems,
      totalSkus,
    };
  }

  if (receipt.status !== 'draft' && receipt.status !== 'pending') {
    const statusLabel = RECEIPT_STATUS_META[receipt.status].label;
    return {
      eligible: false,
      code: 'INVALID_STATUS',
      title: `Phiếu xuất ở trạng thái ${statusLabel} — không thể kiểm đóng gói`,
      detail: 'Chỉ cho phép đối chiếu tem đóng gói với phiếu xuất đang ở trạng thái Nháp hoặc Chờ duyệt.',
      nextStep: 'Kiểm tra lại mã phiếu hoặc mở một phiếu xuất khác đang Nháp / Chờ duyệt.',
      totalExpectedItems,
      totalSkus,
    };
  }

  const incompleteSkus = receipt.lines
    .filter(
      (line) =>
        !Array.isArray(line.itemIds) ||
        line.expected <= 0 ||
        line.itemIds.length !== line.expected,
    )
    .map((line) => line.sku);

  if (receipt.lines.length === 0 || incompleteSkus.length > 0) {
    const skuText =
      incompleteSkus.length > 0
        ? `Các dòng SKU chưa chọn đủ mã cá thể: ${incompleteSkus.join(', ')}.`
        : 'Phiếu xuất chưa có dòng hàng nào.';
    return {
      eligible: false,
      code: 'UNTRACKED_ITEMS',
      title: 'Phiếu xuất chưa chọn đủ cá thể trên từng dòng',
      detail: `${skuText} Kiểm đơn đóng gói RFID yêu cầu từng dòng trên phiếu phải có đủ danh sách mã cá thể tương ứng số lượng.`,
      nextStep: 'Mở màn Phiếu xuất kho để lập hoặc hoàn thiện danh sách mã cá thể trước khi đối chiếu tại bàn.',
      totalExpectedItems,
      totalSkus,
      incompleteSkus,
    };
  }

  return {
    eligible: true,
    totalExpectedItems,
    totalSkus,
  };
}

export function summarizePackingCheckResult(result: PackingCheckResult): PackingCheckSummary {
  let totalExpected = 0;
  let totalMatched = 0;
  let totalMissing = 0;

  for (const line of result.lines) {
    totalExpected += line.expected;
    totalMatched += line.matched;
    totalMissing += line.missingItemIds.length;
  }

  const unexpectedCount = result.unexpectedEpcs.length;
  const readCount = result.readCount;
  const ready = Boolean(result.ready);

  if (ready && totalMissing === 0 && unexpectedCount === 0) {
    return {
      readCount,
      totalExpected,
      totalMatched,
      totalMissing,
      unexpectedCount,
      ready,
      verdict: 'ready',
      shortLabel: 'Đủ hàng',
      headline: 'Đủ hàng — Sẵn sàng xác nhận',
      guidance: `Đã khớp đủ ${formatNumberVi(totalMatched)}/${formatNumberVi(totalExpected)} cá thể (đọc ${formatNumberVi(readCount)} EPC duy nhất), không có EPC ngoài phiếu. Có thể bấm “Xác nhận đóng gói”.`,
    };
  }

  if (totalMissing > 0 && unexpectedCount > 0) {
    return {
      readCount,
      totalExpected,
      totalMatched,
      totalMissing,
      unexpectedCount,
      ready,
      verdict: 'missing_and_unexpected',
      shortLabel: 'Thiếu và có EPC ngoài phiếu',
      headline: `Còn thiếu ${formatNumberVi(totalMissing)} cá thể và có ${formatNumberVi(unexpectedCount)} EPC ngoài phiếu`,
      guidance: `Bổ sung ${formatNumberVi(totalMissing)} cá thể còn thiếu và lấy ${formatNumberVi(unexpectedCount)} tem ngoài phiếu ra khỏi vùng đọc rồi đọc lại.`,
    };
  }

  if (totalMissing > 0) {
    return {
      readCount,
      totalExpected,
      totalMatched,
      totalMissing,
      unexpectedCount,
      ready,
      verdict: 'missing',
      shortLabel: 'Thiếu tem',
      headline: `Còn thiếu ${formatNumberVi(totalMissing)} cá thể`,
      guidance: `Bổ sung ${formatNumberVi(totalMissing)} cá thể còn thiếu rồi đọc lại.`,
    };
  }

  if (unexpectedCount > 0) {
    return {
      readCount,
      totalExpected,
      totalMatched,
      totalMissing,
      unexpectedCount,
      ready,
      verdict: 'unexpected',
      shortLabel: 'Có EPC ngoài phiếu',
      headline: `Có ${formatNumberVi(unexpectedCount)} EPC ngoài phiếu`,
      guidance: `Lấy ${formatNumberVi(unexpectedCount)} tem ngoài phiếu ra khỏi vùng đọc rồi đọc lại.`,
    };
  }

  return {
    readCount,
    totalExpected,
    totalMatched,
    totalMissing,
    unexpectedCount,
    ready,
    verdict: 'not_ready',
    shortLabel: 'Chưa sẵn sàng',
    headline: 'Chưa đạt điều kiện xác nhận đóng gói',
    guidance: 'Máy chủ chưa xác nhận sẵn sàng cho lượt đọc này. Kiểm tra lại phiếu xuất và thực hiện lượt đọc mới.',
  };
}

export function matchesPackingCheckContext(
  result: PackingCheckResult,
  expectedWarehouseId: string,
  expectedReceiptId: string,
): boolean {
  return result.warehouseId === expectedWarehouseId && result.receiptId === expectedReceiptId;
}

export function isPackingResultConsistentWithReceipt(
  result: PackingCheckResult,
  receipt: ReceiptDetail,
): boolean {
  if (!matchesPackingCheckContext(result, receipt.warehouseId, receipt.id)) {
    return false;
  }
  if (result.lines.length !== receipt.lines.length) {
    return false;
  }
  const expectedBySku = new Map(receipt.lines.map((line) => [line.sku, line.expected]));
  for (const line of result.lines) {
    if (expectedBySku.get(line.sku) !== line.expected) {
      return false;
    }
    expectedBySku.delete(line.sku);
  }
  return expectedBySku.size === 0;
}

export function evaluatePackingConfirmation(params: {
  receipt: ReceiptDetail | null;
  selectedWarehouseId: string;
  eligibility: PackingReceiptEligibility | null;
  attempt: BoundPackingAttempt | null;
  hasFollowupReadError: boolean;
  busy: boolean;
}): PackingConfirmationEvaluation {
  const { receipt, selectedWarehouseId, eligibility, attempt, hasFollowupReadError, busy } = params;

  if (!attempt) {
    return {
      canConfirm: false,
      isPreviousReference: false,
      reason: 'NO_ATTEMPT',
      reasonText: 'Chưa có lượt đọc đối chiếu cho phiếu này.',
    };
  }

  if (attempt.invalidatedReason) {
    return {
      canConfirm: false,
      isPreviousReference: true,
      reason:
        attempt.warehouseId !== selectedWarehouseId ? 'WAREHOUSE_CHANGED' : 'RECEIPT_MUTATED',
      reasonText: attempt.invalidatedReason,
    };
  }

  if (attempt.warehouseId !== selectedWarehouseId || attempt.result.warehouseId !== selectedWarehouseId) {
    return {
      canConfirm: false,
      isPreviousReference: true,
      reason: 'WAREHOUSE_CHANGED',
      reasonText: `Kết quả thuộc kho ${attempt.warehouseId}, không khớp kho đang chọn (${selectedWarehouseId || 'trống'}).`,
    };
  }

  if (!receipt || attempt.receiptId !== receipt.id || attempt.result.receiptId !== receipt.id) {
    return {
      canConfirm: false,
      isPreviousReference: true,
      reason: 'RECEIPT_CHANGED',
      reasonText: 'Kết quả thuộc một phiếu khác và không còn áp dụng cho phiếu đang mở.',
    };
  }

  const currentFingerprint = computePackingReceiptFingerprint(receipt);
  if (attempt.receiptFingerprint !== currentFingerprint) {
    return {
      canConfirm: false,
      isPreviousReference: true,
      reason: 'RECEIPT_MUTATED',
      reasonText:
        'Phiếu đã thay đổi trạng thái hoặc danh sách cá thể sau lượt đọc trước. Hãy đọc lại tem RFID để cập nhật kết quả mới.',
    };
  }

  if (!eligibility?.eligible) {
    return {
      canConfirm: false,
      isPreviousReference: true,
      reason: 'RECEIPT_INELIGIBLE',
      reasonText: eligibility?.title ?? 'Phiếu hiện không đủ điều kiện kiểm đóng gói.',
    };
  }

  if (hasFollowupReadError) {
    return {
      canConfirm: false,
      isPreviousReference: true,
      reason: 'FOLLOWUP_READ_FAILED',
      reasonText: 'Lượt đọc gần nhất gặp lỗi nên chỉ giữ kết quả lượt trước để tham khảo và khóa xác nhận.',
    };
  }

  if (!attempt.result.ready) {
    return {
      canConfirm: false,
      isPreviousReference: false,
      reason: 'RESULT_NOT_READY',
      reasonText: 'Kết quả đối chiếu còn chênh lệch (thiếu cá thể hoặc có EPC ngoài phiếu). Xử lý chênh lệch rồi đọc lại.',
    };
  }

  return {
    canConfirm: !busy,
    isPreviousReference: false,
    reason: null,
    reasonText: null,
  };
}

export function formatPackingError(
  error: unknown,
  stage: 'open' | 'read',
): FormattedPackingError {
  if (error instanceof PackingReadError) {
    if (error.code === 'READER_DISCONNECTED') {
      return {
        status: 0,
        code: error.code,
        title: 'Chưa kết nối đầu đọc RFID',
        message: error.message,
        nextStep: error.nextStep,
        retryable: true,
        shouldRefreshReceipt: false,
      };
    }
    return {
      status: 0,
      code: error.code,
      title:
        error.code === 'READ_PAYLOAD_TOO_LARGE'
          ? 'Số lượng EPC vượt giới hạn gửi kiểm'
          : 'Đọc tem RFID chưa thành công',
      message: error.message,
      nextStep: error.nextStep,
      retryable: true,
      shouldRefreshReceipt: false,
    };
  }

  if (error instanceof ApiError) {
    if (error.status === 401) {
      return {
        status: 401,
        code: error.code,
        title: 'Phiên đăng nhập đã hết hạn',
        message: formatApiError(error, 'receipt'),
        nextStep: 'Đăng nhập lại để tiếp tục kiểm đơn đóng gói.',
        retryable: false,
        shouldRefreshReceipt: false,
      };
    }

    if (error.status === 403) {
      return {
        status: 403,
        code: error.code,
        title: 'Thiếu quyền truy cập hoặc thao tác',
        message: formatApiError(error, 'receipt'),
        nextStep: 'Kiểm tra kho đang chọn hoặc liên hệ quản lý kho để xác nhận quyền thao tác của tài khoản.',
        retryable: false,
        shouldRefreshReceipt: false,
      };
    }

    if (error.status === 404 || error.code === 'RECEIPT_NOT_FOUND' || error.code === 'NOT_FOUND') {
      return {
        status: 404,
        code: error.code,
        title: 'Không thể mở phiếu xuất',
        message: 'Không tìm thấy hoặc không có quyền mở phiếu này.',
        nextStep: 'Kiểm tra lại mã phiếu xuất đã nhập và kho đang chọn rồi bấm Mở phiếu để thử lại.',
        retryable: false,
        shouldRefreshReceipt: false,
      };
    }

    if (error.code === 'PACKING_RECEIPT_CHANGED') {
      return {
        status: error.status,
        code: error.code,
        title: 'Phiếu xuất đã thay đổi trong lượt đọc',
        message: 'Kết quả lượt đọc này đã hết hiệu lực.',
        nextStep: 'Kiểm tra phiếu mới nhất rồi đọc lại tem RFID.',
        retryable: false,
        shouldRefreshReceipt: true,
      };
    }

    if (error.status === 409) {
      return {
        status: 409,
        code: error.code,
        title: 'Trạng thái hoặc loại phiếu không đủ điều kiện kiểm đóng gói',
        message: formatApiError(error, 'receipt'),
        nextStep: 'Bấm “Làm mới phiếu” để xem trạng thái mới nhất hoặc mở một phiếu xuất khác đang Nháp / Chờ duyệt.',
        retryable: false,
        shouldRefreshReceipt: true,
      };
    }

    if (error.status === 422) {
      return {
        status: 422,
        code: error.code,
        title: 'Phiếu xuất chưa chọn đủ cá thể',
        message: formatApiError(error, 'receipt'),
        nextStep: 'Cập nhật đủ mã cá thể cho từng dòng trên phiếu xuất rồi làm mới phiếu trước khi đọc lại.',
        retryable: false,
        shouldRefreshReceipt: true,
      };
    }

    if (error.status === 400) {
      return {
        status: 400,
        code: error.code,
        title: stage === 'open' ? 'Mã phiếu xuất chưa hợp lệ' : 'Danh sách EPC của lượt đọc chưa hợp lệ',
        message: formatApiError(error, 'receipt'),
        nextStep:
          stage === 'open'
            ? 'Kiểm tra lại mã phiếu xuất (1–64 ký tự chữ Latin không dấu, chữ số, "-" hoặc "_").'
            : 'Kiểm tra lại dữ liệu EPC từ nguồn đọc rồi thực hiện lượt đọc mới.',
        retryable: stage === 'read',
        shouldRefreshReceipt: false,
      };
    }

    if (isRetryableApiError(error)) {
      return {
        status: error.status,
        code: error.code,
        title: 'Mất kết nối hoặc máy chủ chưa phản hồi',
        message: formatApiError(error, 'receipt'),
        nextStep:
          stage === 'open'
            ? 'Kiểm tra kết nối mạng nội bộ rồi bấm Mở phiếu để thử lại.'
            : 'Kiểm tra kết nối mạng nội bộ rồi bấm Thử lại lượt đọc.',
        retryable: true,
        shouldRefreshReceipt: false,
      };
    }

    return {
      status: error.status,
      code: error.code,
      title: stage === 'open' ? 'Không thể mở phiếu xuất' : 'Không thể đối chiếu lượt đọc',
      message: formatApiError(error, 'receipt'),
      nextStep: 'Kiểm tra lại thông tin phiếu và thử lại.',
      retryable: true,
      shouldRefreshReceipt: false,
    };
  }

  return {
    status: 0,
    code: 'UNKNOWN_ERROR',
    title: stage === 'open' ? 'Không thể mở phiếu xuất' : 'Đọc tem gặp sự cố',
    message: error instanceof Error && error.message ? error.message : 'Đã xảy ra lỗi không xác định.',
    nextStep: 'Thử thực hiện lại thao tác.',
    retryable: true,
    shouldRefreshReceipt: false,
  };
}

export interface ExecutePackingCheckParams {
  token: string;
  warehouseId: string;
  receipt: ReceiptDetail;
  attemptId: string;
  signal: AbortSignal;
  readSource: PackingReadSource;
  checkPacking: (
    token: string,
    id: string,
    epcs: string[],
    options?: { signal?: AbortSignal; onUnauthorized?: () => void },
  ) => Promise<PackingCheckResult>;
  onUnauthorized?: () => void;
  onStageChange?: (stage: 'reading' | 'checking') => void;
}

export async function executePackingReadAndCheck(
  params: ExecutePackingCheckParams,
): Promise<BoundPackingAttempt> {
  const {
    token,
    warehouseId,
    receipt,
    attemptId,
    signal,
    readSource,
    checkPacking,
    onUnauthorized,
    onStageChange,
  } = params;

  const receiptFingerprint = computePackingReceiptFingerprint(receipt);

  onStageChange?.('reading');
  const batch = await readSource.readEpcs({
    warehouseId,
    receiptId: receipt.id,
    attemptId,
    signal,
  });

  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  if (!batch.completed) {
    throw new PackingReadError(
      'READ_INCOMPLETE',
      'Lượt đọc chưa hoàn tất nên chưa gửi danh sách EPC để đối chiếu.',
      'Giữ hàng ổn định trong vùng đọc rồi bấm đọc lại.',
    );
  }

  if (!Array.isArray(batch.epcs)) {
    throw new PackingReadError(
      'READ_FAILED',
      'Nguồn đọc không trả về danh sách EPC hợp lệ.',
      'Kiểm tra nguồn đọc rồi thực hiện lượt đọc mới.',
    );
  }

  if (measureJsonPayloadBytes({ epcs: batch.epcs }) > MAX_API_BODY_BYTES) {
    throw new PackingReadError(
      'READ_PAYLOAD_TOO_LARGE',
      'Danh sách EPC của lượt đọc vượt giới hạn 16 KiB của API kiểm đơn.',
      'Thu hẹp số tem trong vùng đọc rồi đọc lại.',
    );
  }

  onStageChange?.('checking');
  const result = await checkPacking(token, receipt.id, batch.epcs, {
    signal,
    onUnauthorized,
  });

  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  if (!matchesPackingCheckContext(result, warehouseId, receipt.id)) {
    throw new PackingReadError(
      'READ_FAILED',
      `Phản hồi đối chiếu (${result.receiptId} · ${result.warehouseId}) không khớp phiếu ${receipt.id} tại kho ${warehouseId}.`,
      'Làm mới phiếu rồi thực hiện lượt đọc mới.',
    );
  }

  return {
    attemptId,
    warehouseId,
    receiptId: receipt.id,
    receiptFingerprint,
    source: batch.source,
    sourceLabel: batch.sourceLabel ?? readSource.label,
    checkedAt: new Date().toISOString(),
    result,
  };
}

export { isAbortError };
