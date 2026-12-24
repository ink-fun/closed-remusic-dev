'use strict';

/*
 * Сквозной тест интерфейса против мок-сервера (Playwright + Electron).
 * Запуск (Linux без дисплея): xvfb-run node test/e2e.js
 * Нужен пакет playwright (npm i -D playwright) — в приложение он не входит.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const { _electron: electron } = require('playwright');
const mock = require('./mock-server');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'out');
const ELECTRON = process.env.YRM_TEST_ELECTRON || require(path.join(ROOT, 'node_modules', 'electron'));
const only = process.argv.slice(2);

fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const results = [];
const note = (ok, what) => {
  results.push(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  if (!ok) problems.push(what);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
};

const MOCK_ENV = {
  YRM_API_BASE: 'https://127.0.0.1:8443/api',
  YRM_OAUTH_BASE: 'https://127.0.0.1:8443/oauth',
  YRM_LOGIN_INFO_URL: 'https://127.0.0.1:8443/login/info',
  YRM_NET_PROBE_URLS: 'https://127.0.0.1:8443/generate_204',
  YRM_INSECURE_TLS: '1',
  YRM_SOURCES_BASE: 'https://127.0.0.1:8443/ext',
};

async function launch(profile, env = {}) {
  const app = await electron.launch({
    executablePath: ELECTRON,
    args: ['--no-sandbox', '--disable-dev-shm-usage', ...(process.env.YRM_TEST_ARGS || '').split(' ').filter(Boolean), ROOT],
    cwd: ROOT,
    env: {
      ...process.env,
      YRM_USER_DATA: profile,
      ...MOCK_ENV,
      ...env,
    },
    timeout: 30000,
  });
  const logFile = fs.createWriteStream(path.join(OUT, `main-${path.basename(profile)}.log`), { flags: 'a' });
  app.process().stdout.on('data', (d) => logFile.write(d));
  app.process().stderr.on('data', (d) => logFile.write(d));
  const page = await app.firstWindow();
  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`${m.text()}${m.location() && m.location().url ? ` [${m.location().url}]` : ''}`);
  });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
  await page.waitForLoadState('domcontentloaded');
  return { app, page, consoleErrors };
}

async function settle(page, ms = 400) {
  await page.waitForFunction(() => [...document.images].filter((i) => i.getBoundingClientRect().top < innerHeight).every((i) => i.complete), null, { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

async function shot(page, name) {
  await settle(page);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

async function go(page, route, waitSel) {
  await page.evaluate((r) => window.V.go(r), route);
  if (waitSel) await page.waitForSelector(waitSel, { timeout: 10000 });
  await page.waitForFunction(() => !document.querySelector('#content .spinner'), null, { timeout: 10000 }).catch(() => {});
}

const audioState = (page) => page.evaluate(() => {
  const p = window.V.player;
  return { t: p.audio.currentTime, paused: p.audio.paused, title: p.current && p.current.title, id: p.current && String(p.current.id), src: p.audio.currentSrc, graph: !!p.graph };
});

async function waitPlaying(page, minT = 1.2, timeout = 15000) {
  await page.waitForFunction((m) => window.V.player.audio.currentTime > m && !window.V.player.audio.paused, minT, { timeout });
}

async function stats() {
  return JSON.parse(JSON.stringify(mock.stats));
}

// ---------- Сценарий 1: вход по коду и основные экраны ----------

async function scenarioMain() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-main-'));
  const { app, page, consoleErrors } = await launch(profile);
  try {
    await page.waitForSelector('#login-screen:not([hidden]) .login-actions', { timeout: 15000 });
    await shot(page, '01-login');
    const h1 = await page.textContent('.login-main h1');
    const logoOk = await page.$eval('.login-logo .logo-mark svg', (e) => e.getBoundingClientRect().width >= 60).catch(() => false);
    note(h1 === 'ReMusic' && logoOk, `экран входа: «${h1}», логотип-цветок: ${logoOk}`);
    const title = await page.title();
    note(title === 'ReMusic', `заголовок окна: ${title}`);

    // Проверка соединения прямо с экрана входа
    await page.getByRole('button', { name: 'Проверить соединение', exact: true }).click();
    await page.waitForSelector('.modal .diag-item', { timeout: 15000 });
    const diag = await page.$$eval('.modal .diag-item', (els) => els.map((e) => `${e.classList.contains('ok') ? '✓' : '✗'} ${e.textContent}`));
    const verdictOk = await page.$eval('.modal .diag-verdict', (e) => e.classList.contains('ok'));
    await shot(page, '01b-diagnostics');
    note(diag.length === 6 && diag.every((d) => d.startsWith('✓')) && verdictOk, `диагностика: ${diag.join(' | ')}`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal', { state: 'detached', timeout: 3000 });

    // Настройки сети: неверный адрес прокси отклоняется, режим и защищённый DNS сохраняются
    await page.getByRole('button', { name: 'Настройки сети', exact: true }).click();
    await page.waitForSelector('.modal .net-dialog input[aria-label="Прокси-сервер"]', { timeout: 5000 });
    const initial = await page.evaluate(() => ({
      mode: document.querySelector('.modal .net-option input[type=radio]:checked').value,
      doh: document.querySelector('.modal input[aria-label="Защищённый DNS"]').checked,
    }));
    note(initial.mode === 'system' && initial.doh, `сеть по умолчанию: ${initial.mode}, защищённый DNS: ${initial.doh}`);
    await page.locator('.modal').getByLabel('Через прокси-сервер').check();
    await page.fill('.modal input[aria-label="Прокси-сервер"]', 'user:pass@1.2.3.4:8080');
    await page.locator('.modal').getByRole('button', { name: 'Сохранить и проверить' }).click();
    await page.waitForSelector('.modal .diag-verdict.bad', { timeout: 5000 });
    const proxyErr = await page.textContent('.modal .diag-verdict.bad');
    await shot(page, '01c-network');
    note(/логином и паролем/.test(proxyErr), `прокси с паролем отклонён: «${proxyErr}»`);
    await page.locator('.modal').getByLabel('Напрямую, без прокси').check();
    await page.locator('.modal .net-doh:not(.net-ya-only)').click();
    await page.locator('.modal').getByRole('button', { name: 'Сохранить и проверить' }).click();
    await page.waitForSelector('.modal .diag-verdict.ok', { timeout: 15000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal', { state: 'detached', timeout: 3000 });
    await page.getByRole('button', { name: 'Настройки сети', exact: true }).click();
    await page.waitForSelector('.modal .net-option.active', { timeout: 5000 });
    await page.waitForTimeout(200);
    const saved = await page.evaluate(() => ({
      mode: document.querySelector('.modal .net-option input[type=radio]:checked').value,
      doh: document.querySelector('.modal input[aria-label="Защищённый DNS"]').checked,
    }));
    note(saved.mode === 'direct' && !saved.doh, `режим «Напрямую» и выключенный DNS сохранены (${saved.mode}, ${saved.doh})`);
    await page.locator('.modal').getByLabel('Как в системе').check();
    await page.locator('.modal .net-doh:not(.net-ya-only)').click();
    await page.locator('.modal').getByRole('button', { name: 'Сохранить и проверить' }).click();
    await page.waitForSelector('.modal .diag-verdict.ok', { timeout: 15000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal', { state: 'detached', timeout: 3000 });

    await page.getByRole('button', { name: 'Войти по коду' }).click();
    await page.waitForSelector('.login-code', { timeout: 10000 });
    const code = await page.textContent('.login-code');
    await shot(page, '02-device-code');
    note(/kz4m7qpd/i.test(code.replace(/\W/g, '')), `код устройства показан (${code.trim()})`);

    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 30000 });
    note(true, 'вход по коду завершился, главный экран открыт');
    await page.waitForSelector('.wave-hero', { timeout: 10000 });
    await page.waitForSelector('.view-home .shelf .card', { timeout: 10000 });
    await page.waitForSelector('.view-home .track-row', { timeout: 10000 });
    await shot(page, '03-home');
    await page.evaluate(() => { document.getElementById('content').scrollTop = 900; });
    await shot(page, '03b-home-more');
    await page.evaluate(() => { document.getElementById('content').scrollTop = 0; });
    const homeSections = await page.$$eval('.view-home .section-title', (els) => els.map((e) => e.textContent));
    note(homeSections.length >= 5, `разделы главной: ${homeSections.join(' | ')}`);

    // Моя волна
    await page.click('.wave-play');
    await waitPlaying(page);
    let a = await audioState(page);
    note(a.t > 1, `Моя волна играет: «${a.title}», t=${a.t.toFixed(1)}`);
    await page.waitForTimeout(1200);
    await shot(page, '04-wave-playing');
    const fb = (await stats()).feedback.map((f) => f.type);
    note(fb.includes('radioStarted') && fb.includes('trackStarted'), `обратная связь волны: ${[...new Set(fb)].join(', ')}`);

    // Следующий трек и статистика
    const before = a.id;
    await page.click('button[aria-label="Следующий трек"]');
    await page.waitForFunction((id) => window.V.player.current && String(window.V.player.current.id) !== id, before, { timeout: 8000 });
    await waitPlaying(page, 0.5);
    a = await audioState(page);
    note(a.id !== before, `переключение на следующий трек: «${a.title}»`);
    const st1 = await stats();
    note(st1.playAudio.length >= 1, `play-audio отправлен (${st1.playAudio.length})`);
    note(st1.feedback.some((f) => f.type === 'skip'), 'skip отправлен в волну');

    // Поиск через строку сверху
    await page.click('.topbar input');
    await page.keyboard.type('ночь', { delay: 30 });
    await page.waitForSelector('.search-all', { timeout: 10000 });
    await page.waitForSelector('.search-best .card', { timeout: 10000 });
    await shot(page, '05-search');
    const best = await page.textContent('.search-best .card');
    note(/Полярная ночь/.test(best), 'поиск: лучший результат — исполнитель');
    await page.getByRole('tab', { name: 'Треки' }).click().catch(async () => page.click('text=Треки'));
    await page.waitForSelector('.result-count', { timeout: 10000 });
    const rowsBefore = await page.$$eval('#content .track-row', (r) => r.length);
    const moreBtn = page.getByRole('button', { name: 'Показать ещё' });
    if (await moreBtn.count()) {
      await moreBtn.click();
      await page.waitForFunction((n) => document.querySelectorAll('#content .track-row').length > n, rowsBefore, { timeout: 8000 });
    }
    const rowsAfter = await page.$$eval('#content .track-row', (r) => r.length);
    note(rowsAfter > rowsBefore, `поиск: «Показать ещё» догрузил треки (${rowsBefore} → ${rowsAfter})`);

    // Альбом с двумя дисками
    await go(page, '/album/11', '.view-album .track-row');
    await shot(page, '06-album');
    const discs = await page.$$eval('.disc-head', (e) => e.length);
    note(discs === 2, `альбом: заголовки дисков (${discs})`);
    await page.click('.view-album .ph-actions .btn-play, .view-album .ph-actions button[aria-label="Слушать"]').catch(() => {});
    await page.waitForFunction(() => window.V.player.context && window.V.player.context.key === 'album:11', null, { timeout: 8000 }).catch(() => {});
    a = await audioState(page);
    note(a.title === 'Северное сияние', `альбом запущен: «${a.title}»`);
    await waitPlaying(page, 0.5);

    // Исполнитель
    await go(page, '/artist/1', '.view-artist .track-row');
    await shot(page, '07-artist');
    const artistSecs = await page.$$eval('.view-artist .section-title', (els) => els.map((e) => e.textContent));
    note(artistSecs.length >= 4, `исполнитель: ${artistSecs.join(' | ')}`);

    // Свой плейлист
    await go(page, '/playlist/1000001/1005', '.view-playlist .track-row');
    await shot(page, '08-playlist');
    const kicker = await page.textContent('.view-playlist .ph-kicker').catch(() => '');
    note(/Ваш плейлист/.test(kicker), `плейлист: «${kicker}»`);

    // Мне нравится
    await go(page, '/liked', '.view-liked .track-row');
    await page.waitForFunction(() => !document.querySelector('.view-liked .spinner'), null, { timeout: 10000 });
    await shot(page, '09-liked');
    const likedMeta = await page.textContent('.view-liked .ph-meta');
    note(/38/.test(likedMeta), `мне нравится: ${likedMeta}`);
    await page.fill('.input-filter', 'ночь');
    await page.waitForTimeout(500);
    const filtered = await page.$$eval('.view-liked .track-row', (r) => r.length);
    note(filtered > 0 && filtered < 38, `фильтр любимых: ${filtered}`);
    await page.fill('.input-filter', '');

    // Радио и чарт
    await go(page, '/radio', '.view-radio .station-card');
    await shot(page, '10-radio');
    const stCount = await page.$$eval('.station-card', (e) => e.length);
    note(stCount > 15, `радио: станций ${stCount}`);
    await go(page, '/chart', '.view-chart .track-row');
    await shot(page, '11-chart');
    await page.getByRole('tab', { name: 'Мир' }).click().catch(async () => page.click('.tabs >> text=Мир'));
    await page.waitForFunction(() => /Мировой/.test(document.querySelector('.view-chart h1') ? document.querySelector('.view-chart h1').textContent : ''), null, { timeout: 8000 }).catch(() => {});
    const chartTitle = await page.textContent('.view-chart h1').catch(() => '');
    note(/Мировой/.test(chartTitle), `чарт: переключение вкладки → «${chartTitle}»`);

    // Очередь
    await page.click('button[aria-label="Очередь"]');
    await page.waitForSelector('#side-panel:not([hidden]) .q-row', { timeout: 8000 });
    await shot(page, '12-queue');
    const qRows = await page.$$eval('.q-row', (e) => e.length);
    note(qRows >= 10, `очередь: ${qRows} строк`);

    // Текст песни
    await page.evaluate(() => { window.V.player.audio.currentTime = 52; });
    await page.click('button[aria-label="Текст песни"]');
    await page.waitForSelector('#side-panel .ly-line, #side-panel .lyrics.plain', { timeout: 8000 });
    await page.waitForTimeout(1500);
    await shot(page, '13-lyrics');
    const activeLine = await page.$eval('#side-panel .ly-line.active', (e) => e.textContent).catch(() => '');
    note(!!activeLine, `синхронный текст: активная строка «${activeLine}»`);

    // Эквалайзер
    await page.click('button[aria-label="Эквалайзер"]');
    await page.waitForSelector('.modal .eq', { timeout: 5000 });
    const sw = page.locator('.modal .switch');
    await sw.first().click();
    const sel = page.locator('.modal select');
    if (await sel.count()) await sel.first().selectOption({ index: 2 }).catch(() => {});
    await page.waitForTimeout(800);
    await shot(page, '14-eq');
    const t0 = (await audioState(page)).t;
    await page.waitForTimeout(2000);
    a = await audioState(page);
    note(a.graph && a.t > t0 + 1 && !a.paused, `с эквалайзером звук идёт (граф: ${a.graph}, ${t0.toFixed(1)} → ${a.t.toFixed(1)})`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal', { state: 'detached', timeout: 3000 }).catch(() => {});

    // Лайк из плеера
    const likedBefore = (await stats()).routes['POST /api/users/:n/likes/tracks/add-multiple'] || 0;
    const wasLiked = await page.evaluate(() => window.V.lib.isLiked(window.V.player.current));
    await page.click('#player .like-btn');
    await page.waitForTimeout(800);
    const s2 = await stats();
    const likeCalls = (s2.routes['POST /api/users/:n/likes/tracks/add-multiple'] || 0) + (s2.routes['POST /api/users/:n/likes/tracks/remove'] || 0);
    note(likeCalls > likedBefore, `лайк из плеера (было: ${wasLiked ? 'в любимых' : 'нет'})`);

    // Настройки
    await page.click('#side-panel button[aria-label="Закрыть панель"]').catch(() => {});
    await go(page, '/settings', '.view-settings .settings-group');
    await shot(page, '15-settings');
    const cats = await page.$$eval('.set-nav-item', (els) => els.map((e) => e.textContent.trim()));
    note(['Стиль интерфейса', 'Главное меню', 'Полноэкранный текст', 'Бета-функции'].every((c) => cats.includes(c)), `разделы настроек: ${cats.join(' | ')}`);

    // Главное меню → фон «Пульсация»: палитра, источник и сила
    await go(page, '/settings?section=main', '#set-main .main-bg-seg');
    await page.waitForTimeout(400);
    const navActive = await page.$eval('.set-nav-item.active', (e) => e.dataset.cat).catch(() => '');
    note(navActive === 'main', `ссылка ?section=main открывает «Главное меню» (активен пункт ${navActive})`);
    const paletteHidden = !(await page.$('#set-main .pulse-palette'));
    await page.locator('#set-main .main-bg-seg button', { hasText: 'Пульсация' }).click();
    await page.waitForSelector('#set-main .pulse-palette', { state: 'visible', timeout: 3000 });
    const swatches = await page.$$eval('#set-main .pulse-swatch', (els) => els.map((e) => e.textContent.trim()));
    const srcSeg = await page.$$eval('#set-main .setting-row', (rows) => rows.filter((r) => /Реагирует на/.test(r.textContent)).map((r) => [...r.querySelectorAll('.seg button')].map((b) => b.textContent).join(',')).join(''));
    note(paletteHidden && swatches.join(',') === 'Красный,Фиолетовый,Розовый,Авто' && /Бас/.test(srcSeg), `пульсация: палитра (${swatches.join(', ')}) и источник (${srcSeg}) появляются после выбора фона`);
    await page.locator('#set-main .pulse-swatch', { hasText: 'Красный' }).click();
    const red = await page.evaluate(() => window.V.pulse.color());
    await page.locator('#set-main .pulse-swatch', { hasText: 'Авто' }).click();
    await page.waitForFunction(() => !!window.V.pulse.coverColor(), null, { timeout: 8000 }).catch(() => {});
    const auto = await page.evaluate(() => ({ cover: window.V.pulse.coverColor(), color: window.V.pulse.color() }));
    note(red === '#ff3b4e' && /^#[0-9a-f]{6}$/.test(auto.cover || '') && auto.color === auto.cover, `цвет пульсации: красный ${red}, авто (обложка) ${auto.cover}`);
    await waitPlaying(page, 0.2).catch(() => {});
    await page.waitForTimeout(900); // вспышка от выбора цвета успевает погаснуть — меряем только такт
    const samples = [];
    for (let i = 0; i < 30; i++) {
      samples.push(await page.evaluate(() => window.V.pulse.state()));
      await page.waitForTimeout(100);
    }
    const ops = samples.map((x) => x.opacity);
    const range = Math.max(...ops) - Math.min(...ops);
    note(samples.every((x) => x.enabled) && samples.some((x) => x.running) && range > 0.25, `пульсация в такт: яркость ${Math.min(...ops).toFixed(2)}–${Math.max(...ops).toFixed(2)}, анализатор: ${samples.some((x) => x.analyser)}`);
    // Снимок на пике вспышки (shot() ждёт загрузки картинок, за это время вспышка гаснет).
    const peakShot = async (name) => {
      await settle(page);
      await page.evaluate(() => window.V.pulse.flash());
      await page.waitForTimeout(50);
      await page.screenshot({ path: path.join(OUT, `${name}.png`) });
    };
    await peakShot('15b-settings-pulse');
    await go(page, '/album/11', '.view-album .track-row');
    await page.waitForTimeout(800);
    await peakShot('15c-pulse-album');

    // Фон окна: размытая обложка, свой цвет, своя картинка
    await page.evaluate(() => window.V.settings.patch('mainBg', { mode: 'cover' }));
    await page.waitForFunction(() => document.querySelector('#bg-layer .bg-cover.loaded') && !document.body.classList.contains('pulse-on'), null, { timeout: 6000 }).catch(() => {});
    const coverBg = await page.evaluate(() => ({ loaded: !!document.querySelector('#bg-layer .bg-cover.loaded'), custom: document.body.classList.contains('bg-custom'), pulse: window.V.pulse.active() }));
    note(coverBg.loaded && coverBg.custom && !coverBg.pulse, `фон «Обложка трека»: картинка ${coverBg.loaded}, пульсация отключилась: ${!coverBg.pulse}`);
    await shot(page, '15d-bg-cover');
    await go(page, '/settings?section=main', '#set-main .main-bg-seg');
    await page.locator('#set-main .main-bg-seg button', { hasText: 'Своя картинка' }).click();
    await page.waitForSelector('#set-main .set-image', { timeout: 3000 });
    let picked = false;
    try {
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 4000 }),
        page.locator('#set-main .set-image .btn', { hasText: 'Выбрать картинку' }).click(),
      ]);
      await chooser.setFiles(path.join(ROOT, 'build', 'icon.png'));
      picked = true;
    } catch (e) {
      console.log('filechooser:', e.message);
    }
    await page.waitForFunction(() => /blob:/.test(document.querySelector('#bg-layer .bg-image').style.backgroundImage), null, { timeout: 6000 }).catch(() => {});
    const imgBg = await page.evaluate(() => ({ url: document.querySelector('#bg-layer .bg-image').style.backgroundImage, thumb: !document.querySelector('#set-main .set-thumb').classList.contains('empty') }));
    note(picked && /blob:/.test(imgBg.url) && imgBg.thumb, `фон «Своя картинка»: файл выбран (${picked}), превью: ${imgBg.thumb}`);
    await shot(page, '15e-bg-image');
    await page.locator('#set-main .main-bg-seg button', { hasText: 'Цвет' }).click();
    await page.locator('#set-main .set-swatch').nth(1).click();
    await page.waitForTimeout(300);
    const colorBg = await page.evaluate(() => getComputedStyle(document.querySelector('#bg-layer .bg-fill')).backgroundColor);
    note(colorBg === 'rgb(29, 42, 68)', `фон «Цвет»: ${colorBg}`);
    await shot(page, '15f-bg-color');
    await page.locator('#set-main .main-bg-seg button', { hasText: 'Стандартный' }).click();
    await page.waitForTimeout(300);
    const plain = await page.evaluate(() => ({ pulse: document.body.classList.contains('pulse-on'), custom: document.body.classList.contains('bg-custom'), layer: document.getElementById('bg-layer').hidden }));
    note(!plain.pulse && !plain.custom && plain.layer, 'фон «Стандартный» возвращает обычный вид');

    // Полноэкранный режим: клик по обложке в плеере
    await page.evaluate(() => { window.V.player.audio.currentTime = 45; });
    await page.click('#player .pb-cover');
    await page.waitForSelector('#fs-view.shown', { timeout: 4000 });
    await page.waitForSelector('#fs-view .fs-line.active', { timeout: 8000 });
    await page.waitForTimeout(1400);
    await shot(page, '21-fullscreen');
    const fsInfo = await page.evaluate(() => {
      const v = document.getElementById('fs-view');
      const act = v.querySelector('.fs-line.active');
      const box = v.querySelector('.fs-lyrics').getBoundingClientRect();
      const r = act.getBoundingClientRect();
      const art = v.querySelector('.fs-art').getBoundingClientRect();
      return { title: v.querySelector('.fs-title').textContent, line: act.textContent, pos: (r.top + r.height / 2 - box.top) / box.height, art: art.width, lyricsLeft: box.left };
    });
    note(fsInfo.line && fsInfo.pos > 0.25 && fsInfo.pos < 0.6 && fsInfo.art > 300 && fsInfo.lyricsLeft > 500, `полноэкранный режим: «${fsInfo.title}», обложка ${Math.round(fsInfo.art)} px, текущая строка «${fsInfo.line}» на ${Math.round(fsInfo.pos * 100)}% высоты`);
    // Клик по строке — перемотка к ней
    const seekTo = await page.evaluate(() => {
      const ls = [...document.querySelectorAll('#fs-view .fs-line:not(.gap)')];
      const i = Math.min(ls.length - 1, [...ls].findIndex((x) => x.classList.contains('active')) + 3);
      ls[i].click();
      return ls[i].textContent;
    });
    await page.waitForTimeout(1200);
    const afterSeek = await page.$eval('#fs-view .fs-line.active', (e) => e.textContent).catch(() => '');
    note(afterSeek === seekTo, `клик по строке перематывает к ней («${seekTo}»)`);
    // Оформление: цвет обложки, по центру, без размытия
    await page.evaluate(() => window.V.settings.patch('fs', { textColor: 'cover', align: 'center', size: 48, bg: 'color', color: '#101828' }));
    await page.waitForTimeout(900);
    await shot(page, '21b-fullscreen-custom');
    const fsLook = await page.evaluate(() => {
      const v = document.getElementById('fs-view');
      return { align: getComputedStyle(v.querySelector('.fs-line')).textAlign, size: getComputedStyle(v.querySelector('.fs-lyrics')).fontSize, color: getComputedStyle(v.querySelector('.fs-line.active')).color, bg: getComputedStyle(v.querySelector('.fs-bg-fill')).backgroundColor };
    });
    note(fsLook.align === 'center' && fsLook.size === '48px' && fsLook.color !== 'rgb(255, 255, 255)' && fsLook.bg === 'rgb(16, 24, 40)', `настройки полноэкранного текста применяются: ${JSON.stringify(fsLook)}`);
    await page.evaluate(() => window.V.settings.patch('fs', { lyrics: false }));
    await page.waitForTimeout(500);
    await shot(page, '21c-fullscreen-cover-only');
    await page.evaluate(() => window.V.settings.set('fs', window.V.settings.defaults('fs')));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    const fsClosed = await page.evaluate(() => !window.V.fullscreen.isOpen() && !document.body.classList.contains('fs-open'));
    await page.keyboard.press('KeyF');
    await page.waitForTimeout(400);
    const fsByKey = await page.evaluate(() => window.V.fullscreen.isOpen());
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    note(fsClosed && fsByKey && !(await page.evaluate(() => window.V.fullscreen.isOpen())), 'полноэкранный режим: Esc закрывает, F открывает');

    // Бета: летающий текст — отдельное окно поверх всех окон в углу экрана
    const overlayPage = async () => {
      for (let i = 0; i < 60; i++) {
        const w = app.windows().find((p) => p.url().endsWith('overlay.html'));
        if (w) return w;
        await page.waitForTimeout(150);
      }
      return null;
    };
    const overlayGeo = () => app.evaluate(({ BrowserWindow, screen }) => {
      const all = BrowserWindow.getAllWindows();
      const w = all.find((x) => !x.isDestroyed() && x.webContents.getURL().endsWith('overlay.html'));
      if (!w) return { exists: false, visible: false };
      const main = all.find((x) => x !== w && x.webContents.getURL().endsWith('index.html'));
      const a = screen.getDisplayMatching(main.getBounds()).workArea;
      const b = w.getBounds();
      return { exists: true, visible: w.isVisible(), top: w.isAlwaysOnTop(), focusable: w.isFocusable(), right: a.x + a.width - (b.x + b.width), bottom: a.y + a.height - (b.y + b.height), left: b.x - a.x };
    });
    const overlayState = (ov) => ov.evaluate(() => {
      const s = window.__fl.state();
      const act = document.querySelector('.fl-line.active');
      const box = document.getElementById('fl').getBoundingClientRect();
      const r = act ? act.getBoundingClientRect() : null;
      return { ...s, pos: r ? (r.top + r.height / 2 - box.top) / box.height : -1, boxRight: innerWidth - box.right, boxLeft: box.left, boxBottom: innerHeight - box.bottom };
    });
    await page.evaluate(() => { window.V.player.audio.currentTime = 45; window.V.settings.patch('floatLyrics', { enabled: true }); });
    const ov = await overlayPage();
    if (ov) await ov.waitForFunction(() => window.__fl && window.__fl.state().visible && window.__fl.state().active >= 0, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(900);
    const fl = ov ? await overlayState(ov) : { visible: false, text: '', color: '', pos: -1 };
    const flLum = fl.color ? await page.evaluate((c) => window.V.color.luminance(c), fl.color) : 0;
    const g1 = await overlayGeo();
    const monitorList = await page.evaluate(() => window.yrm.overlay.displays());
    note(Array.isArray(monitorList) && monitorList.length >= 1 && monitorList.every((d) => Number.isFinite(d.id) && d.bounds.width > 0),
      `летающий текст: список мониторов (${Array.isArray(monitorList) ? monitorList.length : 0})`);
    const inCorner = (g, side) => g.visible && Math.abs((side === 'left' ? g.left : g.right) - 16) <= 2 && Math.abs(g.bottom - 16) <= 2;
    note(fl.visible && fl.text && flLum >= 0.4 && fl.pos > 0.45 && fl.pos < 0.8, `летающий текст: «${fl.text}», цвет ${fl.color} (яркость ${flLum.toFixed(2)}), строка на ${Math.round(fl.pos * 100)}%`);
    note(inCorner(g1, 'right') && g1.top && !g1.focusable && Math.abs(fl.boxRight - 8) <= 1 && Math.abs(fl.boxBottom - 8 - fl.lift) <= 1,
      `летающий текст: своё окно поверх всех в правом нижнем углу экрана (отступы ${g1.right}/${g1.bottom} + 8 px, подъём над плеером ${fl.lift} px)`);
    // Текст идёт по своим часам и после того, как приложение свернули.
    const playedBefore = fl.time;
    const minimized = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('index.html'));
      w.minimize();
      return new Promise((r) => setTimeout(() => r(w.isMinimized()), 700));
    });
    await page.waitForTimeout(900);
    const flMin = ov ? await overlayState(ov) : {};
    const gMin = await overlayGeo();
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('index.html')); w.restore(); w.focus(); });
    await page.waitForTimeout(600);
    note(gMin.visible && flMin.visible && flMin.time - playedBefore > 1 && (!minimized || flMin.lift === 0),
      `летающий текст идёт при свёрнутом приложении (строка «${flMin.text}», ${minimized ? 'окно свёрнуто, без подъёма' : 'без оконного менеджера окно не сворачивается'})`);
    if (ov) await ov.screenshot({ path: path.join(OUT, '24-float-lyrics-overlay.png'), omitBackground: true }).catch(() => {});
    await shot(page, '24-float-lyrics');
    await page.evaluate(() => window.V.settings.patch('floatLyrics', { background: true, side: 'left', size: 'l' }));
    await page.waitForTimeout(900);
    const g2 = await overlayGeo();
    const fl2 = ov ? await overlayState(ov) : {};
    note(inCorner(g2, 'left') && fl2.background && fl2.side === 'left', `летающий текст: слева внизу экрана с подложкой (отступ ${g2.left} px)`);
    if (ov) await ov.screenshot({ path: path.join(OUT, '24b-float-lyrics-overlay-bg.png'), omitBackground: true }).catch(() => {});
    await page.evaluate(() => window.V.settings.patch('floatLyrics', { enabled: false, background: false, side: 'right', size: 'm' }));
    await page.waitForTimeout(1200);
    const g3 = await overlayGeo();
    note(!(await page.evaluate(() => window.V.floatLyrics.state().visible)) && !g3.exists, 'летающий текст выключается (окно закрыто)');

    // Бета: «Настройка под себя» — переименование надписей
    await page.evaluate(() => { window.V.settings.set('renameEnabled', true); window.V.settings.set('renames', { 'Главная': 'Дом' }); });
    await page.waitForTimeout(300);
    const sbNames = () => page.$$eval('#sidebar .sb-nav.sb-std .sb-item > span:last-child', (els) => els.map((e) => e.textContent));
    let names = await sbNames();
    note(names.includes('Дом') && !names.includes('Главная'), `переименование: в меню «${names.join(', ')}»`);
    await go(page, '/settings?section=beta', '#set-beta .rn-actions');
    await page.locator('#set-beta .rn-actions .btn', { hasText: 'Выбрать надпись на экране' }).click();
    await page.waitForSelector('.rn-bar', { timeout: 3000 });
    await page.hover('#sidebar .sb-nav.sb-std .sb-item[data-route="radio"] > span:last-child');
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT, '25-rename-pick.png') });
    await page.click('#sidebar .sb-nav.sb-std .sb-item[data-route="radio"] > span:last-child');
    await page.waitForSelector('.modal.rn-dialog input', { timeout: 3000 });
    const stillSettings = await page.evaluate(() => !!document.querySelector('.view-settings'));
    await page.fill('.modal.rn-dialog input', 'Станции');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.modal', { state: 'detached', timeout: 3000 }).catch(() => {});
    await page.click('.rn-bar .btn');
    await page.waitForSelector('.rn-bar', { state: 'detached', timeout: 3000 }).catch(() => {});
    names = await sbNames();
    const listed = await page.$$eval('#set-beta .rn-row .rn-from', (els) => els.map((e) => e.textContent));
    await shot(page, '25b-rename-list');
    note(stillSettings && names.includes('Станции') && listed.includes('Радио'), `выбор надписи мышью: «Радио» → «Станции», в списке: ${listed.join(', ')}`);
    await page.evaluate(() => window.V.settings.set('renames', {}));
    await page.waitForTimeout(300);
    names = await sbNames();
    note(names.includes('Главная') && names.includes('Радио'), `«Вернуть все» восстанавливает надписи (${names.join(', ')})`);
    await page.evaluate(() => window.V.settings.set('renameEnabled', false));

    // Главная: разделы, размер карточек, вид волны
    await go(page, '/', '.view-home .shelf .card');
    await page.evaluate(() => window.V.settings.patch('home', { sections: [{ id: 'chart', on: false }, { id: 'releases', on: true }], cards: 's', wave: 'compact' }));
    await page.waitForTimeout(500);
    const homeA = await page.evaluate(() => ({
      chart: !!document.querySelector('.view-home .home-sections [data-section="chart"]'),
      first: (document.querySelector('.view-home .home-sections > .slot') || {}).dataset.section,
      compact: !!document.querySelector('.view-home .wave-hero.compact'),
      small: document.querySelector('.view-home').classList.contains('cards-s'),
    }));
    note(!homeA.chart && homeA.first === 'releases' && homeA.compact && homeA.small, `главная: без чарта, первым «${homeA.first}», полоска волны ${homeA.compact}, мелкие карточки ${homeA.small}`);
    await shot(page, '26-home-compact');
    await page.locator('.view-home .home-head .btn', { hasText: 'Настроить главную' }).click();
    await page.waitForSelector('.modal.home-modal .hs-row', { timeout: 3000 });
    await shot(page, '26b-home-dialog');
    await page.locator('.modal.home-modal .hs-row[data-section="chart"] .switch').click();
    await page.locator('.modal.home-modal .modal-foot .btn', { hasText: 'Готово' }).click();
    await page.waitForSelector('.modal', { state: 'detached', timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(300);
    const chartBack = await page.evaluate(() => !!document.querySelector('.view-home .home-sections [data-section="chart"]'));
    note(chartBack, 'окно «Настроить главную» возвращает чарт');
    await page.evaluate(() => window.V.settings.patch('home', { wave: 'full', cards: 'l' }));
    await page.waitForTimeout(500);
    await shot(page, '26c-home-full');
    await page.evaluate(() => window.V.settings.set('home', window.V.settings.defaults('home')));

    // Стиль «Яндекс Музыка»: дуга настроений, жёлтые акценты
    await page.evaluate(() => window.V.settings.set('uiStyle', 'yandex'));
    await go(page, '/', '.ym-wave .ym-mood');
    await page.waitForTimeout(900);
    await shot(page, '27-style-yandex');
    const ym = await page.evaluate(() => ({
      ymNav: getComputedStyle(document.querySelector('#sidebar .sb-nav.sb-ym')).display !== 'none',
      stdNav: getComputedStyle(document.querySelector('#sidebar .sb-nav.sb-std')).display === 'none',
      accent: getComputedStyle(document.body).getPropertyValue('--accent').trim(),
      like: !!document.querySelector('#player .pb-controls .pb-like'),
      moods: document.querySelectorAll('.ym-mood').length,
    }));
    note(ym.ymNav && ym.stdNav && ym.accent === '#ffdb4d' && ym.like && ym.moods >= 8, `стиль «Яндекс Музыка»: меню ${ym.ymNav}, акцент ${ym.accent}, «нравится» у кнопок ${ym.like}, настроений ${ym.moods}`);
    await page.click('.ym-mood[data-mood="calm"]');
    await page.waitForFunction(() => window.V.player.isStation(window.V.WAVE) && !window.V.player.audio.paused && window.V.player.audio.currentTime > 0.3, null, { timeout: 12000 }).catch(() => {});
    await page.waitForTimeout(700);
    const mood = await page.evaluate(() => ({ energy: window.V.settings.get('wave').moodEnergy, active: document.querySelector('.ym-mood[data-mood="calm"]').classList.contains('active'), station: window.V.player.isStation(window.V.WAVE), playing: document.querySelector('.ym-wave').classList.contains('playing') }));
    note(mood.energy === 'calm' && mood.active && mood.station && mood.playing, `настроение «Спокойное» запускает волну (${JSON.stringify(mood)})`);
    await shot(page, '27b-style-yandex-playing');
    await go(page, '/album/11', '.view-album .track-row');
    await shot(page, '27c-style-yandex-album');
    await go(page, '/settings?section=style', '#set-style .style-cards');
    await page.waitForTimeout(300);
    await shot(page, '27d-style-yandex-settings');
    await page.click('#player .pb-cover');
    await page.waitForSelector('#fs-view.shown', { timeout: 4000 });
    await page.waitForTimeout(1200);
    await shot(page, '27e-style-yandex-fullscreen');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    // Стиль «Аврора»: стекло и плеер-островок
    await page.evaluate(() => window.V.settings.set('uiStyle', 'aurora'));
    await go(page, '/', '.view-home .shelf .card');
    await page.waitForTimeout(600);
    await shot(page, '28-style-aurora');
    const au = await page.evaluate(() => {
      const pl = document.getElementById('player');
      const r = pl.getBoundingClientRect();
      return { radius: parseFloat(getComputedStyle(pl).borderTopLeftRadius), gapLeft: r.left, font: getComputedStyle(document.body).fontFamily };
    });
    note(au.radius >= 20 && au.gapLeft >= 10, `стиль «Аврора»: плеер-островок (скругление ${au.radius}px, отступ ${Math.round(au.gapLeft)}px), шрифт ${au.font.split(',')[0]}`);
    const sb = await page.evaluate(() => {
      const vis = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length > 0).length;
      return { tiles: vis('.au-tiles .au-tile'), std: vis('.sb-nav.sb-std .sb-item'), liked: vis('.au-liked'), minis: vis('.au-minis .au-mini'), user: vis('.sb-user'), pl: vis('.sb-pl'), home: !!document.querySelector('.au-tile.active[data-route="home"]') };
    });
    await page.click('.au-tile[data-route="search"]');
    const auSearch = await page.waitForSelector('.au-tile.active[data-route="search"]', { timeout: 3000 }).then(() => true).catch(() => false);
    await page.click('.au-mini[data-route="collection/albums"]');
    const auAlbums = await page.waitForSelector('.au-mini.active[data-route="collection/albums"]', { timeout: 3000 }).then(() => true).catch(() => false);
    await shot(page, '28c-style-aurora-collection');
    note(sb.tiles === 4 && sb.std === 0 && sb.liked === 1 && sb.minis === 3 && sb.user === 1 && sb.pl > 0 && sb.home && auSearch && auAlbums,
      `«Аврора»: своё меню — плитки ${sb.tiles}, «Мне нравится» ${sb.liked}, коллекция ${sb.minis}, плейлисты ${sb.pl}, профиль ${sb.user}; переходы ${auSearch && auAlbums}`);
    await go(page, '/album/11', '.view-album .track-row');
    await shot(page, '28b-style-aurora-album');
    await page.evaluate(() => {
      window.V.settings.set('uiStyle', 'spotify');
      window.V.settings.set('wave', { diversity: 'default', moodEnergy: 'all', language: 'any' });
    });
    await page.waitForTimeout(300);
    note(await page.evaluate(() => document.body.classList.contains('style-spotify') && !document.body.classList.contains('style-yandex')), 'стиль Spotify возвращается');

    // Другие платформы: подмена треков (SoundCloud / Spotify) и доп. поиск текстов (LRCLIB)
    try {
      await go(page, '/settings?section=sources', '#set-sources');
      await page.click('#set-sources .seg button[data-value="soundcloud"]');
      await page.waitForSelector('#set-sources .set-dyn .setting-row', { timeout: 3000 });
      await shot(page, '30-settings-sources');
      note(await page.evaluate(() => window.V.settings.get('replace').source === 'soundcloud'), 'настройки: раздел «Другие платформы», подмена через SoundCloud включена');

      // Трека нет в Яндекс Музыке — ReMusic сам находит его на SoundCloud (HLS → MediaSource)
      await go(page, '/album/32', '.view-album .track-row[data-track-id="3207"]');
      const naBadge = await page.textContent('.track-row[data-track-id="3207"] .badge-rep.na').catch(() => '');
      const seg0 = (await stats()).scSegments || 0;
      await page.click('.track-row[data-track-id="3207"] .tr-main');
      await page.waitForFunction(() => window.V.player.current && window.V.player.current.id === '3207' && window.V.player.stream, null, { timeout: 15000 });
      await waitPlaying(page, 1.2, 15000);
      const auto = await page.evaluate(() => ({ s: window.V.player.stream, m: window.V.settings.get('replacements')['3207'], badge: (document.querySelector('#player .pb-badge') || {}).textContent }));
      const seg1 = (await stats()).scSegments || 0;
      note(/нет в Яндексе/.test(naBadge) && auto.s && auto.s.ext && auto.m && auto.m.auto && auto.m.id === '9001' && seg1 > seg0 && /SoundCloud/.test(auto.badge),
        `недоступный трек играет с SoundCloud автоматически (значок «${naBadge}», плеер «${auto.badge}», HLS-сегментов ${seg1 - seg0})`);
      await page.waitForSelector('.track-row[data-track-id="3207"] .badge-rep:not(.na)', { timeout: 3000 });

      // Ручная подмена: окно «Подменить трек…», вкладка Spotify
      await go(page, '/album/31', '.view-album .track-row[data-track-id="3105"]');
      await page.click('.track-row[data-track-id="3105"] .tr-main', { button: 'right' });
      await page.locator('#menu-root .menu-item', { hasText: 'Подменить трек' }).first().click();
      await page.waitForSelector('.rp-modal .rp-item', { timeout: 8000 });
      const scItems = await page.$$eval('.rp-modal .rp-item', (els) => els.length);
      await page.click('.rp-modal .rp-prov[data-src="spotify"]');
      await page.waitForSelector('.rp-modal .rp-item[data-id="sp3105"]', { timeout: 8000 });
      await page.click('.rp-modal .rp-item[data-id="sp3105"]');
      await shot(page, '30b-replace-picker');
      await page.click('.rp-modal .rp-detail .btn-primary');
      await page.waitForSelector('.rp-modal', { state: 'detached', timeout: 3000 });
      const man = await page.evaluate(() => ({ m: window.V.settings.get('replacements')['3105'], badge: (document.querySelector('.track-row[data-track-id="3105"] .badge-rep') || {}).textContent || '' }));
      note(scItems >= 3 && man.m && man.m.source === 'spotify' && man.m.id === 'sp3105' && !man.m.auto && /Spotify/.test(man.badge),
        `«Подменить трек…»: на SoundCloud ${scItems} вариантов, выбран трек Spotify, значок «${man.badge}»`);
      await page.click('.track-row[data-track-id="3105"] .tr-main');
      await waitPlaying(page, 0.5, 15000);
      const spPlay = await page.evaluate(() => window.V.player.stream);
      note(spPlay && spPlay.ext && spPlay.extSource === 'spotify' && /Spotify/.test(spPlay.label), `подменённый трек звучит: «${spPlay && spPlay.label}»`);
      // «Вернуть оригинал» — снова поток Яндекса
      await page.click('.track-row[data-track-id="3105"] .tr-main', { button: 'right' });
      await page.locator('#menu-root .menu-item', { hasText: 'Вернуть оригинал' }).first().click();
      await page.waitForFunction(() => window.V.player.stream && !window.V.player.stream.ext, null, { timeout: 8000 });
      const back = await page.evaluate(() => ({ m: window.V.settings.get('replacements')['3105'], badge: !!document.querySelector('.track-row[data-track-id="3105"] .badge-rep') }));
      note(!back.m && !back.badge, '«Вернуть оригинал»: подмена снята, трек играет из Яндекс Музыки');

      // Исполнитель: «Нет в Яндекс Музыке» (SoundCloud) — без повторов и ремиксов
      await go(page, '/artist/3', '.view-artist');
      await page.waitForSelector('.ext-section .track-row', { timeout: 10000 });
      const miss = await page.$$eval('.ext-section .track-row', (rows) => rows.map((r) => r.querySelector('.tr-name').textContent));
      await page.evaluate(() => document.querySelector('.ext-slot').scrollIntoView({ block: 'start' }));
      await shot(page, '31-artist-missing');
      note(miss.includes('Полустанок') && miss.includes('Зимний рейс') && !miss.includes('Последний вагон') && !miss.some((x) => /slowed|Северный экспресс -/i.test(x)),
        `исполнитель: «Нет в Яндекс Музыке» — ${miss.join(', ')}`);
      await page.click('.ext-section .track-row >> nth=0');
      await waitPlaying(page, 0.5, 15000);
      const ext = await page.evaluate(() => ({ id: String(window.V.player.current.id), ext: !!window.V.player.current.external, s: window.V.player.stream && window.V.player.stream.ext, like: !!document.querySelector('.ext-section .track-row .like-btn') }));
      note(ext.ext && ext.s && /^ext-soundcloud-/.test(ext.id) && !ext.like, `трек SoundCloud играет из раздела исполнителя (${ext.id})`);

      // Spotify: «похоже, переименован» — та же длительность, другое название
      await page.evaluate(() => window.V.settings.patch('replace', { source: 'spotify' }));
      await go(page, '/album/31', '.view-album .track-row');
      await go(page, '/artist/3', '.view-artist');
      await page.waitForSelector('.ext-section .ext-ren', { timeout: 10000 });
      const ren = await page.textContent('.ext-section .ext-ren');
      await page.click('.ext-section .ext-ren .ext-ren-btn');
      const renMap = await page.evaluate(() => window.V.settings.get('replacements')['3104']);
      await shot(page, '31b-artist-renamed');
      const pv0 = (await stats()).spPreview || 0;
      await go(page, '/album/31', '.view-album .track-row[data-track-id="3104"]');
      await page.click('.track-row[data-track-id="3104"] .tr-main');
      await waitPlaying(page, 0.5, 15000);
      const pv = await page.evaluate(() => window.V.player.stream);
      const pv1 = (await stats()).spPreview || 0;
      note(/Без тормозов/.test(ren) && /Станция Север/.test(ren) && renMap && renMap.id === 'sp3901' && pv && pv.extPreview && /30 с/.test(pv.label) && pv1 > pv0,
        `Spotify: «Без тормозов» ↔ «Станция Север» подменён, без SoundCloud играет фрагмент («${pv && pv.label}»)`);

      // Доп. поиск текстов: в Яндексе текста нет — берём синхронный из LRCLIB
      const lr0 = (await stats()).lrclib || 0;
      await go(page, '/album/61', '.view-album .track-row[data-track-id="6104"]');
      await page.click('.track-row[data-track-id="6104"] .tr-main');
      await waitPlaying(page, 0.3, 15000);
      if (await page.evaluate(() => document.getElementById('side-panel').hidden)) await page.click('#player button[aria-label="Текст песни"]');
      else await page.locator('#side-panel .panel-tabs .tab', { hasText: 'Текст' }).first().click();
      await page.waitForSelector('#side-panel .ly-src', { timeout: 8000 });
      const ly = await page.evaluate(() => ({ src: document.querySelector('#side-panel .ly-src').textContent, lines: document.querySelectorAll('#side-panel .ly-line').length }));
      const lr1 = (await stats()).lrclib || 0;
      note(/LRCLIB/.test(ly.src) && ly.lines >= 3 && lr1 > lr0, `доп. поиск текстов: синхронный текст из LRCLIB (строк: ${ly.lines})`);
      await page.click('#side-panel button[aria-label="Закрыть панель"]').catch(() => {});
    } catch (e) {
      note(false, `подмена треков: ${String(e.message).split('\n')[0]}`);
    } finally {
      await page.keyboard.press('Escape').catch(() => {});
      await page.evaluate(() => {
        window.V.settings.set('replace', { source: 'off', auto: true, missing: true });
        window.V.settings.set('replacements', {});
      }).catch(() => {});
    }

    // 1.3: «⋯» в плеере → «Подменить трек…»: Яндекс Музыка, YouTube, свой файл, ссылка
    try {
      await go(page, '/album/31', '.view-album .track-row[data-track-id="3106"]');
      await page.click('.track-row[data-track-id="3106"] .tr-main');
      await waitPlaying(page, 0.3, 15000);
      const openFromPlayer = async () => {
        await page.click('#player .pb-more');
        await page.waitForSelector('#menu-root .menu', { timeout: 3000 });
        const first = await page.$eval('#menu-root .menu .menu-item', (e) => e.textContent);
        await page.locator('#menu-root .menu-item', { hasText: /Подменить/ }).first().click();
        await page.waitForSelector('.rp-modal', { timeout: 5000 });
        return first;
      };
      const firstItem = await openFromPlayer();
      const tabs = await page.$$eval('.rp-modal .rp-prov', (els) => els.map((e) => e.dataset.src));
      note(/Подменить трек/.test(firstItem) && tabs.join(',') === 'yandex,soundcloud,spotify,youtube,file,link',
        `плеер «⋯»: первым пунктом «${firstItem}», вкладки: ${tabs.join(', ')}`);

      // Яндекс Музыка: другая версия
      await page.click('.rp-modal .rp-prov[data-src="yandex"]');
      await page.fill('.rp-modal .rp-q', 'Северный экспресс');
      await page.press('.rp-modal .rp-q', 'Enter');
      await page.waitForSelector('.rp-modal .rp-item[data-src="yandex"]', { timeout: 8000 });
      const yaIds = await page.$$eval('.rp-modal .rp-item[data-src="yandex"]', (els) => els.map((e) => e.dataset.id));
      await page.click(`.rp-modal .rp-item[data-src="yandex"][data-id="${yaIds[0]}"]`);
      await shot(page, '32-replace-yandex');
      await page.click('.rp-modal .rp-detail .btn-primary');
      await page.waitForSelector('.rp-modal', { state: 'detached', timeout: 3000 });
      await page.waitForFunction(() => window.V.player.stream && window.V.player.stream.extSource === 'yandex', null, { timeout: 10000 });
      await waitPlaying(page, 0.3, 15000);
      const ya = await page.evaluate(() => ({ m: window.V.settings.get('replacements')['3106'], s: window.V.player.stream, badge: document.querySelector('#player .pb-badge').textContent }));
      note(!yaIds.includes('3106') && ya.m && ya.m.source === 'yandex' && ya.s.extSource === 'yandex' && /Другая версия/.test(ya.badge),
        `вкладка «Яндекс Музыка»: ${yaIds.length} вариантов (без самого трека), играет другая версия (${ya.m && ya.m.id}), значок «${ya.badge}»`);

      // Значок подмены кликабелен → снова окно; YouTube
      await page.click('#player .pb-badge.ext');
      await page.waitForSelector('.rp-modal', { timeout: 5000 });
      const yt0 = (await stats()).ytAudio || 0;
      await page.click('.rp-modal .rp-prov[data-src="youtube"]');
      await page.fill('.rp-modal .rp-q', 'Северный экспресс Дым');
      await page.press('.rp-modal .rp-q', 'Enter');
      await page.waitForSelector('.rp-modal .rp-item[data-id="ytDym000001"]', { timeout: 8000 });
      await page.click('.rp-modal .rp-item[data-id="ytDym000001"]');
      await page.click('.rp-modal .rp-detail .btn-primary');
      await page.waitForSelector('.rp-modal', { state: 'detached', timeout: 3000 });
      await page.waitForFunction(() => window.V.player.stream && window.V.player.stream.extSource === 'youtube', null, { timeout: 10000 });
      await waitPlaying(page, 0.3, 15000);
      const yt = await page.evaluate(() => ({ m: window.V.settings.get('replacements')['3106'], s: window.V.player.stream }));
      const yt1 = (await stats()).ytAudio || 0;
      note(yt.m && yt.m.source === 'youtube' && yt.s.label === 'YouTube' && yt1 > yt0, `значок подмены открывает окно; YouTube: играет «${yt.m && yt.m.title}» (${yt.s.label})`);

      // Свой файл (правый клик по названию в плеере)
      await page.click('#player .pb-meta', { button: 'right' });
      await page.waitForSelector('#menu-root .menu', { timeout: 3000 });
      const ctxFirst = await page.$eval('#menu-root .menu .menu-item', (e) => e.textContent);
      await page.locator('#menu-root .menu-item', { hasText: /Подменить/ }).first().click();
      await page.waitForSelector('.rp-modal', { timeout: 5000 });
      await page.click('.rp-modal .rp-prov[data-src="file"]');
      // Латиница в пути: Playwright в Electron не передаёт файлы с кириллицей в пути (событие cancel).
      const audioFile = path.join(os.tmpdir(), 'Severny Express - Dym (demo).mp3');
      fs.copyFileSync(path.join(__dirname, 'audio', '2.mp3'), audioFile);
      await page.setInputFiles('.rp-modal .rp-file-input', audioFile);
      await page.waitForSelector('.rp-modal .rp-detail .rp-d-edit', { timeout: 8000 });
      const fileDetail = await page.evaluate(() => ({ title: document.querySelectorAll('.rp-modal .rp-d-edit')[0].value, artist: document.querySelectorAll('.rp-modal .rp-d-edit')[1].value, facts: document.querySelector('.rp-modal .rp-d-facts').textContent }));
      await shot(page, '32b-replace-file');
      await page.click('.rp-modal .rp-detail .btn-primary');
      await page.waitForSelector('.rp-modal', { state: 'detached', timeout: 5000 });
      await page.waitForFunction(() => window.V.player.stream && window.V.player.stream.extSource === 'file', null, { timeout: 10000 });
      await waitPlaying(page, 0.3, 15000);
      const fl = await page.evaluate(async () => {
        const m = window.V.settings.get('replacements')['3106'];
        const blob = m ? await window.V.replace.files.get(m.id) : null;
        return { m, src: window.V.player.audio.src.slice(0, 5), stored: blob ? blob.size : 0 };
      });
      note(/Подменить/.test(ctxFirst) && fileDetail.title === 'Dym (demo)' && fileDetail.artist === 'Severny Express' && /Длительность/.test(fileDetail.facts) && fl.m && fl.m.source === 'file' && fl.src === 'blob:' && fl.stored > 1000,
        `свой файл: «${fileDetail.title}» — ${fileDetail.artist}, сохранён (${fl.stored} байт), играет из blob:`);

      // Ссылка: прямой адрес аудиофайла и ссылка на трек Яндекс Музыки
      await openFromPlayer();
      await page.click('.rp-modal .rp-prov[data-src="link"]');
      await page.fill('.rp-modal .rp-q', 'https://music.yandex.ru/album/12/track/1203');
      await page.press('.rp-modal .rp-q', 'Enter');
      await page.waitForSelector('.rp-modal .rp-item[data-src="yandex"][data-id="1203"]', { timeout: 8000 });
      await page.fill('.rp-modal .rp-q', 'https://127.0.0.1:8443/ext/files/Северный экспресс - Дым live.mp3');
      await page.press('.rp-modal .rp-q', 'Enter');
      await page.waitForSelector('.rp-modal .rp-item[data-src="url"]', { timeout: 8000 });
      await page.click('.rp-modal .rp-item[data-src="url"]');
      await shot(page, '32c-replace-link');
      await page.click('.rp-modal .rp-detail .btn-primary');
      await page.waitForSelector('.rp-modal', { state: 'detached', timeout: 5000 });
      await page.waitForFunction(() => window.V.player.stream && window.V.player.stream.extSource === 'url', null, { timeout: 10000 });
      await waitPlaying(page, 0.3, 15000);
      const ln = await page.evaluate(() => ({ m: window.V.settings.get('replacements')['3106'], files: 0 }));
      ln.files = await page.evaluate(async () => {
        const list = Object.values(window.V.settings.get('replacements')).filter((r) => r.source === 'file');
        return list.length;
      });
      note(ln.m && ln.m.source === 'url' && ln.m.title === 'Дым live' && ln.files === 0, `ссылка: Яндекс-трек по ссылке найден, играет файл по ссылке «${ln.m && ln.m.title}», прежний файл удалён`);

      // Тексты: по умолчанию — без Яндекса; выбор базы для трека
      const lyRoutes = async () => Object.entries((await stats()).routes || {}).filter(([k]) => /lyrics/.test(k) && !/\/ext\//.test(k)).reduce((n, [, v]) => n + v, 0);
      await page.evaluate(() => window.V.replace.forget(window.V.player.current));
      await go(page, '/album/12', '.view-album .track-row[data-track-id="1204"]');
      const y0 = await lyRoutes();
      await page.click('.track-row[data-track-id="1204"] .tr-main');
      await waitPlaying(page, 0.3, 15000);
      if (await page.evaluate(() => document.getElementById('side-panel').hidden)) await page.click('#player button[aria-label="Текст песни"]');
      else await page.locator('#side-panel .panel-tabs .tab', { hasText: 'Текст' }).first().click();
      await page.waitForSelector('#side-panel .ly-src-btn', { timeout: 8000 });
      const l1 = await page.evaluate(() => ({ src: document.querySelector('#side-panel .ly-src-btn').textContent, lines: document.querySelectorAll('#side-panel .ly-line').length }));
      const y1 = await lyRoutes();
      await page.click('#side-panel .ly-src-btn');
      await page.waitForSelector('#menu-root .menu', { timeout: 3000 });
      const lyMenu = await page.$$eval('#menu-root .menu-item', (els) => els.map((e) => e.textContent));
      await page.locator('#menu-root .menu-item', { hasText: 'NetEase' }).first().click();
      await page.waitForFunction(() => /NetEase/.test((document.querySelector('#side-panel .ly-src-btn') || {}).textContent || ''), null, { timeout: 8000 });
      const l2 = await page.evaluate(() => ({ src: document.querySelector('#side-panel .ly-src-btn').textContent }));
      await shot(page, '33-lyrics-netease');
      note(/LRCLIB/.test(l1.src) && l1.lines >= 5 && y1 === y0 && lyMenu.some((x) => /NetEase/.test(x)) && !lyMenu.some((x) => /Яндекс|Genius/.test(x)) && /NetEase/.test(l2.src),
        `тексты без Яндекса: «${l1.src}» (${l1.lines} строк, запросов к Яндексу: ${y1 - y0}); в меню только LRCLIB и NetEase, выбран NetEase — «${l2.src}»`);
      await page.evaluate(() => window.V.settings.set('lyricsSource', 'yandex'));
      await page.waitForFunction(() => /Яндекс/.test((document.querySelector('#side-panel .ly-src-btn') || {}).textContent || ''), null, { timeout: 8000 });
      const l3 = await page.evaluate(() => document.querySelector('#side-panel .ly-src-btn').textContent);
      const y3 = await lyRoutes();
      note(/Яндекс Музыка/.test(l3) && y3 > y1, `«Сначала Яндекс»: «${l3}»`);
      await page.evaluate(() => window.V.settings.set('lyricsSource', 'external'));
      await page.click('#side-panel button[aria-label="Закрыть панель"]').catch(() => {});

      // Видео исполнителя на фоне: mp4 и HLS (hls.js)
      await go(page, '/album/12', '.view-album .track-row[data-track-id="1201"]');
      await page.click('.track-row[data-track-id="1201"] .tr-main');
      await waitPlaying(page, 0.3, 15000);
      await page.click('#player .pb-cover');
      await page.waitForSelector('#fs-view.shown.has-video', { timeout: 10000 });
      await page.waitForFunction(() => Math.abs(parseFloat(getComputedStyle(document.querySelector('#fs-view .fs-bg-video')).opacity) - 0.55) < 0.02, null, { timeout: 5000 }).catch(() => {});
      await page.waitForFunction(() => document.querySelector('#fs-view .fs-bg-video').currentTime > 0.25, null, { timeout: 5000 }).catch(() => {});
      const v1 = await page.evaluate(() => { const v = document.querySelector('#fs-view .fs-bg-video'); return { t: v.currentTime, muted: v.muted, src: v.currentSrc, op: getComputedStyle(v).opacity }; });
      await shot(page, '34-fullscreen-video');
      // Кнопка «Видео на фоне» в полноэкранном режиме, яркость видео и пульсация поверх видео.
      const vb0 = await page.evaluate(() => { const b = document.querySelector('#fs-view .fs-video-btn'); return { shown: !!b && !b.hidden && b.offsetWidth > 0, pressed: b && b.getAttribute('aria-pressed') }; });
      // Кнопки полноэкранного режима прячутся без движения мыши — нажимаем напрямую.
      await page.evaluate(() => document.querySelector('#fs-view .fs-video-btn').click());
      await page.waitForTimeout(250);
      const vbOff = await page.evaluate(() => ({ has: document.getElementById('fs-view').classList.contains('has-video'), cfg: window.V.settings.get('fs').video, btn: !document.querySelector('#fs-view .fs-video-btn').hidden }));
      await page.evaluate(() => document.querySelector('#fs-view .fs-video-btn').click());
      await page.waitForSelector('#fs-view.has-video', { timeout: 8000 });
      await page.evaluate(() => window.V.settings.patch('fs', { videoOpacity: 30, bg: 'pulse' }));
      await page.waitForFunction(() => Math.abs(parseFloat(getComputedStyle(document.querySelector('#fs-view .fs-bg-video')).opacity) - 0.3) < 0.02, null, { timeout: 5000 }).catch(() => {});
      const vbOp = await page.evaluate(() => ({ op: parseFloat(getComputedStyle(document.querySelector('#fs-view .fs-bg-video')).opacity), pulse: !!document.querySelector('#fs-view .fs-pulse .pulse-glow'), pulseShown: getComputedStyle(document.querySelector('#fs-view .fs-pulse')).display !== 'none' }));
      await shot(page, '34b-fullscreen-video-pulse');
      await page.evaluate(() => window.V.settings.patch('fs', { videoOpacity: 55, bg: 'cover' }));
      note(vb0.shown && vb0.pressed === 'true' && !vbOff.has && vbOff.cfg === false && vbOff.btn && Math.abs(vbOp.op - 0.3) < 0.03 && vbOp.pulse && vbOp.pulseShown,
        `кнопка «Видео на фоне» выключает и включает видео; яркость видео 30% и пульсация поверх видео ${JSON.stringify({ vb0, vbOff, vbOp })}`);
      await page.evaluate(() => window.V.player.toggle());
      await page.waitForTimeout(500);
      const vp = await page.evaluate(() => document.querySelector('#fs-view .fs-bg-video').paused);
      await page.evaluate(() => window.V.player.toggle());
      // Новый Chromium играет HLS сам; чтобы проверить и запасной путь, «прячем» встроенную поддержку.
      const nativeHls = await page.evaluate(() => {
        const v = document.querySelector('#fs-view .fs-bg-video');
        const orig = v.canPlayType.bind(v);
        v.canPlayType = (type) => (/mpegurl/i.test(type) ? '' : orig(type));
        return !!orig('application/vnd.apple.mpegurl');
      });
      await page.evaluate(() => window.V.player.next());
      await page.waitForFunction(() => String(window.V.player.current.id) === '1202', null, { timeout: 8000 });
      await page.waitForSelector('#fs-view.has-video', { timeout: 12000 });
      await page.waitForTimeout(600);
      const v2 = await page.evaluate(() => ({ hls: typeof window.Hls === 'function', src: document.querySelector('#fs-view .fs-bg-video').currentSrc.slice(0, 5), t: document.querySelector('#fs-view .fs-bg-video').currentTime }));
      await page.evaluate(() => window.V.settings.patch('fs', { video: false }));
      await page.waitForTimeout(300);
      const off = await page.evaluate(() => !document.getElementById('fs-view').classList.contains('has-video') && !document.querySelector('#fs-view .fs-bg-video').getAttribute('src'));
      await page.evaluate(() => window.V.settings.patch('fs', { video: true }));
      note(v1.t > 0.2 && v1.muted && /bg\.mp4/.test(v1.src) && Math.abs(parseFloat(v1.op) - 0.55) < 0.03 && vp && v2.hls && v2.src === 'blob:' && v2.t > 0.2 && off,
        `видео на фоне: mp4 играет без звука (${v1.t.toFixed(1)} с), на паузе стоит; HLS через hls.js (${v2.t.toFixed(1)} с, встроенный HLS в Chromium: ${nativeHls ? 'есть' : 'нет'}); выключается в настройках${v1.t > 0.2 && v1.muted && /bg\.mp4/.test(v1.src) && Math.abs(parseFloat(v1.op) - 0.55) < 0.03 && vp && v2.hls && v2.src === 'blob:' && off ? '' : ` ${JSON.stringify({ v1, vp, v2, off })}`}`);
      await page.keyboard.press('Escape');
    } catch (e) {
      note(false, `1.3 (подмена из плеера / тексты / видео): ${String(e.message).split('\n')[0]}`);
      await shot(page, '39-fail-13').catch(() => {});
    } finally {
      await page.keyboard.press('Escape').catch(() => {});
      await page.evaluate(() => {
        window.V.settings.set('replace', { source: 'off', auto: true, missing: true, spotifyFull: true });
        window.V.settings.set('replacements', {});
        window.V.settings.set('lyricsSource', 'external');
        if (window.V.fullscreen.isOpen()) window.V.fullscreen.close();
      }).catch(() => {});
    }

    // Контекстное меню трека
    await go(page, '/album/12', '.view-album .track-row');
    await page.click('.view-album .track-row >> nth=1', { button: 'right' });
    await page.waitForSelector('#menu-root .menu', { timeout: 5000 });
    await shot(page, '16-menu');
    note(true, 'контекстное меню трека открывается');
    // «Добавить в плейлист» → «Для работы»
    const addItem = page.locator('#menu-root .menu-item', { hasText: 'Добавить в плейлист' });
    if (await addItem.count()) {
      await addItem.first().click();
      await page.locator('#menu-root .menu-item', { hasText: 'Для работы' }).first().click();
      await page.waitForTimeout(800);
      const s3 = await stats();
      note((s3.routes['POST /api/users/:n/playlists/:n/change'] || 0) >= 1, 'трек добавлен в плейлист «Для работы»');
    } else {
      note(false, 'пункт «Добавить в плейлист» не найден');
    }
    await page.keyboard.press('Escape');

    // Коллекция
    await go(page, '/collection/playlists', '.view-collection .card');
    await shot(page, '17-collection');

    // Узкое окно + открытая очередь: раскладка должна подстроиться
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1000, 700));
    await page.waitForTimeout(400);
    await go(page, '/search?q=%D0%BD%D0%BE%D1%87%D1%8C', '.search-all');
    await page.click('button[aria-label="Очередь"]');
    await page.waitForSelector('#side-panel:not([hidden]) .q-row', { timeout: 8000 });
    await shot(page, '20-narrow');
    const overflow = await page.evaluate(() => document.getElementById('content').scrollWidth - document.getElementById('content').clientWidth);
    note(overflow <= 1, `узкое окно: нет горизонтальной прокрутки (${overflow}px)`);
    await page.click('#side-panel button[aria-label="Закрыть панель"]').catch(() => {});
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1320, 860));
    await page.waitForTimeout(300);

    // Горячие клавиши: пробел — пауза
    // фокус остаётся на кнопке после клика мышью — пробел всё равно должен ставить паузу
    await page.evaluate(() => { if (window.V.player.audio.paused) window.V.player.resume(); });
    await page.waitForTimeout(500);
    await page.click('button[aria-label="Очередь"]');
    await page.click('button[aria-label="Очередь"]');
    await page.keyboard.press('Space');
    await page.waitForTimeout(400);
    a = await audioState(page);
    note(a.paused, 'пробел ставит на паузу');
    await page.keyboard.press('Space');
    await page.waitForTimeout(600);
    a = await audioState(page);
    note(!a.paused, 'пробел снимает с паузы');

    note(consoleErrors.length === 0, `ошибки консоли: ${consoleErrors.length ? consoleErrors.join(' || ') : 'нет'}`);
  } finally {
    await app.close().catch(() => {});
  }

  // Повторный запуск — токен сохранён.
  const second = await launch(profile);
  try {
    await second.page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    note(true, 'повторный запуск: вход сохранён');
    const settings = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
    note(!!(settings.tokenEnc || settings.token), `токен на диске: ${settings.tokenEnc ? 'зашифрован (safeStorage)' : 'без шифрования — в системе нет хранилища ключей (ожидаемо под Xvfb)'}`);
    const mode = fs.statSync(path.join(profile, 'settings.json')).mode & 0o777;
    note(process.platform === 'win32' || mode === 0o600, `права на settings.json: ${mode.toString(8)}`);
    // Выход
    await go(second.page, '/settings', '.view-settings .settings-group');
    await second.page.getByRole('button', { name: 'Выйти' }).first().click();
    await second.page.locator('.modal').getByRole('button', { name: 'Выйти' }).click();
    await second.page.waitForSelector('#login-screen:not([hidden]) .login-actions', { timeout: 10000 });
    note(true, 'выход из аккаунта возвращает на экран входа');
  } finally {
    await second.app.close().catch(() => {});
  }
}

// ---------- Сценарий 4: аккаунт «из-за рубежа» ----------

async function loginWithToken(page, token) {
  await page.waitForSelector('#login-screen:not([hidden]) .login-actions', { timeout: 15000 });
  await page.getByText('У меня есть токен').click();
  await page.fill('input[aria-label="OAuth-токен"]', token);
  await page.keyboard.press('Enter');
}

async function scenarioRegion() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-region-'));
  const { app, page } = await launch(profile);
  try {
    await loginWithToken(page, 'mock-region-token');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    const acc = await page.evaluate(() => window.V.lib.account);
    note(acc && acc.name === 'Иван Петров' && acc.regionBlocked, `HTTP 451: вход всё равно выполнен (аккаунт из Яндекс ID: ${acc && acc.name}, uid ${acc && acc.uid})`);
    await page.waitForSelector('.region-banner', { timeout: 8000 });
    await page.waitForTimeout(600);
    await shot(page, '21-region-banner');
    const text = await page.textContent('.region-banner');
    note(/недоступна из вашего региона/.test(text) && /VPN/.test(text), 'HTTP 451: показан баннер с подсказкой про VPN/прокси');
    await page.locator('.region-banner').getByRole('button', { name: 'Настроить прокси' }).click();
    await page.waitForSelector('.modal .net-dialog', { timeout: 5000 });
    await shot(page, '22-region-proxy');
    note(true, 'из баннера открываются настройки сети');
    await page.keyboard.press('Escape');
  } finally {
    await app.close().catch(() => {});
  }
  // Повторный запуск: токен не сбрасывается из-за 451.
  const second = await launch(profile);
  try {
    await second.page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    await second.page.waitForSelector('.region-banner', { timeout: 8000 });
    note(true, 'HTTP 451: после перезапуска вход сохранён, баннер на месте');
  } finally {
    await second.app.close().catch(() => {});
  }
}

async function scenarioNoUid() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-nouid-'));
  const { app, page } = await launch(profile);
  try {
    await loginWithToken(page, 'mock-nouid-token');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    await page.waitForFunction(() => window.V.lib.liked && window.V.lib.liked.size > 0, null, { timeout: 10000 }).catch(() => {});
    const r = await page.evaluate(() => ({ uid: window.V.lib.account.uid, liked: window.V.lib.liked.size, banner: !!document.querySelector('.region-banner') }));
    note(r.uid === 1000001 && r.liked > 0 && !r.banner, `account/status без uid: uid взят из Яндекс ID (${r.uid}), любимых ${r.liked}`);
  } finally {
    await app.close().catch(() => {});
  }
}

// ---------- Сценарий 2: вход через окно Яндекса ----------

async function scenarioWindowLogin() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-win-'));
  const { app, page } = await launch(profile);
  try {
    await page.waitForSelector('#login-screen:not([hidden]) .login-actions', { timeout: 15000 });
    const winPromise = app.waitForEvent('window', { timeout: 15000 });
    await page.getByRole('button', { name: 'Войти через Яндекс' }).click();
    const auth = await winPromise;
    await auth.waitForSelector('#allow', { timeout: 10000 });
    await auth.waitForTimeout(300);
    await auth.screenshot({ path: path.join(OUT, '18-auth-window.png') });
    note(true, 'окно входа Яндекса открылось');
    const authUa = await auth.evaluate(() => navigator.userAgent);
    note(/Chrome\/\d/.test(authUa) && !/Electron|remusic|ReMusic/i.test(authUa), `User-Agent окна входа как у Chrome: ${authUa.replace(/^.*?(Chrome\/[\d.]+).*$/, '$1')}`);
    await auth.click('#allow');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    note(true, 'токен перехвачен из редиректа, вход выполнен');
    const name = await page.evaluate(() => window.V.lib.account && window.V.lib.account.name);
    note(name === 'Иван Петров', `аккаунт: ${name}`);
  } finally {
    await app.close().catch(() => {});
  }
}

// ---------- Сценарий 3: неверный токен ----------

async function scenarioBadToken() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-tok-'));
  const { app, page } = await launch(profile);
  try {
    await page.waitForSelector('#login-screen:not([hidden]) .login-actions', { timeout: 15000 });
    await page.getByText('У меня есть токен').click();
    await page.fill('input[aria-label="OAuth-токен"]', 'wrong-token');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.login-error:not(:empty)', { timeout: 10000 });
    const msg = await page.textContent('.login-error');
    await shot(page, '19-bad-token');
    note(/недействителен/i.test(msg), `неверный токен отклонён: «${msg}»`);
    await page.fill('input[aria-label="OAuth-токен"]', 'https://music.yandex.ru/#access_token=mock-token&token_type=bearer&expires_in=31536000');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    note(true, 'вход по правильному токену (вставлен весь адрес с access_token=…)');
  } finally {
    await app.close().catch(() => {});
  }
}

// ---------- Сценарий 5: основные адреса Яндекса недоступны — работают запасные ----------

const readLog = (profile) => {
  try {
    return fs.readFileSync(path.join(profile, 'logs', 'yrm.log'), 'utf8');
  } catch {
    return '';
  }
};

async function scenarioFallback() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-fallback-'));
  const env = {
    YRM_API_BASE: 'https://api.nonexistent.invalid/api',
    YRM_API_FALLBACKS: 'https://127.0.0.1:8443/api',
    YRM_OAUTH_BASE: 'https://oauth.nonexistent.invalid/oauth',
    YRM_OAUTH_FALLBACKS: 'https://127.0.0.1:8443/oauth',
  };
  const { app, page } = await launch(profile, env);
  try {
    await page.waitForSelector('#login-screen:not([hidden]) .login-actions', { timeout: 15000 });
    await page.getByRole('button', { name: 'Войти по коду' }).click();
    await page.waitForSelector('.login-code', { timeout: 15000 });
    note(true, 'запасной сервер входа: код получен, хотя основной адрес не находится в DNS');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 30000 });
    await page.waitForSelector('.view-home .track-row', { timeout: 15000 });
    const logText = readLog(profile);
    note(/fallback oauth: oauth\.nonexistent\.invalid → 127\.0\.0\.1:8443 \(ERR_NAME_NOT_RESOLVED\)/.test(logText) && /fallback api: api\.nonexistent\.invalid → 127\.0\.0\.1:8443/.test(logText),
      'переход на запасные адреса API и входа записан в журнал');
    await page.evaluate(() => window.V.support.diagnosticsDialog());
    await page.waitForSelector('.modal .diag-item', { timeout: 20000 });
    const items = await page.$$eval('.modal .diag-item', (els) => els.map((e) => `${e.classList.contains('ok') ? '✓' : '✗'} ${e.textContent}`));
    const verdict = await page.textContent('.modal .diag-verdict');
    await shot(page, '23-fallback-diagnostics');
    const dnsItem = items.find((t) => t.includes('DNS')) || '';
    note(/^✗/.test(dnsItem) && /nonexistent\.invalid/.test(dnsItem) && /запасные адреса/.test(verdict) && items.filter((t) => t.startsWith('✓')).length === 5,
      `диагностика с запасными адресами: «${verdict}» | ${dnsItem}`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal', { state: 'detached', timeout: 3000 });
    // Окно входа: основной адрес не открылся — открывается запасной.
    await page.evaluate(() => { window.V.logout(); });
    await page.locator('.modal').getByRole('button', { name: 'Выйти' }).click();
    await page.waitForSelector('#login-screen:not([hidden]) .login-actions', { timeout: 15000 });
    const winPromise = app.waitForEvent('window', { timeout: 15000 });
    await page.getByRole('button', { name: 'Войти через Яндекс' }).click();
    const auth = await winPromise;
    await auth.waitForSelector('#allow', { timeout: 15000 });
    await auth.click('#allow');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    note(/auth window: trying 127\.0\.0\.1(:8443)?\/oauth\/authorize/.test(readLog(profile)), 'окно входа открылось с запасного адреса');
  } finally {
    await app.close().catch(() => {});
  }
}

// ---------- Сценарий 6: Яндекс заблокирован (DNS), затем — нерабочий прокси ----------

async function scenarioBlocked() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-blocked-'));
  const env = {
    YRM_API_BASE: 'https://api.nonexistent.invalid/api',
    YRM_OAUTH_BASE: 'https://oauth.nonexistent.invalid/oauth',
    YRM_LOGIN_INFO_URL: 'https://login.nonexistent.invalid/info',
  };
  let { app, page } = await launch(profile, env);
  try {
    await page.waitForSelector('#login-screen:not([hidden]) .login-actions', { timeout: 15000 });
    await page.getByRole('button', { name: 'Войти по коду' }).click();
    await page.waitForSelector('.login-error:not([hidden])', { timeout: 30000 });
    const msg = await page.textContent('.login-error');
    await shot(page, '24-blocked-login-error');
    note(/oauth\.nonexistent\.invalid/.test(msg) && /ERR_NAME_NOT_RESOLVED/.test(msg) && /Защищённый DNS/.test(msg), `ошибка входа объясняет причину: «${msg.replace(/\s+/g, ' ').slice(0, 160)}…»`);
    await page.getByRole('button', { name: 'Проверить соединение', exact: true }).click();
    await page.waitForSelector('.modal .diag-item', { timeout: 30000 });
    const verdict = await page.textContent('.modal .diag-verdict');
    await shot(page, '25-blocked-diagnostics');
    note(/Интернет работает/.test(verdict) && /DNS не находит адреса Яндекса/.test(verdict), `вывод проверки: «${verdict}»`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal', { state: 'detached', timeout: 3000 });
    // Окно входа не открывается — понятная ошибка с советом войти по коду.
    await page.getByRole('button', { name: 'Войти через Яндекс' }).click();
    await page.waitForFunction(() => /страницу входа/.test((document.querySelector('.login-error:not([hidden])') || {}).textContent || ''), null, { timeout: 30000 });
    const winMsg = await page.textContent('.login-error');
    note(/ERR_NAME_NOT_RESOLVED/.test(winMsg) && /Войти по коду/.test(winMsg), `окно входа не открылось — объяснение: «${winMsg.replace(/\s+/g, ' ').slice(0, 120)}…»`);
    // Нерабочий прокси в настройках приложения.
    await page.getByRole('button', { name: 'Настройки сети', exact: true }).click();
    await page.waitForSelector('.modal .net-dialog', { timeout: 5000 });
    await page.locator('.modal').getByLabel('Через прокси-сервер').check();
    await page.fill('.modal input[aria-label="Прокси-сервер"]', 'socks5://127.0.0.1:1081');
    await page.locator('.modal').getByRole('button', { name: 'Сохранить и проверить' }).click();
    await page.waitForSelector('.modal .diag-item', { timeout: 30000 });
    const proxyVerdict = await page.textContent('.modal .diag-verdict');
    note(/Не отвечает прокси-сервер из настроек приложения/.test(proxyVerdict), `нерабочий прокси распознан: «${proxyVerdict}»`);
  } finally {
    await app.close().catch(() => {});
  }
  // Нет доступа в интернет вообще (как при блокировке приложения брандмауэром).
  ({ app, page } = await launch(fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-offline-')), { ...env, YRM_NET_PROBE_URLS: 'https://probe.nonexistent.invalid/generate_204' }));
  try {
    await page.waitForSelector('#login-screen:not([hidden]) .login-actions', { timeout: 15000 });
    await page.getByRole('button', { name: 'Проверить соединение', exact: true }).click();
    await page.waitForSelector('.modal .diag-item', { timeout: 30000 });
    const verdict = await page.textContent('.modal .diag-verdict');
    await shot(page, '26-offline-diagnostics');
    note(/нет доступа в интернет/.test(verdict) && /брандмауэр или антивирус/.test(verdict), `без интернета: «${verdict.slice(0, 120)}…»`);
  } finally {
    await app.close().catch(() => {});
  }
}

// ---------- Сценарий 8: скачивание треков ----------

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

/** Теги MP3 через mutagen (если есть python3) — иначе только проверка заголовка ID3. */
function id3Of(file) {
  const { spawnSync } = require('child_process');
  const r = spawnSync('python3', ['-c', 'import sys,json\nfrom mutagen.id3 import ID3\nt=ID3(sys.argv[1],translate=False)\nprint(json.dumps({k:str(v) for k,v in t.items() if not k.startswith("APIC")},ensure_ascii=False))', file], { encoding: 'utf8' });
  if (r.status === 0) return JSON.parse(r.stdout);
  return fs.readFileSync(file).subarray(0, 3).toString() === 'ID3' ? { ID3: true } : null;
}

