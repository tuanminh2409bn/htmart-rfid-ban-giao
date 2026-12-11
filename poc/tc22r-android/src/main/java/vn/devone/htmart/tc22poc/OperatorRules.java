package vn.devone.htmart.tc22poc;

import android.security.keystore.KeyProperties;

import java.io.IOException;
import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.cert.CertificateExpiredException;
import java.security.cert.CertificateNotYetValidException;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.SSLException;
import javax.net.ssl.SSLHandshakeException;

final class OperatorRules {
    static final int MAX_CERTIFICATE_BYTES = 64 * 1024;
    static final int MAX_SLOT_LENGTH = 32;
    static final int MAX_RECEIPT_LENGTH = 64;
    static final int MAX_INVENTORY_COUNT_LENGTH = 64;

    private static final Pattern SLOT_PATTERN = Pattern.compile("^[A-Za-z0-9_-]{1,32}$");
    private static final Pattern RECEIPT_PATTERN = Pattern.compile("^[A-Za-z0-9_-]{1,64}$");
    private static final Pattern INVENTORY_COUNT_PATTERN = Pattern.compile("^[A-Za-z0-9_-]{1,64}$");
    private static final Pattern HTTP_CODE_PATTERN = Pattern.compile("\\bHTTP\\s+(\\d{3})\\b");
    private static final ZoneId VIETNAM_ZONE = ZoneId.of("Asia/Ho_Chi_Minh");
    private static final DateTimeFormatter TIME_VI =
            DateTimeFormatter.ofPattern("HH:mm:ss", Locale.ROOT).withZone(VIETNAM_ZONE);
    private static final DateTimeFormatter DATE_TIME_VI =
            DateTimeFormatter.ofPattern("HH:mm:ss dd/MM/yyyy", Locale.ROOT).withZone(VIETNAM_ZONE);

    private OperatorRules() {}

    static boolean isValidSlot(String slot) {
        return slot != null && SLOT_PATTERN.matcher(slot).matches();
    }

    static boolean isValidReceiptId(String receiptId) {
        return receiptId != null && RECEIPT_PATTERN.matcher(receiptId).matches();
    }

    static boolean isValidInventoryCountId(String countId) {
        return countId != null && INVENTORY_COUNT_PATTERN.matcher(countId).matches();
    }

    static String formatTimeVi(long epochMillis) {
        return TIME_VI.format(Instant.ofEpochMilli(epochMillis));
    }

    static String formatDateTimeVi(long epochMillis) {
        return DATE_TIME_VI.format(Instant.ofEpochMilli(epochMillis));
    }

    static String shortRequestId(String requestId) {
        if (requestId == null || requestId.isEmpty()) return "—";
        if (requestId.length() <= 12) return requestId;
        return requestId.substring(0, 8) + "…" + requestId.substring(requestId.length() - 4);
    }

    static String formatSecurityLevelVi(int securityLevel) {
        if (securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX) {
            return "StrongBox (phần cứng chuyên biệt)";
        }
        if (securityLevel == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT) {
            return "TEE (phần cứng tin cậy)";
        }
        if (securityLevel == KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE) {
            return "Phần cứng bảo mật";
        }
        if (securityLevel == KeyProperties.SECURITY_LEVEL_SOFTWARE) {
            return "Phần mềm";
        }
        return "Mức bảo mật " + securityLevel;
    }

