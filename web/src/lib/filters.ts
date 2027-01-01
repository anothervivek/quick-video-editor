// Filters (built-in looks and LUTs) as layers on the timeline. A filter layer is
// an effect clip whose effect is 'filter' and whose `adjust` holds the look or
// the LUT; it colors every picture below it while it plays.

import { select } from './actions';
import { LookParams, lookOf, lookTargets, applyLook, withLook } from './color/looks';
import { editor, labelNext, setParams, setProject, useEditor, EditorState } from './editor';
import {
  Clip, ClipAdjust, DEFAULT_ADJUST, FILTER, Project, clipDur, clipEnd, collides, filterName, insertTrack, isFilter, newClip, newTrack, visibleAt,
} from './project';
import { DropAt, EFFECT_DURATION, removeClips } from './timeline-actions';

export type FilterRef = { look: { id: string; name: string; p: LookParams } } | { lut: string };

const adjustFor = (f: FilterRef, amount = 100): ClipAdjust => ('look' in f ? withLook(DEFAULT_ADJUST, f.look, amount) : { ...DEFAULT_ADJUST, lut: { id: f.lut, intensity: amount } });

/** What a filter covers when it lands at time t: the shot there (on `track` if it has one), or 3 s where there is none. */
export function filterSpan(p: Project, t: number, track?: string | null): { start: number; dur: number } {
  const at = p.clips.filter((c) => (c.kind === 'video' || c.kind === 'image' || c.kind === 'compound' || c.kind === 'shader' || c.kind === 'model') && t >= c.start - 1e-4 && t < clipEnd(c) - 1e-3);
  const order = new Map(p.tracks.map((x, i) => [x.id, i]));
  const shot = at.find((c) => c.track === track) ?? at.sort((a, b) => order.get(b.track)! - order.get(a.track)!)[0];
  return shot ? { start: shot.start, dur: clipDur(shot) } : { start: Math.max(0, t), dur: EFFECT_DURATION };
}

/** An effect track with room, under the text so titles keep their colors; a new one if there is none. */
function filterTrack(p: Project, start: number, dur: number, want?: string | null): { p: Project; track: string } {
  const free = (id: string) => !collides(p, id, start, start + dur, new Set());
  const lastText = p.tracks.reduce((m, t, i) => (t.type === 'text' ? i : m), -1);
  const usable = p.tracks.filter((t, i) => t.type === 'effect' && !t.locked && !t.hidden && free(t.id) && (t.id === want || i > lastText));
  const hit = usable.find((t) => t.id === want) ?? usable[0];
  if (hit && want !== 'new') return { p, track: hit.id };
  const track = newTrack('effect', p);
  const media = p.tracks.findIndex((t) => t.type === 'media');
  if (media < 0) return { p: insertTrack(p, track), track: track.id };
  // Above the filters already there, below everything else.
  let i = media;
  while (i > 0 && p.tracks[i - 1].type === 'effect') i--;
  return { p: { ...p, tracks: [...p.tracks.slice(0, i), track, ...p.tracks.slice(i)] }, track: track.id };
}

/** Put a filter on the timeline at the playhead (or a drop point) and select it. */
export function addFilterClip(f: FilterRef, at?: DropAt): string {
  const { start, dur } = filterSpan(editor.get().project, at?.start ?? editor.get().time, at?.track);
  const adjust = adjustFor(f);
  let id = '';
  setProject((p0) => {
    const { p, track } = filterTrack(p0, start, dur, at?.track);
    const clip = newClip('effect', track, start, dur, { effect: { id: FILTER, params: {} }, adjust, graded: false });
    id = clip.id;
    return { ...p, clips: [...p.clips, clip] };
  });
  select([id], true);
  return id;
}

/** The filter layer the library acts on: the selected one, else the top one under the playhead. */
export function activeFilter(s: Pick<EditorState, 'project' | 'selection' | 'time'> = editor.get()): Clip | undefined {
  const sel = s.selection.length === 1 ? s.project.clips.find((c) => c.id === s.selection[0]) : undefined;
  if (sel && isFilter(sel)) return sel;
  if (!s.project.clips.some(isFilter)) return undefined;
  return visibleAt(s.project, s.time).reverse().find((c) => isFilter(c) && !c.disabled);
}
export const useActiveFilter = () => useEditor((s) => activeFilter(s));

/** Tap a filter: adds it to the timeline, or swaps the one that is there. `stack` (⇧-click) adds another on top. */
export function tapFilter(f: FilterRef, stack = false) {
  const cur = stack ? undefined : activeFilter();
  if (!cur) return addFilterClip(f);
  const adjust = adjustFor(f);
  labelNext(`Filter: ${filterName({ adjust })}`);
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === cur.id ? { ...c, adjust } : c)) }));
  select([cur.id], true);
  return cur.id;
}

/**
 * Lay a filter over stretches of the edit (the assistant's apply_look; null takes
 * filters off). Filter layers inside a stretch are replaced; one that reaches
 * past it belongs to more than was asked for and stays. Returns the new layers.
 */
export function filterSpans(f: FilterRef | null, spans: { start: number; end: number }[], amount = 100): string[] {
  const made: string[] = [];
  const inside = (c: Clip) => spans.some((s) => c.start > s.start - 0.05 && clipEnd(c) < s.end + 0.05);
  const locked = new Set(editor.get().project.tracks.filter((t) => t.locked).map((t) => t.id));
  setProject((p0) => spans.reduce((q, s) => {
    if (!f) return q;
    const { p, track } = filterTrack(q, s.start, s.end - s.start);
    const clip = newClip('effect', track, s.start, s.end - s.start, { effect: { id: FILTER, params: {} }, adjust: adjustFor(f, amount), graded: false });
    made.push(clip.id);
    return { ...p, clips: [...p.clips, clip] };
  }, { ...p0, clips: p0.clips.filter((c) => !(isFilter(c) && !locked.has(c.track) && inside(c))) }));
  return made;
}

/** "None": take the filter layer off; with none there, the filter older edits kept on their clips or the whole edit. */
export function clearFilter() {
  const cur = activeFilter();
  if (cur) return removeClips([cur.id], false);
  const s = editor.get();
  if (s.params.lut.id) setParams((p) => ({ ...p, lut: { ...p.lut, id: null } }));
  if (lookTargets().clips.some((c) => lookOf(c))) applyLook(null);
}
