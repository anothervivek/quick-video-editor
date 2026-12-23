// Audio sync: line up recordings of the same moment (camera angles, an external
// microphone) by cross-correlating their sound.
//
//   POST /api/sync {ref: name, others: [name], maxOffset?: s}
//     -> {results: [{media, offset, confidence, score, fine}]}
//
// `offset` (seconds) says how much later `media` started recording than `ref`:
// the moment at ref time r is at media time r - offset (negative = it started
// earlier). `confidence` is 0..1.
//
// 1. Each file's sound is decoded by ffmpeg to 8 kHz mono.
// 2. Coarse: an onset envelope per 10 ms (rise of the log energy, so level,
//    EQ and steady noise matter little) is cross-correlated over the whole
//    length with an FFT, so offsets of many minutes are found.
// 3. Fine: around the coarse peak the waveforms themselves are correlated
//    (±25 ms, sub-sample peak), for frame-exact placement.

import { spawn } from 'node:child_process';
import { FFMPEG, track } from './bin.js';
import { mediaPath } from './media.js';

const RATE = 8000;
const HOP = 80; // 10 ms
const MAX_SECONDS = 60 * 60; // decode at most an hour of each file
const fail = (status, message) => Object.assign(new Error(message), { status });

/** Mono float samples of a whole file at RATE (null when it has no sound). */
export function decodeAudio(file, rate = RATE) {
  return new Promise((resolve, reject) => {
    const proc = track(spawn(FFMPEG, ['-v', 'error', '-nostdin', '-i', file, '-t', String(MAX_SECONDS), '-vn', '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-']));
    const chunks = [];
    let err = '';
    proc.stdout.on('data', (d) => chunks.push(d));
    proc.stderr.on('data', (d) => (err += d));
    proc.on('error', reject);
    proc.on('close', (code) => {
      const buf = Buffer.concat(chunks);
      if (code !== 0 && !buf.length) {
        if (/does not contain any stream|matches no streams|Output file #0 does not contain/i.test(err)) return resolve(null);
        return reject(new Error(`Could not read the audio: ${err.trim().split('\n').pop() || code}`));
      }
      const out = new Float32Array(Math.floor(buf.length / 4));
      new Uint8Array(out.buffer).set(buf.subarray(0, out.length * 4));
      resolve(out.length ? out : null);
    });
  });
}

// ---------------------------------------------------------------- features

/** Onset envelope: positive rise of log energy per 10 ms frame, zero mean, unit variance. */
export function onsetEnvelope(x) {
  const n = Math.floor(x.length / HOP);
  const loge = new Float64Array(n);
  // A simple pre-emphasis keeps low rumble (and a low-cut mic vs. a full-range one) from dominating.
  let prev = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * HOP; j < (i + 1) * HOP; j++) { const v = x[j] - 0.95 * prev; prev = x[j]; s += v * v; }
    loge[i] = Math.log(1e-6 + s / HOP);
  }
  const env = new Float64Array(n);
  for (let i = 1; i < n; i++) env[i] = Math.max(0, loge[i] - loge[i - 1]);
  return standardize(env);
}

function standardize(a) {
  let m = 0;
  for (const v of a) m += v;
  m /= Math.max(1, a.length);
  let s = 0;
  for (const v of a) s += (v - m) * (v - m);
  s = Math.sqrt(s / Math.max(1, a.length)) || 1;
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] - m) / s;
  return out;
}

// ---------------------------------------------------------------- FFT cross-correlation

function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/**
 * Cross-correlation c[lag] = sum_i a[i] * b[i - lag] for lag in [-(b.length-1), a.length-1].
 * Returns a function lag -> value.
 */
export function xcorr(a, b) {
  let n = 1;
  while (n < a.length + b.length) n <<= 1;
  const ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n);
  ar.set(a);
  br.set(b);
  fft(ar, ai);
  fft(br, bi);
  // A * conj(B)
  for (let i = 0; i < n; i++) {
    const r = ar[i] * br[i] + ai[i] * bi[i];
    const im = ai[i] * br[i] - ar[i] * bi[i];
    ar[i] = r; ai[i] = im;
  }
  fft(ar, ai, true);
  return (lag) => ar[((lag % n) + n) % n];
}

/**
 * Coarse lag (in envelope frames) of `b` against `a`: the moment at a[i] is at b[i - lag].
 * Only lags that leave a real overlap are considered.
 */
