// Compound clips: selected clips nested into one clip that plays a timeline of
// its own (project.compounds[id], a Sequence). The compound clip's in/out are
// times inside that sequence, like a video's source in/out at speed 1.
//
// Playback and export see the nested clips in two ways:
// - compoundView(p, c): the sequence as a project with its clips placed at
//   timeline time, playing on in its transitions. compose.ts draws it into a
//   texture (the compound's picture), so the compound's own transform, mask,
//   effects and blend apply to the whole nest.
// - flattenProject(p): every leaf clip (nested ones included) at timeline time on
//   the top-level track of its compound, for the media elements, export frame
//   streams and the audio mix. Disabled clips are left out of both.
//
// Opening a compound swaps the timeline to the sequence (a view project with
// `nestOf`), with its own undo history; closing writes it back as one step.

import { createStore, useStore } from './store';
import { editor, labelNext, setProject, setRootResolver, toast, Snapshot } from './editor';
import { splitClip } from './anim';
import { setFrame, timing } from './timing';
import {
  Clip, Project, Sequence, Track, clipDur, clipEnd, collides, insertTrack, newClip, newTrack, uid, withClock
} from './project';

const EPS = 1e-4;
const MAX_DEPTH = 8;

export const isCompound = (c: Clip) => c.kind === 'compound';
export const seqOf = (p: Project, c: Clip): Sequence | undefined => (c.kind === 'compound' && c.nest ? p.compounds?.[c.nest] : undefined);

/** Length of a sequence's content (end of its last clip). */
export function seqDuration(s: Sequence | undefined): number {
  if (!s) return 0;
  let d = 0;
  for (const c of s.clips) d = Math.max(d, clipEnd(c));
  return d;
}

export function compoundName(p: Project, c: Clip): string {
  return seqOf(p, c)?.name ?? 'Compound clip';
}

// ---------------------------------------------------------------- disabled clips

const playableCache = new WeakMap<Project, Project>();

/** The project without disabled clips (what plays). Same object when nothing is disabled. */
export function playable(p: Project): Project {
  let hit = playableCache.get(p);
  if (hit) return hit;
  hit = p.clips.some((c) => c.disabled) ? { ...p, clips: p.clips.filter((c) => !c.disabled) } : p;
  playableCache.set(p, hit);
  return hit;
}

// ---------------------------------------------------------------- expansion

/** Part of clip n inside [from, to) (sequence time), time-map aware; null when it's outside. */
function cutTo(n: Clip, from: number, to: number): Clip | null {
  const s = n.start, e = clipEnd(n);
  if (e <= from + EPS || s >= to - EPS) return null;
  let v = n;
  if (s < from - EPS) {
    const cut = from - s;
    const [, right] = splitClip(v, cut, v.id);
    v = { ...right, fadeIn: Math.max(0, n.fadeIn - cut) };
  }
  if (clipEnd(v) > to + EPS) {
    const cut = to - v.start;
    const [left] = splitClip(v, cut, v.id);
    v = { ...left, fadeOut: Math.max(0, n.fadeOut - (e - to)) };
  }
  return v;
}

const expandCache = new WeakMap<Clip, { seq: Sequence; clips: Clip[] }>();

/**
 * The clips inside compound c at timeline time: cut to its window, moved by
 * (start - in), ids prefixed with the compound's id (stable, so media elements
 * and textures are reused frame to frame). They keep their nested track ids.
 */
export function expandCompound(p: Project, c: Clip): Clip[] {
  const seq = seqOf(p, c);
  if (!seq) return [];
  const hit = expandCache.get(c);
  if (hit && hit.seq === seq) return hit.clips;
  const off = c.start - c.in;
  const clips: Clip[] = [];
  for (const n of seq.clips) {
    if (n.disabled) continue;
    const v = cutTo(n, c.in, c.out);
    if (!v) continue;
    clips.push(placed(c, v, n.id, off));
  }
  expandCache.set(c, { seq, clips });
  return clips;
}

/** Clip v of the timeline inside c, at timeline time. */
function placed(c: Clip, v: Clip, id: string, off: number): Clip {
  const n = { ...v, id: c.id + '>' + id, start: v.start + off, linkedTo: undefined, group: undefined };
  // Cut pieces of a compound clip have the same noise inside.
  return c.clock || v.clock ? { ...n, clock: { at: v.clock?.at ?? 0, after: v.clock?.after ?? 0, id: `${c.clock?.id ?? c.id}>${v.clock?.id ?? id}` } } : n;
}

