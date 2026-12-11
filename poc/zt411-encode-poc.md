# PoC ZT411 · In và ghi một tem RFID

Món hàng mẫu **DEVONE-POC-2** tương ứng với EPC 96 bit `4445564F4E452D504F432D32`. Tem dùng cho bài này lấy từ cuộn trong ZT411. Tem rời đã thử bằng TC22R mang mã **DEVONE-POC-1** và được để ngoài khu vực đọc khi xác minh.

1. Bật ZT411, nối cổng USB-B mặt sau với Mac, lắp cuộn tem và đóng đầu in. Xác nhận máy ở trạng thái sẵn sàng và đã chọn đúng phương pháp in theo loại vật tư. Nếu dùng in truyền nhiệt, cần ribbon.
2. Nếu cuộn này chưa được hiệu chỉnh, hiệu chỉnh cảm biến tem trước. Đóng đầu in, nhấn FEED để đưa ít nhất một tem qua máy, rồi chạy **RFID Calibrate**. Chờ màn hình báo kết quả.
3. Gửi [tệp ZPL](zt411-encode-poc.zpl) đến đúng máy in khi đã sẵn sàng. Tệp yêu cầu một tem và giới hạn một lần thử trên vật tư trước khi bỏ tác vụ lỗi. Khi tem ra có chữ VOID hoặc không rõ kết quả, tách riêng đầu ra và kiểm tra trạng thái trước khi gửi lại.
4. Đối chiếu chữ in **DEVONE-POC-2** trên tem. Đưa riêng tem đã in tới TC22R, giữ cuộn và tem POC-1 ngoài vùng đọc. Bài thử đạt khi chữ in đúng và Inventory đọc đúng một EPC duy nhất khớp đủ 24 ký tự hex.

