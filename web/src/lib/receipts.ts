import { isValidIdentifier, MAX_API_BODY_BYTES, measureJsonPayloadBytes } from './dependencies.ts';
import { ApiError } from './errors.ts';
import type {
  AccountRole,
  CreateInboundReceiptRequest,
  CreateOutboundReceiptRequest,
  CreateTransferReceiptRequest,
  PostReceiptRequest,
  ReceiptDetail,
  ReceiptLine,
  ReceiptScanResult,
  ReceiptStatus,
  ScanReceiptBarcodeRequest,
} from './types';

export interface ReceiptStatusPresentation {
  label: string;
  code: ReceiptStatus;
  pillClass: 'neutral' | 'preview' | 'approved' | 'error';
}

export const RECEIPT_STATUS_META: Record<ReceiptStatus, ReceiptStatusPresentation> = {
  draft: { label: 'Nháp', code: 'draft', pillClass: 'neutral' },
  pending: { label: 'Chờ duyệt', code: 'pending', pillClass: 'preview' },
  posted: { label: 'Đã chốt', code: 'posted', pillClass: 'approved' },
  cancelled: { label: 'Đã hủy', code: 'cancelled', pillClass: 'error' },
  reversed: { label: 'Đã đảo', code: 'reversed', pillClass: 'error' },
};

export function isReceiptReadOnlyStatus(status: ReceiptStatus): boolean {
  return status === 'posted' || status === 'cancelled' || status === 'reversed';
}

export function canOperateReceipts(role: AccountRole): boolean {
  return role === 'operator' || role === 'manager' || role === 'admin';
}

export function canPostReceipts(role: AccountRole): boolean {
  return role === 'manager' || role === 'admin';
}

export function describeOtherReceiptType(type: 'outbound' | 'transfer'): string {
  return type === 'outbound' ? 'phiếu xuất kho (outbound)' : 'phiếu điều chuyển (transfer)';
}

export function describeReceiptType(type?: 'outbound' | 'transfer'): string {
  if (type === 'outbound') return 'phiếu xuất kho (outbound)';
  if (type === 'transfer') return 'phiếu điều chuyển (transfer)';
  return 'phiếu nhập kho (inbound)';
}

export interface DraftReceiptLineInput {
  sku: string;
  quantityText: string;
  itemIdsText?: string;
}

export interface DraftOutboundReceiptLineInput {
  sku: string;
  itemIdsText: string;
  quantityText?: string;
}

interface DraftItemReceiptInput {
  id: string;
  warehouseId: string;
  lines: DraftOutboundReceiptLineInput[];
}

type ValidationResult<T> = { ok: true; payload: T } | { ok: false; error: string };

export function itemReceiptBody(input:
  | (CreateOutboundReceiptRequest & { type: 'outbound' })
  | (CreateTransferReceiptRequest & { type: 'transfer' }),
) {
  const { id, type, warehouseId, lines } = input;
  return {
    id, type, warehouseId,
    ...(input.type === 'transfer' ? { destinationWarehouseId: input.destinationWarehouseId } : {}),
    lines: lines.map(line => line.itemIds
      ? { sku: line.sku, itemIds: line.itemIds, quantity: line.itemIds.length }
      : { sku: line.sku, quantity: line.quantity }),
  };
}

