// GET /api/frames: decoded source frames for the exporter's renderer.
//
// Raw RGBA, exactly w*h*4 bytes per frame, top row first, no header. Frame i is
// source time `from + i/fps`: the source frame nearest to that moment (so float
// jitter in `from` never shifts the result by a frame). Colors are converted with the clip's own matrix
// and range into full-range RGB, the same conversion the preview proxies use,
// so the export sees what the preview shows. Rotation metadata is applied by
// ffmpeg (autorotate), so w/h should follow the probed (displayed) size.
// A stream shorter than asked for just ends early.
//
// With yuv=1 the server may answer with the clip's own planar YUV instead (the
// client converts it on the GPU: less than half the bytes and no CPU colour
// conversion). X-Pixel-Format says what came (yuv420p, yuv420p10le, yuv444p or
// rgba) and X-Color its matrix and range ("bt709 tv").

import { spawn } from 'node:child_process';
import { FFMPEG, track } from './bin.js';
import { probe, mediaPath, inputColor } from './media.js';
import { stabilizedPath } from './stabilize.js';
import { reversedPath } from './reverse.js';
import { smoothedPath } from './smooth.js';

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const f6 = (v) => num(v).toFixed(6);
const fail = (status, message) => Object.assign(new Error(message), { status });

const FULL_420 = /^(yuv|yuvj)420p$|^nv12$/;
const TEN_420 = /^yuv420p10(le)?$|^p010(le)?$/;
const PLANAR_8 = /^yuvj?4(20|22|44|40|11)p$|^nv12$/;

/** The planar format a clip can be sent in without losing anything, or null (RGBA). */
function planarFormat(info, w, h) {
  if (info.kind !== 'video' || w % 2 || h % 2) return null;
  if (w === info.width && h === info.height) {
    if (FULL_420.test(info.pixFmt)) return 'yuv420p';
    if (TEN_420.test(info.pixFmt)) return 'yuv420p10le';
  }
  // Resized (or 4:2:2): color at full resolution, as the RGBA conversion has it.
  return PLANAR_8.test(info.pixFmt) ? 'yuv444p' : null;
}

