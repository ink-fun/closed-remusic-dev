package app.yrm.remusic;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Токен Яндекса. В WebView он не попадает: интерфейс получает только метку __YRM_TOKEN__,
 * настоящий токен подставляется в запросы к серверам Яндекса в NativeBridge.
 * Хранится зашифрованным ключом из Android Keystore (AES-GCM); если Keystore на телефоне
 * сломан — в закрытых настройках приложения без шифрования (keystoreOk() == false).
 */
final class TokenStore {
    static final String MARK = "__YRM_TOKEN__";
    static final String NEW_MARK = "__YRM_NEW_TOKEN__";

    private static final String PREFS = "yrm_secure";
    private static final String K_ENC = "token_enc";
    private static final String K_PLAIN = "token_plain";
    private static final String ALIAS = "yrm_token_key";
    private static TokenStore instance;

    private final SharedPreferences prefs;
    private boolean loaded;
    private String saved;      // сохранённый токен
    private String staged;     // проверяемый токен (до commit)
    private String pendingNew; // токен из окна входа или ответа OAuth, ещё не переданный в begin
    private boolean keystoreOk = true;

    static synchronized void init(Context c) {
        if (instance == null) instance = new TokenStore(c.getApplicationContext());
    }

    static TokenStore get() {
        return instance;
    }

    private TokenStore(Context c) {
        prefs = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    synchronized boolean keystoreOk() {
        load();
        return keystoreOk;
    }

    synchronized boolean has() {
        load();
        return saved != null;
    }

    /** Токен для запроса: проверяемый (во время входа) или сохранённый. */
    synchronized String current() {
        load();
        return staged != null ? staged : saved;
    }

    synchronized void setPendingNew(String t) {
        pendingNew = clean(t);
    }

    /** Начать вход с токеном: t — сам токен или метка __YRM_NEW_TOKEN__ (токен из окна входа / OAuth). */
    synchronized boolean begin(String t) {
        String v = t;
        if (NEW_MARK.equals(v)) {
            v = pendingNew;
            pendingNew = null;
        }
        v = clean(v);
        if (v == null || MARK.equals(v) || NEW_MARK.equals(v)) return false;
        staged = v;
        return true;
    }

    synchronized void commit() {
        if (staged != null) {
            persist(staged);
            saved = staged;
        }
        staged = null;
    }

    synchronized void rollback() {
        staged = null;
    }

    synchronized void clear() {
        staged = null;
        pendingNew = null;
        saved = null;
        loaded = true;
        prefs.edit().remove(K_ENC).remove(K_PLAIN).apply();
    }

    private static String clean(String t) {
        if (t == null) return null;
        String s = t.trim();
        return s.isEmpty() ? null : s;
    }

    private void load() {
        if (loaded) return;
        loaded = true;
        String enc = prefs.getString(K_ENC, null);
        if (enc != null) {
            try {
                saved = decrypt(enc);
            } catch (Exception e) {
                AppLog.w("token: saved token cannot be decrypted — " + AppLog.describe(e));
                prefs.edit().remove(K_ENC).apply();
                saved = null;
            }
            return;
        }
        String plain = prefs.getString(K_PLAIN, null);
        if (plain != null) {
            saved = plain;
            try {
                prefs.edit().putString(K_ENC, encrypt(plain)).remove(K_PLAIN).apply();
            } catch (Exception e) {
                keystoreOk = false;
            }
        }
    }

    private void persist(String token) {
        try {
            prefs.edit().putString(K_ENC, encrypt(token)).remove(K_PLAIN).apply();
            keystoreOk = true;
        } catch (Exception e) {
            AppLog.w("token: Android Keystore unavailable, token saved without encryption — " + AppLog.describe(e));
            keystoreOk = false;
            prefs.edit().putString(K_PLAIN, token).remove(K_ENC).apply();
        }
    }

    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        KeyStore.Entry entry = ks.getEntry(ALIAS, null);
        if (entry instanceof KeyStore.SecretKeyEntry) return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return g.generateKey();
    }

    private static String encrypt(String s) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key());
        byte[] iv = c.getIV();
        byte[] ct = c.doFinal(s.getBytes(StandardCharsets.UTF_8));
        byte[] out = new byte[1 + iv.length + ct.length];
        out[0] = (byte) iv.length;
        System.arraycopy(iv, 0, out, 1, iv.length);
        System.arraycopy(ct, 0, out, 1 + iv.length, ct.length);
        return Base64.encodeToString(out, Base64.NO_WRAP);
    }

    private static String decrypt(String b64) throws Exception {
        byte[] in = Base64.decode(b64, Base64.NO_WRAP);
        int n = in.length > 0 ? in[0] & 0xff : 0;
        if (n < 12 || n > 16 || in.length <= 1 + n) throw new IllegalStateException("bad data");
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, in, 1, n));
        byte[] pt = c.doFinal(in, 1 + n, in.length - 1 - n);
        return new String(pt, StandardCharsets.UTF_8);
    }
}
