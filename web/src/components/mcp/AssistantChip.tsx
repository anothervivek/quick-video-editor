// "Claude is editing…" chip: shows while an AI assistant (MCP) changes the
// edit, with its latest action, then fades out a few seconds after the last
// one. Click it for Settings → AI assistants.

import { useEffect, useState } from 'react';
import { Check, Sparkles, X } from 'lucide-react';
import { useActivity } from '../../lib/mcp/activity';
import { openSettings } from '../../lib/appState';
import './AssistantChip.css';
import { keys } from '../../lib/platform';

const LINGER_MS = 3500;

export function AssistantChip() {
  const busy = useActivity((s) => s.busy);
  const last = useActivity((s) => s.last);
  const progress = useActivity((s) => s.progress);
  const [gone, setGone] = useState(true);

  useEffect(() => {
    if (!last) return;
    if (busy > 0) { setGone(false); return; }
    setGone(false);
    const t = window.setTimeout(() => setGone(true), LINGER_MS);
    return () => clearTimeout(t);
  }, [busy, last]);

  if (!last || gone) return null;
  const working = busy > 0;
  return (
    <button
      className={'assistant-chip' + (working ? ' busy' : '')}
      onClick={() => openSettings('assistants')}
      title={keys('An AI assistant is editing through MCP. Every change can be undone with ⌘Z.')}
    >
      <span className="ac-icon">{working ? <Sparkles size={13} /> : last.ok === false ? <X size={13} /> : <Check size={13} />}</span>
      <b>{working ? `${last.client} is editing…` : last.client}</b>
      <span className="ac-label">{last.label}</span>
      {working && progress !== null && progress > 0 && progress < 1 && (
        <span className="ac-progress"><i style={{ width: `${Math.round(progress * 100)}%` }} /></span>
      )}
    </button>
  );
}
