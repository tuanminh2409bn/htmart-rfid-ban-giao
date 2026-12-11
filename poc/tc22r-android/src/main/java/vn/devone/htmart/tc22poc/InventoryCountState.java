package vn.devone.htmart.tc22poc;

import java.io.EOFException;
import java.io.IOException;
import java.net.NoRouteToHostException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;

/**
 * Pure Java state machine for the TC22R RFID Inventory Count flow.
 *
 * Guarantees:
 * - Exact countId validation (1–64 chars, preserves case and leading zeros).
 * - Stale callback rejection when switching sessions or issuing overlapping loads/scans.
 * - Preserves per-session confirmed snapshot and locally saved batch counts when switching
 *   sessions or operating offline.
 * - Never optimistically increments server-confirmed observedCount on local scan save.
 */
final class InventoryCountState {

    enum ErrorKind {
        NONE,
        UNPAIRED,
        NOT_FOUND,
        FORBIDDEN_WAREHOUSE,
        PAIRING_EXPIRED,
        LICENSE_EXPIRED,
        PERMISSION_GENERIC,
        OFFLINE,
        SERVER_ERROR,
        READER_BUSY,
        RFID_ERROR
    }

    enum FeedbackKind {
        NONE,
        LOADING,
        SCANNING,
        SCAN_SAVED_ONLINE,
        SCAN_SAVED_OFFLINE,
        SCAN_EMPTY,
        SCAN_BUSY,
        SCAN_ERROR,
        SYNCED,
        OFFLINE_CACHED,
        POSTED_READONLY,
        POSTED_REJECTED_BATCH,
        REJECTED_BATCH_OPEN,
        PAIRING_EXPIRED,
        LICENSE_EXPIRED,
        PERMISSION_GENERIC,
        SERVER_ERROR
    }

    static final class GatewayException extends IOException {
        final ErrorKind kind;
        final Integer httpStatus;

        GatewayException(ErrorKind kind, Integer httpStatus, String message) {
            super(message);
            this.kind = kind;
            this.httpStatus = httpStatus;
        }
    }

    static final class SessionMemory {
        final String countId;
        Outbox.InventoryCount lastConfirmed;
        long lastConfirmedAtMs;
        Outbox.Counts queue;

        SessionMemory(String countId) {
            this.countId = countId;
        }

        int effectivePendingBatches() {
            return queue == null ? 0 : queue.pending();
        }

        int effectiveRejectedBatches() {
            return queue == null ? 0 : queue.rejected();
        }

        boolean isPosted() {
            return lastConfirmed != null && "posted".equalsIgnoreCase(lastConfirmed.status());
        }

        boolean isOpen() {
            return lastConfirmed != null && "open".equalsIgnoreCase(lastConfirmed.status());
        }
    }

    private final Map<String, SessionMemory> sessions = new HashMap<>();
    private String activeCountId = "";
    private String loadingCountId = "";
    private int loadSeq;
    private int scanSeq;
    private boolean loadingSession;
    private boolean reloadingActive;
    private boolean scanningRfid;
    private ErrorKind formErrorKind = ErrorKind.NONE;
    private String formErrorDetail = "";
    private FeedbackKind activeFeedbackKind = FeedbackKind.NONE;
    private String activeFeedbackDetail = "";
    private int lastSavedEpcCount;

    static ErrorKind classifyError(Throwable error) {
        if (error == null) return ErrorKind.SERVER_ERROR;
        if (error instanceof GatewayException typed) return typed.kind;

        Throwable cursor = error;
        while (cursor != null) {
            if (cursor instanceof SocketException
                    || cursor instanceof EOFException
                    || cursor instanceof UnknownHostException
                    || cursor instanceof NoRouteToHostException
                    || cursor instanceof SocketTimeoutException) {
                return ErrorKind.OFFLINE;
            }
            String msg = cursor.getMessage();
            if (msg != null) {
                if (msg.contains("Đầu đọc đang bận")) return ErrorKind.READER_BUSY;
                if (msg.contains("ghép TC22R") || msg.contains("ghép thiết bị với kho")) return ErrorKind.UNPAIRED;
                if (msg.contains("không còn hiệu lực") || msg.contains("ghép lại thiết bị")) return ErrorKind.PAIRING_EXPIRED;
                if (msg.contains("Key đã hết hạn") || msg.contains("gia hạn")) return ErrorKind.LICENSE_EXPIRED;
                if (msg.contains("không có quyền đọc phiên")) return ErrorKind.FORBIDDEN_WAREHOUSE;
                if (msg.contains("Không tìm thấy phiên")) return ErrorKind.NOT_FOUND;
                if (msg.contains("HTTP 401")) return ErrorKind.PAIRING_EXPIRED;
                if (msg.contains("HTTP 403")) return ErrorKind.PERMISSION_GENERIC;
                if (msg.contains("HTTP 404")) return ErrorKind.NOT_FOUND;
                if (msg.contains("HTTP 5")) return ErrorKind.SERVER_ERROR;
                if (msg.contains("Chưa tải được phiên")) return ErrorKind.SERVER_ERROR;
                if (msg.contains("đầu đọc") || msg.contains("TC22R")) return ErrorKind.RFID_ERROR;
            }
            cursor = cursor.getCause();
        }
        return ErrorKind.SERVER_ERROR;
    }