const wholeCache = new WeakMap<Clip, { seq: Sequence; clips: Clip[] }>();
/** All clips inside compound c at timeline time, not cut: what it shows of them is a matter of time (lib/timing.ts), so nothing in them starts anew at its edges. */
function wholeClips(p: Project, c: Clip): Clip[] {
  const seq = seqOf(p, c)!, hit = wholeCache.get(c);
  if (hit && hit.seq === seq) return hit.clips;
  const clips = seq.clips.filter((n) => !n.disabled).map((n) => placed(c, n, n.id, c.start - c.in));
  wholeCache.set(c, { seq, clips });
  return clips;
}

const viewCache = new WeakMap<Clip, { seq: Sequence; p: Project; root: Project['canvas']; before: number; after: number }>();

/** The sequence of compound c as a project at timeline time (for drawing its picture). */
export function compoundView(p: Project, c: Clip): Project {
  const seq = seqOf(p, c)!;
  const x = timing(p).by.get(c), before = x ? c.start - x.from : 0, after = x ? Math.max(0, x.to - x.end) : 0;
  const hit = viewCache.get(c);
  if (hit && hit.before === before && hit.after === after && hit.seq === seq && hit.p.compounds === p.compounds && hit.p.shaders === p.shaders && hit.root === p.canvas) return hit.p;
  const view: Project = { ...p, canvas: p.canvas, tracks: seq.tracks, clips: wholeClips(p, c), markers: [], nestOf: undefined };
  // No blurred / image background inside a nest: empty areas stay transparent.
  if (p.canvas.bgMode !== 'color') view.canvas = { ...p.canvas, bgMode: 'color' };
  setFrame(view, { from: c.start, to: clipEnd(c), before, after });
  viewCache.set(c, { seq, p: view, root: p.canvas, before, after });
  return view;
}

const flatCache = new WeakMap<Project, Project>();

/**
 * Every clip that plays, at timeline time: top-level clips plus the clips
 * inside compounds (recursively) on their compound's track. Nested muted tracks
 * and the compound's volume / mute carry over to the nested sound.
 */
export function flattenProject(p0: Project): Project {
  const hit = flatCache.get(p0);
  if (hit) return hit;
  const p = playable(p0);
  let out = p;
  if (p.clips.some(isCompound)) {
    const clips: Clip[] = [];
    const walk = (c: Clip, track: string, vol: number, mute: boolean, depth: number, ctx: Project, mutedTracks: Set<string>) => {
      if (!isCompound(c)) {
        const quiet = mute || mutedTracks.has(c.track);
        const v: Clip = c.track === track && vol === 1 && !quiet ? c
          : { ...c, track, volume: c.volume * vol, audio: quiet ? { ...c.audio, mute: true } : c.audio };
        clips.push(v);
        return;
      }
      if (depth >= MAX_DEPTH) return;
      const seq = seqOf(ctx, c);
      if (!seq) return;
      const muted = new Set(seq.tracks.filter((t) => t.muted).map((t) => t.id));
      const k = vol * Math.max(0, c.volume / 100);
      const m = mute || !!c.audio?.mute || mutedTracks.has(c.track);
      for (const v of expandCompound(ctx, c)) walk(v, track, k, m, depth + 1, ctx, muted);
    };
    for (const c of p.clips) {
      if (isCompound(c)) walk(c, c.track, 1, false, 0, p, new Set());
      else clips.push(c);
    }
    out = { ...p, clips };
  }
  flatCache.set(p0, out);
  return out;
}

/** Does compound `id` (directly or deeper) contain a compound of sequence `seqId`? (no cycles) */
function contains(p: Project, seq: Sequence, seqId: string, depth = 0): boolean {
  if (depth > MAX_DEPTH) return true;
  return seq.clips.some((c) => c.kind === 'compound' && c.nest && (c.nest === seqId || (p.compounds?.[c.nest] && contains(p, p.compounds[c.nest], seqId, depth + 1))));
}

// ---------------------------------------------------------------- making and breaking

/**
 * Nest clips into a compound clip in their place. The compound goes on the
 * lowest video track among them (or a free video track). Returns its id.
 */
