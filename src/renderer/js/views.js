'use strict';

/* Экраны приложения. Каждый экран — async (root, params, query, nav). */
(function () {
  const V = window.V;
  const { ui, lib, C } = V;
  const { h } = ui;
  const go = (p, o) => V.go(p, o);
  const views = {};

  const view = (cls, ...children) => h('div', { class: 'view' + (cls ? ' ' + cls : '') }, children);
  function viewTitle(text, o = {}) {
    return h('div', { class: 'view-head' },
      o.kicker ? h('div', { class: 'view-kicker' }, o.kicker) : null,
      h('h1', { class: 'view-title' }, text),
      o.extra || null);
  }
  const sumDuration = (tracks) => tracks.reduce((s, t) => s + ((t && t.durationMs) || 0), 0);

  function loadMoreButton(fn) {
    const wrap = h('div', { class: 'load-more' });
    const btn = ui.button('Показать ещё', null, async () => {
      btn.disabled = true;
      try {
        const more = await fn();
        if (!more) wrap.remove();
      } catch (e) {
        ui.toast(e.message, 'error');
      }
      btn.disabled = false;
    });
    wrap.append(btn);
    return wrap;
  }

  // ---------- Мелкие контролы ----------

  function toggle(checked, onChange, label) {
    const input = h('input', { type: 'checkbox', role: 'switch', 'aria-label': label || null });
    input.checked = !!checked;
    input.addEventListener('change', () => onChange(input.checked));
    return h('label', { class: 'switch' }, input, h('span', { class: 'switch-track', 'aria-hidden': 'true' }));
  }

  function select(options, value, onChange, label) {
    const s = h('select', { class: 'select', 'aria-label': label || null });
    for (const [v, text] of options) {
      const o = h('option', { value: v }, text);
      if (v === value) o.selected = true;
      s.append(o);
    }
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }

  function segmented(options, value, onChange, label) {
    const el = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
    const paint = (v) => el.querySelectorAll('button').forEach((b) => {
      const on = b.dataset.value === v;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    for (const [v, text] of options) {
      el.append(h('button', { type: 'button', role: 'radio', dataset: { value: v }, onclick: () => { paint(v); onChange(v); } }, text));
    }
    paint(value);
    return el;
  }

  function avatar(acc, size = 32) {
    const name = (acc && acc.name) || '?';
    const el = h('span', { class: 'avatar', style: { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.42)}px` }, 'aria-hidden': 'true' }, name.trim().charAt(0).toUpperCase());
    if (acc && acc.avatarUrl) {
      const img = h('img', { src: acc.avatarUrl, alt: '', draggable: 'false' });
      img.addEventListener('error', () => img.remove());
      el.append(img);
    }
    return el;
  }

  // ---------- Главная ----------

  function greeting() {
    const hr = new Date().getHours();
    const first = lib.account && lib.account.name ? lib.account.name.split(' ')[0] : '';
    const g = hr < 5 ? 'Доброй ночи' : hr < 12 ? 'Доброе утро' : hr < 18 ? 'Добрый день' : 'Добрый вечер';
    return first ? `${g}, ${first}` : g;
  }

  const WAVE_OPTIONS = [
    ['diversity', 'Характер', [['default', 'Любой'], ['favorite', 'Любимое'], ['discover', 'Незнакомое'], ['popular', 'Популярное']]],
    ['moodEnergy', 'Настроение', [['all', 'Любое'], ['active', 'Бодрое'], ['fun', 'Весёлое'], ['calm', 'Спокойное'], ['sad', 'Грустное']]],
    ['language', 'Язык', [['any', 'Любой'], ['russian', 'Русский'], ['not-russian', 'Иностранный'], ['without-words', 'Без слов']]],
  ];
  const WAVE_DEFAULTS = { diversity: 'default', moodEnergy: 'all', language: 'any' };

  function waveSettings() {
    const s = { ...V.settings.get('wave') };
    const body = h('div', { class: 'wave-settings-body' }, WAVE_OPTIONS.map(([key, label, opts]) =>
      h('div', { class: 'field' },
        h('span', { class: 'field-label' }, label),
        segmented(opts, s[key] || opts[0][0], (v) => { s[key] = v; }, label))));
    ui.modal({
      title: 'Настройки Моей волны',
      body,
      width: 580,
      actions: [
        { label: 'Отмена' },
        {
          label: 'Сохранить',
          primary: true,
          onClick: async () => {
            V.settings.set('wave', s);
            try {
              await V.call('rotorSettings', V.WAVE, s);
              if (V.player.isStation(V.WAVE)) {
                V.player.clearUpcoming();
                ui.toast('Сохранено — следующие треки подстроятся под настройки');
              } else {
                ui.toast('Настройки волны сохранены');
              }
            } catch (e) {
              ui.toast(e.message, 'error');
            }
          },
        },
      ],
    });
  }

  /** Настроение волны одним нажатием (как в Яндекс Музыке): настройки + перезапуск волны. */
  async function startMood(preset) {
    const s = { ...WAVE_DEFAULTS, ...preset };
    V.settings.set('wave', s);
    try {
      await V.call('rotorSettings', V.WAVE, s);
    } catch (e) {
      console.warn('rotorSettings', e);
    }
    V.player.startStation(V.WAVE, 'Моя волна');
  }

  // Вид блока «Моя волна» на главной.
  const WAVE_STYLES = [
    ['auto', 'Как в стиле интерфейса'],
    ['card', 'Прямоугольник'],
    ['full', 'Полная панель'],
    ['yandex', 'Как в Яндекс Музыке'],
    ['compact', 'Компактная полоска'],
    ['hidden', 'Не показывать'],
  ];
  function waveStyleFor(cfg) {
    const v = cfg && cfg.wave;
    if (v && v !== 'auto' && WAVE_STYLES.some(([id]) => id === v)) return v;
    if (V.look && V.look.currentStyle() === 'sunshine' && V.sunshine) return 'sunshine';
    return V.look && V.look.currentStyle() === 'yandex' ? 'yandex' : 'card';
  }

  function waveRefreshButton(cls) {
    const b = ui.iconButton('refresh', 'Обновить Мою волну', async () => {
      if (b.getAttribute('aria-busy') === 'true') return;
      b.setAttribute('aria-busy', 'true');
      try {
        await V.player.refreshWave();
      } finally {
        b.removeAttribute('aria-busy');
      }
    }, { cls: `wave-refresh ${cls}`, size: 20 });
    return b;
  }

  function waveHero(style = 'card', withGreeting = true) {
    if (style === 'yandex') return ymWave();
    if (style === 'sunshine' && V.sunshine) return V.sunshine.hero();
    const compact = style === 'compact';
    const active = () => V.player.isStation(V.WAVE);
    const btn = h('button', { type: 'button', class: 'wave-play' });
    const now = h('div', { class: 'wave-now' });
    const tune = ui.iconButton('sliders', 'Настроить волну', waveSettings, { cls: 'wave-settings' });
    const hero = h('section', { class: `wave-hero wave-${style}` + (compact ? ' compact' : '') },
      h('div', { class: 'wave-anim', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
      compact
        ? h('div', { class: 'wave-body' },
            waveRefreshButton('wave-settings'),
            h('div', { class: 'wave-strip-text' }, h('h2', { class: 'wave-title' }, 'Моя волна'), h('p', { class: 'wave-sub' }, 'Бесконечный поток под ваш вкус')),
            now,
            h('div', { class: 'wave-actions' }, tune, btn))
        : h('div', { class: 'wave-body' },
            h('div', { class: 'wave-top' },
              waveRefreshButton('wave-settings'),
              withGreeting ? h('div', { class: 'wave-kicker' }, greeting()) : null),
            h('h1', { class: 'wave-title' }, 'Моя волна'),
            h('p', { class: 'wave-sub' }, 'Бесконечный поток музыки, который подстраивается под ваш вкус'),
            h('div', { class: 'wave-actions' }, btn, tune),
            now));
    const paint = () => {
      const on = active() && !V.player.paused;
      ui.setIcon(btn, on ? 'pause' : 'play', compact ? 24 : 30);
      const label = on ? 'Пауза' : 'Слушать Мою волну';
      btn.setAttribute('aria-label', label);
      btn.title = label;
      hero.classList.toggle('playing', on);
      const t = active() ? V.player.current : null;
      now.textContent = t ? `Сейчас: ${t.title} — ${ui.artistsText(t)}` : '';
    };
    btn.addEventListener('click', () => {
      if (active()) V.player.toggle();
      else V.player.startStation(V.WAVE, 'Моя волна');
    });
    paint();
    ui.live(hero, 'player:state', paint);
    ui.live(hero, 'player:station', paint);
    ui.live(hero, 'player:track', paint);
    return hero;
  }

  // ----- «Моя волна» как в Яндекс Музыке: дуга настроений и огненное «пятно» -----

  const MOODS = [
    { id: 'favorite', label: 'Любимое', preset: { diversity: 'favorite' }, icon: 'heart', c: ['#ff6a5c', '#ff2f7a'] },
    { id: 'discover', label: 'Незнакомое', preset: { diversity: 'discover' }, icon: 'sparkles', c: ['#8b7bff', '#3fb8ff'] },
    { id: 'popular', label: 'Популярное', preset: { diversity: 'popular' }, icon: 'flame', c: ['#ffb33f', '#ff5a2c'] },
    { id: 'active', label: 'Бодрое', preset: { moodEnergy: 'active' }, icon: 'zap', c: ['#f5ff5c', '#43d86b'] },
    { id: 'fun', label: 'Весёлое', preset: { moodEnergy: 'fun' }, icon: 'smile', c: ['#ffd84a', '#ff8a3d'] },
    { id: 'calm', label: 'Спокойное', preset: { moodEnergy: 'calm' }, icon: 'sleep', c: ['#5ee7d2', '#4a7dff'] },
    { id: 'sad', label: 'Грустное', preset: { moodEnergy: 'sad' }, icon: 'cloudRain', c: ['#9aa7ff', '#5a5fd6'] },
    { id: 'nowords', label: '100% музыки, 0% слов', preset: { language: 'without-words' }, icon: 'music', c: ['#ff7ad9', '#9b5cff'] },
  ];
  // Ещё варианты — только сочетания значений, которые принимают настройки волны (WAVE_OPTIONS).
  const MOOD_OF = Object.fromEntries(MOODS.map((m) => [m.id, m]));
  const MIX_WORD = { active: 'бодрое', fun: 'весёлое', calm: 'спокойное', sad: 'грустное' };
  const MOOD_MIXES = [
    ...['favorite', 'discover', 'popular'].flatMap((d) => Object.keys(MIX_WORD).map((e) => ({
      id: `${d}-${e}`,
      label: `${MOOD_OF[d].label} и ${MIX_WORD[e]}`,
      preset: { diversity: d, moodEnergy: e },
      icon: MOOD_OF[d].icon,
      c: [MOOD_OF[d].c[0], MOOD_OF[e].c[1]],
    }))),
    { id: 'russian', label: 'На русском', preset: { language: 'russian' }, icon: 'mic', c: ['#ff6a5c', '#4a7dff'] },
    { id: 'foreign', label: 'Иностранное', preset: { language: 'not-russian' }, icon: 'globe', c: ['#3fb8ff', '#43d86b'] },
    ...Object.keys(MIX_WORD).map((e) => ({
      id: `nowords-${e}`,
      label: `${MOOD_OF[e].label} без слов`,
      preset: { moodEnergy: e, language: 'without-words' },
      icon: 'music',
      c: [MOOD_OF.nowords.c[0], MOOD_OF[e].c[1]],
    })),
  ];
  const ALL_MOODS = [...MOODS, ...MOOD_MIXES];
  // Станции радио, которые сервис отдаёт в rotorStations, — те же, что на странице «Радио».
  const WAVE_STATION_GROUPS = [['genre', 'Жанры'], ['activity', 'Занятия']];
  const WAVE_ARTISTS_MAX = 12;
  let blobSeq = 0;
  const blobPath = (n, r1, r2, c = 50) => {
    const pts = [];
    for (let i = 0; i < n * 2; i++) {
      const a = ((-90 + (i * 180) / n) * Math.PI) / 180;
      const rr = i % 2 ? r2 : r1;
      pts.push(`${(c + rr * Math.cos(a)).toFixed(1)},${(c + rr * Math.sin(a)).toFixed(1)}`);
    }
    return pts.join(' ');
  };
  function moodBlob(colors, n = 7) {
    const id = `ymm-${++blobSeq}`;
    return `<svg viewBox="0 0 100 100" width="100%" height="100%" aria-hidden="true" focusable="false"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${colors[0]}"/><stop offset="1" stop-color="${colors[1]}"/></linearGradient></defs><polygon points="${blobPath(n, 40, 31)}" fill="url(#${id})" stroke="url(#${id})" stroke-width="14" stroke-linejoin="round"/></svg>`;
  }
  function bigBlob() {
    const id = `ymb-${++blobSeq}`;
    const grad = `<radialGradient id="${id}" cx="50%" cy="48%" r="58%"><stop offset="0" stop-color="#fff59a"/><stop offset="0.3" stop-color="#ffd400"/><stop offset="0.62" stop-color="#ff8a1f"/><stop offset="1" stop-color="#ff2f8e"/></radialGradient>`;
    const poly = (n, r1, r2, sw) => `<svg viewBox="0 0 100 100" width="100%" height="100%" aria-hidden="true" focusable="false"><defs>${grad.replace(id, `${id}-${n}`)}</defs><polygon points="${blobPath(n, r1, r2)}" fill="url(#${id}-${n})" stroke="url(#${id}-${n})" stroke-width="${sw}" stroke-linejoin="round"/></svg>`;
    return h('div', { class: 'ym-blob', 'aria-hidden': 'true' },
      h('div', { class: 'ym-blob-glow', html: poly(9, 44, 30, 8) }),
      h('div', { class: 'ym-blob-shape', html: poly(14, 41, 33, 5) }));
  }
  const presetActive = (preset) => {
    const s = { ...WAVE_DEFAULTS, ...(V.settings.get('wave') || {}) };
    const keys = Object.keys(WAVE_DEFAULTS);
    return keys.every((k) => (preset[k] || WAVE_DEFAULTS[k]) === s[k]);
  };

  function ymWave() {
    const active = () => V.player.isStation(V.WAVE);
    const moods = h('div', { class: 'ym-moods', role: 'list', 'aria-label': 'Настроение волны' });
    const moodsBox = h('div', { class: 'ym-moods-box' }, moods);
    const moodBtn = (it) => {
      const b = h('button', { type: 'button', class: 'ym-mood', role: 'listitem', dataset: { mood: it.id }, title: it.title || it.label, onclick: it.onClick },
        it.img
          ? h('span', { class: `ym-mood-ic ${it.icCls || 'artist'}`, style: it.icStyle || null }, it.img)
          : h('span', { class: 'ym-mood-ic', html: moodBlob(it.c) }, ui.icon(it.icon, 18, 'ym-mood-glyph')),
        h('span', { class: 'ym-mood-label' }, it.label));
      return b;
    };
    const stationBtn = (sid, label, title, img, icCls, icStyle) => {
      const b = moodBtn({ id: sid, label, title, img, icCls, icStyle, onClick: () => V.player.startStation(sid, label) });
      b.dataset.station = sid;
      b.removeAttribute('data-mood');
      return b;
    };
    const groupTitle = (text) => h('div', { class: 'ym-mood-group', role: 'presentation' }, text);
    const moodItem = (m) => moodBtn({ ...m, onClick: () => startMood(m.preset) });

    // Дуга как колесо: чем дальше строка от середины списка, тем сильнее она уходит вправо.
    // Только transform (без layout и фильтров), пересчёт — не чаще раза за кадр.
    let rows = [];
    let viewH = 0;
    let vertical = true;
    let raf = 0;
    let edge = 0;
    const measure = () => {
      vertical = getComputedStyle(moods).flexDirection === 'column';
      viewH = moods.clientHeight;
      rows = [...moods.children].map((e) => ({ e, mid: e.offsetTop + e.offsetHeight / 2 }));
      edge = rows.length ? rows[0].mid : 0;
    };
    const arc = () => {
      raf = 0;
      if (!vertical || !viewH) {
        for (const r of rows) r.e.style.transform = '';
        return;
      }
      const top = moods.scrollTop;
      const half = viewH / 2;
      // Крайние видимые строки уходят вправо на 54px, как раньше, — и не заходят под кнопку обновления.
      const reach = Math.max(1, half - edge);
      for (const r of rows) {
        const t = Math.max(-1.3, Math.min(1.3, (r.mid - top - half) / reach));
        r.e.style.transform = `translateX(${Math.round(54 * t * t)}px)`;
      }
      const max = moods.scrollHeight - viewH;
      moodsBox.classList.toggle('more-above', top > 2);
      moodsBox.classList.toggle('more-below', top < max - 2);
    };
    const queueArc = () => { if (!raf) raf = requestAnimationFrame(arc); };
    const relayout = () => { measure(); arc(); };
    moods.addEventListener('scroll', queueArc, { passive: true });
    const ro = new ResizeObserver(() => {
      if (!moods.isConnected) return;
      relayout();
    });
    ro.observe(moods);

    // Перетаскивание мышью: тянем список, страница стоит на месте.
    let drag = null;
    moods.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0 || !vertical) return;
      drag = { id: e.pointerId, y: e.clientY, top: moods.scrollTop, moved: false };
    });
    moods.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dy) < 5) return;
      if (!drag.moved) {
        drag.moved = true;
        moods.setPointerCapture(e.pointerId);
        moodsBox.classList.add('dragging');
      }
      moods.scrollTop = drag.top - dy;
    });
    const endDrag = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.moved) {
        moodsBox.classList.remove('dragging');
        // Отпустили после перетаскивания — это не выбор настроения.
        moods.addEventListener('click', (c) => { c.stopPropagation(); c.preventDefault(); }, { capture: true, once: true });
        setTimeout(() => { drag = null; }, 0);
      } else {
        drag = null;
      }
    };
    moods.addEventListener('pointerup', endDrag);
    moods.addEventListener('pointercancel', endDrag);

    const paintMoods = () => {
      const st = V.player.station;
      for (const b of moods.children) {
        if (!b.classList.contains('ym-mood')) continue;
        const m = b.dataset.mood && ALL_MOODS.find((x) => x.id === b.dataset.mood);
        const on = m ? presetActive(m.preset) && (!st || st.id === V.WAVE) : !!(st && st.id === b.dataset.station);
        b.classList.toggle('active', on);
      }
    };
    moods.replaceChildren(...MOODS.map(moodItem), groupTitle('Сочетания'), ...MOOD_MIXES.map(moodItem));

    // Любимые исполнители и станции радио приходят от сервиса — добавляем их, когда придут оба ответа,
    // чтобы порядок не прыгал. Список при этом не прокручивается сам (scroll закрыл бы открытое меню).
    Promise.allSettled([V.call('likedArtists'), V.call('rotorStations')]).then(([liked, all]) => {
      if (!moods.isConnected) return;
      const arts = (liked.status === 'fulfilled' && Array.isArray(liked.value) ? liked.value : [])
        .filter((a) => a && a.id && a.name).slice(0, WAVE_ARTISTS_MAX);
      const artistEls = arts.map((a) => stationBtn(`artist:${a.id}`, `В стиле: ${a.name}`, `Волна в стиле исполнителя ${a.name}`,
        ui.coverImg(ui.artistCover(a), 100, { round: true, iconName: 'user' })));
      // Исполнители — сразу после основных настроений, как раньше.
      const firstMix = moods.querySelector('.ym-mood-group');
      if (artistEls.length) moods.insertBefore(groupTitle('Исполнители'), firstMix).after(...artistEls);
      const list = all.status === 'fulfilled' && Array.isArray(all.value) ? all.value : [];
      for (const [type, label] of WAVE_STATION_GROUPS) {
        const els = list.map((it) => (it && it.station) || it).filter((st) => st && st.id && st.id.type === type && st.name).map((st) => {
          const sid = C.stationIdOf(st);
          const src = st.icon && st.icon.imageUrl ? ui.cover(st.icon.imageUrl, 100) : null;
          const img = src ? h('img', { src, alt: '', loading: 'lazy', draggable: 'false' }) : ui.icon('radio', 18);
          if (src) img.addEventListener('error', () => img.replaceWith(ui.icon('radio', 18)));
          return stationBtn(sid, st.name, `Станция «${st.name}»`, img, 'station', { background: ui.safeColor(st.icon && st.icon.backgroundColor) || '#3b3b3a' });
        });
        if (els.length) moods.append(groupTitle(label), ...els);
      }
      relayout();
      paintMoods();
      // Выбранный вариант ниже видимой части — показываем его один раз, если не открыто меню.
      const on = moods.querySelector('.ym-mood.active');
      if (vertical && on && !document.querySelector('#menu-root .menu') && on.offsetTop + on.offsetHeight > moods.clientHeight) {
        moods.scrollTop = on.offsetTop - (moods.clientHeight - on.offsetHeight) / 2;
      }
    }).catch(() => {});

    const play = h('button', { type: 'button', class: 'wave-play ym-wave-play' });
    const prev = ui.iconButton('prev', 'Предыдущий трек', () => V.player.prev(), { cls: 'ym-wave-side', size: 22 });
    const next = ui.iconButton('next', 'Следующий трек', () => V.player.next(), { cls: 'ym-wave-side', size: 22 });
    const tune = ui.iconButton('sliders', 'Настроить волну', waveSettings, { cls: 'ym-wave-tune', size: 20 });
    const now = h('div', { class: 'ym-wave-now' });
    // Кнопки обновления и настроек — в верхних углах блока, на одной высоте.
    const hero = h('section', { class: 'ym-wave' },
      waveRefreshButton('ym-wave-refresh'),
      tune,
      moodsBox,
      h('div', { class: 'ym-wave-main' },
        bigBlob(),
        h('div', { class: 'ym-wave-center' },
          h('h1', { class: 'ym-wave-title' }, 'Моя волна'),
          now,
          h('div', { class: 'ym-wave-ctl' }, prev, play, next))));
    const paint = () => {
      const on = active() && !V.player.paused;
      ui.setIcon(play, on ? 'pause' : 'play', 30);
      const label = on ? 'Пауза' : 'Слушать Мою волну';
      play.setAttribute('aria-label', label);
      play.title = label;
      hero.classList.toggle('playing', on);
      prev.disabled = !active();
      next.disabled = !active();
      const t = active() ? V.player.current : null;
      now.textContent = t ? `${t.title} — ${ui.artistsText(t)}` : '';
      paintMoods();
    };
    play.addEventListener('click', () => {
      if (active()) V.player.toggle();
      else V.player.startStation(V.WAVE, 'Моя волна');
    });
    paint();
    ui.live(hero, 'player:state', paint);
    ui.live(hero, 'player:station', paint);
    ui.live(hero, 'player:track', paint);
    ui.live(hero, 'settings', ({ key }) => {
      if (key === 'wave') paintMoods();
    });
    return hero;
  }

  // ----- Разделы главной -----

  const HOME_SECTIONS = [
    ['personal', 'Собрано для вас'],
    ['liked', 'Недавно понравившиеся'],
    ['collection', 'Ваша коллекция'],
    ['releases', 'Новые релизы'],
    ['chart', 'Чарт'],
    ['playlists', 'Новые плейлисты'],
  ];
  /** Порядок и видимость разделов главной (новые разделы добавляются в конец). */
  function homeSections(cfg = V.settings.get('home')) {
    const list = Array.isArray(cfg && cfg.sections) ? cfg.sections : [];
    const out = [];
    const seen = new Set();
    for (const s of list) {
      const id = s && s.id;
      if (HOME_SECTIONS.some(([x]) => x === id) && !seen.has(id)) {
        seen.add(id);
        out.push({ id, on: s.on !== false });
      }
    }
    for (const [id] of HOME_SECTIONS) if (!seen.has(id)) out.push({ id, on: true });
    return out;
  }

  const personalSub = (p) => (p.description && p.description.length < 90 ? p.description : ui.tracksCount(p.trackCount || 0));

  async function loadLanding(slots, nav) {
    let blocks = [];
    try {
      const r = await V.call('landing', ['personalplaylists', 'new-releases', 'chart', 'new-playlists']);
      blocks = r && Array.isArray(r.blocks) ? r.blocks : [];
    } catch (e) {
      console.warn('landing', e);
    }
    if (!nav.alive()) return;
    const entities = (b) => (Array.isArray(b.entities) ? b.entities : []).map((e) => e && e.data).filter(Boolean);
    let personal = [];
    const pb = blocks.find((b) => b.type === 'personal-playlists');
    if (pb) personal = entities(pb).map((d) => d.data).filter((p) => p && p.kind !== undefined);
    if (!personal.length) {
      try {
        const f = await V.call('feed');
        personal = ((f && f.generatedPlaylists) || []).filter((g) => g && g.data && g.ready !== false).map((g) => g.data);
      } catch (e) {
        console.warn('feed', e);
      }
      if (!nav.alive()) return;
    }
    if (personal.length) {
      slots.personal.replaceChildren(C.section('Собрано для вас', C.shelf(personal.map((p) => C.playlistCard(p, { sub: personalSub(p) })))));
    }
    for (const b of blocks) {
      if (b.type === 'new-releases') {
        const albums = entities(b).filter((a) => a.id);
        if (albums.length) slots.releases.replaceChildren(C.section(b.title || 'Новые релизы', C.shelf(albums.map((a) => C.albumCard(a)))));
      } else if (b.type === 'chart') {
        const tracks = entities(b).map((d) => d.track && { ...d.track, _chart: d.chart }).filter(Boolean);
        if (tracks.length) {
          slots.chart.replaceChildren(C.section(b.title || 'Чарт', C.trackList(tracks.slice(0, 10), {
            numbered: (t, i) => (t._chart && t._chart.position) || i + 1,
            cover: true,
            cls: 'cols-2',
            context: { type: 'chart', key: 'chart:home', title: 'Чарт' },
          }), { more: () => go('/chart') }));
        }
      } else if (b.type === 'new-playlists') {
        const pls = entities(b).filter((p) => p.kind !== undefined);
        if (pls.length) slots.playlists.replaceChildren(C.section(b.title || 'Новые плейлисты', C.shelf(pls.map((p) => C.playlistCard(p)))));
      }
    }
  }

  async function loadRecentLiked(slot, nav) {
    try {
      const tracks = await lib.recentLiked(10);
      if (!nav.alive() || !tracks.length) return;
      slot.replaceChildren(C.section('Недавно понравившиеся', C.trackList(tracks, {
        cls: 'cols-2',
        context: { type: 'liked', key: 'liked:recent', title: 'Мне нравится' },
      }), { more: () => go('/liked') }));
    } catch (e) {
      console.warn('recent liked', e);
    }
  }

  function renderCollectionShelf(slot) {
    const render = () => {
      const cards = [C.likedCard(), V.offline ? V.offline.card() : null, ...C.ownPlaylists().map((p) => C.playlistCard(p))].filter(Boolean);
      slot.replaceChildren(C.section('Ваша коллекция', C.shelf(cards), { more: () => go('/collection/playlists') }));
    };
    render();
    ui.live(slot, 'playlists', render);
    let offCount = V.offline ? V.offline.stats().count : 0;
    ui.live(slot, 'offline:changed', (d) => {
      // Перерисовываем, только когда карточка «Офлайн» появляется или исчезает.
      const n = (d && d.count) || 0;
      if (!n !== !offCount) render();
      offCount = n;
    });
  }

  views.home = async (root, params, q, nav) => {
    const slots = {};
    for (const [id] of HOME_SECTIONS) slots[id] = h('div', { class: 'slot', dataset: { section: id } });
    const head = h('div', { class: 'home-head' });
    const heroSlot = h('div', { class: 'home-hero' });
    const list = h('div', { class: 'home-sections' });
    const wrap = view('view-home', head, heroSlot, list);
    let heroKey = '';
    const layout = () => {
      const cfg = V.settings.get('home') || {};
      const style = waveStyleFor(cfg);
      const greet = cfg.greeting !== false;
      const inHero = greet && (style === 'card' || style === 'full');
      const cards = ['s', 'm', 'l'].includes(cfg.cards) ? cfg.cards : 'm';
      for (const s of ['s', 'm', 'l']) wrap.classList.toggle(`cards-${s}`, cards === s);
      wrap.dataset.wave = style;
      head.replaceChildren(
        h('div', { class: 'home-greeting' }, greet && !inHero ? greeting() : ''),
        h('div', { class: 'home-head-actions' },
          V.wrapped ? V.wrapped.homeButton() : null,
          ui.button('Настроить главную', 'layout', () => V.settingsUI && V.settingsUI.homeDialog(), 'ghost')));
      const key = `${style}|${inHero}`;
      if (key !== heroKey) {
        heroKey = key;
        heroSlot.replaceChildren(style === 'hidden' ? null : waveHero(style, inHero));
      }
      list.replaceChildren(...homeSections(cfg).filter((s) => s.on).map((s) => slots[s.id]));
    };
    layout();
    ui.live(wrap, 'settings', ({ key }) => {
      if (key === 'home') layout();
    });
    ui.live(wrap, 'look:style', layout);
    root.replaceChildren(wrap);
    renderCollectionShelf(slots.collection);
    await Promise.all([loadLanding(slots, nav), loadRecentLiked(slots.liked, nav)]);
  };

  // ---------- Поиск ----------

  const SEARCH_TABS = [['all', 'Всё'], ['track', 'Треки'], ['artist', 'Исполнители'], ['album', 'Альбомы'], ['playlist', 'Плейлисты']];
  const SEARCH_KEYS = { track: 'tracks', album: 'albums', artist: 'artists', playlist: 'playlists' };

  function recentSearches() {
    const r = V.settings.get('recentSearches');
    return Array.isArray(r) ? r : [];
  }

  function addRecentSearch(text) {
    const list = recentSearches().filter((x) => x.toLowerCase() !== text.toLowerCase());
    list.unshift(text);
    V.settings.set('recentSearches', list.slice(0, 12));
  }

  function searchHome() {
    const recent = recentSearches();
    const wrap = view('view-search', viewTitle('Поиск'));
    if (!recent.length) {
      wrap.append(ui.emptyState('search', 'Что будем слушать?', 'Ищите треки, исполнителей, альбомы и плейлисты — введите запрос в строке поиска сверху.'));
      return wrap;
    }
    const chips = h('div', { class: 'chips', 'data-no-rename': true }, recent.map((s) => h('button', {
      type: 'button',
      class: 'chip',
      onclick: () => go(`/search?q=${encodeURIComponent(s)}`),
    }, ui.icon('clock', 16), h('span', null, s))));
    wrap.append(C.section('Недавние запросы', chips), ui.linkBtn('Очистить историю', () => {
      V.settings.set('recentSearches', []);
      V.reload();
    }, 'muted-link'));
    return wrap;
  }

  function bestCard(best) {
    const r = best.result;
    const o = { cls: 'best-card' };
    switch (best.type) {
      case 'artist':
        Object.assign(o, { coverUri: ui.artistCover(r), title: r.name, sub: 'Исполнитель', round: true, ctx: `artist:${r.id}`,
          onOpen: () => go(`/artist/${r.id}`), onPlay: () => C.playArtist(r.id, r.name) });
        break;
      case 'album':
      case 'podcast':
        Object.assign(o, { coverUri: ui.albumCover(r), title: ui.fullTitle(r), sub: `${C.albumTypeLabel(r)} · ${ui.artistsText(r)}`, ctx: `album:${r.id}`,
          onOpen: () => go(`/album/${r.id}`), onPlay: () => C.playAlbum(r.id, r.title) });
        break;
      case 'playlist': {
        const uid = (r.owner && r.owner.uid) || r.uid;
        Object.assign(o, { coverEl: ui.playlistCoverEl(r, 300), title: r.title, sub: 'Плейлист', ctx: `playlist:${uid}:${r.kind}`,
          onOpen: () => go(`/playlist/${uid}/${r.kind}`), onPlay: () => C.playPlaylist(uid, r.kind, r.title) });
        break;
      }
      case 'track':
        Object.assign(o, { coverUri: ui.trackCover(r), title: ui.fullTitle(r), sub: `Трек · ${ui.artistsText(r)}`,
          onOpen: () => V.player.playList([r], 0, { type: 'search', title: r.title }),
          onPlay: () => V.player.playList([r], 0, { type: 'search', title: r.title }) });
        break;
      default:
        return null;
    }
    return C.card(o);
  }

  const cardFor = (type) => (x) => (type === 'album' ? C.albumCard(x) : type === 'artist' ? C.artistCard(x) : C.playlistCard(x));

  function searchAll(r, text) {
    const wrap = h('div', { class: 'search-all' });
    const res = (k) => (r && r[k] && Array.isArray(r[k].results) ? r[k].results : []);
    const tracks = res('tracks');
    const artists = res('artists');
    const albums = res('albums');
    const playlists = res('playlists');
    const more = (type) => () => go(`/search?q=${encodeURIComponent(text)}&type=${type}`, { replace: true });
    const best = r && r.best && r.best.result ? bestCard(r.best) : null;
    if (best || tracks.length) {
      const top = h('div', { class: 'search-top' + (best ? '' : ' no-best') });
      if (best) top.append(h('div', { class: 'search-best' }, h('div', { class: 'section-head' }, h('h2', { class: 'section-title' }, 'Лучший результат')), best));
      if (tracks.length) {
        top.append(h('div', { class: 'search-tracks' }, C.section('Треки', C.trackList(tracks.slice(0, 5), {
          context: { type: 'search', key: `search:${text}`, title: `Поиск: ${text}` },
        }), { more: more('track') })));
      }
      wrap.append(top);
    }
    if (artists.length) wrap.append(C.section('Исполнители', C.shelf(artists.map((a) => C.artistCard(a))), { more: more('artist') }));
    if (albums.length) wrap.append(C.section('Альбомы', C.shelf(albums.map((a) => C.albumCard(a))), { more: more('album') }));
    if (playlists.length) wrap.append(C.section('Плейлисты', C.shelf(playlists.map((p) => C.playlistCard(p))), { more: more('playlist') }));
    if (!wrap.children.length) wrap.append(ui.emptyState('search', 'Ничего не нашлось', 'Попробуйте изменить запрос или проверьте раскладку клавиатуры.'));
    return wrap;
  }

  function searchTyped(r, text, type, nav) {
    const block = (r && r[SEARCH_KEYS[type]]) || {};
    const items = Array.isArray(block.results) ? block.results : [];
    const total = block.total || items.length;
    if (!items.length) return ui.emptyState('search', 'Ничего не нашлось', 'Попробуйте изменить запрос.');
    const token = `search:${text}:${type}:${Date.now()}`;
    const list = type === 'track'
      ? C.trackList(items, { showAlbum: true, context: { type: 'search', key: `search:${text}:track`, title: `Поиск: ${text}`, token } })
      : C.grid(items.map(cardFor(type)));
    const wrap = h('div', null, h('p', { class: 'muted result-count' }, `Найдено: ${ui.fmtNumber(total)}`), list);
    let page = 0;
    let loaded = items.length;
    if (loaded < total) {
      wrap.append(loadMoreButton(async () => {
        const rr = await V.call('search', text, type, page + 1);
        page += 1;
        const more = (rr && rr[SEARCH_KEYS[type]] && rr[SEARCH_KEYS[type]].results) || [];
        if (!nav.alive()) return false;
        if (type === 'track') {
          list.appendItems(more);
          V.player.extendQueue(token, more);
        } else {
          more.forEach((x) => list.append(cardFor(type)(x)));
        }
        loaded += more.length;
        return more.length > 0 && loaded < total;
      }));
    }
    return wrap;
  }

  views.search = async (root, params, q, nav) => {
    const text = (q.get('q') || '').trim();
    const type = SEARCH_TABS.some(([k]) => k === q.get('type')) ? q.get('type') : 'all';
    // «Искать именно на SoundCloud»: кнопка справа от вкладок → /search?…&src=soundcloud.
    const extSrc = q.get('src') === 'soundcloud' && V.replace ? 'soundcloud' : '';
    if (V.topbar) V.topbar.setSearch(text);
    if (!text) {
      root.replaceChildren(searchHome());
      return;
    }
    if (extSrc) {
      root.replaceChildren(view('view-search view-search-ext', viewTitle(`Поиск на SoundCloud: «${text}»`), await extSearchBody(text, nav)));
      return;
    }
    const r = await V.call('search', text, type, 0);
    if (!nav.alive()) return;
    addRecentSearch(text);
    const tabsEl = C.tabs(SEARCH_TABS, type, (k) => go(`/search?q=${encodeURIComponent(text)}&type=${k}`, { replace: true }));
    if (V.replace) {
      tabsEl.append(h('button', {
        type: 'button',
        class: 'tab tab-ext',
        title: `Искать «${text}» на SoundCloud`,
        onclick: () => go(`/search?q=${encodeURIComponent(text)}&src=soundcloud`, { replace: true }),
      }, ui.icon('soundcloud', 15), h('span', null, 'SoundCloud')));
    }
    const notice = r && r.misspellCorrected && r.text ? h('p', { class: 'muted' }, `Показаны результаты по запросу «${r.text}»`) : null;
    const body = type === 'all' ? searchAll(r, text) : searchTyped(r, text, type, nav);
    root.replaceChildren(view('view-search', viewTitle(`Поиск: «${text}»`), notice, tabsEl, body));
  };

  /** Результаты поиска на SoundCloud (кнопка справа во вкладках поиска): треки звучат через подмену. */
  async function extSearchBody(text, nav) {
    const asTracks = (list) => (list || []).filter((x) => x && !x.blocked && !x.drm).map((x) => V.replace.asTrack(x));
    let tracks = [];
    let moreFlag = false;
    try {
      const r = await V.ext('searchPage', 'soundcloud', text, 40, 0);
      tracks = asTracks(r.list);
      moreFlag = !!r.more;
    } catch (e) {
      if (!nav.alive()) return h('div', null);
      return ui.emptyState('soundcloud', 'Не удалось выполнить поиск', e.message);
    }
    if (!nav.alive()) return h('div', null);
    const tabsEl = C.tabs([], '');
    tabsEl.append(h('button', {
      type: 'button',
      class: 'tab tab-ext active',
      onclick: () => go(`/search?q=${encodeURIComponent(text)}&src=soundcloud`, { replace: true }),
    }, ui.icon('soundcloud', 15), h('span', null, 'SoundCloud')));
    tabsEl.append(h('button', {
      type: 'button',
      class: 'tab tab-ext-back',
      onclick: () => go(`/search?q=${encodeURIComponent(text)}`, { replace: true }),
    }, ui.icon('music', 15), h('span', null, 'Яндекс Музыка')));
    // Токен нужен «Показать ещё»: очередь пополняется, только когда играет с тем же токеном.
    const token = `search:soundcloud:${text}:${Date.now()}`;
    const ctx = { type: 'search', key: `search:soundcloud:${text}`, title: `Поиск на SoundCloud: ${text}`, token };
    const list = C.trackList(tracks, { showAlbum: false, cover: true, context: ctx });
    let page = 0;
    if (moreFlag) {
      const loadBtn = ui.button('Показать ещё', 'search', async () => {
        loadBtn.disabled = true;
        try {
          const rr = await V.ext('searchPage', 'soundcloud', text, 40, (page + 1) * 40);
          page += 1;
          const have = new Set(tracks.map((t) => String(t.id)));
          const fresh = asTracks(rr.list).filter((t) => !have.has(String(t.id)));
          if (fresh.length) {
            tracks.push(...fresh);
            list.appendItems(fresh);
            V.player.extendQueue(token, fresh);
          }
          loadBtn.disabled = false;
          if (!fresh.length || !rr.more) loadBtn.replaceWith(h('div', { class: 'muted result-count' }, 'Больше ничего не нашлось'));
        } catch (e) {
          loadBtn.disabled = false;
          ui.toast(`SoundCloud: ${e.message}`, 'error');
        }
      }, 'ghost');
      list.append(loadBtn);
    }
    return h('div', null, tabsEl, tracks.length ? list : ui.emptyState('soundcloud', 'Ничего не нашлось', 'Попробуйте другой запрос — например, только название'));
  }

  // ---------- Радио ----------

  const STATION_GROUPS = [['genre', 'Жанры'], ['mood', 'Настроение'], ['activity', 'Занятие'], ['epoch', 'Эпоха'], ['local', 'Местное'], ['author', 'Авторские']];

  views.radio = async (root, params, q, nav) => {
    const [dash, all] = await Promise.allSettled([V.call('rotorDashboard'), V.call('rotorStations')]);
    if (dash.status === 'rejected' && all.status === 'rejected') throw dash.reason;
    if (!nav.alive()) return;
    const wrap = view('view-radio', viewTitle('Радио'), waveHero(true));
    const dashList = dash.status === 'fulfilled' ? (dash.value && dash.value.stations) || [] : [];
    const recommended = dashList.filter((it) => C.stationIdOf(it.station || it) !== V.WAVE);
    if (recommended.length) wrap.append(C.section('Рекомендуем', C.grid(recommended.map((s) => C.stationCard(s)), 'grid-stations')));
    const list = all.status === 'fulfilled' && Array.isArray(all.value) ? all.value : [];
    const groups = new Map();
    for (const item of list) {
      const s = item.station || item;
      const type = s.id && s.id.type;
      if (!type || type === 'user') continue;
      if (!groups.has(type)) groups.set(type, []);
      groups.get(type).push(item);
    }
    for (const [type, label] of STATION_GROUPS) {
      const items = groups.get(type);
      if (items && items.length) wrap.append(C.section(label, C.grid(items.map((s) => C.stationCard(s)), 'grid-stations')));
      groups.delete(type);
    }
    const rest = [...groups.values()].flat();
    if (rest.length) wrap.append(C.section('Другое', C.grid(rest.map((s) => C.stationCard(s)), 'grid-stations')));
    if (!recommended.length && !list.length) wrap.append(ui.emptyState('radio', 'Станции недоступны', 'Попробуйте позже.'));
    root.replaceChildren(wrap);
  };

  // ---------- Чарт ----------

  const chartOpt = (url) => {
    const m = String(url || '').match(/chart\/([a-z-]+)/i);
    return m ? m[1] : '';
  };

  views.chart = async (root, params, q, nav) => {
    const opt = q.get('opt') || '';
    const r = await V.call('chart', opt);
    if (!nav.alive()) return;
    const pl = (r && r.chart) || r || {};
    const tracks = (pl.tracks || []).filter((it) => it && it.track).map((it) => ({ ...it.track, _chart: it.chart }));
    const key = `chart:${opt || 'default'}`;
    const title = (r && r.title) || 'Чарт';
    const ctx = { type: 'chart', key, title };
    const header = C.pageHeader({
      coverEl: h('div', { class: 'cover chart-cover' }, ui.icon('sparkles', 64)),
      bg: null,
      kicker: 'Чарт',
      title,
      meta: [r && r.chartDescription, ui.tracksCount(tracks.length)],
      actions: [C.playButton(key, () => V.player.playList(tracks, 0, ctx)), C.shuffleButton(() => V.player.playShuffled(tracks, ctx))],
    });
    const menuItems = (r && r.menu && Array.isArray(r.menu.items) && r.menu.items) || [];
    let tabsEl = null;
    if (menuItems.length > 1) {
      const selected = menuItems.find((m) => m.selected);
      tabsEl = C.tabs(menuItems.map((m) => [chartOpt(m.url), m.title]), selected ? chartOpt(selected.url) : opt,
        (k) => go(k ? `/chart?opt=${k}` : '/chart', { replace: true }));
    }
    const list = tracks.length
      ? C.trackList(tracks, { numbered: (t, i) => (t._chart && t._chart.position) || i + 1, cover: true, showAlbum: true, context: ctx })
      : ui.emptyState('sparkles', 'Чарт пока пуст', '');
    root.replaceChildren(view('view-chart', header, tabsEl, list));
  };

  // ---------- Мне нравится ----------

  const matches = (t, f) =>
    (t.title || '').toLowerCase().includes(f) ||
    ui.artistsText(t).toLowerCase().includes(f) ||
    (((C.albumOf(t) || {}).title) || '').toLowerCase().includes(f);

  views.liked = async (root, params, q, nav) => {
    const token = `liked:${Date.now()}`;
    let filterText = '';
    let all = [];
    const ctx = () => ({ type: 'liked', key: 'liked', title: 'Мне нравится', token: filterText ? `${token}:f` : token });
    const list = C.trackList([], { showAlbum: true, context: ctx });
    const filter = h('input', { class: 'input input-filter', type: 'search', placeholder: 'Найти в любимых', 'aria-label': 'Найти в любимых треках' });
    const applyFilter = () => {
      const f = filterText.toLowerCase();
      list.setItems(f ? all.filter((t) => matches(t, f)) : all);
    };
    filter.addEventListener('input', ui.debounce(() => {
      filterText = filter.value.trim();
      applyFilter();
    }, 180));
    const header = C.pageHeader({
      coverEl: C.likedCover(true),
      bg: null,
      kicker: 'Плейлист',
      title: 'Мне нравится',
      meta: [ui.tracksCount(lib.liked.size)],
      actions: [
        C.playButton('liked', () => V.player.playList(list.items(), 0, ctx())),
        C.shuffleButton(() => V.player.playShuffled(list.items(), ctx())),
        V.downloads && V.downloads.available() ? V.downloads.headerButton('Скачать треки', () => V.downloads.many(list.items(), { folder: 'Мне нравится' }, filterText ? 'Найденные треки из «Мне нравится»' : 'Все треки «Мне нравится»')) : null,
        V.offline ? V.offline.headerButton(() => list.items(), filterText ? 'Найденные треки из «Мне нравится»' : 'Все треки «Мне нравится»') : null,
        V.gift ? V.gift.headerButton('Мне нравится', () => list.items()) : null,
        filter,
      ],
    });
    const updateMeta = () => {
      const m = header.querySelector('.ph-meta');
      if (m) m.textContent = [ui.tracksCount(all.length), all.length ? ui.fmtTotal(sumDuration(all)) : null].filter(Boolean).join(' · ');
    };
    const loading = ui.spinner('Загружаем треки…');
    root.replaceChildren(view('view-liked', header, list, loading));
    await lib.loadLikedTracks((chunk) => {
      if (!nav.alive()) return;
      all = all.concat(chunk);
      if (filterText) applyFilter();
      else {
        list.appendItems(chunk);
        V.player.extendQueue(token, chunk);
      }
      updateMeta();
    });
    loading.remove();
    if (!nav.alive()) return;
    updateMeta();
    if (!all.length) list.replaceWith(ui.emptyState('heart', 'Здесь пока пусто', 'Отмечайте треки сердечком — они появятся здесь.'));
  };

  // ---------- Коллекция ----------

  const COLLECTION_TABS = [['playlists', 'Плейлисты'], ['albums', 'Альбомы'], ['artists', 'Исполнители']];

  views.collection = async (root, params, q, nav) => {
    const tab = COLLECTION_TABS.some(([k]) => k === params[0]) ? params[0] : 'playlists';
    const tabsEl = C.tabs(COLLECTION_TABS, tab, (k) => go(`/collection/${k}`, { replace: true }));
    let body;
    if (tab === 'playlists') {
      const [, liked] = await Promise.all([lib.refreshPlaylists(), V.call('likedPlaylists').catch(() => [])]);
      const createBtn = ui.button('Создать плейлист', 'plus', async () => {
        const p = await C.createPlaylist();
        if (p) go(`/playlist/${(p.owner && p.owner.uid) || p.uid || lib.account.uid}/${p.kind}`);
      });
      body = h('div', null,
        h('div', { class: 'toolbar' }, createBtn, ui.button('Перенести плейлист', 'download', () => go('/import'))),
        C.grid([C.likedCard(), V.offline ? V.offline.card() : null, ...C.ownPlaylists().map((p) => C.playlistCard(p))].filter(Boolean)),
        liked.length
          ? C.section('Понравившиеся плейлисты', C.grid(liked.map((p) => C.playlistCard(p, { sub: (p.owner && p.owner.name) || ui.tracksCount(p.trackCount || 0) }))))
          : null);
    } else if (tab === 'albums') {
      const albums = await V.call('likedAlbums');
      body = albums.length
        ? C.grid(albums.map((a) => C.albumCard(a)))
        : ui.emptyState('disc', 'Нет сохранённых альбомов', 'Нажмите ♥ на странице альбома, чтобы он появился здесь.');
    } else {
      const artists = await V.call('likedArtists');
      body = artists.length
        ? C.grid(artists.map((a) => C.artistCard(a)))
        : ui.emptyState('user', 'Нет любимых исполнителей', 'Нажмите ♥ на странице исполнителя, чтобы он появился здесь.');
    }
    if (!nav.alive()) return;
    root.replaceChildren(view('view-collection', viewTitle('Коллекция'), tabsEl, body));
  };

  // ---------- Плейлист ----------

  async function renamePlaylist(pl) {
    const title = await ui.promptDialog({ title: 'Переименовать плейлист', label: 'Название', value: pl.title });
    if (!title || title === pl.title) return;
    try {
      await V.call('playlistRename', pl.kind, title);
      ui.toast('Плейлист переименован');
      await lib.refreshPlaylists();
      V.reload();
    } catch (e) {
      ui.toast(e.message, 'error');
    }
  }

  async function deletePlaylist(pl) {
    const ok = await ui.confirmDialog({ title: 'Удалить плейлист?', text: `Плейлист «${pl.title}» будет удалён без возможности восстановления.` });
    if (!ok) return;
    try {
      await V.call('playlistDelete', pl.kind);
      ui.toast('Плейлист удалён');
      await lib.refreshPlaylists();
      go('/collection/playlists', { replace: true });
    } catch (e) {
      ui.toast(e.message, 'error');
    }
  }

  views.playlist = async (root, [uid, kind], q, nav) => {
    const pl = await V.call('playlistFull', uid, kind);
    if (!nav.alive()) return;
    const ownerUid = String((pl.owner && pl.owner.uid) || pl.uid || uid);
    const isOwn = !!lib.account && ownerUid === String(lib.account.uid);
    const ctx = C.playlistCtx(ownerUid, pl.kind, pl.title);
    const tracks = pl.tracks || [];
    const login = (pl.owner && pl.owner.login) || ownerUid;
    const dl = V.downloads && V.downloads.available() ? V.downloads : null;
    const more = C.moreButton((e) => ui.menu(e.currentTarget, [
      { label: 'Играть следующим', icon: 'playNext', disabled: !tracks.length, onClick: () => V.player.playNext(tracks) },
      { label: 'Добавить в очередь', icon: 'queueAdd', disabled: !tracks.length, onClick: () => V.player.addToQueue(tracks) },
      { separator: true },
      isOwn ? { label: 'Переименовать', icon: 'pencil', onClick: () => renamePlaylist(pl) } : null,
      isOwn ? { label: 'Удалить плейлист', icon: 'trash', danger: true, onClick: () => deletePlaylist(pl) } : null,
      dl ? { label: 'Скачать плейлист', icon: 'download', disabled: !tracks.length, onClick: () => dl.playlist(pl, tracks) } : null,
      V.offline && tracks.length ? V.offline.listMenuItem(() => tracks, `Плейлист «${pl.title || ''}»`) : null,
      { label: 'Скопировать ссылку', icon: 'copy', onClick: () => C.copyLink(`https://music.yandex.ru/users/${login}/playlists/${pl.kind}`) },
    ]));
    const header = C.pageHeader({
      coverUri: ui.playlistCover(pl),
      coverEl: ui.playlistCoverEl(pl, 400, { eager: true }),
      iconName: 'playlist',
      kicker: isOwn ? (pl.visibility === 'private' ? 'Ваш плейлист · приватный' : 'Ваш плейлист') : 'Плейлист',
      title: pl.title,
      sub: !isOwn && pl.owner ? h('span', null, pl.owner.name || pl.owner.login || '') : null,
      meta: [
        ui.tracksCount(tracks.length),
        tracks.length ? ui.fmtTotal(pl.durationMs || sumDuration(tracks)) : null,
        pl.likesCount ? ui.count(pl.likesCount, 'лайк', 'лайка', 'лайков') : null,
      ],
      desc: pl.description || null,
      actions: [
        C.playButton(ctx.key, () => V.player.playList(tracks, 0, ctx)),
        C.shuffleButton(() => V.player.playShuffled(tracks, ctx)),
        isOwn ? null : C.collectionLike('playlist', `${ownerUid}:${pl.kind}`),
        dl && tracks.length ? dl.headerButton('Скачать плейлист', () => dl.playlist(pl, tracks)) : null,
        V.offline && tracks.length ? V.offline.headerButton(() => tracks, `Плейлист «${pl.title || ''}»`) : null,
        V.gift && tracks.length ? V.gift.headerButton(pl.title, () => tracks) : null,
        more,
      ],
    });
    const onRemove = isOwn
      ? async (t) => {
          try {
            await V.call('playlistRemove', pl.kind, t._plIndex);
            ui.toast('Трек удалён из плейлиста');
            lib.refreshPlaylists();
            V.reload();
          } catch (e) {
            ui.toast(e.message, 'error');
          }
        }
      : null;
    const list = tracks.length
      ? C.trackList(tracks, { showAlbum: true, context: ctx, onRemove })
      : ui.emptyState('playlist', 'В плейлисте пока нет треков', isOwn ? 'Добавляйте треки через меню «⋯» → «Добавить в плейлист».' : '');
    root.replaceChildren(view('view-playlist', header, list));
    if (isOwn) {
      ui.live(root, 'playlist:changed', (d) => {
        if (d && String(d.kind) === String(pl.kind)) V.reload();
      });
    }
  };

  // ---------- Альбом ----------

  function fmtDate(s) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(V.i18n ? V.i18n.locale() : 'ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  async function loadMoreByArtist(slot, artist, exceptId, nav) {
    try {
      const r = await V.call('artistAlbums', artist.id, 0, 20);
      const albums = ((r && r.albums) || []).filter((x) => String(x.id) !== String(exceptId));
      if (!nav.alive() || !albums.length) return;
      slot.replaceChildren(C.section(`Ещё у исполнителя ${artist.name}`, C.shelf(albums.map((x) => C.albumCard(x, { year: true }))), {
        more: () => go(`/artist/${artist.id}/albums`),
      }));
    } catch {
      /* необязательный блок */
    }
  }

  views.album = async (root, [id], q, nav) => {
    const a = await V.call('album', id);
    if (!nav.alive()) return;
    const vols = (a.volumes || []).filter((v) => Array.isArray(v) && v.length);
    const tracks = vols.flat();
    const key = `album:${a.id}`;
    const ctx = { type: 'album', key, id: a.id, title: a.title };
    const volOf = [];
    vols.forEach((v, vi) => v.forEach(() => volOf.push(vi)));
    const posOf = (t, i) => {
      const al = (t.albums || []).find((x) => String(x.id) === String(a.id));
      return (al && al.trackPosition && al.trackPosition.index) || i + 1;
    };
    const albumArtists = new Set((a.artists || []).map((x) => String(x.id)));
    const hasGuests = tracks.some((t) => (t.artists || []).some((x) => !albumArtists.has(String(x.id))));
    const artist = (a.artists || []).find((x) => x && x.id && !x.various);
    const header = C.pageHeader({
      coverUri: ui.albumCover(a),
      iconName: 'disc',
      kicker: C.albumTypeLabel(a),
      title: ui.fullTitle(a),
      sub: C.artistLinks(a.artists),
      meta: [a.year, ui.tracksCount(tracks.length), tracks.length ? ui.fmtTotal(sumDuration(tracks)) : null],
      actions: [
        C.playButton(key, () => V.player.playList(tracks, 0, ctx)),
        C.shuffleButton(() => V.player.playShuffled(tracks, ctx)),
        C.collectionLike('album', a.id),
        V.downloads && V.downloads.available() && tracks.length ? V.downloads.headerButton('Скачать альбом', () => V.downloads.album(a, tracks)) : null,
        V.offline && tracks.length ? V.offline.headerButton(() => tracks, `Альбом «${ui.fullTitle(a)}»`) : null,
        C.moreButton((e) => C.albumMenu(e.currentTarget, a)),
      ],
    });
    const discHeader = vols.length > 1
      ? (t, i) => (i === 0 || volOf[i] !== volOf[i - 1] ? h('div', { class: 'disc-head' }, ui.icon('disc', 18), `Диск ${volOf[i] + 1}`) : null)
      : null;
    const list = tracks.length
      ? C.trackList(tracks, { numbered: posOf, context: ctx, discHeader, hideArtists: !hasGuests })
      : ui.emptyState('disc', 'В альбоме нет доступных треков', '');
    const labels = (a.labels || []).map((l) => (typeof l === 'string' ? l : l && l.name)).filter(Boolean);
    const released = a.releaseDate ? fmtDate(a.releaseDate) : '';
    const foot = h('div', { class: 'album-foot' },
      released ? h('div', null, `Релиз: ${released}`) : null,
      labels.length ? h('div', null, `© ${a.year || ''} ${labels.join(', ')}`.replace('  ', ' ')) : null);
    const moreSlot = h('div', { class: 'slot' });
    root.replaceChildren(view('view-album', header, list, foot, moreSlot));
    if (artist) loadMoreByArtist(moreSlot, artist, a.id, nav);
  };

  // ---------- Исполнитель ----------

  async function artistTracksView(root, id, nav) {
    const [brief, first] = await Promise.all([V.call('artistBrief', id).catch(() => null), V.call('artistTracks', id, 0, 100)]);
    if (!nav.alive()) return;
    const a = (brief && brief.artist) || { id, name: 'Исполнитель' };
    const token = `artist-tracks:${id}:${Date.now()}`;
    const ctx = { type: 'artist', key: `artist:${id}:all`, id, title: a.name, token };
    const items = (first && first.tracks) || [];
    const total = (first && first.pager && first.pager.total) || items.length;
    const list = C.trackList(items, { showAlbum: true, context: ctx });
    const header = viewTitle('Все треки', { kicker: C.artistLinks([a]) });
    const wrap = view('view-artist-tracks', header,
      h('div', { class: 'toolbar' },
        C.playButton(ctx.key, () => V.player.playList(list.items(), 0, ctx)),
        C.shuffleButton(() => V.player.playShuffled(list.items(), ctx)),
        h('span', { class: 'muted' }, ui.tracksCount(total))),
      list);
    let page = 0;
    if (items.length < total) {
      wrap.append(loadMoreButton(async () => {
        const rr = await V.call('artistTracks', id, page + 1, 100);
        page += 1;
        const more = (rr && rr.tracks) || [];
        list.appendItems(more);
        V.player.extendQueue(token, more);
        return more.length > 0 && list.items().length < total;
      }));
    }
    root.replaceChildren(wrap);
  }

  async function artistAlbumsView(root, id, nav) {
    const [brief, first] = await Promise.all([V.call('artistBrief', id).catch(() => null), V.call('artistAlbums', id, 0, 50)]);
    if (!nav.alive()) return;
    const a = (brief && brief.artist) || { id, name: 'Исполнитель' };
    const albums = (first && first.albums) || [];
    const total = (first && first.pager && first.pager.total) || albums.length;
    const g = C.grid(albums.map((x) => C.albumCard(x, { year: true })));
    const wrap = view('view-artist-albums', viewTitle('Альбомы и синглы', { kicker: C.artistLinks([a]) }),
      albums.length ? g : ui.emptyState('disc', 'Альбомов нет', ''));
    let page = 0;
    let loaded = albums.length;
    if (loaded < total) {
      wrap.append(loadMoreButton(async () => {
        const rr = await V.call('artistAlbums', id, page + 1, 50);
        page += 1;
        const more = (rr && rr.albums) || [];
        more.forEach((x) => g.append(C.albumCard(x, { year: true })));
        loaded += more.length;
        return more.length > 0 && loaded < total;
      }));
    }
    root.replaceChildren(wrap);
  }

  views.artist = async (root, [id, sub], q, nav) => {
    if (sub === 'tracks') return artistTracksView(root, id, nav);
    if (sub === 'albums') return artistAlbumsView(root, id, nav);
    const r = await V.call('artistBrief', id);
    if (!nav.alive()) return;
    const a = (r && r.artist) || { id, name: 'Исполнитель' };
    const key = `artist:${a.id}`;
    const ctx = { type: 'artist', key, id: a.id, title: a.name };
    const popular = r.popularTracks || [];
    const listeners = r.stats && r.stats.lastMonthListeners;
    const header = C.pageHeader({
      coverUri: ui.artistCover(a),
      round: true,
      iconName: 'user',
      kicker: 'Исполнитель',
      title: a.name,
      meta: [
        listeners ? `${ui.count(listeners, 'слушатель', 'слушателя', 'слушателей')} за месяц` : null,
        a.likesCount ? ui.count(a.likesCount, 'лайк', 'лайка', 'лайков') : null,
      ],
      actions: [
        C.playButton(key, () => C.playArtist(a.id, a.name)),
        ui.button('Волна', 'wave', () => V.player.startStation(`artist:${a.id}`, `Волна: ${a.name}`)),
        C.collectionLike('artist', a.id),
        C.moreButton((e) => C.artistMenu(e.currentTarget, a)),
      ],
    });
    const wrap = view('view-artist', header);
    if (popular.length) {
      wrap.append(C.section('Популярные треки', C.trackList(popular.slice(0, 10), { showAlbum: true, context: ctx }), {
        more: () => go(`/artist/${a.id}/tracks`),
        moreLabel: 'Все треки',
      }));
    }
    const albums = r.albums || [];
    if (albums.length) wrap.append(C.section('Альбомы', C.shelf(albums.map((x) => C.albumCard(x, { year: true }))), { more: () => go(`/artist/${a.id}/albums`) }));
    // «Нет в Яндекс Музыке»: треки исполнителя с SoundCloud / Spotify (replace.js), загружаются после страницы.
    const extSlot = h('div', { class: 'ext-slot' });
    wrap.append(extSlot);
    const also = r.alsoAlbums || [];
    if (also.length) wrap.append(C.section('Сборники и участие', C.shelf(also.map((x) => C.albumCard(x, { year: true })))));
    const similar = r.similarArtists || [];
    if (similar.length) wrap.append(C.section('Похожие исполнители', C.shelf(similar.map((x) => C.artistCard(x)))));
    const about = a.description && a.description.text;
    if (about) wrap.append(C.section('Об исполнителе', h('p', { class: 'about-text' }, about)));
    if (!popular.length && !albums.length && !also.length) wrap.append(ui.emptyState('music', 'Нет доступных релизов', ''));
    root.replaceChildren(wrap);
    if (V.replace) V.replace.artistSection(a, extSlot, nav);
  };

  // ---------- Похожие треки ----------

  views.similar = async (root, [trackId], q, nav) => {
    const r = await V.call('similar', trackId);
    if (!nav.alive()) return;
    const t = r && r.track;
    const list = (r && r.similarTracks) || [];
    const key = `similar:${trackId}`;
    const ctx = { type: 'search', key, title: t ? `Похожие на «${t.title}»` : 'Похожие треки' };
    const header = C.pageHeader({
      coverUri: t ? ui.trackCover(t) : null,
      kicker: 'Похожие треки',
      title: t ? ui.fullTitle(t) : 'Похожие треки',
      sub: t ? C.artistLinks(t.artists) : null,
      meta: [ui.tracksCount(list.length)],
      actions: [
        list.length ? C.playButton(key, () => V.player.playList(list, 0, ctx)) : null,
        ui.button('Волна по треку', 'wave', () => V.player.startStation(`track:${trackId}`, t ? `Волна по треку «${t.title}»` : 'Волна по треку')),
      ],
    });
    root.replaceChildren(view('view-similar', header, list.length
      ? C.trackList(list, { showAlbum: true, context: ctx })
      : ui.emptyState('sparkles', 'Похожих треков не нашлось', '')));
  };

  // ---------- Выход ----------

  async function logout() {
    const ok = await ui.confirmDialog({
      title: 'Выйти из аккаунта?',
      text: `Токен будет удалён ${V.isAndroid ? 'с этого устройства' : 'с этого компьютера'}. Войти снова можно в любой момент.`,
      okLabel: 'Выйти',
    });
    if (!ok) return;
    V.player.pause();
    await window.yrm.auth.logout();
    location.reload();
  }

  Object.assign(C, { toggle, select, segmented, avatar });
  V.views = views;
  V.logout = logout;
  V.waveSettings = waveSettings;
  V.home = { SECTIONS: HOME_SECTIONS, WAVE_STYLES, sections: homeSections, waveStyleFor, greeting, loadLanding };
  V.viewHelpers = { view, viewTitle, searchAll, addRecentSearch };
})();
