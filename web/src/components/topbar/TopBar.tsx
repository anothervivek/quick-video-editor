import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Circle, FilePlus2, FolderOpen, History, House, Link2, Save, SaveAll, Settings, Trash2 } from 'lucide-react';
import { editor, redo, setProject, toast, undo, useEditor } from '../../lib/editor';
import { projectDuration } from '../../lib/project';
import { fmtTime } from '../Controls';
import { Undo, Redo, Export, Keyboard, Close } from '../Icons';
import { ProjectEntry, deleteProject, listProjects, newProject, openProject, saveProjectAs, useFiles } from './projectFiles';
import { registerActions, shortcutLabel } from '../../lib/keymap';
import { openSettings } from '../../lib/appState';
import { openHome } from '../home/HomeScreen';
import { ExportQueue } from './ExportQueue';
import { WorkChip } from './WorkChip';
import { openRecorder } from '../../lib/capture';
import { openRelink } from '../../lib/versions';
import { OfflineChip } from '../versions/RelinkDialog';
import { openVersions } from '../versions/VersionsPanel';
import './TopBar.css';

type Dialog = null | { kind: 'save' } | { kind: 'open' } | { kind: 'new' };

/** Title, canvas info, project files, undo/redo, shortcuts and Export. */
export function TopBar() {
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const project = useEditor((s) => s.project);
  const savedName = useFiles((s) => s.savedName);
  const saved = useFiles((s) => s.saved);
  const [dialog, setDialog] = useState<Dialog>(null);
  const duration = projectDuration(project);
  const dirty = !!savedName && saved !== project;

  const save = () => (project.name ? saveProjectAs(project.name).catch((e) => toast(e.message)) : setDialog({ kind: 'save' }));
  const askNew = () => (project.clips.length ? setDialog({ kind: 'new' }) : newProject());

  // The desktop app's File menu (electron/main.mjs) calls these.
  useEffect(() => {
    (window as unknown as { __qveFile: unknown }).__qveFile = {
      newProject: askNew,
      open: () => setDialog({ kind: 'open' }),
      save,
      saveAs: () => setDialog({ kind: 'save' }),
      home: openHome,
      record: openRecorder,
      versions: openVersions,
      relink: openRelink,
    };
  });

  // ⌘S save, ⇧⌘S save as, ⌘O open (bindings in lib/keymap.ts).
  useEffect(() => registerActions({
    save: () => { save(); },
    saveAs: () => setDialog({ kind: 'save' }),
    open: () => setDialog({ kind: 'open' }),
    record: () => openRecorder(),
    versions: () => openVersions(),
  }));

  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo" />
        <ProjectTitle name={project.name ?? ''} dirty={dirty} />
        <FileMenu onNew={askNew} onOpen={() => setDialog({ kind: 'open' })} onSave={save} onSaveAs={() => setDialog({ kind: 'save' })} />
        {project.clips.length > 0 && (
          <span className="dim clip-name topbar-info">{project.canvas.w}×{project.canvas.h} · {project.canvas.fps} fps · {fmtTime(duration)}</span>
        )}
      </div>
      <div className="row">
        <OfflineChip />
        <WorkChip />
        <ExportQueue />
        <button className="icon-btn tb-rec" onClick={openRecorder} title={`Record screen / camera (${shortcutLabel('record')})`} data-testid="record-btn"><Circle size={15} strokeWidth={2.2} /></button>
        <button className="icon-btn" onClick={openVersions} title={`Version history (${shortcutLabel('versions')})`}><History size={16} strokeWidth={1.8} /></button>
        <button className="icon-btn" onClick={openHome} title="Home: recent projects"><House size={16} strokeWidth={1.8} /></button>
        <button className="icon-btn" onClick={() => editor.set({ helpOpen: true })} title={`Keyboard shortcuts (${shortcutLabel('help')})`}><Keyboard /></button>
        <button className="icon-btn" onClick={() => openSettings()} title={`Settings (${shortcutLabel('settings')})`}><Settings size={16} strokeWidth={1.8} /></button>
        <span className="tl-sep" />
        <button className="icon-btn" onClick={undo} disabled={!canUndo} title={`Undo (${shortcutLabel('undo')})`}><Undo /></button>
        <button className="icon-btn" onClick={redo} disabled={!canRedo} title={`Redo (${shortcutLabel('redo')})`}><Redo /></button>
        <button className="btn primary" data-tour="export" onClick={() => editor.set({ exportOpen: true })} disabled={!project.clips.length} title={`Export (${shortcutLabel('export')})`}><Export width={14} height={14} /> Export</button>
      </div>
      {dialog?.kind === 'save' && <SaveDialog initial={project.name ?? ''} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'open' && <OpenDialog onClose={() => setDialog(null)} unsaved={project.clips.length > 0 && (!savedName || dirty)} />}
      {dialog?.kind === 'new' && (
        <ConfirmDialog
          title="Start a new project?"
          body={savedName && !dirty ? 'Your current project is saved, so you can open it again later.' : 'The current edit has not been saved to a project file. You can still undo this with ⌘Z.'}
          action="New project"
          onConfirm={() => { newProject(); setDialog(null); }}
          onClose={() => setDialog(null)}
        />
      )}
    </header>
  );
}

