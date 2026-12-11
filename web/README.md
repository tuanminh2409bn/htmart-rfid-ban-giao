# HTMart RFID · Giao diện vận hành kho (Luồng F01)

Ứng dụng web Next.js + TypeScript phục vụ vận hành kho tiếng Việt cho **HTMart RFID**, hoàn thành trọn vẹn luồng **F01/U01/U12** từ đăng nhập phân quyền, nhập CSV danh mục và tồn đầu kỳ, kiểm tra lỗi và phụ thuộc dòng, duyệt chọn dòng, tải CSV đã duyệt cho tới đối chiếu tồn và sổ kho.

## Kiểu chữ và bản sắc giao diện

- Toàn bộ tiêu đề, thanh điều hướng, biểu mẫu, nút, bảng, hộp thoại, thông báo và lớp `.code-text` (mã lô, SKU, mã vạch) sử dụng font **Be Vietnam Pro** phục vụ cục bộ qua `next/font/local` từ `src/fonts/` (nguồn chính thức Google Fonts `ofl/bevietnampro`, lưu kèm giấy phép [OFL.txt](src/fonts/OFL.txt)).
- Phân cấp độ đậm chuẩn: `400` cho nội dung và dữ liệu bảng, `500` cho nhãn, `600` cho nút và tiêu đề bảng, `700` cho tiêu đề trang; `tabular-nums` canh thẳng cột số lượng và giữ nguyên chuỗi mã có số 0 đầu.
- Bốn tệp `BeVietnamPro-{Regular,Medium,SemiBold,Bold}.ttf` đã được kiểm tra trực tiếp bảng `cmap`: đủ 196/196 ký tự Latin và tiếng Việt (gồm `ă`, `ơ`, `ư`, `đ` và toàn bộ dấu thanh, 0 ký tự thiếu).

## Kiến trúc kết nối backend

- Giao diện gọi API cùng origin qua Route Handler proxy tại `src/app/api/backend/[...path]/route.ts`, chuyển tiếp trực tiếp tới backend cục bộ `http://127.0.0.1:3030` (có thể ghi đè qua biến môi trường `HTMART_API_ORIGIN` nếu cần).
- Toàn bộ yêu cầu được định kiểu rõ ràng tại `src/lib/api.ts` và `src/lib/types.ts`.
- Quyền thao tác lấy từ `GET /auth/me` (`capabilities.canImportCatalog`, `capabilities.canApproveCatalogImport`) và danh sách kho lấy từ `GET /warehouses`; backend luôn là nguồn quyết định quyền và kết quả duyệt.
- Bearer token chỉ lưu trong bộ nhớ phiên React (`src/context/SessionContext.tsx`), **không** lưu mật khẩu hay token vào mã nguồn, `localStorage`, `sessionStorage`, cookie, log hay ảnh chụp màn hình.
- Chống trùng (idempotency): khi mất kết nối hoặc mất phản hồi ở bước tạo lô (`POST /catalog-imports`) hoặc duyệt (`POST /catalog-imports/{id}/approve`), giao diện khóa nguyên mã yêu cầu/mã lô và nội dung cũ để gửi lại an toàn, đồng thời xác nhận trạng thái thực qua `GET /catalog-imports/{id}` trước khi báo thành công.
- Lớp gọi API và dữ liệu giả cho báo cáo tồn F11 có [ca kiểm thử tích hợp](tests/warehouse.integration.mjs).

## Lệnh chạy cục bộ

### 1. Tạo bộ tài khoản thử U12 hoặc dữ liệu báo cáo F11 và bật backend PoC ở `127.0.0.1:3030`

Chạy từ thư mục gốc dự án (`/Volumes/Developer/Projects/rfid`):

```sh
# Bộ thử F01/U12 mặc định
node poc/tai-khoan-thu.mjs

# Hoặc bộ thử F11 (tạo sẵn tồn đầu kỳ, nhập, xuất, điều chuyển cho SKU 00042 và 00043)
node poc/tai-khoan-thu.mjs --f11

# Hoặc bộ thử API F11 theo kỳ qua hai kho và mốc ngày 27–28/11/2026
node poc/tai-khoan-thu.mjs --f11-theo-ky

# Hoặc bộ thử API chênh lệch kiểm kê với ba phiên ở hai kho
node poc/tai-khoan-thu.mjs --f11-kiem-ke

# Hoặc bộ thử lịch sử quét và Excel với một phiên 100 EPC, một phiên rỗng và một phiên kho B
node poc/tai-khoan-thu.mjs --f11-lich-su-quet

# Hoặc bộ thử cảnh báo tồn thấp P31 qua kho A và B
node poc/tai-khoan-thu.mjs --p31-canh-bao
```

