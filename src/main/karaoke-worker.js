'use strict';

/*
 * Отдельный процесс для минусовки. Здесь тяжёлая работа: декодирование, MDX-Net
 * и запись WAV. Главный процесс и интерфейс при этом не зависают, а приоритет
 * процесса опущен ниже обычного, чтобы компьютер оставался отзывчивым.
 * Модель сначала пробует WebGPU: на поддерживаемой видеокарте это в разы
 * быстрее CPU; если адаптера нет — автоматически откатывается на CPU.
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const ort = require('onnxruntime-node');
const { N_FFT, DIM_F, DIM_T, HOP, rfft6144, irfft6144 } = require('./karaoke-fft');

const SR = 44100;
const CHUNK = HOP * (DIM_T - 1);
const TRIM = N_FFT / 2;
const GEN = CHUNK - 2 * TRIM;
const COMPENSATE = 1.022;
const MODEL_SIZE = 66759214;

const win = new Float32Array(N_FFT);
const nrm = new Float32Array(N_FFT);
for (let i = 0; i < N_FFT; i++) {
  win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT);
  nrm[i] = win[i] * win[i];
}

let cancelKey = '';
let busy = false;

function say(msg) {
  try { process.parentPort.postMessage(msg); } catch { /* main closed */ }
}

function priorityLow() {
  try { os.setPriority(process.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not supported */ }
}

function stftChunk(L, R, off) {
  const out = new Float32Array(4 * DIM_F * DIM_T);
  const frame = new Float64Array(N_FFT);
  const re = new Float64Array(DIM_F);
  const im = new Float64Array(DIM_F);
  for (let ch = 0; ch < 2; ch++) {
    const x = ch === 0 ? L : R;
    const xp = new Float32Array(CHUNK + N_FFT);
    for (let i = 0; i < TRIM; i++) xp[i] = x[off + TRIM - i];
    xp.set(x.subarray(off, off + CHUNK), TRIM);
    for (let i = 0; i < TRIM; i++) xp[TRIM + CHUNK + i] = x[off + CHUNK - 2 - i];
    for (let t = 0; t < DIM_T; t++) {
      const base = t * HOP;
      for (let n = 0; n < N_FFT; n++) frame[n] = xp[base + n] * win[n];
      rfft6144(frame, 0, re, im);
      for (let b = 0; b < DIM_F; b++) {
        const p = (ch * 2 * DIM_F + b) * DIM_T + t;
        out[p] = re[b];
        out[p + DIM_F * DIM_T] = im[b];
      }
    }
  }
  return out;
}

function istftChunk(data, base, outL, outR) {
  const accL = new Float64Array(CHUNK + N_FFT);
  const accR = new Float64Array(CHUNK + N_FFT);
  const norm = new Float64Array(CHUNK + N_FFT);
  const cRe = new Float64Array(DIM_F);
  const cIm = new Float64Array(DIM_F);
  const tmp = new Float64Array(N_FFT);
  for (let t = 0; t < DIM_T; t++) {
    for (let ch = 0; ch < 2; ch++) {
      const chOff = ch * 2 * DIM_F * DIM_T;
      for (let b = 0; b < DIM_F; b++) {
        const p = chOff + b * DIM_T + t;
        cRe[b] = data[p];
        cIm[b] = data[p + DIM_F * DIM_T];
      }
      irfft6144(cRe, cIm, tmp);
      const acc = ch === 0 ? accL : accR;
      const bo = t * HOP;
      for (let n = 0; n < N_FFT; n++) acc[bo + n] += tmp[n] * win[n];
    }
    for (let n = 0; n < N_FFT; n++) norm[t * HOP + n] += nrm[n];
  }
  const lim = outL.length;
  for (let n = 0; n < CHUNK; n++) {
    const q = TRIM + n;
    const g = norm[q] > 1e-8 ? 1 / norm[q] : 0;
    const p = base + n;
    if (p >= lim) break;
    outL[p] = accL[q] * g;
    outR[p] = accR[q] * g;
  }
}

async function writeWav(file, L, R) {
  const fh = await fsp.open(file, 'w');
  try {
    const len = L.length;
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + len * 4, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(2, 22);
    header.writeUInt32LE(SR, 24);
    header.writeUInt32LE(SR * 4, 28);
    header.writeUInt16LE(4, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(len * 4, 40);
    await fh.write(header);
    const step = 32768;
    for (let o = 0; o < len; o += step) {
      const n = Math.min(step, len - o);
      const b = Buffer.allocUnsafe(n * 4);
      for (let i = 0; i < n; i++) {
        const l = Math.max(-1, Math.min(1, L[o + i]));
        const r = Math.max(-1, Math.min(1, R[o + i]));
        b.writeInt16LE(Math.round(l * 32767), i * 4);
        b.writeInt16LE(Math.round(r * 32767), i * 4 + 2);
      }
      await fh.write(b);
    }
  } finally {
    await fh.close();
  }
}

function sessionOptions(ep) {
  const opts = {
    executionProviders: [ep],
    graphOptimizationLevel: 'all',
    executionMode: 'sequential',
    enableCpuMemArena: false,
    enableMemPattern: false,
  };
  if (ep === 'cpu') {
    // Не забираем все ядра: 2–3 потока оставляют систему отзывчивой.
    opts.intraOpNumThreads = Math.max(1, Math.min(3, Math.floor((os.cpus().length || 4) / 2)));
    opts.interOpNumThreads = 1;
  }
  return opts;
}

// WebGPU считает ту же модель в 10–15 раз быстрее CPU. Если адаптера или
// поддержки оператора нет, тихо откатываемся на CPU, а не роняем минусовку.
async function openSession(modelPath, wanted) {
  const pref = String(wanted || 'auto').toLowerCase();
  const order = pref === 'cpu' ? ['cpu'] : pref === 'dml' ? ['dml', 'cpu'] : pref === 'webgpu' ? ['webgpu', 'cpu'] : ['webgpu', 'cpu'];
  let last = null;
  for (const ep of order) {
    try {
      const sess = await ort.InferenceSession.create(modelPath, sessionOptions(ep));
      return { sess, provider: ep };
    } catch (e) {
      last = e;
      if (ep !== 'cpu') console.error('[karaoke] provider ' + ep + ' failed, fallback to CPU:', e && e.message);
    }
  }
  throw last || new Error('Не удалось запустить модель минусовки');
}

async function separate(job) {
  const { key, audioPath, outDir } = job;
  const modelPath = String(job.modelPath || '');
  const modelStat = await fsp.stat(modelPath).catch(() => null);
  if (!modelStat || modelStat.size !== MODEL_SIZE) throw new Error('Модель минусовки не найдена или повреждена');
  await fsp.mkdir(outDir, { recursive: true });
  say({ type: 'progress', key, stage: 'decode', frac: 0.02 });
  const decode = (await import('@audio/decode')).default;
  const resample = (await import('@audio/resample-sinc')).default;
  const buf = await fsp.readFile(audioPath);
  const dec = await decode(buf);
  let L = dec.channelData[0];
  let R = dec.channelData[1] || dec.channelData[0];
  if (dec.sampleRate !== SR) {
    L = resample(L, { from: dec.sampleRate, to: SR });
    R = resample(R, { from: dec.sampleRate, to: SR });
  }
  const n = Math.min(L.length, R.length);
  if (!n) throw new Error('В треке нет звука');
  const mixL = Float32Array.from(L.subarray(0, n));
  const mixR = Float32Array.from(R.subarray(0, n));
  L = null;
  R = null;
  if (cancelKey === key) throw Object.assign(new Error('Отменено'), { code: 'karaoke-canceled' });
  say({ type: 'progress', key, stage: 'model', frac: 0.06 });
  const opened = await openSession(modelPath, process.env.YRM_KARAOKE_EP || 'auto');
  let sess = opened.sess;
  let provider = opened.provider;
  let inName = sess.inputNames[0];
  let outName = sess.outputNames[0];
  say({ type: 'progress', key, stage: 'model', frac: 0.06, provider });
  if (cancelKey === key) {
    try { await sess.release(); } catch { /* ignore */ }
    throw Object.assign(new Error('Отменено'), { code: 'karaoke-canceled' });
  }
  const pad = GEN - (n % GEN);
  const total = n + pad + 2 * TRIM;
  const padL = new Float32Array(total);
  const padR = new Float32Array(total);
  // Не сдвигаем микс на TRIM: stftChunk сам добавляет слева окно/отражение.
  // Иначе инструментал отстаёт на 3072 отсчёта, а вокал (mix − instrumental)
  // получает копию инструментала — при 100% вокала слышно дублирование.
  padL.set(mixL, 0);
  padR.set(mixR, 0);
  const instL = new Float32Array(n + pad);
  const instR = new Float32Array(n + pad);
  const starts = [];
  for (let s = 0; s < n + pad; s += GEN) starts.push(s);
  let retriedGpu = false;
  for (let i = 0; i < starts.length; i++) {
    if (cancelKey === key) throw Object.assign(new Error('Отменено'), { code: 'karaoke-canceled' });
    const s = starts[i];
    const input = stftChunk(padL, padR, s);
    const tensor = new ort.Tensor('float32', input, [1, 4, DIM_F, DIM_T]);
    let out;
    try {
      out = await sess.run({ [inName]: tensor });
    } catch (e) {
      if (provider !== 'cpu' && !retriedGpu) {
        retriedGpu = true;
        console.error('[karaoke] provider ' + provider + ' run failed, fallback to CPU:', e && e.message);
        try { await sess.release(); } catch { /* ignore */ }
        const cpu = await openSession(modelPath, 'cpu');
        sess = cpu.sess;
        provider = cpu.provider;
        inName = sess.inputNames[0];
        outName = sess.outputNames[0];
        instL.fill(0);
        instR.fill(0);
        say({ type: 'progress', key, stage: 'model', frac: 0.06, provider });
        i = -1;
        continue;
      }
      throw e;
    }
    istftChunk(out[outName].data, s, instL, instR);
    say({
      type: 'progress',
      key,
      stage: 'separate',
      frac: 0.1 + 0.8 * ((i + 1) / starts.length),
      chunk: i + 1,
      total: starts.length,
      provider,
    });
  }
  try { await sess.release(); } catch { /* ignore */ }
  if (cancelKey === key) throw Object.assign(new Error('Отменено'), { code: 'karaoke-canceled' });
  say({ type: 'progress', key, stage: 'write', frac: 0.92 });
  const vocL = new Float32Array(n);
  const vocR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = instL[i] * COMPENSATE;
    const b = instR[i] * COMPENSATE;
    instL[i] = a;
    instR[i] = b;
    vocL[i] = mixL[i] - a;
    vocR[i] = mixR[i] - b;
  }
  const instFile = path.join(outDir, 'instrumental.wav');
  const vocFile = path.join(outDir, 'vocals.wav');
  await writeWav(instFile, instL.subarray(0, n), instR.subarray(0, n));
  await writeWav(vocFile, vocL, vocR);
  say({ type: 'done', key, duration: n / SR, files: { instrumental: instFile, vocals: vocFile } });
}

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'cancel') {
    cancelKey = String(msg.key || '');
    return;
  }
  if (msg.type !== 'separate') return;
  if (busy) {
    say({ type: 'error', key: msg.key, error: { message: 'Уже готовится другая минусовка', code: 'karaoke-busy' } });
    return;
  }
  busy = true;
  cancelKey = '';
  priorityLow();
  try {
    await separate(msg);
  } catch (e) {
    const code = (e && e.code) || 'karaoke-failed';
    if (code !== 'karaoke-canceled') {
      try { console.error('[karaoke]', e && e.stack ? e.stack : e); } catch { /* ignore */ }
    }
    say({ type: 'error', key: msg.key, error: { message: String((e && e.message) || e), code } });
  } finally {
    busy = false;
    cancelKey = '';
  }
}

if (process.parentPort) {
  process.parentPort.on('message', (e) => { handle(e && e.data).catch(() => {}); });
  say({ type: 'ready' });
} else {
  console.error('karaoke-worker: запускайте через utilityProcess');
}