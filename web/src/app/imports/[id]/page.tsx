'use client';

import React, { use, useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconArrowLeft,
  IconCheckCircle,
  IconClock,
  IconDownload,
  IconInfo,
  IconLayers,
  IconLink,
  IconRefresh,
  IconShieldAlert,
} from '@/components/Icons';
import { useSession } from '@/context/SessionContext';
import { htmartApi } from '@/lib/api';
import { roleAtWarehouse } from '@/lib/warehouse-access';
import {
  analyzeBatchDependencies,
  expandLinesWithDependencies,
  findMissingDependencies,
  formatDateTimeVi,
  formatNumberVi,
  formatRowTypeLabel,
  formatSignedQuantity,
  generateRequestId,
  partitionBatchRows,
  type RowDependencyInfo,
} from '@/lib/dependencies';
import {
  ApiError,
  extractConflictErrors,
  formatApiError,
  formatRowError,
  isAbortError,
  isRetryableApiError,
} from '@/lib/errors';
import type {
  ApprovalConflictItem,
  ApproveCatalogImportRequest,
  CatalogImportDetail,
  CatalogImportRow,
  WarehouseStockResponse,
} from '@/lib/types';

type RowFilter = 'all' | 'errors' | 'valid' | 'approved';

function describeRowMetadata(row: CatalogImportRow): string {
  const v = row.values;
  if (!v) return '—';
  const parts = [v.name, v.unit, v.group].filter(Boolean);
  return parts.length ? parts.join(' · ') : '—';
}

