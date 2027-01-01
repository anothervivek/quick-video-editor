// On-player tools for the AI vision features:
//  - object cutout: click the object to keep (Option-click or "Remove" to take
//    parts away); the found object is tinted, the clicks shown as dots;
//  - motion tracking: drag a box around what a clip should follow, then Track.
// Both run in a mode with a floating bar under the picture (like crop mode).

import { useEffect, useRef, useState } from 'react';
import { Check, Crosshair, Loader2, Minus, Plus, Trash2, Undo2, X } from 'lucide-react';
import { editor, toast, useEditor } from '../../lib/editor';
import * as engine from '../../lib/engine';
import { createStore, useStore } from '../../lib/store';
import { Clip, DEFAULT_CROP, clipEnd } from '../../lib/project';
import { sourceTimeAt, applyKeyframes } from '../../lib/anim';
import { resolvedBox } from '../../lib/compose';
import { canvasToSrc, srcToCanvas } from '../../lib/ai/geometry';
import { addPoint, picking, pointAt, refreshPickMask, setCutout, stopPicking } from '../../lib/ai/cutout';
import { addStroke, brushing } from '../../lib/ai/brush';
import { grayAt } from '../../lib/ai/bake';
import type { Mask } from '../../lib/ai/bake';
import { seek, updateClip } from '../../lib/actions';
import { cancelTracking, trackMotion, trackState, useTrackState } from '../../lib/ai/tracking';
import { canvasPoint } from './gesture';
import './VisionOverlay.css';
import { keys } from '../../lib/platform';

// ---------------------------------------------------------------- track mode state

interface TrackPick { follower: string; target: string; scale: boolean; box: { x0: number; y0: number; x1: number; y1: number } | null }
export const trackPick = createStore<{ pick: TrackPick | null }>({ pick: null });
const useTrackPick = () => useStore(trackPick, (s) => s.pick);

/** Start drawing the box to track: `follower` will follow what's in `target`. */
export function startTrackPick(follower: string, target: string, scale: boolean) {
  const s = editor.get();
  const T = s.project.clips.find((c) => c.id === target);
  const F = s.project.clips.find((c) => c.id === follower);
  if (!T || !F) return;
  engine.pause();
  // Show a moment both clips share.
  const t0 = Math.max(F.start, T.start), t1 = Math.min(clipEnd(F), clipEnd(T));
  if (s.time < t0 || s.time >= t1) seek(t0 + Math.min(0.05, (t1 - t0) / 2));
  trackPick.set({ pick: { follower, target, scale, box: null } });
}

export function stopTrackPick() {
  trackPick.set({ pick: null });
}

// ---------------------------------------------------------------- overlay

const pickingClip = () => useStore(picking, (s) => s.clip);

/** Everything the vision tools draw over the picture. Render inside the viewer's .frame. */
export function VisionOverlay({ scale }: { scale: number }) {
  const cutClip = pickingClip();
  const brushClip = useStore(brushing, (s) => s.clip);
  const track = useTrackPick();
  useVisionPreview(cutClip, track?.follower ?? null, brushClip);
  if (cutClip) return <CutoutPick clipId={cutClip} scale={scale} />;
  if (brushClip) return <CutoutBrush clipId={brushClip} scale={scale} />;
  if (track) return <TrackBox pick={track} scale={scale} />;
  return null;
}

/** While a tool is open: show the clip uncut (cutout) or hide the follower (tracking) in the preview. */
function useVisionPreview(cutClip: string | null, follower: string | null, brushClip: string | null) {
  useEffect(() => {
    if (!cutClip && !follower && !brushClip) return;
    engine.pause();
    engine.setPreviewOverride((p) => ({
      ...p,
      clips: p.clips.map((c) => (c.id === cutClip && c.cutout ? { ...c, cutout: { ...c.cutout, on: false } } : c.id === brushClip ? { ...c, matte: { ...c.matte, use: 'effects' as const } } : c.id === follower ? { ...c, opacity: 25, kf: withoutOpacity(c) } : c)),
    }));
    return () => engine.setPreviewOverride(null);
  }, [cutClip, follower, brushClip]);
}

