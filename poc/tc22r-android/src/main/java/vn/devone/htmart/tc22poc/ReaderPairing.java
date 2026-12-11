package vn.devone.htmart.tc22poc;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;
import org.json.JSONObject;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;

final class ReaderPairing {
    private static final String PREFIX = "/api/backend/paired-reader";
    private static final String ALIAS = "htmart_reader_pairing_v1";
    private static final String CIPHER = "AES/GCM/NoPadding";
    private static final int IV_LENGTH = 12;
    private final String origin;
    private final AtomicFile storage;
    private final SecureRandom random = new SecureRandom();
    private volatile Binding binding;
    private Pending pending;

    record Binding(String credential, String customerId, String warehouseId, String deviceId, String warehouseName,
                   String codeHash) {
        String queueName() {
            return "qr_queue_" + digest(customerId + "/" + warehouseId + "/" + deviceId);
        }
    }
    private record Pending(String codeHash, String credential) {}

    ReaderPairing(Context context, String origin) {
        this.origin = origin;
        storage = new AtomicFile(new File(context.getNoBackupFilesDir(), "reader-pairing-v1"));
        if (!storage.getBaseFile().exists()) return;
        try {
            byte[] saved = storage.readFully();
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, saved, 0, IV_LENGTH));
            JSONObject state = new JSONObject(new String(
                    cipher.doFinal(saved, IV_LENGTH, saved.length - IV_LENGTH), StandardCharsets.UTF_8));
            if (!origin.equals(state.getString("origin"))) return;
            JSONObject active = state.optJSONObject("active");
            if (active != null) binding = binding(active, active.getString("credential"), active.optString("codeHash"));
            JSONObject awaiting = state.optJSONObject("pending");
            if (awaiting != null) pending = new Pending(awaiting.getString("codeHash"), awaiting.getString("credential"));
        } catch (Exception ignored) {
            // An unreadable or restored registration must be paired again.
            binding = null;
            pending = null;
        }
    }

    Binding binding() { return binding; }

    synchronized Binding pair(String payload) throws Exception {
        if (!payload.matches("HTMART:[A-Za-z0-9_-]{43}")) throw new IOException("Hãy quét mã QR trên màn Thiết bị của HTMart.");
        String code = payload.substring("HTMART:".length());
        String hash = digest(code);
        Binding current = binding;
        if (current != null && hash.equals(current.codeHash())) {
            // A second scan of this QR checks the existing grant without asking to redeem it again.
            request("/ready", current.credential(), null);
            return current;
        }
        if (pending == null || !hash.equals(pending.codeHash())) {
            byte[] bytes = new byte[32];
            random.nextBytes(bytes);
            Pending newPending = new Pending(hash, Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP));
            save(binding, newPending);
            pending = newPending;
        }

        String credential = pending.credential();
        JSONObject input = new JSONObject().put("code", code).put("credential", credential);
        try {
            return finish(binding(request("/redeem", null, input), credential, hash));
        } catch (HttpFailure failure) {
            // The connection can be lost after the server has committed the pairing.
            if (failure.status == 401) {
                try { return finish(binding(request("/ready", credential, null), credential, hash)); }
                catch (HttpFailure retry) { if (retry.status != 401) throw retry; }
            }
            throw failure;
        }
    }

    synchronized int check() throws Exception {
        if (pending != null) {
            try {
                finish(binding(request("/ready", pending.credential(), null), pending.credential(), pending.codeHash()));
                return 204;
            } catch (HttpFailure failure) {
                if (failure.status != 401) return failure.status;
            }
        }
        if (binding == null) return 401;
        try {
            request("/ready", binding.credential(), null);
            return 204;
        } catch (HttpFailure failure) {
            return failure.status;
        }
    }

    HttpsURLConnection connect(String path, String credential) throws IOException {
        HttpsURLConnection http = (HttpsURLConnection) new URL(origin + PREFIX + path).openConnection();
        http.setConnectTimeout(4000);
        http.setReadTimeout(5000);
        http.setInstanceFollowRedirects(false);
        if (credential != null) http.setRequestProperty("Authorization", "Bearer reader." + credential);
        return http;
    }

    JSONObject openReceiptWork(String code, Binding device) throws Exception {
        return request("/receipt-work", device.credential(), new JSONObject().put("code", code));
    }

    private JSONObject request(String path, String credential, JSONObject input) throws Exception {
        var http = connect(path, credential);
        try {
            if (input != null) {
                http.setRequestMethod("POST");
                http.setRequestProperty("Content-Type", "application/json");
                http.setDoOutput(true);
                try (var out = http.getOutputStream()) { out.write(input.toString().getBytes(StandardCharsets.UTF_8)); }
            }
            int status = http.getResponseCode();
            if (status != 200) throw new HttpFailure(status);
            try (var in = http.getInputStream()) {
                return new JSONObject(new String(in.readNBytes(4096), StandardCharsets.UTF_8));
            }
        } finally { http.disconnect(); }
    }

    static final class HttpFailure extends IOException {
        final int status;
        HttpFailure(int status) {
            super(switch (status) {
                case 401 -> "Mã QR đã hết hạn hoặc đã được sử dụng. Hãy tạo mã mới trên web.";
                case 403 -> "Quyền sử dụng của kho đang bị khóa. Kiểm tra Key rồi thử lại.";
                default -> "Chưa ghép được thiết bị. Hãy kiểm tra kết nối rồi thử lại.";
            });
            this.status = status;
        }
    }

    private Binding finish(Binding next) throws Exception {
        save(next, null);
        binding = next;
        pending = null;
        return next;
    }

    private static Binding binding(JSONObject body, String credential, String codeHash) throws Exception {
        return new Binding(credential, body.getString("customerId"), body.getString("warehouseId"),
                body.getString("deviceId"), body.getString("warehouseName"), codeHash);
    }

    private void save(Binding active, Pending awaiting) throws Exception {
        JSONObject state = new JSONObject().put("origin", origin);
        if (active != null) state.put("active", new JSONObject().put("credential", active.credential())
                .put("customerId", active.customerId()).put("warehouseId", active.warehouseId())
                .put("deviceId", active.deviceId()).put("warehouseName", active.warehouseName()).put("codeHash", active.codeHash()));
        if (awaiting != null) state.put("pending", new JSONObject().put("credential", awaiting.credential())
                .put("codeHash", awaiting.codeHash()));
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE, key());
        byte[] iv = cipher.getIV();
        if (iv.length != IV_LENGTH) throw new IOException("Không lưu được quyền thiết bị.");
        byte[] encrypted = cipher.doFinal(state.toString().getBytes(StandardCharsets.UTF_8));
        byte[] saved = Arrays.copyOf(iv, iv.length + encrypted.length);
        System.arraycopy(encrypted, 0, saved, iv.length, encrypted.length);
        FileOutputStream out = storage.startWrite();
        try {
            out.write(saved);
            storage.finishWrite(out);
        } catch (IOException error) {
            storage.failWrite(out);
            throw error;
        }
    }

    private static SecretKey key() throws Exception {
        var store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.getKey(ALIAS, null) instanceof SecretKey existing) return existing;
        var generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    private static String digest(String value) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
            return Base64.encodeToString(hash, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
        } catch (java.security.NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
