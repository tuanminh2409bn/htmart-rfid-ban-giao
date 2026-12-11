package vn.devone.htmart.tc22poc;

public record ReceiptDelivery(String receiptId, String requestId, int httpStatus, Integer scanned, Integer expected,
                              String sku, String errorCode) {
    public ReceiptDelivery(String receiptId, String requestId, int httpStatus, Integer scanned, Integer expected, String sku) {
        this(receiptId, requestId, httpStatus, scanned, expected, sku, "");
    }
}
