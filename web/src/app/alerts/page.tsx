'use client';

import React, {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconBell,
  IconCheckCircle,
  IconChevronDown,
  IconClock,
  IconInfo,
  IconRefresh,
  IconSearch,
  IconShieldAlert,
  IconWarehouse,
  IconWarningTriangle,
  IconX,
} from '@/components/Icons';
import { StockAlertStatusBadge } from '@/components/StatusBadge';
import { useSession } from '@/context/SessionContext';
import {
  ALERTS_PER_PAGE,
  canAcknowledgeStockAlert,
  canSetStockAlertRule,
  filterStockAlerts,
  formatAlertDateTimeVi,
  getLatestAcknowledgement,
  getLatestAlertEvent,
  paginateItems,
  pruneResolvedAlertAckRetries,
  readAlertRetryState,
  RULES_PER_PAGE,
  savePendingAlertAckRetry,
  savePendingAlertRuleRetry,
  STOCK_ALERT_EVENT_META,
  summarizeStockAlerts,
  validateAcknowledgeStockAlertInput,
  validateSetStockAlertRuleInput,
  type StockAlertStatusFilter,
} from '@/lib/alerts';
import { htmartApi } from '@/lib/api';
import { formatNumberVi, generateRequestId } from '@/lib/dependencies';
import { roleAtWarehouse } from '@/lib/warehouse-access';
import { ApiError, formatApiError, isAbortError, isRetryableApiError } from '@/lib/errors';
import type {
  AcknowledgeStockAlertRequest,
  SetStockAlertRuleRequest,
  StockAlert,
  StockAlertEvent,
  StockAlertRule,
  StockAlertsResponse,
} from '@/lib/types';

// Aligned with .desktop-table and .mobile-card-list responsive breakpoint in globals.css.
const MOBILE_ROWS_QUERY = '(max-width: 767px)';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function subscribeMobileRows(onChange: () => void) {
  const media = window.matchMedia(MOBILE_ROWS_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function matchesMobileRows() {
  return window.matchMedia(MOBILE_ROWS_QUERY).matches;
}

function serverMobileRows() {
  return false;
}

function getBrowserSessionStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
    if (el.classList.contains('sr-only')) return false;
    return el.getClientRects().length > 0;
  });
}

function replaceAlertsUrl(warehouseId: string) {
  const url = warehouseId ? `/alerts?warehouse=${encodeURIComponent(warehouseId)}` : '/alerts';
  window.history.replaceState(null, '', url);
}

interface LoadedAlertsState {
  warehouseId: string;
  data: StockAlertsResponse;
}

interface AlertsLoadError {
  warehouseId: string;
  status: number;
  code: string;
  message: string;
}

interface MutationErrorState {
  code: string;
  status: number;
  retryable: boolean;
  message: string;
}

function AlertsPagination({
  label,
  count,
  page,
  pageSize,
  unit,
  onPageChange,
}: {
  label: string;
  count: number;
  page: number;
  pageSize: number;
  unit: string;
  onPageChange: (nextPage: number) => void;
}) {
  const pageCount = Math.ceil(count / pageSize);
  if (pageCount <= 1) return null;
  const first = page <= 1;
  const last = page >= pageCount;
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, count);

  return (
    <nav className="stock-item-pagination" aria-label={label}>
      <span className="tabular" role="status">
        Hiển thị{' '}
        <strong style={{ color: 'var(--text-primary)' }}>
          {formatNumberVi(start)}–{formatNumberVi(end)}
        </strong>{' '}
        / {formatNumberVi(count)} {unit} (Trang {formatNumberVi(page)} / {formatNumberVi(pageCount)})
      </span>
      <div className="stock-item-pagination-controls">
        <button
          type="button"
          className="btn btn-secondary btn-sm tx-action"
          aria-disabled={first || undefined}
          onClick={() => {
            if (!first) onPageChange(page - 1);
          }}
        >
          Trang trước
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm tx-action"
          aria-disabled={last || undefined}
          onClick={() => {
            if (!last) onPageChange(page + 1);
          }}
        >
          Trang sau
        </button>
      </div>
    </nav>
  );
}

function renderEventPill(type: StockAlertEvent['type']) {
  const meta = STOCK_ALERT_EVENT_META[type];
  return (
    <span className={`status-pill ${meta.pillClass}`}>
      {type === 'recovered' ? (
        <IconCheckCircle size={12} />
      ) : type === 'acknowledged' ? (
        <IconClock size={12} />
      ) : type === 'thresholdChanged' ? (
        <IconInfo size={12} />
      ) : (
        <IconAlertCircle size={12} />
      )}
      <span>{meta.label}</span>
    </span>
  );
}

