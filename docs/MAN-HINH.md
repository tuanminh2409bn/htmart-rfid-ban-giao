# Màn hình bàn giao HTMart RFID

Ảnh web dùng khách và giao dịch giả lập trên máy cục bộ. Ảnh TC22R chụp trên Android giả lập. Trạng thái quét và kiểm kê trên Android dùng dữ liệu xem trước để minh họa bố cục.

| Màn web | Tuyến | Ảnh minh họa |
| --- | --- | --- |
| Đăng nhập quản trị nền tảng | `/admin` | [Đăng nhập quản trị](man-hinh/01-dang-nhap-quan-tri.png) |
| Quản lý khách hàng và Key | `/admin` sau đăng nhập | [Quản lý khách hàng](man-hinh/02-quan-ly-khach-hang.png) |
| Kích hoạt tài khoản và gia hạn Key | `/onboarding/activate` | [Kích hoạt tài khoản](man-hinh/03-kich-hoat.png) |
| Đăng nhập kho | `/`, `/login` | [Đăng nhập kho](man-hinh/04-dang-nhap-kho.png) |
| Kho và nhân viên | `/onboarding/warehouse-staff` | [Kho và nhân viên](man-hinh/05-kho-va-nhan-vien.png) |
| Danh sách thiết bị và ghép máy | `/onboarding/devices` | [Thiết bị](man-hinh/06-thiet-bi.png) |
| Nhập danh mục CSV | `/imports` | [Nhập danh mục](man-hinh/07-nhap-danh-muc.png) |
| Chi tiết lô CSV | `/imports/[id]` | [Chi tiết lô](man-hinh/08-chi-tiet-lo.png) |
| In, xác minh và thay tem | `/print-jobs` | [In tem RFID](man-hinh/09-in-tem.png) |
| Phiếu nhập | `/receipts` | [Phiếu nhập](man-hinh/10-phieu-nhap.png) |
| Phiếu xuất | `/outbound-receipts` | [Phiếu xuất](man-hinh/11-phieu-xuat.png) |
| Phiếu điều chuyển | `/transfer-receipts` | [Phiếu điều chuyển](man-hinh/12-dieu-chuyen.png) |
| Hộp thoại QR mở phiên TC22R | Nút **Mở phiên quét trên TC22R** trong các phiếu nháp | [Mã QR mở phiếu](man-hinh/13-qr-mo-phieu-tc22r.png) |
| Lập phiên và kiểm kê | `/inventory-counts` | [Kiểm kê](man-hinh/14-kiem-ke.png) |
| Tồn kho và sổ kho | `/stock` | [Tồn kho](man-hinh/15-ton-kho.png) |
| Cảnh báo tồn kho | `/alerts` | [Cảnh báo tồn](man-hinh/16-canh-bao-ton.png) |
| Báo cáo nhập – xuất – tồn | `/reports/stock-movements` | [Nhập – xuất – tồn](man-hinh/17-nhap-xuat-ton.png) |
| Giao dịch & luân chuyển | `/reports/stock-transactions` | [Giao dịch & luân chuyển](man-hinh/18-giao-dich.png) |
| Tồn kho theo cá thể | `/reports/stock-by-item` | [Tồn kho theo cá thể](man-hinh/19-ton-theo-ca-the.png) |
| Chênh lệch kiểm kê | `/reports/inventory-discrepancies` | [Chênh lệch kiểm kê](man-hinh/20-chenh-lech.png) |
| Lịch sử quét RFID | `/reports/scan-history` | [Lịch sử quét RFID](man-hinh/21-lich-su-rfid.png) |
| Cảnh báo tem | `/reports/tag-alerts` | [Cảnh báo tem](man-hinh/22-canh-bao-tem.png) |
| Kiểm đơn đóng gói | `/packing-check` khi khách được bật tính năng | [Kiểm đơn đóng gói](man-hinh/23-kiem-don.png) |

| Màn TC22R | Nội dung | Ảnh minh họa |
| --- | --- | --- |
| Công việc | Trạng thái chưa ghép trên APK production | [Công việc](man-hinh/tc22r-cong-viec.png) |
| Phiếu kho | Mở hoặc chọn lại phiếu | [Mở phiếu](man-hinh/tc22r-phieu-kho.png) |
| Phiếu kho sau khi mở | Tiến độ xác nhận, chờ gửi, từ chối và quét tem | [Quét tem](man-hinh/tc22r-quet-phieu.png) |
| Kiểm kê | Phiên đang mở và kết quả quét | [Kiểm kê](man-hinh/tc22r-kiem-ke.png) |

Tuyến `/reports` mở Báo cáo nhập – xuất – tồn. Tuyến `/preview` phục vụ xem trước khi phát triển.

Thao tác từng màn và kết quả cần kiểm tra nằm trong [hướng dẫn bàn giao](BAN-GIAO-HTMART.md).
