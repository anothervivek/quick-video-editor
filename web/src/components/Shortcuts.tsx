import { useEffect } from 'react';
import { editor } from '../lib/editor';
import { ACTIONS, ActionGroup, MOD_KEY, SHIFT_KEY, comboLabel, keysFor } from '../lib/keymap';
import { useSettings } from '../lib/settings';
import { openSettings } from '../lib/appState';
import { Close } from './Icons';
import { MadeBy } from './about/MadeBy';

const GROUPS: { title: string; groups: ActionGroup[]; extra?: [string, string][] }[] = [
  { title: 'Playback', groups: ['Playback'] },
  {
    title: 'Editing', groups: ['Editing'],
    extra: [[`${SHIFT_KEY}-click / drag`, 'Add to the selection / select an area'], [`Hold ${MOD_KEY} while dragging`, 'Move without snapping']],
  },
  { title: 'Timeline, view and file', groups: ['Timeline', 'View', 'File'] },
];

/** The shortcuts sheet (?): shows the current bindings, custom ones included. */
export function ShortcutsSheet() {
  useSettings((s) => s.keymap); // re-render when bindings change
  const close = () => editor.set({ helpOpen: false });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.key === '?') { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal shortcuts sheet3">
        <header>
          <h2>Keyboard shortcuts</h2>
          <div className="row">
            <button className="btn ghost sm" onClick={() => { close(); openSettings('shortcuts'); }}>Customize…</button>
            <button className="icon-btn" onClick={close}><Close /></button>
          </div>
        </header>
        <div className="shortcut-groups">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <h3>{g.title}</h3>
              {ACTIONS.filter((a) => g.groups.includes(a.group)).map((a) => {
                const keys = keysFor(a.id);
                return (
                  <div key={a.id} className="shortcut"><span>{a.label}</span>
                    <span className="row">{keys.length ? keys.slice(0, 2).map((k) => <kbd key={k}>{comboLabel(k)}</kbd>) : <span className="dim small">none</span>}</span>
                  </div>
                );
              })}
              {g.extra?.map(([k, what]) => <div key={k} className="shortcut"><span>{what}</span><kbd>{k}</kbd></div>)}
            </section>
          ))}
        </div>
        <p className="hint inline">Tips: double-click any slider to reset it, or click its number to type a value. Drag the edges of the side panels to resize them.</p>
        <div className="shortcuts-foot"><MadeBy /></div>
      </div>
    </div>
  );
}
