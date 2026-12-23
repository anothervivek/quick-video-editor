// Screen, camera and microphone recordings (web/src/lib/capture/*).
//
//   GET  /api/capture/permissions        -> { desktop, screen, camera, microphone } ('granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown')
//   GET  /api/capture/sources            -> [{ id, name, kind: 'screen' | 'window', thumb (data URL), icon? }] (desktop app only)
//   POST /api/capture/select   {id}      -> the next getDisplayMedia() call captures this screen / window
//   POST /api/capture/ask      {kind}    -> ask macOS for camera / microphone access: { granted }
//   POST /api/capture/open-settings {pane: screen | camera | microphone} -> opens System Settings › Privacy
//   POST /api/recordings?name=&kind=video|audio&fps=&dur=   body: the recorder's webm/mp4
//                                        -> { id } a conversion job (webm -> mp4 H.264 + AAC, or m4a)
//   GET  /api/recordings/:id             -> { id, status: running | done | error, progress, item?, error? }
//
// The desktop shell (electron/main.mjs) provides the native parts through
// globalThis.__qveNative; in a plain browser the page uses its own pickers.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import express from 'express';
import { DIRS, uniquePath } from './paths.js';
import { FFMPEG, track } from './bin.js';
import { mediaItem } from './sfx.js';
import { hardwareWorks } from './render-export.js';

const native = () => globalThis.__qveNative || null;
const fail = (status, message) => Object.assign(new Error(message), { status });
const jobs = new Map();

/** Turn a recorder file into an editable media file. Resolves with the media item. */
export async function convertRecording(raw, { name = 'Recording', kind = 'video', fps = 30, dur = 0, onProgress } = {}) {
  const clean = path.basename(String(name)).replace(/\.[^.]+$/, '').replace(/[/\\:*?"<>|]+/g, '-').trim() || 'Recording';
  const audioOnly = kind === 'audio';
  const dest = uniquePath(DIRS.media, clean, audioOnly ? '.m4a' : '.mp4');
  const tmp = dest + '.part' + (audioOnly ? '.m4a' : '.mp4');
  const rate = Math.min(60, Math.max(10, Math.round(Number(fps) || 30)));
  let args;
  if (audioOnly) {
    args = ['-i', raw, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmp];
  } else {
    // Screen captures arrive with a variable frame rate (few frames while nothing moves):
    // a constant rate keeps them easy to edit. Even size for 4:2:0.
    const hw = await hardwareWorks('h264_videotoolbox', 1920, 1080).catch(() => false);
    const vcodec = hw
      ? ['-c:v', 'h264_videotoolbox', '-profile:v', 'high', '-b:v', '12M', '-allow_sw', '1']
      : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-profile:v', 'high'];
    args = ['-i', raw, '-map', '0:v:0', '-map', '0:a:0?',
      // Browser recordings can be full range (pc); the hardware encoder only takes TV range.
      '-vf', `fps=${rate},scale=trunc(iw/2)*2:trunc(ih/2)*2:out_range=tv,format=yuv420p`, '-color_range', 'tv', '-fps_mode', 'cfr',
      ...vcodec, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', tmp];
  }
  try {
    await new Promise((resolve, reject) => {
      const proc = track(spawn(FFMPEG, ['-hide_banner', '-v', 'error', '-nostats', '-progress', 'pipe:1', '-y', ...args]));
      let err = '';
      proc.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      proc.stdout.on('data', (d) => {
        const m = String(d).match(/out_time_us=(\d+)/g);
        if (m && dur > 0) onProgress?.(Math.min(0.99, Number(m[m.length - 1].split('=')[1]) / 1e6 / dur));
      });
      proc.on('error', reject);
      proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split('\n').slice(-4).join('\n') || `ffmpeg exited ${code}`))));
    });
    fs.renameSync(tmp, dest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return mediaItem(path.basename(dest));
}

function receive(req, dest) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest);
    req.pipe(out);
    out.on('finish', resolve);
    out.on('error', reject);
    req.on('error', reject);
  });
}

export function registerRecordings(app, h) {
  app.get('/api/capture/permissions', h(async (req, res) => {
    const n = native();
    if (!n) return res.json({ desktop: false, screen: 'unknown', camera: 'unknown', microphone: 'unknown' });
    res.json({ desktop: true, ...(await n.permissions()) });
  }));

  app.get('/api/capture/sources', h(async (req, res) => {
    const n = native();
    if (!n) throw fail(501, 'Picking a screen or window needs the desktop app');
    res.json(await n.captureSources({ thumb: Number(req.query.thumb) || 320 }));
  }));

  app.post('/api/capture/select', express.json(), h(async (req, res) => {
    const n = native();
    if (!n) throw fail(501, 'Picking a screen or window needs the desktop app');
    n.selectSource(req.body?.id ? String(req.body.id) : null);
    res.json({ ok: true });
  }));

  app.post('/api/capture/ask', express.json(), h(async (req, res) => {
    const n = native();
    const kind = req.body?.kind === 'camera' ? 'camera' : 'microphone';
    res.json({ granted: n ? await n.askAccess(kind) : true });
  }));

  app.post('/api/capture/open-settings', express.json(), h(async (req, res) => {
    const n = native();
    if (!n) throw fail(501, 'Open System Settings › Privacy & Security yourself');
    const pane = ['screen', 'camera', 'microphone'].includes(req.body?.pane) ? req.body.pane : 'screen';
    await n.openPrivacy(pane);
    res.json({ ok: true });
  }));

  app.post('/api/recordings', h(async (req, res) => {
    const id = crypto.randomUUID();
    const raw = path.join(DIRS.cache, `rec-${id}.bin`);
    await receive(req, raw);
    if (!fs.statSync(raw).size) { fs.rmSync(raw, { force: true }); throw fail(400, 'The recording is empty'); }
    const job = { id, status: 'running', progress: 0, item: null, error: null };
    jobs.set(id, job);
    convertRecording(raw, {
      name: req.query.name, kind: req.query.kind === 'audio' ? 'audio' : 'video', fps: req.query.fps, dur: Number(req.query.dur) || 0,
      onProgress: (p) => { job.progress = p; },
    }).then((item) => Object.assign(job, { status: 'done', progress: 1, item }))
      .catch((err) => Object.assign(job, { status: 'error', error: err.message }))
      .finally(() => fs.rmSync(raw, { force: true }));
    res.json({ id });
  }));

  app.get('/api/recordings/:id', (req, res) => {
    const job = jobs.get(req.params.id);
    job ? res.json(job) : res.status(404).json({ error: 'No such recording' });
  });
}
