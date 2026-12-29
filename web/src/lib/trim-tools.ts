// Professional trim tools. Each edit is a pure function on a Project (for the
// timeline's live drags and for MCP tools) plus a store-level wrapper that
// makes it one named undo step.
//
// - ripple: trim an edge; later clips on the track move to stay attached
// - roll:   move the cut between two touching clips (one gets longer, the other shorter)
// - slip:   change which part of the source a clip shows; it stays put, same length
// - slide:  move a clip between its neighbours; they trim to fill, total length unchanged

import { createStore, useStore } from './store';
import { editor, labelNext, setProject, toast } from './editor';
import { Clip, Project, clipDur, clipEnd, clipsOn, fpsOf, nextAdjacent, prevAdjacent, tidyProject, toFrame, remapped } from './project';
import { applyLinkage, mediaDuration, rippleTrim, trimClip, trimRange, trimsSource } from './timeline-actions';
import { isLocked } from './track-tools';
import { sourceSpan } from './anim';
import { slipTime } from './time-remap';

export type EditTool = 'select' | 'ripple' | 'roll' | 'slip' | 'slide';

export const TOOLS: { id: EditTool; label: string; hint: string; action: string }[] = [
  { id: 'select', label: 'Select', hint: 'Move clips; drag an edge to trim', action: 'toolSelect' },
  { id: 'ripple', label: 'Ripple trim', hint: 'Trim an edge; later clips on the track follow', action: 'toolRipple' },
  { id: 'roll', label: 'Roll', hint: 'Drag a cut between two clips to move it', action: 'toolRoll' },
  { id: 'slip', label: 'Slip', hint: 'Drag a clip to change the part of the source it shows', action: 'toolSlip' },
  { id: 'slide', label: 'Slide', hint: 'Drag a clip between its neighbours; they trim to fit', action: 'toolSlide' },
];

export const tools = createStore<{ tool: EditTool }>({ tool: 'select' });
export const useTool = () => useStore(tools, (s) => s.tool);
export function setTool(tool: EditTool) {
  tools.set({ tool });
}

const EPS = 1e-6;
const minDur = (p: Project) => 1 / fpsOf(p);
const name = (c: Clip) => (c.kind === 'text' ? c.text?.content.split('\n')[0] || 'text' : c.media ?? c.kind);
const swap = (p: Project, ...cs: Clip[]): Project => {
  const m = new Map(cs.map((c) => [c.id, c]));
  return { ...p, clips: p.clips.map((c) => m.get(c.id) ?? c) };
};

// ---------------------------------------------------------------- ripple

/** Ripple trim on any track: the edge moves to `edge` and later clips on the track keep their distance. */
export function rippleEdit(p: Project, c: Clip, side: 'l' | 'r', edge: number): Project {
  const { lo, hi } = trimRange(p, c, side, true);
  return tidyProject(applyLinkage(p, rippleTrim(p, c, side, Math.max(lo, Math.min(hi, edge)))));
}

// ---------------------------------------------------------------- roll

/** The two clips meeting at clip `c`'s edge `side`, or null. */
export function cutAt(p: Project, c: Clip, side: 'l' | 'r'): { left: Clip; right: Clip } | null {
  const o = side === 'l' ? prevAdjacent(p, c) : nextAdjacent(p, c);
  if (!o) return null;
  return side === 'l' ? { left: o, right: c } : { left: c, right: o };
}

/** Where a cut between `left` and `right` can roll to (timeline seconds). */
export function rollRange(p: Project, left: Clip, right: Clip): { lo: number; hi: number } {
  const md = minDur(p);
  const a = trimRange(p, left, 'r', true), b = trimRange(p, right, 'l', true);
  return { lo: Math.max(left.start + md, b.lo), hi: Math.min(clipEnd(right) - md, a.hi) };
}

/** Move the cut between two touching clips to timeline time `cut`. */
export function rollEdit(p: Project, left: Clip, right: Clip, cut: number): Project {
  const { lo, hi } = rollRange(p, left, right);
  const x = Math.max(lo, Math.min(hi, cut));
  return tidyProject(applyLinkage(p, swap(p, trimClip(left, 'r', x), trimClip(right, 'l', x))));
}

// ---------------------------------------------------------------- slip

/** How far (source seconds) a clip's source can slip: [lo, hi] added to in and out. */
export function slipRange(c: Clip): { lo: number; hi: number } {
  if (remapped(c)) {
    // The time keys move; every moment shown has to stay inside the media.
    const { from, to } = sourceSpan(c), len = editor.get().media.find((m) => m.name === c.media)?.duration;
    return { lo: -from, hi: len ? Math.max(0, len - to) : 0 };
  }
  if (!trimsSource(c)) return { lo: 0, hi: 0 };
  const md = mediaDuration(c);
  return { lo: -c.in, hi: Number.isFinite(md) ? Math.max(0, md - c.out) : 0 };
}

/** Slip a clip's source by `ds` source seconds (it keeps its place and length). */
export function slipEdit(p: Project, c: Clip, ds: number): Project {
  const { lo, hi } = slipRange(c);
  const d = Math.max(lo, Math.min(hi, ds));
  if (Math.abs(d) < EPS) return p;
  return swap(p, remapped(c) ? slipTime(c, d) : { ...c, in: c.in + d, out: c.out + d });
}

