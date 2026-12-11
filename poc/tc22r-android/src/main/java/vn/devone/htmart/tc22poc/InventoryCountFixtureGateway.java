package vn.devone.htmart.tc22poc;

import android.os.Handler;
import android.os.Looper;

import java.util.HashMap;
import java.util.Map;
import java.util.function.BiConsumer;

/**
 * Debug-only interactive fixture gateway for the TC22R RFID Inventory Count UI.
 *
 * Uses the exact project fixture data (KHO-TRUNG / KK-TRUNG, KK-SAI-KHO 403,
 * KK-KHONG-TON-TAI 404, KK-RONG expectedCount=0, KK-CHAM delayed race response)
 * and implements {@link InventoryCountGateway} with the exact {@link Outbox.InventoryCount}
 * shape used by {@link ScanActivity}.
 */
final class InventoryCountFixtureGateway implements InventoryCountGateway {
    static final String WAREHOUSE_ID = "KHO-TRUNG";
    static final String WAREHOUSE_NAME = "Kho Trung";
    static final String DEVICE_ID = "TC22R-TRUNG-01";
    static final String COUNT_MAIN = "KK-TRUNG";
    static final String COUNT_ZERO = "KK-RONG";
    static final String COUNT_POSTED = "KK-CHOT";
    static final String COUNT_POSTED_REJECTED = "KK-CHOT-LOI";
    static final String COUNT_FORBIDDEN = "KK-SAI-KHO";
    static final String COUNT_NOT_FOUND = "KK-KHONG-TON-TAI";
    static final String COUNT_SLOW_A = "KK-CHAM";

    enum ScanBehavior {
        NORMAL,
        EMPTY,
        BUSY
    }

    enum AuthFailureMode {
        NONE,
        PAIRING_EXPIRED,
        LICENSE_EXPIRED,
        SERVER_ERROR
    }

    private static final class FixtureSession {
        final String id;
        String status;
        int expectedCount;
        int observedCount;
        int matchedCount;
        int missingCount;
        int extraCount;
        int unknownBarcodeCount;
        int unknownEpcCount;
        int pendingBatches;
        int rejectedBatches;
        long loadDelayMs;

        FixtureSession(
                String id,
                String status,
                int expectedCount,
                int observedCount,
                int matchedCount,
                int missingCount,
                int extraCount,
                int unknownBarcodeCount,
                int unknownEpcCount,
                int pendingBatches,
                int rejectedBatches,
                long loadDelayMs
        ) {
            this.id = id;
            this.status = status;
            this.expectedCount = expectedCount;
            this.observedCount = observedCount;
            this.matchedCount = matchedCount;
            this.missingCount = missingCount;
            this.extraCount = extraCount;
            this.unknownBarcodeCount = unknownBarcodeCount;
            this.unknownEpcCount = unknownEpcCount;
            this.pendingBatches = pendingBatches;
            this.rejectedBatches = rejectedBatches;
            this.loadDelayMs = loadDelayMs;
        }

        Outbox.InventoryCount toSnapshot() {
            return new Outbox.InventoryCount(
                    id,
                    WAREHOUSE_ID,
                    status,
                    expectedCount,
                    observedCount,
                    matchedCount,
                    missingCount,
                    extraCount,
                    unknownBarcodeCount,
                    unknownEpcCount,
                    new Outbox.Counts(pendingBatches, rejectedBatches)
            );
        }
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Map<String, FixtureSession> sessions = new HashMap<>();
    private boolean paired = true;
    private boolean wifiConnected = true;
    private boolean serverReachable = true;
    private ScanBehavior scanBehavior = ScanBehavior.NORMAL;
    private AuthFailureMode authFailureMode = AuthFailureMode.NONE;

    InventoryCountFixtureGateway() {
        resetFixtures();
    }

