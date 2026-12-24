package app.yrm.remusic;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.MimeTypeMap;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import okhttp3.CacheControl;
import okhttp3.Call;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Скачивание треков. Что и откуда качать и какие теги писать, решает src/android/backend.js
 * (через общий с компьютером downloads-core.js), а здесь:
 *  - загрузка кусками по 8 МБ (Range) или частями потока HLS во временный файл;
 *  - итоговый файл: формат по первым байтам, наши теги ID3 (MP3) или Vorbis comment (FLAC) вместо старых;
 *  - запись в «Музыка/Yandex ReMusic» через MediaStore (Android 10+) или прямо в папку Music (Android 7–9).
 * Файлы видны другим плеерам и файловым менеджерам.
 */
final class Downloads {
    static final String ROOT = "Yandex ReMusic";
    private static final long CHUNK = 8L * 1024 * 1024;
    private static final int RETRIES = 2;
    private static final long PROGRESS_MS = 300;
    private static final long STARTED = System.currentTimeMillis();
    private static final Pattern TOTAL = Pattern.compile("/(\\d+)\\s*$");
    private static final CacheControl NO_STORE = new CacheControl.Builder().noStore().build();

    /** Ошибка для интерфейса: текст и код (как в downloads-core.js). */
    static final class DlException extends Exception {
        final String code;

        DlException(String message, String code) {
            super(message);
            this.code = code;
        }
    }

    static final class Job {
        final String id;
        volatile boolean canceled;
        volatile Call call;

        Job(String id) {
            this.id = id;
        }

        void check() throws DlException {
            if (canceled) throw new DlException("скачивание отменено", "dl-canceled");
        }
    }

    /** Формат файла: расширение и MIME-тип. */
    private static final class Format {
        final String ext;
        final String mime;

        Format(String ext, String mime) {
            this.ext = ext;
            this.mime = mime;
        }
    }

    private static Format formatOf(String fmt) {
        switch (fmt) {
            case "flac": return new Format("flac", "audio/flac");
            case "m4a": return new Format("m4a", "audio/mp4");
            case "aac": return new Format("aac", "audio/aac");
            // .webm Android считает видео, а в папку «Музыка» MediaStore пускает только звук.
            case "webm": return new Format("weba", "audio/webm");
            case "ogg": return new Format("ogg", "audio/ogg");
            case "wav": return new Format("wav", "audio/x-wav");
            default: return new Format("mp3", "audio/mpeg");
        }
    }

    /** MIME-тип, под которым Android сам знает это расширение (иначе MediaStore может дописать своё). */
    private static String mimeFor(Format f) {
        String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(f.ext);
        return m != null && m.startsWith("audio/") ? m : f.mime;
    }

    private final MainActivity act;
    private final NativeBridge bridge;
    private final Context ctx;
    private final ExecutorService pool = Executors.newFixedThreadPool(3);
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();
    private volatile boolean cleaned;

    Downloads(MainActivity a, NativeBridge b) {
        act = a;
        bridge = b;
        ctx = a.getApplicationContext();
    }

    // ---------- Ответы в JavaScript ----------

    private void ok(String callId, JSONObject o) {
        bridge.reply(callId, true, o.toString());
    }

    private void fail(String callId, String message, String code) {
        try {
            bridge.reply(callId, false, new JSONObject().put("message", message).put("code", code).toString());
        } catch (JSONException e) {
            bridge.reply(callId, false, NativeBridge.err(message));
        }
    }

    private static JSONObject json(Object... kv) {
        JSONObject o = new JSONObject();
        try {
            for (int i = 0; i + 1 < kv.length; i += 2) o.put(String.valueOf(kv[i]), kv[i + 1]);
        } catch (JSONException ignored) {
            // не бывает
        }
        return o;
    }

    // ---------- Вызовы из моста ----------

