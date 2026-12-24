'use strict';

/*
 * YouTube, когда он просит подтвердить, что вы не бот (src/main/youtube.js, src/main/yt-web.js).
 *  - Сначала звук берётся напрямую (как обычно). Если YouTube отказал — ролик играет его собственный
 *    плеер на скрытой странице; player.js работает с ним как с обычным <audio> (YouTubeMedia).
 *  - Если и странице нужна проверка (капча, согласие на cookie, вход в аккаунт), приложение
 *    предлагает её пройти: открывается окно YouTube, а после проверки трек продолжается.
 */
(function () {
  const V = window.V;
  const { ui } = V;
  const { h } = ui;
  const yt = window.yrm && window.yrm.youtube;

  const WEB_MS = 30 * 60 * 1000; // столько играем через страницу, прежде чем снова попробовать напрямую
  const DECLINE_MS = 10 * 60 * 1000; // после «Пропустить» не спрашиваем снова столько времени
  const state = { available: !!yt, web: false, webSince: 0, declinedAt: 0, checks: 0, passed: 0, prompts: 0 };

  const unwrap = (r) => {
    if (r && r.ok) return r.data;
    const e = new Error((r && r.error && r.error.message) || 'YouTube недоступен');
    e.code = (r && r.error && r.error.code) || 'youtube-error';
    throw e;
  };
  const call = (name, ...args) => {
    if (!yt) return Promise.reject(Object.assign(new Error('YouTube недоступен'), { code: 'no-youtube' }));
    return yt.cmd(name, ...args).then(unwrap);
  };
  const cmd = (name, ...args) => call(name, ...args).catch((e) => {
    console.warn('youtube', name, e && e.message);
    return false;
  });

  // ---------- «Аудиоэлемент» скрытой страницы ----------

  class YouTubeMedia extends EventTarget {
    constructor() {
      super();
      this._src = '';
      this._vid = '';
      this._paused = true;
      this._buffering = false;
      this._pos = 0;
      this._at = 0;
      this._dur = NaN;
      this._vol = 1;
      this._volSent = false;
      this._rate = 1;
      this._ended = false;
      this._ready = false;
      this._ad = false;
      this._cmdAt = 0;
      this._playingSent = false;
      this._tick = 0;
      this._watch = 0;
      this.preload = 'auto';
      this.crossOrigin = null;
      this.readyState = 0;
      this.error = null;
      this.preservesPitch = true;
      this.defaultPlaybackRate = 1;
      /** player.js передаёт сюда скорость (эффекты «Замедлить», «Nightcore»). */
      this.supportsRate = true;
      if (yt) yt.onEvent((ev) => this._onEvent(ev));
    }

    get src() {
      return this._src;
    }
    set src(v) {
      this._open(String(v || ''));
    }
    get currentSrc() {
      return this._src;
    }
    getAttribute(n) {
      return n === 'src' ? this._src || null : null;
    }
    setAttribute(n, v) {
      if (n === 'src') this.src = v;
    }
    removeAttribute(n) {
      if (n === 'src') this._close();
    }
    load() {}
    canPlayType() {
      return '';
    }
    /** Сейчас показывается реклама YouTube (звук заглушён). */
    get ad() {
      return this._ad;
    }
    get videoId() {
      return this._vid;
    }

    get paused() {
      return this._paused;
    }
    get ended() {
      return this._ended;
    }
    get duration() {
      return this._dur;
    }
    get currentTime() {
      let t = this._pos;
      if (!this._paused && !this._buffering && this._at) t += ((performance.now() - this._at) / 1000) * this._rate;
      return Number.isFinite(this._dur) ? Math.min(t, this._dur) : t;
    }
    set currentTime(v) {
      const t = Math.max(0, Number(v) || 0);
      this._pos = t;
      this._at = performance.now();
      this._ended = false;
      this._cmdAt = Date.now();
      if (this._vid) cmd('seek', t);
      this._fire('seeking');
      this._fire('timeupdate');
      this._fire('seeked');
    }
    get volume() {
      return this._vol;
    }
    set volume(v) {
      const x = Math.max(0, Math.min(1, Number(v) || 0));
      if (Math.abs(x - this._vol) < 0.001 && this._volSent) return;
      this._vol = x;
      this._volSent = true;
      cmd('volume', x);
    }
    get playbackRate() {
      return this._rate;
    }
    set playbackRate(r) {
      const x = Math.max(0.25, Math.min(4, Number(r) || 1));
      this._pos = this.currentTime;
      this._at = performance.now();
      this._rate = x;
      if (this._vid) cmd('rate', x, this.preservesPitch !== false);
    }

    play() {
      if (!this._vid) return Promise.reject(new DOMException('Нет трека', 'NotSupportedError'));
      if (this._ended) {
        this._ended = false;
        this._pos = 0;
        cmd('seek', 0);
      }
      this._cmdAt = Date.now();
      cmd('play');
      this._setPaused(false);
      this._arm(this._ready ? 30000 : 50000);
      return Promise.resolve();
    }
    pause() {
      if (!this._vid) return;
      this._cmdAt = Date.now();
      this._pos = this.currentTime;
      this._at = performance.now();
      cmd('pause');
      this._setPaused(true);
      clearTimeout(this._watch);
    }

    _fire(type) {
      this.dispatchEvent(new Event(type));
    }
    _setPaused(p) {
      if (this._paused === p) return;
      this._paused = p;
      this._fire(p ? 'pause' : 'play');
      clearInterval(this._tick);
      if (!p) this._tick = setInterval(() => this._fire('timeupdate'), 250);
      else this._playingSent = false;
    }
    /** Сторож: ролик так и не заиграл (реклама не в счёт — пока она идёт, ждём). */
    _arm(ms) {
      clearTimeout(this._watch);
      const vid = this._vid;
      this._watch = setTimeout(() => {
        if (this._vid !== vid || this._paused || this._playingSent) return;
        if (this._ad) this._arm(15000);
        else this._fail('yt-timeout', 'YouTube долго не запускает ролик — проверьте соединение');
      }, ms);
    }

    _open(src) {
      this._reset(true);
      const m = src.match(/^yt:([A-Za-z0-9_-]{11})(?:\?d=(\d+))?/);
      if (!m) return;
      this._src = src;
      this._vid = m[1];
      const d = Number(m[2]) || 0;
      this._dur = d ? d / 1000 : NaN;
      this.error = null;
      this._volSent = false;
      this.volume = this._vol;
      if (this._rate !== 1) cmd('rate', this._rate, this.preservesPitch !== false);
      // Страницу обычно уже открыл ensure() — тогда команда ничего не перезагружает.
      call('load', this._vid, 0, false).catch((e) => {
        if (this._vid === m[1]) this._fail((e && e.code) || 'yt-unplayable', e && e.message);
      });
    }
    _reset(quiet) {
      clearInterval(this._tick);
      clearTimeout(this._watch);
      this._src = '';
      this._vid = '';
      this._ready = false;
      this._ended = false;
      this._ad = false;
      this._pos = 0;
      this._at = 0;
      this._buffering = false;
      this._playingSent = false;
      this.readyState = 0;
      if (!this._paused) {
        this._paused = true;
        if (!quiet) this._fire('pause');
      }
    }
    _close() {
      if (this._vid) cmd('stop');
      this._reset(false);
    }
    _fail(code, message) {
      if (!this._vid) return;
      this.error = { code: code === 'yt-need-check' ? 4 : 2, message: message || code, ytCode: code };
      clearInterval(this._tick);
      clearTimeout(this._watch);
      this._paused = true;
      this._playingSent = false;
      this._fire('error');
    }

    _onEvent(ev) {
      if (!ev) return;
      const d = ev.data || {};
      if (!this._vid) return;
      if (d.vid !== this._vid) {
        // Скрытая страница переключилась на другой ролик (следующий трек) — этот больше не звучит.
        if (ev.type === 'loading') {
          this._pos = this.currentTime;
          this._at = 0;
          this._buffering = true;
        }
        return;
      }
      if (ev.type === 'loading') {
        this._ready = false;
        if (!this._buffering) {
          this._buffering = true;
          if (!this._paused) this._fire('waiting');
        }
        return;
      }
      if (ev.type === 'error') {
        this._fail(d.code || 'yt-unplayable', d.message);
        return;
      }
      if (ev.type === 'ended') {
        if (this._ended) return;
        this._ended = true;
        if (Number.isFinite(this._dur)) this._pos = this._dur;
        clearInterval(this._tick);
        clearTimeout(this._watch);
        this._paused = true;
        this._playingSent = false;
        this._fire('timeupdate');
        this._fire('pause');
        this._fire('ended');
        return;
      }
      if (ev.type === 'ready') {
        if (d.d > 0) this._dur = d.d;
        if (this._ready) return;
        this._ready = true;
        this.readyState = 4;
        this._fire('loadedmetadata');
        this._fire('durationchange');
        this._fire('canplay');
        return;
      }
      if (ev.type !== 'update') return;
      const ad = !!d.ad;
      if (ad !== this._ad) {
        this._ad = ad;
        this._fire('ytad');
      }
      const dur = Number(d.d) || 0;
      if (dur > 0 && Math.abs(dur - (this._dur || 0)) > 0.5) {
        this._dur = dur;
        this._fire('durationchange');
      }
      const pos = Number(d.t) || 0;
      const recent = Date.now() - this._cmdAt < 1500;
      if (!ad && (!recent || Math.abs(pos - this.currentTime) < 3)) {
        this._pos = pos;
        this._at = performance.now();
      }
      const buffering = !!d.buffering;
      if (buffering !== this._buffering) {
        this._buffering = buffering;
        if (buffering && !this._paused) this._fire('waiting');
        if (!buffering) this._at = performance.now();
      }
      if (!this._paused && !buffering && !d.paused && !this._playingSent) {
        this._playingSent = true;
        clearTimeout(this._watch);
        this._fire('playing');
      }
      this._fire('timeupdate');
    }
  }

  const media = yt ? new YouTubeMedia() : null;
  if (media) {
    let adToastAt = 0;
    media.addEventListener('ytad', () => {
      if (!media.ad || Date.now() - adToastAt < 120000) return;
      adToastAt = Date.now();
      ui.toast('YouTube показывает рекламу — звук трека вернётся сразу после неё', 'info', 5000);
    });
  }

  // ---------- Проверка «Я не робот» ----------

  /** Ошибка «YouTube просит проверку» для плеера (тост и следующий трек). */
  function checkError(after) {
    const e = new Error(after
      ? 'YouTube всё ещё просит подтвердить, что вы не бот. Войдите в аккаунт Google в окне проверки или выберите другую площадку'
      : 'YouTube просит подтвердить, что вы не бот — трек пропущен');
    e.code = 'yt-bot-check';
    return e;
  }

  let promptOpen = null;
  function prompt(message, alive) {
    if (promptOpen) return promptOpen;
    state.prompts += 1;
    promptOpen = new Promise((resolve) => {
      let go = false;
      const m = ui.modal({
        title: 'Проверка YouTube',
        cls: 'yt-check-modal',
        width: 480,
        body: h('div', { class: 'yt-check' },
          h('p', { class: 'modal-text' }, `${message || 'YouTube просит подтвердить, что вы не бот'}.`),
          h('p', { class: 'modal-text muted' }, 'Так бывает с VPN и общими IP-адресами. Откроется окно YouTube: пройдите проверку или войдите в аккаунт Google. Когда ролик заиграет, окно закроется само, а трек продолжится здесь.')),
        actions: [
          { label: 'Пропустить трек' },
          { label: 'Пройти проверку', primary: true, onClick: () => { go = true; } },
        ],
        onClose: () => {
          clearInterval(watch);
          promptOpen = null;
          resolve(go);
        },
      });
      // Трек сменили, пока окно открыто, — вопрос больше не актуален.
      const watch = setInterval(() => {
        if (alive && !alive()) m.close();
      }, 400);
    });
    return promptOpen;
  }

  async function verify(videoId) {
    if (!yt) throw new Error('Проверка YouTube доступна в приложении');
    state.checks += 1;
    const r = unwrap(await yt.verify(String(videoId || '')));
    if (r && r.passed) {
      state.passed += 1;
      state.declinedAt = 0;
    }
    return r || { passed: false };
  }

  /**
   * Открыть ролик на скрытой странице. Если YouTube просит проверку — предложить её пройти.
   * @returns {Promise<boolean>} false — трек уже сменили (ответ не нужен)
   */
  async function ensure(id, alive = () => true) {
    try {
      await call('load', id, 0, false);
      return true;
    } catch (e) {
      if (!e || e.code !== 'yt-need-check') throw e;
      if (!alive()) return false;
      if (Date.now() - state.declinedAt < DECLINE_MS) throw checkError(false);
      const go = await prompt(e.message, alive);
      if (!alive()) return false;
      if (!go) {
        state.declinedAt = Date.now();
        throw checkError(false);
      }
      await verify(id);
      if (!alive()) return false;
      try {
        await call('load', id, 0, false);
        return true;
      } catch (e2) {
        if (e2 && e2.code === 'yt-need-check') {
          state.declinedAt = Date.now();
          throw checkError(true);
        }
        throw e2;
      }
    }
  }

  /** YouTube не отдал звук напрямую из-за проверки на бота (или слишком частых запросов). */
  const isBotError = (e) => !!e && (e.code === 'yt-bot-check' || (e.code === 'rate-limit' && /YouTube/.test(String(e.message || ''))));

  V.youtube = {
    state,
    media,
    available: () => !!yt,
    /** Играть через страницу ролика (напрямую YouTube недавно отказал). */
    useWeb: () => !!yt && state.web && Date.now() - state.webSince < WEB_MS,
    markWeb() {
      if (!state.web || Date.now() - state.webSince >= WEB_MS) console.info('youtube: звук через страницу ролика');
      state.web = true;
      state.webSince = Date.now();
    },
    isBotError,
    ensure,
    verify,
    prompt,
    status: async () => (yt ? unwrap(await yt.status()) : { signedIn: false, cookies: false }),
    logout: async () => (yt ? unwrap(await yt.logout()) : null),
    /** «Адрес» ролика для плеера: yt:ID?d=длительность. */
    srcFor: (id, durationMs) => `yt:${id}${durationMs ? `?d=${Math.round(durationMs)}` : ''}`,
    /** Описание потока для плеера (значок «YouTube» и подсказка). */
    streamInfo: (m) => ({
      url: `yt:${m.id}${m.duration ? `?d=${Math.round(m.duration)}` : ''}`,
      engine: media,
      codec: 'YouTube',
      bitrate: null,
      preview: false,
      lossless: false,
      ext: true,
      extSource: 'youtube',
      extVia: 'youtube',
      extIcon: 'youtube',
      extWeb: true,
      label: 'YouTube',
      title: 'Звук из плеера YouTube на скрытой странице: YouTube попросил подтвердить, что вы не бот (эквалайзер и эффекты к нему не применяются)',
    }),
  };
})();
