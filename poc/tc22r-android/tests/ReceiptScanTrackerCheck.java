package vn.devone.htmart.tc22poc;

public final class ReceiptScanTrackerCheck {
    public static void main(String[] args) {
        ReceiptScanTracker tracker = new ReceiptScanTracker();
        tracker.recordSaved("PN-A", "cu", null, 1);
        tracker.recordDelivery(new ReceiptDelivery("PN-A", "moi", 200, 2, 3, "SKU-A"), 2);
        tracker.recordDelivery(new ReceiptDelivery("PN-A", "khac-sku", 200, 1, 2, "SKU-B"), 3);
        checkConfirmation(tracker, "PN-A", "SKU-B", 1, 2);

        tracker.recordDelivery(new ReceiptDelivery("PN-A", "cu", 200, 1, 3, "SKU-A"), 4);
        tracker.recordSaved("PN-A", "cu", null, 5);
        checkConfirmation(tracker, "PN-A", "SKU-A", 2, 3);
        if (tracker.get("PN-A").latestTurn.status != ReceiptScanTracker.TurnStatus.CONFIRMED) {
            throw new AssertionError("ACK cũ vẫn xác nhận lượt tương ứng");
        }

        tracker.recordDelivery(new ReceiptDelivery("PN-B", "moi", 200, 1, 1, "SKU-A"), 6);
        tracker.recordDelivery(new ReceiptDelivery("PN-A", "tu-choi", 403, null, null, null), 7);
        checkConfirmation(tracker, "PN-A", "SKU-A", 2, 3);
        checkConfirmation(tracker, "PN-B", "SKU-A", 1, 1);
        System.out.println("ACK đúng theo SKU và phiếu, kể cả ACK cũ và lượt bị từ chối.");
    }

    private static void checkConfirmation(ReceiptScanTracker tracker, String receipt, String sku, int scanned, int expected) {
        var wanted = new ReceiptScanTracker.Confirmation(sku, scanned, expected);
        var actual = tracker.get(receipt).latestConfirmation;
        if (!wanted.equals(actual)) {
            throw new AssertionError("Phiếu " + receipt + " cần " + wanted + ", thực tế " + actual);
        }
    }
}