async function scenarioDownload() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-download-'));
  const target = path.join(profile, 'Мои треки');
  const { app, page, consoleErrors } = await launch(profile);
  try {
    await loginWithToken(page, 'mock-token');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    // Папка загрузок: «Изменить…» (системный диалог выбора папки подменён).
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
    }, target);
    await go(page, '/settings', '.set-body');
    const defDir = await page.textContent('.set-dl-path');
    await page.locator('.set-dl-dir').getByRole('button', { name: 'Изменить…' }).click();
    await page.waitForFunction((d) => document.querySelector('.set-dl-path').textContent === d, target, { timeout: 5000 });
    await page.evaluate(() => document.querySelector('.set-dl-dir').scrollIntoView({ block: 'center' }));
    await shot(page, '40-download-settings');
    note(/ReMusic$/.test(defDir) && await page.isVisible('.set-dl-dir button[aria-label="По умолчанию"], .set-dl-dir button:has-text("По умолчанию")'),
      `папка загрузок: «${defDir}» → выбранная, есть «По умолчанию»`);

    // Один трек: правый клик → «Скачать».
    await go(page, '/liked', '.track-row');
    await page.locator('.track-row').first().click({ button: 'right' });
    await page.waitForSelector('#menu-root .menu', { timeout: 3000 });
    await page.locator('#menu-root .menu-item', { hasText: /^\s*Скачать\s*$/ }).first().click();
    await page.waitForSelector('#dl-dock .dl-row.is-done', { timeout: 20000 });
    await shot(page, '41-download-dock');
    const one = walk(target);
    const tags = one.length === 1 ? id3Of(one[0]) : null;
    note(one.length === 1 && /\.mp3$/.test(one[0]) && path.dirname(one[0]) === target && tags && (tags.ID3 || (tags.TIT2 && tags.TPE1 && tags.TALB)),
      `трек скачан: ${one.map((f) => path.basename(f)).join(', ')} ${tags && !tags.ID3 ? JSON.stringify({ TIT2: tags.TIT2, TPE1: tags.TPE1, TALB: tags.TALB, TRCK: tags.TRCK }) : ''}`);
    await app.evaluate(({ shell }) => {
      global.__shown = [];
      shell.showItemInFolder = (f) => global.__shown.push(f);
    });
    await page.click('#dl-dock .dl-row.is-done .dl-act');
    await page.waitForTimeout(300);
    const shown = await app.evaluate(() => global.__shown);
    note(shown.length === 1 && shown[0] === one[0], '«Показать в папке» открывает скачанный файл');

    // Тот же трек ещё раз — «уже скачан».
    await page.locator('.track-row').first().click({ button: 'right' });
    await page.locator('#menu-root .menu-item', { hasText: /^\s*Скачать\s*$/ }).first().click();
    await page.waitForSelector('#dl-dock .dl-row.is-skipped', { timeout: 10000 });
    note(walk(target).length === 1, 'повторное скачивание пропущено: «уже скачан»');
    await page.click('#dl-dock .dl-close');

    // Альбом целиком: кнопка со стрелкой в шапке.
    const albumId = await page.evaluate(async () => {
      const t = await window.V.call('chart');
      const tr = t && t.chart && t.chart.tracks && t.chart.tracks[0];
      return tr && tr.track && tr.track.albums && tr.track.albums[0] && tr.track.albums[0].id;
    });
    await go(page, `/album/${albumId}`, '.dl-header-btn');
    const n = await page.$$eval('.view-album .track-row, .track-row', (els) => els.length);
    await page.click('.dl-header-btn');
    await page.waitForFunction((k) => document.querySelectorAll('#dl-dock .dl-row.is-done, #dl-dock .dl-row.is-skipped, #dl-dock .dl-row.is-error').length >= k, n, { timeout: 40000 });
    await shot(page, '42-download-album');
    const albumFiles = walk(target).filter((f) => path.dirname(f) !== target);
    const errs = await page.$$eval('#dl-dock .dl-row.is-error .dl-err', (els) => els.map((e) => e.textContent));
    note(albumFiles.length === n && albumFiles.every((f) => /^\d{2}\. .+\.mp3$/.test(path.basename(f))) && new Set(albumFiles.map(path.dirname)).size === 1 && !errs.length,
      `альбом: ${albumFiles.length} из ${n} в «${albumFiles[0] ? path.basename(path.dirname(albumFiles[0])) : '—'}»${errs.length ? `, ошибки: ${errs.join('; ')}` : ''}`);
    const t1 = albumFiles.length ? id3Of(albumFiles.sort()[0]) : null;
    note(t1 && (t1.ID3 || /^1\/\d+$/.test(t1.TRCK || '')), `номер трека в теге: ${t1 && t1.TRCK}`);
    note(consoleErrors.length === 0, `ошибки консоли при скачивании: ${consoleErrors.length ? consoleErrors.join(' || ') : 'нет'}`);
  } finally {
    await app.close().catch(() => {});
  }
}