    void resetFixtures() {
        mainHandler.removeCallbacksAndMessages(null);
        paired = true;
        wifiConnected = true;
        serverReachable = true;
        scanBehavior = ScanBehavior.NORMAL;
        authFailureMode = AuthFailureMode.NONE;
        sessions.clear();

        // Main open session: KK-TRUNG (expected=12, observed=8, matched=7, missing=5, extra=1, unknownEpc=1, unknownBarcode=0)
        sessions.put(COUNT_MAIN, new FixtureSession(
                COUNT_MAIN, "open", 12, 8, 7, 5, 1, 0, 1, 0, 0, 160L));

        // Open session with expectedCount=0
        sessions.put(COUNT_ZERO, new FixtureSession(
                COUNT_ZERO, "open", 0, 0, 0, 0, 0, 0, 0, 0, 0, 160L));

        // Posted session (post-sync counts: 12 / 10, matched=9, missing=3, extra=1, unknownEpc=1)
        sessions.put(COUNT_POSTED, new FixtureSession(
                COUNT_POSTED, "posted", 12, 10, 9, 3, 1, 0, 1, 0, 0, 160L));

        // Posted session with 1 rejected batch
        sessions.put(COUNT_POSTED_REJECTED, new FixtureSession(
                COUNT_POSTED_REJECTED, "posted", 12, 10, 9, 3, 1, 0, 1, 0, 1, 160L));

        // Slow session A to test stale callback discard when switching to session B (KK-TRUNG)
        sessions.put(COUNT_SLOW_A, new FixtureSession(
                COUNT_SLOW_A, "open", 6, 2, 2, 4, 0, 0, 0, 0, 0, 1800L));
    }

    void setPaired(boolean paired) {
        this.paired = paired;
    }

    void setNetwork(boolean wifiConnected, boolean serverReachable) {
        this.wifiConnected = wifiConnected;
        this.serverReachable = serverReachable;
    }

    void setScanBehavior(ScanBehavior scanBehavior) {
        this.scanBehavior = scanBehavior;
    }

    void setAuthFailureMode(AuthFailureMode authFailureMode) {
        this.authFailureMode = authFailureMode;
    }

    void configureMainSession(
            String status,
            int expectedCount,
            int observedCount,
            int matchedCount,
            int missingCount,
            int extraCount,
            int unknownBarcodeCount,
            int unknownEpcCount,
            int pendingBatches,
            int rejectedBatches
    ) {
        sessions.put(COUNT_MAIN, new FixtureSession(
                COUNT_MAIN, status, expectedCount, observedCount, matchedCount, missingCount,
                extraCount, unknownBarcodeCount, unknownEpcCount, pendingBatches, rejectedBatches, 160L));
    }

    Outbox.InventoryCount snapshotOf(String countId) {
        FixtureSession s = sessions.get(countId);
        return s == null ? null : s.toSnapshot();
    }

    @Override
    public DeviceContext currentDevice() {
        return paired
                ? new DeviceContext(true, WAREHOUSE_ID, WAREHOUSE_NAME, DEVICE_ID)
                : DeviceContext.unpaired();
    }

    @Override
    public boolean isWifiConnected() {
        return wifiConnected;
    }

