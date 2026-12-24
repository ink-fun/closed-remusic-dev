'use strict';

/*
 * Скачивание треков — общая часть для компьютера (src/main/downloads.js) и Android (src/android/backend.js):
 *  - откуда брать звук: поток Яндекс Музыки (MP3 320 кбит/с или FLAC) или подмена с другой платформы;
 *  - теги с обложкой: ID3v2.3 для MP3, Vorbis comment и PICTURE для FLAC, iTunes-теги для M4A;
 *  - фрагментированный MP4 (потоки SoundCloud и YouTube) пересобирается в обычный M4A — без перекодирования;
 *  - формат по первым байтам файла и имя файла, допустимое в Windows и Android.
 * Без зависимостей от Node: модуль работает и в WebView телефона.
 */

class DownloadError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'DownloadError';
    this.code = code || 'dl-error';
  }
}

/** Форматы файлов. tags: какие теги умеем записать (у остальных — только имя файла). */
const FORMATS = {
  mp3: { ext: 'mp3', mime: 'audio/mpeg', tags: 'id3' },
  flac: { ext: 'flac', mime: 'audio/flac', tags: 'flac' },
  m4a: { ext: 'm4a', mime: 'audio/mp4', tags: 'mp4' },
  aac: { ext: 'aac', mime: 'audio/aac', tags: null },
  webm: { ext: 'webm', mime: 'audio/webm', tags: null },
  ogg: { ext: 'ogg', mime: 'audio/ogg', tags: null },
  wav: { ext: 'wav', mime: 'audio/wav', tags: null },
};
/** Расширения, по которым ищем уже скачанный трек. */
const EXTS = ['mp3', 'flac', 'm4a', 'aac', 'webm', 'weba', 'ogg', 'opus', 'wav'];

const NAMES = { yandex: 'Яндекс Музыка', soundcloud: 'SoundCloud', spotify: 'Spotify', youtube: 'YouTube', url: 'ссылка' };

// ---------- Байты ----------

function concat(parts) {
  const list = parts.filter(Boolean).map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(list.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of list) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const latin1 = (s) => Uint8Array.from(String(s), (ch) => ch.charCodeAt(0) & 255);
const ascii = (b, from, len) => String.fromCharCode(...b.subarray(from, from + len));

function utf8(s) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(s));
  return Uint8Array.from(unescape(encodeURIComponent(String(s))), (ch) => ch.charCodeAt(0));
}

/** UTF-16LE с меткой порядка байтов — так кириллицу в ID3v2.3 понимают все, включая Проводник Windows. */
function utf16(s) {
  const str = String(s);
  const out = new Uint8Array(2 + str.length * 2);
  out[0] = 0xff;
  out[1] = 0xfe;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    out[2 + i * 2] = c & 255;
    out[3 + i * 2] = c >>> 8;
  }
  return out;
}

function toBase64(bytes) {
  if (!bytes || !bytes.length) return '';
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(s) {
  if (!s) return new Uint8Array(0);
  const bin = atob(String(s));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------- Формат файла ----------

/** Длина тега ID3v2 в начале файла (0 — тега нет). */
function id3Size(b) {
  if (!b || b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return 0;
  const size = ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f);
  return 10 + size + (b[5] & 0x10 ? 10 : 0);
}

/** Формат звука по первым байтам (уже после ID3, если он был): mp3 | flac | m4a | aac | webm | ogg | wav | ''. */
function sniffAudio(b) {
  if (!b || b.length < 4) return '';
  const s4 = ascii(b, 0, 4);
  if (s4 === 'fLaC') return 'flac';
  if (s4 === 'OggS') return 'ogg';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
  if (s4 === 'RIFF' && b.length >= 12 && ascii(b, 8, 4) === 'WAVE') return 'wav';
  if (b.length >= 8 && ['ftyp', 'styp', 'moov', 'moof', 'sidx'].includes(ascii(b, 4, 4))) return 'm4a';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'aac';
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0) return 'mp3';
  return '';
}

/** Ожидаемый формат по MIME-типу или ссылке — на случай, если по байтам понять не удалось. */
function formatOf(mime, url) {
  const s = `${mime || ''} ${String(url || '').split('?')[0]}`.toLowerCase();
  if (/flac/.test(s)) return 'flac';
  if (/webm|weba|opus/.test(s)) return 'webm';
  if (/ogg|vorbis/.test(s)) return 'ogg';
  if (/wav/.test(s)) return 'wav';
  if (/mp4|m4a|mp4a/.test(s)) return 'm4a';
  if (/aac/.test(s)) return 'aac';
  return 'mp3';
}

/** Картинка обложки: JPEG или PNG с размерами (для блока PICTURE во FLAC); прочие форматы не встраиваем. */
function imageInfo(b) {
  if (!b || b.length < 24) return null;
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') {
    const w = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0;
    const hgt = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0;
    return { mime: 'image/png', width: w, height: hgt, depth: 32 };
  }
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = b[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { mime: 'image/jpeg', width: (b[i + 7] << 8) | b[i + 8], height: (b[i + 5] << 8) | b[i + 6], depth: 8 * (b[i + 9] || 3) };
    }
    if (marker === 0xda || len < 2) break;
    i += 2 + len;
  }
  return { mime: 'image/jpeg', width: 0, height: 0, depth: 24 };
}

