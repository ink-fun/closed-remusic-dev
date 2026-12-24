'use strict';

/*
 * YouTube через настоящую страницу ролика — когда YouTube не отдаёт звук напрямую и просит
 * подтвердить, что вы не бот (так бывает с VPN и общими адресами).
 *  - Страница ролика открывается в скрытом окне (компьютер) или в скрытом WebView (Android)
 *    с теми же cookie, что и окно проверки: там вы проходите капчу или входите в аккаунт Google.
 *  - Ролик играет плеер самого YouTube; YtWebEngine управляет им (пуск, пауза, перемотка, громкость)
 *    и раз в 300 мс читает состояние. Реклама заглушается, кнопка «Пропустить» нажимается сама.
 *  - Модуль общий для компьютера (main/youtube.js) и Android (android/backend.js), поэтому без
 *    API Node: окно-«хозяин» передаётся снаружи — { open(url), exec(js), mute(on) }.
 */

const NEED_CHECK = 'yt-need-check';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const BOT_TEXT = /\bbot\b|бот|sign in|войдите|подтверд|confirm|unusual traffic|необычн/i;

class YtError extends Error {
  constructor(message, code = 'yt-unplayable', where = '') {
    super(message);
    this.name = 'YtError';
    this.code = code;
    this.where = where;
  }
}

const CHECK_TEXT = {
  consent: 'YouTube просит принять условия использования cookie',
  captcha: 'YouTube просит пройти проверку «Я не робот»',
  signin: 'YouTube просит войти в аккаунт, чтобы подтвердить, что вы не бот',
  age: 'YouTube просит войти в аккаунт: у ролика ограничение по возрасту',
};

