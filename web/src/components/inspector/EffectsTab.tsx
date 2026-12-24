import { useState } from 'react';
import { editor } from '../../lib/editor';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import { updateClip } from '../../lib/actions';
import { EFFECT_CATEGORIES, EffectDef, LIBRARY_EFFECTS, defaultParams, effectById, styleParams } from '../../lib/effects';
import { Clip, EffectRef, clipDur, isFilter } from '../../lib/project';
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

/** Styles and sliders for an effect's params. */
export function EffectParams({ def, params, onChange }: { def: EffectDef; params: Record<string, number>; onChange: (p: Record<string, number>) => void }) {
  if (!def.params.length) return <p className="hint inline">This effect has no settings.</p>;
  return (
    <>
      <EffectStyles def={def} params={params} onPick={onChange} />
      {def.params.map((p) => (
        <Slider
          key={p.key}
          label={p.label}
          value={params?.[p.key] ?? p.def}
          min={p.min}
          max={p.max}
          step={p.step ?? 1}
          defaultValue={p.def}
          onChange={(v) => onChange({ ...params, [p.key]: v })}
          format={(v) => `${p.step && p.step < 1 ? v.toFixed(2) : Math.round(v)}${p.unit ?? ''}`}
        />
      ))}
    </>
  );
}

/** Compact effect picker, grouped by category. */
export function EffectPicker({ onPick, onClose, used }: { onPick: (id: string) => void; onClose: () => void; used?: string[] }) {
  const [cat, setCat] = useState<string>('All');
  const list = LIBRARY_EFFECTS.filter((e) => cat === 'All' || e.category === cat);
  return (
    <div className="fx-picker">
      <div className="row space">
        <b>Add an effect</b>
        <button className="icon-btn sm" onClick={onClose} title="Close"><X size={14} /></button>
      </div>
      <div className="chips">
        {['All', ...EFFECT_CATEGORIES].map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>)}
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
  const set = (effects: EffectRef[], key?: string) => updateClip(clip.id, { effects }, key);
  const add = (id: string) => {
    const def = effectById(id);
    if (!def) return;
    set([...list, { id, params: defaultParams(def) }]);
    setPicking(false);
  };
  const move = (i: number, d: number) => {
    const n = [...list];
    const [x] = n.splice(i, 1);
    n.splice(i + d, 0, x);
    set(n);
  };
  return (
    <>
      <p className="hint inline">Effects here apply to this clip only. To affect everything below a point in time, add an effect from the Effects library to the timeline instead.</p>
      {list.map((e, i) => {
        const def = effectById(e.id);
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
                <button className="icon-btn sm" onClick={() => set(list.filter((_, j) => j !== i))} title="Remove effect"><Trash2 size={13} /></button>
              </span>
            }
          >
            <EffectParams def={def} params={e.params} onChange={(params) => set(list.map((x, j) => (j === i ? { ...x, params } : x)), `fx:${clip.id}:${i}`)} />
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
  const def = e ? effectById(e.id) : undefined;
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
            onPick={(id) => { const d = effectById(id); if (d) updateClip(clip.id, { effect: { id, params: defaultParams(d) } }); setChanging(false); }}
          />
        )}
        {def && e && <EffectParams def={def} params={e.params} onChange={(params) => updateClip(clip.id, { effect: { ...e, params } }, `fxclip:${clip.id}`)} />}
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

/** Longest the clip can be before it runs into the next clip on its track. */
export function roomAfter(clip: Clip): number {
  let room = Infinity;
  for (const o of editor.get().project.clips) if (o.track === clip.track && o.id !== clip.id && o.start > clip.start + 1e-3) room = Math.min(room, o.start - clip.start);
  return room;
}
