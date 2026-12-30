import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DIRS, uniquePath } from './paths.js';
import { probe, mediaPath, inputColor } from './media.js';
import { hardwareArgs, hasEncoder, pickEncoder } from './encoders.js';
import { graphPath } from '../shared/audiofx.js';
import { vignetteAt } from '../shared/vignette.js';
import { FFMPEG, spawnTool } from './bin.js';
import { stabilizedPath } from './stabilize.js';
import { addJob, publicJob } from './jobs.js';
import { buildAudio } from './audio.js';

export { getJob, cancelJob } from './jobs.js';

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const f4 = (v) => num(v).toFixed(4);
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/** 16-bit PPM of the vignette multiplier, rendered with the shared formula. */
function writeVignetteMask(file, w, h, amount, size) {
  const header = Buffer.from(`P6\n${w} ${h}\n65535\n`, 'ascii');
  const body = Buffer.alloc(w * h * 6);
  let o = 0;
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      const m = Math.round(Math.min(1, Math.max(0, vignetteAt((x + 0.5) / w, v, amount, size))) * 65535);
      body.writeUInt16BE(m, o); body.writeUInt16BE(m, o + 2); body.writeUInt16BE(m, o + 4);
      o += 6;
    }
  }
  fs.writeFileSync(file, Buffer.concat([header, body]));
}

const BITRATE = { low: 0.5, recommended: 1, high: 1.6 };

/**
 * Encoder arguments. `encoder` is a hardware encoder (encoders.js), or null for
 * libx264 / libx265; `bitrate` ('low' | 'recommended' | 'high') scales the target rate.
 */
