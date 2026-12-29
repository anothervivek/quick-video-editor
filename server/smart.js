// Analysis for the smart tools (all local, ffmpeg):
//   GET /api/ai/silences?media=&in=&out=&noise=-35&min=0.5 -> {ranges: [{t0, t1}]}  quiet stretches
//   GET /api/ai/scenes?media=&in=&out=&threshold=0.3       -> {cuts: [t]}           scene changes
//   GET /api/ai/pcm?media=&in=&out=&rate=11025              -> mono float32 samples (little endian)
// Times are seconds in the original media.

import { FFMPEG, spawnTool } from './bin.js';
import { mediaPath } from './media.js';

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const fail = (status, message) => Object.assign(new Error(message), { status });

function range(q) {
  const t0 = Math.max(0, num(q.in));
  const t1 = Math.max(0, num(q.out));
  if (t1 && t1 <= t0) throw fail(400, 'out must be after in');
  return { t0, t1 };
}

/** Input args for a [t0, t1) range of a file. */
function input(file, t0, t1) {
  const a = ['-v', 'info', '-nostdin', '-hide_banner'];
  if (t0 > 0) a.push('-ss', t0.toFixed(3));
  // Before -i: as an output option, a filter that drops most frames (scenes)
  // would read on to the end of the file looking for the last one.
  if (t1 > t0) a.push('-t', (t1 - t0).toFixed(3));
  a.push('-i', file);
  return a;
}

/** Run ffmpeg and collect stderr (where the analysis filters log). */
function ffLog(args, res) {
  return new Promise((resolve, reject) => {
    const proc = spawnTool(FFMPEG, args);
    let err = '';
    proc.stderr.on('data', (d) => { err += d; if (err.length > 8e6) err = err.slice(-4e6); });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve(err) : reject(new Error(`Analysis failed: ${err.trim().split('\n').pop()}`))));
    res?.on('close', () => { if (proc.exitCode === null) proc.kill('SIGKILL'); });
  });
}

export async function silences(req, res) {
  const q = req.query;
  const file = mediaPath(String(q.media || ''));
  const { t0, t1 } = range(q);
  const noise = Math.min(-10, Math.max(-80, num(q.noise, -35)));
  const min = Math.min(10, Math.max(0.05, num(q.min, 0.5)));
  const log = await ffLog([...input(file, t0, t1), '-vn', '-af', `silencedetect=n=${noise}dB:d=${min}`, '-f', 'null', '-'], res);
  const ranges = [];
  let start = null;
  for (const line of log.split('\n')) {
    const s = line.match(/silence_start:\s*(-?[\d.]+)/);
    if (s) start = Math.max(0, Number(s[1]));
    const e = line.match(/silence_end:\s*(-?[\d.]+)/);
    if (e && start !== null) { ranges.push({ t0: +(t0 + start).toFixed(3), t1: +(t0 + Number(e[1])).toFixed(3) }); start = null; }
  }
  // Silence that runs to the end of the range never logs an end.
  if (start !== null) {
    const end = t1 || await durationOf(file);
    if (end > t0 + start) ranges.push({ t0: +(t0 + start).toFixed(3), t1: +end.toFixed(3) });
  }
  return { ranges };
}

async function durationOf(file) {
  const log = await ffLog(['-hide_banner', '-i', file, '-f', 'null', '-t', '0', '-']).catch((e) => String(e.message));
  const m = String(log).match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

export async function scenes(req, res) {
  const q = req.query;
  const file = mediaPath(String(q.media || ''));
  const { t0, t1 } = range(q);
  const threshold = Math.min(0.9, Math.max(0.05, num(q.threshold, 0.3)));
  // Analyse a small copy of each frame: much faster and just as good for cuts.
  const vf = `scale=256:-2,select='gt(scene\\,${threshold})',showinfo`;
  const log = await ffLog([...input(file, t0, t1), '-an', '-vf', vf, '-f', 'null', '-'], res);
  const cuts = [];
  for (const line of log.split('\n')) {
    const m = line.match(/Parsed_showinfo.*\bpts_time:\s*(-?[\d.]+)/);
    if (m) cuts.push(+(t0 + Number(m[1])).toFixed(3));
  }
  return { cuts };
}

export async function pcm(req, res) {
  const q = req.query;
  const file = mediaPath(String(q.media || ''));
  const { t0, t1 } = range(q);
  const rate = Math.round(Math.min(48000, Math.max(4000, num(q.rate, 11025))));
  const proc = spawnTool(FFMPEG, [...input(file, t0, t1).map((a) => (a === 'info' ? 'error' : a)), '-vn', '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-']);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-Sample-Rate', String(rate));
  proc.stdout.pipe(res);
  proc.on('error', () => res.destroy());
  res.on('close', () => { if (proc.exitCode === null) proc.kill('SIGKILL'); });
}
