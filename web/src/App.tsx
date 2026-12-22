import { useEffect, useState } from 'react';
import { editor, useEditor, undo, redo, replaceParams, refreshMedia, refreshLuts, refreshPresets, restoreSession, saveSession } from './lib/editor';
import {
  togglePlay, stepFrames, seek, importFiles, splitAtPlayhead, deleteClips, duplicateClips, trimToPlayhead, select,
} from './lib/actions';
import { DEFAULT_PARAMS, isDefault } from './lib/grade';
import { projectDuration } from './lib/project';
import { LeftPanel } from './components/LeftPanel';
import { Viewer } from './components/Viewer';
import { Inspector } from './components/Inspector';
import { Timeline, zoomTimeline } from './components/Timeline';
import { ExportModal } from './components/ExportModal';
import { fmtTime } from './components/Controls';
import { Undo, Redo, Export, Reset } from './components/Icons';

export function App() {
  const exportOpen = useEditor((s) => s.exportOpen);
  const toastMsg = useEditor((s) => s.toast);
  const tlHeight = useEditor((s) => s.timelineHeight);
  const [dragging, setDragging] = useState(false);

  // Initial load + live LUT folder updates.
  useEffect(() => {
    refreshMedia().then(restoreSession).catch(() => {});
    refreshLuts().catch(() => {});
    refreshPresets().catch(() => {});
    const events = new EventSource('/api/luts/events');
    events.onmessage = () => refreshLuts().catch(() => {});
    return () => events.close();
  }, []);

  // Autosave the session (not on every playback frame).
  useEffect(() => {
    let t = 0;
    let last = editor.get();
    const unsub = editor.subscribe(() => {
      const s = editor.get();
      if (s.project === last.project && s.params === last.params) return;
      last = s;
      clearTimeout(t);
      t = window.setTimeout(saveSession, 500);
    });
    const flush = () => saveSession();
    window.addEventListener('beforeunload', flush);
    return () => { unsub(); clearTimeout(t); window.removeEventListener('beforeunload', flush); };
  }, []);

  // Keyboard shortcuts.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if ((el.tagName === 'INPUT' && (el as HTMLInputElement).type !== 'range' && (el as HTMLInputElement).type !== 'checkbox') || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return;
      if (editor.get().exportOpen) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (mod && key === 'e') { e.preventDefault(); editor.set({ exportOpen: true }); return; }
      if (mod && key === 'd') { e.preventDefault(); duplicateClips(); return; }
      if (mod && key === 'a') { e.preventDefault(); select(editor.get().project.clips.map((c) => c.id)); return; }
      if (mod && (key === '=' || key === '+')) { e.preventDefault(); zoomTimeline(1.5); return; }
      if (mod && key === '-') { e.preventDefault(); zoomTimeline(1 / 1.5); return; }
      if (mod) return;
      switch (e.key) {
        case ' ': e.preventDefault(); togglePlay(); break;
        case 'ArrowLeft': e.preventDefault(); e.shiftKey ? seek(editor.get().time - 1) : stepFrames(-1); break;
        case 'ArrowRight': e.preventDefault(); e.shiftKey ? seek(editor.get().time + 1) : stepFrames(1); break;
        case 'Home': e.preventDefault(); seek(0); break;
        case 'End': e.preventDefault(); seek(projectDuration(editor.get().project)); break;
        case 'Backspace': case 'Delete': e.preventDefault(); deleteClips(); break;
        case 'Escape': editor.set({ selection: [] }); break;
        case 's': case 'S': splitAtPlayhead(); break;
        case 'q': case 'Q': trimToPlayhead('start'); break;
        case 'w': case 'W': trimToPlayhead('end'); break;
        case 'n': case 'N': editor.set((s) => ({ snapping: !s.snapping })); break;
        case 'l': case 'L': editor.set((s) => ({ loop: !s.loop })); break;
        case 'm': case 'M': editor.set((s) => ({ previewMuted: !s.previewMuted })); break;
        case 'c': case 'C': editor.set((s) => ({ split: s.split === null ? 0.5 : null })); break;
        case '=': case '+': zoomTimeline(1.5); break;
        case '-': zoomTimeline(1 / 1.5); break;
        case '0': editor.set({ pps: null }); break;
        case '\\': editor.set({ bypass: true }); break;
      }
    };
    const up = (e: KeyboardEvent) => { if (e.key === '\\') editor.set({ bypass: false }); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);

  // Drop files anywhere. Count enter/leave pairs so the overlay doesn't flicker
  // as the pointer crosses child elements.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => { if (hasFiles(e)) { depth++; setDragging(true); } };
    const leave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setDragging(false); } };
    const end = () => { depth = 0; setDragging(false); };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', end);
    return () => { window.removeEventListener('dragenter', enter); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', end); };
  }, []);
  const onDragOver = (e: React.DragEvent) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); };
  const onDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    importFiles([...e.dataTransfer.files]);
  };

  return (
    <div className="app" style={{ ['--tl-h' as string]: `${tlHeight}px` }} onDragOver={onDragOver} onDrop={onDrop}>
      <TopBar />
      <LeftPanel />
      <Viewer />
      <Inspector />
      <Timeline />
      {exportOpen && <ExportModal />}
      {toastMsg && <div className="toast">{toastMsg}</div>}
      {dragging && <div className="drop-overlay"><div>Drop videos, photos, music or LUTs</div></div>}
    </div>
  );
}

function TopBar() {
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const params = useEditor((s) => s.params);
  const project = useEditor((s) => s.project);
  const duration = projectDuration(project);
  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo" />
        <span>Quick Video Editor</span>
        {project.clips.length > 0 && (
          <span className="dim clip-name">/ {project.canvas.w}×{project.canvas.h} · {fmtTime(duration)} · {project.clips.length} clip{project.clips.length === 1 ? '' : 's'}</span>
        )}
      </div>
      <div className="row">
        <button className="icon-btn" onClick={undo} disabled={!canUndo} title="Undo (⌘Z)"><Undo /></button>
        <button className="icon-btn" onClick={redo} disabled={!canRedo} title="Redo (⇧⌘Z)"><Redo /></button>
        <button className="btn ghost" onClick={() => replaceParams(DEFAULT_PARAMS)} disabled={isDefault(params)} title="Reset the whole grade"><Reset width={14} height={14} /> Reset look</button>
        <button className="btn primary" onClick={() => editor.set({ exportOpen: true })} title="Export (⌘E)"><Export width={14} height={14} /> Export</button>
      </div>
    </header>
  );
}
