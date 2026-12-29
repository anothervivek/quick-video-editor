// Processed sound: a window of a clip's source audio run through the clip's
// effect chain (shared/audiofx.js: effect rack, noise reduction, voice).
//
// The preview plays this copy in place of the clip's own sound, and the export
// cuts the very same file (audio.js), so both sound identical. Only the window
// the clip uses is processed (rounded out to 5 s steps so small trims reuse it).
//
// The copy (.cache/afx/<key>.m4a) starts at `from` seconds of the source (or of
// the reversed copy for reversed clips, see reverse.js) and is `len` long.
//
// Also here: loudness / peak measurement, speech activity (for ducking) and
// fine waveform peaks.

import fs from 'node:fs';
import path from 'node:path';
import { DIRS } from './paths.js';
import { FFMPEG, spawnTool } from './bin.js';
import { probe, mediaPath, once, readPeaks } from './media.js';
import { rename } from './files.js';
import { touch } from './cache.js';
import { reversedPath } from './reverse.js';
import { VOICES, toStereo } from './audio.js';
import { chainGraph, normalizeSpec, specString, hashString, CLASSIC_DENOISE } from '../shared/audiofx.js';
import { ensureRnnoise, impulseResponse } from './audio-assets.js';

const RATE = 48000;
const jobs = new Map(); // key -> { state, progress, error, promise }
const dir = () => path.join(DIRS.cache, 'afx');
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const fail = (status, message) => Object.assign(new Error(message), { status });

// ---------------------------------------------------------------- settings

/** Spec + window from a query: `spec` (base64url JSON) or the round-1 `denoise` / `voice` params. */
export function parseQuery(q) {
  let raw = null;
  if (q.spec) {
    try { raw = JSON.parse(Buffer.from(String(q.spec), 'base64url').toString('utf8')); } catch { throw fail(400, 'Bad audio settings'); }
  } else {
    const denoise = q.denoise === '1' || q.denoise === 'true' || q.denoise === true;
    raw = { fx: denoise ? [{ id: 'denoise', params: CLASSIC_DENOISE }] : [], voice: q.voice };
  }
  const spec = normalizeSpec(raw, VOICES);
  const reverse = q.reverse === '1' || q.reverse === 'true' || q.reverse === true;
  const from = Math.max(0, num(q.from));
  const len = num(q.len) > 0 ? num(q.len) : null; // null = to the end
  return { spec, reverse, from, len };
}

/** The file a window refers to: the source, or its reversed copy. */
async function sourceOf(name, reverse) {
  if (!reverse) return mediaPath(name);
  const rev = await reversedPath(name);
  if (!rev) throw fail(409, 'The reversed copy is not ready yet');
  return rev;
}

async function keyOf(name, s) {
  const info = await probe(mediaPath(name));
  const len = s.len ?? Math.max(0.01, info.duration - s.from);
  const h = hashString(`v2|${specString(s.spec)}|${s.from.toFixed(3)}|${len.toFixed(3)}`);
  return { info, len, key: `${info.key}-${s.reverse ? 'r' : 'f'}-${h}` };
}

// ---------------------------------------------------------------- ffmpeg helpers

function ffmpeg(args, { onTime, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawnTool(FFMPEG, ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args], { cwd });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-200000); });
    proc.stdout.on('data', (d) => {
      const m = String(d).match(/out_time_us=(\d+)/g);
      if (m && onTime) onTime(Number(m[m.length - 1].split('=')[1]) / 1e6);
    });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve(stderr) : reject(new Error(stderr.trim().split('\n').slice(-3).join(' | ') || `ffmpeg exited ${code}`))));
  });
}

// At most two renders at once: slider drags must not pile up ffmpeg processes.
let running = 0;
const waiting = [];
async function slot() {
  if (running < 2) { running++; return; }
  await new Promise((r) => waiting.push(r));
  running++;
}
function release() {
  running--;
  waiting.shift()?.();
}

// ---------------------------------------------------------------- render

