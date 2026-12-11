'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSession } from '@/context/SessionContext';
import { htmartApi } from '@/lib/api';
import {
  createAsyncSequenceGuard,
  EXPECTED_CSV_HEADER,
  formatBytesVi,
  generateBatchId,
  isValidIdentifier,
  MAX_API_BODY_BYTES,
  measureJsonPayloadBytes,
} from '@/lib/dependencies';
import { ApiError, formatApiError, isRetryableApiError } from '@/lib/errors';
import type { CatalogImportDetail, CreateCatalogImportRequest } from '@/lib/types';
import { IconAlertCircle, IconFileSpreadsheet, IconUpload, IconX } from './Icons';

interface ImportCsvModalProps {
  warehouseId: string;
  returnFocusTo?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onCreated: (batch: CatalogImportDetail) => void;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
    if (el.classList.contains('sr-only')) return false;
    return el.getClientRects().length > 0;
  });
}

export function ImportCsvModal({
  warehouseId,
  returnFocusTo,
  onClose,
  onCreated,
}: ImportCsvModalProps) {
  const { token, handleUnauthorized } = useSession();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const batchInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const readGuardRef = useRef(createAsyncSequenceGuard());
  const didCreateRef = useRef(false);

  const [mounted, setMounted] = useState(false);
  const [batchId, setBatchId] = useState(() => generateBatchId());
  const [fileName, setFileName] = useState<string | null>(null);
  const [csvContent, setCsvContent] = useState<string | null>(null);
  const [readingFile, setReadingFile] = useState(false);
  const [readingFileName, setReadingFileName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pendingAttempt, setPendingAttempt] = useState<CreateCatalogImportRequest | null>(null);
  const [canCheckExistingId, setCanCheckExistingId] = useState<string | null>(null);

  const requestClose = useCallback(() => {
    if (submitting || checkingStatus) return;
    readGuardRef.current.invalidate();
    onClose();
  }, [submitting, checkingStatus, onClose]);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const appShell = document.getElementById('htmart-app-shell') as
      | (HTMLElement & { inert: boolean })
      | null;
    const prevOverflow = document.body.style.overflow;

    if (appShell) {
      appShell.inert = true;
      appShell.setAttribute('aria-hidden', 'true');
    }
    document.body.style.overflow = 'hidden';

    const focusTimer = window.requestAnimationFrame(() => {
      if (batchInputRef.current && !batchInputRef.current.disabled) {
        batchInputRef.current.focus();
      } else {
        const focusables = dialogRef.current ? getFocusableElements(dialogRef.current) : [];
        (focusables[0] ?? dialogRef.current)?.focus();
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

    document.addEventListener('focusin', handleFocusIn);

    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.removeEventListener('focusin', handleFocusIn);
      document.body.style.overflow = prevOverflow;
      if (appShell) {
        appShell.inert = false;
        appShell.removeAttribute('aria-hidden');
      }
      if (!didCreateRef.current) {
        const restoreTarget = returnFocusTo?.current ?? previouslyFocused;
        if (restoreTarget && restoreTarget.isConnected) {
          restoreTarget.focus();
        }
      }
    };
  }, [mounted, returnFocusTo]);

  useEffect(() => {
    if (!mounted) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;

      if (event.key === 'Escape') {
        if (!submitting && !checkingStatus) {
          event.preventDefault();
          requestClose();
        }
        return;
      }

      if (event.key === 'Tab') {
        const focusables = getFocusableElements(dialog);
        if (focusables.length === 0) {
          event.preventDefault();
          dialog.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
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
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [mounted, submitting, checkingStatus, requestClose]);

  const trimmedId = batchId.trim();
  const payloadBytes =
    csvContent !== null && trimmedId
      ? measureJsonPayloadBytes({ id: trimmedId, warehouseId, csv: csvContent })
      : 0;
  const exceedsApiLimit = payloadBytes > MAX_API_BODY_BYTES;
  const isLockedForRetry = pendingAttempt !== null;
  const isSubmitDisabled =
    readingFile ||
    submitting ||
    checkingStatus ||
    (!pendingAttempt && (csvContent === null || exceedsApiLimit));

  async function loadFile(file: File) {
    const seq = readGuardRef.current.next();

    // Clear previous file immediately so the old CSV can never be submitted while reading the new file.
    setCsvContent(null);
    setFileName(null);
    setFileError(null);
    setSubmitError(null);
    setPendingAttempt(null);
    setCanCheckExistingId(null);
    setReadingFile(true);
    setReadingFileName(file.name);

    try {
      const buffer = await file.arrayBuffer();
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      if (!readGuardRef.current.isCurrent(seq)) return;
      setFileName(file.name);
      setCsvContent(decoded);
    } catch {
      if (!readGuardRef.current.isCurrent(seq)) return;
      setFileName(null);
      setCsvContent(null);
      setFileError('Tệp không đúng bảng mã UTF-8. Vui lòng xuất hoặc lưu lại CSV dưới dạng UTF-8.');
    } finally {
      if (readGuardRef.current.isCurrent(seq)) {
        setReadingFile(false);
        setReadingFileName(null);
      }
    }
  }

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await loadFile(file);
  }

  async function handleDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (isLockedForRetry || submitting || checkingStatus) return;
    const file = event.dataTransfer.files?.[0];
    if (file) {
      await loadFile(file);
    }
  }

  async function submitAttempt(attempt: CreateCatalogImportRequest) {
    if (!token) return;
    setSubmitting(true);
    setSubmitError(null);
    setCanCheckExistingId(null);

    try {
      await htmartApi.createCatalogImport(token, attempt, handleUnauthorized);
      const verified = await htmartApi.getCatalogImport(token, attempt.id, undefined, handleUnauthorized);
      didCreateRef.current = true;
      setPendingAttempt(null);
      onCreated(verified);
    } catch (error) {
      if (isRetryableApiError(error)) {
        setPendingAttempt(attempt);
        setSubmitError(
          `Mất kết nối hoặc chưa nhận được xác nhận từ máy chủ cho lô ${attempt.id}. Gửi lại sẽ giữ nguyên mã lô và nội dung cũ để tránh tạo trùng.`,
        );
      } else {
        if (error instanceof ApiError && error.code === 'IDEMPOTENCY_CONFLICT') {
          setCanCheckExistingId(attempt.id);
        }
        setPendingAttempt(null);
        setSubmitError(formatApiError(error, 'import'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readingFile || submitting || checkingStatus) {
      return;
    }

    if (pendingAttempt) {
      await submitAttempt(pendingAttempt);
      return;
    }

    setSubmitError(null);
    if (!isValidIdentifier(trimmedId)) {
      setSubmitError(
        'Mã lô không hợp lệ. Chỉ dùng chữ cái không dấu, chữ số, dấu gạch ngang (-) hoặc gạch dưới (_), dài 1–64 ký tự.',
      );
      batchInputRef.current?.focus();
      return;
    }
    if (csvContent === null) {
      setSubmitError('Vui lòng chọn tệp CSV UTF-8 trước khi gửi kiểm tra.');
      return;
    }
    if (exceedsApiLimit) {
      setSubmitError(
        `Nội dung gửi lên (${formatBytesVi(payloadBytes)}) vượt giới hạn 16 KiB. Vui lòng chia nhỏ tệp CSV rồi thử lại.`,
      );
      return;
    }

    const attempt: CreateCatalogImportRequest = {
      id: trimmedId,
      warehouseId,
      csv: csvContent,
    };
    await submitAttempt(attempt);
  }

  async function handleVerifyBatchStatus(idToCheck: string) {
    if (!token) return;
    setCheckingStatus(true);
    setSubmitError(null);

    try {
      const verified = await htmartApi.getCatalogImport(token, idToCheck, undefined, handleUnauthorized);
      didCreateRef.current = true;
      setPendingAttempt(null);
      onCreated(verified);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setSubmitError(
          `Lô ${idToCheck} chưa được ghi nhận trên máy chủ. Bạn có thể bấm "Gửi lại cùng mã lô" để gửi lại an toàn.`,
        );
      } else {
        setSubmitError(formatApiError(error, 'import'));
      }
    } finally {
      setCheckingStatus(false);
    }
  }

  if (!mounted) return null;

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          requestClose();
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
          <h2 id={titleId} className="modal-title">
            Nhập danh mục từ tệp CSV
          </h2>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={requestClose}
            disabled={submitting || checkingStatus}
            aria-label="Đóng hộp thoại nhập CSV"
          >
            <IconX size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="modal-body">
            <div className="field-group">
              <span className="field-label">Kho đích</span>
              <div>
                <span className="status-pill info">
                  <span className="code-text">{warehouseId}</span>
                </span>
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="import-batch-id" className="field-label">
                Mã lô nhập
              </label>
              <input
                ref={batchInputRef}
                id="import-batch-id"
                type="text"
                className="input code-text"
                value={batchId}
                onChange={(event) => {
                  setBatchId(event.target.value);
                  if (submitError) setSubmitError(null);
                }}
                disabled={submitting || checkingStatus || isLockedForRetry}
                placeholder="Ví dụ: LO-001"
                autoComplete="off"
                spellCheck={false}
                maxLength={64}
                required
              />
              <p className="field-hint">
                Chỉ gồm chữ cái không dấu, chữ số, dấu <code>-</code> hoặc <code>_</code> (tối đa 64 ký tự).
              </p>
            </div>

            <div className="field-group">
              <label htmlFor="import-csv-trigger" className="field-label">
                Tệp CSV (UTF-8)
              </label>
              <div
                className={`file-dropzone${dragging ? ' dragging' : ''}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  if (!isLockedForRetry && !submitting && !checkingStatus) {
                    setDragging(true);
                  }
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
              >
                <IconFileSpreadsheet size={24} />
                <div style={{ fontSize: '14px', fontWeight: 500 }}>
                  Kéo thả tệp CSV UTF-8 vào đây hoặc chọn từ máy
                </div>
                <p className="field-hint">
                  Tiêu đề chuẩn: <code className="code-text code-wrap">{EXPECTED_CSV_HEADER}</code>
                </p>
                <input
                  ref={fileInputRef}
                  id="import-csv-file"
                  type="file"
                  accept=".csv,text/csv"
                  tabIndex={-1}
                  aria-hidden="true"
                  className="sr-only"
                  onChange={handleFileChange}
                  disabled={submitting || checkingStatus || isLockedForRetry}
                />
                <button
                  id="import-csv-trigger"
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={submitting || checkingStatus || isLockedForRetry}
                >
                  <IconUpload size={15} />
                  <span>{fileName ? 'Đổi tệp CSV' : 'Chọn tệp CSV'}</span>
                </button>
              </div>

              {readingFile ? (
                <div className="file-meta" role="status" aria-live="polite">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontWeight: 500 }}>
                    <span className="spinner spinner-sm" aria-hidden="true" />
                    <span>Đang đọc tệp…</span>
                  </span>
                  {readingFileName ? <span className="file-meta-name">{readingFileName}</span> : null}
                </div>
              ) : fileName && csvContent !== null ? (
                <div className="file-meta">
                  <span className="file-meta-name" title={fileName}>
                    {fileName}
                  </span>
                  <span className={`file-meta-size${exceedsApiLimit ? ' over-limit' : ''}`}>
                    Dung lượng gửi: {formatBytesVi(payloadBytes)} / 16 KiB
                  </span>
                </div>
              ) : null}

              <p className="field-hint">
                Giữ nguyên các số 0 ở đầu mã hàng và mã tem trong tệp CSV.
              </p>
            </div>

            {fileError ? (
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-text">{fileError}</p>
                </div>
              </div>
            ) : null}

            {exceedsApiLimit ? (
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-title">Dữ liệu quá lớn</p>
                  <p className="alert-text">
                    Dung lượng cần gửi là {formatBytesVi(payloadBytes)}, vượt ngưỡng tối đa 16 KiB (
                    {MAX_API_BODY_BYTES.toLocaleString('vi-VN')} byte). Hãy chia nhỏ tệp CSV rồi thử lại.
                  </p>
                </div>
              </div>
            ) : null}

            {submitError ? (
              <div className={`alert ${isLockedForRetry ? 'alert-warning' : 'alert-error'}`} role="alert">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-text">{submitError}</p>
                  {pendingAttempt ? (
                    <div className="alert-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleVerifyBatchStatus(pendingAttempt.id)}
                        disabled={submitting || checkingStatus}
                      >
                        {checkingStatus ? 'Đang kiểm tra…' : 'Kiểm tra trạng thái lô'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setPendingAttempt(null);
                          setSubmitError(null);
                        }}
                        disabled={submitting || checkingStatus}
                      >
                        Nhập tệp khác
                      </button>
                    </div>
                  ) : canCheckExistingId ? (
                    <div className="alert-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleVerifyBatchStatus(canCheckExistingId)}
                        disabled={submitting || checkingStatus}
                      >
                        {checkingStatus ? 'Đang kiểm tra…' : 'Mở lô hiện có'}
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={requestClose}
              disabled={submitting || checkingStatus}
            >
              Hủy
            </button>
            <button type="submit" className="btn btn-primary" disabled={isSubmitDisabled}>
              {readingFile ? (
                <>
                  <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                  Đang đọc tệp…
                </>
              ) : submitting ? (
                <>
                  <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                  Đang gửi &amp; xác nhận…
                </>
              ) : pendingAttempt ? (
                'Gửi lại cùng mã lô'
              ) : (
                <>
                  <IconUpload size={15} />
                  <span>Kiểm tra tệp</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
