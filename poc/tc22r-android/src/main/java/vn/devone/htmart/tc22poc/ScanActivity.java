package vn.devone.htmart.tc22poc;

import android.app.Activity;
import android.content.*;
import android.os.*;
import android.util.Log;
import android.view.KeyEvent;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.FrameLayout;
import org.json.*;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

public class ScanActivity extends Activity {
    private static final String LOG = "HTMartScan";
    private static final String DW = "com.symbol.datawedge.api.";
    private static final int MAX_CERTIFICATE_BYTES = 64 * 1024;
    private static final int TC22R_LOWER_TRIGGER_SCAN_CODE = 0x02e8;
    private static final int BARCODE_REARM_MS = 180;
    private enum BarcodePurpose { RECEIPT, PRINT_LABEL, INVENTORY_COUNT, PAIRING, RECEIPT_WORK }
    private record BarcodeScan(String id, BarcodePurpose purpose) {}

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final ExecutorService readerIo = Executors.newSingleThreadExecutor();
    private Outbox outbox;
    protected SiteBinding siteStorage;
    protected String siteLoadError;

    protected final String serverOrigin() {
        return outbox == null ? null : outbox.origin;
    }

    private boolean busy;
    private boolean resumed;
    private boolean observing;
    private boolean receiptScannerReady;
    private final ReceiptBarcodeInput receiptBarcodes = new ReceiptBarcodeInput();
    private String receiptInputId;
    private boolean scannerWaiting;
    private boolean continuousRequested;
    private String continuousCommand;
    private boolean continuousBeamOn;
    private boolean triggerReaderRequested;
    private boolean readingRfid;
    private boolean inventoryTriggerEnabled;
    private CountDownLatch inventoryTriggerRelease;
    private int triggerReaderGeneration;
    // Only readerIo touches the SDK connection. Opening it must not delay saving barcodes.
    private TagReader.Connection triggerReader;
    private static final String PROFILE_NAME = switch (BuildConfig.APPLICATION_ID) {
        case "vn.devone.htmart.tc22poc" -> "HTMart-TC22R-PoC";
        case "vn.devone.htmart.tc22qrtest" -> "HTMart-TC22R-QR-Test";
        default -> "HTMart-TC22R";
    };
    private String receiptConfiguration;
    private Intent pendingDebugCommand;
    private BarcodeScan barcodeScan;
    private String printPreparing;
    private boolean printWaitingForConfiguration;
    private BarcodePurpose pendingQr;
    private EditText keyboardField;
    private int keyboardEnterCount;
    private String keyboardEnterText;
    private final Consumer<ReceiptDelivery> deliveryObserver = delivery ->
            main.post(() -> { if (observing) onReceiptDelivery(delivery); });
    private final Consumer<Outbox.PrintDelivery> printObserver = delivery ->
            main.post(() -> { if (observing) onPrintDelivery(delivery); });
    private final Runnable scannerConfigurationTimeout = () -> finishReceiptConfiguration(false);
    private final Runnable continuousStartTimeout = this::failContinuousStart;
    private final Runnable rearmContinuousBarcode = this::startContinuousWhenReady;
    private final Runnable endBarcode = () -> {
        BarcodeScan target = barcodeScan;
        sendDw("SOFT_SCAN_TRIGGER", "STOP_SCANNING");
        barcodeScan = null;
        syncTriggerReader();
        if (target != null && target.purpose() == BarcodePurpose.PRINT_LABEL) onPrintScanState(target.id(), PrintScan.ENDED);
        if (target != null && target.purpose() == BarcodePurpose.PAIRING) onPairingScanEnded();
        if (target != null && target.purpose() == BarcodePurpose.RECEIPT_WORK) onReceiptWorkScanEnded();
        if (BuildConfig.DEBUG) Log.i(LOG, "BARCODE_DISARMED");
    };

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if ((DW + "NOTIFICATION_ACTION").equals(intent.getAction())) {
                Bundle notification = intent.getBundleExtra(DW + "NOTIFICATION");
                if (notification != null && "SCANNER_STATUS".equals(notification.getString("NOTIFICATION_TYPE"))
                        && PROFILE_NAME.equals(notification.getString("PROFILE_NAME"))) {
                    onScannerStatus(notification.getString("STATUS", ""));
                }
                return;
            }
            if ((DW + "RESULT_ACTION").equals(intent.getAction())) {
                String identifier = intent.getStringExtra("COMMAND_IDENTIFIER");
                if (identifier != null && identifier.equals(continuousCommand)) {
                    if (!"SUCCESS".equals(intent.getStringExtra("RESULT"))) {
                        if (BuildConfig.DEBUG) Log.w(LOG, "CONTINUOUS_START " + intent.getBundleExtra("RESULT_INFO"));
                        failContinuousStart();
                    }
                    return;
                }
                if (receiptConfiguration != null && (receiptConfiguration + "-create").equals(identifier)
                        && (DW + "CREATE_PROFILE").equals(intent.getStringExtra("COMMAND"))) {
                    // A previous installation can already own this profile. In both cases
                    // only the full SET_CONFIG module results below can enable scanning.
                    configure(false, receiptConfiguration);
                    return;
                }
                boolean configuringReceipt = receiptConfiguration != null && receiptConfiguration.equals(identifier);
                if (configuringReceipt || "htmart-profile".equals(identifier) || "htmart-keyboard-profile".equals(identifier)) {
                    String prefix = "htmart-keyboard-profile".equals(identifier) ? "DW_KEYBOARD" : "DW";
                    ArrayList<Bundle> results = intent.getParcelableArrayListExtra("RESULT_LIST", Bundle.class);
                    if (results != null) {
                        Set<String> successful = new HashSet<>();
                        for (Bundle result : results) {
                            String module = result.getString("MODULE");
                            String status = result.getString("RESULT");
                            if ("SUCCESS".equals(status)) successful.add(module);
                            if (BuildConfig.DEBUG) Log.i(LOG, prefix + " " + module + " " + status
                                    + " " + result.getString("RESULT_CODE", ""));
                        }
                        if (configuringReceipt) finishReceiptConfiguration(successful.containsAll(
                                List.of("APP_LIST", "BARCODE", "INTENT", "KEYSTROKE")));
                    } else {
                        if (BuildConfig.DEBUG) Log.i(LOG, prefix + " " + intent.getStringExtra("RESULT")
                                + " " + intent.getBundleExtra("RESULT_INFO"));
                        if (configuringReceipt) finishReceiptConfiguration(false);
                    }
                }
                return;
            }
            if (!resumed || !barcodeAction().equals(intent.getAction())) return;
            String code = intent.getStringExtra("com.symbol.datawedge.data_string");
            String type = intent.getStringExtra("com.symbol.datawedge.label_type");
            if (code == null || code.isEmpty() || code.length() > 128) return;
            BarcodeScan target = barcodeScan;
            if (target == null) {
                saveReceiptBarcode(code);
                return;
            }
            barcodeScan = null;
            main.removeCallbacks(endBarcode);
            sendDw("SOFT_SCAN_TRIGGER", "STOP_SCANNING");
            syncTriggerReader();
            if (target.purpose() == BarcodePurpose.PRINT_LABEL) {
                verifyPrintedLabel(target.id(), code, type);
                return;
            }
            if (target.purpose() == BarcodePurpose.PAIRING) {
                onPairingCode(code);
                return;
            }
            if (target.purpose() == BarcodePurpose.RECEIPT_WORK) {
                onReceiptWorkCode(code);
                return;
            }
            runOperation(() -> {
                String requestId = UUID.randomUUID().toString();
                JSONObject body = new JSONObject().put("requestId", requestId);
                if (target.purpose() == BarcodePurpose.INVENTORY_COUNT) {
                    outbox.add(Outbox.inventoryObservationsPath(target.id()), body.put("barcodes", new JSONArray().put(code)));
                } else {
                    outbox.addReceiptScan(target.id(), requestId, "barcode", code);
                }
                if (BuildConfig.DEBUG) Log.i(LOG, "BARCODE " + type + " " + code);
                return requestId;
            }, (requestId, error) -> {
                if (target.purpose() == BarcodePurpose.RECEIPT) onReceiptScanSaved(target.id(), requestId, error);
                if (error != null && BuildConfig.DEBUG) Log.e(LOG, "Không lưu được barcode", error);
            });
        }
    };

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        SiteBinding.Site site = null;
        if (!BuildConfig.DEBUG && BuildConfig.TC22R_QR_PAIRING) {
            site = new SiteBinding.Site(BuildConfig.BENCH_ORIGIN, "qr");
        } else if (!BuildConfig.DEBUG) {
            siteStorage = new SiteBinding(getDataDir(), getNoBackupFilesDir(), getFilesDir());
            try {
                site = siteStorage.load(BuildConfig.BENCH_ORIGIN);
            } catch (IOException | IllegalArgumentException error) {
                siteLoadError = error.getMessage();
                if (siteLoadError == null) siteLoadError = "Không đọc được cấu hình máy chủ.";
                return;
            }
            if (site == null) return;
        }
        outbox = Outbox.open(this, site);
        IntentFilter filter = new IntentFilter(barcodeAction());
        filter.addAction(DW + "RESULT_ACTION");
        filter.addAction(DW + "NOTIFICATION_ACTION");
        filter.addCategory(Intent.CATEGORY_DEFAULT);
        registerReceiver(receiver, filter, "com.symbol.permission.scanning", null, RECEIVER_EXPORTED);
        if (acceptsDebugCommands() && saved == null) pendingDebugCommand = getIntent();
    }
    @Override public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (acceptsDebugCommands()) {
            if (resumed) command(intent);
            else pendingDebugCommand = intent;
        }
    }

    private boolean acceptsDebugCommands() {
        return BuildConfig.DEBUG && getClass() == ScanActivity.class;
    }

    private String barcodeAction() { return getPackageName() + ".BARCODE"; }

    protected record DeviceRegistration(byte[] publicCertificateDer, int securityLevel) {}
    protected record ReceiptQueue(int pending, int rejected) {}
    private enum ReceiptArm { ARMED, INVALID_RECEIPT, SCANNER_NOT_READY, BUSY }
    protected enum PrintScan { PREPARING, ARMED, READING, PENDING, ENDED, BUSY, SCANNER_ERROR, INVALID_BARCODE,
        NO_EPC, MULTIPLE_EPCS, INVALID_EPC, READ_ERROR, QUEUE_ERROR }

    protected final void registerDevice(String slot, BiConsumer<DeviceRegistration, Exception> completion) {
        runOperation(() -> {
            var registration = outbox.registerIdentity(slot);
            return new DeviceRegistration(registration.certificate(), registration.securityLevel());
        }, completion);
    }

    protected final void activateDevice(String slot, byte[] certificates, BiConsumer<Integer, Exception> completion) {
        byte[] copy = certificates != null && certificates.length <= MAX_CERTIFICATE_BYTES ? certificates.clone() : null;
        runOperation(() -> {
            if (copy == null || copy.length == 0) throw new IllegalArgumentException("Chứng chỉ rỗng hoặc vượt 64 KiB");
            return outbox.activateIdentity(slot, copy);
        }, completion);
    }

    protected final void checkDevice(BiConsumer<Integer, Exception> completion) {
        runOperation(outbox::readyStatus, completion);
    }

    protected final ReaderPairing.Binding pairedReader() { return outbox.binding(); }

    protected final void pairReader(String code, BiConsumer<ReaderPairing.Binding, Exception> completion) {
        runOperation(() -> outbox.pair(code), completion);
    }

    protected final boolean startPairingScan() {
        return startQrScan(BarcodePurpose.PAIRING);
    }

    protected final boolean startReceiptWorkScan() {
        return pairedReader() != null && startQrScan(BarcodePurpose.RECEIPT_WORK);
    }

    private boolean startQrScan(BarcodePurpose purpose) {
        if (!resumed || busy || barcodeScan != null || pendingQr != null) return false;
        pendingQr = purpose;
        configureReceiptScanner();
        return true;
    }

    protected final void cancelPairingScan() {
        cancelQrScan(BarcodePurpose.PAIRING);
    }

    protected final void cancelReceiptWorkScan() {
        cancelQrScan(BarcodePurpose.RECEIPT_WORK);
    }

    private void cancelQrScan(BarcodePurpose purpose) {
        if (pendingQr == purpose) pendingQr = null;
        if (barcodeScan != null && barcodeScan.purpose() == purpose) {
            main.removeCallbacks(endBarcode);
            endBarcode.run();
        }
    }

    protected void onPairingCode(String code) {}
    protected void onPairingScannerConfigured(boolean ready) {}
    protected void onPairingScanEnded() {}
    protected void onReceiptWorkCode(String code) {}
    protected void onReceiptWorkScannerConfigured(boolean ready) {}
    protected void onReceiptWorkScanEnded() {}

    protected final void redeemReceiptWork(String code, BiConsumer<Outbox.ReceiptWork, Exception> completion) {
        runOperation(() -> outbox.openReceiptWork(code), completion);
    }

    protected final Outbox.ReceiptWork savedReceiptWork(String receiptId) {
        return outbox.receiptWork(receiptId);
    }

    protected final void readReceiptQueue(String receiptId, BiConsumer<ReceiptQueue, Exception> completion) {
        runOperation(() -> {
            var counts = outbox.countReceipt(receiptId);
            return new ReceiptQueue(counts.pending(), counts.rejected());
        }, completion);
    }

    protected final void loadInventoryCount(String countId, BiConsumer<Outbox.InventoryCount, Exception> completion) {
        ReaderPairing.Binding device = pairedReader();
        runOperation(() -> outbox.readInventoryCount(countId, device), completion);
    }

    protected final void setInventoryTriggerEnabled(boolean enabled) {
        inventoryTriggerEnabled = enabled;
        if (!enabled) stopInventoryTriggerRead();
        syncTriggerReader();
    }

    private void stopInventoryTriggerRead() {
        if (inventoryTriggerRelease != null) inventoryTriggerRelease.countDown();
    }

    protected final void scanInventoryEpcs(String countId, BiConsumer<Outbox.InventoryScan, Exception> completion) {
        scanInventoryEpcs(countId, false, completion);
    }

    protected final void scanInventoryEpcs(String countId, boolean held,
                                           BiConsumer<Outbox.InventoryScan, Exception> completion) {
        if (!resumed || busy || readingRfid || receiptInputId != null || barcodeScan != null
                || (held && !inventoryTriggerEnabled)) {
            completion.accept(null, new InventoryCountState.GatewayException(InventoryCountState.ErrorKind.READER_BUSY,
                    null, "Đầu đọc đang bận. Hãy dừng lượt quét hiện tại rồi thử lại."));
            return;
        }
        ReaderPairing.Binding device = pairedReader();
        if (BuildConfig.TC22R_QR_PAIRING && device == null) {
            completion.accept(null, new IOException("Hãy ghép TC22R trước khi quét kiểm kê."));
            return;
        }
        CountDownLatch release = held ? new CountDownLatch(1) : null;
        inventoryTriggerRelease = release;
        busy = true;
        runOperation(readerIo, () -> {
            Outbox.inventoryObservationsPath(countId);
            Set<String> epcs;
            if (held) {
                if (triggerReader == null) throw new IOException("Chưa kết nối đầu đọc RFID.");
                epcs = triggerReader.readWhileHeld(release);
            } else {
                epcs = triggerReader == null ? TagReader.read(getApplicationContext(), false, 10) : triggerReader.readNearby();
            }
            outbox.addInventoryEpcs(countId, epcs, device);
            return new Outbox.InventoryScan(epcs.size(), outbox.countInventoryBatches(countId, device));
        }, (scan, error) -> {
            inventoryTriggerRelease = null;
            busy = false;
            completion.accept(scan, error);
        });
    }

    protected final void configureReceiptScanner() {
        if (receiptConfiguration != null) return;
        receiptScannerReady = false;
        scannerWaiting = false;
        receiptBarcodes.scannerWaiting();
        receiptConfiguration = "htmart-receipt-" + UUID.randomUUID();
        main.postDelayed(scannerConfigurationTimeout, 5000);
        sendBroadcast(new Intent(DW + "ACTION").setPackage("com.symbol.datawedge")
                .putExtra(DW + "CREATE_PROFILE", PROFILE_NAME).putExtra("SEND_RESULT", "LAST_RESULT")
                .putExtra("COMMAND_IDENTIFIER", receiptConfiguration + "-create"));
    }

    private void finishReceiptConfiguration(boolean ready) {
        main.removeCallbacks(scannerConfigurationTimeout);
        receiptConfiguration = null;
        receiptScannerReady = ready;
        scannerWaiting = false;
        if (pendingQr != null) {
            BarcodePurpose purpose = pendingQr;
            pendingQr = null;
            if (ready && resumed) armBarcode("", purpose, true);
            if (purpose == BarcodePurpose.PAIRING) onPairingScannerConfigured(ready && resumed);
            else onReceiptWorkScannerConfigured(ready && resumed);
        }
        if (BuildConfig.DEBUG) Log.i(LOG, "RECEIPT_SCANNER_READY " + ready);
        onReceiptScannerConfigured(ready);
        if (printWaitingForConfiguration) armPreparedPrintScan(ready);
    }

    private ReceiptArm startSingleDebugReceiptScan(String receiptId, boolean hardwareTrigger) {
        try { Outbox.receiptPath(receiptId); }
        catch (IllegalArgumentException e) { return ReceiptArm.INVALID_RECEIPT; }
        if (!resumed || !receiptScannerReady) return ReceiptArm.SCANNER_NOT_READY;
        if (busy || barcodeScan != null || printPreparing != null) return ReceiptArm.BUSY;
        armBarcode(receiptId, BarcodePurpose.RECEIPT, hardwareTrigger);
        return ReceiptArm.ARMED;
    }

    protected final void listenForReceiptBarcodes(String receiptId) {
        if (Objects.equals(receiptInputId, receiptId)) return;
        if (receiptInputId != null) stopContinuousBarcodes(true);
        receiptInputId = receiptId;
        syncTriggerReader();
    }

    protected final void toggleContinuousBarcodes() {
        if (continuousRequested) {
            stopContinuousBarcodes(true);
            return;
        }
        if (!resumed || !receiptScannerReady || receiptInputId == null || barcodeScan != null || busy) return;
        continuousRequested = true;
        main.postDelayed(continuousStartTimeout, 6000);
        onContinuousBarcodeState(true, false);
        startContinuousWhenReady();
    }

    private void startContinuousWhenReady() {
        if (!continuousRequested || !scannerWaiting || continuousCommand != null) return;
        receiptBarcodes.armContinuous();
        continuousCommand = "htmart-continuous-" + UUID.randomUUID();
        main.removeCallbacks(continuousStartTimeout);
        main.postDelayed(continuousStartTimeout, 6000);
        sendBroadcast(new Intent(DW + "ACTION").setPackage("com.symbol.datawedge")
                .putExtra(DW + "SOFT_SCAN_TRIGGER", "START_SCANNING").putExtra("SEND_RESULT", "LAST_RESULT")
                .putExtra("COMMAND_IDENTIFIER", continuousCommand));
    }

    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        if (continuousRequested && event.getScanCode() == TC22R_LOWER_TRIGGER_SCAN_CODE
                && event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
            stopContinuousBarcodes(true);
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    private void stopContinuousBarcodes(boolean notify) {
        boolean wasContinuous = continuousRequested;
        boolean wasReading = continuousCommand != null || (!scannerWaiting && receiptBarcodes.batch() != null);
        continuousRequested = false;
        receiptBarcodes.stop();
        main.removeCallbacks(rearmContinuousBarcode);
        main.removeCallbacks(continuousStartTimeout);
        continuousCommand = null;
        continuousBeamOn = false;
        if (wasReading) {
            scannerWaiting = false;
            sendDw("SOFT_SCAN_TRIGGER", "STOP_SCANNING");
        }
        if (wasContinuous && notify) onContinuousBarcodeState(false, false);
    }

    private void failContinuousStart() {
        stopContinuousBarcodes(false);
        onContinuousBarcodeState(false, true);
    }

    private void onScannerStatus(String status) {
        if (!resumed) return;
        scannerWaiting = "WAITING".equals(status);
        if (receiptInputId == null) {
            if (scannerWaiting) receiptBarcodes.scannerWaiting();
            return;
        }
        if (BuildConfig.DEBUG) Log.i(LOG, "RECEIPT_SCANNER_STATUS " + status);
        switch (status) {
            case "SCANNING" -> {
                if (continuousCommand != null) {
                    continuousBeamOn = true;
                    main.removeCallbacks(continuousStartTimeout);
                } else receiptBarcodes.scannerScanning();
            }
            case "WAITING" -> {
                receiptBarcodes.scannerWaiting();
                if (continuousBeamOn) {
                    continuousBeamOn = false;
                    continuousCommand = null;
                    // Some TC22R firmware returns to WAITING after every decode, even in Continuous Read.
                    main.postDelayed(rearmContinuousBarcode, BARCODE_REARM_MS);
                } else if (!main.hasCallbacks(rearmContinuousBarcode)) {
                    startContinuousWhenReady();
                }
            }
            case "DISABLED" -> {
                if (continuousCommand != null) {
                    failContinuousStart();
                } else receiptBarcodes.stop();
            }
        }
    }

    private void saveReceiptBarcode(String code) {
        String receiptId = receiptInputId;
        Set<String> batch = receiptBarcodes.batch();
        if (!receiptScannerReady || receiptId == null || batch == null || !batch.add(code)) return;
        runOperation(() -> {
            String requestId = UUID.randomUUID().toString();
            outbox.addReceiptScan(receiptId, requestId, "barcode", code);
            if (BuildConfig.DEBUG) Log.i(LOG, "RECEIPT_BARCODE_QUEUED " + receiptId);
            return requestId;
        }, (requestId, error) -> {
            if (error != null) batch.remove(code);
            onReceiptScanSaved(receiptId, requestId, error);
        });
    }

    private void syncTriggerReader() {
        boolean requested = resumed && (receiptInputId != null || barcodeScan != null || inventoryTriggerEnabled);
        if (requested == triggerReaderRequested) return;
        triggerReaderRequested = requested;
        int generation = ++triggerReaderGeneration;
        if (requested && receiptInputId != null) onReceiptRfidConnecting();
        runOperation(readerIo, () -> {
            closeTriggerReader();
            if (requested) {
                triggerReader = TagReader.connect(getApplicationContext());
                try {
                    triggerReader.listenForRfidTrigger(
                            () -> main.post(() -> readRfidFromTrigger(generation)),
                            () -> main.post(() -> {
                                if (generation == triggerReaderGeneration) stopInventoryTriggerRead();
                            }),
                            () -> main.post(() -> onTriggerReaderDisconnected(generation)));
                } catch (Exception error) {
                    try { closeTriggerReader(); }
                    catch (Exception closeError) { error.addSuppressed(closeError); }
                    throw error;
                }
            }
            return null;
        }, (unused, error) -> {
            if (error != null) {
                Log.w(LOG, "TC22R trigger reader", error);
                if (requested && generation == triggerReaderGeneration && receiptInputId != null) {
                    onReceiptRfidRead(receiptInputId, null, error);
                }
            } else if (requested && generation == triggerReaderGeneration && receiptInputId != null) {
                onReceiptRfidConnected();
            }
        });
    }

    private void closeTriggerReader() throws Exception {
        TagReader.Connection current = triggerReader;
        triggerReader = null;
        if (current != null) current.close();
    }

    private void onTriggerReaderDisconnected(int generation) {
        if (generation != triggerReaderGeneration || !resumed) return;
        stopInventoryTriggerRead();
        triggerReaderRequested = false;
        syncTriggerReader();
    }

    private void readRfidFromTrigger(int generation) {
        if (generation != triggerReaderGeneration || !resumed || readingRfid || busy) return;
        if (inventoryTriggerEnabled) {
            onInventoryRfidTrigger();
            return;
        }
        String receiptId = receiptInputId;
        if (receiptId == null) return;
        readingRfid = true;
        runOperation(readerIo, () -> {
            if (triggerReader == null) throw new IOException("Mất kết nối đầu đọc RFID.");
            return triggerReader.readNearby();
        }, (epcs, error) -> {
            readingRfid = false;
            if (generation == triggerReaderGeneration && receiptId.equals(receiptInputId)) {
                if (BuildConfig.DEBUG && epcs != null) Log.i(LOG, "RECEIPT_RFID_READ " + epcs.size());
                onReceiptRfidRead(receiptId, epcs, error);
                if (epcs != null) {
                    for (String epc : epcs) {
                        String requestId = UUID.randomUUID().toString();
                        runOperation(() -> {
                            outbox.addReceiptScan(receiptId, requestId, "epc", epc);
                            return requestId;
                        }, (saved, failure) -> onReceiptScanSaved(receiptId, requestId, failure));
                    }
                }
            }
        });
    }

    protected void onInventoryRfidTrigger() {}
    protected void onContinuousBarcodeState(boolean active, boolean failed) {}
    protected void onReceiptRfidConnecting() {}
    protected void onReceiptRfidConnected() {}
    protected void onReceiptRfidRead(String receiptId, Set<String> epcs, Exception error) {}
    protected void onReceiptScannerConfigured(boolean ready) {}
    protected void onReceiptScanSaved(String receiptId, String requestId, Exception failure) {}
    protected void onReceiptDelivery(ReceiptDelivery delivery) {
        if (BuildConfig.DEBUG) Log.i(LOG, "RECEIPT_DELIVERY " + delivery);
    }

    protected final boolean printScanWaiting() {
        return printPreparing != null || (barcodeScan != null && barcodeScan.purpose() == BarcodePurpose.PRINT_LABEL);
    }

    protected final void preparePrintScan(String jobId) {
        if (!resumed || busy || barcodeScan != null || printPreparing != null) {
            onPrintScanState(jobId, PrintScan.BUSY);
            return;
        }
        printPreparing = jobId;
        onPrintScanState(jobId, PrintScan.PREPARING);
        runOperation(() -> outbox.hasPendingPrint(jobId), (pending, failure) -> {
            if (!jobId.equals(printPreparing)) return;
            if (failure != null || pending) {
                printPreparing = null;
                onPrintScanState(jobId, failure == null ? PrintScan.PENDING : PrintScan.QUEUE_ERROR);
            } else if (receiptScannerReady) {
                armPreparedPrintScan(true);
            } else {
                printWaitingForConfiguration = true;
                configureReceiptScanner();
            }
        });
    }

    private void armPreparedPrintScan(boolean ready) {
        String jobId = printPreparing;
        printPreparing = null;
        printWaitingForConfiguration = false;
        if (ready) armBarcode(jobId, BarcodePurpose.PRINT_LABEL, true);
        onPrintScanState(jobId, ready ? PrintScan.ARMED : PrintScan.SCANNER_ERROR);
    }

    protected final void cancelPrintScan() {
        if (printPreparing != null) {
            String jobId = printPreparing;
            printPreparing = null;
            printWaitingForConfiguration = false;
            onPrintScanState(jobId, PrintScan.ENDED);
        } else if (printScanWaiting()) {
            main.removeCallbacks(endBarcode);
            endBarcode.run();
        }
    }

    protected void onPrintScanState(String jobId, PrintScan state) {}
    protected void onPrintDelivery(Outbox.PrintDelivery delivery) {}

    private <T> void runOperation(Callable<T> work, BiConsumer<T, Exception> completion) {
        runOperation(io, work, completion);
    }

    private <T> void runOperation(ExecutorService executor, Callable<T> work, BiConsumer<T, Exception> completion) {
        executor.execute(() -> {
            try {
                T result = work.call();
                main.post(() -> { if (!isDestroyed()) completion.accept(result, null); });
            } catch (Exception error) {
                main.post(() -> { if (!isDestroyed()) completion.accept(null, error); });
            }
        });
    }

    private void sendDw(String key, String value) {
        sendBroadcast(new Intent(DW + "ACTION").setPackage("com.symbol.datawedge").putExtra(DW + key, value));
    }

    private static Bundle plugin(String name, String... params) {
        Bundle config = new Bundle();
        config.putString("PLUGIN_NAME", name);
        config.putString("RESET_CONFIG", "false");
        Bundle values = new Bundle();
        for (int i = 0; i < params.length; i += 2) values.putString(params[i], params[i + 1]);
        config.putBundle("PARAM_LIST", values);
        return config;
    }

    private void configure(boolean keyboard, String commandId) {
        Bundle profile = new Bundle();
        profile.putString("PROFILE_NAME", PROFILE_NAME);
        profile.putString("PROFILE_ENABLED", "true");
        profile.putString("CONFIG_MODE", "OVERWRITE");
        Bundle app = new Bundle();
        app.putString("PACKAGE_NAME", getPackageName());
        app.putStringArray("ACTIVITY_LIST", new String[]{BuildConfig.DEBUG ? "*" : getClass().getName()});
        profile.putParcelableArray("APP_LIST", new Bundle[]{app});
        Bundle output = plugin("INTENT", "intent_output_enabled", Boolean.toString(!keyboard), "intent_action", barcodeAction(),
                "intent_category", Intent.CATEGORY_DEFAULT, "intent_delivery", "2");
        Bundle target = new Bundle();
        target.putString("PACKAGE_NAME", getPackageName());
        output.getBundle("PARAM_LIST").putParcelableArrayList("intent_component_info", new ArrayList<>(List.of(target)));
        Bundle input = keyboard
                ? plugin("BARCODE", "scanner_input_enabled", "true", "scanner_selection_by_identifier", "INTERNAL_IMAGER",
                        "barcode_trigger_mode", "1")
                : plugin("BARCODE", "scanner_input_enabled", "true", "scanner_selection_by_identifier", "INTERNAL_IMAGER",
                        "aim_type", "5", "beam_timer", "0", "same_barcode_timeout", "5000",
                        "different_barcode_timeout", "100");
        if (BuildConfig.TC22R_QR_PAIRING) input.getBundle("PARAM_LIST").putString("decoder_qrcode", "true");
        var plugins = new ArrayList<>(List.of(input,
                plugin("KEYSTROKE", "keystroke_output_enabled", Boolean.toString(keyboard)), output));
        if (keyboard) {
            Bundle format = plugin("BDF", "bdf_enabled", "true", "bdf_send_data", "true", "bdf_send_enter", "true");
            format.putString("OUTPUT_PLUGIN_NAME", "KEYSTROKE");
            plugins.add(format);
        }
        profile.putParcelableArrayList("PLUGIN_CONFIG", plugins);
        sendBroadcast(new Intent(DW + "ACTION").setPackage("com.symbol.datawedge")
                .putExtra(DW + "SET_CONFIG", profile).putExtra("SEND_RESULT", "COMPLETE_RESULT")
                .putExtra("COMMAND_IDENTIFIER", commandId));
    }

    private void command(Intent intent) {
        if (!acceptsDebugCommands()) return;
        String op = intent.getStringExtra("op");
        if (op == null) return;
        if (busy || barcodeScan != null) { Log.w(LOG, "BUSY"); return; }
        if (BuildConfig.TC22R_QR_PAIRING && "pair-qr".equals(op)) {
            String code = intent.getStringExtra("pairingCode");
            if (code != null) pairReader(code, (device, error) -> Log.i(LOG, error == null ? "PAIRING_OK" : "PAIRING_FAILED"));
            return;
        }
        if (BuildConfig.TC22R_DEVICE_AUTH &&
                ("device-register".equals(op) || "device-activate".equals(op))) {
            provisionTestIdentity(op, intent.getStringExtra("slot"));
            return;
        }
        if ("configure".equals(op)) {
            if (keyboardField != null) {
                keyboardField = null;
                setContentView(new FrameLayout(this));
            }
            configureReceiptScanner();
            return;
        }
        if ("keyboard-setup".equals(op)) {
            setupKeyboardProbe();
            configure(true, "htmart-keyboard-profile");
            return;
        }
        if (keyboardField != null) {
            if ("keyboard-arm".equals(op)) armKeyboardProbe();
            else if ("keyboard-read".equals(op)) readKeyboardProbe();
            else Log.w(LOG, "Khôi phục cấu hình Intent trước khi chạy lệnh này");
            return;
        }
        if ("locate".equals(op)) {
            locate(intent.getStringExtra("epc"), intent.getStringExtra("run"));
            return;
        }
        if ("network".equals(op)) {
            io.execute(() -> {
                try {
                    outbox.checkWifi();
                    Log.i(LOG, "NETWORK_OK " + serverOrigin());
                } catch (Exception e) {
                    Log.e(LOG, "NETWORK_ERROR", e);
                }
            });
            return;
        }
        if ("receipt-barcode".equals(op) || "receipt-barcode-arm".equals(op) || "receipt-status".equals(op)) {
            String receiptId = intent.getStringExtra("receipt");
            if (!"receipt-status".equals(op)) {
                Log.i(LOG, "RECEIPT_ARM " + startSingleDebugReceiptScan(receiptId, "receipt-barcode-arm".equals(op)));
            } else {
                readReceiptQueue(receiptId, (queue, error) -> {
                    if (error != null) Log.e(LOG, "RECEIPT_QUEUE_ERROR", error);
                    else Log.i(LOG, "RECEIPT_QUEUE " + receiptId + " pending=" + queue.pending() + " rejected=" + queue.rejected());
                });
            }
            return;
        }
        String bench = intent.getStringExtra("bench");
        String run = intent.getStringExtra("run");
        if ("verify-label".equals(op)) {
            String job = intent.getStringExtra("job");
            if (job == null || !job.matches("[A-Za-z0-9_-]{1,64}")) {
                Log.e(LOG, "Sai mã tác vụ in");
                return;
            }
            armBarcode(job, BarcodePurpose.PRINT_LABEL, true);
            Log.i(LOG, "VERIFY_ARMED " + job);
            return;
        }
        if ("inventory-barcode".equals(op) || "inventory-barcode-arm".equals(op) ||
                "inventory-rfid".equals(op) || "inventory-status".equals(op)) {
            String countId = intent.getStringExtra("count");
            if (countId == null || !countId.matches("[A-Za-z0-9_-]{1,64}")) {
                Log.e(LOG, "Sai mã phiên kiểm kê");
                return;
            }
            if ("inventory-rfid".equals(op)) {
                scanInventoryEpcs(countId, (scan, error) -> {
                    if (error != null) Log.e(LOG, "INVENTORY_RFID_ERROR " + countId, error);
                    else if (scan.epcCount() == 0) Log.i(LOG, "INVENTORY_RFID_EMPTY " + countId);
                    else Log.i(LOG, "INVENTORY_RFID " + countId + " epcs=" + scan.epcCount());
                });
            } else if ("inventory-status".equals(op)) {
                loadInventoryCount(countId, (count, error) -> {
                    if (error != null) Log.e(LOG, "INVENTORY_STATUS_ERROR " + countId, error);
                    else Log.i(LOG, "INVENTORY_STATUS " + count);
                });
            } else {
                armBarcode(countId, BarcodePurpose.INVENTORY_COUNT, "inventory-barcode-arm".equals(op));
                Log.i(LOG, "INVENTORY_BARCODE_ARMED " + countId);
            }
            return;
        }
        boolean probe = "probe".equals(op);
        if (!probe && (bench == null || !bench.matches("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"))) {
            Log.e(LOG, "Sai mã phiên thử");
            return;
        }
        boolean hardwareBarcode = "barcode-arm".equals(op);
        if (hardwareBarcode || "barcode".equals(op)) {
            armBarcode("pn-" + bench, BarcodePurpose.RECEIPT, hardwareBarcode);
            Log.i(LOG, hardwareBarcode ? "BARCODE_ARMED HARDWARE" : "BARCODE_ARMED");
            return;
        }
        if (!probe && !("rfid".equals(op) && run != null && run.matches("single|lot|rf(?:24|30)-[1-3]"))) {
            Log.e(LOG, "Lệnh thử không hợp lệ"); return;
        }
        int powerDbm = !probe && run.startsWith("rf") ? Integer.parseInt(run.substring(2, 4)) : 0;
        busy = true;
        readerIo.execute(() -> {
            try {
                Set<String> tags = TagReader.read(getApplicationContext(), probe, powerDbm);
                if (!probe) {
                    JSONArray records = new JSONArray();
                    for (String epc : tags) records.put(new JSONObject().put("runId", run).put("epc", epc));
                    outbox.add("/scan-sessions/tc-" + bench + "/observations",
                            new JSONObject().put("requestId", UUID.randomUUID().toString()).put("deviceId", "TC22R")
                                    .put("runId", run).put("observations", records));
                    Log.i(LOG, "RFID " + run + " " + tags);
                } else Log.i(LOG, "PROBE_OK");
            } catch (Exception e) { Log.e(LOG, "SDK_ERROR " + e.getMessage(), e); }
            finally { main.post(() -> busy = false); }
        });
    }

    private void provisionTestIdentity(String op, String slot) {
        if (slot == null || !slot.matches("[A-Za-z0-9_-]{1,32}")) {
            Log.e(LOG, "Mã khóa TC22R không hợp lệ");
            return;
        }
        io.execute(() -> {
            try {
                File certificate = new File(getFilesDir(), "tc22r-" + slot + ".public.der");
                if ("device-register".equals(op)) {
                    DeviceIdentity.Registration registration = outbox.registerIdentity(slot);
                    Files.write(certificate.toPath(), registration.certificate());
                    Log.i(LOG, "DEVICE_REGISTERED " + slot + " securityLevel=" + registration.securityLevel());
                } else {
                    File issued = new File(getFilesDir(), "tc22r-" + slot + ".issued.pem");
                    try (var input = new FileInputStream(issued)) {
                        byte[] chain = input.readNBytes(MAX_CERTIFICATE_BYTES + 1);
                        if (chain.length == 0 || chain.length > MAX_CERTIFICATE_BYTES) {
                            throw new IllegalArgumentException("Chứng chỉ rỗng hoặc vượt 64 KiB");
                        }
                        int status = outbox.activateIdentity(slot, chain);
                        Log.i(LOG, (status == 204 ? "DEVICE_ACTIVATED " : "DEVICE_PREPARED ") + slot);
                    }
                }
            } catch (Exception e) { Log.e(LOG, "DEVICE_PROVISION_ERROR", e); }
        });
    }

    private void armBarcode(String id, BarcodePurpose purpose, boolean hardware) {
        barcodeScan = new BarcodeScan(id, purpose);
        syncTriggerReader();
        if (!hardware) sendDw("SOFT_SCAN_TRIGGER", "START_SCANNING");
        main.postDelayed(endBarcode, hardware ? 60_000 : 7000);
    }

    private void verifyPrintedLabel(String job, String barcode, String type) {
        if (!"LABEL-TYPE-CODE128".equals(type) || !barcode.matches("[0-9]{12}|DEVONE-[A-Z0-9-]{5}")) {
            Log.w(LOG, "VERIFY_DECODER " + type);
            onPrintScanState(job, PrintScan.INVALID_BARCODE);
            return;
        }
        busy = true;
        onPrintScanState(job, PrintScan.READING);
        runOperation(readerIo, () -> {
            Set<String> epcs;
            try {
                epcs = TagReader.read(getApplicationContext(), false, 10);
            } catch (Exception error) {
                if (BuildConfig.DEBUG) Log.e(LOG, "VERIFY_ERROR " + job, error);
                return PrintScan.READ_ERROR;
            }
            if (epcs.isEmpty()) return PrintScan.NO_EPC;
            if (epcs.size() != 1) return PrintScan.MULTIPLE_EPCS;
            String epc = epcs.iterator().next();
            if (!epc.matches("[A-Fa-f0-9]{24}")) return PrintScan.INVALID_EPC;
            JSONObject body = new JSONObject().put("requestId", UUID.randomUUID().toString())
                    .put("deviceId", "TC22R").put("decoder", "CODE128")
                    .put("barcode", barcode).put("epcs", new JSONArray().put(epc.toUpperCase(Locale.ROOT)));
            outbox.add(Outbox.printPath(job), body);
            if (BuildConfig.DEBUG) Log.i(LOG, "VERIFY_READBACK " + job + " " + body);
            return PrintScan.PENDING;
        }, (state, error) -> {
            busy = false;
            onPrintScanState(job, error == null ? state : PrintScan.QUEUE_ERROR);
        });
    }

    private void setupKeyboardProbe() {
        keyboardField = new EditText(this);
        keyboardField.setSingleLine(true);
        keyboardField.setHint("Ô thử barcode");
        keyboardField.setImeOptions(EditorInfo.IME_ACTION_DONE);
        keyboardField.setOnEditorActionListener((field, action, event) -> {
            boolean enter = event == null ? action == EditorInfo.IME_ACTION_DONE
                    : event.getKeyCode() == KeyEvent.KEYCODE_ENTER;
            if (!enter) return false;
            if (event == null || event.getAction() == KeyEvent.ACTION_DOWN) {
                keyboardEnterCount++;
                if (keyboardEnterCount == 1) keyboardEnterText = field.getText().toString();
                Log.i(LOG, "KEYBOARD_ENTER " + (event == null ? "editor-action" : "key-event"));
            }
            return true;
        });
        FrameLayout container = new FrameLayout(this);
        container.addView(keyboardField, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT));
        setContentView(container);
        armKeyboardProbe();
    }

    private void armKeyboardProbe() {
        keyboardField.setText("");
        keyboardField.requestFocus();
        keyboardEnterCount = 0;
        keyboardEnterText = null;
        Log.i(LOG, "KEYBOARD_ARMED focus=" + keyboardField.hasFocus());
    }

    private void readKeyboardProbe() {
        try {
            Log.i(LOG, "KEYBOARD_RESULT " + new JSONObject().put("value", keyboardField.getText().toString())
                    .put("enterCount", keyboardEnterCount)
                    .put("firstEnterValue", keyboardEnterText == null ? JSONObject.NULL : keyboardEnterText));
        } catch (JSONException e) { Log.e(LOG, "Không ghi được kết quả thử barcode", e); }
    }

    private void locate(String epc, String run) {
        if (epc == null || !epc.matches("(?:[0-9A-Fa-f]{2}){1,62}") ||
                run == null || !run.matches("[a-z0-9-]{1,32}")) {
            Log.e(LOG, "LOCATE_ERROR Cần EPC hex và mã lượt thử");
            return;
        }
        String target = epc.toUpperCase(Locale.ROOT);
        busy = true;
        readerIo.execute(() -> {
            try {
                List<TagReader.LocateWindow> windows = TagReader.locate(getApplicationContext(), target);
                JSONArray records = new JSONArray();
                for (TagReader.LocateWindow window : windows) {
                    records.put(new JSONObject().put("samples", window.samples())
                            .put("zeroReports", window.zeroReports())
                            .put("min", window.min() == null ? JSONObject.NULL : window.min())
                            .put("max", window.max() == null ? JSONObject.NULL : window.max())
                            .put("relative", window.relative() == null ? JSONObject.NULL : window.relative()));
                }
                boolean hasSignal = windows.get(windows.size() - 1).samples() > 0;
                Log.i(LOG, "LOCATE_RESULT " + new JSONObject().put("run", run).put("epc", target)
                        .put("state", hasSignal ? "SIGNAL" : "NO_SIGNAL")
                        .put("windowMs", TagReader.LOCATE_WINDOW_MS).put("windows", records));
            } catch (Exception e) { Log.e(LOG, "LOCATE_ERROR " + run, e); }
            finally { main.post(() -> busy = false); }
        });
    }

    @Override protected void onStart() {
        super.onStart();
        if (outbox == null) return;
        observing = true;
        outbox.observeReceipts(deliveryObserver);
        outbox.observePrints(printObserver);
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        scannerWaiting = false;
        receiptBarcodes.scannerWaiting();
        if (outbox != null) subscribeToScannerStatus(true);
        if (pendingDebugCommand != null) {
            Intent intent = pendingDebugCommand;
            pendingDebugCommand = null;
            command(intent);
        }
    }

    @Override public void onPause() {
        resumed = false;
        stopInventoryTriggerRead();
        syncTriggerReader();
        if (outbox != null) subscribeToScannerStatus(false);
        listenForReceiptBarcodes(null);
        cancelPrintScan();
        main.removeCallbacks(endBarcode);
        if (barcodeScan != null) endBarcode.run();
        super.onPause();
    }

    private void subscribeToScannerStatus(boolean subscribe) {
        Bundle request = new Bundle();
        request.putString(DW + "APPLICATION_NAME", getPackageName());
        request.putString(DW + "NOTIFICATION_TYPE", "SCANNER_STATUS");
        sendBroadcast(new Intent(DW + "ACTION").setPackage("com.symbol.datawedge").putExtra(
                DW + (subscribe ? "REGISTER_FOR_NOTIFICATION" : "UNREGISTER_FOR_NOTIFICATION"), request));
    }

    @Override protected void onStop() {
        observing = false;
        if (outbox != null) {
            outbox.stopObservingReceipts(deliveryObserver);
            outbox.stopObservingPrints(printObserver);
        }
        super.onStop();
    }

    @Override public void onDestroy() {
        main.removeCallbacks(scannerConfigurationTimeout);
        if (keyboardField != null) configure(false, "htmart-profile");
        if (outbox != null) unregisterReceiver(receiver);
        io.shutdown();
        readerIo.shutdown();
        super.onDestroy();
    }
}
