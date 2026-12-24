'use strict';

/*
 * Поддельный YRMNative для проверки Android-версии интерфейса в обычном Chromium
 * (test/android-web.js). Повторяет поведение нативной части (NativeBridge.java):
 * метка токена в запросах, подмена access_token в ответах OAuth, журнал, Media Session.
 * Сетевые запросы выполняет Node (window.__harnessHttp), всё остальное — здесь.
 */
(function () {
  const CFG = window.__FAKE_CFG || {};
  const MARK = '__YRM_TOKEN__';
  const NEW_MARK = '__YRM_NEW_TOKEN__';
  const calls = (window.__native = { log: [], media: [], copied: [], opened: [], shared: 0, theme: [], immersive: [], invokes: [], downloads: [], openedAudio: [], permission: 0, offline: [] });
  const ls = {
    get: (k) => localStorage.getItem(`__native.${k}`),
    set: (k, v) => (v === null ? localStorage.removeItem(`__native.${k}`) : localStorage.setItem(`__native.${k}`, v)),
  };
  let staged = null;
  let pendingNew = null;
  const aborted = new Set();

  // ---------- MD5 и HMAC-SHA256 (синхронно, как в Java) ----------
  const utf8 = (s) => new TextEncoder().encode(String(s));
  function md5Hex(str) {
    const msg = utf8(str);
    const K = new Uint32Array(64);
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0;
    const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
    const len = msg.length;
    const total = ((len + 8) >> 6) * 64 + 64;
    const buf = new Uint8Array(total);
    buf.set(msg);
    buf[len] = 0x80;
    const bits = len * 8;
    const dv = new DataView(buf.buffer);
    dv.setUint32(total - 8, bits >>> 0, true);
    dv.setUint32(total - 4, Math.floor(bits / 2 ** 32), true);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let off = 0; off < total; off += 64) {
      const M = [];
      for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + K[i] + M[g]) >>> 0;
        A = D; D = C; C = B;
        B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) >>> 0;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    const out = new DataView(new ArrayBuffer(16));
    [a0, b0, c0, d0].forEach((v, i) => out.setUint32(i * 4, v, true));
    return Array.from(new Uint8Array(out.buffer), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  function sha256(bytes) {
    const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
      0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
      0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
      0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const len = bytes.length;
    const total = ((len + 8) >> 6) * 64 + 64;
    const buf = new Uint8Array(total);
    buf.set(bytes);
    buf[len] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(total - 4, (len * 8) >>> 0, false);
    dv.setUint32(total - 8, Math.floor((len * 8) / 2 ** 32), false);
    const W = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let off = 0; off < total; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const mj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + mj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    const out = new Uint8Array(32);
    const odv = new DataView(out.buffer);
    H.forEach((v, i) => odv.setUint32(i * 4, v, false));
    return out;
  }
  function hmacSha256Base64(key, msg) {
    let k = utf8(key);
    if (k.length > 64) k = sha256(k);
    const kp = new Uint8Array(64);
    kp.set(k);
    const ipad = kp.map((b) => b ^ 0x36);
    const opad = kp.map((b) => b ^ 0x5c);
    const m = utf8(msg);
    const inner = new Uint8Array(64 + m.length);
    inner.set(ipad);
    inner.set(m, 64);
    const ih = sha256(inner);
    const outer = new Uint8Array(96);
    outer.set(opad);
    outer.set(ih, 64);
    return btoa(String.fromCharCode(...sha256(outer)));
  }

  // ---------- Токен ----------
  const currentToken = () => staged || ls.get('token');

  // ---------- Асинхронные вызовы ----------
  const done = (id, ok, data) => {
    if (aborted.has(id)) return;
    setTimeout(() => window.__yrmNative && window.__yrmNative.done(id, ok, JSON.stringify(data)), 0);
  };

  async function http(id, a) {
    const headers = { ...(a.headers || {}) };
    for (const k of Object.keys(headers)) {
      if (String(headers[k]).includes(MARK)) {
        const t = currentToken();
        if (t) headers[k] = String(headers[k]).split(MARK).join(t);
        else delete headers[k];
      }
    }
    const r = await window.__harnessHttp({ url: a.url, method: a.method, headers, body: a.body, binary: !!a.binary });
    if (r.error) return done(id, false, { message: r.error });
    if (/\/token$/.test(new URL(a.url).pathname) && r.body) {
      try {
        const j = JSON.parse(r.body);
        if (j && j.access_token) {
          pendingNew = j.access_token;
          j.access_token = NEW_MARK;
          delete j.refresh_token;
          r.body = JSON.stringify(j);
        }
      } catch { /* не JSON */ }
    }
    return done(id, true, r);
  }

  const handlers = {
    http,
    async dns(id, a) {
      const r = await window.__harnessDns(a.host);
      done(id, true, { addrs: r });
    },
    async proxyFor(id) {
      const c = JSON.parse(ls.get('net') || '{}');
      done(id, true, { proxy: c.mode === 'custom' && c.proxy ? `PROXY ${c.proxy.replace(/^\w+:\/\//, '')}` : 'DIRECT' });
    },
    async netSet(id, a) {
      ls.set('net', JSON.stringify(a));
      done(id, true, a);
    },
    async loginWindow(id, a) {
      calls.loginUrls = a.urls;
      if (CFG.loginWindow === 'fail') return done(id, true, { ok: false, code: 'load-failed', netError: 'net::ERR_NAME_NOT_RESOLVED', host: 'oauth.yandex.ru' });
      if (CFG.loginWindow === 'cancel') return done(id, true, { ok: false });
      pendingNew = CFG.token || 'mock-token';
      done(id, true, { ok: true, token: NEW_MARK, page: a.urls[0] });
    },
    async clearAuthSession(id) {
      calls.clearedAuth = (calls.clearedAuth || 0) + 1;
      done(id, true, {});
    },

    // ---------- Скачивание (как Downloads.java, но файлы — в памяти) ----------
    async storagePermission(id) {
      calls.permission += 1;
      done(id, true, { granted: CFG.storage !== 'denied' });
    },
    async downloadFind(id, a) {
      const f = saved.get(`${a.folder}/${a.base}`);
      done(id, true, f ? { uri: f.uri, name: f.name } : {});
    },
    async downloadCancel(id, a) {
      const job = jobs.get(String(a.id));
      if (job) job.canceled = true;
      done(id, true, { ok: !!job });
    },
    async downloadOpen(id, a) {
      const ok = [...saved.values()].some((f) => f.uri === a.uri);
      if (ok) calls.openedAudio.push(a.uri);
      done(id, true, { ok });
    },
    async download(id, a) {
      const job = { canceled: false };
      jobs.set(String(a.id), job);
      const ev = (p) => window.__yrmNative && window.__yrmNative.event('download', JSON.stringify(p));
      try {
        let received = 0;
        let first = null;
        const parts = [];
        for (let i = 0; i < a.urls.length; i++) {
          if (job.canceled) throw Object.assign(new Error('скачивание отменено'), { code: 'dl-canceled' });
          const r = await window.__harnessHttp({ url: a.urls[i], method: 'GET', headers: { 'User-Agent': a.ua || '' }, binary: true });
          if (r.error) throw Object.assign(new Error(`нет соединения (${r.error.replace(/^net::/, '')})`), { code: 'dl-net' });
          if (r.status < 200 || r.status >= 300) throw Object.assign(new Error(`ошибка сервера (HTTP ${r.status})`), { code: 'dl-http' });
          const n = atob(r.body64 || '').length;
          if (a.offId) parts.push(Uint8Array.from(atob(r.body64 || ''), (c) => c.charCodeAt(0)));
          if (i === 0) first = atob(r.body64 || '').slice(0, 16);
          received += n;
          ev({ id: a.id, received, total: a.ranged ? n : 0, frac: (i + 1) / a.urls.length });
          if (CFG.slowDownload) await new Promise((res) => setTimeout(res, CFG.slowDownload));
        }
        if (job.canceled) throw Object.assign(new Error('скачивание отменено'), { code: 'dl-canceled' });
        if (received < 512) throw Object.assign(new Error('сервер отдал пустой файл'), { code: 'dl-empty' });
        const format = first && first.startsWith('fLaC') ? 'flac' : first && first.slice(4, 8) === 'ftyp' ? 'm4a' : 'mp3';
        const tag = format === 'flac' ? a.flac : format === 'm4a' ? a.mp4 : a.id3;
        const size = received + atob(tag || '').length;
        if (a.offId) {
          // Офлайн-копия (как Offline.java): в настоящем приложении — зашифрованный файл и адрес /offline/t/<id>.
          const mime = format === 'flac' ? 'audio/flac' : format === 'm4a' ? 'audio/mp4' : 'audio/mpeg';
          const item = {
            id: a.offId, url: URL.createObjectURL(new Blob(parts, { type: mime })), coverUrl: '', size, format,
            codec: a.codec || '', bitrate: a.bitrate || null, quality: a.quality || '', via: a.via || '', added: Date.now(),
            track: JSON.parse(a.track || 'null'),
          };
          offline.set(a.offId, item);
          calls.offline.push({ id: a.offId, quality: a.quality, cover: a.cover, folder: a.folder, base: a.base, format, size });
          done(id, true, item);
          return;
        }
        const uri = `content://media/external/audio/media/${1000 + saved.size}`;
        const name = `${a.base}.${format}`;
        saved.set(`${a.folder}/${a.base}`, { uri, name });
        calls.downloads.push({ id: a.id, folder: a.folder, base: a.base, urls: a.urls.length, ranged: a.ranged, expect: a.expect, format, size, id3: (a.id3 || '').length, flac: (a.flac || '').length, mp4: (a.mp4 || '').length, ua: a.ua });
        done(id, true, { uri, name, size, format });
      } finally {
        jobs.delete(String(a.id));
      }
    },
  };
  const saved = new Map();
  const jobs = new Map();
  const offline = new Map();
  Object.assign(handlers, {
    async offlineList(id) {
      const items = [...offline.values()].sort((x, y) => y.added - x.added);
      done(id, true, { items, bytes: items.reduce((s, x) => s + x.size, 0), protected: true });
    },
    async offlineRemove(id, a) {
      let n = 0;
      for (const k of a.ids || []) if (offline.delete(String(k))) n += 1;
      done(id, true, { removed: n });
    },
    async offlineClear(id) {
      offline.clear();
      done(id, true, { ok: true });
    },
  });

  window.YRMNative = {
    info: () => JSON.stringify({
      version: CFG.version || '0.0.0', sdk: 34, release: '14', manufacturer: 'Google', model: 'Pixel 7',
      webview: '131.0.6778.135', abi: 'arm64-v8a', keystore: true, dev: CFG.dev || {},
    }),
    invoke(id, method, json) {
      const a = JSON.parse(json || '{}');
      calls.invokes.push(method);
      const fn = handlers[method];
      if (!fn) return done(id, false, { message: `unknown method ${method}` });
      fn(id, a).catch((e) => done(id, false, { message: String((e && e.message) || e) }));
    },
    abort(id) { aborted.add(id); },
    hasToken: () => !!ls.get('token'),
    tokenBegin(t) {
      let v = String(t || '');
      if (v === NEW_MARK) {
        v = pendingNew;
        pendingNew = null;
        if (!v) return false;
      }
      staged = v;
      return true;
    },
    tokenCommit() {
      if (staged) ls.set('token', staged);
      staged = null;
    },
    tokenRollback() { staged = null; },
    tokenClear() { staged = null; ls.set('token', null); },
    netGet: () => ls.get('net') || '{}',
    md5Hex,
    hmacSha256Base64,
    log(level, msg) {
      calls.log.push(`${level}: ${msg}`);
    },
    media(json) {
      calls.media.push(JSON.parse(json));
    },
    copyText(t) { calls.copied.push(t); },
    openExternal(u) { calls.opened.push(u); },
    shareLog() { calls.shared += 1; },
    setTheme(c) { calls.theme.push(c); },
    setImmersive(on) { calls.immersive.push(!!on); },
  };
})();
