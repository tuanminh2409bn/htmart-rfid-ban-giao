'use client';

import { useRef, useState } from 'react';
import { htmartApi } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { pairingQrPath } from '@/lib/pairing-qr';
import { WarehouseStaffModal } from '@/components/onboarding/WarehouseStaffModal';

const expiryTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

export default function ReceiptWorkButton({ receiptId, token, disabled, onUnauthorized }: {
  receiptId: string;
  token: string;
  disabled?: boolean;
  onUnauthorized: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [work, setWork] = useState<{ code: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function open() {
    setBusy(true);
    setError('');
    try {
      setWork(await htmartApi.issueReceiptWork(token, receiptId, onUnauthorized));
    } catch (issue) {
      setError(issue instanceof ApiError && issue.status === 403
        ? 'Tài khoản cần quyền thao tác ở tất cả kho trên phiếu.'
        : 'Chưa tạo được mã mở phiếu. Kiểm tra phiếu còn ở trạng thái nháp rồi thử lại.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="section-stack">
    <div><button ref={trigger} className="btn btn-secondary" type="button" disabled={disabled || busy}
      onClick={() => void open()}>{busy ? 'Đang tạo mã…' : 'Mở phiên quét trên TC22R'}</button></div>
    {error && <p role="alert">{error}</p>}
    {work && <WarehouseStaffModal title="Mở phiếu trên TC22R" subtitle={receiptId}
      closeLabel="Đóng mã mở phiếu" returnFocusTo={trigger.current} onClose={() => setWork(null)}>
      <div className="modal-body">
        <p>Trên TC22R, vào <strong>Phiếu kho → Quét QR mở phiếu</strong> rồi quét mã này.</p>
        <svg role="img" aria-label="Mã QR mở phiếu trên TC22R" viewBox="0 0 37 37" width="259" height="259"
          style={{ display: 'block', maxWidth: '100%', height: 'auto', margin: '12px auto' }} shapeRendering="crispEdges">
          <rect width="37" height="37" fill="#fff" />
          <path d={pairingQrPath(work.code, 'receipt')} fill="#000" />
        </svg>
        <p>Mã mở phiếu hết hạn lúc {expiryTime.format(new Date(work.expiresAt))}. Sau khi quét tem, bấm <strong>Làm mới phiếu</strong> trên web.</p>
      </div>
      <div className="modal-footer"><button className="btn btn-secondary" type="button" onClick={() => setWork(null)}>Đóng</button></div>
    </WarehouseStaffModal>}
  </div>;
}
