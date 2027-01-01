// The settings of an effect, a transition or a generator on a clip: one control
// per param (the kind that fits its type), each with keyframes, and the clips or
// files a custom shader reads. Values live at `base` on the clip: 'effects.0',
// 'effect' or 'transition'.

import { useEditor, useProjectMedia } from '../../lib/editor';
import { updateClip } from '../../lib/actions';
import { getPath } from '../../lib/anim';
import { Clip, EffectRef } from '../../lib/project';
import { InputRef, ShaderDef, ShaderParam, paramKeys } from '../../lib/shaders';
import { needsMatte } from '../../lib/matte';
import { AnyEffect, AnyTransition, effectDef, shaderSliders } from '../../lib/shader-defs';
import { clipLabel } from '../timeline/ClipBlock';
import { fmtTime, Segmented, Slider, Switch } from '../Controls';
import { KeyframeButton, KeyframeStrip, KfSlider, setValuesNow, useKeyframed } from './keyframes';

const show = (step: number | undefined, unit = '') => (v: number) => `${step && step < 1 ? v.toFixed(step < 0.01 ? 3 : 2) : Math.round(v)}${unit}`;
const hex = (v: number[]) => '#' + v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('');

function ColorParam({ clip, path, p }: { clip: Clip; path: (k: string) => string; p: ShaderParam }) {
  const keys = paramKeys(p), d = Array.isArray(p.def) ? p.def : [p.def, p.def, p.def];
  const all = [useKeyframed(clip, path(keys[0]), d[0]), useKeyframed(clip, path(keys[1]), d[1]), useKeyframed(clip, path(keys[2]), d[2])];
  const now = hex(all.map((k) => k.value));
  // The three parts of a color always get their keyframes together.
  const k = { ...all[0], toggle: () => all.forEach((x) => { if (x.onKey === all[0].onKey) x.toggle(); }) };
  return (
    <div className="field-row">
      <span>{p.label}</span>
      <input type="color" aria-label={p.label} value={now} onChange={(e) => setValuesNow(clip.id, Object.fromEntries(keys.map((key, i) => [path(key), parseInt(e.target.value.slice(1 + i * 2, 3 + i * 2), 16) / 255])), `kf:${clip.id}:${path(p.key)}`)} />
      <KeyframeButton k={k} label={p.label.toLowerCase()} />
    </div>
  );
}

function PickParam({ clip, path, p }: { clip: Clip; path: string; p: ShaderParam }) {
  const k = useKeyframed(clip, path, Number(p.def) || 0);
  return (
    <div className="field-row">
      <span>{p.label}</span>
      {p.type === 'bool'
        ? <Switch label={p.label} checked={k.value > 0.5} onChange={(on) => k.set(on ? 1 : 0)} />
        : <select className="select" aria-label={p.label} value={Math.round(k.value)} onChange={(e) => k.set(Number(e.target.value))}>{(p.options ?? []).map((o, i) => <option key={i} value={i}>{o}</option>)}</select>}
      <KeyframeButton k={k} label={p.label.toLowerCase()} />
    </div>
  );
}

