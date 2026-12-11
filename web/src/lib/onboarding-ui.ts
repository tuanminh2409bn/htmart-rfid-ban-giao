import { ApiError } from './errors.ts';
import { onboardingStatusLabels } from './onboarding.ts';
import type {
  ActivateOnboardingRequest,
  CreateOnboardingCustomerRequest,
  OnboardingCustomerStatus,
} from './types';

export const CUSTOMER_NAME_MAX_LENGTH = 120;
export const CUSTOMER_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
export const ADMIN_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_BYTES = 256;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

export type OnboardingStatusPillClass = 'info' | 'accent' | 'preview' | 'error' | 'approved';

export interface OnboardingStatusMeta {
  label: string;
  pillClass: OnboardingStatusPillClass;
  hint: string;
}

export const ONBOARDING_STATUS_META: Record<OnboardingCustomerStatus, OnboardingStatusMeta> = {
  preparing: {
    label: onboardingStatusLabels.preparing,
    pillClass: 'info',
    hint: 'Đang khởi tạo dữ liệu khách hàng. Chưa thể cấp Key.',
  },
  'awaiting-key': {
    label: onboardingStatusLabels['awaiting-key'],
    pillClass: 'accent',
    hint: 'Hồ sơ đã sẵn sàng để cấp Key sử dụng.',
  },
  'awaiting-activation': {
    label: onboardingStatusLabels['awaiting-activation'],
    pillClass: 'preview',
    hint: 'Đã cấp Key sử dụng, chờ quản trị viên kích hoạt.',
  },
  'key-expired': {
    label: onboardingStatusLabels['key-expired'],
    pillClass: 'error',
    hint: 'Key chưa sử dụng đã hết hạn. Cần cấp lại Key mới.',
  },
  active: {
    label: onboardingStatusLabels.active,
    pillClass: 'approved',
    hint: 'Khách hàng còn thời hạn sử dụng.',
  },
  'access-expired': {
    label: onboardingStatusLabels['access-expired'],
    pillClass: 'error',
    hint: 'Khách hàng cần mua Key mới từ HTMart và kích hoạt để tiếp tục.',
  },
};

export function parseOnboardingExpiry(value: string): string | null {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null;
  const time = new Date(value + ':00+07:00');
  if (!Number.isFinite(time.getTime())) return null;
  const vietnamTime = new Date(time.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 16);
  return vietnamTime === value ? time.toISOString() : null;
}

export interface CreateCustomerFieldErrors {
  name?: string;
  id?: string;
  adminId?: string;
}

export type CreateCustomerValidationResult =
  | { ok: true; payload: CreateOnboardingCustomerRequest }
  | { ok: false; errors: CreateCustomerFieldErrors; firstField: keyof CreateCustomerFieldErrors };

export function validateCreateCustomerInput(input: {
  name: string;
  id: string;
  adminId: string;
}): CreateCustomerValidationResult {
  const errors: CreateCustomerFieldErrors = {};
  const trimmedName = input.name.trim();
  const trimmedId = input.id.trim();
  const trimmedAdminId = input.adminId.trim();

  if (!trimmedName) {
    errors.name = 'Vui lòng nhập tên khách hàng.';
  } else if (trimmedName.length > CUSTOMER_NAME_MAX_LENGTH) {
    errors.name = `Tên khách hàng tối đa ${CUSTOMER_NAME_MAX_LENGTH} ký tự.`;
  } else if (CONTROL_CHAR_PATTERN.test(input.name)) {
    errors.name = 'Tên khách hàng không được chứa ký tự điều khiển.';
  }

  if (!trimmedId) {
    errors.id = 'Vui lòng nhập mã khách hàng.';
  } else if (!CUSTOMER_ID_PATTERN.test(trimmedId)) {
    errors.id =
      'Mã khách hàng gồm 2–32 ký tự, bắt đầu bằng chữ cái thường (a–z), chỉ dùng chữ thường không dấu, số và dấu gạch ngang (-).';
  }

  if (!trimmedAdminId) {
    errors.adminId = 'Vui lòng nhập mã quản trị viên đầu tiên.';
  } else if (!ADMIN_ID_PATTERN.test(trimmedAdminId)) {
    errors.adminId =
      'Mã quản trị viên gồm 1–64 ký tự, chỉ dùng chữ cái không dấu, số, dấu gạch ngang (-) và dấu gạch dưới (_).';
  }

  const order: (keyof CreateCustomerFieldErrors)[] = ['name', 'id', 'adminId'];
  const firstField = order.find((field) => Boolean(errors[field]));
  if (firstField) {
    return { ok: false, errors, firstField };
  }

  return {
    ok: true,
    payload: {
      name: trimmedName,
      id: trimmedId,
      adminId: trimmedAdminId,
    },
  };
}

