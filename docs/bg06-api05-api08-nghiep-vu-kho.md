# BG06 · API05–API08 nhập, xuất, điều chuyển và kiểm kê

Hồ sơ v1 của bản tham chiếu HTMart RFID. Các ví dụ gọi HTTP trực tiếp trên SQLite giả mới. [Ma trận U14](u14-dien-tap-noi-bo.md) · [Phạm vi API F12](../KIEN_TRUC_RFID_HTMART.md#các-thành-phần-bàn-giao)

## Xác thực và quy ước

Dùng `Authorization: Bearer <token>` từ `POST /auth/login`. Body ghi dùng `Content-Type: application/json`. Qua proxy cùng nguồn của web, thêm `/api/backend` trước đường dẫn. Máy chủ xác định khách từ phiên và kiểm quyền kho. Lấy mã kho từ `GET /warehouses`. Mã chứng từ, SKU, barcode và mã cá thể là chuỗi. Giữ số 0 đầu trong toàn bộ luồng.

Nhân viên được cấp kho có thể lập phiếu, quét và gửi duyệt. Quản lý có quyền duyệt kho hoặc quản trị được chốt, hủy và đảo theo trạng thái. Phiếu điều chuyển yêu cầu quyền cả hai kho ở mỗi thao tác. Người chỉ xem đọc phiếu và phiên kiểm kê trong phạm vi quyền. Các tuyến đọc bên dưới trả từng phiếu hoặc phiên theo mã. Phân trang tra tồn và các bộ lọc báo cáo dùng tuyến đối soát riêng. [Tra tồn và phân trang](ban-cai-tham-chieu.md#tra-cứu-khi-đối-soát)

## API05, API06 và API07

Cả ba nhóm dùng quy trình `draft` → `pending` → `posted`. `cancelled` là phiếu đã hủy trước khi chốt. `reversed` là phiếu đã ghi bút toán đảo.

| Nhóm | Ví dụ body lập phiếu |
| --- | --- |
| API05 nhập | `{"id":"BG06-NHAP","type":"inbound","warehouseId":"KHO-A","lines":[{"sku":"00042","quantity":2}]}`. `inbound` là mặc định. |
| API06 xuất | `{"id":"BG06-XUAT","type":"outbound","warehouseId":"KHO-A","lines":[{"sku":"00042","quantity":1}]}`. |
| API07 điều chuyển | `{"id":"BG06-CHUYEN","type":"transfer","warehouseId":"KHO-A","destinationWarehouseId":"KHO-B","lines":[{"sku":"00043","quantity":1,"itemIds":["BG06-CT-2"]}]}`. |

`quantity` là số nguyên dương. Với hàng theo cá thể, `itemIds` chứa từng mã cá thể và độ dài bằng `quantity`. Với hàng theo số lượng, gửi barcode chung cho từng lượt và dùng mã yêu cầu khác nhau cho các lượt thực sự khác nhau. Xuất hoặc điều chuyển từ kệ cụ thể dùng `POST /v1/receipts` với `sourceLocationId` trên dòng theo số lượng. Tuyến lập phiếu cũ lấy hàng theo số lượng từ phần chưa gán. [Tồn theo kệ và phiên bản lập phiếu](bg06-api04-so-luong-theo-ke.md#phiếu-xuất-điều-chuyển-và-đảo-phiếu)

| Tuyến và HTTP thành công | Body và phản hồi |
| --- | --- |
| `POST /receipts` hoặc `POST /v1/receipts` · `201` | Body lập phiếu theo nhóm. Trả đối tượng phiếu ở `draft`. |
| `GET /receipts/{id}` · `200` | Trả `id`, `warehouseId`, `status`, `lines`. Phiếu xuất và điều chuyển có `type`. Điều chuyển có `destinationWarehouseId`. Các dòng có `sku`, `expected`, `scanned` và có thể có `itemIds`, `missingItems` hoặc `sourceLocationId`. `missingItems` liệt kê cá thể trong phiếu còn thiếu lượt quét. |
| `POST /receipts/{id}/scans` · `200` | `{ requestId, barcode }`. Trả `{ sku, expected, scanned }`. |
| `POST /receipts/{id}/scan-sessions` · `200` | `{ sessionId }` để gắn phiên đọc RFID vào phiếu khi có đúng quyền kho và EPC dự kiến thuộc danh sách cá thể của phiếu. Trả phiếu. |
| `POST /receipts/{id}/submit` · `200` | `{}`. Khi đủ lượt hợp lệ, trả phiếu `pending`. |
| `POST /receipts/{id}/post` · `200` | `{ requestId }`. Trả phiếu `posted` và ghi tồn. Chốt điều chuyển ghi hai đầu trong cùng lần xử lý. |
| `POST /receipts/{id}/cancel` và `/reverse` · `200` | `{ requestId, reason }`. Trả phiếu `cancelled` hoặc `reversed` cùng `correction` có `requestId`, `reason`, `actorId`, `at`. |

Khi mất phản hồi lúc lập phiếu, tra lại bằng đúng `id` và so sánh kho, loại phiếu, dòng hàng trước khi tiếp tục. Lập lại với mã đã có trả `409 RECEIPT_IN_USE`. Khi gửi lại một lượt quét, giữ nguyên barcode và `requestId` của lượt đó. Khi gửi lại chốt, giữ nguyên phiếu và `requestId`. Máy chủ trả trạng thái hiện tại của phiếu và giữ một lần ghi sổ. Hủy và đảo dùng cùng mã, lý do và người thao tác cho lần gửi lại. Đảo phiếu ghi bút toán bù theo quyền và điều kiện tồn tại thời điểm xử lý.

## API08 kiểm kê

Phiên ghi ảnh chụp cá thể theo kho khi tạo. Barcode và EPC của cùng một cá thể gộp thành một quan sát. Hàng theo số lượng đối soát ở sổ kho. Người duyệt cần quyền tại kho kiểm kê và kho liên quan của cá thể được điều chỉnh. Máy chủ kiểm tra ảnh chụp trước khi ghi điều chỉnh.

| Tuyến và HTTP thành công | Body và phản hồi |
| --- | --- |
| `POST /inventory-counts` · `201` | `{ id, warehouseId }`. Trả phiên `open`. |
| `GET /inventory-counts/{id}` · `200` | Trả `id`, `warehouseId`, `status`, `expectedCount`, `observedCount`, `missing`, `matched`, `extra`, `misplaced` và `unknown`. `misplaced` chứa `{ itemId, warehouseId }`. `unknown` chứa mảng `barcodes`, `epcs`. Các dòng sai kho và điều chỉnh được lọc theo quyền liên quan. |
| `POST /inventory-counts/{id}/observations` · `200` | `{ requestId, barcodes, epcs }`. Gửi ít nhất một barcode hoặc EPC. Trả kết quả phiên hiện tại. |
| `POST /inventory-counts/{id}/post` · `200` | `{ requestId, reason, adjustItemIds }`. Trả phiên `posted` cùng `approval` có `requestId`, `reason`, `actorId`, `at`, `adjustments`. Mỗi điều chỉnh có `itemId`, `fromWarehouseId`, `toWarehouseId`. |

Giữ mã yêu cầu và cùng tập quan sát hoặc tập điều chỉnh khi gửi lại. `adjustItemIds` là các cá thể chênh lệch đã xác minh và được chọn để điều chỉnh. Mảng rỗng chốt kết quả kiểm kê với 0 bút toán điều chỉnh. Sau chốt, tra báo cáo chênh lệch bằng `GET /warehouses/{warehouseId}/reports/inventory-discrepancies?countId={id}` và xuất qua `GET /warehouses/{warehouseId}/reports/inventory-discrepancies/export?countId={id}`. [Ca đối chiếu chênh lệch](u14-dien-tap-noi-bo.md#năm-báo-cáo-và-tệp-xuất)

| HTTP | Mã nghiệp vụ thường gặp |
| --- | --- |
| 400 | `INVALID_ID`, `INVALID_QUANTITY`, `INVALID_BARCODE`, `INVALID_EPC`, `INVENTORY_OBSERVATIONS_REQUIRED`. |
| 401 | `AUTH_REQUIRED` khi thiếu token hoặc phiên hết hiệu lực. |
| 403 | `FORBIDDEN`, `FORBIDDEN_RECEIPT_CORRECTION`, `FORBIDDEN_INVENTORY_ADJUSTMENT`. |
| 404 | `RECEIPT_NOT_FOUND`, `INVENTORY_COUNT_NOT_FOUND`, `LOCATION_NOT_FOUND`. |
| 409 | `RECEIPT_IN_USE`, `INVALID_RECEIPT_STATUS`, `INVALID_INVENTORY_COUNT_STATUS`, `IDEMPOTENCY_CONFLICT`, `INSUFFICIENT_STOCK`, `INSUFFICIENT_UNTRACKED_STOCK`, `INSUFFICIENT_LOCATION_STOCK`, `ITEM_NOT_AT_WAREHOUSE`, `INVENTORY_SNAPSHOT_STALE`. |
| 422 | `UNKNOWN_BARCODE`, `ITEM_BARCODE_REQUIRED`, `RECEIPT_INCOMPLETE`, `UNVERIFIED_RECEIPT_ITEMS`, `UNEXPECTED_RECEIPT_LOCATION`, `INVALID_INVENTORY_ADJUSTMENT_ITEM`. |

Phản hồi lỗi có dạng `{ code, details? }`. Ví dụ `RECEIPT_INCOMPLETE` kèm các dòng còn thiếu lượt. `INSUFFICIENT_LOCATION_STOCK` kèm `warehouseId`, `sku`, `locationId`. Đối chiếu số dư và các dòng bút toán sau khi nhận phản hồi chốt. [Sổ và báo cáo U14](u14-dien-tap-noi-bo.md#năm-báo-cáo-và-tệp-xuất)

## Ví dụ chạy độc lập cho bốn nhóm

Tạo tài khoản thử bằng `node poc/tai-khoan-thu.mjs --hai-kho` và chọn tệp `accounts` của dữ liệu mẫu. Dùng `init` và `start` với đường dẫn SQLite mới theo hướng dẫn bản cài. Đặt token của `nv-ab` và `duyet-ab` lần lượt vào `HTMART_BG06_WORKER_TOKEN` và `HTMART_BG06_APPROVER_TOKEN`. Ví dụ tự nạp tồn đầu và chạy một lần trên sổ mới. [Cài và khởi động bản tham chiếu](ban-cai-tham-chieu.md#cài-mới-và-khởi-động)

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';

const base = process.env.HTMART_BG06_ORIGIN ?? 'http://127.0.0.1:3030';
const worker = process.env.HTMART_BG06_WORKER_TOKEN;
const manager = process.env.HTMART_BG06_APPROVER_TOKEN;
if (!worker || !manager) throw new Error('Cần token nhân viên và quản lý được cấp cả hai kho.');
const A = 'KHO-A';
const B = 'KHO-B';

async function api(path, token, body) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`${response.status} ${path} ${JSON.stringify(result)}`);
  return result;
}

const ids = ['BG06-CT-1', 'BG06-CT-2', 'BG06-CT-3'];
const barcode = i => `00010${i + 1}`;
const epc = i => String(i + 1).padStart(24, '0');
const csv = [
  'type,sku,barcode,itemId,epc,quantity,name,unit,group',
  'sku,00042,000420,,,,Hàng theo số lượng,cái,BG06',
  'sku,00043,000430,,,,Hàng theo cá thể,cái,BG06',
  ...ids.map((id, i) => `item,00043,${barcode(i)},${id},${epc(i)},,,,`),
  'opening,00042,,,,3,,,',
  ...ids.map(id => `opening,00043,,${id},,1,,,`),
].join('\n');
const seed = await api('/catalog-imports', worker, { id: 'BG06-DAU-KY', warehouseId: A, csv });
assert.ok(seed.rows.every(row => !row.error));
await api('/catalog-imports/BG06-DAU-KY/approve', manager, { requestId: 'bg06-dau-ky', lines: seed.rows.map(row => row.line) });

async function receipt(id, type, line, barcodes, destinationWarehouseId) {
  await api('/receipts', worker, { id, type, warehouseId: A, destinationWarehouseId, lines: [line] });
  const path = `/receipts/${id}`;
  for (const [i, value] of barcodes.entries()) {
    await api(path + '/scans', worker, { requestId: `${id}-quet-${i + 1}`, barcode: value });
  }
  await api(path + '/submit', worker, {});
  const command = { requestId: `${id}-chot` };
  const posted = await api(path + '/post', manager, command);
  assert.equal(posted.status, 'posted');
  assert.deepEqual(await api(path + '/post', manager, command), posted);
  return posted;
}

const API05 = await receipt('BG06-NHAP', 'inbound', { sku: '00042', quantity: 2 }, ['000420', '000420']);
const API06 = await receipt('BG06-XUAT', 'outbound', { sku: '00042', quantity: 1 }, ['000420']);
const API07 = await receipt('BG06-CHUYEN', 'transfer', { sku: '00043', quantity: 1, itemIds: [ids[1]] }, [barcode(1)], B);

const id = 'BG06-KIEM-KE';
await api('/inventory-counts', worker, { id, warehouseId: A });
const path = '/inventory-counts/' + id;
const observed = await api(path + '/observations', worker, {
  requestId: 'bg06-kiem-ke-quet', barcodes: [barcode(0)], epcs: [epc(0), 'DEAD'],
});
assert.deepEqual([observed.matched, observed.missing, observed.unknown.epcs], [[ids[0]], [ids[2]], ['DEAD']]);
const adjust = { requestId: 'bg06-kiem-ke-chot', reason: 'Xác nhận thiếu cá thể giả', adjustItemIds: [ids[2]] };
const API08 = await api(path + '/post', manager, adjust);
assert.equal(API08.status, 'posted');
assert.deepEqual(await api(path + '/post', manager, adjust), API08);
const stock = Object.fromEntries(await Promise.all([A, B].map(async wh => [wh, await api(`/warehouses/${wh}/stock`, manager)])));
assert.deepEqual(stock[A].balances, [{ sku: '00042', quantity: 4 }, { sku: '00043', quantity: 1 }]);
assert.deepEqual(stock[B].balances, [{ sku: '00043', quantity: 1 }]);
console.log(JSON.stringify({ API05, API06, API07, API08, stock }, null, 2));
JS
```

Ví dụ chốt ba phiếu và một phiên kiểm kê. Kho A còn 4 đơn vị hàng theo số lượng và 1 cá thể, kho B nhận 1 cá thể. Gửi lại cùng yêu cầu giữ đúng số dư. [JSON chạy từ CLI bản cài sạch](../poc/u14-kiem-lai-bg06-20261204/vi-du-api05-api08.json)
