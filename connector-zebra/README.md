# Bộ cài HTMart RFID cho máy in Zebra 1.4.0

Bộ này gồm connector, chương trình kiểm máy in và Node.js 24.22.3 cho cả Windows và macOS. Nhân viên đặt tác vụ từ web. Connector chạy trên máy tính ở kho, kết nối đến Zebra và gửi kết quả về web. [Web vận hành](https://htmart-rfid.web.app/login)

| Máy tính | Kết nối với Zebra tại kho |
| --- | --- |
| Windows 10/11 64-bit Intel hoặc AMD, Windows 11 ARM64 | USB với giao diện USB Printing Support hai chiều của Windows, hoặc LAN qua IP và cổng RAW TCP. USB trên Windows ARM64 cần .NET Framework 4.8.1. |
| macOS 13.5 trở lên, Intel hoặc Apple Silicon | USB qua CUPS, hoặc LAN qua IP và cổng RAW TCP. |

Mẫu in hiện hành dành cho **Zebra ZT411R RFID 203 dpi**, cuộn tem đã hiệu chỉnh theo mẫu HTMart. Connector kiểm tra serial, cấu hình RFID và bộ đếm tem trước khi cho tác vụ đi tiếp. Các model, đầu in 300/600 dpi và tem khác cần mẫu ZPL và ca xác nhận riêng. [Nền tảng Node.js](https://github.com/nodejs/node/blob/v24.22.3/BUILDING.md#platform-list) · [USB Printing Support](https://learn.microsoft.com/en-us/windows-hardware/drivers/print/printer-connected-to-a-usb-port) · [Cổng mạng Zebra](https://docs.zebra.com/us/en/printers/software/zpl-pg/r-sgd-wireless-sgd-wireless-commands/r-sgd-wired-internal-wired-ip-port.html)

## Kiểm máy trước khi cài

1. Cắm USB trực tiếp vào máy tính hoặc nối máy in và máy tính vào cùng mạng kho. Bật Zebra, nạp đúng cuộn tem RFID và chờ trạng thái sẵn sàng. Với Windows USB, kiểm tra **USB Printing Support** trong **Device Manager**.
2. Giải nén toàn bộ ZIP. Bản mẫu dùng USB và serial `99J260602708`. Với máy in khác, sửa `printerId` trong `config-mau.json` theo serial được đăng ký. Với LAN, đổi mục `transport` thành `{"type":"tcp","host":"192.168.1.50","port":9100}` và thay IP ví dụ bằng địa chỉ của Zebra. Cổng RAW chỉ dùng trong mạng kho.
3. Chạy `Kiem-tra-Windows.cmd` hoặc `Kiem-tra-macOS.command`. Màn hình phải hiện đúng serial, giá trị `valid` và `void`, và hàng đợi máy in `queued: 0`. Bước này chỉ hỏi trạng thái máy, có thể dùng tệp mẫu trước khi nhận thông tin kích hoạt.

## Cài đặt tại kho

Khi web đã bật **Ghép máy tại kho**, quản trị viên chọn **ZT411R RFID 203 dpi** và đúng kho, rồi tải `ghep-thiet-bi.json`. Đặt tệp cạnh bộ cài, cắm USB hoặc nối máy in vào mạng, rồi chạy nút cài. Bộ cài đọc serial và kiểm tra RFID, hiển thị máy và kho để đối chiếu. Gõ `OK` nếu đúng. Nếu tự tìm qua Ethernet chưa đủ để chọn duy nhất một máy, bộ cài sẽ hỏi IP. Thực hiện trong năm phút. [Màn Thiết bị](https://htmart-rfid.web.app/onboarding/devices)

Với gói nhận máy đã cấp trước, dùng các bước dưới đây.

1. Mở thư mục cài riêng đã chuẩn bị cho kho. Nếu dùng ZIP chung, giải nén rồi đặt tệp `connector-kich-hoat.json` hoặc `KHO-HTMART-Zebra-USB.json` do quản trị viên cấp cạnh nút cài. Giữ tệp này trong thư mục riêng vì tệp chứa quyền in của kho.
2. Bấm `Cai-dat-Windows.cmd` hoặc `Cai-dat-macOS.command`. Bộ cài tự tìm tệp kích hoạt, kiểm máy in và đăng ký khởi động theo tài khoản đang đăng nhập. Trên Mac đã cấu hình trước đó, bộ cài dùng cấu hình hiện có. Trên máy mới chưa có quyền in, bộ cài vẫn cài chương trình và chờ kích hoạt. Khi chuyển quyền in sang máy khác, đối chiếu tác vụ dở dang và dừng connector cũ trước khi bấm cài trên máy đích.
3. Giữ máy tính bật và tài khoản Windows/macOS đã đăng nhập trong ca in. Khi dùng Windows, chạy lại bộ cài để mở lại connector với cấu hình hiện tại. Trên macOS, LaunchAgent tự khởi động lại tiến trình.
4. Sau khi kiểm kết nối trên máy nhận bàn giao, dùng một tác vụ đã duyệt trên web. Đối chiếu đúng một tem vật lý, bộ đếm hợp lệ tăng 1 và VOID giữ nguyên. Tách tem, dùng TC22R đọc Code 128 và đúng một EPC, rồi đối chiếu trạng thái **Đã gán** trên web. Nếu web báo **Cần kiểm tra**, kiểm tem và tác vụ cũ trước khi tạo tem thay.

Với ZT411R khác, quản trị viên nhập mã nhận máy của đúng serial và tải `connector-kich-hoat.json` từ web. Khi nhận mã máy in cấp riêng theo kho, web kích hoạt quyền in ngay. Đặt tệp cạnh bộ cài và giao thư mục cho máy tính tại bàn. Nhân viên chỉ cần cắm dây và bấm cài. Bộ cài thử USB trước, rồi dò ZT411R trên mạng cục bộ nếu cần. Nó xác minh đúng serial trước khi lưu Ethernet. Nếu kho dùng mạng khác hoặc máy in tắt chức năng dò, quản trị viên điền IP Ethernet vào cấu hình hoặc dùng lệnh chọn bên dưới. [Cổng dò máy in Zebra](https://support.zebra.com/article/000031643)

Một bản cài trên máy tại bàn dùng một serial và một nhật ký riêng. Khi đưa máy in khác vào kho, dùng tệp kích hoạt cấp cho serial đó.

## Chọn USB hoặc Ethernet

Mở Terminal hoặc Command Prompt ở thư mục đã giải nén. Chọn ví dụ đúng hệ điều hành và thay IP ví dụ bằng IP của máy in.

```text
./Cai-dat-macOS.command --usb
./Cai-dat-macOS.command --ethernet 192.168.1.50
Cai-dat-Windows.cmd --usb
Cai-dat-Windows.cmd --ethernet 192.168.1.50
```

Cổng mặc định của Ethernet là `9100`. Thêm số cổng sau IP nếu máy in dùng cổng khác. Để kiểm trước khi lưu, dùng nút **Kiểm tra** với cùng tham số. Khi đổi kết nối trên máy đã cài, đợi các tác vụ in đang chạy kết thúc, lưu kết nối rồi đăng xuất và đăng nhập lại máy. Các thông tin kích hoạt và nhật ký in được giữ theo máy in đã đăng ký.

| Hệ điều hành | Thư mục cấu hình và nhật ký |
| --- | --- |
| Windows | `%LOCALAPPDATA%\HTMart RFID\Zebra Connector` |
| macOS | `~/Library/Application Support/HTMart RFID/Zebra Connector` |

Thư mục cài có `connector.log` và `print-journal.sqlite`. Giữ SQLite để khôi phục sau khởi động lại. Khi xử lý lỗi, gửi ảnh màn hình kiểm tra hoặc phần lỗi từ log. Giữ tệp cấu hình có bí mật trong máy được cấp quyền.
