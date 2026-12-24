import { useEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, Clock, ExternalLink, FolderSearch, ListVideo, X, Zap } from 'lucide-react';
import { QueueItem, cancelExport, clearFinished, openExport, removeItem, revealExport, useQueue } from '../../lib/exportQueue';
import { runningProxies, useProxies } from '../../lib/proxy';
import { openSettings } from '../../lib/appState';
import './ExportQueue.css';

/** A small ring showing 0..1. */
export function Ring({ p, size = 16 }: { p: number; size?: number }) {
  const r = size / 2 - 2, c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} className="xq-ring" viewBox={`0 0 ${size} ${size}`}>
      <circle cx={size / 2} cy={size / 2} r={r} strokeWidth={2} className="xq-ring-bg" fill="none" />
      <circle cx={size / 2} cy={size / 2} r={r} strokeWidth={2} fill="none" className="xq-ring-fg"
        strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0.02, Math.min(1, p)))} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
  );
}

/** Top bar: export progress, and a popover with the queue (cancel, show in Finder, open). */
export function ExportQueue() {
  const items = useQueue((s) => s.items);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(0); // finished items when the popover was last opened
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    window.addEventListener('pointerdown', off);
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('pointerdown', off); window.removeEventListener('keydown', key, true); };
  }, [open]);

  if (!items.length) return null;
  const running = items.find((it) => it.status === 'running');
  const waiting = items.filter((it) => it.status === 'queued').length;
  const done = items.filter((it) => it.status === 'done').length;
  const failed = items.filter((it) => it.status === 'error').length;
  const fresh = done + failed > seen;

  let label: React.ReactNode;
  if (running) label = <><Ring p={running.progress} /><span className="num">{Math.round(running.progress * 100)}%</span>{waiting > 0 && <span className="xq-badge">+{waiting}</span>}</>;
  else if (waiting) label = <><Clock size={14} /><span>{waiting} waiting</span></>;
  else if (failed && fresh) label = <><CircleAlert size={14} className="xq-bad" /><span>Export failed</span></>;
  else label = <><CircleCheck size={14} className="xq-ok" /><span>{done} exported</span></>;

  return (
    <div className="xq" ref={ref}>
      <button className={'xq-btn' + (open ? ' on' : '') + (running ? ' busy' : '') + (fresh && !running ? ' fresh' : '')}
        onClick={() => { setOpen(!open); setSeen(done + failed); }} title="Exports">
        {label}
      </button>
      {open && (
        <div className="menu xq-pop">
          <div className="xq-head">
            <b><ListVideo size={14} /> Exports</b>
            {(done > 0 || failed > 0 || items.some((i) => i.status === 'canceled')) && <button className="btn ghost sm" onClick={clearFinished}>Clear finished</button>}
          </div>
          <div className="xq-list">
            {[...items].reverse().map((it) => <Item key={it.id} it={it} />)}
          </div>
          <div className="menu-hint">Each export renders the edit as it was when you queued it. Keep editing meanwhile.</div>
        </div>
      )}
    </div>
  );
}

function Item({ it }: { it: QueueItem }) {
  const active = it.status === 'running' || it.status === 'queued';
  return (
    <div className={'xq-item ' + it.status}>
      <div className="xq-row">
        <span className="xq-icon">
          {it.status === 'running' ? <Ring p={it.progress} size={18} />
            : it.status === 'queued' ? <Clock size={15} />
            : it.status === 'done' ? <CircleCheck size={15} className="xq-ok" />
            : it.status === 'error' ? <CircleAlert size={15} className="xq-bad" />
            : <X size={15} />}
        </span>
        <div className="xq-meta">
          <b title={it.fileName || it.name}>{it.fileName || it.name}</b>
          <span>{it.detail}</span>
        </div>
        <div className="xq-actions">
          {active && <button className="icon-btn sm" onClick={() => cancelExport(it.id)} title={it.status === 'queued' ? 'Remove from the queue' : 'Cancel this export'}><X size={13} /></button>}
          {it.status === 'done' && it.fileName && (
            <>
              <button className="icon-btn sm" onClick={() => revealExport(it.fileName!)} title="Show in Finder"><FolderSearch size={13} /></button>
              <button className="icon-btn sm" onClick={() => openExport(it.fileName!)} title="Open"><ExternalLink size={13} /></button>
            </>
          )}
          {!active && it.status !== 'done' && <button className="icon-btn sm" onClick={() => removeItem(it.id)} title="Remove"><X size={13} /></button>}
        </div>
      </div>
      {it.status === 'running' && (
        <>
          <div className="bar"><div style={{ width: `${Math.round(it.progress * 100)}%` }} /></div>
          <span className="xq-label">{it.label}</span>
        </>
      )}
      {it.status === 'queued' && <span className="xq-label">Waiting for the export before it</span>}
      {it.status === 'error' && <span className="xq-label xq-bad">{it.error}</span>}
      {it.status === 'done' && it.chaptersFile && (
        <button className="xq-label xq-link" onClick={() => revealExport(it.chaptersFile!)}>+ chapters: {it.chaptersFile}</button>
      )}
    </div>
  );
}

/** Top bar: proxy files being made (click for Preview settings). */
export function ProxyChip() {
  const status = useProxies((s) => s.status);
  const running = runningProxies(status);
  if (!running.length) return null;
  const p = running.reduce((a, r) => a + r.progress, 0) / running.length;
  return (
    <button className="xq-btn proxy" onClick={() => openSettings('preview')} title={`Making light preview copies of ${running.map((r) => r.name).join(', ')} for smooth playback. Exports use the originals.`}>
      <Zap size={13} /><span>Optimizing {running.length > 1 ? `${running.length} videos` : 'video'}</span><span className="num">{Math.round(p * 100)}%</span>
    </button>
  );
}
