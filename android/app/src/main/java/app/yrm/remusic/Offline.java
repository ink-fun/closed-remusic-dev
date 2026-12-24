package app.yrm.remusic;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedOutputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.crypto.Cipher;
import javax.crypto.CipherOutputStream;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Офлайн-режим на Android: треки сохраняются во внутреннюю память приложения (files/offline)
 * в зашифрованном виде — другие приложения их не видят, а скопированный файл не откроется.
 *  - звук и обложки — AES-256-CTR (перемотка расшифровывает только нужный кусок), формат как на компьютере:
 *    'YRMO' + версия + 3 байта запаса + IV (16) + данные;
 *  - список (index.yrmi) — AES-256-GCM;
 *  - ключ — в настройках приложения, зашифрованный ключом из Android Keystore (если он работает);
 *  - страница берёт звук по адресу https://appassets.androidplatform.net/offline/t/<id> (WebGate), с Range.
 * Скачивание и сборку файла делает Downloads.java — здесь только шифрование, список и выдача.
 */
final class Offline {
    private static final byte[] MAGIC = {'Y', 'R', 'M', 'O'};
    private static final byte[] INDEX_MAGIC = {'Y', 'R', 'M', 'I'};
    private static final int HEAD = 24;
    private static final int IMG_MAX = 2 * 1024 * 1024;
    private static final String PREFS = "yrm_offline";
    private static final String K_ENC = "key_enc";
    private static final String K_PLAIN = "key_plain";
    private static final String ALIAS = "yrm_offline_key";
    private static final Pattern FID = Pattern.compile("^[a-f0-9]{24}$");
    private static final Pattern OFF_ID = Pattern.compile("^(ym|ext):[\\w:.\\-]{1,160}$");
    private static final Pattern RANGE = Pattern.compile("^bytes=(\\d*)-(\\d*)$", Pattern.CASE_INSENSITIVE);
    private static Offline instance;

    private final File dir;
    private final SharedPreferences prefs;
    private final SecureRandom rnd = new SecureRandom();
    private final Map<String, JSONObject> entries = new LinkedHashMap<>();
    private final Set<String> pending = Collections.synchronizedSet(new HashSet<>());
    private byte[] key;
    private boolean keyProtected;
    private boolean loaded;

    static synchronized void init(Context c) {
        if (instance == null) instance = new Offline(c.getApplicationContext());
    }

    static Offline get() {
        return instance;
    }

    private Offline(Context c) {
        dir = new File(c.getFilesDir(), "offline");
        prefs = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    // ---------- Ключ ----------

    private synchronized byte[] key(boolean create) {
        if (key != null) return key;
        String enc = prefs.getString(K_ENC, null);
        if (enc != null) {
            try {
                key = unwrap(enc);
                keyProtected = true;
            } catch (Exception e) {
                AppLog.w("offline: key unwrap failed (" + AppLog.describe(e) + ")");
                key = null;
            }
        }
        if (key == null) {
            String plain = prefs.getString(K_PLAIN, null);
            if (plain != null) {
                key = Base64.decode(plain, Base64.NO_WRAP);
                keyProtected = false;
            }
        }
        if (key != null && key.length != 32) key = null;
        if (key == null && create) {
            key = new byte[32];
            rnd.nextBytes(key);
            try {
                prefs.edit().putString(K_ENC, wrap(key)).remove(K_PLAIN).commit();
                keyProtected = true;
            } catch (Exception e) {
                AppLog.w("offline: keystore unavailable, key stored in app data (" + AppLog.describe(e) + ")");
                prefs.edit().putString(K_PLAIN, Base64.encodeToString(key, Base64.NO_WRAP)).remove(K_ENC).commit();
                keyProtected = false;
            }
        }
        return key;
    }

    private static SecretKey keystoreKey() throws Exception {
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

    private static String wrap(byte[] data) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, keystoreKey());
        byte[] iv = c.getIV();
        byte[] ct = c.doFinal(data);
        byte[] out = new byte[1 + iv.length + ct.length];
        out[0] = (byte) iv.length;
        System.arraycopy(iv, 0, out, 1, iv.length);
        System.arraycopy(ct, 0, out, 1 + iv.length, ct.length);
        return Base64.encodeToString(out, Base64.NO_WRAP);
    }

