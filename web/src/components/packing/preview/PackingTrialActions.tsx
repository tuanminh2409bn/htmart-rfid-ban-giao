'use client';

import { useEffect, useRef, useState } from 'react';
import { formatDateTimeVi } from '@/lib/dependencies';
import { ApiError, formatApiError } from '@/lib/errors';
import type { ReceiptDetail } from '@/lib/types';
import type { packingTrialApi, PackingTrialStatus } from './packingTrialApi';

type Props = {
  token: string;
  receipt: ReceiptDetail;
  readId: string | null;
  canConfirm: boolean;
  canHandover: boolean;
  onUnauthorized: () => void;
  api: typeof packingTrialApi;
};

function packingWriteError(error: unknown) {
  if (error instanceof ApiError && error.code === 'PACKING_RECHECK_REQUIRED') {
    return 'Xác nhận hoặc lượt đọc đã hết hiệu lực. Làm mới phiếu rồi đọc lại tem RFID.';
  }
  if (error instanceof ApiError && error.code === 'PACKING_ALREADY_HANDED_OVER') {
    return 'Phiếu đã được ghi nhận bàn giao.';
  }
  return formatApiError(error, 'receipt');
}

export function PackingTrialActions({ token, receipt, readId, canConfirm, canHandover, onUnauthorized, api }: Props) {
  const [loaded, setLoaded] = useState<{ receipt: ReceiptDetail; state: PackingTrialStatus } | null>(null);
  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [writeError, setWriteError] = useState('');
  const [rejectedReadId, setRejectedReadId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const actionRef = useRef<AbortController | null>(null);
  const state = loaded?.receipt === receipt ? loaded.state : null;
  const saved = state?.confirmation;
  const handedOver = state?.handover;
  const currentReadSaved = Boolean(readId && saved?.id === readId);

  useEffect(() => () => actionRef.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    setLoadError('');
    api.get(token, receipt.id, { signal: controller.signal, onUnauthorized }).then(result => {
      if (controller.signal.aborted) return;
      if (result.receiptId !== receipt.id || result.warehouseId !== receipt.warehouseId) {
        setLoadError('Trạng thái đóng gói trả về sai phiếu hoặc kho.');
        return;
      }
      setLoaded({ receipt, state: result });
    }).catch(error => {
      if (!controller.signal.aborted) setLoadError(packingWriteError(error));
    });
    return () => controller.abort();
  }, [token, receipt, reload, onUnauthorized, api]);

  function reloadState() {
    setLoaded(null);
    setReload(value => value + 1);
  }

  async function save(action: 'confirm' | 'handover', id: string) {
    if (actionRef.current) return;
    const controller = new AbortController();
    actionRef.current = controller;
    setSaving(true);
    setWriteError('');
    try {
      await api[action](token, receipt.id, receipt.warehouseId, id, {
        signal: controller.signal, onUnauthorized,
      });
      if (!controller.signal.aborted) reloadState();
    } catch (error) {
      if (controller.signal.aborted) return;
      setWriteError(packingWriteError(error));
      if (error instanceof ApiError && error.status === 409) {
        if (action === 'confirm' && error.code === 'PACKING_RECHECK_REQUIRED') setRejectedReadId(id);
        reloadState();
      }
    } finally {
      actionRef.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <>
      {loadError ? (
        <div className="alert alert-error" role="alert">
          <div className="alert-body">
            <p className="alert-text">{loadError}</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={reloadState}>Tải lại trạng thái</button>
          </div>
        </div>
      ) : null}
      {writeError ? <p className="alert alert-error" role="alert">{writeError}</p> : null}
      {!state && !loadError ? <p className="field-hint" role="status">Đang tải trạng thái đóng gói…</p> : null}

      {saved ? (
        <div className={state.status === 'stale' ? 'alert alert-warning' : 'packing-confirmed-box'} role="status">
          <div>
            <p className="packing-confirmed-title">
              {state.status === 'stale' ? 'Cần đọc lại tem trước khi bàn giao' : 'Đã lưu xác nhận đóng gói'}
            </p>
            <p className="packing-confirmed-meta">
              {saved.actorId} · {formatDateTimeVi(saved.at)} · {saved.matched} cá thể khớp
            </p>
          </div>
        </div>
      ) : null}
      {handedOver ? (
        <p className="packing-confirmed-box" role="status">
          Đã ghi nhận bàn giao · {handedOver.actorId} · {formatDateTimeVi(handedOver.at)}
        </p>
      ) : (
        <>
          <button type="button" className="btn btn-primary"
            disabled={!state || saving || !canConfirm || !readId || currentReadSaved || rejectedReadId === readId}
            onClick={() => { if (readId) void save('confirm', readId); }}>
            Xác nhận đóng gói
          </button>
          <button type="button" className="btn btn-secondary"
            disabled={saving || !canHandover || state?.status !== 'confirmed'}
            onClick={() => { if (saved) void save('handover', saved.id); }}>
            Ghi nhận bàn giao
          </button>
        </>
      )}
      {saving ? <p className="field-hint" role="status">Đang lưu…</p> : null}
    </>
  );
}
