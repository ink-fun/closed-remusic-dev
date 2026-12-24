'use strict';

/*
 * Проверка скачивания треков без окна приложения и без телефона:
 *  - src/main/downloads.js (компьютер) с подменённым модулем electron и локальным HTTP-сервером:
 *    куски по 8 МБ, сервер без Range, сбой 503, отмена, HLS, ошибки, пропуск уже скачанного;
 *  - теги и обложка (mutagen), целостность звука (ffmpeg), пересборка фрагментированного MP4;
 *  - сборка файла на Android (AudioFile.java) на тех же данных — байт в байт с компьютером.
 * Запуск: node test/downloads-check.js   (нужны ffmpeg, ffprobe, ImageMagick, python3 + mutagen; для Java-части — JDK)
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const Module = require('module');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-dl-check-'));
const FIX = path.join(WORK, 'fix');
const MUSIC = path.join(WORK, 'music');
const TEMP = path.join(WORK, 'temp');
const OTHER = path.join(WORK, 'other-folder');
[FIX, MUSIC, TEMP].forEach((d) => fs.mkdirSync(d, { recursive: true }));

const problems = [];
const note = (ok, what) => {
  if (!ok) problems.push(what);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
};

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: opts.binary ? 'buffer' : 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.error) throw r.error;
  return r;
}
function must(cmd, args, opts) {
  const r = run(cmd, args, opts);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${String(r.stderr).slice(0, 500)}`);
  return r;
}
const ff = (...args) => must('ffmpeg', ['-v', 'error', '-y', ...args], { cwd: FIX });

// ---------- Исходные файлы ----------

function makeFixtures() {
  must('magick', ['-size', '600x600', 'gradient:#ff5a36-#6a1b9a', '-quality', '88', path.join(FIX, 'cover.jpg')]);
  must('magick', ['-size', '300x300', 'gradient:#2e7d32-#fdd835', path.join(FIX, 'cover.png')]);
  must('magick', ['-size', '200x200', 'xc:#123456', path.join(FIX, 'old.png')]);
  // MP3 больше 8 МБ (два куска) со старым тегом и старой обложкой.
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=230', '-i', 'old.png', '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-b:a', '320k',
    '-ar', '44100', '-ac', '2', '-c:v', 'png', '-disposition:v', 'attached_pic', '-id3v2_version', '3',
    '-metadata', 'title=OLDTITLE', '-metadata', 'artist=OLDARTIST', 'big.mp3');
  ff('-f', 'lavfi', '-i', 'sine=frequency=330:duration=30', '-c:a', 'libmp3lame', '-b:a', '128k', '-metadata', 'title=OLDTITLE', 'small.mp3');
  // HLS из кусков MP3 (как у SoundCloud): без тегов в кусках.
  fs.mkdirSync(path.join(FIX, 'hlsmp3'), { recursive: true });
  ff('-i', 'small.mp3', '-map', '0:a', '-c', 'copy', '-f', 'segment', '-segment_time', '10', '-segment_format_options', 'id3v2_version=0:write_xing=0', 'hlsmp3/part%d.mp3');
  // HLS fMP4 AAC (как у SoundCloud сейчас).
  fs.mkdirSync(path.join(FIX, 'hls'), { recursive: true });
  ff('-f', 'lavfi', '-i', 'sine=frequency=550:duration=20', '-c:a', 'aac', '-b:a', '128k', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod',
    '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4', '-hls_segment_filename', 'hls/seg%d.m4s', 'hls/index.m3u8');
  // Фрагментированные M4A (как у YouTube): один фрагмент с sidx и mfra; много фрагментов; base-data-offset.
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=25', '-c:a', 'aac', '-b:a', '128k', '-metadata', 'title=OLDTITLE', '-movflags', '+dash+global_sidx', '-f', 'mp4', 'dash.m4a');
  ff('-f', 'lavfi', '-i', 'sine=frequency=660:duration=25', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '2000000', 'frag.m4a');
  ff('-f', 'lavfi', '-i', 'sine=frequency=770:duration=12', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+frag_keyframe+empty_moov', '-frag_duration', '3000000', 'frag-bdo.m4a');
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=10', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', 'plain.m4a');
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=10', '-c:a', 'libopus', '-b:a', '96k', 'track.webm');
  // FLAC со старыми тегами, обложкой и заполнителем + блок APPLICATION (его надо сохранить).
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=20', '-i', 'old.png', '-map', '0:a', '-map', '1:v', '-c:a', 'flac', '-c:v', 'png',
    '-disposition:v', 'attached_pic', '-metadata', 'title=OLDTITLE', '-metadata', 'artist=OLDARTIST', 'raw.flac');
  const flac = fs.readFileSync(path.join(FIX, 'raw.flac'));
  const siLen = (flac[5] << 16) | (flac[6] << 8) | flac[7];
  const app = Buffer.concat([Buffer.from([0x02, 0, 0, 8]), Buffer.from('YRMT'), Buffer.from([1, 2, 3, 4])]);
  fs.writeFileSync(path.join(FIX, 'track.flac'), Buffer.concat([flac.subarray(0, 8 + siLen), app, flac.subarray(8 + siLen)]));
  fs.writeFileSync(path.join(FIX, 'empty.bin'), Buffer.alloc(100));
}

// ---------- Сервер ----------

const requests = [];
const flakyHit = new Set();
function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const [, mode, ...rest] = u.pathname.split('/');
    const rel = decodeURIComponent(rest.join('/'));
    const file = path.join(FIX, rel);
    const range = req.headers.range || '';
    const rec = { mode, rel, range, status: 0 };
    requests.push(rec);
    const send = (status, headers, body) => {
      rec.status = status;
      res.writeHead(status, headers);
      res.end(body);
    };
    if (mode === '404' || !file.startsWith(FIX) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(404, {}, 'not found');
    if (mode === 'f' && !flakyHit.has(rel)) {
      flakyHit.add(rel);
      return send(503, {}, 'try later');
    }
    const data = fs.readFileSync(file);
    const type = /\.mp3$/.test(rel) ? 'audio/mpeg' : /\.jpg$/.test(rel) ? 'image/jpeg' : /\.png$/.test(rel) ? 'image/png' : 'application/octet-stream';
    let start = 0;
    let end = data.length - 1;
    let status = 200;
    const headers = { 'Content-Type': type };
    if (mode !== 'n') headers['Accept-Ranges'] = 'bytes';
    const m = /bytes=(\d+)-(\d*)/.exec(range);
    if (m && mode !== 'n') {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), data.length - 1) : data.length - 1;
      if (start >= data.length) return send(416, { 'Content-Range': `bytes */${data.length}` }, '');
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${data.length}`;
    }
    const body = data.subarray(start, end + 1);
    headers['Content-Length'] = body.length;
    rec.status = status;
    res.writeHead(status, headers);
    if (mode !== 's') return res.end(body);
    // Медленная отдача — для проверки отмены.
    let pos = 0;
    const tick = () => {
      if (res.destroyed) return;
      if (pos >= body.length) return res.end();
      res.write(body.subarray(pos, pos + 32768));
      pos += 32768;
      setTimeout(tick, 40);
    };
    tick();
    return undefined;
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// ---------- Подмена electron ----------

