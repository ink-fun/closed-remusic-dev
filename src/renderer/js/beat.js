'use strict';

/*
 * Детектор ударных (долей) — общий для пульсации «Бас и ударные» и 8D «В бит».
 *
 * Раньше доли искались по сглаженному спектру низов раз в кадр анимации: частота кадров плавает
 * (60/120/144 Гц, в фоне — ноль), сглаживание «размазывало» удар, гистерезис не успевал
 * «перезарядиться», а малый барабан (2-я и 4-я доли) в низах почти не слышен — отсюда «через раз».
 *
 * Теперь звук после эквалайзера идёт в два отдельных анализатора без сглаживания:
 *  • «бочка и бас» — 35–150 Гц;  • «малый барабан и хлопки» — 1,8–6 кГц.
 * Каждые ~10 мс из них забираются только НОВЫЕ отсчёты (по времени аудиоконтекста, со сверкой
 * хвоста прошлого буфера) и обрабатываются непрерывно, как в аудиопотоке:
 *  1. Энергия в окне (24 мс для низов — длиннее периода 42 Гц, 10 мс для верхов) с шагом 5 мс.
 *  2. Атака = рост уровня (дБ) за 20/10 мс от «пола» на 15 дБ ниже недавнего пика (нота из тишины
 *     не выглядит сильнее удара). Порог адаптивный: медиана и разброс атак за 1,5 с плюс доля от силы
 *     недавних ударов; локальный максимум, «мёртвое время» 100 мс (более сильный удар — всё равно).
 *  3. Темп — автокорреляция атак обеих полос за 6 с (60–190 уд/мин). Если ритм найден уверенно,
 *     пропущенная доля достраивается по сетке (pred), удары помечаются «на доле» / «между долями».
 *
 * События: { kind: 'hit' | 'pred', band: 'low' | 'high', strength 0..1, t — время аудиоконтекста (с),
 * onGrid, confirm (тот же удар уже показан — только усилить), period, locked }.
 */