export interface ActivationFieldErrors {
  customerId?: string;
  adminId?: string;
  key?: string;
  password?: string;
  confirmPassword?: string;
}

export type ActivationValidationResult =
  | { ok: true; payload: ActivateOnboardingRequest }
  | { ok: false; errors: ActivationFieldErrors; firstField: keyof ActivationFieldErrors };

export function measureUtf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function validateActivationInput(input: {
  customerId: string;
  adminId: string;
  key: string;
  password: string;
  confirmPassword: string;
}): ActivationValidationResult {
  const errors: ActivationFieldErrors = {};
  const trimmedCustomerId = input.customerId.trim();
  const trimmedAdminId = input.adminId.trim();
  const trimmedKey = input.key.trim();
  const { password, confirmPassword } = input;

  if (!trimmedCustomerId) {
    errors.customerId = 'Vui lòng nhập mã khách hàng.';
  } else if (!CUSTOMER_ID_PATTERN.test(trimmedCustomerId)) {
    errors.customerId =
      'Mã khách hàng gồm 2–32 ký tự, bắt đầu bằng chữ cái thường, chỉ gồm chữ thường không dấu, số và dấu gạch ngang (-).';
  }

  if (!trimmedAdminId) {
    errors.adminId = 'Vui lòng nhập mã tài khoản quản trị.';
  } else if (!ADMIN_ID_PATTERN.test(trimmedAdminId)) {
    errors.adminId =
      'Mã tài khoản gồm 1–64 ký tự, chỉ gồm chữ cái không dấu, số, dấu gạch ngang (-) và dấu gạch dưới (_).';
  }

  if (!trimmedKey) {
    errors.key = 'Vui lòng nhập hoặc dán Key sử dụng do HTMart bàn giao.';
  } else if (/\s/.test(trimmedKey)) {
    errors.key = 'Key sử dụng không chứa khoảng trắng ở giữa. Hãy kiểm tra lại chuỗi vừa dán.';
  }

  if (!password) {
    errors.password = 'Vui lòng nhập mật khẩu mới.';
  } else if (password.length < PASSWORD_MIN_LENGTH) {
    errors.password = `Mật khẩu mới cần tối thiểu ${PASSWORD_MIN_LENGTH} ký tự (hiện có ${password.length} ký tự).`;
  } else if (measureUtf8Bytes(password) > PASSWORD_MAX_BYTES) {
    errors.password = `Mật khẩu mới vượt quá giới hạn ${PASSWORD_MAX_BYTES} byte.`;
  }

  if (!confirmPassword) {
    errors.confirmPassword = 'Vui lòng nhập lại mật khẩu mới để đối chiếu.';
  } else if (confirmPassword !== password) {
    errors.confirmPassword = 'Hai mật khẩu chưa khớp. Vui lòng kiểm tra lại.';
  }

  const order: (keyof ActivationFieldErrors)[] = [
    'customerId',
    'adminId',
    'key',
    'password',
    'confirmPassword',
  ];
  const firstField = order.find((field) => Boolean(errors[field]));
  if (firstField) {
    return { ok: false, errors, firstField };
  }

  return {
    ok: true,
    payload: {
      customerId: trimmedCustomerId,
      adminId: trimmedAdminId,
      key: trimmedKey,
      password,
    },
  };
}

export function isOnboardingUnauthorizedError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 401 || error.code === 'AUTH_REQUIRED')
  );
}

export function isOnboardingForbiddenError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 403 || error.code === 'FORBIDDEN')
  );
}

export function isOnboardingRetryableError(error: unknown): boolean {
  return error instanceof SyntaxError || (error instanceof ApiError && error.isRetryable);
}

export function getOnboardingErrorCode(error: unknown): string | null {
  return error instanceof ApiError ? error.code : null;
}

export function formatOnboardingDateTimeVi(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}
