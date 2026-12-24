'use strict';

const { app, BrowserWindow, ipcMain, shell, session, net, nativeTheme, nativeImage, Menu, clipboard, screen, dialog } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { YandexMusicApi, ApiError, PUBLIC_METHODS } = require('./yandex-api');
const { hostOf } = require('./net-errors');
const { serializeError, errInfo, invalidToken, loadAccount: loadAccountWith, normalizeToken, NET_MODES, normalizeNetConfig } = require('./shared');
const { createDiagnostics } = require('./diagnostics');
const store = require('./store');
const log = require('./log');
const i18n = require('./i18n');
const { openLoginWindow, focusLoginWindow, clearAuthSession, AUTH_PARTITION } = require('./auth-window');
const { createYandexReview } = require('./yandex-review');
const { createSmartPause } = require('./smart-pause');
const { createOcr } = require('./ocr');
const { createServices } = require('./services');
const { createFloatOverlay } = require('./overlay');
const { ExternalSources, METHODS: EXT_METHODS } = require('./sources');
const { createSpotify, SPOTIFY_PARTITION } = require('./spotify');
const { createYouTube } = require('./youtube');
const { createDiscordRpc } = require('./discord-rpc');
const { createDownloads } = require('./downloads');
const { createOffline, registerScheme: registerOfflineScheme } = require('./offline');
const { createKaraoke, registerScheme: registerKaraokeScheme } = require('./karaoke');

// Wayland не разрешает окнам выбирать место на экране и быть поверх других — из-за
// этого летающий текст вставал по центру и перекрывался. На Wayland-сессии работаем
// через XWayland (X11-бэкенд): там всё это работает. Отключить — YRM_X11=0.
if (process.platform === 'linux' && process.env.YRM_X11 !== '0' &&
    (process.env.XDG_SESSION_TYPE === 'wayland' || process.env.WAYLAND_DISPLAY)) {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
}

// Переменные окружения для разработки и автотестов. В собранной версии игнорируются,
// чтобы токен нельзя было перенаправить на чужой сервер.
const DEV = app.isPackaged ? {} : process.env;
// Данные (настройки, токен, офлайн, журнал) остаются в папке прежнего названия «Yandex ReMusic»:
// после переименования в ReMusic у пользователей не должны слететь вход и настройки.
if (DEV.YRM_USER_DATA) app.setPath('userData', DEV.YRM_USER_DATA);
else app.setPath('userData', path.join(app.getPath('appData'), 'Yandex ReMusic'));
const envList = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
const ENV = {
  apiBase: DEV.YRM_API_BASE || undefined,
  oauthBase: DEV.YRM_OAUTH_BASE || undefined,
  loginInfoUrl: DEV.YRM_LOGIN_INFO_URL || undefined,
  apiFallbacks: envList(DEV.YRM_API_FALLBACKS),
  oauthFallbacks: envList(DEV.YRM_OAUTH_FALLBACKS),
  netProbeUrls: envList(DEV.YRM_NET_PROBE_URLS),
  insecureTls: DEV.YRM_INSECURE_TLS === '1',
};
if (ENV.insecureTls) app.commandLine.appendSwitch('ignore-certificate-errors');
// yrmo:// — выдача сохранённых офлайн-треков (регистрируется до готовности приложения).
registerOfflineScheme();
// yrmk:// — инструментал и вокал для минусовки.
registerKaraokeScheme();

const APP_NAME = 'ReMusic';
// Тот же идентификатор прописывает ярлыкам установщик — иначе Windows покажет
// на панели задач отдельную кнопку для запущенного окна.
const APP_USER_MODEL_ID = 'YRM.YandexReMusic';
if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);
nativeTheme.themeSource = 'dark';

