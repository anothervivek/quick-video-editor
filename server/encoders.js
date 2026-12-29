// Which video encoder to use on this computer. Macs have VideoToolbox; Windows
// PCs have NVIDIA, Intel or AMD encoders depending on the graphics card (or
// none). The first one that really encodes the wanted size is used, else the
// software encoder (libx264 / libx265), which always works.
// QVE_SOFTWARE_ENCODER=1 skips the hardware (tests, a broken graphics driver).

import { spawnSync } from 'node:child_process';
import { FFMPEG, spawnTool } from './bin.js';

const FAMILIES = process.env.QVE_SOFTWARE_ENCODER ? [] : {
  darwin: ['videotoolbox'],
  win32: ['nvenc', 'qsv', 'amf', 'mf'],
  linux: ['nvenc', 'qsv'],
}[process.platform] ?? [];
const NAMES = { videotoolbox: 'VideoToolbox', nvenc: 'NVIDIA', qsv: 'Intel', amf: 'AMD', mf: 'Windows' };

/** Options that make each family aim for an average bitrate at good quality. */
const FAMILY_ARGS = {
  videotoolbox: () => ['-allow_sw', '1'],
  nvenc: () => ['-preset', 'p5', '-tune', 'hq', '-rc', 'vbr'],
  qsv: () => ['-preset', 'medium'],
  amf: () => ['-usage', 'transcoding', '-quality', 'balanced', '-rc', 'vbr_peak'],
  // Media Foundation also has a software encoder, which is worse than libx264: hardware only.
  mf: () => ['-rate_control', 'u_vbr', '-hw_encoding', '1'],
};
const familyOf = (encoder) => encoder.split('_')[1];

/** Arguments for a hardware encoder at `rate` bits/s. `peak` adds a cap of 1.5x (exports). */
export function hardwareArgs(encoder, rate, { peak = false } = {}) {
  const family = familyOf(encoder);
  return [
    '-c:v', encoder,
    ...(encoder.startsWith('hevc') ? ['-tag:v', 'hvc1'] : family === 'mf' ? [] : ['-profile:v', 'high']),
    '-b:v', String(rate),
    ...(peak || family === 'amf' || family === 'qsv' ? ['-maxrate', String(Math.round(rate * 1.5)), '-bufsize', String(rate * 2)] : []),
    ...FAMILY_ARGS[family](),
  ];
}

let builtIn = null;
/** Whether this ffmpeg was built with an encoder: the ones for Mac, Intel Mac and Windows differ. */
export function hasEncoder(name) {
  builtIn ??= spawnSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8', windowsHide: true }).stdout || '';
  return builtIn.includes(` ${name} `);
}

const checks = new Map(); // `${encoder} ${w}x${h}` -> Promise<boolean>

/** Whether an encoder can encode this size (a few test frames to null, with the options used for real). Cached. */
export function hardwareWorks(encoder, w, h) {
  const key = `${encoder} ${w}x${h}`;
  if (!checks.has(key)) {
    checks.set(key, new Promise((resolve) => {
      const proc = spawnTool(FFMPEG, [
        '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=s=${w}x${h}:r=30`, '-frames:v', '3',
        '-vf', 'format=yuv420p', ...hardwareArgs(encoder, 4_000_000), '-f', 'null', '-',
      ], { stdio: 'ignore' });
      // A driver that hangs counts as not working.
      const timer = setTimeout(() => proc.kill('SIGKILL'), 20_000);
      proc.on('error', () => { clearTimeout(timer); resolve(false); });
      proc.on('close', (code) => { clearTimeout(timer); resolve(code === 0); });
    }));
  }
  return checks.get(key);
}

const evenSize = (n) => Math.max(2, Math.floor(n / 2) * 2);

/** The hardware encoder for `codec` ('h264' | 'hevc') at this size, or null: use the software one. */
export async function pickEncoder(codec, w = 1920, h = 1080) {
  for (const family of FAMILIES) {
    const encoder = `${codec}_${family}`;
    // An encoder this computer doesn't have fails at the common size already: no need to try others.
    if (await hardwareWorks(encoder, 1920, 1080) && await hardwareWorks(encoder, evenSize(w), evenSize(h))) return encoder;
  }
  return null;
}

/** 'videotoolbox', 'nvenc', ... or 'software', for the export job's `encoder` field. */
export const encoderLabel = (encoder) => (encoder ? familyOf(encoder) : 'software');

/**
 * H.264 arguments for the copies the editor makes for itself (preview proxies,
 * steadied, reversed and slowed copies): fast, `rate` bits/s in hardware or
 * constant quality `crf` in software. `software` skips the hardware.
 */
export async function copyArgs({ w, h, rate, crf = 18, software = false }) {
  const encoder = software ? null : await pickEncoder('h264', w, h);
  return encoder ? hardwareArgs(encoder, Math.round(rate)) : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-profile:v', 'high'];
}

/** Find the encoders once in the background so the first export doesn't wait for it. */
export async function warmEncoders() {
  for (const codec of ['h264', 'hevc']) {
    const encoder = await pickEncoder(codec);
    if (encoder) await pickEncoder(codec, 3840, 2160);
    if (encoder) console.log(`  ${codec} encoder: ${NAMES[familyOf(encoder)]}`);
    else console.warn(`No hardware ${codec} encoder; exports will use the software encoder`);
  }
}
