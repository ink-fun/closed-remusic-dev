package app.yrm.remusic;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Locale;

/**
 * Главный экран: WebView с интерфейсом из assets/www (тот же, что на компьютере) и мост YRMNative.
 * Музыка играет в WebView; чтобы она не останавливалась в фоне, WebView никогда не ставится
 * на паузу, а PlaybackService держит приложение «на переднем плане» и показывает уведомление.
 */
public final class MainActivity extends Activity implements PlaybackService.Listener {
    private static final int REQ_FILE = 11;
    private static final int REQ_LOGIN = 12;
    private static final int REQ_STORAGE = 13;
    private static final int REQ_ACTIVITY = 14;
    private static final int BG = 0xFF121212;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private WebView web;
    private WebGate gate;
    private NativeBridge bridge;
    private ValueCallback<Uri[]> fileCallback;
    private String loginId;
    private final ArrayList<String> storageWaiters = new ArrayList<>();
    private final ArrayList<String> activityWaiters = new ArrayList<>();
    private YtWeb ytWeb;
    private boolean immersive;
    private int statusColor = BG;
    private int navColor = BG;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        root = new FrameLayout(this);
        root.setBackgroundColor(BG);
        setContentView(root);
        paintBars();
        gate = new WebGate(this);
        bridge = new NativeBridge(this);
        createWebView();
        PlaybackService.listener = this;
        AppLog.i("android: activity created (" + Build.MANUFACTURER + " " + Build.MODEL + ", API " + Build.VERSION.SDK_INT + ")");
    }

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    private void createWebView() {
        WebView v = new WebView(this);
        v.setBackgroundColor(BG);
        WebSettings s = v.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setUserAgentString(s.getUserAgentString() + " YandexReMusic/" + BuildConfig.VERSION_NAME);
        if (Build.VERSION.SDK_INT >= 26) s.setSafeBrowsingEnabled(false);
        if (Build.VERSION.SDK_INT >= 33) s.setAlgorithmicDarkeningAllowed(false);
        else if (Build.VERSION.SDK_INT >= 29) s.setForceDark(WebSettings.FORCE_DARK_OFF);
        // Страница играет музыку и в фоне — процесс отрисовки не должен терять приоритет.
        if (Build.VERSION.SDK_INT >= 26) v.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(v, false);
        v.setOverScrollMode(View.OVER_SCROLL_NEVER);
        v.setVerticalScrollBarEnabled(false);
        v.setHorizontalScrollBarEnabled(false);
        v.addJavascriptInterface(bridge, "YRMNative");
        v.setWebViewClient(new Client());
        v.setWebChromeClient(new Chrome());
        v.setDownloadListener((url, ua, cd, mime, len) -> openExternal(url));
        root.addView(v, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        web = v;
        v.loadUrl(WebGate.ORIGIN + "/index.html");
    }

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if ("https".equals(u.getScheme()) && WebGate.HOST.equalsIgnoreCase(u.getHost())) return false;
            // Внешние ссылки — в браузере, приложение остаётся на своей странице.
            if (req.isForMainFrame() || req.hasGesture()) openExternal(u.toString());
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            return gate.handle(req);
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            AppLog.e("android: WebView renderer gone (crash=" + detail.didCrash() + ")");
            PlaybackService.stop();
            if (view == web) {
                root.removeView(view);
                web = null;
                view.destroy();
                ui.post(() -> {
                    if (!isFinishing() && !isDestroyed() && web == null) createWebView();
                });
            } else {
                view.destroy();
            }
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            Intent i;
            try {
                i = params.createIntent();
            } catch (Exception e) {
                i = new Intent(Intent.ACTION_GET_CONTENT).setType("*/*");
            }
            i.addCategory(Intent.CATEGORY_OPENABLE);
            try {
                startActivityForResult(i, REQ_FILE);
                return true;
            } catch (ActivityNotFoundException e) {
                fileCallback = null;
                return false;
            }
        }

        @Override
        public boolean onConsoleMessage(ConsoleMessage m) {
            if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                AppLog.write("warn", "console: " + m.message() + " @ " + shortSource(m.sourceId()) + ":" + m.lineNumber());
            }
            return true;
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            request.deny();
        }
    }

    private static String shortSource(String s) {
        if (s == null) return "";
        return s.startsWith(WebGate.ORIGIN) ? s.substring(WebGate.ORIGIN.length()) : s;
    }

    // ---------- Вызовы из моста ----------

    static String quote(String s) {
        return JSONObject.quote(s == null ? "" : s).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
    }

    /** Выполнить JavaScript на странице (из любого потока). */
    void js(String script) {
        ui.post(() -> {
            WebView v = web;
            if (v != null) v.evaluateJavascript(script, null);
        });
    }

    @Override
    public void onMediaAction(String json) {
        js("window.__yrmNative&&window.__yrmNative.event('media'," + quote(json) + ")");
    }

    /** Скрытая страница ролика YouTube (создаётся при первом обращении). */
    YtWeb ytWeb() {
        if (ytWeb == null) ytWeb = new YtWeb(this, root, bridge);
        return ytWeb;
    }

    void openYtCheck(String id, String url) {
        if (url == null || !url.startsWith("https://")) {
            bridge.reply(id, false, NativeBridge.err("Неверный адрес страницы проверки"));
            return;
        }
        try {
            YtCheckActivity.starting = true;
            startActivity(new Intent(this, YtCheckActivity.class).putExtra(YtCheckActivity.EXTRA_URL, url));
            bridge.reply(id, true, "{\"ok\":true}");
        } catch (Exception e) {
            YtCheckActivity.starting = false;
            bridge.reply(id, false, NativeBridge.err("Не удалось открыть окно проверки: " + AppLog.describe(e)));
        }
    }

    void openLogin(String id, JSONArray urls) {
        if (loginId != null) {
            bridge.reply(id, true, "{\"ok\":false,\"code\":\"busy\",\"error\":\"Окно входа уже открыто.\"}");
            return;
        }
        ArrayList<String> list = new ArrayList<>();
        if (urls != null) {
            for (int i = 0; i < urls.length(); i++) {
                String u = urls.optString(i, "");
                if (u.startsWith("https://")) list.add(u);
            }
        }
        if (list.isEmpty()) {
            bridge.reply(id, false, NativeBridge.err("Нет адреса страницы входа"));
            return;
        }
        loginId = id;
        try {
            startActivityForResult(new Intent(this, LoginActivity.class).putStringArrayListExtra(LoginActivity.EXTRA_URLS, list), REQ_LOGIN);
        } catch (Exception e) {
            loginId = null;
            bridge.reply(id, false, NativeBridge.err("Не удалось открыть окно входа: " + AppLog.describe(e)));
        }
    }

    private void finishLogin(int result, Intent data) {
        String id = loginId;
        loginId = null;
        if (id == null) return;
        JSONObject o = new JSONObject();
        try {
            String page = data != null ? data.getStringExtra(LoginActivity.R_PAGE) : null;
            if (result == RESULT_OK && data != null && data.getBooleanExtra(LoginActivity.R_OK, false)) {
                o.put("ok", true).put("token", TokenStore.NEW_MARK);
            } else {
                o.put("ok", false);
                if (data != null) {
                    for (String k : new String[] {LoginActivity.R_CODE, LoginActivity.R_ERROR, LoginActivity.R_NET, LoginActivity.R_HOST}) {
                        String v = data.getStringExtra(k);
                        if (v != null && !v.isEmpty()) o.put(k, v);
                    }
                }
            }
            if (page != null && !page.isEmpty()) o.put("page", page);
        } catch (JSONException ignored) {
            // не бывает
        }
        bridge.reply(id, true, o.toString());
    }

    void clearCookies(Runnable done) {
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.removeAllCookies(ok -> {
                cm.flush();
                done.run();
            });
        } catch (Exception e) {
            done.run();
        }
    }

    void copyText(String text) {
        ClipboardManager cm = getSystemService(ClipboardManager.class);
        if (cm == null) return;
        cm.setPrimaryClip(ClipData.newPlainText("ReMusic", text));
        if (Build.VERSION.SDK_INT < 33) Toast.makeText(this, I18n.t(this, R.string.copied), Toast.LENGTH_SHORT).show();
    }

    void openExternal(String url) {
        Uri u = Uri.parse(url);
        String s = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        if (!s.equals("http") && !s.equals("https") && !s.equals("mailto") && !s.equals("tel")) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, I18n.t(this, R.string.no_browser), Toast.LENGTH_SHORT).show();
        }
    }

    /** Android 7–9: разрешение на запись в память (скачанные треки) → { granted }. */
    void requestStorage(String id) {
        if (Build.VERSION.SDK_INT >= 29 || checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) {
            bridge.reply(id, true, "{\"granted\":true}");
            return;
        }
        storageWaiters.add(id);
        if (storageWaiters.size() == 1) requestPermissions(new String[] {Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
    }

    /** «Шаг в бит»: доступ к «Физической активности» (датчик шагов, Android 10+) → { granted }. */
    void requestActivity(String id) {
        if (Build.VERSION.SDK_INT < 29 || Steps.permitted(this)) {
            bridge.reply(id, true, "{\"granted\":true}");
            return;
        }
        activityWaiters.add(id);
        if (activityWaiters.size() == 1) requestPermissions(new String[] {Manifest.permission.ACTIVITY_RECOGNITION}, REQ_ACTIVITY);
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        if (request == REQ_ACTIVITY) {
            boolean granted = results != null && results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
            AppLog.i("android: activity recognition " + (granted ? "granted" : "denied"));
            for (String id : activityWaiters) bridge.reply(id, true, "{\"granted\":" + granted + "}");
            activityWaiters.clear();
            return;
        }
        if (request == REQ_STORAGE) {
            boolean granted = results != null && results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
            AppLog.i("android: storage permission " + (granted ? "granted" : "denied"));
            for (String id : storageWaiters) bridge.reply(id, true, "{\"granted\":" + granted + "}");
            storageWaiters.clear();
            return;
        }
        super.onRequestPermissionsResult(request, permissions, results);
    }

    /** Открыть скачанный трек в другом приложении. */
    boolean openAudio(Uri uri, String mime) {
        Intent i = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivity(i);
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            AppLog.w("android: open audio failed: " + AppLog.describe(e));
            return false;
        }
    }

    void shareText(String text) {
        Intent i = new Intent(Intent.ACTION_SEND)
                .setType("text/plain")
                .putExtra(Intent.EXTRA_SUBJECT, "Журнал ReMusic " + BuildConfig.VERSION_NAME)
                .putExtra(Intent.EXTRA_TEXT, text == null || text.isEmpty() ? "(журнал пуст)" : text);
        try {
            startActivity(Intent.createChooser(i, I18n.t(this, R.string.share_log)));
        } catch (Exception e) {
            Toast.makeText(this, I18n.t(this, R.string.no_share), Toast.LENGTH_SHORT).show();
        }
    }

    /** Цвета строки состояния и панели навигации: { status: '#rrggbb', nav: '#rrggbb' }. */
    void applyTheme(String json) {
        try {
            JSONObject o = new JSONObject(json == null ? "{}" : json);
            statusColor = color(o.optString("status", ""), statusColor);
            navColor = color(o.optString("nav", ""), statusColor);
            paintBars();
        } catch (JSONException ignored) {
            // неверный JSON — оставляем как есть
        }
    }

    private static int color(String s, int fallback) {
        try {
            return s.matches("^#[0-9a-fA-F]{6}$") ? Color.parseColor(s) : fallback;
        } catch (IllegalArgumentException e) {
            return fallback;
        }
    }

    @SuppressWarnings("deprecation")
    private void paintBars() {
        Window w = getWindow();
        w.setStatusBarColor(statusColor);
        w.setNavigationBarColor(navColor);
        boolean lightStatus = Color.luminance(statusColor) > 0.5f;
        boolean lightNav = Color.luminance(navColor) > 0.5f;
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = w.getInsetsController();
            if (c != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                int val = (lightStatus ? WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS : 0)
                        | (lightNav ? WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS : 0);
                c.setSystemBarsAppearance(val, mask);
            }
        } else {
            View d = w.getDecorView();
            int f = d.getSystemUiVisibility();
            f = lightStatus ? f | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR : f & ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= 26) {
                f = lightNav ? f | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : f & ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            d.setSystemUiVisibility(f);
        }
    }

    /** «Во весь экран» (экран «Сейчас играет»): скрыть строку состояния и панель навигации. */
    @SuppressWarnings("deprecation")
    void setBarsHidden(boolean on) {
        immersive = on;
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = w.getInsetsController();
            if (c == null) return;
            int types = WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars();
            if (on) {
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.hide(types);
            } else {
                c.show(types);
            }
        } else {
            View d = w.getDecorView();
            int keep = d.getSystemUiVisibility() & (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            int full = View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION;
            d.setSystemUiVisibility(on ? keep | full : keep);
        }
    }

    // ---------- Жизненный цикл ----------

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request == REQ_FILE) {
            if (fileCallback != null) {
                fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
                fileCallback = null;
            }
            return;
        }
        if (request == REQ_LOGIN) {
            finishLogin(result, data);
            return;
        }
        super.onActivityResult(request, result, data);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && immersive) setBarsHidden(true);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        WebView v = web;
        if (v == null) {
            moveTaskToBack(true);
            return;
        }
        // Назад внутри интерфейса (закрыть экран, панель, вернуться на главную), иначе — свернуть:
        // приложение не закрывается, музыка продолжает играть.
        v.evaluateJavascript("(function(){try{return !!(window.__yrmNative&&window.__yrmNative.back());}catch(e){return false;}})()", r -> {
            if (!"true".equals(r)) moveTaskToBack(true);
        });
    }

    @Override
    protected void onDestroy() {
        if (PlaybackService.listener == this) PlaybackService.listener = null;
        if (isFinishing()) PlaybackService.stop();
        WebView v = web;
        web = null;
        if (v != null) {
            root.removeView(v);
            v.destroy();
        }
        if (ytWeb != null) ytWeb.drop();
        Steps.get(this).stop();
        super.onDestroy();
    }
}
