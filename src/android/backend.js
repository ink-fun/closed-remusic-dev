'use strict';

/*
 * Android: то, что в версии для компьютера делает главный процесс (src/main/main.js), —
 * вход, вызовы API Яндекс Музыки, настройки сети и проверка соединения.
 * Логика общая с компьютером (yandex-api.js, shared.js, diagnostics.js); запросы выполняет
 * нативная часть, токен хранится там же — сюда приходит только метка.
 * Интерфейс работает с window.yrm так же, как с preload.js на компьютере.
 */
(function () {
  const B = window.YRMBridge;
  const req = window.__yrmRequire;
  const { YandexMusicApi, ApiError, PUBLIC_METHODS } = req('yandex-api');
  const { hostOf, explainNetError } = req('net-errors');
  const { serializeError, errInfo, invalidToken, loadAccount: loadAccountWith, normalizeToken, NET_MODES, normalizeNetConfig } = req('shared');
  const { createDiagnostics } = req('diagnostics');
  const { ExternalSources, METHODS: EXT_METHODS } = req('sources');
  const { YtWebEngine, PROBE_JS, parseState, probeVerdict } = req('yt-web');

  const APP_NAME = 'ReMusic';
  const info = B.info();
  // Адреса для автотестов (мок-сервер). Нативная часть их не передаёт.
  const DEV = (info && info.dev) || {};
  const list = (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map((s) => String(s).trim()).filter(Boolean);
  const log = B.log;
  const device = [info.manufacturer, info.model].filter(Boolean).join(' ') || 'Android';

  /** Тексты ошибок общие с компьютером — поправляем слова под телефон. */
  const localize = (s) => (typeof s !== 'string' ? s : s
    .replace(/Компьютер не подключён/g, 'Телефон не подключён')
    .replace(/на компьютере/g, 'на телефоне')
    .replace(/брандмауэр или антивирус/g, 'фаервол или антивирус')
    .replace(/брандмауэр/g, 'фаервол')
    .replace(/для всей системы/g, 'для всего телефона'));
  const ser = (e) => {
    const s = serializeError(e);
    s.message = localize(s.message);
    s.hint = localize(s.hint);
    return s;
  };
  const wrap = (fn) => async (...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      return { ok: false, error: ser(e) };
    }
  };

  const api = new YandexMusicApi({
    fetch: B.fetch,
    apiBase: DEV.apiBase || undefined,
    oauthBase: DEV.oauthBase || undefined,
    loginInfoUrl: DEV.loginInfoUrl || undefined,
    apiFallbacks: list(DEV.apiFallbacks),
    oauthFallbacks: list(DEV.oauthFallbacks),
    userAgent: `YandexReMusic/${info.version || '1'} (android ${info.release || ''})`.replace(' )', ')'),
    onFallback: ({ kind, from, to, reason }) => log.warn(`fallback ${kind}: ${hostOf(from)} → ${hostOf(to)}${reason ? ` (${reason})` : ''}`),
  });
  const loadAccount = () => loadAccountWith(api, log);
  // Язык ответов API (у Яндекса нет польского — английский); язык интерфейса — из localStorage (js/i18n.js).
  const HTTP_LANG = { ru: 'ru', en: 'en', pl: 'en', uk: 'uk' };
  try {
    api.lang = HTTP_LANG[localStorage.getItem('yrm.lang')] || 'ru';
  } catch {
    /* без localStorage — русский */
  }

  // ---------- Вход ----------

  /** Токен проверяем запросом к API и только потом сохраняем (в нативной части, в Keystore). */
  async function applyToken(token, source) {
    const clean = String(token || '').trim();
    if (!clean) throw new ApiError('Пустой токен.', { code: 'empty-token' });
    const had = !!api.token;
    const prevUid = api.uid;
    if (!B.tokenBegin(clean)) throw new ApiError('Яндекс не передал токен — попробуйте войти ещё раз.', { code: 'no-token' });
    api.setToken(B.TOKEN_MARK);
    api.uid = null;
    log.info(`login: token received (${source})`);
    try {
      const account = await loadAccount();
      B.tokenCommit();
      log.info(`login ok (${source})`);
      return account;
    } catch (e) {
      B.tokenRollback();
      api.setToken(had ? B.TOKEN_MARK : null);
      api.uid = had ? prevUid : null;
      log.error(`login failed (${source})`, errInfo(e));
      if (e && e.status === 401) throw invalidToken();
      throw e;
    }
  }

  async function authStatus() {
    if (!B.hasToken()) return { loggedIn: false };
    api.setToken(B.TOKEN_MARK);
    try {
      return { loggedIn: true, account: await loadAccount() };
    } catch (e) {
      if (e.status === 401 || e.code === 'invalid-token' || e.code === 'session-expired') {
        log.warn('saved token rejected — logging out');
        B.tokenClear();
        api.setToken(null);
        return { loggedIn: false, expired: true };
      }
      return { loggedIn: true, account: null, error: ser(e) };
    }
  }

  let loginInProgress = false;
  /** Вход на странице Яндекса: нативное окно ждёт редирект с access_token. */
  async function loginWindow() {
    if (loginInProgress) return { ok: false, error: { message: 'Окно входа уже открыто.' } };
    loginInProgress = true;
    try {
      log.info('login window: open');
      const r = (await B.invoke('loginWindow', { urls: api.authorizeUrls() })) || {};
      if (r.page) api.rememberAuthorizeUrl(r.page);
      if (!r.ok) {
        if (r.code === 'load-failed') {
          const x = explainNetError(r.netError || '');
          const host = r.host || '';
          log.info(`login window: load failed ${r.netError || ''} ${host}`);
          return {
            ok: false,
            error: {
              message: localize(`Не удалось открыть страницу входа ${host}: ${x.what}${x.code ? ` (${x.code})` : ''}.`),
              status: 0,
              code: 'network',
              hint: localize(`${x.hint} Попробуйте также «Войти по коду»: этот способ умеет обходить недоступный сервер входа.`),
              netCode: x.code,
              netKind: x.kind,
              host,
            },
          };
        }
        if (r.error) {
          log.info(`login window: closed without token (${r.code || 'error'})`);
          return { ok: false, error: { message: r.error, status: 0, code: r.code || 'oauth', hint: '', netCode: '', netKind: '', host: '' } };
        }
        log.info('login window: closed without token');
        return { ok: false, cancelled: true };
      }
      return { ok: true, data: { account: await applyToken(r.token, 'window') } };
    } catch (e) {
      return { ok: false, error: ser(e) };
    } finally {
      loginInProgress = false;
    }
  }

  function deviceId() {
    let id = '';
    try {
      id = localStorage.getItem('yrm.deviceId') || '';
    } catch {
      id = '';
    }
    if (!/^[0-9a-f]{16}$/.test(id)) {
      const a = new Uint8Array(8);
      crypto.getRandomValues(a);
      id = Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
      try {
        localStorage.setItem('yrm.deviceId', id);
      } catch {
        /* ignore */
      }
    }
    return id;
  }

  // ---------- Сеть ----------

  function netConfig() {
    const c = B.netGet();
    const proxy = String(c.proxy || '').trim();
    let mode = NET_MODES.includes(c.mode) ? c.mode : proxy ? 'custom' : 'system';
    if (mode === 'custom' && !proxy) mode = 'system';
    return { mode, proxy, secureDns: c.secureDns !== false };
  }

  /** На Android — один прокси вида socks5://host:port или http://host:port (так умеет OkHttp). */
  function androidProxyProblem(v) {
    const s = String(v || '').trim();
    if (!s) return '';
    if (/[;,=\s]/.test(s)) return 'На Android можно указать только один прокси-сервер, например socks5://127.0.0.1:1080 или http://192.168.1.10:3128';
    const m = s.match(/^(?:([a-z0-9]+):\/\/)?(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?\/?$/i);
    if (!m) return 'Неверный адрес прокси. Пример: socks5://127.0.0.1:1080 или http://192.168.1.10:3128';
    const scheme = (m[1] || 'http').toLowerCase();
    if (!['http', 'socks', 'socks4', 'socks5'].includes(scheme)) return `Прокси ${scheme}:// на Android не поддерживается — укажите http:// или socks5://`;
    if (m[3] && (Number(m[3]) < 1 || Number(m[3]) > 65535)) return 'Неверный порт прокси.';
    return '';
  }

  async function saveNetConfig(input) {
    const cfg = normalizeNetConfig(input);
    const bad = androidProxyProblem(cfg.proxy);
    if (bad && cfg.mode === 'custom') throw new ApiError(bad, { code: 'bad-proxy' });
    if (bad) cfg.proxy = '';
    await B.invoke('netSet', cfg);
    log.info('network settings changed', { mode: cfg.mode, proxy: !!cfg.proxy, secureDns: cfg.secureDns });
    return cfg;
  }

  const diag = createDiagnostics({
    api,
    netConfig,
    resolveHost: (host) => B.invoke('dns', { host }).then((r) => (r && r.addrs) || []),
    resolveProxy: (url) => B.invoke('proxyFor', { url }).then((r) => (r && r.proxy) || ''),
    probeUrls: list(DEV.netProbeUrls),
    appLine: `${APP_NAME} ${info.version || ''} · Android ${info.release || '?'} (API ${info.sdk || '?'}) · WebView ${info.webview || '?'}`,
    osLine: device,
    log,
  });

  async function diagnostics() {
    const r = await diag.diagnostics();
    for (const x of r.results || []) x.text = localize(x.text);
    if (r.verdict) r.verdict.text = localize(r.verdict.text);
    return r;
  }

  // ---------- Внешние источники: SoundCloud, Spotify, LRCLIB ----------

  const lsKey = (k) => `yrm-ext-${k}`;
  // ---------- YouTube: окно проверки «Я не робот» и скрытая страница ролика ----------
  // Когда YouTube не отдаёт звук напрямую, ролик играет его собственный плеер в скрытом WebView (YtWeb.java),
  // а проверку (капча, cookie, вход в Google) вы проходите в окне YtCheckActivity. Логика общая с компьютером.
  const ytBase = DEV.sourcesBase ? `${String(DEV.sourcesBase).replace(/\/+$/, '')}/yt/watch?v=` : 'https://m.youtube.com/watch?v=';
  const ytWatch = (id, at) => `${ytBase}${encodeURIComponent(id)}${at > 1 ? `&t=${Math.floor(at)}s` : ''}`;
  const ytListeners = [];
  const ytEmit = (type, data) => {
    for (const fn of ytListeners) {
      try {
        fn({ type, data: data === undefined ? null : data });
      } catch (e) {
        console.error(e);
      }
    }
  };
  const ytEngine = new YtWebEngine({
    host: {
      open: (url) => B.invoke('ytWebOpen', { url }),
      exec: (js) => B.invoke('ytWebExec', { js }).then((r) => (r ? r.result : null)),
    },
    emit: ytEmit,
    log,
    watchUrl: ytWatch,
  });
  B.on('ytWeb', (d) => {
    if (d && d.type === 'gone') ytEngine.gone('renderer');
  });
  // Скрытая страница YouTube занимает много памяти — закрываем её, когда она давно не нужна.
  setInterval(() => {
    if (ytEngine.idleFor() > 5 * 60 * 1000) {
      ytEngine.lastUse = Date.now();
      B.invoke('ytWebClose', {}).catch(() => {});
    }
  }, 60 * 1000);
  // В окне проверки ролик играет без звука: главное — что он вообще заиграл.
  const YT_CHECK_JS = `(function(){try{document.querySelectorAll('video').forEach(function(v){v.muted=true;});}catch(e){}return ${PROBE_JS};})()`;
  let ytChecking = null;
  function ytVerify(id) {
    if (ytChecking) return ytChecking;
    const vid = /^[A-Za-z0-9_-]{11}$/.test(String(id || '')) ? String(id) : '';
    ytChecking = (async () => {
      await B.invoke('ytCheckOpen', { url: vid ? ytWatch(vid, 0) : ytBase.replace(/watch\?v=$/, '') });
      log.info(`youtube check: opened${vid ? ` (${vid})` : ''}`);
      const started = Date.now();
      let since = 0;
      let passed = false;
      for (;;) {
        await new Promise((r) => setTimeout(r, 1000));
        const r = await B.invoke('ytCheckProbe', { js: YT_CHECK_JS }).catch(() => null);
        if (!r || !r.open) break;
        if (r.starting) {
          if (Date.now() - started > 20000) break;
          continue;
        }
        const st = parseState(r.result);
        if (st && st.ps && st.ps.status === 'OK') {
          if (!since) since = Date.now();
        } else {
          since = 0;
        }
        if (probeVerdict(st, { since }) === 'ok') {
          passed = true;
          await B.invoke('ytCheckClose', {}).catch(() => {});
          break;
        }
      }
      log.info(`youtube check: ${passed ? 'passed' : 'closed'}`);
      ytEmit('check', { passed });
      return { passed };
    })().finally(() => {
      ytChecking = null;
    });
    return ytChecking;
  }
  async function ytStatus() {
    const r = await B.invoke('ytCookies', {}).catch(() => null);
    const names = String((r && r.names) || '').split(';').filter(Boolean);
    return { signedIn: names.some((n) => ['SAPISID', '__Secure-3PAPISID', 'LOGIN_INFO'].includes(n)), cookies: names.length > 0 };
  }

  const sources = new ExternalSources({
    fetch: B.fetch,
    base: DEV.sourcesBase || '',
    cache: {
      get: (k) => {
        try {
          return localStorage.getItem(lsKey(k));
        } catch {
          return null;
        }
      },
      set: (k, v) => {
        try {
          if (v) localStorage.setItem(lsKey(k), String(v));
          else localStorage.removeItem(lsKey(k));
        } catch {
          /* ignore */
        }
      },
    },
    userAgent: `YandexReMusic/${info.version || '1'} (android)`,
    log,
  });

  async function extCall(method, args) {
    if (!EXT_METHODS.includes(method) || typeof sources[method] !== 'function') {
      return { ok: false, error: { message: `Неизвестный метод: ${method}`, status: 0, code: 'bad-method' } };
    }
    try {
      return { ok: true, data: await sources[method](...(Array.isArray(args) ? args : [])) };
    } catch (e) {
      log.warn(`ext ${method} failed`, { code: e && e.code, status: e && e.status, message: e && e.message });
      return { ok: false, error: { message: localize(String((e && e.message) || e)), status: (e && e.status) || 0, code: (e && e.code) || 'source-error' } };
    }
  }

  // ---------- Скачивание треков ----------

  /*
   * Что качать и какие теги писать, решает downloads-core.js (общий с компьютером), а загрузку,
   * сборку файла и запись в «Музыка/Yandex ReMusic» (MediaStore) делает нативная часть (Downloads.java).
   */
  const dlCore = req('downloads-core');
  const dlActive = new Set();
  const dlCanceled = new Set();
  const dlListeners = [];
  B.on('download', (p) => {
    for (const fn of dlListeners) {
      try {
        fn(p);
      } catch (e) {
        console.error(e);
      }
    }
  });

  /** Картинка обложки целиком (тело ответа приходит в base64). */
  async function fetchBytes(url) {
    const r = await B.invoke('http', { url: String(url), method: 'GET', headers: {}, binary: true });
    const status = (r && r.status) || 0;
    if (status < 200 || status >= 300) throw new dlCore.DownloadError(`ошибка сервера (HTTP ${status})`, 'dl-http');
    return dlCore.fromBase64(r.body64 || '');
  }

  async function dlStart(job) {
    const id = String((job && job.id) || '').slice(0, 64);
    if (!id || dlActive.has(id)) throw new dlCore.DownloadError('нечего скачивать', 'dl-bad-job');
    dlActive.add(id);
    dlCanceled.delete(id);
    const check = () => {
      if (dlCanceled.has(id)) throw new dlCore.DownloadError('скачивание отменено', 'dl-canceled');
    };
    try {
      // Android 7–9: файлы пишутся прямо в папку Music — нужно разрешение на запись в память.
      if ((Number(info.sdk) || 0) < 29) {
        const p = await B.invoke('storagePermission', {});
        if (!p || !p.granted) throw new dlCore.DownloadError('нет разрешения на доступ к памяти телефона — разрешите его, чтобы сохранять музыку', 'dl-permission');
        check();
      }
      const names = dlCore.namesFor(job);
      const found = await B.invoke('downloadFind', { folder: names.folder, base: names.base, exts: dlCore.EXTS });
      if (found && found.uri) return { file: found.uri, name: found.name || '', skipped: true };
      check();
      const plan = await dlCore.planDownload({ api, sources, fetchBytes }, job);
      check();
      const r = await B.invoke('download', {
        id,
        urls: plan.urls,
        ranged: plan.ranged,
        expect: plan.expect,
        folder: plan.folder,
        base: plan.base,
        id3: dlCore.toBase64(plan.id3),
        flac: dlCore.toBase64(plan.flac),
        mp4: dlCore.toBase64(plan.mp4),
        ua: navigator.userAgent,
      });
      log.info('download ok', { via: plan.via, format: r && r.format, size: r && r.size, lossless: plan.lossless });
      return { file: (r && r.uri) || '', name: (r && r.name) || '', size: (r && r.size) || 0, format: (r && r.format) || '', via: plan.via, skipped: false };
    } finally {
      dlActive.delete(id);
      dlCanceled.delete(id);
    }
  }

  async function dlStartSafe(job) {
    try {
      return { ok: true, data: await dlStart(job) };
    } catch (e) {
      const code = (e && e.code) || 'dl-error';
      let message = localize(String((e && e.message) || e || 'неизвестная ошибка'));
      if (/^net::/.test(message)) message = `нет соединения (${message.replace(/^net::/, '')})`;
      if (code !== 'dl-canceled') log.warn('download failed', { code, status: e && e.status, message });
      return { ok: false, error: { message, code, status: (e && e.status) || 0 } };
    }
  }

  // ---------- Офлайн: зашифрованные копии во внутренней памяти (Offline.java) ----------

  const OFF_ID = /^(ym|ext):[\w:.\-]{1,160}$/;

  async function offSave(job) {
    const id = String((job && job.id) || '').slice(0, 64);
    if (!id || dlActive.has(id)) throw new dlCore.DownloadError('нечего сохранять', 'dl-bad-job');
    if (!OFF_ID.test(String((job && job.offId) || ''))) throw new dlCore.DownloadError('нечего сохранять', 'dl-bad-job');
    let track = 'null';
    try {
      track = JSON.stringify(job.track || null);
    } catch {
      track = 'null';
    }
    if (track.length > 64 * 1024) throw new dlCore.DownloadError('слишком большое описание трека', 'dl-bad-job');
    dlActive.add(id);
    dlCanceled.delete(id);
    try {
      const plan = await dlCore.planDownload({ api, sources, fetchBytes }, { ...job, noCover: true });
      if (dlCanceled.has(id)) throw new dlCore.DownloadError('скачивание отменено', 'dl-canceled');
      const r = await B.invoke('download', {
        id,
        urls: plan.urls,
        ranged: plan.ranged,
        expect: plan.expect,
        folder: '',
        base: 'offline',
        id3: dlCore.toBase64(plan.id3),
        flac: dlCore.toBase64(plan.flac),
        mp4: dlCore.toBase64(plan.mp4),
        ua: navigator.userAgent,
        offId: String(job.offId),
        track,
        cover: /^https:\/\//i.test(String(job.cover || '')) ? String(job.cover) : '',
        quality: String(job.quality || ''),
        codec: String(plan.codec || ''),
        bitrate: Number(plan.bitrate) || 0,
        via: String(plan.via || ''),
      });
      log.info('offline: saved', { via: plan.via, format: r && r.format, size: r && r.size, quality: job.quality });
      return r;
    } finally {
      dlActive.delete(id);
      dlCanceled.delete(id);
    }
  }

  /** Как ipc-обёртки на компьютере: { ok, data } или { ok: false, error }. */
  const offWrap = (fn) => async (...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      const code = (e && e.code) || 'dl-error';
      let message = localize(String((e && e.message) || e || 'неизвестная ошибка'));
      if (/^net::/.test(message)) message = `нет соединения (${message.replace(/^net::/, '')})`;
      if (code !== 'dl-canceled') log.warn('offline failed', { code, message });
      return { ok: false, error: { message, code, status: (e && e.status) || 0 } };
    }
  };

  async function dlCancel(id) {
    const key = String(id || '');
    if (!dlActive.has(key)) return false;
    dlCanceled.add(key);
    await B.invoke('downloadCancel', { id: key }).catch(() => null);
    return true;
  }

  // ---------- Вызовы API ----------

  async function call(method, args) {
    if (!PUBLIC_METHODS.includes(method) || typeof api[method] !== 'function') {
      return { ok: false, error: { message: `Неизвестный метод: ${method}`, status: 0, code: 'bad-method' } };
    }
    try {
      return { ok: true, data: await api[method](...(Array.isArray(args) ? args : [])) };
    } catch (e) {
      if (!e || e.status !== 404) log.warn(`api ${method} failed`, { status: e && e.status, code: e && e.code, message: e && e.message });
      return { ok: false, error: ser(e) };
    }
  }

  window.addEventListener('error', (e) => log.error('renderer: error', `${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => log.warn('renderer: unhandled rejection', String((e.reason && (e.reason.stack || e.reason.message)) || e.reason)));

  log.info(`start ${APP_NAME} ${info.version || ''}`, { android: info.release, sdk: info.sdk, webview: info.webview, device, net: netConfig().mode });

  window.yrm = {
    platform: 'android',
    call: (method, ...args) => call(String(method), args),
    ext: (method, ...args) => extCall(String(method), args),
    // Язык интерфейса: язык ответов API и нативные надписи (уведомление, окна входа и проверки YouTube).
    setLang: async (l) => {
      const v = ['ru', 'en', 'pl', 'uk'].includes(l) ? l : 'ru';
      api.lang = HTTP_LANG[v];
      await B.invoke('setLang', { lang: v }).catch(() => null);
      return v;
    },
    auth: {
      status: authStatus,
      loginWindow,
      deviceStart: wrap(async () => {
        log.info('device flow: start');
        const r = await api.deviceCode(deviceId(), `${APP_NAME} · ${device}`);
        return {
          deviceCode: r.device_code,
          userCode: r.user_code,
          verificationUrl: r.verification_url || 'https://ya.ru/device',
          interval: Number(r.interval) || 5,
          expiresIn: Number(r.expires_in) || 300,
        };
      }),
      devicePoll: wrap(async (deviceCode) => {
        const r = await api.deviceToken(String(deviceCode || ''));
        if (r.status === 'error') log.warn('device flow: error', r);
        if (r.status !== 'ok') return r;
        return { status: 'ok', account: await applyToken(r.token, 'device') };
      }),
      setToken: wrap(async (token) => ({ account: await applyToken(normalizeToken(token), 'manual') })),
      logout: wrap(async () => {
        log.info('logout');
        B.tokenClear();
        api.setToken(null);
        await B.invoke('clearAuthSession', {}).catch(() => {});
        return true;
      }),
    },
    net: {
      getConfig: async () => netConfig(),
      setConfig: wrap((cfg) => saveNetConfig({
        mode: String((cfg && cfg.mode) || 'system'),
        proxy: String((cfg && cfg.proxy) || ''),
        secureDns: !(cfg && cfg.secureDns === false),
      })),
      getProxy: async () => {
        const c = netConfig();
        return c.mode === 'custom' ? c.proxy : '';
      },
      setProxy: wrap(async (rules) => {
        const value = String(rules || '').trim();
        const cfg = await saveNetConfig({ ...netConfig(), mode: value ? 'custom' : 'system', proxy: value });
        return cfg.mode === 'custom' ? cfg.proxy : '';
      }),
      diagnostics: wrap(() => diagnostics()),
    },
    youtube: {
      status: wrap(() => ytStatus()),
      verify: wrap((id) => ytVerify(id)),
      logout: wrap(async () => {
        ytEngine.stop();
        await B.invoke('ytWebClose', {}).catch(() => {});
        await B.invoke('ytLogout', {});
        return ytStatus();
      }),
      cmd: wrap((cmd, ...args) => ytEngine.command(String(cmd), args.slice(0, 3))),
      onEvent: (cb) => {
        if (typeof cb !== 'function') return () => {};
        ytListeners.push(cb);
        return () => {
          const i = ytListeners.indexOf(cb);
          if (i >= 0) ytListeners.splice(i, 1);
        };
      },
    },
    off: {
      list: offWrap(() => B.invoke('offlineList', {})),
      save: offWrap(offSave),
      remove: offWrap(async (ids) => {
        const r = await B.invoke('offlineRemove', { ids: [].concat(ids || []).map(String) });
        return (r && r.removed) || 0;
      }),
      clear: offWrap(async () => {
        await B.invoke('offlineClear', {});
        return true;
      }),
    },
    dl: {
      start: dlStartSafe,
      cancel: dlCancel,
      onProgress: (fn) => {
        if (typeof fn === 'function') dlListeners.push(fn);
      },
      getDir: async () => ({ dir: 'Музыка/Yandex ReMusic', custom: false }),
      /** Открыть скачанный трек в другом приложении (плеер, файловый менеджер). */
      open: async (uri) => {
        const r = await B.invoke('downloadOpen', { uri: String(uri || '') }).catch(() => null);
        return !!(r && r.ok);
      },
    },
    // «Шаг в бит» (stepbeat.js): датчик шагов телефона вместо devicemotion — считает и в кармане с выключенным экраном.
    steps: {
      permission: () => B.invoke('activityPermission', {}).then((r) => !!(r && r.granted)).catch(() => false),
      start: () => B.stepsStart(),
      stop: () => B.stepsStop(),
      cadence: () => B.stepsCadence(),
    },
    openExternal: async (url) => {
      if (/^https?:\/\//i.test(String(url))) B.openExternal(String(url));
      return true;
    },
    copyText: async (text) => {
      B.copyText(String(text || ''));
      return true;
    },
    appInfo: async () => ({
      version: info.version || '',
      platform: 'android',
      android: info.release || '',
      sdk: info.sdk || 0,
      webview: info.webview || '',
      device,
      arch: info.abi || '',
      tokenEncrypted: info.keystore !== false,
    }),
    openLogs: async () => {
      B.shareLog();
      return '';
    },
    reportError: async (where, message) => {
      log.error(`renderer: ${String(where || '').slice(0, 80)}`, String(message || '').slice(0, 1000));
      return true;
    },
  };
})();
