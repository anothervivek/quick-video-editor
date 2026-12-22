import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { editor, useEditor, pushHistory, dropHistory, updateProject, setProject } from '../lib/editor';
import {
  seek, select, splitAtPlayhead, deleteClips, duplicateClips, addMedia, addText, updateTrack, updateClip,
  deleteTrack, moveTrack, closeGaps, IMAGE_DURATION, TEXT_DURATION,
} from '../lib/actions';
import * as engine from '../lib/engine';
import { api, MediaItem } from '../lib/api';
import {
  Clip, Project, Track, ClipKind, clipDur, clipEnd, clipsOn, collides, freeStart, hasSource, insertTrack,
  newTrack, projectDuration, trackAccepts, trackFor,
} from '../lib/project';
import { fmtTime } from './Controls';
import {
  Scissors, Copy, Trash, Magnet, Ripple, Eye, EyeOff, Volume, Mute, ChevUp, ChevDown, ZoomIn, ZoomOut, Fit,
  Film, TextIcon, Music, Gap, Stabilize,
} from './Icons';
import { stabOf } from '../lib/stabilize';
import { addSticker, addEffectClip, STICKER_DURATION, EFFECT_DURATION } from '../lib/timeline-actions';
import { applyTransitionNear } from '../lib/library-actions';

const STRIP_FRAMES = 30; // matches server/media.js
const HEAD = 176;
const TRACK_H: Record<Track['type'], number> = { media: 58, text: 34, audio: 46, effect: 30 };
const NEW_ROW_H = 40;
const MIN_PPS = 2;
const MAX_PPS = 600;
const SNAP_PX = 8;

/** What is being dragged in from the left panel (dataTransfer can't be read during dragover). */
export type DragItem =
  | { type: 'media'; media: MediaItem }
  | { type: 'text'; preset: string }
  | { type: 'sticker'; id: string }
  | { type: 'effect'; id: string }
  | { type: 'transition'; id: string };
export const dnd: { item: DragItem | null } = { item: null };

let currentPps = 50;
let applyZoom: ((pps: number, anchorClientX?: number) => void) | null = null;
/** Zoom the timeline by a factor (keyboard shortcuts). */
export function zoomTimeline(factor: number) {
  applyZoom?.(currentPps * factor);
}

const clampPps = (v: number) => Math.min(MAX_PPS, Math.max(MIN_PPS, v));

interface Ghost { track: string; start: number; dur: number; ok: boolean }

function snapPoints(p: Project, ignore: Set<string>, playhead: number) {
  const pts = [0, playhead];
  for (const c of p.clips) if (!ignore.has(c.id)) pts.push(c.start, clipEnd(c));
  return pts;
}

