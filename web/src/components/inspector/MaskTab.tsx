import { ReactNode } from 'react';
import { useEditor } from '../../lib/editor';
import { updateClip } from '../../lib/actions';
import { Clip, DEFAULT_MASK, Mask, MaskShape } from '../../lib/project';
import { Section, Slider, Switch } from '../Controls';
import { KeyframeButton, KeyframeStrip, KfSlider, Keyed, useKeyframed } from './keyframes';

const SHAPES: { value: MaskShape; label: string; icon: ReactNode }[] = [
  { value: 'none', label: 'None', icon: <path d="M5 5l14 14" /> },
  { value: 'linear', label: 'Split', icon: <><rect x="4" y="4" width="16" height="16" rx="2" strokeOpacity={0.35} /><path d="M4 13h16" /><path d="M4 13h16v5a2 2 0 01-2 2H6a2 2 0 01-2-2z" fill="currentColor" fillOpacity={0.35} stroke="none" /></> },
  { value: 'mirror', label: 'Band', icon: <><rect x="4" y="4" width="16" height="16" rx="2" strokeOpacity={0.35} /><path d="M4 9h16v6H4z" fill="currentColor" fillOpacity={0.35} /></> },
  { value: 'circle', label: 'Circle', icon: <circle cx="12" cy="12" r="7.5" fill="currentColor" fillOpacity={0.35} /> },
  { value: 'rect', label: 'Rectangle', icon: <rect x="4.5" y="6.5" width="15" height="11" rx="2.5" fill="currentColor" fillOpacity={0.35} /> },
  { value: 'heart', label: 'Heart', icon: <path d="M12 19.5s-7.5-4.6-7.5-9.6A4 4 0 0112 7.6a4 4 0 017.5 2.3c0 5-7.5 9.6-7.5 9.6z" fill="currentColor" fillOpacity={0.35} /> },
  { value: 'star', label: 'Star', icon: <path d="M12 3.8l2.5 5.3 5.7.7-4.2 3.9 1.1 5.7L12 16.6l-5.1 2.8 1.1-5.7-4.2-3.9 5.7-.7z" fill="currentColor" fillOpacity={0.35} strokeLinejoin="round" /> },
];

export const MASK_PATHS = ['mask.cx', 'mask.cy', 'mask.w', 'mask.h', 'mask.rot', 'mask.feather', 'mask.round'];
const toPct: [(v: number) => number, (n: number) => number] = [(v) => Math.round(v * 1000) / 10, (n) => n / 100];
const pct = (v: number) => `${v.toFixed(1)}%`;

export function MaskTab({ clip }: { clip: Clip }) {
  const m = clip.mask ?? DEFAULT_MASK;
  const item = useEditor((s) => s.media.find((x) => x.name === clip.media));
  const aspect = item?.width && item.height ? item.width / item.height : clip.kind === 'video' || clip.kind === 'image' ? 16 / 9 : 1;
  const set = (patch: Partial<Mask>) => updateClip(clip.id, { mask: { ...m, ...patch } });

  const pick = (shape: MaskShape) => {
    if (shape === m.shape) return;
    const base: Partial<Mask> = { shape };
    if (m.shape === 'none') {
      // Sensible starting sizes: round shapes look round on non-square layers.
      if (shape === 'circle' || shape === 'heart' || shape === 'star') Object.assign(base, { w: Math.min(0.9, 0.55 / aspect), h: 0.55 });
      if (shape === 'rect') Object.assign(base, { w: 0.6, h: 0.6 });
      if (shape === 'mirror') Object.assign(base, { h: 0.35 });
    }
    set(base);
  };

  const reset = () => {
    const kf = { ...clip.kf };
    for (const p of MASK_PATHS) delete kf[p];
    updateClip(clip.id, { mask: DEFAULT_MASK, kf });
  };

  const s = m.shape;
  return (
    <>
      <div className="shape-grid">
        {SHAPES.map((x) => (
          <button key={x.value} className={'shape-card' + (s === x.value ? ' on' : '')} onClick={() => pick(x.value)} title={x.label}>
            <svg viewBox="0 0 24 24" width={22} height={22} fill="none" stroke="currentColor" strokeWidth={1.5}>{x.icon}</svg>
            <span>{x.label}</span>
          </button>
        ))}
      </div>
      {s === 'none' ? (
        <p className="hint">Pick a shape to show only part of this layer. Masks follow the layer when it moves, and every setting can be keyframed.</p>
      ) : (
        <>
          <KeyframeStrip clip={clip} paths={MASK_PATHS} title="Mask keyframes" />
          <Section id="mask-shape" title="Shape" dirty={JSON.stringify({ ...m, shape: 'none' }) !== JSON.stringify(DEFAULT_MASK)} onReset={reset}>
            <KfSlider clip={clip} path="mask.cx" label="Position X" min={-50} max={150} step={0.1} defaultValue={50} view={toPct} format={pct} />
            <KfSlider clip={clip} path="mask.cy" label="Position Y" min={-50} max={150} step={0.1} defaultValue={50} view={toPct} format={pct} />
            {(s === 'circle' || s === 'rect') && (
              <>
                <KfSlider clip={clip} path="mask.w" label="Width" min={1} max={200} step={0.5} defaultValue={50} view={toPct} format={pct} />
                <KfSlider clip={clip} path="mask.h" label="Height" min={1} max={200} step={0.5} defaultValue={50} view={toPct} format={pct} />
              </>
            )}
            {(s === 'heart' || s === 'star') && <SizeSlider clip={clip} />}
            {s === 'mirror' && <KfSlider clip={clip} path="mask.h" label="Band width" min={1} max={200} step={0.5} defaultValue={50} view={toPct} format={pct} />}
            <KfSlider clip={clip} path="mask.rot" label="Rotation" min={-180} max={180} defaultValue={0} format={(v) => `${Math.round(v)}°`} />
            {s === 'rect' && <KfSlider clip={clip} path="mask.round" label="Roundness" min={0} max={100} defaultValue={0} format={(v) => `${Math.round(v)}%`} />}
          </Section>
          <Section id="mask-edge" title="Edge">
            <KfSlider clip={clip} path="mask.feather" label="Feather" min={0} max={100} defaultValue={0} format={(v) => `${Math.round(v)}`} />
            <label className="switch-row">
              <span>Invert<span className="dim small sub">Show the outside instead</span></span>
              <Switch checked={m.invert} onChange={(invert) => set({ invert })} label="Invert mask" />
            </label>
          </Section>
        </>
      )}
    </>
  );
}

/** Heart and star use one size (width and height move together, keyframes too). */
function SizeSlider({ clip }: { clip: Clip }) {
  const w = useKeyframed(clip, 'mask.w');
  const h = useKeyframed(clip, 'mask.h');
  const size = Math.min(w.value, h.value);
  const both: Keyed = {
    ...w,
    keyed: w.keyed || h.keyed,
    onKey: w.onKey || h.onKey,
    set: (v) => { w.set(v); h.set(v); },
    toggle: () => {
      // Keep the two in step: both get a keyframe, or both lose it.
      if (w.onKey !== h.onKey) { if (!w.onKey) w.toggle(); if (!h.onKey) h.toggle(); return; }
      w.toggle(); h.toggle();
    },
  };
  return (
    <Slider
      label="Size"
      value={Math.round(size * 1000) / 10}
      min={1}
      max={200}
      step={0.5}
      defaultValue={50}
      keyed={both.keyed}
      onChange={(v) => both.set(v / 100)}
      format={pct}
      extra={<KeyframeButton k={both} label="size" />}
    />
  );
}