const ROOT = path.join(__dirname, '..', '..');
const api = new YandexMusicApi({
  fetch: (url, init) => net.fetch(url, init),
  apiBase: ENV.apiBase,
  oauthBase: ENV.oauthBase,
  loginInfoUrl: ENV.loginInfoUrl,
  apiFallbacks: ENV.apiFallbacks,
  oauthFallbacks: ENV.oauthFallbacks,
  userAgent: `YandexReMusic/${app.getVersion()} (${process.platform})`,
  onFallback: ({ kind, from, to, reason }) => log.warn(`fallback ${kind}: ${hostOf(from)} → ${hostOf(to)}${reason ? ` (${reason})` : ''}`),
});
// Язык интерфейса (выбирают в окне «Язык»): заголовки окон и язык ответов API.
i18n.setLang(store.get('lang', 'ru'));
api.lang = i18n.httpLang();
i18n.onChange(() => {
  api.lang = i18n.httpLang();
});

const loadAccount = () => loadAccountWith(api, log);

// «Подмена треков» и тексты без Яндекса: SoundCloud, Spotify, YouTube, LRCLIB, NetEase.
// YRM_SOURCES_BASE — мок-сервер автотестов.
const sources = new ExternalSources({
  fetch: (url, init) => net.fetch(url, init),
  base: DEV.YRM_SOURCES_BASE || '',
  cache: { get: (k) => store.get(`ext.${k}`, null), set: (k, v) => store.set(`ext.${k}`, v || null) },
  userAgent: `YandexReMusic/${app.getVersion()} (desktop; ${process.platform})`,
  log,
});

let mainWindow = null;
// Скачивание треков в папку «Музыка/ReMusic» (у старых пользователей — «Музыка/Yandex ReMusic»).
const downloads = createDownloads({ api, sources, store, log, getMain: () => mainWindow });
// Офлайн-режим: зашифрованные треки внутри приложения.
const offline = createOffline({ store, log, getMain: () => mainWindow, downloads });
// Минусовка: модель MDX-Net и отдельный процесс разделения (src/main/karaoke.js).
const karaoke = createKaraoke({ downloads, log, getMain: () => mainWindow });
const floatOverlay = createFloatOverlay({ getMain: () => mainWindow, log });
// Spotify: вход в аккаунт и скрытый плеер для полных треков (нужна сборка Electron с Widevine).
const spotify = createSpotify({ getMain: () => mainWindow, log });
// YouTube: окно проверки «Я не робот» и скрытый плеер страницы ролика (когда YouTube не отдаёт звук напрямую).
const youtube = createYouTube({ getMain: () => mainWindow, log, watchBase: sources.ep.ytWatch });
const discordRpc = createDiscordRpc({ log });
let loginInProgress = false;

async function applyToken(token, source) {
  const clean = String(token || '').trim();
  if (!clean) throw new ApiError('Пустой токен.', { code: 'empty-token' });
  const prev = api.token;
  const prevUid = api.uid;
  api.setToken(clean);
  api.uid = null;
  log.info(`login: token received (${source})`);
  try {
    const account = await loadAccount();
    store.setToken(clean);
    log.info(`login ok (${source})`);
    return account;
  } catch (e) {
    api.setToken(prev);
    api.uid = prev ? prevUid : null;
    log.error(`login failed (${source})`, errInfo(e));
    if (e && e.status === 401) throw invalidToken();
    throw e;
  }
}

// ---------- Сеть: прокси и защищённый DNS ----------

/**
 * PAC-скрипт «прокси только для Яндекса»: запросы к доменам Яндекса идут через прокси,
 * всё остальное (SoundCloud, YouTube, Spotify и т.д.) — напрямую. Прокси может быть цепочкой.
 */
