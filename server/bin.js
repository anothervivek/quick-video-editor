// Which ffmpeg / ffprobe to run. The bundled static builds come first: they
// include vid.stab (stabilization), which Homebrew's ffmpeg does not.
// FFMPEG_PATH / FFPROBE_PATH override both.

import fs from 'node:fs';
import { spawn } from 'node:child_process';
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
  // A program that can't start reports it here; without a listener that would end the app.
  proc.on('error', () => children.delete(proc));
  return proc;
}
process.on('exit', () => { for (const p of children) p.kill('SIGKILL'); });
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => process.exit(130));

/** Start a program that is stopped with the app and opens no console window (Windows). */
export const spawnTool = (cmd, args, opts) => track(spawn(cmd, args, { windowsHide: true, ...opts }));

/** Run a command, resolve with stdout/stderr, reject on non-zero exit. */
export function run(cmd, args, opts) {
  return new Promise((resolve, reject) => {
    const proc = spawnTool(cmd, args, opts);
    const out = [];
    let stderr = '';
    proc.stdout.on('data', (d) => out.push(d));
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-1e6); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve({ stdout: Buffer.concat(out).toString('utf8'), stderr });
      else reject(new Error(`${cmd} exited ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`));
    });
  });
}
