export type AccountRole = 'admin' | 'manager' | 'operator' | 'viewer';
export type WarehouseStaffRole = Exclude<AccountRole, 'admin'>;

export interface WarehouseAssignment {
  warehouseId: string;
  role: WarehouseStaffRole;
}

export interface DirectoryWarehouse {
  id: string;
  name: string;
}

export interface DirectoryStaff {
  id: string;
  name: string;
  assignments: WarehouseAssignment[];
  version: number;
}

export type CreateDirectoryStaff = Omit<DirectoryStaff, 'version'> & { password: string };
export type UpdateDirectoryAssignments = Pick<DirectoryStaff, 'id' | 'version' | 'assignments'>;

export interface AccountSummary {
  id: string;
  role: AccountRole;
  warehouseIds: string[];
}

export interface LoginRequest {
  id: string;
  password: string;
}

export interface ChangeCustomerPasswordRequest {
  id: string;
  currentPassword: string;
  newPassword: string;
}

export interface LoginResponse {
  token: string;
  expiresAt: string;
  account: AccountSummary;
}

export type OnboardingLoginResponse = Pick<LoginResponse, 'token' | 'expiresAt'> & {
  account: { id: string; role: 'htmart-manager' };
};

export type OnboardingCustomerStatus = 'preparing' | 'awaiting-key' | 'awaiting-activation' | 'key-expired' | 'active' | 'access-expired';

export interface CreateOnboardingCustomerRequest {
  id: string;
  name: string;
  adminId: string;
}

export interface OnboardingCustomer extends CreateOnboardingCustomerRequest {
  status: OnboardingCustomerStatus;
  keyVersion: number;
  keyExpiresAt: string | null;
  activatedAt: string | null;
  accessExpiresAt: string | null;
}

export interface OnboardingKeyRequest {
  customerId: string;
  keyVersion: number;
}

export interface OnboardingKeyDetails {
  customer: OnboardingCustomer;
  key: string | null;
  keyStatus: 'available' | 'none' | 'expired' | 'unavailable';
}

export interface IssueOnboardingKeyRequest extends OnboardingKeyRequest {
  expiresAt: string;
}

interface CustomerDeviceSummary {
  id: string;
  warehouseId: string;
  model: string;
  lastSeenAt: string | null;
}

export type CustomerDevice = CustomerDeviceSummary & (
  | { kind: 'printer'; printerId: string; status: 'available' | 'waiting-for-connector' | 'connector-online' }
  | { kind: 'tc22r' | 'fx9600'; pairing?: 'qr'; hardwareId?: string; status: 'available' | 'awaiting-pairing' | 'waiting-for-device' | 'device-online' | 'registered' }
);

export type SiteDeviceKind = 'printer' | 'tc22r' | 'fx9600';

export type SiteDeviceEnrollment =
  | ({ kind: 'tc22r' } & DevicePairing)
  | { kind: 'printer' | 'fx9600'; warehouseId: string; code: string; expiresAt: string };

export interface ConnectorSetup {
  warehouseId: string;
  printerId: string;
  token: string;
  transport: { type: 'usb' };
}

export interface DevicePairing {
  deviceId: string;
  warehouseId: string;
  warehouseName: string;
  code: string;
  expiresAt: string;
}

export interface ActivateOnboardingRequest {
  customerId: string;
  adminId: string;
  key: string;
  password: string;
  renewal?: boolean;
}

export interface UserCapabilities {
  canImportCatalog: boolean;
  canApproveCatalogImport: boolean;
  canActivateDevices?: boolean;
  canManageDirectory?: boolean;
}

export interface MeResponse {
  id: string;
  role: AccountRole;
  warehouseIds: string[];
  capabilities: UserCapabilities;
  warehouseRoles?: Partial<Record<string, WarehouseStaffRole>>;
}

export interface Warehouse {
  id: string;
}

export interface WarehousesResponse {
  warehouses: Warehouse[];
}

export interface PrintTarget {
  warehouseId: string;
  printerId: string;
  templateId: string;
}

export interface PrintTargetsResponse {
  printers: PrintTarget[];
}

interface PrintJobFields extends PrintTarget {
  id: string;
  sku: string;
  itemId: string;
  barcode: string;
  expectedEpc: string;
}

interface PrintReplacementFields {
  replacesJobId: string;
  reason: string;
  oldLabelDisposition: 'not_printed' | 'quarantined';
}

export type CreatePrintJobRequest = PrintJobFields & (
  | PrintReplacementFields
  | { replacesJobId?: never; reason?: never; oldLabelDisposition?: never }
);

export interface VerifyPrintJobRequest {
  requestId: string;
  deviceId: 'TC22R';
  decoder: 'CODE128';
  barcode: string;
  epcs: string[];
}

export interface RejectPrintJobRequest {
  requestId: string;
  reason: string;
}

export type PrintJobStatus =
  | 'queued' | 'dispatching' | 'sending' | 'awaiting_readback' | 'needs_check'
  | 'not_sent' | 'voided' | 'rejected' | 'assigned';

