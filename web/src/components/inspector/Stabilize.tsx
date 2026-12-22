import { useEditor } from '../../lib/editor';
import { updateClip } from '../../lib/actions';
import { Clip, STAB_LEVELS } from '../../lib/project';
import { stabOf, retryStab } from '../../lib/stabilize';
import { Section, Switch } from '../Controls';

/** Stabilize shaky footage (videos). */
export function StabilizeSection({ clip }: { clip: Clip }) {
  const stab = useEditor((s) => s.stab);
  const st = stabOf(clip, stab);
  const on = clip.stabilize !== 'off';
  const pct = Math.round((st?.progress ?? 0) * 100);
  return (
    <Section id="clip-stabilize" title="Stabilize" defaultOpen={false} right={<Switch checked={on} onChange={(v) => updateClip(clip.id, { stabilize: v ? 'recommended' : 'off' })} label="Stabilize" />}>
      {!on && <p className="hint">Smooths out shaky handheld footage. The picture is zoomed in slightly to hide the moving edges.</p>}
      {on && (
        <>
          <div className="stab-levels">
            {STAB_LEVELS.map((l) => (
              <button key={l.value} className={clip.stabilize === l.value ? 'on' : ''} onClick={() => updateClip(clip.id, { stabilize: l.value })} title={l.hint}>
                <b>{l.label}</b>
                <span>{l.hint}</span>
              </button>
            ))}
          </div>
          {st?.state === 'running' && (
            <div className="stab-status">
              <div className="row space"><span>{st.phase === 'render' ? 'Rendering the steady version…' : 'Analyzing camera shake…'}</span><span className="num">{pct}%</span></div>
              <div className="bar"><div style={{ width: `${pct}%` }} /></div>
              <span className="dim small">The player shows the original until it's done. You can keep editing.</span>
            </div>
          )}
          {st?.state === 'done' && <div className="stab-status ok">✓ Stabilized. The player and the export use the steady version.</div>}
          {st?.state === 'error' && (
            <div className="stab-status">
              <p className="error">{st.error || 'Stabilization failed'}</p>
              <button className="btn sm" onClick={() => retryStab(clip)}>Try again</button>
            </div>
          )}
        </>
      )}
    </Section>
  );
}