export function parseOutboundItemIds(rawText: string): string[] {
  return rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function validateReceiptItemIds(
  itemIds: string[],
  sku: string,
  rowNo: number,
  seen: Map<string, { sku: string; rowNo: number }>,
): string | null {
  if (!itemIds.length) {
    return `Dòng ${rowNo} (SKU ${sku}): Cần nhập ít nhất một mã cá thể (mỗi mã một dòng).`;
  }
  for (const itemId of itemIds) {
    if (!isValidIdentifier(itemId)) {
      return `Dòng ${rowNo} (SKU ${sku}): Mã cá thể "${itemId}" không hợp lệ (1–64 ký tự chữ Latin không dấu, chữ số, "-" hoặc "_").`;
    }
    const existing = seen.get(itemId);
    if (existing?.rowNo === rowNo) {
      return `Dòng ${rowNo} (SKU ${sku}): Mã cá thể "${itemId}" bị trùng trong cùng dòng.`;
    }
    if (existing) {
      return `Mã cá thể "${itemId}" bị trùng giữa dòng ${existing.rowNo} (SKU ${existing.sku}) và dòng ${rowNo} (SKU ${sku}). Mỗi mã cá thể chỉ được chọn một lần trên toàn phiếu.`;
    }
    seen.set(itemId, { sku, rowNo });
  }
  return null;
}

function validateItemReceiptInput(
  input: DraftItemReceiptInput,
  destinationWarehouseId?: string,
): ValidationResult<CreateOutboundReceiptRequest> {
  const label = destinationWarehouseId ? 'điều chuyển' : 'xuất';
  const id = input.id.trim();
  if (!isValidIdentifier(id)) {
    return {
      ok: false,
      error:
        `Mã phiếu ${label} không hợp lệ. Chỉ dùng 1–64 ký tự gồm chữ Latin không dấu, chữ số, dấu "-" hoặc "_".`,
    };
  }
  const warehouseId = input.warehouseId.trim();
  if (!isValidIdentifier(warehouseId)) {
    return { ok: false, error: 'Chưa chọn kho nguồn hợp lệ.' };
  }
  if (!input.lines.length) {
    return { ok: false, error: `Phiếu ${label} cần ít nhất một dòng hàng.` };
  }

  const seenSkus = new Set<string>();
  const seenItemIds = new Map<string, { sku: string; rowNo: number }>();
  const lines: CreateOutboundReceiptRequest['lines'] = [];

  for (let index = 0; index < input.lines.length; index++) {
    const rawSku = input.lines[index].sku.trim();
    const itemIds = parseOutboundItemIds(input.lines[index].itemIdsText);
    const rowNo = index + 1;

    if (!isValidIdentifier(rawSku)) {
      return {
        ok: false,
        error: `Dòng ${rowNo}: Mã SKU không hợp lệ (1–64 ký tự chữ Latin không dấu, chữ số, "-" hoặc "_").`,
      };
    }
    if (seenSkus.has(rawSku)) {
      return {
        ok: false,
        error: `Mã SKU "${rawSku}" bị trùng. Mỗi SKU chỉ được xuất hiện một lần trong phiếu.`,
      };
    }
    const quantityText = input.lines[index].quantityText;
    if (quantityText !== undefined) {
      const quantity = Number(quantityText);
      if (itemIds.length || !/^[1-9]\d*$/.test(quantityText.trim()) || !Number.isSafeInteger(quantity)) {
        return { ok: false, error: `Dòng ${rowNo} cần số lượng nguyên dương và danh sách cá thể trống.` };
      }
      seenSkus.add(rawSku);
      lines.push({ sku: rawSku, quantity });
      continue;
    }
    const itemError = validateReceiptItemIds(itemIds, rawSku, rowNo, seenItemIds);
    if (itemError) return { ok: false, error: itemError };

    seenSkus.add(rawSku);
    lines.push({ sku: rawSku, itemIds });
  }

  const payload: CreateOutboundReceiptRequest = { id, warehouseId, lines };
  const wirePayload = itemReceiptBody(destinationWarehouseId
    ? { ...payload, type: 'transfer', destinationWarehouseId }
    : { ...payload, type: 'outbound' });
  if (measureJsonPayloadBytes(wirePayload) > MAX_API_BODY_BYTES) {
    return {
      ok: false,
      error: `Nội dung phiếu ${label} vượt giới hạn 16 KiB. Hãy giảm số dòng hoặc số mã cá thể trong phiếu.`,
    };
  }

  return { ok: true, payload };
}

export function validateCreateOutboundReceiptInput(
  input: DraftItemReceiptInput,
): ValidationResult<CreateOutboundReceiptRequest> {
  return validateItemReceiptInput(input);
}

export function validateCreateTransferReceiptInput(
  input: DraftItemReceiptInput & { destinationWarehouseId: string },
): ValidationResult<CreateTransferReceiptRequest> {
  const destinationWarehouseId = input.destinationWarehouseId.trim();
  if (!isValidIdentifier(destinationWarehouseId)) {
    return { ok: false, error: 'Chưa chọn kho đích hợp lệ.' };
  }
  if (destinationWarehouseId === input.warehouseId.trim()) {
    return { ok: false, error: 'Kho nguồn và kho đích phải khác nhau.' };
  }
  const validated = validateItemReceiptInput(input, destinationWarehouseId);
  return validated.ok
    ? { ok: true, payload: { ...validated.payload, destinationWarehouseId } }
    : validated;
}

export function validateCreateReceiptInput(input: {
  id: string;
  warehouseId: string;
  lines: DraftReceiptLineInput[];
}): { ok: true; payload: CreateInboundReceiptRequest } | { ok: false; error: string } {
  const id = input.id.trim();
  if (!isValidIdentifier(id)) {
    return {
      ok: false,
      error:
        'Mã phiếu không hợp lệ. Chỉ dùng 1–64 ký tự gồm chữ Latin không dấu, chữ số, dấu "-" hoặc "_".',
    };
  }
  const warehouseId = input.warehouseId.trim();
  if (!isValidIdentifier(warehouseId)) {
    return { ok: false, error: 'Chưa chọn kho nhập hợp lệ.' };
  }
  if (!input.lines.length) {
    return { ok: false, error: 'Phiếu cần ít nhất một dòng hàng.' };
  }

  const seenSkus = new Set<string>();
  const seenItemIds = new Map<string, { sku: string; rowNo: number }>();
  const lines: CreateInboundReceiptRequest['lines'] = [];

  for (let index = 0; index < input.lines.length; index++) {
    const rawSku = input.lines[index].sku.trim();
    const { quantityText, itemIdsText } = input.lines[index];
    const rowNo = index + 1;

    if (!isValidIdentifier(rawSku)) {
      return {
        ok: false,
        error: `Dòng ${rowNo}: Mã SKU không hợp lệ (1–64 ký tự chữ Latin không dấu, chữ số, "-" hoặc "_").`,
      };
    }
    if (seenSkus.has(rawSku)) {
      return {
        ok: false,
        error: `Mã SKU "${rawSku}" bị trùng. Mỗi SKU chỉ được xuất hiện một lần trong phiếu.`,
      };
    }
    seenSkus.add(rawSku);
    if (itemIdsText !== undefined) {
      const itemIds = parseOutboundItemIds(itemIdsText);
      const itemError = validateReceiptItemIds(itemIds, rawSku, rowNo, seenItemIds);
      if (itemError) return { ok: false, error: itemError };
      lines.push({ sku: rawSku, itemIds, quantity: itemIds.length });
      continue;
    }
    const rawQty = quantityText.trim();
    if (!/^[1-9][0-9]*$/.test(rawQty)) {
      return {
        ok: false,
        error: `Dòng ${rowNo} (SKU ${rawSku}): Số lượng phải là số nguyên dương hợp lệ.`,
      };
    }
    const quantity = Number(rawQty);
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      return {
        ok: false,
        error: `Dòng ${rowNo} (SKU ${rawSku}): Số lượng vượt quá giới hạn số nguyên an toàn.`,
      };
    }

    lines.push({ sku: rawSku, quantity });
  }

  const payload: CreateInboundReceiptRequest = { id, warehouseId, lines };
  if (measureJsonPayloadBytes(payload) > MAX_API_BODY_BYTES) {
    return {
      ok: false,
      error: 'Nội dung phiếu vượt giới hạn 16 KiB. Hãy giảm số dòng hoặc số mã cá thể trong phiếu.',
    };
  }

  return { ok: true, payload };
}

