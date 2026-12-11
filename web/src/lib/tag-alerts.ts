import { isValidIdentifier, MAX_API_BODY_BYTES, measureJsonPayloadBytes } from './dependencies.ts';
import type { StorageLike } from './receipts.ts';
import type {
  AccountRole,
  AcknowledgeTagAlertRequest,
  TagAlert,
  TagAlertReason,
  TagAlertStatus,
} from './types';

export const TAG_ALERTS_PAGE_LIMIT = 20;

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

const vietnamDateTimeFormatter = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export interface TagAlertStatusPresentation {
  label: string;
  code: TagAlertStatus;
  pillClass: 'error' | 'approved';
}

export const TAG_ALERT_STATUS_META: Record<TagAlertStatus, TagAlertStatusPresentation> = {
  open: {
    label: 'Đang mở',
    code: 'open',
    pillClass: 'error',
  },
  acknowledged: {
    label: 'Đã xác nhận',
    code: 'acknowledged',
    pillClass: 'approved',
  },
};

export interface TagAlertReasonPresentation {
  label: string;
  detail: string;
}

export const TAG_ALERT_REASON_META: Record<TagAlertReason, TagAlertReasonPresentation> = {
  unknownTag: {
    label: 'Tem lạ',
    detail: 'Mã EPC chưa tồn tại trong sổ tem hợp lệ của hệ thống.',
  },
  tagPendingVerification: {
    label: 'Tem chờ xác minh',
    detail: 'Tem đã được tạo nhưng chưa hoàn tất xác minh đọc lại trước khi dùng.',
  },
  tagReplaced: {
    label: 'Tem đã thay',
    detail: 'Tem cũ đã được thay thế bằng tem mới và không còn hiệu lực.',
  },
  tagWrongWarehouse: {
    label: 'Tem sai kho',
    detail: 'Tem đang ghi nhận thuộc kho khác với kho của điểm kiểm soát.',
  },
};

export function formatTagAlertReason(reason: string): TagAlertReasonPresentation {
  if (Object.hasOwn(TAG_ALERT_REASON_META, reason)) {
    return TAG_ALERT_REASON_META[reason as TagAlertReason];
  }
  if (reason === 'tagNotActive') {
    return {
      label: 'Tem không hoạt động',
      detail: 'Tem hiện không ở trạng thái hoạt động hợp lệ.',
    };
  }
  return {
    label: reason,
    detail: 'Cảnh báo tem từ điểm kiểm soát.',
  };
}

export function formatTagAlertDirection(direction: string): string {
  switch (direction) {
    case 'unknown':
      return 'Chưa xác định chiều';
    case 'entry':
      return 'Vào';
    case 'exit':
      return 'Ra';
    default:
      return direction;
  }
}

export function formatTagAlertId(id: string): string {
  const generated = /^P33-([0-9]+)$/.exec(id);
  return generated ? `#${generated[1]}` : id;
}

export function formatTagAlertSource(source: string): string {
  return source === 'simulation' ? 'Mô phỏng' : source;
}

export function formatTagStatusLabel(tagStatus: string | null): string {
  if (tagStatus === null) return 'Chưa có thông tin tem';
  switch (tagStatus) {
    case 'active':
      return 'Đang hoạt động';
    case 'pendingVerification':
      return 'Chờ xác minh';
    case 'replaced':
      return 'Đã thay thế';
    default:
      return tagStatus;
  }
}

export function formatTagAlertDateTimeVi(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return vietnamDateTimeFormatter.format(date);
}

export function canAcknowledgeTagAlert(role: AccountRole): boolean {
  return role === 'operator' || role === 'manager' || role === 'admin';
}

/**
 * Two control points in the same warehouse can emit the same alert id (e.g. P33-1).
 * Always scope row keys, expansion state, and retry tracking by warehouseId + pointId + alertId.
 */
export function buildTagAlertKey(warehouseId: string, pointId: string, alertId: string): string {
  return `${warehouseId}::${pointId}::${alertId}`;
}

export function getLatestTagAlertAck(
  alert: Pick<TagAlert, 'history'>,
): Extract<TagAlert['history'][number], { type: 'acknowledged' }> | null {
  for (let i = alert.history.length - 1; i >= 0; i -= 1) {
    const entry = alert.history[i];
    if (entry.type === 'acknowledged') {
      return entry;
    }
  }
  return null;
}

export function calculateTagAlertPageCount(total: number, limit: number): number {
  const safeTotal = Number.isFinite(total) && total > 0 ? total : 0;
  const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : TAG_ALERTS_PAGE_LIMIT;
  return Math.max(1, Math.ceil(safeTotal / safeLimit));
}

