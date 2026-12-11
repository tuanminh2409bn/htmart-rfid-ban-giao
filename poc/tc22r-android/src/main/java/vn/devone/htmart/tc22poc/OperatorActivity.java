package vn.devone.htmart.tc22poc;

import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.KeyEvent;
import android.view.LayoutInflater;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BiConsumer;

public class OperatorActivity extends ScanActivity {
    private static final int REQ_SAVE_DER = 4101;
    private static final int REQ_PICK_PEM = 4102;
    private static final long QUEUE_POLL_MS = 3000L;
    private static final int MAX_RECENT_RECEIPTS = 4;

    private static final String PREFS_NAME = "htmart_tc22r_ui";
    private static final String KEY_DEVICE_CODE = "device_code";
    private static final String KEY_ACTIVE_SLOT = "active_slot";
    private static final String KEY_LAST_SLOT = "last_slot";
    private static final String KEY_ACTIVE_RECEIPT = "active_receipt";
    private static final String KEY_PAIRING_SCOPE = "paired_reader_scope";
    private static final String KEY_RECENT_RECEIPTS = "recent_receipts";
    private static final String STATE_STEP = "current_step";

    private enum Step { DEVICE, RECEIPT, SCAN, INVENTORY }
    private enum ScannerState { IDLE, CONFIGURING, READY, FAILED }
    private enum Tone { NEUTRAL, INFO, SUCCESS, WARNING, DANGER }

    private final Handler uiHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService fileIo = Executors.newSingleThreadExecutor();
    private final ReceiptScanTracker tracker = new ReceiptScanTracker();
    private final Map<String, Integer> queueRequestSeq = new HashMap<>();

    private SharedPreferences prefs;
    private Step currentStep = Step.DEVICE;
    private boolean foregroundResumed;
    private final Set<Network> wifiNetworks = new HashSet<>();
    private ConnectivityManager.NetworkCallback wifiCallback;

    // Device registration state
    private String deviceCode = "";
    private String activeSlot = "";
    private String lastActiveCheckSummary = "";
    private boolean deviceOpInFlight;
    private String exportedDerSlot;
    private byte[] exportedDerBytes;
    private Integer exportedSecurityLevel;
    private String selectedPemName;
    private byte[] selectedPemBytes;
    private Tone deviceBannerTone = Tone.NEUTRAL;
    private String deviceBannerTitle = "Chưa đăng ký";
    private String deviceBannerMessage = "";

    // Receipt & scanner state
    private String activeReceiptId = "";
    private final List<String> recentReceipts = new ArrayList<>();
    private ScannerState scannerState = ScannerState.IDLE;
    private boolean barcodeContinuous;
    private boolean barcodeStartFailed;
    private String rfidFeedback;
    private String crossReceiptNotice;

    // Debug-only preview state (strictly gated by BuildConfig.DEBUG)
    private PreviewState previewState;

    // Header & navigation views
    private View rootContainer;
    private View topHeaderBar;
    private TextView headerDeviceLabel;
    private TextView headerConnPill;
    private Button btnPreviewMenu;
    private Button tabStepDevice;
    private Button tabStepReceipt;
    private Button tabStepInventory;
    private View previewBanner;
    private TextView previewBannerText;
    private Button btnPreviewScenario;
    private Button btnExitPreview;

    // Step containers
    private View stepDeviceContainer;
    private View stepReceiptContainer;
    private View stepScanContainer;
    private InventoryCountViewController inventoryController;

    // Step A views
    private boolean deviceSettingsExpanded;
    private View deviceStatusBanner;
    private ImageView deviceStatusIcon;
    private TextView deviceStatusTitle;
    private TextView deviceStatusMessage;
    private ProgressBar deviceProgress;
    private TextView activeIdentitySummary;
    private TextView deviceEndpointText;
    private EditText inputDeviceCode;
    private EditText inputDeviceSlot;
    private TextView deviceSlotError;
    private Button btnRegisterDevice;
    private View deviceDerResultBox;
    private TextView deviceDerSummaryText;
    private TextView deviceDerFingerprintText;
    private Button btnSaveDerFile;
    private TextView devicePemFileInfo;
    private Button btnPickPemFile;
    private Button btnActivateDevice;
    private Button btnCheckDevice;
    private Button btnGoToReceiptStep;
    private Button btnGoToInventoryStep;
    private Button btnPrintReadback;
    private TextView printReadbackStatus;
    private String viewedPrintJob;
    private boolean printDeliveryReceived;

    // Step B views
    private TextView receiptLengthCounter;
    private EditText inputReceiptId;
    private TextView receiptValidationError;
    private Button btnReceiptWorkQr;
    private boolean openingReceiptWork;
    private Button btnOpenReceiptScan;
    private View recentReceiptsCard;
    private LinearLayout recentReceiptsList;

    // Step C views
    private View scanEmptyReceiptBox;
    private View scanActiveWorkspace;
    private Button btnScanGoSelectReceipt;
    private TextView scanReceiptIdText;
    private Button btnChangeReceipt;
    private ProgressBar scannerConfigProgress;
    private TextView scannerStatusPill;
    private Button btnReconfigureScanner;
    private TextView kpiConfirmedLabel;
    private TextView kpiConfirmedValue;
    private TextView kpiPendingValue;
    private TextView kpiRejectedValue;
    private View scanFeedbackCard;
    private ImageView scanFeedbackIcon;
    private TextView scanFeedbackBadge;
    private TextView scanRfidFeedback;
    private TextView scanFeedbackDetail;
    private TextView scanFeedbackMeta;
    private TextView scanOtherReceiptNotice;
    private TextView scanQueueErrorBanner;
    private Button btnRefreshQueue;
    private TextView scanTurnsEmptyText;
    private LinearLayout scanTurnsList;
    private View scanBottomDock;
    private Button btnScanBarcode;

    private final Runnable queuePollTask = new Runnable() {
        @Override
        public void run() {
            if (!foregroundResumed || currentStep != Step.SCAN || previewState != null) return;
            if (!activeReceiptId.isEmpty()) {
                refreshReceiptQueue(activeReceiptId);
            }
            uiHandler.postDelayed(this, QUEUE_POLL_MS);
        }
    };

    private static final class PreviewState {
        final String label;
        final Step step;
        final String deviceCode;
        final String slot;
        final String activeSlot;
        final String activeIdentityText;
        final Tone headerTone;
        final String headerPill;
        final Tone deviceTone;
        final String deviceTitle;
        final String deviceMessage;
        final String derSummary;
        final String derFingerprint;
        final String pemInfo;
        final String receiptId;
        final ScannerState scannerState;
        final String confirmedText;
        final Tone confirmedTone;
        final int pending;
        final int rejected;
        final Tone feedbackTone;
        final String feedbackTitle;
        final String feedbackDetail;
        final String feedbackMeta;
        final List<ReceiptScanTracker.TurnRecord> turns;

        PreviewState(
                String label,
                Step step,
                String deviceCode,
                String slot,
                String activeSlot,
                String activeIdentityText,
                Tone headerTone,
                String headerPill,
                Tone deviceTone,
                String deviceTitle,
                String deviceMessage,
                String derSummary,
                String derFingerprint,
                String pemInfo,
                String receiptId,
                ScannerState scannerState,
                String confirmedText,
                Tone confirmedTone,
                int pending,
                int rejected,
                Tone feedbackTone,
                String feedbackTitle,
                String feedbackDetail,
                String feedbackMeta,
                List<ReceiptScanTracker.TurnRecord> turns
        ) {
            this.label = label;
            this.step = step;
            this.deviceCode = deviceCode;
            this.slot = slot;
            this.activeSlot = activeSlot;
            this.activeIdentityText = activeIdentityText;
            this.headerTone = headerTone;
            this.headerPill = headerPill;
            this.deviceTone = deviceTone;
            this.deviceTitle = deviceTitle;
            this.deviceMessage = deviceMessage;
            this.derSummary = derSummary;
            this.derFingerprint = derFingerprint;
            this.pemInfo = pemInfo;
            this.receiptId = receiptId;
            this.scannerState = scannerState;
            this.confirmedText = confirmedText;
            this.confirmedTone = confirmedTone;
            this.pending = pending;
            this.rejected = rejected;
            this.feedbackTone = feedbackTone;
            this.feedbackTitle = feedbackTitle;
            this.feedbackDetail = feedbackDetail;
            this.feedbackMeta = feedbackMeta;
            this.turns = turns;
        }
    }

    @Override
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (serverOrigin() == null) {
            if (siteLoadError != null) {
                new AlertDialog.Builder(this).setTitle("Cần kiểm tra cấu hình máy")
                        .setMessage(siteLoadError).setPositiveButton("Đóng", (d, w) -> finish())
                        .setOnCancelListener(d -> finish()).show();
            } else {
                configureServer(saved == null ? "" : saved.getString("site_input", ""));
            }
            return;
        }
        setContentView(R.layout.activity_operator);

        prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        loadPersistedPreferences();
        bindViews();
        applyWindowInsets();
        bindListeners();

        deviceSettingsExpanded = saved != null && saved.getBoolean("settingsExpanded");
        showDeviceSettings(deviceSettingsExpanded);
        initializeDefaultDeviceBanner();

        if (BuildConfig.DEBUG) {
            if (!BuildConfig.TC22R_QR_PAIRING) btnPreviewMenu.setVisibility(View.VISIBLE);
            applyDebugPreviewFromIntent(getIntent());
        }