export function Timeline() {
  const project = useEditor((s) => s.project);
  const selection = useEditor((s) => s.selection);
  const snapping = useEditor((s) => s.snapping);
  const ripple = useEditor((s) => s.ripple);
  const ppsSetting = useEditor((s) => s.pps);
  const media = useEditor((s) => s.media);
  const height = useEditor((s) => s.timelineHeight);

  const scrollRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const laneRefs = useRef(new Map<string, HTMLDivElement>());
  const newRowRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ t: number; x: number } | null>(null);
  const [viewW, setViewW] = useState(900);
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [dropNew, setDropNew] = useState(false);

  const duration = projectDuration(project);
  const fitPps = clampPps((viewW - HEAD - 48) / Math.max(duration, 10));
  const pps = ppsSetting ?? fitPps;
  currentPps = pps;
  const contentW = Math.max(viewW - HEAD, (duration + Math.max(10, duration * 0.25)) * pps);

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

  // ---------------------------------------------------------------- scrubbing

  const scrub = (e: React.PointerEvent, deselect: boolean) => {
    if (e.button !== 0) return;
    if (deselect) editor.set({ selection: [] });
    engine.pause();
    seek(timeAt(e.clientX));
    const move = (ev: PointerEvent) => seek(timeAt(ev.clientX));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // ---------------------------------------------------------------- moving clips

  const startMove = (e: React.PointerEvent, clip: Clip) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const s = editor.get();
    if (e.shiftKey || e.metaKey) {
      select(s.selection.includes(clip.id) ? s.selection.filter((id) => id !== clip.id) : [...s.selection, clip.id]);
      return;
    }
    let sel = s.selection;
    if (!sel.includes(clip.id)) { sel = [clip.id]; select(sel); }
    const moving = s.project.clips.filter((c) => sel.includes(c.id));
    const orig = new Map(moving.map((c) => [c.id, { start: c.start, track: c.track }]));
    const ignore = new Set(sel);
    const pts = snapPoints(s.project, ignore, s.time);
    const minStart = Math.min(...moving.map((c) => c.start));
    const x0 = e.clientX, y0 = e.clientY;
    const single = moving.length === 1;
    let started = false;
    let toNew = false;

    const move = (ev: PointerEvent) => {
      if (!started) {
        if (Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 3) return;
        started = true;
        pushHistory();
      }
      let dt = Math.max((ev.clientX - x0) / pps, -minStart);
      const cs = orig.get(clip.id)!.start + dt;
      const ce = cs + clipDur(clip);
      const a = snapTo(cs, pts), b = snapTo(ce, pts);
      let line: number | null = null;
      if (a !== null && (b === null || Math.abs(a - cs) <= Math.abs(b - ce))) { dt += a - cs; line = a; }
      else if (b !== null) { dt += b - ce; line = b; }
      dt = Math.max(dt, -minStart);
      setSnapLine(line);

      let track: string | null = null;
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
      updateProject((p) => ({
        ...p,
        clips: p.clips.map((c) => {
          const o = orig.get(c.id);
          return o ? { ...c, start: o.start + dt, track: track ?? (toNew ? o.track : c.track) } : c;
        }),
      }));
    };

    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setSnapLine(null);
      setDropNew(false);
      if (!started) return;
      let p = editor.get().project;
      if (toNew) {
        const t = newTrack(trackFor(clip.kind), p);
        p = insertTrack(p, t);
        p = { ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, track: t.id } : c)) };
      }
      const bad = p.clips.some((c) => ignore.has(c.id) && collides(p, c.track, c.start, clipEnd(c), ignore));
      if (bad && single) {
        const c = p.clips.find((x) => x.id === clip.id)!;
        const fit = freeStart(p, c.track, c.start, clipDur(c), ignore);
        p = fit === null
          ? { ...p, clips: p.clips.map((x) => (x.id === clip.id ? { ...x, ...orig.get(x.id)! } : x)) }
          : { ...p, clips: p.clips.map((x) => (x.id === clip.id ? { ...x, start: fit } : x)) };
      } else if (bad) {
        p = { ...p, clips: p.clips.map((x) => (orig.has(x.id) ? { ...x, ...orig.get(x.id)! } : x)) };
      }
      updateProject(() => p);
      const changed = p.clips.some((c) => { const o = orig.get(c.id); return o && (o.start !== c.start || o.track !== c.track); });
      if (!changed) dropHistory();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // ---------------------------------------------------------------- trimming

  const startTrim = (e: React.PointerEvent, clip: Clip, side: 'l' | 'r') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    select([clip.id]);
    const s = editor.get();
    const p = s.project;
    const item = s.media.find((m) => m.name === clip.media);
    const srcDur = hasSource(clip) ? item?.duration ?? clip.out : Infinity;
    const others = clipsOn(p, clip.track).filter((c) => c.id !== clip.id);
    const end = clipEnd(clip);
    const prevEnd = others.filter((c) => clipEnd(c) <= clip.start + 1e-3).reduce((m, c) => Math.max(m, clipEnd(c)), 0);
    const nextStart = others.filter((c) => c.start >= end - 1e-3).reduce((m, c) => Math.min(m, c.start), Infinity);
    const minDur = 1 / (p.canvas.fps || 30);
    const pts = snapPoints(p, new Set([clip.id]), s.time);
    const x0 = e.clientX;
    pushHistory();
    let changed = false;

    const move = (ev: PointerEvent) => {
      const dt = (ev.clientX - x0) / pps;
      let patch: Partial<Clip>;
      let line: number | null = null;
      if (side === 'l') {
        let ns = clip.start + dt;
        const sn = snapTo(ns, pts);
        if (sn !== null) { ns = sn; line = sn; }
        const lo = Math.max(prevEnd, hasSource(clip) ? clip.start - clip.in : 0);
        ns = Math.min(Math.max(ns, lo), end - minDur);
        patch = hasSource(clip)
          ? { start: ns, in: clip.in + (ns - clip.start) }
          : { start: ns, out: clip.out - (ns - clip.start) };
      } else {
        let ne = end + dt;
        const sn = snapTo(ne, pts);
        if (sn !== null) { ne = sn; line = sn; }
        const hi = Math.min(nextStart, clip.start + (srcDur - clip.in));
        ne = Math.max(Math.min(ne, hi), clip.start + minDur);
        patch = { out: clip.in + (ne - clip.start) };
      }
      changed = true;
      setSnapLine(line);
      updateProject((q) => ({ ...q, clips: q.clips.map((c) => (c.id === clip.id ? { ...c, ...patch } : c)) }));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setSnapLine(null);
      if (!changed) dropHistory();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // ---------------------------------------------------------------- drops from the left panel

  const dragInfo = (): { kind: ClipKind; dur: number } | null => {
    const it = dnd.item;
    if (!it) return null;
    if (it.type === 'text') return { kind: 'text', dur: TEXT_DURATION };
    if (it.type === 'sticker') return { kind: 'sticker', dur: STICKER_DURATION };
    if (it.type === 'effect') return { kind: 'effect', dur: EFFECT_DURATION };
    if (it.type === 'transition') return { kind: 'video', dur: 0 };
    const kind: ClipKind = it.media.kind === 'audio' ? 'audio' : it.media.kind === 'image' ? 'image' : 'video';
    return { kind, dur: kind === 'image' ? IMAGE_DURATION : it.media.duration };
  };

  const onDragOver = (e: React.DragEvent, row: string | 'new') => {
    const info = dragInfo();
    if (!info) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const s = editor.get();
    let start = Math.max(0, timeAt(e.clientX));
    const sn = snapTo(start, snapPoints(s.project, new Set(), s.time));
    if (sn !== null) start = sn;
    if (dnd.item?.type === 'transition') { setGhost(null); setDropNew(false); return; }
    if (row === 'new') { setGhost(null); setDropNew(true); return; }
    setDropNew(false);
    const tr = s.project.tracks.find((t) => t.id === row);
    const ok = !!tr && trackAccepts(tr, info.kind) && !collides(s.project, row, start, start + info.dur, new Set());
    setGhost({ track: row, start, dur: info.dur, ok });
  };

  const onDrop = (e: React.DragEvent, row: string | 'new') => {
    const info = dragInfo();
    const it = dnd.item;
    setGhost(null);
    setDropNew(false);
    if (!info || !it) return;
    e.preventDefault();
    const s = editor.get();
    let start = Math.max(0, timeAt(e.clientX));
    const sn = snapTo(start, snapPoints(s.project, new Set(), s.time));
    if (sn !== null) start = sn;
    const tr = s.project.tracks.find((t) => t.id === row);
    const track = row === 'new' ? 'new' : tr && trackAccepts(tr, info.kind) ? row : null;
    if (it.type === 'text') addText(it.preset, { track, start });
    else if (it.type === 'sticker') addSticker(it.id, { track, start });
    else if (it.type === 'effect') addEffectClip(it.id, { track, start });
    else if (it.type === 'transition') applyTransitionNear(it.id, row === 'new' ? null : row, Math.max(0, timeAt(e.clientX)));
    else addMedia(it.media, { track, start });
    dnd.item = null;
  };

  // ---------------------------------------------------------------- ruler

  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const step = steps.find((v) => v * pps >= 72) ?? 600;
  const ticks: number[] = [];
  for (let t = 0; t <= contentW / pps; t += step) ticks.push(Math.round(t * 1000) / 1000);
  const fps = project.canvas.fps;

  const startResize = (e: React.PointerEvent) => {
    const y0 = e.clientY, h0 = height;
    const move = (ev: PointerEvent) => editor.set({ timelineHeight: Math.min(window.innerHeight * 0.7, Math.max(150, h0 - (ev.clientY - y0))) });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const hasSel = selection.length > 0;
  const selectedVideo = selection.length === 1 ? project.clips.find((c) => c.id === selection[0] && c.kind === 'video') : undefined;

  return (
    <div className="timeline">
      <div className="tl-resize" onPointerDown={startResize} title="Drag to resize" />
      <div className="timeline-head">
        <div className="row">
          <button className="tool" onClick={splitAtPlayhead} disabled={!project.clips.length} title="Split at the playhead (⌘B or S)"><Scissors /><span>Split</span></button>
          <button className="tool" onClick={() => deleteClips()} disabled={!hasSel} title="Delete (⌫)"><Trash /><span>Delete</span></button>
          <button className="tool" onClick={() => duplicateClips()} disabled={!hasSel} title="Duplicate (⌘D)"><Copy /><span>Duplicate</span></button>
          {selectedVideo && (
            <button
              className={'tool' + (selectedVideo.stabilize !== 'off' ? ' on' : '')}
              onClick={() => { updateClip(selectedVideo.id, { stabilize: selectedVideo.stabilize === 'off' ? 'recommended' : 'off' }); editor.set({ rightTab: 'clip' }); }}
              title="Stabilize the selected video"
            ><Stabilize /><span>Stabilize</span></button>
          )}
          <span className="tl-sep" />
          <button className={'icon-btn' + (snapping ? ' on' : '')} onClick={() => editor.set({ snapping: !snapping })} title="Snapping (N)"><Magnet /></button>
          <button className={'icon-btn' + (ripple ? ' on' : '')} onClick={() => editor.set({ ripple: !ripple })} title="Ripple delete: close the gap when deleting"><Ripple /></button>
        </div>
        <div className="row">
          <PlayTime fps={fps} duration={duration} />
          <span className="tl-sep" />
          <button className="icon-btn sm" onClick={() => applyZoom?.(pps / 1.5)} title="Zoom out (−)"><ZoomOut /></button>
          <input
            type="range"
            className="tl-zoom"
            min={Math.log(MIN_PPS)}
            max={Math.log(MAX_PPS)}
            step={0.01}
            value={Math.log(pps)}
            onChange={(e) => applyZoom?.(Math.exp(Number(e.target.value)))}
            style={{ ['--from' as string]: '0%', ['--to' as string]: `${((Math.log(pps) - Math.log(MIN_PPS)) / (Math.log(MAX_PPS) - Math.log(MIN_PPS))) * 100}%` }}
          />
          <button className="icon-btn sm" onClick={() => applyZoom?.(pps * 1.5)} title="Zoom in (+)"><ZoomIn /></button>
          <button className={'icon-btn sm' + (ppsSetting === null ? ' on' : '')} onClick={() => editor.set({ pps: null })} title="Fit timeline (0)"><Fit /></button>
        </div>
      </div>

      <div className="tl-scroll" ref={scrollRef} onWheel={onWheel}>
        <div className="tl-grid" style={{ width: HEAD + contentW }}>
          <div className="tl-row tl-ruler-row">
            <div className="tl-corner">
              <span className="dim small">{project.tracks.length} track{project.tracks.length === 1 ? '' : 's'}</span>
            </div>
            <div className="tl-ruler" ref={rulerRef} style={{ width: contentW }} onPointerDown={(e) => scrub(e, false)}>
              {ticks.map((t) => (
                <span key={t} style={{ left: t * pps }}>{fmtTime(t)}{step < 1 && t % 1 ? `.${Math.round((t % 1) * 10)}` : ''}</span>
              ))}
            </div>
          </div>

          {project.tracks.map((track, i) => (
            <div key={track.id} className={'tl-row ' + track.type} style={{ height: TRACK_H[track.type] }}>
              <TrackHead track={track} first={i === 0} last={i === project.tracks.length - 1} />
              <div
                className={'tl-lane' + (track.hidden ? ' hidden' : '') + (ghost?.track === track.id ? ' drag-over' : '')}
                ref={(el) => { if (el) laneRefs.current.set(track.id, el); else laneRefs.current.delete(track.id); }}
                onPointerDown={(e) => scrub(e, true)}
                onDragOver={(e) => onDragOver(e, track.id)}
                onDragLeave={() => setGhost((g) => (g?.track === track.id ? null : g))}
                onDrop={(e) => onDrop(e, track.id)}
              >
                {project.clips.filter((c) => c.track === track.id).map((c) => (
                  <ClipBlock
                    key={c.id}
                    clip={c}
                    pps={pps}
                    selected={selection.includes(c.id)}
                    item={media.find((m) => m.name === c.media)}
                    height={TRACK_H[track.type]}
                    onMove={startMove}
                    onTrim={startTrim}
                  />
                ))}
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
              onPointerDown={(e) => scrub(e, true)}
              onDragOver={(e) => onDragOver(e, 'new')}
              onDragLeave={() => setDropNew(false)}
              onDrop={(e) => onDrop(e, 'new')}
            >
              <span>{project.tracks.length ? 'Drop here for a new track' : 'Drag media or text here, or click a clip in the Media panel'}</span>
            </div>
          </div>

          <Playhead pps={pps} scrollRef={scrollRef} />
          {snapLine !== null && <div className="tl-snap" style={{ left: HEAD + snapLine * pps }} />}
        </div>
      </div>
    </div>
  );
}

function PlayTime({ fps, duration }: { fps: number; duration: number }) {
  const time = useEditor((s) => s.time);
  return (
    <span className="timecode">
      {fmtTime(time, fps)} <span className="dim">/ {fmtTime(duration, fps)}</span>
    </span>
  );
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

function TrackHead({ track, first, last }: { track: Track; first: boolean; last: boolean }) {
  const Icon = track.type === 'media' ? Film : track.type === 'text' ? TextIcon : Music;
  return (
    <div className="tl-head">
      <Icon width={13} height={13} className="tl-head-icon" />
      <input
        className="tl-name"
        value={track.name}
        onChange={(e) => setProject((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === track.id ? { ...t, name: e.target.value } : t)) }), `track:${track.id}`)}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <div className="tl-head-actions">
        {track.type !== 'audio' && (
          <button className={'icon-btn xs' + (track.hidden ? ' warn' : '')} onClick={() => updateTrack(track.id, { hidden: !track.hidden })} title={track.hidden ? 'Show track' : 'Hide track'}>
            {track.hidden ? <EyeOff width={13} height={13} /> : <Eye width={13} height={13} />}
          </button>
        )}
        {track.type !== 'text' && (
          <button className={'icon-btn xs' + (track.muted ? ' warn' : '')} onClick={() => updateTrack(track.id, { muted: !track.muted })} title={track.muted ? 'Unmute track' : 'Mute track'}>
            {track.muted ? <Mute width={13} height={13} /> : <Volume width={13} height={13} />}
          </button>
        )}
        <span className="tl-head-more">
          <button className="icon-btn xs" onClick={() => closeGaps(track.id)} title="Close gaps"><Gap width={13} height={13} /></button>
          <button className="icon-btn xs" onClick={() => moveTrack(track.id, -1)} disabled={first} title="Move layer up"><ChevUp width={13} height={13} /></button>
          <button className="icon-btn xs" onClick={() => moveTrack(track.id, 1)} disabled={last} title="Move layer down"><ChevDown width={13} height={13} /></button>
          <button className="icon-btn xs" onClick={() => deleteTrack(track.id)} title="Delete track"><Trash width={13} height={13} /></button>
        </span>
      </div>
    </div>
  );
}

interface ClipProps {
  clip: Clip;
  pps: number;
  selected: boolean;
  item?: MediaItem;
  height: number;
  onMove: (e: React.PointerEvent, c: Clip) => void;
  onTrim: (e: React.PointerEvent, c: Clip, side: 'l' | 'r') => void;
}

function ClipBlock({ clip, pps, selected, item, height, onMove, onTrim }: ClipProps) {
  const stab = useEditor((s) => s.stab);
  const st = stabOf(clip, stab);
  const w = Math.max(2, clipDur(clip) * pps);
  const label = clip.kind === 'text' ? clip.text?.content.split('\n')[0] || 'Text' : clip.media ?? '';
  const inner = height - 4;
  return (
    <div
      className={`tl-clip ${clip.kind}` + (selected ? ' on' : '') + (item?.error ? ' bad' : '')}
      style={{ left: clip.start * pps, width: w }}
      onPointerDown={(e) => onMove(e, clip)}
      onDoubleClick={(e) => { e.stopPropagation(); select([clip.id], true); }}
      title={`${label} · ${fmtTime(clipDur(clip))}`}
    >
      {clip.kind === 'video' && item && <Filmstrip clip={clip} item={item} pps={pps} width={w} h={inner} />}
      {clip.kind === 'image' && item && <div className="tl-image" style={{ backgroundImage: `url(${api.thumbUrl(item.name)})` }} />}
      {clip.kind === 'audio' && item && <Waveform clip={clip} pps={pps} width={w} />}
      {clip.fadeIn > 0 && <i className="tl-fade in" style={{ width: clip.fadeIn * pps }} />}
      {clip.fadeOut > 0 && <i className="tl-fade out" style={{ width: clip.fadeOut * pps }} />}
      <span className="tl-label">{clip.kind === 'text' && <TextIcon width={11} height={11} />}{label}</span>
      {st && (
        <span className={'tl-badge' + (st.state === 'error' ? ' bad' : '')} title={st.state === 'done' ? 'Stabilized' : st.state === 'error' ? 'Stabilization failed' : 'Stabilizing…'}>
          <Stabilize width={11} height={11} />
          {st.state === 'running' && <span className="num">{Math.round(st.progress * 100)}%</span>}
        </span>
      )}
      <div className="tl-trim l" onPointerDown={(e) => onTrim(e, clip, 'l')} />
      <div className="tl-trim r" onPointerDown={(e) => onTrim(e, clip, 'r')} />
    </div>
  );
}

/** Filmstrip tiles at the clip's aspect ratio, each showing the frame under it. */
function Filmstrip({ clip, item, pps, width, h }: { clip: Clip; item: MediaItem; pps: number; width: number; h: number }) {
  const tileW = Math.max(24, h * ((item.width || 16) / (item.height || 9)));
  const count = Math.min(300, Math.ceil(width / tileW));
  const url = api.filmstripUrl(item.name);
  const tiles = [];
  for (let i = 0; i < count; i++) {
    const src = clip.in + ((i + 0.5) * tileW) / pps;
    const frame = Math.min(STRIP_FRAMES - 1, Math.max(0, Math.floor((src / Math.max(item.duration, 0.01)) * STRIP_FRAMES)));
    tiles.push(
      <i key={i} style={{ left: i * tileW, width: tileW, backgroundImage: `url(${url})`, backgroundSize: `${STRIP_FRAMES * tileW}px 100%`, backgroundPosition: `${-frame * tileW}px 0` }} />,
    );
  }
  return <div className="tl-strip">{tiles}</div>;
}

const peaksCache = new Map<string, Promise<{ rate: number; peaks: number[] }>>();

function Waveform({ clip, pps, width }: { clip: Clip; pps: number; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [data, setData] = useState<{ rate: number; peaks: number[] } | null>(null);
  useEffect(() => {
    if (!clip.media) return;
    let p = peaksCache.get(clip.media);
    if (!p) { p = api.waveform(clip.media); peaksCache.set(clip.media, p); }
    let live = true;
    p.then((d) => live && setData(d)).catch(() => {});
    return () => { live = false; };
  }, [clip.media]);
  useEffect(() => {
    const c = ref.current;
    if (!c || !data) return;
    const W = Math.min(4096, Math.ceil(width));
    const H = 40;
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    const secPerPx = clipDur(clip) / W;
    for (let x = 0; x < W; x++) {
      const t0 = clip.in + x * secPerPx, t1 = t0 + secPerPx;
      let m = 0;
      for (let i = Math.floor(t0 * data.rate); i <= Math.floor(t1 * data.rate) && i < data.peaks.length; i++) m = Math.max(m, data.peaks[i] ?? 0);
      const bh = Math.max(1, m * H * clip.volume / 100);
      ctx.fillRect(x, (H - Math.min(H, bh)) / 2, 1, Math.min(H, bh));
    }
  }, [data, width, clip.in, clip.out, clip.volume, pps]);
  return <canvas ref={ref} className="tl-wave" />;
}
