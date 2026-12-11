import { isValidIdentifier, MAX_API_BODY_BYTES, measureJsonPayloadBytes } from './dependencies.ts';
import type { StorageLike } from './receipts.ts';
import type {
  AccountRole,
  AcknowledgeStockAlertRequest,
  SetStockAlertRuleRequest,
  StockAlert,
  StockAlertEvent,
} from './types';

export const ALERTS_PER_PAGE = 10;
export const RULES_PER_PAGE = 10;

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const NON_NEGATIVE_INTEGER_PATTERN = /^\d+$/;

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

export interface StockAlertStatusPresentation {
  label: string;
  code: StockAlert['status'];
  pillClass: 'error' | 'preview' | 'approved';
}

export const STOCK_ALERT_STATUS_META: Record<StockAlert['status'], StockAlertStatusPresentation> = {
  open: { label: 'Đang mở', code: 'open', pillClass: 'error' },
  acknowledged: { label: 'Đã xác nhận', code: 'acknowledged', pillClass: 'preview' },
  recovered: { label: 'Đã phục hồi', code: 'recovered', pillClass: 'approved' },
};

export interface StockAlertEventPresentation {
  label: string;
  pillClass: 'error' | 'preview' | 'info' | 'approved';
}

export const STOCK_ALERT_EVENT_META: Record<StockAlertEvent['type'], StockAlertEventPresentation> = {
  opened: { label: 'Mở cảnh báo', pillClass: 'error' },
  acknowledged: { label: 'Đã xác nhận', pillClass: 'preview' },
  thresholdChanged: { label: 'Đổi ngưỡng', pillClass: 'info' },
  recovered: { label: 'Đã phục hồi', pillClass: 'approved' },
};

export function canSetStockAlertRule(role: AccountRole): boolean {
  return role === 'manager' || role === 'admin';
}

export function canAcknowledgeStockAlert(role: AccountRole): boolean {
  return role === 'operator' || role === 'manager' || role === 'admin';
}

export function formatAlertDateTimeVi(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return vietnamDateTimeFormatter.format(date);
}

export function getLatestAcknowledgement(alert: StockAlert): StockAlertEvent | null {
  for (let i = alert.history.length - 1; i >= 0; i -= 1) {
    const event = alert.history[i];
    if (event.type === 'acknowledged') {
      return event;
    }
  }
  return null;
}

export function getLatestAlertEvent(alert: StockAlert): StockAlertEvent | null {
  return alert.history.length > 0 ? alert.history[alert.history.length - 1] : null;
}

export interface StockAlertSummary {
  total: number;
  open: number;
  acknowledged: number;
  recovered: number;
}

export function summarizeStockAlerts(alerts: StockAlert[]): StockAlertSummary {
  let open = 0;
  let acknowledged = 0;
  let recovered = 0;
  for (const alert of alerts) {
    if (alert.status === 'open') open += 1;
    else if (alert.status === 'acknowledged') acknowledged += 1;
    else if (alert.status === 'recovered') recovered += 1;
  }
  return { total: alerts.length, open, acknowledged, recovered };
}

export type StockAlertStatusFilter = 'all' | StockAlert['status'];

export function filterStockAlerts(
  alerts: StockAlert[],
  filters: { status: StockAlertStatusFilter; query: string },
): StockAlert[] {
  const normalizedQuery = filters.query.trim().toLowerCase();
  return alerts.filter((alert) => {
    if (filters.status !== 'all' && alert.status !== filters.status) {
      return false;
    }
    if (!normalizedQuery) return true;
    return (
      alert.sku.toLowerCase().includes(normalizedQuery) ||
      alert.id.toLowerCase().includes(normalizedQuery)
    );
  });
}

export interface PaginatedSlice<T> {
  page: number;
  pageCount: number;
  startIndex: number;
  endIndex: number;
  items: T[];
}

export function paginateItems<T>(items: T[], requestedPage: number, pageSize: number): PaginatedSlice<T> {
  const safeSize = Math.max(1, Math.floor(pageSize));
  const pageCount = Math.max(1, Math.ceil(items.length / safeSize));
  const page = Math.min(Math.max(1, Math.floor(requestedPage) || 1), pageCount);
  const startIndex = (page - 1) * safeSize;
  const pageItems = items.slice(startIndex, startIndex + safeSize);
  return {
    page,
    pageCount,
    startIndex,
    endIndex: startIndex + pageItems.length,
    items: pageItems,
  };
}

