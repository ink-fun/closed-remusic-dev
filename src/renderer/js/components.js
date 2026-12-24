'use strict';

/* Переиспользуемые компоненты: списки треков, карточки, секции, шапки страниц. */
(function () {
  const V = window.V;
  const { ui, bus, lib } = V;
  const { h } = ui;

  const go = (path) => V.go(path);
  const contentEl = () => document.getElementById('content');

  // ---------- Утилиты ----------

  const albumOf = (t) => (t && Array.isArray(t.albums) && t.albums[0]) || null;
  // С «Подменой треков» (replace.js) играть можно и недоступные в Яндексе треки.
  const isAvailable = (t) => (typeof V.isPlayable === 'function' ? V.isPlayable(t) : !!t && t.available !== false && !t.error);
  const isExplicit = (o) => !!o && (o.contentWarning === 'explicit' || o.explicit === true);
  const albumTracks = (album) => ((album && album.volumes) || []).flat().filter(Boolean);

  function trackLink(t) {
    const a = lib.albumIdOf(t);
    return a ? `https://music.yandex.ru/album/${a}/track/${t.id}` : `https://music.yandex.ru/track/${t.id}`;
  }

  function copyLink(url) {
    window.yrm.copyText(url).then(() => ui.toast('Ссылка скопирована'));
  }

  async function guard(fn) {
    try {
      return await fn();
    } catch (e) {
      ui.toast(e.message, 'error');
      return null;
    }
  }

  const ALBUM_TYPES = {
    single: 'Сингл',
    compilation: 'Сборник',
    podcast: 'Подкаст',
    audiobook: 'Аудиокнига',
    'fairy-tale': 'Сказка',
  };
  const albumTypeLabel = (a) => (a && (ALBUM_TYPES[a.type] || ALBUM_TYPES[a.metaType])) || 'Альбом';

  function artistLinks(artists, cls = '') {
    const wrap = h('span', { class: 'artist-links' + (cls ? ' ' + cls : '') });
    (artists || []).forEach((a, i) => {
      if (i) wrap.append(', ');
      if (a && a.id && !a.various) wrap.append(ui.linkBtn(a.name, () => go(`/artist/${a.id}`)));
      else wrap.append(h('span', null, (a && a.name) || ''));
    });
    return wrap;
  }

  // ---------- Контексты воспроизведения ----------

  function ctxKey(ctx) {
    if (!ctx) return '';
    if (ctx.key) return ctx.key;
    if (ctx.type === 'station') return `station:${ctx.id}`;
    return '';
  }
  const isCtxActive = (key) => !!key && ctxKey(V.player.context) === key;
  const isCtxPlaying = (key) => isCtxActive(key) && !V.player.paused;

  function paintCtxBtn(btn) {
    const key = btn.dataset.ctx;
    const active = isCtxActive(key);
    const playing = active && !V.player.paused;
    btn.classList.toggle('active', active);
    const label = playing ? 'Пауза' : btn.dataset.label || 'Слушать';
    if (btn.dataset.label !== undefined) {
      btn.replaceChildren(ui.icon(playing ? 'pause' : 'play', 20), h('span', null, label));
    } else {
      ui.setIcon(btn, playing ? 'pause' : 'play', Number(btn.dataset.size) || 22);
    }
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }

  const paintAllCtx = () => document.querySelectorAll('[data-ctx]').forEach(paintCtxBtn);

  /** Кнопка «Слушать» для шапки страницы: переключает паузу, если этот источник уже играет. */
  function playButton(key, onPlay, label = 'Слушать') {
    const b = h('button', { type: 'button', class: 'btn btn-primary btn-lg', dataset: { ctx: key, label } });
    b.addEventListener('click', () => {
      if (isCtxActive(key)) V.player.toggle();
      else onPlay();
    });
    paintCtxBtn(b);
    return b;
  }

  function shuffleButton(onClick) {
    return ui.iconButton('shuffle', 'Перемешать', onClick, { cls: 'btn-round' });
  }

  // ---------- Запуск источников ----------

  function playAlbum(id, title, o = {}) {
    return guard(async () => {
      const album = await V.call('album', id);
      const tracks = albumTracks(album);
      const ctx = { type: 'album', key: `album:${id}`, id, title: title || album.title };
      if (o.shuffle) V.player.playShuffled(tracks, ctx);
      else V.player.playList(tracks, 0, ctx);
      return tracks;
    });
  }

  function playlistCtx(uid, kind, title) {
    return { type: 'playlist', key: `playlist:${uid}:${kind}`, playlistId: `${uid}:${kind}`, title };
  }

  function playPlaylist(uid, kind, title, o = {}) {
    return guard(async () => {
      const pl = await V.call('playlistFull', uid, kind);
      const ctx = playlistCtx(uid, kind, title || pl.title);
      if (!pl.tracks.length) {
        ui.toast('В плейлисте нет треков');
        return [];
      }
      if (o.shuffle) V.player.playShuffled(pl.tracks, ctx);
      else V.player.playList(pl.tracks, 0, ctx);
      return pl.tracks;
    });
  }

  function playArtist(id, name) {
    return guard(async () => {
      const r = await V.call('artistTracks', id, 0, 100);
      const tracks = (r && r.tracks) || [];
      V.player.playList(tracks, 0, { type: 'artist', key: `artist:${id}`, id, title: name });
      return tracks;
    });
  }

  async function playLiked(o = {}) {
    const token = `liked:${Date.now()}`;
    const ctx = { type: 'liked', key: 'liked', title: 'Мне нравится', token };
    let started = false;
    await guard(() =>
      lib.loadLikedTracks((chunk) => {
        if (!chunk.length) return;
        if (!started) {
          started = true;
          if (o.shuffle) V.player.playShuffled(chunk, ctx);
          else V.player.playList(chunk, 0, ctx);
        } else {
          V.player.extendQueue(token, chunk);
        }
      })
    );
    if (!started) ui.toast('В «Мне нравится» пока пусто');
  }

  const stationIdOf = (s) => {
    const id = (s && s.id) || {};
    return `${id.type}:${id.tag}`;
  };

  // ---------- Кнопка «Мне нравится» ----------

  function paintLike(btn) {
    const liked = lib.liked.has(btn.dataset.trackId);
    btn.classList.toggle('active', liked);
    btn.setAttribute('aria-pressed', String(liked));
    const label = liked ? 'Убрать из «Мне нравится»' : 'Мне нравится';
    btn.setAttribute('aria-label', label);
    btn.title = label;
    ui.setIcon(btn, liked ? 'heartFilled' : 'heart', btn._size || 18);
  }

  function likeButton(track, size = 18, cls = '') {
    const b = ui.iconButton('heart', 'Мне нравится', (e) => {
      e.stopPropagation();
      if (b._track) lib.toggleLike(b._track);
    }, { size, cls: 'like-btn' + (cls ? ' ' + cls : '') });
    b._size = size;
    setLikeTrack(b, track);
    return b;
  }

  // Гостевой режим (guest.js): «Мне нравится» хранится на устройстве — подходит любой трек.
  const isGuest = () => !!(lib.account && lib.account.guest);

  function setLikeTrack(b, track) {
    b._track = track || null;
    b.disabled = !track || (!!track.external && !isGuest());
    if (track) {
      b.dataset.trackId = String(track.id);
      paintLike(b);
      if (track.external && !isGuest()) b.title = 'Трек с другой платформы — в «Мне нравится» Яндекса его не добавить';
    } else {
      delete b.dataset.trackId;
      b.classList.remove('active');
      ui.setIcon(b, 'heart', b._size || 18);
    }
  }

  /** Кнопка добавления альбома/исполнителя/плейлиста в коллекцию. */
  function collectionLike(kind, id, payload) {
    const sets = { album: 'likedAlbums', artist: 'likedArtists', playlist: 'likedPlaylists' };
    const key = String(id);
    const b = ui.iconButton('heart', 'Добавить в коллекцию', async (e) => {
      e.stopPropagation();
      b.disabled = true;
      await lib.toggleSimple(kind, key, payload);
      b.disabled = false;
    }, { cls: 'btn-round like-btn-c' });
    const paint = () => {
      const on = lib[sets[kind]].has(key);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
      const label = on ? 'Удалить из коллекции' : 'Добавить в коллекцию';
      b.setAttribute('aria-label', label);
      b.title = label;
      ui.setIcon(b, on ? 'heartFilled' : 'heart', 20);
    };
    paint();
    ui.live(b, 'likes', (d) => {
      if (!d || !d.kind || d.kind === kind) paint();
    });
    // множества лайков догружаются асинхронно после входа
    setTimeout(paint, 1500);
    return b;
  }

  // ---------- Плейлисты: добавление трека ----------

  function ownPlaylists() {
    const uid = lib.account ? String(lib.account.uid) : '';
    return (lib.playlists || []).filter((p) => String((p.owner && p.owner.uid) || p.uid) === uid);
  }

  async function addToPlaylist(p, t) {
    const albumId = lib.albumIdOf(t);
    if (!albumId) {
      ui.toast('Этот трек нельзя добавить в плейлист', 'error');
      return;
    }
    try {
      await V.call('playlistInsert', p.kind, String(t.id), albumId);
      ui.toast(`Добавлено в «${p.title}»`);
      bus.emit('playlist:changed', { kind: String(p.kind) });
      lib.refreshPlaylists();
    } catch (e) {
      ui.toast(e.message, 'error');
    }
  }

  async function createPlaylist() {
    const title = await ui.promptDialog({ title: 'Новый плейлист', label: 'Название', placeholder: 'Мой плейлист', okLabel: 'Создать' });
    if (!title) return null;
    try {
      const p = await V.call('playlistCreate', title);
      await lib.refreshPlaylists();
      ui.toast(`Плейлист «${title}» создан`);
      return p;
    } catch (e) {
      ui.toast(e.message, 'error');
      return null;
    }
  }

  function playlistSubmenu(t) {
    const items = [{
      label: 'Новый плейлист…',
      icon: 'plus',
      onClick: async () => {
        const p = await createPlaylist();
        if (p) await addToPlaylist(p, t);
      },
    }];
    const own = ownPlaylists();
    if (own.length) items.push({ separator: true });
    for (const p of own) items.push({ label: p.title, icon: 'playlist', onClick: () => addToPlaylist(p, t) });
    return items;
  }

  // ---------- Контекстные меню ----------

  function trackMenu(anchor, t, opts = {}) {
    if (t && t.external && V.replace) {
      V.replace.extMenu(anchor, t);
      return;
    }
    const liked = lib.isLiked(t);
    const disliked = lib.isDisliked(t);
    const album = albumOf(t);
    const avail = isAvailable(t);
    const artists = (t.artists || []).filter((a) => a && a.id && !a.various);
    // Пункты подмены: в плеере и полноэкранном режиме — первыми, в списках — внизу.
    const rep = (V.replace ? V.replace.menuItems(t) : []).filter((x) => x && !x.separator);
    const top = opts.replaceFirst && rep.length ? [...rep, { separator: true }] : [];
    const bottom = !opts.replaceFirst && rep.length ? [{ separator: true }, ...rep] : [];
    // Гостю без аккаунта недоступны плейлисты и рекомендации; без каталога — и страницы Яндекса.
    const guest = isGuest();
    const cat = !guest || V.guest.catalog();
    ui.menu(anchor, [
      ...top,
      { label: 'Играть следующим', icon: 'playNext', disabled: !avail, onClick: () => V.player.playNext(t) },
      { label: 'Добавить в очередь', icon: 'queueAdd', disabled: !avail, onClick: () => V.player.addToQueue(t) },
      { separator: true },
      { label: liked ? 'Убрать из «Мне нравится»' : 'Мне нравится', icon: liked ? 'heartFilled' : 'heart', onClick: () => lib.toggleLike(t) },
      guest ? null : { label: 'Добавить в плейлист', icon: 'plus', disabled: !album, submenu: () => playlistSubmenu(t) },
      opts.onRemove ? { label: 'Удалить из плейлиста', icon: 'trash', danger: true, onClick: () => opts.onRemove(t) } : null,
      guest ? null : { label: disliked ? 'Снова рекомендовать' : 'Не рекомендовать', icon: 'ban', onClick: () => lib.dislike(t) },
      { separator: true },
      cat ? { label: 'Волна по треку', icon: 'wave', onClick: () => V.player.startStation(`track:${t.id}`, `Волна по треку «${t.title}»`) } : null,
      cat ? { label: 'Похожие треки', icon: 'sparkles', onClick: () => go(`/similar/${t.id}`) } : null,
      album && cat ? { label: 'Перейти к альбому', icon: 'disc', onClick: () => go(`/album/${album.id}`) } : null,
      artists.length === 1 && cat ? { label: 'Перейти к исполнителю', icon: 'user', onClick: () => go(`/artist/${artists[0].id}`) } : null,
      artists.length > 1 && cat
        ? { label: 'Перейти к исполнителю', icon: 'user', submenu: artists.map((a) => ({ label: a.name, icon: 'user', onClick: () => go(`/artist/${a.id}`) })) }
        : null,
      ...bottom,
      { separator: true },
      V.sound ? V.sound.trackVolumeItem(t) : null,
      V.downloads && V.downloads.available() ? { label: 'Скачать', icon: 'download', disabled: !avail, onClick: () => V.downloads.track(t) } : null,
      V.karaoke ? V.karaoke.menuItem(t) : null,
      V.offline ? V.offline.menuItem(t) : null,
      { label: 'Скопировать ссылку', icon: 'copy', onClick: () => copyLink(trackLink(t)) },
    ]);
  }

  async function albumTracksFor(a) {
    const album = await V.call('album', a.id);
    return albumTracks(album);
  }

  function albumMenu(anchor, a) {
    const liked = lib.likedAlbums.has(String(a.id));
    const artist = (a.artists || []).find((x) => x && x.id && !x.various);
    ui.menu(anchor, [
      { label: 'Слушать', icon: 'play', onClick: () => playAlbum(a.id, a.title) },
      { label: 'Играть следующим', icon: 'playNext', onClick: () => guard(async () => V.player.playNext(await albumTracksFor(a))) },
      { label: 'Добавить в очередь', icon: 'queueAdd', onClick: () => guard(async () => V.player.addToQueue(await albumTracksFor(a))) },
      { separator: true },
      { label: liked ? 'Удалить из коллекции' : 'Добавить в коллекцию', icon: liked ? 'heartFilled' : 'heart', onClick: () => lib.toggleSimple('album', a.id) },
      artist ? { label: 'Перейти к исполнителю', icon: 'user', onClick: () => go(`/artist/${artist.id}`) } : null,
      V.downloads && V.downloads.available() ? { label: 'Скачать альбом', icon: 'download', onClick: () => V.downloads.albumById(a) } : null,
      V.offline ? V.offline.listMenuItem(() => albumTracksFor(a), `Альбом «${ui.fullTitle(a)}»`) : null,
      { label: 'Скопировать ссылку', icon: 'copy', onClick: () => copyLink(`https://music.yandex.ru/album/${a.id}`) },
    ]);
  }

  function playlistMenu(anchor, p) {
    const uid = (p.owner && p.owner.uid) || p.uid;
    const login = (p.owner && p.owner.login) || uid;
    const key = `${uid}:${p.kind}`;
    const isOwn = lib.account && String(uid) === String(lib.account.uid);
    const liked = lib.likedPlaylists.has(key);
    const tracksOf = async () => (await V.call('playlistFull', uid, p.kind)).tracks;
    ui.menu(anchor, [
      { label: 'Слушать', icon: 'play', onClick: () => playPlaylist(uid, p.kind, p.title) },
      { label: 'Играть следующим', icon: 'playNext', onClick: () => guard(async () => V.player.playNext(await tracksOf())) },
      { label: 'Добавить в очередь', icon: 'queueAdd', onClick: () => guard(async () => V.player.addToQueue(await tracksOf())) },
      { separator: true },
      isOwn ? null : { label: liked ? 'Удалить из коллекции' : 'Добавить в коллекцию', icon: liked ? 'heartFilled' : 'heart', onClick: () => lib.toggleSimple('playlist', key, key) },
      V.downloads && V.downloads.available() ? { label: 'Скачать плейлист', icon: 'download', onClick: () => guard(async () => V.downloads.playlist(p, await tracksOf())) } : null,
      V.offline ? V.offline.listMenuItem(tracksOf, `Плейлист «${p.title || ''}»`) : null,
      { label: 'Скопировать ссылку', icon: 'copy', onClick: () => copyLink(`https://music.yandex.ru/users/${login}/playlists/${p.kind}`) },
    ]);
  }

  function artistMenu(anchor, a) {
    const liked = lib.likedArtists.has(String(a.id));
    ui.menu(anchor, [
      { label: 'Слушать популярное', icon: 'play', onClick: () => playArtist(a.id, a.name) },
      { label: 'Волна по исполнителю', icon: 'wave', onClick: () => V.player.startStation(`artist:${a.id}`, `Волна: ${a.name}`) },
      { separator: true },
      { label: liked ? 'Удалить из коллекции' : 'Добавить в коллекцию', icon: liked ? 'heartFilled' : 'heart', onClick: () => lib.toggleSimple('artist', a.id) },
      { label: 'Скопировать ссылку', icon: 'copy', onClick: () => copyLink(`https://music.yandex.ru/artist/${a.id}`) },
    ]);
  }

  // ---------- Список треков ----------

  function indicator() {
    const bars = h('span', { class: 'ind-bars' }, h('i'), h('i'), h('i'));
    return h('span', { class: 'tr-ind', 'aria-hidden': 'true' }, ui.icon('play', 18, 'ind-play'), ui.icon('pause', 18, 'ind-pause'), bars);
  }

  function trackRow(t, i, state) {
    const o = state.opts;
    const avail = isAvailable(t);
    const album = albumOf(t);
    const numLabel = typeof o.numbered === 'function' ? o.numbered(t, i) : o.numbered ? i + 1 : null;
    const row = h('div', {
      class: 'track-row' + (avail ? '' : ' unavailable'),
      role: 'listitem',
      tabindex: '0',
      dataset: { trackId: String(t.id), index: String(i) },
      'aria-label': `${ui.fullTitle(t)} — ${ui.artistsText(t)}`,
    });
    if (t.available === false) row.dataset.na = '1';
    const lead = h('div', { class: 'tr-lead' });
    if (numLabel !== null) {
      lead.append(h('span', { class: 'tr-n' }, String(numLabel)));
      const ch = t._chart;
      if (ch && ch.progress) {
        const shift = Math.abs(Number(ch.shift) || 0);
        const mark = ch.progress === 'up' ? `▲${shift || ''}` : ch.progress === 'down' ? `▼${shift || ''}` : ch.progress === 'new' ? 'NEW' : '–';
        const hint = ch.progress === 'up' ? 'Поднялся в чарте' : ch.progress === 'down' ? 'Опустился в чарте' : ch.progress === 'new' ? 'Новинка в чарте' : 'Без изменений';
        lead.append(h('span', { class: `tr-chart ${ch.progress}`, title: hint }, mark));
      }
    } else {
      lead.append(ui.coverImg(ui.trackCover(t), 100, { cls: 'tr-cv' }));
    }
    lead.append(indicator());
    row.append(lead);
    if (numLabel !== null && state.showCover) row.append(h('div', { class: 'tr-cover' }, ui.coverImg(ui.trackCover(t), 100)));

    const title = h('div', { class: 'tr-title' }, h('span', { class: 'tr-name' }, t.title || 'Без названия'));
    if (t.version) title.append(h('span', { class: 'tr-version' }, t.version));
    if (isExplicit(t)) title.append(h('span', { class: 'badge-e', title: 'Ненормативная лексика' }, 'E'));
    if (V.offline && V.offline.has(t)) {
      row.classList.add('is-offline');
      title.append(V.offline.rowMark());
    }
    // Значок подмены / «нет в Яндексе» / трек другой платформы (replace.js).
    const rep = V.replace ? V.replace.badge(t) : null;
    if (rep) title.append(rep);
    else if (!avail || (t.available === false && !isGuest())) title.append(h('span', { class: 'badge-na' }, 'недоступен'));
    const main = h('div', { class: 'tr-main' }, title);
    if (!o.hideArtists) main.append(h('div', { class: 'tr-artists' }, artistLinks(t.artists)));
    row.append(main);
    if (state.showAlbum) {
      row.append(h('div', { class: 'tr-album' }, album ? ui.linkBtn(ui.fullTitle(album), () => go(`/album/${album.id}`)) : null));
    }
    const more = ui.iconButton('more', 'Ещё', (e) => {
      e.stopPropagation();
      trackMenu(e.currentTarget, t, o);
    }, { cls: 'tr-more', size: 18 });
    row.append(
      h('div', { class: 'tr-like' }, t.external && !isGuest() ? null : likeButton(t, 18)),
      h('div', { class: 'tr-dur' }, t.durationMs ? ui.fmtMs(t.durationMs) : ''),
      h('div', { class: 'tr-actions' }, more)
    );
    return row;
  }

  function markPlaying(scope = document) {
    const cur = V.player.current;
    const id = cur ? String(cur.id) : null;
    scope.querySelectorAll('.track-row.current').forEach((r) => {
      if (r.dataset.trackId !== id) r.classList.remove('current', 'paused');
    });
    if (!id) return;
    const paused = V.player.paused;
    scope.querySelectorAll(`.track-row[data-track-id="${CSS.escape(id)}"]`).forEach((r) => {
      r.classList.add('current');
      r.classList.toggle('paused', paused);
    });
  }

  /**
   * Список треков с постепенной отрисовкой.
   * opts: context (объект или функция), numbered (bool|fn), cover, showAlbum, onRemove, onPlay, chunk, cls, discHeader
   */
  function trackList(tracks, opts = {}) {
    const state = {
      items: (tracks || []).filter(Boolean),
      rendered: 0,
      opts,
      showAlbum: !!opts.showAlbum,
      showCover: opts.cover === true,
    };
    const chunk = opts.chunk || 80;
    const el = h('div', {
      class: 'track-list' + (state.showAlbum ? ' with-album' : '') + (opts.numbered && state.showCover ? ' with-cover' : '') + (opts.cls ? ' ' + opts.cls : ''),
      role: 'list',
    });
    const sentinel = h('div', { class: 'tl-sentinel', 'aria-hidden': 'true' });
    el.append(sentinel);

    let io = null;
    const observe = () => {
      if (!io) return;
      io.unobserve(sentinel);
      if (state.rendered < state.items.length) io.observe(sentinel);
    };
    const renderMore = () => {
      const end = Math.min(state.items.length, state.rendered + chunk);
      const frag = document.createDocumentFragment();
      for (let i = state.rendered; i < end; i++) {
        if (opts.discHeader) {
          const d = opts.discHeader(state.items[i], i);
          if (d) frag.append(d);
        }
        frag.append(trackRow(state.items[i], i, state));
      }
      state.rendered = end;
      el.insertBefore(frag, sentinel);
      markPlaying(el);
      sentinel.hidden = state.rendered >= state.items.length;
    };
    if ('IntersectionObserver' in window) {
      io = new IntersectionObserver((entries) => {
        if (!el.isConnected && state.rendered > 0) {
          io.disconnect();
          return;
        }
        if (entries.some((e) => e.isIntersecting) && state.rendered < state.items.length) {
          renderMore();
          observe();
        }
      }, { root: contentEl(), rootMargin: '900px 0px' });
    }
    renderMore();
    if (io) observe();
    else while (state.rendered < state.items.length) renderMore();

    const context = () => (typeof opts.context === 'function' ? opts.context() : opts.context) || null;
    const play = (i) => {
      const t = state.items[i];
      if (!t) return;
      if (!isAvailable(t)) {
        ui.toast(V.offline && V.offline.isMode() ? 'Без интернета играют только сохранённые офлайн треки' : 'Трек недоступен для прослушивания', 'error');
        return;
      }
      if (V.player.isCurrent(t)) {
        V.player.toggle();
        return;
      }
      if (opts.onPlay) {
        opts.onPlay(t, i, state.items);
        return;
      }
      const ctx = context();
      V.player.playList(state.items, i, ctx ? { ...ctx } : null);
    };
    const rowOf = (target) => {
      const r = target.closest('.track-row');
      return r && el.contains(r) ? r : null;
    };
    el.addEventListener('click', (e) => {
      if (e.target.closest('button, a, input')) return;
      const r = rowOf(e.target);
      if (r) play(Number(r.dataset.index));
    });
    el.addEventListener('keydown', (e) => {
      const r = rowOf(e.target);
      if (!r || e.target !== r) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        play(Number(r.dataset.index));
      } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        trackMenu(r, state.items[Number(r.dataset.index)], opts);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        let n = e.key === 'ArrowDown' ? r.nextElementSibling : r.previousElementSibling;
        while (n && !n.classList.contains('track-row')) n = e.key === 'ArrowDown' ? n.nextElementSibling : n.previousElementSibling;
        if (n) n.focus();
      }
    });
    el.addEventListener('contextmenu', (e) => {
      const r = rowOf(e.target);
      if (!r) return;
      e.preventDefault();
      trackMenu(e, state.items[Number(r.dataset.index)], opts);
    });

    el.items = () => state.items;
    el.appendItems = (list) => {
      const add = (list || []).filter(Boolean);
      if (!add.length) return;
      const wasAll = state.rendered >= state.items.length;
      state.items.push(...add);
      if (wasAll && state.rendered < chunk) renderMore();
      sentinel.hidden = state.rendered >= state.items.length;
      observe();
    };
    el.setItems = (list) => {
      state.items = (list || []).filter(Boolean);
      state.rendered = 0;
      el.querySelectorAll('.track-row, .disc-head').forEach((n) => n.remove());
      renderMore();
      observe();
    };
    el.renderAll = () => {
      while (state.rendered < state.items.length) renderMore();
    };
    return el;
  }

  // ---------- Карточки ----------

  function card(o) {
    let playBtn = null;
    if (o.onPlay) {
      playBtn = ui.iconButton('play', 'Слушать', (e) => {
        e.stopPropagation();
        if (o.ctx && isCtxActive(o.ctx)) V.player.toggle();
        else o.onPlay();
      }, { cls: 'card-play', size: 22 });
      if (o.ctx) playBtn.dataset.ctx = o.ctx;
    }
    const coverEl = o.coverEl || ui.coverImg(o.coverUri, 300, { round: o.round, iconName: o.iconName });
    const el = h('div', {
      class: 'card' + (o.round ? ' round' : '') + (o.cls ? ' ' + o.cls : ''),
      tabindex: '0',
      role: 'link',
      'aria-label': o.title,
    },
    h('div', { class: 'card-cover' }, coverEl, playBtn),
    h('div', { class: 'card-title', title: o.title }, o.title),
    o.sub ? h('div', { class: 'card-sub', title: typeof o.sub === 'string' ? o.sub : null }, o.sub) : null);
    el.addEventListener('click', () => o.onOpen && o.onOpen());
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target === el) {
        e.preventDefault();
        if (o.onOpen) o.onOpen();
      }
    });
    if (o.menu) {
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        o.menu(e);
      });
    }
    if (playBtn && o.ctx) paintCtxBtn(playBtn);
    return el;
  }

  function albumCard(a, o = {}) {
    const sub = o.year ? [a.year, albumTypeLabel(a)].filter(Boolean).join(' · ') : ui.artistsText(a) || a.year || '';
    return card({
      coverUri: ui.albumCover(a),
      title: ui.fullTitle(a),
      sub: String(sub),
      iconName: 'disc',
      onOpen: () => go(`/album/${a.id}`),
      onPlay: () => playAlbum(a.id, a.title),
      ctx: `album:${a.id}`,
      menu: (e) => albumMenu(e, a),
    });
  }

  function artistCard(a) {
    return card({
      coverUri: ui.artistCover(a),
      title: a.name,
      sub: 'Исполнитель',
      round: true,
      iconName: 'user',
      onOpen: () => go(`/artist/${a.id}`),
      onPlay: () => playArtist(a.id, a.name),
      ctx: `artist:${a.id}`,
      menu: (e) => artistMenu(e, a),
    });
  }

  function playlistCard(p, o = {}) {
    const uid = (p.owner && p.owner.uid) || p.uid;
    const sub = o.sub !== undefined ? o.sub : p.trackCount !== undefined ? ui.tracksCount(p.trackCount) : (p.owner && p.owner.name) || '';
    return card({
      coverEl: ui.playlistCoverEl(p, 300),
      title: p.title,
      sub,
      iconName: 'playlist',
      onOpen: () => go(`/playlist/${uid}/${p.kind}`),
      onPlay: () => playPlaylist(uid, p.kind, p.title),
      ctx: `playlist:${uid}:${p.kind}`,
      menu: (e) => playlistMenu(e, p),
    });
  }

  function likedCover(big = false) {
    return h('div', { class: 'cover liked-cover' + (big ? ' big' : '') }, ui.icon('heartFilled', big ? 72 : 48));
  }

  function likedCard() {
    return card({
      coverEl: likedCover(),
      title: 'Мне нравится',
      sub: h('span', { class: 'liked-count' }, ui.tracksCount(lib.liked.size)),
      onOpen: () => go('/liked'),
      onPlay: () => playLiked(),
      ctx: 'liked',
    });
  }

  function stationCard(item) {
    const s = (item && item.station) || item || {};
    const id = stationIdOf(s);
    const name = s.name || 'Радио';
    const bg = ui.safeColor(s.icon && s.icon.backgroundColor) || '#3b3b3a';
    const box = h('div', { class: 'cover station-icon', style: { background: bg } });
    const img = s.icon && s.icon.imageUrl ? ui.cover(s.icon.imageUrl, 200) : null;
    if (img) {
      const im = h('img', { src: img, alt: '', loading: 'lazy', draggable: 'false' });
      im.addEventListener('error', () => im.remove());
      box.append(im);
    } else {
      box.append(ui.icon('radio', 36));
    }
    const start = () => V.player.startStation(id, name);
    return card({
      coverEl: box,
      title: name,
      round: true,
      cls: 'station-card',
      onOpen: () => {
        if (isCtxActive(`station:${id}`)) V.player.toggle();
        else start();
      },
      onPlay: start,
      ctx: `station:${id}`,
    });
  }

  // ---------- Раскладка ----------

  function shelf(cards) {
    return h('div', { class: 'shelf' }, cards);
  }

  function grid(cards, cls = '') {
    return h('div', { class: 'grid' + (cls ? ' ' + cls : '') }, cards);
  }

  function section(title, body, o = {}) {
    const actions = h('div', { class: 'section-actions' });
    const head = h('div', { class: 'section-head' }, h('h2', { class: 'section-title' }, title), actions);
    if (body && body.classList && body.classList.contains('shelf')) {
      const prev = ui.iconButton('back', 'Прокрутить влево', () => body.scrollBy({ left: -body.clientWidth * 0.85, behavior: 'smooth' }), { cls: 'shelf-arrow', size: 18 });
      const next = ui.iconButton('forward', 'Прокрутить вправо', () => body.scrollBy({ left: body.clientWidth * 0.85, behavior: 'smooth' }), { cls: 'shelf-arrow', size: 18 });
      const upd = () => {
        const max = body.scrollWidth - body.clientWidth;
        prev.disabled = body.scrollLeft <= 2;
        next.disabled = body.scrollLeft >= max - 2;
        const hide = max <= 2;
        prev.hidden = hide;
        next.hidden = hide;
      };
      body.addEventListener('scroll', upd, { passive: true });
      if ('ResizeObserver' in window) new ResizeObserver(upd).observe(body);
      setTimeout(upd, 60);
      actions.append(prev, next);
    }
    if (o.more) actions.prepend(ui.linkBtn(o.moreLabel || 'Смотреть все', o.more, 'section-more'));
    return h('section', { class: 'section' + (o.cls ? ' ' + o.cls : '') }, head, body);
  }

  function pageHeader(o) {
    const el = h('header', { class: 'page-header' + (o.round ? ' round' : '') + (o.compact ? ' compact' : '') });
    const bg = o.bg === undefined ? o.coverUri : o.bg;
    if (bg) {
      const img = h('img', { src: ui.cover(bg, 200), alt: '', draggable: 'false' });
      img.addEventListener('error', () => img.remove());
      el.append(h('div', { class: 'ph-bg', 'aria-hidden': 'true' }, img));
      el.classList.add('has-bg');
    }
    const meta = (o.meta || []).filter(Boolean);
    let desc = null;
    if (o.desc) {
      desc = h('p', { class: 'ph-desc', title: 'Показать полностью' }, o.desc);
      desc.addEventListener('click', () => desc.classList.toggle('open'));
    }
    el.append(
      h('div', { class: 'ph-cover' }, o.coverEl || ui.coverImg(o.coverUri, 400, { round: o.round, iconName: o.iconName, eager: true })),
      h('div', { class: 'ph-info' },
        o.kicker ? h('div', { class: 'ph-kicker' }, o.kicker) : null,
        h('h1', { class: 'ph-title' }, o.title),
        o.sub ? h('div', { class: 'ph-sub' }, o.sub) : null,
        meta.length ? h('div', { class: 'ph-meta' }, meta.join(' · ')) : null,
        desc,
        o.actions ? h('div', { class: 'ph-actions' }, o.actions) : null)
    );
    return el;
  }

  function moreButton(onClick) {
    return ui.iconButton('more', 'Ещё', onClick, { cls: 'btn-round' });
  }

  function tabs(list, active, onSelect) {
    return h('div', { class: 'tabs', role: 'tablist' }, list.map(([key, label]) => h('button', {
      type: 'button',
      class: 'tab' + (key === active ? ' active' : ''),
      role: 'tab',
      'aria-selected': String(key === active),
      onclick: () => onSelect(key),
    }, label)));
  }

  // ---------- Глобальные подписки ----------

  bus.on('likes', (d) => {
    if (d && d.kind) return;
    document.querySelectorAll('.liked-count').forEach((el) => {
      el.textContent = ui.tracksCount(lib.liked.size);
    });
    const id = d && d.trackId;
    const sel = id ? `.like-btn[data-track-id="${CSS.escape(String(id))}"]` : '.like-btn[data-track-id]';
    document.querySelectorAll(sel).forEach(paintLike);
  });
  bus.on('player:track', () => markPlaying());
  bus.on('player:state', () => {
    markPlaying();
    paintAllCtx();
  });
  bus.on('player:queue', paintAllCtx);
  bus.on('player:station', paintAllCtx);

  V.C = {
    albumOf, isAvailable, isExplicit, albumTracks, trackLink, copyLink, guard, albumTypeLabel, artistLinks,
    ctxKey, isCtxActive, isCtxPlaying, playButton, shuffleButton, moreButton, tabs,
    playAlbum, playPlaylist, playArtist, playLiked, playlistCtx, stationIdOf,
    likeButton, setLikeTrack, collectionLike,
    ownPlaylists, addToPlaylist, createPlaylist, playlistSubmenu,
    trackMenu, albumMenu, playlistMenu, artistMenu,
    trackList, markPlaying,
    card, albumCard, artistCard, playlistCard, likedCard, likedCover, stationCard,
    shelf, grid, section, pageHeader,
  };
})();
