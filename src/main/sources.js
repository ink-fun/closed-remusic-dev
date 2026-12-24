'use strict';

/*
 * Внешние источники музыки и текстов: «Подмена треков» и тексты песен без Яндекса.
 * Модуль общий для компьютера (main.js) и Android (backend.js), поэтому без Node API —
 * fetch передаётся снаружи.
 *  - SoundCloud: поиск и потоковое аудио (ключ client_id берётся из веб-версии, как это делает браузер);
 *  - Spotify: поиск по каталогу и 30-секундные превью. Полные треки Spotify защищены DRM: их играет
 *    встроенный плеер Spotify после входа в аккаунт (spotify.js), иначе звук ищется на SoundCloud;
 *  - YouTube: поиск и звуковые дорожки роликов (как у клиента YouTube для VR-шлемов — без подписи ссылок);
 *  - ссылки: трек SoundCloud, Spotify, YouTube или прямая ссылка на аудиофайл;
 *  - тексты: LRCLIB (открытая база синхронизированных текстов) и NetEase Cloud Music.
 */

const DEFAULT_ENDPOINTS = {
  scHome: 'https://soundcloud.com/',
  scApi: 'https://api-v2.soundcloud.com',
  spEmbed: 'https://open.spotify.com/embed/track/',
  spApi: 'https://api.spotify.com/v1',
  lrclib: 'https://lrclib.net/api',
  ytApi: 'https://www.youtube.com/youtubei/v1',
  ytWatch: 'https://www.youtube.com/watch?v=',
  ytmApi: 'https://music.youtube.com/youtubei/v1',
  netease: 'https://music.163.com/api',
  // Перевод текстов песен: бесплатный веб-клиент Google Translate (без ключа); второй адрес — запасной.
  gtx: 'https://translate.googleapis.com/translate_a',
  gtx2: 'https://clients5.google.com/translate_a',
};
// Любой существующий трек: страница его плеера для встраивания отдаёт анонимный токен для поиска.
const SP_TOKEN_TRACK = '4cOdK2wGLETKBW3PvgPWqT';
const SOURCES = ['soundcloud', 'spotify', 'youtube'];
const METHODS = ['search', 'find', 'suggest', 'stream', 'artistCatalog', 'artistMissing', 'lyrics', 'resolve', 'chart', 'searchPage', 'translate', 'ytVideo', 'playlist', 'githubText'];

// YouTube: клиенты, которые отдают прямые ссылки на звук без расшифровки подписи (как в yt-dlp).
const YT_PLAYER_CLIENTS = [
  {
    name: 'VISIONOS',
    id: '101',
    version: '1.02',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
    extra: { deviceMake: 'Apple', deviceModel: 'RealityDevice17,1', osName: 'visionOS', osVersion: '26.5.23O471' },
  },
  {
    name: 'ANDROID_VR',
    id: '28',
    version: '1.65.10',
    ua: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
    extra: { deviceMake: 'Oculus', deviceModel: 'Quest 3', androidSdkVersion: 32, osName: 'Android', osVersion: '12L' },
  },
];
const YT_WEB_CLIENT = { clientName: 'WEB', clientVersion: '2.20251101.00.00' };
// YouTube Music (хит-парады для гостевого режима): веб-клиент music.youtube.com, без входа.
const YTM_CLIENT = { clientName: 'WEB_REMIX', clientVersion: '1.20251101.01.00' };
const CHART_TTL = 60 * 60000;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

function endpointsFor(base) {
  if (!base) return { ...DEFAULT_ENDPOINTS };
  const b = String(base).replace(/\/+$/, '');
  return {
    scHome: `${b}/sc/`,
    scApi: `${b}/sc-api`,
    spEmbed: `${b}/sp-embed/`,
    spApi: `${b}/sp-api/v1`,
    lrclib: `${b}/lrclib/api`,
    ytApi: `${b}/yt/youtubei/v1`,
    ytWatch: `${b}/yt/watch?v=`,
    ytmApi: `${b}/ytm/youtubei/v1`,
    netease: `${b}/netease/api`,
    gtx: `${b}/gtx`,
    gtx2: '',
  };
}

/** localhost, 127.0.0.0/8, 0.0.0.0, ::1, 169.254.0.0/16, fe80::/10 — адреса, к которым по ссылке не ходим. */
function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (/^(127\.\d+\.\d+\.\d+|0\.0\.0\.0|169\.254\.\d+\.\d+)$/.test(h)) return true;
  if (h === '::1' || h === '::' || /^fe[89ab][0-9a-f]?:/.test(h) || /^::ffff:(127\.|0\.0\.0\.0|169\.254\.)/.test(h)) return true;
  // Число вместо адреса (http://2130706433/ = 127.0.0.1) — тоже нет.
  if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/.test(h)) return true;
  return false;
}

class SourceError extends Error {
  constructor(message, { code = 'source-error', status = 0 } = {}) {
    super(message);
    this.name = 'SourceError';
    this.code = code;
    this.status = status;
  }
}

const NAMES = { soundcloud: 'SoundCloud', spotify: 'Spotify', youtube: 'YouTube', lrclib: 'LRCLIB', netease: 'NetEase', translate: 'Google Translate' };
function httpError(who, status) {
  const name = NAMES[who] || who;
  if (status === 429) return new SourceError(`${name}: слишком много запросов, попробуйте через минуту`, { code: 'rate-limit', status });
  if (status === 401 || status === 403) return new SourceError(`${name} не пустил запрос (HTTP ${status})`, { code: 'forbidden', status });
  if (status === 404) return new SourceError(`${name}: не найдено`, { code: 'not-found', status });
  return new SourceError(`${name} ответил ошибкой HTTP ${status}`, { code: 'http', status });
}

const qs = (params) => {
  const p = Object.entries(params || {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return p.length ? `?${p.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')}` : '';
};
const withQs = (url, params) => {
  const q = qs(params);
  if (!q) return url;
  return url + (url.includes('?') ? `&${q.slice(1)}` : q);
};

// ---------- Сравнение названий ----------

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'u',
  я: 'a', і: 'i', ї: 'i', є: 'e', ґ: 'g',
};
const NOISE = /\b(?:feat|ft|featuring|prod|produced by|при уч|при участии)\b\.?/i;
/** Кириллический запрос → латиница: поиск SoundCloud при кириллице находит мало —
 *  а почти все названия там в транслите. */
function translitQuery(s) {
  const t = norm(s);
  if (!/[а-яёіїєґ]/.test(t)) return '';
  return t.replace(/[а-яёіїєґ]/g, (c) => TRANSLIT[c] || c);
}
const EXTRA_WORDS = /\b(?:cover|кавер|remix|ремикс|slowed|sped ?up|speed ?up|nightcore|8d|instrumental|минус|karaoke|караоке|reverb|bass ?boost(?:ed)?|phonk edit|edit|mashup|live|лайв)\b/i;

/** Строка без регистра, скобок с feat./prod., знаков препинания. */
function norm(s) {
  let x = String(s || '').toLowerCase().replace(/ё/g, 'е');
  x = x.replace(/[([{][^)\]}]*[)\]}]/g, (m) => (NOISE.test(m) ? ' ' : m));
  const cut = x.search(/\s(?:feat|ft|prod)\.?\s/);
  if (cut > 0) x = x.slice(0, cut);
  return x.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
