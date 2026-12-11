'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconArrowLeft,
  IconArrowRight,
  IconCheckCircle,
  IconClock,
  IconDownload,
  IconLayers,
  IconRefresh,
  IconSearch,
  IconShieldAlert,
  IconTransfer,
  IconWarningTriangle,
} from '@/components/Icons';
import { useSession } from '@/context/SessionContext';
import { htmartApi } from '@/lib/api';
import { formatNumberVi, formatSignedQuantity } from '@/lib/dependencies';
import { ApiError, formatApiError, isAbortError } from '@/lib/errors';
import {
  buildStockMovementFilters,
  buildStockMovementReportKey,
  formatReportDateVi,
  normalizeReportSkuFilter,
  validateReportDateRange,
  type StockMovementFilters,
} from '@/lib/report';
import type {
  StockTransactionReportResponse,
  StockTransactionReportRow,
} from '@/lib/types';

interface LoadedTransactionsState {
  key: string;
  report: StockTransactionReportResponse;
}

interface TransactionsErrorState {
  key: string;
  status: number;
  code: string;
  message: string;
}

interface ExportErrorState {
  code: string;
  message: string;
}

interface FilterValidationErrorState {
  field: 'fromDate' | 'toDate';
  message: string;
}

const emptyDateDraft = { fromDate: '', toDate: '', hasBadInput: false };
const rowsPerPage = 50;
// Use the same breakpoint as the shared desktop-table and mobile-card-list styles.
const mobileRowsQuery = '(max-width: 767px)';
const vietnamDateTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function subscribeMobileRows(onChange: () => void) {
  const media = window.matchMedia(mobileRowsQuery);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function matchesMobileRows() {
  return window.matchMedia(mobileRowsQuery).matches;
}

function serverMobileRows() {
  return false;
}

const TRANSACTION_TYPE_META: Record<
  StockTransactionReportRow['type'],
  { label: string; pillClass: string }
> = {
  opening: { label: 'Nạp tồn đầu kỳ', pillClass: 'neutral' },
  inbound: { label: 'Nhập', pillClass: 'approved' },
  outbound: { label: 'Xuất', pillClass: 'preview' },
  transferIn: { label: 'Chuyển đến', pillClass: 'info' },
  transferOut: { label: 'Chuyển đi', pillClass: 'info' },
  adjustment: { label: 'Điều chỉnh kiểm kê', pillClass: 'accent' },
};

function replaceTransactionReportUrl(warehouseId: string) {
  const url = warehouseId
    ? `/reports/stock-transactions?warehouse=${encodeURIComponent(warehouseId)}`
    : '/reports/stock-transactions';
  window.history.replaceState(null, '', url);
}

function formatPeriodSummary(fromDate?: string, toDate?: string): string | null {
  if (!fromDate || !toDate) return null;
  if (fromDate === toDate) {
    return `Ngày ${formatReportDateVi(fromDate)}`;
  }
  return `${formatReportDateVi(fromDate)} – ${formatReportDateVi(toDate)}`;
}

function formatVietnamDateTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : vietnamDateTime.format(date);
}

function quantityClassName(value: number | bigint): string {
  if (value > 0) return 'num report-adj-positive';
  if (value < 0) return 'num report-adj-negative';
  return 'num';
}

function getDocumentReference(row: StockTransactionReportRow): { kind: string; id: string } | null {
  if (row.receiptId) return { kind: 'Phiếu', id: row.receiptId };
  if (row.catalogImportId) return { kind: 'Lô CSV', id: row.catalogImportId };
  if (row.inventoryCountId) return { kind: 'Kiểm kê', id: row.inventoryCountId };
  return null;
}

function renderTransactionTypeBadge(type: StockTransactionReportRow['type']) {
  const meta = TRANSACTION_TYPE_META[type];
  return (
    <span className={`status-pill ${meta.pillClass}`}>
      {type === 'inbound' ? (
        <IconCheckCircle size={12} />
      ) : type === 'outbound' ? (
        <IconArrowRight size={12} />
      ) : type === 'transferIn' ? (
        <IconArrowLeft size={12} />
      ) : type === 'transferOut' ? (
        <IconTransfer size={12} />
      ) : type === 'adjustment' ? (
        <IconWarningTriangle size={12} />
      ) : (
        <IconLayers size={12} />
      )}
      <span>{meta.label}</span>
    </span>
  );
}

