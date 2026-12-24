package app.yrm.remusic;

import android.os.Build;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Мост для src/android/native.js (window.YRMNative). Методы вызываются из потока JavaBridge.
 * Асинхронные вызовы: invoke(id, method, json) → window.__yrmNative.done(id, ok, json).
 */
final class NativeBridge {
    private final MainActivity act;
    private final Map<String, Call> calls = new ConcurrentHashMap<>();
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Downloads downloads;
    /** Ответ с телом в base64 (обложки для тегов скачанных треков) — не больше 16 МБ. */
    private static final int BINARY_MAX = 16 * 1024 * 1024;

    NativeBridge(MainActivity a) {
        act = a;
        downloads = new Downloads(a, this);
    }

    static String err(String message) {
        try {
            return new JSONObject().put("message", message).toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    void reply(String id, boolean ok, String payload) {
        act.js("window.__yrmNative&&window.__yrmNative.done(" + MainActivity.quote(id) + "," + ok + "," + MainActivity.quote(payload) + ")");
    }

    // ---------- Асинхронные вызовы ----------

    @JavascriptInterface
    public void invoke(String id, String method, String json) {
        final JSONObject a;
        try {
            a = new JSONObject(json == null || json.isEmpty() ? "{}" : json);
        } catch (JSONException e) {
            reply(id, false, err("Неверные аргументы"));
            return;
        }
        switch (method == null ? "" : method) {
            case "http":
                http(id, a);
                break;
            case "dns":
                pool.execute(() -> dns(id, a.optString("host", "")));
                break;
            case "proxyFor":
                pool.execute(() -> reply(id, true, obj("proxy", Net.get().describeProxy(a.optString("url", "https://api.music.yandex.net/")))));
                break;
            case "netSet":
                pool.execute(() -> {
                    Net.get().set(a.optString("mode", "system"), a.optString("proxy", ""), a.optBoolean("secureDns", true));
                    reply(id, true, Net.get().config().toString());
                });
                break;
            case "loginWindow":
                act.runOnUiThread(() -> act.openLogin(id, a.optJSONArray("urls")));
                break;
            case "clearAuthSession":
                act.runOnUiThread(() -> act.clearCookies(() -> reply(id, true, "{}")));
                break;
            case "download":
                downloads.start(id, a);
                break;
            case "downloadFind":
                downloads.find(id, a);
                break;
            case "downloadCancel":
                reply(id, true, obj("ok", downloads.cancel(a.optString("id", ""))));
                break;
            case "downloadOpen":
                downloads.open(id, a);
                break;
            case "offlineList":
                pool.execute(() -> {
                    try {
                        reply(id, true, Offline.get().list().toString());
                    } catch (Exception e) {
                        reply(id, false, err("Не удалось прочитать офлайн-треки: " + AppLog.describe(e)));
                    }
                });
                break;
            case "offlineRemove":
                pool.execute(() -> {
                    try {
                        reply(id, true, obj("removed", Offline.get().remove(a.optJSONArray("ids"))));
                    } catch (Exception e) {
                        reply(id, false, err("Не удалось удалить: " + AppLog.describe(e)));
                    }
                });
                break;
            case "offlineClear":
                pool.execute(() -> {
                    try {
                        Offline.get().clear();
                        reply(id, true, obj("ok", true));
                    } catch (Exception e) {
                        reply(id, false, err("Не удалось очистить: " + AppLog.describe(e)));
                    }
                });
                break;
            // YouTube: скрытая страница ролика (YtWeb) и окно проверки «Я не робот» (YtCheckActivity).
            case "ytWebOpen":
                act.ytWeb().open(id, a.optString("url", ""));
                break;
            case "ytWebExec":
                act.ytWeb().exec(id, a.optString("js", ""));
                break;
            case "ytWebClose":
                act.ytWeb().close(id);
                break;
            case "ytCheckOpen":
                act.runOnUiThread(() -> act.openYtCheck(id, a.optString("url", "")));
                break;
            case "ytCheckProbe":
                act.runOnUiThread(() -> {
                    YtCheckActivity c = YtCheckActivity.current();
                    if (c == null) {
                        reply(id, true, YtCheckActivity.starting ? "{\"open\":true,\"starting\":true}" : "{\"open\":false}");
                        return;
                    }
                    c.probe(a.optString("js", "null"), r -> {
                        try {
                            reply(id, true, new JSONObject().put("open", true).put("result", r == null ? "null" : r).toString());
                        } catch (JSONException e) {
                            reply(id, true, "{\"open\":true}");
                        }
                    });
                });
                break;
            case "ytCheckClose":
                act.runOnUiThread(() -> {
                    YtCheckActivity c = YtCheckActivity.current();
                    if (c != null) c.finish();
                    reply(id, true, "{\"ok\":true}");
                });
                break;
            case "ytCookies":
                pool.execute(() -> reply(id, true, obj("names", YtCookies.names())));
                break;
            case "ytLogout":
                act.runOnUiThread(() -> {
                    YtCookies.clear();
                    reply(id, true, "{\"ok\":true}");
                });
                break;
            case "storagePermission":
                act.runOnUiThread(() -> act.requestStorage(id));
                break;
            case "activityPermission":
                act.runOnUiThread(() -> act.requestActivity(id));
                break;
            case "setLang":
                // Язык нативных надписей (уведомление плеера, окна входа и проверки YouTube) — I18n.java.
                I18n.set(act, a.optString("lang", "ru"));
                reply(id, true, obj("lang", I18n.lang(act)));
                break;
            default:
                reply(id, false, err("Неизвестный метод: " + method));
        }
    }

    @JavascriptInterface
    public void abort(String id) {
        Call c = calls.remove(id);
        if (c != null) c.cancel();
    }

    private static String obj(String k, Object v) {
        try {
            return new JSONObject().put(k, v).toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    private void dns(String id, String host) {
        try {
            List<InetAddress> list = Net.get().dns().lookup(host);
            JSONArray arr = new JSONArray();
            for (InetAddress x : list) arr.put(x.getHostAddress());
            reply(id, true, obj("addrs", arr));
        } catch (Exception e) {
            reply(id, false, err("net::" + Net.get().errorName(e)));
        }
    }

    /** Токен подставляем только в запросы к серверам Яндекса по HTTPS. */
    static boolean trustedHost(HttpUrl u) {
        if (!u.isHttps()) return false;
        String h = u.host().toLowerCase(Locale.ROOT);
        for (String d : new String[] {"yandex.net", "yandex.ru", "yandex.com"}) {
            if (h.equals(d) || h.endsWith("." + d)) return true;
        }
        return false;
    }

    private static boolean requiresBody(String m) {
        return m.equals("POST") || m.equals("PUT") || m.equals("PATCH") || m.equals("PROPPATCH") || m.equals("REPORT");
    }

    private void http(String id, JSONObject a) {
        final HttpUrl url = HttpUrl.parse(a.optString("url", ""));
        if (url == null) {
            reply(id, false, err("net::ERR_INVALID_URL"));
            return;
        }
        final String method = a.optString("method", "GET").toUpperCase(Locale.ROOT);
        final boolean trusted = trustedHost(url);
        Request.Builder rb = new Request.Builder().url(url);
        String contentType = null;
        JSONObject h = a.optJSONObject("headers");
        if (h != null) {
            for (Iterator<String> it = h.keys(); it.hasNext(); ) {
                String k = it.next();
                String v = h.optString(k, "");
                if (v.contains(TokenStore.MARK)) {
                    String t = trusted ? TokenStore.get().current() : null;
                    if (t == null) continue;
                    v = v.replace(TokenStore.MARK, t);
                }
                String lk = k.toLowerCase(Locale.ROOT);
                if (lk.equals("accept-encoding") || lk.equals("content-length") || lk.equals("host") || lk.equals("connection") || lk.equals("cookie")) continue;
                if (lk.equals("content-type")) contentType = v;
                try {
                    rb.header(k, v);
                } catch (IllegalArgumentException e) {
                    reply(id, false, err("Недопустимый заголовок запроса: " + k));
                    return;
                }
            }
        }
        RequestBody body = null;
        boolean noBody = method.equals("GET") || method.equals("HEAD");
        if (!noBody && !a.isNull("body") && a.has("body")) {
            MediaType mt = contentType != null ? MediaType.parse(contentType) : null;
            body = RequestBody.create(a.optString("body", "").getBytes(StandardCharsets.UTF_8), mt);
        }
        if (body == null && requiresBody(method)) body = RequestBody.create(new byte[0], null);
        try {
            rb.method(method, body);
        } catch (IllegalArgumentException e) {
            reply(id, false, err("Неверный запрос: " + e.getMessage()));
            return;
        }
        final boolean tokenEndpoint = trusted && url.encodedPath().endsWith("/token");
        final boolean binary = a.optBoolean("binary", false);
        Call call = Net.get().client().newCall(rb.build());
        calls.put(id, call);
        call.enqueue(new Callback() {
            @Override
            public void onFailure(Call c, IOException e) {
                calls.remove(id);
                if (c.isCanceled()) return;
                String name = Net.get().errorName(e);
                AppLog.w("http " + url.host() + ": " + name + " (" + AppLog.describe(e) + ")");
                reply(id, false, err("net::" + name));
            }

            @Override
            public void onResponse(Call c, Response r) {
                calls.remove(id);
                try (Response resp = r) {
                    ResponseBody rbody = resp.body();
                    String text = "";
                    String b64 = null;
                    if (binary) b64 = rbody != null ? Base64.encodeToString(readLimited(rbody, BINARY_MAX), Base64.NO_WRAP) : "";
                    else text = rbody != null ? rbody.string() : "";
                    if (tokenEndpoint) text = catchToken(text);
                    JSONObject o = new JSONObject();
                    o.put("status", resp.code());
                    o.put("statusText", resp.message());
                    JSONObject hh = new JSONObject();
                    for (String name : resp.headers().names()) {
                        String ln = name.toLowerCase(Locale.ROOT);
                        if (ln.equals("set-cookie")) continue;
                        StringBuilder sb = new StringBuilder();
                        for (String v : resp.headers(name)) {
                            if (sb.length() > 0) sb.append(", ");
                            sb.append(v);
                        }
                        hh.put(ln, sb.toString());
                    }
                    o.put("headers", hh);
                    o.put("body", text);
                    if (b64 != null) o.put("body64", b64);
                    o.put("url", resp.request().url().toString());
                    o.put("redirected", resp.priorResponse() != null);
                    reply(id, true, o.toString());
                } catch (IOException e) {
                    if (c.isCanceled()) return;
                    reply(id, false, err("net::" + Net.get().errorName(e)));
                } catch (JSONException e) {
                    reply(id, false, err("Ошибка обработки ответа"));
                }
            }
        });
    }

    private static byte[] readLimited(ResponseBody b, int max) throws IOException {
        long len = b.contentLength();
        if (len > max) throw new IOException("response too large: " + len);
        try (InputStream in = b.byteStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream(len > 0 ? (int) len : 64 * 1024);
            byte[] buf = new byte[64 * 1024];
            int k;
            while ((k = in.read(buf)) != -1) {
                out.write(buf, 0, k);
                if (out.size() > max) throw new IOException("response too large");
            }
            return out.toByteArray();
        }
    }

    /** Ответ OAuth с токеном: токен остаётся здесь, в интерфейс уходит метка. */
    private static String catchToken(String text) {
        try {
            JSONObject j = new JSONObject(text);
            String t = j.optString("access_token", "");
            if (t.isEmpty()) return text;
            TokenStore.get().setPendingNew(t);
            j.put("access_token", TokenStore.NEW_MARK);
            j.remove("refresh_token");
            return j.toString();
        } catch (JSONException e) {
            return text;
        }
    }

    // ---------- Подписи запросов ----------

    @JavascriptInterface
    public String md5Hex(String s) {
        try {
            byte[] d = MessageDigest.getInstance("MD5").digest((s == null ? "" : s).getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(d.length * 2);
            for (byte b : d) sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    @JavascriptInterface
    public String hmacSha256Base64(String key, String msg) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            byte[] k = (key == null ? "" : key).getBytes(StandardCharsets.UTF_8);
            // Пустой ключ SecretKeySpec не принимает; HMAC дополняет ключ нулями, так что {0} — то же самое.
            mac.init(new SecretKeySpec(k.length == 0 ? new byte[1] : k, "HmacSHA256"));
            byte[] out = mac.doFinal((msg == null ? "" : msg).getBytes(StandardCharsets.UTF_8));
            return Base64.encodeToString(out, Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        }
    }

    // ---------- Журнал, сведения о приложении ----------

    @JavascriptInterface
    public void log(String level, String msg) {
        AppLog.write(level, msg);
    }

    @JavascriptInterface
    public String info() {
        JSONObject o = new JSONObject();
        try {
            o.put("version", BuildConfig.VERSION_NAME);
            o.put("sdk", Build.VERSION.SDK_INT);
            o.put("release", Build.VERSION.RELEASE);
            o.put("manufacturer", Build.MANUFACTURER);
            o.put("model", Build.MODEL);
            o.put("webview", webViewVersion());
            o.put("abi", Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "");
            o.put("keystore", TokenStore.get().keystoreOk());
        } catch (JSONException ignored) {
            // не бывает
        }
        return o.toString();
    }

    private static String webViewVersion() {
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                android.content.pm.PackageInfo p = WebView.getCurrentWebViewPackage();
                if (p != null) return p.versionName;
            }
        } catch (Exception ignored) {
            // ниже
        }
        return "";
    }

    // ---------- Токен ----------

    @JavascriptInterface
    public boolean hasToken() {
        return TokenStore.get().has();
    }

    @JavascriptInterface
    public boolean tokenBegin(String t) {
        return TokenStore.get().begin(t);
    }

    @JavascriptInterface
    public void tokenCommit() {
        TokenStore.get().commit();
    }

    @JavascriptInterface
    public void tokenRollback() {
        TokenStore.get().rollback();
    }

    @JavascriptInterface
    public void tokenClear() {
        TokenStore.get().clear();
    }

    // ---------- Прочее ----------

    @JavascriptInterface
    public String netGet() {
        return Net.get().config().toString();
    }

    @JavascriptInterface
    public void media(String json) {
        PlaybackService.update(act.getApplicationContext(), json);
    }

    @JavascriptInterface
    public void copyText(String text) {
        act.runOnUiThread(() -> act.copyText(text == null ? "" : text));
    }

    @JavascriptInterface
    public void openExternal(String url) {
        String u = url == null ? "" : url.trim();
        String low = u.toLowerCase(Locale.ROOT);
        if (!low.startsWith("https://") && !low.startsWith("http://")) return;
        act.runOnUiThread(() -> act.openExternal(u));
    }

    @JavascriptInterface
    public void shareLog() {
        pool.execute(() -> {
            String text = AppLog.tail(100_000);
            act.runOnUiThread(() -> act.shareText(text));
        });
    }

    @JavascriptInterface
    public void setTheme(String json) {
        act.runOnUiThread(() -> act.applyTheme(json));
    }

    @JavascriptInterface
    public void setImmersive(boolean on) {
        act.runOnUiThread(() -> act.setBarsHidden(on));
    }

    // ---------- «Шаг в бит»: шаги по датчику телефона (Steps.java) ----------

    /** Включить подсчёт шагов → 'detector' (датчик шагов) | 'accel' (акселерометр) | 'none'. */
    @JavascriptInterface
    public String stepsStart() {
        return Steps.get(act).start();
    }

    @JavascriptInterface
    public void stepsStop() {
        Steps.get(act).stop();
    }

    /** Шагов в минуту (0 — стоите). */
    @JavascriptInterface
    public double stepsCadence() {
        return Steps.get(act).cadence();
    }
}
