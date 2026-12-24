'use strict';

/*
 * «Закастомить звук»: кнопка в плеере открывает окошко с эффектами Slowed, Nightcore, 8D и Bass boost.
 * У каждой строки справа стрелка: наведите на строку — справа появится меню настроек эффекта
 * (на телефоне и в узком окне — касание открывает настройки на месте списка).
 * Сам звук обрабатывает player.js (setFx); здесь — только окно.
 * Ещё здесь «Громкость трека»: своя громкость для отдельного трека, запоминается.
 */
(function () {
  const V = window.V;
  const { ui, bus } = V;
  const { h } = ui;
  const P = () => V.player;

  const EFFECTS = [
    { id: 'slowed', name: 'Slowed', icon: 'snail', hint: 'Медленнее, ниже, с эхом' },
    { id: 'nightcore', name: 'Nightcore', icon: 'zap', hint: 'Быстрее и выше' },
    { id: 'e8d', name: '8D', icon: 'headphones', hint: 'Звук ходит между ушами' },
    { id: 'bass', name: 'Bass boost', icon: 'speakerBox', hint: 'Больше низов' },
  ];
  const SPEEDS_8D = [['14', 'Медленно'], ['8', 'Обычно'], ['4', 'Быстро']];
  const fmtRate = (r) => `${Number(r).toFixed(2).replace('.', ',').replace(/0$/, '')}×`;
  const fmtDb = (v) => (v > 0 ? `+${v} дБ` : v < 0 ? `−${Math.abs(v)} дБ` : '0 дБ');
  const narrow = () => window.innerWidth < 640 || (V.isAndroid && window.innerWidth < 900);

  function valueText(id, f) {
    const x = f[id];
    if (!x || !x.on) return 'Выкл';
    if (id === 'slowed' || id === 'nightcore') return fmtRate(x.rate);
    if (id === 'e8d') return x.mode === 'beat' ? 'В бит' : 'Плавно';
    return `+${x.gain} дБ`;
  }

  /** Описание включённых эффектов — для подсказки на кнопке. */
  function summary(f = P().fx) {
    if (!f) return '';
    return EFFECTS.filter((e) => f[e.id] && f[e.id].on).map((e) => `${e.name} ${valueText(e.id, f)}`).join(' · ');
  }

  // ---------- Мелкие контролы ----------

  function sw(checked, onChange, label) {
    const input = h('input', { type: 'checkbox', role: 'switch', 'aria-label': label });
    input.checked = !!checked;
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('change', () => onChange(input.checked));
    const el = h('label', { class: 'switch snd-switch' }, input, h('span', { class: 'switch-track', 'aria-hidden': 'true' }));
    el.addEventListener('click', (e) => e.stopPropagation());
    el.set = (v) => {
      input.checked = !!v;
    };
    return el;
  }

  function slider({ label, min, max, step = 1, value, fmt, onInput }) {
    const input = h('input', { type: 'range', class: 'range snd-range', min: String(min), max: String(max), step: String(step), 'aria-label': label });
    input.value = String(value);
    const out = h('span', { class: 'snd-range-val' });
    const paint = () => {
      const v = Number(input.value);
      out.textContent = fmt(v);
      input.style.setProperty('--p', `${((v - min) / (max - min)) * 100}%`);
    };
    input.addEventListener('input', () => {
      paint();
      onInput(Number(input.value));
    });
    paint();
    const el = h('div', { class: 'snd-field' }, h('div', { class: 'snd-field-head' }, h('span', null, label), out), input);
    el.set = (v) => {
      input.value = String(v);
      paint();
    };
    return el;
  }

  function chips(list, current, onPick, label) {
    const el = h('div', { class: 'snd-chips', role: 'group', 'aria-label': label });
    const paint = (v) => el.querySelectorAll('button').forEach((b) => b.classList.toggle('active', Number(b.dataset.v) === Number(v)));
    for (const [v, text] of list) {
      el.append(h('button', { type: 'button', class: 'snd-chip', dataset: { v: String(v) }, onclick: (e) => {
        e.stopPropagation();
        onPick(v);
      } }, text));
    }
    paint(current);
    el.set = paint;
    return el;
  }

  function optRow(label, hint, control) {
    return h('div', { class: 'snd-opt' }, h('div', { class: 'snd-opt-text' }, h('span', null, label), hint ? h('small', null, hint) : null), control);
  }

  // ---------- Настройки эффекта (меню справа) ----------

  /** Возвращает { el, sync(f) } — sync обновляет контролы, если эффект поменяли в другом месте. */
  function flyFor(id) {
    const p = P();
    const f = p.fx;
    const set = (patch) => p.setFx(id, { on: true, ...patch });
    const eff = EFFECTS.find((e) => e.id === id);
    const onSw = sw(f[id].on, (v) => p.setFx(id, { on: v }), `${eff.name}: включить`);
    const head = h('div', { class: 'snd-fly-head' }, ui.icon(eff.icon, 20), h('div', { class: 'snd-fly-title' }, h('b', null, eff.name), h('small', null, eff.hint)), onSw);
    const parts = [];
    const syncers = [(x) => onSw.set(x[id].on)];

    if (id === 'slowed' || id === 'nightcore') {
      const slow = id === 'slowed';
      const sp = slider({
        label: 'Скорость',
        min: slow ? 50 : 105,
        max: slow ? 95 : 150,
        value: Math.round(f[id].rate * 100),
        fmt: (v) => fmtRate(v / 100),
        onInput: ui.debounce((v) => set({ rate: v / 100 }), 60),
      });
      const presets = slow ? [[0.9, '0,9×'], [0.85, '0,85×'], [0.8, '0,8×'], [0.7, '0,7×']] : [[1.1, '1,1×'], [1.2, '1,2×'], [1.25, '1,25×'], [1.35, '1,35×']];
      const ch = chips(presets, f[id].rate, (v) => set({ rate: v }), 'Быстрый выбор скорости');
      const pitch = sw(f[id].pitch, (v) => set({ pitch: v }), slow ? 'Тон тоже замедляется' : 'Тон тоже повышается');
      parts.push(sp, ch, optRow(slow ? 'Тон тоже замедляется' : 'Тон тоже повышается', 'Выключите — голос останется обычным', pitch));
      syncers.push((x) => {
        sp.set(Math.round(x[id].rate * 100));
        ch.set(x[id].rate);
        pitch.set(x[id].pitch);
      });
      if (slow) {
        const rv = slider({ label: 'Реверб', min: 0, max: 100, value: f.slowed.reverb, fmt: (v) => (v ? `${v}%` : 'Нет'), onInput: ui.debounce((v) => set({ reverb: v }), 60) });
        parts.push(rv);
        syncers.push((x) => rv.set(x.slowed.reverb));
      }
    } else if (id === 'e8d') {
      const modes = h('div', { class: 'snd-modes', role: 'radiogroup', 'aria-label': 'Пресет 8D' });
      const MODES = [
        ['sweep', 'Плавный переход слева направо', 'Звук плавно перетекает из одного уха в другое'],
        ['beat', 'В бит', 'Перескакивает в другое ухо на сильных долях'],
      ];
      for (const [m, t, d] of MODES) {
        modes.append(h('button', { type: 'button', role: 'radio', class: 'snd-mode', dataset: { m }, onclick: (e) => {
          e.stopPropagation();
          set({ mode: m });
        } }, h('b', null, t), h('small', null, d)));
      }
      const paintModes = (x) => modes.querySelectorAll('.snd-mode').forEach((b) => {
        const on = b.dataset.m === x.e8d.mode;
        b.classList.toggle('active', on);
        b.setAttribute('aria-checked', String(on));
      });
      paintModes(f);
      const speedSeg = V.C.segmented(SPEEDS_8D, String(nearestSpeed(f.e8d.speed)), (v) => set({ speed: Number(v) }), 'Скорость движения');
      const speedRow = h('div', { class: 'snd-field' }, h('div', { class: 'snd-field-head' }, h('span', null, 'Скорость движения')), speedSeg);
      const wd = slider({ label: 'Ширина', min: 20, max: 100, value: f.e8d.width, fmt: (v) => `${v}%`, onInput: ui.debounce((v) => set({ width: v }), 60) });
      parts.push(modes, speedRow, wd, h('p', { class: 'snd-note' }, ui.icon('headphones', 14), 'Лучше всего слышно в наушниках'));
      syncers.push((x) => {
        paintModes(x);
        speedRow.hidden = x.e8d.mode === 'beat';
        wd.set(x.e8d.width);
      });
      speedRow.hidden = f.e8d.mode === 'beat';
    } else if (id === 'bass') {
      const gn = slider({ label: 'Сила', min: 1, max: 15, value: f.bass.gain, fmt: (v) => `+${v} дБ`, onInput: ui.debounce((v) => set({ gain: v }), 60) });
      const ch = chips([[4, 'Лёгкий'], [8, 'Средний'], [12, 'Мощный']], f.bass.gain, (v) => set({ gain: v }), 'Быстрый выбор силы');
      parts.push(gn, ch, h('p', { class: 'snd-note' }, 'Чтобы не хрипело, громкие места мягко ограничиваются'));
      syncers.push((x) => {
        gn.set(x.bass.gain);
        ch.set(x.bass.gain);
      });
    }
    const el = h('div', { class: 'snd-fly-body' }, head, ...parts);
    return { el, sync: (x) => syncers.forEach((fn) => fn(x)) };
  }

  function nearestSpeed(s) {
    let best = 8;
    for (const [v] of SPEEDS_8D) if (Math.abs(Number(v) - s) < Math.abs(best - s)) best = Number(v);
    return best;
  }

  // ---------- Окошко ----------

  let pop = null;

  function close() {
    if (!pop) return;
    const p = pop;
    pop = null;
    clearTimeout(p.hoverTimer);
    p.cleanup();
    p.root.remove();
    if (p.anchor && p.anchor.classList) p.anchor.classList.remove('open');
  }

  function warnText() {
    const p = P();
    if (p.external && p.stream && p.stream.extWeb) return 'Этот трек звучит из плеера YouTube на скрытой странице — работает только скорость, остальные эффекты к нему не применяются';
    if (p.external) return 'Полные треки Spotify играют в отдельном плеере — эффекты к ним не применяются';
    if (p.eqBroken) return 'Обработка звука недоступна для этого потока — работает только скорость (Slowed, Nightcore)';
    return '';
  }

  function open(anchor) {
    if (pop) {
      const same = pop.anchor === anchor;
      close();
      if (same) return;
    }
    const p = P();
    const root = h('div', { class: 'snd-pop', role: 'dialog', 'aria-label': 'Закастомить звук' });
    const main = h('div', { class: 'snd-main' });
    const fly = h('div', { class: 'snd-fly', hidden: true });
    root.append(main, fly);
    document.getElementById('menu-root').append(root);
    const state = { root, main, fly, anchor, rows: new Map(), flyId: '', flyCtl: null, hoverTimer: 0, cleanup: () => {}, sheet: narrow() };
    pop = state;
    root.classList.toggle('sheet', state.sheet);
    if (anchor && anchor.classList) anchor.classList.add('open');

    const resetBtn = h('button', { type: 'button', class: 'snd-reset', onclick: () => p.resetFx() }, 'Сбросить');
    const warn = h('p', { class: 'snd-warn' });
    const list = h('div', { class: 'snd-list', role: 'menu' });
    main.append(h('div', { class: 'snd-head' }, ui.icon('wand', 18), h('b', null, 'Закастомить звук'), resetBtn), ...[list, V.atmo ? V.atmo.section() : null, warn].filter(Boolean));

    for (const e of EFFECTS) {
      const toggle = sw(p.fx[e.id].on, (v) => p.setFx(e.id, { on: v }), `${e.name}: включить`);
      const val = h('span', { class: 'snd-val' });
      const row = h('div', { class: 'snd-row', role: 'menuitem', tabindex: '0', 'aria-haspopup': 'true', dataset: { id: e.id } },
        toggle,
        h('span', { class: 'snd-ico' }, ui.icon(e.icon, 18)),
        h('span', { class: 'snd-name' }, h('b', null, e.name), h('small', null, e.hint)),
        val,
        ui.icon('forward', 16, 'snd-chev'));
      row.addEventListener('mouseenter', () => {
        if (state.sheet) return;
        clearTimeout(state.hoverTimer);
        state.hoverTimer = setTimeout(() => openFly(e.id), state.flyId ? 140 : 90);
      });
      row.addEventListener('mouseleave', () => clearTimeout(state.hoverTimer));
      row.addEventListener('click', () => openFly(e.id, true));
      row.addEventListener('keydown', (ev) => {
        if (ev.key === 'ArrowRight' || ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          openFly(e.id, true);
        }
      });
      state.rows.set(e.id, { row, toggle, val });
      list.append(row);
    }

    const paint = () => {
      const f = P().fx;
      for (const [id, r] of state.rows) {
        r.toggle.set(f[id].on);
        r.val.textContent = valueText(id, f);
        r.row.classList.toggle('on', f[id].on);
      }
      const w = warnText();
      warn.textContent = w;
      warn.hidden = !w;
      resetBtn.disabled = !P().fxActive;
      if (state.flyCtl) state.flyCtl.sync(f);
    };

    function openFly(id, focus) {
      if (state.flyId === id && !fly.hidden) {
        if (focus) focusFly();
        return;
      }
      state.flyId = id;
      state.flyCtl = flyFor(id);
      const back = state.sheet ? h('button', { type: 'button', class: 'snd-back', onclick: () => closeFly(true) }, ui.icon('back', 18), 'Назад') : null;
      fly.replaceChildren(...[back, state.flyCtl.el].filter(Boolean));
      fly.hidden = false;
      for (const [rid, r] of state.rows) r.row.classList.toggle('hover', rid === id);
      root.classList.add('has-fly');
      place();
      if (focus) focusFly();
    }
    function focusFly() {
      const first = fly.querySelector('input, button');
      if (first) first.focus({ preventScroll: true });
    }
    function closeFly(refocus) {
      const id = state.flyId;
      state.flyId = '';
      state.flyCtl = null;
      fly.hidden = true;
      fly.replaceChildren();
      root.classList.remove('has-fly');
      for (const r of state.rows.values()) r.row.classList.remove('hover');
      place();
      if (refocus && id && state.rows.get(id)) state.rows.get(id).row.focus({ preventScroll: true });
    }

    /** Окошко над кнопкой; меню эффекта — справа от него (если справа нет места — слева). */
    function place() {
      if (state.sheet) {
        root.style.left = '';
        root.style.top = '';
        root.style.bottom = '';
        main.hidden = !!state.flyId;
        return;
      }
      main.hidden = false;
      const W = main.offsetWidth || 340;
      const FW = 320;
      const gap = 8;
      const a = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: window.innerWidth - 360, top: window.innerHeight - 100, width: 32 };
      let left = a.left + a.width / 2 - W / 2;
      left = Math.min(left, window.innerWidth - W - FW - gap - 12);
      left = Math.max(8, Math.min(left, window.innerWidth - W - 8));
      const bottom = Math.max(8, window.innerHeight - a.top + 10);
      root.style.left = `${Math.round(left)}px`;
      root.style.bottom = `${Math.round(bottom)}px`;
      root.style.top = 'auto';
      if (!state.flyId) return;
      const room = window.innerWidth - (left + W) - 8;
      const right = room >= FW + gap;
      fly.classList.toggle('left', !right);
      const r = state.rows.get(state.flyId);
      const mainRect = main.getBoundingClientRect();
      const rowRect = r ? r.row.getBoundingClientRect() : mainRect;
      const fh = fly.offsetHeight;
      // Верх меню — на уровне строки, но не ниже края окна.
      let top = rowRect.top - mainRect.top - 8;
      const maxTop = window.innerHeight - 8 - fh - mainRect.top;
      top = Math.min(top, maxTop);
      top = Math.max(-mainRect.top + 8, top);
      fly.style.top = `${Math.round(top)}px`;
    }

    paint();
    place();
    const onFx = () => paint();
    const offs = ['player:fx', 'player:eq', 'player:stream', 'player:track'].map((n) => bus.on(n, onFx));
    const onDown = (e) => {
      if (!pop || (root.contains(e.target) && e.target !== root) || (anchor && anchor.contains && anchor.contains(e.target))) return;
      close();
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (state.flyId) closeFly(true);
      else close();
    };
    const onResize = () => {
      const s = narrow();
      if (s !== state.sheet) {
        close();
        return;
      }
      place();
    };
    setTimeout(() => {
      document.addEventListener('mousedown', onDown, true);
      document.addEventListener('touchstart', onDown, { capture: true, passive: true });
    }, 0);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    state.cleanup = () => {
      offs.forEach((off) => off());
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('touchstart', onDown, { capture: true });
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
    const first = list.querySelector('.snd-row');
    if (first && !state.sheet) first.focus({ preventScroll: true });
  }

  // ---------- Кнопка в плеере ----------

  /** Кнопка «Закастомить звук»: подсвечена, когда включён хотя бы один эффект. */
  function button(opts = {}) {
    const b = ui.iconButton('wand', 'Закастомить звук', (e) => {
      e.stopPropagation();
      open(e.currentTarget);
    }, { cls: opts.cls || 'pb-btn pb-fx', size: opts.size || 20 });
    const paint = () => {
      const on = P().fxActive;
      b.classList.toggle('active', on);
      const s = summary();
      b.title = s ? `Закастомить звук: ${s}` : 'Закастомить звук';
      b.setAttribute('aria-label', b.title);
    };
    paint();
    live(b, 'player:fx', paint);
    return b;
  }

  /** Подписка, которая сама снимается, когда элемент убрали со страницы. */
  function live(el, name, fn) {
    let seen = false;
    const off = bus.on(name, (d) => {
      if (el.isConnected) seen = true;
      else if (seen) {
        off();
        return;
      }
      fn(d);
    });
    return off;
  }

  // ---------- Громкость трека ----------

  function trackVolume(t) {
    if (!t) return;
    const p = P();
    const start = p.trackGainOf(t);
    const out = h('span', { class: 'tv-val' });
    const input = h('input', { type: 'range', class: 'range tv-range', min: '-12', max: '12', step: '1', 'aria-label': 'Громкость трека' });
    input.value = String(start);
    const paint = () => {
      const v = Number(input.value);
      out.textContent = v ? fmtDb(v) : '0 дБ — как есть';
      input.style.setProperty('--p', `${((v + 12) / 24) * 100}%`);
    };
    const commit = ui.debounce((v) => p.setTrackGain(t, v), 80);
    input.addEventListener('input', () => {
      paint();
      commit(Number(input.value));
    });
    input.addEventListener('dblclick', () => {
      input.value = '0';
      paint();
      p.setTrackGain(t, 0);
    });
    paint();
    const body = h('div', { class: 'tv-body' },
      h('div', { class: 'tv-track' }, ui.coverImg(ui.trackCover(t), 100), h('div', { class: 'tv-meta' }, h('b', null, ui.fullTitle(t)), h('span', { class: 'muted' }, ui.artistsText(t)))),
      h('div', { class: 'tv-row' }, ui.icon('volumeLow', 18), input, ui.icon('volume', 18)),
      out,
      h('p', { class: 'tv-note' }, 'Громкость запомнится для этого трека и сложится с общей. Выше 0 дБ звук усиливается, громкие места мягко ограничиваются.'));
    ui.modal({
      title: 'Громкость трека',
      body,
      width: 440,
      cls: 'modal-track-volume',
      actions: [
        { label: 'Как есть', onClick: () => {
          input.value = '0';
          paint();
          p.setTrackGain(t, 0);
          return false;
        } },
        { label: 'Готово', primary: true },
      ],
    });
  }

  function trackVolumeItem(t) {
    if (!t) return null;
    const db = P().trackGainOf(t);
    return { label: db ? `Громкость трека: ${fmtDb(db)}` : 'Громкость трека…', icon: 'volume', onClick: () => trackVolume(t) };
  }

  V.sound = { open, close, button, summary, trackVolume, trackVolumeItem, fmtDb, live, isOpen: () => !!pop };
})();
