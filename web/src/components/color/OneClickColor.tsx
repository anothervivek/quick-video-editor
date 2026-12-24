// One-click color for the selected clip(s): Auto color, Match color (pick a
// reference clip), Copy / Paste color. The work is in lib/color/actions.ts.

import { useEffect, useState } from 'react';
import { useBusyTask } from '../../lib/busy';
import { Wand2, Pipette, Copy, ClipboardPaste, Loader2 } from 'lucide-react';
import { editor, useEditor } from '../../lib/editor';
import { Clip, clipDur } from '../../lib/project';
import { copiedColor, copyColor, onCopiedColor, pasteColor, runAutoColor, runMatchColor } from '../../lib/color/actions';
import { toast } from '../../lib/editor';
import { fmtTime } from '../Controls';
import { Dropdown } from '../viewer/Transport';
import './Color.css';

const isVisual = (c: Clip) => (c.kind === 'video' || c.kind === 'image') && !!c.media;

function useCopied() {
  const [, force] = useState(0);
  useEffect(() => onCopiedColor(() => force((n) => n + 1)), []);
  return copiedColor();
}

/** Auto / Match / Copy / Paste for `ids` (the clip in the Adjust tab, or the selection). */
export function OneClickColor({ ids }: { ids: string[] }) {
  const [busy, setBusy] = useState<'auto' | 'match' | null>(null);
  useBusyTask(busy && (busy === 'auto' ? 'Auto color' : 'Matching color'));
  const copied = useCopied();
  const clips = useEditor((s) => s.project.clips);
  const refs = clips.filter((c) => isVisual(c) && !ids.includes(c.id)).sort((a, b) => a.start - b.start);
  const run = async (kind: 'auto' | 'match', fn: () => Promise<void>) => {
    setBusy(kind);
    try { await fn(); } finally { setBusy(null); }
  };
  const many = ids.length > 1;
  return (
    <div className="oneclick">
      <div className="oneclick-row">
        <button className="btn sm oneclick-main" disabled={!!busy} onClick={() => run('auto', () => runAutoColor(ids))} title="Fix white balance, exposure and contrast automatically. The result lands in the sliders below so you can fine-tune it.">
          {busy === 'auto' ? <Loader2 size={13} className="spin" /> : <Wand2 size={13} />} Auto color
        </button>
        <Dropdown
          className="match-menu"
          title="Match the color of another clip"
          label={<>{busy === 'match' ? <Loader2 size={13} className="spin" /> : <Pipette size={13} />} Match…</>}
        >
          {(close) => (
            <>
              <div className="menu-title">Match {many ? `${ids.length} clips` : 'this clip'} to…</div>
              {!refs.length && <div className="menu-hint">Add another video or photo to the timeline to use as the reference.</div>}
              <div className="match-list">
                {refs.map((c) => {
                  const time = editor.get().time;
                  const under = time >= c.start && time < c.start + clipDur(c);
                  return (
                    <button key={c.id} className="menu-item match-item" onClick={() => { close(); run('match', () => runMatchColor(ids, c.id)); }}>
                      <span className="match-name ellipsis">{c.media}</span>
                      <span className="dim num">{fmtTime(c.start)}{under ? ' · playhead frame' : ''}</span>
                    </button>
                  );
                })}
              </div>
              <div className="menu-hint">Uses the reference's frame under the playhead (or its middle) as it looks after its own adjustments.</div>
            </>
          )}
        </Dropdown>
      </div>
      <div className="oneclick-row">
        <button className="btn sm ghost grow" disabled={many} onClick={() => { try { copyColor(ids[0]); toast('Color copied · select clips and Paste color'); } catch (e) { toast((e as Error).message); } }} title="Copy this clip's color settings (filter, light, color, curves, wheels, HSL)">
          <Copy size={13} /> Copy color
        </button>
        <button className="btn sm ghost grow" disabled={!copied} onClick={() => { try { const n = pasteColor(ids); toast(`Color pasted onto ${n} clip${n > 1 ? 's' : ''}`); } catch (e) { toast((e as Error).message); } }} title={copied ? 'Give the selected clips the copied color settings' : 'Copy a clip\'s color first'}>
          <ClipboardPaste size={13} /> Paste color
        </button>
      </div>
    </div>
  );
}