function StockTransactionReportContent({
  warehouseId,
  fallbackWarehouseId,
  onSelectPermittedWarehouse,
}: {
  warehouseId: string;
  fallbackWarehouseId: string;
  onSelectPermittedWarehouse: (nextWarehouseId: string) => void;
}) {
  const { token, user, handleUnauthorized } = useSession();

  const [skuInput, setSkuInput] = useState('');
  const [dateDraft, setDateDraft] = useState(emptyDateDraft);
  const [filterError, setFilterError] = useState<FilterValidationErrorState | null>(null);

  const [activeFilters, setActiveFilters] = useState<StockMovementFilters>({});
  const activeKey = useMemo(
    () => buildStockMovementReportKey(warehouseId, activeFilters),
    [warehouseId, activeFilters],
  );

  const [loaded, setLoaded] = useState<LoadedTransactionsState | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<TransactionsErrorState | null>(null);
  const [page, setPage] = useState(1);
  const isMobileLayout = useSyncExternalStore(subscribeMobileRows, matchesMobileRows, serverMobileRows);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<ExportErrorState | null>(null);

  const reportSeqRef = useRef(0);
  const reportAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const refreshButtonRef = useRef<HTMLButtonElement>(null);
  const exportButtonRef = useRef<HTMLButtonElement>(null);
  const skuInputRef = useRef<HTMLInputElement>(null);
  const fromDateInputRef = useRef<HTMLInputElement>(null);
  const toDateInputRef = useRef<HTMLInputElement>(null);

  const fetchReport = useCallback(
    async (targetWarehouseId: string, filters: StockMovementFilters) => {
      reportAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      exportAbortRef.current = null;
      setExporting(false);
      setExportError(null);

      if (!token || !targetWarehouseId) {
        setLoaded(null);
        setLoadError(null);
        setLoading(false);
        return;
      }

      const controller = new AbortController();
      reportAbortRef.current = controller;
      const seq = ++reportSeqRef.current;
      const requestKey = buildStockMovementReportKey(targetWarehouseId, filters);

      // Clear previous warehouse / SKU / period rows immediately while waiting.
      setLoaded(null);
      setLoadError(null);
      setLoading(true);

      try {
        const result = await htmartApi.getStockTransactionReport(token, targetWarehouseId, {
          ...filters,
          signal: controller.signal,
          onUnauthorized: handleUnauthorized,
        });
        if (controller.signal.aborted || seq !== reportSeqRef.current) return;
        setLoaded({ key: requestKey, report: result });
        setPage((current) => Math.min(current, Math.max(1, Math.ceil(result.rows.length / rowsPerPage))));
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error) || seq !== reportSeqRef.current) return;
        setLoaded(null);
        const status = error instanceof ApiError ? error.status : 0;
        const code = error instanceof ApiError ? error.code : '';
        setLoadError({
          key: requestKey,
          status,
          code,
          message: formatApiError(error, 'general'),
        });
      } finally {
        if (reportAbortRef.current === controller) reportAbortRef.current = null;
        if (!controller.signal.aborted && seq === reportSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [token, handleUnauthorized],
  );

  useEffect(() => {
    setPage(1);
    void fetchReport(warehouseId, activeFilters);
    return () => {
      reportAbortRef.current?.abort();
      exportAbortRef.current?.abort();
    };
  }, [warehouseId, activeFilters, fetchReport]);

  const activeReport = useMemo(() => {
    if (!loaded || loaded.key !== activeKey) return null;
    return loaded.report;
  }, [loaded, activeKey]);

  const activeError = loadError?.key === activeKey ? loadError : null;
  const isWaiting = loading || (Boolean(warehouseId) && !activeError && activeReport === null);
  const rows = activeReport?.rows ?? [];
  const pageCount = Math.ceil(rows.length / rowsPerPage);
  const pageStart = (page - 1) * rowsPerPage;
  const visibleRows = rows.slice(pageStart, pageStart + rowsPerPage);

  const summary = useMemo(() => {
    let totalIn = 0n;
    let totalOut = 0n;
    let reversalCount = 0;
    for (const row of rows) {
      const qty = BigInt(row.quantity);
      if (qty > 0n) totalIn += qty;
      else if (qty < 0n) totalOut += -qty;
      if (row.reversalRequestId) reversalCount += 1;
    }
    return {
      totalIn,
      totalOut,
      net: totalIn - totalOut,
      reversalCount,
    };
  }, [rows]);

  const hasAppliedPeriod = Boolean(activeFilters.fromDate && activeFilters.toDate);
  const hasAppliedSku = Boolean(activeFilters.sku);
  const hasAnyAppliedFilter = hasAppliedSku || hasAppliedPeriod;
  const hasDateInput = Boolean(dateDraft.fromDate || dateDraft.toDate || dateDraft.hasBadInput);
  const hasAnyInput = Boolean(skuInput.trim() || hasDateInput);

  const hasUnappliedDraft =
    normalizeReportSkuFilter(skuInput) !== activeFilters.sku ||
    dateDraft.hasBadInput ||
    dateDraft.fromDate !== (activeFilters.fromDate ?? '') ||
    dateDraft.toDate !== (activeFilters.toDate ?? '');

  const activePeriodLabel = formatPeriodSummary(activeFilters.fromDate, activeFilters.toDate);
  const canRefresh = Boolean(warehouseId && !isWaiting);
  const canExport = Boolean(token && activeReport && !isWaiting && !exporting);

  function syncDateDraft() {
    const from = fromDateInputRef.current;
    const to = toDateInputRef.current;
    const draft = {
      fromDate: from?.value ?? '',
      toDate: to?.value ?? '',
      hasBadInput: Boolean(from?.validity.badInput || to?.validity.badInput),
    };
    setDateDraft((previous) =>
      previous.fromDate === draft.fromDate &&
      previous.toDate === draft.toDate &&
      previous.hasBadInput === draft.hasBadInput
        ? previous
        : draft,
    );
  }

  function handleDateInput() {
    syncDateDraft();
    setFilterError(null);
  }

  function handleFilterSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const from = fromDateInputRef.current;
    const to = toDateInputRef.current;
    const incompleteDate = [from, to].find((input) => input?.validity.badInput);
    if (incompleteDate) {
      const field = incompleteDate === from ? 'fromDate' : 'toDate';
      const label = field === 'fromDate' ? 'Từ ngày' : 'Đến ngày';
      setFilterError({ field, message: `Nhập đầy đủ ngày, tháng và năm ở ô “${label}”.` });
      incompleteDate.focus();
      return;
    }

    const rangeCheck = validateReportDateRange(from?.value ?? '', to?.value ?? '');
    if (!rangeCheck.ok) {
      setFilterError({ field: rangeCheck.field, message: rangeCheck.message });
      if (rangeCheck.field === 'fromDate') {
        fromDateInputRef.current?.focus();
      } else {
        toDateInputRef.current?.focus();
      }
      return;
    }

    setFilterError(null);
    const nextFilters = buildStockMovementFilters(skuInput, rangeCheck.fromDate, rangeCheck.toDate);
    const nextKey = buildStockMovementReportKey(warehouseId, nextFilters);
    if (nextKey === activeKey) {
      if (activeError || (!activeReport && !isWaiting)) {
        void fetchReport(warehouseId, nextFilters);
      }
      return;
    }
    setActiveFilters(nextFilters);
  }

  function resetDateDraft() {
    for (const input of [fromDateInputRef.current, toDateInputRef.current]) {
      if (input) input.value = '';
    }
    setDateDraft(emptyDateDraft);
    setFilterError(null);
    setExportError(null);
  }

  function handleClearDateFilter() {
    resetDateDraft();
    setActiveFilters((prev) => {
      if (!prev.fromDate && !prev.toDate) return prev;
      return buildStockMovementFilters(prev.sku ?? '');
    });
    fromDateInputRef.current?.focus();
  }

  function handleClearAllFilters() {
    setSkuInput('');
    resetDateDraft();
    setActiveFilters((prev) => {
      if (!prev.sku && !prev.fromDate && !prev.toDate) return prev;
      return {};
    });
    skuInputRef.current?.focus();
  }

  function handleRefreshReport() {
    if (!canRefresh || reportAbortRef.current) return;
    void fetchReport(warehouseId, activeFilters);
  }

  async function handleExportCsv() {
    if (!token || !canExport || exportAbortRef.current) return;
    const controller = new AbortController();
    exportAbortRef.current = controller;

    setExporting(true);
    setExportError(null);

    try {
      const { csv, filename } = await htmartApi.exportStockTransactionReportCsv(token, warehouseId, {
        ...activeFilters,
        signal: controller.signal,
        onUnauthorized: handleUnauthorized,
      });
      if (controller.signal.aborted) return;

      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) return;
      setExportError({
        code: error instanceof ApiError ? error.code : '',
        message: formatApiError(error, 'export'),
      });
    } finally {
      if (exportAbortRef.current === controller) exportAbortRef.current = null;
      if (!controller.signal.aborted) {
        setExporting(false);
      }
    }
  }

  const isPostingTimeUnknownLoad = activeError?.code === 'REPORT_POSTING_TIME_UNKNOWN';
  const isPostingTimeUnknownExport = exportError?.code === 'REPORT_POSTING_TIME_UNKNOWN';

  return (
    <div className="section-stack">
      <div className="page-header">
        <div className="page-title-group">
          <div className="page-title-row">
            <h1 className="page-title">Giao dịch và luân chuyển kho</h1>
            {warehouseId ? (
              <span className="status-pill info">
                <span className="code-text">{warehouseId}</span>
              </span>
            ) : null}
          </div>
          <p className="page-subtitle">
            {hasAppliedPeriod && activeFilters.fromDate && activeFilters.toDate ? (
              <>
                Nhật ký chi tiết từng bút toán nhập, xuất, điều chuyển, đảo bút toán và điều chỉnh kiểm kê
                tại {warehouseId || 'kho đã chọn'} từ{' '}
                <strong>{formatReportDateVi(activeFilters.fromDate)}</strong> đến{' '}
                <strong>{formatReportDateVi(activeFilters.toDate)}</strong> (giờ Việt Nam, UTC+7).
              </>
            ) : (
              <>
                Xem các lần nhập, xuất và điều chỉnh tại{' '}
                {warehouseId || 'kho đã chọn'}.
              </>
            )}
          </p>
        </div>

        <div className="page-actions">
          <button
            ref={refreshButtonRef}
            type="button"
            className="btn btn-secondary tx-action"
            onClick={handleRefreshReport}
            aria-disabled={!canRefresh || undefined}
          >
            <IconRefresh size={15} />
            <span>Làm mới</span>
          </button>
          <button
            ref={exportButtonRef}
            type="button"
            className="btn btn-primary tx-action"
            onClick={() => void handleExportCsv()}
            aria-disabled={!canExport || undefined}
          >
            <IconDownload size={15} />
            <span>{exporting ? 'Đang tải CSV…' : 'Tải CSV'}</span>
          </button>
        </div>
      </div>

      {exportError ? (
        <div className="alert alert-error" role="alert">
          <IconAlertCircle size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-title">Không thể tải tệp CSV giao dịch kho</p>
            <p className="alert-text">{exportError.message}</p>
            <div className="alert-actions">
              {canExport ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    exportButtonRef.current?.focus();
                    void handleExportCsv();
                  }}
                >
                  Thử tải lại CSV
                </button>
              ) : null}
              {isPostingTimeUnknownExport || hasAppliedPeriod ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={handleClearDateFilter}
                >
                  Xóa lọc ngày
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {!warehouseId ? (
        <div className="surface">
          <div className="empty-state">
            <div className="empty-icon">
              <IconTransfer size={20} />
            </div>
            <h2 className="empty-title">Chưa có kho được cấp quyền</h2>
            <p className="empty-desc">
              Danh sách kho từ máy chủ đang trống nên không có dữ liệu giao dịch kho để hiển thị.
            </p>
          </div>
        </div>
      ) : activeError?.status === 403 ? (
        <section className="surface" role="alert">
          <div className="empty-state">
            <div
              className="empty-icon"
              style={{ background: 'var(--danger-bg)', color: 'var(--danger-text)' }}
            >
              <IconShieldAlert size={22} />
            </div>
            <h2 className="empty-title">Không có quyền xem giao dịch kho {warehouseId}</h2>
            <p className="empty-desc">
              Tài khoản <span className="code-text">{user?.id ?? ''}</span> không được cấp quyền đọc nhật
              ký giao dịch và luân chuyển tại kho <span className="code-text">{warehouseId}</span>.
            </p>
            {fallbackWarehouseId && fallbackWarehouseId !== warehouseId ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onSelectPermittedWarehouse(fallbackWarehouseId)}
              >
                Xem giao dịch kho {fallbackWarehouseId}
              </button>
            ) : null}
          </div>
        </section>
      ) : (
        <section className="surface" aria-label={`Bảng giao dịch và luân chuyển của kho ${warehouseId}`}>
          <div className="report-filter-bar">
            <form className="report-filter-form" onSubmit={handleFilterSubmit} noValidate>
              <div className="report-filter-field sku">
                <label htmlFor="tx-sku-filter" className="report-filter-label">
                  Mã SKU
                </label>
                <div className="input-wrap">
                  <span className="input-leading-icon">
                    <IconSearch size={15} />
                  </span>
                  <input
                    ref={skuInputRef}
                    id="tx-sku-filter"
                    type="text"
                    className="input input-sm has-leading-icon code-text"
                    placeholder="Ví dụ: 00042"
                    value={skuInput}
                    onChange={(event) => setSkuInput(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
              </div>

              <div className="report-filter-field date">
                <label htmlFor="tx-from-date" className="report-filter-label">
                  Từ ngày
                </label>
                <input
                  ref={fromDateInputRef}
                  id="tx-from-date"
                  type="date"
                  className="input input-sm report-date-input"
                  defaultValue={dateDraft.fromDate}
                  onInput={handleDateInput}
                  onKeyUp={syncDateDraft}
                  onBlur={syncDateDraft}
                  aria-invalid={filterError?.field === 'fromDate' ? true : undefined}
                  aria-describedby={filterError ? 'tx-date-filter-error' : 'tx-tz-hint'}
                />
              </div>

              <div className="report-filter-field date">
                <label htmlFor="tx-to-date" className="report-filter-label">
                  Đến ngày
                </label>
                <input
                  ref={toDateInputRef}
                  id="tx-to-date"
                  type="date"
                  className="input input-sm report-date-input"
                  defaultValue={dateDraft.toDate}
                  onInput={handleDateInput}
                  onKeyUp={syncDateDraft}
                  onBlur={syncDateDraft}
                  aria-invalid={filterError?.field === 'toDate' ? true : undefined}
                  aria-describedby={filterError ? 'tx-date-filter-error' : 'tx-tz-hint'}
                />
              </div>

              <div className="report-filter-actions">
                <button type="submit" className="btn btn-secondary btn-sm">
                  Lọc
                </button>
                {(hasDateInput || hasAppliedPeriod) && (skuInput.trim() || hasAppliedSku) ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={handleClearDateFilter}
                  >
                    Xóa lọc ngày
                  </button>
                ) : null}
                {hasAnyInput || hasAnyAppliedFilter ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={handleClearAllFilters}
                  >
                    Xóa bộ lọc
                  </button>
                ) : null}
              </div>
            </form>

            {filterError ? (
              <div id="tx-date-filter-error" className="report-filter-validation" role="alert">
                <IconAlertCircle size={16} className="alert-icon" />
                <span>{filterError.message}</span>
              </div>
            ) : null}

            <div className="report-filter-meta">
              <div id="tx-tz-hint" className="report-tz-note">
                <span className="report-tz-badge">
                  <IconClock size={12} />
                  <span>Giờ Việt Nam (UTC+7)</span>
                </span>
                <span>
                  {hasUnappliedDraft && !filterError
                    ? 'Bộ lọc đã thay đổi — bấm Lọc để cập nhật bảng và CSV.'
                    : hasAppliedPeriod
                      ? 'Tính trọn ngày theo giờ Việt Nam. Để trống cả hai ô ngày để xem Toàn bộ lịch sử.'
                      : 'Phạm vi hiện tại: Toàn bộ lịch sử (để trống hai ô ngày).'}
                </span>
              </div>

              {activeReport ? (
                <div className="tabular" style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
                  {formatNumberVi(rows.length)} bút toán · Biến động thuần:{' '}
                  <strong style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                    {formatSignedQuantity(summary.net)}
                  </strong>
                </div>
              ) : null}
            </div>
          </div>

          {hasAnyAppliedFilter ? (
            <div
              className="active-filter-chip"
              style={{ marginTop: '12px', marginBottom: '12px' }}
              role="status"
            >
              <div className="active-filter-chip-text">
                <span style={{ fontWeight: 500 }}>Đang lọc:</span>{' '}
                {activePeriodLabel ? (
                  <>
                    <strong style={{ fontWeight: 600 }}>{activePeriodLabel}</strong>{' '}
                    <span>(UTC+7)</span>
                  </>
                ) : (
                  <strong style={{ fontWeight: 600 }}>Toàn bộ lịch sử</strong>
                )}
                {activeFilters.sku ? (
                  <>
                    {' · '}Mã SKU:{' '}
                    <strong className="code-text code-wrap" style={{ fontWeight: 600 }}>
                      {activeFilters.sku}
                    </strong>
                  </>
                ) : null}{' '}
                <span>(áp dụng chung cho bảng và tệp CSV tải xuống)</span>
              </div>
              {hasAppliedPeriod ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleClearDateFilter}
                  style={{ flexShrink: 0 }}
                >
                  Xóa lọc ngày
                </button>
              ) : null}
            </div>
          ) : null}

          {activeError ? (
            <div style={{ padding: '18px' }}>
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-title">
                    {isPostingTimeUnknownLoad
                      ? `Không thể lọc theo ngày tại kho ${warehouseId}`
                      : `Không thể tải giao dịch và luân chuyển kho ${warehouseId}`}
                  </p>
                  <p className="alert-text">{activeError.message}</p>
                  <div className="alert-actions">
                    {hasAppliedPeriod || isPostingTimeUnknownLoad ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={handleClearDateFilter}
                      >
                        Xóa lọc ngày (xem toàn bộ lịch sử)
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        refreshButtonRef.current?.focus();
                        handleRefreshReport();
                      }}
                    >
                      Thử tải lại
                    </button>
                    {hasAppliedSku ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={handleClearAllFilters}
                      >
                        Xóa tất cả bộ lọc
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          ) : isWaiting ? (
            <div className="loading-box" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              <span>
                Đang tải giao dịch và luân chuyển của {warehouseId}
                {activePeriodLabel ? ` (${activePeriodLabel})` : ''}
                {activeFilters.sku ? ` · SKU ${activeFilters.sku}` : ''}…
              </span>
            </div>
          ) : rows.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">
                <IconTransfer size={20} />
              </div>
              <h2 className="empty-title">
                {activeFilters.sku && activePeriodLabel
                  ? `Không có bút toán cho mã SKU "${activeFilters.sku}" tại ${warehouseId} (${activePeriodLabel})`
                  : activeFilters.sku
                    ? `Không có bút toán cho mã SKU "${activeFilters.sku}" tại ${warehouseId}`
                    : activePeriodLabel
                      ? `Kho ${warehouseId} không có bút toán nào trong kỳ ${activePeriodLabel}`
                      : `Kho ${warehouseId} chưa có bút toán giao dịch nào`}
              </h2>
              <p className="empty-desc">
                {activePeriodLabel
                  ? 'Không ghi nhận bút toán nào trong khoảng ngày đã chọn theo giờ Việt Nam (UTC+7). Bạn vẫn có thể bấm Tải CSV để xuất tệp gồm hàng tiêu đề hoặc xóa lọc để xem toàn lịch sử.'
                  : activeFilters.sku
                    ? 'Bộ lọc so khớp chính xác theo chuỗi mã SKU (gồm cả số 0 đầu). Hãy kiểm tra lại mã hoặc xóa lọc để xem toàn kho.'
                    : 'Khi có bút toán nạp tồn đầu kỳ, nhập, xuất, điều chuyển hoặc điều chỉnh kiểm kê, danh sách sẽ hiển thị theo thứ tự ghi sổ tại đây.'}
              </p>
              {hasAnyAppliedFilter ? (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
                  {hasAppliedPeriod ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={handleClearDateFilter}
                    >
                      Xóa lọc ngày
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={handleClearAllFilters}
                  >
                    Xóa bộ lọc
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <>
              <div
                className="kpi-strip cols-4"
                style={{
                  borderTop: hasAnyAppliedFilter ? '1px solid var(--border-hairline)' : undefined,
                  borderBottom: '1px solid var(--border-hairline)',
                }}
                aria-label="Tổng hợp nhanh giao dịch và luân chuyển kho"
              >
                <div className="kpi-cell">
                  <span className="kpi-label">Số bút toán</span>
                  <span className="kpi-value">{formatNumberVi(rows.length)}</span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-label">Tổng tăng (+)</span>
                  <span className={`kpi-value${summary.totalIn > 0n ? ' success' : ''}`}>
                    {summary.totalIn > 0n ? `+${formatNumberVi(summary.totalIn)}` : '0'}
                  </span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-label">Tổng giảm (−)</span>
                  <span className={`kpi-value${summary.totalOut > 0n ? ' danger' : ''}`}>
                    {summary.totalOut > 0n ? `−${formatNumberVi(summary.totalOut)}` : '0'}
                  </span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-label">Biến động thuần</span>
                  <span
                    className={`kpi-value${
                      summary.net > 0n ? ' accent' : summary.net < 0n ? ' danger' : ''
                    }`}
                  >
                    {formatSignedQuantity(summary.net)}
                  </span>
                </div>
              </div>

              {pageCount > 1 ? (
                <nav className="tx-pagination" aria-label="Phân trang bút toán">
                  <span className="tabular" role="status">
                    Bút toán {formatNumberVi(pageStart + 1)}–{formatNumberVi(pageStart + visibleRows.length)} /{' '}
                    {formatNumberVi(rows.length)}
                  </span>
                  <div className="tx-pagination-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm tx-action"
                      aria-disabled={page === 1 || undefined}
                      onClick={() => setPage((current) => Math.max(1, current - 1))}
                    >
                      Trang trước
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm tx-action"
                      aria-disabled={page === pageCount || undefined}
                      onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
                    >
                      Trang sau
                    </button>
                  </div>
                </nav>
              ) : null}

              {!isMobileLayout ? (
                <div className="table-scroll desktop-table">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col" style={{ minWidth: '156px' }}>
                          Giờ ghi sổ (UTC+7)
                        </th>
                        <th scope="col" style={{ minWidth: '188px' }}>
                          Loại bút toán
                        </th>
                        <th scope="col" style={{ minWidth: '84px' }}>
                          SKU
                        </th>
                        <th scope="col" className="num" style={{ minWidth: '90px' }}>
                          Số lượng
                        </th>
                        <th scope="col" style={{ minWidth: '180px' }}>
                          Mã chứng từ
                        </th>
                        <th scope="col" style={{ minWidth: '124px' }}>
                          Mã cá thể
                        </th>
                        <th scope="col" style={{ minWidth: '116px' }}>
                          Kho đối ứng
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleRows.map((row) => {
                        const docRef = getDocumentReference(row);
                        return (
                          <tr key={row.sequence}>
                            <td>
                              <div className="tx-time-cell">
                                {row.postedAt ? (
                                  <span className="tabular">{formatVietnamDateTime(row.postedAt)}</span>
                                ) : (
                                  <span className="tx-time-unknown">Chưa rõ giờ ghi sổ</span>
                                )}
                                <span className="tx-seq-label">Bút toán #{formatNumberVi(row.sequence)}</span>
                              </div>
                            </td>
                            <td>
                              <div className="tx-type-stack">
                                {renderTransactionTypeBadge(row.type)}
                                {row.reversalRequestId ? (
                                  <span className="status-pill error">
                                    <IconAlertCircle size={12} />
                                    <span>Đảo bút toán</span>
                                  </span>
                                ) : null}
                              </div>
                            </td>
                            <td className="code-text code-wrap" style={{ fontWeight: 600 }}>
                              {row.sku}
                            </td>
                            <td className={quantityClassName(row.quantity)}>
                              {formatSignedQuantity(row.quantity)}
                            </td>
                            <td>
                              <div className="tx-doc-stack">
                                {docRef ? (
                                  <span>
                                    <span style={{ color: 'var(--text-secondary)', fontSize: '12px' }}>
                                      {docRef.kind}:{' '}
                                    </span>
                                    <strong className="code-text code-wrap" style={{ fontWeight: 600 }}>
                                      {docRef.id}
                                    </strong>
                                  </span>
                                ) : (
                                  <span style={{ color: 'var(--text-muted)' }}>—</span>
                                )}
                                {row.reversalRequestId ? (
                                  <span className="tx-doc-sub">
                                    Mã đảo: <span className="code-text">{row.reversalRequestId}</span>
                                  </span>
                                ) : null}
                              </div>
                            </td>
                            <td className="code-text code-wrap">
                              {row.itemId ?? <span style={{ color: 'var(--text-muted)' }}>—</span>}
                            </td>
                            <td>
                              {row.counterpartyWarehouseId ? (
                                <span className="status-pill info code-text">
                                  {row.counterpartyWarehouseId}
                                </span>
                              ) : (
                                <span style={{ color: 'var(--text-muted)' }}>—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div
                  className="mobile-card-list"
                  role="list"
                  aria-label={`Danh sách giao dịch và luân chuyển kho ${warehouseId}`}
                >
                  {visibleRows.map((row) => {
                    const docRef = getDocumentReference(row);
                    return (
                      <article key={row.sequence} className="mobile-card" role="listitem">
                        <div className="mobile-card-top">
                          <div className="tx-type-stack">
                            {renderTransactionTypeBadge(row.type)}
                            {row.reversalRequestId ? (
                              <span className="status-pill error">
                                <IconAlertCircle size={12} />
                                <span>Đảo bút toán</span>
                              </span>
                            ) : null}
                          </div>
                          <span
                            className={quantityClassName(row.quantity)}
                            style={{ fontSize: '15.5px', fontWeight: 700 }}
                          >
                            {formatSignedQuantity(row.quantity)}
                          </span>
                        </div>

                        <div className="tx-doc-sub">
                          {row.postedAt ? (
                            <span className="tabular">{formatVietnamDateTime(row.postedAt)} (UTC+7)</span>
                          ) : (
                            <span className="tx-time-unknown">Chưa rõ giờ ghi sổ</span>
                          )}{' '}
                          · Bút toán #{formatNumberVi(row.sequence)}
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                          <div className="mobile-kv">
                            <span className="mobile-kv-label">SKU</span>
                            <span className="code-text code-wrap" style={{ fontWeight: 600 }}>
                              {row.sku}
                            </span>
                          </div>
                          <div className="mobile-kv">
                            <span className="mobile-kv-label">Chứng từ</span>
                            {docRef ? (
                              <span className="code-text code-wrap">
                                {docRef.kind}: {docRef.id}
                              </span>
                            ) : (
                              <span style={{ color: 'var(--text-muted)' }}>—</span>
                            )}
                          </div>
                          {row.itemId ? (
                            <div className="mobile-kv">
                              <span className="mobile-kv-label">Mã cá thể</span>
                              <span className="code-text code-wrap">{row.itemId}</span>
                            </div>
                          ) : null}
                          {row.counterpartyWarehouseId ? (
                            <div className="mobile-kv">
                              <span className="mobile-kv-label">Kho đối ứng</span>
                              <span className="status-pill info code-text">
                                {row.counterpartyWarehouseId}
                              </span>
                            </div>
                          ) : null}
                          {row.reversalRequestId ? (
                            <div className="mobile-kv">
                              <span className="mobile-kv-label">Mã đảo</span>
                              <span className="code-text code-wrap">{row.reversalRequestId}</span>
                            </div>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

function StockTransactionReportWorkspace() {
  const searchParams = useSearchParams();
  const { warehouses, selectedWarehouseId, selectWarehouse } = useSession();

  const queryWarehouse = searchParams.get('warehouse')?.trim() || '';
  const permittedFromUrl = warehouses.find(({ id }) => id === queryWarehouse)?.id;
  const targetWarehouseId = queryWarehouse || selectedWarehouseId;

  useEffect(() => {
    if (permittedFromUrl) {
      selectWarehouse(permittedFromUrl);
    }
  }, [permittedFromUrl, selectWarehouse]);

  const handleWarehouseChange = useCallback(
    (nextWarehouseId: string) => {
      selectWarehouse(nextWarehouseId);
      replaceTransactionReportUrl(nextWarehouseId);
    },
    [selectWarehouse],
  );

  return (
    <AppShell
      loginTargetHint={
        queryWarehouse
          ? `Đăng nhập để xem giao dịch và luân chuyển của kho ${queryWarehouse}.`
          : 'Đăng nhập để xem giao dịch và luân chuyển kho.'
      }
      warehousePicker={{
        value: permittedFromUrl ?? selectedWarehouseId,
        onChange: handleWarehouseChange,
      }}
    >
      <StockTransactionReportContent
        warehouseId={targetWarehouseId}
        fallbackWarehouseId={selectedWarehouseId || warehouses[0]?.id || ''}
        onSelectPermittedWarehouse={handleWarehouseChange}
      />
    </AppShell>
  );
}

export default function StockTransactionReportPage() {
  return (
    <Suspense
      fallback={
        <main className="main-container">
          <div className="surface">
            <div className="loading-box" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Đang chuẩn bị giao dịch và luân chuyển kho…</span>
            </div>
          </div>
        </main>
      }
    >
      <StockTransactionReportWorkspace />
    </Suspense>
  );
}