    void resetAll() {
        sessions.clear();
        activeCountId = "";
        loadingCountId = "";
        loadSeq++;
        scanSeq++;
        loadingSession = false;
        reloadingActive = false;
        scanningRfid = false;
        formErrorKind = ErrorKind.NONE;
        formErrorDetail = "";
        activeFeedbackKind = FeedbackKind.NONE;
        activeFeedbackDetail = "";
        lastSavedEpcCount = 0;
    }

    String activeCountId() {
        return activeCountId;
    }

    SessionMemory activeSession() {
        return activeCountId.isEmpty() ? null : sessions.get(activeCountId);
    }

    SessionMemory sessionMemory(String countId) {
        return countId == null || countId.isEmpty() ? null : sessions.get(countId);
    }

    boolean hasActiveSession() {
        SessionMemory mem = activeSession();
        return mem != null && mem.lastConfirmed != null;
    }

    boolean isLoadingSession() {
        return loadingSession;
    }

    boolean isReloadingActive() {
        return reloadingActive;
    }

    boolean isScanningRfid() {
        return scanningRfid;
    }

    ErrorKind formErrorKind() {
        return formErrorKind;
    }

    String formErrorDetail() {
        return formErrorDetail;
    }

    FeedbackKind activeFeedbackKind() {
        return activeFeedbackKind;
    }

    String activeFeedbackDetail() {
        return activeFeedbackDetail;
    }

    int lastSavedEpcCount() {
        return lastSavedEpcCount;
    }

    void clearFormError() {
        formErrorKind = ErrorKind.NONE;
        formErrorDetail = "";
    }

    /**
     * Starts opening a session from the Open Session form, or reloading the active session.
     * Returns the sequence token that MUST be checked when the async callback returns.
     */
    int beginLoad(String countId, boolean isReloadOfActive) {
        int nextSeq = ++loadSeq;
        loadingCountId = countId;
        if (isReloadOfActive) {
            reloadingActive = true;
            loadingSession = false;
        } else {
            loadingSession = true;
            reloadingActive = false;
            formErrorKind = ErrorKind.NONE;
            formErrorDetail = "";
            // Switching away from any previous active session invalidates in-flight scans for it.
            if (!Objects.equals(activeCountId, countId)) {
                scanSeq++;
                scanningRfid = false;
            }
        }
        return nextSeq;
    }

    boolean isCurrentLoad(String countId, int seq) {
        return seq == loadSeq && Objects.equals(loadingCountId, countId);
    }

