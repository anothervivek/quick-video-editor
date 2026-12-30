// Timeline editing tools beyond the basics in actions.ts: time-map aware
// trimming, freeze frames, speed, reverse, transitions, markers, the clip
// clipboard, linkage (overlays follow the main track) and the library hooks
// (addSticker / addEffectClip) the side panels call on click.

import { editor, setProject, toast } from './editor';
import { seek, select } from './actions';
import { applyKeyframes, dropKeyframes, localTimeOf, shiftKeyframes, sourceTimeAt, splitClip } from './anim';
import {
  Clip, Keyframe, Marker, Project, Track, TrackType,
  avgSpeed, clipDur, clipEnd, clipsOn, collides, filterName, fpsOf, frameCeil, frameFloor, freeStart, hasSource, insertTrack, isFilter, maxTransitionDur, newClip, newTrack,
  fitFades, srcSpan, tidyProject, toFrame, trackFor, uid, atSpeed, remapped, soundless, trimClock, scaleClock
} from './project';
import { stickerById } from './stickers';
import { DEFAULT_TRANSITION_DUR } from './transitions';
import { defaultsOf, effectDef, generatorName, shaderDef, transitionDef } from './shader-defs';
import { shaderDefaults } from './shaders';
import { compoundContains, seqDuration, seqOf } from './compound';
import { isLocked } from './track-tools';

export const STICKER_DURATION = 3;
export const EFFECT_DURATION = 3;
export const FREEZE_DURATION = 3;
export const SPEED_PRESETS = [0.25, 0.5, 1, 1.5, 2, 4];
export const MARKER_COLORS = ['#20d0da', '#ffd60a', '#ff6b6b', '#32d74b', '#bf5af2', '#ff9f0a'];

const EPS = 1e-4;
const fps = () => fpsOf(editor.get().project);
/** The playhead's frame: edits cut and drop there, so the frame you see is the first one after the cut. */
export const playhead = () => frameFloor(editor.get().time, fps());
const selected = () => {
  const s = editor.get();
  return s.project.clips.filter((c) => s.selection.includes(c.id));
};

// ---------------------------------------------------------------- tracks

/** The main track: the bottom video track (where media goes by default). */
export function mainTrack(p: Project): Track | undefined {
  for (let i = p.tracks.length - 1; i >= 0; i--) if (p.tracks[i].type === 'media') return p.tracks[i];
  return undefined;
}

/** A track of `type` where [start, start+dur) is free (not `avoid`), or a new one. */
function freeTrack(p: Project, type: TrackType, start: number, dur: number, avoid?: string): { p: Project; track: string } {
  const free = p.tracks.find((t) => t.type === type && t.id !== avoid && !t.locked && !collides(p, t.id, start, start + dur, new Set()));
  if (free) return { p, track: free.id };
  const track = newTrack(type, p);
  return { p: insertTrack(p, track), track: track.id };
}

// ---------------------------------------------------------------- linkage

/**
 * Clips that follow a clip: linked to it (overlays and detached sound), and, for a clip on the
 * main track, everything but audio that starts over it (overlays, text, stickers, effects).
 */
export function followersOf(p: Project, leader: Clip, mainId: string): Clip[] {
  const end = clipEnd(leader), main = leader.track === mainId;
  return p.clips.filter((c) => c.id !== leader.id && (c.linkedTo ? c.linkedTo === leader.id
    : main && c.track !== mainId && c.kind !== 'audio' && c.start >= leader.start - EPS && c.start < end - EPS));
}
/**
 * Where a follower starting at `fStart` belongs after its leader changed from
 * `lead` to `moved`: on the same moment of the footage, so trimming the head
 * or changing the speed keeps text and stickers on what they were placed over.
 * Null when that moment was cut out of this clip (it stays where it is).
 */
function followStart(lead: Clip, moved: Clip, fStart: number): number | null {
  const shift = fStart + (moved.start - lead.start);
  const local = fStart - lead.start;
  if (remapped(lead) && remapped(moved)) {
    // Trims move the keys, so they say where a moment of the picture went.
    const at = local + moved.kf.time[0].t - lead.kf.time[0].t;
    return at < -EPS || at > clipDur(moved) + EPS ? null : moved.start + at;
  }
  const footage = (lead.kind === 'video' || lead.kind === 'audio') && !soundless(lead) && !soundless(moved) && lead.reverse === moved.reverse;
  if (!footage || local < 0) return shift;
  const src = sourceTimeAt(lead, Math.min(local, clipDur(lead)));
  if (src < moved.in - EPS || src > moved.out + EPS) return null;
  return moved.start + localTimeOf(moved, Math.max(moved.in, Math.min(moved.out, src)));
}

/** Sound detached from (or linked to) a clip that still runs exactly along with it: it trims, slips and retimes with it too. */
const runsAlong = (f: Clip, lead: Clip) => f.kind === 'audio' && !remapped(lead) && f.linkedTo === lead.id && f.reverse === lead.reverse
  && Math.abs(f.start - lead.start) < 1e-3 && Math.abs(clipEnd(f) - clipEnd(lead)) < 1e-3 && Math.abs(avgSpeed(f) - avgSpeed(lead)) < 1e-3;

