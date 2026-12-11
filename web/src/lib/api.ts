import { ApiError } from './errors.ts';
import { itemReceiptBody } from './receipts.ts';
import type {
  AcknowledgeStockAlertRequest,
  AcknowledgeTagAlertRequest,
  ActivateOnboardingRequest,
  ApiErrorBody,
  ApproveCatalogImportRequest,
  CatalogImportDetail,
  CatalogImportListResponse,
  ChangeCustomerPasswordRequest,
  CreateCatalogImportRequest,
  CreateDirectoryStaff,
  CreateInboundReceiptRequest,
  CreateInventoryCountRequest,
  CreateOnboardingCustomerRequest,
  CreateOutboundReceiptRequest,
  CreatePrintJobRequest,
  CreateTransferReceiptRequest,
  CustomerDevice,
  ConnectorSetup,
  DevicePairing,
  DirectoryStaff,
  DirectoryWarehouse,
  InventoryCountDetail,
  InventoryDiscrepancyReportResponse,
  IssueOnboardingKeyRequest,
  LoginRequest,
  LoginResponse,
  MeResponse,
  OnboardingCustomer,
  OnboardingKeyDetails,
  OnboardingKeyRequest,
  OnboardingLoginResponse,
  PackingCheckResult,
  PostInventoryCountRequest,
  PostReceiptRequest,
  PrintJob,
  PrintTargetsResponse,
  ReceiptDetail,
  ReceiptScanResult,
  RecordInventoryObservationsRequest,
  RejectPrintJobRequest,
  ScanHistoryListResponse,
  ScanHistoryReport,
  ScanReceiptBarcodeRequest,
  SetStockAlertRuleRequest,
  StockAlert,
  StockAlertsResponse,
  StockByItemReportResponse,
  StockMovementReportResponse,
  StockTransactionReportResponse,
  TagAlert,
  TagAlertsFilters,
  TagAlertsResponse,
  UpdateDirectoryAssignments,
  VerifyPrintJobRequest,
  WarehousesResponse,
  WarehouseStockResponse,
  WarehouseStockPage,
} from './types';

const PROXY_BASE = '/api/backend';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

interface RequestOptions {
  method?: 'GET' | 'POST';
  token?: string | null;
  body?: unknown;
  signal?: AbortSignal;
  onUnauthorized?: () => void;
  isLoginRequest?: boolean;
}

interface SkuReportOptions extends Pick<RequestOptions, 'signal' | 'onUnauthorized'> {
  sku?: string;
}

interface StockReportOptions extends SkuReportOptions {
  fromDate?: string;
  toDate?: string;
}

interface InventoryDiscrepancyReportOptions extends Pick<RequestOptions, 'signal' | 'onUnauthorized'> {
  countId?: string;
}

type ReadOptions = Pick<RequestOptions, 'signal' | 'onUnauthorized'>;
type TagAlertsOptions = TagAlertsFilters & ReadOptions;

async function parseErrorBody(response: Response): Promise<ApiErrorBody> {
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      const parsed = (await response.json()) as Partial<ApiErrorBody>;
      if (typeof parsed?.code === 'string') {
        return { code: parsed.code, details: parsed.details };
      }
    } catch {
      // Ignore invalid JSON error payload.
    }
  }
  return { code: `HTTP_${response.status}` };
}

async function request(path: string, options: RequestOptions, accept: string): Promise<Response> {
  const { method = 'GET', token, body, signal, onUnauthorized, isLoginRequest = false } = options;
  const headers: Record<string, string> = {
    Accept: accept,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await fetch(`${PROXY_BASE}${path}`, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      cache: 'no-store',
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError({ status: 0, code: 'NETWORK_ERROR', isNetworkError: true });
  }

  if (!response.ok) {
    const errorBody = await parseErrorBody(response);
    if (response.status === 401 && !isLoginRequest) {
      onUnauthorized?.();
    }
    throw new ApiError({
      status: response.status,
      code: errorBody.code,
      details: errorBody.details,
      isNetworkError: errorBody.code === 'BACKEND_UNREACHABLE',
    });
  }

  return response;
}

async function requestJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await request(path, options, 'application/json');
  return (await response.json()) as T;
}

function parseFilenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = /filename="([^"]+)"/i.exec(header);
  return match?.[1] || fallback;
}

async function requestCsv(path: string, options: RequestOptions, fallbackFilename: string) {
  const response = await request(path, options, 'text/csv, application/json');
  return {
    csv: await response.text(),
    filename: parseFilenameFromDisposition(response.headers.get('content-disposition'), fallbackFilename),
  };
}

