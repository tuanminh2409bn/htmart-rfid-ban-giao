import { ApiError } from '../../../lib/errors.ts';
import type {
  ActivateOnboardingRequest,
  CreateOnboardingCustomerRequest,
  LoginRequest,
  IssueOnboardingKeyRequest,
  OnboardingCustomer,
  OnboardingKeyRequest,
  OnboardingLoginResponse,
} from '../../../lib/types';

export type PreviewDatasetPreset = 'default' | 'lifecycle' | 'empty';

export type ManagementFaultMode =
  | 'none'
  | 'create-preparing'
  | 'create-interrupted'
  | 'customer-conflict'
  | 'key-state-changed'
  | 'issue-lost-response'
  | 'unauthorized-401'
  | 'forbidden-403';

export type ActivationFaultMode =
  | 'none'
  | 'key-invalid'
  | 'lost-response';

export interface PreviewStoreSnapshot {
  session: OnboardingLoginResponse | null;
  customers: OnboardingCustomer[];
  sessionNotice: string | null;
  forbiddenNotice: string | null;
  managementFault: ManagementFaultMode;
  activationFault: ActivationFaultMode;
  preset: PreviewDatasetPreset;
  /** Thông tin hỗ trợ màn xem trước Kích hoạt (chỉ tồn tại trong bộ nhớ cục bộ của bản xem trước). */
  previewActiveKeyHint: {
    customerId: string;
    adminId: string;
    key: string;
  } | null;
}

const DEFAULT_MANAGER_ID = 'quan-tri-htmart-mau';
const HOUR_MS = 60 * 60 * 1000;
// Fixed baseline timestamps for SSR-safe initial preview presets (no hydration mismatch).
const PRESET_EXPIRED_ISO = '2026-12-07T01:30:00.000Z';
const PRESET_LIFECYCLE_EXPIRES_ISO = '2026-12-08T03:30:00.000Z';
const PRESET_SESSION_EXPIRES_ISO = '2026-12-07T11:30:00.000Z';

function generateMockKey(customerId: string, version: number): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
      ? Array.from(crypto.getRandomValues(new Uint8Array(18)), (byte) =>
          'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'[byte % 64],
        ).join('')
      : `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`.slice(0, 24);
  const tag = `${customerId.replace(/[^a-z0-9]/gi, '').slice(0, 6)}v${version}`;
  return `HTMK_${tag}_${randomPart}`.slice(0, 43).padEnd(43, 'A');
}

function buildPresetCustomers(preset: PreviewDatasetPreset): OnboardingCustomer[] {
  if (preset === 'empty') {
    return [];
  }

  if (preset === 'lifecycle') {
    return [
      {
        id: 'gia-lap-a',
        name: 'Khách giả A',
        adminId: 'quan-tri-a',
        status: 'preparing',
        keyVersion: 0,
        keyExpiresAt: null,
        activatedAt: null,
        accessExpiresAt: null,
      },
      {
        id: 'gia-lap-b',
        name: 'Khách giả B',
        adminId: 'quan-tri-b',
        status: 'awaiting-activation',
        keyVersion: 2,
        keyExpiresAt: PRESET_LIFECYCLE_EXPIRES_ISO,
        activatedAt: null,
        accessExpiresAt: null,
      },
    ];
  }

  return [
    {
      id: 'gia-lap-a',
      name: 'Khách giả A',
      adminId: 'quan-tri-a',
      status: 'awaiting-key',
      keyVersion: 0,
      keyExpiresAt: null,
      activatedAt: null,
      accessExpiresAt: null,
    },
    {
      id: 'gia-lap-b',
      name: 'Khách giả B',
      adminId: 'quan-tri-b',
      status: 'key-expired',
      keyVersion: 1,
      keyExpiresAt: PRESET_EXPIRED_ISO,
      activatedAt: null,
      accessExpiresAt: null,
    },
  ];
}

function cloneCustomer(customer: OnboardingCustomer): OnboardingCustomer {
  const status = customer.accessExpiresAt
    ? Date.parse(customer.accessExpiresAt) > Date.now() ? 'active' : 'access-expired'
    : customer.keyExpiresAt
      ? Date.parse(customer.keyExpiresAt) > Date.now() ? 'awaiting-activation' : 'key-expired'
      : customer.status;
  return { ...customer, status };
}

export class MockOnboardingStore {
  private session: OnboardingLoginResponse | null = null;
  private customers: OnboardingCustomer[] = [];
  private activeKeys = new Map<string, string>();
  private sessionNotice: string | null = null;
  private forbiddenNotice: string | null = null;
  private managementFault: ManagementFaultMode = 'none';
  private activationFault: ActivationFaultMode = 'none';
  private preset: PreviewDatasetPreset = 'default';
  private listeners = new Set<() => void>();
  private readonly delayMs: number;
  private cachedSnapshot: PreviewStoreSnapshot | null = null;

