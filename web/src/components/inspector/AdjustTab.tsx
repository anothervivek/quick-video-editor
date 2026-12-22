import { CopyCheck, RotateCcw } from 'lucide-react';
import { useEditor, editor, setProject, toast } from '../../lib/editor';
import { updateClip } from '../../lib/actions';
import { Clip, ClipAdjust, DEFAULT_ADJUST } from '../../lib/project';
import { Section, Slider } from '../Controls';

type Num = Exclude<keyof ClipAdjust, 'lut'>;
const isDefault = (a: ClipAdjust) => JSON.stringify(a) === JSON.stringify(DEFAULT_ADJUST);
const groupDirty = (a: ClipAdjust, keys: Num[]) => keys.some((k) => a[k] !== DEFAULT_ADJUST[k]);

const LIGHT: Num[] = ['exposure', 'brightness', 'contrast', 'highlights', 'shadows'];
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
  const a = clip.adjust ?? DEFAULT_ADJUST;
  const set = (patch: Partial<ClipAdjust>) => updateClip(clip.id, { adjust: { ...a, ...patch } }, `adjust:${clip.id}`);
  const reset = (keys: Num[]) => set(Object.fromEntries(keys.map((k) => [k, DEFAULT_ADJUST[k]])) as Partial<ClipAdjust>);
  const s = (k: Num, label: string, opts: { min?: number; max?: number; format?: (v: number) => string; display?: [(v: number) => number, (n: number) => number] } = {}) => (
    <Slider key={k} label={label} value={a[k]} min={opts.min ?? -100} max={opts.max ?? 100} defaultValue={0} onChange={(v) => set({ [k]: v })} format={opts.format} display={opts.display} />
  );
  const others = useEditor((st) => st.project.clips.filter((c) => c.id !== clip.id && (c.kind === 'video' || c.kind === 'image')).length);

  const applyAll = () => {
    setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.kind === 'video' || c.kind === 'image' ? { ...c, adjust: a } : c)) }));
    toast(`Applied to ${others + 1} clips`);
  };

  return (
    <>
      <ScopeSwitch scope="clip" />
      <ClipFilter clip={clip} />
      <Section id="adj-light" title="Light" dirty={groupDirty(a, LIGHT)} onReset={() => reset(LIGHT)}>
        {s('exposure', 'Exposure', { format: (v) => (v / 50).toFixed(2) + ' EV', display: [(v) => v / 50, (n) => n * 50] })}
        {s('brightness', 'Brightness')}
        {s('contrast', 'Contrast')}
        {s('highlights', 'Highlights')}
        {s('shadows', 'Shadows')}
      </Section>
      <Section id="adj-color" title="Color" dirty={groupDirty(a, COLOR)} onReset={() => reset(COLOR)}>
        {s('temperature', 'Temperature')}
        {s('tint', 'Tint')}
        {s('hue', 'Hue', { min: -180, max: 180, format: (v) => `${Math.round(v)}°` })}
        {s('saturation', 'Saturation')}
        {s('vibrance', 'Vibrance')}
      </Section>
      <Section id="adj-finish" title="Finish" dirty={groupDirty(a, FINISH)} onReset={() => reset(FINISH)}>
        {s('fade', 'Fade', { min: 0 })}
        {s('vignette', 'Vignette', { min: 0 })}
      </Section>
      <div className="row adj-actions">
        <button className="btn sm grow" onClick={applyAll} disabled={!others} title="Give every video and photo clip these adjustments"><CopyCheck size={13} /> Apply to all clips</button>
        <button className="btn sm ghost" onClick={() => updateClip(clip.id, { adjust: DEFAULT_ADJUST })} disabled={isDefault(a)}><RotateCcw size={13} /> Reset</button>
      </div>
    </>
  );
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
          <span>None</span>
        </button>
        {luts.map((l) => {
          const i = info[l.id];
          return (
            <button key={l.id} className={'clip-lut' + (a.lut.id === l.id ? ' on' : '') + (i?.error ? ' bad' : '')} disabled={!!i?.error} onClick={() => set({ id: l.id })} title={l.name}>
              <span className="clip-lut-thumb">{i?.thumb && <img src={i.thumb} alt="" />}</span>
              <span>{l.name}</span>
            </button>
          );
        })}
      </div>
      {!luts.length && <p className="hint">No filters yet. Add LUT files in Filters on the left.</p>}
      {a.lut.id && <Slider label="Strength" value={a.lut.intensity} min={0} max={100} defaultValue={100} onChange={(intensity) => set({ intensity })} format={(v) => `${Math.round(v)}%`} />}
    </Section>
  );
}
