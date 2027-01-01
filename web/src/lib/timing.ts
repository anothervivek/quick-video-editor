// When every clip of a timeline shows: its own time, its transitions, and for the
// timeline inside a compound clip also the time that clip's transitions add.

import { Clip, Project, clipEnd, clockGoesOn, transitionSpan } from './project';

/** When a clip plays and shows, transition pads included. */
export interface Timed {
  clip: Clip; from: number; to: number; end: number; prev?: Clip;
  /** Only read by a shader (lib/inputs.ts): not shown by itself, never heard. */
  input?: boolean;
  /** Its picture stands still outside this time. */
  hold?: readonly [number, number];
  /** Inside a compound clip's transition: it plays on over its edges, this long. */
  own?: [number, number];
}
export interface Timing { all: Timed[]; shown: Timed[]; by: Map<Clip, Timed> }

const timings = new WeakMap<Project, Timing>();
const NEAR = 1 / 120; // clips closer than this are adjacent (as in project.ts)

/** The part of a nested timeline its compound clip shows, and the time its transitions add before and after. */
export interface Frame { from: number; to: number; before: number; after: number }
const frames = new WeakMap<Project, Frame>();
export const setFrame = (view: Project, f: Frame) => { frames.set(view, f); };

/**
 * When every clip of a project plays, worked out once per project version
 * (projects are never changed in place). `shown` holds the visual clips in
 * drawing order, bottom track first: the same clips as project.ts visibleAt.
 */
export function timing(p: Project): Timing {
  let hit = timings.get(p);
  if (hit) return hit;
  const byTrack = new Map<string, Timed[]>(), by = new Map<Clip, Timed>();
  const all = p.clips.map((clip): Timed => {
    const end = clipEnd(clip), t: Timed = { clip, from: clip.start, to: end, end };
    const row = byTrack.get(clip.track);
    if (row) row.push(t); else byTrack.set(clip.track, [t]);
    by.set(clip, t);
    return t;
  });
  for (const row of byTrack.values()) {
    row.sort((a, b) => a.clip.start - b.clip.start);
    row.forEach((t, i) => {
      const prev = row[i - 1], next = row[i + 1], tr = next?.clip.transition;
      if (prev && Math.abs(prev.end - t.clip.start) < NEAR) t.prev = prev.clip;
      if (t.clip.transition && t.prev) t.from -= transitionSpan(t.clip.transition).before;
      // Touching clips can overlap by a rounding error: at the cut only the new one shows.
      if (next && Math.abs(next.clip.start - t.end) < NEAR) t.to = tr ? t.end + transitionSpan(tr).after : Math.min(t.end, next.clip.start);
    });
  }
  const shown: Timed[] = [];
  for (let i = p.tracks.length - 1; i >= 0; i--) {
    const tr = p.tracks[i];
    if (tr.type !== 'audio' && !tr.hidden) shown.push(...(byTrack.get(tr.id) ?? []));
  }
  const f = frames.get(p);
  if (f) carryOn(shown, f);
  for (let i = shown.length - 1; i >= 0; i--) if (shown[i].clip.echo) shown.splice(i, 0, ...ghosts(shown[i]));
  hit = { all, shown, by };
  timings.set(p, hit);
  return hit;
}

const ghostsOf = new WeakMap<Clip, Clip[]>();
/** The echo copies of a clip, the last one first: they go through what it does, each a little later, until it goes. */
function ghosts(x: Timed): Timed[] {
  const c = x.clip, e = c.echo!;
  let list = ghostsOf.get(c);
  if (!list) {
    const n = Math.max(0, Math.min(12, Math.round(e.count))), fade = (e.fade ?? 80) / 100;
    list = Array.from({ length: c.kind === 'effect' || c.kind === 'audio' ? 0 : n }, (_, i): Clip => {
      const k = n - i;
      return { ...c, id: `${c.id}~${k}`, start: c.start + k * Math.max(0.01, e.delay), echo: undefined, transition: null, linkedTo: undefined, group: undefined, blend: e.glow ? 'add' : c.blend,
        ghost: { opacity: 1 - (fade * k) / n, size: ((e.size ?? 100) / 100) ** k, color: e.color } };
    });
    ghostsOf.set(c, list);
  }
  return list.filter((g) => g.start < x.to).map((g) => ({ clip: g, from: g.start, to: x.to, end: x.to }));
}

/**
 * A compound clip keeps playing in its transitions: what its timeline has outside the part shown, and where
 * that has nothing more, the clips that were there last go on (as a clip on the main timeline does).
 */
function carryOn(shown: Timed[], f: Frame) {
  const pictures = shown.filter((x) => x.clip.kind !== 'effect');
  if (f.after > 0) {
    let hi = f.to;
    for (let more = true; more && hi < f.to + f.after;) {
      more = false;
      for (const x of pictures) if (x.from < hi + 1e-4 && x.to > hi + 1e-4) { hi = x.to; more = true; }
    }
    const end = f.to + f.after;
    if (hi < end) for (const x of shown) if (x.from < hi - 1e-4 && x.to > hi - NEAR) { x.own = [x.own?.[0] ?? x.clip.start, end]; x.to = end; }
  }
  if (f.before > 0) {
    let lo = f.from;
    for (let more = true; more && lo > f.from - f.before;) {
      more = false;
      for (const x of pictures) if (x.to > lo - 1e-4 && x.from < lo - 1e-4) { lo = x.from; more = true; }
    }
    const start = f.from - f.before;
    if (lo > start) for (const x of shown) if (x.to > lo + 1e-4 && x.from < lo + NEAR) { x.own = [start, x.own?.[1] ?? x.end]; x.from = start; }
  }
}

/** The first of the pieces a clip was cut into that lead up to c without a gap: what remembers its last picture goes on from there. */
export function firstPiece(p: Project, c: Clip): Timed | undefined {
  const { by } = timing(p);
  let x = by.get(c);
  while (x?.prev && !x.clip.transition && clockGoesOn(x.prev, x.clip)) x = by.get(x.prev);
  return x;
}
