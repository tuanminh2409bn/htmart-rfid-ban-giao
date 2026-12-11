import type { ApprovalConflictItem } from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly isNetworkError: boolean;

  constructor({
    status,
    code,
    details,
    isNetworkError = false,
  }: {
    status: number;
    code: string;
    details?: unknown;
    isNetworkError?: boolean;
  }) {
    super(code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.isNetworkError = isNetworkError;
  }

  get isRetryable(): boolean {
    if (this.isNetworkError) return true;
    return [408, 500, 502, 503, 504].includes(this.status);
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export function isRetryableApiError(error: unknown): boolean {
  return error instanceof ApiError && error.isRetryable;
}

export function extractConflictErrors(error: unknown): Map<number, ApprovalConflictItem> {
  const result = new Map<number, ApprovalConflictItem>();
  if (!(error instanceof ApiError) || error.code !== 'CATALOG_IMPORT_CONFLICT') {
    return result;
  }
  const details = error.details as { errors?: unknown } | undefined;
  if (!Array.isArray(details?.errors)) {
    return result;
  }
  for (const item of details.errors) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as ApprovalConflictItem).line === 'number' &&
      typeof (item as ApprovalConflictItem).code === 'string'
    ) {
      const entry = item as ApprovalConflictItem;
      result.set(entry.line, entry);
    }
  }
  return result;
}

const FIELD_LABELS: Record<string, string> = {
  type: 'Loại dòng (type)',
  sku: 'Mã hàng (sku)',
  barcode: 'Mã vạch (barcode)',
  itemId: 'Mã cá thể',
  epc: 'Mã EPC (epc)',
  quantity: 'Số lượng (quantity)',
  name: 'Tên hàng (name)',
  unit: 'Đơn vị tính (unit)',
  group: 'Nhóm hàng (group)',
};

function labelField(field: unknown): string {
  if (typeof field !== 'string') return 'dữ liệu';
  return FIELD_LABELS[field] ?? field;
}

export function formatRowError(code: string, details?: Record<string, unknown>): string {
  const firstLine = typeof details?.firstLine === 'number' ? details.firstLine : undefined;

  switch (code) {
    case 'CSV_COLUMN_COUNT': {
      const expected = typeof details?.expected === 'number' ? details.expected : 9;
      const actual = typeof details?.actual === 'number' ? details.actual : '?';
      return `Sai số cột CSV: cần ${expected} cột nhưng dòng này có ${actual} cột.`;
    }
    case 'INVALID_CATALOG_ROW_TYPE':
      return 'Loại dòng không hợp lệ. Chỉ chấp nhận sku, barcode, item hoặc opening.';
    case 'UNEXPECTED_CATALOG_FIELD':
      return `Cột ${labelField(details?.field)} phải để trống đối với loại dòng này.`;
    case 'INVALID_CATALOG_FIELD':
      return `Giá trị cột ${labelField(details?.field)} không hợp lệ (trống, dư khoảng trắng đầu/cuối, có ký tự điều khiển hoặc vượt 128 ký tự).`;
    case 'INVALID_ID':
      return 'Mã định danh không hợp lệ. Chỉ dùng chữ cái không dấu, chữ số, dấu gạch ngang (-) hoặc gạch dưới (_), tối đa 64 ký tự.';
    case 'INVALID_BARCODE':
      return 'Mã vạch không hợp lệ (không được trống, dư khoảng trắng đầu/cuối hoặc chứa ký tự điều khiển).';
    case 'INVALID_EPC':
      return 'Mã EPC không đúng định dạng hex hợp lệ.';
    case 'SKU_IN_USE':
      return firstLine
        ? `Mã SKU bị trùng với dòng ${firstLine} trong cùng lô.`
        : 'Mã SKU đã tồn tại trong danh mục hệ thống.';
    case 'UNKNOWN_SKU':
      return 'Mã SKU chưa có trong hệ thống và chưa được khai báo ở dòng sku hợp lệ được chọn.';
    case 'BARCODE_IN_USE':
      return firstLine
        ? `Mã vạch bị trùng với dòng ${firstLine} trong cùng lô.`
        : 'Mã vạch đã được sử dụng trong hệ thống.';
    case 'ITEM_IN_USE':
      return firstLine
        ? `Mã cá thể bị trùng với dòng ${firstLine} trong cùng lô.`
        : 'Mã cá thể đã tồn tại trong hệ thống.';
    case 'EPC_IN_USE':
      return firstLine
        ? `Mã EPC bị trùng với dòng ${firstLine} trong cùng lô.`
        : 'Mã EPC đã được gán cho cá thể khác trong hệ thống.';
    case 'INVALID_OPENING_QUANTITY':
      return 'Số lượng tồn đầu kỳ phải là số nguyên dương (và bằng 1 khi gắn mã cá thể).';
    case 'OPENING_WOULD_CHANGE_EXISTING_STOCK':
      return 'SKU này đã có bút toán tại kho đích nên không thể nạp thêm tồn đầu kỳ.';
    case 'OPENING_SKU_ALREADY_LISTED':
      return firstLine
        ? `SKU này đã có dòng tồn đầu kỳ tại dòng ${firstLine}.`
        : 'SKU này đã có dòng tồn đầu kỳ trong lô.';
    case 'OPENING_ITEM_MISMATCH':
      return 'Mã cá thể chưa tồn tại trong danh mục/dòng được chọn hoặc không thuộc mã SKU này.';
    case 'OPENING_ITEM_IN_USE':
      return 'Cá thể chưa xác minh tem hoặc đã có lịch sử tồn kho.';
    case 'OPENING_ITEM_ALREADY_LISTED':
      return firstLine
        ? `Cá thể này đã được kê khai tồn đầu kỳ tại dòng ${firstLine}.`
        : 'Cá thể này bị trùng trong danh sách tồn đầu kỳ.';
    default:
      return `Dòng này chưa hợp lệ. Kiểm tra lại nội dung tệp CSV.`;
  }
}

