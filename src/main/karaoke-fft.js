'use strict';

/*
 * Быстрое FFT 6144 точек для MDX-Net: 6144 = 3 x 2048, поэтому считаем три обычных
 * комплексных FFT по 2048 и сшиваем их поворотами (radix-3). fft.js умеет только
 * степени двойки, а 6144 — нет. Обратное преобразование сделано тем же способом,
 * без потери точности: проверено на numpy (ошибка ~1e-13).
 */

const FFT = require('fft.js');
const N_FFT = 6144;
const DIM_F = 3072;
const DIM_T = 256;
const HOP = 1024;
const M = 2048;

const fft = new FFT(M);
const tw1r = new Float64Array(M);
const tw1i = new Float64Array(M);
const tw2r = new Float64Array(M);
const tw2i = new Float64Array(M);
for (let k = 0; k < M; k++) {
  const a = (-2 * Math.PI * k) / N_FFT;
  tw1r[k] = Math.cos(a);
  tw1i[k] = Math.sin(a);
  tw2r[k] = Math.cos(2 * a);
  tw2i[k] = Math.sin(2 * a);
}
const S3 = Math.sqrt(3) / 2;
const U_R = -0.5;
const U_I = S3; // w* = exp(+2*pi*i/3)
const V_R = -0.5;
const V_I = -S3; // (w*)^2

// Буферы повторного использования: преобразования всегда идут по одному.
const ar0 = new Float64Array(M);
const ai0 = new Float64Array(M);
const ar1 = new Float64Array(M);
const ai1 = new Float64Array(M);
const ar2 = new Float64Array(M);
const ai2 = new Float64Array(M);
const spec = new Float64Array(2 * M);
const realIn = new Float64Array(M);
const br0 = new Float64Array(M);
const bi0 = new Float64Array(M);
const br1 = new Float64Array(M);
const bi1 = new Float64Array(M);
const br2 = new Float64Array(M);
const bi2 = new Float64Array(M);
const cdata = new Float64Array(2 * M);
const cres = new Float64Array(2 * M);

function loadReal(src, off, stride, dst) {
  for (let n = 0; n < M; n++) dst[n] = src[off + stride * n];
}

/** rfft 6144: вход x[off .. off+6144), выход 3072 бина (без Найквиста). */
function rfft6144(x, off, outRe, outIm) {
  loadReal(x, off, 3, realIn);
  fft.realTransform(spec, realIn);
  for (let k = 0; k <= M / 2; k++) { ar0[k] = spec[2 * k]; ai0[k] = spec[2 * k + 1]; }
  for (let k = M / 2 + 1; k < M; k++) { ar0[k] = ar0[M - k]; ai0[k] = -ai0[M - k]; }

  loadReal(x, off + 1, 3, realIn);
  fft.realTransform(spec, realIn);
  for (let k = 0; k <= M / 2; k++) { ar1[k] = spec[2 * k]; ai1[k] = spec[2 * k + 1]; }
  for (let k = M / 2 + 1; k < M; k++) { ar1[k] = ar1[M - k]; ai1[k] = -ai1[M - k]; }

  loadReal(x, off + 2, 3, realIn);
  fft.realTransform(spec, realIn);
  for (let k = 0; k <= M / 2; k++) { ar2[k] = spec[2 * k]; ai2[k] = spec[2 * k + 1]; }
  for (let k = M / 2 + 1; k < M; k++) { ar2[k] = ar2[M - k]; ai2[k] = -ai2[M - k]; }

  for (let k = 0; k < M; k++) {
    const b0r = ar0[k];
    const b0i = ai0[k];
    const c1r = tw1r[k];
    const c1i = tw1i[k];
    const c2r = tw2r[k];
    const c2i = tw2i[k];
    const b1r = ar1[k] * c1r - ai1[k] * c1i;
    const b1i = ar1[k] * c1i + ai1[k] * c1r;
    const b2r = ar2[k] * c2r - ai2[k] * c2i;
    const b2i = ar2[k] * c2i + ai2[k] * c2r;
    outRe[k] = b0r + b1r + b2r;
    outIm[k] = b0i + b1i + b2i;
    if (k < M / 2) {
      outRe[k + M] = b0r - 0.5 * b1r + S3 * b1i - 0.5 * b2r - S3 * b2i;
      outIm[k + M] = b0i - 0.5 * b1i - S3 * b1r + S3 * b2r - 0.5 * b2i;
    }
  }
}

/** irfft 6144: вход 3072 бина, выход 6144 сэмпла (Найквист = 0, как в numpy). */
function irfft6144(cRe, cIm, out) {
  for (let k = 0; k < M; k++) {
    const y0r = cRe[k];
    const y0i = cIm[k];
    let y1r;
    let y1i;
    if (k + M < DIM_F) {
      y1r = cRe[k + M];
      y1i = cIm[k + M];
    } else if (k + M === DIM_F) {
      y1r = 0;
      y1i = 0;
    } else {
      const q = 2 * DIM_F - (k + M);
      y1r = cRe[q];
      y1i = -cIm[q];
    }
    const q = M - k;
    const y2r = cRe[q];
    const y2i = -cIm[q];

    br0[k] = (y0r + y1r + y2r) / 3;
    bi0[k] = (y0i + y1i + y2i) / 3;
    br1[k] = (y0r + U_R * y1r - U_I * y1i + V_R * y2r - V_I * y2i) / 3;
    bi1[k] = (y0i + U_R * y1i + U_I * y1r + V_R * y2i + V_I * y2r) / 3;
    br2[k] = (y0r + V_R * y1r - V_I * y1i + U_R * y2r - U_I * y2i) / 3;
    bi2[k] = (y0i + V_R * y1i + V_I * y1r + U_R * y2i + U_I * y2r) / 3;
  }

  for (let r = 0; r < 3; r++) {
    const rr = r === 0 ? br0 : r === 1 ? br1 : br2;
    const ri = r === 0 ? bi0 : r === 1 ? bi1 : bi2;
    if (r === 0) {
      for (let k = 0; k < M; k++) { cdata[2 * k] = rr[k]; cdata[2 * k + 1] = ri[k]; }
    } else {
      const tr = r === 1 ? tw1r : tw2r;
      const ti = r === 1 ? tw1i : tw2i;
      for (let k = 0; k < M; k++) {
        const xr = rr[k];
        const xi = ri[k];
        // Обратный поворот: exp(+iθ), поэтому мнимая часть знака меняется.
        cdata[2 * k] = xr * tr[k] + xi * ti[k];
        cdata[2 * k + 1] = xi * tr[k] - xr * ti[k];
      }
    }
    fft.inverseTransform(cres, cdata);
    for (let n = 0; n < M; n++) out[3 * n + r] = cres[2 * n];
  }
}

module.exports = { N_FFT, DIM_F, DIM_T, HOP, rfft6144, irfft6144 };