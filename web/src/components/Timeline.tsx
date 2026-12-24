import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MessageSquare } from 'lucide-react';
import './review/Review.css';
import { editor, useEditor, pushHistory, dropHistory, updateProject } from '../lib/editor';
import { seek, select, addMedia, addText, IMAGE_DURATION, TEXT_DURATION } from '../lib/actions';
import * as engine from '../lib/engine';
import { FilterRef, addFilterClip, filterSpan } from '../lib/filters';
import { MediaItem } from '../lib/api';
import {
  Clip, Project, Track, ClipKind, clipDur, clipEnd, collides, freeStart, insertTrack, newTrack, prevAdjacent, projectDuration,
  trackAccepts, trackFor,
} from '../lib/project';
import {
  EFFECT_DURATION, STICKER_DURATION, addEffectClip, addSticker, applyLinkage, clampTransitions, cutsOn, mainTrack, rippleTrim,
  setTransition, trimClip, trimRange,
} from '../lib/timeline-actions';
import { fmtTime } from './Controls';
import { ClipBlock, ClipHandlers } from './timeline/ClipBlock';
import { TrackHead } from './timeline/TrackHead';
import { Toolbar } from './timeline/Toolbar';
import { CutLayer, TransitionPicker } from './timeline/Transitions';
import { timelineBeats, useTimelineBeats } from '../lib/audio/beatgrid';
import { MarkerEditor, MarkerFlags, MarkerLines } from './timeline/Markers';
import { ContextMenu, MenuState } from './timeline/ContextMenu';
import { Anchor } from './timeline/Popover';
import { MixerPanel } from './audio/Mixer';
import { useAudioView } from '../lib/audio/actions';
import { registerActions } from '../lib/keymap';
import { clickSelection, groupClips, groupSpans, trimTargets, ungroupClips, wholeGroupSelected, withGroups } from '../lib/groups';
import { isLocked, moveTrackTo, setClipsEnabled, setTrackHeight } from '../lib/track-tools';
import {
  clipEnds, cutAt, cutSides, rippleEdit, rollEdit, rollRange, setTool, showTwoUp, slideEdit, slideRange, slipEdit, slipRange, useTool,
} from '../lib/trim-tools';
import { closeCompound, makeCompound, openCompound, useNest } from '../lib/compound';
import { toggleHistory, togglePalette, useEditingUi } from '../lib/history';
import { labelNext, toast } from '../lib/editor';
import { CommandPalette, HistoryPanel, NestBar, TwoUp } from './timeline/EditingPanels';
import { avgSpeed } from '../lib/project';
import './timeline/Timeline.css';
import './timeline/editing.css';

const HEAD = 176;
const TRACK_H_NORMAL: Record<Track['type'], number> = { media: 58, text: 34, audio: 46, effect: 32 };
const TRACK_H_TALL: Record<Track['type'], number> = { media: 78, text: 34, audio: 92, effect: 32 };
const NEW_ROW_H = 40;
const MIN_PPS = 2;
const MAX_PPS = 600;
const SNAP_PX = 8;
const CUT_PX = 36; // how close to a cut a dragged transition lands on it
const HOVER_KEY = 'qve.timeline.hoverPreview';

/** What is being dragged in from the left panel (dataTransfer can't be read during dragover). */
export type DndItem =
  | { type: 'media'; media: MediaItem }
  | { type: 'text'; preset: string }
  | { type: 'transition'; id: string }
  | { type: 'sticker'; id: string }
  | { type: 'effect'; id: string }
  | { type: 'filter'; filter: FilterRef };
/** Same type, the name the library panels use. */
export type DragItem = DndItem;
export const dnd: { item: DndItem | null } = { item: null };

let currentPps = 50;
let applyZoom: ((pps: number, anchorClientX?: number) => void) | null = null;
/** Zoom the timeline by a factor (keyboard shortcuts). */
export function zoomTimeline(factor: number) {
  applyZoom?.(currentPps * factor);
}
/** Fit the whole edit in view. */
export function zoomFit() {
  editor.set({ pps: null });
}

const clampPps = (v: number) => Math.min(MAX_PPS, Math.max(MIN_PPS, v));

/**
 * In "fit" zoom the scale follows the edit's length, which changes while a
 * clip is dragged. Hold the current scale for the gesture, then fit again.
 */
function holdZoom(): () => void {
  if (editor.get().pps !== null) return () => {};
  editor.set({ pps: currentPps });
  return () => editor.set({ pps: null });
}

interface Ghost { track: string; start: number; dur: number; ok: boolean }
interface Rect { x: number; y: number; w: number; h: number }

function snapPoints(p: Project, ignore: Set<string>, playhead: number) {
  const pts = [0, playhead];
  for (const m of p.markers) pts.push(m.t);
  for (const c of p.clips) if (!ignore.has(c.id)) pts.push(c.start, clipEnd(c));
  for (const b of timelineBeats(p)) pts.push(b); // music beats (ticks on music clips)
  return pts;
}

/** Drop transitions that lost their neighbour and keep the rest within limits. */
function tidyTransitions(p: Project): Project {
  const clips = p.clips.map((c) => (c.transition && !prevAdjacent(p, c) ? { ...c, transition: null } : c));
  return clampTransitions(clips.some((c, i) => c !== p.clips[i]) ? { ...p, clips } : p);
}

/**
 * Main track with the magnet on: the moved clip slots in between the others
 * (by where it was dropped) and the track closes up from 0.
 */
function packMain(p0: Project, p: Project, id: string, mainId: string): Project {
  const moved = p.clips.find((c) => c.id === id)!;
  const others = p0.clips.filter((c) => c.track === mainId && c.id !== id).sort((a, b) => a.start - b.start);
  const seq = [...others];
  if (moved.track === mainId) {
    const idx = others.filter((o) => o.start + clipDur(o) / 2 <= moved.start).length;
    seq.splice(idx, 0, moved);
  }
  const starts = new Map<string, number>();
  let t = 0;
  for (const c of seq) { starts.set(c.id, t); t += clipDur(c); }
  return { ...p, clips: p.clips.map((c) => (starts.has(c.id) ? { ...c, start: starts.get(c.id)! } : c)) };
}