// ---------- Сценарий: «Закастомить звук» и громкость трека (1.4) ----------

async function scenarioFx() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-fx-'));
  const { app, page, consoleErrors } = await launch(profile);
  try {
    await loginWithToken(page, 'mock-token');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    try {
      await go(page, '/album/12', '.view-album .track-row[data-track-id="1201"]');
      if (await page.evaluate(() => String((window.V.player.current || {}).id) !== '1201')) await page.click('.track-row[data-track-id="1201"] .tr-main');
      await page.evaluate(() => { if (window.V.player.audio.paused) window.V.player.resume(); });
      await waitPlaying(page, 0.3, 15000);
      await page.click('#player .pb-fx');
      await page.waitForSelector('#menu-root .snd-pop .snd-row', { timeout: 5000 });
      const rows = await page.$$eval('#menu-root .snd-row .snd-name b', (els) => els.map((e) => e.textContent));
      await page.hover('#menu-root .snd-row[data-id="slowed"]');
      await page.waitForSelector('#menu-root .snd-fly:not([hidden]) .snd-fly-body', { timeout: 3000 });
      const fly = await page.evaluate(() => {
        const m = document.querySelector('#menu-root .snd-main').getBoundingClientRect();
        const f = document.querySelector('#menu-root .snd-fly').getBoundingClientRect();
        return { right: f.left >= m.right, top: f.top, bottom: f.bottom, h: innerHeight, title: document.querySelector('#menu-root .snd-fly-title b').textContent };
      });
      await shot(page, '50-sound-slowed');
      await page.click('#menu-root .snd-row[data-id="slowed"] .snd-switch');
      await page.waitForTimeout(300);
      const sl = await page.evaluate(() => { const p = window.V.player; return { rate: p.audio.playbackRate, keep: p.audio.preservesPitch, wet: p.graph && p.graph.wet.gain.value, rev: !!(p.graph && p.graph.reverb), on: document.querySelector('#player .pb-fx').classList.contains('active') }; });
      // Тон не меняется: переключатель в меню Slowed
      await page.click('#menu-root .snd-fly .snd-opt .snd-switch');
      await page.waitForTimeout(150);
      const keep = await page.evaluate(() => window.V.player.audio.preservesPitch);
      await page.hover('#menu-root .snd-row[data-id="nightcore"]');
      await page.waitForFunction(() => /Nightcore/.test((document.querySelector('#menu-root .snd-fly-title b') || {}).textContent || ''), null, { timeout: 3000 });
      await page.click('#menu-root .snd-row[data-id="nightcore"] .snd-switch');
      await page.waitForFunction(() => window.V.player.fx.nightcore.on, null, { timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(150);
      const nc = await page.evaluate(() => { const f = window.V.player.fx; return { rate: window.V.player.audio.playbackRate, slowed: f.slowed.on, nc: f.nightcore.on, keep: window.V.player.audio.preservesPitch }; });
      // 8D: плавно и «в бит»
      await page.hover('#menu-root .snd-row[data-id="e8d"]');
      await page.waitForFunction(() => /8D/.test((document.querySelector('#menu-root .snd-fly-title b') || {}).textContent || ''), null, { timeout: 3000 });
      await page.click('#menu-root .snd-fly .snd-mode[data-m="sweep"]');
      await page.waitForTimeout(400);
      const d1 = await page.evaluate(() => { const g = window.V.player.graph; return { lfo: !!(g && g.lfo), mode: g && g.mode8d }; });
      await shot(page, '51-sound-8d');
      await page.click('#menu-root .snd-fly .snd-mode[data-m="beat"]');
      await page.waitForTimeout(2600);
      const d2 = await page.evaluate(() => { const p = window.V.player; return { lfo: !!p.graph.lfo, beat: !!p._beatTimer, hits: p._beat ? p._beat.hits : 0, pan: p.graph.pan.pan.value }; });
      // Bass boost
      await page.hover('#menu-root .snd-row[data-id="bass"]');
      await page.waitForFunction(() => /Bass/.test((document.querySelector('#menu-root .snd-fly-title b') || {}).textContent || ''), null, { timeout: 3000 });
      await page.click('#menu-root .snd-fly .snd-chip >> text=Мощный');
      await page.waitForTimeout(400);
      const bs = await page.evaluate(() => { const p = window.V.player; return { on: p.fx.bass.on, gain: p.fx.bass.gain, node: p.graph.bass.gain.value, limited: p.graph.limited }; });
      const vals = await page.$$eval('#menu-root .snd-row .snd-val', (els) => els.map((e) => e.textContent));
      await shot(page, '52-sound-all');
      // Сброс
      await page.click('#menu-root .snd-reset');
      await page.waitForTimeout(400);
      const rs = await page.evaluate(() => { const p = window.V.player; return { active: p.fxActive, rate: p.audio.playbackRate, limited: p.graph.limited, lfo: !!p.graph.lfo, beat: !!p._beatTimer, btn: document.querySelector('#player .pb-fx').classList.contains('active') }; });
      // Esc сначала закрывает меню эффекта, второй Esc — всё окошко.
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
      const flyClosed = await page.evaluate(() => !!document.querySelector('#menu-root .snd-pop') && document.querySelector('#menu-root .snd-fly').hidden);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      const closed = flyClosed && await page.evaluate(() => !document.querySelector('#menu-root .snd-pop'));
      note(rows.join(',') === 'Slowed,Nightcore,8D,Bass boost' && fly.right && fly.bottom <= fly.h && /Slowed/.test(fly.title),
        `«Закастомить звук»: строки ${rows.join(', ')}, меню эффекта справа (${JSON.stringify(fly)})`);
      note(Math.abs(sl.rate - 0.8) < 0.01 && sl.keep === false && sl.rev && sl.on && keep === true,
        `Slowed: скорость ${sl.rate}, тон замедляется (preservesPitch=${sl.keep}), реверб подключён (${sl.rev}); переключатель «Тон тоже замедляется» сохраняет тон (${keep})`);
      note(Math.abs(nc.rate - 1.25) < 0.01 && nc.nc && !nc.slowed && nc.keep === false, `Nightcore ${nc.rate}× выключает Slowed (${JSON.stringify(nc)})`);
      note(d1.lfo && /^sweep/.test(d1.mode || '') && !d2.lfo && d2.beat && d2.hits >= 1, `8D: плавный переход (LFO) и «в бит» — перескоков за 2,6 с: ${d2.hits} ${JSON.stringify({ d1, d2 })}`);
      note(bs.on && bs.gain === 12 && bs.node > 11 && bs.limited && /\+12/.test(vals[3] || ''), `Bass boost +${bs.gain} дБ, ограничитель включён (${JSON.stringify(bs)}; ${vals.join(' | ')})`);
      note(!rs.active && rs.rate === 1 && !rs.limited && !rs.lfo && !rs.beat && !rs.btn && closed, `«Сбросить» выключает всё, Esc закрывает окно (${JSON.stringify(rs)})`);

      // Громкость трека: из меню трека, запоминается
      await page.click('.view-album .track-row[data-track-id="1201"]', { button: 'right' });
      await page.locator('#menu-root .menu-item', { hasText: 'Громкость трека' }).first().click();
      await page.waitForSelector('.modal-track-volume .tv-range', { timeout: 4000 });
      await page.evaluate(() => {
        const r = document.querySelector('.modal-track-volume .tv-range');
        r.value = '6';
        r.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.waitForTimeout(300);
      await shot(page, '53-track-volume');
      await page.locator('.modal-track-volume .btn-primary').click();
      const tv = await page.evaluate(() => { const p = window.V.player; return { db: p.trackGainOf(p.current), saved: JSON.stringify(window.V.settings.get('trackGain')), master: p.graph.master.gain.value, base: p.volume * p.volume, limited: p.graph.limited }; });
      await page.click('.view-album .track-row[data-track-id="1201"]', { button: 'right' });
      const lbl = await page.locator('#menu-root .menu-item', { hasText: 'Громкость трека' }).first().textContent();
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.V.player.setTrackGain(window.V.player.current, 0));
      const tv0 = await page.evaluate(() => { const p = window.V.player; return { master: p.graph.master.gain.value, base: p.volume * p.volume, limited: p.graph.limited }; });
      note(tv.db === 6 && /1201/.test(tv.saved) && Math.abs(tv.master / tv.base - 1.995) < 0.05 && tv.limited && /\+6 дБ/.test(lbl) && Math.abs(tv0.master - tv0.base) < 0.001 && !tv0.limited,
        `громкость трека +6 дБ запомнилась (${tv.saved}), в меню «${lbl.trim()}», усиление ×${(tv.master / tv.base).toFixed(2)} с ограничителем; сброс до 0 дБ`);
    } catch (e) {
      note(false, `1.4 «Закастомить звук»: ${String(e.message).split('\n')[0]}`);
      await shot(page, '59-fail-sound').catch(() => {});
    } finally {
      await page.keyboard.press('Escape').catch(() => {});
      await page.evaluate(() => {
        window.V.player.resetFx();
        if (window.V.player.current) window.V.player.setTrackGain(window.V.player.current, 0);
      }).catch(() => {});
    }

    note(consoleErrors.length === 0, `звук: ошибки консоли: ${consoleErrors.length ? consoleErrors.join(' || ') : 'нет'}`);
  } finally {
    await app.close().catch(() => {});
  }
}

// ---------- Сценарий: офлайн-режим (1.4) ----------

// ---------- Детектор ударных в настоящем Web Audio: пульсация «Бас и ударные» и 8D «В бит» ----------
function makeDrumTrack(dir) {
  // 100 уд/мин: бочка на 1 и 3, малый на 2 и 4, бас восьмыми, хэты — как в поп/роке («через раз» раньше).
  const SR = 44100;
  const bpm = 100;
  const P = 60 / bpm;
  const dur = 24;
  const N = SR * dur;
  const x = new Float32Array(N);
  let seed = 99;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  const hits = [];
  for (let b = 0; b * P < dur - 0.5; b++) {
    const t0 = b * P;
    const i0 = Math.round(t0 * SR);
    hits.push(+t0.toFixed(3));
    let ph = 0;
    for (let i = 0; i < SR * 0.3 && i0 + i < N; i++) {
      const t = i / SR;
      if (b % 2 === 0) {
        ph += (2 * Math.PI * (48 + 110 * Math.exp(-t / 0.03))) / SR;
        x[i0 + i] += Math.min(1, t / 0.002) * Math.exp(-t / 0.13) * Math.sin(ph);
      } else {
        x[i0 + i] += 0.9 * (0.6 * rnd() * Math.exp(-t / 0.08) + 0.5 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t / 0.06));
      }
    }
    for (let h = 0; h < 2; h++) {
      const j0 = Math.round((t0 + (h * P) / 2) * SR);
      let prev = 0;
      for (let i = 0; i < SR * 0.05 && j0 + i < N; i++) {
        const n = rnd();
        x[j0 + i] += 0.04 * (n - prev) * Math.exp(-i / SR / 0.02);
        prev = n;
      }
    }
  }
  const notes = [41.2, 55, 49, 61.7];
  let ph = 0;
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const step = Math.floor(t / (P / 2));
    ph = (ph + notes[Math.floor(step / 2) % notes.length] / SR) % 1;
    const local = t - step * (P / 2);
    x[i] += 0.3 * Math.exp(-local / 0.3) * (2 * ph - 1);
  }
  const pcm = Buffer.alloc(N * 2);
  for (let i = 0; i < N; i++) pcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(x[i] * 0.45 * 32767))), i * 2);
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0);
  hdr.writeUInt32LE(36 + pcm.length, 4);
  hdr.write('WAVEfmt ', 8);
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20);
  hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(SR, 24);
  hdr.writeUInt32LE(SR * 2, 28);
  hdr.writeUInt16LE(2, 32);
  hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36);
  hdr.writeUInt32LE(pcm.length, 40);
  const wav = path.join(dir, 'drums.wav');
  const mp3 = path.join(dir, 'drums.mp3');
  fs.writeFileSync(wav, Buffer.concat([hdr, pcm]));
  require('child_process').execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wav, '-c:a', 'libmp3lame', '-b:a', '192k', mp3]);
  return { file: mp3, hits, P };
}

