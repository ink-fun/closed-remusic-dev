'use strict';

// «⋯» закрывается повторным нажатием; список «Моей волны» листается; настройки волны — в верхнем углу.
// Запуск: xvfb-run node test/e2e.js wave-menu
module.exports = async ({ launch, loginWithToken, note, OUT }) => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { app, page, consoleErrors } = await launch(fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-wave-menu-')));
  const menuOpen = () => page.evaluate(() => !!document.querySelector('#menu-root .menu:not(.mo-ghost)'));
  const go = async (route, sel) => {
    await page.evaluate((r) => window.V.go(r), route);
    await page.waitForSelector(sel, { timeout: 10000 });
    await page.waitForFunction(() => !document.querySelector('#content .spinner'), null, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(300);
  };
  try {
    await loginWithToken(page, 'mock-token');
    await page.waitForSelector('#main-screen:not([hidden])');
    const win = await app.browserWindow(page);
    await win.evaluate((w) => w.setSize(1910, 1040));
    await page.evaluate(() => { window.V.settings.set('uiStyle', 'sunshine'); window.V.settings.patch('home', { wave: 'yandex' }); });
    await go('/', '.ym-wave .ym-mood');
    await page.waitForSelector('.ym-mood[data-station^="genre:"]', { timeout: 10000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, '6-wave-after.png') });

    // Настройки волны — на высоте кнопки обновления, в правом верхнем углу блока.
    const corner = await page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const box = r('.ym-wave'); const tune = r('.ym-wave-tune'); const refresh = r('.ym-wave-refresh');
      return { dTop: Math.abs(tune.top - refresh.top), fromTop: tune.top - box.top, fromRight: box.right - tune.right };
    });
    note(corner.dTop < 1 && corner.fromTop < 20 && corner.fromRight < 20, `настройки волны в верхнем углу на высоте «Обновить» (${JSON.stringify(corner)})`);

    // Вариантов заметно больше 10, все реальные: сочетания настроек, исполнители, станции.
    const list = await page.evaluate(() => {
      const els = [...document.querySelectorAll('.ym-moods .ym-mood')];
      const m = document.querySelector('.ym-moods');
      return {
        total: els.length,
        mixes: els.filter((e) => /-/.test(e.dataset.mood || '') || ['russian', 'foreign'].includes(e.dataset.mood)).length,
        artists: els.filter((e) => /^artist:/.test(e.dataset.station || '')).length,
        genres: els.filter((e) => /^genre:/.test(e.dataset.station || '')).length,
        activities: els.filter((e) => /^activity:/.test(e.dataset.station || '')).length,
        groups: [...document.querySelectorAll('.ym-moods .ym-mood-group')].map((e) => e.textContent),
        scrolls: m.scrollHeight > m.clientHeight + 100,
        fade: document.querySelector('.ym-moods-box').classList.contains('more-below'),
        h: Math.round(document.querySelector('.ym-wave').getBoundingClientRect().height),
      };
    });
    note(list.total >= 40 && list.mixes >= 18 && list.artists === 5 && list.genres === 8 && list.activities === 5 && list.scrolls && list.fade,
      `в списке волны ${list.total} вариантов, видно, что есть ещё (${JSON.stringify(list)})`);

    // Колесо мыши листает список, страница стоит на месте; дуга «поворачивается».
    const before = await page.evaluate(() => ({ page: document.querySelector('#content').scrollTop, first: document.querySelector('.ym-moods .ym-mood').style.transform }));
    const lb = await page.locator('.ym-moods').boundingBox();
    await page.mouse.move(lb.x + 120, lb.y + lb.height / 2);
    for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 120); await page.waitForTimeout(60); }
    await page.waitForTimeout(500);
    const wheel = await page.evaluate(() => {
      const m = document.querySelector('.ym-moods');
      const vis = [...m.querySelectorAll('.ym-mood')].map((e) => ({ e, r: e.getBoundingClientRect() })).filter(({ r }) => r.top >= m.getBoundingClientRect().top && r.bottom <= m.getBoundingClientRect().bottom);
      const xs = vis.map(({ e }) => new DOMMatrix(getComputedStyle(e).transform).m41);
      return { list: m.scrollTop, page: document.querySelector('#content').scrollTop, arc: xs.length > 4 && xs[0] > xs[Math.floor(xs.length / 2)] + 20 && xs[xs.length - 1] > xs[Math.floor(xs.length / 2)] + 20, above: document.querySelector('.ym-moods-box').classList.contains('more-above'), first: m.querySelector('.ym-mood').style.transform };
    });
    note(wheel.list > 200 && wheel.page === before.page && wheel.arc && wheel.above && wheel.first !== before.first,
      `колесо листает список (${wheel.list}px), страница на месте (${before.page} → ${wheel.page}), дуга сохраняется`);

    // Перетаскивание мышью листает и не включает вариант под курсором.
    const station0 = await page.evaluate(() => window.V.player.station && window.V.player.station.id);
    const top0 = await page.evaluate(() => document.querySelector('.ym-moods').scrollTop);
    await page.mouse.move(lb.x + 120, lb.y + lb.height - 60);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(lb.x + 120, lb.y + lb.height - 60 - i * 30);
    await page.mouse.up();
    await page.waitForTimeout(400);
    const dragged = await page.evaluate(() => ({ top: document.querySelector('.ym-moods').scrollTop, st: window.V.player.station && window.V.player.station.id, page: document.querySelector('#content').scrollTop }));
    note(dragged.top > top0 + 150 && dragged.st === station0 && dragged.page === before.page, `перетаскивание листает список (${top0} → ${dragged.top}) и ничего не включает (${dragged.st})`);

    // Сочетание настроек включает волну с этими настройками и отмечается.
    await page.locator('.ym-mood[data-mood="discover-calm"]').scrollIntoViewIfNeeded();
    await page.click('.ym-mood[data-mood="discover-calm"]');
    await page.waitForFunction(() => window.V.player.isStation(window.V.WAVE), null, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(500);
    const mix = await page.evaluate(() => ({ s: window.V.settings.get('wave'), on: [...document.querySelectorAll('.ym-mood.active')].map((e) => e.dataset.mood || e.dataset.station) }));
    note(mix.s.diversity === 'discover' && mix.s.moodEnergy === 'calm' && mix.on.join() === 'discover-calm', `«Незнакомое и спокойное» запускает волну и отмечено (${JSON.stringify(mix)})`);

    // Станция жанра из списка включается и отмечается.
    await page.locator('.ym-mood[data-station="genre:jazz"]').scrollIntoViewIfNeeded();
    await page.click('.ym-mood[data-station="genre:jazz"]');
    await page.waitForFunction(() => window.V.player.station && window.V.player.station.id === 'genre:jazz', null, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(500);
    const jazz = await page.evaluate(() => ({ st: window.V.player.station && window.V.player.station.id, on: [...document.querySelectorAll('.ym-mood.active')].map((e) => e.dataset.mood || e.dataset.station) }));
    note(jazz.st === 'genre:jazz' && jazz.on.join() === 'genre:jazz', `станция «Джаз» из списка волны (${JSON.stringify(jazz)})`);

    // Меню не закрывается само, пока на главной стоит список волны (он не шлёт scroll без пользователя).
    await page.click('#player .pb-more');
    await page.waitForTimeout(1500);
    note(await menuOpen(), 'меню «⋯» в плеере не закрывается само на главной');
    await page.keyboard.press('Escape');

    // Каждая кнопка меню: второе нажатие закрывает, третье — снова открывает. Мышью и с клавиатуры.
    const check = async (name, sel, prep) => {
      if (prep) await prep();
      const btn = page.locator(sel).first();
      await btn.click();
      await page.waitForTimeout(150);
      const a = await menuOpen();
      await btn.click();
      await page.waitForTimeout(150);
      const b = await menuOpen();
      await btn.click();
      await page.waitForTimeout(150);
      const c = await menuOpen();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
      const d = await menuOpen();
      const focusBack = await btn.evaluate((e) => document.activeElement === e);
      // С клавиатуры: Enter открывает, Enter на той же кнопке закрывает.
      await btn.focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(150);
      const e = await menuOpen();
      await btn.focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(150);
      const f = await menuOpen();
      note(a && !b && c && !d && focusBack && e && !f, `${name}: мышь открыть ${a} / закрыть ${!b} / открыть ${c}; Esc ${!d}, фокус на кнопке ${focusBack}; Enter открыть ${e} / закрыть ${!f}`);
      if (f) await page.keyboard.press('Escape');
    };
    await check('«⋯» в плеере', '#player .pb-more');
    await check('«⋯» у трека', '.view-album .track-row .tr-more', async () => {
      await go('/album/11', '.view-album .track-row');
      // Страница альбома дорисовывается после загрузки (обложки, прокрутка к началу) — её scroll закрыл бы меню.
      await page.waitForTimeout(1200);
      await page.hover('.view-album .track-row');
    });
    await check('«⋯» альбома', '.view-album .btn-round[aria-label="Ещё"]');
    await check('меню аккаунта', '.tb-account');
    // Другая кнопка при открытом меню открывает своё меню, а не просто закрывает.
    await page.click('#player .pb-more');
    await page.hover('.view-album .track-row');
    await page.click('.view-album .track-row .tr-more');
    await page.waitForTimeout(150);
    const other = await page.evaluate(() => ({ open: !!document.querySelector('#menu-root .menu:not(.mo-ghost)'), anchor: !!document.querySelector('.view-album .tr-more[aria-expanded="true"]') }));
    note(other.open && other.anchor, `«⋯» другой кнопки при открытом меню открывает своё (${JSON.stringify(other)})`);
    await page.keyboard.press('Escape');
    // ПКМ по строке по-прежнему открывает меню у курсора, второй ПКМ — снова.
    await page.click('.view-album .track-row .tr-title', { button: 'right' }).catch(() => page.click('.view-album .track-row', { button: 'right' }));
    await page.waitForTimeout(150);
    const r1 = await menuOpen();
    await page.click('.view-album .track-row', { button: 'right', position: { x: 300, y: 20 } });
    await page.waitForTimeout(150);
    note(r1 && await menuOpen(), 'ПКМ по треку открывает меню и повторный ПКМ открывает его снова');
    await page.keyboard.press('Escape');

    const errs = consoleErrors.filter((e) => !/favicon|net::ERR/.test(e));
    note(errs.length === 0, `wave-menu: без ошибок в консоли (${errs.slice(0, 3).join(' | ')})`);
  } catch (e) {
    note(false, `wave-menu: ${e.message}`);
  } finally {
    await app.close().catch(() => {});
  }
};
