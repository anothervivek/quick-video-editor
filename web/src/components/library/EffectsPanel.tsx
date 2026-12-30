import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { useEditor } from '../../lib/editor';
import { EFFECT_CATEGORIES, LIBRARY_EFFECTS, effectById } from '../../lib/effects';
import { isFilter } from '../../lib/project';
import { addEffectClip } from '../../lib/timeline-actions';
import { setLayerParams, swapLayerEffect } from '../../lib/library-actions';
import { drawEffect } from '../../lib/library-preview';
import { EffectStyles } from '../inspector/EffectsTab';
import { dnd } from '../Timeline';
import { PanelHead } from './PanelHead';
import { PreviewCard } from './PreviewCard';
import { SampleToggle } from './SampleToggle';
import { LabButton, MineCards, useLooks, useMine } from '../fx/MineCards';
import { placeShader, swapLayer } from '../../lib/fx/lab';
import './Library.css';
import { keys } from '../../lib/platform';

const FILM = 'Film looks';

/** Effects library: live previews. Tap or drag one onto the timeline as a layer; with a layer selected, a tap swaps its effect. */
export function EffectsPanel() {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const selection = useEditor((s) => s.selection);
  const clips = useEditor((s) => s.project.clips);
  const layer = useMemo(() => {
    if (selection.length !== 1) return null;
    const c = clips.find((x) => x.id === selection[0]);
    return c?.kind === 'effect' && !isFilter(c) ? c : null;
  }, [selection, clips]);
  const def = effectById(layer?.effect?.id ?? '');

  const mine = useMine(['effect', 'generator']), looks = useLooks(['effect', 'generator']);
  const q = query.trim().toLowerCase();
  const myShown = mine.filter((d) => (!category || category === 'Mine') && (!q || d.name.toLowerCase().includes(q)));
  const film = looks.filter((d) => (!category || category === FILM) && (!q || `${d.name} ${FILM}`.toLowerCase().includes(q)));
  const shown = LIBRARY_EFFECTS.filter((e) => (!category || e.category === category) && (!q || e.name.toLowerCase().includes(q) || e.category.toLowerCase().includes(q) || !!e.styles?.some((s) => s.name.toLowerCase().includes(q))));
  const groups = EFFECT_CATEGORIES.map((cat) => ({ cat, items: shown.filter((e) => e.category === cat) })).filter((g) => g.items.length);

  const use = (id: string, stack = false) => (layer && !stack ? swapLayerEffect(layer.id, id) : addEffectClip(id));

  return (
    <>
      <PanelHead title="Effects">
        <LabButton />
        <SampleToggle />
      </PanelHead>
      <div className="panel-body">
        <p className="hint">Click an effect to add it at the playhead, or drag it onto the timeline. Click another to swap it, {keys('⇧-click')} to add one more.</p>
        {layer?.effect && def?.styles && (
          <div className="fx-applied">
            <span className="dim small">{def.name} style</span>
            <EffectStyles def={def} params={layer.effect.params} onPick={(p) => setLayerParams(layer.id, p)} />
          </div>
        )}
        <div className="search">
          <Search size={14} />
          <input placeholder="Search effects" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="chips">
          <button className={category === null ? 'on' : ''} onClick={() => setCategory(null)}>All</button>
          {mine.length > 0 && <button className={category === 'Mine' ? 'on' : ''} onClick={() => setCategory(category === 'Mine' ? null : 'Mine')}>Mine</button>}
          {looks.length > 0 && <button className={category === FILM ? 'on' : ''} onClick={() => setCategory(category === FILM ? null : FILM)}>{FILM}</button>}
          {EFFECT_CATEGORIES.map((c) => <button key={c} className={category === c ? 'on' : ''} onClick={() => setCategory(category === c ? null : c)}>{c}</button>)}
        </div>
        {myShown.length > 0 && (
          <section className="lib-group">
            {!category && <h3>Mine</h3>}
            <MineCards list={myShown} on={layer?.effect?.id} onUse={(d, e) => (layer && !e.shiftKey && d.kind === 'effect' ? swapLayer(layer.id, d) : placeShader(d))} />
          </section>
        )}
        {film.length > 0 && (
          <section className="lib-group">
            {!category && <h3>{FILM}</h3>}
            <MineCards list={film} on={layer?.effect?.id} onUse={(d, e) => (layer && !e.shiftKey && d.kind === 'effect' ? swapLayer(layer.id, d) : placeShader(d))} />
          </section>
        )}
        {groups.map((g) => (
          <section key={g.cat} className="lib-group">
            {!category && <h3>{g.cat}</h3>}
            <div className="lib-grid">
              {g.items.map((e) => (
                <PreviewCard
                  key={e.id}
                  name={e.name}
                  title={layer ? `Swap the layer's effect for ${e.name} (${keys('⇧-click')} to add another layer)` : `Add ${e.name} at the playhead`}
                  on={layer?.effect?.id === e.id}
                  still={(out) => drawEffect(e.id, e.thumbT ?? 0.9, out)}
                  frame={(t, out) => drawEffect(e.id, t + 0.3, out)}
                  onClick={(ev) => use(e.id, ev.shiftKey)}
                  onDragStart={(ev) => { dnd.item = { type: 'effect', id: e.id }; ev.dataTransfer.effectAllowed = 'copy'; ev.dataTransfer.setData('text/plain', e.name); }}
                />
              ))}
            </div>
          </section>
        ))}
        {!groups.length && !myShown.length && !film.length && <p className="hint inline">No effects match “{query}”.</p>}
      </div>
    </>
  );
}
