import { useEffect, useRef, useState } from 'react';
import { editor, useEditor, undo, redo, refreshMedia, refreshLuts, refreshPresets, restoreSession, saveSession } from './lib/editor';
import {
  togglePlay, stepFrames, seek, importFiles, splitAtPlayhead, duplicateClips, trimToPlayhead,
} from './lib/actions';
import {
  addMarker, copyClips, cutClips, jumpCut, nudge, pasteClips, removeClips, removeTransition, selectAll, splitAll,
} from './lib/timeline-actions';
import { projectDuration } from './lib/project';
import { LeftPanel, Rail } from './components/LeftPanel';
import { Viewer } from './components/Viewer';
import { Inspector } from './components/Inspector';
import { Timeline, zoomTimeline, zoomFit } from './components/Timeline';
import { ExportModal } from './components/ExportModal';
import { ShortcutsSheet } from './components/Shortcuts';
import { fmtTime } from './components/Controls';
import { Undo, Redo, Export, Keyboard } from './components/Icons';

/** Running inside the desktop app (Electron) rather than a browser tab. */
const DESKTOP = new URLSearchParams(location.search).has('desktop');
if (DESKTOP) document.documentElement.classList.add('desktop');

export function App() {
  const exportOpen = useEditor((s) => s.exportOpen);
  const helpOpen = useEditor((s) => s.helpOpen);
  const leftW = useEditor((s) => s.leftW);
  const rightW = useEditor((s) => s.rightW);
  const toastMsg = useEditor((s) => s.toast);
  const tlHeight = useEditor((s) => s.timelineHeight);
  const [dragging, setDragging] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);

  // Hooks for the desktop app's menu bar.
  useEffect(() => {
    (window as unknown as { __qve: unknown }).__qve = {
      importMedia: () => importInput.current?.click(),
      openExport: () => editor.set({ exportOpen: true }),
      undo, redo,
      selectAll,
    };
  }, []);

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
    const flush = () => saveSession(true);
    window.addEventListener('beforeunload', flush);
    return () => { unsub(); clearTimeout(t); window.removeEventListener('beforeunload', flush); };
  }, []);

  // Keyboard shortcuts.
  useEffect(() => {
    // Copy / cut / paste arrive as keys in a browser and as clipboard events from the
    // desktop app's Edit menu; whichever comes first wins.
    let clipAt = 0;
    const clipKey = (fn: () => void) => { clipAt = performance.now(); fn(); };
    const typing = (el: EventTarget | null) => {
      const t = el as HTMLElement | null;
      if (!t?.tagName) return false;
      return (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range' && (t as HTMLInputElement).type !== 'checkbox') || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
    };
    const down = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      if (editor.get().exportOpen || editor.get().helpOpen) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (mod && key === 'e') { e.preventDefault(); editor.set({ exportOpen: true }); return; }
      if (mod && key === 'd') { e.preventDefault(); e.shiftKey ? removeClips(undefined, true) : duplicateClips(); return; }
      if (mod && key === 'b') { e.preventDefault(); e.shiftKey ? splitAll() : splitAtPlayhead(); return; }
      if (mod && key === 'i') { e.preventDefault(); importInput.current?.click(); return; }
      if (mod && key === 'a') { e.preventDefault(); selectAll(); return; }
      if (mod && key === 'c' && !window.getSelection()?.toString()) { e.preventDefault(); clipKey(() => copyClips()); return; }
      if (mod && key === 'x' && !window.getSelection()?.toString()) { e.preventDefault(); clipKey(cutClips); return; }
      if (mod && key === 'v') { e.preventDefault(); clipKey(() => pasteClips()); return; }
      if (mod && (key === '=' || key === '+')) { e.preventDefault(); zoomTimeline(1.5); return; }
      if (mod && key === '-') { e.preventDefault(); zoomTimeline(1 / 1.5); return; }
      if (mod) return;
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); nudge(e.key === 'ArrowLeft' ? -1 : 1); return; }
      switch (e.key) {
        case ' ': e.preventDefault(); togglePlay(); break;
        case 'ArrowLeft': e.preventDefault(); e.shiftKey ? seek(editor.get().time - 1) : stepFrames(-1); break;
        case 'ArrowRight': e.preventDefault(); e.shiftKey ? seek(editor.get().time + 1) : stepFrames(1); break;
        case 'ArrowUp': e.preventDefault(); jumpCut(-1); break;
        case 'ArrowDown': e.preventDefault(); jumpCut(1); break;
        case 'Home': e.preventDefault(); seek(0); break;
        case 'End': e.preventDefault(); seek(projectDuration(editor.get().project)); break;
        case 'Backspace': case 'Delete': {
          e.preventDefault();
          const tr = editor.get().selectedTransition;
          if (tr && !editor.get().selection.length) removeTransition(tr);
          else removeClips();
          break;
        }
        case 'Escape': editor.set({ selection: [], selectedTransition: null }); break;
        case 's': case 'S': splitAtPlayhead(); break;
        case 'q': case 'Q': trimToPlayhead('start'); break;
        case 'w': case 'W': trimToPlayhead('end'); break;
        case 'n': case 'N': editor.set((s) => ({ snapping: !s.snapping })); break;
        case 'l': case 'L': editor.set((s) => ({ loop: !s.loop })); break;
        case 'm': case 'M': if (e.shiftKey) editor.set((s) => ({ previewMuted: !s.previewMuted })); else addMarker(); break;
        case 'z': case 'Z': if (e.shiftKey) zoomFit(); break;
        case 'c': case 'C': editor.set((s) => ({ split: s.split === null ? 0.5 : null })); break;
        case '=': case '+': zoomTimeline(1.5); break;
        case '-': zoomTimeline(1 / 1.5); break;
        case '0': zoomFit(); break;
        case '\\': editor.set({ bypass: true }); break;
        case '?': editor.set({ helpOpen: true }); break;
      }
    };
    const up = (e: KeyboardEvent) => { if (e.key === '\\') editor.set({ bypass: false }); };
    const clip = (fn: () => void) => (e: ClipboardEvent) => {
      if (typing(e.target) || window.getSelection()?.toString() || editor.get().exportOpen) return;
      if (performance.now() - clipAt < 300) return;
      e.preventDefault();
      fn();
    };
    const onCopy = clip(() => copyClips());
    const onCut = clip(cutClips);
    const onPaste = clip(() => pasteClips());
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCut);
    document.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCut);
      document.removeEventListener('paste', onPaste);
    };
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
    <div
      className="app"
      style={{ ['--tl-h' as string]: `${tlHeight}px`, ['--left-w' as string]: `${leftW}px`, ['--right-w' as string]: `${rightW}px` }}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <TopBar />
      <Rail />
      <LeftPanel />
      <Viewer />
      <Inspector />
      <Timeline />
      <Resizer side="left" />
      <Resizer side="right" />
      {exportOpen && <ExportModal />}
      {helpOpen && <ShortcutsSheet />}
      {toastMsg && <div className="toast">{toastMsg}</div>}
      {dragging && <div className="drop-overlay"><div>Drop videos, photos, music or LUTs</div></div>}
      <input ref={importInput} type="file" multiple accept="video/*,image/*,audio/*,.mov,.mkv,.cube" hidden onChange={(e) => { importFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
    </div>
  );
}

