package app.yrm.remusic;

import android.annotation.SuppressLint;
import android.app.ActionBar;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.MenuItem;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.ProgressBar;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Окно входа в Яндекс (OAuth implicit flow), как на компьютере (src/main/auth-window.js):
 * пользователь входит на странице Яндекса, мы ждём редирект вида https://music.yandex.ru/#access_token=…
 * Токен сразу уходит в TokenStore и в результат окна не попадает.
 */
public final class LoginActivity extends Activity {
    static final String EXTRA_URLS = "urls";
    static final String R_OK = "ok";
    static final String R_CODE = "code";
    static final String R_ERROR = "error";
    static final String R_NET = "netError";
    static final String R_HOST = "host";
    static final String R_PAGE = "page";

    private static final Pattern MUSIC_HOST = Pattern.compile("(^|\\.)music\\.yandex\\.[a-z]+$", Pattern.CASE_INSENSITIVE);
    private static final long LOAD_TIMEOUT_MS = 30_000;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private WebView web;
    private ProgressBar bar;
    private ArrayList<String> urls;
    private int attempt;
    private int generation;
    private boolean loadedOnce;
    private boolean failedPage;
    private String page;
    private String failedUrl;
    private boolean done;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setTitle(I18n.t(this, R.string.login_title));
        ActionBar ab = getActionBar();
        if (ab != null) ab.setDisplayHomeAsUpEnabled(true);
        urls = getIntent().getStringArrayListExtra(EXTRA_URLS);
        if (urls == null || urls.isEmpty()) {
            finishWith(new Intent().putExtra(R_CODE, "no-url").putExtra(R_ERROR, "Нет адреса страницы входа"));
            return;
        }
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        box.addView(bar, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(3)));
        web = new WebView(this);
        box.addView(web, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(box);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setSupportMultipleWindows(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Обычный мобильный Chrome: без «; wv» и «Version/4.0», чтобы Яндекс не считал браузер необычным.
        s.setUserAgentString(s.getUserAgentString().replace("; wv", "").replaceAll("Version/[\\d.]+ ", ""));
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int p) {
                bar.setProgress(p);
                bar.setVisibility(p >= 100 ? View.INVISIBLE : View.VISIBLE);
            }
        });
        load(0);
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private void load(int i) {
        attempt = i;
        loadedOnce = false;
        failedPage = false;
        final int gen = ++generation;
        String url = urls.get(i);
        AppLog.i("login window: open " + shortUrl(url));
        web.stopLoading();
        web.loadUrl(url, Collections.singletonMap("Accept-Language", "ru-RU,ru;q=0.9,en-US;q=0.6,en;q=0.5"));
        // Страница входа не грузится и не выдаёт ошибку — считаем, что сервер недоступен.
        ui.postDelayed(() -> {
            if (!done && gen == generation && !loadedOnce) failed(Uri.parse(urls.get(attempt)), "net::ERR_TIMED_OUT");
        }, LOAD_TIMEOUT_MS);
    }

    private static String shortUrl(String url) {
        Uri u = Uri.parse(url);
        return (u.getHost() == null ? "" : u.getHost()) + (u.getPath() == null ? "" : u.getPath());
    }

    private static String originOf(Uri u) {
        return (u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT)) + "://" + (u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT));
    }

    private static String param(Uri u, String name) {
        String v = paramIn(u.getEncodedFragment(), name);
        return v != null ? v : paramIn(u.getEncodedQuery(), name);
    }

    private static String paramIn(String s, String name) {
        if (s == null || s.isEmpty()) return null;
        for (String part : s.split("&")) {
            int eq = part.indexOf('=');
            String k = Uri.decode(eq >= 0 ? part.substring(0, eq) : part);
            if (name.equals(k)) return eq >= 0 ? Uri.decode(part.substring(eq + 1).replace('+', ' ')) : "";
        }
        return null;
    }

    /** Токен или ошибка OAuth в адресе. true — вход завершён. */
    private boolean check(String url) {
        if (done) return true;
        if (url == null) return false;
        Uri u = Uri.parse(url);
        if (url.contains("access_token=")) {
            String token = param(u, "access_token");
            if (token != null && !token.isEmpty()) {
                AppLog.i("login window: token received");
                TokenStore.get().setPendingNew(token);
                finishWith(new Intent().putExtra(R_OK, true));
                return true;
            }
        }
        String host = u.getHost() == null ? "" : u.getHost();
        if (url.contains("error=") && MUSIC_HOST.matcher(host).find()) {
            String code = param(u, "error");
            if (code != null && !code.isEmpty()) {
                String desc = param(u, "error_description");
                String msg = "access_denied".equals(code)
                        ? "Вход отменён: доступ для приложения не подтверждён."
                        : "Яндекс вернул ошибку входа: " + (desc != null && !desc.isEmpty() ? desc : code);
                AppLog.i("login window: oauth error " + code);
                finishWith(new Intent().putExtra(R_CODE, code).putExtra(R_ERROR, msg));
                return true;
            }
        }
        return false;
    }

    private void failed(Uri u, String netError) {
        if (done) return;
        String host = u != null && u.getHost() != null ? u.getHost() : Uri.parse(urls.get(attempt)).getHost();
        AppLog.w("login window: load failed " + netError + " " + host);
        if (u != null) failedUrl = u.toString();
        // Не открылся сам адрес входа — пробуем запасной (oauth.yandex.com вместо oauth.yandex.ru).
        if (attempt + 1 < urls.size() && u != null && originOf(u).equals(originOf(Uri.parse(urls.get(attempt))))) {
            load(attempt + 1);
            return;
        }
        finishWith(new Intent().putExtra(R_CODE, "load-failed").putExtra(R_NET, netError).putExtra(R_HOST, host == null ? "" : host));
    }

    private static String netName(int code) {
        switch (code) {
            case WebViewClient.ERROR_HOST_LOOKUP: return "ERR_NAME_NOT_RESOLVED";
            case WebViewClient.ERROR_CONNECT: return "ERR_CONNECTION_REFUSED";
            case WebViewClient.ERROR_TIMEOUT: return "ERR_TIMED_OUT";
            case WebViewClient.ERROR_PROXY_AUTHENTICATION: return "ERR_PROXY_AUTH_REQUESTED";
            case WebViewClient.ERROR_FAILED_SSL_HANDSHAKE: return "ERR_SSL_PROTOCOL_ERROR";
            case WebViewClient.ERROR_IO: return "ERR_CONNECTION_RESET";
            case WebViewClient.ERROR_TOO_MANY_REQUESTS: return "ERR_TOO_MANY_REDIRECTS";
            case WebViewClient.ERROR_UNSAFE_RESOURCE: return "ERR_BLOCKED_BY_CLIENT";
            default: return "ERR_FAILED";
        }
    }

    private static String sslName(int primary) {
        switch (primary) {
            case SslError.SSL_EXPIRED:
            case SslError.SSL_NOTYETVALID:
            case SslError.SSL_DATE_INVALID:
                return "ERR_CERT_DATE_INVALID";
            case SslError.SSL_IDMISMATCH:
                return "ERR_CERT_COMMON_NAME_INVALID";
            default:
                return "ERR_CERT_AUTHORITY_INVALID";
        }
    }

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            if (!req.isForMainFrame()) return false;
            return check(req.getUrl().toString());
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            failedPage = false;
            if (check(url)) view.stopLoading();
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            check(url);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (done || url == null || check(url)) return;
            if (failedPage || url.equals(failedUrl)) return;
            Uri u = Uri.parse(url);
            loadedOnce = true;
            if (page == null && originOf(u).equals(originOf(Uri.parse(urls.get(attempt))))) page = urls.get(attempt);
            // Яндекс открыл страницу Музыки без токена.
            if (u.getHost() != null && MUSIC_HOST.matcher(u.getHost()).find()) {
                AppLog.i("login window: music page without token");
                finishWith(new Intent().putExtra(R_CODE, "no-token")
                        .putExtra(R_ERROR, "Яндекс завершил вход, но не передал токен доступа. Попробуйте ещё раз или войдите по коду."));
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError error) {
            if (done || !req.isForMainFrame()) return;
            String url = req.getUrl().toString();
            if (url.contains("access_token=")) return;
            failedPage = true;
            CharSequence d = error.getDescription();
            String desc = d == null ? "" : d.toString();
            if (error.getErrorCode() == WebViewClient.ERROR_UNKNOWN && desc.contains("ERR_ABORTED")) return;
            String net = desc.startsWith("net::ERR_") ? desc : "net::" + netName(error.getErrorCode());
            failed(req.getUrl(), net);
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            if (done || loadedOnce) return;
            Uri u = Uri.parse(error.getUrl());
            if (originOf(u).equals(originOf(Uri.parse(urls.get(attempt))))) {
                failedPage = true;
                failed(u, "net::" + sslName(error.getPrimaryError()));
            }
        }
    }

    private void finishWith(Intent data) {
        if (done) return;
        done = true;
        if (page != null) data.putExtra(R_PAGE, page);
        setResult(data.getBooleanExtra(R_OK, false) ? RESULT_OK : RESULT_CANCELED, data);
        try {
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {
            // не страшно
        }
        finish();
    }

    @Override
    public boolean onOptionsItemSelected(MenuItem item) {
        if (item.getItemId() == android.R.id.home) {
            AppLog.i("login window: closed without token");
            finishWith(new Intent());
            return true;
        }
        return super.onOptionsItemSelected(item);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        AppLog.i("login window: closed without token");
        finishWith(new Intent());
    }

    @Override
    protected void onDestroy() {
        ui.removeCallbacksAndMessages(null);
        if (web != null) {
            web.stopLoading();
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