    @Override
    public void loadInventoryCount(String countId, BiConsumer<Outbox.InventoryCount, Exception> completion) {
        long delayMs = COUNT_SLOW_A.equals(countId) ? 1800L : 180L;
        mainHandler.postDelayed(() -> {
            if (!paired) {
                completion.accept(null, new InventoryCountState.GatewayException(
                        InventoryCountState.ErrorKind.UNPAIRED, null,
                        "Hãy ghép TC22R với kho trước khi mở phiên kiểm kê."));
                return;
            }
            if (!wifiConnected || !serverReachable) {
                completion.accept(null, new InventoryCountState.GatewayException(
                        InventoryCountState.ErrorKind.OFFLINE, null,
                        "Không kết nối được tới máy chủ. Kiểm tra Wi‑Fi rồi thử lại."));
                return;
            }
            if (authFailureMode == AuthFailureMode.PAIRING_EXPIRED) {
                completion.accept(null, new InventoryCountState.GatewayException(
                        InventoryCountState.ErrorKind.PAIRING_EXPIRED, 401,
                        "Phiên ghép thiết bị không còn hiệu lực. Hãy ghép lại thiết bị."));
                return;
            }
            if (authFailureMode == AuthFailureMode.LICENSE_EXPIRED) {
                completion.accept(null, new InventoryCountState.GatewayException(
                        InventoryCountState.ErrorKind.LICENSE_EXPIRED, 403,
                        "Key đã hết hạn. Hãy gia hạn rồi thử lại."));
                return;
            }
            if (authFailureMode == AuthFailureMode.SERVER_ERROR) {
                completion.accept(null, new InventoryCountState.GatewayException(
                        InventoryCountState.ErrorKind.SERVER_ERROR, 503,
                        "Chưa tải được phiên kiểm kê. HTTP 503"));
                return;
            }
            if (COUNT_FORBIDDEN.equals(countId)) {
                completion.accept(null, new InventoryCountState.GatewayException(
                        InventoryCountState.ErrorKind.FORBIDDEN_WAREHOUSE, 403,
                        "Thiết bị không có quyền đọc phiên của kho này."));
                return;
            }
            if (COUNT_NOT_FOUND.equals(countId)) {
                completion.accept(null, new InventoryCountState.GatewayException(
                        InventoryCountState.ErrorKind.NOT_FOUND, 404,
                        "Không tìm thấy phiên kiểm kê."));
                return;
            }

            FixtureSession session = sessions.get(countId);
            if (session == null) {
                completion.accept(null, new InventoryCountState.GatewayException(
                        InventoryCountState.ErrorKind.NOT_FOUND, 404,
                        "Không tìm thấy phiên kiểm kê."));
                return;
            }

            // Simulate background catch-up flush completing when online!
            if (session.pendingBatches > 0) {
                applyCatchUpSync(session);
            }
            completion.accept(session.toSnapshot(), null);
        }, delayMs);
    }

    private static void applyCatchUpSync(FixtureSession session) {
        if ("posted".equals(session.status)) {
            session.rejectedBatches += session.pendingBatches;
            session.pendingBatches = 0;
            return;
        }
        int batches = session.pendingBatches;
        session.pendingBatches = 0;
        if (COUNT_MAIN.equals(session.id) && session.observedCount == 8 && session.expectedCount == 12) {
            // Exact required catch-up fixture: 12 expected, 10 observed, 9 matched, 3 missing, 1 extra, 1 unknownEpc
            session.observedCount = 10;
            session.matchedCount = 9;
            session.missingCount = 3;
            session.extraCount = 1;
            session.unknownEpcCount = 1;
            session.unknownBarcodeCount = 0;
            return;
        }
        if (COUNT_ZERO.equals(session.id)) {
            session.observedCount += batches * 2;
            session.extraCount += batches * 2;
            return;
        }
        int gain = Math.min(session.missingCount, batches * 2);
        session.matchedCount += gain;
        session.observedCount += gain;
        session.missingCount = Math.max(0, session.missingCount - gain);
    }

    @Override
    public void scanInventoryEpcs(String countId, BiConsumer<Outbox.InventoryScan, Exception> completion) {
        long scanDelayMs = scanBehavior == ScanBehavior.BUSY ? 120L : 520L;
        mainHandler.postDelayed(() -> {
            if (!paired) {
                completion.accept(null, new InventoryCountState.GatewayException(
                        InventoryCountState.ErrorKind.UNPAIRED, null,
                        "Hãy ghép TC22R với kho trước khi quét kiểm kê."));
                return;
            }
            if (scanBehavior == ScanBehavior.BUSY) {
                completion.accept(null, new InventoryCountState.GatewayException(
                        InventoryCountState.ErrorKind.READER_BUSY, null,
                        "Đầu đọc đang bận. Hãy dừng lượt quét hiện tại rồi thử lại."));
                return;
            }
            FixtureSession session = sessions.get(countId);
            if (session == null) {
                completion.accept(null, new InventoryCountState.GatewayException(
                        InventoryCountState.ErrorKind.NOT_FOUND, 404, "Không tìm thấy phiên kiểm kê."));
                return;
            }
            int epcCount = scanBehavior == ScanBehavior.EMPTY ? 0 : 2;
            if (epcCount > 0) session.pendingBatches++;
            completion.accept(new Outbox.InventoryScan(epcCount,
                    new Outbox.Counts(session.pendingBatches, session.rejectedBatches)), null);
        }, scanDelayMs);
    }
}
