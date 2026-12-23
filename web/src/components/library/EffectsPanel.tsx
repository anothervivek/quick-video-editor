import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { useEditor } from '../../lib/editor';
import { EFFECT_CATEGORIES, LIBRARY_EFFECTS } from '../../lib/effects';
import { addEffectClip } from '../../lib/timeline-actions';
import { applyEffectToClip } from '../../lib/library-actions';
import { drawEffect } from '../../lib/library-preview';
import { dnd } from '../Timeline';
import { PanelHead } from './PanelHead';
import { PreviewCard } from './PreviewCard';
import { SampleToggle } from './SampleToggle';
import './Library.css';

const clipLabel = (kind: string) => (kind === 'video' ? 'video' : kind === 'image' ? 'photo' : kind === 'text' ? 'text' : kind === 'sticker' ? 'sticker' : 'clip');

/** Effects library: live previews; click adds an effect layer, or applies to the selected clip. */
export function EffectsPanel() {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [target, setTarget] = useState<'layer' | 'clip'>('clip');
  const selection = useEditor((s) => s.selection);
  const clips = useEditor((s) => s.project.clips);
  const selected = useMemo(() => {
    if (selection.length !== 1) return null;
    const c = clips.find((x) => x.id === selection[0]);
    return c && c.kind !== 'audio' && c.kind !== 'effect' ? c : null;
  }, [selection, clips]);
  const onClip = !!selected && target === 'clip';

  const q = query.trim().toLowerCase();
  const shown = LIBRARY_EFFECTS.filter((e) => (!category || e.category === category) && (!q || e.name.toLowerCase().includes(q) || e.category.toLowerCase().includes(q)));
  const groups = EFFECT_CATEGORIES.map((cat) => ({ cat, items: shown.filter((e) => e.category === cat) })).filter((g) => g.items.length);

  const use = (id: string) => (onClip && selected ? applyEffectToClip(selected.id, id) : addEffectClip(id));

  return (
    <>
      <PanelHead title="Effects">
        <SampleToggle />
      </PanelHead>
      <div className="panel-body">
        <p className="hint">Hover to preview. Click to add at the playhead, or drag onto the timeline. An effect layer changes everything under it.</p>
        {selected && (
          <div className="lib-target">
            <span>Click adds</span>
            <div className="segmented">
              <button className={target === 'clip' ? 'on' : ''} onClick={() => setTarget('clip')}>To selected {clipLabel(selected.kind)}</button>
              <button className={target === 'layer' ? 'on' : ''} onClick={() => setTarget('layer')}>As effect layer</button>
            </div>
          </div>
        )}
        <div className="search">
          <Search size={14} />
          <input placeholder="Search effects" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="chips">
          <button className={category === null ? 'on' : ''} onClick={() => setCategory(null)}>All</button>
          {EFFECT_CATEGORIES.map((c) => <button key={c} className={category === c ? 'on' : ''} onClick={() => setCategory(category === c ? null : c)}>{c}</button>)}
        </div>
        {groups.map((g) => (
          <section key={g.cat} className="lib-group">
            {!category && <h3>{g.cat}</h3>}
            <div className="lib-grid">
              {g.items.map((e) => (
                <PreviewCard
                  key={e.id}
                  name={e.name}
                  title={onClip ? `Apply ${e.name} to the selected clip` : `Add ${e.name} at the playhead`}
                  still={(out) => drawEffect(e.id, e.thumbT ?? 0.9, out)}
                  frame={(t, out) => drawEffect(e.id, t + 0.3, out)}
                  onClick={() => use(e.id)}
                  onDragStart={(ev) => { dnd.item = { type: 'effect', id: e.id }; ev.dataTransfer.effectAllowed = 'copy'; ev.dataTransfer.setData('text/plain', e.name); }}
                />
              ))}
            </div>
          </section>
        ))}
        {!groups.length && <p className="hint inline">No effects match “{query}”.</p>}
      </div>
    </>
  );
}