// ---------- Теги ----------

const joinArtists = (list) => (Array.isArray(list) ? list : [list]).map((s) => String(s || '').trim()).filter(Boolean).join(', ');

function cleanMeta(m) {
  const x = m && typeof m === 'object' ? m : {};
  const str = (v, max = 400) => String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
  const artists = (Array.isArray(x.artists) ? x.artists : String(x.artists || x.artist || '').split(/\s*,\s*/)).map((s) => str(s, 200)).filter(Boolean).slice(0, 12);
  return {
    title: str(x.title) || 'Без названия',
    artists,
    album: str(x.album),
    albumArtist: str(x.albumArtist),
    year: /^\d{4}/.test(String(x.year || '')) ? String(x.year).slice(0, 4) : '',
    track: num(x.track),
    trackTotal: num(x.trackTotal),
    disc: num(x.disc),
    discTotal: num(x.discTotal),
    genre: str(x.genre, 100),
    cover: /^https?:\/\//i.test(String(x.cover || '')) ? String(x.cover) : '',
  };
}

function id3Frame(id, body) {
  return concat([latin1(id), be32(body.length), [0, 0], body]);
}
function id3Text(id, value) {
  const v = String(value || '');
  return v ? id3Frame(id, concat([[1], utf16(v)])) : null;
}

/** Тег ID3v2.3: название, исполнители, альбом, номер, год, жанр и обложка. */
function id3Tag(meta, pic) {
  const m = cleanMeta(meta);
  const pos = (n, total) => (n ? (total ? `${n}/${total}` : String(n)) : '');
  const frames = [
    id3Text('TIT2', m.title),
    id3Text('TPE1', joinArtists(m.artists)),
    id3Text('TALB', m.album),
    id3Text('TPE2', m.albumArtist),
    id3Text('TRCK', pos(m.track, m.trackTotal)),
    m.discTotal > 1 || m.disc > 1 ? id3Text('TPOS', pos(m.disc, m.discTotal)) : null,
    id3Text('TYER', m.year),
    id3Text('TCON', m.genre),
  ];
  const img = pic && pic.length ? imageInfo(pic) : null;
  if (img) frames.push(id3Frame('APIC', concat([[0], latin1(img.mime), [0, 3, 0], pic])));
  const body = concat(frames);
  const padding = 1024; // запас, чтобы редакторы тегов не переписывали весь файл
  const size = body.length + padding;
  const header = concat([latin1('ID3'), [3, 0, 0], [(size >>> 21) & 127, (size >>> 14) & 127, (size >>> 7) & 127, size & 127]]);
  return concat([header, body, new Uint8Array(padding)]);
}

function flacBlock(type, body, last) {
  return concat([[(last ? 0x80 : 0) | type, (body.length >>> 16) & 255, (body.length >>> 8) & 255, body.length & 255], body]);
}

/**
 * Блоки метаданных FLAC: VORBIS_COMMENT, PICTURE и PADDING (последний — с флагом «последний блок»).
 * Пишутся после STREAMINFO и прочих служебных блоков исходного файла.
 */
