// AI enlargement: a new file twice as large, with detail drawn in by a small
// model that comes with the app (assets/ai/upscale-x2.onnx, made from
// Real-ESRGAN's realesr-general-x4v3, BSD 3-Clause; scripts/get-upscaler.py).
//
//   POST   /api/media/:name/upscale {in, out}  -> job   (videos: only this stretch, with a little room to trim)
//   GET    /api/upscale/:id                    -> { id, state: 'running' | 'done' | 'error', progress, left (s), item, offset, error }
//   DELETE /api/upscale/:id                    cancels it
//
// `offset`: source time at the start of the new file.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { DIRS, uniquePath } from './paths.js';
import { FFMPEG, track } from './bin.js';
import { inputColor, mediaPath, probe } from './media.js';
import { mediaItem } from './sfx.js';
import { rename, tempName } from './files.js';
import { copyArgs } from './encoders.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Unpacked next to the app's archive: the runtime reads the file itself.
const MODEL = path.join(HERE, '..', 'assets', 'ai', 'upscale-x2.onnx').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
const LONGEST = 2048; // a larger source gains nothing worth the wait
const ROOM = 1; // s kept before and after the part in use
const fail = (status, message) => Object.assign(new Error(message), { status });
const jobs = new Map();
const pub = ({ _proc, _n, ...j }) => j;
const f4 = (n) => n.toFixed(4);

async function start(name, body = {}) {
  const file = mediaPath(name), info = await probe(file);
  if (info.kind === 'audio' || !info.width) throw fail(400, 'Only videos and photos can be enlarged');
  if (Math.max(info.width, info.height) > LONGEST) throw fail(400, `This ${info.kind === 'image' ? 'photo' : 'video'} is ${info.width}×${info.height} already: large enough to stay as it is`);
  if (info.hdr) throw fail(400, 'HDR videos can\'t be enlarged yet');
  for (const j of jobs.values()) if (j.state === 'running') throw fail(409, 'Another clip is being enlarged. Wait for it to finish.');
  const still = info.kind === 'image';
  const w = Math.max(2, info.width - (info.width % 2)), h = Math.max(2, info.height - (info.height % 2));
  const fps = Math.min(120, info.fps || 30);
  let from = 0, to = info.duration || 0;
  if (!still && Number(body.out) > Number(body.in)) {
    from = Math.max(0, Math.floor((Number(body.in) - ROOM) * fps) / fps);
    to = Math.min(to, Number(body.out) + ROOM);
  }
  const frames = still ? 1 : Math.max(1, Math.round((to - from) * fps));
  const { ext, name: base } = path.parse(name);
  const alpha = still && /\.(png|webp)$/i.test(ext);
  const dest = uniquePath(DIRS.media, `${base} (2x)`, still ? (alpha ? '.png' : '.jpg') : '.mp4');
  const tmp = tempName(DIRS.media);
  const { matrix, range } = inputColor(info);
  const input = ['-v', 'error', '-nostdin', ...(from > 0 ? ['-ss', f4(from)] : []), ...(still ? [] : ['-t', f4(to - from)]), '-i', file, '-map', '0:v:0', '-an',
    '-vf', [...(still ? [] : [`fps=${fps}`]), `crop=${w}:${h}:0:0`, ...(still ? [] : [`scale=in_color_matrix=${matrix}:in_range=${range}:out_range=pc:flags=accurate_rnd+full_chroma_int`]), 'format=rgb24'].join(','),
    ...(still ? ['-frames:v', '1'] : ['-frames:v', String(frames)]), '-f', 'rawvideo', 'pipe:1'];
  const raw = ['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w * 2}x${h * 2}`, ...(still ? [] : ['-framerate', String(fps)]), '-i', 'pipe:0'];
  const tags = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
  const output = still
    // See-through photos keep their edge: the alpha is enlarged plainly.
    ? ['-v', 'error', '-y', ...raw, ...(alpha ? ['-i', file, '-filter_complex', `[1:v]format=rgba,alphaextract,crop=${w}:${h}:0:0,scale=${w * 2}:${h * 2}:flags=bicubic[a];[0:v][a]alphamerge,format=rgba`] : ['-q:v', '2', '-pix_fmt', 'yuvj444p']), '-c:v', alpha ? 'png' : 'mjpeg', '-frames:v', '1', '-update', '1', '-f', 'image2', tmp]
    : ['-v', 'error', '-y', ...raw, ...(info.hasAudio ? [...(from > 0 ? ['-ss', f4(from)] : []), '-t', f4(to - from), '-i', file] : []),
      '-map', '0:v:0', ...(info.hasAudio ? ['-map', '1:a:0', '-c:a', 'aac', '-b:a', '256k'] : []),
      '-vf', 'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv',
      ...await copyArgs({ w: w * 2, h: h * 2, rate: Math.min(80e6, Math.max(8e6, w * h * 4 * fps * 0.14)), crf: 16 }), ...tags, '-movflags', '+faststart', '-f', 'mp4', tmp];

  const job = { id: crypto.randomUUID(), state: 'running', progress: 0, left: null, offset: from, error: null };
  for (const [id, j] of jobs) if (j.state !== 'running') jobs.delete(id);
  jobs.set(job.id, job);
  const proc = job._proc = track(fork(path.join(HERE, 'upscale-worker.js'), [], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] }));
  let err = '', first = 0, over = false;
  proc.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  proc.on('message', (m) => {
    if (m.type === 'progress') {
      job.progress = Math.min(0.99, m.done / m.frames);
      if (!first) { first = Date.now(); job._n = m.done; } else if (m.done > job._n) job.left = Math.round(((Date.now() - first) / 1000 / (m.done - job._n)) * (m.frames - m.done));
    } else if (m.type === 'error') end(m.error);
    else if (m.type === 'done') { job.device = m.device; end(null); }
  });
  // The last message can arrive just after the exit.
  proc.on('exit', (code) => setTimeout(() => end(err.trim().split('\n').pop() || `The enlargement stopped (${code})`), 300));
  const end = async (error) => {
    if (over) return;
    over = true;
    if (job.state === 'canceled') return fs.rmSync(tmp, { force: true });
    try {
      if (error) throw new Error(error);
      await rename(tmp, dest);
      Object.assign(job, { item: await mediaItem(path.basename(dest)), state: 'done', progress: 1, left: 0 });
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      Object.assign(job, { state: 'error', error: e.message });
    }
  };
  proc.send({ type: 'run', ffmpeg: FFMPEG, model: MODEL, input, output, w, h, frames });
  return pub(job);
}

export function registerUpscale(app, h) {
  app.post('/api/media/:name/upscale', express.json({ limit: '16kb' }), h(async (req, res) => res.json(await start(req.params.name, req.body))));
  app.get('/api/upscale/:id', h(async (req, res) => { const j = jobs.get(req.params.id); if (!j) throw fail(404, 'Unknown job'); res.json(pub(j)); }));
  app.delete('/api/upscale/:id', h(async (req, res) => {
    const j = jobs.get(req.params.id);
    if (j?.state === 'running') { j.state = 'canceled'; j._proc.kill(); }
    res.json({ ok: true });
  }));
}
