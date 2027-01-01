import { useState } from 'react';
import { ChevronLeft, ChevronRight, Spline } from 'lucide-react';
import { useEditor } from '../../lib/editor';
import { EASES, ease as easeFn } from '../../lib/anim';
import { updateClip } from '../../lib/actions';
import { Bezier, Clip, Ease, clipDur } from '../../lib/project';
import { CurveEditor } from './CurveEditor';
import { Slider } from '../Controls';
import { Keyed, localTime, seekTo, useKeyframed } from './keyframes';
import './inspector.css';
import './CurveEditor.css';

/** Diamond that adds/removes a keyframe at the playhead, with jump arrows once the property is keyframed. */
export function KeyframeButton({ k, label }: { k: Keyed; label?: string }) {
  const what = label ? ` for ${label}` : '';
  return (
    <span className="kf-btns">
      {k.keyed && (
        <button className="kf-jump" disabled={k.prev === null} onClick={() => seekTo(k.prev)} title="Previous keyframe">
          <ChevronLeft size={12} />
        </button>
      )}
      <button
        className={'kf-diamond' + (k.onKey ? ' on' : k.keyed ? ' keyed' : '')}
        onClick={k.toggle}
        title={k.onKey ? `Remove the keyframe${what} at the playhead` : `Add a keyframe${what} at the playhead`}
        aria-pressed={k.onKey}
      >
        <svg viewBox="0 0 12 12" width={11} height={11}><path d="M6 1l5 5-5 5-5-5z" /></svg>
      </button>
      {k.keyed && (
        <button className="kf-jump" disabled={k.next === null} onClick={() => seekTo(k.next)} title="Next keyframe">
          <ChevronRight size={12} />
        </button>
      )}
    </span>
  );
}

interface KfSliderProps {
  clip: Clip;
  path: string;
  label: string;
  min: number;
  max: number;
  step?: number;
  /** Default in slider units. */
  defaultValue?: number;
  format?: (v: number) => string;
  /** Stored value -> slider value, and back (e.g. 0..1 -> %). */
  view?: [(v: number) => number, (n: number) => number];
  display?: [(v: number) => number, (n: number) => number];
}

/** A Slider for a keyframeable clip property. */
export function KfSlider({ clip, path, label, min, max, step, defaultValue, format, view, display }: KfSliderProps) {
  const [to, from] = view ?? [(v: number) => v, (n: number) => n];
  const k = useKeyframed(clip, path, defaultValue === undefined ? 0 : from(defaultValue));
  return (
    <Slider
      label={label}
      value={to(k.value)}
      min={min}
      max={max}
      step={step}
      defaultValue={defaultValue}
      format={format}
      display={display}
      keyed={k.keyed}
      onChange={(v) => k.set(from(v))}
      extra={<KeyframeButton k={k} label={label.toLowerCase()} />}
    />
  );
}

/**
 * A compact overview of a clip's keyframes on the given properties: a mini
 * lane with every keyframe (click to jump), the playhead, and the easing of
 * the keyframes at the playhead.
 */
export function KeyframeStrip({ clip, paths, title = 'Keyframes' }: { clip: Clip; paths: string[]; title?: string }) {
  const time = useEditor((s) => (paths.some((p) => clip.kf?.[p]?.length) ? s.time : 0));
  const fps = useEditor((s) => s.project.canvas.fps) || 30;
  const [curves, setCurves] = useState(false);
  const dur = clipDur(clip);
  const times = new Map<number, number>(); // rounded t -> t
  for (const p of paths) for (const k of clip.kf?.[p] ?? []) times.set(Math.round(k.t * fps), k.t);
  if (!times.size) return null;
  const sorted = [...times.values()].sort((a, b) => a - b);
  const local = localTime(clip, time, paths[0]);
  const half = 0.5 / fps;
  const here = paths.flatMap((p) => (clip.kf?.[p] ?? []).filter((k) => Math.abs(k.t - local) < half).map((k) => ({ p, k })));
  const ease = here[0]?.k.ease ?? null;
  const bez = here[0]?.k.bez;
  const prev = [...sorted].reverse().find((t) => t < local - half);
  const next = sorted.find((t) => t > local + half);
  const setEase = (e: Ease) => {
    const kf = { ...clip.kf };
    for (const p of paths) if (kf[p]) kf[p] = kf[p].map((k) => { if (Math.abs(k.t - local) >= half) return k; const { bez: _b, ...rest } = k; return { ...rest, ease: e }; });
    updateKf(clip, kf);
  };
  const pct = (t: number) => `${dur > 0 ? Math.max(0, Math.min(100, (t / dur) * 100)) : 0}%`;
  return (
    <div className="kf-strip">
      <div className="row space">
        <span className="kf-strip-title">{title}</span>
        <span className="row" style={{ gap: 2 }}>
          <button className="kf-curve-btn" onClick={() => setCurves(true)} title="Open the curve editor: drag keyframes and easing handles on a graph"><Spline size={12} /> Curves</button>
          <button className="kf-jump" disabled={prev === undefined} onClick={() => seekTo(prev === undefined ? null : clip.start + prev)} title="Previous keyframe"><ChevronLeft size={13} /></button>
          <span className="dim small num">{sorted.length}</span>
          <button className="kf-jump" disabled={next === undefined} onClick={() => seekTo(next === undefined ? null : clip.start + next)} title="Next keyframe"><ChevronRight size={13} /></button>
        </span>
      </div>
      <div className="kf-lane">
        <i className="kf-lane-line" />
        {time >= clip.start && time <= clip.start + dur && <i className="kf-lane-head" style={{ left: pct(local) }} />}
        {sorted.map((t) => (
          <button
            key={t}
            className={'kf-dot' + (Math.abs(t - local) < half ? ' on' : '')}
            style={{ left: pct(t) }}
            onClick={() => seekTo(clip.start + t)}
            title={`Keyframe at ${t.toFixed(2)} s`}
          />
        ))}
      </div>
      {ease ? (
        <div className="kf-ease">
          <span className="dim small">Motion to the next keyframe</span>
          <div className="kf-ease-opts">
            {EASES.map((e) => (
              <button key={e.value} className={ease === e.value ? 'on' : ''} onClick={() => setEase(e.value)} title={e.label}>
                <EaseIcon e={e.value} />
                <span>{e.label}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <span className="hint inline">Move the playhead onto a keyframe to change how it moves to the next one.</span>
      )}
      {ease === 'custom' && <span className="hint inline">Custom curve <EaseIcon e="custom" bez={bez} />. Pick a preset to replace it, or edit it in Curves.</span>}
      {curves && <CurveEditor clipId={clip.id} paths={paths} title={`${title} · curves`} onClose={() => setCurves(false)} />}
    </div>
  );
}

function updateKf(clip: Clip, kf: Clip['kf']) { updateClip(clip.id, { kf }); }

/** Tiny graph of an easing curve. */
export function EaseIcon({ e, bez }: { e: Ease; bez?: Bezier }) {
  let d = '';
  for (let i = 0; i <= 16; i++) {
    const x = i / 16;
    const y = e === 'hold' ? (i === 16 ? 1 : 0) : Math.max(-0.1, Math.min(1.1, easeFn(e, x, bez)));
    d += `${i ? 'L' : 'M'}${(2 + x * 16).toFixed(1)},${(18 - y * 16).toFixed(1)}`;
  }
  if (e === 'hold') d = 'M2,18 L18,18 L18,2';
  return <svg viewBox="0 0 20 20" width={18} height={18}><path d={d} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" /></svg>;
}