/**
 * With linkage on, keep the followers of every main-track clip that moved,
 * was trimmed or was retimed on the same moment of that clip (see followStart).
 * Followers in `skip` (being moved by the user) are left alone; a follower
 * that would collide stays put.
 */
export function applyLinkage(before: Project, after: Project, skip: Set<string> = new Set()): Project {
  if (!editor.get().linkage) return after;
  const mainId = mainTrack(before)?.id ?? '';
  const links = before.clips.some((c) => c.linkedTo);
  const now = new Map(after.clips.map((c) => [c.id, c]));
  const old = new Set(before.clips.map((c) => c.id));
  const added = after.clips.filter((c) => !old.has(c.id));
  const locked = new Set(before.tracks.filter((t) => t.locked).map((t) => t.id));
  const next = new Map<string, Clip>();
  for (const lead of before.clips) {
    if (lead.track !== mainId && !links) continue;
    const moved = now.get(lead.id);
    if (!moved || moved === lead || (moved.start === lead.start && moved.in === lead.in && moved.out === lead.out && moved.speed === lead.speed && moved.curve === lead.curve)) continue;
    // Pieces cut off this clip by the same edit (a freeze frame puts one later): their part of the footage is there now.
    const pieces = added.filter((c) => c.media === lead.media && !c.freeze && c.kind === lead.kind && c.track === moved.track && (remapped(lead) || (c.in < lead.out && c.out > lead.in)));
    for (const f of followersOf(before, lead, mainId)) {
      const cur = now.get(f.id);
      if (!cur || skip.has(f.id) || next.has(f.id) || locked.has(f.track)) continue;
      if (runsAlong(f, lead) && !remapped(moved) && !pieces.length) {
        const along: Clip = { ...cur, start: moved.start, in: f.in + moved.in - lead.in, out: f.out + moved.out - lead.out, speed: moved.speed, curve: moved.curve };
        if (along.in > -EPS && along.out <= mediaDuration(along) + EPS) { next.set(f.id, { ...along, in: Math.max(0, along.in) }); continue; }
      }
      let start = followStart(lead, moved, f.start);
      for (const piece of pieces) if (start === null) start = followStart({ ...lead, id: piece.id }, piece, f.start);
      if (start === null) continue;
      start = Math.max(0, toFrame(start, fps())); // a retimed clip can put its moment between frames
      if (Math.abs(start - f.start) > EPS) next.set(f.id, { ...cur, start });
    }
  }
  if (!next.size) return after;
  // They move together, so clips side by side (captions) don't block each other; the ones that would then overlap something stay.
  for (;;) {
    const p = { ...after, clips: after.clips.map((c) => next.get(c.id) ?? c) };
    const tracks = new Set([...next.values()].map((c) => c.track));
    const back = new Set<string>();
    for (const t of tracks) {
      let last: Clip | null = null;
      for (const c of clipsOn(p, t)) {
        if (last && c.start < clipEnd(last) - EPS) { if (next.has(c.id)) back.add(c.id); else if (next.has(last.id)) back.add(last.id); }
        if (!last || clipEnd(c) > clipEnd(last)) last = c;
      }
    }
    if (!back.size) return p;
    for (const id of back) next.delete(id);
  }
}

// ---------------------------------------------------------------- making room

/**
 * After the clip ending at `from` on `track` grew by `delta` (or shrank), move
 * the later clips: by `delta` when `ripple`, otherwise only as far as needed
 * so nothing overlaps.
 */
function shiftAfter(p: Project, track: string, from: number, delta: number, ripple: boolean, skip: Set<string>): Project {
  const later = clipsOn(p, track).filter((c) => !skip.has(c.id) && c.start >= from - EPS);
  if (!later.length || Math.abs(delta) < EPS) return p;
  const next = new Map<string, number>();
  if (ripple) {
    for (const c of later) next.set(c.id, Math.max(0, c.start + delta));
  } else {
    if (delta <= 0) return p;
    let cursor = from + delta;
    for (const c of later) {
      const s = Math.max(c.start, cursor);
      if (s !== c.start) next.set(c.id, s);
      cursor = Math.max(cursor, s + clipDur(c));
    }
  }
  return { ...p, clips: p.clips.map((c) => (next.has(c.id) ? { ...c, start: next.get(c.id)! } : c)) };
}

/** Transitions sit on cuts, fades fit (after a trim, a move or a retime). Everything committed with setProject gets this anyway. */
export const clampTransitions = tidyProject;
export { maxTransitionDur };

// ---------------------------------------------------------------- splitting

/** Can the clip be cut at t with at least a frame left on both sides? */
export const canCut = (p: Project, c: Clip, t: number) => t - c.start > 0.5 / fpsOf(p) && clipEnd(c) - t > 0.5 / fpsOf(p);

/**
 * Cut the clips `ids` at timeline time t. Both halves end exactly on the cut, whatever the speed.
 * Clips linked to a clip that was cut follow the half they are over. `right` maps each clip to its new half.
 */
