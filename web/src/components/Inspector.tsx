import { useRef, useState } from 'react';
import { editor, useEditor, setParams, setProject, replaceParams, ColorSection } from '../lib/editor';
import { updateClip, updateText } from '../lib/actions';
import { DEFAULT_PARAMS, GradeParams, Wheel, isDefault } from '../lib/grade';
import { Pt, curveFn, isIdentityCurve, IDENTITY_CURVE } from '../lib/curves';
import { ASPECT_PRESETS, Canvas, Clip, STAB_LEVELS, TextStyle, aspectOf, canvasFor, clipDur, clipEnd } from '../lib/project';
import { stabOf, retryStab } from '../lib/stabilize';
import { FONTS } from '../lib/layout';
import { Slider, Section, Segmented, Switch, fmtTime } from './Controls';
import { Crop as CropIcon, RotateCw, RotateCcw, FlipH, FlipV, Fit, Reset } from './Icons';

type Group = 'light' | 'color' | 'finish';

function useGroup<G extends Group>(group: G) {
  const values = useEditor((s) => s.params[group]);
  const set = (key: keyof GradeParams[G]) => (v: number) => setParams((p) => ({ ...p, [group]: { ...p[group], [key]: v } }));
  const dirty = JSON.stringify(values) !== JSON.stringify(DEFAULT_PARAMS[group]);
  const reset = () => setParams((p) => ({ ...p, [group]: DEFAULT_PARAMS[group] }));
  return { values: values as GradeParams[G], set, dirty, reset };
}

const KIND_LABEL: Record<Clip['kind'], string> = { video: 'Video', image: 'Photo', text: 'Text', audio: 'Audio', sticker: 'Sticker', effect: 'Effect' };

/**
 * Right panel. The first tab follows the selection (the clip's settings, or
 * the project's when nothing is selected); the second is the color look,
 * which applies to the whole edit.
 */
