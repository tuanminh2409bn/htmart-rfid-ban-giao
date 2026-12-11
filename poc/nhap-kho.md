# PoC nhập kho bằng mã vạch và RFID

PoC chạy HTTP nội bộ tại `127.0.0.1:3030` với Node.js 24. Mặc định dữ liệu nằm trong RAM và mỗi lần khởi động bắt đầu với dữ liệu trống. Có thể bật nhật ký SQLite cục bộ để khôi phục dữ liệu qua lần khởi động lại.

```sh
node --test poc/*.test.mjs
node poc/nhap-kho-http.mjs
```

Từ terminal khác, chạy một ca nhập 2 đơn vị của cùng SKU. Hai lần quét vật lý cùng mã có hai `requestId`. Khi gửi lại một lần quét hoặc yêu cầu chốt do mất phản hồi, giữ `requestId` cũ.

```sh
api=http://127.0.0.1:3030
curl -fsS "$api/skus" --json '{"sku":"AO-01","barcodes":["000123"]}'
curl -fsS "$api/receipts" --json '{"id":"PN-01","warehouseId":"KHO-A","lines":[{"sku":"AO-01","quantity":2}]}'
curl -fsS "$api/receipts/PN-01/scans" --json '{"requestId":"scan-1","barcode":"000123"}'
curl -fsS "$api/receipts/PN-01/scans" --json '{"requestId":"scan-2","barcode":"000123"}'
curl -fsS "$api/receipts/PN-01/submit" --json '{}'
curl -fsS "$api/receipts/PN-01/post" --json '{"requestId":"post-1"}'
curl -fsS "$api/receipts/PN-01/post" --json '{"requestId":"post-1"}'
curl -fsS "$api/warehouses/KHO-A/stock"
```

`GET /receipts/PN-01` trả trạng thái và số lượng dự kiến/đã quét. Sau ca thử, tồn `AO-01` tại `KHO-A` là 2 và có đúng một biến động +2 từ `PN-01`. Mã vạch được lưu dưới dạng chuỗi để giữ số 0 đầu. Ca kiểm thử HTTP còn kiểm tra mã lạ, SKU ngoài phiếu, thiếu hoặc vượt số lượng, và khóa yêu cầu trùng với nội dung khác.

## Nhập lô 10 món từ phiên RFID

Chạy ca nhập lô bằng HTTP với hai tệp FX9600 đã lưu. Lệnh tự mở backend PoC trên cổng local tạm và dùng dữ liệu riêng cho ca thử.

```sh
node --test --test-name-pattern='phiếu nhập RFID lô 01' poc/nhap-kho.test.mjs
```

**Kết quả đối chiếu.** Phiếu `PN-LOT-01` tại `KHO-A` có 10 cá thể thuộc `SKU-LOT-01`. Lượt `35530` ghi nhận 9 món và trả đúng barcode cùng EPC của tem thiếu `DEVONE-L1-07` khi gửi duyệt. Lượt `540434003` có 1.621 lần đọc, đủ 10 món. Quét thêm barcode riêng của món đã thấy vẫn cho kết quả 10. Tồn trước chốt bằng 0. Sau khi chốt, gửi lại yêu cầu và phát lại báo cáo, sổ có một dòng +10. Ánh xạ của ca thử lấy từ [danh sách barcode và EPC](zt411-lot-01.tsv).

