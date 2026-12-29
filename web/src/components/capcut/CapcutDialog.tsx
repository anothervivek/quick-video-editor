// Pick a CapCut project, watch its files come in, then see what couldn't.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FolderOpen, Lock } from 'lucide-react';
import { CapcutProject, CapcutResult, capcutProjects, importCapcut } from '../../lib/capcut';
import { pickFolder } from '../../lib/versions/relink';
import { toast } from '../../lib/editor';
import { fmtTime } from '../Controls';
import { CloseButton, Dialog } from '../Dialog';
import './CapcutDialog.css';

export function CapcutDialog({ onClose, onOpen }: { onClose: () => void; onOpen: (project: string) => void }) {
  const [items, setItems] = useState<CapcutProject[] | null>(null);
  const [work, setWork] = useState<{ p: number; label: string } | null>(null);
  const [result, setResult] = useState<CapcutResult | null>(null);
  const [error, setError] = useState('');
  const stop = useRef(false);
  useEffect(() => {
    capcutProjects().then(setItems).catch((e) => { setItems([]); setError(e.message); });
    return () => { stop.current = true; };
  }, []);

  const run = async (folder: string) => {
    stop.current = false;
    setError(''); setWork({ p: 0, label: '' });
    try {
      const r = await importCapcut(folder, (p, label) => setWork({ p, label }), () => stop.current);
      if (r) setResult(r);
    } catch (e) { setError((e as Error).message); }
    setWork(null);
  };
  const browse = async () => { try { const f = await pickFolder(); if (f) run(f); } catch (e) { toast((e as Error).message); } };
  const date = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

  return createPortal(
    <Dialog label="Import from CapCut" className="cc-modal" testid="capcut-dialog" onClose={onClose} onEnter={result ? () => onOpen(result.project) : undefined}>
      <div className="row space"><h2>{result ? `“${result.project}” is ready` : 'Import from CapCut'}</h2><CloseButton onClick={onClose} /></div>
      {error && <p className="hint warn-text" role="alert">{error}.</p>}
      {work ? (
        <>
          <div className="bar"><div style={{ width: `${work.p * 100}%` }} /></div>
          <div className="row space"><span className="dim small cc-file">{work.label || 'Reading the project…'}</span><button className="btn sm" onClick={() => { stop.current = true; }}>Cancel</button></div>
        </>
      ) : result ? (
        <>
          <p className="hint">{result.clips} clip{result.clips === 1 ? '' : 's'} came in. Your CapCut project is unchanged.</p>
          <Notes title="Files not found" items={result.missing} foot="Their clips are kept: use File → Relink media after opening." />
          <Notes title="Not brought over (CapCut’s own)" items={result.left} />
          <Notes title="Worth a look" items={result.check} />
          <div className="row end"><button className="btn primary" onClick={() => onOpen(result.project)}>Open project</button></div>
        </>
      ) : (
        <>
          <p className="hint">Cuts, layers, text, speed, sound, masks, crops and keyframes come along. CapCut’s own effects, stickers and filters don’t.</p>
          <div className="cc-list">
            {items === null && <p className="dim">Looking for projects…</p>}
            {items?.length === 0 && !error && <p className="dim">No CapCut projects found on this computer.</p>}
            {items?.map((p) => (
              <button key={p.folder} className="cc-item" disabled={p.locked} onClick={() => run(p.folder)} title={p.locked ? 'Saved in CapCut’s locked format, which other apps can’t read' : p.folder}>
                <b>{p.name}</b>
                <span className="dim small">{p.locked ? <><Lock size={11} /> Locked by CapCut</> : <>{p.duration ? `${fmtTime(p.duration)} · ` : 'Empty · '}{date(p.modified)}{p.app !== 'CapCut' ? ` · ${p.app}` : ''}</>}</span>
              </button>
            ))}
          </div>
          <div className="row"><button className="btn ghost" onClick={browse}><FolderOpen size={14} /> Choose a project folder…</button></div>
        </>
      )}
    </Dialog>,
    document.body,
  );
}

function Notes({ title, items, foot }: { title: string; items: string[]; foot?: string }) {
  if (!items.length) return null;
  return (
    <div className="cc-notes">
      <b>{title}</b>
      <ul>{items.slice(0, 8).map((x) => <li key={x}>{x}</li>)}{items.length > 8 && <li>and {items.length - 8} more</li>}</ul>
      {foot && <span className="dim small">{foot}</span>}
    </div>
  );
}
