'use strict';

/*
 * Spotify в окне приложения: вход в аккаунт и «аудиоэлемент» скрытого плеера Spotify
 * (src/main/spotify.js). player.js работает с ним так же, как с обычным <audio>: src, play(),
 * pause(), currentTime, duration, volume и те же события.
 * Если Spotify отдаёт только 30-секундный фрагмент (нет входа или подписки) или плеер не смог
 * включить трек (защита DRM), плеер сообщает об ошибке, а replace.js берёт звук с SoundCloud.
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const sp = window.yrm && window.yrm.spotify;

  const state = { available: !!sp, loggedIn: false, drm: 'none', engine: false, degraded: '', checked: false };

  const unwrap = (r) => {
    if (r && r.ok) return r.data;
    const e = new Error((r && r.error && r.error.message) || 'Spotify недоступен');
    e.code = (r && r.error && r.error.code) || 'spotify-error';
    throw e;
  };
  const cmd = (name, ...args) => {
    if (!sp) return Promise.resolve(false);
    return sp.cmd(name, ...args).then(unwrap).catch((e) => {
      console.warn('spotify', name, e && e.message);
      return false;
    });
  };

  function applyStatus(st) {
    if (!st) return;
    const was = state.loggedIn;
    state.loggedIn = !!st.loggedIn;
    state.drm = String(st.drm || 'none');
    state.engine = !!st.engine;
    state.checked = true;
    if (state.loggedIn !== was) state.degraded = '';
    bus.emit('spotify:status', { ...state });
  }

  async function refresh() {
    if (!sp) return { ...state };
    try {
      applyStatus(unwrap(await sp.status()));
    } catch (e) {
      console.warn('spotify status', e && e.message);
    }
    return { ...state };
  }

  async function login() {
    if (!sp) throw new Error('Вход в Spotify доступен в приложении для компьютера');
    applyStatus(unwrap(await sp.login()));
    return { ...state };
  }

  async function logout() {
    if (!sp) return { ...state };
    applyStatus(unwrap(await sp.logout()));
    return { ...state };
  }

  const cfg = () => settings.get('replace') || {};
  /** Играть полные треки Spotify через скрытый плеер. */
  const full = () => !!sp && state.loggedIn && state.engine && !state.degraded && cfg().spotifyFull !== false;

  const DEGRADED = {
    preview: 'Spotify отдаёт только 30-секундные фрагменты — похоже, для полных треков нужна подписка Premium. Звук берём с SoundCloud.',
    timeout: 'Плеер Spotify не запустил трек (защита звука или нет связи). Звук берём с SoundCloud.',
    'api-failed': 'Не удалось загрузить плеер Spotify. Звук берём с SoundCloud.',
  };
  function degrade(code) {
    if (state.degraded) return;
    state.degraded = code || 'error';
    ui.toast(DEGRADED[code] || DEGRADED.timeout, 'info', 9000);
    bus.emit('spotify:status', { ...state });
  }

  // ---------- «Аудиоэлемент» скрытого плеера ----------

  const PREVIEW_MS = [28500, 30600];

  class SpotifyMedia extends EventTarget {
    constructor() {
      super();
      this._src = '';
      this._uri = '';
      this._expect = 0;
      this._paused = true;
      this._buffering = false;
      this._pos = 0;
      this._at = 0;
      this._dur = NaN;
      this._vol = 1;
      this._ended = false;
      this._ready = false;
      this._cmdAt = 0;
      this._lastPos = 0;
      this._lastUpd = 0;
      this._playingSent = false;
      this._tick = 0;
      this._watch = 0;
      this.preload = 'auto';
      this.crossOrigin = null;
      this.readyState = 0;
      this.error = null;
      this.playbackRate = 1;
      if (sp) sp.onEvent((ev) => this._onEvent(ev));
    }

    get src() {
      return this._src;
    }
    set src(v) {
      this._open(String(v || ''));
    }
    get currentSrc() {
      return this._src;
    }
    getAttribute(n) {
      return n === 'src' ? this._src || null : null;
    }
    setAttribute(n, v) {
      if (n === 'src') this.src = v;
    }
    removeAttribute(n) {
      if (n === 'src') this._close();
    }
    load() {}
    canPlayType() {
      return '';
    }

    get paused() {
      return this._paused;
    }
    get ended() {
      return this._ended;
    }
    get duration() {
      return this._dur;
    }
    get currentTime() {
      let t = this._pos;
      if (!this._paused && !this._buffering && this._at) t += (performance.now() - this._at) / 1000;
      return Number.isFinite(this._dur) ? Math.min(t, this._dur) : t;
    }
    set currentTime(v) {
      const t = Math.max(0, Number(v) || 0);
      this._pos = t;
      this._at = performance.now();
      this._ended = false;
      this._lastPos = t;
      this._cmdAt = Date.now();
      if (this._uri) cmd('seek', t);
      this._fire('seeking');
      this._fire('timeupdate');
    }
    get volume() {
      return this._vol;
    }
    set volume(v) {
      const x = Math.max(0, Math.min(1, Number(v) || 0));
      if (Math.abs(x - this._vol) < 0.001 && this._volSent) return;
      this._vol = x;
      this._volSent = true;
      cmd('volume', x);
    }

    play() {
      if (!this._uri) return Promise.reject(new DOMException('Нет трека', 'NotSupportedError'));
      if (this._ended) {
        this._ended = false;
        this._pos = 0;
        cmd('seek', 0);
      }
      this._cmdAt = Date.now();
      cmd('play');
      this._setPaused(false);
      this._arm(this._ready ? 20000 : 30000);
      return Promise.resolve();
    }
    pause() {
      if (!this._uri) return;
      this._cmdAt = Date.now();
      this._pos = this.currentTime;
      this._at = performance.now();
      cmd('pause');
      this._setPaused(true);
      clearTimeout(this._watch);
    }

    _fire(type) {
      this.dispatchEvent(new Event(type));
    }
    _setPaused(p) {
      if (this._paused === p) return;
      this._paused = p;
      this._fire(p ? 'pause' : 'play');
      clearInterval(this._tick);
      if (!p) {
        this._tick = setInterval(() => {
          // Сторож конца: Spotify иногда молчит после последнего кадра — тогда трек «висит» на паузе
          // и очередь не идёт дальше. Если наши часы ушли за конец, а событий нет 2,5 с — трек кончился.
          if (this._dur > 0 && !this._buffering && this._at && !this._ended
            && this._pos + (performance.now() - this._at) / 1000 >= this._dur + 1.5
            && Date.now() - this._lastUpd > 2500) {
            this._finish();
            return;
          }
          this._fire('timeupdate');
        }, 250);
      } else this._playingSent = false;
    }
    /** Сторож: плеер не начал играть за отведённое время — считаем, что трек не включился. */
    _arm(ms) {
      clearTimeout(this._watch);
      const uri = this._uri;
      this._watch = setTimeout(() => {
        if (this._uri === uri && !this._paused && !this._playingSent) this._fail('timeout');
      }, ms);
    }

    _open(src) {
      this._close(true);
      const m = src.match(/^(spotify:track:[A-Za-z0-9]{22})(?:\?d=(\d+))?/);
      if (!m) return;
      this._src = src;
      this._uri = m[1];
      this._expect = Number(m[2]) || 0;
      this._dur = this._expect ? this._expect / 1000 : NaN;
      this.error = null;
      this._volSent = false;
      this.volume = this._vol;
      cmd('load', this._uri, 0, false).then((ok) => {
        if (!ok && this._uri === m[1]) this._fail('timeout');
      });
    }
    _close(quiet) {
      clearInterval(this._tick);
      clearTimeout(this._watch);
      if (this._uri) cmd('stop');
      this._src = '';
      this._uri = '';
      this._ready = false;
      this._ended = false;
      this._pos = 0;
      this._at = 0;
      this._lastPos = 0;
      this._lastUpd = 0;
      this._buffering = false;
      this._playingSent = false;
      this.readyState = 0;
      if (!this._paused) {
        this._paused = true;
        if (!quiet) this._fire('pause');
      }
    }
    _fail(code) {
      if (!this._uri) return;
      degrade(code);
      this.error = { code: code === 'preview' ? 4 : 2, message: code };
      clearInterval(this._tick);
      clearTimeout(this._watch);
      cmd('stop');
      this._paused = true;
      this._fire('error');
    }

    _finish() {
      this._ended = true;
      this._pos = this._dur;
      this._at = performance.now();
      clearInterval(this._tick);
      clearTimeout(this._watch);
      this._paused = true;
      this._playingSent = false;
      this._fire('timeupdate');
      this._fire('pause');
      this._fire('ended');
    }

    _onEvent(ev) {
      if (!ev) return;
      const d = ev.data || {};
      if (ev.type === 'status') {
        applyStatus(d);
        return;
      }
      if (!this._uri) return;
      if (ev.type === 'error') {
        if (d.code === 'api-failed' || d.code === 'engine-gone') this._fail(d.code === 'api-failed' ? 'api-failed' : 'timeout');
        return;
      }
      if (d.uri && d.uri !== this._uri) return;
      if (ev.type === 'ready') {
        if (this._ready) return;
        this._ready = true;
        this.readyState = 4;
        this._fire('loadedmetadata');
        this._fire('durationchange');
        this._fire('canplay');
        return;
      }
      if (ev.type !== 'update') return;
      if (d.playingURI && d.playingURI !== this._uri) return;
      const dur = Number(d.duration) || 0;
      // Фрагмент вместо полного трека: нет входа в аккаунт или подписки.
      if (dur >= PREVIEW_MS[0] && dur <= PREVIEW_MS[1] && (!this._expect || this._expect > 40000)) {
        this._fail('preview');
        return;
      }
      if (dur > 0 && Math.abs(dur / 1000 - (this._dur || 0)) > 0.5) {
        this._dur = dur / 1000;
        this._fire('durationchange');
      }
      const pos = (Number(d.position) || 0) / 1000;
      const recent = Date.now() - this._cmdAt < 1500;
      // Где мы были по своим часам до этого события: Spotify шлёт позицию редко (раз в 1–4 с),
      // и последний кадр перед концом может прийти за несколько секунд до него.
      const est = Math.max(this._lastPos, this.currentTime);
      this._lastUpd = Date.now();
      const nearEnd = this._dur > 0 && (pos >= this._dur - 1.5 || (est >= this._dur - 5 && pos < 1.5));
      if (d.isPaused && nearEnd && !this._paused && !recent && !this._ended) {
        this._finish();
        return;
      }
      if (!recent || Math.abs(pos - this.currentTime) < 3) {
        this._pos = pos;
        this._at = performance.now();
      }
      this._lastPos = pos;
      if (!recent && !!d.isPaused !== this._paused) this._setPaused(!!d.isPaused);
      const buffering = !!d.isBuffering;
      if (buffering !== this._buffering) {
        this._buffering = buffering;
        if (buffering) this._fire('waiting');
      }
      if (!d.isPaused && !buffering && !this._playingSent) {
        this._playingSent = true;
        clearTimeout(this._watch);
        this._fire('playing');
      }
      this._fire('timeupdate');
    }
  }

  const media = sp ? new SpotifyMedia() : null;

  if (sp) {
    // Статус входа меняется и из окна входа (событие status от главного процесса).
    sp.onEvent((ev) => {
      if (ev && ev.type === 'status' && !media) applyStatus(ev.data);
    });
    refresh();
  }
  bus.on('settings', (d) => {
    if (d && d.key === 'replace') state.degraded = '';
  });

  V.spotify = {
    state,
    available: () => !!sp,
    refresh,
    login,
    logout,
    full,
    degrade,
    /** Снова пробовать полные треки после ошибки. */
    retry() {
      state.degraded = '';
      bus.emit('spotify:status', { ...state });
    },
    DEGRADED,
    media,
    /** «Адрес» трека для плеера: spotify:track:ID?d=длительность. */
    srcFor: (id, durationMs) => `spotify:track:${id}${durationMs ? `?d=${Math.round(durationMs)}` : ''}`,
  };
})();
