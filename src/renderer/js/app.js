'use strict';

/* Точка входа: роутер, экран входа, запуск приложения, горячие клавиши. */
(function () {
  const V = window.V;
  const { ui, bus, lib } = V;
  const { h } = ui;

  // ---------- Роутер ----------

  const contentEl = () => document.getElementById('content');

  const Router = {
    stack: [],
    idx: -1,
    seq: 0,

    current() {
      return this.stack[this.idx] || null;
    },
    canBack() {
      return this.idx > 0;
    },
    canForward() {
      return this.idx < this.stack.length - 1;
    },
    saveScroll() {
      const c = this.current();
      if (c) c.scroll = contentEl().scrollTop;
    },
    reset() {
      this.stack = [];
      this.idx = -1;
    },

    go(path, o = {}) {
      const target = String(path || '/');
      const cur = this.current();
      if (cur && cur.path === target && !o.force) {
        contentEl().scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      this.saveScroll();
      if (o.replace && cur) {
        this.stack[this.idx] = { path: target, scroll: 0 };
      } else {
        this.stack = this.stack.slice(0, this.idx + 1);
        this.stack.push({ path: target, scroll: 0 });
        if (this.stack.length > 80) this.stack.shift();
        this.idx = this.stack.length - 1;
      }
      this.render(0);
    },

    back() {
      if (!this.canBack()) return;
      this.saveScroll();
      this.idx -= 1;
      this.render(this.current().scroll);
    },

    forward() {
      if (!this.canForward()) return;
      this.saveScroll();
      this.idx += 1;
      this.render(this.current().scroll);
    },

    reload() {
      this.saveScroll();
      const c = this.current();
      this.render(c ? c.scroll : 0);
    },

    async render(scrollTo) {
      const entry = this.current();
      if (!entry) return;
      const seq = ++this.seq;
      const [pathname, qs] = entry.path.split('?');
      const segs = pathname.split('/').filter(Boolean).map((s) => {
        try {
          return decodeURIComponent(s);
        } catch {
          return s;
        }
      });
      const name = V.views[segs[0]] ? segs[0] : 'home';
      const root = h('div', { class: 'view-root' }, ui.spinner());
      ui.closeMenu();
      const content = contentEl();
      content.replaceChildren(root);
      content.scrollTop = 0;
      bus.emit('route', { path: entry.path, name, segs });
      const nav = { alive: () => seq === this.seq };
      try {
        await V.views[name](root, segs.slice(1), new URLSearchParams(qs || ''), nav);
      } catch (e) {
        // Без сети вместо ошибки — подсказка про сохранённые офлайн треки.
        const off = V.offline && (V.offline.isMode() || (e && (e.code === 'network' || e.code === 'timeout') && V.offline.stats().count > 0));
        if (off) console.warn('offline:', e && e.message);
        else console.error(e);
        if (nav.alive()) root.replaceChildren(off ? V.offline.placeholder(() => this.reload()) : ui.errorState(e, () => this.reload()));
      }
      if (nav.alive() && V.offline) V.offline.decorate(root, name);
      if (nav.alive() && scrollTo) requestAnimationFrame(() => { content.scrollTop = scrollTo; });
    },
  };

  V.router = Router;
  // Новый язык: перерисовать текущий раздел (даты, числа и склонения считаются при отрисовке).
  V.i18n.onChange((l) => {
    if (window.yrm && window.yrm.setLang) Promise.resolve(window.yrm.setLang(l)).catch(() => {});
    if (!document.getElementById('main-screen').hidden) Router.reload();
  });
  // Основной процесс / телефон узнают язык сразу при запуске (заголовки окон, язык ответов API).
  if (window.yrm && window.yrm.setLang) Promise.resolve(window.yrm.setLang(V.i18n.lang)).catch(() => {});
  V.go = (p, o) => Router.go(p, o);
  V.reload = () => Router.reload();

  // ---------- Экраны входа ----------

  function showScreen(which) {
    document.getElementById('login-screen').hidden = which !== 'login';
    document.getElementById('main-screen').hidden = which !== 'main';
    document.body.classList.toggle('login-mode', which === 'login');
  }

  function loginShell(...children) {
    const el = document.getElementById('login-screen');
    el.replaceChildren(
      h('div', { class: 'login-bg', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('b')),
      langButton(),
      h('div', { class: 'login-card' }, h('div', { class: 'login-logo' }, V.panels.logoMark(68, 'big')), children));
    showScreen('login');
  }

  /** Кнопка-глобус справа сверху: выбор языка интерфейса. */
  function langButton() {
    const code = h('span', { class: 'login-lang-code', translate: 'no' }, V.i18n.lang.toUpperCase());
    const b = h('button', { type: 'button', class: 'login-lang', title: 'Язык · Language', 'aria-label': 'Язык · Language' }, ui.icon('globe', 20), code);
    b.addEventListener('click', async () => {
      await V.i18n.dialog();
      code.textContent = V.i18n.lang.toUpperCase();
    });
    return b;
  }

  /** Ссылки внизу экрана входа: сеть и проверка соединения. */
  function loginTools(...extra) {
    return h('div', { class: 'login-links' },
      ...extra,
      ui.linkBtn('Настройки сети', () => V.support.networkDialog(), 'muted-link'),
      ui.linkBtn('Проверить соединение', () => V.support.diagnosticsDialog(), 'muted-link'));
  }

  /** Текст ошибки входа с подсказкой, что делать дальше. */
  function loginErrorText(error, fallback) {
    const e = error || {};
    let msg = e.message || fallback || 'Не удалось войти';
    if (e.code === 'network' || e.code === 'timeout') {
      if (e.hint) msg += `\n${e.hint}`;
      msg += '\nНажмите «Проверить соединение» ниже — проверка покажет, что именно блокируется.';
    } else if (e.hint) msg += `\n${e.hint}`;
    else if (e.status === 451) msg += ' Включите VPN или укажите прокси в «Настройках сети».';
    else if (e.status && !/HTTP \d{3}/.test(msg)) msg += ` (HTTP ${e.status})`;
    window.yrm.reportError('login', `${e.message || fallback} [${e.code || ''}${e.netCode ? ` ${e.netCode}` : ''}]`).catch(() => {});
    return msg;
  }

  let deviceFlow = null;

  function cancelDeviceFlow() {
    if (deviceFlow) deviceFlow.cancelled = true;
    deviceFlow = null;
  }

  function errorBox() {
    const el = h('div', { class: 'login-error', role: 'alert' });
    el.hidden = true;
    el.show = (m) => {
      el.textContent = m || '';
      el.hidden = !m;
    };
    return el;
  }

  /** Вход выполнен: если API Музыки ответило 451, сразу объясняем, в чём дело. */
  function afterLogin(account) {
    onLoggedIn(account);
    if (account && account.regionBlocked) setTimeout(() => V.support.showRegionBanner(), 50);
  }

  function showLogin(notice) {
    cancelDeviceFlow();
    const err = errorBox();
    // Пока открыто окно Яндекса, показываем, что приложение ждёт входа.
    const waiting = h('div', { class: 'login-status login-waiting' },
      h('span', { class: 'spinner small', 'aria-hidden': 'true' }),
      h('span', null, V.isAndroid ? 'Ждём вход на странице Яндекса…' : 'Ждём вход в окне Яндекса…'),
      V.isAndroid ? null : ui.linkBtn('Показать окно', () => window.yrm.auth.loginWindow(), 'muted-link'));
    waiting.hidden = true;
    const windowBtn = ui.button('Войти через Яндекс', 'login', async () => {
      err.show('');
      windowBtn.disabled = true;
      codeBtn.disabled = true;
      waiting.hidden = false;
      const r = await window.yrm.auth.loginWindow();
      windowBtn.disabled = false;
      codeBtn.disabled = false;
      waiting.hidden = true;
      if (r && r.ok) {
        afterLogin(r.data.account);
        return;
      }
      if (r && r.cancelled) return;
      err.show(loginErrorText(r && r.error, 'Не удалось войти'));
    }, 'primary');
    const codeBtn = ui.button('Войти по коду', 'phone', async () => {
      err.show('');
      codeBtn.disabled = true;
      const msg = await startDeviceFlow();
      codeBtn.disabled = false;
      if (msg) err.show(msg);
    });
    loginShell(h('div', { class: 'login-main' },
      h('h1', null, 'ReMusic'),
      h('p', { class: 'login-sub' }, 'Неофициальный клиент Яндекс Музыки'),
      notice ? h('div', { class: 'login-notice' }, notice) : null,
      h('div', { class: 'login-actions' }, windowBtn, codeBtn),
      waiting,
      err,
      h('ul', { class: 'login-hints' },
        h('li', null, h('b', null, 'Через Яндекс'), V.isAndroid ? ' — откроется страница входа Яндекса. После входа приложение само получит токен.' : ' — откроется окно входа Яндекса. После входа приложение само получит токен.'),
        h('li', null, h('b', null, 'По коду'), V.isAndroid ? ' — подтвердите вход на ya.ru/device в браузере на этом или другом устройстве, а приложение дождётся подтверждения.' : ' — подтвердите вход на ya.ru/device в любом браузере или на телефоне, а приложение дождётся подтверждения.')),
      h('p', { class: 'login-note' }, `Пароль вводится только на страницах Яндекса. Приложение хранит лишь токен доступа — и только ${V.onThisDevice}.`),
      h('button', { type: 'button', class: 'login-guest', onclick: () => startGuest(true) },
        h('span', { class: 'lg-icon' }, ui.icon('user', 20)),
        h('span', { class: 'lg-text' },
          h('b', null, 'У меня нет Яндекса'),
          h('small', null, 'Каталог Яндекс Музыки останется: поиск, чарт, альбомы и исполнители. Звук — с SoundCloud, YouTube или Spotify')),
        ui.icon('forward', 18)),
      loginTools(ui.linkBtn('У меня есть токен', showTokenForm, 'muted-link'))));
  }

  /** «У меня нет Яндекса»: гостевой режим (guest.js) — без аккаунта, звук с других площадок. */
  function startGuest(first) {
    cancelDeviceFlow();
    V.settings.patch('guest', { on: true });
    if (first) ui.toast('Гостевой режим: ищите музыку в поиске — звук найдётся на SoundCloud, YouTube или Spotify', 'info', 7000);
    startMain(V.guest.account());
  }

  async function startDeviceFlow() {
    cancelDeviceFlow();
    const r = await window.yrm.auth.deviceStart();
    if (!r || !r.ok) return loginErrorText(r && r.error, 'Не удалось получить код');
    const d = r.data;
    const flow = { cancelled: false };
    deviceFlow = flow;
    const err = errorBox();
    const statusText = h('span', null, 'Ожидаем подтверждения…');
    const status = h('div', { class: 'login-status' }, h('span', { class: 'spinner small', 'aria-hidden': 'true' }), statusText);
    const timer = h('div', { class: 'login-timer' });
    const retryBtn = ui.button('Получить новый код', 'key', () => startDeviceFlow().then((m) => m && err.show(m)), 'primary');
    retryBtn.hidden = true;
    const prettyUrl = d.verificationUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
    loginShell(h('div', { class: 'login-main' },
      h('h1', null, 'Вход по коду'),
      h('p', { class: 'login-sub' }, 'Откройте страницу на любом устройстве, где вы вошли в Яндекс, и введите код:'),
      h('button', { type: 'button', class: 'login-url', onclick: () => window.yrm.openExternal(d.verificationUrl) }, ui.icon('globe', 18), h('span', null, prettyUrl)),
      h('div', { class: 'login-code', 'aria-label': `Код: ${d.userCode}` }, d.userCode),
      h('div', { class: 'login-actions' },
        ui.button('Открыть страницу', 'external', () => window.yrm.openExternal(d.verificationUrl), 'primary'),
        ui.button('Скопировать код', 'copy', () => window.yrm.copyText(d.userCode).then(() => ui.toast('Код скопирован')))),
      status,
      timer,
      err,
      retryBtn,
      loginTools(ui.linkBtn('Назад', () => showLogin(), 'muted-link login-back'))));

    const deadline = Date.now() + d.expiresIn * 1000;
    const tick = () => {
      const left = Math.max(0, Math.round((deadline - Date.now()) / 1000));
      timer.textContent = `Код действует ещё ${ui.fmtTime(left)}`;
    };
    tick();
    const iv = setInterval(tick, 1000);
    const fail = (msg) => {
      status.hidden = true;
      timer.hidden = true;
      err.show(msg);
      retryBtn.hidden = false;
    };
    let wait = Math.max(2, d.interval || 5);
    try {
      while (!flow.cancelled && Date.now() < deadline) {
        await ui.sleep(wait * 1000);
        if (flow.cancelled) return null;
        const p = await window.yrm.auth.devicePoll(d.deviceCode);
        if (flow.cancelled) return null;
        if (!p || !p.ok) {
          const e = (p && p.error) || {};
          // Сетевой сбой — пробуем снова; иначе вход подтверждён, но проверка токена не прошла.
          if (e.code === 'network' || e.code === 'timeout') {
            statusText.textContent = `Нет связи с Яндексом, пробуем ещё раз… ${e.message || ''}`.trim();
            continue;
          }
          fail(loginErrorText(e, 'Не удалось войти'));
          return null;
        }
        const s = p.data;
        if (s.status === 'ok') {
          deviceFlow = null;
          afterLogin(s.account);
          return null;
        }
        if (s.status === 'pending') {
          statusText.textContent = 'Ожидаем подтверждения…';
          continue;
        }
        if (s.status === 'slow_down') {
          wait += 5;
          continue;
        }
        if (s.code === 'expired_token') break;
        fail(s.message || 'Вход не подтверждён');
        return null;
      }
      if (!flow.cancelled) fail('Срок действия кода истёк. Получите новый код.');
    } finally {
      clearInterval(iv);
    }
    return null;
  }

  function showTokenForm() {
    cancelDeviceFlow();
    const err = errorBox();
    const input = h('input', { class: 'input', type: 'password', placeholder: 'OAuth-токен', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'OAuth-токен' });
    const submit = ui.button('Войти', 'login', async () => {
      const v = input.value.trim();
      if (!v) {
        input.focus();
        return;
      }
      err.show('');
      submit.disabled = true;
      const r = await window.yrm.auth.setToken(v);
      submit.disabled = false;
      if (r && r.ok) {
        afterLogin(r.data.account);
        return;
      }
      err.show(loginErrorText(r && r.error, 'Токен не подошёл'));
    }, 'primary');
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit.click();
    });
    loginShell(h('div', { class: 'login-main' },
      h('h1', null, 'Вход по токену'),
      h('p', { class: 'login-sub' }, `Вставьте OAuth-токен Яндекс Музыки — или весь адрес страницы, где есть access_token=…. Токен будет проверен и сохранён только ${V.onThisDevice}.`),
      input,
      h('div', { class: 'login-actions' }, submit),
      err,
      loginTools(ui.linkBtn('Назад', () => showLogin(), 'muted-link login-back'))));
    setTimeout(() => input.focus(), 30);
  }

  /** Без связи с Яндексом, но с сохранёнными треками: запускаемся в офлайн-режиме. */
  function startOffline() {
    const acc = (V.offline && V.offline.cachedAccount()) || { uid: 0, login: '', name: 'Офлайн', hasPlus: true, offline: true };
    V.offline.startForced();
    startMain(acc, { path: '/offline' });
  }

  function showStartupError(error) {
    const e = error || {};
    const net = e.code === 'network' || e.code === 'timeout';
    const saved = V.offline ? V.offline.stats().count : 0;
    loginShell(h('div', { class: 'login-main' },
      h('h1', null, net ? 'Нет связи с Яндекс Музыкой' : 'Не удалось загрузить аккаунт'),
      h('p', { class: 'login-sub' }, (e.message || 'Не удалось загрузить данные аккаунта.') + (e.status ? ` (HTTP ${e.status})` : '')),
      e.hint ? h('p', { class: 'login-hint-box' }, e.hint) : null,
      h('div', { class: 'login-actions' },
        saved ? ui.button(`Слушать офлайн (${saved})`, 'hardDrive', () => startOffline(), 'primary') : null,
        ui.button('Повторить', null, () => boot(), saved ? undefined : 'primary'),
        ui.button('Проверить соединение', 'globe', () => V.support.diagnosticsDialog())),
      h('p', { class: 'login-note' }, `Если Яндекс открывается в браузере, но не в приложении: VPN-расширения браузера на приложение не действуют — включите VPN ${V.isAndroid ? 'для всего телефона' : 'для всей системы'} или укажите прокси в настройках сети.`),
      h('div', { class: 'login-links' },
        ui.linkBtn('Настройки сети', () => V.support.networkDialog({ closeOnSuccess: true, onApplied: (report) => { if (report && report.verdict && report.verdict.ok) boot(); } }), 'muted-link'),
        ui.linkBtn('Выйти из аккаунта', async () => {
          await window.yrm.auth.logout();
          boot();
        }, 'muted-link'))));
  }

  // ---------- Основной интерфейс ----------

  let mainBuilt = false;

  function onLoggedIn(account) {
    cancelDeviceFlow();
    if (!account) {
      boot();
      return;
    }
    V.settings.patch('guest', { on: false });
    ui.toast(`Вы вошли как ${account.name}`);
    startMain(account);
  }

  function startMain(account, o = {}) {
    lib.account = V.profile ? V.profile.decorate(account) : account;
    if (V.guest) V.guest.apply();
    if (V.offline && !account.offline && !account.guest) V.offline.rememberAccount(account);
    if (!mainBuilt) {
      V.panels.buildSidebar();
      V.panels.buildTopbar();
      V.panels.buildPlayer();
      V.panel.init();
      mainBuilt = true;
    }
    showScreen('main');
    lib.init(account).catch((e) => console.warn('library init failed', e));
    Router.reset();
    Router.go(o.path || '/');
  }

  let expiredOpen = false;
  bus.on('auth:expired', async () => {
    if (expiredOpen) return;
    expiredOpen = true;
    let st = null;
    try {
      st = await window.yrm.auth.status();
    } catch {
      st = null;
    }
    if (st && st.loggedIn && st.account) {
      expiredOpen = false;
      return;
    }
    V.player.pause();
    ui.modal({
      title: 'Сессия истекла',
      body: h('p', { class: 'modal-text' }, 'Яндекс отозвал доступ или срок действия токена истёк. Войдите снова, чтобы продолжить слушать.'),
      actions: [{
        label: 'Войти снова',
        primary: true,
        onClick: async () => {
          await window.yrm.auth.logout();
          location.reload();
        },
      }],
      onClose: () => { expiredOpen = false; },
    });
  });

  // ---------- Горячие клавиши ----------

  function isTyping(t) {
    if (!t || !t.tagName) return false;
    if (t.isContentEditable) return true;
    return ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName);
  }

  // Как пользователь перемещает фокус: мышью или клавиатурой (нужно для пробела).
  let keyboardNav = false;
  document.addEventListener('pointerdown', () => { keyboardNav = false; }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' || e.key === 'ArrowUp' || e.key === 'ArrowDown') keyboardNav = true;
  }, true);

  document.addEventListener('keydown', (e) => {
    if (document.getElementById('main-screen').hidden || e.defaultPrevented) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.code === 'KeyF') {
      e.preventDefault();
      if (V.fullscreen && V.fullscreen.isOpen()) V.fullscreen.close();
      V.topbar.focusSearch();
      return;
    }
    if (e.altKey && e.code === 'ArrowLeft') {
      e.preventDefault();
      Router.back();
      return;
    }
    if (e.altKey && e.code === 'ArrowRight') {
      e.preventDefault();
      Router.forward();
      return;
    }
    if (isTyping(e.target) || document.querySelector('.modal-backdrop')) return;
    const p = V.player;
    const plain = !ctrl && !e.altKey && !e.shiftKey;
    switch (e.code) {
      case 'Space': {
        // Кнопка, выбранная с клавиатуры (Tab), нажимается пробелом; после клика мышью пробел — пауза.
        const t = e.target;
        const isBtn = t.tagName === 'BUTTON' || ['button', 'menuitem', 'tab', 'switch'].includes(t.getAttribute('role'));
        if (isBtn && keyboardNav) return;
        e.preventDefault();
        if (isBtn) t.blur();
        p.toggle();
        break;
      }
      case 'ArrowLeft':
        e.preventDefault();
        if (ctrl) p.prev();
        else p.seekBy(-5);
        break;
      case 'ArrowRight':
        e.preventDefault();
        if (ctrl) p.next();
        else p.seekBy(5);
        break;
      case 'ArrowUp':
        if (!ctrl) return;
        e.preventDefault();
        p.setVolume(p.volume + 0.05);
        break;
      case 'ArrowDown':
        if (!ctrl) return;
        e.preventDefault();
        p.setVolume(p.volume - 0.05);
        break;
      case 'KeyM':
        if (plain) p.toggleMute();
        break;
      case 'KeyL':
        if (plain && p.current) lib.toggleLike(p.current);
        break;
      case 'KeyS':
        if (plain) p.toggleShuffle();
        break;
      case 'KeyR':
        if (plain) p.cycleRepeat();
        break;
      case 'KeyQ':
        if (plain) V.panel.toggle('queue');
        break;
      case 'KeyF':
        if (!plain || !V.fullscreen) return;
        e.preventDefault();
        V.fullscreen.toggle();
        break;
      case 'Slash':
        if (!plain) return;
        e.preventDefault();
        if (V.fullscreen && V.fullscreen.isOpen()) V.fullscreen.close();
        V.topbar.focusSearch();
        break;
      default:
        break;
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (document.getElementById('main-screen').hidden) return;
    if (e.button === 3) {
      e.preventDefault();
      Router.back();
    } else if (e.button === 4) {
      e.preventDefault();
      Router.forward();
    }
  });

  // ---------- Запуск ----------

  async function boot() {
    document.body.classList.add(`platform-${window.yrm.platform}`);
    loginShell(h('div', { class: 'login-main' }, ui.spinner('Подключаемся к Яндекс Музыке…')));
    let st;
    try {
      st = await window.yrm.auth.status();
    } catch {
      st = { loggedIn: false };
    }
    if (st && st.loggedIn && st.account) {
      if (V.settings.get('guest').on) V.settings.patch('guest', { on: false });
      startMain(st.account);
      if (st.account.regionBlocked) setTimeout(() => V.support.showRegionBanner(), 50);
      return;
    }
    // Гостевой режим включён — сразу в приложение, без экрана входа.
    if (!(st && st.loggedIn) && V.guest && V.settings.get('guest').on) {
      startGuest(false);
      return;
    }
    if (st && st.loggedIn) {
      // Нет сети, а треки сохранены — сразу в офлайн-режим, как в приложении Яндекс Музыки.
      const e = st.error || {};
      if (V.offline && (e.code === 'network' || e.code === 'timeout')) {
        await V.offline.refresh();
        if (V.offline.stats().count > 0) {
          startOffline();
          return;
        }
      }
      showStartupError(st.error);
      return;
    }
    showLogin(st && st.expired ? 'Сессия истекла — войдите снова.' : '');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
