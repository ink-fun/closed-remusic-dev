package app.yrm.remusic;

import android.annotation.SuppressLint;
import android.os.Build;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Скрытая страница ролика YouTube — когда YouTube не отдаёт звук напрямую и просит подтвердить,
 * что вы не бот. Крошечный WebView лежит под интерфейсом; ролик играет плеер самого YouTube.
 * Управляет им общий с компьютером код (src/main/yt-web.js) из android/backend.js: open / exec / close.
 * Cookie (пройденная проверка, вход в Google) общие с окном проверки YtCheckActivity.
 */
final class YtWeb {
    private final MainActivity act;
    private final FrameLayout root;
    private final NativeBridge bridge;
    private WebView view;

    YtWeb(MainActivity act, FrameLayout root, NativeBridge bridge) {
        this.act = act;
        this.root = root;
        this.bridge = bridge;
    }

    /** Обычный мобильный Chrome: без «; wv» и «Version/4.0» — иначе Google не пускает войти. */
    static String chromeUa(String ua) {
        return ua == null ? "" : ua.replace("; wv", "").replaceAll("Version/[\\d.]+ ", "");
    }

    private static String obj(String k, Object v) {
        try {
            return new JSONObject().put(k, v).toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private WebView ensure() {
        if (view != null) return view;
        WebView v = new WebView(act);
        WebSettings s = v.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(chromeUa(s.getUserAgentString()));
        // Музыка играет и в фоне — процесс страницы не должен терять приоритет.
        if (Build.VERSION.SDK_INT >= 26) v.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(v, true);
        v.setWebChromeClient(new WebChromeClient());
        v.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView w, WebResourceRequest req) {
                // Ссылки вида intent:// и vnd.youtube:// (открыть приложение YouTube) не открываем.
                String scheme = req.getUrl().getScheme();
                return !("https".equals(scheme) || "http".equals(scheme));
            }

            @Override
            public boolean onRenderProcessGone(WebView w, RenderProcessGoneDetail d) {
                AppLog.w("youtube page: renderer gone (crash=" + d.didCrash() + ")");
                if (w == view) {
                    drop();
                    act.js("window.__yrmNative&&window.__yrmNative.event('ytWeb'," + MainActivity.quote("{\"type\":\"gone\"}") + ")");
                } else {
                    w.destroy();
                }
                return true;
            }
        });
        v.setFocusable(false);
        v.setImportantForAccessibility(android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        // Под основным интерфейсом, 2×2 пикселя: страница «на экране», но её не видно.
        root.addView(v, 0, new FrameLayout.LayoutParams(2, 2));
        view = v;
        AppLog.i("youtube page: created");
        return v;
    }

    void open(String id, String url) {
        act.runOnUiThread(() -> {
            try {
                if ("about:blank".equals(url)) {
                    if (view != null) view.loadUrl("about:blank");
                } else if (url != null && url.startsWith("https://")) {
                    ensure().loadUrl(url);
                } else {
                    bridge.reply(id, false, NativeBridge.err("Неверный адрес страницы"));
                    return;
                }
                bridge.reply(id, true, "{\"ok\":true}");
            } catch (Exception e) {
                bridge.reply(id, false, NativeBridge.err("Страница YouTube не открылась: " + AppLog.describe(e)));
            }
        });
    }

    void exec(String id, String js) {
        act.runOnUiThread(() -> {
            WebView v = view;
            if (v == null) {
                bridge.reply(id, false, NativeBridge.err("Страница YouTube не открыта"));
                return;
            }
            v.evaluateJavascript(js == null ? "null" : js, r -> bridge.reply(id, true, obj("result", r == null ? "null" : r)));
        });
    }

    void close(String id) {
        act.runOnUiThread(() -> {
            drop();
            if (id != null) bridge.reply(id, true, "{\"ok\":true}");
        });
    }

    /** Только из потока интерфейса. */
    void drop() {
        WebView v = view;
        view = null;
        if (v == null) return;
        root.removeView(v);
        v.stopLoading();
        v.destroy();
        AppLog.i("youtube page: closed");
    }
}
