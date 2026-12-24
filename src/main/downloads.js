'use strict';

/*
 * Скачивание треков на компьютере. Файлы ложатся в «Музыка/Yandex ReMusic» (папку можно сменить
 * в настройках): одиночные треки — «Исполнитель — Название.mp3», альбомы и плейлисты — в своих папках.
 * Что и откуда качать, какие теги писать, решает downloads-core.js (он общий с Android);
 * здесь — сеть, временный файл, сборка итогового файла с тегами и IPC.
 */

const { app, dialog, shell, ipcMain, net } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const core = require('./downloads-core');
const i18n = require('./i18n');

// Большие файлы качаем кусками: YouTube режет скорость при скачивании одним запросом.
const CHUNK = 8 * 1024 * 1024;
const RETRIES = 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const abortError = () => new core.DownloadError('скачивание отменено', 'dl-canceled');
const httpError = (status) => new core.DownloadError(status === 403 || status === 401
  ? `сервер не дал скачать файл (HTTP ${status}) — попробуйте ещё раз`
  : status === 404 || status === 410 ? 'файл на сервере не найден' : `ошибка сервера (HTTP ${status})`, 'dl-http');

function createDownloads({ api, sources, store, log, getMain, fetch: fetchImpl }) {
  const doFetch = fetchImpl || ((url, init) => net.fetch(url, init));
  /** Запущенные загрузки: id → AbortController. */
  const jobs = new Map();
  /** Файлы, скачанные в этот запуск: только их можно показать в папке. */
  const made = new Set();
  const tmpDir = () => path.join(app.getPath('temp'), 'yrm-downloads');

  const defaultDir = () => {
    let base = '';
    try {
      base = app.getPath('music');
    } catch {
      base = path.join(app.getPath('home'), 'Music');
    }
    // Прежняя папка (до переименования) остаётся, если в ней уже есть скачанное: иначе «уже скачано» не узнается.
    const legacy = path.join(base, 'Yandex ReMusic');
    try {
      if (fs.existsSync(legacy)) return legacy;
    } catch {
      /* ignore */
    }
    return path.join(base, 'ReMusic');
  };
  const dir = () => {
    const d = store.get('downloadDir');
    return typeof d === 'string' && d && path.isAbsolute(d) ? d : defaultDir();
  };

  function send(ev) {
    const w = getMain();
    if (w && !w.isDestroyed()) w.webContents.send('dl:progress', ev);
  }

  async function fetchBytes(url) {
    const res = await doFetch(url, {});
    if (!res.ok) throw httpError(res.status);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** Уже скачанный трек с тем же именем (в любом формате). */
  async function existing(folder, base) {
    for (const ext of core.EXTS) {
      const f = path.join(folder, `${base}.${ext}`);
      try {
        const st = await fsp.stat(f);
        if (st.isFile() && st.size > 0) return f;
      } catch {
        /* нет такого файла */
      }
    }
    return null;
  }

  async function uniquePath(folder, base, ext) {
    for (let i = 1; i < 100; i++) {
      const f = path.join(folder, `${base}${i > 1 ? ` (${i})` : ''}.${ext}`);
      if (!fs.existsSync(f)) return f;
    }
    return path.join(folder, `${base} (${Date.now()}).${ext}`);
  }

  async function request(url, headers, signal) {
    let lastErr = null;
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      if (signal.aborted) throw abortError();
      try {
        const res = await doFetch(url, { headers, signal });
        if (res.status >= 500 && attempt < RETRIES) {
          lastErr = httpError(res.status);
          await sleep(700 * (attempt + 1));
          continue;
        }
        return res;
      } catch (e) {
        if (signal.aborted) throw abortError();
        lastErr = e;
        if (attempt < RETRIES) await sleep(700 * (attempt + 1));
      }
    }
    throw lastErr || new core.DownloadError('нет соединения', 'dl-net');
  }

  /** Записывает тело ответа во временный файл с позиции out.pos. */
  async function pipe(res, out, signal, onBytes) {
    let n = 0;
    const put = async (chunk) => {
      await out.fh.write(chunk, 0, chunk.length, out.pos);
      out.pos += chunk.length;
      n += chunk.length;
      onBytes(chunk.length);
    };
    if (!res.body || typeof res.body.getReader !== 'function') {
      await put(new Uint8Array(await res.arrayBuffer()));
      return n;
    }
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (signal.aborted) throw abortError();
        if (value && value.length) await put(value);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
    }
    return n;
  }

  /** Один файл по ссылке — кусками через Range (если сервер их понимает). */
  async function fetchRanged(url, out, signal, prog) {
    let pos = 0;
    for (;;) {
      const res = await request(url, { Range: `bytes=${pos}-${pos + CHUNK - 1}` }, signal);
      if (res.status === 416 && pos > 0) return;
      if (!res.ok) throw httpError(res.status);
      if (res.status === 200) {
        // Сервер не понимает Range — качаем файл целиком с начала.
        out.pos = 0;
        prog.received = 0;
        prog.total = Number(res.headers.get('content-length')) || 0;
        await pipe(res, out, signal, (k) => prog.add(k));
        return;
      }
      const m = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '');
      if (m) prog.total = Number(m[1]);
      const n = await pipe(res, out, signal, (k) => prog.add(k));
      pos += n;
      if (!n || (prog.total ? pos >= prog.total : n < CHUNK)) return;
    }
  }

  /** Поток HLS: части по порядку в один файл. */
  async function fetchParts(urls, out, signal, prog) {
    for (let i = 0; i < urls.length; i++) {
      const res = await request(urls[i], {}, signal);
      if (!res.ok) throw httpError(res.status);
      await pipe(res, out, signal, (k) => prog.add(k, (i + 1) / urls.length));
      prog.part(i + 1, urls.length);
    }
  }

  /** Блоки метаданных FLAC без старых тегов, обложек и заполнителя; audioStart — начало звука. */
  async function flacLayout(fh, start, size) {
    let pos = start + 4;
    const kept = [];
    for (let guard = 0; guard < 512; guard++) {
      const hb = Buffer.alloc(4);
      await fh.read(hb, 0, 4, pos);
      const last = (hb[0] & 0x80) !== 0;
      const type = hb[0] & 0x7f;
      const len = (hb[1] << 16) | (hb[2] << 8) | hb[3];
      if (pos + 4 + len > size) throw new core.DownloadError('повреждённый FLAC', 'dl-bad-flac');
      if (type !== 1 && type !== 4 && type !== 6) {
        const body = Buffer.alloc(len);
        await fh.read(body, 0, len, pos + 4);
        kept.push(core.concat([[type, hb[1], hb[2], hb[3]], body]));
      }
      pos += 4 + len;
      if (last) return { kept, audioStart: pos };
    }
    throw new core.DownloadError('повреждённый FLAC', 'dl-bad-flac');
  }

  async function copyRange(src, dst, from, to) {
    const buf = Buffer.alloc(1024 * 1024);
    let pos = from;
    while (pos < to) {
      const { bytesRead } = await src.read(buf, 0, Math.min(buf.length, to - pos), pos);
      if (!bytesRead) break;
      await dst.write(buf, 0, bytesRead);
      pos += bytesRead;
    }
  }

  /**
   * Итоговый файл: формат по первым байтам, наши теги вместо старых. Записывается prefix, затем
   * куски временного файла spans ([от, до) — по умолчанию весь звук после старого тега).
   */
  async function finalize(tmp, plan, folder) {
    const fh = await fsp.open(tmp, 'r');
    try {
      const size = (await fh.stat()).size;
      if (size < 512) throw new core.DownloadError('сервер отдал пустой файл', 'dl-empty');
      const read = async (pos, len) => {
        const b = Buffer.alloc(Math.max(0, Math.min(len, size - pos)));
        const { bytesRead } = await fh.read(b, 0, b.length, pos);
        return b.subarray(0, bytesRead);
      };
      let skip = core.id3Size(await read(0, 64));
      if (skip >= size) skip = 0;
      const fmt = core.sniffAudio(await read(skip, 16)) || (skip ? 'mp3' : '') || plan.expect || 'mp3';
      const F = core.FORMATS[fmt] || core.FORMATS.mp3;
      let prefix = null;
      let spans = [[0, size]];
      if (F.tags === 'id3') {
        prefix = plan.id3;
        spans = [[skip, size]];
      } else if (F.tags === 'flac') {
        try {
          const lay = await flacLayout(fh, skip, size);
          prefix = core.concat([Buffer.from('fLaC'), ...lay.kept, plan.flac]);
          spans = [[lay.audioStart, size]];
        } catch (e) {
          log.warn('download: flac tags skipped', String((e && e.message) || e));
        }
      } else if (F.tags === 'mp4' && plan.mp4 && plan.mp4.length) {
        // Потоки SoundCloud и YouTube — фрагментированный MP4: пересобираем в обычный M4A с тегами.
        const lay = await core.mp4Layout(read, size, plan.mp4).catch((e) => {
          log.warn('download: mp4 remux failed', String((e && e.message) || e));
          return null;
        });
        if (lay) {
          prefix = lay.head;
          spans = lay.ranges;
        }
      }
      const target = await uniquePath(folder, plan.base, F.ext);
      const out = await fsp.open(target, 'wx');
      let total = prefix ? prefix.length : 0;
      try {
        if (prefix && prefix.length) await out.write(prefix, 0, prefix.length);
        for (const [a, b] of spans) {
          await copyRange(fh, out, a, b);
          total += b - a;
        }
        await out.close();
      } catch (e) {
        await out.close().catch(() => {});
        await fsp.unlink(target).catch(() => {});
        throw e;
      }
      return { file: target, format: fmt, size: total };
    } finally {
      await fh.close().catch(() => {});
    }
  }

  function progressFor(id) {
    let last = 0;
    const p = {
      received: 0,
      total: 0,
      frac: 0,
      emit(force) {
        const now = Date.now();
        if (!force && now - last < 200) return;
        last = now;
        send({ id, received: p.received, total: p.total, frac: Math.max(0, Math.min(1, p.frac)) });
      },
      add(k, partFrac) {
        p.received += k;
        if (p.total) p.frac = p.received / p.total;
        else if (partFrac === undefined) p.frac = 0;
        p.emit(false);
      },
      part(i, n) {
        p.frac = i / n;
        p.emit(false);
      },
    };
    return p;
  }

  /** Скачать звук и собрать файл с тегами в папке folder. Возвращает { file, format, size, plan }. */
  async function build(job, id, ctrl, folder) {
    let tmp = '';
    let out = null;
    try {
      const plan = await core.planDownload({ api, sources, fetchBytes }, job);
      if (ctrl.signal.aborted) throw abortError();
      await fsp.mkdir(tmpDir(), { recursive: true });
      tmp = path.join(tmpDir(), `${id.replace(/[^\w-]/g, '_')}-${Date.now()}.part`);
      out = { fh: await fsp.open(tmp, 'w'), pos: 0 };
      const prog = progressFor(id);
      prog.emit(true);
      if (plan.ranged && plan.urls.length === 1) await fetchRanged(plan.urls[0], out, ctrl.signal, prog);
      else await fetchParts(plan.urls, out, ctrl.signal, prog);
      await out.fh.truncate(out.pos);
      await out.fh.close();
      out = null;
      if (ctrl.signal.aborted) throw abortError();
      prog.frac = 1;
      prog.emit(true);
      try {
        await fsp.mkdir(folder, { recursive: true });
      } catch (e) {
        throw new core.DownloadError(`не удалось создать папку ${folder}: ${(e && e.code) || e}`, 'dl-folder');
      }
      const r = await finalize(tmp, plan, folder);
      return { ...r, plan };
    } finally {
      if (out) await out.fh.close().catch(() => {});
      if (tmp) await fsp.unlink(tmp).catch(() => {});
    }
  }

  function begin(job) {
    const id = String((job && job.id) || '').slice(0, 64);
    if (!id || jobs.has(id)) throw new core.DownloadError('нечего скачивать', 'dl-bad-job');
    const ctrl = new AbortController();
    jobs.set(id, ctrl);
    return { id, ctrl };
  }

  /** Отмена посреди чтения ответа приходит как AbortError от fetch — приводим к одному виду. */
  function settle(ctrl, e) {
    if (ctrl.signal.aborted && !(e && e.code === 'dl-canceled')) return abortError();
    return e;
  }

  async function run(job) {
    const { id, ctrl } = begin(job);
    try {
      const names = core.namesFor(job);
      const root = dir();
      const folder = names.folder ? path.join(root, names.folder) : root;
      const found = await existing(folder, names.base);
      if (found) {
        made.add(found);
        return { file: found, name: path.basename(found), skipped: true };
      }
      const r = await build(job, id, ctrl, folder);
      made.add(r.file);
      log.info('download ok', { via: r.plan.via, format: r.format, size: r.size, lossless: r.plan.lossless });
      return { file: r.file, name: path.basename(r.file), size: r.size, format: r.format, via: r.plan.via, skipped: false };
    } catch (e) {
      throw settle(ctrl, e);
    } finally {
      jobs.delete(id);
    }
  }

  /**
   * Для офлайна (offline.js): готовый файл во временной папке — его заберут и удалят сами.
   * Отменяется тем же dl:cancel. Возвращает { file, format, size, plan }.
   */
  async function runTemp(job) {
    const { id, ctrl } = begin(job);
    const folder = path.join(tmpDir(), `off-${id.replace(/[^\w-]/g, '_')}-${Date.now()}`);
    try {
      return await build(job, id, ctrl, folder);
    } catch (e) {
      await fsp.rm(folder, { recursive: true, force: true }).catch(() => {});
      throw settle(ctrl, e);
    } finally {
      jobs.delete(id);
    }
  }

  function errorOf(e) {
    const code = (e && e.code) || '';
    let message = String((e && e.message) || e || 'неизвестная ошибка');
    if (code === 'ENOSPC') message = 'на диске закончилось место';
    else if (code === 'EACCES' || code === 'EPERM') message = 'нет доступа к папке загрузок — выберите другую в настройках';
    else if (/^net::/.test(message)) message = `нет соединения (${message.replace(/^net::/, '')})`;
    return { message, code: typeof code === 'string' ? code : 'dl-error', status: (e && e.status) || 0 };
  }

  function setupIpc() {
    ipcMain.handle('dl:start', async (_e, job) => {
      try {
        return { ok: true, data: await run(job) };
      } catch (e) {
        if (!(e && e.code === 'dl-canceled')) log.warn('download failed', { code: e && e.code, status: e && e.status, message: e && e.message });
        return { ok: false, error: errorOf(e) };
      }
    });
    ipcMain.handle('dl:cancel', (_e, id) => {
      const c = jobs.get(String(id));
      if (c) c.abort();
      return !!c;
    });
    ipcMain.handle('dl:get-dir', () => ({ dir: dir(), custom: dir() !== defaultDir() }));
    ipcMain.handle('dl:choose-dir', async () => {
      const w = getMain();
      const r = await dialog.showOpenDialog(w && !w.isDestroyed() ? w : undefined, {
        title: i18n.t('Папка для скачанных треков'),
        defaultPath: dir(),
        buttonLabel: 'Выбрать папку',
        properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
      });
      if (r.canceled || !r.filePaths || !r.filePaths[0]) return null;
      store.set('downloadDir', r.filePaths[0]);
      log.info('download folder changed');
      return { dir: dir(), custom: dir() !== defaultDir() };
    });
    ipcMain.handle('dl:reset-dir', () => {
      store.set('downloadDir', undefined);
      return { dir: dir(), custom: false };
    });
    ipcMain.handle('dl:open-dir', async () => {
      await fsp.mkdir(dir(), { recursive: true }).catch(() => {});
      return !(await shell.openPath(dir()));
    });
    ipcMain.handle('dl:show', (_e, file) => {
      const f = String(file || '');
      if (!made.has(f) || !fs.existsSync(f)) return false;
      shell.showItemInFolder(f);
      return true;
    });
    ipcMain.handle('dl:open', async (_e, file) => {
      const f = String(file || '');
      if (!made.has(f) || !fs.existsSync(f)) return false;
      return !(await shell.openPath(f));
    });
  }

  /** Недокачанные файлы прошлых запусков. */
  function cleanup() {
    fsp.rm(tmpDir(), { recursive: true, force: true }).catch(() => {});
  }

  function abortAll() {
    for (const c of jobs.values()) c.abort();
  }

  /** Отменить одну временную загрузку по её id (нужно минусовке). */
  function cancel(id) {
    const c = jobs.get(String(id));
    if (!c) return false;
    c.abort();
    return true;
  }

  return { setupIpc, cleanup, abortAll, cancel, dir, run, runTemp, errorOf, tmpDir };
}

module.exports = { createDownloads };
