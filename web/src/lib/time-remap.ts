// Time keyframes (docs/FX.md): turning them on and off without changing the picture, and the edits
// the Speed tab and the tools make to them. All pure but mediaLength. kf.time holds source seconds at clip-local seconds.

import { editor } from './editor';
import { ease, keyBezier, keyframeValue, sourceTimeAt, speedAt } from './anim';
import { Bezier, Clip, Keyframe, atSpeed, clipDur, remapped, tidyRemap } from './project';

/** Length of the clip's file, s (Infinity while unknown). */
export const mediaLength = (c: Clip) => editor.get().media.find((m) => m.name === c.media)?.duration || Infinity;

const EPS = 1e-6;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The clip with these time keys; none turns time keyframes off. A clip that had none keeps its length. */
export function withTimeKeys(c: Clip, keys: Keyframe[]): Clip {
  if (!keys.length) return remapOff(c);
  const kf = { ...c.kf, time: [...keys].sort((a, b) => a.t - b.t) };
  return tidyRemap({ ...c, in: 0, out: clipDur(c), speed: 1, curve: null, reverse: false, freeze: false, kf });
}

// ---------------------------------------------------------------- on and off

/** Largest error of a speed curve turned into keys, s of source: far below half a frame. */
const FIT = 0.002;

/** Keys that draw the clip's time map from local time a to b (`b` itself left out). */
function fit(c: Clip, a: number, b: number, depth = 0): Keyframe[] {
  const va = sourceTimeAt(c, a), vb = sourceTimeAt(c, b), h = b - a, dv = vb - va;
  if (Math.abs(dv) < 1e-9) return [{ t: a, v: va, ease: 'linear' }];
  // A cubic with the clip's own speed at both ends.
  const way = c.reverse ? -1 : 1, slope = (t: number) => way * speedAt(c, t);
  const key: Keyframe = { t: a, v: va, ease: 'custom', bez: [1 / 3, (slope(a) * h) / 3 / dv, 2 / 3, 1 - (slope(b) * h) / 3 / dv] };
  const pair = [key, { t: b, v: vb, ease: 'linear' as const }];
  const off = [0.2, 0.35, 0.5, 0.65, 0.8].some((k) => Math.abs(keyframeValue(pair, a + h * k) - sourceTimeAt(c, a + h * k)) > FIT);
  return off && depth < 6 ? [...fit(c, a, a + h / 2, depth + 1), ...fit(c, a + h / 2, b, depth + 1)] : [key];
}

/** The clip with its present speed, curve, reverse or freeze written as time keyframes: it looks the same. */
export function remapOn(c: Clip): Clip {
  if (c.kind !== 'video' || remapped(c)) return c;
  const dur = clipDur(c), end: Keyframe = { t: dur, v: sourceTimeAt(c, dur), ease: 'linear' };
  if (!atSpeed(c) || !c.curve || c.curve.length < 2) return withTimeKeys(c, [{ t: 0, v: sourceTimeAt(c, 0), ease: 'linear' }, end]);
  // One stretch between every two points of the curve.
  const span = c.out - c.in;
  const cuts = c.curve.map((q) => (q.x <= EPS ? 0 : q.x >= 1 - EPS ? dur : edgeTime(c, c.reverse ? c.out - q.x * span : c.in + q.x * span)));
  const keys: Keyframe[] = [];
  for (let i = 1; i < cuts.length; i++) if (cuts[i] - cuts[i - 1] > 1e-4) keys.push(...fit(c, cuts[i - 1], cuts[i]));
  return withTimeKeys(c, [...keys, end]);
}

