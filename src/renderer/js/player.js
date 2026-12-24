'use strict';

/* Движок воспроизведения: очередь, перемешивание, повтор, «Моя волна»/радио,
   эквалайзер (Web Audio), таймер сна, медиаклавиши и статистика прослушиваний. */
(function () {
  const V = window.V;
  const { bus, settings, lib } = V;
  const ui = V.ui;

  const WAVE = 'user:onyourwave';
  const EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const EQ_PRESETS = {
    flat: { label: 'Ровный', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    bass: { label: 'Больше баса', gains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
    vshape: { label: 'Бас и высокие', gains: [5, 4, 2, 0, -2, -2, 0, 2, 4, 5] },
    vocal: { label: 'Вокал', gains: [-2, -2, -1, 1, 3, 3, 2, 1, 0, -1] },
    rock: { label: 'Рок', gains: [4, 3, 2, 0, -1, -1, 1, 2, 3, 4] },
    electronic: { label: 'Электроника', gains: [5, 4, 1, 0, -2, 1, 0, 1, 4, 5] },
    classical: { label: 'Классика', gains: [3, 2, 1, 0, 0, 0, -1, -1, 1, 2] },
    acoustic: { label: 'Акустика', gains: [3, 2, 1, 1, 2, 2, 3, 2, 2, 1] },
    lessBass: { label: 'Меньше баса', gains: [-5, -4, -3, -1, 0, 0, 0, 0, 0, 0] },
  };

  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, Number.isFinite(+v) ? +v : a));
  const numIn = (v, d, a, b) => (Number.isFinite(Number(v)) ? clamp(Number(v), a, b) : d);

  /*
   * «Закастомить звук» (окно — sound.js):
   *  - Slowed / Nightcore — скорость; по умолчанию тон меняется вместе со скоростью (pitch: true);
   *    у Slowed ещё реверберация (Slowed + Reverb). Одновременно включён только один из двух.
   *  - 8D — звук ходит между ушами: плавно (sweep) или перескакивает на сильных долях (beat).
   *  - Bass boost — подъём низов полкой ~90 Гц; с ним включается ограничитель от перегруза.
   */
  const FX_DEFAULT = {
    slowed: { on: false, rate: 0.8, pitch: true, reverb: 35 },
    nightcore: { on: false, rate: 1.25, pitch: true },
    e8d: { on: false, mode: 'sweep', speed: 8, width: 90 },
    bass: { on: false, gain: 8 },
  };
  function normFx(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const o = (k) => ({ ...FX_DEFAULT[k], ...(r[k] && typeof r[k] === 'object' ? r[k] : {}) });
    const s = o('slowed');
    const n = o('nightcore');
    const e = o('e8d');
    const b = o('bass');
    return {
      slowed: { on: !!s.on, rate: Math.round(numIn(s.rate, 0.8, 0.5, 0.95) * 100) / 100, pitch: s.pitch !== false, reverb: Math.round(numIn(s.reverb, 35, 0, 100)) },
      nightcore: { on: !!n.on && !s.on, rate: Math.round(numIn(n.rate, 1.25, 1.05, 1.5) * 100) / 100, pitch: n.pitch !== false },
      e8d: { on: !!e.on, mode: e.mode === 'beat' ? 'beat' : 'sweep', speed: Math.round(numIn(e.speed, 8, 2, 30)), width: Math.round(numIn(e.width, 90, 20, 100)) },
      bass: { on: !!b.on, gain: Math.round(numIn(b.gain, 8, 1, 15)) },
    };
  }
  /*
   * «Реверб на стыках» (Настройки → Воспроизведение): концовка трека растворяется в реверберации,
   * а следующий трек вступает на её хвосте; при паузе и ручном переключении («вперёд»/«назад»)
   * звук тоже уходит в хвост, а не обрывается.
   * depth — глубина реверба в % (по умолчанию 10), size — длина хвоста в секундах.
   */
  const TAILS_DEFAULT = { on: false, depth: 10, size: 3 };
  function normTails(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
      on: !!r.on,
      depth: Math.round(numIn(r.depth, TAILS_DEFAULT.depth, 0, 100)),
      size: Math.round(numIn(r.size, TAILS_DEFAULT.size, 1, 6) * 2) / 2,
    };
  }
  /** Ключ трека для «Громкости трека»: у треков с других платформ — площадка и id. */
  const gainKey = (t) => (!t ? '' : t.external ? `ext:${t.external.source}:${t.external.id}` : String(t.id));

  /*
   * «Смешивание треков» (бета, Настройки → Бета-функции): за несколько секунд до конца трека
   * следующий уже подгружается во второй аудиоэлемент, и на стыке математика берёт своё:
   * громкость текущего линейно уходит в ноль за overlap секунд, громкость следующего —
   * линейно вырастает до полной. Оба сигнала проходят один и тот же эквалайзер.
   */
  const MIX_DEFAULT = { on: false, overlap: 6 };
  function normMix(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
      on: !!r.on,
      overlap: Math.round(numIn(r.overlap, MIX_DEFAULT.overlap, 0, 12)),
    };
  }
  /** Импульс для реверберации: затухающий стереошум, чуть приглушённый по верхам. */
  function impulse(ctx, seconds = 2.8, decay = 2.4) {
    const rate = ctx.sampleRate;
    const len = Math.max(1, Math.floor(rate * seconds));
    const pre = Math.floor(rate * 0.02);
    const buf = ctx.createBuffer(2, len, rate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let lp = 0;
      for (let i = pre; i < len; i++) {
        const t = (i - pre) / (len - pre);
        lp += (0.5 - 0.35 * t) * ((Math.random() * 2 - 1) - lp);
        d[i] = lp * Math.pow(1 - t, decay);
      }
    }
    return buf;
  }
  // С «Подменой треков» играть можно и недоступные в Яндексе треки (replace.js задаёт V.isPlayable).
  const isPlayable = (t) => (typeof V.isPlayable === 'function' ? V.isPlayable(t) : !!t && t.available !== false && !t.error);
  const randomPlayId = () => [0, 0, 0].map(() => Math.floor(Math.random() * 1000)).join('-');
  function shuffled(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  const FROM = {
    liked: 'desktop_win-own_tracks-track-default',
    album: 'desktop_win-album-track-default',
    playlist: 'desktop_win-playlist-track-default',
    artist: 'desktop_win-artist-track-default',
    search: 'desktop_win-search-track-default',
    chart: 'desktop_win-chart-track-default',
    station: 'desktop_win-radio-default',
  };
  const fromOf = (ctx) => FROM[(ctx && ctx.type) || ''] || FROM.liked;

  class Player {
    constructor() {
      this.queue = [];
      this.order = [];
      this.pos = -1;
      this.context = null;
      this.station = null;
      this.shuffle = !!settings.get('shuffle');
      this.repeat = settings.get('repeat') || 'off';
      // Временный повтор принадлежит текущему треку волны, не настройке плейлистов.
      this._waveRepeatTrack = null;
      this.volume = clamp(settings.get('volume'));
      this.muted = !!settings.get('muted');
      this.current = null;
      this.stream = null;
      this.loading = false;
      this.loadSeq = 0;
      this._stationReq = 0;
      this._waveRefresh = null;
      this._waveTracks = new Set();
      this._waveArtists = new Set();
      this.errorStreak = 0;
      this.retry = 0;
      this.session = null;
      this.sleep = null;
      this.graph = null;
      this.eqBroken = false;
      this.eq = {
        enabled: !!settings.get('eqEnabled'),
        gains: (settings.get('eqGains') || []).slice(0, 10),
        preamp: Number(settings.get('eqPreamp')) || 0,
        preset: settings.get('eqPreset') || 'flat',
      };
      while (this.eq.gains.length < 10) this.eq.gains.push(0);
      // Анализатор спектра нужен пульсации фона (pulse.js).
      this.analyserWanted = !!settings.get('pulse');
      this._resumeAt = 0;
      this._pendingSeek = null;
      this._lastPosUpdate = 0;
      this.fx = normFx(settings.get('fx'));
      this.tails = normTails(settings.get('tails'));
      this.mix = normMix(settings.get('mix'));
      // Активное смешивание: { phase: 'load'|'ready', track, pos, audio, stream, src, gain, delay, delaySec, timer, active }.
      this._mixJob = null;
      // Хвост реверба: 'end' — доигрывает после конца трека, 'pause' — после паузы.
      this._tail = null;
      this._tailTimer = 0;
      this._tailPauseTimer = 0;
      this.trackGains = settings.get('trackGain') || {};
      this._beatTimer = 0;
      // Минусовка: второй аудиоэлемент с вокалом, уровень в процентах (0–100).
      this.karaoke = null;
      const kv = Number(settings.get('karaokeVocal'));
      this.karaokeVocal = Number.isFinite(kv) ? Math.min(100, Math.max(0, kv)) : 20;
      this._setAudio(this._createAudio());
      if (this.eq.enabled || this.analyserWanted || this._needsGraph()) this._ensureGraph();
      this._setupMediaSession();
    }

    // ---------- Аудиоэлемент и Web Audio ----------

    _createAudio() {
      const a = new Audio();
      a.preload = 'auto';
      if (!this.eqBroken && (this.graph || this.eq.enabled || this.analyserWanted || this._needsGraph())) a.crossOrigin = 'anonymous';
      return a;
    }

    /** Новый аудиоэлемент (при запуске и когда обработку звука пришлось отключить). */
    _setAudio(a) {
      const old = this._el;
      this._el = a;
      if (!this.audio || this.audio === old) this._attachMedia(a, old);
      this._applyRate();
      this._applyVolume();
    }

    /**
     * Чем играть: обычный <audio> (m = null) или другой «аудиоэлемент» с тем же интерфейсом —
     * например, скрытый плеер Spotify (spotify.js).
     */
    _useMedia(m) {
      const want = m || this._el;
      if (this.audio === want) return;
      this._attachMedia(want, this.audio);
      this._applyVolume();
    }

    _attachMedia(a, old) {
      if (this._audioAbort) this._audioAbort.abort();
      if (old) {
        try {
          old.pause();
          old.removeAttribute('src');
          old.load();
        } catch {
          /* ignore */
        }
      }
      this.audio = a;
      const ac = new AbortController();
      this._audioAbort = ac;
      const on = (ev, fn) => a.addEventListener(ev, fn, { signal: ac.signal });
      on('timeupdate', () => this._onTime());
      on('play', () => this._emitState());
      on('pause', () => this._emitState());
      on('playing', () => {
        this.loading = false;
        this.errorStreak = 0;
        // Новый трек зазвучал — хвост реверба прошлого плавно уходит под него.
        if (this._tail) this._tailRelease(1);
        this._emitState();
      });
      on('waiting', () => {
        this.loading = true;
        this._emitState();
      });
      on('canplay', () => {
        this.loading = false;
        this._emitState();
      });
      on('loadedmetadata', () => {
        if (this._resumeAt > 0) {
          try {
            a.currentTime = this._resumeAt;
          } catch {
            /* ignore */
          }
          this._resumeAt = 0;
        }
        bus.emit('player:time');
      });
      on('durationchange', () => bus.emit('player:time'));
      on('ended', () => this._onEnded());
      on('error', () => this._onMediaError());
    }

    /** Играет не обычный <audio> (скрытый плеер Spotify): эквалайзер и анализ звука к нему не применяются. */
    get external() {
      return !!this.audio && this.audio !== this._el;
    }

    _ensureGraph() {
      if (this.graph) return true;
      if (this.eqBroken) return false;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        const ctx = new AC();
        if (this._el.crossOrigin !== 'anonymous') {
          const el = this._el;
          const src = el.getAttribute('src') ? el.currentSrc || el.src : '';
          const t = el.currentTime || 0;
          const wasPlaying = !el.paused;
          el.crossOrigin = 'anonymous';
          if (src) {
            this._resumeAt = t;
            el.src = src;
            if (wasPlaying) el.play().catch(() => {});
          }
        }
        const source = ctx.createMediaElementSource(this._el);
        // Регулятор громкости текущего элемента: «Смешивание треков» гасит его вместо обрыва.
        const srcGain = ctx.createGain();
        const preamp = ctx.createGain();
        source.connect(srcGain);
        srcGain.connect(preamp);
        const filters = EQ_BANDS.map((f, i) => {
          const b = ctx.createBiquadFilter();
          b.type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking';
          b.frequency.value = f;
          b.Q.value = 1.0;
          b.gain.value = 0;
          return b;
        });
        const master = ctx.createGain();
        // Только через srcGain: прямое подключение source → preamp удваивало сигнал (+6 дБ, перегруз),
        // из-за чего вокал минусовки (одна дорожка) звучал вдвое тише оригинала.
        let node = preamp;
        for (const f of filters) {
          node.connect(f);
          node = f;
        }
        // «Закастомить звук»: бас → панорама (8D) → сухой сигнал и реверберация (подключается по требованию).
        const bass = ctx.createBiquadFilter();
        bass.type = 'lowshelf';
        bass.frequency.value = 90;
        bass.gain.value = 0;
        const pan = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
        const dry = ctx.createGain();
        const wet = ctx.createGain();
        wet.gain.value = 0;
        node.connect(bass);
        let tap = bass;
        if (pan) {
          bass.connect(pan);
          tap = pan;
        }
        tap.connect(dry);
        dry.connect(master);
        wet.connect(master);
        // Ограничитель от перегруза: только когда звук усиливают (бас, громкость трека выше 0 дБ).
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -1.5;
        limiter.knee.value = 0;
        limiter.ratio.value = 20;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.15;
        // Последний узел перед выходом: сюда подключаются «Атмосферы» (atmo.js).
        const out = ctx.createGain();
        out.connect(ctx.destination);
        master.connect(out);
        // Анализатор берёт сигнал после эквалайзера, но до громкости: пульсация не зависит от ползунка.
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0.4;
        analyser.minDecibels = -95; // запас сверху: громкий бас не упирается в потолок шкалы
        analyser.maxDecibels = -12;
        node.connect(analyser);
        this.graph = { ctx, source, srcGain, preamp, filters, post: node, master, out, analyser, bass, pan, dry, wet, tap, limiter, limited: false, reverb: null, reverbOff: 0, lfo: null, lfoGain: null, mode8d: '' };
        this._applyEq();
        this._applyFx();
        this._applyVolume();
        if (this.karaoke) this._ensureVocalGraph();
        bus.emit('player:graph', this.graph);
        return true;
      } catch (e) {
        console.error('EQ init failed', e);
        this.eqBroken = true;
        ui.toast(this.eq.enabled ? 'Эквалайзер недоступен в этой системе' : 'Анализ звука недоступен в этой системе', 'error');
        return false;
      }
    }

    /**
     * Вторая дорожка минусовки идёт в тот же предусилитель, что и инструментал,
     * поэтому эквалайзер, эффекты и общая громкость применяются одинаково.
     */
    _ensureVocalGraph() {
      const k = this.karaoke;
      if (!this.graph || !k || !k.vocalEl) return false;
      if (k.vocalSource) return true;
      try {
        const src = this.graph.ctx.createMediaElementSource(k.vocalEl);
        const gain = this.graph.ctx.createGain();
        gain.gain.value = this.karaokeVocal / 100;
        src.connect(gain);
        // Тот же уровень, что у инструментала: при 100 % вокал + инструментал = оригинал.
        gain.connect(this.graph.preamp);
        k.vocalSource = src;
        k.vocalGain = gain;
        return true;
      } catch (e) {
        console.warn('karaoke vocal graph', e);
        return false;
      }
    }

    get karaokeState() {
      const k = this.karaoke;
      return {
        active: !!k,
        key: k ? k.key : '',
        trackId: k ? k.trackId : '',
        level: this.karaokeVocal,
      };
    }

    _syncVocal(force = false) {
      const k = this.karaoke;
      if (!k || !k.vocalEl) return;
      const v = k.vocalEl;
      const t = this.audio.currentTime || 0;
      if (force || Math.abs((v.currentTime || 0) - t) > 0.12) {
        try {
          v.currentTime = t;
        } catch {
          /* ignore */
        }
      }
    }

    _pauseVocal() {
      const k = this.karaoke;
      if (k && k.vocalEl && !k.vocalEl.paused) {
        try { k.vocalEl.pause(); } catch { /* ignore */ }
      }
    }

    _teardownKaraoke() {
      const k = this.karaoke;
      if (!k) return;
      this.karaoke = null;
      document.body.classList.remove('karaoke-on');
      try {
        if (k.vocalSource) k.vocalSource.disconnect();
        if (k.vocalGain) k.vocalGain.disconnect();
      } catch {
        /* ignore */
      }
      try {
        k.vocalEl.pause();
        k.vocalEl.removeAttribute('src');
        k.vocalEl.load();
      } catch {
        /* ignore */
      }
      bus.emit('player:karaoke');
    }

    /**
     * Включить готовую минусовку: инструментал играет в основном элементе,
     * вокал — во втором, с отдельной громкостью (по умолчанию 20%).
     */
    setKaraoke({ key, trackId, instrumental, vocals, duration }) {
      if (!this.current || String(this.current.id) !== String(trackId)) return false;
      if (!instrumental || !vocals) return false;
      const at = this.audio.currentTime || 0;
      const wasPlaying = !this.audio.paused;
      if (this.external) this._useMedia(null);
      if (this.karaoke) this._teardownKaraoke();
      if (!this._ensureGraph()) return false;
      const el = new Audio();
      el.preload = 'auto';
      el.crossOrigin = 'anonymous';
      el.src = vocals;
      this.karaoke = { key: String(key || ''), trackId: String(trackId || ''), vocalEl: el, vocalSource: null, vocalGain: null };
      if (!this._ensureVocalGraph()) {
        this._teardownKaraoke();
        return false;
      }
      document.body.classList.add('karaoke-on');
      el.addEventListener('loadedmetadata', () => {
        if (!this.karaoke || this.karaoke.vocalEl !== el) return;
        this._syncVocal(true);
        if (!this.audio.paused) el.play().catch(() => {});
      }, { once: true });
      el.load();
      this._hush(false);
      this.stream = { karaoke: true, label: 'Минусовка', title: this.current ? this.current.title : '', duration };
      this._resumeAt = at;
      this.loadSeq++;
      this.loading = true;
      this.audio.src = instrumental;
      this.audio.load();
      if (wasPlaying) this._playAudio();
      bus.emit('player:karaoke');
      bus.emit('player:stream', this.stream);
      bus.emit('player:time');
      return true;
    }

    karaokeOff() {
      if (!this.karaoke) return;
      const at = this.audio.currentTime || 0;
      const wasPlaying = !this.audio.paused;
      this._teardownKaraoke();
      if (!this.current) return;
      this.stream = null;
      this._resumeAt = at;
      this.loading = true;
      this._emitState();
      const seq = ++this.loadSeq;
      this._loadStream(this.current, seq, { resumeAt: at, paused: !wasPlaying }).catch(() => {
        if (seq === this.loadSeq) this._onMediaError();
      });
    }

    setKaraokeVocal(value) {
      const v = Math.min(100, Math.max(0, Number(value) || 0));
      this.karaokeVocal = v;
      settings.set('karaokeVocal', v);
      if (this.karaoke && this.karaoke.vocalGain) {
        const g = this.karaoke.vocalGain;
        try {
          g.gain.setTargetAtTime(v / 100, this.graph.ctx.currentTime, 0.015);
        } catch {
          g.gain.value = v / 100;
        }
      }
      bus.emit('player:karaoke');
    }

    _dropGraph() {
      this._teardownKaraoke();
      this._stopBeat();
      this._tail = null;
      this._tailClearTimers();
      this._mixAbort();
      if (this.graph) {
        try {
          this.graph.ctx.close();
        } catch {
          /* ignore */
        }
      }
      this.graph = null;
      this.eqBroken = true;
      this._setAudio(this._createAudio());
      bus.emit('player:eq');
    }

    /** Включить анализатор спектра (для пульсации фона). Возвращает AnalyserNode или null. */
    wantAnalyser(on) {
      this.analyserWanted = !!on;
      if (on && !this.graph) this._ensureGraph();
      return this.graph ? this.graph.analyser : null;
    }

    get analyser() {
      return this.graph ? this.graph.analyser : null;
    }

    _applyEq() {
      if (!this.graph) return;
      const { enabled, gains, preamp } = this.eq;
      this.graph.filters.forEach((f, i) => {
        f.gain.value = enabled ? clamp(gains[i], -12, 12) : 0;
      });
      this.graph.preamp.gain.value = enabled ? Math.pow(10, clamp(preamp, -12, 12) / 20) : 1;
    }

    setEq(partial) {
      Object.assign(this.eq, partial);
      settings.set('eqEnabled', this.eq.enabled);
      settings.set('eqGains', this.eq.gains);
      settings.set('eqPreamp', this.eq.preamp);
      settings.set('eqPreset', this.eq.preset);
      if (this.eq.enabled && !this.graph) this._ensureGraph();
      this._applyEq();
      bus.emit('player:eq');
    }

    _applyVolume() {
      // Громкость трека (дБ) умножается на общую; выше 1 — только через Web Audio.
      const v = (this.muted ? 0 : this.volume * this.volume) * Math.pow(10, this.trackGainOf(this.current) / 20);
      const boost = this._boosting();
      if (boost && !this.graph && !this.eqBroken && this.fx) this._ensureGraph();
      if (this.graph) {
        if (this._el) this._el.volume = 1;
        this.graph.master.gain.value = v;
        this._routeLimiter(boost);
      } else if (this._el) {
        this._el.volume = Math.min(1, v * this.duckLevel());
      }
      if (this.audio && this.audio !== this._el) this.audio.volume = Math.min(1, v * this.duckLevel());
    }

    /** «Умная пауза» (smartpause.js): приглушить звук, пока играют другие приложения. 1 — как обычно. */
    duckLevel() {
      return Number.isFinite(this._duck) ? this._duck : 1;
    }

    setDuck(level) {
      const f = Math.max(0, Math.min(1, Number(level)));
      if (f === this.duckLevel()) return;
      this._duck = f;
      const g = this.graph;
      if (g && g.out) {
        g.out.gain.setTargetAtTime(f, g.ctx.currentTime, f < 1 ? 0.12 : 0.35);
        if (this.audio && this.audio !== this._el) this._applyVolume();
      } else {
        this._applyVolume();
      }
    }

    _routeLimiter(on) {
      const g = this.graph;
      if (!g || g.limited === !!on) return;
      try {
        g.master.disconnect();
        if (on) {
          g.master.connect(g.limiter);
          g.limiter.connect(g.out || g.ctx.destination);
        } else {
          g.limiter.disconnect();
          g.master.connect(g.out || g.ctx.destination);
        }
        g.limited = !!on;
      } catch (e) {
        console.warn('limiter', e);
      }
    }

    // ---------- Громкость трека ----------

    /** Своя громкость трека в дБ (−12…+12), 0 — как есть. */
    trackGainOf(t) {
      const k = gainKey(t);
      const v = k && this.trackGains ? Number(this.trackGains[k]) : 0;
      return Number.isFinite(v) ? clamp(Math.round(v), -12, 12) : 0;
    }

    setTrackGain(t, db) {
      const k = gainKey(t);
      if (!k) return;
      const v = clamp(Math.round(Number(db) || 0), -12, 12);
      const next = { ...(settings.get('trackGain') || {}) };
      if (v) next[k] = v;
      else delete next[k];
      this.trackGains = next;
      settings.set('trackGain', next);
      if (this.isCurrent(t)) this._applyVolume();
      bus.emit('player:trackgain', t);
    }

    _boosting() {
      return !!this.fx && (this.fx.bass.on || this.trackGainOf(this.current) > 0);
    }

    // ---------- «Закастомить звук» ----------

    static fxDefaults() {
      return normFx(null);
    }

    /** Эффекты, которым нужна обработка Web Audio (скорость работает и без неё). */
    _needsGraph() {
      const f = this.fx;
      return (!!f && (f.bass.on || f.e8d.on || (f.slowed.on && f.slowed.reverb > 0) || this._boosting())) || !!(this.tails && this.tails.on);
    }

    get fxActive() {
      const f = this.fx;
      return !!f && (f.slowed.on || f.nightcore.on || f.e8d.on || f.bass.on);
    }

    /** Текущая скорость: Slowed или Nightcore. */
    get rate() {
      const f = this.fx;
      const step = Number.isFinite(this._stepRate) ? this._stepRate : 1;
      if (!f) return step;
      return (f.slowed.on ? f.slowed.rate : f.nightcore.on ? f.nightcore.rate : 1) * step;
    }

    /** «Шаг в бит» (stepbeat.js): лёгкая подстройка скорости под шаг, тон не меняется. 1 — как обычно. */
    setStepRate(r) {
      const v = Math.max(0.85, Math.min(1.15, Number(r) || 1));
      if (Math.abs(v - (this._stepRate || 1)) < 0.002) return;
      this._stepRate = v;
      this._applyRate();
    }

    setFx(name, patch) {
      if (!FX_DEFAULT[name]) return;
      const cur = this.fx || normFx(null);
      const raw = { ...cur, [name]: { ...cur[name], ...(patch || {}) } };
      // Slowed и Nightcore взаимоисключающие: включённый сейчас выключает другой.
      if (name === 'slowed' && raw.slowed.on) raw.nightcore = { ...raw.nightcore, on: false };
      if (name === 'nightcore' && raw.nightcore.on) raw.slowed = { ...raw.slowed, on: false };
      const next = normFx(raw);
      this.fx = next;
      settings.set('fx', next);
      this._applyFx();
      bus.emit('player:fx', next);
    }

    resetFx() {
      this.fx = normFx(null);
      settings.set('fx', this.fx);
      this._applyFx();
      bus.emit('player:fx', this.fx);
    }

    // ---------- Реверб на стыках ----------

    /** Настройки «Реверба на стыках» (Настройки → Воспроизведение). */
    setTails(patch) {
      const next = normTails({ ...(this.tails || TAILS_DEFAULT), ...(patch || {}) });
      const sizeChanged = next.on && this.tails && this.tails.size !== next.size;
      this.tails = next;
      settings.set('tails', next);
      if (!next.on && this._tail) this._tailRelease(0.5);
      if (next.on && !this.graph && !this.eqBroken) this._ensureGraph();
      this._applyFx();
      bus.emit('player:tails', next);
    }

    /** Громкость хвоста: глубина из настроек, по умолчанию 10%. */
    _tailWet() {
      return clamp(((this.tails ? this.tails.depth : TAILS_DEFAULT.depth) / 100) * 0.8);
    }

    /** Хвост возможен: включён в настройках, есть граф Web Audio с реверберацией и играем через обычный <audio>. */
    _canTail() {
      return !!(this.tails && this.tails.on && this.graph && this.graph.reverb && !this.external);
    }

    _tailClearTimers() {
      if (this._tailTimer) {
        clearTimeout(this._tailTimer);
        this._tailTimer = 0;
      }
      if (this._tailPauseTimer) {
        clearTimeout(this._tailPauseTimer);
        this._tailPauseTimer = 0;
      }
    }

    /**
     * Начать «растворение» звука: сухой сигнал затухает, реверб выходит на уровень хвоста.
     * mode 'pause' — быстро (под ним пауза через треть секунды), 'end' — медленно, вместе с концовкой.
     */
    _tailBegin(mode, dryTc) {
      if (!this._canTail() || this._tail === mode) return;
      this._tail = mode;
      this._tailClearTimers();
      const g = this.graph;
      const now = g.ctx.currentTime;
      g.wet.gain.cancelScheduledValues(now);
      g.dry.gain.cancelScheduledValues(now);
      g.wet.gain.setTargetAtTime(this._tailWet(), now, mode === 'pause' ? 0.04 : 0.3);
      g.dry.gain.setTargetAtTime(0, now, dryTc);
    }

    /** Хвост доигрывает: возвращаем сухой сигнал, реверб плавно падает до обычного уровня. */
    _tailRelease(wetTc) {
      this._tailClearTimers();
      if (!this._tail) return;
      this._tail = null;
      const g = this.graph;
      if (!g) return;
      const now = g.ctx.currentTime;
      const wetAmt = this._fxWet();
      g.dry.gain.cancelScheduledValues(now);
      g.dry.gain.setTargetAtTime(1 - Math.min(0.3, wetAmt * 0.4), now, 0.12);
      if (wetTc > 0) {
        g.wet.gain.cancelScheduledValues(now);
        g.wet.gain.setTargetAtTime(wetAmt, now, wetTc);
      }
    }

    /** Концовка трека: на последних секундах заранее начинаем «растворение», чтобы после конца звучал хвост. */
    _tailCheck() {
      if (this._tail || !this._canTail() || this.audio.paused) return;
      const d = this.audio.duration;
      if (!Number.isFinite(d) || d <= 0) return;
      const remain = (d - this.audio.currentTime) / (this.rate || 1);
      if (remain > 3.2 || remain <= 0) return;
      this._tailBegin('end', Math.max(0.4, remain / 2.5));
    }

    // ---------- Смешивание треков (бета) ----------

    /** Настройки «Смешивания треков». */
    setMix(patch) {
      this.mix = normMix({ ...(this.mix || MIX_DEFAULT), ...(patch || {}) });
      settings.set('mix', this.mix);
      if (this.mix.on && !this.graph && !this.eqBroken) this._ensureGraph();
      if (!this.mix.on) this._mixAbort();
      bus.emit('player:mix', this.mix);
    }

    /** Смешивание возможно: включено, есть граф Web Audio, играем через обычный <audio>, не повтор одного. */
    _canMix() {
      const f = this.mix || MIX_DEFAULT;
      return !!(f.on && this.graph && !this.eqBroken && !this.external && this.effectiveRepeat !== 'one' && !this.sleep);
    }

    /** Следующий трек очереди (для смешивания нужен известный следующий и рабочий поток). */
    _mixNext() {
      if (this.pos < 0 || this.pos >= this.order.length - 1) return null;
      const t = this.queue[this.order[this.pos + 1]];
      return t && isPlayable(t) ? { track: t, pos: this.pos + 1 } : null;
    }

    /** Регулятор громкости текущего элемента; в графах, собранных до включения смешивания, добавляем на ходу. */
    _mixSourceGain() {
      const g = this.graph;
      if (!g) return null;
      if (!g.srcGain) {
        try {
          g.srcGain = g.ctx.createGain();
          g.source.disconnect();
          g.source.connect(g.srcGain);
          g.srcGain.connect(g.preamp);
        } catch (e) {
          console.warn('mix: srcGain', e);
          return null;
        }
      }
      return g.srcGain;
    }

    /** Каждый тик времени: заранее начинаем загрузку следующего, в окне overlap — запускаем кроссфейд. */
    _mixCheck() {
      if (!this._mixJob && !this._canMix()) {
        // Диагностика: почему смешивание не сработало на этом треке (пишем в журнал раз на трек).
        if (this.mix && this.mix.on && this.current && !this.audio.paused && !this._mixLogged) {
          this._mixLogged = String(this.current.id);
          const why = !this.graph ? 'нет Web Audio-графа' : this.eqBroken ? 'граф отключён (eqBroken)' : this.external ? 'скрытый плеер Spotify/YouTube' : this.effectiveRepeat === 'one' ? 'повтор одного трека' : this.sleep ? 'таймер сна' : 'следующего трека в очереди нет';
          window.yrm.reportError('mix', `не сработало на треке ${this.current.id}: ${why}`).catch(() => {});
        }
        return;
      }
      const job = this._mixJob;
      if (this.audio.paused || this.loading || !this._canMix()) {
        if (job) this._mixAbort();
        return;
      }
      const d = this.audio.duration;
      if (!Number.isFinite(d) || d <= 0) {
        if (this.mix && this.mix.on && this.current && !this._mixLogged) {
          this._mixLogged = String(this.current.id);
          window.yrm.reportError('mix', `не сработало на треке ${this.current.id}: длительность неизвестна (d=${d})`).catch(() => {});
        }
        return;
      }
      const overlap = this.mix.overlap;
      const remain = (d - this.audio.currentTime) / (this.rate || 1);
      if (job) {
        // Комитим кроссфейд чуть заранее: DelayNode выровняет стык до сэмпла.
        if (remain <= overlap + 1.2) this._mixPoll(job, overlap);
        return;
      }
      if (remain > overlap + 8 || remain <= 0) return;
      const next = this._mixNext();
      if (!next) {
        if (!this._mixLogged) {
          this._mixLogged = String(this.current.id);
          window.yrm.reportError('mix', `не сработало на треке ${this.current.id}: следующий трек недоступен (pos=${this.pos}, всего=${this.order.length})`).catch(() => {});
        }
        return;
      }
      this._mixBegin(next);
    }

    /** Заранее грузим поток следующего трека во второй аудиоэлемент. */
    async _mixBegin(next) {
      const job = {
        phase: 'load',
        track: next.track,
        pos: next.pos,
        audio: new Audio(),
        stream: null,
        timer: 0,
        active: false,
        trackId: String(this.current && this.current.id),
        posAtStart: this.pos,
      };
      job.audio.preload = 'auto';
      job.audio.crossOrigin = 'anonymous';
      job.audio.addEventListener('ended', () => {
        if (this._mixJob === job && job.active) this._mixPromote();
      });
      job.audio.addEventListener('canplay', () => {
        if (this._mixJob === job && job.phase === 'load') job.phase = 'ready';
      });
      this._mixJob = job;
      const alive = () => this._mixJob === job;
      try {
        const info = await this._resolveStream(next.track, alive);
        if (!alive() || (info && info.stale)) return this._mixAbort();
        if (info.engine) return this._mixAbort(); // скрытый плеер Spotify/YouTube — не смешиваем
        job.stream = info;
        job.audio.src = info.url;
        try {
          job.audio.playbackRate = this.rate;
          job.audio.preservesPitch = this._el ? this._el.preservesPitch : true;
        } catch {
          /* ignore */
        }
      } catch (e) {
        if (!alive()) return;
        console.warn('mix: preload failed', e && e.message);
        window.yrm.reportError('mix', `подгрузка следующего не удалась: ${(e && e.message) || e}`).catch(() => {});
        this._mixAbort();
      }
    }

    /** Окно кроссфейда: если поток готов — запускаем сэмпл-точное смешивание; нет — ждём до последнего. */
    _mixPoll(job, overlap) {
      if (this._mixJob !== job || job.active) return;
      if (job.phase !== 'ready') {
        // Поток ещё не готов: если осталась доля секунды — сдаёмся и переходим обычным путём.
        const d = this.audio.duration;
        if (Number.isFinite(d) && d - this.audio.currentTime <= 0.5) this._mixAbort();
        return;
      }
      this._mixStartFade(job, overlap);
    }

    /**
     * Математика стыка с точностью до сэмпла:
     *  - следующий трек запускается заранее беззвучно (громкость 0);
     *  - DelayNode откладывает его выход ровно на столько, сколько осталось играть старому;
     *  - на AudioContext-часах заранее планируются две линейные рампы за overlap секунд:
     *    громкость старого 1 → 0, нового 0 → 1. Никаких опросов и задержек play() —
     *    стык выравнивается звуковой картой, а не таймерами интерфейса.
     */
    _mixStartFade(job, overlap) {
      const g = this.graph;
      const srcGain = this._mixSourceGain();
      if (!g || !srcGain) return this._mixAbort();
      const rate = this.rate || 1;
      const d = this.audio.duration;
      const remainWall = (d - this.audio.currentTime) / rate;
      if (remainWall <= 0.05) return this._mixAbort(); // уже поздно — обычный переход
      // Перекрытие 0 — новый трек стартует ровно в момент конца старого (с микро-фейдом от щелчка).
      const fadeWall = Math.max(overlap / rate, overlap > 0 ? 0.05 : Math.min(0.05, remainWall));
      const delayWall = Math.max(0, remainWall - fadeWall);
      let mixSrc = null;
      let mixGain = null;
      let mixDelay = null;
      try {
        mixSrc = g.ctx.createMediaElementSource(job.audio);
        mixGain = g.ctx.createGain();
        mixGain.gain.value = 0;
        if (delayWall > 0.01) {
          mixDelay = g.ctx.createDelay(20);
          mixDelay.delayTime.value = delayWall;
          mixSrc.connect(mixDelay);
          mixDelay.connect(mixGain);
        } else {
          mixSrc.connect(mixGain);
        }
        mixGain.connect(g.preamp);
      } catch (e) {
        console.warn('mix: node', e);
        window.yrm.reportError('mix', `не удалось создать узлы кроссфейда: ${(e && e.message) || e}`).catch(() => {});
        return this._mixAbort();
      }
      job.src = mixSrc;
      job.gain = mixGain;
      job.delay = mixDelay;
      job.delaySec = delayWall;
      job.active = true;
      window.yrm.reportError('mix', `кроссфейд запущен: overlap=${this.mix.overlap}, задержка=${delayWall.toFixed(2)} с, фейд=${fadeWall.toFixed(2)} с`).catch(() => {});
      const now = g.ctx.currentTime;
      const fadeStart = now + delayWall;
      const fadeEnd = fadeStart + Math.max(fadeWall, 0.05);
      srcGain.gain.cancelScheduledValues(now);
      srcGain.gain.setValueAtTime(srcGain.gain.value, now);
      if (fadeWall > 0.06) {
        // Кроссфейд: старый трек затухает. При перекрытии 0 он доигрывает сам — не трогаем.
        if (delayWall > 0.01) srcGain.gain.setValueAtTime(srcGain.gain.value, fadeStart);
        srcGain.gain.linearRampToValueAtTime(0, fadeEnd);
      }
      mixGain.gain.cancelScheduledValues(now);
      mixGain.gain.setValueAtTime(0, now);
      if (delayWall > 0.01) mixGain.gain.setValueAtTime(0, fadeStart);
      mixGain.gain.linearRampToValueAtTime(1, fadeEnd);
      if (job.timer) { clearInterval(job.timer); job.timer = 0; }
      job.audio.play().catch(() => this._mixAbort());
    }

    /** Конец прошлого трека: микшерный элемент становится основным. */
    _mixPromote() {
      const job = this._mixJob;
      if (!job || !job.active) return;
      this._mixJob = null;
      if (job.timer) { clearInterval(job.timer); job.timer = 0; }
      const oldAudio = this.audio;
      this._finishSession(true);
      window.yrm.reportError('mix', `переход без перезагрузки выполнен: теперь играет ${job.track.id} (плейхед после отката: ${(job.audio.currentTime || 0).toFixed(2)} с)`).catch(() => {});
      this.current = job.track;
      this.stream = job.stream;
      this.loading = false;
      this.retry = 0;
      this.errorStreak = 0;
      this._pendingSeek = null;
      this.pos = job.pos;
      const g = this.graph;
      if (g && job.src) {
        try {
          if (g.source && g.source !== job.src) g.source.disconnect();
          // Убираем DelayNode: без компенсации звук перескочил бы вперёд на delay секунд.
          if (job.delay) job.delay.disconnect();
          if (job.gain) job.gain.disconnect();
          job.src.disconnect();
          job.src.connect(g.srcGain || g.preamp);
          g.source = job.src;
          const now = g.ctx.currentTime;
          if (g.srcGain) {
            g.srcGain.gain.cancelScheduledValues(now);
            g.srcGain.gain.setValueAtTime(1, now);
          }
          // Отматываем плейхед ровно туда, где находится звук, выходивший через DelayNode.
          if (job.delaySec > 0.01) {
            const back = job.delaySec * (this.rate || 1);
            try { job.audio.currentTime = Math.max(0, job.audio.currentTime - back); } catch { /* ignore */ }
          }
        } catch (e) {
          console.warn('mix: promote', e);
        }
      }
      this._el = job.audio;
      this._attachMedia(job.audio, oldAudio);
      this._applyRate();
      this._applyVolume();
      this._hush(false);
      this._tailRelease(0.8);
      this._startSession(job.track);
      if (this.station) this._prefetchStation();
      this._updateMediaSession();
      bus.emit('player:track', job.track);
      bus.emit('player:stream', job.stream);
      this._emitState();
    }

    /** Отменить смешивание: ручное действие, пауза, перемотка, конец графа. */
    _mixAbort() {
      const job = this._mixJob;
      this._mixJob = null;
      if (!job) return;
      if (job.timer) { clearInterval(job.timer); job.timer = 0; }
      try { job.audio.pause(); } catch { /* ignore */ }
      window.yrm.reportError('mix', `кроссфейд отменён (трек ${job.track && job.track.id}, был активен: ${!!job.active})`).catch(() => {});
      try {
        job.audio.removeAttribute('src');
        job.audio.load();
      } catch { /* ignore */ }
      const g = this.graph;
      if (g) {
        try {
          if (job.src) job.src.disconnect();
          if (job.delay) job.delay.disconnect();
          if (job.gain) job.gain.disconnect();
          if (g.srcGain) {
            const now = g.ctx.currentTime;
            g.srcGain.gain.cancelScheduledValues(now);
            // Плавно, а не мгновенно: иначе на отмене слышен щелчок.
            g.srcGain.gain.setTargetAtTime(1, now, 0.03);
          }
        } catch { /* ignore */ }
      }
    }

    _applyRate() {
      const a = this._el;
      if (!a || !this.fx) return;
      const f = this.fx;
      const r = this.rate;
      const follow = f.slowed.on ? f.slowed.pitch : f.nightcore.on ? f.nightcore.pitch : false;
      try {
        a.preservesPitch = !(r !== 1 && follow);
        if ('webkitPreservesPitch' in a) a.webkitPreservesPitch = a.preservesPitch;
        a.defaultPlaybackRate = r;
        a.playbackRate = r;
      } catch (e) {
        console.warn('playbackRate', e);
      }
      if (this.karaoke && this.karaoke.vocalEl) {
        try {
          this.karaoke.vocalEl.preservesPitch = a.preservesPitch;
          this.karaoke.vocalEl.playbackRate = r;
        } catch { /* ignore */ }
      }
      // Скрытый плеер YouTube тоже умеет менять скорость.
      const x = this.audio;
      if (x && x !== a && x.supportsRate) {
        x.preservesPitch = a.preservesPitch;
        x.playbackRate = r;
      }
    }

    /** Обычный (не хвостовой) уровень реверберации: Slowed + Reverb и лёгкое «пространство» для 8D. */
    _fxWet() {
      const f = this.fx || normFx(null);
      return (f.slowed.on ? (f.slowed.reverb / 100) * 0.55 : 0) + (f.e8d.on ? 0.1 : 0);
    }

    _applyFx() {
      if (!this.fx) return;
      this._applyRate();
      if (this._needsGraph() && !this.graph && !this.eqBroken) this._ensureGraph();
      const g = this.graph;
      if (!g) return;
      const f = this.fx;
      const now = g.ctx.currentTime;
      g.bass.gain.setTargetAtTime(f.bass.on ? f.bass.gain : 0, now, 0.05);
      // Реверберация: Slowed + Reverb, лёгкое «пространство» для 8D и хвост «Реверба на стыках».
      const tailOn = !!(this.tails && this.tails.on);
      const wetAmt = this._fxWet();
      clearTimeout(g.reverbOff);
      const needReverb = wetAmt > 0 || tailOn;
      if (needReverb && !g.reverb) {
        try {
          g.reverb = g.ctx.createConvolver();
          g.reverb.buffer = impulse(g.ctx, tailOn ? this.tails.size : undefined);
          g.tailSize = tailOn ? this.tails.size : 0;
          g.tap.connect(g.reverb);
          g.reverb.connect(g.wet);
        } catch (e) {
          console.warn('reverb', e);
          g.reverb = null;
        }
      } else if (tailOn && g.reverb && g.tailSize !== this.tails.size) {
        // Поменяли длину хвоста в настройках — пересобираем импульс.
        try {
          g.reverb.buffer = impulse(g.ctx, this.tails.size);
          g.tailSize = this.tails.size;
        } catch {
          /* ignore */
        }
      }
      if (this._tail) {
        // Сейчас звучит хвост «Реверба на стыках» — уровни dry/wet заданы им, не трогаем.
        this._apply8d();
        this._applyVolume();
        return;
      }
      g.wet.gain.setTargetAtTime(wetAmt, now, 0.08);
      g.dry.gain.setTargetAtTime(1 - Math.min(0.3, wetAmt * 0.4), now, 0.08);
      if (!needReverb && g.reverb) {
        // Свёртка нагружает процессор даже с нулевым уровнем — отключаем после «хвоста».
        g.reverbOff = setTimeout(() => {
          if (this.graph !== g || !g.reverb || g.wet.gain.value > 0.001) return;
          try {
            g.tap.disconnect(g.reverb);
            g.reverb.disconnect();
          } catch {
            /* ignore */
          }
          g.reverb = null;
        }, 3000);
      }
      this._apply8d();
      this._applyVolume();
    }

    _apply8d() {
      const g = this.graph;
      if (!g || !g.pan) return;
      const e = this.fx.e8d;
      const mode = e.on ? `${e.mode}:${e.speed}:${e.width}` : '';
      if (mode === g.mode8d) return;
      g.mode8d = mode;
      const now = g.ctx.currentTime;
      if (g.lfo) {
        try {
          g.lfo.stop();
          g.lfo.disconnect();
          g.lfoGain.disconnect();
        } catch {
          /* ignore */
        }
        g.lfo = null;
        g.lfoGain = null;
      }
      this._stopBeat();
      g.pan.pan.cancelScheduledValues(now);
      g.pan.pan.setValueAtTime(g.pan.pan.value, now);
      if (!e.on) {
        g.pan.pan.setTargetAtTime(0, now, 0.08);
        return;
      }
      const width = e.width / 100;
      if (e.mode === 'beat') {
        this._startBeat(width);
        return;
      }
      // Плавно слева направо: синус с периодом speed секунд.
      g.pan.pan.setValueAtTime(0, now);
      const osc = g.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = 1 / e.speed;
      const depth = g.ctx.createGain();
      depth.gain.value = width;
      osc.connect(depth);
      depth.connect(g.pan.pan);
      osc.start();
      g.lfo = osc;
      g.lfoGain = depth;
    }

    /**
     * «В бит»: на доле звук перескакивает в другое ухо. Доли берёт общий детектор ударных (beat.js):
     * если темп найден — каждая доля (при быстром темпе — через одну), иначе только сильные удары.
     */
    _startBeat(width) {
      const g = this.graph;
      if (!g || !g.pan) return;
      let side = 1;
      let last = performance.now();
      this._beat = { hits: 0 };
      const flip = () => {
        side = -side;
        last = performance.now();
        this._beat.hits += 1;
        g.pan.pan.setTargetAtTime(side * width, g.ctx.currentTime, 0.035);
      };
      if (V.beat) {
        this._beatOff = V.beat.on((ev) => {
          if (this.graph !== g || ev.confirm) return;
          const P = ev.locked && ev.period ? ev.period : 0;
          if (!(ev.kind === 'pred' || (P ? ev.onGrid : ev.strength >= 0.7))) return;
          const gap = Math.max(280, P ? (P < 0.4 ? 2 * P : P) * 750 : 0);
          if (performance.now() - last >= gap) flip();
        });
      }
      // Долго нет ударов (тихо, без ударных, анализ недоступен) — всё равно перекидываем раз в 2,2 с.
      this._beatTimer = setInterval(() => {
        if (this.graph !== g || this.audio.paused) return;
        if (performance.now() - last > 2200) flip();
      }, 250);
    }

    _stopBeat() {
      clearInterval(this._beatTimer);
      this._beatTimer = 0;
      if (this._beatOff) {
        this._beatOff();
        this._beatOff = null;
      }
    }

    setVolume(v) {
      this.volume = clamp(v);
      if (this.volume > 0) this.muted = false;
      settings.set('volume', this.volume);
      settings.set('muted', this.muted);
      this._applyVolume();
      bus.emit('player:volume');
    }

    toggleMute() {
      this.muted = !this.muted;
      if (!this.muted && this.volume === 0) this.volume = 0.5;
      settings.set('muted', this.muted);
      this._applyVolume();
      bus.emit('player:volume');
    }

    // ---------- Состояние ----------

    /**
     * Поток нового трека ещё не пришёл: прошлый трек доигрывает без звука (см. _hush),
     * поэтому его время и длину не показываем, а перемотку откладываем до прихода потока.
     */
    get _switching() {
      return !!this.current && this.loading && !this.stream;
    }

    get duration() {
      const d = this._switching ? NaN : this.audio.duration;
      if (Number.isFinite(d) && d > 0) return d;
      return this.current ? (this.current.durationMs || 0) / 1000 : 0;
    }

    get currentTime() {
      if (this._switching) return this._pendingSeek || 0;
      return this.audio.currentTime || 0;
    }

    get paused() {
      return this.audio.paused;
    }

    isCurrent(t) {
      return !!(t && this.current && String(t.id) === String(this.current.id));
    }

    _emitState() {
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = this.current ? (this.audio.paused ? 'paused' : 'playing') : 'none';
      }
      document.title = this.current ? `${this.current.title} — ${ui.artistsText(this.current)} · ReMusic` : 'ReMusic';
      bus.emit('player:state');
    }

    upcoming(limit = 150) {
      const out = [];
      for (let k = this.pos + 1; k < this.order.length && out.length < limit; k++) {
        out.push({ track: this.queue[this.order[k]], orderPos: k });
      }
      return out;
    }

    // ---------- Запуск воспроизведения ----------

    playList(tracks, startIndex = 0, context = null) {
      const list = (tracks || []).filter(Boolean);
      if (!list.length) return;
      let start = Math.max(0, Math.min(startIndex | 0, list.length - 1));
      if (!isPlayable(list[start])) {
        let idx = list.findIndex((t, i) => i >= start && isPlayable(t));
        if (idx < 0) idx = list.findIndex(isPlayable);
        if (idx < 0) {
          ui.toast('В этом списке нет доступных для прослушивания треков', 'error');
          return;
        }
        start = idx;
      }
      this._stopStation();
      this.queue = list.slice();
      this.context = context;
      if (this.shuffle) {
        const rest = this.queue.map((_, i) => i).filter((i) => i !== start);
        this.order = [start, ...shuffled(rest)];
        this.pos = 0;
      } else {
        this.order = this.queue.map((_, i) => i);
        this.pos = start;
      }
      bus.emit('player:queue');
      this._loadCurrent();
    }

    playShuffled(tracks, context = null) {
      const list = (tracks || []).filter(isPlayable);
      if (!list.length) return;
      if (!this.shuffle) {
        this.shuffle = true;
        settings.set('shuffle', true);
      }
      this.playList(list, Math.floor(Math.random() * list.length), context);
    }

    /** Догружает треки в текущую очередь, если она всё ещё из того же источника. */
    extendQueue(token, tracks) {
      if (!token || !this.context || this.context.token !== token || this.station) return;
      const have = new Set(this.queue.map((t) => String(t.id)));
      const fresh = (tracks || []).filter((t) => t && !have.has(String(t.id)));
      if (!fresh.length) return;
      for (const t of fresh) {
        this.queue.push(t);
        const qi = this.queue.length - 1;
        if (this.shuffle) {
          const at = this.pos + 1 + Math.floor(Math.random() * (this.order.length - this.pos));
          this.order.splice(at, 0, qi);
        } else {
          this.order.push(qi);
        }
      }
      bus.emit('player:queue');
    }

    playNext(tracks) {
      const list = [].concat(tracks).filter(isPlayable);
      if (!list.length) return;
      if (!this.current) {
        this.playList(list, 0, { type: 'custom', title: 'Очередь' });
        return;
      }
      list.forEach((t, k) => {
        this.queue.push(t);
        this.order.splice(this.pos + 1 + k, 0, this.queue.length - 1);
      });
      bus.emit('player:queue');
      ui.toast(list.length === 1 ? `«${list[0].title}» зазвучит следующим` : 'Треки добавлены следующими');
    }

    addToQueue(tracks) {
      const list = [].concat(tracks).filter(isPlayable);
      if (!list.length) return;
      if (!this.current) {
        this.playList(list, 0, { type: 'custom', title: 'Очередь' });
        return;
      }
      for (const t of list) {
        this.queue.push(t);
        this.order.push(this.queue.length - 1);
      }
      bus.emit('player:queue');
      ui.toast(list.length === 1 ? `«${list[0].title}» добавлен в очередь` : 'Треки добавлены в очередь');
    }

    removeFromQueue(orderPos) {
      if (orderPos === this.pos || orderPos < 0 || orderPos >= this.order.length) return;
      this.order.splice(orderPos, 1);
      if (orderPos < this.pos) this.pos--;
      bus.emit('player:queue');
    }

    clearUpcoming() {
      this.order = this.order.slice(0, this.pos + 1);
      bus.emit('player:queue');
    }

    jumpTo(orderPos) {
      if (orderPos < 0 || orderPos >= this.order.length) return;
      this.pos = orderPos;
      this._loadCurrent();
    }

    async _loadCurrent() {
      const track = this.queue[this.order[this.pos]];
      if (!track) return;
      if (track !== this.current) this._waveRepeatTrack = null;
      this._teardownKaraoke();
      if (this._mixJob) this._mixAbort();
      this._mixLogged = null;
      this._finishSession(false);
      if (!isPlayable(track)) {
        this.next(true);
        return;
      }
      const seq = ++this.loadSeq;
      this.current = track;
      if (this._tail) {
        // Хвост реверба прошлого трека звучит, пока грузится следующий; сухой сигнал вернём к обычному,
        // а уровень реверба опустим, когда новый трек реально зазвучит (или по таймеру — если не зазвучит).
        if (this._tailTimer) {
          clearTimeout(this._tailTimer);
          this._tailTimer = 0;
        }
        const g = this.graph;
        if (g) {
          const now = g.ctx.currentTime;
          g.dry.gain.cancelScheduledValues(now);
          g.dry.gain.setTargetAtTime(1 - Math.min(0.3, this._fxWet() * 0.4), now, 0.12);
        }
        this._tailTimer = setTimeout(() => {
          this._tailTimer = 0;
          this._tailRelease(1.2);
        }, (this.tails.size + 1.5) * 1000);
      }
      this._applyVolume();
      this.retry = 0;
      this.stream = null;
      this._pendingSeek = null;
      this.loading = true;
      this._hush(true);
      bus.emit('player:track', track);
      this._emitState();
      this._updateMediaSession();
      this._prefetchStation();
      await this._loadStream(track, seq, {});
    }

    /**
     * Пока ищется поток нового трека (подмену на другой платформе — до нескольких секунд),
     * прошлый трек не должен звучать. Громкость плеера при этом не трогаем.
     */
    _hush(on) {
      if (this._el) this._el.muted = !!on;
    }

    /** Поток нового трека так и не пришёл: прошлый трек (доигрывал без звука) останавливаем, иначе он зазвучит снова. */
    _dropStale() {
      const a = this.audio;
      try {
        a.pause();
        a.removeAttribute('src');
        a.load();
      } catch {
        /* ignore */
      }
      this._hush(false);
    }

    /** Где взять поток трека: офлайн-копия → подмена/другая платформа → поток Яндекса. */
    async _resolveStream(track, alive, quality = null) {
      let info = V.offline ? V.offline.streamFor(track) : null;
      if (info && V.replace && V.replace.release) V.replace.release();
      if (!info) info = V.replace ? await V.replace.streamFor(track, alive) : null;
      if (!info) {
        try {
          info = await V.call('streamUrl', lib.keyOf(track), quality || settings.get('quality'));
        } catch (e) {
          const alt = V.replace && alive() ? await V.replace.afterError(track, e, alive) : null;
          if (!alt) throw e;
          info = alt;
        }
      }
      return info;
    }

    async _loadStream(track, seq, { resumeAt = 0, quality = null, paused = false } = {}) {
      const alive = () => seq === this.loadSeq;
      try {
        const info = await this._resolveStream(track, alive, quality || null);
        if (!alive() || (info && info.stale)) return;
        this.stream = info;
        this._resumeAt = resumeAt;
        if (this._pendingSeek != null) {
          // Перемотали, пока искался поток (например, из уведомления) — применим после загрузки.
          if (!resumeAt) this._resumeAt = this._pendingSeek;
          this._pendingSeek = null;
        }
        // Скрытый плеер Spotify (полные треки) или обычный <audio>.
        this._useMedia(info.engine || null);
        this._hush(false);
        this.audio.src = info.url;
        this._applyRate();
        if (!paused) await this._playAudio();
        if (!resumeAt) this._startSession(track);
        if (info.preview && !this._previewWarned) {
          this._previewWarned = true;
          ui.toast('Без подписки Плюс доступны только 30-секундные фрагменты', 'info', 7000);
        }
        bus.emit('player:stream', info);
      } catch (e) {
        if (seq !== this.loadSeq) return;
        this._pendingSeek = null;
        this._dropStale();
        this.loading = false;
        this._emitState();
        ui.toast(`«${track.title}»: ${e.message}`, 'error', 6000);
        this._skipAfterError();
      }
    }

    /** Загрузить поток текущего трека заново (например, после подмены); пауза сохраняется. */
    async reloadStream() {
      const track = this.current;
      if (!track) return;
      const paused = this.audio.paused && !!this.audio.getAttribute('src');
      const seq = ++this.loadSeq;
      this._finishSession(false);
      this.stream = null;
      this._pendingSeek = null;
      this.retry = 0;
      this.loading = true;
      this._hush(true);
      this._emitState();
      bus.emit('player:stream', null);
      await this._loadStream(track, seq, { paused });
    }

    async _playAudio() {
      if (this.graph && this.graph.ctx.state === 'suspended') {
        try {
          await this.graph.ctx.resume();
        } catch {
          /* ignore */
        }
      }
      try {
        await this.audio.play();
        if (this.karaoke && this.karaoke.vocalEl) {
          this._syncVocal(true);
          this.karaoke.vocalEl.play().catch(() => {});
        }
      } catch (e) {
        if (e && e.name !== 'AbortError') console.warn('play()', e);
      }
    }

    async _onMediaError() {
      if (!this.current || !this.audio.getAttribute('src')) return;
      if (this.karaoke) this._teardownKaraoke();
      const track = this.current;
      const seq = this.loadSeq;
      const at = this.audio.currentTime || 0;
      // Офлайн-копия не читается — играем трек из сети (если она есть).
      if (this.stream && this.stream.offline && V.offline && V.offline.markBroken(track)) {
        this.retry = 0;
        await this._loadStream(track, seq, { resumeAt: at });
        return;
      }
      this.retry += 1;
      if (this.retry === 1) {
        // Ссылка могла устареть или кодек не поддерживается — запросим поток заново.
        await this._loadStream(track, seq, { resumeAt: at, quality: this.stream && this.stream.lossless ? 'high' : null });
        return;
      }
      if (this.retry === 2 && this.graph && !this.external) {
        this._dropGraph();
        ui.toast('Эквалайзер отключён: этот поток нельзя обработать', 'error');
        await this._loadStream(track, seq, { resumeAt: at, quality: 'high' });
        return;
      }
      this.loading = false;
      this._emitState();
      ui.toast(`Не удалось воспроизвести «${track.title}»`, 'error');
      this._skipAfterError();
    }

    _skipAfterError() {
      this.errorStreak += 1;
      if (this.errorStreak >= 4) {
        this.errorStreak = 0;
        ui.toast('Несколько треков подряд не воспроизвелись — воспроизведение остановлено', 'error', 7000);
        return;
      }
      const seq = this.loadSeq;
      setTimeout(() => {
        if (seq === this.loadSeq) this.next(true);
      }, 800);
    }

    // ---------- Управление ----------

    toggle() {
      if (!this.current) {
        if (this.queue.length) this._loadCurrent();
        return;
      }
      if (this.audio.paused) this.resume();
      else this.pause();
    }

    resume() {
      if (!this.current) return;
      if (!this.audio.getAttribute('src')) {
        this._loadCurrent();
        return;
      }
      // Если пауза ещё не успела сработать (хвост только начался) — отменяем её и играем дальше.
      this._tailRelease(0.35);
      this._playAudio();
    }

    pause() {
      this._pauseVocal();
      if (this._mixJob) this._mixAbort();
      // «Реверб на стыках»: при паузе звук не обрывается, а уходит в хвост реверба.
      if (this._canTail() && !this.audio.paused) {
        if (this._tail !== 'pause') {
          this._tailBegin('pause', 0.09);
          this._tailPauseTimer = setTimeout(() => {
            this._tailPauseTimer = 0;
            if (this._tail === 'pause') this.audio.pause();
          }, 320);
        }
        return;
      }
      this.audio.pause();
    }

    next(auto = false) {
      if (!this.queue.length) return;
      if (this.station && this._waveRepeatTrack) {
        this._waveRepeatTrack = null;
        this._emitState();
      }
      // Ручное переключение: играющий трек растворяется в ревербе, пока грузится следующий.
      if (!auto && !this._tail && !this.audio.paused) this._tailBegin('skip', 0.09);
      if (this.pos < this.order.length - 1) {
        this.pos += 1;
        this._loadCurrent();
        return;
      }
      if (this.station) {
        const st = this.station;
        this.loading = true;
        this._emitState();
        this._fetchStation().then(() => {
          if (this.station !== st) return;
          if (this.pos < this.order.length - 1) {
            this.pos += 1;
            this._loadCurrent();
          } else {
            this.loading = false;
            this._emitState();
            ui.toast('Не удалось получить следующие треки', 'error');
          }
        });
        return;
      }
      if (this.repeat === 'all' && this.order.length) {
        if (this.shuffle) this.order = shuffled(this.order);
        this.pos = 0;
        this._loadCurrent();
        return;
      }
      if (auto) {
        this._finishSession(true);
        this.audio.pause();
        try {
          this.audio.currentTime = 0;
        } catch {
          /* ignore */
        }
        this._emitState();
      }
    }

    prev() {
      if (!this.current) return;
      if (this.audio.currentTime > 4 || this.pos <= 0) {
        this.seek(0);
        return;
      }
      // Ручное переключение: играющий трек растворяется в ревербе, пока грузится предыдущий.
      if (!this._tail && !this.audio.paused) this._tailBegin('skip', 0.09);
      this.pos -= 1;
      this._loadCurrent();
    }

    seek(sec) {
      if (!this.current) return;
      // Перемотка вручную — хвост «растворения» и кроссфейд больше не нужны.
      if (this._tail) this._tailRelease(0.4);
      if (this._mixJob) this._mixAbort();
      const d = this.duration;
      if (this._switching) {
        this._pendingSeek = d > 1 ? clamp(sec, 0, d - 0.25) : Math.max(0, Number(sec) || 0);
        bus.emit('player:time');
        return;
      }
      try {
        this.audio.currentTime = clamp(sec, 0, d > 1 ? d - 0.25 : 0);
        if (this.karaoke) this._syncVocal(true);
      } catch {
        /* ignore */
      }
      if (this.session) this.session.lastTime = null;
      bus.emit('player:time');
    }

    seekBy(delta) {
      this.seek(this.currentTime + delta);
    }

    toggleShuffle() {
      if (this.station) {
        ui.toast('В режиме волны порядок треков подбирается автоматически');
        return;
      }
      this.shuffle = !this.shuffle;
      settings.set('shuffle', this.shuffle);
      if (this.queue.length && this.pos >= 0) {
        const cur = this.order[this.pos];
        if (this.shuffle) {
          const rest = this.order.filter((_, k) => k !== this.pos);
          this.order = [cur, ...shuffled(rest)];
          this.pos = 0;
        } else {
          this.order = this.queue.map((_, i) => i);
          this.pos = cur;
        }
        bus.emit('player:queue');
      }
      this._emitState();
    }

    get effectiveRepeat() {
      return this.station
        ? (this.current && this._waveRepeatTrack === this.current ? 'one' : 'off')
        : this.repeat;
    }

    cycleRepeat() {
      if (this.station) {
        this._waveRepeatTrack = this.effectiveRepeat === 'one' ? null : this.current;
        // Уже подготовленное смешивание не должно увести с повторяемого трека.
        if (this._mixJob) this._mixAbort();
        this._emitState();
        return;
      }
      this.repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off';
      settings.set('repeat', this.repeat);
      this._emitState();
    }

    _onEnded() {
      // «Смешивание треков»: следующий уже играет — просто становимся им.
      if (this._mixJob && this._mixJob.active) { this._mixPromote(); return; }
      if (this.station && this.effectiveRepeat === 'one') {
        // Тот же поток и сеанс: не двигаем очередь и не отправляем skip/trackStarted в ротор.
        this._tailRelease(0.5);
        this.seek(0);
        this._playAudio();
        return;
      }
      if (this.effectiveRepeat === 'one') {
        this._finishSession(true);
        this._tailRelease(0.5);
        this.seek(0);
        this._playAudio();
        this._startSession(this.current);
        return;
      }
      this._finishSession(true);
      // Хвост реверба доигрывает, пока грузится следующий трек (или затихает в конце очереди).
      if (this._tail === 'end' && this._canTail()) {
        this._tailTimer = setTimeout(() => {
          this._tailTimer = 0;
          this._tailRelease(1.2);
        }, (this.tails.size + 1.5) * 1000);
      }
      if (this.sleep && this.sleep.mode === 'track') {
        this.cancelSleep();
        ui.toast('Таймер сна: воспроизведение остановлено');
        this._emitState();
        return;
      }
      this.next(true);
    }

    _onTime() {
      if (this.karaoke) {
        if (!this.audio.paused && this._tail !== 'pause') {
          if (this.karaoke.vocalEl.paused) this.karaoke.vocalEl.play().catch(() => {});
          this._syncVocal();
        } else if (!this.karaoke.vocalEl.paused) {
          this.karaoke.vocalEl.pause();
        }
      }
      this._tailCheck();
      this._mixCheck();
      const s = this.session;
      if (s && !this.audio.paused) {
        const t = this.audio.currentTime;
        if (s.lastTime !== null) {
          const d = t - s.lastTime;
          if (d > 0 && d < 3) s.played += d;
        }
        s.lastTime = t;
      }
      const now = performance.now();
      if ('mediaSession' in navigator && now - this._lastPosUpdate > 1000) {
        this._lastPosUpdate = now;
        const d = this.duration;
        if (d > 0) {
          try {
            navigator.mediaSession.setPositionState({ duration: d, position: Math.min(this.currentTime, d), playbackRate: this.audio === this._el ? this.rate : 1 });
          } catch {
            /* ignore */
          }
        }
      }
      bus.emit('player:time');
    }

    // ---------- Статистика и фидбек волны ----------

    _startSession(track) {
      this.session = {
        track,
        playId: randomPlayId(),
        played: 0,
        lastTime: null,
        context: this.context,
        station: this.station,
        startedAt: Date.now(),
        done: false,
      };
      if (this.station) this._stationFeedback('trackStarted', track, undefined, this.station);
    }

    _finishSession(finished) {
      const s = this.session;
      if (!s || s.done) return;
      s.done = true;
      this.session = null;
      const t = s.track;
      const length = (t.durationMs || 0) / 1000;
      const played = length ? Math.min(s.played, length) : s.played;
      // Треки других платформ в Яндекс Музыку не отправляем.
      if (settings.get('reportPlays') && played >= 1 && !t.external) {
        V.call('playAudio', {
          trackId: String(t.id),
          albumId: lib.albumIdOf(t),
          playlistId: s.context && s.context.playlistId,
          from: fromOf(s.context),
          playId: s.playId,
          trackLengthSeconds: length,
          totalPlayedSeconds: played,
          endPositionSeconds: finished ? length : this.audio.currentTime || played,
        }).catch(() => {});
      }
      if (s.station) this._stationFeedback(finished ? 'trackFinished' : 'skip', t, played, s.station);
      // История прослушиваний ReMusic (history.js): «Итоги года», достижения, статистика.
      if (played >= 1) {
        const fx = this.fx || {};
        bus.emit('player:played', {
          track: t,
          played,
          length,
          finished: !!finished,
          context: s.context || null,
          station: s.station ? s.station.id : '',
          startedAt: s.startedAt || Date.now() - played * 1000,
          fx: {
            karaoke: !!(this.karaoke && String(this.karaoke.trackId) === String(t.id)),
            slowed: !!(fx.slowed && fx.slowed.on),
            nightcore: !!(fx.nightcore && fx.nightcore.on),
            e8d: !!(fx.e8d && fx.e8d.on),
            bass: !!(fx.bass && fx.bass.on),
            mix: !!(this.mix && this.mix.on),
            atmo: (V.atmo && V.atmo.current && V.atmo.current()) || '',
          },
        });
      }
    }

    // ---------- Радио и «Моя волна» ----------

    _newStation(stationId, title) {
      return {
        id: stationId,
        title: title || 'Радио',
        mode: null,
        batchId: null,
        sessionId: null,
        fetching: null,
        seen: new Set(),
        from: `desktop_win-radio-${String(stationId).replace(/[^a-z0-9]+/gi, '_')}`,
      };
    }

    async startStation(stationId, title) {
      const seq = ++this.loadSeq;
      this._stationReq++;
      this._finishSession(false);
      this.audio.pause();
      this.loading = true;
      this._emitState();
      const st = this._newStation(stationId, title);
      let tracks = [];
      let lastError = null;
      try {
        const r = await V.call('rotorTracks', stationId);
        tracks = this._stationTracks(r, st);
        st.mode = 'v1';
        st.batchId = (r && r.batchId) || null;
      } catch (e) {
        lastError = e;
      }
      if (!tracks.length) {
        try {
          const r = await V.call('rotorSessionNew', [stationId]);
          st.mode = 'v2';
          st.sessionId = r && r.radioSessionId;
          st.batchId = (r && r.batchId) || null;
          tracks = this._stationTracks(r, st);
        } catch (e) {
          lastError = e;
        }
      }
      if (seq !== this.loadSeq) return false;
      if (!tracks.length) {
        this.loading = false;
        this._emitState();
        ui.toast(`Не удалось запустить «${st.title}»${lastError ? ': ' + lastError.message : ''}`, 'error', 6000);
        return false;
      }
      this._playStation(st, tracks);
      return true;
    }

    _playStation(st, tracks) {
      this.station = st;
      this._waveRepeatTrack = null;
      this.queue = tracks;
      this.order = tracks.map((_, i) => i);
      this.pos = 0;
      this.context = { type: 'station', id: st.id, title: st.title };
      this._stationFeedback('radioStarted', null, undefined, st);
      bus.emit('player:queue');
      bus.emit('player:station', st);
      this._loadCurrent();
    }

    /**
     * «Обновить Мою волну»: новая подборка без треков, которые волна уже предлагала с запуска приложения;
     * первыми идут исполнители, которых в ней ещё не было. Текущий трек играет, пока подборка не готова.
     */
    refreshWave() {
      if (!this._waveRefresh) {
        this._waveRefresh = this._refreshWave().finally(() => {
          this._waveRefresh = null;
        });
      }
      return this._waveRefresh;
    }

    async _refreshWave() {
      const req = ++this._stationReq;
      const context = this.context;
      const st = this._newStation(WAVE, 'Моя волна');
      st.seen = new Set(this._waveTracks);
      if (this.current) st.seen.add(String(this.current.id));
      const heardArtists = new Set(this._waveArtists);
      const isNewArtist = (t) => !(t.artists || []).some((a) => heardArtists.has(String(a.id)));
      const offered = [];
      const fresh = [];
      let lastError = null;
      const take = (r) => {
        const items = ((r && r.sequence) || []).map((it) => it && (it.track || it)).filter((t) => t && t.id);
        offered.push(...items);
        st.batchId = (r && r.batchId) || st.batchId;
        fresh.push(...this._stationTracks(r, st));
        return items.length ? String(items[items.length - 1].id) : null;
      };

      // Без queue Яндекс отдаёт ту же подборку, поэтому каждый раз продолжаем с последнего трека.
      const last = this.isStation(WAVE) ? this.queue[this.order[this.order.length - 1]] : null;
      let after = last ? String(last.id) : undefined;
      try {
        for (let i = 0; i < 3 && fresh.filter(isNewArtist).length < 5; i++) {
          const next = take(await V.call('rotorTracks', WAVE, after));
          st.mode = 'v1';
          if (!next) break;
          after = next;
        }
      } catch (e) {
        lastError = e;
      }
      if (!fresh.length) {
        try {
          const r = await V.call('rotorSessionNew', [WAVE]);
          take(r);
          st.mode = 'v2';
          st.sessionId = r && r.radioSessionId;
        } catch (e) {
          lastError = e;
        }
      }
      // Пока ждали ответ, включили другую станцию, альбом или плейлист.
      if (req !== this._stationReq || context !== this.context) return false;

      let tracks = [...fresh.filter(isNewArtist), ...fresh.filter((t) => !isNewArtist(t))];
      if (!tracks.length && offered.length) {
        this._waveTracks.clear();
        this._waveArtists.clear();
        st.seen = new Set(this.current ? [String(this.current.id)] : []);
        tracks = this._stationTracks({ sequence: offered }, st);
        if (tracks.length) ui.toast('Новых треков пока нет — волна запущена заново');
      }
      if (!tracks.length) {
        ui.toast(`Не удалось обновить волну${lastError ? ': ' + lastError.message : ''}`, 'error', 6000);
        return false;
      }
      this._playStation(st, tracks);
      return true;
    }

    isStation(id) {
      return !!(this.station && this.station.id === id);
    }

    _stationTracks(r, st) {
      const seqList = (r && r.sequence) || [];
      const out = [];
      for (const item of seqList) {
        const t = item && (item.track || item);
        if (!t || !t.id) continue;
        const id = String(t.id);
        if (st.seen.has(id) || lib.isDisliked(t)) continue;
        st.seen.add(id);
        if (st.id === WAVE) {
          this._waveTracks.add(id);
          for (const a of t.artists || []) this._waveArtists.add(String(a.id));
        }
        out.push(t);
      }
      return out;
    }

    _fetchStation() {
      const st = this.station;
      if (!st) return Promise.resolve(0);
      if (st.fetching) return st.fetching;
      st.fetching = (async () => {
        try {
          let r;
          if (st.mode === 'v2') {
            const recent = this.order.slice(Math.max(0, this.pos - 4), this.pos + 1).map((qi) => lib.keyOf(this.queue[qi]));
            r = await V.call('rotorSessionTracks', st.sessionId, recent);
          } else {
            const last = this.queue[this.order[this.order.length - 1]];
            r = await V.call('rotorTracks', st.id, last ? String(last.id) : undefined);
          }
          if (this.station !== st) return 0;
          if (r && r.batchId) st.batchId = r.batchId;
          const fresh = this._stationTracks(r, st);
          for (const t of fresh) {
            this.queue.push(t);
            this.order.push(this.queue.length - 1);
          }
          if (fresh.length) bus.emit('player:queue');
          return fresh.length;
        } catch (e) {
          console.warn('station fetch failed', e);
          return 0;
        } finally {
          st.fetching = null;
        }
      })();
      return st.fetching;
    }

    _prefetchStation() {
      if (this.station && this.order.length - this.pos <= 3) this._fetchStation();
    }

    _stationFeedback(type, track, played, st) {
      if (!st) return;
      if (st.mode === 'v2') {
        if (!st.sessionId) return;
        const ev = { type };
        if (track) ev.trackId = lib.keyOf(track);
        if (played !== undefined) ev.totalPlayedSeconds = Math.round(played);
        if (type === 'radioStarted') ev.from = st.from;
        V.call('rotorSessionFeedback', st.sessionId, st.batchId, ev).catch(() => {});
      } else {
        V.call('rotorFeedback', st.id, type, {
          trackId: track ? String(track.id) : undefined,
          totalPlayedSeconds: played,
          batchId: st.batchId,
          from: type === 'radioStarted' ? st.from : undefined,
        }).catch(() => {});
      }
    }

    _stopStation() {
      this._stationReq++;
      if (!this.station) return;
      this.station = null;
      this._waveRepeatTrack = null;
      bus.emit('player:station', null);
    }

    // ---------- Таймер сна ----------

    setSleep(minutes) {
      this.cancelSleep(true);
      if (minutes === 'track') {
        this.sleep = { mode: 'track' };
      } else if (minutes > 0) {
        const ms = minutes * 60000;
        this.sleep = {
          mode: 'time',
          endAt: Date.now() + ms,
          timer: setTimeout(() => {
            this.sleep = null;
            this.pause();
            bus.emit('player:sleep');
            ui.toast('Таймер сна: воспроизведение остановлено');
          }, ms),
        };
      }
      bus.emit('player:sleep');
      if (this.sleep) {
        ui.toast(this.sleep.mode === 'track' ? 'Остановим после этого трека' : `Остановим через ${ui.count(minutes, 'минуту', 'минуты', 'минут')}`);
      }
    }

    cancelSleep(silent) {
      if (this.sleep && this.sleep.timer) clearTimeout(this.sleep.timer);
      this.sleep = null;
      if (!silent) bus.emit('player:sleep');
    }

    // ---------- Media Session (медиаклавиши, системный оверлей) ----------

    _setupMediaSession() {
      if (!('mediaSession' in navigator)) return;
      const ms = navigator.mediaSession;
      const set = (action, fn) => {
        try {
          ms.setActionHandler(action, fn);
        } catch {
          /* не поддерживается */
        }
      };
      set('play', () => this.resume());
      set('pause', () => this.pause());
      set('stop', () => this.pause());
      set('previoustrack', () => this.prev());
      set('nexttrack', () => this.next());
      set('seekbackward', (d) => this.seekBy(-((d && d.seekOffset) || 10)));
      set('seekforward', (d) => this.seekBy((d && d.seekOffset) || 10));
      set('seekto', (d) => {
        if (d && typeof d.seekTime === 'number') this.seek(d.seekTime);
      });
    }

    _updateMediaSession() {
      if (!('mediaSession' in navigator)) return;
      const t = this.current;
      if (!t) {
        navigator.mediaSession.metadata = null;
        return;
      }
      const art = ui.cover(ui.trackCover(t), 400);
      try {
        navigator.mediaSession.metadata = new window.MediaMetadata({
          title: ui.fullTitle(t),
          artist: ui.artistsText(t),
          album: (t.albums && t.albums[0] && t.albums[0].title) || '',
          artwork: art ? [{ src: art, sizes: '400x400', type: 'image/jpeg' }] : [],
        });
      } catch {
        /* ignore */
      }
    }
  }

  V.WAVE = WAVE;
  V.EQ_BANDS = EQ_BANDS;
  V.EQ_PRESETS = EQ_PRESETS;
  V.player = new Player();
})();