Lệnh in ra đường dẫn `accounts`, `credentials` (`mat-khau-thu.json`, chứa mật khẩu thử ngẫu nhiên cho `admin-thu`, `duyet-a`, `nv-a`, `xem-b`) và `tepNhatKy`. Khởi chạy backend với bộ dữ liệu đó:

```sh
HTMART_POC_ACCOUNTS="<đường-dẫn-accounts.json>" \
HTMART_POC_DB="<đường-dẫn-kiem-thu.sqlite>" \
HTMART_ZT411R_SERIAL= \
node poc/nhap-kho-http.mjs
```

### 2. Cài đặt và chạy giao diện web ở `127.0.0.1:3000`

Từ thư mục `web`:

```sh
npm install
npm run dev
```

Hoặc chạy bản build sản phẩm:

```sh
npm run typecheck
npm test
npm run build
npm run start
```

Mở trình duyệt tại `http://127.0.0.1:3000`.

## Kết quả kiểm thử thực tế

Kiểm thử chạy trên bản production build cục bộ với backend PoC và SQLite. F01 dùng tài khoản thử từ `node poc/tai-khoan-thu.mjs` và tệp `poc/f03-ton-dau-ky-mau.csv`. F11 dùng bộ dữ liệu `node poc/tai-khoan-thu.mjs --f11`.

