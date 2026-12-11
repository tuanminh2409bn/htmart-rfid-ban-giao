'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { BrandMark } from '@/components/Icons';
import { useSession } from '@/context/SessionContext';
import { onboardingApi } from '@/lib/api';
import { ApiError, formatApiError } from '@/lib/errors';
import { isOnboardingRetryableError, measureUtf8Bytes, PASSWORD_MAX_BYTES, PASSWORD_MIN_LENGTH } from '@/lib/onboarding-ui';
import './onboarding.css';

export function ChangePasswordView() {
  const headingId = useId();
  const hintId = useId();
  const successHeading = useRef<HTMLHeadingElement>(null);
  const { user, signOut } = useSession();
  const [id, setId] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [changed, setChanged] = useState(false);

  useEffect(() => {
    if (changed) successHeading.current?.focus();
  }, [changed]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setError('');
    if (!id.trim()) return setError('Nhập mã tài khoản quản trị.');
    if (newPassword.length < PASSWORD_MIN_LENGTH || measureUtf8Bytes(newPassword) > PASSWORD_MAX_BYTES) {
      return setError(`Mật khẩu mới cần ít nhất ${PASSWORD_MIN_LENGTH} ký tự và tối đa ${PASSWORD_MAX_BYTES} byte.`);
    }
    if (newPassword === currentPassword) return setError('Chọn mật khẩu mới khác mật khẩu hiện tại.');
    if (newPassword !== confirmation) return setError('Hai ô mật khẩu mới chưa khớp.');
    setSubmitting(true);
    try {
      await onboardingApi.changePassword({ id: id.trim(), currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmation('');
      if (user?.id === id.trim()) await signOut();
      setChanged(true);
    } catch (cause) {
      if (isOnboardingRetryableError(cause)) {
        setError('Chưa xác nhận được kết quả. Hãy thử đăng nhập bằng mật khẩu mới trước khi gửi lại.');
      } else if (cause instanceof ApiError && cause.code === 'INVALID_PASSWORD_CHANGE') {
        setError('Kiểm tra mã tài khoản và yêu cầu của mật khẩu mới.');
      } else {
        setError(formatApiError(cause, 'login'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div id="htmart-onboarding-shell" className="login-page">
      <div className="login-shell ob-auth-shell">
        <main className="login-card ob-auth-card" aria-labelledby={headingId}>
          <div className="login-header">
            <div className="login-brand">
              <BrandMark size={28} />
              <span className="login-brand-name">HTMart RFID</span>
            </div>
            <h1 ref={successHeading} tabIndex={changed ? -1 : undefined} id={headingId} className="login-title">
              {changed ? 'Đã đổi mật khẩu' : 'Đổi mật khẩu'}
            </h1>
            <p className="login-subtitle">
              {changed ? 'Dùng mật khẩu mới để đăng nhập kho.' : 'Dành cho tài khoản quản trị của khách hàng đã kích hoạt.'}
            </p>
          </div>
          {changed ? (
            <Link href="/login" className="btn btn-primary login-submit">Đến trang đăng nhập</Link>
          ) : (
            <>
              <form className="login-form" method="post" onSubmit={submit}>
                <fieldset className="login-form password-change-fields" disabled={submitting}>
                  <label className="field-group">
                    <span className="field-label">Mã tài khoản quản trị</span>
                    <input className="input" value={id} onChange={e => setId(e.target.value)} autoComplete="username" maxLength={64} required />
                  </label>
                  <label className="field-group">
                    <span className="field-label">Mật khẩu hiện tại</span>
                    <input className="input" type="password" value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} autoComplete="current-password" maxLength={PASSWORD_MAX_BYTES} required />
                  </label>
                  <label className="field-group">
                    <span className="field-label">Mật khẩu mới</span>
                    <input className="input" type="password" value={newPassword} onChange={e => setNewPassword(e.target.value)} autoComplete="new-password" minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_BYTES} aria-describedby={hintId} required />
                    <span id={hintId} className="field-hint">Ít nhất {PASSWORD_MIN_LENGTH} ký tự.</span>
                  </label>
                  <label className="field-group">
                    <span className="field-label">Nhập lại mật khẩu mới</span>
                    <input className="input" type="password" value={confirmation} onChange={e => setConfirmation(e.target.value)} autoComplete="new-password" maxLength={PASSWORD_MAX_BYTES} required />
                  </label>
                </fieldset>
                {error ? <p className="alert alert-error" role="alert">{error}</p> : null}
                <button className="btn btn-primary login-submit" disabled={submitting} type="submit">
                  {submitting ? 'Đang đổi mật khẩu…' : 'Đổi mật khẩu'}
                </button>
              </form>
              <div className="ob-auth-footer">
                <Link href="/onboarding/activate" className="ob-text-link">Kích hoạt tài khoản</Link>
                <Link href="/login" className="ob-text-link">Đến trang đăng nhập</Link>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