export function splitClipsAt(p: Project, ids: Set<string>, t: number): { p: Project; right: Map<string, string> } {
  const right = new Map<string, string>();
  const clips = p.clips.flatMap((c) => {
    if (!ids.has(c.id) || !canCut(p, c, t)) return [c];
    const id = uid('c');
    const end = clipEnd(c);
    let [l, r] = splitClip(c, t - c.start, id);
    r = { ...r, start: t };
    if (timedSource(c)) {
      const a = srcSpan(l, t - c.start), b = srcSpan(r, end - t);
      l = c.reverse ? { ...l, in: l.out - a } : { ...l, out: l.in + a };
      r = c.reverse ? { ...r, out: r.in + b } : { ...r, in: r.out - b };
    }
    right.set(c.id, id);
    return [fitFades(l), fitFades(r)];
  });
  if (!right.size) return { p, right };
  const halves = new Set(right.values());
  return {
    p: { ...p, clips: clips.map((c) => (c.linkedTo && right.has(c.linkedTo) && (halves.has(c.id) || c.start >= t - EPS) ? { ...c, linkedTo: right.get(c.linkedTo) } : c)) },
    right,
  };
}

// ---------------------------------------------------------------- trimming (speed aware)

/** Is the clip's length tied to its source (so speed applies)? */
export const timedSource = (c: Clip) => hasSource(c) && atSpeed(c);

/** Trims move the source in/out (videos, audio and compound clips, whose "source" is their nested timeline). */
export const trimsSource = (c: Clip) => timedSource(c) || c.kind === 'compound';

/** Media length of a clip's source (Infinity when unknown or not a source clip). */
export function mediaDuration(c: Clip): number {
  if (c.kind === 'compound') return seqDuration(seqOf(editor.get().project, c)) || Infinity;
  if (!timedSource(c)) return Infinity;
  return editor.get().media.find((m) => m.name === c.media)?.duration || Infinity;
}

/**
 * Where the dragged edge of a clip may go (timeline seconds). Speed and
 * reverse decide how much source is left on each side; neighbours on the
 * track stop the edge unless `ripple` pushes them.
 */
export function trimRange(p: Project, c: Clip, side: 'l' | 'r', ripple = false): { lo: number; hi: number } {
  const others = clipsOn(p, c.track).filter((o) => o.id !== c.id);
  const end = clipEnd(c);
  const rate = fpsOf(p);
  const timed = trimsSource(c);
  const avg = clipDur(c) > 0 ? (c.out - c.in) / clipDur(c) : 1; // source s per timeline s
  const mediaDur = mediaDuration(c);
  if (side === 'l') {
    // Source available before the left edge: `in` (forward) or what follows `out` (reversed). The last whole frame of it.
    const room = timed ? Math.max(0, c.reverse ? mediaDur - c.out : c.in) / avg : Infinity;
    const first = room === Infinity ? -Infinity : Math.min(c.start, frameCeil(c.start - room, rate));
    const prevEnd = ripple ? 0 : others.filter((o) => clipEnd(o) <= c.start + 1e-3).reduce((m, o) => Math.max(m, clipEnd(o)), 0);
    const lo = ripple ? first : Math.max(prevEnd, first, 0);
    return { lo, hi: Math.max(c.start, end - 1 / rate) };
  }
  const room = timed ? Math.max(0, c.reverse ? c.in : mediaDur - c.out) / avg : Infinity;
  const last = room === Infinity ? Infinity : Math.max(end, frameFloor(end + room, rate));
  const nextStart = ripple ? Infinity : others.filter((o) => o.start >= end - 1e-3).reduce((m, o) => Math.min(m, o.start), Infinity);
  return { lo: Math.min(end, c.start + 1 / rate), hi: Math.min(nextStart, last) };
}

/**
 * The clip with one edge moved to timeline time `edge`. The source span
 * follows the time map (timeline duration = source span / speed), reversed
 * clips trim from the other end of the source, and keyframes stay on the
 * same picture.
 */
export function trimClip(c0: Clip, side: 'l' | 'r', edge: number): Clip {
  const c = trimClock(c0, side === 'l' ? edge - c0.start : 0, side === 'r' ? clipEnd(c0) - edge : 0);
  const timed = trimsSource(c);
  if (side === 'l') {
    const d = edge - c.start;
    const kf = d && Object.keys(c.kf ?? {}).length ? shiftKeyframes(c.kf, d) : c.kf;
    if (!timed) return { ...c, start: edge, out: c.out - d, kf };
    const s = srcSpan(c, d);
    return c.reverse ? { ...c, start: edge, out: c.out - s, kf } : { ...c, start: edge, in: Math.max(0, c.in + s), kf };
  }
  const dur = edge - c.start;
  if (!timed) return { ...c, out: c.in + dur };
  const s = srcSpan(c, dur);
  return c.reverse ? { ...c, in: Math.max(0, c.out - s) } : { ...c, out: c.in + s };
}

/**
 * A trim on the main track with the magnet on: the clip keeps its start and
 * the clips after it slide to stay attached (left trims cut the head).
 */
