'use strict';

/*
 * «Ещё» (/more): «Мои сервисы» и «Достижения» в одном разделе — слева список вкладок, как в настройках,
 * справа содержимое. Адреса /services/… и /achievements остаются (на них ведут меню аккаунта,
 * уведомления о достижениях и ссылки внутри «Моих сервисов»), но открываются внутри «Ещё».
 * Пункт меню один — «Ещё» (panels.js, sunshine.js); подсветка — по маршрутам из TABS.
 * Подключается после services.js и achievements.js.
 */
(function () {
  const V = window.V;
  const { ui } = V;
  const { h } = ui;

  const TABS = [
    { id: 'services', label: 'Мои сервисы', icon: 'globe', path: '/services' },
    { id: 'achievements', label: 'Достижения', icon: 'trophy', path: '/achievements' },
  ];
  const ROUTES = TABS.map((t) => t.id);
  const LAST = 'yrm.more.tab';

  const orig = {};
  for (const t of TABS) orig[t.id] = V.views[t.id];

  function layout(active, body) {
    const nav = h('nav', { class: 'set-nav more-nav', 'aria-label': 'Разделы «Ещё»' }, TABS.filter((t) => typeof orig[t.id] === 'function').map((t) => h('button', {
      type: 'button',
      class: 'set-nav-item' + (t.id === active ? ' active' : ''),
      'aria-current': t.id === active ? 'page' : null,
      onclick: () => { if (t.id !== active) V.go(t.path); },
    }, ui.icon(t.icon, 18), h('span', null, t.label))));
    return h('div', { class: 'view view-more' },
      h('div', { class: 'view-head more-head' }, h('h1', { class: 'view-title' }, 'Ещё')),
      h('div', { class: 'set-layout more-layout' }, nav, body));
  }

  const wrap = (id) => async (root, segs, q, nav) => {
    try {
      localStorage.setItem(LAST, id);
    } catch {
      /* ignore */
    }
    const body = h('div', { class: 'set-body more-body', dataset: { tab: id } }, ui.spinner());
    root.replaceChildren(layout(id, body));
    // Вкладка сама рисует себя в body (как раньше — в root раздела).
    await orig[id](body, segs, q, nav);
  };

  for (const t of TABS) if (typeof orig[t.id] === 'function') V.views[t.id] = wrap(t.id);

  // /more — последняя открытая вкладка (по умолчанию «Мои сервисы»).
  V.views.more = (root, segs, q, nav) => {
    let last = '';
    try {
      last = localStorage.getItem(LAST) || '';
    } catch {
      last = '';
    }
    const id = ROUTES.includes(segs[0]) ? segs[0] : ROUTES.includes(last) ? last : ROUTES[0];
    return V.views[id](root, ROUTES.includes(segs[0]) ? segs.slice(1) : [], q, nav);
  };

  V.more = { TABS, ROUTES, isMoreRoute: (name) => name === 'more' || ROUTES.includes(name) };
})();
