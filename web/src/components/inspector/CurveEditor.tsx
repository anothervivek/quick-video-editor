// Keyframe curve editor: a graph of one keyframed property (value over clip
// time) with draggable keyframes and bezier easing handles. Opened from a
// KeyframeStrip in the inspector; shown over the editor in a portal.
//
//   drag a point          move the keyframe in time and value (Shift: one axis)
//   drag a handle         shape the easing to the next keyframe (becomes 'custom')
//   drag empty space      pan;  wheel zooms time, Alt/Shift + wheel zooms value
//   double-click          add a keyframe;  Delete removes the selected ones
//   Snap                  times to frames / the playhead, values to other keys, handles to flat

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Magnet, Maximize2, Trash2, X as Close, ZoomIn, ZoomOut } from 'lucide-react';
import { editor, setProject, useEditor } from '../../lib/editor';
import { seek } from '../../lib/actions';
import { EASE_BEZIER, keyBezier, keyframeValue } from '../../lib/anim';
import { Bezier, Clip, Ease, Keyframe, clipDur } from '../../lib/project';
import { insertKey, mediaLength, remapOff, withTimeKeys } from '../../lib/time-remap';
import { useDialog } from '../focus';
import { patchPath } from './keyframes';
import './CurveEditor.css';
import { BAR, beatStep, beatsIn } from '../../lib/fx/beats';
import { snapBeats } from '../../lib/fx/beat-view';

// ---------------------------------------------------------------- property names and units

const NAMES: Record<string, string> = {
  x: 'Position X', y: 'Position Y', scale: 'Scale', rotation: 'Rotation', opacity: 'Opacity', volume: 'Volume', time: 'Source time',
  'mask.cx': 'Mask X', 'mask.cy': 'Mask Y', 'mask.w': 'Mask width', 'mask.h': 'Mask height', 'mask.rot': 'Mask rotation',
  'mask.feather': 'Mask feather', 'mask.round': 'Mask corners',
};
export function propName(path: string): string {
  const band = /^audio\.fx\.\d+\.params\.([fgq])(\d)$/.exec(path); // the equalizer's
  if (band) return `Band ${band[2]} ${{ f: 'frequency', g: 'gain', q: 'width' }[band[1]]}`;
  if (NAMES[path]) return NAMES[path];
  const last = path.split('.').pop() ?? path;
  return last.charAt(0).toUpperCase() + last.slice(1).replace(/([A-Z])/g, ' $1').toLowerCase();
}
/** Fractions of the canvas / layer are shown as %. */
const PCT = new Set(['x', 'y', 'mask.cx', 'mask.cy', 'mask.w', 'mask.h']);
const viewK = (path: string) => (PCT.has(path) ? 100 : 1);
const unit = (path: string) => (PCT.has(path) || path === 'scale' || path === 'opacity' || path === 'volume' ? '%' : path.endsWith('rotation') || path.endsWith('.rot') ? '°' : path === 'time' ? ' s' : '');

const COLORS = ['#20d0da', '#ffb340', '#ff6b9a', '#8ad46b', '#b58cff', '#5ab0ff', '#ffd60a', '#ff8a5c'];

/** Easing presets for the selected segments. Our names. */
const PRESETS: { id: string; label: string; ease: Ease; bez?: Bezier }[] = [
  { id: 'linear', label: 'Linear', ease: 'linear' },
  { id: 'inout', label: 'Smooth', ease: 'inout' },
  { id: 'in', label: 'Ease in', ease: 'in' },
  { id: 'out', label: 'Ease out', ease: 'out' },
  { id: 'glide', label: 'Glide', ease: 'custom', bez: [0.16, 1, 0.3, 1] },
  { id: 'snap', label: 'Snap', ease: 'custom', bez: [0.85, 0, 0.15, 1] },
  { id: 'overshoot', label: 'Overshoot', ease: 'custom', bez: [0.34, 1.56, 0.64, 1] },
  { id: 'windup', label: 'Wind-up', ease: 'custom', bez: [0.36, 0, 0.66, -0.56] },
  { id: 'hold', label: 'Hold', ease: 'hold' },
];