function yandexOnlyPac(proxy) {
  // В PAC-скрипте «PROXY host:port» — без схемы http(s)://, иначе Chromium отбрасывает запись.
  const chain = String(proxy || '').split(';').map((p) => {
    const v = p.trim().replace(/^(https?|socks4a?|socks5):\/\//i, '');
    return /^socks/i.test(p.trim()) ? `SOCKS5 ${v}` : `PROXY ${v}`;
  }).join('; ');
  return [
    'function FindProxyForURL(url, host) {',
    '  if (/(^|\\.)yandex\\.(net|ru|com|kz|by|uz)$/i.test(host)) return `' + chain + '; DIRECT`;',
    '  return "DIRECT";',
    '}',
  ].join('\n');
}

/** Локальный сервер для PAC: Chromium берёт PAC-скрипт только по http(s), data:-URL не понимает. */
let pacServer = null;
let pacCounter = 0;
function pacUrl(body) {
  // URL каждый раз новый: Chromium перечитывает PAC только при смене URL.
  if (pacServer) {
    pacServer.body = body;
    return Promise.resolve(`${pacServer.url}?v=${++pacCounter}`);
  }
  return new Promise((resolve, reject) => {
    if (pacServer) {
      pacServer.body = body;
      return resolve(pacServer.url);
    }
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/x-ns-proxy-autoconfig', 'Cache-Control': 'no-store' });
      res.end((pacServer && pacServer.body) || body);
    });
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      pacServer = srv;
      pacServer.body = body;
      pacServer.url = `http://127.0.0.1:${srv.address().port}/yandex.pac`;
      log.info('pac server up', pacServer.url);
      resolve(pacServer.url);
    });
  });
}
function stopPacServer() {
  if (!pacServer) return;
  const srv = pacServer;
  pacServer = null;
  try {
    srv.close();
  } catch {
    /* ignore */
  }
}

/** DNS-over-HTTPS: серверы заданы IP-адресами, чтобы их не нужно было искать через DNS провайдера. */
const DOH_SERVERS = ['https://1.1.1.1/dns-query', 'https://8.8.8.8/dns-query', 'https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query'];

/** Настройки сети: { mode: system | direct | custom, proxy, secureDns }. */
function netConfig() {
  const saved = store.get('network');
  const c = saved && typeof saved === 'object' ? saved : {};
  const proxy = String(c.proxy !== undefined ? c.proxy : store.get('proxy', '') || '').trim();
  let mode = NET_MODES.includes(c.mode) ? c.mode : proxy ? 'custom' : 'system';
  if (mode === 'custom' && !proxy) mode = 'system';
  return { mode, proxy, secureDns: c.secureDns !== false, yandexOnly: !!(c.yandexOnly && mode === 'custom' && proxy) };
}

async function applyNetwork(cfg) {
  // «Только Яндекс»: через прокси идут лишь запросы к Яндексу (PAC-скрипт), всё остальное — напрямую.
  let proxyConfig;
  if (cfg.mode === 'custom' && cfg.proxy) {
    if (cfg.yandexOnly) proxyConfig = { pacScript: await pacUrl(yandexOnlyPac(cfg.proxy)) };
    else {
      stopPacServer();
      proxyConfig = { proxyRules: cfg.proxy, proxyBypassRules: '<local>' };
    }
  } else {
    stopPacServer();
    proxyConfig = { mode: cfg.mode === 'direct' ? 'direct' : 'system' };
  }
  const sessions = [AUTH_PARTITION, SPOTIFY_PARTITION].reduce((list, p) => list.concat(session.fromPartition(p)), [session.defaultSession]);
  // Закрываем старые соединения ДО смены прокси: иначе рвётся и только что начавшаяся загрузка PAC-скрипта.
  for (const s of sessions) {
    if (typeof s.closeAllConnections === 'function') await s.closeAllConnections().catch(() => {});
  }
  for (const s of sessions) await s.setProxy(proxyConfig);
  try {
    app.configureHostResolver(cfg.secureDns
      ? { secureDnsMode: 'automatic', secureDnsServers: DOH_SERVERS }
      : { secureDnsMode: 'off' });
  } catch (e) {
    log.warn('configureHostResolver failed', String((e && e.message) || e));
  }
}

async function saveNetConfig(input) {
  const cfg = normalizeNetConfig(input);
  await applyNetwork(cfg);
  store.set('network', cfg);
  store.set('proxy', undefined);
  log.info('network settings changed', { mode: cfg.mode, proxy: !!cfg.proxy, secureDns: cfg.secureDns });
  return cfg;
}

// ---------- Диагностика соединения ----------

