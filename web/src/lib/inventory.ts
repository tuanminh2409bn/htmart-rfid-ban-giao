import { isValidIdentifier, MAX_API_BODY_BYTES, measureJsonPayloadBytes } from './dependencies.ts';
import type { StorageLike } from './receipts.ts';
import type {
  CreateInventoryCountRequest,
  InventoryCountDetail,
  PostInventoryCountRequest,
  RecordInventoryObservationsRequest,
} from './types';

type ValidationResult<T> = { ok: true; payload: T } | { ok: false; error: string };

const EPC_HEX_PATTERN = /^[0-9A-Fa-f]{2,64}$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

export function parseObservationLines(rawText: string): string[] {
  return rawText
    .split(/\r?\n/)
    .map((line) => line.replace(/[\r\n]+$/g, ''))
    .filter((line) => line.length > 0);
}

export function validateCreateInventoryCountInput(input: {
  id: string;
  warehouseId: string;
}): ValidationResult<CreateInventoryCountRequest> {
  const id = input.id.trim();
  if (!isValidIdentifier(id)) {
    return {
      ok: false,
      error:
        'Mã phiên kiểm kê không hợp lệ. Chỉ dùng 1–64 ký tự gồm chữ Latin không dấu, chữ số, dấu "-" hoặc "_".',
    };
  }
  const warehouseId = input.warehouseId.trim();
  if (!isValidIdentifier(warehouseId)) {
    return { ok: false, error: 'Chưa chọn kho kiểm kê hợp lệ.' };
  }
  return { ok: true, payload: { id, warehouseId } };
}

export function validateInventoryObservationInput(input: {
  requestId: string;
  barcodes: string[];
  epcs: string[];
}): ValidationResult<RecordInventoryObservationsRequest> {
  if (!isValidIdentifier(input.requestId)) {
    return { ok: false, error: 'Mã yêu cầu gửi lượt quét không hợp lệ.' };
  }

  const barcodes: string[] = [];
  for (const raw of input.barcodes) {
    if (!raw || raw.trim() !== raw || raw.length > 128 || CONTROL_CHAR_PATTERN.test(raw)) {
      return {
        ok: false,
        error: `Mã vạch "${raw}" không hợp lệ (không được chứa khoảng trắng đầu/cuối, ký tự điều khiển hoặc vượt 128 ký tự).`,
      };
    }
    barcodes.push(raw);
  }

  const epcs: string[] = [];
  for (const raw of input.epcs) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length % 2 !== 0 || !EPC_HEX_PATTERN.test(trimmed)) {
      return {
        ok: false,
        error: `Mã EPC "${raw}" không đúng định dạng hex hợp lệ (số ký tự hex chẵn, 2–64 ký tự).`,
      };
    }
    epcs.push(trimmed.toUpperCase());
  }

  if (barcodes.length === 0 && epcs.length === 0) {
    return { ok: false, error: 'Cần nhập hoặc quét ít nhất một mã vạch hoặc mã EPC.' };
  }

  const payload: RecordInventoryObservationsRequest = {
    requestId: input.requestId,
    ...(barcodes.length > 0 ? { barcodes } : {}),
    ...(epcs.length > 0 ? { epcs } : {}),
  };

  if (measureJsonPayloadBytes(payload) > MAX_API_BODY_BYTES) {
    return {
      ok: false,
      error: 'Lượt kiểm kê vượt giới hạn 16 KiB. Hãy tách thành nhiều lượt gửi nhỏ hơn.',
    };
  }

  return { ok: true, payload };
}

export function validatePostInventoryCountInput(input: {
  requestId: string;
  reason: string;
  adjustItemIds: string[];
  allowedItemIds: ReadonlySet<string>;
}): ValidationResult<PostInventoryCountRequest> {
  if (!isValidIdentifier(input.requestId)) {
    return { ok: false, error: 'Mã yêu cầu chốt kiểm kê không hợp lệ.' };
  }
  const reason = input.reason.trim();
  if (!reason || reason.length > 256 || CONTROL_CHAR_PATTERN.test(reason)) {
    return {
      ok: false,
      error: 'Vui lòng nhập lý do chốt kiểm kê từ 1 đến 256 ký tự và không chứa ký tự điều khiển.',
    };
  }

  const uniqueIds = Array.from(new Set(input.adjustItemIds)).sort();
  for (const itemId of uniqueIds) {
    if (!input.allowedItemIds.has(itemId)) {
      return {
        ok: false,
        error: `Cá thể "${itemId}" không thuộc danh sách chênh lệch hiện tại của phiên kiểm kê.`,
      };
    }
  }

  const payload: PostInventoryCountRequest = {
    requestId: input.requestId,
    reason,
    adjustItemIds: uniqueIds,
  };

  if (measureJsonPayloadBytes(payload) > MAX_API_BODY_BYTES) {
    return {
      ok: false,
      error: 'Yêu cầu chốt điều chỉnh vượt giới hạn 16 KiB.',
    };
  }

  return { ok: true, payload };
}

