'use strict';

/*
 * Проверка Android-версии интерфейса без телефона: веб-часть из android/app/src/main/assets/www
 * открывается в Chromium с эмуляцией телефона, а нативную часть заменяет test/android-fake-native.js.
 * Запуск: node test/android-web.js [shots]   (нужен playwright и мок-сервер test/mock-server.js)
 */

const path = require('path');
const fs = require('fs');
const https = require('https');
const dns = require('dns');
const { spawnSync } = require('child_process');
const { chromium } = require('playwright');
const mock = require('./mock-server');
const pkg = require('../package.json');

const ROOT = path.join(__dirname, '..');
const WWW = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'www');
const OUT = path.join(__dirname, 'out', 'android');
const ORIGIN = 'https://appassets.androidplatform.net';
const MOCK = 'https://127.0.0.1:8443';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const mode = process.argv[2] || 'full';

fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const note = (ok, what) => {
  if (!ok) problems.push(what);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
};

const netCode = (e) => {
  const c = (e && e.code) || '';
  if (c === 'ENOTFOUND' || c === 'EAI_AGAIN') return 'net::ERR_NAME_NOT_RESOLVED';
  if (c === 'ECONNREFUSED') return 'net::ERR_CONNECTION_REFUSED';
  if (c === 'ECONNRESET') return 'net::ERR_CONNECTION_RESET';
  if (c === 'ETIMEDOUT') return 'net::ERR_TIMED_OUT';
  return `net::ERR_FAILED (${c || (e && e.message)})`;
};

function nodeHttp({ url, method, headers, body, binary }) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      resolve({ error: 'net::ERR_INVALID_URL' });
      return;
    }
    const req = https.request(u, { method, headers, rejectUnauthorized: false, timeout: 15000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const h = {};
        for (const [k, v] of Object.entries(res.headers)) h[k] = Array.isArray(v) ? v.join(', ') : String(v);
        const all = Buffer.concat(chunks);
        // binary: тело в base64 (как body64 в NativeBridge.java) — для обложек и скачивания.
        if (binary) resolve({ status: res.statusCode, statusText: res.statusMessage || '', headers: h, body64: all.toString('base64'), url });
        else resolve({ status: res.statusCode, statusText: res.statusMessage || '', headers: h, body: all.toString('utf8'), url });
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', (e) => resolve({ error: netCode(e) }));
    if (body !== null && body !== undefined) req.write(body);
    req.end();
  });
}

async function newPage(browser, cfg = {}) {
  const context = await browser.newContext({
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    ignoreHTTPSErrors: true,
    locale: 'ru-RU',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A.240205.004; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36',
  });
  // Веб-часть приложения: как WebViewAssetLoader в MainActivity.
  await context.route(`${ORIGIN}/**`, async (route) => {
    const u = new URL(route.request().url());
    const rel = decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname);
    const file = path.join(WWW, rel);
    if (!file.startsWith(WWW) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ status: 200, body: fs.readFileSync(file), headers: { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' } });
  });
  // Картинки и аудио: нативная часть добавляет CORS-заголовок (нужен эквалайзеру и цвету обложки).
  await context.route(`${MOCK}/**`, async (route) => {
    try {
      const res = await route.fetch();
      const headers = { ...res.headers(), 'access-control-allow-origin': '*' };
      return route.fulfill({ response: res, headers });
    } catch {
      return route.abort();
    }
  });
  await context.exposeFunction('__harnessHttp', nodeHttp);
  await context.exposeFunction('__harnessDns', (host) => new Promise((resolve) => {
    dns.lookup(host, { all: true }, (err, list) => resolve(err ? [] : list.map((x) => x.address)));
  }));
  const dev = {
    apiBase: `${MOCK}/api`,
    oauthBase: `${MOCK}/oauth`,
    loginInfoUrl: `${MOCK}/login/info`,
    netProbeUrls: `${MOCK}/generate_204`,
    sourcesBase: `${MOCK}/ext`,
  };
  await context.addInitScript({ content: `window.__FAKE_CFG = ${JSON.stringify({ version: pkg.version, dev, ...cfg })};` });
  await context.addInitScript({ path: path.join(__dirname, 'android-fake-native.js') });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`${ORIGIN}/index.html`);
  return { context, page, errors };
}

