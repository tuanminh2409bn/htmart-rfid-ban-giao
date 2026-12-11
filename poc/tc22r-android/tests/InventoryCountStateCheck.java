package vn.devone.htmart.tc22poc;

import java.io.IOException;
import java.net.ConnectException;

public final class InventoryCountStateCheck {
    private static int checks;

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
        checks++;
    }

    private static Outbox.InventoryCount sample(
            String id, String status, int expected, int observed, int matched, int missing,
            int extra, int unknownBarcode, int unknownEpc, int pending, int rejected
    ) {
        return new Outbox.InventoryCount(
                id, "KHO-TRUNG", status, expected, observed, matched, missing,
                extra, unknownBarcode, unknownEpc, new Outbox.Counts(pending, rejected));
    }

    public static void main(String[] args) {
        // 1. Validation: 1-64 chars [A-Za-z0-9_-], preserve case & leading zeros
        check(OperatorRules.isValidInventoryCountId("KK-TRUNG"), "Mã KK-TRUNG hợp lệ");
        check(OperatorRules.isValidInventoryCountId("000123_aZ-9"), "Giữ nguyên số 0 đầu và hoa/thường");
        check(OperatorRules.isValidInventoryCountId("A".repeat(64)), "64 ký tự hợp lệ");
        check(!OperatorRules.isValidInventoryCountId(""), "Rỗng bị từ chối");
        check(!OperatorRules.isValidInventoryCountId("KK TRUNG"), "Khoảng trắng bị từ chối");
        check(!OperatorRules.isValidInventoryCountId("KK-TRÙNG"), "Dấu tiếng Việt bị từ chối");
        check(!OperatorRules.isValidInventoryCountId("A".repeat(65)), "65 ký tự bị từ chối");

        InventoryCountState state = new InventoryCountState();

        // 2. Open KK-TRUNG with confirmed server results (12/8)
        int seq1 = state.beginLoad("KK-TRUNG", false);
        check(state.isLoadingSession(), "Đang khóa thao tác khi mở phiên");
        boolean applied1 = state.completeLoadSuccess(
                "KK-TRUNG", seq1,
                sample("KK-TRUNG", "open", 12, 8, 7, 5, 1, 0, 1, 0, 0), 1000L);
        check(applied1 && "KK-TRUNG".equals(state.activeCountId()), "Mở KK-TRUNG thành công");
        check(state.activeSession().lastConfirmed.observedCount() == 8, "Số xác nhận ban đầu là 8");
        check(state.activeSession().effectivePendingBatches() == 0, "Lô chờ ban đầu là 0");

        // 3. Offline scan: saves batch locally (pending=1), observedCount MUST stay 8
        int scan1 = state.beginScan();
        check(scan1 > 0 && state.isScanningRfid(), "Bắt đầu đọc RFID");
        check(state.beginScan() == -1, "Khóa bấm quét lặp khi đang đọc");
        boolean scanApplied = state.completeScanResult("KK-TRUNG", scan1,
                new Outbox.InventoryScan(2, new Outbox.Counts(1, 0)), null, false);
        check(scanApplied && !state.isScanningRfid(), "Hoàn tất lưu lô ngoại tuyến");
        check(state.activeFeedbackKind() == InventoryCountState.FeedbackKind.SCAN_SAVED_OFFLINE,
                "Phản hồi đã lưu lượt quét ngoại tuyến");
        check(state.activeSession().lastConfirmed.observedCount() == 8,
                "Không tự tăng số đã xác nhận khi mới lưu trên máy");
        check(state.activeSession().effectivePendingBatches() == 1, "Tăng lô chờ gửi lên 1");

        // Post-scan offline reload failure preserves confirmed=8, pending=1, and SCAN_SAVED_OFFLINE feedback
        int reloadOff = state.beginLoad("KK-TRUNG", true);
        state.completeLoadFailure("KK-TRUNG", reloadOff, new ConnectException("offline"));
        check(state.activeSession().lastConfirmed.observedCount() == 8, "Giữ nguyên 8 khi tải lại mất mạng");
        check(state.activeSession().effectivePendingBatches() == 1, "Giữ nguyên 1 lô chờ khi mất mạng");
        check(state.activeFeedbackKind() == InventoryCountState.FeedbackKind.SCAN_SAVED_OFFLINE,
                "Giữ phản hồi đã lưu lượt quét ngay sau khi quét mất mạng");

        // 4. Catch-up sync reload updates confirmed to 10 and clears pending
        int reloadSync = state.beginLoad("KK-TRUNG", true);
        state.completeLoadSuccess(
                "KK-TRUNG", reloadSync,
                sample("KK-TRUNG", "open", 12, 10, 9, 3, 1, 0, 1, 0, 0), 2000L);
        check(state.activeSession().lastConfirmed.observedCount() == 10, "Cập nhật 10 sau khi gửi bù");
        check(state.activeSession().effectivePendingBatches() == 0, "Hết lô chờ gửi sau gửi bù");
        check(state.activeFeedbackKind() == InventoryCountState.FeedbackKind.SYNCED, "Báo đã đồng bộ");

        // 5. Empty read & busy error keep confirmed counts intact
        int scanEmpty = state.beginScan();
        state.completeScanResult("KK-TRUNG", scanEmpty, new Outbox.InventoryScan(0, new Outbox.Counts(0, 0)), null, true);
        check(state.activeFeedbackKind() == InventoryCountState.FeedbackKind.SCAN_EMPTY, "Phản hồi không thấy tem");
        check(state.activeSession().lastConfirmed.observedCount() == 10, "Giữ nguyên 10 khi vùng đọc rỗng");
        check(state.activeSession().effectivePendingBatches() == 0, "Không tạo lô khi 0 EPC");

        int scanBusy = state.beginScan();
        state.completeScanResult("KK-TRUNG", scanBusy, null,
                new IOException("Đầu đọc đang bận. Hãy dừng lượt quét hiện tại rồi thử lại."), true);
        check(state.activeFeedbackKind() == InventoryCountState.FeedbackKind.SCAN_BUSY, "Phản hồi đầu đọc bận");
        check(state.activeSession().lastConfirmed.observedCount() == 10, "Giữ nguyên 10 khi đầu đọc bận");

        // 6. Session A -> B switch: preserve A's local pending batches & ignore stale A response
        int scanA = state.beginScan();
        state.completeScanResult("KK-TRUNG", scanA, new Outbox.InventoryScan(2, new Outbox.Counts(1, 0)), null, false);
        check(state.sessionMemory("KK-TRUNG").effectivePendingBatches() == 1, "KK-TRUNG có 1 lô chờ");
        int slowLoadA = state.beginLoad("KK-CHAM", false);
        state.switchSession();
        check(state.sessionMemory("KK-TRUNG").effectivePendingBatches() == 1,
                "Đổi phiên vẫn giữ lô đã lưu của phiên trước");
        int fastLoadB = state.beginLoad("KK-RONG", false);
        boolean appliedB = state.completeLoadSuccess(
                "KK-RONG", fastLoadB,
                sample("KK-RONG", "open", 0, 0, 0, 0, 0, 0, 0, 0, 0), 3000L);
        check(appliedB && "KK-RONG".equals(state.activeCountId()), "Mở phiên B (KK-RONG, sổ 0)");
        check(state.beginScan() > 0, "Phiên sổ bằng 0 vẫn cho quét");

        // Stale response from slowLoadA arrives late -> MUST be ignored
        boolean staleApplied = state.completeLoadSuccess(
                "KK-CHAM", slowLoadA,
                sample("KK-CHAM", "open", 6, 2, 2, 4, 0, 0, 0, 0, 0), 4000L);
        check(!staleApplied && "KK-RONG".equals(state.activeCountId()),
                "Phản hồi đến muộn từ phiên A phải bị bỏ qua, màn vẫn giữ phiên B");

        // 7. Posted session is read-only; rejected batch triggers specific feedback
        state.switchSession();
        int seqPosted = state.beginLoad("KK-CHOT", false);
        state.completeLoadSuccess(
                "KK-CHOT", seqPosted,
                sample("KK-CHOT", "posted", 12, 10, 9, 3, 1, 0, 1, 0, 1), 5000L);
        check(state.beginScan() == -1, "Phiên đã chốt không cho bấm quét");
        check(state.activeFeedbackKind() == InventoryCountState.FeedbackKind.POSTED_REJECTED_BATCH,
                "Phiên đã chốt có lô bị từ chối báo đúng trạng thái");

        // 8. 403 / 404 on open form never expose session data; 401/expired on active preserve data
        state.switchSession();
        int seq403 = state.beginLoad("KK-SAI-KHO", false);
        state.completeLoadFailure("KK-SAI-KHO", seq403,
                new IOException("Thiết bị không có quyền đọc phiên của kho này."));
        check(!state.hasActiveSession()
                && state.formErrorKind() == InventoryCountState.ErrorKind.FORBIDDEN_WAREHOUSE,
                "403 không hiển thị dữ liệu phiên");

        int seq404 = state.beginLoad("KK-KHONG-TON-TAI", false);
        state.completeLoadFailure("KK-KHONG-TON-TAI", seq404,
                new IOException("Không tìm thấy phiên kiểm kê."));
        check(!state.hasActiveSession()
                && state.formErrorKind() == InventoryCountState.ErrorKind.NOT_FOUND,
                "404 giữ màn mở phiên cho sửa mã");

        check(InventoryCountState.classifyError(new IOException("Phiên ghép thiết bị không còn hiệu lực. Hãy ghép lại thiết bị."))
                == InventoryCountState.ErrorKind.PAIRING_EXPIRED, "Phân loại lỗi 401 phiên ghép hết hiệu lực");
        check(InventoryCountState.classifyError(new IOException("Key đã hết hạn. Hãy gia hạn rồi thử lại."))
                == InventoryCountState.ErrorKind.LICENSE_EXPIRED, "Phân loại lỗi Key hết hạn");

        int opening = state.beginLoad("KK-TRUNG", false);
        var openCount = sample("KK-TRUNG", "open", 12, 8, 7, 5, 1, 0, 1, 1, 0);
        state.completeLoadSuccess("KK-TRUNG", opening, openCount, 6000L);
        int expired = state.beginLoad("KK-TRUNG", true);
        state.completeLoadFailure("KK-TRUNG", expired,
                new InventoryCountState.GatewayException(InventoryCountState.ErrorKind.LICENSE_EXPIRED, 403, ""));
        check(state.beginScan() == -1, "Key hết hạn phải khóa quét mới");
        check(state.activeSession().effectivePendingBatches() == 1, "Key hết hạn giữ lô chờ");
        int retryOffline = state.beginLoad("KK-TRUNG", true);
        state.completeLoadFailure("KK-TRUNG", retryOffline, new ConnectException("offline"));
        check(state.beginScan() == -1, "Mất mạng sau khi hết Key phải giữ khóa quét");
        int renewed = state.beginLoad("KK-TRUNG", true);
        state.completeLoadSuccess("KK-TRUNG", renewed, openCount, 7000L);
        int reloading = state.beginLoad("KK-TRUNG", true);
        check(state.beginScan() == -1, "Tránh đọc hàng đợi đồng thời với lưu lô mới");
        state.completeLoadSuccess("KK-TRUNG", reloading, openCount, 7500L);
        int renewedScan = state.beginScan();
        check(renewedScan > 0, "Tải thành công sau gia hạn mở lại quyền quét");
        state.resetAll();
        state.completeScanResult("KK-TRUNG", renewedScan, new Outbox.InventoryScan(2, new Outbox.Counts(1, 0)), null, true);
        check(state.sessionMemory("KK-TRUNG") == null, "Lượt cũ không được ghi vào phạm vi ghép mới");

        int reopened = state.beginLoad("KK-TRUNG", false);
        state.completeLoadSuccess("KK-TRUNG", reopened, openCount, 8000L);
        int multiBatch = state.beginScan();
        state.completeScanResult("KK-TRUNG", multiBatch, new Outbox.InventoryScan(2, new Outbox.Counts(3, 0)), null, true);
        check(state.activeSession().effectivePendingBatches() == 3, "Hiện số lô trên đĩa thay vì đếm số lần bấm quét");
        int pending = state.beginLoad("KK-TRUNG", true);
        state.completeLoadSuccess("KK-TRUNG", pending, openCount, 8500L);
        check(state.activeFeedbackKind() == InventoryCountState.FeedbackKind.SCAN_SAVED_ONLINE,
                "Tải kết quả khi còn lô chờ không xác nhận lượt quét đã lên máy chủ");
        int revoked = state.beginLoad("KK-TRUNG", true);
        state.completeLoadFailure("KK-TRUNG", revoked,
                new InventoryCountState.GatewayException(InventoryCountState.ErrorKind.FORBIDDEN_WAREHOUSE, 403, ""));
        check(!state.hasActiveSession() && state.sessionMemory("KK-TRUNG") == null,
                "Dừng hiển thị kết quả khi thiết bị mất quyền xem phiên");
        int next = state.beginLoad("KK-MOI", false);
        state.completeLoadSuccess("KK-MOI", next, sample("KK-MOI", "open", 0, 0, 0, 0, 0, 0, 0, 0, 0), 9000L);
        check(state.activeFeedbackKind() == InventoryCountState.FeedbackKind.NONE,
                "Phiên mới không dùng thông báo quét của phiên vừa mất quyền");

        System.out.println(checks + " phép kiểm trạng thái Kiểm kê RFID đạt.");
    }
}