  constructor(options: { delayMs?: number; startSignedIn?: boolean } = {}) {
    this.delayMs = options.delayMs ?? 240;
    this.applyPreset('default', { preserveSession: false });
    if (options.startSignedIn ?? true) {
      this.session = {
        token: 'phien-xem-truoc-mac-dinh',
        expiresAt: PRESET_SESSION_EXPIRES_ISO,
        account: { id: DEFAULT_MANAGER_ID, role: 'htmart-manager' },
      };
    }
    this.rebuildSnapshot();
  }

  private createSession(accountId: string): OnboardingLoginResponse {
    return {
      token: `phien-xem-truoc-${Date.now()}`,
      expiresAt: new Date(Date.now() + 8 * HOUR_MS).toISOString(),
      account: { id: accountId, role: 'htmart-manager' },
    };
  }

  private async wait() {
    if (this.delayMs <= 0) return;
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
  }

  private rebuildSnapshot() {
    let previewActiveKeyHint: PreviewStoreSnapshot['previewActiveKeyHint'] = null;
    for (const customer of this.customers) {
      if (customer.status === 'awaiting-activation') {
        const key = this.activeKeys.get(customer.id);
        if (key) {
          previewActiveKeyHint = {
            customerId: customer.id,
            adminId: customer.adminId,
            key,
          };
          break;
        }
      }
    }

    this.cachedSnapshot = {
      session: this.session ? { ...this.session, account: { ...this.session.account } } : null,
      customers: this.customers.map(cloneCustomer),
      sessionNotice: this.sessionNotice,
      forbiddenNotice: this.forbiddenNotice,
      managementFault: this.managementFault,
      activationFault: this.activationFault,
      preset: this.preset,
      previewActiveKeyHint,
    };
  }

  private emit() {
    this.rebuildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): PreviewStoreSnapshot => {
    if (!this.cachedSnapshot) {
      this.rebuildSnapshot();
    }
    return this.cachedSnapshot!;
  };

  applyPreset(preset: PreviewDatasetPreset, options: { preserveSession?: boolean } = {}) {
    this.preset = preset;
    this.customers = buildPresetCustomers(preset);
    this.activeKeys.clear();
    if (preset === 'lifecycle') {
      this.activeKeys.set('gia-lap-b', generateMockKey('gia-lap-b', 2));
    }
    this.managementFault = 'none';
    this.activationFault = 'none';
    this.forbiddenNotice = null;
    if (!options.preserveSession) {
      this.sessionNotice = null;
    }
    this.emit();
  }

  setManagementFault(mode: ManagementFaultMode) {
    this.managementFault = mode;
    this.emit();
  }

  setActivationFault(mode: ActivationFaultMode) {
    this.activationFault = mode;
    this.emit();
  }

  clearSessionNotice() {
    if (!this.sessionNotice && !this.forbiddenNotice) return;
    this.sessionNotice = null;
    this.forbiddenNotice = null;
    this.emit();
  }

  signInPreviewQuick() {
    this.session = this.createSession(DEFAULT_MANAGER_ID);
    this.sessionNotice = null;
    this.forbiddenNotice = null;
    this.emit();
  }

  triggerUnauthorizedNow() {
    this.session = null;
    this.sessionNotice =
      'Phiên quản trị HTMart đã hết hạn hoặc bị thu hồi (HTTP 401). Vui lòng đăng nhập lại.';
    this.forbiddenNotice = null;
    this.managementFault = 'none';
    this.emit();
  }

  triggerForbiddenBannerNow() {
    this.forbiddenNotice = 'Tài khoản này không có quyền quản lý khách hàng HTMart.';
    this.emit();
  }

  /** Tạo nhanh một Key hợp lệ cho Khách giả A ngay trong bộ nhớ xem trước (hữu ích khi mở thẳng Màn 2). */
  ensureSampleKeyForActivation(): { customerId: string; adminId: string; key: string } {
    let target = this.customers.find((c) => c.id === 'gia-lap-a');
    if (!target) {
      target = {
        id: 'gia-lap-a',
        name: 'Khách giả A',
        adminId: 'quan-tri-a',
        status: 'awaiting-key',
        keyVersion: 0,
        keyExpiresAt: null,
        activatedAt: null,
        accessExpiresAt: null,
      };
      this.customers = [target, ...this.customers];
    }

    const nextVersion = target.keyVersion + 1;
    const key = generateMockKey(target.id, nextVersion);
    target.status = 'awaiting-activation';
    target.keyVersion = nextVersion;
    target.keyExpiresAt = new Date(Date.now() + 24 * HOUR_MS).toISOString();
    target.activatedAt = null;
    target.accessExpiresAt = null;
    this.activeKeys.set(target.id, key);
    this.emit();

    return { customerId: target.id, adminId: target.adminId, key };
  }

