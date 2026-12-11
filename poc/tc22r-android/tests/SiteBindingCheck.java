package vn.devone.htmart.tc22poc;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;

public final class SiteBindingCheck {
    private static final String SITE_A = "https://kho-a.example.invalid";
    private static final String SITE_B = "https://kho-b.example.invalid:8443";
    private static int checks;

    private static SiteBinding storage(Path data) throws IOException {
        return new SiteBinding(data.toFile(), Files.createDirectories(data.resolve("no_backup")).toFile(),
                Files.createDirectories(data.resolve("files")).toFile());
    }

    private static void equal(Object expected, Object actual) {
        if (!Objects.equals(expected, actual)) throw new AssertionError(expected + " != " + actual);
        checks++;
    }

    private interface Attempt { void run() throws IOException; }
    private static void rejected(Attempt attempt) throws IOException {
        try {
            attempt.run();
        } catch (IllegalArgumentException | IOException expected) {
            checks++;
            return;
        }
        throw new AssertionError("Cấu hình phải bị từ chối");
    }

    public static void main(String[] args) throws IOException {
        Path root = Path.of(args[0]);
        for (String invalid : new String[] {"", "http://kho.example", "https://127.0.0.1",
                "https://kho", "https://user@kho.example", "https://kho.example/path",
                "https://kho.example?q=1", "https://kho.example#f", "https://kho.example:0",
                "https://kho.example:65536", "https://kho.example:", "https://[::1]",
                "https://kho.exa_mple", "https://kho.bad-", "https://kho.example/%2e"}) {
            rejected(() -> SiteBinding.normalize(invalid));
        }
        equal(SITE_A, SiteBinding.normalize(" HTTPS://KHO-A.EXAMPLE.INVALID:443/ "));
        equal(SITE_B, SiteBinding.normalize(SITE_B));

        Path fresh = root.resolve("fresh");
        SiteBinding first = storage(fresh);
        equal(null, first.load(""));
        equal(new SiteBinding.Site(SITE_A, "site_scan_queue"), first.bind(SITE_A));
        Path pending = Files.createDirectories(fresh.resolve("app_site_scan_queue")).resolve("synthetic.json");
        Files.writeString(pending, "PN-A");
        equal(first.load(""), storage(fresh).load(SITE_B));
        rejected(() -> storage(fresh).bind(SITE_B));
        equal(SITE_A, storage(fresh).bind(SITE_A).origin());
        equal("PN-A", Files.readString(pending));
        equal(SITE_B, storage(root.resolve("other")).bind(SITE_B).origin());
        Files.delete(fresh.resolve("no_backup/tc22r-site"));
        rejected(() -> storage(fresh).bind(SITE_B));
        equal("PN-A", Files.readString(pending));

        for (String port : new String[]{"", "_443", "_8443"}) {
            Path old = root.resolve("old" + port);
            String dir = "wifi_scan_queue_KHO_a_example_device" + port;
            pending = Files.createDirectories(old.resolve("app_" + dir)).resolve("old.json");
            Files.writeString(pending, "PN-OLD");
            SiteBinding upgraded = storage(old);
            String expected = "https://kho.a.example" + (port.isEmpty() ? ":3443" : port.equals("_443") ? "" : ":8443");
            equal(new SiteBinding.Site(expected, dir), upgraded.load(SITE_B));
            rejected(() -> upgraded.bind(SITE_B));
            equal("PN-OLD", Files.readString(pending));
            Files.writeString(old.resolve("no_backup/tc22r-site"), SITE_B);
            rejected(() -> upgraded.load(""));
        }
        Path conflict = root.resolve("conflict");
        Files.createDirectories(conflict.resolve("app_wifi_scan_queue_a_example_device"));
        Files.createDirectories(conflict.resolve("app_wifi_scan_queue_b_example_device"));
        rejected(() -> storage(conflict).load(""));
        SiteBinding partial = storage(root.resolve("partial"));
        Files.writeString(root.resolve("partial/files/tc22r-active-identity.json"), "{}");
        rejected(() -> partial.bind(SITE_B));
        SiteBinding corrupt = storage(root.resolve("corrupt"));
        Files.writeString(root.resolve("corrupt/no_backup/tc22r-site"), "broken");
        rejected(() -> corrupt.bind(SITE_B));

        System.out.println(checks + " phép kiểm cấu hình máy chủ và nâng cấp đạt.");
    }
}
