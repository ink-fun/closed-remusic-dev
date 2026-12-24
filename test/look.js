'use strict';
/*
 * Быстрый просмотр интерфейса для разработки: мок-сервер + вход по сохранённому токену,
 * затем произвольные шаги из JSON и снимки экрана в test/out/look-*.png.
 *   node test/look.js '[{"style":"aurora"},{"go":"/"},{"shot":"home"}]'
 * Шаги: {style}, {go}, {wait: selector}, {click: selector}, {rclick: selector}, {fill: [selector, text]}, {press: key},
 *       {eval: "js"}, {sleep: ms}, {shot: name}, {size: [w,h]}. LOOK_LIVE_SOURCES=1 — настоящие внешние платформы.
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { _electron: electron } = require('playwright');
const mock = require('./mock-server');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'out');
const ELECTRON = require(path.join(ROOT, 'node_modules', 'electron'));

(async () => {
  const steps = JSON.parse(process.argv[2] || '[]');
  fs.mkdirSync(OUT, { recursive: true });
  const server = await mock.start();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-look-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ token: 'mock-token' }));
  const app = await electron.launch({
    executablePath: ELECTRON,
    args: ['--no-sandbox', ROOT],
    cwd: ROOT,
    env: {
      ...process.env,
      YRM_USER_DATA: profile,
      YRM_API_BASE: 'https://127.0.0.1:8443/api',
      YRM_OAUTH_BASE: 'https://127.0.0.1:8443/oauth',
      YRM_LOGIN_INFO_URL: 'https://127.0.0.1:8443/login/info',
      YRM_NET_PROBE_URLS: 'https://127.0.0.1:8443/generate_204',
      YRM_INSECURE_TLS: '1',
      // LOOK_LIVE_SOURCES=1 — настоящие SoundCloud / Spotify / LRCLIB вместо мок-сервера.
      ...(process.env.LOOK_LIVE_SOURCES === '1' ? {} : { YRM_SOURCES_BASE: 'https://127.0.0.1:8443/ext' }),
    },
    timeout: 30000,
  });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('console', (m) => { if (m.type() === 'error' || /^\[look\]/.test(m.text())) errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 20000 });
    await page.waitForTimeout(800);
    for (const s of steps) {
      if (s.size) await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), s.size);
      if (s.style) await page.evaluate((st) => window.V.settings.set('uiStyle', st), s.style);
      if (s.go) {
        await page.evaluate((r) => window.V.go(r), s.go);
        await page.waitForFunction(() => !document.querySelector('#content .spinner'), null, { timeout: 10000 }).catch(() => {});
      }
      if (s.wait) await page.waitForSelector(s.wait, { timeout: 10000 });
      if (s.click) await page.click(s.click);
      if (s.rclick) await page.click(s.rclick, { button: 'right' });
      if (s.fill) await page.fill(s.fill[0], s.fill[1]);
      if (s.press) await page.keyboard.press(s.press);
      if (s.eval) console.log('eval:', JSON.stringify(await page.evaluate(s.eval)));
      if (s.sleep) await page.waitForTimeout(s.sleep);
      if (s.shot) {
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(OUT, `look-${s.shot}.png`) });
        console.log('shot', s.shot);
      }
    }
  } catch (e) {
    console.log('ERROR', e.message.split('\n')[0]);
  } finally {
    if (errors.length) console.log('console:', errors.join(' || '));
    await app.close().catch(() => {});
    server.close();
    process.exit(0);
  }
})();