  private consumeGlobalAuthFault() {
    if (this.managementFault === 'unauthorized-401') {
      this.managementFault = 'none';
      this.session = null;
      this.sessionNotice =
        'Phiên quản trị HTMart đã hết hạn hoặc bị thu hồi (HTTP 401). Vui lòng đăng nhập lại.';
      this.emit();
      throw new ApiError({ status: 401, code: 'AUTH_REQUIRED' });
    }
    if (this.managementFault === 'forbidden-403') {
      this.managementFault = 'none';
      this.emit();
      throw new ApiError({ status: 403, code: 'FORBIDDEN' });
    }
  }

  async login(payload: LoginRequest): Promise<OnboardingLoginResponse> {
    await this.wait();
    if (this.managementFault === 'forbidden-403') {
      this.managementFault = 'none';
      this.emit();
      throw new ApiError({ status: 403, code: 'FORBIDDEN' });
    }
    const id = payload.id.trim();
    if (!id || payload.password === 'sai') {
      throw new ApiError({ status: 401, code: 'INVALID_LOGIN' });
    }
    const nextSession = this.createSession(id);
    this.session = nextSession;
    this.sessionNotice = null;
    this.forbiddenNotice = null;
    this.emit();
    return { ...nextSession, account: { ...nextSession.account } };
  }

  async logout(): Promise<void> {
    await this.wait();
    this.session = null;
    this.sessionNotice = null;
    this.forbiddenNotice = null;
    this.emit();
  }

  async listCustomers(): Promise<OnboardingCustomer[]> {
    await this.wait();
    this.consumeGlobalAuthFault();
    if (!this.session) {
      throw new ApiError({ status: 401, code: 'AUTH_REQUIRED' });
    }
    this.forbiddenNotice = null;
    const list = this.customers.map(cloneCustomer);
    this.emit();
    return list;
  }

  async createCustomer(payload: CreateOnboardingCustomerRequest): Promise<OnboardingCustomer> {
    await this.wait();
    this.consumeGlobalAuthFault();
    if (!this.session) {
      throw new ApiError({ status: 401, code: 'AUTH_REQUIRED' });
    }

    if (this.managementFault === 'customer-conflict') {
      this.managementFault = 'none';
      this.emit();
      throw new ApiError({ status: 409, code: 'CUSTOMER_CONFLICT' });
    }

    if (this.managementFault === 'create-interrupted') {
      this.managementFault = 'none';
      const existingIdx = this.customers.findIndex((c) => c.id === payload.id);
      if (existingIdx === -1) {
        const preparingRow: OnboardingCustomer = {
          id: payload.id,
          name: payload.name,
          adminId: payload.adminId,
          status: 'preparing',
          keyVersion: 0,
          keyExpiresAt: null,
          activatedAt: null,
          accessExpiresAt: null,
        };
        this.customers = [...this.customers, preparingRow].sort((a, b) => a.id.localeCompare(b.id));
      }
      this.emit();
      throw new ApiError({ status: 502, code: 'BACKEND_UNREACHABLE', isNetworkError: true });
    }

    const existing = this.customers.find((c) => c.id === payload.id);
    if (existing) {
      if (existing.name !== payload.name || existing.adminId !== payload.adminId) {
        throw new ApiError({ status: 409, code: 'CUSTOMER_CONFLICT' });
      }
      if (existing.status === 'preparing') {
        existing.status = 'awaiting-key';
        this.emit();
      }
      return cloneCustomer(existing);
    }

    const adminTaken = this.customers.some((c) => c.adminId === payload.adminId);
    if (adminTaken) {
      throw new ApiError({ status: 409, code: 'CUSTOMER_CONFLICT' });
    }

    const createAsPreparing = this.managementFault === 'create-preparing';
    if (createAsPreparing) {
      this.managementFault = 'none';
    }

    const created: OnboardingCustomer = {
      id: payload.id,
      name: payload.name,
      adminId: payload.adminId,
      status: createAsPreparing ? 'preparing' : 'awaiting-key',
      keyVersion: 0,
      keyExpiresAt: null,
      activatedAt: null,
      accessExpiresAt: null,
    };

    this.customers = [...this.customers, created].sort((a, b) => a.id.localeCompare(b.id));
    this.emit();
    return cloneCustomer(created);
  }

