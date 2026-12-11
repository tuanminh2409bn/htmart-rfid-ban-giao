'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconCheckCircle,
  IconClock,
  IconCopy,
  IconInfo,
  IconOutboundReceipt,
  IconRefresh,
  IconSearch,
  IconShieldAlert,
  IconTag,
  IconWarehouse,
  IconWarningTriangle,
  IconX,
} from '@/components/Icons';
import { ReceiptStatusBadge } from '@/components/StatusBadge';
import { useSession } from '@/context/SessionContext';
import { htmartApi } from '@/lib/api';
import {
  createAsyncSequenceGuard,
  formatDateTimeVi,
  formatNumberVi,
  generateRequestId,
} from '@/lib/dependencies';
import {
  computePackingReceiptFingerprint,
  countExpectedReceiptItems,
  evaluatePackingConfirmation,
  evaluatePackingReceiptEligibility,
  executePackingReadAndCheck,
  formatPackingError,
  isAbortError,
  isPackingResultConsistentWithReceipt,
  isValidPackingReceiptId,
  summarizePackingCheckResult,
  type BoundPackingAttempt,
  type FormattedPackingError,
  type PackingReadSource,
} from '@/lib/packing-check';
import { canOperateReceipts, describeReceiptType } from '@/lib/receipts';
import type { ReceiptDetail } from '@/lib/types';
import { PackingTrialActions } from './preview/PackingTrialActions';
import { packingCloudApi, packingTrialApi } from './preview/packingTrialApi';
import './packing-check.css';

export interface PackingPreviewConfirmation {
  attemptId: string;
  receiptId: string;
  warehouseId: string;
  confirmedAt: string;
  matched: number;
  expected: number;
}

export interface PackingCheckWorkspaceProps {
  readSource: PackingReadSource;
  initialReceiptId?: string;
  isPreview?: boolean;
  packingTrial?: boolean;
  renderReadSourceControls?: (context: {
    disabled: boolean;
    receipt: ReceiptDetail | null;
    selectedWarehouseId: string;
  }) => React.ReactNode;
  renderReadSourceHint?: () => React.ReactNode;
  renderLookupHelpers?: (context: {
    opening: boolean;
    selectedWarehouseId: string;
    onFillAndOpen: (receiptId: string) => void;
  }) => React.ReactNode;
  api?: Pick<typeof htmartApi, 'getReceipt' | 'checkPacking'>;
}

