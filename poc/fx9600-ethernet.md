# FX9600 · Kết nối trực tiếp qua Ethernet

## Kết quả ngày 26/11/2026

- Mac mini nhận cáp trực tiếp trên `en0` ở 100 Mbps full duplex. Hai đầu dùng địa chỉ link-local. FX9600 trả lời ở `169.254.88.229`, với MAC kết thúc `83:58:E5` khớp ảnh nhãn thân. Giá trị `FX96008538E5` trong biên bản được giữ để đối chiếu. Theo cách đặt tên của Zebra, MAC trên nhãn tương ứng hostname mặc định `FX96008358E5`. [Hướng dẫn kết nối của Zebra](https://www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/product/fxseries-ig-en.pdf)
- Hai gói ping đi qua Ethernet đều có phản hồi. Trang đăng nhập **Reader Administration Console** trả HTTPS 200. LLRP cổng `5084` cũng trả lời lệnh đọc thông tin thiết bị, báo firmware `3.32.37.0`, model `96004` và 4 cổng anten. [Đặc tả LLRP của GS1](https://ref.gs1.org/standards/llrp/1.1.0/)
- Đọc `RegulatoryCapabilities` qua LLRP trả mã quốc gia `704` (Việt Nam). Tại thời điểm kiểm tra, danh sách tác vụ đọc `ROSpec` trống.
- Truy vấn LLRP đọc trạng thái anten báo cả bốn cổng RF đều chưa kết nối. Bài thử hiện xác nhận kết nối mạng và giao tiếp LLRP đọc cấu hình. Để xác minh đọc tem qua FX9600, tắt nguồn, gắn một anten phù hợp vào cổng RF 1, đặt anten hướng vào mẫu thử và đưa cuộn tem ra ngoài vùng đọc. Bật lại đầu đọc rồi kiểm tra đúng cổng trước khi chạy inventory. [Hướng dẫn cắm anten cổng 1](https://prod-www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/product/fx9600-qrg-en.pdf)

## Thử đọc lô 10 tem bằng AN610

Sau khi người dùng nối anten, FX9600 báo cổng RF 1 có kết nối và ba cổng còn lại chưa kết nối. Nhãn anten ghi AN610-SCL71129US, 902–928 MHz. Tác vụ thử LLRP chỉ dùng cổng 1, có thời hạn 3 giây và dùng công suất riêng cho tác vụ. [Ảnh bố trí ban đầu](../test_26_11/6071084179144774871.jpg) · [Nhãn anten](../thietbi/6066580579517403540.jpg) · [Danh sách EPC dự kiến](zt411-lot-01.tsv)

| Bố trí | Công suất | EPC khớp | EPC ngoài lô | Tổng lượt đọc |
| --- | ---: | ---: | ---: | ---: |
| Dải tem áp sát rìa mặt anten | 14 dBm | 4/10 | 0 | 375 |
| Dải tem áp sát rìa mặt anten | 18 dBm | 4/10 | 0 | 389 |

Hai lượt đọc được các tập con khác nhau. Khi đổi lượt, FX9600 có gửi một số bản ghi muộn mang mã `ROSpecID` của lượt trước. Mac dùng `ROSpecID` để gán từng bản ghi vào đúng lượt đo. Sau hai phép thử đã xác nhận danh sách `ROSpec` trống. Để kiểm tra ảnh hưởng của vị trí, giữ 18 dBm và thử lại với dải tem đặt chính giữa cách mặt anten 30–40 cm.

### Quét lại theo yêu cầu người dùng

Hai lượt 3 giây trên cổng RF 1 ở bố trí hiện tại. Người dùng yêu cầu quét lại sau hướng dẫn kê dải tem, khoảng cách thực tế chưa được đo.

| Công suất | EPC khớp | EPC ngoài lô | Tổng lượt đọc | Tem dự kiến còn thiếu |
| --- | ---: | ---: | ---: | --- |
| 18 dBm | 8/10 | 0 | 747 | `DEVONE-L1-09`, `DEVONE-L1-10` |
| 20 dBm | 6/10 | 1 | 763 | `DEVONE-L1-07` đến `DEVONE-L1-10` |

Chọn 18 dBm cho lượt kiểm tra vị trí tiếp theo. Đưa đầu dải có tem `09` và `10` về gần trục giữa của anten. Cả hai tác vụ thử đã dừng và danh sách `ROSpec` trống.

Theo yêu cầu quét tiếp, chạy hai lượt cùng mức 18 dBm trên cổng RF 1. Lượt 3 giây đọc 7/10 EPC, thiếu `02`, `08` và `09`. Lượt 6 giây đọc 8/10 EPC, thiếu `08` và `09`. Cả hai lượt đọc được tem `10` và đều có 0 EPC ngoài lô. Tổng lượt đọc tương ứng 615 và 1415. Đã xóa cả hai tác vụ thử. Cần đặt riêng tem `09` trước tâm anten để kiểm tra thẻ đã nhiều lần vắng mặt ở vị trí hiện tại.

Lượt tiếp theo ở 18 dBm trong 6 giây trên cổng RF 1 đọc 9/10 EPC, gồm `DEVONE-L1-08` và `DEVONE-L1-09`. Chỉ thiếu `DEVONE-L1-07`, có 0 EPC ngoài lô và 1503 lượt đọc. Hợp hai lượt 6 giây khớp đủ 10 EPC trong danh sách dự kiến. Chưa có lượt đơn lẻ đạt 10/10. Tác vụ thử đã dừng và danh sách `ROSpec` trống.

### Chuyển báo cáo trực tiếp vào backend

Ngày 26/11/2026, Mac mini nhận đúng FX9600 trên Ethernet. Lúc đầu cả bốn cổng báo chưa có anten. Sau khi chủ dự án nối lại cáp và bật nguồn, đầu đọc xác nhận ANT 1 có anten. Dải tem nằm trên mặt đen AN610. Adapter trên Mac nhận báo cáo LLRP và gửi trực tiếp vào backend HTTP nội bộ.

| Lượt và tệp báo cáo | Thời gian đọc | Gói nhận | EPC khớp | Lượt đọc đúng ROSpec | EPC ngoài lô | Bản ghi khác ROSpec |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Trọn lượt](fx9600-live-lot-01.json) | 6 giây | 254 | 10/10 | 1.621 | 0 | 0 |
| [Ngắt kết nối TCP trên Mac](fx9600-live-ngat-lot-01.json) | 2,018 giây tới lúc ngắt | 83 | 10/10 | 515 | 0 | 3 |
| [Lượt mới sau kết nối lại](fx9600-live-khoi-phuc-lot-01.json) | 6 giây | 248 | 10/10 | 1.617 | 0 | 3 |

Cả ba lượt dùng ANT 1 ở 18 dBm. Khi kết nối lại sau lần ngắt chủ động, đầu đọc vẫn báo ROSpec của lượt bị ngắt đang hoạt động. Adapter xóa đúng ROSpec đó trước khi chạy lượt mới. Ba bản ghi muộn ở mỗi lượt sau mang ID của lượt ngay trước và được backend loại khỏi số đếm. Tệp lượt bị ngắt chỉ phản ánh các báo cáo Mac đã thu.

Đã so sánh kết quả backend trước và sau khi gửi lại từng tệp. Số lượt đọc, tập EPC và bộ đếm bản ghi muộn đều giữ nguyên. Kho thử `KHO-A` có 0 dòng ghi sổ. Cuối bài thử, Mac mở kết nối mới và xác nhận danh sách ROSpec trống. Kết quả này dùng cho PoC adapter LLRP trên bàn. IoT Connector HTTPS, mất nguồn và vùng đọc thực địa còn chờ thử.

### Điểm nhận IoT Connector qua HTTPS

Điểm nhận thử dùng địa chỉ Ethernet riêng của Mac và chỉ nhận POST tại đường dẫn của lượt đang thử từ IP FX9600. Nó nhận sự kiện `SIMPLE` hoặc `INVENTORY` theo tài liệu Zebra. Mỗi sự kiện đi vào API đối chiếu sẵn có với một mã yêu cầu ổn định khi gửi lại. Với ca thử này, trường anten nếu có phải là ANT 1. [Định dạng sự kiện Zebra](https://zebradevs.github.io/rfid-ziotc-docs/_static/tagDataEvents/redoc-static.html)

Dùng một chứng chỉ máy chủ có IPv4 của Mac trong SAN và được ký bởi CA của bài thử. Lưu khóa riêng ngoài workspace. Bật kiểm tra hostname và chứng chỉ máy chủ trên đầu đọc. Dùng cấu hình IoT Connector riêng cho bài thử và ghi lại cấu hình gốc trước khi thay đổi. [Cấu hình HTTPS trong IoT Connector](https://zebradevs.github.io/rfid-ziotc-docs/other_cloud_support/HTTP_POST/web.html)

```sh
# Terminal 1. backend trên 127.0.0.1:3030
HTMART_POC_DB="$test_dir/nhap-kho.sqlite" node poc/nhap-kho-http.mjs

# Terminal 2. điểm nhận trên IP Ethernet của Mac, cổng 3444
node poc/fx9600-iot-https.mjs "$mac_ip" "$reader_ip" "$run_id" \
  "$test_dir/server.key" "$test_dir/server.pem" "$test_dir/capture.jsonl"
```

Lệnh in URL và mã phiên. Cấu hình Tag Data Interface trỏ đến URL đó, đọc trên ANT 1 với dải tem lô 01, rồi dừng đọc và đối chiếu phiên bằng `GET /scan-sessions/{sessionId}` trên Mac. So sánh số EPC khớp, thiếu và ngoài lô với danh sách chuẩn.

Đã kiểm tra điểm nhận bằng dữ liệu mô phỏng theo lô 01. Client có CA thử gửi thành công, client thiếu CA bị từ chối, gói sai anten bị từ chối trước khi ghi, 10/10 EPC khớp và gửi lại một sự kiện giữ nguyên số đếm. [Kết quả thiết bị thật](#tiếp-tục-sau-khi-đổi-mật-khẩu)

### Khôi phục cài đặt gốc ngày 27/11/2026

- Trước khi reset, truy vấn LLRP đọc được vùng Việt Nam `704`, ANT 1 có anten và danh sách `ROSpec` trống. Chủ dự án giữ nút RESET trên đầu đọc theo hướng dẫn Zebra và xác nhận đèn PWR sáng xanh sau khi máy khởi động lại. [Quy trình reset của Zebra](https://support.zebra.com/de/article/000019451)
- Mac ghi nhận Ethernet gián đoạn rồi kết nối lại với cùng MAC kết thúc `83:58:E5` tại `169.254.88.229`. Safari đăng nhập được bằng thông tin mặc định đến bước yêu cầu đổi mật khẩu. Đã bật lại HTTPS cho trang quản trị và kiểm tra phản hồi HTTP 200 qua TLS. Đầu đọc xuất trình chứng chỉ tự ký mới mang tên `FX96008358E5`. Safari dừng ở bước người dùng xác minh chứng chỉ và tự đặt mật khẩu mới. [Đăng nhập lần đầu trong hướng dẫn Zebra](https://www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/product/fxseries-ig-en.pdf#page=19)
- Sau reset, kết nối LLRP cổng `5084` bị từ chối. Cần đăng nhập quản trị, kiểm tra lại vùng Việt Nam và ANT 1 trước khi đọc RF, sau đó cấu hình và kiểm thử IoT Connector trên thiết bị thật.

### Tiếp tục sau khi đổi mật khẩu

- Chủ dự án đã đổi mật khẩu quản trị và Safari mở được trang quản trị. Trang cấu hình vùng ban đầu hiển thị `Not Set`. Đã lưu vùng và chuẩn `Vietnam`. LLRP trên cổng `5085` dùng TLS 1.3, xác nhận mã vùng `704`, tám kênh nhảy tần từ 918,75 đến 922,25 MHz, ANT 1 có anten và danh sách `ROSpec` trống.
- Mac mở điểm nhận HTTPS thử trên Ethernet với SQLite riêng và kiểm tra được TLS với CA của bài thử. FX9600 đã lưu endpoint `HTMart-HTTPS-PoC` ở `Tag Data Interface1` với xác minh chứng chỉ và tên máy chủ. Đầu đọc báo không cài được gói PKCS#12 dùng RC2 mặc định và chấp nhận gói thử lại với AES và tên `HTMartPoC`. Chủ dự án xác nhận dải 10 tem đặt trên anten AN610. [Hướng dẫn cấu hình từ Zebra](https://zebradevs.github.io/rfid-ziotc-docs/other_cloud_support/HTTP_POST/web.html)
- Start ban đầu trả lỗi `RC request cannot be processed when LLRP is configured as data endpoint`. Sau lần khởi động lại thường từ trang quản trị, `Tag Data Events Interface1` báo `connected` và cả `Management Interface` lẫn `Control Interface` báo `LOCAL-REST`. Lượt đầu theo cấu hình Simple khi mới khởi động khớp 9/10 và thiếu tem `DEVONE-L1-01`. Gói này không có trường anten nên chưa dùng để xác minh cổng phát.
- Khi IoT Connector đã kết nối, chọn `Low Interference`, chỉ bật ANT 1 ở 18 dBm và bật metadata `ANTENNA` và `RSSI`. Lượt xác nhận gửi một gói `SIMPLE` gồm 10 sự kiện, tất cả báo anten 1. Hai gói đi trực tiếp từ `169.254.88.229` qua TLS 1.3. Lượt cuối khớp 10/10 EPC với TSV, 0 tem ngoài lô. Gộp hai lượt có 19 lượt đọc và 10 EPC khớp. Đã dừng quét và xác nhận nút Stop bị vô hiệu khi đầu đọc nghỉ. [Dữ liệu nhận thật](fx9600-iot-https-lot-01.json) · [Danh sách EPC](zt411-lot-01.tsv)
- Phát lại 10 sự kiện của gói cuối vào cùng phiên backend với cùng mã yêu cầu. Kết quả đối chiếu giữ nguyên 19 lượt đọc và 10 EPC duy nhất. Bộ kiểm thử Node đạt 25/25. Đã dừng các tiến trình thử trên Mac và giữ cấu hình IoT Connector trên đầu đọc. Khi chạy lại, xác nhận `Tag Data Events Interface1` đã kết nối rồi kiểm tra `Low Interference`, ANT 1 và công suất 18 dBm trước khi bấm Start.
