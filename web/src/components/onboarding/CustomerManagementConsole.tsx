'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { onboardingApi } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import type { OnboardingCustomer, OnboardingLoginResponse } from '@/lib/types';
import { CustomerManagementView } from './CustomerManagementView';

export function CustomerManagementConsole() {
  const [session, setSession] = useState<OnboardingLoginResponse | null>(null);
  const [customers, setCustomers] = useState<OnboardingCustomer[]>([]);
  const [listError, setListError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  const listVersion = useRef(0);

  const endSession = useCallback((expired: boolean) => {
    if (!tokenRef.current) return;
    tokenRef.current = null;
    listVersion.current++;
    setSession(null);
    setCustomers([]);
    setLoading(false);
    setListError(null);
    setNotice(expired ? 'Phiên quản trị HTMart đã hết hiệu lực. Vui lòng đăng nhập lại.' : null);
  }, []);

  const requireToken = () => {
    if (!tokenRef.current) throw new ApiError({ status: 401, code: 'AUTH_REQUIRED' });
    return tokenRef.current;
  };

  const refresh = useCallback(async () => {
    const token = requireToken();
    const current = ++listVersion.current;
    setLoading(true);
    setListError(null);
    try {
      const result = await onboardingApi.listCustomers(token, { onUnauthorized: () => endSession(true) });
      if (current === listVersion.current) setCustomers(result.customers);
      return result.customers;
    } catch (error) {
      if (current === listVersion.current) setListError(error);
      throw error;
    } finally {
      if (current === listVersion.current) setLoading(false);
    }
  }, [endSession]);

  useEffect(() => {
    if (session) void refresh().catch(() => {});
  }, [session, refresh]);

  async function applyCustomer<T extends OnboardingCustomer>(operation: (token: string) => Promise<T>) {
    const token = requireToken();
    const result = await operation(token);
    if (tokenRef.current !== token) throw new ApiError({ status: 401, code: 'AUTH_REQUIRED' });
    const { id, name, adminId, status, keyVersion, keyExpiresAt, activatedAt, accessExpiresAt } = result;
    const customer = { id, name, adminId, status, keyVersion, keyExpiresAt, activatedAt, accessExpiresAt };
    listVersion.current++;
    setLoading(false);
    setCustomers(previous => [...previous.filter(row => row.id !== id), customer].sort((a, b) => a.id.localeCompare(b.id)));
    return result;
  }

  return <CustomerManagementView session={session} customers={customers} loadingCustomers={loading} listError={listError}
    sessionNotice={notice} onClearSessionNotice={() => setNotice(null)} onUnauthorized={() => endSession(true)}
    onLogin={async payload => {
      const result = await onboardingApi.login(payload);
      tokenRef.current = result.token;
      setSession(result);
      return result;
    }}
    onLogout={async () => {
      const token = requireToken();
      await onboardingApi.logout(token);
      endSession(false);
    }}
    onRefreshCustomers={refresh}
    onCreateCustomer={payload => applyCustomer(token => onboardingApi.createCustomer(token, payload))}
    onIssueKey={payload => applyCustomer(token => onboardingApi.issueKey(token, payload))}
    onViewKey={async customerId => {
      const token = requireToken();
      const details = await onboardingApi.viewKey(token, customerId, { onUnauthorized: () => {
        if (tokenRef.current === token) endSession(true);
      } });
      if (tokenRef.current !== token) throw new ApiError({ status: 401, code: 'AUTH_REQUIRED' });
      return details;
    }}
    onRevokeKey={payload => applyCustomer(token => onboardingApi.revokeKey(token, payload))} />;
}
