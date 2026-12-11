'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconBarcode,
  IconCheckCircle,
  IconClock,
  IconCopy,
  IconDownload,
  IconInfo,
  IconRefresh,
  IconSearch,
  IconShieldAlert,
  IconWarehouse,
} from '@/components/Icons';
import { useSession } from '@/context/SessionContext';
import { htmartApi } from '@/lib/api';
import { formatNumberVi } from '@/lib/dependencies';
import { ApiError, formatApiError, isAbortError } from '@/lib/errors';
import { normalizeReportSkuFilter } from '@/lib/report';
import type { StockByItemReportResponse, StockByItemReportRow } from '@/lib/types';

const ITEMS_PER_PAGE = 20;
const SKUS_PER_PAGE = 10;
// Keep this breakpoint aligned with desktop-table and mobile-card-list.
const mobileRowsQuery = '(max-width: 767px)';

function subscribeMobileRows(onChange: () => void) {
  const media = window.matchMedia(mobileRowsQuery);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function matchesMobileRows() {
  return window.matchMedia(mobileRowsQuery).matches;
}

const serverMobileRows = () => false;

interface LoadedStockByItemState {
  key: string;
  report: StockByItemReportResponse;
}

interface StockByItemErrorState {
  key: string;
  status: number;
  code: string;
  message: string;
}

function buildStockByItemKey(warehouseId: string, sku?: string): string {
  return JSON.stringify([warehouseId, sku ?? '']);
}

function replaceStockByItemUrl(warehouseId: string) {
  const url = warehouseId
    ? `/reports/stock-by-item?warehouse=${encodeURIComponent(warehouseId)}`
    : '/reports/stock-by-item';
  window.history.replaceState(null, '', url);
}

function StockPagination({ label, count, page, pageSize, unit, className, onPageChange }: {
  label: string;
  count: number;
  page: number;
  pageSize: number;
  unit: string;
  className: string;
  onPageChange: (page: number) => void;
}) {
  const pageCount = Math.ceil(count / pageSize);
  if (pageCount <= 1) return null;
  const first = page === 1;
  const last = page === pageCount;

  return (
    <nav className={className} aria-label={label}>
      <span className="tabular" role="status">
        Hiển thị{' '}
        <strong style={{ color: 'var(--text-primary)' }}>
          {formatNumberVi((page - 1) * pageSize + 1)}–{formatNumberVi(Math.min(page * pageSize, count))}
        </strong>{' '}
        / {formatNumberVi(count)} {unit} (Trang {page} / {pageCount})
      </span>
      <div className="stock-item-pagination-controls">
        <button
          type="button" className="btn btn-secondary btn-sm tx-action"
          aria-disabled={first || undefined}
          onClick={() => { if (!first) onPageChange(page - 1); }}
        >
          Trang trước
        </button>
        <button
          type="button" className="btn btn-secondary btn-sm tx-action"
          aria-disabled={last || undefined}
          onClick={() => { if (!last) onPageChange(page + 1); }}
        >
          Trang sau
        </button>
      </div>
    </nav>
  );
}

function StockByItemReportContent({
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
  const [activeSku, setActiveSku] = useState<string | undefined>(undefined);
  const activeKey = useMemo(
    () => buildStockByItemKey(warehouseId, activeSku),
    [warehouseId, activeSku],
  );

  const [loaded, setLoaded] = useState<LoadedStockByItemState | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<StockByItemErrorState | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const [skuListPage, setSkuListPage] = useState(1);
  const [pageBySku, setPageBySku] = useState(() => new Map<string, number>());
  const [copyFeedback, setCopyFeedback] = useState<{ key: string; success: boolean } | null>(null);
  const isMobileLayout = useSyncExternalStore(subscribeMobileRows, matchesMobileRows, serverMobileRows);

  const reportSeqRef = useRef(0);
  const reportAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const loadingInFlightRef = useRef(false);
  const exportingInFlightRef = useRef(false);
  const skuInputRef = useRef<HTMLInputElement>(null);
  const refreshButtonRef = useRef<HTMLButtonElement>(null);
  const exportButtonRef = useRef<HTMLButtonElement>(null);
  const copyAttemptRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  const cancelCopyFeedback = useCallback(() => {
    copyAttemptRef.current += 1;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const copyValue = useCallback(async (key: string, value: string) => {
    cancelCopyFeedback();
    const attempt = copyAttemptRef.current;
    setCopyFeedback(null);
    let success = false;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(value);
      success = true;
    } catch {
      // Keep the code visible so it can still be selected and copied manually.
    }
    if (attempt !== copyAttemptRef.current) return;
    setCopyFeedback({ key, success });
    copyTimerRef.current = window.setTimeout(() => setCopyFeedback(null), 1800);
  }, [cancelCopyFeedback]);

  const fetchReport = useCallback(
    async (targetWarehouseId: string, sku: string | undefined) => {
      reportAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      exportAbortRef.current = null;
      exportingInFlightRef.current = false;
      setExporting(false);
      setExportError(null);
      cancelCopyFeedback();
      setCopyFeedback(null);

      if (!token || !targetWarehouseId) {
        loadingInFlightRef.current = false;
        setLoaded(null);
        setLoadError(null);
        setLoading(false);
        return;
      }

      const controller = new AbortController();
      reportAbortRef.current = controller;
      loadingInFlightRef.current = true;
      const seq = ++reportSeqRef.current;
      const requestKey = buildStockByItemKey(targetWarehouseId, sku);

      // Clear previous warehouse / SKU data immediately while waiting.
      setLoaded(null);
      setLoadError(null);
      setLoading(true);
      setSkuListPage(1);
      setPageBySku(new Map());

      try {
        const result = await htmartApi.getStockByItemReport(token, targetWarehouseId, {
          sku,
          signal: controller.signal,
          onUnauthorized: () => { if (!controller.signal.aborted) handleUnauthorized(); },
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
          loadingInFlightRef.current = false;
          setLoading(false);
        }
      }
    },
    [token, handleUnauthorized, cancelCopyFeedback],
  );

  useEffect(() => {
    void fetchReport(warehouseId, activeSku);
    return () => {
      reportAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      cancelCopyFeedback();
      loadingInFlightRef.current = false;
      exportingInFlightRef.current = false;
    };
  }, [warehouseId, activeSku, fetchReport, cancelCopyFeedback]);

  const activeReport = useMemo(() => {
    if (!loaded || loaded.key !== activeKey) return null;
    return loaded.report;
  }, [loaded, activeKey]);

  const activeError = loadError?.key === activeKey ? loadError : null;
  const isWaiting = loading || (Boolean(warehouseId) && !activeError && activeReport === null);
  const rows: StockByItemReportRow[] = activeReport?.rows ?? [];
  const skuListStart = (skuListPage - 1) * SKUS_PER_PAGE;
  const visibleSkuRows = rows.slice(skuListStart, skuListStart + SKUS_PER_PAGE);

  const totals = useMemo(() => {
    let quantity = 0n;
    let tracked = 0n;
    let untracked = 0n;
    for (const row of rows) {
      quantity += BigInt(row.quantity);
      tracked += BigInt(row.trackedQuantity);
      untracked += BigInt(row.untrackedQuantity);
    }
    return { quantity, tracked, untracked };
  }, [rows]);

  const normalizedDraft = normalizeReportSkuFilter(skuInput);
  const hasUnappliedDraft = normalizedDraft !== activeSku;
  const canRefresh = Boolean(token && warehouseId && !isWaiting);
  const canExport = Boolean(token && activeReport && !isWaiting && !exporting);

  function handleFilterSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextSku = normalizeReportSkuFilter(skuInput);
    const nextKey = buildStockByItemKey(warehouseId, nextSku);
    if (nextKey === activeKey) {
      if (!loadingInFlightRef.current && (activeError || (!activeReport && !isWaiting))) {
        void fetchReport(warehouseId, nextSku);
      }
      return;
    }
    setActiveSku(nextSku);
  }

  function handleClearFilter() {
    setSkuInput('');
    setExportError(null);
    setActiveSku(undefined);
    skuInputRef.current?.focus();
  }

  function handleRefreshClick() {
    if (!canRefresh || loadingInFlightRef.current) return;
    void fetchReport(warehouseId, activeSku);
  }

  async function handleExportCsv() {
    if (!token || !canExport || exportingInFlightRef.current) return;
    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;
    exportingInFlightRef.current = true;

    setExporting(true);
    setExportError(null);

    try {
      const { csv, filename } = await htmartApi.exportStockByItemReportCsv(token, warehouseId, {
        sku: activeSku,
        signal: controller.signal,
        onUnauthorized: () => { if (!controller.signal.aborted) handleUnauthorized(); },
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
      setExportError(formatApiError(error, 'export'));
    } finally {
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null;
      }
      if (!controller.signal.aborted) {
        exportingInFlightRef.current = false;
        setExporting(false);
      }
    }
  }

  function setSkuPage(sku: string, page: number) {
    setPageBySku((previous) => new Map(previous).set(sku, page));
  }

  function renderEpc(epc: string, sku: string, itemId: string) {
    const key = JSON.stringify([sku, itemId]);
    const feedback = copyFeedback?.key === key ? copyFeedback : null;

    return (
      <div className="scan-epc-cell">
        <span className="code-text code-wrap">{epc}</span>
        <button
          type="button"
          className={`copy-inline-btn scan-copy-icon-btn${feedback?.success ? ' copied' : ''}`}
          onClick={() => void copyValue(key, epc)}
          aria-label={`Sao chép EPC ${epc}`}
          title={feedback ? feedback.success ? 'Đã chép EPC' : 'Không chép được' : 'Sao chép EPC'}
        >
          {feedback?.success ? <IconCheckCircle size={13} /> : <IconCopy size={13} />}
          {feedback && !feedback.success ? <span>Không chép được</span> : null}
        </button>
      </div>
    );
  }

  const reportWarehouseLabel = activeReport?.warehouseId || warehouseId;

  return (
    <div className="section-stack">
      <span className="sr-only" role="status">
        {activeReport && copyFeedback && (copyFeedback.success ? 'Đã chép mã.' : 'Không chép được mã.')}
      </span>
      <div className="page-header">
        <div className="page-title-group">
          <div className="page-title-row">
            <h1 className="page-title">Tồn kho theo cá thể</h1>
            {reportWarehouseLabel ? (
              <span className="status-pill info">
                <IconWarehouse size={12} />
                <span className="code-text">{reportWarehouseLabel}</span>
              </span>
            ) : null}
          </div>
          <p className="page-subtitle">Tìm mã hàng để xem từng món có tem RFID và phần hàng theo số lượng.</p>
        </div>

        <div className="page-actions">
          <button
            ref={refreshButtonRef}
            type="button"
            className="btn btn-secondary tx-action"
            onClick={handleRefreshClick}
            aria-disabled={!canRefresh}
            aria-busy={isWaiting}
          >
            {isWaiting ? (
              <>
                <span className="spinner spinner-sm" aria-hidden="true" />
                <span>Đang làm mới…</span>
              </>
            ) : (
              <>
                <IconRefresh size={15} />
                <span>Làm mới</span>
              </>
            )}
          </button>
          <button
            ref={exportButtonRef}
            type="button"
            className="btn btn-primary tx-action"
            onClick={() => void handleExportCsv()}
            aria-disabled={!canExport}
            aria-busy={exporting}
          >
            {exporting ? (
              <>
                <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                <span>Đang tải CSV…</span>
              </>
            ) : (
              <>
                <IconDownload size={15} />
                <span>Tải CSV</span>
              </>
            )}
          </button>
        </div>
      </div>

      {exportError ? (
        <div className="alert alert-error" role="alert">
          <IconAlertCircle size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-title">Không thể tải tệp CSV tồn kho theo cá thể</p>
            <p className="alert-text">{exportError}</p>
            {canExport ? (
              <div className="alert-actions">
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
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {!warehouseId ? (
        <div className="surface">
          <div className="empty-state">
            <div className="empty-icon">
              <IconBarcode size={20} />
            </div>
            <h2 className="empty-title">Chưa có kho được cấp quyền</h2>
            <p className="empty-desc">
              Danh sách kho từ máy chủ đang trống nên không có dữ liệu tồn kho theo cá thể để hiển thị.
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
            <h2 className="empty-title">Không có quyền xem tồn kho theo cá thể kho {warehouseId}</h2>
            <p className="empty-desc">
              Tài khoản <span className="code-text">{user?.id ?? ''}</span> không được cấp quyền đọc báo
              cáo tồn kho theo cá thể tại kho <span className="code-text">{warehouseId}</span>.
            </p>
            {fallbackWarehouseId && fallbackWarehouseId !== warehouseId ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onSelectPermittedWarehouse(fallbackWarehouseId)}
              >
                Xem tồn kho theo cá thể kho {fallbackWarehouseId}
              </button>
            ) : null}
          </div>
        </section>
      ) : (
        <>
          <section className="surface" aria-label={`Bộ lọc tồn kho theo cá thể kho ${warehouseId}`}>
            <div className="report-filter-bar" style={{ borderBottom: activeSku ? undefined : 'none' }}>
              <form className="report-filter-form" onSubmit={handleFilterSubmit} noValidate>
                <div className="report-filter-field sku" style={{ maxWidth: '300px' }}>
                  <label htmlFor="stock-by-item-sku-filter" className="report-filter-label">
                    Mã SKU
                  </label>
                  <div className="input-wrap">
                    <span className="input-leading-icon">
                      <IconSearch size={15} />
                    </span>
                    <input
                      ref={skuInputRef}
                      id="stock-by-item-sku-filter"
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

                <div className="report-filter-actions">
                  <button type="submit" className="btn btn-secondary btn-sm">
                    Lọc
                  </button>
                  {skuInput || activeSku ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={handleClearFilter}
                    >
                      Xóa lọc
                    </button>
                  ) : null}
                </div>
              </form>

              <div className="report-filter-meta">
                <div className="report-tz-note">
                  <span className="report-tz-badge">
                    <IconWarehouse size={12} />
                    <span>Vị trí cấp kho: {reportWarehouseLabel}</span>
                  </span>
                  <span>
                    {hasUnappliedDraft
                      ? 'Mã SKU đã thay đổi — bấm Lọc hoặc Enter để áp dụng cho bảng và CSV.'
                      : 'Tải CSV xuất toàn bộ kết quả theo bộ lọc đang áp dụng (không phụ thuộc phân trang hiển thị).'}
                  </span>
                </div>

                {activeReport ? (
                  <div className="tabular" style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
                    {formatNumberVi(rows.length)} SKU · Tổng tồn:{' '}
                    <strong style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                      {formatNumberVi(totals.quantity)}
                    </strong>
                  </div>
                ) : null}
              </div>
            </div>

            {activeSku ? (
              <div
                className="active-filter-chip"
                style={{ marginTop: '12px', marginBottom: '12px' }}
                role="status"
              >
                <div className="active-filter-chip-text">
                  <span style={{ fontWeight: 500 }}>Đang lọc chính xác theo mã SKU:</span>{' '}
                  <strong className="code-text code-wrap" style={{ fontWeight: 600 }}>
                    {activeSku}
                  </strong>{' '}
                  <span>(áp dụng chung cho bảng và tệp CSV tải xuống)</span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleClearFilter}
                  style={{ flexShrink: 0 }}
                >
                  Xóa lọc
                </button>
              </div>
            ) : null}
          </section>

          {activeError ? (
            <div className="surface surface-padded">
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-title">
                    Không thể tải báo cáo tồn kho theo cá thể của {warehouseId}
                  </p>
                  <p className="alert-text">{activeError.message}</p>
                  <div className="alert-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        refreshButtonRef.current?.focus();
                        handleRefreshClick();
                      }}
                    >
                      Thử tải lại
                    </button>
                    {activeSku ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={handleClearFilter}
                      >
                        Xóa lọc SKU
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          ) : isWaiting ? (
            <div className="surface">
              <div className="loading-box" role="status" aria-live="polite">
                <span className="spinner" aria-hidden="true" />
                <span>
                  Đang tải tồn kho theo cá thể của {warehouseId}
                  {activeSku ? ` (SKU ${activeSku})` : ''}…
                </span>
              </div>
            </div>
          ) : rows.length === 0 ? (
            <div className="surface">
              <div className="empty-state">
                <div className="empty-icon">
                  <IconBarcode size={20} />
                </div>
                <h2 className="empty-title">
                  {activeSku
                    ? `Không có tồn kho cho mã SKU "${activeSku}" tại ${reportWarehouseLabel}`
                    : `Kho ${reportWarehouseLabel} hiện chưa có tồn kho`}
                </h2>
                <p className="empty-desc">
                  {activeSku
                    ? 'Bộ lọc so khớp chính xác theo chuỗi mã SKU (gồm cả số 0 đầu). Bạn có thể xóa lọc để xem toàn kho hoặc tải CSV gồm hàng tiêu đề.'
                    : 'Các cá thể RFID và tồn theo số lượng sẽ xuất hiện tại đây sau khi được ghi sổ vào kho.'}
                </p>
                {activeSku ? (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={handleClearFilter}>
                    Xóa lọc SKU
                  </button>
                ) : null}
              </div>
            </div>
          ) : (
            <>
              <div className="surface">
                <div
                  className="kpi-strip cols-4"
                  aria-label={`Tổng hợp tồn kho theo cá thể tại ${reportWarehouseLabel}`}
                >
                  <div className="kpi-cell">
                    <span className="kpi-label">SKU có tồn</span>
                    <span className="kpi-value">{formatNumberVi(rows.length)}</span>
                  </div>
                  <div className="kpi-cell">
                    <span className="kpi-label">Tổng tồn kho</span>
                    <span className="kpi-value accent">{formatNumberVi(totals.quantity)}</span>
                  </div>
                  <div className="kpi-cell">
                    <span className="kpi-label">Tồn theo cá thể</span>
                    <span className="kpi-value success">{formatNumberVi(totals.tracked)}</span>
                  </div>
                  <div className="kpi-cell">
                    <span className="kpi-label">Chỉ theo số lượng</span>
                    <span className="kpi-value">{formatNumberVi(totals.untracked)}</span>
                  </div>
                </div>
              </div>

              <StockPagination
                className="surface tx-pagination"
                label="Phân trang SKU"
                count={rows.length}
                page={skuListPage}
                pageSize={SKUS_PER_PAGE}
                unit="SKU"
                onPageChange={setSkuListPage}
              />
              <div
                className="discrepancy-session-list"
                aria-label={`Danh sách SKU và cá thể tại kho ${reportWarehouseLabel}`}
              >
                {visibleSkuRows.map((row) => {
                  const totalItems = row.items.length;
                  const currentPage = pageBySku.get(row.sku) ?? 1;
                  const startIdx = (currentPage - 1) * ITEMS_PER_PAGE;
                  const visibleItems = row.items.slice(startIdx, startIdx + ITEMS_PER_PAGE);
                  const skuCopyKey = `sku-${row.sku}`;
                  const skuCopyFeedback = copyFeedback?.key === skuCopyKey ? copyFeedback : null;
                  const pendingCount = row.items.filter(
                    (item) => item.tagStatus === 'pendingVerification',
                  ).length;

                  return (
                    <article key={row.sku} className="surface" aria-label={`SKU ${row.sku}`}>
                      <div className="discrepancy-session-head">
                        <div className="discrepancy-session-head-main">
                          <div className="discrepancy-session-title-row">
                            <h2 className="discrepancy-session-title">
                              SKU <span className="code-text">{row.sku}</span>
                            </h2>
                            <span className="status-pill info">
                              <span className="code-text">Kho {reportWarehouseLabel}</span>
                            </span>
                            {pendingCount > 0 ? (
                              <span className="status-pill preview">
                                <IconClock size={12} />
                                <span>{formatNumberVi(pendingCount)} chờ xác minh tem</span>
                              </span>
                            ) : null}
                          </div>

                          <div className="discrepancy-session-meta">
                            <span>
                              Tổng tồn:{' '}
                              <strong className="tabular" style={{ color: 'var(--text-primary)' }}>
                                {formatNumberVi(row.quantity)}
                              </strong>
                            </span>
                            <span>
                              Cá thể:{' '}
                              <strong className="tabular" style={{ color: 'var(--text-primary)' }}>
                                {formatNumberVi(row.trackedQuantity)}
                              </strong>
                            </span>
                            <span>
                              Chỉ theo số lượng:{' '}
                              <strong className="tabular" style={{ color: 'var(--text-primary)' }}>
                                {formatNumberVi(row.untrackedQuantity)}
                              </strong>
                            </span>
                          </div>
                        </div>

                        <div className="discrepancy-session-actions">
                          <button
                            type="button"
                            className={`copy-inline-btn${skuCopyFeedback?.success ? ' copied' : ''}`}
                            onClick={() => void copyValue(skuCopyKey, row.sku)}
                          >
                            {skuCopyFeedback?.success ? (
                              <IconCheckCircle size={13} />
                            ) : (
                              <IconCopy size={13} />
                            )}
                            <span>
                              {skuCopyFeedback ? skuCopyFeedback.success ? 'Đã chép SKU' : 'Không chép được' : 'Sao chép SKU'}
                            </span>
                          </button>
                        </div>
                      </div>

                      {row.untrackedQuantity > 0 ? (
                        <div className="stock-item-quantity-note" role="status">
                          <IconInfo size={15} />
                          <span>
                            Có{' '}
                            <strong className="tabular" style={{ color: 'var(--text-primary)' }}>
                              {formatNumberVi(row.untrackedQuantity)}
                            </strong>{' '}
                            đơn vị tồn chỉ quản lý theo số lượng tại{' '}
                            <strong className="code-text">{reportWarehouseLabel}</strong> (không gắn mã cá
                            thể RFID).
                          </span>
                        </div>
                      ) : null}

                      {totalItems > 0 ? (
                        <>
                          {!isMobileLayout ? (
                            <div className="table-scroll desktop-table">
                              <table className="data-table scan-history-table stock-by-item-table">
                                <thead>
                                  <tr>
                                    <th scope="col" style={{ minWidth: '124px' }}>
                                      Mã cá thể
                                    </th>
                                    <th scope="col" style={{ minWidth: '132px' }}>
                                      Barcode
                                    </th>
                                    <th scope="col" style={{ minWidth: '240px' }}>
                                      EPC
                                    </th>
                                    <th scope="col" style={{ minWidth: '154px' }}>
                                      Trạng thái tem
                                    </th>
                                    <th scope="col" style={{ minWidth: '104px' }}>
                                      Vị trí kho
                                    </th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {visibleItems.map((item) => {
                                    const isPending = item.tagStatus === 'pendingVerification';
                                    return (
                                      <tr key={item.itemId}>
                                        <td className="code-text code-wrap" style={{ fontWeight: 600 }}>
                                          {item.itemId}
                                        </td>
                                        <td className="code-text code-wrap">
                                          {isPending ? '' : item.barcode}
                                        </td>
                                        <td>
                                          {isPending ? null : renderEpc(item.epc, row.sku, item.itemId)}
                                        </td>
                                        <td>
                                          {isPending ? (
                                            <span className="status-pill preview">
                                              <IconClock size={12} />
                                              <span>Chờ xác minh tem</span>
                                            </span>
                                          ) : (
                                            <span className="status-pill approved">
                                              <IconCheckCircle size={12} />
                                              <span>Đang hiệu lực</span>
                                            </span>
                                          )}
                                        </td>
                                        <td>
                                          <span className="status-pill info code-text">
                                            {reportWarehouseLabel}
                                          </span>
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
                              aria-label={`Danh sách cá thể của SKU ${row.sku} tại ${reportWarehouseLabel}`}
                            >
                              {visibleItems.map((item) => {
                                const isPending = item.tagStatus === 'pendingVerification';
                                return (
                                  <article key={item.itemId} className="mobile-card" role="listitem">
                                    <div className="mobile-card-top">
                                      <span
                                        className="code-text code-wrap"
                                        style={{ fontWeight: 700, fontSize: '14.5px' }}
                                      >
                                        {item.itemId}
                                      </span>
                                      {isPending ? (
                                        <span className="status-pill preview">
                                          <IconClock size={12} />
                                          <span>Chờ xác minh tem</span>
                                        </span>
                                      ) : (
                                        <span className="status-pill approved">
                                          <IconCheckCircle size={12} />
                                          <span>Đang hiệu lực</span>
                                        </span>
                                      )}
                                    </div>

                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                                      <div className="mobile-kv">
                                        <span className="mobile-kv-label">Vị trí kho</span>
                                        <span
                                          className="status-pill info code-text"
                                          style={{ alignSelf: 'flex-start' }}
                                        >
                                          {reportWarehouseLabel}
                                        </span>
                                      </div>
                                      <div className="mobile-kv">
                                        <span className="mobile-kv-label">Barcode</span>
                                        <span className="code-text code-wrap">
                                          {isPending ? '' : item.barcode}
                                        </span>
                                      </div>
                                      <div className="mobile-kv">
                                        <span className="mobile-kv-label">EPC</span>
                                        {isPending ? <span /> : renderEpc(item.epc, row.sku, item.itemId)}
                                      </div>
                                    </div>
                                  </article>
                                );
                              })}
                            </div>
                          )}
                          <StockPagination
                            className="stock-item-pagination"
                            label={`Phân trang cá thể của SKU ${row.sku}`}
                            count={totalItems}
                            page={currentPage}
                            pageSize={ITEMS_PER_PAGE}
                            unit="cá thể"
                            onPageChange={(page) => setSkuPage(row.sku, page)}
                          />
                        </>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function StockByItemReportWorkspace() {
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
      replaceStockByItemUrl(nextWarehouseId);
    },
    [selectWarehouse],
  );

  return (
    <AppShell
      loginTargetHint={
        queryWarehouse
          ? `Đăng nhập để xem tồn kho theo cá thể của kho ${queryWarehouse}.`
          : 'Đăng nhập để xem tồn kho theo cá thể.'
      }
      warehousePicker={{
        value: permittedFromUrl ?? selectedWarehouseId,
        onChange: handleWarehouseChange,
      }}
    >
      <StockByItemReportContent
        warehouseId={targetWarehouseId}
        fallbackWarehouseId={selectedWarehouseId || warehouses[0]?.id || ''}
        onSelectPermittedWarehouse={handleWarehouseChange}
      />
    </AppShell>
  );
}

export default function StockByItemReportPage() {
  return (
    <Suspense
      fallback={
        <main className="main-container">
          <div className="surface">
            <div className="loading-box" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Đang chuẩn bị báo cáo tồn kho theo cá thể…</span>
            </div>
          </div>
        </main>
      }
    >
      <StockByItemReportWorkspace />
    </Suspense>
  );
}
