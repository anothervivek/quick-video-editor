import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useWork } from '../../lib/busy';
import { Ring } from './ExportQueue';
import './ExportQueue.css';

/**
 * The one place that shows what the app is working on: a chip in the top bar
 * (spinner or progress ring, the newest task, +N more) and a list on click.
 */
export function WorkChip() {
  const work = useWork();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', off);
    return () => window.removeEventListener('pointerdown', off);
  }, [open]);
  useEffect(() => { if (!work.length) setOpen(false); }, [work.length]);
  if (!work.length) return null;

  const top = work[work.length - 1];
  return (
    <div className="xq" ref={ref}>
      <button className={'xq-btn busy wk-btn' + (open ? ' on' : '')} onClick={() => setOpen(!open)} title={work.map((w) => w.label).join('\n')} data-testid="work-chip">
        {top.progress === null ? <Loader2 size={14} className="wk-spin" /> : <Ring p={top.progress} />}
        <span className="wk-label">{top.label}</span>
        {top.progress !== null && <span className="num">{Math.round(top.progress * 100)}%</span>}
        {work.length > 1 && <span className="xq-badge">+{work.length - 1}</span>}
      </button>
      {open && (
        <div className="menu xq-pop">
          <div className="xq-head"><b>Working on</b></div>
          <div className="xq-list">
            {work.slice().reverse().map((w) => (
              <div key={w.id} className="xq-item">
                <div className="xq-row">
                  <span className="xq-icon">{w.progress === null ? <Loader2 size={14} className="wk-spin" /> : <Ring p={w.progress} />}</span>
                  <div className="xq-meta"><b>{w.label}</b></div>
                  {w.progress !== null && <span className="num dim small">{Math.round(w.progress * 100)}%</span>}
                </div>
                <div className="bar"><div className={w.progress === null ? 'wk-indet' : ''} style={{ width: w.progress === null ? '30%' : `${Math.round(w.progress * 100)}%` }} /></div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