const withoutOpacity = (c: Clip) => { const kf = { ...c.kf }; delete kf.opacity; return kf; };

/** Floating bar under the picture with Enter/Escape handling. */
function useBarKeys(onDone: () => void, onCancel: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return;
      if (e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); onDone(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); onCancel(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
}

// ---------------------------------------------------------------- cutout picking

/** Tint what a mask keeps (source coords -> the clip's cropped, flipped box). */
function useTint(tint: React.RefObject<HTMLCanvasElement | null>, mask: { data: Uint8Array; w: number; h: number } | null, clip: Clip | undefined, box: { w: number; h: number } | null, scale: number, time: number) {
  useEffect(() => {
    const cv = tint.current;
    if (!cv || !clip || !box) return;
    const W = Math.max(1, Math.round(box.w * scale)), H = Math.max(1, Math.round(box.h * scale));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!mask) return;
    const m = document.createElement('canvas');
    m.width = mask.w; m.height = mask.h;
    const img = m.getContext('2d')!.createImageData(mask.w, mask.h);
    for (let i = 0; i < mask.data.length; i++) {
      const v = mask.data[i];
      const o = i * 4;
      img.data[o] = 32; img.data[o + 1] = 208; img.data[o + 2] = 218; img.data[o + 3] = v > 127 ? 120 : v < 48 ? 0 : (v - 48) * 1.5; // faint mask values stay clear
    }
    m.getContext('2d')!.putImageData(img, 0, 0);
    const rc = applyKeyframes(clip, time - clip.start);
    const cr = rc.crop ?? DEFAULT_CROP;
    ctx.setTransform(rc.flipH ? -1 : 1, 0, 0, rc.flipV ? -1 : 1, rc.flipH ? W : 0, rc.flipV ? H : 0);
    ctx.drawImage(m, cr.l * mask.w, cr.t * mask.h, (1 - cr.l - cr.r) * mask.w, (1 - cr.t - cr.b) * mask.h, 0, 0, W, H);
  }, [mask, clip, box?.w, box?.h, scale, time]); // eslint-disable-line react-hooks/exhaustive-deps
}


