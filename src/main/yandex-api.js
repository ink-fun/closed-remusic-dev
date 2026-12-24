'use strict';

/**
 * Клиент неофициального API Яндекс Музыки (api.music.yandex.net).
 * Работает и в Electron (через net.fetch), и в чистом Node.js (global fetch).
 */

const crypto = require('crypto');
const { rawNetError, explainNetError, hostOf } = require('./net-errors');

const CLIENT_ID = '23cabbbdc6cd418abb4b39c32c41195d';
const CLIENT_SECRET = '53bc75238f0c4d08a118e51fe9203300';
const SIGN_SALT = 'XGRlBW9FXlekgbPrRHuSiA';
const LYRICS_SIGN_KEY = 'p93jhgh689SBReK6ghtw62';
const FILE_INFO_SIGN_KEY = 'kzqU4XhfCaY6B6JTHODeq5';
const MUSIC_CLIENT_HEADER = 'YandexMusicAndroid/24023621';

/*
 * Запасные адреса. API Музыки отвечает под тремя именами (один и тот же сервер) — это
 * помогает, если фильтр блокирует только одно имя. Токены выдают oauth.yandex.ru и
 * oauth.yandex.com (тоже один сервер) и «мобильный» вход Яндекса на других IP-адресах.
 */
const API_BASES = ['https://api.music.yandex.net', 'https://api.music.yandex.ru', 'https://api.music.yandex.com'];
const OAUTH_BASES = ['https://oauth.yandex.ru', 'https://oauth.yandex.com', 'https://oauth.mobile.yandex.net/1'];
const AUTHORIZE_BASES = ['https://oauth.yandex.ru', 'https://oauth.yandex.com'];
const OAUTH_TIMEOUT_MS = 8000;

class ApiError extends Error {
  constructor(message, { status = 0, code = '', details = null, hint = '', host = '', netCode = '', netKind = '' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.hint = hint;
    this.host = host;
    this.netCode = netCode;
    this.netKind = netKind;
  }
}

/** Сетевая ошибка (не ответ сервера): пробуем тот же запрос на запасном адресе. */
const isNetFailure = (e, withTimeout) => e instanceof ApiError && (e.code === 'network' || (withTimeout && e.code === 'timeout'));
const uniqBases = (list) => [...new Set(list.filter(Boolean).map((s) => String(s).trim().replace(/\/+$/, '')))];

function humanizeError(status, code, message) {
  const c = String(code || '').toLowerCase();
  const m = String(message || '').toLowerCase();
  if (status === 451 || c.includes('legal')) return 'Яндекс Музыка недоступна из вашего региона (HTTP 451).';
  if (m === 'no-rights' || c === 'no-rights') return 'Нет прав на прослушивание: трек недоступен в регионе или нужна подписка Плюс.';
  if (status === 401 || c === 'session-expired' || c === 'unauthorized' || m.includes('unauthorized')) return 'Сессия истекла — войдите заново.';
  if (status === 404 || c === 'not-found') return 'Не найдено.';
  if (status === 429) return 'Слишком много запросов. Попробуйте чуть позже.';
  if (status >= 500) return 'Сервер Яндекс Музыки временно недоступен.';
  return message || code || `Ошибка HTTP ${status}`;
}

function xmlTag(xml, name) {
  const m = String(xml).match(new RegExp(`<${name}>([^<]*)</${name}>`));
  return m ? m[1].replace(/&amp;/g, '&').trim() : '';
}

/** Прямая ссылка на аудио из XML download-info (алгоритм официальных клиентов). */
function buildDirectLink(xml) {
  const host = xmlTag(xml, 'host');
  const path = xmlTag(xml, 'path');
  const ts = xmlTag(xml, 'ts');
  const s = xmlTag(xml, 's');
  if (!host || !path) throw new ApiError('Некорректный ответ сервера (download-info).', { code: 'bad-download-info' });
  const sign = crypto.createHash('md5').update(SIGN_SALT + path.slice(1) + s, 'utf8').digest('hex');
  return `https://${host}/get-mp3/${sign}/${ts}${path}`;
}

const trackIdOnly = (id) => String(id).split(':')[0];
const list = (v) => (Array.isArray(v) ? v : [v]).filter((x) => x !== undefined && x !== null).map(String);

class YandexMusicApi {
  constructor(opts = {}) {
    this.fetchImpl = opts.fetch || ((url, init) => globalThis.fetch(url, init));
    // Язык ответов (Accept-Language): ru | en | uk — меняется вместе с языком интерфейса.
    this.lang = opts.lang || 'ru';
    const extraApi = opts.apiFallbacks || [];
    const extraOauth = opts.oauthFallbacks || [];
    this.apiBases = uniqBases(opts.apiBase ? [opts.apiBase, ...extraApi] : [...API_BASES, ...extraApi]);
    this.oauthBases = uniqBases(opts.oauthBase ? [opts.oauthBase, ...extraOauth] : [...OAUTH_BASES, ...extraOauth]);
    this.authorizeBases = uniqBases(opts.oauthBase ? [opts.oauthBase, ...extraOauth] : AUTHORIZE_BASES);
    this.apiBase = this.apiBases[0];
    this.oauthBase = this.oauthBases[0];
    this.authorizeBase = this.authorizeBases[0];
    this.onFallback = opts.onFallback || null;
    this.loginInfoUrl = opts.loginInfoUrl || 'https://login.yandex.ru/info';
    this.userAgent = opts.userAgent || 'YandexReMusic/1.0';
    this.timeoutMs = opts.timeoutMs || 20000;
    this.token = null;
    this.uid = null;
  }