function useHoverPreview(): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(() => localStorage.getItem(HOVER_KEY) === '1');
  const set = useCallback((v: boolean) => {
    setOn(v);
    localStorage.setItem(HOVER_KEY, v ? '1' : '0');
    if (!v) engine.previewAt(null);
  }, []);
  return [on, set];
}

export function Timeline() {
  const project = useEditor((s) => s.project);
  const beats = useTimelineBeats(project);
  const selection = useEditor((s) => s.selection);
  const selectedTransition = useEditor((s) => s.selectedTransition);
  const ppsSetting = useEditor((s) => s.pps);
  const media = useEditor((s) => s.media);
  const height = useEditor((s) => s.timelineHeight);
  const tall = useAudioView((s) => s.tall);
  const mixerOpen = useAudioView((s) => s.mixer);
  const TRACK_H = tall ? TRACK_H_TALL : TRACK_H_NORMAL;
  const rowH = (t: Track) => t.height ?? TRACK_H[t.type];
  const tool = useTool();
  const historyOpen = useEditingUi((s) => s.history);
  const nested = useNest((s) => s.stack.length > 0);
  const [trackDrag, setTrackDrag] = useState<{ id: string; y: number } | null>(null);
  const [trimTip, setTrimTip] = useState<{ x: number; y: number; text: string } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<HTMLDivElement>(null);
  const laneRefs = useRef(new Map<string, HTMLDivElement>());
  const newRowRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ t: number; x: number } | null>(null);
  const [viewW, setViewW] = useState(900);
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [dropNew, setDropNew] = useState(false);
  const [dropCut, setDropCut] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [picker, setPicker] = useState<{ clip: string; anchor: Anchor } | null>(null);
  const [markerEdit, setMarkerEdit] = useState<{ id: string; anchor: Anchor } | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [hoverPreview, setHoverPreview] = useHoverPreview();

  const duration = projectDuration(project);
  const fitPps = clampPps((viewW - HEAD - 48) / Math.max(duration, 10));
  const pps = ppsSetting ?? fitPps;
  currentPps = pps;
  const contentW = Math.max(viewW - HEAD, (duration + Math.max(10, duration * 0.25)) * pps);
  const main = mainTrack(project);

  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Zoom around an anchor (pointer or playhead) so the content under it stays put.
  applyZoom = (next, anchorClientX) => {
    const el = scrollRef.current, ruler = rulerRef.current;
    if (!el || !ruler) return;
    const left = ruler.getBoundingClientRect().left;
    const x = anchorClientX ?? left + editor.get().time * pps;
    anchor.current = { t: (x - left) / pps, x: x - el.getBoundingClientRect().left };
    editor.set({ pps: clampPps(next) });
  };
  useLayoutEffect(() => {
    const a = anchor.current;
    if (!a || !scrollRef.current) return;
    scrollRef.current.scrollLeft = Math.max(0, HEAD + a.t * pps - a.x);
    anchor.current = null;
  }, [pps]);

  const onWheel = (e: React.WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    applyZoom?.(pps * Math.exp(-e.deltaY * 0.01), e.clientX);
  };
  // React's wheel listener is passive; block page zoom on pinch with a native one.
  useEffect(() => {
    const el = scrollRef.current!;
    const block = (e: WheelEvent) => { if (e.ctrlKey || e.metaKey) e.preventDefault(); };
    el.addEventListener('wheel', block, { passive: false });
    return () => el.removeEventListener('wheel', block);
  }, []);

  const timeAt = (clientX: number) => (clientX - rulerRef.current!.getBoundingClientRect().left) / pps;

  /** Track (or the "new track" row) under a client y. */
  const rowAt = (clientY: number): string | 'new' | null => {
    for (const [id, el] of laneRefs.current) {
      const r = el.getBoundingClientRect();
      if (clientY >= r.top && clientY < r.bottom) return id;
    }
    const n = newRowRef.current?.getBoundingClientRect();
    if (n && clientY >= n.top - 4) return 'new';
    return null;
  };

  const snapTo = (t: number, pts: number[]) => {
    if (!editor.get().snapping) return null;
    let best: number | null = null;
    let bd = SNAP_PX / pps;
    for (const p of pts) { const d = Math.abs(p - t); if (d < bd) { bd = d; best = p; } }
    return best;
  };

  // ---------------------------------------------------------------- hover preview

  const hideHover = () => {
    if (hoverRef.current) hoverRef.current.style.display = 'none';
    engine.previewAt(null);
  };
  const onHover = (e: React.PointerEvent) => {
    if (!hoverPreview || e.buttons || editor.get().playing || !rulerRef.current) { hideHover(); return; }
    const t = timeAt(e.clientX);
    const dur = projectDuration(editor.get().project);
    if (t < 0 || t > dur) { hideHover(); return; }
    if (hoverRef.current) { hoverRef.current.style.display = 'block'; hoverRef.current.style.left = `${HEAD + t * pps}px`; }
    engine.previewAt(Math.min(t, Math.max(0, dur - 1e-3)));
  };
  useEffect(() => { if (!hoverPreview) hideHover(); }, [hoverPreview]);
  useEffect(() => () => engine.previewAt(null), []);

  // ---------------------------------------------------------------- scrubbing

  const scrub = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    hideHover();
    engine.pause();
    seek(timeAt(e.clientX));
    const move = (ev: PointerEvent) => seek(timeAt(ev.clientX));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // ---------------------------------------------------------------- empty track area: click to seek, drag to select

  const lanePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    hideHover();
    const x0 = e.clientX, y0 = e.clientY;
    const base = e.shiftKey || e.metaKey ? editor.get().selection : [];
    let drag = false;
    const move = (ev: PointerEvent) => {
      if (!drag && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      drag = true;
      const g = gridRef.current!.getBoundingClientRect();
      const xa = Math.min(x0, ev.clientX), xb = Math.max(x0, ev.clientX);
      const ya = Math.min(y0, ev.clientY), yb = Math.max(y0, ev.clientY);
      setMarquee({ x: xa - g.left, y: ya - g.top, w: xb - xa, h: yb - ya });
      const ta = timeAt(xa), tb = timeAt(xb);
      const p = editor.get().project;
      const hits = new Set(base);
      for (const tr of p.tracks) {
        if (tr.locked) continue;
        const r = laneRefs.current.get(tr.id)?.getBoundingClientRect();
        if (!r || r.bottom < ya || r.top > yb) continue;
        for (const c of p.clips) if (c.track === tr.id && c.start < tb && clipEnd(c) > ta) hits.add(c.id);
      }
      const next = ev.altKey ? [...hits] : withGroups(p, [...hits]);
      const cur = editor.get().selection;
      if (next.length !== cur.length || next.some((id) => !cur.includes(id))) editor.set({ selection: next, selectedTransition: null });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setMarquee(null);
      if (!drag) {
        editor.set({ selection: base, selectedTransition: null });
        engine.pause();
        seek(timeAt(x0));
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // ---------------------------------------------------------------- moving clips

  const startMove = (e: React.PointerEvent, clip: Clip) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    hideHover();
    const s = editor.get();
    if (isLocked(s.project, clip)) return;
    if (s.selectedTransition) editor.set({ selectedTransition: null });
    // ⌥ picks one clip of a group; otherwise a click takes the whole group.
    const pick = clickSelection(s.project, clip, e.altKey);
    if (e.shiftKey || e.metaKey) {
      select(s.selection.includes(clip.id) ? s.selection.filter((id) => !pick.includes(id)) : [...new Set([...s.selection, ...pick])]);
      return;
    }
    let sel = s.selection;
    if (!sel.includes(clip.id) || (e.altKey && sel.length > 1)) { sel = pick; select(sel); }
    if (tool === 'slip') return startSlip(e, clip);
    if (tool === 'slide') return startSlide(e, clip);
    const p0 = s.project;
    const moving = p0.clips.filter((c) => sel.includes(c.id));
    const ignore = new Set(sel);
    const pts = snapPoints(p0, ignore, s.time);
    const minStart = Math.min(...moving.map((c) => c.start));
    const x0 = e.clientX, y0 = e.clientY;
    const single = moving.length === 1;
    let started = false;
    let toNew = false;
    let dt = 0;
    let track: string | null = null;
    let release = () => {};

    const leaders = (d: number, tr: string | null): Project => ({
      ...p0,
      clips: p0.clips.map((c) => (ignore.has(c.id) ? { ...c, start: c.start + d, track: tr ?? c.track } : c)),
    });

    const move = (ev: PointerEvent) => {
      if (!started) {
        if (Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 3) return;
        started = true;
        release = holdZoom();
        pushHistory();
      }
      dt = Math.max((ev.clientX - x0) / pps, -minStart);
      const cs = clip.start + dt;
      const ce = cs + clipDur(clip);
      const a = snapTo(cs, pts), b = snapTo(ce, pts);
      let line: number | null = null;
      if (a !== null && (b === null || Math.abs(a - cs) <= Math.abs(b - ce))) { dt += a - cs; line = a; }
      else if (b !== null) { dt += b - ce; line = b; }
      dt = Math.max(dt, -minStart);
      setSnapLine(line);

      track = null;
      toNew = false;
      if (single) {
        const row = rowAt(ev.clientY);
        if (row === 'new') toNew = true;
        else if (row) {
          const tr = editor.get().project.tracks.find((t) => t.id === row);
          if (tr && trackAccepts(tr, clip.kind)) track = row;
        }
      }
      setDropNew(toNew);
      updateProject(() => applyLinkage(p0, leaders(dt, track), ignore));
    };

    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setSnapLine(null);
      setDropNew(false);
      if (!started) return;
      release();
      let p = leaders(dt, single ? track : null);
      if (toNew) {
        const t = newTrack(trackFor(clip.kind), p);
        p = insertTrack(p, t);
        p = { ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, track: t.id } : c)) };
      }
      const mainId = mainTrack(p0)?.id;
      const magnet = editor.get().ripple && single && !!mainId
        && (clip.track === mainId || p.clips.find((c) => c.id === clip.id)!.track === mainId);
      if (magnet) p = packMain(p0, p, clip.id, mainId!);
      const bad = p.clips.some((c) => ignore.has(c.id) && collides(p, c.track, c.start, clipEnd(c), ignore));
      if (bad && single) {
        const c = p.clips.find((x) => x.id === clip.id)!;
        const fit = freeStart(p, c.track, c.start, clipDur(c), ignore);
        p = fit === null
          ? { ...p, clips: p.clips.map((x) => (x.id === clip.id ? { ...x, start: clip.start, track: clip.track } : x)) }
          : { ...p, clips: p.clips.map((x) => (x.id === clip.id ? { ...x, start: fit } : x)) };
      } else if (bad) {
        p = p0;
      }
      p = tidyTransitions(applyLinkage(p0, p, ignore));
      updateProject(() => p);
      const changed = p.clips.some((c) => { const o = p0.clips.find((x) => x.id === c.id); return !o || o.start !== c.start || o.track !== c.track; })
        || p.tracks.length !== p0.tracks.length;
      if (!changed) dropHistory();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // ---------------------------------------------------------------- trimming (time-map aware)

  const startTrim = (e: React.PointerEvent, clip: Clip, side: 'l' | 'r') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    hideHover();
    const s0 = editor.get();
    if (isLocked(s0.project, clip)) return;
    if (tool === 'roll') {
      const cut = cutAt(s0.project, clip, side);
      if (cut && !isLocked(s0.project, side === 'l' ? cut.left : cut.right)) return startRoll(e, cut.left, cut.right);
    }
    // A selected group trims as one: every member whose edge lines up moves with this one.
    const targets = e.altKey ? [clip] : trimTargets(s0.project, clip, side, s0.selection);
    if (targets.length === 1 && !(clip.group && wholeGroupSelected(s0.project, clip, s0.selection))) select([clip.id]);
    editor.set({ selectedTransition: null });
    const s = editor.get();
    const p0 = s.project;
    if (tool === 'ripple' && targets.length === 1) return startRipple(e, clip, side);
    const magnet = s.ripple && mainTrack(p0)?.id === clip.track && targets.length === 1;
    let { lo, hi } = trimRange(p0, clip, side, magnet);
    for (const t of targets) { const r = trimRange(p0, t, side, false); lo = Math.max(lo, r.lo); hi = Math.min(hi, r.hi); }
    const ids = new Set(targets.map((t) => t.id));
    const pts = snapPoints(p0, ids, s.time);
    const edge0 = side === 'l' ? clip.start : clipEnd(clip);
    const x0 = e.clientX;
    const release = holdZoom();
    pushHistory();
    let changed = false;

    const move = (ev: PointerEvent) => {
      let edge = edge0 + (ev.clientX - x0) / pps;
      let line: number | null = null;
      const sn = snapTo(edge, pts);
      if (sn !== null) { edge = sn; line = sn; }
      edge = Math.min(Math.max(edge, lo), hi);
      if (line !== null && Math.abs(edge - line) > 1e-6) line = null;
      const p = magnet
        ? applyLinkage(p0, rippleTrim(p0, clip, side, edge))
        : { ...p0, clips: p0.clips.map((c) => (ids.has(c.id) ? trimClip(c, side, edge) : c)) };
      changed = Math.abs(edge - edge0) > 1e-6;
      setSnapLine(line);
      setTrimTip({ x: ev.clientX, y: ev.clientY, text: `${edge - edge0 >= 0 ? '+' : '−'}${Math.abs(edge - edge0).toFixed(2)} s${targets.length > 1 ? ` · ${targets.length} clips` : ''}` });
      updateProject(() => p);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setSnapLine(null);
      setTrimTip(null);
      release();
      if (changed) updateProject(tidyTransitions);
      else { updateProject(() => p0); dropHistory(); }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // ---------------------------------------------------------------- pro trim tools (ripple, roll, slip, slide)

  /**
   * A drag that rebuilds the project from p0 on every move: `apply(dx in s)`
   * returns the new project and the readout. One undo step, named `label`.
   */
  const toolDrag = (e: React.PointerEvent, label: string, apply: (dt: number, ev: PointerEvent) => { p: Project; tip: string } | null, done?: () => void) => {
    const p0 = editor.get().project;
    const x0 = e.clientX;
    const release = holdZoom();
    labelNext(label);
    pushHistory();
    let changed = false;
    const move = (ev: PointerEvent) => {
      const r = apply((ev.clientX - x0) / pps, ev);
      if (!r) return;
      changed = r.p !== p0;
      setTrimTip({ x: ev.clientX, y: ev.clientY, text: r.tip });
      updateProject(() => r.p);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      release();
      setTrimTip(null);
      setSnapLine(null);
      showTwoUp(null);
      done?.();
      if (changed) updateProject(tidyTransitions);
      else { updateProject(() => p0); dropHistory(); }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const sign = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)} s`;
  const nameOf = (c: Clip) => (c.kind === 'text' ? c.text?.content.split('\n')[0] || 'Text' : c.media ?? c.kind);

  const startRipple = (e: React.PointerEvent, clip: Clip, side: 'l' | 'r') => {
    const s = editor.get();
    const pts = snapPoints(s.project, new Set([clip.id]), s.time);
    const edge0 = side === 'l' ? clip.start : clipEnd(clip);
    const p0 = s.project;
    toolDrag(e, `Ripple trim ${nameOf(clip)}`, (dt) => {
      let edge = edge0 + dt;
      const sn = side === 'r' ? snapTo(edge, pts) : null;
      if (sn !== null) edge = sn;
      setSnapLine(sn);
      const p = rippleEdit(p0, clip, side, edge);
      const now = p.clips.find((c) => c.id === clip.id)!;
      return { p, tip: `Ripple ${sign(clipDur(now) - clipDur(clip))} · later clips follow` };
    });
  };

  const startRoll = (e: React.PointerEvent, left: Clip, right: Clip) => {
    select([left.id, right.id]);
    const s = editor.get();
    const p0 = s.project;
    const cut0 = clipEnd(left);
    const { lo, hi } = rollRange(p0, left, right);
    const pts = snapPoints(p0, new Set([left.id, right.id]), s.time);
    toolDrag(e, `Roll edit ${nameOf(left)} | ${nameOf(right)}`, (dt) => {
      let cut = cut0 + dt;
      const sn = snapTo(cut, pts);
      if (sn !== null) cut = sn;
      cut = Math.min(hi, Math.max(lo, cut));
      setSnapLine(sn !== null && Math.abs(sn - cut) < 1e-6 ? sn : null);
      const p = rollEdit(p0, left, right, cut);
      const l = p.clips.find((c) => c.id === left.id)!, r = p.clips.find((c) => c.id === right.id)!;
      showTwoUp({ ...cutSides(l, r), title: 'Roll: move the cut', delta: sign(cut - cut0) });
      return { p, tip: `Roll ${sign(cut - cut0)}` };
    });
  };

  const startSlip = (e: React.PointerEvent, clip: Clip) => {
    const { lo, hi } = slipRange(clip);
    if (lo === hi) return toast('Slip works on video, audio and compound clips with media to spare');
    const p0 = editor.get().project;
    const avg = clip.kind === 'video' || clip.kind === 'audio' ? avgSpeed(clip) : 1;
    toolDrag(e, `Slip ${nameOf(clip)}`, (dt) => {
      // Drag right: the picture moves right with the pointer (earlier source shows).
      const ds = Math.min(hi, Math.max(lo, -dt * avg * (clip.reverse ? -1 : 1)));
      const p = slipEdit(p0, clip, ds);
      const now = p.clips.find((c) => c.id === clip.id)!;
      showTwoUp({ ...clipEnds(now), title: 'Slip: change the source', delta: `in ${fmtTime(now.in, 100)} · out ${fmtTime(now.out, 100)}` });
      return { p, tip: `Slip ${sign(ds)}` };
    });
  };

  const startSlide = (e: React.PointerEvent, clip: Clip) => {
    const p0 = editor.get().project;
    const { lo, hi } = slideRange(p0, clip);
    toolDrag(e, `Slide ${nameOf(clip)}`, (dt) => {
      const d = Math.min(hi, Math.max(lo, dt));
      const p = slideEdit(p0, clip, d);
      const prev = p.clips.find((c) => c.track === clip.track && c.id !== clip.id && Math.abs(clipEnd(c) - (clip.start + d)) < 1 / 120);
      const next = p.clips.find((c) => c.track === clip.track && c.id !== clip.id && Math.abs(c.start - (clipEnd(clip) + d)) < 1 / 120);
      if (prev || next) showTwoUp({ a: prev ? cutSides(prev, clip).a : null, b: next ? cutSides(clip, next).b : null, title: 'Slide: between neighbours', delta: sign(d) });
      return { p, tip: `Slide ${sign(d)}` };
    });
  };

  // ---------------------------------------------------------------- tracks: reorder by drag, resize

  const startTrackDrag = (e: React.PointerEvent, track: Track) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const grid = gridRef.current!.getBoundingClientRect();
    let index = -1;
    const move = (ev: PointerEvent) => {
      const rows = editor.get().project.tracks.map((t) => ({ id: t.id, r: laneRefs.current.get(t.id)?.getBoundingClientRect() })).filter((x) => x.r);
      let i = rows.findIndex((x) => ev.clientY < x.r!.top + x.r!.height / 2);
      if (i < 0) i = rows.length;
      index = i;
      const y = i < rows.length ? rows[i].r!.top : rows[rows.length - 1].r!.bottom;
      setTrackDrag({ id: track.id, y: y - grid.top - 1 });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setTrackDrag(null);
      if (index < 0) return;
      const from = editor.get().project.tracks.findIndex((t) => t.id === track.id);
      moveTrackTo(track.id, index > from ? index - 1 : index);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startTrackResize = (e: React.PointerEvent, track: Track) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.detail === 2) { setTrackHeight(track.id, null); return; }
    const y0 = e.clientY, h0 = rowH(track);
    labelNext(`Resize ${track.name}`);
    pushHistory();
    const move = (ev: PointerEvent) => updateProject((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === track.id ? { ...t, height: Math.round(Math.max(26, Math.min(160, h0 + ev.clientY - y0))) } : t)) }));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // ---------------------------------------------------------------- fade handles

  const startFade = (e: React.PointerEvent, clip: Clip, side: 'in' | 'out') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const f0 = side === 'in' ? clip.fadeIn : clip.fadeOut;
    const max = clipDur(clip);
    const x0 = e.clientX;
    pushHistory();
    let changed = false;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / pps;
      const v = Math.round(Math.min(max, Math.max(0, f0 + (side === 'in' ? dx : -dx))) * 100) / 100;
      changed = v !== f0;
      updateProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, [side === 'in' ? 'fadeIn' : 'fadeOut']: v } : c)) }));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!changed) dropHistory();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const handlers = useRef<ClipHandlers>(null!);
  handlers.current = {
    move: startMove,
    trim: startTrim,
    fade: startFade,
    menu: (e, c) => {
      e.preventDefault();
      e.stopPropagation();
      if (!editor.get().selection.includes(c.id)) select([c.id]);
      editor.set({ selectedTransition: null });
      setMenu({ x: e.clientX, y: e.clientY, t: timeAt(e.clientX), clip: c.id });
    },
    open: (c) => {
      if (isLocked(editor.get().project, c)) return;
      editor.set({ selectedTransition: null });
      if (c.kind === 'compound') { openCompound(c.id); return; }
      select([c.id], true);
    },
  };

  // Editing shortcuts (bindings in lib/keymap.ts).
  useEffect(() => registerActions({
    group: () => { groupClips(); },
    ungroup: () => { ungroupClips(); },
    compound: () => { makeCompound(); },
    openCompound: () => openCompound() || false,
    closeCompound: () => closeCompound() || false,
    toggleEnabled: () => setClipsEnabled(),
    toolSelect: () => setTool('select'),
    toolRipple: () => setTool('ripple'),
    toolRoll: () => setTool('roll'),
    toolSlip: () => setTool('slip'),
    toolSlide: () => setTool('slide'),
    history: () => toggleHistory(),
    palette: () => togglePalette(),
  }), []);

  // ---------------------------------------------------------------- drops from the left panel

  const dragInfo = (): { kind: ClipKind; dur: number } | null => {
    const it = dnd.item;
    if (!it) return null;
    if (it.type === 'text') return { kind: 'text', dur: TEXT_DURATION };
    if (it.type === 'sticker') return { kind: 'sticker', dur: STICKER_DURATION };
    if (it.type === 'effect' || it.type === 'filter') return { kind: 'effect', dur: EFFECT_DURATION };
    if (it.type !== 'media') return null;
    const kind: ClipKind = it.media.kind === 'audio' ? 'audio' : it.media.kind === 'image' ? 'image' : 'video';
    return { kind, dur: kind === 'image' ? IMAGE_DURATION : it.media.duration };
  };

  /** The cut on a track nearest to the pointer (for dropping a transition), as the id of its incoming clip. */
  const cutNear = (row: string, clientX: number): string | null => {
    const p = editor.get().project;
    const tr = p.tracks.find((t) => t.id === row);
    if (!tr || tr.type !== 'media') return null;
    const t = timeAt(clientX);
    let best: string | null = null;
    let bd = CUT_PX / pps;
    for (const cut of cutsOn(p, row)) {
      const d = Math.abs(cut.t - t);
      if (d < bd) { bd = d; best = cut.to.id; }
    }
    return best;
  };

  const dropStart = (clientX: number) => {
    const s = editor.get();
    let start = Math.max(0, timeAt(clientX));
    const sn = snapTo(start, snapPoints(s.project, new Set(), s.time));
    if (sn !== null) start = sn;
    return start;
  };

  const onDragOver = (e: React.DragEvent, row: string | 'new') => {
    const it = dnd.item;
    if (!it) return;
    if (it.type === 'transition') {
      const cut = row === 'new' ? null : cutNear(row, e.clientX);
      setDropCut(cut);
      if (cut) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
      return;
    }
    const info = dragInfo();
    if (!info) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const s = editor.get();
    if (row === 'new') { setGhost(null); setDropNew(true); return; }
    setDropNew(false);
    // A filter covers the shot it is dropped on; it lands on its own track above, like effects and text do.
    if (it.type === 'filter') { setGhost({ track: row, ...filterSpan(s.project, Math.max(0, timeAt(e.clientX)), row), ok: true }); return; }
    const start = dropStart(e.clientX);
    const tr = s.project.tracks.find((t) => t.id === row);
    const onMain = info.kind === 'sticker' && row === mainTrack(s.project)?.id;
    const ok = !!tr && !tr.locked && trackAccepts(tr, info.kind) && !onMain && !collides(s.project, row, start, start + info.dur, new Set());
    setGhost({ track: row, start, dur: info.dur, ok: ok || info.kind === 'effect' || info.kind === 'text' || info.kind === 'sticker' });
  };

  const onDrop = (e: React.DragEvent, row: string | 'new') => {
    const it = dnd.item;
    setGhost(null);
    setDropNew(false);
    setDropCut(null);
    if (!it) return;
    e.preventDefault();
    const kind: ClipKind | undefined = dragInfo()?.kind;
    dnd.item = null;
    if (it.type === 'transition') {
      const cut = row === 'new' ? null : cutNear(row, e.clientX);
      if (cut) setTransition(cut, it.id);
      return;
    }
    if (!kind) return;
    const start = dropStart(e.clientX);
    const tr = editor.get().project.tracks.find((t) => t.id === row);
    const track = row === 'new' ? 'new' : tr && !tr.locked && trackAccepts(tr, kind) ? row : null;
    if (it.type === 'text') addText(it.preset, { track, start });
    else if (it.type === 'sticker') addSticker(it.id, { track, start });
    else if (it.type === 'effect') addEffectClip(it.id, { track, start });
    else if (it.type === 'filter') addFilterClip(it.filter, { track: row, start: Math.max(0, timeAt(e.clientX)) });
    else addMedia(it.media, { track, start });
  };

  // ---------------------------------------------------------------- ruler

  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const step = steps.find((v) => v * pps >= 72) ?? 600;
  const ticks: number[] = [];
  for (let t = 0; t <= contentW / pps; t += step) ticks.push(Math.round(t * 1000) / 1000);

  const startResize = (e: React.PointerEvent) => {
    const y0 = e.clientY, h0 = height;
    const move = (ev: PointerEvent) => editor.set({ timelineHeight: Math.min(window.innerHeight * 0.7, Math.max(150, h0 - (ev.clientY - y0))) });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const openPicker = useCallback((clip: string, a: Anchor) => {
    editor.set({ selectedTransition: clip, selection: [] });
    setPicker({ clip, anchor: a });
  }, []);
  const closePicker = useCallback(() => setPicker(null), []);
  const closeMarker = useCallback(() => setMarkerEdit(null), []);
  const closeMenu = useCallback(() => setMenu(null), []);
  const editMarker = useCallback((id: string, a: Anchor) => setMarkerEdit({ id, anchor: a }), []);
  const focusId = selection.length === 1 ? selection[0] : null;
  // Groups with a selected member get one outline across their lanes.
  const groupBands = groupSpans(project)
    .filter((g) => g.clips.some((id) => selection.includes(id)))
    .map((g) => ({ ...g, top: project.tracks.find((t) => g.tracks.includes(t.id))?.id }));

  return (
    <div className={`timeline tool-${tool}` + (nested ? ' nested' : '')}>
      <div className="tl-resize" onPointerDown={startResize} title="Drag to resize" />
      <NestBar />
      <Toolbar
        pps={pps}
        fitted={ppsSetting === null}
        onZoom={(v) => applyZoom?.(v)}
        onFit={zoomFit}
        hoverScrub={hoverPreview}
        setHoverScrub={setHoverPreview}
        duration={duration}
      />

      <div className="ax-tl-body">
      <div className="tl-main">
      <div className="tl-scroll" ref={scrollRef} onWheel={onWheel} onPointerMove={onHover} onPointerLeave={hideHover}>
        <div className="tl-grid" ref={gridRef} style={{ width: HEAD + contentW }}>
          <div className="tl-row tl-ruler-row">
            <div className="tl-corner">
              <span className="dim small">{project.tracks.length} track{project.tracks.length === 1 ? '' : 's'}</span>
            </div>
            <div className="tl-ruler" ref={rulerRef} style={{ width: contentW }} onPointerDown={scrub} onDoubleClick={(e) => e.preventDefault()}>
              {ticks.map((t) => (
                <span key={t} style={{ left: t * pps }}>{fmtTime(t)}{step < 1 && t % 1 ? `.${Math.round((t % 1) * 10)}` : ''}</span>
              ))}
              <MarkerFlags markers={project.markers} pps={pps} onEdit={editMarker} />
              <CommentPins pps={pps} />
              <PlayheadKnob pps={pps} />
            </div>
          </div>

          {project.tracks.map((track, i) => (
            <div key={track.id} className={'tl-row ' + track.type + (track.id === main?.id ? ' main' : '') + (trackDrag?.id === track.id ? ' dragging-track' : '')} style={{ height: rowH(track) }}>
              <TrackHead
                track={track} first={i === 0} last={i === project.tracks.length - 1} main={track.id === main?.id}
                onGrip={(e) => startTrackDrag(e, track)} onResize={(e) => startTrackResize(e, track)}
              />
              <div
                className={'tl-lane' + (track.hidden ? ' hidden' : '') + (track.locked ? ' locked' : '') + (ghost?.track === track.id ? ' drag-over' : '')}
                ref={(el) => { if (el) laneRefs.current.set(track.id, el); else laneRefs.current.delete(track.id); }}
                onPointerDown={lanePointerDown}
                onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, t: Math.max(0, timeAt(e.clientX)), clip: null }); }}
                onDragOver={(e) => onDragOver(e, track.id)}
                onDragLeave={() => { setGhost((g) => (g?.track === track.id ? null : g)); setDropCut(null); }}
                onDrop={(e) => onDrop(e, track.id)}
              >
                {project.clips.filter((c) => c.track === track.id).map((c) => (
                  <ClipBlock
                    key={c.id}
                    clip={c}
                    pps={pps}
                    selected={selection.includes(c.id)}
                    focus={focusId === c.id}
                    item={c.media ? media.find((m) => m.name === c.media) : undefined}
                    height={rowH(track)}
                    h={handlers}
                    locked={track.locked}
                    seq={c.kind === 'compound' && c.nest ? project.compounds?.[c.nest] : undefined}
                  />
                ))}
                {groupBands.filter((g) => g.tracks.includes(track.id)).map((g) => (
                  <div key={g.id} className={'tlx-groupband' + (g.top === track.id ? ' tag' : '')} style={{ left: g.start * pps - 2, width: (g.end - g.start) * pps + 4 }} />
                ))}
                {track.type === 'media' && (
                  <CutLayer project={project} track={track.id} pps={pps} selectedTransition={selectedTransition} dropCut={dropCut} onOpen={openPicker} beats={beats} />
                )}
                {ghost?.track === track.id && (
                  <div className={'tl-ghost' + (ghost.ok ? '' : ' bad')} style={{ left: ghost.start * pps, width: ghost.dur * pps }} />
                )}
              </div>
            </div>
          ))}

          <div className="tl-row new" style={{ height: project.tracks.length ? NEW_ROW_H : 84 }}>
            <div className="tl-head empty" />
            <div
              ref={newRowRef}
              className={'tl-lane tl-new' + (dropNew ? ' drag-over' : '')}
              onPointerDown={lanePointerDown}
              onDragOver={(e) => onDragOver(e, 'new')}
              onDragLeave={() => setDropNew(false)}
              onDrop={(e) => onDrop(e, 'new')}
            >
              <span>{project.tracks.length ? 'Drop here for a new track' : 'Drag media, text, filters or effects here, or click a clip in the Media panel'}</span>
            </div>
          </div>

          <MarkerLines markers={project.markers} pps={pps} head={HEAD} />
          <Playhead pps={pps} scrollRef={scrollRef} />
          <div className="tlx-hover" ref={hoverRef} />
          {snapLine !== null && <div className="tl-snap" style={{ left: HEAD + snapLine * pps }} />}
          {trackDrag && <div className="tlx-track-drop" style={{ top: trackDrag.y }} />}
          {marquee && <div className="tlx-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
        </div>
      </div>
      <ZoomBar
        pps={pps} contentW={contentW} laneW={Math.max(1, viewW - HEAD)} scrollRef={scrollRef}
        onZoom={(next, t) => { anchor.current = { t, x: HEAD }; editor.set({ pps: clampPps(next) }); }}
        onFit={zoomFit}
      />
      </div>
      {mixerOpen && <MixerPanel />}
      {historyOpen && <HistoryPanel />}
      </div>
      <CommandPalette />
      <TwoUp />
      {trimTip && <div className="ed-trim-tip" style={{ left: trimTip.x, top: trimTip.y }}>{trimTip.text}</div>}
      {picker && <TransitionPicker clipId={picker.clip} anchor={picker.anchor} onClose={closePicker} />}
      {markerEdit && <MarkerEditor id={markerEdit.id} anchor={markerEdit.anchor} onClose={closeMarker} />}
      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
    </div>
  );
}

/** The playhead's handle in the ruler (the ruler row is sticky and sits above the line). */
function PlayheadKnob({ pps }: { pps: number }) {
  const time = useEditor((s) => s.time);
  return <div className="tl-ph-knob" style={{ left: time * pps }} />;
}

function Playhead({ pps, scrollRef }: { pps: number; scrollRef: React.RefObject<HTMLDivElement> }) {
  const time = useEditor((s) => s.time);
  const playing = useEditor((s) => s.playing);
  const x = HEAD + time * pps;
  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !playing) return;
    if (x > el.scrollLeft + el.clientWidth - 40 || x < el.scrollLeft + HEAD) el.scrollLeft = x - HEAD - 40;
  }, [x, playing]);
  return <div className="tl-playhead" style={{ left: x }} />;
}

/**
 * The timeline's scrollbar, stretchable: drag its ends to zoom (the other end
 * stays put), the middle to scroll, click the track to jump there, double-click
 * to fit. Behind it, a mini-map of the whole edit with the playhead and markers.
 */
function ZoomBar({ pps, contentW, laneW, scrollRef, onZoom, onFit }: {
  pps: number; contentW: number; laneW: number; scrollRef: React.RefObject<HTMLDivElement>;
  onZoom: (pps: number, leftTime: number) => void; onFit: () => void;
}) {
  const project = useEditor((s) => s.project);
  const time = useEditor((s) => s.time);
  const barRef = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [barW, setBarW] = useState(0);
  const [drag, setDrag] = useState<null | 'move' | 'l' | 'r'>(null);
  useEffect(() => {
    const el = scrollRef.current, bar = barRef.current;
    if (!el || !bar) return;
    let raf = 0;
    const on = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setScroll(el.scrollLeft)); };
    el.addEventListener('scroll', on, { passive: true });
    const ro = new ResizeObserver(() => setBarW(bar.clientWidth));
    ro.observe(bar);
    setScroll(el.scrollLeft);
    return () => { el.removeEventListener('scroll', on); ro.disconnect(); cancelAnimationFrame(raf); };
  }, []);
  useEffect(() => { if (scrollRef.current) setScroll(scrollRef.current.scrollLeft); }, [pps, contentW]);

  const total = Math.max(0.001, contentW / pps); // seconds the scroll area spans
  const t0 = scroll / pps;
  const span = laneW / pps;
  const toX = (t: number) => (t / total) * barW;
  const left = toX(t0);
  const width = Math.max(28, Math.min(barW, toX(span)));
  const fitsAll = span >= total - 1e-6;

  const begin = (e: React.PointerEvent, mode: 'move' | 'l' | 'r') => {
    e.preventDefault();
    e.stopPropagation();
    const el = scrollRef.current, bar = barRef.current;
    if (!el || !bar) return;
    const rect = bar.getBoundingClientRect();
    const S0 = total, a0 = t0, b0 = t0 + span, sl0 = el.scrollLeft, x0 = e.clientX;
    const minSpan = laneW / MAX_PPS, maxSpan = laneW / MIN_PPS;
    setDrag(mode);
    const move = (ev: PointerEvent) => {
      const t = Math.max(0, Math.min(S0, ((ev.clientX - rect.left) / rect.width) * S0));
      if (mode === 'move') el.scrollLeft = sl0 + (ev.clientX - x0) * (contentW / rect.width);
      else if (mode === 'r') {
        const b = Math.min(a0 + maxSpan, Math.max(t, a0 + minSpan));
        onZoom(laneW / (b - a0), a0);
      } else {
        const a = Math.max(0, Math.max(b0 - maxSpan, Math.min(t, b0 - minSpan)));
        onZoom(laneW / (b0 - a), a);
      }
    };
    const up = () => { setDrag(null); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const jump = (e: React.PointerEvent) => {
    const el = scrollRef.current, bar = barRef.current;
    if (!el || !bar || e.button !== 0) return;
    const r = bar.getBoundingClientRect();
    const t = ((e.clientX - r.left) / r.width) * total;
    el.scrollTo({ left: Math.max(0, (t - span / 2) * pps), behavior: 'smooth' });
  };

  const rows = Math.max(1, Math.min(4, project.tracks.length));
  const rowOf = new Map(project.tracks.map((t, i) => [t.id, Math.min(rows - 1, i)]));
  return (
    <div className="tl-zoombar">
      <div className="tl-zoombar-head" title="Drag the ends of the bar to zoom">
        <span className="dim small">{fitsAll ? 'Whole edit' : `${fmtTime(t0)}–${fmtTime(t0 + span)}`}</span>
      </div>
      <div className={'tl-zoombar-track' + (drag ? ' dragging' : '')} ref={barRef} onPointerDown={jump} data-testid="zoombar">
        <div className="tl-zoombar-map">
          {barW > 0 && project.clips.map((c) => (
            <i key={c.id} className={'zb-clip zb-' + c.kind} style={{ left: toX(c.start), width: Math.max(1, toX(clipDur(c))), top: `${(rowOf.get(c.track) ?? 0) * (100 / rows)}%`, height: `${100 / rows}%` }} />
          ))}
          {barW > 0 && project.markers.map((m) => <i key={m.id} className="zb-marker" style={{ left: toX(m.t) }} />)}
          {barW > 0 && <i className="zb-playhead" style={{ left: toX(time) }} />}
        </div>
        <div
          className={'tl-zoombar-thumb' + (drag ? ' on' : '')}
          style={{ left: Math.max(0, Math.min(barW - width, left)), width }}
          onPointerDown={(e) => begin(e, 'move')}
          onDoubleClick={(e) => { e.stopPropagation(); onFit(); }}
          title="Drag to scroll · drag the ends to zoom · double-click to fit"
        >
          <span className="zb-grip l" onPointerDown={(e) => begin(e, 'l')} />
          <span className="zb-grip r" onPointerDown={(e) => begin(e, 'r')} />
        </div>
      </div>
    </div>
  );
}

/** Review comments as pins on the ruler (open: amber, addressed: green). Click: go there and open Review. */
function CommentPins({ pps }: { pps: number }) {
  const comments = useEditor((s) => s.project.comments);
  if (!comments?.length) return null;
  return (
    <>
      {comments.map((c) => (
        <div
          key={c.id} className={'tl-comment-pin ' + c.status} style={{ left: c.t * pps }} title={`${c.author}: ${c.text}${c.reply ? `\n✓ ${c.reply}` : ''}`}
          onPointerDown={(e) => { e.stopPropagation(); seek(c.t); editor.set({ leftTab: 'review' }); }}
        >
          <MessageSquare />
        </div>
      ))}
    </>
  );
}
