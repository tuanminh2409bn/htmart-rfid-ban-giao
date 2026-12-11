# Hướng dẫn bàn giao HTMart RFID

## Chuẩn bị

| Thiết bị | Gói bàn giao | Cách kết nối |
| --- | --- | --- |
| Zebra ZT411R RFID 203 dpi | `HTMart-Zebra-Connector-1.4.0.zip` | USB hoặc Ethernet qua máy chạy Connector |
| Zebra FX9600 | `HTMart-FX9600-Connector-1.4.1.zip` | Ethernet hoặc USB client qua máy chạy Connector. LLRP bảo mật dùng cổng `5085`. |
| Zebra TC22R | `HTMart-RFID-0.3.4-rc2.apk` | Wi-Fi và mã QR ghép thiết bị |

Chuẩn bị máy Windows hoặc macOS cho Connector, mạng tới web production và ba tem UHF tương thích máy in. Tệp `danh-muc-3-ao.xlsx` dùng để xem và chỉnh danh mục. Tệp [CSV UTF-8](mau/danh-muc-3-ao.csv) dùng trực tiếp để tải lên web. Giữ các mã vạch ở dạng văn bản để giữ số 0 ở đầu.

## 1. Tạo khách hàng và kích hoạt tài khoản quản trị kho

1. Mở [Quản trị HTMart](https://htmart-rfid.web.app/admin) và đăng nhập bằng tài khoản quản trị nền tảng do người phụ trách bàn giao cấp.
2. Chọn **Tạo khách hàng**, điền tên công ty, mã khách hàng và mã quản trị kho. Dùng mã dễ nhận biết và thống nhất cách viết. Ví dụ minh họa dùng `htmart-kho` cho khách và `htmart-kho-admin` cho quản trị kho.
3. Chờ hồ sơ sẵn sàng, chọn **Cấp Key**, đặt thời hạn và xác nhận. Bàn giao Key cho quản trị kho qua kênh riêng. Mục **Xem Key** dùng để kiểm tra Key đang còn hiệu lực trước kích hoạt.
4. Quản trị kho mở [Kích hoạt tài khoản](https://htmart-rfid.web.app/onboarding/activate), nhập mã khách, mã quản trị và Key, rồi đặt mật khẩu.
5. Mở [Đăng nhập kho](https://htmart-rfid.web.app/login), đăng nhập bằng tài khoản vừa kích hoạt. Kiểm tra tên người dùng ở đầu trang.

## 2. Tạo kho và phân quyền nhân viên

1. Vào **Thiết lập → Kho và nhân viên → Tạo kho**. Tạo `kho-htmart` và `kho-htmart-2` nếu thực hành điều chuyển. Mã kho trên các phiếu và báo cáo phải khớp cách viết lúc tạo.
2. Bấm **Tạo nhân viên**, nhập tên, mã tài khoản, mật khẩu ban đầu và gán vai trò theo từng kho. Dùng **Chỉnh quyền → Phân quyền theo kho** để thay đổi sau đó.
3. **Nhân viên kho** lập phiếu, quét và gửi duyệt ở kho được gán. **Quản lý kho** có quyền chốt ở phạm vi được gán. **Chỉ xem** dùng tra cứu. Với điều chuyển, tài khoản cần quyền phù hợp ở cả kho nguồn và kho đích.

## 3. Ghép ba thiết bị

Trong **Thiết lập → Thiết bị → Ghép thiết bị vào công ty**, chọn đúng loại máy. Cấp mã ghép mới cho từng thiết bị. Mã ghép có thời hạn hiển thị trên web.

- **TC22R.** Cài APK, mở màn **Công việc** và chọn **Ghép thiết bị**. Quét QR trên web bằng đầu đọc mã vạch. Khi ghép thành công, thiết bị xuất hiện trong danh sách và máy hiện trạng thái đã ghép. Kho làm việc cho phiếu lấy từ phiên quét của phiếu.
- **ZT411R.** Chọn kho lắp đặt, tải `ghep-thiet-bi.json` vào thư mục ZIP đã giải nén và chạy nút **Cài đặt** đúng hệ điều hành. Cắm USB hoặc nối Ethernet. Đối chiếu serial và kho trước khi xác nhận. Chạy **Kiểm tra** để thấy trạng thái máy in và `RFID OK`, rồi kiểm tra máy xuất hiện tại màn **In tem RFID**. [Hướng dẫn Connector ZT411R](../connector-zebra/README.md)
- **FX9600.** Chọn kho lắp đặt và tải tệp ghép vào đúng bộ cài FX9600. Kết nối Ethernet hoặc USB client, gắn anten đúng cổng, chạy **Cài đặt** rồi đối chiếu MAC. Chạy **Kiểm tra** để xác nhận LLRP bảo mật và anten có tín hiệu. [Hướng dẫn Connector FX9600](../connector-fx9600/README.md)

## 4. Nhập danh mục mẫu và in tem

1. Chọn `kho-htmart`. Vào **Nhập danh mục**, tạo lô `DM-3-AO` và tải CSV UTF-8. Xem trước ba dòng hợp lệ cho `AO-THUN`, `AO-POLO` và `AO-SOMI`.
2. Mở chi tiết lô, đối chiếu tên hàng và mã vạch, rồi duyệt ba dòng. Mẫu chứa ba dòng loại `sku`. Hàng thực hành sẽ vào tồn qua phiếu nhập ở bước 5.
3. Vào **In tem RFID**, chọn máy in và tạo một lệnh cho mỗi cá thể. Dùng mã cá thể, mã vạch tem và EPC riêng. Các giá trị dưới đây dùng cho buổi thực hành trong một danh mục mới.

| SKU | Mã vạch chung của SKU | Mã cá thể | Mã vạch riêng trên tem | EPC RFID |
| --- | --- | --- | --- | --- |
| `AO-THUN` | `000000001101` | `THUN-01` | `000000002101` | `000000000000000000002101` |
| `AO-POLO` | `000000001102` | `POLO-01` | `000000002102` | `000000000000000000002102` |
| `AO-SOMI` | `000000001103` | `SOMI-01` | `000000002103` | `000000000000000000002103` |

4. Trên TC22R, vào **Công việc → Đọc lại tem in**, nhập mã lệnh và chuẩn bị quét. Đặt riêng một tem, dùng cò dưới đọc Code 128 rồi giữ tem gần máy để đọc EPC. Trên web, làm mới lệnh và kiểm tra trạng thái **Đã gán**.
5. Với tem lỗi, dùng thao tác loại bỏ theo trạng thái trên lệnh. Nếu tem có thể đã in ra, cách ly tem cũ. Tạo tem thay cho cùng cá thể với mã vạch và EPC mới, rồi đọc lại trước khi sử dụng. [Quy trình in và thay tem](in-tem-rfid.md)

## 5. Nhập ba áo theo cá thể

1. Vào **Phiếu nhập kho → Lập phiếu nhập**, chọn `kho-htmart` và dùng mã `PN-03-AO-01`. Thêm ba dòng theo **Mã cá thể**, mỗi SKU đi với đúng cá thể ở bảng trên. Kiểm tra tổng dự kiến là ba.
2. Trên phiếu nháp, bấm **Mở phiên quét trên TC22R**. Trên máy, vào **Phiếu kho → Quét QR mở phiếu**. Nếu đang ở phiếu khác, chọn **Đổi phiếu** trước. Dùng cò dưới quét QR trên web và kiểm tra máy hiện đúng mã phiếu.
3. Quét **mã vạch riêng** bằng cò dưới hoặc đọc **RFID** bằng cò trên. Đặt riêng từng tem khi cần xác định tem nào vừa đọc. Đợi TC22R hiện xác nhận hoặc hàng đợi về 0. Bấm **Làm mới phiếu** trên web để xem **3/3**.
4. Bấm **Gửi duyệt**. Người có quyền chốt mở phiếu ở trạng thái **Chờ duyệt**, kiểm tra kho và số lượng rồi chốt. Vào **Tồn kho và sổ kho** ở `kho-htmart`, lọc mã phiếu để đối chiếu một bút toán `+1` cho mỗi SKU.

### Khi dùng chế độ theo số lượng

Chọn SKU và nhập số lượng dự kiến. Dùng mã vạch chung của SKU, quét một lần cho mỗi đơn vị. Với dòng theo cá thể, danh sách mã cá thể quyết định số lượng và mã vạch riêng hoặc EPC của cùng một tem chỉ tính một lần. Sổ kho cập nhật khi phiếu đã chốt.

## 6. Kiểm kê trước khi xuất hoặc điều chuyển

1. Trong **Kiểm kê**, mở phiên mới ở `kho-htmart`, ví dụ `KK-03-AO-01`. Kiểm tra danh sách hệ thống dự kiến có ba cá thể.
2. Trên TC22R, vào **Kiểm kê**, nhập mã phiên. Dùng nút **Quét RFID** hoặc giữ cò RFID để đọc rồi thả cò để dừng. Đọc tách các tem ở ngoài phạm vi kiểm kê nếu kết quả hiện tem lạ hoặc thừa.
3. Làm mới phiên trên web. Kiểm tra khớp đủ ba cá thể, thiếu và thừa bằng 0 trong bài tập này. Quản lý chốt phiên trên web. Sổ kho của phiên kiểm kê khớp đủ sẽ có **0 bút toán điều chỉnh**.

## 7. Xuất một áo và kiểm tra cảnh báo tồn

1. Chọn `kho-htmart`, mở **Cảnh báo tồn kho** và đặt ngưỡng `0` cho `AO-THUN` bằng tài khoản có quyền.
2. Lập `PX-THUN-01` trong **Phiếu xuất kho**, chọn `AO-THUN` và cá thể `THUN-01`. Mở phiên QR trên TC22R, đọc RFID hoặc mã vạch riêng của tem, rồi làm mới phiếu và kiểm tra **1/1**.
3. Gửi duyệt, dùng tài khoản có quyền để chốt. Đối chiếu `AO-THUN` về **0**, đúng một bút toán **−1** và đợt cảnh báo tồn thấp đã mở.

## 8. Điều chuyển áo sơ mi sang kho thứ hai

1. Chọn kho làm việc `kho-htmart`, mở **Phiếu điều chuyển**, lập `PDC-SOMI-01`. Chọn kho nguồn `kho-htmart`, kho đích `kho-htmart-2` và một dòng `AO-SOMI` theo cá thể `SOMI-01`.
2. Mở phiên QR trên TC22R và kiểm tra tuyến hai kho trên máy. Đọc RFID của `SOMI-01` bằng cò trên hoặc quét mã vạch tem bằng cò dưới. Có thể đọc cả hai để kiểm chứng số xác nhận vẫn là **1/1**.
3. Làm mới phiếu, gửi duyệt và chốt trên web bằng tài khoản có quyền ở cả hai kho.
4. Trong **Tồn kho và sổ kho**, lọc `PDC-SOMI-01` riêng ở từng kho. Kho nguồn có đúng một bút toán **−1** và kho đích đúng một bút toán **+1**. Với dữ liệu bài tập, số dư `AO-SOMI` lần lượt là **0** và **1**. Vào **Tồn kho theo cá thể** ở kho đích để tra `SOMI-01`.

## 9. Tra cứu, báo cáo và xử lý sự cố

| Màn | Thao tác và kết quả cần đối chiếu |
| --- | --- |
| **Nhập – xuất – tồn** | Chọn kho, lọc SKU và kỳ. Đối chiếu tồn đầu, nhập, xuất, điều chuyển, điều chỉnh và tồn cuối. Tải CSV cùng bộ lọc. |
| **Giao dịch & luân chuyển** | Chọn kho và kỳ, tìm chứng từ và kiểm tra kho đối ứng của lần điều chuyển. |
| **Tồn kho theo cá thể** | Chọn kho, tìm SKU hoặc cá thể. Đối chiếu mã vạch, EPC và tem có hiệu lực. |
| **Chênh lệch kiểm kê** | Lọc mã phiên, xem các nhóm thiếu, thừa, sai kho và kết quả điều chỉnh. |
| **Lịch sử quét RFID** | Chọn kho và phiên để đối chiếu lượt đọc và kết quả. Dùng tệp Excel nếu màn cho phép xuất. |
| **Cảnh báo tem** | Lọc kho, kỳ và trạng thái. Mở sự kiện để tra nguyên nhân và xác nhận theo quyền. |
| **Kiểm đơn đóng gói** | Khi tính năng được bật cho khách, chọn phiếu xuất đang xử lý, đưa tem trước anten FX9600, bấm **Đọc tem**, đối chiếu đủ rồi xác nhận và ghi nhận bàn giao. |

- **TC22R báo 403 trên phiếu điều chuyển.** Trên web tạo mã mới bằng **Mở phiên quét trên TC22R**. Trên máy chọn **Đổi phiếu → Quét QR mở phiếu**, quét mã rồi kiểm tra có tuyến hai kho trước khi đọc tem áo. Tài khoản mở phiên cần quyền ở cả hai kho.
- **TC22R còn lượt chờ.** Giữ nguyên phiếu và kết nối lại Wi-Fi. Đợi xác nhận từ máy chủ, rồi làm mới phiếu trên web. Số lượt bị từ chối trên máy có thể gồm lượt cũ của phiếu.
- **In xong chưa thấy Đã gán.** Đọc lại Code 128 và EPC trên riêng tem mới. Đối chiếu mã lệnh, kho và cá thể. Với tem lỗi, cách ly và dùng luồng tem thay.
- **Chốt phiếu mất phản hồi.** Mở lại đúng mã phiếu và xem trạng thái cùng sổ kho. Dùng nút thử lại có sẵn nếu giao diện báo cần xác nhận lại lượt cũ.

Xem [bản đồ màn hình và ảnh minh họa](MAN-HINH.md) khi trình chiếu hoặc tra vị trí thao tác.
