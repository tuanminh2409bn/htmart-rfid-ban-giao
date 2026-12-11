# TC22R · Đọc EPC qua ADB

Máy Zebra TC22R, Android 14. Mac kết nối qua USB ADB. 123RFID Mobile hiển thị TC22R trong **Connected Readers**. Người dùng đặt một tem RFID mẫu trước máy. Từ Mac, mở Inventory, bắt đầu và dừng từng lượt quét ngắn, rồi kiểm tra số liệu qua màn hình và cây giao diện Android.

| Lượt quét | EPC | Số lần đọc | RSSI hiển thị |
| --- | --- | ---: | ---: |
| 1 | `BDCB1191A5040078FA136E03` | 192 | -31 |
| 1 | `E2801191A5040078FA1464B3` | 1 | -76 |
| 2 | `BDCB1191A5040078FA136E03` | 99 | -36 |
| 2 | `E2801191A5040078FA1464B3` | 5 | -74 |

Lượt 1 ghi 193 lần đọc, lượt 2 ghi 104 lần đọc. Cả hai lượt đều báo 2 EPC duy nhất. EPC kết thúc bằng `6E03` được đọc nhiều lần với tín hiệu mạnh hơn và nhiều khả năng là tem mẫu. Cần tách tem rồi đo lại để xác nhận EPC nào thuộc tem được đặt trước đầu đọc. Suốt cả hai lượt, ADB vẫn kết nối.

Đã tắt **ASCII Mode** trong 123RFID Mobile để xem EPC dạng hex. Đã dừng quét và để ứng dụng ở Inventory. [Ảnh chụp kết quả lượt 2](tc22r-inventory.png)

## Quét nền sau khi tách tem

Người dùng đã đưa tem trắng, cuộn tem và hai thẻ UNIQLO ra khỏi phòng. 123RFID Mobile chạy một lượt Inventory khoảng 2 giây qua USB ADB. Kết quả **0 Unique Tags, 0 Total Reads**. Kiểm tra giao diện cho thấy lượt quét đã dừng. [Ảnh quét nền](tc22r-inventory-baseline.png)

## Đọc riêng tem trắng

Sau lượt quét nền, người dùng chỉ mang một tem trắng đã xé khỏi cuộn vào phòng. Hai lượt Inventory độc lập qua USB ADB, mỗi lượt khoảng 2 giây, đều thấy đúng **1 EPC duy nhất**, `BDCB1191A5040078FA136E03`.

| Lượt | Số lần đọc | RSSI hiển thị |
| --- | ---: | ---: |
| 1 | 189 | -41 |
| 2 | 228 | -44 |

EPC đuôi `64B3` của lần quét chung vắng mặt ở cả hai lượt. Tem trắng có EPC đọc được. Nguồn gốc EPC đuôi `64B3` vẫn cần thử riêng từng mẫu để xác định. Màn hình Inventory trở về trạng thái sẵn sàng sau mỗi lượt. [Ảnh kết quả lượt 2](tc22r-inventory-tem-trang.png)

## Đọc TID trước khi thử ghi

TC22R đọc riêng tem trắng qua USB ADB ở chế độ **Memory Bank → TID**. Kết quả 1 thẻ, 171 lượt đọc, TID hiển thị `E280119120008E03D09B03C7000000000000`. Sau đó chuyển Memory Bank về **None** và đọc lại. Kết quả 1 thẻ, 126 lượt đọc, EPC `BDCB1191A5040078FA136E03`. Đã dừng quét. Đây là cặp giá trị tham chiếu để đối chiếu trong bài ghi và đọc lại EPC.

## Ghi EPC thử và đọc lại trên TC22R

Thực hiện qua USB ADB trong 123RFID Mobile sau khi người dùng cho phép ghi đè EPC của tem trắng. Hai lượt Inventory trước khi ghi đều nhận 1 thẻ và khớp với EPC gốc cùng TID tham chiếu. Mã thử được chọn là `DEVONE-POC-1`, tương ứng EPC hex 96 bit `4445564F4E452D504F432D31`.

