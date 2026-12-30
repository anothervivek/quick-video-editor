// Extra pictures a custom shader reads (docs/FX.md): other clips, files and
// mattes. Which ones a clip asks for, and when their videos have to be decoded:
// the player's elements and the export's decoders only know the clips that show,
// so decodeList() adds the ones that are only read ("source only" clips, files).

import type { MediaItem } from './api';
import { compoundView, flattenProject, playable, seqOf } from './compound';
import { Clip, Project, clipDur, clipEnd, newClip, transitionSpan } from './project';
import type { InputRef } from './shaders';
import { Timed, timing } from './timing';

/** One input a clip asks for. `slot` tells the uses of one clip apart. */
export interface UsedInput { slot: string; ref: InputRef; transition?: boolean }

export function inputsOf(c: Clip): UsedInput[] {
  const out: UsedInput[] = [];
  const add = (at: string, inputs: Record<string, InputRef> | undefined, transition?: boolean) => {
    for (const [k, ref] of Object.entries(inputs ?? {})) if (ref && (ref.clip || ref.media)) out.push({ slot: `${at}.${k}`, ref, transition });
  };
  c.effects?.forEach((e, i) => add('e' + i, e.inputs));
  add('e', c.effect?.inputs);
  if (c.transition) add('t', c.transition.inputs, true);
  if (c.model?.env && (c.model.env.clip || c.model.env.media)) out.push({ slot: 'env', ref: c.model.env });
  return out;
}

const SILENT = { volume: 0, linkedTo: undefined, group: undefined, transition: null, effects: [], effect: undefined, model: undefined, matteMedia: undefined, removeBg: false, cutout: undefined, matte: undefined, echo: undefined, ghost: undefined, stabilize: 'off' as const, smooth: 'off' as const };

const mattes = new WeakMap<Clip, Clip>();
/** The matte file of a clip as a (silent) clip with the same timing (time keyframes and in-between frames too), so it is decoded like any other video. */
export function matteClip(c: Clip): Clip {
  let hit = mattes.get(c);
  if (!hit) {
    const still = c.kind === 'video' ? { smooth: c.smooth } : { kind: 'video' as const, in: 0, out: clipDur(c), speed: 1, curve: null, reverse: false, freeze: false };
    hit = { ...c, ...SILENT, ...still, id: 'mat:' + c.id, media: c.matteMedia };
    mattes.set(c, hit);
  }
  return hit;
}

const files = new WeakMap<InputRef, Map<string, Clip>>();
/** A video file read by clip c, as a (silent) clip that plays from `ref.time` while c does. */
export function fileClip(c: Clip, slot: string, ref: InputRef): Clip {
  let per = files.get(ref);
  if (!per) files.set(ref, (per = new Map()));
  const id = `med:${c.id}:${slot}`, from = Math.max(0, ref.time ?? 0), dur = clipDur(c);
  let hit = per.get(id);
  if (!hit || hit.start !== c.start || hit.out - hit.in !== dur) {
    hit = { ...newClip('video', c.track, c.start, dur), ...SILENT, id, media: ref.media, in: from, out: from + dur };
    per.set(id, hit);
  }
  return hit;
}

const EPS = 1e-4;
/** The part of time in which a clip can be read: before and after it, its first and last picture hold. */
export const holdOf = (c: Clip): [number, number] => [c.start, Math.max(c.start, clipEnd(c) - EPS)];
export const holdAt = (t: number, h: readonly [number, number] | undefined) => (h ? Math.max(h[0], Math.min(h[1], t)) : t);

const nestLists = new WeakMap<Clip, { seq: unknown; clips: Map<string, Clip> }>();
/** Finds a clip by the id an InputRef has: the clips of the same timeline, disabled and hidden ones too (inside a compound, at timeline time). */
export function finder(p: Project, compound?: Clip): (id: string) => Clip | undefined {
  if (!compound) return (id) => p.clips.find((c) => c.id === id);
  const seq = seqOf(p, compound);
  let hit = nestLists.get(compound);
  if (!hit || hit.seq !== seq) {
    const off = compound.start - compound.in;
    hit = { seq, clips: new Map((seq?.clips ?? []).map((n) => [n.id, { ...n, id: compound.id + '>' + n.id, start: n.start + off, linkedTo: undefined, group: undefined }])) };
    nestLists.set(compound, hit);
  }
  return (id) => hit!.clips.get(id);
}

