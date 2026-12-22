// Which ffmpeg / ffprobe to run. The bundled static builds come first: they
// include vid.stab (stabilization), which Homebrew's ffmpeg does not.
// FFMPEG_PATH / FFPROBE_PATH override both.

import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** Packaged apps keep native binaries outside the asar archive. */
const unpacked = (p) => (p ? p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1') : p);

function resolve(envVar, pkg, pick, fallback) {
  if (process.env[envVar]) return process.env[envVar];
  try {
    const p = unpacked(pick(require(pkg)));
    if (p && fs.existsSync(p)) return p;
  } catch { /* package not installed */ }
  return fallback;
}

export const FFMPEG = resolve('FFMPEG_PATH', 'ffmpeg-static', (m) => m, 'ffmpeg');
export const FFPROBE = resolve('FFPROBE_PATH', '@ffprobe-installer/ffprobe', (m) => m.path, 'ffprobe');

/** ffmpeg processes still running, stopped when the app quits so none are left behind. */
const children = new Set();
export function track(proc) {
  children.add(proc);
  proc.on('close', () => children.delete(proc));
  return proc;
}
process.on('exit', () => { for (const p of children) p.kill('SIGKILL'); });
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => process.exit(130));
