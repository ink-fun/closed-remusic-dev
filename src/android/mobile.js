'use strict';

/*
 * Android: телефонный интерфейс поверх общего (src/renderer).
 * Раскладку меняет mobile.css (ширина экрана до 899 px), а здесь — то, чего нет на компьютере:
 * нижняя панель разделов, мини-плеер, кнопки на экране «Сейчас играет», кнопка «Назад» Android,
 * полноэкранный режим без строки состояния и цвет системных панелей.
 */
(function () {
  const V = window.V;
  const B = window.YRMBridge;
  if (!V || !B) return;
  const { ui, bus } = V;
  const { h } = ui;
  const phoneMq = window.matchMedia('(max-width: 899px)');
  const isPhone = () => phoneMq.matches;
  const mainScreen = () => document.getElementById('main-screen');
  let route = { name: 'home', path: '/', segs: [] };

  // ---------- Нижняя панель разделов ----------

  const TABS = [
    ['home', '/', 'Главная', 'home'],
    ['search', '/search', 'Поиск', 'search'],
    ['radio', '/radio', 'Радио', 'radio'],
    ['collection', '/collection/playlists', 'Коллекция', 'library'],
    ['settings', '/settings', 'Настройки', 'settings'],
  ];
  /** Раздел для экрана; альбом, исполнитель, плейлист… остаются в разделе, откуда их открыли. */
  const tabOf = (name) => {
    if (['home', 'search', 'radio', 'settings'].includes(name)) return name;
    if (name === 'collection' || name === 'liked' || name === 'offline') return 'collection';
    return null;
  };
  let tabbar = null;
  let lastTab = 'home';

  function closeOverlays() {
    ui.closeMenu();
    if (V.fullscreen.isOpen()) V.fullscreen.close();
    if (V.panel.mode) V.panel.close();
  }

  function onTab(id, path) {
    closeOverlays();
    if (id === 'search') {
      if (route.path !== '/search') V.go('/search');
      setTimeout(() => V.topbar && V.topbar.focusSearch(), 60);
      return;
    }
    V.go(path);
  }

  function buildTabbar() {
    tabbar = h('nav', { class: 'm-tabbar', 'aria-label': 'Разделы' }, TABS.map(([id, path, label, icon]) => h('button', {
      type: 'button',
      class: 'm-tab',
      dataset: { tab: id },
      onclick: () => onTab(id, path),
    }, ui.icon(icon, 24), h('span', { class: 'm-tab-label' }, label))));
    mainScreen().append(tabbar);
  }

  function paintTabs() {
    if (!tabbar) return;
    const t = tabOf(route.name);
    if (t) lastTab = t;
    const act = t || lastTab;
    tabbar.querySelectorAll('.m-tab').forEach((b) => {
      const on = b.dataset.tab === act;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
  }

  // ---------- Верхняя панель: логотип вместо строки поиска ----------

  function buildTopbar() {
    const tb = document.getElementById('topbar');
    if (!tb || tb.querySelector('.m-brand')) return;
    const brand = h('button', { type: 'button', class: 'm-brand', 'aria-label': 'ReMusic — на главную', onclick: () => V.go('/') },
      V.panels.logoMark(30), h('span', { class: 'm-brand-text' }, 'ReMusic'));
    const nav = tb.querySelector('.tb-nav');
    tb.insertBefore(brand, nav ? nav.nextSibling : tb.firstChild);
  }

  // ---------- Мини-плеер: нажатие открывает «Сейчас играет» ----------

  function setupMiniPlayer() {
    const el = document.getElementById('player');
    el.addEventListener('click', (e) => {
      if (!isPhone()) return;
      if (e.target.closest('.like-btn, .pb-dislike, .pb-controls, .pb-right, input')) return;
      if (!e.target.closest('.pb-left')) return;
      e.preventDefault();
      e.stopPropagation();
      if (V.player.current) V.fullscreen.open();
    }, true);
    // Смахивание по мини-плееру: влево/вправо — следующий/предыдущий трек, вверх — «Сейчас играет».
    let sx = 0;
    let sy = 0;
    let st = 0;
    el.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      sx = t.clientX;
      sy = t.clientY;
      st = Date.now();
    }, { passive: true });
    el.addEventListener('touchend', (e) => {
      if (!isPhone() || !V.player.current || Date.now() - st > 600) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx;
      const dy = t.clientY - sy;
      if (Math.abs(dx) > 70 && Math.abs(dy) < 40) {
        if (dx < 0) V.player.next();
        else V.player.prev();
      } else if (dy < -50 && Math.abs(dx) < 40) {
        V.fullscreen.open();
      }
    }, { passive: true });
  }

  // ---------- «Сейчас играет» ----------

  const LYRICS_KEY = 'yrm.mobileLyrics';
  let npBuilt = false;
  let npActions = null;

  function setLyricsMode(on) {
    const fs = document.getElementById('fs-view');
    if (!fs) return;
    fs.classList.toggle('m-lyrics', !!on);
    try {
      localStorage.setItem(LYRICS_KEY, on ? '1' : '0');
    } catch {
      /* ignore */
    }
    const b = npActions && npActions.querySelector('[data-act="lyrics"]');
    if (b) {
      b.classList.toggle('active', !!on);
      b.setAttribute('aria-pressed', String(!!on));
    }
    // Пересчитать прокрутку к текущей строке после смены раскладки.
    window.dispatchEvent(new Event('resize'));
  }

  function buildNowPlaying() {
    const fs = document.getElementById('fs-view');
    if (!fs || npBuilt) return;
    npBuilt = true;
    const act = (id, icon, label, fn) => {
      const b = h('button', { type: 'button', class: 'm-np-act', dataset: { act: id }, 'aria-label': label, title: label }, ui.icon(icon, 22), h('span', null, label));
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        fn(e, b);
      });
      return b;
    };
    npActions = h('div', { class: 'm-np-actions fs-hideable' },
      act('lyrics', 'lyrics', 'Текст', () => setLyricsMode(!fs.classList.contains('m-lyrics'))),
      act('queue', 'queue', 'Очередь', () => V.panel.open('queue')),
      act('fx', 'wand', 'Звук', (e, b) => V.sound.open(b)),
      act('eq', 'sliders', 'Эквалайзер', () => V.panels.openEq()),
      act('sleep', 'moon', 'Таймер', (e, b) => V.panels.sleepMenu({ currentTarget: b })),
      act('more', 'more', 'Ещё', (e, b) => V.player.current && V.C.trackMenu(b, V.player.current, { replaceFirst: true })));
    const controls = fs.querySelector('.fs-controls');
    if (controls) controls.after(npActions);
    npActions.after(buildNpVolume());
    const fxAct = npActions.querySelector('[data-act="fx"]');
    const paintFx = () => {
      fxAct.classList.toggle('active', V.player.fxActive);
      const s = V.sound.summary();
      fxAct.title = s ? `Звук: ${s}` : 'Закастомить звук';
    };
    paintFx();
    V.bus.on('player:fx', paintFx);
    let saved = '0';
    try {
      saved = localStorage.getItem(LYRICS_KEY) || '0';
    } catch {
      saved = '0';
    }
    setLyricsMode(saved === '1');
    paintSleep();

    // Смахивание вниз по обложке или шапке сворачивает экран.
    let y0 = null;
    let x0 = 0;
    let dy = 0;
    fs.addEventListener('touchstart', (e) => {
      y0 = null;
      if (!isPhone() || e.touches.length !== 1) return;
      if (!e.target.closest('.fs-top, .fs-art, .fs-meta-text')) return;
      if (e.target.closest('.fs-top button')) return;
      y0 = e.touches[0].clientY;
      x0 = e.touches[0].clientX;
      dy = 0;
    }, { passive: true });
    fs.addEventListener('touchmove', (e) => {
      if (y0 === null) return;
      dy = e.touches[0].clientY - y0;
      const dx = Math.abs(e.touches[0].clientX - x0);
      if (dx > 60 && dx > dy) {
        y0 = null;
        fs.style.transition = '';
        fs.style.transform = '';
        return;
      }
      if (dy > 0) {
        fs.style.transition = 'none';
        fs.style.transform = `translateY(${Math.round(dy * 0.85)}px)`;
      }
    }, { passive: true });
    const endDrag = () => {
      if (y0 === null) return;
      y0 = null;
      fs.style.transition = '';
      fs.style.transform = '';
      if (dy > 120) V.fullscreen.close();
      dy = 0;
    };
    fs.addEventListener('touchend', endDrag, { passive: true });
    fs.addEventListener('touchcancel', endDrag, { passive: true });
  }

  /** Громкость внутри приложения — не зависит от системной громкости телефона. */
  function buildNpVolume() {
    const p = V.player;
    const range = h('input', { type: 'range', class: 'range m-np-vol-range', min: '0', max: '100', step: '1', 'aria-label': 'Громкость в приложении' });
    const btn = ui.iconButton('volume', 'Выключить звук', (e) => {
      e.stopPropagation();
      p.toggleMute();
    }, { cls: 'm-np-vol-btn', size: 20 });
    const val = h('button', { type: 'button', class: 'm-np-vol-val', title: 'Громкость этого трека' });
    const paint = () => {
      const v = p.muted ? 0 : p.volume;
      const pct = Math.round(v * 100);
      if (document.activeElement !== range) range.value = String(pct);
      range.style.setProperty('--p', `${pct}%`);
      ui.setIcon(btn, p.muted || p.volume === 0 ? 'volumeMute' : p.volume < 0.5 ? 'volumeLow' : 'volume', 20);
      btn.setAttribute('aria-label', p.muted ? 'Включить звук' : 'Выключить звук');
      const db = p.current ? p.trackGainOf(p.current) : 0;
      val.textContent = db ? `${pct}% · трек ${V.sound.fmtDb(db)}` : `${pct}%`;
    };
    range.addEventListener('input', () => p.setVolume(Number(range.value) / 100));
    range.addEventListener('change', paint);
    for (const n of ['player:volume', 'player:track', 'player:trackgain']) V.bus.on(n, paint);
    paint();
    const row = h('div', { class: 'm-np-volume fs-hideable' }, btn, range, val);
    // Нажатие на проценты — своя громкость для этого трека.
    val.addEventListener('click', (e) => {
      e.stopPropagation();
      if (p.current) V.sound.trackVolume(p.current);
    });
    return row;
  }

  function paintSleep() {
    const b = npActions && npActions.querySelector('[data-act="sleep"]');
    if (b) b.classList.toggle('active', !!V.player.sleep);
  }

  // ---------- Кнопка «Назад» ----------

  /** Esc закрывает меню, окна и «Сейчас играет» — те же обработчики, что и на компьютере. */
  function pressEscape() {
    const ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
    (document.activeElement || document.body).dispatchEvent(ev);
    return ev.defaultPrevented;
  }

  function onBack() {
    if (document.querySelector('#menu-root .menu, #menu-root .snd-pop') || document.querySelector('.modal-backdrop')) {
      if (pressEscape()) return true;
    }
    const loginScreen = document.getElementById('login-screen');
    if (loginScreen && !loginScreen.hidden) {
      // Вход по коду или по токену → назад к выбору способа входа.
      const backLink = loginScreen.querySelector('.login-links .login-back');
      if (backLink) {
        backLink.click();
        return true;
      }
      return false;
    }
    if (V.panel.mode) {
      V.panel.close();
      return true;
    }
    if (pressEscape()) return true;
    if (mainScreen().hidden) return false;
    if (V.router.canBack()) {
      V.router.back();
      return true;
    }
    const cur = V.router.current();
    if (cur && cur.path !== '/') {
      V.go('/', { replace: true });
      return true;
    }
    return false;
  }
  B.setBackHandler(onBack);

  // ---------- Полноэкранный режим = экран без строки состояния ----------

  // В WebView requestFullscreen для всей страницы работает ненадёжно, поэтому «во весь экран»
  // здесь — это скрытые системные панели Android. Интерфейс видит обычный Fullscreen API.
  let fsElement = null;
  const fireFsChange = () => document.dispatchEvent(new Event('fullscreenchange'));
  Element.prototype.requestFullscreen = function requestFullscreen() {
    fsElement = this;
    B.setImmersive(true);
    fireFsChange();
    return Promise.resolve();
  };
  document.exitFullscreen = function exitFullscreen() {
    if (!fsElement) return Promise.reject(new TypeError('Документ не в полноэкранном режиме'));
    fsElement = null;
    B.setImmersive(false);
    fireFsChange();
    return Promise.resolve();
  };
  try {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fsElement });
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => true });
  } catch {
    /* ignore */
  }

  // ---------- Цвет строки состояния и панели навигации ----------

  const toHex = (c) => {
    const m = String(c || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
    if (!m) return '';
    if (m[4] !== undefined && Number(m[4]) < 0.5) return '';
    return `#${[m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('')}`;
  };
  let themeTimer = 0;
  function paintTheme() {
    clearTimeout(themeTimer);
    themeTimer = setTimeout(() => {
      const np = V.fullscreen.isOpen();
      let status = '';
      if (np) status = '#000000';
      else {
        const top = document.getElementById(mainScreen().hidden ? 'login-screen' : 'topbar');
        for (const el of [top, document.getElementById('center'), document.body]) {
          status = el ? toHex(getComputedStyle(el).backgroundColor) : '';
          if (status) break;
        }
      }
      const nav = np ? '#000000' : tabbar && !mainScreen().hidden ? toHex(getComputedStyle(tabbar).backgroundColor) : '';
      B.setTheme(JSON.stringify({ status: status || '#121212', nav: nav || status || '#121212' }));
    }, 60);
  }

  // ---------- Клавиатура на экране ----------

  // Пока открыта клавиатура, нижняя панель и мини-плеер не нужны — прячем, чтобы не съедали место.
  const typing = (t) => !!t && (t.tagName === 'TEXTAREA' || t.isContentEditable
    || (t.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button', 'file', 'color'].includes(t.type)));
  document.addEventListener('focusin', (e) => document.body.classList.toggle('m-typing', typing(e.target)));
  document.addEventListener('focusout', () => setTimeout(() => document.body.classList.toggle('m-typing', typing(document.activeElement)), 50));

  // ---------- Сенсорный экран ----------

  // Текст песни в боковой панели перестаёт следовать за песней при прокрутке колёсиком —
  // на телефоне то же самое при прокрутке пальцем.
  document.addEventListener('touchmove', (e) => {
    const body = e.target && e.target.closest && e.target.closest('#side-panel .panel-body');
    if (body) body.dispatchEvent(new WheelEvent('wheel', { bubbles: false }));
  }, { passive: true, capture: true });

  // ---------- Запуск ----------

  let built = false;
  function build() {
    if (built) return;
    built = true;
    buildTabbar();
    buildTopbar();
    setupMiniPlayer();
    paintTabs();
  }

  bus.on('route', (r) => {
    if (r) route = r;
    build();
    document.body.dataset.mRoute = route.name;
    // На главных экранах разделов стрелка «Назад» не нужна — есть системная кнопка.
    document.body.classList.toggle('m-root', !!tabOf(route.name));
    paintTabs();
    paintTheme();
  });
  bus.on('fullscreen', (open) => {
    if (open) buildNowPlaying();
    document.body.classList.toggle('m-np-open', !!open);
    paintTheme();
  });
  bus.on('player:sleep', paintSleep);
  bus.on('look:style', paintTheme);
  bus.on('settings', ({ key }) => {
    if (key === 'mainBg' || key === 'uiStyle') paintTheme();
  });
  const paintPhone = () => document.body.classList.toggle('m-phone', isPhone());
  phoneMq.addEventListener('change', () => {
    paintPhone();
    paintTheme();
  });
  paintPhone();
  const login = document.getElementById('login-screen');
  if (login) new MutationObserver(paintTheme).observe(login, { attributes: true, attributeFilter: ['hidden'] });
  paintTheme();
})();