// ---------------------------------------------------------------- slide

/** How far (timeline seconds) a clip can slide between its neighbours. */
export function slideRange(p: Project, c: Clip): { lo: number; hi: number } {
  const md = minDur(p);
  const prev = prevAdjacent(p, c), next = nextAdjacent(p, c);
  const others = clipsOn(p, c.track).filter((o) => o.id !== c.id);
  let lo: number, hi: number;
  if (prev) {
    const r = trimRange(p, prev, 'r', true);
    lo = prev.start + md - clipEnd(prev);
    hi = r.hi - clipEnd(prev);
  } else {
    const gapStart = others.filter((o) => clipEnd(o) <= c.start + 1e-3).reduce((m, o) => Math.max(m, clipEnd(o)), 0);
    lo = gapStart - c.start;
    hi = Infinity;
  }
  if (next) {
    const r = trimRange(p, next, 'l', true);
    lo = Math.max(lo, r.lo - next.start);
    hi = Math.min(hi, clipEnd(next) - md - next.start);
  } else {
    const gapEnd = others.filter((o) => o.start >= clipEnd(c) - 1e-3).reduce((m, o) => Math.min(m, o.start), Infinity);
    hi = Math.min(hi, gapEnd - clipEnd(c));
  }
  return { lo: Math.min(0, lo), hi: Math.max(0, hi) };
}

/** Slide a clip by `dt`: the clip before it ends later/earlier, the one after starts later/earlier. */
export function slideEdit(p: Project, c: Clip, dt: number): Project {
  const { lo, hi } = slideRange(p, c);
  const d = Math.max(lo, Math.min(hi, dt));
  if (Math.abs(d) < EPS) return p;
  const prev = prevAdjacent(p, c), next = nextAdjacent(p, c);
  const moved: Clip[] = [{ ...c, start: c.start + d }];
  if (prev) moved.push(trimClip(prev, 'r', clipEnd(prev) + d));
  if (next) moved.push(trimClip(next, 'l', next.start + d));
  return tidyProject(applyLinkage(p, swap(p, ...moved)));
}

// ---------------------------------------------------------------- store-level (one undo step each)

const find = (id: string) => editor.get().project.clips.find((c) => c.id === id);

function guard(c: Clip | undefined, what: string): c is Clip {
  if (!c) { toast(`Select a clip to ${what}`); return false; }
  if (isLocked(editor.get().project, c)) { toast('That track is locked'); return false; }
  return true;
}

/** Ripple trim clip `id`'s edge by `dt` timeline seconds. */
export function rippleTrimBy(id: string, side: 'l' | 'r', dt: number) {
  const c = find(id);
  if (!guard(c, 'ripple trim')) return;
  labelNext(`Ripple trim ${name(c)}`);
  setProject((p) => rippleEdit(p, c, side, toFrame((side === 'l' ? c.start : clipEnd(c)) + dt, fpsOf(p))));
}

/** Roll the cut at clip `id`'s edge by `dt` timeline seconds. */
export function rollCutBy(id: string, side: 'l' | 'r', dt: number) {
  const c = find(id);
  if (!guard(c, 'roll')) return;
  const cut = cutAt(editor.get().project, c, side);
  if (!cut) { toast('Roll needs two clips that touch'); return; }
  labelNext(`Roll edit ${name(cut.left)} | ${name(cut.right)}`);
  setProject((p) => rollEdit(p, cut.left, cut.right, toFrame(clipEnd(cut.left) + dt, fpsOf(p))));
}

/** Slip clip `id`'s source by `ds` source seconds. */
export function slipBy(id: string, ds: number) {
  const c = find(id);
  if (!guard(c, 'slip')) return;
  if (!trimsSource(c) && !remapped(c)) { toast('Slip works on video, audio and compound clips'); return; }
  labelNext(`Slip ${name(c)}`);
  setProject((p) => slipEdit(p, c, ds));
}

/** Slide clip `id` by `dt` timeline seconds between its neighbours. */
export function slideBy(id: string, dt: number) {
  const c = find(id);
  if (!guard(c, 'slide')) return;
  labelNext(`Slide ${name(c)}`);
  setProject((p) => slideEdit(p, c, toFrame(c.start + dt, fpsOf(p)) - c.start));
}

// ---------------------------------------------------------------- two-up preview while trimming

export interface TwoUpSide { clip: Clip; local: number; label: string }
export interface TwoUpState { a: TwoUpSide | null; b: TwoUpSide | null; title: string; delta: string }
export const twoUp = createStore<{ view: TwoUpState | null }>({ view: null });
export const useTwoUp = () => useStore(twoUp, (s) => s.view);
export function showTwoUp(v: TwoUpState | null) {
  twoUp.set({ view: v });
}

/** The frames that matter for an edit: the two sides of a cut, or a clip's first and last frame. */
export function cutSides(left: Clip, right: Clip): Pick<TwoUpState, 'a' | 'b'> {
  return { a: { clip: left, local: Math.max(0, clipDur(left) - 1e-3), label: 'Out' }, b: { clip: right, local: 0, label: 'In' } };
}
export function clipEnds(c: Clip): Pick<TwoUpState, 'a' | 'b'> {
  return { a: { clip: c, local: 0, label: 'First frame' }, b: { clip: c, local: Math.max(0, clipDur(c) - 1e-3), label: 'Last frame' } };
}