export function validateTagAlertNote(
  rawNote: string,
): { note: string; error?: undefined } | { note?: undefined; error: string } {
  const note = rawNote.trim();
  if (!note) {
    return { error: 'Nhập ghi chú xác nhận từ 1 đến 256 ký tự.' };
  }
  if (note.length > 256) {
    return { error: `Ghi chú xác nhận không được vượt quá 256 ký tự (hiện ${note.length}).` };
  }
  if (CONTROL_CHAR_PATTERN.test(note)) {
    return { error: 'Ghi chú xác nhận phải viết trên một dòng và không chứa ký tự điều khiển.' };
  }
  return { note };
}

export function validateAcknowledgeTagAlertInput(
  input: AcknowledgeTagAlertRequest,
):
  | { body: AcknowledgeTagAlertRequest; error?: undefined }
  | { body?: undefined; error: string } {
  if (!isValidIdentifier(input.pointId)) {
    return { error: 'Mã điểm kiểm soát không hợp lệ.' };
  }
  if (!isValidIdentifier(input.alertId)) {
    return { error: 'Mã cảnh báo không hợp lệ.' };
  }
  if (!isValidIdentifier(input.requestId)) {
    return { error: 'Mã yêu cầu xác nhận không hợp lệ.' };
  }
  const noteCheck = validateTagAlertNote(input.note);
  if (noteCheck.error || !noteCheck.note) {
    return { error: noteCheck.error ?? 'Ghi chú xác nhận không hợp lệ.' };
  }
  const body: AcknowledgeTagAlertRequest = {
    pointId: input.pointId,
    alertId: input.alertId,
    requestId: input.requestId,
    note: noteCheck.note,
  };
  if (measureJsonPayloadBytes(body) > MAX_API_BODY_BYTES) {
    return { error: 'Nội dung yêu cầu vượt giới hạn 16 KiB.' };
  }
  return { body };
}

export interface PendingTagAlertAckRetry {
  actorId: string;
  warehouseId: string;
  pointId: string;
  alertId: string;
  requestId: string;
  note: string;
  reloadedSinceFailure: boolean;
  savedAt: string;
}

const TAG_ALERT_RETRY_STORAGE_PREFIX = 'htmart.tagAlerts.ackRetry.v1';

function retryStorageKey(actorId: string, warehouseId: string): string {
  return `${TAG_ALERT_RETRY_STORAGE_PREFIX}:${actorId}:${warehouseId}`;
}

export function readTagAlertAckRetries(
  storage: StorageLike | null | undefined,
  actorId: string,
  warehouseId: string,
): Record<string, PendingTagAlertAckRetry> {
  if (!storage || !actorId || !warehouseId) return {};
  try {
    const raw = storage.getItem(retryStorageKey(actorId, warehouseId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, PendingTagAlertAckRetry> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const entry = value as Partial<PendingTagAlertAckRetry> | null;
      if (
        entry &&
        entry.actorId === actorId &&
        entry.warehouseId === warehouseId &&
        typeof entry.pointId === 'string' &&
        typeof entry.alertId === 'string' &&
        typeof entry.requestId === 'string' &&
        typeof entry.note === 'string'
      ) {
        const expectedKey = buildTagAlertKey(warehouseId, entry.pointId, entry.alertId);
        if (key === expectedKey) {
          result[expectedKey] = {
            actorId,
            warehouseId,
            pointId: entry.pointId,
            alertId: entry.alertId,
            requestId: entry.requestId,
            note: entry.note,
            reloadedSinceFailure: Boolean(entry.reloadedSinceFailure),
            savedAt: typeof entry.savedAt === 'string' ? entry.savedAt : '',
          };
        }
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function writeTagAlertAckRetries(
  storage: StorageLike | null | undefined,
  actorId: string,
  warehouseId: string,
  retries: Record<string, PendingTagAlertAckRetry>,
): void {
  if (!storage || !actorId || !warehouseId) return;
  try {
    const key = retryStorageKey(actorId, warehouseId);
    if (Object.keys(retries).length === 0) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify(retries));
  } catch {
    // Ignore storage errors.
  }
}

export function reconcileTagAlertRetriesWithRows(
  current: Record<string, PendingTagAlertAckRetry>,
  rows: TagAlert[],
  warehouseId: string,
  markObservedReloaded: boolean,
): {
  next: Record<string, PendingTagAlertAckRetry>;
  resolvedKeys: string[];
} {
  const rowStatusByKey = new Map<string, TagAlertStatus>();
  for (const row of rows) {
    rowStatusByKey.set(buildTagAlertKey(warehouseId, row.evidence.pointId, row.id), row.status);
  }
  const next: Record<string, PendingTagAlertAckRetry> = {};
  const resolvedKeys: string[] = [];

  for (const [key, retry] of Object.entries(current)) {
    const status = rowStatusByKey.get(key);
    if (status === 'acknowledged') {
      resolvedKeys.push(key);
      continue;
    }
    next[key] = markObservedReloaded && status === 'open'
      ? { ...retry, reloadedSinceFailure: true }
      : retry;
  }

  return { next, resolvedKeys };
}
