// AI enlargement in a child process. Started by upscale.js with fork():
//
//   in:  {type: 'run', ffmpeg, model, input: [ffmpeg args], w, h, frames, output: [ffmpeg args]}
//   out: {type: 'progress', done, frames} | {type: 'done', device} | {type: 'error', error}
//
// Raw RGB pictures come from one ffmpeg, go through the model (twice the size)
// and into another. Big pictures are done in tiles that overlap a little, so no
// seams show and any graphics card has room for them.

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const ort = createRequire(import.meta.url)('onnxruntime-node');
const TILE = 1280 * 736; // pixels a tile may have
const EDGE = 24; // pixels of its surroundings each tile sees
const send = (m) => process.send?.(m);

const grey = (n) => ({ rgb: new ort.Tensor('uint8', new Uint8Array(n * n * 3).fill(128), [1, n, n, 3]) });

/** A session on `device` that has shown it works, and how many ms a small picture takes on it. */
async function ready(model, device) {
  const s = await ort.InferenceSession.create(model, { executionProviders: [device], logSeverityLevel: 4 });
  if (Math.abs((await s.run(grey(32))).big.data[64 * 32 * 3] - 128) > 40) throw new Error('wrong picture');
  await s.run(grey(96)); // the first of a size also prepares things
  const t = performance.now();
  await s.run(grey(96));
  return { s, device, ms: performance.now() - t };
}

/**
 * The graphics card, else the processor. A PC without a real card offers a
 * stand-in made of software, which is far slower than the processor or never
 * answers: anything that isn't quick has to beat the processor.
 */
async function open(model) {
  let timer, gpu = null;
  if (!process.env.QVE_UPSCALE_CPU) {
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('no answer')), 15_000); });
    gpu = await Promise.race([ready(model, 'webgpu'), late]).catch(() => null);
    clearTimeout(timer);
    if (gpu && gpu.ms < 60) return gpu;
  }
  try {
    const cpu = await ready(model, 'cpu');
    return gpu && gpu.ms < cpu.ms ? gpu : cpu;
  } catch (err) { if (gpu) return gpu; throw err; }
}

/** Where to cut one side so that pieces overlap: [{from, to, keepFrom, keepTo}]. */
export function cuts(size, pieces) {
  const step = Math.ceil(size / pieces / 2) * 2, out = [];
  for (let a = 0; a < size; a += step) { const b = Math.min(size, a + step); out.push({ from: Math.max(0, a - EDGE), to: Math.min(size, b + EDGE), a, b }); }
  return out;
}

async function enlarge(s, rgb, w, h) {
  const n = Math.ceil(Math.sqrt((w * h) / TILE));
  if (n === 1) return Buffer.from((await s.run({ rgb: new ort.Tensor('uint8', rgb, [1, h, w, 3]) })).big.data);
  const out = Buffer.allocUnsafe(w * h * 12);
  for (const y of cuts(h, n)) {
    for (const x of cuts(w, n)) {
      const tw = x.to - x.from, th = y.to - y.from, part = new Uint8Array(tw * th * 3);
      for (let r = 0; r < th; r++) part.set(rgb.subarray(((y.from + r) * w + x.from) * 3, ((y.from + r) * w + x.to) * 3), r * tw * 3);
      const big = (await s.run({ rgb: new ort.Tensor('uint8', part, [1, th, tw, 3]) })).big.data;
      for (let r = y.a * 2; r < y.b * 2; r++) {
        const from = ((r - y.from * 2) * tw * 2 + (x.a - x.from) * 2) * 3;
        out.set(big.subarray(from, from + (x.b - x.a) * 6), (r * w * 2 + x.a * 2) * 3);
      }
    }
  }
  return out;
}

function tool(ffmpeg, args, stdio) {
  const p = spawn(ffmpeg, args, { stdio, windowsHide: true });
  let err = '';
  p.stderr.on('data', (d) => { err = (err + d).slice(-3000); });
  p.done = new Promise((resolve, reject) => { p.on('error', reject); p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split('\n').slice(-2).join(' ') || `ffmpeg exited ${code}`)))); });
  p.done.catch(() => {});
  return p;
}

async function run({ ffmpeg, model, input, output, w, h, frames }) {
  const { s, device } = await open(model);
  const src = tool(ffmpeg, input, ['ignore', 'pipe', 'pipe']), dst = tool(ffmpeg, output, ['pipe', 'ignore', 'pipe']);
  process.once('exit', () => { src.kill('SIGKILL'); dst.kill('SIGKILL'); });
  dst.stdin.on('error', () => {}); // its own message says more
  const size = w * h * 3;
  let frame = new Uint8Array(size), before = null, big = null, fill = 0, done = 0, told = 0;
  for await (const chunk of src.stdout) {
    let at = 0;
    while (at < chunk.length) {
      const n = Math.min(size - fill, chunk.length - at);
      frame.set(chunk.subarray(at, at + n), fill);
      fill += n; at += n;
      if (fill < size) continue;
      fill = 0;
      // A picture that didn't change (slides, screen recordings) isn't done again.
      if (!before || Buffer.compare(before, frame) !== 0) big = await enlarge(s, frame, w, h);
      if (!dst.stdin.write(big)) await Promise.race([new Promise((r) => dst.stdin.once('drain', r)), dst.done]);
      [before, frame] = [frame, before ?? new Uint8Array(size)];
      done++;
      if (Date.now() - told > 300) { told = Date.now(); send({ type: 'progress', done, frames }); }
    }
  }
  await src.done;
  dst.stdin.end();
  await dst.done;
  if (!done) throw new Error('No picture could be read');
  return device;
}

process.on('message', (m) => { if (m?.type === 'run') run(m).then((device) => ({ type: 'done', device }), (err) => ({ type: 'error', error: err?.message || String(err) })).then((r) => process.send(r, () => process.exit(0))); });
process.on('SIGTERM', () => process.exit(1)); // stops the two ffmpegs
process.on('disconnect', () => process.exit(0));
