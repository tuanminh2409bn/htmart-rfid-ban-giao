'use client';

import { useState } from 'react';
import type { OnboardingCustomer, OnboardingKeyDetails } from '@/lib/types';
import { formatOnboardingDateTimeVi } from '@/lib/onboarding-ui';
import { OnboardingModal } from './OnboardingModal';

export type CustomerKeyDialog = { customer: OnboardingCustomer } & (
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; details: OnboardingKeyDetails }
);

const keyMessages = {
  none: 'Hiện chưa có Key chờ kích hoạt hoặc gia hạn.',
  expired: 'Key đang chờ đã hết hạn. Cấp Key mới để tiếp tục.',
  unavailable: 'Key này chưa hỗ trợ xem lại. Nếu anh cần bàn giao, hãy cấp lại Key.',
};

export function CustomerKeyDetailsModal({ dialog, returnFocusTo, onClose, onRetry }: {
  dialog: CustomerKeyDialog;
  returnFocusTo: HTMLElement | null;
  onClose: () => void;
  onRetry: () => void;
}) {
  const [copy, setCopy] = useState<'idle' | 'done' | 'failed'>('idle');
  const key = dialog.state === 'ready' && dialog.details.keyStatus === 'available' ? dialog.details.key : null;

  async function copyKey(key: string) {
    try {
      await navigator.clipboard.writeText(key);
      setCopy('done');
    } catch {
      setCopy('failed');
    }
  }

  return (
    <OnboardingModal title="Thông tin Key" subtitle={dialog.customer.name} closeLabel="Đóng thông tin Key"
      returnFocusTo={returnFocusTo} onClose={onClose} dialogClassName="ob-modal-dialog-wide">
      <div className="modal-body">
        {dialog.state === 'loading' ? <p role="status">Đang tải thông tin Key…</p> : null}
        {dialog.state === 'error' ? <p className="alert alert-error" role="alert">{dialog.message}</p> : null}
        {dialog.state === 'ready' ? (
          <>
            <div className="ob-confirm-summary">
              <div className="ob-confirm-kv">
                <span className="ob-confirm-label">Mã khách hàng</span>
                <span className="ob-confirm-value code-text">{dialog.details.customer.id}</span>
              </div>
              <div className="ob-confirm-kv">
                <span className="ob-confirm-label">Kích hoạt lần đầu</span>
                <span className="ob-confirm-value tabular">
                  {dialog.details.customer.activatedAt ? formatOnboardingDateTimeVi(dialog.details.customer.activatedAt) : 'Chưa kích hoạt'}
                </span>
              </div>
              <div className="ob-confirm-kv">
                <span className="ob-confirm-label">Hạn Key đang chờ</span>
                <span className="ob-confirm-value tabular">{formatOnboardingDateTimeVi(dialog.details.customer.keyExpiresAt)}</span>
              </div>
              <div className="ob-confirm-kv">
                <span className="ob-confirm-label">Hạn sử dụng tài khoản</span>
                <span className="ob-confirm-value tabular">{formatOnboardingDateTimeVi(dialog.details.customer.accessExpiresAt)}</span>
              </div>
            </div>
            {key ? (
              <div className="ob-key-handover-box">
                <div className="ob-key-handover-label">Key sử dụng</div>
                <div className="ob-key-handover-value code-text">{key}</div>
                <div className="ob-key-copy-row">
                  <button type="button" className="btn btn-primary" onClick={() => void copyKey(key)}>
                    Sao chép Key
                  </button>
                  <span role="status">
                    {copy === 'done' ? 'Đã sao chép' : copy === 'failed' ? 'Chọn chuỗi Key để sao chép thủ công.' : ''}
                  </span>
                </div>
              </div>
            ) : (
              <p className="field-hint">{dialog.details.keyStatus === 'available' ? keyMessages.unavailable : keyMessages[dialog.details.keyStatus]}</p>
            )}
          </>
        ) : null}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose}>Đóng</button>
        {dialog.state === 'error' ? <button type="button" className="btn btn-primary" onClick={onRetry}>Thử lại</button> : null}
      </div>
    </OnboardingModal>
  );
}