export function rippleTrim(p0: Project, c: Clip, side: 'l' | 'r', edge: number): Project {
  const t = trimClip(c, side, edge);
  const trimmed = side === 'l' ? { ...t, start: c.start } : t;
  const delta = clipDur(trimmed) - clipDur(c);
  const p = { ...p0, clips: p0.clips.map((x) => (x.id === c.id ? trimmed : x)) };
  return shiftAfter(p, c.track, clipEnd(c), delta, true, new Set([c.id]));
}

// ---------------------------------------------------------------- dragging (pure: the timeline shows the result live and keeps the last one)

/** Clips `ids` of p0 moved by dt (and to `track`), the rest of the edit following. May overlap: this is what a drag shows. */
export function moveClips(p0: Project, ids: Set<string>, dt: number, track: string | null = null): Project {
  return applyLinkage(p0, { ...p0, clips: p0.clips.map((c) => (ids.has(c.id) ? { ...c, start: c.start + dt, track: track ?? c.track } : c)) }, ids);
}

/** The move nearest to `dt` where none of the clips `ids` lands on another clip (0, where they were, always works). */
function fitMove(p0: Project, ids: Set<string>, dt: number): number {
  const moving = p0.clips.filter((c) => ids.has(c.id));
  const first = Math.min(...moving.map((c) => c.start));
  const tracks = [...new Set(moving.map((c) => c.track))].map((t) => {
    const all = clipsOn(p0, t);
    return { mine: all.filter((c) => ids.has(c.id)), others: all.filter((c) => !ids.has(c.id)) };
  });
  const fits = (d: number) => tracks.every(({ mine, others }) => {
    let k = 0;
    for (const m of mine) {
      while (k < others.length && clipEnd(others[k]) <= m.start + d + EPS) k++;
      if (k < others.length && others[k].start < clipEnd(m) + d - EPS) return false;
    }
    return true;
  });
  if (fits(dt)) return dt;
  const tries = new Set([0]);
  for (const { mine, others } of tracks) for (const m of mine) for (const o of others) { tries.add(clipEnd(o) - m.start); tries.add(o.start - clipEnd(m)); }
  return [...tries].filter((d) => d >= -first).sort((a, b) => Math.abs(a - dt) - Math.abs(b - dt)).find(fits) ?? 0;
}

/**
 * Main track with the magnet on: the moved clip slots in between the others
 * (by where it was dropped) and the track closes up from 0.
 */
function packMain(p0: Project, p: Project, id: string, mainId: string): Project {
  const moved = p.clips.find((c) => c.id === id)!;
  const others = clipsOn(p0, mainId).filter((c) => c.id !== id);
  const seq = [...others];
  if (moved.track === mainId) seq.splice(others.filter((o) => o.start + clipDur(o) / 2 <= moved.start).length, 0, moved);
  const starts = new Map<string, number>();
  let t = 0;
  for (const c of seq) { starts.set(c.id, t); t += clipDur(c); }
  return { ...p, clips: p.clips.map((c) => (starts.has(c.id) ? { ...c, start: starts.get(c.id)! } : c)) };
}

/** Let go of a drag: clips `ids` moved by dt, onto `track` ('new': a new one), next to whatever is in the way. */
export function dropClips(p0: Project, ids: Set<string>, dt: number, track: string | null | 'new' = null): Project {
  const moving = p0.clips.filter((c) => ids.has(c.id));
  if (!moving.length) return p0;
  if (moving.length > 1) return tidyProject(moveClips(p0, ids, fitMove(p0, ids, dt)));
  const clip = moving[0];
  let p = p0;
  let to = track ?? clip.track;
  if (track === 'new') { const t = newTrack(trackFor(clip.kind), p); p = insertTrack(p, t); to = t.id; }
  const place = (start: number, on: string): Project => ({ ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, start, track: on } : c)) });
  const mainId = mainTrack(p0)?.id;
  const start = Math.max(0, clip.start + dt);
  const free = place(to === mainId && editor.get().ripple ? start : freeStart(p, to, start, clipDur(clip), ids)!, to);
  p = editor.get().ripple && mainId && (clip.track === mainId || to === mainId) ? packMain(p0, free, clip.id, mainId) : free;
  return tidyProject(applyLinkage(p0, p, ids));
}

/** Clips `ids` with one edge moved to `edge`; with `magnet` the later clips stay attached to the first one. */
export function trimClips(p0: Project, ids: Set<string>, side: 'l' | 'r', edge: number, magnet = false): Project {
  const c = magnet ? p0.clips.find((x) => ids.has(x.id)) : undefined;
  if (c) return applyLinkage(p0, rippleTrim(p0, c, side, edge));
  const p = { ...p0, clips: p0.clips.map((x) => (ids.has(x.id) ? trimClip(x, side, edge) : x)) };
  // Detached sound that runs along with a clip is trimmed with it.
  return p0.clips.some((x) => x.linkedTo && ids.has(x.linkedTo) && !ids.has(x.id)) ? applyLinkage(p0, p, ids) : p;
}

