// Few keyframes instead of many: a curve sampled on every frame becomes the
// smallest set of keyframes (linear, hold, named or custom bezier eases) that
// stays within `tolerance` of every sample. Sudden jumps stay on their frame.

import { cubicBezier, ease as easeAt, keyframeValue } from '../anim';
import type { Bezier, Ease, Keyframe } from '../project';

export interface Sample { t: number; v: number }

const NAMED: Ease[] = ['linear', 'in', 'out', 'inout'];
/** Points used while searching for a curve; the result is checked against all of them. */
const SEARCH_POINTS = 28;

/** Is the step from sample i to i + 1 a jump, not part of a movement? It must stand out from the steps around it. */
function jumpFlags(s: Sample[], tol: number): boolean[] {
  const d = s.slice(1).map((x, i) => x.v - s[i].v);
  return d.map((x, i) => {
    const a = Math.abs(x);
    if (a <= 4 * tol) return false;
    const around: number[] = [];
    for (let j = Math.max(0, i - 3); j <= Math.min(d.length - 1, i + 3); j++) if (j !== i) around.push(Math.abs(d[j]));
    around.sort((p, q) => p - q);
    if (a <= 4 * (around[around.length >> 1] ?? 0)) return false;
    // Next to a step the same way that is almost as big it is the start or end of a fast movement.
    for (const j of [i - 1, i + 1]) if (d[j] !== undefined && d[j] * x > 0 && a < 2.5 * Math.abs(d[j])) return false;
    return true;
  });
}

/** Curve parameter of each x for handles x1, x2 (x rises, so the last answer is a good first guess). */
function paramsFor(xs: number[], x1: number, x2: number, out: Float64Array) {
  let t = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    let lo = 0, hi = 1;
    for (let k = 0; k < 24; k++) {
      const m = 1 - t, e = 3 * m * m * t * x1 + 3 * m * t * t * x2 + t * t * t - x;
      if (Math.abs(e) < 1e-7) break;
      if (e < 0) lo = t; else hi = t;
      const d = 3 * m * m * x1 + 6 * m * t * (x2 - x1) + 3 * t * t * (1 - x2);
      const n = d > 1e-9 ? t - e / d : -1;
      t = n > lo && n < hi ? n : (lo + hi) / 2;
    }
    out[i] = t;
  }
}

/** Best y handles for given x handles (least squares), and how far off the curve is at worst. */
function solveY(xs: number[], ys: number[], x1: number, x2: number, ts: Float64Array): { err: number; bez: Bezier } {
  paramsFor(xs, x1, x2, ts);
  let aa = 0, ab = 0, bb = 0, ay = 0, by = 0;
  for (let i = 0; i < xs.length; i++) {
    const t = ts[i], m = 1 - t, a = 3 * m * m * t, b = 3 * m * t * t, r = ys[i] - t * t * t;
    aa += a * a; ab += a * b; bb += b * b; ay += a * r; by += b * r;
  }
  const det = aa * bb - ab * ab;
  let y1 = 1 / 3, y2 = 2 / 3;
  if (det > 1e-12) { y1 = (ay * bb - by * ab) / det; y2 = (by * aa - ay * ab) / det; } else if (aa > 1e-12) y1 = y2 = (ay + by) / (aa + 2 * ab + bb);
  // Handles far outside the graph are hard to grab in the curve editor.
  y1 = Math.min(2, Math.max(-1, y1)); y2 = Math.min(2, Math.max(-1, y2));
  let err = 0;
  for (let i = 0; i < xs.length; i++) {
    const t = ts[i], m = 1 - t;
    err = Math.max(err, Math.abs(3 * m * m * t * y1 + 3 * m * t * t * y2 + t * t * t - ys[i]));
  }
  return { err, bez: [x1, y1, x2, y2] };
}