  setToken(token) {
    this.token = token || null;
    if (!token) this.uid = null;
  }

  authorizeUrl(base = this.authorizeBase) {
    return `${base}/authorize?response_type=token&client_id=${CLIENT_ID}`;
  }

  /** Адреса страницы входа: сначала тот, что сработал последним. */
  authorizeUrls() {
    return this._order(this.authorizeBases, this.authorizeBase).map((b) => this.authorizeUrl(b));
  }

  /** Страница входа открылась с этого адреса — в следующий раз начинаем с него. */
  rememberAuthorizeUrl(url) {
    const base = this.authorizeBases.find((b) => String(url).startsWith(`${b}/`));
    if (base && base !== this.authorizeBase) {
      this._switched('authorize', this.authorizeBase, base);
      this.authorizeBase = base;
    }
  }

  _order(bases, current) {
    return [current, ...bases.filter((b) => b !== current)];
  }

  _switched(kind, from, to, err) {
    if (this.onFallback) {
      try {
        this.onFallback({ kind, from, to, reason: (err && (err.netCode || err.code)) || '' });
      } catch {
        /* журнал не должен ломать запрос */
      }
    }
  }

  _headers(withAuth) {
    const h = {
      'X-Yandex-Music-Client': MUSIC_CLIENT_HEADER,
      'Accept-Language': this.lang || 'ru',
      'User-Agent': this.userAgent,
    };
    if (withAuth && this.token) h.Authorization = `OAuth ${this.token}`;
    return h;
  }