async function scenarioBeat() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-beat-'));
  const drums = makeDrumTrack(profile);
  mock.audioOverride.file = drums.file;
  const { app, page, consoleErrors } = await launch(profile);
  try {
    await loginWithToken(page, 'mock-token');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    await page.evaluate(() => { window.V.settings.patch('mainBg', { mode: 'pulse' }); window.V.settings.set('pulseSource', 'bass'); });
    await go(page, '/album/12', '.view-album .track-row[data-track-id="1201"]');
    if (await page.evaluate(() => String((window.V.player.current || {}).id) !== '1201')) await page.click('.track-row[data-track-id="1201"] .tr-main');
    await page.evaluate(() => {
      const p = window.V.player;
      if (p.audio.paused) p.resume();
      window.__beats = [];
      // Время события в аудиоконтексте → позиция в треке: позиция сейчас минус «возраст» события.
      window.__beatOff = window.V.beat.on((ev) => {
        const ctx = p.graph.ctx;
        window.__beats.push({ pos: p.audio.currentTime - (ctx.currentTime - ev.t), kind: ev.kind, band: ev.band, s: ev.strength, grid: !!ev.onGrid, confirm: !!ev.confirm, locked: ev.locked });
      });
    });
    await waitPlaying(page, 0.3, 15000);
    await page.waitForTimeout(12000);
    const r = await page.evaluate(() => ({ beats: window.__beats, pulse: window.V.pulse.state(), state: window.V.beat.state(), pos: window.V.player.audio.currentTime }));
    await page.evaluate(() => window.__beatOff());
    const fl = r.beats.filter((b) => !b.confirm && b.pos > 3);
    const hits = drums.hits.filter((t) => t > 3.2 && t < r.pos - 0.3);
    const lagOf = (t) => fl.map((b) => b.pos - t).filter((d) => d > -0.12 && d < 0.15).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
    const lags = hits.map(lagOf).filter((d) => d !== undefined);
    const recall = lags.length / Math.max(1, hits.length);
    const med = lags.length ? lags.slice().sort((a, b) => a - b)[lags.length >> 1] : 0;
    const strong = fl.filter((b) => b.s >= 0.7);
    const onHit = strong.filter((b) => drums.hits.some((t) => Math.abs(b.pos - t) < 0.12)).length / Math.max(1, strong.length);
    note(r.pulse.byBeat && r.pulse.beats >= hits.length * 0.8, `пульсация «Бас и ударные» идёт от детектора ударных (${r.pulse.beats} вспышек, ${JSON.stringify(r.state)})`);
    note(recall >= 0.95, `каждая доля — и бочка (1, 3), и малый (2, 4) — даёт вспышку: ${lags.length}/${hits.length}, задержка ~${Math.round(med * 1000)} мс`);
    note(onHit >= 0.85, `сильные вспышки — на ударах: ${(onHit * 100).toFixed(0)}% из ${strong.length}`);
    note(r.state.locked && Math.abs(r.state.bpm - 100) <= 3, `темп найден: ${r.state.bpm} уд/мин (на самом деле 100)`);
    // 8D «В бит»: перескоки на долях.
    await page.evaluate(() => {
      const p = window.V.player;
      p.setFx('e8d', { on: true, mode: 'beat', width: 90, speed: 8 });
    });
    await page.waitForTimeout(200);
    const h0 = await page.evaluate(() => (window.V.player._beat ? window.V.player._beat.hits : -1));
    await page.waitForTimeout(4000);
    const h1 = await page.evaluate(() => ({ hits: window.V.player._beat ? window.V.player._beat.hits : -1, timer: !!window.V.player._beatTimer, sub: !!window.V.player._beatOff }));
    const flips = h1.hits - h0;
    note(h1.timer && h1.sub && flips >= 6 && flips <= 12, `8D «В бит»: ${flips} перескоков за 4 с (долей ~6,7) ${JSON.stringify(h1)}`);
    await page.evaluate(() => window.V.player.setFx('e8d', { on: false }));
    await page.evaluate(() => window.V.settings.patch('mainBg', { mode: 'default' }));
    await page.waitForTimeout(300);
    const off = await page.evaluate(() => window.V.beat.state());
    note(!off.running && off.listeners === 0, `выключили пульсацию и 8D — детектор остановлен (${JSON.stringify(off)})`);
    note(!consoleErrors.length, `без ошибок в консоли (${consoleErrors.slice(0, 3).join(' | ')})`);
  } finally {
    mock.audioOverride.file = '';
    await app.close();
  }
}

