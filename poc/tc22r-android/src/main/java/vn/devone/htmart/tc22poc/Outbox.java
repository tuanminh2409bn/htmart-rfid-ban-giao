package vn.devone.htmart.tc22poc;

import android.content.Context;
import android.util.Log;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.*;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLSocketFactory;

final class Outbox {
    private static final Pattern RECEIPT_PATH = Pattern.compile("/receipts/([A-Za-z0-9_-]{1,64})/scans");
    private static final Pattern PRINT_PATH = Pattern.compile("/print-jobs/([A-Za-z0-9_-]{1,64})/verify");
    private static final Pattern INVENTORY_OBSERVATIONS = Pattern.compile("/inventory-counts/([A-Za-z0-9_-]{1,64})/observations");
    // Allow room for the request ID and JSON structure under the backend's 16 KiB limit.
    private static final int INVENTORY_EPC_BATCH_BYTES = 12 * 1024;
    private final File directory;
    private final Context context;
    final String origin;
    private final DeviceIdentity identity;
    private final ReaderPairing pairing;
    private final Object queueLock = new Object();
    private final CopyOnWriteArrayList<Consumer<ReceiptDelivery>> receiptObservers = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<PrintDelivery>> printObservers = new CopyOnWriteArrayList<>();
    private final ScheduledExecutorService sender = Executors.newSingleThreadScheduledExecutor();
    private static Outbox instance;

    static synchronized Outbox open(Context context, SiteBinding.Site site) {
        if (instance == null) instance = new Outbox(context.getApplicationContext(), site);
        return instance;
    }

    private static String debugQueue(String origin) {
        URI endpoint = URI.create(origin);
        String queue = origin.startsWith("https://")
                ? "wifi_scan_queue_" + endpoint.getHost().replace('.', '_') : "scan_queue";
        if (BuildConfig.TC22R_DEVICE_AUTH) {
            queue += "_device";
            if (endpoint.getPort() != 3443) queue += "_" + (endpoint.getPort() == -1 ? 443 : endpoint.getPort());
        }
        return queue;
    }

    private Outbox(Context context, SiteBinding.Site site) {
        this.context = context;
        if (site == null && !BuildConfig.DEBUG) throw new IllegalStateException("Thiếu cấu hình máy chủ.");
        origin = site == null ? BuildConfig.BENCH_ORIGIN : site.origin();
        directory = BuildConfig.TC22R_QR_PAIRING ? null : context.getDir(site == null ? debugQueue(origin) : site.queue(), Context.MODE_PRIVATE);
        identity = BuildConfig.TC22R_DEVICE_AUTH ? new DeviceIdentity(context) : null;
        pairing = BuildConfig.TC22R_QR_PAIRING ? new ReaderPairing(context, origin) : null;
        sender.scheduleWithFixedDelay(this::flush, 0, 3, TimeUnit.SECONDS);
    }

    ReaderPairing.Binding binding() { return pairing == null ? null : pairing.binding(); }

    ReaderPairing.Binding pair(String code) throws Exception {
        if (pairing == null) throw new IOException("Bản cài này chưa bật ghép thiết bị bằng QR.");
        return pairing.pair(code);
    }

    record ReceiptWork(String id, String warehouseId, String destinationWarehouseId, String code) {
        String warehouseLabel() {
            return destinationWarehouseId.isEmpty() ? warehouseId : warehouseId + " → " + destinationWarehouseId;
        }
    }

    ReceiptWork openReceiptWork(String qr) throws Exception {
        ReaderPairing.Binding device = binding();
        if (device == null || !qr.matches("HTWORK:[A-Za-z0-9_-]{43}")) {
            throw new IOException("Hãy quét mã mở phiếu trên web bằng TC22R đã ghép.");
        }
        String code = qr.substring("HTWORK:".length());
        JSONObject reply = pairing.openReceiptWork(code, device);
        String id = reply.getString("id");
        String path = receiptPath(id);
        ReceiptWork result = new ReceiptWork(id, reply.getString("warehouseId"), reply.optString("destinationWarehouseId"), code);
        if (binding() != device) throw new IOException("Máy vừa đổi tài khoản ghép. Hãy mở lại phiếu.");
        if (!context.getSharedPreferences(device.queueName(), Context.MODE_PRIVATE).edit()
                .putString(path, reply.put("code", code).toString()).commit()) {
            throw new IOException("Không lưu được phiên quét.");
        }
        return result;
    }

    ReceiptWork receiptWork(String receiptId) {
        return receiptWork(receiptId, binding());
    }

