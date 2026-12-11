'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconCheckCircle,
  IconCopy,
  IconDownload,
  IconFileSpreadsheet,
  IconInfo,
  IconRefresh,
  IconShieldAlert,
  IconTag,
  IconWarningTriangle,
} from '@/components/Icons';
import { useSession } from '@/context/SessionContext';
import { formatNumberVi } from '@/lib/dependencies';
import { ApiError, formatApiError } from '@/lib/errors';
import { useScanHistory } from '@/lib/use-scan-history';
import type { ScanHistoryRow } from '@/lib/types';

function isForbiddenError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

function hasMissingProductInfo(row: ScanHistoryRow): boolean {
  return row.itemId === null && row.sku === null && row.productName === null;
}

function renderMatchStatusPill(status: ScanHistoryRow['status']) {
  if (status === 'matched') {
    return (
      <span className="status-pill approved">
        <IconCheckCircle size={12} />
        <span>Khớp dự kiến</span>
      </span>
    );
  }
  return (
    <span className="status-pill preview">
      <IconWarningTriangle size={12} />
      <span>Ngoài dự kiến</span>
    </span>
  );
}

function replaceScanHistoryUrl(warehouseId: string) {
  const url = warehouseId
    ? `/reports/scan-history?warehouse=${encodeURIComponent(warehouseId)}`
    : '/reports/scan-history';
  window.history.replaceState(null, '', url);
}

