'use strict';
// Проверка детектора ударных (src/renderer/js/beat.js) на синтетических треках:
// бочка, бас (в том числе между ударами и с «накачкой»), хэты, малый барабан, пэд, брейки, смена темпа.
// node test/beat-core.js [-v]
const path = require('path');
global.window = { V: {} };
require(path.join(__dirname, '..', 'src', 'renderer', 'js', 'beat.js'));
const { BeatCore } = global.window.V;

const SR = 48000;
const verbose = process.argv.includes('-v');
let seed = 12345;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const noise = () => rnd() * 2 - 1;

function biquad(type, f0, q = Math.SQRT1_2) {
  const w = (2 * Math.PI * f0) / SR;
  const cos = Math.cos(w);
  const al = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === 'lp') [b0, b1, b2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
  else [b0, b1, b2] = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
  const a0 = 1 + al;
  const a1 = -2 * cos;
  const a2 = 1 - al;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => {
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
}

/** Трек: bpm, длительность, шаблоны. Возвращает { x, kicks: [времена ударов бочки] }. */
function track(o) {
  const dur = o.dur || 30;
  const N = Math.round(dur * SR);
  const x = new Float32Array(N);
  const kicks = [];
  const snares = [];
  const beatAt = (b) => (o.tempo ? o.tempo(b) : (b * 60) / o.bpm);
  const beats = [];
  for (let b = 0; ; b++) {
    const t = beatAt(b);
    if (t >= dur) break;
    beats.push(t);
  }
  const addKick = (t0, amp) => {
    kicks.push(t0);
    const i0 = Math.round(t0 * SR);
    let ph = 0;
    for (let i = 0; i < SR * 0.35 && i0 + i < N; i++) {
      const t = i / SR;
      const f = 48 + 110 * Math.exp(-t / 0.03);
      ph += (2 * Math.PI * f) / SR;
      const env = Math.min(1, t / 0.002) * Math.exp(-t / (o.kickDecay || 0.13));
      x[i0 + i] += amp * env * Math.sin(ph) + (t < 0.004 ? amp * 0.3 * noise() : 0);
    }
  };
  const addSnare = (t0, amp) => {
    snares.push(t0);
    const i0 = Math.round(t0 * SR);
    for (let i = 0; i < SR * 0.25 && i0 + i < N; i++) {
      const t = i / SR;
      x[i0 + i] += amp * (0.6 * noise() * Math.exp(-t / 0.08) + 0.5 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t / 0.06));
    }
  };
  const addHat = (t0, amp) => {
    const i0 = Math.round(t0 * SR);
    let prev = 0;
    for (let i = 0; i < SR * 0.06 && i0 + i < N; i++) {
      const n = noise();
      x[i0 + i] += amp * (n - prev) * Math.exp(-i / SR / 0.02);
      prev = n;
    }
  };
  for (let bi = 0; bi < beats.length - 1; bi++) {
    const t = beats[bi];
    const P = beats[bi + 1] - t;
    const bar = bi % 4;
    const inBreak = o.breaks && o.breaks.some(([a, b]) => t >= a && t < b);
    if (!inBreak) {
      for (const [pos, amp] of o.kick(bar, bi)) addKick(t + pos * P, amp);
      if (o.snare) for (const [pos, amp] of o.snare(bar)) addSnare(t + pos * P, amp);
    }
    if (o.hats) for (let s = 0; s < 2; s++) addHat(t + (s * P) / 2, o.hats * (s ? 0.6 : 1));
  }
  // Бас: пила через НЧ-фильтр, ноты по восьмым (или по o.bassNotes), с «накачкой» от бочки.
  if (o.bass) {
    const lp = biquad('lp', 380, 0.9);
    const notes = [41.2, 55, 49, 61.7, 43.65, 55, 65.4, 49];
    let ph = 0;
    let k = 0;
    for (let i = 0; i < N; i++) {
      const t = i / SR;
      while (k + 1 < beats.length && beats[k + 1] <= t) k++;
      const P = (beats[k + 1] || beats[k] + 0.5) - beats[k];
      const pos = (t - beats[k]) / P;
      const half = pos >= 0.5 ? 1 : 0;
      const step = k * 2 + half;
      const f = notes[Math.floor(step / (o.bassRate || 1)) % notes.length];
      ph = (ph + f / SR) % 1;
      const local = (pos % 0.5) * P;
      let env = o.bassAttack ? Math.min(1, local / o.bassAttack) : 1;
      if (o.bassStacc) env *= Math.exp(-local / o.bassStacc);
      let pump = 1;
      if (o.pump) {
        const lastKick = kicks.reduce((m, kt) => (kt <= t && kt > m ? kt : m), -9);
        pump = 1 - o.pump * Math.exp(-(t - lastKick) / 0.12);
      }
      x[i] += o.bass * pump * env * lp(2 * ph - 1);
    }
  }
  if (o.pad) {
    for (let i = 0; i < N; i++) {
      const t = i / SR;
      x[i] += o.pad * (Math.sin(2 * Math.PI * 220 * t) + 0.7 * Math.sin(2 * Math.PI * 277.2 * t) + 0.6 * Math.sin(2 * Math.PI * 329.6 * t));
    }
  }
  if (o.limit) for (let i = 0; i < N; i++) x[i] = Math.tanh(x[i] * o.limit) / Math.tanh(o.limit);
  const g = o.gain || 0.5;
  for (let i = 0; i < N; i++) x[i] *= g;
  kicks.sort((a, b) => a - b);
  snares.sort((a, b) => a - b);
  return { x, kicks, snares, hits: kicks.concat(snares).sort((a, b) => a - b), beats };
}

