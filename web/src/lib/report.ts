import type { StockMovementReportRow } from './types';

type StockMovementTotals = Record<Exclude<keyof StockMovementReportRow, 'sku'>, bigint>;

export interface StockMovementFilters {
  sku?: string;
  fromDate?: string;
  toDate?: string;
}

export type ReportDateRangeValidation =
  | { ok: true; fromDate?: string; toDate?: string }
  | { ok: false; field: 'fromDate' | 'toDate'; message: string };

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeReportSkuFilter(raw: string): string | undefined {
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function isValidReportDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value) || value.startsWith('0000-')) {
    return false;
  }
  const utcMidnight = Date.parse(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(utcMidnight) &&
    new Date(utcMidnight).toISOString().slice(0, 10) === value
  );
}

export function validateReportDateRange(
  rawFromDate: string,
  rawToDate: string,
): ReportDateRangeValidation {
  const fromDate = rawFromDate.trim();
  const toDate = rawToDate.trim();

  if (!fromDate && !toDate) {
    return { ok: true };
  }
  if (!fromDate) {
    return {
      ok: false,
      field: 'fromDate',
      message: 'Vui lòng chọn Từ ngày hoặc để trống cả hai ô để xem toàn bộ lịch sử.',
    };
  }
  if (!toDate) {
    return {
      ok: false,
      field: 'toDate',
      message: 'Vui lòng chọn Đến ngày hoặc để trống cả hai ô để xem toàn bộ lịch sử.',
    };
  }
  if (!isValidReportDate(fromDate)) {
    return {
      ok: false,
      field: 'fromDate',
      message: 'Từ ngày không hợp lệ. Vui lòng chọn ngày theo định dạng YYYY-MM-DD.',
    };
  }
  if (!isValidReportDate(toDate)) {
    return {
      ok: false,
      field: 'toDate',
      message: 'Đến ngày không hợp lệ. Vui lòng chọn ngày theo định dạng YYYY-MM-DD.',
    };
  }
  if (fromDate > toDate) {
    return {
      ok: false,
      field: 'fromDate',
      message: 'Từ ngày không được sau Đến ngày. Vui lòng kiểm tra lại kỳ báo cáo.',
    };
  }
  return { ok: true, fromDate, toDate };
}

export function buildStockMovementFilters(
  rawSku: string,
  fromDate?: string,
  toDate?: string,
): StockMovementFilters {
  const filters: StockMovementFilters = {};
  const sku = normalizeReportSkuFilter(rawSku);
  if (sku !== undefined) {
    filters.sku = sku;
  }
  if (fromDate && toDate) {
    filters.fromDate = fromDate;
    filters.toDate = toDate;
  }
  return filters;
}

export function buildStockMovementReportKey(
  warehouseId: string,
  filters: StockMovementFilters,
): string {
  return JSON.stringify([
    warehouseId,
    filters.sku ?? '',
    filters.fromDate ?? '',
    filters.toDate ?? '',
  ]);
}

export function formatReportDateVi(isoDate: string): string {
  if (!ISO_DATE_PATTERN.test(isoDate)) return isoDate;
  const [year, month, day] = isoDate.split('-');
  return `${day}/${month}/${year}`;
}

export function summarizeStockMovementRows(rows: StockMovementReportRow[]): StockMovementTotals {
  return rows.reduce<StockMovementTotals>(
    (totals, row) => ({
      opening: totals.opening + BigInt(row.opening),
      inbound: totals.inbound + BigInt(row.inbound),
      outbound: totals.outbound + BigInt(row.outbound),
      transferIn: totals.transferIn + BigInt(row.transferIn),
      transferOut: totals.transferOut + BigInt(row.transferOut),
      adjustment: totals.adjustment + BigInt(row.adjustment),
      closing: totals.closing + BigInt(row.closing),
    }),
    {
      opening: 0n,
      inbound: 0n,
      outbound: 0n,
      transferIn: 0n,
      transferOut: 0n,
      adjustment: 0n,
      closing: 0n,
    },
  );
}
