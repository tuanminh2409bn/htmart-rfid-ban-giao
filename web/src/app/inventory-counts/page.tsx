'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconArrowRight,
  IconBarcode,
  IconCheckCircle,
  IconClipboardCheck,
  IconCopy,
  IconInfo,
  IconLayers,
  IconPlus,
  IconRefresh,
  IconReport,
  IconSearch,
  IconShieldAlert,
  IconTag,
  IconWarningTriangle,
} from '@/components/Icons';
import { InventoryStatusBadge } from '@/components/StatusBadge';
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
  clearInventoryRetryField,
  collectInventoryReconciliationWarehouses,
  getAdjustableInventoryItemIds,
  parseObservationLines,
  readInventoryRetryState,
  validateCreateInventoryCountInput,
  validateInventoryObservationInput,
  validatePostInventoryCountInput,
  writeInventoryRetryState,
} from '@/lib/inventory';
import { canOperateReceipts, canPostReceipts } from '@/lib/receipts';
import type {
  CreateInventoryCountRequest,
  InventoryCountDetail,
  PostInventoryCountRequest,
  RecordInventoryObservationsRequest,
} from '@/lib/types';

type GroupTab = 'discrepancies' | 'missing' | 'extra' | 'misplaced' | 'matched' | 'unknown';
type InputMode = 'quick' | 'batch';
type QuickCodeKind = 'barcode' | 'epc';

function getBrowserSessionStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function replaceInventoryCountQuery(id: string | null) {
  if (typeof window === 'undefined') return;
  const url = id ? `/inventory-counts?id=${encodeURIComponent(id)}` : '/inventory-counts';
  window.history.replaceState(null, '', url);
}

