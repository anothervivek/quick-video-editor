import { FilePlus2, History, LifeBuoy } from 'lucide-react';
import { browseVersions, keepRecovered, startFresh, useRecovery } from '../../lib/versions';
import { fmtTime } from '../Controls';
import { Dialog } from '../Dialog';
import './Versions.css';

/** Shown on launch after the app quit unexpectedly. */
export function RecoveryDialog() {
  const info = useRecovery((s) => s.info);
  if (!info) return null;
  const s = info.session;
  const when = s ? new Date(s.savedAt).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : null;
  return (
    <Dialog alert label="Quick Video Editor quit unexpectedly" className="recovery-modal" testid="recovery-dialog">
      <div className="recovery-head">
        <span className="recovery-ico"><LifeBuoy size={22} /></span>
        <div>
          <h2>Quick Video Editor quit unexpectedly</h2>
          <p className="dim">Your work was autosaved. Pick up where you left off?</p>
        </div>
      </div>
      {s && s.clips > 0 ? (
        <div className="recovery-card">
          <div><span>Last autosave</span><b>{when}</b></div>
          <div><span>Project</span><b>{s.name || 'Untitled edit'}</b></div>
          <div><span>Clips</span><b className="num">{s.clips}</b></div>
          <div><span>Length</span><b className="num">{fmtTime(s.duration)}</b></div>
        </div>
      ) : <p className="hint">The last autosave is empty, so there's nothing to restore.</p>}
      <div className="recovery-actions">
        <button className="btn ghost" onClick={startFresh}><FilePlus2 size={13} /> Start a new project</button>
        <button className="btn" onClick={browseVersions}><History size={13} /> Earlier versions…</button>
        <button className="btn primary" onClick={keepRecovered} autoFocus data-testid="recovery-restore">Restore autosave</button>
      </div>
      <p className="hint inline">Either way, the recovered edit is kept in Versions.</p>
    </Dialog>
  );
}
