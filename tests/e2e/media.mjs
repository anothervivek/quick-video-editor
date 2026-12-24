// Makes the test footage with the app's own ffmpeg (nothing is downloaded).
// Files are kept between runs in $QVE_TEST_MEDIA (default: <tmp>/qve-test-media).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FFMPEG } from '../../server/bin.js';

export const MEDIA = process.env.QVE_TEST_MEDIA || path.join(os.tmpdir(), 'qve-test-media');

const x264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p'];
const aac = ['-c:a', 'aac', '-b:a', '128k', '-shortest'];

const FILES = {
  // Moving pattern with a frame counter-like clock and a tone.
  'landscape.mp4': ['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=12', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', ...x264, ...aac],
  'vertical.mp4': ['-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=6', ...x264, ...aac],
  'uhd60.mp4': ['-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=60:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=6', ...x264, ...aac],
  'silent.mp4': ['-f', 'lavfi', '-i', 'smptebars=size=1280x720:rate=25:duration=5', ...x264],
  // Beeps with gaps: something for silence, beat and level tools.
  'beeps.wav': ['-f', 'lavfi', '-i', "aevalsrc='0.6*sin(2*PI*220*t)*lt(mod(t,1),0.35)':s=48000:d=20"],
  'photo.jpg': ['-f', 'lavfi', '-i', 'mandelbrot=size=2400x1600:rate=1', '-frames:v', '1', '-q:v', '3'],
};

export function makeMedia() {
  fs.mkdirSync(MEDIA, { recursive: true });
  for (const [name, args] of Object.entries(FILES)) {
    const out = path.join(MEDIA, name);
    if (fs.existsSync(out)) continue;
    const tmp = path.join(MEDIA, 'tmp-' + name);
    execFileSync(FFMPEG, ['-y', '-v', 'error', ...args, tmp]);
    fs.renameSync(tmp, out);
  }
  return Object.keys(FILES).map((n) => path.join(MEDIA, n));
}