export interface PrintJob extends Omit<PrintJobFields, 'warehouseId'>, Partial<PrintReplacementFields> {
  warehouseId?: string;
  status: PrintJobStatus;
  replacedByJobId?: string;
  readback?: VerifyPrintJobRequest;
  rejection?: RejectPrintJobRequest;
}

export type TagAlertStatus = 'open' | 'acknowledged';
export type TagAlertReason = 'unknownTag' | 'tagPendingVerification' | 'tagReplaced' | 'tagWrongWarehouse';

export interface TagAlert {
  id: string;
  source: 'simulation';
  kind: 'tag';
  decision: 'alert';
  status: TagAlertStatus;
  reason: TagAlertReason;
  evidence: {
    warehouseId: string;
    pointId: string;
    readerId: string;
    zoneId: string;
    eventId: string;
    epc: string;
    direction: 'entry' | 'exit' | 'unknown';
    at: string;
    itemId: string | null;
    sku: string | null;
    tagStatus: string | null;
    itemWarehouseId: string | null;
    pos: null;
  };
  history: (
    | { type: 'opened'; at: string }
    | { type: 'acknowledged'; at: string; actorId: string; note: string }
  )[];
}

export interface TagAlertsFilters {
  status?: TagAlertStatus;
  fromDate?: string;
  toDate?: string;
}

export interface TagAlertsResponse {
  warehouseId: string;
  page: number;
  limit: number;
  total: number;
  rows: TagAlert[];
}

export interface AcknowledgeTagAlertRequest {
  pointId: string;
  alertId: string;
  requestId: string;
  note: string;
}

export type CatalogImportStatus = 'preview' | 'approved';

export interface CatalogImportSummary {
  id: string;
  status: CatalogImportStatus;
  rowCount: number;
  errorCount: number;
  approvedCount: number;
}

export interface CatalogImportListResponse {
  imports: CatalogImportSummary[];
}

export interface CatalogRowValues {
  type: string;
  sku: string;
  barcode: string;
  itemId: string;
  epc: string;
  quantity: string;
  name: string;
  unit: string;
  group: string;
}

export interface CatalogRowError {
  code: string;
  details?: Record<string, unknown>;
}

export interface CatalogSkuMetadata {
  revision: number;
  name: string | null;
  unit: string | null;
  group: string | null;
}

export type CatalogChange =
  | { type: 'sku-update'; line: number; sku: string; before: CatalogSkuMetadata; after: CatalogSkuMetadata }
  | { type: 'barcode'; line: number; sku: string; barcode: string };

export interface CatalogImportRow {
  line: number;
  values?: CatalogRowValues;
  error?: CatalogRowError;
  previous?: CatalogSkuMetadata;
}

export interface CatalogImportApproval {
  requestId: string;
  actorId: string;
  at: string;
  lines: number[];
  catalogChanges?: CatalogChange[];
}

export interface CatalogImportDetail {
  id: string;
  warehouseId: string;
  status: CatalogImportStatus;
  rows: CatalogImportRow[];
  approval?: CatalogImportApproval;
  formatVersion?: 2;
}

export interface CreateCatalogImportRequest {
  id: string;
  warehouseId: string;
  csv: string;
  formatVersion?: 1 | 2;
}

export interface ApproveCatalogImportRequest {
  requestId: string;
  lines: number[];
}

export interface ApprovalConflictItem {
  line: number;
  code: string;
  details?: Record<string, unknown>;
}

export type ReceiptStatus = 'draft' | 'pending' | 'posted' | 'cancelled' | 'reversed';

export interface ReceiptScanResult {
  sku: string;
  expected: number;
  scanned: number;
}

export interface ReceiptLine extends ReceiptScanResult {
  itemIds?: string[];
  missingItems?: { id: string; sku: string; barcode: string; epc: string }[];
}

export interface ReceiptDetail {
  id: string;
  warehouseId: string;
  type?: 'outbound' | 'transfer';
  destinationWarehouseId?: string;
  status: ReceiptStatus;
  lines: ReceiptLine[];
  scanSessionIds?: string[];
  correction?: { requestId: string; reason: string; actorId: string; at: string };
}

export interface PackingCheckResult {
  receiptId: string;
  warehouseId: string;
  readCount: number;
  lines: { sku: string; expected: number; matched: number; missingItemIds: string[] }[];
  unexpectedEpcs: string[];
  ready: boolean;
}

export interface CreateInboundReceiptRequest {
  id: string;
  warehouseId: string;
  lines: { sku: string; quantity: number; itemIds?: string[] }[];
}

interface CreateItemReceiptRequest {
  id: string;
  warehouseId: string;
  lines: ({ sku: string; itemIds: string[]; quantity?: never } | { sku: string; quantity: number; itemIds?: never })[];
}

export type CreateOutboundReceiptRequest = CreateItemReceiptRequest;

export interface CreateTransferReceiptRequest extends CreateItemReceiptRequest {
  destinationWarehouseId: string;
}

export interface PostReceiptRequest {
  requestId: string;
}

