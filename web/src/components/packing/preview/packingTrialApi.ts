import { ApiError } from '@/lib/errors';
import type { PackingCheckResult } from '@/lib/types';

export interface PackingConfirmation {
  id: string;
  receiptId: string;
  warehouseId: string;
  actorId: string;
  at: string;
  readAt: string;
  receiptRevision: string;
  matched: number;
}

export interface PackingHandover {
  confirmationId: string;
  actorId: string;
  at: string;
}

export interface PackingTrialStatus {
  receiptId: string;
  warehouseId: string;
  status: 'unchecked' | 'confirmed' | 'stale' | 'handed-over';
  confirmation: PackingConfirmation | null;
  handover: PackingHandover | null;
}

type RequestOptions = { signal?: AbortSignal; onUnauthorized?: () => void };

async function request<T>(
  url: string, token: string,
  options: RequestOptions = {}, body?: Record<string, unknown>,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      cache: 'no-store',
      signal: options.signal,
    });
  } catch {
    options.signal?.throwIfAborted();
    throw new ApiError({ status: 0, code: 'NETWORK_ERROR', isNetworkError: true });
  }
  options.signal?.throwIfAborted();
  if (response.status === 401) options.onUnauthorized?.();
  const data = await response.json();
  if (!response.ok) throw new ApiError({
    status: response.status, code: data.code, isNetworkError: data.code === 'BACKEND_UNREACHABLE',
  });
  return data as T;
}

function createPackingApi(base: string, statusSuffix: string) {
  const path = (receiptId: string, suffix: string) => `${base}/${encodeURIComponent(receiptId)}${suffix}`;
  return {
    get(token: string, receiptId: string, options: RequestOptions) {
      return request<PackingTrialStatus>(path(receiptId, statusSuffix), token, options);
    },
    check(token: string, receiptId: string, warehouseId: string, epcs: string[], options?: RequestOptions) {
      return request<PackingCheckResult & { readId: string | null }>(path(receiptId, '/check'), token, options, { warehouseId, epcs });
    },
    confirm(token: string, receiptId: string, warehouseId: string, readId: string, options: RequestOptions) {
      return request<PackingConfirmation>(path(receiptId, '/confirm'), token, options, { warehouseId, readId });
    },
    handover(token: string, receiptId: string, warehouseId: string, confirmationId: string, options: RequestOptions) {
      return request<PackingHandover>(path(receiptId, '/handover'), token, options, { warehouseId, confirmationId });
    },
  };
}

export const packingTrialApi = createPackingApi('/preview/packing-check/workflow', '/status');
export const packingCloudApi = createPackingApi('/api/backend/internal/packing-trial/receipts', '');