export function videoCodecArgs(format, quality, w, h, fps, encoder, bitrate = 'recommended') {
  if (format === 'prores') {
    return ['-c:v', 'prores_ks', '-profile:v', quality === 'high' ? '3' : '2', '-vendor', 'apl0'];
  }
  const scale = BITRATE[bitrate] || 1;
  // About half the size of H.264 for the same picture.
  if (format === 'av1') {
    const crf = (quality === 'high' ? 26 : 32) + (scale < 1 ? 6 : scale > 1 ? -4 : 0), g = ['-g', String(Math.round(fps * 5))];
    if (hasEncoder('libsvtav1')) return ['-c:v', 'libsvtav1', '-preset', '10', '-crf', String(crf), ...g];
    return ['-c:v', 'libaom-av1', '-usage', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-tiles', '2x2', '-crf', String(crf + 4), '-b:v', '0', ...g];
  }
  if (!encoder) {
    const crf = (quality === 'high' ? 16 : 20) + (scale < 1 ? 4 : scale > 1 ? -2 : 0);
    return format === 'hevc'
      ? ['-c:v', 'libx265', '-preset', 'medium', '-crf', String(crf + 4), '-tag:v', 'hvc1']
      : ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-profile:v', 'high'];
  }
  const bpp = (quality === 'high' ? 0.2 : 0.1) * (format === 'hevc' ? 0.6 : 1) * scale;
  const rate = Math.max(2e6, Math.round(w * h * Math.min(fps, 60) * bpp));
  return hardwareArgs(encoder, rate, { peak: true });
}

/**
 * Timeline export. The browser sends the composition already laid out in
 * output pixels (layers bottom -> top, each with its box), so this file only
 * translates it into one ffmpeg filter graph:
 *
 *   color background
 *     -> overlay each layer (scaled, sharpened + graded, flipped, rotated, faded)
 *     -> vignette mask -> grain -> output colorspace
 *
 * Text layers arrive as full-frame PNGs rendered by the same code as the preview.
 */
export async function startExport(body) {
  const { canvas, output, finish = {} } = body;
  const W = even(num(canvas?.w, 1920));
  const H = even(num(canvas?.h, 1080));
  const fps = Math.min(120, Math.max(1, num(canvas?.fps, 30)));
  const duration = Math.max(0.05, num(body.duration));
  const layers = Array.isArray(body.layers) ? body.layers : [];
  const audioClips = Array.isArray(body.audio) ? body.audio : [];
  if (!layers.length && !audioClips.length) throw Object.assign(new Error('The timeline is empty'), { status: 400 });

  const format = ['h264', 'hevc', 'prores'].includes(output?.format) ? output.format : 'h264';
  const ext = format === 'prores' ? '.mov' : '.mp4';
  const pixFmt = format === 'prores' ? 'yuv422p10le' : 'yuv420p';
  const outPath = uniquePath(DIRS.exports, output?.name || 'Edit', ext);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-'));
  const cubePath = path.join(tmp, 'grade.cube');
  fs.writeFileSync(cubePath, String(body.cube || ''));
  const unsharp = num(finish.unsharp);
  const vignette = num(finish.vignette);
  const noise = num(finish.noise);

  const inputs = [];
  const graph = [];
  const bg = /^#?[0-9a-f]{6}$/i.test(canvas?.background || '') ? canvas.background.replace('#', '') : '000000';
  graph.push(`color=c=0x${bg}:s=${W}x${H}:r=${fps}:d=${f4(duration)},format=gbrp[c0]`);
  let last = 'c0';

  try {
    for (const [n, layer] of layers.entries()) {
      const start = Math.max(0, num(layer.start));
      const dur = Math.max(0.01, num(layer.dur));
      const fadeIn = Math.min(dur, Math.max(0, num(layer.fadeIn)));
      const fadeOut = Math.min(dur, Math.max(0, num(layer.fadeOut)));
      const idx = inputs.length;
      const f = ['setpts=PTS-STARTPTS'];
      let x = '0', y = '0';

      if (layer.kind === 'text') {
        const png = path.join(tmp, `text${n}.png`);
        fs.writeFileSync(png, Buffer.from(String(layer.png || '').replace(/^data:image\/png;base64,/, ''), 'base64'));
        inputs.push(['-loop', '1', '-framerate', String(fps), '-t', f4(dur), '-i', png]);
        f.push('format=gbrap');
      } else {
        let file = mediaPath(layer.media);
        if (layer.stabilize && layer.stabilize !== 'off') {
          file = await stabilizedPath(layer.media, layer.stabilize);
          if (!file) throw Object.assign(new Error(`${layer.media} is still being stabilized. Export when it's done.`), { status: 409 });
        }
        const info = await probe(file);
        const image = info.kind === 'image';
        inputs.push(image
          ? ['-loop', '1', '-framerate', String(fps), '-t', f4(dur), '-i', file]
          : ['-ss', f4(Math.max(0, num(layer.in))), '-t', f4(dur), '-i', file]);
        const box = layer.box || {};
        const bw = even(num(box.w, W)), bh = even(num(box.h, H));
        const graded = layer.graded !== false;
        f.push(`scale=${bw}:${bh}:flags=lanczos`);
        if (image) {
          f.push('format=gbrap16le');
        } else {
          if (graded && unsharp > 0) f.push(`unsharp=5:5:${unsharp.toFixed(3)}:5:5:0`);
          const { matrix, range } = inputColor(info);
          f.push(`scale=in_color_matrix=${matrix}:in_range=${range}:flags=accurate_rnd+full_chroma_int`, 'format=gbrp16le');
        }
        if (graded) f.push(`lut3d=file=${graphPath(cubePath)}:interp=trilinear`);
        f.push('format=gbrap');
        if (layer.flipH) f.push('hflip');
        if (layer.flipV) f.push('vflip');
        const rad = (num(box.rot) * Math.PI) / 180;
        if (Math.abs(rad) > 1e-4) f.push(`rotate=${rad.toFixed(6)}:ow=rotw(${rad.toFixed(6)}):oh=roth(${rad.toFixed(6)}):c=none:bilinear=1`);
        const opacity = Math.min(1, Math.max(0, num(layer.opacity, 1)));
        if (opacity < 0.999) f.push(`colorchannelmixer=aa=${opacity.toFixed(4)}`);
        x = `${f4(num(box.cx, W / 2))}-w/2`;
        y = `${f4(num(box.cy, H / 2))}-h/2`;
      }
      if (fadeIn > 0) f.push(`fade=t=in:st=0:d=${f4(fadeIn)}:alpha=1`);
      if (fadeOut > 0) f.push(`fade=t=out:st=${f4(dur - fadeOut)}:d=${f4(fadeOut)}:alpha=1`);
      f.push(`setpts=PTS+${f4(start)}/TB`);
      graph.push(`[${idx}:v]${f.join(',')}[l${n}]`);
      graph.push(`[${last}][l${n}]overlay=x=${x}:y=${y}:format=gbrp:eof_action=pass:enable='between(t,${f4(start)},${f4(start + dur)})'[c${n + 1}]`);
      last = `c${n + 1}`;
    }

    if (vignette > 0) {
      const maskPath = path.join(tmp, 'mask.ppm');
      writeVignetteMask(maskPath, W, H, vignette, num(finish.vignetteSize, 0.5));
      const mi = inputs.length;
      inputs.push(['-loop', '1', '-i', maskPath]);
      graph.push(`[${last}]format=gbrp16le[g]`, `[${mi}:v]format=gbrp16le[m]`, `[g][m]blend=all_mode=multiply:shortest=1[gv]`);
      last = 'gv';
    }
    const post = ['scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int', `format=${pixFmt}`,
      'setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv'];
    if (noise > 0) post.push(`noise=c0s=${Math.round(noise)}:c0f=t+u`);
    graph.push(`[${last}]${post.join(',')}[vout]`);

    // Audio: every clip is cut, retimed, filtered, placed and mixed (audio.js).
    const audio = output?.mute ? { inputs: [], filters: [], label: null } : await buildAudio(audioClips, { duration, firstInput: inputs.length });
    inputs.push(...audio.inputs);
    graph.push(...audio.filters);

    const job = { id: crypto.randomUUID(), status: 'running', progress: 0, outPath, fileName: path.basename(outPath), error: null, proc: null, startedAt: Date.now() };
    addJob(job);
    const cleanup = () => { job.proc = null; audio.cleanup?.(); fs.rmSync(tmp, { recursive: true, force: true }); };

    const launch = (encoder) => {
      const audioArgs = audio.label
        ? ['-map', audio.label, '-c:a', format === 'prores' ? 'pcm_s16le' : 'aac', ...(format === 'prores' ? [] : ['-b:a', '256k'])]
        : ['-an'];
      const args = [
        '-hide_banner', '-y', '-nostats', '-progress', 'pipe:1',
        ...inputs.flat(),
        '-filter_complex', graph.join(';'),
        '-map', '[vout]', ...audioArgs,
        ...videoCodecArgs(format, output?.quality, W, H, fps, encoder, output?.bitrate),
        '-r', String(fps), '-t', f4(duration),
        '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
        ...(format === 'prores' ? [] : ['-movflags', '+faststart']),
        outPath,
      ];
      const proc = spawnTool(FFMPEG, args);
      job.proc = proc;
      let stderr = '';
      proc.on('error', (err) => { stderr += err.message; });
      proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-8000); });
      proc.stdout.on('data', (d) => {
        const m = String(d).match(/out_time_us=(\d+)/g);
        if (m) job.progress = Math.min(0.999, Number(m[m.length - 1].split('=')[1]) / 1e6 / duration);
      });
      proc.on('close', (code) => {
        if (job.status === 'canceled') { fs.rmSync(outPath, { force: true }); return cleanup(); }
        if (code === 0) { job.status = 'done'; job.progress = 1; return cleanup(); }
        if (encoder && /encoder|encoding|_(videotoolbox|nvenc|qsv|amf|mf)/i.test(stderr)) {
          console.warn('Hardware encoder failed, retrying with the software one');
          return launch(null);
        }
        job.status = 'error';
        job.error = stderr.trim().split('\n').slice(-6).join('\n');
        fs.rmSync(outPath, { force: true });
        cleanup();
      });
    };
    launch(format === 'prores' ? null : await pickEncoder(format, W, H));
    return publicJob(job);
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}