export async function streamFrames(req, res) {
  const q = req.query;
  const name = String(q.media || '');
  const fps = num(q.fps, 30);
  const w = Math.round(num(q.w));
  const h = Math.round(num(q.h));
  let from = Math.max(0, num(q.from));
  const dur = num(q.dur);
  if (!(fps > 0 && fps <= 240)) throw fail(400, 'fps must be between 0 and 240');
  if (!(w >= 1 && h >= 1 && w <= 8192 && h <= 8192)) throw fail(400, 'w and h must be between 1 and 8192');
  if (!(dur > 0)) throw fail(400, 'dur must be positive');

  let file = mediaPath(name);
  const reverse = q.reverse === '1' || q.reverse === 'true';
  if (q.smooth) {
    // Smooth slow motion copy (smooth.js): `smooth` = mode:mult:from:to; its time 0 is source time `offset`.
    const [mode, mult, sFrom, sTo] = String(q.smooth).split(':');
    const got = await smoothedPath(name, { mode, mult, from: sFrom, to: sTo, stab: q.stab });
    if (!got) throw fail(409, `${name} has no smooth slow motion copy yet`);
    file = got.file;
    from = Math.max(0, from - got.offset);
  } else if (reverse) {
    file = await reversedPath(name);
    if (!file) throw fail(409, `${name} has no reversed copy yet`);
  } else if (q.stab && q.stab !== 'off') {
    file = await stabilizedPath(name, String(q.stab));
    if (!file) throw fail(409, `${name} is not stabilized (${q.stab}) yet`);
  }
  const info = await probe(file);
  if (info.kind === 'audio') throw fail(400, 'Audio files have no frames');

  const frames = info.kind === 'image' ? 1 : Math.max(1, Math.ceil(dur * fps - 1e-6));
  const planar = q.yuv === '1' ? planarFormat(info, w, h) : null;
  const { matrix, range } = inputColor(info);
  const frameBytes = planar === 'yuv420p' ? (w * h * 3) / 2 : planar ? w * h * 3 : w * h * 4;
  let input, vf;
  if (info.kind === 'image') {
    input = ['-i', file];
    vf = `scale=${w}:${h}:flags=bicubic+accurate_rnd+full_chroma_int,format=rgba`;
  } else {
    // Seek a little early so a source frame sitting just before `from` is not
    // dropped, then shift time so `from` is 0: the fps filter's grid starts there
    // and each tick takes the nearest source frame.
    const seek = Math.max(0, from - 2 / fps);
    input = ['-ss', f6(seek), '-t', f6(dur + (from - seek) + 2 / fps), '-i', file];
    vf = `setpts=PTS-${f6(from - seek)}/TB,fps=${fps}:start_time=0,`;
    // yuvj* is the same layout with a full range tag: listing it keeps ffmpeg from converting the range.
    if (planar === 'yuv420p') vf += 'format=yuv420p|yuvj420p';
    else if (planar === 'yuv420p10le') vf += 'format=yuv420p10le';
    else if (planar) vf += `scale=${w}:${h}:in_range=${range}:out_range=${range}:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv444p`;
    else vf += `scale=${w}:${h}:in_color_matrix=${matrix}:in_range=${range}:out_range=pc:flags=bicubic+accurate_rnd+full_chroma_int,format=rgba`;
  }
  const args = [
    '-hide_banner', '-v', 'error', '-nostdin', ...input,
    '-map', '0:v:0', '-an', '-sn', '-dn', '-vf', vf,
    '-frames:v', String(frames), '-f', 'rawvideo', 'pipe:1',
  ];

  if (res.destroyed) return; // canceled while the file was being looked up
  const proc = track(spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] }));
  let stderr = '';
  let started = false;
  let exited = false;
  proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  res.on('close', () => { if (!exited) proc.kill('SIGKILL'); });

  // The pipe delivers 64 KB pieces; sending them in batches of about a frame
  // (at least 1 MB) cuts the HTTP overhead per write. While the client is
  // behind, ffmpeg is paused (backpressure).
  const batchBytes = Math.max(1 << 20, frameBytes);
  let batch = [];
  let batchSize = 0;
  const head = {
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'no-store',
    'X-Frame-Bytes': String(frameBytes),
    'X-Frame-Count': String(frames),
    'X-Pixel-Format': planar ?? 'rgba',
    'X-Color': `${matrix} ${range}`,
  };
  const flush = () => {
    if (!batchSize) return;
    const data = batch.length === 1 ? batch[0] : Buffer.concat(batch, batchSize);
    batch = [];
    batchSize = 0;
    if (!started) {
      started = true;
      res.writeHead(200, head);
    }
    // Two batches may wait for the socket, so ffmpeg keeps decoding while one is sent.
    res.write(data, () => { if (res.writableLength <= batchBytes) proc.stdout.resume(); });
    if (res.writableLength > 2 * batchBytes) proc.stdout.pause();
  };
  proc.stdout.on('data', (chunk) => {
    batch.push(chunk);
    batchSize += chunk.length;
    if (batchSize >= batchBytes) flush();
  });

  await new Promise((resolve) => {
    proc.on('error', (err) => { stderr += err.message; });
    proc.on('close', (code, signal) => {
      exited = true;
      if (res.destroyed || res.writableEnded) return resolve();
      if (code === 0) {
        flush();
        if (!started) res.writeHead(200, head);
        res.end();
      } else if (!started) {
        res.status(500).json({ error: stderr.trim().split('\n').slice(-3).join(' | ') || `ffmpeg exited ${code ?? signal}` });
      } else {
        res.destroy(); // cut mid-stream: the client sees a failed request, not a short clip
      }
      resolve();
    });
  });
}
