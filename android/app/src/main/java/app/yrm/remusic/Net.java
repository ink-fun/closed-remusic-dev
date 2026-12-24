package app.yrm.remusic;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.EOFException;
import java.io.File;
import java.io.InterruptedIOException;
import java.net.ConnectException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NoRouteToHostException;
import java.net.PortUnreachableException;
import java.net.ProtocolException;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.UnknownHostException;
import java.net.UnknownServiceException;
import java.security.cert.CertificateException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.SSLException;
import javax.net.ssl.SSLHandshakeException;
import javax.net.ssl.SSLPeerUnverifiedException;

import okhttp3.Cache;
import okhttp3.Dns;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.dnsoverhttps.DnsOverHttps;

/**
 * Сеть приложения: все запросы (API Яндекса, обложки, музыка) идут через один OkHttpClient.
 * Настройки как на компьютере: mode = system (прокси телефона) | direct | custom (свой прокси),
 * secureDns — DNS через HTTPS (Cloudflare, затем Google), при неудаче — обычный DNS.
 */
final class Net {
    private static final Pattern PROXY_RE = Pattern.compile(
            "^(?:([a-z0-9]+)://)?(\\[[0-9a-f:.]+]|[a-z0-9.-]+)(?::(\\d{1,5}))?/?$", Pattern.CASE_INSENSITIVE);
    private static Net instance;

    private final Context app;
    private final SharedPreferences prefs;
    private final Cache cache;
    private String mode;
    private String proxy;
    private boolean secureDns;
    private volatile OkHttpClient client;
    private volatile Dns dns;

    static synchronized void init(Context c) {
        if (instance == null) instance = new Net(c.getApplicationContext());
    }

    static Net get() {
        return instance;
    }

    private Net(Context c) {
        app = c;
        prefs = c.getSharedPreferences("yrm_net", Context.MODE_PRIVATE);
        mode = normMode(prefs.getString("mode", "system"));
        proxy = prefs.getString("proxy", "");
        secureDns = prefs.getBoolean("secureDns", true);
        cache = new Cache(new File(c.getCacheDir(), "http"), 64L * 1024 * 1024);
        rebuild();
    }

    OkHttpClient client() {
        return client;
    }

    Dns dns() {
        return dns;
    }

    synchronized JSONObject config() {
        JSONObject o = new JSONObject();
        try {
            o.put("mode", mode).put("proxy", proxy).put("secureDns", secureDns);
        } catch (JSONException ignored) {
            // не бывает
        }
        return o;
    }

    synchronized void set(String m, String p, boolean doh) {
        mode = normMode(m);
        proxy = p == null ? "" : p.trim();
        if ("custom".equals(mode) && parseProxy(proxy) == null) mode = "system";
        secureDns = doh;
        prefs.edit().putString("mode", mode).putString("proxy", proxy).putBoolean("secureDns", secureDns).apply();
        rebuild();
        AppLog.i("network: mode=" + mode + " proxy=" + !proxy.isEmpty() + " secureDns=" + secureDns);
    }

    private static String normMode(String m) {
        return "direct".equals(m) || "custom".equals(m) ? m : "system";
    }

    private synchronized void rebuild() {
        OkHttpClient.Builder b = new OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .writeTimeout(30, TimeUnit.SECONDS)
                .followRedirects(true)
                .followSslRedirects(true)
                .retryOnConnectionFailure(true);
        Proxy p = proxyObject();
        if (p != null) b.proxy(p);
        OkHttpClient plain = b.build();
        Dns d = secureDns ? new SafeDns(plain) : Dns.SYSTEM;
        dns = d;
        client = plain.newBuilder().dns(d).cache(cache).build();
    }

    /** null — системный прокси (ProxySelector телефона). */
    private Proxy proxyObject() {
        if ("direct".equals(mode)) return Proxy.NO_PROXY;
        if ("custom".equals(mode)) {
            String[] pp = parseProxy(proxy);
            if (pp != null) {
                boolean socks = pp[0].startsWith("socks");
                return new Proxy(socks ? Proxy.Type.SOCKS : Proxy.Type.HTTP,
                        InetSocketAddress.createUnresolved(pp[1], Integer.parseInt(pp[2])));
            }
        }
        return null;
    }

