'use strict';

/**
 * Окно входа в Яндекс (OAuth implicit flow).
 * Пользователь входит на странице Яндекса, приложение ждёт редирект
 * вида https://music.yandex.ru/#access_token=... и забирает токен.
 */

const { app, BrowserWindow, session } = require('electron');
const { explainLoadError, hostOf } = require('./net-errors');
const i18n = require('./i18n');

const AUTH_PARTITION = 'persist:yandex-auth';
const MUSIC_HOST = /(^|\.)music\.yandex\.[a-z]+$/i;
const YANDEX_HOST = /(^|\.)(yandex\.[a-z]+(\.[a-z]+)?|ya\.ru)$/i;
let currentWindow = null;

/** Обычный User-Agent Chrome: без «Electron/…» и названия приложения, чтобы Яндекс не считал браузер необычным. */
function cleanUserAgent(ua) {
  const name = app.getName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(ua)
    .replace(/\s?Electron\/[\w.-]+/gi, '')
    .replace(new RegExp(`\\s?${name}\\/[\\w.-]+`, 'gi'), '')
    .replace(/\s?(?:yandex-remusic|YandexReMusic|yrm)\/[\w.-]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function params(url) {
  try {
    const u = new URL(url);
    const out = new URLSearchParams(u.search.replace(/^\?/, ''));
    for (const [k, v] of new URLSearchParams(u.hash.replace(/^#/, ''))) out.set(k, v);
    return { u, p: out };
  } catch {
    return null;
  }
}

function extractToken(url) {
  if (!url || String(url).indexOf('access_token=') === -1) return null;
  const r = params(url);
  // Токен принимаем только с адресов Яндекса: при входе через соцсеть в адресе может мелькнуть чужой access_token.
  if (!r || !YANDEX_HOST.test(r.u.hostname)) return null;
  const token = r.p.get('access_token');
  if (!token) return null;
  return { token, expiresIn: Number(r.p.get('expires_in')) || null };
}

/** Ошибка OAuth в адресе редиректа (например, пользователь нажал «Отмена»). */
function extractError(url) {
  const s = String(url || '');
  if (s.indexOf('error=') === -1) return null;
  const r = params(s);
  if (!r || !MUSIC_HOST.test(r.u.hostname)) return null;
  const code = r.p.get('error');
  if (!code) return null;
  const desc = r.p.get('error_description') || '';
  if (code === 'access_denied') return { code, message: 'Вход отменён: доступ для приложения не подтверждён.' };
  return { code, message: `Яндекс вернул ошибку входа: ${desc || code}` };
}

const urlOf = (event, url) => (event && typeof event.url === 'string' && event.url) || url || '';
const shortUrl = (url) => {
  const r = params(url);
  return r ? `${r.u.hostname}${r.u.pathname}` : String(url).slice(0, 80);
};

const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

/**
 * authorizeUrls — адреса страницы входа по порядку: если первый не открывается
 * (DNS, сброс соединения), пробуем следующий.
 */
function openLoginWindow({ parent, authorizeUrls, authorizeUrl, onAuthorizePage, log }) {
  const say = (msg) => log && log.info(`auth window: ${msg}`);
  const urls = (Array.isArray(authorizeUrls) && authorizeUrls.length ? authorizeUrls : [authorizeUrl]).filter(Boolean);
  let attempt = 0;
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 520,
      height: 780,
      parent: parent || undefined,
      show: false,
      autoHideMenuBar: true,
      title: i18n.t('Вход в Яндекс'),
      backgroundColor: '#ffffff',
      webPreferences: {
        partition: AUTH_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (typeof win.removeMenu === 'function') win.removeMenu();
    currentWindow = win;

    // Страницы Яндекса — на русском, как и интерфейс приложения.
    const ses = session.fromPartition(AUTH_PARTITION);
    // Страница входа — на языке интерфейса.
    const ACCEPT = { ru: 'ru-RU,ru,en-US,en', en: 'en-US,en,ru', pl: 'pl-PL,pl,en-US,en', uk: 'uk-UA,uk,ru,en' };
    ses.setUserAgent(cleanUserAgent(ses.getUserAgent()), ACCEPT[i18n.lang] || ACCEPT.ru);
    const wc = win.webContents;
    wc.setUserAgent(cleanUserAgent(wc.getUserAgent()));

    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      resolve(result);
      if (!win.isDestroyed()) win.close();
    };
    const check = (event, url, cancellable) => {
      const target = urlOf(event, url);
      const r = extractToken(target);
      if (r) {
        if (cancellable && event && typeof event.preventDefault === 'function') event.preventDefault();
        say('token received');
        finish({ ok: true, ...r });
        return;
      }
      const err = extractError(target);
      if (err) {
        if (cancellable && event && typeof event.preventDefault === 'function') event.preventDefault();
        say(`oauth error ${err.code}`);
        finish({ ok: false, error: err.message, code: err.code });
      }
    };

    wc.on('will-redirect', (e, url) => check(e, url, true));
    wc.on('will-navigate', (e, url) => check(e, url, true));
    wc.on('did-start-navigation', (e, url) => check(e, url, false));
    wc.on('did-redirect-navigation', (e, url) => check(e, url, false));
    wc.on('did-navigate', (e, url, code) => {
      say(`page ${shortUrl(url)}${code ? ` (HTTP ${code})` : ''}`);
      if (onAuthorizePage && code && code < 400 && originOf(url) === originOf(urls[attempt])) onAuthorizePage(urls[attempt]);
      check(null, url, false);
    });
    wc.on('did-navigate-in-page', (e, url) => check(null, url, false));
    wc.on('did-finish-load', () => {
      if (done) return;
      // Сюда попадаем, только если Яндекс открыл страницу Музыки без токена.
      const r = params(wc.getURL());
      if (r && MUSIC_HOST.test(r.u.hostname) && !extractToken(wc.getURL())) {
        say('music page without token');
        finish({ ok: false, error: 'Яндекс завершил вход, но не передал токен доступа. Попробуйте ещё раз или войдите по коду.', code: 'no-token' });
      }
    });
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (done || !isMainFrame || code === -3) return; // -3 — ERR_ABORTED: так завершается и наш перехват токена
      if (extractToken(url)) return;
      say(`load failed ${code} ${desc} ${shortUrl(url)}`);
      // Не открылся сам адрес входа — пробуем запасной (oauth.yandex.com вместо oauth.yandex.ru).
      if (attempt + 1 < urls.length && originOf(url) === originOf(urls[attempt])) {
        attempt += 1;
        say(`trying ${shortUrl(urls[attempt])}`);
        win.loadURL(urls[attempt]).catch(() => {});
        return;
      }
      const x = explainLoadError(code, desc);
      const host = hostOf(url || urls[attempt]);
      finish({
        ok: false,
        code: 'load-failed',
        error: `Не удалось открыть страницу входа ${host}: ${x.what}${x.code ? ` (${x.code})` : ''}.`,
        hint: `${x.hint} Попробуйте также «Войти по коду»: этот способ умеет обходить недоступный сервер входа.`,
        netCode: x.code,
        netKind: x.kind,
        host,
      });
    });

    // Всплывающие окна (вход через соцсети) открываем в той же сессии.
    wc.setWindowOpenHandler(() => ({
      action: 'allow',
      overrideBrowserWindowOptions: {
        parent: win,
        autoHideMenuBar: true,
        webPreferences: { partition: AUTH_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
      },
    }));

    win.once('ready-to-show', () => {
      if (!done && !win.isDestroyed()) win.show();
    });
    // Если страница долго грузится (медленная сеть), всё равно показываем окно.
    const showTimer = setTimeout(() => {
      if (!done && !win.isDestroyed() && !win.isVisible()) win.show();
    }, 4000);
    win.on('closed', () => {
      clearTimeout(showTimer);
      if (currentWindow === win) currentWindow = null;
      finish({ ok: false, cancelled: true });
    });

    win.loadURL(urls[0]).catch(() => {
      // ERR_ABORTED ожидаем, когда сами отменяем редирект с токеном.
    });
  });
}

function focusLoginWindow() {
  if (currentWindow && !currentWindow.isDestroyed()) {
    currentWindow.show();
    currentWindow.focus();
    return true;
  }
  return false;
}

async function clearAuthSession() {
  try {
    await session.fromPartition(AUTH_PARTITION).clearStorageData();
  } catch {
    /* ignore */
  }
}

module.exports = { openLoginWindow, focusLoginWindow, clearAuthSession, extractToken, extractError, AUTH_PARTITION };
