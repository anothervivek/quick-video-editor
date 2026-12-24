// Timeline editing tools beyond the basics in actions.ts: time-map aware
// trimming, freeze frames, speed, reverse, transitions, markers, the clip
// clipboard, linkage (overlays follow the main track) and the library hooks
// (addSticker / addEffectClip) the side panels call on click.

import { editor, setProject, toast } from './editor';
import { seek, select } from './actions';
import { applyKeyframes, localTimeOf, shiftKeyframes, sourceTimeAt, splitClip } from './anim';
import {
  Clip, Keyframe, Marker, Project, Track, TrackType,
  clipDur, clipEnd, collides, filterName, hasSource, insertTrack, isFilter, newClip, newTrack, prevAdjacent, srcSpan, uid,
} from './project';
import { stickerById } from './stickers';
import { defaultParams, effectById } from './effects';
import { DEFAULT_TRANSITION_DUR, transitionById } from './transitions';
import { seqDuration, seqOf } from './compound';

export const STICKER_DURATION = 3;
export const EFFECT_DURATION = 3;
export const FREEZE_DURATION = 3;
export const SPEED_PRESETS = [0.25, 0.5, 1, 1.5, 2, 4];
export const MARKER_COLORS = ['#20d0da', '#ffd60a', '#ff6b6b', '#32d74b', '#bf5af2', '#ff9f0a'];

const EPS = 1e-4;
const fps = () => editor.get().project.canvas.fps || 30;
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

/** Clips that follow a main-track clip: linked to it, or starting inside it (overlays, text, stickers, effects). */
export function followersOf(p: Project, leader: Clip, mainId: string): Clip[] {
  const end = clipEnd(leader);
  return p.clips.filter((c) => c.track !== mainId && c.kind !== 'audio'
    && (c.linkedTo === leader.id || (!c.linkedTo && c.start >= leader.start - EPS && c.start < end - EPS)));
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
  const footage = (lead.kind === 'video' || lead.kind === 'audio') && !lead.freeze && !moved.freeze && lead.reverse === moved.reverse;
  if (!footage || local < 0) return shift;
  const src = sourceTimeAt(lead, Math.min(local, clipDur(lead)));
  if (src < moved.in - EPS || src > moved.out + EPS) return null;
  return moved.start + localTimeOf(moved, Math.max(moved.in, Math.min(moved.out, src)));
}

/**
 * With linkage on, keep the followers of every main-track clip that moved,
 * was trimmed or was retimed on the same moment of that clip (see followStart).
 * Followers in `skip` (being moved by the user) are left alone; a follower
 * that would collide stays put.
 */
export function applyLinkage(before: Project, after: Project, skip: Set<string> = new Set()): Project {
  if (!editor.get().linkage) return after;
  const main = mainTrack(before);
  if (!main) return after;
  const now = new Map(after.clips.map((c) => [c.id, c]));
  const moves = new Map<string, number>();
  for (const lead of before.clips) {
    if (lead.track !== main.id) continue;
    const moved = now.get(lead.id);
    if (!moved || moved === lead) continue;
    for (const f of followersOf(before, lead, main.id)) {
      if (skip.has(f.id) || moves.has(f.id) || before.tracks.find((t) => t.id === f.track)?.locked) continue;
      const start = followStart(lead, moved, f.start);
      if (start !== null && Math.abs(start - f.start) > EPS) moves.set(f.id, Math.max(0, start));
    }
  }
  if (!moves.size) return after;
  let p = after;
  for (const [id, start] of moves) {
    const c = p.clips.find((x) => x.id === id);
    if (!c) continue;
    if (collides(p, c.track, start, start + clipDur(c), new Set([id]))) continue;
    p = { ...p, clips: p.clips.map((x) => (x.id === id ? { ...x, start } : x)) };
  }
  return p;
}

// ---------------------------------------------------------------- making room

/**
 * After the clip ending at `from` on `track` grew by `delta` (or shrank), move
 * the later clips: by `delta` when `ripple`, otherwise only as far as needed
 * so nothing overlaps.
 */