    /** «socks5://host:port» → {схема, хост, порт}; null — неверный адрес. */
    static String[] parseProxy(String s) {
        if (s == null) return null;
        Matcher m = PROXY_RE.matcher(s.trim());
        if (!m.matches()) return null;
        String scheme = m.group(1) == null ? "http" : m.group(1).toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("socks") && !scheme.equals("socks4") && !scheme.equals("socks5")) return null;
        String host = m.group(2);
        if (host.startsWith("[")) host = host.substring(1, host.length() - 1);
        int port = m.group(3) != null ? Integer.parseInt(m.group(3)) : scheme.startsWith("socks") ? 1080 : 80;
        if (port < 1 || port > 65535) return null;
        return new String[] {scheme, host, String.valueOf(port)};
    }

    boolean viaProxy() {
        synchronized (this) {
            if ("custom".equals(mode)) return true;
            if ("direct".equals(mode)) return false;
        }
        try {
            for (Proxy p : ProxySelector.getDefault().select(URI.create("https://api.music.yandex.net/"))) {
                if (p.type() != Proxy.Type.DIRECT) return true;
            }
        } catch (Exception ignored) {
            // нет системного прокси
        }
        return false;
    }

    /** Прокси для адреса в духе PAC: «DIRECT», «PROXY host:port», «SOCKS5 host:port». */
    String describeProxy(String url) {
        Proxy p;
        synchronized (this) {
            p = proxyObject();
        }
        List<Proxy> list;
        if (p != null) {
            list = Collections.singletonList(p);
        } else {
            try {
                list = ProxySelector.getDefault().select(URI.create(url));
            } catch (Exception e) {
                list = Collections.singletonList(Proxy.NO_PROXY);
            }
        }
        StringBuilder sb = new StringBuilder();
        for (Proxy x : list) {
            if (sb.length() > 0) sb.append("; ");
            if (x.type() == Proxy.Type.DIRECT || !(x.address() instanceof InetSocketAddress)) {
                sb.append("DIRECT");
            } else {
                InetSocketAddress a = (InetSocketAddress) x.address();
                sb.append(x.type() == Proxy.Type.SOCKS ? "SOCKS5 " : "PROXY ").append(a.getHostString()).append(':').append(a.getPort());
            }
        }
        return sb.length() == 0 ? "DIRECT" : sb.toString();
    }

    boolean offline() {
        try {
            ConnectivityManager cm = app.getSystemService(ConnectivityManager.class);
            if (cm == null) return false;
            Network n = cm.getActiveNetwork();
            if (n == null) return true;
            NetworkCapabilities caps = cm.getNetworkCapabilities(n);
            return caps == null || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception e) {
            return false;
        }
    }

    /** Ошибка сети → имя ошибки Chromium (ERR_…), его понимает net-errors.js. */
    String errorName(Throwable e) {
        String name = classify(e, viaProxy());
        if (offline() && (name.contains("NAME_NOT_RESOLVED") || name.contains("CONNECTION") || name.contains("TIMED_OUT")
                || name.contains("UNREACHABLE") || name.contains("PROXY") || name.equals("ERR_FAILED"))) {
            return "ERR_INTERNET_DISCONNECTED";
        }
        return name;
    }

    private static String classify(Throwable e, boolean proxied) {
        for (Throwable t = e; t != null; t = t.getCause()) {
            String msg = t.getMessage() == null ? "" : t.getMessage();
            String low = msg.toLowerCase(Locale.ROOT);
            if (t instanceof UnknownHostException) return proxied ? "ERR_PROXY_CONNECTION_FAILED" : "ERR_NAME_NOT_RESOLVED";
            if (t instanceof UnknownServiceException) return "ERR_CLEARTEXT_NOT_PERMITTED";
            if (t instanceof SocketTimeoutException) {
                if (low.contains("connect")) return proxied ? "ERR_PROXY_CONNECTION_FAILED" : "ERR_CONNECTION_TIMED_OUT";
                return "ERR_TIMED_OUT";
            }
            if (t instanceof NoRouteToHostException) return "ERR_ADDRESS_UNREACHABLE";
            if (t instanceof PortUnreachableException) return "ERR_CONNECTION_REFUSED";
            if (t instanceof ConnectException) {
                if (proxied) return "ERR_PROXY_CONNECTION_FAILED";
                if (low.contains("refused")) return "ERR_CONNECTION_REFUSED";
                if (low.contains("timed out") || low.contains("etimedout")) return "ERR_CONNECTION_TIMED_OUT";
                if (low.contains("unreachable")) return "ERR_ADDRESS_UNREACHABLE";
                return "ERR_CONNECTION_FAILED";
            }
            if (t instanceof SSLPeerUnverifiedException) return "ERR_CERT_COMMON_NAME_INVALID";
            if (t instanceof CertificateException) {
                if (low.contains("expired") || low.contains("not yet valid")) return "ERR_CERT_DATE_INVALID";
                return "ERR_CERT_AUTHORITY_INVALID";
            }
            if (t instanceof SSLHandshakeException) {
                Throwable c = t.getCause();
                if (c instanceof CertificateException || (c != null && c.getClass().getName().contains("CertPath"))) {
                    String cm = c.getMessage() == null ? "" : c.getMessage().toLowerCase(Locale.ROOT);
                    return cm.contains("expired") || cm.contains("not yet valid") ? "ERR_CERT_DATE_INVALID" : "ERR_CERT_AUTHORITY_INVALID";
                }
                if (low.contains("reset")) return "ERR_CONNECTION_RESET";
                if (low.contains("closed") || low.contains("eof")) return "ERR_CONNECTION_CLOSED";
                return "ERR_SSL_PROTOCOL_ERROR";
            }
            if (t instanceof SSLException) {
                if (low.contains("reset")) return "ERR_CONNECTION_RESET";
                if (low.contains("closed") || low.contains("eof")) return "ERR_CONNECTION_CLOSED";
                return "ERR_SSL_PROTOCOL_ERROR";
            }
            if (t instanceof EOFException || low.contains("unexpected end of stream")) return "ERR_EMPTY_RESPONSE";
            if (t instanceof ProtocolException && low.contains("too many follow-up")) return "ERR_TOO_MANY_REDIRECTS";
            if (low.contains("unexpected response code for connect")) return "ERR_TUNNEL_CONNECTION_FAILED";
            if (low.contains("failed to authenticate with proxy")) return "ERR_PROXY_AUTH_UNSUPPORTED";
            if (low.contains("socks")) return "ERR_SOCKS_CONNECTION_FAILED";
            if (t.getClass().getSimpleName().equals("StreamResetException")) return "ERR_HTTP2_PROTOCOL_ERROR";
            if (t instanceof SocketException) {
                if (low.contains("reset") || low.contains("broken pipe") || low.contains("epipe")) return "ERR_CONNECTION_RESET";
                if (low.contains("abort")) return "ERR_CONNECTION_ABORTED";
                if (low.contains("unreachable")) return "ERR_ADDRESS_UNREACHABLE";
                if (low.contains("closed")) return "ERR_CONNECTION_CLOSED";
                return "ERR_CONNECTION_FAILED";
            }
            if (t instanceof InterruptedIOException && low.contains("timeout")) return "ERR_TIMED_OUT";
        }
        return "ERR_FAILED";
    }

    /** DNS через HTTPS: Cloudflare, затем Google; если оба недоступны — обычный DNS. Сначала IPv4. */
    private static final class SafeDns implements Dns {
        private static final long TTL_MS = 5 * 60 * 1000;
        private static final long DOWN_MS = 2 * 60 * 1000;
        private final DnsOverHttps[] providers;
        private final long[] downUntil;
        private final Map<String, Object[]> cache = new HashMap<>();

        SafeDns(OkHttpClient base) {
            OkHttpClient c = base.newBuilder()
                    .connectTimeout(5, TimeUnit.SECONDS)
                    .readTimeout(5, TimeUnit.SECONDS)
                    .callTimeout(8, TimeUnit.SECONDS)
                    .build();
            providers = new DnsOverHttps[] {
                doh(c, "https://cloudflare-dns.com/dns-query", "1.1.1.1", "1.0.0.1"),
                doh(c, "https://dns.google/dns-query", "8.8.8.8", "8.8.4.4"),
            };
            downUntil = new long[providers.length];
        }

        private static DnsOverHttps doh(OkHttpClient c, String url, String... ips) {
            List<InetAddress> boot = new ArrayList<>();
            for (String ip : ips) {
                try {
                    boot.add(InetAddress.getByName(ip));
                } catch (UnknownHostException ignored) {
                    // IP-адрес: сюда не попадаем
                }
            }
            return new DnsOverHttps.Builder().client(c).url(HttpUrl.get(url)).bootstrapDnsHosts(boot).includeIPv6(true).build();
        }

        private static boolean literal(String host) {
            return host.indexOf(':') >= 0 || host.matches("^\\d{1,3}(\\.\\d{1,3}){3}$") || "localhost".equalsIgnoreCase(host);
        }

        @Override
        public List<InetAddress> lookup(String host) throws UnknownHostException {
            if (host == null || host.isEmpty()) throw new UnknownHostException("empty host");
            if (literal(host)) return Dns.SYSTEM.lookup(host);
            String key = host.toLowerCase(Locale.ROOT);
            long now = System.currentTimeMillis();
            synchronized (cache) {
                Object[] e = cache.get(key);
                if (e != null && (Long) e[0] > now) {
                    @SuppressWarnings("unchecked") List<InetAddress> list = (List<InetAddress>) e[1];
                    return list;
                }
            }
            for (int i = 0; i < providers.length; i++) {
                if (downUntil[i] > now) continue;
                try {
                    List<InetAddress> r = providers[i].lookup(host);
                    if (!r.isEmpty()) {
                        List<InetAddress> sorted = new ArrayList<>(r);
                        Collections.sort(sorted, (a, b) -> Boolean.compare(!(a instanceof Inet4Address), !(b instanceof Inet4Address)));
                        synchronized (cache) {
                            if (cache.size() > 500) cache.clear();
                            cache.put(key, new Object[] {now + TTL_MS, sorted});
                        }
                        return sorted;
                    }
                } catch (UnknownHostException e) {
                    // Сервер DNS недоступен (а не «нет такого имени») — пропускаем его пару минут.
                    if (e.getCause() != null) downUntil[i] = System.currentTimeMillis() + DOWN_MS;
                }
            }
            return Dns.SYSTEM.lookup(host);
        }
    }
}