export function matchReceiptWithCreateRequest(
  receipt: ReceiptDetail,
  request: CreateInboundReceiptRequest,
): { matches: boolean; reason?: string } {
  if (receipt.id !== request.id) {
    return { matches: false, reason: `mã phiếu trên máy chủ là ${receipt.id}` };
  }
  if (receipt.type === 'outbound' || receipt.type === 'transfer') {
    return {
      matches: false,
      reason: `chứng từ trên máy chủ là ${describeOtherReceiptType(receipt.type)}, không phải phiếu nhập kho`,
    };
  }
  if (receipt.warehouseId !== request.warehouseId) {
    return {
      matches: false,
      reason: `phiếu trên máy chủ thuộc kho ${receipt.warehouseId} (khác kho ${request.warehouseId} đã gửi)`,
    };
  }
  if (receipt.lines.length !== request.lines.length) {
    return {
      matches: false,
      reason: `số dòng hàng khác nhau (máy chủ có ${receipt.lines.length} dòng, yêu cầu gửi ${request.lines.length} dòng)`,
    };
  }

  const bySku = new Map(receipt.lines.map((line) => [line.sku, line]));
  for (const { sku, quantity, itemIds } of request.lines) {
    const actual = bySku.get(sku);
    if (!actual) {
      return {
        matches: false,
        reason: `thiếu mã SKU ${sku} trong phiếu đã lưu trên máy chủ`,
      };
    }
    if (actual.expected !== quantity) {
      return {
        matches: false,
        reason: `SKU ${sku} có số lượng ${actual.expected} trên máy chủ (khác ${quantity} đã gửi)`,
      };
    }
    if (Boolean(itemIds) !== Boolean(actual.itemIds)) {
      return { matches: false, reason: `SKU ${sku} trên máy chủ khác cách quản lý đã gửi` };
    }
    if (itemIds && actual.itemIds) {
      const savedIds = new Set(actual.itemIds);
      if (actual.itemIds.length !== itemIds.length || savedIds.size !== itemIds.length ||
          new Set(itemIds).size !== itemIds.length || !itemIds.every((id) => savedIds.has(id))) {
        return { matches: false, reason: `danh sách mã cá thể của SKU ${sku} trên máy chủ khác với danh sách đã gửi` };
      }
    }
  }

  return { matches: true };
}

