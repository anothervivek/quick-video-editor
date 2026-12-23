// Speech to text in a child process (so a long transcription never blocks the
// editor's server). Started by captions.js with fork(); talks over IPC:
//
//   in:  {type: 'run', id, file, in, out, language, task: 'transcribe' | 'translate', ffmpeg, cacheDir, model, dtype}
//   out: {type: 'progress', id, phase: 'download' | 'transcribe', progress}
//        {type: 'done', id, language, segments} | {type: 'error', id, error}
//
// Audio is decoded with ffmpeg to 16 kHz mono float, cut into blocks of at most
// ~28 s at the quietest moment near each boundary, and each block is run through
// Whisper with word timestamps. Blocks that are silent are skipped (Whisper
// invents text on silence).
//
// task 'translate' turns any language into English text (Whisper's own
// translation). Translated words don't line up one-to-one with the spoken ones,
// so their times come from Whisper's phrase timestamps: each phrase's time is
// shared among its words by length, and trimmed to where there is speech.

import { spawn } from 'node:child_process';

const RATE = 16000;
const BLOCK_MAX = 28; // s; Whisper's window is 30 s
const BLOCK_MIN = 18; // s; look for a quiet cut between MIN and MAX
const FRAME = 320; // 20 ms energy frames

let asr = null;
let asrKey = '';

function send(msg) {
  if (process.send) process.send(msg);
}

function decode(ffmpeg, file, t0, t1) {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', '-nostdin'];
    if (t0 > 0) args.push('-ss', t0.toFixed(3));
    args.push('-i', file);
    if (t1 > t0) args.push('-t', (t1 - t0).toFixed(3));
    args.push('-vn', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-');
    const proc = spawn(ffmpeg, args);
    const chunks = [];
    let err = '';
    proc.stdout.on('data', (d) => chunks.push(d));
    proc.stderr.on('data', (d) => (err += d));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) return reject(new Error(`Could not read the audio: ${err.trim().split('\n').pop() || code}`));
      const buf = Buffer.concat(chunks);
      const copy = new Float32Array(Math.floor(buf.length / 4));
      new Uint8Array(copy.buffer).set(buf.subarray(0, copy.length * 4));
      resolve(copy);
    });
  });
}

/** RMS per 20 ms frame. */
function energy(audio) {
  const n = Math.floor(audio.length / FRAME);
  const e = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * FRAME; j < (i + 1) * FRAME; j++) s += audio[j] * audio[j];
    e[i] = Math.sqrt(s / FRAME);
  }
  return e;
}

/** [start, end) sample ranges of at most BLOCK_MAX s, cut at the quietest point. */
function blocks(audio, e) {
  const out = [];
  const fps = RATE / FRAME;
  let start = 0; // frame index
  const total = e.length;
  while (start < total) {
    if (total - start <= BLOCK_MAX * fps) { out.push([start, total]); break; }
    const lo = start + Math.round(BLOCK_MIN * fps), hi = start + Math.round(BLOCK_MAX * fps);
    let best = lo, bestE = Infinity;
    // Smooth over 200 ms so we cut in a pause, not between two syllables.
    for (let i = lo; i < hi; i++) {
      let s = 0;
      for (let k = -5; k <= 5; k++) s += e[Math.min(total - 1, Math.max(0, i + k))];
      if (s < bestE) { bestE = s; best = i; }
    }
    out.push([start, best]);
    start = best;
  }
  return out.map(([a, b]) => [a * FRAME, Math.min(audio.length, b * FRAME), e.subarray(a, b)]);
}

async function loadModel(msg) {
  const key = msg.model + '|' + msg.cacheDir;
  if (asr && asrKey === key) return asr;
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = msg.cacheDir;
  env.allowLocalModels = false;
  const files = new Map();
  let lastSent = 0;
  asr = await pipeline('automatic-speech-recognition', msg.model, {
    dtype: msg.dtype,
    device: 'cpu',
    progress_callback: (p) => {
      if (p.status !== 'progress' || !p.total) return;
      files.set(p.file, [p.loaded, p.total]);
      let loaded = 0, total = 0;
      for (const [l, t] of files.values()) { loaded += l; total += t; }
      const now = Date.now();
      if (now - lastSent > 250 && total > 2e6) {
        lastSent = now;
        send({ type: 'progress', id: msg.id, phase: 'download', progress: loaded / Math.max(total, msg.approxBytes || 0), loaded, total: Math.max(total, msg.approxBytes || 0) });
      }
    },
  });
  asrKey = key;
  return asr;
}

/** Ask the model which language is spoken in the first block. */
async function detectLanguage(model, audio) {
  const gc = model.model.generation_config;
  if (!gc.is_multilingual || !gc.lang_to_id) return 'en';
  const { input_features } = await model.processor(audio);
  const out = await model.model.generate({ inputs: input_features, decoder_input_ids: [[gc.decoder_start_token_id]], max_new_tokens: 1, return_timestamps: false });
  const ids = (out.tolist ? out.tolist()[0] : out).map(Number);
  const id = ids[ids.length - 1];
  const hit = Object.entries(gc.lang_to_id).find(([, v]) => Number(v) === id);
  return hit ? hit[0].slice(2, -2) : 'en';
}

/**
 * Phrase timestamps -> word timestamps. Each phrase is first trimmed to the
 * speech inside it (20 ms energy frames of the block), then its words share
 * that time in proportion to their length (+1 for the gap after a word).
 */
