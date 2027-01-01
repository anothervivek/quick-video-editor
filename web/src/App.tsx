import { openLanes } from './lib/lanes';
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
import { TopBar } from './components/topbar/TopBar';
import { registerActions } from './lib/keymap';
import { loadSettings } from './lib/settings';
import { app as appState, openSettings, useApp } from './lib/appState';
import { checkFromMenu } from './lib/update';
import { HomeScreen } from './components/home/HomeScreen';
import { maybeStartTour } from './components/tour/start';
import { later, loadTheRest } from './components/later';
import { useProjectAutosave } from './components/topbar/projectFiles';
import { AssistantChip } from './components/mcp/AssistantChip';
import { Capture } from './components/capture/RecordingHud';
import { DuplicateDialog } from './components/review/DuplicateDialog';
import { RecoveryDialog } from './components/versions/RecoveryDialog';
import { lab, openLab } from './lib/fx/lab';
import { useStore } from './lib/store';
import { checkRecovery, startVersioning, useRelinkUi, useVersions } from './lib/versions';

const ExportModal = later(() => import('./components/ExportModal').then((m) => m.ExportModal));
const SettingsModal = later(() => import('./components/settings/SettingsModal').then((m) => m.SettingsModal));
const ShortcutsSheet = later(() => import('./components/Shortcuts').then((m) => m.ShortcutsSheet));
const Tour = later(() => import('./components/tour/Tour').then((m) => m.Tour));
const ShaderLab = later(() => import('./components/fx/ShaderLab').then((m) => m.ShaderLab));
const VersionsPanel = later(() => import('./components/versions/VersionsPanel').then((m) => m.VersionsPanel));
const RelinkDialog = later(() => import('./components/versions/RelinkDialog').then((m) => m.RelinkDialog));

/** Running inside the desktop app (Electron) rather than a browser tab. */
const DESKTOP = new URLSearchParams(location.search).has('desktop');
/** Automated snapshot run: no first-run tour or home screen unless asked for. */
const SNAPSHOT = new URLSearchParams(location.search).has('snapshot');
if (DESKTOP) document.documentElement.classList.add('desktop');
openLanes();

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
  const labOpen = useStore(lab, (s) => s.open);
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
      shaderLab: () => openLab(),
      help: () => editor.set({ helpOpen: true }),
      checkUpdates: () => checkFromMenu(),
    };
  }, []);

  // Initial load + live LUT folder updates.
  useEffect(() => {
    Promise.all([loadSettings(), refreshMedia().then(restoreSession)]).catch(() => {}).finally(() => {
      import('./lib/mcp').then((m) => m.startBridge()).catch(() => {}); // AI assistants (MCP) can edit from now on
      startVersioning(); // periodic version snapshots + safety copies before big changes
      if (!SNAPSHOT) checkRecovery().catch(() => {});
      if (!SNAPSHOT && !editor.get().project.clips.length) appState.set({ homeOpen: true });
      if (!SNAPSHOT) maybeStartTour();
      document.documentElement.dataset.ready = 'yes'; // the tests wait for this
      loadTheRest();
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

  // A picture that can't load is hidden, so its card shows its plain background instead of a broken icon.
  useEffect(() => {
    const seen = (e: Event) => { if (e.target instanceof HTMLImageElement) e.target.style.visibility = e.type === 'error' ? 'hidden' : ''; };
    document.addEventListener('error', seen, true);
    document.addEventListener('load', seen, true);
    return () => { document.removeEventListener('error', seen, true); document.removeEventListener('load', seen, true); };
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
      {labOpen && <ShaderLab />}
      <AssistantChip />
      <Capture />
      {versionsOpen && <VersionsPanel />}
      {relinkOpen && <RelinkDialog />}
      <RecoveryDialog />
      <DuplicateDialog />
      <div className="toast-spot" role="status">{toastMsg && <div className="toast" key={toastMsg}>{toastMsg}</div>}</div>
      {dragging && <div className="drop-overlay"><div>Drop videos, photos, music or LUTs</div></div>}
      <input ref={importInput} type="file" multiple accept="video/*,image/*,audio/*,.mov,.mkv,.glb,.cube" hidden onChange={(e) => { importFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
    </div>
  );
}

const PANEL = { left: { min: 220, max: 480, def: 300 }, right: { min: 270, max: 480, def: 320 } };

const panelWidth = (side: 'left' | 'right') => document.querySelector<HTMLElement>(`.panel.${side}`)?.offsetWidth ?? PANEL[side].def;

/** Drag handle on the inner edge of a side panel. Double-click resets; widths are remembered. */
function Resizer({ side }: { side: 'left' | 'right' }) {
  const set = (w: number) => {
    const { min, max } = PANEL[side];
    const other = panelWidth(side === 'left' ? 'right' : 'left');
    const v = Math.round(Math.max(min, Math.min(max, window.innerWidth - 68 - 383 - other, w))); // leaves the player its 380px
    editor.set(side === 'left' ? { leftW: v } : { rightW: v });
    localStorage.setItem(`qve.panel.${side}`, String(v));
  };
  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = panelWidth(side); // the real width: a small window can squeeze it
    const move = (ev: PointerEvent) => set(w0 + (side === 'left' ? ev.clientX - x0 : x0 - ev.clientX));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('resizing'); };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div
      className={'col-resize ' + side}
      onPointerDown={down}
      onDoubleClick={() => set(PANEL[side].def)}
      title="Drag to resize · double-click to reset"
    />
  );
}