function matchesItemReceipt(receipt: ReceiptDetail, request: CreateOutboundReceiptRequest): boolean {
  if (
    receipt.id !== request.id || receipt.warehouseId !== request.warehouseId ||
    receipt.lines.length !== request.lines.length
  ) return false;

  const bySku = new Map(receipt.lines.map((line) => [line.sku, line]));
  for (const { sku, itemIds, quantity } of request.lines) {
    const line = bySku.get(sku);
    if (!itemIds) {
      if (!line || line.itemIds !== undefined || line.expected !== quantity) return false;
      bySku.delete(sku);
      continue;
    }
    if (!line?.itemIds || line.expected !== itemIds.length || line.itemIds.length !== itemIds.length) {
      return false;
    }

    const savedIds = new Set(line.itemIds);
    if (savedIds.size !== itemIds.length || new Set(itemIds).size !== savedIds.size ||
      !itemIds.every((id) => savedIds.has(id))) return false;
    bySku.delete(sku);
  }
  return bySku.size === 0;
}

export function matchesOutboundReceipt(receipt: ReceiptDetail, request: CreateOutboundReceiptRequest): boolean {
  return receipt.type === 'outbound' && matchesItemReceipt(receipt, request);
}

export function matchesTransferReceipt(receipt: ReceiptDetail, request: CreateTransferReceiptRequest): boolean {
  return receipt.type === 'transfer' && receipt.destinationWarehouseId === request.destinationWarehouseId &&
    matchesItemReceipt(receipt, request);
}

