'use strict';

/*
 * Spotify на компьютере: вход в аккаунт и встроенный плеер для полных треков.
 *  - Вход — окно accounts.spotify.com в отдельном разделе persist:spotify; признак входа — cookie sp_dc.
 *  - Плеер — скрытое окно (spotify/host.html) с официальным iFrame API Spotify. Полные треки защищены
 *    DRM (Widevine): нужна сборка Electron с Widevine от castlabs (её скачивает установщик). Без входа,
 *    без подписки или без Widevine Spotify даёт только 30-секундный фрагмент — тогда звук берётся
 *    с SoundCloud (это решает replace.js в окне приложения).
 *  - Громкость: у встроенного плеера Spotify её нет, поэтому в кадре open.spotify.com перехватывается
 *    HTMLMediaElement.play и громкость задаётся его аудиоэлементу.
 */

const electron = require('electron');
const { BrowserWindow, session, ipcMain, webFrameMain } = electron;
const path = require('path');
const i18n = require('./i18n');
const { idlePlayer } = require('./idle-player');

const PARTITION = 'persist:spotify';
const LOGIN_URL = 'https://accounts.spotify.com/ru/login?continue=https%3A%2F%2Fopen.spotify.com%2F';
const SPOTIFY_FRAME = /^https:\/\/open\.spotify\.com\//i;
const CMDS = ['load', 'play', 'pause', 'seek', 'volume', 'stop'];