// ---------- YouTube просит подтвердить, что вы не бот ----------

async function scenarioYtCheck() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-ytcheck-'));
  Object.assign(mock.ytMock, { apiBot: true, pageCheck: true, ad: true });
  const { app, page, consoleErrors } = await launch(profile);
  // Окна главного процесса: скрытый плеер YouTube и окно проверки.
  const wins = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({
    id: w.id, title: w.getTitle(), visible: w.isVisible(), url: w.webContents.getURL(), muted: w.webContents.isAudioMuted(),
  })));
  const inWin = (id, js) => app.evaluate(({ BrowserWindow }, a) => {
    const w = BrowserWindow.fromId(a.id);
    return w && !w.isDestroyed() ? w.webContents.executeJavaScript(a.js) : null;
  }, { id, js });
  const engineWin = async () => (await wins()).find((w) => !w.visible && /\/yt\/watch|about:blank/.test(w.url) && !/подтвердите/.test(w.title));
  try {
    await loginWithToken(page, 'mock-token');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    const mapYt = () => page.evaluate(() => window.V.settings.set('replacements', { 3106: {
      source: 'youtube', id: 'ytDym000001', title: 'Северный экспресс — Дым (Official Video)', artist: 'Северный экспресс', duration: 187000, cover: '', auto: false, at: Date.now(),
      orig: { title: 'Дым', artist: 'Северный экспресс', duration: 187000 },
    } }));
    await mapYt();
    await go(page, '/album/31', '.view-album .track-row[data-track-id="3106"]');
    await page.click('.track-row[data-track-id="3106"] .tr-main');
    await page.waitForSelector('.yt-check-modal', { timeout: 20000 });
    const s0 = await stats();
    const modalText = await page.$eval('.yt-check-modal', (e) => e.textContent);
    note(s0.ytBot >= 1 && s0.ytWatch && s0.ytWatch.check >= 1 && /не бот/.test(modalText),
      `YouTube отказал напрямую (LOGIN_REQUIRED ×${s0.ytBot}), страница ролика тоже просит проверку → приложение предлагает её пройти`);
    await shot(page, '60-yt-check-prompt');

    await page.click('.yt-check-modal .btn-primary');
    let check = null;
    for (let i = 0; i < 40 && !check; i++) {
      check = (await wins()).find((w) => w.visible && /подтвердите/.test(w.title) && /\/yt\/watch/.test(w.url));
      if (!check) await page.waitForTimeout(250);
    }
    note(!!check && check.muted, `открылось окно проверки YouTube (${check ? check.url.replace(/^.*\/ext/, '') : 'нет'}), звук в нём выключен`);
    if (!check) throw new Error('нет окна проверки');
    for (let i = 0; i < 40; i++) {
      if (await inWin(check.id, '!!document.getElementById("mock-pass")').catch(() => false)) break;
      await page.waitForTimeout(250);
    }
    const png = await app.evaluate(async ({ BrowserWindow }, id) => (await BrowserWindow.fromId(id).webContents.capturePage()).toPNG().toString('base64'), check.id);
    fs.writeFileSync(path.join(OUT, '61-yt-check-window.png'), Buffer.from(png, 'base64'));
    await inWin(check.id, 'document.getElementById("mock-pass").click()');
    let closed = false;
    for (let i = 0; i < 60 && !closed; i++) {
      closed = !(await wins()).some((w) => w.id === check.id);
      if (!closed) await page.waitForTimeout(250);
    }
    note(closed, 'проверку прошли («Я не робот») — ролик заиграл, окно закрылось само');

    await page.waitForFunction(() => window.V.player.stream && window.V.player.stream.extWeb, null, { timeout: 20000 });
    await waitPlaying(page, 1.0, 40000);
    const eng = await engineWin();
    const mk = eng ? await inWin(eng.id, 'JSON.stringify(window.__mock || null)').then(JSON.parse).catch(() => null) : null;
    const s1 = await stats();
    const st1 = await audioState(page);
    note(st1.src.startsWith('yt:ytDym000001') && !st1.paused && st1.t > 1 && s1.ytWatch.ok >= 2,
      `трек играет через скрытую страницу ролика: ${st1.src}, ${st1.t.toFixed(1)} с (страниц: проверка ${s1.ytWatch.check}, без проверки ${s1.ytWatch.ok})`);
    note(!!mk && mk.adShown >= 1 && mk.adSkipped >= 1 && (s1.ytAd || 0) >= 1, `реклама перед роликом заглушена и пропущена кнопкой «Пропустить» (${JSON.stringify(mk)})`);
    const badge = await page.$eval('#player .pb-badge', (e) => `${e.textContent} · ${e.title}`).catch(() => '');
    note(/YouTube/.test(badge), `значок источника: «${badge.slice(0, 90)}…»`);
    await shot(page, '62-yt-web-playing');

    // Пауза, продолжение, громкость, перемотка
    await page.evaluate(() => window.V.player.pause());
    await page.waitForTimeout(1500);
    const vp = await inWin(eng.id, '(() => { const v = document.querySelector("video"); return { paused: v.paused, t: v.currentTime }; })()');
    const a1 = await audioState(page);
    await page.waitForTimeout(800);
    const a2 = await audioState(page);
    note(vp.paused && a1.paused && Math.abs(a2.t - a1.t) < 0.05, `пауза: ролик на странице стоит (${vp.t.toFixed(1)} с), время в плеере не идёт`);
    await page.evaluate(() => window.V.player.setVolume(0.5));
    await page.evaluate(() => window.V.player.resume());
    await waitPlaying(page, a2.t + 0.8, 15000);
    await page.waitForTimeout(800);
    const vol = await inWin(eng.id, '(() => { const v = document.querySelector("video"); return { vol: document.getElementById("movie_player").getVolume(), muted: v.muted, paused: v.paused }; })()');
    const w2 = await engineWin();
    note(!vol.paused && !vol.muted && Math.abs(vol.vol - 25) <= 1 && w2 && !w2.muted, `продолжили; громкость 50% → плеер YouTube ${vol.vol}/100, звук страницы включён`);
    await page.evaluate(() => window.V.player.seek(60));
    await page.waitForTimeout(1200);
    const sk = await inWin(eng.id, 'document.querySelector("video").currentTime');
    const as = await audioState(page);
    note(sk >= 59.5 && sk < 64 && as.t >= 59.5 && as.t < 64, `перемотка на 1:00: страница ${sk.toFixed(1)} с, плеер ${as.t.toFixed(1)} с`);

    // Конец ролика → следующий трек
    const dur = await page.evaluate(() => window.V.player.audio.duration);
    await page.evaluate((d) => window.V.player.seek(d - 2.5), dur);
    await page.waitForFunction(() => window.V.player.current && String(window.V.player.current.id) !== '3106', null, { timeout: 20000 });
    await page.waitForTimeout(1500);
    const after = await audioState(page);
    const eng2 = await engineWin();
    note(!String(after.src).startsWith('yt:') && (!eng2 || eng2.url === 'about:blank'), `ролик доиграл → следующий трек «${after.title}» из Яндекса, скрытая страница закрыта (${eng2 ? eng2.url : 'окна нет'})`);

    // «Пропустить трек»: cookie проверки удалены — снова спрашивает; отказались → трек пропущен
    await page.evaluate(() => window.V.youtube.logout());
    await page.evaluate(() => { window.V.youtube.state.webSince = Date.now(); });
    await page.click('.track-row[data-track-id="3106"] .tr-main');
    await page.waitForSelector('.yt-check-modal', { timeout: 20000 });
    await page.locator('.yt-check-modal .btn', { hasText: 'Пропустить трек' }).click();
    await page.waitForFunction(() => window.V.player.current && String(window.V.player.current.id) !== '3106', null, { timeout: 15000 });
    const toast = await page.$$eval('.toast', (els) => els.map((e) => e.textContent).join(' | '));
    note(/не бот/.test(toast), `отказались от проверки → тост «${toast.slice(0, 120)}» и следующий трек`);
    note(!consoleErrors.length, `без ошибок в консоли (${consoleErrors.slice(0, 3).join(' | ')})`);
  } finally {
    Object.assign(mock.ytMock, { apiBot: false, pageCheck: false, ad: false });
    await app.close();
  }
}