    /**
     * Applies a load result only if countId and sequence match the latest request.
     * Returns true if applied, false if discarded as stale.
     */
    boolean completeLoadSuccess(String countId, int seq, Outbox.InventoryCount count, long nowMs) {
        if (!isCurrentLoad(countId, seq)) return false;
        loadingSession = false;
        reloadingActive = false;
        formErrorKind = ErrorKind.NONE;
        formErrorDetail = "";

        SessionMemory mem = sessions.computeIfAbsent(countId, SessionMemory::new);
        int previousPending = mem.effectivePendingBatches();
        int previousObserved = mem.lastConfirmed == null ? -1 : mem.lastConfirmed.observedCount();
        mem.lastConfirmed = count;
        mem.lastConfirmedAtMs = nowMs;
        mem.queue = count.queue();
        int queuePending = mem.effectivePendingBatches();
        int queueRejected = mem.effectiveRejectedBatches();
        activeCountId = countId;

        if (mem.isPosted()) {
            activeFeedbackKind = queueRejected > 0
                    ? FeedbackKind.POSTED_REJECTED_BATCH
                    : FeedbackKind.POSTED_READONLY;
            activeFeedbackDetail = "";
        } else if (queueRejected > 0) {
            activeFeedbackKind = FeedbackKind.REJECTED_BATCH_OPEN;
            activeFeedbackDetail = "";
        } else if (previousPending > 0 && queuePending == 0) {
            activeFeedbackKind = FeedbackKind.SYNCED;
            activeFeedbackDetail = "";
        } else if (previousObserved >= 0 && count.observedCount() != previousObserved) {
            activeFeedbackKind = FeedbackKind.SYNCED;
            activeFeedbackDetail = "";
        } else if (activeFeedbackKind == FeedbackKind.OFFLINE_CACHED
                || activeFeedbackKind == FeedbackKind.SERVER_ERROR
                || activeFeedbackKind == FeedbackKind.PAIRING_EXPIRED
                || activeFeedbackKind == FeedbackKind.LICENSE_EXPIRED
                || activeFeedbackKind == FeedbackKind.PERMISSION_GENERIC) {
            activeFeedbackKind = FeedbackKind.NONE;
            activeFeedbackDetail = "";
        } else if (activeFeedbackKind == FeedbackKind.SCAN_SAVED_ONLINE
                || activeFeedbackKind == FeedbackKind.SCAN_SAVED_OFFLINE) {
            activeFeedbackKind = queuePending == 0 ? FeedbackKind.SYNCED : FeedbackKind.SCAN_SAVED_ONLINE;
        }
        return true;
    }

    /**
     * Applies a load failure only if countId and sequence match the latest request.
     * If this session was already opened and confirmed before, keeps lastConfirmed intact.
     */
    boolean completeLoadFailure(String countId, int seq, Throwable error) {
        if (!isCurrentLoad(countId, seq)) return false;
        loadingSession = false;
        reloadingActive = false;

        ErrorKind kind = classifyError(error);
        String msg = error != null && error.getMessage() != null ? error.getMessage() : "";

        SessionMemory active = activeSession();
        boolean keepingActiveView = active != null
                && active.lastConfirmed != null
                && countId.equals(activeCountId);

        boolean sessionUnavailable = kind == ErrorKind.NOT_FOUND || kind == ErrorKind.UNPAIRED
                || kind == ErrorKind.FORBIDDEN_WAREHOUSE || kind == ErrorKind.PERMISSION_GENERIC;
        if (keepingActiveView && !sessionUnavailable) {
            if (kind == ErrorKind.PAIRING_EXPIRED) {
                activeFeedbackKind = FeedbackKind.PAIRING_EXPIRED;
            } else if (kind == ErrorKind.LICENSE_EXPIRED) {
                activeFeedbackKind = FeedbackKind.LICENSE_EXPIRED;
            } else if (activeFeedbackKind == FeedbackKind.PAIRING_EXPIRED
                    || activeFeedbackKind == FeedbackKind.LICENSE_EXPIRED) {
                // Only a successful server response establishes that access was restored.
                return true;
            } else if (kind == ErrorKind.OFFLINE) {
                if (activeFeedbackKind != FeedbackKind.SCAN_SAVED_OFFLINE) {
                    activeFeedbackKind = FeedbackKind.OFFLINE_CACHED;
                }
            } else {
                activeFeedbackKind = FeedbackKind.SERVER_ERROR;
            }
            activeFeedbackDetail = msg;
            return true;
        }

        // Not yet opened (or failed switching to a new session): stay on Open Session form,
        // never display session data from 403/404 or another session.
        if (sessionUnavailable) sessions.remove(countId);
        activeCountId = "";
        activeFeedbackKind = FeedbackKind.NONE;
        activeFeedbackDetail = "";
        lastSavedEpcCount = 0;
        formErrorKind = kind;
        formErrorDetail = msg;
        return true;
    }

    /**
     * Begins an RFID read pass on the active open session.
     * Returns -1 if scanning is disallowed (not open, or already scanning).
     */
    boolean canScan() {
        SessionMemory mem = activeSession();
        return mem != null && mem.isOpen() && !scanningRfid && !reloadingActive
                && activeFeedbackKind != FeedbackKind.PAIRING_EXPIRED
                && activeFeedbackKind != FeedbackKind.LICENSE_EXPIRED
                && activeFeedbackKind != FeedbackKind.PERMISSION_GENERIC;
    }

