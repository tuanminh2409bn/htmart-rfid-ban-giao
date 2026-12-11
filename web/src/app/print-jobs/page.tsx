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
} from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import {
  IconAlertCircle,
  IconArrowRight,
  IconBarcode,
  IconCheckCircle,
  IconClock,
  IconCopy,
  IconInfo,
  IconLink,
  IconPlus,
  IconPrinter,
  IconRefresh,
  IconSearch,
  IconShieldAlert,
  IconWarehouse,
  IconWarningTriangle,
  IconX,
} from '@/components/Icons';
import { PrintJobStatusBadge } from '@/components/StatusBadge';
import { useSession } from '@/context/SessionContext';
import { htmartApi } from '@/lib/api';
import { generateRequestId, isValidIdentifier } from '@/lib/dependencies';
import { roleAtWarehouse } from '@/lib/warehouse-access';
import { ApiError, formatApiError, isAbortError, isRetryableApiError } from '@/lib/errors';
import {
  canOperatePrintJobs,
  canRejectPrintJob,
  canReplacePrintJob,
  doesPayloadMatchStoredJob,
  doesReadbackMatchExpected,
  isPrintJobFastPollStatus,
  isPrintJobLockedToOtherWarehouse,
  isPrintJobPollingStatus,
  isSimulatedPrintTarget,
  PRINT_JOB_STATUS_META,
  readPrintPendingState,
  readRecentSessionPrintJobs,
  requiredReplacementDisposition,
  TEMPLATE_DEVONE_12,
  TEMPLATE_NUMERIC_12,
  upsertRecentSessionPrintJob,
  validateCreatePrintJobInput,
  validateRejectPrintJobInput,
  validateReplacementPrintJobInput,
  writePrintPendingState,
  writeRecentSessionPrintJobs,
  type PendingPrintJobSubmission,
  type PendingRejectPrintJob,
  type PrintPendingState,
  type RecentSessionPrintJob,
  type ValidationFieldErrors,
} from '@/lib/print-jobs';
import type { CreatePrintJobRequest, PrintJob, PrintTarget } from '@/lib/types';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const FAST_POLL_INTERVAL_MS = 1000;
const READBACK_POLL_INTERVAL_MS = 4000;
const MAX_FAST_POLL_ATTEMPTS = 15;
const MAX_READBACK_POLL_ATTEMPTS = 8;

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

function replacePrintJobsUrl(warehouseId: string, jobId?: string) {
  const params = new URLSearchParams();
  if (warehouseId) params.set('warehouse', warehouseId);
  if (jobId) params.set('id', jobId);
  const query = params.toString();
  window.history.replaceState(null, '', query ? `/print-jobs?${query}` : '/print-jobs');
}

function formatTemplateBarcodeHint(templateId?: string): string {
  if (templateId === TEMPLATE_DEVONE_12) {
    return 'Mã vạch gồm 12 ký tự theo dạng DEVONE-XXXXX.';
  }
  return 'Mã vạch gồm 12 chữ số, kể cả số 0 đầu (Ví dụ: 000000003142).';
}

function formatDispositionLabel(disposition?: 'not_printed' | 'quarantined'): string {
  if (disposition === 'not_printed') return 'Chưa in';
  if (disposition === 'quarantined') return 'Đã cách ly tem cũ';
  return '—';
}

interface TargetsLoadError {
  warehouseId: string;
  status: number;
  code: string;
  message: string;
}

interface JobLoadError {
  jobId: string;
  status: number;
  code: string;
  message: string;
}

interface ReconciliationBanner {
  tone: 'info' | 'warning' | 'success';
  title: string;
  message: string;
}

function CopyCodeButton({
  value,
  label,
  onCopied,
}: {
  value: string;
  label: string;
  onCopied: (message: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const temp = document.createElement('textarea');
        temp.value = value;
        temp.setAttribute('readonly', '');
        temp.style.position = 'fixed';
        temp.style.opacity = '0';
        document.body.appendChild(temp);
        temp.select();
        document.execCommand('copy');
        document.body.removeChild(temp);
      }
      setCopied(true);
      onCopied(`Đã sao chép ${label}: ${value}`);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onCopied(`Không thể sao chép tự động ${label}. Bạn có thể bôi đen mã để sao chép.`);
    }
  }

  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm print-copy-btn"
      onClick={handleCopy}
      aria-label={`Sao chép ${label}`}
    >
      {copied ? <IconCheckCircle size={14} /> : <IconCopy size={14} />}
      <span>{copied ? 'Đã sao chép' : 'Sao chép'}</span>
    </button>
  );
}