export function Inspector() {
  const tab = useEditor((s) => s.rightTab);
  const clip = useEditor((s) => (s.selection.length === 1 ? s.project.clips.find((c) => c.id === s.selection[0]) : undefined));
  const count = useEditor((s) => s.selection.length);
  const lookChanged = useEditor((s) => !isDefault(s.params));
  const first = clip ? KIND_LABEL[clip.kind] : count > 1 ? `${count} clips` : 'Project';
  return (
    <aside className="panel right">
      <nav className="tabs">
        <button className={tab === 'clip' ? 'on' : ''} onClick={() => editor.set({ rightTab: 'clip' })}>{first}</button>
        <button className={tab === 'color' ? 'on' : ''} onClick={() => editor.set({ rightTab: 'color' })}>
          Color{lookChanged && <i className="tab-dot" title="The look has changes" />}
        </button>
      </nav>
      <div className="panel-body">
        {tab === 'color' ? <ColorTab clip={clip} /> : clip ? <ClipTab key={clip.id} clip={clip} /> : count > 1 ? (
          <p className="hint">{count} clips selected. Select a single clip to edit it, or press Esc for the project settings.</p>
        ) : <ProjectTab />}
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------- clip

function ClipTab({ clip }: { clip: Clip }) {
  const hasAudio = useEditor((s) => !!s.media.find((m) => m.name === clip.media)?.hasAudio);
  const set = (patch: Partial<Clip>) => updateClip(clip.id, patch);
  const visual = clip.kind !== 'audio';
  const sound = clip.kind === 'audio' || (clip.kind === 'video' && hasAudio);
  const dur = clipDur(clip);
  const transformDirty = clip.x !== 0.5 || clip.y !== 0.5 || clip.scale !== 100 || clip.rotation !== 0 || clip.opacity !== 100 || clip.flipH || clip.flipV;
  return (
    <>
      <div className="layer-title">
        <b>{clip.kind === 'text' ? clip.text?.content.split('\n')[0] || 'Text' : clip.media}</b>
        <span className="dim small num">{fmtTime(clip.start)} → {fmtTime(clipEnd(clip))} · {dur.toFixed(2)} s</span>
      </div>
      {clip.kind === 'text' && clip.text && <TextSection clip={clip} />}
      {clip.kind === 'video' && <StabilizeSection clip={clip} />}
      {visual && (
        <Section title="Transform" dirty={transformDirty} onReset={() => set({ x: 0.5, y: 0.5, scale: 100, rotation: 0, opacity: 100, flipH: false, flipV: false })}>
          <Slider label="Position X" value={Math.round(clip.x * 1000) / 10} min={-50} max={150} step={0.1} defaultValue={50} onChange={(v) => set({ x: v / 100 })} format={(v) => `${v.toFixed(1)}%`} />
          <Slider label="Position Y" value={Math.round(clip.y * 1000) / 10} min={-50} max={150} step={0.1} defaultValue={50} onChange={(v) => set({ y: v / 100 })} format={(v) => `${v.toFixed(1)}%`} />
          <Slider label="Scale" value={clip.scale} min={5} max={400} defaultValue={100} onChange={(v) => set({ scale: v })} format={(v) => `${Math.round(v)}%`} />
          <Slider label="Rotation" value={clip.rotation} min={-180} max={180} defaultValue={0} onChange={(v) => set({ rotation: v })} format={(v) => `${Math.round(v)}°`} />
          <Slider label="Opacity" value={clip.opacity} min={0} max={100} defaultValue={100} onChange={(v) => set({ opacity: v })} format={(v) => `${Math.round(v)}%`} />
          <div className="tool-row">
            {clip.kind !== 'text' && (
              <>
                <button className={'tool-btn' + (clip.fit === 'contain' ? ' on' : '')} onClick={() => set({ fit: 'contain', scale: 100, x: 0.5, y: 0.5 })} title="Fit the whole picture inside the canvas"><Fit /><span>Fit</span></button>
                <button className={'tool-btn' + (clip.fit === 'cover' ? ' on' : '')} onClick={() => set({ fit: 'cover', scale: 100, x: 0.5, y: 0.5 })} title="Fill the canvas, cropping the edges"><CropIcon /><span>Fill</span></button>
              </>
            )}
            <button className={'tool-btn' + (clip.flipH ? ' on' : '')} onClick={() => set({ flipH: !clip.flipH })} title="Flip horizontal"><FlipH /><span>Flip H</span></button>
            <button className={'tool-btn' + (clip.flipV ? ' on' : '')} onClick={() => set({ flipV: !clip.flipV })} title="Flip vertical"><FlipV /><span>Flip V</span></button>
            {clip.kind === 'text' && (
              <>
                <button className="tool-btn" onClick={() => set({ rotation: ((clip.rotation - 90 + 540) % 360) - 180 })} title="Rotate left"><RotateCcw /><span>Left</span></button>
                <button className="tool-btn" onClick={() => set({ rotation: ((clip.rotation + 90 + 540) % 360) - 180 })} title="Rotate right"><RotateCw /><span>Right</span></button>
              </>
            )}
          </div>
        </Section>
      )}
      <Section title="Fade" dirty={clip.fadeIn > 0 || clip.fadeOut > 0} onReset={() => set({ fadeIn: 0, fadeOut: 0 })}>
        <Slider label="Fade in" value={clip.fadeIn} min={0} max={Math.min(5, dur)} step={0.05} defaultValue={0} onChange={(v) => set({ fadeIn: v })} format={(v) => `${v.toFixed(2)} s`} />
        <Slider label="Fade out" value={clip.fadeOut} min={0} max={Math.min(5, dur)} step={0.05} defaultValue={0} onChange={(v) => set({ fadeOut: v })} format={(v) => `${v.toFixed(2)} s`} />
        <p className="hint">{visual ? 'Fades the picture to whatever is below it (the background on the bottom track)' : 'Fades the sound'}{sound && visual ? ' and the sound together.' : '.'}</p>
      </Section>
      {sound && (
        <Section title="Audio" dirty={clip.volume !== 100} onReset={() => set({ volume: 100 })}>
          <Slider label="Volume" value={clip.volume} min={0} max={200} defaultValue={100} onChange={(v) => set({ volume: v })} format={(v) => `${Math.round(v)}%`} />
        </Section>
      )}
    </>
  );
}

function StabilizeSection({ clip }: { clip: Clip }) {
  const stab = useEditor((s) => s.stab);
  const st = stabOf(clip, stab);
  const on = clip.stabilize !== 'off';
  const pct = Math.round((st?.progress ?? 0) * 100);
  return (
    <Section title="Stabilize" right={<Switch checked={on} onChange={(v) => updateClip(clip.id, { stabilize: v ? 'recommended' : 'off' })} label="Stabilize" />}>
      {!on && <p className="hint">Smooths out shaky handheld footage. The picture is zoomed in slightly to hide the moving edges.</p>}
      {on && (
        <>
          <div className="stab-levels">
            {STAB_LEVELS.map((l) => (
              <button key={l.value} className={clip.stabilize === l.value ? 'on' : ''} onClick={() => updateClip(clip.id, { stabilize: l.value })} title={l.hint}>
                <b>{l.label}</b>
                <span>{l.hint}</span>
              </button>
            ))}
          </div>
          {st?.state === 'running' && (
            <div className="stab-status">
              <div className="row space"><span>{st.phase === 'render' ? 'Rendering the steady version…' : 'Analyzing camera shake…'}</span><span className="num">{pct}%</span></div>
              <div className="bar"><div style={{ width: `${pct}%` }} /></div>
              <span className="dim small">The player shows the original until it's done. You can keep editing.</span>
            </div>
          )}
          {st?.state === 'done' && <div className="stab-status ok">✓ Stabilized. The player and the export use the steady version.</div>}
          {st?.state === 'error' && (
            <div className="stab-status">
              <p className="error">{st.error || 'Stabilization failed'}</p>
              <button className="btn sm" onClick={() => retryStab(clip)}>Try again</button>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- color

const COLOR_SECTIONS: { value: ColorSection; label: string }[] = [
  { value: 'basic', label: 'Basic' },
  { value: 'curves', label: 'Curves' },
  { value: 'wheels', label: 'Wheels' },
  { value: 'effects', label: 'Effects' },
];

function ColorTab({ clip }: { clip?: Clip }) {
  const section = useEditor((s) => s.colorSection);
  const params = useEditor((s) => s.params);
  const gradable = clip && (clip.kind === 'video' || clip.kind === 'image');
  return (
    <>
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
      {section === 'effects' && <EffectsTab />}
    </>
  );
}

function FilterCard() {
  const lut = useEditor((s) => s.params.lut);
  const entry = useEditor((s) => s.luts.find((l) => l.id === s.params.lut.id));
  const thumb = useEditor((s) => (lut.id ? s.lutInfo[lut.id]?.thumb : undefined));
  const browse = () => editor.set({ leftTab: 'filters' });
  if (!entry) {
    return (
      <button className="filter-card empty" onClick={browse}>
        <span className="filter-thumb" />
        <span><b>No filter</b><span className="dim small">Pick one in Filters on the left</span></span>
      </button>
    );
  }
  return (
    <div className="filter-card">
      <div className="row">
        <span className="filter-thumb">{thumb && <img src={thumb} alt="" />}</span>
        <span className="grow"><b>{entry.name}</b><span className="dim small">Filter</span></span>
        <button className="btn ghost sm" onClick={browse}>Change</button>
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
      <Section title="Light" dirty={light.dirty} onReset={light.reset}>
        <Slider label="Exposure" value={L.exposure} onChange={light.set('exposure')} format={(v) => (v / 50).toFixed(2) + ' EV'} display={[(v) => v / 50, (n) => n * 50]} />
        <Slider label="Brightness" value={L.brightness} onChange={light.set('brightness')} />
        <Slider label="Contrast" value={L.contrast} onChange={light.set('contrast')} />
        <Slider label="Highlights" value={L.highlights} onChange={light.set('highlights')} />
        <Slider label="Shadows" value={L.shadows} onChange={light.set('shadows')} />
        <Slider label="Whites" value={L.whites} onChange={light.set('whites')} />
        <Slider label="Blacks" value={L.blacks} onChange={light.set('blacks')} />
      </Section>
      <Section title="Color" dirty={color.dirty} onReset={color.reset}>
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
    <Section title="Effects" dirty={fx.dirty} onReset={fx.reset}>
      <Slider label="Fade" value={F.fade} min={0} max={100} onChange={fx.set('fade')} />
      <Slider label="Vignette" value={F.vignette} min={0} max={100} onChange={fx.set('vignette')} />
      <Slider label="Vignette size" value={F.vignetteSize} min={0} max={100} defaultValue={50} onChange={fx.set('vignetteSize')} />
      <Slider label="Grain" value={F.grain} min={0} max={100} onChange={fx.set('grain')} />
      <Slider label="Sharpen" value={F.sharpen} min={0} max={100} onChange={fx.set('sharpen')} />
      <p className="hint">Vignette and grain cover the whole frame. Sharpen applies to layers that use the look. None of the three can go into an exported LUT.</p>
    </Section>
  );
}

const SWATCHES = ['#ffffff', '#000000', '#ffd60a', '#ff453a', '#32d74b', '#0a84ff', '#bf5af2', '#ff9f0a'];

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="color-field">
      <span>{label}</span>
      <div className="swatches">
        {SWATCHES.map((c) => (
          <button key={c} className={'swatch' + (c.toLowerCase() === value.toLowerCase() ? ' on' : '')} style={{ background: c }} onClick={() => onChange(c)} title={c} />
        ))}
        <label className="swatch custom" title="Custom color" style={{ background: SWATCHES.includes(value.toLowerCase()) ? undefined : value }}>
          <input type="color" value={value} onChange={(e) => onChange(e.target.value)} />
        </label>
      </div>
    </div>
  );
}

function TextSection({ clip }: { clip: Clip }) {
  const t = clip.text!;
  const set = (patch: Partial<TextStyle>) => updateText(clip.id, patch);
  return (
    <Section title="Text">
      <textarea id="text-content" className="text-area" value={t.content} rows={Math.min(6, Math.max(2, t.content.split('\n').length))} onChange={(e) => set({ content: e.target.value })} />
      <div className="row">
        <select className="select" value={t.font} onChange={(e) => set({ font: e.target.value })}>
          {FONTS.map((f) => <option key={f.value} value={f.value} style={{ fontFamily: f.value }}>{f.label}</option>)}
          {!FONTS.some((f) => f.value === t.font) && <option value={t.font}>Custom</option>}
        </select>
        <button className={'icon-btn' + (t.bold ? ' on' : '')} onClick={() => set({ bold: !t.bold })} title="Bold"><b>B</b></button>
        <button className={'icon-btn' + (t.italic ? ' on' : '')} onClick={() => set({ italic: !t.italic })} title="Italic"><i style={{ fontFamily: 'Georgia, serif' }}>I</i></button>
      </div>
      <Segmented value={t.align} onChange={(align) => set({ align })} options={[{ value: 'left', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'right', label: 'Right' }]} />
      <Slider label="Size" value={t.size} min={8} max={400} defaultValue={72} onChange={(v) => set({ size: v })} format={(v) => `${Math.round(v)} px`} />
      <Slider label="Letter spacing" value={t.spacing} min={-10} max={60} defaultValue={0} onChange={(v) => set({ spacing: v })} format={(v) => `${Math.round(v)}%`} />
      <ColorField label="Color" value={t.color} onChange={(color) => set({ color })} />
      <Slider label="Outline" value={t.stroke} min={0} max={20} step={0.5} defaultValue={0} onChange={(v) => set({ stroke: v })} format={(v) => `${v.toFixed(1)} px`} />
      {t.stroke > 0 && <ColorField label="Outline color" value={t.strokeColor} onChange={(strokeColor) => set({ strokeColor })} />}
      <label className="check"><input type="checkbox" checked={t.shadow} onChange={(e) => set({ shadow: e.target.checked })} /><span>Drop shadow</span></label>
      <label className="check"><input type="checkbox" checked={t.background} onChange={(e) => set({ background: e.target.checked })} /><span>Background box</span></label>
      {t.background && (
        <>
          <ColorField label="Box color" value={t.bgColor} onChange={(bgColor) => set({ bgColor })} />
          <Slider label="Box opacity" value={t.bgOpacity} min={0} max={100} defaultValue={60} onChange={(v) => set({ bgOpacity: v })} format={(v) => `${Math.round(v)}%`} />
        </>
      )}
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
      <Section title="Canvas size">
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
      <Section title="Frame rate">
        <Segmented value={FPS.includes(canvas.fps) ? canvas.fps : 0} onChange={(fps) => set({ fps })} options={FPS.map((f) => ({ value: f, label: String(f) }))} />
        {!FPS.includes(canvas.fps) && <p className="summary">{canvas.fps} fps</p>}
      </Section>
      <Section title="Background">
        <ColorField label="Shows wherever no layer covers the canvas" value={canvas.background} onChange={(background) => set({ background })} />
      </Section>
    </>
  );
}

export function AspectShape({ value }: { value: string }) {
  const [a, b] = value.split(':').map(Number);
  const s = 18 / Math.max(a, b);
  return <i className="aspect-shape" style={{ width: a * s, height: b * s }} />;
}

// ---------------------------------------------------------------- curves

type Channel = 'rgb' | 'r' | 'g' | 'b';
const CH_COLOR: Record<Channel, string> = { rgb: '#ffffff', r: '#ff5a5a', g: '#5aff8c', b: '#5a9cff' };

function CurvesTab() {
  const curves = useEditor((s) => s.params.curves);
  const [ch, setCh] = useState<Channel>('rgb');
  const dirty = (Object.keys(curves) as Channel[]).some((k) => !isIdentityCurve(curves[k]));
  const setCurve = (pts: Pt[]) => setParams((p) => ({ ...p, curves: { ...p.curves, [ch]: pts } }));
  return (
    <Section
      title="Curves"
      dirty={dirty}
      onReset={() => setParams((p) => ({ ...p, curves: DEFAULT_PARAMS.curves }))}
      right={
        <div className="channel-pick">
          {(['rgb', 'r', 'g', 'b'] as Channel[]).map((c) => (
            <button key={c} className={ch === c ? 'on' : ''} onClick={() => setCh(c)} style={{ ['--c' as string]: CH_COLOR[c] }}>
              {c === 'rgb' ? 'RGB' : c.toUpperCase()}
            </button>
          ))}
        </div>
      }
    >
      <CurveEditor key={ch} points={curves[ch]} color={CH_COLOR[ch]} ghosts={(['rgb', 'r', 'g', 'b'] as Channel[]).filter((c) => c !== ch && !isIdentityCurve(curves[c])).map((c) => ({ pts: curves[c], color: CH_COLOR[c] }))} onChange={setCurve} />
      <div className="row space">
        <span className="hint inline">Click to add · drag to move · double-click to remove</span>
        <button className="btn ghost sm" onClick={() => setCurve(IDENTITY_CURVE)}>Reset {ch.toUpperCase()}</button>
      </div>
    </Section>
  );
}

const S = 256;

function curvePath(pts: Pt[]) {
  const f = curveFn(pts);
  let d = '';
  for (let i = 0; i <= 64; i++) {
    const x = i / 64;
    d += `${i ? 'L' : 'M'}${(x * S).toFixed(1)},${((1 - Math.min(1, Math.max(0, f(x)))) * S).toFixed(1)}`;
  }
  return d;
}

function CurveEditor({ points, color, ghosts, onChange }: { points: Pt[]; color: string; ghosts: { pts: Pt[]; color: string }[]; onChange: (p: Pt[]) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const pts = [...points].sort((a, b) => a[0] - b[0]);

  const toPt = (e: { clientX: number; clientY: number }): Pt => {
    const r = svg.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height))];
  };

  const drag = (index: number, start: Pt[]) => {
    const isEnd = index === 0 || index === start.length - 1;
    const move = (ev: PointerEvent) => {
      const [x, y] = toPt(ev);
      const next = start.map((p) => [...p] as Pt);
      const lo = index > 0 ? next[index - 1][0] + 0.01 : 0;
      const hi = index < next.length - 1 ? next[index + 1][0] - 0.01 : 1;
      next[index] = [isEnd ? next[index][0] : Math.min(hi, Math.max(lo, x)), y];
      onChange(next);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onDown = (e: React.PointerEvent) => {
    if ((e.target as Element).tagName === 'circle') return;
    const [x] = toPt(e);
    const y = curveFn(pts)(x);
    const next = [...pts, [x, y] as Pt].sort((a, b) => a[0] - b[0]);
    if (next.some((p, i) => i > 0 && p[0] - next[i - 1][0] < 0.02)) return;
    onChange(next);
    drag(next.findIndex((p) => p[0] === x), next);
  };

  return (
    <svg ref={svg} className="curve" viewBox={`0 0 ${S} ${S}`} onPointerDown={onDown}>
      {[1, 2, 3].map((i) => (
        <g key={i} stroke="var(--line-2)" strokeWidth={1}>
          <line x1={(i * S) / 4} y1={0} x2={(i * S) / 4} y2={S} />
          <line x1={0} y1={(i * S) / 4} x2={S} y2={(i * S) / 4} />
        </g>
      ))}
      <line x1={0} y1={S} x2={S} y2={0} stroke="var(--line-2)" strokeDasharray="3 4" />
      {ghosts.map((g, i) => <path key={i} d={curvePath(g.pts)} stroke={g.color} strokeOpacity={0.35} fill="none" strokeWidth={1.2} />)}
      <path d={curvePath(pts)} stroke={color} fill="none" strokeWidth={1.8} />
      {pts.map((p, i) => (
        <circle
          key={i}
          cx={p[0] * S}
          cy={(1 - p[1]) * S}
          r={5.5}
          fill="#000"
          stroke={color}
          strokeWidth={1.6}
          onPointerDown={(e) => { e.stopPropagation(); drag(i, pts); }}
          onDoubleClick={() => i > 0 && i < pts.length - 1 && onChange(pts.filter((_, j) => j !== i))}
        />
      ))}
    </svg>
  );
}

// ---------------------------------------------------------------- color wheels

type WheelKey = 'shadows' | 'midtones' | 'highlights';

function WheelsTab() {
  const wheels = useEditor((s) => s.params.wheels);
  const dirty = JSON.stringify(wheels) !== JSON.stringify(DEFAULT_PARAMS.wheels);
  const set = (k: WheelKey) => (w: Wheel) => setParams((p) => ({ ...p, wheels: { ...p.wheels, [k]: w } }));
  return (
    <Section title="Color wheels" dirty={dirty} onReset={() => setParams((p) => ({ ...p, wheels: DEFAULT_PARAMS.wheels }))}>
      <div className="wheels">
        <ColorWheel label="Shadows" value={wheels.shadows} onChange={set('shadows')} />
        <ColorWheel label="Midtones" value={wheels.midtones} onChange={set('midtones')} />
        <ColorWheel label="Highlights" value={wheels.highlights} onChange={set('highlights')} />
      </div>
      <p className="hint">Drag the dot to tint a tonal range. The slider under each wheel brightens or darkens it. Double-click a wheel to reset it.</p>
    </Section>
  );
}

function ColorWheel({ label, value, onChange }: { label: string; value: Wheel; onChange: (w: Wheel) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const down = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const move = (ev: { clientX: number; clientY: number }) => {
      let x = ((ev.clientX - r.left) / r.width) * 2 - 1;
      let y = ((ev.clientY - r.top) / r.height) * 2 - 1;
      const len = Math.hypot(x, y);
      if (len > 1) { x /= len; y /= len; }
      onChange({ ...value, x, y });
    };
    move(e);
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div className="wheel">
      <div ref={ref} className="wheel-disc" onPointerDown={down} onDoubleClick={() => onChange({ x: 0, y: 0, l: 0 })}>
        <div className="wheel-puck" style={{ left: `${(value.x + 1) * 50}%`, top: `${(value.y + 1) * 50}%` }} />
      </div>
      <span className="wheel-label">{label}</span>
      <input
        type="range"
        className="mini"
        min={-100}
        max={100}
        value={value.l}
        onChange={(e) => onChange({ ...value, l: Number(e.target.value) })}
        onDoubleClick={() => onChange({ ...value, l: 0 })}
        style={{ ['--from' as string]: `${Math.min(50, (value.l + 100) / 2)}%`, ['--to' as string]: `${Math.max(50, (value.l + 100) / 2)}%` }}
      />
    </div>
  );
}
