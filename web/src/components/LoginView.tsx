'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useSession } from '@/context/SessionContext';
import { ApiError, formatApiError } from '@/lib/errors';
import {
  BrandMark,
  IconAlertCircle,
  IconEye,
  IconEyeOff,
  IconInfo,
  IconWarningTriangle,
} from './Icons';

interface LoginViewProps {
  redirectTo?: string;
  targetHint?: string;
  accountSetupAvailable?: boolean;
}

export function LoginView({ redirectTo, targetHint, accountSetupAvailable }: LoginViewProps) {
  const router = useRouter();
  const { isAuthenticated, signIn, sessionNotice, clearSessionNotice } = useSession();

  const [accountId, setAccountId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [renewalRequired, setRenewalRequired] = useState(false);

  useEffect(() => {
    if (isAuthenticated && redirectTo) router.replace(redirectTo);
  }, [isAuthenticated, redirectTo, router]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setRenewalRequired(false);
    clearSessionNotice();

    const trimmedId = accountId.trim();
    if (!trimmedId) {
      setErrorMessage('Vui lòng nhập mã tài khoản.');
      return;
    }
    if (!password) {
      setErrorMessage('Vui lòng nhập mật khẩu.');
      return;
    }

    setSubmitting(true);
    try {
      await signIn(trimmedId, password);
      setPassword('');
    } catch (error) {
      setErrorMessage(formatApiError(error, 'login'));
      setRenewalRequired(error instanceof ApiError && error.code === 'LICENSE_EXPIRED');
    } finally {
      setSubmitting(false);
    }
  }

  if (isAuthenticated && redirectTo) return null;

  return (
    <div className="login-page">
      <div className="login-shell">
        <main className="login-card" aria-labelledby="login-heading">
          <div className="login-header">
            <div className="login-brand">
              <BrandMark size={28} />
              <span className="login-brand-name">HTMart RFID</span>
            </div>
            <h1 id="login-heading" className="login-title">
              Đăng nhập
            </h1>
            <p className="login-subtitle">
              Dùng tài khoản kho do quản trị viên cấp.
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

          {targetHint ? (
            <div className="alert alert-info" role="status">
              <IconInfo size={17} className="alert-icon" />
              <div className="alert-body">
                <p className="alert-text">{targetHint}</p>
              </div>
            </div>
          ) : null}

          <form className="login-form" method="post" onSubmit={handleSubmit} noValidate>
            <div className="field-group">
              <label htmlFor="login-account-id" className="field-label">
                Mã tài khoản
              </label>
              <input
                id="login-account-id"
                name="username"
                type="text"
                className="input code-text"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="Nhập mã tài khoản"
                value={accountId}
                onChange={(event) => {
                  setAccountId(event.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                disabled={submitting}
                required
              />
            </div>

            <div className="field-group">
              <label htmlFor="login-password" className="field-label">
                Mật khẩu
              </label>
              <div className="input-wrap">
                <input
                  id="login-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  className="input has-trailing-btn"
                  autoComplete="current-password"
                  placeholder="Nhập mật khẩu tài khoản"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  disabled={submitting}
                  required
                />
                <button
                  type="button"
                  className="input-trailing-btn"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                  aria-pressed={showPassword}
                  title={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                  disabled={submitting}
                >
                  {showPassword ? <IconEyeOff size={18} /> : <IconEye size={18} />}
                </button>
              </div>
            </div>

            {errorMessage ? (
              <div className="alert alert-error" role="alert" aria-live="assertive">
                <IconAlertCircle size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-text">{errorMessage}</p>
                  {renewalRequired ? <Link href="/onboarding/activate?renew=1" className="btn btn-secondary btn-sm">
                    Nhập Key gia hạn
                  </Link> : null}
                </div>
              </div>
            ) : null}

            <button type="submit" className="btn btn-primary login-submit" disabled={submitting}>
              {submitting ? (
                <>
                  <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                  Đang đăng nhập…
                </>
              ) : (
                'Đăng nhập'
              )}
            </button>
          </form>

          {accountSetupAvailable ? (
            <p className="login-footer-note">
              <Link href="/onboarding/activate" className="login-activation-link">
                kích hoạt tài khoản/đổi mật khẩu
              </Link>
            </p>
          ) : null}
        </main>
      </div>
    </div>
  );
}
