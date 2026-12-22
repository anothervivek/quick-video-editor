import { useState } from 'react';
import { CopyCheck, Play, Trash2 } from 'lucide-react';
import { editor, setProject, toast } from '../../lib/editor';
import { TRANSITIONS, TRANSITION_CATEGORIES, DEFAULT_TRANSITION_DUR, transitionById } from '../../lib/transitions';
import { Clip, Project, clipDur, prevAdjacent } from '../../lib/project';
import { Section, Slider } from '../Controls';
import { previewSpan } from './AnimationTab';

/** Longest a transition into `c` can be (no longer than either clip it joins). */
export function maxTransition(p: Project, c: Clip): number {
  const prev = prevAdjacent(p, c);
  return Math.max(0.1, Math.min(3, clipDur(c), prev ? clipDur(prev) : 0));
}

const setTransition = (id: string, t: Clip['transition']) =>
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, transition: t } : c)) }), `transition:${id}`);

/** Settings for the selected transition (the cut into `clip`). */
export function TransitionPanel({ clip, project }: { clip: Clip; project: Project }) {
  const [cat, setCat] = useState<string>('All');
  const prev = prevAdjacent(project, clip);
  const tr = clip.transition;
  const max = maxTransition(project, clip);
  const list = TRANSITIONS.filter((t) => cat === 'All' || t.category === cat);

  const pick = (id: string) => {
    const dur = Math.min(max, tr?.dur ?? DEFAULT_TRANSITION_DUR);
    setTransition(clip.id, { id, dur });
    previewSpan(Math.max(0, clip.start - dur / 2 - 0.3), clip.start + dur / 2 + 0.3);
  };

  const applyAll = () => {
    if (!tr) return;
    let n = 0;
    setProject((p) => ({
      ...p,
      clips: p.clips.map((c) => {
        if (!prevAdjacent(p, c)) return c;
        n++;
        return { ...c, transition: { id: tr.id, dur: Math.min(tr.dur, maxTransition(p, c)) } };
      }),
    }));
    toast(`Used on ${n} cut${n === 1 ? '' : 's'}`);
  };

  const remove = () => {
    setTransition(clip.id, null);
    editor.set({ selectedTransition: null });
  };

  return (
    <>
      <div className="layer-title">
        <b>{tr ? transitionById(tr.id)?.name ?? 'Transition' : 'Transition'}</b>
        <span className="dim small">{prev ? 'Between two clips on the same track' : 'This clip has no clip right before it, so there is nothing to transition from.'}</span>
      </div>
      <Section id="tr-type" title="Style">
        <div className="chips">
          {['All', ...TRANSITION_CATEGORIES].map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>)}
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
      {tr && (
        <Section id="tr-time" title="Timing">
          <Slider label="Duration" value={Math.min(tr.dur, max)} min={0.1} max={max} step={0.05} defaultValue={DEFAULT_TRANSITION_DUR} onChange={(dur) => setTransition(clip.id, { ...tr, dur })} format={(v) => `${v.toFixed(2)} s`} />
          <div className="row">
            <button className="btn sm grow" onClick={() => previewSpan(Math.max(0, clip.start - tr.dur / 2 - 0.3), clip.start + tr.dur / 2 + 0.3)}><Play size={12} /> Preview</button>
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
