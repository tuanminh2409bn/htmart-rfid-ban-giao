import { ApiError } from '../../../lib/errors.ts';
import type {
  CreateDirectoryStaff,
  DirectoryStaff,
  DirectoryWarehouse,
  UpdateDirectoryAssignments,
  WarehouseAssignment,
} from '../../../lib/types';

export type DirectoryPreviewPreset = 'default' | 'empty' | 'warehouses-only';

export type DirectoryPreviewAccess =
  | 'authorized'
  | 'forbidden'
  | 'unauthenticated'
  | 'license-expired';

export type DirectoryFaultMode =
  | 'none'
  | 'warehouse-conflict'
  | 'staff-id-in-use'
  | 'staff-state-changed'
  | 'lost-response'
  | 'unauthorized-401'
  | 'forbidden-403'
  | 'license-expired';

export interface DirectoryPreviewSnapshot {
  accessStatus: DirectoryPreviewAccess;
  preset: DirectoryPreviewPreset;
  faultMode: DirectoryFaultMode;
  loading: boolean;
  warehouses: DirectoryWarehouse[];
  staff: DirectoryStaff[];
  /** Bộ chọn kho mô phỏng trên thanh điều hướng web, chỉ cập nhật khi callback refreshWarehouses chạy. */
  syncedTopbarWarehouses: DirectoryWarehouse[];
  selectedTopbarWarehouseId: string;
  lastSyncedAtLabel: string | null;
  sessionNotice: string | null;
}

const RESERVED_SYSTEM_ACCOUNTS = new Set(['quan-tri-a', 'htmart-admin', 'quan-tri-htmart-mau']);

function cloneWarehouse(warehouse: DirectoryWarehouse): DirectoryWarehouse {
  return { id: warehouse.id, name: warehouse.name };
}

function cloneStaff(member: DirectoryStaff): DirectoryStaff {
  return {
    id: member.id,
    name: member.name,
    version: member.version,
    assignments: member.assignments.map((item) => ({
      warehouseId: item.warehouseId,
      role: item.role,
    })),
  };
}

function buildPresetData(preset: DirectoryPreviewPreset): {
  warehouses: DirectoryWarehouse[];
  staff: DirectoryStaff[];
} {
  if (preset === 'empty') {
    return { warehouses: [], staff: [] };
  }

  const warehouses: DirectoryWarehouse[] = [
    { id: 'KHO-TRUNG', name: 'Kho Trung tâm' },
    { id: 'KHO-XEM', name: 'Kho Trưng bày' },
  ];

  if (preset === 'warehouses-only') {
    return { warehouses, staff: [] };
  }

  const staff: DirectoryStaff[] = [
    {
      id: 'nv-a-thu',
      name: 'Nguyễn An',
      version: 1,
      assignments: [
        { warehouseId: 'KHO-TRUNG', role: 'manager' },
        { warehouseId: 'KHO-XEM', role: 'viewer' },
      ],
    },
    {
      id: 'nv-b-thu',
      name: 'Trần Bình',
      version: 2,
      assignments: [],
    },
  ];

  return { warehouses, staff };
}

export class MockDirectoryStore {
  private accessStatus: DirectoryPreviewAccess = 'authorized';
  private preset: DirectoryPreviewPreset = 'default';
  private faultMode: DirectoryFaultMode = 'none';
  private loading = false;
  private warehouses: DirectoryWarehouse[] = [];
  private staff: DirectoryStaff[] = [];
  private syncedTopbarWarehouses: DirectoryWarehouse[] = [];
  private selectedTopbarWarehouseId = '';
  private lastSyncedAtLabel: string | null = null;
  private sessionNotice: string | null = null;
  private listeners = new Set<() => void>();
  private cachedSnapshot: DirectoryPreviewSnapshot | null = null;
  private readonly delayMs: number;

  constructor(options: { delayMs?: number } = {}) {
    this.delayMs = options.delayMs ?? 220;
    this.applyPreset('default');
  }

  private async wait() {
    if (this.delayMs <= 0) return;
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
  }

