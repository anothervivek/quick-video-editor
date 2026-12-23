// Color statistics of a picture, for Auto color and Match color. Pure functions
// on sampled pixels (sRGB 0..1 triplets), no DOM, so they run in tests and MCP
// tools as well as in the app.

export interface Samples {
  /** r, g, b, r, g, b, ... sRGB 0..1 */
  px: Float32Array;
  n: number;
}

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const LIN = new Float32Array(4096);
for (let i = 0; i < 4096; i++) LIN[i] = lin(i / 4095);
/** sRGB -> linear via a table (fast enough for thousands of evaluations). */
export const toLinear = (c: number) => LIN[Math.max(0, Math.min(4095, Math.round(c * 4095)))];

/** Rec. 709 luma of gamma-encoded values: what the waveform shows. */
export const lumaOf = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** sRGB (0..1) -> Oklab [L, a, b]. */
export function oklab(r: number, g: number, b: number, out: Float32Array | number[] = new Float32Array(3)) {
  const R = toLinear(r), G = toLinear(g), B = toLinear(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  out[0] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return out;
}

/**
 * Up to `max` pixels of an RGBA frame (top row first), evenly spread. Fully
 * transparent pixels and the flat black of letterbox bars are skipped.
 */
export function samplesFromRGBA(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number, max = 6000): Samples {
  const total = w * h;
  const step = Math.max(1, Math.sqrt(total / max));
  const px: number[] = [];
  for (let y = step / 2; y < h; y += step) {
    for (let x = step / 2; x < w; x += step) {
      const o = (Math.floor(y) * w + Math.floor(x)) * 4;
      if (rgba[o + 3] < 8) continue;
      px.push(rgba[o] / 255, rgba[o + 1] / 255, rgba[o + 2] / 255);
    }
  }
  return trimBars({ px: Float32Array.from(px), n: px.length / 3 });
}

/** Drop pure-black pixels when they are a minority (letterbox / pillarbox), so they don't skew the stats. */
function trimBars(s: Samples): Samples {
  let black = 0;
  for (let i = 0; i < s.n; i++) if (s.px[i * 3] + s.px[i * 3 + 1] + s.px[i * 3 + 2] < 3 / 255) black++;
  if (!black || black > s.n * 0.6) return s;
  const out = new Float32Array((s.n - black) * 3);
  let j = 0;
  for (let i = 0; i < s.n; i++) {
    const r = s.px[i * 3], g = s.px[i * 3 + 1], b = s.px[i * 3 + 2];
    if (r + g + b < 3 / 255) continue;
    out[j++] = r; out[j++] = g; out[j++] = b;
  }
  return { px: out, n: j / 3 };
}

/** Join samples of several frames. */
export function joinSamples(list: Samples[]): Samples {
  const n = list.reduce((a, s) => a + s.n, 0);
  const px = new Float32Array(n * 3);
  let o = 0;
  for (const s of list) { px.set(s.px.subarray(0, s.n * 3), o); o += s.n * 3; }
  return { px, n };
}

/** Map every sample through a per-pixel function (e.g. a grade). */
export function mapSamples(s: Samples, fn: (r: number, g: number, b: number, out: Float32Array) => void): Samples {
  const out = new Float32Array(s.n * 3);
  const c = new Float32Array(3);
  for (let i = 0; i < s.n; i++) {
    fn(s.px[i * 3], s.px[i * 3 + 1], s.px[i * 3 + 2], c);
    out[i * 3] = c[0]; out[i * 3 + 1] = c[1]; out[i * 3 + 2] = c[2];
  }
  return { px: out, n: s.n };
}

export interface ColorStats {
  /** Luma (Rec. 709 on sRGB values, the waveform's scale): 2nd, 50th and 98th percentiles and mean. */
  y02: number; y50: number; y98: number; yMean: number;
  /** Oklab lightness mean / spread. */
  L: number; Lsd: number;
  /** Oklab mean a / b (overall cast) and their spread. */
  a: number; b: number; asd: number; bsd: number;
  /** Mean Oklab chroma. */
  C: number;
  /** Oklab a / b of the brightest 20 % (the white point of the scene). */
  hiA: number; hiB: number;
  /** Mean sRGB of all samples. */
  rgb: [number, number, number];
  n: number;
}

function percentile(sorted: Float32Array, q: number) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[i];
}