  async issueKey(payload: IssueOnboardingKeyRequest): Promise<OnboardingCustomer & { key: string }> {
    await this.wait();
    this.consumeGlobalAuthFault();
    if (!this.session) {
      throw new ApiError({ status: 401, code: 'AUTH_REQUIRED' });
    }

    const customer = this.customers.find((c) => c.id === payload.customerId);
    if (!customer || customer.status === 'preparing') {
      throw new ApiError({ status: 409, code: 'KEY_STATE_CHANGED' });
    }

    if (this.managementFault === 'key-state-changed') {
      this.managementFault = 'none';
      customer.keyVersion += 1;
      this.emit();
      throw new ApiError({ status: 409, code: 'KEY_STATE_CHANGED' });
    }

    if (customer.keyVersion !== payload.keyVersion) {
      throw new ApiError({ status: 409, code: 'KEY_STATE_CHANGED' });
    }

    if (!Number.isFinite(Date.parse(payload.expiresAt)) || Date.parse(payload.expiresAt) <= Date.now()) {
      throw new ApiError({ status: 400, code: 'INVALID_KEY_EXPIRY' });
    }
    if (customer.accessExpiresAt && Date.parse(payload.expiresAt) <= Date.parse(customer.accessExpiresAt)) {
      throw new ApiError({ status: 409, code: 'KEY_STATE_CHANGED' });
    }
    const nextVersion = customer.keyVersion + 1;
    const key = generateMockKey(customer.id, nextVersion);
    customer.keyVersion = nextVersion;
    if (!customer.activatedAt) customer.status = 'awaiting-activation';
    customer.keyExpiresAt = payload.expiresAt;
    this.activeKeys.set(customer.id, key);

    if (this.managementFault === 'issue-lost-response') {
      // Backend actually issued the key, but HTTP response dropped before reaching browser.
      this.managementFault = 'none';
      this.emit();
      throw new ApiError({ status: 502, code: 'BACKEND_UNREACHABLE', isNetworkError: true });
    }

    this.emit();
    return { ...cloneCustomer(customer), key };
  }

  async revokeKey(payload: OnboardingKeyRequest): Promise<OnboardingCustomer> {
    await this.wait();
    this.consumeGlobalAuthFault();
    if (!this.session) {
      throw new ApiError({ status: 401, code: 'AUTH_REQUIRED' });
    }

    const customer = this.customers.find((c) => c.id === payload.customerId);
    if (!customer?.keyExpiresAt) {
      throw new ApiError({ status: 409, code: 'KEY_STATE_CHANGED' });
    }

    if (this.managementFault === 'key-state-changed') {
      this.managementFault = 'none';
      customer.keyVersion += 1;
      this.emit();
      throw new ApiError({ status: 409, code: 'KEY_STATE_CHANGED' });
    }

    if (customer.keyVersion !== payload.keyVersion) {
      throw new ApiError({ status: 409, code: 'KEY_STATE_CHANGED' });
    }

    customer.keyVersion += 1;
    if (!customer.activatedAt) customer.status = 'awaiting-key';
    customer.keyExpiresAt = null;
    this.activeKeys.delete(customer.id);
    this.emit();
    return cloneCustomer(customer);
  }

  async activate(payload: ActivateOnboardingRequest): Promise<{ status: 'active' }> {
    await this.wait();

    if (this.activationFault === 'key-invalid') {
      this.activationFault = 'none';
      this.emit();
      throw new ApiError({ status: 401, code: 'ACTIVATION_KEY_INVALID' });
    }

    const customer = this.customers.find((c) => c.id === payload.customerId);
    const expectedKey = this.activeKeys.get(payload.customerId);
    if (
      !customer ||
      customer.adminId !== payload.adminId ||
      !customer.keyExpiresAt || Date.parse(customer.keyExpiresAt) <= Date.now() ||
      !expectedKey ||
      expectedKey !== payload.key
    ) {
      throw new ApiError({ status: 401, code: 'ACTIVATION_KEY_INVALID' });
    }

    if (payload.renewal !== undefined && payload.renewal !== Boolean(customer.activatedAt)) {
      throw new ApiError({ status: 400, code: 'ACTIVATION_MODE_MISMATCH' });
    }

    // The fixture retains neither the password nor the redeemed Key.
    this.activeKeys.delete(customer.id);
    customer.status = 'active';
    customer.accessExpiresAt = customer.keyExpiresAt;
    customer.keyExpiresAt = null;
    customer.activatedAt ??= new Date().toISOString();
    this.emit();
    if (this.activationFault === 'lost-response') {
      this.activationFault = 'none';
      throw new ApiError({ status: 502, code: 'BACKEND_UNREACHABLE', isNetworkError: true });
    }
    return { status: 'active' };
  }
}

let sharedStore: MockOnboardingStore | null = null;

export function getSharedMockOnboardingStore(): MockOnboardingStore {
  if (!sharedStore) {
    sharedStore = new MockOnboardingStore({ delayMs: 240, startSignedIn: true });
  }
  return sharedStore;
}
