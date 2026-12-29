import { Sparkles } from 'lucide-react';
import { toast, useEditor } from '../../lib/editor';
import { Clip } from '../../lib/project';
import { cancelUpscale, upscaleClip, upscaleIssue, useUpscaling } from '../../lib/ai/upscale';
import { Section } from '../Controls';

const time = (s: number) => (s < 90 ? `${Math.max(1, Math.round(s))} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

/** Make a small video or photo twice as large, with detail drawn in by AI. */
export function UpscaleSection({ clip }: { clip: Clip }) {
  const m = useEditor((s) => s.media.find((x) => x.name === clip.media));
  const { clip: at, job } = useUpscaling();
  const issue = upscaleIssue(clip);
  if (!m) return null;
  return (
    <Section id="clip-upscale" title="Enlarge with AI" defaultOpen={false}>
      {at === clip.id && job ? (
        <div className="stab-status">
          <div className="row space"><span>{job.left ? `About ${time(job.left)} left` : 'Starting…'}</span><span className="num">{Math.round(job.progress * 100)}%</span></div>
          <div className="bar"><div style={{ width: `${job.progress * 100}%` }} /></div>
          <span className="dim small">You can keep editing.</span>
          <button className="btn full" onClick={cancelUpscale}>Cancel</button>
        </div>
      ) : issue ? <p className="hint">{issue}.</p> : (
        <>
          <p className="hint">Makes old or small footage sharp at twice the size. {clip.kind === 'video' ? 'Videos take a while: seconds to minutes of work for each second.' : ''}</p>
          <button className="btn full" disabled={!!at} onClick={() => upscaleClip(clip.id).catch((e) => toast((e as Error).message))}><Sparkles size={14} /> {m.width}×{m.height} → {m.width * 2}×{m.height * 2}</button>
        </>
      )}
    </Section>
  );
}
