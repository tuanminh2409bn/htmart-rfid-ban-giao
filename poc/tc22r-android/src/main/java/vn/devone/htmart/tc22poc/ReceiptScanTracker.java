package vn.devone.htmart.tc22poc;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

final class ReceiptScanTracker {
    enum TurnStatus {
        SAVED_PENDING,
        CONFIRMED,
        REJECTED,
        LOCAL_SAVE_FAILED
    }

    static final class TurnRecord {
        final String receiptId;
        final String requestId;
        final TurnStatus status;
        final Integer httpStatus;
        final Integer scanned;
        final Integer expected;
        final String detail;
        final long updatedAtMs;

        TurnRecord(
                String receiptId,
                String requestId,
                TurnStatus status,
                Integer httpStatus,
                Integer scanned,
                Integer expected,
                String detail,
                long updatedAtMs
        ) {
            this.receiptId = receiptId;
            this.requestId = requestId;
            this.status = status;
            this.httpStatus = httpStatus;
            this.scanned = scanned;
            this.expected = expected;
            this.detail = detail;
            this.updatedAtMs = updatedAtMs;
        }

        boolean isFinal() {
            return status == TurnStatus.CONFIRMED || status == TurnStatus.REJECTED;
        }
    }

    record Confirmation(String sku, int scanned, int expected) {}

    static final class ReceiptState {
        final String receiptId;
        private final Map<String, Confirmation> confirmationsBySku = new LinkedHashMap<>();
        Confirmation latestConfirmation;
        int pendingCount;
        int rejectedCount;
        boolean queueLoaded;
        String queueError;
        TurnRecord latestTurn;
        final LinkedHashMap<String, TurnRecord> turnsByRequestId = new LinkedHashMap<>();

        ReceiptState(String receiptId) {
            this.receiptId = receiptId;
        }

        List<TurnRecord> recentTurnsNewestFirst(int limit) {
            List<TurnRecord> all = new ArrayList<>(turnsByRequestId.values());
            List<TurnRecord> out = new ArrayList<>(Math.min(limit, all.size()));
            for (int i = all.size() - 1; i >= 0 && out.size() < limit; i--) {
                out.add(all.get(i));
            }
            return out;
        }
    }

    private static final int MAX_TURNS_PER_RECEIPT = 25;
    private final Map<String, ReceiptState> states = new LinkedHashMap<>();

    ReceiptState getOrCreate(String receiptId) {
        return states.computeIfAbsent(receiptId, ReceiptState::new);
    }

    ReceiptState get(String receiptId) {
        return receiptId == null ? null : states.get(receiptId);
    }

    /**
     * Records local save callback for (receiptId, requestId).
     * Final delivery results always take precedence if delivery arrived before or near save callback.
     */
    TurnRecord recordSaved(String receiptId, String requestId, Throwable failure, long nowMs) {
        ReceiptState state = getOrCreate(receiptId);
        String key = (requestId == null || requestId.isEmpty()) ? ("local-" + nowMs) : requestId;
        TurnRecord existing = state.turnsByRequestId.get(key);
        if (existing != null && existing.isFinal()) {
            return existing;
        }

        TurnRecord next;
        if (failure != null) {
            next = new TurnRecord(
                    receiptId,
                    key,
                    TurnStatus.LOCAL_SAVE_FAILED,
                    null,
                    null,
                    null,
                    OperatorRules.mapSaveFailureVi(failure),
                    nowMs
            );
        } else {
            next = new TurnRecord(
                    receiptId,
                    key,
                    TurnStatus.SAVED_PENDING,
                    null,
                    null,
                    null,
                    "Đã lưu trên máy. Lượt quét sẽ tự gửi khi có mạng.",
                    nowMs
            );
        }

        putTurn(state, key, next);
        if (state.latestTurn == null
                || !key.equals(state.latestTurn.requestId)
                || !state.latestTurn.isFinal()) {
            state.latestTurn = next;
        }
        return next;
    }

    /**
     * Records delivery callback correlated strictly by both receiptId and requestId.
     * Final delivery always overrides a prior SAVED_PENDING entry for the same requestId.
     */
    TurnRecord recordDelivery(ReceiptDelivery delivery, long nowMs) {
        ReceiptState state = getOrCreate(delivery.receiptId());
        String key = delivery.requestId();
        TurnRecord next;

        if (delivery.httpStatus() == 200) {
            String summary = "Đã ghi nhận lượt quét.";
            if (delivery.sku() != null && !delivery.sku().isBlank()
                    && delivery.scanned() != null && delivery.expected() != null) {
                Confirmation current = state.confirmationsBySku.get(delivery.sku());
                // A replayed request can return an older count for the same SKU.
                if (current == null || delivery.scanned() > current.scanned()) {
                    current = new Confirmation(delivery.sku(), delivery.scanned(), delivery.expected());
                    state.confirmationsBySku.put(delivery.sku(), current);
                }
                state.latestConfirmation = current;
                summary = "Máy chủ xác nhận lượt quét cho " + current.sku()
                        + ". Số đã xác nhận cho SKU này: " + current.scanned() + "/" + current.expected() + ".";
            }
            next = new TurnRecord(
                    delivery.receiptId(),
                    key,
                    TurnStatus.CONFIRMED,
                    delivery.httpStatus(),
                    delivery.scanned(),
                    delivery.expected(),
                    summary,
                    nowMs
            );
        } else {
            next = new TurnRecord(
                    delivery.receiptId(),
                    key,
                    TurnStatus.REJECTED,
                    delivery.httpStatus(),
                    null,
                    null,
                    OperatorRules.mapDeliveryRejectionVi(delivery.httpStatus(), delivery.errorCode()),
                    nowMs
            );
        }

        putTurn(state, key, next);
        state.latestTurn = next;
        return next;
    }

    void recordQueueCounts(String receiptId, int pending, int rejected) {
        ReceiptState state = getOrCreate(receiptId);
        state.pendingCount = Math.max(0, pending);
        state.rejectedCount = Math.max(0, rejected);
        state.queueLoaded = true;
        state.queueError = null;
    }

    void recordQueueError(String receiptId, String errorMessage) {
        ReceiptState state = getOrCreate(receiptId);
        state.queueError = errorMessage;
    }

    private static void putTurn(ReceiptState state, String key, TurnRecord record) {
        // Re-insert so the most recently updated turn appears last (newest).
        state.turnsByRequestId.remove(key);
        state.turnsByRequestId.put(key, record);
        while (state.turnsByRequestId.size() > MAX_TURNS_PER_RECEIPT) {
            String oldestKey = state.turnsByRequestId.keySet().iterator().next();
            state.turnsByRequestId.remove(oldestKey);
        }
    }
}
