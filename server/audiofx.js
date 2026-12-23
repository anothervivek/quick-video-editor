// Processed sound for the preview: a clip's whole source audio run through the
// same noise reduction and voice filters the export uses (see audio.js), so
// what plays while editing is what the export will sound like.
//
// The copy (.cache/afx/<key>.m4a) has the source's length; time t in it is time
// t in the source, or in the reversed copy for reversed clips (see reverse.js).
// Speed, volume and fades are still applied live by the player.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DIRS } from './paths.js';
import { FFMPEG, track } from './bin.js';
import { probe, mediaPath } from './media.js';
import { reversedPath } from './reverse.js';
import { VOICES, DENOISE } from './audio.js';

const RATE = 48000;
const jobs = new Map(); // key -> { state, progress, error }
const dir = () => path.join(DIRS.cache, 'afx');

function settings(q) {
  const denoise = q.denoise === '1' || q.denoise === 'true' || q.denoise === true;
  const voice = VOICES[q.voice] && q.voice !== 'none' ? q.voice : null;
  const reverse = q.reverse === '1' || q.reverse === 'true' || q.reverse === true;
  return { denoise, voice, reverse };
}

async function keyOf(name, s) {
  const info = await probe(mediaPath(name));
  return { info, key: `${info.key}-${s.reverse ? 'r' : 'f'}${s.denoise ? '-dn' : ''}${s.voice ? '-' + s.voice : ''}` };
}

function ffmpeg(args, onTime) {
  return new Promise((resolve, reject) => {
    const proc = track(spawn(FFMPEG, ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args]));
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    proc.stdout.on('data', (d) => {
      const m = String(d).match(/out_time_us=(\d+)/g);
      if (m && onTime) onTime(Number(m[m.length - 1].split('=')[1]) / 1e6);
    });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim().split('\n').slice(-3).join(' | ') || `ffmpeg exited ${code}`))));
  });
}

async function render(name, s, info, key, job) {
  let file = mediaPath(name);
  if (s.reverse) {
    file = await reversedPath(name);
    if (!file) throw new Error('The reversed copy is not ready yet');
  }
  const af = [`aresample=${RATE}`, 'aformat=sample_fmts=fltp:channel_layouts=stereo'];
  if (s.denoise) af.push(DENOISE);
  if (s.voice) af.push(...VOICES[s.voice].filters);
  // Keep the length exact: voice filters with tails (echo) must not shift the timeline.
  af.push(`atrim=end=${info.duration.toFixed(6)}`);
  fs.mkdirSync(dir(), { recursive: true });
  const out = path.join(dir(), `${key}.m4a`);
  const tmp = out.replace(/\.m4a$/, '.part.m4a');
  await ffmpeg(['-y', '-i', file, '-map', '0:a:0', '-vn', '-af', af.join(','), '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmp],
    (t) => { job.progress = Math.min(0.99, t / Math.max(0.1, info.duration)); });
  fs.renameSync(tmp, out);
}

const publicJob = (j) => ({ state: j.state, progress: j.progress, error: j.error });

/** Where the processed sound stands: none, running (with progress), done (with url) or error. */
export async function audioFxStatus(name, query) {
  const s = settings(query);
  const { info, key } = await keyOf(name, s);
  if (!info.hasAudio) return { state: 'error', progress: 0, error: 'No audio' };
  if (fs.existsSync(path.join(dir(), `${key}.m4a`))) return { state: 'done', progress: 1, url: `/cache/afx/${key}.m4a` };
  const job = jobs.get(key);
  return job ? publicJob(job) : { state: 'none', progress: 0 };
}

/** Start processing (if it isn't running or done already) and return the status. */
export async function startAudioFx(name, query) {
  const status = await audioFxStatus(name, query);
  if (status.state !== 'none') return status;
  const s = settings(query);
  if (!s.denoise && !s.voice) throw Object.assign(new Error('Nothing to apply'), { status: 400 });
  const { info, key } = await keyOf(name, s);
  const job = { state: 'running', progress: 0, error: null };
  jobs.set(key, job);
  render(name, s, info, key, job)
    .then(() => { jobs.delete(key); })
    .catch((err) => {
      console.error(`Audio effects ${name}: ${err.message}`);
      Object.assign(job, { state: 'error', error: err.message });
    });
  return publicJob(job);
}
