import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MessageSquare } from 'lucide-react';
import { BeatButton, BeatLines } from './fx/BeatGrid';
import { GENERATOR_DURATION, placeShader } from '../lib/fx/lab';
import type { ShaderDef } from '../lib/shaders';
import { snapBeats } from '../lib/fx/beat-view';
import './review/Review.css';
import { editor, toast, useEditor } from '../lib/editor';
import { seek, select, addMedia, addText, clipKindOf, IMAGE_DURATION, TEXT_DURATION } from '../lib/actions';
import * as engine from '../lib/engine';
import { FilterRef, addFilterClip, filterSpan } from '../lib/filters';
import { MediaItem } from '../lib/api';
import {
  Clip, Project, Track, ClipKind, avgSpeed, clipDur, clipEnd, clipsOn, collides, fpsOf, projectDuration, toFrame, trackAccepts,
} from '../lib/project';
import { sourceSpan } from '../lib/anim';
import {
  EFFECT_DURATION, STICKER_DURATION, addEffectClip, addSticker, cutsOn, dropClips, mainTrack, moveClips, setTransition, trimClips, trimRange,
} from '../lib/timeline-actions';
import { fmtTime } from './Controls';
import { ClipBlock, ClipHandlers, clipLabel } from './timeline/ClipBlock';
import { TrackHead } from './timeline/TrackHead';
import { Toolbar } from './timeline/Toolbar';
import { CutLayer, TransitionPicker } from './timeline/Transitions';
import { timelineBeats, useTimelineBeats } from '../lib/audio/beatgrid';
import { MarkerEditor, MarkerFlags, MarkerLines } from './timeline/Markers';
import { ContextMenu, MenuState } from './timeline/ContextMenu';
import { Anchor } from './timeline/Popover';
import { DragPoint, drag, dragEdit } from './timeline/gesture';
import { Playhead } from './timeline/Playhead';
import { RenderedLine } from './timeline/Rendered';
import { ZoomBar } from './timeline/ZoomBar';
import { MixerPanel } from './audio/Mixer';
import { useAudioView } from '../lib/audio/actions';
import { modHeld, registerActions } from '../lib/keymap';
import { clickSelection, groupClips, groupSpans, trimTargets, ungroupClips, wholeGroupSelected, withGroups } from '../lib/groups';
import { TRACK_MAX_H, TRACK_MIN_H, isLocked, moveTrackTo, setClipsEnabled, setTrackHeight } from '../lib/track-tools';
import {
  clipEnds, cutAt, cutSides, rippleEdit, rollEdit, rollRange, setTool, showTwoUp, slideEdit, slideRange, slipEdit, slipRange, useTool,
} from '../lib/trim-tools';
import { closeCompound, makeCompound, openCompound, useNest } from '../lib/compound';
import { toggleHistory, togglePalette, useEditingUi } from '../lib/history';
import { CommandPalette, HistoryPanel, NestBar, TwoUp } from './timeline/EditingPanels';
import './timeline/Timeline.css';
import './timeline/editing.css';

const HEAD = 176;
const TRACK_H_NORMAL: Record<Track['type'], number> = { media: 58, text: 34, audio: 46, effect: 32 };
const TRACK_H_TALL: Record<Track['type'], number> = { media: 78, text: 34, audio: 92, effect: 32 };
const RULER_H = 26;
const NEW_ROW_H = 40;
/** Only clips within this many px of the view are drawn; the view is tracked in steps of it, so scrolling rarely renders. */
const CHUNK = 400;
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
  | { type: 'filter'; filter: FilterRef }
  | { type: 'shader'; def: ShaderDef };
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

/** Places to snap to. Clip edges are taken as they are (so clips touch exactly), the rest on whole frames. */
function snapPoints(p: Project, ignore: Set<string>, playhead: number) {
  const fps = fpsOf(p);
  const pts = [0, toFrame(playhead, fps)];
  for (const m of p.markers) pts.push(toFrame(m.t, fps));
  for (const b of timelineBeats(p)) pts.push(toFrame(b, fps)); // music beats (ticks on music clips)
  for (const b of snapBeats(p, 0, projectDuration(p) + 60)) pts.push(toFrame(b, fps)); // the beat grid
  for (const c of p.clips) if (!ignore.has(c.id)) pts.push(c.start, clipEnd(c));
  return pts;
}

