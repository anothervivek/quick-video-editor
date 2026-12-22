// Generates a few example LUTs in luts/Examples, one per supported layout,
// so the app has something to show (and the layout detection gets exercised).
//   node scripts/make-sample-luts.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'luts', 'Examples');
fs.mkdirSync(OUT, { recursive: true });

const clamp = (x) => Math.min(1, Math.max(0, x));
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const scurve = (x, k) => (x < 0.5 ? 0.5 * Math.pow(2 * x, k) : 1 - 0.5 * Math.pow(2 * (1 - x), k));

const looks = {
  'Warm Film': (r, g, b) => {
    const y = luma(r, g, b);
    const s = 0.82;
    let [R, G, B] = [y + (r - y) * s, y + (g - y) * s, y + (b - y) * s].map((c) => scurve(c, 1.25));
    return [clamp(R * 0.92 + 0.07), clamp(G * 0.9 + 0.045), clamp(B * 0.82 + 0.03)];
  },
  'Teal Orange': (r, g, b) => {
    const y = luma(r, g, b);
    const t = clamp((y - 0.15) / 0.7);
    const push = [0.12 * t - 0.08 * (1 - t), 0.02 * t + 0.03 * (1 - t), -0.12 * t + 0.1 * (1 - t)];
    return [r, g, b].map((c, i) => clamp(scurve(c, 1.15) + push[i]));
  },
  'Mono Punch': (r, g, b) => {
    const y = scurve(luma(r, g, b), 1.5);
    return [y, y, y];
  },
};

function bake(fn, n) {
  const data = [];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) data.push(fn(r / (n - 1), g / (n - 1), b / (n - 1)));
  return data; // index = r + g*n + b*n*n
}

function writePng(file, w, h, pixel) {
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = pixel(x, y);
      raw.set(c.map((v) => Math.round(clamp(v) * 255)), (y * w + x) * 3);
    }
  const res = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-i', '-', '-frames:v', '1', file], { input: raw });
  if (res.status !== 0) throw new Error(String(res.stderr));
}

// 1. 512×512 grid (64³, 8×8 tiles), green increasing downward.
{
  const n = 64, cols = 8, data = bake(looks['Warm Film'], n);
  writePng(path.join(OUT, 'Warm Film.png'), 512, 512, (x, y) => {
    const b = Math.floor(y / n) * cols + Math.floor(x / n);
    return data[(x % n) + (y % n) * n + b * n * n];
  });
}
// 2. 1024×32 strip (32³) with green increasing UPWARD (bottom-left origin style).
{
  const n = 32, data = bake(looks['Teal Orange'], n);
  writePng(path.join(OUT, 'Teal Orange.png'), n * n, n, (x, y) => data[(x % n) + (n - 1 - y) * n + Math.floor(x / n) * n * n]);
}
// 3. .cube 33
{
  const n = 33, data = bake(looks['Mono Punch'], n);
  const lines = ['TITLE "Mono Punch"', `LUT_3D_SIZE ${n}`, ...data.map((c) => c.map((v) => v.toFixed(6)).join(' '))];
  fs.writeFileSync(path.join(OUT, 'Mono Punch.cube'), lines.join('\n') + '\n');
}
// 4. Hald CLUT (level 8 = 512×512) made by ffmpeg's built-in vintage curves.
{
  const res = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'haldclutsrc=8', '-vf', 'curves=preset=vintage', '-frames:v', '1', path.join(OUT, 'Vintage (Hald).png')]);
  if (res.status !== 0) throw new Error(String(res.stderr));
}

console.log('Example LUTs written to', OUT);
