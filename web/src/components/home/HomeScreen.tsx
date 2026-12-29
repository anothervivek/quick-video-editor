import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Copy, FolderInput, FolderOpen, MoreHorizontal, Pencil, Plus, Settings, Trash2, Upload } from 'lucide-react';
import { editor, toast, useEditor } from '../../lib/editor';
import { api } from '../../lib/api';
import { app, openSettings } from '../../lib/appState';
import { UpdateChip } from '../update/Update';
import { fmtTime } from '../Controls';
import { useDialog, useMenu } from '../focus';
import { MadeBy, useAppVersion } from '../about/MadeBy';
import {
  ProjectEntry, deleteProject, duplicateProject, listProjects, newProject, openProject, projectThumbUrl, renameProject, useFiles,
} from '../topbar/projectFiles';
import { CapcutDialog } from '../capcut/CapcutDialog';
import './HomeScreen.css';
import { keys, trashLabel } from '../../lib/platform';

const ASPECTS: { value: string; label: string; hint: string; w: number; h: number }[] = [
  { value: '16:9', label: 'Landscape', hint: '16:9 · 1920×1080', w: 16, h: 9 },
  { value: '9:16', label: 'Vertical', hint: '9:16 · 1080×1920', w: 9, h: 16 },
  { value: '1:1', label: 'Square', hint: '1:1 · 1080×1080', w: 1, h: 1 },
  { value: '4:5', label: 'Portrait', hint: '4:5 · 1080×1350', w: 4, h: 5 },
];

const close = () => app.set({ homeOpen: false });

/** The shape drawn on a "new project" card, fitted in 100×58 px. */
const shapeSize = (w: number, h: number) => { const k = Math.min(100 / w, 58 / h); return { width: Math.round(w * k), height: Math.round(h * k) }; };

/** Start screen: new project by shape, recent projects, and the way back to the open edit. */
export function HomeScreen({ onImport }: { onImport: () => void }) {
  const project = useEditor((s) => s.project);
  const savedName = useFiles((s) => s.savedName);
  const version = useAppVersion();
  const [items, setItems] = useState<ProjectEntry[] | null>(null);
  const load = () => listProjects().then(setItems).catch(() => setItems([]));
  useEffect(() => { load(); }, []);

  const [capcut, setCapcut] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, project.clips.length ? close : undefined);

  const start = (aspect: string) => { newProject(aspect); close(); };
  const open = async (name: string) => {
    try { await openProject(name); close(); } catch (e) { toast((e as Error).message); }
  };
  const hasEdit = project.clips.length > 0;

  return (
    <div className="home-screen" ref={box} tabIndex={-1}>
      <header className="home-head">
        <div className="home-brand">
          <span className="logo" />
          <b>Quick Video Editor</b>
          {version && <span className="dim small">v{version}</span>}
        </div>
        <div className="row">
          <UpdateChip />
          <button className="btn ghost" onClick={() => openSettings()} title={keys('Settings (⌘,)')}><Settings size={14} /> Settings</button>
          {hasEdit && (
            <button className="btn primary" onClick={close}>
              Continue {project.name || savedName ? `“${project.name || savedName}”` : 'editing'} <ArrowRight size={14} />
            </button>
          )}
        </div>
      </header>

      <div className="home-body">
        <section className="home-new">
          <h2>New project</h2>
          <p className="hint">Pick a shape. You can change it later in Project settings.</p>
          <div className="home-aspects">
            {ASPECTS.map((a) => (
              <button key={a.value} className="home-aspect" onClick={() => start(a.value)} data-aspect={a.value}>
                <span className="home-shape-box"><i style={shapeSize(a.w, a.h)} /></span>
                <b>{a.label}</b>
                <span className="dim small">{a.hint}</span>
              </button>
            ))}
          </div>
          <div className="home-actions">
            <button className="btn" onClick={() => { close(); onImport(); }}><Upload size={14} /> Import media</button>
            <button className="btn ghost" onClick={() => { api.reveal('media'); }}><FolderOpen size={14} /> Media folder</button>
            <button className="btn ghost" onClick={() => setCapcut(true)}><FolderInput size={14} /> From CapCut</button>
          </div>
          {!hasEdit && <button className="home-skip" onClick={close}>Go to the editor with an empty project</button>}
        </section>

        <section className="home-recent">
          <div className="row space">
            <h2>Recent projects</h2>
            {!!items?.length && <span className="dim small">{items.length} saved</span>}
          </div>
          {items === null && <p className="dim">Loading…</p>}
          {items?.length === 0 && (
            <div className="home-empty">
              <Plus size={18} />
              <p>No saved projects yet.</p>
              <p className="hint">Start one on the left. Save it with {keys('⌘S')} to see it here next time; your open edit is also kept automatically.</p>
            </div>
          )}
          {!!items?.length && (
            <div className="home-grid">
              {items.map((p) => <ProjectCard key={p.name} p={p} current={p.name === savedName} onOpen={() => open(p.name)} onChanged={load} />)}
            </div>
          )}
        </section>
      </div>

      <footer className="home-foot"><MadeBy /></footer>
      {capcut && <CapcutDialog onClose={() => { setCapcut(false); load(); }} onOpen={(name) => { setCapcut(false); open(name); }} />}
    </div>
  );
}