    static String formatSha256Fingerprint(byte[] derBytes) {
        if (derBytes == null || derBytes.length == 0) return "—";
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(derBytes);
            StringBuilder sb = new StringBuilder(digest.length * 3 - 1);
            for (int i = 0; i < digest.length; i++) {
                if (i > 0) sb.append(':');
                sb.append(String.format(Locale.ROOT, "%02X", digest[i] & 0xFF));
            }
            return sb.toString();
        } catch (NoSuchAlgorithmException e) {
            return "—";
        }
    }

    static String mapReadyHttpStatusTitleVi(int status) {
        if (status == 204) return "Đã kết nối với kho";
        if (status == 401) return "Máy chưa được cấp quyền";
        if (status == 409) return "Chờ kích hoạt trên web";
        if (status == 503) return "Hệ thống tạm thời chưa sẵn sàng";
        return "Chưa xác nhận được kết nối";
    }

    static String mapReadyHttpStatusDetailVi(int status) {
        if (status == 204) return "Bạn có thể mở phiếu nhập hoặc đọc lại tem in.";
        if (status == 401) return "Liên hệ quản trị viên để kiểm tra quyền sử dụng của máy này.";
        if (status == 409) return "Quản trị khách hàng bấm Kích hoạt thiết bị trên web để mở quyền quét.";
        if (status == 503) return "Chờ ít phút rồi kiểm tra lại.";
        return "Thử lại. Nếu lỗi tiếp diễn, liên hệ quản trị viên.";
    }

    static Integer extractHttpCode(Throwable error) {
        Throwable cursor = error;
        while (cursor != null) {
            String msg = cursor.getMessage();
            if (msg != null) {
                Matcher matcher = HTTP_CODE_PATTERN.matcher(msg);
                if (matcher.find()) {
                    try {
                        return Integer.parseInt(matcher.group(1));
                    } catch (NumberFormatException ignored) {
                        // Fall through.
                    }
                }
            }
            cursor = cursor.getCause();
        }
        return null;
    }

    static String mapDeviceErrorVi(Throwable error, boolean isActivation) {
        if (error == null) return "Đã xảy ra lỗi không xác định.";

        Integer httpCode = extractHttpCode(error);
        if (httpCode != null) {
            if (httpCode == 401) {
                return isActivation
                        ? "Chứng chỉ mới bị máy chủ từ chối quyền (HTTP 401). Kiểm tra tệp PEM đã chọn và xác nhận quản trị viên đã cấp quyền cho dấu vân tay chứng chỉ mới. Danh tính cũ (nếu có) vẫn được giữ nguyên."
                        : mapReadyHttpStatusDetailVi(401);
            }
            if (httpCode == 503) {
                return isActivation
                        ? "Dịch vụ máy chủ tạm chưa sẵn sàng (HTTP 503) nên chưa thể kích hoạt chứng chỉ mới. Thử lại khi máy chủ ổn định."
                        : mapReadyHttpStatusDetailVi(503);
            }
            return "Máy chủ từ chối kiểm tra chứng chỉ (HTTP " + httpCode + "). Kiểm tra lại tệp PEM và quyền thiết bị.";
        }

        Throwable root = error;
        while (root.getCause() != null) {
            if (root instanceof CertificateExpiredException
                    || root instanceof CertificateNotYetValidException
                    || root instanceof SSLHandshakeException
                    || root instanceof SSLException
                    || root instanceof SocketTimeoutException
                    || root instanceof ConnectException
                    || root instanceof UnknownHostException
                    || root instanceof NoRouteToHostException) {
                break;
            }
            root = root.getCause();
        }

        if (root instanceof CertificateExpiredException) {
            return "Chứng chỉ đã hết hạn sử dụng. Liên hệ quản trị viên cấp lại tệp PEM còn hạn.";
        }
        if (root instanceof CertificateNotYetValidException) {
            return "Chứng chỉ chưa đến thời điểm có hiệu lực. Kiểm tra lại đồng hồ thiết bị hoặc tệp PEM.";
        }
        if (root instanceof SSLHandshakeException) {
            return "Không xác nhận được kết nối an toàn. Kiểm tra ngày giờ trên máy hoặc liên hệ quản trị viên.";
        }
        if (root instanceof SSLException) {
            return "Không kết nối an toàn được với kho. Kiểm tra mạng rồi liên hệ quản trị viên nếu lỗi tiếp diễn.";
        }
        if (root instanceof SocketTimeoutException) {
            return "Hết thời gian chờ phản hồi từ máy chủ. Kiểm tra kết nối Wi‑Fi rồi thử lại.";
        }
        if (root instanceof ConnectException || root instanceof NoRouteToHostException || root instanceof UnknownHostException) {
            return "Không kết nối được tới máy chủ. Kiểm tra Wi‑Fi đang bật và máy chủ đang chạy.";
        }

        String msg = error.getMessage();
        if (msg != null) {
            if (msg.contains("chưa cấu hình mTLS")) {
                return "Bản cài debug USB hiện tại chưa bật xác thực mTLS. Để đăng ký chứng chỉ thiết bị, dùng bản Wi‑Fi mTLS hoặc bản phát hành.";
            }
            if (msg.contains("Cần cấu hình HTTPS")) {
                return "Địa chỉ máy chủ hiện dùng HTTP loopback nên không hỗ trợ kiểm tra mTLS qua HTTPS. Bạn vẫn có thể sang bước Chọn phiếu để quét thử USB.";
            }
            if (msg.contains("vượt 64 KiB") || msg.contains("rỗng")) {
                return "Tệp chứng chỉ rỗng hoặc vượt giới hạn 64 KiB. Hãy chọn lại tệp PEM hợp lệ.";
            }
            if (msg.contains("không khớp khóa")) {
                return "Chứng chỉ trong tệp PEM không khớp với khóa trong Android Keystore của khe đã chọn. Kiểm tra đúng mã khe khóa và đảm bảo chứng chỉ thiết bị đứng đầu chuỗi.";
            }
            if (msg.contains("Mã khóa TC22R không hợp lệ")) {
                return "Mã khe khóa không hợp lệ. Chỉ dùng chữ cái không dấu, số, gạch dưới (_) hoặc gạch ngang (-), tối đa 32 ký tự.";
            }
            if (msg.contains("Cần danh tính thiết bị")) {
                return "Máy chưa được kích hoạt. Nhờ quản trị viên mở Thiết lập thiết bị.";
            }
        }

        if (error instanceof IOException) {
            return "Không thể đọc tệp hoặc mất kết nối mạng tới máy chủ. Kiểm tra Wi‑Fi và thử lại.";
        }
        return "Thao tác chứng chỉ không thành công. Kiểm tra lại tệp PEM, mã khe khóa và kết nối mạng.";
    }

    static String mapDeliveryRejectionVi(int httpStatus) {
        return mapDeliveryRejectionVi(httpStatus, "");
    }

    static String mapDeliveryRejectionVi(int httpStatus, String code) {
        switch (code) {
            case "RECEIPT_WORK_REQUIRED": return "Phiên quét đã hết hạn hoặc không khớp. Tạo mã QR mới cho phiếu trên web.";
            case "UNKNOWN_EPC": return "EPC chưa được gán cho cá thể trong danh mục.";
            case "ITEM_NOT_ON_RECEIPT": return "Tem này thuộc cá thể ngoài phiếu.";
            case "TAG_RETIRED": return "Tem này đã được thay. Hãy quét tem đang hiệu lực.";
            case "TAG_NOT_VERIFIED": return "Tem này đang chờ đọc lại và xác minh.";
        }
        if (httpStatus == 403) {
            return "Chưa có quyền quét phiếu này. Mở phiên bằng mã QR từ web và kiểm tra quyền ở kho của phiếu.";
        }
        if (httpStatus == 404) {
            return "Không tìm thấy phiếu hoặc mã tem. Kiểm tra lại mã phiếu kho.";
        }
        if (httpStatus == 409) {
            return "Phiếu không ở trạng thái cho phép quét hoặc xung đột số lượng. Kiểm tra trạng thái phiếu trên web.";
        }
        if (httpStatus == 422) {
            return "Mã tem không hợp lệ với phiếu hoặc đã vượt số lượng dự kiến.";
        }
        if (httpStatus == 400) {
            return "Dữ liệu lượt quét không hợp lệ.";
        }
        return "Lượt quét bị từ chối. Hãy kiểm tra phiếu trên web.";
    }

    static String mapSaveFailureVi(Throwable failure) {
        if (failure == null) return "Đã lưu vào hàng đợi cục bộ.";
        return "Không lưu được lượt quét vào bộ nhớ cục bộ. Kiểm tra dung lượng trống trên máy và thử quét lại.";
    }
}
