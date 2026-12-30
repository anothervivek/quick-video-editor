import { LutThumb } from './library/LutPicker';
import { editor, useEditor, setParams, setProject, replaceParams, ColorSection } from '../lib/editor';
import { updateClip } from '../lib/actions';
import { DEFAULT_PARAMS, GradeParams, isDefault } from '../lib/grade';
import { CurvesSection, HslSection, WheelsSection } from './color/GradeControls';
import { PanelScopes } from './color/ScopesPanel';
import { ASPECT_PRESETS, Canvas, Clip, aspectOf, canvasFor, isFilter } from '../lib/project';
import { Slider, Section, Segmented, Switch } from './Controls';
import { later } from './later';
import { tabKeys } from './focus';
import { BackgroundControls } from './inspector/Background';
import { LayoutSection } from './inspector/LayoutPanel';
import { ScopeSwitch } from './inspector/AdjustTab';
import { Reset } from './Icons';

const ClipInspector = later(() => import('./inspector/ClipInspector').then((m) => m.ClipInspector));
const TransitionPanel = later(() => import('./inspector/TransitionPanel').then((m) => m.TransitionPanel));
const MultiPanel = later(() => import('./inspector/MultiPanel').then((m) => m.MultiPanel));

type Group = 'light' | 'color' | 'finish';

function useGroup<G extends Group>(group: G) {
  const values = useEditor((s) => s.params[group]);
  const set = (key: keyof GradeParams[G]) => (v: number) => setParams((p) => ({ ...p, [group]: { ...p[group], [key]: v } }));
  const dirty = JSON.stringify(values) !== JSON.stringify(DEFAULT_PARAMS[group]);
  const reset = () => setParams((p) => ({ ...p, [group]: DEFAULT_PARAMS[group] }));
  return { values: values as GradeParams[G], set, dirty, reset };
}

const KIND_LABEL: Record<Clip['kind'], string> = { video: 'Video', image: 'Photo', text: 'Text', audio: 'Audio', sticker: 'Sticker', effect: 'Effect', compound: 'Compound clip', shader: 'Shader', model: '3D model' };

/**
 * Right panel. The first tab follows the selection (a transition, the clip's
 * settings, several clips, or the project when nothing is selected); the
 * second is the color look, which applies to the whole edit.
 */
export function Inspector() {
  const tab = useEditor((s) => s.rightTab);
  const clip = useEditor((s) => (s.selection.length === 1 ? s.project.clips.find((c) => c.id === s.selection[0]) : undefined));
  const trClip = useEditor((s) => (s.selectedTransition ? s.project.clips.find((c) => c.id === s.selectedTransition) : undefined));
  const count = useEditor((s) => s.selection.length);
  const lookChanged = useEditor((s) => !isDefault(s.params));
  const first = trClip ? 'Transition' : clip ? (isFilter(clip) ? 'Filter' : KIND_LABEL[clip.kind]) : count > 1 ? `${count} clips` : 'Project';
  return (
    <aside className="panel right">
      <nav className="tabs" role="tablist" onKeyDown={tabKeys}>
        <button role="tab" aria-selected={tab === 'clip'} tabIndex={tab === 'clip' ? 0 : -1} className={tab === 'clip' ? 'on' : ''} onClick={() => editor.set({ rightTab: 'clip' })}>{first}</button>
        <button role="tab" aria-selected={tab === 'color'} tabIndex={tab === 'color' ? 0 : -1} className={tab === 'color' ? 'on' : ''} onClick={() => editor.set({ rightTab: 'color' })}>
          Color{lookChanged && <i className="tab-dot" title="The look has changes" />}
        </button>
      </nav>
      <div className="panel-body">
        {tab === 'color' ? <ColorTab clip={clip} /> : <FirstTab clip={clip} trClip={trClip} count={count} />}
      </div>
    </aside>
  );
}

function FirstTab({ clip, trClip, count }: { clip?: Clip; trClip?: Clip; count: number }) {
  const project = useEditor((s) => s.project);
  const selection = useEditor((s) => s.selection);
  if (trClip) return <TransitionPanel key={'tr' + trClip.id} clip={trClip} project={project} />;
  if (clip) return <ClipInspector key={clip.id} clip={clip} />;
  if (count > 1) return <MultiPanel clips={project.clips.filter((c) => selection.includes(c.id))} />;
  return <ProjectTab />;
}

// ---------------------------------------------------------------- color

