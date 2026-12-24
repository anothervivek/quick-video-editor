// Frame-input export ("export what you see"). The browser renders every output
// frame with the preview's compositor and POSTs the raw pixels; ffmpeg encodes
// them and mixes the audio (audio.js). Pixels are RGBA, or for 8-bit 4:2:0
// outputs (h264, hevc, webm without alpha) NV12 the browser already converted to
// BT.709 limited range on the GPU (canvas.pix = 'nv12'): nothing left to convert.
//
//   POST /api/render-export             {canvas:{w,h,fps,pix?}, duration, audio, output} -> job
//   POST /api/render-export/:id/frames  body: N whole frames (job.frame.bytes each, top row first)
//   POST /api/render-export/:id/finish  closes the video input; the job is 'done' when ffmpeg exits
//   GET  /api/export/:id, POST /api/export/:id/cancel (jobs.js)
//
// Audio-only outputs (mp3, wav) take no frames and start encoding right away.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DIRS, uniquePath } from './paths.js';
import { FFMPEG, track } from './bin.js';
import { addJob, findJob, publicJob } from './jobs.js';
import { buildAudio } from './audio.js';
import { videoCodecArgs } from './export.js';

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const f4 = (v) => num(v).toFixed(4);
const fail = (status, message) => Object.assign(new Error(message), { status });

const FORMATS = {
  h264: { ext: '.mp4', video: true },
  hevc: { ext: '.mp4', video: true },
  prores: { ext: '.mov', video: true },
  // With an alpha channel (a transparent canvas stays transparent).
  prores4444: { ext: '.mov', video: true, alpha: true },
  webm: { ext: '.webm', video: true, alpha: true },
  // A folder of numbered PNG frames (+ audio.wav).
  png: { ext: '', video: true, alpha: true, sequence: true },
  gif: { ext: '.gif', video: true },
  mp3: { ext: '.mp3', video: false },
  wav: { ext: '.wav', video: false },
};
/** Outputs that are 4:2:0 8-bit anyway, so their frames can arrive as NV12. */
const NV12_OK = new Set(['h264', 'hevc', 'webm']);
const HELD_BYTES = 8 << 20; // received but not yet taken by ffmpeg
const IDLE_MS = 10 * 60 * 1000; // a job that gets no frames for this long is dropped
const BT709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
const TO_YUV = 'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int';
// Tag the frames too: ProRes (prores_ks) only writes color tags it finds on the frames.
const TAG_709 = 'setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv';

// ---------- Hardware encoder check ----------

const hwChecks = new Map(); // `${encoder} ${w}x${h}` -> Promise<boolean>

/** Whether VideoToolbox can encode this size (2 test frames to null). Cached. */
export function hardwareWorks(encoder, w, h) {
  const key = `${encoder} ${w}x${h}`;
  if (!hwChecks.has(key)) {
    hwChecks.set(key, new Promise((resolve) => {
      const proc = spawn(FFMPEG, [
        '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=s=${w}x${h}:r=30`, '-frames:v', '2',
        '-pix_fmt', 'yuv420p', '-c:v', encoder, '-b:v', '4M', '-allow_sw', '1', '-f', 'null', '-',
      ], { stdio: 'ignore' });
      proc.on('error', () => resolve(false));
      proc.on('close', (code) => resolve(code === 0));
    }));
  }
  return hwChecks.get(key);
}

/** Check the common size once at startup so the first export doesn't wait for it. */
export function warmEncoders() {
  for (const enc of ['h264_videotoolbox', 'hevc_videotoolbox']) hardwareWorks(enc, 1920, 1080)
    .then((ok) => { if (!ok) console.warn(`${enc} is not available; exports will use the software encoder`); });
}

// ---------- Jobs ----------

// The app quitting mid-export kills ffmpeg (bin.js); don't leave its half-written file behind.
const unfinished = new Set();
process.on('exit', () => {
  for (const job of unfinished) {
    try {
      job.proc?.kill('SIGKILL');
      fs.rmSync(job.outPath, { force: true, recursive: true });
      if (job._tmp) fs.rmSync(job._tmp, { force: true, recursive: true });
    } catch { /* quitting anyway */ }
  }
});

