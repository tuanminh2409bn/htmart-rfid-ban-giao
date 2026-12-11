# TC22R gửi sự kiện quét vào phiếu nhập HTMart

Với APK production 0.3.4-rc2, xem [hướng dẫn ghép máy và thao tác nhập, xuất, điều chuyển, kiểm kê](../../docs/BAN-GIAO-HTMART.md). Tài liệu dưới đây ghi lại môi trường dựng APK và các ca kỹ thuật theo từng giai đoạn.

Ngày 26/11/2026, ứng dụng Android thử nghiệm đã đọc tem trên TC22R bằng DataWedge 15.0.45 và Zebra RFID SDK 2.0.5.292. Mac mini chạy một backend Node 24 trên loopback. Mỗi lần mở backend tạo một phiếu mới trong RAM. Ứng dụng có một Activity để DataWedge chọn profile theo ứng dụng đang ở tiền cảnh. Các lệnh thử đến từ ADB.

| Bài thử bằng thiết bị thật | Kết quả |
| --- | --- |
| Quét Code 128 rồi đọc RFID trên riêng tem 07 | Barcode `DEVONE-L1-07`, EPC `4445564F4E452D4C312D3037`. Phiếu giữ đúng 1 món sau cả hai lượt. |
| Ngắt đường HTTP rồi đọc cả dải | TC22R lưu 12 EPC phân biệt vào một gói trong bộ nhớ riêng của ứng dụng. Backend vẫn có 1 món và 0 quan sát ở lượt đọc lô. |
| Dừng tiến trình Android và mở lại khi còn ngoại tuyến | So sánh từng byte cho thấy gói trong hàng đợi giữ nguyên. |
| Kết nối lại và chủ động làm mất phản hồi HTTP đầu tiên sau khi backend nhận lô | Ứng dụng gửi lại cùng requestId và cùng SHA-256 của nội dung. Backend trả 200 cả hai lần. Hàng đợi rỗng sau khi ứng dụng nhận phản hồi. |
| Đối chiếu và chốt | Khớp 10/10 EPC, thiếu 0, có 2 EPC ngoài danh sách. Phiếu ghi đủ 10 món. Gửi yêu cầu chốt hai lần cho đúng một dòng sổ +10 của SKU LOT-01 tại KHO-A. |

Kiểm tra lại trên bản APK cuối với một phiếu mới cũng khớp đủ 10 món, lần này có 3 EPC ngoài lô. Quét tiếp barcode tem 10 sau lượt RFID vẫn giữ phiếu ở 10 món.

Ứng dụng gom các lần thấy cùng EPC trong một lượt. Số 12 là số EPC phân biệt gửi đi. Hai EPC ngoài danh sách được giữ trong kết quả đối chiếu. Lượt thử dùng cấu hình RF đang có trên máy, không đo lại công suất phát. Thử nghiệm xác nhận hàng đợi qua khởi động lại **ứng dụng Android**. Khả năng phục hồi qua khởi động lại **backend**, truyền qua Wi-Fi và vùng đọc tại kho cần thử riêng. [Bằng chứng thiết bị, đường truyền và sổ kho](../tc22r-android-lot-01.json)

## Quét mã trên phiếu nhập

Mở phiếu nhập, chờ TC22R kết nối hai cò. Bóp **cò dưới** để đọc mã vạch. Bóp **cò trên** để đọc EPC RFID xung quanh và xem kết quả tại chỗ. Trong bản production, dòng theo cá thể cập nhật từ mã vạch riêng hoặc EPC RFID đã gán cho cá thể trên phiếu.

Chạm **Quét mã vạch** một lần để đưa nhiều mã liên tiếp vào đầu quét. Trong cùng một đợt bật, mỗi mã được lưu một lần. Với nhiều món dùng cùng mã SKU, dùng từng lượt bóp cò dưới hoặc dừng rồi bật đợt quét mới. Chạm **Dừng quét mã vạch** để tắt đầu quét tự động. Rời màn, đổi phiếu hoặc đưa ứng dụng xuống nền cũng kết thúc đợt quét. Các lượt đã lưu vẫn gửi về phiếu ban đầu khi có mạng.

Ca thử trên TC22R ngày 07/12/2026 đã xác nhận cò dưới đọc Code 128 và cò trên đọc được một EPC. Phiếu thử xác nhận tem 07 và tem 08. Trong một đợt quét liên tục bằng nút trên màn hình, đầu quét tự bật lại sau mỗi lần giải mã và máy chủ nhận đúng hai yêu cầu dù máy tiếp tục nhìn thấy mã cũ. Sau khi dừng, đầu quét về trạng thái chờ.

## Bản thử ghép TC22R bằng QR

