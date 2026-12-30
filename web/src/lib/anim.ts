// Everything that changes over a clip's lifetime, as pure functions of the
// clip and the time since it started (timeline seconds):
//   - time map: timeline -> source time (speed, speed curves, reverse, freeze, time keyframes)
//   - keyframes: any numeric clip property by path ('x', 'mask.feather', ...)
//   - preset animations: in / out / loop (see animations.ts)
// The preview and the export both resolve clips through here, so they agree.

import { Bezier, Clip, Ease, EffectRef, Keyframe, atSpeed, avgSpeed, clipDur, remapped, clockAt, withClock } from './project';
import { ANIMATIONS, AnimOffset, NO_OFFSET } from './animations';

// ---------------------------------------------------------------- easing

/** y of a CSS-style cubic bezier (0,0)-(x1,y1)-(x2,y2)-(1,1) at x (0..1). */
export function cubicBezier(b: Bezier, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const [x1, y1, x2, y2] = b;
  const bx = (t: number) => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const by = (t: number) => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
  const dx = (t: number) => 3 * (1 - t) * (1 - t) * x1 + 6 * (1 - t) * t * (x2 - x1) + 3 * t * t * (1 - x2);
  // Newton first, bisection if it stalls (x1/x2 are clamped to 0..1, so bx is monotonic).
  let t = x;
  for (let i = 0; i < 8; i++) {
    const err = bx(t) - x;
    if (Math.abs(err) < 1e-6) return by(t);
    const d = dx(t);
    if (Math.abs(d) < 1e-6) break;
    t = Math.min(1, Math.max(0, t - err / d));
  }
  let lo = 0, hi = 1;
  t = x;
  for (let i = 0; i < 40; i++) {
    const v = bx(t);
    if (Math.abs(v - x) < 1e-7) break;
    if (v < x) lo = t; else hi = t;
    t = (lo + hi) / 2;
  }
  return by(t);
}

export function ease(e: Ease, x: number, bez?: Bezier): number {
  switch (e) {
    case 'in': return x * x * x;
    case 'out': return 1 - Math.pow(1 - x, 3);
    case 'inout': return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case 'hold': return 0;
    case 'custom': return bez ? cubicBezier(bez, x) : x;
    default: return x;
  }
}

export const EASES: { value: Ease; label: string }[] = [
  { value: 'linear', label: 'Linear' },
  { value: 'inout', label: 'Smooth' },
  { value: 'in', label: 'Ease in' },
  { value: 'out', label: 'Ease out' },
  { value: 'hold', label: 'Hold' },
];

/**
 * Bezier handles that draw each named ease (exact for linear/in/out, close for
 * smooth), so the curve editor can show handles for every segment and turn a
 * named ease into a custom one when a handle is dragged.
 */
export const EASE_BEZIER: Record<Exclude<Ease, 'hold' | 'custom'>, Bezier> = {
  linear: [1 / 3, 1 / 3, 2 / 3, 2 / 3],
  in: [1 / 3, 0, 2 / 3, 0],
  out: [1 / 3, 1, 2 / 3, 1],
  inout: [0.65, 0, 0.35, 1],
};

/** The bezier a keyframe's segment uses (named eases mapped to theirs), or null for hold. */
export function keyBezier(k: Keyframe): Bezier | null {
  if (k.ease === 'hold') return null;
  if (k.ease === 'custom') return k.bez ?? EASE_BEZIER.linear;
  return EASE_BEZIER[k.ease] ?? EASE_BEZIER.linear;
}

// ---------------------------------------------------------------- time map

const curveTables = new WeakMap<object, Float64Array>();
const TABLE_N = 256;

/** Cumulative timeline time (as a fraction of the clip) at N+1 evenly spaced source positions. */
function curveTable(pts: { x: number; y: number }[]): Float64Array {
  let t = curveTables.get(pts);
  if (t) return t;
  t = new Float64Array(TABLE_N + 1);
  const speedAt = (u: number) => {
    let i = 1;
    while (i < pts.length - 1 && pts[i].x < u) i++;
    const a = pts[i - 1], b = pts[i];
    const k = b.x > a.x ? Math.min(1, Math.max(0, (u - a.x) / (b.x - a.x))) : 0;
    return Math.max(0.01, a.y + (b.y - a.y) * k);
  };
  let acc = 0;
  for (let i = 1; i <= TABLE_N; i++) {
    const u0 = (i - 1) / TABLE_N, u1 = i / TABLE_N;
    acc += (1 / speedAt(u0) + 1 / speedAt(u1)) / 2 / TABLE_N;
    t[i] = acc;
  }
  for (let i = 1; i <= TABLE_N; i++) t[i] /= acc;
  curveTables.set(pts, t);
  return t;
}