const sameBez = (a?: Bezier, b?: Bezier) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) < 1e-3);
function presetOf(k: Keyframe): string | null {
  if (k.ease !== 'custom') return k.ease;
  return PRESETS.find((p) => p.bez && sameBez(p.bez, k.bez))?.id ?? null;
}

// ---------------------------------------------------------------- geometry

interface View { t0: number; t1: number; v0: number; v1: number }
const PAD = { l: 52, r: 16, t: 14, b: 26 };

function niceStep(range: number, px: number, minPx: number) {
  const raw = (range / Math.max(1, px)) * minPx;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (p * m >= raw) return p * m;
  return p * 10;
}

/** Value range that shows every key and the curve between them (overshoot included). */
function fitValues(keys: Keyframe[]): [number, number] {
  let lo = Infinity, hi = -Infinity;
  const n = 24;
  for (let i = 0; i < keys.length; i++) {
    lo = Math.min(lo, keys[i].v); hi = Math.max(hi, keys[i].v);
    if (i < keys.length - 1) {
      for (let j = 1; j < n; j++) {
        const t = keys[i].t + ((keys[i + 1].t - keys[i].t) * j) / n;
        const v = keyframeValue(keys, t);
        lo = Math.min(lo, v); hi = Math.max(hi, v);
      }
    }
  }
  if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
  if (hi - lo < 1e-6) { const m = Math.max(Math.abs(lo) * 0.25, 0.05); lo -= m; hi += m; }
  const pad = (hi - lo) * 0.14;
  return [lo - pad, hi + pad];
}

/** The clip, and the keys before its start and after its end (they count in its transitions, and come back when it is made longer). */
function spanOf(c: Clip | undefined, keys: Keyframe[]) {
  const d = c ? clipDur(c) : 1;
  const a = Math.min(0, keys[0]?.t ?? 0), b = Math.max(d, keys[keys.length - 1]?.t ?? 0);
  return { a, b, t0: a - (b - a) * 0.04, t1: b + (b - a) * 0.04 };
}

// ---------------------------------------------------------------- editor

type Drag =
  | { kind: 'key'; ids: number[]; start: Keyframe[]; px: number; py: number; axis: 'x' | 'y' | null }
  | { kind: 'handle'; seg: number; which: 1 | 2 }
  | { kind: 'pan'; px: number; py: number; view: View }
  | { kind: 'scrub' };