const ipc = {};
let chooseResult = { canceled: true, filePaths: [] };
const shellCalls = [];
const electronStub = {
  app: { getPath: (n) => ({ temp: TEMP, music: MUSIC, home: WORK })[n] || WORK },
  dialog: { showOpenDialog: async () => chooseResult },
  shell: {
    openPath: async (p) => {
      shellCalls.push(['open', p]);
      return '';
    },
    showItemInFolder: (p) => shellCalls.push(['show', p]),
  },
  ipcMain: { handle: (ch, fn) => { ipc[ch] = fn; } },
  net: { fetch: (u, i) => fetch(u, i) },
};
const STUB = path.join(WORK, 'electron-stub.js');
const realResolve = Module._resolveFilename;
Module._resolveFilename = function resolve(request, ...rest) {
  return request === 'electron' ? STUB : realResolve.call(this, request, ...rest);
};
const stubModule = new Module(STUB);
stubModule.filename = STUB;
stubModule.loaded = true;
stubModule.exports = electronStub;
require.cache[STUB] = stubModule;

const core = require('../src/main/downloads-core');
const { createDownloads } = require('../src/main/downloads');

// ---------- Проверки файлов ----------

const PY = String.raw`
import sys, json
p, kind = sys.argv[1], sys.argv[2]
out = {}
if kind == 'mp3':
    from mutagen.id3 import ID3
    t = ID3(p, translate=False)
    out['version'] = list(t.version)
    out['frames'] = {k: str(v) for k, v in t.items() if not k.startswith('APIC')}
    out['apic'] = [{'mime': f.mime, 'type': int(f.type), 'len': len(f.data)} for f in t.getall('APIC')]
elif kind == 'flac':
    from mutagen.flac import FLAC
    f = FLAC(p)
    out['tags'] = f.tags.as_dict() if f.tags else {}
    out['vendor'] = f.tags.vendor if f.tags else ''
    out['pictures'] = [{'mime': x.mime, 'type': x.type, 'w': x.width, 'h': x.height, 'len': len(x.data)} for x in f.pictures]
    out['blocks'] = [b.code for b in f.metadata_blocks]
else:
    from mutagen.mp4 import MP4
    f = MP4(p)
    out['length'] = f.info.length
    out['tags'] = {k: ([[int(c.imageformat), len(c)] for c in v] if k == 'covr' else [list(x) if isinstance(x, tuple) else str(x) for x in v]) for k, v in (f.tags or {}).items()}
print(json.dumps(out, ensure_ascii=False))
`;
const tags = (file, kind) => {
  const r = run('python3', ['-c', PY, file, kind]);
  if (r.status !== 0) return { error: String(r.stderr).trim().split('\n').pop() };
  return JSON.parse(r.stdout);
};
const probe = (file) => JSON.parse(must('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]).stdout);
const decodeErrors = (file) => String(run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a', '-f', 'null', '-']).stderr).trim();
const packetsMd5 = (file) => String(must('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a', '-c', 'copy', '-f', 'md5', '-']).stdout).trim();
const pcmMd5 = (file) => String(must('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a', '-f', 'md5', '-']).stdout).trim();
const hasBox = (buf, type) => buf.indexOf(Buffer.from(type, 'latin1')) >= 0;
const afterId3 = (buf) => buf.subarray(core.id3Size(buf));
function flacAudioStart(buf) {
  let pos = 4;
  for (;;) {
    const last = (buf[pos] & 0x80) !== 0;
    const len = (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3];
    pos += 4 + len;
    if (last) return pos;
  }
}

// ---------- Сценарии ----------

async function main() {
  makeFixtures();
  const server = await startServer();
  const B = `http://127.0.0.1:${server.address().port}`;
  const ROOTDIR = path.join(MUSIC, 'ReMusic');
  const progress = [];
  const warns = [];
  const store = new Map();
  const win = { isDestroyed: () => false, webContents: { send: (ch, ev) => ch === 'dl:progress' && progress.push(ev) } };
  const KEYS = {
    big: { url: '/r/big.mp3' },
    small: { url: '/r/small.mp3' },
    norange: { url: '/n/big.mp3' },
    flaky: { url: '/f/big.mp3' },
    slow: { url: '/s/big.mp3' },
    preview: { url: '/r/small.mp3', preview: true },
    missing: { url: '/404/x.mp3' },
    empty: { url: '/r/empty.bin' },
  };
  const api = {
    async streamUrl(key) {
      const k = KEYS[String(key).split(':')[0]];
      if (!k) throw new Error('нет такого трека');
      return { url: B + k.url, codec: 'mp3', bitrate: 320, preview: !!k.preview, lossless: false };
    },
    async fileInfoUrl(key) {
      if (String(key).startsWith('flac')) return { url: `${B}/r/track.flac`, codec: 'flac', bitrate: null, preview: false, lossless: true };
      throw Object.assign(new Error('Lossless-поток недоступен.'), { code: 'no-lossless' });
    },
  };
  const segs = (dir, re) => fs.readdirSync(path.join(FIX, dir)).filter((f) => re.test(f)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  const mp3Parts = segs('hlsmp3', /^part\d+\.mp3$/);
  const aacParts = segs('hls', /^seg\d+\.m4s$/);
  const sources = {
    async stream(ref) {
      if (ref.source === 'soundcloud' && ref.id === 'hlsmp3') return { source: 'soundcloud', kind: 'hls', init: null, segments: mp3Parts.map((p) => `${B}/r/hlsmp3/${p}`), mime: 'audio/mpeg', preview: false };
      if (ref.source === 'soundcloud' && ref.id === 'hlsaac') return { source: 'soundcloud', kind: 'hls', init: `${B}/r/hls/init.mp4`, segments: aacParts.map((p) => `${B}/r/hls/${p}`), mime: 'audio/mp4; codecs="mp4a.40.2"', preview: false };
      if (ref.source === 'youtube') return { source: 'youtube', kind: 'progressive', url: `${B}/r/${ref.id}`, mime: /webm/.test(ref.id) ? 'audio/webm' : 'audio/mp4', preview: false };
      if (ref.source === 'url') return { source: 'url', kind: 'progressive', url: ref.url, mime: '', preview: false };
      if (ref.source === 'spotify') return { source: 'spotify', kind: 'progressive', url: `${B}/r/small.mp3`, mime: 'audio/mpeg', preview: true };
      throw new Error(`неизвестный источник ${ref.source}`);
    },
  };
  const dl = createDownloads({
    api,
    sources,
    store: { get: (k) => store.get(k), set: (k, v) => (v === undefined ? store.delete(k) : store.set(k, v)) },
    log: { info() {}, warn: (...a) => warns.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')) },
    getMain: () => win,
    fetch: (u, i) => fetch(u, i),
  });
  dl.setupIpc();
  dl.cleanup();

  let seq = 0;
  const META = {
    title: 'Город под подошвой',
    artists: ['Оксимирон', 'Гость'],
    album: 'Горгород',
    albumArtist: 'Оксимирон',
    year: 2015,
    track: 3,
    trackTotal: 11,
    disc: 1,
    discTotal: 1,
    cover: '',
  };
  const job = (o = {}) => ({ id: `t${++seq}`, quality: 'high', ...o, meta: { ...META, cover: `${B}/r/cover.jpg`, ...(o.meta || {}) } });
  const start = (j) => ipc['dl:start'](null, j);
  const reqs = (rel) => requests.filter((r) => r.rel === rel);
  const coverJpg = fs.readFileSync(path.join(FIX, 'cover.jpg'));
  const coverPng = fs.readFileSync(path.join(FIX, 'cover.png'));
  const outputs = []; // для сверки с Java: { name, raw, out, expect, meta, cover }

  // 1. Яндекс, MP3 320 больше 8 МБ — кусками по Range, теги вместо старых.
  {
    const j = job({ audio: { source: 'yandex', key: 'big:77' } });
    const before = progress.length;
    const r = await start(j);
    const file = r.ok && r.data.file;
    const want = path.join(ROOTDIR, 'Оксимирон, Гость — Город под подошвой.mp3');
    note(r.ok && file === want && r.data.format === 'mp3' && !r.data.skipped, `Яндекс MP3: ${r.ok ? path.relative(MUSIC, file) : JSON.stringify(r.error)}`);
    const ranged = reqs('big.mp3').filter((x) => x.mode === 'r');
    note(ranged.length >= 2 && ranged.every((x) => x.status === 206 && /^bytes=\d+-\d+$/.test(x.range)), `кусками по 8 МБ: ${ranged.map((x) => x.range).join(', ')}`);
    if (file) {
      const out = fs.readFileSync(file);
      const src = fs.readFileSync(path.join(FIX, 'big.mp3'));
      const t = tags(file, 'mp3');
      const f = t.frames || {};
      note(t.version && t.version[1] === 3 && f.TIT2 === 'Город под подошвой' && f.TPE1 === 'Оксимирон, Гость' && f.TALB === 'Горгород' && f.TPE2 === 'Оксимирон'
        && f.TRCK === '3/11' && f.TYER === '2015' && !f.TPOS, `ID3v2.3: ${JSON.stringify(f)}`);
      note(t.apic && t.apic.length === 1 && t.apic[0].mime === 'image/jpeg' && t.apic[0].type === 3 && t.apic[0].len === coverJpg.length, `обложка в MP3: ${JSON.stringify(t.apic)}`);
      note(!out.includes('OLDTITLE') && !out.includes(Buffer.from('OLDTITLE', 'utf16le')), 'старый тег и старая обложка убраны');
      note(afterId3(out).equals(afterId3(src)), 'звук MP3 — байт в байт как в исходнике');
      note(r.data.size === out.length, `размер в ответе = размеру файла (${out.length})`);
      const e = decodeErrors(file);
      note(!e, `MP3 декодируется без ошибок${e ? `: ${e.slice(0, 200)}` : ''}`);
      outputs.push({ name: 'mp3', raw: path.join(FIX, 'big.mp3'), out: file, expect: 'mp3', meta: j.meta, cover: coverJpg });
    }
    const ev = progress.slice(before).filter((p) => p.id === j.id);
    const mono = ev.every((p, i) => i === 0 || p.received >= ev[i - 1].received);
    note(ev.length >= 2 && mono && ev[ev.length - 1].frac === 1 && ev.some((p) => p.total > 8 * 1024 * 1024), `прогресс: ${ev.length} событий, последний ${ev.length && ev[ev.length - 1].frac}`);
  }

  // 2. Уже скачанный трек второй раз не качается.
  {
    const n = requests.length;
    const r = await start(job({ audio: { source: 'yandex', key: 'big' } }));
    note(r.ok && r.data.skipped && /Город под подошвой\.mp3$/.test(r.data.file) && requests.length === n, `повторное скачивание пропущено (запросов: ${requests.length - n})`);
    note(await ipc['dl:show'](null, r.data.file) === true && shellCalls.some((c) => c[0] === 'show' && c[1] === r.data.file), '«Показать в папке» для скачанного файла');
    note(await ipc['dl:show'](null, path.join(FIX, 'big.mp3')) === false && await ipc['dl:open'](null, '/etc/passwd') === false, 'чужие файлы открыть нельзя');
  }

  // 3. FLAC без потерь: служебные блоки сохраняются, старые теги и обложка — нет.
  {
    const j = job({ quality: 'lossless', audio: { source: 'yandex', key: 'flac1' }, meta: { title: 'Без потерь', genre: 'Рэп' } });
    const r = await start(j);
    const file = r.ok && r.data.file;
    note(r.ok && /Без потерь\.flac$/.test(file) && r.data.format === 'flac', `FLAC: ${r.ok ? path.basename(file) : JSON.stringify(r.error)}`);
    if (file) {
      const t = tags(file, 'flac');
      const g = t.tags || {};
      note(g.title && g.title[0] === 'Без потерь' && g.artist[0] === 'Оксимирон, Гость' && g.album[0] === 'Горгород' && g.albumartist[0] === 'Оксимирон'
        && g.tracknumber[0] === '3' && g.tracktotal[0] === '11' && g.date[0] === '2015' && g.genre[0] === 'Рэп' && !g.discnumber && t.vendor === 'ReMusic', `Vorbis comment: ${JSON.stringify(g)}`);
      note(t.pictures.length === 1 && t.pictures[0].mime === 'image/jpeg' && t.pictures[0].w === 600 && t.pictures[0].h === 600 && t.pictures[0].type === 3, `обложка во FLAC: ${JSON.stringify(t.pictures)}`);
      note(JSON.stringify(t.blocks) === JSON.stringify([0, 2, 4, 6, 1]), `блоки FLAC: ${t.blocks.join(',')} (STREAMINFO, APPLICATION, теги, обложка, заполнитель)`);
      const out = fs.readFileSync(file);
      const src = fs.readFileSync(path.join(FIX, 'track.flac'));
      note(!out.includes('OLDTITLE') && out.subarray(flacAudioStart(out)).equals(src.subarray(flacAudioStart(src))), 'звук FLAC — байт в байт, старых тегов нет');
      note(pcmMd5(file) === pcmMd5(path.join(FIX, 'track.flac')) && !decodeErrors(file), 'FLAC декодируется так же, как исходник');
      outputs.push({ name: 'flac', raw: path.join(FIX, 'track.flac'), out: file, expect: 'flac', meta: j.meta, cover: coverJpg });
    }
  }

  // 4. FLAC нет — скачивается MP3.
  {
    const r = await start(job({ quality: 'lossless', audio: { source: 'yandex', key: 'small' }, meta: { title: 'Нет FLAC' } }));
    note(r.ok && r.data.format === 'mp3' && /Нет FLAC\.mp3$/.test(r.data.file), `без FLAC — MP3: ${r.ok ? path.basename(r.data.file) : JSON.stringify(r.error)}`);
  }

  // 5. Альбом: своя папка и номер в имени, номер диска в теге.
  {
    const r = await start(job({ folder: 'Оксимирон — Горгород (2015)', numbered: true, audio: { source: 'yandex', key: 'small' }, meta: { title: 'Где нас нет', track: 1, disc: 2, discTotal: 2 } }));
    const want = path.join(ROOTDIR, 'Оксимирон — Горгород (2015)', '2-01. Где нас нет.mp3');
    note(r.ok && r.data.file === want, `трек альбома: ${r.ok ? path.relative(ROOTDIR, r.data.file) : JSON.stringify(r.error)}`);
    if (r.ok) {
      const f = tags(r.data.file, 'mp3').frames || {};
      note(f.TRCK === '1/11' && f.TPOS === '2/2', `номер трека и диска: ${f.TRCK}, ${f.TPOS}`);
    }
  }

  // 6. SoundCloud, HLS из кусков MP3.
  {
    const j = job({ audio: { source: 'soundcloud', id: 'hlsmp3' }, meta: { title: 'HLS MP3' } });
    const r = await start(j);
    note(r.ok && r.data.format === 'mp3' && r.data.via === 'soundcloud', `SoundCloud HLS MP3: ${r.ok ? `${path.basename(r.data.file)}, ${mp3Parts.length} частей` : JSON.stringify(r.error)}`);
    if (r.ok) {
      const d = Number(probe(r.data.file).format.duration);
      const f = tags(r.data.file, 'mp3').frames || {};
      note(Math.abs(d - 30) < 1 && f.TIT2 === 'HLS MP3' && !decodeErrors(r.data.file), `склеено без ошибок: ${d.toFixed(1)} с, тег «${f.TIT2}»`);
      const raw = path.join(WORK, 'hlsmp3-raw.mp3');
      fs.writeFileSync(raw, Buffer.concat(mp3Parts.map((p) => fs.readFileSync(path.join(FIX, 'hlsmp3', p)))));
      outputs.push({ name: 'hls-mp3', raw, out: r.data.file, expect: 'mp3', meta: j.meta, cover: coverJpg });
    }
  }

  // 7–10. Фрагментированный MP4 → обычный M4A с тегами (SoundCloud HLS AAC и YouTube).
  const m4aCases = [
    { name: 'SoundCloud HLS AAC', audio: { source: 'soundcloud', id: 'hlsaac' }, raw: () => Buffer.concat([fs.readFileSync(path.join(FIX, 'hls', 'init.mp4')), ...aacParts.map((p) => fs.readFileSync(path.join(FIX, 'hls', p)))]), dur: 20 },
    { name: 'YouTube (DASH, sidx)', audio: { source: 'youtube', id: 'dash.m4a' }, raw: () => fs.readFileSync(path.join(FIX, 'dash.m4a')), dur: 25 },
    { name: 'много фрагментов', audio: { source: 'youtube', id: 'frag.m4a' }, raw: () => fs.readFileSync(path.join(FIX, 'frag.m4a')), dur: 25, cover: 'png' },
    { name: 'base-data-offset', audio: { source: 'youtube', id: 'frag-bdo.m4a' }, raw: () => fs.readFileSync(path.join(FIX, 'frag-bdo.m4a')), dur: 12 },
  ];
  for (const c of m4aCases) {
    const meta = { title: `M4A ${c.name}`, track: 5, trackTotal: 9, disc: 1, discTotal: 2 };
    if (c.cover === 'png') meta.cover = `${B}/r/cover.png`;
    const j = job({ audio: c.audio, meta });
    const r = await start(j);
    if (!r.ok) {
      note(false, `${c.name}: ${JSON.stringify(r.error)}`);
      continue;
    }
    const raw = path.join(WORK, `${c.audio.id}-raw.m4a`);
    fs.writeFileSync(raw, c.raw());
    const out = fs.readFileSync(r.data.file);
    const t = tags(r.data.file, 'm4a');
    const g = t.tags || {};
    const p = probe(r.data.file);
    const okTags = g['©nam'] && g['©nam'][0] === meta.title && g['©ART'][0] === 'Оксимирон, Гость' && g['©alb'][0] === 'Горгород' && g.aART[0] === 'Оксимирон'
      && JSON.stringify(g.trkn) === '[[5,9]]' && JSON.stringify(g.disk) === '[[1,2]]' && g['©day'][0] === '2015' && g['©too'][0] === 'ReMusic';
    const cov = c.cover === 'png' ? [14, coverPng.length] : [13, coverJpg.length];
    note(r.data.format === 'm4a' && /\.m4a$/.test(r.data.file) && okTags && JSON.stringify(g.covr) === JSON.stringify([cov]), `${c.name}: теги и обложка ${JSON.stringify(g.covr)}`);
    note(!hasBox(out, 'moof') && !hasBox(out, 'mvex') && Math.abs(Number(p.format.duration) - c.dur) < 0.2 && Math.abs(t.length - c.dur) < 0.2,
      `${c.name}: обычный MP4, длительность ${Number(p.format.duration).toFixed(2)} с (mutagen ${t.length.toFixed(2)} с)`);
    note(packetsMd5(r.data.file) === packetsMd5(raw) && !decodeErrors(r.data.file), `${c.name}: звук без перекодирования, байт в байт`);
    outputs.push({ name: `m4a-${c.audio.id}`, raw, out: r.data.file, expect: 'm4a', meta: j.meta, cover: c.cover === 'png' ? coverPng : coverJpg });
  }

  // 11. Обычный M4A и WebM — как есть.
  for (const [what, audio, src, ext] of [
    ['обычный M4A по ссылке', { source: 'url', url: `${B}/r/plain.m4a` }, 'plain.m4a', 'm4a'],
    ['WebM с YouTube', { source: 'youtube', id: 'track.webm' }, 'track.webm', 'webm'],
  ]) {
    const j = job({ audio, meta: { title: what } });
    const r = await start(j);
    const same = r.ok && fs.readFileSync(r.data.file).equals(fs.readFileSync(path.join(FIX, src)));
    note(r.ok && r.data.format === ext && r.data.file.endsWith(`.${ext}`) && same, `${what}: сохранён без изменений`);
    if (r.ok) outputs.push({ name: ext, raw: path.join(FIX, src), out: r.data.file, expect: ext, meta: j.meta, cover: coverJpg });
  }

  // 12. Сервер без Range — один запрос целиком.
  {
    const r = await start(job({ audio: { source: 'yandex', key: 'norange' }, meta: { title: 'Без Range' } }));
    const n = reqs('big.mp3').filter((x) => x.mode === 'n');
    note(r.ok && n.length === 1 && n[0].status === 200 && afterId3(fs.readFileSync(r.data.file)).equals(afterId3(fs.readFileSync(path.join(FIX, 'big.mp3')))), `сервер без Range: ${n.length} запрос, файл цел`);
  }

  // 13. Сбой сервера (503) — повтор.
  {
    const r = await start(job({ audio: { source: 'yandex', key: 'flaky' }, meta: { title: 'Сбой 503' } }));
    const f = reqs('big.mp3').filter((x) => x.mode === 'f');
    note(r.ok && f[0].status === 503 && f.slice(1).every((x) => x.status === 206), `после 503 — повтор и успех (${f.map((x) => x.status).join(', ')})`);
  }

  // 14. Отмена посреди скачивания: ни файла, ни временного файла.
  {
    const j = job({ audio: { source: 'yandex', key: 'slow' }, meta: { title: 'Отменённый' } });
    const p = start(j);
    const t0 = Date.now();
    while (!progress.some((e) => e.id === j.id && e.received > 0) && Date.now() - t0 < 8000) await new Promise((res) => setTimeout(res, 30));
    const canceled = await ipc['dl:cancel'](null, j.id);
    const r = await p;
    const left = fs.existsSync(path.join(ROOTDIR, 'Оксимирон, Гость — Отменённый.mp3'));
    const parts = fs.existsSync(path.join(TEMP, 'yrm-downloads')) ? fs.readdirSync(path.join(TEMP, 'yrm-downloads')) : [];
    note(canceled && !r.ok && r.error.code === 'dl-canceled' && !left && !parts.length, `отмена: ${JSON.stringify(r.error)}, файлов: ${left ? 1 : 0}, временных: ${parts.length}`);
    note(!warns.some((w) => /Отменённый|dl-canceled|aborted/i.test(w)), 'отмена не пишется в журнал как ошибка');
  }

  // 15. Ошибки — понятным текстом.
  const errCases = [
    ['фрагмент без Плюса', job({ audio: { source: 'yandex', key: 'preview' }, meta: { title: 'Фрагмент' } }), 'dl-preview', /Плюс/],
    ['Spotify только фрагмент', job({ audio: { source: 'spotify', id: 'x' }, meta: { title: 'Spotify' } }), 'dl-preview', /Spotify/],
    ['файла нет (404)', job({ audio: { source: 'yandex', key: 'missing' }, meta: { title: 'Нет файла' } }), 'dl-http', /не найден/],
    ['пустой ответ', job({ audio: { source: 'yandex', key: 'empty' }, meta: { title: 'Пустой' } }), 'dl-empty', /пустой/],
    ['свой файл', job({ audio: { source: 'file', id: 'f1' }, meta: { title: 'Свой' } }), 'dl-own-file', /уже есть/],
    ['нет трека', job({ audio: { source: 'yandex' }, meta: { title: 'Нет ключа' } }), 'dl-bad-job', /не указан/],
  ];
  for (const [what, j, code, re] of errCases) {
    const r = await start(j);
    note(!r.ok && r.error.code === code && re.test(r.error.message), `${what}: «${r.error && r.error.message}»`);
  }
  {
    const j = job({ audio: { source: 'yandex', key: 'slow' }, meta: { title: 'Дубль' } });
    const p1 = start(j);
    const r2 = await start({ ...j });
    await ipc['dl:cancel'](null, j.id);
    await p1;
    note(!r2.ok && r2.error.code === 'dl-bad-job', 'одна и та же загрузка дважды не запускается');
  }

  // 16. Обложка недоступна — трек всё равно скачивается, без картинки; PNG-обложка.
  {
    const r = await start(job({ audio: { source: 'yandex', key: 'small' }, meta: { title: 'Без обложки', cover: `${B}/404/c.jpg` } }));
    note(r.ok && (tags(r.data.file, 'mp3').apic || []).length === 0, 'обложка не загрузилась — файл без картинки');
    const r2 = await start(job({ audio: { source: 'yandex', key: 'small' }, meta: { title: 'PNG', cover: `${B}/r/cover.png` } }));
    const a = r2.ok && tags(r2.data.file, 'mp3').apic;
    note(a && a.length === 1 && a[0].mime === 'image/png', `PNG-обложка: ${JSON.stringify(a)}`);
  }

  // 17. Имена файлов без запрещённых символов.
  {
    const r = await start(job({ audio: { source: 'yandex', key: 'small' }, meta: { title: 'AC/DC: "Back" <In> Black?', artists: ['CON'] } }));
    const name = r.ok ? path.basename(r.data.file) : '';
    note(name === "CON — AC-DC - 'Back' In Black.mp3", `безопасное имя: «${name}»`);
  }

  // 18. Папка загрузок: выбрать другую и вернуть по умолчанию.
  {
    const d0 = await ipc['dl:get-dir']();
    chooseResult = { canceled: false, filePaths: [OTHER] };
    const d1 = await ipc['dl:choose-dir']();
    const r = await start(job({ audio: { source: 'yandex', key: 'small' }, meta: { title: 'В другой папке' } }));
    const d2 = await ipc['dl:reset-dir']();
    note(d0.dir === ROOTDIR && !d0.custom && d1.dir === OTHER && d1.custom && r.ok && path.dirname(r.data.file) === OTHER && d2.dir === ROOTDIR && !d2.custom,
      `папка: ${path.relative(WORK, d0.dir)} → ${path.relative(WORK, d1.dir)} → ${path.relative(WORK, d2.dir)}`);
  }

  // 19. Android (AudioFile.java) собирает файл так же, байт в байт.
  const jdk = ['/usr/lib/jvm/java-21-amazon-corretto.x86_64', process.env.JAVA_HOME].find((d) => d && fs.existsSync(path.join(d, 'bin', 'javac')));
  const javac = jdk ? path.join(jdk, 'bin', 'javac') : 'javac';
  const java = jdk ? path.join(jdk, 'bin', 'java') : 'java';
  const classes = path.join(WORK, 'classes');
  const jc = run(javac, ['-encoding', 'UTF-8', '-d', classes,
    path.join(ROOT, 'android', 'app', 'src', 'main', 'java', 'app', 'yrm', 'remusic', 'AudioFile.java'),
    path.join(ROOT, 'test', 'java', 'app', 'yrm', 'remusic', 'AudioFileCheck.java')]);
  if (jc.status !== 0) note(false, `Java: не скомпилировалось: ${String(jc.stderr).slice(0, 300)}`);
  else {
    for (const o of outputs) {
      const m = core.cleanMeta(o.meta);
      const bins = { id3: core.id3Tag(m, o.cover), flac: core.flacTags(m, o.cover), mp4: core.mp4Tags(m, o.cover) };
      const files = Object.entries(bins).map(([k, v]) => {
        const f = path.join(WORK, `${o.name}.${k}.bin`);
        fs.writeFileSync(f, v);
        return f;
      });
      const outJava = path.join(WORK, `${o.name}.java.out`);
      const r = run(java, ['-cp', classes, 'app.yrm.remusic.AudioFileCheck', o.raw, outJava, o.expect, ...files]);
      const info = r.status === 0 ? JSON.parse(r.stdout) : null;
      const same = info && fs.readFileSync(outJava).equals(fs.readFileSync(o.out));
      note(same && info.size === fs.statSync(o.out).size, `Android = компьютер (${o.name}): ${info ? `${info.format}, ${info.size} байт` : String(r.stderr).slice(0, 200)}`);
    }
  }

  // 20. Повреждённый и обрезанный MP4 — сохраняется как есть, без падения.
  {
    const src = fs.readFileSync(path.join(FIX, 'frag.m4a'));
    const read = (b) => async (p, n) => b.subarray(p, p + n);
    const cut = src.subarray(0, src.length - 5000);
    const bad = Buffer.from(src);
    bad.writeUInt32BE(0xffffff, bad.indexOf(Buffer.from('trun')) + 8); // огромное число сэмплов
    const udta = core.mp4Tags({ title: 'x' }, null);
    const r1 = await core.mp4Layout(read(cut), cut.length, udta);
    const r2 = await core.mp4Layout(read(bad), bad.length, udta);
    const r3 = await core.mp4Layout(read(fs.readFileSync(path.join(FIX, 'plain.m4a'))), fs.statSync(path.join(FIX, 'plain.m4a')).size, udta);
    note(r1 === null && r2 === null && r3 === null, 'обрезанный, повреждённый и нефрагментированный MP4 не трогаются');
  }

  // В журнал попадают только намеренные ошибки из п. 15 (их 7), без сбоев сборки файлов.
  const other = warns.filter((w) => !/^download failed /.test(w));
  const failed = warns.length - other.length;
  note(!other.length && failed === errCases.length + 1, `журнал: ${failed} ожидаемых ошибок${other.length ? `, лишнее: ${other.join(' | ')}` : ''}`);
  server.close();
  console.log(problems.length ? `\nПРОБЛЕМЫ: ${problems.length}\n- ${problems.join('\n- ')}` : '\nВсё в порядке');
  if (!problems.length) fs.rmSync(WORK, { recursive: true, force: true });
  else console.log(`Файлы проверки: ${WORK}`);
  process.exit(problems.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