(function () {
  const V = window.V || (window.V = {});
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

  const HOP = 0.005; // с
  const FLOOR = Math.pow(10, -15 / 10); // «пол» для роста энергии: 15 дБ ниже пика
  const GATE_DB = 30; // удар не тише пика последних секунд на 30 дБ
  const BEAT_PREV = 4.5; // дБ — см. «биения» ниже
  const SAME = 0.04; // с — удар в обеих полосах сразу (бочка с «щелчком», бочка + малый) — одно событие

  /** Одна полоса: энергия → функция атак → адаптивный порог → удары. */
  class Band {
    constructor(core, name, sr, o) {
      this.core = core;
      this.name = name;
      this.sr = sr;
      this.hop = Math.max(32, Math.round(sr * HOP));
      this.hopSec = this.hop / sr;
      this.win = Math.max(this.hop * 2, Math.round(sr * o.win));
      this.rise = o.rise; // шагов, за которые меряется рост
      this.minRise = o.minRise;
      this.weight = o.weight;
      this.sq = new Float64Array(this.win);
      this.ev = new Float64Array(8);
      this.hist = new Float32Array(32); // уровни (дБ) за последние 160 мс
      this.medBuf = new Float32Array(Math.round(1.5 / this.hopSec));
      this.medSort = new Float32Array(this.medBuf.length);
      this.peakDecay = Math.pow(10, (-4 * this.hopSec) / 10); // пик спадает на 4 дБ/с
      this.reset();
    }

    reset() {
      this.sq.fill(0);
      this.si = 0;
      this.sum = 0;
      this.left = this.hop;
      this.n = 0;
      this.warm = Math.round(0.3 / this.hopSec); // окно ещё не заполнено — не срабатываем
      this.ev.fill(0);
      this.hist.fill(-120);
      this.peakE = 0;
      this.peak = -120;
      this.L = -120;
      this.level = 0;
      this.o = [0, 0, 0, 0, 0]; // атаки последних 5 шагов; o[2] — кандидат (2 шага «заглядывания»)
      this.oL = [-120, -120, -120, -120, -120];
      this.medBuf.fill(0);
      this.mi = 0;
      this.med = 0;
      this.q75 = 0;
      this.strong = 6;
      this.lastHit = -1e9;
      this.lastO = 0;
    }

    feed(x, from, to, tEnd) {
      const sq = this.sq;
      const win = this.win;
      const t0 = tEnd - (to - from) / this.sr;
      let si = this.si;
      let sum = this.sum;
      let left = this.left;
      for (let i = from; i < to; i++) {
        const v = x[i] * x[i];
        sum += v - sq[si];
        sq[si] = v;
        if (++si === win) si = 0;
        if (--left === 0) {
          left = this.hop;
          if (this.n % 4096 === 0) {
            sum = 0; // раз в ~20 с пересчитываем сумму целиком — без накопления погрешности
            for (let j = 0; j < win; j++) sum += sq[j];
          }
          this._step(Math.max(0, sum) / win, t0 + (i - from + 1) / this.sr);
        }
      }
      this.si = si;
      this.sum = sum;
      this.left = left;
    }

    _step(E, t) {
      const L = 10 * Math.log10(E + 1e-12);
      this.L = L;
      const ev = this.ev;
      const n = this.n++;
      let mn = ev[(n - 1) & 7];
      for (let j = 2; j <= this.rise; j++) mn = Math.min(mn, ev[(n - j) & 7]);
      ev[n & 7] = E;
      this.hist[n & 31] = L;
      this.peakE = Math.max(E, this.peakE * this.peakDecay);
      const F = this.peakE * FLOOR + 1e-12;
      const o = n < this.rise ? 0 : Math.max(0, 10 * Math.log10((E + F) / (mn + F)));
      const O = this.o;
      const OL = this.oL;
      O.shift();
      O.push(o);
      OL.shift();
      OL.push(L);

      this.peak = Math.max(L, this.peak - 4 * this.hopSec);
      const lvl = clamp((L - (this.peak - GATE_DB)) / GATE_DB);
      this.level += (lvl - this.level) * (lvl > this.level ? 0.5 : 0.04);
      this.strong = Math.max(4, this.strong * Math.exp(-this.hopSec / 3));

      const mb = this.medBuf;
      mb[this.mi] = o;
      this.mi = (this.mi + 1) % mb.length;
      if (n % 10 === 0) {
        const s = this.medSort;
        s.set(mb);
        s.sort();
        this.med = s[s.length >> 1];
        this.q75 = s[Math.floor(s.length * 0.75)];
      }
      this.core._odf(t, o * this.weight);

      if (this.warm > 0) {
        this.warm -= 1;
      } else {
        const c = O[2];
        if (c > 0 && c >= O[0] && c >= O[1] && c > O[3] && c >= O[4]) {
          const tc = t - 2 * this.hopSec;
          const thr = Math.max(this.minRise, this.med + 1.5 + 1.2 * (this.q75 - this.med), 0.35 * this.strong);
          const Lc = Math.max(OL[2], OL[3], OL[4]);
          // Не новый удар, а «биения» хвоста бочки с басом или откат компрессора: после провала уровень
          // лишь возвращается к недавнему (120–25 мс назад). Настоящий удар — не ниже недавнего минус 4,5 дБ.
          let prev = -120;
          for (let j = 7; j <= 26; j++) prev = Math.max(prev, this.hist[(n - j) & 31]);
          const free = tc - this.lastHit > 0.1 || c > 1.25 * this.lastO;
          // Верхняя полоса считается, только если она не тонет относительно низов (иначе щелчки и шум).
          const ref = this.name === 'high' ? this.core.low.peak - GATE_DB : -80;
          if (c > thr && Lc > this.peak - GATE_DB && Lc > -80 && Lc > ref && Lc > prev - BEAT_PREV && free) {
            this.lastHit = tc;
            this.lastO = c;
            this.strong = Math.max(this.strong, c);
            this.core._onset(this, tc, clamp(c / this.strong, 0.2, 1) * this.weight);
          }
        }
      }
      this.core._predict(t);
    }
  }

  class BeatCore {
    constructor(sampleRate) {
      this.sr = sampleRate;
      this.low = new Band(this, 'low', sampleRate, { win: 0.024, rise: 4, minRise: 2.5, weight: 1 });
      this.high = new Band(this, 'high', sampleRate, { win: 0.01, rise: 2, minRise: 3, weight: 0.85 });
      this.binSec = 0.01; // для темпа функция атак прореживается до 10 мс
      this.acLen = 600; // 6 с
      this.acBuf = new Float32Array(this.acLen);
      this.acX = new Float32Array(this.acLen);
      this.lagMin = Math.floor(0.316 / this.binSec);
      this.lagMax = Math.ceil(1.0 / this.binSec);
      this.ac = new Float32Array(this.lagMax + 2);
      this.reset(0);
    }

    reset(t = 0) {
      this.low.reset();
      this.high.reset();
      this.acBuf.fill(0);
      this.bin = -1;
      this.binVal = [0, 0];
      this.acFill = 0;
      this.nextTempo = t + 0.25;
      this.period = 0;
      this.cand = 0;
      this.conf = 0;
      this.locked = false;
      this.anchor = -1e9;
      this.missed = 0;
      this.offRun = 0;
      this.offAt = 0;
      this.gridStr = 0.7;
      this.predAt = -1e9;
      this.lastHit = -1e9;
      this.lastEv = -1e9;
      this.lastEvS = 0;
      this.hits = [];
      this.str = 0.7;
      this.time = t;
      this.out = [];
      this.stats = { hit: 0, pred: 0, low: 0, high: 0 };
      this.halfRun = 0;
      this.halfAt = -1e9;
      this.dblUntil = 0;
    }

    get level() {
      return this.low.level;
    }

    /** Обработать отсчёты полосы x[from..to); tEnd — время (с) конца куска. Возвращает новые события. */
    feed(x, from, to, tEnd, band = 'low') {
      this.out = [];
      (band === 'high' ? this.high : this.low).feed(x, from, to, tEnd);
      return this.out;
    }

    /**
     * Обе полосы за один вызов: куски по одному шагу (5 мс) по очереди — низы, верхи, низы…
     * Раньше сначала шла вся порция низов, потом та же порция верхов: время для темпа и сетки «откатывалось»
     * назад, и буфер атак стирал только что записанную бочку — темп считался почти по одним верхам,
     * сетка съезжала, детект работал «через раз». lo/hi — буферы одинаковой длины, оба заканчиваются в `to`.
     */
    feed2(lo, loFrom, hi, hiFrom, to, tEnd) {
      const all = [];
      const step = this.low.hop;
      for (let off = to - Math.min(loFrom, hiFrom); off > 0; off -= step) {
        const from = to - off;
        const end = Math.min(to, from + step);
        const tE = tEnd - (to - end) / this.sr;
        const lf = Math.max(loFrom, from);
        const hf = Math.max(hiFrom, from);
        this.out = [];
        if (end > lf) this.low.feed(lo, lf, end, tE);
        if (end > hf) this.high.feed(hi, hf, end, tE);
        for (const ev of this.out) all.push(ev);
      }
      this.out = all.sort((x, y) => x.t - y.t);
      return this.out;
    }

    _emit(kind, t, strength, extra) {
      this.stats[kind] += 1;
      this.out.push(Object.assign({ kind, t, strength: clamp(strength, 0.2, 1), period: this.period, locked: this.locked }, extra));
    }

    _odf(t, o) {
      const b = Math.floor(t / this.binSec);
      if (this.bin < 0) this.bin = b;
      if (b > this.bin) {
        const steps = Math.min(this.acLen, b - this.bin);
        for (let k = 1; k <= steps; k++) this.acBuf[(this.bin + k) % this.acLen] = 0;
        this.acFill += b - this.bin;
        this.bin = b;
      } else if (this.bin - b >= this.acLen) {
        return; // слишком старый отсчёт (перемотка/сброс) — в буфер не пишем
      }
      // b < bin: отсчёт другой полосы чуть раньше — дописываем в его ячейку, индекс назад не двигаем.
      const i = b % this.acLen;
      if (o > this.acBuf[i]) this.acBuf[i] = o;
      if (t >= this.nextTempo) {
        this.nextTempo = t + 0.25;
        this._tempo(t);
      }
    }

    _onset(band, t, strength) {
      this.stats[band.name] += 1;
      if (Math.abs(t - this.lastEv) < SAME) {
        // Тот же удар в другой полосе: только усиливаем уже показанную вспышку.
        if (strength > this.lastEvS) {
          this.lastEvS = strength;
          this._emit('hit', this.lastEv, strength, { band: band.name, onGrid: false, confirm: true });
        }
        return;
      }
      this.lastEv = t;
      this.lastEvS = strength;
      this.lastHit = Math.max(this.lastHit, t);
      const hits = this.hits;
      hits.push(t);
      while (hits.length && t - hits[0] > 4) hits.shift();
      const P = this.period;
      const base = { band: band.name };
      if (!this.locked || !P) {
        if (strength >= 0.5) {
          this.anchor = t;
          this.str += (strength - this.str) * 0.2;
        }
        this._emit('hit', t, strength, Object.assign(base, { onGrid: false }));
        return;
      }
      const k = Math.round((t - this.anchor) / P);
      const err = t - (this.anchor + k * P);
      const confirm = t - this.predAt < 0.25 * P;
      if (Math.abs(err) <= 0.2 * P && strength >= 0.3) {
        // На доле: подстраиваем сетку под настоящий удар.
        this.offRun = 0;
        this.missed = 0;
        if (this.dblUntil > t) this.dblUntil = t + 30;
        this.anchor = k <= 0 ? this.anchor + 0.7 * err : t;
        this.gridStr += (strength - this.gridStr) * 0.2;
        this.str += (strength - this.str) * 0.2;
        this._emit('hit', t, strength, Object.assign(base, { onGrid: true, confirm }));
        return;
      }
      // Сетка вдвое медленнее музыки (80 вместо 160 уд/мин): каждая вторая доля попадает ровно между
      // долями. Три таких удара подряд — удваиваем темп (если он остаётся в пределах 190 уд/мин).
      const ph = (t - this.anchor) / P - Math.floor((t - this.anchor) / P);
      if (Math.abs(ph - 0.5) < 0.12 && strength >= 0.5 && P / 2 >= this.lagMin * this.binSec) {
        this.halfRun = t - this.halfAt < 2.5 * P ? this.halfRun + 1 : 1;
        this.halfAt = t;
        if (this.halfRun >= 3) {
          this.halfRun = 0;
          this.offRun = 0;
          this.missed = 0;
          this.period = P / 2;
          this.cand = 0;
          this.anchor = t;
          this.dblUntil = t + 30;
          this._emit('hit', t, strength, Object.assign(base, { onGrid: true, confirm }));
          return;
        }
      }
      // Сильный удар мимо сетки дважды подряд в одной фазе — значит, сетка «уехала»: перестраиваемся.
      if (strength >= Math.max(0.6, this.gridStr * 1.1)) {
        const r = (t - this.offAt) / P;
        const same = this.offRun && Math.abs(r - Math.round(r)) < 0.2;
        this.offRun = same ? this.offRun + 1 : 1;
        this.offAt = t;
        if (this.offRun >= 2) {
          this.offRun = 0;
          this.missed = 0;
          this.anchor = t;
          this._emit('hit', t, strength, Object.assign(base, { onGrid: true }));
          return;
        }
      }
      this._emit('hit', t, strength, Object.assign(base, { onGrid: false, confirm }));
    }

    _predict(t) {
      if (t <= this.time) return;
      this.time = t;
      if (!this.locked || !this.period || this.anchor < -1e8) return;
      const P = this.period;
      const due = this.anchor + P;
      if (t < due + 0.12 * P) return; // ждём настоящий удар чуть дольше доли и только потом достраиваем
      if (t - due > 0.4 * P) {
        this.anchor = t - this.lastHit > 2 * P ? -1e9 : due; // долгая пауза/перемотка — ловим фазу заново
        return;
      }
      if (this.lastHit >= due - 0.2 * P) return;
      this.anchor = due;
      if (this.missed >= 4 || this.conf < 0.3 || this.level < 0.25 || t - this.lastHit > 3 * P) return;
      this.missed += 1;
      this.predAt = t;
      this.lastEv = t;
      this.lastEvS = this.str * 0.8;
      this._emit('pred', t, this.str * 0.8, { band: 'grid', onGrid: true });
    }

    _tempo(t) {
      const N = this.acLen;
      const fill = Math.min(this.acFill, N);
      const recent = this.hits.filter((h) => t - h < 4).length;
      if (fill < 300) return;
      const x = this.acX;
      const end = this.bin;
      let mean = 0;
      for (let i = 0; i < fill; i++) {
        const v = this.acBuf[(((end - fill + 1 + i) % N) + N) % N];
        x[i] = v;
        mean += v;
      }
      mean /= fill;
      let v0 = 0;
      for (let i = 0; i < fill; i++) {
        x[i] -= mean;
        v0 += x[i] * x[i];
      }
      if (v0 <= 1e-9 || recent < 3) {
        this.conf *= 0.5;
        if (this.locked && (recent < 2 || this.conf < 0.12)) this.locked = false;
        return;
      }
      v0 /= fill;
      const ac = this.ac;
      for (let lag = this.lagMin - 1; lag <= this.lagMax + 1; lag++) {
        let s = 0;
        for (let i = lag; i < fill; i++) s += x[i] * x[i - lag];
        ac[lag] = s / (fill - lag) / v0;
      }
      let best = 0;
      let bestS = -Infinity;
      for (let lag = this.lagMin; lag <= this.lagMax; lag++) {
        const a = ac[lag];
        if (a <= 0 || a < ac[lag - 1] || a < ac[lag + 1]) continue;
        const T = lag * this.binSec;
        const w = Math.exp(-0.5 * Math.pow(Math.log2(T / 0.5), 2)); // предпочтение 80–160 уд/мин
        if (a * w > bestS) {
          bestS = a * w;
          best = lag;
        }
      }
      if (!best) {
        this.conf *= 0.5;
        if (this.conf < 0.12) this.locked = false;
        return;
      }
      // Каждая вторая доля слабее — пик автокорреляции на двойном периоде выше, но доля короче:
      // берём половину, если там тоже выраженный пик.
      const half = Math.round(best / 2);
      if (half - 1 >= this.lagMin) {
        let h = half;
        for (const j of [half - 1, half + 1]) if (ac[j] > ac[h]) h = j;
        if (ac[h] >= 0.5 * ac[best] && ac[h] >= ac[h - 1] && ac[h] >= ac[h + 1]) best = h;
      }
      const a = ac[best - 1];
      const b = ac[best];
      const c = ac[best + 1];
      const d = a - 2 * b + c;
      let P = (best + (d < 0 ? clamp((0.5 * (a - c)) / d, -0.5, 0.5) : 0)) * this.binSec;
      // Темп недавно удвоен по ударам — автокорреляция не должна вернуть сетку вдвое медленнее.
      if (this.period && t < this.dblUntil && Math.abs(P / (2 * this.period) - 1) < 0.06) P /= 2;
      this.conf = b;
      const same = this.period && Math.abs(P - this.period) / this.period < 0.05;
      if (same) {
        this.period += (P - this.period) * 0.25;
        this.cand = 0;
      } else if (!this.period || !this.locked) {
        this.period = P;
      } else if (this.cand && Math.abs(P - this.cand) / this.cand < 0.05) {
        this.period = P; // новый темп подтвердился дважды подряд
        this.cand = 0;
      } else {
        this.cand = P;
      }
      const wasLocked = this.locked;
      this.locked = b >= (wasLocked ? 0.15 : 0.25) && recent >= (wasLocked ? 2 : 4);
      if (this.locked && !wasLocked) {
        this.missed = 0;
        this.offRun = 0;
        if (t - this.anchor > 1.5 * this.period) this.anchor = -1e9;
      }
    }
  }

  // ---------- Подключение к плееру ----------

  const listeners = new Set();
  const B = { g: null, taps: null, core: null, last: 0, timer: 0 };

  function chain(ctx, src, specs) {
    let node = src;
    const nodes = [];
    for (const [type, f] of specs) {
      const b = ctx.createBiquadFilter();
      b.type = type;
      b.frequency.value = f;
      b.Q.value = -3; // в Web Audio добротность фильтров НЧ/ВЧ — в дБ; −3 дБ ≈ Баттерворт
      node.connect(b);
      node = b;
      nodes.push(b);
    }
    const an = ctx.createAnalyser();
    an.fftSize = 4096;
    an.smoothingTimeConstant = 0;
    node.connect(an);
    nodes.push(an);
    return { an, nodes, buf: new Float32Array(an.fftSize), tail: new Float32Array(64), fresh: 0 };
  }

  function tap() {
    const p = V.player;
    const g = p && p.graph;
    if (!g || !g.ctx || !g.post) return false;
    if (B.g === g) return !!B.taps;
    B.g = g;
    B.taps = null;
    try {
      const ctx = g.ctx;
      const low = chain(ctx, g.post, [['highpass', 35], ['lowpass', 150], ['lowpass', 150]]);
      const high = chain(ctx, g.post, [['highpass', 1800], ['highpass', 1800], ['lowpass', 6000]]);
      g.beatNodes = low.nodes.concat(high.nodes);
      B.taps = { low, high };
      B.core = new BeatCore(ctx.sampleRate);
      B.last = 0;
      return true;
    } catch (e) {
      console.error('beat tap failed', e);
      return false;
    }
  }

  /** Сколько новых отсчётов в буфере анализатора: по времени контекста, со сверкой хвоста прошлого буфера. */
  function freshCount(tp, est) {
    const buf = tp.buf;
    const N = buf.length;
    const tail = tp.tail;
    const K = tail.length;
    const at = (d) => {
      const start = N - d - K;
      if (start < 0) return false;
      for (let i = 0; i < K; i += 1) if (buf[start + i] !== tail[i]) return false;
      return true;
    };
    for (const d of [est, est - 128, est + 128, est - 256, est + 256]) if (d >= 0 && d <= N - K && at(d)) return d;
    return Math.min(est, N);
  }

  function tick() {
    const p = V.player;
    if (!listeners.size) return stop();
    if (!p || !p.audio || p.audio.paused || !tap()) {
      B.last = 0;
      return;
    }
    const ctx = B.g.ctx;
    if (ctx.state !== 'running') {
      B.last = 0;
      return;
    }
    const now = ctx.currentTime;
    const { low, high } = B.taps;
    low.an.getFloatTimeDomainData(low.buf);
    high.an.getFloatTimeDomainData(high.buf);
    const keepTail = (tp) => tp.tail.set(tp.buf.subarray(tp.buf.length - tp.tail.length));
    if (!B.last) {
      B.last = now;
      keepTail(low);
      keepTail(high);
      return;
    }
    const est = Math.round((now - B.last) * ctx.sampleRate);
    B.last = now;
    if (est <= 0) return;
    const fl = freshCount(low, est);
    const fh = freshCount(high, est);
    keepTail(low);
    keepTail(high);
    const N = low.buf.length;
    if (fl <= 0 && fh <= 0) return;
    // Обе полосы по очереди кусками по 5 мс (см. feed2) — события и буфер темпа идут строго по времени.
    const events = B.core.feed2(low.buf, N - Math.max(0, fl), high.buf, N - Math.max(0, fh), N, now);
    if (!events.length) return;
    for (const ev of events) {
      for (const fn of listeners) {
        try {
          fn(ev);
        } catch (e) {
          console.error(e);
        }
      }
    }
  }

  function start() {
    if (!B.timer) B.timer = setInterval(tick, 10);
  }

  function stop() {
    clearInterval(B.timer);
    B.timer = 0;
    B.last = 0;
  }

  /** Подписаться на доли. Возвращает функцию отписки. */
  function on(fn) {
    listeners.add(fn);
    start();
    return () => {
      listeners.delete(fn);
      if (!listeners.size) stop();
    };
  }

  V.BeatCore = BeatCore;
  V.beat = {
    on,
    /** Уровень низов 0..1 относительно громкости последних секунд — для свечения между ударами. */
    level: () => (B.core && B.timer && B.taps ? B.core.level : 0),
    period: () => (B.core && B.core.locked ? B.core.period : 0),
    active: () => !!(B.timer && B.taps),
    reset: () => {
      if (B.core) B.core.reset(B.core.time);
      B.last = 0;
    },
    state: () => {
      const c = B.core;
      return c
        ? { running: !!B.timer, tapped: !!B.taps, locked: c.locked, bpm: c.period ? Math.round(60 / c.period) : 0, conf: +c.conf.toFixed(2), level: +c.level.toFixed(2), stats: Object.assign({}, c.stats), listeners: listeners.size }
        : { running: !!B.timer, tapped: false, listeners: listeners.size };
    },
  };
})();
