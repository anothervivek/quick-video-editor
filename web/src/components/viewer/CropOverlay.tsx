import { useEffect } from 'react';
import { Check, RotateCcw, X } from 'lucide-react';
import { editor, setProject, toast, updateProject, useEditor } from '../../lib/editor';
import * as engine from '../../lib/engine';
import { seek } from '../../lib/actions';
import { Box, Clip, Crop, DEFAULT_CROP, Project, clipEnd } from '../../lib/project';
import { showUncropped, toLocal, uncroppedBox } from './geometry';
import { canvasPoint, dragGesture } from './gesture';
import { useView, view } from './viewState';

const MIN = 0.04; // smallest crop, fraction of the picture
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

const croppable = (c: Clip | undefined): c is Clip => !!c && (c.kind === 'video' || c.kind === 'image');

/** Enter crop mode for a clip (default: the single selected video or photo). */
export function startCrop(id?: string) {
  const s = editor.get();
  const clip = s.project.clips.find((c) => c.id === (id ?? (s.selection.length === 1 ? s.selection[0] : '')));
  if (!croppable(clip)) { toast('Select a video or photo to crop'); return; }
  editor.set({ cropping: clip.id });
}

export function finishCrop() {
  editor.set({ cropping: null });
}

/** Leave crop mode and put the crop back as it was. */
export function cancelCrop() {
  const { cropping } = editor.get();
  const before = view.get().cropBefore;
  if (cropping && before) {
    const now = editor.get().project.clips.find((c) => c.id === cropping)?.crop;
    if (now && JSON.stringify(now) !== JSON.stringify(before)) setCrop(cropping, before, true);
  }
  editor.set({ cropping: null });
}

function setCrop(id: string, crop: Crop, undoable = false) {
  const fn = (q: Project) => ({ ...q, clips: q.clips.map((c) => (c.id === id ? { ...c, crop } : c)) });
  if (undoable) setProject(fn); else updateProject(fn);
}

/** Largest crop of display ratio `r` (w/h) inside the picture, centered on the current crop. */
function cropForRatio(cur: Crop, U: Box, r: number | null): Crop {
  if (r === null) return cur;
  let fw = 1, fh = U.w / (r * U.h);
  if (fh > 1) { fh = 1; fw = (r * U.h) / U.w; }
  const cx = (cur.l + 1 - cur.r) / 2, cy = (cur.t + 1 - cur.b) / 2;
  const l = clamp(cx - fw / 2, 0, 1 - fw), t = clamp(cy - fh / 2, 0, 1 - fh);
  return { l, t, r: 1 - l - fw, b: 1 - t - fh };
}

export function setCropRatio(r: number | null) {
  view.set({ cropRatio: r });
  const { cropping, project } = editor.get();
  const U = view.get().cropBox;
  const clip = project.clips.find((c) => c.id === cropping);
  if (!clip || !U || r === null) return;
  setCrop(clip.id, cropForRatio(clip.crop, U, r), true);
}

/**
 * Keeps crop mode running while editor.cropping is set: freezes where the whole
 * picture is drawn, tells the preview to draw it uncropped there, and cleans up.
 */
export function useCropMode() {
  const cropping = useEditor((s) => s.cropping);
  const exists = useEditor((s) => !!s.cropping && s.project.clips.some((c) => c.id === s.cropping));
  useEffect(() => {
    if (!cropping) return;
    if (!exists) { editor.set({ cropping: null }); return; }
    const s = editor.get();
    const clip = s.project.clips.find((c) => c.id === cropping);
    if (!croppable(clip)) { editor.set({ cropping: null }); return; }
    engine.pause();
    let t = s.time;
    if (t < clip.start || t >= clipEnd(clip)) { t = clip.start + 1e-3; seek(t); }
    if (!s.selection.includes(clip.id)) editor.set({ selection: [clip.id] });
    const U = uncroppedBox(clip, t, s.project.canvas, s.media);
    const media = s.media;
    view.set({ cropBox: U, cropBefore: clip.crop ?? DEFAULT_CROP, cropRatio: null });
    engine.setPreviewOverride((p) => showUncropped(p, cropping, U, media));
    return () => {
      engine.setPreviewOverride(null);
      view.set({ cropBox: null, cropBefore: null });
    };
  }, [cropping, exists]);
}

type Edge = 'move' | 'l' | 'r' | 't' | 'b' | 'tl' | 'tr' | 'bl' | 'br';