async function settle(page, ms = 350) {
  await page.waitForFunction(() => [...document.images].filter((i) => i.getBoundingClientRect().top < innerHeight).every((i) => i.complete), null, { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(ms);
}
async function shot(page, name, full = false) {
  await settle(page);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: full });
}
/** Длинный снимок: прокрутка внутри #content, поэтому временно вытягиваем окно по высоте. */
async function tallShot(page, name, height) {
  const vp = page.viewportSize();
  const h = height || await page.evaluate(() => {
    const c = document.getElementById('content');
    return Math.min(9000, Math.ceil(c.scrollHeight + (innerHeight - c.clientHeight)));
  });
  await page.setViewportSize({ width: vp.width, height: h });
  await page.waitForTimeout(250);
  await shot(page, name);
  await page.setViewportSize(vp);
  await page.waitForTimeout(150);
}
async function go(page, route, waitSel) {
  await page.evaluate((r) => window.V.go(r), route);
  if (waitSel) await page.waitForSelector(waitSel, { timeout: 10000 });
  await page.waitForFunction(() => !document.querySelector('#content .spinner'), null, { timeout: 10000 }).catch(() => {});
}
const back = (page) => page.evaluate(() => window.__yrmNative.back());
const hOverflow = (page) => page.evaluate(() => {
  const c = document.getElementById('content');
  return Math.max(document.documentElement.scrollWidth - innerWidth, c ? c.scrollWidth - c.clientWidth : 0);
});

async function waitPlaying(page, minT = 1, timeout = 15000) {
  await page.waitForFunction((t) => {
    const a = window.V.player.audio;
    return a && !a.paused && a.currentTime > t;
  }, minT, { timeout });
}

async function login(page) {
  await page.waitForSelector('.login-actions .btn-primary', { timeout: 15000 });
  await page.click('.login-actions .btn-primary');
  await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector('#content .spinner'), null, { timeout: 15000 }).catch(() => {});
}