async function render(name, s, len, key, job) {
  await slot();
  const lists = [];
  try {
    const file = await sourceOf(name, s.reverse);
    const extra = [];
    const autoFloor = s.spec.fx.some((e) => e.id === 'denoise' && e.params.auto);
    const ctx = {
      noiseFloor: autoFloor ? await noiseFloor(file, s.from, len) : null,
      voices: VOICES,
      model: s.spec.fx.some((e) => e.id === 'isolate') ? await ensureRnnoise() : null,
      ir: (params) => { extra.push(impulseResponse(params)); return `[${extra.length}:a]`; },
      // Moving params: their values over time are lists ffmpeg reads from files.
      from: s.from, len,
      commands: (text) => { const f = path.join(dir(), `${key}-${lists.length}.cmd.tmp`); fs.writeFileSync(f, text); lists.push(f); return f; },
    };
    fs.mkdirSync(dir(), { recursive: true });
    const graph = [
      `[0:a:0]asetpts=PTS-STARTPTS,aresample=${RATE},${toStereo(await probe(file))}[src]`,
      ...chainGraph(s.spec, '[src]', '[pre]', ctx),
      // Exactly `len` long: tails (echo, reverb) and pitch shifting must not move the timeline.
      `[pre]apad=whole_dur=${len.toFixed(6)},atrim=end=${len.toFixed(6)},asetpts=PTS-STARTPTS[out]`,
    ];
    const out = path.join(dir(), `${key}.m4a`);
    const tmp = out.replace(/\.m4a$/, '.part.m4a');
    await ffmpeg([
      '-y', '-ss', s.from.toFixed(6), '-t', len.toFixed(6), '-i', file,
      ...extra.flatMap((f) => ['-i', f]),
      '-filter_complex', graph.join(';'), '-map', '[out]', '-vn',
      '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', tmp,
    ], { onTime: (t) => { job.progress = Math.min(0.99, t / Math.max(0.1, len)); } });
    await rename(tmp, out);
    return out;
  } catch (err) {
    fs.rmSync(path.join(dir(), `${key}.part.m4a`), { force: true });
    throw err;
  } finally {
    for (const f of lists) fs.rmSync(f, { force: true });
    release();
  }
}

/** Noise level of a window: the quietest short-term RMS plus a margin (afftdn's noise floor). */
async function noiseFloor(file, from, len) {
  const log = await ffmpeg(['-nostdin', '-ss', from.toFixed(4), '-t', len.toFixed(4), '-i', file, '-vn', '-af', 'aresample=48000,astats=measure_perchannel=none', '-f', 'null', '-']);
  const m = log.match(/RMS trough dB:\s*(-?[\d.]+|-inf)/);
  const trough = m && Number.isFinite(Number(m[1])) ? Number(m[1]) : -60;
  return Math.min(-20, Math.max(-80, trough + 8));
}

const publicJob = (j, s, len) => ({ state: j.state, progress: j.progress, error: j.error, from: s.from, len });

/** Where the processed sound stands: none, running (with progress), done (with url) or error. */
export async function audioFxStatus(name, query) {
  const s = parseQuery(query);
  const { info, key, len } = await keyOf(name, s);
  if (!info.hasAudio) return { state: 'error', progress: 0, error: 'No audio' };
  if (fs.existsSync(path.join(dir(), `${key}.m4a`))) return { state: 'done', progress: 1, url: `/cache/afx/${key}.m4a`, from: s.from, len };
  const job = jobs.get(key);
  return job ? publicJob(job, s, len) : { state: 'none', progress: 0, from: s.from, len };
}

function startJob(name, s, len, key) {
  let job = jobs.get(key);
  if (job && job.state !== 'error') return job;
  job = { state: 'running', progress: 0, error: null, promise: null };
  jobs.set(key, job);
  job.promise = render(name, s, len, key, job).then((file) => { jobs.delete(key); return file; });
  job.promise.catch((err) => {
    console.error(`Audio effects ${name}: ${err.message}`);
    Object.assign(job, { state: 'error', error: err.message });
    // Forget the failure after a while so a later request can try again.
    setTimeout(() => { if (jobs.get(key) === job) jobs.delete(key); }, 5000);
  });
  return job;
}