export function getAdjustableInventoryItemIds(count: InventoryCountDetail): Set<string> {
  return new Set([
    ...count.missing,
    ...count.extra,
    ...count.misplaced.map((row) => row.itemId),
  ]);
}

export function collectInventoryReconciliationWarehouses(count: InventoryCountDetail): string[] {
  const set = new Set<string>([count.warehouseId]);
  if (count.approval) {
    for (const adj of count.approval.adjustments) {
      if (adj.fromWarehouseId) set.add(adj.fromWarehouseId);
      if (adj.toWarehouseId) set.add(adj.toWarehouseId);
    }
  }
  return Array.from(set).sort();
}

export interface PersistedInventoryRetryState {
  version: 1;
  actorId: string;
  countId: string;
  warehouseId: string;
  pendingObservation?: RecordInventoryObservationsRequest;
  pendingPost?: PostInventoryCountRequest;
}

const INVENTORY_RETRY_PREFIX = 'htmart:inventory-retry:v1:';

export function inventoryRetryStorageKey(actorId: string, countId: string): string {
  return `${INVENTORY_RETRY_PREFIX}${encodeURIComponent(actorId)}:${encodeURIComponent(countId)}`;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isSavedObservation(value: unknown): value is RecordInventoryObservationsRequest {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Partial<RecordInventoryObservationsRequest>;
  if (typeof raw.requestId !== 'string' || !isValidIdentifier(raw.requestId)) return false;
  const hasBarcodes = raw.barcodes !== undefined;
  const hasEpcs = raw.epcs !== undefined;
  if (hasBarcodes && !isStringArray(raw.barcodes)) return false;
  if (hasEpcs && !isStringArray(raw.epcs)) return false;
  return (raw.barcodes?.length ?? 0) > 0 || (raw.epcs?.length ?? 0) > 0;
}

function isSavedPost(value: unknown): value is PostInventoryCountRequest {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Partial<PostInventoryCountRequest>;
  return (
    typeof raw.requestId === 'string' &&
    isValidIdentifier(raw.requestId) &&
    typeof raw.reason === 'string' &&
    raw.reason.length > 0 &&
    isStringArray(raw.adjustItemIds)
  );
}

export function readInventoryRetryState(
  storage: StorageLike | null | undefined,
  actorId: string,
  countId: string,
): PersistedInventoryRetryState | null {
  if (!storage || !actorId || !countId) return null;
  try {
    const raw = storage.getItem(inventoryRetryStorageKey(actorId, countId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedInventoryRetryState>;
    if (
      parsed.version !== 1 ||
      parsed.actorId !== actorId ||
      parsed.countId !== countId ||
      typeof parsed.warehouseId !== 'string'
    ) {
      return null;
    }

    const state: PersistedInventoryRetryState = {
      version: 1,
      actorId: parsed.actorId,
      countId: parsed.countId,
      warehouseId: parsed.warehouseId,
    };

    if (isSavedObservation(parsed.pendingObservation)) {
      state.pendingObservation = {
        requestId: parsed.pendingObservation.requestId,
        ...(parsed.pendingObservation.barcodes?.length
          ? { barcodes: [...parsed.pendingObservation.barcodes] }
          : {}),
        ...(parsed.pendingObservation.epcs?.length
          ? { epcs: [...parsed.pendingObservation.epcs] }
          : {}),
      };
    }

    if (isSavedPost(parsed.pendingPost)) {
      state.pendingPost = {
        requestId: parsed.pendingPost.requestId,
        reason: parsed.pendingPost.reason,
        adjustItemIds: [...parsed.pendingPost.adjustItemIds],
      };
    }

    if (!state.pendingObservation && !state.pendingPost) {
      return null;
    }
    return state;
  } catch {
    return null;
  }
}

export function writeInventoryRetryState(
  storage: StorageLike | null | undefined,
  state: PersistedInventoryRetryState,
): void {
  if (!storage || !state.actorId || !state.countId) return;
  const key = inventoryRetryStorageKey(state.actorId, state.countId);
  try {
    if (!state.pendingObservation && !state.pendingPost) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify(state));
  } catch {
    // Ignore storage quota / private mode errors cleanly.
  }
}

export function clearInventoryRetryField(
  storage: StorageLike | null | undefined,
  actorId: string,
  countId: string,
  field: 'pendingObservation' | 'pendingPost',
): void {
  const existing = readInventoryRetryState(storage, actorId, countId);
  if (!existing) return;
  delete existing[field];
  writeInventoryRetryState(storage, existing);
}
