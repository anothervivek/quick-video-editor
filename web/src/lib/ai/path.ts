// Turning dense per-frame motion (tracking, reframing) into a few keyframes
// the user can still adjust.

import type { Keyframe } from '../project';

export interface Sample { t: number; v: number[] } // time + one value per channel

/** Zero-phase exponential smoothing (forward then backward), per channel. k: 0..1 (1 = none). */
export function smoothSamples(s: Sample[], k: number): Sample[] {
  if (s.length < 3 || k >= 1) return s;
  const out = s.map((x) => ({ t: x.t, v: [...x.v] }));
  for (let ch = 0; ch < out[0].v.length; ch++) {
    for (let i = 1; i < out.length; i++) out[i].v[ch] = out[i - 1].v[ch] + (out[i].v[ch] - out[i - 1].v[ch]) * k;
    for (let i = out.length - 2; i >= 0; i--) out[i].v[ch] = out[i + 1].v[ch] + (out[i].v[ch] - out[i + 1].v[ch]) * k;
  }
  return out;
}

/**
 * Ramer-Douglas-Peucker on a multi-channel path: keeps the samples needed so
 * linear interpolation stays within `tol[ch]` of every sample.
 */
export function simplify(s: Sample[], tol: number[]): Sample[] {
  if (s.length <= 2) return s;
  const keep = new Uint8Array(s.length);
  keep[0] = 1; keep[s.length - 1] = 1;
  const stack: [number, number][] = [[0, s.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1, wi = -1;
    for (let i = a + 1; i < b; i++) {
      const k = (s[i].t - s[a].t) / Math.max(1e-9, s[b].t - s[a].t);
      let e = 0;
      for (let ch = 0; ch < tol.length; ch++) {
        const lin = s[a].v[ch] + (s[b].v[ch] - s[a].v[ch]) * k;
        e = Math.max(e, Math.abs(s[i].v[ch] - lin) / Math.max(1e-9, tol[ch]));
      }
      if (e > worst) { worst = e; wi = i; }
    }
    if (worst > 1 && wi > 0) { keep[wi] = 1; stack.push([a, wi], [wi, b]); }
  }
  return s.filter((_, i) => keep[i]);
}

/**
 * Linear keyframes for one channel from simplified samples. The samples are
 * already smooth (eased starts and stops), and dense enough that straight
 * pieces between them follow that curve.
 */
export function toKeyframes(s: Sample[], ch: number, round: (v: number) => number): Keyframe[] {
  const keys: Keyframe[] = s.map((x) => ({ t: Math.round(x.t * 1000) / 1000, v: round(x.v[ch]), ease: 'linear' as const }));
  // Drop keys between two equal neighbours with the same value (they add nothing).
  return keys.filter((k, i) => i === 0 || i === keys.length - 1 || !(keys[i - 1].v === k.v && keys[i + 1].v === k.v));
}

/** Replace a clip's keys for `path` inside [t0, t1] (clip-local seconds) with `keys`. */
export function mergeKeys(old: Keyframe[] | undefined, keys: Keyframe[], t0: number, t1: number): Keyframe[] {
  const outside = (old ?? []).filter((k) => k.t < t0 - 1e-3 || k.t > t1 + 1e-3);
  return [...outside, ...keys].sort((a, b) => a.t - b.t);
}
