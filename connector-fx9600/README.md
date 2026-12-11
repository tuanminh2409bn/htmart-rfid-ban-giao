# Bộ cài HTMart FX9600 Connector 1.4.1

Bộ cài gồm Node.js 24.22.3 cho Windows 64 bit (AMD64, ARM64) và macOS (Intel, Apple Silicon). Web kho dùng bộ nối trên cùng máy để đọc FX9600 qua Ethernet hoặc cáp USB nối trực tiếp vào cổng USB client của đầu đọc. Cả hai chế độ sử dụng LLRP qua TLS và anten RF 1.

| Kết nối | Điều kiện trên máy tại bàn |
| --- | --- |
| Ethernet | Cắm FX9600 và máy tính vào cùng mạng nội bộ để bộ cài tìm đầu đọc bằng Bonjour. Có thể cắm Ethernet trực tiếp để ghép tại bàn. Đầu đọc cần bật LLRP TLS `5085`. |
| USB client | Hệ điều hành phải nhận giao diện mạng ảo của FX9600. Đầu đọc ở `169.254.10.1`, máy tính ở `169.254.10.102`. Windows dùng adapter RNDIS. macOS tại bàn đã nhận giao diện USB và đọc tem qua TLS `5085`. |

USB dùng cổng LLRP TLS chính của đầu đọc. Để **LLRP Connection Override** ở trạng thái hiện có. [Hướng dẫn USB của Zebra](https://support.zebra.com/article/000015360) · [Cài đặt LLRP](https://www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/product/fxseries-ig-en.pdf#page=83)

## Ghép máy ngay tại kho

1. Giải nén bộ cài. Mở **Thiết bị** trên web, chọn **FX9600** và đúng kho, bấm **Tạo mã ghép** rồi **Tải tệp ghép thiết bị**. Đặt `ghep-thiet-bi.json` cạnh nút cài trong thư mục vừa giải nén. Tệp có hạn năm phút. [Màn Thiết bị](https://htmart-rfid.web.app/onboarding/devices)
2. Cắm dây rồi bấm nút cài theo hệ điều hành. Bộ cài ưu tiên USB client nếu đang kết nối. Với Ethernet, bộ cài tự tìm đầu đọc. Khi thấy nhiều máy, chọn số của máy có MAC khớp với nhãn trên thiết bị.
3. Đối chiếu máy và kho hiển thị. Chỉ gõ `OK` khi nối trực tiếp tới đúng máy hoặc đã đối chiếu vân tay chứng chỉ với nguồn tin cậy. Bộ nối lưu chứng chỉ và kiểm tra lại TLS trong các lượt đọc. Đầu đọc cần bật LLRP TLS, đặt vùng Việt Nam và gắn anten ở RF 1.

Nếu màn hình báo chưa kết nối được, kiểm tra nguồn, dây và kết nối cùng mạng rồi nhấn Enter để tìm lại. Nếu mạng chặn tìm tự động, có thể nối Ethernet trực tiếp tới máy tính và tìm lại. Mục nhập địa chỉ dự phòng chỉ xuất hiện khi chọn `M`.

Nếu Terminal báo **Đã nhận USB Client** rồi báo đầu đọc từ chối LLRP TLS, máy tính đã nhận dây USB. Trên trang quản trị đầu đọc `https://169.254.10.1`, kiểm tra **LLRP** đang chạy ở chế độ **Server**, bật **Secure Mode** và dùng cổng `5085`. Đóng phiên quản trị trước khi thử lại. [Cấu hình LLRP của Zebra](https://www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/product/fxseries-ig-en.pdf#page=83)

## Chuẩn bị gói cho FX9600 khác

Quản trị viên chuẩn bị `fx9600-kich-hoat.json` từ tệp mẫu. Điền mã khách, mã kho, MAC Ethernet in trên đầu đọc và tên tệp PEM đã đối chiếu. Giữ `reader.transport` là `auto` để bộ cài thử USB và Ethernet, sau đó lưu kết nối đã xác minh. Nếu DNS của kho phân giải tên mặc định trên nhãn, bộ cài tạo tên từ MAC. Nếu kho dùng IP cố định hoặc tên khác, thêm `reader.host`. Thêm `reader.servername` nếu tên trên chứng chỉ tùy chỉnh. [Cách Zebra đặt tên FX9600](https://www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/product/fxseries-ig-en.pdf#page=50)

Đặt JSON và PEM trong gói cài trước khi giao máy tại bàn. Với gói ZIP tạo bằng `dong-goi.sh`, tham số thứ ba là đường dẫn JSON đã chuẩn bị. Gói mang chứng chỉ công khai của thiết bị. Xác nhận FX9600 đã bật LLRP TLS, đặt vùng Việt Nam và gắn anten RF 1. Mỗi máy tại bàn dùng một đầu đọc đã được cấu hình.

## Cài một lần trên mỗi máy tại bàn

1. Nối Ethernet hoặc USB và cắm anten RF 1. Giải nén toàn bộ ZIP đã chuẩn bị cho thiết bị. Khi gói cài có cấu hình `auto`, chỉ cần bấm nút cài. Gói riêng cũng có `fx9600-kich-hoat-usb.json` nếu cần chỉ định USB trực tiếp.
2. Nếu máy đã chạy bộ nối thủ công ở cổng `3492`, dừng tiến trình cũ. Bấm `Cai-dat-Windows.cmd` hoặc `Cai-dat-macOS.command` dưới tài khoản sẽ vận hành tại bàn. Chờ thông báo bộ nối đã chạy. Bộ cài giữ cấu hình đã lưu khi chạy lại.
3. Chạy nút **Kiểm tra** cùng hệ điều hành để xác minh đầu đọc và anten RF 1. Đăng nhập web kho, mở phiếu xuất theo cá thể và bấm **Đọc tem RFID**. Cho phép trang truy cập ứng dụng trên thiết bị nếu Chrome hỏi. [Kiểm đơn đóng gói](https://htmart-rfid.web.app/packing-check)

## Chọn kết nối hoặc nâng cấp máy đã cài

Mở Terminal hoặc Command Prompt ở thư mục đã giải nén. Để cài qua USB hoặc chuyển sang USB, dùng lệnh theo hệ điều hành.

```text
./Cai-dat-macOS.command fx9600-kich-hoat-usb.json
Cai-dat-Windows.cmd fx9600-kich-hoat-usb.json
```

Để chọn Ethernet, dùng cùng lệnh với tệp cấu hình có `reader.transport` là `ethernet`. Bộ cài thử TLS và xác minh đúng FX9600 trước khi lưu chế độ mới. Có thể chuyển sang đầu đọc khác ở cùng khách và kho bằng tệp được cấp cho máy đó. Sau khi đổi, đăng xuất rồi đăng nhập lại máy để bộ nối dùng cấu hình mới. Để chỉ cập nhật chương trình và giữ cấu hình đang cài, bấm nút cài như bình thường.

## Mở lại sau khi tắt máy hoặc đầu đọc

- Sau khi bật lại máy tính, đăng nhập cùng tài khoản đã cài. Windows tự mở bộ nối khi đăng nhập. Trên macOS, LaunchAgent tự mở và phục hồi tiến trình nếu bị tắt. Nếu Windows đã đăng nhập nhưng bộ nối bị dừng, bấm lại nút cài để mở bằng cấu hình hiện có.
- Khi FX9600 tắt bật riêng, chờ kết nối đã chọn và LLRP TLS sẵn sàng rồi bấm **Đọc tem RFID**. Nếu đang đọc lúc đầu đọc mất điện, thực hiện lượt đọc mới. Bộ nối dùng kết nối TLS mới mỗi lượt.

Nhật ký `connector.log` và cấu hình `connector.json` nằm trong `%LOCALAPPDATA%\HTMart RFID\FX9600 Connector` trên Windows, hoặc `~/Library/Application Support/HTMart RFID/FX9600 Connector` trên macOS.
