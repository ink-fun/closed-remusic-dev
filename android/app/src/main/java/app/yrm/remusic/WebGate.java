package app.yrm.remusic;

import android.content.Context;
import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import okhttp3.CacheControl;
import okhttp3.MediaType;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Запросы страницы приложения (WebView):
 *  - https://appassets.androidplatform.net/… — файлы интерфейса из assets/www;
 *  - остальные http(s) — через OkHttp (настройки сети приложения: прокси, DNS через HTTPS)
 *    с заголовками CORS, чтобы обложки и музыка работали с эквалайзером и canvas.
 */
final class WebGate {
    static final String HOST = "appassets.androidplatform.net";
    static final String ORIGIN = "https://" + HOST;

    private static final Set<String> DROP_REQUEST = new HashSet<>(Arrays.asList(
            "accept-encoding", "if-none-match", "if-modified-since", "if-range", "cookie", "origin", "referer",
            "x-requested-with", "host", "connection", "content-length", "transfer-encoding", "keep-alive"));
    private static final Map<String, String> MIME = new HashMap<>();

    static {
        String[][] m = {
            {"html", "text/html"}, {"htm", "text/html"}, {"js", "text/javascript"}, {"mjs", "text/javascript"},
            {"css", "text/css"}, {"json", "application/json"}, {"svg", "image/svg+xml"}, {"png", "image/png"},
            {"jpg", "image/jpeg"}, {"jpeg", "image/jpeg"}, {"webp", "image/webp"}, {"gif", "image/gif"},
            {"ico", "image/x-icon"}, {"woff", "font/woff"}, {"woff2", "font/woff2"}, {"ttf", "font/ttf"},
            {"otf", "font/otf"}, {"mp3", "audio/mpeg"}, {"ogg", "audio/ogg"}, {"wav", "audio/wav"},
            {"wasm", "application/wasm"}, {"txt", "text/plain"}, {"map", "application/json"},
        };
        for (String[] e : m) MIME.put(e[0], e[1]);
    }

    private final AssetManager assets;

    WebGate(Context c) {
        assets = c.getAssets();
    }

    WebResourceResponse handle(WebResourceRequest req) {
        Uri u = req.getUrl();
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) return null;
        if (HOST.equalsIgnoreCase(u.getHost())) {
            String p = u.getPath();
            // Сохранённые офлайн-треки и обложки (зашифрованы, расшифровываются на лету).
            if (p != null && p.startsWith("/offline/")) return Offline.get().serve(u, req.getRequestHeaders());
            return asset(u);
        }

        String method = req.getMethod() == null ? "GET" : req.getMethod().toUpperCase(Locale.ROOT);
        Map<String, String> in = req.getRequestHeaders();
        String origin = header(in, "Origin");
        if (method.equals("OPTIONS")) return preflight(in, origin);
        // Тело запроса WebView не отдаёт — POST и прочее пусть выполняет сам (интерфейс так не делает).
        if (!method.equals("GET") && !method.equals("HEAD")) return null;

        Request.Builder rb = new Request.Builder();
        try {
            rb.url(u.toString());
        } catch (IllegalArgumentException e) {
            return empty(400, origin);
        }
        if (method.equals("HEAD")) rb.head();
        boolean range = false;
        if (in != null) {
            for (Map.Entry<String, String> e : in.entrySet()) {
                String k = e.getKey();
                String v = e.getValue();
                if (k == null || v == null) continue;
                String lk = k.toLowerCase(Locale.ROOT);
                if (DROP_REQUEST.contains(lk) || lk.startsWith("sec-")) continue;
                if (lk.equals("range")) range = true;
                try {
                    rb.header(k, v);
                } catch (IllegalArgumentException ignored) {
                    // заголовок с недопустимыми символами
                }
            }
        }
        // Музыку (запросы с Range) в дисковый кэш не кладём — он для обложек и мелочей.
        if (range) rb.cacheControl(new CacheControl.Builder().noStore().build());

