import { Waves } from 'lucide-react';
import { useEditor } from '../../lib/editor';
import { updateClip } from '../../lib/actions';
import { Clip, SmoothMode } from '../../lib/project';
import { canSmooth, smoothNeed, smoothOf, smoothStore, useSmoothMap, ensureSmooth } from '../../lib/ai/smooth';
import { Section } from '../Controls';

const MODES: { value: SmoothMode; label: string; hint: string }[] = [
  { value: 'off', label: 'Off', hint: 'Repeat source frames (can look choppy)' },
  { value: 'blend', label: 'Frame blending', hint: 'Mixes neighbouring frames. Quick to prepare, a little soft' },
  { value: 'flow', label: 'Optical flow', hint: 'Draws new frames from the motion. Sharpest, takes longer' },
];

/** Smooth slow motion: in-between frames for clips slowed below 1x (Speed tab). */
export function SmoothSlowMoSection({ clip }: { clip: Clip }) {
  useSmoothMap(); // re-render on progress
  useEditor((s) => s.stab);
  useEditor((s) => s.project.canvas.fps);
  if (clip.kind !== 'video' || clip.freeze) return null;
  const mode = clip.smooth ?? 'off';
  const slow = canSmooth(clip);
  const need = smoothNeed(clip);
  const st = smoothOf(clip);
  const pct = Math.round((st?.progress ?? 0) * 100);
  const retry = () => {
    if (!need) return;
    smoothStore.set((s) => { const map = { ...s.map }; delete map[need.key]; return { map }; });
    ensureSmooth(clip);
  };
  return (
    <Section id="speed-smooth" title="Smooth slow motion" dirty={mode !== 'off'} onReset={() => updateClip(clip.id, { smooth: 'off' })}>
      {clip.reverse ? (
        <p className="hint">Not available for reversed clips.</p>
      ) : !slow ? (
        <p className="hint">Slow this clip down (for example to 0.5× or 0.25×) and new frames can be drawn in between, so slow motion plays fluidly instead of stuttering.</p>
      ) : (
        <>
          <div className="stab-levels">
            {MODES.map((m) => (
              <button key={m.value} className={mode === m.value ? 'on' : ''} onClick={() => updateClip(clip.id, { smooth: m.value })} title={m.hint}>
                <b>{m.label}</b>
                <span>{m.hint}</span>
              </button>
            ))}
          </div>
          {need && (st?.state === 'running' || st?.state === 'none') && (
            <div className="stab-status">
              <div className="row space"><span>{need.mode === 'flow' ? 'Drawing in-between frames…' : 'Blending frames…'}</span><span className="num">{pct}%</span></div>
              <div className="bar"><div style={{ width: `${pct}%` }} /></div>
              <span className="dim small">{need.mult}× frames. The player shows the normal clip until it's done.</span>
            </div>
          )}
          {need && st?.state === 'waiting' && <div className="stab-status"><span className="dim small">Starts when stabilizing has finished.</span></div>}
          {need && st?.state === 'done' && <div className="stab-status ok">✓ Smooth. The player and the export use the {need.mult}× frames.</div>}
          {need && st?.state === 'error' && (
            <div className="stab-status">
              <p className="error">{st.error || 'Could not make the in-between frames'}</p>
              <button className="btn sm" onClick={retry}>Try again</button>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

/** Timeline badge: smooth slow motion on, with render progress. */
export function SmoothBadge({ clip }: { clip: Clip }) {
  useSmoothMap();
  if (!clip.smooth || clip.smooth === 'off') return null;
  const st = smoothOf(clip);
  if (!st) return null;
  const running = st.state === 'running' || st.state === 'none' || st.state === 'waiting';
  return (
    <span className={'tlx-badge' + (st.state === 'error' ? ' bad' : '')} title={running ? 'Preparing smooth slow motion…' : st.state === 'error' ? 'Smooth slow motion failed' : 'Smooth slow motion'}>
      <Waves size={10} strokeWidth={2.2} />
      {running && <span className="num">{Math.round(st.progress * 100)}%</span>}
    </span>
  );
}
