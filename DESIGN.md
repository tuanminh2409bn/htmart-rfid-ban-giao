# Hướng giao diện HTMart RFID

Giao diện web phục vụ nhân viên kho và quản lý. Một lượt quét, chốt hoặc tra tồn có thể được lặp nhiều lần trong ca. Người dùng cần nhận biết kết quả ngay cả khi đọc lướt.

Dùng `/product-ui-ux` trong Antigravity khi thiết kế lại hoặc dựng mới. Đọc phần bàn giao hiện hành, hướng dẫn chạy web và bản đồ màn của dự án. Với đợt làm lại nhiều màn, dùng khung điều hướng và Phiếu xuất làm mẫu cho biểu mẫu, bảng, trạng thái và luồng quét. [Bàn giao kỹ thuật](PROJECT_CONTEXT_RFID.md) · [Chạy web](web/README.md#lệnh-chạy-cục-bộ) · [Màn và ca kiểm](web/docs/ui-ux-screens.md)

## Hệ thị giác

- Dùng nền sáng `#f4f5f7`, bề mặt sáng, viền vừa đủ và xanh dương `#2454D8` (hover `#1D45B8`, active `#173899`, nền nhấn nhạt `#EEF3FE`, viền nhấn `#C5D6FC`, chữ nhấn `#1C44B5`, vòng focus `rgba(36, 84, 216, 0.22)`) cho hành động chính, mục điều hướng đang chọn, logo và điểm nhấn vùng quét. Giữ màu thông tin của nhãn kho (`--info-*`) và màu ngữ nghĩa thành công, cảnh báo, lỗi. Dùng các biến trong [globals.css](web/src/app/globals.css) và font Be Vietnam Pro cục bộ. Đặt token mới theo vai trò sử dụng và kiểm tương phản.
- Tổ chức mỗi màn từ ngữ cảnh tới công việc. Thanh điều hướng cho biết mục đang mở, kho và tài khoản. Tiêu đề nêu nghiệp vụ. Mã phiếu, trạng thái và bước tiếp theo đứng cùng cụm. Giảm số tầng nền và đường viền để bảng, ô quét và dữ liệu chênh lệch dễ thấy.
- Tạo nhịp thị giác bằng căn lề, khoảng trắng, trọng lượng chữ và số liệu có mục đích. Dùng biểu tượng cho nhận diện nhanh kèm nhãn ở thao tác quan trọng. Dành màu trạng thái cho thông tin ảnh hưởng quyết định. Tránh đồ họa trang trí, hiệu ứng nặng và các thẻ chỉ lặp lại tiêu đề hoặc dữ liệu đã có.
- Bảng desktop căn phải cột số và dùng chữ số cùng bề rộng. Giữ cột mã và đơn vị rõ. Trên màn hẹp, ưu tiên bố cục cột đơn, nhóm theo dòng hoặc cuộn trong vùng bảng khi cần. Giữ mã đủ để đọc hoặc sao chép.

## Thao tác kho

- Phiếu nhập, xuất và điều chuyển có cùng ngôn ngữ trạng thái. Phiếu điều chuyển trình bày rõ **Kho nguồn** và **Kho đích** khi lập, duyệt và chốt. Số đã quét, số còn thiếu, ô quét và lỗi của từng lượt cần đọc được cùng lúc.
- Đọc barcode như bàn phím trên trình duyệt thì giữ tiêu điểm ở ô quét lúc hợp lệ và gửi khi Enter như luồng đang chạy. Khi người dùng mở hộp thoại hoặc cần sửa lỗi, điều hướng tiêu điểm theo thao tác. Hiển thị thành công, đang gửi, chờ xác nhận và lỗi bằng chữ cùng màu hoặc biểu tượng.
- Hiển thị chốt và điều chỉnh đúng quyền. Nội dung xác nhận cần có mã phiếu hoặc mã phiên, kho liên quan và số lượng hay cá thể sẽ thay đổi. Lỗi quá quyền, hết phiên và mất phản hồi có hướng xử lý riêng.
- Ở kiểm kê, ưu tiên con số tổng và nhóm cá thể có chênh lệch. Hiển thị khớp, thiếu, thừa, sai kho và mã lạ theo kết quả backend đã lọc quyền. Trạng thái chọn điều chỉnh và trạng thái đã chốt cần phân biệt rõ.

## Tích hợp và xác minh

- Dựng trên Next.js App Router, React, CSS variables, font và component hiện có. Gọi `htmartApi` qua `/api/backend` với dữ liệu thử. Giữ nguyên hợp đồng API và quyền dựa trên kết quả backend. Mã định danh là chuỗi. Hàng đợi quét và `requestId` thuộc đúng tài khoản, kho và phiếu hoặc phiên. Codex phụ trách thay đổi backend, lưu trữ, quyền và thiết bị theo phạm vi được duyệt.
- Chụp trước và sau khi làm lại màn. Kiểm ở 1440 px và 390 px, thêm 768 px cho điều hướng và bảng, 320 px cho màn quét. Thử Tab, Enter, focus, tải, rỗng, lỗi, thử lại và các vai trò liên quan. Kiểm console và yêu cầu mạng trên trình duyệt.
- Trong `web/`, chạy `npm test`, `npm run typecheck`, `npm run build`. Với điều chuyển và kiểm kê, chạy `node --test --test-timeout=45000 tests/warehouse.integration.mjs` sau build. Khi giao lại, ghi ảnh chụp, màn và vai trò đã thử, kết quả lệnh và phần còn chờ xác minh.

Sau khi chủ dự án duyệt màn mẫu, dùng các quyết định đó cho đăng nhập, phiếu, tồn và báo cáo. Đánh giá ảnh chụp bằng khả năng đọc nhanh, mật độ hợp lý, hành động nổi bật và cách phục hồi lỗi.