/** The project name, editable in place. */
function ProjectTitle({ name, dirty }: { name: string; dirty: boolean }) {
  const [draft, setDraft] = useState(name);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => setDraft(name), [name]);
  const commit = () => {
    const v = draft.trim();
    if (v !== name) setProject((p) => ({ ...p, name: v || undefined }), 'name');
  };
  return (
    <span className="title-wrap" title="Project name: click to rename">
      <input
        ref={ref}
        className="project-title"
        value={draft}
        placeholder="Untitled project"
        spellCheck={false}
        size={Math.max(8, Math.min(32, (draft || 'Untitled project').length))}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { commit(); ref.current?.blur(); }
          if (e.key === 'Escape') { setDraft(name); setTimeout(() => ref.current?.blur()); }
          e.stopPropagation();
        }}
      />
      {dirty && <i className="dirty-dot" title="Changed since the last save (⌘S)" />}
    </span>
  );
}

function FileMenu({ onNew, onOpen, onSave, onSaveAs }: { onNew: () => void; onOpen: () => void; onSave: () => void; onSaveAs: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  const item = (icon: React.ReactNode, label: string, key: string, fn: () => void) => (
    <button className="file-item" onClick={() => { setOpen(false); fn(); }}>{icon}<span>{label}</span>{key ? <kbd>{key}</kbd> : <i />}</button>
  );
  return (
    <div className="file-menu" ref={ref}>
      <button className={'icon-btn sm' + (open ? ' on' : '')} onClick={() => setOpen(!open)} title="Project: new, open, save"><ChevronDown size={14} /></button>
      {open && (
        <div className="menu down">
          {item(<House size={14} />, 'Home', '', openHome)}
          {item(<FilePlus2 size={14} />, 'New project', '', onNew)}
          {item(<FolderOpen size={14} />, 'Open…', '⌘O', onOpen)}
          <div className="menu-sep" />
          {item(<Save size={14} />, 'Save project', '⌘S', onSave)}
          {item(<SaveAll size={14} />, 'Save as…', '⇧⌘S', onSaveAs)}
          {item(<History size={14} />, 'Version history…', '⇧⌘Y', openVersions)}
          {item(<Link2 size={14} />, 'Relink media…', '', openRelink)}
          <div className="menu-sep" />
          {item(<Circle size={14} />, 'Record screen / camera…', '⇧⌘R', openRecorder)}
          <div className="menu-sep" />
          {item(<Settings size={14} />, 'Settings…', '⌘,', () => openSettings())}
          <div className="menu-hint">Your edit is also saved automatically while you work.</div>
        </div>
      )}
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal project-modal">
        <header>
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose}><Close /></button>
        </header>
        {children}
      </div>
    </div>
  );
}

function SaveDialog({ initial, onClose }: { initial: string; onClose: () => void }) {
  const [name, setName] = useState(initial || 'My project');
  const [existing, setExisting] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { listProjects().then((l) => setExisting(l.map((x) => x.name))).catch(() => {}); }, []);
  const taken = existing.some((n) => n.toLowerCase() === name.trim().toLowerCase());
  const go = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try { await saveProjectAs(name); onClose(); } catch (e) { toast((e as Error).message); setBusy(false); }
  };
  return (
    <Modal title="Save project" onClose={onClose}>
      <label className="field">
        <span>Name</span>
        <input className="text-input" autoFocus value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') go(); if (e.key === 'Escape') onClose(); }} />
      </label>
      {taken && <p className="hint inline">A project with this name exists and will be replaced.</p>}
      <p className="hint inline">Saved in the Projects folder next to your media. Open it again from the project menu (⌘O).</p>
      <div className="row end">
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" onClick={go} disabled={busy || !name.trim()}>{taken ? 'Replace' : 'Save'}</button>
      </div>
    </Modal>
  );
}

function OpenDialog({ onClose, unsaved }: { onClose: () => void; unsaved: boolean }) {
  const [items, setItems] = useState<ProjectEntry[] | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const load = () => listProjects().then(setItems).catch((e) => { toast(e.message); setItems([]); });
  useEffect(() => { load(); }, []);
  const open = async (name: string) => {
    try { await openProject(name); onClose(); } catch (e) { toast((e as Error).message); }
  };
  const fmt = (ms: number) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (
    <Modal title="Open project" onClose={onClose}>
      {items === null && <p className="dim">Loading…</p>}
      {items?.length === 0 && <p className="dim">No saved projects yet. Use Save project (⌘S) to keep an edit you want to come back to.</p>}
      {!!items?.length && (
        <div className="project-list">
          {items.map((p) => (
            <div key={p.name} className="project-row" onDoubleClick={() => open(p.name)}>
              <div className="project-meta">
                <b>{p.name}</b>
                <span className="dim small">{fmt(p.mtime)}</span>
              </div>
              {confirmDel === p.name ? (
                <>
                  <button className="btn ghost sm" onClick={() => setConfirmDel(null)}>Keep</button>
                  <button className="btn sm danger" onClick={async () => { await deleteProject(p.name).catch((e) => toast(e.message)); setConfirmDel(null); load(); }}>Delete</button>
                </>
              ) : (
                <>
                  <button className="icon-btn sm" title="Delete this project file" onClick={() => setConfirmDel(p.name)}><Trash2 size={13} /></button>
                  <button className="btn primary sm" onClick={() => open(p.name)}>Open</button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {unsaved && !!items?.length && <p className="hint inline">Opening replaces the current edit. You can undo it with ⌘Z.</p>}
    </Modal>
  );
}

function ConfirmDialog({ title, body, action, onConfirm, onClose }: { title: string; body: string; action: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose}>
      <p className="dim" style={{ margin: 0 }}>{body}</p>
      <div className="row end">
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" autoFocus onClick={onConfirm}>{action}</button>
      </div>
    </Modal>
  );
}
