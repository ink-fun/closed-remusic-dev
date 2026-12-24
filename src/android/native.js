'use strict';

/*
 * Android: мост к нативной части приложения (объект YRMNative из MainActivity).
 *  - запросы к серверам Яндекса идут через OkHttp: здесь — обёртка в духе fetch для yandex-api.js;
 *  - токен хранится в нативной части (Android Keystore), сюда приходит только метка __YRM_TOKEN__,
 *    настоящий токен подставляется в запросы к серверам Яндекса уже там;
 *  - подписи запросов (MD5, HMAC-SHA256) — модуль «crypto» для yandex-api.js;
 *  - navigator.mediaSession — своя реализация: уведомление, экран блокировки, кнопки гарнитуры;
 *  - кнопка «Назад».
 */
(function () {
  const N = window.YRMNative;
  if (!N) throw new Error('YRMNative недоступен: этот файл работает только в приложении для Android');

  const TOKEN_MARK = '__YRM_TOKEN__';
  const parse = (s) => {
    if (s === null || s === undefined || s === '') return null;
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };

  // ---------- Асинхронные вызовы: invoke(id, method, json) → __yrmNative.done(id, ok, json) ----------

  const pending = new Map();
  let seq = 0;

  function invoke(method, args) {
    return new Promise((resolve, reject) => {
      const id = `n${++seq}`;
      pending.set(id, { resolve, reject });
      try {
        N.invoke(id, String(method), JSON.stringify(args || {}));
      } catch (e) {
        pending.delete(id);
        reject(e);
      }
    });
  }

  const listeners = Object.create(null);
  const on = (name, fn) => {
    (listeners[name] = listeners[name] || []).push(fn);
  };
  let backHandler = null;

  window.__yrmNative = {
    done(id, ok, payload) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      const data = parse(payload);
      if (ok) p.resolve(data);
      else p.reject(Object.assign(new Error((data && data.message) || 'Ошибка нативной части'), data || {}));
    },
    event(name, payload) {
      for (const fn of listeners[name] || []) {
        try {
          fn(parse(payload));
        } catch (e) {
          console.error(e);
        }
      }
    },
    /** Кнопка «Назад»: true — обработано здесь, false — свернуть приложение. */
    back() {
      try {
        return !!(backHandler && backHandler());
      } catch (e) {
        console.error(e);
        return false;
      }
    },
  };

  // ---------- fetch через нативную часть ----------

  const abortError = () => {
    try {
      return new DOMException('The operation was aborted.', 'AbortError');
    } catch {
      const e = new Error('The operation was aborted.');
      e.name = 'AbortError';
      return e;
    }
  };

  function headersOf(h) {
    const out = {};
    if (!h) return out;
    if (typeof h.forEach === 'function' && !Array.isArray(h)) h.forEach((v, k) => { out[k] = String(v); });
    else for (const [k, v] of Object.entries(h)) out[k] = String(v);
    return out;
  }

  function makeResponse(url, r) {
    const map = new Map();
    for (const [k, v] of Object.entries(r.headers || {})) map.set(String(k).toLowerCase(), String(v));
    const body = typeof r.body === 'string' ? r.body : '';
    const status = Number(r.status) || 0;
    const key = (k) => String(k).toLowerCase();
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: r.statusText || '',
      url: r.url || String(url),
      redirected: !!r.redirected,
      headers: {
        get: (k) => (map.has(key(k)) ? map.get(key(k)) : null),
        has: (k) => map.has(key(k)),
        forEach: (fn) => map.forEach((v, k) => fn(v, k)),
      },
      text: () => Promise.resolve(body),
      json: () => Promise.resolve().then(() => JSON.parse(body)),
    };
  }

  /** Ошибки сети приходят текстом в духе Chromium («net::ERR_NAME_NOT_RESOLVED») — их понимает net-errors.js. */
  function nativeFetch(url, init = {}) {
    const signal = init.signal || null;
    if (signal && signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const id = `h${++seq}`;
      let settled = false;
      const finish = () => {
        settled = true;
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        finish();
        pending.delete(id);
        try {
          N.abort(id);
        } catch {
          /* ignore */
        }
        reject(abortError());
      };
      pending.set(id, {
        resolve: (r) => {
          if (settled) return;
          finish();
          resolve(makeResponse(url, r || {}));
        },
        reject: (e) => {
          if (settled) return;
          finish();
          reject(new TypeError((e && e.message) || 'net::ERR_FAILED'));
        },
      });
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      try {
        N.invoke(id, 'http', JSON.stringify({
          url: String(url),
          method: String(init.method || 'GET').toUpperCase(),
          headers: headersOf(init.headers),
          body: init.body === undefined || init.body === null ? null : String(init.body),
        }));
      } catch (e) {
        pending.delete(id);
        finish();
        reject(new TypeError(String((e && e.message) || e)));
      }
    });
  }

  // ---------- Модуль «crypto» для yandex-api.js ----------

  window.__yrmDefine('crypto', (module) => {
    const hasher = (digest) => {
      let data = '';
      const o = {
        update(s) {
          data += String(s);
          return o;
        },
        digest: (enc) => digest(data, enc),
      };
      return o;
    };
    module.exports = {
      createHash(alg) {
        if (String(alg).toLowerCase() !== 'md5') throw new Error(`crypto: ${alg} не поддерживается`);
        return hasher((data, enc) => {
          if (enc !== 'hex') throw new Error('crypto: md5 — только hex');
          return N.md5Hex(data);
        });
      },
      createHmac(alg, key) {
        if (String(alg).toLowerCase() !== 'sha256') throw new Error(`crypto: ${alg} не поддерживается`);
        return hasher((data, enc) => {
          if (enc !== 'base64') throw new Error('crypto: hmac — только base64');
          return N.hmacSha256Base64(String(key), data);
        });
      },
    };
  });

  // ---------- Журнал ----------

  const redact = (s) => String(s)
    .replace(/(OAuth\s+)[\w.-]+/gi, '$1***')
    .replace(/\by0_[\w-]{10,}/g, 'y0_***')
    .replace(/(access_token["=:\s]+)[^&\s",}]+/gi, '$1***');
  const fmt = (msg, data) => {
    let s = String(msg);
    if (data !== undefined) {
      try {
        s += ` ${typeof data === 'string' ? data : JSON.stringify(data)}`;
      } catch {
        /* ignore */
      }
    }
    return redact(s).slice(0, 4000);
  };
  const write = (level) => (msg, data) => {
    try {
      N.log(level, fmt(msg, data));
    } catch {
      /* ignore */
    }
  };
  const log = { info: write('info'), warn: write('warn'), error: write('error') };

  // ---------- navigator.mediaSession ----------

  /*
   * В WebView своя Media Session ничего не показывает, поэтому подменяем её: player.js работает
   * с ней как обычно, а мы передаём трек, обложку, позицию и состояние в нативную часть
   * (уведомление, экран блокировки, Bluetooth). Нажатия оттуда приходят событием «media».
   */
  function installMediaSession() {
    const handlers = Object.create(null);
    let metadata = null;
    let playbackState = 'none';
    let position = null;
    let queued = false;

    const currentTime = () => {
      const p = window.V && window.V.player;
      const t = p ? p.currentTime : null;
      return Number.isFinite(t) ? t : null;
    };
    const push = () => {
      if (queued) return;
      queued = true;
      Promise.resolve().then(() => {
        queued = false;
        const m = metadata || {};
        const art = Array.isArray(m.artwork) && m.artwork.length ? m.artwork[m.artwork.length - 1].src : '';
        const cur = currentTime();
        try {
          N.media(JSON.stringify({
            state: playbackState,
            title: m.title || '',
            artist: m.artist || '',
            album: m.album || '',
            artwork: art || '',
            duration: position ? position.duration : 0,
            position: cur !== null ? cur : position ? position.position : 0,
            rate: position ? position.playbackRate : 1,
          }));
        } catch (e) {
          console.warn('media', e);
        }
      });
    };

    class MediaMetadata {
      constructor(init = {}) {
        this.title = String(init.title || '');
        this.artist = String(init.artist || '');
        this.album = String(init.album || '');
        this.artwork = Array.isArray(init.artwork)
          ? init.artwork.map((a) => ({ src: String((a && a.src) || ''), sizes: String((a && a.sizes) || ''), type: String((a && a.type) || '') }))
          : [];
      }
    }

    const ms = {
      get metadata() {
        return metadata;
      },
      set metadata(v) {
        metadata = v || null;
        push();
      },
      get playbackState() {
        return playbackState;
      },
      set playbackState(v) {
        const s = v === 'playing' || v === 'paused' ? v : 'none';
        if (s === playbackState) return;
        playbackState = s;
        push();
      },
      setActionHandler(action, fn) {
        handlers[action] = typeof fn === 'function' ? fn : null;
      },
      setPositionState(st) {
        if (!st) {
          position = null;
          push();
          return;
        }
        const d = Number(st.duration);
        const p = Number(st.position);
        if (!(d >= 0) || !(p >= 0)) throw new TypeError('Неверная позиция');
        position = { duration: d, position: Math.min(p, d), playbackRate: Number(st.playbackRate) || 1 };
        push();
      },
      setMicrophoneActive() {},
      setCameraActive() {},
    };

    try {
      Object.defineProperty(navigator, 'mediaSession', { configurable: true, enumerable: true, get: () => ms });
    } catch (e) {
      console.warn('mediaSession', e);
    }
    window.MediaMetadata = MediaMetadata;

    on('media', (d) => {
      const action = d && d.action;
      const fn = action && handlers[action];
      if (!fn) return;
      try {
        fn({ action, seekTime: d.seekTime, seekOffset: d.seekOffset });
      } catch (e) {
        console.error(e);
      }
    });
  }

  installMediaSession();

  let infoCache = null;

  window.YRMBridge = {
    TOKEN_MARK,
    info: () => infoCache || (infoCache = parse(N.info()) || {}),
    invoke,
    fetch: nativeFetch,
    on,
    log,
    setBackHandler(fn) {
      backHandler = typeof fn === 'function' ? fn : null;
    },
    hasToken: () => !!N.hasToken(),
    tokenBegin: (t) => !!N.tokenBegin(String(t || '')),
    tokenCommit: () => N.tokenCommit(),
    tokenRollback: () => N.tokenRollback(),
    tokenClear: () => N.tokenClear(),
    netGet: () => parse(N.netGet()) || {},
    copyText: (t) => N.copyText(String(t || '')),
    openExternal: (u) => N.openExternal(String(u || '')),
    shareLog: () => N.shareLog(),
    /** Цвета строки состояния и панели навигации: JSON { status: '#rrggbb', nav: '#rrggbb' }. */
    setTheme: (json) => {
      try {
        N.setTheme(String(json || ''));
      } catch {
        /* ignore */
      }
    },
    /** «Шаг в бит»: шаги по датчику телефона — работает и с выключенным экраном. */
    stepsStart: () => {
      try {
        return String(N.stepsStart() || 'none');
      } catch {
        return 'none';
      }
    },
    stepsStop: () => {
      try {
        N.stepsStop();
      } catch {
        /* ignore */
      }
    },
    stepsCadence: () => {
      try {
        return Number(N.stepsCadence()) || 0;
      } catch {
        return 0;
      }
    },
    /** Скрыть строку состояния и панель навигации (экран «Сейчас играет» во весь экран). */
    setImmersive: (on) => {
      try {
        N.setImmersive(!!on);
      } catch {
        /* ignore */
      }
    },
  };
})();
