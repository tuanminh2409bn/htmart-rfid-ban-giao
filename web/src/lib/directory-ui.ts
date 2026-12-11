import { ApiError, formatApiError } from './errors.ts';
import type {
  CreateDirectoryStaff,
  DirectoryWarehouse,
  WarehouseAssignment,
  WarehouseStaffRole,
} from './types';

export const DIRECTORY_NAME_MAX_LENGTH = 120;
export const DIRECTORY_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const DIRECTORY_PASSWORD_MIN_LENGTH = 12;
export const DIRECTORY_PASSWORD_MAX_BYTES = 256;
export const DIRECTORY_MAX_ASSIGNMENTS = 100;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

export interface WarehouseRoleMeta {
  role: WarehouseStaffRole;
  label: string;
  description: string;
  chipClass: 'viewer' | 'operator' | 'manager';
}

export const WAREHOUSE_ROLE_OPTIONS: WarehouseRoleMeta[] = [
  {
    role: 'viewer',
    label: 'Chỉ xem',
    description: 'Xem dữ liệu tại kho được gán.',
    chipClass: 'viewer',
  },
  {
    role: 'operator',
    label: 'Nhân viên kho',
    description: 'Thao tác nghiệp vụ thuộc phạm vi kho được gán.',
    chipClass: 'operator',
  },
  {
    role: 'manager',
    label: 'Quản lý kho',
    description: 'Có thêm quyền duyệt và chốt nghiệp vụ được phép tại kho đó.',
    chipClass: 'manager',
  },
];

export const WAREHOUSE_ROLE_META: Record<WarehouseStaffRole, WarehouseRoleMeta> = {
  viewer: WAREHOUSE_ROLE_OPTIONS[0],
  operator: WAREHOUSE_ROLE_OPTIONS[1],
  manager: WAREHOUSE_ROLE_OPTIONS[2],
};

export function measureDirectoryUtf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

export interface CreateWarehouseFieldErrors {
  name?: string;
  id?: string;
}

export type CreateWarehouseValidationResult =
  | { ok: true; payload: DirectoryWarehouse }
  | { ok: false; errors: CreateWarehouseFieldErrors; firstField: keyof CreateWarehouseFieldErrors };

export function validateCreateWarehouseInput(input: {
  name: string;
  id: string;
}): CreateWarehouseValidationResult {
  const errors: CreateWarehouseFieldErrors = {};
  const trimmedName = input.name.trim();
  const trimmedId = input.id.trim();

  if (!trimmedName) {
    errors.name = 'Vui lòng nhập tên kho.';
  } else if (trimmedName.length > DIRECTORY_NAME_MAX_LENGTH) {
    errors.name = `Tên kho tối đa ${DIRECTORY_NAME_MAX_LENGTH} ký tự.`;
  } else if (CONTROL_CHAR_PATTERN.test(input.name)) {
    errors.name = 'Tên kho không được chứa ký tự điều khiển.';
  }

  if (!trimmedId) {
    errors.id = 'Vui lòng nhập mã kho.';
  } else if (!DIRECTORY_ID_PATTERN.test(trimmedId)) {
    errors.id =
      'Mã kho gồm 1–64 ký tự, chỉ dùng chữ cái không dấu, chữ số, dấu gạch ngang (-) hoặc gạch dưới (_).';
  }

  const order: (keyof CreateWarehouseFieldErrors)[] = ['name', 'id'];
  const firstField = order.find((field) => Boolean(errors[field]));
  if (firstField) {
    return { ok: false, errors, firstField };
  }

  return {
    ok: true,
    payload: {
      id: trimmedId,
      name: trimmedName,
    },
  };
}

export interface AssignmentDraftRow {
  rowKey: string;
  warehouseId: string;
  role: WarehouseStaffRole;
}

export type AssignmentsValidationResult =
  | { ok: true; assignments: WarehouseAssignment[] }
  | { ok: false; error: string };