export function PackingCheckWorkspace({
  readSource,
  initialReceiptId = '',
  isPreview = false,
  packingTrial = false,
  renderReadSourceControls,
  renderReadSourceHint,
  renderLookupHelpers,
  api = htmartApi,
}: PackingCheckWorkspaceProps) {
  const {
    token,
    user,
    warehouses,
    selectedWarehouseId,
    selectWarehouse,
    handleUnauthorized: clearSession,
  } = useSession();

  const canOperate = Boolean(user && canOperateReceipts(user.role));
  const packingApi = isPreview ? packingTrialApi : packingCloudApi;

  // Lookup & open receipt state
  const [receiptIdInput, setReceiptIdInput] = useState(initialReceiptId);
  const [opening, setOpening] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [openError, setOpenError] = useState<FormattedPackingError | null>(null);
  const [receipt, setReceipt] = useState<ReceiptDetail | null>(null);
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null);

  // Read & reconcile state
  const [readStage, setReadStage] = useState<'idle' | 'reading' | 'checking'>('idle');
  const [readError, setReadError] = useState<FormattedPackingError | null>(null);
  const [attempt, setAttempt] = useState<BoundPackingAttempt | null>(null);
  const [hasFollowupReadError, setHasFollowupReadError] = useState(false);

  // Preview-only UI confirmation state (never persisted to backend)
  const [previewConfirmed, setPreviewConfirmed] = useState<PackingPreviewConfirmation | null>(null);

  // Clipboard copy feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  // Concurrency & stale-response guards
  const mountedRef = useRef(false);
  const openSeqGuardRef = useRef(createAsyncSequenceGuard());
  const checkSeqGuardRef = useRef(createAsyncSequenceGuard());
  const openAbortRef = useRef<AbortController | null>(null);
  const readAbortRef = useRef<AbortController | null>(null);
  const activeWarehouseRef = useRef<string>(selectedWarehouseId);
  const activeReceiptRef = useRef<ReceiptDetail | null>(null);
  const initialAutoOpenedRef = useRef<string | null>(null);
  const prevWarehouseRef = useRef<string>(selectedWarehouseId);

  activeWarehouseRef.current = selectedWarehouseId;
  activeReceiptRef.current = receipt;

  const handleUnauthorized = useCallback(() => {
    if (mountedRef.current) clearSession();
  }, [clearSession]);

  const cancelInFlightRead = useCallback(() => {
    readAbortRef.current?.abort();
    readAbortRef.current = null;
    checkSeqGuardRef.current.invalidate();
    setReadStage('idle');
  }, []);

  const cancelInFlightOpen = useCallback(() => {
    openAbortRef.current?.abort();
    openAbortRef.current = null;
    openSeqGuardRef.current.invalidate();
    setOpening(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      initialAutoOpenedRef.current = null;
      openAbortRef.current?.abort();
      readAbortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Changing warehouse must cancel in-flight requests, invalidate confirmation, and lock stale results.
  useEffect(() => {
    if (prevWarehouseRef.current === selectedWarehouseId) return;
    const previousWarehouse = prevWarehouseRef.current;
    prevWarehouseRef.current = selectedWarehouseId;
    cancelInFlightOpen();
    cancelInFlightRead();
    setOpenError(null);
    setReadError(null);
    setRefreshNotice(null);
    setPreviewConfirmed(null);
    setAttempt((current) =>
      current
        ? {
            ...current,
            invalidatedReason: `Đã đổi kho làm việc (${previousWarehouse || 'trước'} → ${selectedWarehouseId || 'mới'}) sau lượt đọc trước. Kết quả cũ đã hết hiệu lực, hãy đọc lại tem RFID.`,
          }
        : null,
    );
  }, [selectedWarehouseId, cancelInFlightOpen, cancelInFlightRead]);

  const eligibility = useMemo(
    () => (receipt ? evaluatePackingReceiptEligibility(receipt, selectedWarehouseId, canOperate) : null),
    [receipt, selectedWarehouseId, canOperate],
  );

  const summary = useMemo(
    () => (attempt ? summarizePackingCheckResult(attempt.result) : null),
    [attempt],
  );

  const isReading = readStage !== 'idle';

  const confirmation = useMemo(
    () =>
      evaluatePackingConfirmation({
        receipt,
        selectedWarehouseId,
        eligibility,
        attempt,
        hasFollowupReadError,
        busy: opening || refreshing || isReading,
      }),
    [receipt, selectedWarehouseId, eligibility, attempt, hasFollowupReadError, opening, refreshing, isReading],
  );

  const isPermittedReceiptWarehouse = Boolean(
    receipt && warehouses.some((warehouse) => warehouse.id === receipt.warehouseId),
  );

  const openReceipt = useCallback(
    async (rawId: string) => {
      if (!token) return;
      const trimmed = rawId.trim();
      setReceiptIdInput(rawId);
      setOpenError(null);
      setRefreshNotice(null);

      // Switching receipt always cancels any active read and clears prior confirmation.
      cancelInFlightRead();
      cancelInFlightOpen();
      setReadError(null);
      setHasFollowupReadError(false);
      setPreviewConfirmed(null);

      if (!isValidPackingReceiptId(trimmed)) {
        setReceipt(null);
        setAttempt(null);
        setOpenError({
          status: 400,
          code: 'INVALID_ID',
          title: 'Mã phiếu xuất chưa hợp lệ',
          message:
            'Mã phiếu chỉ dùng 1–64 ký tự gồm chữ Latin không dấu, chữ số, dấu "-" hoặc "_".',
          nextStep: 'Kiểm tra lại mã phiếu xuất rồi nhấn Enter hoặc bấm Mở phiếu.',
          retryable: false,
          shouldRefreshReceipt: false,
        });
        return;
      }

      const controller = new AbortController();
      openAbortRef.current = controller;
      const seq = openSeqGuardRef.current.next();
      const requestedWarehouse = activeWarehouseRef.current;

      setOpening(true);
      // Clear previous receipt's bound attempt immediately when opening a different receipt ID.
      if (activeReceiptRef.current && activeReceiptRef.current.id !== trimmed) {
        setReceipt(null);
        setAttempt(null);
      }

      try {
        const detail = await api.getReceipt(token, trimmed, controller.signal, handleUnauthorized);
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          !openSeqGuardRef.current.isCurrent(seq) ||
          activeWarehouseRef.current !== requestedWarehouse
        ) {
          return;
        }
        setReceipt(detail);
        setReceiptIdInput(detail.id);
        setAttempt(null);
        setPreviewConfirmed(null);
        setReadError(null);
        setHasFollowupReadError(false);
        initialAutoOpenedRef.current = detail.id;
      } catch (error) {
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          isAbortError(error) ||
          !openSeqGuardRef.current.isCurrent(seq)
        ) {
          return;
        }
        setReceipt(null);
        setAttempt(null);
        setPreviewConfirmed(null);
        setOpenError(formatPackingError(error, 'open'));
      } finally {
        if (
          mountedRef.current &&
          !controller.signal.aborted &&
          openSeqGuardRef.current.isCurrent(seq)
        ) {
          setOpening(false);
        }
      }
    },
    [token, api, handleUnauthorized, cancelInFlightOpen, cancelInFlightRead],
  );

  // Auto-open initial ?id=... once logged in.
  useEffect(() => {
    const trimmed = initialReceiptId.trim();
    if (!trimmed || !token || !selectedWarehouseId) return;
    if (initialAutoOpenedRef.current === trimmed) return;
    initialAutoOpenedRef.current = trimmed;
    setReceiptIdInput(trimmed);
    void openReceipt(trimmed);
  }, [initialReceiptId, token, selectedWarehouseId, openReceipt]);

  const refreshActiveReceipt = useCallback(
    async (options: { preserveReadError?: boolean } = {}) => {
      const current = activeReceiptRef.current;
      if (!token || !current) return null;

      openAbortRef.current?.abort();
      const controller = new AbortController();
      openAbortRef.current = controller;
      const seq = openSeqGuardRef.current.next();
      const expectedReceiptId = current.id;
      const previousFingerprint = computePackingReceiptFingerprint(current);

      setRefreshing(true);
      setOpenError(null);
      setRefreshNotice(null);

      try {
        const fresh = await api.getReceipt(token, expectedReceiptId, controller.signal, handleUnauthorized);
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          !openSeqGuardRef.current.isCurrent(seq) ||
          activeReceiptRef.current?.id !== expectedReceiptId
        ) {
          return null;
        }

        const nextFingerprint = computePackingReceiptFingerprint(fresh);
        setReceipt(fresh);

        if (nextFingerprint !== previousFingerprint) {
          setPreviewConfirmed(null);
          setAttempt((prevAttempt) =>
            prevAttempt
              ? {
                  ...prevAttempt,
                  invalidatedReason:
                    'Phiếu xuất đã thay đổi trạng thái hoặc danh sách cá thể sau lượt đọc trước. Kết quả cũ đã hết hiệu lực, hãy đọc lại tem RFID.',
                }
              : null,
          );
          setRefreshNotice(
            packingTrial
              ? 'Phiếu xuất đã thay đổi. Hãy đọc lại tem RFID trước khi bàn giao.'
              : 'Phiếu xuất đã thay đổi trạng thái hoặc danh sách cá thể so với lúc trước. Xác nhận cũ đã bị xóa — hãy thực hiện lượt đọc mới.',
          );
        } else if (!options.preserveReadError) {
          setRefreshNotice('Đã làm mới thông tin phiếu xuất từ máy chủ.');
        }

        return fresh;
      } catch (error) {
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          isAbortError(error) ||
          !openSeqGuardRef.current.isCurrent(seq)
        ) {
          return null;
        }
        setOpenError(formatPackingError(error, 'open'));
        setPreviewConfirmed(null);
        setAttempt((previous) => previous && {
          ...previous,
          invalidatedReason: 'Không tải được phiếu mới nhất. Hãy kiểm tra kết nối rồi đọc lại tem RFID.',
        });
        return null;
      } finally {
        if (
          mountedRef.current &&
          !controller.signal.aborted &&
          openSeqGuardRef.current.isCurrent(seq)
        ) {
          setRefreshing(false);
        }
      }
    },
    [token, api, handleUnauthorized, packingTrial],
  );

  const startPackingRead = useCallback(async () => {
    const currentReceipt = activeReceiptRef.current;
    if (!token || !currentReceipt || !eligibility?.eligible || isReading || opening || refreshing) {
      return;
    }

    const requestedWarehouse = selectedWarehouseId;
    const requestedReceiptId = currentReceipt.id;
    const requestedFingerprint = computePackingReceiptFingerprint(currentReceipt);
    const attemptId = generateRequestId('LUOT');

    setPreviewConfirmed(null);
    setAttempt((previous) => previous && {
      ...previous,
      invalidatedReason: 'Đã bắt đầu lượt đọc mới. Hoàn tất lượt đọc để xác nhận đóng gói.',
    });
    setReadError(null);
    setRefreshNotice(null);

    readAbortRef.current?.abort();
    const controller = new AbortController();
    readAbortRef.current = controller;
    const seq = checkSeqGuardRef.current.next();

    setReadStage('reading');

    try {
      const boundAttempt = await executePackingReadAndCheck({
        token,
        warehouseId: requestedWarehouse,
        receipt: currentReceipt,
        attemptId,
        signal: controller.signal,
        readSource,
        checkPacking: packingTrial
          ? (auth, id, epcs, options) => packingApi.check(auth, id, requestedWarehouse, epcs, options)
          : api.checkPacking,
        onUnauthorized: handleUnauthorized,
        onStageChange: (stage) => {
          if (
            mountedRef.current &&
            !controller.signal.aborted &&
            checkSeqGuardRef.current.isCurrent(seq)
          ) {
            setReadStage(stage);
          }
        },
      });

      // The result includes SKU totals, so it cannot detect a same-SKU item swap.
      const fresh = await api.getReceipt(token, requestedReceiptId, controller.signal, handleUnauthorized);

      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        !checkSeqGuardRef.current.isCurrent(seq) ||
        activeWarehouseRef.current !== requestedWarehouse ||
        activeReceiptRef.current?.id !== requestedReceiptId ||
        computePackingReceiptFingerprint(activeReceiptRef.current) !== requestedFingerprint
      ) {
        return;
      }

      setOpenError(null);
      if (
        computePackingReceiptFingerprint(fresh) !== requestedFingerprint ||
        !isPackingResultConsistentWithReceipt(boundAttempt.result, fresh)
      ) {
        setReceipt(fresh);
        setHasFollowupReadError(true);
        setReadError({
          status: 409,
          code: 'RECEIPT_STATE_CHANGED',
          title: 'Phiếu xuất đã thay đổi hoặc kết quả đọc đã cũ',
          message: 'Lượt đọc này đã hết hiệu lực. Màn hình đang hiển thị thông tin phiếu mới nhất.',
          nextStep: 'Kiểm tra lại phiếu rồi thực hiện lượt đọc mới.',
          retryable: true,
          shouldRefreshReceipt: false,
        });
        return;
      }

      setAttempt(boundAttempt);
      setHasFollowupReadError(false);
      setReadError(null);
    } catch (error) {
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        isAbortError(error) ||
        !checkSeqGuardRef.current.isCurrent(seq)
      ) {
        return;
      }

      const formatted = formatPackingError(error, 'read');
      setReadError(formatted);
      setHasFollowupReadError(true);
      setPreviewConfirmed(null);

      if (formatted.shouldRefreshReceipt) {
        void refreshActiveReceipt({ preserveReadError: true });
      }
    } finally {
      if (
        mountedRef.current &&
        !controller.signal.aborted &&
        checkSeqGuardRef.current.isCurrent(seq)
      ) {
        setReadStage('idle');
      }
    }
  }, [
    token,
    eligibility,
    isReading,
    opening,
    refreshing,
    selectedWarehouseId,
    readSource,
    api,
    packingApi,
    packingTrial,
    handleUnauthorized,
    refreshActiveReceipt,
  ]);

  async function handleConfirmPreview() {
    if (!isPreview || !confirmation.canConfirm || !attempt || !summary || !receipt) return;
    const fresh = await refreshActiveReceipt({ preserveReadError: true });
    if (
      !fresh ||
      computePackingReceiptFingerprint(fresh) !== attempt.receiptFingerprint ||
      activeWarehouseRef.current !== attempt.warehouseId ||
      !mountedRef.current
    ) return;

    setPreviewConfirmed({
      attemptId: attempt.attemptId,
      receiptId: receipt.id,
      warehouseId: selectedWarehouseId,
      confirmedAt: new Date().toISOString(),
      matched: summary.totalMatched,
      expected: summary.totalExpected,
    });
  }

  async function copyValue(key: string, value: string) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = value;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
      }
      setCopiedKey(key);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Clipboard blocked in restricted context; user can still select code text directly.
    }
  }

  const totalExpectedOnReceipt = receipt ? countExpectedReceiptItems(receipt) : 0;
  const result = attempt?.result;
  const readId = result && 'readId' in result && typeof result.readId === 'string' ? result.readId : null;
  const displayedSkuRows = useMemo(() => {
    if (attempt && receipt && attempt.receiptId === receipt.id) {
      return attempt.result.lines.map((line) => ({
        sku: line.sku,
        expected: line.expected,
        matched: line.matched as number | null,
        missingCount: line.missingItemIds.length as number | null,
        missingItemIds: line.missingItemIds,
        expectedItemIds: [] as string[],
        checked: true,
      }));
    }
    if (receipt) {
      return receipt.lines.map((line) => ({
        sku: line.sku,
        expected: line.expected,
        matched: null as number | null,
        missingCount: null as number | null,
        missingItemIds: [] as string[],
        expectedItemIds: line.itemIds ?? [],
        checked: false,
      }));
    }
    return [];
  }, [attempt, receipt]);

  const verdictBannerClass = useMemo(() => {
    if (!summary) return 'verdict-idle';
    if (confirmation.isPreviousReference) return 'verdict-stale';
    if (summary.verdict === 'ready') return 'verdict-ready';
    if (summary.verdict === 'missing') return 'verdict-missing';
    if (summary.verdict === 'unexpected' || summary.verdict === 'missing_and_unexpected') {
      return 'verdict-unexpected';
    }
    return 'verdict-missing';
  }, [summary, confirmation.isPreviousReference]);

  return (
    <AppShell loginTargetHint="Đăng nhập bằng tài khoản nhân viên kho để kiểm đơn đóng gói RFID.">
      <div className="section-stack">
        {/* Tiêu đề màn hình */}
        <div className="page-header">
          <div className="page-title-group">
            <div className="page-title-row">
              <h1 className="page-title">Kiểm đơn đóng gói</h1>
              {isPreview ? (
                <span className="status-pill preview">
                  <IconInfo size={13} />
                  <span>Bản xem trước</span>
                </span>
              ) : null}
              {selectedWarehouseId ? (
                <span className="status-pill info">
                  <IconWarehouse size={13} />
                  <span>Kho:</span>
                  <span className="code-text">{selectedWarehouseId}</span>
                </span>
              ) : null}
            </div>
            <p className="page-subtitle">
              Chọn kho, mở phiếu xuất theo cá thể, đọc tem RFID trên bàn và xử lý chênh lệch trước khi xác nhận đóng gói.
            </p>
          </div>

          <div className="page-actions">
            {receipt ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void refreshActiveReceipt()}
                disabled={opening || refreshing || isReading}
              >
                <IconRefresh size={15} />
                <span>{refreshing ? 'Đang làm mới…' : 'Làm mới phiếu'}</span>
              </button>
            ) : null}
          </div>
        </div>

        {/* 1. Mở phiếu xuất: Bộ chọn kho + ô Mã phiếu xuất trước vùng kết quả */}
        <section className="command-bar" aria-label="Chọn kho và mở phiếu xuất">
          <form
            className="packing-command-form"
            onSubmit={(event) => {
              event.preventDefault();
              void openReceipt(receiptIdInput);
            }}
            noValidate
          >
            <div className="packing-command-field">
              <label htmlFor="packing-warehouse-select" className="field-label">
                Kho thao tác
              </label>
              <select
                id="packing-warehouse-select"
                className="select-input input-sm code-text"
                value={selectedWarehouseId}
                onChange={(event) => selectWarehouse(event.target.value)}
                disabled={warehouses.length === 0}
              >
                {warehouses.length === 0 ? (
                  <option value="">Không có kho được cấp quyền</option>
                ) : (
                  warehouses.map((warehouse) => (
                    <option key={warehouse.id} value={warehouse.id}>
                      {warehouse.id}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="packing-command-field">
              <label htmlFor="packing-receipt-id" className="field-label">
                Mã phiếu xuất
              </label>
              <div className="input-wrap">
                <span className="input-leading-icon">
                  <IconSearch size={15} />
                </span>
                <input
                  id="packing-receipt-id"
                  type="text"
                  className="input input-sm has-leading-icon code-text"
                  placeholder="Nhập mã phiếu xuất (ví dụ: PX-CA-THE) rồi nhấn Enter…"
                  value={receiptIdInput}
                  onChange={(event) => {
                    setReceiptIdInput(event.target.value);
                    if (openError) setOpenError(null);
                  }}
                  maxLength={64}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={!selectedWarehouseId}
                />
              </div>
            </div>

            <button
              type="submit"
              className="btn btn-primary btn-sm packing-command-submit"
              disabled={!selectedWarehouseId || opening || !receiptIdInput.trim()}
            >
              {opening ? (
                <>
                  <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                  <span>Đang mở…</span>
                </>
              ) : (
                <>
                  <IconOutboundReceipt size={15} />
                  <span>Mở phiếu</span>
                </>
              )}
            </button>
          </form>

          {renderLookupHelpers
            ? renderLookupHelpers({
                opening,
                selectedWarehouseId,
                onFillAndOpen: (targetId) => {
                  setReceiptIdInput(targetId);
                  void openReceipt(targetId);
                },
              })
            : null}

          {openError ? (
            <div className="alert alert-error" role="alert" aria-live="assertive">
              {openError.status === 403 ? (
                <IconShieldAlert size={18} className="alert-icon" />
              ) : (
                <IconAlertCircle size={18} className="alert-icon" />
              )}
              <div className="alert-body">
                <p className="alert-title">{openError.title}</p>
                <p className="alert-text">{openError.message}</p>
                <p className="alert-text" style={{ marginTop: '4px', fontWeight: 500 }}>
                  Bước tiếp theo: {openError.nextStep}
                </p>
                {openError.retryable && receiptIdInput.trim() ? (
                  <div className="alert-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void openReceipt(receiptIdInput)}
                      disabled={opening}
                    >
                      <IconRefresh size={14} />
                      <span>Thử mở lại phiếu</span>
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {refreshNotice ? (
            <div
              className={`alert ${confirmation.isPreviousReference ? 'alert-warning' : 'alert-info'}`}
              role="status"
              aria-live="polite"
            >
              {confirmation.isPreviousReference ? (
                <IconWarningTriangle size={17} className="alert-icon" />
              ) : (
                <IconInfo size={17} className="alert-icon" />
              )}
              <div className="alert-body">
                <p className="alert-text">{refreshNotice}</p>
              </div>
            </div>
          ) : null}
        </section>

        {/* Kho trống quyền */}
        {!selectedWarehouseId ? (
          <section className="surface" aria-label="Chưa có kho được cấp quyền">
            <div className="empty-state">
              <div className="empty-icon">
                <IconWarehouse size={20} />
              </div>
              <h2 className="empty-title">Chưa có kho được cấp quyền</h2>
              <p className="empty-desc">
                Tài khoản hiện không có kho khả dụng từ máy chủ. Liên hệ quản trị viên để phân quyền kho trước khi kiểm đơn đóng gói.
              </p>
            </div>
          </section>
        ) : null}

        {/* Đang tải phiếu xuất */}
        {selectedWarehouseId && opening && !receipt ? (
          <section className="surface" aria-label="Đang tải phiếu xuất">
            <div className="loading-box" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              <span>
                Đang tải phiếu xuất <strong className="code-text">{receiptIdInput.trim()}</strong> từ máy chủ…
              </span>
            </div>
          </section>
        ) : null}

        {/* Trạng thái rỗng khi chưa mở phiếu */}
        {selectedWarehouseId && !opening && !receipt ? (
          <section className="surface" aria-label="Chưa mở phiếu xuất">
            <div className="empty-state">
              <div className="empty-icon">
                <IconOutboundReceipt size={20} />
              </div>
              <h2 className="empty-title">Nhập mã phiếu xuất để bắt đầu kiểm đóng gói</h2>
              <p className="empty-desc">
                Chọn đúng kho thao tác, nhập mã phiếu xuất đang ở trạng thái Nháp hoặc Chờ duyệt và đã chọn đủ cá thể trên từng dòng, sau đó nhấn Enter hoặc bấm Mở phiếu.
              </p>
            </div>
          </section>
        ) : null}

        {/* Vùng làm việc khi đã tải được phiếu */}
        {receipt && eligibility ? (
          <div className="section-stack">
            {/* Thông tin phiếu đang kiểm */}
            <section className="doc-band" aria-label={`Thông tin phiếu ${receipt.id}`}>
              <div className="doc-band-top">
                <div style={{ minWidth: 0, flex: '1 1 300px' }}>
                  <div className="page-title-row">
                    <h2 className="doc-band-title">
                      Phiếu <span className="code-text code-wrap">{receipt.id}</span>
                    </h2>
                    <ReceiptStatusBadge status={receipt.status} />
                    <span className="status-pill info">
                      <IconWarehouse size={13} />
                      <span>Kho phiếu:</span>
                      <span className="code-text">{receipt.warehouseId}</span>
                    </span>
                    <span className="status-pill neutral tabular">
                      <span>Cần kiểm:</span>
                      <strong>{formatNumberVi(totalExpectedOnReceipt)}</strong>
                      <span>cá thể ({formatNumberVi(receipt.lines.length)} SKU)</span>
                    </span>
                  </div>
                  <p className="doc-band-subtitle">
                    {eligibility.eligible
                      ? `Phiếu xuất kho hợp lệ tại ${selectedWarehouseId}. Thực hiện lượt đọc RFID bên dưới để đối chiếu từng cá thể.`
                      : `${eligibility.title}.`}
                  </p>
                </div>

                <div className="toolbar-group">
                  <button
                    type="button"
                    className={`copy-inline-btn${copiedKey === 'receipt-id' ? ' copied' : ''}`}
                    onClick={() => void copyValue('receipt-id', receipt.id)}
                  >
                    {copiedKey === 'receipt-id' ? <IconCheckCircle size={14} /> : <IconCopy size={14} />}
                    <span>{copiedKey === 'receipt-id' ? 'Đã chép mã phiếu' : 'Sao chép mã phiếu'}</span>
                  </button>
                </div>
              </div>

              {/* Thông báo khi phiếu không đủ điều kiện kiểm ngay cạnh vùng thao tác */}
              {!eligibility.eligible ? (
                <div style={{ padding: '12px 18px' }}>
                  <div
                    className={`alert ${eligibility.code === 'FORBIDDEN_ROLE' ? 'alert-error' : 'alert-warning'}`}
                    role="alert"
                  >
                    {eligibility.code === 'FORBIDDEN_ROLE' ? (
                      <IconShieldAlert size={18} className="alert-icon" />
                    ) : (
                      <IconWarningTriangle size={18} className="alert-icon" />
                    )}
                    <div className="alert-body">
                      <p className="alert-title">{eligibility.title}</p>
                      <p className="alert-text">{eligibility.detail}</p>
                      <p className="alert-text" style={{ marginTop: '4px', fontWeight: 500 }}>
                        Bước tiếp theo: {eligibility.nextStep}
                      </p>
                      <div className="alert-actions">
                        {eligibility.code === 'WRONG_WAREHOUSE' && isPermittedReceiptWarehouse ? (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => selectWarehouse(receipt.warehouseId)}
                          >
                            Chuyển sang kho {receipt.warehouseId}
                          </button>
                        ) : null}
                        {eligibility.code === 'NOT_OUTBOUND' ? (
                          <Link
                            href={
                              receipt.type === 'transfer'
                                ? `/transfer-receipts?id=${encodeURIComponent(receipt.id)}`
                                : `/receipts?id=${encodeURIComponent(receipt.id)}`
                            }
                            className="btn btn-secondary btn-sm"
                          >
                            Mở tại màn {describeReceiptType(receipt.type)}
                          </Link>
                        ) : null}
                        {eligibility.code === 'UNTRACKED_ITEMS' ? (
                          <Link
                            href={`/outbound-receipts?id=${encodeURIComponent(receipt.id)}`}
                            className="btn btn-secondary btn-sm"
                          >
                            Mở tại màn Phiếu xuất kho
                          </Link>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}
            </section>

            {/* 2. Vùng đọc tem và đối chiếu ngay dưới thông tin phiếu */}
            <section className="scan-station packing-read-station" aria-label="Đọc tem RFID và đối chiếu">
              <div className="scan-station-head">
                <div className="packing-read-badges">
                  <h2 className="scan-station-title">
                    <IconTag size={17} />
                    <span>Đọc tem RFID trên bàn</span>
                  </h2>
                  {readSource.mode === 'simulation' ? (
                    <span className="status-pill preview">
                      <IconInfo size={13} />
                      <span>Mô phỏng lượt đọc</span>
                    </span>
                  ) : (
                    <span className="status-pill accent">
                      <IconTag size={13} />
                      <span>{readSource.label}</span>
                    </span>
                  )}
                </div>

                <span
                  className={`status-pill ${readSource.hardwareConnected ? 'approved' : 'neutral'}`}
                  aria-label="Trạng thái kết nối đầu đọc thật"
                >
                  {readSource.hardwareConnected ? (
                    <IconCheckCircle size={13} />
                  ) : (
                    <IconWarningTriangle size={13} />
                  )}
                  <span>{readSource.hardwareStatusText}</span>
                </span>
              </div>

              <div className="packing-read-controls-row">
                {/* Vị trí nút đọc / đọc lại cố định qua mọi trạng thái */}
                <div className="packing-read-action-slot">
                  <button
                    type="button"
                    className="btn btn-primary packing-read-primary-btn"
                    onClick={() => void startPackingRead()}
                    disabled={!eligibility.eligible || isReading || opening || refreshing}
                    aria-busy={isReading}
                  >
                    {isReading ? (
                      <>
                        <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                        <span>
                          {readStage === 'reading' ? 'Đang đọc tem…' : 'Đang đối chiếu…'}
                        </span>
                      </>
                    ) : attempt || readError ? (
                      <>
                        <IconRefresh size={16} />
                        <span>Đọc lại tem RFID</span>
                      </>
                    ) : (
                      <>
                        <IconTag size={16} />
                        <span>Đọc tem RFID</span>
                      </>
                    )}
                  </button>

                  {isReading ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={cancelInFlightRead}
                    >
                      <IconX size={14} />
                      <span>Hủy lượt đang đọc</span>
                    </button>
                  ) : null}
                </div>

                {renderReadSourceControls
                  ? renderReadSourceControls({
                      disabled: isReading || opening || refreshing,
                      receipt,
                      selectedWarehouseId,
                    })
                  : null}
              </div>

              {renderReadSourceHint ? renderReadSourceHint() : null}

              {isReading ? (
                <div className="packing-progress-bar" role="status" aria-live="polite">
                  <div className="packing-progress-left">
                    <span className="spinner spinner-sm" aria-hidden="true" />
                    <span>
                      {readStage === 'reading'
                        ? `Đang thu thập EPC từ nguồn “${readSource.label}” cho phiếu ${receipt.id} (${selectedWarehouseId})…`
                        : `Đang gửi danh sách EPC đối chiếu phiếu ${receipt.id} (${selectedWarehouseId})…`}
                    </span>
                  </div>
                  <span style={{ fontSize: '12px' }}>
                    Đổi kho hoặc mở phiếu khác sẽ tự hủy lượt này.
                  </span>
                </div>
              ) : null}

              {readError ? (
                <div className="alert alert-error" role="alert" aria-live="assertive">
                  {readError.status === 403 ? (
                    <IconShieldAlert size={18} className="alert-icon" />
                  ) : (
                    <IconAlertCircle size={18} className="alert-icon" />
                  )}
                  <div className="alert-body">
                    <p className="alert-title">{readError.title}</p>
                    <p className="alert-text">{readError.message}</p>
                    <p className="alert-text" style={{ marginTop: '4px', fontWeight: 500 }}>
                      Bước tiếp theo: {readError.nextStep}
                    </p>
                    {attempt ? (
                      <p className="alert-text" style={{ marginTop: '4px', fontSize: '12.5px' }}>
                        Kết quả bên dưới đang được giữ nguyên với nhãn “Kết quả lượt trước” để tham khảo và đã bị khóa xác nhận.
                      </p>
                    ) : null}
                    <div className="alert-actions">
                      {readError.retryable && eligibility.eligible ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void startPackingRead()}
                          disabled={isReading || opening || refreshing}
                        >
                          <IconRefresh size={14} />
                          <span>Thử lại lượt đọc</span>
                        </button>
                      ) : null}
                      {readError.shouldRefreshReceipt ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void refreshActiveReceipt()}
                          disabled={refreshing || isReading}
                        >
                          <IconRefresh size={14} />
                          <span>Làm mới phiếu</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}
            </section>

            {/* Nhãn rõ khi đang giữ Kết quả lượt trước sau lỗi hoặc sau khi phiếu/kho thay đổi */}
            {attempt && confirmation.isPreviousReference ? (
              <div className="packing-previous-ribbon" role="status" aria-live="polite">
                <IconWarningTriangle size={18} className="alert-icon" />
                <div>
                  <strong>Kết quả lượt trước — Đã khóa xác nhận.</strong>{' '}
                  <span>{confirmation.reasonText}</span>
                </div>
              </div>
            ) : null}

            {/* Trạng thái tổng bằng chữ kèm biểu tượng + hướng dẫn xử lý */}
            <section
              className={`packing-verdict-banner ${verdictBannerClass}`}
              role="status"
              aria-live="polite"
              aria-label="Trạng thái tổng hợp lượt kiểm"
            >
              <div className="packing-verdict-main">
                <span className="packing-verdict-icon">
                  {!summary ? (
                    <IconInfo size={20} />
                  ) : confirmation.isPreviousReference ? (
                    <IconWarningTriangle size={20} />
                  ) : summary.verdict === 'ready' ? (
                    <IconCheckCircle size={20} />
                  ) : summary.verdict === 'missing' ? (
                    <IconWarningTriangle size={20} />
                  ) : (
                    <IconAlertCircle size={20} />
                  )}
                </span>

                <div className="packing-verdict-copy">
                  <div className="packing-verdict-title-row">
                    {summary ? (
                      <span
                        className={`status-pill ${
                          confirmation.isPreviousReference
                            ? 'preview'
                            : summary.verdict === 'ready'
                              ? 'approved'
                              : summary.verdict === 'missing'
                                ? 'preview'
                                : 'error'
                        }`}
                      >
                        {confirmation.isPreviousReference
                          ? 'Kết quả lượt trước'
                          : summary.shortLabel}
                      </span>
                    ) : (
                      <span className="status-pill neutral">
                        <IconClock size={12} />
                        <span>Chưa đọc tem</span>
                      </span>
                    )}

                    <h3 className="packing-verdict-headline">
                      {summary
                        ? confirmation.isPreviousReference
                          ? 'Kết quả cũ đã hết hiệu lực'
                          : summary.headline
                        : eligibility.eligible
                          ? 'Sẵn sàng đọc tem RFID trên bàn đóng gói'
                          : 'Phiếu chưa đủ điều kiện đối chiếu'}
                    </h3>
                  </div>

                  <p className="packing-verdict-guidance">
                    {summary
                      ? confirmation.isPreviousReference
                        ? 'Đang giữ kết quả lượt trước để tham khảo và đã khóa xác nhận. Thực hiện lượt đọc mới để cập nhật kết quả.'
                        : summary.guidance
                      : eligibility.eligible
                        ? `Đặt ${formatNumberVi(totalExpectedOnReceipt)} cá thể của phiếu ${receipt.id} vào vùng đọc rồi bấm “Đọc tem RFID”.`
                        : eligibility.nextStep}
                  </p>
                </div>
              </div>

              {attempt && summary ? (
                <div className="packing-verdict-meta tabular">
                  <span>
                    Đã đọc: <strong>{formatNumberVi(summary.readCount)}</strong> EPC duy nhất
                  </span>
                  <span>
                    Nguồn: <strong>{attempt.sourceLabel}</strong>
                  </span>
                  <span>
                    Lượt: <span className="code-text">{attempt.attemptId}</span> ·{' '}
                    {formatDateTimeVi(attempt.checkedAt)}
                  </span>
                </div>
              ) : null}
            </section>

            {/* Bốn con số tổng hợp bắt buộc: Theo phiếu · Đã khớp · Còn thiếu · EPC ngoài phiếu */}
            <section className="packing-kpi-strip" aria-label="Số liệu đối chiếu đóng gói">
              <div className="kpi-strip">
                <div className="kpi-cell">
                  <span className="kpi-label">Theo phiếu</span>
                  <span className="kpi-value">
                    {formatNumberVi(summary ? summary.totalExpected : totalExpectedOnReceipt)}
                  </span>
                  <span className="packing-kpi-sub">
                    {formatNumberVi(receipt.lines.length)} dòng SKU
                  </span>
                </div>

                <div className="kpi-cell">
                  <span className="kpi-label">Đã khớp</span>
                  <span
                    className={`kpi-value${
                      summary
                        ? summary.totalMatched === summary.totalExpected && summary.totalExpected > 0
                          ? ' success'
                          : ' accent'
                        : ''
                    }`}
                  >
                    {summary ? formatNumberVi(summary.totalMatched) : '—'}
                  </span>
                  <span className="packing-kpi-sub">
                    {summary
                      ? `Đọc ${formatNumberVi(summary.readCount)} EPC duy nhất`
                      : 'Chưa có lượt đọc'}
                  </span>
                </div>

                <div className="kpi-cell">
                  <span className="kpi-label">Còn thiếu</span>
                  <span
                    className={`kpi-value${
                      summary ? (summary.totalMissing > 0 ? ' warning' : ' success') : ''
                    }`}
                  >
                    {summary ? formatNumberVi(summary.totalMissing) : '—'}
                  </span>
                  <span className="packing-kpi-sub">
                    {summary
                      ? summary.totalMissing > 0
                        ? 'Cần bổ sung cá thể thiếu'
                        : 'Không thiếu cá thể'
                      : 'Tính từ danh sách cá thể thiếu'}
                  </span>
                </div>

                <div className="kpi-cell">
                  <span className="kpi-label">EPC ngoài phiếu</span>
                  <span
                    className={`kpi-value${
                      summary ? (summary.unexpectedCount > 0 ? ' danger' : ' success') : ''
                    }`}
                  >
                    {summary ? formatNumberVi(summary.unexpectedCount) : '—'}
                  </span>
                  <span className="packing-kpi-sub">
                    {summary
                      ? summary.unexpectedCount > 0
                        ? 'Lấy ra khỏi vùng đọc'
                        : 'Không có tem ngoài phiếu'
                      : 'Kiểm tra tem lạc trên bàn'}
                  </span>
                </div>
              </div>
            </section>

            {/* Bàn làm việc 2 cột desktop: trái là bảng SKU + vùng EPC ngoài phiếu, phải là Xác nhận đóng gói */}
            <div className="workbench-grid">
              <div className="workbench-main">
                {/* Bảng theo SKU */}
                <section className="surface" aria-label="Bảng đối chiếu theo SKU">
                  <div className="card-section-header">
                    <div>
                      <h3 className="card-section-title">Đối chiếu theo SKU</h3>
                      <p className="card-section-subtitle">
                        {summary
                          ? `Hiển thị kết quả đối chiếu theo từng SKU của phiếu ${receipt.id}${confirmation.isPreviousReference ? ' (kết quả lượt trước)' : ''}.`
                          : `Danh sách SKU và số lượng cá thể trên phiếu ${receipt.id}. Bấm “Đọc tem RFID” để bắt đầu đối chiếu.`}
                      </p>
                    </div>
                  </div>

                  <div className="table-scroll desktop-table">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th scope="col">SKU</th>
                          <th scope="col" className="num">
                            Theo phiếu
                          </th>
                          <th scope="col" className="num">
                            Đã khớp
                          </th>
                          <th scope="col" className="num">
                            Còn thiếu
                          </th>
                          <th scope="col">Mã cá thể thiếu</th>
                        </tr>
                      </thead>
                      <tbody>
                        {displayedSkuRows.map((row) => {
                          const hasMissing = (row.missingCount ?? 0) > 0;
                          return (
                            <tr
                              key={row.sku}
                              className={hasMissing ? 'receipt-line-incomplete' : undefined}
                            >
                              <td className="code-text code-wrap" style={{ fontWeight: 600 }}>
                                {row.sku}
                              </td>
                              <td className="num">{formatNumberVi(row.expected)}</td>
                              <td className="num" style={{ fontWeight: 600 }}>
                                {row.matched === null ? '—' : formatNumberVi(row.matched)}
                              </td>
                              <td
                                className="num"
                                style={
                                  hasMissing
                                    ? { color: 'var(--warning-text)', fontWeight: 700 }
                                    : undefined
                                }
                              >
                                {row.missingCount === null ? '—' : formatNumberVi(row.missingCount)}
                              </td>
                              <td>
                                {!row.checked ? (
                                  <span style={{ color: 'var(--text-secondary)', fontSize: '13px' }}>
                                    Chưa đối chiếu
                                    {row.expectedItemIds.length > 0 ? (
                                      <>
                                        {' · Cá thể trên phiếu: '}
                                        <span className="code-text">
                                          {row.expectedItemIds.join(', ')}
                                        </span>
                                      </>
                                    ) : null}
                                  </span>
                                ) : row.missingItemIds.length === 0 ? (
                                  <span className="status-pill approved">
                                    <IconCheckCircle size={13} />
                                    <span>Không thiếu</span>
                                  </span>
                                ) : (
                                  <div className="packing-missing-cell">
                                    {row.missingItemIds.map((itemId) => {
                                      const copyKey = `missing-${row.sku}-${itemId}`;
                                      return (
                                        <span key={itemId} className="packing-missing-chip">
                                          <IconWarningTriangle size={13} />
                                          <span className="code-text code-wrap">{itemId}</span>
                                          <button
                                            type="button"
                                            className={`copy-inline-btn packing-missing-chip-copy${
                                              copiedKey === copyKey ? ' copied' : ''
                                            }`}
                                            onClick={() => void copyValue(copyKey, itemId)}
                                            aria-label={`Sao chép mã cá thể thiếu ${itemId}`}
                                          >
                                            {copiedKey === copyKey ? (
                                              <IconCheckCircle size={12} />
                                            ) : (
                                              <IconCopy size={12} />
                                            )}
                                            <span>{copiedKey === copyKey ? 'Đã chép' : 'Chép'}</span>
                                          </button>
                                        </span>
                                      );
                                    })}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Thẻ responsive cho màn hẹp */}
                  <div className="mobile-card-list" role="list" aria-label="Đối chiếu theo SKU">
                    {displayedSkuRows.map((row) => {
                      const hasMissing = (row.missingCount ?? 0) > 0;
                      return (
                        <article
                          key={row.sku}
                          role="listitem"
                          className={`mobile-card${hasMissing ? ' row-error' : ''}`}
                        >
                          <div className="mobile-card-top">
                            <span className="code-text code-wrap" style={{ fontWeight: 700 }}>
                              SKU {row.sku}
                            </span>
                            {!row.checked ? (
                              <span className="status-pill neutral">
                                <IconClock size={12} />
                                <span>Chưa đối chiếu</span>
                              </span>
                            ) : hasMissing ? (
                              <span className="status-pill preview">
                                <IconWarningTriangle size={12} />
                                <span>Thiếu {formatNumberVi(row.missingCount ?? 0)}</span>
                              </span>
                            ) : (
                              <span className="status-pill approved">
                                <IconCheckCircle size={12} />
                                <span>Đủ cá thể</span>
                              </span>
                            )}
                          </div>

                          <div className="report-mobile-grid">
                            <div className="report-mobile-stat">
                              <span className="report-mobile-stat-label">Theo phiếu</span>
                              <span className="report-mobile-stat-value num">
                                {formatNumberVi(row.expected)}
                              </span>
                            </div>
                            <div className="report-mobile-stat">
                              <span className="report-mobile-stat-label">Đã khớp</span>
                              <span className="report-mobile-stat-value num">
                                {row.matched === null ? '—' : formatNumberVi(row.matched)}
                              </span>
                            </div>
                            <div className="report-mobile-stat" style={{ gridColumn: '1 / -1' }}>
                              <span className="report-mobile-stat-label">Còn thiếu</span>
                              <span className="report-mobile-stat-value num">
                                {row.missingCount === null ? '—' : formatNumberVi(row.missingCount)}
                              </span>
                            </div>
                          </div>

                          {row.checked && row.missingItemIds.length > 0 ? (
                            <div className="mobile-kv">
                              <span className="mobile-kv-label">Mã cá thể thiếu</span>
                              <div className="packing-missing-cell">
                                {row.missingItemIds.map((itemId) => {
                                  const copyKey = `m-missing-${row.sku}-${itemId}`;
                                  return (
                                    <span key={itemId} className="packing-missing-chip">
                                      <IconWarningTriangle size={13} />
                                      <span className="code-text code-wrap">{itemId}</span>
                                      <button
                                        type="button"
                                        className={`copy-inline-btn packing-missing-chip-copy${
                                          copiedKey === copyKey ? ' copied' : ''
                                        }`}
                                        onClick={() => void copyValue(copyKey, itemId)}
                                      >
                                        <span>{copiedKey === copyKey ? 'Đã chép' : 'Chép'}</span>
                                      </button>
                                    </span>
                                  );
                                })}
                              </div>
                            </div>
                          ) : null}
                        </article>
                      );
                    })}
                  </div>
                </section>

                {/* Vùng riêng: Danh sách EPC ngoài phiếu */}
                <section className="surface" aria-label="Danh sách EPC ngoài phiếu">
                  <div className="card-section-header">
                    <div style={{ flex: '1 1 280px', minWidth: 0 }}>
                      <div className="page-title-row">
                        <h3 className="card-section-title">EPC ngoài phiếu</h3>
                        {summary ? (
                          <span
                            className={`status-pill ${
                              summary.unexpectedCount > 0 ? 'error' : 'approved'
                            }`}
                          >
                            {summary.unexpectedCount > 0 ? (
                              <IconAlertCircle size={13} />
                            ) : (
                              <IconCheckCircle size={13} />
                            )}
                            <span>{formatNumberVi(summary.unexpectedCount)} mã</span>
                          </span>
                        ) : null}
                      </div>
                      <p className="card-section-subtitle">
                        {summary && summary.unexpectedCount > 0
                          ? 'Các EPC dưới đây không khớp danh sách cá thể đang kiểm của phiếu xuất. Lấy các tem này ra khỏi vùng đọc rồi đọc lại.'
                          : 'Khu vực hiển thị riêng các mã EPC ngoài phiếu phát hiện trong lượt đọc.'}
                      </p>
                    </div>

                    {attempt && attempt.result.unexpectedEpcs.length > 0 ? (
                      <button
                        type="button"
                        className={`copy-inline-btn${copiedKey === 'unexpected-all' ? ' copied' : ''}`}
                        onClick={() =>
                          void copyValue(
                            'unexpected-all',
                            attempt.result.unexpectedEpcs.join('\n'),
                          )
                        }
                      >
                        {copiedKey === 'unexpected-all' ? (
                          <IconCheckCircle size={14} />
                        ) : (
                          <IconCopy size={14} />
                        )}
                        <span>
                          {copiedKey === 'unexpected-all' ? 'Đã chép tất cả' : 'Sao chép tất cả'}
                        </span>
                      </button>
                    ) : null}
                  </div>

                  {!attempt ? (
                    <div className="packing-unexpected-idle">
                      <IconInfo size={15} />
                      <span>Chưa có dữ liệu EPC ngoài phiếu cho đến khi thực hiện lượt đọc.</span>
                    </div>
                  ) : attempt.result.unexpectedEpcs.length === 0 ? (
                    <div className="packing-unexpected-clean">
                      <IconCheckCircle size={16} />
                      <span>Không có EPC ngoài phiếu trong lượt đọc này.</span>
                    </div>
                  ) : (
                    <div className="packing-unexpected-list" role="list">
                      {attempt.result.unexpectedEpcs.map((epc) => {
                        const copyKey = `unexpected-${epc}`;
                        return (
                          <div key={epc} role="listitem" className="packing-unexpected-row">
                            <div className="packing-unexpected-code-group">
                              <span className="status-pill error">
                                <IconAlertCircle size={12} />
                                <span>EPC ngoài phiếu</span>
                              </span>
                              <span className="packing-unexpected-epc code-text code-wrap">
                                {epc}
                              </span>
                            </div>

                            <button
                              type="button"
                              className={`copy-inline-btn${copiedKey === copyKey ? ' copied' : ''}`}
                              onClick={() => void copyValue(copyKey, epc)}
                              aria-label={`Sao chép EPC ngoài phiếu ${epc}`}
                            >
                              {copiedKey === copyKey ? (
                                <IconCheckCircle size={13} />
                              ) : (
                                <IconCopy size={13} />
                              )}
                              <span>
                                {copiedKey === copyKey ? 'Đã chép EPC' : 'Sao chép EPC'}
                              </span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>

              <aside className="workbench-aside" aria-label="Xác nhận đóng gói">
                <section className="surface approval-panel" aria-label="Xác nhận đóng gói">
                  <div className="approval-panel-row">
                    <h3 className="card-section-title">Xác nhận đóng gói</h3>
                    {isPreview && <span className="status-pill preview">Bản xem trước</span>}
                  </div>

                  {packingTrial && (token && canOperate && receipt.warehouseId === selectedWarehouseId ? (
                    <PackingTrialActions
                      key={receipt.id + ':' + selectedWarehouseId}
                      token={token}
                      api={packingApi}
                      receipt={receipt}
                      readId={readId}
                      canConfirm={confirmation.canConfirm}
                      canHandover={eligibility.eligible && !opening && !refreshing && !isReading &&
                        (!attempt || (attempt.result.ready && !confirmation.isPreviousReference))}
                      onUnauthorized={handleUnauthorized}
                    />
                  ) : <p className="field-hint">Cần quyền thao tác tại kho của phiếu để xác nhận và bàn giao.</p>)}

                  <ul className="packing-checklist" aria-label="Điều kiện bật xác nhận đóng gói">
                    <li
                      className={`packing-checklist-item ${
                        eligibility.eligible ? 'pass' : 'warn'
                      }`}
                    >
                      <span className="packing-checklist-icon">
                        {eligibility.eligible ? (
                          <IconCheckCircle size={15} />
                        ) : (
                          <IconWarningTriangle size={15} />
                        )}
                      </span>
                      <div className="packing-checklist-body">
                        <span className="packing-checklist-label">
                          Phiếu đủ điều kiện · {eligibility.eligible ? 'Đạt' : 'Chưa đạt'}
                        </span>
                        <span className="packing-checklist-detail">
                          {eligibility.eligible
                            ? `Phiếu xuất ${receipt.id} · kho ${receipt.warehouseId} · đủ cá thể`
                            : eligibility.title}
                        </span>
                      </div>
                    </li>

                    <li
                      className={`packing-checklist-item ${
                        attempt && !confirmation.isPreviousReference
                          ? 'pass'
                          : attempt && confirmation.isPreviousReference
                            ? 'warn'
                            : 'fail'
                      }`}
                    >
                      <span className="packing-checklist-icon">
                        {attempt && !confirmation.isPreviousReference ? (
                          <IconCheckCircle size={15} />
                        ) : attempt && confirmation.isPreviousReference ? (
                          <IconWarningTriangle size={15} />
                        ) : (
                          <IconClock size={15} />
                        )}
                      </span>
                      <div className="packing-checklist-body">
                        <span className="packing-checklist-label">
                          Lượt đọc thuộc đúng kho &amp; phiếu ·{' '}
                          {attempt && !confirmation.isPreviousReference
                            ? 'Đạt'
                            : attempt
                              ? 'Hết hiệu lực'
                              : 'Chưa đọc'}
                        </span>
                        <span className="packing-checklist-detail">
                          {attempt && !confirmation.isPreviousReference
                            ? `Lượt ${attempt.attemptId} khớp bản phiếu hiện tại`
                            : confirmation.reasonText ?? 'Thực hiện lượt đọc tem RFID để đối chiếu'}
                        </span>
                      </div>
                    </li>

                    <li
                      className={`packing-checklist-item ${
                        attempt && attempt.result.ready && !confirmation.isPreviousReference
                          ? 'pass'
                          : attempt
                            ? 'warn'
                            : 'fail'
                      }`}
                    >
                      <span className="packing-checklist-icon">
                        {attempt && attempt.result.ready && !confirmation.isPreviousReference ? (
                          <IconCheckCircle size={15} />
                        ) : attempt ? (
                          <IconAlertCircle size={15} />
                        ) : (
                          <IconClock size={15} />
                        )}
                      </span>
                      <div className="packing-checklist-body">
                        <span className="packing-checklist-label">
                          Kết quả đối chiếu sạch ·{' '}
                          {attempt && attempt.result.ready && !confirmation.isPreviousReference
                            ? 'Sẵn sàng'
                            : 'Chưa đạt'}
                        </span>
                        <span className="packing-checklist-detail">
                          {summary && !confirmation.isPreviousReference
                            ? summary.ready
                              ? `Khớp ${formatNumberVi(summary.totalMatched)}/${formatNumberVi(summary.totalExpected)} · 0 EPC ngoài phiếu`
                              : `Thiếu ${formatNumberVi(summary.totalMissing)} · ${formatNumberVi(summary.unexpectedCount)} EPC ngoài phiếu`
                            : 'Cần máy chủ trả ready: true từ lượt đọc mới nhất'}
                        </span>
                      </div>
                    </li>
                  </ul>

                  {!packingTrial && <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ width: '100%', minHeight: '42px' }}
                    onClick={() => void handleConfirmPreview()}
                    disabled={!isPreview || !confirmation.canConfirm || Boolean(previewConfirmed)}
                    aria-describedby="packing-confirm-note"
                  >
                    <IconCheckCircle size={16} />
                    <span>
                      {previewConfirmed ? 'Đã xác nhận trong bản xem trước' : 'Xác nhận đóng gói'}
                    </span>
                  </button>

                  {previewConfirmed ? (
                    <div className="packing-confirmed-box" role="status" aria-live="polite">
                      <p className="packing-confirmed-title">
                        <IconCheckCircle size={16} />
                        <span>Đã xác nhận trong bản xem trước</span>
                      </p>
                      <p className="packing-confirmed-meta">
                        Phiếu <strong className="code-text">{previewConfirmed.receiptId}</strong> · Kho{' '}
                        <strong className="code-text">{previewConfirmed.warehouseId}</strong> · Khớp{' '}
                        <strong className="tabular">
                          {formatNumberVi(previewConfirmed.matched)}/{formatNumberVi(previewConfirmed.expected)}
                        </strong>{' '}
                        cá thể (lượt <span className="code-text">{previewConfirmed.attemptId}</span> lúc{' '}
                        <span className="tabular">{formatDateTimeVi(previewConfirmed.confirmedAt)}</span>).
                      </p>
                      <p className="packing-confirmed-meta" style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                        Trạng thái này chỉ nằm trong phiên giao diện xem trước. Đổi kho, đổi phiếu, bắt đầu lượt đọc mới hoặc làm mới phiếu thay đổi đều sẽ xóa xác nhận này.
                      </p>
                    </div>
                  ) : null}

                  {!previewConfirmed ? (
                    <p id="packing-confirm-note" className="field-hint">
                      {confirmation.canConfirm
                        ? 'Mọi điều kiện đối chiếu đã đạt. Bấm “Xác nhận đóng gói” để ghi nhận trong phiên xem trước.'
                        : confirmation.reasonText ?? 'Xác nhận đóng gói đang bị khóa.'}
                    </p>
                  ) : (
                    <span id="packing-confirm-note" className="sr-only">
                      Đã xác nhận đóng gói trong phiên xem trước.
                    </span>
                  )}
                  </>}
                </section>

                <section className="surface packing-scope-card" aria-label="Phạm vi đóng gói">
                  <h3 className="packing-scope-title">
                    <IconInfo size={15} />
                    <span>Phạm vi đóng gói</span>
                  </h3>
                  {!isPreview ? (
                    <p>Xác nhận đóng gói và bàn giao được lưu theo phiếu. Chốt phiếu xuất để ghi xuất kho.</p>
                  ) : packingTrial ? (
                    <p>Xác nhận và bàn giao được ghi vào nhật ký bàn thử. Nghiệp vụ xuất kho được thực hiện trên phiếu xuất.</p>
                  ) : (
                    <p>Đối chiếu EPC dùng API kiểm đơn. Xác nhận chỉ có hiệu lực trong phiên xem trước.</p>
                  )}
                </section>
              </aside>
            </div>
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}
