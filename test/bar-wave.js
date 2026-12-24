'use strict';

// Real Electron + mock audio: node test/e2e.js bar-wave
module.exports = async ({ launch, loginWithToken, waitPlaying, note, OUT }) => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const assert = require('assert/strict');
  const { app, page } = await launch(fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-bar-wave-')));
  try {
    await loginWithToken(page, 'mock-token');
    await page.waitForSelector('#main-screen:not([hidden])');
    await page.evaluate(() => window.V.settings.set('uiStyle', 'sunshine'));
    await page.waitForSelector('.style-sunshine .sun-hero-wave');
    await page.click('.sun-hero-wave');
    await waitPlaying(page);
    const window = await app.browserWindow(page);
    await window.evaluate((w) => w.setSize(1440, 900));
    await page.waitForTimeout(500);
    await page.locator('#player').screenshot({ path: path.join(OUT, process.env.BAR_BEFORE ? '1-bar-before.png' : '1-bar-after.png') });
    if (process.env.BAR_BEFORE) return;

    for (const width of [980, 1100, 1280, 1320, 1440, 1920]) {
      await window.evaluate((w, width) => w.setSize(width, 900), width);
      await page.waitForTimeout(100);
      const geometry = await page.evaluate(() => {
        const box = (s) => {
          const r = document.querySelector(s).getBoundingClientRect();
          return { x: r.x, end: r.right, mid: r.x + r.width / 2, width: r.width };
        };
        return {
          bar: box('#player'), play: box('.pb-play'), shuffle: box('.pb-shuffle'),
          prev: box('.pb-prev'), next: box('.pb-next'), repeat: box('.pb-repeat'),
          left: box('.pb-left'), right: box('.pb-right'), center: box('.pb-center'),
          order: [...document.querySelector('.pb-controls').children].map((e) => e.className),
          like: box('.pb-like'), dislike: box('.pb-dislike'), adds: document.querySelectorAll('#player .sun-add').length,
          viz: box('.sun-viz').width,
          editLeft: !!document.querySelector('.pb-left .sun-edit'),
        };
      });
      assert.ok(Math.abs(geometry.play.mid - geometry.bar.mid) < 0.6, JSON.stringify({ width, geometry }));
      assert.ok(Math.abs((geometry.play.mid - geometry.prev.mid) - (geometry.next.mid - geometry.play.mid)) < 0.6);
      assert.ok(Math.abs((geometry.play.mid - geometry.shuffle.mid) - (geometry.repeat.mid - geometry.play.mid)) < 0.6);
      // «Нравится» и «не нравится» по краям, на одном расстоянии от «пуска»; «в плейлист» с панели убрано.
      assert.equal(geometry.order.length, 7);
      assert.match(geometry.order[0], /pb-like/);
      assert.match(geometry.order[6], /pb-dislike/);
      assert.ok(Math.abs((geometry.play.mid - geometry.like.mid) - (geometry.dislike.mid - geometry.play.mid)) < 0.6, JSON.stringify({ width, geometry }));
      assert.ok(geometry.like.width > 20 && geometry.dislike.width > 20);
      assert.equal(geometry.adds, 0);
      assert.ok(geometry.editLeft);
      // Полоски эквалайзера видны в окне по умолчанию (1320px); прячутся только в узком.
      assert.equal(geometry.viz > 0, width > 1260, JSON.stringify({ width, viz: geometry.viz }));
      assert.ok(geometry.left.end <= geometry.center.x + 1, JSON.stringify(geometry));
      assert.ok(geometry.center.end <= geometry.right.x + 1, JSON.stringify(geometry));
      const utilities = await page.locator('.pb-right').evaluate((right) => {
        const bounds = right.getBoundingClientRect();
        return [...right.children].filter((e) => e.getBoundingClientRect().width > 0).map((e) => {
          const r = e.getBoundingClientRect();
          return { class: e.className, inside: r.left >= bounds.left - 1 && r.right <= bounds.right + 1 };
        });
      });
      assert.ok(utilities.every((e) => e.inside), JSON.stringify({ width, utilities }));
      if (width === 980) await page.locator('#player').screenshot({ path: path.join(OUT, '1-bar-narrow.png') });
      note(true, `Sunshine ${width}px: play exactly centered, mirrored controls, no group overlap`);
    }
    await window.evaluate((w) => w.setSize(1440, 900));

    // Saved playlist repeat must neither enable wave repeat nor be overwritten by it.
    await page.evaluate(() => {
      const p = window.V.player;
      p.repeat = 'one';
      window.V.settings.set('repeat', 'one');
      p._emitState();
    });
    assert.equal(await page.locator('.pb-repeat').getAttribute('aria-pressed'), 'false');
    await page.click('.pb-repeat');
    assert.equal(await page.locator('.pb-repeat').getAttribute('aria-pressed'), 'true');
    const state = await page.evaluate(() => {
      const p = window.V.player;
      window.__waveSnapshot = { station: p.station, queue: p.queue, order: [...p.order], pos: p.pos, id: p.current.id };
      window.__waveFeedback = [];
      window.__waveEnds = 0;
      p.audio.addEventListener('ended', () => window.__waveEnds++);
      window.__originalFeedback = p._stationFeedback;
      p._stationFeedback = function (...args) {
        window.__waveFeedback.push(args[0]);
        return window.__originalFeedback.apply(this, args);
      };
      // A saved "one" must not be what prevents mixing: wave repeat owns it.
      p.repeat = 'off';
      const oldMix = p.mix.on;
      p.mix.on = true;
      const mix = p._canMix();
      p.mix.on = oldMix;
      p.repeat = 'one';
      return { saved: window.V.settings.get('repeat'), mix };
    });
    assert.equal(state.saved, 'one');
    assert.equal(state.mix, false);
    for (let i = 0; i < 2; i++) {
      // Reach actual audio end; do not call _onEnded or dispatch synthetic events.
      await page.evaluate(() => {
        const p = window.V.player;
        p.seek(p.duration - 0.4);
      });
      await page.waitForFunction(() => {
        const p = window.V.player;
        return p.audio.currentTime < 1.5 && !p.audio.paused;
      }, null, { timeout: 12000 });
      await page.waitForFunction((count) => window.__waveEnds >= count, i + 1, { timeout: 12000 });
      await page.waitForTimeout(300);
    }
    assert.deepEqual(await page.evaluate(() => {
      const p = window.V.player, s = window.__waveSnapshot;
      return { sameStation: p.station === s.station, sameQueue: p.queue === s.queue,
        sameOrder: JSON.stringify(p.order) === JSON.stringify(s.order), sameTrack: p.current.id === s.id,
        samePosition: p.pos === s.pos, feedback: window.__waveFeedback };
    }), { sameStation: true, sameQueue: true, sameOrder: true, sameTrack: true, samePosition: true, feedback: [] });
    note(true, 'Wave: two actual audio endings restart the same track, retain wave/queue, send no rotor feedback');

    await page.click('.pb-cover');
    await page.waitForSelector('.fs-controls');
    const fsRepeat = page.locator('.fs-controls button').last();
    assert.equal(await fsRepeat.isEnabled(), true);
    assert.equal(await fsRepeat.getAttribute('aria-pressed'), 'true');
    await fsRepeat.click();
    assert.equal(await page.locator('.pb-repeat').getAttribute('aria-pressed'), 'false');
    await fsRepeat.click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('r');
    assert.equal(await page.locator('.pb-repeat').getAttribute('aria-pressed'), 'false');
    await page.keyboard.press('r');
    assert.equal(await page.locator('.pb-repeat').getAttribute('aria-pressed'), 'true');
    note(true, 'Wave repeat works in fullscreen and through the R hotkey');

    await page.click('.pb-next');
    await page.waitForFunction(() => window.V.player.current.id !== window.__waveSnapshot.id);
    assert.equal(await page.locator('.pb-repeat').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => !!window.V.player.station), true);
    assert.equal(await page.evaluate(() => window.V.settings.get('repeat')), 'one');
    const nextId = await page.evaluate(() => window.V.player.current.id);
    await waitPlaying(page);
    await page.evaluate(() => window.V.player.seek(window.V.player.duration - 0.4));
    await page.waitForFunction((id) => window.V.player.current.id !== id, nextId, { timeout: 12000 });
    note(true, 'Wave with repeat off advances at actual audio end, even with saved playlist repeat one');
    await page.evaluate(() => window.V.player.prev());
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.pb-repeat').getAttribute('aria-pressed'), 'false');
    // Leaving the wave restores playlist mode, with no temporary state inheritance.
    await page.evaluate(() => {
      const p = window.V.player;
      p._stopStation();
      p._emitState();
    });
    assert.equal(await page.locator('.pb-repeat').getAttribute('aria-pressed'), 'true');
    note(true, 'Next exits the loop without losing wave; previous does not resurrect it; playlist repeat is preserved');
    await page.evaluate(async () => {
      const p = window.V.player;
      p.repeat = 'off';
      window.V.settings.set('repeat', 'off');
      await p.startStation(window.V.WAVE, 'Моя волна');
    });
    await waitPlaying(page);
    await page.click('.pb-repeat');
    assert.equal(await page.evaluate(() => window.V.settings.get('repeat')), 'off');
    await page.evaluate(() => {
      window.V.player._stopStation();
      window.V.player._emitState();
    });
    assert.equal(await page.locator('.pb-repeat').getAttribute('aria-pressed'), 'false');
    note(true, 'Leaving a looping wave does not enable repeat in a playlist with repeat off');
    for (const style of ['spotify', 'yandex', 'aurora', 'sunshine', 'spotify', 'sunshine']) {
      await page.evaluate((style) => window.V.settings.set('uiStyle', style), style);
      await page.waitForTimeout(80);
      assert.equal(await page.locator('.pb-controls .pb-play').count(), 1);
      if (style === 'sunshine') {
        assert.equal(await page.locator('.pb-controls > .pb-like').count(), 1);
        assert.equal(await page.locator('.pb-controls > .pb-dislike').count(), 1);
        assert.equal(await page.locator('#player .sun-add').count(), 0);
        assert.equal(await page.locator('.pb-left > .sun-edit').count(), 1);
      } else {
        assert.equal(await page.locator('#player .sun-edit').count(), 0);
        assert.ok(await page.locator('#player .pb-dislike circle').count(), 'в других стилях «не рекомендовать» со своим значком');
      }
    }
    note(true, 'Style switching preserves controls and restores Sunshine grouping');
  } finally {
    await app.close().catch(() => {});
  }
};