/** An ease from sample i to j that keeps every sample between them within tol, or null. */
function fitSegment(s: Sample[], i: number, j: number, tol: number): { ease: Ease; bez?: Bezier } | null {
  if (j - i < 2) return { ease: 'linear' };
  const a = s[i], b = s[j], span = b.t - a.t, dv = b.v - a.v;
  const near = (f: (x: number) => number) => {
    for (let k = i + 1; k < j; k++) if (Math.abs(a.v + dv * f((s[k].t - a.t) / span) - s[k].v) > tol) return false;
    return true;
  };
  for (const e of NAMED) if (near((x) => easeAt(e, x))) return { ease: e };
  if (Math.abs(dv) < 1e-9) return null;
  const n = Math.min(SEARCH_POINTS, j - i - 1), xs: number[] = [], ys: number[] = [];
  for (let k = 0; k < n; k++) {
    const q = s[i + 1 + Math.round((k * (j - i - 2)) / Math.max(1, n - 1))];
    xs.push((q.t - a.t) / span); ys.push((q.v - a.v) / dv);
  }
  const goal = tol / Math.abs(dv), ts = new Float64Array(n);
  let best = { err: Infinity, bez: [0, 0, 1, 1] as Bezier };
  const attempt = (x1: number, x2: number) => {
    const r = solveY(xs, ys, Math.min(1, Math.max(0, x1)), Math.min(1, Math.max(0, x2)), ts);
    if (r.err < best.err) { best = r; return true; }
    return false;
  };
  for (const x1 of [0.02, 0.2, 0.4, 0.65, 0.95]) for (const x2 of [0.05, 0.35, 0.6, 0.8, 0.98]) attempt(x1, x2);
  if (best.err > goal * 25) return null;
  for (let step = 0.12; step > 0.002 && best.err > goal * 0.6;) {
    const [x1, , x2] = best.bez;
    let moved = false;
    for (const [p, q] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) if (attempt(x1 + p * step, x2 + q * step)) { moved = true; break; }
    if (!moved) step /= 2;
  }
  if (best.err > goal * 1.02) return null;
  const bez = best.bez.map((x) => Math.round(x * 1e4) / 1e4) as Bezier;
  return near((x) => cubicBezier(bez, x)) ? { ease: 'custom', bez } : null;
}

/**
 * The fewest keyframes that follow the samples: at every sample the result is within
 * `tolerance` (in the value's own units). Samples are {t, v} in any order, one per moment.
 */
export function fitKeyframes(samples: Sample[], tolerance: number): Keyframe[] {
  const tol = Math.max(1e-9, tolerance);
  const s = [...new Map(samples.filter((x) => Number.isFinite(x.t) && Number.isFinite(x.v)).map((x) => [x.t, x])).values()].sort((a, b) => a.t - b.t);
  if (!s.length) return [];
  if (s.every((x) => Math.abs(x.v - s[0].v) <= tol)) return [{ t: s[0].t, v: s[0].v, ease: 'linear' }];
  const jumps = jumpFlags(s, tol), last = s.length - 1, keys: Keyframe[] = [];
  let i = 0;
  while (i < last) {
    let wall = i;
    while (wall < last && !jumps[wall]) wall++; // the next jump: no segment crosses it
    let flat = i;
    while (flat < wall && Math.abs(s[flat + 1].v - s[i].v) <= tol) flat++;
    if (wall < last && flat === wall) { keys.push({ ...s[i], ease: 'hold' }); i = wall + 1; continue; }
    // The longest piece one ease can follow.
    let to = i + 1, fit = fitSegment(s, i, to, tol)!;
    const whole = fitSegment(s, i, wall, tol);
    if (whole) { to = wall; fit = whole; }
    else {
      let hi = wall;
      while (hi - to > 1) {
        const mid = (to + hi) >> 1, f = fitSegment(s, i, mid, tol);
        if (f) { to = mid; fit = f; } else hi = mid;
      }
      // A flat stretch is a better place to stop than somewhere on the way out of it.
      if (flat > i + 2 && to < flat + 3) { to = flat; fit = fitSegment(s, i, flat, tol) ?? { ease: 'hold' }; }
    }
    keys.push({ ...s[i], ...fit });
    i = to;
  }
  keys.push({ ...s[last], ease: 'linear' });
  // A flat end needs one key, not two.
  while (keys.length > 1 && Math.abs(keys[keys.length - 1].v - keys[keys.length - 2].v) < 1e-9 && keys[keys.length - 2].ease !== 'custom') keys.pop();
  return keys;
}

/** Largest distance between keyframes and samples. */
export const fitError = (keys: Keyframe[], samples: Sample[]) => samples.reduce((m, x) => Math.max(m, Math.abs(keyframeValue(keys, x.t) - x.v)), 0);

/** Fewer keyframes for an animation that already exists: sampled on every frame (and on its keys), then fitted. */
export function simplifyKeyframes(keys: Keyframe[], tolerance: number, fps: number): Keyframe[] {
  if (keys.length < 3) return keys;
  const t0 = keys[0].t, t1 = keys[keys.length - 1].t, at = new Set(keys.map((k) => k.t));
  // Whole frames, but not right next to a key.
  for (let f = Math.ceil(t0 * fps); f / fps < t1; f++) if (!keys.some((k) => Math.abs(k.t - f / fps) < 0.25 / fps)) at.add(f / fps);
  const out = fitKeyframes([...at].map((t) => ({ t, v: keyframeValue(keys, t) })), tolerance);
  return out.length < keys.length ? out : keys;
}
