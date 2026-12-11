package vn.devone.htmart.tc22poc;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.core.content.ContextCompat;

import java.util.Locale;

/**
 * UI controller and renderer for the TC22R RFID Inventory Count screen
 * ({@code view_step_inventory.xml}).
 *
 * Keeps all view binding, rendering, validation, polling, and debug fixture
 * preview scenarios modular and cleanly decoupled from {@link OperatorActivity}.
 */
final class InventoryCountViewController {
    private static final long RELOAD_POLL_MS = 4000L;

    interface Host {
        void onRequestGoToPairing();
        void onInventoryUiChanged();
        void onRequestExitPreview();
        void onInventoryTriggerAvailable(boolean available);
        void scanInventoryWhileHeld(String countId, java.util.function.BiConsumer<Outbox.InventoryScan, Exception> completion);
    }

    private enum Tone { NEUTRAL, INFO, SUCCESS, WARNING, DANGER }

    private final Activity activity;
    private final Host host;
    private final InventoryCountGateway liveGateway;
    private final InventoryCountFixtureGateway fixtureGateway;
    private final InventoryCountState state = new InventoryCountState();
    private final Handler uiHandler = new Handler(Looper.getMainLooper());

    private boolean previewActive;
    private String previewLabel = "";
    private boolean screenVisible;
    private boolean foregroundResumed;
    private String staleRaceInfoNote = "";

    // Views
    private final View rootContainer;
    private final View unpairedContainer;
    private final Button btnGoPair;

    private final ScrollView openFormContainer;
    private final TextView formWarehouseValue;
    private final TextView formDeviceMeta;
    private final TextView countLengthCounter;
    private final EditText inputCountId;
    private final TextView validationError;
    private final ProgressBar openProgress;
    private final Button btnOpenSession;
    private final View formErrorBanner;
    private final TextView formErrorTitle;
    private final TextView formErrorMessage;
    private final Button btnFormAction;

    private final View activeWorkspace;
    private final TextView sessionIdText;
    private final TextView sessionStatusPill;
    private final TextView sessionWarehouseText;
    private final TextView syncedAtText;
    private final TextView expectedValue;
    private final TextView observedValue;
    private final TextView zeroExpectedNote;
    private final TextView matchedValue;
    private final TextView missingLabel;
    private final TextView missingValue;
    private final TextView extraValue;
    private final TextView unknownValue;
    private final TextView unknownBreakdown;
    private final TextView pendingBatchesValue;
    private final TextView rejectedBatchesValue;
    private final View feedbackBanner;
    private final TextView feedbackTitle;
    private final TextView feedbackMessage;
    private final ProgressBar feedbackProgress;
    private final Button btnFeedbackAction;
    private final View bottomDock;
    private final Button btnScanRfid;
    private final Button btnReloadCount;
    private final Button btnSwitchSession;

    private final Runnable syncPollTask = new Runnable() {
        @Override
        public void run() {
            if (!foregroundResumed || !screenVisible || previewActive) return;
            InventoryCountState.SessionMemory active = state.activeSession();
            if (active != null
                    && active.lastConfirmed != null
                    && !state.isReloadingActive()
                    && !state.isScanningRfid()
                    && (active.effectivePendingBatches() > 0
                    || state.activeFeedbackKind() == InventoryCountState.FeedbackKind.OFFLINE_CACHED)) {
                reloadActiveSession(true);
            }
            uiHandler.postDelayed(this, RELOAD_POLL_MS);
        }
    };

    InventoryCountViewController(
            Activity activity,
            View root,
            InventoryCountGateway liveGateway,
            Host host
    ) {
        this.activity = activity;
        this.liveGateway = liveGateway;
        this.host = host;
        this.fixtureGateway = BuildConfig.DEBUG ? new InventoryCountFixtureGateway() : null;

        this.rootContainer = root;
        this.unpairedContainer = root.findViewById(R.id.invUnpairedContainer);
        this.btnGoPair = root.findViewById(R.id.btnInvGoPair);

        this.openFormContainer = root.findViewById(R.id.invOpenFormContainer);
        this.formWarehouseValue = root.findViewById(R.id.invFormWarehouseValue);
        this.formDeviceMeta = root.findViewById(R.id.invFormDeviceMeta);
        this.countLengthCounter = root.findViewById(R.id.invCountLengthCounter);
        this.inputCountId = root.findViewById(R.id.inputInventoryCountId);
        this.validationError = root.findViewById(R.id.invValidationError);
        this.openProgress = root.findViewById(R.id.invOpenProgress);
        this.btnOpenSession = root.findViewById(R.id.btnOpenInventorySession);
        this.formErrorBanner = root.findViewById(R.id.invFormErrorBanner);
        this.formErrorTitle = root.findViewById(R.id.invFormErrorTitle);
        this.formErrorMessage = root.findViewById(R.id.invFormErrorMessage);
        this.btnFormAction = root.findViewById(R.id.btnInvFormAction);

        this.activeWorkspace = root.findViewById(R.id.invActiveWorkspace);
        this.sessionIdText = root.findViewById(R.id.invSessionIdText);
        this.sessionStatusPill = root.findViewById(R.id.invSessionStatusPill);
        this.sessionWarehouseText = root.findViewById(R.id.invSessionWarehouseText);
        this.syncedAtText = root.findViewById(R.id.invSyncedAtText);
        this.expectedValue = root.findViewById(R.id.invExpectedValue);
        this.observedValue = root.findViewById(R.id.invObservedValue);
        this.zeroExpectedNote = root.findViewById(R.id.invZeroExpectedNote);
        this.matchedValue = root.findViewById(R.id.invMatchedValue);
        this.missingLabel = root.findViewById(R.id.invMissingLabel);
        this.missingValue = root.findViewById(R.id.invMissingValue);
        this.extraValue = root.findViewById(R.id.invExtraValue);
        this.unknownValue = root.findViewById(R.id.invUnknownValue);
        this.unknownBreakdown = root.findViewById(R.id.invUnknownBreakdown);
        this.pendingBatchesValue = root.findViewById(R.id.invPendingBatchesValue);
        this.rejectedBatchesValue = root.findViewById(R.id.invRejectedBatchesValue);
        this.feedbackBanner = root.findViewById(R.id.invFeedbackBanner);
        this.feedbackTitle = root.findViewById(R.id.invFeedbackTitle);
        this.feedbackMessage = root.findViewById(R.id.invFeedbackMessage);
        this.feedbackProgress = root.findViewById(R.id.invFeedbackProgress);
        this.btnFeedbackAction = root.findViewById(R.id.btnInvFeedbackAction);
        this.bottomDock = root.findViewById(R.id.invBottomDock);
        this.btnScanRfid = root.findViewById(R.id.btnScanInventoryRfid);
        this.btnReloadCount = root.findViewById(R.id.btnReloadInventoryCount);
        this.btnSwitchSession = root.findViewById(R.id.btnSwitchInventorySession);

        bindListeners();
        updateCountLengthCounter("");
    }

