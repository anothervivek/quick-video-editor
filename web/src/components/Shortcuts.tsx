import { useEffect } from 'react';
import { editor } from '../lib/editor';
import { Close } from './Icons';

const GROUPS: { title: string; keys: [string, string][] }[] = [
  {
    title: 'Playback',
    keys: [
      ['Space', 'Play / pause'],
      ['← / →', 'Previous / next frame'],
      ['⇧← / ⇧→', 'Back / forward 1 second'],
      ['Home / End', 'Start / end of the edit'],
      ['↑ / ↓', 'Previous / next cut'],
      ['J / K / L', 'Play backwards / stop / play'],
      ['⇧L', 'Loop'],
      ['⇧M', 'Mute the preview'],
      ['F', 'Full-screen preview'],
    ],
  },
  {
    title: 'Editing',
    keys: [
      ['⌘B or S', 'Split at the playhead'],
      ['⇧⌘B', 'Split all tracks at the playhead'],
      ['Q / W', 'Trim the clip start / end to the playhead'],
      ['⌫', 'Delete the selection'],
      ['⇧⌘D', 'Delete and close the gap'],
      ['⌘C / ⌘X / ⌘V', 'Copy / cut / paste at the playhead'],
      ['⌘D', 'Duplicate'],
      ['⌥← / ⌥→', 'Nudge the selection one frame'],
      ['⌘A', 'Select all clips'],
      ['⇧-click / drag', 'Add to the selection / select an area'],
      ['Esc', 'Deselect (shows Project settings)'],
      ['⌘Z / ⇧⌘Z', 'Undo / redo'],
      ['⇧⌘C', 'Crop the selected clip on the canvas'],
      ['Hold ⌘ while dragging', 'Move without snapping'],
    ],
  },
  {
    title: 'Timeline',
    keys: [
      ['⌘+ / ⌘−', 'Zoom in / out'],
      ['⇧Z or 0', 'Zoom to fit the whole edit'],
      ['M', 'Add a marker'],
      ['N', 'Snapping on / off'],
    ],
  },
  {
    title: 'Color and export',
    keys: [
      ['C', 'Before / after split view'],
      ['Hold \\', 'Show the original'],
      ['⌘E', 'Export'],
      ['⇧⌘E', 'Save the current frame as a PNG'],
      ['G', 'Grid on / off'],
      ['⌘S / ⇧⌘S', 'Save project / save as'],
      ['⌘O', 'Open a saved project'],
      ['⌘I', 'Import media'],
      ['?', 'This list'],
    ],
  },
];

export function ShortcutsSheet() {
  const close = () => editor.set({ helpOpen: false });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.key === '?') { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal shortcuts">
        <header>
          <h2>Keyboard shortcuts</h2>
          <button className="icon-btn" onClick={close}><Close /></button>
        </header>
        <div className="shortcut-groups">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <h3>{g.title}</h3>
              {g.keys.map(([k, what]) => (
                <div key={k} className="shortcut"><span>{what}</span><kbd>{k}</kbd></div>
              ))}
            </section>
          ))}
        </div>
        <p className="hint inline">Tips: double-click any slider to reset it, or click its number to type a value. Drag the edges of the side panels to resize them.</p>
      </div>
    </div>
  );
}
