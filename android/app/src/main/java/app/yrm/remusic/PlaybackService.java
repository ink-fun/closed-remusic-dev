package app.yrm.remusic;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.HttpUrl;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Музыка в фоне: уведомление с кнопками, экран блокировки, гарнитура и Bluetooth (MediaSession).
 * Сама музыка играет в WebView главного экрана; сервис держит приложение «на переднем плане»,
 * пока играет музыка, и передаёт нажатия кнопок в интерфейс (событие «media» для native.js).
 * Аудиофокус не запрашиваем: WebView делает это сам (звонок ставит музыку на паузу).
 */
public final class PlaybackService extends Service {
    interface Listener {
        void onMediaAction(String json);
    }

    static volatile Listener listener;

    private static final String ACTION_UPDATE = "app.yrm.remusic.action.UPDATE";
    private static final String ACTION_PLAY = "app.yrm.remusic.action.PLAY";
    private static final String ACTION_PAUSE = "app.yrm.remusic.action.PAUSE";
    private static final String ACTION_NEXT = "app.yrm.remusic.action.NEXT";
    private static final String ACTION_PREV = "app.yrm.remusic.action.PREV";
    private static final String ACTION_DISMISS = "app.yrm.remusic.action.DISMISS";
    private static final String CHANNEL = "playback";
    private static final int NOTIFICATION_ID = 7;
    /** На паузе ещё 5 минут остаёмся «на переднем плане» (звонок, короткий перерыв), потом отпускаем. */
    private static final long PAUSED_FOREGROUND_MS = 5 * 60 * 1000;
    private static final long PAUSED_STOP_MS = 15 * 60 * 1000;
    private static final long ACTIONS = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO
            | PlaybackState.ACTION_STOP | PlaybackState.ACTION_FAST_FORWARD | PlaybackState.ACTION_REWIND;

    private static final Object LOCK = new Object();
    private static State latest = new State();
    private static volatile PlaybackService running;

    /** Состояние из navigator.mediaSession (native.js). */
    private static final class State {
        String state = "none";
        String title = "";
        String artist = "";
        String album = "";
        String artwork = "";
        long durationMs;
        long positionMs;
        float rate = 1f;
    }