// ---------- Гостевой режим «У меня нет Яндекса» ----------

async function scenarioGuest() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-guest-'));
  let { app, page, consoleErrors } = await launch(profile);
  const errors = [];
  const dlCount = (s) => Object.entries(s.routes || {}).filter(([k]) => /download-info/.test(k)).reduce((a, [, v]) => a + v, 0);
  try {
    await page.waitForSelector('#login-screen:not([hidden]) .login-guest', { timeout: 15000 });
    const btnText = await page.$eval('.login-guest', (e) => e.textContent);
    note(/У меня нет Яндекса/.test(btnText) && /Отключается музыка Яндекс Музыки/.test(btnText), `экран входа: «${btnText.slice(0, 90)}…»`);
    await shot(page, '63-guest-login');

    const s0 = await stats();
    await page.click('.login-guest');
    await page.waitForSelector('#main-screen:not([hidden]) .view-guest', { timeout: 15000 });
    await page.waitForSelector('.view-guest [data-section="youtube"] .track-row', { timeout: 15000 });
    await page.waitForSelector('.view-guest [data-section="soundcloud"] .track-row', { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('.view-guest [data-section="releases"] .card, .view-guest [data-section="chart"] .track-row'), null, { timeout: 15000 }).catch(() => {});
    const home = await page.evaluate(() => {
      const shown = (sel) => { const b = document.querySelector(sel); return !!b && getComputedStyle(b).display !== 'none'; };
      return {
        acc: window.V.lib.account,
        body: document.body.className,
        yt: document.querySelectorAll('[data-section="youtube"] .track-row').length,
        ytTitle: (document.querySelector('[data-section="youtube"] .section-title') || {}).textContent,
        sc: document.querySelectorAll('[data-section="soundcloud"] .track-row').length,
        ya: document.querySelectorAll('[data-section="releases"] .card, [data-section="chart"] .track-row').length,
        coll: shown('.sb-item[data-route="collection/playlists"]') || shown('.sb-pl-head'),
        liked: shown('.sb-std .sb-item[data-route="liked"]'),
        note: (document.querySelector('.tb-guest') || {}).textContent,
      };
    });
    const s1 = await stats();
    note(home.acc && home.acc.guest && /guest-mode/.test(home.body) && !home.coll && home.liked && home.note === 'Гость',
      `гостевой режим: аккаунт «${home.acc && home.acc.name}», плейлисты и коллекция Яндекса скрыты, «Мне нравится» осталось, в шапке «Гость»`);
    note(home.yt >= 3 && home.sc >= 3 && (s1.ytm || []).some((x) => /VLmockTop100RU/.test(x)), `главная: «${home.ytTitle}» (${home.yt}), «В тренде на SoundCloud» (${home.sc})`);
    note(home.ya > 0 && (s1.anon || 0) > (s0.anon || 0) && s1.unauthorized === s0.unauthorized,
      `каталог Яндекса без входа: ${home.ya} карточек и треков, анонимных запросов ${(s1.anon || 0) - (s0.anon || 0)}, отказов 401 — ${s1.unauthorized - s0.unauthorized}`);
    await shot(page, '64-guest-home');

    // Поиск: Яндекс (анонимно) + SoundCloud + YouTube
    await page.fill('#search-input', 'Обратный билет');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.view-guest-search', { timeout: 15000 });
    await page.waitForFunction(() => document.querySelectorAll('.view-guest-search .search-all .track-row').length && document.querySelectorAll('.view-guest-search .track-row[data-track-id^="ext-"]').length, null, { timeout: 15000 });
    const srch = await page.evaluate(() => ({
      tabs: [...document.querySelectorAll('.guest-src-tabs .tab')].map((t) => t.textContent),
      titles: [...document.querySelectorAll('.view-guest-search .section-title')].map((t) => t.textContent),
      ya: [...document.querySelectorAll('.view-guest-search .search-all .track-row')].map((r) => r.dataset.trackId),
      ext: [...document.querySelectorAll('.view-guest-search .track-row[data-track-id^="ext-"]')].map((r) => r.dataset.trackId),
    }));
    note(srch.tabs.join(',') === 'Всё,Яндекс Музыка,SoundCloud,YouTube,Spotify' && srch.ya.length > 0 && srch.ext.some((x) => x.startsWith('ext-soundcloud-')) && srch.ext.some((x) => x.startsWith('ext-youtube-')),
      `поиск: вкладки ${srch.tabs.join(' / ')}; разделы: ${srch.titles.join(', ')}`);
    await shot(page, '65-guest-search');

    // Трек Яндекса звучит с SoundCloud, к Яндексу за звуком не ходим
    const s2 = await stats();
    await page.click(`.view-guest-search .search-all .track-row[data-track-id="${srch.ya[0]}"] .tr-main`);
    await waitPlaying(page, 1.0, 25000);
    const st = await page.evaluate(() => ({ src: window.V.player.stream && window.V.player.stream.extSource, label: window.V.player.stream && window.V.player.stream.label, id: String(window.V.player.current.id), title: window.V.player.current.title }));
    const s3 = await stats();
    const toasts = await page.$$eval('.toast', (els) => els.map((e) => e.textContent).join(' | '));
    note(st.src === 'soundcloud' && dlCount(s3) === dlCount(s2) && /Гостевой режим/.test(toasts),
      `трек Яндекса «${st.title}» звучит с SoundCloud («${st.label}»), запросов звука к Яндексу: ${dlCount(s3) - dlCount(s2)}; тост «${toasts.slice(0, 80)}…»`);

    // «Мне нравится» на устройстве: трек SoundCloud и трек Яндекса
    await page.click('.guest-src-tabs .tab:has-text("SoundCloud")');
    await page.waitForSelector('.view-guest-search .track-row[data-track-id^="ext-soundcloud-"]', { timeout: 15000 });
    const extId = await page.$eval('.view-guest-search .track-row[data-track-id^="ext-soundcloud-"]', (r) => r.dataset.trackId);
    await page.click(`.track-row[data-track-id="${extId}"] .like-btn`, { force: true });
    await page.evaluate(() => window.V.lib.toggleLike(window.V.player.current));
    await go(page, '/liked', '.view-liked .track-row');
    const liked = await page.$$eval('.view-liked .track-row', (rs) => rs.map((r) => r.dataset.trackId));
    note(liked.includes(extId) && liked.includes(st.id), `«Мне нравится» гостя: ${liked.join(', ')}`);
    await go(page, '/collection/playlists', '.view-guest-coll');
    const coll = await page.$eval('.view-guest-coll', (e) => e.textContent);
    note(/Войти в Яндекс/.test(coll) && /Мне нравится/.test(coll), 'коллекция гостя: «Мне нравится» и подсказка про вход');

    // Настройки
    await go(page, '/settings', '.guest-card');
    const set = await page.evaluate(() => ({
      card: document.querySelector('.guest-card').textContent,
      rows: [...document.querySelectorAll('#set-account .setting-name')].map((e) => e.textContent),
      stat: [...document.querySelectorAll('#set-playback .setting-name')].some((e) => /статистику/.test(e.textContent)),
      seg: [...document.querySelectorAll('#set-sources .set-rep-source .seg button')].map((b) => b.textContent),
    }));
    note(/Гостевой режим/.test(set.card) && set.rows.includes('Каталог Яндекс Музыки') && set.rows.includes('Откуда звучат треки') && !set.stat && !set.seg.includes('Выкл'),
      `настройки гостя: ${set.rows.join(', ')}; в «Других платформах» без «Выкл»: ${set.seg.join('/')}`);
    await shot(page, '66-guest-settings');

    // Каталог выключен: только SoundCloud и YouTube
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('#set-account .setting-row')].find((r) => /Каталог Яндекс Музыки/.test(r.textContent));
      row.querySelector('input[type=checkbox]').click();
    });
    await page.waitForTimeout(300);
    const radioHidden = await page.evaluate(() => document.body.classList.contains('guest-nocat') && getComputedStyle(document.querySelector('.sb-item[data-route="radio"]')).display === 'none');
    const s4 = await stats();
    await go(page, '/album/32', '.view-guest-off');
    await go(page, '/', '.view-guest [data-section="youtube"] .track-row');
    await page.waitForTimeout(800);
    const s5 = await stats();
    const yaSections = await page.$$eval('.view-guest [data-section="releases"] .card, .view-guest [data-section="chart"] .track-row', (e) => e.length);
    note(radioHidden && yaSections === 0 && (s5.anon || 0) === (s4.anon || 0),
      `каталог выключен: радио скрыто, альбом — заглушка, на главной только YouTube и SoundCloud (запросов к Яндексу: ${(s5.anon || 0) - (s4.anon || 0)})`);
    errors.push(...consoleErrors);

    // Перезапуск: сразу гостевой режим, «Мне нравится» на месте
    await app.close();
    ({ app, page, consoleErrors } = await launch(profile));
    await page.waitForSelector('#main-screen:not([hidden]) .view-guest', { timeout: 15000 });
    const again = await page.evaluate(() => ({ guest: !!(window.V.lib.account && window.V.lib.account.guest), liked: window.V.lib.liked.size, login: !document.getElementById('login-screen').hidden }));
    note(again.guest && again.liked >= 2 && !again.login, `после перезапуска — сразу гостевой режим без экрана входа, «Мне нравится»: ${again.liked}`);
    await page.click('.tb-account');
    await page.locator('.menu-item', { hasText: 'Войти в Яндекс' }).click();
    await page.waitForSelector('#login-screen:not([hidden]) .login-guest', { timeout: 15000 });
    const off = await page.evaluate(() => window.V.settings.get('guest').on);
    note(off === false, 'меню аккаунта → «Войти в Яндекс» → экран входа (гостевой режим выключен)');
    errors.push(...consoleErrors);
    note(!errors.length, `без ошибок в консоли (${errors.slice(0, 3).join(' | ')})`);
  } finally {
    await app.close();
  }
}