Dùng backend thử và cập nhật schema theo [hướng dẫn HTMart](../../docs/BAN-GIAO-HTMART.md#3-ghép-ba-thiết-bị). Khai báo máy TC22R với `pairing: "qr"` và kho đã tạo. APK QR thử có package `vn.devone.htmart.tc22qrtest` để cài riêng trên máy kiểm thử. Trong APK, mở **Công việc → Ghép thiết bị** và quét mã do quản trị tạo ở `/onboarding/devices`.

Để chạy qua USB ở môi trường phát triển, mở cổng Next.js thử bằng HTTPS trên loopback, dùng chứng chỉ máy chủ có SAN `127.0.0.1` và trỏ Next.js tới backend thử. Dùng cùng cổng và CA công khai khi build APK. Ví dụ với cổng `3447`:

```bash
gradle -p poc/tc22r-android -PzebraAar=/duong-dan/zebra.aar \
  -Ptc22rPairing=true -PwifiHost=127.0.0.1 -PwifiPort=3447 \
  -PwifiCa=/duong-dan/ca-thu.pem assembleDebug lintDebug
adb reverse tcp:3447 tcp:3447
adb install poc/tc22r-android/build/outputs/apk/debug/htmart-tc22-poc-debug.apk
```

`wifiCa` là CA của máy chủ thử được gói sẵn lúc build. Trên bản QR, người dùng chỉ quét mã trong APK. Bản phát hành có thể bật QR bằng `-Ptc22rPairing=true` cùng `-Ptc22rReleaseOrigin` là tên miền HTTPS hỗ trợ tuyến `/api/backend/paired-reader`.

## Build và cài bản debug

Môi trường đã dùng gồm Gradle 9.3.1, Android Gradle Plugin 9.1.0, JDK của Android Studio, Android SDK Platform 36 và thiết bị Android 14. Từ thư mục gốc dự án, đặt `ANDROID_HOME` và `JAVA_HOME` theo môi trường cài đặt. Lệnh `gradle` bên dưới là bản Gradle 9.3.1. AAR được lấy từ đúng commit của kho mẫu Zebra, lưu ngoài workspace. [Kho mẫu Zebra](https://github.com/ZebraDevs/ALT-RFID-SAMPLES/tree/4251fd21b460a2bbd4e24d4c45cac673aea3bcdc/NewGen2XPlay) · [Các đầu đọc SDK hỗ trợ](https://techdocs.zebra.com/dcs/rfid/android/2-0-5-292/guide/about/)

```sh
sdk_dir=$(mktemp -d)
aar="$sdk_dir/rfidapi3lib-2.0.5.292.aar"
curl -fL 'https://raw.githubusercontent.com/ZebraDevs/ALT-RFID-SAMPLES/4251fd21b460a2bbd4e24d4c45cac673aea3bcdc/NewGen2XPlay/app/libs/rfidapi3lib-2.0.5.292.aar' -o "$aar"
printf '%s  %s\n' '45f5e28de1982b6b49a8a1b8fa4cdfab38018dc5630c13b6c534053208cbca98' "$aar" | shasum -a 256 -c - &&
  gradle -p poc/tc22r-android -PzebraAar="$aar" assembleDebug lintDebug &&
  adb -d install -r poc/tc22r-android/build/outputs/apk/debug/htmart-tc22-poc-debug.apk
```

Dừng Inventory và đóng 123RFID Mobile trước khi kết nối đầu đọc USB từ ứng dụng HTMart. Khi 123RFID còn mở trên bàn thử, SDK đã làm tiến trình ứng dụng thử dừng với lỗi `SerialInputOutputManager: Already running`. Sau khi đóng 123RFID, ứng dụng kết nối và đọc được TC22R. Profile DataWedge `HTMart-TC22R-PoC` được tạo lại theo cấu hình PoC mỗi lần chạy `configure` và gắn riêng với package `vn.devone.htmart.tc22poc`.

## Chạy lại trên bàn

1. Chạy `node poc/tc22r-phieu-thu.mjs` trên Mac, giữ tiến trình chạy và lấy trường `bench` từ JSON in ra. Backend chỉ lắng nghe tại `127.0.0.1:3037`. Trong terminal thứ hai, đặt `bench` bằng giá trị đó và khai báo lệnh thử.

   ```sh
   adb -d reverse --no-rebind tcp:3037 tcp:3037
   tcscan() {
     adb -d shell am start -W -n vn.devone.htmart.tc22poc/.ScanActivity \
       --es bench "$bench" --es op "$1" --es run "${2:-single}"
   }
   tcscan configure
   tcscan probe
   ```

2. Theo dõi `adb -d logcat -s HTMartScan`. Sau `PROBE_OK`, đặt riêng tem 07 trước TC22R. Chạy `tcscan barcode`, đợi dòng `BARCODE` và `ACK`, rồi chạy `tcscan rfid single` và đợi `ACK`. Đọc `GET /receipts/pn-<bench>` trên backend để kiểm tra `scanned = 1`.

3. Đặt cả dải tem trước TC22R. Chạy `adb -d reverse --remove tcp:3037` rồi `tcscan rfid lot`. Sau `QUEUED` và `PENDING`, xem tệp bằng `adb -d shell run-as vn.devone.htmart.tc22poc ls app_scan_queue`. Có thể dùng `adb -d shell am force-stop vn.devone.htmart.tc22poc` rồi `adb -d shell am start -W -n vn.devone.htmart.tc22poc/.ScanActivity` để kiểm tra tệp còn nguyên khi khởi động lại.

4. Để thử mất phản hồi sau khi backend nhận gói, chạy `node poc/tc22r-mat-phan-hoi.mjs "$bench"` trong terminal riêng. Nối lại bằng `adb -d reverse --no-rebind tcp:3037 tcp:3038`. Công cụ trên cổng 3038 chỉ nhận sự kiện RFID của phiên này và bỏ phản hồi thành công đầu tiên. Đợi hai dòng HTTP 200 có cùng requestId và SHA-256, kiểm tra `ACK` và hàng đợi rỗng. Nếu chỉ cần thử gửi bù sau khi có mạng, nối lại trực tiếp tới cổng 3037.

5. Xem `GET /scan-sessions/tc-<bench>` để phân biệt EPC khớp, thiếu và ngoài lô. Sau khi phiếu đủ 10 món, gửi duyệt, chốt rồi gửi lại cùng mã yêu cầu.

   ```sh
   receipt="http://127.0.0.1:3037/receipts/pn-$bench"
   curl -fsS --json '{}' "$receipt/submit"
   for attempt in 1 2; do
     curl -fsS --json "{\"requestId\":\"post-$bench\"}" "$receipt/post"
   done
   curl -fsS http://127.0.0.1:3037/warehouses/KHO-A/stock
   ```

6. Gỡ đường chuyển tiếp bằng `adb -d reverse --remove tcp:3037`, dừng ứng dụng thử và hai tiến trình Node khi xong. Để chạy lại phần đối chiếu từ gói đã lưu, dùng `node --test poc/*.test.mjs`.

Cấu hình debug mặc định dùng HTTP loopback trên cáp USB. SDK kết nối đầu đọc RFID tích hợp trong TC22R. Ứng dụng gửi dữ liệu đến Mac qua cấu hình USB hoặc Wi-Fi của bản build. Lint có cảnh báo kiểm tra chứng chỉ TLS trong AAR của Zebra. Đường HTTPS của ứng dụng dùng xác minh chứng chỉ của Android. [Wi-Fi với danh tính riêng từng máy](../../docs/tc22r-xac-thuc-thiet-bi.md) · [Dựng và ký biến thể release](../../docs/tc22r-apk-phat-hanh.md)

Trên bản mTLS có hỗ trợ đọc lại tem, vào **Thiết bị → Đọc lại tem in** và nhập mã tác vụ. Sau khi bấm **Chuẩn bị quét**, dùng phím sườn đọc Code 128, rồi giữ máy gần đúng một tem cho tới khi hoàn tất đọc EPC. Nếu mất kết nối, lượt đọc đã lưu tự gửi lại với cùng mã yêu cầu. Trạng thái nghiệp vụ và dữ liệu đo xem trên tác vụ in của web. [Luồng in và đọc lại](../../docs/in-tem-rfid.md#tích-hợp-cho-antigravitygemini)

### Kiểm hồi quy số xác nhận quét

Từ thư mục gốc, dùng JDK và Android SDK ở phần build. Ca kiểm chạy hai SKU trong cùng phiếu, phát lại ACK cũ sau ACK mới và kiểm số xác nhận vẫn đúng theo từng SKU và phiếu.

```sh
module=poc/tc22r-android
src="$module/src/main/java/vn/devone/htmart/tc22poc"
android_jar="$ANDROID_HOME/platforms/android-36/android.jar"
classes=$(mktemp -d)
"$JAVA_HOME/bin/javac" --release 17 -cp "$android_jar" -d "$classes" \
  "$src/ReceiptDelivery.java" "$src/OperatorRules.java" "$src/ReceiptScanTracker.java" \
  "$src/ReceiptBarcodeInput.java" "$module/tests/ReceiptScanTrackerCheck.java" +  "$module/tests/ReceiptBarcodeInputCheck.java" &&
  "$JAVA_HOME/bin/java" -cp "$classes:$android_jar" vn.devone.htmart.tc22poc.ReceiptScanTrackerCheck &&
  "$JAVA_HOME/bin/java" -cp "$classes:$android_jar" vn.devone.htmart.tc22poc.ReceiptBarcodeInputCheck
```

## Đo vùng đọc 30 và 24 dBm với backend SQLite

Dùng TC22R, cáp USB và dải `DEVONE-L1-01` đến `DEVONE-L1-10`. Cố định vị trí, hướng máy, dải tem và các tem xung quanh. Dùng cùng cửa sổ inventory 2,2 giây cho mọi lượt. Mỗi lượt gửi một quan sát cho mỗi EPC phân biệt đã thấy. Đây là số đo trên bàn dùng cấu hình công suất mà SDK đọc lại. [API cấu hình anten Zebra](https://techdocs.zebra.com/dcs/rfid/android/2-0-5-292/tutorials/antenna/)

Ngày 26/11/2026, chạy hai đợt, mỗi đợt xen kẽ ba lượt ở mỗi mức. Đợt thứ hai lưu log liên tục để chứng minh cả cấu hình RF, gói gửi và ACK của từng lượt.

| Công suất | EPC khớp mỗi lượt | EPC ngoài lô ở đợt đầu | EPC ngoài lô ở đợt thứ hai |
| --- | ---: | --- | --- |
| 30 dBm | 10/10 | 3, 4, 4 | 4, 4, 4 |
| 24 dBm | 10/10 | 2, 3, 3 | 2, 2, 3 |

Trong đợt thứ hai, backend nhận trực tiếp sáu gói từ TC22R qua USB, mỗi gói dùng một mã yêu cầu. Phiếu có 10 món. Đã chốt, dừng tiến trình Node bằng `SIGKILL` và mở lại cùng tệp SQLite. Gửi lại nguyên sáu gói và yêu cầu chốt với cùng mã. Kết quả phiên giữ nguyên, số dư `KHO-A` là 10 và sổ có đúng một dòng +10. TC22R được đưa về mức ban đầu 27 dBm sau mỗi lượt. [Dữ liệu và nhật ký bài thử](../tc22r-android-rf-sqlite-lot-01.json)

1. Chạy backend trên cổng 3030 với một tệp SQLite mới dành cho bài thử. Tạo phiếu và sáu mã lượt trên backend đó.

   ```sh
   rf_dir=$(mktemp -d)
   HTMART_POC_DB="$rf_dir/nhap-kho.sqlite" node poc/nhap-kho-http.mjs
   ```

   Ở terminal khác, tạo phiếu và lấy trường `bench` từ JSON.

   ```sh
   node --input-type=module -e '
     import { moPhieuThu } from "./poc/tc22r-phieu-thu.mjs";
     const runs = [30, 24].flatMap(power => [1, 2, 3].map(i => `rf${power}-${i}`));
     console.log(JSON.stringify(await moPhieuThu("http://127.0.0.1:3030", undefined, runs)));
   '
   adb -d reverse --no-rebind tcp:3037 tcp:3030
   ```

2. Bắt log liên tục bằng `adb -d logcat -s HTMartScan` trước khi quét. Dùng lệnh `tcscan` ở phần trên. Chạy `tcscan probe` để xem công suất ban đầu, rồi lần lượt chạy `tcscan rfid rf30-1`, `tcscan rfid rf24-1`, `tcscan rfid rf30-2`, `tcscan rfid rf24-2`, `tcscan rfid rf30-3` và `tcscan rfid rf24-3`. Đợi `ACK` của từng gói trước lượt sau. Log `RF_POWER` ghi công suất theo đơn vị 0,1 dBm. Ứng dụng khôi phục và kiểm tra lại mức ban đầu sau mỗi lượt.
3. Đọc `GET /scan-sessions/tc-<bench>` và so sánh từng lượt. Khi phiếu đủ 10 món, gửi duyệt và chốt trên cổng 3030. Dừng backend, xuất sáu gói quan sát đã nhận từ nhật ký SQLite, rồi mở lại với cùng tệp. Gửi lại cả sáu gói vào đường `/scan-sessions/tc-<bench>/observations` và chốt lại với cùng `requestId`. Kiểm tra phiếu đã chốt đủ 10 món, số dư 10 và đúng một dòng sổ +10. [Cơ chế lưu trữ và lệnh chạy lại](../nhap-kho.md#chạy-poc-với-dữ-liệu-qua-lần-khởi-động-lại)

## Gửi qua Wi-Fi và gửi bù sau mất kết nối

Ngày 26/11/2026, ứng dụng TC22R gửi qua Wi-Fi bằng TLS 1.3 đến Mac mini. Trong lúc Wi-Fi tắt, máy đọc ở 24 dBm và lưu một gói chứa 10 EPC đúng lô, 3 EPC ngoài lô. Backend vẫn có 0 món. Sau khi bật lại Wi-Fi, bộ chuyển tiếp bỏ phản hồi thành công đầu tiên để kiểm tra gửi lại. Hai lần gửi có cùng SHA-256 với nội dung đã lưu ngoại tuyến. TC22R nhận ACK lần thứ hai và hàng đợi rỗng. Phiếu đủ 10 món và hai yêu cầu chốt cùng mã chỉ ghi một dòng sổ +10 tại `KHO-A`. [Dữ liệu và nhật ký bài thử](../tc22r-android-wifi-lot-01.json)

1. Lấy IPv4 của Mac và TC22R trên cùng mạng nội bộ thử nghiệm vào biến `mac_ip` và `tc_ip`. Tạo thư mục tạm `wifi_dir` dùng riêng cho bài. Chuẩn bị một CA thử và chứng chỉ máy chủ PEM do CA đó ký, với `IP:$mac_ip` trong Subject Alternative Name và mục đích `serverAuth`. Khóa ký và khóa máy chủ lưu trong thư mục tạm trên Mac. Dưới đây là lệnh tạo bộ chứng chỉ ngắn hạn trên Mac.

   ```sh
   wifi_dir=$(mktemp -d)
   umask 077
   cat > "$wifi_dir/ca.cnf" <<'EOF'
   [req]
   distinguished_name = dn
   [dn]
   [ca]
   basicConstraints = critical,CA:TRUE,pathlen:0
   keyUsage = critical,keyCertSign,cRLSign
   subjectKeyIdentifier = hash
   EOF
   cat > "$wifi_dir/server.ext" <<EOF
   basicConstraints = critical,CA:FALSE
   keyUsage = critical,digitalSignature,keyEncipherment
   extendedKeyUsage = serverAuth
   subjectAltName = IP:$mac_ip
   EOF
   openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 2 \
     -subj '/CN=HTMart TC22R WiFi bench CA' -config "$wifi_dir/ca.cnf" -extensions ca \
     -keyout "$wifi_dir/ca.key" -out "$wifi_dir/ca.pem"
   openssl req -new -newkey rsa:2048 -nodes -subj "/CN=$mac_ip" \
     -keyout "$wifi_dir/server.key" -out "$wifi_dir/server.csr"
   openssl x509 -req -sha256 -days 2 -CAcreateserial -CA "$wifi_dir/ca.pem" \
     -CAkey "$wifi_dir/ca.key" -in "$wifi_dir/server.csr" -extfile "$wifi_dir/server.ext" \
     -out "$wifi_dir/server.pem"
   openssl verify -CAfile "$wifi_dir/ca.pem" "$wifi_dir/server.pem"
   ```

2. Build theo phần trên, thêm `-PwifiHost="$mac_ip" -PwifiCa="$wifi_dir/ca.pem"`. Cài APK debug lên TC22R. APK chỉ chứa chứng chỉ CA công khai và tin CA đó cho đúng IPv4 của Mac. Bản Wi-Fi dùng HTTPS trên cổng 3443 và lưu hàng đợi riêng theo địa chỉ máy chủ. [Cấu hình tin cậy của Android](https://developer.android.com/privacy-and-security/security-config)
3. Chạy backend mặc định ở `127.0.0.1:3030` với một tệp SQLite mới. Tạo phiếu như ở bài đo vùng đọc, dùng `["rf24-1"]` làm danh sách lượt. Lấy mã phiếu thử vào biến `bench`, rồi chạy bộ chuyển tiếp.

   ```sh
   node poc/tc22r-wifi-https.mjs "$mac_ip" "$tc_ip" "$bench" "$wifi_dir/server.key" "$wifi_dir/server.pem"
   ```

   Bộ chuyển tiếp chỉ nhận kiểm tra `GET /ready` và `POST /scan-sessions/tc-<bench>/observations` từ IPv4 của TC22R. Các thao tác phiếu và sổ kho dùng backend loopback trên Mac.

4. Xác nhận `adb -d reverse --list` rỗng. Bắt log liên tục. Với cáp ADB để điều khiển, chạy `tcscan network` và đợi `NETWORK_OK`. Tắt Wi-Fi trên TC22R, quét bằng `tcscan rfid rf24-1` rồi chờ `QUEUED` và `PENDING`. Dùng `adb -d shell run-as vn.devone.htmart.tc22poc ls app_wifi_scan_queue_<IP>` với dấu chấm trong IP đổi thành gạch dưới. Xác nhận phiếu vẫn ở 0 món.
5. Bật Wi-Fi lại. Đợi hai lần gửi có cùng SHA-256 và `ACK` trên máy. Đối chiếu 10 EPC trong lô, số EPC ngoài lô và hàng đợi rỗng. Gửi duyệt, chốt hai lần với cùng mã rồi xem tồn kho trên Mac. Dừng bộ chuyển tiếp và backend sau khi xong. Build với tham số AAR như bình thường để dùng lại bản USB.

## Tìm một tem RFID theo EPC

Bản debug có lệnh `locate` chạy trên TC22R bằng SDK Zebra. Lệnh dùng EPC đầy đủ với `TagLocationing.Perform`, thu chín cửa sổ một giây, rồi dừng thao tác tìm và ngắt phiên đầu đọc. Kết quả `LOCATE_RESULT` chứa số mẫu dương, giá trị nhỏ nhất, lớn nhất và mẫu dương cuối mỗi cửa sổ. Giá trị 0 từ SDK được đếm riêng trong `zeroReports`. Cửa sổ không có mẫu dương trả `null`. Trạng thái cuối lượt là `SIGNAL` hoặc `NO_SIGNAL` theo cửa sổ cuối. Chỉ số tương đối trên thang 0–100 dùng để hỗ trợ tìm tem, còn các khoảng cách trong bài thử là vị trí đặt tem ước lượng trên bàn. [Tài liệu Locate của Zebra](https://techdocs.zebra.com/dcs/rfid/android/2-0-5-292/tutorials/locate/)

Với tem `DEVONE-L1-07`, chạy lệnh sau từ Mac. Đổi mã lượt khi thay vị trí tem, giữ hướng tem và đầu đọc để so sánh.

```sh
adb -d shell am start -W -n vn.devone.htmart.tc22poc/.ScanActivity \
  --es op locate --es run near --es epc 4445564F4E452D4C312D3037
```

Bắt `adb -d logcat -s HTMartScan` trước khi chạy lệnh. TC22R có thể trả thông tin vị trí với trường EPC rỗng. Với một thao tác tìm đang hoạt động, ứng dụng lấy danh tính mục tiêu từ EPC đã truyền vào SDK. Nếu SDK có trả EPC, ứng dụng chỉ nhận mẫu khớp mục tiêu. Dùng tem 06 làm đối chứng khi tem 07 đã rời vùng đọc.

Ngày 26/11/2026, bản APK cuối đạt bốn ca sau với cấu hình đầu đọc 27 dBm. Sau ca mất tín hiệu, đưa tem 07 trở lại vị trí xa rồi về gần đều tìm lại được tem. [Nhật ký và mẫu theo từng cửa sổ](../tc22r-android-locate-lot-01.json)

| Mục tiêu và bố trí | Mẫu dương | Khoảng điểm dương | Điểm cuối | Trạng thái |
| --- | ---: | ---: | ---: | --- |
| Tem 07, khoảng 5–10 cm | 114 | 50–72 | 69 | `SIGNAL` |
| Tem 07, khoảng 80–100 cm | 150 | 34–42 | 35 | `SIGNAL` |
| Tem 07 ngoài vùng đọc, tem 06 vẫn ở gần | 0 | — | — | `NO_SIGNAL`, SDK báo 14 mẫu bằng 0 |
| Đổi mục tiêu sang tem 06 trong cùng bố trí | 97 | 50–71 | 68 | `SIGNAL` |

## Quét barcode kiểu bàn phím

Ngày 26/11/2026, hai lượt bằng **nút quét bên sườn TC22R** đều điền đúng `DEVONE-L1-07` và tạo đúng một sự kiện phím Enter. Nội dung ô ở thời điểm Enter cũng khớp hoàn toàn. Các lượt bấm cò trên tay cầm chưa kích hoạt quét trên máy này. Sau khi khôi phục Intent, quét lại bằng nút sườn tạo đúng một yêu cầu quét trong SQLite và phiếu nhập có một món là tem 07. [Kết quả và nhật ký trên máy thật](../tc22r-android-keyboard-07.json)

1. Dùng APK debug USB. Bắt `adb -d logcat -s HTMartScan` rồi chạy `tcscan keyboard-setup`. Đợi cấu hình `DW_KEYBOARD` thành công. Lệnh mở ô thử, bật Keystroke Output và hậu tố Enter trong profile `HTMart-TC22R-PoC`, đồng thời tắt Intent Output của profile này. [Cấu hình DataWedge và BDF](https://techdocs.zebra.com/datawedge/15-0/guide/api/setconfig/)
2. Chĩa đầu quét vào barcode tem 07. Nhấn giữ nút quét bên sườn rồi thả khi máy giải mã. Chạy `tcscan keyboard-read`. Kết quả phải có `value` và `firstEnterValue` đều là `DEVONE-L1-07`, cùng `enterCount = 1`. Dùng `tcscan keyboard-arm` để xóa ô và đặt lại bộ đếm trước lượt sau.
3. Chạy `tcscan configure` để khôi phục cấu hình Intent và đóng ô thử. Với phiếu thử và đường USB đang hoạt động, chạy `tcscan barcode-arm`, rồi quét bằng nút sườn. Lệnh này mở thời gian chờ 60 giây cho nút vật lý. Kiểm tra log `BARCODE LABEL-TYPE-CODE128 DEVONE-L1-07`, log `ACK` và đúng một món trên phiếu.

### Quét bằng cò dưới

Zebra xác định cò dưới là `BUTTON_L1`. Cò này kích hoạt đầu quét barcode khi một ứng dụng đang giữ kết nối với đầu đọc RFID. [Phím có thể lập trình trên TC22R](https://docs.zebra.com/us/en/mobile-computers/handheld/tc2-series/tc22r-prg/c-settings/r-tc22r-remapping-keys.html) · [Điều kiện hoạt động của cò quét](https://docs.zebra.com/us/en/mobile-computers/handheld/tc2-series/tc22r-prg/r-tc21-26-technical-specifications/r-tc22r-product-limitations-and-recommendations-.html)

Đã xác minh ngày 26/11/2026. Khi đầu đọc chưa kết nối, ADB thấy nút sườn phát sự kiện nhấn/thả, còn hai lần bóp cò dưới không phát sự kiện. Sau khi 123RFID Mobile kết nối đầu đọc và DWDemo lên tiền cảnh, Mac ghi được mã phím `0x02e8` của cò dưới. DWDemo thêm kết quả Code 128 `DEVONE-L1-07` ở đầu danh sách. Đã đóng 123RFID Mobile sau bài thử. Để dùng cò dưới trong luồng barcode của HTMart, ứng dụng cần giữ phiên kết nối SDK RFID trong suốt thời gian chờ quét.

## Màn hình PoC và tiếng bíp barcode

Ngày 27/11/2026, ảnh TC22R cho thấy màn hình mặc định của bản debug khi mở từ biểu tượng. `ScanActivity` đăng ký nhận Intent từ DataWedge và mở hàng đợi gửi về backend. Mac dùng ADB để mở phiên thử. Ô nhập barcode chỉ xuất hiện trong chế độ thử bàn phím `keyboard-setup`. [Ảnh TC22R](../../test_27_11/6073394068391138594.jpg) · [Mã ScanActivity](src/main/java/vn/devone/htmart/tc22poc/ScanActivity.java)

Trong profile `HTMart-TC22R-PoC`, đầu quét tích hợp được kiểm tra với `Decode Audio Feedback = decode-short`, `Beep Volume Channel = Notification` và `Ignore ZVC Volume Level` tắt. Android báo âm lượng Notification qua loa ở mức `0/7` và Music ở `8/15`. Kênh Notification ở 0 là nguyên nhân khả dĩ của việc không nghe tiếng bíp. Lần này chỉ đọc cấu hình, chưa nghe đối chứng sau khi chỉnh âm lượng. Tiếng bíp của DataWedge xác nhận đã giải mã barcode. Log `ACK` xác nhận backend đã nhận sự kiện. Bài thử ZT411R lưu sự kiện Code 128 `DEVONE-T3-01` đã được backend tiếp nhận. [Cấu hình phản hồi âm thanh Zebra](https://techdocs.zebra.com/datawedge/15-0/guide/input/barcode/) · [Bằng chứng bài thử](../zt411-test3-20261127.json)

## Đọc lại tem của worker ZT411R

Dùng APK debug USB. Nếu backend worker chạy ở cổng mặc định 3030 trên Mac, chuyển cổng 3037 của TC22R tới cổng đó. Lệnh ADB sử dụng profile Intent và mã tác vụ đã có. Dừng 123RFID Mobile trước khi chạy để SDK có thể mở đầu đọc.

```sh
adb -d reverse --no-rebind tcp:3037 tcp:3030
adb -d shell am start -W -n vn.devone.htmart.tc22poc/.ScanActivity --es op configure
adb -d shell am start -W -n vn.devone.htmart.tc22poc/.ScanActivity --es op verify-label --es job "$job_id"
```

Đợi log `VERIFY_ARMED` rồi dùng nút quét bên sườn TC22R trong vòng 60 giây, giữ riêng tem trước máy trong khoảng 3 giây sau khi barcode được đọc. Ứng dụng lấy Code 128 từ DataWedge và chạy một lượt RFID ở 10 dBm, sau đó khôi phục công suất cũ. Một yêu cầu gồm cả hai kết quả được lưu vào hàng đợi Android. Log `VERIFY_READBACK` có mã tác vụ và dữ liệu đọc. Log `ACK` xác nhận HTTP 200. Đọc trạng thái tác vụ từ Mac để biết kết quả đối chiếu. Nếu chỉ thấy sai EPC hoặc có thêm tem bên cạnh, tách lại tem và mở một lượt quét mới.

**Kiểm trên TC22R ngày 03/12.** Với DataWedge 15.0.45, lệnh ghi đè cấu hình trên profile mới chưa tồn tại trả kết quả chưa sẵn sàng. Khi cấu hình đầu đọc phiếu, ứng dụng gửi `CREATE_PROFILE`, đợi phản hồi mang đúng mã yêu cầu rồi dùng `SET_CONFIG` với `OVERWRITE`. Chỉ cho phép bắt đầu quét sau khi đủ bốn xác nhận APP_LIST, BARCODE, INTENT và KEYSTROKE. Đã thu đủ bốn xác nhận cả khi tạo mới và khi cấu hình lại profile trên cùng TC22R. [Nhật ký thiết bị](../zt411-n12-20261203/thiet-bi.log) · [Cấu hình profile theo Zebra](https://techdocs.zebra.com/datawedge/latest/guide/api/setconfig/)

## Kiểm kê U10 bằng TC22R

Dùng APK debug USB, TC22R và tem đã ghi `DEVONE-L1-07`. Không cần in tem. Mở một SQLite thử mới và khởi tạo kho A với tem 07 cùng một cá thể giả định thiếu. Hai tem L1-06 và L1-09 trong danh mục mô phỏng lần lượt là cá thể ngoài tồn và cá thể đang ghi ở kho B. Nếu vào vùng đọc, chúng xuất hiện trong các nhóm đối chiếu tương ứng.

```sh
u10_dir=$(mktemp -d)
export HTMART_POC_DB="$u10_dir/kiem-ke.sqlite"
export HTMART_POC_APPROVER_TOKEN="$(openssl rand -hex 32)"
node poc/tc22r-kiem-ke-thu.mjs
```

Sao lại trường `countId` và `bench` từ dòng kết quả, rồi đặt biến `count_id` và `bench` tương ứng. Mở phiên trên TC22R.

```sh
adb -d reverse --no-rebind tcp:3037 tcp:3037
adb -d shell am start -W -n vn.devone.htmart.tc22poc/.ScanActivity --es op configure
u10_scan() {
  adb -d shell am start -W -n vn.devone.htmart.tc22poc/.ScanActivity --es op "$1" --es count "$count_id"
}
u10_scan inventory-barcode-arm
```

1. Bấm nút quét sườn trên TC22R với tem 07, rồi giữ tem gần máy. Kiểm tra log `BARCODE` và `ACK`. Từ Mac, kiểm tra `GET /inventory-counts/<countId>` có tem 07 trong `matched` và `THIEU-U10` trong `missing`.
2. Gỡ đường chuyển tiếp TCP 3037 và chạy `u10_scan inventory-rfid`. SDK đọc ở 10 dBm rồi khôi phục mức trước đó. Tệp hàng đợi tại `app_scan_queue` phải chứa đường dẫn phiên kiểm kê, mã yêu cầu và danh sách EPC. Có thể dừng và mở lại ứng dụng khi đang ngắt kết nối rồi kiểm tra tệp giữ nguyên.
3. Chạy `node poc/tc22r-mat-phan-hoi.mjs "$bench" inventory` trên Mac. Nối lại bằng `adb -d reverse --no-rebind tcp:3037 tcp:3038`. Proxy bỏ phản hồi thành công đầu tiên. Đợi hai dòng HTTP 200 cùng mã yêu cầu và SHA-256, sau đó đợi ACK trên TC22R. Phiên chỉ tính tem 07 một lần. Hai kho giữ nguyên tồn sau các lượt quét.
4. Gọi `POST /inventory-counts/<countId>/post` với `requestId`, `reason` và `adjustItemIds`. Dùng thử thiếu xác thực trước, rồi cung cấp token tạm của backend thử qua trường `Authorization`. Chọn riêng `THIEU-U10` để kiểm tra một dòng điều chỉnh ở kho A. Gửi lại cùng yêu cầu để đối chiếu sổ, rồi gỡ đường chuyển tiếp USB và dừng hai tiến trình Node.

Ngày 27/11/2026, TC22R quét Code 128 và đọc EPC `4445564F4E452D4C312D3037` của cùng tem 07 vào một phiên. RFID chạy ở 10 dBm, sau đó trở lại 27 dBm. Gói EPC còn nguyên qua lần mở lại ứng dụng khi ngắt USB reverse. Sau khi nối lại, server nhận hai lần HTTP 200 với cùng mã yêu cầu và SHA-256, rồi TC22R nhận ACK và xóa gói. Báo cáo giữ 1 cá thể khớp và 1 cá thể mẫu thiếu. Chốt thiếu xác thực trả 401. Chốt có quyền và gửi lại ghi đúng một bút toán −1 ở A, số dư A=1 và B=1 sau lần mở lại SQLite. Bài này dùng 0 tem mới. [Dữ liệu, hàng đợi và sổ kho](../tc22r-kiem-ke-u10-20261127.json)