const diag = createDiagnostics({
  api,
  netConfig,
  resolveHost: (host) => session.defaultSession.resolveHost(host, { cacheUsage: 'disallowed' }).then((r) => ((r && r.endpoints) || []).map((x) => x.address)),
  resolveProxy: (url) => session.defaultSession.resolveProxy(url),
  probeUrls: ENV.netProbeUrls,
  appLine: `${APP_NAME} ${app.getVersion()} · Electron ${process.versions.electron} · ${process.platform} ${process.arch}`,
  osLine: `${os.type()} ${os.release()}`,
  log,
});

/**
 * Хранилища Яндекса не отдают CORS-заголовки. Эквалайзеру и пульсации фона (Web Audio)
 * нужно CORS-разрешённое аудио, а определению цвета обложки (canvas) — такие же картинки,
 * поэтому добавляем заголовок к ответам с аудио и изображениями.
 */
function setupMediaCors(ses) {
  ses.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType !== 'media' && details.resourceType !== 'image') {
      callback({});
      return;
    }
    const headers = {};
    for (const [k, v] of Object.entries(details.responseHeaders || {})) {
      if (!k.toLowerCase().startsWith('access-control-allow-')) headers[k] = v;
    }
    headers['Access-Control-Allow-Origin'] = ['*'];
    callback({ responseHeaders: headers });
  });
}

function validBounds(b) {
  if (!b || typeof b.width !== 'number' || typeof b.height !== 'number') return { width: 1320, height: 860 };
  if (typeof b.x !== 'number' || typeof b.y !== 'number') return { width: b.width, height: b.height };
  const visible = screen.getAllDisplays().some(({ workArea: a }) =>
    b.x < a.x + a.width - 60 && b.x + b.width > a.x + 60 && b.y < a.y + a.height - 60 && b.y + b.height > a.y + 20);
  return visible ? b : { width: b.width, height: b.height };
}

function appIcon() {
  try {
    const img = nativeImage.createFromBuffer(fs.readFileSync(path.join(ROOT, 'build', 'icon.png')));
    return img.isEmpty() ? undefined : img;
  } catch {
    return undefined;
  }
}

function createWindow() {
  const bounds = validBounds(store.get('windowBounds'));
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: APP_NAME,
    backgroundColor: '#191919',
    autoHideMenuBar: true,
    icon: appIcon(),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  if (store.get('windowMaximized')) mainWindow.maximize();

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow && mainWindow.show());

  let saveTimer = null;
  const saveBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    store.set('windowMaximized', mainWindow.isMaximized());
    if (!mainWindow.isMaximized() && !mainWindow.isMinimized() && !mainWindow.isFullScreen()) {
      store.set('windowBounds', mainWindow.getBounds());
    }
  };
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveBounds, 600);
  };
  // Chromium может оставить visibilityState=visible после сворачивания (Linux,
  // вспомогательные окна). Отдельный сигнал только для эффектов главного окна.
  const visibility = () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:window-visible', mainWindow.isVisible() && !mainWindow.isMinimized());
  };
  for (const ev of ['minimize', 'restore', 'show', 'hide']) mainWindow.on(ev, visibility);
  mainWindow.webContents.on('did-finish-load', visibility);
  mainWindow.on('resize', scheduleSave);
  mainWindow.on('move', scheduleSave);
  // «Летающий текст» поднимается над плеером, пока окно приложения в фокусе и закрывает угол экрана.
  for (const ev of ['focus', 'blur', 'move', 'resize', 'minimize', 'restore', 'maximize', 'unmaximize', 'show', 'hide', 'enter-full-screen', 'leave-full-screen']) {
    mainWindow.on(ev, () => floatOverlay.reposition());
  }
  mainWindow.on('close', () => {
    clearTimeout(saveTimer);
    saveBounds();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    floatOverlay.destroy();
    // На Linux/macOS закрываем приложение вместе с главным окном (в Wayland
    // некоторые вспомогательные окна могут не даёт событию window-all-closed сработать).
    if (process.platform !== 'darwin') app.quit();
  });

  const wc = mainWindow.webContents;
  wc.on('render-process-gone', () => floatOverlay.hide());
  wc.on('did-start-loading', () => floatOverlay.hide());
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    const target = (e && e.url) || url || '';
    if (!target.startsWith('file:')) {
      e.preventDefault();
      if (/^https?:\/\//i.test(target)) shell.openExternal(target);
    }
  });
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const key = String(input.key || '').toLowerCase();
    if (key === 'f12' || ((input.control || input.meta) && input.shift && key === 'i')) {
      wc.toggleDevTools();
      e.preventDefault();
    }
    if ((input.control || input.meta) && key === 'r' && !input.shift) e.preventDefault();
  });
}