/** «Скелет» для нечёткого сравнения: латиница, без удвоенных букв и похожих звуков. */
function skel(s) {
  return norm(s)
    .replace(/[а-яёіїєґ]/g, (c) => (c in TRANSLIT ? TRANSLIT[c] : c))
    .replace(/kh/g, 'h').replace(/ts/g, 'c').replace(/[yj]/g, 'i').replace(/w/g, 'v').replace(/x/g, 'ks')
    .replace(/(.)\1+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
function bigrams(s) {
  const x = s.replace(/\s+/g, '');
  const map = new Map();
  for (let i = 0; i < x.length - 1; i++) {
    const g = x.slice(i, i + 2);
    map.set(g, (map.get(g) || 0) + 1);
  }
  return { map, n: Math.max(0, x.length - 1), flat: x };
}
/** Похожесть строк от 0 до 1 (коэффициент Дайса по парам букв). */
function similarity(a, b) {
  const A = skel(a);
  const B = skel(b);
  if (!A || !B) return 0;
  if (A === B) return 1;
  const x = bigrams(A);
  const y = bigrams(B);
  if (x.flat === y.flat) return 1;
  if (!x.n || !y.n) return 0;
  let inter = 0;
  for (const [g, c] of x.map) inter += Math.min(c, y.map.get(g) || 0);
  let d = (2 * inter) / (x.n + y.n);
  // Одно название целиком входит в другое: «Овердоз» и «Овердоз (prod. X) [Official Audio]».
  if (x.flat.length >= 4 && y.flat.length >= 4 && (x.flat.includes(y.flat) || y.flat.includes(x.flat))) d = Math.max(d, 0.86);
  return d;
}

/** Насколько кандидат похож на нужный трек: { score, title, artist, dur }. */
function scoreCandidate(want, c) {
  const wTitle = String(want.title || '');
  const wArtists = [].concat(want.artists || [], want.artist ? String(want.artist).split(/\s*,\s*/) : []).filter(Boolean);
  let title = similarity(wTitle, c.title);
  let artist = 0;
  for (const a of wArtists) artist = Math.max(artist, similarity(a, c.artist), c.uploader ? similarity(a, c.uploader) : 0);
  // Загрузки вида «Исполнитель - Название».
  const parts = String(c.title || '').split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    const left = parts[0];
    const right = parts.slice(1).join(' - ');
    title = Math.max(title, similarity(wTitle, right));
    for (const a of wArtists) artist = Math.max(artist, similarity(a, left));
  }
  if (!wArtists.length) artist = 0.5;
  let dur = 0.5;
  if (want.duration && c.duration) {
    const d = Math.abs(want.duration - c.duration) / 1000;
    dur = d <= 2 ? 1 : d <= 5 ? 0.8 : d <= 12 ? 0.45 : d <= 30 ? 0.15 : 0;
  }
  let score = 0.5 * title + 0.3 * artist + 0.2 * dur;
  if (EXTRA_WORDS.test(String(c.title || '')) && !EXTRA_WORDS.test(wTitle)) score -= 0.25;
  if (c.preview) score -= 0.08;
  if (c.blocked) score -= 0.5;
  return { score: Math.round(score * 1000) / 1000, title, artist, dur };
}

function rankCandidates(want, list) {
  return (list || [])
    .map((c) => ({ ...c, match: scoreCandidate(want, c) }))
    .sort((a, b) => b.match.score - a.match.score);
}
const goodMatch = (c) => !!c && c.match.score >= 0.68 && c.match.title >= 0.6 && c.match.artist >= 0.45;

// ---------- Плейлист HLS ----------

function parseM3u8(text, base) {
  const out = { init: null, segments: [], duration: 0, encrypted: false, variants: [] };
  const lines = String(text || '').split(/\r?\n/);
  let nextIsVariant = false;
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    if (l.startsWith('#EXT-X-MAP:')) {
      const m = l.match(/URI="([^"]+)"/);
      if (m) out.init = new URL(m[1], base).href;
    } else if (l.startsWith('#EXT-X-KEY:')) {
      if (!/METHOD=NONE/i.test(l)) out.encrypted = true;
    } else if (l.startsWith('#EXTINF:')) {
      out.duration += parseFloat(l.slice(8)) || 0;
    } else if (l.startsWith('#EXT-X-STREAM-INF')) {
      nextIsVariant = true;
    } else if (!l.startsWith('#')) {
      const u = new URL(l, base).href;
      if (nextIsVariant) out.variants.push(u);
      else out.segments.push(u);
      nextIsVariant = false;
    }
  }
  return out;
}

// ---------- Разбор ответов ----------

function pickTranscoding(list) {
  const ok = (list || []).filter((t) => t && t.url && t.format && !/encrypted/i.test(t.format.protocol || '') && !t.snipped);
  const rank = (t) => {
    const proto = t.format.protocol;
    const mime = String(t.format.mime_type || '');
    // «audio/mpegurl» (abr_*) — плейлист из нескольких качеств: SoundCloud отдаёт его только своему плееру.
    if (/mpegurl/i.test(mime) || /^abr/.test(t.preset || '')) return 9;
    if (proto === 'progressive' && /^audio\/mpeg/.test(mime)) return 0;
    if (proto === 'hls' && /^audio\/mpeg/.test(mime)) return 1;
    if (proto === 'hls' && /mp4a|mp4|aac/.test(mime)) return 2;
    if (proto === 'progressive') return 3;
    return 9;
  };
  const sorted = ok.filter((t) => rank(t) < 9).sort((a, b) => rank(a) - rank(b) || (/160/.test(b.preset || '') ? 1 : 0) - (/160/.test(a.preset || '') ? 1 : 0));
  if (sorted.length) return sorted[0];
  const snips = (list || []).filter((t) => t && t.url && t.format && !/encrypted/i.test(t.format.protocol || '') && !/mpegurl/i.test(t.format.mime_type || ''));
  return snips[0] || null;
}

function scTrack(t) {
  const tr = (t.media && t.media.transcodings) || [];
  const pm = t.publisher_metadata || {};
  const user = t.user || {};
  const art = String(t.artwork_url || user.avatar_url || '').replace(/-(large|t\d+x\d+)\./, '-t500x500.');
  return {
    source: 'soundcloud',
    id: String(t.id),
    title: String(t.title || ''),
    artist: String(pm.artist || user.username || ''),
    uploader: String(user.username || ''),
    album: String(pm.album_title || ''),
    duration: Number(t.full_duration || t.duration) || 0,
    cover: art,
    url: String(t.permalink_url || ''),
    preview: t.policy === 'SNIP',
    blocked: t.policy === 'BLOCK' || !pickTranscoding(tr),
    // Только зашифрованные потоки (DRM, обычно треки крупных лейблов): их играет лишь плеер SoundCloud.
    drm: t.policy !== 'BLOCK' && !pickTranscoding(tr) && tr.some((x) => x && x.format && /encrypted/i.test(x.format.protocol || '')),
    plays: Number(t.playback_count) || 0,
    isrc: String(pm.isrc || ''),
  };
}

