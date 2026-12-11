package vn.devone.htmart.tc22poc;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyInfo;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.Principal;
import java.security.PrivateKey;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;
import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.X509ExtendedKeyManager;

final class DeviceIdentity {
    private static final String STORE = "AndroidKeyStore";
    private final AtomicFile active;
    private SSLSocketFactory factory;

    DeviceIdentity(Context context) {
        active = new AtomicFile(new File(context.getFilesDir(), "tc22r-active-identity.json"));
    }

    private static String alias(String slot) {
        if (slot == null || !slot.matches("[A-Za-z0-9_-]{1,32}")) {
            throw new IllegalArgumentException("Mã khóa TC22R không hợp lệ");
        }
        return "htmart-tc22r-tls-" + slot;
    }

    private static KeyStore keyStore() throws Exception {
        KeyStore store = KeyStore.getInstance(STORE);
        store.load(null);
        return store;
    }

    synchronized Registration register(String slot) throws Exception {
        String alias = alias(slot);
        KeyStore store = keyStore();
        if (!store.containsAlias(alias)) {
            KeyPairGenerator keys = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE);
            keys.initialize(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                    // Conscrypt hashes the TLS transcript before calling the Keystore signer.
                    .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256)
                    .build());
            keys.generateKeyPair();
        }
        PrivateKey key = (PrivateKey) store.getKey(alias, null);
        KeyInfo info = KeyFactory.getInstance(key.getAlgorithm(), STORE).getKeySpec(key, KeyInfo.class);
        return new Registration(store.getCertificate(alias).getEncoded(), info.getSecurityLevel());
    }

    record Registration(byte[] certificate, int securityLevel) {}

    interface VerifyConnection {
        int check(SSLSocketFactory candidate) throws IOException;
    }

    synchronized int activate(String slot, byte[] certificates, VerifyConnection verify) throws Exception {
        SSLSocketFactory next = initialize(slot, certificates);
        int status = verify.check(next);
        if (status != 204 && (status != 409 || factory != null || active.getBaseFile().exists())) {
            throw new IOException("HTTP " + status);
        }
        byte[] record = new JSONObject().put("slot", slot)
                .put("certificates", Base64.encodeToString(certificates, Base64.NO_WRAP))
                .toString().getBytes(StandardCharsets.UTF_8);
        FileOutputStream stream = active.startWrite();
        try {
            stream.write(record);
            active.finishWrite(stream);
        } catch (IOException e) {
            active.failWrite(stream);
            throw e;
        }
        factory = next;
        return status;
    }

    synchronized SSLSocketFactory socketFactory() throws IOException {
        if (factory != null) return factory;
        try {
            JSONObject saved = new JSONObject(new String(active.readFully(), StandardCharsets.UTF_8));
            factory = initialize(saved.getString("slot"), Base64.decode(saved.getString("certificates"), Base64.DEFAULT));
            return factory;
        } catch (Exception e) {
            throw new IOException("Cần danh tính thiết bị TC22R đang hiệu lực", e);
        }
    }

    private static SSLSocketFactory initialize(String slot, byte[] encoded) throws Exception {
        String alias = alias(slot);
        KeyStore store = keyStore();
        PrivateKey key = (PrivateKey) store.getKey(alias, null);
        X509Certificate[] chain = CertificateFactory.getInstance("X.509")
                .generateCertificates(new ByteArrayInputStream(encoded)).toArray(X509Certificate[]::new);
        if (key == null || chain.length == 0 ||
                !chain[0].getPublicKey().equals(store.getCertificate(alias).getPublicKey())) {
            throw new IllegalArgumentException("Chứng chỉ không khớp khóa trên TC22R");
        }
        chain[0].checkValidity();
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(new KeyManager[]{new ClientKey(alias, key, chain)}, null, null);
        return tls.getSocketFactory();
    }

    private static final class ClientKey extends X509ExtendedKeyManager {
        private final String alias;
        private final PrivateKey key;
        private final X509Certificate[] chain;

        ClientKey(String alias, PrivateKey key, X509Certificate[] chain) {
            this.alias = alias;
            this.key = key;
            this.chain = chain;
        }

        @Override public String[] getClientAliases(String type, Principal[] issuers) {
            if (!"EC".equals(type) && (type == null || !type.startsWith("EC_"))) return null;
            if (issuers != null && issuers.length > 0 && Arrays.stream(chain).noneMatch(
                    cert -> Arrays.asList(issuers).contains(cert.getIssuerX500Principal()))) return null;
            return new String[]{alias};
        }

        private String choose(String[] types, Principal[] issuers) {
            for (String type : types) {
                if (getClientAliases(type, issuers) != null) return alias;
            }
            return null;
        }

        @Override public String chooseClientAlias(String[] types, Principal[] issuers, Socket socket) {
            return choose(types, issuers);
        }

        @Override public String chooseEngineClientAlias(String[] types, Principal[] issuers, SSLEngine engine) {
            return choose(types, issuers);
        }

        @Override public X509Certificate[] getCertificateChain(String selected) {
            return alias.equals(selected) ? chain.clone() : null;
        }

        @Override public PrivateKey getPrivateKey(String selected) { return alias.equals(selected) ? key : null; }
        @Override public String[] getServerAliases(String type, Principal[] issuers) { return null; }
        @Override public String chooseServerAlias(String type, Principal[] issuers, Socket socket) { return null; }
    }
}
