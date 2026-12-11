'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  BrandMark,
  IconAlertCircle,
  IconCheckCircle,
  IconClock,
  IconCopy,
  IconEye,
  IconEyeOff,
  IconInfo,
  IconLogOut,
  IconPlus,
  IconRefresh,
  IconWarningTriangle,
} from '@/components/Icons';
import { formatOnboardingError } from '@/lib/onboarding';
import {
  CUSTOMER_NAME_MAX_LENGTH,
  formatOnboardingDateTimeVi,
  getOnboardingErrorCode,
  isOnboardingForbiddenError,
  isOnboardingRetryableError,
  isOnboardingUnauthorizedError,
  parseOnboardingExpiry,
  ONBOARDING_STATUS_META,
  validateCreateCustomerInput,
  type CreateCustomerFieldErrors,
} from '@/lib/onboarding-ui';
import type {
  CreateOnboardingCustomerRequest,
  IssueOnboardingKeyRequest,
  LoginRequest,
  OnboardingCustomer,
  OnboardingCustomerStatus,
  OnboardingKeyDetails,
  OnboardingKeyRequest,
  OnboardingLoginResponse,
} from '@/lib/types';
import { IconBan, IconCheck, IconKey, IconShieldCheck, IconUsers } from './OnboardingIcons';
import { OnboardingModal } from './OnboardingModal';
import { CustomerKeyDetailsModal, type CustomerKeyDialog } from './CustomerKeyDetailsModal';
import './onboarding.css';

export interface CustomerManagementViewProps {
  /** Phiên quản trị HTMart hiện tại (null nếu cần đăng nhập quản trị HTMart). */
  session: OnboardingLoginResponse | null;
  /** Danh sách hồ sơ khách hàng hiện có. */
  customers: OnboardingCustomer[];
  /** Trạng thái đang tải danh sách khách hàng. */
  loadingCustomers?: boolean;
  /** Lỗi khi tải danh sách (nếu có). */
  listError?: unknown;
  /** Thông báo phiên (ví dụ sau khi nhận HTTP 401 đưa về màn đăng nhập). */
  sessionNotice?: string | null;
  /** Thông báo khi nhận HTTP 403 nhưng vẫn giữ phiên kho hiện tại. */
  forbiddenNotice?: string | null;
  /** Xóa thông báo phiên khi người dùng thao tác lại trên biểu mẫu đăng nhập. */
  onClearSessionNotice?: () => void;
  /** Đăng nhập phiên quản trị HTMart (khớp onboardingApi.login). */
  onLogin: (payload: LoginRequest) => Promise<OnboardingLoginResponse>;
  /** Đăng xuất phiên quản trị HTMart (khớp onboardingApi.logout). */
  onLogout: () => Promise<void>;
  /** Tải lại danh sách khách hàng mới nhất (khớp onboardingApi.listCustomers). */
  onRefreshCustomers: () => Promise<OnboardingCustomer[]>;
  /** Tạo khách mới hoặc gửi lại cùng hồ sơ đang chuẩn bị (khớp onboardingApi.createCustomer). */
  onCreateCustomer: (payload: CreateOnboardingCustomerRequest) => Promise<OnboardingCustomer>;
  /** Cấp hoặc cấp lại Key sử dụng với keyVersion mới nhất (khớp onboardingApi.issueKey). */
  onIssueKey: (payload: IssueOnboardingKeyRequest) => Promise<OnboardingCustomer & { key: string }>;
  onViewKey?: (customerId: string) => Promise<OnboardingKeyDetails>;
  /** Thu hồi Key đang chờ kích hoạt với keyVersion mới nhất (khớp onboardingApi.revokeKey). */
  onRevokeKey: (payload: OnboardingKeyRequest) => Promise<OnboardingCustomer>;
  /** Gọi khi gặp HTTP 401 ở các thao tác quản trị để đưa về đăng nhập quản trị HTMart. */
  onUnauthorized?: () => void;
}

type ActionBannerState =
  | {
      tone: 'success' | 'info' | 'warning' | 'error';
      title?: string;
      message: string;
      showReload?: boolean;
      preserveWarehouseNote?: boolean;
    }
  | null;

interface IssuedKeyHandover {
  customer: OnboardingCustomer;
  key: string;
  reissued: boolean;
}

interface ConfirmDialogState {
  mode: 'issue' | 'reissue' | 'revoke';
  customer: OnboardingCustomer;
}

interface LostIssueRecoveryState {
  customerId: string;
  customerName: string;
  reloaded: boolean;
}

