package app.yrm.remusic;

import android.app.Application;

/** Общие части приложения: журнал, хранилище токена, сеть. */
public final class YrmApp extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        AppLog.init(this);
        TokenStore.init(this);
        Net.init(this);
        Offline.init(this);
    }
}
