// Auto captions: POST /api/captions {media, in, out, language?, task?} starts a job
// (task 'translate' = English captions from speech in any language),
// GET /api/captions/:id polls it:
//   {id, state: 'queued' | 'download' | 'running' | 'done' | 'error', progress 0..1,
//    language, segments: [{t0, t1, text, words: [{t0, t1, text}]}], error}
// Times are seconds in the ORIGINAL media. Results are cached on disk by
// file + range + language, so asking again is instant.
//
// The model runs in a child process (captions-worker.js) that stays warm for a
// couple of minutes after the last job and then exits to give the memory back.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DIRS } from './paths.js';
import { FFMPEG, track } from './bin.js';
import { mediaPath } from './media.js';
import { writeAtomic } from './files.js';
import { touch } from './cache.js';
import { findLoop } from './captions-text.js';
import { WHISPER, ensureModelsDir } from './models.js';

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'captions-worker.js');
const IDLE_MS = 120_000;
const CACHE_DIR = path.join(DIRS.cache, 'captions');
const fail = (status, message) => Object.assign(new Error(message), { status });

const jobs = new Map();
const queue = [];
let worker = null;
let current = null;
let idleTimer = null;
let seq = 0;

function cacheFile(key) {
  return path.join(CACHE_DIR, crypto.createHash('sha1').update(key).digest('hex') + '.json');
}

function publicJob(j) {
  const { _msg, _key, ...rest } = j;
  return rest;
}

function startWorker() {
  if (worker) return worker;
  // In the desktop app process.execPath is Electron: run it as plain Node.
  const proc = worker = track(fork(WORKER, [], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    execArgv: [],
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  }));
  let stderr = '';
  worker.stderr?.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  worker.on('message', onMessage);
  worker.on('exit', (code) => {
    if (worker !== proc) return; // stopped on purpose; a new one may be running already
    worker = null;
    if (current) {
      const msg = stderr.trim().split('\n').filter((l) => !/warn/i.test(l)).pop();
      finish(current, { state: 'error', error: `Speech recognition stopped (${msg || 'exit ' + code})` });
    }
  });
  return worker;
}

function stopWorker() {
  const w = worker;
  worker = null;
  w?.kill();
}

function onMessage(m) {
  const job = m?.id ? jobs.get(m.id) : null;
  if (!job || job !== current) return; // canceled meanwhile
  if (m.type === 'progress') {
    job.state = m.phase === 'download' ? 'download' : 'running';
    job.progress = Math.max(0, Math.min(1, m.progress || 0));
    if (m.phase === 'download') job.download = { loaded: m.loaded, total: m.total };
  } else if (m.type === 'done') {
    const result = { language: m.language, task: m.task || 'transcribe', segments: m.segments };
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      writeAtomic(cacheFile(job._key), JSON.stringify(result)).catch(() => {});
    } catch { /* cache is optional */ }
    finish(job, { state: 'done', progress: 1, ...result, ms: m.ms });
  } else if (m.type === 'error') {
    finish(job, { state: 'error', error: m.error });
  }
}

function finish(job, patch) {
  Object.assign(job, patch);
  delete job.download;
  if (current === job) current = null;
  next();
}

function next() {
  if (current) return;
  const job = queue.shift();
  if (!job) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (!current) stopWorker(); }, IDLE_MS);
    return;
  }
  clearTimeout(idleTimer);
  current = job;
  job.state = 'running';
  startWorker().send(job._msg);
}

export function startCaptions(body = {}) {
  const name = String(body.media || '');
  const file = mediaPath(name);
  const t0 = Math.max(0, Number(body.in) || 0);
  const t1 = Math.max(0, Number(body.out) || 0);
  if (t1 && t1 <= t0) throw fail(400, 'out must be after in');
  const language = String(body.language || 'auto').toLowerCase();
  if (!/^[a-z]{2,3}$|^auto$/.test(language)) throw fail(400, 'Unknown language');
  const task = body.task === 'translate' ? 'translate' : 'transcribe';
  const stat = fs.statSync(file);
  const key = [WHISPER.id, ...(task === 'translate' ? [] : ['snap1']), name, stat.size, Math.round(stat.mtimeMs), t0.toFixed(3), t1.toFixed(3), language, ...(task === 'translate' ? ['translate'] : [])].join('|');

  // Same request still running? Share it.
  for (const j of jobs.values()) if (j._key === key && (j.state === 'queued' || j.state === 'running' || j.state === 'download')) return publicJob(j);

  const id = `cap${Date.now().toString(36)}${(seq++).toString(36)}`;
  try {
    const cached = JSON.parse(fs.readFileSync(cacheFile(key), 'utf8'));
    // Made before loops were caught: do it again.
    if (findLoop(cached.segments.flatMap((s) => s.words))) throw new Error('looped');
    touch(cacheFile(key));
    const job = { id, media: name, in: t0, out: t1, state: 'done', progress: 1, cached: true, ...cached, _key: key };
    jobs.set(id, job);
    return publicJob(job);
  } catch { /* not cached */ }
  // Only asking whether a transcript is on disk (the transcript panel opening): don't start one.
  if (body.cachedOnly) return { id: null, media: name, state: 'none', progress: 0, segments: [] };

  ensureModelsDir();
  const job = {
    id, media: name, in: t0, out: t1, state: 'queued', progress: 0, language: null, segments: [], error: null,
    _key: key,
    _msg: { type: 'run', id, file, in: t0, out: t1, language, task, ffmpeg: FFMPEG, cacheDir: path.join(DIRS.cache, 'models'), model: WHISPER.id, dtype: WHISPER.dtype, approxBytes: WHISPER.approxBytes },
  };
  jobs.set(id, job);
  queue.push(job);
  next();
  return publicJob(job);
}

export function captionsStatus(id) {
  const job = jobs.get(id);
  if (!job) throw fail(404, 'No such captions job');
  return publicJob(job);
}

export function cancelCaptions(id) {
  const job = jobs.get(id);
  if (!job) throw fail(404, 'No such captions job');
  const i = queue.indexOf(job);
  if (i >= 0) { queue.splice(i, 1); job.state = 'error'; job.error = 'Canceled'; }
  else if (current === job) { job.state = 'error'; job.error = 'Canceled'; current = null; stopWorker(); next(); }
  return publicJob(job);
}