async function copyTextSafely(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function CustomerStatusPill({ status }: { status: OnboardingCustomerStatus }) {
  const meta = ONBOARDING_STATUS_META[status];
  return (
    <span className={`status-pill ${meta.pillClass}`}>
      {status === 'active' ? (
        <IconCheckCircle size={13} />
      ) : (status === 'key-expired' || status === 'access-expired') ? (
        <IconAlertCircle size={13} />
      ) : status === 'awaiting-key' ? (
        <IconKey size={13} />
      ) : (
        <IconClock size={13} />
      )}
      <span>{meta.label}</span>
    </span>
  );
}

function hasPendingKey(customer: OnboardingCustomer) {
  return customer.keyExpiresAt !== null && Date.parse(customer.keyExpiresAt) > Date.now();
}

function CustomerTimeSummary({ customer }: { customer: OnboardingCustomer }) {
  if (customer.status === 'preparing') {
    return <span className="ob-time-muted">Đang khởi tạo dữ liệu</span>;
  }
  if (customer.status === 'awaiting-key') {
    return <span className="ob-time-muted">Chưa cấp Key</span>;
  }
  if (customer.status === 'awaiting-activation') {
    return (
      <div>
        <div className="ob-time-label">Hạn sử dụng Key</div>
        <div className="ob-time-primary">{formatOnboardingDateTimeVi(customer.keyExpiresAt)}</div>
      </div>
    );
  }
  if (customer.status === 'key-expired') {
    return (
      <div>
        <div className="ob-time-label">Hết hạn lúc</div>
        <div className="ob-time-primary">{formatOnboardingDateTimeVi(customer.keyExpiresAt)}</div>
      </div>
    );
  }
  return (
    <div>
      <div className="ob-time-label">Quyền sử dụng đến</div>
      <div className="ob-time-primary">{formatOnboardingDateTimeVi(customer.accessExpiresAt)}</div>
      {hasPendingKey(customer) ? <div className="ob-time-label">Key gia hạn chờ nhập</div> : null}
    </div>
  );
}

export function CustomerManagementView({
  session,
  customers,
  loadingCustomers = false,
  listError = null,
  sessionNotice = null,
  forbiddenNotice = null,
  onClearSessionNotice,
  onLogin,
  onLogout,
  onRefreshCustomers,
  onCreateCustomer,
  onIssueKey,
  onViewKey,
  onRevokeKey,
  onUnauthorized,
}: CustomerManagementViewProps) {
  const loginHeadingId = useId();
  const loginIdRef = useRef<HTMLInputElement>(null);
  const loginPasswordRef = useRef<HTMLInputElement>(null);

  // Login form state (only kept in memory while on unauthenticated screen)
  const [loginAccountId, setLoginAccountId] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loginSubmitting, setLoginSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Authenticated workspace state
  const [loggingOut, setLoggingOut] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<ActionBannerState>(null);
  const [lostIssueRecovery, setLostIssueRecovery] = useState<LostIssueRecoveryState | null>(null);

  // Inline code copy feedback (customerId / adminId)
  const [copiedCodeKey, setCopiedCodeKey] = useState<string | null>(null);
  const copiedCodeTimerRef = useRef<number | null>(null);

  // Create customer modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createId, setCreateId] = useState('');
  const [createAdminId, setCreateAdminId] = useState('');
  const [createFieldErrors, setCreateFieldErrors] = useState<CreateCustomerFieldErrors>({});
  const [createSubmitError, setCreateSubmitError] = useState<{
    tone: 'error' | 'warning';
    message: string;
    canRetrySame: boolean;
  } | null>(null);
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const createNameRef = useRef<HTMLInputElement>(null);
  const createIdRef = useRef<HTMLInputElement>(null);
  const createAdminIdRef = useRef<HTMLInputElement>(null);

  // Confirm Reissue / Revoke modal state
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [confirmSubmitting, setConfirmSubmitting] = useState(false);
  const keyExpiryRef = useRef<HTMLInputElement>(null);
  const [confirmError, setConfirmError] = useState<{
    message: string;
    showReload: boolean;
  } | null>(null);

  const [keyDialog, setKeyDialog] = useState<CustomerKeyDialog | null>(null);
  const keyDialogRequest = useRef(0);

  // One-time Key Handover modal state (wiped immediately upon closing)
  const [issuedHandover, setIssuedHandover] = useState<IssuedKeyHandover | null>(null);
  const [keyCopied, setKeyCopied] = useState(false);
  const [keyCopyFallback, setKeyCopyFallback] = useState(false);
  const keyCopyBtnRef = useRef<HTMLButtonElement>(null);
  const keyCopyTimerRef = useRef<number | null>(null);

  // Restore focus to whichever control opened the modal flow
  const modalReturnFocusRef = useRef<HTMLElement | null>(null);

  const clearTimers = useCallback(() => {
    if (copiedCodeTimerRef.current !== null) {
      window.clearTimeout(copiedCodeTimerRef.current);
      copiedCodeTimerRef.current = null;
    }
    if (keyCopyTimerRef.current !== null) {
      window.clearTimeout(keyCopyTimerRef.current);
      keyCopyTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearTimers();
    };
  }, [clearTimers]);

  // Wipe all sensitive in-memory state immediately if HTMart admin session ends
  useEffect(() => {
    if (!session) {
      keyDialogRequest.current++;
      setKeyDialog(null);
      setIssuedHandover(null);
      setKeyCopied(false);
      setKeyCopyFallback(false);
      setCreateOpen(false);
      setConfirmDialog(null);
      setConfirmError(null);
      setActionBanner(null);
      setLostIssueRecovery(null);
      setRowBusyId(null);
      setRefreshing(false);
      setLoggingOut(false);
    }
  }, [session]);

  const handleCloseHandover = useCallback(() => {
    // Explicitly remove Key from React state on close
    setIssuedHandover(null);
    setKeyCopied(false);
    setKeyCopyFallback(false);
    if (keyCopyTimerRef.current !== null) {
      window.clearTimeout(keyCopyTimerRef.current);
      keyCopyTimerRef.current = null;
    }
  }, []);

  const handleCloseCreateModal = useCallback(() => {
    if (createSubmitting) return;
    setCreateOpen(false);
    setCreateSubmitError(null);
    setCreateFieldErrors({});
  }, [createSubmitting]);

  const handleCloseConfirmModal = useCallback(() => {
    if (confirmSubmitting) return;
    setConfirmDialog(null);
    setConfirmError(null);
  }, [confirmSubmitting]);

  const captureFocusTrigger = () => {
    modalReturnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  };

  async function loadKeyDetails(customer: OnboardingCustomer) {
    if (!onViewKey) return;
    const request = ++keyDialogRequest.current;
    setKeyDialog({ customer, state: 'loading' });
    try {
      const details = await onViewKey(customer.id);
      if (request === keyDialogRequest.current) setKeyDialog({ customer, state: 'ready', details });
    } catch (error) {
      if (request === keyDialogRequest.current) {
        setKeyDialog({ customer, state: 'error', message: formatOnboardingError(error, 'viewKey') });
      }
    }
  }

  function closeKeyDetails() {
    keyDialogRequest.current++;
    setKeyDialog(null);
  }

  const openCreateModal = (prefill?: CreateOnboardingCustomerRequest) => {
    captureFocusTrigger();
    if (prefill) {
      setCreateName(prefill.name);
      setCreateId(prefill.id);
      setCreateAdminId(prefill.adminId);
    } else {
      setCreateName('');
      setCreateId('');
      setCreateAdminId('');
    }
    setCreateFieldErrors({});
    setCreateSubmitError(null);
    setCreateOpen(true);
  };

  const openConfirmModal = (mode: ConfirmDialogState['mode'], customer: OnboardingCustomer) => {
    captureFocusTrigger();
    setConfirmError(null);
    setConfirmDialog({ mode, customer });
  };

  async function handleCopyInlineCode(keyId: string, value: string) {
    const ok = await copyTextSafely(value);
    if (!ok) return;
    setCopiedCodeKey(keyId);
    if (copiedCodeTimerRef.current !== null) {
      window.clearTimeout(copiedCodeTimerRef.current);
    }
    copiedCodeTimerRef.current = window.setTimeout(() => {
      setCopiedCodeKey(null);
      copiedCodeTimerRef.current = null;
    }, 2200);
  }

  async function handleCopyIssuedKey() {
    if (!issuedHandover) return;
    const ok = await copyTextSafely(issuedHandover.key);
    if (ok) {
      setKeyCopyFallback(false);
      setKeyCopied(true);
      if (keyCopyTimerRef.current !== null) {
        window.clearTimeout(keyCopyTimerRef.current);
      }
      keyCopyTimerRef.current = window.setTimeout(() => {
        setKeyCopied(false);
        keyCopyTimerRef.current = null;
      }, 3000);
    } else {
      setKeyCopied(false);
      setKeyCopyFallback(true);
    }
  }

  function handleAdminAuthError(error: unknown): boolean {
    if (isOnboardingUnauthorizedError(error)) {
      setIssuedHandover(null);
      setCreateOpen(false);
      setConfirmDialog(null);
      onUnauthorized?.();
      return true;
    }
    if (isOnboardingForbiddenError(error)) {
      setCreateOpen(false);
      setConfirmDialog(null);
      setActionBanner({
        tone: 'error',
        title: 'Không có quyền quản lý khách hàng HTMart',
        message: 'Tài khoản này không có quyền quản lý khách hàng HTMart.',
        preserveWarehouseNote: true,
      });
      return true;
    }
    return false;
  }

  async function handleLoginSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loginSubmitting) return;
    setLoginError(null);
    onClearSessionNotice?.();

    const trimmedId = loginAccountId.trim();
    if (!trimmedId) {
      setLoginError('Vui lòng nhập mã tài khoản quản trị HTMart.');
      loginIdRef.current?.focus();
      return;
    }
    if (!loginPassword) {
      setLoginError('Vui lòng nhập mật khẩu.');
      loginPasswordRef.current?.focus();
      return;
    }

    setLoginSubmitting(true);
    try {
      await onLogin({ id: trimmedId, password: loginPassword });
      setLoginPassword('');
      setShowLoginPassword(false);
    } catch (error) {
      if (isOnboardingForbiddenError(error)) {
        setLoginError(
          'Tài khoản này không có quyền quản lý khách hàng HTMart. Phiên kho hiện tại vẫn được giữ nguyên.',
        );
      } else {
        setLoginError(formatOnboardingError(error, 'login'));
      }
    } finally {
      setLoginSubmitting(false);
    }
  }

  async function handleLogoutClick() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      setIssuedHandover(null);
      await onLogout();
    } catch (error) {
      if (!handleAdminAuthError(error)) {
        setActionBanner({
          tone: 'warning',
          message: 'Chưa xác nhận được thao tác đăng xuất từ máy chủ. Hãy thử lại.',
        });
      }
    } finally {
      setLoggingOut(false);
    }
  }

  async function handleRefreshList() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const freshCustomers = await onRefreshCustomers();
      if (lostIssueRecovery) {
        const updated = freshCustomers.find((item) => item.id === lostIssueRecovery.customerId);
        if (!updated) {
          setLostIssueRecovery(null);
          setActionBanner(null);
        } else if (hasPendingKey(updated)) {
          setLostIssueRecovery({ ...lostIssueRecovery, reloaded: true });
          setActionBanner(null);
        } else {
          setLostIssueRecovery(null);
          setActionBanner({
            tone: 'info',
            message: `Đã tải lại hồ sơ ${updated.name} (${updated.id}). Trạng thái hiện tại: ${ONBOARDING_STATUS_META[updated.status].label}.`,
          });
        }
      } else {
        setActionBanner((prev) => (prev?.showReload ? null : prev));
      }
    } catch (error) {
      if (!handleAdminAuthError(error)) {
        setActionBanner({
          tone: isOnboardingRetryableError(error) ? 'warning' : 'error',
          message: formatOnboardingError(error, 'list'),
          showReload: true,
        });
      }
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCreateSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (createSubmitting) return;
    setCreateSubmitError(null);

    const validation = validateCreateCustomerInput({
      name: createName,
      id: createId,
      adminId: createAdminId,
    });

    if (!validation.ok) {
      setCreateFieldErrors(validation.errors);
      if (validation.firstField === 'name') createNameRef.current?.focus();
      else if (validation.firstField === 'id') createIdRef.current?.focus();
      else createAdminIdRef.current?.focus();
      return;
    }

    setCreateFieldErrors({});
    setCreateSubmitting(true);
    try {
      const created = await onCreateCustomer(validation.payload);
      setCreateOpen(false);
      setCreateName('');
      setCreateId('');
      setCreateAdminId('');
      if (created.status === 'preparing') {
        setActionBanner({
          tone: 'info',
          title: 'Hồ sơ đang được chuẩn bị',
          message: `Hồ sơ ${created.name} (${created.id}) đang chuẩn bị cơ sở dữ liệu. Chỉ mở cấp Key khi hồ sơ chuyển sang Chờ cấp Key.`,
        });
      } else {
        setActionBanner({
          tone: 'success',
          message: `Đã tạo hồ sơ ${created.name} (${created.id}). Hồ sơ đã sẵn sàng để cấp Key sử dụng.`,
        });
      }
    } catch (error) {
      if (handleAdminAuthError(error)) return;
      const code = getOnboardingErrorCode(error);
      if (code === 'CUSTOMER_CONFLICT') {
        setCreateSubmitError({
          tone: 'error',
          message: `Mã khách hàng “${validation.payload.id}” hoặc mã quản trị viên “${validation.payload.adminId}” đang bị trùng. Hãy kiểm tra lại danh sách khách hàng rồi sửa mã bị trùng.`,
          canRetrySame: false,
        });
        createIdRef.current?.focus();
      } else if (isOnboardingRetryableError(error)) {
        setCreateSubmitError({
          tone: 'warning',
          message: `${formatOnboardingError(error, 'create')} Thông tin đã nhập vẫn được giữ nguyên để bạn thử lại đúng hồ sơ.`,
          canRetrySame: true,
        });
      } else {
        setCreateSubmitError({
          tone: 'error',
          message: formatOnboardingError(error, 'create'),
          canRetrySame: false,
        });
      }
    } finally {
      setCreateSubmitting(false);
    }
  }

  async function handleRetryPreparingRow(customer: OnboardingCustomer) {
    if (rowBusyId) return;
    setRowBusyId(customer.id);
    setActionBanner(null);
    try {
      const updated = await onCreateCustomer({
        id: customer.id,
        name: customer.name,
        adminId: customer.adminId,
      });
      if (updated.status === 'preparing') {
        setActionBanner({
          tone: 'info',
          message: `Hồ sơ ${updated.name} (${updated.id}) vẫn đang chuẩn bị. Hãy tải lại trạng thái sau ít phút.`,
        });
      } else {
        setActionBanner({
          tone: 'success',
          message: `Đã chuẩn bị xong hồ sơ ${updated.name} (${updated.id}). Bạn có thể cấp Key sử dụng ngay.`,
        });
      }
    } catch (error) {
      if (handleAdminAuthError(error)) return;
      setActionBanner({
        tone: isOnboardingRetryableError(error) ? 'warning' : 'error',
        message: formatOnboardingError(error, 'create'),
        showReload: true,
      });
    } finally {
      setRowBusyId(null);
    }
  }

  async function handleConfirmKeyAction() {
    if (!confirmDialog || confirmSubmitting) return;
    const { mode, customer } = confirmDialog;
    setConfirmSubmitting(true);
    setConfirmError(null);

    try {
      if (mode !== 'revoke') {
        const expiresAt = parseOnboardingExpiry(keyExpiryRef.current?.value ?? '');
        if (!expiresAt || Date.parse(expiresAt) <= Date.now() ||
            (customer.accessExpiresAt && Date.parse(expiresAt) <= Date.parse(customer.accessExpiresAt))) {
          setConfirmError({ message: 'Chọn hạn Key sau thời điểm hiện tại và sau hạn sử dụng đang có.', showReload: false });
          keyExpiryRef.current?.focus();
          return;
        }
        const result = await onIssueKey({
          expiresAt,
          customerId: customer.id,
          keyVersion: customer.keyVersion,
        });
        const { key, ...updatedCustomer } = result;
        setConfirmDialog(null);
        setLostIssueRecovery(null);
        setActionBanner(null);
        setKeyCopied(false);
        setKeyCopyFallback(false);
        setIssuedHandover({ customer: updatedCustomer, key, reissued: mode === 'reissue' });
      } else {
        const updatedCustomer = await onRevokeKey({
          customerId: customer.id,
          keyVersion: customer.keyVersion,
        });
        setConfirmDialog(null);
        setLostIssueRecovery((prev) => (prev?.customerId === customer.id ? null : prev));
        setActionBanner({
          tone: 'success',
          message: `Đã thu hồi Key của khách hàng ${updatedCustomer.name} (${updatedCustomer.id}). Key đang chờ đã mất hiệu lực.`,
        });
      }
    } catch (error) {
      if (handleAdminAuthError(error)) return;
      const code = getOnboardingErrorCode(error);
      if (code === 'KEY_STATE_CHANGED' || code === 'INVALID_KEY_REQUEST') {
        setConfirmError({
          message: formatOnboardingError(error, mode === 'revoke' ? 'revoke' : 'issue'),
          showReload: true,
        });
      } else if (mode !== 'revoke' && isOnboardingRetryableError(error)) {
        setConfirmDialog(null);
        setLostIssueRecovery({
          customerId: customer.id,
          customerName: customer.name,
          reloaded: false,
        });
      } else {
        setConfirmError({
          message: formatOnboardingError(error, mode === 'revoke' ? 'revoke' : 'issue'),
          showReload: isOnboardingRetryableError(error),
        });
      }
    } finally {
      setConfirmSubmitting(false);
    }
  }

  // =========================================================================
  // Unauthenticated state — Dedicated HTMart Manager Login
  // =========================================================================
  if (!session) {
    return (
      <div id="htmart-onboarding-shell" className="login-page">
        <div className="login-shell ob-auth-shell">
          <main className="login-card ob-auth-card" aria-labelledby={loginHeadingId}>
            <div className="login-header">
              <div className="ob-auth-brand-row">
                <div className="login-brand">
                  <BrandMark size={28} />
                  <span className="login-brand-name">HTMart RFID</span>
                </div>
                <span className="ob-role-badge">
                  <IconShieldCheck size={14} />
                  <span>Quản trị HTMart</span>
                </span>
              </div>
              <h1 id={loginHeadingId} className="login-title">
                Quản lý khách hàng
              </h1>
              <p className="login-subtitle">
                Đăng nhập bằng tài khoản quản trị HTMart để tạo hồ sơ và cấp Key sử dụng cho khách hàng.
              </p>
            </div>

            {sessionNotice ? (
              <div className="alert alert-warning" role="alert">
                <IconWarningTriangle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-text">{sessionNotice}</p>
                </div>
              </div>
            ) : null}

            {forbiddenNotice ? (
              <div className="alert alert-error" role="alert">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-text">{forbiddenNotice}</p>
                  <p className="alert-text" style={{ marginTop: 4, fontSize: '12.5px' }}>
                    Phiên làm việc kho hiện tại vẫn được giữ nguyên.
                  </p>
                </div>
              </div>
            ) : null}

            <form className="login-form" onSubmit={handleLoginSubmit} noValidate>
              <div className="field-group">
                <label htmlFor="ob-login-account-id" className="field-label">
                  Mã tài khoản quản trị HTMart
                </label>
                <input
                  ref={loginIdRef}
                  id="ob-login-account-id"
                  name="username"
                  type="text"
                  className="input code-text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="Nhập mã tài khoản quản trị HTMart"
                  value={loginAccountId}
                  onChange={(event) => {
                    setLoginAccountId(event.target.value);
                    if (loginError) setLoginError(null);
                  }}
                  disabled={loginSubmitting}
                  required
                />
              </div>

              <div className="field-group">
                <label htmlFor="ob-login-password" className="field-label">
                  Mật khẩu
                </label>
                <div className="input-wrap">
                  <input
                    ref={loginPasswordRef}
                    id="ob-login-password"
                    name="password"
                    type={showLoginPassword ? 'text' : 'password'}
                    className="input has-trailing-btn"
                    autoComplete="current-password"
                    placeholder="Nhập mật khẩu quản trị"
                    value={loginPassword}
                    onChange={(event) => {
                      setLoginPassword(event.target.value);
                      if (loginError) setLoginError(null);
                    }}
                    disabled={loginSubmitting}
                    required
                  />
                  <button
                    type="button"
                    className="input-trailing-btn"
                    onClick={() => setShowLoginPassword((prev) => !prev)}
                    aria-label={showLoginPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                    aria-pressed={showLoginPassword}
                    title={showLoginPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                    disabled={loginSubmitting}
                  >
                    {showLoginPassword ? <IconEyeOff size={18} /> : <IconEye size={18} />}
                  </button>
                </div>
              </div>

              {loginError ? (
                <div className="alert alert-error" role="alert" aria-live="assertive">
                  <IconAlertCircle size={17} className="alert-icon" />
                  <div className="alert-body">
                    <p className="alert-text">{loginError}</p>
                  </div>
                </div>
              ) : null}

              <button type="submit" className="btn btn-primary login-submit" disabled={loginSubmitting}>
                {loginSubmitting ? (
                  <>
                    <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                    <span>Đang đăng nhập…</span>
                  </>
                ) : (
                  'Đăng nhập quản trị HTMart'
                )}
              </button>
            </form>
          </main>
        </div>
      </div>
    );
  }

  // =========================================================================
  // Authenticated HTMart Manager Workspace
  // =========================================================================
  const totalCount = customers.length;
  const awaitingKeyCount = customers.filter((c) => c.status === 'awaiting-key').length;
  const awaitingActivationCount = customers.filter(
    (c) => ['awaiting-activation', 'key-expired', 'access-expired'].includes(c.status),
  ).length;
  const activeCount = customers.filter((c) => c.status === 'active').length;

  const listForbidden = Boolean(listError && isOnboardingForbiddenError(listError));
  const listErrorMessage =
    listError && !listForbidden ? formatOnboardingError(listError, 'list') : null;

  const recoveredCustomer = lostIssueRecovery
    ? customers.find((c) => c.id === lostIssueRecovery.customerId) ?? null
    : null;
  const showLostIssueBanner = Boolean(
    lostIssueRecovery &&
      (!lostIssueRecovery.reloaded || recoveredCustomer && hasPendingKey(recoveredCustomer)),
  );

  function renderCodeWithCopy(copyKey: string, label: string, value: string) {
    const isCopied = copiedCodeKey === copyKey;
    return (
      <span className="ob-code-cell">
        <code className="ob-code-chip code-text">{value}</code>
        <button
          type="button"
          className={`ob-inline-copy${isCopied ? ' copied' : ''}`}
          onClick={() => handleCopyInlineCode(copyKey, value)}
          aria-label={isCopied ? `Đã sao chép ${label}` : `Sao chép ${label} ${value}`}
          title={isCopied ? 'Đã sao chép' : `Sao chép ${label}`}
        >
          {isCopied ? (
            <>
              <IconCheck size={13} />
              <span>Đã sao chép</span>
            </>
          ) : (
            <IconCopy size={13} />
          )}
        </button>
      </span>
    );
  }

  function renderCustomerActions(customer: OnboardingCustomer) {
    return (
      <>
        {onViewKey ? (
          <button type="button" className="btn btn-secondary btn-sm"
            aria-label={`Xem Key của ${customer.name}`}
            disabled={rowBusyId !== null || refreshing}
            onClick={() => {
              captureFocusTrigger();
              void loadKeyDetails(customer);
            }}>
            <IconEye size={14} />
            <span>Xem Key</span>
          </button>
        ) : null}
        {renderKeyActions(customer)}
      </>
    );
  }

  function renderKeyActions(customer: OnboardingCustomer) {
    const busy = rowBusyId === customer.id;
    const anyRowBusy = rowBusyId !== null || refreshing;

    if (customer.status === 'preparing') {
      return (
        <>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleRefreshList}
            disabled={anyRowBusy}
          >
            <IconRefresh size={14} />
            <span>Tải lại trạng thái</span>
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => handleRetryPreparingRow(customer)}
            disabled={anyRowBusy}
          >
            {busy ? (
              <>
                <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                <span>Đang thử lại…</span>
              </>
            ) : (
              <span>Thử lại chuẩn bị</span>
            )}
          </button>
        </>
      );
    }

    if (customer.status === 'awaiting-key') {
      return (
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => openConfirmModal('issue', customer)}
          disabled={anyRowBusy}
        >
          {busy ? (
            <>
              <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
              <span>Đang cấp Key…</span>
            </>
          ) : (
            <>
              <IconKey size={14} />
              <span>Cấp Key</span>
            </>
          )}
        </button>
      );
    }

    if (hasPendingKey(customer)) {
      return (
        <>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => openConfirmModal('reissue', customer)}
            disabled={anyRowBusy}
          >
            <IconKey size={14} />
            <span>Cấp lại Key</span>
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => openConfirmModal('revoke', customer)}
            disabled={anyRowBusy}
          >
            <IconBan size={14} />
            <span>Thu hồi Key</span>
          </button>
        </>
      );
    }

    if (['key-expired', 'active', 'access-expired'].includes(customer.status)) {
      return (
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => openConfirmModal('reissue', customer)}
          disabled={anyRowBusy}
        >
          <IconKey size={14} />
          <span>{customer.activatedAt ? 'Cấp Key gia hạn' : 'Cấp lại Key'}</span>
        </button>
      );
    }

    return <span className="ob-time-muted">Đã hoàn tất</span>;
  }

  return (
    <div id="htmart-onboarding-shell" className="ob-shell">
      <a href="#onboarding-main-content" className="skip-link">
        Chuyển đến nội dung chính
      </a>

      <header className="ob-topbar">
        <div className="ob-topbar-inner">
            <div className="ob-topbar-row-top">
              <div className="ob-topbar-left">
                <div className="ob-topbar-brand">
                  <BrandMark size={26} />
                  <span className="ob-topbar-brand-name">HTMart RFID</span>
                </div>
                <span className="ob-topbar-sep" aria-hidden="true" />
                <span className="ob-topbar-section">Quản lý khách hàng</span>
              </div>

              <button
                type="button"
                className="btn btn-secondary btn-sm ob-logout-btn ob-logout-mobile"
                onClick={handleLogoutClick}
                disabled={loggingOut}
              >
                {loggingOut ? (
                  <>
                    <span className="spinner spinner-sm" aria-hidden="true" />
                    <span>Đang thoát…</span>
                  </>
                ) : (
                  <>
                    <IconLogOut size={15} />
                    <span>Đăng xuất</span>
                  </>
                )}
              </button>
            </div>

            <div className="ob-topbar-right">
              <span className="ob-role-badge">
                <IconShieldCheck size={14} />
                <span>Quản trị HTMart</span>
              </span>

              <div className="ob-account-meta">
                <span className="ob-account-id code-text" title={session.account.id}>
                  {session.account.id}
                </span>
                <span className="ob-account-caption">Phiên quản trị riêng</span>
              </div>

              <button
                type="button"
                className="btn btn-secondary btn-sm ob-logout-btn ob-logout-desktop"
                onClick={handleLogoutClick}
                disabled={loggingOut}
              >
                {loggingOut ? (
                  <>
                    <span className="spinner spinner-sm" aria-hidden="true" />
                    <span>Đang thoát…</span>
                  </>
                ) : (
                  <>
                    <IconLogOut size={15} />
                    <span>Đăng xuất</span>
                  </>
                )}
              </button>
            </div>
        </div>
      </header>

      <main id="onboarding-main-content" className="ob-main" tabIndex={-1}>
        <div className="section-stack">
          <div className="page-header">
            <div className="page-title-group">
              <div className="page-title-row">
                <h1 className="page-title">Quản lý khách hàng</h1>
              </div>
              <p className="page-subtitle">
                Tạo hồ sơ khách hàng mới, theo dõi trạng thái chuẩn bị và bàn giao Key sử dụng cho quản trị viên đầu tiên.
              </p>
            </div>

            <div className="page-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleRefreshList}
                disabled={refreshing || loadingCustomers}
              >
                {refreshing ? (
                  <>
                    <span className="spinner spinner-sm" aria-hidden="true" />
                    <span>Đang tải lại…</span>
                  </>
                ) : (
                  <>
                    <IconRefresh size={15} />
                    <span>Tải lại</span>
                  </>
                )}
              </button>

              <button
                type="button"
                className="btn btn-primary"
                onClick={() => openCreateModal()}
                disabled={createSubmitting}
              >
                <IconPlus size={15} />
                <span>Tạo khách hàng</span>
              </button>
            </div>
          </div>

          {/* HTTP 403 Forbidden banner (preserves warehouse session) */}
          {forbiddenNotice || listForbidden ? (
            <div className="alert alert-error" role="alert">
              <IconAlertCircle size={17} className="alert-icon" />
              <div className="alert-body">
                <p className="alert-title">Không có quyền truy cập</p>
                <p className="alert-text">
                  {forbiddenNotice ?? 'Tài khoản này không có quyền quản lý khách hàng HTMart.'}
                </p>
                <p className="alert-text" style={{ marginTop: 4, fontSize: '12.5px' }}>
                  Phiên làm việc kho hiện tại vẫn được giữ nguyên.
                </p>
              </div>
            </div>
          ) : null}

          {/* List load error banner */}
          {listErrorMessage ? (
            <div className="alert alert-warning" role="alert">
              <IconWarningTriangle size={17} className="alert-icon" />
              <div className="alert-body">
                <p className="alert-text">{listErrorMessage}</p>
                <div className="alert-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleRefreshList}
                    disabled={refreshing}
                  >
                    <IconRefresh size={14} />
                    <span>Tải lại danh sách</span>
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {/* Lost response during Key issuance recovery banner */}
          {showLostIssueBanner && lostIssueRecovery ? (
            <div className="alert alert-warning" role="alert">
              <IconWarningTriangle size={17} className="alert-icon" />
              <div className="alert-body">
                {!lostIssueRecovery.reloaded ? (
                  <>
                    <p className="alert-title">
                      Chưa xác nhận được kết quả cấp Key cho {lostIssueRecovery.customerName} (
                      <span className="code-text">{lostIssueRecovery.customerId}</span>)
                    </p>
                    <p className="alert-text">
                      Hệ thống mất phản hồi khi cấp Key. Hãy tải lại hồ sơ rồi chọn Xem Key để kiểm tra.
                    </p>
                    <div className="alert-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={handleRefreshList}
                        disabled={refreshing}
                      >
                        {refreshing ? (
                          <>
                            <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                            <span>Đang tải lại hồ sơ…</span>
                          </>
                        ) : (
                          <>
                            <IconRefresh size={14} />
                            <span>Tải lại hồ sơ</span>
                          </>
                        )}
                      </button>
                    </div>
                  </>
                ) : recoveredCustomer && hasPendingKey(recoveredCustomer) ? (
                  <>
                    <p className="alert-title">
                      Hồ sơ {recoveredCustomer.name} (
                      <span className="code-text">{recoveredCustomer.id}</span>) đang chờ kích hoạt
                    </p>
                    <p className="alert-text">
                      Máy chủ đã ghi nhận Key mới. Chọn Xem Key ở dòng khách hàng để lấy Key bàn giao.
                    </p>
                    <div className="alert-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => openConfirmModal('reissue', recoveredCustomer)}
                      >
                        <IconKey size={14} />
                        <span>Xác nhận cấp lại Key</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setLostIssueRecovery(null)}
                      >
                        Đóng thông báo
                      </button>
                    </div>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Action feedback / conflict / stale keyVersion banner */}
          {actionBanner ? (
            <div
              className={`alert alert-${actionBanner.tone}`}
              role={actionBanner.tone === 'error' || actionBanner.tone === 'warning' ? 'alert' : 'status'}
              aria-live="polite"
            >
              {actionBanner.tone === 'success' ? (
                <IconCheckCircle size={17} className="alert-icon" />
              ) : actionBanner.tone === 'warning' ? (
                <IconWarningTriangle size={17} className="alert-icon" />
              ) : actionBanner.tone === 'info' ? (
                <IconInfo size={17} className="alert-icon" />
              ) : (
                <IconAlertCircle size={17} className="alert-icon" />
              )}
              <div className="alert-body">
                {actionBanner.title ? <p className="alert-title">{actionBanner.title}</p> : null}
                <p className="alert-text">{actionBanner.message}</p>
                {actionBanner.preserveWarehouseNote ? (
                  <p className="alert-text" style={{ marginTop: 4, fontSize: '12.5px' }}>
                    Phiên làm việc kho hiện tại vẫn được giữ nguyên.
                  </p>
                ) : null}
                {actionBanner.showReload ? (
                  <div className="alert-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={handleRefreshList}
                      disabled={refreshing}
                    >
                      <IconRefresh size={14} />
                      <span>Tải lại hồ sơ</span>
                    </button>
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setActionBanner(null)}
                aria-label="Đóng thông báo"
                style={{ padding: '4px 6px', minHeight: '28px' }}
              >
                ×
              </button>
            </div>
          ) : null}

          {/* Compact Operational Summary Strip (only when list has customers) */}
          {totalCount > 0 ? (
            <div className="ob-summary-strip" aria-label="Tổng quan trạng thái khách hàng">
              <div className="kpi-strip">
                <div className="kpi-cell">
                  <span className="kpi-label">Tổng khách hàng</span>
                  <span className="kpi-value">{totalCount}</span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-label">Chờ cấp Key</span>
                  <span className="kpi-value accent">{awaitingKeyCount}</span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-label">Chờ kích hoạt / Hết hạn</span>
                  <span className="kpi-value warning">{awaitingActivationCount}</span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-label">Đã kích hoạt</span>
                  <span className="kpi-value success">{activeCount}</span>
                </div>
              </div>
            </div>
          ) : null}

          {/* Customer List Surface */}
          <section className="surface" aria-label="Danh sách khách hàng">
            <div className="card-section-header">
              <div>
                <h2 className="card-section-title">Danh sách khách hàng</h2>
                <p className="card-section-subtitle">
                  Mã khách hàng và mã quản trị viên có thể sao chép trực tiếp để đối chiếu khi bàn giao Key.
                </p>
              </div>
              {refreshing ? (
                <span className="status-pill info" role="status" aria-live="polite">
                  <span className="spinner spinner-sm" aria-hidden="true" />
                  <span>Đang cập nhật…</span>
                </span>
              ) : null}
            </div>

            {loadingCustomers && customers.length === 0 ? (
              <div className="loading-box" role="status" aria-live="polite">
                <span className="spinner" aria-hidden="true" />
                <span>Đang tải danh sách khách hàng…</span>
              </div>
            ) : customers.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">
                  <IconUsers size={20} />
                </div>
                <h3 className="empty-title">Chưa có khách hàng</h3>
                <p className="empty-desc">
                  Tạo hồ sơ khách hàng đầu tiên để hệ thống chuẩn bị dữ liệu và mở thao tác cấp Key sử dụng.
                </p>
                <div style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => openCreateModal()}
                  >
                    <IconPlus size={15} />
                    <span>Tạo khách hàng</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Desktop Table (>= 961px) */}
                <div className="ob-desktop-table-wrap">
                  <div className="table-scroll">
                    <table className="ob-customer-table">
                      <thead>
                        <tr>
                          <th scope="col">Tên khách hàng</th>
                          <th scope="col">Mã khách hàng</th>
                          <th scope="col">Quản trị viên đầu tiên</th>
                          <th scope="col">Trạng thái</th>
                          <th scope="col">Hạn sử dụng</th>
                          <th scope="col" className="ob-col-actions">
                            Thao tác
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {customers.map((customer) => {
                          const needsAttention =
                            lostIssueRecovery?.customerId === customer.id ||
                            customer.status === 'key-expired' || customer.status === 'access-expired';
                          return (
                            <tr
                              key={customer.id}
                              className={needsAttention ? 'ob-row-attention' : undefined}
                            >
                              <td>
                                <div className="ob-customer-name">{customer.name}</div>
                              </td>
                              <td>
                                {renderCodeWithCopy(
                                  `cid:${customer.id}`,
                                  'mã khách hàng',
                                  customer.id,
                                )}
                              </td>
                              <td>
                                {renderCodeWithCopy(
                                  `aid:${customer.id}`,
                                  'mã quản trị viên',
                                  customer.adminId,
                                )}
                              </td>
                              <td>
                                <div className="ob-status-cell">
                                  <CustomerStatusPill status={customer.status} />
                                </div>
                              </td>
                              <td>
                                <CustomerTimeSummary customer={customer} />
                              </td>
                              <td>
                                <div className="ob-row-actions">
                                  {renderCustomerActions(customer)}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Tablet & Mobile Card List (<= 960px) */}
                <div className="ob-card-list">
                  {customers.map((customer) => {
                    const needsAttention =
                      lostIssueRecovery?.customerId === customer.id ||
                      customer.status === 'key-expired' || customer.status === 'access-expired';
                    return (
                      <article
                        key={customer.id}
                        className={`ob-customer-card${needsAttention ? ' ob-row-attention' : ''}`}
                      >
                        <div className="ob-customer-card-head">
                          <h3 className="ob-customer-card-title">{customer.name}</h3>
                          <CustomerStatusPill status={customer.status} />
                        </div>

                        <div className="ob-customer-card-grid">
                          <div className="mobile-kv">
                            <span className="mobile-kv-label">Mã khách hàng</span>
                            <div className="mobile-kv-value">
                              {renderCodeWithCopy(
                                `m-cid:${customer.id}`,
                                'mã khách hàng',
                                customer.id,
                              )}
                            </div>
                          </div>

                          <div className="mobile-kv">
                            <span className="mobile-kv-label">Quản trị viên đầu tiên</span>
                            <div className="mobile-kv-value">
                              {renderCodeWithCopy(
                                `m-aid:${customer.id}`,
                                'mã quản trị viên',
                                customer.adminId,
                              )}
                            </div>
                          </div>

                          <div className="mobile-kv mobile-kv-full">
                            {customer.status === 'preparing' || customer.status === 'awaiting-key' ? (
                              <span className="mobile-kv-label">Hạn Key / Kích hoạt</span>
                            ) : null}
                            <div className="mobile-kv-value">
                              <CustomerTimeSummary customer={customer} />
                            </div>
                          </div>
                        </div>

                        <div className="ob-customer-card-actions">
                          {renderCustomerActions(customer)}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        </div>
      </main>

      {/* =================================================================== */}
      {/* Modal 1: Create Customer                                            */}
      {/* =================================================================== */}
      {createOpen ? (
        <OnboardingModal
          title="Tạo khách hàng"
          subtitle="Khởi tạo hồ sơ và dữ liệu riêng cho khách hàng. Khi chuẩn bị xong, bạn có thể cấp Key sử dụng."
          closeLabel="Đóng hộp thoại tạo khách hàng"
          busy={createSubmitting}
          initialFocusRef={createNameRef}
          returnFocusTo={modalReturnFocusRef.current}
          onClose={handleCloseCreateModal}
        >
          <form onSubmit={handleCreateSubmit} noValidate>
            <div className="modal-body">
              <div className="field-group">
                <label htmlFor="ob-create-name" className="field-label">
                  Tên khách hàng
                </label>
                <input
                  ref={createNameRef}
                  id="ob-create-name"
                  type="text"
                  className="input"
                  value={createName}
                  onChange={(event) => {
                    setCreateName(event.target.value);
                    if (createFieldErrors.name) {
                      setCreateFieldErrors((prev) => ({ ...prev, name: undefined }));
                    }
                    if (createSubmitError) setCreateSubmitError(null);
                  }}
                  placeholder="Ví dụ: Khách giả A"
                  maxLength={CUSTOMER_NAME_MAX_LENGTH}
                  aria-invalid={Boolean(createFieldErrors.name) || undefined}
                  aria-describedby={createFieldErrors.name ? 'ob-create-name-err' : 'ob-create-name-hint'}
                  disabled={createSubmitting}
                  required
                />
                {createFieldErrors.name ? (
                  <p id="ob-create-name-err" className="field-error" role="alert">
                    {createFieldErrors.name}
                  </p>
                ) : (
                  <p id="ob-create-name-hint" className="field-hint">
                    Tên hiển thị của doanh nghiệp hoặc đơn vị khách hàng, tối đa {CUSTOMER_NAME_MAX_LENGTH} ký tự.
                  </p>
                )}
              </div>

              <div className="field-group">
                <label htmlFor="ob-create-id" className="field-label">
                  Mã khách hàng
                </label>
                <input
                  ref={createIdRef}
                  id="ob-create-id"
                  type="text"
                  className="input code-text"
                  value={createId}
                  onChange={(event) => {
                    setCreateId(event.target.value);
                    if (createFieldErrors.id) {
                      setCreateFieldErrors((prev) => ({ ...prev, id: undefined }));
                    }
                    if (createSubmitError) setCreateSubmitError(null);
                  }}
                  placeholder="Ví dụ: gia-lap-a"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={32}
                  aria-invalid={Boolean(createFieldErrors.id) || undefined}
                  aria-describedby={createFieldErrors.id ? 'ob-create-id-err' : 'ob-create-id-hint'}
                  disabled={createSubmitting}
                  required
                />
                {createFieldErrors.id ? (
                  <p id="ob-create-id-err" className="field-error" role="alert">
                    {createFieldErrors.id}
                  </p>
                ) : (
                  <p id="ob-create-id-hint" className="field-hint">
                    2–32 ký tự, bắt đầu bằng chữ cái thường (a–z). Chỉ dùng chữ thường không dấu, số và dấu gạch ngang (-).
                  </p>
                )}
              </div>

              <div className="field-group">
                <label htmlFor="ob-create-admin-id" className="field-label">
                  Mã quản trị viên đầu tiên
                </label>
                <input
                  ref={createAdminIdRef}
                  id="ob-create-admin-id"
                  type="text"
                  className="input code-text"
                  value={createAdminId}
                  onChange={(event) => {
                    setCreateAdminId(event.target.value);
                    if (createFieldErrors.adminId) {
                      setCreateFieldErrors((prev) => ({ ...prev, adminId: undefined }));
                    }
                    if (createSubmitError) setCreateSubmitError(null);
                  }}
                  placeholder="Ví dụ: quan-tri-a"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={64}
                  aria-invalid={Boolean(createFieldErrors.adminId) || undefined}
                  aria-describedby={
                    createFieldErrors.adminId ? 'ob-create-admin-err' : 'ob-create-admin-hint'
                  }
                  disabled={createSubmitting}
                  required
                />
                {createFieldErrors.adminId ? (
                  <p id="ob-create-admin-err" className="field-error" role="alert">
                    {createFieldErrors.adminId}
                  </p>
                ) : (
                  <p id="ob-create-admin-hint" className="field-hint">
                    1–64 ký tự, gồm chữ cái không dấu, số, dấu gạch ngang (-) và dấu gạch dưới (_).
                  </p>
                )}
              </div>

              {createSubmitError ? (
                <div className={`alert alert-${createSubmitError.tone}`} role="alert">
                  {createSubmitError.tone === 'warning' ? (
                    <IconWarningTriangle size={17} className="alert-icon" />
                  ) : (
                    <IconAlertCircle size={17} className="alert-icon" />
                  )}
                  <div className="alert-body">
                    <p className="alert-text">{createSubmitError.message}</p>
                    {createSubmitError.canRetrySame ? (
                      <div className="alert-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={async () => {
                            await handleRefreshList();
                            setCreateOpen(false);
                          }}
                          disabled={createSubmitting || refreshing}
                        >
                          <IconRefresh size={14} />
                          <span>Kiểm tra danh sách</span>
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
                onClick={handleCloseCreateModal}
                disabled={createSubmitting}
              >
                Hủy
              </button>
              <button type="submit" className="btn btn-primary" disabled={createSubmitting}>
                {createSubmitting ? (
                  <>
                    <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                    <span>Đang chuẩn bị hồ sơ…</span>
                  </>
                ) : createSubmitError?.canRetrySame ? (
                  'Thử lại với đúng hồ sơ'
                ) : (
                  'Tạo khách hàng'
                )}
              </button>
            </div>
          </form>
        </OnboardingModal>
      ) : null}

      {/* =================================================================== */}
      {/* Modal 2: Confirm Reissue / Revoke Key                               */}
      {/* =================================================================== */}
      {confirmDialog ? (
        <OnboardingModal
          title={confirmDialog.mode === 'revoke' ? 'Xác nhận thu hồi Key' : 'Chọn hạn sử dụng Key'}
          subtitle={confirmDialog.mode === 'revoke' ? 'Thu hồi Key đang chờ kích hoạt của khách hàng.' : 'Hạn này áp dụng cho Key và quyền sử dụng sau kích hoạt.'}
          closeLabel="Đóng hộp thoại Key"
          busy={confirmSubmitting}
          initialFocusRef={confirmDialog.mode === 'revoke' ? undefined : keyExpiryRef}
          returnFocusTo={modalReturnFocusRef.current}
          onClose={handleCloseConfirmModal}
        >
          <div className="modal-body">
            <div className="ob-confirm-summary">
              <div className="ob-confirm-kv full">
                <span className="ob-confirm-label">Khách hàng bị ảnh hưởng</span>
                <span className="ob-confirm-value">{confirmDialog.customer.name}</span>
              </div>
              <div className="ob-confirm-kv">
                <span className="ob-confirm-label">Mã khách hàng</span>
                <span className="ob-confirm-value code-text">{confirmDialog.customer.id}</span>
              </div>
              <div className="ob-confirm-kv">
                <span className="ob-confirm-label">Quản trị viên đầu tiên</span>
                <span className="ob-confirm-value code-text">{confirmDialog.customer.adminId}</span>
              </div>
              <div className="ob-confirm-kv full">
                <span className="ob-confirm-label">Trạng thái hiện tại</span>
                <div>
                  <CustomerStatusPill status={confirmDialog.customer.status} />
                </div>
              </div>
            </div>

            {confirmDialog.mode !== 'revoke' ? (
              <div className="field-group">
                <label htmlFor="ob-key-expiry" className="field-label">Ngày và giờ hết hạn</label>
                <input ref={keyExpiryRef} id="ob-key-expiry" className="input" type="datetime-local" disabled={confirmSubmitting}
                  aria-describedby="ob-key-expiry-hint" required />
                <p id="ob-key-expiry-hint" className="field-hint">Giờ Việt Nam (UTC+7).
                  {hasPendingKey(confirmDialog.customer) ? ' Key đang chờ sẽ mất hiệu lực khi cấp Key mới.' : ''}
                  {confirmDialog.customer.activatedAt ? ' Khách cần nhập Key mới để gia hạn.' : ''}
                </p>
              </div>
            ) : (
              <div className="alert alert-error" role="note">
                <IconAlertCircle size={17} className="alert-icon" />
                <p className="alert-text">Sau khi thu hồi, khách hàng sẽ không thể nhập Key đang chờ này.</p>
              </div>
            )}

            {confirmError ? (
              <div className="alert alert-warning" role="alert">
                <IconWarningTriangle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-text">{confirmError.message}</p>
                  {confirmError.showReload ? (
                    <div className="alert-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={async () => {
                          setConfirmDialog(null);
                          setConfirmError(null);
                          await handleRefreshList();
                        }}
                        disabled={confirmSubmitting || refreshing}
                      >
                        <IconRefresh size={14} />
                        <span>Tải lại hồ sơ</span>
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
              onClick={handleCloseConfirmModal}
              disabled={confirmSubmitting}
            >
              Hủy
            </button>
            <button
              type="button"
              className={`btn ${confirmDialog.mode === 'revoke' ? 'btn-danger' : 'btn-primary'}`}
              onClick={handleConfirmKeyAction}
              disabled={confirmSubmitting}
            >
              {confirmSubmitting ? (
                <>
                  <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                  <span>
                    {confirmDialog.mode === 'revoke' ? 'Đang thu hồi Key…' : 'Đang cấp Key…'}
                  </span>
                </>
              ) : confirmDialog.mode === 'revoke' ? 'Thu hồi Key' : 'Cấp Key'}
            </button>
          </div>
        </OnboardingModal>
      ) : null}

      {/* =================================================================== */}
      {/* Modal 3: One-Time Key Handover Dialog                               */}
      {/* =================================================================== */}
      {keyDialog ? (
        <CustomerKeyDetailsModal dialog={keyDialog} returnFocusTo={modalReturnFocusRef.current}
          onClose={closeKeyDetails} onRetry={() => void loadKeyDetails(keyDialog.customer)} />
      ) : null}

      {issuedHandover ? (
        <OnboardingModal
          title={issuedHandover.reissued ? 'Bàn giao Key sử dụng mới' : 'Bàn giao Key sử dụng'}
          subtitle={`Đã tạo Key kích hoạt cho khách hàng ${issuedHandover.customer.name}.`}
          closeLabel="Đóng hộp bàn giao Key"
          closeOnBackdropClick={false}
          initialFocusRef={keyCopyBtnRef}
          returnFocusTo={modalReturnFocusRef.current}
          onClose={handleCloseHandover}
          dialogClassName="ob-modal-dialog-wide"
        >
          <div className="modal-body">
            <div className="alert alert-warning" role="note">
              <IconWarningTriangle size={17} className="alert-icon" />
              <div className="alert-body">
                <p className="alert-text">
                  Key dùng một lần. Quản trị HTMart có thể mở Xem Key khi Key còn hạn và chưa dùng.
                </p>
              </div>
            </div>

            <div className="ob-confirm-summary">
              <div className="ob-confirm-kv">
                <span className="ob-confirm-label">Mã khách hàng</span>
                <div className="ob-confirm-value">
                  {renderCodeWithCopy(
                    `handover-cid:${issuedHandover.customer.id}`,
                    'mã khách hàng',
                    issuedHandover.customer.id,
                  )}
                </div>
              </div>
              <div className="ob-confirm-kv">
                <span className="ob-confirm-label">Mã quản trị viên đầu tiên</span>
                <div className="ob-confirm-value">
                  {renderCodeWithCopy(
                    `handover-aid:${issuedHandover.customer.id}`,
                    'mã quản trị viên',
                    issuedHandover.customer.adminId,
                  )}
                </div>
              </div>
              <div className="ob-confirm-kv full">
                <span className="ob-confirm-label">Hạn sử dụng Key</span>
                <span className="ob-confirm-value tabular">
                  {formatOnboardingDateTimeVi(issuedHandover.customer.keyExpiresAt)}
                </span>
              </div>
            </div>

            <div className="ob-key-handover-box">
              <div className="ob-key-handover-head">
                <span className="ob-key-handover-label">
                  <IconKey size={15} />
                  <span>Key sử dụng</span>
                </span>
              </div>

              <div className="ob-key-handover-value code-text" data-testid="issued-onboarding-key">
                {issuedHandover.key}
              </div>

              <div className="ob-key-copy-row">
                <button
                  ref={keyCopyBtnRef}
                  type="button"
                  className="btn btn-primary"
                  onClick={handleCopyIssuedKey}
                >
                  {keyCopied ? (
                    <>
                      <IconCheck size={15} />
                      <span>Đã sao chép</span>
                    </>
                  ) : (
                    <>
                      <IconCopy size={15} />
                      <span>Sao chép Key</span>
                    </>
                  )}
                </button>

                <div role="status" aria-live="polite">
                  {keyCopied ? (
                    <span className="ob-key-copy-status">
                      <IconCheckCircle size={15} />
                      <span>Đã sao chép vào bộ nhớ tạm</span>
                    </span>
                  ) : keyCopyFallback ? (
                    <span className="ob-key-copy-fallback">
                      Trình duyệt chặn sao chép tự động. Hãy chọn chuỗi Key ở trên để sao chép thủ công.
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={handleCloseHandover}>
              Đã bàn giao, đóng hộp thoại
            </button>
          </div>
        </OnboardingModal>
      ) : null}
    </div>
  );
}
