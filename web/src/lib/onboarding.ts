import { ApiError, formatApiError } from './errors.ts';
import type { OnboardingCustomerStatus } from './types';

export const onboardingStatusLabels: Record<OnboardingCustomerStatus, string> = {
  preparing: 'Đang chuẩn bị',
  'awaiting-key': 'Chờ cấp Key',
  'awaiting-activation': 'Chờ kích hoạt',
  'key-expired': 'Key đã hết hạn',
  active: 'Đã kích hoạt',
  'access-expired': 'Quyền sử dụng đã hết hạn',
};

const recoveryMessages = {
  login: 'Kiểm tra kết nối rồi đăng nhập lại.',
  list: 'Tải lại danh sách khi kết nối ổn định.',
  create: 'Kiểm tra danh sách khách hàng. Nếu hồ sơ vẫn đang chuẩn bị, hãy gửi lại cùng thông tin.',
  issue: 'Tải lại hồ sơ rồi chọn Xem Key để kiểm tra Key đang chờ.',
  viewKey: 'Kiểm tra kết nối rồi thử xem lại Key.',
  revoke: 'Tải lại hồ sơ để kiểm tra Key đã được thu hồi chưa.',
  activate: 'Khi kết nối ổn định, hãy thử đăng nhập bằng mật khẩu vừa đặt để kiểm tra kết quả.',
};

export function formatOnboardingError(error: unknown, action: keyof typeof recoveryMessages): string {
  if (error instanceof SyntaxError || (error instanceof ApiError && error.isRetryable)) {
    return `Chưa xác nhận được kết quả. ${recoveryMessages[action]}`;
  }
  if (!(error instanceof ApiError)) return 'Chưa thực hiện được thao tác. Vui lòng thử lại.';

  switch (error.code) {
    case 'INVALID_LOGIN':
    case 'LOGIN_TRY_LATER':
    case 'AUTH_REQUIRED':
      return formatApiError(error, 'login');
    case 'FORBIDDEN':
      return 'Tài khoản này không có quyền quản lý khách hàng HTMart.';
    case 'INVALID_CUSTOMER':
      return 'Kiểm tra mã khách hàng, tên hiển thị và mã quản trị viên.';
    case 'CUSTOMER_CONFLICT':
      return 'Mã khách hàng hoặc mã quản trị viên đã được dùng. Kiểm tra lại danh sách khách hàng.';
    case 'ONBOARDING_CAPACITY_REACHED':
      return 'Hệ thống cần chuẩn bị thêm sổ kho. Liên hệ quản trị kỹ thuật HTMart trước khi tạo khách mới.';
    case 'ONBOARDING_CUSTOMER_NOT_FOUND':
      return 'Hồ sơ khách hàng không còn trong danh sách. Hãy tải lại danh sách.';
    case 'INVALID_KEY_REQUEST':
    case 'KEY_STATE_CHANGED':
      return 'Hãy tải lại hồ sơ để kiểm tra trạng thái và phiên bản Key trước khi thao tác tiếp.';
    case 'INVALID_KEY_EXPIRY':
      return 'Chọn ngày và giờ hết hạn trong tương lai.';
    case 'INVALID_ACTIVATION':
      return 'Kiểm tra mã khách hàng, mã tài khoản, Key và mật khẩu mới.';
    case 'ACTIVATION_MODE_MISMATCH':
      return 'Chọn đúng mục kích hoạt lần đầu hoặc gia hạn cho tài khoản này.';
    case 'ACTIVATION_KEY_INVALID':
      return 'Key không dùng được. Kiểm tra thông tin bàn giao hoặc liên hệ HTMart để cấp lại Key.';
    default:
      return 'Chưa thực hiện được thao tác. Vui lòng thử lại.';
  }
}
