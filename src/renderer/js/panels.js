'use strict';

/* Постоянные элементы: боковое меню, верхняя панель, плеер, очередь, текст песни, эквалайзер, таймер сна. */
(function () {
  const V = window.V;
  const { ui, bus, lib, C } = V;
  const { h } = ui;
  const go = (p, o) => V.go(p, o);

  // Логотип ReMusic — тот же рисунок, что и у иконки приложения (build/icon.svg).
  // id фильтров уникальны для каждого экземпляра: иначе скрытая копия «ломает» видимую.
  const LOGO_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="100%" height="100%" aria-hidden="true" focusable="false"><rect width="512" height="512" rx="116" fill="#737385"/><g fill="#F2A6CC"><circle cx="247.6" cy="176.4" r="86"/><circle cx="329.1" cy="223.5" r="86"/><circle cx="309.5" cy="315.5" r="86"/><circle cx="216" cy="325.3" r="86"/><circle cx="177.7" cy="239.4" r="86"/></g><defs><filter id="__ID__-s" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="9"/></filter><clipPath id="__ID__-p"><circle cx="247.6" cy="176.4" r="86"/><circle cx="329.1" cy="223.5" r="86"/><circle cx="309.5" cy="315.5" r="86"/><circle cx="216" cy="325.3" r="86"/><circle cx="177.7" cy="239.4" r="86"/></clipPath></defs><g clip-path="url(#__ID__-p)"><g fill="#CE78A9" opacity="0.5" filter="url(#__ID__-s)"><path d="M259.4 247.6L261.2 243L263.2 238.6L265.3 234.3L267.5 230.1L269.9 226L272.3 221.9L274.9 218L277.6 214.2L280.4 210.4L283.3 206.7L286.3 203.1L289.4 199.6L292.7 196.2L296 192.9L299.5 189.7L303.1 186.5L306.7 183.5L310.6 180.5L314.5 177.6L318.6 174.9L322.7 172.2L327 169.6L331.4 167.2L335.9 164.8L333.8 159.2L328.7 160.6L323.7 162.1L318.7 163.8L313.8 165.6L309 167.5L304.2 169.6L299.5 171.8L294.8 174.1L290.2 176.5L285.7 179.1L281.2 181.8L276.8 184.7L272.5 187.7L268.2 190.8L264 194.1L259.8 197.5L255.8 201.1L251.8 204.7L247.9 208.6L244 212.5L240.2 216.6L236.5 220.8L232.8 225.2L229.1 229.6Z"/><path d="M265.1 256.6L269.9 256.9L274.8 257.5L279.5 258.1L284.2 259L288.8 259.9L293.4 261L298 262.2L302.5 263.6L306.9 265.1L311.3 266.7L315.6 268.5L319.9 270.4L324.2 272.4L328.4 274.5L332.5 276.8L336.6 279.3L340.7 281.9L344.7 284.6L348.6 287.4L352.5 290.4L356.3 293.6L360.1 296.9L363.8 300.3L367.5 303.9L372.1 300.1L369.2 295.7L366.2 291.4L363.1 287.2L359.8 283.1L356.5 279L353.1 275.1L349.6 271.3L345.9 267.6L342.2 264L338.3 260.5L334.3 257L330.2 253.7L326 250.5L321.7 247.4L317.3 244.5L312.8 241.6L308.2 238.8L303.4 236.1L298.6 233.6L293.6 231.1L288.6 228.8L283.4 226.6L278.1 224.4L272.8 222.3Z"/><path d="M258.2 264.8L259.4 269.5L260.4 274.3L261.2 279L261.9 283.7L262.4 288.5L262.8 293.2L263 297.9L263.1 302.5L263.1 307.2L262.9 311.9L262.6 316.6L262.1 321.2L261.5 325.9L260.7 330.6L259.8 335.2L258.8 339.9L257.6 344.5L256.2 349.1L254.7 353.8L253.1 358.4L251.3 363L249.3 367.6L247.2 372.2L244.9 376.8L249.9 380.1L253.2 375.9L256.4 371.7L259.4 367.5L262.4 363.1L265.1 358.7L267.8 354.2L270.4 349.7L272.8 345.1L275 340.4L277.2 335.6L279.2 330.8L281.1 325.9L282.8 320.9L284.5 315.9L285.9 310.8L287.3 305.6L288.5 300.3L289.5 295L290.5 289.6L291.3 284.1L291.9 278.6L292.5 273L292.9 267.3L293.3 261.6Z"/><path d="M248.3 260.8L244.2 263.4L240 265.8L235.7 268.1L231.4 270.2L227.1 272.1L222.8 273.9L218.4 275.6L213.9 277.2L209.5 278.6L205 279.8L200.4 281L195.8 282L191.2 282.8L186.5 283.5L181.8 284.1L177.1 284.6L172.3 284.8L167.5 285L162.6 285L157.7 284.9L152.8 284.6L147.8 284.1L142.8 283.5L137.7 282.8L136.1 288.6L141.1 290.4L146.1 292.1L151.1 293.7L156.1 295.1L161.1 296.4L166.2 297.6L171.3 298.6L176.5 299.5L181.6 300.2L186.8 300.8L192 301.2L197.3 301.5L202.5 301.6L207.8 301.6L213.2 301.4L218.5 301.1L223.9 300.6L229.3 299.9L234.7 299.2L240.2 298.2L245.6 297.1L251.1 295.9L256.6 294.6L262.2 293.2Z"/><path d="M249 250.2L245.3 247.1L241.7 243.8L238.2 240.5L234.9 237L231.7 233.5L228.7 229.9L225.7 226.3L222.9 222.5L220.2 218.7L217.6 214.8L215.1 210.9L212.7 206.8L210.5 202.7L208.3 198.5L206.3 194.2L204.5 189.8L202.7 185.3L201.1 180.8L199.6 176.2L198.2 171.4L196.9 166.6L195.8 161.8L194.8 156.8L194 151.8L188 152.1L187.7 157.3L187.7 162.6L187.7 167.8L187.9 173.1L188.2 178.3L188.7 183.5L189.3 188.6L190.1 193.8L191 198.9L192 204L193.3 209.1L194.6 214.2L196.1 219.2L197.8 224.3L199.6 229.3L201.6 234.3L203.7 239.2L205.9 244.2L208.4 249.1L210.9 254L213.7 258.8L216.5 263.7L219.5 268.5L222.6 273.4Z"/></g></g><g fill="#CE78A9"><path d="M251.2 246.1L251.9 240.8L252.9 235.6L254 230.6L255.4 225.6L256.9 220.7L258.6 215.8L260.4 211.1L262.5 206.5L264.8 202L267.2 197.5L269.8 193.2L272.6 188.9L275.6 184.7L278.8 180.6L282.2 176.6L285.8 172.7L289.6 168.9L293.6 165.2L297.8 161.6L302.1 158.1L306.7 154.6L311.5 151.3L316.4 148.1L321.6 145L320.2 142.3L314.7 145.1L309.4 147.9L304.2 150.9L299.3 154L294.4 157.2L289.8 160.6L285.3 164.1L281 167.7L276.9 171.4L272.9 175.3L269.1 179.3L265.5 183.4L262 187.6L258.7 192L255.6 196.6L252.7 201.2L249.9 206L247.3 210.9L244.9 216L242.7 221.1L240.6 226.5L238.8 231.9L237.1 237.4L235.5 243.1Z"/><path d="M263.9 248.4L269.2 247.5L274.4 246.8L279.6 246.3L284.8 246L289.9 245.9L295 246L300 246.4L305.1 246.9L310.1 247.6L315.1 248.6L320 249.7L325 251.1L329.9 252.7L334.7 254.4L339.6 256.4L344.4 258.6L349.2 261.1L354 263.7L358.7 266.5L363.4 269.6L368.1 272.9L372.7 276.4L377.3 280.1L381.9 284.1L383.9 281.9L379.6 277.5L375.3 273.4L370.9 269.4L366.4 265.6L361.8 262L357.2 258.7L352.5 255.5L347.7 252.5L342.9 249.7L338 247.1L333 244.8L328 242.6L322.9 240.6L317.7 238.8L312.4 237.3L307.1 235.9L301.7 234.8L296.2 233.8L290.7 233.1L285 232.6L279.4 232.3L273.6 232.2L267.8 232.3L261.9 232.5Z"/><path d="M265.7 261.2L268.2 265.9L270.5 270.6L272.5 275.4L274.4 280.2L276.1 285.1L277.5 290L278.8 294.9L279.8 299.9L280.7 304.9L281.3 309.9L281.8 315L282 320.1L282 325.2L281.8 330.4L281.4 335.6L280.8 340.9L280 346.2L279 351.5L277.7 356.9L276.2 362.3L274.6 367.8L272.7 373.3L270.5 378.8L268.2 384.4L270.9 385.7L273.7 380.2L276.3 374.8L278.8 369.4L281 363.9L282.9 358.5L284.7 353.1L286.3 347.6L287.7 342.2L288.8 336.7L289.8 331.2L290.5 325.8L291 320.3L291.3 314.8L291.4 309.4L291.3 303.9L290.9 298.4L290.3 292.9L289.5 287.4L288.5 281.9L287.2 276.4L285.8 270.9L284.1 265.4L282.2 259.9L280.1 254.4Z"/><path d="M254.1 266.8L250.4 270.7L246.5 274.3L242.6 277.7L238.6 281L234.5 284.1L230.3 287L226 289.7L221.6 292.2L217.2 294.6L212.6 296.7L207.9 298.7L203.1 300.5L198.2 302.1L193.2 303.5L188.1 304.8L182.9 305.8L177.6 306.7L172.2 307.4L166.7 307.8L161.1 308.1L155.4 308.2L149.6 308.1L143.7 307.8L137.7 307.3L137.3 310.3L143.3 311.3L149.3 312.1L155.2 312.7L161.1 313.1L166.8 313.3L172.6 313.3L178.2 313.1L183.8 312.8L189.4 312.2L194.9 311.4L200.3 310.4L205.7 309.2L211 307.8L216.2 306.1L221.4 304.3L226.5 302.3L231.5 300L236.5 297.6L241.4 294.9L246.3 292L251.1 288.9L255.8 285.6L260.4 282.1L265 278.5Z"/><path d="M245.1 257.5L240.3 255.2L235.7 252.7L231.2 250L226.9 247.2L222.7 244.3L218.6 241.2L214.7 237.9L210.9 234.5L207.3 231L203.8 227.3L200.5 223.4L197.3 219.4L194.3 215.3L191.4 211L188.6 206.5L186 201.9L183.6 197.1L181.3 192.2L179.1 187.1L177.1 181.9L175.3 176.5L173.6 170.9L172 165.2L170.7 159.3L167.7 159.9L168.6 165.9L169.7 171.8L171 177.7L172.4 183.3L174 188.9L175.7 194.4L177.6 199.7L179.7 204.9L182 210L184.4 215L187.1 219.8L189.9 224.6L192.9 229.2L196 233.6L199.3 238L202.9 242.2L206.6 246.3L210.4 250.3L214.5 254.2L218.7 257.9L223.2 261.5L227.7 264.9L232.5 268.3L237.4 271.5Z"/></g><circle cx="256" cy="256" r="18" fill="#8A6A86"/></svg>';
  let logoSeq = 0;
  const logoMark = (size = 34, cls = '') => {
    logoSeq += 1;
    return h('span', {
      class: 'logo-mark' + (cls ? ' ' + cls : ''),
      style: { width: `${size}px`, height: `${size}px` },
      html: LOGO_SVG.replace(/__ID__/g, `yrm-logo-${logoSeq}`),
    });
  };

  // ---------- Боковое меню ----------

  const NAV = [
    { route: 'home', path: '/', label: 'Главная', icon: 'home' },
    { route: 'search', path: '/search', label: 'Поиск', icon: 'search' },
    { route: 'radio', path: '/radio', label: 'Радио', icon: 'radio' },
    { route: 'chart', path: '/chart', label: 'Чарт', icon: 'sparkles' },
  ];
  // Достижения (achievements.js) — отдельная вкладка во всех стилях.
  const ACH_NAV = { route: 'achievements', path: '/achievements', label: 'Достижения', icon: 'trophy' };
  // «Мои сервисы» (services.js): Spotify, SoundCloud, Apple Music.
  const SVC_NAV = { route: 'services', path: '/services', label: 'Мои сервисы', icon: 'globe' };
  const COLLECTION = [
    { route: 'liked', path: '/liked', label: 'Мне нравится', icon: 'heart' },
    { route: 'collection/playlists', path: '/collection/playlists', label: 'Плейлисты', icon: 'playlist' },
    { route: 'collection/albums', path: '/collection/albums', label: 'Альбомы', icon: 'disc' },
    { route: 'collection/artists', path: '/collection/artists', label: 'Исполнители', short: 'Артисты', icon: 'user' },
  ];

  // Меню и логотип для стиля «Яндекс Музыка».
  const YM_NAV = [
    { route: 'search', path: '/search', label: 'Поиск', icon: 'search' },
    { route: 'home', path: '/', label: 'Моя волна', icon: 'burst' },
    { route: 'radio', path: '/radio', label: 'Радио', icon: 'radio' },
    { route: 'chart', path: '/chart', label: 'Чарт', icon: 'sparkles' },
    { route: 'liked', path: '/liked', label: 'Мне нравится', icon: 'heart' },
    { route: 'collection', path: '/collection/playlists', label: 'Коллекция', icon: 'library' },
  ];
  const burstPoints = (n, r1, r2, cx = 50, cy = 50, rot = -90) => {
    const pts = [];
    for (let i = 0; i < n * 2; i++) {
      const a = ((rot + (i * 180) / n) * Math.PI) / 180;
      const r = i % 2 ? r2 * (0.82 + 0.18 * Math.abs(Math.sin(i * 1.7))) : r1 * (0.8 + 0.2 * Math.abs(Math.cos(i * 2.3)));
      pts.push(`${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`);
    }
    return pts.join(' ');
  };
  const YM_BURST = `<svg viewBox="0 0 100 100" width="100%" height="100%" aria-hidden="true" focusable="false"><polygon fill="currentColor" points="${burstPoints(12, 50, 13)}"/></svg>`;

  let currentRoute = { name: 'home', segs: [], path: '/' };

  function markActive(d) {
    if (d && d.path) currentRoute = d;
    const { name, segs, path } = currentRoute;
    const key = name === 'collection' ? `collection/${segs[1] || 'playlists'}` : name;
    document.querySelectorAll('.sb-item').forEach((b) => {
      const on = b.dataset.route === key || (b.dataset.route === 'collection' && name === 'collection');
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    const bare = String(path).split('?')[0];
    document.querySelectorAll('.sb-pl').forEach((b) => b.classList.toggle('active', b.dataset.path === bare));
  }

  const navItem = (it) => h('button', {
    type: 'button',
    class: 'sb-item',
    title: it.label,
    dataset: { route: it.route },
    onclick: () => go(it.path),
  }, ui.icon(it.icon, 20), h('span', null, it.label));

  // «Офлайн» (offline.js): виден, когда есть сохранённые треки или нет сети.
  const OFFLINE_NAV = { route: 'offline', path: '/offline', label: 'Офлайн', icon: 'hardDrive' };
  const offNav = (el) => {
    el.classList.add('off-nav');
    el.hidden = !(V.offline && V.offline.visible());
    return el;
  };

  async function createAndOpen() {
    const p = await C.createPlaylist();
    if (p) go(`/playlist/${(p.owner && p.owner.uid) || p.uid || lib.account.uid}/${p.kind}`);
  }

  function buildSidebar() {
    const el = document.getElementById('sidebar');
    const plList = h('div', { class: 'sb-playlists', role: 'list' });
    const renderPlaylists = () => {
      const own = C.ownPlaylists();
      plList.replaceChildren(...own.map((p) => {
        const uid = (p.owner && p.owner.uid) || p.uid;
        const path = `/playlist/${uid}/${p.kind}`;
        return h('button', {
          type: 'button',
          class: 'sb-pl',
          role: 'listitem',
          dataset: { path },
          title: p.title,
          onclick: () => go(path),
          oncontextmenu: (e) => {
            e.preventDefault();
            C.playlistMenu(e, p);
          },
        }, ui.playlistCoverEl(p, 100), h('span', null, p.title));
      }));
      if (!own.length) plList.append(h('div', { class: 'sb-empty' }, 'Здесь появятся ваши плейлисты'));
      markActive();
    };
    // Вариант для стиля «Яндекс Музыка»: жёлтый логотип, короткое меню и профиль внизу.
    const ymUserMain = h('button', { type: 'button', class: 'sb-user-main', 'aria-label': 'Меню аккаунта', onclick: accountMenu });
    const paintYmUser = () => {
      const acc = lib.account || {};
      ymUserMain.replaceChildren(C.avatar(acc, 40),
        h('span', { class: 'sb-user-text' },
          h('span', { class: 'sb-user-name' }, acc.name || 'Аккаунт'),
          acc.hasPlus ? h('span', { class: 'sb-plus' }, ui.icon('plusBadge', 12), 'Плюс') : null));
    };
    paintYmUser();
    ui.live(ymUserMain, 'account', paintYmUser);
    const ymUser = h('div', { class: 'sb-user sb-ym sb-au' }, ymUserMain,
      ui.iconButton('settings', 'Настройки', () => go('/settings'), { cls: 'sb-user-gear', size: 20 }));
    // Вариант для стиля «Аврора»: плитки 2×2, «Мне нравится» отдельной кнопкой и компактная коллекция.
    const auTile = (it) => h('button', {
      type: 'button',
      class: 'sb-item au-tile',
      title: it.label,
      dataset: { route: it.route },
      onclick: () => go(it.path),
    }, ui.icon(it.icon, 22), h('span', null, it.label));
    const likedCount = h('small', { class: 'au-liked-count' });
    const paintLiked = () => {
      const n = lib.liked ? lib.liked.size : 0;
      likedCount.textContent = n ? ui.tracksCount(n) : 'Ваши любимые треки';
    };
    paintLiked();
    bus.on('likes', paintLiked);
    const auLiked = h('button', {
      type: 'button',
      class: 'sb-item au-liked',
      title: 'Мне нравится',
      dataset: { route: 'liked' },
      onclick: () => go('/liked'),
    }, h('span', { class: 'au-liked-ico' }, ui.icon('heartFilled', 18)),
    h('span', { class: 'au-liked-text' }, h('b', null, 'Мне нравится'), likedCount),
    ui.icon('play', 16));
    const auMini = (it) => h('button', {
      type: 'button',
      class: 'sb-item au-mini',
      title: it.label,
      dataset: { route: it.route },
      onclick: () => go(it.path),
    }, ui.icon(it.icon, 19), h('span', null, it.short || it.label));
    el.replaceChildren(
      h('div', { class: 'sb-logo sb-std', title: 'ReMusic' }, logoMark(34), h('span', { class: 'sb-logo-text' }, 'ReMusic')),
      h('div', { class: 'sb-logo-ym sb-ym', title: 'ReMusic' }, h('span', { class: 'ym-burst', html: YM_BURST }), h('span', { class: 'ym-logo-text' }, h('b', null, 'ReMusic'))),
      h('nav', { class: 'sb-nav sb-std', 'aria-label': 'Основное меню' }, NAV.map(navItem), navItem(SVC_NAV), navItem(ACH_NAV)),
      h('nav', { class: 'sb-nav sb-ym', 'aria-label': 'Меню' }, YM_NAV.map(navItem), navItem(SVC_NAV), navItem(ACH_NAV), offNav(navItem(OFFLINE_NAV))),
      h('nav', { class: 'au-tiles sb-au', 'aria-label': 'Основное меню' }, NAV.map(auTile)),
      h('div', { class: 'sb-heading sb-std' }, h('span', null, 'Коллекция')),
      h('nav', { class: 'sb-nav sb-std', 'aria-label': 'Коллекция' }, COLLECTION.map(navItem), offNav(navItem(OFFLINE_NAV))),
      h('div', { class: 'sb-heading sb-au' }, h('span', null, 'Коллекция')),
      h('nav', { class: 'au-coll sb-au', 'aria-label': 'Коллекция' }, auLiked,
        h('div', { class: 'au-minis au-minis-4' }, COLLECTION.slice(1).map(auMini), auMini({ ...ACH_NAV, short: 'Награды' })),
        offNav(h('button', { type: 'button', class: 'sb-item au-off', title: 'Офлайн', dataset: { route: 'offline' }, onclick: () => go('/offline') },
          ui.icon('hardDrive', 18), h('span', { class: 'au-off-text' }, h('b', null, 'Офлайн'), h('small', { class: 'off-count' }, V.offline ? ui.tracksCount(V.offline.stats().count) : ''))))),
      h('div', { class: 'sb-heading sb-std sb-pl-head' }, h('span', null, 'Ваши плейлисты'),
        ui.iconButton('plus', 'Создать плейлист', createAndOpen, { cls: 'sb-heading-btn', size: 18 })),
      plList,
      h('div', { class: 'sb-footer sb-std' }, navItem({ route: 'settings', path: '/settings', label: 'Настройки', icon: 'settings' })),
      ymUser);
    renderPlaylists();
    bus.on('playlists', renderPlaylists);
    bus.on('route', markActive);
  }

  // ---------- Верхняя панель ----------

  function accountMenu(e) {
    const acc = lib.account || {};
    const profileItem = V.profile ? { label: 'Имя и аватарка', icon: 'pencil', onClick: () => V.profile.edit() } : null;
    if (acc.guest && V.guest) {
      ui.menu(e.currentTarget, [
        { header: acc.customName ? `${acc.name} · гостевой режим` : 'Гостевой режим — без аккаунта Яндекса' },
        { label: 'Войти в Яндекс', icon: 'login', onClick: () => V.guest.exit() },
        profileItem,
        { label: 'Настройки', icon: 'settings', onClick: () => go('/settings') },
      ].filter(Boolean));
      return;
    }
    ui.menu(e.currentTarget, [
      { header: acc.login ? `${acc.name} · ${acc.login}` : acc.name || 'Аккаунт' },
      profileItem,
      { label: 'Мои сервисы', icon: 'globe', onClick: () => go('/services') },
      { label: 'Учить язык по песням', icon: 'languages', onClick: () => go('/learn') },
      { label: 'Перенести плейлист', icon: 'download', onClick: () => go('/import') },
      { label: 'Настройки', icon: 'settings', onClick: () => go('/settings') },
      { label: 'Открыть music.yandex.ru', icon: 'external', onClick: () => window.yrm.openExternal('https://music.yandex.ru/') },
      { separator: true },
      { label: 'Выйти', icon: 'logout', danger: true, onClick: () => V.logout() },
    ]);
  }

  function buildTopbar() {
    const el = document.getElementById('topbar');
    const back = ui.iconButton('back', 'Назад', () => V.router.back(), { cls: 'tb-nav-btn tb-back' });
    const fwd = ui.iconButton('forward', 'Вперёд', () => V.router.forward(), { cls: 'tb-nav-btn tb-fwd' });
    const input = h('input', {
      id: 'search-input',
      class: 'tb-search-input',
      type: 'text',
      placeholder: 'Трек, альбом, исполнитель, плейлист',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-label': 'Поиск',
    });
    const clear = ui.iconButton('close', 'Очистить поиск', () => {
      input.value = '';
      input.focus();
      submit();
    }, { cls: 'tb-search-clear', size: 16 });
    clear.hidden = true;
    const submit = () => {
      const q = input.value.trim();
      clear.hidden = !input.value;
      const onSearch = currentRoute.name === 'search';
      if (!q) {
        if (onSearch) go('/search', { replace: true });
        return;
      }
      go(`/search?q=${encodeURIComponent(q)}`, { replace: onSearch });
    };
    const debounced = ui.debounce(submit, 380);
    input.addEventListener('input', () => {
      clear.hidden = !input.value;
      debounced();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      } else if (e.key === 'Escape') {
        input.blur();
      }
    });
    const acc = lib.account || {};
    const accBtn = h('button', { type: 'button', class: 'tb-account', 'aria-label': 'Меню аккаунта', onclick: accountMenu });
    const paintAcc = () => {
      const a = lib.account || {};
      accBtn.replaceChildren(C.avatar(a, 30), h('span', { class: 'tb-account-name' }, a.name || 'Аккаунт'), ui.icon('chevronDown', 16));
    };
    paintAcc();
    ui.live(accBtn, 'account', paintAcc);
    el.replaceChildren(...[
      h('div', { class: 'tb-nav' }, back, fwd),
      h('label', { class: 'tb-search' }, ui.icon('search', 18), input, clear),
      h('div', { class: 'tb-spacer' }),
      V.offline ? V.offline.pill() : null,
      acc.guest ? h('span', { class: 'tb-note tb-guest', title: 'Гостевой режим: без аккаунта Яндекса, звук — с SoundCloud, YouTube или Spotify' }, 'Гость')
        : acc.hasPlus ? null : h('span', { class: 'tb-note', title: 'Без подписки доступны 30-секундные фрагменты' }, 'Без Плюса'),
      accBtn,
    ].filter(Boolean));
    const paintNav = () => {
      back.disabled = !V.router.canBack();
      fwd.disabled = !V.router.canForward();
    };
    bus.on('route', paintNav);
    bus.on('route', (r) => {
      // Уходя со страницы поиска, очищаем строку поиска.
      if (r && r.name !== 'search' && document.activeElement !== input && input.value) {
        input.value = '';
        clear.hidden = true;
      }
    });
    paintNav();
    V.topbar = {
      setSearch(text) {
        if (document.activeElement !== input) input.value = text;
        clear.hidden = !input.value;
      },
      focusSearch() {
        input.focus();
        input.select();
      },
    };
  }

  // ---------- Таймер сна ----------

  const sleepLeft = (s) => Math.max(1, Math.ceil((s.endAt - Date.now()) / 60000));

  function sleepMenu(e) {
    const p = V.player;
    const s = p.sleep;
    const items = [{ header: !s ? 'Таймер сна' : s.mode === 'track' ? 'Остановим после этого трека' : `Остановим через ${sleepLeft(s)} мин` }];
    for (const m of [15, 30, 45, 60, 90]) items.push({ label: `Через ${ui.count(m, 'минуту', 'минуты', 'минут')}`, icon: 'clock', onClick: () => p.setSleep(m) });
    items.push({ label: 'После этого трека', icon: 'music', disabled: !p.current, onClick: () => p.setSleep('track') });
    if (s) {
      items.push({ separator: true }, {
        label: 'Выключить таймер',
        icon: 'close',
        onClick: () => {
          p.cancelSleep();
          ui.toast('Таймер сна выключен');
        },
      });
    }
    ui.menu(e.currentTarget, items);
  }

  // ---------- Эквалайзер ----------

  const fmtDb = (v) => {
    const n = Number(v) || 0;
    return `${n > 0 ? '+' : ''}${Number.isInteger(n) ? n : n.toFixed(1)} дБ`;
  };
  const fmtFreq = (f) => (f >= 1000 ? `${f / 1000}к` : String(f));

  function openEq() {
    const p = V.player;
    const presets = V.EQ_PRESETS;
    const body = h('div', { class: 'eq' });
    const setFill = (input) => {
      const min = Number(input.min);
      const max = Number(input.max);
      input.style.setProperty('--p', `${((Number(input.value) - min) / (max - min)) * 100}%`);
    };
    const presetSel = C.select(
      [...Object.entries(presets).map(([k, v]) => [k, v.label]), ['custom', 'Свой']],
      presets[p.eq.preset] ? p.eq.preset : 'custom',
      (k) => {
        if (!presets[k]) return;
        p.setEq({ preset: k, gains: presets[k].gains.slice() });
        paint();
      },
      'Пресет эквалайзера');
    const sliders = V.EQ_BANDS.map((f, i) => {
      const val = h('span', { class: 'eq-val' });
      const input = h('input', { type: 'range', class: 'eq-range', min: '-12', max: '12', step: '0.5', 'aria-label': `${fmtFreq(f)} Гц` });
      input.addEventListener('input', () => {
        const gains = p.eq.gains.slice();
        gains[i] = Number(input.value);
        p.setEq({ gains, preset: 'custom' });
        presetSel.value = 'custom';
        val.textContent = fmtDb(gains[i]);
      });
      const reset = () => {
        input.value = '0';
        input.dispatchEvent(new Event('input'));
      };
      input.addEventListener('dblclick', reset);
      // Сенсорный экран: двойное касание тоже сбрасывает полосу (dblclick приходит не везде).
      let lastTap = 0;
      input.addEventListener('pointerup', (e) => {
        if (e.pointerType !== 'touch') return;
        const now = Date.now();
        if (now - lastTap < 320) {
          lastTap = 0;
          reset();
        } else {
          lastTap = now;
        }
      });
      return { input, val, el: h('div', { class: 'eq-band' }, val, h('div', { class: 'eq-slot' }, input), h('span', { class: 'eq-freq' }, fmtFreq(f))) };
    });
    const preampVal = h('span', { class: 'eq-val' });
    const preamp = h('input', { type: 'range', class: 'range eq-preamp', min: '-12', max: '12', step: '0.5', 'aria-label': 'Предусиление' });
    preamp.addEventListener('input', () => {
      p.setEq({ preamp: Number(preamp.value) });
      preampVal.textContent = fmtDb(p.eq.preamp);
      setFill(preamp);
    });
    const enabled = C.toggle(p.eq.enabled, (v) => {
      p.setEq({ enabled: v });
      paint();
    }, 'Включить эквалайзер');
    const reset = ui.button('Сбросить', null, () => {
      p.setEq({ preset: 'flat', gains: presets.flat.gains.slice(), preamp: 0 });
      presetSel.value = 'flat';
      paint();
    });
    const paint = () => {
      sliders.forEach((s, i) => {
        s.input.value = String(p.eq.gains[i] || 0);
        s.val.textContent = fmtDb(p.eq.gains[i] || 0);
      });
      preamp.value = String(p.eq.preamp || 0);
      preampVal.textContent = fmtDb(p.eq.preamp || 0);
      setFill(preamp);
      body.classList.toggle('off', !p.eq.enabled);
    };
    body.append(
      h('div', { class: 'eq-top' },
        h('div', { class: 'eq-switch' }, enabled, h('span', null, 'Включить')),
        h('div', { class: 'eq-preset' }, h('span', { class: 'muted' }, 'Пресет'), presetSel),
        reset),
      h('div', { class: 'eq-bands' }, sliders.map((s) => s.el)),
      h('div', { class: 'eq-pre' }, h('span', { class: 'eq-pre-label' }, 'Предусиление'), preamp, preampVal),
      p.eqBroken
        ? h('p', { class: 'eq-note warn' }, 'Обработка звука недоступна для текущего потока — эквалайзер не будет влиять на звук.')
        : h('p', { class: 'eq-note' }, V.isAndroid ? 'Двойное касание ползунка сбрасывает полосу.' : 'Двойной щелчок по ползунку сбрасывает полосу.'));
    paint();
    ui.modal({ title: 'Эквалайзер', body, width: 660, cls: 'modal-eq', actions: [{ label: 'Готово', primary: true }] });
  }

  // ---------- Плеер ----------

  function buildPlayer() {
    const el = document.getElementById('player');
    const p = V.player;
    const coverBox = h('button', { type: 'button', class: 'pb-cover', 'aria-label': 'Развернуть обложку и текст', title: 'Развернуть обложку и текст' });
    const title = h('button', { type: 'button', class: 'pb-title' });
    const artists = h('div', { class: 'pb-artists' });
    const like = C.likeButton(null, 20, 'pb-like');
    const dislike = ui.iconButton('ban', 'Не рекомендовать', () => p.current && lib.dislike(p.current), { cls: 'pb-dislike', size: 18 });
    // «⋯»: меню текущего трека, «Подменить трек…» — первым пунктом.
    const trackMenu = (anchor) => {
      if (p.current) C.trackMenu(anchor, p.current, { replaceFirst: true });
    };
    const more = ui.iconButton('more', 'Ещё: подменить трек и другое', (e) => {
      e.stopPropagation();
      trackMenu(e.currentTarget);
    }, { cls: 'pb-more', size: 18 });

    const shuffle = ui.iconButton('shuffle', 'Перемешать', () => p.toggleShuffle(), { cls: 'pb-btn pb-shuffle' });
    const prev = ui.iconButton('prev', 'Предыдущий трек', () => p.prev(), { cls: 'pb-btn pb-prev', size: 22 });
    const play = ui.iconButton('play', 'Слушать', () => p.toggle(), { cls: 'pb-play', size: 24 });
    const next = ui.iconButton('next', 'Следующий трек', () => p.next(), { cls: 'pb-btn pb-next', size: 22 });
    const repeat = ui.iconButton('repeat', 'Повтор', () => p.cycleRepeat(), { cls: 'pb-btn pb-repeat' });

    const cur = h('span', { class: 'pb-time' }, '0:00');
    const dur = h('span', { class: 'pb-time' }, '0:00');
    const seek = h('input', { type: 'range', class: 'range seek', min: '0', max: '1000', step: '1', value: '0', 'aria-label': 'Позиция воспроизведения' });

    const badge = h('span', { class: 'pb-badge' });
    badge.hidden = true;
    // Значок подмены кликабелен: открывает выбор замены.
    const badgeClick = () => {
      const t = p.current;
      if (!t || !badge.classList.contains('ext') || !V.replace) return;
      if (t.external) V.replace.extMenu(badge, t);
      else V.replace.openPicker(t);
    };
    badge.addEventListener('click', badgeClick);
    badge.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        badgeClick();
      }
    });
    const lyricsBtn = ui.iconButton('lyrics', 'Текст песни', () => Panel.toggle('lyrics'), { cls: 'pb-btn' });
    lyricsBtn.dataset.panel = 'lyrics';
    const queueBtn = ui.iconButton('queue', 'Очередь', () => Panel.toggle('queue'), { cls: 'pb-btn' });
    queueBtn.dataset.panel = 'queue';
    const eqBtn = ui.iconButton('sliders', 'Эквалайзер', openEq, { cls: 'pb-btn' });
    const fsBtn = ui.iconButton('maximize', 'Полноэкранный режим', () => V.fullscreen && V.fullscreen.toggle(), { cls: 'pb-btn pb-fs' });
    const sleepBtn = ui.iconButton('moon', 'Таймер сна', sleepMenu, { cls: 'pb-btn' });
    // «Слушать вместе» (together.js): кнопка горит, пока вы в комнате.
    const togetherBtn = ui.iconButton('users', 'Слушать вместе', () => V.together && V.together.dialog(), { cls: 'pb-btn pb-together' });
    bus.on('together:changed', (st) => togetherBtn.classList.toggle('active', !!(st && st.active)));
    const volBtn = ui.iconButton('volume', 'Выключить звук', () => p.toggleMute(), { cls: 'pb-btn' });
    const vol = h('input', { type: 'range', class: 'range volume', min: '0', max: '100', step: '1', 'aria-label': 'Громкость' });
    const volWrap = h('div', { class: 'pb-volume' }, volBtn, h('div', { class: 'pb-vol-slot' }, vol));
    const fxBtn = V.sound ? V.sound.button() : null;
    // Версия приложения в правом нижнем углу; имя приходит из главного процесса.
    const ver = h('span', { class: 'pb-version', 'aria-label': 'Версия приложения' }, 'v');
    if (window.yrm && window.yrm.appInfo) {
      window.yrm.appInfo().then((info) => {
        if (info && info.version) {
          ver.textContent = `v${info.version}`;
          ver.title = `ReMusic ${info.version}`;
        }
      }).catch(() => {});
    }

    const meta = h('div', { class: 'pb-meta' }, title, artists);
    const left = h('div', { class: 'pb-left' }, coverBox, meta, like, dislike, more);
    const controls = h('div', { class: 'pb-controls' }, shuffle, prev, play, next, repeat);
    const seekRow = h('div', { class: 'pb-seek' }, cur, seek, dur);
    // Минусовка: инструментал всегда 100%, вокал — отдельным ползунком.
    const karaokeVal = h('span', { class: 'pb-karaoke-val' }, '20%');
    const karaokeVocal = h('input', { type: 'range', class: 'range pb-karaoke-range', min: '0', max: '100', step: '1', 'aria-label': 'Громкость вокала в минусовке' });
    const karaokeOff = ui.iconButton('rotateCcw', 'Вернуть оригинальный трек', () => p.karaokeOff(), { cls: 'pb-karaoke-off', size: 14 });
    const karaokeRow = h('div', { class: 'pb-karaoke' },
      h('span', { class: 'pb-karaoke-tag' }, ui.icon('wave', 13), 'Минусовка'),
      h('span', { class: 'pb-karaoke-label' }, 'Вокал'),
      karaokeVocal,
      karaokeVal,
      karaokeOff);
    karaokeRow.hidden = true;
    el.replaceChildren(
      left,
      h('div', { class: 'pb-center' }, controls, seekRow, karaokeRow),
      h('div', { class: 'pb-right' }, badge, lyricsBtn, queueBtn, fxBtn, eqBtn, togetherBtn, sleepBtn, fsBtn, volWrap, ver));

    // В стиле «Яндекс Музыка» «не рекомендовать» и «нравится» стоят по краям кнопок управления.
    const arrange = () => {
      if (document.body.classList.contains('style-yandex')) {
        controls.prepend(dislike);
        controls.append(like);
        left.append(more);
      } else {
        left.append(like, dislike, more);
      }
    };
    arrange();
    bus.on('look:style', arrange);

    const openAlbum = () => {
      const a = p.current && C.albumOf(p.current);
      if (a) go(`/album/${a.id}`);
    };
    coverBox.addEventListener('click', () => {
      if (p.current && V.fullscreen) V.fullscreen.open();
    });
    title.addEventListener('click', openAlbum);
    // Правый клик по обложке или названию — то же меню, что у «⋯».
    for (const n of [coverBox, meta]) {
      n.addEventListener('contextmenu', (e) => {
        if (!p.current) return;
        e.preventDefault();
        trackMenu(e);
      });
    }

    let dragging = false;
    const renderTime = () => {
      const d = p.duration;
      const c = p.currentTime;
      if (!dragging) {
        const v = d > 0 ? Math.min(1000, Math.round((c / d) * 1000)) : 0;
        seek.value = String(v);
        seek.style.setProperty('--p', `${v / 10}%`);
        cur.textContent = ui.fmtTime(c);
      }
      dur.textContent = ui.fmtTime(d);
      seek.disabled = !p.current;
    };
    seek.addEventListener('input', () => {
      dragging = true;
      const v = Number(seek.value);
      seek.style.setProperty('--p', `${v / 10}%`);
      cur.textContent = ui.fmtTime((v / 1000) * p.duration);
    });
    seek.addEventListener('change', () => {
      p.seek((Number(seek.value) / 1000) * p.duration);
      dragging = false;
      renderTime();
    });

    const renderTrack = () => {
      const t = p.current;
      coverBox.replaceChildren(ui.coverImg(t ? ui.trackCover(t) : null, 200, { eager: true }));
      // Название трека не переводим, а «Ничего не играет» — да.
      title.translate = !t;
      artists.translate = !t;
      title.textContent = t ? ui.fullTitle(t) : 'Ничего не играет';
      title.title = t ? V.i18n.t('{0} — перейти к альбому', ui.fullTitle(t)) : '';
      title.disabled = !t;
      artists.replaceChildren(t ? C.artistLinks(t.artists) : h('span', { class: 'muted' }, lib.account && lib.account.guest ? 'Найдите трек в поиске или на главной' : 'Включите Мою волну или выберите музыку'));
      C.setLikeTrack(like, t);
      dislike.disabled = !t;
      more.disabled = !t;
      coverBox.disabled = !t;
      fsBtn.disabled = !t;
      el.classList.toggle('empty', !t);
      badge.hidden = true;
      renderTime();
    };

    const REPEAT_LABELS = { off: 'Повтор выключен', all: 'Повторять всё', one: 'Повторять трек' };
    const renderState = () => {
      const playing = !!p.current && !p.paused;
      ui.setIcon(play, playing ? 'pause' : 'play', 24);
      const pl = playing ? 'Пауза' : 'Слушать';
      play.setAttribute('aria-label', pl);
      play.title = pl;
      play.classList.toggle('loading', !!p.loading);
      const st = !!p.station;
      shuffle.disabled = st;
      repeat.disabled = false;
      shuffle.classList.toggle('active', p.shuffle && !st);
      shuffle.setAttribute('aria-pressed', String(p.shuffle && !st));
      ui.setIcon(repeat, p.effectiveRepeat === 'one' ? 'repeatOne' : 'repeat', 20);
      repeat.classList.toggle('active', p.effectiveRepeat !== 'off');
      repeat.setAttribute('aria-pressed', String(p.effectiveRepeat !== 'off'));
      repeat.title = REPEAT_LABELS[p.effectiveRepeat] || 'Повтор';
      repeat.setAttribute('aria-label', repeat.title);
      prev.disabled = !p.current;
      next.disabled = !p.current;
    };

    const renderVolume = () => {
      const v = p.muted ? 0 : p.volume;
      const pct = Math.round(v * 100);
      vol.value = String(pct);
      vol.style.setProperty('--p', `${pct}%`);
      ui.setIcon(volBtn, p.muted || p.volume === 0 ? 'volumeMute' : p.volume < 0.5 ? 'volumeLow' : 'volume', 20);
      const l = p.muted ? 'Включить звук' : 'Выключить звук';
      volBtn.setAttribute('aria-label', l);
      volBtn.title = `${l} · ${pct}%`;
    };
    vol.addEventListener('input', () => p.setVolume(Number(vol.value) / 100));
    volWrap.addEventListener('wheel', (e) => {
      e.preventDefault();
      p.setVolume(p.volume + (e.deltaY < 0 ? 0.05 : -0.05));
    }, { passive: false });

    const renderStream = () => {
      const s = p.stream;
      if (!s || !p.current) {
        badge.hidden = true;
        return;
      }
      badge.hidden = false;
      if (s.karaoke) {
        badge.removeAttribute('role');
        badge.removeAttribute('tabindex');
        badge.classList.remove('warn', 'ext', 'off', 'hq');
        badge.replaceChildren(ui.icon('wave', 12), h('span', null, 'Минусовка'));
        badge.title = 'Инструментал 100%. Ползунок в плеере добавляет вокал';
        return;
      }
      badge.classList.toggle('ext', !!s.ext);
      badge.classList.toggle('off', !!s.offline);
      if (s.offline) {
        // Играет сохранённая офлайн-копия (offline.js).
        badge.removeAttribute('role');
        badge.removeAttribute('tabindex');
        badge.classList.remove('warn');
        badge.classList.toggle('hq', !!s.lossless);
        const c = String(s.codec || '').toUpperCase().replace('HE-AAC', 'AAC');
        badge.replaceChildren(ui.icon('hardDrive', 12), h('span', null, 'Офлайн'));
        badge.title = `Играет копия, сохранённая ${V.onThisDevice}${c ? `: ${c}${s.bitrate ? ` ${s.bitrate} кбит/с` : ''}` : ''}`;
        return;
      }
      if (s.ext) {
        // Подменённый трек или трек другой платформы (replace.js). Клик — выбрать другую замену.
        badge.classList.toggle('warn', !!s.extPreview);
        badge.classList.remove('hq');
        badge.replaceChildren(ui.icon(s.extIcon || (s.extVia === 'spotify' ? 'spotify' : 'soundcloud'), 12), h('span', null, s.label || 'Другая платформа'));
        badge.title = `${s.title || ''}${p.current.external ? '' : ' · нажмите, чтобы выбрать другую замену'}`;
        badge.setAttribute('role', 'button');
        badge.tabIndex = 0;
        return;
      }
      badge.removeAttribute('role');
      badge.removeAttribute('tabindex');
      badge.classList.toggle('warn', !!s.preview);
      badge.classList.toggle('hq', !!s.lossless);
      const codec = String(s.codec || '').toUpperCase().replace('HE-AAC', 'AAC');
      badge.textContent = s.preview ? '30 сек' : s.lossless ? 'FLAC' : `${codec} ${s.bitrate || ''}`.trim();
      badge.title = s.preview
        ? 'Фрагмент трека: для полной версии нужна подписка Плюс'
        : `Поток: ${s.codec || '—'}${s.bitrate ? `, ${s.bitrate} кбит/с` : ''}`;
    };

    const renderEq = () => {
      eqBtn.classList.toggle('active', !!p.eq.enabled);
      eqBtn.title = p.eq.enabled ? 'Эквалайзер включён' : 'Эквалайзер';
    };

    const renderKaraoke = () => {
      const st = p.karaokeState || { active: false, level: p.karaokeVocal || 20 };
      karaokeRow.hidden = !st.active;
      if (!st.active) return;
      const v = Math.round(Number(st.level) || 0);
      karaokeVocal.value = String(v);
      karaokeVocal.style.setProperty('--p', `${v}%`);
      karaokeVal.textContent = `${v}%`;
      karaokeVocal.title = `Вокал: ${v}%. Инструментал всегда 100%`;
    };
    karaokeVocal.addEventListener('input', () => {
      p.setKaraokeVocal(Number(karaokeVocal.value));
    });

    const renderSleep = () => {
      const s = p.sleep;
      sleepBtn.classList.toggle('active', !!s);
      sleepBtn.title = !s ? 'Таймер сна' : s.mode === 'track' ? 'Остановка после этого трека' : `Остановка через ${sleepLeft(s)} мин`;
      sleepBtn.setAttribute('aria-label', sleepBtn.title);
    };

    bus.on('player:track', () => {
      renderTrack();
      renderState();
    });
    bus.on('player:state', renderState);
    bus.on('player:time', renderTime);
    bus.on('player:stream', renderStream);
    bus.on('player:volume', renderVolume);
    bus.on('player:eq', renderEq);
    bus.on('player:sleep', renderSleep);
    bus.on('player:station', renderState);
    bus.on('player:karaoke', renderKaraoke);
    setInterval(renderSleep, 20000);

    renderTrack();
    renderState();
    renderVolume();
    renderEq();
    renderSleep();
    renderKaraoke();
  }

  // ---------- Боковая панель: очередь и текст ----------

  function qRow(t, orderPos, isCurrent) {
    const row = h('div', {
      class: 'q-row' + (isCurrent ? ' current' : '') + (C.isAvailable(t) ? '' : ' unavailable'),
      tabindex: '0',
      role: 'listitem',
    },
    ui.coverImg(ui.trackCover(t), 100),
    h('div', { class: 'q-meta' }, h('div', { class: 'q-title' }, ui.fullTitle(t)), h('div', { class: 'q-artists' }, ui.artistsText(t))),
    h('span', { class: 'q-dur' }, t.durationMs ? ui.fmtMs(t.durationMs) : ''),
    isCurrent ? null : ui.iconButton('close', 'Убрать из очереди', (e) => {
      e.stopPropagation();
      V.player.removeFromQueue(orderPos);
    }, { cls: 'q-remove', size: 16 }));
    row.addEventListener('click', () => {
      if (isCurrent) V.player.toggle();
      else V.player.jumpTo(orderPos);
    });
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target === row) row.click();
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      C.trackMenu(e, t);
    });
    return row;
  }

  function renderQueue(body) {
    const p = V.player;
    if (!p.current) {
      body.replaceChildren(ui.emptyState('queue', 'Очередь пуста', 'Включите трек, альбом или Мою волну.'));
      return;
    }
    const up = p.upcoming(150);
    const source = p.station ? p.station.title : (p.context && p.context.title) || '';
    body.replaceChildren(
      h('div', { class: 'q-head' }, h('span', null, 'Сейчас играет')),
      qRow(p.current, p.pos, true),
      h('div', { class: 'q-head' },
        h('span', { class: 'q-source', title: source }, source ? `Далее · ${source}` : 'Далее'),
        !p.station && up.length ? ui.linkBtn('Очистить', () => p.clearUpcoming(), 'q-clear') : null),
      up.length
        ? h('div', { class: 'q-list', role: 'list' }, up.map((x) => qRow(x.track, x.orderPos, false)))
        : h('p', { class: 'q-note' }, p.station ? 'Волна подбирает следующие треки…' : 'Больше в очереди ничего нет.'),
      p.station && up.length ? h('p', { class: 'q-note' }, 'Волна подбирает следующие треки автоматически.') : null);
  }

  function parseLrc(text) {
    const out = [];
    for (const raw of String(text || '').split(/\r?\n/)) {
      const tags = [...raw.matchAll(/\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g)];
      if (!tags.length) continue;
      const line = raw.replace(/\[[^\]]*\]/g, '').trim();
      for (const m of tags) out.push({ t: Number(m[1]) * 60 + Number(m[2].replace(':', '.')), text: line });
    }
    return out.sort((a, b) => a.t - b.t);
  }
  const stripLrc = (s) => s.split(/\r?\n/).map((l) => l.replace(/\[[^\]]*\]/g, '').trim()).join('\n').trim();

  const YA_NAME = 'Яндекс Музыка';
  /** Базы текстов (src/main/sources.js) и Яндекс Музыка. */
  const LY_PROVIDERS = { lrclib: 'LRCLIB', netease: 'NetEase', yandex: YA_NAME };
  const providerOf = (name) => Object.keys(LY_PROVIDERS).find((k) => LY_PROVIDERS[k] === name) || '';
  /** Откуда брать тексты: external — только внешние базы, fallback — Яндекс запасной, yandex — сначала Яндекс. */
  const lyricsMode = () => {
    // Без аккаунта тексты Яндекса недоступны — только открытые базы.
    if (V.guest && V.guest.active()) return 'external';
    const v = V.settings.get('lyricsSource');
    return v === 'fallback' || v === 'yandex' ? v : 'external';
  };
  const hasExtLyrics = () => !!(window.yrm && typeof window.yrm.ext === 'function');
  /** Выбранный вручную источник текста для трека (до перезапуска). */
  const lyricsPick = new Map();

  /** Свой текст песни: хранится в localStorage, ключ — id трека + отпечаток (название, исполнитель, длина). */
  const customLyrics = {
    read() {
      try { return JSON.parse(localStorage.getItem('yrm-custom-lyrics') || '{}'); } catch { return {}; }
    },
    write(map) {
      try { localStorage.setItem('yrm-custom-lyrics', JSON.stringify(map)); } catch { /* переполнение — игнор */ }
    },
    fp: (t) => `${String(t.title || '').toLowerCase()}|${ui.artistsText(t).toLowerCase()}|${Math.round((t.durationMs || 0) / 1500)}`,
    of(t) {
      if (!t) return null;
      const map = customLyrics.read();
      const id = String(t.id);
      let e = map[id];
      if (!e) {
        const fp = customLyrics.fp(t);
        e = Object.values(map).find((x) => x && x.fp === fp) || null;
      }
      return e;
    },
    put(t, entry) {
      const map = customLyrics.read();
      map[String(t.id)] = entry;
      customLyrics.write(map);
    },
    del(t) {
      const map = customLyrics.read();
      delete map[String(t.id)];
      customLyrics.write(map);
    },
  };

  /** Разбор вставленного текста: YAML-выгрузка (start_ms/text, startTimeMs/lineText), LRC или обычный текст. */
  function parseCustomLyrics(text) {
    const raw = String(text || '').replace(/\r\n/g, '\n').trim();
    if (!raw) return { error: 'Пусто — вставь текст' };
    // YAML: список объектов с полями времени и текста (выгрузки текстов Яндекса).
    const isYaml = /start_ms|startTimeMs|end_ms|endTimeMs|lineText|(^|\n)\s*-\s*(?:text|line)\s*:/i.test(raw);
    if (isYaml) {
      const objs = [];
      let cur = null;
      const kv = (line) => {
        let m = line.match(/^\s*-\s+(.*)$/);
        const dash = !!m;
        const body = m ? m[1] : line;
        m = body.match(/^\s*([A-Za-z_][\w]*)\s*:\s*(.*)$/);
        return m ? { dash, key: m[1], val: m[2] } : null;
      };
      const push = (o) => { if (o && (o.text !== undefined || o.t !== undefined)) objs.push(o); };
      for (const line of raw.split('\n')) {
        const r = kv(line);
        if (!r) continue;
        if (r.dash) { push(cur); cur = {}; }
        const key = r.key.toLowerCase();
        if (/^(start_ms|starttimems|startms|start|t)$/.test(key)) {
          const v = parseFloat(r.val.replace(/["']/g, '')) || 0;
          const t = /ms/i.test(key) || v >= 1000 ? v / 1000 : v;
          if (cur && cur.t === undefined) cur.t = t;
          else { push(cur); cur = { t }; }
        } else if (/^(text|linetext|line|words)$/.test(key)) {
          const val = r.val.trim().replace(/^["']|["']$/g, '');
          if (cur) cur.text = val;
          else cur = { text: val };
        }
      }
      push(cur);
      const lines = objs.filter((x) => x.t !== undefined).sort((a, b) => a.t - b.t);
      if (lines.length) return { lines: lines.map((x) => ({ t: x.t, text: x.text || '' })) };
      if (objs.length) return { plain: objs.map((x) => x.text).filter((x) => x !== undefined).join('\n') };
    }
    const lrc = parseLrc(raw);
    if (lrc.length) return { lines: lrc };
    return { plain: raw };
  }

  /** Окошко «Свой текст»: вставить из буфера YAML/LRC/текст, сохранить или удалить. */
  function customLyricsDialog(t) {
    const saved = customLyrics.of(t);
    const ta = h('textarea', {
      class: 'input',
      style: 'width: 100%; min-height: 240px; resize: vertical; font-family: ui-monospace, Consolas, monospace; font-size: 12px; white-space: pre;',
      placeholder: "Вставь из буфера (Ctrl+V) или кнопкой:\n- startTimeMs: '1180'\n  lineText: 'Первая строка'\n\nПодойдёт и LRC, и просто обычный текст построчно",
      spellcheck: 'false',
    });
    if (saved) ta.value = String(saved.raw || '');
    const note = h('p', { class: 'q-note', style: 'margin: 8px 0 0; min-height: 16px;' });
    const paste = async () => {
      try {
        const text = await window.yrm.readText();
        if (text && text.trim()) {
          ta.value = ta.value.trim() ? `${ta.value.trim()}\n${text.trim()}` : text.trim();
          ta.focus();
          note.textContent = '';
        } else note.textContent = 'Буфер обмена пуст';
      } catch { note.textContent = 'Не удалось прочитать буфер обмена'; }
    };
    const remove = () => {
      customLyrics.del(t);
      V.lyrics.forget(t);
      m.close();
    };
    const m = ui.modal({
      title: 'Свой текст песни',
      width: 560,
      body: h('div', null,
        h('p', { class: 'q-note', style: 'margin: 0 0 10px;' }, `${t.title || ''} — ${ui.artistsText(t)}`),
        h('div', { style: 'display: flex; gap: 8px; margin-bottom: 8px; flex-wrap: wrap;' },
          h('button', { type: 'button', class: 'btn', onclick: paste }, ui.icon('copy', 14), ' Вставить из буфера'),
          saved ? h('button', { type: 'button', class: 'btn btn-danger', onclick: remove }, ui.icon('trash', 14), ' Удалить') : null),
        ta, note),
      actions: [
        { label: 'Отмена' },
        { label: 'Сохранить', primary: true, onClick: () => {
          const r = parseCustomLyrics(ta.value);
          if (r.error) { note.textContent = r.error; return false; }
          lyricsPick.delete(String(t.id));
          customLyrics.put(t, { raw: ta.value.trim(), fp: customLyrics.fp(t), ...r });
          V.lyrics.forget(t);
        } },
      ],
    });
    return m;
  }

  // ---------- Копирование и правка текста ----------

  /** Выделенный мышью текст (или пустая строка). */
  const selectedText = () => {
    const s = window.getSelection();
    return s ? String(s.toString()).trim() : '';
  };

  function copyText(text) {
    const s = String(text || '').trim();
    if (!s) {
      ui.toast('Нечего копировать');
      return;
    }
    Promise.resolve(window.yrm.copyText(s))
      .then(() => ui.toast('Скопировано'))
      .catch(() => ui.toast('Не удалось скопировать', 'error'));
  }

  /** Строка LRC: [мм:сс.дд] — та же запись, что понимает parseCustomLyrics. */
  function lrcTime(t) {
    const cs = Math.max(0, Math.round((Number(t) || 0) * 100));
    const m = Math.floor(cs / 6000);
    const s = Math.floor((cs % 6000) / 100);
    const c = cs % 100;
    return (m < 10 ? '0' + m : String(m)) + ':' + (s < 10 ? '0' + s : String(s)) + '.' + (c < 10 ? '0' + c : String(c));
  }

  function lyricsAsText(data) {
    if (!data) return '';
    if (data.lines && data.lines.length) return data.lines.map((l) => l.text || '').join('\n').trim();
    return String(data.plain || '').trim();
  }

  function lyricsAsLrc(data) {
    if (!data || !data.lines || !data.lines.length) return String((data && data.plain) || '').trim();
    return data.lines.map((l) => '[' + lrcTime(l.t) + '] ' + (l.text || '')).join('\n');
  }

  /** Сохранить отредактированный текст как «свой»: тайминги берутся из строк [мм:сс.дд]. */
  function saveEditedLyrics(t, raw) {
    const r = parseCustomLyrics(raw);
    if (r.error) return r.error;
    lyricsPick.delete(String(t.id)); // свой текст важнее выбранной вручную базы
    customLyrics.put(t, { raw: String(raw).trim(), fp: customLyrics.fp(t), ...r });
    V.lyrics.forget(t);
    return '';
  }

  /** Редактор всего текста: строки с таймингами можно править как угодно, время сохраняется. */
  function editLyricsDialog(t, data) {
    const saved = customLyrics.of(t);
    const ta = h('textarea', {
      class: 'input',
      style: 'width: 100%; min-height: 320px; resize: vertical; font-family: ui-monospace, Consolas, monospace; font-size: 12px; white-space: pre;',
      spellcheck: 'false',
    });
    ta.value = saved ? String(saved.raw || '') : lyricsAsLrc(data);
    const note = h('p', { class: 'q-note', style: 'margin: 8px 0 0; min-height: 16px;' },
      'Время строки — в скобках [мм:сс.дд]. Меняй слова, а скобки оставь — тайминги не собьются.');
    const paste = async () => {
      try {
        const text = await window.yrm.readText();
        if (!text || !text.trim()) {
          note.textContent = 'Буфер обмена пуст';
          return;
        }
        const s = ta.selectionStart;
        const e = ta.selectionEnd;
        const add = text.trim();
        ta.value = ta.value.slice(0, s) + add + ta.value.slice(e);
        ta.focus();
        ta.setSelectionRange(s + add.length, s + add.length);
      } catch {
        note.textContent = 'Не удалось прочитать буфер обмена';
      }
    };
    const reset = () => {
      customLyrics.del(t);
      V.lyrics.forget(t);
      m.close();
      ui.toast('Свой текст удалён — вернулся исходный');
    };
    const m = ui.modal({
      title: 'Изменить текст песни',
      width: 640,
      body: h('div', null,
        h('p', { class: 'q-note', style: 'margin: 0 0 10px;' }, (t.title || '') + ' — ' + ui.artistsText(t)),
        h('div', { style: 'display: flex; gap: 8px; margin-bottom: 8px; flex-wrap: wrap;' },
          h('button', { type: 'button', class: 'btn', onclick: paste }, ui.icon('copy', 14), ' Вставить из буфера'),
          h('button', { type: 'button', class: 'btn', onclick: () => copyText(ta.value) }, ui.icon('copy', 14), ' Копировать всё'),
          saved ? h('button', { type: 'button', class: 'btn btn-danger', onclick: reset }, ui.icon('trash', 14), ' Вернуть исходный') : null),
        ta, note),
      actions: [
        { label: 'Отмена' },
        { label: 'Сохранить', primary: true, onClick: () => {
          const err = saveEditedLyrics(t, ta.value);
          if (err) {
            note.textContent = err;
            return false;
          }
          ui.toast('Текст сохранён');
        } },
      ],
    });
    setTimeout(() => ta.focus(), 30);
    return m;
  }

  /** ПКМ по тексту: копировать выделенное или всё, открыть редактор с таймингами. */
  function lyricsContextMenu(e, t, data) {
    if (!t || !data) return;
    e.preventDefault();
    const sel = selectedText();
    const saved = customLyrics.of(t);
    ui.menu(e, [
      sel ? { label: 'Копировать выделенное', icon: 'copy', onClick: () => copyText(sel) } : null,
      { label: 'Копировать текст', icon: 'copy', onClick: () => copyText(lyricsAsText(data)) },
      data.lines && data.lines.length ? { label: 'Копировать с таймингами', icon: 'copy', onClick: () => copyText(lyricsAsLrc(data)) } : null,
      { separator: true },
      { label: 'Изменить текст…', icon: 'pencil', onClick: () => editLyricsDialog(t, data) },
      saved ? { label: 'Удалить свой текст', icon: 'trash', danger: true, onClick: () => { customLyrics.del(t); V.lyrics.forget(t); } } : null,
    ].filter(Boolean));
  }

  async function yandexLyrics(t) {
    const info = t.lyricsInfo || null;
    let formats = info ? [info.hasAvailableSyncLyrics && 'LRC', info.hasAvailableTextLyrics && 'TEXT'].filter(Boolean) : ['LRC', 'TEXT'];
    if (info && !formats.length) {
      if (t.lyricsAvailable === false || info.hasAvailableSyncLyrics === false) return { none: true };
      formats = ['LRC', 'TEXT'];
    }
    let lastErr = null;
    for (const f of formats) {
      try {
        const r = await V.call('lyrics', t.id, f);
        if (f === 'LRC') {
          const lines = parseLrc(r.text);
          if (lines.length) return { lines, writers: r.writers, major: r.major, source: YA_NAME, provider: 'yandex' };
        }
        const plain = f === 'LRC' ? stripLrc(String(r.text || '')) : String(r.text || '').trim();
        if (plain) return { plain, writers: r.writers, major: r.major, source: YA_NAME, provider: 'yandex' };
      } catch (e) {
        lastErr = e;
      }
    }
    const definitive = !lastErr || lastErr.code === 'no-lyrics' || lastErr.status === 404;
    return definitive ? { none: true, provider: 'yandex', source: YA_NAME } : { error: lastErr.message, provider: 'yandex', source: YA_NAME };
  }

  /**
   * Текст из внешних баз: LRCLIB и NetEase (по названию, исполнителю и длительности).
   * only — спросить только эту базу (выбор вручную): тогда ошибка возвращается как { error }.
   */
  async function extraLyrics(meta, only = '') {
    if (!meta || !meta.title || !hasExtLyrics()) return null;
    try {
      const r = await V.ext('lyrics', meta, only ? { only } : {});
      if (!r) return null;
      const tag = { source: r.source || LY_PROVIDERS[only] || '', provider: providerOf(r.source) || only };
      if (r.instrumental && !r.synced && !r.plain) return { none: true, instrumental: true, ...tag };
      // Синхронный текст другой версии трека (длина отличается) разъедется со звуком — тогда берём обычный.
      const sameLength = !meta.duration || !r.duration || Math.abs(r.duration - meta.duration) <= 4000;
      const lines = r.synced && sameLength ? parseLrc(r.synced) : [];
      if (lines.length) return { lines, ...tag };
      const plain = String(r.plain || '').trim() || (r.synced ? stripLrc(r.synced) : '');
      return plain ? { plain, ...tag } : null;
    } catch (e) {
      console.warn('lyrics', only || 'auto', e && e.message);
      if (!only) return null;
      return { error: (e && e.message) || 'база текстов не ответила', source: LY_PROVIDERS[only], provider: only };
    }
  }
  const metaOf = (t) => ({
    title: `${t.title || ''}${t.version ? ` (${t.version})` : ''}`.trim(),
    artist: ui.artistsText(t),
    artists: (t.artists || []).map((a) => a && a.name).filter(Boolean),
    duration: t.durationMs || 0,
    album: (t.albums && t.albums[0] && t.albums[0].title) || undefined,
  });

  /** Что искать во внешних базах: та версия, что звучит (подмена), затем оригинал и оригинал без версии. */
  function metasFor(t) {
    const alt = V.replace ? V.replace.lyricsMeta(t) : null;
    if (t.external) return alt ? [alt] : [];
    const own = metaOf(t);
    const out = alt ? [alt, own] : [own];
    if (t.version) out.push({ ...own, title: t.title, album: undefined });
    return out;
  }
  async function externalLyrics(t, only = '') {
    let last = null;
    for (const m of metasFor(t)) {
      const r = await extraLyrics(m, only);
      if (r && (r.lines || r.plain)) return r;
      if (r && r.error) return r;
      if (r && !last) last = r;
    }
    return last;
  }
  const good = (r) => !!r && !!(r.lines || r.plain);

  async function loadLyrics(t) {
    const pick = lyricsPick.get(String(t.id)) || '';
    // Свой текст перекрывает автоматический выбор баз (если не выбран конкретный провайдер).
    if (pick !== 'yandex' && pick !== 'lrclib' && pick !== 'netease') {
      const custom = customLyrics.of(t);
      if (custom) {
        const data = custom.lines && custom.lines.length ? { lines: custom.lines } : { plain: custom.plain || custom.raw || '' };
        return { ...data, source: 'Мой текст', provider: 'own', picked: true };
      }
    }
    if (pick === 'yandex' && !t.external) return { ...(await yandexLyrics(t)), picked: true };
    if (pick && pick !== 'yandex') {
      const r = await externalLyrics(t, pick);
      return { ...(r || { none: true, source: LY_PROVIDERS[pick], provider: pick }), picked: true };
    }
    const mode = t.external ? 'external' : lyricsMode();
    if (mode === 'external') return (await externalLyrics(t)) || { none: true };
    if (mode === 'fallback') {
      // Сначала внешние базы; Яндекс — если там нет текста или есть только обычный, а у Яндекса синхронный.
      const r = await externalLyrics(t);
      if (r && r.lines) return r;
      const ya = await yandexLyrics(t);
      if (ya.lines) return ya;
      if (good(r)) return r;
      if (ya.plain) return ya;
      return r || ya;
    }
    const ya = await yandexLyrics(t);
    if (ya.lines) return ya;
    // В Яндексе нет синхронного текста — поищем во внешних базах.
    const r = await externalLyrics(t);
    if (r && r.lines) return r;
    if (ya.plain) return ya;
    return r || ya;
  }

  /** Меню «Текст: LRCLIB ▾»: выбрать базу текстов для этого трека. */
  function lyricsMenu(anchor, t) {
    if (!t) return;
    const id = String(t.id);
    const cur = lyricsPick.get(id) || '';
    const shown = V.lyrics.peek(t);
    const got = shown && !shown.picked ? shown.provider : '';
    const keys = ['lrclib', 'netease'];
    if (!t.external && lyricsMode() !== 'external') keys.push('yandex');
    const set = (k) => {
      if (k) lyricsPick.set(id, k);
      else lyricsPick.delete(id);
      V.lyrics.forget(t);
    };
    const ext = hasExtLyrics();
    ui.menu(anchor, [
      { header: 'Откуда взять текст' },
      { label: got && !cur ? `Автоматически (${LY_PROVIDERS[got] || got})` : 'Автоматически', icon: 'sparkles', checked: !cur, onClick: () => set('') },
      { separator: true },
      ...keys.map((k) => ({
        label: LY_PROVIDERS[k],
        icon: 'lyrics',
        checked: cur === k,
        disabled: k !== 'yandex' && !ext,
        onClick: () => set(k),
      })),
      { separator: true },
      { label: customLyrics.of(t) ? 'Свой текст… (изменить)' : 'Свой текст… (вставить из буфера)', icon: 'upload', onClick: () => customLyricsDialog(t) },
      customLyrics.of(t) ? { label: 'Удалить свой текст', icon: 'trash', onClick: () => { customLyrics.del(t); V.lyrics.forget(t); } } : null,
    ].filter(Boolean));
  }
  /** Кнопка «Текст: LRCLIB ▾» или «Искать в другом источнике». */
  function lyricsSourceBtn(t, data, cls = 'ly-src') {
    const label = data && data.source && (data.lines || data.plain || data.picked)
      ? `Текст: ${data.source}${data.picked ? ' (выбран вручную)' : ''}`
      : 'Искать текст в другом источнике';
    return h('button', {
      type: 'button',
      class: `ly-src-btn ${cls}`,
      title: 'Выбрать базу текстов для этого трека',
      onclick: (e) => {
        e.stopPropagation();
        lyricsMenu(e.currentTarget, t);
      },
    }, h('span', null, label), ui.icon('chevronDown', 14));
  }

  function indexAt(lines, time) {
    let i = -1;
    let lo = 0;
    let hi = (lines ? lines.length : 0) - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= time) {
        i = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return i;
  }

  const lyricsCache = new Map();
  const lyricsPending = new Map();
  let lyricsGen = 0;
  bus.on('settings', (d) => {
    if (d && (d.key === 'lyricsSource' || d.key === 'replace')) {
      if (d.key === 'lyricsSource') lyricsPick.clear();
      V.lyrics.forget(null);
    }
  });
  V.lyrics = {
    parseLrc,
    indexAt,
    /** Забыть текст трека (после подмены); без аргумента — все. */
    forget(t) {
      lyricsGen++;
      if (t) {
        lyricsCache.delete(String(t.id));
        lyricsPending.delete(String(t.id));
      } else {
        lyricsCache.clear();
        lyricsPending.clear();
      }
      if (V.player && (!t || V.player.isCurrent(t))) bus.emit('lyrics:changed', { trackId: t ? String(t.id) : null });
    },
    /** Уже загруженный текст трека или null. */
    peek: (t) => (t ? lyricsCache.get(String(t.id)) || null : null),
    /** Меню выбора базы текстов и кнопка «Текст: …» для него. */
    menu: lyricsMenu,
    edit: editLyricsDialog,
    contextMenu: lyricsContextMenu,
    sourceButton: lyricsSourceBtn,
    providers: LY_PROVIDERS,
    /** Текст трека: { lines } — синхронный, { plain } — обычный, { none } — нет, { error }. */
    get(t) {
      if (!t) return Promise.resolve({ none: true });
      const id = String(t.id);
      if (lyricsCache.has(id)) return Promise.resolve(lyricsCache.get(id));
      if (lyricsPending.has(id)) return lyricsPending.get(id);
      const gen = lyricsGen;
      const pr = loadLyrics(t).then((data) => {
        // Пока искали, выбрали другой источник или сменили настройку — этот ответ уже не нужен.
        if (!data.error && gen === lyricsGen) {
          lyricsCache.set(id, data);
          if (lyricsCache.size > 60) lyricsCache.delete(lyricsCache.keys().next().value);
        }
        return data;
      }).finally(() => {
        if (lyricsPending.get(id) === pr) lyricsPending.delete(id);
      });
      lyricsPending.set(id, pr);
      return pr;
    },
  };

  const Lyrics = {
    trackId: null,
    lines: null,
    content: null,
    active: -1,
    userScrollAt: 0,

    async render(body) {
      const t = V.player.current;
      this.lines = null;
      this.content = null;
      if (!t) {
        this.trackId = null;
        body.replaceChildren(ui.emptyState('lyrics', 'Ничего не играет', 'Включите трек, чтобы увидеть его текст.'));
        return;
      }
      const id = String(t.id);
      this.trackId = id;
      let data = V.lyrics.peek(t);
      if (!data) {
        body.replaceChildren(ui.spinner('Загружаем текст…'));
        data = await V.lyrics.get(t);
      }
      if (this.trackId !== id || Panel.mode !== 'lyrics') return;
      this.draw(body, t, data);
    },

    draw(body, t, data) {
      if (data.none || data.error) {
        const where = data.picked && data.source ? ` в ${data.source}` : '';
        const pickBtn = h('div', { class: 'ly-empty-act' }, lyricsSourceBtn(t, data, 'ly-src-empty'));
        body.replaceChildren(data.instrumental
          ? ui.emptyState('lyrics', 'Инструментальный трек', 'В этом треке нет слов.', pickBtn)
          : ui.emptyState('lyrics', data.error ? 'Не удалось загрузить текст' : 'Текста нет', data.error || `Для этого трека текст${where} не нашёлся.`, pickBtn));
        return;
      }
      const LT = V.lyricsTr;
      const head = h('div', { class: 'ly-head' },
        h('div', { class: 'ly-title', translate: 'no' }, ui.fullTitle(t)),
        h('div', { class: 'muted ly-artist', translate: 'no' }, ui.artistsText(t)),
        LT ? LT.tools(t, data) : null);
      // Перевод (подстрочник) и латиница — lyrics-tr.js; без них строки как есть.
      const v = LT ? LT.view(t, data) : null;
      const changed = !!(v && (v.latin || v.state === 'ready'));
      let content;
      if (data.lines) {
        this.lines = data.lines;
        const list = changed && v.lines ? v.lines : data.lines;
        content = h('div', { class: 'lyrics synced' + (changed && v.state === 'ready' ? ' with-sub' : '') }, list.map((l) => h('button', {
          type: 'button',
          class: 'ly-line' + (l.text ? '' : ' gap') + (l.sub ? ' has-sub' : ''),
          onclick: () => {
            if (selectedText()) return; // выделяем текст мышью, а не перематываем
            V.player.seek(l.t);
            this.userScrollAt = 0;
          },
        }, l.text ? (changed ? LT.lineContent(l) : l.text) : '♪')));
      } else if (changed && v.plain) {
        content = h('div', { class: 'lyrics plain split' + (v.state === 'ready' ? ' with-sub' : '') },
          v.plain.map((x) => h('div', { class: 'ly-pl' + (x.text ? '' : ' gap') + (x.sub ? ' has-sub' : '') }, x.text ? LT.lineContent(x) : '\u00a0')));
      } else {
        content = h('div', { class: 'lyrics plain' }, data.plain);
      }
      content.addEventListener('contextmenu', (e) => lyricsContextMenu(e, t, data));
      const writers = data.writers && data.writers.length ? h('div', { class: 'ly-foot' }, `Авторы: ${data.writers.join(', ')}`) : null;
      const major = data.major ? h('div', { class: 'ly-foot' }, `Источник: ${data.major}`) : null;
      const src = h('div', { class: 'ly-foot' }, lyricsSourceBtn(t, data));
      const same = this.drawnId === String(t.id) && !!body.querySelector('.lyrics');
      const keep = same ? body.scrollTop : 0;
      body.replaceChildren(...[head, content, writers, major, src].filter(Boolean));
      body.scrollTop = keep;
      this.drawnId = String(t.id);
      this.content = content;
      this.active = -1;
      this.tick(true);
    },

    tick(force = false) {
      if (!this.lines || !this.content || !this.content.isConnected) return;
      const i = indexAt(this.lines, V.player.currentTime + 0.25);
      if (i === this.active && !force) return;
      const nodes = this.content.children;
      for (let k = 0; k < nodes.length; k++) {
        nodes[k].classList.toggle('past', k < i);
        nodes[k].classList.toggle('active', k === i);
      }
      this.active = i;
      if (i >= 0 && nodes[i] && Date.now() - this.userScrollAt > 3500) {
        nodes[i].scrollIntoView({ block: 'center', behavior: force ? 'auto' : 'smooth' });
      }
    },
  };

  const Panel = {
    mode: null,
    el: null,
    body: null,
    tabs: null,
    _raf: null,

    init() {
      this.el = document.getElementById('side-panel');
      this.tabs = h('div', { class: 'tabs panel-tabs', role: 'tablist' });
      this.body = h('div', { class: 'panel-body' });
      this.el.replaceChildren(h('div', { class: 'panel-head' }, this.tabs, ui.iconButton('close', 'Закрыть панель', () => this.close(), { size: 18 })), this.body);
      this.el.hidden = true;
      this.body.addEventListener('wheel', () => { Lyrics.userScrollAt = Date.now(); }, { passive: true });
      bus.on('player:queue', () => {
        if (this.mode === 'queue') this.schedule();
      });
      bus.on('player:track', () => {
        if (this.mode) this.schedule();
      });
      bus.on('lyrics:changed', () => {
        if (this.mode === 'lyrics') this.schedule();
      });
      // Перевод пришёл / переключили «Перевод», «Латиницу» или язык — перерисовать текст.
      bus.on('lyrics:variant', () => {
        if (this.mode === 'lyrics') this.schedule();
      });
      bus.on('settings', ({ key }) => {
        if ((key === 'lyricsTranslate' || key === 'lyricsLatin') && this.mode === 'lyrics') this.schedule();
      });
      bus.on('lang', () => {
        if (this.mode) this.schedule();
      });
      bus.on('player:time', () => {
        if (this.mode === 'lyrics') Lyrics.tick();
      });
    },

    schedule() {
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => {
        this._raf = null;
        this.render();
      });
    },

    open(mode) {
      this.mode = mode;
      this.el.hidden = false;
      document.getElementById('main-screen').classList.add('panel-open');
      this.render();
      this.paintButtons();
    },

    close() {
      this.mode = null;
      this.el.hidden = true;
      document.getElementById('main-screen').classList.remove('panel-open');
      this.paintButtons();
    },

    toggle(mode) {
      if (this.mode === mode) this.close();
      else this.open(mode);
    },

    render() {
      this.tabs.replaceChildren(...[['queue', 'Очередь'], ['lyrics', 'Текст']].map(([k, label]) => h('button', {
        type: 'button',
        class: 'tab' + (k === this.mode ? ' active' : ''),
        role: 'tab',
        'aria-selected': String(k === this.mode),
        onclick: () => this.open(k),
      }, label)));
      if (this.mode === 'queue') renderQueue(this.body);
      else if (this.mode === 'lyrics') Lyrics.render(this.body);
    },

    paintButtons() {
      document.querySelectorAll('[data-panel]').forEach((b) => {
        const on = b.dataset.panel === this.mode;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    },
  };

  V.panel = Panel;
  V.panels = { buildSidebar, buildTopbar, buildPlayer, openEq, sleepMenu, markActive, logoMark, parseLrc, accountMenu, YM_BURST, burstPoints };
})();