    View bottomDockView() {
        return bottomDock;
    }

    boolean isPreviewActive() {
        return previewActive;
    }

    String previewLabel() {
        return previewLabel;
    }

    InventoryCountGateway.DeviceContext previewDevice() {
        return previewActive && fixtureGateway != null ? fixtureGateway.currentDevice() : null;
    }

    boolean isPreviewWifiConnected() {
        return fixtureGateway != null && fixtureGateway.isWifiConnected();
    }

    private InventoryCountGateway gateway() {
        return previewActive && fixtureGateway != null ? fixtureGateway : liveGateway;
    }

    void setScreenVisible(boolean visible) {
        boolean changed = this.screenVisible != visible;
        this.screenVisible = visible;
        rootContainer.setVisibility(visible ? View.VISIBLE : View.GONE);
        if (!changed) return;
        if (visible) {
            render();
            if (foregroundResumed && !previewActive) {
                restartSyncPolling();
                if (state.hasActiveSession() && !state.isReloadingActive()) {
                    reloadActiveSession(true);
                }
            }
        } else {
            host.onInventoryTriggerAvailable(false);
            stopSyncPolling();
        }
    }

    void onResume() {
        foregroundResumed = true;
        if (screenVisible) {
            render();
            if (!previewActive) {
                restartSyncPolling();
                if (state.hasActiveSession() && !state.isReloadingActive()) {
                    reloadActiveSession(true);
                }
            }
        }
    }

    void onPause() {
        foregroundResumed = false;
        host.onInventoryTriggerAvailable(false);
        stopSyncPolling();
    }

    void onDestroy() {
        stopSyncPolling();
        uiHandler.removeCallbacksAndMessages(null);
    }

    void onWifiConnected() {
        if (!screenVisible || !foregroundResumed || previewActive) return;
        if (state.hasActiveSession() && !state.isReloadingActive() && !state.isScanningRfid()) {
            reloadActiveSession(true);
        }
    }

    void onPairingScopeChanged() {
        if (previewActive) return;
        state.resetAll();
        inputCountId.setText("");
        validationError.setVisibility(View.GONE);
        if (screenVisible) render();
    }

    void exitPreview() {
        if (!previewActive) return;
        previewActive = false;
        previewLabel = "";
        staleRaceInfoNote = "";
        if (fixtureGateway != null) fixtureGateway.resetFixtures();
        state.resetAll();
        inputCountId.setText("");
        validationError.setVisibility(View.GONE);
        render();
    }

