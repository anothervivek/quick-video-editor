import { Maximize, Crop as CropIcon, FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw, LocateFixed } from 'lucide-react';
import { editor, useEditor } from '../../lib/editor';
import { updateClip } from '../../lib/actions';
import { BLEND_MODES } from '../../lib/renderer';
import { BlendMode, Clip, Crop, DEFAULT_CROP, EchoCopies } from '../../lib/project';
import { dropKeyframes } from '../../lib/anim';
import { needsMatte } from '../../lib/matte';
import { ColorField, Section, Slider, Switch } from '../Controls';
import { KfSlider, KeyframeStrip, setValuesNow, valueAt, localTime } from './keyframes';
import { UpscaleSection } from './Upscale';
import { StabilizeSection } from './Stabilize';
import { BackgroundSection } from './Background';
import { startCrop } from '../viewer/CropOverlay';
import { ReframeSection, TrackSection } from './VisionSections';

const pct = (v: number) => `${v.toFixed(1)}%`;
const toPct: [(v: number) => number, (n: number) => number] = [(v) => Math.round(v * 1000) / 10, (n) => n / 100];
export const TRANSFORM_PATHS = ['x', 'y', 'scale', 'rotation', 'opacity'];

/** Position, size, rotation, flip and fit. Used by visual clips and by text (shared with the text agent). */
export function TransformSection({ clip }: { clip: Clip }) {
  const media = clip.kind === 'video' || clip.kind === 'image';
  const dirty = clip.x !== 0.5 || clip.y !== 0.5 || clip.scale !== 100 || clip.rotation !== 0 || clip.flipH || clip.flipV || ['x', 'y', 'scale', 'rotation'].some((p) => clip.kf?.[p]?.length);
  const turn = (d: number) => setValuesNow(clip.id, { rotation: ((valueAt(clip, 'rotation', localTime(clip, editor.get().time)) + d + 540) % 360) - 180 });
  const reset = () => {
    const kf = { ...clip.kf };
    for (const p of ['x', 'y', 'scale', 'rotation']) delete kf[p];
    updateClip(clip.id, { x: 0.5, y: 0.5, scale: 100, rotation: 0, flipH: false, flipV: false, kf });
  };
  return (
    <Section id="clip-transform" title="Transform" dirty={dirty} onReset={reset}>
      <KfSlider clip={clip} path="x" label="Position X" min={-50} max={150} step={0.1} defaultValue={50} view={toPct} format={pct} />
      <KfSlider clip={clip} path="y" label="Position Y" min={-50} max={150} step={0.1} defaultValue={50} view={toPct} format={pct} />
      <KfSlider clip={clip} path="scale" label="Scale" min={5} max={400} defaultValue={100} format={(v) => `${Math.round(v)}%`} />
      <KfSlider clip={clip} path="rotation" label="Rotation" min={-180} max={180} defaultValue={0} format={(v) => `${Math.round(v)}°`} />
      <div className="tool-row">
        {media ? (
          <>
            <button className={'tool-btn' + (clip.fit === 'contain' ? ' on' : '')} onClick={() => updateClip(clip.id, { fit: 'contain' })} title="Show the whole picture inside the canvas"><Maximize size={15} /><span>Fit</span></button>
            <button className={'tool-btn' + (clip.fit === 'cover' ? ' on' : '')} onClick={() => updateClip(clip.id, { fit: 'cover' })} title="Fill the canvas, cutting off the edges"><CropIcon size={15} /><span>Fill</span></button>
          </>
        ) : (
          <>
            <button className="tool-btn" onClick={() => turn(-90)} title="Rotate 90° left"><RotateCcw size={15} /><span>Left</span></button>
            <button className="tool-btn" onClick={() => turn(90)} title="Rotate 90° right"><RotateCw size={15} /><span>Right</span></button>
          </>
        )}
        <button className={'tool-btn' + (clip.flipH ? ' on' : '')} onClick={() => updateClip(clip.id, { flipH: !clip.flipH })} title="Mirror left to right"><FlipHorizontal2 size={15} /><span>Flip H</span></button>
        <button className={'tool-btn' + (clip.flipV ? ' on' : '')} onClick={() => updateClip(clip.id, { flipV: !clip.flipV })} title="Turn upside down"><FlipVertical2 size={15} /><span>Flip V</span></button>
      </div>
      <Slider label="Motion blur" value={Math.round((clip.shutter ?? 0) * 100)} min={0} max={100} defaultValue={0} onChange={(v) => updateClip(clip.id, { shutter: v ? v / 100 : undefined }, `shutter:${clip.id}`)} format={(v) => (v ? `${Math.round(v)}%` : 'Off')} />
      <div title="Goes on mirrored past its edges, so a pan, zoom, turn or shake never shows an empty border"><Switch label="Mirror past the edges" checked={!!clip.mirrorEdges} onChange={(on) => updateClip(clip.id, { mirrorEdges: on || undefined })} /></div>
      <button className="btn ghost sm" onClick={() => setValuesNow(clip.id, { x: 0.5, y: 0.5 })} title="Move the layer to the middle of the canvas"><LocateFixed size={13} /> Center on canvas</button>
    </Section>
  );
}

