'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconArrowRight,
  IconCheckCircle,
  IconClipboardCheck,
  IconClock,
  IconCopy,
  IconDownload,
  IconRefresh,
  IconSearch,
  IconShieldAlert,
  IconTag,
  IconWarningTriangle,
} from '@/components/Icons';
import { InventoryStatusBadge } from '@/components/StatusBadge';
import { useSession } from '@/context/SessionContext';
import { htmartApi } from '@/lib/api';
import { formatNumberVi } from '@/lib/dependencies';
import { ApiError, formatApiError, isAbortError } from '@/lib/errors';
import type {
  InventoryDiscrepancyReportResponse,
  InventoryDiscrepancyReportSession,
  InventoryDiscrepancyRow,
} from '@/lib/types';

interface LoadedDiscrepancyState {
  key: string;
  report: InventoryDiscrepancyReportResponse;
}

interface DiscrepancyErrorState {
  key: string;
  status: number;
  code: string;
  message: string;
}

interface DiscrepancyGroupCounts {
  missing: number;
  extra: number;
  misplaced: number;
  unknownBarcode: number;
  unknownEpc: number;
  adjusted: number;
}

function normalizeCountIdFilter(raw: string): string | undefined {
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function buildDiscrepancyReportKey(warehouseId: string, countId?: string): string {
  return JSON.stringify([warehouseId, countId ?? '']);
}

function formatVietnamDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

function summarizeSessionRows(rows: InventoryDiscrepancyRow[]): DiscrepancyGroupCounts {
  const counts: DiscrepancyGroupCounts = {
    missing: 0,
    extra: 0,
    misplaced: 0,
    unknownBarcode: 0,
    unknownEpc: 0,
    adjusted: 0,
  };
  for (const row of rows) {
    counts[row.type] += 1;
    if ('adjustment' in row && row.adjustment) {
      counts.adjusted += 1;
    }
  }
  return counts;
}

function getRowCode(row: InventoryDiscrepancyRow): string {
  return 'itemId' in row ? row.itemId : row.code;
}

function formatAdjustmentEndpoint(warehouseId: string | null): string {
  return warehouseId ?? 'Ngoài tồn';
}

function renderDiscrepancyTypePill(type: InventoryDiscrepancyRow['type']) {
  switch (type) {
    case 'missing':
      return (
        <span className="status-pill error">
          <IconAlertCircle size={12} />
          <span>Thiếu</span>
        </span>
      );
    case 'extra':
      return (
        <span className="status-pill preview">
          <IconWarningTriangle size={12} />
          <span>Thừa</span>
        </span>
      );
    case 'misplaced':
      return (
        <span className="status-pill info">
          <IconArrowRight size={12} />
          <span>Sai kho</span>
        </span>
      );
    case 'unknownBarcode':
      return (
        <span className="status-pill neutral">
          <IconTag size={12} />
          <span>Barcode lạ</span>
        </span>
      );
    case 'unknownEpc':
      return (
        <span className="status-pill neutral">
          <IconTag size={12} />
          <span>EPC lạ</span>
        </span>
      );
  }
}

function replaceDiscrepancyUrl(warehouseId: string) {
  const url = warehouseId
    ? `/reports/inventory-discrepancies?warehouse=${encodeURIComponent(warehouseId)}`
    : '/reports/inventory-discrepancies';
  window.history.replaceState(null, '', url);
}

function InventoryDiscrepancyReportContent({
  warehouseId,
  fallbackWarehouseId,
  onSelectPermittedWarehouse,
}: {
  warehouseId: string;
  fallbackWarehouseId: string;
  onSelectPermittedWarehouse: (nextWarehouseId: string) => void;
}) {
  const { token, user, handleUnauthorized } = useSession();

  const [countIdInput, setCountIdInput] = useState('');
  const [activeCountId, setActiveCountId] = useState<string | undefined>(undefined);
  const activeKey = useMemo(
    () => buildDiscrepancyReportKey(warehouseId, activeCountId),
    [warehouseId, activeCountId],
  );

  const [loaded, setLoaded] = useState<LoadedDiscrepancyState | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<DiscrepancyErrorState | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const [copyFeedback, setCopyFeedback] = useState<{ key: string; copied: boolean } | null>(null);
  const copiedKey = copyFeedback?.copied ? copyFeedback.key : null;
  const failedCopyKey = copyFeedback?.copied === false ? copyFeedback.key : null;

  const reportSeqRef = useRef(0);
  const reportAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const countIdInputRef = useRef<HTMLInputElement>(null);
  const copyRequestRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      copyRequestRef.current += 1;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const copyValue = useCallback(async (key: string, value: string) => {
    const requestId = ++copyRequestRef.current;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopyFeedback(null);
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        copied = true;
      }
    } catch {
      // Show the manual copy instructions when the browser denies clipboard access.
    }
    if (requestId !== copyRequestRef.current) return;
    setCopyFeedback({ key, copied });
    if (copied) {
      copyTimerRef.current = window.setTimeout(() => {
        setCopyFeedback(null);
        copyTimerRef.current = null;
      }, 1600);
    }
  }, []);

  const fetchReport = useCallback(
    async (targetWarehouseId: string, countId: string | undefined) => {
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
      const requestKey = buildDiscrepancyReportKey(targetWarehouseId, countId);

      // Hide stale sessions immediately while the new selection loads.
      setLoaded(null);
      setLoadError(null);
      setLoading(true);

      try {
        const result = await htmartApi.getInventoryDiscrepancyReport(token, targetWarehouseId, {
          countId,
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
          message: formatApiError(error, 'inventory'),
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
    void fetchReport(warehouseId, activeCountId);
    return () => {
      reportAbortRef.current?.abort();
      exportAbortRef.current?.abort();
    };
  }, [warehouseId, activeCountId, fetchReport]);

  const activeReport = useMemo(() => {
    if (!loaded || loaded.key !== activeKey) return null;
    return loaded.report;
  }, [loaded, activeKey]);

  const activeError = loadError?.key === activeKey ? loadError : null;
  const isWaiting = loading || (Boolean(warehouseId) && !activeError && activeReport === null);
  const sessions: InventoryDiscrepancyReportSession[] = activeReport?.sessions ?? [];
  const totalDiscrepancyRows = useMemo(
    () => sessions.reduce((sum, session) => sum + session.rows.length, 0),
    [sessions],
  );

  const normalizedDraft = normalizeCountIdFilter(countIdInput);
  const hasUnappliedDraft = normalizedDraft !== activeCountId;
  const canExport = Boolean(token && activeReport && sessions.length > 0 && !isWaiting && !exporting);

  function handleFilterSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextCountId = normalizeCountIdFilter(countIdInput);
    const nextKey = buildDiscrepancyReportKey(warehouseId, nextCountId);
    if (nextKey === activeKey) {
      if (activeError || (!activeReport && !isWaiting)) {
        void fetchReport(warehouseId, nextCountId);
      }
      return;
    }
    setActiveCountId(nextCountId);
  }

  function handleClearFilter() {
    setCountIdInput('');
    setExportError(null);
    setActiveCountId(undefined);
    countIdInputRef.current?.focus();
  }

  function handleFocusSingleSession(targetCountId: string) {
    setCountIdInput(targetCountId);
    setActiveCountId(targetCountId);
    countIdInputRef.current?.focus();
  }

  async function handleExportCsv() {
    if (!token || !canExport) return;
    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;

    setExporting(true);
    setExportError(null);

    try {
      const { csv, filename } = await htmartApi.exportInventoryDiscrepancyReportCsv(
        token,
        warehouseId,
        {
          countId: activeCountId,
          signal: controller.signal,
          onUnauthorized: handleUnauthorized,
        },
      );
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
      setExportError(formatApiError(error, 'inventory'));
    } finally {
      if (!controller.signal.aborted) {
        setExporting(false);
      }
    }
  }

  const copyFailureMessage = (
    <p className="field-hint" role="alert">Không thể sao chép tự động. Hãy chọn mã và sao chép thủ công.</p>
  );

  return (
    <div className="section-stack">
      <span className="sr-only" role="status">{copiedKey ? 'Đã sao chép mã.' : ''}</span>
      <div className="page-header">
        <div className="page-title-group">
          <div className="page-title-row">
            <h1 className="page-title">Báo cáo chênh lệch kiểm kê</h1>
            {warehouseId ? (
              <span className="status-pill info">
                <span className="code-text">{warehouseId}</span>
              </span>
            ) : null}
          </div>
          <p className="page-subtitle">Xem hàng thiếu, thừa, sai kho và các điều chỉnh sau kiểm kê.</p>
        </div>

        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void fetchReport(warehouseId, activeCountId)}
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
            <p className="alert-title">Không thể tải tệp CSV chênh lệch kiểm kê</p>
            <p className="alert-text">{exportError}</p>
            {canExport ? (
              <div className="alert-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleExportCsv()}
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
              <IconClipboardCheck size={20} />
            </div>
            <h2 className="empty-title">Chưa có kho được cấp quyền</h2>
            <p className="empty-desc">
              Danh sách kho từ máy chủ đang trống nên chưa có dữ liệu báo cáo chênh lệch kiểm kê để hiển
              thị.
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
              Tài khoản <span className="code-text">{user?.id ?? ''}</span> không được cấp quyền đọc báo
              cáo chênh lệch kiểm kê tại kho <span className="code-text">{warehouseId}</span>.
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
        <>
          <section className="surface" aria-label={`Bộ lọc báo cáo chênh lệch kiểm kê kho ${warehouseId}`}>
            <div className="report-filter-bar" style={{ borderBottom: activeCountId ? undefined : 'none' }}>
              <form className="report-filter-form" onSubmit={handleFilterSubmit} noValidate>
                <div className="report-filter-field sku" style={{ maxWidth: '340px' }}>
                  <label htmlFor="discrepancy-count-id-filter" className="report-filter-label">
                    Mã phiên kiểm kê
                  </label>
                  <div className="input-wrap">
                    <span className="input-leading-icon">
                      <IconSearch size={15} />
                    </span>
                    <input
                      ref={countIdInputRef}
                      id="discrepancy-count-id-filter"
                      type="text"
                      className="input input-sm has-leading-icon code-text"
                      placeholder="Ví dụ: KK-001"
                      value={countIdInput}
                      onChange={(event) => setCountIdInput(event.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>
                </div>

                <div className="report-filter-actions">
                  <button type="submit" className="btn btn-secondary btn-sm">
                    Lọc
                  </button>
                  {countIdInput || activeCountId ? (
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
                  <span>
                    {hasUnappliedDraft
                      ? 'Mã phiên đã thay đổi — bấm Lọc hoặc Enter để áp dụng cho bảng và CSV.'
                      : activeCountId
                        ? 'So khớp chính xác theo chuỗi mã phiên trong kho đang chọn.'
                        : `Đang xem tất cả phiên kiểm kê tại ${warehouseId}. Nhập mã phiên để tra riêng một phiên.`}
                  </span>
                </div>

                {activeReport ? (
                  <div className="tabular" style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
                    {formatNumberVi(sessions.length)} phiên ·{' '}
                    <strong style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                      {formatNumberVi(totalDiscrepancyRows)} dòng chênh lệch
                    </strong>
                  </div>
                ) : null}
              </div>
            </div>

            {activeCountId ? (
              <div
                className="active-filter-chip"
                style={{ marginTop: '12px', marginBottom: '12px' }}
                role="status"
              >
                <div className="active-filter-chip-text">
                  <span style={{ fontWeight: 500 }}>Đang lọc chính xác theo mã phiên:</span>{' '}
                  <strong className="code-text code-wrap" style={{ fontWeight: 600 }}>
                    {activeCountId}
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
                    Không thể tải báo cáo chênh lệch kiểm kê của {warehouseId}
                  </p>
                  <p className="alert-text">{activeError.message}</p>
                  <div className="alert-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void fetchReport(warehouseId, activeCountId)}
                    >
                      Thử tải lại
                    </button>
                    {activeCountId ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={handleClearFilter}
                      >
                        Xóa lọc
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
                  Đang tải báo cáo chênh lệch kiểm kê của {warehouseId}
                  {activeCountId ? ` (phiên ${activeCountId})` : ''}…
                </span>
              </div>
            </div>
          ) : sessions.length === 0 ? (
            <div className="surface">
              <div className="empty-state">
                <div className="empty-icon">
                  <IconClipboardCheck size={20} />
                </div>
                <h2 className="empty-title">
                  {activeCountId
                    ? 'Không tìm thấy phiên trong kho đang chọn'
                    : 'Kho chưa có phiên kiểm kê'}
                </h2>
                <p className="empty-desc">
                  {activeCountId ? (
                    <>
                      Không có phiên kiểm kê mang mã{' '}
                      <strong className="code-text code-wrap">{activeCountId}</strong> tại kho{' '}
                      <strong className="code-text">{warehouseId}</strong>. Hãy kiểm tra lại mã phiên
                      hoặc đổi kho.
                    </>
                  ) : (
                    <>
                      Kho <strong className="code-text">{warehouseId}</strong> hiện chưa có phiên kiểm
                      kê nào được ghi nhận. Hãy mở phiên mới tại màn Kiểm kê.
                    </>
                  )}
                </p>
                {activeCountId ? (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={handleClearFilter}>
                    Xóa lọc
                  </button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="discrepancy-session-list" aria-label={`Danh sách phiên kiểm kê của ${warehouseId}`}>
              {sessions.map((session) => {
                const groups = summarizeSessionRows(session.rows);
                const copySessionKey = `session-${session.countId}`;

                return (
                  <article
                    key={session.countId}
                    className="surface"
                    aria-label={`Phiên kiểm kê ${session.countId}`}
                  >
                    <div className="discrepancy-session-head">
                      <div className="discrepancy-session-head-main">
                        <div className="discrepancy-session-title-row">
                          <h2 className="discrepancy-session-title">
                            Phiên <span className="code-text">{session.countId}</span>
                          </h2>
                          <InventoryStatusBadge status={session.status} />
                          {session.status === 'open' ? (
                            <span className="status-pill preview">
                              <IconWarningTriangle size={12} />
                              <span>Kết quả tạm thời</span>
                            </span>
                          ) : null}
                        </div>

                        <div className="discrepancy-session-meta">
                          {session.postedAt ? (
                            <span className="discrepancy-session-meta-item">
                              <IconClock size={13} />
                              <span>
                                Giờ chốt:{' '}
                                <strong className="tabular" style={{ color: 'var(--text-primary)' }}>
                                  {formatVietnamDateTime(session.postedAt)}
                                </strong>{' '}
                                (giờ Việt Nam, UTC+7)
                              </span>
                            </span>
                          ) : null}
                          {session.status === 'open' ? (
                            <span>
                              Phiên đang mở — kết quả tạm thời, có thể thay đổi khi tiếp tục quét hoặc chốt
                              tại màn Kiểm kê.
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="discrepancy-session-actions">
                        <button
                          type="button"
                          className={`copy-inline-btn${copiedKey === copySessionKey ? ' copied' : ''}`}
                          onClick={() => void copyValue(copySessionKey, session.countId)}
                        >
                          {copiedKey === copySessionKey ? (
                            <IconCheckCircle size={13} />
                          ) : (
                            <IconCopy size={13} />
                          )}
                          <span>{copiedKey === copySessionKey ? 'Đã chép mã' : 'Sao chép mã'}</span>
                        </button>
                        {!activeCountId ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => handleFocusSingleSession(session.countId)}
                          >
                            Lọc riêng phiên này
                          </button>
                        ) : null}
                        {failedCopyKey === copySessionKey ? copyFailureMessage : null}
                      </div>
                    </div>

                    <div
                      className="kpi-strip cols-4"
                      style={{ borderBottom: '1px solid var(--border-hairline)' }}
                      aria-label={`Tổng hợp số liệu phiên ${session.countId}`}
                    >
                      <div className="kpi-cell">
                        <span className="kpi-label">Kỳ vọng</span>
                        <span className="kpi-value">{formatNumberVi(session.expectedCount)}</span>
                      </div>
                      <div className="kpi-cell">
                        <span className="kpi-label">Đã quan sát</span>
                        <span className="kpi-value accent">{formatNumberVi(session.observedCount)}</span>
                      </div>
                      <div className="kpi-cell">
                        <span className="kpi-label">Khớp</span>
                        <span className="kpi-value success">{formatNumberVi(session.matchedCount)}</span>
                      </div>
                      <div className="kpi-cell">
                        <span className="kpi-label">Dòng chênh lệch</span>
                        <span className={`kpi-value${session.rows.length > 0 ? ' danger' : ''}`}>
                          {formatNumberVi(session.rows.length)}
                        </span>
                      </div>
                    </div>

                    <div
                      className="discrepancy-group-bar"
                      aria-label={`Phân nhóm chênh lệch phiên ${session.countId}`}
                    >
                      <span
                        className={`discrepancy-group-chip${groups.missing > 0 ? ' missing' : ''}`}
                      >
                        Thiếu: <strong className="tabular">{formatNumberVi(groups.missing)}</strong>
                      </span>
                      <span
                        className={`discrepancy-group-chip${groups.extra > 0 ? ' extra' : ''}`}
                      >
                        Thừa: <strong className="tabular">{formatNumberVi(groups.extra)}</strong>
                      </span>
                      <span
                        className={`discrepancy-group-chip${groups.misplaced > 0 ? ' misplaced' : ''}`}
                      >
                        Sai kho: <strong className="tabular">{formatNumberVi(groups.misplaced)}</strong>
                      </span>
                      <span
                        className={`discrepancy-group-chip${groups.unknownBarcode > 0 ? ' has-count' : ''}`}
                      >
                        Barcode lạ:{' '}
                        <strong className="tabular">{formatNumberVi(groups.unknownBarcode)}</strong>
                      </span>
                      <span
                        className={`discrepancy-group-chip${groups.unknownEpc > 0 ? ' has-count' : ''}`}
                      >
                        EPC lạ: <strong className="tabular">{formatNumberVi(groups.unknownEpc)}</strong>
                      </span>
                      <span
                        className={`discrepancy-group-chip${groups.adjusted > 0 ? ' adjusted' : ''}`}
                      >
                        Đã điều chỉnh:{' '}
                        <strong className="tabular">{formatNumberVi(groups.adjusted)}</strong>
                      </span>
                    </div>

                    {session.rows.length === 0 ? (
                      <div className="discrepancy-empty-session" role="status">
                        <IconCheckCircle size={18} />
                        <div className="discrepancy-empty-session-text">
                          <p className="discrepancy-empty-session-title">Phiên này không có chênh lệch</p>
                          <p className="discrepancy-empty-session-desc">
                            Không có dòng thiếu, thừa, sai kho hoặc mã lạ trong phạm vi quyền của tài
                            khoản. Bạn vẫn có thể tải tệp CSV cho phiên này.
                          </p>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="table-scroll desktop-table">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th scope="col" style={{ width: '148px' }}>
                                  Loại chênh lệch
                                </th>
                                <th scope="col">Cá thể hoặc mã quan sát</th>
                                <th scope="col" style={{ width: '140px' }}>
                                  Kho liên quan
                                </th>
                                <th scope="col" style={{ width: '290px' }}>
                                  Điều chỉnh
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {session.rows.map((row, index) => {
                                const code = getRowCode(row);
                                const rowCopyKey = `${session.countId}-${row.type}-${code}-${index}`;
                                const adjustment = 'adjustment' in row ? row.adjustment : undefined;
                                const relatedWarehouse =
                                  row.type === 'misplaced' ? row.otherWarehouseId : undefined;

                                return (
                                  <tr key={rowCopyKey}>
                                    <td>{renderDiscrepancyTypePill(row.type)}</td>
                                    <td>
                                      <div className="discrepancy-code-cell">
                                        <span className="code-text code-wrap" style={{ fontWeight: 600 }}>
                                          {code}
                                        </span>
                                        <button
                                          type="button"
                                          className={`copy-inline-btn${copiedKey === rowCopyKey ? ' copied' : ''}`}
                                          onClick={() => void copyValue(rowCopyKey, code)}
                                          aria-label={`Sao chép mã ${code}`}
                                        >
                                          {copiedKey === rowCopyKey ? (
                                            <IconCheckCircle size={12} />
                                          ) : (
                                            <IconCopy size={12} />
                                          )}
                                          <span>{copiedKey === rowCopyKey ? 'Đã chép' : 'Chép'}</span>
                                        </button>
                                      </div>
                                      {failedCopyKey === rowCopyKey ? copyFailureMessage : null}
                                    </td>
                                    <td>
                                      {relatedWarehouse ? (
                                        <span className="status-pill info code-text">
                                          {relatedWarehouse}
                                        </span>
                                      ) : (
                                        <span style={{ color: 'var(--text-muted)' }}>—</span>
                                      )}
                                    </td>
                                    <td>
                                      {adjustment ? (
                                        <div className="discrepancy-adj-cell">
                                          <span className="status-pill approved">
                                            <IconCheckCircle size={12} />
                                            <span>Đã điều chỉnh</span>
                                          </span>
                                          <span className="route-pill">
                                            <span className="code-text">
                                              {formatAdjustmentEndpoint(adjustment.fromWarehouseId)}
                                            </span>
                                            <span className="route-pill-sep" aria-hidden="true">
                                              <IconArrowRight size={12} />
                                            </span>
                                            <span className="code-text">
                                              {formatAdjustmentEndpoint(adjustment.toWarehouseId)}
                                            </span>
                                          </span>
                                        </div>
                                      ) : row.type === 'unknownBarcode' || row.type === 'unknownEpc' ? (
                                        <span style={{ color: 'var(--text-muted)' }}>—</span>
                                      ) : (
                                        <span style={{ color: 'var(--text-muted)', fontSize: '13px' }}>
                                          Chưa điều chỉnh
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        <div
                          className="mobile-card-list"
                          role="list"
                          aria-label={`Chi tiết chênh lệch phiên ${session.countId}`}
                        >
                          {session.rows.map((row, index) => {
                            const code = getRowCode(row);
                            const rowCopyKey = `m-${session.countId}-${row.type}-${code}-${index}`;
                            const adjustment = 'adjustment' in row ? row.adjustment : undefined;
                            const relatedWarehouse =
                              row.type === 'misplaced' ? row.otherWarehouseId : undefined;

                            return (
                              <article key={rowCopyKey} className="mobile-card" role="listitem">
                                <div className="mobile-card-top">
                                  {renderDiscrepancyTypePill(row.type)}
                                  {adjustment ? (
                                    <span className="status-pill approved">
                                      <IconCheckCircle size={12} />
                                      <span>Đã điều chỉnh</span>
                                    </span>
                                  ) : null}
                                </div>

                                <div className="discrepancy-code-cell">
                                  <span
                                    className="code-text code-wrap"
                                    style={{ fontWeight: 600, fontSize: '14.5px' }}
                                  >
                                    {code}
                                  </span>
                                  <button
                                    type="button"
                                    className={`copy-inline-btn${copiedKey === rowCopyKey ? ' copied' : ''}`}
                                    onClick={() => void copyValue(rowCopyKey, code)}
                                    aria-label={`Sao chép mã ${code}`}
                                  >
                                    {copiedKey === rowCopyKey ? (
                                      <IconCheckCircle size={12} />
                                    ) : (
                                      <IconCopy size={12} />
                                    )}
                                    <span>{copiedKey === rowCopyKey ? 'Đã chép' : 'Chép'}</span>
                                  </button>
                                </div>
                                {failedCopyKey === rowCopyKey ? copyFailureMessage : null}

                                {relatedWarehouse || adjustment ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                    {relatedWarehouse ? (
                                      <div className="mobile-kv">
                                        <span className="mobile-kv-label">Kho liên quan</span>
                                        <span className="status-pill info code-text">
                                          {relatedWarehouse}
                                        </span>
                                      </div>
                                    ) : null}
                                    {adjustment ? (
                                      <div className="mobile-kv">
                                        <span className="mobile-kv-label">Điều chỉnh</span>
                                        <span className="route-pill">
                                          <span className="code-text">
                                            {formatAdjustmentEndpoint(adjustment.fromWarehouseId)}
                                          </span>
                                          <span className="route-pill-sep" aria-hidden="true">
                                            <IconArrowRight size={12} />
                                          </span>
                                          <span className="code-text">
                                            {formatAdjustmentEndpoint(adjustment.toWarehouseId)}
                                          </span>
                                        </span>
                                      </div>
                                    ) : null}
                                  </div>
                                ) : row.type !== 'unknownBarcode' && row.type !== 'unknownEpc' ? (
                                  <div className="mobile-kv">
                                    <span className="mobile-kv-label">Điều chỉnh</span>
                                    <span style={{ color: 'var(--text-muted)', fontSize: '13px' }}>
                                      Chưa điều chỉnh
                                    </span>
                                  </div>
                                ) : null}
                              </article>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function InventoryDiscrepancyReportWorkspace() {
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
      replaceDiscrepancyUrl(nextWarehouseId);
    },
    [selectWarehouse],
  );

  return (
    <AppShell
      loginTargetHint={
        queryWarehouse
          ? `Đăng nhập để xem báo cáo chênh lệch kiểm kê của kho ${queryWarehouse}.`
          : 'Đăng nhập để xem báo cáo chênh lệch kiểm kê.'
      }
      warehousePicker={{
        value: permittedFromUrl ?? selectedWarehouseId,
        onChange: handleWarehouseChange,
      }}
    >
      <InventoryDiscrepancyReportContent
        key={targetWarehouseId || 'no-warehouse'}
        warehouseId={targetWarehouseId}
        fallbackWarehouseId={selectedWarehouseId || warehouses[0]?.id || ''}
        onSelectPermittedWarehouse={handleWarehouseChange}
      />
    </AppShell>
  );
}

export default function InventoryDiscrepancyReportPage() {
  return (
    <Suspense
      fallback={
        <main className="main-container">
          <div className="surface">
            <div className="loading-box" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Đang chuẩn bị báo cáo chênh lệch kiểm kê…</span>
            </div>
          </div>
        </main>
      }
    >
      <InventoryDiscrepancyReportWorkspace />
    </Suspense>
  );
}