function InventoryCountsContent({ initialCountId }: { initialCountId: string }) {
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

  // Open session by ID state
  const [openIdInput, setOpenIdInput] = useState(initialCountId);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<{ status: number; message: string } | null>(null);

  // Active inventory count session
  const [count, setCount] = useState<InventoryCountDetail | null>(null);

  // Create new session state
  const [createId, setCreateId] = useState(() => generateBatchId('KK'));
  const [creating, setCreating] = useState(false);
  const [checkingCreate, setCheckingCreate] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [pendingCreate, setPendingCreate] = useState<CreateInventoryCountRequest | null>(null);

  // Observation recording state
  const quickInputRef = useRef<HTMLInputElement>(null);
  const [inputMode, setInputMode] = useState<InputMode>('quick');
  const [quickKind, setQuickKind] = useState<QuickCodeKind>('barcode');
  const [quickValue, setQuickValue] = useState('');
  const [batchBarcodesText, setBatchBarcodesText] = useState('');
  const [batchEpcsText, setBatchEpcsText] = useState('');
  const [recordingObs, setRecordingObs] = useState(false);
  const [obsError, setObsError] = useState<string | null>(null);
  const [obsSuccess, setObsSuccess] = useState<string | null>(null);
  const [pendingObservation, setPendingObservation] =
    useState<RecordInventoryObservationsRequest | null>(null);

  // Group filtering & manager adjustment state
  const [activeTab, setActiveTab] = useState<GroupTab>('discrepancies');
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(() => new Set());
  const [postReason, setPostReason] = useState('');
  const [confirmingPost, setConfirmingPost] = useState(false);
  const [posting, setPosting] = useState(false);
  const [checkingPost, setCheckingPost] = useState(false);
  const [postError, setPostError] = useState<{ code: string; status: number; message: string } | null>(
    null,
  );
  const [postNotice, setPostNotice] = useState<string | null>(null);
  const [pendingPost, setPendingPost] = useState<PostInventoryCountRequest | null>(null);

  // Copy feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  // Async guards
  const openAbortRef = useRef<AbortController | null>(null);
  const openSeqRef = useRef(0);
  const activeCountIdRef = useRef<string | null>(null);
  const activeWarehouseRef = useRef<string>(selectedWarehouseId);
  const initialAutoOpenedRef = useRef<string | null>(null);
  const mountedRef = useRef(false);

  const handleUnauthorized = useCallback(() => {
    if (mountedRef.current) clearSession();
  }, [clearSession]);

  activeCountIdRef.current = count?.id ?? null;
  activeWarehouseRef.current = selectedWarehouseId;

  const isSameWarehouse = Boolean(count && count.warehouseId === selectedWarehouseId);
  const isPermittedWarehouse = Boolean(
    count && warehouses.some((warehouse) => warehouse.id === count.warehouseId),
  );
  const isOpenSession = count?.status === 'open';

  const canOperateCurrent = Boolean(
    count && isOpenSession && canOperate && isSameWarehouse && isPermittedWarehouse,
  );
  const canPostCurrent = Boolean(
    count && isOpenSession && canPostRole && isSameWarehouse && isPermittedWarehouse,
  );

  const workspaceBusy =
    opening || creating || checkingCreate || recordingObs || posting || checkingPost;
  const inventoryPostBlocked = workspaceBusy || Boolean(pendingObservation);

  const adjustableItemIds = useMemo(
    () => (count ? getAdjustableInventoryItemIds(count) : new Set<string>()),
    [count],
  );

  const discrepancyRows = useMemo(() => {
    if (!count) return [];
    return [
      ...count.missing.map((itemId) => ({
        itemId,
        kind: 'missing' as const,
        fromWarehouseId: count.warehouseId,
        toWarehouseId: null as string | null,
      })),
      ...count.extra.map((itemId) => ({
        itemId,
        kind: 'extra' as const,
        fromWarehouseId: null as string | null,
        toWarehouseId: count.warehouseId,
      })),
      ...count.misplaced.map((row) => ({
        itemId: row.itemId,
        kind: 'misplaced' as const,
        fromWarehouseId: row.warehouseId,
        toWarehouseId: count.warehouseId,
      })),
    ];
  }, [count]);

  const selectedSortedItemIds = useMemo(
    () => [...selectedItemIds].filter((id) => adjustableItemIds.has(id)).sort(),
    [selectedItemIds, adjustableItemIds],
  );

  const selectedRelatedWarehouses = useMemo(() => {
    if (!count) return [];
    const map = new Map(count.misplaced.map((row) => [row.itemId, row.warehouseId]));
    const set = new Set<string>([count.warehouseId]);
    for (const id of selectedSortedItemIds) {
      const other = map.get(id);
      if (other) set.add(other);
    }
    return Array.from(set).sort();
  }, [count, selectedSortedItemIds]);

  const reconciliationWarehouses = useMemo(
    () => (count ? collectInventoryReconciliationWarehouses(count) : []),
    [count],
  );

  const unknownTotal = count ? count.unknown.barcodes.length + count.unknown.epcs.length : 0;

  const resetActiveWorkflowState = useCallback(() => {
    setQuickValue('');
    setBatchBarcodesText('');
    setBatchEpcsText('');
    setObsError(null);
    setObsSuccess(null);
    setSelectedItemIds(new Set());
    setPostReason('');
    setConfirmingPost(false);
    setPostError(null);
    setPostNotice(null);
    setActiveTab('discrepancies');
  }, []);

  const closeActiveSession = useCallback(() => {
    resetActiveWorkflowState();
    setCount(null);
    setPendingObservation(null);
    setPendingPost(null);
    replaceInventoryCountQuery(null);
  }, [resetActiveWorkflowState]);

  const syncPersistedRetries = useCallback(
    (detail: InventoryCountDetail) => {
      if (!user) return;
      const storage = getBrowserSessionStorage();
      const stored = readInventoryRetryState(storage, user.id, detail.id);
      const saved = stored?.warehouseId === detail.warehouseId ? stored : null;
      const open = detail.status === 'open';

      if (saved?.pendingObservation && open && canOperate) {
        setPendingObservation(saved.pendingObservation);
      } else {
        setPendingObservation(null);
        if (saved?.pendingObservation) {
          clearInventoryRetryField(storage, user.id, detail.id, 'pendingObservation');
        }
      }

      if (saved?.pendingPost && open && canPostRole) {
        setPendingPost(saved.pendingPost);
        setPostReason(saved.pendingPost.reason);
        setSelectedItemIds(new Set(saved.pendingPost.adjustItemIds));
      } else {
        setPendingPost(null);
        if (saved?.pendingPost) {
          clearInventoryRetryField(storage, user.id, detail.id, 'pendingPost');
        }
      }
    },
    [user, canOperate, canPostRole],
  );

  // Prune any selected items that are no longer discrepant after refresh/observations (unless locked for retry)
  useEffect(() => {
    if (!count || pendingPost) return;
    setSelectedItemIds((prev) => {
      const next = new Set([...prev].filter((id) => adjustableItemIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [count, adjustableItemIds, pendingPost]);

  // Abort stale fetches when warehouse switches
  useEffect(() => {
    openAbortRef.current?.abort();
    openSeqRef.current += 1;
    setOpening(false);
    setOpenError(null);
    setConfirmingPost(false);
    setPendingCreate((prev) => (prev && prev.warehouseId !== selectedWarehouseId ? null : prev));
    setCreateError(null);
  }, [selectedWarehouseId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      openAbortRef.current?.abort();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const openSessionById = useCallback(
    async (rawId: string, options: { silentNotice?: string } = {}) => {
      if (!token || workspaceBusy) return;
      const id = rawId.trim();
      setOpenError(null);

      if (!isValidIdentifier(id)) {
        closeActiveSession();
        setOpenError({
          status: 400,
          message:
            'Mã phiên kiểm kê không hợp lệ. Chỉ dùng 1–64 ký tự gồm chữ Latin không dấu, chữ số, dấu "-" hoặc "_".',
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
        const detail = await htmartApi.getInventoryCount(
          token,
          id,
          controller.signal,
          handleUnauthorized,
        );
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          seq !== openSeqRef.current ||
          activeWarehouseRef.current !== requestedWarehouse
        ) {
          return;
        }

        resetActiveWorkflowState();
        setCount(detail);
        initialAutoOpenedRef.current = detail.id;
        setOpenIdInput(detail.id);
        setPendingCreate(null);
        setCreateError(null);
        replaceInventoryCountQuery(detail.id);
        syncPersistedRetries(detail);

        if (options.silentNotice) {
          setObsSuccess(options.silentNotice);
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
        closeActiveSession();
        setOpenError({ status, message: formatApiError(error, 'inventory') });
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
      closeActiveSession,
      resetActiveWorkflowState,
      syncPersistedRetries,
    ],
  );

  // Auto-open session when arriving with ?id=...
  useEffect(() => {
    const trimmed = initialCountId.trim();
    if (!trimmed || !token || !selectedWarehouseId || workspaceBusy) return;
    if (initialAutoOpenedRef.current === trimmed) return;
    initialAutoOpenedRef.current = trimmed;
    setOpenIdInput(trimmed);
    void openSessionById(trimmed);
  }, [initialCountId, token, selectedWarehouseId, workspaceBusy, openSessionById]);

  const refreshActiveSession = useCallback(async () => {
    if (!count || !token) return null;
    openAbortRef.current?.abort();
    const controller = new AbortController();
    openAbortRef.current = controller;
    const seq = ++openSeqRef.current;
    const expectedId = count.id;

    setOpening(true);
    setOpenError(null);
    try {
      const fresh = await htmartApi.getInventoryCount(
        token,
        expectedId,
        controller.signal,
        handleUnauthorized,
      );
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        seq !== openSeqRef.current ||
        activeCountIdRef.current !== expectedId
      ) {
        return null;
      }
      setCount(fresh);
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
      setOpenError({ status, message: formatApiError(error, 'inventory') });
      return null;
    } finally {
      if (mountedRef.current && !controller.signal.aborted && seq === openSeqRef.current) {
        setOpening(false);
      }
    }
  }, [count, token, handleUnauthorized, syncPersistedRetries]);

  // =========================================================================
  // Create New Inventory Count Session
  // =========================================================================

  function startNewSessionForm() {
    if (workspaceBusy) return;
    openAbortRef.current?.abort();
    openSeqRef.current += 1;
    closeActiveSession();
    setOpenError(null);
    setCreateId(generateBatchId('KK'));
    setCreateError(null);
    setPendingCreate(null);
    initialAutoOpenedRef.current = null;
  }

  async function verifyCreatedSession(request: CreateInventoryCountRequest) {
    if (!token) return;
    setCheckingCreate(true);
    setCreateError(null);

    try {
      const found = await htmartApi.getInventoryCount(token, request.id, undefined, handleUnauthorized);
      if (!mountedRef.current) return;
      if (found.warehouseId === request.warehouseId) {
        setPendingCreate(null);
        resetActiveWorkflowState();
        setCount(found);
        initialAutoOpenedRef.current = found.id;
        setOpenIdInput(found.id);
        replaceInventoryCountQuery(found.id);
        syncPersistedRetries(found);
        setObsSuccess(
          `Đã xác nhận phiên kiểm kê ${found.id} tại kho ${found.warehouseId} (chụp tồn ${formatNumberVi(found.expectedCount)} cá thể).`,
        );
        window.requestAnimationFrame(() => quickInputRef.current?.focus());
      } else {
        setPendingCreate(null);
        setCreateError(
          `Mã phiên ${found.id} đã tồn tại ở kho ${found.warehouseId} (khác kho ${request.warehouseId}). Hãy chọn mã phiên khác.`,
        );
      }
    } catch (error) {
      if (!mountedRef.current) return;
      if (error instanceof ApiError && error.code === 'INVENTORY_COUNT_NOT_FOUND') {
        setCreateError(
          `Phiên kiểm kê ${request.id} chưa được ghi nhận trên máy chủ. Bạn có thể bấm "Gửi lại mở phiên" để mở lại an toàn.`,
        );
      } else {
        setCreateError(formatApiError(error, 'inventory'));
      }
    } finally {
      if (mountedRef.current) setCheckingCreate(false);
    }
  }

  async function submitCreateSession(payload: CreateInventoryCountRequest) {
    if (!token) return;
    setCreating(true);
    setCreateError(null);

    try {
      const created = await htmartApi.createInventoryCount(token, payload, handleUnauthorized);
      if (!mountedRef.current) return;
      setPendingCreate(null);
      resetActiveWorkflowState();
      setCount(created);
      initialAutoOpenedRef.current = created.id;
      setOpenIdInput(created.id);
      setPendingObservation(null);
      setPendingPost(null);
      replaceInventoryCountQuery(created.id);
      setObsSuccess(
        `Đã mở phiên kiểm kê ${created.id} tại kho ${created.warehouseId} (chụp tồn ${formatNumberVi(created.expectedCount)} cá thể).`,
      );
      window.requestAnimationFrame(() => quickInputRef.current?.focus());
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRetryableApiError(error)) {
        setPendingCreate(payload);
        setCreateError(
          `Mất phản hồi khi mở phiên kiểm kê ${payload.id} tại ${payload.warehouseId}. Hãy kiểm tra lại trạng thái phiên hoặc gửi lại cùng mã phiên.`,
        );
      } else {
        setPendingCreate(null);
        setCreateError(formatApiError(error, 'inventory'));
      }
    } finally {
      if (mountedRef.current) setCreating(false);
    }
  }

  async function handleCreateSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (workspaceBusy) return;

    if (pendingCreate) {
      await submitCreateSession(pendingCreate);
      return;
    }

    const validated = validateCreateInventoryCountInput({
      id: createId,
      warehouseId: selectedWarehouseId,
    });
    if (!validated.ok) {
      setCreateError(validated.error);
      return;
    }

    await submitCreateSession(validated.payload);
  }

  // =========================================================================
  // Record Inventory Observations (Barcode / EPC) + Idempotent Retry Lock
  // =========================================================================

  const persistPendingObservation = useCallback(
    (countId: string, warehouseId: string, obsReq: RecordInventoryObservationsRequest | undefined) => {
      if (!user) return;
      const storage = getBrowserSessionStorage();
      const existing = readInventoryRetryState(storage, user.id, countId);
      writeInventoryRetryState(storage, {
        version: 1,
        actorId: user.id,
        countId,
        warehouseId,
        pendingObservation: obsReq,
        ...(existing?.pendingPost && existing.warehouseId === warehouseId
          ? { pendingPost: existing.pendingPost }
          : {}),
      });
    },
    [user],
  );

  async function sendObservationPayload(payload: RecordInventoryObservationsRequest) {
    if (!token || !count || !canOperateCurrent || workspaceBusy) return;

    const targetId = count.id;
    const targetWarehouse = count.warehouseId;

    setRecordingObs(true);
    setConfirmingPost(false);
    setObsError(null);
    setObsSuccess(null);
    setPendingObservation(payload);
    persistPendingObservation(targetId, targetWarehouse, payload);

    try {
      const updated = await htmartApi.recordInventoryObservations(
        token,
        targetId,
        payload,
        handleUnauthorized,
      );
      if (!mountedRef.current) return;
      persistPendingObservation(targetId, targetWarehouse, undefined);
      setPendingObservation(null);
      setCount(updated);

      const parts: string[] = [];
      if (payload.barcodes?.length) {
        parts.push(`${formatNumberVi(payload.barcodes.length)} mã vạch`);
      }
      if (payload.epcs?.length) {
        parts.push(`${formatNumberVi(payload.epcs.length)} mã EPC`);
      }
      setObsSuccess(
        `Đã ghi nhận ${parts.join(' và ')}. Tổng đã ghi nhận: ${formatNumberVi(updated.observedCount)} cá thể (khớp ${formatNumberVi(updated.matched.length)}, thiếu ${formatNumberVi(updated.missing.length)}).`,
      );

      setQuickValue('');
      setBatchBarcodesText('');
      setBatchEpcsText('');
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRetryableApiError(error)) {
        setObsError(
          `Mất phản hồi khi gửi lượt quét. Tải lại phiên để kiểm tra trước khi gửi lại.`,
        );
      } else {
        persistPendingObservation(targetId, targetWarehouse, undefined);
        setPendingObservation(null);
        setObsError(formatApiError(error, 'inventory'));
        if (error instanceof ApiError && error.status === 409) {
          void refreshActiveSession();
        }
      }
    } finally {
      if (mountedRef.current) {
        setRecordingObs(false);
        if (inputMode === 'quick') {
          window.requestAnimationFrame(() => {
            if (quickInputRef.current && !quickInputRef.current.disabled) {
              quickInputRef.current.focus();
            }
          });
        }
      }
    }
  }

  async function handleQuickObservationSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!count || !canOperateCurrent || workspaceBusy || pendingObservation) return;

    // Preserve exact leading zeros; strip only trailing scanner CR/LF.
    const cleaned = quickValue.replace(/[\r\n]+$/g, '');
    const validated = validateInventoryObservationInput({
      requestId: generateRequestId('KKQ'),
      barcodes: quickKind === 'barcode' && cleaned ? [cleaned] : [],
      epcs: quickKind === 'epc' && cleaned ? [cleaned] : [],
    });
    if (!validated.ok) {
      setObsError(validated.error);
      quickInputRef.current?.focus();
      return;
    }

    await sendObservationPayload(validated.payload);
  }

  async function handleBatchObservationSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!count || !canOperateCurrent || workspaceBusy || pendingObservation) return;

    const barcodes = parseObservationLines(batchBarcodesText);
    const epcs = parseObservationLines(batchEpcsText);
    const validated = validateInventoryObservationInput({
      requestId: generateRequestId('KKQ'),
      barcodes,
      epcs,
    });
    if (!validated.ok) {
      setObsError(validated.error);
      return;
    }

    await sendObservationPayload(validated.payload);
  }

  // =========================================================================
  // Manager Selection & Post Inventory Adjustments + Persisted Retry Lock
  // =========================================================================

  function toggleItemSelection(itemId: string) {
    if (!canPostCurrent || Boolean(pendingPost) || workspaceBusy) return;
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
    setConfirmingPost(false);
    setPostError(null);
  }

  function selectAllDiscrepancies() {
    if (!canPostCurrent || Boolean(pendingPost) || workspaceBusy) return;
    setSelectedItemIds(new Set(adjustableItemIds));
    setConfirmingPost(false);
    setPostError(null);
  }

  function clearSelectedItems() {
    if (!canPostCurrent || Boolean(pendingPost) || workspaceBusy) return;
    setSelectedItemIds(new Set());
    setConfirmingPost(false);
    setPostError(null);
  }

  const persistPendingPost = useCallback(
    (countId: string, warehouseId: string, postReq: PostInventoryCountRequest | undefined) => {
      if (!user) return;
      const storage = getBrowserSessionStorage();
      const existing = readInventoryRetryState(storage, user.id, countId);
      writeInventoryRetryState(storage, {
        version: 1,
        actorId: user.id,
        countId,
        warehouseId,
        ...(existing?.pendingObservation && existing.warehouseId === warehouseId
          ? { pendingObservation: existing.pendingObservation }
          : {}),
        pendingPost: postReq,
      });
    },
    [user],
  );

  const verifyPostStatus = useCallback(
    async (
      targetCountId: string,
      lockedRequestId: string,
      options: { preserveError?: { code: string; status: number; message: string } } = {},
    ) => {
      if (!token) return;
      setCheckingPost(true);
      try {
        const fresh = await htmartApi.getInventoryCount(
          token,
          targetCountId,
          undefined,
          handleUnauthorized,
        );
        if (!mountedRef.current) return;
        setCount(fresh);
        if (fresh.status === 'posted') {
          if (user) {
            clearInventoryRetryField(getBrowserSessionStorage(), user.id, targetCountId, 'pendingPost');
          }
          setPendingPost(null);
          setConfirmingPost(false);
          setPostError(null);
          setPostNotice(
            `Đã xác nhận phiên kiểm kê ${fresh.id} đã chốt trên máy chủ (${formatNumberVi(fresh.approval?.adjustments.length ?? 0)} điều chỉnh).`,
          );
        } else if (options.preserveError) {
          setPostError(options.preserveError);
        } else {
          setPostError({
            code: 'PENDING_RETRY',
            status: 0,
            message: `Phiên kiểm kê ${fresh.id} vẫn đang mở trên máy chủ. Hãy bấm "Thử lại chốt kiểm kê" để gửi lại cùng lý do, danh sách cá thể đã chọn và mã yêu cầu ${lockedRequestId}.`,
          });
        }
      } catch (reloadError) {
        if (!mountedRef.current) return;
        const message = options.preserveError
          ? `${options.preserveError.message} (Chưa thể tải lại trạng thái phiên: ${formatApiError(reloadError, 'inventory')})`
          : `Chưa xác nhận được trạng thái chốt kiểm kê (mã yêu cầu đang giữ: ${lockedRequestId}): ${formatApiError(reloadError, 'inventory')}`;
        setPostError({
          code: options.preserveError?.code ?? 'VERIFY_FAILED',
          status: options.preserveError?.status ?? 0,
          message,
        });
      } finally {
        if (mountedRef.current) setCheckingPost(false);
      }
    },
    [token, user, handleUnauthorized],
  );

  function handleBeginConfirmPost() {
    if (!canPostCurrent || inventoryPostBlocked || pendingPost) return;
    setPostError(null);
    const check = validatePostInventoryCountInput({
      requestId: 'CHECK-ONLY',
      reason: postReason,
      adjustItemIds: selectedSortedItemIds,
      allowedItemIds: adjustableItemIds,
    });
    if (!check.ok) {
      setPostError({ code: 'VALIDATION', status: 400, message: check.error });
      return;
    }
    setConfirmingPost(true);
  }

  async function executePostInventoryCount() {
    if (!token || !count || !canPostCurrent || inventoryPostBlocked) return;

    let attempt: PostInventoryCountRequest;
    if (pendingPost) {
      attempt = pendingPost;
    } else {
      const validated = validatePostInventoryCountInput({
        requestId: generateRequestId('KKC'),
        reason: postReason,
        adjustItemIds: selectedSortedItemIds,
        allowedItemIds: adjustableItemIds,
      });
      if (!validated.ok) {
        setPostError({ code: 'VALIDATION', status: 400, message: validated.error });
        return;
      }
      attempt = validated.payload;
    }

    setPendingPost(attempt);
    persistPendingPost(count.id, count.warehouseId, attempt);

    setPosting(true);
    setPostError(null);
    setPostNotice(null);

    try {
      const posted = await htmartApi.postInventoryCount(
        token,
        count.id,
        attempt,
        handleUnauthorized,
      );
      if (!mountedRef.current) return;
      if (posted.status === 'posted') {
        persistPendingPost(count.id, count.warehouseId, undefined);
        setPendingPost(null);
        setConfirmingPost(false);
        setCount(posted);
        const adjCount = posted.approval?.adjustments.length ?? 0;
        setPostNotice(
          adjCount > 0
            ? `Đã chốt phiên kiểm kê ${posted.id} và ghi nhận ${formatNumberVi(adjCount)} điều chỉnh cá thể vào sổ kho.`
            : `Đã chốt đóng phiên kiểm kê ${posted.id} (0 điều chỉnh, số dư sổ kho giữ nguyên).`,
        );
      } else {
        setCount(posted);
        await verifyPostStatus(count.id, attempt.requestId);
      }
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRetryableApiError(error)) {
        setPostError({
          code: 'RETRYABLE',
          status: error instanceof ApiError ? error.status : 0,
          message: `Chưa nhận được phản hồi chốt kiểm kê. Đang tải lại phiên để xác nhận trạng thái trên máy chủ…`,
        });
        await verifyPostStatus(count.id, attempt.requestId);
      } else {
        const code = error instanceof ApiError ? error.code : 'UNKNOWN';
        const status = error instanceof ApiError ? error.status : 0;
        const message = formatApiError(error, 'inventory');
        persistPendingPost(count.id, count.warehouseId, undefined);
        setPendingPost(null);
        setConfirmingPost(false);
        const errObj = { code, status, message };
        setPostError(errObj);
        if (error instanceof ApiError && (error.status === 409 || error.status === 422)) {
          await verifyPostStatus(count.id, attempt.requestId, { preserveError: errObj });
        }
      }
    } finally {
      if (mountedRef.current) setPosting(false);
    }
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
      // Clipboard blocked in restricted context.
    }
  }

  const visibleDiscrepancies = useMemo(() => {
    if (activeTab === 'missing') return discrepancyRows.filter((r) => r.kind === 'missing');
    if (activeTab === 'extra') return discrepancyRows.filter((r) => r.kind === 'extra');
    if (activeTab === 'misplaced') return discrepancyRows.filter((r) => r.kind === 'misplaced');
    return discrepancyRows;
  }, [activeTab, discrepancyRows]);

  const isStaleSnapshotError = postError?.code === 'INVENTORY_SNAPSHOT_STALE';

  const content = (
    <div className="section-stack">
      <div className="page-header">
        <div className="page-title-group">
          <div className="page-title-row">
            <h1 className="page-title">Kiểm kê</h1>
            {selectedWarehouseId ? (
              <span className="status-pill info">
                <span>Kho kiểm kê:</span>
                <span className="code-text">{selectedWarehouseId}</span>
              </span>
            ) : null}
          </div>
          <p className="page-subtitle">
            {canOperate ? 'Mở phiên, quét hàng thực tế rồi đối chiếu số thiếu hoặc thừa.' : 'Nhập mã phiên để xem kết quả kiểm kê.'}
          </p>
        </div>

        <div className="page-actions">
          {count ? (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void refreshActiveSession()}
                disabled={workspaceBusy}
              >
                <IconRefresh size={15} />
                <span>Cập nhật kết quả</span>
              </button>
              {canOperate ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={startNewSessionForm}
                  disabled={workspaceBusy}
                >
                  <IconPlus size={15} />
                  <span>Mở phiên mới</span>
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {/* Thanh mở phiên kiểm kê theo mã */}
      <section className="command-bar" aria-label="Mở phiên kiểm kê theo mã">
        <form
          className="command-bar-form"
          onSubmit={(event) => {
            event.preventDefault();
            void openSessionById(openIdInput);
          }}
          noValidate
        >
          <label htmlFor="open-inventory-count-id" className="command-bar-label">
            Mở theo mã phiên
          </label>
          <div className="input-wrap command-bar-input-wrap">
            <span className="input-leading-icon">
              <IconSearch size={15} />
            </span>
            <input
              id="open-inventory-count-id"
              type="text"
              className="input input-sm has-leading-icon code-text"
              placeholder="Nhập mã phiên, ví dụ KK-001"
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
              'Mở phiên'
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
                  ? 'Không có quyền xem phiên kiểm kê này'
                  : 'Không thể mở phiên kiểm kê'}
              </p>
              <p className="alert-text">{openError.message}</p>
            </div>
          </div>
        ) : null}
      </section>

      {opening && !count ? (
        <section className="surface" aria-label="Đang tải phiên kiểm kê">
          <div className="loading-box" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            <span>Đang tải dữ liệu phiên kiểm kê từ máy chủ…</span>
          </div>
        </section>
      ) : null}

      {!selectedWarehouseId ? (
        <div className="surface">
          <div className="empty-state">
            <div className="empty-icon">
              <IconClipboardCheck size={20} />
            </div>
            <h2 className="empty-title">Chưa có kho được cấp quyền</h2>
            <p className="empty-desc">
              Danh sách kho từ máy chủ đang trống nên không thể mở hoặc tra cứu phiên kiểm kê.
            </p>
          </div>
        </div>
      ) : null}

      {/* Form mở phiên kiểm kê mới */}
      {selectedWarehouseId && !count && !opening && canOperate ? (
        <section className="surface" aria-label="Mở phiên kiểm kê mới">
          <div className="card-section-header">
            <div>
              <h2 className="card-section-title">Mở phiên kiểm kê mới</h2>
              <p className="card-section-subtitle">
                Khi mở phiên, số hàng hiện có tại kho{' '}
                <strong className="code-text">{selectedWarehouseId}</strong> được dùng để đối chiếu. Nếu tồn kho thay đổi trước khi chốt, hãy mở phiên mới.
              </p>
            </div>
            <span className="status-pill info">
              <span>Kho:</span>
              <span className="code-text">{selectedWarehouseId}</span>
            </span>
          </div>

          <form className="surface-padded section-stack" onSubmit={handleCreateSubmit} noValidate>
            <div className="field-group" style={{ maxWidth: '420px' }}>
              <label htmlFor="create-inventory-count-id" className="field-label">
                Mã phiên kiểm kê
              </label>
              <input
                id="create-inventory-count-id"
                type="text"
                className="input code-text"
                value={createId}
                onChange={(event) => {
                  setCreateId(event.target.value);
                  if (createError) setCreateError(null);
                }}
                disabled={creating || checkingCreate || Boolean(pendingCreate)}
                placeholder="Ví dụ: KK-KHOA-01"
                maxLength={64}
                autoComplete="off"
                spellCheck={false}
                required
              />
              <p className="field-hint">
                1–64 ký tự chữ Latin không dấu, chữ số, dấu <code>-</code> hoặc <code>_</code>.
              </p>
            </div>

            {createError ? (
              <div
                className={`alert ${pendingCreate ? 'alert-warning' : 'alert-error'}`}
                role="alert"
              >
                {pendingCreate ? (
                  <IconWarningTriangle size={17} className="alert-icon" />
                ) : (
                  <IconAlertCircle size={17} className="alert-icon" />
                )}
                <div className="alert-body">
                  <p className="alert-text">{createError}</p>
                  {pendingCreate ? (
                    <div className="alert-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void verifyCreatedSession(pendingCreate)}
                        disabled={workspaceBusy}
                      >
                        {checkingCreate
                          ? 'Đang kiểm tra…'
                          : `Kiểm tra lại phiên ${pendingCreate.id}`}
                      </button>
                      <button
                        type="submit"
                        className="btn btn-secondary btn-sm"
                        disabled={creating || checkingCreate}
                      >
                        {creating ? 'Đang gửi lại…' : 'Gửi lại mở phiên'}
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
                        Đổi mã phiên
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {!pendingCreate ? (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="submit" className="btn btn-primary" disabled={creating || checkingCreate}>
                  {creating ? (
                    <>
                      <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                      Đang mở phiên kiểm kê…
                    </>
                  ) : (
                    <>
                      <IconClipboardCheck size={15} />
                      <span>Mở phiên kiểm kê tại {selectedWarehouseId}</span>
                    </>
                  )}
                </button>
              </div>
            ) : null}
          </form>
        </section>
      ) : null}

      {/* Hướng dẫn chỉ xem */}
      {selectedWarehouseId && !count && !opening && !canOperate ? (
        <section className="surface">
          <div className="empty-state">
            <div className="empty-icon">
              <IconClipboardCheck size={20} />
            </div>
            <h2 className="empty-title">Nhập mã phiên kiểm kê để xem kết quả</h2>
            <p className="empty-desc">
              Tài khoản chỉ xem có thể mở các phiên kiểm kê thuộc{' '}
              <span className="code-text">{selectedWarehouseId}</span> qua ô &ldquo;Mở theo mã phiên&rdquo; ở trên.
            </p>
          </div>
        </section>
      ) : null}

      {/* =====================================================================
          Chi tiết phiên kiểm kê đang mở
          ===================================================================== */}
      {count ? (
        <div className="section-stack">
          {!isSameWarehouse ? (
            <div className="alert alert-warning" role="alert">
              <IconWarningTriangle size={18} className="alert-icon" />
              <div className="alert-body">
                <p className="alert-title">
                  Phiên thuộc kho {count.warehouseId}, khác kho đang chọn ({selectedWarehouseId})
                </p>
                <p className="alert-text">
                  Các thao tác ghi nhận quan sát và chốt điều chỉnh đã tạm khóa để tránh nhầm kho.
                  {isPermittedWarehouse
                    ? ` Chuyển bộ chọn kho sang ${count.warehouseId} để tiếp tục thao tác.`
                    : ''}
                </p>
                {isPermittedWarehouse ? (
                  <div className="alert-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => selectWarehouse(count.warehouseId)}
                      disabled={workspaceBusy}
                    >
                      Chuyển sang kho {count.warehouseId}
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Đầu phiên kiểm kê + dải 5 chỉ số đối chiếu */}
          <section className="doc-band" aria-label={`Thông tin phiên kiểm kê ${count.id}`}>
            <div className="doc-band-top">
              <div style={{ minWidth: 0, flex: '1 1 280px' }}>
                <div className="page-title-row">
                  <h2 className="doc-band-title">
                    Phiên kiểm kê <span className="code-text code-wrap">{count.id}</span>
                  </h2>
                  <InventoryStatusBadge status={count.status} />
                  <span className="status-pill info">
                    <span>Kho:</span>
                    <span className="code-text">{count.warehouseId}</span>
                  </span>
                </div>
                <p className="doc-band-subtitle">
                  {count.status === 'open'
                    ? 'Một món hàng chỉ được tính một lần. Sau khi quét bằng máy cầm tay, chọn “Cập nhật kết quả”.'
                    : 'Phiên kiểm kê đã chốt (chỉ đọc). Kết quả chênh lệch và điều chỉnh đã ghi nhận bên dưới.'}
                </p>
              </div>

              <div className="toolbar-group">
                <button
                  type="button"
                  className={`copy-inline-btn${copiedKey === 'count-id' ? ' copied' : ''}`}
                  onClick={() => void copyValue('count-id', count.id)}
                >
                  {copiedKey === 'count-id' ? <IconCheckCircle size={14} /> : <IconCopy size={14} />}
                  <span>{copiedKey === 'count-id' ? 'Đã chép mã phiên' : 'Sao chép mã phiên'}</span>
                </button>
              </div>
            </div>

            <div className="kpi-strip cols-5" aria-label="Tổng hợp kết quả đối chiếu kiểm kê">
              <div className="kpi-cell">
                <span className="kpi-label">Kỳ vọng</span>
                <span className="kpi-value">{formatNumberVi(count.expectedCount)}</span>
              </div>
              <div className="kpi-cell">
                <span className="kpi-label">Đã ghi nhận</span>
                <span className="kpi-value accent">{formatNumberVi(count.observedCount)}</span>
              </div>
              <div className="kpi-cell">
                <span className="kpi-label">Khớp</span>
                <span className="kpi-value success">{formatNumberVi(count.matched.length)}</span>
              </div>
              <div className="kpi-cell">
                <span className="kpi-label">Chênh lệch</span>
                <span className={`kpi-value${discrepancyRows.length > 0 ? ' warning' : ' success'}`}>
                  {formatNumberVi(discrepancyRows.length)}
                </span>
              </div>
              <div className="kpi-cell">
                <span className="kpi-label">Mã lạ</span>
                <span className={`kpi-value${unknownTotal > 0 ? ' danger' : ''}`}>
                  {formatNumberVi(unknownTotal)}
                </span>
              </div>
            </div>

            <div className="doc-progress-bar" aria-hidden="true">
              <div
                className={`doc-progress-bar-fill${
                  count.expectedCount > 0 && count.matched.length >= count.expectedCount ? ' complete' : ''
                }`}
                style={{
                  width: `${
                    count.expectedCount > 0
                      ? Math.min(100, Math.round((count.matched.length / count.expectedCount) * 100))
                      : count.observedCount > 0
                        ? 100
                        : 0
                  }%`,
                }}
              />
            </div>

            {count.status === 'posted' && count.approval ? (
              <div
                className="approval-meta-bar"
                style={{ borderTop: '1px solid var(--border-hairline)' }}
              >
                <div className="meta-item">
                  <span className="meta-label">Người chốt</span>
                  <span className="meta-value code-text">{count.approval.actorId}</span>
                </div>
                <div className="meta-item">
                  <span className="meta-label">Thời điểm chốt</span>
                  <span className="meta-value tabular">{formatDateTimeVi(count.approval.at)}</span>
                </div>
                <div className="meta-item">
                  <span className="meta-label">Lý do</span>
                  <span className="meta-value">{count.approval.reason}</span>
                </div>
                <div className="meta-item">
                  <span className="meta-label">Mã yêu cầu chốt</span>
                  <span className="meta-value code-text code-wrap">{count.approval.requestId}</span>
                </div>
              </div>
            ) : null}
          </section>

          <div className={`workbench-grid${count.status === 'posted' ? ' aside-first-mobile' : ''}`}>
            <div className="workbench-main">
              {/* Trạm ghi nhận quan sát kiểm kê (Barcode / EPC) */}
              {count.status === 'open' && canOperateCurrent ? (
                <section className="scan-station" aria-label="Ghi nhận quan sát kiểm kê">
                  <div className="scan-station-head">
                    <h3 className="scan-station-title">
                      <IconBarcode size={17} />
                      <span>Ghi nhận quan sát (Barcode / EPC)</span>
                    </h3>
                    <div className="segmented" role="group" aria-label="Chế độ nhập quan sát">
                      <button
                        type="button"
                        className="segmented-btn"
                        aria-pressed={inputMode === 'quick'}
                        onClick={() => setInputMode('quick')}
                        disabled={workspaceBusy || Boolean(pendingObservation)}
                      >
                        Quét từng mã
                      </button>
                      <button
                        type="button"
                        className="segmented-btn"
                        aria-pressed={inputMode === 'batch'}
                        onClick={() => setInputMode('batch')}
                        disabled={workspaceBusy || Boolean(pendingObservation)}
                      >
                        Gửi lô nhiều mã
                      </button>
                    </div>
                  </div>
                  <p className="scan-station-hint">
                    Giữ cả số 0 ở đầu mã. Mỗi món hàng chỉ được tính một lần.
                  </p>

                  {pendingObservation ? (
                    <div className="alert alert-warning" role="alert">
                      <IconWarningTriangle size={18} className="alert-icon" />
                      <div className="alert-body">
                        <p className="alert-title">Đang chờ xác nhận lượt gửi lượt quét bị mất phản hồi</p>
                        <p className="alert-text">
                          Mã yêu cầu đang khóa:{' '}
                          <strong className="code-text code-wrap">{pendingObservation.requestId}</strong>
                          {pendingObservation.barcodes?.length
                            ? ` · Barcode (${formatNumberVi(pendingObservation.barcodes.length)}): ${pendingObservation.barcodes.join(', ')}`
                            : ''}
                          {pendingObservation.epcs?.length
                            ? ` · EPC (${formatNumberVi(pendingObservation.epcs.length)}): ${pendingObservation.epcs.join(', ')}`
                            : ''}
                        </p>
                        {obsError ? <p className="alert-text">{obsError}</p> : null}
                        <div className="alert-actions">
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => void sendObservationPayload(pendingObservation)}
                            disabled={workspaceBusy}
                          >
                            {recordingObs ? (
                              <>
                                <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                                Đang gửi lại…
                              </>
                            ) : (
                              'Thử lại gửi lượt quét (cùng mã yêu cầu)'
                            )}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => void refreshActiveSession()}
                            disabled={workspaceBusy}
                          >
                            <IconRefresh size={14} />
                            <span>Tải lại phiên</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {inputMode === 'quick' ? (
                    <form
                      className="receipt-scan-form"
                      onSubmit={(event) => void handleQuickObservationSubmit(event)}
                      noValidate
                    >
                      <div className="field-group" style={{ minWidth: '132px' }}>
                        <label htmlFor="u10-quick-kind" className="field-label">
                          Loại mã
                        </label>
                        <select
                          id="u10-quick-kind"
                          className="select-input"
                          style={{ minHeight: '44px' }}
                          value={quickKind}
                          onChange={(event) => {
                            setQuickKind(event.target.value as QuickCodeKind);
                            setObsError(null);
                          }}
                          disabled={workspaceBusy || Boolean(pendingObservation)}
                        >
                          <option value="barcode">Mã vạch</option>
                          <option value="epc">Mã EPC</option>
                        </select>
                      </div>

                      <div className="field-group receipt-scan-field">
                        <label htmlFor="u10-quick-input" className="field-label">
                          {quickKind === 'barcode' ? 'Mã vạch cá thể' : 'Mã EPC'}
                        </label>
                        <div className="input-wrap">
                          <span className="input-leading-icon">
                            {quickKind === 'barcode' ? <IconBarcode size={16} /> : <IconTag size={15} />}
                          </span>
                          <input
                            ref={quickInputRef}
                            id="u10-quick-input"
                            type="text"
                            className="input scan-input-prominent has-leading-icon code-text"
                            placeholder={
                              quickKind === 'barcode'
                                ? 'Quét hoặc nhập mã vạch (ví dụ: 000101) rồi Enter…'
                                : 'Nhập mã EPC rồi nhấn Enter'
                            }
                            value={quickValue}
                            onChange={(event) => {
                              setQuickValue(event.target.value);
                              if (obsError && !pendingObservation) setObsError(null);
                            }}
                            disabled={workspaceBusy || Boolean(pendingObservation)}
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
                        disabled={workspaceBusy || Boolean(pendingObservation) || !quickValue}
                      >
                        {recordingObs ? (
                          <>
                            <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                            Đang gửi…
                          </>
                        ) : (
                          <>
                            <IconBarcode size={15} />
                            <span>Ghi nhận</span>
                          </>
                        )}
                      </button>
                    </form>
                  ) : (
                    <form
                      className="section-stack"
                      style={{ gap: '10px' }}
                      onSubmit={(event) => void handleBatchObservationSubmit(event)}
                      noValidate
                    >
                      <div className="form-grid-2">
                        <div className="field-group">
                          <label htmlFor="u10-batch-barcodes" className="field-label">
                            Danh sách mã vạch (mỗi mã một dòng)
                          </label>
                          <textarea
                            id="u10-batch-barcodes"
                            className="textarea code-text"
                            rows={3}
                            value={batchBarcodesText}
                            onChange={(event) => {
                              setBatchBarcodesText(event.target.value);
                              if (obsError && !pendingObservation) setObsError(null);
                            }}
                            disabled={workspaceBusy || Boolean(pendingObservation)}
                            placeholder={'000101\n000102'}
                            autoComplete="off"
                            spellCheck={false}
                          />
                        </div>

                        <div className="field-group">
                          <label htmlFor="u10-batch-epcs" className="field-label">
                            Danh sách mã EPC (mỗi mã một dòng)
                          </label>
                          <textarea
                            id="u10-batch-epcs"
                            className="textarea code-text"
                            rows={3}
                            value={batchEpcsText}
                            onChange={(event) => {
                              setBatchEpcsText(event.target.value);
                              if (obsError && !pendingObservation) setObsError(null);
                            }}
                            disabled={workspaceBusy || Boolean(pendingObservation)}
                            placeholder={'4445564F4E452D4C312D3037\nDEAD'}
                            autoComplete="off"
                            spellCheck={false}
                          />
                        </div>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="submit"
                          className="btn btn-primary"
                          disabled={
                            workspaceBusy ||
                            Boolean(pendingObservation) ||
                            (!batchBarcodesText.trim() && !batchEpcsText.trim())
                          }
                        >
                          {recordingObs ? (
                            <>
                              <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                              Đang gửi lô quan sát…
                            </>
                          ) : (
                            'Gửi lô quan sát'
                          )}
                        </button>
                      </div>
                    </form>
                  )}

                  {obsError && !pendingObservation ? (
                    <div className="alert alert-error" role="alert" aria-live="assertive">
                      <IconAlertCircle size={17} className="alert-icon" />
                      <div className="alert-body">
                        <p className="alert-text">{obsError}</p>
                      </div>
                    </div>
                  ) : null}

                  {obsSuccess ? (
                    <div className="alert alert-success" role="status" aria-live="polite">
                      <IconCheckCircle size={17} className="alert-icon" />
                      <div className="alert-body">
                        <p className="alert-text">{obsSuccess}</p>
                      </div>
                    </div>
                  ) : null}
                </section>
              ) : null}

              {/* Khu vực 5 nhóm đối chiếu kiểm kê */}
              <section className="surface" aria-label="Kết quả phân loại kiểm kê">
                <div className="toolbar">
                  <div className="segmented" role="group" aria-label="Lọc nhóm kết quả kiểm kê">
                    <button
                      type="button"
                      className="segmented-btn"
                      aria-pressed={activeTab === 'discrepancies'}
                      onClick={() => setActiveTab('discrepancies')}
                    >
                      <IconWarningTriangle size={13} />
                      <span>Chênh lệch</span>
                      <span className="segmented-count">{formatNumberVi(discrepancyRows.length)}</span>
                    </button>
                    <button
                      type="button"
                      className="segmented-btn"
                      aria-pressed={activeTab === 'missing'}
                      onClick={() => setActiveTab('missing')}
                    >
                      <span>Thiếu</span>
                      <span className="segmented-count">{formatNumberVi(count.missing.length)}</span>
                    </button>
                    <button
                      type="button"
                      className="segmented-btn"
                      aria-pressed={activeTab === 'extra'}
                      onClick={() => setActiveTab('extra')}
                    >
                      <span>Thừa</span>
                      <span className="segmented-count">{formatNumberVi(count.extra.length)}</span>
                    </button>
                    <button
                      type="button"
                      className="segmented-btn"
                      aria-pressed={activeTab === 'misplaced'}
                      onClick={() => setActiveTab('misplaced')}
                    >
                      <span>Sai kho</span>
                      <span className="segmented-count">{formatNumberVi(count.misplaced.length)}</span>
                    </button>
                    <button
                      type="button"
                      className="segmented-btn"
                      aria-pressed={activeTab === 'matched'}
                      onClick={() => setActiveTab('matched')}
                    >
                      <IconCheckCircle size={13} />
                      <span>Khớp</span>
                      <span className="segmented-count">{formatNumberVi(count.matched.length)}</span>
                    </button>
                    <button
                      type="button"
                      className="segmented-btn"
                      aria-pressed={activeTab === 'unknown'}
                      onClick={() => setActiveTab('unknown')}
                    >
                      <IconAlertCircle size={13} />
                      <span>Mã lạ</span>
                      <span className="segmented-count">{formatNumberVi(unknownTotal)}</span>
                    </button>
                  </div>
                </div>

                {/* Tab: Chênh lệch / Thiếu / Thừa / Sai kho */}
                {activeTab === 'discrepancies' ||
                activeTab === 'missing' ||
                activeTab === 'extra' ||
                activeTab === 'misplaced' ? (
                  visibleDiscrepancies.length === 0 ? (
                    <div className="empty-state">
                      <div className="empty-icon">
                        <IconCheckCircle size={20} />
                      </div>
                      <h3 className="empty-title">
                        {activeTab === 'discrepancies'
                          ? 'Không có cá thể chênh lệch nào'
                          : activeTab === 'missing'
                            ? 'Không có cá thể thiếu'
                            : activeTab === 'extra'
                              ? 'Không có cá thể thừa'
                              : 'Không có cá thể sai kho trong phạm vi quyền'}
                      </h3>
                      <p className="empty-desc">
                        Kết quả do máy chủ đối chiếu và lọc theo phạm vi kho tài khoản được cấp.
                      </p>
                    </div>
                  ) : (
                    <div className="u10-select-list" role="list" aria-label="Danh sách cá thể chênh lệch">
                      {visibleDiscrepancies.map((row) => {
                        const isSelected = selectedItemIds.has(row.itemId);
                        const canToggle = canPostCurrent && !pendingPost && !workspaceBusy;
                        const inputId = `u10-adj-${row.itemId}`;
                        const badgeClass =
                          row.kind === 'missing'
                            ? 'error'
                            : row.kind === 'extra'
                              ? 'preview'
                              : 'info';
                        const kindLabel =
                          row.kind === 'missing'
                            ? 'Thiếu'
                            : row.kind === 'extra'
                              ? 'Thừa'
                              : `Sai kho (${row.fromWarehouseId})`;
                        const effectText =
                          row.kind === 'missing'
                            ? `Điều chỉnh trừ −1 tại ${count.warehouseId} (xuất khỏi tồn kho)`
                            : row.kind === 'extra'
                              ? `Điều chỉnh cộng +1 vào ${count.warehouseId} (nhập cá thể ngoài tồn)`
                              : `Điều chỉnh chuyển từ ${row.fromWarehouseId} (−1) về ${count.warehouseId} (+1)`;

                        return (
                          <div
                            key={`${row.kind}:${row.itemId}`}
                            role="listitem"
                            className={`u10-select-row${isSelected ? ' selected' : ''}`}
                          >
                            <label
                              htmlFor={canPostCurrent ? inputId : undefined}
                              className={`u10-select-label${canToggle ? '' : ' disabled'}`}
                            >
                              {canPostCurrent ? (
                                <input
                                  id={inputId}
                                  type="checkbox"
                                  className="row-checkbox"
                                  checked={isSelected}
                                  onChange={() => toggleItemSelection(row.itemId)}
                                  disabled={!canToggle}
                                />
                              ) : null}
                              <div className="u10-select-content">
                                <div className="page-title-row" style={{ gap: '6px' }}>
                                  <span className="u10-item-title code-text">{row.itemId}</span>
                                  <span className={`status-pill ${badgeClass}`}>
                                    {row.kind === 'missing' ? (
                                      <IconAlertCircle size={12} />
                                    ) : row.kind === 'extra' ? (
                                      <IconWarningTriangle size={12} />
                                    ) : (
                                      <IconArrowRight size={12} />
                                    )}
                                    <span>{kindLabel}</span>
                                  </span>
                                </div>
                                <span className="u10-item-effect">{effectText}</span>
                              </div>
                            </label>

                            {canPostCurrent ? (
                              <span className={`status-pill ${isSelected ? 'accent' : 'neutral'}`}>
                                {isSelected ? 'Chọn điều chỉnh' : 'Giữ nguyên'}
                              </span>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : null}

                {/* Tab: Khớp */}
                {activeTab === 'matched' ? (
                  count.matched.length === 0 ? (
                    <div className="empty-state">
                      <div className="empty-icon">
                        <IconClipboardCheck size={20} />
                      </div>
                      <h3 className="empty-title">Chưa có cá thể khớp</h3>
                      <p className="empty-desc">
                        Quét mã vạch hoặc gửi EPC của các cá thể tại kho{' '}
                        <span className="code-text">{count.warehouseId}</span> để đối chiếu.
                      </p>
                    </div>
                  ) : (
                    <div className="surface-padded">
                      <div className="item-chip-list" role="list" aria-label="Danh sách cá thể khớp">
                        {count.matched.map((itemId) => (
                          <span key={itemId} role="listitem" className="item-chip scanned">
                            <IconCheckCircle size={12} />
                            <span className="code-text" style={{ fontWeight: 600 }}>
                              {itemId}
                            </span>
                            <span className="item-chip-meta">· khớp tại {count.warehouseId}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )
                ) : null}

                {/* Tab: Mã lạ */}
                {activeTab === 'unknown' ? (
                  unknownTotal === 0 ? (
                    <div className="empty-state">
                      <div className="empty-icon">
                        <IconCheckCircle size={20} />
                      </div>
                      <h3 className="empty-title">Không có mã vạch hay EPC lạ</h3>
                      <p className="empty-desc">
                        Mọi mã đã ghi nhận đều khớp với cá thể đã xác minh trong hệ thống.
                      </p>
                    </div>
                  ) : (
                    <div className="u10-unknown-grid">
                      <div className="u10-unknown-box">
                        <div className="u10-unknown-title">
                          <span>Mã vạch lạ</span>
                          <span className="status-pill error">
                            {formatNumberVi(count.unknown.barcodes.length)}
                          </span>
                        </div>
                        {count.unknown.barcodes.length === 0 ? (
                          <span className="field-hint">Không có mã vạch lạ.</span>
                        ) : (
                          <div className="item-chip-list">
                            {count.unknown.barcodes.map((barcode) => (
                              <span key={barcode} className="item-chip conflict">
                                <IconAlertCircle size={12} />
                                <span className="code-text">{barcode}</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="u10-unknown-box">
                        <div className="u10-unknown-title">
                          <span>Mã EPC lạ</span>
                          <span className="status-pill error">
                            {formatNumberVi(count.unknown.epcs.length)}
                          </span>
                        </div>
                        {count.unknown.epcs.length === 0 ? (
                          <span className="field-hint">Không có mã EPC lạ.</span>
                        ) : (
                          <div className="item-chip-list">
                            {count.unknown.epcs.map((epc) => (
                              <span key={epc} className="item-chip conflict">
                                <IconAlertCircle size={12} />
                                <span className="code-text code-wrap">{epc}</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                ) : null}
              </section>
            </div>

            {/* Cột phải: Quản lý chọn & chốt điều chỉnh (khi open) HOẶC Kết quả đã chốt & đối chiếu (khi posted) */}
            <aside className="workbench-aside" aria-label="Chốt điều chỉnh và đối chiếu kiểm kê">
              {count.status === 'open' && isSameWarehouse && isPermittedWarehouse ? (
                canPostCurrent ? (
                  <section className="surface approval-panel" aria-label="Chốt điều chỉnh kiểm kê">
                    <div className="section-stack" style={{ gap: '10px' }}>
                      <div className="approval-panel-row">
                        <h3 className="card-section-title">Chốt điều chỉnh kiểm kê</h3>
                        <span className="status-pill accent tabular">
                          Đã chọn {formatNumberVi(selectedSortedItemIds.length)} /{' '}
                          {formatNumberVi(discrepancyRows.length)}
                        </span>
                      </div>

                      <p className="card-section-subtitle" style={{ margin: 0 }}>
                        Chọn từng cá thể lệch ở danh sách bên trái và nhập lý do. Để danh sách rỗng sẽ đóng phiên mà giữ nguyên sổ kho.
                      </p>

                      {discrepancyRows.length > 0 ? (
                        <div className="toolbar-group">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={selectAllDiscrepancies}
                            disabled={
                              Boolean(pendingPost) ||
                              workspaceBusy ||
                              selectedSortedItemIds.length === discrepancyRows.length
                            }
                          >
                            Chọn tất cả lệch ({formatNumberVi(discrepancyRows.length)})
                          </button>
                          {selectedSortedItemIds.length > 0 ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={clearSelectedItems}
                              disabled={Boolean(pendingPost) || workspaceBusy}
                            >
                              Bỏ chọn
                            </button>
                          ) : null}
                        </div>
                      ) : null}

                      {selectedSortedItemIds.length > 0 ? (
                        <div className="approval-deps-box">
                          <span style={{ fontWeight: 600, fontSize: '12.5px' }}>
                            Cá thể sẽ điều chỉnh ({formatNumberVi(selectedSortedItemIds.length)}):
                          </span>
                          <div className="item-chip-list">
                            {selectedSortedItemIds.map((id) => (
                              <span key={id} className="item-chip misplaced">
                                <span className="code-text">{id}</span>
                              </span>
                            ))}
                          </div>
                          <span className="field-hint">
                            Kho liên quan:{' '}
                            <strong className="code-text">{selectedRelatedWarehouses.join(', ')}</strong>
                          </span>
                        </div>
                      ) : null}

                      <div className="field-group">
                        <label htmlFor="inventory-post-reason" className="field-label">
                          Lý do điều chỉnh / chốt phiên
                        </label>
                        <textarea
                          id="inventory-post-reason"
                          className="textarea"
                          style={{ minHeight: '72px' }}
                          rows={2}
                          maxLength={256}
                          value={postReason}
                          onChange={(event) => {
                            setPostReason(event.target.value);
                            if (postError) setPostError(null);
                          }}
                          disabled={Boolean(pendingPost) || workspaceBusy}
                          placeholder="Ví dụ: Đã đếm lại số hàng thiếu"
                        />
                        <p className="field-hint">Bắt buộc nhập 1–256 ký tự.</p>
                      </div>

                      {pendingObservation ? (
                        <p className="field-hint" role="status">
                          Hãy dùng nút “Thử lại gửi lượt quét” để xác nhận lượt quét đang chờ trước khi chốt.
                        </p>
                      ) : null}

                      {!confirmingPost && !pendingPost ? (
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={handleBeginConfirmPost}
                          disabled={inventoryPostBlocked}
                        >
                          <IconCheckCircle size={15} />
                          <span>
                            {selectedSortedItemIds.length > 0
                              ? `Chốt điều chỉnh (${formatNumberVi(selectedSortedItemIds.length)} cá thể)`
                              : 'Chốt đóng phiên (0 điều chỉnh)'}
                          </span>
                        </button>
                      ) : null}
                    </div>

                    {confirmingPost && !pendingPost ? (
                      <div
                        className="alert alert-info"
                        role="region"
                        aria-label="Xác nhận chốt điều chỉnh kiểm kê"
                      >
                        <IconInfo size={17} className="alert-icon" />
                        <div className="alert-body">
                          <p className="alert-title">Xác nhận chốt phiên kiểm kê</p>
                          <p className="alert-text">
                            Mã phiên: <strong className="code-text code-wrap">{count.id}</strong> · Kho
                            liên quan:{' '}
                            <strong className="code-text">{selectedRelatedWarehouses.join(', ')}</strong>{' '}
                            · Điều chỉnh:{' '}
                            <strong className="tabular">
                              {formatNumberVi(selectedSortedItemIds.length)}
                            </strong>{' '}
                            cá thể
                            {selectedSortedItemIds.length > 0
                              ? ` (${selectedSortedItemIds.join(', ')})`
                              : ' (giữ nguyên sổ kho)'}
                            . Lý do: <strong>{postReason.trim()}</strong>.
                          </p>
                          <div className="alert-actions">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => void executePostInventoryCount()}
                              disabled={inventoryPostBlocked}
                            >
                              {posting ? (
                                <>
                                  <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                                  Đang chốt kiểm kê…
                                </>
                              ) : (
                                'Xác nhận chốt'
                              )}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => setConfirmingPost(false)}
                              disabled={workspaceBusy}
                            >
                              Quay lại chỉnh
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : null}

                    {pendingPost ? (
                      <div className="alert alert-warning" role="alert">
                        <IconWarningTriangle size={18} className="alert-icon" />
                        <div className="alert-body">
                          <p className="alert-title">Đang chờ xác nhận kết quả chốt kiểm kê</p>
                          <p className="alert-text">
                            Mã yêu cầu đang khóa:{' '}
                            <strong className="code-text code-wrap">{pendingPost.requestId}</strong> ·
                            Số cá thể chọn:{' '}
                            <strong className="tabular">
                              {formatNumberVi(pendingPost.adjustItemIds.length)}
                            </strong>{' '}
                            · Lý do: <strong>{pendingPost.reason}</strong>.
                          </p>
                          {postError ? (
                            <p className="alert-text" style={{ marginTop: '6px' }}>
                              {postError.message}
                            </p>
                          ) : null}
                          <div className="alert-actions">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => void executePostInventoryCount()}
                              disabled={inventoryPostBlocked}
                            >
                              {posting ? (
                                <>
                                  <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                                  Đang gửi lại chốt…
                                </>
                              ) : (
                                'Thử lại chốt kiểm kê (cùng mã yêu cầu)'
                              )}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => void verifyPostStatus(count.id, pendingPost.requestId)}
                              disabled={workspaceBusy}
                            >
                              {checkingPost ? 'Đang kiểm tra…' : 'Tải lại trạng thái phiên'}
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : postError ? (
                      <div
                        className={`alert ${isStaleSnapshotError ? 'alert-warning' : 'alert-error'}`}
                        role="alert"
                      >
                        {isStaleSnapshotError ? (
                          <IconWarningTriangle size={18} className="alert-icon" />
                        ) : postError.status === 403 ? (
                          <IconShieldAlert size={18} className="alert-icon" />
                        ) : (
                          <IconAlertCircle size={17} className="alert-icon" />
                        )}
                        <div className="alert-body">
                          {isStaleSnapshotError ? (
                            <p className="alert-title">Ảnh tồn kho của phiên đã cũ</p>
                          ) : postError.status === 403 ? (
                            <p className="alert-title">Thiếu quyền chốt điều chỉnh</p>
                          ) : null}
                          <p className="alert-text">{postError.message}</p>
                          {isStaleSnapshotError ? (
                            <div className="alert-actions">
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={startNewSessionForm}
                                disabled={workspaceBusy}
                              >
                                <IconPlus size={14} />
                                <span>Mở phiên kiểm kê mới</span>
                              </button>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </section>
                ) : (
                  <div className="alert alert-info" role="status">
                    <IconInfo size={17} className="alert-icon" />
                    <div className="alert-body">
                      <p className="alert-title">Chờ quản lý chốt điều chỉnh</p>
                      <p className="alert-text">
                        Tài khoản <span className="code-text">{user?.id}</span> không có quyền chốt
                        điều chỉnh kiểm kê. Quản lý có quyền ở các kho liên quan cần mở phiên{' '}
                        <strong className="code-text code-wrap">{count.id}</strong> để chọn cá thể lệch
                        và xác nhận chốt.
                      </p>
                    </div>
                  </div>
                )
              ) : null}

              {/* Kết quả đã chốt & liên kết đối chiếu */}
              {count.status === 'posted' ? (
                <section className="surface approval-panel" aria-label="Bút toán điều chỉnh đã chốt và đối chiếu">
                  <div className="section-stack" style={{ gap: '10px' }}>
                    <div>
                      <h3 className="card-section-title">Điều chỉnh đã ghi sổ (chỉ đọc)</h3>
                      <p className="card-section-subtitle">
                        {count.approval?.adjustments.length
                          ? `Đã ghi nhận ${formatNumberVi(count.approval.adjustments.length)} điều chỉnh cá thể theo phiên ${count.id}.`
                          : `Phiên ${count.id} đã đóng với 0 điều chỉnh (sổ kho giữ nguyên).`}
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

                    {count.approval && count.approval.adjustments.length > 0 ? (
                      <div className="approval-deps-box">
                        {count.approval.adjustments.map((adj) => (
                          <div
                            key={adj.itemId}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: '8px',
                              flexWrap: 'wrap',
                            }}
                          >
                            <strong className="code-text">{adj.itemId}</strong>
                            <span className="route-pill">
                              <span className="code-text">{adj.fromWarehouseId ?? 'Ngoài tồn'}</span>
                              <span className="route-pill-sep" aria-hidden="true">
                                <IconArrowRight size={12} />
                              </span>
                              <span className="code-text">{adj.toWarehouseId ?? 'Xuất khỏi tồn'}</span>
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}

                    <div className="section-stack" style={{ gap: '8px' }}>
                      {reconciliationWarehouses.map((whId) => (
                        <React.Fragment key={whId}>
                          <Link
                            href={`/stock?warehouse=${encodeURIComponent(whId)}`}
                            className="btn btn-primary btn-sm"
                          >
                            <IconLayers size={15} />
                            <span>Mở Tồn kho ({whId})</span>
                          </Link>
                          <Link
                            href={`/reports/stock-movements?warehouse=${encodeURIComponent(whId)}`}
                            className="btn btn-secondary btn-sm"
                          >
                            <IconReport size={15} />
                            <span>Báo cáo nhập – xuất – tồn ({whId})</span>
                          </Link>
                        </React.Fragment>
                      ))}
                      <button
                        type="button"
                        className={`copy-inline-btn${copiedKey === 'posted-count-id' ? ' copied' : ''}`}
                        onClick={() => void copyValue('posted-count-id', count.id)}
                      >
                        {copiedKey === 'posted-count-id' ? (
                          <IconCheckCircle size={14} />
                        ) : (
                          <IconCopy size={14} />
                        )}
                        <span>
                          {copiedKey === 'posted-count-id'
                            ? 'Đã sao chép mã phiên'
                            : `Sao chép mã phiên (${count.id})`}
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

function InventoryCountsWorkspace() {
  const searchParams = useSearchParams();
  const initialId = searchParams.get('id') ?? '';
  const { isAuthenticated } = useSession();

  if (isAuthenticated) return <InventoryCountsContent initialCountId={initialId} />;
  return (
    <AppShell
      loginTargetHint={
        initialId
          ? `Đăng nhập để mở phiên kiểm kê ${initialId}.`
          : 'Đăng nhập để mở và xử lý phiên kiểm kê.'
      }
    >
      {null}
    </AppShell>
  );
}

export default function InventoryCountsPage() {
  return (
    <Suspense
      fallback={
        <main className="main-container">
          <div className="surface">
            <div className="loading-box" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Đang mở kiểm kê…</span>
            </div>
          </div>
        </main>
      }
    >
      <InventoryCountsWorkspace />
    </Suspense>
  );
}
