'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconClock,
  IconDownload,
  IconRefresh,
  IconReport,
  IconSearch,
  IconShieldAlert,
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
  summarizeStockMovementRows,
  validateReportDateRange,
  type StockMovementFilters,
} from '@/lib/report';
import type { StockMovementReportResponse } from '@/lib/types';

interface LoadedReportState {
  key: string;
  report: StockMovementReportResponse;
}

interface ReportErrorState {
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

function replaceReportUrl(warehouseId: string) {
  const url = warehouseId
    ? `/reports/stock-movements?warehouse=${encodeURIComponent(warehouseId)}`
    : '/reports/stock-movements';
  window.history.replaceState(null, '', url);
}

function adjustmentClassName(value: number | bigint): string {
  if (value > 0) return 'num report-adj-positive';
  if (value < 0) return 'num report-adj-negative';
  return 'num';
}

function formatPeriodSummary(fromDate?: string, toDate?: string): string | null {
  if (!fromDate || !toDate) return null;
  if (fromDate === toDate) {
    return `Ngày ${formatReportDateVi(fromDate)}`;
  }
  return `${formatReportDateVi(fromDate)} – ${formatReportDateVi(toDate)}`;
}

function StockMovementReportContent({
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

  const [loaded, setLoaded] = useState<LoadedReportState | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<ReportErrorState | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<ExportErrorState | null>(null);

  const reportSeqRef = useRef(0);
  const reportAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const skuInputRef = useRef<HTMLInputElement>(null);
  const fromDateInputRef = useRef<HTMLInputElement>(null);
  const toDateInputRef = useRef<HTMLInputElement>(null);

  const fetchReport = useCallback(
    async (targetWarehouseId: string, filters: StockMovementFilters) => {
      reportAbortRef.current?.abort();
      exportAbortRef.current?.abort();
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
        const result = await htmartApi.getStockMovementReport(token, targetWarehouseId, {
          ...filters,
          signal: controller.signal,
          onUnauthorized: handleUnauthorized,
        });
        if (controller.signal.aborted || seq !== reportSeqRef.current) return;
        setLoaded({ key: requestKey, report: result });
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
        if (!controller.signal.aborted && seq === reportSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [token, handleUnauthorized],
  );

  useEffect(() => {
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
  const totals = useMemo(() => summarizeStockMovementRows(rows), [rows]);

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
      previous.fromDate === draft.fromDate && previous.toDate === draft.toDate && previous.hasBadInput === draft.hasBadInput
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
    // Native date fields expose an empty value while a date is partially entered.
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

  async function handleExportCsv() {
    if (!token || !canExport) return;
    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;

    setExporting(true);
    setExportError(null);

    try {
      const { csv, filename } = await htmartApi.exportStockMovementReportCsv(token, warehouseId, {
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
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) return;
      setExportError({
        code: error instanceof ApiError ? error.code : '',
        message: formatApiError(error, 'export'),
      });
    } finally {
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
            <h1 className="page-title">Báo cáo nhập–xuất–tồn</h1>
            {warehouseId ? (
              <span className="status-pill info">
                <span className="code-text">{warehouseId}</span>
              </span>
            ) : null}
          </div>
          <p className="page-subtitle">
            {hasAppliedPeriod && activeFilters.fromDate && activeFilters.toDate ? (
              <>
                Tổng hợp tồn đầu kỳ, nhập, xuất, điều chuyển, điều chỉnh kiểm kê và tồn cuối tại{' '}
                {warehouseId || 'kho đã chọn'} từ{' '}
                <strong>{formatReportDateVi(activeFilters.fromDate)}</strong> đến{' '}
                <strong>{formatReportDateVi(activeFilters.toDate)}</strong> (giờ Việt Nam, UTC+7).
              </>
            ) : (
              <>
                Xem số đầu kỳ, thay đổi trong kỳ và số cuối kỳ tại{' '}
                {warehouseId || 'kho đã chọn'}.
              </>
            )}
          </p>
        </div>

        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void fetchReport(warehouseId, activeFilters)}
            disabled={isWaiting || !warehouseId}
          >
            <IconRefresh size={15} />
            <span>Làm mới</span>
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleExportCsv()}
            disabled={!canExport}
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
            <p className="alert-title">Không thể tải tệp CSV báo cáo</p>
            <p className="alert-text">{exportError.message}</p>
            {isPostingTimeUnknownExport || hasAppliedPeriod ? (
              <div className="alert-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleClearDateFilter}
                >
                  Xóa lọc ngày
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {!warehouseId ? (
        <div className="surface">
          <div className="empty-state">
            <div className="empty-icon">
              <IconReport size={20} />
            </div>
            <h2 className="empty-title">Chưa có kho được cấp quyền</h2>
            <p className="empty-desc">
              Danh sách kho từ máy chủ đang trống nên không có dữ liệu báo cáo nhập–xuất–tồn để hiển thị.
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
            <h2 className="empty-title">Không có quyền xem báo cáo kho {warehouseId}</h2>
            <p className="empty-desc">
              Tài khoản <span className="code-text">{user?.id ?? ''}</span> không được cấp quyền đọc dữ liệu
              nhập–xuất–tồn tại kho <span className="code-text">{warehouseId}</span>. Máy chủ đã từ chối yêu cầu
             .
            </p>
            {fallbackWarehouseId && fallbackWarehouseId !== warehouseId ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onSelectPermittedWarehouse(fallbackWarehouseId)}
              >
                Xem báo cáo kho {fallbackWarehouseId}
              </button>
            ) : null}
          </div>
        </section>
      ) : (
        <section className="surface" aria-label={`Bảng báo cáo nhập–xuất–tồn của kho ${warehouseId}`}>
          <div className="report-filter-bar">
            <form className="report-filter-form" onSubmit={handleFilterSubmit} noValidate>
              <div className="report-filter-field sku">
                <label htmlFor="report-sku-filter" className="report-filter-label">
                  Mã SKU
                </label>
                <div className="input-wrap">
                  <span className="input-leading-icon">
                    <IconSearch size={15} />
                  </span>
                  <input
                    ref={skuInputRef}
                    id="report-sku-filter"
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
                <label htmlFor="report-from-date" className="report-filter-label">
                  Từ ngày
                </label>
                <input
                  ref={fromDateInputRef}
                  id="report-from-date"
                  type="date"
                  className="input input-sm report-date-input"
                  defaultValue={dateDraft.fromDate}
                  onInput={handleDateInput}
                  onKeyUp={syncDateDraft}
                  onBlur={syncDateDraft}
                  aria-invalid={filterError?.field === 'fromDate' ? true : undefined}
                  aria-describedby={filterError ? 'report-date-filter-error' : 'report-tz-hint'}
                />
              </div>

              <div className="report-filter-field date">
                <label htmlFor="report-to-date" className="report-filter-label">
                  Đến ngày
                </label>
                <input
                  ref={toDateInputRef}
                  id="report-to-date"
                  type="date"
                  className="input input-sm report-date-input"
                  defaultValue={dateDraft.toDate}
                  onInput={handleDateInput}
                  onKeyUp={syncDateDraft}
                  onBlur={syncDateDraft}
                  aria-invalid={filterError?.field === 'toDate' ? true : undefined}
                  aria-describedby={filterError ? 'report-date-filter-error' : 'report-tz-hint'}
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
              <div id="report-date-filter-error" className="report-filter-validation" role="alert">
                <IconAlertCircle size={16} className="alert-icon" />
                <span>{filterError.message}</span>
              </div>
            ) : null}

            <div className="report-filter-meta">
              <div id="report-tz-hint" className="report-tz-note">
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
                  {formatNumberVi(rows.length)} SKU · Tổng tồn cuối:{' '}
                  <strong style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                    {formatNumberVi(totals.closing)}
                  </strong>
                </div>
              ) : null}
            </div>
          </div>

          {hasAnyAppliedFilter ? (
            <div className="active-filter-chip" style={{ marginTop: '12px', marginBottom: '12px' }} role="status">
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
                      : `Không thể tải báo cáo nhập–xuất–tồn của ${warehouseId}`}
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
                      onClick={() => void fetchReport(warehouseId, activeFilters)}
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
                Đang tải báo cáo nhập–xuất–tồn của {warehouseId}
                {activePeriodLabel ? ` (${activePeriodLabel})` : ''}
                {activeFilters.sku ? ` · SKU ${activeFilters.sku}` : ''}…
              </span>
            </div>
          ) : rows.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">
                <IconReport size={20} />
              </div>
              <h2 className="empty-title">
                {activeFilters.sku && activePeriodLabel
                  ? `Không có dữ liệu cho mã SKU "${activeFilters.sku}" tại ${warehouseId} (${activePeriodLabel})`
                  : activeFilters.sku
                    ? `Không có dữ liệu cho mã SKU "${activeFilters.sku}" tại ${warehouseId}`
                    : activePeriodLabel
                      ? `Kho ${warehouseId} chưa có phát sinh nhập–xuất–tồn trong kỳ ${activePeriodLabel}`
                      : `Kho ${warehouseId} chưa có phát sinh nhập–xuất–tồn nào`}
              </h2>
              <p className="empty-desc">
                {activeFilters.sku
                  ? 'Bộ lọc so khớp chính xác theo chuỗi mã SKU (gồm cả số 0 đầu). Hãy kiểm tra lại mã hoặc xóa lọc để xem toàn kho.'
                  : activePeriodLabel
                    ? 'Không có SKU nào phát sinh trước hoặc trong khoảng ngày đã chọn theo giờ Việt Nam (UTC+7).'
                    : 'Khi kho có tồn đầu kỳ, phiếu nhập/xuất/điều chuyển hoặc điều chỉnh kiểm kê, báo cáo sẽ tự tổng hợp tại đây.'}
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
                className="kpi-strip cols-5"
                style={{
                  borderTop: hasAnyAppliedFilter ? '1px solid var(--border-hairline)' : undefined,
                  borderBottom: '1px solid var(--border-hairline)',
                }}
                aria-label="Tổng hợp nhanh báo cáo nhập–xuất–tồn"
              >
                <div className="kpi-cell">
                  <span className="kpi-label">Tồn đầu kỳ</span>
                  <span className="kpi-value">{formatNumberVi(totals.opening)}</span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-label">Nhập + Chuyển đến</span>
                  <span
                    className={`kpi-value${
                      totals.inbound + totals.transferIn > 0n
                        ? ' success'
                        : totals.inbound + totals.transferIn < 0n
                          ? ' danger'
                          : ''
                    }`}
                  >
                    {formatNumberVi(totals.inbound + totals.transferIn)}
                  </span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-label">Xuất + Chuyển đi</span>
                  <span className="kpi-value">
                    {formatNumberVi(totals.outbound + totals.transferOut)}
                  </span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-label">Điều chỉnh</span>
                  <span
                    className={`kpi-value${
                      totals.adjustment > 0n ? ' success' : totals.adjustment < 0n ? ' danger' : ''
                    }`}
                  >
                    {formatSignedQuantity(totals.adjustment)}
                  </span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-label">Tồn cuối</span>
                  <span className="kpi-value accent">{formatNumberVi(totals.closing)}</span>
                </div>
              </div>

              <div className="table-scroll desktop-table">
                <table className="data-table report-table">
                  <thead>
                    <tr>
                      <th scope="col">Mã SKU</th>
                      <th scope="col" className="num">
                        Tồn đầu kỳ
                      </th>
                      <th scope="col" className="num">
                        Nhập
                      </th>
                      <th scope="col" className="num">
                        Xuất
                      </th>
                      <th scope="col" className="num">
                        Chuyển đến
                      </th>
                      <th scope="col" className="num">
                        Chuyển đi
                      </th>
                      <th scope="col" className="num">
                        Điều chỉnh
                      </th>
                      <th scope="col" className="num">
                        Tồn cuối
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.sku}>
                        <td className="code-text code-wrap">{row.sku}</td>
                        <td className="num">{formatNumberVi(row.opening)}</td>
                        <td className="num">{formatNumberVi(row.inbound)}</td>
                        <td className="num">{formatNumberVi(row.outbound)}</td>
                        <td className="num">{formatNumberVi(row.transferIn)}</td>
                        <td className="num">{formatNumberVi(row.transferOut)}</td>
                        <td className={adjustmentClassName(row.adjustment)}>
                          {formatSignedQuantity(row.adjustment)}
                        </td>
                        <td className="num" style={{ fontWeight: 600 }}>
                          {formatNumberVi(row.closing)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  {rows.length > 1 ? (
                    <tfoot>
                      <tr className="report-totals-row">
                        <th scope="row">Tổng cộng ({formatNumberVi(rows.length)} SKU)</th>
                        <td className="num">{formatNumberVi(totals.opening)}</td>
                        <td className="num">{formatNumberVi(totals.inbound)}</td>
                        <td className="num">{formatNumberVi(totals.outbound)}</td>
                        <td className="num">{formatNumberVi(totals.transferIn)}</td>
                        <td className="num">{formatNumberVi(totals.transferOut)}</td>
                        <td className={adjustmentClassName(totals.adjustment)}>
                          {formatSignedQuantity(totals.adjustment)}
                        </td>
                        <td className="num">{formatNumberVi(totals.closing)}</td>
                      </tr>
                    </tfoot>
                  ) : null}
                </table>
              </div>

              <div className="mobile-card-list" role="list" aria-label="Báo cáo nhập–xuất–tồn theo SKU">
                {rows.map((row) => (
                  <article key={row.sku} className="mobile-card" role="listitem">
                    <div className="mobile-card-top">
                      <span className="code-text code-wrap" style={{ fontWeight: 600, fontSize: '15px' }}>
                        SKU {row.sku}
                      </span>
                      <span className="status-pill info">
                        <span>Tồn cuối:</span>
                        <span className="tabular">{formatNumberVi(row.closing)}</span>
                      </span>
                    </div>

                    <div className="report-mobile-grid">
                      <div className="report-mobile-stat">
                        <span className="report-mobile-stat-label">Tồn đầu kỳ</span>
                        <span className="report-mobile-stat-value num">{formatNumberVi(row.opening)}</span>
                      </div>
                      <div className="report-mobile-stat">
                        <span className="report-mobile-stat-label">Nhập</span>
                        <span className="report-mobile-stat-value num">{formatNumberVi(row.inbound)}</span>
                      </div>
                      <div className="report-mobile-stat">
                        <span className="report-mobile-stat-label">Xuất</span>
                        <span className="report-mobile-stat-value num">{formatNumberVi(row.outbound)}</span>
                      </div>
                      <div className="report-mobile-stat">
                        <span className="report-mobile-stat-label">Chuyển đến</span>
                        <span className="report-mobile-stat-value num">{formatNumberVi(row.transferIn)}</span>
                      </div>
                      <div className="report-mobile-stat">
                        <span className="report-mobile-stat-label">Chuyển đi</span>
                        <span className="report-mobile-stat-value num">{formatNumberVi(row.transferOut)}</span>
                      </div>
                      <div className="report-mobile-stat">
                        <span className="report-mobile-stat-label">Điều chỉnh</span>
                        <span className={`report-mobile-stat-value ${adjustmentClassName(row.adjustment)}`}>
                          {formatSignedQuantity(row.adjustment)}
                        </span>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}

function StockMovementReportWorkspace() {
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
      replaceReportUrl(nextWarehouseId);
    },
    [selectWarehouse],
  );

  return (
    <AppShell
      loginTargetHint={
        queryWarehouse
          ? `Đăng nhập để xem báo cáo nhập–xuất–tồn của kho ${queryWarehouse}.`
          : 'Đăng nhập để xem báo cáo nhập–xuất–tồn.'
      }
      warehousePicker={{
        value: permittedFromUrl ?? selectedWarehouseId,
        onChange: handleWarehouseChange,
      }}
    >
      <StockMovementReportContent
        warehouseId={targetWarehouseId}
        fallbackWarehouseId={selectedWarehouseId || warehouses[0]?.id || ''}
        onSelectPermittedWarehouse={handleWarehouseChange}
      />
    </AppShell>
  );
}

export default function StockMovementReportPage() {
  return (
    <Suspense
      fallback={
        <main className="main-container">
          <div className="surface">
            <div className="loading-box" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Đang chuẩn bị báo cáo nhập–xuất–tồn…</span>
            </div>
          </div>
        </main>
      }
    >
      <StockMovementReportWorkspace />
    </Suspense>
  );
}