    int beginScan() {
        if (!canScan()) return -1;
        scanningRfid = true;
        activeFeedbackKind = FeedbackKind.SCANNING;
        activeFeedbackDetail = "";
        return ++scanSeq;
    }

    boolean isCurrentScan(String countId, int seq) {
        return seq == scanSeq && Objects.equals(activeCountId, countId);
    }

    /**
     * Completes an RFID scan pass.
     * Does NOT mutate server-confirmed observedCount; records local saved batch only.
     * Returns true if applied to active session, false if stale.
     */
    boolean completeScanResult(String countId, int seq, Outbox.InventoryScan scan, Throwable error, boolean wifiOnline) {
        if (!isCurrentScan(countId, seq)) return false;

        scanningRfid = false;
        if (error != null || scan == null) {
            ErrorKind kind = classifyError(error);
            if (kind == ErrorKind.READER_BUSY) {
                activeFeedbackKind = FeedbackKind.SCAN_BUSY;
            } else if (kind == ErrorKind.PAIRING_EXPIRED) {
                activeFeedbackKind = FeedbackKind.PAIRING_EXPIRED;
            } else if (kind == ErrorKind.LICENSE_EXPIRED) {
                activeFeedbackKind = FeedbackKind.LICENSE_EXPIRED;
            } else {
                activeFeedbackKind = FeedbackKind.SCAN_ERROR;
            }
            activeFeedbackDetail = error != null && error.getMessage() != null ? error.getMessage() : "";
            return true;
        }
        activeSession().queue = scan.queue();
        if (scan.epcCount() == 0) {
            activeFeedbackKind = FeedbackKind.SCAN_EMPTY;
            activeFeedbackDetail = "";
            return true;
        }
        lastSavedEpcCount = scan.epcCount();
        activeFeedbackKind = wifiOnline ? FeedbackKind.SCAN_SAVED_ONLINE : FeedbackKind.SCAN_SAVED_OFFLINE;
        activeFeedbackDetail = "";
        return true;
    }

    /**
     * Leaves the active session view to open another session.
     * Keeps SessionMemory (including local unsynced batches) for the previous session,
     * and invalidates any in-flight load/scan callbacks targeting the old session.
     */
    void switchSession() {
        loadSeq++;
        scanSeq++;
        loadingSession = false;
        reloadingActive = false;
        scanningRfid = false;
        loadingCountId = "";
        activeCountId = "";
        formErrorKind = ErrorKind.NONE;
        formErrorDetail = "";
        activeFeedbackKind = FeedbackKind.NONE;
        activeFeedbackDetail = "";
    }

    /**
     * Seeds state directly for debug preview scenarios without bypassing state invariants.
     */
    void seedDebugSession(
            Outbox.InventoryCount snapshot,
            long nowMs,
            FeedbackKind feedbackKind,
            String feedbackDetail,
            boolean scanning,
            int savedEpcCount
    ) {
        loadSeq++;
        scanSeq++;
        loadingSession = false;
        reloadingActive = false;
        scanningRfid = scanning;
        formErrorKind = ErrorKind.NONE;
        formErrorDetail = "";
        if (snapshot == null) {
            activeCountId = "";
            activeFeedbackKind = FeedbackKind.NONE;
            activeFeedbackDetail = "";
            return;
        }
        SessionMemory mem = sessions.computeIfAbsent(snapshot.id(), SessionMemory::new);
        mem.lastConfirmed = snapshot;
        mem.lastConfirmedAtMs = nowMs;
        mem.queue = snapshot.queue();
        activeCountId = snapshot.id();
        activeFeedbackKind = feedbackKind;
        activeFeedbackDetail = feedbackDetail == null ? "" : feedbackDetail;
        lastSavedEpcCount = savedEpcCount;
    }

    void seedDebugFormError(ErrorKind kind, String detail) {
        loadSeq++;
        scanSeq++;
        loadingSession = false;
        reloadingActive = false;
        scanningRfid = false;
        activeCountId = "";
        formErrorKind = kind;
        formErrorDetail = detail == null ? "" : detail;
        activeFeedbackKind = FeedbackKind.NONE;
        activeFeedbackDetail = "";
    }
}