function flacTags(meta, pic) {
  const m = cleanMeta(meta);
  const fields = [
    ['TITLE', m.title],
    ['ARTIST', joinArtists(m.artists)],
    ['ALBUM', m.album],
    ['ALBUMARTIST', m.albumArtist],
    ['TRACKNUMBER', m.track || ''],
    ['TRACKTOTAL', m.trackTotal || ''],
    ['DISCNUMBER', m.discTotal > 1 || m.disc > 1 ? m.disc : ''],
    ['DISCTOTAL', m.discTotal > 1 ? m.discTotal : ''],
    ['DATE', m.year],
    ['GENRE', m.genre],
  ].filter(([, v]) => v !== '' && v !== 0).map(([k, v]) => utf8(`${k}=${v}`));
  const vendor = utf8('ReMusic');
  const vc = concat([le32(vendor.length), vendor, le32(fields.length), ...fields.map((f) => concat([le32(f.length), f]))]);
  const blocks = [flacBlock(4, vc, false)];
  const img = pic && pic.length ? imageInfo(pic) : null;
  if (img) {
    const mime = latin1(img.mime);
    blocks.push(flacBlock(6, concat([be32(3), be32(mime.length), mime, be32(0), be32(img.width), be32(img.height), be32(img.depth), be32(0), be32(pic.length), pic]), false));
  }
  blocks.push(flacBlock(1, new Uint8Array(1024), true));
  return concat(blocks);
}

// ---------- MP4 (M4A) ----------

const u16be = (n) => [(n >>> 8) & 255, n & 255];
const rd32 = (b, o) => b[o] * 16777216 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
const rd64 = (b, o) => rd32(b, o) * 4294967296 + rd32(b, o + 4);
const rds32 = (b, o) => (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];

function box(type, ...parts) {
  const body = concat(parts);
  return concat([be32(8 + body.length), latin1(type), body]);
}

/** Таблица 32-битных чисел (big-endian). */
function u32s(values) {
  const out = new Uint8Array(values.length * 4);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    out[i * 4] = (v >>> 24) & 255;
    out[i * 4 + 1] = (v >>> 16) & 255;
    out[i * 4 + 2] = (v >>> 8) & 255;
    out[i * 4 + 3] = v & 255;
  }
  return out;
}

/** Теги M4A в стиле iTunes: udta → meta → ilst (название, исполнители, альбом, номер, год, обложка). */
function mp4Tags(meta, pic) {
  const m = cleanMeta(meta);
  const data = (type, payload) => box('data', be32(type), be32(0), payload);
  const text = (name, v) => (v ? box(name, data(1, utf8(v))) : null);
  const n16 = (n) => u16be(Math.min(65535, n || 0));
  const items = [
    text('\u00a9nam', m.title),
    text('\u00a9ART', joinArtists(m.artists)),
    text('\u00a9alb', m.album),
    text('aART', m.albumArtist),
    m.track ? box('trkn', data(0, [0, 0, ...n16(m.track), ...n16(m.trackTotal), 0, 0])) : null,
    m.discTotal > 1 || m.disc > 1 ? box('disk', data(0, [0, 0, ...n16(m.disc), ...n16(m.discTotal)])) : null,
    text('\u00a9day', m.year),
    text('\u00a9gen', m.genre),
    text('\u00a9too', 'ReMusic'),
  ];
  const img = pic && pic.length ? imageInfo(pic) : null;
  if (img) items.push(box('covr', data(img.mime === 'image/png' ? 14 : 13, pic)));
  const hdlr = box('hdlr', be32(0), be32(0), latin1('mdir'), latin1('appl'), be32(0), be32(0), [0]);
  return box('udta', box('meta', be32(0), hdlr, box('ilst', ...items)));
}

/** Вложенные блоки MP4 внутри b[from, to): [{ type, start, end, body }] или null, если структура битая. */
function mp4Children(b, from, to) {
  const out = [];
  let p = from;
  while (p + 8 <= to) {
    let size = rd32(b, p);
    let hdr = 8;
    if (size === 1) {
      if (p + 16 > to) return null;
      size = rd64(b, p + 8);
      hdr = 16;
    } else if (size === 0) size = to - p;
    if (size < hdr || p + size > to) return null;
    out.push({ type: ascii(b, p + 4, 4), start: p, end: p + size, body: p + hdr });
    p += size;
  }
  return out;
}
const mp4Pick = (list, type) => (list && list.find((x) => x.type === type)) || null;
const MP4_MAX_BOX = 16 * 1024 * 1024;

