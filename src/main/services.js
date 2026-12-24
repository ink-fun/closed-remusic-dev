'use strict';

/*
 * Другие сервисы как основные: медиатека Spotify, SoundCloud и Apple Music в ReMusic.
 * Вход — в окне самого сервиса (пароль видит только сервис), сессия хранится в отдельном разделе:
 *   Spotify      persist:spotify     (тот же, что для полных треков)  признак входа — cookie sp_dc
 *   SoundCloud   persist:soundcloud  признак входа — cookie oauth_token (он же ключ API)
 *   Apple Music  persist:applemusic  признак входа — cookie media-user-token
 * Ключи доступа берутся так же, как их берёт сам сайт:
 *   - Spotify: скрытое окно open.spotify.com, перехват заголовка Authorization его запросов;
 *   - SoundCloud: cookie oauth_token + client_id (sources.scClientId);
 *   - Apple Music: developer token из скрипта music.apple.com + cookie media-user-token.
 * Запросы идут через session.fetch этого раздела (прокси и DNS — как у приложения).
 * Треки отдаются в общем формате источников: { source, id, title, artist, artists, duration, cover, url }.
 * VK Музыка и Звук не поддерживаются.
 */

const { BrowserWindow, session } = require('electron');
const i18n = require('./i18n');

const SVC = {
  spotify: { partition: 'persist:spotify', cookie: 'sp_dc', cookieUrl: 'https://open.spotify.com', login: 'https://accounts.spotify.com/ru/login?continue=https%3A%2F%2Fopen.spotify.com%2F', name: 'Spotify' },
  soundcloud: { partition: 'persist:soundcloud', cookie: 'oauth_token', cookieUrl: 'https://soundcloud.com', login: 'https://soundcloud.com/signin', name: 'SoundCloud' },
  applemusic: { partition: 'persist:applemusic', cookie: 'media-user-token', cookieUrl: 'https://music.apple.com', login: 'https://music.apple.com/login', name: 'Apple Music' },
};

function chromeUA() {
  const os = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
  const major = String(process.versions.chrome || '140').split('.')[0];
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

class ServiceError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code || 'service-error';
  }
}

// ---------- Общий формат треков ----------