  async _send(url, init, timeoutMs = this.timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(url, { ...init, signal: ctrl.signal });
      const text = await res.text();
      return { res, text };
    } catch (e) {
      if (e instanceof ApiError) throw e;
      const host = hostOf(url);
      if (e && e.name === 'AbortError') {
        throw new ApiError(`Сервер ${host} не ответил за ${Math.round(timeoutMs / 1000)} с.`, {
          code: 'timeout',
          host,
          netKind: 'timeout',
          hint: 'Соединение слишком медленное или адрес блокируется. Проверьте интернет; если не поможет — включите VPN или укажите прокси.',
        });
      }
      const raw = rawNetError(e);
      const x = explainNetError(raw);
      throw new ApiError(`Нет соединения с ${host}: ${x.what}${x.code ? ` (${x.code})` : ''}.`, {
        code: 'network',
        details: raw,
        host,
        netCode: x.code,
        netKind: x.kind,
        hint: x.hint,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Запрос к API Музыки с переходом на запасное имя сервера при сетевой ошибке
   * (DNS, сброс соединения). Тайм-ауты не повторяем: у всех имён один и тот же сервер.
   */
  async _sendApi(rel, init) {
    let first = null;
    for (const base of this._order(this.apiBases, this.apiBase)) {
      try {
        const r = await this._send(base + rel, init);
        if (base !== this.apiBase) {
          this._switched('api', this.apiBase, base, first);
          this.apiBase = base;
        }
        return r;
      } catch (e) {
        if (!isNetFailure(e, false)) throw e;
        if (!first) first = e;
      }
    }
    throw this._allFailed(first, this.apiBases.length);
  }

  /** Все адреса перепробованы: добавляем это к тексту первой (самой показательной) ошибки. */
  _allFailed(err, count) {
    if (err && count > 1 && !err.allTried) {
      err.allTried = true;
      err.message = `${err.message} Запасные адреса тоже не отвечают.`;
    }
    return err;
  }

  async request(method, pathOrUrl, { params, form, json, raw = false, auth = true } = {}) {
    const absolute = /^https?:\/\//i.test(pathOrUrl);
    let url = String(pathOrUrl);
    if (params) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== '') qs.append(k, String(v));
      }
      const s = qs.toString();
      if (s) url += (url.includes('?') ? '&' : '?') + s;
    }
    const headers = this._headers(auth);
    const init = { method, headers };
    if (form) {
      const body = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) if (v !== undefined && v !== null) body.append(k, String(v));
      init.body = body.toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (json !== undefined) {
      init.body = JSON.stringify(json);
      headers['Content-Type'] = 'application/json';
    }

    const { res, text } = absolute ? await this._send(url, init) : await this._sendApi(url, init);
    if (raw) {
      if (!res.ok) throw new ApiError(humanizeError(res.status), { status: res.status, code: res.status === 451 ? 'region-blocked' : 'http' });
      return text;
    }
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    if (!res.ok || (data && data.error)) {
      let code = '';
      let message = '';
      const e = data && (data.error || data.result);
      if (e && typeof e === 'object') {
        code = e.name || '';
        message = e.message || '';
      } else if (typeof e === 'string') {
        code = e;
        message = (data && data.error_description) || '';
      }
      throw new ApiError(humanizeError(res.status, code, message), {
        status: res.status,
        code: res.status === 451 ? 'region-blocked' : message === 'no-rights' ? 'no-rights' : code,
        details: data,
      });
    }
    if (data && typeof data === 'object' && 'result' in data) return data.result;
    return data;
  }

  get(path, params) { return this.request('GET', path, { params }); }
  postForm(path, form, params) { return this.request('POST', path, { form: form || {}, params }); }
  postJson(path, json, params) { return this.request('POST', path, { json, params }); }

  _requireUid() {
    if (!this.uid) throw new ApiError('Сначала войдите в аккаунт.', { status: 401, code: 'no-uid' });
    return this.uid;
  }

  // ---------- Авторизация ----------

