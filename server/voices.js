// Natural voices and the user's own voices, spoken on this computer
// (voice-worker.js). Each model is downloaded once, the first time it is used:
//
//   natural   Supertonic 2 (Supertone, OpenRAIL-M: free to use, also commercially,
//             not for harm or deceit), ~262 MB, ten voices, English
//   own       Chatterbox Turbo (Resemble AI, MIT), ~720 MB, English. Speaks in the
//             voice of a short recording.
//
//   GET    /api/voices/status          -> { state: 'idle' | 'download' | 'speak', progress, ready: { natural, own } }
//   POST   /api/voices?name=&consent=1   body: a recording        -> { id, name }
//   POST   /api/voices/from-media      { name, media, in, out, consent: true } -> { id, name }
//   DELETE /api/voices/:id             moves it to the Trash
//
// A voice is only saved with the word of the user that it is theirs or that the
// person agreed; the recording stays in <data>/voices.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { DATA, DIRS } from './paths.js';
import { FFMPEG, track } from './bin.js';
import { mediaPath, run } from './media.js';
import { download, receiveFile, writeAtomic } from './files.js';
import { trashFile } from './native.js';
import { MODELS_DIR, ensureModelsDir } from './models.js';

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'voice-worker.js');
const IDLE_MS = 120_000;
const DIR = path.join(DATA, 'voices');
const fail = (status, message) => Object.assign(new Error(message), { status });

export const VOICE_MODELS = {
  natural: { model: 'onnx-community/Supertonic-TTS-2-ONNX', dtype: 'fp32', approxBytes: 263e6, last: 'onnx/voice_decoder.onnx_data' },
  clone: { model: 'ResembleAI/chatterbox-turbo-ONNX', dtype: 'q4', approxBytes: 725e6, last: 'onnx/conditional_decoder_q4.onnx_data' },
};
const ready = (m) => fs.existsSync(path.join(MODELS_DIR, ...m.model.split('/'), ...m.last.split('/')));

/** Our own names; the model calls them F1..M5. */
const NATURAL = [['F1', 'Ava'], ['F2', 'Nora'], ['F3', 'Ivy'], ['F4', 'Ruth'], ['F5', 'Zoe'], ['M1', 'Adam'], ['M2', 'Max'], ['M3', 'Theo'], ['M4', 'Leo'], ['M5', 'Hugo']]
  .map(([file, name]) => ({ id: `natural:${file}`, name, lang: 'en_US', group: 'natural', note: file[0] === 'F' ? 'Female' : 'Male' }));

const ownFile = (id, ext) => path.join(DIR, id + ext);
function ownVoices() {
  let names = [];
  try { names = fs.readdirSync(DIR); } catch { /* none yet */ }
  return names.filter((n) => /^[a-z0-9]+\.json$/.test(n)).map((n) => {
    try { const v = JSON.parse(fs.readFileSync(path.join(DIR, n), 'utf8')); return { id: `own:${n.slice(0, -5)}`, name: String(v.name), lang: 'en_US', group: 'own', made: v.made }; } catch { return null; }
  }).filter(Boolean).sort((a, b) => (b.made ?? 0) - (a.made ?? 0));
}

/** The voices we speak ourselves, the user's own first. */
export const aiVoices = () => [...ownVoices(), ...NATURAL];
export const isAiVoice = (id) => /^(natural|own):/.test(String(id));

// ---------------------------------------------------------------- the text