    /** download: { id, urls, ranged, expect, folder, base, id3, flac, ua } → { uri, name, size, format }. */
    void start(String callId, JSONObject a) {
        final String id = a.optString("id", "");
        if (id.isEmpty() || jobs.containsKey(id)) {
            fail(callId, "нечего скачивать", "dl-bad-job");
            return;
        }
        final Job job = new Job(id);
        jobs.put(id, job);
        pool.execute(() -> {
            File tmp = null;
            try {
                cleanupOnce();
                tmp = tempFile(id);
                JSONObject r = run(job, a, tmp);
                ok(callId, r);
            } catch (DlException e) {
                if (!"dl-canceled".equals(e.code)) AppLog.w("download: " + e.code + " " + e.getMessage());
                fail(callId, e.getMessage(), e.code);
            } catch (IOException e) {
                if (job.canceled) {
                    fail(callId, "скачивание отменено", "dl-canceled");
                } else if (noSpace(e)) {
                    fail(callId, "в памяти телефона закончилось место", "ENOSPC");
                } else {
                    AppLog.w("download: " + AppLog.describe(e));
                    fail(callId, "нет соединения (" + Net.get().errorName(e) + ")", "dl-net");
                }
            } catch (RuntimeException e) {
                AppLog.e("download: " + AppLog.describe(e));
                fail(callId, "не удалось сохранить файл: " + AppLog.describe(e), "dl-error");
            } finally {
                jobs.remove(id);
                if (tmp != null && tmp.exists() && !tmp.delete()) tmp.deleteOnExit();
            }
        });
    }

    boolean cancel(String id) {
        Job j = jobs.get(id);
        if (j == null) return false;
        j.canceled = true;
        Call c = j.call;
        if (c != null) c.cancel();
        return true;
    }

    /** downloadFind: { folder, base, exts } → { uri, name } уже скачанного трека или {}. */
    void find(String callId, JSONObject a) {
        pool.execute(() -> {
            String folder = a.optString("folder", "");
            String base = a.optString("base", "");
            List<String> names = new ArrayList<>();
            JSONArray exts = a.optJSONArray("exts");
            for (int i = 0; exts != null && i < exts.length(); i++) {
                String e = exts.optString(i, "");
                if (e.matches("^[a-z0-9]{2,5}$")) names.add(base + "." + e);
            }
            if (base.isEmpty() || names.isEmpty()) {
                ok(callId, new JSONObject());
                return;
            }
            try {
                ok(callId, Build.VERSION.SDK_INT >= 29 ? findMedia(folder, names) : findFile(folder, names));
            } catch (RuntimeException e) {
                AppLog.w("download find: " + AppLog.describe(e));
                ok(callId, new JSONObject());
            }
        });
    }

