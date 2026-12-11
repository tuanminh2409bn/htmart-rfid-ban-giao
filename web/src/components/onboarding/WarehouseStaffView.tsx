'use client';

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  IconAlertCircle,
  IconArrowRight,
  IconCheckCircle,
  IconCopy,
  IconEye,
  IconEyeOff,
  IconInfo,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconShieldAlert,
  IconTrash,
  IconWarehouse,
  IconWarningTriangle,
} from '@/components/Icons';
import {
  assignmentsMatch,
  DIRECTORY_MAX_ASSIGNMENTS,
  DIRECTORY_NAME_MAX_LENGTH,
  DIRECTORY_PASSWORD_MAX_BYTES,
  DIRECTORY_PASSWORD_MIN_LENGTH,
  formatDirectoryError,
  getDirectoryErrorCode,
  isDirectoryForbiddenError,
  isDirectoryLicenseExpiredError,
  isDirectoryRetryableError,
  isDirectoryUnauthorizedError,
  measureDirectoryUtf8Bytes,
  validateCreateStaffInput,
  validateCreateWarehouseInput,
  validateWarehouseAssignments,
  WAREHOUSE_ROLE_META,
  WAREHOUSE_ROLE_OPTIONS,
  type AssignmentDraftRow,
  type CreateStaffFieldErrors,
  type CreateWarehouseFieldErrors,
} from '@/lib/directory-ui';
import type {
  CreateDirectoryStaff,
  DirectoryStaff,
  DirectoryWarehouse,
  UpdateDirectoryAssignments,
  WarehouseAssignment,
  WarehouseStaffRole,
} from '@/lib/types';
import { IconCheck, IconKey, IconSliders, IconUsers } from './OnboardingIcons';
import { WarehouseStaffModal } from './WarehouseStaffModal';
import './warehouse-staff.css';

export type DirectoryTab = 'warehouses' | 'staff';

export type DirectoryAccessStatus =
  | 'authorized'
  | 'forbidden'
  | 'unauthenticated'
  | 'license-expired';

export interface WarehouseStaffViewProps {
  /** Danh sách kho của công ty (từ customerDirectoryApi.list). */
  warehouses: DirectoryWarehouse[];
  /** Danh sách nhân viên kèm quyền theo kho và version (từ customerDirectoryApi.list). */
  staff: DirectoryStaff[];
  /**
   * Trạng thái truy cập của màn hình:
   * - 'authorized': có quyền canManageDirectory
   * - 'forbidden': thiếu quyền canManageDirectory (ví dụ Quản lý kho)
   * - 'unauthenticated': hết phiên đăng nhập (HTTP 401)
   * - 'license-expired': quyền sử dụng đã hết hạn (LICENSE_EXPIRED)
   */
  accessStatus?: DirectoryAccessStatus;
  /** Cờ user.capabilities.canManageDirectory (dùng khi không truyền accessStatus). */
  canManageDirectory?: boolean;
  /** Đang tải danh sách ban đầu / làm mới. */
  loading?: boolean;
  /** Lỗi tải danh sách (tự phân biệt 401, 403, LICENSE_EXPIRED và lỗi kết nối). */
  loadError?: unknown;
  /** Thông báo bổ sung khi phiên hết hạn (HTTP 401). */
  sessionNotice?: string | null;
  /** Tải lại danh sách kho và nhân viên (khớp customerDirectoryApi.list). */
  onRefresh: () => Promise<{ warehouses: DirectoryWarehouse[]; staff: DirectoryStaff[] }>;
  /** Tạo kho mới (khớp customerDirectoryApi.createWarehouse). */
  onCreateWarehouse: (payload: DirectoryWarehouse) => Promise<DirectoryWarehouse>;
  /** Callback gọi sau khi tạo kho thành công — Codex nối tới refreshWarehouses() của SessionContext. */
  onWarehouseCreated?: (warehouse: DirectoryWarehouse) => void | Promise<void>;
  /** Tạo tài khoản nhân viên mới (khớp customerDirectoryApi.createStaff). */
  onCreateStaff: (payload: CreateDirectoryStaff) => Promise<DirectoryStaff>;
  /** Cập nhật toàn bộ danh sách phân quyền theo kho với version mới nhất (khớp customerDirectoryApi.updateAssignments). */
  onUpdateAssignments: (payload: UpdateDirectoryAssignments) => Promise<DirectoryStaff>;
  /** Callback xử lý khi gặp HTTP 401 để đưa về đăng nhập. */
  onUnauthorized?: () => void;
  /** Đường dẫn tới luồng nhập Key gia hạn (mặc định '/onboarding/activate?renew=1'). */
  renewalHref?: string;
  /** Callback tùy chọn khi người dùng mở luồng nhập Key gia hạn. */
  onNavigateToRenewal?: () => void;
  /** Đường dẫn tới trang đăng nhập khi hết phiên (mặc định '/login'). */
  loginHref?: string;
  /** Callback tùy chọn khi người dùng bấm đăng nhập lại. */
  onNavigateToLogin?: () => void;
  /** Mục mở mặc định ('warehouses' | 'staff'). */
  initialTab?: DirectoryTab;
}

type BannerState =
  | {
      tone: 'success' | 'info' | 'warning' | 'error';
      title?: string;
      message: string;
      showReload?: boolean;
    }
  | null;