/** What shaders read, over the whole timeline: videos with the times they are read at, every clip that is read, and pictures. */
export interface InputUse { videos: Timed[]; clips: Clip[]; images: Set<string> }

const uses = new WeakMap<Project, { media: MediaItem[]; use: InputUse }>();
export function inputUse(p0: Project, media: MediaItem[]): InputUse {
  const hit = uses.get(p0);
  if (hit && hit.media === media) return hit.use;
  const videos: Timed[] = [], clips = new Map<string, Clip>(), images = new Set<string>();
  type Hold = readonly [number, number] | undefined;
  type Find = (id: string) => Clip | undefined;
  const isImage = (name: string) => media.find((m) => m.name === name)?.kind === 'image';
  const video = (clip: Clip, from: number, to: number, hold: Hold) => { clips.set(clip.id, clip); videos.push({ clip, from, to, end: to, input: true, hold }); };

  /** Clip c is drawn from..to: what it reads. */
  const read = (c: Clip, from: number, to: number, p: Project, find: Find, hold: Hold, path: string[]) => {
    if (c.matteMedia) { if (isImage(c.matteMedia)) images.add(c.matteMedia); else video(matteClip(c), from, to, hold); }
    for (const { slot, ref, transition } of inputsOf(c)) {
      const s = transitionSpan(c.transition);
      const a = transition ? Math.max(from, c.start - s.before) : from, b = transition ? Math.min(to, c.start + s.after) : to;
      if (b <= a) continue;
      if (ref.clip) { const x = find(ref.clip); if (x) need(x, a, b, p, find, path); }
      else if (isImage(ref.media!)) images.add(ref.media!);
      else video(fileClip(c, slot, ref), a, b, hold);
    }
    if (c.kind === 'compound' && seqOf(p, c) && path.length < 8) shown(compoundView(p, c), from, to, finder(p, c), hold, [...path, c.id]);
  };
  /** Clip x is read as a whole picture from..to. */
  const need = (x: Clip, from: number, to: number, p: Project, find: Find, path: string[]) => {
    if (path.includes(x.id) || path.length > 8) return;
    const hold = holdOf(x);
    clips.set(x.id, x);
    if (x.kind === 'video' && x.media) video(x, from, to, hold);
    read(x, from, to, p, find, hold, [...path, x.id]);
    // The clips inside a compound that nothing shows.
    if (x.kind === 'compound' && seqOf(p, x)) inside(x, from, to, p, hold, path.length);
  };
  const inside = (x: Clip, from: number, to: number, p: Project, hold: readonly [number, number], depth: number) => {
    const view = compoundView(p, x);
    for (const y of timing(view).shown) {
      const parts = [[Math.max(from, y.from, hold[0]), Math.min(to, y.to, hold[1])]];
      if (y.from <= hold[0] && hold[0] < y.to) parts.push([from, Math.min(to, hold[0])]);
      if (y.from <= hold[1] && hold[1] < y.to) parts.push([Math.max(from, hold[1]), to]);
      for (const [a, b] of parts) {
        if (b <= a) continue;
        clips.set(y.clip.id, y.clip);
        if (y.clip.kind === 'video' && y.clip.media) video(y.clip, a, b, hold);
        if (y.clip.kind === 'compound' && seqOf(view, y.clip) && depth < 8) inside(y.clip, a, b, view, hold, depth + 1);
      }
    }
  };
  const shown = (p: Project, lo: number, hi: number, find: Find, hold: Hold, path: string[]) => {
    for (const x of timing(p).shown) {
      const a = Math.max(lo, x.from), b = Math.min(hi, x.to);
      if (b > a) read(x.clip, a, b, p, find, hold, path);
    }
  };
  // Nothing to look for in most projects.
  const any = [p0.clips, ...Object.values(p0.compounds ?? {}).map((s) => s.clips)].some((list) => list.some((c) => c.matteMedia || inputsOf(c).length));
  if (any) shown(playable(p0), 0, Infinity, finder(p0), undefined, []);
  const use = { videos, clips: [...clips.values()], images };
  uses.set(p0, { media, use });
  return use;
}

