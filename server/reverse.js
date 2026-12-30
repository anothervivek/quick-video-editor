// Reversed copies of clips, for clips played backwards.
//
// The `reverse` filter holds every frame it reverses in memory, so the clip is
// reversed in short segments (about 5 s; less for big frames), each written with
// PCM audio, and the segments are then joined in reverse order with the video
// copied and the audio encoded once (no AAC gaps at the joins).
//
// The copy (.cache/rev/<key>.mp4) has the source's displayed size and frame
// rate (rotation is applied) and is converted to BT.709 like the preview
// proxies. Time t in the copy is time (duration - t) in the source.

import fs from 'node:fs';
import path from 'node:path';
import { DIRS } from './paths.js';
import { FFMPEG, FFPROBE, spawnTool } from './bin.js';
import { probe, mediaPath, inputColor, evenCrop, run } from './media.js';
import { copyArgs } from './encoders.js';
import { rename } from './files.js';
import { touch } from './cache.js';
import { FIRST, work } from './work.js';

const jobs = new Map(); // key -> { state, progress, error }
const revDir = () => path.join(DIRS.cache, 'rev');
const f6 = (v) => Number(v).toFixed(6);

/** Bytes of decoded frames one segment may hold while it is reversed. */
const SEGMENT_BUDGET = 640 * 1024 * 1024;

/** The reversed file for a clip, or null if it has not been made yet. */
export async function reversedPath(name) {
  const info = await probe(mediaPath(name));
  const out = path.join(revDir(), `${info.key}.mp4`);
  if (!fs.existsSync(out)) return null;
  touch(out);
  return out;
}

/**
 * Where to cut the clip: just before a frame, every `perSegment` frames.
 * The reverse filter re-stamps frames starting from the first frame's offset
 * after the cut, so cutting exactly at frames keeps every join frame-accurate.
 */
async function cutPoints(file, perSegment, duration) {
  const { stdout } = await run(FFPROBE, ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'packet=pts_time:format=start_time', '-of', 'compact', file]);
  let start = 0;
  const times = [];
  for (const line of stdout.split('\n')) {
    const m = line.match(/pts_time=([\d.]+)/);
    if (m) times.push(Number(m[1]));
    const f = line.match(/^format\|start_time=([\d.-]+)/);
    if (f) start = Number(f[1]) || 0;
  }
  times.sort((a, b) => a - b);
  const cuts = [0];
  for (let i = perSegment; i < times.length; i += perSegment) {
    const t = times[i] - start - 1e-4;
    if (t > cuts[cuts.length - 1] + 0.05 && t < duration - 0.05) cuts.push(t);
  }
  cuts.push(duration);
  return cuts;
}

const ffmpeg = (args, onTime) => work(() => new Promise((resolve, reject) => {
  const proc = spawnTool(FFMPEG, ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args]);
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  proc.stdout.on('data', (d) => {
    const m = String(d).match(/out_time_us=(\d+)/g);
    if (m && onTime) onTime(Number(m[m.length - 1].split('=')[1]) / 1e6);
  });
  proc.on('error', reject);
  proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim().split('\n').slice(-3).join(' | ') || `ffmpeg exited ${code}`))));
}), FIRST);

async function render(name, job) {
  const file = mediaPath(name);
  const info = await probe(file);
  if (info.kind !== 'video') throw new Error('Only videos can be reversed');
  const out = path.join(revDir(), `${info.key}.mp4`);
  const parts = path.join(revDir(), `${info.key}.parts`);
  fs.rmSync(parts, { recursive: true, force: true });
  fs.mkdirSync(parts, { recursive: true });

  const fps = Math.min(info.fps || 30, 120);
  const frameBytes = info.width * info.height * 1.5;
  const segLen = Math.min(5, Math.max(1, SEGMENT_BUDGET / (frameBytes * fps)));
  const cuts = await cutPoints(file, Math.max(1, Math.round(segLen * fps)), info.duration);
  const count = cuts.length - 1;
  const { matrix, range } = inputColor(info);
  const vf = `scale=in_color_matrix=${matrix}:in_range=${range}:flags=accurate_rnd+full_chroma_int,format=gbrp16le,` +
    'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p' + evenCrop(info) + ',reverse';
  const rate = Math.round(Math.max(12e6, info.width * info.height * Math.min(fps, 60) * 0.3));
  const vcodec = await copyArgs({ w: info.width, h: info.height, rate });
  const tmp = out.replace(/\.mp4$/, '.part.mp4');
  const color = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];

  try {
    const list = [];
    for (let i = 0; i < count; i++) {
      const start = cuts[i];
      const len = cuts[i + 1] - start;
      const seg = path.join(parts, `seg${String(i).padStart(5, '0')}.mov`);
      await ffmpeg([
        '-y', '-ss', f6(start), ...(i < count - 1 ? ['-t', f6(len)] : []), '-i', file, '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', vf, '-af', 'areverse',
        ...vcodec, ...color,
        '-fps_mode', 'passthrough', '-c:a', 'pcm_s16le', seg,
      ], (t) => { job.progress = Math.min(1, (start + Math.min(t, len)) / info.duration) * 0.97; });
      list.unshift(`file '${path.basename(seg)}'\nduration ${f6(len)}`); // names count from the list's folder
      job.progress = ((i + 1) / count) * 0.97;
    }
    const listFile = path.join(parts, 'list.txt');
    fs.writeFileSync(listFile, list.join('\n') + '\n');
    await ffmpeg([
      '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-map', '0:v:0', '-map', '0:a:0?',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', ...color, '-fps_mode', 'passthrough', '-movflags', '+faststart', tmp,
    ]);
    await rename(tmp, out);
  } finally {
    fs.rmSync(parts, { recursive: true, force: true, maxRetries: 5 });
    fs.rmSync(tmp, { force: true });
  }
}

const publicJob = (j) => ({ state: j.state, progress: j.progress, error: j.error });

/** Where a clip's reversal stands: none, running (with progress), done (with url) or error. */
export async function reverseStatus(name) {
  const info = await probe(mediaPath(name));
  if (fs.existsSync(path.join(revDir(), `${info.key}.mp4`))) return { state: 'done', progress: 1, url: `/cache/rev/${info.key}.mp4` };
  const job = jobs.get(info.key);
  return job ? publicJob(job) : { state: 'none', progress: 0 };
}

/** Start reversing (if it isn't running or done already) and return the status. */
export async function startReverse(name) {
  const status = await reverseStatus(name);
  if (status.state === 'done' || status.state === 'running') return status;
  const info = await probe(mediaPath(name));
  if (info.kind !== 'video') throw Object.assign(new Error('Only videos can be reversed'), { status: 400 });
  const running = jobs.get(info.key); // another request may have started it meanwhile
  if (running?.state === 'running') return publicJob(running);
  const job = { state: 'running', progress: 0, error: null };
  jobs.set(info.key, job);
  render(name, job)
    .then(() => { jobs.delete(info.key); })
    .catch((err) => {
      console.error(`Reverse ${name}: ${err.message}`);
      Object.assign(job, { state: 'error', error: err.message });
    });
  return publicJob(job);
}
