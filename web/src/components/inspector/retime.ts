// Changing a clip's speed: the clip keeps its start, its timeline duration
// changes, keyframes stay on the same picture, and the clips after it either
// move with it (ripple) or the change is limited so nothing overlaps.

import { editor, setProject } from '../../lib/editor';
import { Clip, Project, SpeedPoint, clipDur, clipEnd, tidyProject, scaleClock } from '../../lib/project';
import { applyLinkage, timedSource, wholeFrames } from '../../lib/timeline-actions';

const EPS = 1e-3;

export interface RetimeResult {
  /** The change had to be limited so the clip doesn't run into the next one. */
  limited: boolean;
  /** Longest timeline duration available before the next clip (null = no clip after it). */
  room: number | null;
}

/** Start of the next clip on the track after `c`, or null. */
function nextStart(p: Project, c: Clip): number | null {
  let best: number | null = null;
  for (const o of p.clips) if (o.track === c.track && o.id !== c.id && o.start >= c.start + EPS && (best === null || o.start < best)) best = o.start;
  return best;
}

function scaleCurve(pts: SpeedPoint[], k: number): SpeedPoint[] {
  return pts.map((q) => ({ x: q.x, y: Math.min(100, Math.max(0.05, q.y * k)) }));
}

/**
 * Apply a time patch (speed, curve, freeze) to a clip. With `ripple`, clips
 * that start at or after the clip's old end on the same track (and clips
 * linked to them) shift by the change in duration.
 */
export function retime(clipId: string, patch: Partial<Clip>, ripple: boolean, key?: string): RetimeResult {
  const p = editor.get().project;
  const c = p.clips.find((x) => x.id === clipId);
  if (!c) return { limited: false, room: null };
  const oldDur = clipDur(c);
  const oldEnd = clipEnd(c);
  let next: Clip = { ...c, ...patch };
  let limited = false;
  const ns = nextStart(p, c);
  const room = ns === null ? null : ns - c.start;

  if (!ripple && room !== null && clipDur(next) > room + EPS) {
    limited = true;
    if (next.curve && next.curve.length >= 2) next = { ...next, curve: scaleCurve(next.curve, clipDur(next) / room) };
    else if (!next.freeze) next = { ...next, speed: Math.min(100, (next.out - next.in) / room) };
  }

  // The new end lands on a whole frame, as in setSpeed.
  if (timedSource(next) && !next.curve) next = wholeFrames(p, next);

  const newDur = clipDur(next);
  // Keyframes stay on the same moment of the picture.
  if (oldDur > 0 && Math.abs(newDur - oldDur) > 1e-6 && Object.keys(c.kf ?? {}).length) {
    const k = newDur / oldDur;
    const kf: Clip['kf'] = {};
    for (const [path, keys] of Object.entries(c.kf)) kf[path] = keys.map((q) => ({ ...q, t: q.t * k }));
    next = { ...next, kf };
  }
  if (oldDur > 0) next = scaleClock(next, newDur / oldDur);
  // In/out animations can't be longer than the clip.
  if (next.anim?.in || next.anim?.out) {
    const a = { ...next.anim };
    if (a.in && a.in.dur > newDur) a.in = { ...a.in, dur: newDur };
    if (a.out && a.out.dur > newDur) a.out = { ...a.out, dur: newDur };
    next = { ...next, anim: a };
  }

  const delta = newDur - oldDur;
  setProject((proj) => {
    const moved = new Set<string>();
    if (ripple && Math.abs(delta) > 1e-6) {
      for (const o of proj.clips) if (o.track === c.track && o.id !== c.id && o.start >= oldEnd - EPS) moved.add(o.id);
      for (const o of proj.clips) if (o.linkedTo && moved.has(o.linkedTo)) moved.add(o.id);
    }
    const after = {
      ...proj,
      clips: proj.clips.map((o) => (o.id === c.id ? next : moved.has(o.id) ? { ...o, start: Math.max(0, o.start + delta) } : o)),
    };
    // Text and stickers over this clip (and the clips moved along) follow the footage.
    return tidyProject(applyLinkage(proj, after, moved));
  }, key ?? `speed:${c.id}`);
  return { limited, room };
}