/** Sentences of a length the models read well: long ones cut at commas, short ones joined. */
export function speechParts(text, max = 220) {
  const out = [];
  for (const line of String(text).replace(/[ \t]+/g, ' ').split(/\n+/)) {
    let cur = '';
    const push = () => { if (/[\p{L}\p{N}]/u.test(cur)) out.push(cur.trim()); cur = ''; };
    for (const s of line.trim().split(/(?<=[.!?…]["'”’)]?)\s+(?=\S)/)) {
      for (const piece of s.length <= max ? [s] : breakUp(s, max)) {
        if (cur && cur.length + piece.length + 1 > max) push();
        cur += (cur ? ' ' : '') + piece;
      }
      if (cur.length > 60) push(); // a sentence of its own: a pause after it sounds right
    }
    push();
  }
  // The models want an end to a sentence.
  return out.map((p) => (/[.!?…,;:]["'”’)]?$/.test(p) ? p : p + '.'));
}
function breakUp(s, max) {
  const out = [];
  while (s.length > max) {
    const head = s.slice(0, max);
    const at = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '), head.lastIndexOf(': '), head.lastIndexOf(' – '), head.lastIndexOf(' — '));
    const cut = at > max * 0.4 ? at + 1 : head.lastIndexOf(' ') > 0 ? head.lastIndexOf(' ') : max;
    out.push(s.slice(0, cut).trim());
    s = s.slice(cut).trim();
  }
  if (s) out.push(s);
  return out;
}

// ---------------------------------------------------------------- the worker

let worker = null, current = null, idle = null, seq = 0;
const queue = [];

function start() {
  if (worker) return worker;
  const proc = worker = track(fork(WORKER, [], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] }));
  let err = '';
  proc.stderr?.on('data', (d) => { err = (err + d).slice(-2000); });
  proc.on('message', (m) => {
    if (!current || m.id !== current.msg.id) return;
    if (m.type === 'progress') Object.assign(current, { state: m.phase, progress: Math.max(0, Math.min(1, m.progress || 0)) });
    else if (m.type === 'done') finish(null, m);
    else if (m.type === 'error') finish(new Error(/fetch failed|ENOTFOUND|network|locate file/i.test(m.error) ? 'The voice could not be downloaded. Check the internet connection and try again.' : m.error));
  });
  proc.on('exit', (code) => {
    if (worker !== proc) return;
    worker = null;
    if (current) finish(new Error(`The voice stopped (${err.trim().split('\n').filter((l) => !/warn/i.test(l)).pop() || 'exit ' + code})`));
  });
  return proc;
}
function stop() { const w = worker; worker = null; w?.kill(); }
function finish(err, value) {
  const j = current;
  current = null;
  if (err) j.reject(err); else j.resolve(value);
  next();
}
function next() {
  if (current) return;
  clearTimeout(idle);
  current = queue.shift() ?? null;
  // Large models: give the memory back when nobody has spoken for a while.
  if (!current) { idle = setTimeout(stop, IDLE_MS); idle.unref?.(); return; }
  current.state = 'speak';
  start().send(current.msg);
}

export const voiceStatus = () => ({
  state: current?.state ?? 'idle', progress: current?.progress ?? 0,
  ready: { natural: ready(VOICE_MODELS.natural), own: ready(VOICE_MODELS.clone) },
});

/** Speak `text` in one of our voices into the WAV file `wav`. `wpm` as for the system's voices (175 is normal). */
export async function speakAi({ voice, text, wpm, wav, dir, signal }) {
  const own = voice.id.startsWith('own:'), key = voice.id.split(':')[1];
  const m = own ? VOICE_MODELS.clone : VOICE_MODELS.natural;
  ensureModelsDir();
  const parts = speechParts(text);
  if (!parts.length) throw fail(400, 'There is nothing to say in this text');
  const speed = wpm / 175;
  const raw = path.join(dir, 'speech.f32');
  const msg = { type: 'run', id: ++seq, engine: own ? 'clone' : 'natural', model: m.model, dtype: m.dtype, approxBytes: m.approxBytes, cacheDir: MODELS_DIR, parts, out: raw };
  let tempo = speed;
  if (own) {
    msg.sample = path.join(dir, 'voice.f32');
    await run(FFMPEG, ['-v', 'error', '-y', '-i', ownFile(key, '.wav'), '-ac', '1', '-ar', '24000', '-f', 'f32le', msg.sample]);
  } else {
    // The model itself speaks a little faster or slower well; the rest is stretched.
    msg.speed = 1.05 * Math.max(0.8, Math.min(1.4, speed));
    tempo = (speed * 1.05) / msg.speed;
    msg.style = path.join(MODELS_DIR, ...m.model.split('/'), 'voices', key + '.bin');
    if (!fs.existsSync(msg.style)) {
      fs.mkdirSync(path.dirname(msg.style), { recursive: true });
      await download(`https://huggingface.co/${m.model}/resolve/main/voices/${key}.bin`, msg.style);
    }
  }
  const done = await new Promise((resolve, reject) => {
    const job = { msg, resolve, reject, state: 'speak', progress: 0 };
    signal?.addEventListener('abort', () => {
      const i = queue.indexOf(job);
      if (i >= 0) queue.splice(i, 1); else if (current === job) { stop(); current = null; next(); } else return;
      reject(new Error('Canceled'));
    }, { once: true });
    queue.push(job);
    next();
  });
  // atempo takes 0.5..2 at a time.
  const steps = [];
  while (tempo > 2) { steps.push('atempo=2'); tempo /= 2; }
  while (tempo < 0.5) { steps.push('atempo=0.5'); tempo /= 0.5; }
  if (Math.abs(tempo - 1) > 0.01) steps.push(`atempo=${tempo.toFixed(4)}`);
  await run(FFMPEG, ['-v', 'error', '-y', '-f', 'f32le', '-ar', String(done.rate), '-ac', '1', '-i', raw, ...(steps.length ? ['-af', steps.join(',')] : []), '-c:a', 'pcm_s16le', wav]);
}

// ---------------------------------------------------------------- own voices

/** Save a voice from a recording: quiet ends off, even loudness, the first 15 seconds. */
async function saveVoice({ file, name, from = 0, to = 0, consent }) {
  if (consent !== true) throw fail(400, 'Confirm that this is your voice, or that the person agreed');
  name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) throw fail(400, 'Give the voice a name');
  fs.mkdirSync(DIR, { recursive: true });
  const id = crypto.randomBytes(6).toString('hex'), tmp = path.join(os.tmpdir(), `qve-voice-${id}.wav`);
  try {
    await run(FFMPEG, ['-v', 'error', '-y', ...(from > 0 ? ['-ss', from.toFixed(3)] : []), ...(to > from ? ['-t', Math.min(60, to - from).toFixed(3)] : ['-t', '60']), '-i', file, '-vn',
      '-af', 'silenceremove=start_periods=1:start_threshold=-45dB:stop_periods=-1:stop_duration=0.6:stop_threshold=-45dB,highpass=f=60,loudnorm=I=-20:TP=-2', '-t', '15', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', tmp])
      .catch(() => { throw fail(400, 'This recording could not be read, or it has no sound'); });
    if ((fs.statSync(tmp).size - 44) / 48000 < 5) throw fail(400, 'Not enough speech: at least 5 seconds are needed, 10 to 15 are best');
    fs.copyFileSync(tmp, ownFile(id, '.wav'));
    await writeAtomic(ownFile(id, '.json'), JSON.stringify({ name, made: Date.now(), consent: true }));
    return { id: `own:${id}`, name };
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function registerVoices(app, h) {
  app.get('/api/voices/status', (_req, res) => res.json(voiceStatus()));
  app.post('/api/voices/from-media', express.json({ limit: '64kb' }), h(async (req, res) => {
    const b = req.body ?? {};
    res.json(await saveVoice({ file: mediaPath(String(b.media || '')), name: b.name, from: Math.max(0, Number(b.in) || 0), to: Math.max(0, Number(b.out) || 0), consent: b.consent }));
  }));
  app.post('/api/voices', h(async (req, res) => {
    const raw = path.join(DIRS.cache, `rec-${crypto.randomUUID()}.bin`);
    try {
      await receiveFile(req, DIRS.cache, raw);
      res.json(await saveVoice({ file: raw, name: req.query.name, consent: req.query.consent === '1' }));
    } finally { fs.rmSync(raw, { force: true }); }
  }));
  app.delete('/api/voices/:id', h(async (req, res) => {
    const id = String(req.params.id).replace(/^own:/, '');
    if (!/^[a-f0-9]{12}$/.test(id) || !fs.existsSync(ownFile(id, '.json'))) throw fail(404, 'Unknown voice');
    await trashFile(ownFile(id, '.wav'));
    fs.rmSync(ownFile(id, '.json'), { force: true });
    res.json({ ok: true });
  }));
}