function setupMenu() {
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  } else {
    Menu.setApplicationMenu(null);
  }
}

// Итоги года Яндекса (создаются в setupIpc ниже) — нужны и обработчику выхода.
let yandexReviewRef = null;

function wrap(fn) {
  return async (...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      return { ok: false, error: serializeError(e) };
    }
  };
}

function setupIpc() {
  ipcMain.handle('auth:status', async () => {
    const token = store.getToken();
    if (!token) return { loggedIn: false };
    api.setToken(token);
    try {
      return { loggedIn: true, account: await loadAccount() };
    } catch (e) {
      if (e.status === 401 || e.code === 'invalid-token' || e.code === 'session-expired') {
        log.warn('saved token rejected — logging out');
        store.setToken(null);
        api.setToken(null);
        return { loggedIn: false, expired: true };
      }
      return { loggedIn: true, account: null, error: serializeError(e) };
    }
  });

  ipcMain.handle('auth:login-window', async () => {
    if (loginInProgress) {
      focusLoginWindow();
      return { ok: false, error: { message: 'Окно входа уже открыто.' } };
    }
    loginInProgress = true;
    try {
      log.info('login window: open');
      const r = await openLoginWindow({
        parent: mainWindow,
        authorizeUrls: api.authorizeUrls(),
        onAuthorizePage: (url) => api.rememberAuthorizeUrl(url),
        log,
      });
      if (!r.ok) {
        log.info(`login window: closed without token${r.error ? ` (${r.error})` : ''}`);
        if (r.error) {
          return {
            ok: false,
            error: {
              message: r.error,
              status: 0,
              code: r.code === 'load-failed' ? 'network' : r.code || 'oauth',
              hint: r.hint || '',
              netCode: r.netCode || '',
              netKind: r.netKind || '',
              host: r.host || '',
            },
          };
        }
        return { ok: false, cancelled: true };
      }
      return { ok: true, data: { account: await applyToken(r.token, 'window') } };
    } catch (e) {
      return { ok: false, error: serializeError(e) };
    } finally {
      loginInProgress = false;
    }
  });

  ipcMain.handle('auth:device-start', wrap(async () => {
    let deviceId = store.get('deviceId');
    if (!deviceId) {
      deviceId = crypto.randomBytes(8).toString('hex');
      store.set('deviceId', deviceId);
    }
    log.info('device flow: start');
    const r = await api.deviceCode(deviceId, `${APP_NAME} · ${os.hostname()}`);
    return {
      deviceCode: r.device_code,
      userCode: r.user_code,
      verificationUrl: r.verification_url || 'https://ya.ru/device',
      interval: Number(r.interval) || 5,
      expiresIn: Number(r.expires_in) || 300,
    };
  }));

  ipcMain.handle('auth:device-poll', wrap(async (_e, deviceCode) => {
    const r = await api.deviceToken(String(deviceCode || ''));
    if (r.status === 'error') log.warn('device flow: error', r);
    if (r.status !== 'ok') return r;
    return { status: 'ok', account: await applyToken(r.token, 'device') };
  }));

  ipcMain.handle('auth:set-token', wrap(async (_e, token) => ({ account: await applyToken(normalizeToken(token), 'manual') })));

  ipcMain.handle('auth:logout', wrap(async () => {
    log.info('logout');
    store.setToken(null);
    api.setToken(null);
    if (yandexReviewRef) yandexReviewRef.forget();
    else store.setSecret('yandexXToken', null);
    await clearAuthSession();
    return true;
  }));

  ipcMain.handle('api:call', async (_e, method, args) => {
    if (!PUBLIC_METHODS.includes(method) || typeof api[method] !== 'function') {
      return { ok: false, error: { message: `Неизвестный метод: ${method}`, status: 0, code: 'bad-method' } };
    }
    try {
      return { ok: true, data: await api[method](...(Array.isArray(args) ? args : [])) };
    } catch (e) {
      if (!e || e.status !== 404) log.warn(`api ${method} failed`, { status: e && e.status, code: e && e.code, message: e && e.message });
      return { ok: false, error: serializeError(e) };
    }
  });

  ipcMain.handle('ext:call', async (_e, method, args) => {
    if (!EXT_METHODS.includes(method) || typeof sources[method] !== 'function') {
      return { ok: false, error: { message: `Неизвестный метод: ${method}`, status: 0, code: 'bad-method' } };
    }
    try {
      return { ok: true, data: await sources[method](...(Array.isArray(args) ? args : [])) };
    } catch (e) {
      log.warn(`ext ${method} failed`, { code: e && e.code, status: e && e.status, message: e && e.message });
      return { ok: false, error: { message: String((e && e.message) || e), status: (e && e.status) || 0, code: (e && e.code) || 'source-error' } };
    }
  });

  spotify.setupIpc();
  youtube.setupIpc();
  discordRpc.setupIpc();
  downloads.setupIpc();
  offline.setupIpc();
  karaoke.setupIpc();

  ipcMain.handle('net:get-config', () => netConfig());
  ipcMain.handle('net:set-config', wrap((_e, cfg) => saveNetConfig(cfg)));
  // Старый интерфейс «только прокси»: пустая строка — системные настройки.
  ipcMain.handle('net:get-proxy', () => {
    const c = netConfig();
    return c.mode === 'custom' ? c.proxy : '';
  });
  ipcMain.handle('net:set-proxy', wrap(async (_e, rules) => {
    const value = String(rules || '').trim();
    const cfg = await saveNetConfig({ ...netConfig(), mode: value ? 'custom' : 'system', proxy: value });
    return cfg.mode === 'custom' ? cfg.proxy : '';
  }));
  ipcMain.handle('net:diagnostics', wrap(() => diag.diagnostics()));
  ipcMain.handle('app:open-logs', () => {
    try {
      fs.mkdirSync(log.dir(), { recursive: true });
      if (fs.existsSync(log.file())) shell.showItemInFolder(log.file());
      else shell.openPath(log.dir());
    } catch {
      /* ignore */
    }
    return log.file();
  });
  ipcMain.handle('app:set-lang', (_e, l) => {
    const v = i18n.setLang(String(l || ''));
    if (store.get('lang', 'ru') !== v) store.set('lang', v);
    return v;
  });
  ipcMain.handle('app:report-error', (_e, where, message) => {
    log.error(`renderer: ${String(where || '').slice(0, 80)}`, String(message || '').slice(0, 1000));
    return true;
  });

  const fromMain = (e) => !!(mainWindow && !mainWindow.isDestroyed() && e.sender === mainWindow.webContents);
  ipcMain.on('overlay:update', (e, st) => {
    if (fromMain(e)) floatOverlay.update(st);
  });
  ipcMain.on('overlay:sync', (e, s) => {
    if (fromMain(e)) floatOverlay.sync(s);
  });
  ipcMain.handle('overlay:displays', (e) => (fromMain(e) ? floatOverlay.displays() : []));
  ipcMain.handle('shell:open', (_e, url) => {
    if (/^https?:\/\//i.test(String(url))) shell.openExternal(String(url));
    return true;
  });
  ipcMain.handle('clipboard:write', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });
  ipcMain.handle('clipboard:read', () => clipboard.readText() || '');
  // Картинки из интерфейса («Итоги года», подарок-плейлист): сохранить PNG через диалог или скопировать.
  const pngFromDataUrl = (dataUrl) => {
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m || m[1].length > 40 * 1024 * 1024) return null;
    return Buffer.from(m[1], 'base64');
  };
  ipcMain.handle('app:save-image', async (e, dataUrl, name) => {
    if (!fromMain(e)) return { ok: false };
    const buf = pngFromDataUrl(dataUrl);
    if (!buf) return { ok: false, error: 'bad-image' };
    const safe = String(name || 'ReMusic').replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim().slice(0, 80) || 'ReMusic';
    let base = '';
    try {
      base = app.getPath('pictures');
    } catch {
      base = app.getPath('home');
    }
    const r = await dialog.showSaveDialog(mainWindow, {
      title: i18n.t('Сохранить картинку'),
      defaultPath: path.join(base, safe.endsWith('.png') ? safe : `${safe}.png`),
      filters: [{ name: 'PNG', extensions: ['png'] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    await fs.promises.writeFile(r.filePath, buf);
    return { ok: true, path: r.filePath };
  });
  // Официальные итоги года Яндекс Музыки во встроенном окне (сессия окна входа).
  const yandexReview = createYandexReview({ getMain: () => mainWindow, log, partition: AUTH_PARTITION, store, deviceName: `${APP_NAME} · ${os.hostname()}` });
  yandexReviewRef = yandexReview;
  const cleanBounds = (b) => (b && typeof b === 'object' ? { x: Number(b.x) || 0, y: Number(b.y) || 0, width: Number(b.width) || 0, height: Number(b.height) || 0 } : null);
  ipcMain.handle('yandex:open-review', wrap((e, year, bounds) => {
    if (!fromMain(e)) throw new Error('forbidden');
    return yandexReview.open(Number(year) || new Date().getFullYear(), cleanBounds(bounds));
  }));
  ipcMain.handle('yandex:review-prepare', wrap((e) => {
    if (!fromMain(e)) throw new Error('forbidden');
    return yandexReview.prepare();
  }));
  ipcMain.handle('yandex:review-code-start', wrap((e) => {
    if (!fromMain(e)) throw new Error('forbidden');
    return yandexReview.codeStart();
  }));
  ipcMain.handle('yandex:review-code-poll', wrap((e, code) => {
    if (!fromMain(e)) throw new Error('forbidden');
    return yandexReview.codePoll(String(code || ''));
  }));
  ipcMain.on('yandex:review-bounds', (e, bounds) => {
    if (fromMain(e)) yandexReview.setBounds(cleanBounds(bounds));
  });
  ipcMain.handle('yandex:review-close', (e) => (fromMain(e) ? yandexReview.close() : false));
  ipcMain.handle('yandex:review-reload', (e) => (fromMain(e) ? yandexReview.reload() : false));
  ipcMain.handle('yandex:review-back', (e) => (fromMain(e) ? yandexReview.back() : false));
  // «Умная пауза»: уровень звука других приложений (src/main/smart-pause.js).
  const smartPause = createSmartPause({ getMain: () => mainWindow, log });
  ipcMain.handle('smart-pause:set', (e, on) => {
    if (!fromMain(e)) return smartPause.status();
    return on ? smartPause.start() : smartPause.stop();
  });
  ipcMain.handle('smart-pause:status', () => smartPause.status());
  // Spotify, SoundCloud, Apple Music как основные сервисы: вход и медиатека (src/main/services.js).
  const services = createServices({ getMain: () => mainWindow, log, sources });
  ipcMain.handle('services:status', wrap(() => services.status()));
  ipcMain.handle('services:connect', wrap((e, name) => {
    if (!fromMain(e)) throw new Error('forbidden');
    return services.connect(String(name || ''));
  }));
  ipcMain.handle('services:disconnect', wrap((e, name) => services.disconnect(String(name || ''))));
  ipcMain.handle('services:library', wrap((e, name, what, id) => services.library(String(name || ''), String(what || ''), id === undefined ? undefined : String(id))));
  // Плейлист со скриншота: распознать текст картинки (src/main/ocr.js).
  const ocr = createOcr({ log });
  ipcMain.handle('ocr:image', wrap(async (e, dataUrl) => {
    if (!fromMain(e)) throw new Error('forbidden');
    return ocr.recognize(dataUrl);
  }));
  ipcMain.handle('clipboard:write-image', (e, dataUrl) => {
    if (!fromMain(e)) return false;
    const buf = pngFromDataUrl(dataUrl);
    if (!buf) return false;
    clipboard.writeImage(nativeImage.createFromBuffer(buf));
    return true;
  });

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    platform: process.platform,
    arch: process.arch,
    userData: app.getPath('userData'),
    logFile: log.file(),
    tokenEncrypted: store.isTokenEncrypted(),
    widevine: !!require('electron').components,
  }));
}

