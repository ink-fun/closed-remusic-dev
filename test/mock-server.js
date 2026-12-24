'use strict';

/*
 * Локальный HTTPS-мок API Яндекс Музыки и OAuth Яндекса — только для автотестов.
 * Запуск: node test/mock-server.js  (порт MOCK_PORT, по умолчанию 8443)
 */

const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const D = require('./mock-data');

const PORT = Number(process.env.MOCK_PORT || 8443);
const TOKEN = 'mock-token';
// Сценарии «из-за рубежа»: токен рабочий, но API Музыки ограничено регионом.
const REGION_TOKEN = 'mock-region-token'; // все запросы к API Музыки → 451
const NOUID_TOKEN = 'mock-nouid-token'; // account/status без uid (как за рубежом), остальное работает
const ID_TOKENS = new Set([TOKEN, REGION_TOKEN, NOUID_TOKEN]);
const SIGN_SALT = 'XGRlBW9FXlekgbPrRHuSiA';
const LYRICS_SIGN_KEY = 'p93jhgh689SBReK6ghtw62';
const DEVICE_PENDING_POLLS = Number(process.env.MOCK_DEVICE_PENDING || 2);
const AUDIO_DIR = path.join(__dirname, 'audio');

const stats = { requests: 0, routes: {}, playAudio: [], feedback: [], mp3: 0, mp3Ranges: 0, signErrors: 0, settings3: [], devicePolls: 0, unauthorized: 0, region: 0 };
const deviceCodes = new Map();
const stationCursor = new Map();
let waveSettings = { moodEnergy: 'all', diversity: 'default', language: 'any' };

// ---------- Утилиты ----------

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');
const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const data = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': isBuf ? 'application/octet-stream' : typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    ...headers,
  });
  res.end(data);
}

const wrap = (result) => ({ invocationInfo: { hostname: 'mock', 'req-id': crypto.randomUUID(), 'exec-duration-millis': 1 }, result });
const ok = (res, result) => send(res, 200, wrap(result));
const fail = (res, status, name, message) => send(res, status, { invocationInfo: { hostname: 'mock' }, error: { name, message } });

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const type = String(req.headers['content-type'] || '');
      if (type.includes('application/json')) {
        try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); }
      } else {
        resolve(Object.fromEntries(new URLSearchParams(raw)));
      }
    });
  });
}

const splitIds = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
const trackKeyId = (k) => String(k).split(':')[0];

// ---------- Картинки ----------

function coverSvg(seed, size) {
  const h = D.hash(seed);
  const h1 = h % 360;
  const h2 = (h1 + 35 + ((h >>> 9) % 110)) % 360;
  const style = (h >>> 5) % 5;
  const label = D.COVER_LABELS[seed];
  const isArtist = seed.startsWith('artist-');
  const s1 = 55 + ((h >>> 12) % 25);
  const parts = [];
  parts.push(`<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h1},${s1}%,${54 + ((h >>> 3) % 10)}%)"/><stop offset="1" stop-color="hsl(${h2},${s1 - 10}%,${20 + ((h >>> 7) % 12)}%)"/></linearGradient>`
    + `<filter id="b" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="9"/></filter>`
    + `<linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.45" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.55"/></linearGradient></defs>`);
  parts.push('<rect width="100" height="100" fill="url(#g)"/>');
  const r = (n, m) => (h >>> n) % m;
  if (isArtist || style === 0) {
    for (let i = 0; i < 4; i++) {
      const hue = (h1 + i * 47) % 360;
      parts.push(`<circle cx="${15 + r(i * 3, 70)}" cy="${15 + r(i * 3 + 7, 70)}" r="${18 + r(i * 2 + 1, 18)}" fill="hsl(${hue},80%,${60 + i * 5}%)" opacity="0.55" filter="url(#b)"/>`);
    }
    if (isArtist) {
      parts.push('<circle cx="50" cy="40" r="17" fill="#000" opacity="0.28"/><path d="M18 100 C20 72 34 62 50 62 C66 62 80 72 82 100 Z" fill="#000" opacity="0.28"/>');
    }
  } else if (style === 1) {
    const cx = 30 + r(4, 40);
    const cy = 30 + r(8, 40);
    for (let i = 1; i <= 7; i++) parts.push(`<circle cx="${cx}" cy="${cy}" r="${i * 9}" fill="none" stroke="#fff" stroke-opacity="${(0.5 - i * 0.05).toFixed(2)}" stroke-width="1.6"/>`);
    parts.push(`<circle cx="${cx}" cy="${cy}" r="5" fill="#fff" opacity="0.9"/>`);
  } else if (style === 2) {
    for (let i = 0; i < 6; i++) {
      const y = 22 + i * 11;
      const a = 6 + r(i, 8);
      parts.push(`<path d="M-5 ${y} C 15 ${y - a} 30 ${y - a} 50 ${y} S 85 ${y + a} 105 ${y}" fill="none" stroke="#fff" stroke-opacity="${(0.25 + i * 0.1).toFixed(2)}" stroke-width="2.2"/>`);
    }
  } else if (style === 3) {
    parts.push(`<circle cx="50" cy="${44 + r(4, 10)}" r="${24 + r(6, 8)}" fill="hsl(${(h1 + 180) % 360},90%,72%)" opacity="0.92"/>`);
    for (let i = 0; i < 5; i++) parts.push(`<rect x="0" y="${56 + i * 7}" width="100" height="${1.5 + i * 0.7}" fill="hsl(${h2},${s1 - 10}%,24%)" opacity="0.95"/>`);
    parts.push(`<rect x="0" y="86" width="100" height="14" fill="hsl(${h2},${s1 - 10}%,20%)" opacity="0.9"/>`);
  } else {
    for (let i = 0; i < 9; i++) {
      const x = r(i * 2, 100);
      const y = r(i * 2 + 5, 100);
      const sz = 10 + r(i + 3, 26);
      parts.push(`<polygon points="${x},${y} ${x + sz},${y + sz / 2} ${x},${y + sz}" fill="#fff" opacity="${(0.08 + (i % 4) * 0.07).toFixed(2)}"/>`);
    }
    parts.push(`<rect x="14" y="14" width="72" height="72" fill="none" stroke="#fff" stroke-opacity="0.35" stroke-width="1.2"/>`);
  }
  if (label) {
    const fs = label.length > 13 ? 9 : label.length > 9 ? 10.5 : 12;
    parts.push('<rect width="100" height="100" fill="url(#fade)"/>');
    parts.push(`<text x="9" y="88" font-family="Arial, 'Noto Sans', 'Liberation Sans', sans-serif" font-weight="700" font-size="${fs}" fill="#fff">${label}</text>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">${parts.join('')}</svg>`;
}

function starPoints(cx, cy, ro, ri) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const a = (Math.PI / 5) * i - Math.PI / 2;
    const rr = i % 2 ? ri : ro;
    pts.push(`${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`);
  }
  return pts.join(' ');
}

const GLYPHS = {
  wave: '<g fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"><path d="M14 34 C26 20 38 20 50 34 S74 48 86 34"/><path d="M14 52 C26 38 38 38 50 52 S74 66 86 52"/><path d="M14 70 C26 56 38 56 50 70 S74 84 86 70"/></g>',
  mic: '<rect x="39" y="14" width="22" height="42" rx="11" fill="#fff"/><path d="M28 46 a22 22 0 0 0 44 0" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"/><rect x="47" y="68" width="6" height="14" fill="#fff"/><rect x="35" y="80" width="30" height="6" rx="3" fill="#fff"/>',
  bolt: '<path d="M57 10 L24 56 H46 L40 90 L76 42 H54 Z" fill="#fff"/>',
  star: `<polygon points="${starPoints(50, 52, 36, 15)}" fill="#fff"/>`,
  pulse: '<polyline points="8,52 30,52 38,28 50,78 61,38 67,52 92,52" fill="none" stroke="#fff" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"/>',
  note: '<ellipse cx="38" cy="72" rx="13" ry="10" fill="#fff"/><rect x="45" y="20" width="6" height="52" fill="#fff"/><path d="M51 20 C66 24 74 31 74 46 C69 37 62 34 51 34 Z" fill="#fff"/>',
  moon: '<path d="M60 12 A38 38 0 1 0 88 64 A31 31 0 1 1 60 12 Z" fill="#fff"/>',
  headphones: '<path d="M20 62 V52 a30 30 0 0 1 60 0 V62" fill="none" stroke="#fff" stroke-width="7"/><rect x="14" y="56" width="18" height="28" rx="6" fill="#fff"/><rect x="68" y="56" width="18" height="28" rx="6" fill="#fff"/>',
  sun: '<circle cx="50" cy="50" r="17" fill="#fff"/><g stroke="#fff" stroke-width="6" stroke-linecap="round"><path d="M50 12 V22"/><path d="M50 78 V88"/><path d="M12 50 H22"/><path d="M78 50 H88"/><path d="M23 23 L30 30"/><path d="M70 70 L77 77"/><path d="M77 23 L70 30"/><path d="M30 70 L23 77"/></g>',
  drop: '<path d="M50 12 C50 12 24 45 24 63 A26 26 0 0 0 76 63 C76 45 50 12 50 12 Z" fill="#fff"/>',
  focus: '<circle cx="50" cy="50" r="33" fill="none" stroke="#fff" stroke-width="6"/><circle cx="50" cy="50" r="17" fill="none" stroke="#fff" stroke-width="6"/><circle cx="50" cy="50" r="5" fill="#fff"/>',
  run: '<g fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 26 L46 50 L22 74"/><path d="M52 26 L76 50 L52 74"/></g>',
  road: '<g fill="none" stroke="#fff" stroke-linecap="round"><path d="M28 88 L44 14 M72 88 L56 14" stroke-width="6"/><path d="M50 84 V74 M50 62 V54 M50 43 V37 M50 28 V24" stroke-width="4"/></g>',
  heart: '<path d="M50 82 C20 62 12 46 12 34 C12 22 21 14 31 14 C39 14 45 18 50 25 C55 18 61 14 69 14 C79 14 88 22 88 34 C88 46 80 62 50 82 Z" fill="#fff"/>',
};