/** Which clip or file each picture input reads. */
function Inputs({ clip, base, def }: { clip: Clip; base: string; def: ShaderDef }) {
  const clips = useEditor((s) => s.project.clips), fps = useEditor((s) => s.project.canvas.fps);
  const files = useProjectMedia().filter((m) => (m.kind === 'video' || m.kind === 'image') && !m.error);
  const ref = (base === 'effect' ? clip.effect : base === 'transition' ? clip.transition : clip.effects[Number(base.split('.')[1])]) as Pick<EffectRef, 'inputs'> | null | undefined;
  const list = (def.inputs ?? []).filter((i) => i.from === 'clip');
  if (!ref || !list.length) return null;
  const others = clips.filter((c) => c.id !== clip.id && c.kind !== 'audio' && c.kind !== 'effect').sort((a, b) => a.start - b.start);
  const set = (key: string, v: InputRef | null) => {
    const { [key]: _old, ...rest } = ref.inputs ?? {};
    const next = { ...ref, inputs: v ? { ...rest, [key]: v } : rest };
    updateClip(clip.id, base === 'effect' ? { effect: next as EffectRef } : base === 'transition' ? { transition: next as Clip['transition'] }
      : { effects: clip.effects.map((e, i) => (i === Number(base.split('.')[1]) ? (next as EffectRef) : e)) });
  };
  return <>{list.map((i) => {
    const at = ref.inputs?.[i.key], value = at?.clip ? 'c:' + at.clip : at?.media ? 'm:' + at.media : '';
    const gone = !!value && !(at?.clip ? others.some((c) => c.id === at.clip) : files.some((m) => m.name === at?.media));
    const read = at?.clip ? others.find((c) => c.id === at.clip) : undefined, cut = !!read && (needsMatte(read) || !!read.matteMedia);
    return (
      <div className="field-row" key={i.key}>
        <span>{i.label}</span>
        <select className="select" aria-label={i.label} title="The picture this shader reads. A clip can be turned off on the timeline and still be read here." value={value}
          onChange={(e) => { const v = e.target.value; set(i.key, !v ? null : v.startsWith('c:') ? { clip: v.slice(2) } : { media: v.slice(2) }); }}>
          <option value="">Nothing</option>
          {gone && <option value={value}>Missing: {value.slice(2)}</option>}
          {others.length > 0 && <optgroup label="Clips">{others.map((c) => <option key={c.id} value={'c:' + c.id}>{clipLabel(c) || c.kind} · {fmtTime(c.start, fps)}</option>)}</optgroup>}
          {files.length > 0 && <optgroup label="Files">{files.map((m) => <option key={m.name} value={'m:' + m.name}>{m.name}</option>)}</optgroup>}
        </select>
        {(cut || at?.part) && <label className="menu-check" title="Give the effect that clip's cutout, in white, instead of its picture"><input type="checkbox" checked={at?.part === 'cutout'} onChange={(e) => set(i.key, e.target.checked ? { ...at!, part: 'cutout' } : { clip: at!.clip })} /> Only its cutout</label>}
      </div>
    );
  })}</>;
}

/** Draw a heavy shader smaller and enlarge it. */
function RenderScale({ clip, base }: { clip: Clip; base: string }) {
  const i = Number(base.split('.')[1]), ref = base === 'effect' ? clip.effect : base === 'transition' ? clip.transition : clip.effects[i];
  if (!ref) return null;
  const set = (v: string) => {
    const next = { ...ref, res: v === '1' ? undefined : Number(v) };
    updateClip(clip.id, base === 'effect' ? { effect: next as EffectRef } : base === 'transition' ? { transition: next as Clip['transition'] } : { effects: clip.effects.map((e, k) => (k === i ? (next as EffectRef) : e)) });
  };
  return (
    <div className="field-row" title="Lower is lighter to play and to export. Clouds, haze and light rarely need 100%.">
      <span>Render scale</span>
      <Segmented value={String(ref.res ?? 1)} onChange={set} options={[{ value: '1', label: '100%' }, { value: '0.5', label: '50%' }, { value: '0.25', label: '25%' }]} />
    </div>
  );
}

/** Every setting of the effect, transition or generator at `base`. */
export function FxParams({ clip, base, def }: { clip: Clip; base: string; def: AnyEffect | AnyTransition }) {
  const path = (key: string) => `${base}.params.${key}`;
  const sliders = def.params ?? [], sh = def.shader;
  const slider = (key: string) => {
    const p = sliders.find((x) => x.key === key)!;
    return <KfSlider key={key} clip={clip} path={path(key)} label={p.label} min={p.min} max={p.max} step={p.step ?? 1} defaultValue={p.def} format={show(p.step ?? 1, p.unit)} />;
  };
  return (
    <>
      <KeyframeStrip clip={clip} paths={sliders.map((p) => path(p.key))} />
      {!sh && sliders.map((p) => slider(p.key))}
      {sh?.params.map((p) => (p.type === 'color' ? <ColorParam key={p.key} clip={clip} path={path} p={p} />
        : p.type === 'bool' || p.type === 'choice' ? <PickParam key={p.key} clip={clip} path={path(p.key)} p={p} />
        : paramKeys(p).map(slider)))}
      {sh && <Inputs clip={clip} base={base} def={sh} />}
      {sh && <RenderScale clip={clip} base={base} />}
      {!sliders.length && !sh?.inputs?.some((i) => i.from === 'clip') && <p className="hint inline">Nothing to set here.</p>}
      {sh?.note && <p className="hint inline">{sh.note}</p>}
    </>
  );
}