function stockReportPath(
  warehouseId: string,
  report: 'stock-movements' | 'stock-transactions' | 'stock-by-item',
  { sku, fromDate, toDate }: StockReportOptions,
  exportCsv = false,
): string {
  const suffix = exportCsv ? '/export' : '';
  const filters = new URLSearchParams();
  if (sku !== undefined) filters.set('sku', sku);
  if (fromDate !== undefined) filters.set('fromDate', fromDate);
  if (toDate !== undefined) filters.set('toDate', toDate);
  const query = filters.size ? `?${filters}` : '';
  return `/warehouses/${encodeURIComponent(warehouseId)}/reports/${report}${suffix}${query}`;
}

function inventoryDiscrepancyReportPath(warehouseId: string, countId?: string, exportCsv = false): string {
  const suffix = exportCsv ? '/export' : '';
  const query = countId === undefined ? '' : `?${new URLSearchParams({ countId })}`;
  return `/warehouses/${encodeURIComponent(warehouseId)}/reports/inventory-discrepancies${suffix}${query}`;
}

function scanHistoryPath(warehouseId: string, sessionId?: string): string {
  const path = `/warehouses/${encodeURIComponent(warehouseId)}/reports/scan-history`;
  return sessionId === undefined ? path : `${path}/${encodeURIComponent(sessionId)}`;
}

function receiptPath(id: string): string {
  return `/receipts/${encodeURIComponent(id)}`;
}

function inventoryCountPath(id: string): string {
  return `/inventory-counts/${encodeURIComponent(id)}`;
}

function printJobPath(id: string): string {
  return `/print-jobs/${encodeURIComponent(id)}`;
}

function tagAlertsPath(
  warehouseId: string,
  { status, fromDate, toDate, page, limit }: TagAlertsFilters & { page?: number; limit?: number },
  exportCsv = false,
): string {
  const params = new URLSearchParams();
  if (status !== undefined) params.set('status', status);
  if (fromDate !== undefined) params.set('fromDate', fromDate);
  if (toDate !== undefined) params.set('toDate', toDate);
  if (!exportCsv && page !== undefined) params.set('page', String(page));
  if (!exportCsv && limit !== undefined) params.set('limit', String(limit));
  const suffix = exportCsv ? '/export' : '';
  return `/v1/warehouses/${encodeURIComponent(warehouseId)}/reports/tag-alerts${suffix}${params.size ? '?' + params : ''}`;
}

export const onboardingApi = {
  login(body: LoginRequest, signal?: AbortSignal) {
    return requestJson<OnboardingLoginResponse>('/onboarding/auth/login', { method: 'POST', body, signal });
  },

  logout(token: string) {
    return requestJson<{ status: 'logged-out' }>('/onboarding/auth/logout', { method: 'POST', token });
  },

  listCustomers(token: string, options: ReadOptions = {}) {
    return requestJson<{ customers: OnboardingCustomer[] }>('/onboarding/customers', { ...options, token });
  },

  createCustomer(token: string, body: CreateOnboardingCustomerRequest, options: ReadOptions = {}) {
    return requestJson<OnboardingCustomer>('/onboarding/customers', { ...options, method: 'POST', token, body });
  },

  issueKey(token: string, body: IssueOnboardingKeyRequest, options: ReadOptions = {}) {
    return requestJson<OnboardingCustomer & { key: string }>('/onboarding/keys/issue', { ...options, method: 'POST', token, body });
  },

  revokeKey(token: string, body: OnboardingKeyRequest, options: ReadOptions = {}) {
    return requestJson<OnboardingCustomer>('/onboarding/keys/revoke', { ...options, method: 'POST', token, body });
  },

  viewKey(token: string, customerId: string, options: ReadOptions = {}) {
    return requestJson<OnboardingKeyDetails>('/onboarding/keys/view', { ...options, method: 'POST', token, body: { customerId } });
  },

  activate(body: ActivateOnboardingRequest, signal?: AbortSignal) {
    return requestJson<{ status: 'active' }>('/onboarding/activate', { method: 'POST', body, signal });
  },

  changePassword(body: ChangeCustomerPasswordRequest) {
    return requestJson<{ status: 'password-changed' }>('/onboarding/change-password', { method: 'POST', body });
  },

  listCustomerDevices(token: string, options: ReadOptions = {}) {
    return requestJson<{ devices: CustomerDevice[]; canClaimKit?: boolean; canEnrollAtSite?: boolean }>('/customer-devices', { ...options, token });
  },

  issueSiteEnrollment(token: string, body: { kind: import('./types').SiteDeviceKind; warehouseId?: string }, options: ReadOptions = {}) {
    return requestJson<import('./types').SiteDeviceEnrollment>('/customer-devices/enrollment', { ...options, token, method: 'POST', body });
  },

  claimDeviceKit(token: string, body: { code: string; warehouseId: string }, options: ReadOptions = {}) {
    return requestJson<{ devices: CustomerDevice[]; connector: ConnectorSetup }>('/customer-devices/claim-kit', {
      ...options, token, method: 'POST', body,
    });
  },

  activateCustomerDevice(token: string, deviceId: string, options: ReadOptions = {}) {
    return requestJson<CustomerDevice>('/customer-devices/activate', {
      ...options, method: 'POST', token, body: { deviceId },
    });
  },

  issueDevicePairing(token: string, deviceId: string, options: ReadOptions = {}) {
    return requestJson<DevicePairing>('/customer-devices/pairing', {
      ...options, method: 'POST', token, body: { deviceId },
    });
  },

  revokeDevicePairing(token: string, deviceId: string, options: ReadOptions = {}) {
    return requestJson<{ status: 'available' }>('/customer-devices/revoke', {
      ...options, method: 'POST', token, body: { deviceId },
    });
  },
};