Lần ghi Basic chỉ thay đổi 5 trong 6 word. Lượt Inventory mới đọc được `4445564F4E452D504F436E03`. Sau khi chọn lại EPC trung gian, chế độ Advanced đọc đúng `6E03` tại EPC offset 7, length 1 word. Ghi riêng một word `2D31` ở vị trí đó.

| Kiểm tra sau lần ghi bổ sung | Kết quả |
| --- | --- |
| Inventory EPC lần 1 | 1 EPC duy nhất, 186 lượt đọc, `4445564F4E452D504F432D31` |
| Inventory TID | 1 thẻ, 138 lượt đọc, `E280119120008E03D09B03C7000000000000`, trùng giá trị trước khi ghi |
| Inventory EPC lần 2 | 1 EPC duy nhất, 126 lượt đọc, trùng EPC thử |

Tem mẫu đang mang EPC thử. TC22R đã dừng quét ở Inventory, Memory Bank None. [Ảnh EPC mới](tc22r-epc-sau-khi-ghi.png) · [Ảnh TID đọc lại](tc22r-tid-sau-khi-ghi.png)

## Đối chiếu từng tem lô 01 ngày 26/11/2026

Mac mini thu kết quả từ DWDemo và 123RFID Mobile qua USB ADB. Chủ dự án đặt riêng từng tem và giữ nguyên trong lúc đọc barcode rồi đọc EPC. Mỗi cặp được ghi nhận khi DWDemo có kết quả Code 128 mới và một lượt Inventory đã dừng báo đúng một EPC khớp với barcode trong danh sách lô. [Danh sách chuẩn](zt411-lot-01.tsv) · [Số liệu đã ghi](tc22r-lot-01-pairs.json)

**10/10 cặp khớp danh sách lô.** Tổng 1.799 lượt đọc RFID thuộc các lượt đạt, mỗi lượt chỉ thấy một EPC. Tem `DEVONE-L1-07`, từng thiếu trong lượt FX9600 `35530`, có 183 lần đọc khi đặt riêng trước TC22R.

| Barcode đọc được | EPC đọc được | Lượt đọc RFID | RSSI hiển thị |
| --- | --- | ---: | ---: |
| `DEVONE-L1-01` | `4445564F4E452D4C312D3031` | 162 | -28 |
| `DEVONE-L1-02` | `4445564F4E452D4C312D3032` | 186 | -33 |
| `DEVONE-L1-03` | `4445564F4E452D4C312D3033` | 169 | -31 |
| `DEVONE-L1-04` | `4445564F4E452D4C312D3034` | 179 | -43 |
| `DEVONE-L1-05` | `4445564F4E452D4C312D3035` | 176 | -39 |
| `DEVONE-L1-06` | `4445564F4E452D4C312D3036` | 187 | -40 |
| `DEVONE-L1-07` | `4445564F4E452D4C312D3037` | 183 | -39 |
| `DEVONE-L1-08` | `4445564F4E452D4C312D3038` | 184 | -37 |
| `DEVONE-L1-09` | `4445564F4E452D4C312D3039` | 186 | -37 |
| `DEVONE-L1-10` | `4445564F4E452D4C312D3130` | 187 | -38 |

Các tem 01–03 được xác nhận ở 30 dBm. Với tem 04, lượt đầu thấy 7 EPC và 495 lần đọc. Đã loại lượt này khỏi số liệu trên. Sau khi giảm công suất xuống 10 dBm và giữ nguyên tem, lượt tiếp theo chỉ thấy EPC của tem 04. Tiếp tục với các tem 05–10, sau đó trả công suất về 30 dBm, mở lại phần cài đặt để kiểm tra giá trị 300 và xác nhận nút Inventory ở trạng thái sẵn sàng bắt đầu. [Ảnh và cây giao diện Android của từng cặp cùng bằng chứng cài đặt](tc22r-lot-01-evidence.zip)

Phát lại barcode và EPC vừa thu qua HTTP nội bộ cho phiếu thử ghi nhận đúng 10 cá thể. Mỗi món được ghi nhận một lần khi nhận cả hai loại mã. Chạy lại bằng lệnh dưới đây. Phần đọc trực tiếp từ ứng dụng Android của dự án qua SDK Zebra vẫn đang mở.

```sh
node --test --test-name-pattern='TC22R đối chiếu' poc/nhap-kho.test.mjs
```