    private ReceiptWork receiptWork(String receiptId, ReaderPairing.Binding device) {
        if (device == null) return null;
        String saved = context.getSharedPreferences(device.queueName(), Context.MODE_PRIVATE)
                .getString(receiptPath(receiptId), null);
        if (saved == null) return null;
        try {
            JSONObject value = new JSONObject(saved);
            return new ReceiptWork(receiptId, value.getString("warehouseId"), value.optString("destinationWarehouseId"),
                    value.getString("code"));
        } catch (org.json.JSONException invalid) {
            return null;
        }
    }

    void addReceiptScan(String receiptId, String requestId, String field, String value) throws Exception {
        ReaderPairing.Binding device = binding();
        JSONObject body = new JSONObject().put("requestId", requestId).put(field, value);
        ReceiptWork work = receiptWork(receiptId, device);
        if (work != null) body.put("workCode", work.code());
        add(receiptPath(receiptId), body, device);
    }

    private File queue(ReaderPairing.Binding device) {
        return pairing == null ? directory : device == null ? null : context.getDir(device.queueName(), Context.MODE_PRIVATE);
    }

    static String receiptPath(String receiptId) {
        if (receiptId == null || !receiptId.matches("[A-Za-z0-9_-]{1,64}")) {
            throw new IllegalArgumentException("Mã phiếu không hợp lệ");
        }
        return "/receipts/" + receiptId + "/scans";
    }

    static String printPath(String jobId) {
        String path = "/print-jobs/" + jobId + "/verify";
        if (jobId == null || !PRINT_PATH.matcher(path).matches()) {
            throw new IllegalArgumentException("Mã tác vụ in không hợp lệ");
        }
        return path;
    }

    private static String inventoryPath(String countId) {
        if (countId == null || !countId.matches("[A-Za-z0-9_-]{1,64}")) {
            throw new IllegalArgumentException("Mã phiên kiểm kê không hợp lệ.");
        }
        return "/inventory-counts/" + countId;
    }

    static String inventoryObservationsPath(String countId) {
        return inventoryPath(countId) + "/observations";
    }

    DeviceIdentity.Registration registerIdentity(String slot) throws Exception {
        if (identity == null) throw new IllegalStateException("Bản cài này chưa cấu hình mTLS");
        return identity.register(slot);
    }

    int activateIdentity(String slot, byte[] certificates) throws Exception {
        if (identity == null) throw new IllegalStateException("Bản cài này chưa cấu hình mTLS");
        return identity.activate(slot, certificates, this::readyStatus);
    }

    void observeReceipts(Consumer<ReceiptDelivery> observer) { receiptObservers.addIfAbsent(observer); }
    void stopObservingReceipts(Consumer<ReceiptDelivery> observer) { receiptObservers.remove(observer); }
    void observePrints(Consumer<PrintDelivery> observer) { printObservers.addIfAbsent(observer); }
    void stopObservingPrints(Consumer<PrintDelivery> observer) { printObservers.remove(observer); }

    record Counts(int pending, int rejected) {}
    record PrintDelivery(String jobId, int httpStatus, String status, String barcode, String epc) {}
    record InventoryCount(String id, String warehouseId, String status, int expectedCount, int observedCount,
                          int matchedCount, int missingCount, int extraCount, int unknownBarcodeCount, int unknownEpcCount,
                          Counts queue) {}
    record InventoryScan(int epcCount, Counts queue) {}

    InventoryCount readInventoryCount(String countId, ReaderPairing.Binding device) throws Exception {
        String path = inventoryPath(countId);
        if (device == null) throw new InventoryCountState.GatewayException(
                InventoryCountState.ErrorKind.UNPAIRED, null, "Hãy ghép TC22R với kho trước khi mở phiên kiểm kê.");
        // Sample the queue first. An ACK that removes a batch guarantees its write is visible to the following GET.
        Counts localQueue = count(inventoryObservationsPath(countId), device);
        var http = pairing.connect(path, device.credential());
        try {
            int status = http.getResponseCode();
            if (status != 200) throw new InventoryCountState.GatewayException(switch (status) {
                case 401 -> InventoryCountState.ErrorKind.PAIRING_EXPIRED;
                case 403 -> "expired".equals(http.getHeaderField("X-HTMart-License"))
                        ? InventoryCountState.ErrorKind.LICENSE_EXPIRED
                        : InventoryCountState.ErrorKind.FORBIDDEN_WAREHOUSE;
                case 404 -> InventoryCountState.ErrorKind.NOT_FOUND;
                default -> InventoryCountState.ErrorKind.SERVER_ERROR;
            }, status, "Chưa tải được phiên kiểm kê. HTTP " + status);
            JSONObject reply;
            try (InputStream in = http.getInputStream()) {
                reply = new JSONObject(new String(in.readNBytes(4096), StandardCharsets.UTF_8));
            }
            checkInventoryReply(reply, countId, device);
            if (binding() != device) throw new IOException("Thiết bị vừa được ghép lại. Hãy mở lại phiên kiểm kê.");
            return new InventoryCount(countId, device.warehouseId(), reply.getString("status"),
                    reply.getInt("expectedCount"), reply.getInt("observedCount"), reply.getInt("matchedCount"),
                    reply.getInt("missingCount"), reply.getInt("extraCount"), reply.getInt("unknownBarcodeCount"),
                    reply.getInt("unknownEpcCount"), localQueue);
        } finally {
            http.disconnect();
        }
    }