    /** downloadOpen: { uri } → { ok } — открыть скачанный трек в другом приложении. */
    void open(String callId, JSONObject a) {
        final String s = a.optString("uri", "");
        pool.execute(() -> {
            Uri uri = null;
            String mime = null;
            try {
                if (s.startsWith("content://")) {
                    Uri u = Uri.parse(s);
                    if (MediaStore.AUTHORITY.equals(u.getAuthority())) {
                        uri = u;
                        mime = ctx.getContentResolver().getType(u);
                    }
                } else if (s.startsWith("/")) {
                    File f = new File(s);
                    if (f.isFile() && f.getCanonicalPath().startsWith(legacyRoot().getCanonicalPath() + File.separator)) {
                        String ext = s.substring(s.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
                        mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
                        uri = scan(f, mime);
                    }
                }
            } catch (IOException | RuntimeException e) {
                AppLog.w("download open: " + AppLog.describe(e));
            }
            if (uri == null) {
                ok(callId, json("ok", false));
                return;
            }
            final Uri u = uri;
            final String m = mime == null || mime.isEmpty() ? "audio/*" : mime;
            act.runOnUiThread(() -> ok(callId, json("ok", act.openAudio(u, m))));
        });
    }

    // ---------- Загрузка ----------

    private OkHttpClient client() {
        return Net.get().client().newBuilder().readTimeout(60, TimeUnit.SECONDS).build();
    }

    private File tempFile(String id) throws IOException {
        File dir = new File(ctx.getCacheDir(), "downloads");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("cannot create " + dir);
        return new File(dir, id.replaceAll("[^\\w-]", "_") + "-" + System.currentTimeMillis() + ".part");
    }

    /** Недокачанные файлы прошлых запусков. */
    private void cleanupOnce() {
        if (cleaned) return;
        cleaned = true;
        File[] old = new File(ctx.getCacheDir(), "downloads").listFiles();
        if (old == null) return;
        for (File f : old) {
            if (f.lastModified() < STARTED && !f.delete()) f.deleteOnExit();
        }
    }

    private JSONObject run(Job job, JSONObject a, File tmp) throws IOException, DlException {
        List<String> urls = new ArrayList<>();
        JSONArray arr = a.optJSONArray("urls");
        for (int i = 0; arr != null && i < arr.length(); i++) {
            String u = arr.optString(i, "");
            String low = u.toLowerCase(Locale.ROOT);
            if (!low.startsWith("https://") && !low.startsWith("http://")) throw new DlException("неверная ссылка на файл", "dl-bad-job");
            urls.add(u);
        }
        if (urls.isEmpty()) throw new DlException("нечего скачивать", "dl-bad-job");
        String ua = a.optString("ua", "");
        OkHttpClient http = client();
        Progress p = new Progress(job.id);
        long size;
        try (RandomAccessFile out = new RandomAccessFile(tmp, "rw")) {
            p.emit(true);
            if (a.optBoolean("ranged", true) && urls.size() == 1) fetchRanged(http, job, urls.get(0), ua, out, p);
            else fetchParts(http, job, urls, ua, out, p);
            size = out.getFilePointer();
            out.setLength(size);
        }
        job.check();
        p.frac = 1;
        p.emit(true);
        return finish(job, tmp, size, a);
    }

    private Response request(OkHttpClient http, Job job, String url, String ua, String range) throws IOException, DlException {
        IOException last = null;
        for (int attempt = 0; attempt <= RETRIES; attempt++) {
            job.check();
            Request.Builder rb = new Request.Builder().cacheControl(NO_STORE).header("Accept-Encoding", "identity");
            try {
                rb.url(url);
                if (!ua.isEmpty()) rb.header("User-Agent", ua);
            } catch (IllegalArgumentException e) {
                throw new DlException("неверная ссылка на файл", "dl-bad-job");
            }
            if (range != null) rb.header("Range", range);
            Call c = http.newCall(rb.build());
            job.call = c;
            if (job.canceled) c.cancel();
            try {
                Response r = c.execute();
                if (r.code() >= 500 && attempt < RETRIES) {
                    r.close();
                    pause(700L * (attempt + 1));
                    continue;
                }
                return r;
            } catch (IOException e) {
                job.check();
                last = e;
                if (attempt < RETRIES) pause(700L * (attempt + 1));
            }
        }
        throw last != null ? last : new IOException("no connection");
    }

    private static void pause(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static DlException httpError(int status) {
        if (status == 401 || status == 403) return new DlException("сервер не дал скачать файл (HTTP " + status + ") — попробуйте ещё раз", "dl-http");
        if (status == 404 || status == 410) return new DlException("файл на сервере не найден", "dl-http");
        return new DlException("ошибка сервера (HTTP " + status + ")", "dl-http");
    }

    private static long pipe(Job job, ResponseBody body, RandomAccessFile out, Progress p) throws IOException, DlException {
        byte[] buf = new byte[64 * 1024];
        long n = 0;
        try (InputStream in = body.byteStream()) {
            int k;
            while ((k = in.read(buf)) != -1) {
                job.check();
                out.write(buf, 0, k);
                n += k;
                p.add(k);
            }
        }
        return n;
    }

    /** Один файл по ссылке — кусками через Range (если сервер их понимает). */
    private void fetchRanged(OkHttpClient http, Job job, String url, String ua, RandomAccessFile out, Progress p) throws IOException, DlException {
        long pos = 0;
        for (;;) {
            try (Response res = request(http, job, url, ua, "bytes=" + pos + "-" + (pos + CHUNK - 1))) {
                int code = res.code();
                if (code == 416 && pos > 0) return;
                if (code < 200 || code >= 300) throw httpError(code);
                ResponseBody body = res.body();
                if (body == null) throw new DlException("сервер отдал пустой ответ", "dl-empty");
                if (code == 200) {
                    // Сервер не понимает Range — качаем файл целиком с начала.
                    out.seek(0);
                    out.setLength(0);
                    p.received = 0;
                    p.total = Math.max(0, body.contentLength());
                    pipe(job, body, out, p);
                    return;
                }
                Matcher m = TOTAL.matcher(res.header("Content-Range", ""));
                if (m.find()) p.total = Long.parseLong(m.group(1));
                long n = pipe(job, body, out, p);
                pos += n;
                if (n == 0 || (p.total > 0 ? pos >= p.total : n < CHUNK)) return;
            }
        }
    }

    /** Поток HLS: части по порядку в один файл. */
    private void fetchParts(OkHttpClient http, Job job, List<String> urls, String ua, RandomAccessFile out, Progress p) throws IOException, DlException {
        for (int i = 0; i < urls.size(); i++) {
            try (Response res = request(http, job, urls.get(i), ua, null)) {
                if (!res.isSuccessful()) throw httpError(res.code());
                ResponseBody body = res.body();
                if (body != null) pipe(job, body, out, p);
            }
            p.part(i + 1, urls.size());
        }
    }

    /** Ход загрузки — событие «download» для интерфейса (не чаще раза в 300 мс). */
    private final class Progress {
        final String id;
        long received;
        long total;
        double frac;
        long last;

        Progress(String id) {
            this.id = id;
        }

        void emit(boolean force) {
            long now = System.currentTimeMillis();
            if (!force && now - last < PROGRESS_MS) return;
            last = now;
            JSONObject o = json("id", id, "received", received, "total", total, "frac", Math.max(0d, Math.min(1d, frac)));
            act.js("window.__yrmNative&&window.__yrmNative.event('download'," + MainActivity.quote(o.toString()) + ")");
        }

        void add(long k) {
            received += k;
            if (total > 0) frac = (double) received / total;
            emit(false);
        }

        void part(int i, int n) {
            frac = (double) i / n;
            emit(false);
        }
    }

    // ---------- Итоговый файл ----------

    private static byte[] b64(String s) {
        if (s == null || s.isEmpty()) return new byte[0];
        try {
            return Base64.decode(s, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            return new byte[0];
        }
    }

    private static boolean noSpace(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause()) {
            String m = t.getMessage();
            if (m != null && (m.contains("ENOSPC") || m.contains("No space left"))) return true;
        }
        return false;
    }

    private JSONObject finish(Job job, File tmp, long size, JSONObject a) throws IOException, DlException {
        if (size < 512) throw new DlException("сервер отдал пустой файл", "dl-empty");
        String folder = a.optString("folder", "");
        String base = a.optString("base", "");
        if (base.isEmpty()) base = "Трек";
        try (RandomAccessFile f = new RandomAccessFile(tmp, "r")) {
            AudioFile.Layout lay = AudioFile.layout(f, size, a.optString("expect", "mp3"),
                    b64(a.optString("id3", "")), b64(a.optString("flac", "")), b64(a.optString("mp4", "")));
            if (lay.note != null) AppLog.w("download: " + lay.note);
            job.check();
            Format F = formatOf(lay.format);
            // Офлайн-копия: зашифрованный файл во внутренней памяти приложения (Offline.java).
            if (!a.optString("offId", "").isEmpty()) return Offline.get().store(job, f, size, lay, lay.format, F.mime, a, client());
            return Build.VERSION.SDK_INT >= 29
                    ? saveMedia(job, f, size, lay, F, folder, base)
                    : saveFile(job, f, size, lay, F, folder, base);
        }
    }

    static long write(Job job, RandomAccessFile f, OutputStream os, AudioFile.Layout lay, long size) throws IOException, DlException {
        long n = 0;
        for (byte[] p : lay.prefix) {
            os.write(p);
            n += p.length;
        }
        byte[] buf = new byte[256 * 1024];
        long[] spans = lay.spans(size);
        for (int i = 0; i + 1 < spans.length; i += 2) {
            f.seek(spans[i]);
            long left = spans[i + 1] - spans[i];
            while (left > 0) {
                job.check();
                int k = f.read(buf, 0, (int) Math.min(buf.length, left));
                if (k < 0) break;
                os.write(buf, 0, k);
                left -= k;
                n += k;
            }
        }
        os.flush();
        return n;
    }

    private static String relPath(String folder) {
        return Environment.DIRECTORY_MUSIC + "/" + ROOT + "/" + (folder.isEmpty() ? "" : folder + "/");
    }

    private static File legacyRoot() {
        return new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), ROOT);
    }

