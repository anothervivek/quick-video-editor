// The grade. Every per-pixel adjustment (light, color, wheels, curves, fade,
// creative LUT) is baked into ONE 3D LUT. The WebGL preview and the ffmpeg
// export both use that same LUT, so what you see is what you export.
// Spatial effects (vignette, grain, sharpen) can't live in a LUT; see
// finishUniforms() below.

import { Lut3D, sampleLut } from './lut';
import { Pt, IDENTITY_CURVE, curveTable, applyTable } from './curves';

export interface Wheel { x: number; y: number; l: number } // x,y in unit disk (screen space, y down), l -100..100

export interface GradeParams {
  lut: { id: string | null; intensity: number; order: 'before' | 'after' }; // intensity 0..100
  light: { exposure: number; brightness: number; contrast: number; highlights: number; shadows: number; whites: number; blacks: number };
  color: { temperature: number; tint: number; vibrance: number; saturation: number; hue: number };
  wheels: { shadows: Wheel; midtones: Wheel; highlights: Wheel };
  curves: { rgb: Pt[]; r: Pt[]; g: Pt[]; b: Pt[] };
  finish: { fade: number; vignette: number; vignetteSize: number; grain: number; sharpen: number };
}

const W0: Wheel = { x: 0, y: 0, l: 0 };

export const DEFAULT_PARAMS: GradeParams = {
  lut: { id: null, intensity: 100, order: 'before' },
  light: { exposure: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0 },
  color: { temperature: 0, tint: 0, vibrance: 0, saturation: 0, hue: 0 },
  wheels: { shadows: W0, midtones: W0, highlights: W0 },
  curves: { rgb: IDENTITY_CURVE, r: IDENTITY_CURVE, g: IDENTITY_CURVE, b: IDENTITY_CURVE },
  finish: { fade: 0, vignette: 0, vignetteSize: 50, grain: 0, sharpen: 0 },
};

/** Fill in anything missing (e.g. presets saved by an older version). */
export function normalizeParams(p: Partial<GradeParams> | undefined): GradeParams {
  const d = DEFAULT_PARAMS;
  return {
    lut: { ...d.lut, ...p?.lut },
    light: { ...d.light, ...p?.light },
    color: { ...d.color, ...p?.color },
    wheels: { ...d.wheels, ...p?.wheels },
    curves: { ...d.curves, ...p?.curves },
    finish: { ...d.finish, ...p?.finish },
  };
}

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const srgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function hsv(h: number): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return 1 - Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)];
}

/** Wheel puck -> zero-mean RGB push. Hue follows the wheel (0° = top, clockwise). */
function wheelVector(w: Wheel): [number, number, number] {
  const amt = Math.min(1, Math.hypot(w.x, w.y));
  if (amt < 1e-4) return [0, 0, 0];
  const hue = ((Math.atan2(w.x, -w.y) * 180) / Math.PI + 360) % 360;
  const c = hsv(hue);
  const mean = (c[0] + c[1] + c[2]) / 3;
  return [(c[0] - mean) * amt, (c[1] - mean) * amt, (c[2] - mean) * amt];
}

type Grader = (r: number, g: number, b: number, out: Float32Array) => void;