/** Run one ffmpeg pass for the job; resolves on exit 0, rejects with its last error lines. */
function runPass(job, args, { stdin = false, onTime } = {}) {
  const proc = track(spawn(FFMPEG, ['-hide_banner', '-v', 'error', '-nostats', '-progress', 'pipe:1', '-y', ...args], {
    stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  }));
  job.proc = proc;
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-8000); });
  proc.stdout.on('data', (d) => {
    const m = String(d).match(/out_time_us=(\d+)/g);
    if (m && onTime) onTime(Number(m[m.length - 1].split('=')[1]) / 1e6);
  });
  if (stdin) {
    job._stdin = proc.stdin;
    proc.stdin.on('error', () => { /* EPIPE when ffmpeg stops early; reported through the exit code */ });
  }
  return new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', (code, signal) => {
      job.proc = null;
      if (code === 0) resolve();
      else reject(new Error(stderr.trim().split('\n').slice(-6).join('\n') || `ffmpeg exited ${code ?? signal}`));
    });
  });
}

export async function startRenderExport(body) {
  const output = body?.output || {};
  const format = FORMATS[output.format] ? output.format : 'h264';
  const spec = FORMATS[format];
  const W = Math.round(num(body?.canvas?.w, 1920));
  const H = Math.round(num(body?.canvas?.h, 1080));
  const fps = Math.min(120, Math.max(1, num(body?.canvas?.fps, 30)));
  const duration = Math.max(0.05, num(body?.duration));
  if (spec.video && !(W >= 2 && H >= 2 && W <= 8192 && H <= 8192)) throw fail(400, 'Canvas size must be between 2 and 8192');

  const outPath = uniquePath(DIRS.exports, (output.name || 'Edit') + (spec.sequence ? ' frames' : ''), spec.ext);
  if (spec.sequence) fs.mkdirSync(outPath, { recursive: true });
  // Keep the alpha channel when the edit has a transparent canvas (else the frames are opaque).
  const alpha = !!spec.alpha && !!output.alpha;
  const nv12 = body?.canvas?.pix === 'nv12' && NV12_OK.has(format) && !alpha && W % 2 === 0 && H % 2 === 0;
  const frameBytes = !spec.video ? 0 : nv12 ? (W * H * 3) / 2 : W * H * 4;
  const expectedFrames = spec.video ? Math.max(1, Math.round(duration * fps)) : 0;
  const withAudio = format !== 'gif' && (!spec.video || !output.mute);
  const audio = withAudio
    ? await buildAudio(body?.audio, { duration, firstInput: spec.video ? 1 : 0, fill: !spec.video })
    : { inputs: [], filters: [], label: null };
  const software = spec.video && (format === 'h264' || format === 'hevc')
    && !(await hardwareWorks(format === 'hevc' ? 'hevc_videotoolbox' : 'h264_videotoolbox', W - (W % 2), H - (H % 2)));

  const job = addJob({
    id: crypto.randomUUID(), kind: 'render', format, status: 'running', phase: spec.video ? 'frames' : 'encoding',
    progress: 0, outPath, fileName: path.basename(outPath), error: null, startedAt: Date.now(),
    frame: spec.video ? { w: W, h: H, fps, bytes: frameBytes, pix: nv12 ? 'nv12' : 'rgba' } : null,
    expectedFrames, framesWritten: 0, encoder: spec.video ? (software ? 'software' : format === 'h264' || format === 'hevc' ? 'videotoolbox' : format) : null,
    proc: null, _stdin: null, _chain: Promise.resolve(), _bytes: 0, _timer: null, _tmp: null, _settled: null,
  });
  unfinished.add(job);

  const stopTimer = () => { clearTimeout(job._timer); job._timer = null; };
  job._touch = () => {
    stopTimer();
    if (job._stdin) job._timer = setTimeout(() => abort(job, 'No frames arrived for 10 minutes; the export was stopped.'), IDLE_MS);
  };
  job._cancel = () => {
    stopTimer();
    const proc = job.proc;
    job._stdin?.destroy();
    if (proc) {
      proc.kill('SIGTERM');
      setTimeout(() => { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); }, 2000).unref();
    }
  };

  // Frames ffmpeg may hold while the encoder is behind: about 128 MB, not a fixed count (64 frames of 4K is 2 GB).
  const queued = Math.max(2, Math.min(64, Math.floor((128 << 20) / Math.max(1, frameBytes))));
  const videoIn = ['-f', 'rawvideo', '-pix_fmt', nv12 ? 'nv12' : 'rgba', '-s', `${W}x${H}`, '-framerate', String(fps), '-thread_queue_size', String(queued), '-i', 'pipe:0'];
  const even = 'crop=trunc(iw/2)*2:trunc(ih/2)*2';
  const audioMap = (codec) => (audio.label ? ['-map', audio.label, ...codec] : ['-an']);

  let passes;
  if (format === 'gif') {
    // Pass 1 (live, from the frames): scale + resample, keep a lossless copy and build the palette.
    // Pass 2: map the copy onto the palette. No frames are held in memory.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-gif-'));
    job._tmp = tmp;
    const copy = path.join(tmp, 'frames.mkv');
    const palette = path.join(tmp, 'palette.png');
    const gfps = Math.min(30, fps);
    passes = [
      {
        stdin: true,
        args: [...videoIn,
          '-filter_complex', `[0:v]fps=${gfps},scale='min(720,iw)':-2:flags=lanczos,format=bgr0,split[g1][g2];[g1]palettegen=stats_mode=diff[pal]`,
          '-map', '[g2]', '-c:v', 'ffv1', '-t', f4(duration), copy,
          '-map', '[pal]', '-frames:v', '1', '-update', '1', palette],
      },
      {
        args: ['-i', copy, '-i', palette,
          '-filter_complex', '[0:v][1:v]paletteuse=dither=sierra2_4a:diff_mode=rectangle',
          '-loop', '0', '-t', f4(duration), outPath],
        phase: 'encoding',
      },
    ];
  } else if (format === 'png') {
    const frames = path.join(outPath, 'frame_%05d.png');
    passes = [{
      stdin: true,
      args: [...videoIn, ...audio.inputs.flat(),
        ...(audio.filters.length ? ['-filter_complex', audio.filters.join(';')] : []),
        '-map', '0:v', '-vf', alpha ? 'format=rgba' : 'format=rgb24', '-c:v', 'png', '-start_number', '0', '-t', f4(duration), frames,
        ...(audio.label ? ['-map', audio.label, '-c:a', 'pcm_s16le', '-t', f4(duration), path.join(outPath, 'audio.wav')] : [])],
    }];
  } else if (format === 'prores4444' || format === 'webm') {
    const prores = format === 'prores4444';
    const toYuv = nv12 ? 'format=yuv420p' : alpha ? `${TO_YUV},format=${prores ? 'yuva444p10le' : 'yuva420p'}` : `${TO_YUV},format=${prores ? 'yuv444p10le' : 'yuv420p'}`;
    const vCodec = prores
      ? ['-c:v', 'prores_ks', '-profile:v', '4', '-vendor', 'apl0', ...(alpha ? ['-alpha_bits', '16'] : []), '-qscale:v', output.quality === 'high' ? '6' : '11']
      : ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', output.quality === 'high' ? '24' : '32', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4', ...(alpha ? ['-auto-alt-ref', '0'] : [])];
    const aCodec = prores ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'libopus', '-b:a', '192k'];
    passes = [{
      stdin: true,
      args: [...videoIn, ...audio.inputs.flat(),
        '-filter_complex', [`[0:v]${even},${toYuv},${TAG_709}[vout]`, ...audio.filters].join(';'),
        '-map', '[vout]', ...audioMap(aCodec), ...vCodec,
        '-t', f4(duration), ...BT709, ...(prores ? [] : ['-metadata:s:v:0', `alpha_mode=${alpha ? 1 : 0}`]), outPath],
    }];
  } else if (spec.video) {
    // NV12 frames go to the encoder untouched (hardware encoders take NV12 as is).
    const toYuv = nv12 ? 'format=nv12|yuv420p' : `${even},${TO_YUV},format=${format === 'prores' ? 'yuv422p10le' : 'yuv420p'}`;
    const aCodec = format === 'prores' ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', output.quality === 'high' ? '320k' : '256k'];
    passes = [{
      stdin: true,
      args: [...videoIn, ...audio.inputs.flat(),
        '-filter_complex', [`[0:v]${toYuv},${TAG_709}[vout]`, ...audio.filters].join(';'),
        '-map', '[vout]', ...audioMap(aCodec),
        ...videoCodecArgs(format, output.quality, W - (W % 2), H - (H % 2), fps, software, output.bitrate),
        '-t', f4(duration), ...BT709,
        ...(format === 'prores' ? [] : ['-movflags', '+faststart']), outPath],
    }];
  } else {
    const aCodec = format === 'mp3'
      ? ['-c:a', 'libmp3lame', '-b:a', output.quality === 'high' || output.bitrate === 'high' ? '320k' : output.bitrate === 'low' ? '128k' : '192k']
      : ['-c:a', 'pcm_s16le'];
    passes = [{
      args: [...audio.inputs.flat(), '-filter_complex', audio.filters.join(';'), ...audioMap(aCodec), '-t', f4(duration), outPath],
      onTime: (t) => { job.progress = Math.min(0.99, t / duration); },
    }];
  }

  job._settled = (async () => {
    try {
      for (const pass of passes) {
        if (job.status !== 'running') break;
        if (pass.phase) job.phase = pass.phase;
        const done = runPass(job, pass.args, pass);
        if (pass.stdin) job._touch();
        await done;
        job._stdin = null;
        stopTimer();
      }
      if (job.status === 'running') Object.assign(job, { status: 'done', phase: 'done', progress: 1 });
    } catch (err) {
      if (job.status === 'running') Object.assign(job, { status: 'error', error: job.error || err.message });
    } finally {
      stopTimer();
      job._stdin = null;
      if (job.status !== 'done') fs.rmSync(outPath, { force: true, recursive: !!spec.sequence }); // a PNG sequence is a folder we made
      if (job._tmp) fs.rmSync(job._tmp, { recursive: true, force: true });
      unfinished.delete(job);
      if (job.status === 'error') console.error(`Render export ${job.fileName}: ${job.error}`);
    }
  })();

  return publicJob(job);
}

