import { useState } from 'react';
import { editor, useEditor } from '../../lib/editor';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import { updateClip } from '../../lib/actions';
import { EFFECT_CATEGORIES, EffectDef, LIBRARY_EFFECTS, styleParams } from '../../lib/effects';
import { Clip, EffectRef, clipDur, isFilter } from '../../lib/project';
import { AnyEffect, customEffects, customGenerators, defaultsOf, effectDef, generatorDef } from '../../lib/shader-defs';
import { dropKeyframes, withEffects } from '../../lib/anim';
import { FxParams } from './ShaderParams';
import { Section, Slider } from '../Controls';

export function EffectSwatch({ def }: { def?: EffectDef }) {
  const [a, b] = def?.swatch ?? ['#333', '#666'];
  return <i className="fx-swatch" style={{ background: `linear-gradient(135deg, ${a}, ${b})` }} />;
}

/** One-tap styles of an effect (named slider settings); nothing for effects without them. */
export function EffectStyles({ def, params, onPick }: { def: EffectDef; params: Record<string, number>; onPick: (p: Record<string, number>) => void }) {
  if (!def.styles) return null;
  return (
    <div className="chips fx-styles">
      {def.styles.map((s) => {
        const p = styleParams(def, s.p);
        const on = def.params.every((d) => (params?.[d.key] ?? d.def) === p[d.key]);
        return <button key={s.name} className={on ? 'on' : ''} onClick={() => onPick(p)}>{s.name}</button>;
      })}
    </div>
  );
}

/** Styles and settings (with keyframes) of the effect at `base` on a clip. */
export function EffectParams({ clip, base, def, params, onStyle }: { clip: Clip; base: string; def: AnyEffect; params: Record<string, number>; onStyle: (p: Record<string, number>) => void }) {
  return (
    <>
      <EffectStyles def={def} params={params} onPick={onStyle} />
      <FxParams clip={clip} base={base} def={def} />
    </>
  );
}