    void addInventoryEpcs(String countId, Set<String> epcs, ReaderPairing.Binding device) throws Exception {
        String path = inventoryObservationsPath(countId);
        var batch = new JSONArray();
        int bytes = 0;
        // TagReader returns hexadecimal EPCs, so every character takes one UTF-8 byte.
        for (String epc : epcs) {
            int encodedSize = epc.length() + 3;
            if (encodedSize > INVENTORY_EPC_BATCH_BYTES) throw new IOException("EPC vượt kích thước cho phép.");
            if (bytes + encodedSize > INVENTORY_EPC_BATCH_BYTES) {
                addInventoryBatch(path, batch, device);
                batch = new JSONArray();
                bytes = 0;
            }
            batch.put(epc);
            bytes += encodedSize;
        }
        if (batch.length() > 0) addInventoryBatch(path, batch, device);
    }

    private void addInventoryBatch(String path, JSONArray batch, ReaderPairing.Binding device) throws Exception {
        add(path, new JSONObject().put("requestId", UUID.randomUUID().toString()).put("epcs", batch), device);
    }

    private static void checkInventoryReply(JSONObject reply, String countId, ReaderPairing.Binding device) throws Exception {
        if (!countId.equals(reply.getString("id")) || !device.warehouseId().equals(reply.getString("warehouseId"))) {
            throw new IOException("Phản hồi kiểm kê không khớp phiên và kho của thiết bị.");
        }
    }

    Counts countReceipt(String receiptId) throws Exception {
        return count(receiptPath(receiptId), binding());
    }

    boolean hasPendingPrint(String jobId) throws Exception {
        return count(printPath(jobId), binding()).pending() > 0;
    }

    Counts countInventoryBatches(String countId, ReaderPairing.Binding device) throws Exception {
        return count(inventoryObservationsPath(countId), device);
    }

    private Counts count(String path, ReaderPairing.Binding device) throws Exception {
        File directory = queue(device);
        if (directory == null) return new Counts(0, 0);
        synchronized (queueLock) {
            File[] files = directory.listFiles((dir, name) -> name.endsWith(".json") || name.endsWith(".json.rejected"));
            if (files == null) throw new IOException("Không đọc được hàng đợi");
            int pending = 0;
            int rejected = 0;
            for (File file : files) {
                if (!event(file).getString("path").equals(path)) continue;
                if (file.getName().endsWith(".rejected")) rejected++;
                else pending++;
            }
            return new Counts(pending, rejected);
        }
    }

    private static JSONObject event(File file) throws Exception {
        return new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
    }

    void add(String path, JSONObject body) throws Exception {
        add(path, body, binding());
    }

    private void add(String path, JSONObject body, ReaderPairing.Binding device) throws Exception {
        File directory = queue(device);
        if (directory == null) throw new IOException("Hãy ghép thiết bị với kho trước khi quét.");
        String id = body.getString("requestId");
        byte[] bytes = new JSONObject().put("path", path).put("body", body)
                .toString().getBytes(StandardCharsets.UTF_8);
        File temp = new File(directory, id + ".tmp");
        try (FileOutputStream out = new FileOutputStream(temp)) {
            out.write(bytes);
            out.getFD().sync();
        }
        synchronized (queueLock) {
            Files.move(temp.toPath(), new File(directory, id + ".json").toPath(), StandardCopyOption.ATOMIC_MOVE);
        }
        if (BuildConfig.DEBUG) Log.i("HTMartScan", "QUEUED " + id + " " + path);
    }

    private HttpURLConnection connect(String path, SSLSocketFactory client) throws IOException {
        HttpURLConnection http = (HttpURLConnection) new URL(origin + path).openConnection();
        if (client != null) ((HttpsURLConnection) http).setSSLSocketFactory(client);
        http.setConnectTimeout(2000);
        http.setReadTimeout(3000);
        http.setInstanceFollowRedirects(false);
        return http;
    }

    int readyStatus() throws Exception {
        if (pairing != null) return pairing.check();
        return readyStatus(identity == null ? null : identity.socketFactory());
    }