function ScanHistoryContent({
  queryWarehouse,
  onSelectPermittedWarehouse,
}: {
  queryWarehouse: string;
  onSelectPermittedWarehouse: (nextWarehouseId: string) => void;
}) {
  const { selectedWarehouseId, user, warehouses } = useSession();
  const warehouseId = queryWarehouse || selectedWarehouseId;
  const fallbackWarehouseId = selectedWarehouseId || warehouses[0]?.id || '';

  const {
    sessions,
    sessionId,
    report,
    download,
    canDownload,
    selectSession,
    reloadSessions,
    refreshReport,
    downloadExcel,
  } = useScanHistory(warehouseId);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyFailedKey, setCopyFailedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const copyValue = useCallback(async (key: string, value: string) => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(value);
      setCopyFailedKey(null);
      setCopiedKey(key);
    } catch {
      setCopiedKey(null);
      setCopyFailedKey(key);
    } finally {
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
        setCopyFailedKey((current) => (current === key ? null : current));
      }, 1800);
    }
  }, []);

  const sessionList = sessions.status === 'success' ? sessions.data.sessions : [];
  const reportData = report.status === 'success' ? report.data : null;

  const detailStats = useMemo(() => {
    if (!reportData) {
      return { matched: 0, unexpected: 0, missingProduct: 0 };
    }
    let matched = 0;
    let unexpected = 0;
    let missingProduct = 0;
    for (const row of reportData.rows) {
      if (row.status === 'matched') matched += 1;
      else unexpected += 1;
      if (hasMissingProductInfo(row) || row.productName === null) {
        missingProduct += 1;
      }
    }
    return { matched, unexpected, missingProduct };
  }, [reportData]);

  const listForbidden = sessions.status === 'error' && isForbiddenError(sessions.error);
  const detailForbidden = report.status === 'error' && isForbiddenError(report.error);
  const refreshUnavailable = report.status === 'loading' || detailForbidden;
  const sessionCopyKey = `s-${sessionId}`;
  const expectedFilename = reportData
    ? `scan-history-${reportData.warehouseId}-${reportData.sessionId}.xlsx`
    : '';

  return (
    <div className="section-stack">
      <span className="sr-only" role="status">
        {reportData && (copyFailedKey ? 'Không chép được mã.' : copiedKey ? 'Đã chép mã.' : '')}
      </span>
      <div className="page-header">
        <div className="page-title-group">
          <div className="page-title-row">
            <h1 className="page-title">Lịch sử quét RFID</h1>
            {warehouseId ? (
              <span className="status-pill info">
                <span className="code-text">{warehouseId}</span>
              </span>
            ) : null}
          </div>
          <p className="page-subtitle">Mở một phiên quét để xem tem đã đọc, tem còn thiếu và tải kết quả Excel.</p>
        </div>

        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={reloadSessions}
            disabled={sessions.status === 'loading' || !warehouseId}
          >
            <IconRefresh size={15} />
            <span>Làm mới danh sách</span>
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void downloadExcel()}
            disabled={!canDownload}
          >
            {download.status === 'downloading' ? (
              <>
                <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                <span>Đang tải Excel…</span>
              </>
            ) : (
              <>
                <IconDownload size={15} />
                <span>Tải Excel</span>
              </>
            )}
          </button>
        </div>
      </div>

      {download.status === 'error' ? (
        <div className="alert alert-error" role="alert">
          <IconAlertCircle size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-title">Không thể tải tệp Excel lịch sử quét</p>
            <p className="alert-text">{formatApiError(download.error, 'export')}</p>
            {canDownload ? (
              <div className="alert-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void downloadExcel()}
                >
                  Thử tải lại Excel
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
              <IconTag size={20} />
            </div>
            <h2 className="empty-title">Chưa có kho được cấp quyền</h2>
            <p className="empty-desc">
              Danh sách kho từ máy chủ đang trống nên chưa có lịch sử quét RFID để hiển thị.
            </p>
          </div>
        </div>
      ) : listForbidden ? (
        <section className="surface" role="alert">
          <div className="empty-state">
            <div
              className="empty-icon"
              style={{ background: 'var(--danger-bg)', color: 'var(--danger-text)' }}
            >
              <IconShieldAlert size={22} />
            </div>
            <h2 className="empty-title">Không có quyền xem lịch sử quét kho {warehouseId}</h2>
            <p className="empty-desc">
              Tài khoản <span className="code-text">{user?.id ?? ''}</span> không được cấp quyền đọc lịch
              sử quét RFID tại kho <span className="code-text">{warehouseId}</span>.
            </p>
            {fallbackWarehouseId && fallbackWarehouseId !== warehouseId ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onSelectPermittedWarehouse(fallbackWarehouseId)}
              >
                Xem lịch sử quét kho {fallbackWarehouseId}
              </button>
            ) : null}
          </div>
        </section>
      ) : (
        <div className="scan-history-layout">
          {/* Left Panel: Session List for Active Warehouse */}
          <section
            className="surface scan-history-panel"
            aria-label={`Danh sách phiên quét RFID kho ${warehouseId}`}
          >
            <div className="card-section-header">
              <div>
                <h2 className="card-section-title">
                  Phiên quét{' '}
                  {sessions.status === 'success' ? (
                    <span className="tabular" style={{ fontWeight: 500, color: 'var(--text-secondary)' }}>
                      ({formatNumberVi(sessionList.length)})
                    </span>
                  ) : null}
                </h2>
                <p className="card-section-subtitle">Kho {warehouseId}</p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={reloadSessions}
                disabled={sessions.status === 'loading'}
                aria-label="Tải lại danh sách phiên quét"
              >
                <IconRefresh size={14} />
                <span>Tải lại</span>
              </button>
            </div>

            {sessions.status === 'loading' || sessions.status === 'idle' ? (
              <div className="loading-box" role="status" aria-live="polite">
                <span className="spinner" aria-hidden="true" />
                <span>Đang tải danh sách phiên quét của {warehouseId}…</span>
              </div>
            ) : sessions.status === 'error' ? (
              <div className="surface-padded">
                <div className="alert alert-error" role="alert">
                  <IconAlertCircle size={17} className="alert-icon" />
                  <div className="alert-body">
                    <p className="alert-title">Không thể tải danh sách phiên quét</p>
                    <p className="alert-text">{formatApiError(sessions.error, 'general')}</p>
                    <div className="alert-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={reloadSessions}
                      >
                        Thử tải lại
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : sessionList.length === 0 ? (
              <div className="empty-state" style={{ padding: '28px 16px' }}>
                <div className="empty-icon">
                  <IconTag size={19} />
                </div>
                <h3 className="empty-title">Kho chưa có phiên quét RFID</h3>
                <p className="empty-desc">
                  Kho <strong className="code-text">{warehouseId}</strong> hiện chưa ghi nhận phiên đọc
                  thẻ RFID nào.
                </p>
              </div>
            ) : (
              <ul className="scan-history-list" aria-label={`Các phiên quét tại ${warehouseId}`}>
                {sessionList.map((item) => {
                  const selected = item.sessionId === sessionId;
                  return (
                    <li key={item.sessionId} className="scan-history-list-item">
                      <button
                        type="button"
                        className={`scan-session-btn${selected ? ' active' : ''}`}
                        aria-pressed={selected}
                        onClick={() => selectSession(item.sessionId)}
                      >
                        <div className="scan-session-btn-top">
                          <span className="scan-session-id code-text">{item.sessionId}</span>
                          {selected ? (
                            <span className="status-pill info" style={{ padding: '2px 7px', fontSize: '11px' }}>
                              Đang xem
                            </span>
                          ) : null}
                        </div>
                        <span className="scan-session-device">
                          Thiết bị: <span className="code-text">{item.deviceId}</span>
                        </span>
                        <div className="scan-session-metrics">
                          <span className="scan-session-metric-pill">
                            <strong>{formatNumberVi(item.epcCount)}</strong> EPC phân biệt
                          </span>
                          <span className="scan-session-metric-pill">
                            <strong>{formatNumberVi(item.totalReads)}</strong> lượt đọc
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Right Panel: Selected Session Report Detail */}
          <section
            className="surface scan-history-panel"
            aria-label={
              sessionId
                ? `Chi tiết phiên quét ${sessionId} tại kho ${warehouseId}`
                : `Chi tiết phiên quét kho ${warehouseId}`
            }
          >
            {sessionId ? (
              <div className="discrepancy-session-head">
                <div className="discrepancy-session-head-main">
                  <div className="discrepancy-session-title-row">
                    <h2 className="discrepancy-session-title">
                      Phiên <span className="code-text">{sessionId}</span>
                    </h2>
                    <span className="status-pill info">
                      <span className="code-text">{warehouseId}</span>
                    </span>
                  </div>

                  {reportData ? (
                    <div className="discrepancy-session-meta">
                      <span>
                        Thiết bị:{' '}
                        <strong className="code-text" style={{ color: 'var(--text-primary)' }}>
                          {reportData.deviceId}
                        </strong>
                      </span>
                      <span>
                        Tệp Excel:{' '}
                        <span className="code-text code-wrap" style={{ color: 'var(--text-primary)' }}>
                          {expectedFilename}
                        </span>
                      </span>
                    </div>
                  ) : null}
                </div>

                <div className="discrepancy-session-actions">
                  {reportData ? (
                    <button
                      type="button"
                      className={`copy-inline-btn${copiedKey === sessionCopyKey ? ' copied' : ''}`}
                      onClick={() => void copyValue(sessionCopyKey, sessionId)}
                    >
                      {copiedKey === sessionCopyKey ? (
                        <IconCheckCircle size={13} />
                      ) : (
                        <IconCopy size={13} />
                      )}
                      <span>
                        {copiedKey === sessionCopyKey
                          ? 'Đã chép mã'
                          : copyFailedKey === sessionCopyKey
                            ? 'Không chép được'
                            : 'Sao chép mã'}
                      </span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm scan-history-refresh"
                    aria-disabled={refreshUnavailable || undefined}
                    onClick={() => {
                      if (!refreshUnavailable) refreshReport();
                    }}
                  >
                    <IconRefresh size={14} />
                    <span>
                      {report.status === 'error' && !detailForbidden ? 'Thử tải lại chi tiết' : 'Tải lại chi tiết'}
                    </span>
                  </button>
                </div>
              </div>
            ) : null}

            {!sessionId || report.status === 'idle' ? (
              <div className="empty-state" style={{ padding: '44px 20px' }}>
                <div className="empty-icon">
                  <IconFileSpreadsheet size={20} />
                </div>
                <h2 className="empty-title">Chưa chọn phiên quét</h2>
                <p className="empty-desc">
                  Chọn một phiên ở danh sách bên trái để xem số EPC phân biệt, tổng lượt đọc, bảng đối
                  chiếu sản phẩm và tải tệp Excel (.xlsx).
                </p>
              </div>
            ) : report.status === 'loading' ? (
              <div className="loading-box" role="status" aria-live="polite">
                <span className="spinner" aria-hidden="true" />
                <span>
                  Đang tải chi tiết phiên <strong className="code-text">{sessionId}</strong> tại{' '}
                  {warehouseId}…
                </span>
              </div>
            ) : detailForbidden ? (
              <div className="empty-state" role="alert">
                <div
                  className="empty-icon"
                  style={{ background: 'var(--danger-bg)', color: 'var(--danger-text)' }}
                >
                  <IconShieldAlert size={22} />
                </div>
                <h2 className="empty-title">Không có quyền xem chi tiết phiên {sessionId}</h2>
                <p className="empty-desc">
                  Tài khoản <span className="code-text">{user?.id ?? ''}</span> không đủ quyền kho cho
                  phiên quét <span className="code-text">{sessionId}</span>.
                </p>
                <button type="button" className="btn btn-secondary btn-sm" onClick={reloadSessions}>
                  Tải lại danh sách phiên
                </button>
              </div>
            ) : report.status === 'error' ? (
              <div className="surface-padded">
                <div className="alert alert-error" role="alert">
                  <IconAlertCircle size={17} className="alert-icon" />
                  <div className="alert-body">
                    <p className="alert-title">
                      Không thể tải chi tiết phiên <span className="code-text">{sessionId}</span>
                    </p>
                    <p className="alert-text">{formatApiError(report.error, 'general')}</p>
                    {isNotFoundError(report.error) ? (
                      <div className="alert-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={reloadSessions}
                        >
                          Tải lại danh sách
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : reportData ? (
              <>
                <div
                  className="kpi-strip cols-4"
                  style={{ borderBottom: '1px solid var(--border-hairline)' }}
                  aria-label={`Số liệu phiên quét ${reportData.sessionId}`}
                >
                  <div className="kpi-cell">
                    <span className="kpi-label">EPC phân biệt</span>
                    <span className="kpi-value accent">{formatNumberVi(reportData.epcCount)}</span>
                  </div>
                  <div className="kpi-cell">
                    <span className="kpi-label">Lượt đọc</span>
                    <span className="kpi-value">{formatNumberVi(reportData.totalReads)}</span>
                  </div>
                  <div className="kpi-cell">
                    <span className="kpi-label">Khớp dự kiến</span>
                    <span className="kpi-value success">{formatNumberVi(detailStats.matched)}</span>
                  </div>
                  <div className="kpi-cell">
                    <span className="kpi-label">Ngoài dự kiến</span>
                    <span className={`kpi-value${detailStats.unexpected > 0 ? ' danger' : ''}`}>
                      {formatNumberVi(detailStats.unexpected)}
                    </span>
                  </div>
                </div>

                {detailStats.missingProduct > 0 ? (
                  <div className="scan-missing-banner" role="status">
                    <IconInfo size={14} />
                    <span>
                      Chưa có thông tin sản phẩm:{' '}
                      <strong className="tabular" style={{ color: 'var(--text-primary)' }}>
                        {formatNumberVi(detailStats.missingProduct)}
                      </strong>{' '}
                      dòng (thiếu ánh xạ đã xác minh hoặc ngoài phạm vi quyền kho của cá thể).
                    </span>
                  </div>
                ) : null}

                {reportData.rows.length === 0 ? (
                  <div className="empty-state" style={{ padding: '32px 18px' }} role="status">
                    <div className="empty-icon">
                      <IconTag size={20} />
                    </div>
                    <h3 className="empty-title">Phiên này có 0 EPC đã đọc</h3>
                    <p className="empty-desc">
                      Phiên <strong className="code-text">{reportData.sessionId}</strong> chưa có lượt đọc
                      RFID hợp lệ nào. Bạn vẫn có thể bấm <strong>Tải Excel</strong> để xuất tệp gồm hàng
                      tiêu đề.
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="table-scroll desktop-table">
                      <table className="data-table scan-history-table">
                        <thead>
                          <tr>
                            <th scope="col">EPC</th>
                            <th scope="col">Mã cá thể</th>
                            <th scope="col">SKU</th>
                            <th scope="col">Tên sản phẩm</th>
                            <th scope="col">Đối chiếu</th>
                            <th scope="col" className="num">
                              Số lượt đọc
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {reportData.rows.map((row) => {
                            const rowCopyKey = `epc-${reportData.sessionId}-${row.epc}`;
                            const missingInfo = hasMissingProductInfo(row) || row.productName === null;
                            return (
                              <tr key={row.epc}>
                                <td style={{ minWidth: '236px' }}>
                                  <div className="scan-epc-cell">
                                    <span className="code-text code-wrap" style={{ fontWeight: 600 }}>
                                      {row.epc}
                                    </span>
                                    <button
                                      type="button"
                                      className={`copy-inline-btn scan-copy-icon-btn${copiedKey === rowCopyKey ? ' copied' : ''}`}
                                      onClick={() => void copyValue(rowCopyKey, row.epc)}
                                      aria-label={`Sao chép EPC ${row.epc}`}
                                      title={
                                        copiedKey === rowCopyKey
                                          ? 'Đã chép EPC'
                                          : copyFailedKey === rowCopyKey
                                            ? 'Không chép được'
                                            : 'Sao chép EPC'
                                      }
                                    >
                                      {copiedKey === rowCopyKey ? (
                                        <IconCheckCircle size={13} />
                                      ) : (
                                        <IconCopy size={13} />
                                      )}
                                    </button>
                                  </div>
                                </td>
                                <td className="code-text code-wrap" style={{ minWidth: '84px' }}>
                                  {row.itemId ?? <span style={{ color: 'var(--text-muted)' }}>—</span>}
                                </td>
                                <td className="code-text code-wrap" style={{ minWidth: '72px' }}>
                                  {row.sku ?? <span style={{ color: 'var(--text-muted)' }}>—</span>}
                                </td>
                                <td>
                                  {missingInfo ? (
                                    <span className="scan-missing-product">
                                      Chưa có thông tin sản phẩm
                                    </span>
                                  ) : (
                                    <span>{row.productName}</span>
                                  )}
                                </td>
                                <td>{renderMatchStatusPill(row.status)}</td>
                                <td className="num" style={{ fontWeight: 600 }}>
                                  {formatNumberVi(row.readCount)}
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
                      aria-label={`Danh sách EPC phiên ${reportData.sessionId}`}
                    >
                      {reportData.rows.map((row) => {
                        const rowCopyKey = `m-epc-${reportData.sessionId}-${row.epc}`;
                        const missingInfo = hasMissingProductInfo(row) || row.productName === null;
                        return (
                          <article key={row.epc} className="mobile-card" role="listitem">
                            <div className="mobile-card-top">
                              {renderMatchStatusPill(row.status)}
                              <span className="status-pill info">
                                <span>Lượt đọc:</span>
                                <strong className="tabular">{formatNumberVi(row.readCount)}</strong>
                              </span>
                            </div>

                            <div className="scan-epc-cell">
                              <span
                                className="code-text code-wrap"
                                style={{ fontWeight: 600, fontSize: '13.5px' }}
                              >
                                {row.epc}
                              </span>
                              <button
                                type="button"
                                className={`copy-inline-btn${copiedKey === rowCopyKey ? ' copied' : ''}`}
                                onClick={() => void copyValue(rowCopyKey, row.epc)}
                                aria-label={`Sao chép EPC ${row.epc}`}
                              >
                                {copiedKey === rowCopyKey ? (
                                  <IconCheckCircle size={12} />
                                ) : (
                                  <IconCopy size={12} />
                                )}
                                <span>
                                  {copiedKey === rowCopyKey
                                    ? 'Đã chép'
                                    : copyFailedKey === rowCopyKey
                                      ? 'Không chép được'
                                      : 'Chép'}
                                </span>
                              </button>
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                              <div className="mobile-kv">
                                <span className="mobile-kv-label">Mã cá thể</span>
                                <span className="code-text code-wrap">
                                  {row.itemId ?? '—'}
                                </span>
                              </div>
                              <div className="mobile-kv">
                                <span className="mobile-kv-label">SKU</span>
                                <span className="code-text code-wrap">
                                  {row.sku ?? '—'}
                                </span>
                              </div>
                              <div className="mobile-kv">
                                <span className="mobile-kv-label">Sản phẩm</span>
                                {missingInfo ? (
                                  <span className="scan-missing-product">
                                    Chưa có thông tin sản phẩm
                                  </span>
                                ) : (
                                  <span>{row.productName}</span>
                                )}
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </>
                )}
              </>
            ) : null}
          </section>
        </div>
      )}
    </div>
  );
}

function ScanHistoryWorkspace() {
  const searchParams = useSearchParams();
  const { warehouses, selectedWarehouseId, selectWarehouse } = useSession();

  const queryWarehouse = searchParams.get('warehouse')?.trim() || '';
  const permittedFromUrl = warehouses.find(({ id }) => id === queryWarehouse)?.id;

  useEffect(() => {
    if (permittedFromUrl) {
      selectWarehouse(permittedFromUrl);
    }
  }, [permittedFromUrl, selectWarehouse]);

  const handleWarehouseChange = useCallback(
    (nextWarehouseId: string) => {
      selectWarehouse(nextWarehouseId);
      replaceScanHistoryUrl(nextWarehouseId);
    },
    [selectWarehouse],
  );

  return (
    <AppShell
      loginTargetHint={
        queryWarehouse
          ? `Đăng nhập để xem lịch sử quét RFID của kho ${queryWarehouse}.`
          : 'Đăng nhập để xem lịch sử quét RFID.'
      }
      warehousePicker={{
        value: permittedFromUrl ?? selectedWarehouseId,
        onChange: handleWarehouseChange,
      }}
    >
      <ScanHistoryContent
        queryWarehouse={queryWarehouse}
        onSelectPermittedWarehouse={handleWarehouseChange}
      />
    </AppShell>
  );
}

export default function ScanHistoryReportPage() {
  return (
    <Suspense
      fallback={
        <main className="main-container">
          <div className="surface">
            <div className="loading-box" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Đang chuẩn bị lịch sử quét RFID…</span>
            </div>
          </div>
        </main>
      }
    >
      <ScanHistoryWorkspace />
    </Suspense>
  );
}