function iconSvg(glyph, size) {
  const g = GLYPHS[glyph] || GLYPHS.note;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="-30 -30 160 160">${g}</svg>`;
}

// ---------- Аудио ----------

/** Подмена звука всех треков (сценарий beat: синтетические ударные с известными долями). */
const audioOverride = { file: '' };
// YouTube «проверка на бота»: apiBot — API плеера отвечает LOGIN_REQUIRED; pageCheck — странице ролика
// нужна «проверка» (cookie yrm_mock_pass); ad — перед роликом реклама с кнопкой «Пропустить».
const ytMock = { apiBot: false, pageCheck: false, ad: false };

function serveAudio(req, res, id) {
  const file = audioOverride.file || path.join(AUDIO_DIR, `${Number(id) % 8}.mp3`);
  const size = fs.statSync(file).size;
  const range = req.headers.range;
  const base = { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=60' };
  stats.mp3 += 1;
  if (range) {
    stats.mp3Ranges += 1;
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? Number(m[1]) : 0;
    let end = m && m[2] ? Number(m[2]) : size - 1;
    if (!m[1] && m[2]) {
      start = size - Number(m[2]);
      end = size - 1;
    }
    if (start >= size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    end = Math.min(end, size - 1);
    res.writeHead(206, { ...base, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...base, 'Content-Length': size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

// ---------- Тексты песен ----------

const LINES = [
  'Над городом медленно гаснут огни', 'И кто-то не спит, как и мы, в эти дни', 'Я помню твой голос сквозь шум поездов',
  'Мы шли до рассвета без лишних слов', 'Снег на ресницах, и сердце в руках', 'Тёплый свет в окнах на всех этажах',
  'Если станет темно — я включу этот свет', 'Ты звонишь мне в ответ, но ответа всё нет', 'Пусть ветер поёт нам о том, что прошло',
  'Пусть завтра опять будет просто светло', 'Мы с тобой — два огня на холодном ветру', 'Я тебя никогда, никогда не сотру',
  'Эта ночь длиннее, чем целая жизнь', 'Только не отпускай, только держись', 'Кофе остыл, и на кухне рассвет',
  'Сколько бы зим ни прошло — тебя нет', 'Город шумит, но я слышу тебя', 'Мы были смелыми, честно любя',
  'Дорога уходит за край темноты', 'И в каждом окне отражаешься ты', 'Слышишь, как бьётся под курткой весна',
  'Нам не нужны никакие слова', 'Время замрёт на последнем шагу', 'Я без тебя всё равно не смогу',
];

function lyricLines(track) {
  const h = D.hash(track.id);
  const n = 14;
  const out = [];
  for (let i = 0; i < n; i++) out.push(LINES[(h + i * 5 + (i > 7 ? 3 : 0)) % LINES.length]);
  return out;
}

function lrcText(track) {
  const lines = lyricLines(track);
  const dur = track.durationMs / 1000;
  const startAt = 9;
  const step = Math.max(4, (dur - startAt - 18) / (lines.length + 2));
  const fmt = (t) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}`;
  const out = [`[ti:${track.title}]`, `[ar:${track.artists.map((a) => a.name).join(', ')}]`];
  let t = startAt;
  lines.forEach((l, i) => {
    if (i === 4 || i === 10) {
      out.push(`[${fmt(t)}]`);
      t += step;
    }
    out.push(`[${fmt(t)}]${l}`);
    t += step;
  });
  out.push(`[${fmt(Math.min(t, dur - 2))}]`);
  return out.join('\n');
}

const plainText = (track) => {
  const lines = lyricLines(track);
  return [lines.slice(0, 4).join('\n'), lines.slice(4, 10).join('\n'), lines.slice(10).join('\n')].join('\n\n');
};

// ---------- Бизнес-логика ----------

const isAvail = (t) => t && t.available !== false;
const liked = (id) => D.likes.tracks.includes(String(id));

function chartList(opt) {
  const pool = D.allTracks().filter(isAvail);
  const seed = opt === 'world' ? 'world' : 'russia';
  const boost = (t) => {
    const a = D.artistById.get(t.artists[0].id);
    return (a ? a.listeners : 0) / 4000000 + (t.albums[0].year === 2025 ? 0.35 : 0) + (D.hash(seed + t.id) % 1000) / 1000;
  };
  const sorted = pool.filter((t) => !t.version).sort((a, b) => boost(b) - boost(a)).slice(0, 30);
  const prog = ['same', 'up', 'down', 'new', 'up', 'same'];
  return sorted.map((t, i) => {
    const progress = prog[D.hash(seed + i + t.id) % prog.length];
    return { id: Number(t.id), track: t, chart: { position: i + 1, progress, listeners: 154000 - i * 3800, shift: progress === 'up' ? 1 + (i % 3) : progress === 'down' ? -1 - (i % 2) : 0 } };
  });
}

function stationPool(station) {
  const [type, tag] = String(station).split(':');
  const avail = D.allTracks().filter((t) => isAvail(t) && !D.likes.dislikes.includes(t.id));
  let pool = avail;
  if (type === 'user') {
    const s = waveSettings;
    const mood = { active: ['rock', 'rap', 'electronics'], fun: ['pop', 'electronics'], calm: ['ambient', 'jazz', 'lofi'], sad: ['indie', 'jazz'] }[s.moodEnergy];
    if (mood) pool = pool.filter((t) => mood.includes(t.albums[0].genre));
    if (s.language === 'without-words') pool = pool.filter((t) => D.NO_LYRICS_ARTISTS.has(t.artists[0].id));
    if (s.diversity === 'favorite') pool = pool.filter((t) => liked(t.id));
    if (s.diversity === 'discover') pool = pool.filter((t) => !liked(t.id));
    if (!pool.length) pool = avail;
  } else if (type === 'artist') {
    const ids = [Number(tag), ...(D.SIMILAR_ARTISTS[Number(tag)] || [])];
    pool = avail.filter((t) => ids.includes(t.artists[0].id));
  } else if (type === 'track') {
    const base = D.trackById.get(tag);
    pool = base ? avail.filter((t) => t.albums[0].genre === base.albums[0].genre || t.artists[0].id === base.artists[0].id) : avail;
  } else if (type === 'album') {
    const al = D.albumById.get(tag);
    pool = al ? avail.filter((t) => t.albums[0].genre === al.meta.genre) : avail;
  } else if (D.GENRE_OF_STATION[tag]) {
    pool = avail.filter((t) => D.GENRE_OF_STATION[tag].includes(t.albums[0].genre));
  }
  if (pool.length < 6) pool = avail;
  return pool.map((t) => [D.hash(`${station}|${t.id}`), t]).sort((a, b) => a[0] - b[0]).map(([, t]) => t);
}

function stationTracks(station, queueId) {
  const pool = stationPool(station);
  let cur = stationCursor.get(station) || 0;
  const out = [];
  let guard = 0;
  while (out.length < 5 && guard < pool.length * 2) {
    const t = pool[cur % pool.length];
    cur += 1;
    guard += 1;
    if (String(t.id) === String(queueId) || out.includes(t)) continue;
    out.push(t);
  }
  stationCursor.set(station, cur);
  const [type, tag] = String(station).split(':');
  return {
    id: { type, tag },
    sequence: out.map((t) => ({ type: 'track', track: t, liked: liked(t.id), trackParameters: { bpm: 90 + (D.hash(t.id) % 60), hue: D.hash(t.id) % 360, energy: 0.5 } })),
    batchId: `${station}.${crypto.randomBytes(4).toString('hex')}`,
    pumpkin: false,
  };
}

function searchAll(text, type, page) {
  const words = norm(text).split(/\s+/).filter(Boolean);
  const match = (s) => words.length > 0 && words.every((w) => norm(s).includes(w));
  const tracks = D.allTracks().filter((t) => match(`${t.title} ${t.version || ''} ${t.artists.map((a) => a.name).join(' ')}`))
    .sort((a, b) => Number(match(b.title)) - Number(match(a.title)));
  const artists = D.ARTISTS.filter((a) => match(a.name)).map((a) => artistFull(a.id));
  const albums = [...D.albumById.values()].map((r) => r.meta).filter((a) => match(`${a.title} ${a.artists.map((x) => x.name).join(' ')}`));
  const playlists = [...D.playlists.values()].filter((p) => p.owner.uid !== D.UID && match(`${p.title} ${p.description}`)).map(D.playlistMeta);
  const per = type === 'all' ? 10 : 10;
  const block = (arr, t) => ({ type: t, total: arr.length, perPage: per, order: 0, results: arr.slice(page * per, page * per + per) });
  const r = { text, misspellCorrected: false, nocorrect: false, searchRequestId: crypto.randomUUID(), page };
  if (type === 'all' || type === 'track') r.tracks = block(tracks, 'track');
  if (type === 'all' || type === 'artist') r.artists = block(artists, 'artist');
  if (type === 'all' || type === 'album') r.albums = block(albums, 'album');
  if (type === 'all' || type === 'playlist') r.playlists = block(playlists, 'playlist');
  if (type === 'all') {
    const q = norm(text).trim();
    const exactArtist = artists.find((a) => norm(a.name).includes(q));
    if (exactArtist) r.best = { type: 'artist', text, result: exactArtist };
    else if (albums.length) r.best = { type: 'album', text, result: albums[0] };
    else if (tracks.length) r.best = { type: 'track', text, result: tracks[0] };
    else if (playlists.length) r.best = { type: 'playlist', text, result: playlists[0] };
  }
  return r;
}

