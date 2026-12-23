import { CopyCheck, RotateCcw } from 'lucide-react';
import { useEditor, editor, setProject, toast } from '../../lib/editor';
import { updateClip } from '../../lib/actions';
import { Clip, ClipAdjust, DEFAULT_ADJUST } from '../../lib/project';
import { Section, Slider } from '../Controls';
import { KfSlider, KeyframeStrip } from './keyframes';
import { CurvesSection, HslSection, WheelsSection } from '../color/GradeControls';
import { OneClickColor } from '../color/OneClickColor';
import { PanelScopes } from '../color/ScopesPanel';

type Num = 'brightness' | 'contrast' | 'saturation' | 'exposure' | 'temperature' | 'tint' | 'highlights' | 'shadows' | 'vibrance' | 'hue' | 'sharpen' | 'fade' | 'vignette' | 'whites' | 'blacks';
const isDefault = (a: ClipAdjust) => JSON.stringify({ ...DEFAULT_ADJUST, ...a }) === JSON.stringify(DEFAULT_ADJUST);
const kfPath = (k: Num) => `adjust.${k}`;
const groupDirty = (c: Clip, a: ClipAdjust, keys: Num[]) => keys.some((k) => (a[k] ?? 0) !== DEFAULT_ADJUST[k] || !!c.kf?.[kfPath(k)]?.length);

const LIGHT: Num[] = ['exposure', 'brightness', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'];
const COLOR: Num[] = ['temperature', 'tint', 'hue', 'saturation', 'vibrance'];
const FINISH: Num[] = ['fade', 'vignette'];

/** "This clip" vs "Whole edit": the per-clip adjustments live here, the edit-wide look in the Color tab. */
export function ScopeSwitch({ scope }: { scope: 'clip' | 'edit' }) {
  return (
    <div className="scope-switch" role="tablist">
      <button className={scope === 'clip' ? 'on' : ''} onClick={() => editor.set({ rightTab: 'clip' })}>
        <b>This clip</b><span>Only the selected clip</span>
      </button>
      <button className={scope === 'edit' ? 'on' : ''} onClick={() => editor.set({ rightTab: 'color' })}>
        <b>Whole edit</b><span>One look for everything</span>
      </button>
    </div>
  );
}

export function AdjustTab({ clip }: { clip: Clip }) {
  const a = { ...DEFAULT_ADJUST, ...clip.adjust };
  const set = (patch: Partial<ClipAdjust>) => updateClip(clip.id, { adjust: { ...a, ...patch } }, `adjust:${clip.id}`);
  // Resetting a group also drops its keyframes.
  const reset = (keys: Num[]) => {
    const kf = { ...clip.kf };
    for (const k of keys) delete kf[kfPath(k)];
    updateClip(clip.id, { kf, adjust: { ...a, ...Object.fromEntries(keys.map((k) => [k, DEFAULT_ADJUST[k]])) } }, `adjust:${clip.id}`);
  };
  const s = (k: Num, label: string, opts: { min?: number; max?: number; format?: (v: number) => string; display?: [(v: number) => number, (n: number) => number] } = {}) => (
    <KfSlider key={k} clip={clip} path={kfPath(k)} label={label} min={opts.min ?? -100} max={opts.max ?? 100} defaultValue={0} format={opts.format} display={opts.display} />
  );
  const others = useEditor((st) => st.project.clips.filter((c) => c.id !== clip.id && (c.kind === 'video' || c.kind === 'image')).length);

  const applyAll = () => {
    setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.kind === 'video' || c.kind === 'image' ? { ...c, adjust: a } : c)) }));
    if (Object.keys(clip.kf ?? {}).some((k) => k.startsWith('adjust.'))) toast('Copied the base values; keyframes stay on this clip');
    toast(`Applied to ${others + 1} clips`);
  };

  return (
    <>
      <PanelScopes />
      <ScopeSwitch scope="clip" />
      <OneClickColor ids={[clip.id]} />
      <ClipFilter clip={clip} />
      <Section id="adj-light" title="Light" dirty={groupDirty(clip, a, LIGHT)} onReset={() => reset(LIGHT)}>
        {s('exposure', 'Exposure', { format: (v) => (v / 50).toFixed(2) + ' EV', display: [(v) => v / 50, (n) => n * 50] })}
        {s('brightness', 'Brightness')}
        {s('contrast', 'Contrast')}
        {s('highlights', 'Highlights')}
        {s('shadows', 'Shadows')}
        {s('whites', 'Whites')}
        {s('blacks', 'Blacks')}
      </Section>
      <Section id="adj-color" title="Color" dirty={groupDirty(clip, a, COLOR)} onReset={() => reset(COLOR)}>
        {s('temperature', 'Temperature')}
        {s('tint', 'Tint')}
        {s('hue', 'Hue', { min: -180, max: 180, format: (v) => `${Math.round(v)}°` })}
        {s('saturation', 'Saturation')}
        {s('vibrance', 'Vibrance')}
      </Section>
      <Section id="adj-finish" title="Finish" dirty={groupDirty(clip, a, FINISH)} onReset={() => reset(FINISH)}>
        {s('fade', 'Fade', { min: 0 })}
        {s('vignette', 'Vignette', { min: 0 })}
      </Section>
      <CurvesSection id="adj-curves" value={a.curves} onChange={(curves) => set({ curves })} />
      <WheelsSection id="adj-wheels" value={a.wheels} onChange={(wheels) => set({ wheels })} />
      <HslSection id="adj-hsl" value={a.hsl} onChange={(hsl) => set({ hsl })} />
      <KeyframeStrip clip={clip} paths={[...LIGHT, ...COLOR, ...FINISH].map(kfPath)} title="Adjustment keyframes" />
      <div className="row adj-actions">
        <button className="btn sm grow" onClick={applyAll} disabled={!others} title="Give every video and photo clip these adjustments"><CopyCheck size={13} /> Apply to all clips</button>
        <button className="btn sm ghost" onClick={() => updateClip(clip.id, { adjust: DEFAULT_ADJUST, kf: Object.fromEntries(Object.entries(clip.kf ?? {}).filter(([k]) => !k.startsWith('adjust.'))) })} disabled={isDefault(a) && !Object.keys(clip.kf ?? {}).some((k) => k.startsWith('adjust.'))}><RotateCcw size={13} /> Reset</button>
      </div>
    </>
  );
}