        if (previewState == null && !inventoryController.isPreviewActive()) {
            Step initialStep = Step.DEVICE;
            if (saved != null) {
                String savedStep = saved.getString(STATE_STEP);
                if (savedStep != null) {
                    try {
                        initialStep = Step.valueOf(savedStep);
                    } catch (IllegalArgumentException ignored) {
                        initialStep = Step.DEVICE;
                    }
                }
            }
            // Default entry follows the main flow: Đăng ký thiết bị -> Chọn phiếu -> Quét barcode.
            selectStep(initialStep);
        } else {
            renderAll();
        }
    }

    private EditText siteInput;

    private void configureServer(String initial) {
        siteInput = new EditText(this);
        siteInput.setSingleLine();
        siteInput.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        siteInput.setHint("https://kho.example.com");
        siteInput.setText(initial);
        AlertDialog entry = new AlertDialog.Builder(this).setTitle("Máy chủ của khách hàng")
                .setMessage("Nhập địa chỉ HTTPS mà HTMart đã cấp cho địa điểm này.")
                .setView(siteInput).setPositiveButton("Tiếp tục", null)
                .setNegativeButton("Thoát", (d, w) -> finish()).setOnCancelListener(d -> finish()).create();
        entry.show();
        entry.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String origin;
            try {
                origin = SiteBinding.normalize(siteInput.getText().toString());
            } catch (IllegalArgumentException error) {
                siteInput.setError(error.getMessage());
                return;
            }
            entry.dismiss();
            new AlertDialog.Builder(this).setTitle("Xác nhận máy chủ").setMessage(
                    origin + "\n\nThiết bị sẽ dùng địa chỉ này để đăng ký và gửi các lượt quét của khách hàng.")
                    .setPositiveButton("Lưu máy chủ", (d, w) -> {
                        try {
                            siteStorage.bind(origin);
                            recreate();
                        } catch (IOException | IllegalArgumentException error) {
                            new AlertDialog.Builder(this).setTitle("Chưa lưu được máy chủ")
                                    .setMessage(error.getMessage()).setPositiveButton("Thử lại", (a, b) -> recreate())
                                    .setOnCancelListener(a -> finish()).show();
                        }
                    }).setNegativeButton("Sửa", (d, w) -> configureServer(origin))
                    .setOnCancelListener(d -> configureServer(origin)).show();
        });
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (siteInput != null) outState.putString("site_input", siteInput.getText().toString());
        outState.putBoolean("settingsExpanded", deviceSettingsExpanded);
        outState.putString(STATE_STEP, currentStep.name());
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (BuildConfig.DEBUG) {
            applyDebugPreviewFromIntent(intent);
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (serverOrigin() != null && (BuildConfig.TC22R_DEVICE_AUTH || BuildConfig.TC22R_QR_PAIRING)) {
            ConnectivityManager network = getSystemService(ConnectivityManager.class);
            wifiCallback = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network available) {
                    if (wifiCallback == this && wifiNetworks.add(available)) {
                        renderHeader();
                        if (inventoryController != null) inventoryController.onWifiConnected();
                    }
                }

                @Override public void onLost(Network lost) {
                    if (wifiCallback == this && wifiNetworks.remove(lost)) renderHeader();
                }
            };
            // Kho có thể dùng Wi‑Fi nội bộ. Trạng thái kết nối không phụ thuộc vào Internet.
            network.registerNetworkCallback(new NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), wifiCallback, uiHandler);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (serverOrigin() == null) return;
        foregroundResumed = true;
        if (previewState == null && currentStep == Step.SCAN && !activeReceiptId.isEmpty()) {
            listenForReceiptBarcodes(activeReceiptId);
            startScannerConfiguration();
            refreshReceiptQueue(activeReceiptId);
            restartQueuePolling();
        }
        if (inventoryController != null) inventoryController.onResume();
        renderAll();
    }

    @Override
    public void onPause() {
        foregroundResumed = false;
        stopQueuePolling();
        if (inventoryController != null) inventoryController.onPause();
        super.onPause();
        if (scannerState != ScannerState.CONFIGURING) scannerState = ScannerState.IDLE;
    }

    @Override
    protected void onStop() {
        stopQueuePolling();
        if (wifiCallback != null) {
            getSystemService(ConnectivityManager.class).unregisterNetworkCallback(wifiCallback);
            wifiCallback = null;
            wifiNetworks.clear();
        }
        super.onStop();
    }

    @Override
    public void onDestroy() {
        stopQueuePolling();
        if (inventoryController != null) inventoryController.onDestroy();
        fileIo.shutdownNow();
        super.onDestroy();
    }

    private void loadPersistedPreferences() {
        deviceCode = prefs.getString(KEY_DEVICE_CODE, "");
        activeSlot = prefs.getString(KEY_ACTIVE_SLOT, "");
        activeReceiptId = prefs.getString(KEY_ACTIVE_RECEIPT, "");
        String rawRecent = prefs.getString(KEY_RECENT_RECEIPTS, "");
        recentReceipts.clear();
        if (!rawRecent.isEmpty()) {
            for (String item : rawRecent.split(",")) {
                if (OperatorRules.isValidReceiptId(item) && !recentReceipts.contains(item)) {
                    recentReceipts.add(item);
                }
            }
        }
    }

    private void bindViews() {
        btnReceiptWorkQr = findViewById(R.id.btnReceiptWorkQr);
        rootContainer = findViewById(R.id.rootContainer);
        topHeaderBar = findViewById(R.id.topHeaderBar);
        headerDeviceLabel = findViewById(R.id.headerDeviceLabel);
        headerConnPill = findViewById(R.id.headerConnPill);
        btnPreviewMenu = findViewById(R.id.btnPreviewMenu);
        tabStepDevice = findViewById(R.id.tabStepDevice);
        tabStepReceipt = findViewById(R.id.tabStepReceipt);
        tabStepInventory = findViewById(R.id.tabStepInventory);
        previewBanner = findViewById(R.id.previewBanner);
        previewBannerText = findViewById(R.id.previewBannerText);
        btnPreviewScenario = findViewById(R.id.btnPreviewScenario);
        btnExitPreview = findViewById(R.id.btnExitPreview);

        stepDeviceContainer = findViewById(R.id.stepDeviceContainer);
        stepReceiptContainer = findViewById(R.id.stepReceiptContainer);
        stepScanContainer = findViewById(R.id.stepScanContainer);

        inventoryController = new InventoryCountViewController(
                this,
                findViewById(R.id.stepInventoryContainer),
                new InventoryCountGateway() {
                    @Override
                    public DeviceContext currentDevice() {
                        ReaderPairing.Binding device = pairedReader();
                        if (device == null) return DeviceContext.unpaired();
                        return new DeviceContext(true, device.warehouseId(), device.warehouseName(), device.deviceId());
                    }

                    @Override
                    public boolean isWifiConnected() {
                        if (!BuildConfig.TC22R_DEVICE_AUTH && !BuildConfig.TC22R_QR_PAIRING) return true;
                        return !wifiNetworks.isEmpty();
                    }

                    @Override
                    public void loadInventoryCount(String countId, BiConsumer<Outbox.InventoryCount, Exception> completion) {
                        OperatorActivity.this.loadInventoryCount(countId, completion);
                    }

                    @Override
                    public void scanInventoryEpcs(String countId, BiConsumer<Outbox.InventoryScan, Exception> completion) {
                        OperatorActivity.this.scanInventoryEpcs(countId, completion);
                    }
                },
                new InventoryCountViewController.Host() {
                    @Override
                    public void onRequestGoToPairing() {
                        selectStep(Step.DEVICE);
                        if (BuildConfig.TC22R_QR_PAIRING && !deviceOpInFlight && startPairingScan()) {
                            deviceOpInFlight = true;
                            deviceBannerTone = Tone.INFO;
                            deviceBannerTitle = "Đang chuẩn bị máy quét";
                            deviceBannerMessage = "Mở mã QR kích hoạt trên web.";
                            renderAll();
                        }
                    }

                    @Override
                    public void onInventoryUiChanged() {
                        renderHeader();
                        renderPreviewBanner();
                    }

                    @Override
                    public void onInventoryTriggerAvailable(boolean available) {
                        setInventoryTriggerEnabled(available);
                    }

                    @Override
                    public void scanInventoryWhileHeld(String countId, BiConsumer<Outbox.InventoryScan, Exception> completion) {
                        scanInventoryEpcs(countId, true, completion);
                    }

                    @Override
                    public void onRequestExitPreview() {
                        exitPreviewIfActive();
                        renderAll();
                    }
                }
        );

        // Step A
        deviceStatusBanner = findViewById(R.id.deviceStatusBanner);
        deviceStatusIcon = findViewById(R.id.deviceStatusIcon);
        deviceStatusTitle = findViewById(R.id.deviceStatusTitle);
        deviceStatusMessage = findViewById(R.id.deviceStatusMessage);
        deviceProgress = findViewById(R.id.deviceProgress);
        activeIdentitySummary = findViewById(R.id.activeIdentitySummary);
        deviceEndpointText = findViewById(R.id.deviceEndpointText);
        inputDeviceCode = findViewById(R.id.inputDeviceCode);
        inputDeviceSlot = findViewById(R.id.inputDeviceSlot);
        deviceSlotError = findViewById(R.id.deviceSlotError);
        btnRegisterDevice = findViewById(R.id.btnRegisterDevice);
        deviceDerResultBox = findViewById(R.id.deviceDerResultBox);
        deviceDerSummaryText = findViewById(R.id.deviceDerSummaryText);
        deviceDerFingerprintText = findViewById(R.id.deviceDerFingerprintText);
        btnSaveDerFile = findViewById(R.id.btnSaveDerFile);
        devicePemFileInfo = findViewById(R.id.devicePemFileInfo);
        btnPickPemFile = findViewById(R.id.btnPickPemFile);
        btnActivateDevice = findViewById(R.id.btnActivateDevice);
        btnCheckDevice = findViewById(R.id.btnCheckDevice);
        btnGoToReceiptStep = findViewById(R.id.btnGoToReceiptStep);
        btnGoToInventoryStep = findViewById(R.id.btnGoToInventoryStep);
        btnPrintReadback = findViewById(R.id.btnPrintReadback);
        printReadbackStatus = findViewById(R.id.printReadbackStatus);
        btnPrintReadback.setVisibility(BuildConfig.TC22R_DEVICE_AUTH ? View.VISIBLE : View.GONE);

        // Step B
        receiptLengthCounter = findViewById(R.id.receiptLengthCounter);
        inputReceiptId = findViewById(R.id.inputReceiptId);
        receiptValidationError = findViewById(R.id.receiptValidationError);
        btnOpenReceiptScan = findViewById(R.id.btnOpenReceiptScan);
        recentReceiptsCard = findViewById(R.id.recentReceiptsCard);
        recentReceiptsList = findViewById(R.id.recentReceiptsList);

        // Step C
        scanEmptyReceiptBox = findViewById(R.id.scanEmptyReceiptBox);
        scanActiveWorkspace = findViewById(R.id.scanActiveWorkspace);
        btnScanGoSelectReceipt = findViewById(R.id.btnScanGoSelectReceipt);
        scanReceiptIdText = findViewById(R.id.scanReceiptIdText);
        btnChangeReceipt = findViewById(R.id.btnChangeReceipt);
        scannerConfigProgress = findViewById(R.id.scannerConfigProgress);
        scannerStatusPill = findViewById(R.id.scannerStatusPill);
        btnReconfigureScanner = findViewById(R.id.btnReconfigureScanner);
        kpiConfirmedLabel = findViewById(R.id.kpiConfirmedLabel);
        kpiConfirmedValue = findViewById(R.id.kpiConfirmedValue);
        kpiPendingValue = findViewById(R.id.kpiPendingValue);
        kpiRejectedValue = findViewById(R.id.kpiRejectedValue);
        scanFeedbackCard = findViewById(R.id.scanFeedbackCard);
        scanFeedbackIcon = findViewById(R.id.scanFeedbackIcon);
        scanFeedbackBadge = findViewById(R.id.scanFeedbackBadge);
        scanRfidFeedback = findViewById(R.id.scanRfidFeedback);
        scanFeedbackDetail = findViewById(R.id.scanFeedbackDetail);
        scanFeedbackMeta = findViewById(R.id.scanFeedbackMeta);
        scanOtherReceiptNotice = findViewById(R.id.scanOtherReceiptNotice);
        scanQueueErrorBanner = findViewById(R.id.scanQueueErrorBanner);
        btnRefreshQueue = findViewById(R.id.btnRefreshQueue);
        scanTurnsEmptyText = findViewById(R.id.scanTurnsEmptyText);
        scanTurnsList = findViewById(R.id.scanTurnsList);
        scanBottomDock = findViewById(R.id.scanBottomDock);
        btnScanBarcode = findViewById(R.id.btnScanBarcode);

        // Restore persisted field values without mutating exact strings.
        inputDeviceCode.setText(deviceCode);
        String savedSlot = prefs.getString(KEY_LAST_SLOT, activeSlot);
        if (!savedSlot.isEmpty()) {
            inputDeviceSlot.setText(savedSlot);
        }
        if (!activeReceiptId.isEmpty()) {
            inputReceiptId.setText(activeReceiptId);
        }
        updateReceiptLengthCounter(inputReceiptId.getText().toString());
    }

    private void applyWindowInsets() {
        final int baseHeaderTop = topHeaderBar.getPaddingTop();
        final int baseDockBottom = scanBottomDock.getPaddingBottom();
        final View invDock = inventoryController.bottomDockView();
        final int baseInvDockBottom = invDock.getPaddingBottom();
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer, (view, windowInsets) -> {
            Insets bars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
            int bottomInset = Math.max(bars.bottom, ime.bottom);
            topHeaderBar.setPadding(
                    topHeaderBar.getPaddingLeft(),
                    baseHeaderTop + bars.top,
                    topHeaderBar.getPaddingRight(),
                    topHeaderBar.getPaddingBottom()
            );
            scanBottomDock.setPadding(
                    scanBottomDock.getPaddingLeft(),
                    scanBottomDock.getPaddingTop(),
                    scanBottomDock.getPaddingRight(),
                    baseDockBottom + bars.bottom
            );
            invDock.setPadding(
                    invDock.getPaddingLeft(),
                    invDock.getPaddingTop(),
                    invDock.getPaddingRight(),
                    baseInvDockBottom + bars.bottom
            );
            view.setPadding(bars.left, 0, bars.right, ime.bottom > bars.bottom ? (bottomInset - bars.bottom) : 0);
            return windowInsets;
        });
    }

    private void bindListeners() {
        tabStepDevice.setOnClickListener(v -> {
            exitPreviewIfActive();
            selectStep(Step.DEVICE);
        });
        tabStepReceipt.setOnClickListener(v -> {
            exitPreviewIfActive();
            if (currentStep != Step.RECEIPT && currentStep != Step.SCAN) {
                selectStep(activeReceiptId.isEmpty() ? Step.RECEIPT : Step.SCAN);
            }
        });
        tabStepInventory.setOnClickListener(v -> {
            exitPreviewIfActive();
            selectStep(Step.INVENTORY);
        });

        btnPreviewMenu.setOnClickListener(v -> {
            if (BuildConfig.DEBUG) showDebugPreviewPicker();
        });
        btnPreviewScenario.setOnClickListener(v -> {
            if (BuildConfig.DEBUG && inventoryController != null) {
                inventoryController.showScenarioPicker();
            }
        });
        btnExitPreview.setOnClickListener(v -> {
            exitPreviewIfActive();
            renderAll();
        });

        findViewById(R.id.btnToggleDeviceSettings).setOnClickListener(v -> showDeviceSettings(!deviceSettingsExpanded));
        findViewById(R.id.btnPairReader).setOnClickListener(v -> {
            if (!deviceOpInFlight && startPairingScan()) {
                deviceOpInFlight = true;
                deviceBannerTone = Tone.INFO;
                deviceBannerTitle = "Đang chuẩn bị máy quét";
                deviceBannerMessage = "Mở mã QR kích hoạt trên web.";
                renderAll();
            }
        });

        // Step A listeners
        inputDeviceCode.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) {
                if (previewState != null) return;
                deviceCode = s.toString().trim();
                prefs.edit().putString(KEY_DEVICE_CODE, deviceCode).apply();
                renderHeader();
            }
        });

        inputDeviceSlot.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) {
                if (previewState != null) return;
                deviceSlotError.setVisibility(View.GONE);
                prefs.edit().putString(KEY_LAST_SLOT, s.toString()).apply();
            }
        });

        inputDeviceSlot.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_DONE
                    || (event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER && event.getAction() == KeyEvent.ACTION_DOWN)) {
                hideKeyboard(v);
                return true;
            }
            return false;
        });

        btnRegisterDevice.setOnClickListener(v -> handleRegisterDevice());
        btnSaveDerFile.setOnClickListener(v -> handleExportDerFile());
        btnPickPemFile.setOnClickListener(v -> handlePickPemFile());
        btnActivateDevice.setOnClickListener(v -> handleActivateDevice());
        btnCheckDevice.setOnClickListener(v -> handleCheckDevice(false));
        btnPrintReadback.setOnClickListener(v -> {
            exitPreviewIfActive();
            if (printScanWaiting()) cancelPrintScan();
            else showPrintReadbackDialog();
        });
        btnGoToReceiptStep.setOnClickListener(v -> {
            exitPreviewIfActive();
            selectStep(Step.RECEIPT);
            inputReceiptId.requestFocus();
        });
        btnGoToInventoryStep.setOnClickListener(v -> {
            if (previewState != null) {
                previewState = null;
            }
            selectStep(Step.INVENTORY);
        });

        // Step B listeners
        inputReceiptId.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) {
                updateReceiptLengthCounter(s.toString());
                boolean tooLong = s.length() > OperatorRules.MAX_RECEIPT_LENGTH;
                receiptValidationError.setVisibility(tooLong ? View.VISIBLE : View.GONE);
                if (tooLong) receiptValidationError.setText(R.string.err_receipt_too_long);
            }
        });

        inputReceiptId.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_DONE
                    || (event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER && event.getAction() == KeyEvent.ACTION_DOWN)) {
                handleConfirmReceiptSelection();
                return true;
            }
            return false;
        });

        btnOpenReceiptScan.setOnClickListener(v -> handleConfirmReceiptSelection());
        btnReceiptWorkQr.setOnClickListener(v -> {
            if (!openingReceiptWork && startReceiptWorkScan()) {
                hideKeyboard(inputReceiptId);
                showReceiptWorkFeedback("Đang chuẩn bị đọc QR…");
            }
        });

        // Step C listeners
        btnScanGoSelectReceipt.setOnClickListener(v -> {
            exitPreviewIfActive();
            selectStep(Step.RECEIPT);
        });
        btnChangeReceipt.setOnClickListener(v -> {
            exitPreviewIfActive();
            selectStep(Step.RECEIPT);
            inputReceiptId.setText(activeReceiptId);
            inputReceiptId.setSelection(inputReceiptId.getText().length());
            inputReceiptId.requestFocus();
        });
        btnReconfigureScanner.setOnClickListener(v -> {
            exitPreviewIfActive();
            startScannerConfiguration();
        });
        btnRefreshQueue.setOnClickListener(v -> {
            exitPreviewIfActive();
            if (!activeReceiptId.isEmpty()) {
                refreshReceiptQueue(activeReceiptId);
            }
        });
        btnScanBarcode.setOnClickListener(v -> {
            exitPreviewIfActive();
            toggleContinuousBarcodes();
        });
    }

    private void showDeviceSettings(boolean expanded) {
        if (BuildConfig.TC22R_QR_PAIRING) {
            findViewById(R.id.deviceSettings).setVisibility(View.GONE);
            findViewById(R.id.btnToggleDeviceSettings).setVisibility(View.GONE);
            return;
        }
        deviceSettingsExpanded = expanded;
        findViewById(R.id.deviceSettings).setVisibility(expanded ? View.VISIBLE : View.GONE);
        Button toggle = findViewById(R.id.btnToggleDeviceSettings);
        toggle.setText(expanded ? R.string.device_settings_close : R.string.device_settings_open);
    }

    private void initializeDefaultDeviceBanner() {
        if (BuildConfig.TC22R_QR_PAIRING) {
            var device = pairedReader();
            if (device != null) {
                pairedBanner(device, false);
            } else {
                deviceBannerTone = Tone.NEUTRAL;
                deviceBannerTitle = "Chưa ghép thiết bị";
                deviceBannerMessage = "Quét mã QR do quản trị kho tạo trên màn Thiết bị của web.";
            }
        } else if (!BuildConfig.TC22R_DEVICE_AUTH) {
            deviceBannerTone = Tone.INFO;
            deviceBannerTitle = "Chế độ debug USB (chưa bật mTLS)";
            deviceBannerMessage = "Bản cài này kết nối " + serverOrigin()
                    + ". Chức năng đăng ký chứng chỉ yêu cầu bản Wi‑Fi mTLS hoặc bản phát hành. Bạn có thể chuyển thẳng sang Chọn phiếu nhập.";
        } else if (!activeSlot.isEmpty()) {
            deviceBannerTone = Tone.INFO;
            deviceBannerTitle = "Máy đã được kích hoạt";
            deviceBannerMessage = "Chọn công việc bên dưới. Bạn có thể kiểm tra kết nối khi cần.";
        } else {
            deviceBannerTone = Tone.NEUTRAL;
            deviceBannerTitle = "Chưa đăng ký thiết bị";
            deviceBannerMessage = "Nhờ quản trị viên mở Thiết lập thiết bị để kích hoạt máy cho kho.";
        }
    }

    // =========================================================================
    // Navigation & Step Switching
    // =========================================================================

    private void selectStep(Step nextStep) {
        if (BuildConfig.TC22R_QR_PAIRING && nextStep != Step.DEVICE && nextStep != Step.INVENTORY && pairedReader() == null) {
            return;
        }
        if (nextStep != Step.DEVICE) cancelPairingScan();
        if (nextStep != Step.RECEIPT) cancelReceiptWorkScan();
        if (nextStep != Step.DEVICE) cancelPrintScan();
        if (currentStep == Step.SCAN && nextStep != Step.SCAN) {
            listenForReceiptBarcodes(null);
            stopQueuePolling();
        }

        currentStep = nextStep;
        hideKeyboard(getCurrentFocus());

        if (nextStep == Step.SCAN && previewState == null && !activeReceiptId.isEmpty()) {
            if (foregroundResumed) listenForReceiptBarcodes(activeReceiptId);
            if (scannerState == ScannerState.IDLE || scannerState == ScannerState.FAILED) {
                startScannerConfiguration();
            }
            refreshReceiptQueue(activeReceiptId);
            if (foregroundResumed) {
                restartQueuePolling();
            }
        }

        renderAll();
    }

    private void exitPreviewIfActive() {
        boolean exitedStatic = false;
        if (previewState != null) {
            previewState = null;
            exitedStatic = true;
            inputDeviceCode.setText(deviceCode);
            inputDeviceSlot.setText(prefs.getString(KEY_LAST_SLOT, activeSlot));
            inputReceiptId.setText(activeReceiptId);
            deviceSlotError.setVisibility(View.GONE);
            receiptValidationError.setVisibility(View.GONE);
        }
        if (inventoryController != null && inventoryController.isPreviewActive()) {
            inventoryController.exitPreview();
        }
        if (exitedStatic && foregroundResumed && currentStep == Step.SCAN && !activeReceiptId.isEmpty()) {
            selectStep(Step.SCAN);
        }
    }

    // =========================================================================
    // Step A: Device Registration, SAF Export/Import, Activation & Check
    // =========================================================================

    private String readValidatedSlot() {
        String slot = inputDeviceSlot.getText().toString();
        if (!OperatorRules.isValidSlot(slot)) {
            deviceSlotError.setText(R.string.err_invalid_slot);
            deviceSlotError.setVisibility(View.VISIBLE);
            inputDeviceSlot.requestFocus();
            return null;
        }
        deviceSlotError.setVisibility(View.GONE);
        return slot;
    }

    private void handleRegisterDevice() {
        exitPreviewIfActive();
        if (deviceOpInFlight) return;
        String slot = readValidatedSlot();
        if (slot == null) return;

        hideKeyboard(inputDeviceSlot);
        deviceOpInFlight = true;
        deviceBannerTone = Tone.INFO;
        deviceBannerTitle = "Đang tạo khóa trong Android Keystore…";
        deviceBannerMessage = "Đang chuẩn bị cặp khóa ECDSA P‑256 cho khe " + slot + ".";
        renderAll();

        registerDevice(slot, (registration, error) -> {
            if (isDestroyed() || isFinishing()) return;
            deviceOpInFlight = false;
            if (error != null || registration == null) {
                deviceBannerTone = Tone.DANGER;
                deviceBannerTitle = "Chưa tạo được chứng chỉ công khai";
                deviceBannerMessage = OperatorRules.mapDeviceErrorVi(error, false);
                renderAll();
                return;
            }
            exportedDerSlot = slot;
            exportedDerBytes = registration.publicCertificateDer().clone();
            exportedSecurityLevel = registration.securityLevel();
            deviceBannerTone = Tone.INFO;
            deviceBannerTitle = "Đã xuất chứng chỉ công khai (" + slot + ")";
            deviceBannerMessage = "Khóa nằm trong " + OperatorRules.formatSecurityLevelVi(registration.securityLevel())
                    + ". Lưu tệp DER và gửi cho quản trị viên qua kênh quản trị đã duyệt.";
            renderAll();
        });
    }

    @SuppressWarnings("deprecation")
    private void handleExportDerFile() {
        if (exportedDerBytes == null || exportedDerSlot == null) return;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/pkix-cert");
        intent.putExtra(Intent.EXTRA_TITLE, "tc22r-" + exportedDerSlot + ".public.der");
        try {
            startActivityForResult(intent, REQ_SAVE_DER);
        } catch (Exception e) {
            deviceBannerTone = Tone.DANGER;
            deviceBannerTitle = "Không mở được trình lưu tệp Android";
            deviceBannerMessage = "Thiết bị không có ứng dụng lưu tệp tương thích. Kiểm tra trình quản lý tệp hệ thống.";
            renderAll();
        }
    }

    @SuppressWarnings("deprecation")
    private void handlePickPemFile() {
        exitPreviewIfActive();
        if (deviceOpInFlight) return;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                "application/x-pem-file",
                "application/pkix-cert",
                "text/plain",
                "application/octet-stream"
        });
        try {
            startActivityForResult(intent, REQ_PICK_PEM);
        } catch (Exception e) {
            deviceBannerTone = Tone.DANGER;
            deviceBannerTitle = "Không mở được trình chọn tệp Android";
            deviceBannerMessage = "Không thể mở bộ chọn tệp để đọc chuỗi chứng chỉ PEM.";
            renderAll();
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (resultCode != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();

        if (requestCode == REQ_SAVE_DER) {
            byte[] derCopy = exportedDerBytes == null ? null : exportedDerBytes.clone();
            String slotCopy = exportedDerSlot;
            if (derCopy == null) return;
            fileIo.execute(() -> {
                try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                    if (out == null) throw new IOException("Không mở được tệp đích");
                    out.write(derCopy);
                    out.flush();
                    uiHandler.post(() -> {
                        if (isDestroyed() || isFinishing()) return;
                        deviceBannerTone = Tone.SUCCESS;
                        deviceBannerTitle = "Đã lưu tệp DER công khai";
                        deviceBannerMessage = "Đã lưu " + derCopy.length + " byte cho khe " + slotCopy
                                + ". Chuyển tệp cho quản trị viên để cấp chuỗi chứng chỉ PEM.";
                        renderAll();
                    });
                } catch (Exception e) {
                    uiHandler.post(() -> {
                        if (isDestroyed() || isFinishing()) return;
                        deviceBannerTone = Tone.DANGER;
                        deviceBannerTitle = "Lưu tệp DER thất bại";
                        deviceBannerMessage = "Không ghi được tệp DER công khai. Hãy chọn lại vị trí lưu có quyền ghi.";
                        renderAll();
                    });
                }
            });
            return;
        }

        if (requestCode == REQ_PICK_PEM) {
            fileIo.execute(() -> {
                try {
                    String displayName = queryDisplayName(uri);
                    byte[] bytes = readBoundedBytes(uri, OperatorRules.MAX_CERTIFICATE_BYTES);
                    uiHandler.post(() -> {
                        if (isDestroyed() || isFinishing()) return;
                        selectedPemName = displayName;
                        selectedPemBytes = bytes;
                        deviceBannerTone = Tone.INFO;
                        deviceBannerTitle = "Đã chọn tệp chứng chỉ PEM";
                        deviceBannerMessage = "Tệp " + displayName + " (" + bytes.length
                                + " byte). Kiểm tra đúng mã khe khóa rồi bấm “Kích hoạt chứng chỉ”.";
                        renderAll();
                    });
                } catch (IllegalArgumentException sizeOrEmptyError) {
                    uiHandler.post(() -> {
                        if (isDestroyed() || isFinishing()) return;
                        selectedPemName = null;
                        selectedPemBytes = null;
                        deviceBannerTone = Tone.DANGER;
                        deviceBannerTitle = "Tệp PEM không hợp lệ";
                        deviceBannerMessage = sizeOrEmptyError.getMessage();
                        renderAll();
                    });
                } catch (Exception e) {
                    uiHandler.post(() -> {
                        if (isDestroyed() || isFinishing()) return;
                        selectedPemName = null;
                        selectedPemBytes = null;
                        deviceBannerTone = Tone.DANGER;
                        deviceBannerTitle = "Không đọc được tệp chứng chỉ";
                        deviceBannerMessage = "Không thể đọc tệp PEM đã chọn. Kiểm tra quyền truy cập tệp và thử chọn lại.";
                        renderAll();
                    });
                }
            });
        }
    }

    private String queryDisplayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = cursor.getString(idx);
                    if (name != null && !name.isEmpty()) return name;
                }
            }
        } catch (Exception ignored) {
            // Fall back to last path segment.
        }
        String last = uri.getLastPathSegment();
        return (last == null || last.isEmpty()) ? "issued.pem" : last;
    }

    private byte[] readBoundedBytes(Uri uri, int maxBytes) throws IOException {
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            if (input == null) throw new IOException("Không mở được luồng đọc tệp");
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[4096];
            int total = 0;
            int read;
            while ((read = input.read(chunk)) != -1) {
                total += read;
                if (total > maxBytes) {
                    throw new IllegalArgumentException(
                            "Tệp chứng chỉ vượt quá giới hạn 64 KiB. Hãy chọn đúng chuỗi PEM do quản trị viên cấp.");
                }
                buffer.write(chunk, 0, read);
            }
            if (total == 0) {
                throw new IllegalArgumentException("Tệp chứng chỉ rỗng. Hãy chọn tệp PEM hợp lệ.");
            }
            return buffer.toByteArray();
        }
    }

    private void handleActivateDevice() {
        exitPreviewIfActive();
        if (deviceOpInFlight) return;
        String slot = readValidatedSlot();
        if (slot == null) return;
        if (selectedPemBytes == null || selectedPemBytes.length == 0) {
            deviceBannerTone = Tone.WARNING;
            deviceBannerTitle = "Chưa chọn tệp PEM";
            deviceBannerMessage = "Hãy chọn tệp chuỗi chứng chỉ PEM đã được quản trị viên cấp trước khi kích hoạt.";
            renderAll();
            return;
        }

        hideKeyboard(inputDeviceSlot);
        byte[] pemPayload = selectedPemBytes.clone();
        String fileLabel = selectedPemName != null ? selectedPemName : "issued.pem";

        deviceOpInFlight = true;
        deviceBannerTone = Tone.INFO;
        deviceBannerTitle = "Đang kiểm chứng chỉ & kích hoạt…";
        deviceBannerMessage = "Đang đối chiếu khóa trong khe " + slot + " với tệp " + fileLabel + " và kiểm tra quyền kết nối.";
        renderAll();

        activateDevice(slot, pemPayload, (status, error) -> {
            if (isDestroyed() || isFinishing()) return;
            deviceOpInFlight = false;
            if (error == null) {
                activeSlot = slot;
                prefs.edit().putString(KEY_ACTIVE_SLOT, activeSlot).putString(KEY_LAST_SLOT, slot).apply();
                lastActiveCheckSummary = "Khe " + activeSlot + " · " + OperatorRules.mapReadyHttpStatusTitleVi(status) + " lúc "
                        + OperatorRules.formatTimeVi(System.currentTimeMillis());
                selectedPemBytes = null;
                selectedPemName = null;
                deviceBannerTone = status == 204 ? Tone.SUCCESS : Tone.INFO;
                deviceBannerTitle = OperatorRules.mapReadyHttpStatusTitleVi(status);
                deviceBannerMessage = OperatorRules.mapReadyHttpStatusDetailVi(status);
                renderAll();
                return;
            }

            // Failed activation/rotation: guide operator to recheck file & server permission,
            // AND automatically verify the currently active identity so they see old identity is preserved.
            deviceBannerTone = Tone.DANGER;
            deviceBannerTitle = "Kích hoạt chứng chỉ thất bại";
            deviceBannerMessage = OperatorRules.mapDeviceErrorVi(error, true);
            renderAll();
            handleCheckDevice(true);
        });
    }

    private void handleCheckDevice(boolean preserveMainBanner) {
        if (!preserveMainBanner) {
            exitPreviewIfActive();
        }
        if (deviceOpInFlight) return;

        deviceOpInFlight = true;
        if (!preserveMainBanner) {
            deviceBannerTone = Tone.INFO;
            deviceBannerTitle = "Đang kiểm kết nối máy chủ…";
            deviceBannerMessage = "Đang kiểm tra quyền kết nối của máy với kho.";
        }
        renderAll();

        checkDevice((httpStatus, error) -> {
            if (isDestroyed() || isFinishing()) return;
            deviceOpInFlight = false;
            if (BuildConfig.TC22R_QR_PAIRING) {
                if (error == null && Integer.valueOf(204).equals(httpStatus) && pairedReader() != null) {
                    pairedBanner(pairedReader(), true);
                } else {
                    deviceBannerTone = Tone.WARNING;
                    deviceBannerTitle = "Chưa kết nối được với kho";
                    deviceBannerMessage = Integer.valueOf(401).equals(httpStatus)
                            ? "Máy chưa ghép hoặc đã bị thu hồi. Nhờ quản trị tạo mã QR mới."
                            : Integer.valueOf(403).equals(httpStatus)
                                ? "Quyền sử dụng của kho đang bị khóa. Hãy kiểm tra Key."
                                : "Kiểm tra Wi-Fi và thử lại.";
                }
                renderAll();
                return;
            }
            String nowTime = OperatorRules.formatTimeVi(System.currentTimeMillis());
            String slotPrefix = activeSlot.isEmpty() ? "Danh tính hiện hành" : ("Khe " + activeSlot);

            if (error == null && httpStatus != null) {
                lastActiveCheckSummary = slotPrefix + " · " + OperatorRules.mapReadyHttpStatusTitleVi(httpStatus)
                        + " lúc " + nowTime;
                if (!preserveMainBanner) {
                    deviceBannerTitle = OperatorRules.mapReadyHttpStatusTitleVi(httpStatus);
                    deviceBannerMessage = OperatorRules.mapReadyHttpStatusDetailVi(httpStatus);
                    if (httpStatus == 204) {
                        deviceBannerTone = Tone.SUCCESS;
                    } else if (httpStatus == 409 || httpStatus == 503) {
                        deviceBannerTone = Tone.WARNING;
                    } else {
                        deviceBannerTone = Tone.DANGER;
                    }
                }
            } else {
                lastActiveCheckSummary = slotPrefix + " · Kiểm tra lỗi lúc " + nowTime + ": "
                        + OperatorRules.mapDeviceErrorVi(error, false);
                if (!preserveMainBanner) {
                    deviceBannerTone = Tone.DANGER;
                    deviceBannerTitle = "Không xác nhận được kết nối";
                    deviceBannerMessage = OperatorRules.mapDeviceErrorVi(error, false);
                }
            }
            renderAll();
        });
    }

    @Override protected void onPairingScannerConfigured(boolean ready) {
        deviceOpInFlight = ready;
        deviceBannerTone = ready ? Tone.INFO : Tone.WARNING;
        deviceBannerTitle = ready ? "Hướng vào mã QR và bóp cò dưới" : "Máy quét chưa sẵn sàng";
        deviceBannerMessage = ready ? "Quét mã trên màn Thiết bị của web." : "Bấm Ghép thiết bị để thử lại.";
        renderAll();
    }

    @Override protected void onPairingScanEnded() {
        deviceOpInFlight = false;
        initializeDefaultDeviceBanner();
        renderAll();
    }

    @Override protected void onPairingCode(String code) {
        deviceBannerTone = Tone.INFO;
        deviceBannerTitle = "Đang ghép thiết bị";
        deviceBannerMessage = "Đang xác nhận kho với máy chủ.";
        renderAll();
        pairReader(code, (device, error) -> {
            if (isDestroyed() || isFinishing()) return;
            deviceOpInFlight = false;
            if (error == null && device != null) {
                pairedBanner(device, true);
            } else {
                deviceBannerTone = Tone.WARNING;
                deviceBannerTitle = "Chưa ghép được thiết bị";
                deviceBannerMessage = error instanceof ReaderPairing.HttpFailure ? error.getMessage()
                        : "Hãy kiểm tra Wi-Fi và quét đúng mã QR còn hiệu lực trên web.";
            }
            renderAll();
        });
    }

    private void pairedBanner(ReaderPairing.Binding device, boolean checked) {
        if (!device.queueName().equals(prefs.getString(KEY_PAIRING_SCOPE, ""))) {
            activeReceiptId = "";
            recentReceipts.clear();
            inputReceiptId.setText("");
            prefs.edit().remove(KEY_ACTIVE_RECEIPT).remove(KEY_RECENT_RECEIPTS)
                    .putString(KEY_PAIRING_SCOPE, device.queueName()).apply();
            if (inventoryController != null) inventoryController.onPairingScopeChanged();
        }
        deviceBannerTone = checked ? Tone.SUCCESS : Tone.INFO;
        deviceBannerTitle = (checked ? "Đã kết nối với kho " : "Đã ghép với kho ") + device.warehouseName();
        deviceBannerMessage = device.deviceId() + " · " + device.warehouseId();
    }

    // =========================================================================
    // Step B: Select Inbound Receipt
    // =========================================================================

    private void updateReceiptLengthCounter(String value) {
        receiptLengthCounter.setText(getString(R.string.fmt_length_counter, value.length(), OperatorRules.MAX_RECEIPT_LENGTH));
    }

    private void handleConfirmReceiptSelection() {
        exitPreviewIfActive();
        String exactReceiptId = inputReceiptId.getText().toString();
        if (BuildConfig.TC22R_QR_PAIRING && exactReceiptId.startsWith("HTWORK:")) {
            onReceiptWorkCode(exactReceiptId);
            return;
        }
        if (exactReceiptId.isEmpty()) {
            receiptValidationError.setText(R.string.err_empty_receipt);
            receiptValidationError.setVisibility(View.VISIBLE);
            inputReceiptId.requestFocus();
            return;
        }
        if (!OperatorRules.isValidReceiptId(exactReceiptId)) {
            receiptValidationError.setText(exactReceiptId.length() > OperatorRules.MAX_RECEIPT_LENGTH
                    ? R.string.err_receipt_too_long : R.string.err_invalid_receipt);
            receiptValidationError.setVisibility(View.VISIBLE);
            inputReceiptId.requestFocus();
            return;
        }

        receiptValidationError.setVisibility(View.GONE);
        hideKeyboard(inputReceiptId);
        openReceiptForScanning(exactReceiptId);
    }

    private void openReceiptForScanning(String nextReceiptId) {
        boolean changedReceipt = !nextReceiptId.equals(activeReceiptId);
        if (changedReceipt) {
            // Selecting the scan step switches the input to this receipt without reconnecting the reader.
            activeReceiptId = nextReceiptId;
            barcodeStartFailed = false;
            rfidFeedback = null;
            crossReceiptNotice = null;
            prefs.edit().putString(KEY_ACTIVE_RECEIPT, activeReceiptId).apply();
            rememberRecentReceipt(activeReceiptId);
        }
        tracker.getOrCreate(activeReceiptId);
        selectStep(Step.SCAN);
    }

    private void showReceiptWorkFeedback(String message) {
        receiptValidationError.setText(message);
        receiptValidationError.setVisibility(View.VISIBLE);
    }

    @Override protected void onReceiptWorkScannerConfigured(boolean ready) {
        showReceiptWorkFeedback(ready ? "Bấm cò dưới để quét mã QR mở phiếu trên web."
                : "Chưa mở được đầu quét. Bấm Quét QR mở phiếu để thử lại.");
    }

    @Override protected void onReceiptWorkScanEnded() {
        if (currentStep == Step.RECEIPT) receiptValidationError.setVisibility(View.GONE);
    }

    @Override protected void onReceiptWorkCode(String code) {
        if (openingReceiptWork || currentStep != Step.RECEIPT) return;
        openingReceiptWork = true;
        btnReceiptWorkQr.setEnabled(false);
        btnOpenReceiptScan.setEnabled(false);
        hideKeyboard(inputReceiptId);
        inputReceiptId.setText("");
        showReceiptWorkFeedback("Đang mở phiếu từ web…");
        redeemReceiptWork(code, (work, error) -> {
            if (isDestroyed() || isFinishing()) return;
            openingReceiptWork = false;
            btnReceiptWorkQr.setEnabled(true);
            btnOpenReceiptScan.setEnabled(true);
            if (currentStep != Step.RECEIPT) return;
            if (error != null || work == null) {
                showReceiptWorkFeedback("Chưa mở được phiếu. Kiểm tra Wi-Fi, quyền kho và tạo lại mã QR trên web.");
                return;
            }
            receiptValidationError.setVisibility(View.GONE);
            openReceiptForScanning(work.id());
        });
    }

    private void rememberRecentReceipt(String receiptId) {
        recentReceipts.remove(receiptId);
        recentReceipts.add(0, receiptId);
        while (recentReceipts.size() > MAX_RECENT_RECEIPTS) {
            recentReceipts.remove(recentReceipts.size() - 1);
        }
        prefs.edit().putString(KEY_RECENT_RECEIPTS, String.join(",", recentReceipts)).apply();
    }

    // =========================================================================
    // Step C: Scanner Configuration, Triggers, Queue & ScanActivity Callbacks
    // =========================================================================

    private void startScannerConfiguration() {
        if (scannerState == ScannerState.CONFIGURING) return;
        scannerState = ScannerState.CONFIGURING;
        renderScanStep();
        configureReceiptScanner();
    }

    private void showPrintReadbackDialog() {
        EditText jobInput = new EditText(this);
        jobInput.setSingleLine(true);
        jobInput.setHint(R.string.print_readback_job);
        if (viewedPrintJob != null) jobInput.setText(viewedPrintJob);
        FrameLayout field = new FrameLayout(this);
        field.setPadding(dp(24), dp(8), dp(24), 0);
        field.addView(jobInput, new FrameLayout.LayoutParams(-1, -2));
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(R.string.print_readback_open)
                .setMessage(R.string.print_readback_help)
                .setView(field)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(R.string.print_readback_prepare, null)
                .create();
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String jobId = jobInput.getText().toString().trim();
            if (!jobId.matches("[A-Za-z0-9_-]{1,64}")) {
                jobInput.setError(getString(R.string.print_readback_invalid_job));
                return;
            }
            dialog.dismiss();
            viewedPrintJob = jobId;
            printDeliveryReceived = false;
            preparePrintScan(jobId);
        });
    }

    @Override
    protected void onPrintScanState(String jobId, PrintScan state) {
        btnPrintReadback.setText(printScanWaiting() ? R.string.print_readback_stop : R.string.print_readback_open);
        btnPrintReadback.setEnabled(state != PrintScan.READING);
        if (!jobId.equals(viewedPrintJob) || printDeliveryReceived) return;
        int message = switch (state) {
            case PREPARING -> R.string.print_readback_preparing;
            case ARMED -> R.string.print_readback_armed;
            case READING -> R.string.print_readback_reading;
            case PENDING -> R.string.print_readback_pending;
            case ENDED -> R.string.print_readback_ended;
            case BUSY -> R.string.print_readback_busy;
            case SCANNER_ERROR -> R.string.print_readback_scanner_error;
            case INVALID_BARCODE -> R.string.print_readback_invalid_barcode;
            case NO_EPC -> R.string.print_readback_no_epc;
            case MULTIPLE_EPCS -> R.string.print_readback_multiple_epcs;
            case INVALID_EPC -> R.string.print_readback_invalid_epc;
            case READ_ERROR -> R.string.print_readback_read_error;
            case QUEUE_ERROR -> R.string.print_readback_queue_error;
        };
        showPrintStatus(jobId, getString(message));
    }

    @Override
    protected void onPrintDelivery(Outbox.PrintDelivery delivery) {
        if (!delivery.jobId().equals(viewedPrintJob)) return;
        printDeliveryReceived = true;
        String message = switch (delivery.httpStatus()) {
            case 200 -> "assigned".equals(delivery.status())
                    ? getString(R.string.print_readback_assigned, delivery.barcode(), delivery.epc())
                    : getString(R.string.print_readback_needs_check);
            case 403 -> getString(R.string.print_readback_forbidden);
            default -> getString(R.string.print_readback_refused);
        };
        showPrintStatus(delivery.jobId(), message);
    }

    private void showPrintStatus(String jobId, String message) {
        printReadbackStatus.setText(getString(R.string.print_readback_feedback, jobId, message));
        printReadbackStatus.setVisibility(View.VISIBLE);
    }

    @Override
    protected void onContinuousBarcodeState(boolean active, boolean failed) {
        barcodeContinuous = active;
        barcodeStartFailed = failed;
        if (!isDestroyed() && !isFinishing()) renderScanStep();
    }

    @Override
    protected void onInventoryRfidTrigger() {
        if (inventoryController != null) inventoryController.onRfidTrigger();
    }

    @Override
    protected void onReceiptRfidConnecting() {
        rfidFeedback = getString(R.string.scan_rfid_connecting);
        renderScanStep();
    }

    @Override
    protected void onReceiptRfidConnected() {
        rfidFeedback = null;
        renderScanStep();
    }

    @Override
    protected void onReceiptRfidRead(String receiptId, Set<String> epcs, Exception error) {
        if (!activeReceiptId.equals(receiptId) || currentStep != Step.SCAN || previewState != null) return;
        if (error != null) rfidFeedback = getString(R.string.scan_rfid_unavailable);
        else if (epcs.isEmpty()) rfidFeedback = getString(R.string.scan_rfid_empty);
        else rfidFeedback = getString(R.string.scan_rfid_result, epcs.size(), epcs.iterator().next());
        renderScanStep();
    }

    private void refreshReceiptQueue(String receiptId) {
        if (receiptId == null || receiptId.isEmpty() || previewState != null) return;
        int nextSeq = queueRequestSeq.getOrDefault(receiptId, 0) + 1;
        queueRequestSeq.put(receiptId, nextSeq);

        readReceiptQueue(receiptId, (queue, error) -> {
            if (isDestroyed() || isFinishing()) return;
            Integer latestSeq = queueRequestSeq.get(receiptId);
            if (latestSeq == null || latestSeq != nextSeq) return;

            if (error != null || queue == null) {
                tracker.recordQueueError(receiptId,
                        "Không đọc được số lượng hàng đợi cục bộ của phiếu " + receiptId + ". Bấm “Cập nhật lượt quét” để thử lại.");
            } else {
                tracker.recordQueueCounts(receiptId, queue.pending(), queue.rejected());
            }

            if (receiptId.equals(activeReceiptId) && previewState == null) {
                renderScanStep();
            }
        });
    }

    private void restartQueuePolling() {
        stopQueuePolling();
        uiHandler.postDelayed(queuePollTask, QUEUE_POLL_MS);
    }

    private void stopQueuePolling() {
        uiHandler.removeCallbacks(queuePollTask);
    }

    @Override
    protected void onReceiptScannerConfigured(boolean ready) {
        super.onReceiptScannerConfigured(ready);
        if (isDestroyed() || isFinishing()) return;
        scannerState = ready ? ScannerState.READY : ScannerState.FAILED;
        if (ready) barcodeStartFailed = false;
        if (previewState == null) renderScanStep();
    }

    @Override
    protected void onReceiptScanSaved(String receiptId, String requestId, Exception failure) {
        if (isDestroyed() || isFinishing()) return;
        tracker.recordSaved(receiptId, requestId, failure, System.currentTimeMillis());
        if (receiptId != null && !receiptId.isEmpty()) {
            refreshReceiptQueue(receiptId);
        }
        if (previewState == null && receiptId != null && receiptId.equals(activeReceiptId)) {
            renderScanStep();
        }
    }

    @Override
    protected void onReceiptDelivery(ReceiptDelivery delivery) {
        super.onReceiptDelivery(delivery);
        if (isDestroyed() || isFinishing() || delivery == null) return;

        ReceiptScanTracker.TurnRecord record = tracker.recordDelivery(delivery, System.currentTimeMillis());
        refreshReceiptQueue(delivery.receiptId());

        if (previewState != null) return;

        if (delivery.receiptId().equals(activeReceiptId)) {
            renderScanStep();
        } else {
            // Delayed delivery for another receipt: preserve on original receipt without mutating active receipt KPIs.
            crossReceiptNotice = "Cập nhật cho phiếu " + delivery.receiptId()
                    + " (mã " + OperatorRules.shortRequestId(delivery.requestId()) + "). " + record.detail;
            renderScanStep();
        }
    }

    // =========================================================================
    // Rendering
    // =========================================================================

    private void renderAll() {
        Step shownStep = previewState != null ? previewState.step : currentStep;

        renderPreviewBanner();

        boolean inInventory = shownStep == Step.INVENTORY;

        stepDeviceContainer.setVisibility(shownStep == Step.DEVICE ? View.VISIBLE : View.GONE);
        stepReceiptContainer.setVisibility(shownStep == Step.RECEIPT ? View.VISIBLE : View.GONE);
        stepScanContainer.setVisibility(shownStep == Step.SCAN ? View.VISIBLE : View.GONE);
        if (inventoryController != null) {
            inventoryController.setScreenVisible(inInventory);
        }

        styleStepTab(tabStepDevice, shownStep == Step.DEVICE);
        styleStepTab(tabStepReceipt, shownStep == Step.RECEIPT || shownStep == Step.SCAN);
        styleStepTab(tabStepInventory, inInventory);

        renderHeader();
        renderDeviceStep();
        renderReceiptStep();
        renderScanStep();
        if (inInventory && inventoryController != null) {
            inventoryController.render();
        }
    }

    private void renderPreviewBanner() {
        boolean invPreview = inventoryController != null && inventoryController.isPreviewActive();
        if (previewState != null) {
            previewBanner.setVisibility(View.VISIBLE);
            previewBannerText.setText(getString(R.string.fmt_preview_banner, previewState.label));
            btnPreviewScenario.setVisibility(View.GONE);
        } else if (invPreview) {
            previewBanner.setVisibility(View.VISIBLE);
            previewBannerText.setText(getString(R.string.fmt_preview_banner, inventoryController.previewLabel()));
            btnPreviewScenario.setVisibility(View.VISIBLE);
        } else {
            previewBanner.setVisibility(View.GONE);
            btnPreviewScenario.setVisibility(View.GONE);
        }
    }

    private void styleStepTab(Button tab, boolean active) {
        tab.setBackgroundResource(active ? R.drawable.bg_step_active : R.drawable.bg_step_inactive);
        tab.setTextColor(ContextCompat.getColor(this, active ? R.color.accent_text : R.color.text_secondary));
        tab.setSelected(active);
    }

    private void renderHeader() {
        if (previewState != null) {
            headerDeviceLabel.setText(previewState.deviceCode);
            applyPill(headerConnPill, previewState.headerPill, previewState.headerTone);
            return;
        }
        if (inventoryController != null && inventoryController.isPreviewActive()) {
            InventoryCountGateway.DeviceContext dev = inventoryController.previewDevice();
            String label = (dev != null && dev.paired() && dev.deviceId() != null && !dev.deviceId().isEmpty())
                    ? dev.deviceId() : getString(R.string.device_code_unset);
            headerDeviceLabel.setText(label);
            if (inventoryController.isPreviewWifiConnected()) {
                applyPill(headerConnPill, getString(R.string.operator_wifi_connected), Tone.INFO);
            } else {
                applyPill(headerConnPill, getString(R.string.operator_wifi_disconnected), Tone.WARNING);
            }
            return;
        }

        var device = BuildConfig.TC22R_QR_PAIRING ? pairedReader() : null;
        headerDeviceLabel.setText(device != null ? device.deviceId() : deviceCode.isEmpty() ? getString(R.string.device_code_unset) : deviceCode);

        if (!BuildConfig.TC22R_DEVICE_AUTH && !BuildConfig.TC22R_QR_PAIRING) {
            applyPill(headerConnPill, "USB debug", Tone.INFO);
        } else if (wifiNetworks.isEmpty()) {
            applyPill(headerConnPill, getString(R.string.operator_wifi_disconnected), Tone.WARNING);
        } else {
            applyPill(headerConnPill, getString(R.string.operator_wifi_connected), Tone.INFO);
        }
    }

    private void renderDeviceStep() {
        if (previewState != null) {
            applyBanner(deviceStatusBanner, deviceStatusIcon, deviceStatusTitle, deviceStatusMessage,
                    previewState.deviceTone, previewState.deviceTitle, previewState.deviceMessage);
            deviceProgress.setVisibility(View.GONE);
            activeIdentitySummary.setText(previewState.activeIdentityText);
            deviceEndpointText.setText(R.string.fmt_device_endpoint_preview);
            inputDeviceCode.setText(previewState.deviceCode);
            inputDeviceSlot.setText(previewState.slot);
            if (previewState.derSummary != null) {
                deviceDerResultBox.setVisibility(View.VISIBLE);
                deviceDerSummaryText.setText(previewState.derSummary);
                deviceDerFingerprintText.setText(previewState.derFingerprint);
            } else {
                deviceDerResultBox.setVisibility(View.GONE);
            }
            devicePemFileInfo.setText(previewState.pemInfo != null ? previewState.pemInfo : getString(R.string.device_pem_none));
            btnActivateDevice.setEnabled(previewState.pemInfo != null);
            return;
        }

        applyBanner(deviceStatusBanner, deviceStatusIcon, deviceStatusTitle, deviceStatusMessage,
                deviceBannerTone, deviceBannerTitle, deviceBannerMessage);
        deviceProgress.setVisibility(deviceOpInFlight ? View.VISIBLE : View.GONE);

        if (BuildConfig.TC22R_QR_PAIRING) {
            View pairButton = findViewById(R.id.btnPairReader);
            boolean paired = pairedReader() != null;
            pairButton.setVisibility(paired ? View.GONE : View.VISIBLE);
            pairButton.setEnabled(!deviceOpInFlight);
            btnGoToReceiptStep.setVisibility(View.GONE);
            btnGoToInventoryStep.setVisibility(View.GONE);
            btnPrintReadback.setVisibility(paired ? View.VISIBLE : View.GONE);
            btnCheckDevice.setVisibility(View.GONE);
            return;
        }

        if (!lastActiveCheckSummary.isEmpty()) {
            activeIdentitySummary.setText(lastActiveCheckSummary);
        } else if (!activeSlot.isEmpty()) {
            activeIdentitySummary.setText(getString(R.string.fmt_active_slot_unchecked, activeSlot));
        } else {
            activeIdentitySummary.setText(getString(R.string.device_active_identity_none));
        }

        String authMode = BuildConfig.TC22R_DEVICE_AUTH ? "mTLS bật" : "USB loopback";
        deviceEndpointText.setText(getString(R.string.fmt_device_endpoint, serverOrigin(), authMode));

        if (exportedDerBytes != null && exportedDerSlot != null) {
            deviceDerResultBox.setVisibility(View.VISIBLE);
            String levelText = exportedSecurityLevel == null
                    ? "Keystore"
                    : OperatorRules.formatSecurityLevelVi(exportedSecurityLevel);
            deviceDerSummaryText.setText(getString(R.string.fmt_der_summary,
                    exportedDerSlot, String.valueOf(exportedDerBytes.length), levelText));
            deviceDerFingerprintText.setText(getString(R.string.fmt_der_fingerprint,
                    OperatorRules.formatSha256Fingerprint(exportedDerBytes)));
        } else {
            deviceDerResultBox.setVisibility(View.GONE);
        }

        if (selectedPemBytes != null && selectedPemName != null) {
            devicePemFileInfo.setText(getString(R.string.fmt_pem_selected,
                    selectedPemName, String.valueOf(selectedPemBytes.length)));
        } else {
            devicePemFileInfo.setText(getString(R.string.device_pem_none));
        }

        btnRegisterDevice.setEnabled(!deviceOpInFlight);
        btnSaveDerFile.setEnabled(!deviceOpInFlight && exportedDerBytes != null);
        btnPickPemFile.setEnabled(!deviceOpInFlight);
        btnActivateDevice.setEnabled(!deviceOpInFlight && selectedPemBytes != null);
        btnCheckDevice.setEnabled(!deviceOpInFlight);
    }

    private void renderReceiptStep() {
        btnReceiptWorkQr.setVisibility(BuildConfig.TC22R_QR_PAIRING ? View.VISIBLE : View.GONE);
        if (previewState != null && previewState.step == Step.RECEIPT) {
            if (!previewState.receiptId.equals(inputReceiptId.getText().toString())) {
                inputReceiptId.setText(previewState.receiptId);
            }
            renderRecentReceiptChips(List.of("PN-LAB-02", "PN-LAB-01"));
            return;
        }
        renderRecentReceiptChips(recentReceipts);
    }

    private void renderRecentReceiptChips(List<String> items) {
        recentReceiptsList.removeAllViews();
        if (items.isEmpty()) {
            recentReceiptsCard.setVisibility(View.GONE);
            return;
        }
        recentReceiptsCard.setVisibility(View.VISIBLE);
        int marginBottom = dp(8);
        for (int i = 0; i < items.size(); i++) {
            String code = items.get(i);
            Button btn = new Button(this);
            btn.setText(code);
            btn.setAllCaps(false);
            btn.setTextSize(14.5f);
            btn.setTypeface(android.graphics.Typeface.MONOSPACE, android.graphics.Typeface.BOLD);
            btn.setTextColor(ContextCompat.getColor(this, R.color.text_primary));
            btn.setBackgroundResource(R.drawable.bg_btn_secondary);
            btn.setMinHeight(dp(46));
            btn.setPadding(dp(12), dp(8), dp(12), dp(8));
            btn.setStateListAnimator(null);
            btn.setGravity(android.view.Gravity.START | android.view.Gravity.CENTER_VERTICAL);

            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
            );
            if (i < items.size() - 1) lp.bottomMargin = marginBottom;
            btn.setLayoutParams(lp);

            btn.setOnClickListener(v -> {
                exitPreviewIfActive();
                inputReceiptId.setText(code);
                inputReceiptId.setSelection(code.length());
                receiptValidationError.setVisibility(View.GONE);
                openReceiptForScanning(code);
            });
            recentReceiptsList.addView(btn);
        }
    }

    private void renderScanStep() {
        if (previewState != null) {
            scanEmptyReceiptBox.setVisibility(View.GONE);
            scanActiveWorkspace.setVisibility(View.VISIBLE);
            scanReceiptIdText.setText(previewState.receiptId);
            renderScannerReadiness(previewState.scannerState);
            kpiConfirmedLabel.setText(R.string.scan_kpi_confirmed_label);
            kpiConfirmedValue.setText(previewState.confirmedText);
            kpiConfirmedValue.setTextColor(colorForTone(previewState.confirmedTone));
            kpiPendingValue.setText(String.valueOf(previewState.pending));
            kpiPendingValue.setTextColor(ContextCompat.getColor(this,
                    previewState.pending > 0 ? R.color.warning_text : R.color.text_primary));
            kpiRejectedValue.setText(String.valueOf(previewState.rejected));
            kpiRejectedValue.setTextColor(ContextCompat.getColor(this,
                    previewState.rejected > 0 ? R.color.danger_text : R.color.text_primary));

            applyBanner(scanFeedbackCard, scanFeedbackIcon, scanFeedbackBadge, scanFeedbackDetail,
                    previewState.feedbackTone, previewState.feedbackTitle, previewState.feedbackDetail);
            scanRfidFeedback.setVisibility(View.GONE);
            if (previewState.feedbackMeta != null && !previewState.feedbackMeta.isEmpty()) {
                scanFeedbackMeta.setText(previewState.feedbackMeta);
                scanFeedbackMeta.setVisibility(View.VISIBLE);
            } else {
                scanFeedbackMeta.setVisibility(View.GONE);
            }
            scanOtherReceiptNotice.setVisibility(View.GONE);
            scanQueueErrorBanner.setVisibility(View.GONE);
            renderTurnsList(previewState.turns);
            btnScanBarcode.setText(R.string.scan_btn_start_barcode);
            btnScanBarcode.setEnabled(true);
            return;
        }

        if (activeReceiptId.isEmpty()) {
            scanEmptyReceiptBox.setVisibility(View.VISIBLE);
            scanActiveWorkspace.setVisibility(View.GONE);
            return;
        }

        scanEmptyReceiptBox.setVisibility(View.GONE);
        scanActiveWorkspace.setVisibility(View.VISIBLE);
        Outbox.ReceiptWork work = savedReceiptWork(activeReceiptId);
        scanReceiptIdText.setText(work == null ? activeReceiptId : activeReceiptId + "\n" + work.warehouseLabel());
        renderScannerReadiness(scannerState);

        ReceiptScanTracker.ReceiptState state = tracker.getOrCreate(activeReceiptId);

        ReceiptScanTracker.Confirmation confirmation = state.latestConfirmation;
        if (confirmation != null) {
            kpiConfirmedLabel.setText(getString(R.string.fmt_confirmed_sku, confirmation.sku()));
            kpiConfirmedValue.setText(getString(R.string.fmt_confirmed_ratio,
                    confirmation.scanned(), confirmation.expected()));
            boolean reached = confirmation.scanned() >= confirmation.expected();
            kpiConfirmedValue.setTextColor(ContextCompat.getColor(this,
                    reached ? R.color.success_text : R.color.accent_primary));
        } else {
            kpiConfirmedLabel.setText(R.string.scan_kpi_confirmed_label);
            kpiConfirmedValue.setText(getString(R.string.scan_no_confirmed_yet));
            kpiConfirmedValue.setTextColor(ContextCompat.getColor(this, R.color.text_secondary));
        }

        kpiPendingValue.setText(state.queueLoaded ? String.valueOf(state.pendingCount) : "—");
        kpiPendingValue.setTextColor(ContextCompat.getColor(this,
                state.pendingCount > 0 ? R.color.warning_text : R.color.text_primary));

        kpiRejectedValue.setText(state.queueLoaded ? String.valueOf(state.rejectedCount) : "—");
        kpiRejectedValue.setTextColor(ContextCompat.getColor(this,
                state.rejectedCount > 0 ? R.color.danger_text : R.color.text_primary));

        renderLiveScanFeedback(state);

        if (crossReceiptNotice != null && !crossReceiptNotice.isEmpty()) {
            scanOtherReceiptNotice.setText(crossReceiptNotice);
            scanOtherReceiptNotice.setVisibility(View.VISIBLE);
        } else {
            scanOtherReceiptNotice.setVisibility(View.GONE);
        }

        if (state.queueError != null && !state.queueError.isEmpty()) {
            scanQueueErrorBanner.setText(state.queueError);
            scanQueueErrorBanner.setVisibility(View.VISIBLE);
        } else {
            scanQueueErrorBanner.setVisibility(View.GONE);
        }

        renderTurnsList(state.recentTurnsNewestFirst(10));

        scanRfidFeedback.setText(rfidFeedback);
        scanRfidFeedback.setVisibility(rfidFeedback == null ? View.GONE : View.VISIBLE);
        btnScanBarcode.setText(barcodeContinuous ? R.string.scan_btn_stop_barcode : R.string.scan_btn_start_barcode);
        btnScanBarcode.setEnabled(barcodeContinuous || scannerState == ScannerState.READY);
    }

    private void renderScannerReadiness(ScannerState state) {
        if (state == ScannerState.READY) {
            scannerConfigProgress.setVisibility(View.GONE);
            btnReconfigureScanner.setVisibility(View.GONE);
            applyPill(scannerStatusPill, getString(R.string.scan_scanner_ready), Tone.SUCCESS);
        } else if (state == ScannerState.FAILED) {
            scannerConfigProgress.setVisibility(View.GONE);
            btnReconfigureScanner.setVisibility(View.VISIBLE);
            applyPill(scannerStatusPill, getString(R.string.scan_scanner_failed), Tone.WARNING);
        } else {
            scannerConfigProgress.setVisibility(View.VISIBLE);
            btnReconfigureScanner.setVisibility(View.GONE);
            applyPill(scannerStatusPill, getString(R.string.scan_scanner_configuring), Tone.INFO);
        }
    }

    private void renderLiveScanFeedback(ReceiptScanTracker.ReceiptState state) {
        if (barcodeStartFailed) {
            applyBanner(scanFeedbackCard, scanFeedbackIcon, scanFeedbackBadge, scanFeedbackDetail,
                    Tone.WARNING, getString(R.string.scan_barcode_start_failed), getString(R.string.scan_barcode_retry));
            scanFeedbackMeta.setVisibility(View.GONE);
            return;
        }

        ReceiptScanTracker.TurnRecord latest = state.latestTurn;
        if (latest != null) {
            Tone tone = toneForTurn(latest.status);
            String title = labelForTurn(latest.status);
            applyBanner(scanFeedbackCard, scanFeedbackIcon, scanFeedbackBadge, scanFeedbackDetail,
                    tone, title, latest.detail);
            scanFeedbackMeta.setText(getString(R.string.fmt_turn_meta,
                    OperatorRules.formatTimeVi(latest.updatedAtMs)));
            scanFeedbackMeta.setVisibility(View.VISIBLE);
            return;
        }

        // Reopened receipt with persisted queue items from a previous run
        if (state.queueLoaded && state.rejectedCount > 0) {
            applyBanner(scanFeedbackCard, scanFeedbackIcon, scanFeedbackBadge, scanFeedbackDetail,
                    Tone.DANGER, "Có lượt bị từ chối trong hàng đợi",
                    "Phiếu " + activeReceiptId + " có " + state.rejectedCount
                            + " lượt bị máy chủ từ chối. Kiểm tra quyền và trạng thái phiếu trên web.");
            scanFeedbackMeta.setVisibility(View.GONE);
            return;
        }
        if (state.queueLoaded && state.pendingCount > 0) {
            applyBanner(scanFeedbackCard, scanFeedbackIcon, scanFeedbackBadge, scanFeedbackDetail,
                    Tone.WARNING, "Đã lưu, chờ gửi (" + state.pendingCount + " lượt)",
                    "Phiếu " + activeReceiptId + " đang có " + state.pendingCount
                            + " lượt sẽ tự gửi khi có mạng.");
            scanFeedbackMeta.setVisibility(View.GONE);
            return;
        }

        if (scannerState == ScannerState.CONFIGURING) {
            applyBanner(scanFeedbackCard, scanFeedbackIcon, scanFeedbackBadge, scanFeedbackDetail,
                    Tone.INFO, "Đang chuẩn bị đầu quét",
                    "Đang mở đầu quét cho phiếu " + activeReceiptId + ". Chờ đầu quét sẵn sàng trước khi bấm quét.");
            scanFeedbackMeta.setVisibility(View.GONE);
            return;
        }
        if (scannerState == ScannerState.FAILED) {
            applyBanner(scanFeedbackCard, scanFeedbackIcon, scanFeedbackBadge, scanFeedbackDetail,
                    Tone.WARNING, "Chưa cấu hình được đầu quét",
                    "Đầu quét chưa phản hồi. Bấm “Thử kết nối lại” ở trên để thử lại.");
            scanFeedbackMeta.setVisibility(View.GONE);
            return;
        }

        applyBanner(scanFeedbackCard, scanFeedbackIcon, scanFeedbackBadge, scanFeedbackDetail,
                barcodeContinuous ? Tone.INFO : Tone.NEUTRAL,
                getString(barcodeContinuous ? R.string.scan_barcode_active : R.string.scan_status_idle_title),
                getString(barcodeContinuous ? R.string.scan_barcode_active_desc : R.string.scan_status_idle_desc));
        scanFeedbackMeta.setVisibility(View.GONE);
    }

    private void renderTurnsList(List<ReceiptScanTracker.TurnRecord> turns) {
        scanTurnsList.removeAllViews();
        if (turns == null || turns.isEmpty()) {
            scanTurnsEmptyText.setVisibility(View.VISIBLE);
            return;
        }
        scanTurnsEmptyText.setVisibility(View.GONE);
        LayoutInflater inflater = LayoutInflater.from(this);
        for (ReceiptScanTracker.TurnRecord turn : turns) {
            View row = inflater.inflate(R.layout.item_scan_turn, scanTurnsList, false);
            TextView pill = row.findViewById(R.id.turnStatusPill);
            TextView time = row.findViewById(R.id.turnTimeText);
            TextView detail = row.findViewById(R.id.turnDetailText);

            applyPill(pill, labelForTurn(turn.status), toneForTurn(turn.status));
            time.setText(getString(R.string.fmt_turn_time, OperatorRules.formatTimeVi(turn.updatedAtMs)));
            detail.setText(turn.detail);
            scanTurnsList.addView(row);
        }
    }

    private static Tone toneForTurn(ReceiptScanTracker.TurnStatus status) {
        switch (status) {
            case CONFIRMED: return Tone.SUCCESS;
            case SAVED_PENDING: return Tone.WARNING;
            case REJECTED:
            case LOCAL_SAVE_FAILED: return Tone.DANGER;
            default: return Tone.NEUTRAL;
        }
    }

    private static String labelForTurn(ReceiptScanTracker.TurnStatus status) {
        switch (status) {
            case CONFIRMED: return "Đã xác nhận";
            case SAVED_PENDING: return "Đã lưu, chờ gửi";
            case REJECTED: return "Bị từ chối";
            case LOCAL_SAVE_FAILED: return "Lỗi lưu cục bộ";
            default: return "Chờ đọc";
        }
    }

    private void applyPill(TextView pill, String text, Tone tone) {
        pill.setText(text);
        int bgRes;
        int colorRes;
        switch (tone) {
            case INFO:
                bgRes = R.drawable.bg_pill_info;
                colorRes = R.color.info_text;
                break;
            case SUCCESS:
                bgRes = R.drawable.bg_pill_success;
                colorRes = R.color.success_text;
                break;
            case WARNING:
                bgRes = R.drawable.bg_pill_warning;
                colorRes = R.color.warning_text;
                break;
            case DANGER:
                bgRes = R.drawable.bg_pill_danger;
                colorRes = R.color.danger_text;
                break;
            default:
                bgRes = R.drawable.bg_pill_neutral;
                colorRes = R.color.text_secondary;
                break;
        }
        pill.setBackgroundResource(bgRes);
        pill.setTextColor(ContextCompat.getColor(this, colorRes));
    }

    private void applyBanner(
            View container,
            ImageView icon,
            TextView titleView,
            TextView messageView,
            Tone tone,
            String title,
            String message
    ) {
        int bgRes;
        int iconRes;
        int titleColorRes;
        int msgColorRes;
        switch (tone) {
            case INFO:
                bgRes = R.drawable.bg_banner_info;
                iconRes = R.drawable.ic_info_blue;
                titleColorRes = R.color.info_text;
                msgColorRes = R.color.text_primary;
                break;
            case SUCCESS:
                bgRes = R.drawable.bg_banner_success;
                iconRes = R.drawable.ic_check_circle;
                titleColorRes = R.color.success_text;
                msgColorRes = R.color.text_primary;
                break;
            case WARNING:
                bgRes = R.drawable.bg_banner_warning;
                iconRes = R.drawable.ic_clock_pending;
                titleColorRes = R.color.warning_text;
                msgColorRes = R.color.text_primary;
                break;
            case DANGER:
                bgRes = R.drawable.bg_banner_danger;
                iconRes = R.drawable.ic_alert_error;
                titleColorRes = R.color.danger_text;
                msgColorRes = R.color.text_primary;
                break;
            default:
                bgRes = R.drawable.bg_card;
                iconRes = R.drawable.ic_info_blue;
                titleColorRes = R.color.text_primary;
                msgColorRes = R.color.text_secondary;
                break;
        }
        container.setBackgroundResource(bgRes);
        icon.setImageResource(iconRes);
        titleView.setText(title);
        titleView.setTextColor(ContextCompat.getColor(this, titleColorRes));
        messageView.setText(message);
        messageView.setTextColor(ContextCompat.getColor(this, msgColorRes));
    }

    private int colorForTone(Tone tone) {
        switch (tone) {
            case SUCCESS: return ContextCompat.getColor(this, R.color.success_text);
            case INFO: return ContextCompat.getColor(this, R.color.accent_primary);
            case WARNING: return ContextCompat.getColor(this, R.color.warning_text);
            case DANGER: return ContextCompat.getColor(this, R.color.danger_text);
            default: return ContextCompat.getColor(this, R.color.text_secondary);
        }
    }

    private void hideKeyboard(View anchor) {
        if (anchor == null) return;
        InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (imm != null) {
            imm.hideSoftInputFromWindow(anchor.getWindowToken(), 0);
        }
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    // =========================================================================
    // Debug-Only Preview Scenarios (Compiled out / unreachable in Release)
    // =========================================================================

    private void applyDebugPreviewFromIntent(Intent intent) {
        if (!BuildConfig.DEBUG || intent == null) return;
        String scenario = intent.getStringExtra("preview");
        if (scenario == null || scenario.isEmpty()) return;
        if ("live".equals(scenario)) {
            exitPreviewIfActive();
            renderAll();
            return;
        }
        if (scenario.toLowerCase(Locale.ROOT).startsWith("inv_") && inventoryController != null) {
            listenForReceiptBarcodes(null);
            stopQueuePolling();
            previewState = null;
            if (inventoryController.applyDebugScenario(scenario)) {
                currentStep = Step.INVENTORY;
                renderAll();
            }
            return;
        }
        PreviewState next = buildDebugPreview(scenario);
        if (next != null) {
            listenForReceiptBarcodes(null);
            stopQueuePolling();
            if (inventoryController != null) inventoryController.exitPreview();
            previewState = next;
            renderAll();
        }
    }

    private void showDebugPreviewPicker() {
        if (!BuildConfig.DEBUG) return;
        String[] labels = new String[]{
                "1. Đăng ký · Xuất DER & Sẵn sàng (HTTP 204)",
                "2. Đăng ký · Đổi chứng chỉ lỗi 401 (giữ danh tính cũ)",
                "3. Chọn phiếu · PN-LAB-02",
                "4. Quét · Vừa mở phiếu (Chưa có kết quả · 0 · 0)",
                "5. Quét · Mất Wi‑Fi, có 2 lượt chờ (1/5 · 2 · 0)",
                "6. Quét · Nối lại và nhận ACK (3/5 · 0 · 0)",
                "7. Quét · Lượt ngoài quyền HTTP 403 (3/5 · 0 · 1)",
                "8. Kiểm kê RFID · Xem trước tương tác (KHO-TRUNG)",
                "Quay về dữ liệu thật (tắt xem trước)"
        };
        String[] keys = new String[]{
                "device_ready",
                "device_rotate_fail",
                "select_receipt",
                "scan_opened",
                "scan_offline_pending",
                "scan_online_ack",
                "scan_rejected_403",
                "inv_open_form",
                "live"
        };
        new AlertDialog.Builder(this)
                .setTitle("Xem trước trạng thái mẫu (debug)")
                .setItems(labels, (dialog, which) -> {
                    String key = keys[which];
                    if ("live".equals(key)) {
                        exitPreviewIfActive();
                    } else if (key.startsWith("inv_") && inventoryController != null) {
                        listenForReceiptBarcodes(null);
                        stopQueuePolling();
                        previewState = null;
                        deviceSlotError.setVisibility(View.GONE);
                        receiptValidationError.setVisibility(View.GONE);
                        inventoryController.startInteractivePreview();
                        currentStep = Step.INVENTORY;
                    } else {
                        listenForReceiptBarcodes(null);
                        stopQueuePolling();
                        if (inventoryController != null) inventoryController.exitPreview();
                        previewState = buildDebugPreview(key);
                        deviceSlotError.setVisibility(View.GONE);
                        receiptValidationError.setVisibility(View.GONE);
                    }
                    renderAll();
                })
                .setNegativeButton("Đóng", null)
                .show();
    }

    private PreviewState buildDebugPreview(String key) {
        if (!BuildConfig.DEBUG) return null;
        long now = System.currentTimeMillis();
        switch (key.toLowerCase(Locale.ROOT)) {
            case "device_ready":
                return new PreviewState(
                        "Đăng ký sẵn sàng · TC22-LAB-01",
                        Step.DEVICE,
                        "TC22-LAB-01",
                        "lab-a",
                        "lab-a",
                        "Khe lab-a · Sẵn sàng (HTTP 204) lúc " + OperatorRules.formatTimeVi(now),
                        Tone.SUCCESS,
                        "Sẵn sàng",
                        Tone.SUCCESS,
                        "Sẵn sàng (HTTP 204)",
                        "Kết nối HTTPS mTLS hợp lệ. Thiết bị TC22-LAB-01 đã sẵn sàng chọn phiếu nhập và quét barcode.",
                        "Khe lab-a · 442 byte · Mức bảo mật: TEE (phần cứng tin cậy)",
                        "SHA-256 DER: 4A:91:C2:18:7F:0B:33:E1:64:29:A8:5D:90:12:4C:7E",
                        "Tệp đã chọn: tc22r-lab-a.issued.pem (2.418 byte)",
                        "PN-LAB-02",
                        ScannerState.READY,
                        getString(R.string.scan_no_confirmed_yet),
                        Tone.NEUTRAL,
                        0,
                        0,
                        Tone.NEUTRAL,
                        "",
                        "",
                        null,
                        List.of()
                );

            case "device_rotate_fail":
                return new PreviewState(
                        "Đổi chứng chỉ lỗi 401 · giữ danh tính cũ",
                        Step.DEVICE,
                        "TC22-LAB-01",
                        "lab-b",
                        "lab-a",
                        "Khe lab-a · Sẵn sàng (HTTP 204) lúc " + OperatorRules.formatTimeVi(now)
                                + " — danh tính cũ vẫn đang hoạt động.",
                        Tone.SUCCESS,
                        "Sẵn sàng",
                        Tone.DANGER,
                        "Kích hoạt chứng chỉ thất bại",
                        "Chứng chỉ mới bị máy chủ từ chối quyền (HTTP 401). Kiểm tra tệp PEM đã chọn và xác nhận quản trị viên đã cấp quyền cho dấu vân tay chứng chỉ mới. Danh tính cũ (nếu có) vẫn được giữ nguyên.",
                        "Khe lab-b · 442 byte · Mức bảo mật: TEE (phần cứng tin cậy)",
                        "SHA-256 DER: 9C:34:B1:77:2E:80:19:F4:55:6A:0D:C8:31:74:2B:9E",
                        "Tệp đã chọn: tc22r-lab-b-unauth.pem (2.390 byte)",
                        "PN-LAB-02",
                        ScannerState.READY,
                        getString(R.string.scan_no_confirmed_yet),
                        Tone.NEUTRAL,
                        0,
                        0,
                        Tone.NEUTRAL,
                        "",
                        "",
                        null,
                        List.of()
                );

            case "select_receipt":
                return new PreviewState(
                        "Chọn phiếu · PN-LAB-02",
                        Step.RECEIPT,
                        "TC22-LAB-01",
                        "lab-a",
                        "lab-a",
                        "Khe lab-a · Sẵn sàng (HTTP 204)",
                        Tone.SUCCESS,
                        "Sẵn sàng",
                        Tone.SUCCESS,
                        "Sẵn sàng (HTTP 204)",
                        "",
                        null,
                        null,
                        null,
                        "PN-LAB-02",
                        ScannerState.READY,
                        getString(R.string.scan_no_confirmed_yet),
                        Tone.NEUTRAL,
                        0,
                        0,
                        Tone.NEUTRAL,
                        "",
                        "",
                        null,
                        List.of()
                );

            case "scan_opened":
                return new PreviewState(
                        "Vừa mở phiếu · PN-LAB-02",
                        Step.SCAN,
                        "TC22-LAB-01",
                        "lab-a",
                        "lab-a",
                        "Khe lab-a · Sẵn sàng (HTTP 204)",
                        Tone.SUCCESS,
                        "Sẵn sàng",
                        Tone.SUCCESS,
                        "Sẵn sàng (HTTP 204)",
                        "",
                        null,
                        null,
                        null,
                        "PN-LAB-02",
                        ScannerState.READY,
                        getString(R.string.scan_no_confirmed_yet),
                        Tone.NEUTRAL,
                        0,
                        0,
                        Tone.NEUTRAL,
                        "Sẵn sàng quét",
                        "Hàng đợi cục bộ hiện bằng 0 nhưng chưa có phản hồi xác nhận từ máy chủ cho phiếu PN-LAB-02. Bấm “Quét mã vạch” để đọc tem DEVONE-L1-07.",
                        null,
                        List.of()
                );

            case "scan_offline_pending":
                return new PreviewState(
                        "Mất Wi‑Fi · chờ gửi 2 lượt",
                        Step.SCAN,
                        "TC22-LAB-01",
                        "lab-a",
                        "lab-a",
                        "Khe lab-a · Mất Wi‑Fi",
                        Tone.WARNING,
                        "Mất Wi‑Fi",
                        Tone.WARNING,
                        "Đang chờ kết nối Wi‑Fi",
                        "",
                        null,
                        null,
                        null,
                        "PN-LAB-02",
                        ScannerState.READY,
                        "1/5",
                        Tone.INFO,
                        2,
                        0,
                        Tone.WARNING,
                        "Đã lưu, chờ gửi",
                        "Đã lưu cục bộ mã DEVONE-L1-07 vào hàng đợi ngoại tuyến (2 lượt chờ). Sẽ tự gửi bù cùng mã yêu cầu khi Wi‑Fi trở lại.",
                        "Mã lượt: 7ba7591d…72e0 · " + OperatorRules.formatTimeVi(now) + " (UTC+7)",
                        Arrays.asList(
                                new ReceiptScanTracker.TurnRecord(
                                        "PN-LAB-02",
                                        "9e41b02c-7d2a-4c11-8f21-108a41e9c203",
                                        ReceiptScanTracker.TurnStatus.SAVED_PENDING,
                                        null,
                                        null,
                                        null,
                                        "Đã lưu cục bộ (DEVONE-L1-07), đang chờ Wi‑Fi gửi bù.",
                                        now
                                ),
                                new ReceiptScanTracker.TurnRecord(
                                        "PN-LAB-02",
                                        "7ba7591d-9b3b-4f1f-ae7f-60470e5372e0",
                                        ReceiptScanTracker.TurnStatus.SAVED_PENDING,
                                        null,
                                        null,
                                        null,
                                        "Đã lưu cục bộ (DEVONE-L1-07), đang chờ Wi‑Fi gửi bù.",
                                        now - 12_000L
                                ),
                                new ReceiptScanTracker.TurnRecord(
                                        "PN-LAB-02",
                                        "3c14a810-4b88-41b2-9a10-2910b7d11a01",
                                        ReceiptScanTracker.TurnStatus.CONFIRMED,
                                        200,
                                        1,
                                        5,
                                        "Máy chủ xác nhận: 1/5 (HTTP 200).",
                                        now - 65_000L
                                )
                        )
                );

            case "scan_online_ack":
                return new PreviewState(
                        "Nối lại Wi‑Fi · nhận ACK 3/5",
                        Step.SCAN,
                        "TC22-LAB-01",
                        "lab-a",
                        "lab-a",
                        "Khe lab-a · Sẵn sàng (HTTP 204)",
                        Tone.SUCCESS,
                        "Sẵn sàng",
                        Tone.SUCCESS,
                        "Sẵn sàng (HTTP 204)",
                        "",
                        null,
                        null,
                        null,
                        "PN-LAB-02",
                        ScannerState.READY,
                        "3/5",
                        Tone.SUCCESS,
                        0,
                        0,
                        Tone.SUCCESS,
                        "Đã xác nhận",
                        "Máy chủ xác nhận: 3/5 (HTTP 200) sau khi gửi bù hàng đợi ngoại tuyến. Hàng đợi chờ gửi về 0.",
                        "Mã lượt: 9e41b02c…c203 · " + OperatorRules.formatTimeVi(now) + " (UTC+7)",
                        Arrays.asList(
                                new ReceiptScanTracker.TurnRecord(
                                        "PN-LAB-02",
                                        "9e41b02c-7d2a-4c11-8f21-108a41e9c203",
                                        ReceiptScanTracker.TurnStatus.CONFIRMED,
                                        200,
                                        3,
                                        5,
                                        "Máy chủ xác nhận: 3/5 (HTTP 200).",
                                        now
                                ),
                                new ReceiptScanTracker.TurnRecord(
                                        "PN-LAB-02",
                                        "7ba7591d-9b3b-4f1f-ae7f-60470e5372e0",
                                        ReceiptScanTracker.TurnStatus.CONFIRMED,
                                        200,
                                        2,
                                        5,
                                        "Máy chủ xác nhận: 2/5 (HTTP 200).",
                                        now - 2_000L
                                )
                        )
                );

            case "scan_rejected_403":
                return new PreviewState(
                        "Lượt ngoài quyền HTTP 403",
                        Step.SCAN,
                        "TC22-LAB-01",
                        "lab-a",
                        "lab-a",
                        "Khe lab-a · Sẵn sàng (HTTP 204)",
                        Tone.SUCCESS,
                        "Sẵn sàng",
                        Tone.SUCCESS,
                        "Sẵn sàng (HTTP 204)",
                        "",
                        null,
                        null,
                        null,
                        "PN-LAB-02",
                        ScannerState.READY,
                        "3/5",
                        Tone.INFO,
                        0,
                        1,
                        Tone.DANGER,
                        "Bị từ chối",
                        OperatorRules.mapDeliveryRejectionVi(403),
                        "Mã lượt: d0fb3f6b…fdf9 · " + OperatorRules.formatTimeVi(now) + " (UTC+7)",
                        Arrays.asList(
                                new ReceiptScanTracker.TurnRecord(
                                        "PN-LAB-02",
                                        "d0fb3f6b-1334-4cae-96a4-cc43d4befdf9",
                                        ReceiptScanTracker.TurnStatus.REJECTED,
                                        403,
                                        null,
                                        null,
                                        OperatorRules.mapDeliveryRejectionVi(403),
                                        now
                                ),
                                new ReceiptScanTracker.TurnRecord(
                                        "PN-LAB-02",
                                        "9e41b02c-7d2a-4c11-8f21-108a41e9c203",
                                        ReceiptScanTracker.TurnStatus.CONFIRMED,
                                        200,
                                        3,
                                        5,
                                        "Máy chủ xác nhận: 3/5 (HTTP 200).",
                                        now - 30_000L
                                )
                        )
                );

            default:
                return null;
        }
    }
}