export function explainOutboundReceiptMismatch(
  receipt: ReceiptDetail,
  request: CreateOutboundReceiptRequest,
): string {
  if (receipt.id !== request.id) {
    return `mã phiếu trên máy chủ là ${receipt.id}`;
  }
  if (receipt.type !== 'outbound') {
    return `chứng từ trên máy chủ là ${describeReceiptType(receipt.type)}, không phải phiếu xuất kho`;
  }
  if (receipt.warehouseId !== request.warehouseId) {
    return `phiếu trên máy chủ thuộc kho nguồn ${receipt.warehouseId} (khác kho ${request.warehouseId} đã gửi)`;
  }
  if (receipt.lines.length !== request.lines.length) {
    return `số dòng SKU khác nhau (máy chủ có ${receipt.lines.length} dòng, yêu cầu gửi ${request.lines.length} dòng)`;
  }

  const bySku = new Map(receipt.lines.map((line) => [line.sku, line]));
  for (const { sku, itemIds, quantity } of request.lines) {
    const line = bySku.get(sku);
    if (!line) {
      return `thiếu mã SKU ${sku} trong phiếu đã lưu trên máy chủ`;
    }
    if (!itemIds) {
      if (line.itemIds !== undefined || line.expected !== quantity) return `SKU ${sku} khác cách quản lý hoặc số lượng đã gửi`;
      continue;
    }
    if (!Array.isArray(line.itemIds)) {
      return `SKU ${sku} trên máy chủ không có danh sách mã cá thể`;
    }
    if (line.expected !== itemIds.length || line.itemIds.length !== itemIds.length) {
      return `SKU ${sku} có ${line.itemIds.length} mã cá thể trên máy chủ (khác ${itemIds.length} mã đã gửi)`;
    }
    const savedIds = new Set(line.itemIds);
    if (savedIds.size !== itemIds.length || !itemIds.every((id) => savedIds.has(id))) {
      return `danh sách mã cá thể của SKU ${sku} trên máy chủ khác với danh sách đã gửi`;
    }
  }
  return 'nội dung phiếu trên máy chủ khác với yêu cầu đã gửi';
}

export function explainTransferReceiptMismatch(
  receipt: ReceiptDetail,
  request: CreateTransferReceiptRequest,
): string {
  if (receipt.id !== request.id) {
    return `mã phiếu trên máy chủ là ${receipt.id}`;
  }
  if (receipt.type !== 'transfer') {
    return `chứng từ trên máy chủ là ${describeReceiptType(receipt.type)}, không phải phiếu điều chuyển`;
  }
  if (receipt.warehouseId !== request.warehouseId) {
    return `phiếu trên máy chủ thuộc kho nguồn ${receipt.warehouseId} (khác kho nguồn ${request.warehouseId} đã gửi)`;
  }
  if (receipt.destinationWarehouseId !== request.destinationWarehouseId) {
    return `phiếu trên máy chủ có kho đích ${receipt.destinationWarehouseId ?? 'không rõ'} (khác kho đích ${request.destinationWarehouseId} đã gửi)`;
  }
  if (receipt.lines.length !== request.lines.length) {
    return `số dòng SKU khác nhau (máy chủ có ${receipt.lines.length} dòng, yêu cầu gửi ${request.lines.length} dòng)`;
  }

  const bySku = new Map(receipt.lines.map((line) => [line.sku, line]));
  for (const { sku, itemIds, quantity } of request.lines) {
    const line = bySku.get(sku);
    if (!line) {
      return `thiếu mã SKU ${sku} trong phiếu đã lưu trên máy chủ`;
    }
    if (!itemIds) {
      if (line.itemIds !== undefined || line.expected !== quantity) return `SKU ${sku} khác cách quản lý hoặc số lượng đã gửi`;
      continue;
    }
    if (!Array.isArray(line.itemIds)) {
      return `SKU ${sku} trên máy chủ không có danh sách mã cá thể`;
    }
    if (line.expected !== itemIds.length || line.itemIds.length !== itemIds.length) {
      return `SKU ${sku} có ${line.itemIds.length} mã cá thể trên máy chủ (khác ${itemIds.length} mã đã gửi)`;
    }
    const savedIds = new Set(line.itemIds);
    if (savedIds.size !== itemIds.length || !itemIds.every((id) => savedIds.has(id))) {
      return `danh sách mã cá thể của SKU ${sku} trên máy chủ khác với danh sách đã gửi`;
    }
  }
  return 'nội dung phiếu trên máy chủ khác với yêu cầu đã gửi';
}

