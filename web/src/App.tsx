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
import { TopBar } from './components/topbar/TopBar';
import { registerActions } from './lib/keymap';
import { loadSettings } from './lib/settings';
import { app as appState, openSettings, useApp } from './lib/appState';
import { HomeScreen } from './components/home/HomeScreen';
import { SettingsModal } from './components/settings/SettingsModal';
import { Tour, maybeStartTour } from './components/tour/Tour';
import { useProjectAutosave } from './components/topbar/projectFiles';
import { AssistantChip } from './components/mcp/AssistantChip';
import { startBridge } from './lib/mcp';
import { Capture } from './components/capture/RecordingHud';
import { VersionsPanel } from './components/versions/VersionsPanel';
import { RelinkDialog } from './components/versions/RelinkDialog';
import { DuplicateDialog } from './components/review/DuplicateDialog';
import { RecoveryDialog } from './components/versions/RecoveryDialog';
import { checkRecovery, startVersioning, useRelinkUi, useVersions } from './lib/versions';

/** Running inside the desktop app (Electron) rather than a browser tab. */
const DESKTOP = new URLSearchParams(location.search).has('desktop');
/** Automated snapshot run: no first-run tour or home screen unless asked for. */
const SNAPSHOT = new URLSearchParams(location.search).has('snapshot');
if (DESKTOP) document.documentElement.classList.add('desktop');

export function App() {
  const exportOpen = useEditor((s) => s.exportOpen);
  const helpOpen = useEditor((s) => s.helpOpen);
  const leftW = useEditor((s) => s.leftW);
  const rightW = useEditor((s) => s.rightW);
  const toastMsg = useEditor((s) => s.toast);
  const tlHeight = useEditor((s) => s.timelineHeight);
  const homeOpen = useApp((s) => s.homeOpen);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const tourOpen = useApp((s) => s.tourOpen);
  const versionsOpen = useVersions((s) => s.open);
  const relinkOpen = useRelinkUi((s) => s.open);
  const [dragging, setDragging] = useState(false);
  useProjectAutosave();
  const importInput = useRef<HTMLInputElement>(null);

  // Hooks for the desktop app's menu bar.
  useEffect(() => {
    (window as unknown as { __qve: unknown }).__qve = {
      importMedia: () => importInput.current?.click(),
      openExport: () => editor.set({ exportOpen: true }),
      undo, redo,
      selectAll,
      home: () => appState.set({ homeOpen: true }),
      settings: () => openSettings(),
      tour: () => appState.set({ homeOpen: false, tourOpen: true }),
      help: () => editor.set({ helpOpen: true }),
    };
  }, []);

  // Initial load + live LUT folder updates.
  useEffect(() => {
    Promise.all([loadSettings(), refreshMedia().then(restoreSession)]).catch(() => {}).finally(() => {
      startBridge(); // AI assistants (MCP) can edit from now on
      startVersioning(); // periodic version snapshots + safety copies before big changes
      if (!SNAPSHOT) checkRecovery().catch(() => {});
      if (!SNAPSHOT && !editor.get().project.clips.length) appState.set({ homeOpen: true });
      if (!SNAPSHOT) maybeStartTour();
    });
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

  // Keyboard shortcuts (bindings in lib/keymap.ts, editable in Settings).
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
    const textSelected = () => !!window.getSelection()?.toString();
    const unregister = registerActions({
      playPause: () => togglePlay(),
      frameBack: () => stepFrames(-1),
      frameFwd: () => stepFrames(1),
      secBack: () => seek(editor.get().time - 1),
      secFwd: () => seek(editor.get().time + 1),
      goStart: () => seek(0),
      goEnd: () => seek(projectDuration(editor.get().project)),
      prevCut: () => jumpCut(-1),
      nextCut: () => jumpCut(1),
      mutePreview: () => editor.set((s) => ({ previewMuted: !s.previewMuted })),
      split: () => splitAtPlayhead(),
      splitAll: () => splitAll(),
      trimStart: () => trimToPlayhead('start'),
      trimEnd: () => trimToPlayhead('end'),
      delete: () => {
        const tr = editor.get().selectedTransition;
        if (tr && !editor.get().selection.length) removeTransition(tr);
        else removeClips();
      },
      rippleDelete: () => removeClips(undefined, true),
      copy: () => (textSelected() ? false : clipKey(() => copyClips())),
      cut: () => (textSelected() ? false : clipKey(cutClips)),
      paste: () => clipKey(() => pasteClips()),
      duplicate: () => duplicateClips(),
      nudgeLeft: () => nudge(-1),
      nudgeRight: () => nudge(1),
      selectAll: () => selectAll(),
      deselect: () => editor.set({ selection: [], selectedTransition: null }),
      undo: () => undo(),
      redo: () => redo(),
      zoomIn: () => zoomTimeline(1.5),
      zoomOut: () => zoomTimeline(1 / 1.5),
      zoomFit: () => zoomFit(),
      marker: () => { addMarker(); },
      snapping: () => editor.set((s) => ({ snapping: !s.snapping })),
      compare: () => editor.set((s) => ({ split: s.split === null ? 0.5 : null })),
      bypass: () => editor.set({ bypass: true }),
      export: () => editor.set({ exportOpen: true }),
      import: () => importInput.current?.click(),
      help: () => editor.set({ helpOpen: true }),
      settings: () => openSettings(),
    }, { bypass: () => editor.set({ bypass: false }) });
    const clip = (fn: () => void) => (e: ClipboardEvent) => {
      if (typing(e.target) || window.getSelection()?.toString() || editor.get().exportOpen) return;
      if (performance.now() - clipAt < 300) return;
      e.preventDefault();
      fn();
    };
    const onCopy = clip(() => copyClips());
    const onCut = clip(cutClips);
    const onPaste = clip(() => pasteClips());
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCut);
    document.addEventListener('paste', onPaste);
    return () => {
      unregister();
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
      {homeOpen && <HomeScreen onImport={() => importInput.current?.click()} />}
      {settingsOpen && <SettingsModal />}
      {tourOpen && !homeOpen && <Tour />}
      <AssistantChip />
      <Capture />
      {versionsOpen && <VersionsPanel />}
      {relinkOpen && <RelinkDialog />}
      <RecoveryDialog />
      <DuplicateDialog />
      {toastMsg && <div className="toast">{toastMsg}</div>}
      {dragging && <div className="drop-overlay"><div>Drop videos, photos, music or LUTs</div></div>}
      <input ref={importInput} type="file" multiple accept="video/*,image/*,audio/*,.mov,.mkv,.cube" hidden onChange={(e) => { importFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
    </div>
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
