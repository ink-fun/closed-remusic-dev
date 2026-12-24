'use strict';

/*
 * YouTube на компьютере, когда YouTube просит подтвердить, что вы не бот.
 *  - Окно проверки: страница ролика в отдельном разделе persist:yrm-youtube. Там можно пройти
 *    капчу, принять cookie или войти в аккаунт Google; окно закрывается само, когда ролик заиграл.
 *  - Скрытый плеер: та же страница в невидимом окне с теми же cookie — звук даёт плеер самого
 *    YouTube, им управляет YtWebEngine (yt-web.js). Эквалайзер и эффекты к нему не применяются.
 */

const electron = require('electron');
const { BrowserWindow, session, ipcMain } = electron;
const { YtWebEngine, PROBE_JS, parseState, probeVerdict } = require('./yt-web');
const { chromeUA } = require('./spotify');
const i18n = require('./i18n');
const { idlePlayer } = require('./idle-player');

const PARTITION = 'persist:yrm-youtube';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CMDS = ['load', 'play', 'pause', 'seek', 'volume', 'rate', 'stop'];
const CHECK_TITLE = 'YouTube: подтвердите, что вы не бот — окно закроется само';
const IDLE_MS = 5 * 60 * 1000;

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
const errText = (e) => String((e && e.message) || e);

/**
 * @param {object} o
 * @param {() => Electron.BrowserWindow | null} o.getMain
 * @param {string} o.watchBase начало адреса страницы ролика (…/watch?v=)
 */