export function validateWarehouseAssignments(
  rows: Pick<AssignmentDraftRow, 'warehouseId' | 'role'>[],
  warehouses: DirectoryWarehouse[],
  options: { allowEmpty: boolean },
): AssignmentsValidationResult {
  if (!options.allowEmpty && rows.length === 0) {
    return { ok: false, error: 'Cần gán ít nhất một kho và vai trò cho nhân viên mới.' };
  }
  if (rows.length > DIRECTORY_MAX_ASSIGNMENTS) {
    return {
      ok: false,
      error: `Mỗi hồ sơ nhân viên có tối đa ${DIRECTORY_MAX_ASSIGNMENTS} mục phân quyền kho.`,
    };
  }

  const validWarehouseIds = new Set(warehouses.map((w) => w.id));
  const seen = new Set<string>();
  const validRoles = new Set<WarehouseStaffRole>(['viewer', 'operator', 'manager']);
  const normalized: WarehouseAssignment[] = [];

  for (const row of rows) {
    if (!row.warehouseId) {
      return { ok: false, error: 'Vui lòng chọn kho cho từng dòng phân quyền.' };
    }
    if (!validWarehouseIds.has(row.warehouseId)) {
      return {
        ok: false,
        error: `Kho “${row.warehouseId}” không còn trong danh sách kho công ty. Hãy tải lại danh sách.`,
      };
    }
    if (seen.has(row.warehouseId)) {
      return {
        ok: false,
        error: `Kho “${row.warehouseId}” bị chọn trùng. Mỗi kho chỉ xuất hiện một lần cho cùng nhân viên.`,
      };
    }
    if (!validRoles.has(row.role)) {
      return { ok: false, error: 'Vui lòng chọn vai trò hợp lệ cho từng kho.' };
    }
    seen.add(row.warehouseId);
    normalized.push({ warehouseId: row.warehouseId, role: row.role });
  }

  return { ok: true, assignments: normalized };
}

export interface CreateStaffFieldErrors {
  name?: string;
  id?: string;
  password?: string;
  assignments?: string;
}

export type CreateStaffValidationResult =
  | { ok: true; payload: CreateDirectoryStaff }
  | { ok: false; errors: CreateStaffFieldErrors; firstField: keyof CreateStaffFieldErrors };

export function validateCreateStaffInput(
  input: {
    name: string;
    id: string;
    password: string;
    assignments: Pick<AssignmentDraftRow, 'warehouseId' | 'role'>[];
  },
  warehouses: DirectoryWarehouse[],
): CreateStaffValidationResult {
  const errors: CreateStaffFieldErrors = {};
  const trimmedName = input.name.trim();
  const trimmedId = input.id.trim();
  // Preserve password verbatim, including leading/trailing whitespace.
  const { password } = input;

  if (!trimmedName) {
    errors.name = 'Vui lòng nhập tên nhân viên.';
  } else if (trimmedName.length > DIRECTORY_NAME_MAX_LENGTH) {
    errors.name = `Tên nhân viên tối đa ${DIRECTORY_NAME_MAX_LENGTH} ký tự.`;
  } else if (CONTROL_CHAR_PATTERN.test(input.name)) {
    errors.name = 'Tên nhân viên không được chứa ký tự điều khiển.';
  }

  if (!trimmedId) {
    errors.id = 'Vui lòng nhập mã tài khoản đăng nhập.';
  } else if (!DIRECTORY_ID_PATTERN.test(trimmedId)) {
    errors.id =
      'Mã tài khoản gồm 1–64 ký tự, chỉ dùng chữ cái không dấu, chữ số, dấu gạch ngang (-) hoặc gạch dưới (_).';
  }

  if (!password) {
    errors.password = 'Vui lòng nhập mật khẩu ban đầu.';
  } else if (password.length < DIRECTORY_PASSWORD_MIN_LENGTH) {
    errors.password = `Mật khẩu ban đầu cần tối thiểu ${DIRECTORY_PASSWORD_MIN_LENGTH} ký tự (hiện có ${password.length} ký tự).`;
  } else if (measureDirectoryUtf8Bytes(password) > DIRECTORY_PASSWORD_MAX_BYTES) {
    errors.password = `Mật khẩu ban đầu vượt quá giới hạn ${DIRECTORY_PASSWORD_MAX_BYTES} byte UTF-8.`;
  }

  const assignmentCheck = validateWarehouseAssignments(input.assignments, warehouses, {
    allowEmpty: false,
  });
  if (!assignmentCheck.ok) {
    errors.assignments = assignmentCheck.error;
  }

  const order: (keyof CreateStaffFieldErrors)[] = ['name', 'id', 'password', 'assignments'];
  const firstField = order.find((field) => Boolean(errors[field]));
  if (firstField) {
    return { ok: false, errors, firstField };
  }

  return {
    ok: true,
    payload: {
      id: trimmedId,
      name: trimmedName,
      password,
      assignments: assignmentCheck.ok ? assignmentCheck.assignments : [],
    },
  };
}