/** Start processing (if it isn't running or done already) and return the status. */
export async function startAudioFx(name, query) {
  const status = await audioFxStatus(name, query);
  if (status.state !== 'none') return status;
  const s = parseQuery(query);
  if (!s.spec) throw fail(400, 'Nothing to apply');
  const { key, len } = await keyOf(name, s);
  return publicJob(startJob(name, s, len, key), s, len);
}

/**
 * The processed copy for {spec, from, len, reverse}, rendering it if needed
 * (the export waits for it). Returns its path, or null when there is nothing to apply.
 */
export async function ensureAudioFx(name, { spec, from = 0, len = null, reverse = false }) {
  const s = { spec: normalizeSpec(spec, VOICES), from: Math.max(0, num(from)), len: num(len) > 0 ? num(len) : null, reverse: !!reverse };
  if (!s.spec) return null;
  const { key, len: l } = await keyOf(name, s);
  const out = path.join(dir(), `${key}.m4a`);
  if (fs.existsSync(out)) { touch(out); return out; }
  return startJob(name, s, l, key).promise;
}

// ---------------------------------------------------------------- analysis

/** The audio a measurement looks at: the processed copy (shifted by its start) or the source. */
async function analysisInput(name, q) {
  const s = parseQuery(q);
  const a = Math.max(0, num(q.a, s.from));
  const b = num(q.b) > a ? num(q.b) : null;
  if (s.spec) {
    const file = await ensureAudioFx(name, s);
    return { file, a: Math.max(0, a - s.from), b: b === null ? null : b - s.from, shift: s.from, stereo: 'anull' };
  }
  const file = await sourceOf(name, s.reverse);
  return { file, a, b, shift: 0, stereo: toStereo(await probe(file)) };
}

/**
 * The sound of a clip as the export's mixer reads it: 48 kHz stereo float samples of [a, b) of the
 * source, or of a processed copy (`copy`: its file name). The preview plays short and
 * medium sounds from these, on time to the sample. Closing the request stops ffmpeg.
 */
export async function soundSamples(name, q, res) {
  const copy = /^[\w-]+\.m4a$/.test(String(q.copy ?? '')) ? path.join(dir(), String(q.copy)) : null;
  if (copy && !fs.existsSync(copy)) throw fail(404, 'That processed copy is gone');
  const file = copy ?? mediaPath(name);
  const a = Math.max(0, num(q.a)), len = Math.min(MAX_SOUND, Math.max(0.001, num(q.b) - a));
  const proc = spawnTool(FFMPEG, ['-v', 'error', '-nostdin', '-ss', a.toFixed(6), '-t', len.toFixed(6), '-i', file, '-vn', '-map', '0:a:0',
    '-af', `asetpts=PTS-STARTPTS,aresample=${RATE},${toStereo(await probe(file))}`, '-ac', '2', '-ar', String(RATE), '-f', 'f32le', 'pipe:1']);
  proc.stderr.on('data', () => {});
  proc.on('error', () => res.destroy());
  res.on('close', () => { if (proc.exitCode === null) proc.kill('SIGKILL'); });
  res.setHeader('Content-Type', 'application/octet-stream');
  proc.stdout.pipe(res);
}
const MAX_SOUND = 900; // s

const windowArgs = (a, b) => [...(a > 0 ? ['-ss', a.toFixed(4)] : []), ...(b !== null ? ['-t', Math.max(0.05, b - a).toFixed(4)] : [])];
const measured = new Map();