export type RuleValidationResult =
  | { ok: true; payload: SetStockAlertRuleRequest }
  | { ok: false; field: 'sku' | 'threshold' | 'requestId'; error: string };

export function validateSetStockAlertRuleInput(input: {
  sku: string;
  thresholdText: string;
  requestId: string;
}): RuleValidationResult {
  if (!isValidIdentifier(input.requestId)) {
    return { ok: false, field: 'requestId', error: 'Mã yêu cầu đặt ngưỡng không hợp lệ.' };
  }

  const sku = input.sku.trim();
  if (!sku || !isValidIdentifier(sku)) {
    return {
      ok: false,
      field: 'sku',
      error:
        'Mã SKU không hợp lệ. Chỉ dùng 1–64 ký tự gồm chữ Latin không dấu, chữ số, dấu "-" hoặc "_".',
    };
  }

  const thresholdText = input.thresholdText.trim();
  if (!NON_NEGATIVE_INTEGER_PATTERN.test(thresholdText)) {
    return {
      ok: false,
      field: 'threshold',
      error: 'Ngưỡng tồn phải là số nguyên từ 0 trở lên.',
    };
  }

  const threshold = Number(thresholdText);
  if (!Number.isSafeInteger(threshold) || threshold < 0) {
    return {
      ok: false,
      field: 'threshold',
      error: 'Ngưỡng tồn phải là số nguyên an toàn từ 0 trở lên.',
    };
  }

  const payload: SetStockAlertRuleRequest = {
    sku,
    threshold,
    requestId: input.requestId,
  };

  if (measureJsonPayloadBytes(payload) > MAX_API_BODY_BYTES) {
    return {
      ok: false,
      field: 'sku',
      error: 'Yêu cầu đặt ngưỡng vượt giới hạn dung lượng.',
    };
  }

  return { ok: true, payload };
}

export type AcknowledgeValidationResult =
  | { ok: true; payload: AcknowledgeStockAlertRequest }
  | { ok: false; field: 'note' | 'alertId' | 'requestId'; error: string };

export function validateAcknowledgeStockAlertInput(input: {
  alertId: string;
  note: string;
  requestId: string;
}): AcknowledgeValidationResult {
  if (!isValidIdentifier(input.alertId)) {
    return { ok: false, field: 'alertId', error: 'Mã cảnh báo không hợp lệ.' };
  }

  if (!isValidIdentifier(input.requestId)) {
    return { ok: false, field: 'requestId', error: 'Mã yêu cầu xác nhận không hợp lệ.' };
  }

  const note = input.note.trim();
  if (!note || note.length > 256 || CONTROL_CHAR_PATTERN.test(note)) {
    return {
      ok: false,
      field: 'note',
      error: 'Nhập ghi chú xử lý từ 1 đến 256 ký tự trên một dòng (không xuống dòng hoặc ký tự điều khiển).',
    };
  }

  const payload: AcknowledgeStockAlertRequest = {
    alertId: input.alertId,
    requestId: input.requestId,
    note,
  };

  if (measureJsonPayloadBytes(payload) > MAX_API_BODY_BYTES) {
    return {
      ok: false,
      field: 'note',
      error: 'Yêu cầu xác nhận cảnh báo vượt giới hạn dung lượng.',
    };
  }

  return { ok: true, payload };
}

export interface PersistedAlertRetryState {
  version: 1;
  actorId: string;
  warehouseId: string;
  pendingRule?: SetStockAlertRuleRequest;
  pendingAcks?: Record<string, AcknowledgeStockAlertRequest>;
}

const ALERT_RETRY_PREFIX = 'htmart:stock-alerts-retry:v1:';

export function alertRetryStorageKey(actorId: string, warehouseId: string): string {
  return `${ALERT_RETRY_PREFIX}${encodeURIComponent(actorId)}:${encodeURIComponent(warehouseId)}`;
}

function isSavedRuleRequest(value: unknown): value is SetStockAlertRuleRequest {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Partial<SetStockAlertRuleRequest>;
  return (
    typeof raw.sku === 'string' &&
    isValidIdentifier(raw.sku) &&
    typeof raw.threshold === 'number' &&
    Number.isSafeInteger(raw.threshold) &&
    raw.threshold >= 0 &&
    typeof raw.requestId === 'string' &&
    isValidIdentifier(raw.requestId)
  );
}

