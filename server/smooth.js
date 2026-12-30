// Smooth slow motion: a copy of part of a clip with in-between frames, for
// clips slowed below 1x. Like reversed copies (reverse.js), the player plays
// the copy and the exporter reads its frames (frames.js), so both match.
//
//   mode 'blend'  frame blending (ffmpeg framerate filter): fast, soft
//   mode 'flow'   optical flow (ffmpeg minterpolate, motion compensated): sharp
//                 in-between frames, slow to render, so the span is split into
//                 pieces rendered in parallel and joined.
//
// The copy covers source time [from, to) (from snapped to a source frame) at
// `mult` times the source frame rate, so time t in the copy is source time
// from + t. It keeps the source's sound for that span, converted to BT.709
// like the preview proxies. Files: .cache/smooth/<key>.mp4.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DIRS } from './paths.js';
import { FFMPEG, spawnTool } from './bin.js';
import { probe, mediaPath, inputColor } from './media.js';
import { stabilizedPath } from './stabilize.js';
import { copyArgs } from './encoders.js';
import { rename } from './files.js';
import { touch } from './cache.js';
import { LIMIT, dropWork, nextRank, work } from './work.js';

const jobs = new Map(); // key -> { state, progress, error, procs, rank }
const closing = new Map(); // key -> a canceled job that still cleans up
const smoothDir = () => path.join(DIRS.cache, 'smooth');
const f6 = (v) => Number(v).toFixed(6);
const fail = (status, message) => Object.assign(new Error(message), { status });
const FLOW_MAX = 1920; // longest side of optical-flow copies (minterpolate is slow)

/** Parse and check the query: {mode, mult, from, to, stab}. */
async function resolve(name, q) {
  const mode = q.mode === 'flow' ? 'flow' : q.mode === 'blend' ? 'blend' : null;
  if (!mode) throw fail(400, 'mode must be blend or flow');
  const mult = Math.round(Number(q.mult));
  if (!(mult >= 2 && mult <= 10)) throw fail(400, 'mult must be 2..10');
  const stab = q.stab && q.stab !== 'off' ? String(q.stab) : null;
  let file = mediaPath(name);
  if (stab) {
    file = await stabilizedPath(name, stab);
    if (!file) throw fail(409, `${name} is not stabilized (${stab}) yet`);
  }
  const info = await probe(file);
  if (info.kind !== 'video') throw fail(400, 'Only videos can be smoothed');
  const fps = Math.min(120, info.fps || 30);
  // Snap the span to source frames so copy frame mult*k is exactly source frame k.
  const from = Math.max(0, Math.floor(Number(q.from) * fps + 1e-6) / fps);
  const to = Math.min(info.duration || Infinity, Math.max(from + 1 / fps, Number(q.to)));
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw fail(400, 'from/to must be numbers');
  const id = crypto.createHash('sha1').update(`${info.key}|${mode}|${mult}|${from.toFixed(4)}|${to.toFixed(4)}`).digest('hex').slice(0, 16);
  return { mode, mult, stab, file, info, fps, from, to, id, out: path.join(smoothDir(), `${id}.mp4`) };
}

/** Path of a finished copy for frames.js, with its offset (source time of copy time 0), or null. */
export async function smoothedPath(name, q) {
  const r = await resolve(name, q);
  if (!fs.existsSync(r.out)) return null;
  touch(r.out);
  return { file: r.out, offset: r.from };
}

const ffmpeg = (args, onTime, job) => work(() => {
  if (job.canceled) throw new Error('canceled');
  job.started = true;
  return new Promise((resolveP, reject) => {
    const proc = spawnTool(FFMPEG, ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args]);
    try { if (proc.pid) os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed here */ } // playing goes first
    job.procs.add(proc);
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    proc.stdout.on('data', (d) => {
      const m = String(d).match(/out_time_us=(\d+)/g);
      if (m && onTime) onTime(Number(m[m.length - 1].split('=')[1]) / 1e6);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      job.procs.delete(proc);
      code === 0 ? resolveP() : reject(new Error(stderr.trim().split('\n').slice(-3).join(' | ') || `ffmpeg exited ${code}`));
    });
  });
}, job);