export interface ReceiptItemErrorDetail {
  code: string;
  id: string;
  sku?: string;
  warehouseId?: string;
}

export function extractReceiptItemErrorDetail(error: unknown): ReceiptItemErrorDetail | null {
  if (!(error instanceof ApiError) || !error.details || typeof error.details !== 'object') {
    return null;
  }
  const details = error.details as Record<string, unknown>;
  if (typeof details.id !== 'string' || !details.id) {
    return null;
  }
  return {
    code: error.code,
    id: details.id,
    ...(typeof details.sku === 'string' && details.sku ? { sku: details.sku } : {}),
    ...(typeof details.warehouseId === 'string' && details.warehouseId
      ? { warehouseId: details.warehouseId }
      : {}),
  };
}

export function extractIncompleteOutboundLines(error: unknown): ReceiptLine[] {
  if (!(error instanceof ApiError) || error.code !== 'RECEIPT_INCOMPLETE') {
    return [];
  }
  if (!Array.isArray(error.details)) {
    return [];
  }
  const rows: ReceiptLine[] = [];
  for (const item of error.details) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as ReceiptLine).sku === 'string' &&
      typeof (item as ReceiptLine).expected === 'number' &&
      typeof (item as ReceiptLine).scanned === 'number'
    ) {
      const raw = item as ReceiptLine;
      const line: ReceiptLine = {
        sku: raw.sku,
        expected: raw.expected,
        scanned: raw.scanned,
      };
      if (Array.isArray(raw.itemIds)) {
        line.itemIds = raw.itemIds.filter((id): id is string => typeof id === 'string');
      }
      if (Array.isArray(raw.missingItems)) {
        line.missingItems = raw.missingItems
          .filter(
            (m): m is { id: string; sku: string; barcode: string; epc: string } =>
              Boolean(m) &&
              typeof m === 'object' &&
              typeof m.id === 'string' &&
              typeof m.sku === 'string' &&
              typeof m.barcode === 'string' &&
              typeof m.epc === 'string',
          )
          .map((m) => ({ id: m.id, sku: m.sku, barcode: m.barcode, epc: m.epc }));
      }
      rows.push(line);
    }
  }
  return rows;
}

export function extractIncompleteReceiptLines(error: unknown): ReceiptScanResult[] {
  if (!(error instanceof ApiError) || error.code !== 'RECEIPT_INCOMPLETE') {
    return [];
  }
  if (!Array.isArray(error.details)) {
    return [];
  }
  const rows: ReceiptScanResult[] = [];
  for (const item of error.details) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as ReceiptScanResult).sku === 'string' &&
      typeof (item as ReceiptScanResult).expected === 'number' &&
      typeof (item as ReceiptScanResult).scanned === 'number'
    ) {
      const line = item as ReceiptScanResult;
      rows.push({ sku: line.sku, expected: line.expected, scanned: line.scanned });
    }
  }
  return rows;
}

export function summarizeReceiptProgress(lines: ReceiptLine[]): {
  totalExpected: number;
  totalScanned: number;
  totalMissing: number;
  isComplete: boolean;
} {
  let totalExpected = 0;
  let totalScanned = 0;
  for (const line of lines) {
    totalExpected += line.expected;
    totalScanned += line.scanned;
  }
  const totalMissing = Math.max(0, totalExpected - totalScanned);
  return {
    totalExpected,
    totalScanned,
    totalMissing,
    isComplete: lines.length > 0 && lines.every((line) => line.scanned >= line.expected),
  };
}

