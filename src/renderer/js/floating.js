'use strict';

/*
 * Бета: «Летающий текст». Несколько строк синхронного текста: текущая строка яркая,
 * прошлые плавно уезжают вверх и растворяются. Цвет — под обложку (никогда не чёрный).
 *
 * На компьютере строки показывает отдельное окно поверх всех окон в углу выбранного
 * монитора (src/main/overlay.js, renderer/overlay.html): сюда только собираются строки,
 * цвет, настройки и отметки времени. Без такого окна (например, в браузере) блок
 * рисуется в углу окна приложения.
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;
  const overlay = window.yrm && window.yrm.overlay;

  // Список мониторов поменялся (подключили/отключили) — настройки обновят выбор.
  if (overlay && typeof overlay.onDisplays === 'function') {
    overlay.onDisplays((list) => {
      if (Array.isArray(list)) V.bus.emit('overlay:displays', list);
    });
  }

  const PAUSE_HIDE_MS = 30000;

  let el = null;
  let stack = null;
  let lines = null;
  let variant = ''; // '' | 'lat:' | ':en' | 'lat:en' — перевод / латиница
  let els = [];
  let active = -2;
  let trackId = null;
  let seq = 0;
  let raf = 0;

  const cfg = () => settings.get('floatLyrics') || {};
  const enabled = () => !!cfg().enabled;
  const coverColor = () => V.color.ensureBright(V.color.cover() || '#ffffff', 0.45);

  // ---------- Окно поверх всех окон ----------

  let ovKey = '';
  let ovVisible = false;
  let pausedLong = false;
  let pauseTimer = null;
  let lastSync = null;
  let resizeTimer = null;

  const isPlaying = () => {
    const p = V.player;
    return !!(p.current && !p.paused && !p.loading && (!p.audio || p.audio.readyState >= 3));
  };

  function ovPush() {
    if (!overlay) return;
    const c = cfg();
    const fsShown = V.fullscreen && V.fullscreen.isOpen() && !document.hidden;
    ovVisible = !!(c.enabled && lines && V.player.current && !pausedLong && !fsShown);
    const player = document.getElementById('player');
    overlay.update({
      enabled: !!c.enabled,
      visible: ovVisible,
      paused: !!V.player.paused,
      key: ovKey,
      lines: lines ? lines.map((x) => ({ t: x.t, text: x.text, sub: x.sub || '' })) : null,
      color: coverColor(),
      background: !!c.background,
      size: ['s', 'm', 'l'].includes(c.size) ? c.size : 'm',
      side: c.side === 'left' ? 'left' : 'right',
      playerH: player && !player.hidden ? Math.round(player.getBoundingClientRect().height) : 0,
      monitor: c.monitor === undefined || c.monitor === null || c.monitor === '' ? 'auto' : String(c.monitor),
    });
  }

  /** Отметка времени для окна: при смене состояния, перемотке и раз в несколько секунд. */
  function ovSync(force = false) {
    if (!overlay || !enabled() || !lines) return;
    const p = V.player;
    const time = p.currentTime || 0;
    const playing = isPlaying();
    const rate = (p.audio && p.audio.playbackRate) || 1;
    const at = Date.now();
    if (!force && lastSync && lastSync.playing === playing) {
      const predicted = lastSync.playing ? lastSync.time + ((at - lastSync.at) / 1000) * lastSync.rate : lastSync.time;
      if (Math.abs(predicted - time) < 0.25 && at - lastSync.at < 5000) return;
    }
    lastSync = { time, at, playing, rate };
    overlay.sync(lastSync);
  }

  function ovPauseWatch() {
    clearTimeout(pauseTimer);
    if (V.player.paused && V.player.current) {
      pauseTimer = setTimeout(() => {
        pausedLong = true;
        ovPush();
      }, PAUSE_HIDE_MS);
    } else if (pausedLong) {
      pausedLong = false;
    }
  }

  // ---------- Блок в окне приложения (без отдельного окна) ----------

  function ensure() {
    if (overlay || el) return;
    stack = h('div', { class: 'fl-stack' });
    el = h('div', { id: 'float-lyrics', class: 'float-lyrics', 'aria-hidden': 'true', hidden: true }, stack);
    const main = document.getElementById('main-screen');
    if (main) main.after(el);
    else document.body.append(el);
  }

  function paintColor() {
    if (overlay) {
      if (enabled()) ovPush();
      return;
    }
    if (!el) return;
    const c = coverColor();
    el.style.setProperty('--fl-color', c);
    const rgb = V.color.hexToRgb(c) || [255, 255, 255];
    el.style.setProperty('--fl-rgb', rgb.join(', '));
  }

  function apply() {
    const c = cfg();
    if (!c.enabled) {
      stop();
      if (el) {
        el.classList.remove('show');
        el.hidden = true;
      }
      trackId = null;
      lines = null;
      ovKey = '';
      lastSync = null;
      clearTimeout(pauseTimer);
      pausedLong = false;
      if (overlay) ovPush();
      return;
    }
    if (overlay) {
      ovPush();
    } else {
      ensure();
      el.dataset.size = ['s', 'm', 'l'].includes(c.size) ? c.size : 'm';
      el.dataset.side = c.side === 'left' ? 'left' : 'right';
      el.classList.toggle('with-bg', !!c.background);
      paintColor();
    }
    load(true);
  }

  /**
   * Строки для «летающего текста». Свой текст без таймингов (просто строки) раскладываем
   * равномерно по длине трека — иначе в окне нечего показывать.
   */
  function floatLines(t, data) {
    if (data && data.lines && data.lines.length) return data.lines;
    if (!(data && data.plain && data.provider === 'own')) return null;
    const rows = String(data.plain).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const dur = (Number(t && t.durationMs) || 0) / 1000;
    if (!rows.length || dur < 3) return null;
    const step = dur / rows.length;
    return rows.map((text, i) => ({ t: Math.round(i * step * 1000) / 1000, text }));
  }

  /** Отпечаток строк: правка текста с теми же таймингами тоже должна перерисовать окно. */
  function linesKey(l) {
    let h = 5381;
    for (const x of l) {
      const s = `${x.t}\u0001${x.text}\u0001${x.sub || ''}`;
      for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    }
    return h.toString(36);
  }

  async function load(force = false) {
    if (!enabled()) return;
    ensure();
    const t = V.player.current;
    const my = ++seq;
    if (!t) {
      trackId = null;
      setLines(null);
      return;
    }
    const id = String(t.id);
    if (!force && id === trackId) return;
    if (id !== trackId) setLines(null);
    trackId = id;
    let data = V.lyrics.peek(t);
    if (!data) data = await V.lyrics.get(t);
    if (my !== seq || !enabled()) return;
    const list = floatLines(t, data);
    if (!list) {
      setLines(null);
      return;
    }
    // Перевод / латиница (lyrics-tr.js): строки { t, text, sub }; ключ варианта — чтобы окно перерисовалось.
    const v = data.lines && V.lyricsTr ? V.lyricsTr.view(t, data) : null;
    const changed = !!(v && v.lines && (v.latin || v.state === 'ready'));
    variant = changed ? `${v.latin ? 'lat' : ''}:${v.state === 'ready' ? V.i18n.lang : ''}` : '';
    setLines(changed ? v.lines : list);
  }

  function setLines(l) {
    if (overlay) {
      lines = l;
      ovKey = l ? `${trackId}:${l.length}:${linesKey(l)}:${variant}` : '';
      ovPush();
      ovSync(true);
      return;
    }
    if (!el) return;
    lines = l;
    active = -2;
    if (!l) {
      el.classList.remove('show');
      stop();
      setTimeout(() => {
        if (!lines && el) {
          stack.replaceChildren();
          els = [];
        }
      }, 400);
      return;
    }
    els = l.map((x) => h('div', { class: 'fl-line' + (x.text ? '' : ' gap') + (x.sub ? ' has-sub' : '') }, x.text ? (x.sub && V.lyricsTr ? V.lyricsTr.lineContent(x) : x.text) : '♪'));
    stack.replaceChildren(...els);
    el.hidden = false;
    stack.style.transition = 'none';
    tick(true);
    void stack.offsetHeight;
    stack.style.transition = '';
    requestAnimationFrame(() => {
      if (lines === l) el.classList.add('show');
    });
    start();
  }

  function tick(force = false) {
    if (overlay) {
      ovSync(force);
      return;
    }
    if (!lines || !els.length) return;
    const i = V.lyrics.indexAt(lines, V.player.currentTime + 0.15);
    if (i === active && !force) return;
    active = i;
    for (let k = 0; k < els.length; k++) {
      const e = els[k];
      e.classList.toggle('active', k === i);
      e.classList.toggle('past', k < i);
      e.classList.toggle('next', k === i + 1 || (i < 0 && k === 0));
      e.classList.toggle('far', k < i - 2 || k > i + 2);
    }
    place();
  }

  /** Текущая строка — на 62 % высоты блока: сверху видно пару прошлых строк, снизу — следующую. */
  function place() {
    if (!el || !els.length) return;
    const anchor = els[Math.max(0, active)];
    const H = el.clientHeight || 160;
    let y = H * 0.62 - (anchor.offsetTop + anchor.offsetHeight / 2);
    if (active < 0) y += anchor.offsetHeight; // до первой строки она ждёт снизу
    stack.style.transform = `translate3d(0, ${Math.round(y)}px, 0)`;
  }

  function start() {
    if (overlay || raf || !lines || V.player.paused || document.hidden) return;
    const frame = () => {
      raf = 0;
      if (!lines) return;
      tick();
      if (!V.player.paused) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  }
  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  bus.on('settings', ({ key }) => {
    if (key === 'floatLyrics') apply();
    else if (key === 'lyricsTranslate' || key === 'lyricsLatin') load(true);
    else if (overlay && enabled()) ovPush();
  });
  bus.on('lyrics:variant', () => load(true));
  bus.on('lang', () => load(true));
  bus.on('player:track', () => load(false));
  bus.on('lyrics:changed', () => load(true));
  bus.on('player:state', () => {
    if (overlay) {
      if (!enabled()) return;
      const wasLong = pausedLong;
      ovPauseWatch();
      if (wasLong !== pausedLong || lines) ovPush();
      ovSync(true);
      return;
    }
    if (!lines) return;
    if (V.player.paused) stop();
    else start();
    if (el) el.classList.toggle('paused', V.player.paused);
  });
  bus.on('player:time', () => tick());
  bus.on('cover:color', paintColor);
  bus.on('fullscreen', () => {
    if (overlay && enabled()) ovPush();
  });
  document.addEventListener('visibilitychange', () => {
    if (overlay) {
      if (enabled()) ovPush();
      return;
    }
    if (document.hidden) stop();
    else start();
  });
  window.addEventListener('resize', () => {
    if (!overlay) {
      place();
      return;
    }
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (enabled()) ovPush();
    }, 200);
  });

  V.floatLyrics = {
    apply,
    mode: overlay ? 'overlay' : 'inline',
    state: () => (overlay ? {
      enabled: enabled(),
      visible: ovVisible,
      lines: lines ? lines.length : 0,
      active: lines ? V.lyrics.indexAt(lines, V.player.currentTime + 0.15) : -2,
      text: '',
      color: coverColor(),
    } : {
      enabled: enabled(),
      visible: !!(el && !el.hidden && el.classList.contains('show')),
      lines: els.length,
      active,
      text: active >= 0 && els[active] ? els[active].textContent : '',
      color: el ? el.style.getPropertyValue('--fl-color') : '',
    }),
  };

  apply();
})();
