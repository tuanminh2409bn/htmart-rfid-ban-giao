'use client';

import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { htmartApi } from '@/lib/api';
import type { MeResponse, Warehouse } from '@/lib/types';
import { roleAtWarehouse } from '@/lib/warehouse-access';

interface SessionState {
  token: string | null;
  expiresAt: string | null;
  user: MeResponse | null;
  warehouses: Warehouse[];
  selectedWarehouseId: string;
  sessionNotice: string | null;
}

interface SessionContextValue extends SessionState {
  isAuthenticated: boolean;
  signIn: (id: string, password: string) => Promise<{ user: MeResponse; warehouses: Warehouse[] }>;
  signOut: (reason?: 'manual' | 'expired') => Promise<void>;
  selectWarehouse: (warehouseId: string) => void;
  refreshWarehouses: () => Promise<void>;
  handleUnauthorized: () => void;
  clearSessionNotice: () => void;
}

const INITIAL_STATE: SessionState = {
  token: null,
  expiresAt: null,
  user: null,
  warehouses: [],
  selectedWarehouseId: '',
  sessionNotice: null,
};

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<SessionState>(INITIAL_STATE);
  const tokenRef = useRef<string | null>(null);

  const handleUnauthorized = useCallback(() => {
    tokenRef.current = null;
    setState({
      ...INITIAL_STATE,
      sessionNotice: 'Phiên đăng nhập đã hết hạn hoặc bị thu hồi. Vui lòng đăng nhập lại.',
    });
  }, []);

  const signIn = useCallback(async (id: string, password: string) => {
    const loginResult = await htmartApi.login({ id, password });
    const [me, warehousesResponse] = await Promise.all([
      htmartApi.getMe(loginResult.token),
      htmartApi.getWarehouses(loginResult.token),
    ]);

    tokenRef.current = loginResult.token;
    const warehouses = warehousesResponse.warehouses;
    setState({
      token: loginResult.token,
      expiresAt: loginResult.expiresAt,
      user: me,
      warehouses,
      selectedWarehouseId: warehouses[0]?.id ?? '',
      sessionNotice: null,
    });

    return { user: me, warehouses };
  }, []);

  const signOut = useCallback(async (reason: 'manual' | 'expired' = 'manual') => {
    const activeToken = tokenRef.current;
    tokenRef.current = null;
    setState({
      ...INITIAL_STATE,
      sessionNotice:
        reason === 'expired'
          ? 'Phiên đăng nhập đã hết hạn hoặc bị thu hồi. Vui lòng đăng nhập lại.'
          : null,
    });

    if (reason === 'manual' && activeToken) {
      try {
        await htmartApi.logout(activeToken);
      } catch {
        // Ignore network/already-revoked errors on logout after clearing local in-memory state.
      }
    }
  }, []);

  const selectWarehouse = useCallback((warehouseId: string) => {
    setState((prev) => {
      if (prev.selectedWarehouseId === warehouseId) return prev;
      if (!prev.warehouses.some((w) => w.id === warehouseId)) return prev;
      return { ...prev, selectedWarehouseId: warehouseId };
    });
  }, []);

  const clearSessionNotice = useCallback(() => {
    setState((prev) => (prev.sessionNotice ? { ...prev, sessionNotice: null } : prev));
  }, []);

  const refreshWarehouses = useCallback(async () => {
    const token = tokenRef.current;
    if (!token) return;
    const onUnauthorized = () => {
      if (tokenRef.current === token) handleUnauthorized();
    };
    const [profile, { warehouses }] = await Promise.all([
      htmartApi.getMe(token, undefined, onUnauthorized),
      htmartApi.getWarehouses(token, undefined, onUnauthorized),
    ]);
    if (tokenRef.current !== token) return;
    setState(previous => ({ ...previous, user: profile, warehouses,
      selectedWarehouseId: warehouses.some(warehouse => warehouse.id === previous.selectedWarehouseId)
        ? previous.selectedWarehouseId : warehouses[0]?.id ?? '' }));
  }, [handleUnauthorized]);

  const value = useMemo<SessionContextValue>(
    () => {
      const { user, selectedWarehouseId } = state;
      const role = user ? roleAtWarehouse(user, selectedWarehouseId) : 'viewer';
      const canImport = role === 'operator' || role === 'manager';
      return {
        ...state,
        user: user?.warehouseRoles ? { ...user, role, capabilities: { ...user.capabilities,
          canImportCatalog: canImport, canApproveCatalogImport: role === 'manager' } } : user,
        isAuthenticated: Boolean(state.token && state.user),
        signIn,
        signOut,
        selectWarehouse,
        refreshWarehouses,
        handleUnauthorized,
        clearSessionNotice,
      };
    },
    [state, signIn, signOut, selectWarehouse, refreshWarehouses, handleUnauthorized, clearSessionNotice],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext);
  if (!context) {
    throw new Error('useSession must be used inside SessionProvider');
  }
  return context;
}