  private rebuildSnapshot() {
    this.cachedSnapshot = {
      accessStatus: this.accessStatus,
      preset: this.preset,
      faultMode: this.faultMode,
      loading: this.loading,
      warehouses: this.warehouses.map(cloneWarehouse),
      staff: this.staff.map(cloneStaff),
      syncedTopbarWarehouses: this.syncedTopbarWarehouses.map(cloneWarehouse),
      selectedTopbarWarehouseId: this.selectedTopbarWarehouseId,
      lastSyncedAtLabel: this.lastSyncedAtLabel,
      sessionNotice: this.sessionNotice,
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

  getSnapshot = (): DirectoryPreviewSnapshot => {
    if (!this.cachedSnapshot) {
      this.rebuildSnapshot();
    }
    return this.cachedSnapshot!;
  };

  applyPreset(preset: DirectoryPreviewPreset) {
    const data = buildPresetData(preset);
    this.preset = preset;
    this.warehouses = data.warehouses;
    this.staff = data.staff;
    this.syncedTopbarWarehouses = data.warehouses.map(cloneWarehouse);
    this.selectedTopbarWarehouseId = data.warehouses[0]?.id ?? '';
    this.lastSyncedAtLabel = null;
    this.faultMode = 'none';
    this.loading = false;
    this.sessionNotice = null;
    this.emit();
  }

  setAccessStatus(status: DirectoryPreviewAccess) {
    this.accessStatus = status;
    this.sessionNotice =
      status === 'unauthenticated'
        ? 'Phiên làm việc đã hết hạn hoặc bị thu hồi (HTTP 401). Vui lòng đăng nhập lại.'
        : null;
    this.emit();
  }

  setFaultMode(mode: DirectoryFaultMode) {
    this.faultMode = mode;
    this.emit();
  }

  setSimulatedLoading(next: boolean) {
    this.loading = next;
    this.emit();
  }

  selectTopbarWarehouse(warehouseId: string) {
    if (this.syncedTopbarWarehouses.some((w) => w.id === warehouseId)) {
      this.selectedTopbarWarehouseId = warehouseId;
      this.emit();
    }
  }

  /** Mô phỏng SessionContext.refreshWarehouses() khi Codex nối onWarehouseCreated. */
  async refreshTopbarWarehouses(): Promise<void> {
    this.syncedTopbarWarehouses = this.warehouses.map(cloneWarehouse);
    if (!this.syncedTopbarWarehouses.some((w) => w.id === this.selectedTopbarWarehouseId)) {
      this.selectedTopbarWarehouseId = this.syncedTopbarWarehouses[0]?.id ?? '';
    }
    this.lastSyncedAtLabel = `Đã đồng bộ (${this.syncedTopbarWarehouses.length} kho)`;
    this.emit();
  }

  private checkGlobalFault() {
    if (this.accessStatus === 'unauthenticated' || this.faultMode === 'unauthorized-401') {
      this.faultMode = 'none';
      this.accessStatus = 'unauthenticated';
      this.sessionNotice =
        'Phiên làm việc đã hết hạn hoặc bị thu hồi (HTTP 401). Vui lòng đăng nhập lại.';
      this.emit();
      throw new ApiError({ status: 401, code: 'AUTH_REQUIRED' });
    }

    if (this.accessStatus === 'license-expired' || this.faultMode === 'license-expired') {
      this.faultMode = 'none';
      this.accessStatus = 'license-expired';
      this.emit();
      throw new ApiError({ status: 403, code: 'LICENSE_EXPIRED' });
    }

    if (this.accessStatus === 'forbidden' || this.faultMode === 'forbidden-403') {
      this.faultMode = 'none';
      this.emit();
      throw new ApiError({ status: 403, code: 'FORBIDDEN' });
    }
  }

  async list(): Promise<{ warehouses: DirectoryWarehouse[]; staff: DirectoryStaff[] }> {
    await this.wait();
    this.checkGlobalFault();
    const result = {
      warehouses: this.warehouses.map(cloneWarehouse),
      staff: this.staff.map(cloneStaff),
    };
    this.emit();
    return result;
  }

  async createWarehouse(payload: DirectoryWarehouse): Promise<DirectoryWarehouse> {
    await this.wait();
    this.checkGlobalFault();

    if (this.faultMode === 'warehouse-conflict') {
      this.faultMode = 'none';
      this.emit();
      throw new ApiError({ status: 409, code: 'WAREHOUSE_ID_IN_USE' });
    }

    const existing = this.warehouses.find((w) => w.id === payload.id);
    if (existing) {
      if (existing.name !== payload.name) {
        throw new ApiError({ status: 409, code: 'WAREHOUSE_ID_IN_USE' });
      }
      return cloneWarehouse(existing);
    }

    const created: DirectoryWarehouse = { id: payload.id, name: payload.name };
    this.warehouses = [...this.warehouses, created].sort((a, b) => a.id.localeCompare(b.id));

    if (this.faultMode === 'lost-response') {
      // Backend committed the warehouse, then response was lost before reaching browser.
      this.faultMode = 'none';
      this.emit();
      throw new ApiError({ status: 502, code: 'BACKEND_UNREACHABLE', isNetworkError: true });
    }

    this.emit();
    return cloneWarehouse(created);
  }

  async createStaff(payload: CreateDirectoryStaff): Promise<DirectoryStaff> {
    await this.wait();
    this.checkGlobalFault();

    if (this.faultMode === 'staff-id-in-use') {
      this.faultMode = 'none';
      this.emit();
      throw new ApiError({ status: 409, code: 'STAFF_ID_IN_USE' });
    }

    const validWarehouseIds = new Set(this.warehouses.map((w) => w.id));
    const seen = new Set<string>();
    if (!payload.assignments.length || payload.assignments.length > 100) {
      throw new ApiError({ status: 400, code: 'INVALID_WAREHOUSE_ASSIGNMENTS' });
    }
    const cleanAssignments: WarehouseAssignment[] = payload.assignments.map((entry) => {
      if (!validWarehouseIds.has(entry.warehouseId) || seen.has(entry.warehouseId)) {
        throw new ApiError({ status: 400, code: 'INVALID_WAREHOUSE_ASSIGNMENTS' });
      }
      seen.add(entry.warehouseId);
      return { warehouseId: entry.warehouseId, role: entry.role };
    });

    if (
      RESERVED_SYSTEM_ACCOUNTS.has(payload.id) ||
      this.staff.some((member) => member.id === payload.id)
    ) {
      throw new ApiError({ status: 409, code: 'STAFF_ID_IN_USE' });
    }

    // Never persist payload.password in mock state (password is discarded immediately).
    const created: DirectoryStaff = {
      id: payload.id,
      name: payload.name,
      assignments: cleanAssignments,
      version: 1,
    };
    this.staff = [...this.staff, created].sort((a, b) => a.id.localeCompare(b.id));

    if (this.faultMode === 'lost-response') {
      this.faultMode = 'none';
      this.emit();
      throw new ApiError({ status: 502, code: 'BACKEND_UNREACHABLE', isNetworkError: true });
    }

    this.emit();
    return cloneStaff(created);
  }

  async updateAssignments(payload: UpdateDirectoryAssignments): Promise<DirectoryStaff> {
    await this.wait();
    this.checkGlobalFault();

    const target = this.staff.find((member) => member.id === payload.id);
    if (!target) {
      throw new ApiError({ status: 404, code: 'STAFF_NOT_FOUND' });
    }

    if (this.faultMode === 'staff-state-changed') {
      // Simulate another admin session updating this staff record first.
      this.faultMode = 'none';
      target.version += 1;
      if (target.assignments.length > 0) {
        const first = target.assignments[0];
        const flippedRole = first.role === 'manager' ? 'operator' : 'manager';
        target.assignments = [
          { warehouseId: first.warehouseId, role: flippedRole },
          ...target.assignments.slice(1),
        ];
      } else if (this.warehouses.length > 0) {
        target.assignments = [{ warehouseId: this.warehouses[0].id, role: 'viewer' }];
      }
      this.emit();
      throw new ApiError({ status: 409, code: 'STAFF_STATE_CHANGED' });
    }

    if (target.version !== payload.version) {
      throw new ApiError({ status: 409, code: 'STAFF_STATE_CHANGED' });
    }

    const validWarehouseIds = new Set(this.warehouses.map((w) => w.id));
    const seen = new Set<string>();
    if (payload.assignments.length > 100) {
      throw new ApiError({ status: 400, code: 'INVALID_WAREHOUSE_ASSIGNMENTS' });
    }
    const cleanAssignments: WarehouseAssignment[] = payload.assignments.map((entry) => {
      if (!validWarehouseIds.has(entry.warehouseId) || seen.has(entry.warehouseId)) {
        throw new ApiError({ status: 400, code: 'INVALID_WAREHOUSE_ASSIGNMENTS' });
      }
      seen.add(entry.warehouseId);
      return { warehouseId: entry.warehouseId, role: entry.role };
    });

    if (this.faultMode === 'lost-response') {
      this.faultMode = 'none';
      this.emit();
      throw new ApiError({ status: 502, code: 'BACKEND_UNREACHABLE', isNetworkError: true });
    }

    target.assignments = cleanAssignments;
    target.version += 1;
    this.emit();
    return cloneStaff(target);
  }
}

let sharedDirectoryStore: MockDirectoryStore | null = null;

export function getSharedMockDirectoryStore(): MockDirectoryStore {
  if (!sharedDirectoryStore) {
    sharedDirectoryStore = new MockDirectoryStore({ delayMs: 220 });
  }
  return sharedDirectoryStore;
}
