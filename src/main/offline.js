'use strict';

/*
 * Офлайн-режим на компьютере: треки сохраняются внутрь приложения (userData/offline) в зашифрованном
 * виде — как в Яндекс Музыке: файлы нельзя просто скопировать и открыть другим плеером.
 *  - звук и обложки — AES-256-CTR (можно расшифровать любой кусок: перемотка без чтения всего файла);
 *  - список треков (index.yrmi) — AES-256-GCM;
 *  - ключ хранится в настройках, зашифрованный системным хранилищем (safeStorage), если оно есть;
 *  - плеер берёт звук по адресу yrmo://t/<id>, обложку — yrmo://c/<id> (протокол с поддержкой Range).
 * Скачивание и сборку файла делает downloads.js (runTemp) — здесь только шифрование, список и выдача.
 */

const { app, ipcMain, protocol, net, safeStorage } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { Readable, Transform, pipeline } = require('stream');
const core = require('./downloads-core');

const SCHEME = 'yrmo';
const MAGIC = Buffer.from('YRMO');
const HEAD = 24; // 'YRMO' + версия + 3 байта запаса + IV (16)
const INDEX_MAGIC = Buffer.from('YRMI');
const MAX_TRACK_JSON = 64 * 1024;
const IMG_MAX = 2 * 1024 * 1024;

/** Должно быть вызвано до app.whenReady(). */
function registerScheme() {
  protocol.registerSchemesAsPrivileged([{
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  }]);
}

/** IV + n блоков по 16 байт (счётчик CTR — 128-битное число big-endian). */
function ivAdd(iv, n) {
  const out = Buffer.from(iv);
  let carry = n;
  for (let i = 15; i >= 0 && carry > 0; i--) {
    const sum = out[i] + (carry % 256);
    out[i] = sum % 256;
    carry = Math.floor(carry / 256) + Math.floor(sum / 256);
  }
  return out;
}

function sniffImage(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return '';
}