export interface ScanReceiptBarcodeRequest {
  requestId: string;
  barcode: string;
}

export interface CreateInventoryCountRequest {
  id: string;
  warehouseId: string;
}

export interface RecordInventoryObservationsRequest {
  requestId: string;
  barcodes?: string[];
  epcs?: string[];
}

export interface PostInventoryCountRequest {
  requestId: string;
  reason: string;
  adjustItemIds: string[];
}

export interface InventoryCountDetail extends CreateInventoryCountRequest {
  status: 'open' | 'posted';
  expectedCount: number;
  observedCount: number;
  matched: string[];
  missing: string[];
  extra: string[];
  misplaced: { itemId: string; warehouseId: string }[];
  unknown: { barcodes: string[]; epcs: string[] };
  approval?: {
    requestId: string;
    reason: string;
    actorId: string;
    at: string;
    adjustments: { itemId: string; fromWarehouseId: string | null; toWarehouseId: string | null }[];
  };
}

type InventoryDiscrepancyAdjustment = Omit<NonNullable<InventoryCountDetail['approval']>['adjustments'][number], 'itemId'>;

export type InventoryDiscrepancyRow =
  | { type: 'missing' | 'extra'; itemId: string; adjustment?: InventoryDiscrepancyAdjustment }
  | { type: 'misplaced'; itemId: string; otherWarehouseId: string; adjustment?: InventoryDiscrepancyAdjustment }
  | { type: 'unknownBarcode' | 'unknownEpc'; code: string };

export interface InventoryDiscrepancyReportSession extends Pick<InventoryCountDetail, 'status' | 'expectedCount' | 'observedCount'> {
  countId: string;
  postedAt?: string;
  matchedCount: number;
  rows: InventoryDiscrepancyRow[];
}

export interface InventoryDiscrepancyReportResponse {
  warehouseId: string;
  sessions: InventoryDiscrepancyReportSession[];
}

export interface ScanHistorySession {
  warehouseId: string;
  sessionId: string;
  deviceId: string;
  totalReads: number;
  epcCount: number;
}

export interface ScanHistoryRow {
  epc: string;
  itemId: string | null;
  sku: string | null;
  productName: string | null;
  status: 'matched' | 'unexpected';
  readCount: number;
}

export interface ScanHistoryReport extends ScanHistorySession {
  rows: ScanHistoryRow[];
}

export interface ScanHistoryListResponse {
  warehouseId: string;
  sessions: ScanHistorySession[];
}

export interface StockBalance {
  sku: string;
  quantity: number;
}

export interface StockMovement {
  sku: string;
  quantity: number;
  catalogImportId?: string;
  receiptId?: string;
  inventoryCountId?: string;
  itemId?: string;
  reversalRequestId?: string;
}

export interface WarehouseStockResponse {
  balances: StockBalance[];
  movements: StockMovement[];
}

export interface WarehouseStockPage {
  balances: StockBalance[];
  movements: (StockMovement & { entryNo: number })[];
  totals: { skus: number; units: string; movements: number; allMovements: number };
}

export type StockByItemEntry = { itemId: string } & (
  | { tagStatus: 'active'; barcode: string; epc: string }
  | { tagStatus: 'pendingVerification'; barcode: null; epc: null }
);

export interface StockByItemReportRow extends StockBalance {
  trackedQuantity: number;
  untrackedQuantity: number;
  items: StockByItemEntry[];
}

export interface StockByItemReportResponse {
  warehouseId: string;
  rows: StockByItemReportRow[];
}

export interface StockAlertRule {
  sku: string;
  threshold: number;
  quantity: number;
}

export interface StockAlertEvent {
  type: 'opened' | 'acknowledged' | 'recovered' | 'thresholdChanged';
  at: string;
  quantity: number;
  threshold: number;
  actorId?: string;
  note?: string;
}

export interface StockAlert extends StockAlertRule {
  id: string;
  status: 'open' | 'acknowledged' | 'recovered';
  history: StockAlertEvent[];
}

export interface StockAlertsResponse {
  warehouseId: string;
  rules: StockAlertRule[];
  alerts: StockAlert[];
}

export interface SetStockAlertRuleRequest {
  sku: string;
  threshold: number;
  requestId: string;
}

export interface AcknowledgeStockAlertRequest {
  alertId: string;
  requestId: string;
  note: string;
}

export interface StockMovementReportRow {
  sku: string;
  opening: number;
  inbound: number;
  outbound: number;
  transferIn: number;
  transferOut: number;
  adjustment: number;
  closing: number;
}

export interface StockMovementReportResponse {
  warehouseId: string;
  rows: StockMovementReportRow[];
}

export interface StockTransactionReportRow extends StockMovement {
  sequence: number;
  postedAt: string | null;
  type: 'opening' | 'inbound' | 'outbound' | 'transferIn' | 'transferOut' | 'adjustment';
  counterpartyWarehouseId?: string;
}

export interface StockTransactionReportResponse {
  warehouseId: string;
  rows: StockTransactionReportRow[];
}

export interface ApiErrorBody {
  code: string;
  details?: unknown;
}
