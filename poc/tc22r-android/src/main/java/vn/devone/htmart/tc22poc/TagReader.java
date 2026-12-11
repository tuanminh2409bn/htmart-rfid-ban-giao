package vn.devone.htmart.tc22poc;

import android.content.Context;
import android.util.Log;
import com.zebra.rfid.api3.*;
import java.util.*;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

final class TagReader {
    // The TC22R reports antenna levels from 0 to 300 in tenths of a dBm.
    private static final int TC22R_POWER_UNITS_PER_DBM = 10;
    static final int LOCATE_WINDOW_MS = 1000;
    private static final int LOCATE_WINDOWS = 9;

    static Set<String> read(Context context, boolean probe, int powerDbm) throws Exception {
        return withReader(context, reader -> {
            if (probe) {
                int[] levels = reader.ReaderCapabilities.getTransmitPowerLevelValues();
                int current = reader.Config.Antennas.getAntennaRfConfig(1).getTransmitPowerIndex();
                Log.i("HTMartScan", "RF_PROFILE index=" + current + " currentTenthDbm=" + levels[current]
                        + " min=" + Arrays.stream(levels).min().orElseThrow()
                        + " max=" + Arrays.stream(levels).max().orElseThrow());
                Log.i("HTMartScan", "LOCATE_SUPPORTED " + reader.ReaderCapabilities.isTagLocationingSupported());
                return Collections.emptySet();
            }
            return powerDbm == 0 ? inventory(reader) : inventoryAtPower(reader, powerDbm);
        });
    }

    @FunctionalInterface
    private interface ReaderOperation<T> {
        T run(RFIDReader reader) throws Exception;
    }

    private static <T> T withReader(Context context, ReaderOperation<T> operation) throws Exception {
        try (Connection connection = connect(context)) {
            return operation.run(connection.reader);
        }
    }

    static Connection connect(Context context) throws Exception {
        Readers readers = new Readers(context, ENUM_TRANSPORT.SERVICE_USB);
        RFIDReader reader = null;
        try {
            List<ReaderDevice> devices = readers.GetAvailableRFIDReaderList();
            if (devices == null || devices.size() != 1) throw new IllegalStateException("Cần đúng một đầu đọc USB: " + devices);
            ReaderDevice device = devices.get(0);
            if (!"TC22R".equalsIgnoreCase(device.getName())) throw new IllegalStateException("Đầu đọc khác TC22R: " + device.getName());
            reader = device.getRFIDReader();
            reader.connect();
            Log.i("HTMartScan", "CONNECTED " + device.getName());
            return new Connection(readers, reader);
        } catch (Exception error) {
            try { close(readers, reader); }
            catch (Exception closeError) { error.addSuppressed(closeError); }
            throw error;
        }
    }

    private static void close(Readers readers, RFIDReader reader) throws Exception {
        try {
            if (reader != null && reader.isConnected()) reader.disconnect();
        } finally { readers.Dispose(); }
    }

    static final class Connection implements AutoCloseable {
        private final Readers readers;
        private final RFIDReader reader;
        private RfidEventsListener triggers;

        private Connection(Readers readers, RFIDReader reader) {
            this.readers = readers;
            this.reader = reader;
        }

        void listenForRfidTrigger(Runnable onPressed, Runnable onReleased, Runnable onDisconnected) throws Exception {
            triggers = new RfidEventsListener() {
                @Override public void eventReadNotify(RfidReadEvents event) {}
                @Override public void eventStatusNotify(RfidStatusEvents event) {
                    var status = event.StatusEventData;
                    if (status.getStatusEventType() == STATUS_EVENT_TYPE.DISCONNECTION_EVENT) {
                        onDisconnected.run();
                    } else if (status.getStatusEventType() == STATUS_EVENT_TYPE.HANDHELD_TRIGGER_EVENT) {
                        var trigger = status.HandheldTriggerEventData;
                        if (trigger == null || trigger.getHandheldTriggerType() == HANDHELD_TRIGGER_TYPE.HANDHELD_TRIGGER_SCAN) return;
                        if (trigger.getHandheldEvent() == HANDHELD_TRIGGER_EVENT_TYPE.HANDHELD_TRIGGER_PRESSED) {
                            onPressed.run();
                        } else if (trigger.getHandheldEvent() == HANDHELD_TRIGGER_EVENT_TYPE.HANDHELD_TRIGGER_RELEASED) {
                            onReleased.run();
                        }
                    }
                }
            };
            reader.Events.addEventsListener(triggers);
            reader.Events.setReaderDisconnectEvent(true);
            reader.Events.setHandheldEvent(true);
        }

        Set<String> readNearby() throws Exception { return inventoryAtPower(reader, 10); }

        Set<String> readWhileHeld(CountDownLatch release) throws Exception {
            if (release.getCount() == 0) return Collections.emptySet();
            return withInventoryPower(reader, 10, active -> inventory(active, () -> release.await(30, TimeUnit.SECONDS)));
        }

        @Override public void close() throws Exception {
            try {
                if (triggers != null && reader.isConnected()) reader.Events.removeEventsListener(triggers);
            } finally { TagReader.close(readers, reader); }
        }
    }

    static List<LocateWindow> locate(Context context, String epc) throws Exception {
        return withReader(context, reader -> locate(reader, epc));
    }

    record LocateWindow(int samples, int zeroReports, Integer min, Integer max, Integer relative) {}

