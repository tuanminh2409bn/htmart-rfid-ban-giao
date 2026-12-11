'use client';

import React, {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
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
  IconCheckCircle,
  IconChevronDown,
  IconClock,
  IconCopy,
  IconDownload,
  IconInfo,
  IconRefresh,
  IconSearch,
  IconShieldAlert,
  IconWarehouse,
  IconWarningTriangle,
  IconX,
} from '@/components/Icons';
import { TagAlertStatusBadge } from '@/components/StatusBadge';
import { useSession } from '@/context/SessionContext';
import { htmartApi } from '@/lib/api';
import { formatNumberVi, generateRequestId } from '@/lib/dependencies';
import { roleAtWarehouse } from '@/lib/warehouse-access';
import { ApiError, formatApiError, isAbortError, isRetryableApiError } from '@/lib/errors';
import { formatReportDateVi, validateReportDateRange } from '@/lib/report';
import {
  buildTagAlertKey,
  calculateTagAlertPageCount,
  canAcknowledgeTagAlert,
  formatTagAlertDateTimeVi,
  formatTagAlertDirection,
  formatTagAlertReason,
  formatTagAlertSource,
  formatTagAlertId,
  formatTagStatusLabel,
  getLatestTagAlertAck,
  readTagAlertAckRetries,
  reconcileTagAlertRetriesWithRows,
  TAG_ALERTS_PAGE_LIMIT,
  validateAcknowledgeTagAlertInput,
  writeTagAlertAckRetries,
  type PendingTagAlertAckRetry,
} from '@/lib/tag-alerts';
import type { TagAlert, TagAlertsResponse, TagAlertStatus } from '@/lib/types';

// Switch to spacious card layout at tablet/mobile widths (<= 960px) so 7 columns never collide.
const COMPACT_ROWS_QUERY = '(max-width: 960px)';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function subscribeMobileRows(onChange: () => void) {
  const media = window.matchMedia(COMPACT_ROWS_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function matchesMobileRows() {
  return window.matchMedia(COMPACT_ROWS_QUERY).matches;
}

const serverMobileRows = () => false;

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

function replaceTagAlertsUrl(warehouseId: string) {
  const url = warehouseId
    ? `/reports/tag-alerts?warehouse=${encodeURIComponent(warehouseId)}`
    : '/reports/tag-alerts';
  window.history.replaceState(null, '', url);
}

type StatusFilterValue = '' | TagAlertStatus;

interface AppliedTagAlertFilters {
  status?: TagAlertStatus;
  fromDate?: string;
  toDate?: string;
}

interface LoadedTagAlertsState {
  key: string;
  warehouseId: string;
  data: TagAlertsResponse;
}

interface TagAlertsLoadError {
  key: string;
  warehouseId: string;
  status: number;
  code: string;
  message: string;
}

function buildReportRequestKey(
  warehouseId: string,
  filters: AppliedTagAlertFilters,
  page: number,
): string {
  return JSON.stringify([
    warehouseId,
    filters.status ?? '',
    filters.fromDate ?? '',
    filters.toDate ?? '',
    page,
  ]);
}

function CopyEpcButton({
  epc,
  onCopied,
}: {
  epc: string;
  onCopied: (message: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(epc);
      } else {
        const temp = document.createElement('textarea');
        temp.value = epc;
        temp.setAttribute('readonly', '');
        temp.style.position = 'fixed';
        temp.style.opacity = '0';
        document.body.appendChild(temp);
        temp.select();
        document.execCommand('copy');
        document.body.removeChild(temp);
      }
      setCopied(true);
      onCopied(`Đã sao chép EPC: ${epc}`);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onCopied('Không thể sao chép tự động. Bạn có thể bôi đen mã EPC để sao chép.');
    }
  }

  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm tag-alerts-copy-btn"
      onClick={handleCopy}
      aria-label={`Sao chép EPC ${epc}`}
      title="Sao chép EPC"
    >
      {copied ? <IconCheckCircle size={13} /> : <IconCopy size={13} />}
      <span>{copied ? 'Đã chép' : 'Chép'}</span>
    </button>
  );
}

