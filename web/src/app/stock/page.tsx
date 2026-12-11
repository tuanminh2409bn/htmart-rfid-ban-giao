'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconCheckCircle,
  IconInfo,
  IconLayers,
  IconRefresh,
  IconSearch,
} from '@/components/Icons';
import { useSession } from '@/context/SessionContext';
import { htmartApi } from '@/lib/api';
import { formatNumberVi, formatSignedQuantity } from '@/lib/dependencies';
import { formatApiError, isAbortError } from '@/lib/errors';
import type { StockMovement, WarehouseStockPage } from '@/lib/types';

interface LoadedStockState {
  warehouseId: string;
  stock: WarehouseStockPage;
}

function movementSourceLabel(movement: StockMovement): string {
  if (movement.catalogImportId) return 'Nhập CSV tồn đầu kỳ';
  if (movement.inventoryCountId) return 'Điều chỉnh kiểm kê';
  if (movement.reversalRequestId) return 'Đảo bút toán phiếu';
  if (movement.receiptId) return 'Phiếu kho';
  return 'Bút toán kho';
}

function movementReferenceId(movement: StockMovement): string {
  return movement.catalogImportId ?? movement.receiptId ?? movement.inventoryCountId ?? '—';
}

function replaceStockWarehouse(warehouseId: string) {
  const url = warehouseId ? `/stock?warehouse=${encodeURIComponent(warehouseId)}` : '/stock';
  window.history.replaceState(null, '', url);
}

const pageSize = 50;

function PageControls({ page, total, onPage, label, busy }: {
  page: number; total: number; onPage: (page: number) => void; label: string; busy: boolean;
}) {
  const last = Math.ceil(total / pageSize);
  if (last <= 1) return null;
  return (
    <nav className="page-actions" aria-label={label}>
      <button className="btn btn-secondary btn-sm" disabled={busy || page <= 1} onClick={() => onPage(page - 1)}>Trang trước</button>
      <span aria-live="polite">Trang {formatNumberVi(page)} / {formatNumberVi(last)}</span>
      <button className="btn btn-secondary btn-sm" disabled={busy || page >= last} onClick={() => onPage(page + 1)}>Trang sau</button>
    </nav>
  );
}