async function scenarioProfile() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-profile-'));
  let { app, page, consoleErrors } = await launch(profile);
  const errors = [];
  // Картинка 640×400: слева красная половина, справа синяя, в центре белый круг.
  const makePng = () => page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 400;
    const g = c.getContext('2d');
    g.fillStyle = '#e53935';
    g.fillRect(0, 0, 320, 400);
    g.fillStyle = '#1e88e5';
    g.fillRect(320, 0, 320, 400);
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(320, 200, 90, 0, Math.PI * 2);
    g.fill();
    return c.toDataURL('image/png').split(',')[1];
  });
  const topbar = () => page.evaluate(() => {
    const b = document.querySelector('.tb-account');
    const img = b.querySelector('.avatar img');
    return { name: b.querySelector('.tb-account-name').textContent, img: img ? img.getAttribute('src').slice(0, 22) : '', letter: b.querySelector('.avatar').firstChild.textContent };
  });
  try {
    await loginWithToken(page, 'mock-token');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    const orig = await topbar();
    await go(page, '/settings', '#set-account .account-card .pf-avatar-btn');
    await page.locator('#set-account .account-card .btn', { hasText: 'Изменить' }).click();
    await page.waitForSelector('.modal-profile .pf-stage .avatar');
    await page.fill('.modal-profile .pf-name', 'Миша Тестов');
    await page.setInputFiles('.modal-profile input[type=file]', { name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(await makePng(), 'base64') });
    await page.waitForSelector('.modal-profile .pf-canvas');
    const box = await page.locator('.modal-profile .pf-canvas').boundingBox();
    // Сдвигаем фото вправо (в кадр попадает больше красного) и приближаем ползунком.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.evaluate(() => {
      const z = document.querySelector('.modal-profile .pf-zoom');
      z.value = '150';
      z.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const dlg = await page.evaluate(() => ({ zoom: !document.querySelector('.modal-profile .pf-zoom-row').hidden, drop: [...document.querySelectorAll('.modal-profile .pf-actions .btn')].map((b) => (b.hidden ? '' : b.textContent)).filter(Boolean), note: document.querySelector('.modal-profile .pf-note').textContent }));
    await shot(page, '67-profile-dialog');
    await page.locator('.modal-profile .modal-foot .btn', { hasText: 'Сохранить' }).click();
    await page.waitForFunction(() => document.querySelector('.tb-account-name').textContent === 'Миша Тестов', null, { timeout: 5000 });
    const after = await topbar();
    const saved = await page.evaluate(async () => {
      const all = JSON.parse(localStorage.getItem('yrm.profiles') || '{}');
      const k = Object.keys(all)[0];
      const p = all[k] || {};
      const img = new Image();
      img.src = p.avatar || '';
      await img.decode().catch(() => {});
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const px = (x, y) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3);
      return { k, name: p.name, len: (p.avatar || '').length, type: (p.avatar || '').slice(5, 15), w: img.naturalWidth, h: img.naturalHeight, left: px(10, 128), x60: px(60, 128), mid: px(128, 128), right: px(250, 128), uid: String(window.V.lib.account.uid) };
    });
    const card = await page.$eval('#set-account .account-card', (e) => e.textContent);
    note(after.name === 'Миша Тестов' && /^data:image\/(webp|jpeg)/.test(after.img) && /в Яндексе — Иван Петров/.test(card) && /ivan\.petrov/.test(card),
      `свой профиль Яндекс-аккаунта: в шапке «${after.name}» с аватаркой (${after.img}…), было «${orig.name}»; в карточке «в Яндексе — Иван Петров»`);
    const reddish = (c) => c[0] > 180 && c[2] < 90;
    const bluish = (c) => c[2] > 180 && c[0] < 90;
    // Без сдвига круг стоял бы по центру (x=60 — белый, справа — синий), без приближения центр кадра был бы красным.
    const white = (c) => c.every((v) => v > 200);
    note(saved.k === `u${saved.uid}` && saved.w === 256 && saved.h === 256 && saved.len < 60000 && reddish(saved.left) && reddish(saved.x60) && white(saved.mid) && white(saved.right) && !bluish(saved.right),
      `аватарка сохранена ${saved.type} ${saved.w}×${saved.h}, ${Math.round(saved.len / 1024)} КБ, кадр сдвинут и приближен (x=10 ${saved.left}, x=60 ${saved.x60}, центр ${saved.mid}, x=250 ${saved.right}); ползунок ${dlg.zoom}, кнопки ${dlg.drop.join('/')}`);
    await go(page, '/', '.view-home .shelf .card');
    const greet = await page.evaluate(() => [...document.querySelectorAll('.home-greeting, .wave-kicker')].map((e) => e.textContent).join(' '));
    note(/Миша/.test(greet), `приветствие на главной: «${greet.trim()}»`);

    // Перезапуск: профиль на месте; затем «Как в Яндексе» из меню аккаунта.
    await app.close();
    ({ app, page, consoleErrors } = await launch(profile));
    await page.waitForSelector('#main-screen:not([hidden]) .tb-account', { timeout: 15000 });
    const again = await topbar();
    await page.click('.tb-account');
    await page.locator('.menu-item', { hasText: 'Имя и аватарка' }).click();
    await page.waitForSelector('.modal-profile .pf-canvas', { timeout: 5000 });
    await page.locator('.modal-profile .modal-foot .btn', { hasText: 'Как в Яндексе' }).click();
    await page.waitForFunction((n) => document.querySelector('.tb-account-name').textContent === n, orig.name, { timeout: 5000 });
    const reset = await topbar();
    const left = await page.evaluate(() => localStorage.getItem('yrm.profiles'));
    note(again.name === 'Миша Тестов' && /^data:image/.test(again.img) && reset.name === orig.name && !/^data:/.test(reset.img) && left === '{}',
      `после перезапуска — «${again.name}» с аватаркой; «Как в Яндексе» → снова «${reset.name}»`);
    errors.push(...consoleErrors);

    // Гость: своё имя без фото, отдельно от профиля Яндекса.
    await page.evaluate(() => window.yrm.auth.logout());
    await app.close();
    ({ app, page, consoleErrors } = await launch(profile));
    await page.waitForSelector('#login-screen:not([hidden]) .login-guest', { timeout: 15000 });
    await page.click('.login-guest');
    await page.waitForSelector('#main-screen:not([hidden]) .view-guest', { timeout: 15000 });
    await go(page, '/settings', '.guest-card .pf-avatar-btn');
    await page.click('.guest-card .pf-avatar-btn');
    await page.waitForSelector('.modal-profile .pf-name');
    await page.fill('.modal-profile .pf-name', 'Гостья');
    await page.locator('.modal-profile .modal-foot .btn', { hasText: 'Сохранить' }).click();
    await page.waitForFunction(() => document.querySelector('.tb-account-name').textContent === 'Гостья', null, { timeout: 5000 });
    const gcard = await page.$eval('.guest-card', (e) => e.textContent);
    await page.click('.tb-account');
    const head = await page.$eval('.menu .menu-header, .menu [class*="header"]', (e) => e.textContent).catch(() => '');
    await page.keyboard.press('Escape');
    await go(page, '/', '.view-guest .home-greeting');
    const ggreet = await page.$eval('.view-guest .home-greeting', (e) => e.textContent);
    const g = await topbar();
    const store = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('yrm.profiles') || '{}')));
    note(g.name === 'Гостья' && g.letter === 'Г' && !g.img && /Гостья/.test(gcard) && /Гостевой режим/.test(gcard) && /Гостья/.test(ggreet) && /Гостья · гостевой режим/.test(head) && store.join() === 'guest',
      `гость: «${g.name}» (буква «${g.letter}»), меню «${head}», приветствие «${ggreet}», хранилище: ${store.join(', ')}`);
    await go(page, '/settings', '.guest-card');
    await shot(page, '68-profile-guest');
    errors.push(...consoleErrors);
    note(!errors.length, `без ошибок в консоли (${errors.slice(0, 3).join(' | ')})`);
  } finally {
    await app.close().catch(() => {});
  }
}

// ---------- Языки интерфейса ----------

/** Видимые надписи с кириллицей вне названий из медиатеки — то, что осталось без перевода. */
const cyrLeft = (page) => page.evaluate(() => {
  const SKIP = '[translate="no"], .tr-name, .tr-version, .tr-artists, .tr-album, .artist-links, .q-title, .q-artists, .fs-title, .fs-artists, .lyrics, .ly-line, .fs-lines, .fs-line, .fl-line, .ly-sub, .ph-desc, .card-title, .card-sub, .ph-title, .sb-pl, .rp-title, .rp-artist, .rp-album, .dl-title, .dl-artist, .account-name, .sb-user-name, .tb-account-name';
  const out = new Set();
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest(SKIP) || !/[А-Яа-яЁё]/.test(n.nodeValue)) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || el.closest('[hidden]')) continue;
    out.add(n.nodeValue.trim());
  }
  for (const el of document.querySelectorAll('[title], [aria-label], [placeholder]')) {
    if (el.closest(SKIP) || el.closest('[hidden]') || el.matches('.card, .track-row')) continue;
    for (const a of ['title', 'aria-label', 'placeholder']) {
      const v = el.getAttribute(a);
      if (v && /[А-Яа-яЁё]/.test(v)) out.add(`@${a}: ${v}`);
    }
  }
  return [...out];
});

async function scenarioI18n() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-i18n-'));
  let { app, page, consoleErrors } = await launch(profile);
  const left = {};
  const scan = async (name) => {
    left[name] = await cyrLeft(page);
  };
  try {
    await page.waitForSelector('#login-screen:not([hidden]) .login-actions', { timeout: 15000 });
    const globe = await page.evaluate(() => {
      const b = document.querySelector('.login-lang');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.right, y: r.top, w: innerWidth, code: b.textContent.trim() };
    });
    note(!!globe && globe.w - globe.x < 40 && globe.y < 40 && globe.code === 'RU', `i18n: кнопка-глобус справа сверху на экране входа (${JSON.stringify(globe)})`);
    await page.click('.login-lang');
    await page.waitForSelector('.lang-dialog .lang-item');
    const names = await page.$$eval('.lang-dialog .lang-item .lang-name', (a) => a.map((x) => x.textContent));
    note(names.join(',') === 'Русский,English,Polski,Українська', `i18n: языки в окне на своём языке (${names.join(', ')})`);
    await shot(page, '70-i18n-dialog');
    await page.click('.lang-dialog .lang-item[data-lang="en"]');
    await page.waitForFunction(() => document.documentElement.lang === 'en' && !document.querySelector('.lang-dialog'));
    const login = await page.evaluate(() => ({ sub: document.querySelector('.login-sub').textContent, code: document.querySelector('.login-lang').textContent.trim(), store: localStorage.getItem('yrm.lang') }));
    note(login.sub === 'Unofficial Yandex Music client' && login.code === 'EN' && login.store === 'en', `i18n: экран входа переведён на лету (${JSON.stringify(login)})`);
    await scan('login');
    await shot(page, '71-i18n-login-en');

    // Перезапуск: язык сохраняется, интерфейс сразу на английском.
    await app.close();
    ({ app, page, consoleErrors } = await launch(profile));
    await page.waitForSelector('#login-screen:not([hidden]) .login-actions', { timeout: 15000 });
    const again = await page.evaluate(() => ({ lang: document.documentElement.lang, sub: document.querySelector('.login-sub').textContent }));
    note(again.lang === 'en' && again.sub === 'Unofficial Yandex Music client', `i18n: язык сохраняется после перезапуска (${JSON.stringify(again)})`);
    await page.getByText('I have a token').click();
    await page.fill('input[aria-label="OAuth token"]', 'mock-token');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    await page.waitForFunction(() => !document.querySelector('#content .spinner'), null, { timeout: 10000 }).catch(() => {});
    await settle(page, 800);
    await scan('home');
    await shot(page, '72-i18n-home-en');
    const nav = await page.$$eval('.sb-nav .sb-item, .sb-nav button', (a) => a.map((x) => x.textContent.trim()).filter(Boolean).slice(0, 6));
    note(nav.includes('Home') || nav.some((x) => /Home/.test(x)), `i18n: меню на английском (${nav.join(', ')})`);
    await go(page, '/chart', '.track-row');
    await scan('chart');
    const titles = await page.$$eval('.track-row .tr-name', (a) => a.slice(0, 5).map((x) => x.textContent));
    note(titles.length > 0, `i18n: названия треков не тронуты (${titles.join(' | ')})`);
    await go(page, '/settings', '#set-style');
    await scan('settings');
    const langBtn = await page.evaluate(() => (document.querySelector('.set-lang-btn') || {}).textContent);
    note(langBtn === 'English', `i18n: в настройках кнопка языка «${langBtn}»`);
    await shot(page, '73-i18n-settings-en');
    for (const r of ['/collection', '/search?q=test', '/wave']) {
      await go(page, r);
      await settle(page, 500);
      await scan(r);
    }
    // Текст песни: перевод на язык интерфейса (подстрочник через мок Google Translate) и латиница.
    await go(page, '/chart', '.view-chart .track-row');
    const gtx0 = (await stats()).gtx || 0;
    await page.click('.view-chart .track-row .tr-main');
    await page.waitForFunction(() => window.V.player.current && !window.V.player.paused, null, { timeout: 10000 });
    await page.evaluate(() => { window.V.player.audio.currentTime = 30; });
    await page.click('#player button[data-panel="lyrics"]');
    await page.waitForSelector('#side-panel .ly-line .ly-sub', { timeout: 10000 });
    const trPanel = await page.evaluate(() => ({
      subs: [...document.querySelectorAll('#side-panel .ly-line .ly-sub')].slice(0, 3).map((x) => x.textContent),
      main: (document.querySelector('#side-panel .ly-line .ly-main') || {}).textContent,
      tool: [...document.querySelectorAll('#side-panel .ly-tool')].map((b) => `${b.textContent}${b.classList.contains('active') ? '*' : ''}`),
    }));
    const gtx1 = (await stats()).gtx || 0;
    note(trPanel.subs.length && trPanel.subs.every((x) => x.startsWith('[en] ')) && /[А-Яа-яЁё]/.test(trPanel.main || '') && gtx1 > gtx0,
      `текст: подстрочник на английском (${JSON.stringify(trPanel)}, запросов к переводчику ${gtx1 - gtx0})`);
    await shot(page, '74-i18n-lyrics-translate');
    // Латиница: русская строка латинскими буквами, перевод остаётся.
    await page.click('#side-panel .ly-tool:nth-child(2)');
    await page.waitForFunction(() => {
      const m = document.querySelector('#side-panel .ly-line .ly-main');
      return m && !/[А-Яа-яЁё]/.test(m.textContent);
    }, null, { timeout: 5000 });
    const lat = await page.evaluate(() => ({
      main: [...document.querySelectorAll('#side-panel .ly-line .ly-main')].slice(0, 2).map((x) => x.textContent),
      sub: (document.querySelector('#side-panel .ly-line .ly-sub') || {}).textContent,
      active: !!document.querySelector('#side-panel .ly-line.active'),
    }));
    note(lat.main.length === 2 && lat.sub && lat.sub.startsWith('[en] ') && lat.active, `текст: латиница (${JSON.stringify(lat)})`);
    // Полный экран: кнопки «Перевод» и «Латиница» сверху, подстрочник у строк; выключение перевода.
    await page.evaluate(() => window.V.fullscreen.open());
    await page.waitForSelector('#fs-view .fs-line .ly-sub', { timeout: 8000 });
    const fsTr = await page.evaluate(() => ({
      tr: !document.querySelector('#fs-view .fs-tr-btn').hidden && document.querySelector('#fs-view .fs-tr-btn').classList.contains('active'),
      lat: !document.querySelector('#fs-view .fs-lat-btn').hidden && document.querySelector('#fs-view .fs-lat-btn').classList.contains('active'),
      sub: document.querySelector('#fs-view .fs-line.active .ly-sub, #fs-view .fs-line .ly-sub').textContent,
    }));
    await shot(page, '75-i18n-lyrics-fs');
    await page.click('#fs-view .fs-tr-btn');
    await page.waitForFunction(() => !document.querySelector('#fs-view .ly-sub') && !document.querySelector('#side-panel .ly-sub'), null, { timeout: 5000 });
    const gtx2 = (await stats()).gtx || 0;
    await page.click('#fs-view .fs-tr-btn');
    await page.waitForSelector('#fs-view .fs-line .ly-sub', { timeout: 5000 });
    const gtx3 = (await stats()).gtx || 0;
    note(fsTr.tr && fsTr.lat && fsTr.sub.startsWith('[en] ') && gtx3 === gtx2, `текст: полный экран с переводом и латиницей, перевод из кэша (${JSON.stringify(fsTr)})`);
    await page.evaluate(() => { window.V.fullscreen.close(); window.V.settings.set('lyricsLatin', false); window.V.player.toggle(); });

    // Обратно на русский — без перезапуска.
    await go(page, '/settings', '#set-style');
    await page.click('.set-lang-btn');
    await page.click('.lang-dialog .lang-item[data-lang="ru"]');
    await page.waitForFunction(() => document.documentElement.lang === 'ru');
    await page.waitForSelector('.set-lang-btn');
    const back = await page.evaluate(() => ({ btn: document.querySelector('.set-lang-btn').textContent, title: document.querySelector('.view-title').textContent }));
    note(back.btn === 'Русский' && back.title === 'Настройки', `i18n: обратно на русский на лету (${JSON.stringify(back)})`);
    fs.writeFileSync(path.join(OUT, 'i18n-left.json'), JSON.stringify(left, null, 1));
    const total = Object.values(left).reduce((a, x) => a + x.length, 0);
    console.log(`     без перевода осталось: ${total} (test/out/i18n-left.json)`);
    note(consoleErrors.length === 0, `i18n: без ошибок в консоли${consoleErrors.length ? `: ${consoleErrors.slice(0, 3).join(' | ')}` : ''}`);
  } catch (e) {
    note(false, `i18n: ${e.message.split('\n')[0]}`);
    await shot(page, '79-i18n-error').catch(() => {});
  } finally {
    await app.close().catch(() => {});
  }
}