const STEP = 1 / 120; // s over which the speed of time keyframes is measured

/**
 * Source time of a clip with time keyframes. Before the first key and after the last one the picture holds.
 * Only in a transition's extra time, outside the clip, it goes on at the speed it has at that edge,
 * as any other clip does.
 */
function remapTime(c: Clip, local: number): number {
  const keys = c.kf.time, first = keys[0], last = keys[keys.length - 1], end = clipDur(c);
  const speed = (a: number) => Math.max(-16, Math.min(16, (keyframeValue(keys, a + STEP) - keyframeValue(keys, a)) / STEP));
  // On a key it is that key's picture, also when the one before was held until here.
  let v = keys.find((k) => Math.abs(k.t - local) < 1e-6)?.v ?? keyframeValue(keys, local);
  if (local < first.t && Math.abs(first.t) < 1e-3) v += local * speed(first.t);
  else if (local > last.t && Math.abs(last.t - end) < 1e-3 && keys.length > 1) v += (local - end) * speed(last.t - STEP);
  return Math.max(0, v);
}

const spans = new WeakMap<Clip, { from: number; to: number }>();
/** The first and last moment of the source the clip shows. */
export function sourceSpan(c: Clip): { from: number; to: number } {
  if (!remapped(c)) return { from: c.in, to: c.out };
  const hit = spans.get(c);
  if (hit) return hit;
  const n = Math.max(2, Math.ceil(clipDur(c) * 60));
  let from = Infinity, to = -Infinity;
  for (let i = 0; i <= n; i++) { const v = sourceTimeAt(c, (clipDur(c) * i) / n); from = Math.min(from, v); to = Math.max(to, v); }
  const span = { from, to };
  spans.set(c, span);
  return span;
}

/** Instantaneous speed of the clip at `local` timeline seconds (for playbackRate). With time keyframes: below 0 while it runs backwards. */
export function speedAt(c: Clip, local: number): number {
  if (remapped(c)) return (sourceTimeAt(c, local + STEP) - sourceTimeAt(c, local)) / STEP;
  if (c.freeze) return 0;
  const pts = c.curve;
  if (!pts || pts.length < 2) return c.speed || 1;
  const u = sourceProgress(c, local);
  let i = 1;
  while (i < pts.length - 1 && pts[i].x < u) i++;
  const a = pts[i - 1], b = pts[i];
  const k = b.x > a.x ? Math.min(1, Math.max(0, (u - a.x) / (b.x - a.x))) : 0;
  return Math.max(0.01, a.y + (b.y - a.y) * k);
}

/** 0..1 progress through the source span at `local` timeline seconds. */
function sourceProgress(c: Clip, local: number): number {
  const dur = clipDur(c);
  if (dur <= 0) return 0;
  const f = local / dur; // may be outside 0..1 during transitions
  const pts = c.curve;
  if (!pts || pts.length < 2) return f;
  if (f <= 0 || f >= 1) return f;
  const t = curveTable(pts);
  let lo = 0, hi = TABLE_N;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t[mid] < f) lo = mid; else hi = mid; }
  const k = t[hi] > t[lo] ? (f - t[lo]) / (t[hi] - t[lo]) : 0;
  return (lo + k) / TABLE_N;
}

/**
 * Source time (seconds into the ORIGINAL media) shown `local` timeline
 * seconds after the clip starts. For reversed clips this runs from `out` down
 * to `in`; the reversed proxy's own time is `mediaDuration - result`.
 * With time keyframes it can pass the end of the media: whoever reads a frame takes the last one.
 */
export function sourceTimeAt(c: Clip, local: number): number {
  if (c.kind === 'image' || c.kind === 'text' || c.kind === 'sticker' || c.kind === 'effect' || c.kind === 'shader' || c.kind === 'model') return local;
  if (remapped(c)) return remapTime(c, local);
  if (c.freeze) return c.in;
  const span = c.out - c.in;
  const u = sourceProgress(c, local);
  return c.reverse ? c.out - u * span : c.in + u * span;
}

