package vn.devone.htmart.tc22poc;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** One installation owns one server, its device identity and its offline queue. */
final class SiteBinding {
    private static final Pattern DNS = Pattern.compile(
            "(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?");
    private static final String QUEUE = "site_scan_queue";
    private static final String OLD_PREFIX = "app_wifi_scan_queue_";
    private static final Pattern OLD_QUEUE = Pattern.compile("app_wifi_scan_queue_(.+)_device(?:_([0-9]+))?");
    private static final String INVALID = "Nhập địa chỉ HTTPS gồm tên DNS và cổng nếu cần, ví dụ https://kho.example.com.";
    record Site(String origin, String queue) {}

    static String normalize(String input) {
        URI uri;
        try {
            uri = URI.create(input.trim());
        } catch (IllegalArgumentException ex) {
            throw new IllegalArgumentException(INVALID);
        }
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        String authority = uri.getRawAuthority();
        int port = uri.getPort();
        if (!"https".equalsIgnoreCase(uri.getScheme()) || !DNS.matcher(host).matches()
                || uri.getRawUserInfo() != null || authority.endsWith(":")
                || !(uri.getRawPath().isEmpty() || uri.getRawPath().equals("/"))
                || uri.getRawQuery() != null || uri.getRawFragment() != null
                || (port != -1 && (port < 1 || port > 65535))) {
            throw new IllegalArgumentException(INVALID);
        }
        return "https://" + host + (port == -1 || port == 443 ? "" : ":" + port);
    }

    private final File data;
    private final File record;
    private final File files;

    SiteBinding(File data, File noBackup, File files) {
        this.data = data;
        this.record = new File(noBackup, "tc22r-site");
        this.files = files;
    }

    Site load(String preset) throws IOException {
        File[] old = data.listFiles((dir, name) -> name.startsWith(OLD_PREFIX));
        if (old == null || old.length > 1) throw new IOException("Không xác định được hàng đợi của máy chủ cũ.");
        Site legacy = null;
        if (old.length == 1) {
            String name = old[0].getName();
            Matcher m = OLD_QUEUE.matcher(name);
            if (!old[0].isDirectory() || !m.matches()) throw new IOException("Tên hàng đợi cũ không hợp lệ.");
            String origin = "https://" + m.group(1).replace('_', '.') + ":" + (m.group(2) == null ? "3443" : m.group(2));
            legacy = new Site(normalize(origin), name.substring("app_".length()));
        }

        String recorded = record.exists() ? new String(Files.readAllBytes(record.toPath()), StandardCharsets.US_ASCII) : null;
        String saved = recorded == null ? null : normalize(recorded);
        if (legacy != null && saved != null && !legacy.origin().equals(saved)) {
            throw new IOException("Địa chỉ đã lưu khác với máy chủ của hàng đợi cũ.");
        }
        if (legacy != null && new File(data, "app_" + QUEUE).exists()) {
            throw new IOException("Có hai hàng đợi trên thiết bị. Cần đối chiếu trước khi tiếp tục.");
        }
        if (saved != null) {
            return new Site(saved, legacy == null ? QUEUE : legacy.queue());
        }
        if (new File(data, "app_" + QUEUE).exists()
                || (legacy == null && new File(files, "tc22r-active-identity.json").exists())) {
            throw new IOException("Thiếu địa chỉ gốc của dữ liệu đang có trên thiết bị.");
        }
        if (legacy != null) {
            save(legacy.origin());
            return legacy;
        }
        if (preset.isEmpty()) return null;
        String origin = normalize(preset);
        save(origin);
        return new Site(origin, QUEUE);
    }

    Site bind(String input) throws IOException {
        String origin = normalize(input);
        Site current = load("");
        if (current != null && !current.origin().equals(origin)) {
            throw new IOException("Thiết bị đã được cấu hình cho một máy chủ khác.");
        }
        if (current == null) save(origin);
        return current == null ? new Site(origin, QUEUE) : current;
    }

    private void save(String origin) throws IOException {
        File temp = File.createTempFile("tc22r-site-", ".tmp", record.getParentFile());
        try {
            try (FileOutputStream out = new FileOutputStream(temp)) {
                out.write(origin.getBytes(StandardCharsets.US_ASCII));
                out.getFD().sync();
            }
            Files.move(temp.toPath(), record.toPath(), StandardCopyOption.ATOMIC_MOVE);
        } finally {
            Files.deleteIfExists(temp.toPath());
        }
    }
}
