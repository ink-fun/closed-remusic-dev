'use strict';

/*
 * Быстрый просмотр компьютерного интерфейса без Electron: веб-часть (как для Android, scripts/build-android.js
 * --web-only) в Chromium с окном 1440×900 — шире 899 px телефонная раскладка не включается. Нативную часть
 * заменяет test/android-fake-native.js, данные — мок-сервер test/mock-server.js.
 *   node test/desktop-web.js '[{"style":"aurora"},{"go":"/"},{"shot":"home"}]'
 * Шаги: {style}, {go}, {wait}, {click}, {eval}, {sleep}, {shot}, {dumpPng: [выражение с data:URL, имя]}, {size: [w,h]}, {seedHistory: дней} —
 * случайная история прослушиваний за последние N дней (для «Итогов года» и достижений), {reload}.
 * Снимки — test/out/desk/<name>.png. CHROMIUM=путь — другой браузер.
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
const OUT = path.join(__dirname, 'out', 'desk');
const ORIGIN = 'https://appassets.androidplatform.net';
const MOCK = 'https://127.0.0.1:8443';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

function nodeHttp({ url, method, headers, body, binary }) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      resolve({ error: 'net::ERR_INVALID_URL' });
      return;
    }
    const req = https.request(u, { method: method || 'GET', headers: headers || {}, rejectUnauthorized: false, timeout: 15000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const all = Buffer.concat(chunks);
        const h = {};
        for (const [k, v] of Object.entries(res.headers)) h[k] = Array.isArray(v) ? v.join(', ') : String(v);
        if (binary) resolve({ status: res.statusCode, statusText: res.statusMessage || '', headers: h, base64: all.toString('base64'), url });
        else resolve({ status: res.statusCode, statusText: res.statusMessage || '', headers: h, body: all.toString('utf8'), url });
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', (e) => resolve({ error: `net::ERR_FAILED (${e.code || e.message})` }));
    if (body !== null && body !== undefined) req.write(body);
    req.end();
  });
}

// Случайная история за N дней (в странице): треки из чарта мок-сервера, разное время суток и источники.
const SEED = `async (days) => {
  const chart = await window.V.call('chart');
  const tracks = ((chart && chart.chart && chart.chart.tracks) || []).map((x) => x.track).filter(Boolean);
  if (!tracks.length) return 0;
  const recs = [];
  const now = Date.now();
  const srcs = ['yandex', 'yandex', 'yandex', 'soundcloud', 'youtube', 'spotify'];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let d = days; d >= 0; d--) {
    const n = 4 + Math.floor(rnd() * 22);
    for (let i = 0; i < n; i++) {
      const t = tracks[Math.floor(Math.pow(rnd(), 2) * tracks.length)];
      const hour = [1, 2, 9, 13, 18, 20, 21, 22, 23][Math.floor(rnd() * 9)];
      const st = now - d * 86400000 - (now % 86400000) + hour * 3600000 + i * 200000;
      if (st > now) continue;
      const dur = (t.durationMs || 180000) / 1000;
      const fin = rnd() > 0.2;
      const p = fin ? dur : 5 + rnd() * 60;
      const src = srcs[Math.floor(rnd() * srcs.length)];
      recs.push({ at: st + p * 1000, st, k: window.V.history.keyOf(t), src, cx: rnd() > 0.5 ? 'wave' : 'album', p, d: dur, f: fin,
        fx: rnd() > 0.9 ? { slowed: true } : undefined, tr: window.V.history.snapshot(t) });
    }
  }
  const db = await new Promise((res, rej) => { const r = indexedDB.open('remusic-history', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  await new Promise((res, rej) => {
    const tx = db.transaction('plays', 'readwrite');
    for (const r of recs) tx.objectStore('plays').add(r);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
  return recs.length;
}`;

(async () => {
  const steps = JSON.parse(process.argv[2] || '[]');
  fs.mkdirSync(OUT, { recursive: true });
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-android.js'), '--web-only'], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('build-android --web-only failed');
  const server = await mock.start();
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || (fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined),
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, ignoreHTTPSErrors: true, locale: 'ru-RU' });
    await context.route(`${ORIGIN}/**`, async (route) => {
      const u = new URL(route.request().url());
      let rel = u.pathname === '/' ? '/index.html' : u.pathname;
      try {
        rel = decodeURIComponent(rel);
      } catch {
        return route.fulfill({ status: 404, body: 'bad path' });
      }
      const file = path.join(WWW, rel);
      if (!file.startsWith(WWW) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
      return route.fulfill({ status: 200, body: fs.readFileSync(file), headers: { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' } });
    });
    await context.route(`${MOCK}/**`, async (route) => {
      try {
        const res = await route.fetch();
        return route.fulfill({ response: res, headers: { ...res.headers(), 'access-control-allow-origin': '*' } });
      } catch {
        return route.abort();
      }
    });
    await context.exposeFunction('__harnessHttp', nodeHttp);
    await context.exposeFunction('__harnessDns', (host) => new Promise((resolve) => {
      dns.lookup(host, { all: true }, (err, list) => resolve(err ? [] : list.map((x) => x.address)));
    }));
    const dev = { apiBase: `${MOCK}/api`, oauthBase: `${MOCK}/oauth`, loginInfoUrl: `${MOCK}/login/info`, netProbeUrls: `${MOCK}/generate_204`, sourcesBase: `${MOCK}/ext` };
    await context.addInitScript({ content: `window.__FAKE_CFG = ${JSON.stringify({ version: pkg.version, dev })};` });
    await context.addInitScript({ path: path.join(__dirname, 'android-fake-native.js') });
    const page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.stack || e.message}`));
    page.on('requestfailed', (r) => errors.push(`requestfailed: ${r.url().slice(0, 120)} ${r.failure() ? r.failure().errorText : ''}`));
    await page.goto(`${ORIGIN}/index.html`);
    await page.waitForSelector('.login-actions .btn-primary', { timeout: 15000 });
    await page.click('.login-actions .btn-primary');
    await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
    await page.waitForTimeout(800);
    for (const s of steps) {
      if (s.size) await page.setViewportSize({ width: s.size[0], height: s.size[1] });
      if (s.style) await page.evaluate((st) => window.V.settings.set('uiStyle', st), s.style);
      if (s.seedHistory) console.log('seeded', await page.evaluate(`(${SEED})(${Number(s.seedHistory)})`));
      if (s.reload) {
        await page.reload();
        await page.waitForSelector('#main-screen:not([hidden]), .login-actions .btn-primary', { timeout: 15000 });
        if (await page.$('.login-actions .btn-primary:visible')) await page.click('.login-actions .btn-primary');
        await page.waitForSelector('#main-screen:not([hidden])', { timeout: 15000 });
        await page.waitForTimeout(800);
      }
      if (s.go) {
        await page.evaluate((rt) => window.V.go(rt), s.go);
        await page.waitForFunction(() => !document.querySelector('#content .spinner'), null, { timeout: 10000 }).catch(() => {});
      }
      if (s.wait) await page.waitForSelector(s.wait, { timeout: 10000 });
      if (s.click) await page.click(s.click);
      if (s.eval) {
        const v = await page.evaluate(s.eval);
        if (v !== undefined) console.log('eval:', typeof v === 'string' ? v : JSON.stringify(v));
      }
      if (s.dumpPng) {
        const url = await page.evaluate(s.dumpPng[0]);
        fs.writeFileSync(path.join(OUT, `${s.dumpPng[1]}.png`), Buffer.from(String(url).split(',')[1] || '', 'base64'));
        console.log('png', s.dumpPng[1]);
      }
      if (s.sleep) await page.waitForTimeout(s.sleep);
      if (s.shot) {
        await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(OUT, `${s.shot}.png`) });
        console.log('shot', s.shot);
      }
    }
  } finally {
    if (errors.length) console.log('errors:\n' + [...new Set(errors)].join('\n'));
    await browser.close();
    await server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