/** Halfway between two source frames the later one shows, in the preview and the export: added (in frames) before rounding. */
export const TIE = 0.02;

/** Timeline seconds after the clip start at which the source reaches `src` (inverse of sourceTimeAt; with time keyframes the first such moment, or the nearest). */
export function localTimeOf(c: Clip, src: number): number {
  if (remapped(c)) {
    const dur = clipDur(c), n = Math.max(16, Math.ceil(dur * 120)), at = (i: number) => sourceTimeAt(c, (dur * i) / n) - src;
    let best = 0, near = Math.abs(at(0)), was = at(0);
    for (let i = 1; i <= n; i++) {
      const v = at(i);
      if (was * v < 0) return (dur * (i - 1 + was / (was - v))) / n;
      if (Math.abs(v) < near) { near = Math.abs(v); best = i; }
      if (!near) break;
      was = v;
    }
    return (dur * best) / n;
  }
  const span = c.out - c.in;
  const u = span > 0 ? (c.reverse ? (c.out - src) / span : (src - c.in) / span) : 0;
  if (!c.curve || c.curve.length < 2) return u * clipDur(c);
  return curveTable(c.curve)[Math.max(0, Math.min(TABLE_N, Math.round(u * TABLE_N)))] * clipDur(c);
}

/** Source span of the first `local` timeline seconds of a clip (for splitting at the playhead). */
export function splitSource(c: Clip, local: number): number {
  return Math.abs(sourceTimeAt(c, local) - (c.reverse ? c.out : c.in));
}

export { avgSpeed };

// ---------------------------------------------------------------- keyframes

