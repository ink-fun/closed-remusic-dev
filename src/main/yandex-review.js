'use strict';

/*
 * Официальные итоги года Яндекс Музыки («Распаковка» / «Мой <год>») прямо в окне ReMusic.
 *
 * Открытого API у итогов нет: это страница music.yandex.ru, и ей нужна веб-сессия Яндекса (cookie
 * Session_id), а не токен Музыки, с которым работает приложение. Поэтому:
 *   1. Вошли через «Войти через Яндекс» — cookie уже лежат в разделе окна входа (persist:yandex-auth).
 *      Заодно меняем их на x_token, чтобы в следующий раз восстановить сессию без входа.
 *   2. Есть сохранённый x_token — создаём веб-сессию из него (как мобильные приложения Яндекса):
 *      POST mobileproxy.passport.yandex.net/1/bundle/auth/x_token → track_id →
 *      passport.yandex.ru/auth/session/?track_id=… (открываем прямо во встроенной странице, cookie
 *      ложатся в её раздел) → music.yandex.ru.
 *   3. Ни того, ни другого (вошли по коду или токеном) — один раз подтверждаем вход на ya.ru/device
 *      (код показывает интерфейс ReMusic), получаем x_token и дальше — как в п. 2.
 * Страница показывается в WebContentsView поверх области контента главного окна (размер и место
 * задаёт интерфейс), без отдельного окна. Ходить можно только по доменам Яндекса; остальные ссылки
 * открываются в браузере. После загрузки страница ищет кнопку итогов и нажимает её.
 * x_token хранится как секрет (store.setSecret, safeStorage ОС) и стирается при выходе из аккаунта.
 */

const { BrowserWindow, WebContentsView, shell, session } = require('electron');
const crypto = require('crypto');
const i18n = require('./i18n');

// Публичные ключи приложения «Яндекс» для Android (Passport SDK) — те же, что в открытых библиотеках.
const PASSPORT_CLIENT_ID = 'c0ebe342af7d48fbbbfcf2d2eedb8f9e';
const PASSPORT_CLIENT_SECRET = 'ad0a908f0aa341a182a37ecd75bc319e';
const DEVICE_CODE_URL = 'https://oauth.yandex.ru/device/code';
const TOKEN_URL = 'https://oauth.yandex.ru/token';
const X_TOKEN_AUTH_URL = 'https://mobileproxy.passport.yandex.net/1/bundle/auth/x_token/';
const TOKEN_BY_SESSION_URL = 'https://mobileproxy.passport.yandex.net/1/bundle/oauth/token_by_sessionid';
// Всегда этот адрес: passport_host из ответа не используем (его нельзя проверить).
const SESSION_URL = 'https://passport.yandex.ru/auth/session/';
const MUSIC_URL = 'https://music.yandex.ru/';
const SECRET = 'yandexXToken';

const YANDEX_HOST = /(^|\.)(yandex\.(ru|com|by|kz|uz|com\.tr|net)|ya\.ru|yandex-team\.ru|yastatic\.net|yandexcloud\.net)$/i;
const allowed = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && YANDEX_HOST.test(u.hostname);
  } catch {
    return false;
  }
};

// Скрипт на странице: найти вход в итоги года и нажать его. Ничего не отправляет и не читает куки.
const FIND_REVIEW = (year) => `(() => {
  const year = ${JSON.stringify(String(year))};
  const words = [/распаковк/i, /итоги\\s*${year}/i, /мой\\s*${year}/i, /итоги года/i, /wrapped/i, /unwrapp/i, /year in review/i];
  const els = [...document.querySelectorAll('a, button, [role="button"]')];
  const score = (el) => {
    const t = (el.innerText || el.getAttribute('aria-label') || '').trim();
    const href = el.getAttribute && (el.getAttribute('href') || '');
    if (words.some((w) => w.test(t))) return 2;
    if (/(wrapped|rewind|itogi|year-?review|unpack)/i.test(href)) return 1;
    return 0;
  };
  const best = els.map((el) => [score(el), el]).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0])[0];
  if (best) { best[1].click(); return true; }
  return false;
})()`;