function BatchDetailContent({ batchId, openStock }: { batchId: string; openStock: (href: string) => void }) {
  const { token, user, warehouses, selectWarehouse, handleUnauthorized } = useSession();

  const [batch, setBatch] = useState<CatalogImportDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ status: number; code: string; message: string } | null>(null);

  const [rowFilter, setRowFilter] = useState<RowFilter>('all');
  const [selectedLines, setSelectedLines] = useState<Set<number>>(() => new Set());
  const [confirmingApprove, setConfirmingApprove] = useState(false);

  const [approving, setApproving] = useState(false);
  const [checkingApproval, setCheckingApproval] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [approvalNotice, setApprovalNotice] = useState<string | null>(null);
  const [pendingApproval, setPendingApproval] = useState<ApproveCatalogImportRequest | null>(null);
  const [conflictErrors, setConflictErrors] = useState<Map<number, ApprovalConflictItem>>(() => new Map());

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const [stock, setStock] = useState<WarehouseStockResponse | null>(null);
  const [stockLoading, setStockLoading] = useState(false);
  const [stockError, setStockError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const loadStockReconciliation = useCallback(
    async (warehouseId: string) => {
      if (!token) return;
      setStockLoading(true);
      setStockError(null);
      try {
        const result = await htmartApi.getWarehouseStock(token, warehouseId, undefined, handleUnauthorized);
        setStock(result);
      } catch (error) {
        if (isAbortError(error)) return;
        setStock(null);
        setStockError(formatApiError(error, 'general'));
      } finally {
        setStockLoading(false);
      }
    },
    [token, handleUnauthorized],
  );

  const loadBatch = useCallback(async () => {
    if (!token) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setLoadError(null);
    setExportError(null);
    setConfirmingApprove(false);

    try {
      const detail = await htmartApi.getCatalogImport(token, batchId, controller.signal, handleUnauthorized);
      if (controller.signal.aborted) return;
      setBatch(detail);
      setSelectedLines((prev) => {
        const validSet = new Set(detail.rows.filter((r) => !r.error).map((r) => r.line));
        return new Set([...prev].filter((line) => validSet.has(line)));
      });
      if (warehouses.some((w) => w.id === detail.warehouseId)) {
        selectWarehouse(detail.warehouseId);
      }
      // A preview is the original upload snapshot, so it can't invalidate a later approval conflict.
      if (detail.status === 'approved') {
        setApprovalError(null);
        setConflictErrors(new Map());
        setPendingApproval(null);
        void loadStockReconciliation(detail.warehouseId);
      } else {
        setStock(null);
      }
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) return;
      setBatch(null);
      const status = error instanceof ApiError ? error.status : 0;
      const code = error instanceof ApiError ? error.code : 'UNKNOWN';
      setLoadError({ status, code, message: formatApiError(error, 'general') });
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [token, batchId, warehouses, selectWarehouse, handleUnauthorized, loadStockReconciliation]);

  useEffect(() => {
    setBatch(null);
    setSelectedLines(new Set());
    setConfirmingApprove(false);
    setPendingApproval(null);
    setApprovalError(null);
    setApprovalNotice(null);
    setConflictErrors(new Map());
    setRowFilter('all');
    void loadBatch();
    return () => {
      abortRef.current?.abort();
    };
  }, [batchId, loadBatch]);

  // Unified single source of truth for CSV errors + active approval conflict errors.
  const { effectiveErrorLines, errorRows, validRows, selectableLines } = useMemo(
    () => (batch ? partitionBatchRows(batch.rows, conflictErrors) : partitionBatchRows([])),
    [batch, conflictErrors],
  );

  const dependencies = useMemo<Map<number, RowDependencyInfo>>(
    () => (batch ? analyzeBatchDependencies(batch.rows, effectiveErrorLines) : new Map()),
    [batch, effectiveErrorLines],
  );

  const approvedLineSet = useMemo(
    () => new Set(batch?.approval?.lines ?? []),
    [batch],
  );

  const visibleRows = useMemo(() => {
    if (!batch) return [];
    switch (rowFilter) {
      case 'errors':
        return errorRows;
      case 'valid':
        return validRows;
      case 'approved':
        return batch.rows.filter((row) => approvedLineSet.has(row.line));
      default:
        return batch.rows;
    }
  }, [batch, rowFilter, errorRows, validRows, approvedLineSet]);

  const missingDependencies = useMemo(
    () => (batch ? findMissingDependencies(batch.rows, selectedLines, effectiveErrorLines) : []),
    [batch, selectedLines, effectiveErrorLines],
  );

  const selectedSortedLines = useMemo(
    () => [...selectedLines].filter((line) => selectableLines.has(line)).sort((a, b) => a - b),
    [selectedLines, selectableLines],
  );

  const selectedOpeningDetails = useMemo(() => {
    if (!batch) return [];
    return batch.rows
      .filter(
        (row) =>
          selectedLines.has(row.line) &&
          selectableLines.has(row.line) &&
          row.values?.type === 'opening',
      )
      .map((row) => ({
        line: row.line,
        sku: row.values!.sku,
        quantity: Number(row.values!.quantity),
        itemId: row.values!.itemId || undefined,
        deps: dependencies.get(row.line)?.dependsOn ?? [],
      }));
  }, [batch, selectedLines, selectableLines, dependencies]);

  const batchMovements = useMemo(() => {
    if (!stock || !batch) return [];
    return stock.movements.filter((m) => m.catalogImportId === batch.id);
  }, [stock, batch]);

  const balanceBySku = useMemo(() => {
    const map = new Map<string, number>();
    if (!stock) return map;
    for (const item of stock.balances) {
      map.set(item.sku, item.quantity);
    }
    return map;
  }, [stock]);

  const hasApprovePermission = Boolean(batch && batch.status === 'preview' && user && (user.warehouseRoles
    ? roleAtWarehouse(user, batch.warehouseId) === 'manager' : user.capabilities.canApproveCatalogImport));
  const isRetryLocked = pendingApproval !== null;

  function updateSelection(next: Set<number>) {
    const filtered = new Set([...next].filter((line) => selectableLines.has(line)));
    setSelectedLines(filtered);
    setConfirmingApprove(false);
    setPendingApproval(null);
  }

  function toggleLine(line: number) {
    if (isRetryLocked || approving || checkingApproval || !selectableLines.has(line)) return;
    const next = new Set(selectedLines);
    if (next.has(line)) {
      next.delete(line);
    } else {
      next.add(line);
    }
    updateSelection(next);
  }

  function selectAllValid() {
    if (isRetryLocked || approving || checkingApproval) return;
    updateSelection(new Set(validRows.map((row) => row.line)));
  }

  function clearSelection() {
    if (isRetryLocked || approving || checkingApproval) return;
    updateSelection(new Set());
  }

  function includeMissingDependencies() {
    if (!batch || isRetryLocked || approving || checkingApproval) return;
    updateSelection(expandLinesWithDependencies(batch.rows, selectedLines, effectiveErrorLines));
  }

  async function executeApproval(attempt: ApproveCatalogImportRequest) {
    if (!token || !batch) return;
    setApproving(true);
    setApprovalError(null);
    setApprovalNotice(null);

    try {
      await htmartApi.approveCatalogImport(token, batch.id, attempt, handleUnauthorized);
      const verified = await htmartApi.getCatalogImport(token, batch.id, undefined, handleUnauthorized);
      setBatch(verified);
      setPendingApproval(null);
      setConfirmingApprove(false);
      if (verified.status === 'approved') {
        setConflictErrors(new Map());
        setApprovalNotice(
          `Đã duyệt thành công ${verified.approval?.lines.length ?? attempt.lines.length} dòng (${(verified.approval?.lines ?? attempt.lines).join(', ')}) và xác nhận trạng thái từ máy chủ.`,
        );
        await loadStockReconciliation(verified.warehouseId);
      } else {
        setApprovalError('Máy chủ chưa xác nhận trạng thái đã duyệt của lô. Vui lòng kiểm tra lại.');
      }
    } catch (error) {
      if (isRetryableApiError(error)) {
        setPendingApproval(attempt);
        setApprovalError(
          `Mất kết nối hoặc chưa nhận được phản hồi duyệt. Gửi lại sẽ dùng đúng mã yêu cầu và các dòng đã chọn (${attempt.lines.join(', ')}).`,
        );
      } else if (error instanceof ApiError && error.code === 'CATALOG_IMPORT_CONFLICT') {
        const extracted = extractConflictErrors(error);
        setConflictErrors((prev) => {
          const merged = new Map(prev);
          for (const [line, item] of extracted) {
            merged.set(line, item);
          }
          return merged;
        });
        setSelectedLines((prev) => new Set([...prev].filter((line) => !extracted.has(line))));
        setPendingApproval(null);
        setConfirmingApprove(false);
        setApprovalError(formatApiError(error, 'approve'));
      } else if (error instanceof ApiError && error.code === 'CATALOG_IMPORT_ALREADY_APPROVED') {
        setPendingApproval(null);
        setConfirmingApprove(false);
        setApprovalNotice(formatApiError(error, 'approve'));
        await loadBatch();
      } else {
        setPendingApproval(null);
        setApprovalError(formatApiError(error, 'approve'));
      }
    } finally {
      setApproving(false);
    }
  }

  async function handleConfirmApprove() {
    if (pendingApproval) {
      await executeApproval(pendingApproval);
      return;
    }
    if (selectedSortedLines.length === 0) {
      setApprovalError('Vui lòng chọn ít nhất một dòng hợp lệ để duyệt.');
      return;
    }
    const attempt: ApproveCatalogImportRequest = {
      requestId: generateRequestId('DUYET'),
      lines: selectedSortedLines,
    };
    await executeApproval(attempt);
  }

  async function handleVerifyApprovalStatus() {
    if (!token || !batch) return;
    setCheckingApproval(true);
    setApprovalError(null);

    try {
      const verified = await htmartApi.getCatalogImport(token, batch.id, undefined, handleUnauthorized);
      setBatch(verified);
      if (verified.status === 'approved') {
        setConflictErrors(new Map());
        setPendingApproval(null);
        setConfirmingApprove(false);
        setApprovalNotice(
          `Đã xác nhận lô ${verified.id} được duyệt trên máy chủ (${verified.approval?.lines.join(', ') ?? ''}).`,
        );
        await loadStockReconciliation(verified.warehouseId);
      } else {
        setApprovalError(
          `Lô ${verified.id} vẫn đang ở trạng thái chờ duyệt. Bạn có thể bấm "Gửi lại duyệt" với cùng mã yêu cầu.`,
        );
      }
    } catch (error) {
      setApprovalError(formatApiError(error, 'approve'));
    } finally {
      setCheckingApproval(false);
    }
  }

  async function handleExportCsv() {
    if (!token || !batch) return;
    setExporting(true);
    setExportError(null);

    try {
      const { csv, filename } = await htmartApi.exportCatalogImportCsv(
        token,
        batch.id,
        handleUnauthorized,
      );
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
      setExportError(formatApiError(error, 'export'));
    } finally {
      setExporting(false);
    }
  }

  if (loading) {
    return (
      <div className="section-stack">
        <div>
          <Link href="/imports" className="breadcrumb">
            <IconArrowLeft size={15} />
            <span>Quay lại danh sách lô nhập CSV</span>
          </Link>
        </div>
        <div className="surface">
          <div className="loading-box" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            <span className="code-wrap">Đang tải chi tiết lô {batchId}…</span>
          </div>
        </div>
      </div>
    );
  }

  if (loadError) {
    const isForbidden = loadError.status === 403;
    return (
      <div className="section-stack">
        <div>
          <Link href="/imports" className="breadcrumb">
            <IconArrowLeft size={15} />
            <span>Quay lại danh sách lô nhập CSV</span>
          </Link>
        </div>
        <section className="surface" role="alert">
          <div className="empty-state">
            <div
              className="empty-icon"
              style={
                isForbidden
                  ? { background: 'var(--danger-bg)', color: 'var(--danger-text)' }
                  : undefined
              }
            >
              {isForbidden ? <IconShieldAlert size={22} /> : <IconAlertCircle size={22} />}
            </div>
            <h1 className="empty-title">
              {isForbidden
                ? `Không có quyền truy cập lô ${batchId}`
                : loadError.status === 404
                  ? `Không tìm thấy lô ${batchId}`
                  : `Không thể tải chi tiết lô ${batchId}`}
            </h1>
            <p className="empty-desc">
              {isForbidden
                ? `Tài khoản ${user?.id ?? ''} không được cấp quyền xem lô ${batchId} (lô thuộc kho ngoài phạm vi của bạn).`
                : loadError.message}
            </p>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '6px' }}>
              <Link href="/imports" className="btn btn-primary btn-sm">
                Quay lại danh sách lô
              </Link>
              {!isForbidden ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadBatch()}>
                  Thử tải lại
                </button>
              ) : null}
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (!batch) return null;

  const stockHref = `/stock?warehouse=${encodeURIComponent(batch.warehouseId)}&catalogImportId=${encodeURIComponent(batch.id)}`;
  function navigateToStock(event: { preventDefault: () => void }) {
    event.preventDefault();
    openStock(stockHref);
  }

  return (
    <div className="section-stack">
      <div className="page-header">
        <div className="page-title-group">
          <Link href="/imports" className="breadcrumb">
            <IconArrowLeft size={15} />
            <span>Danh sách lô nhập CSV</span>
          </Link>
          <div className="page-title-row">
            <h1 className="page-title">
              Lô <span className="code-text code-wrap">{batch.id}</span>
            </h1>
            {batch.status === 'approved' ? (
              <span className="status-pill approved">
                <IconCheckCircle size={13} />
                <span>Đã duyệt</span>
              </span>
            ) : (
              <span className="status-pill preview">
                <IconClock size={13} />
                <span>Chờ duyệt</span>
              </span>
            )}
            <span className="status-pill info">
              <span>Kho:</span>
              <span className="code-text">{batch.warehouseId}</span>
            </span>
          </div>
          <p className="page-subtitle">
            Kiểm tra các dòng có lỗi rồi chọn các dòng cần duyệt.
          </p>
        </div>

        <div className="page-actions">
          {batch.status === 'approved' ? (
            <>
              <Link
                href={stockHref}
                onNavigate={navigateToStock}
                className="btn btn-secondary"
              >
                <IconLayers size={15} />
                <span>Xem sổ kho theo lô</span>
              </Link>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleExportCsv()}
                disabled={exporting}
              >
                <IconDownload size={15} />
                <span>{exporting ? 'Đang tải CSV…' : 'Tải CSV đã duyệt'}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void loadBatch()}
              disabled={approving || checkingApproval}
            >
              <IconRefresh size={15} />
              <span>Làm mới lô</span>
            </button>
          )}
        </div>
      </div>

      {exportError ? (
        <div className="alert alert-error" role="alert">
          <IconAlertCircle size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-text">{exportError}</p>
          </div>
        </div>
      ) : null}

      {approvalNotice ? (
        <div className="alert alert-success" role="status" aria-live="polite">
          <IconCheckCircle size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-text">{approvalNotice}</p>
          </div>
        </div>
      ) : null}

      {approvalError ? (
        <div className={`alert ${isRetryLocked ? 'alert-warning' : 'alert-error'}`} role="alert">
          <IconAlertCircle size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-text">{approvalError}</p>
            {pendingApproval ? (
              <div className="alert-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void executeApproval(pendingApproval)}
                  disabled={approving || checkingApproval}
                >
                  {approving ? 'Đang gửi lại…' : 'Gửi lại duyệt (cùng mã yêu cầu)'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleVerifyApprovalStatus()}
                  disabled={approving || checkingApproval}
                >
                  {checkingApproval ? 'Đang kiểm tra…' : 'Kiểm tra trạng thái lô'}
                </button>
              </div>
            ) : conflictErrors.size > 0 ? (
              <div className="alert-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void loadBatch()}
                  disabled={approving || checkingApproval}
                >
                  <IconRefresh size={14} />
                  <span>Tải lại trạng thái lô</span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      <section className="doc-band" aria-label="Tóm tắt số dòng của lô">
        <div className="kpi-strip">
          <div className="kpi-cell">
            <span className="kpi-label">Tổng số dòng</span>
            <span className="kpi-value">{formatNumberVi(batch.rows.length)}</span>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">Dòng hợp lệ</span>
            <span className="kpi-value success">{formatNumberVi(validRows.length)}</span>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">Dòng lỗi</span>
            <span className={`kpi-value${errorRows.length > 0 ? ' danger' : ''}`}>
              {formatNumberVi(errorRows.length)}
            </span>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">
              {batch.status === 'approved'
                ? 'Đã duyệt'
                : hasApprovePermission
                  ? 'Đang chọn duyệt'
                  : 'Đã duyệt'}
            </span>
            <span
              className={`kpi-value${
                batch.status === 'approved'
                  ? ' success'
                  : hasApprovePermission && selectedSortedLines.length > 0
                    ? ' accent'
                    : ''
              }`}
            >
              {batch.status === 'approved'
                ? formatNumberVi(batch.approval?.lines.length ?? 0)
                : hasApprovePermission
                  ? formatNumberVi(selectedSortedLines.length)
                  : '0'}
            </span>
          </div>
        </div>
      </section>

      {batch.status === 'approved' && batch.approval ? (
        <section className="surface" aria-label="Thông tin duyệt lô">
          <div className="approval-meta-bar">
            <div className="meta-item">
              <span className="meta-label">Người duyệt</span>
              <span className="meta-value code-text">{batch.approval.actorId}</span>
            </div>
            <div className="meta-item">
              <span className="meta-label">Thời điểm duyệt</span>
              <span className="meta-value tabular">{formatDateTimeVi(batch.approval.at)}</span>
            </div>
            <div className="meta-item">
              <span className="meta-label">Các dòng đã duyệt</span>
              <span className="meta-value code-text">{batch.approval.lines.join(', ')}</span>
            </div>
            <div className="meta-item">
              <span className="meta-label">Mã yêu cầu duyệt</span>
              <span className="meta-value code-text code-wrap">{batch.approval.requestId}</span>
            </div>
          </div>
        </section>
      ) : null}

      {batch.status === 'approved' ? (
        <section className="surface" aria-label="Đối chiếu tồn kho theo mã lô">
          <div className="card-section-header">
            <div style={{ minWidth: 0, flex: '1 1 260px' }}>
              <h2 className="card-section-title">Đối chiếu bút toán tồn kho của lô này</h2>
              <p className="card-section-subtitle">
                Các bút toán của lô <code className="code-text code-wrap">{batch.id}</code> tại kho{' '}
                <span className="code-text">{batch.warehouseId}</span>.
              </p>
            </div>
            <div className="toolbar-group">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void loadStockReconciliation(batch.warehouseId)}
                disabled={stockLoading}
              >
                <IconRefresh size={14} />
                <span>Tải lại tồn kho</span>
              </button>
              <Link
                href={stockHref}
                onNavigate={navigateToStock}
                className="btn btn-secondary btn-sm"
              >
                Mở màn hình Tồn kho
              </Link>
            </div>
          </div>

          {stockLoading ? (
            <div className="loading-box" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Đang tải số dư và sổ kho của {batch.warehouseId}…</span>
            </div>
          ) : stockError ? (
            <div style={{ padding: '16px 18px' }}>
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={16} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-text">{stockError}</p>
                </div>
              </div>
            </div>
          ) : batchMovements.length === 0 ? (
            <div style={{ padding: '16px 18px', fontSize: '14px', color: 'var(--text-secondary)' }}>
              Không phát sinh bút toán tồn kho từ lô này (các dòng đã duyệt không chứa dòng tồn đầu kỳ).
            </div>
          ) : (
            <>
              <div className="table-scroll desktop-table">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Mã lô</th>
                      <th scope="col">Mã SKU</th>
                      <th scope="col">Mã cá thể</th>
                      <th scope="col" className="num">
                        Biến động ghi sổ
                      </th>
                      <th scope="col" className="num">
                        Số dư hiện tại tại {batch.warehouseId}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {batchMovements.map((movement, index) => (
                      <tr key={`${movement.sku}-${movement.itemId ?? index}`}>
                        <td className="batch-id-cell code-text code-wrap">{movement.catalogImportId}</td>
                        <td className="code-text">{movement.sku}</td>
                        <td className="code-text">{movement.itemId ?? '—'}</td>
                        <td className="num">
                          <span className="status-pill approved">
                            <IconCheckCircle size={13} />
                            <span>{formatSignedQuantity(movement.quantity)}</span>
                          </span>
                        </td>
                        <td className="num">{formatNumberVi(balanceBySku.get(movement.sku) ?? 0)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mobile-card-list">
                {batchMovements.map((movement, index) => (
                  <div key={`${movement.sku}-${movement.itemId ?? index}`} className="mobile-card">
                    <div className="mobile-card-top">
                      <span className="code-text" style={{ fontWeight: 600 }}>
                        SKU {movement.sku}
                      </span>
                      <span className="status-pill approved">
                        <IconCheckCircle size={13} />
                        <span>{formatSignedQuantity(movement.quantity)}</span>
                      </span>
                    </div>
                    <div className="mobile-card-grid">
                      <div className="mobile-kv mobile-kv-full">
                        <span className="mobile-kv-label">Mã lô</span>
                        <span className="mobile-kv-value code-text code-wrap">{movement.catalogImportId}</span>
                      </div>
                      <div className="mobile-kv">
                        <span className="mobile-kv-label">Tồn hiện tại ({batch.warehouseId})</span>
                        <span className="mobile-kv-value tabular">
                          {formatNumberVi(balanceBySku.get(movement.sku) ?? 0)}
                        </span>
                      </div>
                      {movement.itemId ? (
                        <div className="mobile-kv">
                          <span className="mobile-kv-label">Mã cá thể</span>
                          <span className="mobile-kv-value code-text">{movement.itemId}</span>
                        </div>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      ) : null}

      {batch.status === 'preview' && !hasApprovePermission ? (
        <div className="alert alert-info" role="status">
          <IconInfo size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-text">
              Lô đang chờ quản lý duyệt. Tài khoản <span className="code-text">{user?.id}</span> không có quyền duyệt ghi sổ, tồn kho chưa thay đổi cho tới khi lô được duyệt.
            </p>
          </div>
        </div>
      ) : null}

      {hasApprovePermission ? (
        <section className="surface approval-panel" aria-label="Khu vực chọn dòng và xác nhận duyệt">
          <div className="approval-panel-row">
            <div className="approval-summary-text">
              {validRows.length === 0 ? (
                <span>
                  Hiện không còn dòng hợp lệ nào có thể chọn duyệt. Hãy kiểm tra các dòng lỗi hoặc bấm &ldquo;Làm mới lô&rdquo; để đồng bộ lại trạng thái từ máy chủ.
                </span>
              ) : selectedSortedLines.length > 0 ? (
                <>
                  <strong style={{ fontWeight: 600 }}>
                    Đã chọn {formatNumberVi(selectedSortedLines.length)} dòng hợp lệ:
                  </strong>{' '}
                  <span className="code-text">{selectedSortedLines.join(', ')}</span>
                </>
              ) : (
                <span>
                  Chọn các dòng hợp lệ trong bảng bên dưới (kèm dòng danh mục mà dòng tồn phụ thuộc) rồi xác nhận duyệt.
                </span>
              )}
            </div>

            <div className="toolbar-group">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={selectAllValid}
                disabled={
                  isRetryLocked ||
                  approving ||
                  checkingApproval ||
                  validRows.length === 0 ||
                  selectedSortedLines.length === validRows.length
                }
              >
                Chọn tất cả dòng hợp lệ ({formatNumberVi(validRows.length)})
              </button>
              {selectedSortedLines.length > 0 ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={clearSelection}
                  disabled={isRetryLocked || approving || checkingApproval}
                >
                  Bỏ chọn
                </button>
              ) : null}
              {!confirmingApprove ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setConfirmingApprove(true)}
                  disabled={selectedSortedLines.length === 0 || approving || checkingApproval || isRetryLocked}
                >
                  <IconCheckCircle size={15} />
                  <span>
                    {selectedSortedLines.length > 0
                      ? `Duyệt ${formatNumberVi(selectedSortedLines.length)} dòng đã chọn`
                      : 'Duyệt các dòng đã chọn'}
                  </span>
                </button>
              ) : null}
            </div>
          </div>

          {selectedOpeningDetails.length > 0 ? (
            <div className="approval-deps-box">
              <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                Phụ thuộc danh mục của các dòng tồn đầu kỳ đang chọn:
              </div>
              {selectedOpeningDetails.map((item) => (
                <div
                  key={item.line}
                  style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}
                >
                  <span>
                    Dòng <strong className="code-text" style={{ fontWeight: 600 }}>{item.line}</strong> (Tồn đầu kỳ{' '}
                    <span className="code-text">{item.sku}</span>, SL{' '}
                    <strong className="tabular" style={{ fontWeight: 600 }}>{formatNumberVi(item.quantity)}</strong>
                    {item.itemId ? (
                      <>
                        , cá thể <span className="code-text">{item.itemId}</span>
                      </>
                    ) : null}
                    ):
                  </span>
                  {item.deps.length === 0 ? (
                    <span className="status-pill neutral">Dùng danh mục đã có trên hệ thống</span>
                  ) : (
                    item.deps.map((dep) => {
                      const included = selectedLines.has(dep.line);
                      return (
                        <span
                          key={`${item.line}-${dep.line}`}
                          className={`row-reason-dep${included ? '' : ' missing'}`}
                        >
                          {included ? <IconCheckCircle size={13} /> : <IconAlertCircle size={13} />}
                          <span>
                            Dòng {dep.line} ({dep.kind === 'sku' ? 'SKU' : 'Cá thể'}{' '}
                            <span className="code-text">{dep.code}</span>) —{' '}
                            {included ? 'đã chọn kèm' : 'chưa chọn'}
                          </span>
                        </span>
                      );
                    })
                  )}
                </div>
              ))}
            </div>
          ) : null}

          {missingDependencies.length > 0 ? (
            <div className="alert alert-warning" role="alert">
              <IconAlertCircle size={17} className="alert-icon" />
              <div className="alert-body">
                <p className="alert-title">Thiếu dòng danh mục phụ thuộc trong lựa chọn hiện tại</p>
                <p className="alert-text">
                  {missingDependencies
                    .map(
                      (issue) =>
                        `Dòng ${issue.line} (${formatRowTypeLabel(issue.rowType)} ${issue.sku}) phụ thuộc vào ${issue.missing
                          .map((d) => `dòng ${d.line} (${d.kind === 'sku' ? 'SKU' : 'Cá thể'} ${d.code})`)
                          .join(', ')}`,
                    )
                    .join('; ')}
                  . Nếu duyệt thiếu dòng phụ thuộc, máy chủ sẽ từ chối và báo xung đột.
                </p>
                <div className="alert-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={includeMissingDependencies}
                    disabled={isRetryLocked || approving || checkingApproval}
                  >
                    <IconLink size={14} />
                    <span>Chọn kèm các dòng danh mục phụ thuộc</span>
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {confirmingApprove ? (
            <div className="alert alert-info" role="region" aria-label="Xác nhận duyệt lô">
              <IconInfo size={17} className="alert-icon" />
              <div className="alert-body">
                <p className="alert-title">
                  Xác nhận duyệt {formatNumberVi(selectedSortedLines.length)} dòng vào kho {batch.warehouseId}
                </p>
                <p className="alert-text">
                  Các dòng sẽ ghi sổ:{' '}
                  <strong className="code-text" style={{ fontWeight: 600 }}>
                    {selectedSortedLines.join(', ')}
                  </strong>
                  . Sau khi duyệt, trạng thái lô sẽ chuyển sang{' '}
                  <strong style={{ fontWeight: 600 }}>Đã duyệt</strong> và hệ thống tự tải lại tồn kho để đối chiếu.
                </p>
                <div className="alert-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleConfirmApprove()}
                    disabled={approving || checkingApproval}
                  >
                    {approving ? (
                      <>
                        <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                        Đang duyệt &amp; xác nhận…
                      </>
                    ) : (
                      'Xác nhận duyệt'
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setConfirmingApprove(false)}
                    disabled={approving || checkingApproval}
                  >
                    Quay lại chỉnh chọn
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="surface" aria-label="Chi tiết từng dòng CSV trong lô">
        <div className="toolbar">
          <div className="segmented" role="group" aria-label="Lọc các dòng trong lô">
            <button
              type="button"
              className="segmented-btn"
              aria-pressed={rowFilter === 'all'}
              onClick={() => setRowFilter('all')}
            >
              <span>Tất cả</span>
              <span className="segmented-count">{formatNumberVi(batch.rows.length)}</span>
            </button>
            <button
              type="button"
              className="segmented-btn"
              aria-pressed={rowFilter === 'errors'}
              onClick={() => setRowFilter('errors')}
            >
              <IconAlertCircle size={13} />
              <span>Dòng lỗi</span>
              <span className="segmented-count">{formatNumberVi(errorRows.length)}</span>
            </button>
            <button
              type="button"
              className="segmented-btn"
              aria-pressed={rowFilter === 'valid'}
              onClick={() => setRowFilter('valid')}
            >
              <span>Hợp lệ</span>
              <span className="segmented-count">{formatNumberVi(validRows.length)}</span>
            </button>
            {batch.status === 'approved' ? (
              <button
                type="button"
                className="segmented-btn"
                aria-pressed={rowFilter === 'approved'}
                onClick={() => setRowFilter('approved')}
              >
                <span>Đã duyệt</span>
                <span className="segmented-count">{formatNumberVi(approvedLineSet.size)}</span>
              </button>
            ) : null}
          </div>

          <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }} className="tabular">
            Hiển thị {formatNumberVi(visibleRows.length)} / {formatNumberVi(batch.rows.length)} dòng gốc
          </div>
        </div>

        {visibleRows.length === 0 ? (
          <div className="empty-state">
            <h2 className="empty-title">Không có dòng nào phù hợp bộ lọc</h2>
            <p className="empty-desc">Hãy chuyển bộ lọc về &ldquo;Tất cả&rdquo; để xem toàn bộ nội dung lô.</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRowFilter('all')}>
              Xem tất cả dòng
            </button>
          </div>
        ) : (
          <>
            <div className="table-scroll desktop-table">
              <table className="data-table">
                <thead>
                  <tr>
                    {hasApprovePermission ? (
                      <th scope="col" style={{ width: '44px' }}>
                        <input
                          type="checkbox"
                          className="row-checkbox"
                          aria-label="Chọn hoặc bỏ chọn tất cả dòng hợp lệ"
                          checked={validRows.length > 0 && selectedSortedLines.length === validRows.length}
                          onChange={(event) => {
                            if (event.target.checked) selectAllValid();
                            else clearSelection();
                          }}
                          disabled={validRows.length === 0 || isRetryLocked || approving || checkingApproval}
                        />
                      </th>
                    ) : null}
                    <th scope="col" className="num">
                      Dòng
                    </th>
                    <th scope="col">Trạng thái</th>
                    <th scope="col">Loại</th>
                    <th scope="col">Mã dữ liệu</th>
                    <th scope="col" className="num">
                      Số lượng
                    </th>
                    <th scope="col">Mô tả</th>
                    <th scope="col">Phụ thuộc / Lý do lỗi</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row) => {
                    const rowConflict = conflictErrors.get(row.line);
                    const hasError = effectiveErrorLines.has(row.line);
                    const isSelected = selectedLines.has(row.line) && selectableLines.has(row.line);
                    const isApprovedRow = approvedLineSet.has(row.line);
                    const depInfo = dependencies.get(row.line);
                    const v = row.values;

                    return (
                      <tr
                        key={row.line}
                        className={hasError ? 'row-error' : isSelected ? 'row-selected' : undefined}
                      >
                        {hasApprovePermission ? (
                          <td>
                            <input
                              type="checkbox"
                              className="row-checkbox"
                              checked={isSelected}
                              onChange={() => toggleLine(row.line)}
                              disabled={hasError || isRetryLocked || approving || checkingApproval}
                              aria-label={
                                hasError
                                  ? `Dòng ${row.line} có lỗi, không thể chọn duyệt`
                                  : `Chọn duyệt dòng ${row.line}`
                              }
                            />
                          </td>
                        ) : null}

                        <td className="num">{row.line}</td>

                        <td>
                          {hasError ? (
                            <span className="status-pill error">
                              <IconAlertCircle size={13} />
                              <span>{rowConflict && !row.error ? 'Xung đột' : 'Lỗi'}</span>
                            </span>
                          ) : batch.status === 'approved' ? (
                            isApprovedRow ? (
                              <span className="status-pill approved">
                                <IconCheckCircle size={13} />
                                <span>Đã duyệt</span>
                              </span>
                            ) : (
                              <span className="status-pill neutral">
                                <span>Không duyệt</span>
                              </span>
                            )
                          ) : (
                            <span className="status-pill valid">
                              <IconCheckCircle size={13} />
                              <span>Hợp lệ</span>
                            </span>
                          )}
                        </td>

                        <td style={{ whiteSpace: 'nowrap' }}>
                          <div style={{ fontWeight: 500 }}>{formatRowTypeLabel(v?.type)}</div>
                          {v?.type ? (
                            <div className="code-text" style={{ color: 'var(--text-secondary)', fontSize: '12px' }}>
                              {v.type}
                            </div>
                          ) : null}
                        </td>

                        <td>
                          {v ? (
                            <div className="code-pair-list">
                              {v.sku ? (
                                <div className="code-pair">
                                  <span className="code-key">SKU</span>
                                  <span className="code-text">{v.sku}</span>
                                </div>
                              ) : null}
                              {v.barcode ? (
                                <div className="code-pair">
                                  <span className="code-key">Barcode</span>
                                  <span className="code-text">{v.barcode}</span>
                                </div>
                              ) : null}
                              {v.itemId ? (
                                <div className="code-pair">
                                  <span className="code-key">Cá thể</span>
                                  <span className="code-text">{v.itemId}</span>
                                </div>
                              ) : null}
                              {v.epc ? (
                                <div className="code-pair">
                                  <span className="code-key">EPC</span>
                                  <span className="code-text code-wrap">{v.epc}</span>
                                </div>
                              ) : null}
                            </div>
                          ) : (
                            <span style={{ color: 'var(--text-secondary)' }}>Không tách được cột</span>
                          )}
                        </td>

                        <td className="num">{v?.quantity ? v.quantity : '—'}</td>

                        <td>{describeRowMetadata(row)}</td>

                        <td style={{ minWidth: '240px' }}>
                          {row.error ? (
                            <div className="row-reason-error">
                              <IconAlertCircle size={15} style={{ flexShrink: 0, marginTop: '3px' }} />
                              <div>
                                <div>{formatRowError(row.error.code, row.error.details)}</div>

                              </div>
                            </div>
                          ) : rowConflict ? (
                            <div className="row-reason-error">
                              <IconAlertCircle size={15} style={{ flexShrink: 0, marginTop: '3px' }} />
                              <div>
                                <div>
                                  <strong style={{ fontWeight: 600 }}>Xung đột khi duyệt:</strong>{' '}
                                  {formatRowError(rowConflict.code, rowConflict.details)}
                                </div>

                              </div>
                            </div>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
                              {depInfo && depInfo.dependsOn.length > 0 ? (
                                depInfo.dependsOn.map((dep) => {
                                  const missingNow =
                                    hasApprovePermission && isSelected && !selectedLines.has(dep.line);
                                  return (
                                    <span
                                      key={dep.line}
                                      className={`row-reason-dep${missingNow ? ' missing' : ''}`}
                                    >
                                      {missingNow ? <IconAlertCircle size={13} /> : <IconLink size={13} />}
                                      <span>
                                        Phụ thuộc dòng {dep.line} (
                                        {dep.kind === 'sku' ? 'SKU' : 'Cá thể'}{' '}
                                        <span className="code-text">{dep.code}</span>)
                                      </span>
                                    </span>
                                  );
                                })
                              ) : null}
                              {depInfo && depInfo.dependedBy.length > 0 ? (
                                <span style={{ fontSize: '12.5px', color: 'var(--text-secondary)' }}>
                                  Danh mục nền cho dòng{' '}
                                  <span className="code-text">{depInfo.dependedBy.join(', ')}</span>
                                </span>
                              ) : null}
                              {(!depInfo ||
                                (depInfo.dependsOn.length === 0 && depInfo.dependedBy.length === 0)) ? (
                                <span style={{ color: 'var(--text-secondary)', fontSize: '13px' }}>—</span>
                              ) : null}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="mobile-card-list" role="list" aria-label="Danh sách dòng CSV">
              {visibleRows.map((row) => {
                const rowConflict = conflictErrors.get(row.line);
                const hasError = effectiveErrorLines.has(row.line);
                const isSelected = selectedLines.has(row.line) && selectableLines.has(row.line);
                const isApprovedRow = approvedLineSet.has(row.line);
                const depInfo = dependencies.get(row.line);
                const v = row.values;

                return (
                  <article
                    key={row.line}
                    role="listitem"
                    className={`mobile-card${hasError ? ' row-error' : isSelected ? ' row-selected' : ''}`}
                  >
                    <div className="mobile-card-top">
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                        {hasApprovePermission ? (
                          <input
                            type="checkbox"
                            className="row-checkbox"
                            checked={isSelected}
                            onChange={() => toggleLine(row.line)}
                            disabled={hasError || isRetryLocked || approving || checkingApproval}
                            aria-label={
                              hasError
                                ? `Dòng ${row.line} có lỗi, không thể chọn duyệt`
                                : `Chọn duyệt dòng ${row.line}`
                            }
                          />
                        ) : null}
                        <span style={{ fontWeight: 600 }} className="tabular">
                          Dòng {row.line} · {formatRowTypeLabel(v?.type)}
                        </span>
                      </div>

                      {hasError ? (
                        <span className="status-pill error">
                          <IconAlertCircle size={13} />
                          <span>{rowConflict && !row.error ? 'Xung đột' : 'Lỗi'}</span>
                        </span>
                      ) : batch.status === 'approved' ? (
                        isApprovedRow ? (
                          <span className="status-pill approved">
                            <IconCheckCircle size={13} />
                            <span>Đã duyệt</span>
                          </span>
                        ) : (
                          <span className="status-pill neutral">
                            <span>Không duyệt</span>
                          </span>
                        )
                      ) : (
                        <span className="status-pill valid">
                          <IconCheckCircle size={13} />
                          <span>Hợp lệ</span>
                        </span>
                      )}
                    </div>

                    {v ? (
                      <div className="mobile-card-grid">
                        {v.sku ? (
                          <div className="mobile-kv">
                            <span className="mobile-kv-label">SKU</span>
                            <span className="mobile-kv-value code-text">{v.sku}</span>
                          </div>
                        ) : null}
                        {v.barcode ? (
                          <div className="mobile-kv">
                            <span className="mobile-kv-label">Barcode</span>
                            <span className="mobile-kv-value code-text">{v.barcode}</span>
                          </div>
                        ) : null}
                        {v.itemId ? (
                          <div className="mobile-kv">
                            <span className="mobile-kv-label">Mã cá thể</span>
                            <span className="mobile-kv-value code-text">{v.itemId}</span>
                          </div>
                        ) : null}
                        {v.quantity ? (
                          <div className="mobile-kv">
                            <span className="mobile-kv-label">Số lượng</span>
                            <span className="mobile-kv-value tabular">{v.quantity}</span>
                          </div>
                        ) : null}
                        {v.epc ? (
                          <div className="mobile-kv mobile-kv-full">
                            <span className="mobile-kv-label">EPC</span>
                            <span className="mobile-kv-value code-text code-wrap">{v.epc}</span>
                          </div>
                        ) : null}
                        {describeRowMetadata(row) !== '—' ? (
                          <div className="mobile-kv mobile-kv-full">
                            <span className="mobile-kv-label">Mô tả</span>
                            <span className="mobile-kv-value">{describeRowMetadata(row)}</span>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {row.error ? (
                      <div className="row-reason-error">
                        <IconAlertCircle size={15} style={{ flexShrink: 0, marginTop: '3px' }} />
                        <div>
                          <div>{formatRowError(row.error.code, row.error.details)}</div>

                        </div>
                      </div>
                    ) : rowConflict ? (
                      <div className="row-reason-error">
                        <IconAlertCircle size={15} style={{ flexShrink: 0, marginTop: '3px' }} />
                        <div>
                          <div>
                            <strong style={{ fontWeight: 600 }}>Xung đột khi duyệt:</strong>{' '}
                            {formatRowError(rowConflict.code, rowConflict.details)}
                          </div>

                        </div>
                      </div>
                    ) : depInfo && depInfo.dependsOn.length > 0 ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                        {depInfo.dependsOn.map((dep) => {
                          const missingNow =
                            hasApprovePermission && isSelected && !selectedLines.has(dep.line);
                          return (
                            <span
                              key={dep.line}
                              className={`row-reason-dep${missingNow ? ' missing' : ''}`}
                            >
                              {missingNow ? <IconAlertCircle size={13} /> : <IconLink size={13} />}
                              <span>
                                Phụ thuộc dòng {dep.line} ({dep.kind === 'sku' ? 'SKU' : 'Cá thể'}{' '}
                                <span className="code-text">{dep.code}</span>)
                              </span>
                            </span>
                          );
                        })}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

export default function BatchDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const decodedId = decodeURIComponent(id);
  const router = useRouter();
  const [openingStock, startStockNavigation] = useTransition();

  return (
    <AppShell
      loginTargetHint={`Đăng nhập để xem chi tiết lô ${decodedId}.`}
      warehousePickerDisabled={openingStock}
    >
      <BatchDetailContent
        batchId={decodedId}
        openStock={(href) => startStockNavigation(() => router.push(href))}
      />
    </AppShell>
  );
}