export interface PersistedReceiptRetryState {
  version: 1;
  actorId: string;
  receiptId: string;
  warehouseId: string;
  destinationWarehouseId?: string;
  pendingScan?: ScanReceiptBarcodeRequest;
  queuedScans?: ScanReceiptBarcodeRequest[];
  pendingPost?: PostReceiptRequest;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const RETRY_KEY_PREFIX = 'htmart:receipt-retry:v1:';

export function receiptRetryStorageKey(actorId: string, receiptId: string): string {
  return `${RETRY_KEY_PREFIX}${encodeURIComponent(actorId)}:${encodeURIComponent(receiptId)}`;
}

function isSavedScan(scan: unknown): scan is ScanReceiptBarcodeRequest {
  if (!scan || typeof scan !== 'object') return false;
  const { requestId, barcode } = scan as Partial<ScanReceiptBarcodeRequest>;
  return typeof requestId === 'string' && isValidIdentifier(requestId) &&
    typeof barcode === 'string' && barcode.length > 0;
}

export function readReceiptRetryState(
  storage: StorageLike | null | undefined,
  actorId: string,
  receiptId: string,
): PersistedReceiptRetryState | null {
  if (!storage || !actorId || !receiptId) return null;
  try {
    const raw = storage.getItem(receiptRetryStorageKey(actorId, receiptId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedReceiptRetryState>;
    if (
      parsed.version !== 1 ||
      parsed.actorId !== actorId ||
      parsed.receiptId !== receiptId ||
      typeof parsed.warehouseId !== 'string'
    ) {
      return null;
    }

    const state: PersistedReceiptRetryState = {
      version: 1,
      actorId: parsed.actorId,
      receiptId: parsed.receiptId,
      warehouseId: parsed.warehouseId,
      ...(typeof parsed.destinationWarehouseId === 'string' && parsed.destinationWarehouseId
        ? { destinationWarehouseId: parsed.destinationWarehouseId }
        : {}),
    };

    if (isSavedScan(parsed.pendingScan)) {
      const { requestId, barcode } = parsed.pendingScan;
      state.pendingScan = { requestId, barcode };
    }

    if (Array.isArray(parsed.queuedScans)) {
      const queuedScans = parsed.queuedScans.filter(isSavedScan).map(({ requestId, barcode }) => ({ requestId, barcode }));
      if (queuedScans.length > 0) state.queuedScans = queuedScans;
    }

    if (
      parsed.pendingPost &&
      typeof parsed.pendingPost.requestId === 'string' &&
      isValidIdentifier(parsed.pendingPost.requestId)
    ) {
      state.pendingPost = {
        requestId: parsed.pendingPost.requestId,
      };
    }

    if (!state.pendingScan && !state.pendingPost && !state.queuedScans?.length) {
      return null;
    }
    return state;
  } catch {
    return null;
  }
}

export function writeReceiptRetryState(
  storage: StorageLike | null | undefined,
  state: PersistedReceiptRetryState,
): void {
  if (!storage || !state.actorId || !state.receiptId) return;
  const key = receiptRetryStorageKey(state.actorId, state.receiptId);
  try {
    if (!state.pendingScan && !state.pendingPost && !state.queuedScans?.length) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify(state));
  } catch {
    // Ignore storage quota/private mode errors cleanly.
  }
}

export function clearReceiptRetryField(
  storage: StorageLike | null | undefined,
  actorId: string,
  receiptId: string,
  field: 'pendingScan' | 'pendingPost',
): void {
  const existing = readReceiptRetryState(storage, actorId, receiptId);
  if (!existing) return;
  delete existing[field];
  writeReceiptRetryState(storage, existing);
}