function StockContent({
  warehouseId: selectedWarehouseId,
  catalogImportId: queryCatalogImportId,
}: {
  warehouseId: string;
  catalogImportId: string;
}) {
  const { token, handleUnauthorized } = useSession();

  const [loaded, setLoaded] = useState<LoadedStockState | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<{ warehouseId: string; message: string } | null>(null);

  const [skuFilter, setSkuFilter] = useState('');
  const [refFilter, setRefFilter] = useState(queryCatalogImportId);

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const [balancePage, setBalancePage] = useState(1);
  const [movementPage, setMovementPage] = useState(1);
  const [mobile, setMobile] = useState(false);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 767px)');
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  const loadStock = useCallback(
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

      // Keep the filter inputs mounted while loading another page of this warehouse.
      setLoadError(null);
      setLoading(true);

      try {
        const result = await htmartApi.getWarehouseStockPage(token, warehouseId, {
          limit: pageSize, balancePage, movementPage, sku: skuFilter, ref: refFilter,
        }, { signal: controller.signal, onUnauthorized: handleUnauthorized });
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        setLoaded({ warehouseId, stock: result });
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error) || seq !== requestSeqRef.current) return;
        setLoaded(null);
        setLoadError({ warehouseId, message: formatApiError(error, 'general') });
      } finally {
        if (!controller.signal.aborted && seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [token, handleUnauthorized, balancePage, movementPage, skuFilter, refFilter],
  );

  useEffect(() => {
    void loadStock(selectedWarehouseId);
    return () => {
      abortRef.current?.abort();
    };
  }, [selectedWarehouseId, loadStock]);

  const activeStock = useMemo(() => {
    if (!loaded || loaded.warehouseId !== selectedWarehouseId) return null;
    return loaded.stock;
  }, [loaded, selectedWarehouseId]);

  const errorMessage = loadError?.warehouseId === selectedWarehouseId ? loadError.message : null;
  const isWaitingForWarehouse = Boolean(selectedWarehouseId) && !errorMessage && activeStock === null;

  const filteredBalances = activeStock?.balances ?? [];
  const filteredMovements = activeStock?.movements ?? [];
  const totalBalanceUnits = BigInt(activeStock?.totals.units ?? 0);

  function clearCatalogFilter() {
    setMovementPage(1);
    setRefFilter('');
    if (queryCatalogImportId) {
      replaceStockWarehouse(selectedWarehouseId);
    }
  }

  return (
    <div className="section-stack">
      <div className="page-header">
        <div className="page-title-group">
          <div className="page-title-row">
            <h1 className="page-title">Tồn kho</h1>
            {selectedWarehouseId ? (
              <span className="status-pill info">
                <span className="code-text">{selectedWarehouseId}</span>
              </span>
            ) : null}
          </div>
          <p className="page-subtitle">
            Đối chiếu số dư hiện tại theo SKU và sổ kho chi tiết tại {selectedWarehouseId || 'kho đã chọn'}.
          </p>
        </div>

        <div className="page-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void loadStock(selectedWarehouseId)}
            disabled={loading || isWaitingForWarehouse || !selectedWarehouseId}
          >
            <IconRefresh size={15} />
            <span>Làm mới tồn kho</span>
          </button>
        </div>
      </div>

      {queryCatalogImportId ? (
        <div className="alert alert-info" role="status">
          <IconInfo size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-text">
              Đang lọc sổ kho theo mã lô{' '}
              <strong className="code-text code-wrap" style={{ fontWeight: 600 }}>
                {queryCatalogImportId}
              </strong>.
            </p>
            <div className="alert-actions">
              <Link
                href={`/imports/${encodeURIComponent(queryCatalogImportId)}`}
                className="btn btn-secondary btn-sm"
              >
                Quay lại chi tiết lô
              </Link>
              <button type="button" className="btn btn-ghost btn-sm" onClick={clearCatalogFilter}>
                Xem toàn bộ sổ kho
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {!selectedWarehouseId ? (
        <div className="surface">
          <div className="empty-state">
            <div className="empty-icon">
              <IconLayers size={20} />
            </div>
            <h2 className="empty-title">Chưa có kho được cấp quyền</h2>
            <p className="empty-desc">
              Danh sách kho từ máy chủ đang trống nên không có số dư tồn để hiển thị.
            </p>
          </div>
        </div>
      ) : errorMessage ? (
        <div className="surface surface-padded">
          <div className="alert alert-error" role="alert">
            <IconAlertCircle size={17} className="alert-icon" />
            <div className="alert-body">
              <p className="alert-title">Không thể tải dữ liệu tồn kho của {selectedWarehouseId}</p>
              <p className="alert-text">{errorMessage}</p>
              <div className="alert-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void loadStock(selectedWarehouseId)}
                >
                  Thử tải lại
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : isWaitingForWarehouse ? (
        <div className="surface">
          <div className="loading-box" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            <span>Đang tải số dư và sổ kho của {selectedWarehouseId}…</span>
          </div>
        </div>
      ) : (
        <>
          {loading && <p role="status">Đang cập nhật số dư và sổ kho…</p>}
          <section className="doc-band" aria-label={`Tổng quan tồn kho tại ${selectedWarehouseId}`}>
            <div className="kpi-strip cols-3">
              <div className="kpi-cell">
                <span className="kpi-label">SKU khớp bộ lọc</span>
                <span className="kpi-value">{formatNumberVi(activeStock?.totals.skus ?? 0)}</span>
              </div>
              <div className="kpi-cell">
                <span className="kpi-label">Tổng số dư tồn</span>
                <span className="kpi-value accent">{formatNumberVi(totalBalanceUnits)}</span>
              </div>
              <div className="kpi-cell">
                <span className="kpi-label">Bút toán sổ kho</span>
                <span className="kpi-value">{formatNumberVi(activeStock?.totals.movements ?? 0)}</span>
              </div>
            </div>
          </section>

          <section className="surface" aria-label={`Số dư tồn kho tại ${selectedWarehouseId}`}>
            <div className="card-section-header">
              <div>
                <h2 className="card-section-title">Số dư tồn kho theo SKU</h2>
                <p className="card-section-subtitle tabular">
                  {formatNumberVi(activeStock?.totals.skus ?? 0)} SKU · Tổng số lượng:{' '}
                  <strong style={{ fontWeight: 600 }}>{formatNumberVi(totalBalanceUnits)}</strong>
                </p>
              </div>

              <div className="input-wrap stock-filter-input-wrap">
                <label htmlFor="stock-sku-filter" className="sr-only">
                  Lọc theo mã SKU
                </label>
                <span className="input-leading-icon">
                  <IconSearch size={15} />
                </span>
                <input
                  id="stock-sku-filter"
                  type="text"
                  className="input input-sm has-leading-icon"
                  placeholder="Lọc mã SKU (ví dụ: 00042)…"
                  value={skuFilter}
                  maxLength={64}
                  onChange={(event) => { setSkuFilter(event.target.value); setBalancePage(1); setMovementPage(1); }}
                  spellCheck={false}
                />
              </div>
            </div>

            {filteredBalances.length === 0 ? (
              <div className="empty-state">
                <h3 className="empty-title">
                  {skuFilter.trim()
                    ? `Không có SKU khớp "${skuFilter.trim()}"`
                    : `Kho ${selectedWarehouseId} chưa có số dư tồn nào`}
                </h3>
                <p className="empty-desc">
                  {skuFilter.trim()
                    ? 'Hãy xóa từ khóa lọc để xem toàn bộ tồn kho hiện có.'
                    : 'Số dư sẽ xuất hiện ngay sau khi lô nhập tồn đầu kỳ hoặc phiếu nhập được duyệt.'}
                </p>
              </div>
            ) : (
              <>
                {!mobile ? <div className="table-scroll desktop-table">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">Mã SKU</th>
                        <th scope="col" className="num">
                          Tồn hiện tại
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredBalances.map((row) => (
                        <tr key={row.sku}>
                          <td className="code-text">{row.sku}</td>
                          <td className="num">{formatNumberVi(row.quantity)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div> : <div className="mobile-card-list" role="list" aria-label="Số dư tồn kho theo SKU">
                  {filteredBalances.map((row) => (
                    <div key={row.sku} className="mobile-card" role="listitem">
                      <div className="mobile-card-top">
                        <span className="code-text" style={{ fontWeight: 500 }}>
                          {row.sku}
                        </span>
                        <span className="tabular" style={{ fontWeight: 600, fontSize: '15px' }}>
                          {formatNumberVi(row.quantity)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>}
              </>
            )}
            <PageControls page={balancePage} total={activeStock?.totals.skus ?? 0} onPage={setBalancePage} label="Trang số dư" busy={loading} />
          </section>

          <section className="surface" aria-label={`Sổ kho phát sinh tại ${selectedWarehouseId}`}>
            <div className="card-section-header">
              <div>
                <h2 className="card-section-title">Sổ kho</h2>
                <p className="card-section-subtitle tabular">
                  Hiển thị {formatNumberVi(activeStock?.totals.movements ?? 0)} /{' '}
                  {formatNumberVi(activeStock?.totals.allMovements ?? 0)} bút toán
                </p>
              </div>

              <div className="toolbar-group" style={{ maxWidth: '100%' }}>
                <div className="input-wrap stock-filter-input-wrap">
                  <label htmlFor="stock-ref-filter" className="sr-only">
                    Lọc theo mã lô hoặc mã chứng từ
                  </label>
                  <span className="input-leading-icon">
                    <IconSearch size={15} />
                  </span>
                  <input
                    id="stock-ref-filter"
                    type="text"
                    className="input input-sm has-leading-icon"
                    placeholder="Nhập mã lô hoặc mã phiếu"
                    value={refFilter}
                    maxLength={64}
                    onChange={(event) => { setRefFilter(event.target.value); setMovementPage(1); }}
                    spellCheck={false}
                  />
                </div>
                {refFilter ? (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={clearCatalogFilter}>
                    Xóa lọc lô
                  </button>
                ) : null}
              </div>
            </div>

            {refFilter.trim() ? (
              <div className="active-filter-chip" role="status">
                <div className="active-filter-chip-text">
                  <span style={{ fontWeight: 500 }}>Mã lô / chứng từ đang lọc:</span>{' '}
                  <strong className="code-text code-wrap" style={{ fontWeight: 600 }}>
                    {refFilter.trim()}
                  </strong>
                </div>
              </div>
            ) : null}

            {filteredMovements.length === 0 ? (
              <div className="empty-state">
                <h3 className="empty-title">Không có bút toán khớp bộ lọc</h3>
                <p className="empty-desc">
                  {refFilter || skuFilter
                    ? 'Kiểm tra lại mã lô hoặc xóa bộ lọc để xem toàn bộ sổ kho.'
                    : `Kho ${selectedWarehouseId} chưa ghi nhận bút toán biến động nào.`}
                </p>
                {refFilter || skuFilter ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setSkuFilter('');
                      setBalancePage(1);
                      clearCatalogFilter();
                    }}
                  >
                    Xóa toàn bộ bộ lọc
                  </button>
                ) : null}
              </div>
            ) : (
              <>
                {!mobile ? <div className="table-scroll desktop-table">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col" className="num" style={{ width: '64px' }}>
                          STT
                        </th>
                        <th scope="col">Loại bút toán</th>
                        <th scope="col">Mã lô / Chứng từ</th>
                        <th scope="col">Mã SKU</th>
                        <th scope="col">Mã cá thể</th>
                        <th scope="col" className="num">
                          Biến động
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredMovements.map((movement) => {
                        const { entryNo } = movement;
                        const positive = movement.quantity > 0;
                        return (
                          <tr key={entryNo}>
                            <td className="num" style={{ color: 'var(--text-secondary)' }}>
                              {entryNo}
                            </td>
                            <td>{movementSourceLabel(movement)}</td>
                            <td className="batch-id-cell">
                              {movement.catalogImportId ? (
                                <Link
                                  href={`/imports/${encodeURIComponent(movement.catalogImportId)}`}
                                  className="table-link code-text code-wrap"
                                >
                                  {movement.catalogImportId}
                                </Link>
                              ) : movement.inventoryCountId ? (
                                <Link
                                  href={`/inventory-counts?id=${encodeURIComponent(movement.inventoryCountId)}`}
                                  className="table-link code-text code-wrap"
                                >
                                  {movement.inventoryCountId}
                                </Link>
                              ) : (
                                <span className="code-text code-wrap">{movementReferenceId(movement)}</span>
                              )}
                            </td>
                            <td className="code-text">{movement.sku}</td>
                            <td className="code-text">{movement.itemId ?? '—'}</td>
                            <td className="num">
                              <span className={`status-pill ${positive ? 'approved' : 'error'}`}>
                                {positive ? <IconCheckCircle size={13} /> : <IconAlertCircle size={13} />}
                                <span>{formatSignedQuantity(movement.quantity)}</span>
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div> : <div className="mobile-card-list" role="list" aria-label="Danh sách bút toán sổ kho">
                  {filteredMovements.map((movement) => {
                    const { entryNo } = movement;
                    const positive = movement.quantity > 0;
                    return (
                      <article key={entryNo} className="mobile-card" role="listitem">
                        <div className="mobile-card-top">
                          <span style={{ fontWeight: 600 }}>
                            #{entryNo} · {movementSourceLabel(movement)}
                          </span>
                          <span className={`status-pill ${positive ? 'approved' : 'error'}`}>
                            {positive ? <IconCheckCircle size={13} /> : <IconAlertCircle size={13} />}
                            <span>{formatSignedQuantity(movement.quantity)}</span>
                          </span>
                        </div>
                        <div className="mobile-card-grid">
                          <div className="mobile-kv mobile-kv-full">
                            <span className="mobile-kv-label">Mã lô / Chứng từ</span>
                            <span className="mobile-kv-value">
                              {movement.catalogImportId ? (
                                <Link
                                  href={`/imports/${encodeURIComponent(movement.catalogImportId)}`}
                                  className="table-link code-text code-wrap"
                                >
                                  {movement.catalogImportId}
                                </Link>
                              ) : movement.inventoryCountId ? (
                                <Link
                                  href={`/inventory-counts?id=${encodeURIComponent(movement.inventoryCountId)}`}
                                  className="table-link code-text code-wrap"
                                >
                                  {movement.inventoryCountId}
                                </Link>
                              ) : (
                                <span className="code-text code-wrap">{movementReferenceId(movement)}</span>
                              )}
                            </span>
                          </div>
                          <div className="mobile-kv">
                            <span className="mobile-kv-label">Mã SKU</span>
                            <span className="mobile-kv-value code-text">{movement.sku}</span>
                          </div>
                          {movement.itemId ? (
                            <div className="mobile-kv">
                              <span className="mobile-kv-label">Mã cá thể</span>
                              <span className="mobile-kv-value code-text">{movement.itemId}</span>
                            </div>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>}
              </>
            )}
            <PageControls page={movementPage} total={activeStock?.totals.movements ?? 0} onPage={setMovementPage} label="Trang bút toán" busy={loading} />
          </section>
        </>
      )}
    </div>
  );
}

function StockWorkspace() {
  const searchParams = useSearchParams();
  const { warehouses, selectedWarehouseId, selectWarehouse } = useSession();
  const queryWarehouse = searchParams.get('warehouse');
  const warehouseFromUrl = warehouses.find(({ id }) => id === queryWarehouse)?.id;
  const warehouseId = warehouseFromUrl ?? selectedWarehouseId;

  useEffect(() => {
    if (warehouseFromUrl) selectWarehouse(warehouseFromUrl);
  }, [warehouseFromUrl, selectWarehouse]);

  return (
    <AppShell warehousePicker={{ value: warehouseId, onChange: replaceStockWarehouse }}>
      <StockContent key={JSON.stringify([warehouseId, searchParams.get('catalogImportId')])} warehouseId={warehouseId} catalogImportId={searchParams.get('catalogImportId') ?? ''} />
    </AppShell>
  );
}

export default function StockPage() {
  return (
    <Suspense
      fallback={
        <main className="main-container">
          <div className="surface">
            <div className="loading-box" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Đang chuẩn bị màn hình tồn kho…</span>
            </div>
          </div>
        </main>
      }
    >
      <StockWorkspace />
    </Suspense>
  );
}