async function scenarioOffline() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-offline-'));
  const offDir = path.join(profile, 'offline');
  let run = await launch(profile);
  let { app, page, consoleErrors } = run;
  try {
    await loginWithToken(page, 'mock-token');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    const navBefore = await page.evaluate(() => [...document.querySelectorAll('.off-nav')].every((b) => b.hidden));

    // Один трек: правый клик → «Сохранить офлайн».
    await go(page, '/liked', '.track-row');
    const first = await page.evaluate(() => document.querySelector('.track-row .tr-name').textContent);
    await page.locator('.track-row').first().click({ button: 'right' });
    await page.waitForSelector('#menu-root .menu', { timeout: 3000 });
    await page.locator('#menu-root .menu-item', { hasText: 'Сохранить офлайн' }).first().click();
    await page.waitForSelector('#dl-dock .dl-row.is-off.is-done', { timeout: 20000 });
    await page.waitForFunction(() => window.V.offline.stats().count === 1, null, { timeout: 5000 });
    await page.waitForSelector('.track-row.is-offline .tr-off', { timeout: 3000 });
    const files = fs.existsSync(offDir) ? fs.readdirSync(offDir) : [];
    const enc = files.filter((f) => f.endsWith('.yrmo')).map((f) => fs.readFileSync(path.join(offDir, f)));
    const plainMagic = (b) => b.indexOf(Buffer.from('ID3')) === 24 || b.indexOf(Buffer.from('fLaC')) === 24 || (b[24] === 0xff && (b[25] & 0xe0) === 0xe0);
    const navAfter = await page.evaluate(() => [...document.querySelectorAll('.sb-nav.sb-std .off-nav')].some((b) => !b.hidden));
    note(navBefore && navAfter && files.includes('index.yrmi') && enc.length >= 1 && enc.every((b) => b.subarray(0, 4).toString() === 'YRMO' && !plainMagic(b)),
      `трек «${first}» сохранён офлайн: файлы ${files.length} (${files.map((f) => path.extname(f)).join(' ')}), зашифрованы, в меню появился «Офлайн»`);

    // Играет копия с устройства: yrmo://, перемотка (Range) и значок «Офлайн».
    await page.evaluate(() => window.V.player.playList(window.V.offline.tracks(), 0));
    await waitPlaying(page, 0.6);
    const st = await page.evaluate(() => ({ off: !!(window.V.player.stream && window.V.player.stream.offline), src: window.V.player.audio.currentSrc || window.V.player.audio.src, badge: (document.querySelector('.pb-badge') || {}).textContent || '' }));
    const rng = await page.evaluate(async (u) => {
      const r = await fetch(u, { headers: { Range: 'bytes=0-9' } });
      const b = new Uint8Array(await r.arrayBuffer());
      const full = await fetch(u);
      return { status: r.status, len: b.length, cr: r.headers.get('content-range'), head: String.fromCharCode(b[0], b[1], b[2]), fullStatus: full.status, fullLen: Number(full.headers.get('content-length')) };
    }, st.src);
    note(st.off && /^yrmo:\/\/t\//.test(st.src) && /Офлайн/.test(st.badge) && rng.status === 206 && rng.len === 10 && /^bytes 0-9\//.test(rng.cr || '') && rng.fullStatus === 200 && rng.fullLen > 1000,
      `играет офлайн-копия (${st.src.slice(0, 18)}…, значок «${st.badge.trim()}»), Range 206 ${rng.cr}, начало «${rng.head}»`);
    await shot(page, '60-offline-playing');

    // Альбом целиком: кнопка в шапке.
    const albumId = await page.evaluate(async () => {
      const t = await window.V.call('chart');
      const tr = t && t.chart && t.chart.tracks && t.chart.tracks[0];
      return tr && tr.track && tr.track.albums && tr.track.albums[0] && tr.track.albums[0].id;
    });
    await go(page, `/album/${albumId}`, '.off-header-btn');
    const n = await page.$$eval('.track-row', (els) => els.length);
    const before = await page.evaluate(() => window.V.offline.stats().count);
    await page.click('.off-header-btn');
    await page.waitForFunction(() => document.querySelector('.off-header-btn.active'), null, { timeout: 40000 }).catch(() => {});
    const after = await page.evaluate(() => window.V.offline.stats());
    note(after.count >= n && after.count <= n + before && await page.isVisible('.off-header-btn.active'), `альбом сохранён офлайн: ${after.count} треков всего, ${(after.bytes / 1024).toFixed(0)} КБ; кнопка в шапке отмечена`);

    // Раздел «Офлайн».
    await page.click('#dl-dock .dl-close').catch(() => {});
    await go(page, '/offline', '.view-offline .track-row');
    const view = await page.evaluate(() => ({ rows: document.querySelectorAll('.view-offline .track-row').length, banner: !document.querySelector('.off-banner').hidden, meta: document.querySelector('.view-offline .ph-meta').textContent }));
    await shot(page, '61-offline-view');
    note(view.rows === after.count && !view.banner, `раздел «Офлайн»: ${view.rows} треков, «${view.meta}»`);

    // Настройки: раздел «Офлайн».
    await go(page, '/settings?section=offline', '#set-offline');
    const setText = await page.textContent('#set-offline');
    note(/Качество офлайн-треков/.test(setText) && /МБ|КБ/.test(await page.textContent('.set-off-stats')), `настройки офлайна: «${(await page.textContent('.set-off-stats')).trim()}»`);
    note(consoleErrors.length === 0, `офлайн: ошибки консоли: ${consoleErrors.length ? consoleErrors.join(' || ') : 'нет'}`);
  } catch (e) {
    note(false, `офлайн: ${String(e.message).split('\n')[0]}`);
    await shot(page, '69-fail-offline').catch(() => {});
  } finally {
    await app.close().catch(() => {});
  }

  // Запуск без связи с Яндексом: сразу офлайн-режим.
  run = await launch(profile, { YRM_API_BASE: 'https://127.0.0.1:9/api', YRM_OAUTH_BASE: 'https://127.0.0.1:9/oauth', YRM_LOGIN_INFO_URL: 'https://127.0.0.1:9/login/info', YRM_API_FALLBACKS: '', YRM_OAUTH_FALLBACKS: '' });
  ({ app, page, consoleErrors } = run);
  try {
    await page.waitForSelector('#main-screen:not([hidden]) .view-offline .track-row', { timeout: 40000 });
    const m = await page.evaluate(() => ({ mode: document.body.classList.contains('offline-mode'), banner: !document.querySelector('.off-banner').hidden, pill: !document.querySelector('.tb-offline').hidden, rows: document.querySelectorAll('.view-offline .track-row').length }));
    await page.evaluate(() => window.V.player.playList(window.V.offline.tracks(), 0));
    await waitPlaying(page, 0.6);
    const off = await page.evaluate(() => !!(window.V.player.stream && window.V.player.stream.offline));
    await shot(page, '62-offline-mode');
    note(m.mode && m.banner && m.pill && m.rows > 0 && off, `без связи: офлайн-режим (плашка, баннер), ${m.rows} треков, играет копия`);
    await go(page, '/', '.off-strip');
    const strip = await page.textContent('#content .off-strip');
    const offCard = await page.isVisible('.slot[data-section="collection"] .off-card');
    await go(page, '/chart', '.off-ph');
    const ph = await page.textContent('#content .off-ph');
    await shot(page, '63-offline-placeholder');
    note(/сохранённые/.test(strip) && offCard && /Нет подключения/.test(ph) && /Офлайн/.test(ph), `без связи: на главной полоска «${strip.trim().slice(0, 40)}…» и карточка «Офлайн», чарт — подсказка про офлайн`);
    // Удаление трека из офлайна.
    await go(page, '/offline', '.view-offline .track-row');
    const cnt = await page.evaluate(() => window.V.offline.stats().count);
    const filesBefore = fs.readdirSync(offDir).length;
    await page.locator('.view-offline .track-row').first().click({ button: 'right' });
    await page.locator('#menu-root .menu-item', { hasText: 'Удалить из офлайна' }).first().click();
    await page.waitForFunction((c) => window.V.offline.stats().count === c - 1, cnt, { timeout: 5000 });
    await page.waitForFunction((c) => document.querySelectorAll('.view-offline .track-row').length === c - 1, cnt, { timeout: 5000 });
    await page.waitForTimeout(500);
    const filesAfter = fs.readdirSync(offDir).length;
    note(filesAfter < filesBefore, `удаление из офлайна: ${cnt} → ${cnt - 1} треков, файлов ${filesBefore} → ${filesAfter}`);
    note(consoleErrors.filter((e) => !/net::ERR|Failed to load resource/.test(e)).length === 0, `офлайн-режим: ошибки консоли: ${consoleErrors.length ? consoleErrors.slice(0, 4).join(' || ') : 'нет'}`);
  } catch (e) {
    note(false, `офлайн-режим: ${String(e.message).split('\n')[0]}`);
    await shot(page, '69-fail-offline-mode').catch(() => {});
  } finally {
    await app.close().catch(() => {});
  }
}

// Живые фоны (js/livebg.js): выбор в настройках, остановка, когда фон не виден, и освобождение холста.
// Без GPU WebGL обычно нет — тогда проверяется тихая замена (body.anim-fallback). С программным WebGL:
// YRM_TEST_ARGS="--use-gl=angle --use-angle=swiftshader-webgl --enable-unsafe-swiftshader --ignore-gpu-blocklist --disable-gpu-sandbox"
// (и libEGL.so / libGLESv2.so рядом с electron, если их нет в сборке).
async function scenarioLiveBg() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-livebg-'));
  const { app, page, consoleErrors } = await launch(profile);
  const stats = () => page.evaluate(() => window.V.livebg.stats());
  try {
    await loginWithToken(page, 'mock-token');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    await page.waitForSelector('.wave-play', { timeout: 10000 });
    await page.click('.wave-play'); // полноэкранный плеер открывается только с музыкой
    await waitPlaying(page);
    await page.evaluate(() => window.V.settings.set('uiStyle', 'sunshine'));
    await go(page, '/settings', '#set-main .main-bg-seg');
    await page.locator('#set-main .main-bg-seg button', { hasText: 'Живой' }).click();
    await page.waitForSelector('#set-main .lbg-tile', { timeout: 5000 });
    const tiles = await page.locator('#set-main .lbg-tile').count();
    let cfg = await page.evaluate(() => window.V.settings.get('mainBg'));
    note(tiles === 5 && cfg.mode === 'anim' && cfg.anim === 'topo', `живой фон: 5 рисунков в настройках (${tiles}), выбран «Рельеф» (${cfg.mode}/${cfg.anim}), цвет ${cfg.color}`);
    await page.locator('#set-main .lbg-tile', { hasText: 'Ночь' }).click();
    await page.locator('#set-main .set-swatch[data-color="#6fb7ff"]').click();
    await page.waitForTimeout(300);
    cfg = await page.evaluate(() => window.V.settings.get('mainBg'));
    const pics = await page.$$eval('#set-main .lbg-tile img', (l) => l.filter((i) => i.src.startsWith('data:image')).length);
    note(cfg.anim === 'night' && cfg.color === '#6fb7ff', `живой фон: выбор рисунка и цвета сохраняется (${cfg.anim}, ${cfg.color}), превью: ${pics}`);
    await go(page, '/', '.view-home');
    await page.waitForTimeout(800);
    let s = await stats();
    if (s.gl) {
      const f0 = s.frames;
      await page.waitForTimeout(1000);
      s = await stats();
      note(s.on && s.running && s.frames > f0 + 10 && s.width * s.height <= 600000, `живой фон: рисуется (${s.frames - f0} кадров/с, холст ${s.width}×${s.height})`);
      await page.evaluate(() => window.V.fullscreen.open());
      await page.waitForTimeout(400);
      const fsStop = await stats();
      await page.evaluate(() => window.V.fullscreen.close());
      await page.waitForTimeout(400);
      const fsBack = await stats();
      note(!fsStop.running && fsBack.running, `живой фон: стоит, пока открыт полноэкранный плеер (${fsStop.running} → ${fsBack.running})`);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
      await page.waitForTimeout(800);
      const h1 = await stats();
      await page.waitForTimeout(1000);
      const h2 = await stats();
      const hidden = await page.evaluate(() => document.hidden);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
      await page.waitForTimeout(800);
      note(h2.frames - h1.frames <= 1, `живой фон: окно скрыто — кадров нет (hidden=${hidden}, ${h2.frames - h1.frames} кадров за 1 с)`);
    } else {
      note(await page.evaluate(() => document.body.classList.contains('anim-fallback')), 'живой фон: без WebGL — тихая замена тёмным фоном');
    }
    await page.evaluate(() => window.V.settings.patch('mainBg', { mode: 'default' }));
    await page.waitForTimeout(300);
    s = await stats();
    const left = await page.locator('canvas.bg-anim').count();
    note(!s.on && !s.running && left === 0, `живой фон: при смене фона холст удалён (${left}), цикл остановлен`);
    for (const st of ['spotify', 'yandex', 'aurora']) {
      await page.evaluate((x) => { window.V.settings.set('uiStyle', x); window.V.settings.patch('mainBg', { mode: 'anim', anim: 'petals' }); }, st);
      await page.waitForTimeout(500);
      await shot(page, `livebg-${st}`);
    }
    const errs = consoleErrors.filter((e) => !/net::ERR|Failed to load resource|GL Driver Message/.test(e));
    note(errs.length === 0, `живой фон: ошибки консоли: ${errs.length ? errs.slice(0, 4).join(' || ') : 'нет'}`);
  } catch (e) {
    note(false, `живой фон: ${String(e.message).split('\n')[0]}`);
    await shot(page, '90-fail-livebg').catch(() => {});
  } finally {
    await app.close().catch(() => {});
  }
}

// ---------- Сценарий: интро при запуске (intro.js) ----------

async function scenarioIntro() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-intro-'));
  const { app, page, consoleErrors } = await launch(profile);
  const gone = () => page.waitForFunction(() => !document.getElementById('intro') && !document.body.classList.contains('intro-on'), null, { timeout: 2500 });
  try {
    await loginWithToken(page, 'mock-token');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    note(!(await page.$('#intro')), 'интро: под автотестом (navigator.webdriver) само не запускается');
    await go(page, '/settings?section=style', '.view-settings');
    const row = page.locator('.setting-row', { hasText: 'Интро при запуске' });
    const on = await row.locator('input[role="switch"]').isChecked();
    note(on && (await page.evaluate(() => window.V.settings.get('intro'))) === true, 'интро: в настройках есть переключатель, по умолчанию включено');
    await row.scrollIntoViewIfNeeded();
    await shot(page, '70-intro-settings');

    // «Посмотреть» → клавиша пропускает
    await row.getByRole('button', { name: 'Посмотреть' }).click();
    await page.waitForSelector('#intro canvas', { timeout: 3000 });
    await page.waitForTimeout(1500);
    await shot(page, '71-intro-playing');
    const snd = await page.evaluate(() => window.V.intro.sound());
    note(snd && snd.cues.length === 3 && snd.cues[0].started >= 0 && snd.cues[0].now > 0.5 && !snd.cues[0].error && snd.cues[1].started < 0 && Math.abs(snd.level - 0.64) < 0.01,
      `интро: звук ночи идёт с начала, громкость как у музыки (${JSON.stringify(snd && { level: snd.level, night: snd.cues[0].now, err: snd.cues[0].error })})`);
    const playing = await page.evaluate(() => window.V.intro.playing() && document.body.classList.contains('intro-on'));
    await page.keyboard.press('Space');
    await gone();
    const after = await page.evaluate(() => ({ route: location.hash, paused: window.V.player.audio.paused, op: document.getElementById('main-screen').style.opacity, sc: document.getElementById('main-screen').style.scale, settings: !!document.querySelector('.view-settings') }));
    note(playing && after.settings && !after.op && !after.sc, `интро: «Посмотреть» запускает, клавиша плавно пропускает и возвращает настройки (стили сброшены: «${after.op}» «${after.sc}»)`);

    // клик тоже пропускает и не нажимает ничего под заставкой
    await page.evaluate(() => { window.V.intro.play(); });
    await page.waitForSelector('#intro canvas', { timeout: 3000 });
    await page.waitForTimeout(600);
    const before = await page.evaluate(() => location.href);
    await page.mouse.click(640, 400);
    await gone();
    note((await page.evaluate(() => location.href)) === before, 'интро: клик пропускает заставку и не попадает в интерфейс под ней');

    // целиком: доигрывает и убирает всё за собой
    const t0 = Date.now();
    await page.evaluate(() => {
      window.__cues = {};
      const tick = () => { const s = window.V.intro.sound(); if (s) for (const c of s.cues) if (c.started >= 0) window.__cues[c.name] = +(c.started - c.at).toFixed(3); if (window.V.intro.playing() || !Object.keys(window.__cues).length) setTimeout(tick, 60); };
      tick();
    });
    const done = await page.evaluate(() => window.V.intro.play().then(() => ({ intro: !!document.getElementById('intro'), canvases: document.querySelectorAll('.intro-canvas').length, playing: window.V.intro.playing() })));
    const secs = (Date.now() - t0) / 1000;
    note(!done.intro && !done.canvases && !done.playing && secs > 8 && secs < 20, `интро: доигрывает целиком за ${secs.toFixed(1)} с и удаляет всё созданное`);
    const cues = await page.evaluate(() => window.__cues);
    note(['night', 'fly', 'bloom'].every((n) => cues[n] >= 0 && cues[n] < 0.06), `интро: ночь, полёт и удар звучат вовремя, запоздание по времени заставки ${JSON.stringify(cues)} с`);

    // без звука: выключен в настройках или уже играет музыка
    const silent = await page.evaluate(async () => {
      const V = window.V;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      V.settings.set('introSound', false);
      V.intro.play();
      await wait(300);
      const off = V.intro.sound();
      V.intro.skip();
      await wait(1200);
      V.settings.set('introSound', true);
      V.player.startStation('user:onyourwave', 'Моя волна');
      for (let i = 0; i < 60 && V.player.paused; i += 1) await wait(100);
      V.intro.play();
      await wait(300);
      const music = V.intro.sound();
      const playing = !V.player.paused;
      V.intro.skip();
      await wait(1200);
      V.player.pause();
      return { off, music, playing };
    });
    note(silent.off === null && silent.playing && silent.music === null, `интро: молчит, когда звук выключен и когда уже играет музыка (${JSON.stringify(silent)})`);

    // выключатель
    await row.locator('.switch').click();
    const off = await page.evaluate(() => window.V.settings.get('intro'));
    await row.locator('.switch').click();
    note(off === false && (await page.evaluate(() => window.V.settings.get('intro'))) === true, 'интро: переключатель выключает и включает');

    // при запуске (как у человека): играет, пока под ним загружается приложение; клавиша пропускает
    await app.context().addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
    await page.reload();
    await page.waitForSelector('#intro canvas', { timeout: 5000 });
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    const under = await page.evaluate(() => window.V.intro.playing());
    await shot(page, '72-intro-launch');
    await page.keyboard.press('Enter');
    await gone();
    note(under, 'интро: при запуске играет, а приложение уже загрузилось под ним; клавиша пропускает');

    // «уменьшение движения» и выключенная настройка — без интро
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    const rm = await page.$('#intro');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => window.V.settings.set('intro', false));
    await page.reload();
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    note(!rm && !(await page.$('#intro')), 'интро: не играет при «уменьшении движения» и когда выключено');
    note(consoleErrors.filter((e) => !/net::ERR|Failed to load resource/.test(e)).length === 0, `интро: ошибки консоли: ${consoleErrors.length ? consoleErrors.slice(0, 4).join(' || ') : 'нет'}`);
  } catch (e) {
    note(false, `интро: ${String(e.message).split('\n')[0]}`);
    await shot(page, '79-fail-intro').catch(() => {});
  } finally {
    await app.close().catch(() => {});
  }
}

(async () => {
  const server = await mock.start();
  const t0 = Date.now();
  try {
    if (!only.length || only.includes('bar-wave')) await require('./bar-wave')({ launch, loginWithToken, waitPlaying, note, OUT });
    if (!only.length || only.includes('glass')) await require('./glass')({ launch, loginWithToken, waitPlaying, note });
    if (!only.length || only.includes('wave-menu')) await require('./wave-menu')({ launch, loginWithToken, note, OUT });
    if (!only.length || only.includes('main')) await scenarioMain();
    if (!only.length || only.includes('window')) await scenarioWindowLogin();
    if (!only.length || only.includes('token')) await scenarioBadToken();
    if (!only.length || only.includes('region')) await scenarioRegion();
    if (!only.length || only.includes('nouid')) await scenarioNoUid();
    if (!only.length || only.includes('fallback')) await scenarioFallback();
    if (!only.length || only.includes('blocked')) await scenarioBlocked();
    if (!only.length || only.includes('download')) await scenarioDownload();
    if (!only.length || only.includes('fx')) await scenarioFx();
    if (!only.length || only.includes('offline')) await scenarioOffline();
    if (!only.length || only.includes('beat')) await scenarioBeat();
    if (!only.length || only.includes('ytcheck')) await scenarioYtCheck();
    if (!only.length || only.includes('guest')) await scenarioGuest();
    if (!only.length || only.includes('profile')) await scenarioProfile();
    if (!only.length || only.includes('i18n')) await scenarioI18n();
    if (!only.length || only.includes('livebg')) await scenarioLiveBg();
    if (!only.length || only.includes('intro')) await scenarioIntro();
  } catch (e) {
    note(false, `исключение: ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' / ') : e}`);
  } finally {
    server.close();
  }
  fs.writeFileSync(path.join(OUT, 'results.txt'), results.join('\n') + '\n');
  console.log(`\n${results.length - problems.length}/${results.length} проверок, ${((Date.now() - t0) / 1000).toFixed(0)} с`);
  process.exit(problems.length ? 1 : 0);
})();