function artistFull(id) {
  const a = D.artistById.get(Number(id));
  if (!a) return null;
  const tracks = D.artistTracks(id);
  return {
    ...D.artistObj(a.id),
    counts: { tracks: tracks.length, directAlbums: D.albumsOfArtist(id).length, alsoAlbums: 1, alsoTracks: 0 },
    available: true,
    ratings: { week: 10 + (a.id * 7) % 90, month: 12 + (a.id * 5) % 80, day: 9 + (a.id * 3) % 100 },
    likesCount: a.likes,
    description: { text: a.desc, uri: '' },
    countries: ['RU'],
  };
}

function popularity(t) {
  return (D.hash(`pop${t.id}`) % 1000) + (t.version ? -500 : 0) + (t.albums[0].year === 2025 ? 200 : 0);
}

function artistBrief(id) {
  const a = D.artistById.get(Number(id));
  if (!a) return null;
  const tracks = D.artistTracks(id).filter((t) => t.artists[0].id === Number(id));
  const comp = D.albumById.get('201');
  const also = comp && comp.def.trackIds.some((tid) => (D.trackById.get(tid) || { artists: [] }).artists.some((x) => x.id === Number(id))) ? [comp.meta] : [];
  return {
    artist: artistFull(id),
    albums: D.albumsOfArtist(id).sort((x, y) => y.year - x.year),
    alsoAlbums: also,
    popularTracks: tracks.slice().sort((x, y) => popularity(y) - popularity(x)).slice(0, 10),
    similarArtists: (D.SIMILAR_ARTISTS[Number(id)] || []).map((sid) => artistFull(sid)),
    stats: { lastMonthListeners: a.listeners, lastMonthListenersDelta: 1200 },
    allCovers: [],
    concerts: [],
    videos: [],
    vinyls: [],
    hasPromotions: false,
    lastReleases: [],
    playlistIds: [],
  };
}

function likesLibrary(ids, kind) {
  return {
    library: {
      uid: D.UID,
      revision: D.likes.revision,
      playlistUuid: 'liked-uuid',
      tracks: ids.map((id, i) => {
        const t = D.trackById.get(id);
        return { id, albumId: t ? String(t.albums[0].id) : undefined, timestamp: new Date(Date.now() - (i + 1) * 3600e3 * (kind === 'dislikes' ? 50 : 9)).toISOString() };
      }),
    },
  };
}

function toggleList(list, ids, add) {
  for (const raw of ids) {
    const id = trackKeyId(raw);
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
    if (add) list.unshift(id);
  }
}

// ---------- Маршрутизация API ----------

const ANON_OK = [
  /^\/search$/, /^\/albums(?:\/\d+(?:\/with-tracks)?)?$/, /^\/artists\/\d+\/(?:brief-info|tracks|direct-albums)$/,
  /^\/landing3(?:\/chart(?:\/[a-z-]+)?)?$/, /^\/tracks$/, /^\/tracks\/[^/]+\/similar$/,
  /^\/rotor\/stations\/list$/, /^\/rotor\/station\/[^/]+\/(?:info|tracks)$/,
];

