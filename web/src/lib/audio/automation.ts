// Keyframes on audio effect params ('audio.fx.<index>.params.<key>'): what they
// are worth at a moment, how they become the moving params of a processing spec
// (shared/audiofx.js), and how they stay with their effect when the rack changes.
// Frequencies move on a log scale: half way from 200 Hz to 20 kHz is 2 kHz.

import * as shared from '../../../../shared/audiofx.js';
import { ease, keyframeValue, sourceTimeAt } from '../anim';
import type { AudioFx, Clip, Keyframe } from '../project';

type Param = { key: string; label: string; min: number; max: number; def: number; log?: boolean };
type Points = [number, number][];

/** Effect index, effect and param of a keyframe path of this clip, or null. */
export function fxPath(c: Pick<Clip, 'audio'>, path: string): { index: number; fx: AudioFx; param: Param } | null {
  const m = shared.FX_PATH.exec(path);
  const fx = m && c.audio?.fx?.[Number(m[1])];
  const param = fx && (shared.animParam(fx.id, m[2]) as Param | null);
  return param ? { index: Number(m[1]), fx: fx!, param } : null;
}

/** 0 on the low / high cut means "off": the open end of its range. */
const openEnd = (p: Param, v: number) => (p.log && v < 20 ? (p.key === 'lp' ? 20000 : 20) : v);

/** Between two keyframes, the way it sounds. */
function between(p: Param, a: Keyframe, b: Keyframe, t: number): number {
  const k = ease(a.ease, (t - a.t) / Math.max(1e-6, b.t - a.t), a.bez);
  return Math.min(p.max, Math.max(p.min, shared.mixValue(openEnd(p, a.v), openEnd(p, b.v), k, p.log)));
}

/** Value of a keyframed property at clip-local time; effect frequencies on their log scale. */
export function keyedValue(c: Pick<Clip, 'audio'>, path: string, keys: Keyframe[], t: number): number {
  const at = path.startsWith('audio.fx.') ? fxPath(c, path) : null;
  if (!at?.param.log || t <= keys[0].t || t >= keys[keys.length - 1].t) return keyframeValue(keys, t);
  const i = keys.findIndex((k) => k.t >= t);
  return keys[i].t === t ? keys[i].v : between(at.param, keys[i - 1], keys[i], t);
}

/** Drop points a straight line (in octaves for frequencies) explains. */
function thin(pts: Points, log: boolean | undefined, tol: number): Points {
  const y = (v: number) => (log ? Math.log(v) : v);
  const keep = new Set([0, pts.length - 1]);
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = tol, at = -1;
    for (let i = a + 1; i < b; i++) {
      const k = pts[b][0] > pts[a][0] ? (pts[i][0] - pts[a][0]) / (pts[b][0] - pts[a][0]) : 1;
      const d = Math.abs(y(pts[i][1]) - (y(pts[a][1]) + (y(pts[b][1]) - y(pts[a][1])) * k));
      if (d > worst) { worst = d; at = i; }
    }
    if (at >= 0) { keep.add(at); stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep.has(i));
}

const STEPS = 32; // looks per eased stretch, thinned out afterwards

/** Keyframes of one param as points in the time of the file the effect chain reads. */
function points(c: Clip, p: Param, keys: Keyframe[], toFile: (local: number) => number): Points {
  const out: Points = [];
  const bent = !!c.curve && c.curve.length >= 2;
  for (const [i, k] of keys.entries()) {
    const prev = keys[i - 1];
    if (prev && prev.ease === 'hold') out.push([toFile(k.t), openEnd(p, prev.v)]);
    else if (prev && (prev.ease !== 'linear' || bent)) {
      const seg: Points = [[toFile(prev.t), openEnd(p, prev.v)]];
      for (let j = 1; j < STEPS; j++) { const t = prev.t + ((k.t - prev.t) * j) / STEPS; seg.push([toFile(t), between(p, prev, k, t)]); }
      seg.push([toFile(k.t), openEnd(p, k.v)]);
      out.push(...thin(seg, p.log, p.log ? 0.004 : (p.max - p.min) * 0.0005).slice(1, -1));
    }
    out.push([toFile(k.t), openEnd(p, k.v)]);
  }
  return out;
}

/** The moving params of a clip's rack by effect index, for specOf(); undefined when nothing moves. */
export function fxAuto(c: Clip, mediaDur: number): ((index: number) => Record<string, Points> | null) | undefined {
  const by = new Map<number, Record<string, Points>>();
  const toFile = (local: number) => {
    const s = sourceTimeAt(c, local);
    return c.reverse ? (mediaDur || c.out) - s : s;
  };
  for (const [path, keys] of Object.entries(c.kf ?? {})) {
    const at = keys?.length && path.startsWith('audio.fx.') ? fxPath(c, path) : null;
    if (at) by.set(at.index, { ...by.get(at.index), [at.param.key]: points(c, at.param, keys, toFile) });
  }
  return by.size ? (i) => by.get(i) ?? null : undefined;
}

/**
 * The rack changed from `old` to `next`: keyframes move along with their effect, and go when it goes.
 * Effects are recognized by identity; an edited one by its type, in order.
 */
export function remapFxKeys(kf: Record<string, Keyframe[]>, old: AudioFx[], next: AudioFx[]): Record<string, Keyframe[]> {
  if (old === next || !Object.keys(kf ?? {}).some((p) => p.startsWith('audio.fx.'))) return kf;
  const to = new Map<number, number>();
  const taken = new Set<number>();
  const pair = (i: number, j: number) => { if (j >= 0) { to.set(i, j); taken.add(j); } };
  old.forEach((e, i) => pair(i, next.findIndex((n, j) => n === e && !taken.has(j))));
  old.forEach((e, i) => { if (!to.has(i)) pair(i, next.findIndex((n, j) => n.id === e.id && !taken.has(j) && !old.includes(n))); });
  const out: Record<string, Keyframe[]> = {};
  for (const [path, keys] of Object.entries(kf)) {
    const m = shared.FX_PATH.exec(path);
    if (!m) out[path] = keys;
    else if (to.has(Number(m[1]))) out[`audio.fx.${to.get(Number(m[1]))}.params.${m[2]}`] = keys;
  }
  return out;
}

/** Keyframes without those of the effect rack (`all`: without any of the sound's). */
export function withoutFxKeys(kf: Record<string, Keyframe[]>, all = false): Record<string, Keyframe[]> {
  const from = all ? 'audio.' : 'audio.fx.';
  return Object.keys(kf ?? {}).some((p) => p.startsWith(from)) ? Object.fromEntries(Object.entries(kf).filter(([p]) => !p.startsWith(from))) : kf;
}