const nameOf = (c: Clip) => (c.kind === 'text' ? c.text?.content.split('\n')[0] || 'Text' : clipLabel(c) || c.kind);
const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)} s`;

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
  const allBeats = useTimelineBeats(project);
  const beatsRef = useRef(allBeats);
  if (allBeats.length !== beatsRef.current.length || allBeats.some((b, i) => b !== beatsRef.current[i])) beatsRef.current = allBeats;
  const beats = beatsRef.current;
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
  const fps = fpsOf(project);

  // The part of the lanes to draw, in px. While zooming, the scroll position follows from the anchor.
  const scrollLeft = useRef(0);
  const [, redraw] = useState(0);
  const chunkRef = useRef(0);
  const a0 = anchor.current;
  const chunk = Math.floor((a0 ? Math.max(0, HEAD + a0.t * pps - a0.x) : scrollLeft.current) / CHUNK);
  chunkRef.current = chunk;
  const from = Math.max(0, (chunk - 1) * CHUNK), to = (chunk + 2) * CHUNK + viewW;
  const readScroll = useCallback(() => {
    scrollLeft.current = scrollRef.current!.scrollLeft;
    if (Math.floor(scrollLeft.current / CHUNK) !== chunkRef.current) redraw((n) => n + 1);
  }, []);

  // Waveforms are redrawn when zooming stops; until then they stretch.
  const [settledPps, setSettledPps] = useState(pps);
  const drawPps = pps / settledPps > 3 || pps / settledPps < 1 / 3 ? pps : settledPps;
  useEffect(() => {
    if (settledPps === pps) return;
    const id = window.setTimeout(() => setSettledPps(pps), drawPps === pps ? 0 : 140);
    return () => clearTimeout(id);
  }, [pps, settledPps]);

  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    el.addEventListener('scroll', readScroll, { passive: true });
    return () => { ro.disconnect(); el.removeEventListener('scroll', readScroll); };
  }, []);

  // Zoom around an anchor (the pointer, else the playhead, else the middle of the view) so the content under it stays put.
  applyZoom = (next, anchorClientX) => {
    const el = scrollRef.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    let x = anchorClientX === undefined ? HEAD + editor.get().time * pps - el.scrollLeft : anchorClientX - box.left;
    if (anchorClientX === undefined && (x < HEAD || x > el.clientWidth)) x = (HEAD + el.clientWidth) / 2;
    anchor.current = { t: Math.max(0, (el.scrollLeft + x - HEAD) / pps), x };
    editor.set({ pps: clampPps(next) });
  };
  useLayoutEffect(() => {
    const a = anchor.current;
    if (!a || !scrollRef.current) return;
    scrollRef.current.scrollLeft = Math.max(0, HEAD + a.t * pps - a.x);
    anchor.current = null;
    readScroll();
  }, [pps]);

  // Pinch or ⌘/Ctrl + wheel zooms. Native and not passive, so the page itself doesn't zoom; one zoom per frame.
  useEffect(() => {
    const el = scrollRef.current!;
    let raf = 0, sum = 0, x = 0;
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const px = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      sum += Math.max(-25, Math.min(25, px)); // one notch of a mouse wheel is a gentle step
      x = e.clientX;
      raf ||= requestAnimationFrame(() => { raf = 0; applyZoom?.(currentPps * Math.exp(-sum * 0.01), x); sum = 0; });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { el.removeEventListener('wheel', wheel); cancelAnimationFrame(raf); };
  }, []);

  /** Scroll so the playhead (at px `x` in the grid) is in view: turns the page while playing, and follows jumps. */
  const reveal = useCallback((x: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const left = scrollLeft.current, w = el.clientWidth;
    if (editor.get().playing) { if (x > left + w - 40 || x < left + HEAD) el.scrollLeft = x - HEAD - 40; }
    else if (x > left + w - 4 || x < left + HEAD) el.scrollLeft = x - (HEAD + w) / 2;
  }, []);

  /** Time under a client x. Not from the pointer's travel: the view may scroll during a drag. */
  const timeAt = (clientX: number) => (clientX - rulerRef.current!.getBoundingClientRect().left) / currentPps;
  /** Top and bottom of every track's lane, in px from the top of the grid. */
  const rowsNow = () => {
    let y = RULER_H;
    return editor.get().project.tracks.map((track) => { const top = y; y += rowH(track); return { track, top, bottom: y }; });
  };
  const gridY = (clientY: number) => clientY - gridRef.current!.getBoundingClientRect().top;

  /** Track (or the "new track" row) under a client y. */
  const rowAt = (clientY: number): string | 'new' | null => {
    const y = gridY(clientY), rows = rowsNow();
    const hit = rows.find((r) => y >= r.top && y < r.bottom);
    if (hit) return hit.track.id;
    return y >= (rows.length ? rows[rows.length - 1].bottom : RULER_H) - 4 ? 'new' : null;
  };

  /** The snap point near t, or null. Holding ⌘ (Ctrl) moves freely. */
  const snapTo = (t: number, pts: number[], ev?: PointerEvent) => {
    if (!editor.get().snapping || ev?.metaKey || ev?.ctrlKey) return null;
    let best: number | null = null;
    let bd = SNAP_PX / currentPps;
    for (const p of pts) { const d = Math.abs(p - t); if (d < bd) { bd = d; best = p; } }
    return best;
  };
  /** Scroll the timeline while a drag is at its edge. */
  const edges = (vertical = false) => ({ el: scrollRef.current!, left: HEAD, scrolled: readScroll, vertical });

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
    if (hoverRef.current) { hoverRef.current.style.display = 'block'; hoverRef.current.style.transform = `translateX(${HEAD + t * pps}px)`; }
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
    drag(e, { threshold: 1, scroll: edges(), move: ({ x }) => seek(timeAt(x)) });
  };

  // ---------------------------------------------------------------- empty track area: click to seek, drag to select

  const lanePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    hideHover();
    const s = editor.get();
    const t0 = timeAt(e.clientX), y0 = gridY(e.clientY);
    const base = e.shiftKey || modHeld(e) ? s.selection : [];
    drag(e, {
      threshold: 4,
      scroll: edges(true),
      move: ({ x, y, ev }) => {
        const ta = Math.max(0, Math.min(t0, timeAt(x))), tb = Math.max(t0, timeAt(x));
        const ya = Math.max(RULER_H, Math.min(y0, gridY(y))), yb = Math.max(y0, gridY(y));
        setMarquee({ x: HEAD + ta * currentPps, y: ya, w: (tb - ta) * currentPps, h: yb - ya });
        const p = editor.get().project;
        const hits = new Set(base);
        for (const r of rowsNow()) {
          if (r.track.locked || r.bottom < ya || r.top > yb) continue;
          for (const c of clipsOn(p, r.track.id)) if (c.start < tb && clipEnd(c) > ta) hits.add(c.id);
        }
        const next = ev.altKey ? [...hits] : withGroups(p, [...hits]);
        const cur = new Set(editor.get().selection);
        if (next.length !== cur.size || next.some((id) => !cur.has(id))) editor.set({ selection: next, selectedTransition: null });
      },
      end: ({ moved, cancelled }) => {
        setMarquee(null);
        if (cancelled) { editor.set({ selection: s.selection, selectedTransition: s.selectedTransition }); return; }
        if (moved) return;
        editor.set({ selection: base, selectedTransition: null });
        engine.pause();
        seek(t0);
      },
    });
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
    if (e.shiftKey || modHeld(e)) {
      select(s.selection.includes(clip.id) ? s.selection.filter((id) => !pick.includes(id)) : [...new Set([...s.selection, ...pick])]);
      return;
    }
    let sel = s.selection;
    if (!sel.includes(clip.id) || (e.altKey && sel.length > 1)) { sel = pick; select(sel); }
    if (tool === 'slip') return startSlip(e, clip);
    if (tool === 'slide') return startSlide(e, clip);
    const ids = new Set(sel);
    const moving = s.project.clips.filter((c) => ids.has(c.id));
    const pts = snapPoints(s.project, ids, s.time);
    const first = Math.min(...moving.map((c) => c.start));
    const len = clipDur(clip);
    const single = moving.length === 1;
    const grab = timeAt(e.clientX);
    let release = () => {};
    let held = false;
    let dt = 0;
    let track: string | null = null; // the track under the pointer ('new': the empty row)
    dragEdit(e, {
      threshold: 3,
      scroll: edges(true),
      edit: ({ x, y, ev }, p0) => {
        if (!held) { held = true; release = holdZoom(); }
        const want = clip.start + timeAt(x) - grab;
        const a = snapTo(want, pts, ev), b = snapTo(want + len, pts, ev);
        const left = a !== null && (b === null || Math.abs(a - want) <= Math.abs(b - want - len));
        dt = (left ? a : b !== null ? b - len : toFrame(want, fps)) - clip.start;
        if (dt < -first) dt = -first;
        const line = left ? a : b;
        setSnapLine(line !== null && Math.abs(clip.start + dt + (left ? 0 : len) - line) < 1e-6 ? line : null);
        track = null;
        if (single) {
          const row = rowAt(y), tr = p0.tracks.find((t) => t.id === row);
          if (row === 'new') track = 'new';
          else if (tr && !tr.locked && trackAccepts(tr, clip.kind)) track = row;
        }
        setDropNew(track === 'new');
        return moveClips(p0, ids, dt, track === 'new' ? null : track);
      },
      drop: (p0) => dropClips(p0, ids, dt, track),
      end: ({ moved }) => {
        setSnapLine(null);
        setDropNew(false);
        release();
        if (!moved && sel.length > pick.length) select(pick); // a click on one of several selected clips picks it
      },
    });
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
    if (tool === 'ripple' && targets.length === 1) return startRipple(e, clip, side);
    const magnet = s.ripple && main?.id === clip.track && targets.length === 1;
    let { lo, hi } = trimRange(s.project, clip, side, magnet);
    for (const t of targets) { if (magnet) break; const r = trimRange(s.project, t, side, false); lo = Math.max(lo, r.lo); hi = Math.min(hi, r.hi); }
    const ids = new Set(targets.map((t) => t.id));
    const pts = snapPoints(s.project, ids, s.time);
    const edge0 = side === 'l' ? clip.start : clipEnd(clip);
    const grab = timeAt(e.clientX);
    const release = holdZoom();
    dragEdit(e, {
      threshold: 1,
      scroll: edges(),
      edit: ({ x, y, ev }, p0) => {
        const want = edge0 + timeAt(x) - grab;
        const sn = snapTo(want, pts, ev);
        const edge = Math.min(Math.max(sn ?? toFrame(want, fps), lo), hi);
        setSnapLine(sn !== null && Math.abs(edge - sn) < 1e-6 ? sn : null);
        setTrimTip({ x, y, text: signed(edge - edge0) + (targets.length > 1 ? ` · ${targets.length} clips` : '') });
        return trimClips(p0, ids, side, edge, magnet);
      },
      end: () => { setSnapLine(null); setTrimTip(null); release(); },
    });
  };

  // ---------------------------------------------------------------- pro trim tools (ripple, roll, slip, slide)

  /** A drag that rebuilds the project from p0 on every move: `apply(time moved)` returns the new project and the readout. */
  const toolDrag = (e: React.PointerEvent, label: string, apply: (dt: number, p: DragPoint, p0: Project) => { p: Project; tip: string }) => {
    const grab = timeAt(e.clientX);
    const release = holdZoom();
    dragEdit(e, {
      label, threshold: 1, scroll: edges(),
      edit: (pt, p0) => {
        const r = apply(timeAt(pt.x) - grab, pt, p0);
        setTrimTip({ x: pt.x, y: pt.y, text: r.tip });
        return r.p;
      },
      end: () => { release(); setTrimTip(null); setSnapLine(null); showTwoUp(null); },
    });
  };

  const startRipple = (e: React.PointerEvent, clip: Clip, side: 'l' | 'r') => {
    const s = editor.get();
    const pts = snapPoints(s.project, new Set([clip.id]), s.time);
    const edge0 = side === 'l' ? clip.start : clipEnd(clip);
    toolDrag(e, `Ripple trim ${nameOf(clip)}`, (dt, { ev }, p0) => {
      const sn = side === 'r' ? snapTo(edge0 + dt, pts, ev) : null;
      setSnapLine(sn);
      const p = rippleEdit(p0, clip, side, sn ?? toFrame(edge0 + dt, fps));
      const now = p.clips.find((c) => c.id === clip.id)!;
      return { p, tip: `Ripple ${signed(clipDur(now) - clipDur(clip))} · later clips follow` };
    });
  };

  const startRoll = (e: React.PointerEvent, left: Clip, right: Clip) => {
    select([left.id, right.id]);
    const s = editor.get();
    const cut0 = clipEnd(left);
    const { lo, hi } = rollRange(s.project, left, right);
    const pts = snapPoints(s.project, new Set([left.id, right.id]), s.time);
    toolDrag(e, `Roll edit ${nameOf(left)} | ${nameOf(right)}`, (dt, { ev }, p0) => {
      const sn = snapTo(cut0 + dt, pts, ev);
      const cut = Math.min(hi, Math.max(lo, sn ?? toFrame(cut0 + dt, fps)));
      setSnapLine(sn !== null && Math.abs(sn - cut) < 1e-6 ? sn : null);
      const p = rollEdit(p0, left, right, cut);
      const l = p.clips.find((c) => c.id === left.id)!, r = p.clips.find((c) => c.id === right.id)!;
      showTwoUp({ ...cutSides(l, r), title: 'Roll: move the cut', delta: signed(cut - cut0) });
      return { p, tip: `Roll ${signed(cut - cut0)}` };
    });
  };

  const startSlip = (e: React.PointerEvent, clip: Clip) => {
    const { lo, hi } = slipRange(clip);
    if (lo === hi) return toast('Slip works on video, audio and compound clips with media to spare');
    const avg = clip.kind === 'video' || clip.kind === 'audio' ? avgSpeed(clip) : 1;
    toolDrag(e, `Slip ${nameOf(clip)}`, (dt, _pt, p0) => {
      // Drag right: the picture moves right with the pointer (earlier source shows).
      const ds = Math.min(hi, Math.max(lo, -toFrame(dt, fps) * avg * (clip.reverse ? -1 : 1)));
      const p = slipEdit(p0, clip, ds);
      const now = p.clips.find((c) => c.id === clip.id)!;
      showTwoUp({ ...clipEnds(now), title: 'Slip: change the source', delta: `in ${fmtTime(sourceSpan(now).from, 100)} · out ${fmtTime(sourceSpan(now).to, 100)}` });
      return { p, tip: `Slip ${signed(ds)}` };
    });
  };

  const startSlide = (e: React.PointerEvent, clip: Clip) => {
    const { lo, hi } = slideRange(editor.get().project, clip);
    toolDrag(e, `Slide ${nameOf(clip)}`, (dt, _pt, p0) => {
      const d = Math.min(hi, Math.max(lo, toFrame(clip.start + dt, fps) - clip.start));
      const p = slideEdit(p0, clip, d);
      const row = clipsOn(p, clip.track);
      const prev = row.find((c) => c.id !== clip.id && Math.abs(clipEnd(c) - (clip.start + d)) < 1 / 120);
      const next = row.find((c) => c.id !== clip.id && Math.abs(c.start - (clipEnd(clip) + d)) < 1 / 120);
      if (prev || next) showTwoUp({ a: prev ? cutSides(prev, clip).a : null, b: next ? cutSides(clip, next).b : null, title: 'Slide: between neighbours', delta: signed(d) });
      return { p, tip: `Slide ${signed(d)}` };
    });
  };

  // ---------------------------------------------------------------- tracks: reorder by drag, resize

  const startTrackDrag = (e: React.PointerEvent, track: Track) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rows = rowsNow();
    let index = -1;
    drag(e, {
      threshold: 3,
      scroll: edges(true),
      move: ({ y }) => {
        const at = gridY(y);
        const i = rows.findIndex((r) => at < (r.top + r.bottom) / 2);
        index = i < 0 ? rows.length : i;
        setTrackDrag({ id: track.id, y: (index < rows.length ? rows[index].top : rows[rows.length - 1].bottom) - 1 });
      },
      end: ({ cancelled }) => {
        setTrackDrag(null);
        if (index < 0 || cancelled) return;
        const at = rows.findIndex((r) => r.track.id === track.id);
        moveTrackTo(track.id, index > at ? index - 1 : index);
      },
    });
  };

  const startTrackResize = (e: React.PointerEvent, track: Track) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.detail === 2) { setTrackHeight(track.id, null); return; }
    const y0 = e.clientY, h0 = rowH(track);
    dragEdit(e, {
      label: `Resize ${track.name}`, threshold: 1,
      edit: ({ y }, p0) => ({ ...p0, tracks: p0.tracks.map((t) => (t.id === track.id ? { ...t, height: Math.round(Math.max(TRACK_MIN_H, Math.min(TRACK_MAX_H, h0 + y - y0))) } : t)) }),
    });
  };

  // ---------------------------------------------------------------- fade handles

  const startFade = (e: React.PointerEvent, clip: Clip, side: 'in' | 'out') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const key = side === 'in' ? 'fadeIn' : 'fadeOut';
    const x0 = e.clientX, max = clipDur(clip);
    dragEdit(e, {
      threshold: 1,
      edit: ({ x }, p0) => {
        const dx = (x - x0) / currentPps;
        const v = Math.round(Math.min(max, Math.max(0, clip[key] + (side === 'in' ? dx : -dx))) * 100) / 100;
        return { ...p0, clips: p0.clips.map((c) => (c.id === clip.id ? { ...c, [key]: v } : c)) };
      },
    });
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
    if (it.type === 'shader') return it.def.kind === 'generator' ? { kind: 'shader', dur: GENERATOR_DURATION } : { kind: 'effect', dur: EFFECT_DURATION };
    if (it.type === 'effect' || it.type === 'filter') return { kind: 'effect', dur: EFFECT_DURATION };
    if (it.type !== 'media') return null;
    const kind = clipKindOf(it.media);
    return { kind, dur: kind === 'image' || kind === 'model' ? IMAGE_DURATION : it.media.duration };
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
    const start = Math.max(0, timeAt(clientX));
    const sn = snapTo(start, snapPoints(s.project, new Set(), s.time));
    return sn ?? toFrame(start, fps);
  };

  const onDragOver = (e: React.DragEvent, row: string | 'new') => {
    const it = dnd.item;
    if (!it) return;
    if (it.type === 'transition' || (it.type === 'shader' && it.def.kind === 'transition')) {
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
    if (it.type === 'transition' || (it.type === 'shader' && it.def.kind === 'transition')) {
      const cut = row === 'new' ? null : cutNear(row, e.clientX);
      if (cut && it.type === 'shader') { editor.set({ selectedTransition: cut, selection: [] }); placeShader(it.def); }
      else if (cut && it.type === 'transition') setTransition(cut, it.id);
      return;
    }
    if (!kind) return;
    const start = dropStart(e.clientX);
    const tr = editor.get().project.tracks.find((t) => t.id === row);
    const track = row === 'new' ? 'new' : tr && !tr.locked && trackAccepts(tr, kind) ? row : null;
    if (it.type === 'text') addText(it.preset, { track, start });
    else if (it.type === 'sticker') addSticker(it.id, { track, start });
    else if (it.type === 'effect') addEffectClip(it.id, { track, start });
    else if (it.type === 'shader') placeShader(it.def, undefined, { track, start });
    else if (it.type === 'filter') addFilterClip(it.filter, { track: row, start: Math.max(0, timeAt(e.clientX)) });
    else addMedia(it.media, { track, start });
  };

  // ---------------------------------------------------------------- ruler

  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const step = steps.find((v) => v * pps >= 72) ?? 600;
  const ticks: number[] = [];
  for (let i = Math.floor(from / pps / step); i * step * pps <= Math.min(to, contentW); i++) ticks.push(Math.round(i * step * 1000) / 1000);

  const startResize = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const y0 = e.clientY, h0 = height;
    drag(e, {
      move: ({ y }) => editor.set({ timelineHeight: Math.min(window.innerHeight * 0.7, Math.max(150, h0 - (y - y0))) }),
      end: ({ cancelled }) => { if (cancelled) editor.set({ timelineHeight: h0 }); },
    });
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
  const picked = useMemo(() => new Set(selection), [selection]);
  const files = useMemo(() => new Map(media.map((m) => [m.name, m])), [media]);
  // Groups with a selected member get one outline across their lanes.
  const groupBands = useMemo(() => (project.clips.some((c) => c.group && picked.has(c.id)) ? groupSpans(project) : [])
    .filter((g) => g.clips.some((id) => picked.has(id)))
    .map((g) => ({ ...g, top: project.tracks.find((t) => g.tracks.includes(t.id))?.id })), [project.clips, project.tracks, picked]);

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
      <div className="tl-scroll" ref={scrollRef} onPointerMove={onHover} onPointerLeave={hideHover}>
        <div className="tl-grid" ref={gridRef} style={{ width: HEAD + contentW }}>
          <div className="tl-row tl-ruler-row">
            <div className="tl-corner">
              <span className="dim small">{project.tracks.length} track{project.tracks.length === 1 ? '' : 's'}</span>
              <BeatButton />
            </div>
            <div className="tl-ruler" ref={rulerRef} style={{ width: contentW }} onPointerDown={scrub} onDoubleClick={(e) => e.preventDefault()}>
              {ticks.map((t) => (
                <span key={t} style={{ left: t * pps }}>{fmtTime(t)}{step < 1 && t % 1 ? `.${Math.round((t % 1) * 10)}` : ''}</span>
              ))}
              {project.canvas.beat && <BeatLines beat={project.canvas.beat} pps={pps} from={from} to={Math.min(to, contentW)} />}
              <MarkerFlags markers={project.markers} pps={pps} onEdit={editMarker} />
              <CommentPins pps={pps} />
              <RenderedLine pps={pps} />
              <Playhead pps={pps} knob />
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
                onPointerDown={lanePointerDown}
                onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, t: Math.max(0, timeAt(e.clientX)), clip: null }); }}
                onDragOver={(e) => onDragOver(e, track.id)}
                onDragLeave={() => { setGhost((g) => (g?.track === track.id ? null : g)); setDropCut(null); }}
                onDrop={(e) => onDrop(e, track.id)}
              >
                {clipsOn(project, track.id).map((c) => {
                  const x = c.start * pps, w = Math.max(2, clipDur(c) * pps);
                  if (x + w < from || x > to) return null;
                  const all = x >= from && x + w <= to;
                  return (
                    <ClipBlock
                      key={c.id}
                      clip={c}
                      pps={pps}
                      drawPps={drawPps}
                      from={all ? 0 : Math.max(0, from - x)}
                      to={all ? Infinity : to - x}
                      selected={picked.has(c.id)}
                      focus={focusId === c.id}
                      item={c.media ? files.get(c.media) : undefined}
                      height={rowH(track)}
                      h={handlers}
                      locked={track.locked}
                      seq={c.kind === 'compound' && c.nest ? project.compounds?.[c.nest] : undefined}
                    />
                  );
                })}
                {groupBands.filter((g) => g.tracks.includes(track.id)).map((g) => (
                  <div key={g.id} className={'tlx-groupband' + (g.top === track.id ? ' tag' : '')} style={{ left: g.start * pps - 2, width: (g.end - g.start) * pps + 4 }} />
                ))}
                {track.type === 'media' && (
                  <CutLayer project={project} track={track.id} pps={pps} from={from} to={to} selectedTransition={selectedTransition} dropCut={dropCut} onOpen={openPicker} beats={beats} />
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
          <Playhead pps={pps} head={HEAD} reveal={reveal} />
          <div className="tlx-hover" ref={hoverRef} />
          {snapLine !== null && <div className="tl-snap" style={{ left: HEAD + snapLine * pps }} />}
          {trackDrag && <div className="tlx-track-drop" style={{ top: trackDrag.y }} />}
          {marquee && <div className="tlx-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
        </div>
      </div>
      <ZoomBar
        pps={pps} contentW={contentW} laneW={Math.max(1, viewW - HEAD)} scrollRef={scrollRef} minPps={MIN_PPS} maxPps={MAX_PPS}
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