/** Обычный User-Agent Chrome той же версии, что и встроенный Chromium. */
function chromeUA() {
  const os = process.platform === 'win32'
    ? 'Windows NT 10.0; Win64; x64'
    : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
  const major = String(process.versions.chrome || '140').split('.')[0];
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

// Выполняется в кадре open.spotify.com: запоминает аудиоэлементы плеера, чтобы менять им громкость.
const VOLUME_HOOK = `(() => {
  if (window.__yrmSetVol) return true;
  if (typeof window.__yrmVol !== 'number') window.__yrmVol = 1;
  const list = new Set();
  const apply = (m) => { try { if (Math.abs(m.volume - window.__yrmVol) > 0.001) m.volume = window.__yrmVol; } catch (e) {} };
  const P = HTMLMediaElement.prototype;
  const play = P.play;
  P.play = function (...a) {
    if (!list.has(this)) {
      list.add(this);
      this.addEventListener('playing', () => apply(this));
      this.addEventListener('volumechange', () => apply(this));
    }
    apply(this);
    return play.apply(this, a);
  };
  window.__yrmSetVol = (v) => {
    window.__yrmVol = Math.max(0, Math.min(1, Number(v) || 0));
    list.forEach(apply);
    document.querySelectorAll('audio, video').forEach(apply);
    return true;
  };
  return true;
})()`;

/**
 * @param {object} o
 * @param {() => Electron.BrowserWindow | null} o.getMain окно приложения — ему отправляются события плеера
 * @param {object} o.log
 */
function createSpotify({ getMain, log }) {
  const comps = electron.components || null; // есть только в сборке castlabs
  let drm = comps ? 'pending' : 'none';
  let drmWait = null;
  let prepared = false;
  let loginWin = null;
  let loginWait = null;
  let engine = null;
  let engineWait = null;
  let engineResolve = null;
  let volume = 1;
  const idle = idlePlayer(() => destroyEngine());

  const ses = () => session.fromPartition(PARTITION);

  function prepare() {
    if (prepared) return;
    prepared = true;
    ses().setUserAgent(chromeUA(), 'ru-RU,ru,en-US,en');
  }

  function send(type, data) {
    const w = getMain();
    if (w && !w.isDestroyed()) w.webContents.send('spotify:event', { type, data: data === undefined ? null : data });
  }

  /** Widevine (castlabs): модуль скачивается при первом запуске, ждём его не дольше минуты. */
  function whenDrm() {
    if (!comps) return Promise.resolve(false);
    if (!drmWait) {
      const timeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), 60000));
      drmWait = Promise.race([comps.whenReady().then(() => 'ready'), timeout])
        .then((r) => {
          drm = r === 'ready' ? 'ready' : 'failed';
          try {
            log.info(`widevine: ${drm}`, comps.status());
          } catch {
            log.info(`widevine: ${drm}`);
          }
          return drm === 'ready';
        })
        .catch((e) => {
          drm = 'failed';
          log.warn('widevine failed', String((e && e.message) || e));
          return false;
        });
    }
    return drmWait;
  }

  async function loginCookie() {
    const list = await ses().cookies.get({ name: 'sp_dc' }).catch(() => []);
    return list.find((c) => c.value && /(^|\.)spotify\.com$/i.test(String(c.domain || '').replace(/^\./, ''))) || null;
  }

  async function status() {
    const c = await loginCookie();
    return { loggedIn: !!c, drm, engine: !!comps };
  }

  /** Встроенный плеер — в кадре на чужой странице: cookie входа должны отправляться и туда. */
  async function relaxCookies() {
    const s = ses();
    const list = await s.cookies.get({}).catch(() => []);
    for (const c of list) {
      if (!/(^|\.)spotify\.com$/i.test(String(c.domain || '').replace(/^\./, ''))) continue;
      if (!['sp_dc', 'sp_key', 'sp_t'].includes(c.name) || c.sameSite === 'no_restriction') continue;
      const host = String(c.domain).replace(/^\./, '');
      await s.cookies.set({
        url: `https://${host}${c.path || '/'}`,
        name: c.name,
        value: c.value,
        domain: c.hostOnly ? undefined : c.domain,
        path: c.path || '/',
        secure: true,
        httpOnly: !!c.httpOnly,
        expirationDate: c.expirationDate,
        sameSite: 'no_restriction',
      }).catch((e) => log.warn('spotify cookie', String((e && e.message) || e)));
    }
  }

  function login() {
    prepare();
    if (loginWin && !loginWin.isDestroyed()) {
      loginWin.focus();
      return loginWait;
    }
    const parent = getMain();
    const win = new BrowserWindow({
      width: 520,
      height: 800,
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      title: i18n.t('Вход в Spotify'),
      autoHideMenuBar: true,
      backgroundColor: '#121212',
      webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
    });
    loginWin = win;
    win.webContents.setUserAgent(chromeUA());
    // Вход через Google, Apple или Facebook открывается во всплывающем окне.
    win.webContents.setWindowOpenHandler(({ url }) => (/^https:\/\//i.test(url)
      ? { action: 'allow', overrideBrowserWindowOptions: { parent: win, autoHideMenuBar: true, webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false } } }
      : { action: 'deny' }));
    win.loadURL(LOGIN_URL).catch((e) => log.warn('spotify login page', String((e && e.message) || e)));
    loginWait = new Promise((resolve) => {
      let done = false;
      let timer = null;
      const onCookie = (_e, cookie, _cause, removed) => {
        if (!removed && cookie && cookie.name === 'sp_dc') check();
      };
      const finish = async (ok) => {
        if (done) return;
        done = true;
        clearInterval(timer);
        ses().cookies.removeListener('changed', onCookie);
        if (ok) {
          await relaxCookies();
          destroyEngine();
        }
        if (!win.isDestroyed()) win.close();
        loginWin = null;
        const st = await status();
        log.info(`spotify login: ${ok ? 'ok' : 'closed'}`);
        send('status', st);
        resolve(st);
      };
      async function check() {
        if (done) return;
        if (await loginCookie()) {
          // Даём странице дописать остальные cookie (sp_key и т. п.).
          setTimeout(() => finish(true), 1200);
        }
      }
      ses().cookies.on('changed', onCookie);
      timer = setInterval(check, 1500);
      win.on('closed', () => finish(false));
    });
    return loginWait;
  }

  async function logout() {
    destroyEngine();
    await ses().clearStorageData().catch(() => {});
    await ses().clearCache().catch(() => {});
    const st = await status();
    log.info('spotify logout');
    send('status', st);
    return st;
  }

  // ---------- Плеер ----------

  function destroyEngine() {
    idle.cancel();
    if (engine && !engine.isDestroyed()) engine.destroy();
    engine = null;
    engineWait = null;
    engineResolve = null;
  }

  function hookFrame(processId, routingId) {
    let frame = null;
    try {
      frame = webFrameMain.fromId(processId, routingId);
    } catch {
      frame = null;
    }
    if (!frame || !SPOTIFY_FRAME.test(frame.url || '')) return;
    frame.executeJavaScript(`${VOLUME_HOOK}; window.__yrmSetVol(${volume})`).catch(() => {});
  }

  function applyVolume() {
    if (!engine || engine.isDestroyed()) return;
    const wc = engine.webContents;
    wc.setAudioMuted(volume <= 0.001);
    for (const f of wc.mainFrame.framesInSubtree) {
      if (f !== wc.mainFrame && SPOTIFY_FRAME.test(f.url || '')) {
        f.executeJavaScript(`${VOLUME_HOOK}; window.__yrmSetVol(${volume})`).catch(() => {});
      }
    }
  }

  async function ensureEngine() {
    if (engine && !engine.isDestroyed() && engineWait) return engineWait;
    prepare();
    await whenDrm();
    if (engine && !engine.isDestroyed() && engineWait) return engineWait;
    const win = new BrowserWindow({
      show: false,
      width: 420,
      height: 420,
      skipTaskbar: true,
      focusable: false,
      title: 'Spotify',
      webPreferences: {
        partition: PARTITION,
        preload: path.join(__dirname, 'spotify', 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
        spellcheck: false,
      },
    });
    engine = win;
    const wc = win.webContents;
    wc.setUserAgent(chromeUA());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.on('did-frame-finish-load', (_e, isMain, processId, routingId) => {
      if (!isMain) hookFrame(processId, routingId);
    });
    wc.on('render-process-gone', (_e, d) => {
      log.warn('spotify engine gone', d && d.reason);
      if (engine === win) destroyEngine();
      send('error', { code: 'engine-gone', message: 'Плеер Spotify перезапускается' });
    });
    engineWait = new Promise((resolve, reject) => {
      engineResolve = resolve;
      setTimeout(() => reject(Object.assign(new Error('Плеер Spotify не загрузился'), { code: 'engine-timeout' })), 30000);
    });
    engineWait.catch(() => {
      if (engine === win) destroyEngine();
    });
    wc.loadFile(path.join(__dirname, 'spotify', 'host.html')).catch((e) => log.warn('spotify host', String((e && e.message) || e)));
    return engineWait;
  }

  async function command(cmd, args) {
    if (!CMDS.includes(cmd)) throw Object.assign(new Error(`Неизвестная команда: ${cmd}`), { code: 'bad-cmd' });
    const a = Array.isArray(args) ? args : [];
    if (cmd === 'volume') {
      volume = Math.max(0, Math.min(1, Number(a[0]) || 0));
      applyVolume();
      return true;
    }
    if (cmd !== 'load' && (!engine || engine.isDestroyed())) return false;
    if (cmd === 'load' && !/^spotify:track:[A-Za-z0-9]{22}$/.test(String(a[0] || ''))) {
      throw Object.assign(new Error('Неверный трек Spotify'), { code: 'bad-uri' });
    }
    idle.command(cmd);
    await ensureEngine();
    if (!engine || engine.isDestroyed()) return false;
    engine.webContents.send('spotify:cmd', cmd, a.slice(0, 3).map((x) => (typeof x === 'number' || typeof x === 'boolean' ? x : String(x))));
    return true;
  }

  function setupIpc() {
    const fromMain = (e) => {
      const w = getMain();
      return !!(w && !w.isDestroyed() && e.sender === w.webContents);
    };
    const wrap = (fn) => async (e, ...args) => {
      if (!fromMain(e)) return { ok: false, error: { message: 'нет доступа', code: 'denied' } };
      try {
        return { ok: true, data: await fn(...args) };
      } catch (err) {
        return { ok: false, error: { message: String((err && err.message) || err), code: (err && err.code) || 'spotify-error' } };
      }
    };
    ipcMain.handle('spotify:status', wrap(() => status()));
    ipcMain.handle('spotify:login', wrap(() => login()));
    ipcMain.handle('spotify:logout', wrap(() => logout()));
    ipcMain.handle('spotify:cmd', wrap((cmd, args) => command(String(cmd), args)));
    // События скрытого плеера → окно приложения.
    ipcMain.on('spotify:host', (e, type, data) => {
      if (!engine || engine.isDestroyed() || e.sender !== engine.webContents) return;
      if (type === 'host-ready') {
        if (engineResolve) engineResolve(true);
        engineResolve = null;
        return;
      }
      if (!['ready', 'update', 'error', 'loaded'].includes(type)) return;
      if (type === 'ready') applyVolume();
      send(type, data);
    });
  }

  function destroy() {
    destroyEngine();
    if (loginWin && !loginWin.isDestroyed()) loginWin.destroy();
  }

  return { PARTITION, setupIpc, status, login, logout, command, whenDrm, destroy };
}

module.exports = { createSpotify, SPOTIFY_PARTITION: PARTITION, chromeUA };
