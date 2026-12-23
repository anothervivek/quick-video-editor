// Auto color and Match color as pure solvers. They search the clip's own
// adjust settings (temperature, tint, exposure, contrast, ...) and evaluate
// every candidate through makeAdjust(), the same function the renderer bakes
// into the clip LUT, so the result in the player is what the solver measured.

import { makeAdjust } from '../grade';
import { ClipAdjust, DEFAULT_ADJUST } from '../project';
import { adjustParams } from '../compose';
import {
  ColorStats, Samples, colorStats, findNeutrals, lumaOf, mapSamples, meanLinear, oklab, toLinear,
} from './analyze';

/** The adjust fields the solvers write. Everything else (curves, HSL, filter, finish) is kept as the user set it. */
export const SOLVED_KEYS = ['temperature', 'tint', 'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'saturation'] as const;
type Key = (typeof SOLVED_KEYS)[number];

interface Var { key: Key | 'gx' | 'gy'; lo: number; hi: number; step: number; reg: number }

const VARS: Record<string, Var> = {
  temperature: { key: 'temperature', lo: -100, hi: 100, step: 25, reg: 0.02 },
  tint: { key: 'tint', lo: -100, hi: 100, step: 25, reg: 0.02 },
  exposure: { key: 'exposure', lo: -100, hi: 100, step: 25, reg: 0.03 },
  contrast: { key: 'contrast', lo: -50, hi: 50, step: 15, reg: 0.06 },
  highlights: { key: 'highlights', lo: -100, hi: 60, step: 25, reg: 0.05 },
  shadows: { key: 'shadows', lo: -60, hi: 100, step: 25, reg: 0.05 },
  whites: { key: 'whites', lo: -60, hi: 60, step: 15, reg: 0.06 },
  blacks: { key: 'blacks', lo: -60, hi: 60, step: 15, reg: 0.06 },
  saturation: { key: 'saturation', lo: -35, hi: 40, step: 10, reg: 0.04 },
  // Gain wheel (highlights color) for casts stronger than temperature / tint reach.
  gx: { key: 'gx', lo: -0.6, hi: 0.6, step: 0.15, reg: 0.4 },
  gy: { key: 'gy', lo: -0.6, hi: 0.6, step: 0.15, reg: 0.4 },
};

/** Candidate vector -> clip adjust (rounded like compose.ts rounds before baking). */
function toAdjust(base: ClipAdjust, vars: Var[], x: number[]): ClipAdjust {
  const a: ClipAdjust = { ...DEFAULT_ADJUST, ...base };
  let gx: number | null = null, gy: number | null = null;
  vars.forEach((v, i) => {
    if (v.key === 'gx') gx = Math.round(x[i] * 100) / 100;
    else if (v.key === 'gy') gy = Math.round(x[i] * 100) / 100;
    else (a as unknown as Record<string, number>)[v.key] = Math.round(x[i]);
  });
  if (gx !== null || gy !== null) {
    const w = { ...DEFAULT_ADJUST.wheels!, ...a.wheels };
    a.wheels = { ...w, highlights: { ...w.highlights, x: gx ?? w.highlights.x, y: gy ?? w.highlights.y } };
  }
  return a;
}

/** Bounded pattern search (coordinate steps that halve when nothing improves). */
function minimize(f: (x: number[]) => number, vars: Var[], x0: number[], maxEvals = 1500): number[] {
  let x = x0.map((v, i) => Math.min(vars[i].hi, Math.max(vars[i].lo, v)));
  let fx = f(x);
  const step = vars.map((v) => v.step);
  let evals = 1;
  while (evals < maxEvals) {
    let improved = false;
    for (let i = 0; i < vars.length; i++) {
      for (const dir of [1, -1]) {
        const y = x.slice();
        y[i] = Math.min(vars[i].hi, Math.max(vars[i].lo, x[i] + dir * step[i]));
        if (y[i] === x[i]) continue;
        const fy = f(y);
        evals++;
        if (fy < fx) {
          // Keep going in a direction that works.
          let z = y, fz = fy;
          for (let k = 0; k < 6; k++) {
            const w = z.slice();
            w[i] = Math.min(vars[i].hi, Math.max(vars[i].lo, z[i] + dir * step[i]));
            if (w[i] === z[i]) break;
            const fw = f(w);
            evals++;
            if (fw >= fz) break;
            z = w; fz = fw;
          }
          x = z; fx = fz; improved = true;
          break;
        }
      }
    }
    if (!improved) {
      let tiny = true;
      for (let i = 0; i < step.length; i++) { step[i] /= 2; if (step[i] > vars[i].step / 40) tiny = false; }
      if (tiny) break;
    }
  }
  return x;
}

const reg = (vars: Var[], x: number[]) => vars.reduce((s, v, i) => s + v.reg * (x[i] / (v.key === 'gx' || v.key === 'gy' ? 1 : 100)) ** 2, 0);

/** Fewer samples while searching (speed); the stats still hold. */
function thin(s: Samples, max = 2500): Samples {
  if (s.n <= max) return s;
  const k = s.n / max;
  const px = new Float32Array(max * 3);
  for (let i = 0; i < max; i++) { const j = Math.floor(i * k); px.set(s.px.subarray(j * 3, j * 3 + 3), i * 3); }
  return { px, n: max };
}

/** Light stats (luma percentiles, chroma) of graded samples, cheaply. */
function quickStats(s: Samples, fn: (r: number, g: number, b: number, o: Float32Array) => void, neutral: Uint32Array | null) {
  const ys = new Float32Array(s.n);
  const c = new Float32Array(3), lab = new Float32Array(3);
  let sC = 0, sL = 0, sA = 0, sB = 0, sL2 = 0;
  for (let i = 0; i < s.n; i++) {
    fn(s.px[i * 3], s.px[i * 3 + 1], s.px[i * 3 + 2], c);
    ys[i] = lumaOf(c[0], c[1], c[2]);
    oklab(c[0], c[1], c[2], lab);
    sL += lab[0]; sL2 += lab[0] * lab[0]; sA += lab[1]; sB += lab[2]; sC += Math.hypot(lab[1], lab[2]);
  }
  let nr = 0, ng = 0, nb = 0, spread = 0;
  if (neutral) {
    for (const i of neutral) {
      fn(s.px[i * 3], s.px[i * 3 + 1], s.px[i * 3 + 2], c);
      const r = toLinear(c[0]), g = toLinear(c[1]), b = toLinear(c[2]);
      nr += r; ng += g; nb += b;
      // Each gray pixel on its own: a fix that only works on average (warm highlights, cool shadows) still counts as wrong.
      const m = Math.max(0.02, (r + g + b) / 3);
      spread += ((r - g) ** 2 + (b - g) ** 2) / (m * m);
    }
    spread /= Math.max(1, neutral.length);
  }
  ys.sort();
  const p = (q: number) => ys[Math.min(s.n - 1, Math.round(q * (s.n - 1)))];
  const n = Math.max(1, s.n);
  const L = sL / n;
  return { y02: p(0.02), y50: p(0.5), y98: p(0.98), C: sC / n, L, Lsd: Math.sqrt(Math.max(0, sL2 / n - L * L)), a: sA / n, b: sB / n, neutral: [nr, ng, nb] as [number, number, number], spread };
}

/** Share of gray / white area needed before Auto color changes the white balance. */
export const WB_MIN_NEUTRAL = 0.03;

export interface AutoColorResult {
  adjust: ClipAdjust;
  /** Before / after numbers for the UI and for checks. */
  report: {
    neutralFrac: number;
    /** False when the picture had too little gray area to judge the white balance (left as shot). */
    whiteBalanced: boolean;
    neutralBefore: [number, number, number];
    neutralAfter: [number, number, number];
    lumaBefore: [number, number, number]; // y02, y50, y98
    lumaAfter: [number, number, number];
    chromaBefore: number;
    chromaAfter: number;
  };
}

/** sRGB mean of a subset of graded samples (for reports). */
function neutralMean(s: Samples, idx: Uint32Array, fn?: (r: number, g: number, b: number, o: Float32Array) => void): [number, number, number] {
  const c = new Float32Array(3);
  let r = 0, g = 0, b = 0;
  for (const i of idx) {
    if (fn) fn(s.px[i * 3], s.px[i * 3 + 1], s.px[i * 3 + 2], c); else c.set(s.px.subarray(i * 3, i * 3 + 3));
    r += c[0]; g += c[1]; b += c[2];
  }
  const k = Math.max(1, idx.length);
  return [r / k, g / k, b / k];
}

/**
 * Auto color: white balance from the neutral areas, exposure and contrast
 * brought into a healthy range, a gentle saturation correction. `samples` are
 * the clip's source pixels (with its filter LUT already applied, if any).
 * `base` keeps the clip's other settings (curves, HSL, ...).
 */
export function solveAutoColor(samples: Samples, base: ClipAdjust = DEFAULT_ADJUST, opts: { strength?: number } = {}): AutoColorResult {
  const strength = opts.strength ?? 1;
  const s = thin(samples);
  const neutrals = findNeutrals(s);
  // White balance only when the picture has enough gray / white area to trust; otherwise leave the color as shot.
  const confident = neutrals.frac >= WB_MIN_NEUTRAL;
  const nIdx = confident && neutrals.idx.length ? neutrals.idx : null;
  // Start from the clip with the solved fields at zero: Auto is repeatable.
  const start: ClipAdjust = { ...DEFAULT_ADJUST, ...base };
  for (const k of SOLVED_KEYS) (start as unknown as Record<string, number>)[k] = 0;
  start.wheels = { ...DEFAULT_ADJUST.wheels!, ...start.wheels, highlights: { ...(start.wheels?.highlights ?? { x: 0, y: 0, l: 0 }), x: 0, y: 0 } };
  const src = quickStats(s, (r, g, b, o) => { o[0] = r; o[1] = g; o[2] = b; }, nIdx);

  // Targets.
  let t50 = src.y50 + (0.36 - src.y50) * 0.6 * strength;
  if (src.y98 > 0.99) t50 = Math.min(t50, src.y50 - 0.06 * strength); // clipped: bring it down
  const t98 = src.y98 < 0.9 ? src.y98 + (0.9 - src.y98) * strength : src.y98 > 0.965 ? src.y98 + (0.955 - src.y98) * strength : src.y98;
  const t02 = src.y02 > 0.07 ? src.y02 + (0.04 - src.y02) * strength : src.y02 < 0.01 ? src.y02 + (0.015 - src.y02) * strength : src.y02;
  // Chroma measured after white balance only, then nudged toward a natural level.
  const wbW = 400;
  const gray = (n: [number, number, number]) => {
    const m = (n[0] + n[1] + n[2]) / 3;
    return m > 1e-5 ? ((n[0] - n[1]) ** 2 + (n[2] - n[1]) ** 2) / (m * m) : 0;
  };

  // Stage 1: white balance (temperature, tint, then the gain wheel for what's left).
  const wbVars = [VARS.temperature, VARS.tint];
  const wbCost = (vars: Var[]) => (x: number[]) => {
    const fn = makeAdjust(adjustParams(toAdjust(start, vars, x)));
    const q = quickStats(s, fn, nIdx);
    return (gray(q.neutral) + 0.5 * q.spread) * wbW + reg(vars, x);
  };
  let vars: Var[] = [];
  let x0: number[] = [];
  let wb = start;
  if (nIdx) {
    let wbX = minimize(wbCost(wbVars), wbVars, [0, 0], 400);
    wb = toAdjust(start, wbVars, wbX);
    vars = [...wbVars];
    x0 = wbX;
    const resid = gray(quickStats(s, makeAdjust(adjustParams(wb)), nIdx).neutral);
    if (resid > 0.0015) {
      vars = [...wbVars, VARS.gx, VARS.gy];
      wbX = minimize(wbCost(vars), vars, [...wbX, 0, 0], 600);
      wb = toAdjust(start, vars, wbX);
      x0 = wbX;
    }
  }
  const afterWb = quickStats(s, makeAdjust(adjustParams(wb)), null);
  const tC = afterWb.C < 0.07 ? afterWb.C + (0.07 - afterWb.C) * 0.35 * strength : afterWb.C > 0.16 ? afterWb.C + (0.14 - afterWb.C) * 0.5 * strength : afterWb.C;

  // Stage 2: light (white balance re-solved with it, pinned by its term).
  const all = [...vars, VARS.exposure, VARS.contrast, VARS.highlights, VARS.shadows, VARS.whites, VARS.blacks];
  const xAll = [...x0, 0, 0, 0, 0, 0, 0];
  const cost = (x: number[]) => {
    const fn = makeAdjust(adjustParams(toAdjust(start, all, x)));
    const q = quickStats(s, fn, nIdx);
    const wbErr = nIdx ? (gray(q.neutral) + 0.5 * q.spread) * wbW : 0;
    return wbErr
      + 40 * (q.y50 - t50) ** 2 + 25 * (q.y98 - t98) ** 2 + 25 * (q.y02 - t02) ** 2
      + reg(all, x);
  };
  const best = minimize(cost, all, xAll, 1800);
  const lit = toAdjust(start, all, best);
  // Stage 3: saturation alone, toward a natural colorfulness.
  const satVar = [VARS.saturation];
  const sat = minimize((x) => {
    const q = quickStats(s, makeAdjust(adjustParams(toAdjust(lit, satVar, x))), null);
    return 200 * (q.C - tC) ** 2 + reg(satVar, x);
  }, satVar, [0], 120);
  const adjust = toAdjust(lit, satVar, sat);

  const fn = makeAdjust(adjustParams(adjust));
  const after = quickStats(s, fn, null);
  return {
    adjust,
    report: {
      neutralFrac: neutrals.frac,
      whiteBalanced: !!nIdx,
      neutralBefore: neutralMean(s, neutrals.idx),
      neutralAfter: neutralMean(s, neutrals.idx, fn),
      lumaBefore: [src.y02, src.y50, src.y98],
      lumaAfter: [after.y02, after.y50, after.y98],
      chromaBefore: src.C,
      chromaAfter: after.C,
    },
  };
}

export interface MatchColorResult {
  adjust: ClipAdjust;
  /** Average color difference to the reference (Oklab x100) before and after. */
  before: number;
  after: number;
  reference: ColorStats;
  result: ColorStats;
}

/**
 * Match color: adjust a clip so its color statistics (lightness level and
 * spread, overall cast, white point, colorfulness) follow a reference picture.
 * `samples` = the clip's source pixels; `reference` = the reference picture as
 * it looks in the edit (its own adjustments applied).
 */
export function solveMatchColor(samples: Samples, reference: Samples, base: ClipAdjust = DEFAULT_ADJUST): MatchColorResult {
  const s = thin(samples);
  const ref = colorStats(reference);
  const refY = colorStats(reference);
  const start: ClipAdjust = { ...DEFAULT_ADJUST, ...base };
  for (const k of SOLVED_KEYS) (start as unknown as Record<string, number>)[k] = 0;
  start.wheels = { ...DEFAULT_ADJUST.wheels!, ...start.wheels, highlights: { ...(start.wheels?.highlights ?? { x: 0, y: 0, l: 0 }), x: 0, y: 0 } };

  const all = [VARS.temperature, VARS.tint, VARS.gx, VARS.gy, VARS.exposure, VARS.contrast, VARS.highlights, VARS.shadows, VARS.whites, VARS.blacks, { ...VARS.saturation, lo: -60, hi: 60 }];
  // White point of the candidate needs the bright pixels: recompute with full stats only at the end; here approximate with means.
  const hiIdx = (() => {
    const ys = new Float32Array(s.n);
    for (let i = 0; i < s.n; i++) ys[i] = lumaOf(s.px[i * 3], s.px[i * 3 + 1], s.px[i * 3 + 2]);
    const cut = Float32Array.from(ys).sort()[Math.floor(s.n * 0.8)] ?? 1;
    const idx: number[] = [];
    for (let i = 0; i < s.n; i++) if (ys[i] >= cut && ys[i] < 0.985) idx.push(i);
    return Uint32Array.from(idx);
  })();
  const lab = new Float32Array(3), nlab = new Float32Array(3);
  // When both pictures have gray / white areas, their grays must end up the same color too (the light's white point).
  const refN = findNeutrals(reference), tgtN = findNeutrals(s);
  const useN = refN.frac >= WB_MIN_NEUTRAL && tgtN.frac >= WB_MIN_NEUTRAL;
  const refNLab = oklab(...refN.rgb, new Float32Array(3));
  const lin2s = (v: number) => Math.pow(Math.max(0, v), 1 / 2.2);
  const cost = (x: number[]) => {
    const fn = makeAdjust(adjustParams(toAdjust(start, all, x)));
    const q = quickStats(s, fn, hiIdx);
    const k = Math.max(1, hiIdx.length);
    const hl = [q.neutral[0] / k, q.neutral[1] / k, q.neutral[2] / k].map(lin2s);
    oklab(hl[0], hl[1], hl[2], lab);
    let nErr = 0;
    if (useN) {
      const m = neutralMean(s, tgtN.idx, fn);
      oklab(m[0], m[1], m[2], nlab);
      nErr = 400 * ((nlab[1] - refNLab[1]) ** 2 + (nlab[2] - refNLab[2]) ** 2);
    }
    return 60 * (q.L - ref.L) ** 2 + 40 * (q.Lsd - ref.Lsd) ** 2
      + 15 * (q.y02 - refY.y02) ** 2 + 15 * (q.y98 - refY.y98) ** 2
      + 400 * ((q.a - ref.a) ** 2 + (q.b - ref.b) ** 2)
      + 150 * ((lab[1] - ref.hiA) ** 2 + (lab[2] - ref.hiB) ** 2)
      + 120 * (q.C - ref.C) ** 2
      + nErr
      + reg(all, x) * 0.3;
  };
  const best = minimize(cost, all, all.map(() => 0), 2500);
  const adjust = toAdjust(start, all, best);
  const srcStats = colorStats(mapSamples(s, makeAdjust(adjustParams(start))));
  const result = colorStats(mapSamples(s, makeAdjust(adjustParams(adjust))));
  const d = (a: ColorStats) => 100 * Math.hypot(a.L - ref.L, a.a - ref.a, a.b - ref.b);
  return { adjust, before: d(srcStats), after: d(result), reference: ref, result };
}

export { meanLinear };