const COLOR_SECTIONS: { value: ColorSection; label: string }[] = [
  { value: 'basic', label: 'Basic' },
  { value: 'curves', label: 'Curves' },
  { value: 'wheels', label: 'Wheels' },
  { value: 'hsl', label: 'HSL' },
  { value: 'effects', label: 'Effects' },
];

function ColorTab({ clip }: { clip?: Clip }) {
  const section = useEditor((s) => s.colorSection);
  const params = useEditor((s) => s.params);
  const gradable = clip && (clip.kind === 'video' || clip.kind === 'image');
  return (
    <>
      <PanelScopes />
      {gradable && <ScopeSwitch scope="edit" />}
      <div className="row space">
        <span className="hint">One look for the whole edit.</span>
        <button className="btn ghost sm" onClick={() => replaceParams(DEFAULT_PARAMS)} disabled={isDefault(params)} title="Reset every color setting"><Reset width={12} height={12} /> Reset all</button>
      </div>
      {gradable && (
        <label className="switch-row">
          <span>Use the look on this clip</span>
          <Switch checked={clip.graded} onChange={(graded) => updateClip(clip.id, { graded })} label="Use the look on this clip" />
        </label>
      )}
      <FilterCard />
      <Segmented value={section} onChange={(colorSection) => editor.set({ colorSection })} options={COLOR_SECTIONS} />
      {section === 'basic' && <AdjustTab />}
      {section === 'curves' && <CurvesTab />}
      {section === 'wheels' && <WheelsTab />}
      {section === 'hsl' && <HslTab />}
      {section === 'effects' && <EffectsTab />}
    </>
  );
}

function FilterCard() {
  const lut = useEditor((s) => s.params.lut);
  const entry = useEditor((s) => s.luts.find((l) => l.id === s.params.lut.id));
  if (!entry) return null; // filters are layers on the timeline; older edits can have one here
  return (
    <div className="filter-card">
      <div className="row">
        <span className="filter-thumb"><LutThumb id={entry.id} /></span>
        <span className="grow"><b>{entry.name}</b><span className="dim small">Filter</span></span>
        <button className="btn ghost sm" onClick={() => setParams((p) => ({ ...p, lut: { ...p.lut, id: null } }))}>Remove</button>
      </div>
      <Slider label="Strength" value={lut.intensity} min={0} max={100} defaultValue={100} onChange={(v) => setParams((p) => ({ ...p, lut: { ...p.lut, intensity: v } }))} format={(v) => `${Math.round(v)}%`} />
      <div className="row space">
        <span className="dim small">Apply the filter</span>
        <Segmented
          value={lut.order}
          onChange={(order) => setParams((p) => ({ ...p, lut: { ...p.lut, order } }))}
          options={[{ value: 'before', label: 'Before Basic' }, { value: 'after', label: 'After Basic' }]}
        />
      </div>
    </div>
  );
}

function AdjustTab() {
  const light = useGroup('light');
  const color = useGroup('color');
  const L = light.values, C = color.values;
  return (
    <>
      <Section id="look-light" title="Light" dirty={light.dirty} onReset={light.reset}>
        <Slider label="Exposure" value={L.exposure} onChange={light.set('exposure')} format={(v) => (v / 50).toFixed(2) + ' EV'} display={[(v) => v / 50, (n) => n * 50]} />
        <Slider label="Brightness" value={L.brightness} onChange={light.set('brightness')} />
        <Slider label="Contrast" value={L.contrast} onChange={light.set('contrast')} />
        <Slider label="Highlights" value={L.highlights} onChange={light.set('highlights')} />
        <Slider label="Shadows" value={L.shadows} onChange={light.set('shadows')} />
        <Slider label="Whites" value={L.whites} onChange={light.set('whites')} />
        <Slider label="Blacks" value={L.blacks} onChange={light.set('blacks')} />
      </Section>
      <Section id="look-color" title="Color" dirty={color.dirty} onReset={color.reset}>
        <Slider label="Temperature" value={C.temperature} onChange={color.set('temperature')} />
        <Slider label="Tint" value={C.tint} onChange={color.set('tint')} />
        <Slider label="Hue" value={C.hue} min={-180} max={180} onChange={color.set('hue')} format={(v) => `${Math.round(v)}°`} />
        <Slider label="Vibrance" value={C.vibrance} onChange={color.set('vibrance')} />
        <Slider label="Saturation" value={C.saturation} onChange={color.set('saturation')} />
      </Section>
    </>
  );
}

