'use client';

import ReceiptWorkButton from '@/components/ReceiptWorkButton';
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconBarcode,
  IconCheckCircle,
  IconClock,
  IconCopy,
  IconInfo,
  IconLayers,
  IconOutboundReceipt,
  IconPlus,
  IconRefresh,
  IconReport,
  IconSearch,
  IconShieldAlert,
  IconTrash,
  IconWarningTriangle,
} from '@/components/Icons';
import { ReceiptStatusBadge } from '@/components/StatusBadge';
import { useSession } from '@/context/SessionContext';
import { htmartApi } from '@/lib/api';
import {
  formatDateTimeVi,
  formatNumberVi,
  generateBatchId,
  generateRequestId,
  isValidIdentifier,
} from '@/lib/dependencies';
import { ApiError, formatApiError, isAbortError, isRetryableApiError } from '@/lib/errors';
import {
  canOperateReceipts,
  canPostReceipts,
  clearReceiptRetryField,
  describeReceiptType,
  explainOutboundReceiptMismatch,
  extractIncompleteOutboundLines,
  extractReceiptItemErrorDetail,
  isReceiptReadOnlyStatus,
  matchesOutboundReceipt,
  parseOutboundItemIds,
  readReceiptRetryState,
  RECEIPT_STATUS_META,
  summarizeReceiptProgress,
  validateCreateOutboundReceiptInput,
  writeReceiptRetryState,
  type DraftOutboundReceiptLineInput,
  type ReceiptItemErrorDetail,
} from '@/lib/receipts';
import type {
  CreateOutboundReceiptRequest,
  PostReceiptRequest,
  ReceiptDetail,
  ReceiptLine,
  ScanReceiptBarcodeRequest,
} from '@/lib/types';

interface EditableOutboundLineRow extends DraftOutboundReceiptLineInput {
  rowKey: string;
}

interface OtherTypeNotice {
  id: string;
  warehouseId: string;
  type?: 'outbound' | 'transfer';
}

interface CreateConflictNotice {
  request: CreateOutboundReceiptRequest;
  existing: ReceiptDetail;
  reason: string;
}

interface PendingReceiptScan {
  receiptId: string;
  warehouseId: string;
  request: ScanReceiptBarcodeRequest;
}

interface RejectedReceiptScan extends ScanReceiptBarcodeRequest {
  message: string;
}

function getBrowserSessionStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function replaceOutboundReceiptQuery(id: string | null) {
  if (typeof window === 'undefined') return;
  const url = id ? `/outbound-receipts?id=${encodeURIComponent(id)}` : '/outbound-receipts';
  window.history.replaceState(null, '', url);
}

