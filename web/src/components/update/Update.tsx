import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownToLine } from 'lucide-react';
import { downloadUpdate, installUpdate, update, useUpdate, watchForUpdates } from '../../lib/update';
import { CloseButton, Dialog } from '../Dialog';
import './Update.css';

/** Only there when a new version is out. The top bar's (`watch`) looks for it and holds the window; the home screen covers that one and has its own. */
export function UpdateChip({ watch }: { watch?: boolean }) {
  const { info, open } = useUpdate();
  useEffect(() => (watch ? watchForUpdates() : undefined), [watch]);
  const show = () => update.set({ open: true });
  return (
    <>
      {info?.newer && (
        <button className="update-chip" onClick={show} title={`Quick Video Editor ${info.latest} is out`} data-testid="update-chip">
          <ArrowDownToLine size={13} /> {info.phase === 'downloading' ? `${Math.round(info.progress * 100)}%` : info.phase === 'ready' ? 'Restart to update' : 'Update'}
        </button>
      )}
      {watch && open && info?.newer && <UpdateDialog />}
    </>
  );
}

/** Release notes come as Markdown: plain lines are enough here. */
const lines = (md: string) => md.replace(/\r/g, '').replace(/<[^>]*>/g, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|`)/g, '')
  .split('\n').map((l) => l.trim()).filter((l) => l && !/^[-|:\s]+$/.test(l)).map((l) => ({ head: /^#/.test(l), item: /^[-*] /.test(l), text: l.replace(/^(#+|[-*]) /, '') }));

function UpdateDialog() {
  const { info } = useUpdate();
  if (!info) return null;
  const close = () => update.set({ open: false });
  const { phase } = info, mb = Math.round(info.size / 1e6);
  return createPortal(
    <Dialog label="Update" className="update-modal" testid="update-dialog" onClose={close} onEnter={phase === 'idle' ? downloadUpdate : phase === 'ready' ? installUpdate : undefined}>
      <div className="row space"><h2>Version {info.latest} is out</h2><CloseButton onClick={close} /></div>
      <p className="hint">You have {info.current}.</p>
      {info.notes && <div className="update-notes">{lines(info.notes).map((l, i) => (l.head ? <b key={i}>{l.text}</b> : <p key={i} className={l.item ? 'item' : ''}>{l.text}</p>))}</div>}
      {info.error && <p className="hint warn-text" role="alert">{info.error}.</p>}
      {phase === 'downloading' && <div className="bar"><div style={{ width: `${info.progress * 100}%` }} /></div>}
      <div className="row space">
        <a className="btn ghost sm" href={info.url} target="_blank" rel="noreferrer">All releases</a>
        {phase === 'idle' && <button className="btn primary" onClick={downloadUpdate}>Download{mb ? ` (${mb} MB)` : ''}</button>}
        {phase === 'downloading' && <span className="dim small">Downloading… {Math.round(info.progress * 100)}%. You can keep editing.</span>}
        {(phase === 'ready' || phase === 'installing') && <button className="btn primary" disabled={phase === 'installing'} onClick={installUpdate}>{phase === 'ready' ? 'Restart and update' : 'Installing…'}</button>}
      </div>
    </Dialog>,
    document.body,
  );
}