function shiftAfter(p: Project, track: string, from: number, delta: number, ripple: boolean, skip: Set<string>): Project {
  const later = p.clips.filter((c) => c.track === track && !skip.has(c.id) && c.start >= from - EPS).sort((a, b) => a.start - b.start);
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

/** Keep every transition within its limits (after trims and speed changes). */
export function clampTransitions(p: Project): Project {
  let changed = false;
  const clips = p.clips.map((c) => {
    if (!c.transition) return c;
    const max = maxTransitionDur(p, c);
    if (max <= 0 || c.transition.dur <= max + EPS) return c;
    changed = true;
    return { ...c, transition: { ...c.transition, dur: max } };
  });
  return changed ? { ...p, clips } : p;
}

// ---------------------------------------------------------------- trimming (speed aware)

/** Is the clip's length tied to its source (so speed applies)? */
export const timedSource = (c: Clip) => hasSource(c) && !c.freeze;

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
  const others = p.clips.filter((o) => o.track === c.track && o.id !== c.id);
  const end = clipEnd(c);
  const minDur = 1 / (p.canvas.fps || 30);
  const timed = trimsSource(c);
  const avg = clipDur(c) > 0 ? (c.out - c.in) / clipDur(c) : 1; // source s per timeline s
  const mediaDur = mediaDuration(c);
  if (side === 'l') {
    // Source available before the left edge: `in` (forward) or what follows `out` (reversed).
    const room = timed ? (c.reverse ? mediaDur - c.out : c.in) / avg : Infinity;
    const prevEnd = ripple ? 0 : others.filter((o) => clipEnd(o) <= c.start + 1e-3).reduce((m, o) => Math.max(m, clipEnd(o)), 0);
    const lo = ripple ? c.start - room : Math.max(prevEnd, c.start - room, 0);
    return { lo, hi: end - minDur };
  }
  const room = timed ? (c.reverse ? c.in : mediaDur - c.out) / avg : Infinity;
  const nextStart = ripple ? Infinity : others.filter((o) => o.start >= end - 1e-3).reduce((m, o) => Math.min(m, o.start), Infinity);
  return { lo: c.start + minDur, hi: Math.min(nextStart, end + room) };
}

/**
 * The clip with one edge moved to timeline time `edge`. The source span
 * follows the time map (timeline duration = source span / speed), reversed
 * clips trim from the other end of the source, and keyframes stay on the
 * same picture.
 */