| Hạng mục kiểm thử | Kết quả | Chi tiết quan sát |
| --- | --- | --- |
| `typecheck`, `npm test`, `npm run build` | Đạt | Bản F11 đạt 9/9 ca web, build đạt 9/9 route. Luồng F01 chạy lại trên Chrome và bộ backend đạt 48/48. |
| Phụ thuộc PostCSS | Đạt | Ghim PostCSS 8.5.34 dưới Next.js 15.5.29 bằng `overrides`. `npm audit --omit=dev` báo 0 lỗ hổng trước và sau cài sạch bản vá. Đánh giá lại override khi nâng Next.js. |
| Font Be Vietnam Pro cục bộ | Đạt | Kiểm tra `cmap` 4 tệp `.ttf` đủ 196/196 ký tự thử. DevTools Chrome xác nhận font thực tế trên đăng nhập, hộp thoại, bảng và chi tiết lô là Be Vietnam Pro. |
| Lỗi 1 — Đổi tệp CSV không gửi nhầm tệp cũ | Đạt (có ghi chú trạng thái đọc nhanh) | Đổi liên tiếp `csv-thu-khac.csv` (`00099`) sang `f03-ton-dau-ky-mau.csv` (`00042`) trên trình duyệt chỉ gửi dữ liệu `00042`; cơ chế bỏ kết quả đọc cũ (`createAsyncSequenceGuard`) đã kiểm bằng unit test. *Ghi chú*: với tệp cục bộ ~250 byte đọc hoàn tất trong vài mili-giây nên trạng thái trung gian `Đang đọc tệp…` và chặn `Enter` trong lúc đọc chưa tái hiện chậm trên trình duyệt thực mà được xác minh qua mã và unit test. |
| Lỗi 2 — Bộ chọn kho ở `/stock` không tự quay về `KHO-A` | Đạt | Dùng `admin-thu`, đổi B rồi A ở danh sách lô và mở sổ theo một lô kho A. Bộ chọn khóa khi đang chuyển trang. Chọn B ngay sau khi mở sổ cho URL `/stock?warehouse=KHO-B` và bỏ bộ lọc lô. Làm chậm phản hồi kho A rồi đổi nhanh A → B vẫn hiển thị đúng kho B. |
| Lỗi 3 — Đếm đúng lỗi sau xung đột duyệt (1 CSV + 3 xung đột = 4) | Đạt | Tạo hai lô cùng dữ liệu rồi duyệt lô thứ hai sau khi lô đầu đã ghi sổ. HTTP 409 đưa bộ đếm về 4 lỗi và 0 hợp lệ. Cả hai nút tải lại lô giữ đúng số lỗi và các dòng bị khóa khi API chỉ trả bản xem trước cũ. Mở lô khác hiển thị lỗi của đúng lô đó. |
| Lỗi 4 — Focus trap hộp thoại nhập CSV | Đạt | Mở `Nhập CSV` đưa focus vào `#import-batch-id` và đặt `inert`/`aria-hidden` cho nền; 8 lần `Tab` và 5 lần `Shift+Tab` đều xoay vòng bên trong hộp thoại; đóng bằng `Escape`, `Hủy` và nút `X` đều trả tiêu điểm về nút `Nhập CSV`. |
| Lỗi 5 — Mã lô 64 ký tự ở `390 px` | Đạt | Kiểm tra mã `F01_LO_NHAP_DANH_MUC_VA_TON_DAU_KY_KHO_A_KIEM_THU_64_KY_TU_00001` trên tiêu đề chi tiết lô, danh sách lô và thanh lọc sổ kho ở `390×844` (và `768×1024`, `1440×900`): xuống dòng đọc đầy đủ 64 ký tự, 0 tràn ngang. |
| Luồng F01 + gửi lại sau mất phản hồi + `xem-b` 403 | Đạt | `nv-a` thấy lỗi dòng 5 (`BARCODE_IN_USE`), tồn `KHO-A` chưa đổi; `duyet-a` duyệt dòng 2–4 qua proxy mô phỏng mất phản hồi lần đầu sau khi backend đã ghi sổ (`HTTP 502`), giao diện giữ nguyên `requestId`, bấm `Gửi lại duyệt (cùng mã yêu cầu)` trả `HTTP 200` chống trùng, sổ kho ghi **đúng một bút toán `+3`** cho `00042` (tồn = `3`); tải được CSV đã duyệt (159 byte, 3 dòng, giữ số 0 đầu); `xem-b` bị chặn HTTP 403 khi mở lô kho A. |
| Màn **Báo cáo nhập–xuất–tồn** F11 (`--f11`) | Đạt | Chrome đối chiếu SKU `00042` có tồn A=55/B=30 và SKU `00043` có tồn 7 tại A. Lọc bằng nút **Lọc** hoặc Enter. Xóa được lọc khi đang chờ và bỏ phản hồi đến muộn. CSV dùng cùng bộ lọc, bị khóa khi báo cáo tải lỗi và được hủy khi đổi kho. Kho B bị từ chối HTTP 403 khi xem hoặc tải dữ liệu A. Phiên đã thu hồi về màn đăng nhập. |
| F11 sau ghi sổ và ở màn hình hẹp | Đạt | Đảo điều chuyển hai lần với cùng mã yêu cầu vẫn cho A=85/B=0. Điều chỉnh kiểm kê −1 cho A=84 và CSV giữ đúng dấu. Kiểm Chrome ở 1440, 768, 390 và 320 px. Ca số nguyên lớn kiểm tổng chính xác. |
| Màn **Phiếu nhập kho** (`/receipts`, hai phiên trình duyệt riêng trên dữ liệu U12) | Đạt | `npm test` (13/13 ca), `npm run typecheck` (0 lỗi), `npm run build` (10/10 route) đạt. **Phiên 1 (`nv-a`, `xem-b`)**: `nv-a` lập `PN-U12-01` (`SKU-THU-U12`, SL `2`), kiểm lỗi mã lạ (`999999`), mã ngoài phiếu (`000999`), mã cá thể (`000101`), quét `000012` giữ số 0 đầu (`1/2`), gửi duyệt thiếu nhận `RECEIPT_INCOMPLETE`, lượt quét thứ 2 mất phản hồi (`502`) giữ nguyên khóa `QUET-...` qua tải lại trang rồi thử lại + tải lại phiếu (`2/2`), quét vượt báo `QUANTITY_EXCEEDED`, gửi duyệt sang `Chờ duyệt` và không thấy nút `Chốt phiếu`; `xem-b` không thấy form lập phiếu, bị chặn `HTTP 403` (giữ phiên) khi mở `PN-U12-01` kho A và xem chỉ đọc được `PN-KHO-B-01` kho B. **Phiên 2 (`duyet-a`, `admin-thu`)**: `duyet-a` mở `PN-U12-01` theo mã, xác nhận chốt bằng mã phiếu/kho/tổng SL `2`, mất phản hồi chốt (`502`) giữ nguyên khóa `CHOT-...` qua tải lại trang rồi thử lại thành công sang `Đã chốt` (chỉ đọc), đối chiếu sang `/stock?warehouse=KHO-A` (`SKU-THU-U12 = 3`, sổ kho `+2`) và F11 (`Tồn đầu kỳ: 1, Nhập: 2, Tồn cuối: 3`); `admin-thu` bị chặn thao tác khi mở phiếu `KHO-A` lúc chọn `KHO-B`, báo đúng chứng từ loại khác với phiếu xuất `PX-U12-01`, kiểm bàn phím `Tab` và `768`/`390 px` không tràn ngang, 0 lỗi console. |
| Màn **Phiếu xuất kho** (`/outbound-receipts`, hai phiên trình duyệt riêng trên dữ liệu U12) | Đạt | `npm test` (17/17 ca), `npm run typecheck` (0 lỗi), `npm run build` (11/11 route) đạt. **Phiên 1 (`nv-a`, `xem-b`)**: `nv-a` kiểm chặn trùng mã cá thể (`CA-THE-A` lặp 2 dòng) phía giao diện, lập `PX-U12-01` (`SKU-THU-U12` / `CA-THE-A`, SL tính từ danh sách cá thể = `1`), thấy cá thể thiếu `CA-THE-A (000101)`, kiểm thông báo riêng cho mã vạch chung SKU `000012` (`ITEM_BARCODE_REQUIRED`), cá thể ngoài phiếu `000102` (`ITEM_NOT_ON_RECEIPT`) và mã lạ `999999`; gửi duyệt thiếu nhận `RECEIPT_INCOMPLETE` kèm `CA-THE-A (000101)`; quét `000101` mất phản hồi (`502`) giữ nguyên `requestId` qua tải lại trang rồi thử lại + tải lại phiếu (`1/1`, xóa khỏi danh sách thiếu); quét lặp `000101` lần 2 vẫn ghi nhận `1/1`; gửi duyệt sang `Chờ duyệt` và không thấy nút `Chốt phiếu`; tạo `PX-U12-LOST` mất phản hồi (`502`) giữ nguyên biểu mẫu và xác nhận khớp qua `getReceipt` + `matchesOutboundReceipt`; `xem-b` không thấy form lập phiếu và bị chặn `HTTP 403` (giữ phiên) khi mở `PX-U12-01` kho A. **Phiên 2 (`duyet-a`, `admin-thu`, `xem-b`)**: `duyet-a` mở `PX-U12-01`, xác nhận chốt với mã phiếu/kho nguồn/số lượng trừ `1`, mất phản hồi chốt (`502`) giữ trạng thái `Chờ duyệt` và khóa cùng `requestId` qua tải lại trang rồi thử lại sang `Đã chốt` (chỉ đọc), mở liên kết đối chiếu sang `/stock?warehouse=KHO-A` (`SKU-THU-U12 = 0`, sổ kho `−1`) và F11 (`Tồn đầu kỳ: 1, Xuất: 1, Tồn cuối: 0`); chốt phiếu cạnh tranh `PX-U12-02` cùng `CA-THE-A` nhận `HTTP 409 ITEM_NOT_AT_WAREHOUSE`, nổi bật cá thể xung đột `CA-THE-A` và giữ trạng thái `Chờ duyệt`; `admin-thu` mở phiếu nhập `PN-U12-CHK` báo đúng chứng từ loại khác (`inbound`), mở phiếu `KHO-A` khi chọn `KHO-B` bị chặn thao tác, kiểm `Tab` và `768`/`390 px` (0 tràn ngang, 0 lỗi console); `xem-b` mở chỉ đọc được `PX-KHO-B-01` kho B. |

## Ảnh chụp màn hình bàn giao

Xem [danh mục màn hình web và TC22R](../docs/MAN-HINH.md).