function TagAlertDetailPanel({
  alert,
  onCopied,
}: {
  alert: TagAlert;
  onCopied: (message: string) => void;
}) {
  const reasonMeta = formatTagAlertReason(alert.reason);
  const { evidence } = alert;
  const filteredIdentityNote = 'Không hiển thị (chưa xác định hoặc bị lọc theo quyền kho)';

  return (
    <div className="tag-alerts-detail-panel">
      <div className="tag-alerts-detail-grid">
        <div className="tag-alerts-detail-section">
          <h3 className="tag-alerts-detail-heading">Bằng chứng điểm kiểm soát</h3>
          <dl className="tag-alerts-kv-list">
            <div className="tag-alerts-kv-row">
              <dt>Mã cảnh báo / Điểm đọc</dt>
              <dd className="code-text code-wrap">
                {formatTagAlertId(alert.id)} · {evidence.pointId}
              </dd>
            </div>
            <div className="tag-alerts-kv-row">
              <dt>Nguồn dữ liệu</dt>
              <dd>
                <span className="status-pill info">{formatTagAlertSource(alert.source)}</span>
              </dd>
            </div>
            <div className="tag-alerts-kv-row">
              <dt>Mã EPC</dt>
              <dd className="tag-alerts-epc-inline">
                <span className="code-text code-wrap">{evidence.epc}</span>
                <CopyEpcButton epc={evidence.epc} onCopied={onCopied} />
              </dd>
            </div>
            <div className="tag-alerts-kv-row">
              <dt>Lý do cảnh báo</dt>
              <dd>
                <strong>{reasonMeta.label}</strong> — {reasonMeta.detail}
              </dd>
            </div>
            <div className="tag-alerts-kv-row">
              <dt>Đầu đọc / Vùng đọc</dt>
              <dd className="code-text code-wrap">
                {evidence.readerId} / {evidence.zoneId}
              </dd>
            </div>
            <div className="tag-alerts-kv-row">
              <dt>Mã sự kiện</dt>
              <dd className="code-text code-wrap">{evidence.eventId}</dd>
            </div>
            <div className="tag-alerts-kv-row">
              <dt>Chiều đọc / Thời điểm (UTC+7)</dt>
              <dd>
                {formatTagAlertDirection(evidence.direction)} ·{' '}
                <span className="tabular">{formatTagAlertDateTimeVi(evidence.at)}</span>
              </dd>
            </div>
            <div className="tag-alerts-kv-row">
              <dt>Trạng thái tem</dt>
              <dd>{formatTagStatusLabel(evidence.tagStatus)}</dd>
            </div>
            <div className="tag-alerts-kv-row">
              <dt>Mã cá thể</dt>
              <dd>
                {evidence.itemId ? (
                  <span className="code-text code-wrap">{evidence.itemId}</span>
                ) : (
                  <span className="tag-alerts-null-note">{filteredIdentityNote}</span>
                )}
              </dd>
            </div>
            <div className="tag-alerts-kv-row">
              <dt>Mã SKU</dt>
              <dd>
                {evidence.sku ? (
                  <span className="code-text code-wrap">{evidence.sku}</span>
                ) : (
                  <span className="tag-alerts-null-note">{filteredIdentityNote}</span>
                )}
              </dd>
            </div>
            <div className="tag-alerts-kv-row">
              <dt>Kho của cá thể</dt>
              <dd>
                {evidence.itemWarehouseId ? (
                  <span className="code-text code-wrap">{evidence.itemWarehouseId}</span>
                ) : (
                  <span className="tag-alerts-null-note">{filteredIdentityNote}</span>
                )}
              </dd>
            </div>
          </dl>
        </div>

        <div className="tag-alerts-detail-section">
          <h3 className="tag-alerts-detail-heading">
            Lịch sử xử lý ({formatNumberVi(alert.history.length)} mốc)
          </h3>
          <ol className="alerts-history-list">
            {alert.history.map((entry, idx) => (
              <li
                key={`${alert.id}-${entry.type}-${entry.at}-${idx}`}
                className="alerts-history-item"
              >
                <div className="alerts-history-item-top">
                  <span
                    className={`status-pill ${entry.type === 'acknowledged' ? 'approved' : 'error'}`}
                  >
                    {entry.type === 'acknowledged' ? 'Đã xác nhận' : 'Mở cảnh báo'}
                  </span>
                  <span className="alerts-history-time tabular">
                    {formatTagAlertDateTimeVi(entry.at)}
                  </span>
                </div>
                {entry.type === 'acknowledged' ? (
                  <div className="alerts-history-details">
                    <div className="alerts-history-detail-row">
                      <span className="alerts-history-detail-label">Người xác nhận:</span>
                      <span className="code-text">{entry.actorId}</span>
                    </div>
                    <div className="alerts-history-detail-row">
                      <span className="alerts-history-detail-label">Ghi chú:</span>
                      <span className="alerts-history-note">{entry.note}</span>
                    </div>
                  </div>
                ) : (
                  <p className="field-hint" style={{ marginTop: 6 }}>
                    Phát sinh tại điểm đọc <span className="code-text">{evidence.pointId}</span> (giờ Việt
                    Nam, UTC+7).
                  </p>
                )}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

function AcknowledgeTagAlertModal({
  warehouseId,
  alert,
  pendingRetry,
  submitting,
  reloading,
  error,
  onClose,
  onSubmit,
  onReloadReport,
  onRetry,
  onDiscardPending,
}: {
  warehouseId: string;
  alert: TagAlert;
  pendingRetry: PendingTagAlertAckRetry | null;
  submitting: boolean;
  reloading: boolean;
  error: { message: string; retryable: boolean } | null;
  onClose: () => void;
  onSubmit: (requestId: string, note: string) => Promise<void>;
  onReloadReport: () => Promise<void>;
  onRetry: () => Promise<void>;
  onDiscardPending: () => void;
}) {
  const titleId = useId();
  const noteInputId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const locked = Boolean(pendingRetry);
  const [requestId] = useState(() =>
    pendingRetry ? pendingRetry.requestId : generateRequestId('XN-TEM'),
  );
  const [note, setNote] = useState(() => (pendingRetry ? pendingRetry.note : ''));
  const [validationError, setValidationError] = useState<string | null>(null);

  useLayoutEffect(() => {
    const appShell = document.getElementById('htmart-app-shell') as
      | (HTMLElement & { inert: boolean })
      | null;
    if (appShell) {
      appShell.inert = true;
      appShell.setAttribute('aria-hidden', 'true');
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const frame = window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!submitting && !reloading) {
          event.preventDefault();
          onClose();
        }
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = getFocusableElements(dialog);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (!active || active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      if (appShell) {
        appShell.inert = false;
        appShell.removeAttribute('aria-hidden');
      }
    };
  }, [onClose, reloading, submitting]);

  const activeRequestId = pendingRetry ? pendingRetry.requestId : requestId;
  const activeNote = pendingRetry ? pendingRetry.note : note;
  const canRetryNow = Boolean(pendingRetry?.reloadedSinceFailure);
  const reasonMeta = formatTagAlertReason(alert.reason);

  async function handleFormSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting || reloading) return;
    if (pendingRetry) {
      if (canRetryNow) {
        await onRetry();
      }
      return;
    }

    const check = validateAcknowledgeTagAlertInput({
      pointId: alert.evidence.pointId,
      alertId: alert.id,
      requestId: activeRequestId,
      note,
    });
    if (check.error || !check.body) {
      setValidationError(check.error ?? 'Ghi chú xác nhận không hợp lệ.');
      textareaRef.current?.focus();
      return;
    }
    setValidationError(null);
    await onSubmit(check.body.requestId, check.body.note);
  }

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting && !reloading) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="modal-dialog print-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-header">
          <div>
            <h2 id={titleId} className="modal-title">
              Xác nhận cảnh báo tem
            </h2>
            <p className="modal-subtitle">
              Ghi nhận kết quả kiểm tra cho cảnh báo đang mở tại kho{' '}
              <span className="code-text">{warehouseId}</span>.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            aria-label="Đóng hộp thoại xác nhận cảnh báo tem"
            aria-disabled={submitting || reloading}
          >
            <IconX size={18} />
          </button>
        </div>

        <form onSubmit={handleFormSubmit} noValidate>
          <div className="modal-body print-stack-md">
            <div className="alerts-confirm-context">
              <div className="alerts-confirm-kv">
                <span className="alerts-confirm-label">Điểm đọc / Mã cảnh báo</span>
                <span className="code-text code-wrap" style={{ fontWeight: 700 }}>
                  {alert.evidence.pointId} · {formatTagAlertId(alert.id)}
                </span>
              </div>
              <div className="alerts-confirm-kv">
                <span className="alerts-confirm-label">Mã EPC</span>
                <span className="code-text code-wrap">{alert.evidence.epc}</span>
              </div>
              <div className="alerts-confirm-kv">
                <span className="alerts-confirm-label">Lý do / Thời điểm</span>
                <span>
                  {reasonMeta.label} · {formatTagAlertDateTimeVi(alert.evidence.at)}
                </span>
              </div>
              <div className="alerts-confirm-kv">
                <span className="alerts-confirm-label">Mã yêu cầu</span>
                <span className="code-text code-wrap">{activeRequestId}</span>
              </div>
            </div>

            {pendingRetry ? (
              <div className="alert alert-warning" role="alert">
                <IconWarningTriangle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-title">Chưa nhận được phản hồi xác nhận từ máy chủ</p>
                  <p className="alert-text">
                    Yêu cầu <span className="code-text">{pendingRetry.requestId}</span> cho{' '}
                    <span className="code-text">
                      {pendingRetry.pointId}/{formatTagAlertId(pendingRetry.alertId)}
                    </span>{' '}
                    đang được giữ nguyên. Hãy <strong>tải lại báo cáo</strong> trước; nếu cảnh báo vẫn ở trạng
                    thái Đang mở, bấm “Gửi lại cùng xác nhận”.
                  </p>
                  <div className="alert-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm tx-action"
                      onClick={() => void onReloadReport()}
                      aria-disabled={reloading || submitting}
                      aria-busy={reloading}
                    >
                      <IconRefresh size={14} />
                      <span>{reloading ? 'Đang tải lại...' : 'Tải lại báo cáo'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm tx-action"
                      onClick={() => {
                        if (canRetryNow && !submitting && !reloading) {
                          void onRetry();
                        }
                      }}
                      aria-disabled={!canRetryNow || submitting || reloading}
                      aria-busy={submitting}
                    >
                      <span>{submitting ? 'Đang gửi lại...' : 'Gửi lại cùng xác nhận'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={onDiscardPending}
                      aria-disabled={submitting || reloading}
                    >
                      Hủy giữ yêu cầu
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="field-group">
              <label htmlFor={noteInputId} className="field-label">
                Ghi chú kiểm tra / xử lý <span className="required-mark">*</span>
              </label>
              <textarea
                ref={textareaRef}
                id={noteInputId}
                className="textarea"
                rows={3}
                maxLength={256}
                placeholder="Ví dụ: Đã kiểm tra hàng tại cửa kho, tem lạ ngoài danh mục và đã bàn giao đối chiếu."
                value={activeNote}
                onChange={(event) => {
                  if (locked || submitting) return;
                  setNote(event.target.value);
                  if (validationError) setValidationError(null);
                }}
                readOnly={locked || submitting}
                aria-invalid={Boolean(validationError)}
              />
              <div className="print-field-meta">
                <span>1–256 ký tự sau khi bỏ khoảng trắng đầu/cuối, viết trên một dòng.</span>
                <span className="tabular">{activeNote.trim().length}/256</span>
              </div>
              {validationError ? (
                <div className="field-error" role="alert">
                  {validationError}
                </div>
              ) : null}
            </div>

            {error ? (
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-text">{error.message}</p>
                </div>
              </div>
            ) : null}
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onClose}
              aria-disabled={submitting || reloading}
            >
              Hủy
            </button>
            {!locked ? (
              <button
                type="submit"
                className="btn btn-primary tx-action"
                aria-disabled={submitting || reloading}
                aria-busy={submitting}
              >
                <IconCheckCircle size={15} />
                <span>{submitting ? 'Đang xác nhận...' : 'Xác nhận cảnh báo'}</span>
              </button>
            ) : null}
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

function TagAlertsReportContent({
  warehouseId,
  fallbackWarehouseId,
  onSelectPermittedWarehouse,
}: {
  warehouseId: string;
  fallbackWarehouseId: string;
  onSelectPermittedWarehouse: (nextWarehouseId: string) => void;
}) {
  const { token, user, handleUnauthorized } = useSession();
  const isMobileRows = useSyncExternalStore(subscribeMobileRows, matchesMobileRows, serverMobileRows);
  const actorId = user?.id ?? '';
  const canAck = user ? canAcknowledgeTagAlert(roleAtWarehouse(user, warehouseId)) : false;

  // Draft filter inputs.
  const [statusDraft, setStatusDraft] = useState<StatusFilterValue>('');
  const [fromDateDraft, setFromDateDraft] = useState<string>('');
  const [toDateDraft, setToDateDraft] = useState<string>('');
  const [filterError, setFilterError] = useState<{ field: 'fromDate' | 'toDate'; message: string } | null>(
    null,
  );

  // Applied server filters + page.
  const [appliedFilters, setAppliedFilters] = useState<AppliedTagAlertFilters>({});
  const [page, setPage] = useState<number>(1);

  // Loaded report + error strictly keyed by (warehouse, filters, page).
  const [loaded, setLoaded] = useState<LoadedTagAlertsState | null>(null);
  const [loadError, setLoadError] = useState<TagAlertsLoadError | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  // CSV export state.
  const [exporting, setExporting] = useState<boolean>(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Expandable details keyed by composite key: warehouseId::pointId::alertId.
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  // Pending lost-ACK retries scoped by actorId + warehouseId, keyed by composite key.
  const [pendingRetries, setPendingRetries] = useState<Record<string, PendingTagAlertAckRetry>>({});

  // Acknowledge modal state.
  const [ackTarget, setAckTarget] = useState<TagAlert | null>(null);
  const [ackSubmitting, setAckSubmitting] = useState<boolean>(false);
  const [ackError, setAckError] = useState<{ message: string; retryable: boolean } | null>(null);

  // Polite live status & success notice.
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [liveMessage, setLiveMessage] = useState<string>('');

  // Abort & concurrency refs.
  const listAbortRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);
  const exportAbortRef = useRef<AbortController | null>(null);
  const scopeRef = useRef<AbortController | null>(null);
  const pendingRetriesRef = useRef<Record<string, PendingTagAlertAckRetry>>({});
  const ackInFlightRef = useRef(false);
  const prevWarehouseRef = useRef<string>(warehouseId);
  const prevActorRef = useRef<string>(actorId);

  // Focus refs for inputs and modal trigger restoration.
  const fromDateInputRef = useRef<HTMLInputElement>(null);
  const toDateInputRef = useRef<HTMLInputElement>(null);
  const refreshButtonRef = useRef<HTMLButtonElement>(null);
  const ackTriggerRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const lastAckTriggerKeyRef = useRef<string | null>(null);
  const restoreAckFocusRef = useRef<{ key: string | null } | null>(null);

  const announce = useCallback((message: string) => {
    setLiveMessage('');
    window.requestAnimationFrame(() => setLiveMessage(message));
  }, []);

  const activeKey = useMemo(
    () => buildReportRequestKey(warehouseId, appliedFilters, page),
    [appliedFilters, page, warehouseId],
  );

  const persistRetries = useCallback(
    (next: Record<string, PendingTagAlertAckRetry>) => {
      pendingRetriesRef.current = next;
      setPendingRetries(next);
      writeTagAlertAckRetries(getBrowserSessionStorage(), actorId, warehouseId, next);
    },
    [actorId, warehouseId],
  );

  const closeAckModal = useCallback((restoreToRefresh = false) => {
    restoreAckFocusRef.current = { key: restoreToRefresh ? null : lastAckTriggerKeyRef.current };
    lastAckTriggerKeyRef.current = null;
    setAckTarget(null);
    setAckError(null);
  }, []);

  useLayoutEffect(() => {
    const restore = restoreAckFocusRef.current;
    if (ackTarget || !restore) return;
    restoreAckFocusRef.current = null;
    const trigger = restore.key ? ackTriggerRefs.current.get(restore.key) : null;
    if (trigger?.isConnected && !trigger.disabled) trigger.focus();
    else refreshButtonRef.current?.focus();
  }, [ackTarget]);

  useLayoutEffect(() => {
    const scope = new AbortController();
    scopeRef.current = scope;
    const changedActor = prevActorRef.current !== actorId;
    const changedWarehouse = prevWarehouseRef.current !== warehouseId;
    prevActorRef.current = actorId;
    prevWarehouseRef.current = warehouseId;
    setLoaded(null);
    setLoadError(null);
    setLoading(false);
    setExporting(false);
    setExportError(null);
    setExpandedKeys({});
    setAckTarget(null);
    lastAckTriggerKeyRef.current = null;
    restoreAckFocusRef.current = null;
    setAckError(null);
    setAckSubmitting(false);
    setStatusNotice(null);
    setLiveMessage('');
    if (changedActor || changedWarehouse) setPage(1);
    const stored = readTagAlertAckRetries(getBrowserSessionStorage(), actorId, warehouseId);
    pendingRetriesRef.current = stored;
    setPendingRetries(stored);
    return () => {
      scope.abort();
      listAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      exportAbortRef.current = null;
      ackInFlightRef.current = false;
    };
  }, [actorId, token, warehouseId]);

  const fetchReport = useCallback(
    async (
      targetWarehouseId: string,
      targetFilters: AppliedTagAlertFilters,
      targetPage: number,
      options?: { markRetriesReloaded?: boolean },
    ): Promise<TagAlertsResponse | null> => {
      listAbortRef.current?.abort();
      if (!token || !targetWarehouseId) {
        setLoaded(null);
        setLoadError(null);
        setLoading(false);
        return null;
      }

      const controller = new AbortController();
      listAbortRef.current = controller;
      const seq = ++listSeqRef.current;
      const requestKey = buildReportRequestKey(targetWarehouseId, targetFilters, targetPage);
      const isCurrent = () => !controller.signal.aborted && seq === listSeqRef.current;
      const requestOptions = {
        signal: controller.signal,
        onUnauthorized: () => { if (isCurrent()) handleUnauthorized(); },
      };

      setLoading(true);
      setLoadError((prev) => (prev?.key === requestKey ? null : prev));

      try {
        const data = await htmartApi.listTagAlerts(token, targetWarehouseId, {
          status: targetFilters.status,
          fromDate: targetFilters.fromDate,
          toDate: targetFilters.toDate,
          page: targetPage,
          limit: TAG_ALERTS_PAGE_LIMIT,
          ...requestOptions,
        });
        if (!isCurrent()) return null;

        setLoaded({ key: requestKey, warehouseId: targetWarehouseId, data });
        setLoadError(null);

        const rowsByKey = new Map(data.rows.map((row) => [
          buildTagAlertKey(targetWarehouseId, row.evidence.pointId, row.id), row,
        ]));
        if (options?.markRetriesReloaded) {
          // An acknowledged alert may have disappeared from the filtered page.
          const missing = new Set(Object.keys(pendingRetriesRef.current).filter((key) => !rowsByKey.has(key)));
          try {
            let checkPage = 1;
            while (missing.size) {
              const check = await htmartApi.listTagAlerts(token, targetWarehouseId, {
                page: checkPage, limit: 100, ...requestOptions,
              });
              if (!isCurrent()) return null;
              for (const row of check.rows) {
                const key = buildTagAlertKey(targetWarehouseId, row.evidence.pointId, row.id);
                if (missing.delete(key)) rowsByKey.set(key, row);
              }
              if (!check.rows.length || checkPage * check.limit >= check.total) break;
              checkPage += 1;
            }
          } catch {
            // Only alerts observed in a successful response can be reconciled.
          }
        }
        if (!isCurrent()) return null;

        const currentPending = pendingRetriesRef.current;
        if (Object.keys(currentPending).length > 0) {
          const { next, resolvedKeys } = reconcileTagAlertRetriesWithRows(
            currentPending,
            Array.from(rowsByKey.values()),
            targetWarehouseId,
            Boolean(options?.markRetriesReloaded),
          );
          persistRetries(next);
          if (resolvedKeys.length > 0) {
            setStatusNotice('Đã đồng bộ từ máy chủ: cảnh báo đã được xác nhận trước khi mất phản hồi.');
            const openDialogKey = lastAckTriggerKeyRef.current;
            if (openDialogKey && resolvedKeys.includes(openDialogKey)) closeAckModal(true);
          }
        }

        return data;
      } catch (err) {
        if (!isCurrent() || isAbortError(err)) return null;
        const status = err instanceof ApiError ? err.status : 0;
        const code = err instanceof ApiError ? err.code : 'UNKNOWN';
        // On 403, immediately wipe previous warehouse data from state.
        if (status === 403) {
          setLoaded(null);
          setExpandedKeys({});
          setAckTarget(null);
        }
        setLoadError({
          key: requestKey,
          warehouseId: targetWarehouseId,
          status,
          code,
          message: formatApiError(err, 'tag-alerts'),
        });
        return null;
      } finally {
        if (!controller.signal.aborted && seq === listSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [closeAckModal, handleUnauthorized, persistRetries, token],
  );

  // Trigger report load when warehouse, applied filters, or page change; abort on cleanup.
  useEffect(() => {
    setExporting(false);
    setExportError(null);
    void fetchReport(warehouseId, appliedFilters, page);
    return () => {
      listAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      exportAbortRef.current = null;
    };
  }, [appliedFilters, fetchReport, page, warehouseId]);

  const activeReport = useMemo(() => {
    if (!loaded || loaded.key !== activeKey || loaded.warehouseId !== warehouseId) return null;
    return loaded.data;
  }, [activeKey, loaded, warehouseId]);

  const activeError =
    loadError && loadError.key === activeKey && loadError.warehouseId === warehouseId
      ? loadError
      : null;

  const isWaiting = loading || (Boolean(warehouseId) && !activeError && activeReport === null);
  const rows = activeReport?.rows ?? [];
  const total = activeReport?.total ?? 0;
  const pageCount = calculateTagAlertPageCount(total, activeReport?.limit ?? TAG_ALERTS_PAGE_LIMIT);
  const hasSimulationSource = rows.some((row) => row.source === 'simulation');
  const hasActiveFilters = Boolean(
    appliedFilters.status || appliedFilters.fromDate || appliedFilters.toDate,
  );
  const hasAppliedDates = Boolean(appliedFilters.fromDate && appliedFilters.toDate);
  const hasDraftDates = Boolean(fromDateDraft.trim() || toDateDraft.trim());

  const canRefresh = Boolean(token && warehouseId && !loading);
  const canExport = Boolean(token && activeReport && !isWaiting && !exporting && !activeError);

  function handleFilterSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fromBad = fromDateInputRef.current?.validity?.badInput;
    const toBad = toDateInputRef.current?.validity?.badInput;
    if (fromBad) {
      setFilterError({
        field: 'fromDate',
        message: 'Từ ngày không hợp lệ. Vui lòng nhập đúng định dạng YYYY-MM-DD.',
      });
      fromDateInputRef.current?.focus();
      return;
    }
    if (toBad) {
      setFilterError({
        field: 'toDate',
        message: 'Đến ngày không hợp lệ. Vui lòng nhập đúng định dạng YYYY-MM-DD.',
      });
      toDateInputRef.current?.focus();
      return;
    }

    const dateCheck = validateReportDateRange(fromDateDraft, toDateDraft);
    if (!dateCheck.ok) {
      setFilterError({ field: dateCheck.field, message: dateCheck.message });
      if (dateCheck.field === 'fromDate') {
        fromDateInputRef.current?.focus();
      } else {
        toDateInputRef.current?.focus();
      }
      return;
    }

    setFilterError(null);
    setExportError(null);
    const nextFilters: AppliedTagAlertFilters = {
      ...(statusDraft ? { status: statusDraft } : {}),
      ...(dateCheck.fromDate && dateCheck.toDate
        ? { fromDate: dateCheck.fromDate, toDate: dateCheck.toDate }
        : {}),
    };

    const sameFilters =
      (appliedFilters.status ?? '') === (nextFilters.status ?? '') &&
      (appliedFilters.fromDate ?? '') === (nextFilters.fromDate ?? '') &&
      (appliedFilters.toDate ?? '') === (nextFilters.toDate ?? '');

    if (sameFilters && page === 1) {
      void fetchReport(warehouseId, nextFilters, 1, { markRetriesReloaded: true });
      return;
    }
    setAppliedFilters(nextFilters);
    setPage(1);
  }

  function handleClearDates() {
    setFromDateDraft('');
    setToDateDraft('');
    if (fromDateInputRef.current) fromDateInputRef.current.value = '';
    if (toDateInputRef.current) toDateInputRef.current.value = '';
    setFilterError(null);
    setExportError(null);
    if (appliedFilters.fromDate || appliedFilters.toDate) {
      setAppliedFilters(appliedFilters.status ? { status: appliedFilters.status } : {});
      setPage(1);
    }
  }

  function handleClearAllFilters() {
    setStatusDraft('');
    setFromDateDraft('');
    setToDateDraft('');
    if (fromDateInputRef.current) fromDateInputRef.current.value = '';
    if (toDateInputRef.current) toDateInputRef.current.value = '';
    setFilterError(null);
    setExportError(null);
    setAppliedFilters({});
    setPage(1);
  }

  function toggleRowExpanded(rowKey: string) {
    setExpandedKeys((prev) => ({
      ...prev,
      [rowKey]: !prev[rowKey],
    }));
  }

  async function handleExportCsv() {
    if (!token || !canExport || exportAbortRef.current) return;
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExporting(true);
    setExportError(null);

    try {
      const result = await htmartApi.exportTagAlertsCsv(token, warehouseId, {
        status: appliedFilters.status,
        fromDate: appliedFilters.fromDate,
        toDate: appliedFilters.toDate,
        signal: controller.signal,
        onUnauthorized: () => { if (!controller.signal.aborted) handleUnauthorized(); },
      });
      if (controller.signal.aborted) return;

      const blob = new Blob([result.csv], { type: 'text/csv;charset=utf-8' });
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = result.filename || `tag-alerts-${warehouseId}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
      announce(`Đã tải xuống tệp ${link.download}.`);
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      setExportError(formatApiError(err, 'tag-alerts'));
    } finally {
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null;
        setExporting(false);
      }
    }
  }

  function openAckModal(alert: TagAlert) {
    const key = buildTagAlertKey(warehouseId, alert.evidence.pointId, alert.id);
    lastAckTriggerKeyRef.current = key;
    setAckError(null);
    setAckTarget(alert);
  }

  async function executeAcknowledge(alert: TagAlert, requestId: string, note: string) {
    const signal = scopeRef.current?.signal;
    if (!token || !signal || signal.aborted || !canAck || alert.status !== 'open' || ackInFlightRef.current) return;
    const key = buildTagAlertKey(warehouseId, alert.evidence.pointId, alert.id);
    const pending = pendingRetriesRef.current[key];
    if (pending && (!pending.reloadedSinceFailure || pending.requestId !== requestId || pending.note !== note)) return;

    ackInFlightRef.current = true;
    setAckSubmitting(true);
    setAckError(null);
    persistRetries({
      ...pendingRetriesRef.current,
      [key]: {
        actorId, warehouseId, pointId: alert.evidence.pointId, alertId: alert.id, requestId, note,
        reloadedSinceFailure: false, savedAt: new Date().toISOString(),
      },
    });

    function clearRetry() {
      const next = { ...pendingRetriesRef.current };
      delete next[key];
      persistRetries(next);
    }

    try {
      const updated = await htmartApi.acknowledgeTagAlert(
        token,
        warehouseId,
        {
          pointId: alert.evidence.pointId,
          alertId: alert.id,
          requestId,
          note,
        },
        { signal, onUnauthorized: () => { if (!signal.aborted) handleUnauthorized(); } },
      );
      if (signal.aborted) return;

      clearRetry();

      setExpandedKeys((prev) => ({ ...prev, [key]: true }));
      const latestAck = getLatestTagAlertAck(updated);
      setStatusNotice(
        latestAck
          ? `Đã xác nhận cảnh báo ${updated.evidence.pointId}/${formatTagAlertId(updated.id)} bởi ${latestAck.actorId} lúc ${formatTagAlertDateTimeVi(latestAck.at)}.`
          : `Đã xác nhận cảnh báo ${updated.evidence.pointId}/${formatTagAlertId(updated.id)}.`,
      );
      announce(`Đã xác nhận cảnh báo ${formatTagAlertId(updated.id)}.`);
      closeAckModal(true);

      // Reload report from backend so status, actor, and timestamp strictly reflect server history.
      await fetchReport(warehouseId, appliedFilters, page, { markRetriesReloaded: true });
    } catch (err) {
      if (signal.aborted) return;
      if (isRetryableApiError(err)) {
        setAckError({
          message: formatApiError(err, 'tag-alerts'),
          retryable: true,
        });
      } else {
        clearRetry();
        setAckError({
          message: formatApiError(err, 'tag-alerts'),
          retryable: false,
        });
        if (err instanceof ApiError && err.status === 409) {
          await fetchReport(warehouseId, appliedFilters, page, { markRetriesReloaded: true });
        }
      }
    } finally {
      if (!signal.aborted) {
        ackInFlightRef.current = false;
        setAckSubmitting(false);
      }
    }
  }

  const pendingRetriesList = Object.values(pendingRetries);
  const ackTargetKey = ackTarget
    ? buildTagAlertKey(warehouseId, ackTarget.evidence.pointId, ackTarget.id)
    : null;
  const activePendingForModal = ackTargetKey ? (pendingRetries[ackTargetKey] ?? null) : null;

  return (
    <div className="section-stack tag-alerts-page">
      <div className="sr-only" role="status" aria-live="polite">
        {liveMessage}
      </div>

      {/* Page Header */}
      <div className="page-header">
        <div className="page-title-group">
          <div className="page-title-row">
            <h1 className="page-title">Cảnh báo tem</h1>
            {warehouseId ? (
              <span className="status-pill neutral">
                <IconWarehouse size={13} />
                <span className="code-text">{warehouseId}</span>
              </span>
            ) : null}
            {hasSimulationSource ? (
              <span className="status-pill info">Mô phỏng</span>
            ) : null}
          </div>
          <p className="page-subtitle">
            {hasAppliedDates && appliedFilters.fromDate && appliedFilters.toDate ? (
              <>
                Cảnh báo tem tại kho{' '}
                <span className="code-text">{warehouseId}</span> từ{' '}
                <strong>{formatReportDateVi(appliedFilters.fromDate)}</strong> đến{' '}
                <strong>{formatReportDateVi(appliedFilters.toDate)}</strong>.
              </>
            ) : (
              <>
                Theo dõi và xác nhận cảnh báo tem từ điểm kiểm soát tại kho{' '}
                <span className="code-text">{warehouseId || 'đang chọn'}</span>.
              </>
            )}
          </p>
        </div>

        <div className="page-actions">
          <button
            ref={refreshButtonRef}
            type="button"
            className="btn btn-secondary tx-action"
            onClick={() => {
              if (canRefresh) {
                void fetchReport(warehouseId, appliedFilters, page, { markRetriesReloaded: true });
              }
            }}
            aria-disabled={!canRefresh || undefined}
            aria-busy={loading}
          >
            <IconRefresh size={15} />
            <span>{loading ? 'Đang tải...' : 'Làm mới'}</span>
          </button>

          <button
            type="button"
            className="btn btn-primary tx-action"
            onClick={() => void handleExportCsv()}
            aria-disabled={!canExport || undefined}
            aria-busy={exporting}
          >
            <IconDownload size={15} />
            <span>{exporting ? 'Đang tải CSV...' : 'Tải CSV'}</span>
          </button>
        </div>
      </div>

      {/* Status Notice / Export Error / Pending Lost-ACK Recovery Banner */}
      {statusNotice ? (
        <div className="alert alert-success" role="status">
          <IconCheckCircle size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-text">{statusNotice}</p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setStatusNotice(null)}
            aria-label="Đóng thông báo"
          >
            <IconX size={15} />
          </button>
        </div>
      ) : null}

      {exportError ? (
        <div className="alert alert-error" role="alert">
          <IconAlertCircle size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-title">Không thể tải tệp CSV cảnh báo tem</p>
            <p className="alert-text">{exportError}</p>
          </div>
        </div>
      ) : null}

      {canAck && pendingRetriesList.length > 0 && !ackTarget && activeError?.status !== 403 ? (
        <div className="alert alert-warning" role="alert">
          <IconWarningTriangle size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-title">
              Có {formatNumberVi(pendingRetriesList.length)} lượt xác nhận chưa rõ phản hồi từ máy chủ
            </p>
            <p className="alert-text">
              Hãy tải lại báo cáo trước khi gửi lại cùng mã yêu cầu để tránh gửi thừa hoặc lệch lịch sử.
            </p>
            <div className="alert-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm tx-action"
                onClick={() =>
                  void fetchReport(warehouseId, appliedFilters, page, { markRetriesReloaded: true })
                }
                aria-disabled={loading}
              >
                <IconRefresh size={14} />
                <span>Tải lại báo cáo để đối chiếu</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Main Content Area: Empty Warehouse / 403 Out-of-Scope / Active Report */}
      {!warehouseId ? (
        <div className="surface">
          <div className="empty-state">
            <div className="empty-icon">
              <IconShieldAlert size={22} />
            </div>
            <h2 className="empty-title">Chưa có kho được cấp quyền</h2>
            <p className="empty-desc">
              Liên hệ quản trị viên để được cấp quyền xem kho.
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
            <h2 className="empty-title">Không có quyền xem cảnh báo tem kho {warehouseId}</h2>
            <p className="empty-desc">
              Tài khoản <span className="code-text">{user?.id ?? ''}</span> không được cấp quyền đọc cảnh
              báo tem tại kho <span className="code-text">{warehouseId}</span>. Hãy chọn kho được phân công.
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
        <section className="surface" aria-label={`Danh sách cảnh báo tem của kho ${warehouseId}`}>
          {/* Filter Bar */}
          <div className="report-filter-bar">
            <form className="report-filter-form tag-alerts-filter-form" onSubmit={handleFilterSubmit} noValidate>
              <div className="report-filter-field tag-alerts-status-field">
                <label htmlFor="tag-alerts-status-filter" className="report-filter-label">
                  Trạng thái
                </label>
                <select
                  id="tag-alerts-status-filter"
                  className="input input-sm"
                  value={statusDraft}
                  onChange={(event) => setStatusDraft(event.target.value as StatusFilterValue)}
                >
                  <option value="">Tất cả trạng thái</option>
                  <option value="open">Đang mở</option>
                  <option value="acknowledged">Đã xác nhận</option>
                </select>
              </div>

              <div className="report-filter-field date">
                <label htmlFor="tag-alerts-from-date" className="report-filter-label">
                  Từ ngày
                </label>
                <input
                  ref={fromDateInputRef}
                  id="tag-alerts-from-date"
                  type="date"
                  className="input input-sm report-date-input"
                  value={fromDateDraft}
                  onChange={(event) => {
                    setFromDateDraft(event.target.value);
                    if (filterError) setFilterError(null);
                  }}
                  aria-invalid={filterError?.field === 'fromDate' ? true : undefined}
                  aria-describedby={filterError ? 'tag-alerts-filter-error' : 'tag-alerts-tz-hint'}
                />
              </div>

              <div className="report-filter-field date">
                <label htmlFor="tag-alerts-to-date" className="report-filter-label">
                  Đến ngày
                </label>
                <input
                  ref={toDateInputRef}
                  id="tag-alerts-to-date"
                  type="date"
                  className="input input-sm report-date-input"
                  value={toDateDraft}
                  onChange={(event) => {
                    setToDateDraft(event.target.value);
                    if (filterError) setFilterError(null);
                  }}
                  aria-invalid={filterError?.field === 'toDate' ? true : undefined}
                  aria-describedby={filterError ? 'tag-alerts-filter-error' : 'tag-alerts-tz-hint'}
                />
              </div>

              <div className="report-filter-actions">
                <button type="submit" className="btn btn-primary btn-sm tx-action" aria-disabled={loading}>
                  <IconSearch size={14} />
                  <span>Lọc</span>
                </button>
                {hasDraftDates || hasAppliedDates ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleClearDates}
                  >
                    Xóa lọc ngày
                  </button>
                ) : null}
                {hasActiveFilters || statusDraft || hasDraftDates ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={handleClearAllFilters}
                  >
                    Xóa bộ lọc
                  </button>
                ) : null}
              </div>
            </form>

            {filterError ? (
              <div id="tag-alerts-filter-error" className="report-filter-validation" role="alert">
                <IconAlertCircle size={15} />
                <span>{filterError.message}</span>
              </div>
            ) : null}

            <div className="report-filter-meta" id="tag-alerts-tz-hint">
              <span>
                Khoảng ngày tính theo giờ Việt Nam (UTC+7), cần chọn đủ cả <strong>Từ ngày</strong> và{' '}
                <strong>Đến ngày</strong> hoặc bỏ trống cả hai.
              </span>
              {activeReport ? (
                <span className="tabular">
                  Tổng: <strong>{formatNumberVi(total)}</strong> cảnh báo
                  {!canAck ? ' · Chế độ chỉ xem (có thể xuất CSV)' : ''}
                </span>
              ) : null}
            </div>
          </div>

          {/* Non-403 Load Error */}
          {activeError ? (
            <div className="surface-padded">
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-title">Không tải được báo cáo cảnh báo tem</p>
                  <p className="alert-text">{activeError.message}</p>
                  <div className="alert-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void fetchReport(warehouseId, appliedFilters, page)}
                    >
                      <IconRefresh size={14} />
                      <span>Thử tải lại</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : isWaiting ? (
            <div className="surface-padded">
              <div className="print-loading-box" role="status">
                <IconClock size={16} />
                <span>Đang tải danh sách cảnh báo tem cho kho {warehouseId}...</span>
              </div>
            </div>
          ) : rows.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">
                <IconShieldAlert size={22} />
              </div>
              <h2 className="empty-title">Không có cảnh báo tem phù hợp</h2>
              <p className="empty-desc">
                {hasActiveFilters
                  ? 'Không tìm thấy cảnh báo tem nào khớp bộ lọc trạng thái hoặc khoảng ngày đang chọn.'
                  : `Kho ${warehouseId} hiện chưa có cảnh báo tem nào được ghi nhận.`}
              </p>
              {hasActiveFilters ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={handleClearAllFilters}>
                  Xóa bộ lọc để xem toàn bộ
                </button>
              ) : null}
            </div>
          ) : (
            <>
              {/* Viewer hint inside report */}
              {!canAck ? (
                <div className="tag-alerts-readonly-bar" role="status">
                  <IconInfo size={15} />
                  <span>
                    Vai trò chỉ xem: bạn có thể xem chi tiết bằng chứng, lịch sử xác nhận và tải tệp CSV
                    trong kho được cấp quyền.
                  </span>
                </div>
              ) : null}

              {/* Desktop Table (> 960px) */}
              {!isMobileRows ? (
                <div className="table-scroll tag-alerts-desktop-table">
                  <table className="data-table tag-alerts-table">
                    <thead>
                      <tr>
                        <th>EPC &amp; Cảnh báo</th>
                        <th>Lý do</th>
                        <th>Điểm đọc &amp; Chiều</th>
                        <th>Thời điểm (UTC+7)</th>
                        <th>Trạng thái</th>
                        <th>Người xác nhận</th>
                        <th style={{ textAlign: 'right' }}>Thao tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((alert) => {
                        const rowKey = buildTagAlertKey(warehouseId, alert.evidence.pointId, alert.id);
                        const expanded = Boolean(expandedKeys[rowKey]);
                        const reasonMeta = formatTagAlertReason(alert.reason);
                        const latestAck = getLatestTagAlertAck(alert);
                        const pendingForRow = pendingRetries[rowKey];
                        const canAckRow = canAck && alert.status === 'open';

                        return (
                          <React.Fragment key={rowKey}>
                            <tr className={expanded ? 'alerts-row-expanded' : undefined}>
                              <td>
                                <div className="tag-alerts-epc-cell">
                                  <span className="code-text code-wrap tag-alerts-epc-value">
                                    {alert.evidence.epc}
                                  </span>
                                  <div className="tag-alerts-sub-row">
                                    <span className="code-text tag-alerts-id-badge">{formatTagAlertId(alert.id)}</span>
                                    <CopyEpcButton epc={alert.evidence.epc} onCopied={announce} />
                                  </div>
                                </div>
                              </td>
                              <td>
                                <div className="tag-alerts-reason-cell">
                                  <strong>{reasonMeta.label}</strong>
                                  <span className="tag-alerts-source-chip">
                                    {formatTagAlertSource(alert.source)}
                                  </span>
                                </div>
                              </td>
                              <td>
                                <div className="tag-alerts-point-cell">
                                  <span className="code-text" style={{ fontWeight: 600 }}>
                                    {alert.evidence.pointId}
                                  </span>
                                  <span className="tag-alerts-meta-line">
                                    {formatTagAlertDirection(alert.evidence.direction)}
                                  </span>
                                </div>
                              </td>
                              <td className="tabular tag-alerts-time-cell">
                                {formatTagAlertDateTimeVi(alert.evidence.at)}
                              </td>
                              <td>
                                <div className="tag-alerts-status-cell">
                                  <TagAlertStatusBadge status={alert.status} />
                                  {pendingForRow ? (
                                    <span className="tag-alerts-pending-tag">Chờ đối chiếu ACK</span>
                                  ) : null}
                                </div>
                              </td>
                              <td>
                                {latestAck ? (
                                  <div className="alerts-ack-summary">
                                    <span className="alerts-ack-actor code-text">{latestAck.actorId}</span>
                                    <span className="alerts-time-sub tabular">
                                      {formatTagAlertDateTimeVi(latestAck.at)}
                                    </span>
                                  </div>
                                ) : (
                                  <span style={{ color: 'var(--text-muted)' }}>—</span>
                                )}
                              </td>
                              <td>
                                <div className="alerts-row-actions">
                                  {canAckRow ? (
                                    <button
                                      ref={(el) => {
                                        ackTriggerRefs.current.set(rowKey, el);
                                      }}
                                      type="button"
                                      className="btn btn-primary btn-sm"
                                      onClick={() => openAckModal(alert)}
                                    >
                                      {pendingForRow ? 'Đối chiếu ACK' : 'Xác nhận'}
                                    </button>
                                  ) : null}
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm alerts-history-btn"
                                    onClick={() => toggleRowExpanded(rowKey)}
                                    aria-expanded={expanded}
                                    aria-label={`${expanded ? 'Thu gọn' : 'Xem'} chi tiết cảnh báo ${alert.evidence.pointId} ${formatTagAlertId(alert.id)}`}
                                  >
                                    <span>Chi tiết</span>
                                    <IconChevronDown
                                      size={14}
                                      className={`alerts-chevron${expanded ? ' open' : ''}`}
                                    />
                                  </button>
                                </div>
                              </td>
                            </tr>
                            {expanded ? (
                              <tr className="alerts-history-row">
                                <td colSpan={7}>
                                  <TagAlertDetailPanel alert={alert} onCopied={announce} />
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
                /* Tablet & Mobile Cards (<= 960px) */
                <div className="tag-alerts-card-list">
                  {rows.map((alert) => {
                    const rowKey = buildTagAlertKey(warehouseId, alert.evidence.pointId, alert.id);
                    const expanded = Boolean(expandedKeys[rowKey]);
                    const reasonMeta = formatTagAlertReason(alert.reason);
                    const latestAck = getLatestTagAlertAck(alert);
                    const pendingForRow = pendingRetries[rowKey];
                    const canAckRow = canAck && alert.status === 'open';

                    return (
                      <article key={rowKey} className="mobile-card tag-alerts-mobile-card">
                        <div className="mobile-card-top">
                          <div>
                            <div className="tag-alerts-mobile-title">
                              <strong>{reasonMeta.label}</strong>
                              <span className="status-pill info">
                                {formatTagAlertSource(alert.source)}
                              </span>
                            </div>
                            <div className="code-text tag-alerts-mobile-id">
                              {alert.evidence.pointId} · {formatTagAlertId(alert.id)}
                            </div>
                          </div>
                          <TagAlertStatusBadge status={alert.status} />
                        </div>

                        <div className="mobile-card-grid">
                          <div className="mobile-kv mobile-kv-full">
                            <span className="mobile-kv-label">Mã EPC</span>
                            <div className="tag-alerts-epc-inline">
                              <span className="mobile-kv-value code-text code-wrap">
                                {alert.evidence.epc}
                              </span>
                              <CopyEpcButton epc={alert.evidence.epc} onCopied={announce} />
                            </div>
                          </div>

                          <div className="mobile-kv">
                            <span className="mobile-kv-label">Chiều đọc</span>
                            <span className="mobile-kv-value">
                              {formatTagAlertDirection(alert.evidence.direction)}
                            </span>
                          </div>

                          <div className="mobile-kv">
                            <span className="mobile-kv-label">Thời điểm (UTC+7)</span>
                            <span className="mobile-kv-value tabular">
                              {formatTagAlertDateTimeVi(alert.evidence.at)}
                            </span>
                          </div>

                          <div className="mobile-kv mobile-kv-full">
                            <span className="mobile-kv-label">Người xác nhận</span>
                            <span className="mobile-kv-value">
                              {latestAck ? (
                                <>
                                  <span className="code-text">{latestAck.actorId}</span> ·{' '}
                                  <span className="tabular">
                                    {formatTagAlertDateTimeVi(latestAck.at)}
                                  </span>
                                </>
                              ) : (
                                'Chưa xác nhận'
                              )}
                            </span>
                          </div>
                        </div>

                        {pendingForRow ? (
                          <div className="tag-alerts-pending-tag" style={{ marginTop: 8 }}>
                            Chờ đối chiếu sau mất phản hồi (mã tra cứu: {pendingForRow.requestId})
                          </div>
                        ) : null}

                        <div className="alerts-mobile-actions">
                          {canAckRow ? (
                            <button
                              ref={(el) => {
                                ackTriggerRefs.current.set(rowKey, el);
                              }}
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => openAckModal(alert)}
                            >
                              {pendingForRow ? 'Đối chiếu ACK' : 'Xác nhận'}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm alerts-history-btn"
                            onClick={() => toggleRowExpanded(rowKey)}
                            aria-expanded={expanded}
                          >
                            <span>{expanded ? 'Ẩn chi tiết' : 'Xem chi tiết'}</span>
                            <IconChevronDown
                              size={14}
                              className={`alerts-chevron${expanded ? ' open' : ''}`}
                            />
                          </button>
                        </div>

                        {expanded ? (
                          <div style={{ marginTop: 12 }}>
                            <TagAlertDetailPanel alert={alert} onCopied={announce} />
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}

              {/* Server-driven Pagination */}
              {pageCount > 1 ? (
                <nav className="stock-item-pagination" aria-label="Phân trang báo cáo cảnh báo tem">
                  <span className="tabular" role="status">
                    Hiển thị{' '}
                    <strong style={{ color: 'var(--text-primary)' }}>
                      {formatNumberVi((page - 1) * TAG_ALERTS_PAGE_LIMIT + 1)}–
                      {formatNumberVi(Math.min(page * TAG_ALERTS_PAGE_LIMIT, total))}
                    </strong>{' '}
                    / {formatNumberVi(total)} cảnh báo (Trang {formatNumberVi(page)} /{' '}
                    {formatNumberVi(pageCount)})
                  </span>
                  <div className="stock-item-pagination-controls">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm tx-action"
                      aria-disabled={page <= 1 || loading || undefined}
                      onClick={() => {
                        if (page > 1 && !loading) setPage((prev) => prev - 1);
                      }}
                    >
                      Trang trước
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm tx-action"
                      aria-disabled={page >= pageCount || loading || undefined}
                      onClick={() => {
                        if (page < pageCount && !loading) setPage((prev) => prev + 1);
                      }}
                    >
                      Trang sau
                    </button>
                  </div>
                </nav>
              ) : null}
            </>
          )}
        </section>
      )}

      {/* Acknowledge Modal */}
      {ackTarget ? (
        <AcknowledgeTagAlertModal
          warehouseId={warehouseId}
          alert={ackTarget}
          pendingRetry={activePendingForModal}
          submitting={ackSubmitting}
          reloading={loading}
          error={ackError}
          onClose={() => closeAckModal(false)}
          onSubmit={(reqId, note) => executeAcknowledge(ackTarget, reqId, note)}
          onReloadReport={async () => {
            setAckError(null);
            await fetchReport(warehouseId, appliedFilters, page, { markRetriesReloaded: true });
          }}
          onRetry={() =>
            activePendingForModal
              ? executeAcknowledge(
                  ackTarget,
                  activePendingForModal.requestId,
                  activePendingForModal.note,
                )
              : Promise.resolve()
          }
          onDiscardPending={() => {
            if (!ackTargetKey) return;
            const next = { ...pendingRetries };
            delete next[ackTargetKey];
            persistRetries(next);
            setAckError(null);
          }}
        />
      ) : null}
    </div>
  );
}

function TagAlertsPageShell() {
  const searchParams = useSearchParams();
  const { isAuthenticated, user, warehouses, selectedWarehouseId, selectWarehouse } = useSession();

  const initialUrlWarehouse = searchParams.get('warehouse')?.trim() ?? '';
  const [warehouseOverride, setWarehouseOverride] = useState<string>(initialUrlWarehouse);
  const lastAuthedUserRef = useRef<string>('');

  // When switching between two different authenticated users inside the same page mount (e.g. after 401),
  // clear any manual warehouse override from the previous account so the new account starts in its own warehouse.
  useEffect(() => {
    const currentUserId = user?.id ?? '';
    if (!currentUserId) return;
    if (lastAuthedUserRef.current && lastAuthedUserRef.current !== currentUserId) {
      setWarehouseOverride('');
    }
    lastAuthedUserRef.current = currentUserId;
  }, [user?.id]);

  const fallbackWarehouseId = selectedWarehouseId || warehouses[0]?.id || '';
  const activeWarehouseId = warehouseOverride || fallbackWarehouseId;

  useEffect(() => {
    if (!isAuthenticated || !activeWarehouseId) return;
    replaceTagAlertsUrl(activeWarehouseId);
  }, [activeWarehouseId, isAuthenticated]);

  function handleWarehouseChange(nextWarehouseId: string) {
    if (!nextWarehouseId) return;
    setWarehouseOverride(nextWarehouseId);
    if (warehouses.some((item) => item.id === nextWarehouseId)) {
      selectWarehouse(nextWarehouseId);
    }
  }

  return (
    <AppShell
      loginTargetHint="Đăng nhập để xem cảnh báo tem."
      warehousePicker={{
        value: activeWarehouseId,
        onChange: handleWarehouseChange,
      }}
    >
      <TagAlertsReportContent
        warehouseId={activeWarehouseId}
        fallbackWarehouseId={fallbackWarehouseId}
        onSelectPermittedWarehouse={handleWarehouseChange}
      />
    </AppShell>
  );
}

export default function TagAlertsPage() {
  return (
    <Suspense
      fallback={
        <div className="main-container">
          <div className="surface surface-padded">Đang tải báo cáo Cảnh báo tem...</div>
        </div>
      }
    >
      <TagAlertsPageShell />
    </Suspense>
  );
}
