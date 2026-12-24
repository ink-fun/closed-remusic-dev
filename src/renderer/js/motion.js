'use strict';

/*
 * Анимации интерфейса — бета (Настройки → Бета-функции → «Анимации»; настройка motion: off | calm | bouncy).
 * CSS (motion.css) отвечает за появление: разделы, карточки, строки, меню, диалоги, панель справа.
 * Здесь — то, что зависит от событий: смена трека, пауза / play, сердечко с лепестками цветка ReMusic,
 * исчезновение меню и диалогов. Клик срабатывает сразу, анимация только догоняет его:
 * закрытое окно уже убрано из интерфейса и лишь доигрывает уход (класс mo-ghost, клики сквозь него).
 * Только transform и opacity, всё одноразовое; системное «Уменьшить движение» выключает анимации.
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;

  const MODES = [['off', 'Выкл'], ['calm', 'Плавные'], ['bouncy', 'Игривые']];
  const reduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const SPRING_SOFT = 'linear(0, 0.044, 0.153, 0.297, 0.452, 0.602, 0.736, 0.848, 0.937, 1.001, 1.045, 1.071, 1.082, 1.083, 1.077, 1.066, 1.053, 1.041, 1.028, 1.018, 1.009, 1.003, 0.998, 0.995, 0.994, 0.993, 0.993, 0.994, 1)';
  const SPRING_POP = 'linear(0, 0.068, 0.232, 0.439, 0.651, 0.838, 0.984, 1.085, 1.142, 1.163, 1.156, 1.131, 1.098, 1.064, 1.032, 1.007, 0.989, 0.978, 0.974, 0.974, 0.978, 0.983, 0.989, 0.994, 0.998, 1.001, 1.003, 1.004, 1)';
  const linearOk = !!(window.CSS && CSS.supports && CSS.supports('animation-timing-function', 'linear(0, 1)'));
  const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
  const SOFT = linearOk ? SPRING_SOFT : 'cubic-bezier(0.3, 1.35, 0.5, 1)';
  const POP = linearOk ? SPRING_POP : 'cubic-bezier(0.3, 1.5, 0.5, 1)';

  /** Выбранный характер: calm | bouncy | off (неизвестное значение — как по умолчанию). */
  function chosen() {
    const v = settings.get('motion');
    return MODES.some(([k]) => k === v) ? v : 'bouncy';
  }
  /** Что играет на самом деле: при системном «Уменьшить движение» — ничего. */
  const mode = () => (reduce.matches ? 'off' : chosen());
  const on = () => mode() !== 'off';
  const bouncy = () => mode() === 'bouncy';
  const now = () => performance.now();
  const later = (fn) => Promise.resolve().then(fn).catch(() => {}); // после всех обработчиков того же события
  const visible = (el) => !!(el && el.isConnected && el.getClientRects().length);

  function play(el, frames, opts) {
    if (!el || !el.animate) return null;
    try {
      return el.animate(frames, opts);
    } catch {
      return null;
    }
  }

  function apply() {
    const m = mode();
    const b = document.body.classList;
    b.toggle('mo-on', m !== 'off');
    b.toggle('mo-calm', m === 'calm');
    b.toggle('mo-bouncy', m === 'bouncy');
    if (m === 'off') endEnter();
  }

  // ---------- Переход между разделами: CSS играет, пока у #content есть mo-enter ----------

  const content = () => document.getElementById('content');
  let enterObs = null;
  let enterTimer = 0;
  let enterStart = 0;
  let lastIdx = -1;
  const HOLD = 1000; // дольше самой длинной волны появления
  const CAP = 5000; // разделы, которые грузятся дольше, дорисуются без анимации

  function endEnter() {
    clearTimeout(enterTimer);
    if (enterObs) enterObs.disconnect();
    const c = content();
    if (c) c.classList.remove('mo-enter');
  }

  function bump() {
    clearTimeout(enterTimer);
    enterTimer = setTimeout(endEnter, Math.max(0, Math.min(HOLD, CAP - (now() - enterStart))));
  }

  bus.on('route', () => {
    const r = V.router;
    const idx = r ? r.idx : -1;
    const back = idx >= 0 && lastIdx >= 0 && idx < lastIdx;
    lastIdx = idx;
    const c = content();
    if (!c || !on()) return;
    c.style.setProperty('--mo-dir', back ? '-1' : '1');
    c.classList.add('mo-enter');
    enterStart = now();
    if (!enterObs) enterObs = new MutationObserver(bump);
    enterObs.observe(c, { childList: true, subtree: true });
    bump();
    later(railPop);
  });

  // Иконка раздела в меню слева чуть подпрыгивает, когда раздел меняется.
  let lastRail = null;
  function railPop() {
    const a = document.querySelector('#sidebar .sb-item.active');
    if (!a || a === lastRail) return;
    lastRail = a;
    if (!bouncy() || !visible(a)) return;
    play(a.querySelector('.icon') || a.firstElementChild, [{ transform: 'scale(0.6) rotate(-12deg)' }, { transform: 'none' }], { duration: 520, easing: POP });
  }

  // ---------- Уход меню и диалогов ----------

  function ghost(node, parent, parts, dur) {
    node.classList.add('mo-ghost');
    node.setAttribute('aria-hidden', 'true');
    node.inert = true;
    parent.append(node);
    let done = false;
    const drop = () => {
      if (done) return;
      done = true;
      node.remove();
    };
    const anims = parts.map(([el, frames, easing]) => play(el, frames, { duration: dur, easing: easing || EASE, fill: 'forwards' })).filter(Boolean);
    if (anims.length) anims[0].finished.then(drop, drop);
    setTimeout(drop, 4000); // на случай, если окно свёрнуто и анимация стоит
  }

  function watchExits(rootId, isTarget, exit) {
    const root = document.getElementById(rootId);
    if (!root) return;
    new MutationObserver((records) => {
      for (const r of records) {
        // Открылось новое — старое уходит сразу, чтобы не было двух одинаковых окон.
        for (const n of r.addedNodes) {
          if (n.nodeType === 1 && !n.classList.contains('mo-ghost')) root.querySelectorAll(':scope > .mo-ghost').forEach((g) => g.remove());
        }
        if (!on()) continue;
        for (const n of r.removedNodes) {
          if (n.nodeType === 1 && !n.classList.contains('mo-ghost') && isTarget(n) && !n.isConnected) exit(n, root);
        }
      }
    }).observe(root, { childList: true });
  }

  function initExits() {
    watchExits('modal-root', (n) => n.classList.contains('modal-backdrop'), (n, root) => {
      const box = n.querySelector('.modal');
      ghost(n, root, [
        [n, [{ opacity: 1 }, { opacity: 0 }]],
        box ? [box, [{ transform: 'none' }, { transform: bouncy() ? 'translateY(10px) scale(0.9)' : 'translateY(8px) scale(0.98)' }], 'cubic-bezier(0.4, 0, 1, 1)'] : null,
      ].filter(Boolean), bouncy() ? 190 : 160);
    });
    watchExits('menu-root', (n) => n.classList.contains('menu'), (n, root) => {
      ghost(n, root, [[n, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: bouncy() ? 'scale(0.9)' : 'translateY(-3px)' }], 'cubic-bezier(0.4, 0, 1, 1)']], 120);
    });
  }

  // Панель справа: закрывается сразу, а её снимок съезжает вправо и тает.
  function initPanel() {
    const P = V.panel;
    if (!P || typeof P.close !== 'function' || P.close.moWrapped) return;
    const close = P.close;
    P.close = function (...args) {
      const el = this.el;
      const rect = on() && el && !el.hidden ? el.getBoundingClientRect() : null;
      const res = close.apply(this, args);
      if (rect && rect.width) {
        const g = el.cloneNode(true);
        g.removeAttribute('id');
        g.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
        g.hidden = false;
        Object.assign(g.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, margin: '0', zIndex: '50' });
        ghost(g, document.body, [[g, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: bouncy() ? 'translateX(48px) scale(0.97)' : 'translateX(18px)' }], 'cubic-bezier(0.4, 0, 1, 1)']], bouncy() ? 240 : 200);
      }
      return res;
    };
    P.close.moWrapped = true;
  }

  // Вкладки «Очередь» / «Текст»: содержимое въезжает.
  document.addEventListener('click', (e) => {
    const tab = e.target.closest && e.target.closest('#side-panel .panel-tabs .tab');
    if (!tab || tab.classList.contains('active') || !on()) return;
    later(() => play(document.querySelector('#side-panel .panel-body'), [
      { opacity: 0, transform: bouncy() ? 'translateY(16px) scale(0.98)' : 'translateY(8px)' },
      { opacity: 1, transform: 'none' },
    ], { duration: bouncy() ? 460 : 260, easing: bouncy() ? SOFT : EASE }));
  }, true);

  // ---------- Смена трека: обложка и название ----------

  let lastTrack;
  let lastPos = -1;
  bus.on('player:track', (t) => {
    const id = t ? String(t.id) : '';
    if (id === lastTrack) return;
    const pos = V.player ? V.player.pos : -1;
    const dir = lastPos >= 0 && pos >= 0 && pos < lastPos ? -1 : 1;
    const first = lastTrack === undefined;
    lastTrack = id;
    lastPos = pos;
    if (!t || first || !on()) return;
    later(() => trackIn(dir));
  });

  function trackIn(dir) {
    const b = bouncy();
    const covers = document.querySelectorAll('#player .pb-cover, #side-panel .sun-np-cover');
    const texts = document.querySelectorAll('#player .pb-meta, #side-panel .sun-np-title, #side-panel .sun-np-artist');
    covers.forEach((el) => {
      if (!visible(el)) return;
      play(el, b
        ? [{ opacity: 0, transform: `scale(0.6) rotate(${dir * -14}deg)` }, { opacity: 1, transform: 'none' }]
        : [{ opacity: 0.2, transform: 'scale(0.94)' }, { opacity: 1, transform: 'none' }],
      { duration: b ? 620 : 360, easing: b ? POP : EASE });
    });
    texts.forEach((el, i) => {
      if (!visible(el)) return;
      play(el, b
        ? [{ opacity: 0, transform: `translateX(${dir * 26}px)` }, { opacity: 1, transform: 'none' }]
        : [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
      { duration: b ? 520 : 320, delay: (i % 3) * (b ? 40 : 30), easing: b ? SOFT : EASE, fill: 'backwards' });
    });
  }

  // ---------- Пауза / play ----------

  let playing = null;
  let pressAt = 0;
  function press(btn) {
    if (!visible(btn)) return;
    play(btn, bouncy()
      ? [{ transform: 'scale(0.82)' }, { transform: 'none' }]
      : [{ transform: 'scale(0.94)' }, { transform: 'none' }],
    { duration: bouncy() ? 560 : 240, easing: bouncy() ? POP : EASE });
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.pb-play, .fs-play');
    if (!b || b.disabled || !on()) return;
    pressAt = now();
    press(b);
  }, true);
  bus.on('player:state', () => {
    const p = V.player;
    const now2 = !!(p && p.current && !p.paused);
    if (now2 === playing) return;
    const was = playing;
    playing = now2;
    if (was === null || !on()) return;
    const fromClick = now() - pressAt < 700;
    later(() => {
      if (!fromClick) press(document.querySelector('#player .pb-play'));
      // Новая иконка (setIcon уже заменил svg) разворачивается из точки.
      document.querySelectorAll('.pb-play svg, .fs-play svg').forEach((svg) => {
        if (!visible(svg)) return;
        play(svg, bouncy()
          ? [{ opacity: 0, transform: 'scale(0.3) rotate(-90deg)' }, { opacity: 1, transform: 'none' }]
          : [{ opacity: 0, transform: 'scale(0.7)' }, { opacity: 1, transform: 'none' }],
        { duration: bouncy() ? 480 : 220, easing: bouncy() ? SOFT : EASE });
      });
    });
  });

  // ---------- «Мне нравится»: сердечко и лепестки ----------

  let likeAt = 0;
  function heart(btn, liked) {
    if (!visible(btn)) return;
    const b = bouncy();
    if (!liked) {
      play(btn, [{ transform: 'scale(0.78)' }, { transform: 'none' }], { duration: b ? 420 : 220, easing: b ? POP : EASE });
      return;
    }
    if (b) {
      play(btn, [
        { transform: 'scale(1)', easing: 'cubic-bezier(0.4, 0, 1, 1)' },
        { transform: 'scale(0.6)', offset: 0.14, easing: POP },
        { transform: 'scale(1)' },
      ], { duration: 760 });
    } else {
      play(btn, [{ transform: 'scale(1)' }, { transform: 'scale(1.2)', offset: 0.35 }, { transform: 'scale(1)' }], { duration: 380, easing: 'ease-out' });
    }
    burst(btn, b);
  }

  /** Пять лепестков, как на значке ReMusic: «Плавные» — цветок раскрывается и тает, «Игривые» — лепестки разлетаются. */
  function burst(anchor, b) {
    const r = anchor.getBoundingClientRect();
    const box = h('div', { class: 'mo-burst', 'aria-hidden': 'true', style: { left: `${r.left + r.width / 2}px`, top: `${r.top + r.height / 2}px` } });
    const parts = [];
    for (let i = 0; i < 5; i += 1) {
      const a = -90 + i * 72;
      const petal = h('i', { class: b ? 'mo-petal' : 'mo-petal mo-soft' });
      box.append(petal);
      parts.push([petal, b
        ? [
          { opacity: 1, transform: `rotate(${a}deg) translateY(-4px) scale(0.3)` },
          { opacity: 1, transform: `rotate(${a + 8}deg) translateY(-24px) scale(1.15)`, offset: 0.45 },
          { opacity: 0, transform: `rotate(${a + 24}deg) translateY(-30px) scale(0.4)` },
        ]
        : [
          { opacity: 0.85, transform: `rotate(${a}deg) translateY(-11px) scale(0.4)` },
          { opacity: 0, transform: `rotate(${a + 30}deg) translateY(-17px) scale(1.15)` },
        ], b ? 680 : 560]);
      if (b) {
        const dot = h('i', { class: 'mo-petal mo-dot' });
        box.append(dot);
        parts.push([dot, [
          { opacity: 0, transform: `rotate(${a + 36}deg) translateY(-6px)` },
          { opacity: 1, transform: `rotate(${a + 36}deg) translateY(-18px)`, offset: 0.4 },
          { opacity: 0, transform: `rotate(${a + 36}deg) translateY(-22px) scale(0.3)` },
        ], 520]);
      }
    }
    document.body.append(box);
    let longest = null;
    let max = 0;
    for (const [el, frames, dur] of parts) {
      const an = play(el, frames, { duration: dur, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'forwards' });
      if (an && dur > max) {
        max = dur;
        longest = an;
      }
    }
    const drop = () => box.remove();
    if (longest) longest.finished.then(drop, drop);
    setTimeout(drop, 4000);
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.like-btn');
    if (!b || b.disabled || !on()) return;
    likeAt = now();
    heart(b, !b.classList.contains('active'));
  }, true);
  // Горячая клавиша L и другие пути без клика по сердечку.
  bus.on('likes', (d) => {
    if (!d || !d.trackId || now() - likeAt < 500 || !on()) return;
    later(() => {
      const sel = `.like-btn[data-track-id="${window.CSS && CSS.escape ? CSS.escape(d.trackId) : d.trackId}"]`;
      const btn = [...document.querySelectorAll(`#player ${sel}`)].find(visible);
      if (btn) heart(btn, btn.classList.contains('active'));
    });
  });

  // ---------- Настройка ----------

  function rows(row, C) {
    const hint = reduce.matches
      ? 'В системе включено «Уменьшение движения» — пока оно включено, анимаций нет. Плавные — спокойно и мягко, игривые — с пружинкой и лепестками на «Мне нравится»'
      : 'Плавные — спокойно и мягко. Игривые — с пружинкой, а на «Мне нравится» разлетаются лепестки. Переключается сразу, без перезапуска';
    let el = null;
    const seg = C.segmented(MODES, chosen(), (v) => {
      settings.set('motion', v);
      // Сразу показать новый характер на самой настройке.
      const btn = seg.querySelector('button.active');
      if (on() && btn) later(() => (bouncy() ? heart(btn, true) : play(el, [{ opacity: 0.4, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 340, easing: EASE })));
    }, 'Анимации');
    el = row(h('span', { class: 'set-sp-name' }, ui.icon('sparkles', 16), 'Анимации', h('span', { class: 'beta-tag' }, 'бета')), hint, seg, { cls: 'set-motion' });
    return [el];
  }

  bus.on('settings', (d) => {
    if (d && d.key === 'motion') apply();
  });
  if (reduce.addEventListener) reduce.addEventListener('change', apply);

  function init() {
    apply();
    initExits();
    initPanel();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  V.motion = { rows, mode, chosen, MODES };
})();
