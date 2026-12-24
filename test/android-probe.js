'use strict';

// Отладка вёрстки Android-версии: node test/android-probe.js <сценарий> [выражение JS]
// Сценарии: home, np (открыт «Сейчас играет»), settings. Печатает результат выражения и делает снимок probe.png.
const path = require('path');
const { spawnSync } = require('child_process');
const { chromium } = require('playwright');
const H = require('./android-web');

(async () => {
  const [scene = 'home', expr = '1', vw = '393', vh = '852'] = process.argv.slice(2);
  spawnSync(process.execPath, [path.join(H.ROOT, 'scripts', 'build-android.js'), '--web-only'], { stdio: 'ignore' });
  const server = await H.mock.start();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/local/bin/chromium', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const { page, errors } = await H.newPage(browser);
    await page.setViewportSize({ width: Number(vw), height: Number(vh) });
    await H.login(page);
    if (scene === 'np' || scene === 'lyrics') {
      await page.evaluate(() => window.V.player.startStation('user:onyourwave', 'Моя волна'));
      await H.waitPlaying(page);
      await page.tap('.player .pb-meta');
      await page.waitForSelector('.fs-view.shown', { timeout: 5000 });
      if (scene === 'lyrics') await page.tap('.m-np-actions [data-act="lyrics"]');
      await page.waitForTimeout(700);
    } else if (scene !== 'home') {
      await H.go(page, scene.startsWith('/') ? scene : `/${scene}`);
      await page.waitForTimeout(800);
    }
    const out = await page.evaluate(expr);
    console.log(JSON.stringify(out, null, 1));
    await H.shot(page, 'probe');
    if (errors.length) console.log('ERRORS', errors);
  } finally {
    await browser.close();
    server.close();
  }
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