Mac đã nhận TC22R qua ADB và CUPS phát hiện ZT411R 203 dpi ZPL qua USB. Máy in báo **Ribbon Out** và hai trục ribbon trống. Người dùng thử miết móng tay trên tem cùng cuộn và không thấy vệt sẫm. Cuộn nhiều khả năng là tem truyền nhiệt, cần xác nhận mã vật tư và lắp ribbon tương thích với bề mặt tem. Bài in và encode đang chờ hết cảnh báo. [Thông số ribbon ZT411](https://docs.zebra.com/us/en/printers/industrial/zt411-zt421-ug/c-zt4x1-specs/r-zt4x1-ribbon-specifications.html)

[Menu RFID của Zebra](https://docs.zebra.com/us/en/printers/industrial/zt411-zt421-ug/c-zt4x1-configuration/r-changing-printer-settings/r-zt4x1-user-menus/r-zt4x1-rfid-menu.html) · [Lệnh ghi RFID](https://docs.zebra.com/us/en/printers/software/zpl-pg/c-zpl-rfid-zpl-rfid-commands/r-zpl-rfid-rf.html) · [Giới hạn thử tem](https://docs.zebra.com/us/en/printers/software/zpl-pg/c-zpl-rfid-zpl-rfid-commands/r-zpl-rfid-rs.html)

## Kết quả trên ZT411 · 26/11/2026

- Sau khi lắp ribbon, máy báo Idle. Mac gửi lệnh ZPL qua USB trực tiếp bằng backend USB của CUPS và nhận được phản hồi từ máy in. Máy báo Thermal Transfer và Gap/Notch.
- Gửi `~JC` để hiệu chỉnh cảm biến tem và ribbon, sau đó `~PH` để cấp một tem. `~HS` trả chiều dài 179 dot sau hiệu chỉnh. Chạy `^HR` để hiệu chỉnh RFID. Khi hàng đợi trở về 0, máy báo vị trí ghi `B14`, mức đọc 21 và mức ghi 24. Trong lúc hiệu chỉnh, trạng thái RFID từng trả `NO TAG FOUND`.
- Đổi chế độ cấp tem từ Peel Off sang Tear Off theo đường giấy hiện tại. Gửi đúng một lệnh `DEVONE-POC-2`, dùng vị trí `B14` đã đo và giới hạn một lần thử trên vật tư.
- Sau lệnh, bộ đếm RFID hợp lệ tăng từ 0 lên 1, bộ đếm VOID là 0. Máy báo không có lỗi chung, không có cảnh báo và không còn tác vụ trong bộ đệm.
- TC22R đã mở Inventory qua ADB. Lượt quét tại vị trí hiện tại, trước khi có xác nhận tem mới được đặt trước đầu đọc, thấy 6 EPC và chưa thấy mã POC-2. Chờ xác nhận chữ in và quét riêng tem mới để kết luận bài thử.

## Kiểm tra tem ra trắng

Người dùng xác nhận chưa thấy chữ `DEVONE-POC-2`. Bộ đếm hợp lệ của máy chỉ là bằng chứng phía máy ghi RFID. Chưa xác nhận được chữ in và EPC trên cùng một tem vật lý.

Đọc cấu hình qua USB thấy Thermal Transfer, độ đậm 20, tốc độ 2 ips, chiều rộng 799 dot, chiều dài 179 dot và offset ngang/dọc bằng 0. Đã gửi một lệnh chẩn đoán qua USB in chữ `PRINT TEST` và vạch đen, không có lệnh ghi EPC. Máy trả hàng đợi trống, không lỗi và không cảnh báo. Người dùng xác nhận tem chẩn đoán được cấp ra nhưng vẫn trắng. Ưu tiên kiểm tra ribbon chạy giữa đầu in và mặt tem, mặt phủ mực hướng vào tem, ribbon căng trên trục thu và lớp ribbon tương thích với bề mặt tem. Giữ lần ghi POC-2 trước đó để đối chiếu qua TC22R, tránh gửi lại cùng EPC khi chưa tìm được tem.

Sau khi người dùng kiểm tra lại cách lắp ribbon, gửi lại đúng một tem chẩn đoán `PRINT TEST` qua USB. Máy nhận lệnh, bộ đệm trở về 0 và báo 0 lỗi, 0 cảnh báo. Ảnh người dùng cho thấy mực chuyển loang trên một vùng hẹp và chữ chưa đọc được. [Ảnh tem](../test_26_11/6068832379331089877.jpg)

Gửi một tem chẩn đoán ba ô đặc cùng kích thước ở ba vị trí ngang khác nhau, với độ đậm 20 và tốc độ 2 ips. Máy xử lý hết lệnh và báo 0 lỗi, 0 cảnh báo. Cần ảnh tem mới để xác định mực chuyển kém đồng đều hay chỉ mất ở một vùng. Lệnh chẩn đoán không ghi EPC.

Ảnh tem ba ô cho thấy ô trái hầu như trắng, ô giữa loang và ô phải đậm hơn nhưng vẫn thiếu mực. Sau khi người dùng để máy bật khoảng 20 phút, gửi lại đúng một tem ba ô với cùng cấu hình. Máy nhận lệnh, bộ đệm trống, báo 0 lỗi và 0 cảnh báo. Chờ quan sát tem in lại. [Ảnh lần đầu](../test_26_11/6068832379331089907.jpg)

Sau khi người dùng dịch dây tem vào giữa khung in, mẫu cũ chỉ hiện rõ hai ô. Giữ nguyên vị trí dây tem, độ đậm 20 và tốc độ 2 ips, rồi dịch cả ba ô sang phải 83 dot (khoảng 10 mm). Máy xử lý một tem, báo 0 lỗi và 0 cảnh báo. Ảnh xác nhận đủ ba ô trên mặt tem, nhưng cả ba vẫn thiếu mực, rõ nhất ở nửa dưới mỗi ô. Dịch tọa độ giải quyết việc thiếu ô trong lần thử này. Chất lượng mực vẫn cần kiểm tra riêng. Tem chẩn đoán không ghi EPC. [Ảnh ba ô sau khi dịch](../test_26_11/6068832379331089922.jpg)

Người dùng xác nhận ribbon vẫn căng và đã đẩy dây tem sát vào trong. Tăng độ đậm từ 20 lên 24 qua USB và gửi một tem ba ô ở các tọa độ 131, 214, 297 dot với tốc độ 2 ips. Máy xác nhận độ đậm 24, bộ đệm trống, 0 lỗi và 0 cảnh báo. Lệnh thử không ghi EPC. Chờ ảnh mặt tem. Vị trí dây tem cũng đã thay đổi so với ảnh ở độ đậm 20, nên nếu cần đo riêng tác động của độ đậm, phải đối chiếu ở cùng vị trí dây tem.

Ảnh ở độ đậm 24 cho thấy vùng mực đậm hơn và cả ba ô bị cắt ngang tại khe giữa hai tem. Giữ dây tem ở vị trí hiện tại, chạy `~JC` qua USB để hiệu chỉnh cảm biến tem và ribbon. Máy báo Gap/Notch, cảm biến xuyên sáng và chiều dài đo lại 177 dot, so với 179 dot trước hiệu chỉnh. Gửi một tem với đúng mẫu ba ô cũ, độ đậm 24 và tốc độ 2 ips. Máy trả bộ đệm trống, 0 lỗi và 0 cảnh báo. Ảnh sau hiệu chỉnh xác nhận cả ba ô đậm đều và nằm trọn trên một tem. Bài thử căn vị trí và in ô đặc đạt trên cuộn hiện tại. Bài thử mã vạch và đọc lại EPC vẫn cần xác nhận riêng. [Ảnh trước hiệu chỉnh](../test_26_11/6068832379331089927.jpg) · [Ảnh sau hiệu chỉnh](../test_26_11/6068832379331089930.jpg)

## Một tem mẫu có chữ, mã vạch và EPC

- Sau khi căn lại cuộn, chạy `^HR`. Khi hàng đợi trống, máy báo vị trí ghi `B12`, mức đọc 19 và mức ghi 21.
- Gửi một tem thử mới qua USB, ở độ đậm 24 và tốc độ 2 ips. Dòng chữ và Code 128 cùng mang giá trị `DEVONE-POC-3`. Giá trị EPC dự kiến là `4445564F4E452D504F432D33` (96 bit). Dùng `^RS8,B12,,1,N` để giới hạn một lần thử trên vật tư.
- ZT411 trả bộ đệm trống, 0 lỗi, 0 cảnh báo. Bộ đếm tem RFID hợp lệ tăng từ 1 lên 2. Bộ đếm VOID là 0. [Lệnh Code 128 của Zebra](https://docs.zebra.com/us/en/printers/software/zpl-pg/c-zpl-zpl-commands/r-zpl-bc.html)
- Sau khi người dùng tách tem mới, TC22R dùng 123RFID Mobile để đọc `4445564F4E452D504F432D33`. Lượt Inventory khoảng 2 giây thấy đúng 1 EPC duy nhất, 5 lượt đọc, RSSI hiển thị −39. Đã dừng Inventory. [Ảnh EPC](zt411-poc3-epc.png)
- Ngắt phiên kết nối trong 123RFID Mobile sau lượt Inventory và bật profile DWDemo vốn đang tắt. TC22R giải mã mã vạch trên cùng tem thành `DEVONE-POC-3`, bộ giải mã `CODE128`. Mac đối chiếu giá trị barcode và EPC đọc lại, khớp đủ 24 ký tự hex. Bài thử đạt trên một tem. [Ảnh mã vạch](zt411-poc3-barcode.png)

## Chỉnh vị trí chữ và mã vạch

Ảnh tem `DEVONE-POC-3` cho thấy phần trên dòng chữ bị cắt ở mép. Mẫu `DEVONE-TEST4` dịch cả hai trường xuống 24 dot (khoảng 3 mm ở 203 dpi), đưa tọa độ dọc của chữ từ 21 lên 45 và của Code 128 từ 58 lên 82. Mac gửi đúng một tem qua USB ở độ đậm 24 và tốc độ 2 ips. Máy trả bộ đệm trống, 0 lỗi, 0 cảnh báo, số tem RFID hợp lệ 2 và VOID 0 như trước. Mẫu này chỉ in mặt tem. Người dùng xác nhận tem vừa in đẹp và đúng vị trí. Dùng tọa độ đã kiểm tra làm bố cục cho lô thử trên cuộn hiện tại. [Ảnh tem cũ](../test_26_11/6068832379331089951.jpg) · [Mẫu ZPL đã dịch xuống](zt411-layout-test.zpl)

## Lô thử 10 tem

- Dùng bố cục đã dịch xuống với vị trí ghi `B12`, mức đọc 19, mức ghi 21, độ đậm 24 và tốc độ 2 ips. Gửi `DEVONE-L1-01` trước, sau đó gửi chín mẫu riêng `DEVONE-L1-02` đến `DEVONE-L1-10` qua USB. Mỗi mẫu có một mã vạch, một EPC và giới hạn một lần thử trên vật tư. [Danh sách mã vạch và EPC dự kiến](zt411-lot-01.tsv)
- Sau tem đầu, bộ đếm hợp lệ từ 2 lên 3. Sau cả lô, bộ đếm từ 2 lên 12, VOID vẫn 0, hàng đợi trống, 0 lỗi và 0 cảnh báo. Cần tách lô khỏi cuộn để chạy ba lượt đọc EPC độc lập và xác minh cặp mã vạch/EPC trên từng tem.

### Đọc lại EPC bằng TC22R

Người dùng tách dải 10 tem khỏi cuộn và đặt trước TC22R. Mac điều khiển 123RFID Mobile qua ADB, bắt đầu và dừng từng lượt khoảng 4 giây. Đối chiếu tập EPC với TSV, gồm cả các dòng phải cuộn màn hình để xem.

| Lượt ở 30 dBm | EPC khớp | EPC ngoài lô | Tổng lượt đọc hiển thị |
| --- | ---: | ---: | ---: |
| 1 | 10 | 0 | 2540 |
| 2 | 10 | 1 | 1920 |
| 3 | 10 | 0 | 2636 |

Không thiếu EPC dự kiến ở cả ba lượt. EPC ngoài lô xuất hiện hai lần đọc trong lượt 2, RSSI hiển thị −76. Chưa xác định được nguồn tem ngoài lô. Đối chiếu mã vạch/EPC trên từng tem là phép thử riêng.

Giảm công suất TC22R tạm thời xuống 24 dBm và chạy thêm ba lượt với dải tem đang đặt trước máy.

| Lượt ở 24 dBm | EPC khớp | EPC ngoài lô | Tổng lượt đọc hiển thị |
| --- | ---: | ---: | ---: |
| 1 | 10 | 0 | 2688 |
| 2 | 10 | 0 | 2683 |
| 3 | 10 | 0 | 2675 |

Cả ba tập EPC ở 24 dBm đều khớp TSV. Sau thử nghiệm, đã khôi phục 30 dBm và xác nhận Inventory dừng. Số liệu áp dụng cho bố trí thử trên bàn. Mức công suất khi triển khai cần đo ở vùng đọc thực tế. [Cài đặt công suất anten trong 123RFID Mobile](https://prod-www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/software/123rfid-mobile-app-ug-en.pdf)

## Bài thử số 3 qua công cụ USB · 27/11/2026

- Công cụ Node xác định đúng ZT411R 203 dpi theo serial, đọc trạng thái hai chiều qua USB và gửi một tác vụ ZPL in Code 128 kèm EPC 96 bit. Công cụ kiểm tra cấu hình cuộn đã hiệu chỉnh, vị trí ghi `B12`, mức đọc `19` và mức ghi `21`. Máy báo độ đậm gốc 20. Dùng `^MD4` để in ở mức 24 cho tem thử và đã xác nhận độ đậm tương đối trở về 0. [Công cụ USB](zt411-usb.mjs) · [Hướng dẫn độ đậm ZPL](https://docs.zebra.com/us/en/printers/software/zpl-pg/c-zpl-zpl-commands/r-zpl-md.html)
- Với tem `DEVONE-T3-01`, bộ đếm hợp lệ tăng 12 → 13, VOID giữ 0, hàng đợi rỗng, không có lỗi hay cảnh báo. Firmware trả chuỗi rỗng ở trường lỗi RFID sau ghi. Đã kiểm chứng cấu hình kiểm tra chấp nhận trường này khi bộ đếm hợp lệ tăng đúng một, VOID giữ nguyên và trạng thái máy đủ điều kiện. Gửi lại cùng đường dẫn nhật ký bị từ chối trước khi in, bộ đếm vẫn 13. [Trạng thái RFID của Zebra](https://docs.zebra.com/us/en/printers/software/zpl-pg/c-sgd-rfid-commands-/r-sgd-rfid-error-response.html)
- TC22R quét Code 128 bằng nút sườn và đọc EPC `4445564F4E452D54332D3031` trên cùng tem. Hai lượt qua ứng dụng HTMart ở 24 dBm nhận EPC dự kiến cùng lần lượt 1 và 2 EPC khác. Phiếu thử SQLite ghi đúng một món sau cả barcode và EPC, với 0 dòng sổ kho. Lượt 123RFID Mobile ở 10 dBm, khi đã tách tem khỏi cuộn, chỉ thấy đúng EPC dự kiến trong 203 lần đọc. Đã dừng Inventory và trả công suất trong 123RFID Mobile về 30 dBm. [Dữ liệu thiết bị và phiếu thử](zt411-test3-20261127.json)

Để chạy lại từ Mac, đặt `serial`, `barcode` và `journal` theo máy in và tác vụ. `barcode` là mã thử mới gồm 12 ký tự, bắt đầu bằng `DEVONE-`. Giữ nguyên đường dẫn nhật ký khi kiểm tra hoặc gửi lại cùng tác vụ. Tách tem vừa in và đối chiếu barcode cùng EPC bằng TC22R trước khi dùng tem.

```sh
node poc/zt411-usb.mjs status "$serial"
node poc/zt411-usb.mjs print "$serial" "$barcode" "$journal"
```

Nhật ký được ghi trước khi gửi để khi gián đoạn có thể kiểm tra đầu ra trước khi quyết định bước tiếp theo. Bài thử trên bàn xác nhận luồng một tem. Bài nghiệm thu theo lô, in lại có kiểm soát và xử lý tem cũ thuộc phạm vi tích hợp worker in.

## Worker in tem trong backend PoC

Worker dùng nhật ký SQLite của backend và adapter USB trên Mac. Tác vụ lưu mã, SKU, cá thể, barcode, EPC, mẫu và máy in. Trước khi gửi ZPL, worker lưu thêm lệnh chính xác và trạng thái máy in. Gửi lại cùng mã và nội dung trả trạng thái đã lưu. Đổi nội dung dưới cùng mã trả HTTP 409.

| Trạng thái | Ý nghĩa |
| --- | --- |
| `queued`, `sending` | Đã lưu tác vụ, hoặc đã lưu lệnh và worker đang gửi. |
| `awaiting_readback` | Bộ đếm xác nhận đúng một tem hợp lệ. Chờ đối chiếu trên tem vật lý. |
| `needs_check` | Kết quả gửi chưa rõ hoặc lượt đọc lại chưa khớp. Sau khởi động lại, tác vụ đang gửi chuyển sang trạng thái này và giữ nguyên mã tác vụ. |
| `not_sent`, `voided` | Kiểm tra trước khi gửi thất bại, hoặc máy in báo tăng bộ đếm VOID. Giữ trạng thái và chi tiết để xử lý trên bàn. |
| `rejected` | Người vận hành báo tem vật lý bị hỏng. Tác vụ giữ lý do và chặn xác minh. |
| `assigned` | Barcode Code 128 và EPC duy nhất trong lần đọc cùng khớp. Cá thể có thể được thêm vào phiếu nhập. |

Thử trước với máy in mô phỏng và một tệp SQLite riêng. Bỏ trống `HTMART_ZT411R_SERIAL` để máy mô phỏng dùng bộ đếm của bài số 3. Mẫu hiện tại nhận barcode thử dạng `DEVONE-XXXXX` và EPC 96 bit dạng hex.

```sh
worker_dir=$(mktemp -d)
HTMART_POC_DB="$worker_dir/worker.sqlite" HTMART_ZT411R_SERIAL= node poc/nhap-kho-http.mjs
```

Tạo SKU, gửi tác vụ và đọc trạng thái từ terminal thứ hai.

```sh
base=http://127.0.0.1:3030
curl -fsS -H 'Content-Type: application/json' -d '{"sku":"ZT411R-POC","barcodes":["SKU-THU"]}' "$base/skus"
curl -fsS -H 'Content-Type: application/json' -d '{
  "id":"job-t3","itemId":"item-t3","sku":"ZT411R-POC","barcode":"DEVONE-T3-01",
  "expectedEpc":"4445564F4E452D54332D3031","templateId":"ZT411R-203-B12-v1","printerId":"ZT411R-SIM"
}' "$base/print-jobs"
curl -fsS "$base/print-jobs/job-t3"
node --test poc/worker-in-tem.test.mjs
```

Với máy thật, dùng một tệp SQLite thử riêng, đặt `HTMART_ZT411R_SERIAL` theo serial USB và dùng chính giá trị đó làm `printerId`. Tạo mã tác vụ, barcode và EPC mới cho tem vật lý. Trước khi quét, tách một tem vừa in khỏi cuộn và để xa các tem khác. [Cách gửi cặp mã trực tiếp từ TC22R](tc22r-android/README.md#đọc-lại-tem-của-worker-zt411r)

### Tái in có kiểm soát

Gửi tác vụ mới vào `POST /print-jobs` với cùng `itemId` và `sku`, một mã tác vụ mới, barcode mới và EPC mới. Thêm `replacesJobId`, `reason` và `oldLabelDisposition`. Cả barcode lẫn EPC của các lần in trước được giữ trong lịch sử và dành riêng.

- Dùng `quarantined` sau khi đã cách ly tem cũ hoặc đầu ra của tác vụ lỗi. Áp dụng khi tác vụ cũ báo `voided`, đang `needs_check`, đã `rejected` hoặc đã `assigned`.
- Khi tem vật lý bị hỏng trước khi đọc lại, ghi nhận qua `POST /print-jobs/{id}/reject` với `requestId` và `reason`. Tác vụ chuyển `rejected` và chặn gán dù bộ đếm máy in báo hợp lệ. Đối chiếu tem bình thường qua `verify`.
- Dùng `not_printed` khi tác vụ cũ có trạng thái `not_sent`, tức lỗi trước bước gửi.
- `replacedByJobId` trên tác vụ cũ cho biết tem cũ đã được thay. Barcode và EPC cũ ngừng được dùng để ghi nhận cá thể. Phiếu đang mở giữ mã cá thể và các lượt đã ghi nhận, đồng thời chờ tem thay được xác minh trước khi duyệt hoặc chốt. Tác vụ `assigned` có `replacedByJobId` là bản ghi lịch sử.
- Gửi lại cùng tác vụ thay chỉ truy xuất bản ghi đã lưu. Nếu tem thay cũng lỗi, xử lý đầu ra và mở một tác vụ mới trỏ vào tác vụ thay bị lỗi. Mỗi yêu cầu và lần đổi trạng thái được lưu trong SQLite.

Chạy lô thử bằng một tác vụ cho mỗi tem và kiểm theo từng mã. Khi đọc lại, bấm nút sườn TC22R cho lần xác minh đang mở. Giữ các tem đã tách ở ngoài vùng đọc. Lô kiểm thử mô phỏng dùng dữ liệu VOID thực của `DEVONE-W1-01`, tạo thêm một ca mất phản hồi sau encode, rồi xác minh hai tem thay và một tem đạt ngay. [Kiểm thử lô và tái in](worker-in-tem.test.mjs)

### Lô B4 trên ZT411R và TC22R · 27/11/2026

Ba tác vụ ban đầu, sau đó hai tác vụ thay cho cùng cá thể 01. Người vận hành xác nhận đã tách riêng đầu ra 01 và 04 trước từng lần thay.

| Tác vụ | Kết quả thực tế |
| --- | --- |
| `DEVONE-B4-01` | ZT411R báo VOID. Tác vụ nối tới tem thay 04. |
| `DEVONE-B4-02` và `DEVONE-B4-03` | ZT411R báo hợp lệ. TC22R đọc khớp từng cặp Code 128 và EPC ở 10 dBm, rồi khôi phục 27 dBm. Sau đó TC22R quét lại tem 02 qua DataWedge, phiếu nháp nhận 1/1 món. |
| `DEVONE-B4-04` | ZT411R báo VOID cho tem thay 01. Tác vụ nối tới tem thay 05. |
| `DEVONE-B4-05` | Máy in báo hợp lệ. Người vận hành báo tem vật lý hỏng trước khi quét. Backend lưu `rejected` và giữ cá thể 01 chờ tem hợp lệ. |

Sau năm lần gửi, bộ đếm hợp lệ tăng 14 → 17 và VOID tăng 1 → 3. Gửi lại năm tác vụ trả các bản ghi đã lưu. Hai tem đã xác minh được dùng trong luồng nhập, xuất và điều chuyển ở SQLite thử. Số dư cuối A=0/B=1 và cả năm tác vụ khôi phục đúng sau khi khởi động lại. [Bằng chứng lô B4](zt411-batch-20261127.json)

Nguyên nhân của hai lần VOID và dạng hỏng trên mặt tem 05 còn cần đối chiếu với tem vật lý. Máy dùng vị trí B12. Zebra mô tả vị trí B là kéo lùi và yêu cầu chừa giấy đế để máy có hành trình. Cần kiểm lại cách tách tem, vị trí inlay, hiệu chỉnh vật tư và nguồn RF theo quy trình Zebra trước bài thử lô U06. [RFID Menu của Zebra](https://docs.zebra.com/us/en/printers/industrial/zt411-zt421-ug/c-zt4x1-configuration/r-changing-printer-settings/r-zt4x1-user-menus/r-zt4x1-rfid-menu.html) · [Chẩn đoán lỗi RFID của Zebra](https://docs.zebra.com/us/en/printers/industrial/zt411-zt421-ug/c-zt4x1-troubleshoot/c-zt4x1-troubleshooting/r-zt4x1-rfid-issues.html)

Đối chiếu sau lô B4 bằng lệnh đọc trạng thái USB ngày 27/11/2026. Máy giữ 17 tem hợp lệ, 3 VOID, hàng đợi 0 và cấu hình B12, đọc 19, ghi 21. Cả năm tác vụ B4 có cùng cấu hình in trước khi gửi. Trạng thái đọc lại chưa chỉ ra nguyên nhân VOID hoặc dạng hỏng của tem 05. Lượt đối chiếu dùng 0 tem trắng.

### Tem thay B4-06 ra trắng · 30/11/2026

Phát lại năm tác vụ B4 và sổ kho A=0/B=1 từ bằng chứng ngày 27/11 vào SQLite thử riêng. Sau khi người vận hành xác nhận đã cách ly đầu ra B4-01/04/05, worker gửi một tác vụ thật `job-b4-06` thay `job-b4-05` cho cá thể `DEVONE-B4-01`. Bộ đếm RFID hợp lệ tăng 17 → 18, VOID giữ 3. Người vận hành xác nhận mặt tem ra trắng. Backend lưu `rejected`, chặn xác minh và không cho đưa cá thể vào phiếu nhập. Sổ hai kho giữ nguyên.

Qua USB, máy xác nhận hàng đợi rỗng, Thermal Transfer, chiều dài 177 dot, chiều rộng 799 dot, hai offset bằng 0 và độ đậm tương đối trở về 0. Mẫu ZPL khớp cấu trúc với tem B4-02 từng xác minh, chỉ khác giá trị barcode và EPC. Người vận hành xác nhận cuộn đặt nhầm mặt in và chỉnh lại. Lượt đọc riêng trên TC22R ở 10 dBm thấy đúng EPC `4445564F4E452D42342D3036`. Phiên kiểm thử nhận EPC nhưng phân loại là mã lạ vì tem B4-06 bị từ chối. [Hướng dẫn nạp ribbon của Zebra](https://docs.zebra.com/us/en/printers/industrial/zt411-zt421-ug/c-zt4x1-setup/t-zt4x1-loading-the-ribbon.html)

### Tem thay B4-07 đã xác minh · 30/11/2026

Sau khi chỉnh mặt in và cách ly B4-06, tác vụ `job-b4-07` in một tem mới thay `job-b4-06`. Người vận hành xác nhận mặt tem in rõ. TC22R giải mã Code 128 `DEVONE-B4-07` và đọc đúng một EPC `4445564F4E452D42342D3037` ở 10 dBm, rồi nhận ACK với hàng đợi rỗng và khôi phục 27 dBm.

Backend gán tem mới cho cá thể `DEVONE-B4-01`. Phiếu nhập thử `B4-NHAP-TEM-THAY` giữ trạng thái nháp với 1/1 cá thể. Barcode 01/04/05/06 bị từ chối với `TAG_RETIRED`. Sau khởi động lại, gửi cùng tác vụ in và lượt xác minh trả đúng bản ghi đã lưu. Sổ kho vẫn A=0/B=1 và ZT411R giữ 19 hợp lệ, 3 VOID, hàng đợi rỗng và độ đậm tương đối 0. Tổng hai lượt dùng hai tem trắng, một tem bị cách ly và một tem được gán. Bộ backend đạt 48/48. [Bằng chứng hai lượt và kết quả SQLite](zt411-b4-replacement-20261130.json)

### Lô thử U06/U07 trên ba tem · 30/11/2026

Chạy đúng ba tác vụ `DEVONE-U7-01` đến `DEVONE-U7-03` trên ZT411R 203 dpi với mẫu RFID Code 128, vị trí B12 và SQLite thử riêng. TC22R đọc riêng từng tem ở 10 dBm. Hai tem 01/02 khớp Code 128 và EPC tương ứng, nhận ACK và được gán cho hai cá thể. Tem 03 làm bộ đếm VOID tăng 3 → 4, trong khi bộ đếm hợp lệ giữ 21. Máy trả trạng thái lỗi RFID rỗng nên chưa xác định được nguyên nhân encode của tem 03.

Backend giữ tác vụ 03 ở `voided`, trả 409 với gói xác minh đối chứng và 422 khi lập phiếu chứa cả ba cá thể. Phiếu nháp `U7-LO-NHAP-THU` ghi nhận 2/2 tem đã xác minh và sổ kho có 0 bút toán. Sau khi khởi động lại, gửi lại các tác vụ và gói xác minh giữ đúng trạng thái, không gọi adapter in. ZT411R giữ 21 hợp lệ, 4 VOID, độ đậm tương đối 0 và hàng đợi rỗng. TC22R khôi phục 27 dBm và hàng đợi rỗng. Bộ backend đạt 48/48.

Ca mô phỏng riêng chạy 21 tác vụ, gán 20 và chặn một tác vụ VOID, dùng 0 tem vật lý. Lô tại nhà dùng ba tem RFID. U06 vẫn cần 30 tem mỗi mẫu barcode/QR đã chốt và U07 cần 20 tag ghi, đọc và đối chiếu trên thiết bị đã chốt. [Bằng chứng lô thử](zt411-u06-u07-lot-20261130.json) · [Điều kiện U06/U07 trong PL02](../hopdong/6066580579517403502.jpg)

### Đối chiếu tem VOID U7-03 · 30/11/2026

Người vận hành xác nhận đầu ra lượt ba có chữ VOID. Nhật ký RFID trên ZT411R ghi `02000400` (`NO TAG FOUND`) ở cả bước đọc và bước ghi lúc chạy tem 03. Tem 01/02 có mã thành công `00000000` ở cùng vị trí B12, anten A3, mức đọc 19 và mức ghi 21. Nhật ký cho biết máy in không dò thấy thẻ tại thời điểm ghi. Chưa xác định được yếu tố vật lý cụ thể khiến máy không dò thấy. [Bảng mã lỗi RFID của Zebra](https://medialibrary.zebra.com/content/dam/zebra_new_ia/en-us/manuals/printers/common/programming/rfid3-pg-en.pdf)

TC22R đọc riêng tem 03 ở 10 và 24 dBm, mỗi lượt thấy đúng một EPC `E2801191A5040078FA1744F3`. EPC dự kiến là `4445564F4E452D55372D3033`. Đưa tem ra xa, nền trả 0 thẻ ở cả hai mức. Đặt riêng tem đạt U7-02 tại vị trí đối chứng cho đúng EPC `4445564F4E452D55372D3032` ở cả hai mức. TC22R trở về 27 dBm và hàng đợi rỗng. Tem 03 giữ trạng thái `voided`, SQLite chẩn đoán không ghi bút toán. ZT411R giữ 21 hợp lệ, 4 VOID và hàng đợi rỗng. Lượt chẩn đoán dùng 0 tem trắng. [Nhật ký và kết quả đọc đối chứng](zt411-u7-03-void-diagnostic-20261130.json)

Người vận hành cho biết có thể đã tách tem 03 khi đèn DATA còn nháy. Ở B12, ZT411R kéo vật liệu lùi trước khi ghi, nên việc tách sớm có thể làm lệch vị trí chip. Nhật ký xác nhận `NO TAG FOUND` nhưng chưa xác định được thời điểm tách tem so với lúc lỗi. Ở lượt kiểm tra tiếp theo, giữ dải giấy đứng yên cho đến khi máy báo Ready, đèn DATA hết nháy và bộ đếm xác nhận kết quả. Chừa giấy đế ở cửa máy để máy còn kéo lùi. [Menu RFID ZT411R của Zebra](https://docs.zebra.com/us/en/printers/industrial/zt411-zt421-ug/c-zt4x1-configuration/r-changing-printer-settings/r-zt4x1-user-menus/r-zt4x1-rfid-menu.html) · [Đèn báo ZT411R](https://docs.zebra.com/us/en/printers/industrial/zt411-zt421-ug/c-zt4x1-troubleshoot/c-zt4x1-alert-and-error-states/r-zt4x1-indicator-lights.html)

### Kiểm tra mẫu với vật tư còn lại

Chủ dự án chọn tối đa hai tem RFID Code 128 để kiểm tra tại nhà. Gửi từng tem và chỉ in tem thứ hai khi tem đầu đã đọc khớp cả Code 128 và EPC. Giữ mẫu đạt để đối chứng, cùng bằng chứng xử lý tem VOID và tái in đã lưu. Ngày 30/11/2026, chủ dự án báo HTMart đã xác nhận chốt U06/U07 theo mẫu. [Tiêu chí U06/U07 trong PL02](../hopdong/6066580579517403502.jpg)

Ngày 30/11/2026, dùng đúng hai tem `DEVONE-U7-04` và `DEVONE-U7-05`. Tem 04 in rõ, được tách sau khi máy dừng và đèn DATA hết nháy. TC22R đọc khớp Code 128 và EPC `4445564F4E452D55372D3034`. ZT411R báo `02000400 NO TAG FOUND` ở cả bước đọc và ghi tem 05 dù người vận hành xác nhận giữ nguyên dải tem cho tới khi máy dừng. Hiện tượng lặp lại nên tách sớm chưa giải thích được đầy đủ các ca VOID. Cả hai tác vụ dùng B12, anten A3, mức đọc 19 và mức ghi 21.

Backend gán tem 04 và chặn tem 05. Phiếu nhập nháp ghi 1/1 cá thể với 0 bút toán. Gửi lại sau khi khởi động lại giữ đúng trạng thái và không gọi adapter in. ZT411R giữ 22 hợp lệ, 5 VOID và hàng đợi rỗng. Dừng in để giữ vật tư. Dùng tem 04 cùng các mẫu đạt đã lưu để trình diễn, kèm bằng chứng hệ thống xử lý VOID. Ca mẫu xác nhận luồng in, đọc lại, gán và chặn tem lỗi trên bàn. [Bằng chứng hai tem mẫu](zt411-u7-sample-20261130.json)

## Tem số 12 chữ số ngày 03/12/2026

Chủ dự án đã xác nhận nghiệm thu nội bộ ca tem số. Bản tham chiếu dùng sổ SQLite thử riêng, đích USB đúng serial và mẫu `ZT411R-203-B12-N12-v1`. ZT411R in một tem `000026120301` và ghi EPC `D32612030000000000000001`. Chủ dự án quan sát tem rõ. Bộ đếm tăng từ 22 lên 23 hợp lệ, giữ 5 VOID. Máy kết thúc với hàng đợi trống và độ đậm tương đối về 0. Giữ riêng tem số này trên giấy đế để đối chứng lần sau.

Trước khi đọc lại, backend từ chối đưa cá thể vào phiếu. TC22R đọc Code 128 giữ đủ bốn số 0 đầu, ở 10 dBm chỉ thấy một EPC đúng và trả công suất về 27 dBm. Gói được lấy từ hàng đợi ứng dụng debug qua ADB và gửi nguyên nội dung tới API bằng tài khoản thử. Tác vụ chuyển sang `assigned`, phiếu nháp `PN-N12-01` tham chiếu được cá thể. Sau khi mở lại SQLite với in tắt, gửi lại tác vụ và gói xác minh giữ nguyên kết quả. Ứng dụng thử nhận ACK 200 qua cầu nối USB giới hạn đúng gói đó, hàng đợi về rỗng và sổ kho có 0 bút toán. Ca này kiểm trên bàn qua USB. U02/U11 qua Wi-Fi mTLS trên APK phát hành thuộc đợt nghiệm thu riêng.

Nhánh lỗi của mẫu số dùng lại trạng thái thiết bị trước và sau lượt VOID thật U7-05 ngày 30/11. Kiểm thử ghi nhận `voided`, từ chối gán HTTP 409 và từ chối thêm cá thể vào phiếu HTTP 422, kể cả sau khi mở lại SQLite. Lượt in thật ngày 03/12 có 0 VOID mới. [Bằng chứng tem số](zt411-n12-20261203/ket-qua.json) · [Nhật ký TC22R](zt411-n12-20261203/thiet-bi.log) · [Nguồn bộ đếm U7-05](zt411-u7-sample-20261130.json)