function TopBar() {
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const project = useEditor((s) => s.project);
  const duration = projectDuration(project);
  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo" />
        <span>Quick Video Editor</span>
        {project.clips.length > 0 && (
          <span className="dim clip-name">{project.canvas.w}×{project.canvas.h} · {project.canvas.fps} fps · {fmtTime(duration)}</span>
        )}
      </div>
      <div className="row">
        <button className="icon-btn" onClick={() => editor.set({ helpOpen: true })} title="Keyboard shortcuts (?)"><Keyboard /></button>
        <span className="tl-sep" />
        <button className="icon-btn" onClick={undo} disabled={!canUndo} title="Undo (⌘Z)"><Undo /></button>
        <button className="icon-btn" onClick={redo} disabled={!canRedo} title="Redo (⇧⌘Z)"><Redo /></button>
        <button className="btn primary" onClick={() => editor.set({ exportOpen: true })} disabled={!project.clips.length} title="Export (⌘E)"><Export width={14} height={14} /> Export</button>
      </div>
    </header>
  );
}

const PANEL = { left: { min: 220, max: 480, def: 300 }, right: { min: 270, max: 480, def: 320 } };

/** Drag handle on the inner edge of a side panel. Double-click resets; widths are remembered. */
function Resizer({ side }: { side: 'left' | 'right' }) {
  const width = useEditor((s) => (side === 'left' ? s.leftW : s.rightW));
  const set = (w: number) => {
    const { min, max } = PANEL[side];
    const v = Math.round(Math.min(max, Math.max(min, w)));
    editor.set(side === 'left' ? { leftW: v } : { rightW: v });
    localStorage.setItem(`qve.panel.${side}`, String(v));
  };
  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = width;
    const move = (ev: PointerEvent) => set(w0 + (side === 'left' ? ev.clientX - x0 : x0 - ev.clientX));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('resizing'); };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div
      className={'col-resize ' + side}
      style={side === 'left' ? { left: 68 + width } : { right: width }}
      onPointerDown={down}
      onDoubleClick={() => set(PANEL[side].def)}
      title="Drag to resize · double-click to reset"
    />
  );
}