async function handleApi(req, res, p, q) {
  const auth = String(req.headers.authorization || '');
  if (auth === `OAuth ${REGION_TOKEN}`) {
    stats.region += 1;
    return fail(res, 451, 'Unavailable For Legal Reasons', 'Unavailable For Legal Reasons');
  }
  // Без токена настоящее API отвечает анонимно (так проверяет связь диагностика).
  if (!auth && p === '/account/status') {
    return ok(res, { account: { now: new Date().toISOString(), region: 225, serviceAvailable: true }, permissions: { until: '2030-01-01T00:00:00+03:00', values: ['landing-play'], default: ['landing-play'] } });
  }
  if (!auth && p === '/search/suggest') return ok(res, { best: null, suggestions: [] });
  if (auth === `OAuth ${NOUID_TOKEN}` && p === '/account/status') {
    return ok(res, { account: { now: new Date().toISOString(), region: 10000, serviceAvailable: false }, permissions: { until: '2030-01-01T00:00:00+03:00', values: ['landing-play'], default: ['landing-play'] } });
  }
  // Каталог без входа (гостевой режим): поиск, альбомы, исполнители, витрина, радио — как у настоящего API.
  const anonOk = !auth && ANON_OK.some((r) => r.test(p));
  if (anonOk) stats.anon = (stats.anon || 0) + 1;
  if (!anonOk && auth !== `OAuth ${TOKEN}` && auth !== `OAuth ${NOUID_TOKEN}`) {
    stats.unauthorized += 1;
    return fail(res, 401, 'session-expired', 'Your OAuth token is either expired or not valid');
  }
  const body = req.method === 'POST' ? await readBody(req) : {};
  let m;

  if (p === '/account/status') {
    return ok(res, {
      account: { now: new Date().toISOString(), uid: D.UID, login: 'ivan.petrov', region: 225, fullName: 'Иван Петров', secondName: 'Петров', firstName: 'Иван', displayName: 'Иван Петров', serviceAvailable: true, hostedUser: false, registeredAt: '2016-05-01T10:00:00+03:00' },
      permissions: { until: '2030-01-01T00:00:00+03:00', values: ['landing-play', 'feed-play', 'radio-play', 'mix-play'], default: ['landing-play'] },
      subscription: { hadAnySubscription: true, canStartTrial: false, mcdonalds: false },
      plus: { hasPlus: true, isTutorialCompleted: true },
      defaultEmail: 'ivan.petrov@example.com',
    });
  }

  if ((m = p.match(/^\/users\/(\d+)\/(likes|dislikes)\/tracks$/)) && req.method === 'GET') {
    return ok(res, likesLibrary(m[2] === 'likes' ? D.likes.tracks : D.likes.dislikes, m[2]));
  }
  if ((m = p.match(/^\/users\/(\d+)\/(likes|dislikes)\/tracks\/(add-multiple|remove)$/))) {
    const listName = m[2] === 'likes' ? 'tracks' : 'dislikes';
    toggleList(D.likes[listName], splitIds(body['track-ids']), m[3] === 'add-multiple');
    if (m[2] === 'dislikes' && m[3] === 'add-multiple') toggleList(D.likes.tracks, splitIds(body['track-ids']), false);
    D.likes.revision += 1;
    return ok(res, { revision: D.likes.revision });
  }
  if ((m = p.match(/^\/users\/(\d+)\/likes\/(albums|artists|playlists)$/))) {
    const kind = m[2];
    if (kind === 'albums') return ok(res, D.likes.albums.map((id) => ({ id: Number(id), timestamp: new Date().toISOString(), album: D.albumById.get(id).meta })));
    if (kind === 'artists') return ok(res, D.likes.artists.map((id) => artistFull(id)));
    return ok(res, D.likes.playlists.map((key) => {
      const pl = D.playlists.get(key);
      return pl ? { timestamp: new Date().toISOString(), playlist: D.playlistMeta(pl) } : null;
    }).filter(Boolean));
  }
  if ((m = p.match(/^\/users\/(\d+)\/likes\/(albums|artists|playlists)\/(add-multiple|remove)$/))) {
    const kind = m[2];
    const key = `${kind.slice(0, -1)}-ids`;
    const ids = splitIds(body[key]);
    if (!ids.length) return fail(res, 400, 'validate', `Parameter ${key} missing`);
    toggleList(D.likes[kind], ids, m[3] === 'add-multiple');
    return ok(res, 'ok');
  }

  if ((m = p.match(/^\/users\/(\d+)\/playlists\/list$/))) {
    const uid = Number(m[1]);
    return ok(res, [...D.playlists.values()].filter((x) => x.owner.uid === uid).map(D.playlistMeta));
  }
  if ((m = p.match(/^\/users\/(\d+)\/playlists\/create$/))) {
    const kinds = [...D.playlists.values()].filter((x) => x.owner.uid === D.UID).map((x) => x.kind);
    const kind = Math.max(1007, ...kinds) + 1;
    const pl = { owner: D.OWNER_ME, kind, title: String(body.title || 'Новый плейлист'), description: '', visibility: body.visibility || 'private', ids: [], revision: 1, created: new Date().toISOString(), modified: new Date().toISOString(), playlistUuid: crypto.randomUUID() };
    D.playlists.set(`${D.UID}:${kind}`, pl);
    return ok(res, D.playlistMeta(pl));
  }
  if ((m = p.match(/^\/users\/(\d+)\/playlists\/(\d+)\/(name|delete|change|visibility)$/))) {
    const key = `${m[1]}:${m[2]}`;
    const pl = D.playlists.get(key);
    if (!pl) return fail(res, 404, 'playlist-not-found', 'Playlist not found');
    if (Number(m[1]) !== D.UID) return fail(res, 403, 'forbidden', 'Not your playlist');
    if (m[3] === 'delete') {
      D.playlists.delete(key);
      return ok(res, 'ok');
    }
    if (m[3] === 'name') {
      pl.title = String(body.value || pl.title);
      pl.revision += 1;
      return ok(res, D.playlistMeta(pl));
    }
    if (m[3] === 'visibility') {
      pl.visibility = body.value === 'private' ? 'private' : 'public';
      return ok(res, D.playlistMeta(pl));
    }
    if (Number(body.revision) !== pl.revision) return fail(res, 412, 'wrong-revision', `Wrong revision ${body.revision}, expected ${pl.revision}`);
    let ops;
    try { ops = JSON.parse(body.diff || '[]'); } catch { return fail(res, 400, 'validate', 'Bad diff'); }
    for (const op of ops) {
      if (op.op === 'insert') {
        const at = Math.max(0, Math.min(Number(op.at) || 0, pl.ids.length));
        pl.ids.splice(at, 0, ...(op.tracks || []).map((t) => String(t.id)).filter((id) => D.trackById.has(id)));
      } else if (op.op === 'delete') {
        pl.ids.splice(Number(op.from), Number(op.to) - Number(op.from));
      }
    }
    pl.revision += 1;
    pl.modified = new Date().toISOString();
    return ok(res, D.playlistFull(pl));
  }
  if ((m = p.match(/^\/users\/(\d+)\/playlists\/(\d+)$/))) {
    const pl = D.playlists.get(`${m[1]}:${m[2]}`);
    if (!pl) return fail(res, 404, 'playlist-not-found', 'Playlist not found');
    return ok(res, D.playlistFull(pl));
  }

  if (p === '/tracks' && req.method === 'POST') {
    const ids = splitIds(body['track-ids']).map(trackKeyId);
    return ok(res, ids.map((id) => D.trackById.get(id)).filter(Boolean));
  }
  if ((m = p.match(/^\/tracks\/([^/]+)\/download-info$/))) {
    const id = trackKeyId(decodeURIComponent(m[1]));
    const t = D.trackById.get(id);
    if (!t) return fail(res, 404, 'not-found', 'Track not found');
    if (!isAvail(t)) return ok(res, []);
    const mk = (codec, br) => ({ codec, gain: false, preview: false, downloadInfoUrl: `https://${D.HOST}/dl/${id}.xml?br=${br}&codec=${codec}`, direct: false, bitrateInKbps: br });
    return ok(res, [mk('mp3', 192), mk('mp3', 320), mk('aac', 128), mk('aac', 64)]);
  }
  if ((m = p.match(/^\/tracks\/([^/]+)\/lyrics$/))) {
    const id = trackKeyId(decodeURIComponent(m[1]));
    const t = D.trackById.get(id);
    const ts = q.get('timeStamp');
    const sign = q.get('sign');
    const expect = crypto.createHmac('sha256', LYRICS_SIGN_KEY).update(`${id}${ts}`).digest('base64');
    if (sign !== expect) {
      stats.signErrors += 1;
      return fail(res, 400, 'validate', 'Bad sign');
    }
    const format = q.get('format') === 'TEXT' ? 'TEXT' : 'LRC';
    if (!t || !t.lyricsInfo.hasAvailableTextLyrics || (format === 'LRC' && !t.lyricsInfo.hasAvailableSyncLyrics)) return fail(res, 404, 'not-found', 'Lyrics not found');
    return ok(res, {
      downloadUrl: `https://${D.HOST}/lyrics/${id}.${format === 'LRC' ? 'lrc' : 'txt'}`,
      lyricId: Number(id) * 3,
      externalLyricId: `ext-${id}`,
      writers: [t.artists[0].name, 'Илья Морозов'],
      major: { id: 7, name: 'LYRICFIND', prettyName: 'LyricFind' },
    });
  }
  if ((m = p.match(/^\/tracks\/([^/]+)\/similar$/))) {
    const id = trackKeyId(decodeURIComponent(m[1]));
    const t = D.trackById.get(id);
    if (!t) return fail(res, 404, 'not-found', 'Track not found');
    const sim = stationPool(`track:${id}`).filter((x) => x.id !== id).slice(0, 12);
    return ok(res, { track: t, similarTracks: sim });
  }
  if (p === '/get-file-info') return fail(res, 404, 'not-found', 'No lossless for this track');
  if (p === '/play-audio') {
    stats.playAudio.push({ trackId: body['track-id'], from: body.from, played: Number(body['total-played-seconds']), end: Number(body['end-position-seconds']), length: Number(body['track-length-seconds']), playlistId: body['playlist-id'] || null });
    return ok(res, 'ok');
  }

  if ((m = p.match(/^\/albums\/(\d+)\/with-tracks$/))) {
    const a = D.albumWithTracks(m[1]);
    return a ? ok(res, a) : fail(res, 404, 'not-found', 'Album not found');
  }
  if ((m = p.match(/^\/albums\/(\d+)$/))) {
    const a = D.albumById.get(m[1]);
    return a ? ok(res, a.meta) : fail(res, 404, 'not-found', 'Album not found');
  }
  if (p === '/albums' && req.method === 'POST') {
    return ok(res, splitIds(body['album-ids']).map((id) => D.albumById.get(id)).filter(Boolean).map((x) => x.meta));
  }
  if ((m = p.match(/^\/artists\/(\d+)\/brief-info$/))) {
    const b = artistBrief(m[1]);
    return b ? ok(res, b) : fail(res, 404, 'not-found', 'Artist not found');
  }
  if ((m = p.match(/^\/artists\/(\d+)\/tracks$/))) {
    const all = D.artistTracks(m[1]).sort((x, y) => popularity(y) - popularity(x));
    const page = Number(q.get('page') || 0);
    const size = Number(q.get('page-size') || 20);
    return ok(res, { pager: { page, perPage: size, total: all.length }, tracks: all.slice(page * size, page * size + size) });
  }
  if ((m = p.match(/^\/artists\/(\d+)\/direct-albums$/))) {
    const all = D.albumsOfArtist(m[1]).sort((x, y) => y.year - x.year);
    const page = Number(q.get('page') || 0);
    const size = Number(q.get('page-size') || 20);
    return ok(res, { pager: { page, perPage: size, total: all.length }, albums: all.slice(page * size, page * size + size) });
  }

  if (p === '/search') return ok(res, searchAll(q.get('text') || '', q.get('type') || 'all', Number(q.get('page') || 0)));
  if (p === '/search/suggest') {
    const r = searchAll(q.get('part') || '', 'all', 0);
    return ok(res, { best: r.best || null, suggestions: (r.tracks.results || []).slice(0, 6).map((t) => t.title) });
  }

  if (p === '/landing3') {
    const gen = [...D.playlists.values()].filter((x) => x.generatedPlaylistType);
    const editorial = [...D.playlists.values()].filter((x) => x.owner.uid === 103372440);
    const releases = [...D.albumById.values()].map((r) => r.meta).filter((a) => a.year >= 2024).sort((a, b) => String(b.releaseDate).localeCompare(String(a.releaseDate)));
    const chart = chartList('russia');
    const want = String(q.get('blocks') || '').split(',');
    const blocks = [
      { id: 'b1', type: 'personal-playlists', typeForFrom: 'personal-playlists', title: 'Собрано для вас', description: '', entities: gen.map((g) => ({ id: `g${g.kind}`, type: 'personal-playlist', data: { type: g.generatedPlaylistType, ready: true, notify: false, data: D.playlistMeta(g) } })) },
      { id: 'b2', type: 'new-releases', typeForFrom: 'new-releases', title: 'Новые релизы', description: '', entities: releases.map((a) => ({ id: `a${a.id}`, type: 'album', data: a })) },
      { id: 'b3', type: 'chart', typeForFrom: 'chart', title: 'Чарт', description: '', entities: chart.slice(0, 10).map((c) => ({ id: `c${c.id}`, type: 'chart-item', data: { track: c.track, chart: c.chart } })) },
      { id: 'b4', type: 'new-playlists', typeForFrom: 'new-playlists', title: 'Новые плейлисты', description: '', entities: editorial.map((x) => ({ id: `p${x.kind}`, type: 'playlist', data: D.playlistMeta(x) })) },
    ];
    const map = { personalplaylists: 'personal-playlists', 'new-releases': 'new-releases', chart: 'chart', 'new-playlists': 'new-playlists' };
    const types = want.map((w) => map[w]).filter(Boolean);
    return ok(res, { pumpkin: false, contentId: 'mock', blocks: types.length ? blocks.filter((b) => types.includes(b.type)) : blocks });
  }
  if ((m = p.match(/^\/landing3\/chart(?:\/([a-z-]+))?$/))) {
    const opt = m[1] === 'world' ? 'world' : 'russia';
    const tracks = chartList(opt);
    return ok(res, {
      id: `chart-${opt}`,
      type: 'chart',
      typeForFrom: 'chart',
      title: opt === 'world' ? 'Мировой чарт' : 'Чарт Яндекс Музыки',
      chartDescription: 'Треки, популярные прямо сейчас',
      menu: { items: [{ title: 'Россия', url: '/chart/russia', selected: opt === 'russia' }, { title: 'Мир', url: '/chart/world', selected: opt === 'world' }] },
      chart: { owner: { uid: 414787002, login: 'yamusic-top', name: 'Яндекс Музыка' }, kind: opt === 'world' ? 1076 : 1075, title: 'Чарт', trackCount: tracks.length, tracks },
    });
  }
  if (p === '/feed') {
    const gen = [...D.playlists.values()].filter((x) => x.generatedPlaylistType);
    return ok(res, { canGetMoreEvents: false, pumpkin: false, isWizardPassed: true, generatedPlaylists: gen.map((g) => ({ type: g.generatedPlaylistType, ready: true, notify: false, data: D.playlistMeta(g) })), headlines: [], today: new Date().toISOString().slice(0, 10), days: [] });
  }

  if (p === '/rotor/stations/dashboard') {
    const pick = ['user:onyourwave', 'genre:indie', 'mood:calm', 'activity:work-background', 'genre:rock', 'epoch:nineties', 'genre:electronics', 'activity:road-trip'];
    return ok(res, { dashboardId: 'mock-dashboard', stations: pick.map((k) => D.STATIONS.find((s) => `${s[0]}:${s[1]}` === k)).map(D.stationItem), pumpkin: false });
  }
  if (p === '/rotor/stations/list') return ok(res, D.STATIONS.filter((s) => s[0] !== 'user').map(D.stationItem));
  if ((m = p.match(/^\/rotor\/station\/([^/]+)\/info$/))) {
    const st = decodeURIComponent(m[1]);
    const s = D.STATIONS.find((x) => `${x[0]}:${x[1]}` === st);
    return ok(res, [s ? D.stationItem(s) : { station: { id: { type: st.split(':')[0], tag: st.split(':')[1] }, name: st } }]);
  }
  if ((m = p.match(/^\/rotor\/station\/([^/]+)\/tracks$/))) {
    return ok(res, stationTracks(decodeURIComponent(m[1]), q.get('queue')));
  }
  if ((m = p.match(/^\/rotor\/station\/([^/]+)\/feedback$/))) {
    stats.feedback.push({ station: decodeURIComponent(m[1]), type: body.type, trackId: body.trackId || null, played: body.totalPlayedSeconds, batchId: q.get('batch-id') });
    return ok(res, 'ok');
  }
  if ((m = p.match(/^\/rotor\/station\/([^/]+)\/settings3$/))) {
    if (decodeURIComponent(m[1]) === 'user:onyourwave') {
      waveSettings = { moodEnergy: body.moodEnergy || 'all', diversity: body.diversity || 'default', language: body.language || 'any' };
      stationCursor.delete('user:onyourwave');
    }
    stats.settings3.push(body);
    return ok(res, 'ok');
  }
  if (p === '/rotor/session/new') {
    const seed = (body.seeds && body.seeds[0]) || 'user:onyourwave';
    const r = stationTracks(seed);
    return ok(res, { radioSessionId: crypto.randomUUID(), batchId: r.batchId, pumpkin: false, sequence: r.sequence, acceptedSeeds: [seed] });
  }
  if ((m = p.match(/^\/rotor\/session\/([^/]+)\/tracks$/))) {
    const r = stationTracks('user:onyourwave');
    return ok(res, { radioSessionId: decodeURIComponent(m[1]), batchId: r.batchId, pumpkin: false, sequence: r.sequence });
  }
  if ((m = p.match(/^\/rotor\/session\/([^/]+)\/feedback$/))) return ok(res, 'ok');

  return fail(res, 404, 'not-found', `Unknown method ${req.method} ${p}`);
}