/** Ghosts that follow the clip. */
export function EchoSection({ clip }: { clip: Clip }) {
  const e = clip.echo;
  const set = (patch: Partial<EchoCopies>, drag?: string) => updateClip(clip.id, { echo: { count: 5, delay: 0.08, ...e, ...patch } }, drag && `echo:${clip.id}:${drag}`);
  const off = () => updateClip(clip.id, { echo: undefined });
  return (
    <Section id="clip-echo" title="Echo copies" dirty={!!e} onReset={off} defaultOpen={!!e}>
      <Switch label="Copies that follow" checked={!!e} onChange={(on) => (on ? set({}) : off())} />
      {e && <>
        <Slider label="Copies" value={e.count} min={1} max={12} defaultValue={5} onChange={(count) => set({ count: Math.round(count) }, 'count')} format={(v) => `${Math.round(v)}`} />
        <Slider label="Delay" value={e.delay} min={0.02} max={0.5} step={0.01} defaultValue={0.08} onChange={(delay) => set({ delay }, 'delay')} format={(v) => `${v.toFixed(2)} s`} />
        <Slider label="Fade" value={e.fade ?? 80} min={0} max={100} defaultValue={80} onChange={(fade) => set({ fade }, 'fade')} format={(v) => `${Math.round(v)}%`} />
        <Slider label="Size" value={e.size ?? 100} min={70} max={130} defaultValue={100} onChange={(size) => set({ size }, 'size')} format={(v) => `${Math.round(v)}%`} />
        <Switch label="Glow (adds light)" checked={!!e.glow} onChange={(glow) => set({ glow })} />
        <Switch label="One color" checked={!!e.color} onChange={(on) => set({ color: on ? '#ff7a1a' : undefined })} />
        {e.color && <ColorField label="Color" value={e.color} onChange={(color) => set({ color }, 'color')} />}
      </>}
    </Section>
  );
}

/** The clip moves as if a hand held the camera. */
export function ShakeSection({ clip }: { clip: Clip }) {
  const s = clip.shake;
  const off = () => updateClip(clip.id, { shake: undefined, kf: dropKeyframes(clip.kf, 'shake') });
  const start = () => updateClip(clip.id, { shake: { strength: 30, speed: 8, rotation: 20, fade: 0 }, mirrorEdges: clip.mirrorEdges ?? ((clip.kind === 'video' || clip.kind === 'image') && !needsMatte(clip) ? true : undefined) });
  const slider = (key: 'strength' | 'rotation', label: string, def: number) => (
    <KfSlider clip={clip} path={`shake.${key}`} label={label} min={0} max={100} defaultValue={def} format={(v) => `${Math.round(v)}%`} />
  );
  return (
    <Section id="clip-shake" title="Camera shake" dirty={!!s} onReset={off} defaultOpen={!!s}>
      <Switch label="Shake" checked={!!s} onChange={(on) => (on ? start() : off())} />
      {s && <>
        {slider('strength', 'Strength', 30)}
        <Slider label="Speed" value={s.speed} min={0.5} max={30} step={0.5} defaultValue={8} onChange={(speed) => updateClip(clip.id, { shake: { ...s, speed } }, `shake:${clip.id}:speed`)} format={(v) => `${v.toFixed(1)} per s`} />
        {slider('rotation', 'Rotation', 20)}
        <div title="Calms down toward the end of the clip"><Slider label="Fade" value={s.fade ?? 0} min={0} max={100} defaultValue={0} onChange={(fade) => updateClip(clip.id, { shake: { ...s, fade } }, `shake:${clip.id}:fade`)} format={(v) => `${Math.round(v)}%`} /></div>
      </>}
    </Section>
  );
}

/** Opacity and blend mode. */
export function BlendSection({ clip }: { clip: Clip }) {
  const dirty = clip.opacity !== 100 || clip.blend !== 'normal' || !!clip.kf?.opacity?.length;
  const reset = () => { const kf = { ...clip.kf }; delete kf.opacity; updateClip(clip.id, { opacity: 100, blend: 'normal', kf }); };
  return (
    <Section id="clip-blend" title="Opacity & blend" dirty={dirty} onReset={reset}>
      <KfSlider clip={clip} path="opacity" label="Opacity" min={0} max={100} defaultValue={100} format={(v) => `${Math.round(v)}%`} />
      <BlendPicker value={clip.blend} onChange={(blend) => updateClip(clip.id, { blend })} />
    </Section>
  );
}

export function BlendPicker({ value, onChange }: { value: BlendMode; onChange: (b: BlendMode) => void }) {
  return (
    <div className="field-row">
      <span>Blend</span>
      <select className="select" value={value} onChange={(e) => onChange(e.target.value as BlendMode)} title="How this layer mixes with the layers below it">
        {BLEND_MODES.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}
      </select>
    </div>
  );
}