// ---------------------------------------------------------------- clip tools

/** The video under the playhead: the selected one, or the top one. */
function videoUnderPlayhead(): Clip | undefined {
  const s = editor.get();
  const t = playhead();
  const under = (c: Clip) => c.kind === 'video' && !isLocked(s.project, c) && t >= c.start - EPS && t < clipEnd(c) - EPS;
  const sel = s.project.clips.find((c) => s.selection.includes(c.id) && under(c));
  if (sel) return sel;
  for (const tr of s.project.tracks) {
    if (tr.hidden) continue;
    const c = s.project.clips.find((x) => x.track === tr.id && under(x));
    if (c) return c;
  }
  return undefined;
}

/** Insert a 3 s still of the frame under the playhead, splitting the video there. */
export function freezeFrame() {
  const c = videoUnderPlayhead();
  if (!c) return toast('Put the playhead over a video to freeze a frame');
  const { ripple } = editor.get();
  const t = Math.max(c.start, playhead());
  const frame = 1 / fps();
  const hold = toFrame(FREEZE_DURATION, fps());
  const local = Math.min(t - c.start, clipDur(c) - frame / 2);
  const src = sourceTimeAt(c, local);
  const still: Clip = {
    ...applyKeyframes(c, local), id: uid('c'), start: t, freeze: true, in: src, out: src + hold,
    speed: 1, curve: null, reverse: false, kf: {}, anim: {}, transition: null, fadeIn: 0, fadeOut: 0, linkedTo: undefined,
  };
  setProject((p0) => {
    const cut = splitClipsAt(p0, new Set([c.id]), t);
    const after = cut.right.get(c.id); // none: the playhead is on the first or last frame
    const atEnd = !after && t > c.start;
    if (atEnd) still.start = clipEnd(c);
    let p: Project = { ...cut.p, clips: [...cut.p.clips, still] };
    if (after || !atEnd) {
      const id = after ?? c.id;
      // On the first frame the still takes over the cut before the clip.
      p = { ...p, clips: p.clips.map((x) => (x.id === id ? { ...x, start: x.start + hold, ...(after ? {} : { transition: null }) } : x.id === still.id && !after ? { ...x, transition: c.transition } : x)) };
    }
    p = shiftAfter(p, c.track, clipEnd(c), hold, ripple, new Set([c.id, still.id, ...(after ? [after] : [])]));
    return applyLinkage(p0, p);
  });
  select([still.id]);
  toast('Added a 3 s freeze frame');
}

/** A retimed clip ending on a whole frame: its last source moment shifts by under half a frame. */
export function wholeFrames(p: Project, c: Clip): Clip {
  const rate = fpsOf(p);
  const span = (frames: number) => srcSpan(c, Math.max(1, frames) / rate);
  const room = c.reverse ? c.out : mediaDuration(c) - c.in; // source there is
  let n = Math.round(clipDur(c) * rate);
  if (span(n) > room + 1e-6) n = Math.floor(clipDur(c) * rate + 1e-6);
  // Less than a frame left at the end of the file: take the rest from before it.
  const s = span(n), len = mediaDuration(c);
  if (c.reverse) { const out = Math.min(len, Math.max(c.out, s)); return { ...c, in: Math.max(0, out - s), out }; }
  const from = Math.max(0, Math.min(c.in, len - s));
  return { ...c, in: from, out: Math.min(len, from + s) };
}

/** Constant speed for the selected video/audio clips. The start stays; the duration changes. */
export function setSpeed(speed: number, ids = editor.get().selection) {
  const v = Math.min(100, Math.max(0.1, speed));
  if (editor.get().project.clips.some((c) => ids.includes(c.id) && remapped(c))) toast('A clip with a time remap has no single speed: change its keys in the Speed tab');
  const { ripple } = editor.get();
  setProject((p0) => {
    let p = p0;
    for (const id of ids) {
      const c = p.clips.find((x) => x.id === id);
      if (!c || !timedSource(c)) continue;
      const oldDur = clipDur(c);
      let next = wholeFrames(p, { ...c, speed: v, curve: null });
      const newDur = clipDur(next);
      const k = oldDur > 0 ? newDur / oldDur : 1;
      const kf: Record<string, Keyframe[]> = {};
      for (const [path, keys] of Object.entries(c.kf ?? {})) kf[path] = keys.map((key) => ({ ...key, t: key.t * k }));
      next = scaleClock({ ...next, kf }, k);
      p = { ...p, clips: p.clips.map((x) => (x.id === id ? next : x)) };
      p = shiftAfter(p, c.track, clipEnd(c), newDur - oldDur, ripple, new Set([id]));
    }
    return tidyProject(applyLinkage(p0, p));
  }, 'speed');
}

export function toggleReverse(ids = editor.get().selection) {
  const targets = editor.get().project.clips.filter((c) => ids.includes(c.id) && timedSource(c));
  if (!targets.length) return toast(editor.get().project.clips.some((c) => ids.includes(c.id) && remapped(c)) ? 'This clip has a time remap: play it backwards from the Speed tab' : 'Select a video or audio clip to reverse');
  const on = !targets.every((c) => c.reverse);
  const set = new Set(targets.map((c) => c.id));
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (set.has(c.id) ? { ...c, reverse: on } : c)) }));
  toast(on ? 'Reversed: preparing the reversed copy…' : 'Plays forward again');
}