async function copyTextSafely(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

let draftRowCounter = 0;
function nextDraftRowKey(): string {
  draftRowCounter += 1;
  return `ws-row-${draftRowCounter}`;
}

function toDraftRows(assignments: WarehouseAssignment[]): AssignmentDraftRow[] {
  return assignments.map((item) => ({
    rowKey: nextDraftRowKey(),
    warehouseId: item.warehouseId,
    role: item.role,
  }));
}

export function WarehouseStaffView({
  warehouses,
  staff,
  accessStatus,
  canManageDirectory = false,
  loading = false,
  loadError = null,
  sessionNotice = null,
  onRefresh,
  onCreateWarehouse,
  onWarehouseCreated,
  onCreateStaff,
  onUpdateAssignments,
  onUnauthorized,
  renewalHref = '/onboarding/activate?renew=1',
  onNavigateToRenewal,
  loginHref = '/login',
  onNavigateToLogin,
  initialTab = 'warehouses',
}: WarehouseStaffViewProps) {
  const headingId = useId();
  const warehousesTabId = useId();
  const staffTabId = useId();
  const warehousesPanelId = useId();
  const staffPanelId = useId();

  const [activeTab, setActiveTab] = useState<DirectoryTab>(initialTab);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<BannerState>(null);
  const [runtimeLicenseExpired, setRuntimeLicenseExpired] = useState(false);
  const [runtimeForbiddenMessage, setRuntimeForbiddenMessage] = useState<string | null>(null);
  const warehouseToSync = useRef<DirectoryWarehouse | null>(null);
  const [staffSearch, setStaffSearch] = useState('');
  const [highlightedStaffId, setHighlightedStaffId] = useState<string | null>(null);

  // Copy feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  // Modal focus restoration trigger
  const modalTriggerRef = useRef<HTMLElement | null>(null);

  // Tab refs for keyboard navigation
  const warehousesTabRef = useRef<HTMLButtonElement>(null);
  const staffTabRef = useRef<HTMLButtonElement>(null);

  // Create Warehouse modal state
  const [createWarehouseOpen, setCreateWarehouseOpen] = useState(false);
  const [whName, setWhName] = useState('');
  const [whId, setWhId] = useState('');
  const [whFieldErrors, setWhFieldErrors] = useState<CreateWarehouseFieldErrors>({});
  const [whSubmitError, setWhSubmitError] = useState<{
    tone: 'error' | 'warning';
    message: string;
    canRetrySame: boolean;
  } | null>(null);
  const [whSubmitting, setWhSubmitting] = useState(false);
  const whNameRef = useRef<HTMLInputElement>(null);
  const whIdRef = useRef<HTMLInputElement>(null);

  // Create Staff modal state (password stays strictly in temporary modal state)
  const [createStaffOpen, setCreateStaffOpen] = useState(false);
  const [staffName, setStaffName] = useState('');
  const [staffId, setStaffId] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [showStaffPassword, setShowStaffPassword] = useState(false);
  const [staffDraftAssignments, setStaffDraftAssignments] = useState<AssignmentDraftRow[]>([]);
  const [staffFieldErrors, setStaffFieldErrors] = useState<CreateStaffFieldErrors>({});
  const [staffSubmitError, setStaffSubmitError] = useState<{
    tone: 'error' | 'warning';
    message: string;
  } | null>(null);
  const [staffCreationToCheck, setStaffCreationToCheck] = useState<string | null>(null);
  const [staffSubmitting, setStaffSubmitting] = useState(false);
  const staffNameRef = useRef<HTMLInputElement>(null);
  const staffIdRef = useRef<HTMLInputElement>(null);
  const staffPasswordRef = useRef<HTMLInputElement>(null);
  const staffAssignmentsRef = useRef<HTMLDivElement>(null);

  // Edit Assignments modal state (version kept strictly in internal data, never rendered in UI)
  const [editingStaff, setEditingStaff] = useState<DirectoryStaff | null>(null);
  const [editVersion, setEditVersion] = useState<number>(0);
  const [editDraftAssignments, setEditDraftAssignments] = useState<AssignmentDraftRow[]>([]);
  const [editValidationError, setEditValidationError] = useState<string | null>(null);
  const [editSubmitError, setEditSubmitError] = useState<{
    tone: 'error' | 'warning';
    message: string;
    requiresReload: boolean;
  } | null>(null);
  const [editConflictServerRecord, setEditConflictServerRecord] = useState<DirectoryStaff | null>(
    null,
  );
  const [editReloadingRecord, setEditReloadingRecord] = useState(false);
  const [editConfirmRevokeAll, setEditConfirmRevokeAll] = useState(false);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const editComparisonRef = useRef<HTMLDivElement>(null);
  const editRevokeConfirmBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Reset transient error flags if accessStatus prop changes externally (e.g. preview switches)
  useEffect(() => {
    setRuntimeLicenseExpired(false);
    setRuntimeForbiddenMessage(null);
  }, [accessStatus, canManageDirectory]);

  const effectiveStatus: DirectoryAccessStatus = useMemo(() => {
    if (accessStatus === 'unauthenticated' || isDirectoryUnauthorizedError(loadError)) {
      return 'unauthenticated';
    }
    if (accessStatus === 'license-expired' || runtimeLicenseExpired || isDirectoryLicenseExpiredError(loadError)) {
      return 'license-expired';
    }
    if (accessStatus === 'forbidden' || !canManageDirectory || runtimeForbiddenMessage || isDirectoryForbiddenError(loadError)) {
      return 'forbidden';
    }
    return 'authorized';
  }, [accessStatus, canManageDirectory, loadError, runtimeLicenseExpired, runtimeForbiddenMessage]);

  useEffect(() => {
    if (effectiveStatus === 'authorized') return;
    setCreateWarehouseOpen(false);
    setCreateStaffOpen(false);
    setStaffPassword('');
    setShowStaffPassword(false);
    setEditingStaff(null);
    setBanner(null);
  }, [effectiveStatus]);

  const warehouseById = useMemo(
    () => new Map(warehouses.map((item) => [item.id, item])),
    [warehouses],
  );

  const staffCountByWarehouse = useMemo(() => {
    const counts = new Map<string, number>();
    for (const member of staff) {
      for (const assignment of member.assignments) {
        counts.set(assignment.warehouseId, (counts.get(assignment.warehouseId) ?? 0) + 1);
      }
    }
    return counts;
  }, [staff]);

  const unassignedStaffCount = useMemo(
    () => staff.filter((member) => member.assignments.length === 0).length,
    [staff],
  );

  const filteredStaff = useMemo(() => {
    const query = staffSearch.trim().toLowerCase();
    if (!query) return staff;
    return staff.filter(
      (member) =>
        member.name.toLowerCase().includes(query) ||
        member.id.toLowerCase().includes(query) ||
        member.assignments.some((a) => {
          const wh = warehouseById.get(a.warehouseId);
          return (
            a.warehouseId.toLowerCase().includes(query) ||
            (wh?.name.toLowerCase().includes(query) ?? false)
          );
        }),
    );
  }, [staff, staffSearch, warehouseById]);

  const captureFocusTrigger = () => {
    modalTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  };

  const handleCopyCode = async (key: string, value: string) => {
    const ok = await copyTextSafely(value);
    if (!ok) return;
    setCopiedKey(key);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedKey(null);
      copyTimerRef.current = null;
    }, 2200);
  };

  const handleSpecialApiError = useCallback(
    (error: unknown): boolean => {
      if (isDirectoryUnauthorizedError(error)) {
        setCreateWarehouseOpen(false);
        setCreateStaffOpen(false);
        setStaffPassword('');
        setShowStaffPassword(false);
        setEditingStaff(null);
        onUnauthorized?.();
        return true;
      }
      if (isDirectoryLicenseExpiredError(error)) {
        setRuntimeLicenseExpired(true);
        setCreateWarehouseOpen(false);
        setCreateStaffOpen(false);
        setStaffPassword('');
        setShowStaffPassword(false);
        setEditingStaff(null);
        setBanner(null);
        return true;
      }
      if (isDirectoryForbiddenError(error)) {
        setCreateWarehouseOpen(false);
        setCreateStaffOpen(false);
        setStaffPassword('');
        setShowStaffPassword(false);
        setEditingStaff(null);
        setRuntimeForbiddenMessage(formatDirectoryError(error, 'list'));
        return true;
      }
      return false;
    },
    [onUnauthorized],
  );

  const syncWarehousePicker = useCallback(async () => {
    const warehouse = warehouseToSync.current;
    if (!warehouse || !onWarehouseCreated) return;
    try {
      await onWarehouseCreated(warehouse);
      warehouseToSync.current = null;
    } catch (error) {
      if (!handleSpecialApiError(error)) {
        setBanner({ tone: 'warning', showReload: true,
          message: `Kho “${warehouse.name}” (${warehouse.id}) đã lưu. Hãy tải lại danh sách để cập nhật bộ chọn kho trên thanh điều hướng.` });
      }
    }
  }, [onWarehouseCreated, handleSpecialApiError]);

  const handleRefreshDirectory = useCallback(async () => {
    if (refreshing) return null;
    setRefreshing(true);
    try {
      const fresh = await onRefresh();
      setRuntimeLicenseExpired(false);
      setRuntimeForbiddenMessage(null);
      setBanner((prev) => (prev?.showReload ? null : prev));
      await syncWarehousePicker();
      return fresh;
    } catch (error) {
      if (!handleSpecialApiError(error)) {
        setBanner({
          tone: isDirectoryRetryableError(error) ? 'warning' : 'error',
          message: formatDirectoryError(error, 'list'),
          showReload: true,
        });
      }
      return null;
    } finally {
      setRefreshing(false);
    }
  }, [refreshing, onRefresh, handleSpecialApiError, syncWarehousePicker]);

  const openCreateWarehouseModal = () => {
    captureFocusTrigger();
    setWhName('');
    setWhId('');
    setWhFieldErrors({});
    setWhSubmitError(null);
    setCreateWarehouseOpen(true);
  };

  const closeCreateWarehouseModal = useCallback(() => {
    if (whSubmitting) return;
    setCreateWarehouseOpen(false);
    setWhFieldErrors({});
    setWhSubmitError(null);
  }, [whSubmitting]);

  const openCreateStaffModal = () => {
    if (warehouses.length === 0) {
      setActiveTab('warehouses');
      openCreateWarehouseModal();
      return;
    }
    captureFocusTrigger();
    setStaffName('');
    setStaffId('');
    setStaffPassword('');
    setShowStaffPassword(false);
    setStaffDraftAssignments([
      {
        rowKey: nextDraftRowKey(),
        warehouseId: warehouses[0].id,
        role: 'operator',
      },
    ]);
    setStaffFieldErrors({});
    setStaffSubmitError(null);
    setCreateStaffOpen(true);
  };

  const closeCreateStaffModal = useCallback(() => {
    if (staffSubmitting || refreshing) return;
    setCreateStaffOpen(false);
    // Explicitly wipe initial password from temporary screen state upon closing modal.
    setStaffPassword('');
    setShowStaffPassword(false);
    setStaffFieldErrors({});
    setStaffSubmitError(null);
  }, [staffSubmitting, refreshing]);

  const openEditAssignmentsModal = (member: DirectoryStaff) => {
    captureFocusTrigger();
    setEditingStaff(member);
    setEditVersion(member.version);
    setEditDraftAssignments(toDraftRows(member.assignments));
    setEditValidationError(null);
    setEditSubmitError(null);
    setEditConflictServerRecord(null);
    setEditConfirmRevokeAll(false);
  };

  const closeEditAssignmentsModal = useCallback(() => {
    if (editSubmitting || editReloadingRecord) return;
    setEditingStaff(null);
    setEditValidationError(null);
    setEditSubmitError(null);
    setEditConflictServerRecord(null);
    setEditConfirmRevokeAll(false);
  }, [editSubmitting, editReloadingRecord]);

  // Move focus to full-revocation confirm button when confirmation callout opens
  useEffect(() => {
    if (!editConfirmRevokeAll) return;
    const frame = window.requestAnimationFrame(() => {
      editRevokeConfirmBtnRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editConfirmRevokeAll]);

  useEffect(() => {
    if (editConflictServerRecord) editComparisonRef.current?.focus();
  }, [editConflictServerRecord]);

  async function handleCreateWarehouseSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (whSubmitting) return;
    setWhSubmitError(null);

    const validation = validateCreateWarehouseInput({ name: whName, id: whId });
    if (!validation.ok) {
      setWhFieldErrors(validation.errors);
      if (validation.firstField === 'name') whNameRef.current?.focus();
      else whIdRef.current?.focus();
      return;
    }

    setWhFieldErrors({});
    setWhSubmitting(true);
    try {
      const created = await onCreateWarehouse(validation.payload);
      setCreateWarehouseOpen(false);
      setWhName('');
      setWhId('');
      setBanner({
        tone: 'success',
        message: `Đã lưu kho “${created.name}” (${created.id}). Kho mới đã sẵn sàng để gán quyền cho nhân viên.`,
      });
      if (onWarehouseCreated) {
        warehouseToSync.current = created;
        await syncWarehousePicker();
      }
    } catch (error) {
      if (handleSpecialApiError(error)) return;
      const code = getDirectoryErrorCode(error);
      if (code === 'WAREHOUSE_ID_IN_USE') {
        setWhFieldErrors({
          id: `Mã kho “${validation.payload.id}” đã tồn tại trong công ty với tên khác. Kiểm tra lại danh sách kho hoặc chọn mã khác.`,
        });
        window.requestAnimationFrame(() => whIdRef.current?.focus());
      } else if (isDirectoryRetryableError(error)) {
        setWhSubmitError({
          tone: 'warning',
          message: formatDirectoryError(error, 'createWarehouse'),
          canRetrySame: true,
        });
      } else {
        setWhSubmitError({
          tone: 'error',
          message: formatDirectoryError(error, 'createWarehouse'),
          canRetrySame: false,
        });
      }
    } finally {
      setWhSubmitting(false);
    }
  }

  async function handleCreateStaffSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (staffSubmitting || staffCreationToCheck) return;
    setStaffSubmitError(null);

    const validation = validateCreateStaffInput(
      {
        name: staffName,
        id: staffId,
        password: staffPassword,
        assignments: staffDraftAssignments,
      },
      warehouses,
    );

    if (!validation.ok) {
      setStaffFieldErrors(validation.errors);
      switch (validation.firstField) {
        case 'name':
          staffNameRef.current?.focus();
          break;
        case 'id':
          staffIdRef.current?.focus();
          break;
        case 'password':
          staffPasswordRef.current?.focus();
          break;
        case 'assignments':
          staffAssignmentsRef.current?.focus();
          break;
      }
      return;
    }

    setStaffFieldErrors({});
    setStaffSubmitting(true);
    try {
      const created = await onCreateStaff(validation.payload);
      // Clear password from state immediately on success.
      setStaffPassword('');
      setShowStaffPassword(false);
      setStaffName('');
      setStaffId('');
      setStaffDraftAssignments([]);
      setCreateStaffOpen(false);
      setActiveTab('staff');
      setStaffSearch('');
      setHighlightedStaffId(created.id);
      setBanner({
        tone: 'success',
        message: `Đã tạo tài khoản nhân viên “${created.name}” (${created.id}) với ${created.assignments.length} kho được gán.`,
      });
    } catch (error) {
      if (handleSpecialApiError(error)) return;
      const code = getDirectoryErrorCode(error);
      if (code === 'STAFF_ID_IN_USE') {
        setStaffFieldErrors({ id: 'Mã tài khoản đã được sử dụng.' });
        window.requestAnimationFrame(() => staffIdRef.current?.focus());
      } else if (isDirectoryRetryableError(error)) {
        setStaffCreationToCheck(validation.payload.id);
      } else {
        setStaffSubmitError({
          tone: 'error',
          message: formatDirectoryError(error, 'createStaff'),
        });
      }
    } finally {
      setStaffSubmitting(false);
    }
  }

  async function handleReloadAndFindStaff(targetStaffId: string) {
    setStaffSubmitError(null);
    const fresh = await handleRefreshDirectory();
    if (!fresh) {
      setStaffSubmitError({ tone: 'warning', message: 'Chưa tải được danh sách. Hãy kiểm tra lại trước khi gửi yêu cầu tạo nhân viên.' });
      return;
    }
    setStaffCreationToCheck(null);
    const found = fresh.staff.find((item) => item.id === targetStaffId);
    if (found) {
      setStaffPassword('');
      setShowStaffPassword(false);
      setCreateStaffOpen(false);
      setActiveTab('staff');
      setStaffSearch(targetStaffId);
      setHighlightedStaffId(found.id);
      setBanner({
        tone: 'info',
        message: `Đã tìm thấy tài khoản “${found.name}” (${found.id}) trong danh sách nhân viên. Không cần tạo lại.`,
      });
    } else {
      setStaffSubmitError({
        tone: 'warning',
        message: `Chưa thấy mã tài khoản “${targetStaffId}” sau khi tải lại. Bạn có thể kiểm tra thông tin đã nhập rồi gửi lại.`,
      });
    }
  }

  async function commitAssignmentsUpdate(assignments: WarehouseAssignment[]) {
    if (!editingStaff || editSubmitting || editSubmitError?.requiresReload) return;
    setEditSubmitting(true);
    setEditSubmitError(null);
    try {
      const updated = await onUpdateAssignments({
        id: editingStaff.id,
        version: editVersion,
        assignments,
      });
      setEditingStaff(null);
      setEditConflictServerRecord(null);
      setEditConfirmRevokeAll(false);
      setHighlightedStaffId(updated.id);
      setBanner({
        tone: 'success',
        message:
          updated.assignments.length === 0
            ? `Đã rút toàn bộ quyền kho của ${updated.name} (${updated.id}). Nhân viên sẽ không thể đăng nhập cho tới khi được cấp lại quyền.`
            : `Đã cập nhật phân quyền cho ${updated.name} (${updated.id}) tại ${updated.assignments.length} kho.`,
      });
    } catch (error) {
      if (handleSpecialApiError(error)) return;
      const code = getDirectoryErrorCode(error);
      const requiresReload = code === 'STAFF_STATE_CHANGED' || code === 'INVALID_STAFF_VERSION' || isDirectoryRetryableError(error);
      setEditConfirmRevokeAll(false);
      setEditSubmitError({
        tone: requiresReload ? 'warning' : 'error',
        message: formatDirectoryError(error, 'updateAssignments'),
        requiresReload,
      });
    } finally {
      setEditSubmitting(false);
    }
  }

  async function handleEditAssignmentsSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingStaff || editSubmitting || editReloadingRecord) return;
    if (editSubmitError?.requiresReload) return;

    setEditValidationError(null);
    const validation = validateWarehouseAssignments(editDraftAssignments, warehouses, {
      allowEmpty: true,
    });
    if (!validation.ok) {
      setEditValidationError(validation.error);
      return;
    }

    if (validation.assignments.length === 0 && !editConfirmRevokeAll) {
      setEditConfirmRevokeAll(true);
      return;
    }

    await commitAssignmentsUpdate(validation.assignments);
  }

  async function handleReloadConflictingStaff() {
    if (!editingStaff || editReloadingRecord) return;
    setEditReloadingRecord(true);
    try {
      const fresh = await onRefresh();
      const latest = fresh.staff.find((item) => item.id === editingStaff.id);
      if (!latest) {
        setEditingStaff(null);
        setBanner({
          tone: 'warning',
          message: `Không còn tìm thấy hồ sơ nhân viên ${editingStaff.name} (${editingStaff.id}) sau khi tải lại.`,
        });
        return;
      }
      setEditingStaff(latest);
      setEditVersion(latest.version);
      setEditConflictServerRecord(latest);
      setEditSubmitError(null);
      setEditConfirmRevokeAll(false);
    } catch (error) {
      if (!handleSpecialApiError(error)) {
        setEditSubmitError({
          tone: 'warning',
          message: formatDirectoryError(error, 'list'),
          requiresReload: true,
        });
      }
    } finally {
      setEditReloadingRecord(false);
    }
  }

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, current: DirectoryTab) {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const next: DirectoryTab = current === 'warehouses' ? 'staff' : 'warehouses';
      setActiveTab(next);
      (next === 'warehouses' ? warehousesTabRef : staffTabRef).current?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveTab('warehouses');
      warehousesTabRef.current?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveTab('staff');
      staffTabRef.current?.focus();
    }
  }

  function renderCodeWithCopy(copyKey: string, label: string, value: string) {
    const isCopied = copiedKey === copyKey;
    return (
      <span className="ws-code-cell">
        <code className="ws-code-chip code-text">{value}</code>
        <button
          type="button"
          className={`ws-copy-btn${isCopied ? ' copied' : ''}`}
          onClick={() => void handleCopyCode(copyKey, value)}
          aria-label={isCopied ? `Đã sao chép ${label}` : `Sao chép ${label} ${value}`}
          title={isCopied ? 'Đã sao chép' : `Sao chép ${label}`}
        >
          {isCopied ? (
            <>
              <IconCheck size={13} />
              <span>Đã sao chép</span>
            </>
          ) : (
            <IconCopy size={13} />
          )}
        </button>
      </span>
    );
  }

  function renderAssignmentChips(assignments: WarehouseAssignment[]) {
    if (assignments.length === 0) {
      return (
        <div className="ws-unassigned-wrap">
          <span className="status-pill preview">
            <IconWarningTriangle size={13} />
            <span>Chưa được gán kho</span>
          </span>
          <span className="ws-unassigned-note">
            Chưa thể đăng nhập cho tới khi được cấp lại quyền kho.
          </span>
        </div>
      );
    }

    return (
      <div className="ws-assignment-list">
        {assignments.map((item) => {
          const wh = warehouseById.get(item.warehouseId);
          const roleMeta = WAREHOUSE_ROLE_META[item.role];
          return (
            <span key={item.warehouseId} className="ws-assignment-chip">
              <span className="ws-assignment-wh">
                {wh ? wh.name : item.warehouseId}
                {wh && wh.name !== wh.id ? (
                  <>
                    {' '}
                    <span className="ws-assignment-wh-id code-text">({wh.id})</span>
                  </>
                ) : null}
              </span>
              <span className={`ws-role-tag ${roleMeta.chipClass}`}>{roleMeta.label}</span>
            </span>
          );
        })}
      </div>
    );
  }

  function renderAssignmentRowsEditor(
    rows: AssignmentDraftRow[],
    setRows: React.Dispatch<React.SetStateAction<AssignmentDraftRow[]>>,
    options: { allowEmpty: boolean; disabled: boolean; idPrefix: string },
  ) {
    const selectedIds = new Set(rows.map((r) => r.warehouseId));
    const remainingWarehouses = warehouses.filter((w) => !selectedIds.has(w.id));
    const canAddMore =
      remainingWarehouses.length > 0 && rows.length < DIRECTORY_MAX_ASSIGNMENTS && !options.disabled;

    const handleAddRow = () => {
      if (!canAddMore) return;
      setRows((prev) => [
        ...prev,
        {
          rowKey: nextDraftRowKey(),
          warehouseId: remainingWarehouses[0].id,
          role: 'viewer',
        },
      ]);
      setEditConfirmRevokeAll(false);
    };

    return (
      <div className="ws-assignments-box">
        <div className="ws-assignments-head">
          <span className="field-label">
            Phân quyền theo kho ({rows.length}/{Math.min(warehouses.length, DIRECTORY_MAX_ASSIGNMENTS)})
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleAddRow}
            disabled={!canAddMore}
          >
            <IconPlus size={14} />
            <span>Thêm kho</span>
          </button>
        </div>

        {rows.length === 0 ? (
          <div className="ws-empty-assignments">
            Chưa có kho nào được gán.{' '}
            {options.allowEmpty
              ? 'Lưu danh sách trống sẽ rút toàn bộ quyền kho của nhân viên này.'
              : 'Hãy thêm ít nhất một kho để tạo nhân viên.'}
          </div>
        ) : (
          <div className="ws-assignment-rows">
            {rows.map((row, idx) => {
              const otherSelected = new Set(
                rows.filter((r) => r.rowKey !== row.rowKey).map((r) => r.warehouseId),
              );
              const availableForRow = warehouses.filter((w) => !otherSelected.has(w.id));
              const canRemove = options.allowEmpty || rows.length > 1;
              return (
                <div key={row.rowKey} className="ws-assignment-row">
                  <div className="ws-assignment-col">
                    <label
                      htmlFor={`${options.idPrefix}-wh-${idx}`}
                      className="ws-assignment-col-label"
                    >
                      Kho
                    </label>
                    <select
                      id={`${options.idPrefix}-wh-${idx}`}
                      className="select-input input-sm"
                      value={row.warehouseId}
                      onChange={(event) => {
                        const nextWarehouseId = event.target.value;
                        setRows((prev) =>
                          prev.map((item) =>
                            item.rowKey === row.rowKey
                              ? { ...item, warehouseId: nextWarehouseId }
                              : item,
                          ),
                        );
                        setEditConfirmRevokeAll(false);
                        setStaffFieldErrors((prev) => ({ ...prev, assignments: undefined }));
                        setEditValidationError(null);
                      }}
                      disabled={options.disabled}
                    >
                      {availableForRow.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name} ({w.id})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="ws-assignment-col">
                    <label
                      htmlFor={`${options.idPrefix}-role-${idx}`}
                      className="ws-assignment-col-label"
                    >
                      Vai trò
                    </label>
                    <select
                      id={`${options.idPrefix}-role-${idx}`}
                      className="select-input input-sm"
                      value={row.role}
                      onChange={(event) => {
                        const nextRole = event.target.value as WarehouseStaffRole;
                        setRows((prev) =>
                          prev.map((item) =>
                            item.rowKey === row.rowKey ? { ...item, role: nextRole } : item,
                          ),
                        );
                        setEditConfirmRevokeAll(false);
                        setEditValidationError(null);
                      }}
                      disabled={options.disabled}
                    >
                      {WAREHOUSE_ROLE_OPTIONS.map((opt) => (
                        <option key={opt.role} value={opt.role}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      if (!canRemove) return;
                      setRows((prev) => prev.filter((item) => item.rowKey !== row.rowKey));
                      setEditConfirmRevokeAll(false);
                      setEditValidationError(null);
                    }}
                    disabled={options.disabled || !canRemove}
                    aria-label={`Bỏ quyền kho ${warehouseById.get(row.warehouseId)?.name ?? row.warehouseId}`}
                    title={canRemove ? 'Bỏ kho này' : 'Nhân viên mới cần ít nhất một kho'}
                  >
                    <IconTrash size={14} />
                    <span>Bỏ</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div className="ws-role-legend">
          {WAREHOUSE_ROLE_OPTIONS.map((opt) => (
            <div key={opt.role} className="ws-role-legend-item">
              <strong>{opt.label}:</strong> {opt.description}
            </div>
          ))}
        </div>
      </div>
    );
  }

  function renderRenewalAction(className: string) {
    if (onNavigateToRenewal) {
      return (
        <button type="button" className={className} onClick={onNavigateToRenewal}>
          <IconKey size={15} />
          <span>Nhập Key gia hạn</span>
          <IconArrowRight size={14} />
        </button>
      );
    }
    return (
      <Link href={renewalHref} className={className}>
        <IconKey size={15} />
        <span>Nhập Key gia hạn</span>
        <IconArrowRight size={14} />
      </Link>
    );
  }

  function renderLoginAction(className: string) {
    if (onNavigateToLogin) {
      return (
        <button type="button" className={className} onClick={onNavigateToLogin}>
          <span>Đăng nhập lại</span>
          <IconArrowRight size={14} />
        </button>
      );
    }
    return (
      <Link href={loginHref} className={className}>
        <span>Đăng nhập lại</span>
        <IconArrowRight size={14} />
      </Link>
    );
  }

  // =========================================================================
  // Unauthenticated (HTTP 401) state
  // =========================================================================
  if (effectiveStatus === 'unauthenticated') {
    return (
      <section className="ws-section" aria-labelledby={headingId}>
        <div className="page-header">
          <div className="page-title-group">
            <h1 id={headingId} className="page-title">
              Kho và nhân viên
            </h1>
          </div>
        </div>

        <div className="ws-state-card" role="alert">
          <div className="ws-state-icon warning" aria-hidden="true">
            <IconWarningTriangle size={22} />
          </div>
          <h2 className="ws-state-title">Phiên đăng nhập đã hết hạn</h2>
          <p className="ws-state-desc">
            {sessionNotice ??
              'Phiên làm việc hiện tại đã hết hạn hoặc bị thu hồi (HTTP 401). Vui lòng đăng nhập lại bằng tài khoản quản trị công ty để tiếp tục quản lý kho và nhân viên.'}
          </p>
          <div className="ws-state-actions">{renderLoginAction('btn btn-primary')}</div>
        </div>
      </section>
    );
  }

  // =========================================================================
  // Forbidden (missing canManageDirectory / HTTP 403) state
  // =========================================================================
  if (effectiveStatus === 'forbidden') {
    return (
      <section className="ws-section" aria-labelledby={headingId}>
        <div className="page-header">
          <div className="page-title-group">
            <h1 id={headingId} className="page-title">
              Kho và nhân viên
            </h1>
          </div>
        </div>

        <div className="ws-state-card" role="alert">
          <div className="ws-state-icon danger" aria-hidden="true">
            <IconShieldAlert size={22} />
          </div>
          <h2 className="ws-state-title">Không có quyền quản lý kho và nhân viên</h2>
          <p className="ws-state-desc">
            {runtimeForbiddenMessage ??
              'Tài khoản này không có quyền quản lý danh sách kho và tài khoản nhân viên của công ty.'}
          </p>
          <p className="ws-state-desc">
            Vai trò <strong>Quản lý kho</strong> chỉ thao tác nghiệp vụ trong phạm vi các kho đã được gán. Vui lòng liên hệ quản trị công ty nếu cần tạo kho mới hoặc điều chỉnh phân quyền.
          </p>
        </div>
      </section>
    );
  }

  if (effectiveStatus === 'license-expired') {
    return (
      <section className="ws-section" aria-labelledby={headingId}>
        <div className="page-header">
          <h1 id={headingId} className="page-title">Kho và nhân viên</h1>
        </div>
        <div className="ws-state-card" role="alert">
          <div className="ws-state-icon danger" aria-hidden="true"><IconKey size={22} /></div>
          <h2 className="ws-state-title">Quyền sử dụng HTMart RFID đã hết hạn</h2>
          <p className="ws-state-desc">
            Vui lòng liên hệ HTMart để mua Key mới, rồi nhập Key gia hạn bằng mật khẩu quản trị hiện tại. Gia hạn giữ nguyên kho, tài khoản nhân viên và thiết bị đã gán.
          </p>
          <div className="ws-state-actions">
            {renderRenewalAction('btn btn-primary')}
            <button type="button" className="btn btn-secondary" onClick={() => void handleRefreshDirectory()} disabled={refreshing || loading}>
              <IconRefresh size={14} />
              <span>{refreshing ? 'Đang kiểm tra…' : 'Kiểm tra lại trạng thái'}</span>
            </button>
          </div>
          {banner?.showReload ? <p className="ws-state-desc">{banner.message}</p> : null}
        </div>
      </section>
    );
  }

  const loadErrorMessage = loadError ? formatDirectoryError(loadError, 'list') : null;
  const directoryBusy = loading || refreshing || Boolean(loadErrorMessage);

  const staffPasswordBytes = staffPassword ? measureDirectoryUtf8Bytes(staffPassword) : 0;
  const staffPasswordOverBytes = staffPasswordBytes > DIRECTORY_PASSWORD_MAX_BYTES;
  const staffPasswordReady =
    staffPassword.length >= DIRECTORY_PASSWORD_MIN_LENGTH && !staffPasswordOverBytes;

  return (
    <section className="ws-section" aria-labelledby={headingId}>
      {/* Page Header — Single Contextual Primary Action per Tab */}
      <div className="page-header">
        <div className="page-title-group">
          <div className="page-title-row">
            <h1 id={headingId} className="page-title">
              Kho và nhân viên
            </h1>
          </div>
          <p className="page-subtitle">
            Tạo kho của công ty, cấp tài khoản nhân viên và gán vai trò riêng theo từng kho.
          </p>
        </div>

        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handleRefreshDirectory()}
            disabled={refreshing || loading}
          >
            {refreshing ? (
              <>
                <span className="spinner spinner-sm" aria-hidden="true" />
                <span>Đang tải lại…</span>
              </>
            ) : (
              <>
                <IconRefresh size={15} />
                <span>Tải lại</span>
              </>
            )}
          </button>

          {activeTab === 'warehouses' ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={openCreateWarehouseModal}
              disabled={directoryBusy || whSubmitting}
            >
              <IconPlus size={15} />
              <span>Tạo kho</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={openCreateStaffModal}
              disabled={directoryBusy || staffSubmitting}
            >
              <IconPlus size={15} />
              <span>{warehouses.length === 0 ? 'Tạo kho trước' : 'Tạo nhân viên'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Initial Load Error Banner */}
      {loadErrorMessage ? (
        <div className="alert alert-warning" role="alert">
          <IconWarningTriangle size={17} className="alert-icon" />
          <div className="alert-body">
            <p className="alert-text">{loadErrorMessage}</p>
            <div className="alert-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleRefreshDirectory()}
                disabled={refreshing}
              >
                <IconRefresh size={14} />
                <span>Tải lại danh sách</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Operational Feedback Banner */}
      {banner ? (
        <div
          className={`alert alert-${banner.tone}`}
          role={banner.tone === 'error' || banner.tone === 'warning' ? 'alert' : 'status'}
          aria-live="polite"
        >
          {banner.tone === 'success' ? (
            <IconCheckCircle size={17} className="alert-icon" />
          ) : banner.tone === 'warning' ? (
            <IconWarningTriangle size={17} className="alert-icon" />
          ) : banner.tone === 'info' ? (
            <IconInfo size={17} className="alert-icon" />
          ) : (
            <IconAlertCircle size={17} className="alert-icon" />
          )}
          <div className="alert-body">
            {banner.title ? <p className="alert-title">{banner.title}</p> : null}
            <p className="alert-text">{banner.message}</p>
            {banner.showReload ? (
              <div className="alert-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleRefreshDirectory()}
                  disabled={refreshing}
                >
                  <IconRefresh size={14} />
                  <span>Tải lại danh sách</span>
                </button>
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setBanner(null)}
            aria-label="Đóng thông báo"
            style={{ padding: '4px 6px', minHeight: '28px' }}
          >
            ×
          </button>
        </div>
      ) : null}

      {/* Two-Tab Navigation Bar ("Kho" & "Nhân viên") */}
      <div className="ws-nav-bar">
        <div className="ws-tablist" role="tablist" aria-label="Mục quản lý kho và nhân viên">
          <button
            ref={warehousesTabRef}
            id={warehousesTabId}
            type="button"
            role="tab"
            className="ws-tab"
            aria-selected={activeTab === 'warehouses'}
            aria-controls={warehousesPanelId}
            tabIndex={activeTab === 'warehouses' ? 0 : -1}
            onClick={() => setActiveTab('warehouses')}
            onKeyDown={(e) => handleTabKeyDown(e, 'warehouses')}
          >
            <IconWarehouse size={15} />
            <span>Kho</span>
            <span className="ws-tab-count">{warehouses.length}</span>
          </button>

          <button
            ref={staffTabRef}
            id={staffTabId}
            type="button"
            role="tab"
            className="ws-tab"
            aria-selected={activeTab === 'staff'}
            aria-controls={staffPanelId}
            tabIndex={activeTab === 'staff' ? 0 : -1}
            onClick={() => setActiveTab('staff')}
            onKeyDown={(e) => handleTabKeyDown(e, 'staff')}
          >
            <IconUsers size={15} />
            <span>Nhân viên</span>
            <span className="ws-tab-count">{staff.length}</span>
          </button>
        </div>

        <div className="ws-nav-meta">
          {unassignedStaffCount > 0 ? (
            <span className="status-pill preview">
              <IconWarningTriangle size={13} />
              <span>{unassignedStaffCount} nhân viên chưa được gán kho</span>
            </span>
          ) : null}
          {refreshing ? (
            <span className="status-pill info" role="status" aria-live="polite">
              <span className="spinner spinner-sm" aria-hidden="true" />
              <span>Đang đồng bộ…</span>
            </span>
          ) : null}
        </div>
      </div>

      {/* =================================================================== */}
      {/* Tab Panel 1: Kho                                                    */}
      {/* =================================================================== */}
      {activeTab === 'warehouses' ? (
        <div
          id={warehousesPanelId}
          role="tabpanel"
          aria-labelledby={warehousesTabId}
          className="surface"
        >
          <div className="card-section-header">
            <div>
              <h2 className="card-section-title">Danh sách kho</h2>
              <p className="card-section-subtitle">
                Mã kho giữ nguyên chữ hoa và chữ thường khi tạo và xuất hiện ngay trong bộ chọn kho khi gán quyền.
              </p>
            </div>
          </div>

          {loading && warehouses.length === 0 ? (
            <div className="loading-box" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              <span>Đang tải danh sách kho…</span>
            </div>
          ) : warehouses.length === 0 && loadErrorMessage ? null : warehouses.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">
                <IconWarehouse size={20} />
              </div>
              <h3 className="empty-title">Chưa có kho</h3>
              <p className="empty-desc">
                Tạo kho đầu tiên của công ty để bắt đầu vận hành nhập xuất và phân quyền nhân viên theo từng kho.
              </p>
              <div style={{ marginTop: 6 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={openCreateWarehouseModal}
                  disabled={directoryBusy}
                >
                  <IconPlus size={15} />
                  <span>Tạo kho</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="ws-desktop-table-wrap">
                <div className="table-scroll">
                  <table className="ws-table">
                    <thead>
                      <tr>
                        <th scope="col">Tên kho</th>
                        <th scope="col">Mã kho</th>
                        <th scope="col" className="ws-col-right">
                          Nhân viên được gán
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {warehouses.map((warehouse) => {
                        const assignedCount = staffCountByWarehouse.get(warehouse.id) ?? 0;
                        return (
                          <tr key={warehouse.id}>
                            <td>
                              <span className="ws-primary-name">{warehouse.name}</span>
                            </td>
                            <td>
                              {renderCodeWithCopy(
                                `wh:${warehouse.id}`,
                                'mã kho',
                                warehouse.id,
                              )}
                            </td>
                            <td className="num">
                              <span
                                className={`ws-staff-count${assignedCount > 0 ? ' active' : ''}`}
                              >
                                {assignedCount > 0
                                  ? `${assignedCount} nhân viên`
                                  : 'Chưa có nhân viên'}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Mobile Cards (<= 767px) */}
              <div className="ws-card-list">
                {warehouses.map((warehouse) => {
                  const assignedCount = staffCountByWarehouse.get(warehouse.id) ?? 0;
                  return (
                    <article key={warehouse.id} className="ws-item-card">
                      <div className="ws-item-card-head">
                        <h3 className="ws-item-card-title">{warehouse.name}</h3>
                        <span
                          className={`ws-staff-count${assignedCount > 0 ? ' active' : ''}`}
                        >
                          {assignedCount > 0
                            ? `${assignedCount} nhân viên`
                            : 'Chưa có nhân viên'}
                        </span>
                      </div>
                      <div className="mobile-kv">
                        <span className="mobile-kv-label">Mã kho</span>
                        <div className="mobile-kv-value">
                          {renderCodeWithCopy(`m-wh:${warehouse.id}`, 'mã kho', warehouse.id)}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </div>
      ) : (
        /* ================================================================= */
        /* Tab Panel 2: Nhân viên                                            */
        /* ================================================================= */
        <div
          id={staffPanelId}
          role="tabpanel"
          aria-labelledby={staffTabId}
          className="surface"
        >
          <div className="card-section-header">
            <div>
              <h2 className="card-section-title">Danh sách nhân viên</h2>
              <p className="card-section-subtitle">
                Mỗi nhân viên có thể nhận vai trò khác nhau tại từng kho và được cập nhật quyền bất cứ lúc nào.
              </p>
            </div>

            {staff.length > 0 ? (
              <div className="ws-toolbar-search">
                <div className="input-wrap ws-search-wrap">
                  <span className="input-leading-icon" aria-hidden="true">
                    <IconSearch size={15} />
                  </span>
                  <input
                    id="ws-staff-search"
                    name="staffSearch"
                    type="search"
                    className="input input-sm has-leading-icon"
                    placeholder="Tìm tên, mã tài khoản hoặc kho…"
                    aria-label="Tìm nhân viên theo tên, mã tài khoản hoặc kho"
                    value={staffSearch}
                    onChange={(event) => setStaffSearch(event.target.value)}
                  />
                </div>
                {staffSearch ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setStaffSearch('')}
                  >
                    Xóa lọc
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Guide admin to Create Warehouse first when company has no warehouses */}
          {!directoryBusy && warehouses.length === 0 ? (
            <div style={{ padding: '14px 16px', borderBottom: staff.length > 0 ? '1px solid var(--border-hairline)' : 'none' }}>
              <div className="alert alert-info" role="note">
                <IconInfo size={17} className="alert-icon" />
                <div className="alert-body">
                  <p className="alert-title">Cần tạo kho trước khi tạo nhân viên</p>
                  <p className="alert-text">
                    Mỗi tài khoản nhân viên mới cần được gán vào ít nhất một kho thuộc công ty. Hãy tạo kho trước rồi quay lại thêm nhân viên.
                  </p>
                  <div className="alert-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setActiveTab('warehouses');
                        openCreateWarehouseModal();
                      }}
                    >
                      <IconPlus size={14} />
                      <span>Tạo kho ngay</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {loading && staff.length === 0 ? (
            <div className="loading-box" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              <span>Đang tải danh sách nhân viên…</span>
            </div>
          ) : staff.length === 0 && loadErrorMessage ? null : staff.length === 0 ? (
            warehouses.length > 0 ? (
              <div className="empty-state">
                <div className="empty-icon">
                  <IconUsers size={20} />
                </div>
                <h3 className="empty-title">Chưa có nhân viên</h3>
                <p className="empty-desc">
                  Tạo tài khoản nhân viên đầu tiên và chọn kho kèm vai trò phù hợp (Chỉ xem, Nhân viên kho hoặc Quản lý kho).
                </p>
                <div style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={openCreateStaffModal}
                    disabled={directoryBusy}
                  >
                    <IconPlus size={15} />
                    <span>Tạo nhân viên</span>
                  </button>
                </div>
              </div>
            ) : null
          ) : filteredStaff.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">
                <IconSearch size={18} />
              </div>
              <h3 className="empty-title">Không tìm thấy nhân viên khớp “{staffSearch.trim()}”</h3>
              <p className="empty-desc">
                Thử kiểm tra lại mã tài khoản hoặc xóa từ khóa tìm kiếm để xem toàn bộ danh sách.
              </p>
              <div style={{ marginTop: 6 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setStaffSearch('')}
                >
                  Hiển thị tất cả nhân viên
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="ws-desktop-table-wrap">
                <div className="table-scroll">
                  <table className="ws-table">
                    <thead>
                      <tr>
                        <th scope="col">Tên nhân viên</th>
                        <th scope="col">Mã tài khoản</th>
                        <th scope="col">Kho và vai trò</th>
                        <th scope="col" className="ws-col-right">
                          Thao tác
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredStaff.map((member) => {
                        const isHighlighted = highlightedStaffId === member.id;
                        return (
                          <tr
                            key={member.id}
                            className={isHighlighted ? 'ws-row-highlight' : undefined}
                          >
                            <td>
                              <span className="ws-primary-name">{member.name}</span>
                            </td>
                            <td>
                              {renderCodeWithCopy(`st:${member.id}`, 'mã tài khoản', member.id)}
                            </td>
                            <td>{renderAssignmentChips(member.assignments)}</td>
                            <td>
                              <div className="ws-row-actions">
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => openEditAssignmentsModal(member)}
                                  disabled={directoryBusy}
                                >
                                  <IconSliders size={14} />
                                  <span>Chỉnh quyền</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Mobile Cards (<= 767px) */}
              <div className="ws-card-list">
                {filteredStaff.map((member) => {
                  const isHighlighted = highlightedStaffId === member.id;
                  return (
                    <article
                      key={member.id}
                      className={`ws-item-card${isHighlighted ? ' ws-row-highlight' : ''}`}
                    >
                      <div className="ws-item-card-head">
                        <h3 className="ws-item-card-title">{member.name}</h3>
                      </div>

                      <div className="mobile-kv">
                        <span className="mobile-kv-label">Mã tài khoản đăng nhập</span>
                        <div className="mobile-kv-value">
                          {renderCodeWithCopy(`m-st:${member.id}`, 'mã tài khoản', member.id)}
                        </div>
                      </div>

                      <div className="mobile-kv">
                        <span className="mobile-kv-label">Kho và vai trò</span>
                        <div className="mobile-kv-value">
                          {renderAssignmentChips(member.assignments)}
                        </div>
                      </div>

                      <div className="ws-item-card-actions">
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => openEditAssignmentsModal(member)}
                          disabled={directoryBusy}
                        >
                          <IconSliders size={15} />
                          <span>Chỉnh quyền</span>
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* Modal 1: Tạo kho                                                    */}
      {/* =================================================================== */}
      {createWarehouseOpen ? (
        <WarehouseStaffModal
          title="Tạo kho"
          subtitle="Kho mới sẽ xuất hiện ngay trong danh sách kho của công ty và bộ chọn phân quyền nhân viên."
          closeLabel="Đóng hộp thoại tạo kho"
          busy={whSubmitting}
          initialFocusRef={whNameRef}
          returnFocusTo={modalTriggerRef.current}
          onClose={closeCreateWarehouseModal}
        >
          <form onSubmit={handleCreateWarehouseSubmit} noValidate>
            <div className="modal-body">
              <div className="field-group">
                <label htmlFor="ws-wh-name" className="field-label">
                  Tên kho
                </label>
                <input
                  ref={whNameRef}
                  id="ws-wh-name"
                  type="text"
                  className="input"
                  value={whName}
                  onChange={(event) => {
                    setWhName(event.target.value);
                    if (whFieldErrors.name) {
                      setWhFieldErrors((prev) => ({ ...prev, name: undefined }));
                    }
                    if (whSubmitError) setWhSubmitError(null);
                  }}
                  placeholder="Ví dụ: Kho Trung tâm"
                  maxLength={DIRECTORY_NAME_MAX_LENGTH}
                  aria-invalid={Boolean(whFieldErrors.name) || undefined}
                  aria-describedby={whFieldErrors.name ? 'ws-wh-name-err' : 'ws-wh-name-hint'}
                  disabled={whSubmitting}
                  required
                />
                {whFieldErrors.name ? (
                  <p id="ws-wh-name-err" className="field-error" role="alert">
                    {whFieldErrors.name}
                  </p>
                ) : (
                  <p id="ws-wh-name-hint" className="field-hint">
                    Tên hiển thị của kho, tối đa {DIRECTORY_NAME_MAX_LENGTH} ký tự.
                  </p>
                )}
              </div>

              <div className="field-group">
                <label htmlFor="ws-wh-id" className="field-label">
                  Mã kho
                </label>
                <input
                  ref={whIdRef}
                  id="ws-wh-id"
                  type="text"
                  className="input code-text"
                  value={whId}
                  onChange={(event) => {
                    setWhId(event.target.value);
                    if (whFieldErrors.id) {
                      setWhFieldErrors((prev) => ({ ...prev, id: undefined }));
                    }
                    if (whSubmitError) setWhSubmitError(null);
                  }}
                  placeholder="Ví dụ: KHO-TRUNG"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={64}
                  aria-invalid={Boolean(whFieldErrors.id) || undefined}
                  aria-describedby={whFieldErrors.id ? 'ws-wh-id-err' : 'ws-wh-id-hint'}
                  disabled={whSubmitting}
                  required
                />
                {whFieldErrors.id ? (
                  <p id="ws-wh-id-err" className="field-error" role="alert">
                    {whFieldErrors.id}
                  </p>
                ) : (
                  <p id="ws-wh-id-hint" className="field-hint">
                    1–64 ký tự, gồm chữ cái không dấu, chữ số, dấu <code>-</code> hoặc{' '}
                    <code>_</code>. Giữ nguyên chữ hoa và chữ thường.
                  </p>
                )}
              </div>

              {whSubmitError ? (
                <div className={`alert alert-${whSubmitError.tone}`} role="alert">
                  {whSubmitError.tone === 'warning' ? (
                    <IconWarningTriangle size={17} className="alert-icon" />
                  ) : (
                    <IconAlertCircle size={17} className="alert-icon" />
                  )}
                  <div className="alert-body">
                    <p className="alert-text">{whSubmitError.message}</p>
                    {whSubmitError.canRetrySame ? (
                      <div className="alert-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={async () => {
                            const fresh = await handleRefreshDirectory();
                            const found = fresh?.warehouses.find(warehouse => warehouse.id === whId.trim() && warehouse.name === whName.trim());
                            if (found) {
                              setCreateWarehouseOpen(false);
                              setBanner({ tone: 'success', message: `Đã tìm thấy kho “${found.name}” (${found.id}) trong danh sách.` });
                              if (onWarehouseCreated) {
                                warehouseToSync.current = found;
                                await syncWarehousePicker();
                              }
                            } else if (fresh) {
                              setWhSubmitError({ tone: 'warning', canRetrySame: false,
                                message: 'Chưa thấy kho khớp với mã và tên đã gửi. Bạn có thể kiểm tra lại thông tin rồi gửi lại.' });
                            }
                          }}
                          disabled={whSubmitting || refreshing}
                        >
                          <IconRefresh size={14} />
                          <span>Tải lại danh sách</span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={closeCreateWarehouseModal}
                disabled={whSubmitting}
              >
                Hủy
              </button>
              <button type="submit" className="btn btn-primary" disabled={whSubmitting}>
                {whSubmitting ? (
                  <>
                    <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                    <span>Đang tạo kho…</span>
                  </>
                ) : whSubmitError?.canRetrySame ? (
                  'Gửi lại cùng mã và tên'
                ) : (
                  'Tạo kho'
                )}
              </button>
            </div>
          </form>
        </WarehouseStaffModal>
      ) : null}

      {/* =================================================================== */}
      {/* Modal 2: Tạo nhân viên                                              */}
      {/* =================================================================== */}
      {createStaffOpen ? (
        <WarehouseStaffModal
          title="Tạo nhân viên"
          subtitle="Tạo tài khoản đăng nhập cho nhân viên và gán vai trò tại một hoặc nhiều kho của công ty."
          closeLabel="Đóng hộp thoại tạo nhân viên"
          busy={staffSubmitting || refreshing}
          initialFocusRef={staffNameRef}
          returnFocusTo={modalTriggerRef.current}
          onClose={closeCreateStaffModal}
          wide
        >
          <form onSubmit={handleCreateStaffSubmit} noValidate>
            <div className="modal-body">
              <div className="field-group">
                <label htmlFor="ws-staff-name" className="field-label">
                  Tên nhân viên
                </label>
                <input
                  ref={staffNameRef}
                  id="ws-staff-name"
                  type="text"
                  className="input"
                  value={staffName}
                  onChange={(event) => {
                    setStaffName(event.target.value);
                    if (staffFieldErrors.name) {
                      setStaffFieldErrors((prev) => ({ ...prev, name: undefined }));
                    }
                    if (staffSubmitError) setStaffSubmitError(null);
                  }}
                  placeholder="Ví dụ: Nguyễn An"
                  maxLength={DIRECTORY_NAME_MAX_LENGTH}
                  aria-invalid={Boolean(staffFieldErrors.name) || undefined}
                  aria-describedby={
                    staffFieldErrors.name ? 'ws-staff-name-err' : 'ws-staff-name-hint'
                  }
                  disabled={staffSubmitting}
                  required
                />
                {staffFieldErrors.name ? (
                  <p id="ws-staff-name-err" className="field-error" role="alert">
                    {staffFieldErrors.name}
                  </p>
                ) : (
                  <p id="ws-staff-name-hint" className="field-hint">
                    Tên hiển thị của nhân viên, tối đa {DIRECTORY_NAME_MAX_LENGTH} ký tự.
                  </p>
                )}
              </div>

              <div className="field-group">
                <label htmlFor="ws-staff-id" className="field-label">
                  Mã tài khoản
                </label>
                <input
                  ref={staffIdRef}
                  id="ws-staff-id"
                  type="text"
                  className="input code-text"
                  value={staffId}
                  onChange={(event) => {
                    setStaffId(event.target.value);
                    if (staffFieldErrors.id) {
                      setStaffFieldErrors((prev) => ({ ...prev, id: undefined }));
                    }
                    if (staffSubmitError) setStaffSubmitError(null);
                  }}
                  placeholder="Ví dụ: nv-a-thu"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={64}
                  aria-invalid={Boolean(staffFieldErrors.id) || undefined}
                  aria-describedby={staffFieldErrors.id ? 'ws-staff-id-err' : 'ws-staff-id-hint'}
                  disabled={staffSubmitting}
                  required
                />
                {staffFieldErrors.id ? (
                  <p id="ws-staff-id-err" className="field-error" role="alert">
                    {staffFieldErrors.id}
                  </p>
                ) : (
                  <p id="ws-staff-id-hint" className="field-hint">
                    1–64 ký tự, gồm chữ cái không dấu, chữ số, dấu <code>-</code> hoặc{' '}
                    <code>_</code>. Dùng chung tại cổng đăng nhập nên cần duy nhất.
                  </p>
                )}
              </div>

              <div className="field-group">
                <div className="ws-field-meta-row">
                  <label htmlFor="ws-staff-password" className="field-label">
                    Mật khẩu ban đầu
                  </label>
                  {staffPassword ? (
                    <span
                      className={`ws-pwd-meter${
                        staffPasswordOverBytes ? ' over' : staffPasswordReady ? ' ready' : ''
                      }`}
                    >
                      {staffPasswordOverBytes
                        ? `${staffPasswordBytes}/${DIRECTORY_PASSWORD_MAX_BYTES} byte`
                        : `${staffPassword.length}/${DIRECTORY_PASSWORD_MIN_LENGTH}+ ký tự`}
                    </span>
                  ) : null}
                </div>
                <div className="input-wrap">
                  <input
                    ref={staffPasswordRef}
                    id="ws-staff-password"
                    type={showStaffPassword ? 'text' : 'password'}
                    className="input has-trailing-btn"
                    autoComplete="new-password"
                    placeholder="Nhập mật khẩu ban đầu (tối thiểu 12 ký tự)"
                    value={staffPassword}
                    onChange={(event) => {
                      setStaffPassword(event.target.value);
                      if (staffFieldErrors.password) {
                        setStaffFieldErrors((prev) => ({ ...prev, password: undefined }));
                      }
                      if (staffSubmitError) setStaffSubmitError(null);
                    }}
                    aria-invalid={Boolean(staffFieldErrors.password) || undefined}
                    aria-describedby={
                      staffFieldErrors.password ? 'ws-staff-pwd-err' : 'ws-staff-pwd-hint'
                    }
                    disabled={staffSubmitting}
                    required
                  />
                  <button
                    type="button"
                    className="input-trailing-btn"
                    onClick={() => setShowStaffPassword((prev) => !prev)}
                    aria-label={showStaffPassword ? 'Ẩn mật khẩu ban đầu' : 'Hiện mật khẩu ban đầu'}
                    aria-pressed={showStaffPassword}
                    title={showStaffPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                    disabled={staffSubmitting}
                  >
                    {showStaffPassword ? <IconEyeOff size={18} /> : <IconEye size={18} />}
                  </button>
                </div>
                {staffFieldErrors.password ? (
                  <p id="ws-staff-pwd-err" className="field-error" role="alert">
                    {staffFieldErrors.password}
                  </p>
                ) : (
                  <p id="ws-staff-pwd-hint" className="field-hint">
                    Tối thiểu {DIRECTORY_PASSWORD_MIN_LENGTH} ký tự, tối đa{' '}
                    {DIRECTORY_PASSWORD_MAX_BYTES} byte UTF-8. Giữ nguyên cả khoảng trắng nếu có và tự xóa khi đóng biểu mẫu.
                  </p>
                )}
              </div>

              <div ref={staffAssignmentsRef} tabIndex={-1} className="field-group">
                {renderAssignmentRowsEditor(staffDraftAssignments, setStaffDraftAssignments, {
                  allowEmpty: false,
                  disabled: staffSubmitting,
                  idPrefix: 'ws-create-assign',
                })}
                {staffFieldErrors.assignments ? (
                  <p className="field-error" role="alert">
                    {staffFieldErrors.assignments}
                  </p>
                ) : null}
              </div>

              {staffCreationToCheck || staffSubmitError ? (
                <div className={`alert alert-${staffSubmitError?.tone ?? 'warning'}`} role="alert">
                  {staffSubmitError?.tone !== 'error' ? (
                    <IconWarningTriangle size={17} className="alert-icon" />
                  ) : (
                    <IconAlertCircle size={17} className="alert-icon" />
                  )}
                  <div className="alert-body">
                    <p className="alert-text">
                      {staffSubmitError?.message ?? 'Chưa xác nhận được kết quả tạo nhân viên. Hãy tải lại danh sách và tìm theo mã tài khoản trước khi gửi lại.'}
                    </p>
                    {staffCreationToCheck ? (
                      <div className="alert-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() =>
                            void handleReloadAndFindStaff(staffCreationToCheck)
                          }
                          disabled={staffSubmitting || refreshing}
                        >
                          <IconRefresh size={14} />
                          <span>Tải lại và tìm theo mã “{staffCreationToCheck}”</span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={closeCreateStaffModal}
                disabled={staffSubmitting || refreshing}
              >
                Hủy
              </button>
              <button type="submit" className="btn btn-primary" disabled={staffSubmitting || refreshing || Boolean(staffCreationToCheck)}>
                {staffSubmitting ? (
                  <>
                    <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                    <span>Đang tạo nhân viên…</span>
                  </>
                ) : (
                  'Tạo nhân viên'
                )}
              </button>
            </div>
          </form>
        </WarehouseStaffModal>
      ) : null}

      {/* =================================================================== */}
      {/* Modal 3: Chỉnh quyền theo kho                                       */}
      {/* =================================================================== */}
      {editingStaff ? (
        <WarehouseStaffModal
          title="Chỉnh quyền theo kho"
          subtitle="Thêm kho, đổi vai trò tại từng kho hoặc rút quyền kho của nhân viên."
          closeLabel="Đóng hộp thoại chỉnh quyền nhân viên"
          busy={editSubmitting || editReloadingRecord}
          returnFocusTo={modalTriggerRef.current}
          onClose={closeEditAssignmentsModal}
          wide
        >
          <form onSubmit={handleEditAssignmentsSubmit} noValidate>
            <div className="modal-body">
              <div className="ws-staff-banner">
                <div>
                  <div className="mobile-kv-label">Nhân viên đang chỉnh</div>
                  <div className="ws-staff-banner-name">{editingStaff.name}</div>
                </div>
                <div>
                  <div className="mobile-kv-label">Mã tài khoản</div>
                  <code className="ws-code-chip code-text">{editingStaff.id}</code>
                </div>
              </div>

              {editSubmitError?.requiresReload ? (
                <div className="alert alert-warning" role="alert">
                  <IconWarningTriangle size={17} className="alert-icon" />
                  <div className="alert-body">
                    <p className="alert-title">Cần kiểm tra lại quyền nhân viên</p>
                    <p className="alert-text">{editSubmitError.message}</p>
                    <div className="alert-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void handleReloadConflictingStaff()}
                        disabled={editReloadingRecord}
                      >
                        {editReloadingRecord ? (
                          <>
                            <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                            <span>Đang tải hồ sơ mới…</span>
                          </>
                        ) : (
                          <>
                            <IconRefresh size={14} />
                            <span>Tải hồ sơ mới nhất</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Post-reload side-by-side comparison before admin re-confirms */}
              {editConflictServerRecord ? (
                <div ref={editComparisonRef} className="ws-conflict-box" role="status" aria-live="polite" tabIndex={-1}>
                  <div className="ws-field-meta-row">
                    <strong style={{ fontSize: '13px', color: 'var(--info-text)' }}>
                      Đã tải hồ sơ mới nhất — hãy đối chiếu trước khi xác nhận lưu
                    </strong>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setEditDraftAssignments(toDraftRows(editConflictServerRecord.assignments));
                        setEditConfirmRevokeAll(false);
                      }}
                      disabled={editSubmitting}
                    >
                      Dùng quyền mới nhất từ máy chủ
                    </button>
                  </div>

                  <div className="ws-conflict-grid">
                    <div className="ws-conflict-col">
                      <span className="ws-conflict-col-title">Quyền hiện tại trên máy chủ</span>
                      {renderAssignmentChips(editConflictServerRecord.assignments)}
                    </div>
                    <div className="ws-conflict-col">
                      <span className="ws-conflict-col-title">Quyền bạn chuẩn bị lưu</span>
                      {renderAssignmentChips(
                        editDraftAssignments.map(({ warehouseId, role }) => ({
                          warehouseId,
                          role,
                        })),
                      )}
                    </div>
                  </div>
                  {assignmentsMatch(
                    editConflictServerRecord.assignments,
                    editDraftAssignments.map(({ warehouseId, role }) => ({
                      warehouseId,
                      role,
                    })),
                  ) ? (
                    <p className="field-hint" style={{ color: 'var(--info-text)' }}>
                      Lựa chọn hiện tại đang giống với quyền mới nhất trên máy chủ.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {warehouses.length === 0 ? (
                <div className="alert alert-info" role="note">
                  <IconInfo size={17} className="alert-icon" />
                  <div className="alert-body">
                    <p className="alert-text">
                      Công ty chưa có kho nào để gán thêm. Bạn có thể tạo kho trước ở mục Kho.
                    </p>
                  </div>
                </div>
              ) : null}

              {renderAssignmentRowsEditor(editDraftAssignments, setEditDraftAssignments, {
                allowEmpty: true,
                disabled:
                  editSubmitting ||
                  editReloadingRecord ||
                  Boolean(editSubmitError?.requiresReload),
                idPrefix: 'ws-edit-assign',
              })}

              {editValidationError ? (
                <p className="field-error" role="alert">
                  {editValidationError}
                </p>
              ) : null}

              {/* Explicit confirmation step when revoking ALL warehouse assignments */}
              {editConfirmRevokeAll ? (
                <div className="ws-revoke-panel" role="alert">
                  <p className="ws-revoke-title">
                    <IconAlertCircle size={17} />
                    <span>Xác nhận rút toàn bộ quyền kho</span>
                  </p>
                  <p className="ws-revoke-text">
                    Bạn đang bỏ toàn bộ kho của nhân viên{' '}
                    <strong>{editingStaff.name}</strong> (<code className="code-text">{editingStaff.id}</code>). Sau khi lưu, nhân viên sẽ{' '}
                    <strong>mất quyền đăng nhập</strong> vào HTMart RFID cho tới khi quản trị công ty cấp lại ít nhất một quyền kho.
                  </p>
                  <div className="ws-revoke-actions">
                    <button
                      ref={editRevokeConfirmBtnRef}
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => void commitAssignmentsUpdate([])}
                      disabled={editSubmitting}
                    >
                      {editSubmitting ? (
                        <>
                          <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                          <span>Đang rút quyền…</span>
                        </>
                      ) : (
                        'Xác nhận rút toàn bộ quyền'
                      )}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setEditConfirmRevokeAll(false)}
                      disabled={editSubmitting}
                    >
                      Quay lại chỉnh sửa
                    </button>
                  </div>
                </div>
              ) : null}

              {editSubmitError && !editSubmitError.requiresReload ? (
                <div className={`alert alert-${editSubmitError.tone}`} role="alert">
                  {editSubmitError.tone === 'warning' ? (
                    <IconWarningTriangle size={17} className="alert-icon" />
                  ) : (
                    <IconAlertCircle size={17} className="alert-icon" />
                  )}
                  <div className="alert-body">
                    <p className="alert-text">{editSubmitError.message}</p>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={closeEditAssignmentsModal}
                disabled={editSubmitting || editReloadingRecord}
              >
                Hủy
              </button>

              {!editConfirmRevokeAll ? (
                <button
                  type="submit"
                  className={`btn ${
                    editDraftAssignments.length === 0 ? 'btn-danger' : 'btn-primary'
                  }`}
                  disabled={
                    editSubmitting ||
                    editReloadingRecord ||
                    Boolean(editSubmitError?.requiresReload)
                  }
                >
                  {editSubmitting ? (
                    <>
                      <span className="spinner spinner-sm spinner-light" aria-hidden="true" />
                      <span>Đang lưu phân quyền…</span>
                    </>
                  ) : editDraftAssignments.length === 0 ? (
                    'Rút toàn bộ quyền…'
                  ) : editConflictServerRecord ? (
                    'Xác nhận lưu thay đổi'
                  ) : (
                    'Lưu phân quyền'
                  )}
                </button>
              ) : null}
            </div>
          </form>
        </WarehouseStaffModal>
      ) : null}
    </section>
  );
}
