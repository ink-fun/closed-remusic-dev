'use strict';

/*
 * «Мои сервисы» (/services): Spotify, SoundCloud и Apple Music как основные — вход, любимые треки,
 * плейлисты и лента SoundCloud прямо в ReMusic. Вход и запросы — src/main/services.js.
 * Как звучит:
 *  - SoundCloud — сам SoundCloud;
 *  - Spotify — полный трек через скрытый плеер Spotify (если вошли и есть Premium), иначе SoundCloud;
 *  - Apple Music — тот же трек из Яндекс Музыки, а если его там нет — с SoundCloud или YouTube
 *    (свои потоки Apple защищены и в сторонних плеерах не играют).
 * Любой плейлист можно перенести в Яндекс Музыку одной кнопкой.
 */
(function () {
  const V = window.V;
  const { ui, bus } = V;
  const { h } = ui;
  // Читаем при каждом обращении: на Android раздела нет.
  const svcApi = () => (window.yrm && window.yrm.services) || null;

  const LIST = [
    { id: 'spotify', name: 'Spotify', icon: 'spotify', color: '#1ed760', hint: 'Любимые треки и плейлисты. Полные треки — с подпиской Premium' },
    { id: 'soundcloud', name: 'SoundCloud', icon: 'soundcloud', color: '#ff5500', hint: 'Лайки, плейлисты и лента ваших подписок' },
    { id: 'applemusic', name: 'Apple Music', icon: 'music', color: '#fa57c1', hint: 'Медиатека и плейлисты. Звук — из Яндекс Музыки или SoundCloud' },
  ];
  const TABS = { liked: 'Любимые', playlists: 'Плейлисты', feed: 'Лента' };

  async function call(fn, ...args) {
    const r = await fn(...args);
    if (r && r.ok) return r.data;
    throw Object.assign(new Error((r && r.error && r.error.message) || 'Сервис не ответил'), { code: r && r.error && r.error.code });
  }

  let statusCache = null;
  async function status(force) {
    const S = svcApi();
    if (!S) return {};
    if (!force && statusCache) return statusCache;
    statusCache = await call(S.status).catch(() => ({}));
    return statusCache;
  }

  const asTracks = (list) => (list || []).map((x) => V.replace.asTrack(x));
  const libCache = new Map();
  async function library(svc, what, id) {
    const key = `${svc}|${what}|${id || ''}`;
    const c = libCache.get(key);
    if (c && Date.now() - c.at < 10 * 60000) return c.data;
    const data = await call(svcApi().library, svc, what, id);
    libCache.set(key, { data, at: Date.now() });
    return data;
  }

  function trackListView(list, ctx) {
    const tracks = asTracks(list);
    if (!tracks.length) return ui.emptyState('music', 'Здесь пусто', '');
    return h('div', null,
      h('div', { class: 'toolbar' },
        ui.button('Слушать', 'play', () => V.player.playList(tracks, 0, ctx), 'primary'),
        ui.button('Перемешать', 'shuffle', () => V.player.playShuffled(tracks, ctx)),
        V.transfer ? ui.button('Перенести в Яндекс Музыку', 'download', () => {
          V.transfer.pending = { source: ctx.svc, title: ctx.title, cover: '', tracks: list };
          V.go('/import');
        }) : null),
      V.C.trackList(tracks, { context: ctx }));
  }

  V.views = V.views || {};
  V.views.services = async (root, [svcId, what, plId], q, nav) => {
    const S = svcApi();
    if (!S) {
      root.replaceChildren(h('div', { class: 'view' }, ui.emptyState('globe', 'Недоступно в этой версии', 'Подключение сервисов работает в приложении для компьютера')));
      return;
    }
    const st = await status(true);
    if (!nav.alive()) return;
    const cards = h('div', { class: 'svc-cards' }, LIST.map((s) => {
      const on = !!(st[s.id] && st[s.id].connected);
      const card = h('div', { class: 'svc-card' + (on ? ' on' : '') + (svcId === s.id ? ' active' : '') },
        h('div', { class: 'svc-logo' }, ui.icon(s.icon, 26)),
        h('div', { class: 'svc-text' }, h('b', null, s.name), h('span', null, on ? 'Подключён' : s.hint)),
        on
          ? h('div', { class: 'svc-btns' },
            ui.button('Открыть', 'forward', () => V.go(`/services/${s.id}/liked`)),
            ui.iconButton('logout', 'Отключить', async () => {
              const ok = await ui.confirmDialog({ title: `Отключить ${s.name}?`, text: 'ReMusic забудет вход в этот сервис на этом устройстве.', okLabel: 'Отключить' });
              if (!ok) return;
              await call(S.disconnect, s.id).catch(() => {});
              statusCache = null;
              libCache.clear();
              V.reload();
            }, { size: 18 }))
          : ui.button('Подключить', 'login', async () => {
            if (s.id === 'spotify' && V.spotify && V.spotify.login) await V.spotify.login();
            else await call(S.connect, s.id).catch((e) => ui.toast(e.message, 'error'));
            statusCache = null;
            const now = await status(true);
            if (now[s.id] && now[s.id].connected) {
              ui.toast(`${s.name} подключён`);
              if (V.achievements) V.achievements.mark(`svc_${s.id}`, 1);
              V.go(`/services/${s.id}/liked`);
            } else V.reload();
          }, 'primary'));
      card.style.setProperty('--svc', s.color);
      return card;
    }));
    const head = h('div', { class: 'view-head' }, h('div', { class: 'view-kicker' }, 'Не только Яндекс'), h('h1', { class: 'view-title' }, 'Мои сервисы'));
    const body = h('div', { class: 'svc-body' });
    root.replaceChildren(h('div', { class: 'view view-services' }, head, cards, body));

    const svc = LIST.find((s) => s.id === svcId);
    if (!svc || !(st[svc.id] && st[svc.id].connected)) {
      body.append(h('p', { class: 'muted svc-note' }, 'Подключите сервис — его любимые треки и плейлисты появятся здесь и будут играть в ReMusic. VK Музыка и Звук не поддерживаются.'));
      return;
    }
    const tab = TABS[what] ? what : 'liked';
    const tabs = Object.entries(TABS).filter(([k]) => k !== 'feed' || svc.id === 'soundcloud');
    body.append(h('div', { class: 'tabs' }, tabs.map(([k, label]) => h('button', {
      type: 'button',
      class: 'tab' + (k === tab && !plId ? ' active' : ''),
      onclick: () => V.go(`/services/${svc.id}/${k}`),
    }, label))));
    const slot = h('div', { class: 'svc-slot' }, ui.spinner(`Загружаю из ${svc.name}…`));
    body.append(slot);
    try {
      if (tab === 'playlists' && plId) {
        const lists = await library(svc.id, 'playlists').catch(() => []);
        const pl = lists.find((p) => p.id === plId) || { title: 'Плейлист' };
        const tracks = await library(svc.id, 'playlist', plId);
        if (!nav.alive()) return;
        slot.replaceChildren(h('h2', { class: 'svc-pl-title', translate: 'no' }, pl.title), trackListView(tracks, { type: 'service', svc: svc.id, key: `svc:${svc.id}:${plId}`, title: pl.title }));
      } else if (tab === 'playlists') {
        const lists = await library(svc.id, 'playlists');
        if (!nav.alive()) return;
        slot.replaceChildren(lists.length ? h('div', { class: 'svc-grid' }, lists.map((p) => h('button', {
          type: 'button',
          class: 'svc-pl',
          onclick: () => V.go(`/services/${svc.id}/playlists/${encodeURIComponent(p.id)}`),
        }, p.cover ? h('img', { src: p.cover, alt: '', loading: 'lazy' }) : h('div', { class: 'svc-pl-empty' }, ui.icon('playlist', 28)),
        h('b', { translate: 'no' }, p.title), h('span', null, [p.owner, p.count ? ui.tracksCount(p.count) : ''].filter(Boolean).join(' · '))))) : ui.emptyState('playlist', 'Плейлистов нет', ''));
      } else {
        const tracks = await library(svc.id, tab);
        if (!nav.alive()) return;
        slot.replaceChildren(trackListView(tracks, { type: 'service', svc: svc.id, key: `svc:${svc.id}:${tab}`, title: `${svc.name} · ${TABS[tab]}` }));
      }
    } catch (e) {
      if (nav.alive()) slot.replaceChildren(ui.errorState(e, () => V.reload()));
    }
  };

  // ---------- Звук треков Apple Music ----------

  const amMap = new Map();
  /** Трек Apple Music → что играть: тот же трек в Яндексе, иначе SoundCloud, иначе YouTube. */
  async function resolveApple(x) {
    const key = `${x.artist}|${x.title}`;
    if (amMap.has(key)) return amMap.get(key);
    let ref = null;
    const ya = V.transfer ? await V.transfer.findInYandex(x).catch(() => null) : null;
    if (ya) {
      const al = (ya.albums && ya.albums[0]) || null;
      ref = { source: 'yandex', id: String(ya.id), albumId: al ? String(al.id) : '', title: ya.title, artist: ui.artistsText(ya), duration: ya.durationMs || 0 };
    } else {
      for (const src of ['soundcloud', 'youtube']) {
        ref = await V.ext('find', src, { title: x.title, artist: x.artist, artists: x.artists || [x.artist], duration: x.duration || 0 }).catch(() => null);
        if (ref) break;
      }
    }
    if (!ref) throw Object.assign(new Error('Этого трека Apple Music нет ни в Яндексе, ни на SoundCloud и YouTube'), { code: 'ext-not-found' });
    amMap.set(key, ref);
    return ref;
  }

  V.services = { status, library, resolveApple, LIST };
})();
