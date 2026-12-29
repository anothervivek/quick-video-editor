// Time remap (Speed tab): which moment of the source shows when, as a graph of keys. Docs: docs/FX.md, kf.time.

import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Diamond, Snowflake, Spline, Trash2 } from 'lucide-react';
import { editor, setProject, useEditor } from '../../lib/editor';
import { sourceSpan, sourceTimeAt, speedAt } from '../../lib/anim';
import { Bezier, Clip, Ease, Keyframe, clipDur } from '../../lib/project';
import { addTimeKey, insertKey, mediaLength, playFrom, remapOff, withTimeKeys } from '../../lib/time-remap';
import { Section } from '../Controls';
import { CurveEditor } from './CurveEditor';
import { localTime } from './keyframes';

const W = 280, H = 140;
const EASES: { label: string; ease: Ease; bez?: Bezier }[] = [
  { label: 'Linear', ease: 'linear' }, { label: 'Smooth', ease: 'inout' }, { label: 'Ease in', ease: 'in' }, { label: 'Ease out', ease: 'out' },
  { label: 'Snap', ease: 'custom', bez: [0.85, 0, 0.15, 1] }, { label: 'Hold', ease: 'hold' },
];

/** Change a clip's time keys as one undo step (`key`: drags melt into one). */
export function editTime(id: string, change: (c: Clip, max: number) => Clip, key?: string) {
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? change(c, mediaLength(c)) : c)) }), key);
}

/** The speed at the playhead: "2×", "−1×" backwards, "held". */
export function SpeedNow({ clip }: { clip: Clip }) {
  const local = useEditor((s) => localTime(clip, s.time));
  const v = speedAt(clip, Math.min(local, clipDur(clip) - 1e-3));
  return <>{Math.abs(v) < 0.005 ? 'held' : `${v < 0 ? '−' : ''}${+Math.abs(v).toFixed(2)}×`}</>;
}