const visualTargets = (ids: string[]) => editor.get().project.clips.filter((c) => ids.includes(c.id) && c.kind !== 'audio' && c.kind !== 'effect');

export function toggleMirror(ids = editor.get().selection) {
  const targets = visualTargets(ids);
  if (!targets.length) return;
  const on = !targets.every((c) => c.flipH);
  const set = new Set(targets.map((c) => c.id));
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (set.has(c.id) ? { ...c, flipH: on } : c)) }));
}

export function rotate90(ids = editor.get().selection) {
  const set = new Set(visualTargets(ids).map((c) => c.id));
  if (!set.size) return;
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (set.has(c.id) ? { ...c, rotation: ((Math.round(c.rotation) + 90) % 360 + 360) % 360 } : c)) }), 'rotate');
}

/** Crop lives in the inspector: select the clip and show it. */
export function openCrop(id = editor.get().selection[0]) {
  if (!id) return;
  editor.set({ selection: [id], selectedTransition: null, rightTab: 'clip' });
}

/** Split every clip under the playhead, on every track. */
export function splitAll() {
  const p0 = editor.get().project;
  const t = playhead();
  const ids = new Set(p0.clips.filter((c) => !isLocked(p0, c) && canCut(p0, c, t)).map((c) => c.id));
  if (!ids.size) return toast('Move the playhead over a clip to split');
  setProject((p) => splitClipsAt(p, ids, t).p);
}

/** A group with one clip left isn't a group any more. */
function withoutLoneGroups(p: Project): Project {
  const n = new Map<string, number>();
  for (const c of p.clips) if (c.group) n.set(c.group, (n.get(c.group) ?? 0) + 1);
  return [...n.values()].includes(1) ? { ...p, clips: p.clips.map((c) => (c.group && n.get(c.group) === 1 ? { ...c, group: undefined } : c)) } : p;
}

/** Delete clips; with `closeGap` the later clips on their tracks slide left. */
export function removeClips(ids = editor.get().selection, closeGap = editor.get().ripple) {
  if (!ids.length) return;
  const gone = new Set(ids);
  setProject((p0) => {
    let p: Project = { ...p0, clips: p0.clips.filter((c) => !gone.has(c.id)) };
    if (closeGap) {
      for (const del of p0.clips.filter((c) => gone.has(c.id)).sort((a, b) => b.start - a.start)) {
        p = shiftAfter(p, del.track, clipEnd(del), -clipDur(del), true, gone);
      }
      p = applyLinkage(p0, p, gone);
    }
    return withoutLoneGroups(p);
  });
  editor.set({ selection: [], selectedTransition: null });
}

/** Move the selection by whole frames (if there's room). */
export function nudge(frames: number) {
  const sel = selected().filter((c) => !isLocked(editor.get().project, c));
  if (!sel.length) return;
  const first = Math.min(...sel.map((c) => c.start));
  const dt = toFrame(first + frames / fps(), fps()) - first;
  const ids = new Set(sel.map((c) => c.id));
  setProject((p0) => {
    const p: Project = { ...p0, clips: p0.clips.map((c) => (ids.has(c.id) ? { ...c, start: Math.max(0, c.start + dt) } : c)) };
    const bad = first + dt < -EPS || p.clips.some((c) => ids.has(c.id) && collides(p, c.track, c.start, clipEnd(c), ids));
    return bad ? p0 : applyLinkage(p0, p, ids);
  }, 'nudge');
}

// ---------------------------------------------------------------- navigation

/** Every clip edge on the timeline, sorted. */
export function cutPoints(p: Project): number[] {
  const set = new Set<number>([0]);
  for (const c of p.clips) { set.add(Math.round(c.start * 1000) / 1000); set.add(Math.round(clipEnd(c) * 1000) / 1000); }
  return [...set].sort((a, b) => a - b);
}

/** Jump the playhead to the previous (-1) or next (1) cut. */
export function jumpCut(dir: -1 | 1) {
  const s = editor.get();
  const pts = cutPoints(s.project);
  const eps = 0.5 / fps();
  const t = dir < 0 ? [...pts].reverse().find((x) => x < s.time - eps) : pts.find((x) => x > s.time + eps);
  if (t !== undefined) seek(t);
}

export function selectAll() {
  editor.set((s) => {
    const locked = new Set(s.project.tracks.filter((x) => x.locked).map((x) => x.id));
    return { selection: s.project.clips.filter((c) => !locked.has(c.track)).map((c) => c.id), selectedTransition: null };
  });
}

// ---------------------------------------------------------------- clipboard

let clipboard: { clips: Clip[]; types: Record<string, TrackType> } | null = null;