export function trimClip(c: Clip, side: 'l' | 'r', edge: number): Clip {
  const timed = trimsSource(c);
  if (side === 'l') {
    const d = edge - c.start;
    const kf = d && Object.keys(c.kf ?? {}).length ? shiftKeyframes(c.kf, d) : c.kf;
    if (!timed) return { ...c, start: edge, out: c.out - d, kf };
    const s = srcSpan(c, d);
    return c.reverse ? { ...c, start: edge, out: c.out - s, kf } : { ...c, start: edge, in: c.in + s, kf };
  }
  const dur = edge - c.start;
  if (!timed) return { ...c, out: c.in + dur };
  const s = srcSpan(c, dur);
  return c.reverse ? { ...c, in: c.out - s } : { ...c, out: c.in + s };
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

// ---------------------------------------------------------------- clip tools

/** The video under the playhead: the selected one, or the top one. */
function videoUnderPlayhead(): Clip | undefined {
  const s = editor.get();
  const t = s.time;
  const under = (c: Clip) => c.kind === 'video' && t >= c.start - EPS && t < clipEnd(c) - EPS;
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
  const { time: t, ripple } = editor.get();
  const local = t - c.start;
  const frame = 1 / fps();
  const src = sourceTimeAt(c, Math.min(local, clipDur(c) - frame / 2));
  const still: Clip = {
    ...applyKeyframes(c, local), id: uid('c'), start: t, freeze: true, in: src, out: src + FREEZE_DURATION,
    speed: 1, curve: null, reverse: false, kf: {}, anim: {}, transition: null, fadeIn: 0, fadeOut: 0, linkedTo: undefined,
  };
  let parts: Clip[];
  if (local < frame / 2) parts = [still, { ...c, start: c.start + FREEZE_DURATION }];
  else {
    const [left, right] = splitClip(c, local, uid('c'));
    parts = [left, still, { ...right, start: right.start + FREEZE_DURATION }];
  }
  setProject((p0) => {
    const skip = new Set(parts.map((x) => x.id));
    let p: Project = { ...p0, clips: p0.clips.flatMap((x) => (x.id === c.id ? parts : [x])) };
    p = shiftAfter(p, c.track, clipEnd(c), FREEZE_DURATION, ripple, skip);
    return applyLinkage(p0, p);
  });
  select([still.id]);
  toast('Added a 3 s freeze frame');
}

/** Constant speed for the selected video/audio clips. The start stays; the duration changes. */
export function setSpeed(speed: number, ids = editor.get().selection) {
  const v = Math.min(100, Math.max(0.1, speed));
  const { ripple } = editor.get();
  setProject((p0) => {
    let p = p0;
    for (const id of ids) {
      const c = p.clips.find((x) => x.id === id);
      if (!c || !timedSource(c)) continue;
      const oldDur = clipDur(c);
      const next: Clip = { ...c, speed: v, curve: null };
      const newDur = clipDur(next);
      const k = oldDur > 0 ? newDur / oldDur : 1;
      const kf: Record<string, Keyframe[]> = {};
      for (const [path, keys] of Object.entries(c.kf ?? {})) kf[path] = keys.map((key) => ({ ...key, t: key.t * k }));
      next.kf = kf;
      p = { ...p, clips: p.clips.map((x) => (x.id === id ? next : x)) };
      p = shiftAfter(p, c.track, clipEnd(c), newDur - oldDur, ripple, new Set([id]));
    }
    return clampTransitions(applyLinkage(p0, p));
  }, 'speed');
}

export function toggleReverse(ids = editor.get().selection) {
  const targets = editor.get().project.clips.filter((c) => ids.includes(c.id) && timedSource(c));
  if (!targets.length) return toast('Select a video or audio clip to reverse');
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
  const t = editor.get().time;
  const locked = new Set(editor.get().project.tracks.filter((x) => x.locked).map((x) => x.id));
  const under = (c: Clip) => !locked.has(c.track) && t > c.start + 0.01 && t < clipEnd(c) - 0.01;
  if (!editor.get().project.clips.some(under)) return toast('Move the playhead over a clip to split');
  setProject((p) => ({
    ...p,
    clips: p.clips.flatMap((c) => (under(c) ? splitClip(c, t - c.start, uid('c')) : [c])),
  }));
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
    // A clip that no longer has a neighbour before it can't keep its transition.
    return { ...p, clips: p.clips.map((c) => (c.transition && !prevAdjacent(p, c) ? { ...c, transition: null } : c)) };
  });
  editor.set({ selection: [] });
}

/** Move the selection by whole frames (if there's room). */
export function nudge(frames: number) {
  const sel = selected();
  if (!sel.length) return;
  const dt = frames / fps();
  const ids = new Set(sel.map((c) => c.id));
  setProject((p0) => {
    const p: Project = { ...p0, clips: p0.clips.map((c) => (ids.has(c.id) ? { ...c, start: c.start + dt } : c)) };
    const bad = p.clips.some((c) => ids.has(c.id) && (c.start < -EPS || collides(p, c.track, c.start, clipEnd(c), ids)));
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

/** Paste the copied clips at the playhead, keeping their spacing and tracks where there's room. */
export function pasteClips(at = editor.get().time) {
  if (!clipboard?.clips.length) return;
  const src = [...clipboard.clips].sort((a, b) => a.start - b.start);
  const types = clipboard.types;
  const offset = at - src[0].start;
  const added: string[] = [];
  setProject((p0) => {
    let p = p0;
    for (const c of src) {
      const start = Math.max(0, c.start + offset);
      const dur = clipDur(c);
      const type = types[c.track] ?? (c.kind === 'text' ? 'text' : c.kind === 'audio' ? 'audio' : c.kind === 'effect' ? 'effect' : 'media');
      let track = c.track;
      const same = p.tracks.find((t) => t.id === track);
      if (!same || same.locked || collides(p, track, start, start + dur, new Set())) ({ p, track } = freeTrack(p, type, start, dur));
      const copy: Clip = { ...structuredClone(c), id: uid('c'), track, start, linkedTo: undefined };
      if (copy.transition && !prevAdjacent({ ...p, clips: [...p.clips, copy] }, copy)) copy.transition = null;
      p = { ...p, clips: [...p.clips, copy] };
      added.push(copy.id);
    }
    return p;
  });
  select(added);
}

// ---------------------------------------------------------------- transitions

/** Longest transition allowed between a clip and the one before it. */
export function maxTransitionDur(p: Project, c: Clip): number {
  const prev = prevAdjacent(p, c);
  return prev ? Math.min(clipDur(prev), clipDur(c)) : 0;
}

/** Adjacent pairs on a track: the incoming clip of each cut and the cut time. */
export function cutsOn(p: Project, trackId: string): { t: number; from: Clip; to: Clip }[] {
  const clips = p.clips.filter((c) => c.track === trackId).sort((a, b) => a.start - b.start);
  const out: { t: number; from: Clip; to: Clip }[] = [];
  for (let i = 1; i < clips.length; i++) {
    if (Math.abs(clipEnd(clips[i - 1]) - clips[i].start) < 1 / 120) out.push({ t: clips[i].start, from: clips[i - 1], to: clips[i] });
  }
  return out;
}

/** Put transition `id` into clip `clipId` (from the clip before it) and select it. */
export function setTransition(clipId: string, id: string, dur?: number) {
  const p = editor.get().project;
  const c = p.clips.find((x) => x.id === clipId);
  if (!c || !transitionById(id)) return;
  const max = maxTransitionDur(p, c);
  if (max <= 0) return toast('Transitions go between two clips that touch');
  const d = Math.min(max, Math.max(0.1, dur ?? c.transition?.dur ?? DEFAULT_TRANSITION_DUR));
  setProject((q) => ({ ...q, clips: q.clips.map((x) => (x.id === clipId ? { ...x, transition: { id, dur: d } } : x)) }), `transition:${clipId}`);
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
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clipId ? { ...c, transition: null } : c)) }));
  if (editor.get().selectedTransition === clipId) editor.set({ selectedTransition: null });
}