| Thao tác trên HTTP nội bộ | Dữ liệu và kết quả |
| --- | --- |
| Đăng ký cá thể sau khi tạo SKU | `POST /items` nhận `id`, `sku`, `barcode` riêng và `epc` dạng hex. Mỗi EPC và mỗi barcode riêng chỉ gắn với một cá thể. |
| Lập phiếu | Trên `POST /receipts`, dòng quản lý theo cá thể có thêm `itemIds`. Số ID phải bằng `quantity` và các món phải thuộc SKU của dòng. Dòng quản lý theo số lượng dùng barcode chung như trước. |
| Nối phiên vào phiếu nháp | `POST /receipts/{id}/scan-sessions` với `{"sessionId":"..."}`. Backend lấy dữ liệu của phiên đã lưu. Toàn bộ tập EPC dự kiến của phiên phải thuộc phiếu. Có thể nối nhiều phiên vào một phiếu. Mỗi phiên chỉ thuộc một phiếu. |
| Xem và bổ sung món thiếu | `GET /receipts/{id}` trả số món đã nhận và `missingItems` trên từng dòng cá thể. Có thể bổ sung bằng barcode riêng qua `/scans` hoặc bằng báo cáo RFID mới của phiên đã nối. |
| Gửi duyệt và chốt | `/submit` trả HTTP 422 kèm các món thiếu khi phiếu chưa đủ. `/post` dùng lại cùng `requestId` khi gửi lại. Nếu hai phiếu cùng chốt một cá thể, một phiếu ghi sổ và phiếu kia nhận HTTP 409. |

Phiếu nhận cả EPC đã khớp trước lúc nối và EPC khớp đến sau trong thời gian phiếu còn nháp. Bộ đếm dùng ID cá thể. Bản ghi sai lượt và EPC ngoài danh sách của phiên chỉ xuất hiện ở kết quả đối chiếu RFID.

## Chạy PoC với dữ liệu qua lần khởi động lại

Trỏ `HTMART_POC_DB` tới một tệp SQLite dành riêng cho PoC. Tạo thư mục cha trước khi chạy. Để tiếp tục một ca thử sau khi dừng backend, khởi động lại với cùng đường dẫn.

```sh
mkdir -p "$PWD/.local/htmart-poc"
HTMART_POC_DB="$PWD/.local/htmart-poc/nhap-kho.sqlite" node poc/nhap-kho-http.mjs
```