export function isDirectoryLicenseExpiredError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'LICENSE_EXPIRED';
}

export function isDirectoryUnauthorizedError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 401 || error.code === 'AUTH_REQUIRED')
  );
}

export function isDirectoryForbiddenError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.code === 'LICENSE_EXPIRED') return false;
  return error.status === 403 || error.code === 'FORBIDDEN';
}

export function isDirectoryRetryableError(error: unknown): boolean {
  return error instanceof SyntaxError || (error instanceof ApiError && error.isRetryable);
}

export function getDirectoryErrorCode(error: unknown): string | null {
  return error instanceof ApiError ? error.code : null;
}

export type DirectoryErrorAction = 'list' | 'createWarehouse' | 'createStaff' | 'updateAssignments';

export function formatDirectoryError(error: unknown, action: DirectoryErrorAction): string {
  if (isDirectoryRetryableError(error)) {
    switch (action) {
      case 'list':
        return 'Chưa tải được danh sách kho và nhân viên do mất phản hồi. Hãy tải lại khi kết nối ổn định.';
      case 'createWarehouse':
        return 'Chưa xác nhận được kết quả tạo kho. Hãy tải lại danh sách để kiểm tra; gửi lại đúng mã và tên này sẽ trả về cùng kho.';
      case 'createStaff':
        return 'Chưa xác nhận được kết quả tạo nhân viên. Hãy tải lại danh sách và tìm theo mã tài khoản trước khi gửi lại.';
      case 'updateAssignments':
        return 'Chưa xác nhận được kết quả cập nhật quyền. Hãy tải lại hồ sơ nhân viên để kiểm tra trạng thái mới nhất.';
    }
  }

  if (isDirectoryLicenseExpiredError(error)) {
    return 'Quyền sử dụng HTMart RFID đã hết hạn. Vui lòng liên hệ HTMart để mua Key mới, rồi nhập Key gia hạn.';
  }

  if (isDirectoryUnauthorizedError(error)) {
    return 'Phiên đăng nhập đã hết hạn hoặc bị thu hồi. Vui lòng đăng nhập lại.';
  }

  if (isDirectoryForbiddenError(error)) {
    return 'Tài khoản hiện tại không có quyền quản lý danh sách kho và nhân viên công ty.';
  }

  if (error instanceof ApiError) {
    switch (error.code) {
      case 'WAREHOUSE_ID_IN_USE':
        return 'Mã kho này đã tồn tại trong công ty với tên khác. Kiểm tra danh sách kho hoặc đổi mã khác.';
      case 'STAFF_ID_IN_USE':
        return 'Mã tài khoản đã được sử dụng.';
      case 'STAFF_STATE_CHANGED':
      case 'INVALID_STAFF_VERSION':
        return 'Quyền nhân viên đã được cập nhật ở phiên khác. Hãy tải hồ sơ mới để đối chiếu trước khi lưu.';
      case 'INVALID_DIRECTORY_NAME':
      case 'INVALID_WAREHOUSE_ASSIGNMENTS':
      case 'INVALID_STAFF_PASSWORD':
      case 'STAFF_NOT_FOUND':
      case 'INVALID_ID':
        return formatApiError(error, 'general');
      default:
        return formatApiError(error, 'general');
    }
  }

  return 'Chưa thực hiện được thao tác. Vui lòng thử lại.';
}

export function assignmentsMatch(
  left: WarehouseAssignment[],
  right: WarehouseAssignment[],
): boolean {
  if (left.length !== right.length) return false;
  const byWarehouse = new Map(left.map((item) => [item.warehouseId, item.role]));
  for (const item of right) {
    if (byWarehouse.get(item.warehouseId) !== item.role) return false;
  }
  return true;
}