export function CurveEditor({ clipId, paths, title, onClose }: { clipId: string; paths: string[]; title: string; onClose: () => void }) {
  const clip = useEditor((s) => s.project.clips.find((c) => c.id === clipId));
  const time = useEditor((s) => s.time);
  const fps = useEditor((s) => s.project.canvas.fps) || 30;
  const beat = useEditor((s) => s.project.canvas.beat);
  const keyed = clip ? paths.filter((p) => (clip.kf?.[p]?.length ?? 0) > 0) : [];
  const [path, setPath] = useState(() => keyed[0] ?? paths[0]);
  const active = keyed.includes(path) ? path : keyed[0] ?? path;
  const keys: Keyframe[] = clip?.kf?.[active] ?? [];
  const dur = clip ? clipDur(clip) : 1;
  const [sel, setSel] = useState<number[]>([]);
  const [snap, setSnap] = useState(() => localStorage.getItem('qve.curve.snap') !== '0');
  const [size, setSize] = useState({ w: 720, h: 360 });
  const [view, setView] = useState<View>(() => { const { t0, t1 } = spanOf(clip, keys); return { t0, t1, ...vr(fitValues(keys)) }; });
  const [hover, setHover] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useDialog(dialog, onClose);
  const k = viewK(active);
  const u = unit(active);

  function vr([v0, v1]: [number, number]) { return { v0, v1 }; }

  useEffect(() => { localStorage.setItem('qve.curve.snap', snap ? '1' : '0'); }, [snap]);
  useEffect(() => { setSel([]); fit(); }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setSize({ w: Math.max(200, el.clientWidth), h: Math.max(160, el.clientHeight) });
    measure(); // before it is first seen: the points must not move away from a quick click
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keyboard: Delete removes the selected keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select')) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length) { e.preventDefault(); e.stopPropagation(); removeKeys(sel); }
      else if (e.key === 'f' || e.key === 'F') { e.stopPropagation(); fit(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  // ---- mapping
  const W = size.w, H = size.h;
  const gw = W - PAD.l - PAD.r, gh = H - PAD.t - PAD.b;
  const X = (t: number) => PAD.l + ((t - view.t0) / (view.t1 - view.t0)) * gw;
  const Y = (v: number) => PAD.t + (1 - (v - view.v0) / (view.v1 - view.v0)) * gh;
  const T = (x: number) => view.t0 + ((x - PAD.l) / gw) * (view.t1 - view.t0);
  const V = (y: number) => view.v0 + (1 - (y - PAD.t) / gh) * (view.v1 - view.v0);
  const local = clip ? time - clip.start : 0;
  const span = spanOf(clip, keys);

  function fit() {
    const c = editor.get().project.clips.find((x) => x.id === clipId);
    const ks = c?.kf?.[active] ?? [];
    const { t0, t1 } = spanOf(c, ks);
    setView({ t0, t1, ...vr(fitValues(ks)) });
  }

  // ---- writes
  const latest = (): Clip | undefined => editor.get().project.clips.find((c) => c.id === clipId);
  function writeKeys(next: Keyframe[], key?: string) {
    setProject((p) => ({
      ...p,
      clips: p.clips.map((c) => {
        if (c.id !== clipId) return c;
        if (active === 'time') return withTimeKeys(c, next.map((q) => ({ ...q, v: Math.max(0, Math.min(mediaLength(c), q.v)) })));
        const kf = { ...c.kf };
        if (next.length) kf[active] = next;
        else delete kf[active];
        return { ...c, kf };
      }),
    }), key);
  }
  function removeKeys(ids: number[]) {
    const c = latest();
    if (!c) return;
    const ks = c.kf?.[active] ?? [];
    const next = ks.filter((_, i) => !ids.includes(i));
    if (!next.length) {
      if (active === 'time') { // back to a constant speed
        setProject((p) => ({ ...p, clips: p.clips.map((x) => (x.id === clipId ? remapOff(x, mediaLength(x)) : x)) }));
        return onClose();
      }
      // The last keyframe gone: its value stays as the property's base value.
      const v = ks[ks.length - 1]?.v ?? 0;
      const kf = { ...c.kf };
      delete kf[active];
      setProject((p) => ({ ...p, clips: p.clips.map((x) => (x.id === clipId ? { ...x, kf, ...patchPath(x, active, v) } : x)) }));
    } else writeKeys(next);
    setSel([]);
  }
  function setEase(ids: number[], ease: Ease, bez?: Bezier) {
    const ks = latest()?.kf?.[active] ?? [];
    writeKeys(ks.map((kk, i) => {
      if (!ids.includes(i)) return kk;
      const { bez: _b, ...rest } = kk;
      return ease === 'custom' ? { ...rest, ease, bez: bez ? [...bez] as Bezier : EASE_BEZIER.linear } : { ...rest, ease };
    }));
  }

  // ---- snapping
  const frame = 1 / fps;
  const snapT = (t: number, ignore: number[]) => {
    let out = Math.round(t / frame) * frame;
    if (!snap) return out;
    const tol = ((view.t1 - view.t0) / gw) * 7;
    const targets = [local, 0, dur, ...snapBeats(editor.get().project, clip!.start + view.t0, clip!.start + view.t1).map((b) => b - clip!.start), ...keys.filter((_, i) => !ignore.includes(i)).map((x) => x.t)];
    for (const s of targets) if (Math.abs(s - t) < tol) { out = s; break; }
    return out;
  };
  const snapV = (v: number, ignore: number[]) => {
    if (!snap) return v;
    const tol = ((view.v1 - view.v0) / gh) * 7;
    const targets = [0, ...keys.filter((_, i) => !ignore.includes(i)).map((x) => x.v)];
    for (const s of targets) if (Math.abs(s - v) < tol) return s;
    // Round to a sensible step of the visible range.
    const step = niceStep(view.v1 - view.v0, gh, 4) / 10;
    return Math.round(v / step) * step;
  };

  // ---- pointer handling
  const point = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onKeyDown = (e: React.PointerEvent, i: number) => {
    e.stopPropagation();
    const ids = e.shiftKey ? (sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i]) : sel.includes(i) ? sel : [i];
    setSel(ids);
    const p = point(e);
    drag.current = { kind: 'key', ids, start: keys.map((x) => ({ ...x })), px: p.x, py: p.y, axis: null };
    (e.target as Element).setPointerCapture(e.pointerId);
  };
  const onHandleDown = (e: React.PointerEvent, seg: number, which: 1 | 2) => {
    e.stopPropagation();
    setSel([seg]);
    drag.current = { kind: 'handle', seg, which };
    (e.target as Element).setPointerCapture(e.pointerId);
  };
  const onBgDown = (e: React.PointerEvent) => {
    const p = point(e);
    if (p.y > H - PAD.b) {
      drag.current = { kind: 'scrub' };
      if (clip) seek(Math.max(0, clip.start + Math.max(span.a, Math.min(span.b, T(p.x)))));
    } else {
      if (!e.shiftKey) setSel([]);
      drag.current = { kind: 'pan', px: p.x, py: p.y, view };
    }
    (e.target as Element).setPointerCapture(e.pointerId);
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = point(e);
    if (d.kind === 'pan') {
      const dt = ((p.x - d.px) / gw) * (d.view.t1 - d.view.t0);
      const dv = ((p.y - d.py) / gh) * (d.view.v1 - d.view.v0);
      setView({ t0: d.view.t0 - dt, t1: d.view.t1 - dt, v0: d.view.v0 + dv, v1: d.view.v1 + dv });
    } else if (d.kind === 'scrub') {
      if (clip) seek(Math.max(0, clip.start + Math.max(span.a, Math.min(span.b, T(p.x)))));
    } else if (d.kind === 'key') {
      let dx = p.x - d.px, dy = p.y - d.py;
      if (e.shiftKey) {
        d.axis ??= Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
        if (d.axis === 'x') dy = 0; else dx = 0;
      } else d.axis = null;
      const dt = (dx / gw) * (view.t1 - view.t0);
      const dv = -(dy / gh) * (view.v1 - view.v0);
      const lead = d.ids[0];
      // Snap the grabbed key; the others move by the same amount.
      const a = d.start[lead];
      const nt = dx === 0 ? a.t : snapT(a.t + dt, d.ids);
      const nv = dy === 0 ? a.v : snapV(a.v + dv, d.ids);
      let st = nt - a.t;
      const sv = nv - a.v;
      // Keys keep their order: moved keys stay between their unmoved neighbours (a frame apart) and inside the clip, or as far outside as they were.
      let lo = -Infinity, hi = Infinity;
      for (const i of d.ids) {
        const t = d.start[i].t;
        let L = -1, R = -1;
        for (let j = i - 1; j >= 0; j--) if (!d.ids.includes(j)) { L = j; break; }
        for (let j = i + 1; j < d.start.length; j++) if (!d.ids.includes(j)) { R = j; break; }
        lo = Math.max(lo, (L >= 0 ? d.start[L].t + frame : Math.min(0, t)) - t);
        hi = Math.min(hi, (R >= 0 ? d.start[R].t - frame : Math.max(dur, t)) - t);
      }
      st = Math.max(lo, Math.min(hi, st));
      const next = d.start.map((kk, i) => (d.ids.includes(i) ? { ...kk, t: +(kk.t + st).toFixed(4), v: kk.v + sv } : kk));
      writeKeys(next, `curve:${clipId}:${active}`);
    } else if (d.kind === 'handle') {
      const a = keys[d.seg], b = keys[d.seg + 1];
      if (!a || !b) return;
      const bez = [...(keyBezier(a) ?? EASE_BEZIER.linear)] as Bezier;
      let hx = (T(p.x) - a.t) / Math.max(1e-6, b.t - a.t);
      const dvv = b.v - a.v;
      let hy = Math.abs(dvv) > 1e-9 ? (V(p.y) - a.v) / dvv : bez[d.which === 1 ? 1 : 3];
      hx = Math.max(0, Math.min(1, hx));
      hy = Math.max(-1.5, Math.min(2.5, hy));
      if (snap) {
        const tol = 7 / Math.max(1, Math.abs(Y(b.v) - Y(a.v)));
        if (Math.abs(hy - (d.which === 1 ? 0 : 1)) < tol) hy = d.which === 1 ? 0 : 1;
        else if (Math.abs(hy - (d.which === 1 ? 1 : 0)) < tol) hy = d.which === 1 ? 1 : 0;
      }
      if (d.which === 1) { bez[0] = hx; bez[1] = hy; } else { bez[2] = hx; bez[3] = hy; }
      const r = (v: number) => Math.round(v * 1000) / 1000;
      writeKeys(keys.map((kk, i) => (i === d.seg ? { ...kk, ease: 'custom' as const, bez: bez.map(r) as Bezier } : kk)), `curve:${clipId}:${active}:h`);
    }
  };
  const onUp = () => { drag.current = null; };

  const onWheel = (e: React.WheelEvent) => {
    const p = point(e);
    const f = Math.exp(Math.sign(e.deltaY) * Math.min(0.25, Math.abs(e.deltaY) / 400));
    if (e.altKey || e.shiftKey) {
      const v = V(p.y);
      setView((w) => ({ ...w, v0: v - (v - w.v0) * f, v1: v + (w.v1 - v) * f }));
    } else {
      const t = T(p.x);
      setView((w) => ({ ...w, t0: t - (t - w.t0) * f, t1: t + (w.t1 - t) * f }));
    }
  };

  const onDouble = (e: React.MouseEvent) => {
    const p = point(e);
    if (p.y > H - PAD.b || !clip) return;
    const t = Math.max(span.a, Math.min(span.b, snapT(T(p.x), [])));
    if (keys.some((x) => Math.abs(x.t - t) < frame / 2)) return;
    // Near the curve: a key on the curve (shape kept); elsewhere: where you clicked.
    const onCurve = keys.length ? keyframeValue(keys, t) : V(p.y);
    const v = Math.abs(Y(onCurve) - p.y) < 10 ? onCurve : snapV(V(p.y), []);
    const prev = [...keys].reverse().find((x) => x.t < t);
    // Source time runs on through a key put on its line.
    const next = active === 'time' && v === onCurve ? insertKey(keys, t) : [...keys, { t, v, ease: prev?.ease === 'hold' ? 'hold' as const : 'inout' as const }].sort((a, b) => a.t - b.t);
    writeKeys(next);
    setSel([next.findIndex((x) => x.t === t)]);
  };

  const zoom = (f: number) => setView((w) => {
    const tc = (w.t0 + w.t1) / 2, vc = (w.v0 + w.v1) / 2;
    return { t0: tc - ((w.t1 - w.t0) / 2) * f, t1: tc + ((w.t1 - w.t0) / 2) * f, v0: vc - ((w.v1 - w.v0) / 2) * f, v1: vc + ((w.v1 - w.v0) / 2) * f };
  });

  // ---- drawing
  const grid = useMemo(() => {
    const ts = niceStep(view.t1 - view.t0, gw, 70);
    const vs = niceStep(view.v1 - view.v0, gh, 40);
    const tl: number[] = [], vl: number[] = [];
    for (let t = Math.ceil(view.t0 / ts) * ts; t <= view.t1; t += ts) tl.push(+t.toFixed(6));
    for (let v = Math.ceil(view.v0 / vs) * vs; v <= view.v1; v += vs) vl.push(+v.toFixed(6));
    return { tl, vl, ts, vs };
  }, [view, gw, gh]);

  const curvePath = useMemo(() => {
    if (!keys.length) return '';
    let d = '';
    const x0 = Math.max(PAD.l, X(Math.min(0, keys[0].t))), x1 = Math.min(W - PAD.r, X(Math.max(dur, keys[keys.length - 1].t)));
    for (let x = x0; x <= x1 + 0.5; x += 2) {
      const t = T(Math.min(x, x1));
      d += `${d ? 'L' : 'M'}${Math.min(x, x1).toFixed(1)},${Y(keyframeValue(keys, t)).toFixed(1)}`;
    }
    return d;
  }, [keys, view, size]); // eslint-disable-line react-hooks/exhaustive-deps

  const outside = (t: number) => t < -frame / 2 || t > dur + frame / 2;
  const fmtV = (v: number) => {
    const r = Math.abs(grid.vs * k) < 1 ? 2 : Math.abs(grid.vs * k) < 10 ? 1 : 0;
    return (v * k).toFixed(r);
  };
  const fmtT = (t: number) => (grid.ts < 0.1 ? t.toFixed(2) : grid.ts < 1 ? t.toFixed(1) : t.toFixed(0)) + 's';

  const selKey = sel.length === 1 ? keys[sel[0]] : null;
  const selPreset = sel.length ? (() => { const ps = new Set(sel.filter((i) => i < keys.length - 1).map((i) => presetOf(keys[i]))); return ps.size === 1 ? [...ps][0] : null; })() : null;
  const segSel = sel.filter((i) => i < keys.length - 1);

  if (!clip) return null;

  const content = (
    <div className="curve-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="curve-modal" ref={dialog} role="dialog" aria-modal="true" aria-label="Keyframe curves" tabIndex={-1}>
        <header className="curve-head">
          <div className="curve-title">
            <b>{title}</b>
            <span className="dim small">Graph of each property over the clip. Drag points and handles to shape the motion.</span>
          </div>
          <button className="icon-btn" onClick={onClose} title="Close (Esc)"><Close size={16} /></button>
        </header>
        <div className="curve-main">
          <aside className="curve-props">
            {paths.filter((p) => keyed.includes(p)).map((p) => (
              <button key={p} className={'curve-prop' + (p === active ? ' on' : '')} onClick={() => setPath(p)}>
                <i style={{ background: COLORS[paths.indexOf(p) % COLORS.length] }} />
                <span>{propName(p)}</span>
                <span className="dim small num">{clip.kf[p].length}</span>
              </button>
            ))}
            <p className="hint curve-help">
              Drag points to change time and value; hold Shift for one direction.
              Drag the round handles to shape the easing.
              Double-click to add a point. Wheel zooms time, Alt + wheel zooms values.
            </p>
          </aside>
          <div className="curve-graph" ref={boxRef}>
            <svg
              ref={svgRef}
              width={W}
              height={H}
              onPointerDown={onBgDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onWheel={onWheel}
              onDoubleClick={onDouble}
            >
              <defs>
                <clipPath id="curve-clip"><rect x={PAD.l} y={PAD.t} width={gw} height={gh} /></clipPath>
              </defs>
              {/* clip span */}
              <rect className="curve-span" x={Math.max(PAD.l, X(0))} y={PAD.t} width={Math.max(0, Math.min(W - PAD.r, X(dur)) - Math.max(PAD.l, X(0)))} height={gh} />
              {grid.tl.map((t) => <line key={'t' + t} className="curve-grid" x1={X(t)} x2={X(t)} y1={PAD.t} y2={H - PAD.b} />)}
              {beat && beatsIn(beat, clip.start + view.t0, clip.start + view.t1, beatStep(beat, gw / (view.t1 - view.t0), 7)).map((b) => (
                <line key={'b' + b.n} className={'curve-beat' + (b.n % BAR ? '' : ' major')} x1={X(b.t - clip.start)} x2={X(b.t - clip.start)} y1={PAD.t} y2={H - PAD.b} />
              ))}
              {grid.vl.map((v) => <line key={'v' + v} className={'curve-grid' + (Math.abs(v) < 1e-9 ? ' zero' : '')} x1={PAD.l} x2={W - PAD.r} y1={Y(v)} y2={Y(v)} />)}
              {grid.vl.map((v) => <text key={'vl' + v} className="curve-label" x={PAD.l - 6} y={Y(v) + 3} textAnchor="end">{fmtV(v)}{u}</text>)}
              <rect className="curve-ruler" x={PAD.l} y={H - PAD.b} width={gw} height={PAD.b} />
              {grid.tl.map((t) => <text key={'tl' + t} className="curve-label" x={X(t)} y={H - 9} textAnchor="middle">{fmtT(t)}</text>)}
              <g clipPath="url(#curve-clip)">
                <path className="curve-line" d={curvePath} style={{ stroke: COLORS[paths.indexOf(active) % COLORS.length] }} />
                {/* handles */}
                {keys.slice(0, -1).map((a, i) => {
                  const b = keys[i + 1];
                  const bz = keyBezier(a);
                  if (!bz) return null;
                  const show = !sel.length || sel.includes(i) || sel.includes(i + 1);
                  if (!show) return null;
                  const flat = Math.abs(b.v - a.v) < 1e-9;
                  const h1 = { x: X(a.t + bz[0] * (b.t - a.t)), y: Y(a.v + bz[1] * (b.v - a.v)) };
                  const h2 = { x: X(a.t + bz[2] * (b.t - a.t)), y: Y(a.v + bz[3] * (b.v - a.v)) };
                  return (
                    <g key={'h' + i} className={'curve-handles' + (flat ? ' flat' : '')}>
                      <line x1={X(a.t)} y1={Y(a.v)} x2={h1.x} y2={h1.y} />
                      <line x1={X(b.t)} y1={Y(b.v)} x2={h2.x} y2={h2.y} />
                      <circle cx={h1.x} cy={h1.y} r={5} onPointerDown={(e) => onHandleDown(e, i, 1)} onPointerEnter={() => setHover(`Easing out of point ${i + 1}`)} onPointerLeave={() => setHover(null)} />
                      <circle cx={h2.x} cy={h2.y} r={5} onPointerDown={(e) => onHandleDown(e, i, 2)} onPointerEnter={() => setHover(`Easing into point ${i + 2}`)} onPointerLeave={() => setHover(null)} />
                    </g>
                  );
                })}
                {keys.map((kk, i) => (
                  <rect
                    key={'k' + i}
                    className={'curve-key' + (sel.includes(i) ? ' on' : '') + (kk.ease === 'hold' ? ' hold' : '') + (outside(kk.t) ? ' outside' : '')}
                    x={X(kk.t) - 5.5}
                    y={Y(kk.v) - 5.5}
                    width={11}
                    height={11}
                    transform={`rotate(45 ${X(kk.t)} ${Y(kk.v)})`}
                    onPointerDown={(e) => onKeyDown(e, i)}
                    onPointerEnter={() => setHover(`${(kk.v * k).toFixed(2)}${u} at ${kk.t.toFixed(2)} s${outside(kk.t) ? (kk.t < 0 ? ', before the clip' : ', after the clip') : ''}`)}
                    onPointerLeave={() => setHover(null)}
                  />
                ))}
              </g>
              {/* outside the clip */}
              {([[view.t0, 0], [dur, view.t1]] as const).map(([a, b], i) => { const x0 = Math.max(PAD.l, X(a)), x1 = Math.min(W - PAD.r, X(b)); return x1 > x0 && <rect key={'o' + i} className="curve-outside" x={x0} y={PAD.t} width={x1 - x0} height={gh} />; })}
              {/* playhead */}
              {local >= span.a && local <= span.b && (
                <g className="curve-head-line">
                  <line x1={X(local)} x2={X(local)} y1={PAD.t} y2={H - PAD.b} />
                  <path d={`M${X(local) - 5},${H - PAD.b} l5,6 l5,-6z`} />
                </g>
              )}
              {hover && <text className="curve-tip" x={W - PAD.r - 6} y={PAD.t + 14} textAnchor="end">{hover}</text>}
            </svg>
          </div>
        </div>
        <footer className="curve-foot">
          <div className="curve-eases">
            <span className="dim small">{segSel.length ? 'Easing to the next point' : 'Select a point to set its easing'}</span>
            <div className="curve-ease-opts">
              {PRESETS.map((p) => (
                <button key={p.id} disabled={!segSel.length} className={selPreset === p.id ? 'on' : ''} onClick={() => setEase(segSel, p.ease, p.bez)} title={p.label}>
                  <PresetIcon ease={p.ease} bez={p.bez} />
                  <span>{p.label}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="curve-tools">
            {selKey && (
              <div className="curve-fields">
                <label>Time <input type="number" step={frame} value={+selKey.t.toFixed(3)} onChange={(e) => {
                  const t = Number(e.target.value);
                  if (!Number.isFinite(t) || keys.some((x, i) => i !== sel[0] && Math.abs(x.t - t) < frame / 2)) return;
                  const next = keys.map((x, i) => (i === sel[0] ? { ...x, t } : x)).sort((a, b) => a.t - b.t);
                  writeKeys(next, `curve:${clipId}:t`);
                  setSel([next.findIndex((x) => x.t === t)]);
                }} /> s</label>
                <label>Value <input type="number" value={+(selKey.v * k).toFixed(3)} onChange={(e) => {
                  const v = Number(e.target.value) / k;
                  if (Number.isFinite(v)) writeKeys(keys.map((x, i) => (i === sel[0] ? { ...x, v } : x)), `curve:${clipId}:v`);
                }} /> {u}</label>
                {selKey.ease === 'custom' && selKey.bez && <span className="dim small num">({selKey.bez.map((v) => v.toFixed(2)).join(', ')})</span>}
              </div>
            )}
            <span className="grow" />
            <button className={'btn sm' + (snap ? ' on' : '')} onClick={() => setSnap(!snap)} title="Snap to frames, the playhead, other points and flat handles"><Magnet size={13} /> Snap</button>
            <button className="btn sm" onClick={() => zoom(0.8)} title="Zoom in" aria-label="Zoom in"><ZoomIn size={13} /></button>
            <button className="btn sm" onClick={() => zoom(1.25)} title="Zoom out"><ZoomOut size={13} /></button>
            <button className="btn sm" onClick={fit} title="Fit the curve (F)"><Maximize2 size={13} /> Fit</button>
            <button className="btn sm" disabled={!sel.length} onClick={() => removeKeys(sel)} title="Delete the selected points (Delete)"><Trash2 size={13} /></button>
          </div>
        </footer>
      </div>
    </div>
  );
  return createPortal(content, document.body);
}

function PresetIcon({ ease, bez }: { ease: Ease; bez?: Bezier }) {
  let d = '';
  if (ease === 'hold') d = 'M3,19 L19,19 L19,3';
  else {
    const b = ease === 'custom' ? bez! : EASE_BEZIER[ease as keyof typeof EASE_BEZIER];
    // Map overshooting handles into the icon box.
    const ys = [0, b[1], b[3], 1];
    const lo = Math.min(...ys), hi = Math.max(...ys);
    const m = (y: number) => 19 - ((y - lo) / (hi - lo || 1)) * 16;
    d = `M3,${m(0)} C${3 + b[0] * 16},${m(b[1])} ${3 + b[2] * 16},${m(b[3])} 19,${m(1)}`;
  }
  return <svg viewBox="0 0 22 22" width={20} height={20}><path d={d} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" /></svg>;
}
