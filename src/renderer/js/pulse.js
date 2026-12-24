'use strict';

/*
 * Цвет обложки и пульсация в такт музыке.
 *
 * V.color — основной цвет обложки играющего трека (для пульсации, «Авроры», летающего текста)
 * и помощники для цвета: перевод форматов и «осветление» слишком тёмных цветов.
 *
 * V.pulse — движок пульсации. «Бас и ударные» — общий детектор ударных (beat.js: бочка,
 * малый барабан, сетка темпа); «весь звук» и «голос» — анализатор спектра (Web Audio, см.
 * player.js) → энергия полосы → детектор долей с адаптивным порогом. Итог — яркость и масштаб
 * цветного свечения. Свечение можно подключить к любому слою
 * (фон главного окна, полноэкранный режим) через V.pulse.attach().
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;

  const PALETTE = [
    { id: 'red', label: 'Красный', color: '#ff3b4e' },
    { id: 'purple', label: 'Фиолетовый', color: '#8d5cff' },
    { id: 'pink', label: 'Розовый', color: '#ff6fb5' },
    { id: 'auto', label: 'Авто', color: null },
  ];
  const SOURCES = [
    ['bass', 'Бас и ударные'],
    ['full', 'Весь звук'],
    ['vocals', 'Голос и мелодия'],
  ];
  const AUTO_FALLBACK = '#f2a6cc'; // фирменный розовый — пока цвет обложки не известен
  const BASE = 0.1; // свечение в паузе и между долями
  const reducedMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // ---------- Цвет ----------

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let hue;
    if (max === r) hue = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) hue = (b - r) / d + 2;
    else hue = (r - g) / d + 4;
    return [hue * 60, sat, l];
  }

  const hslHex = (h, sat, l) => {
    const a = sat * Math.min(l, 1 - l);
    const f = (n) => {
      const k = (n + h / 30) % 12;
      const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(clamp(c, 0, 1) * 255).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
  };

  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    let x = m[1];
    if (x.length === 3) x = x.split('').map((c) => c + c).join('');
    const n = parseInt(x, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  /** Относительная яркость по WCAG (0 — чёрный, 1 — белый). */
  function luminance(hex) {
    const rgb = hexToRgb(hex);
    if (!rgb) return 0;
    const [r, g, b] = rgb.map((c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  /**
   * Цвет, который хорошо виден на тёмном фоне: никогда не чёрный и не слишком тёмный.
   * Тёмные цвета осветляются с сохранением оттенка, почти серые — становятся светло-серыми.
   */
  function ensureBright(hex, minLum = 0.32, fallback = '#f2f2f7') {
    const rgb = hexToRgb(hex);
    if (!rgb) return fallback;
    let [h, s, l] = rgbToHsl(...rgb);
    if (luminance(hex) >= minLum && l >= 0.45) return hslHex(h, s, l);
    if (s < 0.12) return hslHex(h, s, Math.max(l, 0.86));
    s = Math.max(s, 0.45);
    for (let i = 0; i < 40 && luminance(hslHex(h, s, l)) < minLum; i++) l = Math.min(0.92, l + 0.02);
    return hslHex(h, s, Math.max(l, 0.55));
  }

  /** Основной «живой» цвет картинки: гистограмма по оттенку с весом насыщенности. */
  function dominantColor(data) {
    const BINS = 24;
    const w = new Float64Array(BINS);
    const acc = Array.from({ length: BINS }, () => [0, 0, 0]);
    let total = 0;
    let gray = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      const [h, sat, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      total += 1;
      if (sat < 0.18 || l < 0.1 || l > 0.94) {
        gray += 1;
        continue;
      }
      const weight = sat * (1 - Math.abs(l - 0.55) * 1.3);
      if (weight <= 0) continue;
      const bin = Math.floor(h / (360 / BINS)) % BINS;
      w[bin] += weight;
      acc[bin][0] += h * weight;
      acc[bin][1] += sat * weight;
      acc[bin][2] += l * weight;
    }
    if (!total) return null;
    let best = 0;
    for (let i = 1; i < BINS; i++) if (w[i] > w[best]) best = i;
    // Почти чёрно-белая обложка — мягкий светлый цвет.
    if (w[best] < total * 0.02 || gray / total > 0.93) return '#d8d8e4';
    const hue = acc[best][0] / w[best];
    const sat = clamp(acc[best][1] / w[best], 0.55, 0.95);
    const l = clamp(acc[best][2] / w[best], 0.56, 0.68);
    return hslHex(hue, sat, l);
  }

  const colorCache = new Map();

  function coverColorOf(url) {
    if (!url) return Promise.resolve(null);
    if (colorCache.has(url)) return Promise.resolve(colorCache.get(url));
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      const done = (c) => {
        colorCache.set(url, c);
        if (colorCache.size > 300) colorCache.delete(colorCache.keys().next().value);
        resolve(c);
      };
      img.onload = () => {
        try {
          const N = 32;
          const cv = document.createElement('canvas');
          cv.width = N;
          cv.height = N;
          const g = cv.getContext('2d', { willReadFrequently: true });
          g.drawImage(img, 0, 0, N, N);
          done(dominantColor(g.getImageData(0, 0, N, N).data));
        } catch {
          done(null);
        }
      };
      img.onerror = () => done(null);
      img.src = url;
    });
  }

  // Цвет обложки играющего трека отслеживается всегда: он нужен нескольким функциям.
  let cover = { key: '', color: null };

  async function refreshCoverColor() {
    const t = V.player && V.player.current;
    const url = t ? ui.cover(ui.trackCover(t), 50) : null;
    const key = url || '';
    if (key === cover.key) return;
    cover = { key, color: cover.color };
    const c = await coverColorOf(url);
    if (cover.key !== key) return;
    cover.color = c;
    bus.emit('cover:color', c);
    bus.emit('pulse:cover-color', c);
    refreshColors();
  }

  V.color = {
    hexToRgb,
    rgbToHsl,
    hslHex,
    luminance,
    ensureBright,
    dominantColor,
    coverColorOf,
    cover: () => cover.color,
    refresh: refreshCoverColor,
  };

  // ---------- Пульсация ----------

  const colorFor = (id) => {
    const p = PALETTE.find((x) => x.id === (id || 'auto')) || PALETTE[3];
    if (p.color) return p.color;
    if (/^#[0-9a-f]{6}$/i.test(String(id || ''))) return id;
    return cover.color || AUTO_FALLBACK;
  };
  const mainColor = () => colorFor(settings.get('pulseColor'));

  /** Подключённые слои: { root, glow, color(), shown }. */
  const targets = new Set();
  let raf = 0;
  let freq = null;
  let prev = null;
  let source = settings.get('pulseSource') || 'bass';
  let strength = clamp((Number(settings.get('pulseStrength')) || 100) / 100, 0.3, 1.8);
  const s = { t: 0, fast: 0, slow: 0, hi: 0, lo: 1, armed: true, pulse: 0, level: 0, last: 0, flux: 0.02, beats: 0 };

  function ensureGlow(root) {
    let glow = root.querySelector(':scope > .pulse-glow');
    if (!glow) {
      glow = ui.h('div', { class: 'pulse-glow' });
      root.append(glow);
    }
    return glow;
  }

  function refreshColors() {
    for (const t of targets) t.root.style.setProperty('--pulse-color', t.color());
  }

  function show(intensity, beat) {
    const v = clamp(Math.round(intensity * strength * 200) / 200, 0, 1);
    const scale = reducedMotion.matches ? '' : `scale(${(1 + 0.05 * strength * beat).toFixed(4)})`;
    for (const t of targets) {
      if (v === t.shown) continue;
      t.shown = v;
      t.glow.style.opacity = String(t.base + (1 - t.base) * v);
      t.glow.style.transform = scale;
    }
  }

  // ---------- Анализ звука ----------

  const BANDS = { bass: [35, 170], full: [40, 12000], vocals: [250, 3800] };

  function bandEnergy(an) {
    if (!freq || freq.length !== an.frequencyBinCount) {
      freq = new Uint8Array(an.frequencyBinCount);
      prev = new Uint8Array(an.frequencyBinCount);
    }
    an.getByteFrequencyData(freq);
    const binHz = an.context.sampleRate / an.fftSize;
    const [fLo, fHi] = BANDS[source] || BANDS.bass;
    const lo = Math.max(1, Math.floor(fLo / binHz));
    const hi = Math.min(freq.length - 1, Math.max(lo + 1, Math.ceil(fHi / binHz)));
    let sum = 0;
    let peak = 0;
    let flux = 0;
    for (let i = lo; i <= hi; i++) {
      const v = freq[i];
      sum += v;
      if (v > peak) peak = v;
      const d = v - prev[i];
      if (d > 0) flux += d;
    }
    prev.set(freq);
    const n = hi - lo + 1;
    if (source === 'bass') return (0.6 * (sum / n) + 0.4 * peak) / 255;
    // Для всего звука и голоса важнее «атаки» — резкий рост спектра (spectral flux):
    // общий уровень громкой музыки почти не меняется, а каждая нота и удар дают всплеск.
    const f = flux / (n * 255);
    s.flux = Math.max(f, s.flux * 0.995, 0.004);
    return clamp(0.35 * (sum / n / 255) + 0.65 * (f / s.flux), 0, 1);
  }

  // «Бас и ударные»: вспышки от детектора ударных. Доли — ярко, слабые атаки между ними — едва заметно.
  let beatOff = null;
  function onBeat(ev) {
    let v = Math.pow(clamp((ev.strength - 0.3) / 0.7, 0, 1), 1.3);
    if (ev.kind === 'pred') v *= 0.8;
    else if (ev.onGrid) v = Math.min(1, v * 1.1);
    s.pulse = Math.max(s.pulse, 0.2 + 0.8 * v);
    s.beats += 1;
    kick();
  }
  function syncBeat() {
    const want = targets.size > 0 && source === 'bass' && !!V.beat && !hidden(); // свернули окно — не считаем
    if (want && !beatOff) beatOff = V.beat.on(onBeat);
    else if (!want && beatOff) {
      beatOff();
      beatOff = null;
    }
  }
  const hidden = () => V.perf ? V.perf.hidden : document.hidden;
  const beatMode = () => !!(beatOff && V.beat.active());

  function frame(now) {
    raf = 0;
    if (!targets.size || hidden()) return;
    const dt = s.t ? clamp((now - s.t) / 1000, 0.001, 0.1) : 1 / 60;
    s.t = now;
    const p = V.player;
    const playing = !!(p && p.audio && !p.audio.paused && !p.audio.ended);
    const an = playing ? p.analyser : null;

    let n = 0;
    const byBeat = an && beatMode();
    if (byBeat) {
      n = V.beat.level(); // уровень низов относительно громкости последних секунд
    } else if (an) {
      // Автоусиление: «потолок» и «пол» энергии подстраиваются под трек,
      // поэтому и тихие, и сильно сжатые громкие записи пульсируют одинаково заметно.
      const e = bandEnergy(an);
      s.hi = e > s.hi ? e : Math.max(e, s.hi - dt * 0.12);
      s.lo = e < s.lo ? e : Math.min(e, s.lo + dt * 0.05);
      n = clamp((e - s.lo) / Math.max(0.1, s.hi - s.lo), 0, 1);
    } else if (playing) {
      n = 0.35 + 0.25 * Math.max(0, Math.sin((now / 1000) * Math.PI * 2 / 1.9)); // анализ недоступен — «дыхание»
    }

    // Быстрая средняя — текущий удар, медленная — адаптивный порог; гистерезис отсекает дребезг.
    const quick = source === 'bass' ? 0.04 : 0.03;
    s.fast += (n - s.fast) * (1 - Math.exp(-dt / quick));
    s.slow += (n - s.slow) * (1 - Math.exp(-dt / 0.5));
    const over = s.fast - s.slow;
    if (over < 0.05) s.armed = true;
    const gap = source === 'bass' ? 180 : 140;
    if (an && !byBeat && s.armed && over > 0.15 && s.fast > 0.4 && now - s.last > gap) {
      s.pulse = Math.max(s.pulse, clamp(0.55 + over * 1.2, 0.55, 1));
      s.last = now;
      s.armed = false;
    }
    s.pulse *= Math.exp(-dt / (source === 'bass' ? 0.22 : 0.18));
    const target = an ? s.fast * (byBeat ? 0.45 : 0.6) : n;
    s.level += (target - s.level) * (1 - Math.exp(-dt / (target > s.level ? 0.05 : 0.3)));

    const intensity = clamp(0.7 * s.pulse + 0.3 * s.level, 0, 1);
    show(playing ? intensity : intensity * 0.9, s.pulse);

    // В паузе даём свечению погаснуть и останавливаем цикл, чтобы не тратить ресурсы.
    if (playing || s.pulse > 0.01 || s.level > 0.01) {
      raf = requestAnimationFrame(frame);
    } else {
      s.t = 0;
      show(0, 0);
    }
  }

  function kick() {
    if (targets.size && !raf && !hidden()) raf = requestAnimationFrame(frame);
  }

  /** Короткая вспышка — чтобы сразу увидеть выбранный цвет, даже когда музыка на паузе. */
  function flash() {
    if (!targets.size) return;
    s.pulse = Math.max(s.pulse, 0.9);
    kick();
  }

  /**
   * Подключить пульсирующее свечение к слою. root — контейнер (position: absolute/fixed),
   * opts.color() — цвет свечения, opts.base — яркость между долями. Возвращает функцию отключения.
   */
  function attach(root, opts = {}) {
    const t = { root, glow: ensureGlow(root), color: opts.color || mainColor, base: opts.base === undefined ? BASE : opts.base, shown: -1 };
    targets.add(t);
    root.style.setProperty('--pulse-color', t.color());
    t.glow.style.opacity = String(t.base);
    if (V.player) V.player.wantAnalyser(true);
    refreshCoverColor();
    syncBeat();
    kick();
    return () => {
      if (!targets.delete(t)) return;
      t.glow.style.opacity = '';
      t.glow.style.transform = '';
      syncBeat();
      if (!targets.size) {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        s.t = 0;
        if (V.player) V.player.wantAnalyser(false);
      }
    };
  }

  bus.on('settings', ({ key, value }) => {
    if (key === 'pulseColor') {
      refreshColors();
      flash();
    } else if (key === 'pulseSource') {
      source = value || 'bass';
      Object.assign(s, { hi: 0, lo: 1, fast: 0, slow: 0, flux: 0.02 });
      syncBeat();
      flash();
    } else if (key === 'pulseStrength') {
      strength = clamp((Number(value) || 100) / 100, 0.3, 1.8);
      for (const t of targets) t.shown = -1;
      flash();
    }
  });
  bus.on('player:state', kick);
  bus.on('player:track', () => {
    refreshCoverColor();
    kick();
  });
  const visibility = () => {
    syncBeat();
    if (hidden() && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
      s.t = 0;
    } else {
      kick();
    }
  };
  document.addEventListener('visibilitychange', visibility);
  bus.on('perf:visibility', visibility);

  V.pulse = {
    PALETTE,
    SOURCES,
    attach,
    flash,
    refreshColors,
    colorFor,
    color: mainColor,
    coverColor: () => cover.color,
    dominantColor,
    coverColorOf,
    active: () => targets.size > 0,
    state: () => {
      const first = targets.values().next().value;
      return {
        enabled: targets.size > 0,
        targets: targets.size,
        running: !!raf,
        analyser: !!(V.player && V.player.analyser),
        source,
        byBeat: beatMode(),
        beats: s.beats,
        beat: V.beat ? V.beat.state() : null,
        strength,
        pulse: s.pulse,
        level: s.level,
        slow: s.slow,
        fast: s.fast,
        color: mainColor(),
        opacity: first ? Number(first.glow.style.opacity) : 0,
      };
    },
  };
})();
