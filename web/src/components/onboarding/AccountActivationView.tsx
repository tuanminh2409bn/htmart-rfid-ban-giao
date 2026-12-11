'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import {
  BrandMark,
  IconAlertCircle,
  IconArrowRight,
  IconCheckCircle,
  IconEye,
  IconEyeOff,
  IconWarningTriangle,
} from '@/components/Icons';
import { formatOnboardingError } from '@/lib/onboarding';
import {
  isOnboardingRetryableError,
  measureUtf8Bytes,
  PASSWORD_MAX_BYTES,
  PASSWORD_MIN_LENGTH,
  validateActivationInput,
  type ActivationFieldErrors,
} from '@/lib/onboarding-ui';
import type { ActivateOnboardingRequest } from '@/lib/types';
import { IconKey } from './OnboardingIcons';
import './onboarding.css';

export interface AccountActivationViewProps {
  /** Gửi thông tin kích hoạt tài khoản quản trị đầu tiên (khớp onboardingApi.activate). */
  onActivate: (payload: ActivateOnboardingRequest) => Promise<{ status: 'active' }>;
  /** Đường dẫn tới trang đăng nhập kho (mặc định '/login'). */
  loginHref?: string;
  changePasswordHref?: string;
  /** Callback tùy chọn khi người dùng chuyển tới trang đăng nhập. */
  onNavigateToLogin?: () => void;
  /** Gợi ý mã khách hàng không nhạy cảm (tùy chọn). */
  initialCustomerId?: string;
  /** Gợi ý mã tài khoản quản trị không nhạy cảm (tùy chọn). */
  initialAdminId?: string;
  initialRenewal?: boolean;
}

interface ActivationSubmitError {
  tone: 'error' | 'warning';
  message: string;
  suggestTryLogin: boolean;
}

interface ActivatedAccountSummary {
  customerId: string;
  adminId: string;
}