function createOffline({ store, log, getMain, downloads, fetch: fetchImpl }) {
  const doFetch = fetchImpl || ((url, init) => net.fetch(url, init));
  const root = () => path.join(app.getPath('userData'), 'offline');
  const indexFile = () => path.join(root(), 'index.yrmi');
  /** id трека → запись { id, f, c, size, mime, format, quality, codec, bitrate, via, added, track, cmime }. */
  let entries = null;
  let key = null;
  let keyProtected = false;
  let saveTimer = 0;
  const pending = new Map(); // id файла → запись (пока шифруется — для выдачи не годится)

  // ---------- Ключ ----------

  function canProtect() {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  function loadKey() {
    if (key) return key;
    const enc = store.get('offlineKeyEnc');
    const plain = store.get('offlineKey');
    if (enc && canProtect()) {
      try {
        key = Buffer.from(safeStorage.decryptString(Buffer.from(String(enc), 'base64')), 'base64');
        keyProtected = true;
      } catch (e) {
        log.warn('offline: key decrypt failed', String((e && e.message) || e));
        key = null;
      }
    }
    if (!key && plain) {
      key = Buffer.from(String(plain), 'base64');
      keyProtected = false;
    }
    if (key && key.length !== 32) key = null;
    return key;
  }

  function newKey() {
    key = crypto.randomBytes(32);
    if (canProtect()) {
      store.set('offlineKeyEnc', safeStorage.encryptString(key.toString('base64')).toString('base64'));
      store.set('offlineKey', undefined);
      keyProtected = true;
    } else {
      store.set('offlineKey', key.toString('base64'));
      store.set('offlineKeyEnc', undefined);
      keyProtected = false;
    }
    return key;
  }

  // ---------- Список ----------

  function readIndex() {
    if (entries) return entries;
    entries = new Map();
    let buf = null;
    try {
      buf = fs.readFileSync(indexFile());
    } catch {
      return entries;
    }
    const k = loadKey();
    if (!k || buf.length < 32 || !buf.subarray(0, 4).equals(INDEX_MAGIC)) {
      log.warn('offline: index unreadable — offline library reset');
      wipeFiles();
      return entries;
    }
    try {
      const iv = buf.subarray(4, 16);
      const tag = buf.subarray(16, 32);
      const d = crypto.createDecipheriv('aes-256-gcm', k, iv);
      d.setAuthTag(tag);
      const json = Buffer.concat([d.update(buf.subarray(32)), d.final()]).toString('utf8');
      const list = JSON.parse(json);
      for (const e of Array.isArray(list) ? list : []) {
        if (e && e.id && /^[a-f0-9]{24}$/.test(e.f || '')) entries.set(String(e.id), e);
      }
    } catch (e) {
      log.warn('offline: index decrypt failed — offline library reset', String((e && e.message) || e));
      wipeFiles();
    }
    return entries;
  }

  function wipeFiles() {
    try {
      for (const f of fs.readdirSync(root())) {
        if (/\.(yrmo|yrmi|part)$/.test(f)) fs.rmSync(path.join(root(), f), { force: true });
      }
    } catch {
      /* папки ещё нет */
    }
  }

  function writeIndexNow() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (!entries) return;
    const k = loadKey() || newKey();
    fs.mkdirSync(root(), { recursive: true });
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', k, iv);
    const body = Buffer.concat([c.update(Buffer.from(JSON.stringify([...entries.values()]), 'utf8')), c.final()]);
    const tmp = `${indexFile()}.part`;
    fs.writeFileSync(tmp, Buffer.concat([INDEX_MAGIC, iv, c.getAuthTag(), body]), { mode: 0o600 });
    fs.renameSync(tmp, indexFile());
  }

  function writeIndex() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        writeIndexNow();
      } catch (e) {
        log.warn('offline: index save failed', String((e && e.message) || e));
      }
    }, 300);
  }

  // ---------- Шифрование ----------

  const fileOf = (fid) => path.join(root(), `${fid}.yrmo`);

  /** Зашифровать файл src в offline/<fid>.yrmo (сначала во временный, потом переименовать). */
  async function encryptFile(src, fid) {
    const k = loadKey() || newKey();
    const iv = crypto.randomBytes(16);
    const head = Buffer.concat([MAGIC, Buffer.from([1, 0, 0, 0]), iv]);
    const target = fileOf(fid);
    const tmp = `${target}.part`;
    await fsp.mkdir(root(), { recursive: true });
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(tmp, { mode: 0o600 });
      out.write(head);
      pipeline(fs.createReadStream(src), crypto.createCipheriv('aes-256-ctr', k, iv), out, (e) => (e ? reject(e) : resolve()));
    });
    await fsp.rename(tmp, target);
    return (await fsp.stat(target)).size - HEAD;
  }

  async function encryptBytes(bytes, fid) {
    const k = loadKey() || newKey();
    const iv = crypto.randomBytes(16);
    const c = crypto.createCipheriv('aes-256-ctr', k, iv);
    await fsp.mkdir(root(), { recursive: true });
    const tmp = `${fileOf(fid)}.part`;
    await fsp.writeFile(tmp, Buffer.concat([MAGIC, Buffer.from([1, 0, 0, 0]), iv, c.update(bytes), c.final()]), { mode: 0o600 });
    await fsp.rename(tmp, fileOf(fid));
  }

  /** Поток расшифрованных байт [start, end] файла. */
  async function decryptRange(file, start, end) {
    const fh = await fsp.open(file, 'r');
    const head = Buffer.alloc(HEAD);
    try {
      await fh.read(head, 0, HEAD, 0);
    } finally {
      await fh.close();
    }
    if (!head.subarray(0, 4).equals(MAGIC)) throw new Error('bad offline file');
    const iv = head.subarray(8, 24);
    const block = Math.floor(start / 16);
    let skip = start - block * 16;
    const d = crypto.createDecipheriv('aes-256-ctr', loadKey(), ivAdd(iv, block));
    const src = fs.createReadStream(file, { start: HEAD + block * 16, end: HEAD + end, highWaterMark: 256 * 1024 });
    const t = new Transform({
      transform(chunk, _enc, cb) {
        let out = d.update(chunk);
        if (skip) {
          const n = Math.min(skip, out.length);
          out = out.subarray(n);
          skip -= n;
        }
        cb(null, out);
      },
    });
    pipeline(src, t, () => {});
    return t;
  }

  // ---------- Выдача плееру: yrmo://t/<id>, yrmo://c/<id> ----------

  const textResponse = (status, text) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' } });

  async function serve(req) {
    let u;
    try {
      u = new URL(req.url);
    } catch {
      return textResponse(400, 'bad url');
    }
    const kind = u.hostname;
    const fid = u.pathname.replace(/^\/+/, '');
    if ((kind !== 't' && kind !== 'c') || !/^[a-f0-9]{24}$/.test(fid) || pending.has(fid)) return textResponse(404, 'not found');
    readIndex();
    let mime = '';
    for (const e of entries.values()) {
      if (kind === 't' && e.f === fid) mime = e.mime;
      else if (kind === 'c' && e.c === fid) mime = e.cmime || 'image/jpeg';
      if (mime) break;
    }
    if (!mime) return textResponse(404, 'not found');
    const file = fileOf(fid);
    let size = 0;
    try {
      size = (await fsp.stat(file)).size - HEAD;
    } catch {
      return textResponse(404, 'not found');
    }
    if (size <= 0) return textResponse(404, 'empty');
    let start = 0;
    let end = size - 1;
    let partial = false;
    const m = /^bytes=(\d*)-(\d*)$/i.exec(String(req.headers.get('range') || '').trim());
    if (m && (m[1] || m[2])) {
      if (m[1]) {
        start = Number(m[1]);
        if (m[2]) end = Math.min(size - 1, Number(m[2]));
      } else {
        start = Math.max(0, size - Number(m[2]));
      }
      if (start >= size || start > end) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Access-Control-Allow-Origin': '*' } });
      }
      partial = true;
    }
    const headers = {
      'Content-Type': mime,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    };
    if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    const body = await decryptRange(file, start, end);
    return new Response(Readable.toWeb(body), { status: partial ? 206 : 200, headers });
  }

  // ---------- Сохранение и удаление ----------

  const offIdOk = (id) => typeof id === 'string' && /^(ym|ext):[\w:.\-]{1,160}$/.test(id);
  const newFid = () => crypto.randomBytes(12).toString('hex');

  function publicItem(e) {
    return {
      id: e.id,
      url: `${SCHEME}://t/${e.f}`,
      coverUrl: e.c ? `${SCHEME}://c/${e.c}` : '',
      size: e.size || 0,
      format: e.format || '',
      codec: e.codec || '',
      bitrate: e.bitrate || null,
      quality: e.quality || '',
      via: e.via || '',
      added: e.added || 0,
      track: e.track || null,
    };
  }

  async function removeFiles(e) {
    if (!e) return;
    await fsp.rm(fileOf(e.f), { force: true }).catch(() => {});
    if (e.c) await fsp.rm(fileOf(e.c), { force: true }).catch(() => {});
  }

  async function fetchCover(url) {
    if (!url || !/^https:\/\//i.test(url)) return null;
    try {
      const res = await doFetch(url, {});
      if (!res.ok) return null;
      const b = Buffer.from(await res.arrayBuffer());
      const mime = b.length > 64 && b.length < IMG_MAX ? sniffImage(b) : '';
      return mime ? { bytes: b, mime } : null;
    } catch {
      return null;
    }
  }

  async function save(job) {
    const offId = job && job.offId;
    if (!offIdOk(offId)) throw new core.DownloadError('нечего сохранять', 'dl-bad-job');
    let trackJson = '';
    try {
      trackJson = JSON.stringify(job.track || null);
    } catch {
      trackJson = 'null';
    }
    if (trackJson.length > MAX_TRACK_JSON) throw new core.DownloadError('слишком большое описание трека', 'dl-bad-job');
    readIndex();
    if (!loadKey()) newKey();
    const r = await downloads.runTemp({ ...job, noCover: true });
    const fid = newFid();
    pending.set(fid, true);
    try {
      const size = await encryptFile(r.file, fid);
      let c = '';
      let cmime = '';
      const pic = await fetchCover(job.cover);
      if (pic) {
        c = newFid();
        await encryptBytes(pic.bytes, c).then(() => {
          cmime = pic.mime;
        }).catch(() => {
          c = '';
        });
      }
      const old = entries.get(offId);
      const e = {
        id: offId,
        f: fid,
        c,
        cmime,
        size,
        mime: (core.FORMATS[r.format] || core.FORMATS.mp3).mime,
        format: r.format,
        quality: String(job.quality || ''),
        codec: String((r.plan && r.plan.codec) || ''),
        bitrate: (r.plan && r.plan.bitrate) || null,
        via: String((r.plan && r.plan.via) || ''),
        added: Date.now(),
        track: JSON.parse(trackJson),
      };
      entries.set(offId, e);
      writeIndexNow();
      if (old) await removeFiles(old);
      log.info('offline: saved', { via: e.via, format: e.format, size, quality: e.quality });
      return publicItem(e);
    } catch (e) {
      await fsp.rm(fileOf(fid), { force: true }).catch(() => {});
      await fsp.rm(`${fileOf(fid)}.part`, { force: true }).catch(() => {});
      throw e;
    } finally {
      pending.delete(fid);
      await fsp.rm(path.dirname(r.file), { recursive: true, force: true }).catch(() => {});
    }
  }

  async function remove(ids) {
    readIndex();
    let n = 0;
    for (const id of [].concat(ids || []).map(String)) {
      const e = entries.get(id);
      if (!e) continue;
      entries.delete(id);
      await removeFiles(e);
      n += 1;
    }
    if (n) writeIndex();
    return n;
  }

  async function clear() {
    readIndex();
    entries.clear();
    wipeFiles();
    writeIndexNow();
    return true;
  }

  function list() {
    readIndex();
    const items = [...entries.values()].sort((a, b) => (b.added || 0) - (a.added || 0)).map(publicItem);
    return { items, bytes: items.reduce((s, x) => s + (x.size || 0), 0), protected: (keyProtected || !loadKey() ? canProtect() : keyProtected) && (typeof store.isStrong !== 'function' || store.isStrong()) };
  }

  // ---------- IPC ----------

  function setupProtocol() {
    protocol.handle(SCHEME, (req) => serve(req).catch((e) => {
      log.warn('offline: serve failed', String((e && e.message) || e));
      return textResponse(500, 'error');
    }));
  }

  function setupIpc() {
    const wrap = (fn) => async (_e, ...args) => {
      try {
        return { ok: true, data: await fn(...args) };
      } catch (e) {
        if (!(e && e.code === 'dl-canceled')) log.warn('offline failed', { code: e && e.code, message: e && e.message });
        return { ok: false, error: downloads.errorOf(e) };
      }
    };
    ipcMain.handle('off:list', wrap(() => list()));
    ipcMain.handle('off:save', wrap((job) => save(job)));
    ipcMain.handle('off:remove', wrap((ids) => remove(ids)));
    ipcMain.handle('off:clear', wrap(() => clear()));
  }

  function flush() {
    if (saveTimer) {
      try {
        writeIndexNow();
      } catch {
        /* ignore */
      }
    }
  }

  return { setupIpc, setupProtocol, flush, list, save, remove, clear, _serve: serve };
}

module.exports = { createOffline, registerScheme, SCHEME, ivAdd };
