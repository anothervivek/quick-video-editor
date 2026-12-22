import { ReactNode, useMemo, useRef, useState } from 'react';
import { editor, useEditor, setParams, savePreset, applyPreset, deletePreset, captureThumbSource, LeftTab } from '../lib/editor';
import { importFiles, removeMedia, addMedia, addText, TEXT_PRESETS } from '../lib/actions';
import { activeVideo } from '../lib/engine';
import { api, MediaKind } from '../lib/api';
import { DEFAULT_TEXT } from '../lib/project';
import { dnd } from './Timeline';
import { Slider, fmtTime } from './Controls';
import { Film, Lut, Plus, Folder, Search, Trash, Music, TextIcon } from './Icons';

const RAIL: { value: LeftTab; label: string; icon: ReactNode }[] = [
  { value: 'media', label: 'Media', icon: <Film width={20} height={20} /> },
  { value: 'text', label: 'Text', icon: <TextIcon width={20} height={20} /> },
  { value: 'filters', label: 'Filters', icon: <Lut width={20} height={20} /> },
];

/** The vertical icon bar on the far left. */
export function Rail() {
  const tab = useEditor((s) => s.leftTab);
  return (
    <nav className="rail">
      {RAIL.map((r) => (
        <button key={r.value} className={'rail-btn' + (tab === r.value ? ' on' : '')} onClick={() => editor.set({ leftTab: r.value })}>
          {r.icon}
          <span>{r.label}</span>
        </button>
      ))}
    </nav>
  );
}

export function LeftPanel() {
  const tab = useEditor((s) => s.leftTab);
  return (
    <aside className="panel left">
      {tab === 'media' && <MediaPanel />}
      {tab === 'text' && <TextPanel />}
      {tab === 'filters' && <FiltersPanel />}
    </aside>
  );
}

function PanelHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="panel-head">
      <h2>{title}</h2>
      <div className="row">{children}</div>
    </header>
  );
}