async function render(r, job) {
  const { info, fps, from, to, mult, mode, file, out } = r;
  fs.mkdirSync(smoothDir(), { recursive: true });
  const parts = out.replace(/\.mp4$/, '.parts');
  fs.rmSync(parts, { recursive: true, force: true });
  fs.mkdirSync(parts, { recursive: true });

  const outFps = fps * mult;
  const total = Math.max(1, Math.round((to - from) * fps)); // source frames in the span
  // Optical flow is single-threaded per process: split into pieces (>= ~0.4 s each) run side by side.
  const workers = mode === 'flow' ? Math.max(1, Math.min(LIMIT, Math.ceil(total / (fps * 0.4)))) : 1;
  const per = Math.ceil(total / workers);
  const pieces = [];
  for (let i = 0; i * per < total; i++) pieces.push({ first: i * per, count: Math.min(per, total - i * per) });

  const long = Math.max(info.width, info.height);
  const k = mode === 'flow' && long > FLOW_MAX ? FLOW_MAX / long : 1;
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  const W = even(info.width * k), H = even(info.height * k);
  const { matrix, range } = inputColor(info);
  const color = `scale=${W}:${H}:in_color_matrix=${matrix}:in_range=${range}:flags=accurate_rnd+full_chroma_int,format=gbrp16le,` +
    'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p';
  // The flow filter keeps its last frames to itself: at the end of the file they are given again.
  const interp = mode === 'flow'
    ? `tpad=stop=3:stop_mode=clone,minterpolate=fps=${outFps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=fdiff`
    : `framerate=fps=${outFps}:interp_start=0:interp_end=255:scene=10`;
  const rate = Math.round(Math.min(80e6, Math.max(8e6, W * H * outFps * 0.12)));
  // Graphics cards allow only a few encodes at once, and here the interpolation is the slow part.
  const vcodec = await copyArgs({ w: W, h: H, rate, software: process.platform !== 'darwin' && pieces.length > 2 });
  const tmp = out.replace(/\.mp4$/, '.part.mp4');
  const colorTags = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];

  const hasAudio = (await probe(mediaPath(r.name))).hasAudio;
  const done = new Array(pieces.length).fill(0);
  const report = () => { job.progress = Math.min(0.97, done.reduce((a, b) => a + b, 0) / total * 0.97); };
  try {
    await Promise.all(pieces.map((p, i) => {
      const start = from + p.first / fps;
      const seg = path.join(parts, `p${String(i).padStart(3, '0')}.mp4`);
      p.file = seg;
      // One extra source frame past the piece so its last in-betweens have a frame to move toward.
      return ffmpeg([
        '-y', '-ss', f6(start), '-t', f6((p.count + 1.5) / fps), '-i', file, '-map', '0:v:0', '-an',
        '-vf', `setpts=PTS-STARTPTS,${color},${interp}`,
        '-frames:v', String(p.count * mult),
        ...vcodec, '-g', String(Math.round(outFps)),
        ...colorTags, '-r', String(outFps), seg,
      ], (t) => { done[i] = Math.min(p.count, t * fps); report(); }, job);
    }));
    if (job.canceled) throw new Error('canceled');
    const listFile = path.join(parts, 'list.txt');
    fs.writeFileSync(listFile, pieces.map((p) => `file '${path.basename(p.file)}'`).join('\n') + '\n');
    await ffmpeg([
      '-y', '-f', 'concat', '-safe', '0', '-i', listFile,
      ...(hasAudio ? ['-ss', f6(from), '-t', f6(to - from), '-i', mediaPath(r.name)] : []),
      '-map', '0:v:0', ...(hasAudio ? ['-map', '1:a:0?', '-c:a', 'aac', '-b:a', '256k'] : []),
      '-c:v', 'copy', ...colorTags, '-movflags', '+faststart', tmp,
    ], null, job);
    if (job.canceled) throw new Error('canceled');
    await rename(tmp, out);
  } finally {
    dropWork(job); // one piece failed: the others are no use
    for (const p of job.procs) p.kill('SIGKILL');
    fs.rmSync(parts, { recursive: true, force: true, maxRetries: 5 });
    fs.rmSync(tmp, { force: true });
  }
}

const publicJob = (j) => ({ state: j.state, progress: j.progress, error: j.error, ...(j.state === 'running' && !j.started ? { queued: true } : {}) });

/** Where a smooth copy stands: none, running (with progress), done (with url and offset) or error. */
export async function smoothStatus(name, q) {
  const r = await resolve(name, q);
  if (fs.existsSync(r.out)) return { state: 'done', progress: 1, url: `/cache/smooth/${r.id}.mp4`, offset: r.from, fps: r.fps * r.mult };
  const job = jobs.get(r.id);
  return job ? publicJob(job) : { state: 'none', progress: 0 };
}

/** Its place in the queue: '1' the playhead needs it (the latest goes first), 'export' an export does (after those, before the rest). */
const rankOf = (now, had = 0) => (now === '1' ? nextRank() : now === 'export' ? Math.max(had, 0.5) : had);

/** Start the render (if it isn't running or done already) and return the status. */
export async function startSmooth(name, q) {
  const r = await resolve(name, q);
  if (fs.existsSync(r.out)) return smoothStatus(name, q);
  const running = jobs.get(r.id); // another request may have started it meanwhile
  if (running?.state === 'running') { running.rank = rankOf(q.now, running.rank); return publicJob(running); }
  r.name = name;
  const job = { state: 'running', progress: 0, error: null, procs: new Set(), canceled: false, started: false, rank: rankOf(q.now), done: null };
  jobs.set(r.id, job);
  job.done = Promise.resolve(closing.get(r.id)).then(() => render(r, job))
    .then(() => { if (jobs.get(r.id) === job) jobs.delete(r.id); })
    .catch((err) => {
      if (job.canceled) return;
      console.error(`Smooth ${name}: ${err.message}`);
      Object.assign(job, { state: 'error', error: err.message });
    });
  return publicJob(job);
}

/** Nobody needs the copy any more: stop making it, or take it out of the queue. */
export async function cancelSmooth(name, q) {
  const r = await resolve(name, q), job = jobs.get(r.id);
  if (job?.state === 'running') {
    job.canceled = true;
    jobs.delete(r.id);
    const gone = job.done.then(() => { if (closing.get(r.id) === gone) closing.delete(r.id); });
    closing.set(r.id, gone);
    dropWork(job);
    for (const p of job.procs) p.kill('SIGKILL');
  }
  return smoothStatus(name, q);
}
