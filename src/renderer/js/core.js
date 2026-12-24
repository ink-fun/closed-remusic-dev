'use strict';

/* Шина событий, вызовы API, настройки и состояние медиатеки. */
(function () {
  const V = (window.V = window.V || {});

  // Платформа: 'android' — приложение для телефона (src/android), иначе — компьютер.
  V.platform = (window.yrm && window.yrm.platform) || '';
  V.isAndroid = V.platform === 'android';
  V.onThisDevice = V.isAndroid ? 'на этом устройстве' : 'на этом компьютере';

  // ---------- Шина событий ----------
  const target = new EventTarget();
  V.bus = {
    on(name, fn) {
      const handler = (e) => fn(e.detail);
      target.addEventListener(name, handler);
      return () => target.removeEventListener(name, handler);
    },
    emit(name, detail) {
      target.dispatchEvent(new CustomEvent(name, { detail }));
    },
  };

  // ---------- API ----------
  V.call = async function call(method, ...args) {
    // Гостевой режим (guest.js): без аккаунта часть методов не работает — отвечаем сразу, без запроса.
    const guest = !!(V.guest && V.guest.active());
    const why = guest ? V.guest.denies(method) : null;
    if (why) throw Object.assign(new Error(why.message), { status: 0, code: why.code, hint: '', netCode: '' });
    const r = await window.yrm.call(method, ...args);
    if (r && r.ok) return r.data;
    const e = (r && r.error) || {};
    const err = new Error(e.message || 'Неизвестная ошибка');
    err.status = e.status || 0;
    err.code = e.code || '';
    err.hint = e.hint || '';
    err.netCode = e.netCode || '';
    if (guest) {
      if (err.status === 401 || err.status === 403 || err.code === 'no-uid') {
        err.message = 'Без аккаунта Яндекс это не открывает. Войдите или слушайте SoundCloud и YouTube';
        err.code = 'guest';
      } else if (err.status === 451) {
        err.message = 'Каталог Яндекс Музыки недоступен в вашей стране без VPN. В гостевом режиме можно слушать SoundCloud и YouTube';
        err.hint = '';
      }
      throw err;
    }
    if (err.status === 401 && err.code !== 'no-uid') V.bus.emit('auth:expired', err);
    if (err.status === 451) V.bus.emit('region:blocked', err);
    throw err;
  };

  // ---------- Настройки интерфейса (localStorage) ----------
  const DEFAULTS = {
    quality: 'high',
    volume: 0.8,
    muted: false,
    shuffle: false,
    repeat: 'off',
    reportPlays: true,
    eqEnabled: false,
    eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    eqPreamp: 0,
    eqPreset: 'flat',
    wave: { diversity: 'default', moodEnergy: 'all', language: 'any' },
    pulse: false, // устаревший флаг: теперь это фон «Пульсация» в mainBg
    pulseColor: 'auto',
    pulseSource: 'bass', // bass | full | vocals
    pulseStrength: 100, // %
    // Стиль интерфейса и шрифт всего приложения.
    uiStyle: 'spotify', // spotify | yandex | aurora
    uiFont: { kind: 'style', family: '' }, // style | system | google | local | file
    // Фон главного окна.
    mainBg: { mode: 'default', color: '#2b2140', dim: 30, blur: 0 }, // default | color | image | cover | pulse
    // Полноэкранный режим с обложкой и текстом.
    fs: {
      bg: 'cover', // cover | color | image | pulse
      color: '#17151f',
      pulseColor: 'auto',
      blur: 70,
      dim: 45,
      motion: true,
      font: { kind: 'system', family: '' },
      size: 40,
      weight: 800,
      align: 'left',
      textColor: 'white', // white | cover
      blurLines: true,
      showCover: true,
      autoFullscreen: false,
      hideIdle: true,
      lyrics: true,
      video: true,
      videoOpacity: 55, // % — видео полупрозрачное, сквозь него виден фон (например, пульсация)
    },
    // Главная страница.
    home: { wave: 'auto', greeting: true, cards: 'm', sections: null },
    // Бета-функции.
    floatLyrics: { enabled: false, background: false, size: 'm', side: 'right', monitor: 'auto' },
    rpcDiscord: { on: false, lyrics: true, clientId: '' },
    renameEnabled: false,
    renames: {},
    karaokeVocal: 20, // % вокала в минусовке; инструментал всегда 100%
    // Другие платформы: автоподмена недоступных (SoundCloud / Spotify / YouTube), полный звук Spotify.
    replace: { source: 'off', auto: true, missing: true, spotifyFull: true },
    replacements: {},
    // Тексты песен: external — только LRCLIB / NetEase, fallback — Яндекс запасной, yandex — сначала Яндекс.
    lyricsSource: 'external',
    // Гостевой режим «У меня нет Яндекса» (guest.js): on — запускаться без аккаунта, catalog — каталог Яндекса, chart — страна хит-парада.
    guest: { on: false, catalog: true, chart: '' },
    // Офлайн: качество сохранённых копий (low | compact | high | lossless) и играть ли их при наличии сети.
    offlineQuality: 'compact',
    offlinePrefer: true,
    // Анимации интерфейса (motion.js): off | calm | bouncy.
    motion: 'bouncy',
    // Интро при запуске (intro.js): ночное небо, звезда и цветок ReMusic.
    intro: true,
    introSound: true,
  };
  const clone = (v) => {
    if (Array.isArray(v)) return v.map(clone);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]));
    return v;
  };
  const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const parsedSettings = new Map();
  V.settings = {
    get(key) {
      try {
        const raw = localStorage.getItem(`yrm.${key}`);
        if (raw === null) return clone(DEFAULTS[key]);
        let cached = parsedSettings.get(key);
        if (!cached || cached.raw !== raw) {
          cached = { raw, value: JSON.parse(raw) };
          parsedSettings.set(key, cached);
        }
        const v = clone(cached.value);
        // Новые поля в объектных настройках получают значения по умолчанию.
        return isPlain(DEFAULTS[key]) && isPlain(v) ? { ...clone(DEFAULTS[key]), ...v } : v;
      } catch {
        return clone(DEFAULTS[key]);
      }
    },
    /** Частичное обновление объектной настройки. */
    patch(key, partial) {
      const cur = this.get(key);
      const next = { ...(isPlain(cur) ? cur : {}), ...partial };
      this.set(key, next);
      return next;
    },
    has(key) {
      try {
        return localStorage.getItem(`yrm.${key}`) !== null;
      } catch {
        return false;
      }
    },
    defaults: (key) => clone(DEFAULTS[key]),
    set(key, value) {
      try {
        localStorage.setItem(`yrm.${key}`, JSON.stringify(value));
      } catch {
        /* ignore */
      }
      V.bus.emit('settings', { key, value });
    },
  };

  // ---------- Медиатека пользователя ----------
  const albumIdOf = (t) => (t && Array.isArray(t.albums) && t.albums[0] ? String(t.albums[0].id) : '');
  const keyOf = (t) => {
    const a = albumIdOf(t);
    return a ? `${t.id}:${a}` : String(t.id);
  };
  const playlistKey = (p) => `${(p.owner && p.owner.uid) || p.uid}:${p.kind}`;

  const Library = {
    account: null,
    liked: new Set(),
    disliked: new Set(),
    likedAlbums: new Set(),
    likedArtists: new Set(),
    likedPlaylists: new Set(),
    likedRaw: null,
    likedTracks: null, // полные объекты, в порядке лайков
    likedLoading: null,
    playlists: [],

    async init(account) {
      this.account = account;
      if (account && account.guest && V.guest) {
        V.guest.initLibrary();
        return;
      }
      const [likes, dislikes] = await Promise.allSettled([V.call('likedTracks'), V.call('dislikedTracks')]);
      if (likes.status === 'fulfilled') {
        this.likedRaw = likes.value;
        this.liked = new Set(likes.value.map((t) => String(t.id)));
      }
      if (dislikes.status === 'fulfilled') this.disliked = new Set(dislikes.value.map((t) => String(t.id)));
      V.bus.emit('likes');
      this.refreshPlaylists();
      V.call('likedAlbums').then((l) => { this.likedAlbums = new Set(l.map((a) => String(a.id))); }).catch(() => {});
      V.call('likedArtists').then((l) => { this.likedArtists = new Set(l.map((a) => String(a.id))); }).catch(() => {});
      V.call('likedPlaylists').then((l) => { this.likedPlaylists = new Set(l.map(playlistKey)); }).catch(() => {});
    },

    async refreshPlaylists() {
      try {
        const list = await V.call('userPlaylists');
        this.playlists = Array.isArray(list) ? list : [];
      } catch {
        this.playlists = this.playlists || [];
      }
      V.bus.emit('playlists');
      return this.playlists;
    },

    isLiked: (t) => !!t && Library.liked.has(String(t.id)),
    isDisliked: (t) => !!t && Library.disliked.has(String(t.id)),
    keyOf,
    albumIdOf,
    playlistKey,

    /** Загружает полные треки «Мне нравится» порциями; onChunk получает новые треки. */
    async loadLikedTracks(onChunk) {
      if (this.likedTracks && !this.likedLoading) {
        onChunk(this.likedTracks.slice());
        return this.likedTracks;
      }
      if (this.likedLoading) {
        await this.likedLoading;
        onChunk(this.likedTracks.slice());
        return this.likedTracks;
      }
      this.likedLoading = (async () => {
        if (!this.likedRaw) {
          this.likedRaw = await V.call('likedTracks');
          this.liked = new Set(this.likedRaw.map((t) => String(t.id)));
        }
        const keys = this.likedRaw.map((t) => (t.albumId ? `${t.id}:${t.albumId}` : String(t.id)));
        const loaded = [];
        for (let i = 0; i < keys.length; i += 200) {
          const chunkKeys = keys.slice(i, i + 200);
          const got = await V.call('tracks', chunkKeys);
          const byId = new Map(got.map((t) => [String(t.id), t]));
          const ordered = chunkKeys.map((k) => byId.get(k.split(':')[0])).filter(Boolean);
          loaded.push(...ordered);
          onChunk(ordered);
        }
        this.likedTracks = loaded;
        return loaded;
      })();
      try {
        return await this.likedLoading;
      } finally {
        this.likedLoading = null;
      }
    },

    async recentLiked(n = 10) {
      if (this.likedTracks) return this.likedTracks.slice(0, n);
      if (!this.likedRaw) this.likedRaw = await V.call('likedTracks');
      const keys = this.likedRaw.slice(0, n).map((t) => (t.albumId ? `${t.id}:${t.albumId}` : String(t.id)));
      if (!keys.length) return [];
      const got = await V.call('tracks', keys);
      const byId = new Map(got.map((t) => [String(t.id), t]));
      return keys.map((k) => byId.get(k.split(':')[0])).filter(Boolean);
    },

    async toggleLike(t) {
      if (!t) return;
      if (this.account && this.account.guest && V.guest) {
        V.guest.toggleLike(t);
        return;
      }
      if (t.external) {
        V.ui.toast('Это трек с другой платформы — его нельзя добавить в «Мне нравится» Яндекс Музыки', 'info');
        return;
      }
      const id = String(t.id);
      const was = this.liked.has(id);
      if (was) this.liked.delete(id);
      else {
        this.liked.add(id);
        this.disliked.delete(id);
      }
      V.bus.emit('likes', { trackId: id });
      try {
        await V.call(was ? 'unlikeTracks' : 'likeTracks', [keyOf(t)]);
        if (this.likedRaw) {
          if (was) this.likedRaw = this.likedRaw.filter((x) => String(x.id) !== id);
          else this.likedRaw.unshift({ id, albumId: albumIdOf(t), timestamp: new Date().toISOString() });
        }
        if (this.likedTracks) {
          if (was) this.likedTracks = this.likedTracks.filter((x) => String(x.id) !== id);
          else this.likedTracks.unshift(t);
        }
        V.ui.toast(was ? 'Удалено из «Мне нравится»' : 'Добавлено в «Мне нравится»');
      } catch (e) {
        if (was) this.liked.add(id);
        else this.liked.delete(id);
        V.bus.emit('likes', { trackId: id });
        V.ui.toast(e.message, 'error');
      }
    },

    async dislike(t) {
      if (!t) return;
      if (t.external || (this.account && this.account.guest)) {
        if (V.player && V.player.isCurrent(t)) V.player.next();
        return;
      }
      const id = String(t.id);
      const was = this.disliked.has(id);
      try {
        await V.call(was ? 'undislikeTracks' : 'dislikeTracks', [keyOf(t)]);
        if (was) this.disliked.delete(id);
        else {
          this.disliked.add(id);
          if (this.liked.delete(id)) {
            if (this.likedTracks) this.likedTracks = this.likedTracks.filter((x) => String(x.id) !== id);
            if (this.likedRaw) this.likedRaw = this.likedRaw.filter((x) => String(x.id) !== id);
          }
        }
        V.bus.emit('likes', { trackId: id });
        V.ui.toast(was ? 'Трек снова будет рекомендоваться' : 'Больше не будем рекомендовать этот трек');
        if (!was && V.player && V.player.isCurrent(t)) V.player.next();
      } catch (e) {
        V.ui.toast(e.message, 'error');
      }
    },

    async toggleSimple(kind, id, payload) {
      const sets = { album: 'likedAlbums', artist: 'likedArtists', playlist: 'likedPlaylists' };
      const methods = {
        album: ['likeAlbum', 'unlikeAlbum'],
        artist: ['likeArtist', 'unlikeArtist'],
        playlist: ['likePlaylist', 'unlikePlaylist'],
      };
      const set = this[sets[kind]];
      const key = String(id);
      const was = set.has(key);
      try {
        await V.call(methods[kind][was ? 1 : 0], payload || key);
        if (was) set.delete(key);
        else set.add(key);
        V.bus.emit('likes', { kind, id: key });
        V.ui.toast(was ? 'Удалено из коллекции' : 'Добавлено в коллекцию');
      } catch (e) {
        V.ui.toast(e.message, 'error');
      }
      return !was;
    },
  };

  V.lib = Library;
})();