// ---------- OAuth ----------

const authorizePage = (q) => `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Яндекс ID</title>
<style>
  body{margin:0;font-family:Arial,'Noto Sans',sans-serif;background:#f2f3f5;color:#000;display:flex;align-items:center;justify-content:center;min-height:100vh}
  .card{background:#fff;border-radius:24px;padding:36px 32px;width:360px;box-shadow:0 4px 24px rgba(0,0,0,.08);text-align:center}
  .logo{font-size:22px;font-weight:700;margin-bottom:24px}.logo b{color:#fc3f1d}
  h1{font-size:20px;margin:0 0 8px}p{color:#666;font-size:14px;line-height:1.45;margin:0 0 24px}
  .user{display:flex;align-items:center;gap:12px;background:#f5f5f7;border-radius:16px;padding:12px 14px;margin-bottom:20px;text-align:left}
  .ava{width:40px;height:40px;border-radius:50%;background:#ffcc00;display:flex;align-items:center;justify-content:center;font-weight:700}
  .btn{display:block;background:#ffcc00;color:#000;text-decoration:none;font-weight:700;padding:14px;border-radius:12px;margin-bottom:10px}
  .btn.ghost{background:#f0f0f0;font-weight:400}
</style></head><body><div class="card">
  <div class="logo"><b>Я</b>ндекс ID</div>
  <h1>Разрешить доступ?</h1>
  <p>Приложение запрашивает доступ к вашему аккаунту Яндекс Музыки (client_id ${String(q.get('client_id') || '').slice(0, 8)}…).</p>
  <div class="user"><div class="ava">И</div><div><div><b>Иван Петров</b></div><div style="color:#888;font-size:13px">ivan.petrov</div></div></div>
  <a class="btn" id="allow" href="/oauth/authorize/allow?client_id=${encodeURIComponent(q.get('client_id') || '')}">Разрешить</a>
  <a class="btn ghost" id="deny" href="/oauth/authorize/deny">Отмена</a>
</div></body></html>`;

async function handleOauth(req, res, p, q) {
  if (p === '/oauth/device/code' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body.client_id) return send(res, 400, { error: 'invalid_client', error_description: 'client_id missing' });
    const code = crypto.randomBytes(8).toString('hex');
    deviceCodes.set(code, { polls: 0 });
    return send(res, 200, { device_code: code, user_code: 'kz4m7qpd', verification_url: 'https://ya.ru/device', interval: 2, expires_in: 300 });
  }
  if (p === '/oauth/token' && req.method === 'POST') {
    const body = await readBody(req);
    const st = deviceCodes.get(body.code);
    stats.devicePolls += 1;
    if (!st) return send(res, 400, { error: 'expired_token', error_description: 'Device code expired' });
    st.polls += 1;
    if (st.polls <= DEVICE_PENDING_POLLS) return send(res, 400, { error: 'authorization_pending', error_description: 'User has not yet authorized your application' });
    deviceCodes.delete(body.code);
    return send(res, 200, { access_token: TOKEN, expires_in: 31536000, token_type: 'bearer', refresh_token: 'mock-refresh' });
  }
  if ((p === '/oauth/token' || p === '/oauth/device/code') && req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed' });
  if (p === '/oauth/authorize') return send(res, 200, authorizePage(q), { 'Content-Type': 'text/html; charset=utf-8' });
  if (p === '/oauth/authorize/allow') {
    res.writeHead(302, { Location: `https://music.yandex.ru/#access_token=${TOKEN}&token_type=bearer&expires_in=31535999` });
    return res.end();
  }
  if (p === '/oauth/authorize/deny') return send(res, 200, '<!doctype html><meta charset="utf-8"><p>Доступ не предоставлен.</p>', { 'Content-Type': 'text/html; charset=utf-8' });
  return send(res, 404, { error: 'not_found' });
}

// ---------- Другие платформы: SoundCloud, Spotify, LRCLIB (для «Подмены треков») ----------

const SC_CLIENT_ID = 'mockScClientId0123456789abcdefAB';
const SP_TOKEN = 'mock-sp-token';
const EXT_BASE = `https://${D.HOST}/ext`;
const SC_TRACKS = [
  { id: 9001, title: 'Обратный билет', user: 'Северный экспресс', duration: 165400, plays: 52000 },
  { id: 9002, title: 'Последний вагон', user: 'Северный экспресс', duration: 240300, plays: 91000 },
  { id: 9003, title: 'Полустанок', user: 'Северный экспресс', duration: 212000, plays: 30500 },
  { id: 9004, title: 'Последний вагон (slowed + reverb)', user: 'fan_edits', artist: 'Северный экспресс', duration: 262000, plays: 1200 },
  { id: 9005, title: 'Северный экспресс - Полустанок', user: 'random_uploader', duration: 212400, plays: 800 },
  { id: 9006, title: 'Зимний рейс', user: 'Северный экспресс', duration: 230000, plays: 15000, policy: 'SNIP' },
  { id: 9007, title: 'Дым (Live)', user: 'Северный экспресс', duration: 191000, plays: 4100 },
];
const SP_TRACKS = [
  { id: 'sp3101', name: 'Последний вагон', artists: ['Северный экспресс'], duration: 240000, album: 'Последний вагон' },
  { id: 'sp3102', name: 'Шпалы', artists: ['Северный экспресс'], duration: 198000, album: 'Последний вагон' },
  { id: 'sp3105', name: 'Дым', artists: ['Северный экспресс'], duration: 187000, album: 'Последний вагон' },
  { id: 'sp3207', name: 'Обратный билет', artists: ['Северный экспресс'], duration: 165000, album: 'Станция Вечность' },
  { id: 'sp3901', name: 'Без тормозов', artists: ['Северный экспресс'], duration: 154300, album: 'Без тормозов' },
  { id: 'sp3902', name: 'Полустанок', artists: ['Северный экспресс', 'Ксения Ветер'], duration: 212100, album: 'Полустанок' },
];
const LRCLIB = [
  { id: 77001, trackName: 'Течение', artistName: 'Тихий океан', albumName: 'Глубина', duration: 154, instrumental: false,
    plainLyrics: 'Вода уносит всё\nИ снова тишина', syncedLyrics: '[00:01.00] Вода уносит всё\n[00:04.50] И снова тишина\n[00:08.00] Течение\n' },
];