/** Integrated loudness (LUFS), sample peak and true peak (dBFS) of a window. */
export async function measureAudio(name, q) {
  const inp = await analysisInput(name, q);
  const ck = `${inp.file}|${inp.a.toFixed(3)}|${inp.b?.toFixed(3)}`;
  if (measured.has(ck)) return measured.get(ck);
  const log = await ffmpeg(['-nostdin', ...windowArgs(inp.a, inp.b), '-i', inp.file, '-vn', '-af', `aresample=48000,${inp.stereo},ebur128=peak=sample+true:framelog=quiet`, '-f', 'null', '-']);
  const summary = log.slice(log.lastIndexOf('Summary:'));
  const pick = (re) => { const m = summary.match(re); return m ? Number(m[1]) : null; };
  const lufs = pick(/I:\s+(-?[\d.]+|-inf)\s+LUFS/);
  const sample = summary.match(/Sample peak:\s*\n\s*Peak:\s+(-?[\d.]+|-inf)/);
  const truePeak = summary.match(/True peak:\s*\n\s*Peak:\s+(-?[\d.]+|-inf)/);
  const res = {
    lufs: Number.isFinite(lufs) ? lufs : -70,
    peak: sample && Number.isFinite(Number(sample[1])) ? Number(sample[1]) : -90,
    truePeak: truePeak && Number.isFinite(Number(truePeak[1])) ? Number(truePeak[1]) : -90,
  };
  measured.set(ck, res);
  return res;
}

const speechCache = new Map();

/**
 * Where someone is speaking in a window: ranges [{t0, t1}] in the window's own
 * coordinates (source, or reversed-copy time), quiet stretches left out.
 */
export async function speechRanges(name, q) {
  const inp = await analysisInput(name, q);
  const ck = `${inp.file}|${inp.a.toFixed(3)}|${inp.b?.toFixed(3)}`;
  if (speechCache.has(ck)) return speechCache.get(ck);
  const lvl = await measureAudio(name, q);
  // Silence is anything well below the clip's own speech level.
  const noise = Math.min(-26, Math.max(-60, lvl.lufs - 16));
  const log = await ffmpeg(['-nostdin', ...windowArgs(inp.a, inp.b), '-i', inp.file, '-vn', '-af', `aresample=16000,silencedetect=n=${noise}dB:d=0.35`, '-f', 'null', '-']);
  const end = inp.b !== null ? inp.b - inp.a : (await probe(inp.file)).duration - inp.a;
  const quiet = [];
  let start = null;
  for (const line of log.split('\n')) {
    const s = line.match(/silence_start:\s*(-?[\d.]+)/);
    if (s) start = Math.max(0, Number(s[1]));
    const e = line.match(/silence_end:\s*(-?[\d.]+)/);
    if (e && start !== null) { quiet.push([start, Number(e[1])]); start = null; }
  }
  if (start !== null) quiet.push([start, end]);
  // Speech = the gaps between quiet stretches; drop blips, join near neighbours.
  const ranges = [];
  let t = 0;
  for (const [q0, q1] of [...quiet, [end, end]]) {
    if (q0 - t >= 0.15) {
      const last = ranges[ranges.length - 1];
      if (last && t - last.t1 < 0.25) last.t1 = q0;
      else ranges.push({ t0: t, t1: q0 });
    }
    t = Math.max(t, q1);
  }
  const off = inp.a + inp.shift;
  const res = { level: lvl.lufs, threshold: noise, ranges: ranges.map((r) => ({ t0: +(r.t0 + off).toFixed(3), t1: +(r.t1 + off).toFixed(3) })) };
  speechCache.set(ck, res);
  return res;
}

/** Waveform peaks at `rate` per second (default 200), cached. */
export async function finePeaks(name, rate = 200) {
  rate = Math.round(Math.min(400, Math.max(20, num(rate, 200))));
  const file = mediaPath(name);
  const info = await probe(file);
  if (!info.hasAudio) return { rate, peaks: [] };
  const cache = path.join(DIRS.cache, 'waves', `${info.key}-fine${rate}.json`);
  await once(cache, async (tmp) => {
    const peaks = (await readPeaks(file, rate)).map((p) => Math.round((p / 32768) * 1000) / 1000);
    fs.writeFileSync(tmp, JSON.stringify({ rate, peaks }));
  });
  return JSON.parse(fs.readFileSync(cache, 'utf8'));
}
