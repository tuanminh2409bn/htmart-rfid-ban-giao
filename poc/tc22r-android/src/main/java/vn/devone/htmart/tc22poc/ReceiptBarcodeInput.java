package vn.devone.htmart.tc22poc;

import java.util.HashSet;
import java.util.Set;

final class ReceiptBarcodeInput {
    private Set<String> continuous;
    private Set<String> hardware;
    private boolean waitingAfterStop;

    void armContinuous() {
        if (continuous == null) {
            hardware = null;
            continuous = new HashSet<>();
        }
    }

    void stop() {
        if (batch() != null) waitingAfterStop = true;
        continuous = null;
        hardware = null;
    }

    void scannerScanning() {
        if (!waitingAfterStop && continuous == null && hardware == null) hardware = new HashSet<>();
    }

    void scannerWaiting() {
        hardware = null;
        waitingAfterStop = false;
    }

    Set<String> batch() { return continuous != null ? continuous : hardware; }
}