export function formatApiError(
  error: unknown,
  context:
    | 'login'
    | 'import'
    | 'approve'
    | 'export'
    | 'receipt'
    | 'inventory'
    | 'alerts'
    | 'print'
    | 'tag-alerts'
    | 'general' = 'general',
): string {
  if (!(error instanceof ApiError)) {
    return 'Đã xảy ra lỗi không xác định. Vui lòng thử lại.';
  }

  if (error.isNetworkError || error.code === 'BACKEND_UNREACHABLE') {
    if (context === 'receipt') {
      return 'Mất kết nối với máy chủ. Hệ thống chưa thể xác nhận kết quả. Hãy kiểm tra lại phiếu khi kết nối khôi phục.';
    }
    if (context === 'inventory') {
      return 'Mất kết nối với máy chủ. Hãy tải lại phiên kiểm kê để xác nhận kết quả khi kết nối khôi phục.';
    }
    if (context === 'alerts') {
      return 'Mất kết nối hoặc chưa nhận được phản hồi từ máy chủ. Bạn có thể thử gửi lại cùng mã yêu cầu hoặc tải lại danh sách cảnh báo.';
    }
    if (context === 'print') {
      return 'Mất kết nối hoặc chưa nhận được phản hồi từ máy chủ. Hãy tra cứu tác vụ theo mã trước khi gửi lại cùng tác vụ.';
    }
    if (context === 'tag-alerts') {
      return 'Mất kết nối hoặc chưa nhận được phản hồi từ máy chủ. Hãy tải lại báo cáo cảnh báo tem trước khi thử lại cùng yêu cầu.';
    }
    return 'Chưa kết nối được với hệ thống kho. Kiểm tra mạng rồi thử lại.';
  }

  if (error.code === 'BODY_TOO_LARGE' || error.status === 413) {
    if (context === 'receipt') return 'Nội dung phiếu vượt giới hạn 16 KiB. Hãy giảm số dòng trong phiếu.';
    if (context === 'inventory') return 'Nội dung kiểm kê vượt giới hạn 16 KiB. Hãy giảm số mã mỗi lượt.';
    if (context === 'alerts') return 'Nội dung yêu cầu cảnh báo tồn kho vượt giới hạn 16 KiB.';
    if (context === 'print') return 'Nội dung yêu cầu tác vụ in vượt giới hạn 16 KiB.';
    if (context === 'tag-alerts') return 'Nội dung xác nhận cảnh báo tem vượt giới hạn 16 KiB.';
  }

  switch (error.code) {
    case 'INVALID_DIRECTORY_NAME':
      return 'Nhập tên hiển thị, tối đa 120 ký tự.';
    case 'WAREHOUSE_ID_IN_USE':
      return 'Mã kho này đã được sử dụng. Kiểm tra danh sách kho.';
    case 'INVALID_WAREHOUSE_ASSIGNMENTS':
      return 'Chọn kho thuộc công ty và một vai trò cho mỗi kho.';
    case 'STAFF_ID_IN_USE':
      return 'Mã tài khoản đã được sử dụng.';
    case 'INVALID_STAFF_PASSWORD':
      return 'Mật khẩu cần ít nhất 12 ký tự và tối đa 256 byte.';
    case 'STAFF_NOT_FOUND':
      return 'Không tìm thấy nhân viên trong công ty của bạn.';
    case 'INVALID_STAFF_VERSION':
    case 'STAFF_STATE_CHANGED':
      return 'Tải lại danh sách nhân viên trước khi cập nhật quyền.';
    case 'DEVICE_WAREHOUSE_REQUIRED':
      return 'Chọn một kho bạn đã tạo rồi thử lại.';
    case 'INVALID_HARDWARE_KIT_CODE':
      return 'Kiểm tra mã nhận bộ thiết bị được HTMart bàn giao.';
    case 'HARDWARE_KIT_ALREADY_CLAIMED':
      return 'Bộ thiết bị này đã được nhận cho một kho khác.';
    case 'DEVICE_ALREADY_PAIRED':
    case 'SITE_DEVICE_ALREADY_REGISTERED':
      return 'Thiết bị đã được ghép. Tải lại danh sách và kiểm tra trạng thái của máy.';
    case 'LICENSE_EXPIRED':
      return 'Quyền sử dụng HTMart RFID đã hết hạn. Vui lòng liên hệ HTMart để mua Key mới, rồi kích hoạt lại quyền sử dụng.';
    case 'INVALID_LOGIN':
      return 'Mã tài khoản hoặc mật khẩu không đúng. Vui lòng kiểm tra lại.';
    case 'LOGIN_TRY_LATER':
      return 'Bạn đã thử đăng nhập quá nhiều lần hoặc hệ thống đang xử lý. Vui lòng đợi một phút rồi thử lại.';
    case 'AUTH_REQUIRED':
      return 'Phiên đăng nhập đã hết hạn hoặc đã bị thu hồi. Vui lòng đăng nhập lại.';
    case 'FORBIDDEN':
    case 'FORBIDDEN_CATALOG_IMPORT':
      if (context === 'approve') {
        return 'Tài khoản của bạn không có quyền duyệt lô nhập này.';
      }
      if (context === 'import') {
        return 'Tài khoản của bạn không có quyền tạo lô nhập CSV tại kho này.';
      }
      if (context === 'alerts') {
        return 'Tài khoản của bạn không có quyền thực hiện thao tác cảnh báo tồn kho này tại kho đang chọn.';
      }
      if (context === 'print') {
        return 'Tài khoản của bạn không có quyền xem hoặc thao tác tác vụ in tem tại kho này.';
      }
      if (context === 'tag-alerts') {
        return 'Tài khoản của bạn không có quyền xem hoặc xử lý cảnh báo tem tại kho đang chọn.';
      }
      return 'Tài khoản của bạn không có quyền truy cập tài nguyên hoặc kho này.';
    case 'BODY_TOO_LARGE':
      return 'Tệp CSV vượt giới hạn 16 KiB. Vui lòng chia nhỏ tệp rồi thử lại.';
    case 'STORAGE_UNAVAILABLE':
    case 'CATALOG_IMPORT_STORAGE_REQUIRED':
    case 'PRINT_STORAGE_REQUIRED':
      if (context === 'receipt') {
        return 'Máy chủ chưa thể lưu phiếu. Hãy kiểm tra lại trạng thái phiếu khi bộ lưu trữ hoạt động.';
      }
      if (context === 'inventory') {
        return 'Máy chủ chưa thể lưu phiên kiểm kê. Hãy kiểm tra lại kết quả khi bộ lưu trữ hoạt động.';
      }
      if (context === 'alerts') {
        return 'Máy chủ chưa thể lưu thay đổi cảnh báo tồn kho. Hãy thử gửi lại cùng mã yêu cầu khi bộ lưu trữ sẵn sàng.';
      }
      if (context === 'print') {
        return 'Máy chủ chưa sẵn sàng lưu trữ cho tác vụ in tem. Hãy kiểm tra tác vụ theo mã khi bộ lưu trữ hoạt động lại.';
      }
      if (context === 'tag-alerts') {
        return 'Máy chủ tạm thời không đọc/ghi được bộ lưu trữ cảnh báo tem. Hãy tải lại báo cáo khi dịch vụ sẵn sàng.';
      }
      return 'Chưa thể lưu lô nhập. Kiểm tra trạng thái lô trước khi gửi lại.';
    case 'CATALOG_IMPORT_NOT_FOUND':
    case 'NOT_FOUND':
      return 'Không tìm thấy lô nhập CSV theo mã đã yêu cầu.';
    case 'RECEIPT_NOT_FOUND':
      return 'Không tìm thấy phiếu kho theo mã đã yêu cầu.';
    case 'PACKING_OUTBOUND_REQUIRED':
      return 'Chọn phiếu xuất đang mở hoặc đang chờ duyệt để kiểm đóng gói.';
    case 'PACKING_TRACKED_ITEMS_REQUIRED':
      return 'Chọn đủ cá thể trên từng dòng phiếu xuất trước khi kiểm đóng gói.';
    case 'INVALID_PACKING_EPCS':
      return 'Lượt đọc cần một danh sách EPC hợp lệ. Hãy thực hiện lượt đọc mới.';
    case 'INVENTORY_COUNT_NOT_FOUND':
      return 'Không tìm thấy phiên kiểm kê theo mã đã yêu cầu.';
    case 'INVENTORY_OBSERVATIONS_REQUIRED':
      return 'Lượt kiểm kê cần ít nhất một mã vạch hoặc EPC.';
    case 'INVALID_INVENTORY_COUNT_STATUS':
      return 'Phiên kiểm kê đã được chốt. Hãy tải lại kết quả.';
    case 'INVENTORY_SNAPSHOT_STALE':
      return 'Tồn kho đã thay đổi kể từ lúc mở phiên. Hãy mở phiên kiểm kê mới để đối chiếu.';
    case 'INVALID_INVENTORY_ADJUSTMENT_ITEM':
      return 'Chỉ chọn cá thể có chênh lệch trong kết quả kiểm kê hiện tại.';
    case 'FORBIDDEN_INVENTORY_ADJUSTMENT':
      return 'Tài khoản cần quyền điều chỉnh ở tất cả kho liên quan.';
    case 'INVALID_INVENTORY_APPROVAL_REASON':
      return 'Nhập lý do điều chỉnh từ 1 đến 256 ký tự, không có ký tự điều khiển.';
    case 'INVALID_EPC':
      return 'Mã EPC không đúng định dạng hex hợp lệ.';
    case 'RECEIPT_IN_USE':
      return 'Mã phiếu đã được sử dụng. Hãy mở phiếu theo mã để đối chiếu.';
    case 'INVALID_RECEIPT_STATUS':
      return 'Trạng thái hiện tại không cho phép thao tác này. Hãy tải lại phiếu.';
    case 'RECEIPT_INCOMPLETE':
      return 'Phiếu còn dòng quét thiếu. Hãy đối chiếu số đã quét với số lượng trên phiếu.';
    case 'SAME_WAREHOUSE':
      return 'Kho nguồn và kho đích phải khác nhau.';
    case 'LINES_REQUIRED':
      return 'Phiếu cần ít nhất một dòng hàng.';
    case 'INVALID_QUANTITY':
      return 'Số lượng mỗi dòng phải là số nguyên dương hợp lệ.';
    case 'DUPLICATE_SKU_ON_RECEIPT':
      return 'Mỗi SKU chỉ được xuất hiện một lần trong phiếu.';
    case 'INSUFFICIENT_UNTRACKED_STOCK':
      return 'Kho không đủ tồn theo số lượng cho SKU trên phiếu. Kiểm tra phần tồn chưa gắn cá thể.';
    case 'OUTBOUND_ITEMS_REQUIRED':
      return 'Phiếu cần danh sách mã cá thể cho từng SKU.';
    case 'ITEM_QUANTITY_MISMATCH':
      return 'Số lượng của dòng phải khớp với số mã cá thể đã chọn.';
    case 'DUPLICATE_RECEIPT_ITEM':
      return 'Một mã cá thể chỉ được chọn một lần trong phiếu.';
    case 'UNKNOWN_ITEM':
      return 'Mã cá thể chưa có trong hệ thống hoặc tem đang chờ xác minh.';
    case 'ITEM_SKU_MISMATCH':
      return 'Mã cá thể không thuộc SKU của dòng hàng đã chọn.';
    case 'ITEM_NOT_AT_WAREHOUSE':
      return 'Cá thể đã xuất hoặc hiện không ở kho nguồn. Hãy đối chiếu lại phiếu và sổ kho.';
    case 'INSUFFICIENT_STOCK':
      return 'Tồn kho không đủ để chốt phiếu. Hãy đối chiếu số dư hiện tại.';
    case 'UNKNOWN_SKU':
      return 'Mã SKU chưa có trong danh mục hàng.';
    case 'INVALID_BARCODE':
      return 'Mã vạch không hợp lệ. Hãy kiểm tra khoảng trắng, ký tự điều khiển và độ dài.';
    case 'UNKNOWN_BARCODE':
      return 'Mã vạch chưa có trong danh mục hàng.';
    case 'SKU_NOT_ON_RECEIPT':
      return 'Mã vạch thuộc SKU ngoài phiếu này.';
    case 'ITEM_NOT_ON_RECEIPT':
      return 'Mã vạch cá thể không phù hợp với dòng hàng trên phiếu.';
    case 'ITEM_BARCODE_REQUIRED':
      return 'Hãy quét mã vạch của từng cá thể đã chọn trên phiếu.';
    case 'QUANTITY_EXCEEDED':
      return 'Dòng hàng đã quét đủ số lượng trên phiếu.';
    case 'TAG_NOT_VERIFIED':
      return 'Tem RFID này đang chờ xác minh.';
    case 'TAG_RETIRED':
      return 'Tem RFID này đã hết hiệu lực.';
    case 'INVALID_ID':
      return 'Mã định danh không hợp lệ. Chỉ sử dụng chữ cái không dấu, chữ số, dấu gạch ngang (-) hoặc gạch dưới (_), dài tối đa 64 ký tự.';
    case 'INVALID_REPORT_FILTER':
      if (context === 'inventory') return 'Bộ lọc báo cáo không hợp lệ. Kiểm tra mã phiên kiểm kê.';
      if (context === 'tag-alerts') {
        return 'Bộ lọc báo cáo cảnh báo tem không hợp lệ. Hãy chọn đúng trạng thái và nhập đủ cả hai đầu khoảng ngày theo định dạng YYYY-MM-DD.';
      }
      return 'Bộ lọc báo cáo không hợp lệ. Kiểm tra mã SKU và chọn đủ ngày bắt đầu, ngày kết thúc theo thứ tự.';
    case 'SCAN_SESSION_NOT_FOUND':
      return 'Không tìm thấy phiên quét trong kho đang xem.';
    case 'REPORT_TOO_MANY_ROWS':
      return 'Phiên quét có nhiều dòng hơn giới hạn của một trang tính Excel.';
    case 'REPORT_POSTING_TIME_UNKNOWN':
      return 'Sổ kho có bút toán cũ thiếu ngày ghi sổ. Hãy xóa bộ lọc ngày để xem toàn bộ lịch sử.';
    case 'REPORT_QUANTITY_OVERFLOW':
      return 'Số lượng tổng hợp vượt giới hạn của báo cáo. Vui lòng đối chiếu chi tiết trong sổ kho.';
    case 'REPORT_ITEM_STOCK_MISMATCH':
      return 'Số cá thể đang ghi nhận vượt số dư của SKU. Vui lòng đối chiếu sổ kho trước khi xuất báo cáo.';
    case 'INVALID_STOCK_THRESHOLD':
      return 'Ngưỡng tồn phải là số nguyên từ 0 trở lên.';
    case 'INVALID_STOCK_ALERT_NOTE':
      return 'Nhập ghi chú xử lý từ 1 đến 256 ký tự trên một dòng.';
    case 'STOCK_ALERT_NOT_FOUND':
      return 'Không tìm thấy cảnh báo trong kho đang xem.';
    case 'STOCK_ALERT_NOT_OPEN':
      return 'Cảnh báo đã được xác nhận hoặc tồn đã phục hồi. Hãy tải lại danh sách.';
    case 'CSV_REQUIRED':
      return 'Chưa có nội dung CSV để gửi kiểm tra.';
    case 'INVALID_CSV': {
      const details = error.details as { line?: number } | undefined;
      return details?.line
        ? `Tệp CSV sai cú pháp (ví dụ dấu ngoặc kép chưa đóng) tại dòng ${details.line}.`
        : 'Tệp CSV sai cú pháp (ví dụ dấu ngoặc kép chưa đóng).';
    }
    case 'INVALID_CSV_HEADER':
      return 'Dòng tiêu đề CSV không đúng thứ tự bắt buộc: type,sku,barcode,itemId,epc,quantity,name,unit,group.';
    case 'CSV_ROWS_REQUIRED':
      return 'Tệp CSV chỉ có dòng tiêu đề và chưa có dòng dữ liệu nào.';
    case 'IDEMPOTENCY_CONFLICT':
      if (context === 'import') {
        return 'Mã lô này đã tồn tại với nội dung CSV hoặc kho khác. Hãy kiểm tra trạng thái lô cũ hoặc dùng mã lô mới.';
      }
      if (context === 'approve') {
        return 'Mã yêu cầu duyệt bị trùng với danh sách dòng hoặc người duyệt khác. Hãy kiểm tra trạng thái lô.';
      }
      if (context === 'alerts') {
        return 'Mã yêu cầu bị trùng với nội dung hoặc tài khoản khác trong cùng kho. Hãy tải lại danh sách cảnh báo để đối chiếu.';
      }
      if (context === 'print') {
        return 'Mã tác vụ hoặc mã yêu cầu đã tồn tại với nội dung khác. Hãy đối chiếu lại tác vụ đã lưu trên máy chủ.';
      }
      if (context === 'tag-alerts') {
        return 'Mã yêu cầu xác nhận đã tồn tại với cảnh báo, tài khoản hoặc ghi chú khác. Hãy tải lại báo cáo để đối chiếu.';
      }
      return 'Yêu cầu xung đột mã chống trùng với dữ liệu đã lưu.';
    case 'ITEM_IN_USE':
      return 'Mã cá thể đã tồn tại trong hệ thống. Nếu cần thay tem cho cá thể cũ, hãy dùng luồng tạo tem thay từ tác vụ trước.';
    case 'BARCODE_IN_USE':
      return 'Mã vạch này đã được sử dụng trong hệ thống. Hãy kiểm tra và nhập mã vạch mới chưa dùng.';
    case 'EPC_IN_USE':
      return 'Mã EPC này đã được gán cho cá thể khác trong hệ thống. Hãy kiểm tra và cấp EPC mới.';
    case 'INVALID_PRINT_JOB':
      return 'Dữ liệu tác vụ in không đúng định dạng.';
    case 'REPRINT_ITEM_MISMATCH':
      return 'Mã cá thể hoặc SKU của tem thay không khớp với tác vụ cũ.';
    case 'PRINT_WAREHOUSE_MISMATCH':
      return 'Kho của tác vụ thay không khớp với kho của tác vụ trước hoặc vị trí hiện tại của cá thể.';
    case 'INVALID_REPRINT_REASON':
      return 'Nhập lý do tạo tem thay dài từ 1 đến 256 ký tự trên một dòng, không chứa ký tự điều khiển.';
    case 'INVALID_REJECTION_REASON':
      return 'Nhập lý do loại tem lỗi dài từ 1 đến 256 ký tự trên một dòng, không chứa ký tự điều khiển.';
    case 'PRINT_JOB_NOT_FOUND':
      return 'Chưa tìm thấy tác vụ in. Kiểm tra mã tác vụ và kho đã chọn.';
    case 'PRINTER_MISMATCH':
    case 'UNKNOWN_LABEL_TEMPLATE':
      return 'Máy in hoặc mẫu tem không khớp với đích in của kho. Hãy tải lại danh sách máy in.';
    case 'PRINT_DISABLED':
      return 'Chức năng in tem chưa được bật. Hãy liên hệ quản trị viên.';
    case 'INVALID_LABEL_DATA':
      return 'Mã vạch hoặc EPC không đúng định dạng của mẫu tem đã chọn.';
    case 'PRINT_JOB_ALREADY_REPLACED':
    case 'INVALID_PRINT_JOB_STATUS':
      return 'Trạng thái tác vụ đã thay đổi. Hãy tải lại tác vụ trước khi tiếp tục.';
    case 'OLD_LABEL_NOT_CONFIRMED':
      return 'Cần đối chiếu nhật ký và xác nhận tem cũ chưa được in.';
    case 'OLD_LABEL_NOT_QUARANTINED':
      return 'Cần xác nhận đã cách ly tem cũ trước khi phát hành tem thay.';
    case 'CONTROL_POINT_NOT_FOUND':
    case 'CONTROL_POINT_ALERT_NOT_FOUND':
      return 'Không tìm thấy điểm kiểm soát hoặc cảnh báo tem trong kho đang xem.';
    case 'CONTROL_POINT_ALERT_NOT_OPEN':
      return 'Cảnh báo đã được xử lý. Hãy tải lại lịch sử xác nhận.';
    case 'INVALID_CONTROL_POINT_NOTE':
      return 'Nhập ghi chú xác nhận dài từ 1 đến 256 ký tự, không chứa ký tự điều khiển.';
    case 'INVALID_CONTROL_POINT_TIME':
      return 'Mốc thời gian ghi nhận không hợp lệ so với dữ liệu cảnh báo.';
    case 'INVALID_IMPORT_SELECTION':
      return 'Lựa chọn duyệt không hợp lệ. Chỉ chọn các dòng hợp lệ và cần ít nhất một dòng.';
    case 'CATALOG_IMPORT_ALREADY_APPROVED':
      return 'Lô này đã được duyệt trước đó. Hệ thống sẽ cập nhật lại trạng thái mới nhất.';
    case 'CATALOG_IMPORT_CONFLICT':
      return 'Không thể duyệt do có xung đột dữ liệu hoặc thiếu dòng danh mục phụ thuộc. Không có thay đổi nào được ghi sổ; vui lòng xem lý do ở từng dòng.';
    case 'CATALOG_IMPORT_NOT_APPROVED':
      return 'Lô này chưa được duyệt nên chưa thể tải tệp CSV đã duyệt.';
    default:
      if (error.status === 401) {
        return context === 'login'
          ? 'Mã tài khoản hoặc mật khẩu không đúng.'
          : 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
      }
      if (error.status === 403) {
        return 'Bạn không có quyền thực hiện thao tác này.';
      }
      if (error.status === 413) {
        return 'Nội dung CSV vượt quá giới hạn 16 KiB.';
      }
      if (error.status >= 500) {
        if (context === 'receipt') {
          return `Máy chủ gặp sự cố. Hãy kiểm tra trạng thái phiếu khi máy chủ hoạt động lại.`;
        }
        if (context === 'inventory') {
          return `Máy chủ gặp sự cố. Hãy kiểm tra lại trạng thái phiên kiểm kê.`;
        }
        if (context === 'alerts') {
          return `Chưa xác nhận được thay đổi. Tải lại danh sách cảnh báo trước khi thử lại.`;
        }
        if (context === 'print') {
          return `Máy chủ gặp sự cố khi xử lý tác vụ in tem. Hãy tra cứu tác vụ theo mã trước khi gửi lại cùng tác vụ.`;
        }
        if (context === 'tag-alerts') {
          return `Máy chủ gặp sự cố khi xử lý cảnh báo tem. Hãy tải lại báo cáo trước khi thử lại cùng yêu cầu.`;
        }
        return `Máy chủ gặp sự cố. Bạn có thể thử lại hoặc kiểm tra trạng thái lô.`;
      }
      return `Chưa thực hiện được thao tác. Hãy tải lại để kiểm tra kết quả.`;
  }
}