// ---------------------------------------------------------------- crop

const RATIOS: { id: string; label: string; r: number | null }[] = [
  { id: 'free', label: 'Free', r: null },
  { id: '16:9', label: '16:9', r: 16 / 9 },
  { id: '9:16', label: '9:16', r: 9 / 16 },
  { id: '1:1', label: '1:1', r: 1 },
  { id: '4:5', label: '4:5', r: 4 / 5 },
  { id: '4:3', label: '4:3', r: 4 / 3 },
];

export function CropSection({ clip }: { clip: Clip }) {
  const item = useEditor((s) => s.media.find((m) => m.name === clip.media));
  const sw = item?.width || 16, sh = item?.height || 9;
  const c = clip.crop ?? DEFAULT_CROP;
  const dirty = c.l + c.t + c.r + c.b > 0;
  const vis = ((1 - c.l - c.r) * sw) / Math.max(1e-6, (1 - c.t - c.b) * sh);
  const active = dirty ? RATIOS.find((r) => r.r && Math.abs(r.r - vis) / r.r < 0.01)?.id ?? 'free' : 'free';
  const set = (patch: Partial<Crop>) => {
    const n = { ...c, ...patch };
    // Keep at least 5% of the picture on each axis.
    if (n.l + n.r > 0.95) { if ('l' in patch) n.l = 0.95 - n.r; else n.r = 0.95 - n.l; }
    if (n.t + n.b > 0.95) { if ('t' in patch) n.t = 0.95 - n.b; else n.b = 0.95 - n.t; }
    updateClip(clip.id, { crop: n });
  };
  const ratio = (r: number | null) => {
    if (!r) return;
    const f = r / (sw / sh);
    updateClip(clip.id, { crop: f < 1 ? { l: (1 - f) / 2, r: (1 - f) / 2, t: 0, b: 0 } : { l: 0, r: 0, t: (1 - 1 / f) / 2, b: (1 - 1 / f) / 2 } });
  };
  const slider = (k: keyof Crop, label: string) => (
    <Slider label={label} value={Math.round(c[k] * 1000) / 10} min={0} max={90} step={0.5} defaultValue={0} onChange={(v) => set({ [k]: v / 100 })} format={pct} />
  );
  return (
    <Section id="clip-crop" title="Crop" defaultOpen={false} dirty={dirty} onReset={() => updateClip(clip.id, { crop: DEFAULT_CROP })}>
      <div className="ratio-chips">
        {RATIOS.map((r) => (
          <button key={r.id} className={active === r.id ? 'on' : ''} onClick={() => ratio(r.r)} title={r.r ? `Crop to ${r.label}, centered` : 'Crop each side freely'}>
            {r.r ? <i className="ratio-box" style={{ width: r.r >= 1 ? 14 : 14 * r.r, height: r.r >= 1 ? 14 / r.r : 14 }} /> : <i className="ratio-box free" />}
            <span>{r.label}</span>
          </button>
        ))}
      </div>
      <div className="row crop-row">
        <CropPreview crop={c} aspect={sw / sh} />
        <button className="btn sm" onClick={() => startCrop(clip.id)} title="Drag the crop edges right on the picture"><CropIcon size={13} /> Crop on the player</button>
      </div>
      <div className="grid-2">
        {slider('l', 'Left')}
        {slider('r', 'Right')}
        {slider('t', 'Top')}
        {slider('b', 'Bottom')}
      </div>
    </Section>
  );
}

/** A small diagram of what's kept. */
function CropPreview({ crop, aspect }: { crop: Crop; aspect: number }) {
  const W = 120, H = Math.round(W / Math.max(0.3, Math.min(3, aspect)));
  return (
    <div className="crop-preview" style={{ width: W, height: H }}>
      <i style={{ left: `${crop.l * 100}%`, right: `${crop.r * 100}%`, top: `${crop.t * 100}%`, bottom: `${crop.b * 100}%` }} />
    </div>
  );
}

// ---------------------------------------------------------------- tab

export function BasicTab({ clip }: { clip: Clip }) {
  const media = clip.kind === 'video' || clip.kind === 'image';
  return (
    <>
      <KeyframeStrip clip={clip} paths={TRANSFORM_PATHS} />
      <TransformSection clip={clip} />
      <BlendSection clip={clip} />
      <ShakeSection clip={clip} />
      <EchoSection clip={clip} />
      {media && <ReframeSection clip={clip} />}
      <TrackSection clip={clip} />
      {media && <CropSection clip={clip} />}
      {clip.kind === 'video' && <StabilizeSection clip={clip} />}
      {media && <UpscaleSection clip={clip} />}
      {media && <BackgroundSection id="clip-canvas-bg" defaultOpen={false} />}
    </>
  );
}
