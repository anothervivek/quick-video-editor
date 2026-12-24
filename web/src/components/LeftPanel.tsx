import { ReactNode, useMemo, useRef, useState } from 'react';
import { addToProject, editor, projectMediaNames, useEditor, useProjectMedia, savePreset, applyPreset, deletePreset, LeftTab } from '../lib/editor';
import { clearFilter, tapFilter, useActiveFilter } from '../lib/filters';
import { importFiles, removeMedia, addMedia } from '../lib/actions';
import { api, MediaItem, MediaKind } from '../lib/api';
import { dnd } from './Timeline';
import { fmtTime } from './Controls';
import { Film, Lut, Plus, Folder, Search, Trash, Music, TextIcon } from './Icons';
import { Sticker, Sparkles, Blend, Captions, LayoutGrid, List, FileText, Grid2x2, ScrollText, MessageSquareText } from 'lucide-react';
import { PanelHead } from './library/PanelHead';
import { TextPanel } from './library/TextPanel';
import { AudioPanel } from './library/AudioPanel';
import { StickersPanel } from './library/StickersPanel';
import { EffectsPanel } from './library/EffectsPanel';
import { TransitionsPanel } from './library/TransitionsPanel';
import { CaptionsPanel } from './library/CaptionsPanel';
import { TranscriptPanel } from './transcript/TranscriptPanel';
import { MulticamPanel } from './multicam/MulticamPanel';
import { ScriptPanel } from './review/ScriptPanel';
import { ReviewPanel } from './review/ReviewPanel';
import { LooksSection } from './library/LooksSection';
import { LutPicker } from './library/LutPicker';
import './LeftPanel.css';

const RAIL: { value: LeftTab; label: string; icon: ReactNode }[] = [
  { value: 'media', label: 'Media', icon: <Film width={20} height={20} /> },
  { value: 'audio', label: 'Audio', icon: <Music width={20} height={20} /> },
  { value: 'text', label: 'Text', icon: <TextIcon width={20} height={20} /> },
  { value: 'stickers', label: 'Stickers', icon: <Sticker size={20} strokeWidth={1.6} /> },
  { value: 'effects', label: 'Effects', icon: <Sparkles size={20} strokeWidth={1.6} /> },
  { value: 'transitions', label: 'Transitions', icon: <Blend size={20} strokeWidth={1.6} /> },
  { value: 'captions', label: 'Captions', icon: <Captions size={20} strokeWidth={1.6} /> },
  { value: 'transcript', label: 'Transcript', icon: <FileText size={20} strokeWidth={1.6} /> },
  { value: 'multicam', label: 'Multicam', icon: <Grid2x2 size={20} strokeWidth={1.6} /> },
  { value: 'script', label: 'Script', icon: <ScrollText size={20} strokeWidth={1.6} /> },
  { value: 'review', label: 'Review', icon: <MessageSquareText size={20} strokeWidth={1.6} /> },
  { value: 'filters', label: 'Filters', icon: <Lut width={20} height={20} /> },
];

