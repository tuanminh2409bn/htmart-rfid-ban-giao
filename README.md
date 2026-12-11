# HTMart RFID

Mã nguồn hệ thống vận hành kho theo số lượng và theo cá thể. Bộ bàn giao gồm web, API và dữ liệu mẫu, ứng dụng Android TC22R, Zebra Connector cho ZT411R RFID và FX9600 Connector.

- [Hướng dẫn bàn giao từ tạo khách hàng đến đối chiếu sổ kho](docs/BAN-GIAO-HTMART.md)
- [Danh mục các màn hình và ảnh minh họa](docs/MAN-HINH.md)
- Danh mục ba áo dùng trong buổi thực hành [Excel](docs/mau/danh-muc-3-ao.xlsx) · [CSV UTF-8](docs/mau/danh-muc-3-ao.csv)

## Mã nguồn

| Thành phần | Vị trí |
| --- | --- |
| Tuyến trang, biểu mẫu, quyền hiển thị và API client | [`web/src`](web/src) |
| Máy chủ cloud, quản lý khách hàng, đăng ký thiết bị và PostgreSQL | [`cloud`](cloud) |
| Danh mục, tồn, chứng từ, kiểm kê và sổ kho | [`poc`](poc) |
| Ứng dụng TC22R và cấu hình Gradle | [`poc/tc22r-android`](poc/tc22r-android) |
| Connector ZT411R RFID | [`connector-zebra`](connector-zebra) |
| Connector FX9600 | [`connector-fx9600`](connector-fx9600) |
| Kiểm tra API, web và phần cứng | [`tests`](tests), [`web/tests`](web/tests), các tệp kiểm thử theo từng thành phần |

## Chạy cục bộ

Cần Node.js 24. Tại thư mục gốc, chạy `node poc/tai-khoan-thu.mjs --hai-kho` để sinh sổ SQLite và các tài khoản mẫu. Lệnh in vị trí các tệp vừa tạo. Mở một terminal rồi chạy backend với hai đường dẫn tương ứng:

```sh
HTMART_POC_ACCOUNTS='/duong-dan/tai-khoan-thu.json' \
HTMART_POC_DB='/duong-dan/kiem-thu.sqlite' \
node poc/nhap-kho-http.mjs
```

Ở terminal khác, chạy:

```sh
cd web
npm ci
npm run dev
```

Mở `http://127.0.0.1:3000` và đăng nhập bằng thông tin trong tệp mật khẩu thử. Để thử đầy đủ quản trị khách hàng và đăng ký thiết bị, cấu hình PostgreSQL trên môi trường riêng theo schema và test tích hợp trong `cloud/`. Các tệp cấu hình xác thực được cấp riêng cho từng môi trường.

## Kiểm tra và dựng bản phát hành

- Từ gốc, chạy `node --test poc/*.test.mjs`. Với cloud, cài phụ thuộc bằng `npm --prefix cloud ci` rồi chạy `node --test cloud/production.test.mjs`. Ca tích hợp PostgreSQL dùng `RFID_TEST_PG_BIN` trỏ đến thư mục chứa `initdb` và `pg_ctl` của máy thử.
- Từ `web/`, chạy `npm test`, `npm run typecheck`, `npm run build`, rồi `npm run test:integration`.
- Dựng APK theo [README Android](poc/tc22r-android/README.md). Dùng JDK 17 trở lên phù hợp Gradle, Android SDK Platform 36 và Zebra RFID SDK AAR đúng phiên bản. DEV.ONE quản lý khóa ký chính thức qua kênh phát hành riêng.
- Hai Connector có hướng dẫn và script đóng gói trong thư mục tương ứng. Các ZIP bàn giao chứa runtime theo hệ điều hành và được phát riêng cùng APK production.
