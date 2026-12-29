import { ReactNode, useMemo, useRef, useState } from 'react';
import { addToProject, editor, projectMediaNames, useEditor, useProjectMedia, LeftTab } from '../lib/editor';
import { importFiles, removeMedia, addMedia } from '../lib/actions';
import { api, MediaItem, MediaKind } from '../lib/api';
import { dnd } from './Timeline';
import { fmtTime } from './Controls';
import { Film, Lut, Plus, Folder, Trash, Music, TextIcon } from './Icons';
import { Box, Sticker, Sparkles, Blend, Captions, LayoutGrid, List, FileText, Grid2x2, ScrollText, GalleryVerticalEnd, MessageSquareText, Image as ImageIcon } from 'lucide-react';
import { ModelThumb } from './ModelThumb';
import { PanelHead } from './library/PanelHead';
import { later } from './later';
import { tabKeys } from './focus';
import './LeftPanel.css';
import { fileManager, trashLabel } from '../lib/platform';

const AudioPanel = later(() => import('./library/AudioPanel').then((m) => m.AudioPanel));
const TextPanel = later(() => import('./library/TextPanel').then((m) => m.TextPanel));
const StickersPanel = later(() => import('./library/StickersPanel').then((m) => m.StickersPanel));
const EffectsPanel = later(() => import('./library/EffectsPanel').then((m) => m.EffectsPanel));
const TransitionsPanel = later(() => import('./library/TransitionsPanel').then((m) => m.TransitionsPanel));
const FiltersPanel = later(() => import('./library/FiltersPanel').then((m) => m.FiltersPanel));
const CaptionsPanel = later(() => import('./library/CaptionsPanel').then((m) => m.CaptionsPanel));
const TranscriptPanel = later(() => import('./transcript/TranscriptPanel').then((m) => m.TranscriptPanel));
const MulticamPanel = later(() => import('./multicam/MulticamPanel').then((m) => m.MulticamPanel));
const ScriptPanel = later(() => import('./review/ScriptPanel').then((m) => m.ScriptPanel));
const ShortsPanel = later(() => import('./shorts/ShortsPanel').then((m) => m.ShortsPanel));
const ReviewPanel = later(() => import('./review/ReviewPanel').then((m) => m.ReviewPanel));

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
  { value: 'shorts', label: 'Shorts', icon: <GalleryVerticalEnd size={20} strokeWidth={1.6} /> },
  { value: 'review', label: 'Review', icon: <MessageSquareText size={20} strokeWidth={1.6} /> },
  { value: 'filters', label: 'Filters', icon: <Lut width={20} height={20} /> },
];

