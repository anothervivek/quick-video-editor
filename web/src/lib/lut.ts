// 3D LUT model + readers for .cube files and image LUTs (Lens Studio,
// Effect House, Effect Maker, Hald...). Image layouts are detected from the
// pixel dimensions, and axis directions are detected from the pixel data, so
// a LUT works no matter which app exported it.

/** RGB triplets, red changing fastest (same order as .cube). */
export interface Lut3D {
  size: number;
  data: Float32Array;
}

export function identityLut(size: number): Lut3D {
  const data = new Float32Array(size * size * size * 3);
  let o = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        data[o++] = r / (size - 1);
        data[o++] = g / (size - 1);
        data[o++] = b / (size - 1);
      }
  return { size, data };
}

/** Trilinear sample, writing into out[0..2]. Inputs are clamped to 0..1. */
export function sampleLut(lut: Lut3D, r: number, g: number, b: number, out: Float32Array | number[]): void {
  const n = lut.size;
  const m = n - 1;
  const d = lut.data;
  const fr = Math.min(Math.max(r, 0), 1) * m;
  const fg = Math.min(Math.max(g, 0), 1) * m;
  const fb = Math.min(Math.max(b, 0), 1) * m;
  const r0 = Math.min(Math.floor(fr), m - 1);
  const g0 = Math.min(Math.floor(fg), m - 1);
  const b0 = Math.min(Math.floor(fb), m - 1);
  const tr = fr - r0, tg = fg - g0, tb = fb - b0;
  const sx = 3, sy = 3 * n, sz = 3 * n * n;
  const base = r0 * sx + g0 * sy + b0 * sz;
  for (let c = 0; c < 3; c++) {
    const i = base + c;
    const c00 = d[i] + (d[i + sx] - d[i]) * tr;
    const c10 = d[i + sy] + (d[i + sy + sx] - d[i + sy]) * tr;
    const c01 = d[i + sz] + (d[i + sz + sx] - d[i + sz]) * tr;
    const c11 = d[i + sz + sy] + (d[i + sz + sy + sx] - d[i + sz + sy]) * tr;
    const c0 = c00 + (c10 - c00) * tg;
    const c1 = c01 + (c11 - c01) * tg;
    out[c] = c0 + (c1 - c0) * tb;
  }
}

// ---------------------------------------------------------------- .cube

export function parseCube(text: string): Lut3D {
  let size3 = 0;
  let size1 = 0;
  let min = [0, 0, 0];
  let max = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const key = parts[0].toUpperCase();
    if (key === 'LUT_3D_SIZE') size3 = parseInt(parts[1], 10);
    else if (key === 'LUT_1D_SIZE') size1 = parseInt(parts[1], 10);
    else if (key === 'DOMAIN_MIN') min = parts.slice(1, 4).map(Number);
    else if (key === 'DOMAIN_MAX') max = parts.slice(1, 4).map(Number);
    else if (/^[-+.\d]/.test(parts[0]) && parts.length >= 3) values.push(+parts[0], +parts[1], +parts[2]);
  }
  if (size3) {
    if (values.length < size3 ** 3 * 3) throw new Error(`.cube has ${values.length / 3} entries, expected ${size3 ** 3}`);
    const lut = { size: size3, data: new Float32Array(values.slice(0, size3 ** 3 * 3)) };
    if (min.some((v) => v !== 0) || max.some((v) => v !== 1)) return remapDomain(lut, min, max);
    return lut;
  }
  if (size1) {
    // 1D LUT: expand into a 33³ cube so everything downstream is 3D.
    const curve = (c: number, x: number) => {
      const t = Math.min(Math.max((x - min[c]) / (max[c] - min[c]), 0), 1) * (size1 - 1);
      const i = Math.min(Math.floor(t), size1 - 2);
      return values[i * 3 + c] + (values[(i + 1) * 3 + c] - values[i * 3 + c]) * (t - i);
    };
    const out = identityLut(33);
    for (let i = 0; i < out.data.length; i += 3)
      for (let c = 0; c < 3; c++) out.data[i + c] = curve(c, out.data[i + c]);
    return out;
  }
  throw new Error('Not a .cube LUT (missing LUT_3D_SIZE)');
}

