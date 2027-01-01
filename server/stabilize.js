// Video stabilization with vid.stab, in two passes:
//
//   1. vidstabdetect measures the camera shake of the whole file once
//      (.cache/stab/<key>.trf, shared by every strength).
//   2. vidstabtransform smooths that path and renders a steadied copy per
//      strength (.cache/stab/<key>-<level>.mp4), zoomed just enough to hide
//      the moving borders.
//
// The copy has the source's size, frame rate and timing, so clips keep their
// in/out points and layout. It is converted to BT.709 like the preview proxies,
// so the preview, the export and the grade all see the same RGB.

import fs from 'node:fs';
import path from 'node:path';
import { DIRS } from './paths.js';
import { FFMPEG, spawnTool } from './bin.js';
import { FIRST, work } from './work.js';
import { probe, mediaPath, inputColor, evenCrop } from './media.js';
import { copyArgs } from './encoders.js';
import { rename } from './files.js';
import { touch } from './cache.js';

/** Strengths, as in CapCut: less smoothing crops less, more smoothing is steadier. */
export const LEVELS = {
  minimal: { smoothing: 8 },
  recommended: { smoothing: 20 },
  max: { smoothing: 45 },
};

const jobs = new Map(); // `${key}-${level}` -> { state, progress, error, done: Promise }
const detects = new Map(); // key -> Promise

const stabDir = () => path.join(DIRS.cache, 'stab');

function checkLevel(level) {
  if (!LEVELS[level]) throw Object.assign(new Error(`Unknown stabilization level "${level}"`), { status: 400 });
}

/** The steadied file for a clip, or null if it has not been rendered yet. */
export async function stabilizedPath(name, level) {
  checkLevel(level);
  const info = await probe(mediaPath(name));
  const out = path.join(stabDir(), `${info.key}-${level}.mp4`);
  if (!fs.existsSync(out)) return null;
  touch(out);
  return out;
}

/** Run ffmpeg, reporting progress (0..1) through the clip's duration. */
const ffmpeg = (args, duration, onProgress) => work(() => new Promise((resolve, reject) => {
  // Run inside the cache folder so vid.stab's file names need no escaping.
  const proc = spawnTool(FFMPEG, ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args], { cwd: stabDir() });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  proc.stdout.on('data', (d) => {
    const m = String(d).match(/out_time_us=(\d+)/g);
    if (m && duration > 0) onProgress(Math.min(1, Number(m[m.length - 1].split('=')[1]) / 1e6 / duration));
  });
  proc.on('error', reject);
  proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim().split('\n').slice(-3).join(' | ') || `ffmpeg exited ${code}`))));
}), FIRST);

/** Same RGB the preview proxies and the exporter use, as 8-bit BT.709 for vid.stab. */
function toRec709(info) {
  const { matrix, range } = inputColor(info);
  return `scale=in_color_matrix=${matrix}:in_range=${range}:flags=accurate_rnd+full_chroma_int,format=gbrp16le,` +
    'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p' + evenCrop(info);
}

function detect(file, info, onProgress) {
  const trf = path.join(stabDir(), `${info.key}.trf`);
  // Note: accuracy must stay at 15. Lower values write files that vidstabtransform
  // (ffmpeg 6.0 static build) can't read back ("Cannot parse localmotion").
  if (fs.existsSync(trf)) return Promise.resolve(trf);
  if (!detects.has(info.key)) {
    const tmp = trf + '.part';
    const run = ffmpeg([
      '-y', '-i', file, '-map', '0:v:0',
      '-vf', `${toRec709(info)},vidstabdetect=shakiness=8:accuracy=15:stepsize=6:result=${path.basename(tmp)}`,
      '-f', 'null', '-',
    ], info.duration, onProgress)
      .then(() => rename(tmp, trf))
      .then(() => trf)
      .catch((err) => { fs.rmSync(tmp, { force: true }); throw err; })
      .finally(() => detects.delete(info.key));
    detects.set(info.key, run);
  }
  return detects.get(info.key);
}

async function render(name, level, job) {
  const file = mediaPath(name);
  const info = await probe(file);
  if (info.kind !== 'video') throw new Error('Only videos can be stabilized');
  const out = path.join(stabDir(), `${info.key}-${level}.mp4`);
  const tmp = out.replace(/\.mp4$/, '.part.mp4');

  // Analysis takes about 60% of the time (roughly 2× the clip's length at 1080p).
  const trf = await detect(file, info, (p) => { job.progress = p * 0.6; });
  Object.assign(job, { progress: 0.6, phase: 'render' });

  const rate = Math.round(Math.max(8e6, info.width * info.height * Math.min(info.fps || 30, 60) * 0.25));
  const { smoothing } = LEVELS[level];
  try {
    await ffmpeg([
      '-y', '-i', file, '-map', '0:v:0', '-map', '0:a:0?',
      '-vf', `${toRec709(info)},vidstabtransform=input=${path.basename(trf)}:smoothing=${smoothing}:optzoom=1:interpol=bicubic,unsharp=5:5:0.5:3:3:0.25`,
      ...await copyArgs({ w: info.width, h: info.height, rate }),
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
      '-fps_mode', 'passthrough',
      '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', tmp,
    ], info.duration, (p) => { job.progress = 0.6 + p * 0.4; });
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    // An unreadable analysis would fail every time: drop it so a retry analyzes again.
    if (/localmotion|preprocessing transforms/i.test(err.message)) fs.rmSync(trf, { force: true });
    throw err;
  }
  await rename(tmp, out);
}

const publicJob = (j) => ({ state: j.state, phase: j.phase, progress: j.progress, error: j.error });

/** Where a clip's stabilization stands: none, running (with progress), done or error. */
export async function stabilizeStatus(name, level) {
  checkLevel(level);
  const info = await probe(mediaPath(name));
  const key = `${info.key}-${level}`;
  if (fs.existsSync(path.join(stabDir(), key + '.mp4'))) return { state: 'done', progress: 1, url: `/cache/stab/${key}.mp4` };
  const job = jobs.get(key);
  return job ? publicJob(job) : { state: 'none', progress: 0 };
}

/** Start stabilizing (if it isn't running or done already) and return the status. */
export async function startStabilize(name, level) {
  const status = await stabilizeStatus(name, level);
  if (status.state === 'done' || status.state === 'running') return status;
  const info = await probe(mediaPath(name));
  const key = `${info.key}-${level}`;
  const running = jobs.get(key); // another request may have started it meanwhile
  if (running?.state === 'running') return publicJob(running);
  const job = { state: 'running', phase: 'analyze', progress: 0, error: null };
  jobs.set(key, job);
  render(name, level, job)
    .then(() => { jobs.delete(key); })
    .catch((err) => {
      console.error(`Stabilize ${name} (${level}): ${err.message}`);
      Object.assign(job, { state: 'error', error: err.message });
    });
  return publicJob(job);
}