export function makeCompound(ids = editor.get().selection, name?: string): string | null {
  const s = editor.get();
  const p0 = s.project;
  const picked = p0.clips.filter((c) => ids.includes(c.id));
  if (!picked.length) { toast('Select the clips to nest into a compound clip'); return null; }
  const t0 = Math.min(...picked.map((c) => c.start));
  const t1 = Math.max(...picked.map(clipEnd));
  const used = new Set(picked.map((c) => c.track));
  const trackMap = new Map<string, string>();
  const tracks: Track[] = [];
  for (const t of p0.tracks) {
    if (!used.has(t.id)) continue;
    const nt: Track = { ...t, id: uid('t'), locked: false, solo: false };
    trackMap.set(t.id, nt.id);
    tracks.push(nt);
  }
  const seqId = uid('q');
  const n = Object.keys(p0.compounds ?? {}).length + 1;
  const seq: Sequence = {
    id: seqId,
    name: name || `Compound ${n}`,
    tracks,
    clips: picked.map((c) => ({ ...c, start: c.start - t0, track: trackMap.get(c.track)!, linkedTo: undefined })),
  };
  const gone = new Set(picked.map((c) => c.id));
  let p: Project = { ...p0, clips: p0.clips.filter((c) => !gone.has(c.id)), compounds: { ...(p0.compounds ?? {}), [seqId]: seq } };
  // Lowest (bottom-most) video track that held a picked clip and has room.
  const mediaTracks = p.tracks.filter((t) => t.type === 'media' && used.has(t.id)).reverse();
  let track = mediaTracks.find((t) => !t.locked && !collides(p, t.id, t0, t1, new Set()))?.id;
  if (!track) {
    const free = [...p.tracks].reverse().find((t) => t.type === 'media' && !t.locked && !collides(p, t.id, t0, t1, new Set()));
    if (free) track = free.id;
    else { const nt = newTrack('media', p); p = insertTrack(p, nt); track = nt.id; }
  }
  const clip = newClip('compound', track, t0, t1 - t0, { nest: seqId, graded: false });
  p = { ...p, clips: [...p.clips, clip] };
  labelNext(`Make compound clip “${seq.name}”`);
  editor.set({ selection: [clip.id], selectedTransition: null });
  setProjectRaw(p);
  return clip.id;
}

/** Put a compound's clips back on the timeline (on new tracks where they don't fit). */
export function breakCompound(id = editor.get().selection[0]): string[] {
  const p0 = editor.get().project;
  const c = p0.clips.find((x) => x.id === id);
  const seq = c && seqOf(p0, c);
  if (!c || !seq) { toast('Select a compound clip'); return []; }
  let p: Project = { ...p0, clips: p0.clips.filter((x) => x.id !== c.id) };
  const inner = expandCompound(p0, c).map((v) => { const id = uid('c'); return withClock({ ...v, id }, v.clock?.at ?? 0, v.clock?.after ?? 0, v.clock?.id ?? v.id); });
  // Each nested track lands on a track of the same type that has room, top to bottom as in the nest.
  const landed: Clip[] = [];
  const order = [...seq.tracks];
  for (const nt of order) {
    const mine = inner.filter((v) => v.track === nt.id);
    if (!mine.length) continue;
    const fits = (t: Track) => t.type === nt.type && !t.locked && mine.every((v) => !collides({ ...p, clips: [...p.clips, ...landed] }, t.id, v.start, clipEnd(v), new Set()));
    let target = (nt.type === 'media' && fits(p.tracks.find((t) => t.id === c.track)!) ? p.tracks.find((t) => t.id === c.track) : undefined)
      ?? p.tracks.find(fits);
    if (!target) { target = { ...newTrack(nt.type, p), name: nt.name }; p = insertTrack(p, target); }
    for (const v of mine) landed.push({ ...v, track: target.id });
  }
  p = { ...p, clips: [...p.clips, ...landed] };
  // Drop the sequence when nothing else uses it.
  const still = (q: Project) => q.clips.some((x) => x.nest === seq.id) || Object.values(q.compounds ?? {}).some((s) => s.clips.some((x) => x.nest === seq.id));
  if (!still(p) && p.compounds) { const { [seq.id]: _gone, ...rest } = p.compounds; p = { ...p, compounds: rest }; }
  labelNext(`Break apart “${seq.name}”`);
  editor.set({ selection: landed.map((x) => x.id) });
  setProjectRaw(p);
  return landed.map((x) => x.id);
}

/** Rename a compound's sequence. */
export function renameCompound(id: string, name: string) {
  const p0 = editor.get().project;
  const c = p0.clips.find((x) => x.id === id);
  const seq = c && seqOf(p0, c);
  if (!seq || !name.trim()) return;
  labelNext('Rename compound clip');
  setProjectRaw({ ...p0, compounds: { ...p0.compounds, [seq.id]: { ...seq, name: name.trim() } } });
}

function setProjectRaw(p: Project) {
  setProject(() => p);
}

// ---------------------------------------------------------------- opening a compound in the timeline