        Response r;
        try {
            r = Net.get().client().newCall(rb.build()).execute();
        } catch (IOException e) {
            AppLog.w("web " + u.getHost() + ": " + Net.get().errorName(e) + " (" + AppLog.describe(e) + ")");
            return empty(502, origin);
        } catch (RuntimeException e) {
            AppLog.w("web " + u.getHost() + ": " + AppLog.describe(e));
            return empty(502, origin);
        }
        int code = r.code();
        if (code < 100 || code > 599 || (code >= 300 && code < 400)) {
            r.close();
            return empty(502, origin);
        }
        Map<String, String> out = new HashMap<>();
        for (String name : r.headers().names()) {
            String ln = name.toLowerCase(Locale.ROOT);
            if (ln.equals("content-encoding") || ln.equals("set-cookie") || ln.startsWith("access-control-") || ln.equals("content-type")
                    || ln.equals("transfer-encoding") || ln.equals("connection") || ln.equals("keep-alive") || ln.equals("vary")) {
                continue;
            }
            out.put(name, join(r.headers(name)));
        }
        cors(out, origin);
        ResponseBody body = r.body();
        MediaType mt = body != null ? body.contentType() : null;
        String mime = mt != null ? mt.type() + "/" + mt.subtype() : mimeOf(u.getPath());
        String charset = mt != null && mt.charset() != null ? mt.charset().name() : null;
        InputStream data = body != null ? body.byteStream() : new ByteArrayInputStream(new byte[0]);
        return new WebResourceResponse(mime, charset, code, reason(code), out, data);
    }

    private WebResourceResponse asset(Uri u) {
        String path = u.getPath();
        if (path == null || path.isEmpty() || path.equals("/")) path = "/index.html";
        if (path.contains("..") || path.contains("\\") || path.contains("//")) return notFound();
        try {
            InputStream in = assets.open("www" + path, AssetManager.ACCESS_STREAMING);
            Map<String, String> h = new HashMap<>();
            h.put("Cache-Control", "no-cache");
            h.put("Access-Control-Allow-Origin", "*");
            String mime = mimeOf(path);
            boolean text = mime.startsWith("text/") || mime.endsWith("json") || mime.endsWith("xml");
            return new WebResourceResponse(mime, text ? "utf-8" : null, 200, "OK", h, in);
        } catch (IOException e) {
            return notFound();
        }
    }

    private static WebResourceResponse notFound() {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-cache");
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", h, new ByteArrayInputStream(new byte[0]));
    }

    private static WebResourceResponse preflight(Map<String, String> in, String origin) {
        Map<String, String> h = new HashMap<>();
        cors(h, origin);
        h.put("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
        String asked = header(in, "Access-Control-Request-Headers");
        h.put("Access-Control-Allow-Headers", asked != null && !asked.isEmpty() ? asked : "*");
        h.put("Access-Control-Max-Age", "600");
        return new WebResourceResponse("text/plain", "utf-8", 204, "No Content", h, new ByteArrayInputStream(new byte[0]));
    }

    private static WebResourceResponse empty(int code, String origin) {
        Map<String, String> h = new HashMap<>();
        cors(h, origin);
        h.put("Cache-Control", "no-store");
        return new WebResourceResponse("text/plain", "utf-8", code, reason(code), h, new ByteArrayInputStream(new byte[0]));
    }

    private static void cors(Map<String, String> h, String origin) {
        if (origin != null && !origin.isEmpty() && !origin.equals("null")) {
            h.put("Access-Control-Allow-Origin", origin);
            h.put("Access-Control-Allow-Credentials", "true");
            h.put("Vary", "Origin");
        } else {
            h.put("Access-Control-Allow-Origin", "*");
        }
        h.put("Access-Control-Expose-Headers", "Content-Length, Content-Range, Content-Type, Accept-Ranges");
        h.put("Timing-Allow-Origin", "*");
    }

    private static String header(Map<String, String> h, String name) {
        if (h == null) return null;
        for (Map.Entry<String, String> e : h.entrySet()) {
            if (e.getKey() != null && e.getKey().equalsIgnoreCase(name)) return e.getValue();
        }
        return null;
    }

    private static String join(List<String> values) {
        StringBuilder sb = new StringBuilder();
        for (String v : values) {
            if (sb.length() > 0) sb.append(", ");
            sb.append(v);
        }
        return sb.toString();
    }

    static String mimeOf(String path) {
        if (path == null) return "application/octet-stream";
        int dot = path.lastIndexOf('.');
        int slash = path.lastIndexOf('/');
        if (dot < 0 || dot < slash) return "application/octet-stream";
        String m = MIME.get(path.substring(dot + 1).toLowerCase(Locale.ROOT));
        return m != null ? m : "application/octet-stream";
    }

    static String reason(int code) {
        switch (code) {
            case 200: return "OK";
            case 201: return "Created";
            case 202: return "Accepted";
            case 204: return "No Content";
            case 206: return "Partial Content";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 405: return "Method Not Allowed";
            case 408: return "Request Timeout";
            case 410: return "Gone";
            case 416: return "Range Not Satisfiable";
            case 429: return "Too Many Requests";
            case 451: return "Unavailable For Legal Reasons";
            case 500: return "Internal Server Error";
            case 502: return "Bad Gateway";
            case 503: return "Service Unavailable";
            case 504: return "Gateway Timeout";
            default: return code < 300 ? "OK" : code < 500 ? "Client Error" : "Server Error";
        }
    }
}
