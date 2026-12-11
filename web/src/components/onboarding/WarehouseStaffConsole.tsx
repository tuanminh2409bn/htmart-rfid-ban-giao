'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { useSession } from '@/context/SessionContext';
import { customerDirectoryApi } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { isDirectoryForbiddenError, isDirectoryLicenseExpiredError } from '@/lib/directory-ui';
import type { DirectoryStaff, DirectoryWarehouse } from '@/lib/types';
import { WarehouseStaffView } from './WarehouseStaffView';

function upsert<T extends { id: string }>(items: T[], item: T) {
  return [...items.filter(entry => entry.id !== item.id), item].sort((a, b) => a.id.localeCompare(b.id));
}

function blocksDirectory(error: unknown) {
  return isDirectoryLicenseExpiredError(error) || isDirectoryForbiddenError(error);
}

function DirectoryWorkspace({ token }: { token: string }) {
  const { user, handleUnauthorized, refreshWarehouses } = useSession();
  const allowed = user?.capabilities.canManageDirectory === true;
  const [directory, setDirectory] = useState<{ warehouses: DirectoryWarehouse[]; staff: DirectoryStaff[] }>({
    warehouses: [], staff: [],
  });
  const [loading, setLoading] = useState(allowed);
  const [loadError, setLoadError] = useState<unknown>(null);
  const active = useRef(false);
  const reads = useRef(0);

  const onUnauthorized = useCallback(() => {
    if (active.current) handleUnauthorized();
  }, [handleUnauthorized]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!allowed) throw new ApiError({ status: 403, code: 'FORBIDDEN' });
    const sequence = ++reads.current;
    const isCurrent = () => active.current && !signal?.aborted && sequence === reads.current;
    setLoading(true);
    try {
      const result = await customerDirectoryApi.list(token, { signal });
      if (isCurrent()) {
        setDirectory(result);
        setLoadError(null);
      }
      return result;
    } catch (error) {
      if (isCurrent()) {
        setLoadError((previous: unknown) => blocksDirectory(previous) && !blocksDirectory(error) ? previous : error);
      }
      throw error;
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [allowed, token]);

  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    if (allowed) void refresh(controller.signal).catch(error => {
      if (!controller.signal.aborted && error instanceof ApiError && error.status === 401) onUnauthorized();
    });
    return () => {
      active.current = false;
      controller.abort();
    };
  }, [allowed, onUnauthorized, refresh]);

  function commit(update: (current: typeof directory) => typeof directory) {
    if (!active.current) return;
    reads.current++;
    setLoading(false);
    setLoadError(null);
    setDirectory(update);
  }

  async function trackAccess<T>(request: Promise<T>) {
    try {
      return await request;
    } catch (error) {
      if (active.current && blocksDirectory(error)) setLoadError(error);
      throw error;
    }
  }

  return (
    <AppShell warehousePickerHidden={isDirectoryLicenseExpiredError(loadError)}>
      <WarehouseStaffView
        warehouses={directory.warehouses}
        staff={directory.staff}
        canManageDirectory={allowed}
        loading={loading}
        loadError={loadError}
        onUnauthorized={onUnauthorized}
        onRefresh={refresh}
        onCreateWarehouse={async payload => {
          const warehouse = await trackAccess(customerDirectoryApi.createWarehouse(token, payload));
          commit(current => ({ ...current, warehouses: upsert(current.warehouses, warehouse) }));
          return warehouse;
        }}
        onWarehouseCreated={async () => {
          if (active.current) await trackAccess(refreshWarehouses());
        }}
        onCreateStaff={async payload => {
          const staff = await trackAccess(customerDirectoryApi.createStaff(token, payload));
          commit(current => ({ ...current, staff: upsert(current.staff, staff) }));
          return staff;
        }}
        onUpdateAssignments={async payload => {
          const staff = await trackAccess(customerDirectoryApi.updateAssignments(token, payload));
          commit(current => ({ ...current, staff: upsert(current.staff, staff) }));
          return staff;
        }}
      />
    </AppShell>
  );
}

export function WarehouseStaffConsole() {
  const { token } = useSession();
  if (!token) {
    return <AppShell loginTargetHint="Đăng nhập bằng tài khoản quản trị công ty để quản lý kho và nhân viên.">{null}</AppShell>;
  }
  return <DirectoryWorkspace key={token} token={token} />;
}