/** Compact effect picker, grouped by category. */
export function EffectPicker({ onPick, onClose, used }: { onPick: (id: string) => void; onClose: () => void; used?: string[] }) {
  const [cat, setCat] = useState<string>('All');
  const mine: EffectDef[] = customEffects(useEditor((s) => s.project));
  const list = [...mine.filter(() => cat === 'All' || cat === 'Mine'), ...LIBRARY_EFFECTS.filter((e) => cat === 'All' || e.category === cat)];
  return (
    <div className="fx-picker">
      <div className="row space">
        <b>Add an effect</b>
        <button className="icon-btn sm" onClick={onClose} title="Close"><X size={14} /></button>
      </div>
      <div className="chips">
        {['All', ...(mine.length ? ['Mine'] : []), ...EFFECT_CATEGORIES].map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>)}
      </div>
      <div className="fx-grid">
        {list.map((e) => (
          <button key={e.id} className={'fx-card' + (used?.includes(e.id) ? ' used' : '')} onClick={() => onPick(e.id)} title={e.category}>
            <EffectSwatch def={e} />
            <span>{e.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function EffectsTab({ clip }: { clip: Clip }) {
  const [picking, setPicking] = useState(false);
  const list = clip.effects ?? [];
  const project = useEditor((s) => s.project);
  // Keyframes of an effect move and go with it.
  const set = (next: (number | EffectRef)[]) => updateClip(clip.id, withEffects(clip, next));
  const all = list.map((_, i) => i);
  const add = (id: string) => {
    const def = effectDef(project, id);
    if (!def) return;
    set([...all, { id, params: defaultsOf(def) }]);
    setPicking(false);
  };
  const move = (i: number, d: number) => {
    const n = [...all];
    const [x] = n.splice(i, 1);
    n.splice(i + d, 0, x);
    set(n);
  };
  return (
    <>
      <p className="hint inline">Effects here apply to this clip only. To affect everything below a point in time, add an effect from the Effects library to the timeline instead.</p>
      {list.map((e, i) => {
        const def = effectDef(project, e.id);
        if (!def) return null;
        return (
          <Section
            key={i + e.id}
            id={`fx-${e.id}`}
            title={<span className="row"><EffectSwatch def={def} />{def.name}</span>}
            right={
              <span className="row" style={{ gap: 0 }}>
                <button className="icon-btn sm" disabled={i === 0} onClick={() => move(i, -1)} title="Apply earlier"><ArrowUp size={13} /></button>
                <button className="icon-btn sm" disabled={i === list.length - 1} onClick={() => move(i, 1)} title="Apply later"><ArrowDown size={13} /></button>
                <button className="icon-btn sm" onClick={() => set(all.filter((j) => j !== i))} title="Remove effect"><Trash2 size={13} /></button>
              </span>
            }
          >
            <EffectParams clip={clip} base={`effects.${i}`} def={def} params={e.params} onStyle={(params) => updateClip(clip.id, { effects: list.map((x, j) => (j === i ? { ...x, params } : x)), kf: dropKeyframes(clip.kf, `effects.${i}`) }, `fx:${clip.id}:${i}`)} />
          </Section>
        );
      })}
      {picking ? (
        <EffectPicker onPick={add} onClose={() => setPicking(false)} used={list.map((e) => e.id)} />
      ) : (
        <button className="btn full dashed" onClick={() => setPicking(true)}><Plus size={14} /> Add effect</button>
      )}
      {list.length > 1 && <p className="hint inline">Effects apply from top to bottom.</p>}
    </>
  );
}

/** An effect clip (on an effect track): the effect, its strength and its length. */
export function EffectClipPanel({ clip }: { clip: Clip }) {
  const [changing, setChanging] = useState(false);
  const e = clip.effect;
  const project = useEditor((s) => s.project);
  const def = effectDef(project, e?.id);
  const dur = clipDur(clip);
  const filter = isFilter(clip);
  return (
    <>
      {filter && (
        <Section id="fxclip-effect" title="Filter">
          <Slider label="Strength" value={clip.opacity} min={0} max={100} defaultValue={100} onChange={(opacity) => updateClip(clip.id, { opacity })} format={(v) => `${Math.round(v)}%`} />
          <p className="hint inline">Colors every picture below it while it plays. Click another filter on the left to swap it; drag its edges on the timeline to change when it plays.</p>
        </Section>
      )}
      {!filter && <Section id="fxclip-effect" title={<span className="row"><EffectSwatch def={def} />{def?.name ?? 'Effect'}</span>} right={<button className="btn ghost sm" onClick={() => setChanging(!changing)}>{changing ? 'Cancel' : 'Change'}</button>}>
        {changing && (
          <EffectPicker
            onClose={() => setChanging(false)}
            onPick={(id) => { const d = effectDef(project, id); if (d) updateClip(clip.id, { effect: { id, params: defaultsOf(d) }, kf: dropKeyframes(clip.kf, 'effect') }); setChanging(false); }}
          />
        )}
        {def && e && <EffectParams clip={clip} base="effect" def={def} params={e.params} onStyle={(params) => updateClip(clip.id, { effect: { ...e, params }, kf: dropKeyframes(clip.kf, 'effect') }, `fxclip:${clip.id}`)} />}
        <Slider label="Mix" value={clip.opacity} min={0} max={100} defaultValue={100} onChange={(opacity) => updateClip(clip.id, { opacity })} format={(v) => `${Math.round(v)}%`} />
        <p className="hint inline">Applies to every layer below this track while the effect clip plays.</p>
      </Section>}
      <Section id="fxclip-time" title="Timing">
        <Slider label="Duration" value={dur} min={0.1} max={Math.max(30, dur)} step={0.05} defaultValue={3} onChange={(v) => updateClip(clip.id, { out: clip.in + Math.min(v, roomAfter(clip)) })} format={(v) => `${v.toFixed(2)} s`} />
        <Slider label="Fade in" value={clip.fadeIn} min={0} max={Math.max(0.05, Math.min(5, dur))} step={0.05} defaultValue={0} onChange={(fadeIn) => updateClip(clip.id, { fadeIn })} format={(v) => `${v.toFixed(2)} s`} />
        <Slider label="Fade out" value={clip.fadeOut} min={0} max={Math.max(0.05, Math.min(5, dur))} step={0.05} defaultValue={0} onChange={(fadeOut) => updateClip(clip.id, { fadeOut })} format={(v) => `${v.toFixed(2)} s`} />
      </Section>
    </>
  );
}

/** A clip drawn by a generator shader: its settings, and another generator to draw it with. */
export function GeneratorPanel({ clip }: { clip: Clip }) {
  const project = useEditor((s) => s.project);
  const def = generatorDef(project, clip.effect?.id), all = customGenerators(project);
  return (
    <Section id="clip-shader" title={def?.name ?? 'Shader'}>
      {all.length > 1 && (
        <div className="field-row">
          <span>Drawn by</span>
          <select className="select" aria-label="Drawn by" value={def?.id ?? ''} onChange={(e) => { const d = generatorDef(project, e.target.value); if (d) updateClip(clip.id, { effect: { id: d.id, params: defaultsOf(d) }, kf: dropKeyframes(clip.kf, 'effect') }); }}>
            {!def && <option value="">Missing shader</option>}
            {all.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
      )}
      {def ? <FxParams clip={clip} base="effect" def={def} /> : <p className="hint inline">The shader of this clip is not in the project any more.</p>}
    </Section>
  );
}

/** Longest the clip can be before it runs into the next clip on its track. */
export function roomAfter(clip: Clip): number {
  let room = Infinity;
  for (const o of editor.get().project.clips) if (o.track === clip.track && o.id !== clip.id && o.start > clip.start + 1e-3) room = Math.min(room, o.start - clip.start);
  return room;
}
