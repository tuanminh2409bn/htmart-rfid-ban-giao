# Màn hình web và ca bảo toàn nghiệp vụ

## Màn hiện có

| Màn | Tuyến | Ca cần giữ khi làm lại |
| --- | --- | --- |
| Đăng nhập | `/`, `/login` | Dùng chung `LoginView`. Nhãn, hiển thị mật khẩu, lỗi, tải và điều hướng sau đăng nhập. |
| Danh sách lô CSV | `/imports` | Đổi kho, mở nhập CSV, trạng thái tải/rỗng/lỗi và mở đúng lô. |
| Chi tiết lô CSV | `/imports/[id]` | Lỗi theo dòng, chọn dòng hợp lệ, quyền duyệt, giữ mã có số 0 đầu và tải CSV sau duyệt. |
| In tem RFID | `/print-jobs` | Tải đích máy in theo kho (`ZT411R-SIM` gắn nhãn `Mô phỏng`, kho rỗng báo `Kho này chưa có máy in được cấu hình`), xóa đích khi chuyển kho, khóa nút gửi khi chưa có đích hợp lệ, giữ barcode/EPC dạng chuỗi đủ số 0 đầu, tra cứu theo mã và sao chép ID, cố định payload khi mất phản hồi (tra `getPrintJob` trước rồi gửi lại cùng tác vụ), 409 đối chiếu bản đã lưu, làm mới/tự kiểm tra giới hạn, hướng dẫn vùng đọc TC22R (không tự gán), loại tem lỗi và tạo tem thay (`not_printed` chỉ khi `not_sent`, `quarantined` cần xác nhận `Đã cách ly tem cũ`). |
| Phiếu nhập | `/receipts` | Quét theo số lượng, đối chiếu phiếu cá thể, thiếu/thừa, hàng đợi, gửi duyệt và chốt theo quyền. |
| Phiếu xuất | `/outbound-receipts` | Quét đúng cá thể, báo lỗi từng lượt, tra phiếu lỗi đóng chi tiết cũ, phục hồi lượt chờ và xử lý xung đột chốt. |
| Phiếu điều chuyển | `/transfer-receipts` | Giữ kho nguồn và đích, kiểm quyền hai kho và đối chiếu bút toán ở cả hai kho. |
| Kiểm kê U10 | `/inventory-counts` | Gộp barcode/EPC, đối chiếu nhóm chênh lệch, giữ lựa chọn và lý do khi thử lại. |
| Tồn kho | `/stock` | Đúng kho, mã phiếu/lô, dòng ghi sổ và trạng thái sau đổi kho. |
| Cảnh báo tồn kho | `/alerts` | Đổi kho, đặt ngưỡng (quản lý/quản trị), xác nhận đợt mở, lịch sử giờ Việt Nam và giữ `requestId` khi thử lại. |
| Báo cáo F11 | `/reports/stock-movements` | Bộ lọc SKU, đổi kho, chuyển đến/đi, tồn cuối, CSV cùng bộ lọc và quyền tải. `/reports` chuyển hướng đến màn này. |
| Cảnh báo tem P33 | `/reports/tag-alerts` | Nhãn `Mô phỏng` theo `source`, lọc trạng thái (`open`/`acknowledged`) và đủ hai đầu khoảng ngày giờ Việt Nam, đặt lại trang 1 khi đổi kho/bộ lọc, phân trang theo `total` máy chủ, khóa dòng/thao tác theo `warehouseId + evidence.pointId + id`, giữ đủ số 0 đầu EPC, giải thích ngắn khi `itemId`/`sku`/`itemWarehouseId` là `null` do lọc quyền, xác nhận với ghi chú 1–256 ký tự và tải lại trước khi thử lại khi mất ACK, xuất CSV cùng bộ lọc (kể cả vai trò chỉ xem), xóa dữ liệu cũ khi đổi kho/403/đổi người. |

## Ca tích hợp điều chuyển, kiểm kê, in tem và cảnh báo tem P33

- **Phiếu điều chuyển theo cá thể.** Dùng client và dữ liệu U12 trong [ca điều chuyển](../tests/warehouse.integration.mjs). Giữ hai kho suốt luồng. Sau chốt, F11 cho A=0/B=2 và một dòng −1 ở A, một dòng +1 ở B kể cả sau khi gửi lại cùng mã yêu cầu. Tài khoản chỉ có một kho nhận 403.
- **Kiểm kê U10.** Dùng [ca U10](../tests/warehouse.integration.mjs). Mở phiên theo kho, gửi quan sát, tải lại kết quả và để quản lý chọn từng cá thể lệch để điều chỉnh. Quét trùng phải giữ số cá thể. Giữ lý do, lựa chọn và mã yêu cầu khi mất phản hồi.
- **In tem RFID và Cảnh báo tem P33.** Khởi động fixture cục bộ `node poc/ui-in-tem-p33-thu.mjs`, sau đó chạy `HTMART_API_ORIGIN=http://127.0.0.1:PORT npm run dev` trong `web/`. Kiểm `nv-a` (KHO-A có đích `ZT411R-SIM`), `duyet-a` (quản lý KHO-A), `xem-b` (chỉ xem KHO-B rỗng đích in, có quyền xem & xuất CSV cảnh báo tem kho B, nhận 403 với kho A) và tài khoản hai kho (đổi kho giữa lúc tải). Kiểm ở chiều rộng `1440px`, `768px`, `390px` cùng thao tác bàn phím (mở/hủy/xác nhận modal và trả focus về nút gọi).

## Dữ liệu để xem trên trình duyệt

- Chạy backend và web theo [README](../README.md#lệnh-chạy-cục-bộ). Từ thư mục gốc dùng `node poc/tai-khoan-thu.mjs --hai-kho` cho phiếu kho, `--u10` cho kiểm kê hoặc `--f11` cho báo cáo. Mỗi lệnh tạo bộ dữ liệu SQLite riêng. Dùng tài khoản thử cục bộ.
- Các ca cạnh biên của phiếu và báo cáo nằm trong [kiểm thử tích hợp web](../tests/warehouse.integration.mjs). Vị trí từng màn có trong [hướng dẫn bàn giao](../../docs/MAN-HINH.md).