function isSavedAckRequest(value: unknown): value is AcknowledgeStockAlertRequest {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Partial<AcknowledgeStockAlertRequest>;
  return (
    typeof raw.alertId === 'string' &&
    isValidIdentifier(raw.alertId) &&
    typeof raw.requestId === 'string' &&
    isValidIdentifier(raw.requestId) &&
    typeof raw.note === 'string' &&
    raw.note.length > 0 &&
    raw.note.length <= 256 &&
    raw.note.trim() === raw.note &&
    !CONTROL_CHAR_PATTERN.test(raw.note)
  );
}

export function readAlertRetryState(
  storage: StorageLike | null | undefined,
  actorId: string,
  warehouseId: string,
): PersistedAlertRetryState | null {
  if (!storage || !actorId || !warehouseId) return null;
  try {
    const raw = storage.getItem(alertRetryStorageKey(actorId, warehouseId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedAlertRetryState>;
    if (
      parsed.version !== 1 ||
      parsed.actorId !== actorId ||
      parsed.warehouseId !== warehouseId
    ) {
      return null;
    }

    const state: PersistedAlertRetryState = {
      version: 1,
      actorId: parsed.actorId,
      warehouseId: parsed.warehouseId,
    };

    if (isSavedRuleRequest(parsed.pendingRule)) {
      state.pendingRule = { ...parsed.pendingRule };
    }

    if (parsed.pendingAcks && typeof parsed.pendingAcks === 'object') {
      const validAcks: Record<string, AcknowledgeStockAlertRequest> = {};
      for (const [alertId, entry] of Object.entries(parsed.pendingAcks)) {
        if (isSavedAckRequest(entry) && entry.alertId === alertId) {
          validAcks[alertId] = { ...entry };
        }
      }
      if (Object.keys(validAcks).length > 0) {
        state.pendingAcks = validAcks;
      }
    }

    if (!state.pendingRule && !state.pendingAcks) {
      return null;
    }
    return state;
  } catch {
    return null;
  }
}

export function writeAlertRetryState(
  storage: StorageLike | null | undefined,
  state: PersistedAlertRetryState,
): void {
  if (!storage || !state.actorId || !state.warehouseId) return;
  const key = alertRetryStorageKey(state.actorId, state.warehouseId);
  try {
    const hasAcks = Boolean(state.pendingAcks && Object.keys(state.pendingAcks).length > 0);
    if (!state.pendingRule && !hasAcks) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private mode errors cleanly.
  }
}

export function savePendingAlertRuleRetry(
  storage: StorageLike | null | undefined,
  actorId: string,
  warehouseId: string,
  payload: SetStockAlertRuleRequest | null,
): void {
  const existing = readAlertRetryState(storage, actorId, warehouseId) ?? {
    version: 1 as const,
    actorId,
    warehouseId,
  };
  if (payload) {
    existing.pendingRule = { ...payload };
  } else {
    delete existing.pendingRule;
  }
  writeAlertRetryState(storage, existing);
}

export function savePendingAlertAckRetry(
  storage: StorageLike | null | undefined,
  actorId: string,
  warehouseId: string,
  alertId: string,
  payload: AcknowledgeStockAlertRequest | null,
): void {
  const existing = readAlertRetryState(storage, actorId, warehouseId) ?? {
    version: 1 as const,
    actorId,
    warehouseId,
  };
  const nextAcks = { ...(existing.pendingAcks ?? {}) };
  if (payload) {
    nextAcks[alertId] = { ...payload };
  } else {
    delete nextAcks[alertId];
  }
  if (Object.keys(nextAcks).length > 0) {
    existing.pendingAcks = nextAcks;
  } else {
    delete existing.pendingAcks;
  }
  writeAlertRetryState(storage, existing);
}

export function pruneResolvedAlertAckRetries(
  pendingAcks: Record<string, AcknowledgeStockAlertRequest>,
  alerts: StockAlert[],
): {
  remaining: Record<string, AcknowledgeStockAlertRequest>;
  resolvedAlertIds: string[];
} {
  const statusById = new Map(alerts.map((alert) => [alert.id, alert.status]));
  const remaining: Record<string, AcknowledgeStockAlertRequest> = {};
  const resolvedAlertIds: string[] = [];

  for (const [alertId, payload] of Object.entries(pendingAcks)) {
    const status = statusById.get(alertId);
    if (status === 'open') {
      remaining[alertId] = payload;
    } else {
      resolvedAlertIds.push(alertId);
    }
  }

  return { remaining, resolvedAlertIds };
}
