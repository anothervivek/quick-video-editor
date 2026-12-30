import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { useEditor } from '../../lib/editor';
import { TRANSITIONS, TRANSITION_CATEGORIES } from '../../lib/transitions';
import { applyTransition, applyTransitionToAll, clearTransitions, cutsOf, targetCut } from '../../lib/library-actions';
import { drawTransition, transitionProgress } from '../../lib/library-preview';
import { dnd } from '../Timeline';
import { fmtTime } from '../Controls';
import { PanelHead } from './PanelHead';
import { PreviewCard } from './PreviewCard';
import { LabButton, MineCards, useLooks, useMine } from '../fx/MineCards';
import './Library.css';

/** Transitions library: looping previews; click applies at the cut you mean. */
export function TransitionsPanel() {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [allId, setAllId] = useState('dissolve');
  const project = useEditor((s) => s.project);
  const time = useEditor((s) => Math.round(s.time * 10) / 10); // coarse: re-render a few times a second while playing
  const selectedTransition = useEditor((s) => s.selectedTransition);
  const selection = useEditor((s) => s.selection);

  const cuts = useMemo(() => cutsOf(project), [project]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const target = useMemo(() => targetCut(project, time, selectedTransition), [project, time, selectedTransition, selection]);
  const used = target?.to.transition?.id ?? null;
  const withTransition = cuts.filter((k) => k.to.transition).length;

  const mine = useMine(['transition']), looks = useLooks(['transition']);
  const q = query.trim().toLowerCase();
  const myShown = mine.filter((d) => (!category || category === 'Mine') && (!q || d.name.toLowerCase().includes(q)));
  const film = looks.filter((d) => !category && (!q || d.name.toLowerCase().includes(q)));
  const shown = TRANSITIONS.filter((t) => (!category || t.category === category) && (!q || t.name.toLowerCase().includes(q) || t.category.toLowerCase().includes(q)));

  return (
    <>
      <PanelHead title="Transitions"><LabButton /></PanelHead>
      <div className="panel-body">
        <div className={'lib-status' + (target ? '' : ' empty')}>
          {target ? (
            <>
              <b>Cut at {fmtTime(target.t)}</b>
              <span>{target.to.transition ? 'Click another transition to swap it.' : 'Click a transition to put it here, or drag one onto any cut.'}</span>
            </>
          ) : (
            <>
              <b>No cut yet</b>
              <span>Place two clips side by side on a track. A transition plays across the cut between them.</span>
            </>
          )}
        </div>
        <div className="search">
          <Search size={14} />
          <input placeholder="Search transitions" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="chips">
          <button className={category === null ? 'on' : ''} onClick={() => setCategory(null)}>All</button>
          {mine.length > 0 && <button className={category === 'Mine' ? 'on' : ''} onClick={() => setCategory(category === 'Mine' ? null : 'Mine')}>Mine</button>}
          {TRANSITION_CATEGORIES.map((c) => <button key={c} className={category === c ? 'on' : ''} onClick={() => setCategory(category === c ? null : c)}>{c}</button>)}
        </div>
        {myShown.length > 0 && <section className="lib-group">{!category && <h3>Mine</h3>}<MineCards list={myShown} on={used} /></section>}
        {film.length > 0 && <section className="lib-group"><MineCards list={film} on={used} /></section>}
        <div className="lib-grid">
          {shown.map((t) => (
            <PreviewCard
              key={t.id}
              name={t.name}
              on={used === t.id}
              title={target ? `Put ${t.name} on the cut at ${fmtTime(target.t)}` : t.name}
              still={(out) => drawTransition(t.id, t.thumbP ?? 0.35, out)}
              frame={(time, out) => drawTransition(t.id, transitionProgress(time), out)}
              onClick={() => { applyTransition(t.id); setAllId(t.id); }}
              onDragStart={(e) => { dnd.item = { type: 'transition', id: t.id }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', t.name); }}
            />
          ))}
        </div>
        {!shown.length && !myShown.length && !film.length && <p className="hint inline">No transitions match “{query}”.</p>}
        {cuts.length > 0 && (
          <section className="lib-all">
            <div className="row">
              <select className="text-input" value={allId} onChange={(e) => setAllId(e.target.value)}>
                {TRANSITIONS.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <button className="btn sm" onClick={() => applyTransitionToAll(allId)}>Apply to all {cuts.length} cut{cuts.length > 1 ? 's' : ''}</button>
            </div>
            {withTransition > 0 && <button className="btn ghost sm" onClick={clearTransitions}>Remove all transitions ({withTransition})</button>}
          </section>
        )}
      </div>
    </>
  );
}