export function copyClips(ids = editor.get().selection): boolean {
  const p = editor.get().project;
  const clips = p.clips.filter((c) => ids.includes(c.id));
  if (!clips.length) return false;
  const types: Record<string, TrackType> = {};
  for (const t of p.tracks) types[t.id] = t.type;
  clipboard = { clips: structuredClone(clips), types };
  toast(`Copied ${clips.length} clip${clips.length > 1 ? 's' : ''}`);
  return true;
}

export function cutClips() {
  if (copyClips()) removeClips();
}

export const canPaste = () => !!clipboard?.clips.length;

/** Copies of clips with ids of their own: groups and links between them stay among the copies. */
export function copiesOf(clips: Clip[]): Clip[] {
  const ids = new Map(clips.map((c) => [c.id, uid('c')]));
  const groups = new Map<string, string>();
  for (const c of clips) if (c.group && !groups.has(c.group) && clips.some((o) => o !== c && o.group === c.group)) groups.set(c.group, uid('g'));
  return clips.map((c) => ({
    ...structuredClone(c), id: ids.get(c.id)!, group: c.group ? groups.get(c.group) : undefined, linkedTo: c.linkedTo ? ids.get(c.linkedTo) : undefined,
  }));
}

/** Paste the copied clips at the playhead, keeping their spacing and tracks where there's room. */
export function pasteClips(at = playhead()) {
  if (!clipboard?.clips.length) return;
  const types = clipboard.types;
  const { nestOf, compounds } = editor.get().project;
  // A compound clip can't go inside itself (it would never end).
  const src = copiesOf([...clipboard.clips].sort((a, b) => a.start - b.start)).filter((c) => {
    const seq = c.nest ? compounds?.[c.nest] : undefined;
    return !nestOf || !seq || (seq.id !== nestOf && !compoundContains(editor.get().project, seq, nestOf));
  });
  if (!src.length) return toast('A compound clip can’t go inside itself');
  const offset = toFrame(at, fps()) - src[0].start;
  setProject((p0) => {
    let p = p0;
    for (const c of src) {
      const start = Math.max(0, c.start + offset);
      const dur = clipDur(c);
      const type = types[c.track] ?? (c.kind === 'text' ? 'text' : c.kind === 'audio' ? 'audio' : c.kind === 'effect' ? 'effect' : 'media');
      let track = c.track;
      const same = p.tracks.find((t) => t.id === track);
      if (!same || same.locked || collides(p, track, start, start + dur, new Set())) ({ p, track } = freeTrack(p, type, start, dur));
      p = { ...p, clips: [...p.clips, { ...c, track, start }] };
    }
    return p;
  });
  select(src.map((c) => c.id));
}

// ---------------------------------------------------------------- transitions

/** Adjacent pairs on a track: the incoming clip of each cut and the cut time. */
export function cutsOn(p: Project, trackId: string): { t: number; from: Clip; to: Clip }[] {
  const clips = clipsOn(p, trackId);
  const out: { t: number; from: Clip; to: Clip }[] = [];
  for (let i = 1; i < clips.length; i++) {
    if (Math.abs(clipEnd(clips[i - 1]) - clips[i].start) < 1 / 120) out.push({ t: clips[i].start, from: clips[i - 1], to: clips[i] });
  }
  return out;
}

/** Clip c with transition `id` into it. The same one keeps its settings; another starts with its own defaults (and takes over where it sits). */
export function withTransition(p: Pick<Project, 'shaders'>, c: Clip, id: string, dur: number): Clip {
  if (c.transition?.id === id) return { ...c, transition: { ...c.transition, dur } };
  const params = defaultsOf(transitionDef(p, id) ?? {}), align = c.transition?.align;
  return { ...c, kf: dropKeyframes(c.kf, 'transition'), transition: { id, dur, ...(align !== undefined ? { align } : {}), ...(Object.keys(params).length ? { params } : {}) } };
}

/** Put transition `id` into clip `clipId` (from the clip before it) and select it. */
export function setTransition(clipId: string, id: string, dur?: number) {
  const p = editor.get().project;
  const c = p.clips.find((x) => x.id === clipId);
  if (!c || !transitionDef(p, id)) return;
  const max = maxTransitionDur(p, c);
  if (max <= 0) return toast('Transitions go between two clips that touch');
  const d = Math.min(max, Math.max(0.1, dur ?? c.transition?.dur ?? DEFAULT_TRANSITION_DUR));
  setProject((q) => ({ ...q, clips: q.clips.map((x) => (x.id === clipId ? withTransition(q, x, id, d) : x)) }), `transition:${clipId}`);
  editor.set({ selectedTransition: clipId, selection: [] });
}

export function setTransitionDur(clipId: string, dur: number) {
  const p = editor.get().project;
  const c = p.clips.find((x) => x.id === clipId);
  if (!c?.transition) return;
  const d = Math.min(maxTransitionDur(p, c), Math.max(0.1, dur));
  setProject((q) => ({ ...q, clips: q.clips.map((x) => (x.id === clipId && x.transition ? { ...x, transition: { ...x.transition, dur: d } } : x)) }), `transition:${clipId}`);
}