async function main() {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-android.js'), '--web-only'], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('build-android --web-only failed');
  const server = await mock.start();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/local/bin/chromium', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const { page, errors } = await newPage(browser);
    await page.waitForSelector('.login-actions .btn-primary', { timeout: 15000 });
    const loginText = await page.textContent('#login-screen');
    note(/на этом устройстве/.test(loginText) && !/компьютер/.test(loginText), 'экран входа: «на этом устройстве»');
    await shot(page, 'a01-login');

    if (mode !== 'shots') {
      // Проверка соединения на экране входа.
      await page.click('text=Проверить соединение');
      await page.waitForSelector('.diag-item, .diag-row, .diag li', { timeout: 20000 }).catch(() => {});
      await page.waitForFunction(() => !document.querySelector('.modal .spinner'), null, { timeout: 20000 }).catch(() => {});
      await shot(page, 'a02-diagnostics');
      const diagText = await page.textContent('.modal');
      note(/Android 14/.test(diagText) || /Pixel 7/.test(diagText), 'проверка соединения: сведения об устройстве');
      await page.keyboard.press('Escape');
    }

    // Вход через «Войти через Яндекс» (нативное окно входа подделано).
    await login(page);
    const tokenSaved = await page.evaluate(() => localStorage.getItem('__native.token'));
    note(tokenSaved === 'mock-token', `токен сохранён в нативной части (${tokenSaved})`);
    const leaked = await page.evaluate(() => Object.keys(localStorage).filter((k) => !k.startsWith('__native.')).some((k) => String(localStorage.getItem(k)).includes('mock-token')));
    note(!leaked, 'токена нет в localStorage интерфейса');
    await shot(page, 'b01-home');
    await tallShot(page, 'b01-home-full');
    note((await hOverflow(page)) <= 1, `главная: нет горизонтальной прокрутки (${await hOverflow(page)}px)`);

    // Нижняя навигация.
    const tabs = await page.$$eval('.m-tabbar .m-tab', (els) => els.map((e) => e.textContent.trim()));
    note(tabs.length === 5, `нижняя панель: ${tabs.join(' | ')}`);

    await go(page, '/search?q=Полярная', '.view-search');
    await shot(page, 'b02-search');
    note((await hOverflow(page)) <= 1, 'поиск: без горизонтальной прокрутки');
    const albumId = await page.evaluate(() => {
      const a = document.querySelector('[data-album-id]');
      return a ? a.dataset.albumId : null;
    });
    await go(page, '/radio');
    await shot(page, 'b03-radio');
    await go(page, '/chart');
    await shot(page, 'b04-chart');
    await go(page, '/liked');
    await shot(page, 'b05-liked');
    await go(page, '/collection/playlists');
    await shot(page, 'b06-collection');
    const firstAlbum = await page.evaluate(async () => {
      const t = await window.V.call('chart');
      const tr = t && t.chart && t.chart.tracks && t.chart.tracks[0];
      return tr && tr.track && tr.track.albums && tr.track.albums[0] && tr.track.albums[0].id;
    }).catch(() => null);
    if (firstAlbum || albumId) {
      await go(page, `/album/${firstAlbum || albumId}`);
      await shot(page, 'b07-album');
      if (mode === 'shots') await tallShot(page, 'b07-album-full');
      note((await hOverflow(page)) <= 1, 'альбом: без горизонтальной прокрутки');
    }
    const artistId = await page.evaluate(async () => {
      const t = await window.V.call('chart');
      const tr = t && t.chart && t.chart.tracks && t.chart.tracks[0];
      return tr && tr.track && tr.track.artists && tr.track.artists[0] && tr.track.artists[0].id;
    }).catch(() => null);
    if (artistId) {
      await go(page, `/artist/${artistId}`);
      await shot(page, 'b08-artist');
      note((await hOverflow(page)) <= 1, 'исполнитель: без горизонтальной прокрутки');
    }

    // Воспроизведение: Моя волна.
    await go(page, '/');
    await page.evaluate(() => window.V.player.startStation('user:onyourwave', 'Моя волна'));
    await waitPlaying(page);
    await page.waitForTimeout(1300);
    const media = await page.evaluate(() => window.__native.media.slice(-1)[0]);
    note(media && media.state === 'playing' && media.title && media.duration > 0, `уведомление: «${media && media.title}» — ${media && media.state}, ${media && Math.round(media.duration)} с`);
    await shot(page, 'c01-playing');
    // Кнопки уведомления / гарнитуры.
    await page.evaluate(() => window.__yrmNative.event('media', JSON.stringify({ action: 'pause' })));
    await page.waitForTimeout(300);
    note(await page.evaluate(() => window.V.player.paused), 'кнопка «Пауза» в уведомлении');
    await page.evaluate(() => window.__yrmNative.event('media', JSON.stringify({ action: 'play' })));
    await waitPlaying(page, 0);
    const before = await page.evaluate(() => String(window.V.player.current.id));
    await page.evaluate(() => window.__yrmNative.event('media', JSON.stringify({ action: 'nexttrack' })));
    await page.waitForFunction((b) => String(window.V.player.current.id) !== b, before, { timeout: 8000 });
    note(true, 'кнопка «Следующий» в уведомлении');
    await waitPlaying(page, 0.3);
    await page.evaluate(() => window.__yrmNative.event('media', JSON.stringify({ action: 'seekto', seekTime: 20 })));
    await page.waitForTimeout(400);
    const t20 = await page.evaluate(() => window.V.player.currentTime);
    note(t20 >= 19.5, `перемотка из уведомления (${t20.toFixed(1)} с)`);

    // Мини-плеер → «Сейчас играет».
    await page.tap('.player .pb-meta');
    await page.waitForSelector('.fs-view.shown', { timeout: 5000 });
    await shot(page, 'c02-now-playing');
    await page.tap('.m-np-actions [data-act="lyrics"]').catch(() => {});
    await page.waitForTimeout(800);
    await shot(page, 'c03-now-playing-lyrics');
    await page.tap('.m-np-actions [data-act="lyrics"]').catch(() => {});
    await page.tap('.m-np-actions [data-act="queue"]').catch(() => {});
    await page.waitForTimeout(500);
    await shot(page, 'c04-queue');
    note(await back(page), 'кнопка «Назад» закрывает очередь');
    await page.waitForTimeout(300);
    note(await back(page), 'кнопка «Назад» сворачивает «Сейчас играет»');
    await page.waitForTimeout(400);
    note(!(await page.evaluate(() => window.V.fullscreen.isOpen())), '«Сейчас играет» закрыт');

    // Меню трека — нижний лист.
    await go(page, '/liked', '.track-row');
    const more = await page.$('.track-row .tr-actions .icon-btn');
    if (more) {
      await more.tap();
      await page.waitForSelector('#menu-root .menu', { timeout: 3000 });
      await shot(page, 'c05-track-menu');
      note(await back(page), 'кнопка «Назад» закрывает меню');
    } else note(false, 'кнопка меню трека не найдена');

    // Скачивание: «⋯» → «Скачать», окошко «Загрузки», повтор — «уже скачан», альбом целиком.
    try {
      await go(page, '/liked', '.track-row');
      const openMenu = async () => {
        await page.locator('.track-row .tr-actions .icon-btn').first().tap();
        await page.waitForSelector('#menu-root .menu', { timeout: 3000 });
        await page.locator('#menu-root .menu-item', { hasText: /^\s*Скачать\s*$/ }).first().tap();
      };
      await openMenu();
      await page.waitForSelector('#dl-dock .dl-row.is-done', { timeout: 20000 });
      const d = await page.evaluate(() => window.__native.downloads.slice(-1)[0]);
      note(d && d.format === 'mp3' && d.ranged && d.id3 > 100 && d.flac > 100 && d.mp4 > 100 && /Android/.test(d.ua) && !d.folder,
        `скачан трек: «${d && d.base}.${d && d.format}», теги ${d && d.id3} Б (base64)`);
      await shot(page, 'c07-download-dock');
      const dock = await page.evaluate(() => {
        const el = document.getElementById('dl-dock');
        const r = el.getBoundingClientRect();
        const bar = document.querySelector('.m-tabbar');
        const player = document.querySelector('.player');
        const top = Math.min(bar ? bar.getBoundingClientRect().top : innerHeight, player ? player.getBoundingClientRect().top : innerHeight);
        return { left: r.left, right: r.right, bottom: r.bottom, top, text: el.textContent };
      });
      note(dock.left >= 0 && dock.right <= 393 && dock.bottom <= dock.top + 1 && /Музыка\/Yandex ReMusic/.test(dock.text), `окошко «Загрузки» над плеером и в пределах экрана (${Math.round(dock.left)}…${Math.round(dock.right)}, низ ${Math.round(dock.bottom)} ≤ ${Math.round(dock.top)})`);
      await page.tap('#dl-dock .dl-row.is-done .dl-act');
      await page.waitForTimeout(300);
      note(await page.evaluate(() => window.__native.openedAudio.length === 1), '«Открыть в другом плеере» передаёт файл системе');
      await openMenu();
      await page.waitForSelector('#dl-dock .dl-row.is-skipped', { timeout: 10000 });
      note(await page.evaluate(() => window.__native.downloads.length === 1), 'повторно тот же трек не качается («уже скачан»)');
      await page.tap('#dl-dock .dl-close');
      if (firstAlbum || albumId) {
        await go(page, `/album/${firstAlbum || albumId}`, '.dl-header-btn');
        const n = await page.$$eval('.track-row', (els) => els.length);
        await page.tap('.dl-header-btn');
        await page.waitForFunction((k) => document.querySelectorAll('#dl-dock .dl-row.is-done, #dl-dock .dl-row.is-skipped, #dl-dock .dl-row.is-error').length >= k, n, { timeout: 30000 });
        const al = await page.evaluate(() => window.__native.downloads.slice(1));
        const errs = await page.$$eval('#dl-dock .dl-row.is-error .dl-err', (els) => els.map((e) => e.textContent));
        note(al.length >= 1 && al.every((x) => x.folder && /^\d{2}\. /.test(x.base)) && !errs.length, `альбом: ${al.length} треков в папку «${al[0] && al[0].folder}»${errs.length ? `, ошибки: ${errs.join('; ')}` : ''}`);
        await shot(page, 'c08-download-album');
        await page.tap('#dl-dock .dl-close');
      }
    } catch (e) {
      note(false, `скачивание: ${String(e.message).split('\n')[0]}`);
    }

    // Офлайн: «⋯» → «Сохранить офлайн», раздел «Офлайн», копия играет без сети.
    try {
      await go(page, '/liked', '.track-row');
      await page.locator('.track-row .tr-actions .icon-btn').first().tap();
      await page.waitForSelector('#menu-root .menu', { timeout: 3000 });
      await page.locator('#menu-root .menu-item', { hasText: 'Сохранить офлайн' }).first().tap();
      await page.waitForFunction(() => window.V.offline.stats().count === 1, null, { timeout: 20000 });
      const o = await page.evaluate(() => window.__native.offline.slice(-1)[0]);
      await page.tap('#dl-dock .dl-close').catch(() => {});
      await go(page, '/collection/playlists', '.off-card');
      await shot(page, 'c09-offline-card');
      await go(page, '/offline', '.view-offline .track-row');
      await page.evaluate(() => window.V.offline._setNet(true));
      await page.locator('.view-offline .track-row').first().tap();
      await page.waitForFunction(() => window.V.player.stream && window.V.player.stream.offline && !window.V.player.audio.paused, null, { timeout: 10000 });
      const tab = await page.evaluate(() => (document.querySelector('.m-tab.active') || {}).dataset.tab);
      await shot(page, 'c10-offline-mode');
      await page.evaluate(() => window.V.offline._setNet(false));
      note(o && o.quality === 'compact' && !o.folder && o.size > 1000 && tab === 'collection', `офлайн: трек сохранён (${o && o.format}, ${o && o.size} Б, качество ${o && o.quality}), раздел «Офлайн» во вкладке «${tab}», играет копия без сети`);
    } catch (e) {
      note(false, `офлайн: ${String(e.message).split('\n')[0]}`);
      await shot(page, 'c19-fail-offline').catch(() => {});
    }

    // Подмена треков: недоступный трек с SoundCloud и окно «Подменить трек…» на телефоне.
    try {
      note(await page.evaluate(() => typeof window.yrm.ext === 'function'), 'другие платформы подключены (window.yrm.ext)');
      await page.evaluate(() => window.V.settings.patch('replace', { source: 'soundcloud' }));
      await go(page, '/album/32', '.track-row[data-track-id="3207"]');
      await page.tap('.track-row[data-track-id="3207"] .tr-main');
      await page.waitForFunction(() => window.V.player.stream && window.V.player.stream.ext && window.V.player.audio.currentTime > 0.5, null, { timeout: 15000 });
      note(true, 'недоступный в Яндексе трек играет с SoundCloud');
      if (await page.evaluate(() => window.V.fullscreen.isOpen())) await back(page);
      await go(page, '/album/31', '.track-row[data-track-id="3105"]');
      await page.tap('.track-row[data-track-id="3105"] .tr-actions .icon-btn');
      await page.waitForSelector('#menu-root .menu', { timeout: 3000 });
      await page.locator('#menu-root .menu-item', { hasText: 'Подменить трек' }).first().tap();
      await page.waitForSelector('.rp-modal .rp-item', { timeout: 8000 });
      await shot(page, 'c06-replace-picker');
      const ov = await page.evaluate(() => {
        const m = document.querySelector('.rp-modal');
        const r = m.getBoundingClientRect();
        return { x: Math.max(0, Math.round(r.right - innerWidth), Math.round(-r.left)), inner: m.querySelector('.modal-body').scrollWidth - m.querySelector('.modal-body').clientWidth };
      });
      note(ov.x <= 1 && ov.inner <= 1, `окно подмены помещается в экран (${ov.x}/${ov.inner} px)`);
      note(await back(page), 'кнопка «Назад» закрывает окно подмены');
    } catch (e) {
      note(false, `подмена треков: ${String(e.message).split('\n')[0]}`);
    } finally {
      await page.evaluate(() => {
        window.V.settings.set('replace', { source: 'off', auto: true, missing: true });
        window.V.settings.set('replacements', {});
      }).catch(() => {});
    }

    // Настройки.
    await go(page, '/settings', '.set-body');
    await shot(page, 'd01-settings');
    if (mode === 'shots') await tallShot(page, 'd01-settings-full');
    const setText = await page.textContent('.set-body');
    note(!/Горячие клавиши/.test(setText) && !/Discord/.test(setText), 'настройки: без горячих клавиш и Discord');
    note(/Android 14/.test(setText) && /Keystore/.test(setText), 'настройки: «О программе» для Android');
    note((await hOverflow(page)) <= 1, 'настройки: без горизонтальной прокрутки');
    await page.evaluate(() => window.V.panels.openEq());
    await page.waitForSelector('.modal-eq', { timeout: 3000 });
    await shot(page, 'd02-eq');
    note(await back(page), 'кнопка «Назад» закрывает окно');
    await page.evaluate(() => window.V.support.networkDialog());
    await page.waitForSelector('.net-dialog', { timeout: 3000 });
    await shot(page, 'd03-network');
    await back(page);
    // Имя и аватарка: окно снизу, кадрирование пальцем.
    await page.evaluate(() => window.V.profile.edit());
    await page.waitForSelector('.modal-profile .pf-stage', { timeout: 3000 });
    const pf = await page.evaluate(() => {
      const r = document.querySelector('.modal-profile').getBoundingClientRect();
      return { w: Math.round(r.width), vw: window.innerWidth, hint: document.querySelector('.modal-profile .pf-hint').textContent };
    });
    await shot(page, 'd04-profile');
    note(pf.w <= pf.vw && /нажмите на круг/.test(pf.hint), `«Имя и аватарка» на телефоне: ширина ${pf.w}/${pf.vw}, «${pf.hint}»`);
    await back(page);

    // Кнопка «Назад» по истории и выход на главную.
    await go(page, '/radio');
    await go(page, '/chart');
    note(await back(page), '«Назад»: на предыдущий экран');
    const cur = await page.evaluate(() => window.V.router.current().path);
    note(cur === '/radio', `после «Назад» открыт ${cur}`);
    let guard = 0;
    while ((await back(page)) && guard < 40) guard += 1;
    const atHome = await page.evaluate(() => window.V.router.current().path);
    note(atHome === '/', `«Назад» доходит до главной и сворачивает приложение (${atHome})`);

    note(errors.length === 0, `ошибки консоли: ${errors.length ? errors.join(' || ') : 'нет'}`);
    const log = await page.evaluate(() => window.__native.log.join('\n'));
    fs.writeFileSync(path.join(OUT, 'native.log'), log);
    note(!/mock-token/.test(log), 'токена нет в журнале');
  } finally {
    await browser.close();
    server.close();
  }
  console.log(problems.length ? `\nПРОБЛЕМЫ: ${problems.length}\n- ${problems.join('\n- ')}` : '\nВсё в порядке');
  process.exit(problems.length ? 1 : 0);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(2);
  });
}

module.exports = { newPage, login, waitPlaying, go, shot, tallShot, settle, mock, OUT, ROOT };