function MediaPanel() {
  const media = useEditor((s) => s.media);
  const used = useEditor((s) => s.project.clips);
  const uploads = useEditor((s) => s.uploads);
  const input = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<'all' | MediaKind>('all');
  const usedNames = useMemo(() => new Set(used.map((c) => c.media)), [used]);
  const shown = media.filter((m) => filter === 'all' || m.kind === filter);

  return (
    <>
      <PanelHead title="Media">
        <button className="icon-btn" onClick={() => api.reveal('media')} title="Show media folder in Finder"><Folder /></button>
        <button className="btn primary sm" onClick={() => input.current?.click()}><Plus width={13} height={13} /> Import</button>
        <input ref={input} type="file" multiple accept="video/*,image/*,audio/*,.mov,.mkv" hidden onChange={(e) => { importFiles([...(e.target.files ?? [])], 'media'); e.target.value = ''; }} />
      </PanelHead>
      <div className="panel-body">
      {media.length > 0 && (
        <div className="chips">
          {(['all', 'video', 'image', 'audio'] as const).map((k) => (
            <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{k === 'all' ? 'All' : k === 'video' ? 'Videos' : k === 'image' ? 'Photos' : 'Audio'}</button>
          ))}
        </div>
      )}
      {uploads.map((u) => (
        <div key={u.name} className="upload-row">
          <span>{u.name}</span>
          <div className="bar"><div style={{ width: `${u.progress * 100}%` }} /></div>
        </div>
      ))}
      {!media.length && !uploads.length && (
        <button className="drop-card" onClick={() => input.current?.click()}>
          <Plus width={18} height={18} />
          <b>Import videos, photos or music</b>
          <span>or drop files anywhere in the window</span>
        </button>
      )}
      <div className="media-grid">
        {shown.map((m) => (
          <button
            key={m.name}
            className={'media-card' + (usedNames.has(m.name) ? ' on' : '')}
            draggable={!m.error}
            onDragStart={(e) => { dnd.item = { type: 'media', media: m }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', m.name); }}
            onDragEnd={() => { dnd.item = null; }}
            onClick={() => addMedia(m)}
            title={m.error || (m.kind === 'audio' ? `${fmtTime(m.duration)} · ${m.codec}` : `${m.width}×${m.height}${m.kind === 'video' ? ` · ${m.fps.toFixed(2)} fps · ${m.codec}` : ''}${m.hdr ? ' · HDR' : ''}`)}
          >
            <div className={'media-thumb ' + m.kind}>
              {!m.error && m.kind !== 'audio' && <img src={api.thumbUrl(m.name)} loading="lazy" alt="" draggable={false} />}
              {m.kind === 'audio' && <Music width={22} height={22} />}
              <span className="badge">{m.error ? 'error' : m.kind === 'image' ? 'photo' : fmtTime(m.duration)}</span>
              {m.hdr && <span className="badge tl">HDR</span>}
              {usedNames.has(m.name) && <span className="badge tl used">In edit</span>}
              <span
                role="button"
                className="media-delete"
                title="Move to Trash"
                onClick={(e) => { e.stopPropagation(); if (confirm(`Move "${m.name}" to the Trash?${usedNames.has(m.name) ? ' Its clips will be removed from the timeline.' : ''}`)) removeMedia(m); }}
              ><Trash width={13} height={13} /></span>
            </div>
            <span className="media-name">{m.name}</span>
          </button>
        ))}
      </div>
      {media.length > 0 && <p className="hint inline">Click a file to add it to the end of the timeline, or drag it onto a track.</p>}
      </div>
    </>
  );
}

function TextPanel() {
  return (
    <>
      <PanelHead title="Text" />
      <div className="panel-body">
      <p className="hint">Click a style to add it at the playhead, or drag it onto the timeline. Double-click text in the player to change the words.</p>
      <div className="text-presets">
        {TEXT_PRESETS.map((t) => {
          const st = { ...DEFAULT_TEXT, ...t.style };
          return (
            <button
              key={t.id}
              className="text-preset"
              draggable
              onDragStart={(e) => { dnd.item = { type: 'text', preset: t.id }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', t.label); }}
              onDragEnd={() => { dnd.item = null; }}
              onClick={() => addText(t.id)}
            >
              <span
                className="text-preset-sample"
                style={{
                  fontFamily: st.font,
                  fontWeight: st.bold ? 700 : 400,
                  fontStyle: st.italic ? 'italic' : 'normal',
                  fontSize: Math.min(26, Math.max(12, st.size / 4)),
                  color: st.color,
                  WebkitTextStroke: st.stroke ? `${Math.min(1.5, st.stroke / 4)}px ${st.strokeColor}` : undefined,
                  background: st.background ? st.bgColor : undefined,
                  padding: st.background ? '2px 6px' : undefined,
                  borderRadius: 3,
                  textAlign: st.align,
                }}
              >{st.content.split('\n')[0]}</span>
              <span className="text-preset-label">{t.label}</span>
            </button>
          );
        })}
      </div>
      </div>
    </>
  );
}

function FiltersPanel() {
  const luts = useEditor((s) => s.luts);
  const info = useEditor((s) => s.lutInfo);
  const lut = useEditor((s) => s.params.lut);
  const hasClips = useEditor((s) => s.project.clips.some((c) => c.kind === 'video'));
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const categories = useMemo(() => [...new Set(luts.map((l) => l.category).filter(Boolean))], [luts]);
  const shown = luts.filter((l) => (category === null || l.category === category) && l.name.toLowerCase().includes(query.toLowerCase()));
  const pick = (id: string | null) => setParams((p) => ({ ...p, lut: { ...p.lut, id } }));
  const current = luts.find((l) => l.id === lut.id);

  return (
    <>
      <PanelHead title="Filters">
        <button className="icon-btn" onClick={() => api.reveal('luts')} title="Show LUT folder in Finder"><Folder /></button>
        <button className="btn sm" onClick={() => input.current?.click()} title="Add .cube, .png or .jpg LUTs"><Plus width={13} height={13} /> Add LUT</button>
        <input ref={input} type="file" multiple accept=".cube,.png,.jpg,.jpeg" hidden onChange={(e) => { importFiles([...(e.target.files ?? [])], 'lut'); e.target.value = ''; }} />
      </PanelHead>
      <div className="panel-body">
      <p className="hint">A filter (LUT) colors every clip in the edit. Fine-tune it in the <b>Color</b> tab on the right.</p>
      <div className="search">
        <Search width={14} height={14} />
        <input placeholder="Search filters" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>

      {current && (
        <div className="lut-active">
          <div className="lut-active-name">
            <span>{current.name}</span>
            <span className="dim small">{info[current.id]?.layout}</span>
          </div>
          <Slider label="Intensity" value={lut.intensity} min={0} max={100} defaultValue={100} onChange={(v) => setParams((p) => ({ ...p, lut: { ...p.lut, intensity: v } }))} format={(v) => `${Math.round(v)}%`} />
        </div>
      )}

      {categories.length > 0 && (
        <div className="chips">
          <button className={category === null ? 'on' : ''} onClick={() => setCategory(null)}>All</button>
          {categories.map((c) => <button key={c} className={category === c ? 'on' : ''} onClick={() => setCategory(c)}>{c}</button>)}
        </div>
      )}

      <div className="lut-grid">
        <button className={'lut-card' + (lut.id === null ? ' on' : '')} onClick={() => pick(null)}>
          <div className="lut-thumb">{info['']?.thumb && <img src={info[''].thumb} alt="" />}</div>
          <span>None</span>
        </button>
        {shown.map((l) => {
          const i = info[l.id];
          return (
            <button key={l.id} className={'lut-card' + (lut.id === l.id ? ' on' : '') + (i?.error ? ' bad' : '')} onClick={() => !i?.error && pick(l.id)} title={i?.error ?? i?.layout ?? ''}>
              <div className="lut-thumb">{i?.thumb ? <img src={i.thumb} alt="" /> : <span className="dim small">{i?.error ? 'Unreadable' : '…'}</span>}</div>
              <span>{l.name}</span>
            </button>
          );
        })}
      </div>

      {luts.length === 0 && <LutDropZone onBrowse={() => input.current?.click()} />}
      {hasClips && luts.length > 0 && (
        <button className="btn ghost sm full" onClick={() => captureThumbSource(activeVideo())}>Refresh thumbnails from the current frame</button>
      )}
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
