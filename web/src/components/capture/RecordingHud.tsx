import { Camera, Mic, Monitor, Pause, Play, Square, Trash2 } from 'lucide-react';
import { cancelRecording, pauseRecording, resumeRecording, stopRecording, useCapture } from '../../lib/capture';
import { later } from '../later';
import './Capture.css';

const RecordPanel = later(() => import('./RecordPanel').then((m) => m.RecordPanel));

const clock = (t: number) => {
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

/** The recorder panel, the countdown and the floating recording bar. Mounted once in App. */
export function Capture() {
  const phase = useCapture((s) => s.phase);
  const open = useCapture((s) => s.panelOpen);
  return (
    <>
      {open && phase === 'idle' && <RecordPanel />}
      {phase !== 'idle' && <RecordingHud />}
    </>
  );
}

function RecordingHud() {
  const phase = useCapture((s) => s.phase);
  const count = useCapture((s) => s.countdown);
  const elapsed = useCapture((s) => s.elapsed);
  const saving = useCapture((s) => s.saving);
  const level = useCapture((s) => s.level);
  const sources = useCapture((s) => s.sources);

  if (phase === 'countdown') {
    return (
      <div className="rec-countdown" data-testid="rec-countdown">
        <div className="rec-count-num" key={count}>{count}</div>
        <div className="rec-count-label">Recording starts…</div>
        <button className="btn" onClick={cancelRecording}>Cancel</button>
      </div>
    );
  }
  const bars = 8;
  const lit = Math.round(Math.sqrt(level) * bars);
  return (
    <div className={'rec-hud ' + phase} data-testid="rec-hud" role="status">
      {phase === 'starting' && <span className="rec-hud-label">Getting ready…</span>}
      {phase === 'saving' && (
        <>
          <span className="rec-hud-label">Saving recording…</span>
          <div className="rec-hud-bar"><i style={{ width: `${Math.round(saving * 100)}%` }} /></div>
          <span className="num small">{Math.round(saving * 100)}%</span>
        </>
      )}
      {(phase === 'recording' || phase === 'paused') && (
        <>
          <span className={'rec-dot' + (phase === 'paused' ? ' paused' : '')} />
          <span className="rec-hud-time num">{clock(elapsed)}</span>
          <span className="rec-hud-src">
            {sources.screen && <Monitor size={13} />}
            {sources.camera && <Camera size={13} />}
            {sources.mic && <Mic size={13} />}
          </span>
          {sources.mic && (
            <span className="rec-hud-meter" aria-label="Microphone level">
              {Array.from({ length: bars }, (_, i) => <i key={i} className={i < lit ? (i >= bars - 1 ? 'hot' : 'lit') : ''} />)}
            </span>
          )}
          <span className="rec-hud-sep" />
          {phase === 'recording'
            ? <button className="rec-hud-btn" onClick={pauseRecording} title="Pause"><Pause size={14} fill="currentColor" /></button>
            : <button className="rec-hud-btn" onClick={resumeRecording} title="Resume"><Play size={14} fill="currentColor" /></button>}
          <button className="rec-hud-btn stop" onClick={() => { stopRecording().catch(() => {}); }} title="Stop and add to the timeline" data-testid="rec-stop"><Square size={12} fill="currentColor" /> Stop</button>
          <button className="rec-hud-btn" onClick={cancelRecording} title="Discard this recording"><Trash2 size={14} /></button>
        </>
      )}
    </div>
  );
}
