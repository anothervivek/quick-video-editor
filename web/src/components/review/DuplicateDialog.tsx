import { Copy } from 'lucide-react';
import { useDuplicateAsk } from '../../lib/review/duplicates';
import { Dialog } from '../Dialog';

/** "You already have these" — shown when an import repeats files in the library. */
export function DuplicateDialog() {
  const q = useDuplicateAsk();
  if (!q) return null;
  const n = q.dups.length;
  const rest = q.total - n;
  return (
    <Dialog alert label="Duplicate files" className="rv-dup-modal" testid="duplicate-dialog" onClose={() => q.resolve(null)}>
      <div className="rv-dup-head">
        <span className="rv-dup-ico"><Copy size={20} /></span>
        <div>
          <h3>{n === 1 ? 'This file is already in your media' : `${n} files are already in your media`}</h3>
          <p className="dim">Same picture and sound, so importing again just makes a copy.</p>
        </div>
      </div>
      <ul className="rv-dup-list">
        {q.dups.slice(0, 8).map((d, i) => (
          <li key={i}><b>{d.file.name}</b>{d.existing !== d.file.name || d.inBatch ? <span className="dim"> {d.inBatch ? 'repeats' : 'is'} {d.existing}</span> : <span className="dim"> already imported</span>}</li>
        ))}
        {n > 8 && <li className="dim">and {n - 8} more</li>}
      </ul>
      <div className="rv-dup-actions">
        <button className="btn ghost" onClick={() => q.resolve(null)}>Cancel</button>
        <button className="btn" onClick={() => q.resolve(false)}>Import anyway</button>
        <button className="btn primary" autoFocus onClick={() => q.resolve(true)} data-testid="dup-skip">
          {rest > 0 ? `Skip duplicates, import ${rest}` : 'Skip duplicates'}
        </button>
      </div>
    </Dialog>
  );
}