    private void bindListeners() {
        btnGoPair.setOnClickListener(v -> {
            if (previewActive) host.onRequestExitPreview();
            host.onRequestGoToPairing();
        });

        inputCountId.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) {
                updateCountLengthCounter(s.toString());
                boolean tooLong = s.length() > OperatorRules.MAX_INVENTORY_COUNT_LENGTH;
                validationError.setVisibility(tooLong ? View.VISIBLE : View.GONE);
                if (tooLong) validationError.setText(R.string.inv_err_too_long_count_id);
                if (state.formErrorKind() != InventoryCountState.ErrorKind.NONE) {
                    state.clearFormError();
                    renderOpenFormError();
                }
            }
        });

        inputCountId.setOnFocusChangeListener((v, hasFocus) -> {
            if (hasFocus) {
                uiHandler.postDelayed(() -> openFormContainer.smoothScrollTo(0, btnOpenSession.getBottom()), 350L);
            }
        });
        inputCountId.setOnClickListener(v ->
                uiHandler.postDelayed(() -> openFormContainer.smoothScrollTo(0, btnOpenSession.getBottom()), 350L));

        inputCountId.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_GO
                    || actionId == EditorInfo.IME_ACTION_DONE
                    || (event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER && event.getAction() == KeyEvent.ACTION_DOWN)) {
                handleOpenSessionFromInput();
                return true;
            }
            return false;
        });

        btnOpenSession.setOnClickListener(v -> handleOpenSessionFromInput());

        btnFormAction.setOnClickListener(v -> {
            InventoryCountState.ErrorKind kind = state.formErrorKind();
            if (kind == InventoryCountState.ErrorKind.PAIRING_EXPIRED || kind == InventoryCountState.ErrorKind.UNPAIRED) {
                if (previewActive) host.onRequestExitPreview();
                host.onRequestGoToPairing();
            } else {
                handleOpenSessionFromInput();
            }
        });

        btnScanRfid.setOnClickListener(v -> scanRfid(false));
        btnReloadCount.setOnClickListener(v -> reloadActiveSession(false));
        btnSwitchSession.setOnClickListener(v -> handleSwitchSession());

        btnFeedbackAction.setOnClickListener(v -> {
            if (state.activeFeedbackKind() == InventoryCountState.FeedbackKind.PAIRING_EXPIRED) {
                if (previewActive) host.onRequestExitPreview();
                host.onRequestGoToPairing();
            }
        });
    }

    private void updateCountLengthCounter(String value) {
        countLengthCounter.setText(activity.getString(
                R.string.fmt_length_counter, value.length(), OperatorRules.MAX_INVENTORY_COUNT_LENGTH));
    }

    private void handleOpenSessionFromInput() {
        if (state.isLoadingSession()) return;
        String exactCountId = inputCountId.getText().toString();
        if (exactCountId.isEmpty()) {
            validationError.setText(R.string.inv_err_empty_count_id);
            validationError.setVisibility(View.VISIBLE);
            inputCountId.requestFocus();
            return;
        }
        if (!OperatorRules.isValidInventoryCountId(exactCountId)) {
            validationError.setText(exactCountId.length() > OperatorRules.MAX_INVENTORY_COUNT_LENGTH
                    ? R.string.inv_err_too_long_count_id : R.string.inv_err_invalid_count_id);
            validationError.setVisibility(View.VISIBLE);
            inputCountId.requestFocus();
            return;
        }
        validationError.setVisibility(View.GONE);
        hideKeyboard(inputCountId);
        staleRaceInfoNote = "";
        openSession(exactCountId);
    }

    private void openSession(String countId) {
        int seq = state.beginLoad(countId, false);
        render();
        gateway().loadInventoryCount(countId, (count, error) -> {
            if (activity.isDestroyed() || activity.isFinishing()) return;
            boolean applied;
            if (error == null && count != null) {
                applied = state.completeLoadSuccess(countId, seq, count, System.currentTimeMillis());
            } else {
                applied = state.completeLoadFailure(countId, seq, error);
            }
            if (applied) {
                render();
                host.onInventoryUiChanged();
            }
        });
    }

    private void reloadActiveSession(boolean silentAuto) {
        String countId = state.activeCountId();
        if (countId.isEmpty() || state.isReloadingActive() || state.isScanningRfid()) return;
        if (!silentAuto) staleRaceInfoNote = "";
        int seq = state.beginLoad(countId, true);
        render();
        gateway().loadInventoryCount(countId, (count, error) -> {
            if (activity.isDestroyed() || activity.isFinishing()) return;
            boolean applied;
            if (error == null && count != null) {
                applied = state.completeLoadSuccess(countId, seq, count, System.currentTimeMillis());
            } else {
                applied = state.completeLoadFailure(countId, seq, error);
            }
            if (applied) {
                render();
                host.onInventoryUiChanged();
            }
        });
    }

    void onRfidTrigger() {
        if (screenVisible && foregroundResumed && !previewActive) scanRfid(true);
    }

    private void scanRfid(boolean held) {
        String countId = state.activeCountId();
        if (countId.isEmpty()) return;
        int scanSeq = state.beginScan();
        if (scanSeq < 0) return;
        boolean hadPending = state.activeSession().effectivePendingBatches() > 0;
        staleRaceInfoNote = "";
        render();

        InventoryCountGateway gw = gateway();
        java.util.function.BiConsumer<Outbox.InventoryScan, Exception> completed = (scan, error) -> {
            if (activity.isDestroyed() || activity.isFinishing()) return;
            boolean online = gw.isWifiConnected();
            boolean applied = state.completeScanResult(countId, scanSeq, scan, error, online);
            if (!applied) return;
            render();
            if (error == null && scan != null && (hadPending || scan.epcCount() > 0 || scan.queue().pending() > 0)) {
                // Local save confirmed; immediately attempt server reload to get fresh confirmed counts.
                reloadActiveSession(true);
            }
        };
        if (held) host.scanInventoryWhileHeld(countId, completed);
        else gw.scanInventoryEpcs(countId, completed);
    }

    private void handleSwitchSession() {
        String previousId = state.activeCountId();
        staleRaceInfoNote = "";
        state.switchSession();
        if (!previousId.isEmpty() && inputCountId.getText().length() == 0) {
            inputCountId.setText(previousId);
            inputCountId.setSelection(previousId.length());
        }
        render();
        inputCountId.requestFocus();
    }

    private void restartSyncPolling() {
        stopSyncPolling();
        uiHandler.postDelayed(syncPollTask, RELOAD_POLL_MS);
    }

    private void stopSyncPolling() {
        uiHandler.removeCallbacks(syncPollTask);
    }

    // =========================================================================
    // Rendering
    // =========================================================================

    void render() {
        InventoryCountGateway.DeviceContext device = gateway().currentDevice();
        host.onInventoryTriggerAvailable(screenVisible && foregroundResumed && !previewActive
                && device != null && device.paired() && (state.canScan() || state.isScanningRfid()));
        if (device == null || !device.paired()) {
            unpairedContainer.setVisibility(View.VISIBLE);
            openFormContainer.setVisibility(View.GONE);
            activeWorkspace.setVisibility(View.GONE);
            return;
        }

        if (!state.hasActiveSession()) {
            unpairedContainer.setVisibility(View.GONE);
            openFormContainer.setVisibility(View.VISIBLE);
            activeWorkspace.setVisibility(View.GONE);
            renderOpenForm(device);
            return;
        }

        unpairedContainer.setVisibility(View.GONE);
        openFormContainer.setVisibility(View.GONE);
        activeWorkspace.setVisibility(View.VISIBLE);
        renderActiveWorkspace(device);
    }

    private void renderOpenForm(InventoryCountGateway.DeviceContext device) {
        formWarehouseValue.setText(device.displayWarehouse());
        if (device.deviceId() != null && !device.deviceId().isEmpty()) {
            formDeviceMeta.setText(activity.getString(R.string.inv_fmt_device_meta, device.deviceId()));
            formDeviceMeta.setVisibility(View.VISIBLE);
        } else {
            formDeviceMeta.setVisibility(View.GONE);
        }

        boolean loading = state.isLoadingSession();
        inputCountId.setEnabled(!loading);
        btnOpenSession.setEnabled(!loading);
        btnOpenSession.setText(loading ? R.string.inv_btn_opening_session : R.string.inv_btn_open_session);
        openProgress.setVisibility(loading ? View.VISIBLE : View.GONE);

        renderOpenFormError();
    }

    private void renderOpenFormError() {
        InventoryCountState.ErrorKind kind = state.formErrorKind();
        if (kind == InventoryCountState.ErrorKind.NONE) {
            formErrorBanner.setVisibility(View.GONE);
            return;
        }
        formErrorBanner.setVisibility(View.VISIBLE);
        switch (kind) {
            case NOT_FOUND:
                applyBanner(formErrorBanner, formErrorTitle, formErrorMessage,
                        Tone.WARNING,
                        activity.getString(R.string.inv_err_not_found_title),
                        activity.getString(R.string.inv_err_not_found_desc));
                btnFormAction.setVisibility(View.GONE);
                break;
            case FORBIDDEN_WAREHOUSE:
                applyBanner(formErrorBanner, formErrorTitle, formErrorMessage,
                        Tone.DANGER,
                        activity.getString(R.string.inv_err_forbidden_title),
                        activity.getString(R.string.inv_err_forbidden_desc));
                btnFormAction.setVisibility(View.GONE);
                break;
            case PAIRING_EXPIRED:
                applyBanner(formErrorBanner, formErrorTitle, formErrorMessage,
                        Tone.DANGER,
                        activity.getString(R.string.inv_err_pairing_expired_title),
                        activity.getString(R.string.inv_err_pairing_expired_form_desc));
                btnFormAction.setText(R.string.device_pair_reader);
                btnFormAction.setVisibility(View.VISIBLE);
                break;
            case LICENSE_EXPIRED:
                applyBanner(formErrorBanner, formErrorTitle, formErrorMessage,
                        Tone.DANGER,
                        activity.getString(R.string.inv_err_license_expired_title),
                        activity.getString(R.string.inv_err_license_expired_form_desc));
                btnFormAction.setText(R.string.inv_btn_retry);
                btnFormAction.setVisibility(View.VISIBLE);
                break;
            case PERMISSION_GENERIC:
                applyBanner(formErrorBanner, formErrorTitle, formErrorMessage,
                        Tone.DANGER,
                        activity.getString(R.string.inv_err_permission_generic_title),
                        activity.getString(R.string.inv_err_permission_generic_form_desc));
                btnFormAction.setText(R.string.inv_btn_retry);
                btnFormAction.setVisibility(View.VISIBLE);
                break;
            case OFFLINE:
                applyBanner(formErrorBanner, formErrorTitle, formErrorMessage,
                        Tone.WARNING,
                        activity.getString(R.string.inv_err_offline_open_title),
                        activity.getString(R.string.inv_err_offline_open_desc));
                btnFormAction.setText(R.string.inv_btn_retry);
                btnFormAction.setVisibility(View.VISIBLE);
                break;
            default:
                applyBanner(formErrorBanner, formErrorTitle, formErrorMessage,
                        Tone.DANGER,
                        activity.getString(R.string.inv_err_server_title),
                        activity.getString(R.string.inv_err_server_desc));
                btnFormAction.setText(R.string.inv_btn_retry);
                btnFormAction.setVisibility(View.VISIBLE);
                break;
        }
    }

    private void renderActiveWorkspace(InventoryCountGateway.DeviceContext device) {
        InventoryCountState.SessionMemory mem = state.activeSession();
        if (mem == null || mem.lastConfirmed == null) return;
        Outbox.InventoryCount count = mem.lastConfirmed;
        boolean posted = mem.isPosted();
        boolean open = mem.isOpen();

        sessionIdText.setText(count.id());
        String warehouseDisplay = device.displayWarehouse().isEmpty()
                ? count.warehouseId() : device.displayWarehouse();
        sessionWarehouseText.setText(activity.getString(R.string.inv_fmt_session_warehouse, warehouseDisplay));

        if (posted) {
            applyPill(sessionStatusPill, activity.getString(R.string.inv_status_posted), Tone.NEUTRAL);
        } else {
            applyPill(sessionStatusPill, activity.getString(R.string.inv_status_open), Tone.SUCCESS);
        }

        if (state.activeFeedbackKind() == InventoryCountState.FeedbackKind.OFFLINE_CACHED
                || state.activeFeedbackKind() == InventoryCountState.FeedbackKind.SCAN_SAVED_OFFLINE) {
            syncedAtText.setText(R.string.inv_synced_cached_note);
        } else if (mem.lastConfirmedAtMs > 0) {
            syncedAtText.setText(activity.getString(
                    R.string.inv_fmt_synced_at, OperatorRules.formatTimeVi(mem.lastConfirmedAtMs)));
        } else {
            syncedAtText.setText("");
        }

        // Primary metrics
        expectedValue.setText(String.valueOf(count.expectedCount()));
        observedValue.setText(String.valueOf(count.observedCount()));
        boolean allMatched = count.expectedCount() > 0 && count.matchedCount() >= count.expectedCount() && count.missingCount() == 0;
        observedValue.setTextColor(ContextCompat.getColor(activity,
                allMatched ? R.color.success_text : R.color.accent_primary));

        zeroExpectedNote.setVisibility(open && count.expectedCount() == 0 ? View.VISIBLE : View.GONE);

        // Secondary metrics
        matchedValue.setText(String.valueOf(count.matchedCount()));
        matchedValue.setTextColor(ContextCompat.getColor(activity,
                count.matchedCount() > 0 ? R.color.success_text : R.color.text_primary));

        missingLabel.setText(posted ? R.string.inv_metric_missing_posted : R.string.inv_metric_missing_open);
        missingValue.setText(String.valueOf(count.missingCount()));
        missingValue.setTextColor(ContextCompat.getColor(activity,
                count.missingCount() > 0 ? R.color.warning_text : R.color.text_primary));

        extraValue.setText(String.valueOf(count.extraCount()));
        extraValue.setTextColor(ContextCompat.getColor(activity,
                count.extraCount() > 0 ? R.color.info_text : R.color.text_primary));

        int unknownTotal = count.unknownEpcCount() + count.unknownBarcodeCount();
        unknownValue.setText(String.valueOf(unknownTotal));
        unknownValue.setTextColor(ContextCompat.getColor(activity,
                unknownTotal > 0 ? R.color.danger_text : R.color.text_primary));
        if (unknownTotal > 0) {
            unknownBreakdown.setText(activity.getString(
                    R.string.inv_fmt_unknown_breakdown, count.unknownEpcCount(), count.unknownBarcodeCount()));
            unknownBreakdown.setVisibility(View.VISIBLE);
        } else {
            unknownBreakdown.setVisibility(View.GONE);
        }

        // Local device queue card (explicit batch unit, never conflated with tag count)
        int pending = mem.effectivePendingBatches();
        int rejected = mem.effectiveRejectedBatches();
        pendingBatchesValue.setText(activity.getString(R.string.inv_fmt_batch_count, pending));
        pendingBatchesValue.setTextColor(ContextCompat.getColor(activity,
                pending > 0 ? R.color.warning_text : R.color.text_primary));

        rejectedBatchesValue.setText(activity.getString(R.string.inv_fmt_batch_count, rejected));
        rejectedBatchesValue.setTextColor(ContextCompat.getColor(activity,
                rejected > 0 ? R.color.danger_text : R.color.text_primary));

        renderActiveFeedback(mem, pending, rejected);
        renderBottomDock(open);
    }

    private void renderActiveFeedback(InventoryCountState.SessionMemory mem, int pending, int rejected) {
        InventoryCountState.FeedbackKind kind = state.activeFeedbackKind();
        feedbackProgress.setVisibility(View.GONE);
        btnFeedbackAction.setVisibility(View.GONE);

        if (kind == InventoryCountState.FeedbackKind.NONE) {
            if (!staleRaceInfoNote.isEmpty()) {
                feedbackBanner.setVisibility(View.VISIBLE);
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.INFO,
                        activity.getString(R.string.inv_fb_synced_title),
                        staleRaceInfoNote);
                return;
            }
            if (mem.isPosted()) {
                kind = rejected > 0
                        ? InventoryCountState.FeedbackKind.POSTED_REJECTED_BATCH
                        : InventoryCountState.FeedbackKind.POSTED_READONLY;
            } else if (rejected > 0) {
                kind = InventoryCountState.FeedbackKind.REJECTED_BATCH_OPEN;
            } else {
                feedbackBanner.setVisibility(View.GONE);
                return;
            }
        }

        feedbackBanner.setVisibility(View.VISIBLE);
        switch (kind) {
            case SCANNING:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.INFO,
                        activity.getString(R.string.inv_fb_scanning_title),
                        activity.getString(R.string.inv_fb_scanning_desc));
                feedbackProgress.setVisibility(View.VISIBLE);
                break;
            case SCAN_SAVED_ONLINE:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.SUCCESS,
                        activity.getString(R.string.inv_fb_saved_online_title),
                        activity.getString(R.string.inv_fb_saved_online_desc, state.lastSavedEpcCount()));
                feedbackProgress.setVisibility(state.isReloadingActive() ? View.VISIBLE : View.GONE);
                break;
            case SCAN_SAVED_OFFLINE:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.WARNING,
                        activity.getString(R.string.inv_fb_saved_offline_title),
                        activity.getString(R.string.inv_fb_saved_offline_desc, state.lastSavedEpcCount()));
                break;
            case SCAN_EMPTY:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.NEUTRAL,
                        activity.getString(R.string.inv_fb_empty_title),
                        activity.getString(R.string.inv_fb_empty_desc));
                break;
            case SCAN_BUSY:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.WARNING,
                        activity.getString(R.string.inv_fb_busy_title),
                        activity.getString(R.string.inv_fb_busy_desc));
                break;
            case SCAN_ERROR:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.DANGER,
                        activity.getString(R.string.inv_fb_scan_error_title),
                        activity.getString(R.string.inv_fb_scan_error_desc));
                break;
            case SYNCED:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.SUCCESS,
                        activity.getString(R.string.inv_fb_synced_title),
                        staleRaceInfoNote);
                break;
            case OFFLINE_CACHED:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.WARNING,
                        activity.getString(R.string.inv_fb_offline_cached_title),
                        activity.getString(mem.isPosted() ? R.string.inv_fb_offline_readonly_desc
                                : R.string.inv_fb_offline_cached_desc));
                break;
            case POSTED_READONLY:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.INFO,
                        activity.getString(R.string.inv_fb_posted_title),
                        activity.getString(R.string.inv_fb_posted_desc));
                break;
            case POSTED_REJECTED_BATCH:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.DANGER,
                        activity.getString(R.string.inv_fb_posted_rejected_title),
                        activity.getString(R.string.inv_fb_posted_rejected_desc, Math.max(1, rejected)));
                break;
            case REJECTED_BATCH_OPEN:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.DANGER,
                        activity.getString(R.string.inv_fb_rejected_open_title),
                        activity.getString(R.string.inv_fb_rejected_open_desc, Math.max(1, rejected)));
                break;
            case PAIRING_EXPIRED:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.DANGER,
                        activity.getString(R.string.inv_err_pairing_expired_title),
                        activity.getString(R.string.inv_err_pairing_expired_active_desc));
                btnFeedbackAction.setText(R.string.device_pair_reader);
                btnFeedbackAction.setVisibility(View.VISIBLE);
                break;
            case LICENSE_EXPIRED:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.DANGER,
                        activity.getString(R.string.inv_err_license_expired_title),
                        activity.getString(R.string.inv_err_license_expired_active_desc));
                break;
            case PERMISSION_GENERIC:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.DANGER,
                        activity.getString(R.string.inv_err_permission_generic_title),
                        activity.getString(R.string.inv_err_permission_generic_active_desc));
                break;
            case SERVER_ERROR:
                applyBanner(feedbackBanner, feedbackTitle, feedbackMessage,
                        Tone.WARNING,
                        activity.getString(R.string.inv_fb_server_error_active_title),
                        activity.getString(R.string.inv_fb_server_error_active_desc));
                break;
            default:
                feedbackBanner.setVisibility(View.GONE);
                break;
        }
    }

    private void renderBottomDock(boolean open) {
        boolean scanning = state.isScanningRfid();
        boolean reloading = state.isReloadingActive();

        if (open) {
            btnScanRfid.setVisibility(View.VISIBLE);
            btnScanRfid.setEnabled(state.canScan());
            btnScanRfid.setText(scanning ? R.string.inv_btn_scanning_rfid : R.string.inv_btn_scan_rfid);

            btnSwitchSession.setBackgroundResource(R.drawable.bg_btn_secondary);
            btnSwitchSession.setTextColor(ContextCompat.getColor(activity, R.color.text_primary));
        } else {
            // Posted session: read-only, promote "Đổi phiên" as primary action
            btnScanRfid.setVisibility(View.GONE);
            btnSwitchSession.setBackgroundResource(R.drawable.bg_btn_primary);
            btnSwitchSession.setTextColor(ContextCompat.getColor(activity, R.color.text_on_accent));
        }

        btnReloadCount.setEnabled(!reloading && !scanning);
        btnReloadCount.setText(reloading ? R.string.inv_btn_reloading : R.string.inv_btn_reload);
        btnSwitchSession.setEnabled(!scanning);
    }

    // =========================================================================
    // Debug-Only Interactive Preview Scenarios
    // =========================================================================

    void startInteractivePreview() {
        applyDebugScenario("inv_open_form");
    }

    boolean applyDebugScenario(String rawKey) {
        if (!BuildConfig.DEBUG || fixtureGateway == null || rawKey == null) return false;
        String key = rawKey.toLowerCase(Locale.ROOT);
        if (!key.startsWith("inv_")) return false;

        stopSyncPolling();
        previewActive = true;
        staleRaceInfoNote = "";
        fixtureGateway.resetFixtures();
        state.resetAll();
        validationError.setVisibility(View.GONE);
        long now = System.currentTimeMillis();

        switch (key) {
            case "inv_open_form":
                previewLabel = "Kiểm kê · Mẫu tương tác (KHO-TRUNG)";
                inputCountId.setText(InventoryCountFixtureGateway.COUNT_MAIN);
                inputCountId.setSelection(inputCountId.getText().length());
                break;

            case "inv_unpaired":
                previewLabel = "Kiểm kê · Chưa ghép thiết bị";
                fixtureGateway.setPaired(false);
                break;

            case "inv_open_results":
                previewLabel = "Kiểm kê · Phiên mở KK-TRUNG (12 / 8)";
                state.seedDebugSession(
                        fixtureGateway.snapshotOf(InventoryCountFixtureGateway.COUNT_MAIN),
                        now, InventoryCountState.FeedbackKind.NONE, "", false, 0);
                break;

            case "inv_offline_pending":
                previewLabel = "Kiểm kê · Mất mạng, 1 lô chờ (12 / 8)";
                fixtureGateway.setNetwork(false, false);
                fixtureGateway.configureMainSession("open", 12, 8, 7, 5, 1, 0, 1, 1, 0);
                state.seedDebugSession(
                        fixtureGateway.snapshotOf(InventoryCountFixtureGateway.COUNT_MAIN),
                        now - 45_000L, InventoryCountState.FeedbackKind.SCAN_SAVED_OFFLINE, "", false, 2);
                break;

            case "inv_synced":
                previewLabel = "Kiểm kê · Gửi bù thành công (12 / 10)";
                fixtureGateway.configureMainSession("open", 12, 10, 9, 3, 1, 0, 1, 0, 0);
                state.seedDebugSession(
                        fixtureGateway.snapshotOf(InventoryCountFixtureGateway.COUNT_MAIN),
                        now, InventoryCountState.FeedbackKind.SYNCED, "", false, 0);
                break;

            case "inv_posted":
                previewLabel = "Kiểm kê · Phiên đã chốt (chỉ đọc)";
                fixtureGateway.configureMainSession("posted", 12, 10, 9, 3, 1, 0, 1, 0, 0);
                state.seedDebugSession(
                        fixtureGateway.snapshotOf(InventoryCountFixtureGateway.COUNT_MAIN),
                        now, InventoryCountState.FeedbackKind.POSTED_READONLY, "", false, 0);
                break;

            case "inv_posted_rejected":
                previewLabel = "Kiểm kê · Phiên đã chốt, 1 lô bị từ chối";
                fixtureGateway.configureMainSession("posted", 12, 10, 9, 3, 1, 0, 1, 0, 1);
                state.seedDebugSession(
                        fixtureGateway.snapshotOf(InventoryCountFixtureGateway.COUNT_MAIN),
                        now, InventoryCountState.FeedbackKind.POSTED_REJECTED_BATCH, "", false, 0);
                break;

            case "inv_zero":
                previewLabel = "Kiểm kê · Phiên mở, sổ bằng 0 (KK-RONG)";
                state.seedDebugSession(
                        fixtureGateway.snapshotOf(InventoryCountFixtureGateway.COUNT_ZERO),
                        now, InventoryCountState.FeedbackKind.NONE, "", false, 0);
                break;

            case "inv_reading":
                previewLabel = "Kiểm kê · Đang đọc tem RFID";
                state.seedDebugSession(
                        fixtureGateway.snapshotOf(InventoryCountFixtureGateway.COUNT_MAIN),
                        now, InventoryCountState.FeedbackKind.SCANNING, "", true, 0);
                break;

            case "inv_busy":
                previewLabel = "Kiểm kê · Đầu đọc bận";
                fixtureGateway.setScanBehavior(InventoryCountFixtureGateway.ScanBehavior.BUSY);
                state.seedDebugSession(
                        fixtureGateway.snapshotOf(InventoryCountFixtureGateway.COUNT_MAIN),
                        now, InventoryCountState.FeedbackKind.SCAN_BUSY, "", false, 0);
                break;

            case "inv_empty":
                previewLabel = "Kiểm kê · Không thấy tem nào";
                fixtureGateway.setScanBehavior(InventoryCountFixtureGateway.ScanBehavior.EMPTY);
                state.seedDebugSession(
                        fixtureGateway.snapshotOf(InventoryCountFixtureGateway.COUNT_MAIN),
                        now, InventoryCountState.FeedbackKind.SCAN_EMPTY, "", false, 0);
                break;

            case "inv_server_error":
                previewLabel = "Kiểm kê · Lỗi máy chủ khi mở phiên";
                fixtureGateway.setAuthFailureMode(InventoryCountFixtureGateway.AuthFailureMode.SERVER_ERROR);
                inputCountId.setText(InventoryCountFixtureGateway.COUNT_MAIN);
                inputCountId.setSelection(inputCountId.getText().length());
                state.seedDebugFormError(InventoryCountState.ErrorKind.SERVER_ERROR, "HTTP 503");
                break;

            case "inv_not_found":
                previewLabel = "Kiểm kê · Không tìm thấy phiên (404)";
                inputCountId.setText(InventoryCountFixtureGateway.COUNT_NOT_FOUND);
                inputCountId.setSelection(inputCountId.getText().length());
                state.seedDebugFormError(InventoryCountState.ErrorKind.NOT_FOUND, "");
                break;

            case "inv_forbidden":
                previewLabel = "Kiểm kê · Ngoài phạm vi kho (403)";
                inputCountId.setText(InventoryCountFixtureGateway.COUNT_FORBIDDEN);
                inputCountId.setSelection(inputCountId.getText().length());
                state.seedDebugFormError(InventoryCountState.ErrorKind.FORBIDDEN_WAREHOUSE, "");
                break;

            case "inv_pairing_expired":
                previewLabel = "Kiểm kê · Phiên ghép hết hiệu lực (401)";
                fixtureGateway.setAuthFailureMode(InventoryCountFixtureGateway.AuthFailureMode.PAIRING_EXPIRED);
                fixtureGateway.configureMainSession("open", 12, 8, 7, 5, 1, 0, 1, 1, 0);
                state.seedDebugSession(
                        fixtureGateway.snapshotOf(InventoryCountFixtureGateway.COUNT_MAIN),
                        now - 60_000L, InventoryCountState.FeedbackKind.PAIRING_EXPIRED, "", false, 0);
                break;

            case "inv_license_expired":
                previewLabel = "Kiểm kê · Key hết hạn (403)";
                fixtureGateway.setAuthFailureMode(InventoryCountFixtureGateway.AuthFailureMode.LICENSE_EXPIRED);
                fixtureGateway.configureMainSession("open", 12, 8, 7, 5, 1, 0, 1, 1, 0);
                state.seedDebugSession(
                        fixtureGateway.snapshotOf(InventoryCountFixtureGateway.COUNT_MAIN),
                        now - 60_000L, InventoryCountState.FeedbackKind.LICENSE_EXPIRED, "", false, 0);
                break;

            case "inv_stale_race":
                previewLabel = "Kiểm kê · Đổi phiên A → B (bỏ qua A đến muộn)";
                runStaleSwitchRacePreview();
                break;

            default:
                previewActive = false;
                return false;
        }

        render();
        host.onInventoryUiChanged();
        return true;
    }

    private void runStaleSwitchRacePreview() {
        // Launch slow session A (KK-CHAM, 1800ms), immediately switch to fast session B (KK-TRUNG, 180ms).
        int seqA = state.beginLoad(InventoryCountFixtureGateway.COUNT_SLOW_A, false);
        fixtureGateway.loadInventoryCount(InventoryCountFixtureGateway.COUNT_SLOW_A, (countA, errorA) -> {
            if (activity.isDestroyed() || activity.isFinishing()) return;
            boolean applied = errorA == null && countA != null
                    ? state.completeLoadSuccess(InventoryCountFixtureGateway.COUNT_SLOW_A, seqA, countA, System.currentTimeMillis())
                    : state.completeLoadFailure(InventoryCountFixtureGateway.COUNT_SLOW_A, seqA, errorA);
            if (!applied && InventoryCountFixtureGateway.COUNT_MAIN.equals(state.activeCountId())) {
                staleRaceInfoNote = activity.getString(
                        R.string.inv_fb_stale_ignored_note, InventoryCountFixtureGateway.COUNT_MAIN);
                render();
            }
        });

        int seqB = state.beginLoad(InventoryCountFixtureGateway.COUNT_MAIN, false);
        fixtureGateway.loadInventoryCount(InventoryCountFixtureGateway.COUNT_MAIN, (countB, errorB) -> {
            if (activity.isDestroyed() || activity.isFinishing()) return;
            boolean applied = errorB == null && countB != null
                    ? state.completeLoadSuccess(InventoryCountFixtureGateway.COUNT_MAIN, seqB, countB, System.currentTimeMillis())
                    : state.completeLoadFailure(InventoryCountFixtureGateway.COUNT_MAIN, seqB, errorB);
            if (applied) {
                render();
                host.onInventoryUiChanged();
            }
        });
    }

    void showScenarioPicker() {
        if (!BuildConfig.DEBUG || !previewActive) return;
        String[] labels = new String[]{
                "1. Mở phiên kiểm kê (nhập mã · KHO-TRUNG)",
                "2. Phiên mở có kết quả (KK-TRUNG · 12 / 8)",
                "3. Quét khi mất mạng · 1 lô chờ gửi (12 / 8)",
                "4. Bật mạng & gửi bù thành công (12 / 10)",
                "5. Phiên đã chốt · Chỉ đọc (12 / 10)",
                "6. Phiên đã chốt + 1 lô bị từ chối",
                "7. Phiên mở, sổ bằng 0 (KK-RONG)",
                "8. Đang đọc tem RFID",
                "9. Đầu đọc đang bận",
                "10. Không thấy tem nào",
                "11. Chưa ghép thiết bị (về luồng QR)",
                "12. Lỗi máy chủ khi mở phiên (giữ mã + Thử lại)",
                "13. Không tìm thấy phiên (KK-KHONG-TON-TAI · 404)",
                "14. Ngoài phạm vi kho (KK-SAI-KHO · 403)",
                "15. Phiên ghép hết hiệu lực (401 · giữ lô chờ)",
                "16. Key hết hạn (403 · giữ lô chờ)",
                "17. Đổi phiên A → B (bỏ qua phản hồi đến muộn)"
        };
        String[] keys = new String[]{
                "inv_open_form",
                "inv_open_results",
                "inv_offline_pending",
                "inv_synced",
                "inv_posted",
                "inv_posted_rejected",
                "inv_zero",
                "inv_reading",
                "inv_busy",
                "inv_empty",
                "inv_unpaired",
                "inv_server_error",
                "inv_not_found",
                "inv_forbidden",
                "inv_pairing_expired",
                "inv_license_expired",
                "inv_stale_race"
        };
        new AlertDialog.Builder(activity)
                .setTitle("Ca xem trước Kiểm kê RFID (debug)")
                .setItems(labels, (dialog, which) -> applyDebugScenario(keys[which]))
                .setNegativeButton("Đóng", null)
                .show();
    }

    // =========================================================================
    // Styling Helpers (matching OperatorActivity tokens & drawables)
    // =========================================================================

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
        pill.setTextColor(ContextCompat.getColor(activity, colorRes));
    }

    private void applyBanner(
            View container,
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
        titleView.setCompoundDrawablesRelativeWithIntrinsicBounds(iconRes, 0, 0, 0);
        titleView.setText(title);
        titleView.setTextColor(ContextCompat.getColor(activity, titleColorRes));
        messageView.setText(message);
        messageView.setVisibility(message.isEmpty() ? View.GONE : View.VISIBLE);
        messageView.setTextColor(ContextCompat.getColor(activity, msgColorRes));
    }

    private void hideKeyboard(View anchor) {
        if (anchor == null) return;
        InputMethodManager imm = (InputMethodManager) activity.getSystemService(Activity.INPUT_METHOD_SERVICE);
        if (imm != null) {
            imm.hideSoftInputFromWindow(anchor.getWindowToken(), 0);
        }
    }
}