    /** Android 10+: MediaStore, папка Music/Yandex ReMusic/… (разрешения не нужны). */
    private JSONObject saveMedia(Job job, RandomAccessFile f, long size, AudioFile.Layout lay, Format F, String folder, String base)
            throws IOException, DlException {
        ContentResolver cr = ctx.getContentResolver();
        Uri coll = MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, base + "." + F.ext);
        v.put(MediaStore.MediaColumns.MIME_TYPE, mimeFor(F));
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, relPath(folder));
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri;
        try {
            uri = cr.insert(coll, v);
        } catch (RuntimeException e) {
            AppLog.w("download: MediaStore insert failed: " + AppLog.describe(e));
            uri = null;
        }
        if (uri == null) throw new DlException("Android не дал сохранить файл в папку «Музыка»", "dl-folder");
        boolean done = false;
        try {
            long n;
            try (OutputStream os = cr.openOutputStream(uri, "w")) {
                if (os == null) throw new IOException("openOutputStream: null");
                n = write(job, f, os, lay, size);
            }
            ContentValues fin = new ContentValues();
            fin.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, fin, null, null);
            done = true;
            return json("uri", uri.toString(), "name", displayName(cr, uri, base + "." + F.ext), "size", n, "format", lay.format);
        } finally {
            if (!done) {
                try {
                    cr.delete(uri, null, null);
                } catch (RuntimeException ignored) {
                    // запись останется «ожидающей» — Android удалит её сам
                }
            }
        }
    }

    private static String displayName(ContentResolver cr, Uri uri, String fallback) {
        try (Cursor c = cr.query(uri, new String[] {MediaStore.MediaColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                String s = c.getString(0);
                if (s != null && !s.isEmpty()) return s;
            }
        } catch (RuntimeException ignored) {
            // имя из запроса
        }
        return fallback;
    }

    /** Android 7–9: файл в Music/Yandex ReMusic/… и сообщение медиасканеру. */
    private JSONObject saveFile(Job job, RandomAccessFile f, long size, AudioFile.Layout lay, Format F, String folder, String base)
            throws IOException, DlException {
        File dir = folder.isEmpty() ? legacyRoot() : new File(legacyRoot(), folder);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new DlException("не удалось создать папку " + dir.getAbsolutePath(), "dl-folder");
        File target = null;
        for (int i = 1; i < 100 && target == null; i++) {
            File t = new File(dir, base + (i > 1 ? " (" + i + ")" : "") + "." + F.ext);
            if (!t.exists()) target = t;
        }
        if (target == null) target = new File(dir, base + " (" + System.currentTimeMillis() + ")." + F.ext);
        long n;
        boolean done = false;
        try (FileOutputStream os = new FileOutputStream(target)) {
            n = write(job, f, os, lay, size);
            os.getFD().sync();
            done = true;
        } finally {
            if (!done && !target.delete()) target.deleteOnExit();
        }
        Uri uri = scan(target, mimeFor(F));
        return json("uri", uri != null ? uri.toString() : target.getAbsolutePath(), "name", target.getName(), "size", n, "format", lay.format);
    }

    /** Медиасканер: файл появится в плеерах; возвращает адрес content:// (или null). */
    private Uri scan(File f, String mime) {
        final Uri[] out = new Uri[1];
        final CountDownLatch latch = new CountDownLatch(1);
        try {
            MediaScannerConnection.scanFile(ctx, new String[] {f.getAbsolutePath()}, new String[] {mime}, (path, uri) -> {
                out[0] = uri;
                latch.countDown();
            });
            latch.await(8, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (RuntimeException e) {
            AppLog.w("download: media scan failed: " + AppLog.describe(e));
        }
        return out[0];
    }

    // ---------- Уже скачанные треки ----------

    private JSONObject findMedia(String folder, List<String> names) {
        Uri coll = MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        StringBuilder sel = new StringBuilder(MediaStore.MediaColumns.RELATIVE_PATH + "=? AND " + MediaStore.MediaColumns.DISPLAY_NAME + " IN (");
        String[] args = new String[names.size() + 1];
        args[0] = relPath(folder);
        for (int i = 0; i < names.size(); i++) {
            sel.append(i > 0 ? ",?" : "?");
            args[i + 1] = names.get(i);
        }
        sel.append(")");
        String[] proj = {MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.SIZE};
        try (Cursor c = ctx.getContentResolver().query(coll, proj, sel.toString(), args, null)) {
            while (c != null && c.moveToNext()) {
                if (c.getLong(2) <= 0) continue;
                return json("uri", ContentUris.withAppendedId(coll, c.getLong(0)).toString(), "name", c.getString(1));
            }
        }
        return new JSONObject();
    }

    private JSONObject findFile(String folder, List<String> names) {
        File dir = folder.isEmpty() ? legacyRoot() : new File(legacyRoot(), folder);
        for (String n : names) {
            File f = new File(dir, n);
            if (f.isFile() && f.length() > 0) return json("uri", f.getAbsolutePath(), "name", n);
        }
        return new JSONObject();
    }
}
