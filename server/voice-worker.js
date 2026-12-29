// Natural speech in a child process (so it never blocks the editor's server).
// Started by voices.js with fork(); talks over IPC:
//
//   in:  {type: 'run', id, engine: 'natural' | 'clone', model, dtype, cacheDir, approxBytes, parts: [text],
//         style (natural: voice file) | sample (clone: mono 24 kHz float file), speed, out}
//   out: {type: 'progress', id, phase: 'download' | 'speak', progress}
//        {type: 'done', id, rate, seconds} | {type: 'error', id, error}
//
// The parts (sentences) are spoken one by one and written to `out` as mono
// float samples with a short breath between them.

import fs from 'node:fs';

let engine = null, engineKey = '';
const heard = new Map(); // clone: sample file -> what the model took from it

const send = (m) => process.send?.(m);

async function load(msg) {
  const key = msg.model;
  if (engine && engineKey === key) return engine;
  engine = null; engineKey = ''; heard.clear();
  const T = await import('@huggingface/transformers');
  T.env.cacheDir = msg.cacheDir;
  T.env.allowLocalModels = false;
  const files = new Map();
  let last = 0;
  const progress_callback = (p) => {
    if (p.status !== 'progress' || !p.total) return;
    files.set(p.file, [p.loaded, p.total]);
    let loaded = 0, total = 0;
    for (const [l, t] of files.values()) { loaded += l; total += t; }
    if (Date.now() - last < 250 || total < 2e6) return;
    last = Date.now();
    send({ type: 'progress', id: msg.id, phase: 'download', progress: loaded / Math.max(total, msg.approxBytes) });
  };
  const o = { dtype: msg.dtype, device: 'cpu', progress_callback };
  if (msg.engine === 'natural') engine = { T, say: await T.pipeline('text-to-speech', msg.model, o) };
  else engine = { T, model: await T.ChatterboxModel.from_pretrained(msg.model, o), processor: await T.AutoProcessor.from_pretrained(msg.model, { progress_callback }) };
  engineKey = key;
  return engine;
}

const floats = (file) => { const b = fs.readFileSync(file); const f = new Float32Array(Math.floor(b.length / 4)); new Uint8Array(f.buffer).set(b.subarray(0, f.length * 4)); return f; };

/** Quiet at both ends taken off (the pauses are ours). */
function trim(a, rate) {
  let peak = 0;
  for (const v of a) peak = Math.max(peak, Math.abs(v));
  const quiet = Math.max(0.004, peak * 0.015), pad = Math.round(rate * 0.04);
  let from = 0, to = a.length;
  while (from < to && Math.abs(a[from]) < quiet) from++;
  while (to > from && Math.abs(a[to - 1]) < quiet) to--;
  return a.subarray(Math.max(0, from - pad), Math.min(a.length, to + pad));
}

async function natural(e, msg, text) {
  const r = await e.say(`<en>${text}</en>`, { speaker_embeddings: floats(msg.style), num_inference_steps: 14, speed: msg.speed });
  return { audio: r.audio, rate: r.sampling_rate };
}

async function clone(e, msg, text) {
  const { T, model, processor } = e;
  if (!heard.has(msg.sample)) {
    const s = floats(msg.sample);
    heard.set(msg.sample, await model.encode_speech(new T.Tensor('float32', s, [1, s.length])));
  }
  const words = text.split(/\s+/).length;
  // 25 sound tokens make a second. A run far longer than the text needs has lost the thread: say it again.
  const most = Math.round(25 * (3 + words * 0.8)), fair = 25 * (1.5 + words * 0.6);
  let best = null;
  for (let i = 0; i < 3; i++) {
    const w = await model.generate({ ...(await processor._call(text)), ...heard.get(msg.sample), max_new_tokens: most, do_sample: true, temperature: 0.8, top_k: 1000, top_p: 0.95, repetition_penalty: 1.2 });
    const audio = new Float32Array(w.data);
    if (!best || audio.length < best.length) best = audio;
    if (audio.length / 24000 * 25 <= fair) break;
  }
  return { audio: best, rate: 24000 };
}

async function run(msg) {
  const e = await load(msg);
  const out = [];
  let rate = 24000, n = 0;
  for (const [i, part] of msg.parts.entries()) {
    send({ type: 'progress', id: msg.id, phase: 'speak', progress: i / msg.parts.length });
    const r = await (msg.engine === 'natural' ? natural : clone)(e, msg, part);
    rate = r.rate;
    const a = trim(r.audio, rate);
    const gap = i < msg.parts.length - 1 ? new Float32Array(Math.round(rate * 0.22)) : new Float32Array(0);
    out.push(a, gap);
    n += a.length + gap.length;
  }
  const all = new Float32Array(n);
  let at = 0;
  for (const a of out) { all.set(a, at); at += a.length; }
  fs.writeFileSync(msg.out, Buffer.from(all.buffer));
  send({ type: 'done', id: msg.id, rate, seconds: n / rate });
}

process.on('message', (msg) => {
  if (msg?.type === 'run') run(msg).catch((err) => send({ type: 'error', id: msg.id, error: err?.message || String(err) }));
});
process.on('disconnect', () => process.exit(0));