Backend ghi thao tác POST hợp lệ vào nhật ký trước khi phản hồi thành công. Khi khởi động, backend phát lại nhật ký theo thứ tự để khôi phục danh mục, phiếu, kết quả đối chiếu, khóa yêu cầu và sổ kho. Mỗi tệp phục vụ một tiến trình backend. Nếu không ghi được, các tuyến nghiệp vụ trả HTTP 503 và cần khởi động lại sau khi xử lý lỗi ghi. Nếu không khôi phục được nhật ký, backend dừng trước khi mở cổng. Thời gian khởi động phụ thuộc vào độ dài nhật ký. Đây là chế độ lưu trữ cục bộ của PoC. [API SQLite tích hợp của Node.js 24](https://github.com/nodejs/node/blob/v24.22.3/doc/api/sqlite.md) · [Chế độ khóa của SQLite](https://www.sqlite.org/pragma.html#pragma_locking_mode)

```sh
node --test --test-name-pattern='nhật ký' poc/nhap-kho.test.mjs
```

Ca TC22R dùng gói quét thực đã lưu, dừng tiến trình khi phiếu còn nháp rồi dừng lần nữa ngay trước khi gửi phản hồi chốt. Sau khởi động lại, phát lại báo cáo và yêu cầu chốt vẫn cho 10 món, tồn 10 và một dòng sổ +10. Ca FX9600 dùng ba tệp báo cáo thật, xác nhận số lần đọc từng lượt là 515, 1.617 và 1.621 trước và sau khi phát lại. [Gói Android đã lưu](tc22r-android-lot-01.json)

## Phát lại dữ liệu FX9600 qua HTTP

Sau khi bật server PoC, chạy lệnh dưới đây từ terminal khác. Script lấy EPC dự kiến từ `zt411-lot-01.tsv` rồi gửi từng thân gói trong `raw_reports` của `fx9600-lot-01-readback.json` qua HTTP. Backend giải mã toàn bộ gói trước khi ghi nhận. Nó đối chiếu `ROSpecID` trong từng `TagReportData` với mã lượt đang thu. [Đặc tả GS1 LLRP 1.1, mục 14.2.3 và 17.2.7.3](https://www.gs1.org/sites/default/files/docs/epc/llrp_1_1-standard-20101013.pdf)

```sh
node poc/phat-lai-fx9600.mjs
```

| Lượt | EPC khớp | Tem thiếu | Tổng lần đọc hợp lệ | Bản ghi khác `ROSpecID` |
| --- | ---: | --- | ---: | ---: |
| `390833` | 8/10 | `08`, `09` | 1.415 | 2 |
| `35530` | 9/10 | `07` | 1.503 | 1 |
| Cả phiên | 10/10 | 0 | 2.918 | 3 |

Cả phiên có 2.908 lần đọc lặp và 0 EPC ngoài lô. Chạy lại lệnh trên cùng server cho cùng kết quả. Mỗi EPC được tính một lần trong tập đối chiếu của phiên. `soLuotDoc` cộng số lần thiết bị báo đã thấy từng thẻ, còn `soLuotLap` bằng tổng đó trừ số EPC khác nhau, gồm cả EPC ngoài lô.

Các đường dẫn HTTP nội bộ của PoC:

| Đường dẫn | Dữ liệu |
| --- | --- |
| `POST /scan-sessions` | `id`, `deviceId`, `runIds`, `expectedEpcs`. Một phiên có một thiết bị và một hoặc nhiều lượt đọc được khai báo trước. Gửi lại cùng cấu hình trả trạng thái hiện tại của phiên. |
| `POST /scan-sessions/{id}/observations` | `deviceId`, `runId` của lượt đang thu báo cáo, `requestId` cho mỗi lần gửi và `observations`. Mỗi quan sát có `runId` nguồn, `epc`, tùy chọn `readCount` (mặc định 1), `antenna` và `rssi`. Server trả số bản ghi nhận và số bản ghi khác lượt. Khi gửi lại, giữ `requestId` và dữ liệu cũ. |
| `POST /scan-sessions/{id}/llrp-reports` | `deviceId`, `runId`, `requestId` như trên. `reportHex` là chuỗi hex chỉ chứa phần thân của một `RO_ACCESS_REPORT`. Backend trả cùng kết quả và dùng chung khóa chống trùng với đường nhận quan sát đã giải mã. Gói sai định dạng trả HTTP 400 với mã `INVALID_LLRP_REPORT`. |
| `GET /scan-sessions/{id}` | Kết quả đối chiếu toàn phiên và từng lượt, gồm EPC thiếu, EPC ngoài lô và số bản ghi khác lượt. |

Kết quả RFID thuộc phiên quét. Khi phiên được nối vào phiếu nháp, các EPC khớp cập nhật số món trên phiếu. Bước chốt phiếu mới ghi sổ và cập nhật số dư. Mỗi yêu cầu JSON dùng giới hạn 16 KiB của PoC.

### Phát lại sau gián đoạn

Script giữ nguyên mã yêu cầu theo lượt và vị trí gói trong tệp. Với lỗi kết nối, hết thời gian chờ hoặc HTTP 408, 500, 502, 503, 504, script thử tối đa ba lần tính cả lần đầu. Nếu backend trả HTTP 413 cho gói hex, script thử gửi danh sách quan sát đã giải mã với cùng mã yêu cầu. Giới hạn 16 KiB cũng áp dụng cho danh sách này.

Nếu script dừng giữa chừng, chạy lại cùng lệnh với cùng tệp sau khi kết nối phục hồi. Bài thử tự động ngắt phản hồi sau khi backend đã ghi lượt đầu và trả HTTP 503 cho lượt thứ hai. Kết quả lúc dừng là 1.415 lượt đọc. Phát lại khôi phục đủ 2.918 lượt. Nếu khởi động lại backend, cần phát lại toàn bộ tệp để dựng lại phiên trong RAM.

## Bài thử FX9600 với phần cứng

Bài thử ngày 26/11 đã chạy trên Mac mini với FX9600, AN610 ở ANT 1 và dải 10 tem trên mặt đen của anten. Chạy backend ở terminal thứ nhất, rồi chạy một lượt ở terminal thứ hai. Mỗi lần chọn một tên tệp kết quả mới.

```sh
node poc/nhap-kho-http.mjs
```

```sh
node poc/fx9600-live.mjs /tmp/htmart-fx9600-luot-1.json
node poc/phat-lai-fx9600.mjs /tmp/htmart-fx9600-luot-1.json
```

Adapter trên Mac kiểm tra định danh LLRP của FX9600 tại `169.254.88.229:5084`, mã quốc gia 704, trạng thái ANT 1 và danh sách tác vụ. Nó tạo một ROSpec có thời hạn 6 giây ở 18 dBm và chuyển từng báo cáo sang PoC HTTP với mã yêu cầu ổn định. Cuối lượt, adapter xóa ROSpec do lượt đó tạo và truy vấn lại danh sách trên đầu đọc.

Để thử gián đoạn, chạy `node poc/fx9600-live.mjs /tmp/htmart-fx9600-ngat.json --ngat-ket-noi`. Adapter đóng kết nối TCP của lượt đang chạy sau khoảng 2 giây, kết nối lại để thu hồi ROSpec và đánh dấu tệp `interrupted`. Backend trả tập EPC đã nhận. Khi cần kết quả cho một lượt trọn vẹn, chạy một lượt mới. Tệp lưu các báo cáo adapter đã thu để phát lại. Khoảng mất liên lạc có thể thiếu báo cáo.

Hai lượt trọn vẹn trước và sau ca gián đoạn đều đạt 10/10 EPC ở bố trí trên bàn. Số liệu từng lượt, bản ghi đến muộn và tệp phát lại có trong [nhật ký FX9600](fx9600-ethernet.md#chuyển-báo-cáo-trực-tiếp-vào-backend).

## Nhập, xuất và điều chuyển cá thể

PoC dùng chung luồng tạo phiếu, quét, gửi duyệt và chốt. `POST /receipts` mặc định tạo phiếu nhập. Thêm `"type":"outbound"` cho phiếu xuất hoặc `"type":"transfer","destinationWarehouseId":"KHO-B"` cho phiếu điều chuyển. `warehouseId` là kho nguồn của phiếu xuất và điều chuyển. Hai loại phiếu này dùng danh sách `itemIds` theo từng SKU.

Khi chốt, backend kiểm từng cá thể ở đúng kho nguồn và tính trước thay đổi số dư. Điều chuyển trong PoC là một bước, ghi trừ và cộng chung trong một sự kiện SQLite. Cả hai kho và vị trí của cá thể được khôi phục từ cùng sự kiện. Gửi lại yêu cầu chốt trả về phiếu đã chốt. Khi tem đang thay, phiếu chờ xác minh tem mới trước khi chốt.

```sh
node --test --test-name-pattern='cá thể đã xác minh đi qua' poc/worker-in-tem.test.mjs
```

Kịch bản dùng 100 cá thể giả, gồm một cá thể từ worker đã xác minh bằng dữ liệu lưu. Nhập 100 vào A, xuất 15, chuyển 30 từ A sang B. Tồn cuối A=55, B=30 sau khi khởi động lại. Yêu cầu xuất lại từ A bị chặn với cá thể đã chuyển. Quy trình một bước dùng để thử PoC. Quy trình vận hành, phân quyền và môi trường chạy U08 chính thức được chốt với HTMart tại G1.

## Đối chiếu U08 và U09 trên PoC

Kịch bản PL02 dùng 125 cá thể mô phỏng. Một phiếu dữ liệu thử tạo tồn đầu A=100 và B=0, rồi nhập A 25, xuất A 40 và điều chuyển 30 sang B. Tồn cuối A=55 và B=30, tổng 85. Phiếu, vị trí cá thể và sổ SQLite được đối chiếu theo từng bước. Ca F11 dùng cùng số liệu, nạp tồn đầu kỳ qua CSV và đối chiếu thêm báo cáo. [PL02 trang 13](../hopdong/6066580579517403502.jpg)

- `POST /receipts/{id}/cancel` hủy phiếu nháp hoặc chờ duyệt. Số dư giữ nguyên.
- `POST /receipts/{id}/reverse` đảo phiếu đã chốt và ghi bút toán bù với `reversalRequestId`. Đảo điều chuyển ghi hai bút toán cùng lúc. Hệ thống chặn đảo nếu một cá thể đã có giao dịch sau đó còn hiệu lực.
- Hai tuyến nhận `requestId` và `reason`. Máy chủ lấy `actorId` và quyền kho từ bộ xác thực, đồng thời ghi thời điểm. Với điều chuyển, người thao tác cần quyền sửa phiếu tại cả hai kho. Gửi lại cùng mã, người và lý do trả bản ghi đã lưu. Cùng mã với nội dung khác trả HTTP 409.
- Môi trường PoC truyền hàm `xacThucNguoiSuaPhieu(authorization)` vào `taoMayChuNhapKho`. Bộ xác thực trả về `{ id, canCorrectReceipts, warehouseIds }` cho danh tính đã xác thực. Máy chủ trả 401 khi thiếu danh tính và 403 khi thiếu quyền. Khởi chạy CLI mặc định chưa có bộ xác thực cho hai tuyến này.

```sh
node --test --test-name-pattern='U08 theo PL02|chặn đảo giao dịch|U09 hai yêu cầu' poc/nhap-kho.test.mjs
```

Bài thử U08 dừng tiến trình sau khi SQLite ghi lệnh đảo và trước khi gửi ACK. Sau lần khởi động lại, thử gửi lại và kiểm sổ vẫn có một lần bù. Bài thử U09 gửi hai phiếu xuất đồng thời cho một cá thể, nhận một lần chốt và một HTTP 409.

## Báo cáo nhập–xuất–tồn F11 trên PoC

Chạy backend với tài khoản thử và SQLite. Hai tuyến dùng `Authorization: Bearer <token>`. Người có quyền đọc kho tải được báo cáo của kho đó. Quản trị đọc được mọi kho.

| Tuyến | Kết quả |
| --- | --- |
| `GET /warehouses/{warehouseId}/reports/stock-movements` | JSON `{ warehouseId, rows }`, mỗi dòng một SKU đã có bút toán, sắp theo mã SKU. |
| `GET /warehouses/{warehouseId}/reports/stock-movements/export` | CSV UTF-8 với cột `warehouseId` và cùng thứ tự dòng, kể cả khi kho chưa có bút toán. |

Cả hai tuyến nhận `sku` tùy chọn và dùng đúng chuỗi mã, gồm số 0 đầu. Khi đọc CSV bằng Excel, chọn kiểu Text cho cột SKU. Gửi cả `fromDate` và `toDate` theo `YYYY-MM-DD` để xem theo kỳ, ví dụ `?sku=00042&fromDate=2026-11-27&toDate=2026-11-28`. Kỳ bắt đầu từ 00:00 ngày đầu đến trước 00:00 ngày sau ngày cuối, theo giờ Việt Nam (UTC+7). Bỏ cả hai ngày để xem toàn bộ lịch sử. Thiếu phiên hợp lệ trả 401, ngoài quyền kho trả 403 và bộ lọc ngày sai, lặp hoặc không đủ cặp trả 400 `INVALID_REPORT_FILTER`.

| Cột | Cách tính |
| --- | --- |
| `opening` | Khi lọc ngày, cộng mọi bút toán trước kỳ. Khi xem toàn bộ lịch sử, cộng tồn đầu đã duyệt từ lô CSV. |
| `inbound`, `outbound` | Tổng nhập, xuất trong phạm vi báo cáo. Bút toán đảo giảm cột tương ứng tại ngày đảo. |
| `transferIn`, `transferOut` | Tổng chuyển đến, chuyển đi trong phạm vi báo cáo. Bút toán đảo điều chuyển giảm ở cả hai kho tại ngày đảo. |
| `adjustment` | Tổng điều chỉnh kiểm kê có dấu. Khi lọc ngày, cộng thêm lượng tồn khởi tạo từ CSV được duyệt trong kỳ. |
| `closing` | Tồn theo sổ. Bằng `opening + inbound - outbound + transferIn - transferOut + adjustment`. |

Theo kỳ, báo cáo gồm các SKU có bút toán trước hoặc trong kỳ. Mốc ghi sổ do máy chủ cấp khi chốt phiếu, duyệt tồn từ CSV, đảo phiếu hoặc chốt điều chỉnh kiểm kê. Khi khởi động lại, máy chủ phát lại mốc đã lưu trong nhật ký SQLite. Các lệnh gửi lại cùng mã giữ mốc của bút toán gốc. Nhật ký cũ có audit hoặc mốc duyệt/đảo/chốt do máy chủ lưu vẫn dùng được để lọc ngày. Khi bút toán thuộc kho và SKU đã lọc thiếu mốc, JSON và CSV theo kỳ trả 422 `REPORT_POSTING_TIME_UNKNOWN`. Báo cáo toàn bộ lịch sử vẫn dùng được.

Tạo bộ dữ liệu mẫu A/B độc lập và chạy các bài đối chiếu F11 từ thư mục gốc.

```sh
node poc/tai-khoan-thu.mjs --f11-theo-ky
node --test --test-timeout=10000 --test-name-pattern='F11' poc/tai-khoan.test.mjs
```

## Kiểm kê cá thể U10 trên PoC

Phiên chụp tồn cá thể ngay khi mở. Kho là đơn vị vị trí của PoC. Một cá thể quét bằng barcode, EPC hoặc gửi lại nhiều lần vẫn xuất hiện một lần. Kết quả tách **thiếu**, **thừa** của cá thể đã đăng ký nhưng đang ngoài tồn, **sai kho** và mã chưa nhận diện. Đọc và đối chiếu chỉ cập nhật phiên kiểm kê.

| Thao tác | HTTP nội bộ và dữ liệu |
| --- | --- |
| Mở phiên | `POST /inventory-counts` với `id` và `warehouseId`. |
| Tra kết quả | `GET /inventory-counts/{id}`. |
| Ghi quan sát | `POST /inventory-counts/{id}/observations` với `requestId`, mảng `barcodes` và/hoặc `epcs`. Gửi lại nội dung khác dưới cùng mã yêu cầu trả 409. |
| Chốt điều chỉnh | `POST /inventory-counts/{id}/post` với `requestId`, `reason` và danh sách chọn `adjustItemIds`. Danh sách rỗng đóng phiên với sổ giữ nguyên. |

Bộ xác thực máy chủ `xacThucNguoiDung` trả quyền `canAdjustInventory` cùng phạm vi `warehouseIds`. Người chốt cần quyền ở kho kiểm kê và mọi kho liên quan đến cá thể được chọn. Máy chủ lưu thời điểm, người chốt, lý do và từng bút toán. Mã lạ giữ trong báo cáo để kiểm tra. Nếu kho kiểm kê hoặc cá thể được chọn đã thay đổi sau khi chụp tồn, thao tác chốt bị từ chối và cần mở phiên mới. Phiên đã chốt giữ kết quả lịch sử và trả lại kết quả cũ khi gửi lại lệnh hợp lệ.

```sh
node --test --test-name-pattern='U10 kiểm kê|kiểm kê chặn' poc/nhap-kho.test.mjs
```

Ca U10 phát lại bốn cặp của lô L1 mà TC22R đã đọc, với bố trí kho mô phỏng. Hai cá thể dự kiến ở A, trong đó một thiếu. Sự kiện ghi nhận một cá thể thêm ngoài tồn, một cá thể đang ở B và hai mã lạ. Sau khi người có quyền chọn điều chỉnh, sổ A tăng từ 2 lên 3 và B từ 1 về 0. Ca cố ý dừng backend sau khi lưu nhưng trước ACK vẫn khôi phục đúng từng bút toán. Bản debug TC22R cũng đã gửi trực tiếp barcode/EPC của tem L1-07 và thử mất ACK qua USB. [Ca U10 trong PL02](../hopdong/6066580579517403502.jpg) · [Bài thử TC22R trực tiếp](tc22r-android/README.md#kiểm-kê-u10-bằng-tc22r)

## Nhập CSV danh mục và tồn đầu kỳ F03/U01

PoC nhập một lô CSV UTF-8 cho một kho bằng nhật ký SQLite. Tệp có dòng tiêu đề theo thứ tự dưới đây. Mã SKU, barcode, mã cá thể và EPC được đọc dưới dạng chuỗi. EPC dùng dạng hex viết hoa khi tra cứu. Bản CSV xuất lại giữ cách viết mã trong tệp gốc. Khi đọc bằng Excel, chọn kiểu **Text** cho các cột mã để giữ số 0 đầu.

```csv
type,sku,barcode,itemId,epc,quantity,name,unit,group
sku,00042,000001,,,,"Bộ, quà ""A""",hộp,THU
barcode,00042,000002,,,,,,
item,00042,000101,00007,0000000000000000000000ab,,,,
opening,00042,,00007,,1,,,
```

| Loại dòng | Dữ liệu |
| --- | --- |
| `sku` | SKU mới, barcode chính, tên, đơn vị và nhóm tùy chọn. |
| `barcode` | Mã vạch phụ của SKU trong dữ liệu đã có hoặc trong các dòng được duyệt của lô. |
| `item` | SKU, mã cá thể, barcode cá thể và EPC. |
| `opening` | SKU và số lượng nguyên dương. Có `itemId` thì mỗi dòng là một cá thể với số lượng 1. Mỗi SKU dùng tồn theo số lượng hoặc theo cá thể trong cùng lô. |

Dòng tồn đầu kỳ của một SKU chỉ được duyệt khi SKU đó chưa có bút toán trong kho đích. Cá thể dùng cho tồn đầu kỳ phải có ánh xạ phù hợp và chưa có lịch sử tồn. Giới hạn JSON hiện hành của PoC là 16 KiB mỗi yêu cầu. Luồng này dùng kho là đơn vị vị trí. Mẫu dữ liệu của HTMart và vị trí chi tiết trong kho thuộc phần tích hợp F03.

| Thao tác | HTTP nội bộ |
| --- | --- |
| Kiểm tra trước | `POST /catalog-imports` với `id`, `warehouseId`, `csv` là chuỗi nội dung tệp. Mỗi dòng có `line`, dữ liệu đã tách cột nếu đọc được và `error` nếu phát hiện lỗi. Bộ kiểm tra ánh xạ báo `firstLine` nếu mã đã xuất hiện ở dòng hợp lệ của cùng lô. |
| Xem lại | `GET /catalog-imports/{id}`. |
| Duyệt | `POST /catalog-imports/{id}/approve` với `requestId` và `lines` là các số dòng được chọn. Máy chủ kiểm lại phụ thuộc, mã trùng và tồn hiện tại. Nếu có xung đột, cả lựa chọn bị từ chối và trả lỗi theo dòng. |
| Xuất | `GET /catalog-imports/{id}/export` tải CSV chỉ gồm các dòng đã duyệt. |

Truyền `xacThucNguoiDung` vào `taoMayChuNhapKho`. Hàm trả danh tính có `id` và `warehouseIds` cùng các quyền cần thiết. `canImportCatalog` cho phép tạo bản kiểm tra. `canApproveCatalogImport` cho phép duyệt. Một trong hai quyền cho phép xem và xuất trong kho được cấp. Backend ghi danh tính người duyệt và thời điểm từ máy chủ. Khởi chạy CLI mặc định cần được nối bộ xác thực để dùng các tuyến này.

```sh
node --test --test-name-pattern='U01 CSV|nhập danh mục từ chối' poc/nhap-kho.test.mjs
```

Ca U01 chạy với hai vai trò thử, chọn dòng hợp lệ, ngắt tiến trình sau khi SQLite ghi nhưng trước phản hồi duyệt, rồi mở lại và gửi lại. Ca này kiểm tồn, quét barcode phụ, xuất cá thể đã được ghi tồn và nhập lại CSV đã xuất trên một SQLite trống. [U01 trong PL02](../hopdong/6066580579517403502.jpg)

## Tài khoản và phân quyền U12 tại nhà

Tạo một bộ thử riêng gồm bốn tài khoản, dữ liệu giả ở hai kho và nhật ký SQLite. Chạy từ thư mục gốc dự án.

```sh
node poc/tai-khoan-thu.mjs
```

Lệnh trả các đường dẫn. `accounts.json` chỉ chứa vai trò, phạm vi kho và mật khẩu đã băm. Mật khẩu ngẫu nhiên để đăng nhập thử nằm trong `mat-khau-thu.json` với quyền đọc/ghi riêng của người tạo. Lấy hai đường dẫn `accounts` và `tepNhatKy` từ kết quả để khởi động lại cùng bộ thử.

```sh
HTMART_POC_ACCOUNTS="$u12_accounts" HTMART_POC_DB="$u12_sqlite" HTMART_ZT411R_SERIAL= node poc/nhap-kho-http.mjs
```

| Tài khoản | Quyền đã thiết lập |
| --- | --- |
| `admin-thu` | Quản trị toàn bộ hai kho mẫu, danh mục, tác vụ in và nhật ký. |
| `duyet-a` | Đọc, thao tác và duyệt ở kho A, gồm chốt, hủy/đảo phiếu và chốt kiểm kê. |
| `nv-a` | Đọc, làm phiếu, quét và chuẩn bị lô CSV ở kho A. |
| `xem-b` | Xem tồn, phiếu, phiên và lô CSV ở kho B. |

- `POST /auth/login` nhận `id` và `password`, trả `token`, `expiresAt` và `account`. Dùng token qua `Authorization: Bearer <token>`. Phiên thử có hiệu lực 8 giờ. Đăng nhập mới thay phiên cũ của cùng tài khoản. `POST /auth/logout` với JSON `{}` thu hồi phiên. Khởi động lại yêu cầu đăng nhập lại.
- Một phiếu điều chuyển cần quyền ở cả kho nguồn và đích. Phiên quét phải mang `warehouseId` trong chế độ có tài khoản và chỉ nối vào phiếu cùng kho nguồn. Chốt kiểm kê cần quyền ở tất cả kho có dòng điều chỉnh.
- `GET /audit-log` cấp cho quản trị 100 mục gần nhất. Bản ghi thao tác kho có danh tính và thời điểm do máy chủ xác định, kho, đường dẫn và tóm tắt kết quả. Bản ghi nghiệp vụ và audit được lưu cùng một sự kiện SQLite. Nhật ký của bộ thử yêu cầu cấu hình tài khoản khi mở lại.
- Hai kho mẫu đều có tồn 1 của `SKU-THU-U12`, với barcode cá thể `000101` ở A và `000102` ở B. Chế độ tài khoản phục vụ thử HTTP trên loopback. Các bộ thử phần cứng cũ có chế độ loopback riêng. Khi tích hợp bản phát hành, thiết bị sẽ dùng danh tính riêng và đường truyền HTTPS.

```sh
node --test --test-timeout=10000 poc/tai-khoan.test.mjs
```

Mật khẩu băm scrypt có salt riêng theo tài khoản. Tham số của bản thử dùng cấu hình 32 MiB trong tài liệu tham chiếu. Phiên dùng token ngẫu nhiên và chỉ giữ dấu băm của token trong bộ nhớ máy chủ. [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) · [Node.js Crypto 24](https://nodejs.org/download/release/v24.21.0/docs/api/crypto.html)