function abort(job, message) {
  if (job.status !== 'running') return;
  Object.assign(job, { status: 'error', error: message });
  job._cancel();
}

function renderJob(id) {
  const job = findJob(id);
  if (!job || job.kind !== 'render') throw fail(404, 'No such export');
  return job;
}

function notRunning(job) {
  if (job.status === 'error') return fail(409, `The export failed: ${job.error}`);
  return fail(409, job.status === 'running' ? 'The encoder stopped' : `The export is ${job.status}`);
}

/** Copy one request body (whole frames) into ffmpeg; resolves once it is handed to the pipe. */
function pump(job, req) {
  return new Promise((resolve, reject) => {
    const stdin = job._stdin;
    if (job.status !== 'running' || !stdin || stdin.destroyed) { req.resume(); return reject(notRunning(job)); }
    let bytes = 0;
    let settled = false;
    let writing = 0;
    let ended = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      stdin.off('close', onClose);
      err ? reject(err) : resolve(bytes);
    };
    const onClose = () => { req.resume(); finish(notRunning(job)); };
    stdin.on('close', onClose);
    req.on('data', (chunk) => {
      bytes += chunk.length;
      writing++;
      // A few MB may wait for the pipe, so receiving and writing overlap; past that the browser is held back.
      stdin.write(chunk, (err) => {
        if (err) return; // the pipe closed: onClose reports it
        writing--;
        if (stdin.writableLength < HELD_BYTES / 2) req.resume();
        if (ended && !writing) finish();
      });
      if (stdin.writableLength > HELD_BYTES) req.pause();
    });
    req.on('end', () => { ended = true; if (!writing) finish(); });
    const interrupted = () => {
      if (settled) return;
      // What arrived is already in ffmpeg. A partial frame would shift every
      // frame after it, so then the export can't continue.
      job._bytes += bytes;
      bytes = 0;
      job.framesWritten = Math.floor(job._bytes / job.frame.bytes);
      if (job._bytes % job.frame.bytes) abort(job, 'A frame upload was interrupted.');
      finish(fail(400, 'Upload interrupted'));
    };
    req.on('error', interrupted);
    req.on('close', () => { if (!req.complete) interrupted(); });
  });
}