function analyse(name, tr, expect) {
  const hp = biquad('hp', 35);
  const lp1 = biquad('lp', 150);
  const lp2 = biquad('lp', 150);
  const y = new Float32Array(tr.x.length);
  for (let i = 0; i < y.length; i++) y[i] = lp2(lp1(hp(tr.x[i])));
  const h1 = biquad('hp', 1800), h2 = biquad('hp', 1800), h3 = biquad('lp', 6000);
  const z = new Float32Array(tr.x.length);
  for (let i = 0; i < z.length; i++) z[i] = h3(h2(h1(tr.x[i])));
  const core = new BeatCore(SR);
  const ev = [];
  let i = 0;
  while (i < y.length) {
    const n = Math.min(y.length - i, 128 * (2 + Math.floor(rnd() * 10)));
    // Как в приложении (beat.js → tick): обе полосы через feed2, кусками по 5 мс по очереди.
    for (const e of core.feed2(y, i, z, i, i + n, (i + n) / SR)) ev.push(e);
    i += n;
  }
  // Вспышки — все удары и достроенные доли (повтор «confirm» сливается с уже показанной вспышкой).
  const flashes = ev.filter((e) => !e.confirm);
  const WARM = 3;
  const end = tr.x.length / SR - 0.3;
  const kicks = tr.kicks.filter((t) => t > WARM && t < end);
  const near = (t, arr) => arr.some((k) => t - k >= -0.06 && t - k <= 0.09);
  const fl = flashes.filter((e) => e.t > WARM);
  const strong = fl.filter((e) => e.strength >= 0.5);
  const hitK = kicks.filter((k) => fl.some((e) => e.t - k >= -0.06 && e.t - k <= 0.09));
  const recall = hitK.length / Math.max(1, kicks.length);
  // «В ритм»: сильная вспышка на ударе или на восьмой доле (ноты синтетического баса идут восьмыми).
  const eighths = [];
  for (let i = 0; i + 1 < tr.beats.length; i++) eighths.push(tr.beats[i], (tr.beats[i] + tr.beats[i + 1]) / 2);
  const rhythm = tr.hits.concat(eighths);
  const precision = strong.filter((e) => near(e.t, rhythm)).length / Math.max(1, strong.length);
  const drums = tr.hits.filter((t) => t > WARM && t < end);
  const cover = drums.filter((k) => fl.some((e) => e.t - k >= -0.06 && e.t - k <= 0.09)).length / Math.max(1, drums.length);
  const sK = fl.filter((e) => near(e.t, tr.hits)).map((e) => e.strength);
  const sO = fl.filter((e) => !near(e.t, tr.hits)).map((e) => e.strength);
  const avg = (a) => (a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2) : 0);
  const preds = (a, b) => ev.filter((e) => e.kind === 'pred' && e.t >= a && e.t < b).length;
  const s = core.stats;
  const r = { kicks: kicks.length, flashes: fl.length, strong: strong.length, recall: +recall.toFixed(3), drums: +cover.toFixed(3), precision: +precision.toFixed(3), sDrum: avg(sK), sOther: avg(sO), other: sO.length, bpm: core.period ? +(60 / core.period).toFixed(1) : 0, locked: core.locked, preds: s.pred };
  if (expect.window) r.predsInWindow = preds(expect.window[0] + 1, expect.window[1] - 1);
  let ok = true;
  if (expect.recall !== undefined && r.recall < expect.recall) ok = false;
  if (expect.precision !== undefined && r.precision < expect.precision) ok = false;
  if (expect.maxStrong !== undefined && r.strong > expect.maxStrong) ok = false;
  if (expect.drums !== undefined && r.drums < expect.drums) ok = false;
  if (expect.maxPreds !== undefined && r.predsInWindow > expect.maxPreds) ok = false;
  if (expect.bpm && Math.abs(r.bpm - expect.bpm) > expect.bpm * 0.04 && Math.abs(r.bpm - expect.bpm / 2) > 3 && Math.abs(r.bpm - expect.bpm * 2) > 6) ok = false;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${JSON.stringify(r).replace(/"/g, '')}`);
  if (verbose && expect.window) {
    const [a, b] = expect.window;
    console.log('   kicks', tr.kicks.filter((t) => t >= a && t < b).map((t) => t.toFixed(3)).join(' '));
    console.log('   ev   ', ev.filter((e) => e.t >= a && e.t < b).map((e) => `${e.kind[0]}${e.confirm ? 'c' : ''}${e.t.toFixed(3)}`).join(' '));
  }
  return ok;
}

const four = () => [[0, 1]];
const backbeat = (bar) => (bar % 2 ? [[0, 0.9]] : []);
const scen = [
  ['house 124: бас между ударами, накачка', { bpm: 124, kick: four, bass: 0.55, pump: 0.7, hats: 0.05, pad: 0.05 }, { recall: 0.97, precision: 0.8, bpm: 124 }],
  ['через раз: сильная/слабая бочка', { bpm: 124, kick: (bar, bi) => [[0, bi % 2 ? 0.4 : 1]], bass: 0.4, hats: 0.05 }, { recall: 0.95, bpm: 124 }],
  ['поп/рок 100: бочка на 1 и 3, малый на 2 и 4', { bpm: 100, kick: (bar) => (bar % 2 ? [] : [[0, 1]]), snare: backbeat, bass: 0.35, bassStacc: 0.3, hats: 0.04, pad: 0.06 }, { recall: 0.97, drums: 0.95, precision: 0.9, bpm: 100 }],
  ['хип-хоп 90: бочка 1, 2.5, 3 + малый на 2 и 4', { bpm: 90, kick: (bar) => (bar === 0 ? [[0, 1]] : bar === 1 ? [[0.5, 0.8]] : bar === 2 ? [[0, 1]] : []), snare: backbeat, bass: 0.35, bassStacc: 0.25, hats: 0.04 }, { recall: 0.95, drums: 0.95, precision: 0.9 }],
  ['рок 140, плотный мастер (лимитер)', { bpm: 140, kick: (bar) => (bar % 2 === 0 ? [[0, 1], [0.5, 0.7]] : [[0, 0.9]]), snare: backbeat, bass: 0.5, pad: 0.12, hats: 0.06, limit: 2, gain: 0.8 }, { recall: 0.9, drums: 0.9, precision: 0.8 }],
  ['драм-н-бейс 174', { bpm: 174, kick: (bar) => (bar === 0 ? [[0, 1]] : bar === 2 ? [[0.5, 0.9]] : []), snare: backbeat, bass: 0.45, hats: 0.05 }, { recall: 0.9, drums: 0.9, precision: 0.85 }],
  ['брейк 8 с без бочки (бас и пэд остаются)', { bpm: 128, dur: 36, kick: four, bass: 0.5, hats: 0.04, pad: 0.06, breaks: [[14, 22]] }, { recall: 0.97, window: [14, 22], maxPreds: 4 }],
  ['смена темпа 100→130', { tempo: (b) => { let t = 0; for (let i = 0; i < b; i++) t += 60 / (100 + Math.min(30, i * 0.5)); return t; }, dur: 36, kick: four, bass: 0.4, hats: 0.04 }, { recall: 0.95 }],
  ['только пэд, без баса и ударных', { bpm: 72, kick: () => [], pad: 0.2 }, { maxStrong: 3 }],
  ['тихая запись (−30 дБ)', { bpm: 118, kick: four, snare: backbeat, bass: 0.4, hats: 0.04, gain: 0.016 }, { recall: 0.95, drums: 0.95, bpm: 118 }],
];
let bad = 0;
for (const [name, o, e] of scen) if (!analyse(name, track(o), e)) bad++;
console.log(bad ? `ПРОВАЛОВ: ${bad}` : 'все проверки пройдены');
process.exit(bad ? 1 : 0);
