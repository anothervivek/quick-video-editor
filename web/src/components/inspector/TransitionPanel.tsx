import { useState } from 'react';
import { CopyCheck, Play, Trash2 } from 'lucide-react';
import { editor, setProject, toast } from '../../lib/editor';
import { TRANSITIONS, TRANSITION_CATEGORIES, DEFAULT_TRANSITION_DUR, TransitionDef } from '../../lib/transitions';
import { Clip, Project, prevAdjacent, transitionSpan } from '../../lib/project';
import { customTransitions, transitionDef } from '../../lib/shader-defs';
import { maxTransitionDur, removeTransition, withTransition } from '../../lib/timeline-actions';
import { FxParams } from './ShaderParams';
import { Section, Slider } from '../Controls';
import { previewSpan } from './AnimationTab';

/** Longest a transition into `c` can be (no longer than either clip it joins). */
export function maxTransition(p: Project, c: Clip): number {
  return Math.max(0.1, Math.min(3, maxTransitionDur(p, c)));
}

const setTransition = (id: string, t: Clip['transition']) =>
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, transition: t } : c)) }), `transition:${id}`);

/** Play a transition with a moment around it. */
const preview = (c: Clip, t: NonNullable<Clip['transition']>) => { const s = transitionSpan(t); previewSpan(Math.max(0, c.start - s.before - 0.3), c.start + s.after + 0.3); };

/** Settings for the selected transition (the cut into `clip`). */
export function TransitionPanel({ clip, project }: { clip: Clip; project: Project }) {
  const [cat, setCat] = useState<string>('All');
  const prev = prevAdjacent(project, clip);
  const tr = clip.transition;
  const max = maxTransition(project, clip);
  const mine: TransitionDef[] = customTransitions(project);
  const list = [...mine.filter(() => cat === 'All' || cat === 'Mine'), ...TRANSITIONS.filter((t) => cat === 'All' || t.category === cat)];
  const def = tr ? transitionDef(project, tr.id) : undefined;

  const pick = (id: string) => {
    const dur = Math.min(max, tr?.dur ?? DEFAULT_TRANSITION_DUR);
    const next = withTransition(project, clip, id, dur);
    setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, transition: next.transition, kf: next.kf } : c)) }), `transition:${clip.id}`);
    preview(clip, next.transition!);
  };

  const applyAll = () => {
    if (!tr) return;
    let n = 0;
    setProject((p) => ({
      ...p,
      clips: p.clips.map((c) => {
        if (!prevAdjacent(p, c)) return c;
        n++;
        const kf = Object.fromEntries([...Object.entries(c.kf).filter(([k]) => !k.startsWith('transition.')), ...Object.entries(clip.kf).filter(([k]) => k.startsWith('transition.'))]);
        const transition = { ...tr, dur: tr.dur };
        return { ...c, kf, transition: { ...transition, dur: Math.min(tr.dur, maxTransition(p, { ...c, transition })) } };
      }),
    }));
    toast(`Used on ${n} cut${n === 1 ? '' : 's'}`);
  };

  const remove = () => {
    removeTransition(clip.id);
    editor.set({ selectedTransition: null });
  };

  return (
    <>
      <div className="layer-title">
        <b>{def?.name ?? 'Transition'}</b>
        <span className="dim small">{prev ? 'Between two clips on the same track' : 'This clip has no clip right before it, so there is nothing to transition from.'}</span>
      </div>
      <Section id="tr-type" title="Style">
        <div className="chips">
          {['All', ...(mine.length ? ['Mine'] : []), ...TRANSITION_CATEGORIES].map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>)}
        </div>
        <div className="tr-grid">
          {list.map((t) => (
            <button key={t.id} className={'tr-card' + (tr?.id === t.id ? ' on' : '')} onClick={() => pick(t.id)} disabled={!prev}>
              <TransitionGlyph id={t.id} category={t.category} />
              <span>{t.name}</span>
            </button>
          ))}
        </div>
      </Section>
      {tr && def?.shader && <Section id="tr-params" title="Settings"><FxParams clip={clip} base="transition" def={def} /></Section>}
      {tr && (
        <Section id="tr-time" title="Timing">
          <Slider label="Duration" value={Math.min(tr.dur, max)} min={0.1} max={max} step={0.05} defaultValue={DEFAULT_TRANSITION_DUR} onChange={(dur) => setTransition(clip.id, { ...tr, dur })} format={(v) => `${v.toFixed(2)} s`} />
          <Slider label="Before the cut" value={(tr.align ?? 0.5) * 100} min={0} max={100} defaultValue={50} onChange={(v) => setTransition(clip.id, { ...tr, align: Math.abs(v - 50) < 0.5 ? undefined : v / 100 })} format={(v) => `${Math.round(v)}%`} />
          <div className="row">
            <button className="btn sm grow" onClick={() => preview(clip, tr)}><Play size={12} /> Preview</button>
            <button className="btn sm grow" onClick={applyAll}><CopyCheck size={13} /> Apply to all cuts</button>
            <button className="btn sm ghost" onClick={remove} title="Remove this transition"><Trash2 size={13} /></button>
          </div>
        </Section>
      )}
    </>
  );
}

/** A small, generic picture of each transition category (our own art). */
function TransitionGlyph({ id, category }: { id: string; category: string }) {
  const a = 'var(--accent)', b = '#5a5a66';
  let body;
  switch (category) {
    case 'Slide': body = <><rect x="0" y="0" width="22" height="24" fill={b} /><rect x="16" y="0" width="22" height="24" fill={a} /></>; break;
    case 'Wipe': body = <><rect x="0" y="0" width="38" height="24" fill={b} /><path d="M0 0h20l-6 24H0z" fill={a} /></>; break;
    case 'Zoom': body = <><rect x="0" y="0" width="38" height="24" fill={b} /><rect x="11" y="6" width="16" height="12" rx="1" fill={a} /></>; break;
    case 'Shape': body = <><rect x="0" y="0" width="38" height="24" fill={b} /><circle cx="19" cy="12" r="8" fill={a} /></>; break;
    case 'Light': body = <><rect x="0" y="0" width="38" height="24" fill={b} /><rect x="0" y="0" width="38" height="24" fill="#fff" fillOpacity={0.55} /></>; break;
    case 'Glitch': body = <><rect x="0" y="0" width="38" height="24" fill={b} /><rect x="4" y="5" width="26" height="4" fill={a} /><rect x="10" y="13" width="26" height="3" fill={a} /><rect x="0" y="19" width="18" height="2" fill={a} /></>; break;
    default: body = <><defs><linearGradient id={`g-${id}`}><stop offset="0" stopColor={b} /><stop offset="1" stopColor={a} /></linearGradient></defs><rect x="0" y="0" width="38" height="24" fill={`url(#g-${id})`} /></>;
  }
  return <svg viewBox="0 0 38 24" className="tr-glyph" preserveAspectRatio="none">{body}</svg>;
}