/** A readable card label from a LUT file name: no extension, separators as spaces, no decoration characters. */
function lutLabel(name: string) {
  const t = name.replace(/\.(cube|3dl|png|jpe?g)$/i, '').replace(/[_]+/g, ' ').replace(/[✿★☆♥❤]/g, '').replace(/\s+/g, ' ').trim();
  return t || name;
}

/** A filter (LUT) for this clip only. */
function ClipFilter({ clip }: { clip: Clip }) {
  const luts = useEditor((s) => s.luts);
  const info = useEditor((s) => s.lutInfo);
  const a = clip.adjust ?? DEFAULT_ADJUST;
  const set = (lut: Partial<ClipAdjust['lut']>) => updateClip(clip.id, { adjust: { ...a, lut: { ...a.lut, ...lut } } }, `adjust:${clip.id}`);
  return (
    <Section id="adj-filter" title="Filter" dirty={!!a.lut.id} onReset={() => set({ id: null, intensity: 100 })} right={a.lut.id ? <span className="dim small ellipsis">{luts.find((l) => l.id === a.lut.id)?.name}</span> : undefined}>
      <div className="clip-luts">
        <button className={'clip-lut' + (!a.lut.id ? ' on' : '')} onClick={() => set({ id: null })} title="No filter">
          <span className="clip-lut-thumb">{info['']?.thumb && <img src={info[''].thumb} alt="" />}</span>
          <span className="clip-lut-name">None</span>
        </button>
        {luts.map((l) => {
          const i = info[l.id];
          return (
            <button key={l.id} className={'clip-lut' + (a.lut.id === l.id ? ' on' : '') + (i?.error ? ' bad' : '')} disabled={!!i?.error} onClick={() => set({ id: l.id })} title={l.name}>
              <span className="clip-lut-thumb">{i?.thumb && <img src={i.thumb} alt="" />}</span>
              <span className="clip-lut-name">{lutLabel(l.name)}</span>
            </button>
          );
        })}
      </div>
      {!luts.length && <p className="hint">No filters yet. Add LUT files in Filters on the left.</p>}
      {a.lut.id && <Slider label="Strength" value={a.lut.intensity} min={0} max={100} defaultValue={100} onChange={(intensity) => set({ intensity })} format={(v) => `${Math.round(v)}%`} />}
    </Section>
  );
}
