// Draws the app icon (build/icon.png, 1024×1024): a dark macOS-style tile with
// a cyan play mark over three timeline bars. Pure Node, no image libraries.

import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const S = 1024;
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'build', 'icon.png');

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const cover = (d) => clamp(0.5 - d); // signed distance (px) -> pixel coverage

function roundRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - hw + r, qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Signed distance to a triangle pointing right (sharp corners). */
function play(x, y, cx, cy, size) {
  const pts = [[cx - size * 0.42, cy - size * 0.5], [cx + size * 0.58, cy], [cx - size * 0.42, cy + size * 0.5]];
  let d = -Infinity;
  for (let i = 0; i < 3; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % 3];
    const nx = by - ay, ny = -(bx - ax), len = Math.hypot(nx, ny);
    d = Math.max(d, ((x - ax) * nx + (y - ay) * ny) / len);
  }
  return d;
}

const px = Buffer.alloc(S * S * 4);
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    // Tile: Apple's grid leaves ~100px margin on a 1024 canvas.
    const tile = cover(roundRect(x, y, 512, 512, 412, 412, 92));
    const g = clamp((y - 100) / 824);
    let r = 34 - 14 * g, gr = 34 - 14 * g, b = 40 - 14 * g;

    // Timeline bars along the bottom.
    const bars = [[300, 700, 170], [560, 700, 130], [380, 772, 240]];
    for (const [bx, by, bw] of bars) {
      const c = cover(roundRect(x, y, bx, by, bw / 2, 20, 20));
      r += (64 - r) * c * 0.9; gr += (64 - gr) * c * 0.9; b += (74 - b) * c * 0.9;
    }
    // Play mark.
    const p = cover(play(x, y, 512, 430, 330));
    r += (32 - r) * p; gr += (208 - gr) * p; b += (218 - b) * p;

    const o = (y * S + x) * 4;
    px[o] = r; px[o + 1] = gr; px[o + 2] = b; px[o + 3] = Math.round(tile * 255);
  }
}

// PNG encoding.
const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => { let c = 0xffffffff; for (const v of buf) c = crcTable[(c ^ v) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
]));
console.log('Wrote', out);