function CutoutPick({ clipId, scale }: { clipId: string; scale: number }) {
  const clip = useEditor((s) => s.project.clips.find((c) => c.id === clipId));
  const time = useEditor((s) => s.time);
  const canvas = useEditor((s) => s.project.canvas);
  const media = useEditor((s) => s.media);
  const mode = useStore(picking, (s) => s.mode);
  const busy = useStore(picking, (s) => s.busy);
  const mask = useStore(picking, (s) => s.mask);
  const tint = useRef<HTMLCanvasElement>(null);
  const [alt, setAlt] = useState(false);
  useBarKeys(stopPicking, stopPicking);

  useEffect(() => {
    const k = (e: KeyboardEvent) => setAlt(e.altKey);
    window.addEventListener('keydown', k);
    window.addEventListener('keyup', k);
    return () => { window.removeEventListener('keydown', k); window.removeEventListener('keyup', k); };
  }, []);

  // The playhead moved to another frame: find the object there.
  useEffect(() => {
    if (!clip?.cutout?.points.length) return;
    const id = window.setTimeout(() => refreshPickMask(clipId), 250);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [time]);

  const box = clip ? resolvedBox(clip, time, canvas, media) : null;
  useTint(tint, mask, clip, box, scale, time);

  if (!clip || !box) return null;
  const inClip = time >= clip.start && time < clipEnd(clip);
  const cut = clip.cutout;
  const srcT = clip.kind === 'video' ? sourceTimeAt(clip, time - clip.start) : 0;
  const removing = mode === 'remove' || alt;

  const click = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0 || busy) return;
    if (!inClip) { toast('Move the playhead over the clip to pick on it'); return; }
    const el = e.currentTarget as HTMLElement;
    const p = canvasPoint(e, el, scale);
    const { u, v } = canvasToSrc(clip, time, p.x, p.y, canvas, media);
    if (u < 0 || u > 1 || v < 0 || v > 1) return;
    addPoint(clipId, u, v, !(mode === 'remove' || e.altKey));
  };
  const undo = () => { if (cut?.points.length) { setCutout(clipId, { ...cut, points: cut.points.slice(0, -1) }); setTimeout(() => refreshPickMask(clipId), 0); } };
  const clear = () => { if (cut) { setCutout(clipId, { ...cut, points: [] }); picking.set({ mask: null }); } };

  return (
    <>
      <div className={'vision-layer pick' + (removing ? ' removing' : '')} onPointerDown={click}>
        <canvas
          ref={tint}
          className="vision-tint"
          style={{ left: (box.cx - box.w / 2) * scale, top: (box.cy - box.h / 2) * scale, width: box.w * scale, height: box.h * scale, transform: `rotate(${box.rot}deg)` }}
        />
        {cut?.points.map((pt, i) => {
          const at = pointAt(cut, pt, srcT);
          const c = srcToCanvas(clip, time, at.x, at.y, canvas, media, box);
          return <i key={i} className={'vision-dot' + (pt.add ? '' : ' minus')} style={{ left: c.x * scale, top: c.y * scale }}>{pt.add ? '+' : '−'}</i>;
        })}
      </div>
      <div className="crop-bar vision-bar" onPointerDown={(e) => e.stopPropagation()}>
        <span className="vision-hint">{busy ? <><Loader2 size={13} className="spin" /> Finding the object…</> : !cut?.points.length ? 'Click the object to keep' : removing ? 'Click parts to take away' : keys('Click to add more · ⌥-click to remove')}</span>
        <span className="tl-sep" />
        <div className="crop-ratios">
          <button className={!removing ? 'on' : ''} onClick={() => picking.set({ mode: 'add' })} title="Clicks add to the object"><Plus size={12} /> Keep</button>
          <button className={removing ? 'on' : ''} onClick={() => picking.set({ mode: 'remove' })} title="Clicks take parts away (or hold Option)"><Minus size={12} /> Remove</button>
        </div>
        <button className="btn ghost sm" onClick={undo} disabled={!cut?.points.length} title="Undo the last click"><Undo2 size={13} /></button>
        <button className="btn ghost sm" onClick={clear} disabled={!cut?.points.length} title="Start over"><Trash2 size={13} /></button>
        <button className="btn primary sm" onClick={stopPicking} title="Done (Enter)"><Check size={13} /> Done</button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- fixing a cutout with a brush

function CutoutBrush({ clipId, scale }: { clipId: string; scale: number }) {
  const clip = useEditor((s) => s.project.clips.find((c) => c.id === clipId));
  const time = useEditor((s) => s.time);
  const canvas = useEditor((s) => s.project.canvas);
  const media = useEditor((s) => s.media);
  const { add, size } = useStore(brushing, (s) => s);
  const tint = useRef<HTMLCanvasElement>(null);
  const [mask, setMask] = useState<Mask | null>(null);
  const [line, setLine] = useState<{ pts: { x: number; y: number }[]; add: boolean } | null>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const done = () => brushing.set({ clip: null });
  useBarKeys(done, done);
  const inClip = !!clip && time >= clip.start && time < clipEnd(clip);
  useEffect(() => {
    let live = true;
    if (clip && inClip) grayAt(clip, time - clip.start).then((m) => { if (live) setMask(m); }); else setMask(null);
    return () => { live = false; };
  }, [clip, time, inClip]);
  const box = clip ? resolvedBox(clip, time, canvas, media) : null;
  useTint(tint, mask, clip, box, scale, time);
  if (!clip || !box) return null;
  const strokes = clip.matte?.strokes ?? [];
  // The brush in canvas pixels, and what that is in the source.
  const { width, height } = media.find((m) => m.name === clip.media) ?? { width: 1, height: 1 };
  const c0 = canvasToSrc(clip, time, box.cx, box.cy, canvas, media), c1 = canvasToSrc(clip, time, box.cx + 100, box.cy, canvas, media);
  const perPx = Math.hypot((c1.u - c0.u) * width, (c1.v - c0.v) * height) / 100 / Math.max(width, height); // share of the longer side per canvas pixel
  const wide = (size / Math.max(1e-6, perPx)) * scale;

  const down = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    if (!inClip) { toast('Move the playhead over the clip to paint on it'); return; }
    const el = e.currentTarget as HTMLElement, keep = add !== e.altKey;
    const pts = [canvasPoint(e, el, scale)];
    setLine({ pts: [...pts], add: keep });
    const move = (ev: PointerEvent) => { pts.push(canvasPoint(ev, el, scale)); setLine({ pts: [...pts], add: keep }); };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      setLine(null);
      const now = editor.get().project.clips.find((c) => c.id === clipId);
      if (now) addStroke(now, time, pts.flatMap((p) => { const { u, v } = canvasToSrc(now, time, p.x, p.y, canvas, media); return [u, v]; }), size / 2, keep).catch((err) => toast((err as Error).message));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const set = (list: typeof strokes) => updateClip(clipId, { matte: { ...clip.matte, strokes: list.length ? list : undefined } });
  const pts = line?.pts.map((p) => `${p.x * scale},${p.y * scale}`).join(' ');
  return (
    <>
      <div className={'vision-layer brush' + (add ? '' : ' removing')} onPointerDown={down} onPointerMove={(e) => setAt(canvasPoint(e, e.currentTarget as HTMLElement, scale))} onPointerLeave={() => setAt(null)}>
        <canvas ref={tint} className="vision-tint" style={{ left: (box.cx - box.w / 2) * scale, top: (box.cy - box.h / 2) * scale, width: box.w * scale, height: box.h * scale, transform: `rotate(${box.rot}deg)` }} />
        <svg className="vision-stroke">
          {line && <polyline points={line.pts.length > 1 ? pts : `${pts} ${pts}`} stroke={line.add ? '#20d0da' : '#ff5a5a'} strokeWidth={wide} />}
          {at && <circle cx={at.x * scale} cy={at.y * scale} r={wide / 2} />}
        </svg>
      </div>
      <div className="crop-bar vision-bar" onPointerDown={(e) => e.stopPropagation()}>
        <span className="vision-hint">Paint what to {add ? 'keep' : 'take away'}. It follows the movement.</span>
        <span className="tl-sep" />
        <div className="crop-ratios">
          <button className={add ? 'on' : ''} onClick={() => brushing.set({ add: true })} title="Paint adds to the cutout"><Plus size={12} /> Keep</button>
          <button className={add ? '' : 'on'} onClick={() => brushing.set({ add: false })} title={keys('Paint takes away from the cutout (or hold ⌥)')}><Minus size={12} /> Remove</button>
        </div>
        <input type="range" aria-label="Brush size" title="Brush size" min={1} max={20} step={0.5} value={size * 100} onChange={(e) => brushing.set({ size: Number(e.target.value) / 100 })} style={{ width: 70 }} />
        <button className="btn ghost sm" onClick={() => set(strokes.slice(0, -1))} disabled={!strokes.length} title="Undo the last stroke"><Undo2 size={13} /></button>
        <button className="btn ghost sm" onClick={() => set([])} disabled={!strokes.length} title="Remove every stroke"><Trash2 size={13} /></button>
        <button className="btn primary sm" onClick={done} title="Done (Enter)"><Check size={13} /> Done</button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- tracking box

function TrackBox({ pick, scale }: { pick: TrackPick; scale: number }) {
  const time = useEditor((s) => s.time);
  const canvas = useEditor((s) => s.project.canvas);
  const media = useEditor((s) => s.media);
  const target = useEditor((s) => s.project.clips.find((c) => c.id === pick.target));
  const running = useTrackState((s) => s.clip !== null);
  const progress = useTrackState((s) => s.progress);
  const phase = useTrackState((s) => s.phase);
  const cancel = () => { if (trackState.get().clip) cancelTracking(); stopTrackPick(); };
  const go = async () => {
    const b = pick.box;
    if (!b || !target) return;
    if (Math.abs(b.x1 - b.x0) < 4 || Math.abs(b.y1 - b.y0) < 4) { toast('Drag a box around what to follow'); return; }
    const a = canvasToSrc(target, time, Math.min(b.x0, b.x1), Math.min(b.y0, b.y1), canvas, media);
    const c = canvasToSrc(target, time, Math.max(b.x0, b.x1), Math.max(b.y0, b.y1), canvas, media);
    const u0 = Math.max(0, Math.min(a.u, c.u)), u1 = Math.min(1, Math.max(a.u, c.u));
    const v0 = Math.max(0, Math.min(a.v, c.v)), v1 = Math.min(1, Math.max(a.v, c.v));
    if (u1 - u0 < 0.005 || v1 - v0 < 0.005) { toast('The box must be on the video'); return; }
    const ok = await trackMotion({ follower: pick.follower, target: pick.target, box: { u: (u0 + u1) / 2, v: (v0 + v1) / 2, w: u1 - u0, h: v1 - v0 }, at: time, scale: pick.scale });
    if (ok || !trackState.get().clip) stopTrackPick();
  };
  useBarKeys(() => { if (!running) go(); }, cancel);
  if (!target) return null;
  const inClip = time >= target.start && time < clipEnd(target);

  const down = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0 || running) return;
    const el = e.currentTarget as HTMLElement;
    const p0 = canvasPoint(e, el, scale);
    trackPick.set({ pick: { ...pick, box: { x0: p0.x, y0: p0.y, x1: p0.x, y1: p0.y } } });
    const move = (ev: PointerEvent) => {
      const p = canvasPoint(ev, el, scale);
      const cur = trackPick.get().pick;
      if (cur) trackPick.set({ pick: { ...cur, box: { x0: p0.x, y0: p0.y, x1: p.x, y1: p.y } } });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const b = pick.box;
  const pct = Math.round(progress * 100);
  return (
    <>
      <div className="vision-layer box" onPointerDown={down}>
        {b && (
          <div className={'vision-box' + (running ? ' running' : '')} style={{ left: Math.min(b.x0, b.x1) * scale, top: Math.min(b.y0, b.y1) * scale, width: Math.abs(b.x1 - b.x0) * scale, height: Math.abs(b.y1 - b.y0) * scale }}>
            <Crosshair size={14} />
          </div>
        )}
      </div>
      <div className="crop-bar vision-bar" onPointerDown={(e) => e.stopPropagation()}>
        {running ? (
          <>
            <span className="vision-hint"><Loader2 size={13} className="spin" /> {phase === 'read' ? 'Reading the video…' : 'Following the object…'}</span>
            <div className="bar vision-progress"><div style={{ width: `${pct}%` }} /></div>
            <span className="num small">{pct}%</span>
            <button className="btn ghost sm" onClick={cancel} title="Stop (Esc)"><X size={13} /> Cancel</button>
          </>
        ) : (
          <>
            <span className="vision-hint">{!inClip ? 'Move the playhead over the video' : b ? 'Drag again to redraw the box' : 'Drag a box around what to follow'}</span>
            <span className="tl-sep" />
            <label className="vision-check"><input type="checkbox" checked={pick.scale} onChange={(e) => trackPick.set({ pick: { ...pick, scale: e.target.checked } })} /> Follow size</label>
            <button className="btn ghost sm" onClick={cancel} title="Cancel (Esc)"><X size={13} /> Cancel</button>
            <button className="btn primary sm" onClick={go} disabled={!b} title="Track (Enter)"><Crosshair size={13} /> Track</button>
          </>
        )}
      </div>
    </>
  );
}