function spTrack(t) {
  const al = t.album || {};
  const img = (al.images || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  const artists = (t.artists || []).map((a) => String(a.name || '')).filter(Boolean);
  return {
    source: 'spotify',
    id: String(t.id),
    title: String(t.name || ''),
    artist: artists.join(', '),
    artists,
    album: String(al.name || ''),
    duration: Number(t.duration_ms) || 0,
    cover: img ? String(img.url) : '',
    url: (t.external_urls && t.external_urls.spotify) || `https://open.spotify.com/track/${t.id}`,
    isrc: String((t.external_ids && t.external_ids.isrc) || ''),
    explicit: !!t.explicit,
    previewUrl: String(t.preview_url || ''),
  };
}


/** «3:05», «1:02:03» → миллисекунды. */
function clockMs(s) {
  const p = String(s || '').trim().split(':').map((x) => Number(x));
  if (!p.length || p.some((x) => !Number.isFinite(x))) return 0;
  return p.reduce((a, x) => a * 60 + x, 0) * 1000;
}
/** Название ролика без «(Official Video)», «[Lyric Video]», «| Премьера клипа» и т. п. */
function ytClean(title) {
  return String(title || '')
    .replace(/\s*[([【]\s*(?:official\s*(?:music\s*|hd\s*|4k\s*)?(?:video|audio|lyric\s*video|visuali[sz]er|clip)|music\s*video|lyrics?\s*(?:video)?|audio|video|visuali[sz]er|клип|премьера(?:\s+(?:клипа|трека|песни))?|official|hd|hq|4k|mv|m\/v)\s*[)\]】]/gi, '')
    .replace(/\s*[|｜]\s*(?:премьера|official|клип|lyrics?|текст).*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
const ytChannel = (s) => String(s || '').replace(/\s+-\s+(?:topic|тема)$/i, '').trim();
const runsText = (x) => (x ? x.simpleText || ((x.runs || []).map((r) => r.text).join('')) : '') || '';
function ytCount(s) {
  const m = String(s || '').replace(/[\s\u00a0]/g, '').match(/\d+/);
  return m ? Number(m[0]) : 0;
}
/** Все объекты с ключом key в ответе YouTube (структура глубокая и меняется — обходим целиком). */
function ytFindAll(root, key, out = [], depth = 0) {
  if (!root || typeof root !== 'object' || depth > 40 || out.length > 500) return out;
  if (Array.isArray(root)) {
    for (const x of root) ytFindAll(x, key, out, depth + 1);
    return out;
  }
  for (const k of Object.keys(root)) {
    if (k === key) out.push(root[k]);
    else ytFindAll(root[k], key, out, depth + 1);
  }
  return out;
}
/**
 * Строка хит-парада YouTube Music → трек. В названии клипа часто «Исполнитель, Гость - Песня (official video) prod by …»:
 * исполнителей забираем из названия, если среди них есть автор канала.
 */
function ytmChartTrack(it) {
  const col = (i) => runsText(((it.flexColumns || [])[i] || {}).musicResponsiveListItemFlexColumnRenderer && it.flexColumns[i].musicResponsiveListItemFlexColumnRenderer.text);
  const id = String((it.playlistItemData && it.playlistItemData.videoId) || '');
  const raw = col(0);
  let artist = ytChannel(col(1)).replace(/\s+и\s+/g, ', ').replace(/\s*&\s*/g, ', ');
  let title = ytClean(raw) || raw;
  title = title.replace(/\s+(?:prod\.?|prod by|produced by)\s+.*$/i, '').trim();
  const m = title.match(/^(.{2,80}?)\s+[-–—]\s+(.{1,160})$/);
  if (m) {
    const left = norm(m[1]);
    const first = norm(artist.split(',')[0] || '');
    if (!first || left.includes(first) || first.includes(left)) {
      artist = m[1].trim();
      title = ytClean(m[2]) || m[2].trim();
    }
  }
  const fixed = (it.fixedColumns || []).map((c) => runsText(c && c.musicResponsiveListItemFixedColumnRenderer && c.musicResponsiveListItemFixedColumnRenderer.text));
  const thumb = it.thumbnail && it.thumbnail.musicThumbnailRenderer && it.thumbnail.musicThumbnailRenderer.thumbnail;
  return {
    source: 'youtube',
    id,
    title: title || raw,
    rawTitle: raw,
    artist,
    artists: artist.split(/\s*,\s*/).filter(Boolean).slice(0, 6),
    uploader: col(1),
    album: '',
    duration: clockMs(fixed.find((x) => /^\d+:\d{2}/.test(x)) || ''),
    cover: ytThumb(thumb, id),
    url: `https://www.youtube.com/watch?v=${id}`,
    plays: 0,
    blocked: !id,
  };
}

/** Все videoRenderer в ответе поиска YouTube (структура ответа глубокая и меняется — обходим целиком). */
function ytRenderers(root, out = [], depth = 0) {
  if (!root || typeof root !== 'object' || depth > 40 || out.length >= 60) return out;
  if (Array.isArray(root)) {
    for (const x of root) ytRenderers(x, out, depth + 1);
    return out;
  }
  if (root.videoRenderer && root.videoRenderer.videoId) out.push(root.videoRenderer);
  for (const k of Object.keys(root)) {
    if (k === 'videoRenderer') continue;
    const v = root[k];
    if (v && typeof v === 'object') ytRenderers(v, out, depth + 1);
  }
  return out;
}
/** Элементы плейлиста YouTube (playlistVideoRenderer) и токены продолжения. */
function ytPlaylistItems(root, out = { items: [], cont: '' }, depth = 0) {
  if (!root || typeof root !== 'object' || depth > 50) return out;
  if (Array.isArray(root)) {
    for (const x of root) ytPlaylistItems(x, out, depth + 1);
    return out;
  }
  const v = root.playlistVideoRenderer;
  if (v && v.videoId) {
    out.items.push({ ...v, lengthText: v.lengthText || (v.lengthSeconds ? { simpleText: `${Math.floor(v.lengthSeconds / 60)}:${String(v.lengthSeconds % 60).padStart(2, '0')}` } : null) });
    return out;
  }
  const c = root.continuationItemRenderer;
  if (c) {
    const tok = (c.continuationEndpoint && c.continuationEndpoint.continuationCommand && c.continuationEndpoint.continuationCommand.token) || '';
    if (tok) out.cont = tok;
    return out;
  }
  for (const k of Object.keys(root)) {
    const x = root[k];
    if (x && typeof x === 'object') ytPlaylistItems(x, out, depth + 1);
  }
  return out;
}
/** Все объекты вида { title, artistName } в JSON страницы Apple Music. */
function amSongs(root, out = [], depth = 0) {
  if (!root || typeof root !== 'object' || depth > 60 || out.length >= 1000) return out;
  if (Array.isArray(root)) {
    for (const x of root) amSongs(x, out, depth + 1);
    return out;
  }
  const title = root.title || root.name;
  const artist = root.artistName || (root.subtitleLinks && root.subtitleLinks[0] && root.subtitleLinks[0].title);
  if (typeof title === 'string' && typeof artist === 'string' && (root.duration || root.durationInMillis || root.contentDescriptor || root.trackNumber)) {
    out.push({ title, artist, duration: Number(root.duration || root.durationInMillis) || 0 });
    return out;
  }
  for (const k of Object.keys(root)) {
    const x = root[k];
    if (x && typeof x === 'object') amSongs(x, out, depth + 1);
  }
  return out;
}

function ytTrack(v) {
  const channel = runsText(v.ownerText || v.longBylineText || v.shortBylineText);
  const raw = runsText(v.title);
  const live = !!(v.badges || []).some((b) => /LIVE/.test(JSON.stringify(b))) || !runsText(v.lengthText);
  return {
    source: 'youtube',
    id: String(v.videoId),
    title: ytClean(raw) || raw,
    rawTitle: raw,
    artist: ytChannel(channel),
    uploader: channel,
    album: '',
    duration: clockMs(runsText(v.lengthText)),
    cover: ytThumb(v.thumbnail, v.videoId),
    url: `https://www.youtube.com/watch?v=${v.videoId}`,
    plays: ytCount(runsText(v.viewCountText)),
    blocked: live,
  };
}
/** Обложка ролика: самая крупная из присланных YouTube (до 720 px), иначе стандартная по id. */
function ytThumb(thumb, id) {
  const list = ((thumb && thumb.thumbnails) || []).filter((x) => x && /^https:\/\//.test(String(x.url || '')));
  const fit = list.filter((x) => !x.width || x.width <= 720).sort((a, b) => (b.width || 0) - (a.width || 0));
  const best = fit[0] || list[0];
  return best ? String(best.url) : `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}
function ytTrackFromDetails(d) {
  const id = String(d.videoId || '');
  const channel = String(d.author || '');
  const raw = String(d.title || '');
  return {
    source: 'youtube',
    id,
    title: ytClean(raw) || raw,
    rawTitle: raw,
    artist: ytChannel(channel),
    uploader: channel,
    album: '',
    duration: (Number(d.lengthSeconds) || 0) * 1000,
    cover: ytThumb(d.thumbnail, id),
    url: `https://www.youtube.com/watch?v=${id}`,
    plays: Number(d.viewCount) || 0,
  };
}
/** Звуковая дорожка ролика: AAC (itag 140) играет везде, Opus — запасной вариант. */
function ytPickAudio(formats) {
  const audio = (formats || []).filter((f) => f && f.url && /^audio\//.test(String(f.mimeType || '')));
  const rank = (f) => {
    const it = Number(f.itag);
    if (it === 140) return 0;
    if (it === 251) return 1;
    if (/mp4a/.test(f.mimeType)) return 2;
    if (it === 250 || it === 249) return 3;
    return 4;
  };
  return audio.sort((a, b) => rank(a) - rank(b) || (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0] || null;
}

/** Видео для фона (клип за треком с YouTube): H.264 MP4 до 720p, иначе VP9, иначе ролик со звуком (он всё равно без звука). */
function ytPickVideo(adaptive, muxed) {
  const vids = (adaptive || []).filter((f) => f && f.url && /^video\//.test(String(f.mimeType || '')) && (Number(f.height) || 0) <= 720);
  const rank = (f) => (/avc1/.test(f.mimeType) ? 0 : /vp9|vp09/.test(f.mimeType) ? 1 : 2);
  const best = vids.sort((a, b) => rank(a) - rank(b) || (Number(b.height) || 0) - (Number(a.height) || 0))[0];
  if (best) return best;
  return (muxed || []).filter((f) => f && f.url).sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0))[0] || null;
}

const stripLrcText = (s) => String(s || '').split(/\r?\n/).map((l) => l.replace(/\[[^\]]*\]/g, '').trim()).join('\n').trim();
// Строки с авторами в текстах NetEase: «作词 : …», «作曲 : …» и т. п.
const NE_CREDIT = /^\s*(?:\[[^\]]*\]\s*)+(?:作词|作曲|编曲|制作人|制作|混音|母带|和声|吉他|贝斯|鼓|录音|监制|出品|发行|统筹|策划|词|曲|lyrics?\s*by|composed\s*by|producer|arranged\s*by)\s*[:：]/i;

// ---------- Клиент ----------

class ExternalSources {
  /**
   * @param {object} o
   * @param {(url: string, init?: object) => Promise<Response>} o.fetch
   * @param {string} [o.base] адрес мок-сервера для автотестов
   * @param {{get(k: string): any, set(k: string, v: any): void}} [o.cache] постоянный кэш ключей
   * @param {string} [o.userAgent]
   * @param {object} [o.log]
   */
  constructor(o = {}) {
    this.fetchImpl = o.fetch || ((url, init) => globalThis.fetch(url, init));
    this.ep = endpointsFor(o.base);
    this.cache = o.cache || { get: () => null, set: () => {} };
    this.userAgent = o.userAgent || 'YandexReMusic';
    this.log = o.log || { info() {}, warn() {} };
    this.timeoutMs = o.timeoutMs || 15000;
    this._scId = null;
    this._scIdPending = null;
    this._sp = null;
    this._spPending = null;
    this._catalog = new Map();
  }

  async _fetch(url, init = {}) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), this.timeoutMs) : null;
    try {
      return await this.fetchImpl(url, { ...init, signal: ctrl ? ctrl.signal : undefined });
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (e && e.name === 'AbortError') throw new SourceError('Источник не ответил вовремя', { code: 'timeout' });
      throw new SourceError(`Нет связи с ${hostOf(url)}: ${msg}`, { code: 'network' });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async _text(url, headers = {}) {
    const res = await this._fetch(url, { headers: { Accept: 'text/html,*/*', ...headers } });
    if (!res.ok) throw httpError(url.includes('spotify') ? 'spotify' : url.includes('soundcloud') || url.includes('sndcdn') ? 'soundcloud' : hostOf(url), res.status);
    return res.text();
  }

  // ---------- SoundCloud ----------

  async scClientId(force = false) {
    if (!force && this._scId) return this._scId;
    if (!force) {
      const c = this.cache.get('scClientId');
      if (c && /^[a-zA-Z0-9]{32}$/.test(c)) {
        this._scId = c;
        return c;
      }
    }
    if (this._scIdPending) return this._scIdPending;
    this._scIdPending = (async () => {
      let html;
      try {
        html = await this._text(this.ep.scHome);
      } catch (e) {
        // Сайт SoundCloud недоступен (блокировка/таймаут): не долбим его 5 минут.
        this._scDownUntil = Date.now() + 5 * 60000;
        throw e;
      }
      const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)]
        .map((m) => new URL(m[1], this.ep.scHome).href)
        .filter((u) => /\.js(?:\?|$)/.test(u));
      for (const src of srcs.reverse()) {
        const js = await this._text(src).catch(() => '');
        const m = js.match(/[{,\s]client_id\s*:\s*"([a-zA-Z0-9]{32})"/) || js.match(/client_id=([a-zA-Z0-9]{32})/);
        if (m) {
          this._scId = m[1];
          this.cache.set('scClientId', m[1]);
          this.log.info('soundcloud: client_id updated');
          return m[1];
        }
      }
      throw new SourceError('SoundCloud не отдал ключ доступа — возможно, сайт изменился', { code: 'sc-no-key' });
    })().finally(() => {
      this._scIdPending = null;
    });
    return this._scIdPending;
  }

  async _sc(url, params = {}) {
    // Предохранитель: если SoundCloud только что не ответил — сразу честная ошибка, без 15 секунд ожидания.
    if (this._scDownUntil && this._scDownUntil > Date.now()) {
      throw new SourceError('SoundCloud не отвечает — попробуем позже', { code: 'timeout' });
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const id = await this.scClientId(attempt > 0);
      let res;
      try {
        res = await this._fetch(withQs(url, { ...params, client_id: id }), { headers: { Accept: 'application/json' } });
      } catch (e) {
        if (e && e.code === 'timeout') this._scDownUntil = Date.now() + 5 * 60000;
        throw e;
      }
      if ((res.status === 401 || res.status === 403) && attempt === 0) {
        this._scId = null;
        this.cache.set('scClientId', '');
        continue;
      }
      if (!res.ok) throw httpError('soundcloud', res.status);
      this._scDownUntil = 0;
      return res.json();
    }
    throw httpError('soundcloud', 401);
  }

  /** Поиск треков: { list, more } — more, если у SoundCloud есть следующая страница. */
  async scSearchPage(q, limit = 20, offset = 0) {
    const r = await this._sc(`${this.ep.scApi}/search/tracks`, {
      q: String(q || '').slice(0, 200),
      limit: Math.max(1, Math.min(100, limit)),
      offset: Math.max(0, Math.min(5000, Number(offset) || 0)),
      linked_partitioning: 1,
      app_locale: 'en',
    });
    const raw = (r && r.collection) || [];
    const list = raw.filter((t) => t && t.kind !== 'playlist' && t.id).map(scTrack);
    return { list, more: !!(r && r.next_href) && raw.length > 0 };
  }

  async scSearch(q, limit = 20, offset = 0) {
    return (await this.scSearchPage(q, limit, offset)).list;
  }

  /** Поиск «на широкую тему»: как набрано + транслитом, если запрос кириллический (объединяем, без дублей). */
  async scSearchWide(q, limit = 20) {
    const primary = await this.scSearch(q, limit).catch(() => []);
    const alt = translitQuery(q);
    if (!alt || alt === norm(q)) return primary;
    const extra = await this.scSearch(alt, limit).catch(() => []);
    const have = new Set(primary.map((t) => t.id));
    return primary.concat(extra.filter((t) => !have.has(t.id)));
  }

  /** Аккаунт исполнителя на SoundCloud по имени (самый похожий; подтверждённые и популярные — выше) или null. */
  async scArtistUser(name) {
    const n = String(name || '').trim();
    if (!n) return null;
    const r = await this._sc(`${this.ep.scApi}/search/users`, { q: n.slice(0, 100), limit: 10, offset: 0, app_locale: 'en' });
    let best = null;
    for (const u of (r && r.collection) || []) {
      if (!u || !u.id) continue;
      const sim = Math.max(similarity(n, u.username), similarity(n, String(u.permalink || '').replace(/[-_]+/g, ' ')), similarity(n, u.full_name));
      if (sim < 0.85) continue;
      const score = sim + (u.verified ? 0.2 : 0) + Math.min(0.3, Math.log10((Number(u.followers_count) || 0) + 1) / 20);
      if (!best || score > best.score) best = { u, score };
    }
    return best ? best.u : null;
  }

  /** Все треки, загруженные аккаунтом (до max). */
  async scUserTracks(userId, max = 200) {
    const out = [];
    const first = `${this.ep.scApi}/users/${encodeURIComponent(String(userId))}/tracks`;
    let url = first;
    let params = { limit: 100, linked_partitioning: 1, app_locale: 'en' };
    for (let page = 0; page < 4 && out.length < max; page++) {
      const r = await this._sc(url, params);
      const raw = (r && r.collection) || [];
      for (const t of raw) if (t && t.kind !== 'playlist' && t.id) out.push(scTrack(t));
      // Следующая страница — по курсору из next_href (offset там не число, а дата и id).
      const next = r && typeof r.next_href === 'string' ? r.next_href : '';
      if (!raw.length || !next.startsWith(`${first}?`)) break;
      url = next.replace(/([?&])client_id=[^&]*&?/, '$1').replace(/[?&]$/, '');
      params = {};
    }
    return out.slice(0, max);
  }

  async scStream(id) {
    const t = await this._sc(`${this.ep.scApi}/tracks/${encodeURIComponent(String(id))}`);
    const meta = scTrack(t);
    const tc = pickTranscoding((t.media && t.media.transcodings) || []);
    if (meta.drm) throw new SourceError('Этот трек SoundCloud защищён (DRM) — его играет только официальный плеер SoundCloud. Попробуйте YouTube или Spotify', { code: 'sc-drm' });
    if (!tc || t.policy === 'BLOCK') throw new SourceError('SoundCloud не даёт слушать этот трек в вашей стране', { code: 'sc-blocked' });
    const r = await this._sc(tc.url, { track_authorization: t.track_authorization || undefined });
    if (!r || !r.url) throw new SourceError('SoundCloud не отдал ссылку на поток', { code: 'sc-no-url' });
    const mime = String(tc.format.mime_type || 'audio/mpeg');
    const preview = !!tc.snipped || t.policy === 'SNIP';
    const base = { source: 'soundcloud', track: meta, mime, preview, duration: meta.duration };
    if (tc.format.protocol === 'progressive') return { ...base, kind: 'progressive', url: r.url };
    let pl = parseM3u8(await this._text(r.url), r.url);
    if (!pl.segments.length && pl.variants.length) pl = parseM3u8(await this._text(pl.variants[0]), pl.variants[0]);
    if (pl.encrypted) throw new SourceError('Поток SoundCloud зашифрован — этот трек проиграть нельзя', { code: 'sc-encrypted' });
    if (!pl.segments.length) throw new SourceError('SoundCloud отдал пустой плейлист', { code: 'sc-empty' });
    return { ...base, kind: 'hls', init: pl.init, segments: pl.segments, duration: Math.round(pl.duration * 1000) || meta.duration };
  }

  // ---------- Spotify ----------

  async spToken(force = false) {
    if (!force && this._sp && this._sp.exp - Date.now() > 60000) return this._sp.token;
    if (this._spPending) return this._spPending;
    this._spPending = (async () => {
      const html = await this._text(`${this.ep.spEmbed}${SP_TOKEN_TRACK}`);
      const m = html.match(/"accessToken"\s*:\s*"([^"]+)"/);
      if (!m) throw new SourceError('Spotify не отдал ключ для поиска — возможно, сайт изменился', { code: 'sp-no-token' });
      const e = html.match(/"accessTokenExpirationTimestampMs"\s*:\s*(\d+)/);
      this._sp = { token: m[1], exp: e ? Number(e[1]) : Date.now() + 20 * 60000 };
      return this._sp.token;
    })().finally(() => {
      this._spPending = null;
    });
    return this._spPending;
  }

  async _spApi(path, params) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.spToken(attempt > 0);
      const res = await this._fetch(withQs(`${this.ep.spApi}${path}`, params), { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } });
      if (res.status === 401 && attempt === 0) {
        this._sp = null;
        continue;
      }
      if (!res.ok) throw httpError('spotify', res.status);
      return res.json();
    }
    throw httpError('spotify', 401);
  }

  async spSearch(q, limit = 20, offset = 0) {
    const r = await this._spApi('/search', { q: String(q || '').slice(0, 200), type: 'track', limit: Math.min(50, limit), offset: Math.max(0, Math.min(950, Number(offset) || 0)) || undefined });
    return ((r && r.tracks && r.tracks.items) || []).filter((t) => t && t.id).map(spTrack);
  }

  /** Ссылка на 30-секундный фрагмент трека Spotify (mp3) или ''. */
  async spPreview(id) {
    const html = await this._text(`${this.ep.spEmbed}${encodeURIComponent(String(id))}`);
    const m = html.match(/"audioPreview"\s*:\s*\{\s*"url"\s*:\s*"([^"]+)"/);
    return m ? m[1].replace(/\\u002F/g, '/') : '';
  }

  // ---------- YouTube ----------

  async _yt(path, body, client) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (client && client.ua) {
      headers['User-Agent'] = client.ua;
      headers['X-YouTube-Client-Name'] = client.id;
      headers['X-YouTube-Client-Version'] = client.version;
    }
    const res = await this._fetch(`${this.ep.ytApi}/${path}?prettyPrint=false`, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!res.ok) throw httpError('youtube', res.status);
    return res.json();
  }

  async ytSearch(q, limit = 20) {
    const r = await this._yt('search', {
      context: { client: { ...YT_WEB_CLIENT, hl: 'ru', gl: 'RU' } },
      query: String(q || '').slice(0, 200),
      params: 'EgIQAQ==', // только видео
    });
    const seen = new Set();
    return ytRenderers(r)
      .map(ytTrack)
      .filter((t) => t.id && !seen.has(t.id) && seen.add(t.id) && !t.blocked)
      .slice(0, Math.min(50, limit));
  }

  async ytPlayer(id) {
    const vid = String(id || '');
    if (!/^[A-Za-z0-9_-]{11}$/.test(vid)) throw new SourceError('Неверный адрес ролика YouTube', { code: 'bad-link' });
    let lastErr = null;
    for (const c of YT_PLAYER_CLIENTS) {
      let r;
      try {
        r = await this._yt('player', {
          context: { client: { clientName: c.name, clientVersion: c.version, ...c.extra, hl: 'ru', gl: 'RU' } },
          videoId: vid,
          contentCheckOk: true,
          racyCheckOk: true,
        }, c);
      } catch (e) {
        lastErr = e;
        continue;
      }
      const ps = (r && r.playabilityStatus) || {};
      if (ps.status && ps.status !== 'OK') {
        const why = String(ps.reason || (JSON.stringify(ps.errorScreen || {}).match(/"text":"([^"]{4,120})"/) || [])[1] || ps.status);
        const bot = ps.status === 'LOGIN_REQUIRED' && /бот|bot/i.test(why);
        lastErr = new SourceError(bot
          ? 'YouTube просит войти в аккаунт, чтобы подтвердить, что вы не бот. Так бывает с VPN и общими адресами — попробуйте другую площадку или другую сеть'
          : `YouTube не даёт включить ролик: ${why}`, { code: bot ? 'yt-bot-check' : 'yt-unplayable' });
        if (!bot && ps.status !== 'LOGIN_REQUIRED') break;
        continue;
      }
      if (!ytPickAudio((r.streamingData || {}).adaptiveFormats)) {
        lastErr = new SourceError('YouTube не отдал звуковую дорожку этого ролика', { code: 'yt-no-audio' });
        continue;
      }
      return r;
    }
    throw lastErr || new SourceError('YouTube не ответил', { code: 'yt-unplayable' });
  }

  async ytStream(id) {
    const r = await this.ytPlayer(id);
    const meta = ytTrackFromDetails(r.videoDetails || { videoId: id });
    const f = ytPickAudio((r.streamingData || {}).adaptiveFormats);
    if (!f) throw new SourceError('YouTube не отдал звуковую дорожку этого ролика', { code: 'yt-no-audio' });
    const mime = String(f.mimeType || 'audio/mp4').split(';')[0];
    const duration = Number(f.approxDurationMs) || meta.duration;
    return { source: 'youtube', kind: 'progressive', url: f.url, mime, preview: false, duration, track: { ...meta, duration } };
  }

  /** Клип для фона в полноэкранном режиме (трек звучит с YouTube): ссылка на видеодорожку без звука. */
  async ytVideo(id) {
    const r = await this.ytPlayer(id);
    const sd = r.streamingData || {};
    const f = ytPickVideo(sd.adaptiveFormats, sd.formats);
    if (!f) throw new SourceError('YouTube не отдал видео этого ролика', { code: 'yt-no-video' });
    return {
      url: f.url,
      mime: String(f.mimeType || 'video/mp4').split(';')[0],
      width: Number(f.width) || 0,
      height: Number(f.height) || 0,
    };
  }

  // ---------- Хит-парады (главная гостевого режима) ----------

  async _ytm(path, body) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': BROWSER_UA };
    const res = await this._fetch(`${this.ep.ytmApi}/${path}?prettyPrint=false`, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!res.ok) throw httpError('youtube', res.status);
    return res.json();
  }

  /** «100 лучших клипов» YouTube для страны (ZZ — весь мир): { title, list }. Кэш — час. */
  async ytChart(country = 'ZZ') {
    const c = String(country || '').toUpperCase();
    const gl = /^[A-Z]{2}$/.test(c) ? c : 'ZZ';
    const key = `ytchart:${gl}`;
    const hit = this._catalog.get(key);
    if (hit && Date.now() - hit.at < CHART_TTL) return hit.value;
    const context = { client: { ...YTM_CLIENT, hl: 'ru', gl: gl === 'ZZ' ? 'US' : gl } };
    const page = await this._ytm('browse', { context, browseId: 'FEmusic_charts', formData: { selectedValues: [gl] } });
    const lists = ytFindAll(page, 'musicTwoRowItemRenderer')
      .map((r) => ({ title: runsText(r.title), id: String((r.navigationEndpoint && r.navigationEndpoint.browseEndpoint && r.navigationEndpoint.browseEndpoint.browseId) || '') }))
      .filter((x) => x.id.startsWith('VL'));
    const pick = lists.find((x) => /100/.test(x.title)) || lists[lists.length - 1];
    if (!pick) throw new SourceError('YouTube не отдал хит-парад для этой страны', { code: 'yt-no-chart' });
    const pl = await this._ytm('browse', { context, browseId: pick.id });
    const seen = new Set();
    const list = ytFindAll(pl, 'musicResponsiveListItemRenderer')
      .map(ytmChartTrack)
      .filter((t) => t.id && !seen.has(t.id) && seen.add(t.id))
      .slice(0, 100);
    if (!list.length) throw new SourceError('Хит-парад YouTube пуст — попробуйте позже', { code: 'yt-no-chart' });
    const value = { title: pick.title, country: gl, list };
    this._catalog.set(key, { at: Date.now(), value });
    return value;
  }

  /** «В тренде» на SoundCloud: { title, list }. Кэш — час. */
  async scTrending(limit = 50) {
    const key = `sctrend:${limit}`;
    const hit = this._catalog.get(key);
    if (hit && Date.now() - hit.at < CHART_TTL) return hit.value;
    const r = await this._sc(`${this.ep.scApi}/charts`, { kind: 'trending', genre: 'soundcloud:genres:all-music', limit: Math.max(1, Math.min(100, limit)), linked_partitioning: 1, app_locale: 'en' });
    const list = ((r && r.collection) || [])
      .map((x) => x && (x.track || x))
      .filter((t) => t && t.kind !== 'playlist' && t.id)
      .map(scTrack)
      .filter((t) => !t.blocked);
    const value = { title: 'В тренде на SoundCloud', list };
    this._catalog.set(key, { at: Date.now(), value });
    return value;
  }

  /** Хит-парад площадки: youtube — { country }, soundcloud — { limit }. */
  async chart(source, opts = {}) {
    const o = opts || {};
    if (source === 'youtube') return this.ytChart(o.country);
    if (source === 'soundcloud') return this.scTrending(o.limit || 50);
    throw new SourceError(`Неизвестный источник: ${source}`, { code: 'bad-source' });
  }

  // ---------- Ссылки ----------

  /** Трек по ссылке: SoundCloud, Spotify, YouTube или прямой адрес аудиофайла. Возвращает список (обычно из одного трека). */
  async resolve(input) {
    const s = String(input || '').trim();
    if (!s) throw new SourceError('Вставьте ссылку на трек', { code: 'bad-link' });
    let m = s.match(/(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/|spotify:track:)([A-Za-z0-9]{22})/);
    if (m) return [spTrack(await this._spApi(`/tracks/${m[1]}`))];
    m = s.match(/(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
    if (m) {
      const id = m[1];
      // Название берём из плеера; если YouTube просит подтвердить, что вы не бот, — хотя бы из поиска.
      const r = await this.ytPlayer(id).catch((e) => e);
      if (!(r instanceof Error)) return [ytTrackFromDetails(r.videoDetails || { videoId: id })];
      const hit = (await this.ytSearch(id, 5).catch(() => [])).find((x) => x.id === id);
      if (hit) return [hit];
      throw r;
    }
    if (/^https?:\/\/(?:(?:www|m)\.)?soundcloud\.com\/|^https?:\/\/on\.soundcloud\.com\//i.test(s)) {
      const r = await this._sc(`${this.ep.scApi}/resolve`, { url: s });
      if (r && r.kind === 'track') return [scTrack(r)];
      if (r && r.kind === 'playlist') {
        const list = (r.tracks || []).filter((t) => t && t.title && t.media).map(scTrack);
        if (list.length) return list;
      }
      throw new SourceError('По этой ссылке SoundCloud не трек', { code: 'not-track' });
    }
    if (/^https?:\/\//i.test(s)) {
      let u;
      try {
        u = new URL(s);
      } catch {
        throw new SourceError('Неверная ссылка', { code: 'bad-link' });
      }
      // Ссылки на сам компьютер (localhost, 127.x, ::1) и служебные link-local адреса (169.254.x) не открываем:
      // главный процесс не должен ходить к локальным службам по чужой ссылке. Адреса домашней сети (NAS) — можно.
      if (isLoopbackHost(u.hostname)) throw new SourceError('Ссылки на этот компьютер (localhost, 127.0.0.1) не поддерживаются', { code: 'bad-link' });
      const res = await this._fetch(s, { headers: { Range: 'bytes=0-1', Accept: 'audio/*,*/*' } });
      const ct = String(res.headers.get('content-type') || '').toLowerCase();
      try {
        if (res.body && typeof res.body.cancel === 'function') res.body.cancel();
      } catch {
        /* ignore */
      }
      if (!res.ok && res.status !== 206) throw new SourceError(`Файл по ссылке не открылся (HTTP ${res.status})`, { code: 'http', status: res.status });
      const byName = /\.(?:mp3|m4a|aac|ogg|oga|opus|flac|wav|webm|weba)(?:$|[?#])/i.test(u.pathname);
      if (!/^audio\/|^video\/(?:mp4|webm|ogg)|application\/ogg/.test(ct) && !byName) {
        throw new SourceError('По ссылке не аудиофайл. Подходят ссылки на трек SoundCloud, Spotify, YouTube или на файл MP3, M4A, OGG, FLAC, WAV', { code: 'not-audio' });
      }
      let name = '';
      try {
        name = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
      } catch {
        name = u.pathname.split('/').pop() || '';
      }
      name = name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_+]+/g, ' ').trim() || 'Трек по ссылке';
      const parts = name.split(/\s+[-–—]\s+/);
      return [{
        source: 'url',
        id: s,
        title: parts.length >= 2 ? parts.slice(1).join(' - ') : name,
        artist: parts.length >= 2 ? parts[0] : u.host,
        duration: 0,
        cover: '',
        url: s,
        mime: ct.split(';')[0] || '',
      }];
    }
    throw new SourceError('Не понял ссылку. Подходят ссылки на трек SoundCloud, Spotify, YouTube, Яндекс Музыки или на аудиофайл', { code: 'bad-link' });
  }

  // ---------- Подмены сообщества: текстовый файл из открытого репозитория GitHub ----------

  async githubText(url) {
    const s = String(url || '');
    if (!/^https:\/\/(raw\.githubusercontent\.com|gist\.githubusercontent\.com)\//i.test(s)) {
      throw new SourceError('Список подмен можно брать только с raw.githubusercontent.com', { code: 'bad-args' });
    }
    const res = await this._fetch(s, { headers: { Accept: 'text/plain,*/*', 'Cache-Control': 'no-cache' } });
    if (!res.ok) throw new SourceError(res.status === 404 ? 'файл со списком не найден' : `GitHub ответил ${res.status}`, { code: 'http', status: res.status });
    return (await res.text()).slice(0, 2 * 1024 * 1024);
  }

  // ---------- Плейлисты других площадок (перенос в Яндекс Музыку) ----------

  /**
   * Плейлист или альбом по ссылке: Spotify, YouTube / YouTube Music, SoundCloud, Apple Music.
   * → { source, title, cover, url, tracks: [{ source, id, title, artist, artists, duration, cover, url }] }
   */
  async playlist(input) {
    const s = String(input || '').trim();
    let m = s.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|album)\/([A-Za-z0-9]{22})|spotify:(playlist|album):([A-Za-z0-9]{22})/);
    if (m) return this._spPlaylist(m[1] || m[3], m[2] || m[4], s);
    m = s.match(/[?&]list=([A-Za-z0-9_-]{10,})/);
    if (m && /youtube\.com|youtu\.be/i.test(s)) return this._ytPlaylist(m[1], s);
    if (/soundcloud\.com\//i.test(s)) return this._scPlaylist(s);
    if (/music\.apple\.com\//i.test(s)) return this._amPlaylist(s);
    throw new SourceError('Не понял ссылку. Подходят плейлисты и альбомы Spotify, YouTube, SoundCloud и Apple Music', { code: 'bad-link' });
  }

  async _spPlaylist(kind, id, url) {
    if (kind === 'album') {
      const a = await this._spApi(`/albums/${id}`);
      const tracks = [];
      let page = a.tracks;
      while (page) {
        for (const t of page.items || []) if (t && t.id) tracks.push(spTrack({ ...t, album: { name: a.name, images: a.images } }));
        if (!page.next || tracks.length >= 1000) break;
        page = await this._spApi(`/albums/${id}/tracks`, { offset: tracks.length, limit: 50 });
      }
      const img = (a.images || [])[0];
      return { source: 'spotify', title: String(a.name || 'Альбом Spotify'), cover: img ? img.url : '', url, tracks };
    }
    const p = await this._spApi(`/playlists/${id}`, { fields: 'name,images,tracks.total' });
    const tracks = [];
    for (let offset = 0; offset < 2000; offset += 100) {
      const r = await this._spApi(`/playlists/${id}/tracks`, { offset, limit: 100, fields: 'items(track(id,name,duration_ms,artists(name),album(name,images),external_urls,external_ids,explicit)),next' });
      for (const it of (r && r.items) || []) if (it && it.track && it.track.id) tracks.push(spTrack(it.track));
      if (!r || !r.next) break;
    }
    const img = (p.images || [])[0];
    return { source: 'spotify', title: String(p.name || 'Плейлист Spotify'), cover: img ? img.url : '', url, tracks };
  }

  async _ytPlaylist(listId, url) {
    let r = await this._yt('browse', { context: { client: { ...YT_WEB_CLIENT, hl: 'ru', gl: 'RU' } }, browseId: `VL${listId}` });
    const header = JSON.stringify((r && (r.header || r.metadata)) || {});
    const title = ((header.match(/"title":\{"simpleText":"([^"]+)"/) || header.match(/"title":"([^"]+)"/) || [])[1]) || 'Плейлист YouTube';
    const tracks = [];
    const seen = new Set();
    for (let page = 0; page < 20; page++) {
      const got = ytPlaylistItems(r);
      for (const v of got.items) {
        if (seen.has(v.videoId)) continue;
        seen.add(v.videoId);
        const t = ytTrack(v);
        if (!t.blocked || t.duration) tracks.push({ ...t, blocked: false });
      }
      if (!got.cont || tracks.length >= 1500) break;
      r = await this._yt('browse', { context: { client: { ...YT_WEB_CLIENT, hl: 'ru', gl: 'RU' } }, continuation: got.cont });
    }
    if (!tracks.length) throw new SourceError('YouTube не отдал треки этого плейлиста — возможно, он закрытый', { code: 'empty-playlist' });
    return { source: 'youtube', title: title.replace(/\\u0026/g, '&'), cover: tracks[0].cover, url, tracks };
  }

  async _scPlaylist(url) {
    const r = await this._sc(`${this.ep.scApi}/resolve`, { url });
    if (!r || r.kind !== 'playlist') throw new SourceError('По этой ссылке SoundCloud не плейлист и не альбом', { code: 'not-playlist' });
    const full = (r.tracks || []).filter((t) => t && t.title);
    const missing = (r.tracks || []).filter((t) => t && !t.title).map((t) => t.id);
    for (let i = 0; i < missing.length; i += 50) {
      const more = await this._sc(`${this.ep.scApi}/tracks`, { ids: missing.slice(i, i + 50).join(',') }).catch(() => []);
      full.push(...(Array.isArray(more) ? more : []));
    }
    const order = new Map((r.tracks || []).map((t, i) => [String(t.id), i]));
    full.sort((a, b) => (order.get(String(a.id)) || 0) - (order.get(String(b.id)) || 0));
    const tracks = full.map(scTrack);
    return { source: 'soundcloud', title: String(r.title || 'Плейлист SoundCloud'), cover: String(r.artwork_url || (tracks[0] && tracks[0].cover) || '').replace(/-(large|t\d+x\d+)\./, '-t500x500.'), url, tracks };
  }

  async _amPlaylist(url) {
    const html = await this._text(url, { 'User-Agent': BROWSER_UA, 'Accept-Language': 'ru,en;q=0.8' });
    const title = ((html.match(/<meta property="og:title" content="([^"]+)"/) || [])[1] || 'Плейлист Apple Music').replace(/&amp;/g, '&').replace(/ на Apple Music| on Apple Music/i, '');
    const cover = (html.match(/<meta property="og:image" content="([^"]+)"/) || [])[1] || '';
    const songs = [];
    for (const m of html.matchAll(/<script[^>]*type="application\/(?:ld\+)?json"[^>]*>([\s\S]*?)<\/script>/g)) {
      try {
        amSongs(JSON.parse(m[1]), songs);
      } catch {
        /* ignore */
      }
    }
    const seen = new Set();
    const tracks = songs.filter((x) => {
      const k = `${x.artist}|${x.title}`.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).map((x, i) => ({ source: 'applemusic', id: `am${i}`, title: x.title, artist: x.artist, artists: [x.artist], duration: x.duration, cover: '', url }));
    if (!tracks.length) throw new SourceError('Apple Music не отдал список треков — откройте плейлист для всех или вставьте список «Исполнитель - Трек»', { code: 'empty-playlist' });
    return { source: 'applemusic', title, cover, url, tracks };
  }

  // ---------- Общий интерфейс ----------

  async search(source, query, limit = 20, offset = 0) {
    if (source === 'spotify') return this.spSearch(query, limit, offset);
    if (source === 'soundcloud') return this.scSearch(query, limit, offset);
    if (source === 'youtube') return this.ytSearch(query, limit);
    throw new SourceError(`Неизвестный источник: ${source}`, { code: 'bad-source' });
  }

  /** Страница результатов поиска: { list, more }. У YouTube — только первая страница. */
  async searchPage(source, query, limit = 20, offset = 0) {
    if (source === 'soundcloud') return this.scSearchPage(query, limit, offset);
    if (source === 'youtube') return { list: offset ? [] : await this.ytSearch(query, limit), more: false };
    const list = await this.search(source, query, limit, offset);
    return { list, more: list.length >= limit && offset + limit < 1000 };
  }

  /** Лучший кандидат на месте трека want = { title, artist, artists, duration } или null. */
  async find(source, want, { ranked = false } = {}) {
    const w = want || {};
    const artist = (w.artists && w.artists[0]) || String(w.artist || '').split(',')[0] || '';
    const q = `${artist} ${w.title || ''}`.trim();
    let list = rankCandidates(w, await this.search(source, q, 20));
    if (!goodMatch(list[0]) && w.title && source !== 'spotify') {
      const more = rankCandidates(w, await this.search(source, w.title, 20).catch(() => []));
      const seen = new Set(list.map((x) => x.id));
      list = list.concat(more.filter((x) => !seen.has(x.id))).sort((a, b) => b.match.score - a.match.score);
    }
    if (ranked) return list.slice(0, 20);
    return goodMatch(list[0]) ? list[0] : null;
  }

  /**
   * Как проиграть внешний трек: { kind: 'progressive', url } или { kind: 'hls', init, segments, mime }.
   * Для Spotify звук ищется на SoundCloud, а если не нашёлся — 30-секундный фрагмент.
   */
  async stream(ref) {
    const r = ref || {};
    if (r.source === 'soundcloud') return this.scStream(r.id);
    if (r.source === 'youtube') return this.ytStream(r.id);
    if (r.source === 'url') {
      const url = String(r.url || r.id || '');
      if (!/^https?:\/\//i.test(url)) throw new SourceError('Неверная ссылка на файл', { code: 'bad-link' });
      return { source: 'url', kind: 'progressive', url, mime: r.mime || '', preview: false, duration: Number(r.duration) || 0, track: null };
    }
    if (r.source === 'spotify') {
      let err = null;
      try {
        const sc = r.audioId ? { id: r.audioId } : await this.find('soundcloud', { title: r.title, artist: r.artist, artists: r.artists, duration: r.duration });
        if (sc) return { ...(await this.scStream(sc.id)), via: 'soundcloud' };
      } catch (e) {
        err = e;
      }
      const url = (await this.spPreview(r.id).catch(() => '')) || r.previewUrl || '';
      if (url) return { source: 'spotify', kind: 'progressive', url, mime: 'audio/mpeg', preview: true, duration: 30000, track: null };
      throw err || new SourceError('Полной версии этого трека нет на SoundCloud, а Spotify не дал даже фрагмент', { code: 'sp-no-audio' });
    }
    throw new SourceError(`Неизвестный источник: ${r.source}`, { code: 'bad-source' });
  }

  /** Треки исполнителя на платформе (для раздела «Нет в Яндекс Музыке»). Кэш — 10 минут. */
  async artistCatalog(source, name, limit = 50) {
    const n = String(name || '').trim();
    if (!n) return [];
    const key = `${source}:${skel(n)}:${limit}`;
    const hit = this._catalog.get(key);
    if (hit && Date.now() - hit.at < 10 * 60000) return hit.list;
    const list = await this._artistCatalog(source, n, limit);
    this._catalog.set(key, { at: Date.now(), list });
    if (this._catalog.size > 40) this._catalog.delete(this._catalog.keys().next().value);
    return list;
  }

  async _artistCatalog(source, n, limit) {
    let list;
    if (source === 'spotify') {
      list = await this.spSearch(`artist:"${n.replace(/"/g, '')}"`, Math.min(50, limit)).catch(() => []);
      if (!list.length) list = await this.spSearch(n, Math.min(50, limit));
      return list.filter((t) => (t.artists || [t.artist]).some((a) => similarity(n, a) >= 0.8));
    }
    if (source === 'soundcloud') {
      // Поиск по имени находит далеко не всё: добавляем треки с аккаунта самого исполнителя.
      const [found, user] = await Promise.all([
        this.scSearchWide(n, Math.min(100, Math.max(50, limit))),
        this.scArtistUser(n).catch(() => null),
      ]);
      const own = user ? await this.scUserTracks(user.id, 200).catch(() => []) : [];
      const ownIds = new Set(own.map((t) => t.id));
      list = own.concat(found.filter((t) => !ownIds.has(t.id)));
      return list.filter((t) => !t.blocked && (ownIds.has(t.id) || similarity(n, t.artist) >= 0.75 || similarity(n, t.uploader) >= 0.75 || similarity(n, String(t.title).split(/\s+[-–—]\s+/)[0]) >= 0.8));
    }
    if (source === 'youtube') {
      list = await this.ytSearch(n, Math.min(40, limit));
      return list.filter((t) => similarity(n, t.artist) >= 0.75 || similarity(n, String(t.rawTitle || t.title).split(/\s+[-–—]\s+/)[0]) >= 0.8);
    }
    throw new SourceError(`Неизвестный источник: ${source}`, { code: 'bad-source' });
  }

  /**
   * Варианты для окна «Подменить трек…»: результаты поиска (с оценкой совпадения) и треки исполнителя
   * той же длительности, но с другим названием — так находится оригинал переименованного трека.
   */
  async suggest(source, query, want, opts = {}) {
    const w = want || {};
    const size = source === 'youtube' ? 25 : 40;
    const page = Math.max(0, Math.min(20, Number(opts && opts.page) || 0));
    const artist = (w.artists && w.artists[0]) || String(w.artist || '').split(',')[0];
    // Треки исполнителя ищем параллельно с поиском; на следующих страницах — только результаты поиска.
    const catalog = page === 0 && artist && w.duration ? this.artistCatalog(source, artist, 50).catch(() => []) : null;
    const found = await this.searchPage(source, query, size, page * size);
    let list = found.list;
    if (source === 'soundcloud' && page === 0) {
      // Кириллический запрос ищем и латиницей — на SoundCloud почти все названия в транслите.
      const alt = translitQuery(query);
      if (alt && alt !== norm(query)) {
        const extra = await this.scSearch(alt, size).catch(() => []);
        const have = new Set(list.map((t) => t.id));
        list = list.concat(extra.filter((t) => !have.has(t.id)));
      }
    }
    const results = rankCandidates(w, list);
    const more = !!found.more;
    if (!catalog) return { results, sameLength: [], more };
    const tol = source === 'spotify' ? 2000 : source === 'youtube' ? 4000 : 3000;
    const sameLength = rankCandidates(w, await catalog)
      .filter((x) => x.duration && Math.abs(x.duration - w.duration) <= tol && x.match.title < 0.6 && !EXTRA_WORDS.test(x.title))
      .sort((a, b) => Math.abs(a.duration - w.duration) - Math.abs(b.duration - w.duration))
      .slice(0, 3);
    const seen = new Set(sameLength.map((x) => x.id));
    return { results: results.filter((x) => !seen.has(x.id)), sameLength, more };
  }

  /**
   * Чего нет у исполнителя в Яндекс Музыке. yandex — [{ id, title, version, duration }].
   * missing — треки платформы без пары в Яндексе (повторы, копии, ремиксы и «slowed» отброшены);
   * renamed — пары «трек платформы ↔ трек Яндекса» с той же длительностью и другим названием
   * (только для Spotify: там полный каталог, у SoundCloud совпадения по длительности случайны).
   */
  async artistMissing(source, name, yandex) {
    const ya = (Array.isArray(yandex) ? yandex : []).map((t) => ({
      id: String(t.id),
      title: String(t.title || ''),
      full: `${t.title || ''}${t.version ? ` ${t.version}` : ''}`,
      duration: Number(t.duration) || 0,
    }));
    const cat = await this.artistCatalog(source, name, 50);
    const groups = new Map();
    for (const x of cat) {
      if (EXTRA_WORDS.test(x.title)) continue;
      const parts = String(x.title).split(/\s+[-–—]\s+/);
      const core = parts.length >= 2 && similarity(name, parts[0]) >= 0.8 ? parts.slice(1).join(' - ') : x.title;
      const k = skel(core);
      if (!k) continue;
      const prev = groups.get(k);
      const better = !prev || (prev.preview && !x.preview) || (prev.preview === x.preview && (x.plays || 0) > (prev.plays || 0));
      if (better) groups.set(k, { ...x, core });
    }
    const ext = [...groups.values()];
    const known = (core) => ya.some((t) => similarity(t.title, core) >= 0.8 || similarity(t.full, core) >= 0.8);
    const unexplained = ya.filter((t) => t.duration && !ext.some((x) => similarity(t.title, x.core) >= 0.8 || similarity(t.full, x.core) >= 0.8));
    const missing = [];
    const pairs = [];
    for (const x of ext) {
      if (known(x.core)) continue;
      if (source === 'spotify' && x.duration) {
        for (const t of unexplained) {
          const d = Math.abs(t.duration - x.duration);
          if (d <= 1500) pairs.push({ x, t, d });
        }
      }
      missing.push(x);
    }
    // Каждый трек Яндекса — в паре не больше одного раза, сначала самые точные совпадения.
    pairs.sort((a, b) => a.d - b.d);
    const usedYa = new Set();
    const usedExt = new Set();
    const renamed = [];
    for (const p of pairs) {
      if (usedYa.has(p.t.id) || usedExt.has(p.x.id)) continue;
      usedYa.add(p.t.id);
      usedExt.add(p.x.id);
      renamed.push({ ext: p.x, yandexId: p.t.id, delta: p.t.duration - p.x.duration });
    }
    return {
      source,
      // Сначала популярные (у SoundCloud есть число прослушиваний), порядок остальных — как нашлись.
      missing: missing.filter((x) => !usedExt.has(x.id)).sort((a, b) => (b.plays || 0) - (a.plays || 0)).slice(0, 60),
      renamed: renamed.slice(0, 10),
    };
  }

  // ---------- LRCLIB ----------

  async lrclibLyrics(meta) {
    const m = meta || {};
    const title = String(m.title || '').trim();
    const artist = String((m.artists && m.artists[0]) || m.artist || '').split(',')[0].trim();
    if (!title) return null;
    const headers = { Accept: 'application/json', 'Lrclib-Client': this.userAgent, 'User-Agent': this.userAgent };
    const dur = Math.round((Number(m.duration) || 0) / 1000);
    const pack = (x) => ({
      synced: String(x.syncedLyrics || ''),
      plain: String(x.plainLyrics || ''),
      instrumental: !!x.instrumental,
      source: 'LRCLIB',
      id: x.id,
      title: x.trackName || '',
      artist: x.artistName || '',
      duration: Math.round((Number(x.duration) || 0) * 1000),
    });
    if (dur && artist) {
      const res = await this._fetch(withQs(`${this.ep.lrclib}/get`, { track_name: title, artist_name: artist, album_name: m.album || undefined, duration: dur }), { headers });
      if (res.ok) {
        const x = await res.json().catch(() => null);
        if (x && (x.syncedLyrics || x.plainLyrics || x.instrumental)) return pack(x);
      } else if (res.status !== 404 && res.status !== 400) {
        throw httpError('lrclib', res.status);
      }
    }
    const res = await this._fetch(withQs(`${this.ep.lrclib}/search`, { track_name: title, artist_name: artist || undefined }), { headers });
    if (res.status === 404) return null;
    if (!res.ok) throw httpError('lrclib', res.status);
    const list = (await res.json().catch(() => [])) || [];
    const want = { title, artist, duration: dur * 1000 };
    let best = null;
    let bestScore = 0;
    for (const x of Array.isArray(list) ? list : []) {
      if (!x || !(x.syncedLyrics || x.plainLyrics)) continue;
      const s = scoreCandidate(want, { title: x.trackName, artist: x.artistName, duration: Math.round((Number(x.duration) || 0) * 1000) });
      if (s.title < 0.7 || (artist && s.artist < 0.6)) continue;
      const v = s.score + (x.syncedLyrics ? 0.05 : 0);
      if (v > bestScore) {
        best = x;
        bestScore = v;
      }
    }
    return best ? pack(best) : null;
  }

  // ---------- NetEase Cloud Music ----------

  async neteaseLyrics(meta) {
    const m = meta || {};
    const title = String(m.title || '').trim();
    const artist = String((m.artists && m.artists[0]) || m.artist || '').split(',')[0].trim();
    if (!title) return null;
    const headers = { Accept: 'application/json', Referer: 'https://music.163.com/', 'User-Agent': BROWSER_UA };
    const res = await this._fetch(withQs(`${this.ep.netease}/search/get`, { s: `${artist} ${title}`.trim().slice(0, 120), type: 1, limit: 12, offset: 0 }), { headers });
    if (!res.ok) throw httpError('netease', res.status);
    const j = await res.json().catch(() => null);
    const songs = ((j && j.result && j.result.songs) || []).filter((x) => x && x.id && x.name);
    const want = { title, artist, artists: m.artists, duration: Number(m.duration) || 0 };
    let best = null;
    for (const x of songs) {
      const c = { title: String(x.name), artist: (x.artists || x.ar || []).map((a) => a && a.name).filter(Boolean).join(', '), duration: Number(x.duration || x.dt) || 0 };
      const sc = scoreCandidate(want, c);
      // NetEase часто отдаёт однофамильцев и каверы — нужно точное совпадение названия и исполнителя.
      if (sc.title < 0.8 || (artist && sc.artist < 0.7)) continue;
      if (want.duration && c.duration && Math.abs(want.duration - c.duration) > 8000) continue;
      if (!best || sc.score > best.sc.score) best = { x, c, sc };
    }
    if (!best) return null;
    const lr = await this._fetch(withQs(`${this.ep.netease}/song/lyric`, { id: best.x.id, lv: 1, kv: 1, tv: -1 }), { headers });
    if (!lr.ok) throw httpError('netease', lr.status);
    const lj = await lr.json().catch(() => null);
    if (!lj || lj.nolyric || lj.uncollected) return null;
    const raw = String((lj.lrc && lj.lrc.lyric) || '');
    const pack = { source: 'NetEase', id: best.x.id, title: best.c.title, artist: best.c.artist, duration: best.c.duration };
    if (/纯音乐/.test(raw)) return { ...pack, synced: '', plain: '', instrumental: true };
    const lrc = raw.split(/\r?\n/).filter((l) => !NE_CREDIT.test(l)).join('\n');
    const synced = /\[\d{1,3}:\d{1,2}/.test(lrc) ? lrc : '';
    const plain = stripLrcText(lrc);
    if (!plain) return null;
    return { ...pack, synced, plain, instrumental: false };
  }

  // ---------- Тексты: все источники ----------

  /**
   * Текст песни из сторонних баз (без Яндекса): сначала синхронный текст подходящей длины,
   * иначе обычный. meta = { title, artist, artists, duration, album }; opts.only — один источник
   * ('lrclib' | 'netease'). Возвращает { synced, plain, instrumental, source, duration } или null.
   */
  async lyrics(meta, opts = {}) {
    const all = {
      lrclib: (x) => this.lrclibLyrics(x),
      netease: (x) => this.neteaseLyrics(x),
    };
    const only = opts && Object.prototype.hasOwnProperty.call(all, opts.only) ? opts.only : '';
    if (only) return all[only](meta);
    const dur = Number(meta && meta.duration) || 0;
    const fits = (r) => !dur || !r.duration || Math.abs(r.duration - dur) <= 4000;
    let plain = null;
    let synced = null; // синхронный текст другой версии (длина не совпала) — на крайний случай
    let instrumental = null;
    let lastErr = null;
    let answered = false;
    for (const key of ['lrclib', 'netease']) {
      let r;
      try {
        r = await all[key](meta);
        answered = true;
      } catch (e) {
        lastErr = e;
        continue;
      }
      if (!r) continue;
      if (r.synced && fits(r)) return r;
      if (r.synced && !synced) synced = r;
      if (r.instrumental && !r.plain && !instrumental) instrumental = r;
      if (!r.synced && r.plain && !plain) plain = r;
    }
    if (plain) return plain;
    if (synced) return synced;
    if (instrumental) return instrumental;
    if (!answered && lastErr) throw lastErr;
    return null;
  }
}

// ---------- Перевод текстов песен ----------

const LANG_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;

/**
 * Перевод строк через Google Translate (sl=auto). lines — массив строк (пустые не отправляются,
 * повторы — один раз), opts.to — язык перевода. Возвращает { lines, from, to }: переводы по порядку
 * и самый частый язык оригинала.
 */
ExternalSources.prototype.translate = async function translate(lines, opts = {}) {
  const to = String((opts && opts.to) || '');
  if (!LANG_RE.test(to)) throw new SourceError(`Неизвестный язык перевода: ${to}`, { code: 'bad-args' });
  const src = (Array.isArray(lines) ? lines : []).slice(0, 600).map((x) => String(x === null || x === undefined ? '' : x).slice(0, 600));
  const uniq = [...new Set(src.map((x) => x.trim()).filter(Boolean))];
  const batches = [];
  let cur = [];
  let size = 0;
  for (const x of uniq) {
    const n = encodeURIComponent(x).length + 3;
    if (cur.length && (size + n > 4800 || cur.length >= 100)) {
      batches.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(x);
    size += n;
  }
  if (cur.length) batches.push(cur);
  const out = new Map();
  const langs = new Map();
  for (const b of batches) {
    const res = await this._gtx(b, to);
    res.forEach(([tr, lang], i) => {
      out.set(b[i], tr);
      if (lang) langs.set(lang, (langs.get(lang) || 0) + b[i].length);
    });
  }
  const from = [...langs.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0])[0] || '';
  return { lines: src.map((x) => (x.trim() ? out.get(x.trim()) || '' : '')), from, to };
};

ExternalSources.prototype._gtx = async function _gtx(list, to) {
  const body = list.map((q) => `q=${encodeURIComponent(q)}`).join('&');
  let lastErr = null;
  for (const base of [this.ep.gtx, this.ep.gtx2]) {
    if (!base) continue;
    try {
      const res = await this._fetch(`${base}/t?client=gtx&sl=auto&tl=${encodeURIComponent(to)}&format=text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', Accept: 'application/json' },
        body,
      });
      if (!res.ok) throw httpError('translate', res.status);
      const j = await res.json();
      // sl=auto: [["перевод","ru"], …] (для одной строки бывает и просто ["перевод","ru"])
      const arr = list.length === 1 && Array.isArray(j) && typeof j[0] === 'string' ? [j] : j;
      if (!Array.isArray(arr) || arr.length !== list.length) throw new SourceError('Переводчик ответил непонятно', { code: 'bad-response' });
      return arr.map((x) => (Array.isArray(x) ? [String(x[0] === null || x[0] === undefined ? '' : x[0]), String(x[1] || '')] : [String(x === null || x === undefined ? '' : x), '']));
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new SourceError('Переводчик недоступен', { code: 'unavailable' });
};

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return String(url).slice(0, 40);
  }
}

module.exports = { ExternalSources, SourceError, METHODS, SOURCES, similarity, scoreCandidate, rankCandidates, goodMatch, parseM3u8, norm, skel, endpointsFor };
