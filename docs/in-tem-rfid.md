# In và đọc lại tem RFID tại kho

[Ghép TC22R và máy in trên production](BAN-GIAO-HTMART.md#3-ghép-ba-thiết-bị)

## Tích hợp cho Antigravity/Gemini

Client web và môi trường giả cho luồng in/P33 đã có hướng dẫn dùng chung ngày 05/12/2026. [Kiểm thử tích hợp web](../web/tests/warehouse.integration.mjs)

Màn dùng bearer của phiên web với `/api/backend`. Máy chủ xác định khách từ phiên đăng nhập. Danh sách đích chỉ trả máy của khách và kho đã xác thực. Quyền thao tác kho áp dụng khi đặt lệnh, xác minh và loại bỏ tem. Máy chủ yêu cầu mẫu `ZT411R-203-B12-N12-v1`, barcode chuỗi 12 chữ số và EPC hex 24 ký tự cho đích thử.

| API | Dữ liệu và cách dùng |
| --- | --- |
| `GET /warehouses/{warehouseId}/print-targets` | Nhận `{ printers }`. Mỗi đích có `warehouseId`, `printerId` và `templateId`. |
| `POST /print-jobs` | Gửi `id`, `warehouseId`, `printerId`, `templateId`, `itemId`, `sku`, `barcode`, `expectedEpc`. Giữ nguyên `id` và nội dung khi mất phản hồi. Cùng mã với nội dung khác trả 409. |
| `GET /print-jobs/{id}` | Đọc trạng thái đã lưu, kể cả sau mất kết nối. Hiển thị `queued` khi chờ kho, `dispatching` khi connector đã nhận, `awaiting_readback` khi máy báo in xong, `needs_check` khi cần đối chiếu, `not_sent` khi USB chưa gửi, `voided` hoặc `rejected` khi đầu ra bị loại và `assigned` khi đọc lại khớp. |
| `POST /print-jobs/{id}/verify` | Gửi `requestId`, `deviceId: "TC22R"`, `decoder: "CODE128"`, `barcode` và `epcs` từ lượt đọc. Chỉ gán khi barcode khớp và chỉ thấy một EPC, đúng giá trị đã cấp. Mất ACK thì gửi lại cùng nội dung và `requestId`. |
| `POST /print-jobs/{id}/reject` | Gửi `requestId` và `reason` khi phát hiện đầu ra hỏng ở bước đọc lại. |
| `POST /print-jobs` cho tem thay | Dùng mã tác vụ, barcode và EPC mới, giữ nguyên cá thể, SKU và kho. Thêm `replacesJobId`, `reason` và `oldLabelDisposition`. Giá trị `quarantined` xác nhận đã lấy tem cũ khỏi vùng sử dụng. Chỉ dùng `not_printed` nếu trạng thái cũ là `not_sent`. |

## Chạy tại kho

Quản trị khách nhận bộ thiết bị ở kho được cấp, tải cấu hình connector và đặt quyền đọc tệp cho tài khoản chạy connector. Khi chuyển máy sang kho khác, đối chiếu các việc đang `dispatching` trước khi đổi cấu hình. [Quy trình production](BAN-GIAO-HTMART.md#3-ghép-ba-thiết-bị)

Connector chạy trên Mac có Node 24 và ZT411R USB. Tệp cấu hình cục bộ do web production cấp chứa `url`, `token` dạng `print.<id>.<bí mật>`, `warehouseId`, `printerId` và `journal` là đường dẫn SQLite cố định trên đĩa. Chạy `node poc/ket-noi-in-kho.mjs /đường/dẫn/riêng/config.json`. Thêm `--once` để chạy một lần nhận việc. Nhật ký SQLite lưu ý định gửi trước khi CUPS gửi ZPL và giữ báo cáo đến khi cloud xác nhận. Giữ cùng nhật ký khi khởi động lại.

Từ phiên bản mã ngày 05/12, nếu ba lượt liên tiếp xác nhận hàng đợi rỗng, connector nghỉ 5 giây giữa các lượt hỏi. Khi xử lý xong việc hoặc gặp lỗi, nhịp trở về 2 giây. Chế độ `--once` vẫn chạy ngay một lần.

Cloud chỉ cấp quyền gửi trong phản hồi nhận việc đầu tiên, sau khi PostgreSQL đã lưu mã nhận việc. Một connector nhận tối đa một việc đang xử lý cho serial đó. Nếu mất ACK đầu tiên, connector xác định không có lượt USB từ nhật ký và ghi `not_sent`. Nếu đã gửi và thiếu xác nhận, khởi động lại dùng cùng nhật ký để ghi `needs_check`. Gặp `dispatching` kéo dài, khôi phục connector với nhật ký cũ để đối chiếu. Tem có dấu VOID cần cách ly vật lý trước khi cho phép yêu cầu tem thay.