/** The whole picture with the area outside the crop darkened, plus edge and corner handles. */
export function CropOverlay({ scale }: { scale: number }) {
  const cropping = useEditor((s) => s.cropping);
  const clip = useEditor((s) => s.project.clips.find((c) => c.id === s.cropping));
  const U = useView((s) => s.cropBox);
  const ratio = useView((s) => s.cropRatio);
  if (!cropping || !clip || !U) return null;
  const cr = clip.crop ?? DEFAULT_CROP;

  const start = (e: React.PointerEvent, edge: Edge) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const el = (e.currentTarget as HTMLElement).closest('.crop-layer')!;
    const q0 = toLocal(U, canvasPoint(e, el, scale));
    const c0 = { ...cr };
    const fw0 = 1 - c0.l - c0.r, fh0 = 1 - c0.t - c0.b;
    const k = ratio === null ? null : U.w / (ratio * U.h); // fh per unit fw
    dragGesture((ev) => {
      const q = toLocal(U, canvasPoint(ev, el, scale));
      let { l, t, r, b } = c0;
      if (edge === 'move') {
        l = clamp(c0.l + q.x - q0.x, 0, 1 - fw0);
        t = clamp(c0.t + q.y - q0.y, 0, 1 - fh0);
        r = 1 - l - fw0;
        b = 1 - t - fh0;
      } else if (k !== null && edge.length === 2) {
        // Locked ratio: the opposite corner stays put.
        const ax = edge.includes('l') ? 1 - c0.r : c0.l;
        const ay = edge.includes('t') ? 1 - c0.b : c0.t;
        let fw = Math.max(Math.abs(q.x - ax), Math.abs(q.y - ay) / k, MIN);
        const maxW = edge.includes('l') ? ax : 1 - ax;
        const maxH = edge.includes('t') ? ay : 1 - ay;
        fw = Math.min(fw, maxW, maxH / k);
        const fh = fw * k;
        if (edge.includes('l')) { l = ax - fw; r = 1 - ax; } else { l = ax; r = 1 - ax - fw; }
        if (edge.includes('t')) { t = ay - fh; b = 1 - ay; } else { t = ay; b = 1 - ay - fh; }
      } else {
        if (edge.includes('l')) l = clamp(q.x, 0, 1 - c0.r - MIN);
        if (edge.includes('r')) r = clamp(1 - q.x, 0, 1 - c0.l - MIN);
        if (edge.includes('t')) t = clamp(q.y, 0, 1 - c0.b - MIN);
        if (edge.includes('b')) b = clamp(1 - q.y, 0, 1 - c0.t - MIN);
      }
      const round = (v: number) => Math.round(clamp(v, 0, 1) * 10000) / 10000;
      setCrop(clip.id, { l: round(l), t: round(t), r: round(r), b: round(b) });
    });
  };

  const pct = (v: number) => `${v * 100}%`;
  const locked = ratio !== null;
  return (
    <div className="crop-layer" onPointerDown={(e) => e.stopPropagation()}>
      <div
        className="crop-picture"
        style={{ left: (U.cx - U.w / 2) * scale, top: (U.cy - U.h / 2) * scale, width: U.w * scale, height: U.h * scale, transform: `rotate(${U.rot}deg)` }}
      >
        <div className="crop-shade">
          <div className="crop-hole" style={{ left: pct(cr.l), top: pct(cr.t), right: pct(cr.r), bottom: pct(cr.b) }} />
        </div>
        <div className="crop-rect" style={{ left: pct(cr.l), top: pct(cr.t), right: pct(cr.r), bottom: pct(cr.b) }} onPointerDown={(e) => start(e, 'move')}>
          <i className="crop-third v1" /><i className="crop-third v2" /><i className="crop-third h1" /><i className="crop-third h2" />
          {!locked && (['l', 'r', 't', 'b'] as const).map((k) => <span key={k} className={'crop-edge ' + k} onPointerDown={(e) => start(e, k)} />)}
          {(['tl', 'tr', 'bl', 'br'] as const).map((k) => <span key={k} className={'crop-corner ' + k} onPointerDown={(e) => start(e, k)} />)}
        </div>
      </div>
    </div>
  );
}

const RATIOS: { label: string; value: number | null | 'orig' }[] = [
  { label: 'Free', value: null },
  { label: 'Original', value: 'orig' },
  { label: '16:9', value: 16 / 9 },
  { label: '9:16', value: 9 / 16 },
  { label: '1:1', value: 1 },
  { label: '4:5', value: 4 / 5 },
];

/** Floating Done / Reset bar under the picture while cropping. */
export function CropBar() {
  const cropping = useEditor((s) => s.cropping);
  const ratio = useView((s) => s.cropRatio);
  const U = useView((s) => s.cropBox);
  useEffect(() => {
    if (!cropping) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return;
      if (e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); finishCrop(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); cancelCrop(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [cropping]);
  if (!cropping || !U) return null;
  const orig = U.w / U.h;
  const isOn = (v: number | null | 'orig') => (v === 'orig' ? ratio !== null && Math.abs(ratio - orig) < 1e-6 : v === ratio);
  return (
    <div className="crop-bar" onPointerDown={(e) => e.stopPropagation()}>
      <div className="crop-ratios">
        {RATIOS.map((r) => (
          <button key={r.label} className={isOn(r.value) ? 'on' : ''} onClick={() => setCropRatio(r.value === 'orig' ? orig : r.value)}>{r.label}</button>
        ))}
      </div>
      <span className="tl-sep" />
      <button className="btn ghost sm" onClick={() => { const id = editor.get().cropping; if (id) setCrop(id, DEFAULT_CROP, true); view.set({ cropRatio: null }); }} title="Show the whole picture"><RotateCcw size={13} /> Reset</button>
      <button className="btn ghost sm" onClick={cancelCrop} title="Cancel (Esc)"><X size={13} /> Cancel</button>
      <button className="btn primary sm" onClick={finishCrop} title="Done (Enter)"><Check size={13} /> Done</button>
    </div>
  );
}