export const customerDirectoryApi = {
  list(token: string, options: ReadOptions = {}) {
    return requestJson<{ warehouses: DirectoryWarehouse[]; staff: DirectoryStaff[] }>('/customer-directory', { ...options, token });
  },

  createWarehouse(token: string, body: DirectoryWarehouse, options: ReadOptions = {}) {
    return requestJson<DirectoryWarehouse>('/customer-warehouses', { ...options, token, method: 'POST', body });
  },

  createStaff(token: string, body: CreateDirectoryStaff, options: ReadOptions = {}) {
    return requestJson<DirectoryStaff>('/customer-staff', { ...options, token, method: 'POST', body });
  },

  updateAssignments(token: string, body: UpdateDirectoryAssignments, options: ReadOptions = {}) {
    return requestJson<DirectoryStaff>('/customer-staff/assignments', { ...options, token, method: 'POST', body });
  },
};

export const htmartApi = {
  login(payload: LoginRequest): Promise<LoginResponse> {
    return requestJson<LoginResponse>('/auth/login', {
      method: 'POST',
      body: payload,
      isLoginRequest: true,
    });
  },

  logout(token: string): Promise<{ status: string }> {
    return requestJson<{ status: string }>('/auth/logout', {
      method: 'POST',
      token,
      body: {},
    });
  },

  getMe(token: string, signal?: AbortSignal, onUnauthorized?: () => void): Promise<MeResponse> {
    return requestJson<MeResponse>('/auth/me', {
      token,
      signal,
      onUnauthorized,
    });
  },

  getWarehouses(
    token: string,
    signal?: AbortSignal,
    onUnauthorized?: () => void,
  ): Promise<WarehousesResponse> {
    return requestJson<WarehousesResponse>('/warehouses', {
      token,
      signal,
      onUnauthorized,
    });
  },

  listCatalogImports(
    token: string,
    warehouseId: string,
    signal?: AbortSignal,
    onUnauthorized?: () => void,
  ): Promise<CatalogImportListResponse> {
    return requestJson<CatalogImportListResponse>(
      `/warehouses/${encodeURIComponent(warehouseId)}/catalog-imports`,
      { token, signal, onUnauthorized },
    );
  },

  createCatalogImport(
    token: string,
    payload: CreateCatalogImportRequest,
    onUnauthorized?: () => void,
  ): Promise<CatalogImportDetail> {
    return requestJson<CatalogImportDetail>('/catalog-imports', {
      method: 'POST',
      token,
      body: payload,
      onUnauthorized,
    });
  },

  getCatalogImport(
    token: string,
    id: string,
    signal?: AbortSignal,
    onUnauthorized?: () => void,
  ): Promise<CatalogImportDetail> {
    return requestJson<CatalogImportDetail>(`/catalog-imports/${encodeURIComponent(id)}`, {
      token,
      signal,
      onUnauthorized,
    });
  },

  approveCatalogImport(
    token: string,
    id: string,
    payload: ApproveCatalogImportRequest,
    onUnauthorized?: () => void,
  ): Promise<CatalogImportDetail> {
    return requestJson<CatalogImportDetail>(
      `/catalog-imports/${encodeURIComponent(id)}/approve`,
      {
        method: 'POST',
        token,
        body: payload,
        onUnauthorized,
      },
    );
  },

  exportCatalogImportCsv(
    token: string,
    id: string,
    onUnauthorized?: () => void,
  ): Promise<{ csv: string; filename: string }> {
    return requestCsv(
      `/catalog-imports/${encodeURIComponent(id)}/export`,
      { token, onUnauthorized },
      `catalog-${id}.csv`,
    );
  },

  createInboundReceipt(
    token: string,
    payload: CreateInboundReceiptRequest,
    onUnauthorized?: () => void,
  ): Promise<ReceiptDetail> {
    return requestJson<ReceiptDetail>('/receipts', {
      method: 'POST', token, body: payload, onUnauthorized,
    });
  },

  createOutboundReceipt(
    token: string,
    payload: CreateOutboundReceiptRequest,
    onUnauthorized?: () => void,
  ): Promise<ReceiptDetail> {
    return requestJson<ReceiptDetail>('/receipts', {
      method: 'POST',
      token,
      body: itemReceiptBody({ ...payload, type: 'outbound' }),
      onUnauthorized,
    });
  },

  createTransferReceipt(
    token: string,
    payload: CreateTransferReceiptRequest,
    onUnauthorized?: () => void,
  ): Promise<ReceiptDetail> {
    return requestJson<ReceiptDetail>('/receipts', {
      method: 'POST',
      token,
      body: itemReceiptBody({ ...payload, type: 'transfer' }),
      onUnauthorized,
    });
  },

  getReceipt(token: string, id: string, signal?: AbortSignal, onUnauthorized?: () => void): Promise<ReceiptDetail> {
    return requestJson<ReceiptDetail>(receiptPath(id), { token, signal, onUnauthorized });
  },

  issueReceiptWork(token: string, id: string, onUnauthorized?: () => void) {
    return requestJson<{ code: string; expiresAt: string }>(`${receiptPath(id)}/receipt-work`, {
      method: 'POST', token, body: {}, onUnauthorized,
    });
  },

  checkPacking(token: string, id: string, epcs: string[], options?: ReadOptions): Promise<PackingCheckResult> {
    return requestJson<PackingCheckResult>(
      `${receiptPath(id)}/packing-check`,
      { method: 'POST', token, body: { epcs }, ...options },
    );
  },

  scanReceiptBarcode(
    token: string,
    id: string,
    payload: ScanReceiptBarcodeRequest,
    onUnauthorized?: () => void,
  ): Promise<ReceiptScanResult> {
    return requestJson<ReceiptScanResult>(`${receiptPath(id)}/scans`, {
      method: 'POST', token, body: payload, onUnauthorized,
    });
  },

  submitReceipt(token: string, id: string, onUnauthorized?: () => void): Promise<ReceiptDetail> {
    return requestJson<ReceiptDetail>(`${receiptPath(id)}/submit`, {
      method: 'POST', token, onUnauthorized,
    });
  },

  postReceipt(
    token: string,
    id: string,
    payload: PostReceiptRequest,
    onUnauthorized?: () => void,
  ): Promise<ReceiptDetail> {
    return requestJson<ReceiptDetail>(`${receiptPath(id)}/post`, {
      method: 'POST', token, body: payload, onUnauthorized,
    });
  },

  createInventoryCount(
    token: string,
    payload: CreateInventoryCountRequest,
    onUnauthorized?: () => void,
  ): Promise<InventoryCountDetail> {
    return requestJson<InventoryCountDetail>('/inventory-counts', {
      method: 'POST', token, body: payload, onUnauthorized,
    });
  },

  getInventoryCount(
    token: string,
    id: string,
    signal?: AbortSignal,
    onUnauthorized?: () => void,
  ): Promise<InventoryCountDetail> {
    return requestJson<InventoryCountDetail>(inventoryCountPath(id), { token, signal, onUnauthorized });
  },

  recordInventoryObservations(
    token: string,
    id: string,
    payload: RecordInventoryObservationsRequest,
    onUnauthorized?: () => void,
  ): Promise<InventoryCountDetail> {
    return requestJson<InventoryCountDetail>(`${inventoryCountPath(id)}/observations`, {
      method: 'POST', token, body: payload, onUnauthorized,
    });
  },

  postInventoryCount(
    token: string,
    id: string,
    payload: PostInventoryCountRequest,
    onUnauthorized?: () => void,
  ): Promise<InventoryCountDetail> {
    return requestJson<InventoryCountDetail>(`${inventoryCountPath(id)}/post`, {
      method: 'POST', token, body: payload, onUnauthorized,
    });
  },

  getWarehouseStock(
    token: string,
    warehouseId: string,
    signal?: AbortSignal,
    onUnauthorized?: () => void,
  ): Promise<WarehouseStockResponse> {
    return requestJson<WarehouseStockResponse>(
      `/warehouses/${encodeURIComponent(warehouseId)}/stock`,
      { token, signal, onUnauthorized },
    );
  },

  getWarehouseStockPage(token: string, warehouseId: string, filters: {
    limit: number; balancePage: number; movementPage: number; sku: string; ref: string;
  }, options: Pick<RequestOptions, 'signal' | 'onUnauthorized'> = {}): Promise<WarehouseStockPage> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) params.set(key, String(value));
    return requestJson(`/warehouses/${encodeURIComponent(warehouseId)}/stock?${params}`, { ...options, token });
  },

  listStockAlerts(
    token: string,
    warehouseId: string,
    options: Pick<RequestOptions, 'signal' | 'onUnauthorized'> = {},
  ): Promise<StockAlertsResponse> {
    return requestJson(`/warehouses/${encodeURIComponent(warehouseId)}/stock-alerts`, { ...options, token });
  },

  listPrintTargets(token: string, warehouseId: string, options: ReadOptions = {}): Promise<PrintTargetsResponse> {
    return requestJson(`/warehouses/${encodeURIComponent(warehouseId)}/print-targets`, { ...options, token });
  },

  createPrintJob(token: string, body: CreatePrintJobRequest, options: ReadOptions = {}): Promise<PrintJob> {
    return requestJson('/print-jobs', { ...options, token, method: 'POST', body });
  },

  getPrintJob(token: string, id: string, options: ReadOptions = {}): Promise<PrintJob> {
    return requestJson(printJobPath(id), { ...options, token });
  },

  verifyPrintJob(token: string, id: string, body: VerifyPrintJobRequest, options: ReadOptions = {}): Promise<PrintJob> {
    return requestJson(printJobPath(id) + '/verify', { ...options, token, method: 'POST', body });
  },

  rejectPrintJob(token: string, id: string, body: RejectPrintJobRequest, options: ReadOptions = {}): Promise<PrintJob> {
    return requestJson(printJobPath(id) + '/reject', { ...options, token, method: 'POST', body });
  },

  listTagAlerts(
    token: string,
    warehouseId: string,
    { signal, onUnauthorized, ...filters }: TagAlertsOptions & { page?: number; limit?: number } = {},
  ): Promise<TagAlertsResponse> {
    return requestJson(tagAlertsPath(warehouseId, filters), { token, signal, onUnauthorized });
  },

  exportTagAlertsCsv(
    token: string,
    warehouseId: string,
    { signal, onUnauthorized, ...filters }: TagAlertsOptions = {},
  ): Promise<{ csv: string; filename: string }> {
    return requestCsv(tagAlertsPath(warehouseId, filters, true), { token, signal, onUnauthorized },
      `tag-alerts-${warehouseId}.csv`);
  },

  acknowledgeTagAlert(
    token: string,
    warehouseId: string,
    body: AcknowledgeTagAlertRequest,
    options: ReadOptions = {},
  ): Promise<TagAlert> {
    return requestJson(`/v1/warehouses/${encodeURIComponent(warehouseId)}/tag-alerts/acknowledge`, {
      ...options, token, method: 'POST', body,
    });
  },

  setStockAlertRule(
    token: string,
    warehouseId: string,
    body: SetStockAlertRuleRequest,
    options: Pick<RequestOptions, 'signal' | 'onUnauthorized'> = {},
  ): Promise<{ warehouseId: string; sku: string; threshold: number }> {
    return requestJson(`/warehouses/${encodeURIComponent(warehouseId)}/stock-alerts/rules`, {
      ...options, token, method: 'POST', body,
    });
  },

  acknowledgeStockAlert(
    token: string,
    warehouseId: string,
    body: AcknowledgeStockAlertRequest,
    options: Pick<RequestOptions, 'signal' | 'onUnauthorized'> = {},
  ): Promise<StockAlert> {
    return requestJson(`/warehouses/${encodeURIComponent(warehouseId)}/stock-alerts/acknowledge`, {
      ...options, token, method: 'POST', body,
    });
  },

  getStockMovementReport(
    token: string,
    warehouseId: string,
    { signal, onUnauthorized, ...filters }: StockReportOptions = {},
  ): Promise<StockMovementReportResponse> {
    return requestJson<StockMovementReportResponse>(stockReportPath(warehouseId, 'stock-movements', filters), {
      token, signal, onUnauthorized,
    });
  },

  exportStockMovementReportCsv(
    token: string,
    warehouseId: string,
    { signal, onUnauthorized, ...filters }: StockReportOptions = {},
  ): Promise<{ csv: string; filename: string }> {
    return requestCsv(
      stockReportPath(warehouseId, 'stock-movements', filters, true),
      { token, signal, onUnauthorized },
      `stock-movements-${warehouseId}.csv`,
    );
  },

  getStockTransactionReport(
    token: string,
    warehouseId: string,
    { signal, onUnauthorized, ...filters }: StockReportOptions = {},
  ): Promise<StockTransactionReportResponse> {
    return requestJson<StockTransactionReportResponse>(stockReportPath(warehouseId, 'stock-transactions', filters), {
      token, signal, onUnauthorized,
    });
  },

  exportStockTransactionReportCsv(
    token: string,
    warehouseId: string,
    { signal, onUnauthorized, ...filters }: StockReportOptions = {},
  ): Promise<{ csv: string; filename: string }> {
    return requestCsv(
      stockReportPath(warehouseId, 'stock-transactions', filters, true),
      { token, signal, onUnauthorized },
      `stock-transactions-${warehouseId}.csv`,
    );
  },

  getStockByItemReport(
    token: string,
    warehouseId: string,
    { sku, signal, onUnauthorized }: SkuReportOptions = {},
  ): Promise<StockByItemReportResponse> {
    return requestJson<StockByItemReportResponse>(stockReportPath(warehouseId, 'stock-by-item', { sku }), {
      token, signal, onUnauthorized,
    });
  },

  exportStockByItemReportCsv(
    token: string,
    warehouseId: string,
    { sku, signal, onUnauthorized }: SkuReportOptions = {},
  ): Promise<{ csv: string; filename: string }> {
    return requestCsv(
      stockReportPath(warehouseId, 'stock-by-item', { sku }, true),
      { token, signal, onUnauthorized },
      `stock-by-item-${warehouseId}.csv`,
    );
  },

  getInventoryDiscrepancyReport(
    token: string,
    warehouseId: string,
    { countId, signal, onUnauthorized }: InventoryDiscrepancyReportOptions = {},
  ): Promise<InventoryDiscrepancyReportResponse> {
    return requestJson<InventoryDiscrepancyReportResponse>(inventoryDiscrepancyReportPath(warehouseId, countId), {
      token, signal, onUnauthorized,
    });
  },

  exportInventoryDiscrepancyReportCsv(
    token: string,
    warehouseId: string,
    { countId, signal, onUnauthorized }: InventoryDiscrepancyReportOptions = {},
  ): Promise<{ csv: string; filename: string }> {
    return requestCsv(
      inventoryDiscrepancyReportPath(warehouseId, countId, true),
      { token, signal, onUnauthorized },
      `inventory-discrepancies-${warehouseId}.csv`,
    );
  },

  listScanHistory(
    token: string,
    warehouseId: string,
    options: Pick<RequestOptions, 'signal' | 'onUnauthorized'> = {},
  ): Promise<ScanHistoryListResponse> {
    return requestJson<ScanHistoryListResponse>(scanHistoryPath(warehouseId), { ...options, token });
  },

  getScanHistoryReport(
    token: string,
    warehouseId: string,
    sessionId: string,
    options: Pick<RequestOptions, 'signal' | 'onUnauthorized'> = {},
  ): Promise<ScanHistoryReport> {
    return requestJson<ScanHistoryReport>(scanHistoryPath(warehouseId, sessionId), { ...options, token });
  },

  async exportScanHistoryXlsx(
    token: string,
    warehouseId: string,
    sessionId: string,
    options: Pick<RequestOptions, 'signal' | 'onUnauthorized'> = {},
  ): Promise<{ workbook: Blob; filename: string }> {
    const response = await request(`${scanHistoryPath(warehouseId, sessionId)}/export`, { ...options, token }, `${XLSX_MIME}, application/json`);
    return {
      workbook: await response.blob(),
      filename: parseFilenameFromDisposition(response.headers.get('content-disposition'), `scan-history-${warehouseId}-${sessionId}.xlsx`),
    };
  },
};