interface NestLevel {
  root: Project; // the project (or outer view) the compound sits in
  clipId: string;
  seqId: string;
  name: string;
  past: Snapshot[];
  future: Snapshot[];
  time: number;
  opened: Project; // the view as it was opened (unchanged = nothing to write back)
}

export const nest = createStore<{ stack: NestLevel[] }>({ stack: [] });
export const useNest = <U>(sel: (s: { stack: NestLevel[] }) => U) => useStore(nest, sel);

/** Write the open view back into the level below it. */
function writeBack(level: NestLevel, view: Project): Project {
  const seq = level.root.compounds?.[level.seqId] ?? view.compounds?.[level.seqId];
  const name = seq?.name ?? level.name;
  const nextSeq: Sequence = { id: level.seqId, name, tracks: view.tracks, clips: view.clips };
  const compounds = { ...(view.compounds ?? {}), [level.seqId]: nextSeq };
  const dur = seqDuration(nextSeq);
  const fps = view.canvas.fps || 30;
  const clips = level.root.clips.map((c) => {
    if (c.id !== level.clipId) return c;
    // The compound can't show past the end of what's inside it any more.
    const out = Math.max(c.in + 1 / fps, Math.min(c.out, dur));
    return out !== c.out ? { ...c, out } : c;
  });
  return { ...level.root, media: view.media ?? level.root.media, canvas: view.canvas, name: view.name ?? level.root.name, clips, compounds, ...(view.shaders ? { shaders: view.shaders } : {}) };
}

/** The full project behind the current view (for saving and exporting). */
export function rootOf(p: Project): Project {
  const stack = nest.get().stack;
  if (!stack.length || !p.nestOf) return p;
  let view = p;
  for (let i = stack.length - 1; i >= 0; i--) view = writeBack(stack[i], view);
  return view;
}
setRootResolver(rootOf);

/** Open a compound clip in the timeline (edit inside it). */
export function openCompound(id = editor.get().selection[0]): boolean {
  const s = editor.get();
  const c = s.project.clips.find((x) => x.id === id);
  const seq = c && seqOf(s.project, c);
  if (!c || !seq) { toast('Select a compound clip to open'); return false; }
  const view: Project = {
    ...(s.project.name ? { name: s.project.name } : {}), media: s.project.media, canvas: s.project.canvas, tracks: seq.tracks, clips: seq.clips, markers: [],
    masterVolume: 0, compounds: s.project.compounds, nestOf: seq.id, ...(s.project.shaders ? { shaders: s.project.shaders } : {}),
  };
  const level: NestLevel = { root: s.project, clipId: c.id, seqId: seq.id, name: seq.name, past: s.past, future: s.future, time: s.time, opened: view };
  nest.set((n) => ({ stack: [...n.stack, level] }));
  const inner = Math.max(0, Math.min(seqDuration(seq), s.time - c.start + c.in));
  editor.set({ project: view, past: [], future: [], selection: [], selectedTransition: null, time: inner, pps: null });
  return true;
}

/** Close the open compound (or `levels` of them), back to the timeline it sits in. */
export function closeCompound(levels = 1): boolean {
  let done = false;
  for (let i = 0; i < levels; i++) {
    const stack = nest.get().stack;
    const level = stack[stack.length - 1];
    if (!level) break;
    const s = editor.get();
    const changed = s.project !== level.opened;
    const root = changed ? writeBack(level, s.project) : level.root;
    const c = root.clips.find((x) => x.id === level.clipId);
    const time = c ? Math.max(c.start, Math.min(clipEnd(c), c.start + s.time - c.in)) : level.time;
    nest.set({ stack: stack.slice(0, -1) });
    editor.set({
      project: root,
      past: changed ? [...level.past.slice(-99), { params: s.params, project: level.root, label: `Edit inside “${level.name}”`, at: Date.now() }] : level.past,
      future: changed ? [] : level.future,
      selection: c ? [c.id] : [],
      selectedTransition: null,
      time: Number.isFinite(time) ? time : level.time,
      pps: null,
    });
    done = true;
  }
  return done;
}

/** Close every open compound. */
export function closeAllCompounds() {
  closeCompound(nest.get().stack.length);
}

// Another project was loaded while a compound was open: forget the stack.
editor.subscribe(() => {
  const stack = nest.get().stack;
  if (stack.length && !editor.get().project.nestOf) nest.set({ stack: [] });
});

/** Breadcrumb: the project, then each open compound. */
export function nestPath(): string[] {
  return nest.get().stack.map((l) => l.root.compounds?.[l.seqId]?.name ?? l.name);
}

export { contains as compoundContains };

/** Total duration covered by a compound's content inside its window (for labels). */
export const compoundSpan = (c: Clip) => clipDur(c);
