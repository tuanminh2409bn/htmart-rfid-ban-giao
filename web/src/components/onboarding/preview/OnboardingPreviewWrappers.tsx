'use client';

import React, { useCallback, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { IconCopy, IconRefresh, IconWarehouse } from '@/components/Icons';
import { AccountActivationView } from '../AccountActivationView';
import { CustomerManagementView } from '../CustomerManagementView';
import { IconCheck, IconSliders } from '../OnboardingIcons';
import {
  getSharedMockOnboardingStore,
  type ManagementFaultMode,
  type PreviewDatasetPreset,
} from './mockOnboardingStore';

export function CustomerManagementPreview() {
  const store = getSharedMockOnboardingStore();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [controlsOpen, setControlsOpen] = useState(true);

  const handleLogin = useCallback(
    (payload: Parameters<typeof store.login>[0]) => store.login(payload),
    [store],
  );
  const handleLogout = useCallback(() => store.logout(), [store]);
  const handleRefresh = useCallback(() => store.listCustomers(), [store]);
  const handleCreate = useCallback(
    (payload: Parameters<typeof store.createCustomer>[0]) => store.createCustomer(payload),
    [store],
  );
  const handleIssueKey = useCallback(
    (payload: Parameters<typeof store.issueKey>[0]) => store.issueKey(payload),
    [store],
  );
  const handleRevokeKey = useCallback(
    (payload: Parameters<typeof store.revokeKey>[0]) => store.revokeKey(payload),
    [store],
  );
  const handleUnauthorized = useCallback(() => store.triggerUnauthorizedNow(), [store]);
  const handleClearNotice = useCallback(() => store.clearSessionNotice(), [store]);

  return (
    <>
      <aside className="ob-preview-bar" aria-label="Công cụ xem trước cục bộ">
        <div className="ob-preview-bar-inner">
          <div className="ob-preview-bar-top">
            <div className="ob-preview-bar-title">
              <IconSliders size={14} />
              <span>Xem trước cục bộ · Cấp khách hàng HTMart</span>
              <span className="ob-preview-pill">Dữ liệu mô phỏng</span>
            </div>

            <div className="ob-preview-nav">
              <Link
                href="/preview/onboarding/customers"
                className="ob-preview-link active"
                aria-current="page"
              >
                Màn 1 · Quản lý khách hàng
              </Link>
              <Link href="/preview/onboarding/activate" className="ob-preview-link">
                Màn 2 · Kích hoạt tài khoản
              </Link>
              <button
                type="button"
                className="ob-preview-btn"
                onClick={() => setControlsOpen((prev) => !prev)}
                aria-expanded={controlsOpen}
              >
                {controlsOpen ? 'Ẩn kịch bản' : 'Hiện kịch bản'}
              </button>
            </div>
          </div>

          {controlsOpen ? (
            <div className="ob-preview-controls">
              <div className="ob-preview-control-group">
                <label htmlFor="preview-preset" className="ob-preview-label">
                  Dữ liệu mẫu:
                </label>
                <select
                  id="preview-preset"
                  className="ob-preview-select"
                  value={snapshot.preset}
                  onChange={(event) =>
                    store.applyPreset(event.target.value as PreviewDatasetPreset, {
                      preserveSession: true,
                    })
                  }
                >
                  <option value="default">Mặc định (Khách giả A chờ cấp Key, B hết hạn Key)</option>
                  <option value="lifecycle">Khách giả A đang chuẩn bị, B chờ kích hoạt</option>
                  <option value="empty">Danh sách rỗng (Chưa có khách hàng)</option>
                </select>
              </div>

              <div className="ob-preview-control-group">
                <label htmlFor="preview-fault" className="ob-preview-label">
                  Tình huống thao tác kế tiếp:
                </label>
                <select
                  id="preview-fault"
                  className="ob-preview-select"
                  value={snapshot.managementFault}
                  onChange={(event) =>
                    store.setManagementFault(event.target.value as ManagementFaultMode)
                  }
                >
                  <option value="none">Bình thường</option>
                  <option value="create-preparing">Tạo khách trả trạng thái Đang chuẩn bị</option>
                  <option value="create-interrupted">Gián đoạn khi tạo khách (giữ dữ liệu để thử lại)</option>
                  <option value="customer-conflict">Lỗi CUSTOMER_CONFLICT (trùng mã)</option>
                  <option value="key-state-changed">Lỗi KEY_STATE_CHANGED (lệch phiên bản Key)</option>
                  <option value="issue-lost-response">Mất phản hồi khi cấp Key</option>
                  <option value="unauthorized-401">HTTP 401 (hết phiên quản trị HTMart)</option>
                  <option value="forbidden-403">HTTP 403 (không đủ quyền, giữ phiên kho)</option>
                </select>
              </div>

              <div className="ob-preview-control-group">
                {snapshot.session ? (
                  <>
                    <button
                      type="button"
                      className="ob-preview-btn"
                      onClick={() => store.triggerUnauthorizedNow()}
                    >
                      Mô phỏng hết phiên (401)
                    </button>
                    <button
                      type="button"
                      className="ob-preview-btn"
                      onClick={() => store.triggerForbiddenBannerNow()}
                    >
                      Mô phỏng 403
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="ob-preview-btn"
                    onClick={() => store.signInPreviewQuick()}
                  >
                    Vào nhanh phiên quản trị mẫu
                  </button>
                )}

                <button
                  type="button"
                  className="ob-preview-btn"
                  onClick={() => store.applyPreset('default', { preserveSession: true })}
                >
                  <IconRefresh size={13} />
                  <span>Đặt lại mẫu</span>
                </button>
              </div>

              <span className="ob-preview-warehouse-pill">
                <IconWarehouse size={13} />
                <span>Phiên kho: KHO-HTMART (giữ nguyên)</span>
              </span>
            </div>
          ) : null}
        </div>
      </aside>

      <CustomerManagementView
        session={snapshot.session}
        customers={snapshot.customers}
        sessionNotice={snapshot.sessionNotice}
        forbiddenNotice={snapshot.forbiddenNotice}
        onClearSessionNotice={handleClearNotice}
        onLogin={handleLogin}
        onLogout={handleLogout}
        onRefreshCustomers={handleRefresh}
        onCreateCustomer={handleCreate}
        onIssueKey={handleIssueKey}
        onRevokeKey={handleRevokeKey}
        onUnauthorized={handleUnauthorized}
      />
    </>
  );
}

export function AccountActivationPreview() {
  const store = getSharedMockOnboardingStore();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [controlsOpen, setControlsOpen] = useState(true);
  const [copiedPreviewKey, setCopiedPreviewKey] = useState(false);

  const handleActivate = useCallback(
    (payload: Parameters<typeof store.activate>[0]) => store.activate(payload),
    [store],
  );

  async function handleCopyPreviewKey(keyValue: string) {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(keyValue);
      setCopiedPreviewKey(true);
      window.setTimeout(() => setCopiedPreviewKey(false), 2200);
    } catch {
      // Ignore clipboard permission errors in preview helper.
    }
  }

  return (
    <>
      <aside className="ob-preview-bar" aria-label="Công cụ xem trước cục bộ">
        <div className="ob-preview-bar-inner">
          <div className="ob-preview-bar-top">
            <div className="ob-preview-bar-title">
              <IconSliders size={14} />
              <span>Xem trước cục bộ · Kích hoạt tài khoản</span>
              <span className="ob-preview-pill">Dữ liệu mô phỏng</span>
            </div>

            <div className="ob-preview-nav">
              <Link href="/preview/onboarding/customers" className="ob-preview-link">
                Màn 1 · Quản lý khách hàng
              </Link>
              <Link
                href="/preview/onboarding/activate"
                className="ob-preview-link active"
                aria-current="page"
              >
                Màn 2 · Kích hoạt tài khoản
              </Link>
              <button
                type="button"
                className="ob-preview-btn"
                onClick={() => setControlsOpen((prev) => !prev)}
                aria-expanded={controlsOpen}
              >
                {controlsOpen ? 'Ẩn kịch bản' : 'Hiện kịch bản'}
              </button>
            </div>
          </div>

          {controlsOpen ? (
            <div className="ob-preview-controls">
              <div className="ob-preview-control-group">
                <label htmlFor="preview-activate-fault" className="ob-preview-label">
                  Tình huống kích hoạt:
                </label>
                <select
                  id="preview-activate-fault"
                  className="ob-preview-select"
                  value={snapshot.activationFault}
                  onChange={(event) =>
                    store.setActivationFault(
                      event.target.value as 'none' | 'key-invalid' | 'lost-response',
                    )
                  }
                >
                  <option value="none">Bình thường (đối chiếu Key đang cấp trong bộ nhớ mẫu)</option>
                  <option value="key-invalid">Key không dùng được (ACTIVATION_KEY_INVALID)</option>
                  <option value="lost-response">Mất phản hồi (thử đăng nhập lại sau)</option>
                </select>
              </div>

              {snapshot.previewActiveKeyHint ? (
                <div className="ob-preview-key-box">
                  <span>
                    Key mẫu đang mở cho{' '}
                    <strong className="code-text">{snapshot.previewActiveKeyHint.customerId}</strong> /{' '}
                    <strong className="code-text">{snapshot.previewActiveKeyHint.adminId}</strong>:
                  </span>
                  <code className="ob-preview-key-code code-text">
                    {snapshot.previewActiveKeyHint.key}
                  </code>
                  <button
                    type="button"
                    className="ob-preview-btn"
                    onClick={() => handleCopyPreviewKey(snapshot.previewActiveKeyHint!.key)}
                  >
                    {copiedPreviewKey ? <IconCheck size={13} /> : <IconCopy size={13} />}
                    <span>{copiedPreviewKey ? 'Đã sao chép' : 'Sao chép Key mẫu'}</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="ob-preview-btn"
                  onClick={() => store.ensureSampleKeyForActivation()}
                >
                  Tạo Key mẫu cho gia-lap-a để thử kích hoạt
                </button>
              )}
            </div>
          ) : null}
        </div>
      </aside>

      <AccountActivationView onActivate={handleActivate} loginHref="/login" />
    </>
  );
}
