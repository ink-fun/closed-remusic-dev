'use strict';

/* Базовые UI-утилиты. Данные из API всегда вставляются как текст, не как HTML. */
(function () {
  const V = (window.V = window.V || {});

  // Условная разметка: append/prepend/replaceChildren пропускают null/undefined/false,
  // иначе DOM вставил бы их как текст «null».
  for (const proto of [Element.prototype, DocumentFragment.prototype]) {
    for (const name of ['append', 'prepend', 'replaceChildren']) {
      const orig = proto[name];
      proto[name] = function (...nodes) {
        return orig.apply(this, nodes.filter((n) => n !== null && n !== undefined && n !== false));
      };
    }
  }

  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k === 'html') el.innerHTML = v; // только для доверенных SVG-иконок
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, String(v));
      }
    }
    append(el, children);
    return el;
  }

  function append(el, children) {
    for (const c of [].concat(children).flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function icon(name, size = 20, cls = '') {
    const s = document.createElement('span');
    s.className = 'icon' + (cls ? ' ' + cls : '');
    s.innerHTML = window.Icons.svg(name, size);
    return s;
  }

  function iconButton(name, label, onClick, opts = {}) {
    const b = h('button', {
      type: 'button',
      class: 'icon-btn' + (opts.cls ? ' ' + opts.cls : ''),
      'aria-label': label,
      title: label,
    });
    b.innerHTML = window.Icons.svg(name, opts.size || 20);
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  function setIcon(btn, name, size = 20) {
    btn.innerHTML = window.Icons.svg(name, size);
  }

  function button(label, iconName, onClick, kind = '') {
    const b = h('button', { type: 'button', class: 'btn' + (kind ? ' btn-' + kind : '') });
    if (iconName) b.append(icon(iconName, 18));
    b.append(h('span', null, label));
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  /** Встроенная ссылка-кнопка (inline-элемент, чтобы длинные имена обрезались многоточием). */
  function linkBtn(label, onClick, cls = '') {
    const el = h('span', { class: 'link-btn' + (cls ? ' ' + cls : ''), role: 'button', tabindex: '0' }, label);
    const fire = (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick(e);
    };
    el.addEventListener('click', fire);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') fire(e);
    });
    return el;
  }

  // ---------- Обложки ----------

  /** Подмена адресов обложек: без сети — сохранённые офлайн-копии (offline.js). */
  let coverHook = null;
  const setCoverHook = (fn) => {
    coverHook = typeof fn === 'function' ? fn : null;
  };

  function cover(uri, size = 200) {
    if (!uri) return null;
    let u = String(uri);
    if (coverHook) {
      const m = coverHook(u, size);
      if (m) return m;
    }
    // Свои адреса приложения (офлайн-копии, файлы пользователя) — как есть.
    if (/^(yrmo|blob|data):/i.test(u)) return u;
    if (u.startsWith('//')) u = 'https:' + u;
    else if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return u.replace('%%', `${size}x${size}`);
  }

  const first = (arr) => (Array.isArray(arr) && arr.length ? arr[0] : null);
  const trackCover = (t) => t && (t.coverUri || (first(t.albums) && first(t.albums).coverUri) || t.ogImage);
  const albumCover = (a) => a && (a.coverUri || a.ogImage);
  const artistCover = (a) =>
    a && ((a.cover && (a.cover.uri || first(a.cover.itemsUri))) || a.ogImage);
  const playlistCover = (p) =>
    p &&
    ((p.cover && (p.cover.uri || first(p.cover.itemsUri))) ||
      (p.coverWithoutText && p.coverWithoutText.uri) ||
      p.ogImage);

  /** Обложка плейлиста: мозаика 2×2 из обложек альбомов, как в Яндекс Музыке, или обычная картинка. */
  function playlistCoverEl(p, size = 200, opts = {}) {
    const c = p && p.cover;
    const items = c && c.type === 'mosaic' && !c.uri && Array.isArray(c.itemsUri) ? c.itemsUri.filter(Boolean) : [];
    if (items.length < 4) return coverImg(playlistCover(p), size, { iconName: 'playlist', ...opts });
    const wrap = h('div', { class: 'cover mosaic' + (opts.cls ? ' ' + opts.cls : '') });
    wrap.append(icon(opts.iconName || 'playlist', 24, 'cover-ph'));
    const grid = h('div', { class: 'mosaic-grid' });
    const tile = size >= 300 ? 200 : 100;
    let pending = 4;
    const done = () => {
      pending -= 1;
      if (pending === 0) wrap.classList.add('loaded');
    };
    for (const u of items.slice(0, 4)) {
      const img = h('img', { src: cover(u, tile), alt: '', loading: opts.eager ? 'eager' : 'lazy', decoding: 'async', draggable: 'false' });
      img.addEventListener('load', done);
      img.addEventListener('error', () => {
        img.style.visibility = 'hidden';
        done();
      });
      grid.append(img);
    }
    wrap.append(grid);
    return wrap;
  }

  function coverImg(uri, size = 200, opts = {}) {
    const wrap = h('div', { class: 'cover' + (opts.round ? ' round' : '') + (opts.cls ? ' ' + opts.cls : '') });
    wrap.append(icon(opts.iconName || 'music', 24, 'cover-ph'));
    const src = cover(uri, size);
    if (src) {
      const img = h('img', { src, alt: opts.alt || '', loading: opts.eager ? 'eager' : 'lazy', decoding: 'async', draggable: 'false' });
      img.addEventListener('load', () => wrap.classList.add('loaded'));
      img.addEventListener('error', () => img.remove());
      wrap.append(img);
    }
    return wrap;
  }

  // ---------- Форматирование ----------

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    sec = Math.floor(sec);
    const hh = Math.floor(sec / 3600);
    const mm = Math.floor((sec % 3600) / 60);
    const ss = String(sec % 60).padStart(2, '0');
    return hh ? `${hh}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
  }
  const fmtMs = (ms) => fmtTime((ms || 0) / 1000);

  function plural(n, one, few, many) {
    const tr = V.i18n && V.i18n.plural(n, one, few, many);
    if (tr) return tr;
    const n10 = Math.abs(n) % 10;
    const n100 = Math.abs(n) % 100;
    if (n10 === 1 && n100 !== 11) return one;
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
    return many;
  }
  const count = (n, one, few, many) => `${fmtNumber(n)} ${plural(n, one, few, many)}`;
  const tracksCount = (n) => count(n, 'трек', 'трека', 'треков');

  function fmtTotal(ms) {
    const min = Math.round((ms || 0) / 60000);
    if (min < 60) return `${min} мин`;
    const hh = Math.floor(min / 60);
    const mm = min % 60;
    return mm ? `${hh} ч ${mm} мин` : `${hh} ч`;
  }

  const locale = () => (V.i18n ? V.i18n.locale() : 'ru-RU');
  const fmtNumber = (n) => new Intl.NumberFormat(locale()).format(n || 0);
  const artistsText = (t) => {
    const names = t && Array.isArray(t.artists) && t.artists.length ? t.artists.map((a) => a.name).filter(Boolean) : [];
    if (names.length) return names.join(', ');
    // Внешний трек (SoundCloud и т. п.) без массива artists — берём имя исполнителя из подмены.
    return (t && t.external && t.external.artist) || '';
  };
  const fullTitle = (o) => (o ? (o.version ? `${o.title} (${o.version})` : o.title || (o.external && o.external.title) || '') : '');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const safeColor = (c) => (/^#[0-9a-f]{3,8}$/i.test(String(c || '')) ? c : null);

  function debounce(fn, ms) {
    let t = null;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  /** Подписка на шину событий, пока элемент в документе. */
  function live(el, eventName, fn) {
    let seen = false;
    const off = V.bus.on(eventName, (d) => {
      if (el.isConnected) {
        seen = true;
        fn(d);
      } else if (seen) {
        off();
      }
    });
    return off;
  }

  // ---------- Тосты ----------

  function toast(message, type = 'info', timeout = 4200) {
    const root = document.getElementById('toast-root');
    if (!root) return;
    const el = h('div', { class: `toast toast-${type}`, role: type === 'error' ? 'alert' : 'status' });
    el.append(icon(type === 'error' ? 'info' : 'check', 18), h('span', null, message));
    root.append(el);
    while (root.children.length > 4) root.firstElementChild.remove();
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => el.remove(), 260);
    }, timeout);
  }

  // ---------- Модальные окна ----------

  function modal({ title, body, actions = [], width = 460, onClose, cls = '' }) {
    const root = document.getElementById('modal-root');
    const prevFocus = document.activeElement;
    const backdrop = h('div', { class: 'modal-backdrop' });
    const box = h('div', {
      class: 'modal' + (cls ? ' ' + cls : ''),
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': title,
      style: { width: `${width}px` },
    });
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      if (onClose) onClose();
      if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        close();
      }
    };
    document.addEventListener('keydown', onKey, true);

    const head = h('div', { class: 'modal-head' }, h('h2', null, title), iconButton('close', 'Закрыть', close));
    const foot = actions.length
      ? h('div', { class: 'modal-foot' }, actions.map((a) => {
          const b = h('button', {
            type: 'button',
            class: 'btn' + (a.primary ? ' btn-primary' : '') + (a.danger ? ' btn-danger' : ''),
          }, a.label);
          b.addEventListener('click', async () => {
            const r = a.onClick ? await a.onClick() : undefined;
            if (r !== false) close();
          });
          return b;
        }))
      : null;
    box.append(head, h('div', { class: 'modal-body' }, body), foot);
    backdrop.append(box);
    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) close();
    });
    root.append(backdrop);
    setTimeout(() => {
      const f = box.querySelector('input:not([type=range]), select, textarea, .btn-primary, button');
      if (f) f.focus();
    }, 20);
    return { close, box };
  }

  function promptDialog({ title, label, value = '', placeholder = '', okLabel = 'Сохранить' }) {
    return new Promise((resolve) => {
      let result = null;
      const input = h('input', { class: 'input', type: 'text', placeholder, 'aria-label': label, maxlength: '120' });
      input.value = value;
      const m = modal({
        title,
        body: h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input),
        actions: [
          { label: 'Отмена' },
          {
            label: okLabel,
            primary: true,
            onClick: () => {
              const v = input.value.trim();
              if (!v) {
                input.focus();
                return false;
              }
              result = v;
              return true;
            },
          },
        ],
        onClose: () => resolve(result),
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          m.box.querySelector('.btn-primary').click();
        }
      });
      setTimeout(() => {
        input.focus();
        input.select();
      }, 30);
    });
  }

  function confirmDialog({ title, text, okLabel = 'Удалить', danger = true }) {
    return new Promise((resolve) => {
      let ok = false;
      modal({
        title,
        body: h('p', { class: 'modal-text' }, text),
        actions: [
          { label: 'Отмена' },
          { label: okLabel, primary: !danger, danger, onClick: () => { ok = true; } },
        ],
        onClose: () => resolve(ok),
      });
    });
  }

  // ---------- Контекстное меню ----------

  let menuEl = null;
  let menuCleanup = null;
  let menuAnchor = null; // кнопка, которая открыла текущее меню
  let menuMuted = null; // кнопка, нажатием на которую меню только что закрыли: её click не открывает меню снова

  /** Кнопка (или строка), к которой привязано меню; у ПКМ её нет — там меню открывается у курсора. */
  function anchorElOf(anchor) {
    if (!anchor || anchor.type === 'contextmenu') return null;
    const el = anchor.nodeType === 1 ? anchor : anchor.currentTarget;
    return el && el.nodeType === 1 && el !== document.body && el !== document.documentElement ? el : null;
  }

  function closeMenu() {
    if (menuCleanup) menuCleanup();
    menuCleanup = null;
    if (menuEl) menuEl.remove();
    menuEl = null;
    if (menuAnchor) menuAnchor.removeAttribute('aria-expanded');
    menuAnchor = null;
  }

  function menu(anchor, items) {
    const anchorEl = anchorElOf(anchor);
    // Повторное нажатие на ту же кнопку закрывает меню. Мышью меню уже закрыл mousedown — гасим следующий click;
    // с клавиатуры (Enter/пробел на кнопке при открытом меню) закрываем здесь.
    if (anchorEl && anchorEl === menuMuted) {
      menuMuted = null;
      return;
    }
    if (anchorEl && menuEl && anchorEl === menuAnchor) {
      closeMenu();
      return;
    }
    closeMenu();
    let x = 0;
    let y = 0;
    let above = null; // верхняя граница якоря: меню откроется над ним, если снизу нет места
    if (anchor && typeof anchor.clientX === 'number' && anchor.clientX) {
      x = anchor.clientX;
      y = anchor.clientY;
    } else {
      const el = anchor && anchor.currentTarget ? anchor.currentTarget : anchor;
      const r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 100, top: 100, bottom: 100 };
      x = r.left;
      y = r.bottom + 4;
      above = r.top - 4;
    }
    const m = h('div', { class: 'menu', role: 'menu' });
    menuEl = m;
    menuAnchor = anchorEl;
    if (anchorEl) anchorEl.setAttribute('aria-expanded', 'true');
    document.getElementById('menu-root').append(m);

    const position = () => {
      // offset*-размеры не зависят от transform анимации появления (getBoundingClientRect зависел бы).
      const r = { width: m.offsetWidth, height: m.offsetHeight };
      let left = x;
      let top = y;
      if (left + r.width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - r.width - 8);
      if (top + r.height > window.innerHeight - 8) {
        top = above !== null && above - r.height >= 8 ? above - r.height : Math.max(8, window.innerHeight - r.height - 8);
      }
      m.style.left = `${left}px`;
      m.style.top = `${top}px`;
    };

    const render = (list, parent) => {
      m.replaceChildren();
      if (parent) {
        const back = h('button', { type: 'button', class: 'menu-item', role: 'menuitem' }, icon('back', 18), h('span', { class: 'menu-label' }, 'Назад'));
        back.addEventListener('click', (e) => {
          e.stopPropagation();
          render(parent.list, parent.parent);
          position();
        });
        m.append(back, h('div', { class: 'menu-sep', role: 'separator' }));
      }
      for (const it of list) {
        if (!it) continue;
        if (it.separator) {
          if (m.lastElementChild && !m.lastElementChild.classList.contains('menu-sep')) {
            m.append(h('div', { class: 'menu-sep', role: 'separator' }));
          }
          continue;
        }
        if (it.header) {
          m.append(h('div', { class: 'menu-header' }, it.header));
          continue;
        }
        const b = h('button', {
          type: 'button',
          class: 'menu-item' + (it.danger ? ' danger' : '') + (it.checked ? ' checked' : ''),
          role: 'menuitem',
          disabled: it.disabled ? true : null,
        });
        b.append(it.icon ? icon(it.icon, 18) : h('span', { class: 'icon icon-empty' }));
        b.append(h('span', { class: 'menu-label' }, it.label));
        if (it.checked) b.append(icon('check', 16, 'menu-check'));
        if (it.submenu) b.append(icon('forward', 16, 'menu-chevron'));
        b.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (it.submenu) {
            b.disabled = true;
            let sub = [];
            try {
              sub = typeof it.submenu === 'function' ? await it.submenu() : it.submenu;
            } catch (err) {
              toast(err.message, 'error');
            }
            if (menuEl !== m) return;
            render(sub || [], { list, parent });
            position();
            const firstItem = m.querySelector('.menu-item:not([disabled])');
            if (firstItem) firstItem.focus();
            return;
          }
          closeMenu();
          if (it.onClick) it.onClick();
        });
        m.append(b);
      }
      while (m.lastElementChild && m.lastElementChild.classList.contains('menu-sep')) m.lastElementChild.remove();
    };

    render(items, null);
    position();

    const onDown = (e) => {
      if (!menuEl || menuEl.contains(e.target)) return;
      const own = menuAnchor;
      if (own && e.button === 0 && own.contains(e.target)) {
        // Нажали на ту же кнопку: закрываем сейчас, а её click (он придёт следом) меню не откроет.
        menuMuted = own;
        const unmute = () => setTimeout(() => { if (menuMuted === own) menuMuted = null; }, 0);
        window.addEventListener('click', unmute, { capture: true, once: true });
      }
      closeMenu();
    };
    const onKey = (e) => {
      if (!menuEl) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const back = menuAnchor;
        closeMenu();
        // Фокус — обратно на кнопку, чтобы с клавиатуры можно было снова открыть меню.
        if (back && back.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true });
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const btns = [...menuEl.querySelectorAll('.menu-item:not([disabled])')];
        const i = btns.indexOf(document.activeElement);
        const n = e.key === 'ArrowDown' ? (i + 1) % btns.length : (i - 1 + btns.length) % btns.length;
        if (btns[n]) btns[n].focus();
      }
    };
    const onScroll = (e) => {
      if (menuEl && !menuEl.contains(e.target)) closeMenu();
    };
    setTimeout(() => {
      document.addEventListener('mousedown', onDown, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('scroll', onScroll, true);
      window.addEventListener('resize', closeMenu);
      window.addEventListener('blur', closeMenu);
    }, 0);
    menuCleanup = () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', closeMenu);
      window.removeEventListener('blur', closeMenu);
    };
    const firstItem = m.querySelector('.menu-item:not([disabled])');
    if (firstItem) firstItem.focus({ preventScroll: true });
  }

  // ---------- Состояния ----------

  function spinner(label = 'Загрузка…') {
    return h('div', { class: 'state state-loading', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', null, label));
  }

  function emptyState(iconName, title, text, action) {
    return h('div', { class: 'state state-empty' },
      h('div', { class: 'state-icon' }, icon(iconName, 32)),
      h('h3', null, title),
      text ? h('p', null, text) : null,
      action || null);
  }

  function errorState(err, retry) {
    const net = err && (err.code === 'network' || err.code === 'timeout');
    return h('div', { class: 'state state-error', role: 'alert' },
      h('div', { class: 'state-icon' }, icon('info', 32)),
      h('h3', null, 'Не получилось загрузить'),
      h('p', null, (err && err.message) || String(err)),
      err && err.hint ? h('p', { class: 'state-hint' }, err.hint) : null,
      retry || net
        ? h('div', { class: 'state-actions' },
            retry ? button('Повторить', null, retry) : null,
            net && V.support ? button('Проверить соединение', 'globe', () => V.support.diagnosticsDialog()) : null)
        : null);
  }

  V.ui = {
    h, append, icon, iconButton, setIcon, button, linkBtn,
    cover, setCoverHook, trackCover, albumCover, artistCover, playlistCover, coverImg, playlistCoverEl,
    fmtTime, fmtMs, plural, count, tracksCount, fmtTotal, fmtNumber, artistsText, fullTitle,
    sleep, debounce, safeColor, live,
    toast, modal, promptDialog, confirmDialog, menu, closeMenu,
    spinner, emptyState, errorState,
  };
})();
