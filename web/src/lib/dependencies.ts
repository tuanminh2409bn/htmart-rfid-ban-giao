import type { AccountRole, ApprovalConflictItem, CatalogImportRow } from './types';

export const MAX_API_BODY_BYTES = 16 * 1024;
export const EXPECTED_CSV_HEADER = 'type,sku,barcode,itemId,epc,quantity,name,unit,group';
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export interface DependencyRef {
  line: number;
  kind: 'sku' | 'item';
  code: string;
}

export interface RowDependencyInfo {
  dependsOn: DependencyRef[];
  dependedBy: number[];
}

export interface MissingDependencyIssue {
  line: number;
  rowType: string;
  sku: string;
  missing: DependencyRef[];
}

export interface PartitionedBatchRows {
  effectiveErrorLines: Set<number>;
  errorRows: CatalogImportRow[];
  validRows: CatalogImportRow[];
  selectableLines: Set<number>;
}

export interface AsyncSequenceGuard {
  next: () => number;
  isCurrent: (seq: number) => boolean;
  invalidate: () => void;
}

export function createAsyncSequenceGuard(): AsyncSequenceGuard {
  let current = 0;
  return {
    next: () => ++current,
    isCurrent: (seq: number) => seq === current,
    invalidate: () => {
      current += 1;
    },
  };
}

export function isValidIdentifier(value: string): boolean {
  return IDENTIFIER_PATTERN.test(value);
}

export function measureJsonPayloadBytes(payload: unknown): number {
  return new TextEncoder().encode(JSON.stringify(payload)).length;
}

export function generateBatchId(prefix = 'LO'): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${stamp}-${suffix}`;
}

export function generateRequestId(prefix = 'DUYET'): string {
  const suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${prefix}-${Date.now()}-${suffix}`;
}

export function partitionBatchRows(
  rows: CatalogImportRow[],
  conflictErrors: ReadonlyMap<number, ApprovalConflictItem> = new Map(),
): PartitionedBatchRows {
  const effectiveErrorLines = new Set<number>();
  const errorRows: CatalogImportRow[] = [];
  const validRows: CatalogImportRow[] = [];
  const selectableLines = new Set<number>();

  for (const row of rows) {
    if (row.error || conflictErrors.has(row.line)) {
      effectiveErrorLines.add(row.line);
      errorRows.push(row);
    } else {
      validRows.push(row);
      selectableLines.add(row.line);
    }
  }

  return { effectiveErrorLines, errorRows, validRows, selectableLines };
}

export function analyzeBatchDependencies(
  rows: CatalogImportRow[],
  excludedLines: ReadonlySet<number> = new Set(),
): Map<number, RowDependencyInfo> {
  const info = new Map<number, RowDependencyInfo>();
  const skuLineBySku = new Map<string, number>();
  const itemLineById = new Map<string, { line: number; sku: string }>();

  for (const row of rows) {
    info.set(row.line, { dependsOn: [], dependedBy: [] });
    if (row.error || excludedLines.has(row.line) || !row.values) continue;
    if (row.values.type === 'sku' && row.values.sku) {
      if (!skuLineBySku.has(row.values.sku)) {
        skuLineBySku.set(row.values.sku, row.line);
      }
    }
    if (row.values.type === 'item' && row.values.itemId) {
      if (!itemLineById.has(row.values.itemId)) {
        itemLineById.set(row.values.itemId, { line: row.line, sku: row.values.sku });
      }
    }
  }

  for (const row of rows) {
    if (row.error || excludedLines.has(row.line) || !row.values) continue;
    const { type, sku, itemId } = row.values;
    const deps: DependencyRef[] = [];

    if (type === 'barcode' || type === 'item' || type === 'opening') {
      const skuLine = skuLineBySku.get(sku);
      if (skuLine !== undefined && skuLine !== row.line) {
        deps.push({ line: skuLine, kind: 'sku', code: sku });
      }
    }

    if (type === 'opening' && itemId) {
      const itemRef = itemLineById.get(itemId);
      if (itemRef && itemRef.line !== row.line) {
        deps.push({ line: itemRef.line, kind: 'item', code: itemId });
      }
    }

    deps.sort((a, b) => a.line - b.line);
    const current = info.get(row.line)!;
    current.dependsOn = deps;
    for (const dep of deps) {
      info.get(dep.line)?.dependedBy.push(row.line);
    }
  }

  return info;
}

export function expandLinesWithDependencies(
  rows: CatalogImportRow[],
  selectedLines: Iterable<number>,
  excludedLines: ReadonlySet<number> = new Set(),
): Set<number> {
  const deps = analyzeBatchDependencies(rows, excludedLines);
  const validLines = new Set(
    rows.filter((r) => !r.error && !excludedLines.has(r.line)).map((r) => r.line),
  );
  const result = new Set<number>();
  const queue: number[] = [];

  for (const line of selectedLines) {
    if (validLines.has(line) && !result.has(line)) {
      result.add(line);
      queue.push(line);
    }
  }

  while (queue.length > 0) {
    const line = queue.shift()!;
    const entry = deps.get(line);
    if (!entry) continue;
    for (const dep of entry.dependsOn) {
      if (validLines.has(dep.line) && !result.has(dep.line)) {
        result.add(dep.line);
        queue.push(dep.line);
      }
    }
  }

  return result;
}

export function findMissingDependencies(
  rows: CatalogImportRow[],
  selectedLines: Set<number>,
  excludedLines: ReadonlySet<number> = new Set(),
): MissingDependencyIssue[] {
  const deps = analyzeBatchDependencies(rows, excludedLines);
  const issues: MissingDependencyIssue[] = [];

  for (const row of rows) {
    if (!selectedLines.has(row.line) || row.error || excludedLines.has(row.line) || !row.values) {
      continue;
    }
    const entry = deps.get(row.line);
    if (!entry || entry.dependsOn.length === 0) continue;
    const missing = entry.dependsOn.filter((dep) => !selectedLines.has(dep.line));
    if (missing.length > 0) {
      issues.push({
        line: row.line,
        rowType: row.values.type,
        sku: row.values.sku,
        missing,
      });
    }
  }

  return issues;
}

export function formatRoleLabel(role: AccountRole): string {
  switch (role) {
    case 'admin':
      return 'Quản trị';
    case 'manager':
      return 'Quản lý kho';
    case 'operator':
      return 'Nhân viên kho';
    case 'viewer':
      return 'Chỉ xem';
  }
}

export function formatRowTypeLabel(type?: string): string {
  switch (type) {
    case 'sku':
      return 'SKU';
    case 'barcode':
      return 'Mã vạch';
    case 'item':
      return 'Cá thể RFID';
    case 'opening':
      return 'Tồn đầu kỳ';
    default:
      return type || 'Không rõ';
  }
}

export function formatNumberVi(value: number | bigint): string {
  return new Intl.NumberFormat('vi-VN').format(value);
}

export function formatSignedQuantity(value: number | bigint): string {
  if (value > 0) return `+${formatNumberVi(value)}`;
  if (value < 0) return `−${formatNumberVi(-value)}`;
  return '0';
}

export function formatBytesVi(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return `${kb.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} KiB`;
}

export function formatDateTimeVi(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}