function RejectPrintJobModal({
  job,
  pendingReject,
  submitting,
  checking,
  error,
  onClose,
  onSubmit,
  onReloadJob,
  onRetry,
  onClearPending,
}: {
  job: PrintJob;
  pendingReject: PendingRejectPrintJob | null;
  submitting: boolean;
  checking: boolean;
  error: { message: string; retryable: boolean } | null;
  onClose: () => void;
  onSubmit: (requestId: string, reason: string) => Promise<void>;
  onReloadJob: () => Promise<void>;
  onRetry: () => Promise<void>;
  onClearPending: () => void;
}) {
  const titleId = useId();
  const reasonId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const locked = Boolean(pendingReject && pendingReject.jobId === job.id);
  const [requestId] = useState(() =>
    locked && pendingReject ? pendingReject.requestId : generateRequestId('LOAI-TEM'),
  );
  const [reason, setReason] = useState(() => (locked && pendingReject ? pendingReject.reason : ''));
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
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
        if (!submitting && !checking) {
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
  }, [checking, onClose, submitting]);

  const trimmedLength = reason.trim().length;
  const activeRequestId = locked && pendingReject ? pendingReject.requestId : requestId;
  const canRetryNow = Boolean(locked && pendingReject?.reloadedSinceFailure);

  async function handleFormSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting || checking) return;
    if (locked) {
      if (canRetryNow) {
        await onRetry();
      }
      return;
    }
    const check = validateRejectPrintJobInput(activeRequestId, reason);
    if (check.error || !check.body) {
      setValidationError(check.error ?? 'Lý do loại tem lỗi không hợp lệ.');
      textareaRef.current?.focus();
      return;
    }
    setValidationError(null);
    await onSubmit(check.body.requestId, check.body.reason);
  }

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting && !checking) {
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
              Loại tem lỗi
            </h2>
            <p className="modal-subtitle">
              Ghi lý do loại tem rồi để riêng tem lỗi trước khi in tem thay.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            aria-label="Đóng hộp thoại loại tem lỗi"
            aria-disabled={submitting || checking}
          >
            <IconX size={18} />
          </button>
        </div>

        <form onSubmit={handleFormSubmit} noValidate>
          <div className="modal-body print-stack-md">
            <div className="print-modal-summary">
              <div>
                <span className="print-kv-label">Mã lệnh in</span>
                <div className="code-text code-wrap" style={{ fontWeight: 700 }}>
                  {job.id}
                </div>
              </div>
              <div>
                <span className="print-kv-label">Cá thể / SKU</span>
                <div className="code-text code-wrap">
                  {job.itemId} · {job.sku}
                </div>
              </div>
              <div>
                <span className="print-kv-label">Trạng thái hiện tại</span>
                <div>
                  <PrintJobStatusBadge status={job.status} />
                </div>
              </div>
              <div>
                <span className="print-kv-label">Mã yêu cầu</span>
                <div className="code-text code-wrap">{activeRequestId}</div>
              </div>
            </div>

            {locked && pendingReject ? (
              <div className="alert alert-warning" role="alert">
                <IconWarningTriangle size={17} className="alert-icon" />
                <div className="alert-body">
                  <strong>Chưa rõ phản hồi từ máy chủ</strong>
                  <p style={{ marginTop: 4 }}>
                    Yêu cầu loại tem với mã <code className="code-text">{pendingReject.requestId}</code> đang
                    được giữ nguyên. Hãy tải lại lệnh in trước; nếu lệnh in vẫn chưa chuyển sang Tem lỗi, bấm
                    “Gửi lại yêu cầu loại tem”.
                  </p>
                  <div className="print-inline-actions" style={{ marginTop: 10 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm tx-action"
                      onClick={() => void onReloadJob()}
                      aria-disabled={checking || submitting}
                      aria-busy={checking}
                    >
                      <IconRefresh size={14} />
                      <span>{checking ? 'Đang tải lại...' : 'Tải lại lệnh in'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm tx-action"
                      onClick={() => {
                        if (canRetryNow && !submitting && !checking) {
                          void onRetry();
                        }
                      }}
                      aria-disabled={!canRetryNow || submitting || checking}
                      aria-busy={submitting}
                    >
                      <span>{submitting ? 'Đang gửi lại...' : 'Gửi lại yêu cầu loại tem'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={onClearPending}
                      aria-disabled={submitting || checking}
                    >
                      Hủy giữ yêu cầu
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="field-group">
              <label htmlFor={reasonId} className="field-label">
                Lý do loại tem lỗi <span className="required-mark">*</span>
              </label>
              <textarea
                ref={textareaRef}
                id={reasonId}
                className="textarea"
                rows={3}
                maxLength={256}
                placeholder="Ví dụ: Mã vạch trên tem bị nhòe"
                value={locked && pendingReject ? pendingReject.reason : reason}
                onChange={(event) => {
                  if (locked || submitting) return;
                  setReason(event.target.value);
                  if (validationError) setValidationError(null);
                }}
                readOnly={locked || submitting}
                aria-invalid={Boolean(validationError)}
              />
              <div className="print-field-meta">
                <span>1–256 ký tự trên một dòng, không chứa ký tự xuống dòng.</span>
                <span className="tabular">{trimmedLength}/256</span>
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
                <div className="alert-body">{error.message}</div>
              </div>
            ) : null}
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onClose}
              aria-disabled={submitting || checking}
            >
              Đóng
            </button>
            {!locked ? (
              <button
                type="submit"
                className="btn btn-danger tx-action"
                aria-disabled={submitting || checking}
                aria-busy={submitting}
              >
                <IconAlertCircle size={15} />
                <span>{submitting ? 'Đang loại tem...' : 'Xác nhận loại tem lỗi'}</span>
              </button>
            ) : null}
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

function ReplacePrintJobModal({
  previousJob,
  targets,
  initialTargetPrinterId,
  pendingSubmission,
  submitting,
  checking,
  error,
  onClose,
  onSubmit,
  onCheckPending,
  onRetryPending,
  onResetPending,
  onCopied,
}: {
  previousJob: PrintJob;
  targets: PrintTarget[];
  initialTargetPrinterId: string;
  pendingSubmission: PendingPrintJobSubmission | null;
  submitting: boolean;
  checking: boolean;
  error: { message: string; retryable: boolean } | null;
  onClose: () => void;
  onSubmit: (payload: CreatePrintJobRequest) => Promise<void>;
  onCheckPending: () => Promise<void>;
  onRetryPending: () => Promise<void>;
  onResetPending: () => void;
  onCopied: (message: string) => void;
}) {
  const titleId = useId();
  const targetId = useId();
  const jobIdInputId = useId();
  const barcodeInputId = useId();
  const epcInputId = useId();
  const reasonInputId = useId();
  const confirmCheckboxId = useId();

  const dialogRef = useRef<HTMLDivElement>(null);
  const barcodeRef = useRef<HTMLInputElement>(null);

  const lockedPending =
    pendingSubmission &&
    pendingSubmission.kind === 'replace' &&
    pendingSubmission.payload.replacesJobId === previousJob.id
      ? pendingSubmission
      : null;

  const disposition = requiredReplacementDisposition(previousJob.status);
  const warehouseTargets = useMemo(
    () => targets.filter((item) => item.warehouseId === previousJob.warehouseId),
    [previousJob.warehouseId, targets],
  );

  const [selectedPrinterId, setSelectedPrinterId] = useState<string>(() => {
    if (lockedPending) return lockedPending.payload.printerId;
    if (warehouseTargets.some((t) => t.printerId === initialTargetPrinterId)) {
      return initialTargetPrinterId;
    }
    return warehouseTargets[0]?.printerId ?? '';
  });
  const [replacementId, setReplacementId] = useState<string>(() =>
    lockedPending ? lockedPending.payload.id : generateRequestId('IN-THAY'),
  );
  const [barcode, setBarcode] = useState<string>(() =>
    lockedPending ? lockedPending.payload.barcode : '',
  );
  const [expectedEpc, setExpectedEpc] = useState<string>(() =>
    lockedPending ? lockedPending.payload.expectedEpc : '',
  );
  const [reason, setReason] = useState<string>(() =>
    lockedPending ? (lockedPending.payload.reason ?? '') : '',
  );
  const [confirmedDisposition, setConfirmedDisposition] = useState<boolean>(() =>
    Boolean(lockedPending),
  );
  const [fieldErrors, setFieldErrors] = useState<ValidationFieldErrors>({});

  const selectedTarget = useMemo(
    () => warehouseTargets.find((item) => item.printerId === selectedPrinterId) ?? null,
    [selectedPrinterId, warehouseTargets],
  );

  useEffect(() => {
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
      barcodeRef.current?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!submitting && !checking) {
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
  }, [checking, onClose, submitting]);

  const isLocked = Boolean(lockedPending);
  const displayPayload = lockedPending?.payload;

  async function handleFormSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting || checking) return;
    if (lockedPending) {
      if (lockedPending.checkedNotFound) {
        await onRetryPending();
      }
      return;
    }

    const result = validateReplacementPrintJobInput({
      id: replacementId,
      previousJob,
      target: selectedTarget,
      barcode,
      expectedEpc,
      reason,
      confirmedDisposition,
    });

    if (result.error || !result.payload) {
      setFieldErrors(result.fieldErrors);
      return;
    }
    setFieldErrors({});
    await onSubmit(result.payload);
  }

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting && !checking) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="modal-dialog print-modal print-modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-header">
          <div>
            <h2 id={titleId} className="modal-title">
              Tạo tem thay
            </h2>
            <p className="modal-subtitle">
              Giữ nguyên cá thể, SKU và kho của lệnh in trước; cấp mã vạch và EPC mới với mã lệnh in mới.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            aria-label="Đóng hộp thoại tạo tem thay"
            aria-disabled={submitting || checking}
          >
            <IconX size={18} />
          </button>
        </div>

        <form onSubmit={handleFormSubmit} noValidate>
          <div className="modal-body print-stack-md">
            <div className="print-reconcile-box">
              <div className="print-reconcile-title">Đối chiếu lệnh in trước</div>
              <div className="print-modal-summary">
                <div>
                  <span className="print-kv-label">ID tem trước</span>
                  <div className="code-text code-wrap" style={{ fontWeight: 700 }}>
                    {previousJob.id}
                  </div>
                </div>
                <div>
                  <span className="print-kv-label">Trạng thái trước</span>
                  <div>
                    <PrintJobStatusBadge status={previousJob.status} />
                  </div>
                </div>
                <div>
                  <span className="print-kv-label">Cá thể</span>
                  <div className="code-text code-wrap">{previousJob.itemId}</div>
                </div>
                <div>
                  <span className="print-kv-label">SKU / Kho</span>
                  <div className="code-text code-wrap">
                    {previousJob.sku} · {previousJob.warehouseId ?? '—'}
                  </div>
                </div>
                <div>
                  <span className="print-kv-label">Mã vạch cũ</span>
                  <div className="code-text code-wrap">{previousJob.barcode}</div>
                </div>
                <div>
                  <span className="print-kv-label">EPC cũ</span>
                  <div className="code-text code-wrap">{previousJob.expectedEpc}</div>
                </div>
              </div>
            </div>

            {lockedPending ? (
              <div className="alert alert-warning" role="alert">
                <IconWarningTriangle size={17} className="alert-icon" />
                <div className="alert-body">
                  <div className="print-banner-head">
                    <strong>Lệnh in tem thay chưa rõ kết quả từ máy chủ</strong>
                    <CopyCodeButton
                      value={lockedPending.payload.id}
                      label="mã lệnh in thay"
                      onCopied={onCopied}
                    />
                  </div>
                  <p style={{ marginTop: 4 }}>
                    Mã lệnh in thay <code className="code-text">{lockedPending.payload.id}</code> và toàn bộ
                    dữ liệu đã cố định. Hãy kiểm tra trên máy chủ trước; chỉ gửi lại nếu máy chủ chưa lưu.
                  </p>
                  <div className="print-inline-actions" style={{ marginTop: 10 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm tx-action"
                      onClick={() => void onCheckPending()}
                      aria-disabled={checking || submitting}
                      aria-busy={checking}
                    >
                      <IconSearch size={14} />
                      <span>{checking ? 'Đang tra cứu...' : 'Kiểm tra lệnh in thay'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm tx-action"
                      onClick={() => {
                        if (lockedPending.checkedNotFound && !submitting && !checking) {
                          void onRetryPending();
                        }
                      }}
                      aria-disabled={!lockedPending.checkedNotFound || submitting || checking}
                      aria-busy={submitting}
                    >
                      <span>{submitting ? 'Đang gửi lại...' : 'Gửi lại cùng lệnh in thay'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={onResetPending}
                      aria-disabled={submitting || checking}
                    >
                      Hủy giữ lệnh in thay
                    </button>
                  </div>
                  {lockedPending.checkedNotFound ? (
                    <p className="field-hint" style={{ marginTop: 6, color: 'var(--warning-text)' }}>
                      Máy chủ trả 404 (chưa có lệnh in này). Bạn có thể bấm “Gửi lại cùng lệnh in thay” với đúng
                      mã trên.
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="print-form-grid">
              <div className="field-group">
                <label htmlFor={targetId} className="field-label">
                  Máy in kho {previousJob.warehouseId ?? ''} <span className="required-mark">*</span>
                </label>
                {warehouseTargets.length === 0 ? (
                  <div className="alert alert-warning" style={{ padding: '10px 12px' }}>
                    <IconWarningTriangle size={16} className="alert-icon" />
                    <div className="alert-body">Kho này chưa có máy in được cấu hình</div>
                  </div>
                ) : (
                  <select
                    id={targetId}
                    className="input code-text"
                    value={displayPayload ? displayPayload.printerId : selectedPrinterId}
                    onChange={(event) => {
                      if (isLocked || submitting) return;
                      setSelectedPrinterId(event.target.value);
                      setFieldErrors((prev) => ({ ...prev, target: undefined }));
                    }}
                    disabled={isLocked || submitting}
                  >
                    {warehouseTargets.map((target) => (
                      <option key={target.printerId} value={target.printerId}>
                        {target.printerId}
                        {isSimulatedPrintTarget(target.printerId) ? ' (mô phỏng)' : ''}
                      </option>
                    ))}
                  </select>
                )}
                {selectedTarget && isSimulatedPrintTarget(selectedTarget.printerId) ? (
                  <div className="print-target-badges">
                    <span className="status-pill info">Mô phỏng</span>
                  </div>
                ) : null}
                {fieldErrors.target ? (
                  <div className="field-error" role="alert">
                    {fieldErrors.target}
                  </div>
                ) : null}
              </div>

              <div className="field-group">
                <label htmlFor={jobIdInputId} className="field-label">
                  Mã lệnh in tem thay <span className="required-mark">*</span>
                </label>
                <div className="print-input-with-action">
                  <input
                    id={jobIdInputId}
                    type="text"
                    className="input code-text"
                    value={displayPayload ? displayPayload.id : replacementId}
                    onChange={(event) => {
                      if (isLocked || submitting) return;
                      setReplacementId(event.target.value);
                      setFieldErrors((prev) => ({ ...prev, id: undefined }));
                    }}
                    readOnly={isLocked || submitting}
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={Boolean(fieldErrors.id)}
                  />
                  <CopyCodeButton
                    value={displayPayload ? displayPayload.id : replacementId}
                    label="mã lệnh in thay"
                    onCopied={onCopied}
                  />
                </div>
                {fieldErrors.id ? (
                  <div className="field-error" role="alert">
                    {fieldErrors.id}
                  </div>
                ) : null}
              </div>

              <div className="field-group">
                <label htmlFor={barcodeInputId} className="field-label">
                  Mã vạch mới (Code 128) <span className="required-mark">*</span>
                </label>
                <input
                  ref={barcodeRef}
                  id={barcodeInputId}
                  type="text"
                  inputMode="numeric"
                  className="input code-text"
                  placeholder="000000003145"
                  value={displayPayload ? displayPayload.barcode : barcode}
                  onChange={(event) => {
                    if (isLocked || submitting) return;
                    setBarcode(event.target.value);
                    setFieldErrors((prev) => ({ ...prev, barcode: undefined }));
                  }}
                  readOnly={isLocked || submitting}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={Boolean(fieldErrors.barcode)}
                />
                <span className="field-hint">
                  {formatTemplateBarcodeHint(selectedTarget?.templateId ?? previousJob.templateId)}
                </span>
                {fieldErrors.barcode ? (
                  <div className="field-error" role="alert">
                    {fieldErrors.barcode}
                  </div>
                ) : null}
              </div>

              <div className="field-group">
                <label htmlFor={epcInputId} className="field-label">
                  EPC 96-bit mới (24 hex) <span className="required-mark">*</span>
                </label>
                <input
                  id={epcInputId}
                  type="text"
                  className="input code-text"
                  placeholder="000000000000000000000ABE"
                  value={displayPayload ? displayPayload.expectedEpc : expectedEpc}
                  onChange={(event) => {
                    if (isLocked || submitting) return;
                    setExpectedEpc(event.target.value);
                    setFieldErrors((prev) => ({ ...prev, expectedEpc: undefined }));
                  }}
                  readOnly={isLocked || submitting}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={Boolean(fieldErrors.expectedEpc)}
                />
                <span className="field-hint">Giữ đủ 24 ký tự hex (0-9, A-F), kể cả các số 0 đầu.</span>
                {fieldErrors.expectedEpc ? (
                  <div className="field-error" role="alert">
                    {fieldErrors.expectedEpc}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="field-group">
              <label htmlFor={reasonInputId} className="field-label">
                Lý do tạo tem thay <span className="required-mark">*</span>
              </label>
              <input
                id={reasonInputId}
                type="text"
                maxLength={256}
                className="input"
                placeholder={
                  disposition === 'not_printed'
                    ? 'Ví dụ: Đã đối chiếu nhật ký máy in chưa in tem cũ'
                    : 'Ví dụ: Đã cách ly tem lỗi và cấp tem thay mới'
                }
                value={displayPayload ? (displayPayload.reason ?? '') : reason}
                onChange={(event) => {
                  if (isLocked || submitting) return;
                  setReason(event.target.value);
                  setFieldErrors((prev) => ({ ...prev, reason: undefined }));
                }}
                readOnly={isLocked || submitting}
                aria-invalid={Boolean(fieldErrors.reason)}
              />
              {fieldErrors.reason ? (
                <div className="field-error" role="alert">
                  {fieldErrors.reason}
                </div>
              ) : null}
            </div>

            <div className="print-disposition-box">
              <label htmlFor={confirmCheckboxId} className="print-checkbox-label">
                <input
                  id={confirmCheckboxId}
                  type="checkbox"
                  checked={isLocked ? true : confirmedDisposition}
                  onChange={(event) => {
                    if (isLocked || submitting) return;
                    setConfirmedDisposition(event.target.checked);
                    setFieldErrors((prev) => ({ ...prev, confirmation: undefined }));
                  }}
                  disabled={isLocked || submitting}
                />
                <span>
                  {disposition === 'not_printed' ? (
                    <>
                      Tôi đã kiểm tra nhật ký máy in và xác nhận tem cũ chưa được in.
                    </>
                  ) : (
                    <>
                      <strong>Đã cách ly tem cũ</strong> — Tôi xác nhận tem vật lý của lệnh in{' '}
                      <code className="code-text">{previousJob.id}</code> đã được thu hồi và để riêng.
                    </>
                  )}
                </span>
              </label>
              {fieldErrors.confirmation ? (
                <div className="field-error" role="alert" style={{ marginTop: 6 }}>
                  {fieldErrors.confirmation}
                </div>
              ) : null}
            </div>

            {error ? (
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">{error.message}</div>
              </div>
            ) : null}
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onClose}
              aria-disabled={submitting || checking}
            >
              Đóng
            </button>
            {!isLocked ? (
              <button
                type="submit"
                className="btn btn-primary tx-action"
                aria-disabled={submitting || checking || !selectedTarget}
                aria-busy={submitting}
              >
                <IconPrinter size={15} />
                <span>{submitting ? 'Đang gửi tem thay...' : 'Phát hành tem thay'}</span>
              </button>
            ) : null}
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

function PrintJobsContent() {
  const searchParams = useSearchParams();
  const {
    isAuthenticated,
    token,
    user,
    warehouses,
    selectedWarehouseId,
    selectWarehouse,
    handleUnauthorized,
  } = useSession();

  const initialUrlWarehouse = searchParams.get('warehouse')?.trim() ?? '';
  const initialUrlJobId = searchParams.get('id')?.trim() ?? '';

  const [warehouseOverride, setWarehouseOverride] = useState<string>(initialUrlWarehouse);
  const fallbackWarehouseId = selectedWarehouseId || warehouses[0]?.id || '';
  const activeWarehouseId = warehouseOverride || fallbackWarehouseId;
  const actorId = user?.id ?? '';
  const role = user ? roleAtWarehouse(user, activeWarehouseId) : 'viewer';
  const canWrite = canOperatePrintJobs(role);

  // Targets state (always cleared immediately on warehouse switch).
  const [targetsState, setTargetsState] = useState<{
    warehouseId: string;
    printers: PrintTarget[];
  } | null>(null);
  const [targetsLoading, setTargetsLoading] = useState(false);
  const [targetsError, setTargetsError] = useState<TargetsLoadError | null>(null);
  const [selectedPrinterId, setSelectedPrinterId] = useState<string>('');

  // Create form state.
  const [jobIdDraft, setJobIdDraft] = useState<string>(() => generateRequestId('IN'));
  const [itemIdDraft, setItemIdDraft] = useState<string>('');
  const [skuDraft, setSkuDraft] = useState<string>('');
  const [barcodeDraft, setBarcodeDraft] = useState<string>('');
  const [expectedEpcDraft, setExpectedEpcDraft] = useState<string>('');
  const [createFieldErrors, setCreateFieldErrors] = useState<ValidationFieldErrors>({});
  const [createError, setCreateError] = useState<{ message: string; retryable: boolean } | null>(null);
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [checkingPendingCreate, setCheckingPendingCreate] = useState(false);

  // Lookup & active job state.
  const [lookupInput, setLookupInput] = useState<string>(initialUrlJobId);
  const [lookupValidationError, setLookupValidationError] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<PrintJob | null>(null);
  const [pairedJobs, setPairedJobs] = useState<{ previous: PrintJob; replacement: PrintJob } | null>(null);
  const [jobLoading, setJobLoading] = useState(false);
  const [jobError, setJobError] = useState<JobLoadError | null>(null);
  const [reconciliationBanner, setReconciliationBanner] = useState<ReconciliationBanner | null>(null);
  const [pollingTimedOut, setPollingTimedOut] = useState(false);

  // Pending lost-ACK state (scoped by actorId + warehouseId in sessionStorage).
  const [pendingSubmission, setPendingSubmission] = useState<PendingPrintJobSubmission | null>(null);
  const [pendingReject, setPendingReject] = useState<PendingRejectPrintJob | null>(null);
  const [recentJobs, setRecentJobs] = useState<RecentSessionPrintJob[]>([]);

  // Modals state.
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [rejectSubmitting, setRejectSubmitting] = useState(false);
  const [rejectChecking, setRejectChecking] = useState(false);
  const [rejectError, setRejectError] = useState<{ message: string; retryable: boolean } | null>(null);

  const [replaceModalOpen, setReplaceModalOpen] = useState(false);
  const [replaceSubmitting, setReplaceSubmitting] = useState(false);
  const [replaceChecking, setReplaceChecking] = useState(false);
  const [replaceError, setReplaceError] = useState<{ message: string; retryable: boolean } | null>(null);

  // Live polite announcer for copy & status updates.
  const [liveStatusMessage, setLiveStatusMessage] = useState<string>('');

  // Concurrency & abort guards.
  const targetsAbortRef = useRef<AbortController | null>(null);
  const targetsRequestIdRef = useRef(0);
  const jobAbortRef = useRef<AbortController | null>(null);
  const jobRequestIdRef = useRef(0);
  const createInFlightRef = useRef(false);
  const rejectInFlightRef = useRef(false);
  const replaceInFlightRef = useRef(false);
  const scopeRef = useRef<AbortController | null>(null);
  const pendingStateRef = useRef<PrintPendingState>({ submission: null, reject: null });
  const autoLoadedInitialJobRef = useRef(false);
  const prevActorRef = useRef<string>('');

  // Trigger refs for deterministic dialog focus restoration.
  const rejectTriggerRef = useRef<HTMLButtonElement>(null);
  const replaceTriggerRef = useRef<HTMLButtonElement>(null);
  const refreshJobBtnRef = useRef<HTMLButtonElement>(null);

  const announce = useCallback((message: string) => {
    setLiveStatusMessage('');
    window.requestAnimationFrame(() => setLiveStatusMessage(message));
  }, []);

  const currentTargets = useMemo(() => {
    if (!targetsState || targetsState.warehouseId !== activeWarehouseId) {
      return [];
    }
    return targetsState.printers;
  }, [activeWarehouseId, targetsState]);

  const selectedTarget = useMemo(
    () =>
      currentTargets.find(
        (target) =>
          target.printerId === selectedPrinterId && target.warehouseId === activeWarehouseId,
      ) ?? null,
    [activeWarehouseId, currentTargets, selectedPrinterId],
  );

  const persistPending = useCallback(
    (change: Partial<PrintPendingState>) => {
      const next = { ...pendingStateRef.current, ...change };
      pendingStateRef.current = next;
      setPendingSubmission(next.submission);
      setPendingReject(next.reject);
      writePrintPendingState(getBrowserSessionStorage(), actorId, activeWarehouseId, next);
    },
    [activeWarehouseId, actorId],
  );

  const recordRecentJob = useCallback(
    (job: PrintJob) => {
      setRecentJobs((prev) => {
        const next = upsertRecentSessionPrintJob(prev, job, activeWarehouseId);
        if (actorId) {
          writeRecentSessionPrintJobs(getBrowserSessionStorage(), actorId, next);
        }
        return next;
      });
    },
    [activeWarehouseId, actorId],
  );

  // Reset cross-account state whenever signed-in user changes or signs out.
  useEffect(() => {
    if (prevActorRef.current === actorId) return;
    const hadPreviousUser = Boolean(prevActorRef.current);
    prevActorRef.current = actorId;
    if (hadPreviousUser && actorId) {
      setWarehouseOverride('');
    }

    targetsAbortRef.current?.abort();
    jobAbortRef.current?.abort();
    setTargetsState(null);
    setTargetsError(null);
    setSelectedPrinterId('');
    setActiveJob(null);
    setPairedJobs(null);
    setJobError(null);
    setReconciliationBanner(null);
    setRejectModalOpen(false);
    setReplaceModalOpen(false);
    setCreateError(null);
    setCreateFieldErrors({});
    autoLoadedInitialJobRef.current = false;

    if (!actorId) {
      setRecentJobs([]);
      return;
    }
    setRecentJobs(readRecentSessionPrintJobs(getBrowserSessionStorage(), actorId));
  }, [actorId]);

  useLayoutEffect(() => {
    const scope = new AbortController();
    scopeRef.current = scope;
    const stored = readPrintPendingState(getBrowserSessionStorage(), actorId, activeWarehouseId);
    pendingStateRef.current = stored;
    setPendingSubmission(stored.submission);
    setPendingReject(stored.reject);
    setJobIdDraft(generateRequestId('IN'));
    setItemIdDraft('');
    setSkuDraft('');
    setBarcodeDraft('');
    setExpectedEpcDraft('');
    setCreateSubmitting(false);
    setCheckingPendingCreate(false);
    setRejectSubmitting(false);
    setRejectChecking(false);
    setReplaceSubmitting(false);
    setReplaceChecking(false);
    setJobLoading(false);
    setJobError(null);
    setReconciliationBanner(null);
    setLiveStatusMessage('');
    if (stored.submission?.kind === 'create') {
      const p = stored.submission.payload;
      setJobIdDraft(p.id);
      setItemIdDraft(p.itemId);
      setSkuDraft(p.sku);
      setBarcodeDraft(p.barcode);
      setExpectedEpcDraft(p.expectedEpc);
      setSelectedPrinterId(p.printerId);
    }
    return () => {
      scope.abort();
      jobAbortRef.current?.abort();
      targetsAbortRef.current?.abort();
      createInFlightRef.current = false;
      rejectInFlightRef.current = false;
      replaceInFlightRef.current = false;
    };
  }, [activeWarehouseId, actorId, token]);

  function operationOptions(signal: AbortSignal) {
    return { signal, onUnauthorized: () => { if (!signal.aborted) handleUnauthorized(); } };
  }

  // Sync URL query when warehouse or active job changes.
  useEffect(() => {
    if (!isAuthenticated || !activeWarehouseId) return;
    replacePrintJobsUrl(activeWarehouseId, activeJob?.id);
  }, [activeJob?.id, activeWarehouseId, isAuthenticated]);

  const loadPrintTargets = useCallback(
    async (warehouseId: string) => {
      targetsAbortRef.current?.abort();
      if (!isAuthenticated || !token || !warehouseId) {
        setTargetsState(null);
        setTargetsError(null);
        setTargetsLoading(false);
        return;
      }

      const controller = new AbortController();
      targetsAbortRef.current = controller;
      const reqId = ++targetsRequestIdRef.current;

      setTargetsLoading(true);
      setTargetsError(null);
      // Immediately drop stale targets from previous warehouse so user cannot submit across warehouses.
      setTargetsState((prev) => (prev?.warehouseId === warehouseId ? prev : null));
      setSelectedPrinterId('');

      try {
        const result = await htmartApi.listPrintTargets(token, warehouseId, {
          signal: controller.signal,
          onUnauthorized: () => { if (!controller.signal.aborted) handleUnauthorized(); },
        });
        if (controller.signal.aborted || reqId !== targetsRequestIdRef.current) return;
        const validPrinters = result.printers.filter((p) => p.warehouseId === warehouseId);
        setTargetsState({ warehouseId, printers: validPrinters });
        const submission = pendingStateRef.current.submission;
        const pendingPrinter = submission?.kind === 'create' ? submission.payload.printerId : null;
        setSelectedPrinterId(pendingPrinter ?? validPrinters[0]?.printerId ?? '');
        setTargetsError(null);
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err) || reqId !== targetsRequestIdRef.current) return;
        setTargetsState(null);
        setSelectedPrinterId('');
        const status = err instanceof ApiError ? err.status : 0;
        const code = err instanceof ApiError ? err.code : 'UNKNOWN';
        setTargetsError({
          warehouseId,
          status,
          code,
          message: formatApiError(err, 'print'),
        });
      } finally {
        if (reqId === targetsRequestIdRef.current) {
          setTargetsLoading(false);
        }
      }
    },
    [handleUnauthorized, isAuthenticated, token],
  );

  // Reload targets on warehouse / token change; abort on unmount.
  useEffect(() => {
    void loadPrintTargets(activeWarehouseId);
    return () => {
      targetsAbortRef.current?.abort();
    };
  }, [activeWarehouseId, loadPrintTargets]);

  const fetchPrintJob = useCallback(
    async (
      id: string,
      options?: { silent?: boolean; clearReconciliation?: boolean },
    ): Promise<PrintJob | null> => {
      const trimmedId = id.trim();
      if (!trimmedId || !isValidIdentifier(trimmedId)) {
        setLookupValidationError(
          'Mã lệnh in chỉ gồm chữ cái không dấu, chữ số, gạch ngang (-) hoặc gạch dưới (_), tối đa 64 ký tự.',
        );
        return null;
      }
      setLookupValidationError(null);

      jobAbortRef.current?.abort();
      if (!isAuthenticated || !token) return null;

      const controller = new AbortController();
      jobAbortRef.current = controller;
      const reqId = ++jobRequestIdRef.current;

      if (!options?.silent) {
        setJobLoading(true);
        setJobError(null);
      }
      if (options?.clearReconciliation) {
        setReconciliationBanner(null);
      }

      try {
        const job = await htmartApi.getPrintJob(token, trimmedId, {
          signal: controller.signal,
          onUnauthorized: () => { if (!controller.signal.aborted) handleUnauthorized(); },
        });
        if (controller.signal.aborted || reqId !== jobRequestIdRef.current) return null;
        setActiveJob(job);
        setPairedJobs((prev) => {
          if (!prev) return prev;
          if (prev.previous.id === job.id) return { ...prev, previous: job };
          if (prev.replacement.id === job.id) return { ...prev, replacement: job };
          return prev;
        });
        setLookupInput(job.id);
        setJobError(null);
        recordRecentJob(job);

        // Reconcile pending reject if this job is already rejected or replaced.
        const { reject } = pendingStateRef.current;
        if (reject?.jobId === job.id && reject.warehouseId === activeWarehouseId && !rejectInFlightRef.current) {
          if (job.status === 'rejected' || job.replacedByJobId) {
            persistPending({ reject: null });
            setRejectModalOpen(false);
            setReconciliationBanner({
              tone: 'success',
              title: 'Đã đồng bộ trạng thái loại tem từ máy chủ',
              message: `Lệnh in ${job.id} đã ở trạng thái ${PRINT_JOB_STATUS_META[job.status].label} trên máy chủ.`,
            });
          } else {
            persistPending({ reject: { ...reject, reloadedSinceFailure: true } });
          }
        }
        return job;
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err) || reqId !== jobRequestIdRef.current) return null;
        const status = err instanceof ApiError ? err.status : 0;
        const code = err instanceof ApiError ? err.code : 'UNKNOWN';
        // On 403, clear previously displayed job so out-of-scope data is never left visible.
        if (status === 403) {
          setActiveJob(null);
          setPairedJobs(null);
        }
        if (!options?.silent) {
          setJobError({
            jobId: trimmedId,
            status,
            code,
            message: formatApiError(err, 'print'),
          });
        }
        return null;
      } finally {
        if (reqId === jobRequestIdRef.current && !options?.silent) {
          setJobLoading(false);
        }
      }
    },
    [
      activeWarehouseId,
      handleUnauthorized,
      isAuthenticated,
      persistPending,
      recordRecentJob,
      token,
    ],
  );

  // Auto-open job from `?id=...` once on initial load if authenticated.
  useEffect(() => {
    if (!isAuthenticated || !token || !initialUrlJobId || autoLoadedInitialJobRef.current) return;
    autoLoadedInitialJobRef.current = true;
    void fetchPrintJob(initialUrlJobId);
  }, [fetchPrintJob, initialUrlJobId, isAuthenticated, token]);

  // Bounded auto-polling ONLY for active in-flight statuses (queued/dispatching/sending/awaiting_readback).
  useEffect(() => {
    setPollingTimedOut(false);
    if (!isAuthenticated || !token || !activeJob || jobLoading) return;
    if (isPrintJobLockedToOtherWarehouse(activeJob, activeWarehouseId)) return;
    if (!isPrintJobPollingStatus(activeJob.status)) return;

    const jobIdToPoll = activeJob.id;
    const isFast = isPrintJobFastPollStatus(activeJob.status);
    const intervalMs = isFast ? FAST_POLL_INTERVAL_MS : READBACK_POLL_INTERVAL_MS;
    const maxAttempts = isFast ? MAX_FAST_POLL_ATTEMPTS : MAX_READBACK_POLL_ATTEMPTS;

    let cancelled = false;
    let attempts = 0;
    let timerId: number | null = null;

    const tick = async () => {
      if (cancelled) return;
      attempts += 1;
      if (createInFlightRef.current || rejectInFlightRef.current || replaceInFlightRef.current) {
        timerId = window.setTimeout(() => void tick(), intervalMs);
        return;
      }
      const latest = await fetchPrintJob(jobIdToPoll, { silent: true });
      if (cancelled) return;
      if (!latest || !isPrintJobPollingStatus(latest.status)) {
        return;
      }
      if (attempts >= maxAttempts) {
        setPollingTimedOut(true);
        return;
      }
      timerId = window.setTimeout(() => void tick(), intervalMs);
    };

    timerId = window.setTimeout(() => void tick(), intervalMs);
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [activeJob?.id, activeJob?.status, activeWarehouseId, fetchPrintJob, isAuthenticated, jobLoading, token]);

  // Abort job read on unmount.
  useEffect(() => {
    return () => {
      jobAbortRef.current?.abort();
    };
  }, []);

  function handleWarehouseChange(nextWarehouseId: string) {
    if (!nextWarehouseId || nextWarehouseId === activeWarehouseId) return;
    targetsAbortRef.current?.abort();
    setWarehouseOverride(nextWarehouseId);
    selectWarehouse(nextWarehouseId);
    // Clear selected target and create-form errors immediately on warehouse change.
    setTargetsState(null);
    setTargetsError(null);
    setSelectedPrinterId('');
    setCreateError(null);
    setCreateFieldErrors({});
    setRejectModalOpen(false);
    setReplaceModalOpen(false);
  }

  function handleStartFreshJob() {
    if (createSubmitting || checkingPendingCreate) return;
    if (pendingSubmission?.kind === 'create') {
      persistPending({ submission: null });
    }
    setJobIdDraft(generateRequestId('IN'));
    setItemIdDraft('');
    setSkuDraft('');
    setBarcodeDraft('');
    setExpectedEpcDraft('');
    setCreateError(null);
    setCreateFieldErrors({});
    announce('Đã cấp mã lệnh in mới cho lượt in tiếp theo.');
  }

  async function executeCreateSubmission(payload: CreatePrintJobRequest) {
    const signal = scopeRef.current?.signal;
    if (!token || !signal || signal.aborted || !canWrite || payload.warehouseId !== activeWarehouseId ||
        createInFlightRef.current || replaceInFlightRef.current || pendingStateRef.current.submission?.kind === 'replace') return;
    createInFlightRef.current = true;
    jobAbortRef.current?.abort();
    setJobLoading(false);
    setCreateSubmitting(true);
    setCreateError(null);
    persistPending({ submission: {
      kind: 'create', actorId, warehouseId: payload.warehouseId, payload,
      checkedNotFound: false, savedAt: new Date().toISOString(),
    } });

    try {
      const created = await htmartApi.createPrintJob(token, payload, operationOptions(signal));
      if (signal.aborted) return;
      persistPending({ submission: null });
      setActiveJob(created);
      setPairedJobs(null);
      setLookupInput(created.id);
      setJobError(null);
      recordRecentJob(created);
      setReconciliationBanner({
        tone: 'success',
        title: 'Đã tạo lệnh in tem',
        message: `Lệnh in ${created.id} đã được gửi tới ${created.printerId} (${PRINT_JOB_STATUS_META[created.status].label}).`,
      });
      // Reset draft ID for next task only after confirmed completion.
      setJobIdDraft(generateRequestId('IN'));
      setItemIdDraft('');
      setBarcodeDraft('');
      setExpectedEpcDraft('');
      announce(`Đã tạo lệnh in ${created.id}.`);
    } catch (err) {
      if (signal.aborted) return;
      if (!isRetryableApiError(err)) persistPending({ submission: null });
      if (err instanceof ApiError && err.status === 409) {
        // On 409 conflict, load the stored job from server so operator can reconcile.
        setCreateError({
          message: formatApiError(err, 'print'),
          retryable: false,
        });
        const stored = await fetchPrintJob(payload.id);
        if (!signal.aborted && stored) {
          const matched = doesPayloadMatchStoredJob(payload, stored);
          setReconciliationBanner({
            tone: 'warning',
            title: 'Xung đột 409 — Đã tải lệnh in đang lưu trên máy chủ',
            message: matched
              ? `Lệnh in ${stored.id} đã tồn tại trên máy chủ với cùng dữ liệu.`
              : `Lệnh in ${stored.id} đã tồn tại với dữ liệu khác (Barcode: ${stored.barcode}, EPC: ${stored.expectedEpc}, SKU: ${stored.sku}). Hãy đối chiếu trước khi tạo lệnh in mới.`,
          });
        }
      } else if (isRetryableApiError(err)) {
        setCreateError({
          message: formatApiError(err, 'print'),
          retryable: true,
        });
      } else {
        setCreateError({
          message: formatApiError(err, 'print'),
          retryable: false,
        });
      }
    } finally {
      if (!signal.aborted) {
        createInFlightRef.current = false;
        setCreateSubmitting(false);
      }
    }
  }

  async function handleCreateSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canWrite || createSubmitting || checkingPendingCreate) return;
    if (pendingStateRef.current.submission) return;

    const result = validateCreatePrintJobInput({
      id: jobIdDraft,
      warehouseId: activeWarehouseId,
      target: selectedTarget,
      itemId: itemIdDraft,
      sku: skuDraft,
      barcode: barcodeDraft,
      expectedEpc: expectedEpcDraft,
    });

    if (result.error || !result.payload) {
      setCreateFieldErrors(result.fieldErrors);
      setCreateError(null);
      return;
    }

    setCreateFieldErrors({});
    await executeCreateSubmission(result.payload);
  }

  async function handleCheckPendingCreate() {
    const signal = scopeRef.current?.signal;
    if (!token || !signal || signal.aborted || pendingSubmission?.kind !== 'create' ||
        checkingPendingCreate || createInFlightRef.current) {
      return;
    }
    setCheckingPendingCreate(true);
    setCreateError(null);
    try {
      const stored = await htmartApi.getPrintJob(token, pendingSubmission.payload.id, operationOptions(signal));
      if (signal.aborted) return;
      const matched = doesPayloadMatchStoredJob(pendingSubmission.payload, stored);
      persistPending({ submission: null });
      setActiveJob(stored);
      setPairedJobs(null);
      setLookupInput(stored.id);
      setJobError(null);
      recordRecentJob(stored);
      setJobIdDraft(generateRequestId('IN'));
      setItemIdDraft('');
      setBarcodeDraft('');
      setExpectedEpcDraft('');
      setReconciliationBanner({
        tone: matched ? 'success' : 'warning',
        title: matched
          ? 'Đã đối chiếu: máy chủ đã lưu lệnh in trước đó'
          : 'Cảnh báo đối chiếu: lệnh in trên máy chủ có dữ liệu khác',
        message: matched
          ? `Lệnh in ${stored.id} đã được máy chủ ghi nhận trước khi mất phản hồi (${PRINT_JOB_STATUS_META[stored.status].label}). Không cần gửi lại.`
          : `Lệnh in ${stored.id} tồn tại nhưng có nội dung khác bản chờ gửi. Hãy kiểm tra chi tiết bên dưới.`,
      });
      announce(`Đã tìm thấy lệnh in ${stored.id} trên máy chủ.`);
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof ApiError && err.status === 404) {
        persistPending({ submission: { ...pendingSubmission, checkedNotFound: true } });
        announce(`Máy chủ chưa có lệnh in ${pendingSubmission.payload.id}. Có thể gửi lại cùng lệnh in.`);
      } else {
        setCreateError({
          message: formatApiError(err, 'print'),
          retryable: isRetryableApiError(err),
        });
      }
    } finally {
      if (!signal.aborted) setCheckingPendingCreate(false);
    }
  }

  async function handleRetryPendingCreate() {
    if (!pendingSubmission || pendingSubmission.kind !== 'create' || !pendingSubmission.checkedNotFound) {
      return;
    }
    await executeCreateSubmission(pendingSubmission.payload);
  }

  async function handleLookupSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (jobLoading) return;
    await fetchPrintJob(lookupInput, { clearReconciliation: true });
  }

  // Reject flow.
  async function executeReject(jobId: string, requestId: string, reason: string) {
    const signal = scopeRef.current?.signal;
    const pending = pendingStateRef.current.reject;
    if (!token || !signal || signal.aborted || !activeJob || !user || activeJob.id !== jobId ||
        !canRejectPrintJob(activeJob, activeWarehouseId, role) ||
        rejectInFlightRef.current || replaceInFlightRef.current ||
        (pending && (pending.jobId !== jobId || pending.requestId !== requestId || !pending.reloadedSinceFailure))) return;
    rejectInFlightRef.current = true;
    jobAbortRef.current?.abort();
    setJobLoading(false);
    setRejectSubmitting(true);
    setRejectError(null);
    persistPending({ reject: {
      actorId, warehouseId: activeWarehouseId, jobId, requestId, reason,
      reloadedSinceFailure: false, savedAt: new Date().toISOString(),
    } });

    try {
      const updated = await htmartApi.rejectPrintJob(
        token,
        jobId,
        { requestId, reason },
        operationOptions(signal),
      );
      if (signal.aborted) return;
      persistPending({ reject: null });
      setActiveJob(updated);
      setPairedJobs((pair) => {
        if (pair?.previous.id === updated.id) return { ...pair, previous: updated };
        if (pair?.replacement.id === updated.id) return { ...pair, replacement: updated };
        return pair;
      });
      recordRecentJob(updated);
      setRejectModalOpen(false);
      setReconciliationBanner({
        tone: 'success',
        title: 'Đã loại tem lỗi',
        message: `Lệnh in ${updated.id} đã chuyển sang Tem lỗi (rejected). Hãy cách ly tem vật lý trước khi tạo tem thay.`,
      });
      announce(`Đã loại tem lỗi cho lệnh in ${updated.id}.`);
      window.requestAnimationFrame(() => {
        if (!signal.aborted) (replaceTriggerRef.current ?? refreshJobBtnRef.current)?.focus();
      });
    } catch (err) {
      if (signal.aborted) return;
      if (isRetryableApiError(err)) {
        setRejectError({ message: formatApiError(err, 'print'), retryable: true });
      } else {
        persistPending({ reject: null });
        setRejectError({ message: formatApiError(err, 'print'), retryable: false });
        if (err instanceof ApiError && err.status === 409) {
          await fetchPrintJob(jobId);
        }
      }
    } finally {
      if (!signal.aborted) {
        rejectInFlightRef.current = false;
        setRejectSubmitting(false);
      }
    }
  }

  async function handleReloadJobForReject() {
    const signal = scopeRef.current?.signal;
    if (!signal || signal.aborted || !activeJob || rejectChecking || rejectInFlightRef.current) return;
    setRejectChecking(true);
    setRejectError(null);
    try {
      await fetchPrintJob(activeJob.id);
    } finally {
      if (!signal.aborted) setRejectChecking(false);
    }
  }

  // Replacement flow.
  async function executeReplaceSubmission(payload: CreatePrintJobRequest) {
    const signal = scopeRef.current?.signal;
    const pending = pendingStateRef.current.submission;
    if (!token || !signal || signal.aborted || !activeJob || !user ||
        !canReplacePrintJob(activeJob, activeWarehouseId, role) ||
        payload.replacesJobId !== activeJob.id || payload.warehouseId !== activeWarehouseId ||
        replaceInFlightRef.current || createInFlightRef.current || rejectInFlightRef.current ||
        (pending && (pending.kind !== 'replace' || pending.payload.id !== payload.id || !pending.checkedNotFound))) return;
    replaceInFlightRef.current = true;
    jobAbortRef.current?.abort();
    setJobLoading(false);
    setReplaceSubmitting(true);
    setReplaceError(null);
    persistPending({ submission: {
      kind: 'replace', actorId, warehouseId: payload.warehouseId, payload,
      checkedNotFound: false, savedAt: new Date().toISOString(),
    } });

    const prevJobId = payload.replacesJobId ?? activeJob.id;

    try {
      const replacementJob = await htmartApi.createPrintJob(token, payload, operationOptions(signal));
      if (signal.aborted) return;
      persistPending({ submission: null });
      recordRecentJob(replacementJob);

      // Fetch updated previous job so both old (with replacedByJobId) and replacement jobs are shown.
      let updatedPrevious: PrintJob = { ...activeJob, replacedByJobId: replacementJob.id };
      try {
        const refreshedPrev = await htmartApi.getPrintJob(token, prevJobId, operationOptions(signal));
        if (signal.aborted) return;
        updatedPrevious = refreshedPrev;
        recordRecentJob(refreshedPrev);
      } catch {
        // Keep optimistic replacedByJobId linkage if secondary refresh fails.
      }
      if (signal.aborted) return;

      setPairedJobs({ previous: updatedPrevious, replacement: replacementJob });
      setActiveJob(replacementJob);
      setLookupInput(replacementJob.id);
      setJobError(null);
      setReplaceModalOpen(false);
      setReconciliationBanner({
        tone: 'success',
        title: 'Đã phát hành lệnh in tem thay',
        message: `Lệnh in thay ${replacementJob.id} đã thay thế cho ${updatedPrevious.id}. Bạn có thể chuyển qua lại để đối chiếu cả hai lệnh in.`,
      });
      announce(`Đã tạo lệnh in tem thay ${replacementJob.id}.`);
      window.requestAnimationFrame(() => {
        if (!signal.aborted) refreshJobBtnRef.current?.focus();
      });
    } catch (err) {
      if (signal.aborted) return;
      if (!isRetryableApiError(err)) persistPending({ submission: null });
      if (err instanceof ApiError && err.status === 409) {
        setReplaceError({ message: formatApiError(err, 'print'), retryable: false });
        try {
          const existing = await htmartApi.getPrintJob(token, payload.id, operationOptions(signal));
          if (signal.aborted) return;
          const matched = doesPayloadMatchStoredJob(payload, existing);
          setActiveJob(existing);
          setPairedJobs(null);
          setLookupInput(existing.id);
          recordRecentJob(existing);
          setReplaceModalOpen(false);
          setReconciliationBanner({
            tone: 'warning',
            title: 'Xung đột 409 — Đã mở lệnh in thay hiện có trên máy chủ',
            message: matched
              ? `Mã lệnh in ${existing.id} đã tồn tại trên máy chủ với cùng dữ liệu.`
              : `Mã lệnh in ${existing.id} có dữ liệu khác yêu cầu tem thay. Hãy đối chiếu trước khi in tiếp.`,
          });
        } catch {
          if (!signal.aborted) await fetchPrintJob(prevJobId);
        }
      } else if (isRetryableApiError(err)) {
        setReplaceError({ message: formatApiError(err, 'print'), retryable: true });
      } else {
        setReplaceError({ message: formatApiError(err, 'print'), retryable: false });
      }
    } finally {
      if (!signal.aborted) {
        replaceInFlightRef.current = false;
        setReplaceSubmitting(false);
      }
    }
  }

  async function handleCheckPendingReplace() {
    const signal = scopeRef.current?.signal;
    if (
      !token || !signal || signal.aborted || replaceInFlightRef.current ||
      !pendingSubmission ||
      pendingSubmission.kind !== 'replace' ||
      replaceChecking
    ) {
      return;
    }
    setReplaceChecking(true);
    setReplaceError(null);
    try {
      const stored = await htmartApi.getPrintJob(token, pendingSubmission.payload.id, operationOptions(signal));
      if (signal.aborted) return;
      const matched = doesPayloadMatchStoredJob(pendingSubmission.payload, stored);
      persistPending({ submission: null });
      setPairedJobs(null);
      recordRecentJob(stored);
      if (matched && stored.replacesJobId) {
        try {
          const prev = await htmartApi.getPrintJob(token, stored.replacesJobId, operationOptions(signal));
          if (signal.aborted) return;
          recordRecentJob(prev);
          setPairedJobs({ previous: prev, replacement: stored });
        } catch {
          // Ignore secondary lookup error.
        }
      }
      if (signal.aborted) return;
      setActiveJob(stored);
      setLookupInput(stored.id);
      setReplaceModalOpen(false);
      setReconciliationBanner({
        tone: matched ? 'success' : 'warning',
        title: matched
          ? 'Đã đối chiếu: máy chủ đã lưu lệnh in tem thay'
          : 'Cảnh báo đối chiếu: lệnh in trên máy chủ có dữ liệu khác',
        message: matched
          ? `Lệnh in thay ${stored.id} đã được máy chủ ghi nhận trước khi mất phản hồi.`
          : `Lệnh in ${stored.id} không khớp yêu cầu tem thay. Hãy kiểm tra chi tiết.`,
      });
      announce(`Đã tìm thấy lệnh in thay ${stored.id} trên máy chủ.`);
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof ApiError && err.status === 404) {
        persistPending({ submission: { ...pendingSubmission, checkedNotFound: true } });
        announce(`Máy chủ chưa có lệnh in thay ${pendingSubmission.payload.id}. Có thể gửi lại.`);
      } else {
        setReplaceError({
          message: formatApiError(err, 'print'),
          retryable: isRetryableApiError(err),
        });
      }
    } finally {
      if (!signal.aborted) setReplaceChecking(false);
    }
  }

  const pendingCreate = pendingSubmission?.kind === 'create' ? pendingSubmission : null;
  const pendingReplaceForActive =
    pendingSubmission?.kind === 'replace' &&
    activeJob &&
    pendingSubmission.payload.replacesJobId === activeJob.id
      ? pendingSubmission
      : null;
  const pendingRejectForActive =
    pendingReject && activeJob && pendingReject.jobId === activeJob.id ? pendingReject : null;

  const jobLockedToOtherWarehouse = activeJob
    ? isPrintJobLockedToOtherWarehouse(activeJob, activeWarehouseId)
    : false;
  const allowReject = Boolean(
    activeJob && user && (!pendingReject || pendingRejectForActive) &&
    canRejectPrintJob(activeJob, activeWarehouseId, role),
  );
  const allowReplace = Boolean(
    activeJob && user && (!pendingSubmission || pendingReplaceForActive) &&
    canReplacePrintJob(activeJob, activeWarehouseId, role),
  );
  const readbackComparison = activeJob ? doesReadbackMatchExpected(activeJob) : null;
  const isCreateLocked = Boolean(pendingCreate);
  const canSubmitCreate =
    canWrite &&
    Boolean(selectedTarget) &&
    !targetsLoading &&
    !createSubmitting &&
    !pendingSubmission;

  return (
    <AppShell
      loginTargetHint="Đăng nhập để in tem hoặc kiểm tra tem đã in."
      warehousePicker={{
        value: activeWarehouseId,
        onChange: handleWarehouseChange,
      }}
    >
      <div className="print-page section-stack">
        <div className="sr-only" role="status" aria-live="polite">
          {liveStatusMessage}
        </div>

        {/* Page Header */}
        <section className="page-header">
          <div className="page-title-group">
            <div className="page-title-row">
              <h1 className="page-title">In tem RFID</h1>
              {activeWarehouseId ? (
                <span className="status-pill neutral">
                  <IconWarehouse size={13} />
                  <span className="code-text">{activeWarehouseId}</span>
                </span>
              ) : null}
              {selectedTarget && isSimulatedPrintTarget(selectedTarget.printerId) ? (
                <span className="status-pill info">Mô phỏng</span>
              ) : null}
            </div>
            <p className="page-subtitle">
              Chọn máy in của kho, in tem rồi dùng máy cầm tay đọc lại để gán tem cho hàng.
            </p>
          </div>
          <div className="page-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm tx-action"
              onClick={() => void loadPrintTargets(activeWarehouseId)}
              aria-disabled={targetsLoading}
              aria-busy={targetsLoading}
            >
              <IconRefresh size={14} />
              <span>{targetsLoading ? 'Đang tải máy in...' : 'Tải lại máy in'}</span>
            </button>
          </div>
        </section>

        {/* Lookup Bar + Recent Session Jobs */}
        <section className="surface print-lookup-card" aria-label="Tra cứu lệnh in theo mã">
          <form className="print-lookup-form" onSubmit={handleLookupSubmit} noValidate>
            <div className="print-lookup-input-group">
              <label htmlFor="print-job-lookup-id" className="field-label">
                Mã lệnh in
              </label>
              <div className="print-lookup-row">
                <input
                  id="print-job-lookup-id"
                  type="text"
                  className="input code-text"
                  placeholder="Nhập mã lệnh in"
                  value={lookupInput}
                  onChange={(event) => {
                    setLookupInput(event.target.value);
                    if (lookupValidationError) setLookupValidationError(null);
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={Boolean(lookupValidationError)}
                />
                <button
                  type="submit"
                  className="btn btn-primary tx-action"
                  aria-disabled={jobLoading}
                  aria-busy={jobLoading}
                >
                  <IconSearch size={15} />
                  <span>{jobLoading ? 'Đang tra...' : 'Mở lệnh in'}</span>
                </button>
              </div>
              {lookupValidationError ? (
                <div className="field-error" role="alert">
                  {lookupValidationError}
                </div>
              ) : null}
            </div>
          </form>

          {recentJobs.length > 0 ? (
            <div className="print-recent-strip">
              <span className="print-recent-label">Lệnh in gần đây trong phiên này:</span>
              <div className="print-recent-list">
                {recentJobs.map((item) => {
                  const active = activeJob?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`print-recent-chip${active ? ' active' : ''}`}
                      onClick={() => void fetchPrintJob(item.id, { clearReconciliation: true })}
                    >
                      <span className="code-text">{item.id}</span>
                      <span className="print-recent-meta">
                        {PRINT_JOB_STATUS_META[item.status].label}
                        {item.warehouseId ? ` · ${item.warehouseId}` : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </section>

        {/* Main 2-Column Workspace */}
        <div className={`print-workspace${canWrite ? '' : ' print-workspace-readonly'}`}>
          {/* Left Column: Targets + Create Job (Operator / Manager / Admin) or Read-Only Notice (Viewer) */}
          <div className="print-stack-md">
            {/* Print Target Status Card */}
            <section className="surface" aria-labelledby="print-targets-heading">
              <div className="print-card-header">
                <div>
                  <h2 id="print-targets-heading" className="print-card-title">
                    Máy in kho <span className="code-text">{activeWarehouseId || '—'}</span>
                  </h2>
                  <p className="print-card-subtitle">
                    Chọn máy in sẽ nhận lệnh in tem.
                  </p>
                </div>
              </div>

              <div className="print-card-body print-stack-sm">
                {targetsLoading ? (
                  <div className="print-loading-box" role="status">
                    <IconClock size={16} />
                    <span>Đang tải danh sách máy in được cấu hình cho kho {activeWarehouseId}...</span>
                  </div>
                ) : targetsError ? (
                  <div
                    className={`alert ${targetsError.status === 403 ? 'alert-warning' : 'alert-error'}`}
                    role="alert"
                  >
                    {targetsError.status === 403 ? (
                      <IconShieldAlert size={17} className="alert-icon" />
                    ) : (
                      <IconAlertCircle size={17} className="alert-icon" />
                    )}
                    <div className="alert-body">
                      <strong>
                        {targetsError.status === 403
                          ? 'Ngoài quyền truy cập kho'
                          : 'Không tải được máy in'}
                      </strong>
                      <p style={{ marginTop: 4 }}>{targetsError.message}</p>
                      {targetsError.status === 403 &&
                      fallbackWarehouseId &&
                      fallbackWarehouseId !== activeWarehouseId ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          style={{ marginTop: 8 }}
                          onClick={() => handleWarehouseChange(fallbackWarehouseId)}
                        >
                          Chuyển về kho {fallbackWarehouseId}
                        </button>
                      ) : targetsError.status !== 403 ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ marginTop: 8 }}
                          onClick={() => void loadPrintTargets(activeWarehouseId)}
                        >
                          <IconRefresh size={14} />
                          <span>Thử tải lại</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : currentTargets.length === 0 ? (
                  <div className="print-empty-targets" role="status">
                    <IconPrinter size={20} />
                    <div>
                      <strong>Kho này chưa có máy in được cấu hình</strong>
                      <p className="field-hint" style={{ marginTop: 4 }}>
                        Không thể gửi lệnh in mới tại kho <code className="code-text">{activeWarehouseId}</code>.
                        Liên hệ quản trị viên để thêm máy in cho kho.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="print-stack-sm">
                    <div className="field-group">
                      <label htmlFor="print-target-select" className="field-label">
                        Máy in
                      </label>
                      <select
                        id="print-target-select"
                        className="input code-text"
                        value={selectedPrinterId}
                        onChange={(event) => {
                          if (isCreateLocked || createSubmitting) return;
                          setSelectedPrinterId(event.target.value);
                          setCreateFieldErrors((prev) => ({ ...prev, target: undefined }));
                        }}
                        disabled={isCreateLocked || createSubmitting || !canWrite}
                      >
                        {currentTargets.map((target) => (
                          <option key={target.printerId} value={target.printerId}>
                            {target.printerId}
                            {isSimulatedPrintTarget(target.printerId) ? ' (mô phỏng)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>


                  </div>
                )}
              </div>
            </section>

            {/* Create Job Card (only shown to roles with write permission) */}
            {canWrite ? (
              <section className="surface" aria-labelledby="print-create-heading">
                <div className="print-card-header">
                  <div>
                    <h2 id="print-create-heading" className="print-card-title">
                      Tạo lệnh in tem mới
                    </h2>
                  </div>
                </div>

                <form className="print-card-body print-stack-md" onSubmit={handleCreateSubmit} noValidate>
                  {pendingSubmission?.kind === 'replace' && !pendingReplaceForActive ? (
                    <div className="alert alert-warning" role="alert">
                      <div className="alert-body">
                        <p>Đang chờ đối chiếu lệnh in tem thay <code className="code-text">{pendingSubmission.payload.id}</code>.</p>
                        <button type="button" className="btn btn-secondary btn-sm"
                          aria-disabled={replaceChecking || replaceSubmitting}
                          onClick={() => void handleCheckPendingReplace()}>
                          Kiểm tra lệnh in tem thay
                        </button>
                        {pendingSubmission.checkedNotFound && pendingSubmission.payload.replacesJobId ? (
                          <button type="button" className="btn btn-ghost btn-sm"
                            onClick={() => {
                              const previousId = pendingSubmission.payload.replacesJobId;
                              if (previousId) void fetchPrintJob(previousId);
                            }}>
                            Mở lệnh in cũ để gửi lại
                          </button>
                        ) : null}
                        {replaceError ? <p>{replaceError.message}</p> : null}
                      </div>
                    </div>
                  ) : null}
                  {pendingCreate && !createSubmitting ? (
                    <div className="alert alert-warning" role="alert">
                      <IconWarningTriangle size={17} className="alert-icon" />
                      <div className="alert-body">
                        <div className="print-banner-head">
                          <strong>Mất phản hồi — Đang giữ cố định lệnh in</strong>
                          <CopyCodeButton
                            value={pendingCreate.payload.id}
                            label="mã lệnh in"
                            onCopied={announce}
                          />
                        </div>
                        <p style={{ marginTop: 4 }}>
                          Mã lệnh in <code className="code-text">{pendingCreate.payload.id}</code> (kho{' '}
                          <code className="code-text">{pendingCreate.payload.warehouseId}</code>, máy in{' '}
                          <code className="code-text">{pendingCreate.payload.printerId}</code>) chưa rõ kết quả
                          từ máy chủ. Hãy tra cứu bằng <strong>Kiểm tra lệnh in</strong> trước; nếu máy chủ chưa
                          lưu, dùng <strong>Gửi lại cùng lệnh in</strong> với nguyên mã và dữ liệu cũ.
                        </p>
                        <div className="print-inline-actions" style={{ marginTop: 10 }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm tx-action"
                            onClick={() => void handleCheckPendingCreate()}
                            aria-disabled={checkingPendingCreate || createSubmitting}
                            aria-busy={checkingPendingCreate}
                          >
                            <IconSearch size={14} />
                            <span>
                              {checkingPendingCreate ? 'Đang tra cứu...' : 'Kiểm tra lệnh in'}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm tx-action"
                            onClick={() => {
                              if (pendingCreate.checkedNotFound && !createSubmitting && !checkingPendingCreate) {
                                void handleRetryPendingCreate();
                              }
                            }}
                            aria-disabled={
                              !pendingCreate.checkedNotFound || createSubmitting || checkingPendingCreate
                            }
                            aria-busy={createSubmitting}
                          >
                            <IconRefresh size={14} />
                            <span>
                              {createSubmitting ? 'Đang gửi lại...' : 'Gửi lại cùng lệnh in'}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={handleStartFreshJob}
                            aria-disabled={createSubmitting || checkingPendingCreate}
                          >
                            Bắt đầu lệnh in mới
                          </button>
                        </div>
                        {pendingCreate.checkedNotFound ? (
                          <p className="field-hint" style={{ marginTop: 6, color: 'var(--warning-text)' }}>
                            Máy chủ trả 404 (chưa có lệnh in này). Bạn có thể bấm “Gửi lại cùng lệnh in”.
                          </p>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  <div className="field-group">
                    <label htmlFor="print-create-id" className="field-label">
                      Mã lệnh in <span className="required-mark">*</span>
                    </label>
                    <div className="print-input-with-action">
                      <input
                        id="print-create-id"
                        type="text"
                        className="input code-text"
                        value={pendingCreate ? pendingCreate.payload.id : jobIdDraft}
                        onChange={(event) => {
                          if (isCreateLocked || createSubmitting) return;
                          setJobIdDraft(event.target.value);
                          setCreateFieldErrors((prev) => ({ ...prev, id: undefined }));
                        }}
                        readOnly={isCreateLocked || createSubmitting}
                        autoComplete="off"
                        spellCheck={false}
                        aria-invalid={Boolean(createFieldErrors.id)}
                      />
                      <CopyCodeButton
                        value={pendingCreate ? pendingCreate.payload.id : jobIdDraft}
                        label="mã lệnh in"
                        onCopied={announce}
                      />
                      {!isCreateLocked ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            setJobIdDraft(generateRequestId('IN'));
                            setCreateFieldErrors((prev) => ({ ...prev, id: undefined }));
                          }}
                          aria-disabled={createSubmitting}
                          title="Cấp mã lệnh in mới cho lượt in khác"
                        >
                          <IconPlus size={14} />
                          <span>Mã mới</span>
                        </button>
                      ) : null}
                    </div>
                    {createFieldErrors.id ? (
                      <div className="field-error" role="alert">
                        {createFieldErrors.id}
                      </div>
                    ) : null}
                  </div>

                  <div className="print-form-grid">
                    <div className="field-group">
                      <label htmlFor="print-create-item-id" className="field-label">
                        Mã cá thể <span className="required-mark">*</span>
                      </label>
                      <input
                        id="print-create-item-id"
                        type="text"
                        className="input code-text"
                        placeholder="Ví dụ: CT-001"
                        value={pendingCreate ? pendingCreate.payload.itemId : itemIdDraft}
                        onChange={(event) => {
                          if (isCreateLocked || createSubmitting) return;
                          setItemIdDraft(event.target.value);
                          setCreateFieldErrors((prev) => ({ ...prev, itemId: undefined }));
                        }}
                        readOnly={isCreateLocked || createSubmitting}
                        autoComplete="off"
                        spellCheck={false}
                        aria-invalid={Boolean(createFieldErrors.itemId)}
                      />
                      {createFieldErrors.itemId ? (
                        <div className="field-error" role="alert">
                          {createFieldErrors.itemId}
                        </div>
                      ) : null}
                    </div>

                    <div className="field-group">
                      <label htmlFor="print-create-sku" className="field-label">
                        Mã SKU <span className="required-mark">*</span>
                      </label>
                      <input
                        id="print-create-sku"
                        type="text"
                        className="input code-text"
                        placeholder="Ví dụ: SP-001"
                        value={pendingCreate ? pendingCreate.payload.sku : skuDraft}
                        onChange={(event) => {
                          if (isCreateLocked || createSubmitting) return;
                          setSkuDraft(event.target.value);
                          setCreateFieldErrors((prev) => ({ ...prev, sku: undefined }));
                        }}
                        readOnly={isCreateLocked || createSubmitting}
                        autoComplete="off"
                        spellCheck={false}
                        aria-invalid={Boolean(createFieldErrors.sku)}
                      />
                      {createFieldErrors.sku ? (
                        <div className="field-error" role="alert">
                          {createFieldErrors.sku}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className="field-group">
                    <label htmlFor="print-create-barcode" className="field-label">
                      Mã vạch <span className="required-mark">*</span>
                    </label>
                    <input
                      id="print-create-barcode"
                      type="text"
                      inputMode="numeric"
                      className="input code-text"
                      placeholder="000000003142"
                      value={pendingCreate ? pendingCreate.payload.barcode : barcodeDraft}
                      onChange={(event) => {
                        if (isCreateLocked || createSubmitting) return;
                        setBarcodeDraft(event.target.value);
                        setCreateFieldErrors((prev) => ({ ...prev, barcode: undefined }));
                      }}
                      readOnly={isCreateLocked || createSubmitting}
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={Boolean(createFieldErrors.barcode)}
                    />
                    <span className="field-hint">
                      {formatTemplateBarcodeHint(selectedTarget?.templateId ?? TEMPLATE_NUMERIC_12)}
                    </span>
                    {createFieldErrors.barcode ? (
                      <div className="field-error" role="alert">
                        {createFieldErrors.barcode}
                      </div>
                    ) : null}
                  </div>

                  <div className="field-group">
                    <label htmlFor="print-create-epc" className="field-label">
                      Mã EPC dự kiến <span className="required-mark">*</span>
                    </label>
                    <input
                      id="print-create-epc"
                      type="text"
                      className="input code-text"
                      placeholder="000000000000000000000ABC"
                      value={pendingCreate ? pendingCreate.payload.expectedEpc : expectedEpcDraft}
                      onChange={(event) => {
                        if (isCreateLocked || createSubmitting) return;
                        setExpectedEpcDraft(event.target.value);
                        setCreateFieldErrors((prev) => ({ ...prev, expectedEpc: undefined }));
                      }}
                      readOnly={isCreateLocked || createSubmitting}
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={Boolean(createFieldErrors.expectedEpc)}
                    />
                    <span className="field-hint">
                      Đúng 24 ký tự thập lục phân (0-9, A-F), giữ nguyên tất cả số 0 ở đầu.
                    </span>
                    {createFieldErrors.expectedEpc ? (
                      <div className="field-error" role="alert">
                        {createFieldErrors.expectedEpc}
                      </div>
                    ) : null}
                  </div>

                  {createFieldErrors.target ? (
                    <div className="field-error" role="alert">
                      {createFieldErrors.target}
                    </div>
                  ) : null}

                  {createError ? (
                    <div className="alert alert-error" role="alert">
                      <IconAlertCircle size={17} className="alert-icon" />
                      <div className="alert-body">{createError.message}</div>
                    </div>
                  ) : null}

                  <div className="print-form-footer">
                    <button
                      type="submit"
                      className="btn btn-primary tx-action"
                      aria-disabled={!canSubmitCreate}
                      aria-busy={createSubmitting}
                    >
                      <IconPrinter size={15} />
                      <span>
                        {createSubmitting
                          ? 'Đang gửi lệnh in...'
                          : !selectedTarget
                            ? 'Chưa chọn được máy in'
                            : 'Gửi lệnh in'}
                      </span>
                    </button>
                  </div>
                </form>
              </section>
            ) : (
              <div className="alert alert-info" role="status">
                <IconInfo size={17} className="alert-icon" />
                <div className="alert-body">
                  <strong>Chế độ chỉ xem</strong>
                  <p style={{ marginTop: 4 }}>
                    Tài khoản vai trò chỉ xem có thể xem máy in được cấu hình và tra cứu trạng thái lệnh in theo mã, không có quyền tạo lệnh in, loại tem lỗi hoặc tạo tem thay.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Active Job Detail & Status */}
          <div className="print-stack-md">
            {reconciliationBanner ? (
              <div
                className={`alert alert-${reconciliationBanner.tone}`}
                role={reconciliationBanner.tone === 'warning' ? 'alert' : 'status'}
              >
                {reconciliationBanner.tone === 'success' ? (
                  <IconCheckCircle size={17} className="alert-icon" />
                ) : reconciliationBanner.tone === 'warning' ? (
                  <IconWarningTriangle size={17} className="alert-icon" />
                ) : (
                  <IconInfo size={17} className="alert-icon" />
                )}
                <div className="alert-body">
                  <strong>{reconciliationBanner.title}</strong>
                  <p style={{ marginTop: 4 }}>{reconciliationBanner.message}</p>
                </div>
              </div>
            ) : null}

            {/* Paired old + replacement jobs summary after replacement completes */}
            {pairedJobs ? (
              <section className="surface print-paired-card" aria-label="Đối chiếu hai lệnh in cũ và thay">
                <div className="print-card-header">
                  <h2 className="print-card-title">Cặp lệnh in tem cũ và tem thay</h2>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setPairedJobs(null)}
                    aria-label="Ẩn khung đối chiếu cặp lệnh in"
                  >
                    <IconX size={15} />
                  </button>
                </div>
                <div className="print-card-body print-paired-grid">
                  <div
                    className={`print-paired-item${activeJob?.id === pairedJobs.previous.id ? ' active' : ''}`}
                  >
                    <div className="print-paired-label">Lệnh in cũ (đã thay)</div>
                    <div className="code-text code-wrap" style={{ fontWeight: 700 }}>
                      {pairedJobs.previous.id}
                    </div>
                    <div style={{ marginTop: 6 }}>
                      <PrintJobStatusBadge status={pairedJobs.previous.status} />
                    </div>
                    <div className="print-paired-codes code-text code-wrap">
                      <div>BC: {pairedJobs.previous.barcode}</div>
                      <div>EPC: {pairedJobs.previous.expectedEpc}</div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ marginTop: 8 }}
                      onClick={() => void fetchPrintJob(pairedJobs.previous.id)}
                    >
                      Xem lệnh in cũ
                    </button>
                  </div>

                  <div
                    className={`print-paired-item${activeJob?.id === pairedJobs.replacement.id ? ' active' : ''}`}
                  >
                    <div className="print-paired-label">Lệnh in mới (tem thay)</div>
                    <div className="code-text code-wrap" style={{ fontWeight: 700 }}>
                      {pairedJobs.replacement.id}
                    </div>
                    <div style={{ marginTop: 6 }}>
                      <PrintJobStatusBadge status={pairedJobs.replacement.status} />
                    </div>
                    <div className="print-paired-codes code-text code-wrap">
                      <div>BC: {pairedJobs.replacement.barcode}</div>
                      <div>EPC: {pairedJobs.replacement.expectedEpc}</div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ marginTop: 8 }}
                      onClick={() => void fetchPrintJob(pairedJobs.replacement.id)}
                    >
                      Xem lệnh in mới
                    </button>
                  </div>
                </div>
              </section>
            ) : null}

            <section className="surface" aria-labelledby="print-detail-heading">
              <div className="print-card-header print-detail-header">
                <div>
                  {activeJob ? <div className="print-detail-eyebrow">Chi tiết lệnh in</div> : null}
                  <h2 id="print-detail-heading" className="print-card-title">
                    {activeJob ? (
                      <span className="print-job-id-headline">
                        <span className="code-text code-wrap">{activeJob.id}</span>
                        <CopyCodeButton value={activeJob.id} label="mã lệnh in" onCopied={announce} />
                      </span>
                    ) : (
                      'Tra cứu lệnh in'
                    )}
                  </h2>
                </div>
                {activeJob ? (
                  <div className="print-detail-status-actions">
                    <PrintJobStatusBadge status={activeJob.status} />
                    {isSimulatedPrintTarget(activeJob.printerId) ? (
                      <span className="status-pill info">Mô phỏng</span>
                    ) : null}
                    <button
                      ref={refreshJobBtnRef}
                      type="button"
                      className="btn btn-secondary btn-sm tx-action"
                      onClick={() => void fetchPrintJob(activeJob.id)}
                      aria-disabled={jobLoading}
                      aria-busy={jobLoading}
                    >
                      <IconRefresh size={14} />
                      <span>{jobLoading ? 'Đang làm mới...' : 'Làm mới'}</span>
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="print-card-body print-stack-md">
                {jobError ? (
                  <div
                    className={`alert ${jobError.status === 403 ? 'alert-warning' : 'alert-error'}`}
                    role="alert"
                  >
                    {jobError.status === 403 ? (
                      <IconShieldAlert size={17} className="alert-icon" />
                    ) : (
                      <IconAlertCircle size={17} className="alert-icon" />
                    )}
                    <div className="alert-body">
                      <strong>
                        {jobError.status === 403
                          ? 'Ngoài quyền truy cập lệnh in'
                          : jobError.status === 404
                            ? `Không tìm thấy lệnh in ${jobError.jobId}`
                            : `Lỗi tải lệnh in ${jobError.jobId}`}
                      </strong>
                      <p style={{ marginTop: 4 }}>{jobError.message}</p>
                    </div>
                  </div>
                ) : null}

                {!activeJob && jobLoading ? (
                  <div className="print-loading-box" role="status">
                    <IconClock size={16} />
                    <span>Đang tải thông tin lệnh in từ máy chủ...</span>
                  </div>
                ) : !activeJob ? (
                  <div className="empty-state">
                    <div className="empty-icon">
                      <IconPrinter size={22} />
                    </div>
                    <p className="empty-desc">
                      Nhập mã lệnh in để xem tiến độ và kết quả đọc lại tem.
                    </p>
                  </div>
                ) : (
                  <>
                    {/* Status explanation + bounded polling indicator */}
                    <div className="print-status-summary">
                      <p>{PRINT_JOB_STATUS_META[activeJob.status].description}</p>
                      {isPrintJobPollingStatus(activeJob.status) ? (
                        <div className="print-poll-hint" role="status">
                          <IconClock size={14} />
                          <span>
                            {pollingTimedOut
                              ? 'Chọn Làm mới để kiểm tra trạng thái mới nhất.'
                              : 'Đang tự cập nhật.'}
                          </span>
                        </div>
                      ) : null}
                    </div>

                    {/* Warehouse mismatch lock */}
                    {jobLockedToOtherWarehouse ? (
                      <div className="alert alert-warning" role="alert">
                        <IconWarningTriangle size={17} className="alert-icon" />
                        <div className="alert-body">
                          <strong>Lệnh in thuộc kho khác — Đã khóa thao tác ghi</strong>
                          <p style={{ marginTop: 4 }}>
                            Lệnh in <code className="code-text">{activeJob.id}</code> thuộc kho{' '}
                            <code className="code-text">{activeJob.warehouseId}</code>, trong khi thanh chọn
                            kho đang là <code className="code-text">{activeWarehouseId}</code>. Chuyển về kho{' '}
                            <code className="code-text">{activeJob.warehouseId}</code> để loại tem hoặc tạo
                            tem thay.
                          </p>
                        </div>
                      </div>
                    ) : null}

                    {/* Replaced-by link (locks old job actions) */}
                    {activeJob.replacedByJobId ? (
                      <div className="alert alert-info" role="status">
                        <IconLink size={17} className="alert-icon" />
                        <div className="alert-body">
                          <strong>Lệnh in này đã được thay thế</strong>
                          <p style={{ marginTop: 4 }}>
                            Các thao tác trên lệnh in cũ đã khóa. Lệnh in thay thế:{' '}
                            <code className="code-text">{activeJob.replacedByJobId}</code>.
                          </p>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm print-link-btn"
                            style={{ marginTop: 8 }}
                            onClick={() =>
                              void fetchPrintJob(activeJob.replacedByJobId!, { clearReconciliation: true })
                            }
                          >
                            <IconArrowRight size={14} />
                            <span>Mở lệnh in thay</span>
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {/* Replaces link */}
                    {activeJob.replacesJobId ? (
                      <div className="alert alert-info" role="status">
                        <IconLink size={17} className="alert-icon" />
                        <div className="alert-body">
                          <strong>Tem thay cho lệnh in {activeJob.replacesJobId}</strong>
                          <p style={{ marginTop: 4 }}>
                            Xử lý tem cũ: {formatDispositionLabel(activeJob.oldLabelDisposition)}
                            {activeJob.reason ? ` · Lý do: ${activeJob.reason}` : ''}
                          </p>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm print-link-btn"
                            style={{ marginTop: 8 }}
                            onClick={() =>
                              void fetchPrintJob(activeJob.replacesJobId!, { clearReconciliation: true })
                            }
                          >
                            <IconLink size={14} />
                            <span>Xem lệnh in cũ</span>
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {/* Pending lost-ACK banners scoped to active job */}
                    {pendingRejectForActive && !rejectModalOpen ? (
                      <div className="alert alert-warning" role="alert">
                        <IconWarningTriangle size={17} className="alert-icon" />
                        <div className="alert-body">
                          <strong>Yêu cầu loại tem đang chờ đối chiếu sau mất phản hồi</strong>
                          <p style={{ marginTop: 4 }}>
                            Mã yêu cầu <code className="code-text">{pendingRejectForActive.requestId}</code> ·
                            Lý do: “{pendingRejectForActive.reason}”.
                          </p>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ marginTop: 8 }}
                            onClick={() => setRejectModalOpen(true)}
                          >
                            Mở lại hộp thoại đối chiếu loại tem
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {pendingReplaceForActive && !replaceModalOpen ? (
                      <div className="alert alert-warning" role="alert">
                        <IconWarningTriangle size={17} className="alert-icon" />
                        <div className="alert-body">
                          <strong>Yêu cầu tạo tem thay đang chờ đối chiếu sau mất phản hồi</strong>
                          <p style={{ marginTop: 4 }}>
                            Mã lệnh in thay{' '}
                            <code className="code-text">{pendingReplaceForActive.payload.id}</code>. Mở lại
                            hộp thoại để kiểm tra trên máy chủ hoặc gửi lại cùng lệnh in thay.
                          </p>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ marginTop: 8 }}
                            onClick={() => setReplaceModalOpen(true)}
                          >
                            Mở lại hộp thoại tem thay
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {/* Core Metadata Grid */}
                    <div className="print-kv-grid">
                      <div className="print-kv-item">
                        <span className="print-kv-label">Kho</span>
                        <span className="code-text">{activeJob.warehouseId ?? '—'}</span>
                      </div>
                      <div className="print-kv-item">
                        <span className="print-kv-label">Máy in</span>
                        <span className="print-kv-inline">
                          <span className="code-text">{activeJob.printerId}</span>
                          {isSimulatedPrintTarget(activeJob.printerId) ? (
                            <span className="status-pill info">Mô phỏng</span>
                          ) : null}
                        </span>
                      </div>
                      <div className="print-kv-item">
                        <span className="print-kv-label">Mẫu tem</span>
                        <span className="code-text code-wrap">{activeJob.templateId}</span>
                      </div>
                      <div className="print-kv-item">
                        <span className="print-kv-label">Mã cá thể</span>
                        <span className="code-text code-wrap">{activeJob.itemId}</span>
                      </div>
                      <div className="print-kv-item">
                        <span className="print-kv-label">Mã SKU</span>
                        <span className="code-text code-wrap">{activeJob.sku}</span>
                      </div>
                    </div>

                    {/* Expected Code 128 & EPC (preserving leading zeros, copyable) */}
                    <div className="print-code-panel">
                      <div className="print-code-block">
                        <div className="print-code-head">
                          <span className="print-kv-label">Code 128 dự kiến</span>
                          <CopyCodeButton value={activeJob.barcode} label="mã vạch" onCopied={announce} />
                        </div>
                        <div className="print-code-value code-text code-wrap">{activeJob.barcode}</div>
                      </div>

                      <div className="print-code-block">
                        <div className="print-code-head">
                          <span className="print-kv-label">EPC 96-bit dự kiến</span>
                          <CopyCodeButton value={activeJob.expectedEpc} label="EPC dự kiến" onCopied={announce} />
                        </div>
                        <div className="print-code-value code-text code-wrap">{activeJob.expectedEpc}</div>
                      </div>
                    </div>

                    {/* Readback & TC22R Verification Section */}
                    {activeJob.status === 'awaiting_readback' ||
                    activeJob.status === 'needs_check' ||
                    activeJob.status === 'assigned' ||
                    activeJob.readback ? (
                      <div className="print-readback-panel">
                        <div className="print-readback-head">
                          <IconBarcode size={16} />
                          <h3>Kiểm tra tem đã in</h3>
                        </div>

                        {activeJob.status === 'awaiting_readback' ||
                        activeJob.status === 'needs_check' ? (
                          <div className="alert alert-info" style={{ marginTop: 10 }}>
                            <IconInfo size={16} className="alert-icon" />
                            <div className="alert-body">
                              <strong>Cách đọc lại tem</strong>
                              <p style={{ marginTop: 4 }}>
                                Đặt tem vừa in trước máy đọc và <strong>để các tem RFID khác
                                ngoài vùng đọc</strong>. Khi máy chủ nhận lượt đọc, kiểm tra Code 128
                                và EPC tại đây.
                              </p>
                            </div>
                          </div>
                        ) : null}

                        {activeJob.readback ? (
                          <div className="print-readback-data">
                            <div className="print-kv-grid">
                              <div className="print-kv-item">
                                <span className="print-kv-label">Thiết bị / Bộ giải mã</span>
                                <span className="code-text">
                                  {activeJob.readback.deviceId} · {activeJob.readback.decoder}
                                </span>
                              </div>
                              <div className="print-kv-item">
                                <span className="print-kv-label">Mã lượt đọc</span>
                                <span className="code-text code-wrap">{activeJob.readback.requestId}</span>
                              </div>
                            </div>

                            <div className="print-readback-compare">
                              <div>
                                <div className="print-kv-label">
                                  Barcode đọc thực tế{' '}
                                  <span
                                    className={
                                      readbackComparison?.barcodeMatched
                                        ? 'print-match-ok'
                                        : 'print-match-bad'
                                    }
                                  >
                                    ({readbackComparison?.barcodeMatched ? 'Khớp dự kiến' : 'Không khớp'})
                                  </span>
                                </div>
                                <div className="code-text code-wrap" style={{ marginTop: 4 }}>
                                  {activeJob.readback.barcode}
                                </div>
                              </div>

                              <div>
                                <div className="print-kv-label">
                                  EPC đọc thực tế ({activeJob.readback.epcs.length} tem){' '}
                                  <span
                                    className={
                                      readbackComparison?.epcMatched
                                        ? 'print-match-ok'
                                        : 'print-match-bad'
                                    }
                                  >
                                    (
                                    {readbackComparison?.epcMatched
                                      ? 'Khớp duy nhất EPC dự kiến'
                                      : 'Cần đối chiếu'}
                                    )
                                  </span>
                                </div>
                                {activeJob.readback.epcs.length === 0 ? (
                                  <div className="field-hint" style={{ marginTop: 4 }}>
                                    Không đọc được EPC nào trong vùng đọc.
                                  </div>
                                ) : (
                                  <ul className="print-epc-list">
                                    {activeJob.readback.epcs.map((epc) => (
                                      <li key={epc} className="code-text code-wrap">
                                        {epc}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="print-readback-empty">
                            <IconClock size={15} />
                            <span>
                              Chưa có bản ghi đọc lại từ máy chủ. Trạng thái tiếp tục giữ nguyên cho đến khi
                              TC22R gửi kết quả hoặc người vận hành loại tem lỗi.
                            </span>
                          </div>
                        )}
                      </div>
                    ) : null}

                    {/* Rejection Metadata */}
                    {activeJob.rejection ? (
                      <div className="print-rejection-box">
                        <div className="print-kv-label">Thông tin loại tem thủ công</div>
                        <p style={{ marginTop: 4 }}>{activeJob.rejection.reason}</p>
                        <span className="field-hint code-text">
                          Mã tra cứu: {activeJob.rejection.requestId}
                        </span>
                      </div>
                    ) : null}

                    {/* Job Actions Bar (hidden for viewer) */}
                    {canWrite ? (
                      <div className="print-job-actions">
                        {allowReject ? (
                          <button
                            ref={rejectTriggerRef}
                            type="button"
                            className="btn btn-danger tx-action"
                            onClick={() => {
                              setRejectError(null);
                              setRejectModalOpen(true);
                            }}
                          >
                            <IconAlertCircle size={15} />
                            <span>Loại tem lỗi</span>
                          </button>
                        ) : null}

                        {allowReplace ? (
                          <button
                            ref={replaceTriggerRef}
                            type="button"
                            className="btn btn-primary tx-action"
                            onClick={() => {
                              if (currentTargets.length === 0) return;
                              setReplaceError(null);
                              setReplaceModalOpen(true);
                            }}
                            aria-disabled={currentTargets.length === 0}
                          >
                            <IconPrinter size={15} />
                            <span>Tạo tem thay</span>
                          </button>
                        ) : null}

                        {allowReplace && currentTargets.length === 0 ? (
                          <span className="field-hint">
                            Kho hiện hành chưa có máy in được cấu hình nên chưa thể phát hành tem thay.
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </section>
          </div>
        </div>

        {/* Reject Print Job Modal */}
        {rejectModalOpen && activeJob ? (
          <RejectPrintJobModal
            job={activeJob}
            pendingReject={pendingRejectForActive}
            submitting={rejectSubmitting}
            checking={rejectChecking}
            error={rejectError}
            onClose={() => {
              setRejectModalOpen(false);
              setRejectError(null);
              window.requestAnimationFrame(() => rejectTriggerRef.current?.focus());
            }}
            onSubmit={(reqId, reason) => executeReject(activeJob.id, reqId, reason)}
            onReloadJob={handleReloadJobForReject}
            onRetry={() =>
              pendingRejectForActive
                ? executeReject(
                    pendingRejectForActive.jobId,
                    pendingRejectForActive.requestId,
                    pendingRejectForActive.reason,
                  )
                : Promise.resolve()
            }
            onClearPending={() => {
              persistPending({ reject: null });
              setRejectError(null);
            }}
          />
        ) : null}

        {/* Replacement Print Job Modal */}
        {replaceModalOpen && activeJob ? (
          <ReplacePrintJobModal
            previousJob={activeJob}
            targets={currentTargets}
            initialTargetPrinterId={selectedPrinterId}
            pendingSubmission={pendingReplaceForActive}
            submitting={replaceSubmitting}
            checking={replaceChecking}
            error={replaceError}
            onClose={() => {
              setReplaceModalOpen(false);
              setReplaceError(null);
              window.requestAnimationFrame(() => replaceTriggerRef.current?.focus());
            }}
            onSubmit={executeReplaceSubmission}
            onCheckPending={handleCheckPendingReplace}
            onRetryPending={() =>
              pendingReplaceForActive
                ? executeReplaceSubmission(pendingReplaceForActive.payload)
                : Promise.resolve()
            }
            onResetPending={() => {
              persistPending({ submission: null });
              setReplaceError(null);
            }}
            onCopied={announce}
          />
        ) : null}
      </div>
    </AppShell>
  );
}

export default function PrintJobsPage() {
  return (
    <Suspense
      fallback={
        <div className="main-container">
          <div className="surface">
            <div className="print-card-body">Đang tải màn In tem RFID...</div>
          </div>
        </div>
      }
    >
      <PrintJobsContent />
    </Suspense>
  );
}