    private final Handler handler = new Handler(Looper.getMainLooper());
    private NotificationManager nm;
    private MediaSession session;
    private PendingIntent contentIntent;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private boolean foreground;
    private boolean stopped;
    private boolean noisyRegistered;
    private boolean shown;
    private boolean shownPlaying;
    private String shownMeta = "";
    private String artUrl = "";
    private Bitmap art;
    private int pbState = -1;
    private long pbPos;
    private long pbAt;
    private float pbRate = 1f;

    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) {
            // Отключили наушники — пауза, чтобы музыка не заиграла из динамика.
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(i.getAction())) send("pause", null);
        }
    };
    private final Runnable pauseTimeout = this::leaveForeground;
    private final Runnable stopTimeout = this::shutdown;

    // ---------- Вызовы из моста ----------

    static void update(Context c, String json) {
        State s = parse(json);
        synchronized (LOCK) {
            latest = s;
        }
        PlaybackService svc = running;
        if (svc != null) {
            svc.handler.post(svc::apply);
            return;
        }
        if (!"playing".equals(s.state)) return;
        Intent i = new Intent(c, PlaybackService.class).setAction(ACTION_UPDATE);
        try {
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
            else c.startService(i);
        } catch (Exception e) {
            AppLog.w("playback: service not started — " + AppLog.describe(e));
        }
    }

    static void stop() {
        PlaybackService svc = running;
        if (svc != null) svc.handler.post(svc::shutdown);
    }

    private static State parse(String json) {
        State s = new State();
        try {
            JSONObject o = new JSONObject(json == null ? "{}" : json);
            String st = o.optString("state", "none");
            s.state = "playing".equals(st) || "paused".equals(st) ? st : "none";
            s.title = o.optString("title", "");
            s.artist = o.optString("artist", "");
            s.album = o.optString("album", "");
            s.artwork = o.optString("artwork", "");
            double d = o.optDouble("duration", 0);
            double p = o.optDouble("position", 0);
            double r = o.optDouble("rate", 1);
            s.durationMs = Double.isNaN(d) || d < 0 ? 0 : Math.round(d * 1000);
            s.positionMs = Double.isNaN(p) || p < 0 ? 0 : Math.round(p * 1000);
            if (s.durationMs > 0 && s.positionMs > s.durationMs) s.positionMs = s.durationMs;
            s.rate = Double.isNaN(r) || r <= 0 ? 1f : (float) r;
        } catch (JSONException ignored) {
            // пустое состояние
        }
        return s;
    }

    // ---------- Жизненный цикл ----------

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
        nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, I18n.t(this, R.string.channel_playback), NotificationManager.IMPORTANCE_LOW);
            ch.setDescription(I18n.t(this, R.string.channel_playback_desc));
            ch.setShowBadge(false);
            ch.setSound(null, null);
            ch.enableVibration(false);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class)
                .setAction(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        contentIntent = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        session = new MediaSession(this, "YandexReMusic");
        session.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() { send("play", null); }

            @Override
            public void onPause() { send("pause", null); }

            @Override
            public void onStop() { send("stop", null); }

            @Override
            public void onSkipToNext() { send("nexttrack", null); }

            @Override
            public void onSkipToPrevious() { send("previoustrack", null); }

            @Override
            public void onFastForward() { send("seekforward", null); }

            @Override
            public void onRewind() { send("seekbackward", null); }

            @Override
            public void onSeekTo(long pos) { send("seekto", Math.max(0, pos) / 1000.0); }
        }, handler);
        session.setSessionActivity(contentIntent);
        //noinspection deprecation
        session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        session.setActive(true);

        try {
            PowerManager pm = getSystemService(PowerManager.class);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "yrm:playback");
            wakeLock.setReferenceCounted(false);
        } catch (Exception e) {
            wakeLock = null;
        }
        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            //noinspection deprecation
            wifiLock = wm != null ? wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "yrm:playback") : null;
            if (wifiLock != null) wifiLock.setReferenceCounted(false);
        } catch (Exception e) {
            wifiLock = null;
        }
        AppLog.i("playback: service started");
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (stopped) return START_NOT_STICKY;
        String a = intent != null ? intent.getAction() : null;
        if (ACTION_DISMISS.equals(a)) {
            if (!foreground) shutdown();
            return START_NOT_STICKY;
        }
        // Запуск через startForegroundService обязывает сразу вызвать startForeground.
        if (!foreground) goForeground(build(current()));
        if (a != null && !ACTION_UPDATE.equals(a)) {
            if (listener == null) {
                // Главного экрана уже нет — играть нечему.
                shutdown();
                return START_NOT_STICKY;
            }
            switch (a) {
                case ACTION_PLAY: send("play", null); break;
                case ACTION_PAUSE: send("pause", null); break;
                case ACTION_NEXT: send("nexttrack", null); break;
                case ACTION_PREV: send("previoustrack", null); break;
                default: break;
            }
        }
        apply();
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // Приложение смахнули из списка недавних: главный экран (а с ним и музыка) закрыт.
        AppLog.i("playback: task removed");
        shutdown();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ---------- Состояние ----------

    private static State current() {
        synchronized (LOCK) {
            return latest;
        }
    }

    private void apply() {
        if (stopped) return;
        State s = current();
        if ("none".equals(s.state)) {
            shutdown();
            return;
        }
        boolean playing = "playing".equals(s.state);
        if (!s.artwork.equals(artUrl)) {
            artUrl = s.artwork;
            art = null;
            loadArt(artUrl);
        }
        String meta = s.title + '\n' + s.artist + '\n' + s.album + '\n' + s.durationMs + '\n' + (art != null ? art.hashCode() : 0);
        boolean metaChanged = !meta.equals(shownMeta);
        if (metaChanged) {
            shownMeta = meta;
            session.setMetadata(metadata(s));
        }
        playbackState(s, metaChanged);
        boolean changed = metaChanged || !shown || playing != shownPlaying;
        shown = true;
        shownPlaying = playing;
        if (playing) {
            handler.removeCallbacks(pauseTimeout);
            handler.removeCallbacks(stopTimeout);
            locks(true);
            noisy(true);
            if (!foreground) goForeground(build(s));
            else if (changed) notifySafe(build(s));
        } else {
            locks(false);
            noisy(false);
            if (changed) notifySafe(build(s));
            handler.removeCallbacks(pauseTimeout);
            handler.removeCallbacks(stopTimeout);
            if (foreground) handler.postDelayed(pauseTimeout, PAUSED_FOREGROUND_MS);
            else handler.postDelayed(stopTimeout, PAUSED_STOP_MS - PAUSED_FOREGROUND_MS);
        }
    }

    private void leaveForeground() {
        if (stopped) return;
        if (foreground) {
            stopForeground(STOP_FOREGROUND_DETACH);
            foreground = false;
        }
        notifySafe(build(current()));
        handler.postDelayed(stopTimeout, PAUSED_STOP_MS - PAUSED_FOREGROUND_MS);
    }

    private void shutdown() {
        if (stopped) return;
        stopped = true;
        if (running == this) running = null;
        handler.removeCallbacksAndMessages(null);
        locks(false);
        noisy(false);
        try {
            session.setActive(false);
            session.release();
        } catch (Exception ignored) {
            // уже освобождена
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        foreground = false;
        if (nm != null) nm.cancel(NOTIFICATION_ID);
        stopSelf();
        AppLog.i("playback: service stopped");
    }

    private void goForeground(Notification n) {
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(NOTIFICATION_ID, n);
            foreground = true;
        } catch (Exception e) {
            // Android 12+: из фона «передний план» включить нельзя — хотя бы покажем уведомление.
            AppLog.w("playback: startForeground failed — " + AppLog.describe(e));
            foreground = false;
            notifySafe(n);
        }
    }

    private void notifySafe(Notification n) {
        try {
            nm.notify(NOTIFICATION_ID, n);
        } catch (Exception e) {
            AppLog.w("playback: notify failed — " + AppLog.describe(e));
        }
    }

    private void locks(boolean on) {
        try {
            if (on) {
                if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire(6 * 60 * 60 * 1000L);
                if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire();
            } else {
                if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
                if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
            }
        } catch (Exception ignored) {
            // не критично
        }
    }

    private void noisy(boolean on) {
        if (on == noisyRegistered) return;
        try {
            if (on) {
                IntentFilter f = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
                if (Build.VERSION.SDK_INT >= 33) registerReceiver(noisy, f, Context.RECEIVER_NOT_EXPORTED);
                else registerReceiver(noisy, f);
            } else {
                unregisterReceiver(noisy);
            }
            noisyRegistered = on;
        } catch (Exception ignored) {
            noisyRegistered = false;
        }
    }

    private void send(String action, Double seekTime) {
        Listener l = listener;
        if (l == null) return;
        JSONObject o = new JSONObject();
        try {
            o.put("action", action);
            if (seekTime != null) o.put("seekTime", seekTime);
            if (action.equals("seekforward") || action.equals("seekbackward")) o.put("seekOffset", 10);
        } catch (JSONException ignored) {
            // не бывает
        }
        l.onMediaAction(o.toString());
    }

    private MediaMetadata metadata(State s) {
        MediaMetadata.Builder b = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, s.title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, s.artist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, s.album)
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE, s.title)
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE, s.artist);
        if (s.durationMs > 0) b.putLong(MediaMetadata.METADATA_KEY_DURATION, s.durationMs);
        if (art != null) b.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
        return b.build();
    }

    private void playbackState(State s, boolean force) {
        int st = "playing".equals(s.state) ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
        long now = SystemClock.elapsedRealtime();
        if (!force && st == pbState) {
            long expected = pbPos + (st == PlaybackState.STATE_PLAYING ? (long) ((now - pbAt) * pbRate) : 0);
            if (Math.abs(expected - s.positionMs) < 1500 && pbRate == s.rate) return;
        }
        pbState = st;
        pbPos = s.positionMs;
        pbAt = now;
        pbRate = s.rate;
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(ACTIONS)
                .setState(st, s.positionMs, s.rate, now)
                .build());
    }

    private Notification build(State s) {
        boolean playing = "playing".equals(s.state);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : legacyBuilder();
        b.setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(s.title.isEmpty() ? getString(R.string.app_name) : s.title)
                .setContentText(s.artist)
                .setLargeIcon(art)
                .setContentIntent(contentIntent)
                .setDeleteIntent(servicePending(ACTION_DISMISS, false))
                .setOngoing(playing)
                .setShowWhen(false)
                .setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .addAction(action(R.drawable.ic_skip_previous, R.string.action_prev, ACTION_PREV))
                .addAction(playing
                        ? action(R.drawable.ic_pause, R.string.action_pause, ACTION_PAUSE)
                        : action(R.drawable.ic_play, R.string.action_play, ACTION_PLAY))
                .addAction(action(R.drawable.ic_skip_next, R.string.action_next, ACTION_NEXT))
                .setStyle(new Notification.MediaStyle()
                        .setMediaSession(session.getSessionToken())
                        .setShowActionsInCompactView(0, 1, 2));
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return b.build();
    }

    @SuppressWarnings("deprecation")
    private Notification.Builder legacyBuilder() {
        return new Notification.Builder(this).setPriority(Notification.PRIORITY_LOW);
    }

    private Notification.Action action(int icon, int title, String act) {
        return new Notification.Action.Builder(Icon.createWithResource(this, icon), I18n.t(this, title), servicePending(act, true)).build();
    }

    private PendingIntent servicePending(String act, boolean foregroundStart) {
        Intent i = new Intent(this, PlaybackService.class).setAction(act);
        int flags = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        int code = act.hashCode();
        if (foregroundStart && Build.VERSION.SDK_INT >= 26) return PendingIntent.getForegroundService(this, code, i, flags);
        return PendingIntent.getService(this, code, i, flags);
    }

    private void loadArt(final String url) {
        if (url == null || url.isEmpty()) return;
        HttpUrl hu = HttpUrl.parse(url);
        if (hu == null) return;
        Net.get().client().newCall(new Request.Builder().url(hu).build()).enqueue(new Callback() {
            @Override
            public void onFailure(Call call, IOException e) {
                // без обложки
            }

            @Override
            public void onResponse(Call call, Response response) {
                try (Response r = response) {
                    ResponseBody body = r.body();
                    if (!r.isSuccessful() || body == null) return;
                    byte[] bytes = body.bytes();
                    if (bytes.length == 0 || bytes.length > 8 * 1024 * 1024) return;
                    BitmapFactory.Options bounds = new BitmapFactory.Options();
                    bounds.inJustDecodeBounds = true;
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
                    int sample = 1;
                    while (Math.max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= 512) sample *= 2;
                    BitmapFactory.Options o = new BitmapFactory.Options();
                    o.inSampleSize = sample;
                    final Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, o);
                    if (bmp == null) return;
                    handler.post(() -> {
                        if (stopped || !url.equals(artUrl)) return;
                        art = bmp;
                        apply();
                    });
                } catch (Exception ignored) {
                    // без обложки
                }
            }
        });
    }
}