    private static List<LocateWindow> locate(RFIDReader reader, String epc) throws Exception {
        if (!reader.ReaderCapabilities.isTagLocationingSupported()) {
            throw new IllegalStateException("Đầu đọc chưa báo hỗ trợ tìm tem");
        }
        class Listener implements RfidEventsListener {
            private int samples;
            private int zeroReports;
            private int min = 100;
            private int max;
            private int last;

            synchronized void drain() {
                TagData[] tags;
                while ((tags = reader.Actions.getReadTags(100)) != null && tags.length > 0) {
                    for (TagData tag : tags) {
                        if (!tag.isContainsLocationInfo() || tag.LocationInfo == null) continue;
                        String reportedEpc = tag.getTagID();
                        // TC22R can omit the EPC. The active single-target Perform call identifies its tag.
                        if (reportedEpc != null && !epc.equalsIgnoreCase(reportedEpc)) continue;
                        int relative = tag.LocationInfo.getRelativeDistance();
                        if (relative < 0 || relative > 100) continue;
                        if (relative == 0) {
                            zeroReports++;
                            continue;
                        }
                        samples++;
                        min = Math.min(min, relative);
                        max = Math.max(max, relative);
                        last = relative;
                    }
                }
            }

            synchronized LocateWindow takeWindow() {
                drain();
                LocateWindow window = samples == 0 ? new LocateWindow(0, zeroReports, null, null, null)
                        : new LocateWindow(samples, zeroReports, min, max, last);
                samples = 0;
                zeroReports = 0;
                min = 100;
                max = 0;
                return window;
            }

            public void eventReadNotify(RfidReadEvents event) { drain(); }
            public void eventStatusNotify(RfidStatusEvents event) {}
        }
        Listener listener = new Listener();
        reader.Events.addEventsListener(listener);
        try {
            reader.Events.setTagReadEvent(true);
            reader.Events.setAttachTagDataWithReadEvent(false);
            reader.Actions.purgeTags();
            reader.Actions.TagLocationing.Perform(epc, null, null);
            try {
                List<LocateWindow> windows = new ArrayList<>(LOCATE_WINDOWS);
                for (int i = 0; i < LOCATE_WINDOWS; i++) {
                    Thread.sleep(LOCATE_WINDOW_MS);
                    windows.add(listener.takeWindow());
                }
                return windows;
            } finally { reader.Actions.TagLocationing.Stop(); }
        } finally { reader.Events.removeEventsListener(listener); }
    }

    private static Set<String> inventoryAtPower(RFIDReader reader, int powerDbm) throws Exception {
        return withInventoryPower(reader, powerDbm, TagReader::inventory);
    }

    private static Set<String> withInventoryPower(RFIDReader reader, int powerDbm,
                                                  ReaderOperation<Set<String>> operation) throws Exception {
        int[] levels = reader.ReaderCapabilities.getTransmitPowerLevelValues();
        int target = 0;
        while (target < levels.length && levels[target] != powerDbm * TC22R_POWER_UNITS_PER_DBM) target++;
        if (target == levels.length) throw new IllegalStateException("Công suất không được hỗ trợ: " + powerDbm);

        Antennas antennas = reader.Config.Antennas;
        var config = antennas.getAntennaRfConfig(1);
        int originalIndex = config.getTransmitPowerIndex();
        config.setTransmitPowerIndex(target);
        try {
            if (target != originalIndex) antennas.setAntennaRfConfig(1, config);
            verifyPowerIndex(antennas, target);
            Log.i("HTMartScan", "RF_POWER activeTenthDbm=" + levels[target]
                    + " originalTenthDbm=" + levels[originalIndex]);
            return operation.run(reader);
        } finally {
            if (target != originalIndex) {
                config.setTransmitPowerIndex(originalIndex);
                antennas.setAntennaRfConfig(1, config);
            }
            verifyPowerIndex(antennas, originalIndex);
            Log.i("HTMartScan", "RF_POWER restoredTenthDbm=" + levels[originalIndex]);
        }
    }

    private static void verifyPowerIndex(Antennas antennas, int expected) throws Exception {
        int actual = antennas.getAntennaRfConfig(1).getTransmitPowerIndex();
        if (actual != expected) {
            throw new IllegalStateException("Chỉ số công suất đọc lại: " + actual + ", dự kiến " + expected);
        }
    }

    @FunctionalInterface
    private interface ReadWindow {
        void awaitEnd() throws InterruptedException;
    }

    private static Set<String> inventory(RFIDReader reader) throws Exception {
        return inventory(reader, () -> Thread.sleep(2200));
    }

    private static Set<String> inventory(RFIDReader reader, ReadWindow window) throws Exception {
        Set<String> epcs = new LinkedHashSet<>();
        class Listener implements RfidEventsListener {
            synchronized void drain() {
                TagData[] tags;
                while ((tags = reader.Actions.getReadTags(100)) != null && tags.length > 0) {
                    for (TagData tag : tags) epcs.add(tag.getTagID().toUpperCase(Locale.ROOT));
                }
            }
            public void eventReadNotify(RfidReadEvents event) { drain(); }
            public void eventStatusNotify(RfidStatusEvents event) {}
        }
        Listener listener = new Listener();
        reader.Events.addEventsListener(listener);
        try {
            reader.Events.setTagReadEvent(true);
            reader.Events.setAttachTagDataWithReadEvent(false);
            reader.Actions.purgeTags();
            reader.Actions.Inventory.perform();
            try { window.awaitEnd(); } finally { reader.Actions.Inventory.stop(); }
            // Let the final buffered USB report reach the SDK after STOP.
            Thread.sleep(300);
        } finally { reader.Events.removeEventsListener(listener); }
        synchronized (listener) {
            listener.drain();
            return new LinkedHashSet<>(epcs);
        }
    }
}
