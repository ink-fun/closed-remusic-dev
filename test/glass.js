'use strict';

// Размытие, посчитанное один раз (js/glass.js): node test/e2e.js glass
// Свой фон в Sunshine, обложка и полноэкранный плеер не должны держать на экране фильтры, которые считаются каждый кадр.
module.exports = async ({ launch, loginWithToken, waitPlaying, note }) => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { app, page, consoleErrors } = await launch(fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-glass-')));
  const PANELS = ['#content', '#side-panel', '#sidebar .sun-rail', '#player', '#topbar .tb-search'];
  const panelsState = () => page.evaluate((sel) => {
    const c = document.querySelector('#bg-layer .bg-glass');
    return {
      baked: document.body.classList.contains('glass-baked'),
      canvas: c ? [c.width, c.height] : null,
      parts: c ? (c.style.clipPath.match(/M/g) || []).length : 0,
      shown: sel.filter((s) => { const e = document.querySelector(s); return e && e.offsetWidth; }).length,
      filters: sel.map((s) => document.querySelector(s)).filter(Boolean).map((e) => getComputedStyle(e).backdropFilter).filter((f) => f !== 'none').length,
    };
  }, PANELS);
  try {
    await loginWithToken(page, 'mock-token');
    await page.waitForSelector('#main-screen:not([hidden])');
    await page.evaluate(() => window.V.settings.set('uiStyle', 'sunshine'));
    await page.waitForSelector('.style-sunshine .sun-hero-wave');
    await page.click('.sun-hero-wave');
    await waitPlaying(page);

    await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 1200;
      c.height = 800;
      const g = c.getContext('2d');
      g.fillStyle = '#1b2a5e';
      g.fillRect(0, 0, 1200, 800);
      g.fillStyle = '#ffce6b';
      g.fillRect(600, 0, 600, 800);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
      await window.V.look.files.put('img:main', blob);
      window.V.settings.patch('mainBg', { mode: 'image', dim: 20, blur: 0 });
    });
    await page.waitForFunction(() => document.body.classList.contains('glass-baked'), null, { timeout: 8000 });
    await page.waitForTimeout(300);
    const image = await panelsState();
    note(image.parts === image.shown && image.shown >= 4 && image.filters === 0 && Math.max(...image.canvas) <= 256,
      `своя картинка: стекло посчитано один раз, холст ${image.canvas.join('×')}, вырезы ${image.parts} из ${image.shown} панелей, живых фильтров ${image.filters}`);

    // Панель справа закрыли или открыли — вырезы идут за ней.
    const wasOpen = await page.evaluate(() => !document.getElementById('side-panel').hidden);
    await page.evaluate((open) => (open ? window.V.panel.close() : window.V.panel.open('lyrics')), wasOpen);
    await page.waitForTimeout(400);
    const toggled = await panelsState();
    note(toggled.parts === toggled.shown && toggled.shown === image.shown + (wasOpen ? -1 : 1), `панель ${wasOpen ? 'закрыта' : 'открыта'}: вырезов ${image.parts} → ${toggled.parts}`);

    await page.evaluate(() => window.V.settings.patch('mainBg', { mode: 'cover' }));
    await page.waitForTimeout(300);
    const cover = await panelsState();
    note(!cover.canvas && !cover.baked && cover.filters === 0, 'фон «Обложка трека»: холст стекла удалён, живых фильтров нет');

    await page.evaluate(() => { window.V.settings.patch('fs', { bg: 'cover' }); window.V.fullscreen.open(); });
    await page.waitForSelector('canvas.fs-bg-cover.show', { timeout: 8000 });
    const fsState = () => page.evaluate(() => {
      const shown = [...document.querySelectorAll('.fs-bg-cover.show')];
      return { n: shown.length, i: [...document.querySelectorAll('.fs-bg-cover')].indexOf(shown[0]), w: shown[0] && shown[0].width, filter: shown[0] && getComputedStyle(shown[0]).filter };
    });
    const first = await fsState();
    await page.evaluate(() => window.V.player.next());
    await page.waitForFunction((i) => { const l = [...document.querySelectorAll('.fs-bg-cover')]; return l.findIndex((c) => c.classList.contains('show')) !== i; }, first.i, { timeout: 8000 }).catch(() => {});
    const second = await fsState();
    note(first.n === 1 && first.filter === 'none' && first.w > 1 && second.n === 1 && second.i !== first.i && second.w > 1,
      `полноэкранный плеер: обложка размыта в холст ${first.w}px без фильтра, на следующем треке фон сменился (${first.i} → ${second.i})`);

    const errs = consoleErrors.filter((e) => !/net::ERR|Failed to load resource/.test(e));
    note(errs.length === 0, `стекло: ошибки консоли: ${errs.length ? errs.slice(0, 3).join(' || ') : 'нет'}`);
  } catch (e) {
    note(false, `стекло: ${String(e.message).split('\n')[0]}`);
  } finally {
    await app.close().catch(() => {});
  }
};