function ProjectCard({ p, current, onOpen, onChanged }: { p: ProjectEntry; current: boolean; onOpen: () => void; onChanged: () => void }) {
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [draft, setDraft] = useState(p.name);
  const [thumbOk, setThumbOk] = useState(true);
  const ref = useMenu(menu, () => setMenu(false));

  const thumb = p.thumb && thumbOk ? projectThumbUrl(p) : p.firstMedia ? api.thumbUrl(p.firstMedia) : null;
  const ratio = p.w && p.h ? `${p.w} / ${p.h}` : '16 / 9';
  const date = new Date(p.mtime).toLocaleString(undefined, { month: 'short', day: 'numeric', year: new Date(p.mtime).getFullYear() === new Date().getFullYear() ? undefined : 'numeric', hour: 'numeric', minute: '2-digit' });

  const commitRename = async () => {
    setRenaming(false);
    const to = draft.trim();
    if (!to || to === p.name) { setDraft(p.name); return; }
    try { await renameProject(p.name, to); onChanged(); } catch (e) { toast((e as Error).message); setDraft(p.name); }
  };

  return (
    <div className={'home-card' + (current ? ' current' : '')} ref={ref}>
      <button className="home-thumb" onClick={onOpen} title={`Open “${p.name}”`}>
        <span className="home-thumb-frame" style={{ aspectRatio: ratio }}>
          {thumb ? <img src={thumb} alt="" onError={() => setThumbOk(false)} draggable={false} /> : <i className="home-thumb-empty" />}
        </span>
        {!!p.duration && <span className="home-dur num">{fmtTime(p.duration)}</span>}
        {current && <span className="home-badge">Open now</span>}
      </button>
      <div className="home-card-meta">
        {renaming ? (
          <input className="text-input home-rename" data-esc aria-label="Project name" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onFocus={(e) => e.target.select()}
            onBlur={commitRename} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(p.name); setRenaming(false); } }} />
        ) : (
          <b title={p.name} onDoubleClick={() => setRenaming(true)}>{p.name}</b>
        )}
        <span className="dim small">{date}{p.w ? ` · ${p.w}×${p.h}` : ''}</span>
      </div>
      <button className={'icon-btn sm home-more' + (menu ? ' on' : '')} onClick={() => { setMenu(!menu); setConfirmDel(false); }} title="Rename, duplicate or delete" aria-label={`More for ${p.name}`} aria-expanded={menu}><MoreHorizontal size={14} /></button>
      {menu && (
        <div className="menu home-menu">
          {confirmDel ? (
            <>
              <div className="menu-hint">Move “{p.name}” to the {trashLabel}? You can put it back from there.</div>
              <div className="row end" style={{ padding: 4 }}>
                <button className="btn ghost sm" onClick={() => setConfirmDel(false)}>Keep</button>
                <button className="btn sm danger" onClick={async () => { setMenu(false); try { await deleteProject(p.name); toast(`Moved “${p.name}” to the ${trashLabel}`); } catch (e) { toast((e as Error).message); } onChanged(); }}>Move to {trashLabel}</button>
              </div>
            </>
          ) : (
            <>
              <button className="file-item" onClick={() => { setMenu(false); onOpen(); }}><FolderOpen size={14} /><span>Open</span><i /></button>
              <button className="file-item" onClick={() => { setMenu(false); setRenaming(true); }}><Pencil size={14} /><span>Rename</span><i /></button>
              <button className="file-item" onClick={async () => { setMenu(false); try { const n = await duplicateProject(p.name); toast(`Made “${n}”`); onChanged(); } catch (e) { toast((e as Error).message); } }}><Copy size={14} /><span>Duplicate</span><i /></button>
              <div className="menu-sep" />
              <button className="file-item danger-item" onClick={() => setConfirmDel(true)}><Trash2 size={14} /><span>Move to {trashLabel}</span><i /></button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** For the File menu: show the home screen. */
export function openHome() {
  editor.set({ exportOpen: false, helpOpen: false });
  app.set({ homeOpen: true });
}
