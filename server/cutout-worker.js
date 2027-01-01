// The "Best quality" cutout of people, in a child process (started by cutout-best.js with fork()):
//
//   in:  {type: 'run', job, ffmpeg, input: [ffmpeg args], count, w, h, file} | {type: 'pause', on} | {type: 'cancel'}
//   out: {type: 'progress', done} | {type: 'done'} | {type: 'error', error}
//
// One run makes one block of finished masks (see mattes.js). The process stays a while for the next one: loading the
// model takes longer than a few frames.

import fs from 'node:fs';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const ort = createRequire(import.meta.url)('onnxruntime-node');
const SIDE = 1024; // what the model takes
const N = SIDE * SIDE;
const model = process.argv[2];
let paused = false, canceled = false, session = null;

async function ready(device) {
  const s = await ort.InferenceSession.create(model, { executionProviders: [device], logSeverityLevel: 4 });
  const x = new ort.Tensor('float32', new Float32Array(N * 3).fill(0.5), [1, 3, SIDE, SIDE]);
  await s.run({ [s.inputNames[0]]: x }); // the first one also prepares things
  const t = performance.now();
  await s.run({ [s.inputNames[0]]: x });
  return { s, ms: performance.now() - t };
}
/** The graphics card, or the processor where there is no real one (its stand-in made of software is slower still). */
async function open() {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('no answer')), 40_000); });
  const gpu = process.env.QVE_CUTOUT_CPU ? null : await Promise.race([ready('webgpu'), late]).catch(() => null);
  clearTimeout(timer);
  if (gpu && gpu.ms < 1500) return gpu.s;
  try { const cpu = await ready('cpu'); return gpu && gpu.ms < cpu.ms ? gpu.s : cpu.s; } catch (err) { if (gpu) return gpu.s; throw err; }
}

/** The model's answer as a small gray picture: the average of what falls into each pixel. */
function shrink(d, w, h) {
  const sum = new Float32Array(w * h), n = new Uint16Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < SIDE; y++) {
    const row = Math.floor((y * h) / SIDE) * w;
    for (let x = 0; x < SIDE; x++) { const i = row + Math.floor((x * w) / SIDE); sum[i] += d[y * SIDE + x]; n[i]++; }
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, Math.round((sum[i] / n[i]) * 255)));
  return out;
}

async function run({ ffmpeg, input, count, w, h, file }) {
  canceled = false;
  const s = await (session ??= open());
  const src = spawn(ffmpeg, [...input, '-s', `${SIDE}x${SIDE}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const kill = () => src.kill('SIGKILL');
  process.once('exit', kill);
  let err = '', fill = 0, done = 0, last = null;
  src.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  const over = new Promise((resolve, reject) => { src.on('error', reject); src.on('close', resolve); });
  over.catch(() => {});
  const frame = Buffer.alloc(N * 3), x = new Float32Array(N * 3), raw = Buffer.alloc(8 + w * h * count);
  raw.writeUInt16LE(w, 0); raw.writeUInt16LE(h, 2); raw.writeUInt16LE(count, 4);
  try {
    for await (const chunk of src.stdout) {
      for (let at = 0; at < chunk.length && done < count;) {
        const n = Math.min(frame.length - fill, chunk.length - at);
        chunk.copy(frame, fill, at, at + n);
        fill += n; at += n;
        if (fill < frame.length) continue;
        fill = 0;
        while (paused && !canceled) await new Promise((r) => setTimeout(r, 100));
        if (canceled) throw new Error('canceled');
        for (let i = 0, k = 0; i < N; i++) { x[i] = frame[k++] / 255; x[N + i] = frame[k++] / 255; x[2 * N + i] = frame[k++] / 255; }
        const got = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, SIDE, SIDE]) });
        last = shrink(got[s.outputNames[0]].data, w, h);
        raw.set(last, 8 + done++ * w * h);
        process.send({ type: 'progress', done });
      }
    }
    await over;
  } finally { kill(); process.off('exit', kill); }
  if (!last) throw new Error(err.trim().split('\n').pop() || 'No picture could be read');
  for (; done < count; done++) raw.set(last, 8 + done * w * h); // the file ends before its length says
  fs.writeFileSync(file, zlib.gzipSync(raw, { level: 5 }));
}

process.on('message', (m) => {
  if (m.type === 'pause') paused = m.on;
  else if (m.type === 'cancel') canceled = true;
  else if (m.type === 'run') run(m).then(() => ({ type: 'done' }), (e) => { if (e?.message !== 'canceled') session = null; return { type: 'error', error: e?.message || String(e) }; }).then((r) => process.send(r));
});
process.on('disconnect', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
