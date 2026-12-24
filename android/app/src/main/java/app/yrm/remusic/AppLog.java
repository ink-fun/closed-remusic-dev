package app.yrm.remusic;

import android.content.Context;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/** Журнал приложения: files/logs/yrm.log (около 1 МБ, предыдущий — yrm.1.log) и logcat. */
final class AppLog {
    private static final String TAG = "YRM";
    private static final long MAX_BYTES = 1024 * 1024;
    private static final ExecutorService IO = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "yrm-log");
        t.setDaemon(true);
        return t;
    });
    private static final SimpleDateFormat FMT = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US);
    private static volatile File file;

    private AppLog() {}

    static void init(Context c) {
        File dir = new File(c.getFilesDir(), "logs");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        file = new File(dir, "yrm.log");
    }

    static void i(String msg) { write("info", msg); }

    static void w(String msg) { write("warn", msg); }

    static void e(String msg) { write("error", msg); }

    static String describe(Throwable t) {
        if (t == null) return "";
        String m = t.getMessage();
        return t.getClass().getSimpleName() + (m != null && !m.isEmpty() ? ": " + m : "");
    }

    static void write(String level, String msg) {
        final String lvl = "error".equals(level) || "warn".equals(level) ? level : "info";
        String text = msg == null ? "" : msg;
        if (text.length() > 4000) text = text.substring(0, 4000) + "…";
        if ("error".equals(lvl)) Log.e(TAG, text);
        else if ("warn".equals(lvl)) Log.w(TAG, text);
        else Log.i(TAG, text);
        final File f = file;
        if (f == null) return;
        final long now = System.currentTimeMillis();
        final String line = text.replace("\r", "").replace("\n", "\n    ");
        IO.execute(() -> {
            String ts;
            synchronized (FMT) {
                ts = FMT.format(new Date(now));
            }
            try {
                if (f.length() > MAX_BYTES) {
                    File old = new File(f.getParentFile(), "yrm.1.log");
                    //noinspection ResultOfMethodCallIgnored
                    old.delete();
                    //noinspection ResultOfMethodCallIgnored
                    f.renameTo(old);
                }
                try (Writer w = new OutputStreamWriter(new FileOutputStream(f, true), StandardCharsets.UTF_8)) {
                    w.write(ts + " [" + lvl + "] " + line + "\n");
                }
            } catch (IOException ignored) {
                // журнал не обязателен
            }
        });
    }

    /** Конец журнала — не больше maxChars символов, с начала строки. */
    static String tail(int maxChars) {
        final File f = file;
        if (f == null) return "";
        Future<String> job = IO.submit(() -> {
            StringBuilder sb = new StringBuilder();
            sb.append(read(new File(f.getParentFile(), "yrm.1.log")));
            sb.append(read(f));
            if (sb.length() <= maxChars) return sb.toString();
            String s = sb.substring(sb.length() - maxChars);
            int nl = s.indexOf('\n');
            return nl >= 0 && nl < s.length() - 1 ? s.substring(nl + 1) : s;
        });
        try {
            return job.get(5, TimeUnit.SECONDS);
        } catch (Exception e) {
            return "";
        }
    }

    private static String read(File f) {
        if (!f.exists()) return "";
        try (InputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream((int) Math.min(f.length(), MAX_BYTES * 2));
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            return "";
        }
    }
}