export function keyframeValue(keys: Keyframe[], t: number): number {
  if (keys.length === 1 || t <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (t >= last.t - 1e-6) return last.v;
  let i = 1;
  while (keys[i].t <= t + 1e-6) i++; // on a key its own value counts (a hold before it is over)
  const a = keys[i - 1], b = keys[i];
  const k = Math.max(0, t - a.t) / Math.max(1e-6, b.t - a.t);
  return a.v + (b.v - a.v) * ease(a.ease, k, a.bez);
}

export function getPath(obj: unknown, path: string): number | undefined {
  let o = obj as Record<string, unknown> | undefined;
  for (const part of path.split('.')) {
    if (o == null || typeof o !== 'object') return undefined;
    o = o[part] as Record<string, unknown> | undefined;
  }
  return typeof o === 'number' ? o : undefined;
}

/** Parts of a clip that may be missing: a keyframe never brings back a transition or an effect that is gone. */
const OPTIONAL = new Set(['shake', 'transition', 'effect', 'effects', 'model', 'fx']);

/** `obj` with the number at `path` set, e.g. 'mask.feather' or 'effects.0.params.amount'. Lists stay lists. */
export function setPath<T>(obj: T, path: string, v: number): T {
  const dot = path.indexOf('.'), head = dot < 0 ? path : path.slice(0, dot);
  const o = obj as Record<string, unknown>;
  const list = Array.isArray(o);
  if (list && !(Number(head) >= 0 && Number(head) < o.length)) return obj;
  if (dot >= 0 && o[head] == null && (list || OPTIONAL.has(head))) return obj;
  const val = dot < 0 ? v : setPath((o[head] ?? {}) as object, path.slice(dot + 1), v);
  if (!list) return { ...o, [head]: val } as T;
  const out = [...(o as unknown as unknown[])];
  out[Number(head)] = val;
  return out as T;
}

export function hasKeyframes(c: Clip, path?: string): boolean {
  if (!c.kf) return false;
  return path ? (c.kf[path]?.length ?? 0) > 0 : Object.values(c.kf).some((k) => k.length > 0);
}

/** The clip with every keyframed property set to its value at `local` seconds. */
export function applyKeyframes(c: Clip, local: number): Clip {
  if (!c.kf) return c;
  let out = c;
  for (const [path, keys] of Object.entries(c.kf)) if (keys.length && path !== 'time') out = setPath(out, path, keyframeValue(keys, local));
  return out;
}

/** Add or replace a keyframe at `local` (snaps to an existing one within half a frame). */
export function withKeyframe(c: Clip, path: string, local: number, v: number, fps = 30, e: Ease = 'inout'): Record<string, Keyframe[]> {
  const keys = [...(c.kf?.[path] ?? [])];
  const i = keys.findIndex((k) => Math.abs(k.t - local) < 0.5 / fps);
  if (i >= 0) keys[i] = { ...keys[i], v };
  else keys.push({ t: local, v, ease: e });
  keys.sort((a, b) => a.t - b.t);
  return { ...c.kf, [path]: keys };
}

export function withoutKeyframe(c: Clip, path: string, local: number, fps = 30): Record<string, Keyframe[]> {
  const keys = (c.kf?.[path] ?? []).filter((k) => Math.abs(k.t - local) >= 0.5 / fps);
  const kf = { ...c.kf, [path]: keys };
  if (!keys.length) delete kf[path];
  return kf;
}

/** All keyframe times of a clip (clip-local seconds), sorted and de-duplicated. */
export function keyframeTimes(c: Clip): number[] {
  const set = new Set<number>();
  for (const keys of Object.values(c.kf ?? {})) for (const k of keys) set.add(Math.round(k.t * 1000) / 1000);
  return [...set].sort((a, b) => a - b);
}

/**
 * When a keyframed clip is trimmed at its start by `delta` seconds, keep the
 * keyframes at the same place in the picture.
 */
export function shiftKeyframes(kf: Record<string, Keyframe[]>, delta: number): Record<string, Keyframe[]> {
  const out: Record<string, Keyframe[]> = {};
  // A transition stays on the cut, so its keyframes do too.
  for (const [p, keys] of Object.entries(kf)) out[p] = p.startsWith('transition.') ? keys : keys.map((k) => ({ ...k, t: k.t - delta }));
  return out;
}

/** Keyframes without the ones of a path and everything under it ('transition', 'effects.2'). */
export function dropKeyframes(kf: Record<string, Keyframe[]> | undefined, path: string): Record<string, Keyframe[]> {
  return Object.fromEntries(Object.entries(kf ?? {}).filter(([p]) => p !== path && !p.startsWith(path + '.')));
}

/**
 * A clip's effects changed around: `next` lists the effects it had by their place, and new ones.
 * Keyframes go along with their effect, or away with it. Returns the patch for the clip.
 */
export function withEffects(c: Pick<Clip, 'effects' | 'kf'>, next: (number | EffectRef)[]): { effects: EffectRef[]; kf: Record<string, Keyframe[]> } {
  const kf = dropKeyframes(c.kf, 'effects');
  const effects = next.flatMap((x, i): EffectRef[] => {
    if (typeof x !== 'number') return [x];
    for (const [p, keys] of Object.entries(c.kf ?? {})) if (p.startsWith(`effects.${x}.`)) kf[`effects.${i}.${p.slice(`effects.${x}.`.length)}`] = keys;
    return c.effects[x] ? [c.effects[x]] : [];
  });
  return { effects, kf };
}

// ---------------------------------------------------------------- preset animations

/** Smooth noise -1..1, the same for the same seed and time everywhere. */
function drift(x: number, seed: number): number {
  const i = Math.floor(x), f = x - i, k = f * f * f * (f * (f * 6 - 15) + 10);
  const at = (n: number) => { let h = Math.imul(n ^ seed, 0x27d4eb2d); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h ^= h >>> 13; return ((h >>> 0) / 4294967295) * 2 - 1; };
  return at(i) * (1 - k) + at(i + 1) * k;
}
function shakeAt(c: Clip, local: number): Partial<AnimOffset> {
  const s = c.shake!, { time, span } = clockAt(c, local), x = time * (s.speed || 0);
  let seed = 7;
  for (const ch of (c.clock?.id ?? c.id).split('~')[0]) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
  const k = Math.max(0, 1 - ((s.fade ?? 0) / 100) * Math.min(1, Math.max(0, time / Math.max(0.01, span)))) ** 1.5;
  const n = (ch: number) => (drift(x, seed + ch * 101) * 0.75 + drift(x * 2.3 + 40, seed + ch * 307) * 0.35) * k;
  return { dx: n(1) * (s.strength / 100) * 0.08, dy: n(2) * (s.strength / 100) * 0.08, rot: n(3) * ((s.rotation ?? 0) / 100) * 10 };
}

/** Combined in/out/loop and shake offset at `local` seconds. */
export function animOffset(c: Clip, local: number): AnimOffset {
  const dur = clipDur(c);
  const a = c.anim;
  if (!a || (!a.in && !a.out && !a.loop)) return c.shake ? { ...NO_OFFSET, ...shakeAt(c, local) } : NO_OFFSET;
  let o: AnimOffset = { ...NO_OFFSET };
  const add = (p: Partial<AnimOffset>) => {
    o = {
      dx: o.dx + (p.dx ?? 0), dy: o.dy + (p.dy ?? 0),
      scale: o.scale * (p.scale ?? 1), rot: o.rot + (p.rot ?? 0),
      opacity: o.opacity * (p.opacity ?? 1), blur: o.blur + (p.blur ?? 0),
      reveal: Math.min(o.reveal, p.reveal ?? 1), wipe: p.wipe ?? o.wipe, revealStyle: p.revealStyle ?? o.revealStyle,
    };
  };
  if (c.shake) add(shakeAt(c, local));
  if (a.in) {
    const def = ANIMATIONS.find((x) => x.id === a.in!.id);
    const d = Math.min(a.in.dur, dur);
    if (def && d > 0 && local < d) add(def.at(Math.max(0, local / d), 'in'));
  }
  if (a.out) {
    const def = ANIMATIONS.find((x) => x.id === a.out!.id);
    const d = Math.min(a.out.dur, dur);
    if (def && d > 0 && local > dur - d) add(def.at(Math.min(1, (dur - local) / d), 'out'));
  }
  if (a.loop) {
    const def = ANIMATIONS.find((x) => x.id === a.loop!.id);
    if (def) add(def.at(((clockAt(c, local).time * (a.loop.speed || 1)) % 1 + 1) % 1, 'loop'));
  }
  return o;
}

// ---------------------------------------------------------------- splitting

function sliceCurve(pts: { x: number; y: number }[], u0: number, u1: number) {
  const at = (u: number) => {
    let i = 1;
    while (i < pts.length - 1 && pts[i].x < u) i++;
    const a = pts[i - 1], b = pts[i];
    const k = b.x > a.x ? Math.min(1, Math.max(0, (u - a.x) / (b.x - a.x))) : 0;
    return a.y + (b.y - a.y) * k;
  };
  const span = Math.max(1e-6, u1 - u0);
  const inner = pts.filter((p) => p.x > u0 && p.x < u1).map((p) => ({ x: (p.x - u0) / span, y: p.y }));
  return [{ x: 0, y: at(u0) }, ...inner, { x: 1, y: at(u1) }];
}

/**
 * Cut a clip `local` timeline seconds after its start. Speed, speed curves,
 * reverse and keyframes carry over so both halves look exactly as before.
 */
export function splitClip(c: Clip, local: number, rightId: string): [Clip, Clip] {
  const { at = 0, after = 0 } = c.clock ?? {}, id = c.clock?.id ?? c.id;
  const leftAnim = { ...c.anim, out: undefined };
  const rightAnim = { ...c.anim, in: undefined };
  const base = {
    left: withClock({ ...c, fadeOut: 0, anim: leftAnim }, at, after + clipDur(c) - local, id),
    right: withClock({ ...c, id: rightId, start: c.start + local, fadeIn: 0, transition: null, anim: rightAnim, kf: shiftKeyframes(dropKeyframes(c.kf, 'transition'), local) }, at + local, after, id),
  };
  if (remapped(c)) return [{ ...base.left, in: 0, out: local }, { ...base.right, in: 0, out: clipDur(c) - local }];
  if (!atSpeed(c)) {
    return [{ ...base.left, out: c.in + local }, { ...base.right, in: c.in + local }];
  }
  const cut = sourceTimeAt(c, local);
  const span = c.out - c.in;
  let curveL = c.curve, curveR = c.curve;
  if (c.curve && c.curve.length >= 2 && span > 0) {
    const u = c.reverse ? (c.out - cut) / span : (cut - c.in) / span;
    curveL = sliceCurve(c.curve, 0, u);
    curveR = sliceCurve(c.curve, u, 1);
  }
  if (!c.reverse) {
    return [{ ...base.left, out: cut, curve: curveL }, { ...base.right, in: cut, curve: curveR }];
  }
  return [{ ...base.left, in: cut, curve: curveL }, { ...base.right, out: cut, curve: curveR }];
}
