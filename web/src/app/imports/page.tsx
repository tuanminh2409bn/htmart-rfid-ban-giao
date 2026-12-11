'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconCheckCircle,
  IconClock,
  IconFileSpreadsheet,
  IconRefresh,
  IconSearch,
  IconUpload,
} from '@/components/Icons';
import { ImportCsvModal } from '@/components/ImportCsvModal';
import { useSession } from '@/context/SessionContext';
import { htmartApi } from '@/lib/api';
import { formatNumberVi, isValidIdentifier } from '@/lib/dependencies';
import { formatApiError, isAbortError } from '@/lib/errors';
import type { CatalogImportDetail, CatalogImportSummary } from '@/lib/types';

interface LoadedImportsState {
  warehouseId: string;
  imports: CatalogImportSummary[];
}

function ImportsContent() {
  const router = useRouter();
  const { token, user, selectedWarehouseId, handleUnauthorized } = useSession();

  const [loaded, setLoaded] = useState<LoadedImportsState | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lookupInput, setLookupInput] = useState('');
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);

  const importTriggerRef = useRef<HTMLButtonElement>(null);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadImports = useCallback(
    async (warehouseId: string) => {
      if (!token || !warehouseId) {
        setLoaded(null);
        setLoading(false);
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++requestSeqRef.current;

      // Clear previous warehouse rows immediately before waiting for the new warehouse.
      setLoaded(null);
      setErrorMessage(null);
      setLoading(true);

      try {
        const response = await htmartApi.listCatalogImports(
          token,
          warehouseId,
          controller.signal,
          handleUnauthorized,
        );
        if (seq !== requestSeqRef.current) return;
        setLoaded({ warehouseId, imports: response.imports });
      } catch (error) {
        if (isAbortError(error) || seq !== requestSeqRef.current) return;
        setLoaded(null);
        setErrorMessage(formatApiError(error, 'general'));
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [token, handleUnauthorized],
  );

  useEffect(() => {
    void loadImports(selectedWarehouseId);
    return () => {
      abortRef.current?.abort();
    };
  }, [selectedWarehouseId, loadImports]);

  const activeImports = useMemo(() => {
    if (!loaded || loaded.warehouseId !== selectedWarehouseId) return null;
    return loaded.imports;
  }, [loaded, selectedWarehouseId]);

  const filteredImports = useMemo(() => {
    if (!activeImports) return null;
    const query = lookupInput.trim().toLowerCase();
    if (!query) return activeImports;
    return activeImports.filter((item) => item.id.toLowerCase().includes(query));
  }, [activeImports, lookupInput]);

  const isWaitingForWarehouse =
    loading || (Boolean(selectedWarehouseId) && !errorMessage && activeImports === null);
  const canImport = Boolean(user?.capabilities.canImportCatalog);

  function handleDirectLookup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLookupError(null);
    const id = lookupInput.trim();
    if (!id) return;
    if (!isValidIdentifier(id)) {
      setLookupError('Mã lô chỉ gồm chữ cái không dấu, chữ số, dấu "-" hoặc "_", tối đa 64 ký tự.');
      return;
    }
    router.push(`/imports/${encodeURIComponent(id)}`);
  }

  function handleCreated(batch: CatalogImportDetail) {
    setShowImportModal(false);
    router.push(`/imports/${encodeURIComponent(batch.id)}`);
  }

  return (
    <div className="section-stack">
      <div className="page-header">
        <div className="page-title-group">
          <div className="page-title-row">
            <h1 className="page-title">Nhập danh mục</h1>
            {selectedWarehouseId ? (
              <span className="status-pill info">
                <span className="code-text">{selectedWarehouseId}</span>
              </span>
            ) : null}
          </div>
          <p className="page-subtitle">
            {canImport ? 'Tải tệp CSV để thêm danh mục hàng hoặc nhập tồn đầu kỳ.' : 'Mở lô để xem kết quả hoặc tải tệp đã duyệt.'}
          </p>
        </div>

        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadImports(selectedWarehouseId)}
            disabled={isWaitingForWarehouse || !selectedWarehouseId}
          >
            <IconRefresh size={15} />
            <span>Làm mới</span>
          </button>
          {canImport ? (
            <button
              ref={importTriggerRef}
              type="button"
              className="btn btn-primary"
              onClick={() => setShowImportModal(true)}
              disabled={!selectedWarehouseId}
            >
              <IconUpload size={15} />
              <span>Nhập CSV</span>
            </button>
          ) : null}
        </div>
      </div>

      {!selectedWarehouseId ? (
        <div className="surface">
          <div className="empty-state">
            <div className="empty-icon">
              <IconFileSpreadsheet size={20} />
            </div>
            <h2 className="empty-title">Chưa có kho được cấp quyền</h2>
            <p className="empty-desc">
              Danh sách kho từ máy chủ đang trống. Vui lòng liên hệ quản trị để kiểm tra phạm vi kho của tài khoản.
            </p>
          </div>
        </div>
      ) : (
        <section className="surface" aria-label={`Danh sách lô nhập CSV của kho ${selectedWarehouseId}`}>
          <div className="toolbar">
            <form className="inline-lookup-form" onSubmit={handleDirectLookup} noValidate>
              <label htmlFor="batch-lookup-input" className="sr-only">
                Tìm lô trong kho hoặc nhập mã lô để mở trực tiếp
              </label>
              <div className="input-wrap inline-lookup-input">
                <span className="input-leading-icon">
                  <IconSearch size={15} />
                </span>
                <input
                  id="batch-lookup-input"
                  type="text"
                  className="input input-sm has-leading-icon"
                  placeholder="Tìm hoặc nhập mã lô…"
                  value={lookupInput}
                  onChange={(event) => {
                    setLookupInput(event.target.value);
                    if (lookupError) setLookupError(null);
                  }}
                  spellCheck={false}
                />
              </div>
              <button type="submit" className="btn btn-secondary btn-sm" disabled={!lookupInput.trim()}>
                Mở mã lô
              </button>
            </form>

            {activeImports ? (
              <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }} className="tabular">
                Hiển thị {formatNumberVi(filteredImports?.length ?? 0)} / {formatNumberVi(activeImports.length)} lô
              </div>
            ) : null}
          </div>

          {lookupError ? (
            <div style={{ padding: '12px 18px 0' }}>
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={16} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-text">{lookupError}</p>
                </div>
              </div>
            </div>
          ) : null}

          {errorMessage ? (
            <div style={{ padding: '18px' }}>
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-title">Không thể tải danh sách lô của {selectedWarehouseId}</p>
                  <p className="alert-text">{errorMessage}</p>
                  <div className="alert-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void loadImports(selectedWarehouseId)}
                    >
                      Thử tải lại
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : isWaitingForWarehouse ? (
            <div className="loading-box" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              <span>Đang tải danh sách lô của {selectedWarehouseId}…</span>
            </div>
          ) : !filteredImports || filteredImports.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">
                <IconFileSpreadsheet size={20} />
              </div>
              <h2 className="empty-title">
                {lookupInput.trim()
                  ? `Không thấy lô khớp "${lookupInput.trim()}" tại ${selectedWarehouseId}`
                  : `Kho ${selectedWarehouseId} chưa có lô nhập CSV nào`}
              </h2>
              <p className="empty-desc">
                {lookupInput.trim()
                  ? 'Bạn có thể bấm "Mở mã lô" để kiểm tra trực tiếp mã lô trên máy chủ hoặc xóa từ khóa lọc.'
                  : canImport
                    ? 'Bấm "Nhập CSV" để tải tệp UTF-8 và kiểm tra trước các dòng danh mục và tồn đầu kỳ.'
                    : 'Khi nhân viên hoặc quản lý tạo lô CSV tại kho này, danh sách sẽ hiển thị tại đây.'}
              </p>
              {lookupInput.trim() ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setLookupInput('')}>
                  Xóa bộ lọc
                </button>
              ) : canImport ? (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowImportModal(true)}>
                  <IconUpload size={15} />
                  <span>Nhập CSV</span>
                </button>
              ) : null}
            </div>
          ) : (
            <>
              <div className="table-scroll desktop-table">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Mã lô</th>
                      <th scope="col">Trạng thái</th>
                      <th scope="col" className="num">
                        Tổng số dòng
                      </th>
                      <th scope="col" className="num">
                        Số dòng lỗi
                      </th>
                      <th scope="col" className="num">
                        Số dòng đã duyệt
                      </th>
                      <th scope="col" style={{ textAlign: 'right' }}>
                        Thao tác
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredImports.map((item) => (
                      <tr key={item.id}>
                        <td className="batch-id-cell">
                          <Link
                            href={`/imports/${encodeURIComponent(item.id)}`}
                            className="table-link code-text code-wrap"
                          >
                            {item.id}
                          </Link>
                        </td>
                        <td>
                          {item.status === 'approved' ? (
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
                        </td>
                        <td className="num">{formatNumberVi(item.rowCount)}</td>
                        <td className="num">
                          {item.errorCount > 0 ? (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'flex-end',
                                gap: '5px',
                                color: 'var(--danger-text)',
                                fontWeight: 600,
                              }}
                            >
                              <IconAlertCircle size={14} />
                              <span>{formatNumberVi(item.errorCount)}</span>
                            </span>
                          ) : (
                            formatNumberVi(item.errorCount)
                          )}
                        </td>
                        <td className="num">{formatNumberVi(item.approvedCount)}</td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <Link
                            href={`/imports/${encodeURIComponent(item.id)}`}
                            className="btn btn-secondary btn-sm"
                          >
                            Xem chi tiết
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mobile-card-list" role="list" aria-label="Danh sách lô nhập CSV">
                {filteredImports.map((item) => (
                  <article key={item.id} className="mobile-card" role="listitem">
                    <div className="mobile-card-top">
                      <Link
                        href={`/imports/${encodeURIComponent(item.id)}`}
                        className="table-link code-text mobile-card-title-link"
                      >
                        {item.id}
                      </Link>
                      {item.status === 'approved' ? (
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
                    </div>

                    <div className="mobile-card-grid">
                      <div className="mobile-kv">
                        <span className="mobile-kv-label">Tổng số dòng</span>
                        <span className="mobile-kv-value tabular">{formatNumberVi(item.rowCount)}</span>
                      </div>
                      <div className="mobile-kv">
                        <span className="mobile-kv-label">Số dòng lỗi</span>
                        <span
                          className="mobile-kv-value tabular"
                          style={
                            item.errorCount > 0
                              ? {
                                  color: 'var(--danger-text)',
                                  fontWeight: 600,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                }
                              : undefined
                          }
                        >
                          {item.errorCount > 0 ? <IconAlertCircle size={14} /> : null}
                          {formatNumberVi(item.errorCount)}
                        </span>
                      </div>
                      <div className="mobile-kv">
                        <span className="mobile-kv-label">Số dòng đã duyệt</span>
                        <span className="mobile-kv-value tabular">{formatNumberVi(item.approvedCount)}</span>
                      </div>
                      <div className="mobile-kv" style={{ alignItems: 'flex-end', justifyContent: 'flex-end' }}>
                        <Link
                          href={`/imports/${encodeURIComponent(item.id)}`}
                          className="btn btn-secondary btn-sm"
                        >
                          Xem chi tiết
                        </Link>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}
        </section>
      )}

      {showImportModal && selectedWarehouseId ? (
        <ImportCsvModal
          warehouseId={selectedWarehouseId}
          returnFocusTo={importTriggerRef}
          onClose={() => setShowImportModal(false)}
          onCreated={handleCreated}
        />
      ) : null}
    </div>
  );
}

export default function ImportsPage() {
  return (
    <AppShell>
      <ImportsContent />
    </AppShell>
  );
}
