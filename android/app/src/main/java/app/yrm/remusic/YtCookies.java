package app.yrm.remusic;

import android.text.TextUtils;
import android.webkit.CookieManager;

import java.util.LinkedHashSet;

/** Cookie YouTube и Google в общем хранилище WebView: есть ли вход, и «выйти» (удалить только их). */
final class YtCookies {
    private static final String[][] SITES = {
        {"https://www.youtube.com", ".youtube.com"},
        {"https://m.youtube.com", ".youtube.com"},
        {"https://accounts.google.com", ".google.com"},
        {"https://www.google.com", ".google.com"},
    };

    private YtCookies() {}

    /** Имена cookie YouTube через «;» (значения не читаются). */
    static String names() {
        LinkedHashSet<String> out = new LinkedHashSet<>();
        String c = CookieManager.getInstance().getCookie("https://www.youtube.com");
        if (c != null) {
            for (String part : c.split(";")) {
                int eq = part.indexOf('=');
                String name = (eq >= 0 ? part.substring(0, eq) : part).trim();
                if (!name.isEmpty()) out.add(name);
            }
        }
        return TextUtils.join(";", out);
    }

    static void clear() {
        CookieManager cm = CookieManager.getInstance();
        for (String[] site : SITES) {
            String c = cm.getCookie(site[0]);
            if (c == null) continue;
            for (String part : c.split(";")) {
                int eq = part.indexOf('=');
                String name = (eq >= 0 ? part.substring(0, eq) : part).trim();
                if (name.isEmpty()) continue;
                String gone = name + "=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; Secure";
                cm.setCookie(site[0], gone);
                if (!name.startsWith("__Host-")) cm.setCookie(site[0], gone + "; Domain=" + site[1]);
            }
        }
        cm.flush();
        AppLog.i("youtube: cookies cleared");
    }
}
