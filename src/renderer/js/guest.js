'use strict';

/*
 * Гостевой режим «У меня нет Яндекса»: приложение без аккаунта Яндекса.
 * Без аккаунта Яндекс не отдаёт звук, поэтому треки звучат с SoundCloud, YouTube или Spotify (replace.js).
 * Каталог Яндекса (поиск, чарт, альбомы, исполнители) открывается анонимно — это эксперимент, его можно выключить.
 * «Мне нравится» и история хранятся только на этом устройстве.
 */
(function () {
  const V = window.V;
  const { ui, bus, lib, settings, C } = V;
  const { h } = ui;
  const go = (p, o) => V.go(p, o);
  const { view, viewTitle } = V.viewHelpers;

  const ACCOUNT = { uid: 0, login: '', name: 'Гость', guest: true, hasPlus: false };
  const MAX_LIKES = 5000;
  const MAX_HISTORY = 60;
  const MAX_FOUND = 600;
  const SOURCES = [['soundcloud', 'SoundCloud'], ['youtube', 'YouTube'], ['spotify', 'Spotify']];
  // Страны хит-парада YouTube (ZZ — весь мир).
  const COUNTRIES = [
    ['RU', 'Россия'], ['UA', 'Украина'], ['BY', 'Беларусь'], ['KZ', 'Казахстан'], ['UZ', 'Узбекистан'],
    ['PL', 'Польша'], ['DE', 'Германия'], ['GB', 'Великобритания'], ['US', 'США'], ['ZZ', 'Весь мир'],
  ];

  const cfg = () => settings.get('guest') || {};
  const active = () => !!(lib.account && lib.account.guest);
  const catalog = () => cfg().catalog !== false;
  const R = () => V.replace;

  // ---------- Хранилище этого устройства ----------

  const load = (key, def) => {
    try {
      const v = JSON.parse(localStorage.getItem(`yrm.${key}`));
      return v == null ? def : v;
    } catch {
      return def;
    }
  };
  const save = (key, v) => {
    try {
      localStorage.setItem(`yrm.${key}`, JSON.stringify(v));
      return true;
    } catch {
      return false;
    }
  };

  /** Трек без лишних полей — для «Мне нравится» и истории. */
  function compact(t) {
    const al = Array.isArray(t.albums) && t.albums[0];
    const out = {
      id: String(t.id),
      title: String(t.title || ''),
      artists: (t.artists || []).filter(Boolean).slice(0, 6).map((a) => (a.id ? { id: a.id, name: a.name } : { name: a.name })),
      albums: al ? [{ id: al.id, title: al.title, coverUri: al.coverUri, year: al.year }] : [],
      durationMs: Number(t.durationMs) || 0,
      coverUri: t.coverUri || (al && al.coverUri) || t.ogImage || '',
    };
    if (t.version) out.version = t.version;
    if (t.contentWarning) out.contentWarning = t.contentWarning;
    if (t.available === false) out.available = false;
    if (t.external) out.external = { ...t.external };
    return out;
  }

  const likesList = () => {
    const l = load('guestLikes', []);
    return Array.isArray(l) ? l.filter((t) => t && t.id) : [];
  };
  const historyList = () => {
    const l = load('guestHistory', []);
    return Array.isArray(l) ? l.filter((t) => t && t.id) : [];
  };

  function syncLibrary(list) {
    lib.liked = new Set(list.map((t) => String(t.id)));
    lib.likedRaw = list.map((t) => ({ id: String(t.id) }));
    lib.likedTracks = list;
  }

  /** core.js → lib.init(): медиатека гостя — только этого устройства. */
  function initLibrary() {
    syncLibrary(likesList());
    lib.disliked = new Set();
    lib.likedAlbums = new Set();
    lib.likedArtists = new Set();
    lib.likedPlaylists = new Set();
    lib.playlists = [];
    bus.emit('likes');
    bus.emit('playlists');
  }

  /** «Мне нравится» гостя: любой трек, в том числе с SoundCloud и YouTube. */
  function toggleLike(t) {
    if (!t) return;
    const id = String(t.id);
    const list = likesList();
    const i = list.findIndex((x) => String(x.id) === id);
    const was = i >= 0;
    if (was) list.splice(i, 1);
    else list.unshift(compact(t));
    if (!save('guestLikes', list.slice(0, MAX_LIKES))) {
      ui.toast('Не хватило места, чтобы сохранить «Мне нравится»', 'error');
      return;
    }
    syncLibrary(list.slice(0, MAX_LIKES));
    bus.emit('likes', { trackId: id });
    ui.toast(was ? 'Удалено из «Мне нравится»' : `Добавлено в «Мне нравится» — сохранено ${V.onThisDevice}`);
  }

  function pushHistory(t) {
    if (!t || !active()) return;
    const id = String(t.id);
    const list = historyList().filter((x) => String(x.id) !== id);
    list.unshift(compact(t));
    save('guestHistory', list.slice(0, MAX_HISTORY));
  }
  bus.on('player:stream', (info) => {
    if (info && active() && V.player) pushHistory(V.player.current);
  });

  // ---------- Найденный звук для треков Яндекса (replace.js) ----------

  function found(id, src) {
    const m = load('guestMap', {});
    const r = m && m[String(id)];
    return r && r.source === src ? r : null;
  }
  function rememberFound(id, rec) {
    const m = load('guestMap', {}) || {};
    m[String(id)] = { ...rec, at: Date.now() };
    const keys = Object.keys(m);
    if (keys.length > MAX_FOUND) {
      keys.sort((a, b) => (m[a].at || 0) - (m[b].at || 0)).slice(0, keys.length - MAX_FOUND).forEach((k) => delete m[k]);
    }
    save('guestMap', m);
    return m[String(id)];
  }
  function forgetFound(id) {
    const m = load('guestMap', {}) || {};
    if (!m[String(id)]) return;
    delete m[String(id)];
    save('guestMap', m);
  }
  let toldSource = '';
  function noteSource(src) {
    if (toldSource === src) return;
    toldSource = src;
    ui.toast(`Гостевой режим: треки Яндекс Музыки звучат ${R().from(src)} — версия может отличаться`, 'info', 6000);
  }

  // ---------- Что нельзя без аккаунта (core.js → V.call) ----------

  const ACCOUNT_ONLY = new Set([
    'likedTracks', 'dislikedTracks', 'likeTracks', 'unlikeTracks', 'dislikeTracks', 'undislikeTracks',
    'likeAlbum', 'unlikeAlbum', 'likeArtist', 'unlikeArtist', 'likePlaylist', 'unlikePlaylist',
    'likedAlbums', 'likedArtists', 'likedPlaylists', 'userPlaylists',
    'playlistCreate', 'playlistRename', 'playlistDelete', 'playlistInsert', 'playlistRemove',
    'playAudio', 'feed', 'rotorDashboard', 'rotorFeedback', 'rotorSettings', 'rotorSessionFeedback',
  ]);
  function denies(method) {
    if (ACCOUNT_ONLY.has(method)) return { code: 'guest', message: 'Нужен аккаунт Яндекса — в гостевом режиме это недоступно' };
    if (!catalog()) return { code: 'guest-catalog', message: 'Каталог Яндекс Музыки выключен в гостевом режиме' };
    return null;
  }

  // ---------- Вход и выход ----------

  function account() {
    return { ...ACCOUNT };
  }

  /** Классы body: скрываем то, что без аккаунта не работает (features.css). */
  function apply() {
    const on = active();
    document.body.classList.toggle('guest-mode', on);
    document.body.classList.toggle('guest-nocat', on && !catalog());
  }
  bus.on('settings', ({ key }) => {
    if (key === 'guest') apply();
  });

  /** «Войти в Яндекс»: выходим из гостевого режима на экран входа. «Мне нравится» гостя остаётся на устройстве. */
  function exit() {
    settings.patch('guest', { on: false });
    if (V.player) V.player.pause();
    location.reload();
  }

  // ---------- Общие элементы ----------

  const asTracks = (list) => (list || []).filter((x) => x && !x.blocked && !x.drm).map((x) => R().asTrack(x));
  const chartCountry = () => {
    const c = cfg().chart;
    if (COUNTRIES.some(([k]) => k === c)) return c;
    const l = String(navigator.language || '').toLowerCase();
    if (l.startsWith('uk')) return 'UA';
    if (l.startsWith('pl')) return 'PL';
    if (l.startsWith('be')) return 'BY';
    if (l.startsWith('kk')) return 'KZ';
    return 'RU';
  };
  const countryName = (c) => (COUNTRIES.find(([k]) => k === c) || [c, c])[1];

  function countrySelect(onChange) {
    return C.select(COUNTRIES, chartCountry(), (v) => {
      settings.patch('guest', { chart: v });
      if (onChange) onChange(v);
    }, 'Страна хит-парада');
  }

  function sourceSwitch(onChange) {
    const src = R() ? R().source() : 'soundcloud';
    return C.segmented(SOURCES, SOURCES.some(([k]) => k === src) ? src : 'soundcloud', (v) => {
      settings.patch('replace', { source: v, auto: true });
      toldSource = '';
      const cur = V.player && V.player.current;
      if (cur && !cur.external) V.player.reloadStream();
      if (onChange) onChange(v);
    }, 'Откуда звучат треки');
  }

  function greeting() {
    const hr = new Date().getHours();
    const g = hr < 5 ? 'Доброй ночи' : hr < 12 ? 'Доброе утро' : hr < 18 ? 'Добрый день' : 'Добрый вечер';
    // Своё имя (profile.js) — в приветствии, «Гость» — нет.
    const first = lib.account && lib.account.customName && lib.account.name ? lib.account.name.split(' ')[0] : '';
    return first ? `${g}, ${first}` : g;
  }

  const topCover = (src) => h('div', { class: `guest-top-cover gtc-${src}` }, ui.icon(src, 72));

  // ---------- Главная ----------

  function intro() {
    return h('div', { class: 'guest-intro' },
      h('div', { class: 'gi-icon' }, ui.icon('user', 26)),
      h('div', { class: 'gi-text' },
        h('b', null, 'Гостевой режим — без аккаунта Яндекса'),
        h('span', null, catalog()
          ? 'Каталог Яндекс Музыки открыт для поиска, а звук треков ReMusic находит на выбранной площадке. «Мне нравится» и история хранятся на этом устройстве.'
          : 'Ищите музыку на SoundCloud, YouTube и Spotify. «Мне нравится» и история хранятся на этом устройстве.')),
      h('div', { class: 'gi-src' }, h('span', { class: 'gi-src-label' }, 'Звук:'), sourceSwitch()));
  }

  function trackSection(title, tracks, ctx, o = {}) {
    return C.section(title, C.trackList(tracks, {
      cls: 'cols-2',
      numbered: o.numbered ? (t, i) => i + 1 : undefined,
      cover: o.numbered ? true : undefined,
      context: ctx,
    }), { more: o.more, moreLabel: o.moreLabel });
  }

  async function loadChart(slot, nav, src) {
    const country = chartCountry();
    try {
      const r = await V.ext('chart', src, src === 'youtube' ? { country } : { limit: 50 });
      if (!nav.alive()) return;
      const tracks = asTracks(r.list);
      if (!tracks.length) return;
      const ctx = { type: 'chart', key: `top:${src}:${src === 'youtube' ? country : ''}`, title: r.title };
      const title = src === 'youtube' ? `Хит-парад YouTube · ${countryName(country)}` : 'В тренде на SoundCloud';
      const sec = trackSection(title, tracks.slice(0, 10), ctx, { numbered: src === 'youtube', more: () => go(`/top/${src}`) });
      if (src === 'youtube') {
        const actions = sec.querySelector('.section-actions');
        if (actions) actions.prepend(countrySelect(() => loadChart(slot, nav, src)));
      }
      slot.replaceChildren(sec);
    } catch (e) {
      console.warn(`chart ${src}`, e);
    }
  }

  async function home(root, params, q, nav) {
    const slots = {};
    for (const id of ['liked', 'recent', 'youtube', 'soundcloud', 'personal', 'releases', 'chart', 'playlists']) {
      slots[id] = h('div', { class: 'slot', dataset: { section: id } });
    }
    const head = h('div', { class: 'home-head' },
      h('div', { class: 'home-greeting' }, greeting()),
      ui.button('Войти в Яндекс', 'login', exit, 'ghost'));
    const liked = likesList();
    if (liked.length) {
      slots.liked.replaceChildren(trackSection('Мне нравится', liked.slice(0, 6), { type: 'liked', key: 'liked:recent', title: 'Мне нравится' }, { more: () => go('/liked') }));
    }
    const recent = historyList();
    if (recent.length) {
      slots.recent.replaceChildren(trackSection('Недавно играли', recent.slice(0, 6), { type: 'history', key: `guest:history:${Date.now()}`, title: 'Недавно играли' }));
    }
    const order = catalog()
      ? ['liked', 'recent', 'youtube', 'chart', 'releases', 'soundcloud', 'playlists']
      : ['liked', 'recent', 'youtube', 'soundcloud'];
    const wrap = view('view-home view-guest', head, intro(), h('div', { class: 'home-sections' }, order.map((id) => slots[id])));
    wrap.classList.add('cards-m');
    root.replaceChildren(wrap);
    const jobs = [loadChart(slots.youtube, nav, 'youtube'), loadChart(slots.soundcloud, nav, 'soundcloud')];
    if (catalog() && V.home && V.home.loadLanding) jobs.push(V.home.loadLanding(slots, nav));
    await Promise.all(jobs);
  }

  // ---------- Хит-парад целиком: /top/youtube, /top/soundcloud ----------

  async function top(root, [which], q, nav) {
    const src = which === 'soundcloud' ? 'soundcloud' : 'youtube';
    const country = chartCountry();
    const r = await V.ext('chart', src, src === 'youtube' ? { country } : { limit: 50 });
    if (!nav.alive()) return;
    const tracks = asTracks(r.list);
    const ctx = { type: 'chart', key: `top:${src}:${src === 'youtube' ? country : ''}`, title: r.title };
    const list = C.trackList(tracks, { numbered: true, cover: true, context: ctx });
    const header = C.pageHeader({
      coverEl: topCover(src),
      bg: null,
      kicker: src === 'youtube' ? 'Хит-парад YouTube' : 'SoundCloud',
      title: r.title || (src === 'youtube' ? 'Хит-парад' : 'В тренде'),
      meta: [ui.tracksCount(tracks.length), src === 'youtube' ? 'обновляется каждую неделю' : null],
      actions: [
        C.playButton(ctx.key, () => V.player.playList(tracks, 0, ctx)),
        C.shuffleButton(() => V.player.playShuffled(tracks, ctx)),
        src === 'youtube' ? countrySelect(() => V.reload()) : null,
      ],
    });
    root.replaceChildren(view('view-top', header, tracks.length ? list : ui.emptyState('music', 'Пока пусто', 'Площадка не отдала треки — попробуйте позже.')));
  }

  // ---------- Поиск ----------

  const srcTabs = () => [['all', 'Всё'], ...(catalog() ? [['yandex', 'Яндекс Музыка']] : []), ...SOURCES];

  async function extSection(src, text, nav) {
    const name = R().NAMES[src];
    try {
      const r = await V.ext('searchPage', src, text, 12, 0);
      if (!nav.alive()) return null;
      const tracks = asTracks(r.list).slice(0, 8);
      if (!tracks.length) return null;
      return C.section(h('span', { class: 'gs-title' }, ui.icon(src, 20), name), C.trackList(tracks, {
        context: { type: 'search', key: `search:${src}:${text}`, title: `${name}: ${text}` },
      }), { more: () => go(`/search?q=${encodeURIComponent(text)}&src=${src}`, { replace: true }), moreLabel: 'Ещё результаты' });
    } catch (e) {
      return h('p', { class: 'muted gs-error' }, `${name}: ${e.message}`);
    }
  }

  async function searchAllSources(text, nav) {
    const parts = [];
    const vh = V.viewHelpers;
    const ya = catalog()
      ? V.call('search', text, 'all', 0).then((r) => (nav.alive() ? vh.searchAll(r, text) : null)).catch((e) => h('p', { class: 'muted gs-error' }, `Яндекс Музыка: ${e.message}`))
      : Promise.resolve(null);
    const first = R().source();
    const order = ['soundcloud', 'youtube'].sort((a, b) => (a === first ? -1 : b === first ? 1 : 0));
    const res = await Promise.all([ya, ...order.map((s) => extSection(s, text, nav))]);
    for (const x of res) if (x) parts.push(x);
    return parts;
  }

  async function platformResults(src, text, nav) {
    const name = R().NAMES[src];
    const token = `search:${src}:${text}:${Date.now()}`;
    const ctx = { type: 'search', key: `search:${src}:${text}`, title: `${name}: ${text}`, token };
    const r = await V.ext('searchPage', src, text, 30, 0);
    const tracks = asTracks(r.list);
    if (!tracks.length) return ui.emptyState('search', 'Ничего не нашлось', `На ${name} по этому запросу ничего нет — попробуйте другую площадку.`);
    const list = C.trackList(tracks, { context: ctx });
    const wrap = h('div', null, list);
    let offset = r.list.length;
    if (r.more) {
      const more = h('div', { class: 'load-more' });
      const btn = ui.button('Показать ещё', null, async () => {
        btn.disabled = true;
        try {
          const rr = await V.ext('searchPage', src, text, 30, offset);
          if (!nav.alive()) return;
          offset += rr.list.length;
          const add = asTracks(rr.list);
          list.appendItems(add);
          V.player.extendQueue(token, add);
          if (!rr.more || !rr.list.length) more.remove();
        } catch (e) {
          ui.toast(e.message, 'error');
        }
        btn.disabled = false;
      });
      more.append(btn);
      wrap.append(more);
    }
    return wrap;
  }

  async function search(root, params, q, nav, orig) {
    const text = (q.get('q') || '').trim();
    if (!text) return orig(root, params, q, nav);
    const tabs = srcTabs();
    let src = q.get('src') || (q.get('type') ? 'yandex' : 'all');
    if (!tabs.some(([k]) => k === src)) src = 'all';
    if (V.topbar) V.topbar.setSearch(text);
    const tabsEl = C.tabs(tabs, src, (k) => go(`/search?q=${encodeURIComponent(text)}&src=${k}`, { replace: true }));
    tabsEl.classList.add('guest-src-tabs');
    if (src === 'yandex') {
      await orig(root, params, q, nav);
      if (!nav.alive()) return;
      const head = root.querySelector('.view-search > .view-head');
      if (head) head.after(tabsEl);
      return;
    }
    if (V.viewHelpers.addRecentSearch) V.viewHelpers.addRecentSearch(text);
    const body = src === 'all' ? await searchAllSources(text, nav) : [await platformResults(src, text, nav)];
    if (!nav.alive()) return;
    if (!body.length) body.push(ui.emptyState('search', 'Ничего не нашлось', 'Попробуйте изменить запрос.'));
    root.replaceChildren(view('view-search view-guest-search', viewTitle(`Поиск: «${text}»`), tabsEl, ...body));
  }

  // ---------- Коллекция и выключенный каталог ----------

  function signInNote(text) {
    return h('div', { class: 'guest-note' },
      ui.icon('info', 18),
      h('span', null, text),
      ui.button('Войти в Яндекс', 'login', exit));
  }

  function collection(root) {
    root.replaceChildren(view('view-collection view-guest-coll', viewTitle('Коллекция'),
      C.grid([C.likedCard(), V.offline && V.offline.available() ? V.offline.card() : null].filter(Boolean)),
      signInNote('Плейлисты, альбомы и исполнители хранятся в аккаунте Яндекса. Войдите, чтобы они появились здесь. «Мне нравится» гостя хранится на этом устройстве.')));
  }

  function catalogOff(root) {
    const actions = h('div', { class: 'state-actions' },
      ui.button('Включить каталог', 'yandex', () => {
        settings.patch('guest', { catalog: true });
        V.reload();
      }, 'primary'),
      ui.button('Войти в Яндекс', 'login', exit));
    root.replaceChildren(view('view-guest-off', ui.emptyState('yandex', 'Каталог Яндекс Музыки выключен',
      'В гостевом режиме можно слушать SoundCloud, YouTube и Spotify. Каталог Яндекса (чарт, радио, альбомы) включается в настройках — сами треки при этом звучат с другой площадки.', actions)));
  }

  // ---------- Настройки → Аккаунт ----------

  function settingsGroup({ group, row }) {
    const likes = h('span', null);
    const paint = () => {
      likes.textContent = `Хранятся только ${V.onThisDevice}: ${ui.tracksCount(likesList().length)} в «Мне нравится», ${ui.tracksCount(historyList().length)} в истории`;
    };
    paint();
    ui.live(likes, 'likes', paint);
    const guestBadge = () => h('span', { class: 'badge badge-guest' }, 'Гостевой режим');
    const loginBtn = () => [ui.button('Войти в Яндекс', 'login', exit, 'primary')];
    const card = V.profile
      ? V.profile.card({ sub: 'Без аккаунта Яндекса', badge: guestBadge, actions: loginBtn })
      : h('div', { class: 'account-card' },
        C.avatar(ACCOUNT, 56),
        h('div', { class: 'account-info' }, h('div', { class: 'account-name' }, 'Гость'), h('div', { class: 'muted' }, 'Без аккаунта Яндекса'), guestBadge()),
        ...loginBtn());
    card.classList.add('guest-card');
    return group('account', 'Аккаунт',
      card,
      row('Откуда звучат треки', 'Без аккаунта Яндекс не отдаёт звук: ReMusic находит каждый трек Яндекс Музыки на выбранной площадке. Треки из поиска SoundCloud и YouTube играют со своих площадок',
        sourceSwitch(), { wide: true, cls: 'set-guest-source' }),
      row('Каталог Яндекс Музыки', 'Эксперимент: поиск, чарт, радио, альбомы и исполнители Яндекса без аккаунта. За пределами России без VPN может не открываться',
        C.toggle(catalog(), (v) => {
          settings.patch('guest', { catalog: v });
          ui.toast(v ? 'Каталог Яндекс Музыки включён' : 'Каталог Яндекс Музыки выключен');
        }, 'Каталог Яндекс Музыки')),
      row('Хит-парад на главной', 'Страна для хит-парада YouTube', countrySelect()),
      row('«Мне нравится» и история', likes, ui.button('Очистить', 'trash', async () => {
        const ok = await ui.confirmDialog({ title: 'Очистить «Мне нравится» и историю?', text: `Треки гостевого режима удалятся ${V.isAndroid ? 'с этого устройства' : 'с этого компьютера'}.`, okLabel: 'Очистить' });
        if (!ok) return;
        save('guestLikes', []);
        save('guestHistory', []);
        syncLibrary([]);
        bus.emit('likes');
        paint();
        ui.toast('Очищено');
      })));
  }

  // ---------- Подключение к экранам ----------

  const views = V.views;
  const wrapView = (name, fn) => {
    const orig = views[name];
    if (typeof orig !== 'function') return;
    views[name] = (root, params, q, nav) => (active() ? fn(root, params, q, nav, orig) : orig(root, params, q, nav));
  };
  wrapView('home', home);
  wrapView('search', search);
  wrapView('collection', (root) => collection(root));
  for (const name of ['radio', 'chart', 'album', 'artist', 'playlist', 'similar']) {
    wrapView(name, (root, params, q, nav, orig) => (catalog() ? orig(root, params, q, nav) : catalogOff(root)));
  }
  views.top = top;

  V.guest = {
    active,
    catalog,
    account,
    apply,
    exit,
    denies,
    initLibrary,
    toggleLike,
    found,
    rememberFound,
    forgetFound,
    noteSource,
    settingsGroup,
    likes: likesList,
    history: historyList,
    compact,
  };
})();
