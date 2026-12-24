package app.yrm.remusic;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * Язык интерфейса для нативных надписей: уведомление плеера, окна входа и проверки YouTube, всплывающие подсказки.
 * Словари те же, что у веб-интерфейса (assets/www/i18n/<язык>.js, их собирает scripts/i18n.js); русский — исходный
 * язык, строки прямо в коде и в res/values/strings.xml. Язык выбирают в интерфейсе (NativeBridge «setLang»).
 */
final class I18n {
    private static final String PREFS = "yrm_i18n";
    private static String lang = null;
    private static JSONObject exact = null;
    private static String loaded = "";

    private I18n() {}

    static synchronized String lang(Context c) {
        if (lang == null) {
            SharedPreferences p = c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            lang = p.getString("lang", "ru");
        }
        return lang;
    }

    static synchronized void set(Context c, String l) {
        String v = "en".equals(l) || "pl".equals(l) || "uk".equals(l) ? l : "ru";
        if (v.equals(lang(c))) return;
        lang = v;
        c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("lang", v).apply();
    }

    /** Строка на языке интерфейса (если перевода нет — как есть). */
    static synchronized String t(Context c, String ru) {
        if (ru == null || ru.isEmpty()) return ru;
        String l = lang(c);
        if ("ru".equals(l)) return ru;
        if (!l.equals(loaded)) load(c, l);
        if (exact == null) return ru;
        String v = exact.optString(ru.replaceAll("[ \\t\\u00a0]+", " ").trim(), "");
        return v.isEmpty() ? ru : v;
    }

    static String t(Context c, int resId) {
        return t(c, c.getString(resId));
    }

    private static void load(Context c, String l) {
        loaded = l;
        exact = null;
        try (InputStream in = c.getAssets().open("www/i18n/" + l + ".js")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            String s = new String(out.toByteArray(), StandardCharsets.UTF_8);
            int a = s.indexOf('{');
            int b = s.lastIndexOf('}');
            if (a >= 0 && b > a) exact = new JSONObject(s.substring(a, b + 1)).optJSONObject("exact");
        } catch (Exception e) {
            AppLog.w("i18n: no dictionary for " + l + " — " + AppLog.describe(e));
        }
    }
}