    private int readyStatus(SSLSocketFactory client) throws IOException {
        if (!origin.startsWith("https://")) throw new IOException("Cần cấu hình HTTPS");
        HttpURLConnection http = connect("/ready", client);
        try {
            int status = http.getResponseCode();
            if (status == 409 && !"pending".equals(http.getHeaderField("X-HTMart-Enrollment"))) {
                throw new IOException("HTTP 409");
            }
            return status;
        }
        finally { http.disconnect(); }
    }

    void checkWifi() throws Exception {
        int status = readyStatus();
        if (status != 204) throw new IOException("HTTP " + status);
    }

    private void flush() {
        ReaderPairing.Binding device = binding();
        File directory = queue(device);
        if (directory == null) return;
        File[] events = directory.listFiles((dir, name) -> name.endsWith(".json"));
        if (events == null) { Log.e("HTMartScan", "Không đọc được hàng đợi"); return; }
        Arrays.sort(events);
        for (File file : events) {
            try {
                JSONObject event = event(file);
                String path = event.getString("path");
                JSONObject body = event.getJSONObject("body");
                HttpURLConnection http = pairing == null ? connect(path, identity == null ? null : identity.socketFactory())
                        : pairing.connect(path, device.credential());
                int status;
                boolean licenseExpired;
                JSONObject reply = null;
                String errorCode = "";
                try {
                    http.setRequestMethod("POST");
                    http.setRequestProperty("Content-Type", "application/json");
                    http.setDoOutput(true);
                    try (OutputStream out = http.getOutputStream()) {
                        out.write(body.toString().getBytes(StandardCharsets.UTF_8));
                    }
                    status = http.getResponseCode();
                    licenseExpired = status == 403 && "expired".equals(http.getHeaderField("X-HTMart-License"));
                    if (status == 200) {
                        try (InputStream in = http.getInputStream()) {
                            reply = new JSONObject(new String(in.readAllBytes(), StandardCharsets.UTF_8));
                        }
                    } else if (RECEIPT_PATH.matcher(path).matches() && http.getErrorStream() != null) {
                        try (InputStream in = http.getErrorStream()) {
                            errorCode = new JSONObject(new String(in.readNBytes(4096), StandardCharsets.UTF_8)).optString("code");
                        } catch (org.json.JSONException ignored) {
                            // Non-JSON proxy errors still use the HTTP status.
                        }
                    }
                } finally { http.disconnect(); }
                boolean rejected = status >= 400 && status < 500 && status != 408 && status != 429 && !licenseExpired &&
                        !((identity != null || pairing != null) && status == 401);
                if (status != 200 && !rejected) { Log.w("HTMartScan", "RETRY HTTP " + status); return; }

                ReceiptDelivery delivery = null;
                var receipt = RECEIPT_PATH.matcher(path);
                if (receipt.matches()) {
                    delivery = new ReceiptDelivery(receipt.group(1), body.getString("requestId"), status,
                            reply == null ? null : reply.getInt("scanned"), reply == null ? null : reply.getInt("expected"),
                            reply == null ? null : reply.optString("sku", null), errorCode);
                }
                PrintDelivery printDelivery = null;
                var print = PRINT_PATH.matcher(path);
                if (print.matches()) {
                    String jobId = print.group(1);
                    String printStatus = reply == null ? null : reply.getString("status");
                    if (reply != null && !jobId.equals(reply.getString("id"))) {
                        throw new IOException("Máy chủ phản hồi sai tác vụ đọc lại");
                    }
                    JSONObject measured = reply == null ? null : reply.optJSONObject("readback");
                    printDelivery = new PrintDelivery(jobId, status, printStatus,
                            measured == null ? "" : measured.getString("barcode"),
                            measured == null ? "" : measured.getJSONArray("epcs").optString(0, ""));
                }
                var inventory = INVENTORY_OBSERVATIONS.matcher(path);
                if (reply != null && device != null && inventory.matches()) {
                    checkInventoryReply(reply, inventory.group(1), device);
                }
                synchronized (queueLock) {
                    if (rejected) {
                        Files.move(file.toPath(), new File(directory, file.getName() + ".rejected").toPath());
                    } else {
                        Files.delete(file.toPath());
                    }
                }
                if (BuildConfig.DEBUG) {
                    if (rejected) Log.e("HTMartScan", "REJECT " + status + " " + file.getName());
                    else Log.i("HTMartScan", "ACK " + file.getName());
                }
                if (delivery != null) {
                    for (var observer : receiptObservers) observer.accept(delivery);
                }
                if (printDelivery != null) {
                    for (var observer : printObservers) observer.accept(printDelivery);
                }
            } catch (Exception e) {
                if (BuildConfig.DEBUG) Log.w("HTMartScan", "PENDING " + file.getName() + " " + e);
                else Log.w("HTMartScan", "Đang chờ gửi lượt quét");
                return;
            }
        }
    }
}
