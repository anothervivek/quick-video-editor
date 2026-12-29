// Shorts: find the best moments of the open edit and make a vertical video of
// each. The edit itself is left alone; every short is its own project.

import { useRef, useState } from 'react';
import { Check, Clapperboard, FolderOpen, Play, Sparkles } from 'lucide-react';
import { editor, toast, useEditor } from '../../lib/editor';
import { seek } from '../../lib/actions';
import * as engine from '../../lib/engine';
import { useBusyTask } from '../../lib/busy';
import { thisComputer } from '../../lib/platform';
import { CAPTION_STYLES } from '../../lib/ai/captions';
import { DEFAULT_SHORT_OPTIONS, Found, LENGTHS, ShortOptions, cancelShorts, findShorts, makeShorts, shortsStore, useShorts } from '../../lib/shorts/shorts';
import { PanelHead } from '../library/PanelHead';
import { Segmented, Slider, fmtTime } from '../Controls';
import { openProject, files } from '../topbar/projectFiles';
import './ShortsPanel.css';

const KEY = 'qve.shorts';
interface Prefs extends ShortOptions { length: string; count: number }
const load = (): Prefs => { try { return { ...DEFAULT_SHORT_OPTIONS, length: 'medium', count: 5, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return { ...DEFAULT_SHORT_OPTIONS, length: 'medium', count: 5 }; } };
const patch = (id: string, p: Partial<Found>) => shortsStore.set((s) => ({ found: s.found.map((f) => (f.id === id ? { ...f, ...p } : f)) }));

function Moment({ m, stale }: { m: Found; stale: boolean }) {
  const play = () => { seek(m.t0); engine.play(); };
  return (
    <li className={'sh-item' + (m.on ? ' on' : '')}>
      <div className="sh-top">
        <input type="checkbox" checked={m.on} onChange={(e) => patch(m.id, { on: e.target.checked })} aria-label={`Make “${m.title}”`} />
        <input className="sh-title" value={m.title} onChange={(e) => patch(m.id, { title: e.target.value })} onKeyDown={(e) => e.stopPropagation()} aria-label="Title" />
      </div>
      <p className="sh-text">{m.text}</p>
      <div className="sh-foot">
        <button className="btn sm" onClick={play} disabled={stale} title="Play it in the edit"><Play size={11} /> {fmtTime(m.t0)}</button>
        <span className="dim small">{Math.round(m.t1 - m.t0)} s</span>
        <span className="sh-why dim small">{m.reasons.join(' · ')}</span>
        {m.project && <button className="btn sm" onClick={() => open(m.project!)} title={`Open “${m.project}”`}><FolderOpen size={11} /> Open</button>}
      </div>
    </li>
  );
}

async function open(name: string) {
  const s = files.get(), p = editor.get().project;
  if (p.clips.length && !(s.savedName && s.saved === p)) toast('Your other edit is kept under Undo');
  await openProject(name).catch((e) => toast((e as Error).message));
}

export function ShortsPanel() {
  const found = useShorts((s) => s.found), of = useShorts((s) => s.of);
  const project = useEditor((s) => s.project);
  const [o, setO] = useState(load);
  const [busy, setBusy] = useState<{ what: string; label: string; progress: number } | null>(null);
  useBusyTask(busy && busy.what);
  const signal = useRef({ canceled: false });
  const stale = of !== project;
  const chosen = found.filter((f) => f.on);
  const set = (p: Partial<Prefs>) => { const n = { ...o, ...p }; setO(n); localStorage.setItem(KEY, JSON.stringify(n)); };

  const run = async (what: string, fn: (report: (p: number, label: string) => void) => Promise<string>) => {
    signal.current = { canceled: false };
    setBusy({ what, label: 'Starting…', progress: 0 });
    try { toast(await fn((progress, label) => setBusy({ what, progress, label }))); }
    catch (e) { if (!/^cancel/i.test((e as Error).message)) toast((e as Error).message); }
    finally { setBusy(null); }
  };
  const find = () => run('Finding shorts', async (report) => {
    const len = LENGTHS.find((l) => l.id === o.length) ?? LENGTHS[1];
    const list = await findShorts({ ...len, count: o.count }, report, signal.current);
    return list.length ? `Found ${list.length} moment${list.length === 1 ? '' : 's'}` : 'No moment of that length stands on its own. Try a shorter length.';
  });
  const make = (video: boolean) => run('Making shorts', async (report) => {
    const made = await makeShorts(chosen, o, video, report, signal.current);
    const one = made.length === 1, n = one ? '1 short saved as a project' : `${made.length} shorts saved as projects`;
    return video ? `${n}, ${one ? 'its video is' : 'videos are'} exporting` : `${n}. Open ${one ? 'it' : 'them'} here or on the home screen.`;
  });
  const making = busy?.what === 'Making shorts';
  const cancel = () => { signal.current.canceled = true; cancelShorts(); };

  const progress = busy && (
    <div className="progress-block">
      <div className="bar"><div style={{ width: `${Math.round(busy.progress * 100)}%` }} /></div>
      <span className="dim small">{busy.label}</span>
      <button className="btn full" onClick={cancel}>Cancel</button>
    </div>
  );

  return (
    <>
      <PanelHead title="Shorts" />
      <div className="panel-body sh-panel">
        <p className="hint inline">Finds the moments of this edit that work on their own and makes a vertical video of each. It listens on {thisComputer}, and your edit stays as it is.</p>
        <Segmented value={o.length} onChange={(length) => set({ length })} options={LENGTHS.map((l) => ({ value: l.id as string, label: l.label }))} />
        <Slider label="How many" value={o.count} min={1} max={20} defaultValue={5} onChange={(count) => set({ count })} format={(v) => `${v}`} />
        {busy && !making ? progress : (
          <button className={'btn full' + (found.length ? '' : ' primary')} onClick={find} disabled={!project.clips.length || making}><Sparkles size={14} /> {found.length ? 'Look again' : 'Find moments'}</button>
        )}

        {found.length > 0 && (
          <>
            {stale && !busy && <p className="hint">The edit has changed since. Look again to be sure the times are right.</p>}
            <ul className="sh-list">{found.map((m) => <Moment key={m.id} m={m} stale={stale} />)}</ul>
            <div className="sh-opts">
              <Segmented value={o.aspect} onChange={(aspect) => set({ aspect })} options={['9:16', '4:5', '1:1'].map((v) => ({ value: v, label: v }))} />
              <label className="check"><input type="checkbox" checked={o.follow} onChange={(e) => set({ follow: e.target.checked })} /><span>Follow the person in the picture</span></label>
              <label className="check"><input type="checkbox" checked={o.captions} onChange={(e) => set({ captions: e.target.checked })} /><span>Captions</span>
                {o.captions && <select className="select" value={o.captionStyle} onChange={(e) => set({ captionStyle: e.target.value })} aria-label="Caption look">{CAPTION_STYLES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select>}
              </label>
              <label className="check"><input type="checkbox" checked={o.title} onChange={(e) => set({ title: e.target.checked })} /><span>Title at the start</span></label>
              <label className="check"><input type="checkbox" checked={o.pauses > 0} onChange={(e) => set({ pauses: e.target.checked ? DEFAULT_SHORT_OPTIONS.pauses : 0 })} /><span>Cut long pauses</span></label>
            </div>
            {making ? progress : <>
            <button className="btn primary full" disabled={!!busy || stale || !chosen.length} onClick={() => make(true)}><Clapperboard size={14} /> Make {chosen.length} video{chosen.length === 1 ? '' : 's'}</button>
            <button className="btn full" disabled={!!busy || stale || !chosen.length} onClick={() => make(false)}><Check size={14} /> Only make the projects, to edit first</button>
            </>}
          </>
        )}
      </div>
    </>
  );
}
