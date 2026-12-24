'use strict';
/*
 * Анимации интерфейса (бета, js/motion.js): проверки и раскадровки против мок-сервера.
 *   xvfb-run -a node test/motion.js            — проверки (переключение без перезапуска, клики сразу, ничего не крутится в покое)
 *   xvfb-run -a node test/motion.js frames     — плюс раскадровки каждой анимации в test/out/motion/<режим>-<сцена>-<мс>.png
 *   xvfb-run -a node test/motion.js video      — плюс ролик в реальном времени (test/out/motion/video/*.webm)
 * Кадры снимаются на паузе: все анимации останавливаются и выставляются на одно и то же время от своего начала.
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { _electron: electron } = require('playwright');
const mock = require('./mock-server');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'out', 'motion');
const ELECTRON = process.env.YRM_TEST_ELECTRON || require(path.join(ROOT, 'node_modules', 'electron'));
const MODE = process.argv[2] || 'check';
const STYLE = process.env.MOTION_STYLE || 'sunshine';
fs.mkdirSync(OUT, { recursive: true });

const problems = [];
const note = (ok, what) => {
  if (!ok) problems.push(what);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
};

async function launch(video) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-motion-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ token: 'mock-token' }));
  const app = await electron.launch({
    executablePath: ELECTRON,
    args: ['--no-sandbox', '--disable-dev-shm-usage', ROOT],
    cwd: ROOT,
    env: {
      ...process.env,
      YRM_USER_DATA: profile,
      YRM_API_BASE: 'https://127.0.0.1:8443/api',
      YRM_OAUTH_BASE: 'https://127.0.0.1:8443/oauth',
      YRM_LOGIN_INFO_URL: 'https://127.0.0.1:8443/login/info',
      YRM_NET_PROBE_URLS: 'https://127.0.0.1:8443/generate_204',
      YRM_INSECURE_TLS: '1',
      YRM_SOURCES_BASE: 'https://127.0.0.1:8443/ext',
    },
    recordVideo: video ? { dir: path.join(OUT, 'video'), size: { width: 1400, height: 900 } } : undefined,
    timeout: 30000,
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  await page.waitForSelector('#main-screen:not([hidden])', { timeout: 20000 });
  await page.evaluate((st) => window.V.settings.set('uiStyle', st), STYLE);
  await page.waitForTimeout(800);
  return { app, page, errors };
}

const go = async (page, route, sel) => {
  await page.evaluate((r) => window.V.go(r), route);
  if (sel) await page.waitForSelector(sel, { timeout: 10000 });
  await page.waitForFunction(() => !document.querySelector('#content .spinner'), null, { timeout: 10000 }).catch(() => {});
};
const setMotion = (page, m) => page.evaluate((v) => window.V.settings.set('motion', v), m);
const bodyMo = (page) => page.evaluate(() => ['mo-on', 'mo-calm', 'mo-bouncy'].filter((c) => document.body.classList.contains(c)).join(' ') || 'none');
// Анимации, которые сейчас идут, кроме бесконечных (вращение обложки и т. п. — не наши).
const running = (page) => page.evaluate(() => document.getAnimations()
  .filter((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().iterations !== Infinity)
  .map((a) => `${a.animationName || 'waapi'} on ${a.effect.target ? a.effect.target.tagName + '.' + String(a.effect.target.getAttribute('class')) : '?'}`));

async function startPlaying(page) {
  await go(page, '/album/11', '.view-album .track-row');
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#content .track-row')];
    rows[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });
  await page.waitForFunction(() => window.V.player.current, null, { timeout: 8000 }).catch(() => {});
  if (!(await page.evaluate(() => !!window.V.player.current))) {
    await page.evaluate(async () => {
      const tracks = await window.V.call('tracks', ['1', '2', '3', '4']).catch(() => []);
      if (tracks.length) window.V.player.playList(tracks, 0);
    });
  }
  await page.waitForFunction(() => window.V.player.current && !window.V.player.paused, null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(900);
}

// ---------- Раскадровка ----------

async function frames(page, name, trigger, times, clip) {
  await trigger();
  await page.evaluate(() => document.getAnimations().forEach((a) => a.pause()));
  for (const t of times) {
    await page.evaluate((ms) => document.getAnimations().forEach((a) => {
      const d = a.effect && a.effect.getComputedTiming();
      // Бесконечные (спиннер, вращение) не трогаем по времени — только наши одноразовые.
      if (d && d.iterations !== Infinity) a.currentTime = ms;
    }), t);
    await page.screenshot({ path: path.join(OUT, `${name}-${String(t).padStart(4, '0')}.png`), clip });
  }
  await page.evaluate(() => document.getAnimations().forEach((a) => a.play()));
  await page.waitForTimeout(900);
}

async function scenes(page, m) {
  const T = m === 'off' ? [0] : [0, 60, 120, 200, 320, 520, 900];
  await setMotion(page, m);
  const full = { x: 0, y: 0, width: 1400, height: 900 };
  const content = await page.$eval('#content', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; });
  await go(page, '/', '.view-root > *');
  await page.waitForTimeout(800);
  // 1. Переход в раздел: альбом — шапка, строки волной.
  await frames(page, `${m}-1-page`, async () => {
    await page.evaluate(() => window.V.go('/album/11'));
    await page.waitForSelector('.view-album .track-row', { timeout: 10000 });
  }, T, content);
  // 2. Главная: карточки и секции.
  await frames(page, `${m}-2-home`, async () => {
    await page.evaluate(() => window.V.go('/'));
    await page.waitForSelector('.view-root > :not(.state-loading)', { timeout: 10000 });
    await page.waitForTimeout(30);
  }, T, content);
  await go(page, '/album/11', '.view-album .track-row');
  await page.waitForTimeout(900);
  // 3. Меню по правому клику и его уход.
  const row = await page.$eval('#content .track-row', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + 120, y: r.top + r.height / 2 }; });
  const menuClip = { x: Math.max(0, row.x - 60), y: Math.max(0, row.y - 60), width: 460, height: 560 };
  await frames(page, `${m}-3-menu`, () => page.mouse.click(row.x, row.y, { button: 'right' }).then(() => page.waitForSelector('.menu')), T, menuClip);
  await frames(page, `${m}-3b-menu-close`, () => page.keyboard.press('Escape'), m === 'off' ? [0] : [0, 40, 80, 120], menuClip);
  await page.evaluate(() => window.V.ui.closeMenu());
  // 4. Диалог (эквалайзер) и его закрытие.
  await frames(page, `${m}-4-dialog`, () => page.evaluate(() => window.V.panels.openEq()).then(() => page.waitForSelector('.modal')), T, full);
  await frames(page, `${m}-4b-dialog-close`, () => page.keyboard.press('Escape'), m === 'off' ? [0] : [0, 60, 120, 180], full);
  // 5. Панель справа: закрыть и открыть.
  await page.evaluate(() => window.V.panel.mode || window.V.panel.open('lyrics'));
  await page.waitForTimeout(600);
  await frames(page, `${m}-5a-panel-close`, () => page.evaluate(() => window.V.panel.close()), m === 'off' ? [0] : [0, 80, 160, 240], full);
  await frames(page, `${m}-5b-panel-open`, () => page.evaluate(() => window.V.panel.open('lyrics')), T, full);
  // 6. Смена трека, 7. пауза, 8. сердечко — нужен играющий трек.
  const left = await page.$eval('#player .pb-cover', (e) => { const r = e.getBoundingClientRect(); return { x: Math.max(0, r.left - 20), y: r.top - 30, width: 420, height: r.height + 60 }; });
  await frames(page, `${m}-6-track`, async () => {
    await page.evaluate(() => window.V.player.next());
    await page.waitForTimeout(10);
  }, T, left);
  await page.waitForTimeout(800);
  const play = await page.$('#player .pb-play');
  const pr = await play.evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.left - 110, y: r.top - 40, width: r.width + 220, height: r.height + 80 }; });
  await frames(page, `${m}-7-pause`, async () => {
    await play.click();
    await page.waitForFunction(() => window.V.player.paused, null, { timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(5);
  }, T, pr);
  await play.click();
  await page.waitForTimeout(700);
  const like = await page.evaluateHandle(() => [...document.querySelectorAll('#player .like-btn')].find((b) => b.getClientRects().length && !b.disabled));
  if (like && (await like.evaluate((b) => !!b))) {
    if (await like.evaluate((b) => b.classList.contains('active'))) {
      await like.click();
      await page.waitForTimeout(900);
    }
    const r = await like.evaluate((b) => { const x = b.getBoundingClientRect(); return { x: x.left, y: x.top, w: x.width, h: x.height }; });
    const clip = { x: Math.max(0, r.x + r.w / 2 - 90), y: Math.max(0, r.y + r.h / 2 - 90), width: 180, height: 180 };
    await frames(page, `${m}-8-heart`, () => like.click(), m === 'off' ? [0] : [0, 50, 100, 160, 240, 360, 520, 760], clip);
  } else note(false, 'сердечко в плеере не найдено');
}

// ---------- Проверки ----------

async function checks(page) {
  note(await page.evaluate(() => window.V.settings.get('motion')) === 'bouncy', 'по умолчанию анимации включены («Игривые»)');
  note((await bodyMo(page)) === 'mo-on mo-bouncy', `классы body по умолчанию: ${await bodyMo(page)}`);

  // Переключение в настройках, без перезапуска.
  await go(page, '/settings', '.settings-group');
  const seg = page.locator('.set-motion .seg');
  note(await seg.count() === 1, 'строка «Анимации» есть в бета-функциях');
  note(await page.$eval('.set-motion', (e) => !!e.closest('#set-beta')), 'строка стоит в группе «Бета-функции»');
  for (const [label, want] of [['Плавные', 'mo-on mo-calm'], ['Выкл', 'none'], ['Игривые', 'mo-on mo-bouncy']]) {
    await seg.getByRole('radio', { name: label, exact: true }).click();
    const got = await bodyMo(page);
    note(got === want, `«${label}» → ${got} сразу, без перезапуска`);
  }
  // Сразу после переключения на «Выкл» модальные окна и меню без наших анимаций.
  await setMotion(page, 'off');
  await page.evaluate(() => window.V.panels.openEq());
  const offAnim = await page.$eval('.modal', (e) => getComputedStyle(e).animationName);
  note(offAnim === 'pop', `«Выкл»: диалог как раньше (${offAnim})`);
  await page.keyboard.press('Escape');
  await setMotion(page, 'bouncy');

  // Клик срабатывает сразу, даже пока всё ещё летит.
  await page.evaluate(() => window.V.go('/album/11'));
  await page.waitForSelector('.view-album .track-row', { timeout: 10000 });
  const midAnim = await page.evaluate(() => document.getElementById('content').classList.contains('mo-enter') && document.getAnimations().some((a) => a.playState === 'running'));
  const t0 = Date.now();
  await page.locator('#content .track-row').nth(2).dblclick({ timeout: 2000 });
  await page.waitForFunction(() => window.V.player.current, null, { timeout: 5000 }).catch(() => {});
  const picked = await page.evaluate(() => window.V.player.current && window.V.player.current.title);
  note(midAnim && !!picked, `двойной клик по строке во время появления: играет «${picked}» (${Date.now() - t0} мс, анимация шла: ${midAnim})`);

  await page.waitForFunction(() => window.V.player.current && !window.V.player.paused, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(500);
  // Пауза: состояние меняется в том же клике.
  await page.click('#player .pb-play');
  await page.waitForFunction(() => window.V.player.paused, null, { timeout: 1500 }).catch(() => {});
  note(await page.evaluate(() => window.V.player.paused), 'пауза срабатывает сразу');
  await page.click('#player .pb-play');

  // Карточки полок въезжают, но сама полка не прокручивается: иначе событие scroll закрывало только что открытое меню.
  const snap = await page.evaluate(async () => {
    window.V.go('/chart');
    await new Promise((r) => setTimeout(r, 600));
    let scrolls = 0;
    const seen = (e) => { if (e.target.classList && e.target.classList.contains('shelf')) scrolls += 1; };
    window.addEventListener('scroll', seen, true);
    window.V.go('/');
    for (let i = 0; i < 60 && !document.querySelector('#content .shelf > *'); i += 1) await new Promise((r) => setTimeout(r, 50));
    // Сама полка один раз встаёт на первую точку привязки сразу после появления — это было и без анимаций.
    await new Promise((r) => setTimeout(r, 120));
    scrolls = 0;
    const btn = document.querySelector('.tb-account');
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 900));
    window.removeEventListener('scroll', seen, true);
    const alive = document.querySelectorAll('#menu-root .menu:not(.mo-ghost)').length;
    window.V.ui.closeMenu();
    return { scrolls, alive };
  });
  await page.waitForTimeout(400);
  note(snap.scrolls === 0 && snap.alive === 1, `меню, открытое сразу после перехода, не закрывается само (прокруток полки: ${snap.scrolls}, меню: ${snap.alive})`);

  // Меню: Escape — настоящего меню уже нет, остался только уходящий снимок; через 300 мс нет ничего.
  await page.locator('#content .track-row').first().click({ button: 'right' });
  await page.waitForSelector('.menu');
  await page.waitForTimeout(60); // ui.menu слушает Escape со следующего тика
  await page.keyboard.press('Escape');
  const live = await page.evaluate(() => document.querySelectorAll('.menu:not(.mo-ghost)').length);
  const ghostOk = await page.evaluate(() => [...document.querySelectorAll('.menu.mo-ghost')].every((g) => g.inert && getComputedStyle(g).pointerEvents === 'none'));
  await page.waitForTimeout(300);
  const left = await page.evaluate(() => document.querySelectorAll('.menu').length);
  note(live === 0 && ghostOk && left === 0, `меню закрывается сразу (живых ${live}, снимок не кликается: ${ghostOk}, через 300 мс: ${left})`);

  // Диалог: Escape — окно ушло, фокус вернулся, снова открыть можно сразу, двух окон не бывает.
  await page.evaluate(() => window.V.panels.openEq());
  await page.waitForSelector('.modal');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.V.panels.openEq());
  const modals = await page.evaluate(() => ({ all: document.querySelectorAll('.modal').length, live: document.querySelectorAll('.modal-backdrop:not(.mo-ghost)').length }));
  note(modals.all === 1 && modals.live === 1, `диалог: закрыли и сразу открыли снова — окон ${modals.all}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  note(await page.evaluate(() => !document.querySelector('.modal, .modal-backdrop')), 'после закрытия от диалога ничего не осталось');

  // Сердечко: «Мне нравится» меняется в том же клике, лепестки убираются за собой.
  const like = page.locator('#player .like-btn:visible').first();
  const before = await like.evaluate((b) => b.classList.contains('active'));
  await like.click();
  const after = await like.evaluate((b) => b.classList.contains('active'));
  const petals = await page.evaluate(() => document.querySelectorAll('.mo-burst .mo-petal').length);
  await page.waitForTimeout(1000);
  const petalsLeft = await page.evaluate(() => document.querySelectorAll('.mo-burst').length);
  note(before !== after && (before || petals >= 5) && petalsLeft === 0, `сердечко: ${before} → ${after} сразу, лепестков ${petals}, через секунду ${petalsLeft}`);
  if (after) await like.click();

  // Панель: закрывается сразу.
  await page.evaluate(() => window.V.panel.open('queue'));
  await page.waitForTimeout(500);
  await page.evaluate(() => window.V.panel.close());
  const panelGone = await page.evaluate(() => document.getElementById('side-panel').hidden);
  await page.waitForTimeout(900);
  const panelGhosts = await page.evaluate(() => [...document.querySelectorAll('.mo-ghost')].map((g) => `${g.className} [${g.getAnimations().map((a) => `${a.playState}@${Math.round(a.currentTime)}`).join(' ')}] ${document.timeline.currentTime | 0}`));
  note(panelGone && panelGhosts.length === 0, `панель закрывается сразу, снимок исчез (${panelGhosts.join(', ') || 0})`);
  await page.evaluate(() => window.V.panel.open('lyrics'));

  // В покое ничего не крутится (бесконечные анимации обложки и т. п. не наши и не считаются).
  await page.waitForTimeout(1500);
  const idle = (await running(page)).filter((n) => /^mo-|mo-|pb-cover|pb-meta|sun-np|pb-play|like-btn|panel-body/.test(n));
  note(idle.length === 0, `в покое наших анимаций нет: ${idle.join(', ') || '0'}`);
  const loops = await page.evaluate(() => document.getAnimations().filter((a) => /^mo-/.test(a.animationName || '') && a.effect.getComputedTiming().iterations === Infinity).length);
  note(loops === 0, `бесконечных анимаций у «Анимаций» нет: ${loops}`);
  note(await page.evaluate(() => !document.getElementById('content').classList.contains('mo-enter')), 'класс появления снят');
  await setMotion(page, 'bouncy');

  // Системное «Уменьшить движение».
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(100);
  note((await bodyMo(page)) === 'none', `«Уменьшить движение» в системе выключает анимации: ${await bodyMo(page)}`);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForTimeout(100);
  note((await bodyMo(page)) === 'mo-on mo-bouncy', 'и включает обратно, когда его сняли');

  // Сколько стоит переход: время кадров во время волны появления (без GPU цифры относительные).
  for (const m of ['off', 'calm', 'bouncy']) {
    await setMotion(page, m);
    await go(page, '/', '.view-root > *');
    await page.waitForTimeout(400);
    const r = await page.evaluate(() => new Promise((res) => {
      const ts = [];
      const tick = (t) => {
        ts.push(t);
        if (ts.length < 50) requestAnimationFrame(tick);
        else {
          const d = ts.slice(1).map((x, i) => x - ts[i]);
          res({ avg: d.reduce((a, b) => a + b, 0) / d.length, max: Math.max(...d) });
        }
      };
      window.V.go('/album/11');
      requestAnimationFrame(tick);
    }));
    console.log(`     кадры при переходе, ${m}: в среднем ${r.avg.toFixed(1)} мс, худший ${r.max.toFixed(1)} мс`);
  }
  await setMotion(page, 'bouncy');
}

(async () => {
  const server = await mock.start();
  let app;
  try {
    const l = await launch(MODE === 'video');
    app = l.app;
    const { page, errors } = l;
    await checks(page);
    if (MODE === 'frames') {
      await startPlaying(page);
      for (const m of (process.env.MOTION_MODES || 'bouncy,calm,off').split(',')) await scenes(page, m);
    }
    if (MODE === 'video') {
      await startPlaying(page);
      for (const m of ['bouncy', 'calm']) {
        await setMotion(page, m);
        await page.waitForTimeout(600);
        await go(page, '/', '.view-root > *');
        await page.waitForTimeout(1200);
        await go(page, '/album/11', '.view-album .track-row');
        await page.waitForTimeout(1200);
        await page.locator('#content .track-row').nth(1).click({ button: 'right' });
        await page.waitForTimeout(900);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(600);
        await page.evaluate(() => window.V.panels.openEq());
        await page.waitForTimeout(1000);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(600);
        await page.evaluate(() => window.V.player.next());
        await page.waitForTimeout(1200);
        await page.click('#player .pb-play');
        await page.waitForTimeout(800);
        await page.click('#player .pb-play');
        await page.waitForTimeout(800);
        const like = page.locator('#player .like-btn:visible').first();
        await like.click();
        await page.waitForTimeout(1200);
        await like.click();
        await page.waitForTimeout(500);
        await page.evaluate(() => window.V.panel.close());
        await page.waitForTimeout(800);
        await page.evaluate(() => window.V.panel.open('lyrics'));
        await page.waitForTimeout(1200);
      }
    }
    const errs = errors.filter((e) => !/favicon|net::ERR/.test(e));
    note(errs.length === 0, `ошибок в консоли нет${errs.length ? ': ' + errs.slice(0, 5).join(' | ') : ''}`);
  } catch (e) {
    note(false, `сценарий упал: ${e.message.split('\n')[0]}`);
  } finally {
    if (app) await app.close().catch(() => {});
    server.close();
  }
  console.log(problems.length ? `\n${problems.length} проблем(ы)` : '\nВсё в порядке');
  process.exit(problems.length ? 1 : 0);
})();