export async function postFrames(id, req) {
  const job = renderJob(id);
  if (!job.frame) throw fail(400, 'This export takes no frames');
  if (job.status !== 'running') throw notRunning(job);
  if (job.phase !== 'frames') throw fail(409, 'The export is already finished');
  const length = Number(req.headers['content-length']);
  if (Number.isFinite(length) && length % job.frame.bytes) {
    throw fail(400, `The body must hold whole frames of ${job.frame.bytes} bytes (got ${length})`);
  }
  // Uploads are written one after another, in the order they arrive.
  const turn = job._chain.then(() => pump(job, req));
  job._chain = turn.catch(() => {});
  const bytes = await turn.catch(async (err) => {
    // The encoder's pipe closes a moment before ffmpeg has said why: wait for its reason.
    if (!job._stdin || job._stdin.destroyed) await Promise.race([job._settled, new Promise((r) => setTimeout(r, 3000).unref())]);
    throw job.status === 'running' ? err : notRunning(job);
  });
  job._bytes += bytes;
  if (job._bytes % job.frame.bytes) abort(job, 'Frames must be whole: the stream is out of step.');
  job.framesWritten = Math.floor(job._bytes / job.frame.bytes);
  job.progress = Math.min(0.99, job.framesWritten / job.expectedFrames);
  job._touch();
  return publicJob(job);
}

export async function finishRender(id) {
  const job = renderJob(id);
  await job._chain;
  if (job.status === 'running' && job.phase === 'frames') {
    job.phase = 'encoding';
    job._stdin?.end();
  }
  return publicJob(job);
}