/**
 * Фрагментированный MP4 (потоки SoundCloud и YouTube) → обычный M4A: ftyp + moov (таблицы сэмплов
 * и udta с тегами) + mdat. Звук не перекодируется — сэмплы копируются как есть; такой файл
 * правильно показывает длительность и перематывается в любом плеере.
 * read(pos, len) → Promise<Uint8Array>. Результат: { head, ranges, duration } — сначала head,
 * затем куски исходника [from, to) по порядку; null — файл не фрагментированный или необычный
 * (тогда он сохраняется как есть). Тот же алгоритм — в AudioFile.java (байт в байт).
 */
async function mp4Layout(read, size, udta) {
  const top = [];
  for (let p = 0; p + 8 <= size;) {
    const h = await read(p, 16);
    if (!h || h.length < 8) return null;
    let len = rd32(h, 0);
    let hdr = 8;
    if (len === 1) {
      if (h.length < 16) return null;
      len = rd64(h, 8);
      hdr = 16;
    } else if (len === 0) len = size - p;
    const type = ascii(h, 4, 4);
    if (len < hdr || p + len > size || !/^[\x20-\x7e\xa9]{4}$/.test(type) || top.length > 100000) return null;
    top.push({ type, start: p, end: p + len, body: p + hdr });
    p += len;
  }
  const moovs = top.filter((x) => x.type === 'moov');
  const moofs = top.filter((x) => x.type === 'moof');
  if (moovs.length !== 1 || !moofs.length || moovs[0].end - moovs[0].start > MP4_MAX_BOX) return null;
  const mv = moovs[0];
  const moov = await read(mv.start, mv.end - mv.start);
  if (moov.length !== mv.end - mv.start) return null;
  const mk = mp4Children(moov, mv.body - mv.start, moov.length);
  const mvhd = mp4Pick(mk, 'mvhd');
  const traks = (mk || []).filter((x) => x.type === 'trak');
  if (!mvhd || traks.length !== 1) return null;
  const tk = mp4Children(moov, traks[0].body, traks[0].end);
  const tkhd = mp4Pick(tk, 'tkhd');
  const mdia = mp4Pick(tk, 'mdia');
  if (!tkhd || !mdia) return null;
  const md = mp4Children(moov, mdia.body, mdia.end);
  const mdhd = mp4Pick(md, 'mdhd');
  const hdlr = mp4Pick(md, 'hdlr');
  const minf = mp4Pick(md, 'minf');
  if (!mdhd || !hdlr || !minf || ascii(moov, hdlr.body + 8, 4) !== 'soun') return null;
  const mi = mp4Children(moov, minf.body, minf.end);
  const stbl = mp4Pick(mi, 'stbl');
  const stsd = mp4Pick(stbl && mp4Children(moov, stbl.body, stbl.end), 'stsd');
  if (!stsd) return null;
  const v1 = (x) => moov[x.body] === 1;
  const trackId = rd32(moov, tkhd.body + (v1(tkhd) ? 20 : 12));
  const mdTs = rd32(moov, mdhd.body + (v1(mdhd) ? 20 : 12));
  const mvTs = rd32(moov, mvhd.body + (v1(mvhd) ? 20 : 12));
  if (!mdTs || !mvTs) return null;
  let defDur = 0;
  let defSize = 0;
  const mvex = mp4Pick(mk, 'mvex');
  for (const t of (mvex && mp4Children(moov, mvex.body, mvex.end)) || []) {
    if (t.type === 'trex' && t.end - t.body >= 24 && rd32(moov, t.body + 4) === trackId) {
      defDur = rd32(moov, t.body + 12);
      defSize = rd32(moov, t.body + 16);
    }
  }
  const mdats = top.filter((x) => x.type === 'mdat');
  const inMdat = (a, b) => mdats.some((x) => a >= x.body && b <= x.end);

  const durations = [];
  const sizes = [];
  const chunks = []; // [начало в исходнике, сэмплов, байт]
  for (const mf of moofs) {
    if (mf.end - mf.start > MP4_MAX_BOX) return null;
    const b = await read(mf.start, mf.end - mf.start);
    if (b.length !== mf.end - mf.start) return null;
    const trafs = (mp4Children(b, mf.body - mf.start, b.length) || []).filter((x) => x.type === 'traf');
    if (trafs.length !== 1) return null;
    const tf = mp4Children(b, trafs[0].body, trafs[0].end);
    const tfhd = mp4Pick(tf, 'tfhd');
    if (!tfhd || rd32(b, tfhd.body + 4) !== trackId) return null;
    const flags = rd32(b, tfhd.body) & 0xffffff;
    let o = tfhd.body + 8;
    let base = mf.start;
    if (flags & 0x1) {
      base = rd64(b, o);
      o += 8;
    }
    if (flags & 0x2) {
      if (rd32(b, o) !== 1) return null;
      o += 4;
    }
    let fDur = defDur;
    let fSize = defSize;
    if (flags & 0x8) {
      fDur = rd32(b, o);
      o += 4;
    }
    if (flags & 0x10) fSize = rd32(b, o);
    let next = base;
    for (const tr of tf.filter((x) => x.type === 'trun')) {
      const tflags = rd32(b, tr.body) & 0xffffff;
      const count = rd32(b, tr.body + 4);
      let q = tr.body + 8;
      let start = next;
      if (tflags & 0x1) {
        start = base + rds32(b, q);
        q += 4;
      }
      if (tflags & 0x4) q += 4;
      const per = ((tflags >> 8) & 1) * 4 + ((tflags >> 9) & 1) * 4 + ((tflags >> 10) & 1) * 4 + ((tflags >> 11) & 1) * 4;
      if (q + per * count > tr.end || durations.length + count > 2000000) return null;
      let bytes = 0;
      for (let i = 0; i < count; i++) {
        let d = fDur;
        let s = fSize;
        if (tflags & 0x100) {
          d = rd32(b, q);
          q += 4;
        }
        if (tflags & 0x200) {
          s = rd32(b, q);
          q += 4;
        }
        if (tflags & 0x400) q += 4;
        if (tflags & 0x800) {
          if (rd32(b, q) !== 0) return null;
          q += 4;
        }
        durations.push(d);
        sizes.push(s);
        bytes += s;
      }
      if (count) {
        if (!bytes || !inMdat(start, start + bytes)) return null;
        chunks.push([start, count, bytes]);
      }
      next = start + bytes;
    }
  }
  if (!durations.length) return null;
  let total = 0;
  for (const d of durations) total += d;
  const movieDur = Math.round((total * mvTs) / mdTs);
  if (total > 0xffffffff || movieDur > 0xffffffff) return null;

  const stts = [];
  for (const d of durations) {
    const last = stts[stts.length - 1];
    if (last && last[1] === d) last[0] += 1;
    else stts.push([1, d]);
  }
  const stsc = [];
  chunks.forEach((c, i) => {
    if (!stsc.length || stsc[stsc.length - 1][1] !== c[1]) stsc.push([i + 1, c[1], 1]);
  });
  const same = sizes.every((s) => s === sizes[0]);
  const sttsBox = box('stts', be32(0), be32(stts.length), u32s(stts.flat()));
  const stscBox = box('stsc', be32(0), be32(stsc.length), u32s(stsc.flat()));
  const stszBox = same ? box('stsz', be32(0), be32(sizes[0]), be32(sizes.length)) : box('stsz', be32(0), be32(0), be32(sizes.length), u32s(sizes));

  // Пропуск в начале (задержка кодера) из списка правок — сохраняем, остальное не нужно.
  let edts = null;
  const ed = mp4Pick(tk, 'edts');
  const elst = ed && mp4Pick(mp4Children(moov, ed.body, ed.end), 'elst');
  if (elst && elst.end - elst.body >= 20 && rd32(moov, elst.body + 4) === 1) {
    const skip = moov[elst.body] === 1 ? (elst.end - elst.body >= 28 ? rd64(moov, elst.body + 16) : -1) : rds32(moov, elst.body + 12);
    if (skip > 0 && skip < total) {
      edts = box('edts', box('elst', be32(0), be32(1), be32(Math.round(((total - skip) * mvTs) / mdTs)), be32(skip), be32(0x10000)));
    }
  }
  const copy = (x) => moov.subarray(x.start, x.end);
  const withDur = (x, off0, off1, value) => {
    const c = Uint8Array.from(copy(x));
    const rel = x.body - x.start;
    if (c[rel] === 1) c.set([...be32(Math.floor(value / 4294967296)), ...be32(value >>> 0)], rel + off1);
    else c.set(be32(value), rel + off0);
    return c;
  };
  const build = (offsets) => {
    const stblNew = box('stbl', copy(stsd), sttsBox, stscBox, stszBox, box('stco', be32(0), be32(offsets.length), u32s(offsets)));
    const minfNew = box('minf', ...mi.map((x) => (x.type === 'stbl' ? stblNew : copy(x))));
    const mdiaNew = box('mdia', ...md.map((x) => (x.type === 'mdhd' ? withDur(x, 16, 24, total) : x.type === 'minf' ? minfNew : copy(x))));
    return box('moov', withDur(mvhd, 16, 24, movieDur), box('trak', withDur(tkhd, 20, 28, movieDur), edts, mdiaNew), udta && udta.length ? udta : null);
  };
  const ftyp = box('ftyp', latin1('M4A '), be32(0), latin1('M4A '), latin1('mp42'), latin1('isom'));
  let dataLen = 0;
  for (const c of chunks) dataLen += c[2];
  let at = ftyp.length + build(chunks.map(() => 0)).length + 8;
  const offsets = chunks.map((c) => {
    const pos = at;
    at += c[2];
    return pos;
  });
  if (at > 0xffffffff) return null;
  const head = concat([ftyp, build(offsets), be32(dataLen + 8), latin1('mdat')]);
  const ranges = [];
  for (const [s, , n] of chunks) {
    const last = ranges[ranges.length - 1];
    if (last && last[1] === s) last[1] = s + n;
    else ranges.push([s, s + n]);
  }
  return { head, ranges, duration: total / mdTs };
}