  /**
   * POST на сервер OAuth. Если сервер недоступен или вместо JSON пришла чужая страница
   * (заглушка провайдера, блокировщик), пробуем следующий адрес из списка.
   */
  async _oauthPost(path, form) {
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': this.userAgent },
      body: new URLSearchParams(form).toString(),
    };
    let first = null;
    for (const base of this._order(this.oauthBases, this.oauthBase)) {
      let r;
      try {
        r = await this._send(`${base}${path}`, init, Math.min(this.timeoutMs, OAUTH_TIMEOUT_MS));
      } catch (e) {
        if (!isNetFailure(e, true)) throw e;
        if (!first) first = e;
        continue;
      }
      let data = null;
      try { data = JSON.parse(r.text); } catch { data = null; }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        if (!first) {
          first = new ApiError(`Сервер входа ${hostOf(base)} ответил не так, как ожидалось (HTTP ${r.res.status}).`, {
            status: r.res.status,
            code: 'oauth-bad-response',
            host: hostOf(base),
            hint: 'Вместо ответа Яндекса пришла посторонняя страница — так бывает при блокировке провайдером или сетевым фильтром. Поможет VPN или прокси.',
          });
        }
        continue;
      }
      if (base !== this.oauthBase) {
        this._switched('oauth', this.oauthBase, base, first);
        this.oauthBase = base;
      }
      return { res: r.res, data };
    }
    throw this._allFailed(first, this.oauthBases.length);
  }

  /** Шаг 1 входа по коду: получить код для ya.ru/device. */
  async deviceCode(deviceId, deviceName) {
    const form = { client_id: CLIENT_ID };
    if (deviceId) form.device_id = deviceId;
    if (deviceName) form.device_name = String(deviceName).slice(0, 100);
    const { res, data } = await this._oauthPost('/device/code', form);
    if (!res.ok || data.error || !data.device_code) {
      throw new ApiError(data.error_description || data.error || `Ошибка OAuth (HTTP ${res.status})`, { status: res.status, code: data.error || 'oauth' });
    }
    return data; // { device_code, user_code, verification_url, interval, expires_in }
  }

  /** Шаг 2 входа по коду: опрос, подтвердил ли пользователь вход. */
  async deviceToken(deviceCode) {
    const { res, data } = await this._oauthPost('/token', {
      grant_type: 'device_code',
      code: deviceCode,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    });
    if (data.access_token) return { status: 'ok', token: data.access_token, expiresIn: data.expires_in || null };
    if (data.error === 'authorization_pending') return { status: 'pending' };
    if (data.error === 'slow_down') return { status: 'slow_down' };
    return {
      status: 'error',
      code: data.error || 'oauth',
      message: data.error_description || data.error || `Ошибка OAuth (HTTP ${res.status})`,
    };
  }

  async accountStatus() {
    const r = await this.get('/account/status');
    this.uid = r && r.account && r.account.uid ? r.account.uid : null;
    return r;
  }

  /**
   * Данные профиля из Яндекс ID (login.yandex.ru). Этот сервис не ограничен по региону,
   * поэтому через него можно проверить токен, даже если API Музыки отвечает 451.
   * strict: true — бросать ошибку вместо null.
   */
  async loginInfo({ strict = false } = {}) {
    if (!this.token) return null;
    const { res, text } = await this._send(`${this.loginInfoUrl}?format=json`, {
      method: 'GET',
      headers: { Authorization: `OAuth ${this.token}`, 'User-Agent': this.userAgent },
    });
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    if (res.ok && data && typeof data === 'object') return data;
    if (!strict) return null;
    if (res.status === 401) throw new ApiError('Токен недействителен или устарел.', { status: 401, code: 'invalid-token', details: data });
    throw new ApiError(`Яндекс ID ответил ошибкой (HTTP ${res.status}).`, { status: res.status, code: 'login-info', details: data });
  }

  // ---------- Треки ----------

  async tracks(ids) {
    const all = list(ids);
    const out = [];
    for (let i = 0; i < all.length; i += 250) {
      const chunk = all.slice(i, i + 250);
      const r = await this.postForm('/tracks', { 'track-ids': chunk.join(','), 'with-positions': 'true' });
      if (Array.isArray(r)) out.push(...r);
    }
    return out;
  }

  similar(trackId) { return this.get(`/tracks/${encodeURIComponent(trackIdOnly(trackId))}/similar`); }

  /**
   * Ссылка на поток. quality: lossless | high | normal | compact | low.
   * Lossless — экспериментально (get-file-info), при неудаче используется обычный download-info.
   */
  async streamUrl(trackKey, quality = 'high') {
    if (quality === 'lossless') {
      try {
        return await this.fileInfoUrl(trackKey, 'lossless');
      } catch {
        /* используем классический способ ниже */
      }
    }
    const infos = await this.get(`/tracks/${encodeURIComponent(String(trackKey))}/download-info`);
    if (!Array.isArray(infos) || !infos.length) {
      throw new ApiError('Для трека нет доступных аудиопотоков.', { code: 'no-streams' });
    }
    const full = infos.filter((i) => !i.preview);
    const pool = full.length ? full : infos;
    const byBitrate = (a, b) => (b.bitrateInKbps || 0) - (a.bitrateInKbps || 0);
    const mp3 = pool.filter((i) => i.codec === 'mp3').sort(byBitrate);
    const aac = pool.filter((i) => /aac/i.test(i.codec || '')).sort(byBitrate);
    let pick = null;
    if (quality === 'normal') pick = mp3.find((i) => (i.bitrateInKbps || 0) <= 192) || null;
    if (quality === 'low') pick = aac[aac.length - 1] || mp3[mp3.length - 1] || null;
    // Компактно (офлайн): AAC до 128 кбит/с, иначе MP3 до 128.
    if (quality === 'compact') pick = aac.find((i) => (i.bitrateInKbps || 0) <= 128) || mp3.find((i) => (i.bitrateInKbps || 0) <= 128) || null;
    pick = pick || mp3[0] || aac[0] || pool.slice().sort(byBitrate)[0];
    const xml = await this.request('GET', pick.downloadInfoUrl, { raw: true });
    return {
      url: buildDirectLink(xml),
      codec: pick.codec,
      bitrate: pick.bitrateInKbps || null,
      preview: !!pick.preview,
      lossless: false,
    };
  }

  async fileInfoUrl(trackKey, quality = 'lossless') {
    const id = trackIdOnly(trackKey);
    const ts = Math.floor(Date.now() / 1000);
    const codecs = ['flac', 'aac', 'he-aac', 'mp3'];
    const transports = 'raw';
    const msg = `${ts}${id}${quality}${codecs.join('')}${transports}`;
    const sign = crypto.createHmac('sha256', FILE_INFO_SIGN_KEY).update(msg).digest('base64').slice(0, -1);
    const r = await this.get('/get-file-info', { ts, trackId: id, quality, codecs: codecs.join(','), transports, sign });
    const info = (r && (r.downloadInfo || r)) || {};
    const url = info.url || (Array.isArray(info.urls) && info.urls[0]);
    if (!url || info.key || (info.transport && info.transport !== 'raw')) {
      throw new ApiError('Lossless-поток недоступен.', { code: 'no-lossless' });
    }
    return {
      url,
      codec: info.codec || 'flac',
      bitrate: info.bitrate || null,
      preview: false,
      lossless: /flac/i.test(info.codec || ''),
    };
  }

  async lyrics(trackId, format = 'LRC') {
    const id = trackIdOnly(trackId);
    const ts = Math.floor(Date.now() / 1000);
    const sign = crypto.createHmac('sha256', LYRICS_SIGN_KEY).update(`${id}${ts}`).digest('base64');
    const info = await this.get(`/tracks/${encodeURIComponent(id)}/lyrics`, { format, timeStamp: ts, sign });
    if (!info || !info.downloadUrl) throw new ApiError('Текст песни недоступен.', { code: 'no-lyrics' });
    const text = await this.request('GET', info.downloadUrl, { raw: true });
    return {
      format,
      text,
      writers: info.writers || [],
      major: info.major ? info.major.prettyName || info.major.name || null : null,
    };
  }

  playAudio(p = {}) {
    const now = new Date().toISOString();
    return this.postForm('/play-audio', {
      'track-id': p.trackId,
      'from-cache': 'False',
      from: p.from || 'desktop_win-own_tracks-track-default',
      'play-id': p.playId || '',
      uid: this.uid,
      timestamp: now,
      'track-length-seconds': Math.round(p.trackLengthSeconds || 0),
      'total-played-seconds': Math.round(p.totalPlayedSeconds || 0),
      'end-position-seconds': Math.round(p.endPositionSeconds || 0),
      'album-id': p.albumId,
      'playlist-id': p.playlistId,
      'client-now': now,
    });
  }

  // ---------- Лайки ----------

  async likedTracks() {
    const uid = this._requireUid();
    const r = await this.get(`/users/${uid}/likes/tracks`, { 'if-modified-since-revision': 0 });
    return (r && r.library && r.library.tracks) || [];
  }

  async dislikedTracks() {
    const uid = this._requireUid();
    const r = await this.get(`/users/${uid}/dislikes/tracks`, { 'if_modified_since_revision': 0 });
    return (r && r.library && r.library.tracks) || [];
  }

  _likeAction(type, ids, remove) {
    const uid = this._requireUid();
    return this.postForm(`/users/${uid}/likes/${type}s/${remove ? 'remove' : 'add-multiple'}`, {
      [`${type}-ids`]: list(ids).join(','),
    });
  }

  likeTracks(ids) { return this._likeAction('track', ids, false); }
  unlikeTracks(ids) { return this._likeAction('track', ids, true); }
  likeAlbum(id) { return this._likeAction('album', id, false); }
  unlikeAlbum(id) { return this._likeAction('album', id, true); }
  likeArtist(id) { return this._likeAction('artist', id, false); }
  unlikeArtist(id) { return this._likeAction('artist', id, true); }
  likePlaylist(ownerKind) { return this._likeAction('playlist', ownerKind, false); }
  unlikePlaylist(ownerKind) { return this._likeAction('playlist', ownerKind, true); }

  dislikeTracks(ids) {
    const uid = this._requireUid();
    return this.postForm(`/users/${uid}/dislikes/tracks/add-multiple`, { 'track-ids': list(ids).join(',') });
  }

  undislikeTracks(ids) {
    const uid = this._requireUid();
    return this.postForm(`/users/${uid}/dislikes/tracks/remove`, { 'track-ids': list(ids).join(',') });
  }

  async likedAlbums() {
    const uid = this._requireUid();
    const r = await this.get(`/users/${uid}/likes/albums`, { rich: 'true' });
    return (Array.isArray(r) ? r : []).map((x) => x.album || x).filter(Boolean);
  }

  async likedArtists() {
    const uid = this._requireUid();
    const r = await this.get(`/users/${uid}/likes/artists`, { 'with-timestamps': 'false' });
    return (Array.isArray(r) ? r : []).map((x) => x.artist || x).filter(Boolean);
  }

  async likedPlaylists() {
    const uid = this._requireUid();
    const r = await this.get(`/users/${uid}/likes/playlists`);
    return (Array.isArray(r) ? r : []).map((x) => x.playlist || x).filter(Boolean);
  }

  // ---------- Плейлисты ----------

  userPlaylists(uid) { return this.get(`/users/${uid || this._requireUid()}/playlists/list`); }

  playlist(uid, kind) { return this.get(`/users/${uid}/playlists/${kind}`); }

  /** Плейлист с полными объектами треков (догружает недостающие). */
  async playlistFull(uid, kind) {
    const pl = await this.playlist(uid, kind);
    const items = Array.isArray(pl.tracks) ? pl.tracks : [];
    const missing = items
      .filter((it) => it && !it.track && it.id)
      .map((it) => (it.albumId ? `${it.id}:${it.albumId}` : String(it.id)));
    const byId = new Map();
    if (missing.length) {
      for (const t of await this.tracks(missing)) byId.set(String(t.id), t);
    }
    pl.tracks = items
      .map((it, index) => {
        const t = (it && it.track) || (it && byId.get(String(it.id)));
        return t ? { ...t, _plIndex: index } : null;
      })
      .filter(Boolean);
    return pl;
  }

  playlistCreate(title, visibility = 'private') {
    return this.postForm(`/users/${this._requireUid()}/playlists/create`, { title, visibility });
  }

  playlistRename(kind, title) {
    return this.postForm(`/users/${this._requireUid()}/playlists/${kind}/name`, { value: title });
  }

  playlistDelete(kind) {
    return this.postForm(`/users/${this._requireUid()}/playlists/${kind}/delete`);
  }

  async _playlistChange(kind, diff) {
    const uid = this._requireUid();
    const meta = await this.playlist(uid, kind);
    const ops = typeof diff === 'function' ? diff(meta) : diff;
    return this.postForm(`/users/${uid}/playlists/${kind}/change`, {
      kind,
      revision: meta.revision || 1,
      diff: JSON.stringify(ops),
    });
  }

  playlistInsert(kind, trackId, albumId, at) {
    return this._playlistChange(kind, (meta) => [{
      op: 'insert',
      at: at === undefined || at === null ? meta.trackCount || 0 : at,
      tracks: [{ id: trackIdOnly(trackId), albumId: String(albumId) }],
    }]);
  }

  /** Несколько треков в конец плейлиста одним изменением (перенос плейлистов). tracks: [{ id, albumId }]. */
  playlistInsertMany(kind, tracks) {
    const list = (Array.isArray(tracks) ? tracks : [])
      .filter((t) => t && t.id && t.albumId)
      .slice(0, 200)
      .map((t) => ({ id: trackIdOnly(t.id), albumId: String(t.albumId) }));
    if (!list.length) return Promise.resolve(null);
    return this._playlistChange(kind, (meta) => [{ op: 'insert', at: meta.trackCount || 0, tracks: list }]);
  }

  playlistRemove(kind, index) {
    return this._playlistChange(kind, [{ op: 'delete', from: index, to: index + 1 }]);
  }

  // ---------- Альбомы, артисты, поиск ----------

  album(id) { return this.get(`/albums/${encodeURIComponent(id)}/with-tracks`); }
  albums(ids) { return this.postForm('/albums', { 'album-ids': list(ids).join(',') }); }
  artistBrief(id) { return this.get(`/artists/${encodeURIComponent(id)}/brief-info`); }
  artistTracks(id, page = 0, pageSize = 100) {
    return this.get(`/artists/${encodeURIComponent(id)}/tracks`, { page, 'page-size': pageSize });
  }
  artistAlbums(id, page = 0, pageSize = 50, sortBy = 'year') {
    return this.get(`/artists/${encodeURIComponent(id)}/direct-albums`, { page, 'page-size': pageSize, 'sort-by': sortBy });
  }
  search(text, type = 'all', page = 0) {
    return this.get('/search', { text, nocorrect: 'false', type, page, 'playlist-in-best': 'true' });
  }
  suggest(part) { return this.get('/search/suggest', { part }); }

  // ---------- Главная ----------

  landing(blocks) {
    const b = blocks && blocks.length ? blocks : ['personalplaylists', 'new-releases', 'chart', 'new-playlists'];
    return this.get('/landing3', { blocks: b.join(',') });
  }
  feed() { return this.get('/feed'); }
  chart(option) {
    const o = String(option || '').replace(/[^a-z-]/gi, '');
    return this.get(o ? `/landing3/chart/${o}` : '/landing3/chart');
  }

  // ---------- Радио и «Моя волна» ----------

  rotorDashboard() { return this.get('/rotor/stations/dashboard'); }
  rotorStations() { return this.get('/rotor/stations/list', { language: 'ru' }); }
  rotorInfo(station) { return this.get(`/rotor/station/${station}/info`); }

  rotorTracks(station, queue) {
    const params = { settings2: 'true' };
    if (queue) params.queue = queue;
    return this.get(`/rotor/station/${station}/tracks`, params);
  }

  rotorFeedback(station, type, opts = {}) {
    const body = { type, timestamp: Date.now() / 1000 };
    if (opts.trackId) body.trackId = String(opts.trackId);
    if (opts.from) body.from = opts.from;
    if (opts.totalPlayedSeconds !== undefined && opts.totalPlayedSeconds !== null) {
      body.totalPlayedSeconds = Math.max(0, Number(opts.totalPlayedSeconds) || 0);
    }
    return this.postJson(`/rotor/station/${station}/feedback`, body, opts.batchId ? { 'batch-id': opts.batchId } : undefined);
  }

  rotorSettings(station, s = {}) {
    const body = { moodEnergy: s.moodEnergy || 'all', diversity: s.diversity || 'default', type: 'rotor' };
    if (s.language) body.language = s.language;
    return this.postJson(`/rotor/station/${station}/settings3`, body);
  }

  // Новое API волны (сессии) — используется как запасной вариант.
  rotorSessionNew(seeds, queue) {
    const body = { seeds: list(seeds), includeTracksInResponse: true };
    if (queue && queue.length) body.queue = list(queue);
    return this.postJson('/rotor/session/new', body);
  }
  rotorSessionTracks(sessionId, queue) {
    return this.postJson(`/rotor/session/${encodeURIComponent(sessionId)}/tracks`, { queue: list(queue || []) });
  }
  rotorSessionFeedback(sessionId, batchId, event) {
    return this.postJson(`/rotor/session/${encodeURIComponent(sessionId)}/feedback`, {
      event: { ...event, timestamp: new Date().toISOString() },
      batchId,
    });
  }
}