export function removeTransition(clipId: string) {
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clipId ? { ...c, transition: null, kf: dropKeyframes(c.kf, 'transition') } : c)) }));
  if (editor.get().selectedTransition === clipId) editor.set({ selectedTransition: null });
}

// ---------------------------------------------------------------- markers

export function addMarker(t = playhead(), color = MARKER_COLORS[0]): string {
  const p = editor.get().project;
  const near = p.markers.find((m) => Math.abs(m.t - t) < 0.5 / fps());
  if (near) { toast('There is already a marker here'); return near.id; }
  const m: Marker = { id: uid('m'), t: Math.max(0, toFrame(t, fps())), color, note: '' };
  setProject((q) => ({ ...q, markers: [...q.markers, m].sort((a, b) => a.t - b.t) }));
  return m.id;
}

export function updateMarker(id: string, patch: Partial<Marker>, key = `marker:${id}`) {
  setProject((p) => ({ ...p, markers: p.markers.map((m) => (m.id === id ? { ...m, ...patch } : m)).sort((a, b) => a.t - b.t) }), key);
}

export function deleteMarker(id: string) {
  setProject((p) => ({ ...p, markers: p.markers.filter((m) => m.id !== id) }));
}

// ---------------------------------------------------------------- library hooks

export interface DropAt { track?: string | null | 'new'; start?: number }
const dropFrame = (at?: DropAt) => Math.max(0, at?.start === undefined ? playhead() : toFrame(at.start, fps()));

/** Add a sticker (3 s) on an overlay video track at the playhead (or the drop point). */
export function addSticker(id: string, at?: DropAt): string | null {
  if (!stickerById(id)) return null;
  const start = dropFrame(at);
  const dur = toFrame(STICKER_DURATION, fps());
  let clipId: string | null = null;
  setProject((p0) => {
    let p = p0;
    const main = mainTrack(p);
    const target = at?.track && at.track !== 'new' ? p.tracks.find((t) => t.id === at.track) : undefined;
    let track: string;
    if (at?.track === 'new') { const t = newTrack('media', p); p = insertTrack(p, t); track = t.id; }
    else if (target && target.type === 'media' && !target.locked && target.id !== main?.id && !collides(p, target.id, start, start + dur, new Set())) track = target.id;
    else ({ p, track } = freeTrack(p, 'media', start, dur, main?.id));
    const clip = newClip('sticker', track, start, dur, { sticker: id, graded: false });
    clipId = clip.id;
    return { ...p, clips: [...p.clips, clip] };
  });
  if (clipId) select([clipId], true);
  return clipId;
}

/** Add an effect clip (3 s) on an effect track: it applies to everything below it. */
export function addEffectClip(id: string, at?: DropAt): string | null {
  const def = effectDef(editor.get().project, id);
  if (!def) return null;
  const start = dropFrame(at);
  const dur = toFrame(EFFECT_DURATION, fps());
  let clipId: string | null = null;
  setProject((p0) => {
    let p = p0;
    const target = at?.track && at.track !== 'new' ? p.tracks.find((t) => t.id === at.track) : undefined;
    let track: string;
    if (at?.track === 'new') { const t = newTrack('effect', p); p = insertTrack(p, t); track = t.id; }
    else if (target && target.type === 'effect' && !target.locked && !collides(p, target.id, start, start + dur, new Set())) track = target.id;
    else ({ p, track } = freeTrack(p, 'effect', start, dur));
    const clip = newClip('effect', track, start, dur, { effect: { id, params: defaultsOf(def) }, graded: false });
    clipId = clip.id;
    return { ...p, clips: [...p.clips, clip] };
  });
  if (clipId) select([clipId], true);
  return clipId;
}

/** Add a clip drawn by one of the project's generator shaders (3 s) at the playhead or the drop point, over what is there. */
export function addShaderClip(id: string, at?: DropAt & { dur?: number }): string | null {
  const def = shaderDef(editor.get().project, id, 'generator');
  if (!def) return null;
  const start = dropFrame(at), dur = toFrame(at?.dur ?? EFFECT_DURATION, fps());
  let clipId: string | null = null;
  setProject((p0) => {
    let p = p0;
    const target = at?.track && at.track !== 'new' ? p.tracks.find((t) => t.id === at.track) : undefined;
    let track: string;
    if (at?.track === 'new') { const t = newTrack('media', p); p = insertTrack(p, t); track = t.id; }
    else if (target && target.type === 'media' && !target.locked && !collides(p, target.id, start, start + dur, new Set())) track = target.id;
    else ({ p, track } = freeTrack(p, 'media', start, dur));
    const clip = newClip('shader', track, start, dur, { effect: { id, params: shaderDefaults(def) }, graded: false });
    clipId = clip.id;
    return { ...p, clips: [...p.clips, clip] };
  });
  if (clipId) select([clipId], true);
  return clipId;
}

/** Name shown on an effect clip or a generated one. */
export const effectName = (c: Clip, p: Project = editor.get().project) => (c.kind === 'shader' ? generatorName(p, c) : isFilter(c) ? filterName(c) : effectDef(p, c.effect?.id)?.name) || 'Effect';