/** Страница проверки вместо ролика: согласие на cookie, капча Google или вход в аккаунт. */
function checkPage(href) {
  let u;
  try {
    u = new URL(String(href || ''));
  } catch {
    return '';
  }
  const host = u.hostname.toLowerCase();
  if (/^consent\.(?:youtube|google)\./.test(host)) return 'consent';
  if (/(^|\.)google\.[a-z.]+$/.test(host) && /^\/sorry\//.test(u.pathname)) return 'captcha';
  if (host === 'accounts.google.com' || /^\/sorry\//.test(u.pathname)) return 'signin';
  return '';
}

/* eslint-disable no-var, prefer-arrow-callback, func-names */
/**
 * Выполняется на странице YouTube (в её собственном мире JS): управление плеером #movie_player.
 * Возвращает объект с методом tick(args) → JSON-строка состояния.
 */
function yrmAgent() {
  var W = window;
  var D = document;
  // Страница «всегда на виду»: иначе YouTube на телефоне ставит ролик на паузу в фоне.
  try {
    var visible = function () { return 'visible'; };
    var notHidden = function () { return false; };
    Object.defineProperty(D, 'hidden', { configurable: true, get: notHidden });
    Object.defineProperty(D, 'webkitHidden', { configurable: true, get: notHidden });
    Object.defineProperty(D, 'visibilityState', { configurable: true, get: visible });
    Object.defineProperty(D, 'webkitVisibilityState', { configurable: true, get: visible });
    var stop = function (e) { e.stopImmediatePropagation(); };
    ['visibilitychange', 'webkitvisibilitychange'].forEach(function (n) {
      W.addEventListener(n, stop, true);
      D.addEventListener(n, stop, true);
    });
  } catch (e) { /* ignore */ }

  var S = { vol: 1, rate: 1, pitch: true, seekId: 0, want: '', vid: '', muted: null, volSet: -1 };
  var player = function () { return D.getElementById('movie_player') || D.querySelector('.html5-video-player'); };
  var video = function () {
    var p = player();
    return (p && p.querySelector('video')) || D.querySelector('video');
  };
  var api = function (p, name) { return !!p && typeof p[name] === 'function'; };
  var isAd = function (p) {
    return !!(p && p.classList && (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting')));
  };
  var urlVid = function () {
    try {
      var u = new URL(location.href);
      return u.searchParams.get('v') || (u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{11})/) || [])[1] || '';
    } catch (e) {
      return '';
    }
  };
  var pageVid = function (p) {
    try {
      var d = api(p, 'getVideoData') && p.getVideoData();
      if (d && d.video_id) return String(d.video_id);
    } catch (e) { /* ignore */ }
    return urlVid();
  };
  var playability = function (p, vid) {
    try {
      var r = null;
      try { r = api(p, 'getPlayerResponse') ? p.getPlayerResponse() : null; } catch (e) { r = null; }
      if (!r || !r.playabilityStatus) r = W.ytInitialPlayerResponse || null;
      if (!r || !r.playabilityStatus) return null;
      var rid = r.videoDetails && r.videoDetails.videoId;
      if (rid && vid && rid !== vid) return null;
      var ps = r.playabilityStatus;
      var reason = ps.reason || '';
      if (!reason && ps.errorScreen) reason = (JSON.stringify(ps.errorScreen).match(/"(?:simpleText|text)":"([^"]{4,160})"/) || [])[1] || '';
      return { status: String(ps.status || ''), reason: String(reason).slice(0, 200) };
    } catch (e) {
      return null;
    }
  };
  var errText = function () {
    var e = D.querySelector('.ytp-error');
    if (!e) return '';
    try {
      var cs = W.getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') return '';
    } catch (x) { /* ignore */ }
    var r = e.querySelector('.ytp-error-content-wrap-reason') || e;
    return String(r.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  };
  var setMuted = function (p, v, m) {
    if (S.muted === m && (!api(p, 'isMuted') || p.isMuted() === m)) return;
    S.muted = m;
    try {
      if (api(p, 'mute') && api(p, 'unMute')) {
        if (m) p.mute();
        else p.unMute();
      } else if (v) v.muted = m;
    } catch (e) { /* ignore */ }
  };
  var apply = function (p, v) {
    var ad = isAd(p);
    setMuted(p, v, ad || S.vol <= 0.001 || S.want !== 'play');
    var want = Math.round(S.vol * 100);
    try {
      if (api(p, 'setVolume')) {
        if (S.volSet !== want || (api(p, 'getVolume') && Math.abs(p.getVolume() - want) > 1)) {
          p.setVolume(want);
          S.volSet = want;
        }
      } else if (v && Math.abs(v.volume - S.vol) > 0.005) v.volume = S.vol;
    } catch (e) { /* ignore */ }
    if (v && !ad) {
      try {
        if (v.preservesPitch !== S.pitch) v.preservesPitch = S.pitch;
        if (Math.abs(v.playbackRate - S.rate) > 0.001) v.playbackRate = S.rate;
      } catch (e) { /* ignore */ }
    }
  };
  var hook = function (v) {
    if (!v || v.__yrm) return;
    v.__yrm = true;
    // Свой автозапуск YouTube не должен прозвучать раньше времени: громкость — сразу при запуске.
    v.addEventListener('play', function () { apply(player(), v); });
  };
  var skipAd = function () {
    var b = D.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-slot button, .videoAdUiSkipButton');
    if (b && b.offsetParent !== null) {
      try { b.click(); } catch (e) { /* ignore */ }
    }
  };
  // «Видео приостановлено. Продолжить просмотр?» — продолжаем сами.
  var stillWatching = function () {
    var b = D.querySelector('yt-confirm-dialog-renderer #confirm-button button, yt-confirm-dialog-renderer #confirm-button, ytm-confirm-dialog-renderer button');
    if (b && b.offsetParent !== null) {
      try { b.click(); } catch (e) { /* ignore */ }
    }
  };
  var state = function (p, v) {
    if (api(p, 'getPlayerState')) {
      try { return Number(p.getPlayerState()); } catch (e) { /* ignore */ }
    }
    if (!v) return -1;
    if (v.ended) return 0;
    if (v.paused) return 2;
    return v.readyState < 3 ? 3 : 1;
  };

  return {
    tick: function (a) {
      a = a || {};
      S.vol = Math.max(0, Math.min(1, Number(a.vol) || 0));
      S.rate = Math.max(0.25, Math.min(4, Number(a.rate) || 1));
      S.pitch = a.pitch !== false;
      S.want = String(a.want || '');
      S.vid = String(a.vid || '');
      var p = player();
      var v = video();
      hook(v);
      var vid = pageVid(p);
      var ad = isAd(p);
      var wrong = !!(S.vid && vid && vid !== S.vid);
      if (wrong) S.want = 'pause';
      apply(p, v);
      var st = state(p, v);
      if (ad) skipAd();
      if (p || v) {
        try {
          if (!ad && !wrong && a.seekId && a.seekId !== S.seekId && v && v.readyState >= 1) {
            S.seekId = a.seekId;
            var t = Math.max(0, Number(a.seek) || 0);
            if (api(p, 'seekTo')) p.seekTo(t, true);
            else v.currentTime = t;
          }
          if (S.want === 'play' && st !== 1 && st !== 3 && st !== 0) {
            stillWatching();
            if (api(p, 'playVideo')) p.playVideo();
            else if (v) {
              var pr = v.play();
              if (pr && pr.catch) pr.catch(function () {});
            }
          } else if (S.want !== 'play' && (st === 1 || st === 3)) {
            if (api(p, 'pauseVideo')) p.pauseVideo();
            else if (v) v.pause();
          }
        } catch (e) { /* ignore */ }
      }
      var t0 = 0;
      var d0 = 0;
      try {
        t0 = !ad && api(p, 'getCurrentTime') ? Number(p.getCurrentTime()) : v ? v.currentTime : 0;
        d0 = !ad && api(p, 'getDuration') ? Number(p.getDuration()) : v ? v.duration : 0;
      } catch (e) { /* ignore */ }
      return JSON.stringify({
        href: location.href,
        vid: vid,
        ps: playability(p, vid),
        has: !!v,
        st: state(p, v),
        t: ad ? 0 : Number(t0) || 0,
        d: ad ? 0 : (isFinite(d0) ? Number(d0) || 0 : 0),
        paused: v ? v.paused : true,
        ended: v ? v.ended : false,
        rs: v ? v.readyState : 0,
        ad: ad,
        err: errText(),
        seekId: S.seekId,
      });
    },
  };
}

/** Окно проверки: только читает состояние страницы (ничего не трогает). */
function yrmProbe() {
  var D = document;
  var p = D.getElementById('movie_player') || D.querySelector('.html5-video-player');
  var v = (p && p.querySelector('video')) || D.querySelector('video');
  var vid = '';
  try { vid = new URL(location.href).searchParams.get('v') || ''; } catch (e) { vid = ''; }
  var ps = null;
  try {
    var r = (p && typeof p.getPlayerResponse === 'function' && p.getPlayerResponse()) || window.ytInitialPlayerResponse || null;
    if (r && r.playabilityStatus && (!vid || !r.videoDetails || r.videoDetails.videoId === vid)) {
      ps = { status: String(r.playabilityStatus.status || ''), reason: String(r.playabilityStatus.reason || '').slice(0, 200) };
    }
  } catch (e) { ps = null; }
  var err = '';
  var e = D.querySelector('.ytp-error');
  if (e && e.offsetParent !== null) err = String(e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return JSON.stringify({
    href: location.href,
    vid: vid,
    ps: ps,
    has: !!v,
    t: v ? v.currentTime : 0,
    paused: v ? v.paused : true,
    ad: !!(p && p.classList && p.classList.contains('ad-showing')),
    err: err,
  });
}
/* eslint-enable no-var, prefer-arrow-callback, func-names */

const AGENT_SRC = String(yrmAgent);
const PROBE_JS = `(${String(yrmProbe)})()`;

const parseState = (raw) => {
  let x = raw;
  for (let i = 0; i < 2 && typeof x === 'string'; i++) {
    try {
      x = JSON.parse(x);
    } catch {
      return null;
    }
  }
  return x && typeof x === 'object' ? x : null;
};

/**
 * Проверка в окне пройдена? Ролик открылся и играет (или YouTube больше ничего не просит).
 * @returns {'ok'|'wait'|string} 'ok' — проверка пройдена, 'wait' — ещё нет.
 */
function probeVerdict(st, { since = 0, now = Date.now() } = {}) {
  if (!st) return 'wait';
  if (checkPage(st.href)) return 'wait';
  if (!/youtube\.com|\/yt\/watch/i.test(String(st.href || ''))) return 'wait';
  const ps = st.ps;
  if (ps && ps.status && ps.status !== 'OK') return 'wait';
  if (st.err && BOT_TEXT.test(st.err)) return 'wait';
  if (!st.has) return 'wait';
  if (st.ad || st.t > 0.2) return 'ok';
  // Ролик открылся, но не запустился сам (бывает без звука/автозапуска) — достаточно статуса OK.
  if (ps && ps.status === 'OK' && since && now - since > 3000) return 'ok';
  return 'wait';
}

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

class YtWebEngine {
  /**
   * @param {object} o
   * @param {{open(url: string): Promise<any>, exec(js: string): Promise<any>, mute?(on: boolean): any}} o.host
   * @param {(type: string, data: object) => void} o.emit события: loading, ready, update, ended, error
   * @param {(id: string, at: number) => string} o.watchUrl адрес страницы ролика
   */
  constructor({ host, emit, log, watchUrl, pollMs = 300, idlePollMs = 1000, readyTimeoutMs = 30000 }) {
    this.host = host;
    this.emit = emit || (() => {});
    this.log = log || { info() {}, warn() {} };
    this.watchUrl = watchUrl;
    this.pollMs = pollMs;
    this.idlePollMs = idlePollMs;
    this.readyTimeoutMs = readyTimeoutMs;
    this.vid = '';
    this.pageVid = '';
    this.blank = true;
    this.want = 'pause';
    this.vol = 1;
    this.rate = 1;
    this.pitch = true;
    this.seek = null;
    this.seekId = 0;
    this.ready = false;
    this.playable = false;
    this.endedSent = false;
    this.waiters = [];
    this.timer = 0;
    this.busy = false;
    this.again = false;
    this.last = null;
    this.muted = null;
    this.openSeq = 0;
    this.openedAt = 0;
    this.errSeen = '';
    this.lastT = 0;
    this.lastUse = Date.now();
  }

  async command(cmd, args) {
    const a = Array.isArray(args) ? args : [];
    this.lastUse = Date.now();
    switch (cmd) {
      case 'load':
        return this.load(String(a[0] || ''), Number(a[1]) || 0, !!a[2]);
      case 'play':
        this.want = 'play';
        if (this._needsPage()) this._open(this.vid, this.lastT).catch(() => {});
        else this._kick();
        return true;
      case 'pause':
        this.want = 'pause';
        this._mute();
        this._kick();
        return true;
      case 'seek': {
        const t = Math.max(0, Number(a[0]) || 0);
        this.lastT = t;
        if (this._needsPage()) {
          this._open(this.vid, t).catch(() => {});
        } else {
          this.seek = t;
          this.seekId += 1;
          this.endedSent = false;
          this._kick();
        }
        return true;
      }
      case 'volume':
        this.vol = clamp(Number(a[0]) || 0, 0, 1);
        this._mute();
        this._kick();
        return true;
      case 'rate':
        this.rate = clamp(Number(a[0]) || 1, 0.25, 4);
        this.pitch = a[1] !== false;
        this._kick();
        return true;
      case 'stop':
        this.stop();
        return true;
      default:
        throw new YtError(`Неизвестная команда: ${cmd}`, 'bad-cmd');
    }
  }

  /** Открыть ролик (или оставить уже открытый). Ответ — когда понятно, играет ли он. */
  async load(id, at = 0, autoplay = false) {
    if (!VIDEO_ID.test(id)) throw new YtError('Неверный адрес ролика YouTube', 'bad-link');
    this.vid = id;
    this.want = autoplay ? 'play' : 'pause';
    if (!this.blank && this.pageVid === id && this.playable && !this.endedSent) {
      if (at > 0) {
        this.seek = at;
        this.seekId += 1;
      }
      this._mute();
      this._kick();
      return { ok: true, reused: true };
    }
    return this._open(id, at);
  }

  stop() {
    this.want = 'pause';
    this.vid = '';
    this._settle(null, { ok: false, stale: true });
    this._blank();
  }

  /** Окно-«хозяин» пропало (процесс страницы упал или окно закрыли). */
  gone(reason) {
    const vid = this.pageVid || this.vid;
    this.blank = true;
    this.pageVid = '';
    this.ready = false;
    this.playable = false;
    clearTimeout(this.timer);
    const e = new YtError('Плеер YouTube перезапускается', 'engine-gone');
    this._settle(e);
    if (vid) this.emit('error', { vid, code: e.code, message: e.message, reason: String(reason || '') });
  }

  idleFor() {
    return this.blank && !this.waiters.length ? Date.now() - this.lastUse : 0;
  }

  _needsPage() {
    return !!this.vid && (this.blank || this.pageVid !== this.vid);
  }

  _open(id, at) {
    const seq = ++this.openSeq;
    this._settle(null, { ok: false, stale: true });
    this.pageVid = id;
    this.blank = false;
    this.ready = false;
    this.playable = false;
    this.endedSent = false;
    this.last = null;
    this.errSeen = '';
    this.seek = at > 1 ? at : null;
    this.seekId += 1;
    this.lastT = at || 0;
    this.openedAt = Date.now();
    this.muted = null;
    this._mute();
    this.emit('loading', { vid: id });
    const wait = new Promise((resolve, reject) => {
      const w = { seq, resolve, reject, timer: 0 };
      w.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((x) => x !== w);
        const e = new YtError('YouTube долго не открывает ролик — проверьте соединение', 'yt-timeout');
        reject(e);
        if (this.pageVid === id && !this.playable) this.emit('error', { vid: id, code: e.code, message: e.message });
      }, this.readyTimeoutMs);
      this.waiters.push(w);
    });
    Promise.resolve()
      .then(() => this.host.open(this.watchUrl(id, at)))
      .catch((e) => {
        if (seq === this.openSeq) this._fail(new YtError(`Страница YouTube не открылась: ${(e && e.message) || e}`, 'yt-unplayable'));
      });
    this._schedule(200);
    return wait;
  }

  _settle(err, value) {
    const list = this.waiters;
    this.waiters = [];
    for (const w of list) {
      clearTimeout(w.timer);
      if (err) w.reject(err);
      else w.resolve(value);
    }
  }

  _blank() {
    clearTimeout(this.timer);
    const wasOpen = !this.blank;
    this.blank = true;
    this.pageVid = '';
    this.ready = false;
    this.playable = false;
    this.last = null;
    if (wasOpen) Promise.resolve().then(() => this.host.open('about:blank')).catch(() => {});
  }

  _mute(force) {
    if (!this.host.mute) return;
    const st = this.last;
    const m = !!(force || this.vol <= 0.001 || !this.ready || this.want !== 'play' || (st && st.ad));
    if (m === this.muted) return;
    this.muted = m;
    try {
      const r = this.host.mute(m);
      if (r && r.catch) r.catch(() => {});
    } catch {
      /* ignore */
    }
  }

  _schedule(ms) {
    clearTimeout(this.timer);
    if (this.blank || !this.pageVid) return;
    this.timer = setTimeout(() => this._tick(), ms);
  }

  _kick() {
    if (this.busy) this.again = true;
    else this._schedule(0);
  }

  async _exec() {
    const want = this.pageVid === this.vid ? this.want : 'pause';
    const args = JSON.stringify({ vid: this.pageVid, want, vol: this.vol, rate: this.rate, pitch: this.pitch, seek: this.seek, seekId: this.seek != null ? this.seekId : 0 });
    let raw = await this.host.exec(`window.__yrmAgent?window.__yrmAgent.tick(${args}):"NOAGENT"`);
    if (parseState(raw) === null && /NOAGENT/.test(String(raw))) {
      raw = await this.host.exec(`(window.__yrmAgent=(${AGENT_SRC})()).tick(${args})`);
    }
    return parseState(raw);
  }

  async _tick() {
    if (this.busy) {
      this.again = true;
      return;
    }
    if (this.blank || !this.pageVid) return;
    this.busy = true;
    const seq = this.openSeq;
    let st = null;
    try {
      st = await this._exec();
    } catch {
      st = null;
    }
    this.busy = false;
    if (seq !== this.openSeq || this.blank) {
      if (!this.blank) this._schedule(0);
      return;
    }
    if (st) this._onState(st);
    if (this.blank) return;
    const again = this.again;
    this.again = false;
    this._schedule(again ? 0 : this.ready && this.want !== 'play' ? this.idlePollMs : this.pollMs);
  }

  _fail(e) {
    const vid = this.pageVid;
    this._settle(e);
    this.emit('error', { vid, code: e.code, message: e.message, where: e.where || '' });
    this._blank();
  }

  _ended(why) {
    if (this.endedSent) return;
    this.endedSent = true;
    const vid = this.pageVid;
    this.want = 'pause';
    this.emit('ended', { vid, why: why || '' });
    this._blank();
  }

  _onState(st) {
    const vid = this.pageVid;
    const where = checkPage(st.href);
    if (where) {
      this._fail(new YtError(CHECK_TEXT[where] || CHECK_TEXT.signin, NEED_CHECK, where));
      return;
    }
    if (!st.vid || st.vid !== vid) {
      // Старая страница ещё не сменилась — ждём. Ролик уже играл, а страница перешла к другому — он закончился.
      if (this.ready && st.vid && /youtube\.com|\/yt\/watch/i.test(String(st.href || ''))) this._ended('autonav');
      return;
    }
    const ps = st.ps;
    if (ps && ps.status && ps.status !== 'OK') {
      if (/LOGIN_REQUIRED|AGE_VERIFICATION_REQUIRED|AGE_CHECK_REQUIRED|CONTENT_CHECK_REQUIRED/.test(ps.status)) {
        const age = /age|возраст/i.test(ps.reason || '') && !BOT_TEXT.test(ps.reason || '');
        this._fail(new YtError(age ? CHECK_TEXT.age : CHECK_TEXT.signin, NEED_CHECK, age ? 'age' : 'signin'));
      } else {
        this._fail(new YtError(`YouTube не даёт включить ролик: ${ps.reason || ps.status}`, 'yt-unplayable'));
      }
      return;
    }
    if (st.err) {
      if (this.errSeen === st.err) {
        if (BOT_TEXT.test(st.err)) this._fail(new YtError(CHECK_TEXT.signin, NEED_CHECK, 'signin'));
        else this._fail(new YtError(`YouTube не даёт включить ролик: ${st.err}`, 'yt-unplayable'));
        return;
      }
      this.errSeen = st.err;
    } else {
      this.errSeen = '';
    }
    this.last = st;
    if (!this.playable && ((ps && ps.status === 'OK' && (st.has || st.ad)) || (st.has && (st.rs >= 1 || st.ad)))) {
      this.playable = true;
      this._settle(null, { ok: true });
    }
    if (this.seek != null && st.seekId === this.seekId) this.seek = null;
    if (!st.ad && st.has && st.rs >= 1 && st.d > 0 && !this.ready) {
      this.ready = true;
      this.emit('ready', { vid, d: st.d });
    }
    this._mute();
    if (vid !== this.vid) return;
    if (this.ready && !st.ad && (st.ended || st.st === 0 || (st.d > 0 && st.t >= st.d - 0.3 && st.paused && this.want === 'play'))) {
      this._ended('end');
      return;
    }
    if (!st.ad && st.t > 0) this.lastT = st.t;
    // Пока ролик не пошёл (реклама, загрузка, YouTube ещё не запустил плеер) — «загружается».
    const playing = this.want === 'play';
    const buffering = playing && (!!st.ad || !this.ready || st.st === 3 || !!st.paused || st.rs < 3);
    this.emit('update', {
      vid,
      t: st.ad ? this.lastT : st.t,
      d: st.d,
      paused: !playing,
      buffering,
      ad: !!st.ad,
      ready: this.ready,
    });
  }
}

module.exports = { YtWebEngine, YtError, NEED_CHECK, CHECK_TEXT, checkPage, probeVerdict, parseState, AGENT_SRC, PROBE_JS, BOT_TEXT };
