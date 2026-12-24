package app.yrm.remusic;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Build;
import android.os.SystemClock;

/**
 * «Шаг в бит»: темп шагов по датчикам телефона. В отличие от devicemotion в WebView, работает
 * и с выключенным экраном (телефон в кармане): приложение держит на переднем плане PlaybackService.
 *  - TYPE_STEP_DETECTOR — аппаратный датчик шагов: точнее и экономнее, но с Android 10 нужен
 *    доступ к «Физической активности» (ACTIVITY_RECOGNITION);
 *  - без доступа или без такого датчика — свой счёт шагов по акселерометру (как в stepbeat.js).
 * Методы вызываются из потока JavaBridge, события датчика приходят в главный поток — всё под synchronized.
 */
final class Steps implements SensorEventListener {
    private static Steps inst;

    static synchronized Steps get(Context c) {
        if (inst == null) inst = new Steps(c.getApplicationContext());
        return inst;
    }

    private static final long WINDOW_NS = 6_000_000_000L; // темп — по шагам за последние 6 с
    private static final long MIN_GAP_NS = 260_000_000L; // не чаще шага в 260 мс (≈230 шаг/мин)

    private final Context ctx;
    private final SensorManager sm;
    private Sensor active;
    private String kind = "none";

    /** Время шагов (нс): кольцевой буфер. */
    private final long[] steps = new long[64];
    private int head = 0;
    private int count = 0;
    /** Когда пришло последнее событие о шаге (elapsedRealtimeNanos) — чтобы понять, что вы остановились. */
    private long lastRx = 0;

    // Акселерометр: медленная «гравитация» и сглаженное отклонение от неё.
    private double lp = 9.81;
    private double hp = 0;
    private boolean armed = true;
    private long lastStep = 0;

    private Steps(Context c) {
        ctx = c;
        sm = (SensorManager) c.getSystemService(Context.SENSOR_SERVICE);
    }

    /** Есть ли доступ к датчику шагов (до Android 10 разрешение не нужно). */
    static boolean permitted(Context c) {
        if (Build.VERSION.SDK_INT < 29) return true;
        return c.checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED;
    }

    /** Включить подсчёт шагов → 'detector' | 'accel' | 'none'. Повторный вызов перевыбирает датчик (после выдачи доступа). */
    synchronized String start() {
        stopLocked();
        if (sm == null) return kind;
        Sensor det = sm.getDefaultSensor(Sensor.TYPE_STEP_DETECTOR);
        if (det != null && permitted(ctx) && sm.registerListener(this, det, SensorManager.SENSOR_DELAY_FASTEST)) {
            active = det;
            kind = "detector";
        } else {
            Sensor acc = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
            if (acc != null && sm.registerListener(this, acc, SensorManager.SENSOR_DELAY_GAME)) {
                active = acc;
                kind = "accel";
            }
        }
        AppLog.i("android: steps sensor " + kind);
        return kind;
    }

    synchronized void stop() {
        stopLocked();
    }

    private void stopLocked() {
        if (active != null && sm != null) sm.unregisterListener(this);
        active = null;
        kind = "none";
        head = 0;
        count = 0;
        lastRx = 0;
        lp = 9.81;
        hp = 0;
        armed = true;
        lastStep = 0;
    }

    synchronized String kind() {
        return kind;
    }

    private void push(long t) {
        steps[head] = t;
        head = (head + 1) % steps.length;
        if (count < steps.length) count++;
        lastRx = SystemClock.elapsedRealtimeNanos();
    }

    /** Шагов в минуту за последние 6 с; 0 — стоите (или шагов слишком мало). */
    synchronized double cadence() {
        if (count < 6) return 0;
        // Аппаратный датчик сообщает о шаге с задержкой до ~2 с — ему даём больше времени.
        long stale = "detector".equals(kind) ? 3_000_000_000L : 1_500_000_000L;
        if (SystemClock.elapsedRealtimeNanos() - lastRx > stale) return 0;
        int len = steps.length;
        long newest = steps[(head - 1 + len) % len];
        long oldest = newest;
        int n = 0;
        for (int i = 0; i < count; i++) {
            long t = steps[(head - 1 - i + 2 * len) % len];
            if (newest - t > WINDOW_NS) break;
            oldest = t;
            n++;
        }
        if (n < 6 || newest <= oldest) return 0;
        return (n - 1) * 60e9 / (newest - oldest);
    }

    @Override
    public synchronized void onSensorChanged(SensorEvent e) {
        if (active == null) return;
        if (e.sensor.getType() == Sensor.TYPE_STEP_DETECTOR) {
            push(e.timestamp);
            return;
        }
        float x = e.values[0];
        float y = e.values[1];
        float z = e.values[2];
        double mag = Math.sqrt(x * x + y * y + z * z);
        lp += (mag - lp) * 0.02;
        hp += (mag - lp - hp) * 0.35;
        long t = e.timestamp;
        if (armed && hp > 1.2 && t - lastStep > MIN_GAP_NS) {
            armed = false;
            lastStep = t;
            push(t);
        } else if (hp < 0.3) {
            armed = true;
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
        // не нужно
    }
}