class ReviewError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code || 'review-error';
  }
}

function createYandexReview({ getMain, log, partition, store, deviceName }) {
  const ses = () => session.fromPartition(partition);
  const info = (m) => log && log.info && log.info(`yandex review: ${m}`);
  const warn = (m) => log && log.warn && log.warn(`yandex review: ${m}`);

  let view = null; // WebContentsView во главном окне
  let win = null; // запасной вариант — отдельное окно (если WebContentsView нет)
  let lastBounds = null;
  let onMainResize = null;

  // ---------- Сеть ----------

  async function postForm(url, data, headers = {}) {
    const body = new URLSearchParams(data).toString();
    let res;
    try {
      res = await ses().fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', ...headers },
        body,
        // Ответы Яндекса не кэшируем и не следуем на чужие адреса.
        redirect: 'error',
      });
    } catch (e) {
      throw new ReviewError(`Нет связи с Яндексом (${(e && e.message) || 'ошибка сети'})`, 'network');
    }
    let json = {};
    try {
      json = await res.json();
    } catch {
      json = {};
    }
    return { status: res.status, json };
  }

  // ---------- Веб-сессия ----------

  async function sessionCookies() {
    try {
      const list = await ses().cookies.get({ domain: 'yandex.ru' });
      return list.filter((c) => c && (c.name === 'Session_id' || c.name === 'sessionid2') && c.value);
    } catch {
      return [];
    }
  }

  async function hasWebSession() {
    return (await sessionCookies()).some((c) => c.name === 'Session_id');
  }

  /** Cookie окна входа → x_token: чтобы в следующий раз восстановить сессию без входа. Тихо, без ошибок. */
  async function rememberFromCookies() {
    if (store.getSecret(SECRET)) return;
    const cookies = await sessionCookies();
    if (!cookies.length) return;
    try {
      const r = await postForm(TOKEN_BY_SESSION_URL, { client_id: PASSPORT_CLIENT_ID, client_secret: PASSPORT_CLIENT_SECRET }, {
        'Ya-Client-Host': 'passport.yandex.ru',
        'Ya-Client-Cookie': cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      });
      const x = r.json && (r.json.access_token || r.json.x_token);
      if (typeof x === 'string' && x.length > 10) {
        store.setSecret(SECRET, x);
        info('x_token saved from web session');
      }
    } catch (e) {
      warn(`token_by_sessionid: ${e && e.message}`);
    }
  }

  /** x_token → адрес, открыв который страница получит cookie сессии и уйдёт на music.yandex.ru. */
  async function sessionUrlFromXToken() {
    const x = store.getSecret(SECRET);
    if (!x) return '';
    const r = await postForm(X_TOKEN_AUTH_URL, { type: 'x-token', retpath: MUSIC_URL }, { 'Ya-Consumer-Authorization': `OAuth ${x}` });
    const track = r.json && typeof r.json.track_id === 'string' ? r.json.track_id.trim() : '';
    if (r.json && r.json.status === 'ok' && /^[\w-]{8,128}$/.test(track)) return `${SESSION_URL}?track_id=${encodeURIComponent(track)}`;
    // Токен отозван (пароль сменили, вышли на всех устройствах) — забываем, спросим код заново.
    if (r.status === 401 || /invalid|expired/i.test(JSON.stringify((r.json && r.json.errors) || ''))) {
      store.setSecret(SECRET, null);
      info('x_token rejected — forgotten');
    }
    return '';
  }

  /**
   * Что нужно, чтобы показать итоги: { ready: true } — можно открывать сразу;
   * { ready: false, needCode: true } — нужен однократный вход по коду.
   */
  async function prepare() {
    if (await hasWebSession()) {
      rememberFromCookies().catch(() => {});
      return { ready: true, via: 'cookies' };
    }
    if (store.getSecret(SECRET)) return { ready: true, via: 'x_token' };
    return { ready: false, needCode: true };
  }

  // ---------- Вход по коду (один раз) ----------

  async function codeStart() {
    let deviceId = store.get('reviewDeviceId');
    if (!deviceId) {
      deviceId = crypto.randomBytes(8).toString('hex');
      store.set('reviewDeviceId', deviceId);
    }
    const r = await postForm(DEVICE_CODE_URL, { client_id: PASSPORT_CLIENT_ID, device_id: deviceId, device_name: deviceName || 'ReMusic' });
    const j = r.json || {};
    if (j.error || !j.device_code || !j.user_code) throw new ReviewError(`Яндекс не выдал код (${j.error_description || j.error || `HTTP ${r.status}`})`, 'device-code');
    return {
      deviceCode: String(j.device_code),
      userCode: String(j.user_code),
      verificationUrl: /^https:\/\//.test(String(j.verification_url || '')) ? String(j.verification_url) : 'https://ya.ru/device',
      interval: Math.max(2, Number(j.interval) || 5),
      expiresIn: Math.max(60, Number(j.expires_in) || 300),
    };
  }

  /** Один опрос: { pending } | { slowDown } | { ok } ; ошибки — исключением. */
  async function codePoll(deviceCode) {
    const r = await postForm(TOKEN_URL, { grant_type: 'device_code', code: String(deviceCode || ''), client_id: PASSPORT_CLIENT_ID, client_secret: PASSPORT_CLIENT_SECRET });
    const j = r.json || {};
    if (typeof j.access_token === 'string' && j.access_token) {
      store.setSecret(SECRET, j.access_token);
      info('x_token saved (device flow)');
      return { ok: true };
    }
    if (j.error === 'authorization_pending') return { pending: true };
    if (j.error === 'slow_down') return { pending: true, slowDown: true };
    if (j.error === 'expired_token') throw new ReviewError('Код устарел — получите новый', 'expired');
    if (j.error === 'access_denied') throw new ReviewError('Вход отклонён', 'denied');
    throw new ReviewError(`Яндекс ответил ошибкой: ${j.error_description || j.error || `HTTP ${r.status}`}`, 'device-token');
  }

  // ---------- Страница ----------

  function guard(wc) {
    wc.setWindowOpenHandler(({ url }) => {
      if (allowed(url)) wc.loadURL(url).catch(() => {});
      else if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, url) => {
      if (!allowed(url)) {
        e.preventDefault();
        if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      }
    });
    wc.on('will-redirect', (e, url) => {
      if (!allowed(url)) e.preventDefault();
    });
  }

  function autoOpenReview(wc, year) {
    let tries = 0;
    const look = () => {
      if (wc.isDestroyed() || tries >= 8) return;
      tries += 1;
      wc.executeJavaScript(FIND_REVIEW(year), true).then((found) => {
        if (found) info(`opened (${tries})`);
        else setTimeout(look, 1500);
      }).catch(() => {});
    };
    // Первая «загрузка» может быть страницей паспорта — ищем кнопку уже на music.yandex.ru.
    const onLoad = () => {
      let host = '';
      try {
        host = new URL(wc.getURL()).hostname;
      } catch {
        host = '';
      }
      if (/(^|\.)music\.yandex\./i.test(host)) {
        wc.removeListener('did-finish-load', onLoad);
        setTimeout(look, 1200);
      }
    };
    wc.on('did-finish-load', onLoad);
  }

  async function startUrl() {
    if (await hasWebSession()) return MUSIC_URL;
    try {
      const u = await sessionUrlFromXToken();
      if (u) return u;
    } catch (e) {
      warn(`x_token session: ${e && e.message}`);
    }
    return MUSIC_URL; // Яндекс сам попросит войти на странице
  }

  const scaled = (b) => {
    const main = getMain();
    const z = main && !main.isDestroyed() ? main.webContents.getZoomFactor() || 1 : 1;
    const n = (v) => Math.max(0, Math.round((Number(v) || 0) * z));
    return { x: n(b.x), y: n(b.y), width: Math.max(1, n(b.width)), height: Math.max(1, n(b.height)) };
  };

  function setBounds(b) {
    if (!b) return false;
    lastBounds = b;
    if (view) view.setBounds(scaled(b));
    return !!view;
  }

  function close() {
    const main = getMain();
    if (view) {
      const v = view;
      view = null;
      try {
        if (main && !main.isDestroyed()) main.contentView.removeChildView(v);
      } catch {
        /* ignore */
      }
      try {
        if (!v.webContents.isDestroyed()) v.webContents.close();
      } catch {
        /* ignore */
      }
      if (main && !main.isDestroyed()) {
        if (onMainResize) main.removeListener('resize', onMainResize);
        main.webContents.send('yandex:review-closed');
        main.webContents.focus();
      }
    }
    onMainResize = null;
    if (win && !win.isDestroyed()) win.close();
    win = null;
    return true;
  }

  function openWindow(year, url) {
    // Запасной путь (старый Electron без WebContentsView): отдельное окно поверх главного.
    if (win && !win.isDestroyed()) {
      win.focus();
      return true;
    }
    const parent = getMain();
    const pb = parent && !parent.isDestroyed() ? parent.getBounds() : { width: 1100, height: 820 };
    win = new BrowserWindow({
      width: Math.min(1100, pb.width), height: Math.min(860, pb.height), minWidth: 420, minHeight: 600,
      parent: parent || undefined, modal: !!parent, show: false, autoHideMenuBar: true,
      title: i18n.t('Итоги года Яндекс Музыки'), backgroundColor: '#000000',
      webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    if (typeof win.removeMenu === 'function') win.removeMenu();
    guard(win.webContents);
    autoOpenReview(win.webContents, year);
    win.webContents.once('did-finish-load', () => { if (win && !win.isDestroyed()) win.show(); });
    win.on('closed', () => {
      win = null;
      const main = getMain();
      if (main && !main.isDestroyed()) main.webContents.send('yandex:review-closed');
    });
    win.loadURL(url).catch((e) => {
      warn(e && e.message);
      if (win && !win.isDestroyed()) win.show();
    });
    return true;
  }

  async function open(year, bounds) {
    const y = Number(year) || new Date().getFullYear();
    const url = await startUrl();
    const main = getMain();
    if (!main || main.isDestroyed() || typeof WebContentsView !== 'function' || !bounds) return openWindow(y, url);
    if (view) close();
    view = new WebContentsView({ webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true } });
    try {
      view.setBackgroundColor('#000000');
    } catch {
      /* ignore */
    }
    const wc = view.webContents;
    guard(wc);
    autoOpenReview(wc, y);
    // Esc на странице итогов — закрыть (страница держит фокус клавиатуры).
    wc.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        e.preventDefault();
        close();
      }
    });
    wc.on('render-process-gone', () => close());
    main.contentView.addChildView(view);
    setBounds(bounds);
    // Окно поменяло размер — интерфейс пришлёт новые границы; на всякий случай повторяем последние.
    onMainResize = () => setBounds(lastBounds);
    main.on('resize', onMainResize);
    if (!main.__yrmReviewHooked) {
      main.__yrmReviewHooked = true;
      main.once('closed', () => { view = null; onMainResize = null; });
    }
    wc.loadURL(url).catch((e) => warn(e && e.message));
    wc.focus();
    return true;
  }

  function reload() {
    if (view && !view.webContents.isDestroyed()) view.webContents.reload();
    return !!view;
  }

  function back() {
    if (!view || view.webContents.isDestroyed()) return false;
    const nav = view.webContents.navigationHistory;
    if (nav && nav.canGoBack()) nav.goBack();
    return true;
  }

  /** Выход из аккаунта: забываем x_token и закрываем страницу. */
  function forget() {
    store.setSecret(SECRET, null);
    close();
  }

  return { open, close, setBounds, reload, back, prepare, codeStart, codePoll, forget, hasWebSession };
}

module.exports = { createYandexReview };