/** The vertical icon bar on the far left. */
export function Rail() {
  const tab = useEditor((s) => s.leftTab);
  return (
    <nav className="rail" aria-label="Library" role="tablist" aria-orientation="vertical" onKeyDown={tabKeys}>
      {RAIL.map((r) => (
        <button key={r.value} className={'rail-btn' + (tab === r.value ? ' on' : '')} onClick={() => editor.set({ leftTab: r.value })} title={r.label} aria-label={r.label} role="tab" aria-selected={tab === r.value} tabIndex={tab === r.value ? 0 : -1}>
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
      {tab === 'shorts' && <ShortsPanel />}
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
        <button className="icon-btn" onClick={() => api.reveal('media')} title={`Show media folder in ${fileManager}`}><Folder /></button>
        <button className="btn primary sm" onClick={() => input.current?.click()}><Plus width={13} height={13} /> Import</button>
        <input ref={input} type="file" multiple accept="video/*,image/*,audio/*,.mov,.mkv,.glb" hidden onChange={(e) => { importFiles([...(e.target.files ?? [])], 'media'); e.target.value = ''; }} />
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
          {(['all', 'video', 'image', 'audio', ...(media.some((m) => m.kind === 'model') ? ['model' as const] : [])] as const).map((k) => (
            <button key={k} aria-pressed={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{k === 'all' ? 'All' : k === 'video' ? 'Videos' : k === 'image' ? 'Photos' : k === 'model' ? '3D' : 'Audio'}</button>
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
            <button className={view === 'grid' ? 'on' : ''} onClick={() => pickView('grid')} title="Grid" aria-pressed={view === 'grid'}><LayoutGrid size={13} /></button>
            <button className={view === 'list' ? 'on' : ''} onClick={() => pickView('list')} title="List" aria-pressed={view === 'list'}><List size={13} /></button>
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
        {shown.map((m) => {
          const inEdit = usedNames.has(m.name);
          return (
            <div
              key={m.name}
              className={'media-card' + (inEdit ? ' on' : '') + (picked === m.name ? ' picked' : '')}
              tabIndex={0}
              role="group"
              aria-label={m.name}
              draggable={!m.error}
              onDragStart={(e) => { dnd.item = { type: 'media', media: m }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', m.name); }}
              onDragEnd={() => { dnd.item = null; }}
              onClick={() => setPicked(m.name)}
              onDoubleClick={() => !m.error && use(m)}
              onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget && !m.error) { e.stopPropagation(); use(m); } }}
              title={m.error ? `This file can't be read: ${m.error}` : (m.kind === 'audio' ? `${fmtTime(m.duration)} · ${m.codec}` : m.kind === 'model' ? modelMeta(m) : `${m.width}×${m.height}${m.kind === 'video' ? ` · ${m.fps.toFixed(2)} fps · ${m.codec}` : ''}${m.hdr ? ' · HDR' : ''}`)}
            >
              <div className={'media-thumb ' + m.kind}>
                {/* Behind the picture: seen while it loads, or if it can't be made. */}
                <span className="kind-icon">{m.kind === 'audio' ? <Music width={22} height={22} /> : m.kind === 'image' ? <ImageIcon size={20} strokeWidth={1.6} /> : m.kind === 'model' ? <Box size={20} strokeWidth={1.6} /> : <Film width={20} height={20} />}</span>
                {!m.error && m.kind === 'model' && <ModelThumb name={m.name} />}
                {!m.error && m.kind !== 'audio' && m.kind !== 'model' && <img src={api.thumbUrl(m.name)} loading="lazy" alt="" draggable={false} />}
                <span className="badge">{m.error ? 'Can\'t read' : m.kind === 'image' ? 'Photo' : m.kind === 'model' ? '3D' : fmtTime(m.duration)}</span>
                {m.hdr && <span className="badge tl">HDR</span>}
                {inEdit && <span className="badge tl used">In edit</span>}
                <button className="media-delete" title={others ? `Move to ${trashLabel}` : 'Remove from this project'} aria-label={`${others ? `Move to ${trashLabel}` : 'Remove'}: ${m.name}`} onClick={(e) => { e.stopPropagation(); removeMedia(m, inEdit); }} onDoubleClick={(e) => e.stopPropagation()}><Trash width={13} height={13} /></button>
                {!m.error && (
                  <button className="media-add" title={others ? 'Use in this project' : 'Add to the timeline'} aria-label={`Add ${m.name}`} onClick={(e) => { e.stopPropagation(); use(m); }} onDoubleClick={(e) => e.stopPropagation()}><Plus width={15} height={15} /></button>
                )}
              </div>
              <span className="media-name">{m.name}{view === 'list' && <small>{mediaMeta(m)}</small>}</span>
            </div>
          );
        })}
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

const modelMeta = (m: MediaItem) => `3D model · ${(m.triangles ?? 0).toLocaleString()} triangles`;

function mediaMeta(m: MediaItem) {
  if (m.error) return 'Unreadable';
  if (m.kind === 'audio') return `${fmtTime(m.duration)} · audio`;
  if (m.kind === 'model') return modelMeta(m);
  if (m.kind === 'image') return `${m.width}×${m.height} · photo`;
  return `${fmtTime(m.duration)} · ${m.width}×${m.height}`;
}