/** When a clip at its own speed reaches source time `src` (exact, where localTimeOf rounds along a speed curve). */
function edgeTime(c: Clip, src: number): number {
  let lo = 0, hi = clipDur(c);
  for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if ((sourceTimeAt(c, mid) < src) !== c.reverse) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

/** Back to a constant speed from the first to the last frame shown, at the same length. `max`: length of the media. */
export function remapOff(c: Clip, max = Infinity): Clip {
  if (!remapped(c)) return c;
  const { time: _t, ...kf } = c.kf;
  const dur = clipDur(c), a = Math.min(max, sourceTimeAt(c, 0)), b = Math.min(max, sourceTimeAt(c, dur));
  const base: Clip = { ...c, kf, speed: 1, curve: null, reverse: false, freeze: false };
  const speed = Math.abs(b - a) / dur;
  if (speed < 0.01 || !Number.isFinite(speed)) return { ...base, freeze: true, in: a, out: a + dur };
  return { ...base, speed: Math.min(100, speed), reverse: b < a, in: Math.min(a, b), out: Math.max(a, b) };
}

// ---------------------------------------------------------------- editing keys

/** Cut a bezier at x: the two parts, each stretched to 0..1 again. */
function cutBezier(b: Bezier, x: number): { left: Bezier; right: Bezier; y: number } | null {
  const at = (p1: number, p2: number, t: number) => 3 * (1 - t) * (1 - t) * t * p1 + 3 * (1 - t) * t * t * p2 + t * t * t;
  let lo = 0, hi = 1;
  for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (at(b[0], b[2], mid) < x) lo = mid; else hi = mid; }
  const t = (lo + hi) / 2, mix = (p: number, q: number) => p + (q - p) * t;
  const cut = (p1: number, p2: number) => {
    const a = mix(0, p1), m = mix(p1, p2), e = mix(p2, 1), l2 = mix(a, m), r1 = mix(m, e);
    return { l1: a, l2, mid: mix(l2, r1), r1, r2: e };
  };
  const X = cut(b[0], b[2]), Y = cut(b[1], b[3]);
  if (Math.abs(Y.mid) < 1e-6 || Math.abs(1 - Y.mid) < 1e-6) return null; // a part that ends where it began can't be stretched
  return {
    y: Y.mid,
    left: [X.l1 / X.mid, Y.l1 / Y.mid, X.l2 / X.mid, Y.l2 / Y.mid],
    right: [(X.r1 - X.mid) / (1 - X.mid), (Y.r1 - Y.mid) / (1 - Y.mid), (X.r2 - X.mid) / (1 - X.mid), (Y.r2 - Y.mid) / (1 - Y.mid)],
  };
}

/** The keys with one more at time t, the motion between them unchanged. */
export function insertKey(keys: Keyframe[], t: number, near = 1e-3): Keyframe[] {
  if (keys.some((k) => Math.abs(k.t - t) < near)) return keys;
  const v = keyframeValue(keys, t);
  const i = keys.findIndex((k) => k.t > t) - 1; // the key before
  if (i === -1) return [{ t, v, ease: 'linear' }, ...keys];
  if (i < 0) return [...keys, { t, v, ease: 'linear' }];
  const a = keys[i], b = keys[i + 1];
  if (a.ease === 'hold' || a.ease === 'linear' || Math.abs(b.v - a.v) < 1e-9) return [...keys.slice(0, i + 1), { t, v, ease: a.ease === 'hold' ? 'hold' : 'linear' }, ...keys.slice(i + 1)];
  if (a.ease === 'inout') {
    // Smooth is an ease in and an ease out put together: written as those two it can be cut exactly.
    const mid = (a.t + b.t) / 2;
    const two: Keyframe[] = [...keys.slice(0, i), { t: a.t, v: a.v, ease: 'in' }, { t: mid, v: a.v + (b.v - a.v) * ease('inout', 0.5), ease: 'out' }, ...keys.slice(i + 1)];
    return insertKey(two, t, near);
  }
  const cut = cutBezier(keyBezier(a)!, (t - a.t) / (b.t - a.t));
  const { bez: _b, ...rest } = a;
  return [
    ...keys.slice(0, i), cut ? { ...rest, ease: 'custom', bez: cut.left } : { ...rest, ease: 'linear' },
    cut ? { t, v, ease: 'custom', bez: cut.right } : { t, v, ease: 'linear' }, ...keys.slice(i + 1),
  ];
}

/** A key at clip-local time `local`, the picture unchanged. */
export function addTimeKey(c: Clip, local: number): Clip {
  const on = remapOn(c);
  return withTimeKeys(on, insertKey(on.kf.time, local));
}

/** From clip-local time `local` on the clip runs at `speed`: 0 holds that frame, below 0 plays backwards. `max`: length of the media. */
export function playFrom(c: Clip, local: number, speed: number, max = Infinity): Clip {
  const on = remapOn(c), dur = clipDur(on), v = Math.min(max, sourceTimeAt(on, local));
  const keys: Keyframe[] = [...insertKey(on.kf.time, local).filter((k) => k.t < local - 1e-3), { t: local, v, ease: 'linear' }];
  if (dur - local > 1e-3) {
    const end = clamp(v + (dur - local) * speed, 0, max);
    // The media ends before the clip does: hold its last (or first) frame from there.
    const at = speed ? local + (end - v) / speed : dur;
    if (at > local + 1e-3 && at < dur - 1e-3) keys.push({ t: at, v: end, ease: 'linear' });
    keys.push({ t: dur, v: end, ease: 'linear' });
  }
  return withTimeKeys(on, keys);
}

/** Every time key moved by `ds` source seconds (a slip). */
export const slipTime = (c: Clip, ds: number): Clip => ({ ...c, kf: { ...c.kf, time: c.kf.time.map((k) => ({ ...k, v: k.v + ds })) } });