// Ссылки remusic://join/КОД — «Слушать вместе» (кнопка в Discord и приглашения): открывают комнату.
const JOIN_RE = /^remusic:\/\/join\/([A-Z0-9]{4,12})/i;
let pendingJoin = '';
const joinFromArgs = (argv) => {
  const a = (argv || []).find((x) => JOIN_RE.test(String(x)));
  return a ? String(a).match(JOIN_RE)[1].toUpperCase() : '';
};
function deliverJoin(code) {
  if (!code) return;
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) mainWindow.webContents.send('together:join', code);
  else pendingJoin = code;
}
try {
  if (process.defaultApp && process.argv.length >= 2) app.setAsDefaultProtocolClient('remusic', process.execPath, [path.resolve(process.argv[1])]);
  else app.setAsDefaultProtocolClient('remusic');
} catch {
  /* не удалось зарегистрировать ссылки — приглашения откроются только вводом кода */
}
pendingJoin = joinFromArgs(process.argv);
app.on('open-url', (e, url) => {
  e.preventDefault();
  const m = String(url).match(JOIN_RE);
  if (m) deliverJoin(m[1].toUpperCase());
});
ipcMain.handle('together:pending', () => {
  const c = pendingJoin;
  pendingJoin = '';
  return c;
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    deliverJoin(joinFromArgs(argv));
  });

  app.whenReady().then(async () => {
    const cfg = netConfig();
    log.info(`start ${APP_NAME} ${app.getVersion()}`, { electron: process.versions.electron, platform: process.platform, arch: process.arch, os: `${os.type()} ${os.release()}`, packaged: app.isPackaged, net: cfg.mode, proxy: !!cfg.proxy, secureDns: cfg.secureDns });
    setupMenu();
    setupMediaCors(session.defaultSession);
    setupIpc();
    offline.setupProtocol();
    karaoke.setupProtocol();
    downloads.cleanup();
    await applyNetwork(cfg).catch((e) => log.warn('network settings not applied', String((e && e.message) || e)));
    // Chromium лениво подхватывает PAC-скрипт и может не загрузить его после первого setProxy на старте.
    // Повторное применение через 2с (PAC-URL каждый раз новый) форсирует загрузку скрипта.
    setTimeout(() => {
      applyNetwork(netConfig()).catch(() => {});
    }, 2000);
    createWindow();
    // Сборка с Widevine (castlabs): модуль DRM скачивается в фоне при первом запуске.
    spotify.whenDrm().catch(() => {});
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    downloads.abortAll();
    offline.flush();
    karaoke.dispose();
    floatOverlay.destroy();
    spotify.destroy();
    youtube.destroy();
    stopPacServer();
    // Скрытые вспомогательные окна (Spotify, YouTube, летающий текст) могут держать
    // приложение в фоне после закрытия — закрываем всё принудительно.
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (!w.isDestroyed()) w.destroy();
      } catch {
        /* уже закрыто */
      }
    }
  });

  // Страховка: если после очистки что-то зависло (ждёт сеть и т.п.) — выходим принудительно.
  app.on('will-quit', () => {
    const force = setTimeout(() => app.exit(0), 1500);
    if (typeof force.unref === 'function') force.unref();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