// ---------- Имена файлов ----------

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Имя файла или папки, допустимое в Windows, macOS, Linux и Android. */
function safeName(s, max = 100) {
  let x = String(s || '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s*:\s*/g, ' - ')
    .replace(/[/\\|]/g, '-')
    .replace(/"/g, "'")
    .replace(/[<>?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (x.length > max) x = x.slice(0, max).trim();
  x = x.replace(/[. ]+$/, '').replace(/^[. ]+/, '');
  if (!x) return '';
  if (RESERVED.test(x.split('.')[0])) x = `_${x}`;
  return x;
}

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Имя файла без расширения и папка внутри папки загрузок.
 * Трек альбома: «01. Название» в папке «Исполнитель — Альбом (год)»; остальные — «Исполнитель — Название».
 */
function namesFor(job) {
  const m = cleanMeta(job && job.meta);
  const folder = safeName(job && job.folder, 80);
  let base = '';
  if (job && job.numbered && m.track) {
    base = `${m.discTotal > 1 ? `${m.disc || 1}-` : ''}${pad2(m.track)}. ${m.title}`;
  } else {
    const artist = joinArtists(m.artists.length > 3 ? m.artists.slice(0, 3) : m.artists);
    base = artist ? `${artist} — ${m.title}` : m.title;
  }
  return { folder, base: safeName(base, 110) || 'Трек' };
}

// ---------- Откуда скачивать ----------

/**
 * Ссылки на звук трека: { urls, ranged, expect, via, codec, bitrate, lossless }.
 *  - audio.source 'yandex' (или его нет): поток Яндекс Музыки по ключу трека; quality 'lossless' — FLAC, если он есть;
 *  - иначе — подмена: SoundCloud, YouTube, Spotify (звук ищется на SoundCloud) или прямая ссылка на файл.
 * Фрагменты по 30 секунд не скачиваем.
 */
async function resolveAudio({ api, sources }, audio, quality) {
  const a = audio && typeof audio === 'object' ? audio : {};
  if (!a.source || a.source === 'yandex') {
    const key = String(a.key || a.id || '');
    if (!key) throw new DownloadError('не указан трек', 'dl-bad-job');
    let info = null;
    if (quality === 'lossless' && typeof api.fileInfoUrl === 'function') {
      info = await api.fileInfoUrl(key, 'lossless').catch(() => null);
      if (info && !info.lossless) info = null;
    }
    if (!info) info = await api.streamUrl(key, ['normal', 'low', 'compact'].includes(quality) ? quality : 'high');
    if (!info || !info.url) throw new DownloadError('Яндекс Музыка не отдала ссылку на файл', 'dl-no-url');
    if (info.preview) throw new DownloadError('без подписки Плюс Яндекс даёт только 30-секундный фрагмент', 'dl-preview');
    return {
      urls: [info.url],
      ranged: true,
      expect: info.lossless ? 'flac' : formatOf(info.codec, info.url),
      via: 'yandex',
      codec: info.codec || '',
      bitrate: info.bitrate || null,
      lossless: !!info.lossless,
    };
  }
  if (a.source === 'file') throw new DownloadError('это ваш файл — он уже есть на устройстве', 'dl-own-file');
  if (!sources || typeof sources.stream !== 'function') throw new DownloadError('другие платформы недоступны', 'dl-no-ext');
  const s = await sources.stream(a);
  if (!s) throw new DownloadError('площадка не отдала звук', 'dl-no-url');
  const via = s.via || s.source || a.source;
  if (s.preview) {
    throw new DownloadError(a.source === 'spotify'
      ? 'полной версии на SoundCloud не нашлось, а Spotify даёт только 30-секундный фрагмент'
      : `${NAMES[via] || 'площадка'} даёт только 30-секундный фрагмент`, 'dl-preview');
  }
  if (s.kind === 'hls') {
    const urls = [s.init, ...(s.segments || [])].filter(Boolean);
    if (!urls.length) throw new DownloadError('пустой поток', 'dl-no-url');
    return { urls, ranged: false, expect: formatOf(s.mime), via, codec: s.mime || '', bitrate: null, lossless: false };
  }
  if (!s.url) throw new DownloadError('площадка не отдала ссылку на файл', 'dl-no-url');
  return { urls: [s.url], ranged: true, expect: formatOf(s.mime, s.url), via, codec: s.mime || '', bitrate: null, lossless: false };
}

/** Обложка для тегов: JPEG/PNG до 3 МБ, иначе null. Ошибки не мешают скачиванию. */
async function fetchCover(fetchBytes, url) {
  if (!url || typeof fetchBytes !== 'function') return null;
  try {
    const b = await fetchBytes(url);
    return b && b.length > 64 && b.length < 3 * 1024 * 1024 && imageInfo(b) ? b : null;
  } catch {
    return null;
  }
}

/**
 * Всё, что нужно платформе, чтобы скачать и записать файл:
 * { folder, base, urls, ranged, expect, via, lossless, bitrate, id3, flac, mp4 } (теги — Uint8Array).
 */
async function planDownload({ api, sources, fetchBytes }, job) {
  if (!job || typeof job !== 'object') throw new DownloadError('нечего скачивать', 'dl-bad-job');
  const meta = cleanMeta(job.meta);
  const names = namesFor(job);
  const q = ['lossless', 'normal', 'low', 'compact'].includes(job.quality) ? job.quality : 'high';
  const audio = await resolveAudio({ api, sources }, job.audio, q);
  // Офлайн-копии обложку внутрь файла не кладут — она хранится отдельно и весит меньше.
  const pic = job.noCover ? null : await fetchCover(fetchBytes, meta.cover);
  return {
    ...names,
    ...audio,
    id3: id3Tag(meta, pic),
    flac: flacTags(meta, pic),
    mp4: mp4Tags(meta, pic),
  };
}

module.exports = {
  DownloadError,
  FORMATS,
  EXTS,
  concat,
  toBase64,
  fromBase64,
  id3Size,
  sniffAudio,
  formatOf,
  imageInfo,
  cleanMeta,
  id3Tag,
  flacTags,
  mp4Tags,
  mp4Layout,
  safeName,
  namesFor,
  resolveAudio,
  fetchCover,
  planDownload,
};
