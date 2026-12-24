'use strict';

/*
 * Минусовка: скачивание лёгкой модели MDX-Net (67 МБ), разделение трека на
 * инструментал и вокал в отдельном процессе и выдача WAV через yrmk://.
 * Тяжёлая работа никогда не выполняется в главном процессе.
 */

const { app, ipcMain, protocol, net, utilityProcess } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { Readable, Transform, pipeline } = require('stream');

const SCHEME = 'yrmk';
const MODEL_NAME = 'UVR-MDX-NET-Inst_HQ_3.onnx';
const MODEL_SIZE = 66759214;
const MODEL_SHA = '317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc';
const MODEL_URL = 'https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx';
const KEY_RE = /^[a-f0-9]{20}$/;

function registerScheme() {
  protocol.registerSchemesAsPrivileged([{
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  }]);
}

function createKaraoke({ downloads, log, getMain }) {
  const root = () => path.join(app.getPath('userData'), 'karaoke');
  const modelsDir = () => path.join(root(), 'models');
  const stemsDir = () => path.join(root(), 'stems');
  const modelPath = () => path.join(modelsDir(), MODEL_NAME);
  const partPath = () => `${modelPath()}.part`;

  let modelState = { downloading: false, frac: 0, received: 0, total: MODEL_SIZE, error: '' };
  let modelJob = null;
  let modelAbort = null;
  let worker = null;
  let workerReady = null;
  let workerReadyResolve = null;
  let workerReadyReject = null;
  let active = null;
  /** Идёт подготовка (скачивание/декодирование) — можно отменить до старта разделения. */
  const preparing = new Map();

  const canceledError = () => Object.assign(new Error('Отменено'), { code: 'karaoke-canceled' });

  const send = (channel, data) => {
    const win = getMain();
    if (!win || win.isDestroyed()) return;
    try { win.webContents.send(channel, data); } catch { /* окно закрывается */ }
  };

  function modelReady() {
    try { return fs.statSync(modelPath()).size === MODEL_SIZE; } catch { return false; }
  }

  function modelPublic() {
    return {
      ready: modelReady(),
      downloading: !!modelState.downloading,
      frac: Number(modelState.frac) || 0,
      received: Number(modelState.received) || 0,
      total: Number(modelState.total) || MODEL_SIZE,
      error: String(modelState.error || ''),
      size: modelReady() ? MODEL_SIZE : 0,
    };
  }

  function emitModel(extra) {
    modelState = { ...modelState, ...(extra || {}) };
    send('karaoke:model', modelPublic());
  }

  function emitProgress(p) {
    send('karaoke:progress', p);
  }

  async function downloadModel() {
    if (modelReady()) return modelPublic();
    if (modelJob) return modelJob;
    const ctrl = new AbortController();
    modelAbort = ctrl;
    modelState = { downloading: true, frac: 0, received: 0, total: MODEL_SIZE, error: '' };
    emitModel();
    modelJob = (async () => {
      const tmp = partPath();
      await fsp.mkdir(modelsDir(), { recursive: true });
      await fsp.rm(tmp, { force: true }).catch(() => {});
      let received = 0;
      let lastEmit = 0;
      const hash = crypto.createHash('sha256');
      try {
        const res = await net.fetch(MODEL_URL, { signal: ctrl.signal, redirect: 'follow' });
        if (!res.ok || !res.body) throw new Error(`Не удалось скачать модель (HTTP ${res.status})`);
        const total = Number(res.headers.get('content-length')) || MODEL_SIZE;
        modelState.total = total;
        const out = fs.createWriteStream(tmp);
        const reader = res.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || !value.length) continue;
            received += value.length;
            hash.update(value);
            const now = Date.now();
            if (now - lastEmit > 120 || received >= total) {
              lastEmit = now;
              emitModel({ frac: total ? Math.min(1, received / total) : 0, received, total });
            }
            if (!out.write(Buffer.from(value))) await new Promise((resolve) => out.once('drain', resolve));
          }
          await new Promise((resolve, reject) => {
            out.once('error', reject);
            out.end(resolve);
          });
        } catch (e) {
          out.destroy();
          throw e;
        }
        if (ctrl.signal.aborted) throw Object.assign(new Error('Отменено'), { code: 'karaoke-model-canceled' });
        const st = await fsp.stat(tmp);
        if (st.size !== MODEL_SIZE) throw new Error(`Модель скачалась не полностью (${st.size} из ${MODEL_SIZE} байт)`);
        const digest = hash.digest('hex');
        if (digest !== MODEL_SHA) throw new Error('Модель повреждена (не совпала контрольная сумма)');
        await fsp.rename(tmp, modelPath());
        modelState = { downloading: false, frac: 1, received: st.size, total: MODEL_SIZE, error: '' };
        emitModel();
        log.info('karaoke: model ready', { size: st.size });
        return modelPublic();
      } catch (e) {
        await fsp.rm(tmp, { force: true }).catch(() => {});
        const canceled = ctrl.signal.aborted || (e && e.code === 'karaoke-model-canceled');
        const message = canceled ? 'Скачивание отменено' : String((e && e.message) || e);
        modelState = { downloading: false, frac: 0, received: 0, total: MODEL_SIZE, error: canceled ? '' : message };
        emitModel();
        if (!canceled) log.warn('karaoke: model download failed', message);
        throw Object.assign(new Error(message), { code: canceled ? 'karaoke-model-canceled' : 'karaoke-model-download' });
      } finally {
        modelAbort = null;
      }
    })().finally(() => {
      modelJob = null;
      modelState.downloading = false;
      emitModel();
    });
    return modelJob;
  }

  function cancelModel() {
    if (modelAbort) {
      modelAbort.abort();
      return true;
    }
    return false;
  }

  async function deleteModel() {
    if (active) throw Object.assign(new Error('Сначала дождитесь окончания разделения трека'), { code: 'karaoke-busy' });
    cancelModel();
    if (modelJob) await modelJob.catch(() => {});
    await fsp.rm(modelsDir(), { recursive: true, force: true }).catch(() => {});
    modelState = { downloading: false, frac: 0, received: 0, total: MODEL_SIZE, error: '' };
    emitModel();
    return modelPublic();
  }

  // ---------- Отдельный процесс ----------

  function ensureWorker() {
    if (worker) return workerReady;
    const p = utilityProcess.fork(path.join(__dirname, 'karaoke-worker.js'), [], {
      serviceName: 'ReMusic Karaoke',
      stdio: 'pipe',
      execArgv: ['--max-old-space-size=512'],
    });
    worker = p;
    workerReady = new Promise((resolve, reject) => {
      workerReadyResolve = resolve;
      workerReadyReject = reject;
    });
    const failReady = (e) => {
      if (workerReadyReject) workerReadyReject(e);
      workerReadyReject = null;
      workerReadyResolve = null;
    };
    p.stdout?.on('data', (d) => { const s = String(d).trim(); if (s) log.info('karaoke worker:', s.slice(0, 2000)); });
    p.stderr?.on('data', (d) => { const s = String(d).trim(); if (s) log.warn('karaoke worker:', s.slice(0, 2000)); });
    p.on('message', (ev) => {
      if (worker !== p) return;
      const msg = ev && ev.data !== undefined ? ev.data : ev;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ready') {
        if (workerReadyResolve) workerReadyResolve();
        workerReadyResolve = null;
        workerReadyReject = null;
        return;
      }
      if (msg.type === 'progress' && active && msg.key === active.key) {
        emitProgress({
          key: msg.key,
          stage: String(msg.stage || ''),
          frac: Math.max(0, Math.min(1, Number(msg.frac) || 0)),
          chunk: Number(msg.chunk) || 0,
          total: Number(msg.total) || 0,
        });
        return;
      }
      if (msg.type === 'done' && active && msg.key === active.key) {
        const a = active;
        active = null;
        a.resolve(msg);
        return;
      }
      if (msg.type === 'error' && active && msg.key === active.key) {
        const a = active;
        active = null;
        const err = new Error(String((msg.error && msg.error.message) || 'Не удалось сделать минусовку'));
        err.code = String((msg.error && msg.error.code) || 'karaoke-failed');
        a.reject(err);
      }
    });
    p.on('exit', (code) => {
      if (code !== 0 && code !== null) log.warn('karaoke: worker exit', code);
      // Старый процесс мог быть убит при отмене уже после запуска нового.
      // Его события не должны трогать состояние нового работника.
      if (worker !== p) return;
      worker = null;
      workerReady = null;
      failReady(Object.assign(new Error('Процесс минусовки завершился'), { code: 'karaoke-worker-died' }));
      if (active) {
        const a = active;
        active = null;
        a.reject(Object.assign(new Error('Процесс минусовки завершился'), { code: 'karaoke-worker-died' }));
      }
    });
    p.on('error', (e) => {
      if (worker !== p) return;
      log.warn('karaoke: worker error', String((e && e.message) || e));
      failReady(Object.assign(new Error('Не удалось запустить процесс минусовки'), { code: 'karaoke-worker-died' }));
    });
    return workerReady;
  }

  async function separate(job) {
    if (active) throw Object.assign(new Error('Уже готовится другая минусовка'), { code: 'karaoke-busy' });
    await ensureWorker();
    if (!worker) throw Object.assign(new Error('Не удалось запустить процесс минусовки'), { code: 'karaoke-worker-died' });
    if (job.prep && job.prep.canceled) throw canceledError();
    return new Promise((resolve, reject) => {
      active = { key: job.key, trackKey: job.trackKey || '', prep: job.prep || null, resolve, reject };
      if (job.prep && job.prep.canceled) {
        active = null;
        reject(canceledError());
        return;
      }
      worker.postMessage({ type: 'separate', ...job, modelPath: modelPath() });
    });
  }

  function cancel(key) {
    const k = String(key || '');
    if (active && (active.key === k || active.trackKey === k)) {
      const a = active;
      active = null;
      if (a.prep) a.prep.canceled = true;
      // Модель загружается синхронно и не читает сообщения: убиваем процесс сразу,
      // чтобы отмена не ждала загрузку и не оставляла «занято» для новой попытки.
      const w = worker;
      worker = null;
      workerReady = null;
      try { if (w) w.kill(); } catch { /* already gone */ }
      a.reject(canceledError());
      return true;
    }
    for (const [hash, prep] of preparing) {
      if (hash === k || prep.trackKey === k) {
        prep.canceled = true;
        if (downloads && typeof downloads.cancel === 'function') downloads.cancel(prep.downloadId);
        return true;
      }
    }
    return false;
  }

  // ---------- Кэш и подготовка ----------

  // Версия формата дорожек. Меняем при исправлении алгоритма, чтобы старый
  // кэш не подсунул минусовку, посчитанную с другой раскладкой/сдвигом.
  const STEM_VERSION = 2;

  function hashKey(trackKey, audio) {
    return crypto.createHash('sha1').update(`${STEM_VERSION}\n${String(trackKey || '')}\n${JSON.stringify(audio || null)}`).digest('hex').slice(0, 20);
  }

  function stemDir(key) {
    return path.join(stemsDir(), key);
  }

  function stemInfo(key) {
    const dir = stemDir(key);
    const inst = path.join(dir, 'instrumental.wav');
    const voc = path.join(dir, 'vocals.wav');
    try {
      const a = fs.statSync(inst);
      const b = fs.statSync(voc);
      if (a.size <= 44 || b.size <= 44) return null;
      // meta.json пишется только после успешной записи обеих дорожек.
      // Без него кэш может указывать на недописанный после отмены файл.
      let meta;
      try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch { return null; }
      if (Number(meta && meta.version) !== STEM_VERSION) return null;
      const duration = Number(meta && meta.duration) || 0;
      return { ready: true, key, duration, bytes: a.size + b.size };
    } catch {
      return null;
    }
  }

  function publicStem(key, duration) {
    return {
      key,
      duration: Number(duration) || 0,
      instrumental: `${SCHEME}://stem/${key}/instrumental.wav`,
      vocals: `${SCHEME}://stem/${key}/vocals.wav`,
    };
  }

  async function prepare(job) {
    const trackKey = String((job && job.key) || '').slice(0, 500);
    if (!trackKey) throw Object.assign(new Error('Не указан трек'), { code: 'karaoke-bad-track' });
    if (!job.audio || typeof job.audio !== 'object') throw Object.assign(new Error('Нет источника звука для этого трека'), { code: 'karaoke-no-audio' });
    const key = hashKey(trackKey, job.audio);
    const cached = stemInfo(key);
    if (cached) return publicStem(key, cached.duration);
    if (!modelReady()) throw Object.assign(new Error('Модель минусовки не скачана'), { code: 'karaoke-model-missing' });
    if (!downloads || typeof downloads.runTemp !== 'function') throw Object.assign(new Error('Скачивание недоступно'), { code: 'karaoke-no-downloads' });
    const id = `kar-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const meta = {
      title: String(job.title || 'Трек'),
      artists: Array.isArray(job.artists) ? job.artists.map(String) : [String(job.artist || '')].filter(Boolean),
      album: String(job.album || ''),
      albumArtist: String(job.albumArtist || ''),
    };
    const prep = { trackKey, downloadId: id, canceled: false };
    preparing.set(key, prep);
    emitProgress({ key, stage: 'download', frac: 0.01 });
    let tempFile = '';
    let tempFolder = '';
    try {
      const dl = await downloads.runTemp({ id, audio: job.audio, meta, quality: job.quality === 'lossless' ? 'lossless' : 'high' });
      if (prep.canceled) throw canceledError();
      tempFile = dl.file;
      tempFolder = path.dirname(tempFile);
      if (prep.canceled) throw canceledError();
      const outDir = stemDir(key);
      await fsp.rm(outDir, { recursive: true, force: true }).catch(() => {});
      const done = await separate({ key, trackKey, audioPath: tempFile, outDir, prep });
      await fsp.writeFile(path.join(outDir, 'meta.json'), JSON.stringify({
        key, version: STEM_VERSION, title: meta.title, duration: Number(done.duration) || 0, created: Date.now(), model: MODEL_NAME,
      }));
      return publicStem(key, done.duration);
    } catch (e) {
      await fsp.rm(stemDir(key), { recursive: true, force: true }).catch(() => {});
      if (prep.canceled || (e && e.code === 'dl-canceled')) throw canceledError();
      throw e;
    } finally {
      preparing.delete(key);
      if (tempFolder && path.resolve(tempFolder).startsWith(path.resolve(downloads.tmpDir()) + path.sep)) {
        await fsp.rm(tempFolder, { recursive: true, force: true }).catch(() => {});
      } else if (tempFile) {
        await fsp.rm(tempFile, { force: true }).catch(() => {});
      }
    }
  }

  function getStem(job) {
    const trackKey = String((job && job.key) || '').slice(0, 500);
    if (!trackKey) throw Object.assign(new Error('Не указан трек'), { code: 'karaoke-bad-track' });
    const k = hashKey(trackKey, job && job.audio ? job.audio : null);
    const hit = stemInfo(k);
    if (!hit) return { ready: false, key: k };
    return { ready: true, ...publicStem(k, hit.duration) };
  }

  async function deleteStem(key) {
    const k = String(key || '');
    if (!KEY_RE.test(k)) throw Object.assign(new Error('Нет такой минусовки'), { code: 'karaoke-not-found' });
    if (active && active.key === k) throw Object.assign(new Error('Минусовка сейчас готовится'), { code: 'karaoke-busy' });
    await fsp.rm(stemDir(k), { recursive: true, force: true }).catch(() => {});
    return true;
  }

  async function cacheInfo() {
    let count = 0;
    let bytes = 0;
    try {
      const dirs = await fsp.readdir(stemsDir(), { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory() || !KEY_RE.test(d.name)) continue;
        const hit = stemInfo(d.name);
        if (hit) { count++; bytes += hit.bytes; }
      }
    } catch { /* cache empty */ }
    return { count, bytes, model: modelPublic() };
  }

  async function clearCache() {
    if (active) throw Object.assign(new Error('Сначала дождитесь окончания разделения трека'), { code: 'karaoke-busy' });
    await fsp.rm(stemsDir(), { recursive: true, force: true }).catch(() => {});
    return { count: 0, bytes: 0, model: modelPublic() };
  }

  // ---------- Выдача WAV ----------

  function textResponse(status, text) {
    return new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' } });
  }

  async function serve(req) {
    let u;
    try { u = new URL(req.url); } catch { return textResponse(400, 'bad url'); }
    if (u.hostname !== 'stem') return textResponse(404, 'not found');
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length !== 2 || !KEY_RE.test(parts[0]) || !['instrumental.wav', 'vocals.wav'].includes(parts[1])) return textResponse(404, 'not found');
    const file = path.join(stemsDir(), parts[0], parts[1]);
    const base = path.resolve(stemsDir());
    if (!path.resolve(file).startsWith(base + path.sep)) return textResponse(403, 'forbidden');
    let size = 0;
    try { size = (await fsp.stat(file)).size; } catch { return textResponse(404, 'not found'); }
    if (size <= 44) return textResponse(404, 'empty');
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
      'Content-Type': 'audio/wav',
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    };
    if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    if (req.method === 'HEAD') return new Response(null, { status: partial ? 206 : 200, headers });
    const stream = fs.createReadStream(file, { start, end });
    return new Response(Readable.toWeb(stream), { status: partial ? 206 : 200, headers });
  }

  function setupProtocol() {
    protocol.handle(SCHEME, (req) => serve(req).catch((e) => {
      log.warn('karaoke: serve failed', String((e && e.message) || e));
      return textResponse(500, 'error');
    }));
  }

  // ---------- IPC ----------

  function wrap(fn) {
    return async (_e, ...args) => {
      try {
        return { ok: true, data: await fn(...args) };
      } catch (e) {
        const code = (e && e.code) || 'karaoke-error';
        if (code !== 'karaoke-canceled') log.warn('karaoke failed', { code, message: e && e.message });
        return { ok: false, error: { message: String((e && e.message) || e), code } };
      }
    };
  }

  function setupIpc() {
    ipcMain.handle('karaoke:model-status', wrap(() => modelPublic()));
    ipcMain.handle('karaoke:download-model', wrap(() => downloadModel()));
    ipcMain.handle('karaoke:cancel-model', wrap(() => cancelModel()));
    ipcMain.handle('karaoke:delete-model', wrap(() => deleteModel()));
    ipcMain.handle('karaoke:stem', wrap((key) => getStem(key)));
    ipcMain.handle('karaoke:prepare', wrap((job) => prepare(job)));
    ipcMain.handle('karaoke:cancel', wrap((key) => cancel(key)));
    ipcMain.handle('karaoke:delete-stem', wrap((key) => deleteStem(key)));
    ipcMain.handle('karaoke:cache-info', wrap(() => cacheInfo()));
    ipcMain.handle('karaoke:clear-cache', wrap(() => clearCache()));
  }

  function dispose() {
    cancelModel();
    if (worker) {
      try { worker.kill(); } catch { /* ignore */ }
      worker = null;
    }
  }

  return { registerScheme, setupProtocol, setupIpc, prepare, getStem, cacheInfo, modelPublic, dispose };
}

module.exports = { createKaraoke, registerScheme, SCHEME, MODEL_SIZE, MODEL_SHA };