const pictureLists = new WeakMap<Project, Timed[]>();
/** Every clip that shows, the ones inside compound clips too, and when: the transitions of all of them included. */
export function pictures(p0: Project): Timed[] {
  let out = pictureLists.get(p0);
  if (out) return out;
  const list: Timed[] = [];
  const walk = (p: Project, lo: number, hi: number, depth: number) => {
    for (const x of timing(p).shown) {
      const from = Math.max(lo, x.from), to = Math.min(hi, x.to);
      if (to <= from) continue;
      if (x.clip.kind !== 'compound') list.push(depth ? { ...x, from, to } : x);
      else if (seqOf(p, x.clip) && depth < 8) walk(compoundView(p, x.clip), from, to, depth + 1);
    }
  };
  const p = playable(p0);
  if (p.clips.some((c) => c.kind === 'compound')) walk(p, -Infinity, Infinity, 0); else out = timing(p).shown;
  pictureLists.set(p0, (out ??= list));
  return out;
}

const byClip = new WeakMap<Project, Map<Clip, Timed>>();
/** When clip c (or the clip c is the matte of) shows, or undefined when nothing shows it. */
export function shownAs(p: Project, c: Clip): Timed | undefined {
  let m = byClip.get(p);
  if (!m) {
    byClip.set(p, (m = new Map()));
    for (const x of pictures(p)) { m.set(x.clip, x); if (x.clip.matteMedia) m.set(matteClip(x.clip), x); }
  }
  return m.get(c);
}

const lists = new WeakMap<Project, Map<string, { media: MediaItem[]; list: Timed[] }>>();
/**
 * Every clip with the times its source has to be decoded: the ones that play
 * (`hidden`: also on hidden tracks, for their sound) and the ones shaders read
 * (`input`: silent; `hold`: outside this time the first or last picture stands).
 * A clip can be in the list more than once, never twice at the same time.
 */
export function decodeList(p0: Project, media: MediaItem[], hidden = false): Timed[] {
  const key = hidden ? 'all' : 'shown';
  let per = lists.get(p0);
  if (!per) lists.set(p0, (per = new Map()));
  const hit = per.get(key);
  if (hit && hit.media === media) return hit.list;
  const shows = pictures(p0), seen = new Set(shows.map((x) => x.clip.id));
  const base = hidden ? [...shows, ...timing(flattenProject(p0)).all.filter((x) => !seen.has(x.clip.id))] : shows;
  const { videos } = inputUse(p0, media);
  let list = base;
  if (videos.length) {
    list = [...base];
    const by = new Map<string, Timed[]>();
    for (const v of videos) by.set(v.clip.id, [...(by.get(v.clip.id) ?? []), v]);
    for (const [id, all] of by) {
      // The readers' times joined, without the times the clip shows by itself.
      const own = base.filter((x) => x.clip.id === id);
      all.sort((a, b) => a.from - b.from);
      const joined: [number, number][] = [];
      for (const v of all) { const last = joined[joined.length - 1]; if (last && v.from <= last[1] + EPS) last[1] = Math.max(last[1], v.to); else joined.push([v.from, v.to]); }
      let free = joined;
      for (const o of own) free = free.flatMap(([a, b]): [number, number][] => (o.to <= a || o.from >= b ? [[a, b]] : [[a, o.from], [o.to, b]].filter(([x, y]) => y > x + EPS) as [number, number][]));
      for (const [from, to] of free) list.push({ ...all[0], from, to, end: to });
    }
  }
  per.set(key, { media, list });
  return list;
}

/** Every clip that is drawn somewhere: what an export loads before it starts. */
export const drawnClips = (p0: Project, media: MediaItem[]): Clip[] => [...pictures(p0).map((x) => x.clip), ...inputUse(p0, media).clips];