function createYouTube({ getMain, log, watchBase }) {
  const base = watchBase || 'https://www.youtube.com/watch?v=';
  const watchUrl = (id, at) => `${base}${encodeURIComponent(id)}${at > 1 ? `&t=${Math.floor(at)}s` : ''}`;
  const homeUrl = /\/watch\?v=$/.test(base) ? base.replace(/watch\?v=$/, '') : 'https://www.youtube.com/';
  let prepared = false;
  let win = null;
  let checkWin = null;
  let checkWait = null;
  let idleTimer = null;
  const idle = idlePlayer(() => { if (engine.idleFor() > 0) destroyWin(); });

  const ses = () => session.fromPartition(PARTITION);

  function prepare() {
    if (prepared) return;
    prepared = true;
    const s = ses();
    s.setUserAgent(chromeUA(), 'ru-RU,ru,en-US,en');
    // Страницам YouTube и Google не нужны ни микрофон, ни уведомления.
    s.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'fullscreen'));
  }

  function send(type, data) {
    const w = getMain();
    if (w && !w.isDestroyed()) w.webContents.send('youtube:event', { type, data: data === undefined ? null : data });
  }

  // ---------- Скрытый плеер ----------

  function destroyWin() {
    idle.cancel();
    const w = win;
    win = null;
    if (w && !w.isDestroyed()) w.destroy();
  }

  function ensureWin() {
    if (win && !win.isDestroyed()) return win;
    prepare();
    const w = new BrowserWindow({
      show: false,
      width: 480,
      height: 360,
      skipTaskbar: true,
      focusable: false,
      title: 'YouTube',
      webPreferences: {
        partition: PARTITION,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
        spellcheck: false,
      },
    });
    win = w;
    const wc = w.webContents;
    wc.setUserAgent(chromeUA());
    wc.setAudioMuted(true);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('render-process-gone', (_e, d) => {
      log.warn('youtube engine gone', d && d.reason);
      if (win === w) {
        win = null;
        if (!w.isDestroyed()) w.destroy();
        engine.gone(d && d.reason);
      }
    });
    if (!idleTimer) {
      // Скрытая страница YouTube занимает сотни мегабайт — закрываем её, когда она давно не нужна.
      idleTimer = setInterval(() => {
        if (win && engine.idleFor() > IDLE_MS) {
          log.info('youtube engine: idle, closed');
          destroyWin();
        }
      }, 60 * 1000);
      if (idleTimer.unref) idleTimer.unref();
    }
    return w;
  }

  const host = {
    async open(url) {
      if (url === 'about:blank' && (!win || win.isDestroyed())) return true;
      const w = ensureWin();
      w.webContents.loadURL(url).catch((e) => {
        if (!/ERR_ABORTED|\(-3\)/.test(errText(e))) log.warn('youtube engine page', errText(e));
      });
      return true;
    },
    exec(js) {
      if (!win || win.isDestroyed()) return Promise.reject(new Error('нет окна'));
      return withTimeout(win.webContents.executeJavaScript(js, true), 4000);
    },
    mute(on) {
      if (win && !win.isDestroyed()) win.webContents.setAudioMuted(!!on);
    },
  };

  const engine = new YtWebEngine({
    host,
    log,
    watchUrl,
    emit: (type, data) => send(type, data),
  });

  async function command(cmd, args) {
    if (!CMDS.includes(cmd)) throw Object.assign(new Error(`Неизвестная команда: ${cmd}`), { code: 'bad-cmd' });
    const a = (Array.isArray(args) ? args : []).slice(0, 3).map((x) => (typeof x === 'number' || typeof x === 'boolean' ? x : String(x)));
    idle.command(cmd);
    return engine.command(cmd, a);
  }

  // ---------- Окно проверки ----------

  function verify(id) {
    if (checkWin && !checkWin.isDestroyed()) {
      checkWin.show();
      checkWin.focus();
      return checkWait;
    }
    prepare();
    const parent = getMain();
    const w = new BrowserWindow({
      width: 1100,
      height: 800,
      minWidth: 420,
      minHeight: 480,
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      title: i18n.t(CHECK_TITLE),
      autoHideMenuBar: true,
      backgroundColor: '#0f0f0f',
      webPreferences: {
        partition: PARTITION,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    checkWin = w;
    const wc = w.webContents;
    wc.setUserAgent(chromeUA());
    // Ролик в окне проверки играет без звука: главное — что он вообще заиграл.
    wc.setAudioMuted(true);
    w.on('page-title-updated', (e) => e.preventDefault());
    // Вход через Google может открыться во всплывающем окне — оно тоже в разделе YouTube.
    wc.setWindowOpenHandler(({ url }) => (/^https:\/\//i.test(url)
      ? { action: 'allow', overrideBrowserWindowOptions: { parent: w, autoHideMenuBar: true, webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false } } }
      : { action: 'deny' }));
    const vid = VIDEO_ID.test(String(id || '')) ? String(id) : '';
    w.loadURL(vid ? watchUrl(vid, 0) : homeUrl).catch((e) => log.warn('youtube check page', errText(e)));
    log.info(`youtube check: opened${vid ? ` (${vid})` : ''}`);
    checkWait = new Promise((resolve) => {
      let done = false;
      let since = 0;
      let busy = false;
      const finish = (passed) => {
        if (done) return;
        done = true;
        clearInterval(timer);
        if (checkWin === w) checkWin = null;
        if (!w.isDestroyed()) w.destroy();
        log.info(`youtube check: ${passed ? 'passed' : 'closed'}`);
        send('check', { passed });
        resolve({ passed });
      };
      const timer = setInterval(async () => {
        if (done || busy || w.isDestroyed()) return;
        busy = true;
        const raw = await withTimeout(wc.executeJavaScript(PROBE_JS, false), 3000).catch(() => null);
        busy = false;
        const st = parseState(raw);
        if (st && st.ps && st.ps.status === 'OK') {
          if (!since) since = Date.now();
        } else {
          since = 0;
        }
        if (probeVerdict(st, { since }) === 'ok') finish(true);
      }, 1000);
      w.on('closed', () => finish(false));
    });
    return checkWait;
  }

  async function status() {
    const list = await ses().cookies.get({}).catch(() => []);
    const yt = list.filter((c) => /(^|\.)youtube\.com$/i.test(String(c.domain || '').replace(/^\./, '')));
    return {
      signedIn: yt.some((c) => ['SAPISID', '__Secure-3PAPISID', 'LOGIN_INFO'].includes(c.name)),
      cookies: yt.length > 0,
    };
  }

  async function logout() {
    engine.stop();
    destroyWin();
    await ses().clearStorageData().catch(() => {});
    await ses().clearCache().catch(() => {});
    log.info('youtube: cookies cleared');
    return status();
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
        return { ok: false, error: { message: errText(err), code: (err && err.code) || 'youtube-error' } };
      }
    };
    ipcMain.handle('youtube:status', wrap(() => status()));
    ipcMain.handle('youtube:verify', wrap((id) => verify(String(id || ''))));
    ipcMain.handle('youtube:logout', wrap(() => logout()));
    ipcMain.handle('youtube:cmd', wrap((cmd, args) => command(String(cmd), args)));
  }

  function destroy() {
    idle.cancel();
    clearInterval(idleTimer);
    idleTimer = null;
    destroyWin();
    if (checkWin && !checkWin.isDestroyed()) checkWin.destroy();
  }

  return { PARTITION, setupIpc, status, verify, logout, command, destroy, engine };
}

module.exports = { createYouTube, YOUTUBE_PARTITION: PARTITION };