// YouTube: ролики для поиска и плеера (звук — тот же mp3, что у мок-Яндекса).
const YT_VIDEOS = [
  { id: 'ytDym000001', title: 'Северный экспресс — Дым (Official Video)', channel: 'Северный экспресс', length: '3:07', views: '48 тыс. просмотров' },
  { id: 'ytDymLive02', title: 'Северный экспресс - Дым (live @ Stadium)', channel: 'Концерты онлайн', length: '3:31', views: '2,1 тыс. просмотров' },
  { id: 'ytObr000003', title: 'Северный экспресс - Обратный билет', channel: 'Северный экспресс - Topic', length: '2:45', views: '12 тыс. просмотров' },
];
// NetEase: синхронный текст одного трека (в LRCLIB его нет).
const NETEASE = [
  { id: 1880001, name: 'Медузы', artists: ['Тихий океан'], duration: 0, lrc: '[00:01.00]作词 : Тихий океан\n[00:02.00] Медузы светятся во тьме\n[00:06.00] Плывут к луне\n[00:10.00] И тают в глубине\n' },
];
const mockTrackBy = (title, artist) => {
  const tn = norm(title).trim();
  const an = norm(artist).trim();
  for (const t of D.trackById.values()) {
    if (norm(t.title) !== tn) continue;
    if (!an || t.artists.some((a) => norm(a.name) === an)) return t;
  }
  return null;
};

const extTokens = (q) => norm(q).replace(/artist:"([^"]*)"/g, '$1').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
const extMatch = (text, q) => {
  const hay = norm(text);
  return extTokens(q).filter((w) => hay.includes(w)).length;
};
function scJson(t) {
  const media = `${EXT_BASE}/sc-api/media/soundcloud:tracks:${t.id}`;
  return {
    kind: 'track',
    id: t.id,
    title: t.title,
    duration: t.policy === 'SNIP' ? 30000 : t.duration,
    full_duration: t.duration,
    artwork_url: `https://${D.HOST}/covers/sc-${t.id}/500x500`,
    permalink_url: `https://soundcloud.com/mock/${t.id}`,
    playback_count: t.plays,
    policy: t.policy || 'ALLOW',
    track_authorization: `auth-${t.id}`,
    publisher_metadata: t.artist ? { artist: t.artist } : {},
    user: { username: t.user, avatar_url: `https://${D.HOST}/covers/scu-${t.id}/500x500` },
    media: {
      transcodings: [
        { url: `${media}/abr/stream/hls`, preset: 'abr_sq', snipped: false, format: { protocol: 'hls', mime_type: 'audio/mpegurl' }, quality: 'sq' },
        { url: `${media}/aac/stream/hls`, preset: 'aac_160k', snipped: t.policy === 'SNIP', format: { protocol: 'hls', mime_type: 'audio/mp4; codecs="mp4a.40.2"' }, quality: 'sq' },
      ],
    },
  };
}
function spJson(t) {
  return {
    id: t.id,
    name: t.name,
    duration_ms: t.duration,
    explicit: false,
    preview_url: null,
    external_ids: { isrc: `RUMOK${t.id.slice(2)}` },
    external_urls: { spotify: `https://open.spotify.com/track/${t.id}` },
    artists: t.artists.map((name, i) => ({ id: `ar${i}`, name })),
    album: { name: t.album, images: [{ url: `https://${D.HOST}/covers/sp-${t.id}/640x640`, width: 640, height: 640 }] },
  };
}

