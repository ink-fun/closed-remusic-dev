'use strict';

/*
 * «Шаг в бит» (Android): музыка подстраивается под ваш шаг. Телефон по акселерометру считает темп шагов,
 * детектор долей (beat.js) — темп трека, и скорость трека плавно меняется в пределах ±8 %, тон при этом
 * не меняется (preservesPitch). Остановились — музыка мягко возвращается к обычной скорости.
 * Режимы: «Прогулка» и «Бег» — за вами; «Держать темп» — музыка ведёт к выбранному темпу.
 * Настройка stepBeat: { on, mode: walk | run | pace, pace }.
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;

  const DEFAULTS = { on: false, mode: 'walk', pace: 160 };
  const cfg = () => ({ ...DEFAULTS, ...(settings.get('stepBeat') || {}) });
  const MAX_DEV = 0.08;
  const supported = () => typeof window.DeviceMotionEvent !== 'undefined' && (V.isAndroid || 'ontouchstart' in window);

  // ---------- Шаги по акселерометру ----------

  let steps = [];
  let lp = 9.81;
  let hp = 0;
  let armed = true;
  let lastStep = 0;
  function onMotion(e) {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x === null) return;
    const mag = Math.hypot(a.x || 0, a.y || 0, a.z || 0);
    lp += (mag - lp) * 0.02; // медленная «гравитация»
    hp += (mag - lp - hp) * 0.35; // сглаженное отклонение
    const now = performance.now();
    if (armed && hp > 1.2 && now - lastStep > 260) {
      armed = false;
      lastStep = now;
      steps.push(now);
      if (steps.length > 40) steps.shift();
    } else if (hp < 0.3) {
      armed = true;
    }
  }
  /** Шагов в минуту за последние 6 с (0 — стоите). */
  function cadence() {
    const now = performance.now();
    steps = steps.filter((t) => now - t < 6000);
    if (steps.length < 6 || now - steps[steps.length - 1] > 1500) return 0;
    const span = steps[steps.length - 1] - steps[0];
    return span > 0 ? ((steps.length - 1) * 60000) / span : 0;
  }

  // ---------- Подстройка ----------

  let timer = 0;
  let unBeat = null;
  let rate = 1;
  let pill = null;
  let lastSpm = 0;

  /** Множитель, приводящий темп трека к шагу: шаг может совпадать с долей, половиной или двойной долей. */
  function wantRate(spm, bpm) {
    if (!spm || !bpm) return 1;
    let best = 1;
    let bestDev = Infinity;
    for (const k of [0.5, 1, 2]) {
      const r = spm / (bpm * k);
      if (Math.abs(r - 1) < bestDev) {
        bestDev = Math.abs(r - 1);
        best = r;
      }
    }
    return Math.max(1 - MAX_DEV, Math.min(1 + MAX_DEV, best));
  }

  function tick() {
    const c = cfg();
    const p = V.player;
    if (!p) return;
    const period = V.beat ? V.beat.period() : 0;
    const bpm = period ? 60 / period : 0;
    const spm = c.mode === 'pace' ? c.pace : cadence();
    lastSpm = c.mode === 'pace' ? cadence() : spm;
    const target = p.paused ? 1 : wantRate(spm, bpm);
    rate += (target - rate) * 0.25; // плавно, без рывков
    p.setStepRate(rate);
    paintPill(spm, bpm);
    if (spm >= 100 && !p.paused && V.achievements) V.achievements.add('stepSec', 0.5);
  }

  function paintPill(spm, bpm) {
    if (!pill) return;
    const c = cfg();
    pill.replaceChildren(ui.icon('zap', 14),
      h('span', null, c.mode === 'pace' ? `Держу ${c.pace} шаг/мин · вы ${Math.round(lastSpm) || '—'}` : spm ? `${Math.round(spm)} шаг/мин` : 'Начните идти'),
      h('b', null, bpm ? `×${rate.toFixed(2).replace('.', ',')}` : 'ищу бит…'));
  }

  function start() {
    if (timer || !supported()) return;
    window.addEventListener('devicemotion', onMotion);
    if (V.beat) unBeat = V.beat.on(() => {});
    timer = setInterval(tick, 500);
    pill = h('button', { type: 'button', class: 'step-pill', onclick: () => V.go('/settings') });
    document.body.append(pill);
    paintPill(0, 0);
  }

  function stop() {
    window.removeEventListener('devicemotion', onMotion);
    clearInterval(timer);
    timer = 0;
    if (unBeat) unBeat();
    unBeat = null;
    rate = 1;
    if (V.player && V.player.setStepRate) V.player.setStepRate(1);
    if (pill) pill.remove();
    pill = null;
  }

  const apply = () => (cfg().on ? start() : stop());
  bus.on('settings', ({ key }) => {
    if (key === 'stepBeat') apply();
  });
  setTimeout(apply, 1500);

  /** Строки для настроек (бета-функции на телефоне). */
  function rows(row, C) {
    if (!supported()) return [];
    const c = cfg();
    const out = [row(h('span', { class: 'set-sp-name' }, ui.icon('zap', 16), 'Шаг в бит', h('span', { class: 'beta-tag' }, 'бета')),
      'Музыка подстраивается под ваш шаг: удар бочки попадает в шаг, ускорились — музыка тоже. Скорость меняется в пределах ±8 %, тон — нет',
      C.toggle(c.on, (v) => settings.patch('stepBeat', { on: v }), 'Шаг в бит'))];
    if (c.on) {
      out.push(row('Режим', 'Прогулка и бег — музыка за вами; «Держать темп» — музыка ведёт вас к выбранному темпу',
        C.select([['walk', 'Прогулка'], ['run', 'Бег'], ['pace', 'Держать темп']], c.mode, (v) => settings.patch('stepBeat', { mode: v }), 'Режим'), { sub: true }));
      if (c.mode === 'pace') {
        out.push(row('Темп', '', C.select([[120, '120 шаг/мин — спокойно'], [140, '140 — бодро'], [160, '160 — лёгкий бег'], [170, '170 — бег'], [180, '180 — быстрый бег']].map(([v, l]) => [String(v), l]), String(c.pace), (v) => settings.patch('stepBeat', { pace: Number(v) }), 'Темп'), { sub: true }));
      }
    }
    return out;
  }

  V.stepBeat = { supported, start, stop, rows, cadence, wantRate };
})();
