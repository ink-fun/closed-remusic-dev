'use strict';

/*
 * Полноэкранный режим: большая обложка слева и синхронный текст песни справа.
 * Открывается кликом по обложке в плеере, кнопкой «Полноэкранный режим» или клавишей F.
 * Оформление (фон, шрифт, размер, цвет текста…) — в настройках, раздел «Полноэкранный текст».
 * Если у трека есть видео исполнителя (backgroundVideoUri), оно играет на фоне без звука (настройка fs.video).
 */
(function () {
  const V = window.V;
  const { ui, bus, settings, C } = V;
  const { h } = ui;
  const P = () => V.player;

  const FOLLOW_PAUSE = 4000; // после ручной прокрутки текст не «тянет» к текущей строке 4 с
  const IDLE_MS = 3000;
  const reducedMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

  let el = null;
  const r = {}; // ссылки на элементы
  let isOpen = false;
  let enteredFs = false;
  let prevFocus = null;
  let trackId = null;
  let lyricsSeq = 0;
  let lines = null;
  let lineEls = [];
  let active = -2;
  let curData = null; // текст на экране — для перерисовки с переводом / латиницей
  let raf = 0;
  let scrollAnim = 0;
  let userScrollAt = 0;
  let freeTimer = 0;
  let idleTimer = 0;
  let detachPulse = null;
  let lookSeq = 0;
  let front = 0; // какая из двух картинок фона сейчас видна

  const cfg = () => settings.get('fs') || {};

  // ---------- Разметка ----------

  function build() {
    r.fill = h('div', { class: 'fs-bg-fill' });
    r.image = h('div', { class: 'fs-bg-image' });
    // Обложка на фоне медленно плывёт. Размываем её один раз в холст (glass.js): CSS-фильтр на движущемся
    // слое пересчитывался каждый кадр и съедал три кадра из четырёх.
    r.covers = [0, 1].map((i) => {
      const c = h('canvas', { class: 'fs-bg-cover', width: 1, height: 1 });
      const img = new Image();
      img.decoding = 'async';
      img.addEventListener('load', () => {
        if (c.dataset.want !== c.dataset.src) return;
        softCover(c);
        c.classList.add('show');
        r.covers[i ? 0 : 1].classList.remove('show');
        front = i;
      });
      c.img = img;
      return c;
    });
    r.pulse = h('div', { class: 'fs-pulse' });
    r.video = h('video', { class: 'fs-bg-video', loop: true, playsinline: true, preload: 'auto', disablepictureinpicture: true, disableremoteplayback: true, 'aria-hidden': 'true' });
    r.video.muted = true;
    r.video.defaultMuted = true;
    r.video.addEventListener('playing', () => {
      if (videoUrl) el.classList.add('has-video');
    });
    r.video.addEventListener('error', () => failVideo(videoUrl));
    const bg = h('div', { class: 'fs-bg', 'aria-hidden': 'true' }, r.fill, r.image, r.covers, r.video, r.pulse, h('div', { class: 'fs-bg-dim' }));

    r.source = h('div', { class: 'fs-source' });
    r.lyricsBtn = ui.iconButton('lyrics', 'Показывать текст', () => settings.patch('fs', { lyrics: cfg().lyrics === false }), { cls: 'fs-btn fs-lyrics-btn' });
    // Видео исполнителя: быстро выключить/включить (кнопка видна, только если у трека есть видео).
    r.videoBtn = ui.iconButton('film', 'Видео на фоне', () => settings.patch('fs', { video: cfg().video === false }), { cls: 'fs-btn fs-video-btn' });
    r.videoBtn.hidden = true;
    r.screenBtn = ui.iconButton('screen', 'Во весь экран', toggleRealFullscreen, { cls: 'fs-btn fs-screen-btn' });
    // Перевод текста на язык интерфейса и латиница (lyrics-tr.js) — видны, только если к тексту применимы.
    r.trBtn = ui.iconButton('globe', 'Перевод', () => settings.set('lyricsTranslate', !V.lyricsTr.prefs().translate), { cls: 'fs-btn fs-tr-btn' });
    r.latBtn = ui.iconButton('caseSensitive', 'Латиница', () => settings.set('lyricsLatin', !V.lyricsTr.prefs().latin), { cls: 'fs-btn fs-lat-btn' });
    r.trBtn.hidden = true;
    r.latBtn.hidden = true;
    const settingsBtn = ui.iconButton('settings', 'Настроить полноэкранный режим', () => V.go('/settings?section=fs'), { cls: 'fs-btn fs-settings-btn' });
    // «⋯» — меню трека с «Подменить трек…» первым пунктом (на телефоне меню есть на экране плеера).
    const moreBtn = V.isAndroid ? null : ui.iconButton('more', 'Ещё: подменить трек и другое', (e) => {
      e.stopPropagation();
      if (P().current) C.trackMenu(e.currentTarget, P().current, { replaceFirst: true });
    }, { cls: 'fs-btn fs-more-btn' });
    r.closeBtn = ui.iconButton('chevronDown', 'Свернуть (Esc)', close, { cls: 'fs-btn fs-close' });
    const top = h('div', { class: 'fs-top fs-hideable' },
      h('div', { class: 'fs-top-left' }, h('span', { class: 'fs-kicker' }, 'Сейчас играет'), r.source),
      h('div', { class: 'fs-top-actions' }, moreBtn, r.trBtn, r.latBtn, r.videoBtn, r.lyricsBtn, r.screenBtn, settingsBtn, r.closeBtn));

    r.art = h('div', { class: 'fs-art' });
    r.title = h('div', { class: 'fs-title' });
    r.artists = h('div', { class: 'fs-artists' });
    r.artists.addEventListener('click', (e) => {
      if (e.target.closest('.link-btn')) setTimeout(close, 0);
    });
    r.like = C.likeButton(null, 26, 'fs-like');
    r.dislike = ui.iconButton('ban', 'Не рекомендовать', () => P().current && V.lib.dislike(P().current), { cls: 'fs-btn fs-dislike', size: 22 });
    r.cur = h('span', { class: 'fs-time' }, '0:00');
    r.dur = h('span', { class: 'fs-time' }, '0:00');
    r.seek = h('input', { type: 'range', class: 'range fs-range', min: '0', max: '1000', step: '1', value: '0', 'aria-label': 'Позиция воспроизведения' });
    let dragging = false;
    r.seek.addEventListener('input', () => {
      dragging = true;
      const v = Number(r.seek.value);
      r.seek.style.setProperty('--p', `${v / 10}%`);
      r.cur.textContent = ui.fmtTime((v / 1000) * P().duration);
    });
    r.seek.addEventListener('change', () => {
      P().seek((Number(r.seek.value) / 1000) * P().duration);
      dragging = false;
      userScrollAt = 0;
      renderTime();
    });
    r.isDragging = () => dragging;
    r.shuffle = ui.iconButton('shuffle', 'Перемешать', () => P().toggleShuffle(), { cls: 'fs-ctl', size: 22 });
    r.prev = ui.iconButton('prev', 'Предыдущий трек', () => P().prev(), { cls: 'fs-ctl', size: 28 });
    r.play = ui.iconButton('play', 'Слушать', () => P().toggle(), { cls: 'fs-play', size: 30 });
    r.next = ui.iconButton('next', 'Следующий трек', () => P().next(), { cls: 'fs-ctl', size: 28 });
    r.repeat = ui.iconButton('repeat', 'Повтор', () => P().cycleRepeat(), { cls: 'fs-ctl', size: 22 });
    r.note = h('div', { class: 'fs-note' });
    const info = h('div', { class: 'fs-info' },
      h('div', { class: 'fs-meta' }, h('div', { class: 'fs-meta-text' }, r.title, r.artists), r.dislike, r.like),
      h('div', { class: 'fs-seek fs-hideable' }, r.cur, r.seek, r.dur),
      h('div', { class: 'fs-controls fs-hideable' }, r.shuffle, r.prev, r.play, r.next, r.repeat),
      r.note);
    const left = h('div', { class: 'fs-left' }, r.art, info);

    r.box = h('div', { class: 'fs-lyrics', tabindex: '-1' });
    r.resume = h('button', { type: 'button', class: 'fs-resume', onclick: () => resumeFollow(true) }, ui.icon('chevronDown', 16), h('span', null, 'К текущей строке'));
    const right = h('div', { class: 'fs-right' }, r.box, r.resume);

    el = h('div', { id: 'fs-view', class: 'fs-view', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Обложка и текст песни', hidden: true },
      bg, top, h('div', { class: 'fs-main' }, left, right));
    document.body.insertBefore(el, document.getElementById('modal-root'));

    // Ручная прокрутка текста ненадолго отключает слежение за текущей строкой.
    const markUser = () => {
      userScrollAt = Date.now();
      cancelAnimationFrame(scrollAnim);
      el.classList.add('ly-free');
      clearTimeout(freeTimer);
      freeTimer = setTimeout(() => resumeFollow(false), FOLLOW_PAUSE + 50);
    };
    r.box.addEventListener('wheel', markUser, { passive: true });
    r.box.addEventListener('touchmove', markUser, { passive: true });
    r.box.addEventListener('keydown', (e) => {
      if (['PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) markUser();
    });
    // ПКМ по тексту: копировать выделенное или открыть редактор с таймингами.
    r.box.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.fs-ly-src')) return;
      const t = P().current;
      if (!curData || !t || !V.lyrics.contextMenu) return;
      V.lyrics.contextMenu(e, t, curData);
    });

    for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel']) el.addEventListener(ev, wake, { passive: true });
    window.addEventListener('blur', () => {
      if (isOpen) wake();
    });
  }

  // ---------- Оформление ----------

  async function applyLook() {
    if (!el) return;
    const seq = ++lookSeq;
    const c = cfg();
    const st = el.style;
    const bgMode = ['cover', 'color', 'image', 'pulse'].includes(c.bg) ? c.bg : 'cover';
    el.dataset.bg = bgMode;
    el.dataset.align = ['left', 'center', 'right'].includes(c.align) ? c.align : 'left';
    st.setProperty('--fs-size', `${clamp(num(c.size, 40), 20, 80)}px`);
    st.setProperty('--fs-weight', String(clamp(num(c.weight, 800), 300, 900)));
    st.setProperty('--fs-blur', `${clamp(num(c.blur, 70), 0, 140)}px`);
    st.setProperty('--fs-dim', String(clamp(num(c.dim, 45), 0, 90) / 100));
    softCovers();
    st.setProperty('--fs-video-op', String(clamp(num(c.videoOpacity, 55), 10, 100) / 100));
    const videoOn = c.video !== false;
    r.videoBtn.classList.toggle('active', videoOn);
    r.videoBtn.setAttribute('aria-pressed', String(videoOn));
    r.videoBtn.title = videoOn ? 'Выключить видео на фоне' : 'Включить видео на фоне';
    r.videoBtn.setAttribute('aria-label', r.videoBtn.title);
    el.classList.toggle('blur-lines', c.blurLines !== false);
    el.classList.toggle('no-cover', c.showCover === false);
    el.classList.toggle('lyrics-off', c.lyrics === false);
    el.classList.toggle('text-cover', c.textColor === 'cover');
    el.classList.toggle('motion', c.motion !== false && !reducedMotion.matches);
    r.lyricsBtn.classList.toggle('active', c.lyrics !== false);
    r.lyricsBtn.setAttribute('aria-pressed', String(c.lyrics !== false));
    r.fill.style.background = bgMode === 'color' ? ui.safeColor(c.color) || '#17151f' : '';
    paintAccent();
    if (isOpen) syncPulse();
    if (bgMode === 'image') {
      const url = await V.look.imageUrl('fs');
      if (seq !== lookSeq) return;
      r.image.style.backgroundImage = url ? `url("${url}")` : '';
      el.classList.toggle('bg-missing', !url);
    } else {
      r.image.style.backgroundImage = '';
      el.classList.remove('bg-missing');
    }
    const fam = await V.look.fontFamily(c.font, 'fs');
    if (seq !== lookSeq) return;
    if (fam) st.setProperty('--fs-font', fam);
    else st.removeProperty('--fs-font');
    requestAnimationFrame(() => follow(true));
  }

  function paintAccent() {
    if (!el) return;
    const c = V.color.ensureBright(V.color.cover() || '#ffffff', 0.42);
    el.style.setProperty('--fs-accent', c);
    const rgb = V.color.hexToRgb(c) || [255, 255, 255];
    el.style.setProperty('--fs-accent-rgb', rgb.join(', '));
  }

  function syncPulse() {
    const want = isOpen && cfg().bg === 'pulse';
    if (want && !detachPulse) {
      detachPulse = V.pulse.attach(r.pulse, { color: () => V.pulse.colorFor(cfg().pulseColor || 'auto'), base: 0.16 });
    } else if (!want && detachPulse) {
      detachPulse();
      detachPulse = null;
    } else if (want) {
      V.pulse.refreshColors();
    }
  }

  function paintBgCover(t) {
    const url = t ? ui.cover(ui.trackCover(t), 400) || '' : '';
    const cur = r.covers[front];
    if ((cur.dataset.want || '') === url) return;
    const nxt = r.covers[front ? 0 : 1];
    for (const img of r.covers) img.dataset.want = url;
    if (!url) {
      for (const img of r.covers) img.classList.remove('show');
      return;
    }
    nxt.dataset.src = url;
    nxt.img.src = url;
  }

  function softCover(c) {
    // 1.3 — обложка на 30% больше окна (.fs-bg-cover в features.css).
    V.glass.soft(c, c.img, { blur: clamp(num(cfg().blur, 70), 0, 140), extra: 'saturate(1.45) brightness(0.9)', box: [innerWidth * 1.3, innerHeight * 1.3] });
  }
  const softCovers = ui.debounce(() => {
    if (isOpen) r.covers.filter((c) => c.classList.contains('show')).forEach(softCover);
  }, 200);
  window.addEventListener('resize', softCovers);

  // ---------- Видео исполнителя на фоне ----------

  let videoUrl = '';
  let hls = null;
  let hlsLoad = null;
  /** Ссылка на фоновое видео трека (поле backgroundVideoUri в ответе Яндекс Музыки). */
  // Клип с YouTube: если трек звучит с YouTube (трек YouTube или подмена на YouTube), на фоне идёт сам ролик —
  // синхронно со звуком, вместо видео исполнителя из Яндекса. Ссылка живёт несколько часов — кэш на 3 часа.
  const clipCache = new Map();
  let clipKey = '';
  function ytIdOf(t) {
    if (!t) return '';
    if (t.external && t.external.source === 'youtube') return String(t.external.id || '');
    const m = V.replace && V.replace.activeMapping ? V.replace.activeMapping(t) : null;
    if (m && m.source === 'youtube') return String(m.id || '');
    const c = V.community && V.community.activeFor ? V.community.activeFor(t) : null;
    if (c && c.source === 'youtube') return String(c.id || '');
    return '';
  }
  function clipOf(t) {
    const id = ytIdOf(t);
    if (!/^[A-Za-z0-9_-]{11}$/.test(id) || !V.ext) return '';
    const c = clipCache.get(id);
    if (c && Date.now() - c.at < 3 * 3600 * 1000) return c.url;
    if (!c || (c.url && Date.now() - c.at >= 3 * 3600 * 1000)) {
      clipCache.set(id, { url: '', at: Date.now(), loading: true });
      V.ext('ytVideo', id).then((v) => {
        clipCache.set(id, { url: v && v.url ? String(v.url) : '', at: Date.now() });
        syncVideo();
      }).catch(() => clipCache.set(id, { url: '', at: Date.now() }));
    }
    return '';
  }
  const isClip = () => !!clipKey && clipKey === videoUrl;
  /** Клип идёт в такт со звуком: та же позиция и скорость. */
  function syncClip(force) {
    if (!el || !isClip()) return;
    const v = r.video;
    const p = P();
    const rate = p.audio && p.audio.playbackRate ? p.audio.playbackRate : 1;
    if (Math.abs(v.playbackRate - rate) > 0.01) v.playbackRate = rate;
    const t = p.currentTime || 0;
    if (force || Math.abs((v.currentTime || 0) - t) > 0.35) {
      try { v.currentTime = t; } catch { /* ignore */ }
    }
  }
  setInterval(() => {
    if (isOpen && isClip() && !P().paused) syncClip(false);
  }, 1000);
  V.bus.on('player:time', () => {
    if (isOpen && isClip()) syncClip(false);
  });

  function videoOf(t) {
    const clip = clipOf(t);
    if (clip) return clip;
    if (!t || t.external) return '';
    const al = t.albums && t.albums[0];
    const u = t.backgroundVideoUri || (al && al.backgroundVideoUri) || '';
    return typeof u === 'string' && /^https:\/\//i.test(u) ? u : '';
  }
  /** hls.js (vendor/hls.light.min.js) подгружается только для видео в формате HLS. */
  function loadHls() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (!hlsLoad) {
      hlsLoad = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'vendor/hls.light.min.js';
        s.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('hls.js не загрузился')));
        s.onerror = () => {
          hlsLoad = null;
          reject(new Error('hls.js не загрузился'));
        };
        document.head.append(s);
      });
    }
    return hlsLoad;
  }
  function stopVideo() {
    videoUrl = '';
    clipKey = '';
    if (!el) return;
    el.classList.remove('has-video');
    if (hls) {
      hls.destroy();
      hls = null;
    }
    const v = r.video;
    v.pause();
    if (v.getAttribute('src')) {
      v.removeAttribute('src');
      v.load();
    }
  }
  function failVideo(url) {
    if (!url || videoUrl !== url) return;
    console.warn('Фоновое видео не загрузилось', url);
    stopVideo();
  }
  function playVideo() {
    if (!el || !videoUrl) return;
    if (isClip()) syncClip(true);
    if (isOpen && !P().paused && !document.hidden) r.video.play().catch(() => {});
    else r.video.pause();
  }
  async function syncVideo() {
    if (!el) return;
    r.videoBtn.hidden = !videoOf(P().current);
    const want = isOpen && cfg().video !== false ? videoOf(P().current) : '';
    if (want === videoUrl) {
      playVideo();
      return;
    }
    stopVideo();
    if (!want) return;
    videoUrl = want;
    const v = r.video;
    const clip = clipOf(P().current) === want;
    clipKey = clip ? want : '';
    v.loop = !clip;
    try {
      if (/\.m3u8(\?|#|$)/i.test(want) && !v.canPlayType('application/vnd.apple.mpegurl')) {
        const Hls = await loadHls();
        if (videoUrl !== want) return;
        if (!Hls.isSupported()) throw new Error('HLS не поддерживается');
        hls = new Hls({ enableWorker: false, capLevelToPlayerSize: true, maxBufferLength: 20, startLevel: -1 });
        hls.on(Hls.Events.ERROR, (_e, d) => {
          if (d && d.fatal) failVideo(want);
        });
        hls.loadSource(want);
        hls.attachMedia(v);
      } else {
        v.src = want;
      }
    } catch (e) {
      failVideo(want);
      return;
    }
    playVideo();
  }

  // ---------- Трек, состояние, время ----------

  function sourceText() {
    const p = P();
    if (p.station) return p.station.title || 'Радио';
    return (p.context && p.context.title) || '';
  }

  function renderTrack(force) {
    const t = P().current;
    if (!t) {
      close();
      return;
    }
    const id = String(t.id);
    r.source.textContent = sourceText();
    if (!force && id === trackId) return;
    trackId = id;
    r.art.replaceChildren(ui.coverImg(ui.trackCover(t), 1000, { eager: true, alt: '' }));
    r.title.textContent = ui.fullTitle(t);
    r.title.title = ui.fullTitle(t);
    r.artists.replaceChildren(C.artistLinks(t.artists));
    C.setLikeTrack(r.like, t);
    r.dislike.disabled = false;
    paintBgCover(t);
    syncVideo();
    loadLyrics(t);
    renderTime();
  }

  const REPEAT_LABELS = { off: 'Повтор выключен', all: 'Повторять всё', one: 'Повторять трек' };
  function renderState() {
    if (!el) return;
    const p = P();
    const playing = !!p.current && !p.paused;
    ui.setIcon(r.play, playing ? 'pause' : 'play', 30);
    const label = playing ? 'Пауза' : 'Слушать';
    r.play.setAttribute('aria-label', label);
    r.play.title = label;
    r.play.classList.toggle('loading', !!p.loading);
    const st = !!p.station;
    r.shuffle.disabled = st;
    r.repeat.disabled = false;
    r.shuffle.classList.toggle('active', p.shuffle && !st);
    ui.setIcon(r.repeat, p.effectiveRepeat === 'one' ? 'repeatOne' : 'repeat', 22);
    r.repeat.classList.toggle('active', p.effectiveRepeat !== 'off');
    r.repeat.setAttribute('aria-pressed', String(p.effectiveRepeat !== 'off'));
    r.repeat.title = REPEAT_LABELS[p.effectiveRepeat] || 'Повтор';
    r.repeat.setAttribute('aria-label', r.repeat.title);
    el.classList.toggle('paused', !playing);
    playVideo();
    if (playing) wake();
    else el.classList.remove('idle');
    if (isOpen) loop();
  }

  function renderTime() {
    if (!el || r.isDragging()) return;
    const p = P();
    const d = p.duration;
    const c = p.currentTime;
    const v = d > 0 ? Math.min(1000, Math.round((c / d) * 1000)) : 0;
    r.seek.value = String(v);
    r.seek.style.setProperty('--p', `${v / 10}%`);
    r.cur.textContent = ui.fmtTime(c);
    r.dur.textContent = ui.fmtTime(d);
  }

  // ---------- Текст песни ----------

  async function loadLyrics(t) {
    const seq = ++lyricsSeq;
    lines = null;
    lineEls = [];
    active = -2;
    el.classList.remove('no-lyrics', 'plain-lyrics');
    r.note.textContent = '';
    curData = null;
    r.trBtn.hidden = true;
    r.latBtn.hidden = true;
    let data = V.lyrics.peek(t);
    if (!data) {
      el.classList.add('ly-loading');
      r.box.replaceChildren(h('div', { class: 'fs-ly-state' }, ui.spinner('Загружаем текст…')));
      data = await V.lyrics.get(t);
      if (seq !== lyricsSeq) return;
    }
    el.classList.remove('ly-loading');
    drawLyrics(data || { none: true });
  }

  function drawLyrics(data, keep = false) {
    curData = data;
    const t = P().current;
    const LT = V.lyricsTr;
    const v = LT && t && (data.lines || data.plain) ? LT.view(t, data) : null;
    const changed = !!(v && (v.latin || v.state === 'ready'));
    paintTools(t, data, v);
    const top = keep ? r.box.scrollTop : 0;
    if (!keep) resumeFollow(false);
    r.box.scrollTop = 0;
    if (data.lines && data.lines.length) {
      lines = data.lines;
      const list = changed && v.lines ? v.lines : lines;
      lineEls = list.map((l) => h('button', {
        type: 'button',
        class: 'fs-line' + (l.text ? '' : ' gap') + (l.sub ? ' has-sub' : ''),
        tabindex: '-1',
        onclick: () => {
          const s = window.getSelection();
          if (s && String(s).trim()) return; // выделение мышью не перематывает
          P().seek(l.t);
          if (P().paused) P().toggle();
          resumeFollow(true);
        },
      }, l.text ? (changed ? LT.lineContent(l) : l.text) : h('span', { class: 'fs-dots', 'aria-label': 'Проигрыш' }, h('i'), h('i'), h('i'))));
      const credits = data.writers && data.writers.length ? h('div', { class: 'fs-credits' }, `Авторы: ${data.writers.join(', ')}`) : null;
      r.box.replaceChildren(h('div', { class: 'fs-lines' + (changed && v.state === 'ready' ? ' with-sub' : '') }, lineEls), credits, srcBtn(data));
      if (keep) r.box.scrollTop = top;
      active = -2;
      tick(!keep);
      return;
    }
    if (data.plain) {
      el.classList.add('plain-lyrics');
      const body = changed && v.plain
        ? h('div', { class: 'fs-plain split' + (v.state === 'ready' ? ' with-sub' : '') },
          v.plain.map((x) => h('div', { class: 'fs-pl' + (x.text ? '' : ' gap') + (x.sub ? ' has-sub' : '') }, x.text ? LT.lineContent(x) : '\u00a0')))
        : h('div', { class: 'fs-plain' }, data.plain);
      r.box.replaceChildren(body, srcBtn(data));
      if (keep) r.box.scrollTop = top;
      return;
    }
    el.classList.add('no-lyrics');
    r.box.replaceChildren();
    r.note.replaceChildren(
      h('span', null, data.error ? 'Не удалось загрузить текст песни' : data.picked && data.source ? `В ${data.source} текста нет` : 'У этого трека нет текста'),
      srcBtn(data));
  }

  /** Кнопки «Перевод» и «Латиница» в верхней панели. */
  function paintTools(t, data, v) {
    const LT = V.lyricsTr;
    const has = !!(LT && t && data && (data.lines || data.plain));
    const pf = LT ? LT.prefs() : { translate: false, latin: false };
    const showTr = has && (LT.canTranslate(data) || (pf.translate && v && v.state === 'same'));
    const showLat = has && LT.canLatin(data);
    r.trBtn.hidden = !showTr;
    r.latBtn.hidden = !showLat;
    if (showTr) {
      const busy = pf.translate && v && v.state === 'pending';
      const failed = pf.translate && v && v.state === 'error';
      r.trBtn.classList.toggle('active', pf.translate);
      r.trBtn.classList.toggle('busy', !!busy);
      r.trBtn.setAttribute('aria-pressed', String(pf.translate));
      const tip = busy ? 'Переводим…' : failed ? 'Перевод недоступен' : pf.translate ? 'Скрыть перевод' : V.i18n.t('Перевести на язык интерфейса ({0})', V.i18n.name(V.i18n.lang));
      r.trBtn.title = tip;
      r.trBtn.setAttribute('aria-label', tip);
    }
    if (showLat) {
      r.latBtn.classList.toggle('active', pf.latin);
      r.latBtn.setAttribute('aria-pressed', String(pf.latin));
      const tip = pf.latin ? 'Показать как в оригинале' : 'Показать текст латиницей';
      r.latBtn.title = tip;
      r.latBtn.setAttribute('aria-label', tip);
    }
  }

  /** «Текст: LRCLIB ▾» — выбрать базу текстов для трека. */
  function srcBtn(data) {
    const t = P().current;
    return t && V.lyrics.sourceButton ? V.lyrics.sourceButton(t, data, 'fs-ly-src') : null;
  }

  function tick(instant = false) {
    if (!lines || !lineEls.length) return;
    const i = V.lyrics.indexAt(lines, P().currentTime + 0.2);
    if (i === active && !instant) return;
    active = i;
    for (let k = 0; k < lineEls.length; k++) {
      const e = lineEls[k];
      e.classList.toggle('active', k === i);
      e.classList.toggle('past', k < i);
      e.style.setProperty('--d', String(Math.min(6, i < 0 ? k + 1 : Math.abs(k - i))));
    }
    follow(instant);
  }

  function follow(instant) {
    if (!isOpen || !lineEls.length) return;
    if (Date.now() - userScrollAt < FOLLOW_PAUSE) return;
    const target = lineEls[Math.max(0, active)];
    if (!target) return;
    const box = r.box;
    const to = Math.max(0, target.offsetTop - box.clientHeight * 0.4 + target.offsetHeight / 2);
    smoothScroll(box, to, instant ? 0 : 750);
  }

  function smoothScroll(box, to, ms) {
    cancelAnimationFrame(scrollAnim);
    const from = box.scrollTop;
    if (!ms || reducedMotion.matches || Math.abs(to - from) < 2) {
      box.scrollTop = to;
      return;
    }
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      box.scrollTop = from + (to - from) * e;
      if (k < 1) scrollAnim = requestAnimationFrame(step);
    };
    scrollAnim = requestAnimationFrame(step);
  }

  function resumeFollow(scroll) {
    userScrollAt = 0;
    clearTimeout(freeTimer);
    if (el) el.classList.remove('ly-free');
    if (scroll) follow(false);
    else if (isOpen) requestAnimationFrame(() => follow(false));
  }

  function loop() {
    if (raf || !isOpen) return;
    const frame = () => {
      raf = 0;
      if (!isOpen) return;
      tick();
      if (!P().paused) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  }

  // ---------- Бездействие: прячем кнопки и курсор ----------

  function wake() {
    if (!el) return;
    el.classList.remove('idle');
    clearTimeout(idleTimer);
    if (!isOpen || cfg().hideIdle === false) return;
    idleTimer = setTimeout(() => {
      if (isOpen && !P().paused && !document.querySelector('#menu-root .menu') && document.activeElement !== r.seek) {
        el.classList.add('idle');
      }
    }, IDLE_MS);
  }

  // ---------- Настоящий полноэкранный режим окна ----------

  async function toggleRealFullscreen() {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
        enteredFs = true;
      }
    } catch {
      ui.toast('Не удалось развернуть окно на весь экран', 'error');
    }
  }

  function paintScreenBtn() {
    if (!el) return;
    const on = !!document.fullscreenElement;
    ui.setIcon(r.screenBtn, on ? 'screenOff' : 'screen', 20);
    const label = on ? 'Выйти из полноэкранного режима окна' : 'Во весь экран';
    r.screenBtn.title = label;
    r.screenBtn.setAttribute('aria-label', label);
    if (!on) enteredFs = false;
  }

  // ---------- Открыть / закрыть ----------

  function open() {
    if (!P().current) {
      ui.toast('Сначала включите музыку');
      return;
    }
    if (!el) build();
    if (isOpen) return;
    isOpen = true;
    prevFocus = document.activeElement;
    ui.closeMenu();
    el.hidden = false;
    document.body.classList.add('fs-open');
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('shown')));
    trackId = null;
    applyLook();
    renderTrack(true);
    renderState();
    renderTime();
    paintScreenBtn();
    syncPulse();
    wake();
    loop();
    if (cfg().autoFullscreen && !document.fullscreenElement) {
      document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(() => { enteredFs = true; }).catch(() => {});
    }
    setTimeout(() => {
      if (isOpen) r.closeBtn.focus({ preventScroll: true });
    }, 30);
    bus.emit('fullscreen', true);
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    el.classList.remove('shown', 'idle');
    document.body.classList.remove('fs-open');
    cancelAnimationFrame(raf);
    raf = 0;
    cancelAnimationFrame(scrollAnim);
    clearTimeout(idleTimer);
    syncPulse();
    setTimeout(() => {
      if (!isOpen) {
        el.hidden = true;
        stopVideo();
      }
    }, 280);
    if (enteredFs && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    enteredFs = false;
    if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') prevFocus.focus({ preventScroll: true });
    prevFocus = null;
    bus.emit('fullscreen', false);
  }

  const toggle = () => (isOpen ? close() : open());

  // ---------- События ----------

  document.addEventListener('keydown', (e) => {
    if (!isOpen || e.key !== 'Escape') return;
    if (document.querySelector('.modal-backdrop') || document.querySelector('#menu-root .menu')) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  }, true);
  document.addEventListener('fullscreenchange', paintScreenBtn);
  document.addEventListener('visibilitychange', playVideo);

  bus.on('player:track', () => {
    if (isOpen) renderTrack(false);
  });
  bus.on('lyrics:changed', () => {
    if (isOpen && cfg().lyrics !== false && P().current) loadLyrics(P().current);
  });
  // Пришёл перевод, переключили «Перевод» / «Латиницу» или язык — перерисовать, не теряя место.
  const redrawVariant = () => {
    if (isOpen && curData && cfg().lyrics !== false && P().current) drawLyrics(curData, true);
  };
  bus.on('lyrics:variant', redrawVariant);
  bus.on('lang', redrawVariant);
  bus.on('player:queue', () => {
    if (isOpen) r.source.textContent = sourceText();
  });
  bus.on('player:station', () => {
    if (isOpen) r.source.textContent = sourceText();
  });
  bus.on('player:state', () => {
    if (isOpen) renderState();
  });
  bus.on('player:time', () => {
    if (!isOpen) return;
    renderTime();
    tick();
  });
  bus.on('settings', ({ key }) => {
    if (key === 'lyricsTranslate' || key === 'lyricsLatin') redrawVariant();
    if (key !== 'fs' || !el) return;
    const wasOff = el.classList.contains('lyrics-off');
    applyLook();
    if (isOpen) syncVideo();
    if (isOpen && wasOff && cfg().lyrics !== false && P().current) loadLyrics(P().current);
    wake();
  });
  bus.on('look:image', (slot) => {
    if (slot === 'fs') applyLook();
  });
  bus.on('cover:color', () => {
    paintAccent();
    if (detachPulse) V.pulse.refreshColors();
  });
  bus.on('route', () => {
    if (isOpen) close();
  });
  window.addEventListener('resize', () => {
    if (isOpen) requestAnimationFrame(() => follow(true));
  });

  V.fullscreen = { open, close, toggle, isOpen: () => isOpen };
})();
