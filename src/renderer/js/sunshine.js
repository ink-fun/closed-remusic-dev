'use strict';

/*
 * Стиль интерфейса «Sunshine»: узкое меню из иконок слева, большая карточка «Рекомендации» в центре,
 * постоянная панель с обложкой и текстом песни справа, плеер с круглой вращающейся обложкой —
 * кольцо из точек вокруг неё показывает, сколько трека прошло (по кольцу можно перематывать).
 * Стекло и фон в цвет обложки. Раскладку делает CSS (remusic.css, body.style-sunshine),
 * здесь — элементы, которых нет в других стилях.
 */
(function () {
  const V = window.V;
  const { ui, bus, lib } = V;
  const { h } = ui;
  const go = (p) => V.go(p);
  const isOn = () => document.body.classList.contains('style-sunshine');

  // ---------- Меню из иконок ----------

  function railButton(icon, label, path, route, extra) {
    return h('button', {
      type: 'button',
      class: 'sb-item sun-rail-btn',
      title: label,
      'aria-label': label,
      dataset: { route },
      onclick: () => go(path),
    }, ui.icon(icon, 22), extra || null);
  }

  function buildRail() {
    const badge = h('span', { class: 'sun-badge' });
    const paintBadge = () => {
      const n = V.C && V.C.ownPlaylists ? V.C.ownPlaylists().length : 0;
      badge.textContent = n ? String(n > 99 ? '99+' : n) : '';
      badge.hidden = !n;
    };
    const covers = h('div', { class: 'sun-rail-pls' });
    const paintCovers = () => {
      const own = V.C && V.C.ownPlaylists ? V.C.ownPlaylists() : [];
      covers.replaceChildren(...own.slice(0, 8).map((p) => {
        const uid = (p.owner && p.owner.uid) || p.uid;
        const path = `/playlist/${uid}/${p.kind}`;
        return h('button', {
          type: 'button',
          class: 'sb-pl sun-rail-pl',
          title: p.title,
          'aria-label': p.title,
          dataset: { path },
          onclick: () => go(path),
          oncontextmenu: (e) => {
            e.preventDefault();
            if (V.C.playlistMenu) V.C.playlistMenu(e, p);
          },
        }, ui.playlistCoverEl(p, 100));
      }));
      paintBadge();
    };
    const liked = h('button', {
      type: 'button',
      class: 'sb-item sun-rail-liked',
      title: 'Мне нравится',
      'aria-label': 'Мне нравится',
      dataset: { route: 'liked' },
      onclick: () => go('/liked'),
    }, ui.icon('heartFilled', 22));
    const create = h('button', {
      type: 'button',
      class: 'sun-rail-add',
      title: 'Создать плейлист',
      'aria-label': 'Создать плейлист',
      onclick: (e) => ui.menu(e.currentTarget, [
        { label: 'Новый плейлист', icon: 'plus', onClick: async () => {
          const p = V.C && V.C.createPlaylist ? await V.C.createPlaylist() : null;
          if (p) go(`/playlist/${(p.owner && p.owner.uid) || p.uid || lib.account.uid}/${p.kind}`);
        } },
        { label: 'Перенести из другого сервиса', icon: 'download', onClick: () => go('/import') },
      ]),
    }, ui.icon('plus', 22));
    const rail = h('nav', { class: 'sun-rail sb-sun', 'aria-label': 'Меню' },
      h('div', { class: 'sun-rail-group' },
        railButton('home', 'Главная', '/', 'home'),
        railButton('library', 'Коллекция', '/collection/playlists', 'collection', badge),
        railButton('globe', 'Мои сервисы', '/services', 'services'),
        railButton('trophy', 'Достижения', '/achievements', 'achievements'),
        railButton('settings', 'Настройки', '/settings', 'settings')),
      h('i', { class: 'sun-rail-sep' }),
      liked,
      h('i', { class: 'sun-rail-sep' }),
      covers,
      create);
    paintCovers();
    bus.on('playlists', paintCovers);
    return rail;
  }

  function mountRail() {
    const sb = document.getElementById('sidebar');
    if (!sb || sb.querySelector('.sun-rail')) return;
    sb.append(buildRail());
    if (V.panels && V.panels.markActive) V.panels.markActive();
  }

  // ---------- Плеер: круглая обложка с кольцом прогресса ----------

  const RING_R = 46;
  const RING_C = 2 * Math.PI * RING_R;

  function ringSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('class', 'sun-ring');
    svg.setAttribute('aria-hidden', 'true');
    const dots = document.createElementNS(ns, 'circle');
    dots.setAttribute('class', 'sun-ring-dots');
    const prog = document.createElementNS(ns, 'circle');
    prog.setAttribute('class', 'sun-ring-prog');
    for (const c of [dots, prog]) {
      c.setAttribute('cx', '50');
      c.setAttribute('cy', '50');
      c.setAttribute('r', String(RING_R));
      svg.append(c);
    }
    prog.style.strokeDasharray = `${RING_C}`;
    prog.style.strokeDashoffset = `${RING_C}`;
    return { svg, prog };
  }

  function mountPlayer() {
    const player = document.getElementById('player');
    if (!player || player.querySelector('.sun-ring')) return;
    const coverBox = player.querySelector('.pb-cover');
    if (!coverBox) return;
    const { svg, prog } = ringSvg();
    const ringWrap = h('div', { class: 'sun-cover-wrap' });
    coverBox.parentNode.insertBefore(ringWrap, coverBox);
    ringWrap.append(svg, coverBox);
    const p = V.player;
    const paint = () => {
      const d = p.duration;
      const frac = d > 0 ? Math.max(0, Math.min(1, p.currentTime / d)) : 0;
      prog.style.strokeDashoffset = String(RING_C * (1 - frac));
    };
    bus.on('player:time', paint);
    setInterval(() => {
      if (isOn() && !p.paused && !(V.perf && V.perf.hidden) && player.isConnected) paint();
    }, 500);
    // Перемотка по кольцу: угол от верхней точки по часовой стрелке.
    const seekAt = (e) => {
      const r = ringWrap.getBoundingClientRect();
      const x = e.clientX - (r.left + r.width / 2);
      const y = e.clientY - (r.top + r.height / 2);
      const dist = Math.hypot(x, y);
      if (dist < r.width * 0.36) return false; // по самой обложке — обычный клик (полный экран)
      let a = Math.atan2(x, -y);
      if (a < 0) a += 2 * Math.PI;
      if (p.current && p.duration > 0) p.seek((a / (2 * Math.PI)) * p.duration);
      return true;
    };
    ringWrap.addEventListener('pointerdown', (e) => {
      if (!isOn()) return;
      if (seekAt(e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);

    // «Нравится» и «не нравится» обрамляют кнопки управления, подмена — рядом с меню слева.
    // «В плейлист» на компьютере живёт в меню «⋯», на телефоне остаётся в мини-плеере.
    const controls = player.querySelector('.pb-controls');
    const addBtn = ui.iconButton('queueAdd', 'Добавить в плейлист', (e) => {
      if (p.current && V.C && V.C.playlistSubmenu && !p.current.external) ui.menu(e.currentTarget, V.C.playlistSubmenu(p.current));
      else if (p.current) ui.toast('Этот трек нельзя добавить в плейлист', 'error');
    }, { cls: 'pb-btn sun-only sun-add' });
    const editBtn = ui.iconButton('pencil', 'Подменить трек', () => {
      if (p.current && V.replace && V.replace.openPicker) V.replace.openPicker(p.current);
    }, { cls: 'pb-btn sun-only sun-edit' });
    // Живые полоски справа: уровни из анализатора звука (если он есть), иначе — просто анимация.
    const viz = h('div', { class: 'sun-viz sun-only', 'aria-hidden': 'true' }, Array.from({ length: 14 }, () => h('i')));
    const right = player.querySelector('.pb-right');
    if (right) right.prepend(viz);
    const arrange = () => {
      if (!controls) return;
      if (isOn()) {
        const like = player.querySelector('.pb-like');
        const dislike = player.querySelector('.pb-dislike');
        const left = player.querySelector('.pb-left');
        if (V.isAndroid && matchMedia('(max-width: 900px)').matches) {
          // Телефонный мини-плеер сохраняет собственный компактный порядок.
          const shuffle = player.querySelector('.pb-shuffle');
          controls.prepend(...[like, addBtn, editBtn, shuffle].filter(Boolean));
        } else {
          addBtn.remove();
          if (like) controls.prepend(like);
          if (dislike) {
            controls.append(dislike);
            ui.setIcon(dislike, 'heartCrack', 20); // пара к сердечку; в других стилях — свой значок
          }
          if (left) left.append(editBtn);
        }
      } else {
        // Убираем Sunshine-действия из общей раскладки других стилей.
        addBtn.remove();
        editBtn.remove();
        const dislike = player.querySelector('.pb-dislike');
        if (dislike) ui.setIcon(dislike, 'ban', 18);
      }
    };
    arrange();
    bus.on('look:style', () => setTimeout(arrange, 0));
    if (V.isAndroid) matchMedia('(max-width: 900px)').addEventListener('change', arrange);
    let raf = 0;
    const bars = [...viz.children];
    const freq = new Uint8Array(256);
    const loop = () => {
      raf = 0;
      if (!viz.isConnected || !isOn() || p.paused || (V.perf && V.perf.hidden)) {
        bars.forEach((b) => { b.style.transform = 'scaleY(0.18)'; });
        return;
      }
      const an = p.graph && p.graph.analyser;
      if (an) {
        an.getByteFrequencyData(freq);
        bars.forEach((b, i) => {
          const lo = Math.floor(Math.pow(i / bars.length, 1.6) * 180) + 1;
          const hi = Math.floor(Math.pow((i + 1) / bars.length, 1.6) * 180) + 2;
          let m = 0;
          for (let k = lo; k < hi; k++) m = Math.max(m, freq[k]);
          b.style.transform = `scaleY(${Math.max(0.12, m / 255).toFixed(3)})`;
        });
        viz.classList.remove('idle');
      } else {
        viz.classList.add('idle');
      }
      // Без анализатора полоски анимирует CSS — JS-цикл не нужен.
      if (an) raf = requestAnimationFrame(loop);
    };
    const kick = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (p.paused) bars.forEach((b) => { b.style.transform = 'scaleY(0.18)'; });
      if (viz.isConnected && isOn() && !p.paused && !(V.perf && V.perf.hidden)) raf = requestAnimationFrame(loop);
    };
    bus.on('player:state', kick);
    bus.on('player:graph', kick);
    bus.on('perf:visibility', kick);
    bus.on('look:style', kick);
    kick();
  }

  // ---------- Панель справа: обложка и название над текстом ----------

  function mountPanel() {
    const panel = document.getElementById('side-panel');
    if (!panel || panel.querySelector('.sun-np')) return;
    const np = h('div', { class: 'sun-np sun-only' });
    const paint = () => {
      const t = V.player.current;
      np.replaceChildren(
        h('div', { class: 'sun-np-cover' }, ui.coverImg(t ? ui.trackCover(t) : null, 400, { eager: true })),
        h('div', { class: 'sun-np-title', translate: 'no' }, t ? ui.fullTitle(t) : 'Ничего не играет'),
        h('div', { class: 'sun-np-artist', translate: 'no' }, t ? ui.artistsText(t) : ''));
    };
    const head = panel.querySelector('.panel-head');
    if (head) head.after(np);
    else panel.prepend(np);
    paint();
    bus.on('player:track', paint);
  }

  // В Sunshine текст песни справа виден всегда (панель можно закрыть — до следующего запуска стиля).
  function ensurePanel() {
    if (!isOn() || !V.panel) return;
    if (!V.panel.mode) V.panel.open('lyrics');
  }

  // ---------- Карточка «Рекомендации» на главной ----------

  let rec = null; // рекомендованный трек (по кнопке «обновить»), пока не сменится играющий

  async function fetchRecommendation() {
    const cur = V.player.current;
    try {
      if (cur && !cur.external) {
        const r = await V.call('similar', String(cur.id));
        const list = ((r && r.similarTracks) || []).filter((t) => t && String(t.id) !== String(cur.id));
        if (list.length) return list[Math.floor(Math.random() * Math.min(list.length, 12))];
      }
      const liked = lib.recentLiked ? await lib.recentLiked(30) : [];
      if (liked.length) return liked[Math.floor(Math.random() * liked.length)];
    } catch (e) {
      console.warn('sunshine: recommendation', e);
    }
    return null;
  }

  function hero() {
    const wrap = h('section', { class: 'sun-hero' });
    const coverEl = h('div', { class: 'sun-hero-cover' });
    const titleEl = h('div', { class: 'sun-hero-title', translate: 'no' });
    const artistEl = h('div', { class: 'sun-hero-artist', translate: 'no' });
    const playBtn = h('button', { type: 'button', class: 'sun-hero-play', 'aria-label': 'Слушать' });
    const refresh = ui.iconButton('refresh', 'Другая рекомендация', async () => {
      refresh.classList.add('spin');
      const t = await fetchRecommendation();
      refresh.classList.remove('spin');
      if (t) {
        rec = t;
        paint();
      } else {
        ui.toast('Не удалось подобрать рекомендацию', 'error');
      }
    }, { cls: 'sun-hero-refresh', size: 18 });
    const wave = h('button', {
      type: 'button',
      class: 'sun-hero-wave',
      onclick: () => V.player.startStation(V.WAVE || 'user:onyourwave', 'Моя волна'),
    }, ui.icon('play', 16), h('span', null, 'Запустить волну'));
    const shown = () => rec || V.player.current || null;
    function paint() {
      const t = shown();
      const playingIt = !!t && V.player.current && String(V.player.current.id) === String(t.id);
      coverEl.replaceChildren(t
        ? ui.coverImg(ui.trackCover(t), 600, { eager: true })
        : h('div', { class: 'sun-hero-wave-art', html: V.panels && V.panels.YM_BURST ? V.panels.YM_BURST : '' }), playBtn);
      titleEl.textContent = t ? t.title : 'Моя волна';
      artistEl.textContent = t ? ui.artistsText(t) : 'Бесконечный поток музыки под ваш вкус';
      playBtn.replaceChildren(ui.icon(playingIt && !V.player.paused ? 'pause' : 'play', 26));
      playBtn.onclick = () => {
        if (!t) {
          V.player.startStation(V.WAVE || 'user:onyourwave', 'Моя волна');
        } else if (playingIt) {
          V.player.toggle();
        } else {
          V.player.playList([t], 0, { type: 'recommendation', key: `rec:${t.id}`, title: 'Рекомендации' });
          rec = null;
        }
      };
      wrap.classList.toggle('has-track', !!t);
    }
    wrap.append(
      h('div', { class: 'sun-hero-head' }, h('span', null, 'Рекомендации'), h('div', { class: 'sun-hero-tools' }, refresh, wave)),
      h('div', { class: 'sun-hero-body' }, coverEl, titleEl, artistEl));
    paint();
    ui.live(wrap, 'player:track', () => {
      if (rec && V.player.current && String(V.player.current.id) === String(rec.id)) rec = null;
      paint();
    });
    ui.live(wrap, 'player:state', paint);
    return wrap;
  }

  // ---------- Подключение ----------

  function applyBodyState() {
    document.body.classList.toggle('is-playing', !!(V.player && V.player.current && !V.player.paused));
  }

  function init() {
    mountRail();
    mountPlayer();
    mountPanel();
    applyBodyState();
    ensurePanel();
  }

  bus.on('player:state', applyBodyState);
  // Боковое меню и плеер могут перестроиться (вход в аккаунт) — тогда снова добавим свои элементы.
  bus.on('account', () => setTimeout(init, 0));
  bus.on('look:style', (id) => {
    if (id === 'sunshine') setTimeout(init, 0);
  });
  // Главный экран строится после входа (app.js) — ждём сайдбар и плеер.
  const tryInit = () => {
    if (document.getElementById('sidebar') && document.getElementById('sidebar').children.length && document.querySelector('#player .pb-cover')) init();
    else setTimeout(tryInit, 300);
  };
  tryInit();

  V.sunshine = { hero, isOn };
})();