    private static byte[] unwrap(String b64) throws Exception {
        byte[] in = Base64.decode(b64, Base64.NO_WRAP);
        int n = in.length > 0 ? in[0] & 0xff : 0;
        if (n < 12 || n > 16 || in.length <= 1 + n) throw new IllegalStateException("bad data");
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, keystoreKey(), new GCMParameterSpec(128, in, 1, n));
        return c.doFinal(in, 1 + n, in.length - 1 - n);
    }

    /** IV + n блоков по 16 байт: счётчик CTR — 128-битное число (big-endian). */
    static byte[] ivAdd(byte[] iv, long n) {
        BigInteger v = new BigInteger(1, iv).add(BigInteger.valueOf(n)).mod(BigInteger.ONE.shiftLeft(128));
        byte[] raw = v.toByteArray();
        byte[] out = new byte[16];
        int len = Math.min(16, raw.length);
        System.arraycopy(raw, raw.length - len, out, 16 - len, len);
        return out;
    }

    private static Cipher ctr(byte[] k, byte[] iv, long block, int mode) throws GeneralSecurityException {
        Cipher c = Cipher.getInstance("AES/CTR/NoPadding");
        c.init(mode, new SecretKeySpec(k, "AES"), new IvParameterSpec(ivAdd(iv, block)));
        return c;
    }

    // ---------- Список ----------

    private File indexFile() {
        return new File(dir, "index.yrmi");
    }

    private File fileOf(String fid) {
        return new File(dir, fid + ".yrmo");
    }

    private synchronized void load() {
        if (loaded) return;
        loaded = true;
        File f = indexFile();
        if (!f.isFile()) return;
        byte[] k = key(false);
        try {
            byte[] buf = readAll(f);
            if (k == null || buf.length < 32 || !startsWith(buf, INDEX_MAGIC)) throw new IllegalStateException("bad index");
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(k, "AES"), new GCMParameterSpec(128, buf, 4, 12));
            // В файле: метка (4) + IV (12) + тег (16) + данные; Java ждёт данные + тег.
            byte[] ct = new byte[buf.length - 32 + 16];
            System.arraycopy(buf, 32, ct, 0, buf.length - 32);
            System.arraycopy(buf, 16, ct, buf.length - 32, 16);
            JSONArray arr = new JSONArray(new String(c.doFinal(ct), StandardCharsets.UTF_8));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject e = arr.optJSONObject(i);
                if (e == null) continue;
                String id = e.optString("id", "");
                if (OFF_ID.matcher(id).matches() && FID.matcher(e.optString("f", "")).matches()) entries.put(id, e);
            }
        } catch (Exception e) {
            AppLog.w("offline: index unreadable — offline library reset (" + AppLog.describe(e) + ")");
            entries.clear();
            wipe();
        }
    }

    private synchronized void saveIndex() throws IOException {
        byte[] k = key(true);
        JSONArray arr = new JSONArray();
        for (JSONObject e : entries.values()) arr.put(e);
        byte[] iv = new byte[12];
        rnd.nextBytes(iv);
        byte[] out;
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(k, "AES"), new GCMParameterSpec(128, iv));
            out = c.doFinal(arr.toString().getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException e) {
            throw new IOException("encrypt index: " + e.getMessage(), e);
        }
        mkdirs();
        File tmp = new File(dir, "index.yrmi.part");
        try (FileOutputStream fo = new FileOutputStream(tmp)) {
            fo.write(INDEX_MAGIC);
            fo.write(iv);
            fo.write(out, out.length - 16, 16);
            fo.write(out, 0, out.length - 16);
            fo.getFD().sync();
        }
        if (!tmp.renameTo(indexFile())) throw new IOException("cannot save offline index");
    }

    private void wipe() {
        File[] list = dir.listFiles();
        if (list == null) return;
        for (File f : list) {
            String n = f.getName();
            if (n.endsWith(".yrmo") || n.endsWith(".yrmi") || n.endsWith(".part")) {
                if (!f.delete()) f.deleteOnExit();
            }
        }
    }

    private void mkdirs() throws IOException {
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("cannot create " + dir);
    }

    private String newFid() {
        byte[] b = new byte[12];
        rnd.nextBytes(b);
        StringBuilder sb = new StringBuilder(24);
        for (byte x : b) sb.append(String.format(Locale.ROOT, "%02x", x & 0xff));
        return sb.toString();
    }

    private static JSONObject publicItem(JSONObject e) throws JSONException {
        String c = e.optString("c", "");
        JSONObject o = new JSONObject();
        o.put("id", e.optString("id"));
        o.put("url", WebGate.ORIGIN + "/offline/t/" + e.optString("f"));
        o.put("coverUrl", c.isEmpty() ? "" : WebGate.ORIGIN + "/offline/c/" + c);
        o.put("size", e.optLong("size", 0));
        o.put("format", e.optString("format", ""));
        o.put("codec", e.optString("codec", ""));
        o.put("bitrate", e.optInt("bitrate", 0) > 0 ? e.optInt("bitrate") : JSONObject.NULL);
        o.put("quality", e.optString("quality", ""));
        o.put("via", e.optString("via", ""));
        o.put("added", e.optLong("added", 0));
        o.put("track", e.opt("track") != null ? e.opt("track") : JSONObject.NULL);
        return o;
    }

    synchronized JSONObject list() throws JSONException {
        load();
        List<JSONObject> all = new ArrayList<>(entries.values());
        Collections.sort(all, (a, b) -> Long.compare(b.optLong("added", 0), a.optLong("added", 0)));
        JSONArray items = new JSONArray();
        long bytes = 0;
        for (JSONObject e : all) {
            items.put(publicItem(e));
            bytes += e.optLong("size", 0);
        }
        key(false);
        return new JSONObject().put("items", items).put("bytes", bytes).put("protected", key == null || keyProtected);
    }

    private void removeFiles(JSONObject e) {
        File a = fileOf(e.optString("f"));
        if (a.exists() && !a.delete()) a.deleteOnExit();
        String c = e.optString("c", "");
        if (!c.isEmpty()) {
            File b = fileOf(c);
            if (b.exists() && !b.delete()) b.deleteOnExit();
        }
    }

    synchronized int remove(JSONArray ids) throws IOException {
        load();
        int n = 0;
        for (int i = 0; ids != null && i < ids.length(); i++) {
            JSONObject e = entries.remove(ids.optString(i, ""));
            if (e == null) continue;
            removeFiles(e);
            n++;
        }
        if (n > 0) saveIndex();
        return n;
    }

    synchronized void clear() throws IOException {
        load();
        entries.clear();
        wipe();
        saveIndex();
    }

    // ---------- Сохранение (из Downloads.finish) ----------

    JSONObject store(Downloads.Job job, RandomAccessFile f, long size, AudioFile.Layout lay, String format, String mime, JSONObject a, OkHttpClient http)
            throws IOException, Downloads.DlException {
        String offId = a.optString("offId", "");
        if (!OFF_ID.matcher(offId).matches()) throw new Downloads.DlException("нечего сохранять", "dl-bad-job");
        load();
        byte[] k = key(true);
        mkdirs();
        String fid = newFid();
        File target = fileOf(fid);
        File tmp = new File(dir, fid + ".yrmo.part");
        String cover = "";
        pending.add(fid);
        try {
            byte[] iv = new byte[16];
            rnd.nextBytes(iv);
            long n;
            try (FileOutputStream fo = new FileOutputStream(tmp)) {
                fo.write(MAGIC);
                fo.write(new byte[] {1, 0, 0, 0});
                fo.write(iv);
                CipherOutputStream co = new CipherOutputStream(new BufferedOutputStream(fo, 256 * 1024), ctr(k, iv, 0, Cipher.ENCRYPT_MODE));
                n = Downloads.write(job, f, co, lay, size);
                co.close();
            } catch (GeneralSecurityException e) {
                throw new IOException("encrypt: " + e.getMessage(), e);
            }
            job.check();
            if (!tmp.renameTo(target)) throw new IOException("cannot save offline file");
            String cmime = "";
            byte[] pic = fetchCover(http, a.optString("cover", ""));
            String pm = pic != null ? sniffImage(pic) : null;
            if (pm != null) {
                String cf = newFid();
                try {
                    encryptBytes(k, pic, cf);
                    cover = cf;
                    cmime = pm;
                } catch (IOException | GeneralSecurityException e) {
                    AppLog.w("offline: cover not saved (" + AppLog.describe(e) + ")");
                }
            }
            JSONObject e = new JSONObject();
            e.put("id", offId);
            e.put("f", fid);
            e.put("c", cover);
            e.put("cmime", cmime);
            e.put("size", n);
            e.put("mime", mime);
            e.put("format", format);
            e.put("quality", a.optString("quality", ""));
            e.put("codec", a.optString("codec", ""));
            int br = a.optInt("bitrate", 0);
            if (br > 0) e.put("bitrate", br);
            e.put("via", a.optString("via", ""));
            e.put("added", System.currentTimeMillis());
            String tj = a.optString("track", "null");
            Object track = JSONObject.NULL;
            try {
                track = tj.isEmpty() || tj.equals("null") ? JSONObject.NULL : new JSONObject(tj);
            } catch (JSONException ignored) {
                // описание трека не разобралось — сохраним без него
            }
            e.put("track", track);
            synchronized (this) {
                JSONObject old = entries.put(offId, e);
                saveIndex();
                if (old != null) removeFiles(old);
            }
            AppLog.i("offline: saved (" + format + ", " + n + " bytes)");
            return publicItem(e);
        } catch (JSONException e) {
            cleanupFailed(target, tmp, cover);
            throw new IOException("offline index: " + e.getMessage(), e);
        } catch (IOException | Downloads.DlException | RuntimeException e) {
            cleanupFailed(target, tmp, cover);
            throw e;
        } finally {
            pending.remove(fid);
        }
    }

    private void cleanupFailed(File target, File tmp, String cover) {
        if (target.exists() && !target.delete()) target.deleteOnExit();
        if (tmp.exists() && !tmp.delete()) tmp.deleteOnExit();
        if (!cover.isEmpty()) {
            File c = fileOf(cover);
            if (c.exists() && !c.delete()) c.deleteOnExit();
        }
    }

    private void encryptBytes(byte[] k, byte[] data, String fid) throws IOException, GeneralSecurityException {
        byte[] iv = new byte[16];
        rnd.nextBytes(iv);
        byte[] ct = ctr(k, iv, 0, Cipher.ENCRYPT_MODE).doFinal(data);
        File tmp = new File(dir, fid + ".yrmo.part");
        try (FileOutputStream fo = new FileOutputStream(tmp)) {
            fo.write(MAGIC);
            fo.write(new byte[] {1, 0, 0, 0});
            fo.write(iv);
            fo.write(ct);
        }
        if (!tmp.renameTo(fileOf(fid))) throw new IOException("cannot save cover");
    }

    private static byte[] fetchCover(OkHttpClient http, String url) {
        if (url == null || !url.toLowerCase(Locale.ROOT).startsWith("https://")) return null;
        try {
            Request req = new Request.Builder().url(url).build();
            try (Response r = http.newBuilder().callTimeout(20, TimeUnit.SECONDS).build().newCall(req).execute()) {
                ResponseBody b = r.body();
                if (!r.isSuccessful() || b == null) return null;
                long len = b.contentLength();
                if (len > IMG_MAX) return null;
                byte[] data = b.bytes();
                return data.length > 64 && data.length < IMG_MAX ? data : null;
            }
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    private static String sniffImage(byte[] b) {
        if (b.length > 3 && (b[0] & 0xff) == 0xff && (b[1] & 0xff) == 0xd8 && (b[2] & 0xff) == 0xff) return "image/jpeg";
        if (b.length > 8 && (b[0] & 0xff) == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G') return "image/png";
        if (b.length > 12 && b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P') return "image/webp";
        return null;
    }

    // ---------- Выдача странице: /offline/t/<id>, /offline/c/<id> ----------

    WebResourceResponse serve(Uri u, Map<String, String> headers) {
        List<String> seg = u.getPathSegments();
        if (seg == null || seg.size() != 3 || !"offline".equals(seg.get(0))) return text(404);
        String kind = seg.get(1);
        String fid = seg.get(2);
        if ((!kind.equals("t") && !kind.equals("c")) || !FID.matcher(fid).matches() || pending.contains(fid)) return text(404);
        String mime = null;
        byte[] k;
        synchronized (this) {
            load();
            for (JSONObject e : entries.values()) {
                if (kind.equals("t") && fid.equals(e.optString("f"))) mime = e.optString("mime", "audio/mpeg");
                else if (kind.equals("c") && fid.equals(e.optString("c"))) mime = e.optString("cmime", "image/jpeg");
                if (mime != null) break;
            }
            k = key(false);
        }
        if (mime == null || k == null) return text(404);
        File file = fileOf(fid);
        long size = file.length() - HEAD;
        if (size <= 0) return text(404);
        long start = 0;
        long end = size - 1;
        boolean partial = false;
        String range = null;
        if (headers != null) {
            for (Map.Entry<String, String> h : headers.entrySet()) {
                if (h.getKey() != null && h.getKey().equalsIgnoreCase("Range")) range = h.getValue();
            }
        }
        Matcher m = range != null ? RANGE.matcher(range.trim()) : null;
        if (m != null && m.matches() && (!m.group(1).isEmpty() || !m.group(2).isEmpty())) {
            try {
                if (!m.group(1).isEmpty()) {
                    start = Long.parseLong(m.group(1));
                    if (!m.group(2).isEmpty()) end = Math.min(size - 1, Long.parseLong(m.group(2)));
                } else {
                    start = Math.max(0, size - Long.parseLong(m.group(2)));
                }
            } catch (NumberFormatException e) {
                return text(416);
            }
            if (start >= size || start > end) {
                Map<String, String> h = baseHeaders();
                h.put("Content-Range", "bytes */" + size);
                return new WebResourceResponse("text/plain", "utf-8", 416, WebGate.reason(416), h, new ByteArrayInputStream(new byte[0]));
            }
            partial = true;
        }
        Map<String, String> h = baseHeaders();
        h.put("Content-Length", String.valueOf(end - start + 1));
        h.put("Accept-Ranges", "bytes");
        if (partial) h.put("Content-Range", "bytes " + start + "-" + end + "/" + size);
        try {
            InputStream in = new DecryptStream(file, k, start, end);
            return new WebResourceResponse(mime, null, partial ? 206 : 200, WebGate.reason(partial ? 206 : 200), h, in);
        } catch (IOException | GeneralSecurityException e) {
            AppLog.w("offline: serve failed (" + AppLog.describe(e) + ")");
            return text(500);
        }
    }

    private static Map<String, String> baseHeaders() {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", "*");
        h.put("Access-Control-Expose-Headers", "Content-Length, Content-Range, Content-Type, Accept-Ranges");
        h.put("Cache-Control", "no-store");
        return h;
    }

    private static WebResourceResponse text(int code) {
        return new WebResourceResponse("text/plain", "utf-8", code, WebGate.reason(code), baseHeaders(), new ByteArrayInputStream(new byte[0]));
    }

    /** Расшифрованные байты [start, end] файла — читаются по мере надобности. */
    private static final class DecryptStream extends InputStream {
        private final RandomAccessFile raf;
        private final Cipher c;
        private final byte[] buf = new byte[64 * 1024];
        private long left;
        private int skip;
        private long want;
        private byte[] out;
        private int pos;
        private int len;

        DecryptStream(File f, byte[] k, long start, long end) throws IOException, GeneralSecurityException {
            raf = new RandomAccessFile(f, "r");
            try {
                byte[] head = new byte[HEAD];
                raf.readFully(head);
                if (!startsWith(head, MAGIC)) throw new IOException("bad offline file");
                byte[] iv = new byte[16];
                System.arraycopy(head, 8, iv, 0, 16);
                long block = start / 16;
                skip = (int) (start - block * 16);
                c = ctr(k, iv, block, Cipher.DECRYPT_MODE);
                raf.seek(HEAD + block * 16);
                left = end - block * 16 + 1;
                want = end - start + 1;
            } catch (IOException | GeneralSecurityException | RuntimeException e) {
                raf.close();
                throw e;
            }
        }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n < 0 ? -1 : one[0] & 0xff;
        }

        @Override
        public int read(byte[] b, int off, int n) throws IOException {
            if (n == 0) return 0;
            while (pos >= len) {
                if (left <= 0 || want <= 0) return -1;
                int k = raf.read(buf, 0, (int) Math.min(buf.length, left));
                if (k < 0) {
                    left = 0;
                    return -1;
                }
                left -= k;
                byte[] u = c.update(buf, 0, k);
                if (left <= 0) {
                    try {
                        byte[] fin = c.doFinal();
                        if (fin != null && fin.length > 0) u = concat(u, fin);
                    } catch (GeneralSecurityException e) {
                        throw new IOException(e);
                    }
                }
                out = u;
                pos = 0;
                len = u == null ? 0 : u.length;
                if (skip > 0) {
                    int s = Math.min(skip, len);
                    pos = s;
                    skip -= s;
                }
            }
            int r = (int) Math.min(Math.min(n, len - pos), want);
            System.arraycopy(out, pos, b, off, r);
            pos += r;
            want -= r;
            return r;
        }

        @Override
        public void close() throws IOException {
            raf.close();
        }
    }

    // ---------- Мелочи ----------

    private static byte[] concat(byte[] a, byte[] b) {
        if (a == null || a.length == 0) return b;
        byte[] r = new byte[a.length + b.length];
        System.arraycopy(a, 0, r, 0, a.length);
        System.arraycopy(b, 0, r, a.length, b.length);
        return r;
    }

    private static boolean startsWith(byte[] b, byte[] p) {
        if (b.length < p.length) return false;
        for (int i = 0; i < p.length; i++) if (b[i] != p[i]) return false;
        return true;
    }

    private static byte[] readAll(File f) throws IOException {
        try (FileInputStream in = new FileInputStream(f); ByteArrayOutputStream bo = new ByteArrayOutputStream()) {
            byte[] b = new byte[64 * 1024];
            int n;
            while ((n = in.read(b)) > 0) bo.write(b, 0, n);
            return bo.toByteArray();
        }
    }
}
