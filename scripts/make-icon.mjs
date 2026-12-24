// build/icon.png -> build/icon.ico for Windows (node scripts/make-icon.mjs, after changing the icon).
// The Mac icon has a margin around it that Windows icons don't use, so it is trimmed first.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const file = (name) => fileURLToPath(new URL(`../build/${name}`, import.meta.url));
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

const art = await sharp(file('icon.png')).trim().toBuffer();
const pngs = await Promise.all(SIZES.map((s) => sharp(art).resize(s, s, { fit: 'contain', background: '#0000' }).png({ compressionLevel: 9 }).toBuffer()));

const head = Buffer.alloc(6 + 16 * pngs.length);
head.writeUInt16LE(1, 2); // an icon
head.writeUInt16LE(pngs.length, 4);
let at = head.length;
pngs.forEach((png, i) => {
  const e = 6 + 16 * i;
  head.writeUInt8(SIZES[i] % 256, e); // 256 is written as 0
  head.writeUInt8(SIZES[i] % 256, e + 1);
  head.writeUInt16LE(1, e + 4);
  head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(png.length, e + 8);
  head.writeUInt32LE(at, e + 12);
  at += png.length;
});
fs.writeFileSync(file('icon.ico'), Buffer.concat([head, ...pngs]));
console.log(`build/icon.ico: ${SIZES.join(', ')} px, ${Math.round(at / 1024)} KB`);
