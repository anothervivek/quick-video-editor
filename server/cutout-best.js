// "Best quality" for people: the slower, cleaner model behind Remove background. Its masks go into the same store as the
// quick one's (mattes.js), so playing and exporting don't know the difference.
//
//   POST /api/media/:name/matte/best {stab, fps, block, count, w, h}   answers in lines: {done}, then {ok} or {error}
//   POST /api/matte/pause {on}                                          while the preview plays
//
// The model: ormbg by Marvin Schirrmacher (Apache-2.0), downloaded once on first use.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { FFMPEG, track } from './bin.js';
import { MODELS_DIR, ensureModelsDir } from './models.js';
import { MATTE_DIR, matteId } from './mattes.js';
import { inputColor, mediaPath, probe } from './media.js';
import { stabilizedPath } from './stabilize.js';
import { download, rename, tempName } from './files.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODEL = {
  url: 'https://huggingface.co/onnx-community/ormbg-ONNX/resolve/034e2d884afbab897e10e78fc5bb566b29533fd6/onnx/model_fp16.onnx',
  file: 'ormbg_fp16.onnx', sha256: '06e4236d2c2fae771f56b6e4723b6ed870a554b661ea4da4a74f650bbd53cf57',
};
const REST = 25_000; // ms without work, then the process (and the graphics memory it holds) goes
const fail = (status, message) => Object.assign(new Error(message), { status });
const f6 = (n) => n.toFixed(6);

let getting = null;
async function model() {
  const dest = path.join(MODELS_DIR, MODEL.file);
  if (fs.existsSync(dest)) return dest;
  ensureModelsDir();
  getting ??= (async () => {
    const part = dest + '.part';
    await download(MODEL.url, part);
    const sum = crypto.createHash('sha256').update(await fs.promises.readFile(part)).digest('hex');
    if (sum !== MODEL.sha256) { fs.rmSync(part, { force: true }); throw new Error('Download failed: the file is damaged'); }
    await rename(part, dest);
    return dest;
  })().finally(() => { getting = null; });
  return getting;
}

let proc = null, idle = 0, queue = Promise.resolve();
async function worker() {
  clearTimeout(idle);
  if (proc?.connected) return proc;
  const file = await model();
  return proc = track(fork(path.join(HERE, 'cutout-worker.js'), [file], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }));
}

async function block(name, b, tell, gone) {
  const { fps, block: n, count, w, h } = b;
  if (!(fps > 0 && fps <= 240) || !Number.isInteger(n) || n < 0 || !(count >= 1 && count <= 32) || ![w, h].every((v) => Number.isInteger(v) && v >= 2 && v <= 1024)) throw fail(400, 'Not a cutout');
  const stab = b.stab && b.stab !== 'off' ? String(b.stab) : null, id = await matteId(name, 'person-best', stab);
  const file = stab ? await stabilizedPath(name, stab) : mediaPath(name);
  if (!file) throw fail(409, `${name} is not stabilized yet`);
  const info = await probe(file), { matrix, range } = inputColor(info);
  // The same moments as in frames.js.
  const from = (n * 32) / fps, seek = Math.max(0, from - 2 / fps);
  const input = ['-hide_banner', '-v', 'error', '-nostdin', '-ss', f6(seek), '-t', f6(count / fps + (from - seek) + 2 / fps), '-i', file, '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', `setpts=PTS-${f6(from - seek)}/TB,fps=${fps}:start_time=0,scale=1024:1024:in_color_matrix=${matrix}:in_range=${range}:out_range=pc:flags=area+accurate_rnd+full_chroma_int,format=rgb24`, '-frames:v', String(count)];
  fs.mkdirSync(MATTE_DIR, { recursive: true });
  const tmp = tempName(MATTE_DIR), p = await worker();
  if (gone()) throw new Error('canceled');
  try {
    await new Promise((resolve, reject) => {
      const end = (fn, v) => { p.off('message', on); p.off('exit', died); clearInterval(watch); fn(v); };
      const died = () => end(reject, new Error('The cutout stopped'));
      const on = (m) => { if (m.type === 'progress') tell({ done: m.done }); else if (m.type === 'done') end(resolve); else if (m.type === 'error') end(reject, new Error(m.error)); };
      const watch = setInterval(() => { if (gone() && p.connected) p.send({ type: 'cancel' }); }, 200);
      p.on('message', on); p.on('exit', died);
      p.send({ type: 'run', ffmpeg: FFMPEG, input, count, w, h, file: tmp });
    });
    await rename(tmp, path.join(MATTE_DIR, `${id}-${n}.bin`));
  } finally {
    fs.rmSync(tmp, { force: true });
    clearTimeout(idle);
    idle = setTimeout(() => { p.kill(); if (proc === p) proc = null; }, REST);
    idle.unref();
  }
}

export function registerBestCutout(app, h) {
  app.post('/api/media/:name/matte/best', express.json({ limit: '16kb' }), h(async (req, res) => {
    let gone = false;
    res.on('close', () => { gone = true; });
    const tell = (m) => { if (!gone) res.write(JSON.stringify(m) + '\n'); };
    res.setHeader('Content-Type', 'application/x-ndjson');
    tell({ done: 0 });
    const mine = queue.then(() => (gone ? null : block(req.params.name, req.body ?? {}, tell, () => gone)));
    queue = mine.catch(() => {});
    await mine.then(() => tell({ ok: true }), (err) => tell({ error: err.message }));
    res.end();
  }));
  app.post('/api/matte/pause', express.json({ limit: '1kb' }), h(async (req, res) => { if (proc?.connected) proc.send({ type: 'pause', on: !!req.body?.on }); res.json({ ok: true }); }));
}