/** Build the per-pixel adjustment function (without the creative LUT). */
function makeAdjust(p: GradeParams): Grader {
  const L = p.light, C = p.color, F = p.finish;

  const t = C.temperature / 100, ti = C.tint / 100;
  let wr = 1 + 0.22 * t, wg = 1 - 0.18 * ti, wb = 1 - 0.22 * t;
  const norm = 1 / luma(wr, wg, wb);
  const expo = Math.pow(2, (L.exposure / 100) * 2) * norm;
  wr *= expo; wg *= expo; wb *= expo;
  const linearStage = L.exposure !== 0 || t !== 0 || ti !== 0;

  const gamma = Math.pow(2, (-L.brightness / 100) * 0.9);
  const cp = Math.pow(2, (L.contrast / 100) * 1.2);
  const contrast = (x: number) => {
    x = clamp01(x);
    return x < 0.5 ? 0.5 * Math.pow(2 * x, cp) : 1 - 0.5 * Math.pow(2 * (1 - x), cp);
  };

  const sh = L.shadows / 100, hl = L.highlights / 100, wh = L.whites / 100, bl = L.blacks / 100;
  const toneOn = sh || hl || wh || bl;

  const vs = wheelVector(p.wheels.shadows), vm = wheelVector(p.wheels.midtones), vh = wheelVector(p.wheels.highlights);
  const lift = [0, 1, 2].map((i) => vs[i] * 0.25 + (p.wheels.shadows.l / 100) * 0.15);
  const gam = [0, 1, 2].map((i) => Math.max(0.2, 1 + vm[i] * 0.6 + (p.wheels.midtones.l / 100) * 0.5));
  const gain = [0, 1, 2].map((i) => Math.max(0, 1 + vh[i] * 0.6 + (p.wheels.highlights.l / 100) * 0.5));
  const wheelsOn = [...lift, ...gam.map((x) => x - 1), ...gain.map((x) => x - 1)].some((x) => Math.abs(x) > 1e-6);

  const sat = 1 + C.saturation / 100;
  const vib = C.vibrance / 100;

  // Hue rotation around the gray axis (Rodrigues rotation).
  const ha = (C.hue / 180) * Math.PI;
  const cosA = Math.cos(ha), sinA = Math.sin(ha), k = (1 - cosA) / 3, s3 = Math.sqrt(1 / 3) * sinA;
  const hm = [cosA + k, k - s3, k + s3, k + s3, cosA + k, k - s3, k - s3, k + s3, cosA + k];

  const tm = curveTable(p.curves.rgb), tr = curveTable(p.curves.r), tg = curveTable(p.curves.g), tb = curveTable(p.curves.b);
  const fade = F.fade / 100;

  const c = new Float32Array(3);
  return (r, g, b, out) => {
    c[0] = r; c[1] = g; c[2] = b;

    if (linearStage) {
      c[0] = srgb(lin(c[0]) * wr); c[1] = srgb(lin(c[1]) * wg); c[2] = srgb(lin(c[2]) * wb);
    }
    for (let i = 0; i < 3; i++) {
      let x = clamp01(c[i]);
      if (gamma !== 1) x = Math.pow(x, gamma);
      if (cp !== 1) x = contrast(x);
      c[i] = x;
    }
    if (toneOn) {
      const Y = clamp01(luma(c[0], c[1], c[2]));
      const iy = 1 - Y;
      const delta =
        sh * 0.35 * 9.48 * Y * iy * iy * iy +
        hl * 0.35 * 9.48 * iy * Y * Y * Y +
        wh * 0.25 * Y * Y +
        bl * 0.25 * iy * iy;
      c[0] += delta; c[1] += delta; c[2] += delta;
    }
    if (wheelsOn) {
      for (let i = 0; i < 3; i++) {
        const x = clamp01(c[i]);
        c[i] = Math.pow(clamp01((x + lift[i] * (1 - x)) * gain[i]), 1 / gam[i]);
      }
    }
    if (C.hue !== 0) {
      const r0 = c[0], g0 = c[1], b0 = c[2];
      c[0] = hm[0] * r0 + hm[1] * g0 + hm[2] * b0;
      c[1] = hm[3] * r0 + hm[4] * g0 + hm[5] * b0;
      c[2] = hm[6] * r0 + hm[7] * g0 + hm[8] * b0;
    }
    if (sat !== 1 || vib !== 0) {
      const Y = luma(c[0], c[1], c[2]);
      const chroma = Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
      const f = sat * (1 + vib * (1 - Math.min(1, chroma * 1.6)));
      for (let i = 0; i < 3; i++) c[i] = Y + (c[i] - Y) * f;
    }
    if (tm || tr || tg || tb) {
      c[0] = applyTable(tr, applyTable(tm, c[0]));
      c[1] = applyTable(tg, applyTable(tm, c[1]));
      c[2] = applyTable(tb, applyTable(tm, c[2]));
    }
    if (fade) {
      for (let i = 0; i < 3; i++) c[i] = c[i] * (1 - 0.14 * fade) + 0.11 * fade;
    }
    out[0] = clamp01(c[0]); out[1] = clamp01(c[1]); out[2] = clamp01(c[2]);
  };
}

/** Bake the full per-pixel grade (adjustments + creative LUT) into a size³ LUT. */
export function bakeGrade(p: GradeParams, creative: Lut3D | null, size: number): Lut3D {
  const adjust = makeAdjust(p);
  const k = creative ? p.lut.intensity / 100 : 0;
  const before = p.lut.order === 'before';
  const data = new Float32Array(size * size * size * 3);
  const a = new Float32Array(3), l = new Float32Array(3);
  const m = size - 1;
  const mixLut = (src: Float32Array) => {
    sampleLut(creative!, src[0], src[1], src[2], l);
    src[0] += (l[0] - src[0]) * k; src[1] += (l[1] - src[1]) * k; src[2] += (l[2] - src[2]) * k;
  };
  let o = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        a[0] = r / m; a[1] = g / m; a[2] = b / m;
        if (k && before) mixLut(a);
        adjust(a[0], a[1], a[2], a);
        if (k && !before) mixLut(a);
        data[o++] = a[0]; data[o++] = a[1]; data[o++] = a[2];
      }
  return { size, data };
}

/**
 * Spatial effects as numbers shared by the preview shader and ffmpeg:
 * vignette (0..1 strength/size), grain = ffmpeg `noise` strength, sharpen =
 * ffmpeg `unsharp` luma amount.
 */
export function finishUniforms(f: GradeParams['finish']) {
  return {
    vignette: f.vignette / 100,
    vignetteSize: f.vignetteSize / 100,
    noise: Math.round(f.grain * 0.4),
    unsharp: (f.sharpen / 100) * 2,
  };
}

export function isDefault(p: GradeParams): boolean {
  return JSON.stringify(p) === JSON.stringify(DEFAULT_PARAMS);
}
