'use client';

import React, { useCallback, useState, useSyncExternalStore } from 'react';
import { BrandMark, IconRefresh, IconWarehouse } from '@/components/Icons';
import { IconShieldCheck, IconSliders } from '../OnboardingIcons';
import { WarehouseStaffView } from '../WarehouseStaffView';
import {
  getSharedMockDirectoryStore,
  type DirectoryFaultMode,
  type DirectoryPreviewAccess,
  type DirectoryPreviewPreset,
} from './mockDirectoryStore';

export function WarehouseStaffPreview() {
  const store = getSharedMockDirectoryStore();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [controlsOpen, setControlsOpen] = useState(true);

  const handleRefresh = useCallback(() => store.list(), [store]);
  const handleCreateWarehouse = useCallback(
    (payload: Parameters<typeof store.createWarehouse>[0]) => store.createWarehouse(payload),
    [store],
  );
  const handleWarehouseCreated = useCallback(() => store.refreshTopbarWarehouses(), [store]);
  const handleCreateStaff = useCallback(
    (payload: Parameters<typeof store.createStaff>[0]) => store.createStaff(payload),
    [store],
  );
  const handleUpdateAssignments = useCallback(
    (payload: Parameters<typeof store.updateAssignments>[0]) => store.updateAssignments(payload),
    [store],
  );
  const handleUnauthorized = useCallback(() => store.setAccessStatus('unauthenticated'), [store]);

  const activeAccountLabel =
    snapshot.accessStatus === 'forbidden'
      ? { id: 'nv-a-thu', role: 'Quản lý kho (thiếu canManageDirectory)' }
      : snapshot.accessStatus === 'unauthenticated'
        ? { id: 'Chưa đăng nhập', role: 'Hết phiên kho' }
        : { id: 'quan-tri-a', role: 'Quản trị công ty' };

  return (
    <div id="htmart-directory-shell" className="ws-preview-shell">
      {/* Local Preview Control Bar (outside WarehouseStaffView) */}
      <aside className="ws-preview-bar" aria-label="Công cụ xem trước Kho và nhân viên">
        <div className="ws-preview-bar-inner">
          <div className="ws-preview-bar-top">
            <div className="ws-preview-title">
              <IconSliders size={14} />
              <span>Xem trước cục bộ · Kho và nhân viên</span>
              <span className="ws-preview-pill">Dữ liệu mô phỏng</span>
            </div>

            <div className="ws-preview-group">
              <button
                type="button"
                className="ws-preview-btn"
                onClick={() => setControlsOpen((prev) => !prev)}
                aria-expanded={controlsOpen}
              >
                {controlsOpen ? 'Ẩn kịch bản' : 'Hiện kịch bản'}
              </button>
            </div>
          </div>

          {controlsOpen ? (
            <div className="ws-preview-controls">
              <div className="ws-preview-group">
                <label htmlFor="ws-preview-access" className="ws-preview-label">
                  Quyền &amp; phiên:
                </label>
                <select
                  id="ws-preview-access"
                  className="ws-preview-select"
                  value={snapshot.accessStatus}
                  onChange={(event) =>
                    store.setAccessStatus(event.target.value as DirectoryPreviewAccess)
                  }
                >
                  <option value="authorized">Có quyền quản trị công ty (canManageDirectory)</option>
                  <option value="forbidden">Thiếu quyền (Quản lý kho · không có canManageDirectory)</option>
                  <option value="unauthenticated">Hết phiên đăng nhập (HTTP 401)</option>
                  <option value="license-expired">Hết hạn sử dụng (LICENSE_EXPIRED)</option>
                </select>
              </div>

              <div className="ws-preview-group">
                <label htmlFor="ws-preview-preset" className="ws-preview-label">
                  Dữ liệu mẫu:
                </label>
                <select
                  id="ws-preview-preset"
                  className="ws-preview-select"
                  value={snapshot.preset}
                  onChange={(event) =>
                    store.applyPreset(event.target.value as DirectoryPreviewPreset)
                  }
                >
                  <option value="default">Mặc định (2 kho, Nguyễn An + Trần Bình chưa gán kho)</option>
                  <option value="empty">Danh sách rỗng (Chưa có kho và nhân viên)</option>
                  <option value="warehouses-only">Có 2 kho, chưa có nhân viên</option>
                </select>
              </div>

              <div className="ws-preview-group">
                <label htmlFor="ws-preview-fault" className="ws-preview-label">
                  Thao tác kế tiếp:
                </label>
                <select
                  id="ws-preview-fault"
                  className="ws-preview-select"
                  value={snapshot.faultMode}
                  onChange={(event) =>
                    store.setFaultMode(event.target.value as DirectoryFaultMode)
                  }
                >
                  <option value="none">Bình thường</option>
                  <option value="warehouse-conflict">Trùng mã kho khác tên (WAREHOUSE_ID_IN_USE)</option>
                  <option value="staff-id-in-use">Trùng mã tài khoản (STAFF_ID_IN_USE)</option>
                  <option value="staff-state-changed">Quyền đã đổi ở phiên khác (STAFF_STATE_CHANGED)</option>
                  <option value="lost-response">Mất phản hồi khi lưu (BACKEND_UNREACHABLE)</option>
                  <option value="unauthorized-401">HTTP 401 hết phiên khi thao tác</option>
                  <option value="forbidden-403">HTTP 403 thiếu quyền khi thao tác</option>
                  <option value="license-expired">LICENSE_EXPIRED khi thao tác</option>
                </select>
              </div>

              <div className="ws-preview-group">
                <button
                  type="button"
                  className="ws-preview-btn"
                  onClick={() => store.setSimulatedLoading(!snapshot.loading)}
                >
                  {snapshot.loading ? 'Tắt đang tải' : 'Xem trạng thái đang tải'}
                </button>
                <button
                  type="button"
                  className="ws-preview-btn"
                  onClick={() => {
                    store.setAccessStatus('authorized');
                    store.applyPreset('default');
                  }}
                >
                  <IconRefresh size={13} />
                  <span>Đặt lại mẫu</span>
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </aside>

      {/* Simulated HTMart Customer Workspace Topbar (demonstrates refreshWarehouses sync) */}
      <header className="ws-preview-topbar">
        <div className="ws-preview-topbar-inner">
          <div className="ws-preview-brand">
            <BrandMark size={26} />
            <span className="ws-preview-brand-name">HTMart RFID</span>
            <span className="ws-preview-sep" aria-hidden="true" />
            <span className="ws-preview-section-label">Thiết lập · Kho và nhân viên</span>
          </div>

          <div className="ws-preview-topbar-right">
            {snapshot.accessStatus !== 'unauthenticated' && snapshot.accessStatus !== 'license-expired' ? (
              <div className="warehouse-picker">
                <label htmlFor="ws-preview-wh-picker" className="warehouse-picker-label">
                  <IconWarehouse size={14} />
                  <span>Kho</span>
                </label>
                <select
                  id="ws-preview-wh-picker"
                  className="warehouse-select code-text"
                  value={snapshot.selectedTopbarWarehouseId}
                  onChange={(event) => store.selectTopbarWarehouse(event.target.value)}
                  aria-label="Bộ chọn kho trên toàn web (mô phỏng refreshWarehouses)"
                  disabled={snapshot.syncedTopbarWarehouses.length === 0}
                >
                  {snapshot.syncedTopbarWarehouses.length === 0 ? (
                    <option value="">Không có kho</option>
                  ) : (
                    snapshot.syncedTopbarWarehouses.map((warehouse) => (
                      <option key={warehouse.id} value={warehouse.id}>
                        {warehouse.id}
                      </option>
                    ))
                  )}
                </select>
              </div>
            ) : null}

            {snapshot.lastSyncedAtLabel ? (
              <span className="ws-preview-sync-badge" role="status" aria-live="polite">
                {snapshot.lastSyncedAtLabel}
              </span>
            ) : null}

            <span className="status-pill accent">
              <IconShieldCheck size={13} />
              <span className="code-text">{activeAccountLabel.id}</span>
              <span>· {activeAccountLabel.role}</span>
            </span>
          </div>
        </div>
      </header>

      <main className="ws-preview-main">
        <WarehouseStaffView
          warehouses={snapshot.loading ? [] : snapshot.warehouses}
          staff={snapshot.loading ? [] : snapshot.staff}
          accessStatus={snapshot.accessStatus}
          canManageDirectory={snapshot.accessStatus !== 'forbidden'}
          loading={snapshot.loading}
          sessionNotice={snapshot.sessionNotice}
          onRefresh={handleRefresh}
          onCreateWarehouse={handleCreateWarehouse}
          onWarehouseCreated={handleWarehouseCreated}
          onCreateStaff={handleCreateStaff}
          onUpdateAssignments={handleUpdateAssignments}
          onUnauthorized={handleUnauthorized}
          renewalHref="/preview/onboarding/activate"
          onNavigateToLogin={() => store.setAccessStatus('authorized')}
        />
      </main>
    </div>
  );
}