/** The vertical icon bar on the far left. */
export function Rail() {
  const tab = useEditor((s) => s.leftTab);
  return (
    <nav className="rail" aria-label="Library">
      {RAIL.map((r) => (
        <button key={r.value} className={'rail-btn' + (tab === r.value ? ' on' : '')} onClick={() => editor.set({ leftTab: r.value })} title={r.label} aria-current={tab === r.value}>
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
      {tab === 'audio' && <AudioPanel />}
      {tab === 'text' && <TextPanel />}
      {tab === 'stickers' && <StickersPanel />}
      {tab === 'effects' && <EffectsPanel />}
      {tab === 'transitions' && <TransitionsPanel />}
      {tab === 'captions' && <CaptionsPanel />}
      {tab === 'transcript' && <TranscriptPanel />}
      {tab === 'multicam' && <MulticamPanel />}
      {tab === 'script' && <ScriptPanel />}
      {tab === 'review' && <ReviewPanel />}
      {tab === 'filters' && <FiltersPanel />}
    </aside>
  );
}

function MediaPanel() {
  const mine = useProjectMedia();
  const all = useEditor((s) => s.media);
  const [others, setOthers] = useState(false); // showing the files of other projects
  const rest = all.length - mine.length;
  const media = useMemo(() => { if (!others) return mine; const names = projectMediaNames(); return all.filter((m) => !names.has(m.name)); }, [others, mine, all]);
  const used = useEditor((s) => s.project.clips);
  const uploads = useEditor((s) => s.uploads);
  const input = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<'all' | MediaKind>('all');
  const [picked, setPicked] = useState<string | null>(null);
  const [sort, setSort] = useState<MediaSort>(() => (localStorage.getItem('qve.media.sort') as MediaSort) || 'newest');
  const [view, setView] = useState<'grid' | 'list'>(() => (localStorage.getItem('qve.media.view') === 'list' ? 'list' : 'grid'));
  const usedNames = useMemo(() => new Set(used.map((c) => c.media)), [used]);
  const shown = useMemo(() => sortMedia(media.filter((m) => filter === 'all' || m.kind === filter), sort), [media, filter, sort]);
  const use = (m: MediaItem) => { if (!others) return addMedia(m); addToProject([m.name]); if (rest <= 1) setOthers(false); };
  const pickSort = (v: MediaSort) => { setSort(v); localStorage.setItem('qve.media.sort', v); };
  const pickView = (v: 'grid' | 'list') => { setView(v); localStorage.setItem('qve.media.view', v); };

  return (
    <>
      <PanelHead title="Media">
        <button className="icon-btn" onClick={() => api.reveal('media')} title="Show media folder in Finder"><Folder /></button>
        <button className="btn primary sm" onClick={() => input.current?.click()}><Plus width={13} height={13} /> Import</button>
        <input ref={input} type="file" multiple accept="video/*,image/*,audio/*,.mov,.mkv" hidden onChange={(e) => { importFiles([...(e.target.files ?? [])], 'media'); e.target.value = ''; }} />
      </PanelHead>
      <div className="panel-body">
      {others && (
        <div className="row space">
          <span className="hint">Files from other projects. Press + to use one here.</span>
          <button className="btn sm" onClick={() => setOthers(false)}>Back</button>
        </div>
      )}
      {media.length > 0 && (
        <div className="chips">
          {(['all', 'video', 'image', 'audio'] as const).map((k) => (
            <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{k === 'all' ? 'All' : k === 'video' ? 'Videos' : k === 'image' ? 'Photos' : 'Audio'}</button>
          ))}
        </div>
      )}
      {media.length > 1 && (
        <div className="media-tools">
          <label className="media-sort">
            <span>Sort</span>
            <select value={sort} onChange={(e) => pickSort(e.target.value as MediaSort)}>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="name">Name</option>
              <option value="duration">Longest first</option>
            </select>
          </label>
          <div className="segmented media-view">
            <button className={view === 'grid' ? 'on' : ''} onClick={() => pickView('grid')} title="Grid"><LayoutGrid size={13} /></button>
            <button className={view === 'list' ? 'on' : ''} onClick={() => pickView('list')} title="List"><List size={13} /></button>
          </div>
        </div>
      )}
      {uploads.map((u) => (
        <div key={u.name} className="upload-row">
          <span>{u.name}</span>
          <div className="bar"><div style={{ width: `${u.progress * 100}%` }} /></div>
        </div>
      ))}
      {!others && !media.length && !uploads.length && (
        <button className="drop-card" onClick={() => input.current?.click()}>
          <Plus width={18} height={18} />
          <b>Import videos, photos or music</b>
          <span>or drop files anywhere in the window</span>
        </button>
      )}
      <div className={view === 'list' ? 'media-grid list' : 'media-grid'}>
        {shown.map((m) => (
          <button
            key={m.name}
            className={'media-card' + (usedNames.has(m.name) ? ' on' : '') + (picked === m.name ? ' picked' : '')}
            draggable={!m.error}
            onDragStart={(e) => { dnd.item = { type: 'media', media: m }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', m.name); }}
            onDragEnd={() => { dnd.item = null; }}
            onClick={() => setPicked(m.name)}
            onDoubleClick={() => !m.error && use(m)}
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
                title={others ? 'Move to Trash' : 'Remove from this project'}
                onClick={(e) => { e.stopPropagation(); removeMedia(m, usedNames.has(m.name)); }}
              ><Trash width={13} height={13} /></span>
              {!m.error && (
                <span role="button" className="media-add" title={others ? 'Use in this project' : 'Add to the timeline'} onClick={(e) => { e.stopPropagation(); use(m); }}><Plus width={15} height={15} /></span>
              )}
            </div>
            <span className="media-name">{m.name}{view === 'list' && <small>{mediaMeta(m)}</small>}</span>
          </button>
        ))}
      </div>
      {!others && rest > 0 && <button className="link small media-others" onClick={() => setOthers(true)}>Files from other projects ({rest})</button>}
      {!others && media.length > 0 && <p className="hint inline">Press + or double-click to add a file to the end of the timeline, or drag it onto a track.</p>}
      </div>
    </>
  );
}

type MediaSort = 'newest' | 'oldest' | 'name' | 'duration';

function sortMedia(items: MediaItem[], sort: MediaSort): MediaItem[] {
  const out = [...items];
  const byName = (a: MediaItem, b: MediaItem) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  if (sort === 'name') return out.sort(byName);
  if (sort === 'duration') return out.sort((a, b) => (b.duration || 0) - (a.duration || 0) || byName(a, b));
  if (sort === 'oldest') return out.sort((a, b) => (a.mtime || 0) - (b.mtime || 0));
  return out.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
}

function mediaMeta(m: MediaItem) {
  if (m.error) return 'Unreadable';
  if (m.kind === 'audio') return `${fmtTime(m.duration)} · audio`;
  if (m.kind === 'image') return `${m.width}×${m.height} · photo`;
  return `${fmtTime(m.duration)} · ${m.width}×${m.height}`;
}

function FiltersPanel() {
  const luts = useEditor((s) => s.luts);
  const whole = useEditor((s) => s.params.lut.id); // older edits: one LUT on the whole edit
  const layer = useActiveFilter();
  const input = useRef<HTMLInputElement>(null);

  return (
    <>
      <PanelHead title="Filters">
        <button className="icon-btn" onClick={() => api.reveal('luts')} title="Show LUT folder in Finder"><Folder /></button>
        <button className="btn sm" onClick={() => input.current?.click()} title="Add .cube, .png or .jpg LUTs"><Plus width={13} height={13} /> Add LUT</button>
        <input ref={input} type="file" multiple accept=".cube,.png,.jpg,.jpeg" hidden onChange={(e) => { importFiles([...(e.target.files ?? [])], 'lut'); e.target.value = ''; }} />
      </PanelHead>
      <div className="panel-body">
      <p className="hint">Tap a filter to add it over the shot at the playhead, or drag it onto the timeline. Tap another to swap it, ⇧-click to stack.</p>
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
