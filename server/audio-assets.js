// Files the audio effects need:
//   - the RNNoise model for voice isolation ("somnolent-hogwash": speech vs.
//     recording noise, from github.com/GregorR/rnnoise-models; the models are
//     not subject to copyright per that repository), downloaded once to
//     <data>/.cache/models and used offline afterwards;
//   - impulse responses for the reverb, generated here (seeded noise with an
//     exponential decay, darker as it decays), cached as small WAV files.

import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { DIRS } from './paths.js';
import { hashString } from '../shared/audiofx.js';

const MODELS_DIR = path.join(DIRS.cache, 'models');
const RNNOISE = {
  url: 'https://raw.githubusercontent.com/GregorR/rnnoise-models/master/somnolent-hogwash-2018-09-01/sh.rnnn',
  file: 'rnnoise-sh.rnnn',
};

function download(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        resolve(download(new URL(res.headers.location, url).toString(), dest, redirects - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Voice isolation model download failed (HTTP ${res.statusCode})`));
        return;
      }
      const tmp = dest + '.part';
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on('finish', () => {
        // A model file starts with this header; anything else (an error page) is useless.
        const head = fs.readFileSync(tmp, { encoding: 'utf8', flag: 'r' }).slice(0, 32);
        if (!/^rnnoise-nu model/.test(head)) { fs.rmSync(tmp, { force: true }); reject(new Error('Voice isolation model download was corrupt')); return; }
        fs.renameSync(tmp, dest);
        resolve(dest);
      });
      out.on('error', reject);
      res.on('error', reject);
    }).on('error', (err) => reject(new Error(`Voice isolation model download failed: ${err.message}`)));
  });
}

let pending = null;

/** Path of the RNNoise model, downloading it (~300 KB) the first time. */
export async function ensureRnnoise() {
  const dest = path.join(MODELS_DIR, RNNOISE.file);
  if (fs.existsSync(dest)) return dest;
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  pending ??= download(RNNOISE.url, dest).finally(() => { pending = null; });
  return pending;
}

export const rnnoiseReady = () => fs.existsSync(path.join(MODELS_DIR, RNNOISE.file));

// ---------------------------------------------------------------- reverb impulse responses

const RATE = 48000;

/** Deterministic PRNG (mulberry32). */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One channel of a room: sparse early reflections, then dense noise that decays and darkens. */
function channel(seed, { size, predelay, tone }) {
  const rand = rng(seed);
  const len = Math.ceil(RATE * (predelay / 1000 + Math.min(8, size * 1.15) + 0.05));
  const out = new Float32Array(len);
  const pre = Math.round((RATE * predelay) / 1000);
  const decay = 6.9078 / Math.max(0.05, size); // -60 dB after `size` seconds
  // Early reflections in the first ~70 ms (scaled with the room).
  const erSpan = Math.min(0.08, 0.02 + size * 0.02);
  for (let k = 0; k < 10; k++) {
    const t = erSpan * (0.08 + 0.92 * rand());
    const i = pre + Math.round(t * RATE);
    if (i < len) out[i] += (rand() < 0.5 ? -1 : 1) * 0.6 * Math.exp(-decay * t) * (1 - k / 14);
  }
  // Late tail: noise through a one-pole low-pass whose cutoff falls over time.
  const bright = 0.15 + 0.85 * (tone / 100);
  let lp = 0;
  for (let i = pre; i < len; i++) {
    const t = (i - pre) / RATE;
    const fade = Math.min(1, t / 0.012); // soft onset
    const cutoff = 1500 + 16000 * bright * Math.exp(-t * (1.2 + 2.5 * (1 - bright)) / Math.max(0.3, size * 0.5));
    const a = 1 - Math.exp((-2 * Math.PI * cutoff) / RATE);
    lp += a * ((rand() * 2 - 1) - lp);
    out[i] += lp * Math.exp(-decay * t) * fade;
  }
  return out;
}

function wavFloat(channels) {
  const n = channels[0].length, ch = channels.length;
  const data = Buffer.alloc(n * ch * 4);
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) data.writeFloatLE(channels[c][i], (i * ch + c) * 4);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(3, 20); h.writeUInt16LE(ch, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * ch * 4, 28); h.writeUInt16LE(ch * 4, 32); h.writeUInt16LE(32, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/**
 * A stereo impulse response WAV for reverb params {size, predelay, tone},
 * scaled to unit energy per channel (so the wet signal is about as loud as the dry).
 */
export function impulseResponse(params) {
  const p = { size: Number(params.size) || 1.4, predelay: Number(params.predelay) || 0, tone: Number(params.tone ?? 55) };
  const key = hashString(JSON.stringify(['ir2', p.size, p.predelay, p.tone]));
  const dir = path.join(DIRS.cache, 'afx');
  const file = path.join(dir, `ir-${key}.wav`);
  if (fs.existsSync(file)) return file;
  fs.mkdirSync(dir, { recursive: true });
  const chans = [channel(1001, p), channel(2002, p)];
  for (const c of chans) {
    let e = 0;
    for (let i = 0; i < c.length; i++) e += c[i] * c[i];
    const k = 1 / Math.sqrt(Math.max(1e-12, e));
    for (let i = 0; i < c.length; i++) c[i] *= k;
  }
  fs.writeFileSync(file + '.part', wavFloat(chans));
  fs.renameSync(file + '.part', file);
  return file;
}