function remapDomain(lut: Lut3D, min: number[], max: number[]): Lut3D {
  const out = identityLut(lut.size);
  const tmp = [0, 0, 0];
  for (let i = 0; i < out.data.length; i += 3) {
    const r = (out.data[i] - min[0]) / (max[0] - min[0]);
    const g = (out.data[i + 1] - min[1]) / (max[1] - min[1]);
    const b = (out.data[i + 2] - min[2]) / (max[2] - min[2]);
    sampleLut(lut, r, g, b, tmp);
    out.data.set(tmp, i);
  }
  return out;
}

export function lutToCube(lut: Lut3D, title: string): string {
  const lines = [`TITLE "${title.replace(/"/g, '')}"`, `LUT_3D_SIZE ${lut.size}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  const d = lut.data;
  for (let i = 0; i < d.length; i += 3) lines.push(`${d[i].toFixed(6)} ${d[i + 1].toFixed(6)} ${d[i + 2].toFixed(6)}`);
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- image LUTs

export async function decodeImage(blob: Blob): Promise<ImageData> {
  // colorSpaceConversion:'none' keeps the raw pixel values. A colour-managed
  // decode would change a LUT image's values and break the colours it encodes.
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

interface TileLayout {
  kind: 'tiles';
  n: number;
  cols: number;
  rows: number;
}

/** Which grid tile holds blue level b. */
type TileOrder = (b: number) => number;

/** Lattice point (r, g, b) -> pixel index in the image. */
type Mapper = (r: number, g: number, b: number) => number;

function tileMapper(layout: TileLayout, W: number, flipR: boolean, flipG: boolean, order: TileOrder): Mapper {
  const { n, cols } = layout;
  return (r, g, b) => {
    const t = order(b);
    const x = (t % cols) * n + (flipR ? n - 1 - r : r);
    const y = Math.floor(t / cols) * n + (flipG ? n - 1 - g : g);
    return y * W + x;
  };
}

/**
 * Measure a candidate reading of the image on a coarse sub-lattice:
 * - roughness: mean jump between lattice neighbours. A wrong layout scrambles
 *   neighbours and is far rougher than the right one.
 * - corr[axis]: correlation between an input channel and the same output
 *   channel. Negative means that axis is read backwards.
 */
function readingStats(px: Uint8ClampedArray, n: number, map: Mapper) {
  const step = Math.max(1, Math.round(n / 16));
  const levels: number[] = [];
  for (let v = 0; v < n; v += step) levels.push(v);
  if (levels[levels.length - 1] !== n - 1) levels.push(n - 1);
  const val = (r: number, g: number, b: number, c: number) => px[map(r, g, b) * 4 + c];

  let rough = 0, count = 0;
  const s = [0, 0, 0].map(() => ({ x: 0, y: 0, xx: 0, yy: 0, xy: 0 }));
  let total = 0;
  for (let bi = 0; bi < levels.length; bi++)
    for (let gi = 0; gi < levels.length; gi++)
      for (let ri = 0; ri < levels.length; ri++) {
        const r = levels[ri], g = levels[gi], b = levels[bi];
        const here = [val(r, g, b, 0), val(r, g, b, 1), val(r, g, b, 2)];
        const coord = [r, g, b];
        for (let a = 0; a < 3; a++) {
          const S = s[a];
          S.x += coord[a]; S.y += here[a]; S.xx += coord[a] ** 2; S.yy += here[a] ** 2; S.xy += coord[a] * here[a];
        }
        total++;
        if (ri + 1 < levels.length) { const r2 = levels[ri + 1]; for (let c = 0; c < 3; c++) rough += Math.abs(val(r2, g, b, c) - here[c]); count++; }
        if (gi + 1 < levels.length) { const g2 = levels[gi + 1]; for (let c = 0; c < 3; c++) rough += Math.abs(val(r, g2, b, c) - here[c]); count++; }
        if (bi + 1 < levels.length) { const b2 = levels[bi + 1]; for (let c = 0; c < 3; c++) rough += Math.abs(val(r, g, b2, c) - here[c]); count++; }
      }
  const corr = s.map((S) => {
    const cov = S.xy / total - (S.x / total) * (S.y / total);
    const vx = S.xx / total - (S.x / total) ** 2;
    const vy = S.yy / total - (S.y / total) ** 2;
    return vx > 0 && vy > 1e-6 ? cov / Math.sqrt(vx * vy) : 0;
  });
  return { roughness: rough / count, corr };
}

function detectLayout(w: number, h: number): Array<TileLayout | { kind: 'hald'; n: number }> {
  const found: Array<TileLayout | { kind: 'hald'; n: number }> = [];
  if (w === h * h) found.push({ kind: 'tiles', n: h, cols: h, rows: 1 }); // horizontal strip, e.g. 256x16, 1024x32
  if (h === w * w) found.push({ kind: 'tiles', n: w, cols: 1, rows: w }); // vertical strip
  if (w === h) {
    const n = Math.round(Math.cbrt(w * w));
    if (n ** 3 === w * w) {
      if (w % n === 0) found.push({ kind: 'tiles', n, cols: w / n, rows: w / n }); // square grid, e.g. 512x512 = 64³
      found.push({ kind: 'hald', n });
    }
  }
  return found;
}

export interface ImageLutResult {
  lut: Lut3D;
  layout: string;
}

/**
 * Shrink a resized strip (e.g. 256×16 blown up to 15360×960 or 1067×67) back
 * to its true N²×N size by averaging the middle of every cell. Averaging
 * also removes grain or JPEG noise that was baked into the upscale.
 */
function unscaleStrip(img: ImageData, n: number): ImageData {
  const { width: W, height: H, data } = img;
  const outW = n * n, outH = n;
  const out = new Uint8ClampedArray(outW * outH * 4);
  const cw = W / outW, ch = H / outH;
  for (let cy = 0; cy < outH; cy++)
    for (let cx = 0; cx < outW; cx++) {
      const x0 = Math.floor(cx * cw + cw * 0.25), x1 = Math.max(x0 + 1, Math.ceil((cx + 1) * cw - cw * 0.25));
      const y0 = Math.floor(cy * ch + ch * 0.25), y1 = Math.max(y0 + 1, Math.ceil((cy + 1) * ch - ch * 0.25));
      const sum = [0, 0, 0];
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const p = (y * W + x) * 4;
          sum[0] += data[p]; sum[1] += data[p + 1]; sum[2] += data[p + 2];
        }
      const count = (x1 - x0) * (y1 - y0);
      const o = (cy * outW + cx) * 4;
      out[o] = sum[0] / count; out[o + 1] = sum[1] / count; out[o + 2] = sum[2] / count; out[o + 3] = 255;
    }
  return { width: outW, height: outH, data: out, colorSpace: 'srgb' } as ImageData;
}

export function lutFromImage(source: ImageData): ImageLutResult {
  let img = source;
  let note = '';
  if (!detectLayout(img.width, img.height).length) {
    // Not an exact layout: maybe a resized strip (aspect ratio = cube size).
    const n = Math.round(img.width / img.height);
    if (n >= 8 && n <= 64 && Math.abs(img.width / img.height - n) < n * 0.03 && img.height !== n) {
      img = unscaleStrip(img, n);
      note = `, resized from ${source.width}×${source.height}`;
    }
  }
  const { width: W, height: H, data: px } = img;
  const candidates = detectLayout(W, H);
  if (!candidates.length) throw new Error(`Unrecognised LUT image size ${W}×${H}`);

  const rowMajor: TileOrder = (b) => b;
  const standard = (c: (typeof candidates)[number]): Mapper =>
    c.kind === 'hald' ? (r, g, b) => r + g * c.n + b * c.n * c.n : tileMapper(c, W, false, false, rowMajor);

  // Square images can be a tile grid or a Hald CLUT: pick the smoother reading.
  let layout = candidates[0];
  if (candidates.length > 1) {
    let best = Infinity;
    for (const c of candidates) {
      const { roughness } = readingStats(px, c.n, standard(c));
      if (roughness < best) { best = roughness; layout = c; }
    }
  }

  const n = layout.n;
  let map = standard(layout);
  let label = `Hald ${n}³`;

  if (layout.kind === 'tiles') {
    // Square grids (Effect House, Effect Maker, Snap 512×512) always use the
    // standard orientation: inverting/negative looks would otherwise be
    // mistaken for flipped files. Strips vary (Lens Studio counts green
    // upward), so flip a strip axis only when the whole LUT clearly runs
    // backwards along it.
    const { cols, rows } = layout;
    const tiles = cols * rows;
    const base = cols === rows ? [1, 1, 1] : readingStats(px, n, map).corr;
    const flipR = base[0] < -0.2;
    const flipG = base[1] < -0.2;
    const orders: Record<string, TileOrder> = {
      'rows ↓': rowMajor,
      'rows ↑': (b) => (rows - 1 - Math.floor(b / cols)) * cols + (b % cols),
      reversed: (b) => tiles - 1 - b,
    };
    let orderName = 'rows ↓';
    if (base[2] < -0.2) {
      let best = -Infinity;
      for (const [name, order] of Object.entries(orders)) {
        const c = readingStats(px, n, tileMapper(layout, W, flipR, flipG, order)).corr[2];
        if (c > best) { best = c; orderName = name; }
      }
    }
    map = tileMapper(layout, W, flipR, flipG, orders[orderName]);
    const shape = rows === 1 ? 'Strip' : cols === 1 ? 'Vertical strip' : 'Grid';
    const notes = [flipR && 'R flipped', flipG && 'G flipped', orderName !== 'rows ↓' && `tiles ${orderName}`].filter(Boolean);
    label = `${shape} ${n}³ (${W}×${H}${note})${notes.length ? ' · ' + notes.join(', ') : ''}`;
  }

  const lut: Lut3D = { size: n, data: new Float32Array(n * n * n * 3) };
  let o = 0;
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        const p = map(r, g, b) * 4;
        lut.data[o++] = px[p] / 255;
        lut.data[o++] = px[p + 1] / 255;
        lut.data[o++] = px[p + 2] / 255;
      }
  return { lut, layout: label };
}

export type ImageLayout = 'strip' | 'grid';

/** Render a LUT as an image: strip = n²×n tiles in a row, grid = square tile grid. */
export function lutToImage(lut: Lut3D, layout: ImageLayout): ImageData {
  const n = lut.size;
  const cols = layout === 'strip' ? n : Math.round(Math.sqrt(n));
  const rows = layout === 'strip' ? 1 : n / cols;
  if (layout === 'grid' && cols * cols !== n) throw new Error(`Grid layout needs a square size (16, 64), got ${n}`);
  const img = new ImageData(cols * n, rows * n);
  const W = img.width;
  let i = 0;
  for (let b = 0; b < n; b++) {
    const ox = (b % cols) * n, oy = Math.floor(b / cols) * n;
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        const p = ((oy + g) * W + ox + r) * 4;
        img.data[p] = Math.round(Math.min(1, Math.max(0, lut.data[i++])) * 255);
        img.data[p + 1] = Math.round(Math.min(1, Math.max(0, lut.data[i++])) * 255);
        img.data[p + 2] = Math.round(Math.min(1, Math.max(0, lut.data[i++])) * 255);
        img.data[p + 3] = 255;
      }
  }
  return img;
}