/** Методы, которые разрешено вызывать из интерфейса. */
const PUBLIC_METHODS = [
  'tracks', 'similar', 'streamUrl', 'lyrics', 'playAudio',
  'likedTracks', 'dislikedTracks', 'likeTracks', 'unlikeTracks', 'dislikeTracks', 'undislikeTracks',
  'likeAlbum', 'unlikeAlbum', 'likeArtist', 'unlikeArtist', 'likePlaylist', 'unlikePlaylist',
  'likedAlbums', 'likedArtists', 'likedPlaylists',
  'userPlaylists', 'playlist', 'playlistFull', 'playlistCreate', 'playlistRename', 'playlistDelete',
  'playlistInsert', 'playlistInsertMany', 'playlistRemove',
  'album', 'albums', 'artistBrief', 'artistTracks', 'artistAlbums', 'search', 'suggest',
  'landing', 'feed', 'chart',
  'rotorDashboard', 'rotorStations', 'rotorInfo', 'rotorTracks', 'rotorFeedback', 'rotorSettings',
  'rotorSessionNew', 'rotorSessionTracks', 'rotorSessionFeedback',
];

module.exports = {
  YandexMusicApi,
  ApiError,
  PUBLIC_METHODS,
  API_BASES,
  OAUTH_BASES,
  AUTHORIZE_BASES,
  buildDirectLink,
  CLIENT_ID,
  SIGN_SALT,
  LYRICS_SIGN_KEY,
  FILE_INFO_SIGN_KEY,
};