async function handleExt(req, res, p, q) {
  const cors = { 'Access-Control-Allow-Origin': '*' };
  stats.ext = stats.ext || {};
  const key = p.replace(/\d{3,}/g, ':n').replace(/sp\d+/g, ':sp');
  stats.ext[key] = (stats.ext[key] || 0) + 1;
  let m;
  // SoundCloud: страница сайта → скрипт с client_id → API
  if (p === '/sc/') {
    return send(res, 200, `<!doctype html><html><head><script crossorigin src="${EXT_BASE}/sc-assets/0-vendor.js"></script><script crossorigin src="${EXT_BASE}/sc-assets/49-app.js"></script></head><body></body></html>`, { 'Content-Type': 'text/html; charset=utf-8' });
  }
  if (p === '/sc-assets/0-vendor.js') return send(res, 200, 'var vendor=1;', { 'Content-Type': 'text/javascript' });
  if (p === '/sc-assets/49-app.js') return send(res, 200, `(function(){var e={env:"production",client_id:"${SC_CLIENT_ID}",x:1}})();`, { 'Content-Type': 'text/javascript' });
  if (p.startsWith('/sc-api/')) {
    if (q.get('client_id') !== SC_CLIENT_ID) return send(res, 401, {}, cors);
    if (p === '/sc-api/search/tracks') {
      const query = q.get('q') || '';
      const list = SC_TRACKS.map((t) => ({ t, n: extMatch(`${t.title} ${t.user} ${t.artist || ''}`, query) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).map((x) => scJson(x.t));
      const limit = Number(q.get('limit') || 20);
      const offset = Number(q.get('offset') || 0);
      const next = offset + limit < list.length ? `${EXT_BASE}/sc-api/search/tracks?q=${encodeURIComponent(query)}&offset=${offset + limit}&limit=${limit}` : null;
      return send(res, 200, { collection: list.slice(offset, offset + limit), total_results: list.length, next_href: next }, cors);
    }
    if (p === '/sc-api/charts') {
      stats.scCharts = (stats.scCharts || 0) + 1;
      if (q.get('kind') !== 'trending') return send(res, 404, {}, cors);
      return send(res, 200, { collection: SC_TRACKS.filter((t) => t.policy !== 'SNIP').map((t) => ({ track: scJson(t), score: t.plays })), kind: 'trending', genre: q.get('genre') }, cors);
    }
    if (p === '/sc-api/search/users') {
      const query = q.get('q') || '';
      const users = [...new Set(SC_TRACKS.map((t) => t.user))].filter((u) => norm(u) === norm(query));
      return send(res, 200, { collection: users.map((u, i) => ({ kind: 'user', id: 7000 + i, username: u, permalink: u.toLowerCase(), full_name: '', verified: false, followers_count: 100 })) }, cors);
    }
    if ((m = p.match(/^\/sc-api\/users\/(\d+)\/tracks$/))) {
      const users = [...new Set(SC_TRACKS.map((t) => t.user))];
      const u = users[Number(m[1]) - 7000];
      return send(res, 200, { collection: SC_TRACKS.filter((t) => t.user === u).map(scJson), next_href: null }, cors);
    }
    if ((m = p.match(/^\/sc-api\/tracks\/(\d+)$/))) {
      const t = SC_TRACKS.find((x) => String(x.id) === m[1]);
      return t ? send(res, 200, scJson(t), cors) : send(res, 404, {}, cors);
    }
    if ((m = p.match(/^\/sc-api\/media\/soundcloud:tracks:(\d+)\/(aac|abr)\/stream\/hls$/))) {
      if (m[2] === 'abr') return send(res, 404, {}, cors);
      if (q.get('track_authorization') !== `auth-${m[1]}`) return send(res, 403, {}, cors);
      return send(res, 200, { url: `${EXT_BASE}/sc-hls/${m[1]}/index.m3u8` }, cors);
    }
    return send(res, 404, {}, cors);
  }
  if ((m = p.match(/^\/sc-hls\/(\d+)\/([a-z0-9]+\.(?:m3u8|mp4|m4s))$/))) {
    const file = path.join(AUDIO_DIR, 'hls7', m[2]);
    if (!fs.existsSync(file)) return send(res, 404, 'not found', cors);
    stats.scSegments = (stats.scSegments || 0) + (m[2].endsWith('.m4s') ? 1 : 0);
    const type = m[2].endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : m[2].endsWith('.mp4') ? 'audio/mp4' : 'audio/iso.segment';
    return send(res, 200, fs.readFileSync(file), { 'Content-Type': type, ...cors });
  }
  // Spotify: страница плеера для встраивания (анонимный токен, превью) и Web API
  if ((m = p.match(/^\/sp-embed\/([A-Za-z0-9]+)$/))) {
    const id = m[1];
    const preview = SP_TRACKS.some((t) => t.id === id) ? `,"audioPreview":{"url":"${EXT_BASE}/sp-preview/${id}.mp3"}` : '';
    const json = `{"props":{"pageProps":{"state":{"settings":{"session":{"accessToken":"${SP_TOKEN}","accessTokenExpirationTimestampMs":${Date.now() + 3600000},"isAnonymous":true}},"data":{"entity":{"id":"${id}"${preview}}}}}}}`;
    return send(res, 200, `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${json}</script></body></html>`, { 'Content-Type': 'text/html; charset=utf-8' });
  }
  if ((m = p.match(/^\/sp-preview\/([A-Za-z0-9]+)\.mp3$/))) {
    stats.spPreview = (stats.spPreview || 0) + 1;
    return serveAudio(req, res, 0);
  }
  if (p.startsWith('/sp-api/')) {
    if (req.headers.authorization !== `Bearer ${SP_TOKEN}`) return send(res, 401, { error: { status: 401, message: 'No token provided' } }, cors);
    if (p === '/sp-api/v1/search') {
      const query = q.get('q') || '';
      const artist = (query.match(/artist:"([^"]*)"/) || [])[1];
      const list = artist
        ? SP_TRACKS.filter((t) => t.artists.some((a) => norm(a) === norm(artist)))
        : SP_TRACKS.map((t) => ({ t, n: extMatch(`${t.name} ${t.artists.join(' ')}`, query) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).map((x) => x.t);
      return send(res, 200, { tracks: { items: list.slice(0, Number(q.get('limit') || 20)).map(spJson), total: list.length } }, cors);
    }
    return send(res, 404, { error: { status: 404, message: 'not found' } }, cors);
  }
  // Google Translate (gtx): «перевод» — метка языка + исходная строка, язык оригинала — по алфавиту
  if (p === '/gtx/t' && req.method === 'POST') {
    stats.gtx = (stats.gtx || 0) + 1;
    const raw = await new Promise((resolve) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    const tl = q.get('tl') || 'en';
    const list = new URLSearchParams(raw).getAll('q');
    stats.gtxLines = (stats.gtxLines || 0) + list.length;
    const detect = (x) => (/[ґєії]/i.test(x) ? 'uk' : /[а-яё]/i.test(x) ? 'ru' : /[ąćęłńóśźż]/i.test(x) ? 'pl' : 'en');
    return send(res, 200, list.map((x) => [detect(x) === tl ? x : `[${tl}] ${x}`, detect(x)]), cors);
  }
  // LRCLIB: свои записи + тексты треков мок-Яндекса (как будто их добавили в открытую базу)
  if (p === '/lrclib/api/get' || p === '/lrclib/api/search') {
    stats.lrclib = (stats.lrclib || 0) + 1;
    const title = norm(q.get('track_name'));
    const artist = norm(q.get('artist_name'));
    const found = LRCLIB.filter((x) => norm(x.trackName) === title && (!artist || norm(x.artistName) === artist));
    const mt = !found.length ? mockTrackBy(q.get('track_name'), q.get('artist_name')) : null;
    if (mt && mt.lyricsInfo.hasAvailableTextLyrics) {
      found.push({
        id: 70000 + Number(mt.id), trackName: mt.title, artistName: mt.artists[0].name, albumName: mt.albums[0].title, duration: mt.durationMs / 1000, instrumental: false,
        plainLyrics: plainText(mt), syncedLyrics: mt.lyricsInfo.hasAvailableSyncLyrics ? lrcText(mt) : null,
      });
    }
    if (p === '/lrclib/api/search') return send(res, 200, found, cors);
    const dur = Number(q.get('duration') || 0);
    const one = found.find((x) => !dur || Math.abs(x.duration - dur) <= 2);
    return one ? send(res, 200, one, cors) : send(res, 404, { code: 404, name: 'TrackNotFound', message: 'Failed to find specified track' }, cors);
  }
  // YouTube Music: хит-парады (главная гостевого режима)
  if (p === '/ytm/youtubei/v1/browse') {
    const body = (await readBody(req).catch(() => ({}))) || {};
    stats.ytm = stats.ytm || [];
    stats.ytm.push(String(body.browseId || ''));
    if (body.browseId === 'FEmusic_charts') {
      const gl = (body.formData && body.formData.selectedValues && body.formData.selectedValues[0]) || 'ZZ';
      const item = (title, id) => ({ musicTwoRowItemRenderer: { title: { runs: [{ text: title }] }, subtitle: { runs: [{ text: 'Хит-парад' }] }, navigationEndpoint: { browseEndpoint: { browseId: id } } } });
      const shelf = { musicCarouselShelfRenderer: { header: { musicCarouselShelfBasicHeaderRenderer: { title: { runs: [{ text: 'Хит-парады видео' }] } } },
        contents: [item(`${gl} – 20 трендовых клипов`, 'VLmockTrend'), item(`Лучшие клипы за день – ${gl}`, 'VLmockDay'), item(`${gl} – 100 лучших клипов`, `VLmockTop100${gl}`)] } };
      return send(res, 200, { contents: { singleColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [shelf] } } } }] } } }, cors);
    }
    if (String(body.browseId || '').startsWith('VLmockTop100')) {
      const rows = YT_VIDEOS.map((v) => ({ musicResponsiveListItemRenderer: {
        flexColumns: [
          { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: v.title }] } } },
          { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: v.channel }] } } },
        ],
        fixedColumns: [{ musicResponsiveListItemFixedColumnRenderer: { text: { runs: [{ text: v.length }] } } }],
        playlistItemData: { videoId: v.id },
        thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url: `https://${D.HOST}/covers/yt-${v.id}/400x225`, width: 400, height: 225 }] } } },
      } }));
      return send(res, 200, { contents: { twoColumnBrowseResultsRenderer: { secondaryContents: { sectionListRenderer: { contents: [{ musicPlaylistShelfRenderer: { contents: rows } }] } } } } }, cors);
    }
    return send(res, 404, {}, cors);
  }
  // YouTube (youtubei): поиск и плеер
  if (p === '/yt/youtubei/v1/search' || p === '/yt/youtubei/v1/player') {
    const body = (await readBody(req).catch(() => ({}))) || {};
    stats.yt = stats.yt || {};
    stats.yt[p.split('/').pop()] = (stats.yt[p.split('/').pop()] || 0) + 1;
    if (p.endsWith('/search')) {
      const query = String(body.query || '');
      const list = YT_VIDEOS.map((v) => ({ v, n: extMatch(`${v.title} ${v.channel}`, query) + (query.includes(v.id) ? 5 : 0) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
      const contents = list.map(({ v }) => ({ videoRenderer: {
        videoId: v.id,
        title: { runs: [{ text: v.title }] },
        ownerText: { runs: [{ text: v.channel }] },
        lengthText: { simpleText: v.length },
        viewCountText: { simpleText: v.views },
        thumbnail: { thumbnails: [{ url: `https://${D.HOST}/covers/yt-${v.id}/360x202`, width: 360, height: 202 }, { url: `https://${D.HOST}/covers/yt-${v.id}/720x404`, width: 720, height: 404 }] },
      } }));
      return send(res, 200, { contents: { twoColumnSearchResultsRenderer: { primaryContents: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents } }] } } } } }, cors);
    }
    const v = YT_VIDEOS.find((x) => x.id === body.videoId);
    if (!v) return send(res, 200, { playabilityStatus: { status: 'ERROR', reason: 'Видео недоступно' } }, cors);
    if (ytMock.apiBot) {
      stats.ytBot = (stats.ytBot || 0) + 1;
      return send(res, 200, { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot' } }, cors);
    }
    const [mm, ss] = v.length.split(':').map(Number);
    const sec = mm * 60 + ss;
    return send(res, 200, {
      playabilityStatus: { status: 'OK' },
      videoDetails: { videoId: v.id, title: v.title, author: v.channel, lengthSeconds: String(sec), viewCount: '48000', thumbnail: { thumbnails: [{ url: `https://${D.HOST}/covers/yt-${v.id}/480x360`, width: 480, height: 360 }] } },
      streamingData: { adaptiveFormats: [
        { itag: 137, mimeType: 'video/mp4; codecs="avc1.640028"', url: `${EXT_BASE}/yt-media/${v.id}.mp4`, bitrate: 4000000 },
        { itag: 140, mimeType: 'audio/mp4; codecs="mp4a.40.2"', url: `${EXT_BASE}/yt-media/${v.id}.m4a`, bitrate: 130000, approxDurationMs: String(sec * 1000) },
      ] },
    }, cors);
  }
  // Страница ролика YouTube (скрытый плеер и окно проверки): плеер #movie_player с тем же API, что у YouTube.
  if (p === '/yt/watch') {
    const vid = String(q.get('v') || '');
    const v = YT_VIDEOS.find((x) => x.id === vid);
    const passed = /(?:^|;\s*)yrm_mock_pass=1/.test(String(req.headers.cookie || ''));
    stats.ytWatch = stats.ytWatch || { ok: 0, check: 0 };
    const check = ytMock.pageCheck && !passed;
    stats.ytWatch[check ? 'check' : 'ok'] += 1;
    const [mm, ss] = ((v && v.length) || '3:00').split(':').map(Number);
    const resp = !v
      ? { playabilityStatus: { status: 'ERROR', reason: 'Видео недоступно' } }
      : check
        ? { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot' }, videoDetails: { videoId: vid } }
        : { playabilityStatus: { status: 'OK' }, videoDetails: { videoId: vid, title: v.title, lengthSeconds: String(mm * 60 + ss) } };
    const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${v ? v.title : 'YouTube'} - YouTube</title>
<style>body{background:#0f0f0f;color:#f1f1f1;font:15px Arial,sans-serif;margin:0;padding:24px}#movie_player{position:relative;width:480px;height:270px;background:#000}
video{width:100%;height:100%}.ytp-error{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:#111}
button{font:15px Arial;padding:9px 18px;border-radius:18px;border:0;background:#3ea6ff;color:#0f0f0f;cursor:pointer}.ytp-skip-ad-button{position:absolute;right:8px;bottom:12px}</style></head>
<body><script>var ytInitialPlayerResponse = ${JSON.stringify(resp)};</script>
<h1 style="font-size:18px">${v ? v.title : 'Видео недоступно'}</h1>
<div id="movie_player" class="html5-video-player">${check
    ? '<div class="ytp-error"><div class="ytp-error-content-wrap-reason">Sign in to confirm you’re not a bot</div><button id="mock-pass" type="button">Я не робот</button></div>'
    : '<video class="html5-main-video" preload="auto"></video>'}</div>
<script>
(function () {
  var VID = ${JSON.stringify(vid)};
  var p = document.getElementById('movie_player');
  var pass = document.getElementById('mock-pass');
  if (pass) pass.onclick = function () { document.cookie = 'yrm_mock_pass=1; path=/; max-age=3600; secure; samesite=lax'; location.reload(); };
  var v = p.querySelector('video');
  if (!v) return;
  var MAIN = '../yt-media/' + VID + '.m4a';
  var ad = ${ytMock.ad ? 'true' : 'false'};
  var started = false, vol = 100, adTimer = 0;
  window.__mock = { adShown: 0, adSkipped: 0, plays: 0 };
  function endAd(skipped) {
    if (!ad) return;
    ad = false; clearTimeout(adTimer);
    if (skipped) window.__mock.adSkipped += 1;
    p.classList.remove('ad-showing');
    var b = p.querySelector('.ytp-skip-ad-button'); if (b) b.remove();
    v.src = MAIN; v.play().catch(function () {});
  }
  function playAd() {
    window.__mock.adShown += 1;
    p.classList.add('ad-showing');
    v.src = '../yt-ad/1.mp3'; v.play().catch(function () {});
    setTimeout(function () {
      if (!ad) return;
      var b = document.createElement('button'); b.className = 'ytp-skip-ad-button'; b.textContent = 'Пропустить'; b.onclick = function () { endAd(true); }; p.appendChild(b);
    }, 1200);
    adTimer = setTimeout(function () { endAd(false); }, 6000);
  }
  p.playVideo = function () { window.__mock.plays += 1; if (ad) { if (!p.classList.contains('ad-showing')) playAd(); else v.play().catch(function () {}); return; } if (!v.getAttribute('src')) v.src = MAIN; v.play().catch(function () {}); };
  p.pauseVideo = function () { v.pause(); };
  p.seekTo = function (t) { if (!ad) v.currentTime = t; };
  p.setVolume = function (x) { vol = x; v.volume = x / 100; };
  p.getVolume = function () { return vol; };
  p.mute = function () { v.muted = true; };
  p.unMute = function () { v.muted = false; };
  p.isMuted = function () { return v.muted; };
  p.getPlayerState = function () { return v.ended && !ad ? 0 : v.paused ? (started ? 2 : -1) : v.readyState < 3 ? 3 : 1; };
  p.getCurrentTime = function () { return v.currentTime; };
  p.getDuration = function () { return v.duration || 0; };
  p.getVideoData = function () { return { video_id: VID }; };
  p.getPlayerResponse = function () { return ytInitialPlayerResponse; };
  v.addEventListener('playing', function () { if (!ad) started = true; });
  v.addEventListener('ended', function () { if (ad) endAd(false); });
  var t = /[?&]t=(\d+)s/.exec(location.search);
  if (t) v.addEventListener('loadedmetadata', function () { if (!ad && v.currentTime < 1) v.currentTime = Number(t[1]); });
  // Как у YouTube: ролик запускается сам.
  setTimeout(function () { p.playVideo(); }, 400);
})();
</script></body></html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(html);
  }
  if (p === '/yt-ad/1.mp3') {
    stats.ytAd = (stats.ytAd || 0) + 1;
    return serveAudio(req, res, 6);
  }
  if ((m = p.match(/^\/yt-media\/([A-Za-z0-9_-]{11})\.m4a$/))) {
    stats.ytAudio = (stats.ytAudio || 0) + 1;
    return serveAudio(req, res, 3);
  }
  // Прямые ссылки на аудиофайлы (вкладка «Ссылка»)
  if ((m = p.match(/^\/files\/[^/]+\.mp3$/))) return serveAudio(req, res, 5);
  // NetEase
  if (p === '/netease/api/search/get') {
    stats.netease = (stats.netease || 0) + 1;
    const query = q.get('s') || '';
    const songs = NETEASE.filter((x) => extMatch(`${x.name} ${x.artists.join(' ')}`, query) >= 2)
      .map((x) => ({ id: x.id, name: x.name, artists: x.artists.map((name) => ({ name })), duration: x.duration }));
    return send(res, 200, { result: { songs, songCount: songs.length }, code: 200 }, cors);
  }
  if (p === '/netease/api/song/lyric') {
    const x = NETEASE.find((y) => String(y.id) === q.get('id'));
    return send(res, 200, x ? { lrc: { version: 1, lyric: x.lrc }, code: 200 } : { nolyric: true, code: 200 }, cors);
  }
  return send(res, 404, 'not found', cors);
}

// ---------- Видео исполнителя (backgroundVideoUri) ----------

const VIDEO_DIR = path.join(__dirname, 'video');
function serveVideo(req, res, rel) {
  const file = path.join(VIDEO_DIR, rel);
  if (!file.startsWith(VIDEO_DIR + path.sep) || !fs.existsSync(file)) return send(res, 404, 'not found');
  stats.video = (stats.video || 0) + 1;
  const type = rel.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : rel.endsWith('.m4s') ? 'video/iso.segment' : 'video/mp4';
  const buf = fs.readFileSync(file);
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  const cors = { 'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes', 'Content-Type': type };
  if (range && range[1]) {
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), buf.length - 1) : buf.length - 1;
    res.writeHead(206, { ...cors, 'Content-Range': `bytes ${start}-${end}/${buf.length}`, 'Content-Length': end - start + 1 });
    return res.end(buf.subarray(start, end + 1));
  }
  res.writeHead(200, { ...cors, 'Content-Length': buf.length });
  return res.end(buf);
}

// ---------- Сервер ----------

async function handle(req, res) {
  const u = new URL(req.url, `https://${D.HOST}`);
  const p = u.pathname;
  stats.requests += 1;
  const routeKey = `${req.method} ${p.replace(/\d{2,}/g, ':n')}`;
  stats.routes[routeKey] = (stats.routes[routeKey] || 0) + 1;
  let m;
  try {
    if (p.startsWith('/api/')) return await handleApi(req, res, p.slice(4), u.searchParams);
    if (p.startsWith('/oauth/')) return await handleOauth(req, res, p, u.searchParams);
    if (p.startsWith('/ext/')) return await handleExt(req, res, p.slice(4), u.searchParams);
    if (p === '/login/info') {
      const tok = String(req.headers.authorization || '').replace(/^OAuth /, '');
      if (!ID_TOKENS.has(tok)) return send(res, 401, { code: 'NOT_AUTHORIZED', message: 'err on user auth: access denied', status: 'error' });
      return send(res, 200, { id: String(D.UID), login: 'ivan.petrov', client_id: 'mock', display_name: 'Иван Петров', real_name: 'Иван Петров', first_name: 'Иван', last_name: 'Петров', sex: 'male', default_avatar_id: '0/0-0', is_avatar_empty: true, psuid: 'mock' });
    }
    if ((m = p.match(/^\/dl\/(\d+)\.xml$/))) {
      const tok = String(req.headers.authorization || '').replace(/^OAuth /, '');
      if (tok !== TOKEN && tok !== NOUID_TOKEN) return send(res, 401, 'unauthorized');
      const id = m[1];
      const s = md5(`s${id}`).slice(0, 32);
      const xml = `<?xml version="1.0" encoding="utf-8"?>\n<download-info><host>${D.HOST}</host><path>/music/${id}.mp3</path><ts>0006${id}</ts><region>-1</region><s>${s}</s></download-info>`;
      return send(res, 200, xml, { 'Content-Type': 'text/xml; charset=utf-8' });
    }
    if ((m = p.match(/^\/get-mp3\/([0-9a-f]{32})\/([^/]+)\/music\/(\d+)\.mp3$/))) {
      const id = m[3];
      const pathPart = `music/${id}.mp3`;
      const expect = md5(SIGN_SALT + pathPart + md5(`s${id}`).slice(0, 32));
      if (m[1] !== expect) {
        stats.signErrors += 1;
        return send(res, 403, 'bad sign');
      }
      return serveAudio(req, res, id);
    }
    if ((m = p.match(/^\/video\/([a-z0-9/]+\.(?:mp4|m3u8|m4s))$/))) return serveVideo(req, res, m[1]);
    if ((m = p.match(/^\/lyrics\/(\d+)\.(lrc|txt)$/))) {
      const t = D.trackById.get(m[1]);
      if (!t) return send(res, 404, 'not found');
      return send(res, 200, m[2] === 'lrc' ? lrcText(t) : plainText(t));
    }
    if ((m = p.match(/^\/covers\/([^/]+)\/(\d+)x(\d+)$/))) {
      return send(res, 200, coverSvg(decodeURIComponent(m[1]), Number(m[2])), { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' });
    }
    if ((m = p.match(/^\/icons\/([a-z]+)\/(\d+)x(\d+)$/))) {
      return send(res, 200, iconSvg(m[1], Number(m[2])), { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' });
    }
    if (p === '/generate_204') {
      res.writeHead(204);
      return res.end();
    }
    if (p === '/__stats') return send(res, 200, stats);
    return send(res, 404, 'not found');
  } catch (e) {
    console.error('mock error', e);
    return send(res, 500, { error: 'internal', message: String(e && e.message) });
  }
}

function start(port = PORT) {
  const server = https.createServer({
    key: fs.readFileSync(path.join(__dirname, 'certs', 'key.pem')),
    cert: fs.readFileSync(path.join(__dirname, 'certs', 'cert.pem')),
  }, handle);
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (require.main === module) {
  start().then(() => console.log(`mock server: https://${D.HOST}`));
}

module.exports = { start, stats, audioOverride, ytMock };