function EffectsTab() {
  const fx = useGroup('finish');
  const F = fx.values;
  return (
    <Section id="look-finish" title="Effects" dirty={fx.dirty} onReset={fx.reset}>
      <Slider label="Fade" value={F.fade} min={0} max={100} onChange={fx.set('fade')} />
      <Slider label="Vignette" value={F.vignette} min={0} max={100} onChange={fx.set('vignette')} />
      <Slider label="Vignette size" value={F.vignetteSize} min={0} max={100} defaultValue={50} onChange={fx.set('vignetteSize')} />
      <Slider label="Grain" value={F.grain} min={0} max={100} onChange={fx.set('grain')} />
      <Slider label="Sharpen" value={F.sharpen} min={0} max={100} onChange={fx.set('sharpen')} />
      <p className="hint">Vignette and grain cover the whole frame. Sharpen applies to layers that use the look. None of the three can go into an exported LUT.</p>
    </Section>
  );
}

const RESOLUTIONS = [{ value: 720, label: '720p' }, { value: 1080, label: '1080p' }, { value: 1440, label: '1440p' }, { value: 2160, label: '4K' }];
const FPS = [24, 25, 30, 50, 60];

export function ProjectTab() {
  const canvas = useEditor((s) => s.project.canvas);
  const firstVisual = useEditor((s) => {
    const c = s.project.clips.find((x) => x.kind === 'video' || x.kind === 'image');
    return c ? s.media.find((m) => m.name === c.media) : undefined;
  });
  const set = (patch: Partial<Canvas>) => setProject((p) => ({ ...p, canvas: { ...p.canvas, ...patch, auto: false } }), 'canvas');
  const aspect = aspectOf(canvas);
  const short = Math.min(canvas.w, canvas.h);
  const setAspect = (a: string) => set(canvasFor(a, short));
  const setShort = (n: number) => set(canvasFor(aspect ?? `${canvas.w}:${canvas.h}`, n));
  return (
    <>
      <Section id="project-size" title="Canvas size">
        <div className="aspect-grid">
          {ASPECT_PRESETS.map((a) => (
            <button key={a.value} className={'aspect-btn' + (aspect === a.value ? ' on' : '')} onClick={() => setAspect(a.value)} title={a.hint}>
              <AspectShape value={a.value} />
              <span>{a.label}</span>
            </button>
          ))}
        </div>
        {firstVisual && (
          <button className="btn ghost sm" onClick={() => set({ w: Math.round(firstVisual.width / 2) * 2, h: Math.round(firstVisual.height / 2) * 2 })}>
            Match first clip ({firstVisual.width}×{firstVisual.height})
          </button>
        )}
        <div className="field"><span>Resolution</span>
          <Segmented value={RESOLUTIONS.some((r) => r.value === short) ? short : 0} onChange={setShort} options={RESOLUTIONS} />
        </div>
        <p className="summary">{canvas.w}×{canvas.h}{canvas.auto ? ' · following the first clip' : ''}</p>
      </Section>
      <LayoutSection compact />
      <Section id="project-fps" title="Frame rate">
        <Segmented value={FPS.includes(canvas.fps) ? canvas.fps : 0} onChange={(fps) => set({ fps })} options={FPS.map((f) => ({ value: f, label: String(f) }))} />
        {!FPS.includes(canvas.fps) && <p className="summary">{canvas.fps} fps</p>}
      </Section>
      <Section id="project-bg" title="Background">
        <BackgroundControls />
      </Section>
    </>
  );
}

export function AspectShape({ value }: { value: string }) {
  const [a, b] = value.split(':').map(Number);
  const s = 18 / Math.max(a, b);
  return <i className="aspect-shape" style={{ width: a * s, height: b * s }} />;
}

// ---------------------------------------------------------------- curves, wheels, HSL (shared with the clip Adjust tab)

function CurvesTab() {
  const curves = useEditor((s) => s.params.curves);
  return <CurvesSection id="look-curves" value={curves} onChange={(c) => setParams((p) => ({ ...p, curves: c }))} />;
}

function WheelsTab() {
  const wheels = useEditor((s) => s.params.wheels);
  return <WheelsSection id="look-wheels" value={wheels} onChange={(w) => setParams((p) => ({ ...p, wheels: w }))} />;
}

function HslTab() {
  const hsl = useEditor((s) => s.params.hsl);
  return <HslSection id="look-hsl" value={hsl} onChange={(h) => setParams((p) => ({ ...p, hsl: h }))} />;
}