export function colorStats(s: Samples): ColorStats {
  const n = Math.max(1, s.n);
  const Y = new Float32Array(s.n);
  const Ls = new Float32Array(s.n);
  const As = new Float32Array(s.n);
  const Bs = new Float32Array(s.n);
  const lab = new Float32Array(3);
  let sr = 0, sg = 0, sb = 0, sL = 0, sA = 0, sB = 0, sC = 0;
  for (let i = 0; i < s.n; i++) {
    const r = s.px[i * 3], g = s.px[i * 3 + 1], b = s.px[i * 3 + 2];
    Y[i] = lumaOf(r, g, b);
    oklab(r, g, b, lab);
    Ls[i] = lab[0]; As[i] = lab[1]; Bs[i] = lab[2];
    sr += r; sg += g; sb += b; sL += lab[0]; sA += lab[1]; sB += lab[2]; sC += Math.hypot(lab[1], lab[2]);
  }
  const L = sL / n, a = sA / n, b = sB / n;
  let vL = 0, vA = 0, vB = 0;
  for (let i = 0; i < s.n; i++) { vL += (Ls[i] - L) ** 2; vA += (As[i] - a) ** 2; vB += (Bs[i] - b) ** 2; }
  const ys = Float32Array.from(Y).sort();
  // White point: the brightest 20 % that are not clipped flat.
  const cut = percentile(Float32Array.from(Ls).sort(), 0.8);
  let hA = 0, hB = 0, hn = 0;
  for (let i = 0; i < s.n; i++) {
    if (Ls[i] < cut || Y[i] > 0.985) continue;
    hA += As[i]; hB += Bs[i]; hn++;
  }
  return {
    y02: percentile(ys, 0.02), y50: percentile(ys, 0.5), y98: percentile(ys, 0.98), yMean: ys.reduce((x, v) => x + v, 0) / n,
    L, Lsd: Math.sqrt(vL / n), a, b, asd: Math.sqrt(vA / n), bsd: Math.sqrt(vB / n), C: sC / n,
    hiA: hn ? hA / hn : a, hiB: hn ? hB / hn : b,
    rgb: [sr / n, sg / n, sb / n], n: s.n,
  };
}

export interface Neutrals {
  /** Indices of the samples judged neutral (gray / white objects under the scene's light). */
  idx: Uint32Array;
  /** Their mean sRGB in the source. */
  rgb: [number, number, number];
  /** Linear-light gains that would make them neutral (g = 1). */
  gains: [number, number, number];
  /** Share of the picture that is neutral (0..1). Low = the white balance guess is weak. */
  frac: number;
}

/**
 * Find the neutral areas of a picture: start from gray-world, then keep only
 * pixels that are near-gray once that cast is removed, and refine. Works in
 * linear light (a white-balance error is a per-channel gain there).
 */
export function findNeutrals(s: Samples): Neutrals {
  const n = s.n;
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
  const usable = new Uint8Array(n);
  let ur = 0, ug = 0, ub = 0, un = 0;
  for (let i = 0; i < n; i++) {
    const r = s.px[i * 3], g = s.px[i * 3 + 1], b = s.px[i * 3 + 2];
    R[i] = toLinear(r); G[i] = toLinear(g); B[i] = toLinear(b);
    const y = lumaOf(r, g, b);
    // Not too dark (noise), not clipped (clipped channels lie about the cast).
    if (y > 0.1 && Math.max(r, g, b) < 0.985) { usable[i] = 1; ur += R[i]; ug += G[i]; ub += B[i]; un++; }
  }
  if (un < 20) return { idx: new Uint32Array(0), rgb: [0.5, 0.5, 0.5], gains: [1, 1, 1], frac: 0 };
  let gains: [number, number, number] = [ug / ur, 1, ug / ub];
  let idx: number[] = [];
  // Thresholds tighten as the estimate improves (chroma of a linear rgb triplet, relative to its level).
  for (const thr of [0.25, 0.16, 0.11, 0.08]) {
    const sel: number[] = [];
    let sr = 0, sg = 0, sb = 0;
    for (let i = 0; i < n; i++) {
      if (!usable[i]) continue;
      const r = R[i] * gains[0], g = G[i], b = B[i] * gains[2];
      const m = (r + g + b) / 3;
      const c = (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(1e-4, m);
      if (c < thr) { sel.push(i); sr += R[i]; sg += G[i]; sb += B[i]; }
    }
    if (sel.length < Math.max(12, un * 0.01)) break;
    idx = sel;
    gains = [sg / sr, 1, sg / sb];
  }
  let frac = idx.length / un;
  if (!idx.length) {
    // Nothing gray in the picture: fall back to a gentle gray-world (half strength).
    gains = [Math.sqrt(ug / ur), 1, Math.sqrt(ug / ub)];
    frac = 0;
  }
  let sr = 0, sg = 0, sb = 0;
  for (const i of idx) { sr += s.px[i * 3]; sg += s.px[i * 3 + 1]; sb += s.px[i * 3 + 2]; }
  const k = Math.max(1, idx.length);
  return { idx: Uint32Array.from(idx), rgb: idx.length ? [sr / k, sg / k, sb / k] : [0.5, 0.5, 0.5], gains, frac };
}

/** Mean linear rgb of a subset of samples. */
export function meanLinear(s: Samples, idx: Uint32Array): [number, number, number] {
  let r = 0, g = 0, b = 0;
  for (const i of idx) { r += toLinear(s.px[i * 3]); g += toLinear(s.px[i * 3 + 1]); b += toLinear(s.px[i * 3 + 2]); }
  const k = Math.max(1, idx.length);
  return [r / k, g / k, b / k];
}

/** Difference of two pictures' average colors in Oklab, x100 (about 1 = just noticeable). */
export function deltaE(a: ColorStats, b: ColorStats) {
  return 100 * Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
}