// ---------------------------------------------------------------- markers

export function addMarker(t = editor.get().time, color = MARKER_COLORS[0]): string {
  const p = editor.get().project;
  const near = p.markers.find((m) => Math.abs(m.t - t) < 0.5 / fps());
  if (near) { toast('There is already a marker here'); return near.id; }
  const m: Marker = { id: uid('m'), t: Math.max(0, t), color, note: '' };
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

/** Add a sticker (3 s) on an overlay video track at the playhead (or the drop point). */
export function addSticker(id: string, at?: DropAt): string | null {
  if (!stickerById(id)) return null;
  const start = Math.max(0, at?.start ?? editor.get().time);
  let clipId: string | null = null;
  setProject((p0) => {
    let p = p0;
    const main = mainTrack(p);
    const target = at?.track && at.track !== 'new' ? p.tracks.find((t) => t.id === at.track) : undefined;
    let track: string;
    if (at?.track === 'new') { const t = newTrack('media', p); p = insertTrack(p, t); track = t.id; }
    else if (target && target.type === 'media' && target.id !== main?.id && !collides(p, target.id, start, start + STICKER_DURATION, new Set())) track = target.id;
    else ({ p, track } = freeTrack(p, 'media', start, STICKER_DURATION, main?.id));
    const clip = newClip('sticker', track, start, STICKER_DURATION, { sticker: id, graded: false });
    clipId = clip.id;
    return { ...p, clips: [...p.clips, clip] };
  });
  if (clipId) select([clipId], true);
  return clipId;
}

/** Add an effect clip (3 s) on an effect track: it applies to everything below it. */
export function addEffectClip(id: string, at?: DropAt): string | null {
  const def = effectById(id);
  if (!def) return null;
  const start = Math.max(0, at?.start ?? editor.get().time);
  let clipId: string | null = null;
  setProject((p0) => {
    let p = p0;
    const target = at?.track && at.track !== 'new' ? p.tracks.find((t) => t.id === at.track) : undefined;
    let track: string;
    if (at?.track === 'new') { const t = newTrack('effect', p); p = insertTrack(p, t); track = t.id; }
    else if (target && target.type === 'effect' && !collides(p, target.id, start, start + EFFECT_DURATION, new Set())) track = target.id;
    else ({ p, track } = freeTrack(p, 'effect', start, EFFECT_DURATION));
    const clip = newClip('effect', track, start, EFFECT_DURATION, { effect: { id, params: defaultParams(def) }, graded: false });
    clipId = clip.id;
    return { ...p, clips: [...p.clips, clip] };
  });
  if (clipId) select([clipId], true);
  return clipId;
}

/** Name shown on an effect clip. */
export const effectName = (c: Clip) => (isFilter(c) ? filterName(c) : effectById(c.effect?.id ?? '')?.name) || 'Effect';

