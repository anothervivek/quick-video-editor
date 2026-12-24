import { useRef, useState } from 'react';
import { applyPreset, deletePreset, savePreset, useEditor } from '../../lib/editor';
import { clearFilter, tapFilter, useActiveFilter } from '../../lib/filters';
import { importFiles } from '../../lib/actions';
import { api } from '../../lib/api';
import { Folder, Plus, Trash } from '../Icons';
import { PanelHead } from './PanelHead';
import { LooksSection } from './LooksSection';
import { LutPicker } from './LutPicker';
import { fileManager, keys } from '../../lib/platform';

export function FiltersPanel() {
  const luts = useEditor((s) => s.luts);
  const whole = useEditor((s) => s.params.lut.id); // older edits: one LUT on the whole edit
  const layer = useActiveFilter();
  const input = useRef<HTMLInputElement>(null);

  return (
    <>
      <PanelHead title="Filters">
        <button className="icon-btn" onClick={() => api.reveal('luts')} title={`Show LUT folder in ${fileManager}`}><Folder /></button>
        <button className="btn sm" onClick={() => input.current?.click()} title="Add .cube, .png or .jpg LUTs"><Plus width={13} height={13} /> Add LUT</button>
        <input ref={input} type="file" multiple accept=".cube,.png,.jpg,.jpeg" hidden onChange={(e) => { importFiles([...(e.target.files ?? [])], 'lut'); e.target.value = ''; }} />
      </PanelHead>
      <div className="panel-body">
      <p className="hint">Click a filter to add it over the shot at the playhead, or drag it onto the timeline. Click another to swap it, {keys('⇧-click')} to stack.</p>
      <LooksSection />
      <div className="looks-head"><h4>Your LUTs</h4></div>
      {luts.length > 0 && <LutPicker drag value={layer ? layer.adjust.lut.id : whole} onPick={(id, e) => (id ? tapFilter({ lut: id }, e.shiftKey) : clearFilter())} />}

      {luts.length === 0 && <LutDropZone onBrowse={() => input.current?.click()} />}
      <SavedLooks />
      </div>
    </>
  );
}

function LutDropZone({ onBrowse }: { onBrowse: () => void }) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={'lut-drop' + (over ? ' over' : '')}
      onClick={onBrowse}
      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setOver(false); importFiles([...e.dataTransfer.files], 'lut'); }}
    >
      <Plus width={16} height={16} />
      <b>Drop LUTs here</b>
      <span>.png · .jpg · .cube, from Lens Studio, Effect House, Effect Maker</span>
    </div>
  );
}

function SavedLooks() {
  const presets = useEditor((s) => s.presets);
  const [name, setName] = useState('');
  const save = () => {
    const n = name.trim();
    if (!n) return;
    savePreset(n).then(() => setName(''));
  };
  return (
    <section className="saved-looks">
      <h3>My looks</h3>
      <div className="panel-toolbar">
        <input className="text-input" placeholder="Name this look" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
        <button className="btn sm" onClick={save} disabled={!name.trim()}>Save</button>
      </div>
      {!presets.length && <p className="hint inline">Save the filter and every Color setting together, to reuse them in other edits.</p>}
      <div className="preset-list">
        {presets.map((p) => (
          <div key={p.name} className="preset-row">
            <button className="preset-name" onClick={() => applyPreset(p)}>{p.name}</button>
            <button className="icon-btn sm" title="Delete look" onClick={() => confirm(`Delete the look "${p.name}"?`) && deletePreset(p.name)}><Trash width={14} height={14} /></button>
          </div>
        ))}
      </div>
    </section>
  );
}