export function TimeRemapSection({ clip }: { clip: Clip }) {
  const time = useEditor((s) => s.time);
  const fps = useEditor((s) => s.project.canvas.fps) || 30;
  const plot = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [held, setHeld] = useState<{ lo: number; hi: number } | null>(null); // the scale stays put during a drag
  const [curves, setCurves] = useState(false);
  const keys = clip.kf.time, dur = clipDur(clip), max = mediaLength(clip), half = 0.5 / fps;
  const local = localTime(clip, time), inside = time >= clip.start - half && time <= clip.start + dur + half;
  const span = sourceSpan(clip), pad = Math.max(0.25, (span.to - span.from) * 0.12);
  const { lo, hi } = held ?? { lo: Math.max(0, span.from - pad), hi: Math.min(max, span.to + pad) };
  const X = (t: number) => t / dur, Y = (v: number) => 1 - (v - lo) / Math.max(1e-6, hi - lo);
  const key = sel !== null ? keys[sel] : undefined;

  const now = () => editor.get().project.clips.find((c) => c.id === clip.id) ?? clip;
  const at = () => Math.round(localTime(now(), editor.get().time) * fps) / fps;
  const point = (e: { clientX: number; clientY: number }) => {
    const r = plot.current!.getBoundingClientRect(), in01 = (v: number) => Math.min(1, Math.max(0, v));
    return { t: Math.min(dur, Math.round(in01((e.clientX - r.left) / r.width) * dur * fps) / fps), v: lo + (1 - in01((e.clientY - r.top) / r.height)) * (hi - lo) };
  };
  const write = (next: Keyframe[], k?: string) => editTime(clip.id, (c) => withTimeKeys(c, next), k);

  const drag = (e: React.PointerEvent, i: number) => {
    e.preventDefault();
    e.stopPropagation();
    setSel(i);
    setHeld({ lo, hi });
    const start = keys, x0 = e.clientX, y0 = e.clientY, step = `time:${clip.id}:${Date.now()}`;
    let going = false;
    const move = (ev: PointerEvent) => {
      if (!going && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 3) return;
      going = true;
      const q = point(ev);
      const L = i > 0 ? start[i - 1].t + 1 / fps : 0, R = i < start.length - 1 ? start[i + 1].t - 1 / fps : dur;
      // Shift: only the frame shown changes, not when.
      const t = ev.shiftKey || L > R ? start[i].t : Math.min(R, Math.max(L, q.t));
      write(start.map((k, j) => (j === i ? { ...k, t, v: Math.min(max, Math.max(0, q.v)) } : k)), step);
    };
    const up = () => { setHeld(null); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const remove = (i: number) => {
    setSel(null);
    if (keys.length > 1) write(keys.filter((_, j) => j !== i));
    else editTime(clip.id, remapOff);
  };
  const setEase = (i: number, { ease, bez }: (typeof EASES)[number]) => write(keys.map((k, j) => {
    if (j !== i) return k;
    const { bez: _b, ...rest } = k;
    return { ...rest, ease, ...(bez ? { bez } : {}) };
  }));

  const n = 140;
  const path = Array.from({ length: n + 1 }, (_, i) => `${i ? 'L' : 'M'}${((i / n) * W).toFixed(1)},${(Y(sourceTimeAt(clip, (dur * i) / n)) * H).toFixed(1)}`).join('');
  const from = (speed: number) => { setSel(null); editTime(clip.id, (c, m) => playFrom(c, at(), speed, m)); };

  return (
    <Section id="speed-remap" title="Time remap">
      <div className="speed-graph">
        <div className="speed-axis"><span>{hi.toFixed(1)}s</span><span>{((lo + hi) / 2).toFixed(1)}s</span><span>{lo.toFixed(1)}s</span></div>
        <div className="speed-plot" ref={plot} onDoubleClick={(e) => {
          if ((e.target as Element).classList.contains('speed-pt')) return;
          const t = point(e).t, next = insertKey(keys, t, half);
          if (next !== keys) { write(next); setSel(next.findIndex((k) => k.t === t)); }
        }}>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="speed-curve">
            {[0.25, 0.5, 0.75].map((x) => <line key={x} x1={x * W} x2={x * W} y1={0} y2={H} stroke="var(--line)" />)}
            <path d={path} fill="none" stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            {inside && <line x1={X(local) * W} x2={X(local) * W} y1={0} y2={H} stroke="#fff" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
          </svg>
          <div className="speed-points">
            {keys.map((k, i) => (k.t < -half || k.t > dur + half ? null : ( // cut off by a trim
              <i
                key={i}
                className={'speed-pt' + (i === sel ? ' on' : '')}
                style={{ left: `${X(k.t) * 100}%`, top: `${Math.min(1, Math.max(0, Y(k.v))) * 100}%` }}
                title={`${k.v.toFixed(2)} s of the source at ${k.t.toFixed(2)} s · double-click to remove`}
                onPointerDown={(e) => drag(e, i)}
                onDoubleClick={(e) => { e.stopPropagation(); remove(i); }}
              />
            )))}
            {held && key && <span className="speed-drag-val" style={{ left: `${X(key.t) * 100}%`, top: `${Y(key.v) * 100}%` }}>{key.v.toFixed(2)} s</span>}
          </div>
        </div>
      </div>
      <p className="hint">Up: later in the source. Rising plays forwards, falling backwards, flat holds. Drag keys, double-click the line to add one. The clip's own sound is silent.</p>
      {key && sel !== null && (
        <div className="row space">
          <div className="chips">
            {sel < keys.length - 1 && EASES.map((o) => (
              <button key={o.label} className={key.ease === o.ease && (!o.bez || o.bez.every((v, j) => Math.abs(v - (key.bez?.[j] ?? 9)) < 1e-3)) ? 'on' : ''} title={`${o.label}, to the next key`} onClick={() => setEase(sel, o)}>{o.label}</button>
            ))}
          </div>
          <button className="icon-btn" title="Remove this key" aria-label="Remove this key" onClick={() => remove(sel)}><Trash2 size={13} /></button>
        </div>
      )}
      <div className="remap-tools">
        <button className="btn sm" disabled={!inside} title="A key at the playhead" onClick={() => { const t = at(); editTime(clip.id, (c) => addTimeKey(c, t)); setSel(now().kf.time.findIndex((k) => Math.abs(k.t - t) < half)); }}><Diamond size={12} /> Add key</button>
        <button className="btn sm" disabled={!inside} title="Hold the frame at the playhead to the end of the clip" onClick={() => from(0)}><Snowflake size={12} /> Freeze here</button>
        <button className="btn sm" disabled={!inside} title="Play backwards from the playhead to the end of the clip" onClick={() => from(-1)}><ArrowLeft size={12} /> Backwards from here</button>
        <button className="btn sm" disabled={!inside} title="Play forwards at normal speed from the playhead to the end of the clip" onClick={() => from(1)}><ArrowRight size={12} /> Forwards from here</button>
        <button className="btn sm ghost" title="Shape the curve between keys with handles" onClick={() => setCurves(true)}><Spline size={12} /> Large graph</button>
      </div>
      {curves && <CurveEditor clipId={clip.id} paths={['time']} title="Time remap" onClose={() => setCurves(false)} />}
    </Section>
  );
}