function AlertHistoryTimeline({ alert }: { alert: StockAlert }) {
  return (
    <div className="alerts-history-panel" aria-label={`Lịch sử đợt cảnh báo ${alert.id}`}>
      <div className="alerts-history-head">
        <span className="alerts-history-title">
          Lịch sử đợt <span className="code-text">{alert.id}</span> ({formatNumberVi(alert.history.length)}{' '}
          sự kiện · cũ đến mới)
        </span>
        <span className="report-tz-badge">
          <IconClock size={12} />
          <span>Giờ Việt Nam (UTC+7)</span>
        </span>
      </div>

      {alert.history.length === 0 ? (
        <p className="field-hint">Chưa có sự kiện lịch sử nào cho đợt cảnh báo này.</p>
      ) : (
        <ol className="alerts-history-list">
          {alert.history.map((event, index) => {
            const actorLabel =
              event.type === 'acknowledged'
                ? 'Người xác nhận'
                : event.type === 'thresholdChanged'
                  ? 'Người đổi ngưỡng'
                  : 'Người thực hiện';
            return (
              <li
                key={`${alert.id}-${event.type}-${event.at}-${index}`}
                className="alerts-history-item"
              >
                <div className="alerts-history-item-top">
                  <div className="alerts-history-item-left">
                    {renderEventPill(event.type)}
                    <time className="alerts-history-time tabular" dateTime={event.at}>
                      {formatAlertDateTimeVi(event.at)}
                    </time>
                  </div>
                  <div className="alerts-history-metrics tabular">
                    <span>
                      Tồn: <strong>{formatNumberVi(event.quantity)}</strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Ngưỡng: <strong>{formatNumberVi(event.threshold)}</strong>
                    </span>
                  </div>
                </div>

                {event.actorId || event.note ? (
                  <div className="alerts-history-details">
                    {event.actorId ? (
                      <div className="alerts-history-detail-row">
                        <span className="alerts-history-detail-label">{actorLabel}:</span>
                        <span className="code-text alerts-history-actor">{event.actorId}</span>
                      </div>
                    ) : null}
                    {event.note ? (
                      <div className="alerts-history-detail-row">
                        <span className="alerts-history-detail-label">Ghi chú:</span>
                        <span className="alerts-history-note">{event.note}</span>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

interface AcknowledgeAlertModalProps {
  warehouseId: string;
  alert: StockAlert;
  initialPending: AcknowledgeStockAlertRequest | null;
  submitting: boolean;
  error: MutationErrorState | null;
  checkingList: boolean;
  listError: string | null;
  onSubmit: (note: string) => void;
  onCheckList: () => void;
  onDiscardRetry: () => void;
  onClose: () => void;
}

function AcknowledgeAlertModal({
  warehouseId,
  alert,
  initialPending,
  submitting,
  error,
  checkingList,
  listError,
  onSubmit,
  onCheckList,
  onDiscardRetry,
  onClose,
}: AcknowledgeAlertModalProps) {
  const titleId = useId();
  const noteInputId = useId();
  const noteHintId = useId();
  const noteErrorId = useId();

  const dialogRef = useRef<HTMLDivElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const submittingRef = useRef(submitting);

  onCloseRef.current = onClose;
  submittingRef.current = submitting;

  const [mounted, setMounted] = useState(false);
  const [noteInput, setNoteInput] = useState(initialPending?.note ?? '');
  const [validationError, setValidationError] = useState<string | null>(null);

  const isLockedRetry = Boolean(initialPending);
  const initialLockedRetryRef = useRef(isLockedRetry);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (initialPending) {
      setNoteInput(initialPending.note);
      setValidationError(null);
    }
  }, [initialPending]);

  useEffect(() => {
    if (!mounted) return;

    const appShell = document.getElementById('htmart-app-shell') as
      | (HTMLElement & { inert: boolean })
      | null;
    const prevOverflow = document.body.style.overflow;

    if (appShell) {
      appShell.inert = true;
      appShell.setAttribute('aria-hidden', 'true');
    }
    document.body.style.overflow = 'hidden';

    const frame = window.requestAnimationFrame(() => {
      if (initialLockedRetryRef.current && submitButtonRef.current) {
        submitButtonRef.current.focus();
      } else if (noteInputRef.current) {
        noteInputRef.current.focus();
      } else {
        dialogRef.current?.focus();
      }
    });

    const handleFocusIn = (event: FocusEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const target = event.target;
      if (target instanceof Node && !dialog.contains(target)) {
        const focusables = getFocusableElements(dialog);
        (focusables[0] ?? dialog).focus();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!submittingRef.current) {
          onCloseRef.current();
        }
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const boundary = event.shiftKey ? first : last;
      if (active === boundary || !dialog.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };

    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      if (appShell) {
        appShell.inert = false;
        appShell.removeAttribute('aria-hidden');
      }
    };
  }, [mounted]);

  function handleFormSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || checkingList) return;

    if (initialPending) {
      setValidationError(null);
      onSubmit(initialPending.note);
      return;
    }

    const check = validateAcknowledgeStockAlertInput({
      alertId: alert.id,
      note: noteInput,
      requestId: 'PREVIEW-ID',
    });
    if (!check.ok) {
      setValidationError(check.error);
      noteInputRef.current?.focus();
      return;
    }

    setValidationError(null);
    onSubmit(check.payload.note);
  }

  if (!mounted) return null;

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="modal-header">
          <div>
            <h2 id={titleId} className="modal-title">
              Xác nhận cảnh báo <span className="code-text">{alert.id}</span>
            </h2>
            <p className="modal-subtitle">
              Ghi nhận đã tiếp nhận xử lý đợt tồn thấp. Đợt cảnh báo vẫn theo dõi số dư cho tới khi
              tồn vượt ngưỡng.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm tx-action"
            aria-label="Đóng hộp thoại xác nhận cảnh báo"
            aria-disabled={submitting || undefined}
            onClick={() => {
              if (!submitting) onClose();
            }}
          >
            <IconX size={18} />
          </button>
        </div>

        <form onSubmit={handleFormSubmit} noValidate>
          <div className="modal-body">
            <div className="alerts-confirm-context">
              <div className="alerts-confirm-kv">
                <span className="alerts-confirm-label">Kho</span>
                <span className="status-pill info code-text">{warehouseId}</span>
              </div>
              <div className="alerts-confirm-kv">
                <span className="alerts-confirm-label">SKU</span>
                <strong className="code-text code-wrap">{alert.sku}</strong>
              </div>
              <div className="alerts-confirm-kv">
                <span className="alerts-confirm-label">Tồn hiện tại / Ngưỡng</span>
                <strong className="tabular">
                  {formatNumberVi(alert.quantity)} / {formatNumberVi(alert.threshold)}
                </strong>
              </div>
            </div>

            {initialPending ? (
              <div className="alert alert-warning" role="alert">
                <IconWarningTriangle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-title">Đang giữ nguyên yêu cầu để thử gửi lại an toàn</p>
                  <p className="alert-text">
                    {error?.message ??
                      'Lần gửi trước chưa nhận được phản hồi từ máy chủ. Hệ thống khóa cùng mã yêu cầu và ghi chú để tránh tạo thao tác trùng.'}
                  </p>
                  <p className="alert-text" style={{ marginTop: '4px', fontSize: '12.5px' }}>
                    Mã yêu cầu:{' '}
                    <strong className="code-text code-wrap">{initialPending.requestId}</strong>
                  </p>
                  <div className="alert-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm tx-action"
                      aria-disabled={submitting || checkingList || undefined}
                      onClick={() => {
                        if (!submitting && !checkingList) onCheckList();
                      }}
                    >
                      {checkingList ? 'Đang kiểm tra danh sách…' : 'Kiểm tra lại danh sách'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm tx-action"
                      aria-disabled={submitting || undefined}
                      onClick={() => {
                        if (submitting) return;
                        onDiscardRetry();
                        window.requestAnimationFrame(() => noteInputRef.current?.focus());
                      }}
                    >
                      Hủy thử lại và nhập mới
                    </button>
                  </div>
                </div>
              </div>
            ) : error ? (
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-title">Không thể xác nhận cảnh báo {alert.id}</p>
                  <p className="alert-text">{error.message}</p>
                </div>
              </div>
            ) : null}

            {checkingList ? (
              <p className="field-hint" role="status">Đang kiểm tra danh sách cảnh báo…</p>
            ) : listError ? (
              <p className="field-error" role="alert">Không thể kiểm tra danh sách. {listError}</p>
            ) : null}

            <div className="field-group">
              <label htmlFor={noteInputId} className="field-label">
                Ghi chú xử lý <span style={{ color: 'var(--danger-text)' }}>*</span>
              </label>
              <input
                ref={noteInputRef}
                id={noteInputId}
                type="text"
                className={`input${isLockedRetry ? ' alerts-input-locked' : ''}`}
                placeholder="Ví dụ: Đã đặt hàng bổ sung từ kho tổng"
                maxLength={256}
                value={noteInput}
                readOnly={submitting || isLockedRetry}
                onChange={(event) => {
                  if (submitting || isLockedRetry) return;
                  setNoteInput(event.target.value);
                  if (validationError) setValidationError(null);
                }}
                aria-invalid={Boolean(validationError) || undefined}
                aria-describedby={validationError ? `${noteErrorId} ${noteHintId}` : noteHintId}
                autoComplete="off"
              />
              {validationError ? (
                <p id={noteErrorId} className="field-error" role="alert">
                  {validationError}
                </p>
              ) : null}
              <p id={noteHintId} className="field-hint">
                {isLockedRetry
                  ? 'Ghi chú đang được khóa để thử gửi lại cùng mã yêu cầu chống trùng.'
                  : `Từ 1 đến 256 ký tự trên một dòng (${formatNumberVi(noteInput.trim().length)}/256). Máy chủ tự ghi nhận tài khoản và thời điểm xác nhận.`}
              </p>
            </div>
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-secondary tx-action"
              aria-disabled={submitting || undefined}
              onClick={() => {
                if (!submitting) onClose();
              }}
            >
              {isLockedRetry ? 'Đóng (giữ mã thử lại)' : 'Hủy'}
            </button>
            <button
              ref={submitButtonRef}
              type="submit"
              className="btn btn-primary tx-action"
              aria-disabled={submitting || checkingList || undefined}
              aria-busy={submitting || undefined}
            >
              {submitting ? (
                <>
                  <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                  <span>Đang gửi xác nhận…</span>
                </>
              ) : isLockedRetry ? (
                <span>Thử gửi lại</span>
              ) : (
                <span>Xác nhận cảnh báo</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

function StockAlertsContent({
  warehouseId,
  fallbackWarehouseId,
  onSelectPermittedWarehouse,
  onMutatingChange,
}: {
  warehouseId: string;
  fallbackWarehouseId: string;
  onSelectPermittedWarehouse: (nextWarehouseId: string) => void;
  onMutatingChange: (mutating: boolean) => void;
}) {
  const { token, user, handleUnauthorized: clearSession } = useSession();

  const role = user ? roleAtWarehouse(user, warehouseId) : 'viewer';
  const canSetRule = canSetStockAlertRule(role);
  const canAcknowledge = canAcknowledgeStockAlert(role);

  // List loading state
  const [loaded, setLoaded] = useState<LoadedAlertsState | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<AlertsLoadError | null>(null);

  // Filter, pagination, history expansion
  const [statusFilter, setStatusFilter] = useState<StockAlertStatusFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [alertsPage, setAlertsPage] = useState(1);
  const [rulesPage, setRulesPage] = useState(1);
  const [expandedAlertIds, setExpandedAlertIds] = useState<Set<string>>(() => new Set());
  const isMobileLayout = useSyncExternalStore(subscribeMobileRows, matchesMobileRows, serverMobileRows);

  // Feedback banner for completed actions
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Set rule form + locked retry state
  const [ruleSkuInput, setRuleSkuInput] = useState('');
  const [ruleThresholdInput, setRuleThresholdInput] = useState('');
  const [ruleValidationError, setRuleValidationError] = useState<{
    field: 'sku' | 'threshold' | 'requestId';
    message: string;
  } | null>(null);
  const [ruleSubmitting, setRuleSubmitting] = useState(false);
  const [ruleError, setRuleError] = useState<MutationErrorState | null>(null);
  const [pendingRule, setPendingRule] = useState<SetStockAlertRuleRequest | null>(null);

  // Acknowledge modal + locked retry map keyed by alertId
  const [pendingAcks, setPendingAcks] = useState<Record<string, AcknowledgeStockAlertRequest>>({});
  const [ackModalAlertId, setAckModalAlertId] = useState<string | null>(null);
  const [ackSubmitting, setAckSubmitting] = useState(false);
  const [ackError, setAckError] = useState<MutationErrorState | null>(null);

  // Async guards & focus refs
  const mountedRef = useRef(false);
  const activeWarehouseRef = useRef(warehouseId);
  const listAbortRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);
  const loadingInFlightRef = useRef(false);

  const ruleAbortRef = useRef<AbortController | null>(null);
  const ruleSeqRef = useRef(0);
  const ruleSubmittingRef = useRef(false);

  const ackAbortRef = useRef<AbortController | null>(null);
  const ackSeqRef = useRef(0);
  const ackSubmittingRef = useRef(false);

  const refreshButtonRef = useRef<HTMLButtonElement>(null);
  const ruleSkuInputRef = useRef<HTMLInputElement>(null);
  const ruleThresholdInputRef = useRef<HTMLInputElement>(null);
  const ruleSubmitButtonRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const ackReturnFocusRef = useRef<HTMLElement | null>(null);
  const historyToggleRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const pendingAcksRef = useRef(pendingAcks);
  const ackModalAlertIdRef = useRef(ackModalAlertId);

  activeWarehouseRef.current = warehouseId;
  pendingAcksRef.current = pendingAcks;
  ackModalAlertIdRef.current = ackModalAlertId;

  const handleUnauthorized = useCallback(() => {
    if (mountedRef.current) clearSession();
  }, [clearSession]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      listAbortRef.current?.abort();
      ruleAbortRef.current?.abort();
      ackAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    onMutatingChange(ruleSubmitting || ackSubmitting);
  }, [ruleSubmitting, ackSubmitting, onMutatingChange]);

  const setHistoryToggleRef = useCallback(
    (alertId: string) => (node: HTMLButtonElement | null) => {
      if (node) {
        historyToggleRefs.current.set(alertId, node);
      } else {
        historyToggleRefs.current.delete(alertId);
      }
    },
    [],
  );

  const restoreFocusAfterAckClose = useCallback((alertId: string, succeeded: boolean) => {
    window.requestAnimationFrame(() => {
      if (!mountedRef.current) return;
      if (succeeded) {
        const historyBtn = historyToggleRefs.current.get(alertId);
        if (historyBtn && historyBtn.isConnected) {
          historyBtn.focus();
          return;
        }
        refreshButtonRef.current?.focus();
        return;
      }
      const prev = ackReturnFocusRef.current;
      if (prev && prev.isConnected) {
        prev.focus();
      } else {
        refreshButtonRef.current?.focus();
      }
    });
  }, []);

  const fetchAlerts = useCallback(
    async (
      targetWarehouseId: string,
      options: { preserveLoaded?: boolean } = {},
    ): Promise<StockAlertsResponse | null> => {
      listAbortRef.current?.abort();

      if (!token || !targetWarehouseId) {
        loadingInFlightRef.current = false;
        setLoaded(null);
        setLoadError(null);
        setLoading(false);
        return null;
      }

      const controller = new AbortController();
      listAbortRef.current = controller;
      loadingInFlightRef.current = true;
      const seq = ++listSeqRef.current;

      if (!options.preserveLoaded) {
        setLoaded(null);
      }
      setLoadError(null);
      setLoading(true);

      try {
        const data = await htmartApi.listStockAlerts(token, targetWarehouseId, {
          signal: controller.signal,
          onUnauthorized: () => {
            if (!controller.signal.aborted) handleUnauthorized();
          },
        });
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          seq !== listSeqRef.current ||
          activeWarehouseRef.current !== targetWarehouseId
        ) {
          return null;
        }

        setLoaded({ warehouseId: targetWarehouseId, data });

        // Reconcile any persisted pending ack retries against fresh server alert statuses.
        const currentPendingAcks = pendingAcksRef.current;
        let resolvedAlertIds: string[] = [];
        if (Object.keys(currentPendingAcks).length > 0 && user) {
          const reconciliation = pruneResolvedAlertAckRetries(currentPendingAcks, data.alerts);
          resolvedAlertIds = reconciliation.resolvedAlertIds;
          if (resolvedAlertIds.length > 0) {
            const storage = getBrowserSessionStorage();
            for (const resolvedId of resolvedAlertIds) {
              savePendingAlertAckRetry(storage, user.id, targetWarehouseId, resolvedId, null);
            }
            setPendingAcks(reconciliation.remaining);
          }
        }
        const currentModalId = ackModalAlertIdRef.current;
        if (currentModalId && !data.alerts.some(alert => alert.id === currentModalId && alert.status === 'open')) {
          ackModalAlertIdRef.current = null;
          setAckModalAlertId(null);
          setAckError(null);
          restoreFocusAfterAckClose(currentModalId, true);
          if (!resolvedAlertIds.includes(currentModalId)) resolvedAlertIds.push(currentModalId);
        }
        if (resolvedAlertIds.length > 0) {
          setActionNotice(
            `Danh sách đã cập nhật: đợt ${resolvedAlertIds.join(', ')} không còn ở trạng thái Đang mở.`,
          );
        }

        return data;
      } catch (error) {
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          isAbortError(error) ||
          seq !== listSeqRef.current ||
          activeWarehouseRef.current !== targetWarehouseId
        ) {
          return null;
        }
        const status = error instanceof ApiError ? error.status : 0;
        const code = error instanceof ApiError ? error.code : '';
        if (!options.preserveLoaded || !isRetryableApiError(error)) setLoaded(null);
        setLoadError({
          warehouseId: targetWarehouseId,
          status,
          code,
          message: formatApiError(error, 'alerts'),
        });
        return null;
      } finally {
        if (listAbortRef.current === controller) {
          listAbortRef.current = null;
        }
        if (!controller.signal.aborted && seq === listSeqRef.current) {
          loadingInFlightRef.current = false;
          if (mountedRef.current) {
            setLoading(false);
          }
        }
      }
    },
    [token, user, handleUnauthorized, restoreFocusAfterAckClose],
  );

  // Reset warehouse-scoped state, abort old requests, restore retry state for new warehouse, and load.
  useEffect(() => {
    listAbortRef.current?.abort();
    ruleAbortRef.current?.abort();
    ackAbortRef.current?.abort();
    ruleSeqRef.current += 1;
    ackSeqRef.current += 1;
    ruleSubmittingRef.current = false;
    ackSubmittingRef.current = false;

    setLoaded(null);
    setLoadError(null);
    setStatusFilter('all');
    setSearchInput('');
    setAlertsPage(1);
    setRulesPage(1);
    setExpandedAlertIds(new Set());
    setActionNotice(null);

    setRuleSubmitting(false);
    setRuleError(null);
    setRuleValidationError(null);
    setAckSubmitting(false);
    setAckError(null);
    setAckModalAlertId(null);

    const saved =
      user && warehouseId
        ? readAlertRetryState(getBrowserSessionStorage(), user.id, warehouseId)
        : null;

    if (saved?.pendingRule && canSetRule) {
      setPendingRule(saved.pendingRule);
      setRuleSkuInput(saved.pendingRule.sku);
      setRuleThresholdInput(String(saved.pendingRule.threshold));
    } else {
      setPendingRule(null);
      setRuleSkuInput('');
      setRuleThresholdInput('');
    }

    const restoredAcks = canAcknowledge ? saved?.pendingAcks ?? {} : {};
    pendingAcksRef.current = restoredAcks;
    setPendingAcks(restoredAcks);

    void fetchAlerts(warehouseId);

    return () => {
      listAbortRef.current?.abort();
      ruleAbortRef.current?.abort();
      ackAbortRef.current?.abort();
      loadingInFlightRef.current = false;
      ruleSubmittingRef.current = false;
      ackSubmittingRef.current = false;
    };
  }, [warehouseId, user, canSetRule, canAcknowledge, fetchAlerts]);

  const activeData = useMemo(() => {
    if (!loaded || loaded.warehouseId !== warehouseId) return null;
    return loaded.data;
  }, [loaded, warehouseId]);

  const activeError = loadError?.warehouseId === warehouseId ? loadError : null;
  const isWaiting = loading || (Boolean(warehouseId) && !activeError && activeData === null);

  const alerts = activeData?.alerts ?? [];
  const rules = activeData?.rules ?? [];

  const summary = useMemo(() => summarizeStockAlerts(alerts), [alerts]);
  const filteredAlerts = useMemo(
    () => filterStockAlerts(alerts, { status: statusFilter, query: searchInput }),
    [alerts, statusFilter, searchInput],
  );

  const alertsSlice = useMemo(
    () => paginateItems(filteredAlerts, alertsPage, ALERTS_PER_PAGE),
    [filteredAlerts, alertsPage],
  );

  const rulesSlice = useMemo(
    () => paginateItems(rules, rulesPage, RULES_PER_PAGE),
    [rules, rulesPage],
  );

  // Keep page state synchronized if total count shrinks after a reload or filter change.
  useEffect(() => {
    if (alertsPage !== alertsSlice.page) {
      setAlertsPage(alertsSlice.page);
    }
  }, [alertsPage, alertsSlice.page]);

  useEffect(() => {
    if (rulesPage !== rulesSlice.page) {
      setRulesPage(rulesSlice.page);
    }
  }, [rulesPage, rulesSlice.page]);

  const ackModalAlert = useMemo(
    () => (ackModalAlertId ? alerts.find((item) => item.id === ackModalAlertId) ?? null : null),
    [alerts, ackModalAlertId],
  );

  const pendingAckEntries = useMemo(() => Object.values(pendingAcks), [pendingAcks]);

  const canRefresh = Boolean(token && warehouseId && !isWaiting && !ruleSubmitting && !ackSubmitting);

  function handleRefreshClick() {
    if (!canRefresh || loadingInFlightRef.current) return;
    void fetchAlerts(warehouseId);
  }

  function toggleAlertHistory(alertId: string) {
    setExpandedAlertIds((prev) => {
      const next = new Set(prev);
      if (next.has(alertId)) {
        next.delete(alertId);
      } else {
        next.add(alertId);
      }
      return next;
    });
  }

  function handleStatusFilterChange(nextStatus: StockAlertStatusFilter) {
    setStatusFilter(nextStatus);
    setAlertsPage(1);
  }

  function handleSearchChange(value: string) {
    setSearchInput(value);
    setAlertsPage(1);
  }

  function handleClearAlertFilters() {
    setStatusFilter('all');
    setSearchInput('');
    setAlertsPage(1);
    searchInputRef.current?.focus();
  }

  function handlePrefillRuleFromTable(rule: StockAlertRule) {
    if (!canSetRule || ruleSubmitting || pendingRule) return;
    setRuleSkuInput(rule.sku);
    setRuleThresholdInput(String(rule.threshold));
    setRuleValidationError(null);
    setRuleError(null);
    ruleThresholdInputRef.current?.focus();
    ruleThresholdInputRef.current?.select();
  }

  function handleJumpToRuleForm() {
    if (!canSetRule) return;
    if (pendingRule) {
      ruleSubmitButtonRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      ruleSubmitButtonRef.current?.focus();
    } else {
      ruleSkuInputRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      ruleSkuInputRef.current?.focus();
    }
  }

  async function executeSetRule(payload: SetStockAlertRuleRequest) {
    if (!token || !user || !warehouseId || !canSetRule || ruleSubmittingRef.current) return;

    ruleAbortRef.current?.abort();
    const controller = new AbortController();
    ruleAbortRef.current = controller;
    ruleSubmittingRef.current = true;
    const seq = ++ruleSeqRef.current;
    const targetWarehouse = warehouseId;

    setRuleSubmitting(true);
    setRuleError(null);
    setActionNotice(null);
    savePendingAlertRuleRetry(getBrowserSessionStorage(), user.id, targetWarehouse, payload);

    try {
      const result = await htmartApi.setStockAlertRule(token, targetWarehouse, payload, {
        signal: controller.signal,
        onUnauthorized: () => {
          if (!controller.signal.aborted) handleUnauthorized();
        },
      });
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        seq !== ruleSeqRef.current ||
        activeWarehouseRef.current !== targetWarehouse
      ) {
        return;
      }

      savePendingAlertRuleRetry(getBrowserSessionStorage(), user.id, targetWarehouse, null);
      setPendingRule(null);
      setRuleError(null);
      setRuleValidationError(null);
      setRuleSkuInput('');
      setRuleThresholdInput('');
      setActionNotice(
        `Máy chủ đã ghi nhận yêu cầu đặt ngưỡng ${formatNumberVi(result.threshold)} cho SKU ${result.sku} tại kho ${result.warehouseId}.`,
      );
      void fetchAlerts(targetWarehouse, { preserveLoaded: true });
    } catch (error) {
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        isAbortError(error) ||
        seq !== ruleSeqRef.current ||
        activeWarehouseRef.current !== targetWarehouse
      ) {
        return;
      }
      const status = error instanceof ApiError ? error.status : 0;
      const code = error instanceof ApiError ? error.code : '';
      const retryable = isRetryableApiError(error);
      const message = formatApiError(error, 'alerts');

      if (retryable) {
        setPendingRule(payload);
        setRuleSkuInput(payload.sku);
        setRuleThresholdInput(String(payload.threshold));
      } else if (status !== 401) {
        savePendingAlertRuleRetry(getBrowserSessionStorage(), user.id, targetWarehouse, null);
        setPendingRule(null);
        if (code === 'IDEMPOTENCY_CONFLICT') {
          void fetchAlerts(targetWarehouse, { preserveLoaded: true });
        }
      }

      setRuleError({ code, status, retryable, message });
    } finally {
      if (ruleAbortRef.current === controller) {
        ruleAbortRef.current = null;
      }
      if (!controller.signal.aborted && seq === ruleSeqRef.current) {
        ruleSubmittingRef.current = false;
        if (mountedRef.current) {
          setRuleSubmitting(false);
        }
      }
    }
  }

  function handleRuleFormSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSetRule || ruleSubmittingRef.current || !warehouseId) return;

    if (pendingRule) {
      setRuleValidationError(null);
      void executeSetRule(pendingRule);
      return;
    }

    const requestId = generateRequestId('NGUONG');
    const check = validateSetStockAlertRuleInput({
      sku: ruleSkuInput,
      thresholdText: ruleThresholdInput,
      requestId,
    });
    if (!check.ok) {
      setRuleValidationError({ field: check.field, message: check.error });
      if (check.field === 'sku') {
        ruleSkuInputRef.current?.focus();
      } else if (check.field === 'threshold') {
        ruleThresholdInputRef.current?.focus();
      }
      return;
    }

    setRuleValidationError(null);
    void executeSetRule(check.payload);
  }

  function handleDiscardRuleRetry() {
    if (ruleSubmittingRef.current || !user || !warehouseId) return;
    savePendingAlertRuleRetry(getBrowserSessionStorage(), user.id, warehouseId, null);
    setPendingRule(null);
    setRuleError(null);
    setRuleValidationError(null);
    ruleSkuInputRef.current?.focus();
  }

  function handleOpenAckModal(alertId: string, triggerElement: HTMLElement | null) {
    if (!canAcknowledge || ackSubmittingRef.current) return;
    ackReturnFocusRef.current = triggerElement;
    setAckError(null);
    ackModalAlertIdRef.current = alertId;
    setAckModalAlertId(alertId);
  }

  function handleCloseAckModal() {
    if (ackSubmittingRef.current) return;
    const closingId = ackModalAlertId;
    ackModalAlertIdRef.current = null;
    setAckModalAlertId(null);
    setAckError(null);
    if (closingId) {
      restoreFocusAfterAckClose(closingId, false);
    }
  }

  async function executeAcknowledge(alertId: string, note: string) {
    if (!token || !user || !warehouseId || !canAcknowledge || ackSubmittingRef.current || loadingInFlightRef.current) return;

    const existingPending = pendingAcksRef.current[alertId];
    const payload: AcknowledgeStockAlertRequest = existingPending ?? {
      alertId,
      requestId: generateRequestId('XACNHAN'),
      note,
    };

    ackAbortRef.current?.abort();
    const controller = new AbortController();
    ackAbortRef.current = controller;
    ackSubmittingRef.current = true;
    const seq = ++ackSeqRef.current;
    const targetWarehouse = warehouseId;

    setAckSubmitting(true);
    setAckError(null);
    setActionNotice(null);
    savePendingAlertAckRetry(getBrowserSessionStorage(), user.id, targetWarehouse, alertId, payload);

    try {
      const updated = await htmartApi.acknowledgeStockAlert(token, targetWarehouse, payload, {
        signal: controller.signal,
        onUnauthorized: () => {
          if (!controller.signal.aborted) handleUnauthorized();
        },
      });
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        seq !== ackSeqRef.current ||
        activeWarehouseRef.current !== targetWarehouse
      ) {
        return;
      }

      savePendingAlertAckRetry(getBrowserSessionStorage(), user.id, targetWarehouse, alertId, null);
      setPendingAcks((prev) => {
        if (!(alertId in prev)) return prev;
        const next = { ...prev };
        delete next[alertId];
        return next;
      });
      setAckError(null);
      ackModalAlertIdRef.current = null;
      setAckModalAlertId(null);
      setLoaded((previous) => previous?.warehouseId === targetWarehouse ? {
        ...previous,
        data: { ...previous.data, alerts: previous.data.alerts.map(alert => alert.id === updated.id ? updated : alert) },
      } : previous);
      setExpandedAlertIds((prev) => new Set(prev).add(updated.id));
      setActionNotice(
        `Đã xác nhận đợt cảnh báo ${updated.id} (SKU ${updated.sku}) tại kho ${targetWarehouse}.`,
      );
      restoreFocusAfterAckClose(updated.id, true);
      void fetchAlerts(targetWarehouse, { preserveLoaded: true });
    } catch (error) {
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        isAbortError(error) ||
        seq !== ackSeqRef.current ||
        activeWarehouseRef.current !== targetWarehouse
      ) {
        return;
      }

      const status = error instanceof ApiError ? error.status : 0;
      const code = error instanceof ApiError ? error.code : '';
      const retryable = isRetryableApiError(error);
      const message = formatApiError(error, 'alerts');

      if (retryable) {
        setPendingAcks((prev) => ({ ...prev, [alertId]: payload }));
      } else if (status !== 401) {
        savePendingAlertAckRetry(getBrowserSessionStorage(), user.id, targetWarehouse, alertId, null);
        setPendingAcks((prev) => {
          if (!(alertId in prev)) return prev;
          const next = { ...prev };
          delete next[alertId];
          return next;
        });
        if (
          code === 'STOCK_ALERT_NOT_OPEN' ||
          code === 'STOCK_ALERT_NOT_FOUND' ||
          code === 'IDEMPOTENCY_CONFLICT'
        ) {
          void fetchAlerts(targetWarehouse, { preserveLoaded: true });
        }
      }

      setAckError({ code, status, retryable, message });
    } finally {
      if (ackAbortRef.current === controller) {
        ackAbortRef.current = null;
      }
      if (!controller.signal.aborted && seq === ackSeqRef.current) {
        ackSubmittingRef.current = false;
        if (mountedRef.current) {
          setAckSubmitting(false);
        }
      }
    }
  }

  function handleDiscardAckRetry(alertId: string) {
    if (ackSubmittingRef.current || !user || !warehouseId) return;
    savePendingAlertAckRetry(getBrowserSessionStorage(), user.id, warehouseId, alertId, null);
    setPendingAcks((prev) => {
      if (!(alertId in prev)) return prev;
      const next = { ...prev };
      delete next[alertId];
      return next;
    });
    setAckError(null);
  }

  const displayWarehouse = activeData?.warehouseId || warehouseId;
  const hasActiveFilters = statusFilter !== 'all' || searchInput.trim().length > 0;

  return (
    <div className="section-stack">
      <div className="page-header">
        <div className="page-title-group">
          <div className="page-title-row">
            <h1 className="page-title">Cảnh báo tồn kho</h1>
            {displayWarehouse ? (
              <span className="status-pill info">
                <IconWarehouse size={12} />
                <span className="code-text">{displayWarehouse}</span>
              </span>
            ) : null}
          </div>
          <p className="page-subtitle">
            {canSetRule
              ? `Đặt mức tồn tối thiểu và xử lý cảnh báo tại ${displayWarehouse || 'kho đang chọn'}.`
              : canAcknowledge
                ? `Xác nhận các cảnh báo đang mở tại ${displayWarehouse || 'kho đang chọn'}.`
                : `Xem hàng sắp hết và lịch sử xử lý tại ${displayWarehouse || 'kho đang chọn'} (chỉ xem).`}
          </p>
        </div>

        <div className="page-actions">
          <button
            ref={refreshButtonRef}
            type="button"
            className="btn btn-secondary tx-action"
            onClick={handleRefreshClick}
            aria-disabled={!canRefresh || undefined}
            aria-busy={isWaiting || undefined}
          >
            {isWaiting ? (
              <>
                <span className="spinner spinner-sm" aria-hidden="true" />
                <span>Đang tải…</span>
              </>
            ) : (
              <>
                <IconRefresh size={15} />
                <span>Làm mới</span>
              </>
            )}
          </button>

          {canSetRule && warehouseId && activeError?.status !== 403 ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleJumpToRuleForm}
            >
              <IconBell size={15} />
              <span>Đặt ngưỡng SKU</span>
            </button>
          ) : null}
        </div>
      </div>

      {actionNotice ? (
        <div className="alert alert-success" role="status" aria-live="polite">
          <IconCheckCircle size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-title">Đã cập nhật cảnh báo tồn kho</p>
            <p className="alert-text">{actionNotice}</p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setActionNotice(null)}
            aria-label="Đóng thông báo"
          >
            <IconX size={15} />
          </button>
        </div>
      ) : null}

      {canAcknowledge && pendingAckEntries.length > 0 && !ackModalAlertId && activeError?.status !== 403 ? (
        <div className="alert alert-warning" role="alert">
          <IconWarningTriangle size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-title">
              Có {formatNumberVi(pendingAckEntries.length)} yêu cầu xác nhận chưa nhận phản hồi tại{' '}
              <span className="code-text">{warehouseId}</span>
            </p>
            <p className="alert-text">
              Hệ thống đang giữ nguyên mã yêu cầu và nội dung ghi chú để bạn thử gửi lại an toàn mà
              không tạo xác nhận trùng.
            </p>
            <div className="alert-actions">
              {pendingAckEntries.map((entry) => (
                <button
                  key={entry.alertId}
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={(event) => handleOpenAckModal(entry.alertId, event.currentTarget)}
                >
                  Thử lại xác nhận {entry.alertId}
                </button>
              ))}
              <button
                type="button"
                className="btn btn-secondary btn-sm tx-action"
                aria-disabled={!canRefresh || undefined}
                onClick={() => {
                  refreshButtonRef.current?.focus();
                  handleRefreshClick();
                }}
              >
                Kiểm tra lại danh sách
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {!warehouseId ? (
        <section className="surface">
          <div className="empty-state">
            <div className="empty-icon">
              <IconBell size={20} />
            </div>
            <h2 className="empty-title">Chưa có kho được cấp quyền</h2>
            <p className="empty-desc">
              Danh sách kho từ máy chủ đang trống nên chưa có dữ liệu cảnh báo tồn kho để hiển thị.
            </p>
          </div>
        </section>
      ) : activeError?.status === 403 ? (
        <section className="surface" role="alert">
          <div className="empty-state">
            <div
              className="empty-icon"
              style={{ background: 'var(--danger-bg)', color: 'var(--danger-text)' }}
            >
              <IconShieldAlert size={22} />
            </div>
            <h2 className="empty-title">Không có quyền xem cảnh báo tồn kho tại {warehouseId}</h2>
            <p className="empty-desc">
              Tài khoản <span className="code-text">{user?.id ?? ''}</span> không được cấp quyền truy
              cập dữ liệu cảnh báo tồn kho của kho <span className="code-text">{warehouseId}</span>.
              Hãy chọn kho được phân công.
            </p>
            {fallbackWarehouseId && fallbackWarehouseId !== warehouseId ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onSelectPermittedWarehouse(fallbackWarehouseId)}
              >
                Xem cảnh báo kho {fallbackWarehouseId}
              </button>
            ) : null}
          </div>
        </section>
      ) : (
        <>
          {/* Alerts List Surface */}
          <section className="surface" aria-label={`Danh sách đợt cảnh báo tồn kho tại ${warehouseId}`}>
            <div className="kpi-strip cols-4" style={{ borderBottom: '1px solid var(--border-hairline)' }}>
              <div className="kpi-cell">
                <span className="kpi-label">Đang mở</span>
                <span className={`kpi-value${summary.open > 0 ? ' danger' : ''}`}>
                  {activeData ? formatNumberVi(summary.open) : '—'}
                </span>
              </div>
              <div className="kpi-cell">
                <span className="kpi-label">Đã xác nhận</span>
                <span className={`kpi-value${summary.acknowledged > 0 ? ' warning' : ''}`}>
                  {activeData ? formatNumberVi(summary.acknowledged) : '—'}
                </span>
              </div>
              <div className="kpi-cell">
                <span className="kpi-label">Đã phục hồi</span>
                <span className={`kpi-value${summary.recovered > 0 ? ' success' : ''}`}>
                  {activeData ? formatNumberVi(summary.recovered) : '—'}
                </span>
              </div>
              <div className="kpi-cell">
                <span className="kpi-label">SKU đang đặt ngưỡng</span>
                <span className="kpi-value accent">
                  {activeData ? formatNumberVi(rules.length) : '—'}
                </span>
              </div>
            </div>

            <div className="toolbar">
              <div className="toolbar-group">
                <div className="segmented" role="group" aria-label="Lọc theo trạng thái cảnh báo">
                  {(
                    [
                      { key: 'all', label: 'Tất cả', count: summary.total },
                      { key: 'open', label: 'Đang mở', count: summary.open },
                      { key: 'acknowledged', label: 'Đã xác nhận', count: summary.acknowledged },
                      { key: 'recovered', label: 'Đã phục hồi', count: summary.recovered },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      className="segmented-btn"
                      aria-pressed={statusFilter === item.key}
                      onClick={() => handleStatusFilterChange(item.key)}
                    >
                      <span>{item.label}</span>
                      {activeData ? (
                        <span className="segmented-count">{formatNumberVi(item.count)}</span>
                      ) : null}
                    </button>
                  ))}
                </div>
              </div>

              <div className="toolbar-group alerts-search-group">
                <div className="input-wrap alerts-search-wrap">
                  <span className="input-leading-icon">
                    <IconSearch size={15} />
                  </span>
                  <input
                    ref={searchInputRef}
                    type="text"
                    className="input input-sm has-leading-icon code-text"
                    placeholder="Tìm mã SKU hoặc mã đợt…"
                    aria-label="Tìm nhanh theo mã SKU hoặc mã đợt cảnh báo"
                    value={searchInput}
                    onChange={(event) => handleSearchChange(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
                {hasActiveFilters ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={handleClearAlertFilters}
                  >
                    Xóa lọc
                  </button>
                ) : null}
              </div>
            </div>

            {activeError ? (
              <div className="surface-padded">
                <div className="alert alert-error" role="alert">
                  <IconAlertCircle size={17} className="alert-icon" />
                  <div className="alert-body">
                    <p className="alert-title">
                      Không thể tải danh sách cảnh báo tồn kho tại {warehouseId}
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
                    </div>
                  </div>
                </div>
              </div>
            ) : isWaiting && !activeData ? (
              <div className="loading-box" role="status" aria-live="polite">
                <span className="spinner" aria-hidden="true" />
                <span>Đang tải danh sách cảnh báo tồn kho của {warehouseId}…</span>
              </div>
            ) : alerts.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">
                  <IconBell size={20} />
                </div>
                <h2 className="empty-title">Kho {warehouseId} chưa có đợt cảnh báo tồn thấp</h2>
                <p className="empty-desc">
                  {rules.length > 0
                    ? `Các SKU đang theo dõi tại ${warehouseId} đều có số dư cao hơn ngưỡng cảnh báo.`
                    : canSetRule
                      ? `Chưa có ngưỡng tồn thấp nào được thiết lập tại ${warehouseId}. Hãy đặt ngưỡng theo SKU ở khung bên dưới để hệ thống tự mở cảnh báo khi tồn chạm ngưỡng.`
                      : `Hiện chưa ghi nhận đợt cảnh báo tồn thấp nào tại kho ${warehouseId}.`}
                </p>
              </div>
            ) : filteredAlerts.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">
                  <IconSearch size={19} />
                </div>
                <h2 className="empty-title">Không có đợt cảnh báo phù hợp bộ lọc</h2>
                <p className="empty-desc">
                  Kho <strong className="code-text">{warehouseId}</strong> có{' '}
                  {formatNumberVi(alerts.length)} đợt cảnh báo nhưng không có dòng nào khớp bộ lọc
                  hiện tại.
                </p>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleClearAlertFilters}
                >
                  Xóa lọc để xem tất cả
                </button>
              </div>
            ) : (
              <>
                {!isMobileLayout ? (
                  <div className="table-scroll desktop-table">
                    <table className="data-table alerts-table">
                      <thead>
                        <tr>
                          <th scope="col" style={{ width: '124px' }}>
                            Đợt cảnh báo
                          </th>
                          <th scope="col" style={{ width: '124px' }}>
                            SKU
                          </th>
                          <th scope="col" className="num" style={{ width: '88px' }}>
                            Số dư ghi nhận
                          </th>
                          <th scope="col" className="num" style={{ width: '78px' }}>
                            Ngưỡng
                          </th>
                          <th scope="col" style={{ width: '128px' }}>
                            Trạng thái
                          </th>
                          <th scope="col">
                            Xác nhận &amp; ghi chú
                          </th>
                          <th scope="col" style={{ width: '1%', whiteSpace: 'nowrap' }}>
                            Thao tác
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {alertsSlice.items.map((alert) => {
                          const expanded = expandedAlertIds.has(alert.id);
                          const latestAck = getLatestAcknowledgement(alert);
                          const latestEvent = getLatestAlertEvent(alert);
                          const hasPendingAck = Boolean(pendingAcks[alert.id]);
                          const historyPanelId = `alert-history-${alert.id}`;

                          return (
                            <React.Fragment key={alert.id}>
                              <tr className={expanded ? 'alerts-row-expanded' : undefined}>
                                <td>
                                  <div className="alerts-id-cell">
                                    <strong className="code-text code-wrap">{alert.id}</strong>
                                    {latestEvent ? (
                                      <span className="alerts-time-sub tabular">
                                        {formatAlertDateTimeVi(latestEvent.at)}
                                      </span>
                                    ) : null}
                                  </div>
                                </td>
                                <td className="code-text code-wrap" style={{ fontWeight: 600 }}>
                                  {alert.sku}
                                </td>
                                <td
                                  className={`num${
                                    alert.status !== 'recovered' && alert.quantity <= alert.threshold
                                      ? ' alerts-qty-low'
                                      : ''
                                  }`}
                                  style={{ fontWeight: 700 }}
                                >
                                  {formatNumberVi(alert.quantity)}
                                  {alert.status === 'recovered' ? (
                                    <span className="alerts-time-sub" style={{ display: 'block' }}>Khi phục hồi</span>
                                  ) : null}
                                </td>
                                <td className="num">{formatNumberVi(alert.threshold)}</td>
                                <td>
                                  <StockAlertStatusBadge status={alert.status} />
                                </td>
                                <td>
                                  {latestAck ? (
                                    <div className="alerts-ack-summary">
                                      {latestAck.actorId ? (
                                        <span className="alerts-ack-actor">
                                          <span className="code-text">{latestAck.actorId}</span>
                                          <span className="alerts-time-sub tabular">
                                            {' · '}
                                            {formatAlertDateTimeVi(latestAck.at)}
                                          </span>
                                        </span>
                                      ) : null}
                                      {latestAck.note ? (
                                        <span className="alerts-ack-note">{latestAck.note}</span>
                                      ) : null}
                                    </div>
                                  ) : (
                                    <span style={{ color: 'var(--text-muted)' }}>—</span>
                                  )}
                                </td>
                                <td>
                                  <div className="alerts-row-actions">
                                    {canAcknowledge && alert.status === 'open' ? (
                                      <button
                                        type="button"
                                        className={`btn btn-sm ${hasPendingAck ? 'btn-secondary' : 'btn-primary'}`}
                                        onClick={(event) =>
                                          handleOpenAckModal(alert.id, event.currentTarget)
                                        }
                                      >
                                        {hasPendingAck ? 'Thử lại xác nhận' : 'Xác nhận'}
                                      </button>
                                    ) : null}
                                    <button
                                      ref={setHistoryToggleRef(alert.id)}
                                      type="button"
                                      className="btn btn-secondary btn-sm alerts-history-btn"
                                      aria-expanded={expanded}
                                      aria-controls={historyPanelId}
                                      onClick={() => toggleAlertHistory(alert.id)}
                                    >
                                      <span>Lịch sử ({formatNumberVi(alert.history.length)})</span>
                                      <IconChevronDown
                                        size={14}
                                        className={`alerts-chevron${expanded ? ' open' : ''}`}
                                      />
                                    </button>
                                  </div>
                                </td>
                              </tr>

                              {expanded ? (
                                <tr id={historyPanelId} className="alerts-history-row">
                                  <td colSpan={7}>
                                    <AlertHistoryTimeline alert={alert} />
                                  </td>
                                </tr>
                              ) : null}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div
                    className="mobile-card-list"
                    role="list"
                    aria-label={`Danh sách đợt cảnh báo kho ${warehouseId}`}
                  >
                    {alertsSlice.items.map((alert) => {
                      const expanded = expandedAlertIds.has(alert.id);
                      const latestAck = getLatestAcknowledgement(alert);
                      const latestEvent = getLatestAlertEvent(alert);
                      const hasPendingAck = Boolean(pendingAcks[alert.id]);
                      const historyPanelId = `alert-history-m-${alert.id}`;

                      return (
                        <article key={alert.id} className="mobile-card" role="listitem">
                          <div className="mobile-card-top">
                            <div className="alerts-id-cell">
                              <strong className="code-text code-wrap" style={{ fontSize: '14.5px' }}>
                                {alert.id}
                              </strong>
                              {latestEvent ? (
                                <span className="alerts-time-sub tabular">
                                  {formatAlertDateTimeVi(latestEvent.at)} (UTC+7)
                                </span>
                              ) : null}
                            </div>
                            <StockAlertStatusBadge status={alert.status} />
                          </div>

                          <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                            <div className="mobile-kv">
                              <span className="mobile-kv-label">SKU</span>
                              <strong className="code-text code-wrap">{alert.sku}</strong>
                            </div>
                            <div className="mobile-kv">
                              <span className="mobile-kv-label">
                                {alert.status === 'recovered' ? 'Tồn khi phục hồi' : 'Tồn hiện tại'}
                              </span>
                              <strong
                                className={`tabular${
                                  alert.status !== 'recovered' && alert.quantity <= alert.threshold
                                    ? ' alerts-qty-low'
                                    : ''
                                }`}
                              >
                                {formatNumberVi(alert.quantity)}
                              </strong>
                            </div>
                            <div className="mobile-kv">
                              <span className="mobile-kv-label">Ngưỡng cảnh báo</span>
                              <span className="tabular">{formatNumberVi(alert.threshold)}</span>
                            </div>
                            {latestAck ? (
                              <>
                                {latestAck.actorId ? (
                                  <div className="mobile-kv">
                                    <span className="mobile-kv-label">Người xác nhận</span>
                                    <span className="code-text code-wrap">{latestAck.actorId}</span>
                                  </div>
                                ) : null}
                                {latestAck.note ? (
                                  <div className="mobile-kv">
                                    <span className="mobile-kv-label">Ghi chú</span>
                                    <span className="code-wrap">{latestAck.note}</span>
                                  </div>
                                ) : null}
                              </>
                            ) : null}
                          </div>

                          <div className="alerts-mobile-actions">
                            {canAcknowledge && alert.status === 'open' ? (
                              <button
                                type="button"
                                className={`btn btn-sm ${hasPendingAck ? 'btn-secondary' : 'btn-primary'}`}
                                onClick={(event) => handleOpenAckModal(alert.id, event.currentTarget)}
                              >
                                {hasPendingAck ? 'Thử lại xác nhận' : 'Xác nhận'}
                              </button>
                            ) : null}
                            <button
                              ref={setHistoryToggleRef(alert.id)}
                              type="button"
                              className="btn btn-secondary btn-sm alerts-history-btn"
                              aria-expanded={expanded}
                              aria-controls={historyPanelId}
                              onClick={() => toggleAlertHistory(alert.id)}
                            >
                              <span>Lịch sử ({formatNumberVi(alert.history.length)})</span>
                              <IconChevronDown
                                size={14}
                                className={`alerts-chevron${expanded ? ' open' : ''}`}
                              />
                            </button>
                          </div>

                          {expanded ? (
                            <div id={historyPanelId}>
                              <AlertHistoryTimeline alert={alert} />
                            </div>
                          ) : null}
                        </article>
                      );
                    })}
                  </div>
                )}

                <AlertsPagination
                  label="Phân trang danh sách đợt cảnh báo"
                  count={filteredAlerts.length}
                  page={alertsSlice.page}
                  pageSize={ALERTS_PER_PAGE}
                  unit="đợt cảnh báo"
                  onPageChange={setAlertsPage}
                />
              </>
            )}
          </section>

          {/* Threshold Rules Surface */}
          <section className="surface" aria-label={`Ngưỡng tồn thấp theo SKU tại ${warehouseId}`}>
            <div className="card-section-header">
              <div>
                <h2 className="card-section-title">Ngưỡng tồn thấp theo SKU</h2>
                <p className="card-section-subtitle">
                  {canSetRule
                    ? `Quản lý kho và quản trị đặt ngưỡng tối thiểu (>= 0) cho từng SKU trong danh mục tại ${warehouseId}. Cảnh báo mở ngay khi số dư hiện tại nhỏ hơn hoặc bằng ngưỡng.`
                    : `Danh sách ngưỡng cảnh báo đang áp dụng tại kho ${warehouseId} (chỉ quản lý duyệt hoặc quản trị mới có quyền thay đổi ngưỡng).`}
                </p>
              </div>
              {activeData ? (
                <span className="status-pill neutral tabular">
                  {formatNumberVi(rules.length)} quy tắc
                </span>
              ) : null}
            </div>

            {canSetRule ? (
              <div className="alerts-rule-form-wrap">
                {pendingRule ? (
                  <div className="alert alert-warning" role="alert" style={{ marginBottom: '12px' }}>
                    <IconWarningTriangle size={17} className="alert-icon" />
                    <div className="alert-body">
                      <p className="alert-title">Đang giữ nguyên yêu cầu đặt ngưỡng để thử gửi lại</p>
                      <p className="alert-text">
                        {ruleError?.message ??
                          'Lần đặt ngưỡng trước chưa nhận được phản hồi. Bấm Thử gửi lại để gửi cùng mã yêu cầu chống trùng.'}
                      </p>
                      <p className="alert-text" style={{ marginTop: '4px', fontSize: '12.5px' }}>
                        Mã yêu cầu:{' '}
                        <strong className="code-text code-wrap">{pendingRule.requestId}</strong>
                        {' · '}SKU: <strong className="code-text">{pendingRule.sku}</strong>
                        {' · '}Ngưỡng:{' '}
                        <strong className="tabular">{formatNumberVi(pendingRule.threshold)}</strong>
                      </p>
                      <div className="alert-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm tx-action"
                          aria-disabled={!canRefresh || undefined}
                          onClick={() => {
                            ruleSubmitButtonRef.current?.focus();
                            handleRefreshClick();
                          }}
                        >
                          Kiểm tra lại danh sách
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm tx-action"
                          aria-disabled={ruleSubmitting || undefined}
                          onClick={handleDiscardRuleRetry}
                        >
                          Hủy thử lại và nhập mới
                        </button>
                      </div>
                    </div>
                  </div>
                ) : ruleError ? (
                  <div className="alert alert-error" role="alert" style={{ marginBottom: '12px' }}>
                    <IconAlertCircle size={17} className="alert-icon" />
                    <div className="alert-body">
                      <p className="alert-title">Không thể đặt ngưỡng tồn thấp</p>
                      <p className="alert-text">{ruleError.message}</p>
                    </div>
                  </div>
                ) : null}

                <form className="alerts-rule-form" onSubmit={handleRuleFormSubmit} noValidate>
                  <div className="field-group alerts-rule-field-sku">
                    <label htmlFor="alert-rule-sku" className="field-label">
                      Mã SKU
                    </label>
                    <input
                      ref={ruleSkuInputRef}
                      id="alert-rule-sku"
                      type="text"
                      className={`input input-sm code-text${pendingRule ? ' alerts-input-locked' : ''}`}
                      placeholder="Ví dụ: SP-001"
                      value={ruleSkuInput}
                      readOnly={ruleSubmitting || Boolean(pendingRule)}
                      onChange={(event) => {
                        if (ruleSubmitting || pendingRule) return;
                        setRuleSkuInput(event.target.value);
                        if (ruleValidationError?.field === 'sku') setRuleValidationError(null);
                      }}
                      aria-invalid={ruleValidationError?.field === 'sku' || undefined}
                      aria-describedby={
                        ruleValidationError?.field === 'sku' ? 'alert-rule-error' : undefined
                      }
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>

                  <div className="field-group alerts-rule-field-threshold">
                    <label htmlFor="alert-rule-threshold" className="field-label">
                      Ngưỡng tối thiểu
                    </label>
                    <input
                      ref={ruleThresholdInputRef}
                      id="alert-rule-threshold"
                      type="text"
                      inputMode="numeric"
                      className={`input input-sm tabular${pendingRule ? ' alerts-input-locked' : ''}`}
                      placeholder="0"
                      value={ruleThresholdInput}
                      readOnly={ruleSubmitting || Boolean(pendingRule)}
                      onChange={(event) => {
                        if (ruleSubmitting || pendingRule) return;
                        setRuleThresholdInput(event.target.value);
                        if (ruleValidationError?.field === 'threshold') {
                          setRuleValidationError(null);
                        }
                      }}
                      aria-invalid={ruleValidationError?.field === 'threshold' || undefined}
                      aria-describedby={
                        ruleValidationError?.field === 'threshold' ? 'alert-rule-error' : undefined
                      }
                      autoComplete="off"
                    />
                  </div>

                  <div className="alerts-rule-actions">
                    <button
                      ref={ruleSubmitButtonRef}
                      type="submit"
                      className="btn btn-primary btn-sm tx-action"
                      aria-disabled={ruleSubmitting || undefined}
                      aria-busy={ruleSubmitting || undefined}
                    >
                      {ruleSubmitting ? (
                        <>
                          <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                          <span>Đang lưu ngưỡng…</span>
                        </>
                      ) : pendingRule ? (
                        <span>Thử gửi lại</span>
                      ) : (
                        <span>Lưu ngưỡng</span>
                      )}
                    </button>
                  </div>
                </form>

                {ruleValidationError ? (
                  <p id="alert-rule-error" className="field-error" role="alert" style={{ marginTop: '8px' }}>
                    {ruleValidationError.message}
                  </p>
                ) : null}
              </div>
            ) : null}

            {activeData && rules.length === 0 ? (
              <div className="empty-state" style={{ padding: '26px 16px' }}>
                <p className="empty-desc">
                  Kho <strong className="code-text">{warehouseId}</strong> chưa có SKU nào được đặt
                  ngưỡng tồn thấp.
                </p>
              </div>
            ) : activeData && rules.length > 0 ? (
              <>
                {!isMobileLayout ? (
                  <div className="table-scroll desktop-table">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th scope="col">SKU</th>
                          <th scope="col" className="num" style={{ width: '130px' }}>
                            Tồn hiện tại
                          </th>
                          <th scope="col" className="num" style={{ width: '120px' }}>
                            Ngưỡng áp dụng
                          </th>
                          <th scope="col" style={{ width: '180px' }}>
                            So với ngưỡng
                          </th>
                          {canSetRule ? (
                            <th scope="col" style={{ width: '132px' }}>
                              Thao tác
                            </th>
                          ) : null}
                        </tr>
                      </thead>
                      <tbody>
                        {rulesSlice.items.map((rule) => {
                          const belowOrEqual = rule.quantity <= rule.threshold;
                          return (
                            <tr key={rule.sku}>
                              <td className="code-text code-wrap" style={{ fontWeight: 600 }}>
                                {rule.sku}
                              </td>
                              <td
                                className={`num${belowOrEqual ? ' alerts-qty-low' : ''}`}
                                style={{ fontWeight: 700 }}
                              >
                                {formatNumberVi(rule.quantity)}
                              </td>
                              <td className="num">{formatNumberVi(rule.threshold)}</td>
                              <td>
                                {belowOrEqual ? (
                                  <span className="status-pill error">
                                    <IconAlertCircle size={12} />
                                    <span>Chạm / dưới ngưỡng</span>
                                  </span>
                                ) : (
                                  <span className="status-pill approved">
                                    <IconCheckCircle size={12} />
                                    <span>Trên ngưỡng</span>
                                  </span>
                                )}
                              </td>
                              {canSetRule ? (
                                <td>
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm tx-action"
                                    aria-disabled={ruleSubmitting || Boolean(pendingRule) || undefined}
                                    onClick={() => handlePrefillRuleFromTable(rule)}
                                  >
                                    Sửa ngưỡng
                                  </button>
                                </td>
                              ) : null}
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
                    aria-label={`Danh sách ngưỡng tồn thấp kho ${warehouseId}`}
                  >
                    {rulesSlice.items.map((rule) => {
                      const belowOrEqual = rule.quantity <= rule.threshold;
                      return (
                        <article key={rule.sku} className="mobile-card" role="listitem">
                          <div className="mobile-card-top">
                            <strong className="code-text code-wrap">{rule.sku}</strong>
                            {belowOrEqual ? (
                              <span className="status-pill error">
                                <IconAlertCircle size={12} />
                                <span>Chạm / dưới ngưỡng</span>
                              </span>
                            ) : (
                              <span className="status-pill approved">
                                <IconCheckCircle size={12} />
                                <span>Trên ngưỡng</span>
                              </span>
                            )}
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                            <div className="mobile-kv">
                              <span className="mobile-kv-label">Tồn hiện tại</span>
                              <strong className={`tabular${belowOrEqual ? ' alerts-qty-low' : ''}`}>
                                {formatNumberVi(rule.quantity)}
                              </strong>
                            </div>
                            <div className="mobile-kv">
                              <span className="mobile-kv-label">Ngưỡng áp dụng</span>
                              <span className="tabular">{formatNumberVi(rule.threshold)}</span>
                            </div>
                          </div>
                          {canSetRule ? (
                            <div className="alerts-mobile-actions">
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm tx-action"
                                aria-disabled={ruleSubmitting || Boolean(pendingRule) || undefined}
                                onClick={() => handlePrefillRuleFromTable(rule)}
                              >
                                Sửa ngưỡng
                              </button>
                            </div>
                          ) : null}
                        </article>
                      );
                    })}
                  </div>
                )}

                <AlertsPagination
                  label="Phân trang danh sách quy tắc ngưỡng"
                  count={rules.length}
                  page={rulesSlice.page}
                  pageSize={RULES_PER_PAGE}
                  unit="quy tắc"
                  onPageChange={setRulesPage}
                />
              </>
            ) : null}
          </section>
        </>
      )}

      {ackModalAlert && canAcknowledge ? (
        <AcknowledgeAlertModal
          key={`${warehouseId}:${ackModalAlert.id}`}
          warehouseId={warehouseId}
          alert={ackModalAlert}
          initialPending={pendingAcks[ackModalAlert.id] ?? null}
          submitting={ackSubmitting}
          error={ackError}
          checkingList={loading}
          listError={activeError?.message ?? null}
          onSubmit={(note) => void executeAcknowledge(ackModalAlert.id, note)}
          onCheckList={() => {
            if (!loadingInFlightRef.current && !ackSubmittingRef.current) {
              void fetchAlerts(warehouseId, { preserveLoaded: true });
            }
          }}
          onDiscardRetry={() => handleDiscardAckRetry(ackModalAlert.id)}
          onClose={handleCloseAckModal}
        />
      ) : null}
    </div>
  );
}

function StockAlertsWorkspace() {
  const searchParams = useSearchParams();
  const { warehouses, selectedWarehouseId, selectWarehouse } = useSession();
  const [mutating, setMutating] = useState(false);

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
      replaceAlertsUrl(nextWarehouseId);
    },
    [selectWarehouse],
  );

  return (
    <AppShell
      loginTargetHint={
        queryWarehouse
          ? `Đăng nhập để xem cảnh báo tồn kho của kho ${queryWarehouse}.`
          : 'Đăng nhập để xem cảnh báo tồn kho.'
      }
      warehousePicker={{
        value: permittedFromUrl ?? selectedWarehouseId,
        onChange: handleWarehouseChange,
      }}
      warehousePickerDisabled={mutating}
    >
      <StockAlertsContent
        key={targetWarehouseId}
        warehouseId={targetWarehouseId}
        fallbackWarehouseId={selectedWarehouseId || warehouses[0]?.id || ''}
        onSelectPermittedWarehouse={handleWarehouseChange}
        onMutatingChange={setMutating}
      />
    </AppShell>
  );
}

export default function StockAlertsPage() {
  return (
    <Suspense
      fallback={
        <main className="main-container">
          <div className="surface">
            <div className="loading-box" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Đang chuẩn bị màn hình cảnh báo tồn kho…</span>
            </div>
          </div>
        </main>
      }
    >
      <StockAlertsWorkspace />
    </Suspense>
  );
}