function OutboundReceiptsContent({ initialReceiptId }: { initialReceiptId: string }) {
  const {
    token,
    user,
    warehouses,
    selectedWarehouseId,
    selectWarehouse,
    handleUnauthorized: clearSession,
  } = useSession();

  const canOperate = Boolean(user && canOperateReceipts(user.role));
  const canPostRole = Boolean(user && canPostReceipts(user.role));

  // Open receipt by ID state
  const [openIdInput, setOpenIdInput] = useState(initialReceiptId);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<{ status: number; message: string } | null>(null);
  const [otherTypeNotice, setOtherTypeNotice] = useState<OtherTypeNotice | null>(null);

  // Active outbound receipt state
  const [receipt, setReceipt] = useState<ReceiptDetail | null>(null);

  // Create draft outbound receipt state
  const lineKeySeqRef = useRef(1);
  const [createId, setCreateId] = useState(() => generateBatchId('PX'));
  const [createLines, setCreateLines] = useState<EditableOutboundLineRow[]>([
    { rowKey: 'line-1', sku: '', itemIdsText: '' },
  ]);
  const [creating, setCreating] = useState(false);
  const [checkingCreate, setCheckingCreate] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createExistingId, setCreateExistingId] = useState<string | null>(null);
  const [pendingCreate, setPendingCreate] = useState<CreateOutboundReceiptRequest | null>(null);
  const [createConflict, setCreateConflict] = useState<CreateConflictNotice | null>(null);

  // Scan state (strictly serialized FIFO queue + locked pending retry persisted in sessionStorage)
  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const [barcodeInput, setBarcodeInput] = useState('');
  const [scanBusy, setScanBusy] = useState(false);
  const [queuedScanCount, setQueuedScanCount] = useState(0);
  const [scanError, setScanError] = useState<string | null>(null);
  const [rejectedScans, setRejectedScans] = useState<RejectedReceiptScan[]>([]);
  const [scanSuccess, setScanSuccess] = useState<string | null>(null);
  const [pendingScan, setPendingScan] = useState<PendingReceiptScan | null>(null);
  const [retryingScan, setRetryingScan] = useState(false);
  const scanQueueRef = useRef<ScanReceiptBarcodeRequest[]>([]);
  const inFlightScanRef = useRef<ScanReceiptBarcodeRequest | null>(null);
  const scanProcessingRef = useRef(false);

  // Submit state
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitNotice, setSubmitNotice] = useState<string | null>(null);
  const [submitUncertain, setSubmitUncertain] = useState(false);
  const [incompleteLines, setIncompleteLines] = useState<ReceiptLine[]>([]);

  // Post state (confirmation + locked pending retry persisted in sessionStorage + 409 item conflict)
  const [confirmingPost, setConfirmingPost] = useState(false);
  const [posting, setPosting] = useState(false);
  const [checkingPost, setCheckingPost] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [postNotice, setPostNotice] = useState<string | null>(null);
  const [postConflictItem, setPostConflictItem] = useState<ReceiptItemErrorDetail | null>(null);
  const [pendingPost, setPendingPost] = useState<PostReceiptRequest | null>(null);

  // Copy feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  // Guards against stale async responses across warehouse / receipt switches
  const openAbortRef = useRef<AbortController | null>(null);
  const openSeqRef = useRef(0);
  const activeReceiptRef = useRef<ReceiptDetail | null>(null);
  const activeReceiptIdRef = useRef<string | null>(null);
  const activeWarehouseRef = useRef<string>(selectedWarehouseId);
  const initialAutoOpenedRef = useRef<string | null>(null);
  const mountedRef = useRef(false);

  const handleUnauthorized = useCallback(() => {
    if (mountedRef.current) clearSession();
  }, [clearSession]);

  activeReceiptRef.current = receipt;
  activeReceiptIdRef.current = receipt?.id ?? null;
  activeWarehouseRef.current = selectedWarehouseId;

  const isOutboundReceipt = Boolean(receipt && receipt.type === 'outbound');
  const isSameWarehouse = Boolean(receipt && receipt.warehouseId === selectedWarehouseId);
  const isPermittedWarehouse = Boolean(
    receipt && warehouses.some((warehouse) => warehouse.id === receipt.warehouseId),
  );
  const isReadOnlyStatus = receipt ? isReceiptReadOnlyStatus(receipt.status) : false;

  const canOperateCurrent = Boolean(
    receipt &&
      isOutboundReceipt &&
      canOperate &&
      isSameWarehouse &&
      isPermittedWarehouse &&
      !isReadOnlyStatus,
  );
  const canPostCurrent = Boolean(
    receipt &&
      isOutboundReceipt &&
      canPostRole &&
      isSameWarehouse &&
      isPermittedWarehouse &&
      receipt.status === 'pending',
  );

  const switchingReceipt = opening || creating || checkingCreate;
  const workspaceBusy =
    switchingReceipt || scanBusy || retryingScan || submitting || posting || checkingPost;
  const scanInputLocked =
    switchingReceipt ||
    Boolean(pendingScan) ||
    submitting ||
    retryingScan ||
    (!scanBusy && queuedScanCount > 0);

  const progress = useMemo(
    () => (receipt ? summarizeReceiptProgress(receipt.lines) : null),
    [receipt],
  );

  const totalMissingItems = useMemo(() => {
    if (!receipt) return [];
    const list: { id: string; sku: string; barcode: string; epc: string }[] = [];
    for (const line of receipt.lines) {
      if (line.missingItems?.length) {
        list.push(...line.missingItems);
      }
    }
    return list;
  }, [receipt]);

  const draftSummary = useMemo(() => {
    let totalItems = 0;
    const perRow = createLines.map((line) => {
      const parsed = parseOutboundItemIds(line.itemIdsText);
      const count = line.quantityText === undefined ? parsed.length : Number(line.quantityText);
      const validCount = Number.isSafeInteger(count) && count > 0 ? count : 0;
      totalItems += validCount;
      return validCount;
    });
    return { perRow, totalItems };
  }, [createLines]);

  const incompleteBySku = useMemo(
    () => new Map(incompleteLines.map((line) => [line.sku, line])),
    [incompleteLines],
  );

  const resetActiveWorkflowErrors = useCallback(() => {
    scanQueueRef.current = [];
    inFlightScanRef.current = null;
    setQueuedScanCount(0);
    setBarcodeInput('');
    setScanError(null);
    setRejectedScans([]);
    setScanSuccess(null);
    setIncompleteLines([]);
    setSubmitError(null);
    setSubmitNotice(null);
    setSubmitUncertain(false);
    setConfirmingPost(false);
    setPostError(null);
    setPostNotice(null);
    setPostConflictItem(null);
  }, []);

  const closeActiveReceipt = useCallback(() => {
    resetActiveWorkflowErrors();
    setReceipt(null);
    setPendingScan(null);
    setPendingPost(null);
    replaceOutboundReceiptQuery(null);
  }, [resetActiveWorkflowErrors]);

  const syncPersistedRetries = useCallback(
    (detail: ReceiptDetail) => {
      if (!user) return;
      const storage = getBrowserSessionStorage();
      const stored = readReceiptRetryState(storage, user.id, detail.id);
      const saved = stored?.warehouseId === detail.warehouseId ? stored : null;
      const canScan = detail.type === 'outbound' && detail.status === 'draft' && canOperate;
      const pendingRequest = canScan ? saved?.pendingScan : undefined;
      scanQueueRef.current = canScan ? saved?.queuedScans ?? [] : [];
      inFlightScanRef.current = pendingRequest ?? null;
      setQueuedScanCount(scanQueueRef.current.length);
      setPendingScan(
        pendingRequest
          ? { receiptId: detail.id, warehouseId: detail.warehouseId, request: pendingRequest }
          : null,
      );

      if (!canScan && saved && (saved.pendingScan || saved.queuedScans?.length)) {
        writeReceiptRetryState(storage, {
          ...saved,
          pendingScan: undefined,
          queuedScans: undefined,
        });
        if (saved.queuedScans?.length) {
          setOpenError({
            status: 409,
            message: `Phiếu ${detail.id} đã chuyển sang chế độ chỉ đọc. ${formatNumberVi(saved.queuedScans.length)} lượt quét còn trong hàng đợi chưa được gửi.`,
          });
        }
      }

      if (
        saved?.pendingPost &&
        detail.type === 'outbound' &&
        detail.status === 'pending' &&
        canPostRole
      ) {
        setPendingPost(saved.pendingPost);
      } else {
        setPendingPost(null);
        if (saved?.pendingPost) {
          clearReceiptRetryField(storage, user.id, detail.id, 'pendingPost');
        }
      }
    },
    [user, canOperate, canPostRole],
  );

  // Cancel any in-flight getReceipt and clear stale context notices when warehouse changes.
  useEffect(() => {
    openAbortRef.current?.abort();
    openSeqRef.current += 1;
    setOpening(false);
    setOpenError(null);
    setOtherTypeNotice(null);
    setConfirmingPost(false);
    setPendingCreate((prev) => (prev && prev.warehouseId !== selectedWarehouseId ? null : prev));
    setCreateConflict((prev) =>
      prev && prev.request.warehouseId !== selectedWarehouseId ? null : prev,
    );
    setCreateError(null);
  }, [selectedWarehouseId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      openAbortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const openReceiptById = useCallback(
    async (rawId: string, options: { silentNotice?: string } = {}) => {
      if (!token || workspaceBusy) return;
      const id = rawId.trim();
      setOpenError(null);
      setOtherTypeNotice(null);

      if (!isValidIdentifier(id)) {
        closeActiveReceipt();
        setOpenError({
          status: 400,
          message:
            'Mã phiếu không hợp lệ. Chỉ dùng 1–64 ký tự gồm chữ Latin không dấu, chữ số, dấu "-" hoặc "_".',
        });
        return;
      }

      openAbortRef.current?.abort();
      const controller = new AbortController();
      openAbortRef.current = controller;
      const seq = ++openSeqRef.current;
      const requestedWarehouse = selectedWarehouseId;

      setOpening(true);

      try {
        const detail = await htmartApi.getReceipt(token, id, controller.signal, handleUnauthorized);
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          seq !== openSeqRef.current ||
          activeWarehouseRef.current !== requestedWarehouse
        ) {
          return;
        }

        if (detail.type !== 'outbound') {
          closeActiveReceipt();
          setOtherTypeNotice({
            id: detail.id,
            warehouseId: detail.warehouseId,
            type: detail.type,
          });
          return;
        }

        resetActiveWorkflowErrors();
        setReceipt(detail);
        initialAutoOpenedRef.current = detail.id;
        setOpenIdInput(detail.id);
        setCreateConflict(null);
        setPendingCreate(null);
        setCreateError(null);
        setCreateExistingId(null);
        replaceOutboundReceiptQuery(detail.id);
        syncPersistedRetries(detail);

        if (options.silentNotice) {
          setSubmitNotice(options.silentNotice);
        }
      } catch (error) {
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          isAbortError(error) ||
          seq !== openSeqRef.current
        ) {
          return;
        }
        const status = error instanceof ApiError ? error.status : 0;
        closeActiveReceipt();
        setOpenError({ status, message: formatApiError(error, 'receipt') });
      } finally {
        if (mountedRef.current && !controller.signal.aborted && seq === openSeqRef.current) {
          setOpening(false);
        }
      }
    },
    [
      token,
      workspaceBusy,
      selectedWarehouseId,
      handleUnauthorized,
      closeActiveReceipt,
      resetActiveWorkflowErrors,
      syncPersistedRetries,
    ],
  );

  // Auto-open receipt when arriving with ?id=... (including after page reload + re-login).
  useEffect(() => {
    const trimmed = initialReceiptId.trim();
    if (!trimmed || !token || !selectedWarehouseId || workspaceBusy) return;
    if (initialAutoOpenedRef.current === trimmed) return;
    initialAutoOpenedRef.current = trimmed;
    setOpenIdInput(trimmed);
    void openReceiptById(trimmed);
  }, [initialReceiptId, token, selectedWarehouseId, workspaceBusy, openReceiptById]);

  const refreshActiveReceipt = useCallback(async () => {
    if (!receipt || !token) return null;
    openAbortRef.current?.abort();
    const controller = new AbortController();
    openAbortRef.current = controller;
    const seq = ++openSeqRef.current;
    const expectedId = receipt.id;

    setOpening(true);
    setOpenError(null);
    try {
      const fresh = await htmartApi.getReceipt(token, expectedId, controller.signal, handleUnauthorized);
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        seq !== openSeqRef.current ||
        activeReceiptIdRef.current !== expectedId
      ) {
        return null;
      }
      if (fresh.type !== 'outbound') {
        setReceipt(null);
        setOtherTypeNotice({ id: fresh.id, warehouseId: fresh.warehouseId, type: fresh.type });
        return null;
      }
      setReceipt(fresh);
      syncPersistedRetries(fresh);
      return fresh;
    } catch (error) {
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        isAbortError(error) ||
        seq !== openSeqRef.current
      ) {
        return null;
      }
      const status = error instanceof ApiError ? error.status : 0;
      setOpenError({ status, message: formatApiError(error, 'receipt') });
      return null;
    } finally {
      if (mountedRef.current && !controller.signal.aborted && seq === openSeqRef.current) {
        setOpening(false);
      }
    }
  }, [receipt, token, handleUnauthorized, syncPersistedRetries]);

  // =========================================================================
  // Create Outbound Receipt + Lost-Response Verification via matchesOutboundReceipt
  // =========================================================================

  function addDraftLine() {
    lineKeySeqRef.current += 1;
    setCreateLines((prev) => [
      ...prev,
      { rowKey: `line-${lineKeySeqRef.current}`, sku: '', itemIdsText: '' },
    ]);
    if (createError) setCreateError(null);
  }

  function removeDraftLine(rowKey: string) {
    setCreateLines((prev) => (prev.length > 1 ? prev.filter((row) => row.rowKey !== rowKey) : prev));
    if (createError) setCreateError(null);
  }

  function updateDraftLine(rowKey: string, field: 'sku' | 'itemIdsText' | 'quantityText', value: string) {
    setCreateLines((prev) =>
      prev.map((row) => (row.rowKey === rowKey ? { ...row, [field]: value } : row)),
    );
    if (createError) setCreateError(null);
  }

  function startNewReceiptForm() {
    if (workspaceBusy) return;
    openAbortRef.current?.abort();
    openSeqRef.current += 1;
    closeActiveReceipt();
    setOpenError(null);
    setOtherTypeNotice(null);
    setCreateId(generateBatchId('PX'));
    setCreateLines([{ rowKey: `line-${++lineKeySeqRef.current}`, sku: '', itemIdsText: '' }]);
    setCreateError(null);
    setCreateExistingId(null);
    setPendingCreate(null);
    setCreateConflict(null);
    initialAutoOpenedRef.current = null;
  }

  const verifyCreatedReceipt = useCallback(
    async (request: CreateOutboundReceiptRequest) => {
      if (!token) return;
      setCheckingCreate(true);
      setCreateError(null);
      setCreateConflict(null);

      try {
        const found = await htmartApi.getReceipt(token, request.id, undefined, handleUnauthorized);
        if (!mountedRef.current) return;
        if (matchesOutboundReceipt(found, request)) {
          setPendingCreate(null);
          setCreateConflict(null);
          setCreateExistingId(null);
          setReceipt(found);
          initialAutoOpenedRef.current = found.id;
          setOpenIdInput(found.id);
          replaceOutboundReceiptQuery(found.id);
          syncPersistedRetries(found);
          setScanSuccess(
            `Đã xác nhận phiếu xuất ${found.id} trên máy chủ khớp đúng kho nguồn, danh sách SKU và toàn bộ mã cá thể đã yêu cầu.`,
          );
          window.requestAnimationFrame(() => barcodeInputRef.current?.focus());
        } else {
          setPendingCreate(null);
          setCreateConflict({
            request,
            existing: found,
            reason: explainOutboundReceiptMismatch(found, request),
          });
        }
      } catch (error) {
        if (!mountedRef.current) return;
        if (error instanceof ApiError && error.code === 'RECEIPT_NOT_FOUND') {
          setCreateError(
            `Phiếu xuất ${request.id} chưa tồn tại trên máy chủ. Bạn có thể bấm "Gửi lại tạo phiếu" với nguyên mã phiếu và danh sách cá thể ban đầu.`,
          );
        } else {
          setCreateError(formatApiError(error, 'receipt'));
        }
      } finally {
        if (mountedRef.current) setCheckingCreate(false);
      }
    },
    [token, handleUnauthorized, syncPersistedRetries],
  );

  async function submitCreatePayload(payload: CreateOutboundReceiptRequest) {
    if (!token) return;
    setCreating(true);
    setCreateError(null);
    setCreateExistingId(null);
    setCreateConflict(null);

    try {
      const created = await htmartApi.createOutboundReceipt(token, payload, handleUnauthorized);
      if (!mountedRef.current) return;
      setPendingCreate(null);
      setReceipt(created);
      initialAutoOpenedRef.current = created.id;
      setOpenIdInput(created.id);
      resetActiveWorkflowErrors();
      setPendingScan(null);
      setPendingPost(null);
      replaceOutboundReceiptQuery(created.id);
      window.requestAnimationFrame(() => barcodeInputRef.current?.focus());
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRetryableApiError(error)) {
        setPendingCreate(payload);
        setCreateError(
          `Mất kết nối hoặc chưa nhận được phản hồi khi tạo phiếu xuất ${payload.id}. Dữ liệu đã nhập được giữ nguyên — hãy kiểm tra lại theo mã phiếu trước khi tạo mới.`,
        );
      } else if (error instanceof ApiError && error.code === 'RECEIPT_IN_USE') {
        if (pendingCreate && pendingCreate.id === payload.id) {
          await verifyCreatedReceipt(payload);
        } else {
          setCreateExistingId(payload.id);
          setCreateError(formatApiError(error, 'receipt'));
        }
      } else {
        setPendingCreate(null);
        const baseMessage = formatApiError(error, 'receipt');
        const itemDetail = extractReceiptItemErrorDetail(error);
        if (itemDetail) {
          const skuSuffix = itemDetail.sku ? ` (SKU ${itemDetail.sku})` : '';
          setCreateError(`${baseMessage} Mã cá thể liên quan: ${itemDetail.id}${skuSuffix}.`);
        } else {
          setCreateError(baseMessage);
        }
      }
    } finally {
      if (mountedRef.current) setCreating(false);
    }
  }

  async function handleCreateSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (workspaceBusy) return;

    if (pendingCreate) {
      await submitCreatePayload(pendingCreate);
      return;
    }

    const validated = validateCreateOutboundReceiptInput({
      id: createId,
      warehouseId: selectedWarehouseId,
      lines: createLines,
    });
    if (!validated.ok) {
      setCreateError(validated.error);
      return;
    }

    await submitCreatePayload(validated.payload);
  }

  // =========================================================================
  // Serialized Item-Barcode Scanning + Persisted Idempotent Queue & Retry
  // =========================================================================

  const persistScanWork = useCallback(
    (receiptId: string, warehouseId: string) => {
      if (!user) return;
      const storage = getBrowserSessionStorage();
      const existing = readReceiptRetryState(storage, user.id, receiptId);
      writeReceiptRetryState(storage, {
        version: 1,
        actorId: user.id,
        receiptId,
        warehouseId,
        pendingScan: inFlightScanRef.current ?? undefined,
        queuedScans: scanQueueRef.current,
        ...(existing?.pendingPost ? { pendingPost: existing.pendingPost } : {}),
      });
    },
    [user],
  );

  const drainScanQueue = useCallback(
    async (receiptId: string, warehouseId: string) => {
      if (
        scanProcessingRef.current ||
        inFlightScanRef.current ||
        !scanQueueRef.current.length ||
        !token
      ) {
        return;
      }
      scanProcessingRef.current = true;
      setScanBusy(true);
      let needsRefresh = false;
      let refreshAfterConflict = false;
      const stillOnReceipt = () =>
        mountedRef.current &&
        activeReceiptIdRef.current === receiptId &&
        activeWarehouseRef.current === warehouseId;

      try {
        while (stillOnReceipt()) {
          if (scanQueueRef.current.length === 0 || refreshAfterConflict) {
            if (!needsRefresh && !refreshAfterConflict) break;
            needsRefresh = false;
            try {
              const fresh = await htmartApi.getReceipt(token, receiptId, undefined, handleUnauthorized);
              if (!stillOnReceipt() || fresh.type !== 'outbound') break;
              setReceipt(fresh);
              if (fresh.status !== 'draft') {
                syncPersistedRetries(fresh);
                break;
              }
            } catch {
              // A failed detail refresh leaves any confirmed scan results intact.
            }
            if (refreshAfterConflict) break;
            // Scans may have joined the queue while the detail request was running.
            continue;
          }

          const current = scanQueueRef.current.shift()!;
          setQueuedScanCount(scanQueueRef.current.length);
          setScanError(null);
          inFlightScanRef.current = current;
          persistScanWork(receiptId, warehouseId);

          try {
            const result = await htmartApi.scanReceiptBarcode(
              token,
              receiptId,
              current,
              handleUnauthorized,
            );
            if (!mountedRef.current) return;
            inFlightScanRef.current = null;
            persistScanWork(receiptId, warehouseId);

            if (!stillOnReceipt()) break;

            needsRefresh = true;
            const prevLine = activeReceiptRef.current?.lines.find((line) => line.sku === result.sku);
            const isRepeatedItemScan = Boolean(prevLine && result.scanned === prevLine.scanned);

            setReceipt((prev) => {
              if (!prev || prev.id !== receiptId) return prev;
              return {
                ...prev,
                lines: prev.lines.map((line) => {
                  if (line.sku !== result.sku) return line;
                  const nextMissing = line.missingItems
                    ? line.missingItems.filter((item) => item.barcode !== current.barcode)
                    : line.missingItems;
                  return {
                    ...line,
                    expected: result.expected,
                    scanned: Math.max(line.scanned, result.scanned),
                    ...(nextMissing !== undefined ? { missingItems: nextMissing } : {}),
                  };
                }),
              };
            });

            setIncompleteLines((prev) =>
              prev
                .map((line) => {
                  if (line.sku !== result.sku) return line;
                  const nextMissing = line.missingItems
                    ? line.missingItems.filter((item) => item.barcode !== current.barcode)
                    : line.missingItems;
                  return {
                    ...line,
                    expected: result.expected,
                    scanned: Math.max(line.scanned, result.scanned),
                    ...(nextMissing !== undefined ? { missingItems: nextMissing } : {}),
                  };
                })
                .filter((line) => line.scanned < line.expected),
            );

            if (isRepeatedItemScan) {
              setScanSuccess(
                `Đã nhận lại kết quả cho mã ${current.barcode} (SKU ${result.sku}) (${formatNumberVi(result.scanned)}/${formatNumberVi(result.expected)}).`,
              );
            } else {
              setScanSuccess(
                `Đã ghi nhận mã ${current.barcode} → SKU ${result.sku} (${formatNumberVi(result.scanned)}/${formatNumberVi(result.expected)}).`,
              );
            }
          } catch (error) {
            if (!mountedRef.current) return;
            if (isRetryableApiError(error)) {
              if (stillOnReceipt()) {
                setPendingScan({ receiptId, warehouseId, request: current });
                setScanSuccess(null);
              }
              break;
            }

            inFlightScanRef.current = null;
            persistScanWork(receiptId, warehouseId);
            setScanSuccess(null);
            const message = formatApiError(error, 'receipt');
            setRejectedScans((previous) => [...previous, { ...current, message }]);

            if (error instanceof ApiError) {
              if (error.status === 401 || error.status === 403) break;
              if (error.status === 409) refreshAfterConflict = true;
            }
          }
        }
      } finally {
        if (mountedRef.current) {
          setQueuedScanCount(scanQueueRef.current.length);
          scanProcessingRef.current = false;
          setScanBusy(false);
          window.requestAnimationFrame(() => {
            if (barcodeInputRef.current && !barcodeInputRef.current.disabled) {
              barcodeInputRef.current.focus();
            }
          });
        } else {
          scanProcessingRef.current = false;
        }
      }
    },
    [token, handleUnauthorized, persistScanWork, syncPersistedRetries],
  );

  function handleScanSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!receipt || !canOperateCurrent || receipt.status !== 'draft' || scanInputLocked) {
      return;
    }

    // Preserve leading zeros and exact string; strip only trailing scanner CR/LF.
    const barcode = barcodeInput.replace(/[\r\n]+$/g, '');
    if (!barcode) {
      setScanError('Vui lòng nhập hoặc quét mã vạch.');
      barcodeInputRef.current?.focus();
      return;
    }

    setBarcodeInput('');
    setScanError(null);
    const request: ScanReceiptBarcodeRequest = {
      requestId: generateRequestId('QUET'),
      barcode,
    };
    scanQueueRef.current.push(request);
    setQueuedScanCount(scanQueueRef.current.length);
    persistScanWork(receipt.id, receipt.warehouseId);
    void drainScanQueue(receipt.id, receipt.warehouseId);
  }

  async function handleRetryPendingScan() {
    if (
      !token ||
      !receipt ||
      !pendingScan ||
      workspaceBusy ||
      !canOperateCurrent ||
      receipt.status !== 'draft' ||
      pendingScan.receiptId !== receipt.id ||
      pendingScan.warehouseId !== receipt.warehouseId
    ) {
      return;
    }
    const { receiptId, warehouseId, request } = pendingScan;
    setRetryingScan(true);
    setScanError(null);
    setScanSuccess(null);

    try {
      await htmartApi.scanReceiptBarcode(token, receiptId, request, handleUnauthorized);
      if (!mountedRef.current) return;
      // Always reload full receipt after retrying a lost-response scan to get authoritative
      // scanned counts and lines[].missingItems before continuing the queued scans.
      try {
        const fresh = await htmartApi.getReceipt(token, receiptId, undefined, handleUnauthorized);
        if (!mountedRef.current) return;
        inFlightScanRef.current = null;
        persistScanWork(receiptId, warehouseId);
        setPendingScan(null);
        setReceipt(fresh);
        if (fresh.status === 'draft') {
          void drainScanQueue(receiptId, warehouseId);
        } else {
          syncPersistedRetries(fresh);
        }
        setScanSuccess(
          `Đã xác nhận lại lượt quét mã ${request.barcode} và tải lại tiến độ mới nhất từ máy chủ.`,
        );
      } catch (reloadError) {
        if (!mountedRef.current) return;
        setScanError(
          `Máy chủ đã nhận lượt quét ${request.requestId}. Hãy thử lại để tải tiến độ mới nhất trước khi tiếp tục hàng đợi. ${formatApiError(reloadError, 'receipt')}`,
        );
      }
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRetryableApiError(error)) {
        setScanError(
          `Vẫn chưa nhận được phản hồi cho lượt quét mã ${request.barcode}. Giữ nguyên mã yêu cầu để thử lại an toàn.`,
        );
      } else {
        inFlightScanRef.current = null;
        persistScanWork(receiptId, warehouseId);
        setPendingScan(null);
        const message = formatApiError(error, 'receipt');
        setRejectedScans((previous) => [...previous, { ...request, message }]);
        if (error instanceof ApiError && error.status === 409) {
          void refreshActiveReceipt();
        }
      }
    } finally {
      if (mountedRef.current) {
        setRetryingScan(false);
        window.requestAnimationFrame(() => {
          if (barcodeInputRef.current && !barcodeInputRef.current.disabled) {
            barcodeInputRef.current.focus();
          }
        });
      }
    }
  }

  // =========================================================================
  // Submit Receipt (draft -> pending)
  // =========================================================================

  async function handleSubmitReceipt() {
    if (!token || !receipt || !canOperateCurrent || receipt.status !== 'draft') return;
    if (workspaceBusy || pendingScan || queuedScanCount > 0) return;

    setSubmitting(true);
    setSubmitError(null);
    setSubmitNotice(null);
    setSubmitUncertain(false);
    setIncompleteLines([]);

    try {
      const updated = await htmartApi.submitReceipt(token, receipt.id, handleUnauthorized);
      if (!mountedRef.current) return;
      setReceipt(updated);
      syncPersistedRetries(updated);
      setSubmitNotice(
        `Phiếu xuất ${updated.id} đã chuyển sang trạng thái Chờ duyệt. Quản lý kho có thể mở theo mã phiếu để xác nhận chốt xuất.`,
      );
    } catch (error) {
      if (!mountedRef.current) return;
      if (error instanceof ApiError && error.code === 'RECEIPT_INCOMPLETE') {
        const missing = extractIncompleteOutboundLines(error);
        setIncompleteLines(missing);
        if (missing.length > 0) {
          const map = new Map(missing.map((line) => [line.sku, line]));
          setReceipt((prev) =>
            prev
              ? {
                  ...prev,
                  lines: prev.lines.map((line) => {
                    const updatedLine = map.get(line.sku);
                    return updatedLine
                      ? {
                          ...line,
                          expected: updatedLine.expected,
                          scanned: updatedLine.scanned,
                          ...(updatedLine.missingItems
                            ? { missingItems: updatedLine.missingItems }
                            : {}),
                        }
                      : line;
                  }),
                }
              : prev,
          );
        }
        setSubmitError(formatApiError(error, 'receipt'));
      } else if (isRetryableApiError(error)) {
        setSubmitUncertain(true);
        setSubmitError(
          `Mất phản hồi khi gửi duyệt phiếu xuất ${receipt.id}. Đang tải lại phiếu để xác định trạng thái trên máy chủ…`,
        );
        try {
          const fresh = await htmartApi.getReceipt(token, receipt.id, undefined, handleUnauthorized);
          if (!mountedRef.current) return;
          setReceipt(fresh);
          syncPersistedRetries(fresh);
          setSubmitUncertain(false);
          if (fresh.status === 'pending') {
            setSubmitError(null);
            setSubmitNotice(
              `Đã xác nhận phiếu xuất ${fresh.id} đã chuyển sang trạng thái Chờ duyệt trên máy chủ.`,
            );
          } else if (fresh.status === 'draft') {
            setSubmitError(
              `Phiếu xuất ${fresh.id} vẫn đang ở trạng thái Nháp trên máy chủ. Bạn có thể bấm "Gửi duyệt" lại.`,
            );
          } else {
            setSubmitError(null);
          }
        } catch (reloadError) {
          if (!mountedRef.current) return;
          setSubmitError(
            `Chưa xác định được trạng thái sau khi gửi duyệt: ${formatApiError(reloadError, 'receipt')}`,
          );
        }
      } else {
        setSubmitError(formatApiError(error, 'receipt'));
        if (error instanceof ApiError && error.status === 409) {
          void refreshActiveReceipt();
        }
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }

  // =========================================================================
  // Post Outbound Receipt (pending -> posted) with Persisted Lock & Conflict Handling
  // =========================================================================

  const persistPendingPost = useCallback(
    (receiptId: string, warehouseId: string, postReq: PostReceiptRequest) => {
      if (!user) return;
      const storage = getBrowserSessionStorage();
      const existing = readReceiptRetryState(storage, user.id, receiptId);
      writeReceiptRetryState(storage, {
        version: 1,
        actorId: user.id,
        receiptId,
        warehouseId,
        ...(existing?.pendingScan ? { pendingScan: existing.pendingScan } : {}),
        ...(existing?.queuedScans?.length ? { queuedScans: existing.queuedScans } : {}),
        pendingPost: postReq,
      });
    },
    [user],
  );

  const clearPersistedPendingPost = useCallback(
    (receiptId: string) => {
      if (!user) return;
      clearReceiptRetryField(getBrowserSessionStorage(), user.id, receiptId, 'pendingPost');
    },
    [user],
  );

  const verifyPostStatus = useCallback(
    async (
      targetReceiptId: string,
      lockedRequestId: string,
      options: { preserveErrorMessage?: string } = {},
    ) => {
      if (!token) return;
      setCheckingPost(true);
      try {
        const fresh = await htmartApi.getReceipt(token, targetReceiptId, undefined, handleUnauthorized);
        if (!mountedRef.current) return;
        setReceipt(fresh);
        if (fresh.status === 'posted') {
          clearPersistedPendingPost(targetReceiptId);
          setPendingPost(null);
          setConfirmingPost(false);
          setPostConflictItem(null);
          setPostError(null);
          setPostNotice(`Đã xác nhận phiếu xuất ${fresh.id} ở trạng thái Đã chốt trên máy chủ.`);
        } else if (fresh.status === 'pending') {
          if (options.preserveErrorMessage) {
            setPostError(options.preserveErrorMessage);
          } else {
            setPostError(
              `Phiếu xuất ${fresh.id} vẫn đang ở trạng thái Chờ duyệt trên máy chủ. Hãy bấm "Thử lại chốt phiếu" để gửi lại cùng mã yêu cầu ${lockedRequestId}.`,
            );
          }
        } else {
          clearPersistedPendingPost(targetReceiptId);
          setPendingPost(null);
          setConfirmingPost(false);
          setPostError(
            options.preserveErrorMessage ??
              `Phiếu xuất ${fresh.id} đã chuyển sang trạng thái ${RECEIPT_STATUS_META[fresh.status].label}.`,
          );
        }
      } catch (reloadError) {
        if (!mountedRef.current) return;
        setPostError(
          options.preserveErrorMessage
            ? `${options.preserveErrorMessage} (Chưa thể tải lại trạng thái phiếu: ${formatApiError(reloadError, 'receipt')})`
            : `Chưa xác nhận được trạng thái chốt phiếu (mã yêu cầu đang giữ: ${lockedRequestId}): ${formatApiError(reloadError, 'receipt')}`,
        );
      } finally {
        if (mountedRef.current) setCheckingPost(false);
      }
    },
    [token, handleUnauthorized, clearPersistedPendingPost],
  );

  async function executePostReceipt() {
    if (!token || !receipt || !canPostCurrent || workspaceBusy) return;

    const attempt: PostReceiptRequest = pendingPost ?? { requestId: generateRequestId('CHOT') };
    setPendingPost(attempt);
    persistPendingPost(receipt.id, receipt.warehouseId, attempt);

    setPosting(true);
    setPostError(null);
    setPostNotice(null);
    setPostConflictItem(null);

    try {
      const updated = await htmartApi.postReceipt(token, receipt.id, attempt, handleUnauthorized);
      if (!mountedRef.current) return;
      if (updated.status === 'posted') {
        clearPersistedPendingPost(receipt.id);
        setPendingPost(null);
        setConfirmingPost(false);
        setPostConflictItem(null);
        setReceipt(updated);
        const postedQty = summarizeReceiptProgress(updated.lines).totalScanned;
        setPostNotice(
          `Đã chốt phiếu xuất ${updated.id} tại kho nguồn ${updated.warehouseId} (đã trừ ${formatNumberVi(postedQty)} đơn vị khỏi tồn kho).`,
        );
      } else {
        setReceipt(updated);
        await verifyPostStatus(receipt.id, attempt.requestId);
      }
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRetryableApiError(error)) {
        setPostError(
          `Chưa nhận được phản hồi chốt phiếu xuất. Đang tải lại phiếu để xác nhận trạng thái trên máy chủ…`,
        );
        await verifyPostStatus(receipt.id, attempt.requestId);
      } else if (error instanceof ApiError && error.code === 'ITEM_NOT_AT_WAREHOUSE') {
        const message = formatApiError(error, 'receipt');
        const conflictDetail = extractReceiptItemErrorDetail(error);
        clearPersistedPendingPost(receipt.id);
        setPendingPost(null);
        setConfirmingPost(false);
        setPostConflictItem(conflictDetail);
        setPostError(message);
        await verifyPostStatus(receipt.id, attempt.requestId, { preserveErrorMessage: message });
      } else {
        const message = formatApiError(error, 'receipt');
        setPostError(message);
        if (error instanceof ApiError && (error.status === 403 || error.status === 422)) {
          clearPersistedPendingPost(receipt.id);
          setPendingPost(null);
          setConfirmingPost(false);
          if (error.status === 422) {
            await verifyPostStatus(receipt.id, attempt.requestId, { preserveErrorMessage: message });
          }
        } else if (error instanceof ApiError && error.status === 409) {
          clearPersistedPendingPost(receipt.id);
          setPendingPost(null);
          setConfirmingPost(false);
          await verifyPostStatus(receipt.id, attempt.requestId, { preserveErrorMessage: message });
        }
      }
    } finally {
      if (mountedRef.current) setPosting(false);
    }
  }

  // =========================================================================
  // Clipboard Copy Helper
  // =========================================================================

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

  const content = (
    <div className="section-stack">
      <div className="page-header">
        <div className="page-title-group">
          <div className="page-title-row">
            <h1 className="page-title">Phiếu xuất kho</h1>
            {selectedWarehouseId ? (
              <span className="status-pill info">
                <span>Kho nguồn:</span>
                <span className="code-text">{selectedWarehouseId}</span>
              </span>
            ) : null}
          </div>
          <p className="page-subtitle">
            {canOperate ? 'Lập phiếu, quét hàng xuất rồi gửi duyệt.' : 'Nhập mã phiếu để xem hàng đã xuất.'}
          </p>
        </div>

        <div className="page-actions">
          {receipt ? (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void refreshActiveReceipt()}
                disabled={workspaceBusy}
              >
                <IconRefresh size={15} />
                <span>Làm mới phiếu</span>
              </button>
              {canOperate ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={startNewReceiptForm}
                  disabled={workspaceBusy}
                >
                  <IconPlus size={15} />
                  <span>Lập phiếu xuất mới</span>
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {/* Thanh mở nhanh phiếu theo mã */}
      <section className="command-bar" aria-label="Mở theo mã phiếu">
        <form
          className="command-bar-form"
          onSubmit={(event) => {
            event.preventDefault();
            void openReceiptById(openIdInput);
          }}
          noValidate
        >
          <label htmlFor="open-outbound-receipt-id" className="command-bar-label">
            Mở theo mã phiếu
          </label>
          <div className="input-wrap command-bar-input-wrap">
            <span className="input-leading-icon">
              <IconSearch size={15} />
            </span>
            <input
              id="open-outbound-receipt-id"
              type="text"
              className="input input-sm has-leading-icon code-text"
              placeholder="Nhập mã phiếu xuất (ví dụ: PX-01)…"
              value={openIdInput}
              onChange={(event) => {
                setOpenIdInput(event.target.value);
                if (openError) setOpenError(null);
              }}
              maxLength={64}
              autoComplete="off"
              spellCheck={false}
              disabled={workspaceBusy}
            />
          </div>
          <button
            type="submit"
            className={canOperate ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm'}
            disabled={workspaceBusy || !openIdInput.trim()}
          >
            {opening ? (
              <>
                <span className="spinner spinner-sm" aria-hidden="true" />
                Đang mở…
              </>
            ) : (
              'Mở phiếu'
            )}
          </button>
        </form>

        {openError ? (
          <div className="alert alert-error" role="alert">
            {openError.status === 403 ? (
              <IconShieldAlert size={18} className="alert-icon" />
            ) : (
              <IconAlertCircle size={17} className="alert-icon" />
            )}
            <div className="alert-body">
              <p className="alert-title">
                {openError.status === 403
                  ? 'Giới hạn quyền truy cập phiếu kho'
                  : 'Không thể mở phiếu theo mã'}
              </p>
              <p className="alert-text">{openError.message}</p>
            </div>
          </div>
        ) : null}

        {otherTypeNotice ? (
          <div className="alert alert-warning" role="alert">
            <IconWarningTriangle size={17} className="alert-icon" />
            <div className="alert-body">
              <p className="alert-title">Chứng từ không phải phiếu xuất kho</p>
              <p className="alert-text">
                Mã <strong className="code-text code-wrap">{otherTypeNotice.id}</strong> (kho{' '}
                <span className="code-text">{otherTypeNotice.warehouseId}</span>) là{' '}
                <strong>{describeReceiptType(otherTypeNotice.type)}</strong>. Màn hình này chỉ hỗ
                trợ phiếu xuất kho.
              </p>
              <div className="alert-actions">
                <Link
                  href={
                    otherTypeNotice.type === 'transfer'
                      ? `/transfer-receipts?id=${encodeURIComponent(otherTypeNotice.id)}`
                      : `/receipts?id=${encodeURIComponent(otherTypeNotice.id)}`
                  }
                  className="btn btn-secondary btn-sm"
                >
                  {otherTypeNotice.type === 'transfer'
                    ? 'Mở tại màn Phiếu điều chuyển'
                    : 'Mở tại màn Phiếu nhập kho'}
                </Link>
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {opening && !receipt ? (
        <section className="surface" aria-label="Đang tải phiếu xuất">
          <div className="loading-box" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            <span>Đang tải thông tin phiếu xuất từ máy chủ…</span>
          </div>
        </section>
      ) : null}

      {!selectedWarehouseId ? (
        <div className="surface">
          <div className="empty-state">
            <div className="empty-icon">
              <IconOutboundReceipt size={20} />
            </div>
            <h2 className="empty-title">Chưa có kho được cấp quyền</h2>
            <p className="empty-desc">
              Danh sách kho từ máy chủ đang trống nên không thể lập hoặc thao tác phiếu xuất kho.
            </p>
          </div>
        </div>
      ) : null}

      {/* Khu vực Lập phiếu xuất (chỉ khi chưa mở phiếu và có quyền thao tác) */}
      {selectedWarehouseId && !receipt && !opening && canOperate ? (
        <section className="surface" aria-label="Lập phiếu xuất">
          <div className="card-section-header">
            <div>
              <h2 className="card-section-title">Lập phiếu xuất (nháp)</h2>
              <p className="card-section-subtitle">
                Mỗi SKU dùng một dòng. Chọn danh sách mã cá thể hoặc nhập số lượng hàng chưa gắn cá thể.
              </p>
            </div>
            <span className="status-pill info">
              <span>Kho nguồn:</span>
              <span className="code-text">{selectedWarehouseId}</span>
            </span>
          </div>

          <form className="surface-padded section-stack" onSubmit={handleCreateSubmit} noValidate>
            <div className="field-group" style={{ maxWidth: '420px' }}>
              <label htmlFor="create-outbound-receipt-id" className="field-label">
                Mã phiếu xuất
              </label>
              <input
                id="create-outbound-receipt-id"
                type="text"
                className="input code-text"
                value={createId}
                onChange={(event) => {
                  setCreateId(event.target.value);
                  if (createError) setCreateError(null);
                  if (createExistingId) setCreateExistingId(null);
                }}
                disabled={creating || checkingCreate || Boolean(pendingCreate)}
                placeholder="Ví dụ: PX-01"
                maxLength={64}
                autoComplete="off"
                spellCheck={false}
                required
              />
              <p className="field-hint">
                1–64 ký tự gồm chữ Latin không dấu, chữ số, dấu <code>-</code> hoặc <code>_</code>.
              </p>
            </div>

            <div className="field-group">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                  flexWrap: 'wrap',
                }}
              >
                <span className="field-label">
                  Danh sách dòng SKU ({formatNumberVi(createLines.length)} dòng ·{' '}
                  <span className="tabular">{formatNumberVi(draftSummary.totalItems)}</span> đơn vị)
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={addDraftLine}
                  disabled={creating || checkingCreate || Boolean(pendingCreate)}
                >
                  <IconPlus size={14} />
                  <span>Thêm mặt hàng</span>
                </button>
              </div>

              <div className="receipt-lines-editor">
                {createLines.map((line, index) => {
                  const lineCount = draftSummary.perRow[index] ?? 0;
                  return (
                    <div key={line.rowKey} className="outbound-line-card">
                      <div className="outbound-line-header">
                        <div className="field-group">
                          <label htmlFor={`create-outbound-sku-${line.rowKey}`} className="field-label">
                            Mã hàng (SKU) · dòng {index + 1}
                          </label>
                          <input
                            id={`create-outbound-sku-${line.rowKey}`}
                            type="text"
                            className="input input-sm code-text"
                            value={line.sku}
                            onChange={(event) => updateDraftLine(line.rowKey, 'sku', event.target.value)}
                            disabled={creating || checkingCreate || Boolean(pendingCreate)}
                            placeholder="Ví dụ: SP-001"
                            maxLength={64}
                            autoComplete="off"
                            spellCheck={false}
                            required
                          />
                        </div>

                        <div
                          className="outbound-qty-badge tabular"
                          aria-live="polite"
                          aria-label={`Số lượng dòng ${index + 1}`}
                        >
                          <span>Số lượng:</span>
                          <strong>{formatNumberVi(lineCount)}</strong>
                          <span>đơn vị</span>
                        </div>

                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => removeDraftLine(line.rowKey)}
                          disabled={
                            createLines.length <= 1 ||
                            creating ||
                            checkingCreate ||
                            Boolean(pendingCreate)
                          }
                          aria-label={`Xóa dòng ${index + 1}`}
                        >
                          <IconTrash size={15} />
                          <span>Xóa</span>
                        </button>
                      </div>

                      <label className="field-group">
                        <span className="field-label">Quản lý dòng hàng</span>
                        <select className="input" value={line.quantityText === undefined ? 'items' : 'quantity'}
                          disabled={creating || checkingCreate || Boolean(pendingCreate)} onChange={event => {
                            const bulk = event.target.value === 'quantity';
                            setCreateLines(rows => rows.map(row => row.rowKey === line.rowKey
                              ? { ...row, itemIdsText: '', quantityText: bulk ? '' : undefined } : row));
                            setCreateError(null);
                          }}>
                          <option value="items">Theo mã cá thể</option>
                          <option value="quantity">Theo số lượng</option>
                        </select>
                      </label>
                      {line.quantityText !== undefined ? (
                        <label className="field-group">
                          <span className="field-label">Số lượng chưa gắn cá thể</span>
                          <input className="input" inputMode="numeric" type="text" pattern="[0-9]+" required
                            disabled={creating || checkingCreate || Boolean(pendingCreate)} value={line.quantityText}
                            onChange={event => updateDraftLine(line.rowKey, 'quantityText', event.target.value)} />
                        </label>
                      ) : (
                      <div className="field-group">
                        <label htmlFor={`create-outbound-items-${line.rowKey}`} className="field-label">
                          Danh sách mã cá thể dòng {index + 1} (mỗi mã một dòng)
                        </label>
                        <textarea
                          id={`create-outbound-items-${line.rowKey}`}
                          className="textarea code-text"
                          rows={3}
                          value={line.itemIdsText}
                          onChange={(event) =>
                            updateDraftLine(line.rowKey, 'itemIdsText', event.target.value)
                          }
                          disabled={creating || checkingCreate || Boolean(pendingCreate)}
                          placeholder={'Nhập hoặc dán danh sách mã cá thể, mỗi mã một dòng\nVí dụ:\nCA-THE-A\n000001'}
                          autoComplete="off"
                          spellCheck={false}
                          required
                        />
                        <p className="field-hint">
                          Giữ nguyên số 0 đầu của mã cá thể. Mỗi mã cá thể chỉ xuất hiện một lần trên toàn bộ phiếu xuất.
                        </p>
                      </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {createConflict ? (
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-title">
                    Xung đột mã phiếu xuất{' '}
                    <span className="code-text code-wrap">{createConflict.request.id}</span>
                  </p>
                  <p className="alert-text">
                    Mã phiếu này đã tồn tại trên máy chủ nhưng không khớp với phiếu bạn vừa gửi (
                    {createConflict.reason}). Hệ thống không tự động tiếp tục để tránh nhầm chứng từ hoặc nhầm cá thể xuất.
                  </p>
                  <div className="alert-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setCreateConflict(null);
                        setCreateId(generateBatchId('PX'));
                      }}
                    >
                      Đổi mã phiếu mới
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        const existingId = createConflict.existing.id;
                        setCreateConflict(null);
                        void openReceiptById(existingId);
                      }}
                    >
                      Mở phiếu hiện có để đối chiếu
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {createError ? (
              <div
                className={`alert ${pendingCreate ? 'alert-warning' : 'alert-error'}`}
                role="alert"
              >
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-text">{createError}</p>
                  {pendingCreate ? (
                    <div className="alert-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void verifyCreatedReceipt(pendingCreate)}
                        disabled={workspaceBusy}
                      >
                        {checkingCreate
                          ? 'Đang kiểm tra…'
                          : `Kiểm tra lại phiếu ${pendingCreate.id}`}
                      </button>
                      <button
                        type="submit"
                        className="btn btn-secondary btn-sm"
                        disabled={creating || checkingCreate}
                      >
                        {creating ? 'Đang gửi lại…' : 'Gửi lại tạo phiếu'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setPendingCreate(null);
                          setCreateError(null);
                        }}
                        disabled={creating || checkingCreate}
                      >
                        Chỉnh lại biểu mẫu
                      </button>
                    </div>
                  ) : createExistingId ? (
                    <div className="alert-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => void openReceiptById(createExistingId)}
                      >
                        Mở phiếu {createExistingId} để đối chiếu
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {!pendingCreate ? (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: '10px',
                  flexWrap: 'wrap',
                }}
              >
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={creating || checkingCreate}
                >
                  {creating ? (
                    <>
                      <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                      Đang tạo phiếu xuất…
                    </>
                  ) : (
                    <>
                      <IconOutboundReceipt size={15} />
                      <span>Tạo phiếu xuất nháp</span>
                    </>
                  )}
                </button>
              </div>
            ) : null}
          </form>
        </section>
      ) : null}

      {/* Hướng dẫn gọn cho tài khoản chỉ xem khi chưa mở phiếu */}
      {selectedWarehouseId && !receipt && !opening && !canOperate ? (
        <section className="surface">
          <div className="empty-state">
            <div className="empty-icon">
              <IconOutboundReceipt size={20} />
            </div>
            <h2 className="empty-title">Nhập mã phiếu xuất để xem chi tiết</h2>
            <p className="empty-desc">
              Tài khoản chỉ xem có thể mở và đối chiếu tiến độ quét cá thể của các phiếu xuất kho thuộc{' '}
              <span className="code-text">{selectedWarehouseId}</span> qua ô &ldquo;Mở theo mã phiếu&rdquo; ở trên.
            </p>
          </div>
        </section>
      ) : null}

      {/* =====================================================================
          Chi tiết phiếu xuất kho đang mở
          ===================================================================== */}
      {receipt && progress ? (
        <div className="section-stack">
          {/* Chặn thao tác nếu kho nguồn khác kho đang chọn */}
          {!isSameWarehouse ? (
            <div className="alert alert-warning" role="alert">
              <IconWarningTriangle size={18} className="alert-icon" />
              <div className="alert-body">
                <p className="alert-title">
                  Phiếu thuộc kho nguồn {receipt.warehouseId}, khác kho đang chọn ({selectedWarehouseId})
                </p>
                <p className="alert-text">
                  Toàn bộ thao tác quét mã vạch cá thể, gửi duyệt và chốt xuất đã bị chặn để tránh thao tác nhầm kho.
                  {isPermittedWarehouse
                    ? ` Hãy chuyển bộ chọn kho sang ${receipt.warehouseId} nếu bạn muốn tiếp tục xử lý phiếu này.`
                    : ''}
                </p>
                {isPermittedWarehouse ? (
                  <div className="alert-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => selectWarehouse(receipt.warehouseId)}
                      disabled={workspaceBusy}
                    >
                      Chuyển sang kho {receipt.warehouseId}
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Đầu phiếu thống nhất + dải chỉ số tiến độ */}
          <section className="doc-band" aria-label={`Thông tin phiếu xuất ${receipt.id}`}>
            <div className="doc-band-top">
              <div style={{ minWidth: 0, flex: '1 1 280px' }}>
                <div className="page-title-row">
                  <h2 className="doc-band-title">
                    Phiếu xuất <span className="code-text code-wrap">{receipt.id}</span>
                  </h2>
                  <ReceiptStatusBadge status={receipt.status} />
                  <span className="status-pill info">
                    <span>Kho nguồn:</span>
                    <span className="code-text">{receipt.warehouseId}</span>
                  </span>
                </div>
                <p className="doc-band-subtitle">
                  {receipt.status === 'draft'
                    ? 'Quét đủ từng dòng hàng rồi gửi quản lý duyệt chốt xuất.'
                    : receipt.status === 'pending'
                      ? 'Đang chờ quản lý kho kiểm tra và chốt xuất trừ tồn kho nguồn.'
                      : receipt.status === 'posted'
                        ? 'Phiếu xuất đã chốt ghi sổ trừ tồn kho (chỉ đọc).'
                        : receipt.status === 'cancelled'
                          ? 'Phiếu xuất đã hủy (chỉ đọc, số dư không thay đổi).'
                          : 'Phiếu xuất đã đảo bút toán (chỉ đọc).'}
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

            <div className="kpi-strip" aria-label="Tiến độ quét hàng của phiếu xuất">
              <div className="kpi-cell">
                <span className="kpi-label">Dòng SKU</span>
                <span className="kpi-value">{formatNumberVi(receipt.lines.length)}</span>
              </div>
              <div className="kpi-cell">
                <span className="kpi-label">Cần xuất</span>
                <span className="kpi-value">{formatNumberVi(progress.totalExpected)}</span>
              </div>
              <div className="kpi-cell">
                <span className="kpi-label">Đã quét</span>
                <span className={`kpi-value${progress.isComplete ? ' success' : ' accent'}`}>
                  {formatNumberVi(progress.totalScanned)}
                </span>
              </div>
              <div className="kpi-cell">
                <span className="kpi-label">Còn thiếu</span>
                <span className={`kpi-value${progress.totalMissing > 0 ? ' danger' : ' success'}`}>
                  {formatNumberVi(progress.totalMissing)}
                </span>
              </div>
            </div>

            <div className="doc-progress-bar" aria-hidden="true">
              <div
                className={`doc-progress-bar-fill${progress.isComplete ? ' complete' : ''}`}
                style={{
                  width: `${
                    progress.totalExpected > 0
                      ? Math.min(100, Math.round((progress.totalScanned / progress.totalExpected) * 100))
                      : 0
                  }%`,
                }}
              />
            </div>

            {receipt.correction ? (
              <div
                className="approval-meta-bar"
                style={{ borderTop: '1px solid var(--border-hairline)' }}
              >
                <div className="meta-item">
                  <span className="meta-label">Người thực hiện</span>
                  <span className="meta-value code-text">{receipt.correction.actorId}</span>
                </div>
                <div className="meta-item">
                  <span className="meta-label">Thời điểm</span>
                  <span className="meta-value tabular">{formatDateTimeVi(receipt.correction.at)}</span>
                </div>
                <div className="meta-item">
                  <span className="meta-label">Lý do</span>
                  <span className="meta-value">{receipt.correction.reason}</span>
                </div>
                <div className="meta-item">
                  <span className="meta-label">Mã yêu cầu</span>
                  <span className="meta-value code-text code-wrap">{receipt.correction.requestId}</span>
                </div>
              </div>
            ) : null}
          </section>

          {/* Bàn làm việc 2 cột trên desktop: trái là quét & bảng tiến độ, phải là bước tiếp theo & cá thể thiếu */}
          <div className={`workbench-grid${receipt.status !== 'draft' ? ' aside-first-mobile' : ''}`}>
            <div className="workbench-main">
              {/* Khu vực quét mã vạch cá thể (chỉ khi draft và được quyền thao tác trong đúng kho) */}
              {receipt.status === 'draft' && canOperateCurrent ? (
                <section className="scan-station" aria-label="Quét mã vạch xuất kho">
                  <div className="scan-station-head">
                    <h3 className="scan-station-title">
                      <IconBarcode size={17} />
                      <span>Quét mã vạch xuất kho</span>
                    </h3>
                    <span className="status-pill accent tabular">
                      {formatNumberVi(progress.totalScanned)} / {formatNumberVi(progress.totalExpected)} đơn vị
                    </span>
                  </div>
                  <p className="scan-station-hint">
                    Với hàng theo số lượng, quét mã SKU một lần cho mỗi đơn vị. Với hàng theo cá thể, quét tem riêng của từng cá thể.
                  </p>

                  {token && <ReceiptWorkButton key={receipt.id} receiptId={receipt.id} token={token}
                    disabled={workspaceBusy} onUnauthorized={handleUnauthorized} />}
                  {pendingScan ? (
                    <div className="alert alert-warning" role="alert">
                      <IconWarningTriangle size={18} className="alert-icon" />
                      <div className="alert-body">
                        <p className="alert-title">Đang chờ xác nhận lượt quét bị mất phản hồi</p>
                        <p className="alert-text">
                          Mã vạch: <strong className="code-text">{pendingScan.request.barcode}</strong> ·
                          Mã yêu cầu đang khóa:{' '}
                          <strong className="code-text code-wrap">{pendingScan.request.requestId}</strong>.
                          {queuedScanCount > 0
                            ? ` Còn ${formatNumberVi(queuedScanCount)} lượt đã lưu, sẽ gửi sau khi xác nhận lượt này.`
                            : null}
                        </p>
                        {scanError ? <p className="alert-text">{scanError}</p> : null}
                        <div className="alert-actions">
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => void handleRetryPendingScan()}
                            disabled={workspaceBusy}
                          >
                            {retryingScan ? (
                              <>
                                <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                                Đang thử lại &amp; đối chiếu…
                              </>
                            ) : (
                              'Thử lại lượt quét (cùng mã yêu cầu)'
                            )}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => void refreshActiveReceipt()}
                            disabled={workspaceBusy}
                          >
                            <IconRefresh size={14} />
                            <span>Tải lại phiếu</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {!pendingScan && !scanBusy && queuedScanCount > 0 ? (
                    <div className="alert alert-warning" role="status">
                      <IconInfo size={17} className="alert-icon" />
                      <div className="alert-body">
                        <p className="alert-text">
                          Còn {formatNumberVi(queuedScanCount)} lượt quét đang chờ gửi.
                        </p>
                        <div className="alert-actions">
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => void drainScanQueue(receipt.id, receipt.warehouseId)}
                            disabled={workspaceBusy}
                          >
                            Gửi tiếp lượt quét
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  <form className="receipt-scan-form" onSubmit={handleScanSubmit} noValidate>
                    <div className="field-group receipt-scan-field">
                      <label htmlFor="outbound-barcode-input" className="field-label">
                        Mã vạch SKU hoặc cá thể
                      </label>
                      <div className="input-wrap">
                        <span className="input-leading-icon">
                          <IconBarcode size={16} />
                        </span>
                        <input
                          ref={barcodeInputRef}
                          id="outbound-barcode-input"
                          type="text"
                          className="input scan-input-prominent has-leading-icon code-text"
                          placeholder="Quét hoặc nhập mã vạch (ví dụ: 000101) rồi nhấn Enter…"
                          value={barcodeInput}
                          onChange={(event) => {
                            setBarcodeInput(event.target.value);
                            if (scanError && !pendingScan) setScanError(null);
                          }}
                          disabled={scanInputLocked}
                          autoComplete="off"
                          autoCapitalize="none"
                          spellCheck={false}
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      style={{ minHeight: '44px' }}
                      disabled={scanInputLocked || !barcodeInput}
                    >
                      <IconBarcode size={15} />
                      <span>Ghi nhận quét</span>
                    </button>
                  </form>

                  {scanBusy ? (
                    <div
                      role="status"
                      aria-live="polite"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        fontSize: '13px',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <span className="spinner spinner-sm" aria-hidden="true" />
                      <span>
                        Đang ghi nhận lượt quét tuần tự
                        {queuedScanCount > 0
                          ? ` (còn ${formatNumberVi(queuedScanCount)} lượt trong hàng đợi)`
                          : ''}
                        …
                      </span>
                    </div>
                  ) : null}

                  {scanError && !pendingScan ? (
                    <div className="alert alert-error" role="alert" aria-live="assertive">
                      <IconAlertCircle size={17} className="alert-icon" />
                      <div className="alert-body">
                        <p className="alert-text">{scanError}</p>
                      </div>
                    </div>
                  ) : null}

                  {scanSuccess ? (
                    <div className="alert alert-success" role="status" aria-live="polite">
                      <IconCheckCircle size={17} className="alert-icon" />
                      <div className="alert-body">
                        <p className="alert-text">{scanSuccess}</p>
                      </div>
                    </div>
                  ) : null}
                </section>
              ) : null}

              {rejectedScans.length > 0 ? (
                <div className="alert alert-error" role="alert" aria-label="Lượt quét bị từ chối">
                  <IconAlertCircle size={17} className="alert-icon" />
                  <div className="alert-body">
                    <p className="alert-title">Lượt quét bị từ chối ({formatNumberVi(rejectedScans.length)})</p>
                    <ul className="alert-text" style={{ marginBlock: '6px 0', paddingInlineStart: '1.25rem' }}>
                      {rejectedScans.map(({ requestId, barcode, message }) => (
                        <li key={requestId}>
                          <strong className="code-text code-wrap">{barcode}</strong> — <span>{message}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="alert-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={workspaceBusy}
                        onClick={() => setRejectedScans([])}
                      >
                        Đã đối chiếu lỗi quét
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Bảng chi tiết các dòng SKU & cá thể trên phiếu xuất */}
              <section className="surface" aria-label={`Danh sách dòng hàng của phiếu xuất ${receipt.id}`}>
            <div className="card-section-header">
              <div>
                <h3 className="card-section-title">Tiến độ theo từng SKU</h3>
                <p className="card-section-subtitle tabular">
                  {formatNumberVi(receipt.lines.length)} dòng SKU · Đã quét{' '}
                  <strong style={{ fontWeight: 600 }}>{formatNumberVi(progress.totalScanned)}</strong>{' '}
                  /{' '}
                  <strong style={{ fontWeight: 600 }}>{formatNumberVi(progress.totalExpected)}</strong>{' '}
                  cá thể
                </p>
              </div>
            </div>

            <div className="table-scroll desktop-table">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Mã SKU</th>
                    <th scope="col" className="num">
                      Cần xuất
                    </th>
                    <th scope="col" className="num">
                      Đã quét
                    </th>
                    <th scope="col" className="num">
                      Còn thiếu
                    </th>
                    <th scope="col">Tiến độ</th>
                    <th scope="col">Cá thể trên phiếu &amp; còn thiếu</th>
                    {receipt.status === 'posted' ? (
                      <th scope="col" style={{ textAlign: 'right' }}>
                        Sao chép mã hàng
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {receipt.lines.map((line) => {
                    const missingCount = Math.max(0, line.expected - line.scanned);
                    const pct =
                      line.expected > 0
                        ? Math.min(100, Math.round((line.scanned / line.expected) * 100))
                        : 0;
                    const flaggedIncomplete = incompleteBySku.has(line.sku) && missingCount > 0;
                    const isLineComplete = line.scanned >= line.expected;
                    const missingMap = new Map(
                      (line.missingItems ?? []).map((item) => [item.id, item]),
                    );
                    const itemIds = line.itemIds ?? [];
                    const hasConflictItem = Boolean(
                      postConflictItem && itemIds.includes(postConflictItem.id),
                    );

                    return (
                      <tr
                        key={line.sku}
                        className={
                          flaggedIncomplete || hasConflictItem ? 'receipt-line-incomplete' : undefined
                        }
                      >
                        <td className="code-text code-wrap" style={{ fontWeight: 600, minWidth: '124px' }}>
                          {line.sku}
                        </td>
                        <td className="num">{formatNumberVi(line.expected)}</td>
                        <td className="num" style={{ fontWeight: 600 }}>
                          {formatNumberVi(line.scanned)}
                        </td>
                        <td
                          className="num"
                          style={
                            flaggedIncomplete
                              ? { color: 'var(--danger-text)', fontWeight: 600 }
                              : undefined
                          }
                        >
                          {formatNumberVi(missingCount)}
                        </td>
                        <td style={{ minWidth: '116px' }}>
                          {isLineComplete ? (
                            <span className="status-pill approved">
                              <IconCheckCircle size={13} />
                              <span>Đủ số lượng</span>
                            </span>
                          ) : flaggedIncomplete ? (
                            <span className="status-pill error">
                              <IconAlertCircle size={13} />
                              <span>Thiếu {formatNumberVi(missingCount)}</span>
                            </span>
                          ) : (
                            <span className="status-pill neutral">
                              <IconClock size={13} />
                              <span>
                                {formatNumberVi(line.scanned)}/{formatNumberVi(line.expected)}
                              </span>
                            </span>
                          )}
                          <div className="receipt-progress-track" aria-hidden="true">
                            <div
                              className={`receipt-progress-fill${isLineComplete ? ' complete' : ''}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </td>
                        <td style={{ minWidth: '176px' }}>
                          {itemIds.length > 0 ? (
                            <div className="item-chip-list">
                              {itemIds.map((itemId) => {
                                const missingInfo = missingMap.get(itemId);
                                const isConflict = postConflictItem?.id === itemId;
                                const chipClass = isConflict
                                  ? 'conflict'
                                  : missingInfo
                                    ? 'missing'
                                    : 'scanned';
                                return (
                                  <span key={itemId} className={`item-chip ${chipClass}`}>
                                    {isConflict ? (
                                      <IconAlertCircle size={12} />
                                    ) : missingInfo ? (
                                      <IconClock size={12} />
                                    ) : (
                                      <IconCheckCircle size={12} />
                                    )}
                                    <span className="code-text">{itemId}</span>
                                    {isConflict ? (
                                      <span className="item-chip-meta">· không ở kho nguồn</span>
                                    ) : missingInfo ? (
                                      <span className="item-chip-meta code-text">
                                        · thiếu ({missingInfo.barcode})
                                      </span>
                                    ) : (
                                      <span className="item-chip-meta">· đã quét</span>
                                    )}
                                  </span>
                                );
                              })}
                            </div>
                          ) : (
                            <span style={{ color: 'var(--text-muted)', fontSize: '13px' }}>—</span>
                          )}
                        </td>
                        {receipt.status === 'posted' ? (
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <button
                              type="button"
                              className={`copy-inline-btn${copiedKey === `sku-${line.sku}` ? ' copied' : ''}`}
                              onClick={() => void copyValue(`sku-${line.sku}`, line.sku)}
                            >
                              {copiedKey === `sku-${line.sku}` ? (
                                <IconCheckCircle size={13} />
                              ) : (
                                <IconCopy size={13} />
                              )}
                              <span>
                                {copiedKey === `sku-${line.sku}` ? 'Đã chép' : 'Sao chép SKU'}
                              </span>
                            </button>
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="mobile-card-list" role="list" aria-label="Danh sách SKU trên phiếu xuất">
              {receipt.lines.map((line) => {
                const missingCount = Math.max(0, line.expected - line.scanned);
                const pct =
                  line.expected > 0
                    ? Math.min(100, Math.round((line.scanned / line.expected) * 100))
                    : 0;
                const flaggedIncomplete = incompleteBySku.has(line.sku) && missingCount > 0;
                const isLineComplete = line.scanned >= line.expected;
                const missingMap = new Map(
                  (line.missingItems ?? []).map((item) => [item.id, item]),
                );
                const itemIds = line.itemIds ?? [];
                const hasConflictItem = Boolean(
                  postConflictItem && itemIds.includes(postConflictItem.id),
                );

                return (
                  <article
                    key={line.sku}
                    role="listitem"
                    className={`mobile-card${flaggedIncomplete || hasConflictItem ? ' row-error' : ''}`}
                  >
                    <div className="mobile-card-top">
                      <span className="code-text code-wrap" style={{ fontWeight: 600, fontSize: '15px' }}>
                        SKU {line.sku}
                      </span>
                      {isLineComplete ? (
                        <span className="status-pill approved">
                          <IconCheckCircle size={13} />
                          <span>Đủ số lượng</span>
                        </span>
                      ) : flaggedIncomplete ? (
                        <span className="status-pill error">
                          <IconAlertCircle size={13} />
                          <span>Thiếu {formatNumberVi(missingCount)}</span>
                        </span>
                      ) : (
                        <span className="status-pill neutral">
                          <IconClock size={13} />
                          <span>
                            {formatNumberVi(line.scanned)}/{formatNumberVi(line.expected)}
                          </span>
                        </span>
                      )}
                    </div>

                    <div className="report-mobile-grid">
                      <div className="report-mobile-stat">
                        <span className="report-mobile-stat-label">Cần xuất</span>
                        <span className="report-mobile-stat-value num">
                          {formatNumberVi(line.expected)}
                        </span>
                      </div>
                      <div className="report-mobile-stat">
                        <span className="report-mobile-stat-label">Đã quét</span>
                        <span className="report-mobile-stat-value num" style={{ fontWeight: 600 }}>
                          {formatNumberVi(line.scanned)}
                        </span>
                      </div>
                      <div className="report-mobile-stat" style={{ gridColumn: '1 / -1' }}>
                        <span className="report-mobile-stat-label">Còn thiếu</span>
                        <span
                          className={`report-mobile-stat-value num${flaggedIncomplete ? ' report-adj-negative' : ''}`}
                        >
                          {formatNumberVi(missingCount)}
                        </span>
                      </div>
                    </div>

                    <div className="receipt-progress-track" aria-hidden="true">
                      <div
                        className={`receipt-progress-fill${isLineComplete ? ' complete' : ''}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>

                    {itemIds.length > 0 ? (
                      <div className="mobile-kv">
                        <span className="mobile-kv-label">Cá thể trên phiếu</span>
                        <div className="item-chip-list">
                          {itemIds.map((itemId) => {
                            const missingInfo = missingMap.get(itemId);
                            const isConflict = postConflictItem?.id === itemId;
                            const chipClass = isConflict
                              ? 'conflict'
                              : missingInfo
                                ? 'missing'
                                : 'scanned';
                            return (
                              <span key={itemId} className={`item-chip ${chipClass}`}>
                                {isConflict ? (
                                  <IconAlertCircle size={12} />
                                ) : missingInfo ? (
                                  <IconClock size={12} />
                                ) : (
                                  <IconCheckCircle size={12} />
                                )}
                                <span className="code-text">{itemId}</span>
                                {isConflict ? (
                                  <span className="item-chip-meta">· xung đột</span>
                                ) : missingInfo ? (
                                  <span className="item-chip-meta code-text">
                                    · thiếu ({missingInfo.barcode})
                                  </span>
                                ) : (
                                  <span className="item-chip-meta">· đã quét</span>
                                )}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                    {receipt.status === 'posted' ? (
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className={`copy-inline-btn${copiedKey === `sku-${line.sku}` ? ' copied' : ''}`}
                          onClick={() => void copyValue(`sku-${line.sku}`, line.sku)}
                        >
                          {copiedKey === `sku-${line.sku}` ? (
                            <IconCheckCircle size={13} />
                          ) : (
                            <IconCopy size={13} />
                          )}
                          <span>
                            {copiedKey === `sku-${line.sku}` ? 'Đã chép SKU' : 'Sao chép SKU'}
                          </span>
                        </button>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          </section>
            </div>

            <aside className="workbench-aside" aria-label="Bước tiếp theo và danh sách cá thể cần xử lý">
              {/* Khu vực Gửi duyệt (draft -> pending) */}
              {receipt.status === 'draft' && canOperateCurrent ? (
                <section className="surface approval-panel" aria-label="Gửi duyệt phiếu xuất">
                  <div className="section-stack" style={{ gap: '10px' }}>
                    <h3 className="card-section-title">Bước tiếp theo</h3>
                    <div className="approval-summary-text">
                      {progress.isComplete ? (
                        <>
                          <strong style={{ fontWeight: 600 }}>
                            Đã quét đủ toàn bộ {formatNumberVi(progress.totalExpected)} đơn vị.
                          </strong>{' '}
                          Sẵn sàng gửi quản lý kho chốt xuất ghi sổ.
                        </>
                      ) : (
                        <>
                          Đã quét{' '}
                          <strong className="tabular" style={{ fontWeight: 600 }}>
                            {formatNumberVi(progress.totalScanned)}
                          </strong>{' '}
                          /{' '}
                          <strong className="tabular" style={{ fontWeight: 600 }}>
                            {formatNumberVi(progress.totalExpected)}
                          </strong>{' '}
                          đơn vị (còn thiếu{' '}
                          <strong className="tabular" style={{ fontWeight: 600 }}>
                            {formatNumberVi(progress.totalMissing)}
                          </strong>
                          ).
                        </>
                      )}
                    </div>

                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void handleSubmitReceipt()}
                      disabled={workspaceBusy || Boolean(pendingScan) || queuedScanCount > 0}
                    >
                      {submitting ? (
                        <>
                          <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                          Đang gửi duyệt…
                        </>
                      ) : (
                        <>
                          <IconCheckCircle size={15} />
                          <span>Gửi duyệt</span>
                        </>
                      )}
                    </button>
                  </div>

                  {submitError ? (
                    <div
                      className={`alert ${submitUncertain ? 'alert-warning' : 'alert-error'}`}
                      role="alert"
                    >
                      {submitUncertain ? (
                        <IconWarningTriangle size={17} className="alert-icon" />
                      ) : (
                        <IconAlertCircle size={17} className="alert-icon" />
                      )}
                      <div className="alert-body">
                        <p className="alert-text">{submitError}</p>
                        {incompleteLines.length > 0 ? (
                          <ul style={{ margin: '8px 0 0', paddingLeft: '18px', fontSize: '13px' }}>
                            {incompleteLines.map((line) => (
                              <li key={line.sku}>
                                SKU <strong className="code-text">{line.sku}</strong>: đã quét{' '}
                                <strong className="tabular">{formatNumberVi(line.scanned)}</strong> /{' '}
                                <strong className="tabular">{formatNumberVi(line.expected)}</strong>{' '}
                                (thiếu{' '}
                                <strong className="tabular">
                                  {formatNumberVi(Math.max(0, line.expected - line.scanned))}
                                </strong>
                                )
                                {line.missingItems?.length ? (
                                  <>
                                    {' — cá thể thiếu: '}
                                    {line.missingItems.map((m, i) => (
                                      <React.Fragment key={m.id}>
                                        {i > 0 ? ', ' : ''}
                                        <span className="code-text" style={{ fontWeight: 600 }}>
                                          {m.id}
                                        </span>{' '}
                                        (<span className="code-text">{m.barcode}</span>)
                                      </React.Fragment>
                                    ))}
                                  </>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {submitUncertain ? (
                          <div className="alert-actions">
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => void refreshActiveReceipt()}
                              disabled={workspaceBusy}
                            >
                              Tải lại trạng thái phiếu
                            </button>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </section>
              ) : null}

              {/* Danh sách cá thể còn thiếu cần quét (cấu trúc rõ từng dòng, không vỡ chữ) */}
              {totalMissingItems.length > 0 ? (
                <section className="surface" aria-label="Danh sách cá thể còn thiếu trên phiếu">
                  <div className="card-section-header">
                    <div>
                      <h3 className="card-section-title">
                        Cá thể còn thiếu ({formatNumberVi(totalMissingItems.length)})
                      </h3>
                      <p className="card-section-subtitle">
                        Quét đúng mã vạch từng cá thể bên dưới.
                      </p>
                    </div>
                  </div>
                  <div className="surface-padded">
                    <div className="missing-item-list">
                      {totalMissingItems.map((item) => (
                        <div key={`${item.sku}:${item.id}`} className="missing-item-row">
                          <span className="missing-item-id code-text">
                            <IconWarningTriangle size={14} />
                            <span>{item.id}</span>
                          </span>
                          <div className="missing-item-codes">
                            <span className="missing-barcode-tag code-text">
                              <IconBarcode size={13} />
                              <span>{item.barcode}</span>
                            </span>
                            <span className="code-text" style={{ opacity: 0.85 }}>
                              {item.sku}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>
              ) : null}

              {/* Thông báo gửi duyệt thành công */}
              {submitNotice && receipt.status === 'pending' ? (
                <div className="alert alert-success" role="status" aria-live="polite">
                  <IconCheckCircle size={17} className="alert-icon" />
                  <div className="alert-body">
                    <p className="alert-text">{submitNotice}</p>
                  </div>
                </div>
              ) : null}

              {/* Khu vực Chốt phiếu xuất (pending -> posted) */}
              {receipt.status === 'pending' && isSameWarehouse && isPermittedWarehouse ? (
                canPostCurrent ? (
                  <section className="surface approval-panel" aria-label="Chốt phiếu xuất kho">
                    <div className="section-stack" style={{ gap: '10px' }}>
                      <h3 className="card-section-title">Chốt phiếu xuất kho</h3>
                      <div className="approval-summary-text">
                        Kho nguồn: <strong className="code-text">{receipt.warehouseId}</strong> · Số
                        lượng sẽ trừ:{' '}
                        <strong className="tabular" style={{ fontWeight: 600 }}>
                          {formatNumberVi(progress.totalScanned)}
                        </strong>{' '}
                        đơn vị ({formatNumberVi(receipt.lines.length)} SKU).
                      </div>

                      {!confirmingPost && !pendingPost ? (
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => setConfirmingPost(true)}
                          disabled={workspaceBusy}
                        >
                          <IconCheckCircle size={15} />
                          <span>Chốt phiếu</span>
                        </button>
                      ) : null}
                    </div>

                    {confirmingPost && !pendingPost ? (
                      <div
                        className="alert alert-info"
                        role="region"
                        aria-label="Xác nhận chốt phiếu xuất kho"
                      >
                        <IconInfo size={17} className="alert-icon" />
                        <div className="alert-body">
                          <p className="alert-title">Xác nhận chốt phiếu xuất kho</p>
                          <p className="alert-text">
                            Mã phiếu: <strong className="code-text code-wrap">{receipt.id}</strong> ·
                            Kho nguồn: <strong className="code-text">{receipt.warehouseId}</strong> ·
                            Số lượng sẽ trừ:{' '}
                            <strong className="tabular">
                              {formatNumberVi(progress.totalScanned)}
                            </strong>{' '}
                            đơn vị. Sau khi chốt, số dư tồn tại kho nguồn sẽ giảm tương ứng và phiếu
                            chuyển sang chỉ đọc.
                          </p>
                          <div className="alert-actions">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => void executePostReceipt()}
                              disabled={workspaceBusy}
                            >
                              {posting ? (
                                <>
                                  <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                                  Đang chốt phiếu…
                                </>
                              ) : (
                                'Xác nhận chốt phiếu'
                              )}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => setConfirmingPost(false)}
                              disabled={workspaceBusy}
                            >
                              Hủy
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : null}

                    {pendingPost ? (
                      <div className="alert alert-warning" role="alert">
                        <IconWarningTriangle size={18} className="alert-icon" />
                        <div className="alert-body">
                          <p className="alert-title">Đang chờ xác nhận kết quả chốt phiếu xuất</p>
                          <p className="alert-text">
                            Mã phiếu: <strong className="code-text code-wrap">{receipt.id}</strong> ·
                            Kho nguồn: <strong className="code-text">{receipt.warehouseId}</strong> ·
                            Số lượng sẽ trừ:{' '}
                            <strong className="tabular">
                              {formatNumberVi(progress.totalScanned)}
                            </strong>{' '}
                            · Mã yêu cầu đang khóa:{' '}
                            <strong className="code-text code-wrap">{pendingPost.requestId}</strong>.
                          </p>
                          {postError ? (
                            <p className="alert-text" style={{ marginTop: '6px' }}>
                              {postError}
                            </p>
                          ) : null}
                          <div className="alert-actions">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => void executePostReceipt()}
                              disabled={workspaceBusy}
                            >
                              {posting ? (
                                <>
                                  <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                                  Đang gửi lại chốt phiếu…
                                </>
                              ) : (
                                'Thử lại chốt phiếu (cùng mã yêu cầu)'
                              )}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => void verifyPostStatus(receipt.id, pendingPost.requestId)}
                              disabled={workspaceBusy}
                            >
                              {checkingPost ? 'Đang kiểm tra…' : 'Tải lại trạng thái phiếu'}
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : postError ? (
                      <div className="alert alert-error" role="alert">
                        <IconAlertCircle size={17} className="alert-icon" />
                        <div className="alert-body">
                          {postConflictItem ? (
                            <p className="alert-title">
                              Xung đột vị trí cá thể khi chốt phiếu ({postConflictItem.code})
                            </p>
                          ) : null}
                          <p className="alert-text">{postError}</p>
                          {postConflictItem ? (
                            <p className="alert-text" style={{ marginTop: '6px' }}>
                              Cá thể xung đột:{' '}
                              <strong className="code-text code-wrap">{postConflictItem.id}</strong> ·
                              Kho nguồn yêu cầu:{' '}
                              <strong className="code-text">
                                {postConflictItem.warehouseId ?? receipt.warehouseId}
                              </strong>
                              . Phiếu vẫn giữ nguyên trạng thái{' '}
                              <strong>{RECEIPT_STATUS_META[receipt.status].label}</strong> trên máy chủ.
                            </p>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </section>
                ) : (
                  <div className="alert alert-info" role="status">
                    <IconInfo size={17} className="alert-icon" />
                    <div className="alert-body">
                      <p className="alert-title">Đang chờ quản lý kho chốt xuất</p>
                      <p className="alert-text">
                        Phiếu xuất <strong className="code-text code-wrap">{receipt.id}</strong> đang ở
                        trạng thái <strong>Chờ duyệt</strong>. Tài khoản{' '}
                        <span className="code-text">{user?.id}</span> không có quyền chốt ghi sổ — quản
                        lý kho cần mở mã phiếu này để xác nhận chốt xuất.
                      </p>
                    </div>
                  </div>
                )
              ) : null}

              {/* Liên kết đối chiếu sau khi Đã chốt */}
              {receipt.status === 'posted' ? (
                <section className="surface approval-panel" aria-label="Đối chiếu sau khi chốt phiếu xuất">
                  <div className="section-stack" style={{ gap: '10px' }}>
                    <div>
                      <h3 className="card-section-title">Đối chiếu tồn kho &amp; báo cáo nhập – xuất – tồn</h3>
                      <p className="card-section-subtitle">
                        Kiểm tra bút toán trừ tồn của phiếu{' '}
                        <strong className="code-text code-wrap">{receipt.id}</strong> tại kho nguồn{' '}
                        <span className="code-text">{receipt.warehouseId}</span>.
                      </p>
                    </div>

                    {postNotice ? (
                      <div className="alert alert-success" role="status" aria-live="polite">
                        <IconCheckCircle size={17} className="alert-icon" />
                        <div className="alert-body">
                          <p className="alert-text">{postNotice}</p>
                        </div>
                      </div>
                    ) : null}

                    <div className="section-stack" style={{ gap: '8px' }}>
                      <Link
                        href={`/stock?warehouse=${encodeURIComponent(receipt.warehouseId)}`}
                        className="btn btn-primary btn-sm"
                      >
                        <IconLayers size={15} />
                        <span>Mở Tồn kho ({receipt.warehouseId})</span>
                      </Link>
                      <Link
                        href={`/reports/stock-movements?warehouse=${encodeURIComponent(receipt.warehouseId)}`}
                        className="btn btn-secondary btn-sm"
                      >
                        <IconReport size={15} />
                        <span>Mở Báo cáo nhập – xuất – tồn ({receipt.warehouseId})</span>
                      </Link>
                      <button
                        type="button"
                        className={`copy-inline-btn${copiedKey === 'posted-receipt-id' ? ' copied' : ''}`}
                        onClick={() => void copyValue('posted-receipt-id', receipt.id)}
                      >
                        {copiedKey === 'posted-receipt-id' ? (
                          <IconCheckCircle size={14} />
                        ) : (
                          <IconCopy size={14} />
                        )}
                        <span>
                          {copiedKey === 'posted-receipt-id'
                            ? 'Đã sao chép mã phiếu'
                            : `Sao chép mã phiếu (${receipt.id})`}
                        </span>
                      </button>
                    </div>
                  </div>
                </section>
              ) : null}
            </aside>
          </div>
        </div>
      ) : null}
    </div>
  );

  return <AppShell warehousePickerDisabled={workspaceBusy}>{content}</AppShell>;
}

function OutboundReceiptsWorkspace() {
  const searchParams = useSearchParams();
  const initialId = searchParams.get('id') ?? '';
  const { isAuthenticated } = useSession();

  if (isAuthenticated) return <OutboundReceiptsContent initialReceiptId={initialId} />;
  return (
    <AppShell
      loginTargetHint={
        initialId
          ? `Đăng nhập để mở phiếu xuất kho ${initialId}.`
          : 'Đăng nhập để lập và xử lý phiếu xuất kho.'
      }
    >
      {null}
    </AppShell>
  );
}

export default function OutboundReceiptsPage() {
  return (
    <Suspense
      fallback={
        <main className="main-container">
          <div className="surface">
            <div className="loading-box" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Đang chuẩn bị màn hình phiếu xuất kho…</span>
            </div>
          </div>
        </main>
      }
    >
      <OutboundReceiptsWorkspace />
    </Suspense>
  );
}