function spItem(t) {
  if (!t || !t.id) return null;
  const al = t.album || {};
  const img = (al.images || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  const artists = (t.artists || []).map((a) => String(a.name || '')).filter(Boolean);
  return {
    source: 'spotify', id: String(t.id), title: String(t.name || ''), artist: artists.join(', '), artists,
    album: String(al.name || ''), duration: Number(t.duration_ms) || 0, cover: img ? String(img.url) : '',
    url: `https://open.spotify.com/track/${t.id}`, isrc: String((t.external_ids && t.external_ids.isrc) || ''),
  };
}
function scItem(t) {
  if (!t || !t.id || !t.title) return null;
  const pm = t.publisher_metadata || {};
  const user = t.user || {};
  return {
    source: 'soundcloud', id: String(t.id), title: String(t.title || ''), artist: String(pm.artist || user.username || ''),
    uploader: String(user.username || ''), duration: Number(t.full_duration || t.duration) || 0,
    cover: String(t.artwork_url || user.avatar_url || '').replace(/-(large|t\d+x\d+)\./, '-t500x500.'),
    url: String(t.permalink_url || ''), preview: t.policy === 'SNIP',
  };
}
function amItem(x) {
  const a = (x && x.attributes) || {};
  if (!a.name) return null;
  const art = a.artwork && a.artwork.url ? String(a.artwork.url).replace('{w}', '400').replace('{h}', '400') : '';
  return {
    source: 'applemusic', id: String(x.id), title: String(a.name), artist: String(a.artistName || ''), artists: [String(a.artistName || '')],
    album: String(a.albumName || ''), duration: Number(a.durationInMillis) || 0, cover: art, url: a.url || '',
    isrc: String(a.isrc || ''),
  };
}

function createServices({ getMain, log, sources }) {
  const tokens = {}; // spotify: { bearer, at }, applemusic: { dev, at }
  const ses = (name) => session.fromPartition(SVC[name].partition);

  async function cookie(name) {
    const s = SVC[name];
    const list = await ses(name).cookies.get({ url: s.cookieUrl, name: s.cookie }).catch(() => []);
    const any = list.length ? list : await ses(name).cookies.get({ name: s.cookie }).catch(() => []);
    return any[0] ? String(any[0].value) : '';
  }

  async function status() {
    const out = {};
    for (const name of Object.keys(SVC)) out[name] = { connected: !!(await cookie(name)), name: SVC[name].name };
    return out;
  }

  /** Окно входа сервиса; закрывается само, когда появилась cookie входа. */
  function connect(name) {
    const s = SVC[name];
    if (!s) throw new ServiceError('Неизвестный сервис', 'bad-args');
    return new Promise((resolve) => {
      const win = new BrowserWindow({
        width: 520, height: 760, parent: getMain() || undefined, autoHideMenuBar: true,
        title: i18n.t(`Вход в ${s.name}`),
        webPreferences: { partition: s.partition, contextIsolation: true, sandbox: true, nodeIntegration: false },
      });
      if (typeof win.removeMenu === 'function') win.removeMenu();
      win.webContents.setUserAgent(chromeUA());
      win.webContents.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { parent: win, autoHideMenuBar: true, webPreferences: { partition: s.partition, contextIsolation: true, sandbox: true } } }));
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearInterval(timer);
        if (!win.isDestroyed()) win.close();
        delete tokens[name];
        log && log.info(`services: ${name} connect ${ok ? 'ok' : 'closed'}`);
        resolve({ connected: ok });
      };
      const timer = setInterval(async () => {
        if (await cookie(name)) finish(true);
      }, 1200);
      win.on('closed', () => {
        cookie(name).then((c) => finish(!!c));
      });
      win.loadURL(s.login).catch(() => {});
    });
  }

  async function disconnect(name) {
    const s = SVC[name];
    if (!s) return status();
    if (name !== 'spotify') await ses(name).clearStorageData().catch(() => {});
    else await ses(name).cookies.remove(s.cookieUrl, s.cookie).catch(() => {});
    delete tokens[name];
    return status();
  }

  // ---------- Ключи ----------

  /** Spotify: ключ веб-плеера — перехватываем Authorization из запросов open.spotify.com в скрытом окне. */
  function spotifyBearer(force) {
    const t = tokens.spotify;
    if (!force && t && Date.now() - t.at < 40 * 60000) return Promise.resolve(t.bearer);
    if (tokens.spotifyPending) return tokens.spotifyPending;
    tokens.spotifyPending = new Promise((resolve, reject) => {
      const s = ses('spotify');
      const win = new BrowserWindow({ show: false, webPreferences: { partition: SVC.spotify.partition, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
      win.webContents.setUserAgent(chromeUA());
      win.webContents.setAudioMuted(true);
      let finished = false;
      const end = (err, bearer) => {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        s.webRequest.onBeforeSendHeaders(null);
        if (!win.isDestroyed()) win.destroy();
        tokens.spotifyPending = null;
        if (err) reject(err);
        else {
          tokens.spotify = { bearer, at: Date.now() };
          resolve(bearer);
        }
      };
      s.webRequest.onBeforeSendHeaders({ urls: ['https://*.spotify.com/*'] }, (d, cb) => {
        const auth = d.requestHeaders.authorization || d.requestHeaders.Authorization || '';
        if (/^Bearer\s+\S{40,}/.test(auth)) end(null, auth.replace(/^Bearer\s+/, ''));
        cb({ requestHeaders: d.requestHeaders });
      });
      const timeout = setTimeout(() => end(new ServiceError('Spotify не отдал ключ доступа — войдите в аккаунт заново', 'sp-no-token')), 30000);
      win.loadURL('https://open.spotify.com/collection/tracks').catch(() => {});
    });
    return tokens.spotifyPending;
  }

  /** Apple Music: developer token — из скрипта сайта (как его берёт сам веб-плеер). */
  async function appleDevToken(force) {
    const t = tokens.applemusic;
    if (!force && t && Date.now() - t.at < 6 * 3600000) return t.dev;
    const s = ses('applemusic');
    const html = await (await s.fetch('https://music.apple.com/us/browse', { headers: { 'User-Agent': chromeUA() } })).text();
    const src = (html.match(/<script[^>]+src="(\/assets\/index[^"]+\.js)"/) || [])[1];
    if (!src) throw new ServiceError('Apple Music изменил сайт — не нашёл скрипт веб-плеера', 'am-no-script');
    const js = await (await s.fetch(`https://music.apple.com${src}`, { headers: { 'User-Agent': chromeUA() } })).text();
    const dev = (js.match(/eyJh[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/) || [])[0];
    if (!dev) throw new ServiceError('Не нашёл ключ Apple Music в скрипте сайта', 'am-no-token');
    tokens.applemusic = { dev, at: Date.now() };
    return dev;
  }

  // ---------- Запросы ----------

  async function getJson(name, url, headers, retry = true) {
    const res = await ses(name).fetch(url, { headers: { Accept: 'application/json', 'User-Agent': chromeUA(), ...headers } });
    if ((res.status === 401 || res.status === 403) && retry) return null;
    if (!res.ok) throw new ServiceError(`${SVC[name].name} ответил ${res.status}`, `http-${res.status}`);
    return res.json();
  }

  async function sp(path) {
    let bearer = await spotifyBearer(false);
    let j = await getJson('spotify', `https://api.spotify.com/v1${path}`, { Authorization: `Bearer ${bearer}` });
    if (j === null) {
      bearer = await spotifyBearer(true);
      j = await getJson('spotify', `https://api.spotify.com/v1${path}`, { Authorization: `Bearer ${bearer}` }, false);
    }
    return j;
  }

  async function sc(path, params = {}) {
    const oauth = await cookie('soundcloud');
    if (!oauth) throw new ServiceError('Войдите в SoundCloud', 'not-connected');
    const clientId = await sources.scClientId();
    const url = new URL(/^https:/.test(path) ? path : `https://api-v2.soundcloud.com${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    url.searchParams.set('client_id', clientId);
    const j = await getJson('soundcloud', url.toString(), { Authorization: `OAuth ${oauth}` }, false);
    return j;
  }

  async function am(path) {
    const user = await cookie('applemusic');
    if (!user) throw new ServiceError('Войдите в Apple Music', 'not-connected');
    const headers = (dev) => ({ Authorization: `Bearer ${dev}`, 'media-user-token': user, Origin: 'https://music.apple.com', Referer: 'https://music.apple.com/' });
    let j = await getJson('applemusic', `https://amp-api.music.apple.com${path}`, headers(await appleDevToken(false)));
    if (j === null) j = await getJson('applemusic', `https://amp-api.music.apple.com${path}`, headers(await appleDevToken(true)), false);
    return j;
  }

  // ---------- Медиатека ----------

  async function scMe() {
    if (tokens.scMe) return tokens.scMe;
    tokens.scMe = await sc('/me');
    return tokens.scMe;
  }

  async function scFillTracks(list) {
    const full = list.filter((t) => t && t.title);
    const missing = list.filter((t) => t && !t.title).map((t) => t.id);
    for (let i = 0; i < missing.length; i += 50) {
      const more = await sc('/tracks', { ids: missing.slice(i, i + 50).join(',') }).catch(() => []);
      full.push(...(Array.isArray(more) ? more : []));
    }
    const order = new Map(list.map((t, i) => [String(t && t.id), i]));
    return full.sort((a, b) => (order.get(String(a.id)) || 0) - (order.get(String(b.id)) || 0));
  }

  /**
   * what: liked — любимые треки; playlists — список плейлистов; playlist — треки плейлиста (id);
   * feed — лента (SoundCloud: новые треки подписок).
   */
  async function library(name, what, id) {
    if (!SVC[name]) throw new ServiceError('Неизвестный сервис', 'bad-args');
    if (!(await cookie(name))) throw new ServiceError(`Войдите в ${SVC[name].name}`, 'not-connected');
    if (name === 'spotify') {
      if (what === 'liked') {
        const out = [];
        for (let off = 0; off < 3000; off += 50) {
          const r = await sp(`/me/tracks?limit=50&offset=${off}`);
          out.push(...((r && r.items) || []).map((x) => spItem(x.track)).filter(Boolean));
          if (!r || !r.next) break;
        }
        return out;
      }
      if (what === 'playlists') {
        const out = [];
        for (let off = 0; off < 500; off += 50) {
          const r = await sp(`/me/playlists?limit=50&offset=${off}`);
          for (const p of (r && r.items) || []) {
            if (!p) continue;
            out.push({ id: String(p.id), title: String(p.name || ''), cover: ((p.images || [])[0] || {}).url || '', count: (p.tracks && p.tracks.total) || 0, owner: (p.owner && p.owner.display_name) || '' });
          }
          if (!r || !r.next) break;
        }
        return out;
      }
      if (what === 'playlist') {
        const out = [];
        for (let off = 0; off < 3000; off += 100) {
          const r = await sp(`/playlists/${encodeURIComponent(id)}/tracks?limit=100&offset=${off}`);
          out.push(...((r && r.items) || []).map((x) => spItem(x && x.track)).filter(Boolean));
          if (!r || !r.next) break;
        }
        return out;
      }
    }
    if (name === 'soundcloud') {
      const me = await scMe();
      if (what === 'liked') {
        const out = [];
        let r = await sc(`/users/${me.id}/track_likes`, { limit: 200, linked_partitioning: 1 });
        for (let page = 0; r && page < 15; page++) {
          out.push(...((r.collection || []).map((x) => scItem(x && x.track)).filter(Boolean)));
          if (!r.next_href) break;
          r = await sc(r.next_href);
        }
        return out;
      }
      if (what === 'playlists') {
        const [own, liked] = await Promise.all([
          sc(`/users/${me.id}/playlists_without_albums`, { limit: 100 }).catch(() => null),
          sc(`/users/${me.id}/playlist_likes`, { limit: 100 }).catch(() => null),
        ]);
        const list = [...((own && own.collection) || []), ...(((liked && liked.collection) || []).map((x) => x && x.playlist))].filter(Boolean);
        const seen = new Set();
        return list.filter((p) => !seen.has(p.id) && seen.add(p.id)).map((p) => ({
          id: String(p.id), title: String(p.title || ''), cover: String(p.artwork_url || '').replace(/-(large|t\d+x\d+)\./, '-t500x500.'),
          count: p.track_count || 0, owner: (p.user && p.user.username) || '',
        }));
      }
      if (what === 'playlist') {
        const p = await sc(`/playlists/${encodeURIComponent(id)}`, { representation: 'full' });
        return (await scFillTracks((p && p.tracks) || [])).map(scItem).filter(Boolean);
      }
      if (what === 'feed') {
        const r = await sc('/stream', { limit: 80 });
        const seen = new Set();
        return ((r && r.collection) || []).map((x) => x && x.track).filter((t) => t && !seen.has(t.id) && seen.add(t.id)).map(scItem).filter(Boolean);
      }
    }
    if (name === 'applemusic') {
      if (what === 'liked') {
        const out = [];
        for (let off = 0; off < 5000; off += 100) {
          const r = await am(`/v1/me/library/songs?limit=100&offset=${off}`);
          out.push(...((r && r.data) || []).map(amItem).filter(Boolean));
          if (!r || !r.next) break;
        }
        return out;
      }
      if (what === 'playlists') {
        const r = await am('/v1/me/library/playlists?limit=100');
        return ((r && r.data) || []).map((p) => {
          const a = p.attributes || {};
          return { id: String(p.id), title: String(a.name || ''), cover: a.artwork && a.artwork.url ? String(a.artwork.url).replace('{w}', '300').replace('{h}', '300') : '', count: 0, owner: '' };
        });
      }
      if (what === 'playlist') {
        const out = [];
        for (let off = 0; off < 3000; off += 100) {
          const r = await am(`/v1/me/library/playlists/${encodeURIComponent(id)}/tracks?limit=100&offset=${off}`);
          out.push(...((r && r.data) || []).map(amItem).filter(Boolean));
          if (!r || !r.next) break;
        }
        return out;
      }
    }
    throw new ServiceError('Этот раздел у сервиса недоступен', 'bad-args');
  }

  return { status, connect, disconnect, library, SVC };
}

module.exports = { createServices };
