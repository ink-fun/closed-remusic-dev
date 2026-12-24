'use strict';

/*
 * Интро при запуске: камера смотрит в ночное небо, жёлтые звёзды падают на землю (холмы, деревья-грибы,
 * кусты), одна звезда летит прямо в камеру и перекрашивает кадр в цвет фона главного меню (mainBg.color),
 * превращается в цветок ReMusic, из него выходит название — и всё плавно уступает место меню.
 *
 * Играет поверх загружающегося приложения и ничего не задерживает: любой клик или клавиша плавно
 * пропускает его. Выключается в настройках (ключ intro), не играет при «уменьшении движения» и под
 * автотестами (navigator.webdriver). Звук — три коротких файла (sounds/), их запускает время самой заставки.
 * Сцена — один canvas 2D: тяжёлые слои (холмы, деревья)
 * рисуются один раз в небольшие буферы, в кадре только склейка и пара десятков светящихся точек.
 * Всё созданное освобождается по окончании.
 */
(function () {
  const V = window.V;
  const { settings, bus } = V;

  // ---------- Тайминг (секунды) ----------

  const T = {
    tiltA: 0.85, tiltB: 3.6, // камера опускается с неба на землю
    heroA: 1.3, heroStop: 3.1, // особенная звезда падает и зависает
    goA: 3.75, hit: 4.75, // летит в камеру
    orb: 5.4, // свет собрался в шар
    waveA: 4.55, waveB: 5.75, // волна цвета приложения
    bloomA: 5.3, // цветок раскрывается
    nameA: 6.25, nameB: 7.25, // выходит название
    leaveA: 9.4, leaveB: 10.2, // цветок и название уходят
    revealA: 9.7, revealB: 11.0, // появляется меню с фоном
  };
  const END = T.revealB;

  // ---------- Мелочи ----------

  const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
  const lerp = (a, b, k) => a + (b - a) * k;
  const prog = (t, a, b) => clamp01((t - a) / (b - a));
  const eOut = (k) => 1 - (1 - k) ** 3;
  const eIn = (k) => k * k * k;
  const eInOut = (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);
  const eSine = (k) => 0.5 - Math.cos(Math.PI * k) / 2;
  const eBack = (k) => {
    const c = 1.5;
    return k <= 0 ? 0 : k >= 1 ? 1 : 1 + (c + 1) * (k - 1) ** 3 + c * (k - 1) ** 2;
  };
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let x = a;
      x = Math.imul(x ^ (x >>> 15), x | 1);
      x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
  }
  const hexRgb = (hex) => {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-f])/i.exec(String(hex || '').trim());
    if (!m) return null;
    let s = m[1];
    if (s.length === 3) s = [...s].map((c) => c + c).join('');
    return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
  };
  const rgba = (c, a = 1) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a})`;
  const mixc = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];

  function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const l = (mx + mn) / 2;
    if (mx === mn) return [0, 0, l];
    const d = mx - mn;
    const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    const hh = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [hh / 6, s, l];
  }
  function hslToRgb([hh, s, l]) {
    const f = (n) => {
      const k = (n + hh * 12) % 12;
      const a = s * Math.min(l, 1 - l);
      return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
    };
    return [f(0), f(8), f(4)];
  }

  /** Цвет фона главного меню и его «тон» (тот же оттенок, но заметный) для перекраски кадра. */
  function appTone() {
    const cfg = settings.get('mainBg') || {};
    const hex = (V.ui && V.ui.safeColor && V.ui.safeColor(cfg.color)) || cfg.color;
    const [hh, s, l] = rgbToHsl(hexRgb(hex) || [43, 33, 64]);
    const tone = s < 0.06 ? hslToRgb([hh, 0, 0.5]) : hslToRgb([hh, Math.min(0.85, Math.max(0.42, s * 1.7)), 0.5]);
    // Под живым фоном окно тёмное, а mainBg.color — цвет его линий: кадр остаётся ночным и меняет только свет,
    // небо уходит в дальний оттенок той же палитры, что и сам фон.
    if (cfg.mode === 'anim') {
      const far = V.livebg && V.livebg.palette ? V.livebg.palette(hex)[2].map((v) => v * 255) : tone;
      const warm = (hh + 1 - 14 / 360) % 1; // как у самих линий: в темноте чистый жёлтый стал бы болотным
      return { base: hslToRgb([warm, Math.min(0.7, s), 0.13]), tone: s < 0.06 ? tone : hslToRgb([warm, Math.min(0.9, Math.max(0.5, s * 1.7)), 0.5]), far };
    }
    return { base: hslToRgb([hh, s, l]), tone, far: null };
  }

  // ---------- Палитра места (ночь из мультфильма: ультрамарин, индиго, дымка) ----------

  const P = {
    skyTop: [5, 6, 30], skyMid: [17, 20, 88], skyLow: [42, 48, 156], haze: [88, 94, 204],
    far: { base: [50, 54, 160], light: [88, 94, 208], dark: [32, 35, 118] },
    mid: { base: [32, 36, 130], light: [64, 70, 188], dark: [17, 19, 80] },
    near: { base: [21, 23, 94], light: [50, 55, 164], dark: [7, 8, 44] },
    star: [255, 196, 52], starCore: [255, 244, 200], pink: [242, 166, 204], pinkCore: [255, 236, 246],
  };

  // ---------- Рисование глиняных форм ----------

  /** «Мармеладка»: купол с почти отвесными боками (холмы, кроны). */
  function gumdrop(c, cx, top, w, bottom, round = 0.5) {
    const hw = w / 2;
    const r = Math.min(w * round, bottom - top);
    c.beginPath();
    c.moveTo(cx - hw, bottom);
    c.lineTo(cx - hw, top + r);
    c.bezierCurveTo(cx - hw, top + r * 0.3, cx - hw * 0.56, top, cx, top);
    c.bezierCurveTo(cx + hw * 0.56, top, cx + hw, top + r * 0.3, cx + hw, top + r);
    c.lineTo(cx + hw, bottom);
    c.closePath();
  }

  /** Матовая «глина»: мягкий свет сверху слева, тень снизу (без бликов). */
  function clay(c, cx, top, w, h, pal, ao = 0.55) {
    const g = c.createRadialGradient(cx - w * 0.22, top + Math.min(w, h) * 0.22, 0, cx - w * 0.05, top + h * 0.35, Math.max(w, h) * 0.9);
    g.addColorStop(0, rgba(pal.light));
    g.addColorStop(0.45, rgba(pal.base));
    g.addColorStop(1, rgba(pal.dark));
    c.fillStyle = g;
    c.fill();
    if (ao > 0) {
      const a = c.createLinearGradient(0, top + h * 0.45, 0, top + h);
      a.addColorStop(0, rgba(pal.dark, 0));
      a.addColorStop(1, rgba(pal.dark, ao));
      c.fillStyle = a;
      c.fill();
    }
  }

  function dome(c, cx, top, w, bottom, pal, round, ao) {
    gumdrop(c, cx, top, w, bottom, round);
    clay(c, cx, top, w, bottom - top, pal, ao);
  }

  function shadowBlob(c, cx, cy, rx, ry, a) {
    const g = c.createRadialGradient(cx, cy, 0, cx, cy, rx);
    g.addColorStop(0, `rgba(6,6,40,${a})`);
    g.addColorStop(1, 'rgba(6,6,40,0)');
    c.save();
    c.translate(cx, cy);
    c.scale(1, ry / rx);
    c.translate(-cx, -cy);
    c.fillStyle = g;
    c.beginPath();
    c.arc(cx, cy, rx, 0, Math.PI * 2);
    c.fill();
    c.restore();
  }

  function ball(c, cx, cy, r, pal) {
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    const g = c.createRadialGradient(cx - r * 0.38, cy - r * 0.42, 0, cx, cy, r * 1.05);
    g.addColorStop(0, rgba(pal.light));
    g.addColorStop(0.55, rgba(pal.base));
    g.addColorStop(1, rgba(pal.dark));
    c.fillStyle = g;
    c.fill();
  }

  function trunk(c, x, top, bottom, w, pal, bend = 0) {
    c.beginPath();
    c.moveTo(x - w * 0.62, bottom);
    c.quadraticCurveTo(x - w * 0.5 + bend, (top + bottom) / 2, x - w * 0.4 + bend, top);
    c.lineTo(x + w * 0.4 + bend, top);
    c.quadraticCurveTo(x + w * 0.5 + bend, (top + bottom) / 2, x + w * 0.62, bottom);
    c.closePath();
    const g = c.createLinearGradient(x - w, 0, x + w, 0);
    g.addColorStop(0, rgba(pal.dark));
    g.addColorStop(0.35, rgba(pal.light));
    g.addColorStop(1, rgba(pal.dark));
    c.fillStyle = g;
    c.fill();
  }

  /** Дерево-гриб: ствол и круглая шапка. */
  function mushroom(c, x, ground, h, capW, pal) {
    const capH = capW * 0.62;
    const capTop = ground - h;
    shadowBlob(c, x, ground, capW * 0.45, capW * 0.08, 0.5);
    trunk(c, x, capTop + capH * 0.6, ground, capW * 0.2, pal, capW * 0.02);
    // тень под шапкой
    shadowBlob(c, x, capTop + capH * 0.86, capW * 0.42, capW * 0.1, 0.55);
    c.beginPath();
    c.ellipse(x, capTop + capH * 0.55, capW / 2, capH * 0.55, 0, Math.PI, 0);
    c.ellipse(x, capTop + capH * 0.55, capW / 2, capH * 0.28, 0, 0, Math.PI);
    clay(c, x, capTop, capW, capH, pal, 0.35);
  }

  /** Дерево с поникшей фестончатой кроной: купол и два «подола» свисающих лепестков. */
  function droopTree(c, x, ground, h, crownW, pal) {
    const top = ground - h;
    const domeH = crownW * 0.42;
    shadowBlob(c, x, ground, crownW * 0.5, crownW * 0.09, 0.55);
    trunk(c, x, top + domeH * 0.8, ground, crownW * 0.15, pal, -crownW * 0.03);
    // тень кроны на стволе
    shadowBlob(c, x, top + domeH * 1.55, crownW * 0.2, crownW * 0.12, 0.6);
    const skirt = (w, y, n, len, shade) => {
      const rad = w / (n * 1.62);
      for (let i = 0; i < n; i++) {
        const k = n === 1 ? 0.5 : i / (n - 1);
        const xi = x - w / 2 + rad + k * (w - rad * 2);
        const drop = len * (0.78 + 0.22 * Math.sin(k * Math.PI));
        c.beginPath();
        c.ellipse(xi, y, rad * 1.1, drop, 0, 0, Math.PI * 2);
        clay(c, xi, y - drop * 0.2, rad * 2.2, drop * 1.2, shade, 0.6);
      }
    };
    const deep = { light: mixc(pal.base, pal.light, 0.5), base: mixc(pal.dark, pal.base, 0.55), dark: pal.dark };
    const midShade = { light: pal.light, base: pal.base, dark: mixc(pal.dark, pal.base, 0.3) };
    skirt(crownW * 1.04, top + domeH * 1.18, 8, domeH * 0.5, deep);
    skirt(crownW * 0.94, top + domeH * 0.96, 7, domeH * 0.42, midShade);
    // купол с фестончатым краем — одна форма, без шва
    const hw = crownW * 0.45;
    const by = top + domeH;
    const r = hw * 0.62;
    c.beginPath();
    c.moveTo(x - hw, by);
    c.lineTo(x - hw, top + r);
    c.bezierCurveTo(x - hw, top + r * 0.3, x - hw * 0.56, top, x, top);
    c.bezierCurveTo(x + hw * 0.56, top, x + hw, top + r * 0.3, x + hw, top + r);
    c.lineTo(x + hw, by);
    const n = 7;
    for (let i = n; i > 0; i--) {
      const xa = x - hw + (2 * hw * i) / n;
      const xb = x - hw + (2 * hw * (i - 1)) / n;
      c.quadraticCurveTo((xa + xb) / 2, by + domeH * 0.32, xb, by);
    }
    c.closePath();
    clay(c, x, top, crownW * 0.9, domeH * 1.15, { light: mixc(pal.light, [140, 150, 255], 0.12), base: pal.base, dark: mixc(pal.dark, pal.base, 0.25) }, 0.35);
  }

  /** Куст: одна комковатая форма из нескольких сплюснутых шаров. */
  function bush(c, x, ground, w, pal, rand) {
    shadowBlob(c, x, ground, w * 0.62, w * 0.11, 0.6);
    const n = 3 + Math.floor(rand() * 3);
    c.beginPath();
    let topY = ground;
    for (let i = 0; i < n; i++) {
      const k = i / (n - 1);
      const r = w * (0.2 + rand() * 0.08) * (1 - Math.abs(k - 0.5) * 0.7);
      const px = x - w / 2 + w * (0.12 + k * 0.76);
      const py = ground - r * 0.72;
      topY = Math.min(topY, py - r * 0.8);
      c.moveTo(px + r, py);
      c.ellipse(px, py, r, r * 0.8, 0, 0, Math.PI * 2);
    }
    clay(c, x, topY, w, ground - topY, pal, 0.5);
  }

  /** Плоский камешек на земле: низкий «глиняный» бугорок с тенью. */
  function pebble(c, x, y, w, pal) {
    shadowBlob(c, x, y, w * 0.6, w * 0.12, 0.5);
    dome(c, x, y - w * 0.2, w, y, { light: mixc(pal.base, pal.light, 0.6), base: pal.base, dark: pal.dark }, 0.5, 0.3);
  }

  function fog(c, w, y0, y1, color, a) {
    const g = c.createLinearGradient(0, y0, 0, y1);
    g.addColorStop(0, rgba(color, 0));
    g.addColorStop(1, rgba(color, a));
    c.fillStyle = g;
    c.fillRect(0, y0, w, y1 - y0);
  }

  // ---------- Сцена ----------

  const DEPTH = { sky: 0.3, far: 0.68, mid: 0.84, stars: 0.86, near: 1 };
  const LIFT = 1.06; // насколько камера смотрит вверх в начале (в высотах экрана)
  const MARGIN = 0.03; // запас по краям слоёв под медленный наезд камеры

  function makeCanvas(w, h) {
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(w));
    cv.height = Math.max(1, Math.round(h));
    return cv;
  }

  /** Слой земли: рисуется один раз в буфер, top — его верх в долях высоты экрана. */
  function layer(W, H, s, top, draw) {
    const mx = W * MARGIN;
    const cv = makeCanvas((W + mx * 2) * s, (H * (1 - top) + 2) * s);
    const c = cv.getContext('2d');
    c.setTransform(s, 0, 0, s, mx * s, -top * H * s);
    draw(c);
    return { cv, top, mx };
  }

  function buildScene(W, H, s) {
    const rand = rng(20251224);
    const X = (k) => k * W;
    const Y = (k) => k * H;
    const u = Math.min(W, H * 1.8); // масштаб предметов
    const Hh = (k) => k * Math.min(H, u * 0.5625); // высоты деревьев: на узком экране не вытягиваются
    const far = layer(W, H, s, 0.28, (c) => {
      dome(c, X(0.05), Y(0.3), u * 0.2, Y(1.05), P.far, 0.5, 0.2);
      dome(c, X(0.2), Y(0.37), u * 0.15, Y(1.05), P.far, 0.5, 0.2);
      dome(c, X(0.34), Y(0.45), u * 0.2, Y(1.05), P.far, 0.4, 0.2);
      dome(c, X(0.53), Y(0.46), u * 0.42, Y(1.05), P.far, 0.22, 0.2);
      dome(c, X(0.76), Y(0.39), u * 0.2, Y(1.05), P.far, 0.5, 0.2);
      dome(c, X(0.94), Y(0.32), u * 0.2, Y(1.05), P.far, 0.5, 0.2);
      mushroom(c, X(0.27), Y(0.47), Hh(0.07), u * 0.045, P.far);
      mushroom(c, X(0.66), Y(0.49), Hh(0.06), u * 0.04, P.far);
      fog(c, W, Y(0.36), Y(0.62), P.haze, 0.62);
      fog(c, W, Y(0.62), Y(1), P.haze, 0.25);
    });
    const mid = layer(W, H, s, 0.34, (c) => {
      dome(c, X(0.02), Y(0.55), u * 0.42, Y(1.05), P.mid, 0.26, 0.3);
      dome(c, X(0.36), Y(0.6), u * 0.34, Y(1.05), P.mid, 0.24, 0.3);
      dome(c, X(0.64), Y(0.58), u * 0.38, Y(1.05), P.mid, 0.25, 0.3);
      dome(c, X(0.97), Y(0.54), u * 0.4, Y(1.05), P.mid, 0.27, 0.3);
      mushroom(c, X(0.15), Y(0.58), Hh(0.19), u * 0.1, P.mid);
      mushroom(c, X(0.235), Y(0.6), Hh(0.12), u * 0.065, P.mid);
      mushroom(c, X(0.71), Y(0.6), Hh(0.15), u * 0.08, P.mid);
      bush(c, X(0.45), Y(0.63), u * 0.08, P.mid, rand);
      bush(c, X(0.56), Y(0.62), u * 0.06, P.mid, rand);
      fog(c, W, Y(0.5), Y(0.74), P.haze, 0.42);
      fog(c, W, Y(0.74), Y(1), P.haze, 0.18);
    });
    const near = layer(W, H, s, 0.26, (c) => {
      // земля: пологий холм через весь кадр
      c.beginPath();
      c.moveTo(-W * MARGIN, Y(0.79));
      c.bezierCurveTo(X(0.25), Y(0.71), X(0.6), Y(0.72), W * (1 + MARGIN), Y(0.77));
      c.lineTo(W * (1 + MARGIN), Y(1.02));
      c.lineTo(-W * MARGIN, Y(1.02));
      c.closePath();
      clay(c, X(0.35), Y(0.71), W * 1.2, H * 0.31, P.near, 0.6);
      droopTree(c, X(0.86), Y(0.8), Hh(0.5), u * 0.3, P.near);
      mushroom(c, X(0.06), Y(0.83), Hh(0.3), u * 0.13, P.near);
      bush(c, X(0.12), Y(0.9), u * 0.17, P.near, rand);
      bush(c, X(0.28), Y(0.83), u * 0.07, P.near, rand);
      bush(c, X(0.63), Y(0.8), u * 0.08, P.near, rand);
      bush(c, X(0.97), Y(0.92), u * 0.16, P.near, rand);
      bush(c, X(0.74), Y(0.86), u * 0.06, P.near, rand);
      for (const [px, py, pw] of [[0.34, 0.91, 0.05], [0.52, 0.95, 0.06], [0.7, 0.93, 0.04]]) pebble(c, X(px), Y(py), u * pw, P.near);
    });
    // Небесные точки и светлячки.
    const dots = [];
    for (let i = 0; i < 90; i++) dots.push({ x: rand(), y: lerp(-0.3, 0.5, rand()), r: 0.5 + rand() * 1.1, ph: rand() * 6.28, sp: 0.6 + rand() * 1.6 });
    const flies = [];
    for (let i = 0; i < 16; i++) flies.push({ x: 0.04 + rand() * 0.92, y: 0.56 + rand() * 0.36, ph: rand() * 6.28, sp: 0.3 + rand() * 0.5, r: 0.7 + rand() * 0.8 });
    // Падающие звёзды: старт в небе, приземление на землю (мировые координаты, глубина «stars»).
    const falls = [];
    for (let i = 0; i < 15; i++) {
      const t0 = 0.15 + i * 0.22 + rand() * 0.15;
      const x0 = 0.08 + rand() * 0.84;
      const xl = Math.min(0.97, Math.max(0.03, x0 + (rand() - 0.5) * 0.35));
      falls.push({ t0, d: 1.9 + rand() * 0.7, x0, y0: lerp(-0.62, -0.25, rand()), xl, yl: lerp(0.66, 0.93, rand()), bend: (rand() - 0.5) * 0.18, size: 0.7 + rand() * 0.5 });
    }
    const burst = [];
    for (let i = 0; i < 28; i++) burst.push({ a: (i / 28) * Math.PI * 2 + rand() * 0.2, v: 0.35 + rand() * 0.55, size: 0.5 + rand() * 0.9, pink: rand() < 0.6 });
    return { far, mid, near, dots, flies, falls, burst };
  }

  // Спрайты свечения: рисуются один раз, в кадре — только drawImage.
  function glowSprite(color, size = 128, core = 0) {
    const cv = makeCanvas(size, size);
    const c = cv.getContext('2d');
    const r = size / 2;
    const g = c.createRadialGradient(r, r, 0, r, r, r);
    if (core) g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(core || 0, rgba(color, 1));
    g.addColorStop(0.25, rgba(color, 0.45));
    g.addColorStop(0.6, rgba(color, 0.1));
    g.addColorStop(1, rgba(color, 0));
    c.fillStyle = g;
    c.fillRect(0, 0, size, size);
    return cv;
  }
  function sparkSprite(color, size = 128) {
    const cv = makeCanvas(size, size);
    const c = cv.getContext('2d');
    const r = size / 2;
    c.translate(r, r);
    c.fillStyle = rgba(color, 1);
    for (const [len, wid] of [[r * 0.98, r * 0.09], [r * 0.55, r * 0.06]]) {
      for (let q = 0; q < 4; q++) {
        c.save();
        c.rotate((q * Math.PI) / 2 + (len < r * 0.9 ? Math.PI / 4 : 0));
        c.beginPath();
        c.moveTo(0, -len);
        c.quadraticCurveTo(wid * 0.35, -wid * 0.35, wid, 0);
        c.lineTo(0, 0);
        c.closePath();
        c.fill();
        c.scale(-1, 1);
        c.beginPath();
        c.moveTo(0, -len);
        c.quadraticCurveTo(wid * 0.35, -wid * 0.35, wid, 0);
        c.lineTo(0, 0);
        c.closePath();
        c.fill();
        c.restore();
      }
    }
    return cv;
  }

  function vignetteSprite() {
    const cv = makeCanvas(320, 180);
    const c = cv.getContext('2d');
    const g = c.createRadialGradient(160, 96, 40, 160, 96, 200);
    g.addColorStop(0, 'rgba(4,3,20,0)');
    g.addColorStop(0.55, 'rgba(4,3,20,0.08)');
    g.addColorStop(1, 'rgba(4,3,20,0.55)');
    c.fillStyle = g;
    c.fillRect(0, 0, 320, 180);
    return cv;
  }

  // ---------- Цветок (тот же рисунок, что у иконки: V.panels.logoMark) ----------

  const PETALS = [[247.6, 176.4], [329.1, 223.5], [309.5, 315.5], [216, 325.3], [177.7, 239.4]];

  function buildFlower() {
    const wrap = document.createElement('div');
    wrap.className = 'intro-flower';
    const mark = V.panels && V.panels.logoMark ? V.panels.logoMark(100, 'intro-mark') : null;
    const svg = mark && mark.querySelector('svg');
    if (!svg) return null;
    const rect = svg.querySelector(':scope > rect');
    if (rect) rect.remove();
    const groups = [...svg.querySelectorAll(':scope > g')];
    const petals = [...(groups[0] ? groups[0].querySelectorAll('circle') : [])];
    const soft = svg.querySelector(':scope > g[clip-path]');
    const swirl = groups[groups.length - 1] !== soft ? groups[groups.length - 1] : null;
    const center = svg.querySelector(':scope > circle');
    mark.removeAttribute('style');
    wrap.append(mark);
    return { el: wrap, petals, soft, swirl, center };
  }

  function paintFlower(f, t) {
    const b = t - T.bloomA;
    f.petals.forEach((c, i) => {
      const k = clamp01((b - i * 0.07) / 0.8);
      const e = eOut(k);
      const ang = (-80 * (1 - e) * Math.PI) / 180;
      const [px, py] = PETALS[i] || [256, 256];
      const dx = (px - 256) * (0.25 + 0.75 * e);
      const dy = (py - 256) * (0.25 + 0.75 * e);
      c.setAttribute('cx', (256 + dx * Math.cos(ang) - dy * Math.sin(ang)).toFixed(2));
      c.setAttribute('cy', (256 + dx * Math.sin(ang) + dy * Math.cos(ang)).toFixed(2));
      c.setAttribute('r', (86 * eBack(k)).toFixed(2));
    });
    if (f.swirl) {
      const k = eOut(clamp01((b - 0.42) / 0.7));
      f.swirl.setAttribute('opacity', k.toFixed(3));
      f.swirl.setAttribute('transform', `rotate(${(-60 * (1 - k)).toFixed(2)} 256 256) translate(256 256) scale(${(0.6 + 0.4 * k).toFixed(3)}) translate(-256 -256)`);
    }
    if (f.soft) f.soft.setAttribute('opacity', clamp01((b - 0.75) / 0.5).toFixed(3));
    if (f.center) f.center.setAttribute('r', (18 * eBack(clamp01((b - 0.55) / 0.45))).toFixed(2));
  }

  // ---------- Проигрывание ----------

  let cur = null;
  const reducedMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  function enabled() {
    return settings.get('intro') !== false;
  }

  function appScreens() {
    return ['main-screen', 'login-screen'].map((id) => document.getElementById(id)).filter(Boolean);
  }

  // ---------- Звук ----------
  // Три файла на три момента: ночь со звёздами, полёт звезды в камеру, удар с цветком и названием. Каждый стартует
  // по времени заставки, а не по часам: даже если кадры подтормозили при загрузке, удар совпадёт со вспышкой.
  // Тональность — ре мажор: «Re» в названии это и есть нота ре.

  const CUES = [['night', 0], ['fly', T.goA], ['bloom', T.hit]];
  const FADE = 0.45; // за столько секунд звук уходит при пропуске

  /** Громкость как у музыки (квадратичная шкала плеера); 0 — без звука. */
  function soundLevel() {
    if (settings.get('introSound') === false || settings.get('muted')) return 0;
    const v = Number(settings.get('volume'));
    return Number.isFinite(v) ? clamp01(v) ** 2 : 0;
  }
  const musicOn = () => !!(V.player && V.player.audio && !V.player.paused);

  function openSound() {
    const level = soundLevel();
    if (!level || musicOn()) return null; // уже играет музыка — заставка молчит
    const cues = CUES.map(([name, at]) => {
      const a = new Audio(`sounds/intro-${name}.ogg`);
      a.preload = 'auto';
      a.volume = level;
      return { name, at, a, started: -1 };
    });
    // Окно свернули — картинка стоит, звук тоже.
    const off = bus.on('perf:visibility', (hidden) => {
      for (const c of cues) {
        if (c.started < 0 || c.a.ended) continue;
        if (hidden) c.a.pause();
        else c.a.play().catch(() => {});
      }
    });
    return { level, k: 1, fadeAt: -1, cues, offs: [off] };
  }

  function closeSound(snd) {
    if (!snd) return;
    for (const off of snd.offs) off();
    snd.offs = [];
    for (const c of snd.cues) {
      c.a.pause();
      c.a.removeAttribute('src');
      c.a.load();
    }
    snd.cues = [];
  }

  function paintSound(st, t) {
    const snd = st.sound;
    if (!snd) return;
    if (snd.fadeAt < 0 && (st.skipAt >= 0 || musicOn())) snd.fadeAt = t;
    if (snd.fadeAt >= 0) {
      snd.k = 1 - clamp01((t - snd.fadeAt) / FADE);
      for (const c of snd.cues) c.a.volume = snd.level * snd.k;
      if (snd.k <= 0) {
        closeSound(snd);
        st.sound = null;
      }
      return;
    }
    for (const c of snd.cues) {
      if (c.started >= 0 || t < c.at) continue;
      c.started = t;
      c.a.play().catch(() => {}); // нет звукового устройства — заставка идёт молча
    }
  }

  /** Заставка кончилась: последний аккорд дозвучит под меню и освободит файлы сам. */
  function releaseSound(st) {
    const snd = st.sound;
    st.sound = null;
    if (!snd) return;
    const tail = snd.cues.find((c) => c.name === 'bloom' && c.started >= 0 && !c.a.ended);
    if (!tail) {
      closeSound(snd);
      return;
    }
    tail.a.addEventListener('ended', () => closeSound(snd), { once: true });
    // Включили музыку, пока он звучит, — не мешаем.
    snd.offs.push(bus.on('player:state', () => { if (musicOn()) closeSound(snd); }));
  }

  /** Запуск интро. Возвращает Promise, который выполняется, когда меню снова видно. */
  function play() {
    if (cur) return cur.done;
    const body = document.body;
    const root = document.createElement('div');
    root.id = 'intro';
    root.className = 'intro';
    root.setAttribute('role', 'presentation');
    root.setAttribute('aria-label', 'Заставка ReMusic. Нажмите любую клавишу, чтобы пропустить');
    const canvas = document.createElement('canvas');
    canvas.className = 'intro-canvas';
    const lockup = document.createElement('div');
    lockup.className = 'intro-lockup';
    const flower = buildFlower();
    const name = document.createElement('div');
    name.className = 'intro-name';
    name.setAttribute('translate', 'no');
    const letters = [...'ReMusic'].map((ch) => {
      const sp = document.createElement('span');
      sp.textContent = ch;
      name.append(sp);
      return sp;
    });
    lockup.append(name);
    if (flower) lockup.append(flower.el);
    root.append(canvas, lockup);
    body.append(root);
    body.classList.add('intro-on');

    const st = {
      root, canvas, lockup, flower, name, letters,
      ctx: canvas.getContext('2d'),
      tone: appTone(),
      t: 0, last: 0, raf: 0, skipAt: -1, revealed: false, nameW: 0, nameH: 0,
      W: 0, H: 0, s: 1, scene: null, sprites: null,
    };
    st.done = new Promise((resolve) => { st.resolve = resolve; });
    st.sound = openSound();
    cur = st;

    st.sprites = {
      glow: glowSprite(P.star, 128, 0.04),
      pinkGlow: glowSprite(P.pink, 128, 0.04),
      vignette: vignetteSprite(),
      toneGlow: glowSprite(mixc(st.tone.tone, [255, 255, 255], 0.3), 128, 0.04),
      soft: glowSprite([255, 236, 200], 128),
      spark: sparkSprite([255, 226, 130], 128),
      pinkSpark: sparkSprite(P.pinkCore, 128),
    };
    resize(st);

    const onSkip = (e) => {
      if (e && e.type === 'keydown') {
        e.preventDefault();
        e.stopPropagation();
      }
      skip();
    };
    const onResize = () => resize(st);
    st.listeners = [
      [root, 'pointerdown', onSkip],
      [root, 'wheel', onSkip],
      [window, 'keydown', onSkip, true],
      [window, 'resize', onResize],
    ];
    for (const [el, ev, fn, cap] of st.listeners) el.addEventListener(ev, fn, cap ? { capture: true } : { passive: true });
    // Если окно долго не рисуется (свернуто), не держим приложение закрытым.
    st.guard = setInterval(() => {
      if (cur === st && performance.now() - st.startedAt > (END + 15) * 1000) finish(st);
    }, 2000);
    st.startedAt = performance.now();
    paint(st);
    st.raf = requestAnimationFrame((ts) => frame(st, ts));
    bus.emit('intro:start');
    return st.done;
  }

  function resize(st) {
    const W = Math.max(1, window.innerWidth);
    const H = Math.max(1, window.innerHeight);
    const dpr = window.devicePixelRatio || 1;
    // Не больше ~2,2 Мп: сцена мягкая, а цветок и название — векторные поверх.
    const s = Math.max(0.5, Math.min(dpr, 2, Math.sqrt(2.2e6 / (W * H))));
    if (st.scene && W === st.W && H === st.H && s === st.s) return;
    freeScene(st);
    st.W = W;
    st.H = H;
    st.s = s;
    st.canvas.width = Math.round(W * s);
    st.canvas.height = Math.round(H * s);
    st.scene = buildScene(W, H, s);
  }

  function freeScene(st) {
    if (!st.scene) return;
    for (const k of ['far', 'mid', 'near']) {
      const l = st.scene[k];
      l.cv.width = 0;
      l.cv.height = 0;
    }
    st.scene = null;
  }

  function frame(st, ts) {
    if (cur !== st) return;
    // Своё время: при подтормаживании загрузки интро замедляется, а не перескакивает кадры.
    const dt = st.last ? Math.min(0.05, Math.max(0, (ts - st.last) / 1000)) : 0;
    st.last = ts;
    st.t += dt;
    paintSound(st, st.t);
    paint(st);
    if (st.finished) return;
    st.raf = requestAnimationFrame((x) => frame(st, x));
  }

  /** Пропуск: всё уходит за полсекунды, меню появляется. */
  function skip() {
    const st = cur;
    if (!st || st.skipAt >= 0 || st.t >= T.leaveA) return;
    st.skipAt = st.t;
  }

  // Время этапов ухода с учётом пропуска.
  function exitTimes(st) {
    if (st.skipAt < 0) return { la: T.leaveA, lb: T.leaveB, ra: T.revealA, rb: T.revealB };
    const a = st.skipAt;
    return { la: a, lb: a + 0.4, ra: a + 0.08, rb: a + 0.75 };
  }

  function paint(st) {
    const t = st.t;
    const ex = exitTimes(st);
    drawScene(st, t);
    paintLockup(st, t, ex);
    // Уход сцены и появление меню с фоном.
    const r = prog(t, ex.ra, ex.rb);
    st.canvas.style.opacity = String(1 - eSine(r));
    if (t >= ex.ra && !st.revealed) {
      st.revealed = true;
      document.body.classList.remove('intro-on');
      st.root.style.pointerEvents = 'none';
      bus.emit('intro:reveal'); // живой фон (livebg.js) под заставкой стоял — пора рисовать
    }
    if (st.revealed) {
      const k = eOut(prog(t, ex.ra + (ex.rb - ex.ra) * 0.1, ex.rb));
      for (const el of appScreens()) {
        el.style.opacity = String(k);
        el.style.scale = String(1.035 - 0.035 * k);
      }
    }
    if (t >= ex.rb) finish(st);
  }

  function finish(st) {
    if (st.finished) return;
    st.finished = true;
    cancelAnimationFrame(st.raf);
    clearInterval(st.guard);
    for (const [el, ev, fn, cap] of st.listeners || []) el.removeEventListener(ev, fn, cap ? { capture: true } : undefined);
    document.body.classList.remove('intro-on');
    for (const el of appScreens()) {
      el.style.removeProperty('opacity');
      el.style.removeProperty('scale');
    }
    if (st.skipAt >= 0) closeSound(st.sound);
    else releaseSound(st);
    freeScene(st);
    for (const cv of Object.values(st.sprites || {})) {
      cv.width = 0;
      cv.height = 0;
    }
    st.canvas.width = 0;
    st.canvas.height = 0;
    st.root.remove();
    st.sprites = null;
    st.ctx = null;
    if (cur === st) cur = null;
    bus.emit('intro:end');
    st.resolve();
  }

  // ---------- Кадр сцены ----------

  function drawScene(st, t) {
    const { ctx: c, W, H, s, scene, sprites } = st;
    if (!c || !scene) return;
    c.setTransform(s, 0, 0, s, 0, 0);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    // Медленный наезд камеры.
    const z = 1 + 0.035 * eSine(clamp01(t / END));
    c.translate(W / 2, H * 0.55);
    c.scale(z, z);
    c.translate(-W / 2, -H * 0.55);

    const k = eInOut(prog(t, T.tiltA, T.tiltB));
    const U = (1 - k) * LIFT * H; // насколько кадр поднят к небу
    const sy = (wy, depth) => wy * H + U * depth;

    // Небо.
    const g = c.createLinearGradient(0, sy(-0.32, DEPTH.sky), 0, sy(0.62, DEPTH.sky));
    g.addColorStop(0, rgba(P.skyTop));
    g.addColorStop(0.45, rgba(P.skyMid));
    g.addColorStop(0.85, rgba(P.skyLow));
    g.addColorStop(1, rgba(P.haze));
    c.fillStyle = g;
    c.fillRect(-W * 0.1, -H * 0.1, W * 1.2, H * 1.2);

    c.globalCompositeOperation = 'lighter';
    for (const d of scene.dots) {
      const a = 0.35 + 0.35 * Math.sin(d.ph + t * d.sp);
      c.globalAlpha = a;
      const y = sy(d.y, DEPTH.sky);
      const r = d.r * 3.2;
      c.drawImage(sprites.soft, d.x * W - r, y - r, r * 2, r * 2);
    }
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';

    // Земля: три слоя с параллаксом.
    for (const [key, depth] of [['far', DEPTH.far], ['mid', DEPTH.mid], ['near', DEPTH.near]]) {
      const l = scene[key];
      const y = sy(l.top, depth);
      if (y > H * 1.1) continue;
      c.drawImage(l.cv, -l.mx, y, l.cv.width / s, l.cv.height / s);
    }

    // Светлячки на земле (появляются вместе с землёй). Ореол — обычным наложением, чтобы остался жёлтым.
    const fliesA = prog(t, T.tiltA + 1.2, T.tiltB);
    if (fliesA > 0) {
      for (const f of scene.flies) {
        const x = (f.x + Math.sin(t * f.sp + f.ph) * 0.012) * W;
        const y = sy(f.y + Math.cos(t * f.sp * 1.3 + f.ph) * 0.01, DEPTH.mid);
        const a = fliesA * (0.5 + 0.4 * Math.sin(t * 2.2 * f.sp + f.ph));
        star(c, sprites, x, y, f.r * 0.9, a, null);
      }
    }

    // Падающие звёзды: золотой хвост и искра.
    for (const f of scene.falls) {
      const p = (t - f.t0) / f.d;
      if (p < 0) continue;
      if (p < 1) {
        const [x, y] = fallPos(f, p, W, H, sy);
        const [tx, ty] = fallPos(f, Math.max(0, p - 0.12), W, H, sy);
        streak(c, tx, ty, x, y, 3.2 * f.size, 0.85);
        star(c, sprites, x, y, f.size * 1.5, 1, t * 1.5 + f.t0);
      } else {
        // приземлилась: вспышка, затем тихо светится в траве
        const [x, y] = fallPos(f, 1, W, H, sy);
        const after = t - (f.t0 + f.d);
        const flash = Math.max(0, 1 - after / 0.5);
        const a = 0.6 + 0.25 * Math.sin(t * 2 + f.t0 * 5);
        star(c, sprites, x, y, f.size * (1.1 + flash * 1.6), Math.min(1, a + flash), null);
      }
    }
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;


    // Перекраска в тон приложения: волна от центра, где звезда «ударила» в камеру.
    c.setTransform(s, 0, 0, s, 0, 0);
    const wv = eOut(prog(t, T.waveA, T.waveB));
    if (wv > 0) {
      const diag = Math.hypot(W, H);
      const R = wv * diag * 0.75;
      const soft = diag * 0.22;
      const cx = W / 2;
      const cy = H * 0.47;
      const inner = Math.max(0, R - soft);
      const grad = (col, a) => {
        const gg = c.createRadialGradient(cx, cy, inner, cx, cy, R + 1);
        gg.addColorStop(0, rgba(col, a));
        gg.addColorStop(1, rgba(col, 0));
        return gg;
      };
      const fillAll = (style) => {
        c.fillStyle = style;
        c.fillRect(0, 0, W, H);
      };
      // внутри волны — заливка до краёв
      // градиент внутри начального круга заливает его первым цветом — волна сплошная до края
      const full = (col, a) => fillAll(grad(col, a));
      c.globalCompositeOperation = 'color';
      full(st.tone.tone, 1);
      if (st.tone.far) {
        const sky = c.createLinearGradient(0, 0, 0, H * 0.75);
        sky.addColorStop(0, rgba(st.tone.far, 0.9 * wv * wv));
        sky.addColorStop(1, rgba(st.tone.far, 0));
        fillAll(sky);
      }
      c.globalCompositeOperation = 'source-over';
      full(st.tone.base, 0.5);
      // мягкий свет на краю волны
      c.globalCompositeOperation = 'lighter';
      const ring = c.createRadialGradient(cx, cy, inner, cx, cy, R + soft * 0.3);
      ring.addColorStop(0, rgba(st.tone.tone, 0));
      ring.addColorStop(0.7, rgba(mixc(st.tone.tone, [255, 255, 255], 0.5), 0.16 * (1 - wv)));
      ring.addColorStop(1, rgba(st.tone.tone, 0));
      fillAll(ring);
      c.globalCompositeOperation = 'source-over';
    }

    // Виньетка — глубина кадра.
    c.globalAlpha = 1;
    c.drawImage(sprites.vignette, 0, 0, W, H);
    // Особенная звезда — поверх перекраски: её свет и есть новый цвет кадра, его не «стирает» волной.
    c.save();
    c.translate(W / 2, H * 0.55);
    c.scale(z, z);
    c.translate(-W / 2, -H * 0.55);
    drawHero(st, c, t, sy);
    c.restore();
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    // Свечение и искры вокруг цветка — уже в тоне приложения.
    drawBloomLight(st, c, t);
  }

  function drawGlow(c, sprite, x, y, r, a) {
    if (a <= 0.003 || r <= 0) return;
    c.globalAlpha = Math.min(1, a);
    c.drawImage(sprite, x - r, y - r, r * 2, r * 2);
  }
  function drawSpark(c, sprite, x, y, r, rot, a) {
    if (a <= 0.003) return;
    c.save();
    c.globalAlpha = Math.min(1, a);
    c.translate(x, y);
    c.rotate(rot);
    c.drawImage(sprite, -r, -r, r * 2, r * 2);
    c.restore();
  }

  /** Жёлтая звезда/светлячок: тёплый ореол, светлое ядро и (если rot задан) четырёхлучевая искра. */
  function star(c, sp, x, y, size, a, rot) {
    if (a <= 0.003) return;
    c.globalCompositeOperation = 'source-over';
    drawGlow(c, sp.glow, x, y, 16 * size, a * 0.6);
    c.globalCompositeOperation = 'lighter';
    drawGlow(c, sp.soft, x, y, 4.5 * size, a);
    if (rot !== null) drawSpark(c, sp.spark, x, y, 9 * size, rot, a);
    c.globalCompositeOperation = 'source-over';
  }

  function streak(c, x0, y0, x1, y1, w, a) {
    const g = c.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, rgba(P.star, 0));
    g.addColorStop(1, rgba(P.star, a));
    c.globalAlpha = 1;
    c.strokeStyle = g;
    c.lineWidth = w;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(x0, y0);
    c.lineTo(x1, y1);
    c.stroke();
  }

  function fallPos(f, p, W, H, sy) {
    const e = eSine(p) * 0.35 + p * p * 0.65; // разгон, как у падающего тела
    const x = lerp(f.x0, f.xl, e) + Math.sin(e * Math.PI) * f.bend;
    const wy = lerp(f.y0, f.yl, e);
    return [x * W, sy(wy, DEPTH.stars)];
  }

  /** Где особенная звезда на экране и какого она размера (м — множитель приближения). */
  function heroState(st, t, sy) {
    const { W, H } = st;
    const k = eOut(prog(t, T.heroA, T.heroStop));
    const wx = lerp(0.47, 0.63, k);
    const wy = lerp(-0.6, 0.2, k);
    let x = wx * W;
    let y = sy(wy, DEPTH.stars) + Math.sin(t * 2.4) * H * 0.006 * prog(t, T.heroStop - 0.4, T.heroStop);
    let m = 1 + 1.3 * eInOut(prog(t, T.heroA + 0.9, T.heroStop + 0.4));
    const cx = W / 2;
    const cy = H * 0.47;
    if (t >= T.goA) {
      const p = prog(t, T.goA, T.hit);
      const e = eInOut(p);
      x = lerp(x, cx, e);
      y = lerp(y, cy, e);
      m *= 1 / (1 - 0.975 * eIn(p)); // перспектива: звезда летит прямо в объектив
    }
    if (t >= T.hit) {
      const p = eOut(prog(t, T.hit, T.orb));
      x = cx;
      y = cy;
      m = Math.exp(lerp(Math.log(2.3 * 40), Math.log(3.2), p));
    }
    return { x, y, m };
  }

  function drawHero(st, c, t, sy) {
    if (t < T.heroA || t > T.bloomA + 1.4) return;
    const { sprites, W, H } = st;
    const { x, y, m } = heroState(st, t, sy);
    // по пути в камеру свет звезды становится цветом приложения, потом — розовым, как цветок
    const toneK = eSine(prog(t, T.goA + 0.2, T.hit - 0.05));
    const pink = eSine(prog(t, T.hit + 0.1, T.orb));
    const appear = prog(t, T.heroA, T.heroA + 0.4);
    const fadeOut = 1 - prog(t, T.bloomA + 0.1, T.bloomA + 0.9);
    const pulse = 1 + 0.12 * Math.sin(t * 7) * prog(t, T.heroStop - 0.6, T.heroStop) * (1 - prog(t, T.goA, T.goA + 0.3));
    const a = appear * fadeOut;
    // хвост, пока падает
    if (t < T.heroStop) {
      const pt = heroState(st, Math.max(T.heroA, t - 0.16), sy);
      streak(c, pt.x, pt.y, x, y, 5 * m, a * 0.9 * (1 - prog(t, T.heroStop - 0.5, T.heroStop)));
    }
    const big = Math.min(1, m / 30);
    c.globalCompositeOperation = 'source-over';
    drawGlow(c, sprites.glow, x, y, 46 * m * pulse, a * (1 - toneK) * 0.85);
    drawGlow(c, sprites.pinkGlow, x, y, 46 * m * pulse, a * pink);
    c.globalCompositeOperation = 'lighter';
    drawGlow(c, sprites.toneGlow, x, y, 46 * m * pulse, a * toneK * (1 - pink) * (0.95 - big * 0.45));
    // кольцо-пульс, когда звезда «выделилась»
    const ringP = prog(t, T.heroStop - 0.3, T.goA + 0.2);
    if (ringP > 0 && ringP < 1) {
      c.globalAlpha = (1 - ringP) * 0.5 * a;
      c.strokeStyle = rgba(P.star, 1);
      c.lineWidth = 2;
      c.beginPath();
      c.arc(x, y, 16 + ringP * 70, 0, Math.PI * 2);
      c.stroke();
    }
    drawSpark(c, toneK > 0.5 ? sprites.pinkSpark : sprites.spark, x, y, 20 * Math.min(m, 12) * pulse, t * 0.9, a * (1 - clamp01((m - 4) / 6)) * (t > T.hit ? 0 : 1));
    if (t > T.hit) drawSpark(c, sprites.pinkSpark, x, y, 26 * pink, t * 0.9, a * pink);
    // ядро: тёплое у звезды, розовое у будущего цветка; сжимается, когда раскрываются лепестки
    const core = 1 - prog(t, T.bloomA, T.bloomA + 0.6);
    drawGlow(c, sprites.soft, x, y, 9 * Math.min(m, 12), a * (1 - toneK));
    drawGlow(c, sprites.pinkGlow, x, y, 9 * Math.min(m, 12) * (0.6 + 0.4 * core), a * toneK * (0.5 + 0.5 * core));
    // вспышка на весь кадр в момент «удара»
    const flash = Math.max(0, 1 - Math.abs(t - T.hit) / 0.32);
    if (flash > 0) {
      c.globalCompositeOperation = 'lighter';
      c.globalAlpha = 0.34 * eSine(flash) * fadeOut;
      c.fillStyle = rgba(mixc(st.tone.tone, [255, 255, 255], 0.25), 1);
      c.fillRect(-W, -H, W * 3, H * 3);
    }
  }

  function drawBloomLight(st, c, t) {
    if (t < T.bloomA - 0.2) return;
    const { W, H, sprites } = st;
    const ex = exitTimes(st);
    const lock = lockupPos(st, t);
    const fade = 1 - prog(t, ex.la, ex.lb);
    const F = st.F;
    c.globalCompositeOperation = 'lighter';
    // мягкий ореол за цветком, «дышит»
    const halo = prog(t, T.bloomA - 0.2, T.bloomA + 0.6) * fade;
    const breathe = 1 + 0.06 * Math.sin(t * 1.8);
    drawGlow(c, sprites.pinkGlow, lock.fx, lock.fy, F * 1.25 * breathe, 0.42 * halo);
    drawGlow(c, sprites.soft, lock.fx, lock.fy, F * 0.7, 0.12 * halo);
    // искры, разлетающиеся при раскрытии
    const b = t - (T.bloomA + 0.15);
    if (b > 0 && b < 1.6) {
      for (const p of st.scene.burst) {
        const d = eOut(clamp01(b / 1.4)) * p.v * F * 1.9;
        const x = lock.fx + Math.cos(p.a) * (F * 0.25 + d);
        const y = lock.fy + Math.sin(p.a) * (F * 0.25 + d);
        const a = (1 - clamp01(b / 1.5)) * fade;
        drawGlow(c, p.pink ? sprites.pinkGlow : sprites.glow, x, y, 10 * p.size, a);
        drawGlow(c, sprites.soft, x, y, 2.4 * p.size, a);
      }
    }
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
  }

  // ---------- Цветок и название ----------

  function lockupPos(st, t) {
    const { W, H } = st;
    const F = (st.F = Math.round(Math.max(96, Math.min(280, Math.min(W, H) * 0.24))));
    const gap = F * 0.1;
    const cx = W / 2;
    const cy = H * 0.47;
    const vertical = W / H < 0.85;
    const nw = st.nameW || F * 2.6;
    const nh = st.nameH || F * 0.5;
    const k = eInOut(prog(t, T.nameA, T.nameB));
    if (vertical) {
      const total = F + gap + nh;
      return { fx: cx, fy: lerp(cy, cy - total / 2 + F / 2, k), nx: cx - nw / 2, ny: cy - total / 2 + F + gap, k, vertical, F, gap };
    }
    const total = F + gap + nw;
    return { fx: lerp(cx, cx - total / 2 + F / 2, k), fy: cy, nx: cx - total / 2 + F + gap, ny: cy - nh / 2, k, vertical, F, gap };
  }

  function paintLockup(st, t, ex) {
    const { lockup, flower, name, letters } = st;
    const show = t >= T.bloomA - 0.05;
    lockup.style.visibility = show ? 'visible' : 'hidden';
    if (!show) return;
    if (!st.nameW || (t >= T.nameA - 0.2 && t <= T.nameB + 0.3)) {
      st.name.style.fontSize = `${Math.round((st.F || 120) * 0.46)}px`;
      st.nameW = name.offsetWidth;
      st.nameH = name.offsetHeight;
    }
    const L = lockupPos(st, t);
    // уход: вверх, чуть меньше, растворяясь
    const lv = eInOut(prog(t, ex.la, ex.lb));
    lockup.style.opacity = String(1 - lv);
    lockup.style.transform = `translate3d(0, ${(-L.F * 0.18 * lv).toFixed(2)}px, 0) scale(${(1 - 0.05 * lv).toFixed(4)})`;
    lockup.style.filter = lv > 0.01 ? `blur(${(lv * 8).toFixed(2)}px)` : '';
    lockup.style.transformOrigin = `${st.W / 2}px ${st.H * 0.47}px`;
    if (flower) {
      paintFlower(flower, t);
      const spin = -25 * (1 - eOut(prog(t, T.bloomA, T.bloomA + 1.2))) + 2.2 * Math.max(0, t - T.bloomA);
      flower.el.style.width = `${L.F}px`;
      flower.el.style.height = `${L.F}px`;
      flower.el.style.transform = `translate3d(${(L.fx - L.F / 2).toFixed(2)}px, ${(L.fy - L.F / 2).toFixed(2)}px, 0) rotate(${spin.toFixed(2)}deg)`;
    }
    // название выходит из-под цветка
    const nk = prog(t, T.nameA, T.nameB + 0.25);
    const e = eOut(nk);
    name.style.visibility = nk > 0 ? 'visible' : 'hidden';
    if (nk > 0) {
      let dx = 0;
      let dy = 0;
      if (L.vertical) dy = (L.fy - (L.ny + st.nameH / 2)) * (1 - e);
      else dx = (L.fx - (L.nx + st.nameW / 2)) * (1 - e);
      const sc = 0.55 + 0.45 * e;
      name.style.transform = `translate3d(${(L.nx + dx).toFixed(2)}px, ${(L.ny + dy).toFixed(2)}px, 0) scale(${sc.toFixed(4)})`;
      name.style.opacity = String(clamp01(nk * 2.2));
      letters.forEach((sp, i) => {
        const lk = clamp01((nk * 1.45 - i * 0.065) / 0.6);
        sp.style.opacity = String(0.15 + 0.85 * lk);
        sp.style.filter = lk < 1 ? `blur(${((1 - lk) * 6).toFixed(2)}px)` : '';
      });
    }
  }

  // ---------- Настройки ----------

  /** Строки для экрана настроек: переключатель с «Посмотреть» и звук. row — функция строки из settings.js. */
  function settingsRows(row) {
    const C = V.C;
    const ui = V.ui;
    const toggle = C.toggle(enabled(), (v) => settings.set('intro', v), 'Интро при запуске');
    const watch = ui.button('Посмотреть', 'play', () => play());
    watch.classList.add('intro-watch');
    return [
      row('Интро при запуске', 'Ночное небо, звезда и цветок ReMusic, пока приложение загружается. Любой клик или клавиша его пропускает',
        ui.h('div', { class: 'intro-set' }, watch, toggle)),
      row('Звук интро', 'Громкость как у музыки. Если музыка уже играет, интро молчит',
        C.toggle(settings.get('introSound') !== false, (v) => settings.set('introSound', v), 'Звук интро'), { sub: true }),
    ];
  }

  V.intro = {
    T,
    END,
    play,
    skip,
    playing: () => !!cur,
    time: () => (cur ? cur.t : -1),
    enabled,
    settingsRows,
    /** Для проверок: что и когда зазвучало. */
    sound: () => (cur && cur.sound ? { level: cur.sound.level * cur.sound.k, cues: cur.sound.cues.map((c) => ({ name: c.name, at: c.at, started: c.started, now: c.a.currentTime, paused: c.a.paused, error: c.a.error && c.a.error.message })) } : null),
  };

  // При каждом запуске, пока приложение загружается под ним.
  if (enabled() && !reducedMotion.matches && !navigator.webdriver) play();
})();