function phraseWords(chunks, blockDur, e) {
  const out = [];
  const fps = RATE / FRAME;
  let peak = 0;
  for (const v of e) peak = Math.max(peak, v);
  const loud = (i) => e[Math.max(0, Math.min(e.length - 1, i))] > Math.max(0.004, peak * 0.08);
  let prevEnd = 0;
  for (const c of chunks) {
    const text = String(c.text || '').trim();
    if (!text) continue;
    let [t0, t1] = c.timestamp || [];
    if (t0 == null) t0 = prevEnd;
    if (t1 == null || t1 <= t0) t1 = Math.min(blockDur, t0 + Math.max(1, text.length * 0.06));
    t0 = Math.max(0, Math.min(blockDur, t0));
    t1 = Math.max(t0 + 0.2, Math.min(blockDur, t1));
    // Trim leading / trailing silence (at most to half the phrase).
    let i0 = Math.floor(t0 * fps), i1 = Math.ceil(t1 * fps);
    const lim0 = Math.floor((t0 + (t1 - t0) / 2) * fps);
    while (i0 < lim0 && !loud(i0)) i0++;
    const lim1 = Math.ceil((t1 - (t1 - t0) / 2) * fps);
    while (i1 > lim1 && !loud(i1 - 1)) i1--;
    const a = Math.max(t0, i0 / fps - 0.05), b = Math.min(t1, i1 / fps + 0.1);
    const ws = text.split(/\s+/).filter(Boolean);
    const weight = ws.map((w) => w.length + 1);
    const total = weight.reduce((x, y) => x + y, 0);
    let acc = 0;
    ws.forEach((w, k) => {
      const w0 = a + ((b - a) * acc) / total;
      acc += weight[k];
      const w1 = a + ((b - a) * acc) / total;
      out.push({ t0: w0, t1: w1, text: w });
    });
    prevEnd = t1;
  }
  return out;
}

const SENTENCE_END = /[.!?。！？]["')\]]?$/;

/** Words -> phrases at sentence ends and long pauses. */
function toSegments(words) {
  const segs = [];
  let cur = null;
  for (const w of words) {
    if (cur && (w.t0 - cur.t1 > 0.7 || cur.words.length >= 30)) { segs.push(cur); cur = null; }
    if (!cur) cur = { t0: w.t0, t1: w.t1, words: [] };
    cur.words.push(w);
    cur.t1 = w.t1;
    if (SENTENCE_END.test(w.text)) { segs.push(cur); cur = null; }
  }
  if (cur) segs.push(cur);
  return segs.map((s) => ({ ...s, text: s.words.map((w) => w.text).join(' ') }));
}

async function run(msg) {
  const model = await loadModel(msg);
  send({ type: 'progress', id: msg.id, phase: 'transcribe', progress: 0 });
  const audio = await decode(msg.ffmpeg, msg.file, msg.in || 0, msg.out || 0);
  const e = energy(audio);
  const parts = blocks(audio, e);
  const totalSamples = Math.max(1, audio.length);
  const words = [];
  let language = msg.language && msg.language !== 'auto' ? msg.language : null;
  const translate = msg.task === 'translate';
  let done = 0;
  for (const [a, b, be] of parts) {
    let peak = 0;
    for (const v of be) peak = Math.max(peak, v);
    if (peak > 0.006 && b - a > RATE * 0.3) {
      const slice = audio.subarray(a, b);
      if (!language) language = await detectLanguage(model, slice);
      const offset = a / RATE + (msg.in || 0);
      const blockDur = (b - a) / RATE;
      if (translate && language !== 'en') {
        const res = await model(slice, { return_timestamps: true, language, task: 'translate' });
        words.push(...phraseWords(res.chunks ?? [], blockDur, be).map((w) => ({ ...w, t0: +(offset + w.t0).toFixed(3), t1: +(offset + w.t1).toFixed(3) })));
        done += b - a;
        send({ type: 'progress', id: msg.id, phase: 'transcribe', progress: done / totalSamples });
        continue;
      }
      const res = await model(slice, { return_timestamps: 'word', language, task: 'transcribe' });
      for (const c of res.chunks ?? []) {
        const text = String(c.text).trim();
        if (!text) continue;
        let [t0, t1] = c.timestamp;
        if (t0 == null) continue;
        if (t1 == null || t1 < t0) t1 = Math.min(blockDur, t0 + 0.4);
        if (t0 >= blockDur) continue;
        words.push({ t0: +(offset + t0).toFixed(3), t1: +(offset + Math.min(t1, blockDur)).toFixed(3), text });
      }
    }
    done += b - a;
    send({ type: 'progress', id: msg.id, phase: 'transcribe', progress: done / totalSamples });
  }
  return { language: language || 'en', task: translate && language !== 'en' ? 'translate' : 'transcribe', segments: toSegments(words), duration: audio.length / RATE };
}

// One job at a time; captions.js queues.
process.on('message', async (msg) => {
  if (msg?.type !== 'run') return;
  try {
    const t = Date.now();
    const out = await run(msg);
    send({ type: 'done', id: msg.id, ...out, ms: Date.now() - t });
  } catch (err) {
    send({ type: 'error', id: msg.id, error: err?.message || String(err) });
  }
});
send({ type: 'ready' });