export function AccountActivationView({
  onActivate,
  loginHref = '/login',
  changePasswordHref,
  onNavigateToLogin,
  initialCustomerId = '',
  initialAdminId = '',
  initialRenewal = false,
}: AccountActivationViewProps) {
  const headingId = useId();
  const successHeadingId = useId();

  const customerIdRef = useRef<HTMLInputElement>(null);
  const adminIdRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);
  const successPanelRef = useRef<HTMLDivElement>(null);

  // Sensitive values (activationKey, password, confirmPassword) live ONLY in temporary React state
  const [customerId, setCustomerId] = useState(initialCustomerId);
  const [adminId, setAdminId] = useState(initialAdminId);
  const [activationKey, setActivationKey] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [renewal, setRenewal] = useState(initialRenewal);

  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<ActivationFieldErrors>({});
  const [submitError, setSubmitError] = useState<ActivationSubmitError | null>(null);
  const [activatedSummary, setActivatedSummary] = useState<ActivatedAccountSummary | null>(null);

  // Move focus to success confirmation panel when activation completes
  useEffect(() => {
    if (!activatedSummary) return;
    const frame = window.requestAnimationFrame(() => {
      successPanelRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activatedSummary]);

  const passwordBytes = password ? measureUtf8Bytes(password) : 0;
  const passwordTooLong = passwordBytes > PASSWORD_MAX_BYTES;
  const passwordMeetsLength = password.length >= PASSWORD_MIN_LENGTH && !passwordTooLong;

  function focusField(field: keyof ActivationFieldErrors) {
    switch (field) {
      case 'customerId':
        customerIdRef.current?.focus();
        break;
      case 'adminId':
        adminIdRef.current?.focus();
        break;
      case 'key':
        keyRef.current?.focus();
        break;
      case 'password':
        passwordRef.current?.focus();
        break;
      case 'confirmPassword':
        confirmPasswordRef.current?.focus();
        break;
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitError(null);

    const validation = validateActivationInput({
      customerId,
      adminId,
      key: activationKey,
      password,
      confirmPassword: renewal ? password : confirmPassword,
    });

    if (!validation.ok) {
      setFieldErrors(validation.errors);
      focusField(validation.firstField);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      await onActivate({ ...validation.payload, renewal });
      // Immediately clear Key and password from state on success
      setActivationKey('');
      setPassword('');
      setConfirmPassword('');
      setShowPassword(false);
      setShowConfirmPassword(false);
      setSubmitError(null);
      setActivatedSummary({
        customerId: validation.payload.customerId,
        adminId: validation.payload.adminId,
      });
    } catch (error) {
      const retryable = isOnboardingRetryableError(error);
      setSubmitError({
        tone: retryable ? 'warning' : 'error',
        message: formatOnboardingError(error, 'activate'),
        suggestTryLogin: retryable,
      });
    } finally {
      setSubmitting(false);
    }
  }

  function renderLoginAction(label: string, className: string) {
    if (onNavigateToLogin) {
      return (
        <button type="button" className={className} onClick={onNavigateToLogin}>
          <span>{label}</span>
          <IconArrowRight size={15} />
        </button>
      );
    }
    return (
      <Link href={loginHref} className={className}>
        <span>{label}</span>
        <IconArrowRight size={15} />
      </Link>
    );
  }

  return (
    <div id="htmart-onboarding-shell" className="login-page">
      <div className="login-shell ob-auth-shell">
        <main
          className="login-card ob-auth-card"
          aria-labelledby={activatedSummary ? successHeadingId : headingId}
        >
          {activatedSummary ? (
            <div ref={successPanelRef} className="ob-success-panel" tabIndex={-1}>
              <div className="login-brand" style={{ marginBottom: 4 }}>
                <BrandMark size={28} />
                <span className="login-brand-name">HTMart RFID</span>
              </div>

              <div className="ob-success-badge" aria-hidden="true">
                <IconCheckCircle size={24} />
              </div>

              <div>
                <h1 id={successHeadingId} className="ob-success-title">
                  Kích hoạt tài khoản thành công
                </h1>
                <p className="ob-success-desc" style={{ marginTop: 6 }}>
                  Tài khoản quản trị viên đầu tiên đã được kích hoạt. Key sử dụng và mật khẩu tạm trên màn hình này đã được xóa.
                </p>
              </div>

              <div className="ob-confirm-summary">
                <div className="ob-confirm-kv">
                  <span className="ob-confirm-label">Mã khách hàng</span>
                  <span className="ob-confirm-value code-text">{activatedSummary.customerId}</span>
                </div>
                <div className="ob-confirm-kv">
                  <span className="ob-confirm-label">Mã tài khoản quản trị</span>
                  <span className="ob-confirm-value code-text">{activatedSummary.adminId}</span>
                </div>
              </div>

              <p className="field-hint">
                Hãy dùng mã tài khoản quản trị và mật khẩu của bạn để đăng nhập vào HTMart RFID.
              </p>

              {renderLoginAction('Đến trang đăng nhập', 'btn btn-primary login-submit')}
            </div>
          ) : (
            <>
              <div className="login-header">
                <div className="ob-auth-brand-row">
                  <div className="login-brand">
                    <BrandMark size={28} />
                    <span className="login-brand-name">HTMart RFID</span>
                  </div>
                  <span className="status-pill info">
                    <IconKey size={13} />
                    <span>{renewal ? 'Gia hạn sử dụng' : 'Kích hoạt lần đầu'}</span>
                  </span>
                </div>
                <h1 id={headingId} className="login-title">
                  {renewal ? 'Gia hạn quyền sử dụng' : 'Kích hoạt tài khoản'}
                </h1>
                <p className="login-subtitle">
                  {renewal
                    ? 'Nhập Key mới mua từ HTMart cùng mật khẩu quản trị hiện tại.'
                    : 'Nhập mã khách hàng, mã tài khoản quản trị và Key do HTMart bàn giao để đặt mật khẩu.'}
                </p>
              </div>

              <form className="login-form" onSubmit={handleSubmit} noValidate>
                <label className="field-label">
                  <input type="checkbox" checked={renewal} disabled={submitting} onChange={event => {
                    setRenewal(event.target.checked);
                    setFieldErrors({});
                    setSubmitError(null);
                    setPassword('');
                    setConfirmPassword('');
                  }} />{' '}Tôi đã có tài khoản và muốn gia hạn
                </label>
                <div className="field-group">
                  <label htmlFor="ob-activate-customer-id" className="field-label">
                    Mã khách hàng
                  </label>
                  <input
                    ref={customerIdRef}
                    id="ob-activate-customer-id"
                    name="customerId"
                    type="text"
                    className="input code-text"
                    autoComplete="organization"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={32}
                    placeholder="Ví dụ: gia-lap-a"
                    value={customerId}
                    onChange={(event) => {
                      setCustomerId(event.target.value);
                      if (fieldErrors.customerId) {
                        setFieldErrors((prev) => ({ ...prev, customerId: undefined }));
                      }
                      if (submitError) setSubmitError(null);
                    }}
                    aria-invalid={Boolean(fieldErrors.customerId) || undefined}
                    aria-describedby={
                      fieldErrors.customerId ? 'ob-activate-customer-err' : undefined
                    }
                    disabled={submitting}
                    required
                  />
                  {fieldErrors.customerId ? (
                    <p id="ob-activate-customer-err" className="field-error" role="alert">
                      {fieldErrors.customerId}
                    </p>
                  ) : null}
                </div>

                <div className="field-group">
                  <label htmlFor="ob-activate-admin-id" className="field-label">
                    Mã tài khoản quản trị
                  </label>
                  <input
                    ref={adminIdRef}
                    id="ob-activate-admin-id"
                    name="adminId"
                    type="text"
                    className="input code-text"
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={64}
                    placeholder="Ví dụ: quan-tri-a"
                    value={adminId}
                    onChange={(event) => {
                      setAdminId(event.target.value);
                      if (fieldErrors.adminId) {
                        setFieldErrors((prev) => ({ ...prev, adminId: undefined }));
                      }
                      if (submitError) setSubmitError(null);
                    }}
                    aria-invalid={Boolean(fieldErrors.adminId) || undefined}
                    aria-describedby={fieldErrors.adminId ? 'ob-activate-admin-err' : undefined}
                    disabled={submitting}
                    required
                  />
                  {fieldErrors.adminId ? (
                    <p id="ob-activate-admin-err" className="field-error" role="alert">
                      {fieldErrors.adminId}
                    </p>
                  ) : null}
                </div>

                <div className="field-group">
                  <label htmlFor="ob-activate-key" className="field-label">
                    Key sử dụng
                  </label>
                  <input
                    ref={keyRef}
                    id="ob-activate-key"
                    name="activationKey"
                    type="text"
                    className="input code-text"
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="Dán Key sử dụng do HTMart bàn giao"
                    value={activationKey}
                    onChange={(event) => {
                      setActivationKey(event.target.value);
                      if (fieldErrors.key) {
                        setFieldErrors((prev) => ({ ...prev, key: undefined }));
                      }
                      if (submitError) setSubmitError(null);
                    }}
                    aria-invalid={Boolean(fieldErrors.key) || undefined}
                    aria-describedby={fieldErrors.key ? 'ob-activate-key-err' : 'ob-activate-key-hint'}
                    disabled={submitting}
                    required
                  />
                  {fieldErrors.key ? (
                    <p id="ob-activate-key-err" className="field-error" role="alert">
                      {fieldErrors.key}
                    </p>
                  ) : (
                    <p id="ob-activate-key-hint" className="field-hint">
                      Key dùng một lần. Thời hạn sử dụng do HTMart ghi khi bàn giao.
                    </p>
                  )}
                </div>

                <div className="field-group">
                  <div className="ob-field-meta-row">
                    <label htmlFor="ob-activate-password" className="field-label">
                      {renewal ? 'Mật khẩu hiện tại' : 'Mật khẩu mới'}
                    </label>
                    {password ? (
                      <span
                        className={`ob-password-meter${
                          passwordTooLong ? ' over' : passwordMeetsLength ? ' ready' : ''
                        }`}
                      >
                        {passwordTooLong
                          ? `${passwordBytes}/${PASSWORD_MAX_BYTES} byte`
                          : `${password.length}/${PASSWORD_MIN_LENGTH}+ ký tự`}
                      </span>
                    ) : null}
                  </div>
                  <div className="input-wrap">
                    <input
                      ref={passwordRef}
                      id="ob-activate-password"
                      name="newPassword"
                      type={showPassword ? 'text' : 'password'}
                      className="input has-trailing-btn"
                      autoComplete={renewal ? 'current-password' : 'new-password'}
                      placeholder={renewal ? 'Nhập mật khẩu quản trị hiện tại' : 'Nhập mật khẩu mới (tối thiểu 12 ký tự)'}
                      value={password}
                      onChange={(event) => {
                        setPassword(event.target.value);
                        if (fieldErrors.password) {
                          setFieldErrors((prev) => ({ ...prev, password: undefined }));
                        }
                        if (fieldErrors.confirmPassword && confirmPassword === event.target.value) {
                          setFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                        }
                        if (submitError) setSubmitError(null);
                      }}
                      aria-invalid={Boolean(fieldErrors.password) || undefined}
                      aria-describedby={
                        fieldErrors.password ? 'ob-activate-password-err' : 'ob-activate-password-hint'
                      }
                      disabled={submitting}
                      required
                    />
                    <button
                      type="button"
                      className="input-trailing-btn"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      aria-pressed={showPassword}
                      title={showPassword ? 'Ẩn mật khẩu mới' : 'Hiện mật khẩu mới'}
                      disabled={submitting}
                    >
                      {showPassword ? <IconEyeOff size={18} /> : <IconEye size={18} />}
                    </button>
                  </div>
                  {fieldErrors.password ? (
                    <p id="ob-activate-password-err" className="field-error" role="alert">
                      {fieldErrors.password}
                    </p>
                  ) : (
                    <p id="ob-activate-password-hint" className="field-hint">
                      Tối thiểu {PASSWORD_MIN_LENGTH} ký tự, tối đa {PASSWORD_MAX_BYTES} byte.
                    </p>
                  )}
                </div>

                {!renewal ? <div className="field-group">
                  <label htmlFor="ob-activate-confirm-password" className="field-label">
                    Nhập lại mật khẩu
                  </label>
                  <div className="input-wrap">
                    <input
                      ref={confirmPasswordRef}
                      id="ob-activate-confirm-password"
                      name="confirmPassword"
                      type={showConfirmPassword ? 'text' : 'password'}
                      className="input has-trailing-btn"
                      autoComplete="new-password"
                      placeholder="Nhập lại mật khẩu vừa đặt"
                      value={confirmPassword}
                      onChange={(event) => {
                        setConfirmPassword(event.target.value);
                        if (fieldErrors.confirmPassword) {
                          setFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                        }
                        if (submitError) setSubmitError(null);
                      }}
                      aria-invalid={Boolean(fieldErrors.confirmPassword) || undefined}
                      aria-describedby={
                        fieldErrors.confirmPassword ? 'ob-activate-confirm-err' : undefined
                      }
                      disabled={submitting}
                      required
                    />
                    <button
                      type="button"
                      className="input-trailing-btn"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      aria-label={
                        showConfirmPassword ? 'Ẩn mật khẩu nhập lại' : 'Hiện mật khẩu nhập lại'
                      }
                      aria-pressed={showConfirmPassword}
                      title={
                        showConfirmPassword ? 'Ẩn mật khẩu nhập lại' : 'Hiện mật khẩu nhập lại'
                      }
                      disabled={submitting}
                    >
                      {showConfirmPassword ? <IconEyeOff size={18} /> : <IconEye size={18} />}
                    </button>
                  </div>
                  {fieldErrors.confirmPassword ? (
                    <p id="ob-activate-confirm-err" className="field-error" role="alert">
                      {fieldErrors.confirmPassword}
                    </p>
                  ) : null}
                </div> : null}

                {submitError ? (
                  <div
                    className={`alert alert-${submitError.tone}`}
                    role="alert"
                    aria-live="assertive"
                  >
                    {submitError.tone === 'warning' ? (
                      <IconWarningTriangle size={17} className="alert-icon" />
                    ) : (
                      <IconAlertCircle size={17} className="alert-icon" />
                    )}
                    <div className="alert-body">
                      <p className="alert-text">{submitError.message}</p>
                      {submitError.suggestTryLogin ? (
                        <div className="alert-actions">
                          {renderLoginAction('Thử đến trang đăng nhập', 'btn btn-secondary btn-sm')}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                <button
                  type="submit"
                  className="btn btn-primary login-submit"
                  disabled={submitting}
                >
                  {submitting ? (
                    <>
                      <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                      <span>Đang kích hoạt…</span>
                    </>
                  ) : (
                    renewal ? 'Gia hạn quyền sử dụng' : 'Kích hoạt tài khoản'
                  )}
                </button>
              </form>

              <div className="ob-auth-footer">
                <span>Đã kích hoạt tài khoản?</span>
                {changePasswordHref ? (
                  <Link href={changePasswordHref} className="ob-text-link">Đổi mật khẩu</Link>
                ) : renderLoginAction('Đến trang đăng nhập', 'ob-text-link')}
              </div>
              {changePasswordHref ? renderLoginAction('Đến trang đăng nhập', 'ob-text-link') : null}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