export function coarseLag(a, b, maxLag = Infinity) {
  const c = xcorr(a, b);
  const minOverlap = Math.max(100, Math.min(500, Math.floor(Math.min(a.length, b.length) * 0.5)));
  const lo = Math.max(-(b.length - minOverlap), -maxLag), hi = Math.min(a.length - minOverlap, maxLag);
  let best = 0, bestV = -Infinity;
  const vals = [];
  for (let lag = lo; lag <= hi; lag++) {
    // Normalize by the overlap so short overlaps at the edges don't win or lose by length alone.
    const overlap = Math.min(a.length, b.length + lag) - Math.max(0, lag);
    const v = c(lag) / Math.sqrt(Math.max(minOverlap, overlap));
    vals.push(v);
    if (v > bestV) { bestV = v; best = lag; }
  }
  // Peak against the rest: z-score and the ratio to the runner-up outside the peak's neighbourhood.
  let m = 0;
  for (const v of vals) m += v;
  m /= Math.max(1, vals.length);
  let s = 0;
  for (const v of vals) s += (v - m) * (v - m);
  s = Math.sqrt(s / Math.max(1, vals.length)) || 1;
  let second = -Infinity;
  for (let i = 0; i < vals.length; i++) if (Math.abs(lo + i - best) > 20 && vals[i] > second) second = vals[i];
  return { lag: best, z: (bestV - m) / s, ratio: second > 0 ? bestV / second : 10 };
}

/**
 * Refine a sample lag of `b` against `a` within ±radius samples using the waveforms over
 * their overlap (at most `windowSec` around its middle). Returns a fractional lag and the
 * normalized correlation at the peak.
 */
export function fineLag(a, b, lag0, radius = 200, windowSec = 40) {
  const start = Math.max(0, lag0 + radius), end = Math.min(a.length, b.length + lag0 - radius);
  if (end - start < RATE) return { lag: lag0, rho: 0 };
  const mid = (start + end) >> 1;
  const half = Math.min((end - start) >> 1, (windowSec * RATE) >> 1);
  const i0 = mid - half, i1 = mid + half;
  const vals = new Float64Array(2 * radius + 1);
  let ea = 0;
  for (let i = i0; i < i1; i++) ea += a[i] * a[i];
  for (let k = -radius; k <= radius; k++) {
    const lag = lag0 + k;
    let s = 0, eb = 0;
    for (let i = i0; i < i1; i++) { const v = b[i - lag]; s += a[i] * v; eb += v * v; }
    vals[k + radius] = s / Math.sqrt(ea * eb || 1);
  }
  let bi = 0;
  for (let i = 1; i < vals.length; i++) if (vals[i] > vals[bi]) bi = i;
  // Parabolic interpolation of the peak.
  let frac = 0;
  if (bi > 0 && bi < vals.length - 1) {
    const y0 = vals[bi - 1], y1 = vals[bi], y2 = vals[bi + 1];
    const d = y0 - 2 * y1 + y2;
    if (d < 0) frac = (0.5 * (y0 - y2)) / d;
  }
  return { lag: lag0 + bi - radius + frac, rho: vals[bi] };
}

/** Offset of `b` against `a` (both 8 kHz mono): seconds b started after a, plus confidence. */
export function alignSignals(a, b, maxOffset = Infinity) {
  const ea = onsetEnvelope(a), eb = onsetEnvelope(b);
  const maxLag = Number.isFinite(maxOffset) ? Math.ceil((maxOffset * RATE) / HOP) : Infinity;
  const coarse = coarseLag(ea, eb, maxLag);
  const fine = fineLag(a, b, coarse.lag * HOP, Math.round(HOP * 2.5));
  // The waveform peak must agree with the envelope (different mics can make it wander); else keep the coarse one.
  const agree = Math.abs(fine.lag - coarse.lag * HOP) < HOP * 2.4 && fine.rho > 0.05;
  const lagSamples = agree ? fine.lag : coarse.lag * HOP + HOP / 2;
  // Confidence from how far the envelope peak stands out, and how clearly it beats the runner-up.
  const zc = Math.min(1, Math.max(0, (coarse.z - 6) / 14));
  const rc = Math.min(1, Math.max(0, (coarse.ratio - 1.05) / 0.6));
  const confidence = +(0.6 * zc + 0.4 * rc).toFixed(2);
  return { offset: +(lagSamples / RATE).toFixed(4), confidence, score: +coarse.z.toFixed(1), ratio: +coarse.ratio.toFixed(2), fine: agree, rho: +fine.rho.toFixed(3) };
}

// ---------------------------------------------------------------- route

const cache = new Map(); // media name -> samples (a few recent files)

async function samplesOf(name) {
  if (cache.has(name)) return cache.get(name);
  const s = await decodeAudio(mediaPath(name));
  cache.set(name, s);
  while (cache.size > 6) cache.delete(cache.keys().next().value);
  return s;
}

export async function syncMedia(body = {}) {
  const ref = String(body.ref || '');
  const others = (Array.isArray(body.others) ? body.others : []).map(String).filter((n) => n && n !== ref);
  if (!ref || !others.length) throw fail(400, 'Pick at least two clips to sync');
  const maxOffset = Number(body.maxOffset) > 0 ? Number(body.maxOffset) : Infinity;
  const a = await samplesOf(ref);
  if (!a) throw fail(400, `${ref} has no sound to sync by`);
  const results = [];
  for (const media of others) {
    const b = await samplesOf(media);
    if (!b) { results.push({ media, offset: 0, confidence: 0, error: 'No sound' }); continue; }
    results.push({ media, ...alignSignals(a, b, maxOffset) });
  }
  return { ref, results };
}
