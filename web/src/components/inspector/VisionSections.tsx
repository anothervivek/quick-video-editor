// Inspector sections for the AI vision tools: auto reframe and motion tracking
// (Basic tab), object cutout (Cutout tab).

import { useState } from 'react';
import { Crosshair, Frame, Loader2, MousePointerClick, RotateCcw, Sparkles, X } from 'lucide-react';
import { editor, useEditor } from '../../lib/editor';
import { updateClip } from '../../lib/actions';
import { ASPECT_PRESETS, Clip, aspectOf, clipEnd } from '../../lib/project';
import { Section, Segmented, Slider, Switch } from '../Controls';
import { Follow, autoReframe, cancelReframe, useReframeState } from '../../lib/ai/reframe';
import { cancelTracking, trackTargets, useTrackState } from '../../lib/ai/tracking';
import { cutoutKey, picking, retryCutout, setCutout, startPicking, stopPicking, useCutoutJob } from '../../lib/ai/cutout';
import { useStore } from '../../lib/store';
import { startTrackPick } from '../viewer/VisionOverlay';
import './VisionSections.css';
import { thisComputer } from '../../lib/platform';

// ---------------------------------------------------------------- auto reframe

const REFRAME_ASPECTS = ['9:16', '1:1', '4:5', '16:9', '4:3'];
const FOLLOWS: { value: Follow; label: string }[] = [
  { value: 'calm', label: 'Calm' },
  { value: 'normal', label: 'Normal' },
  { value: 'fast', label: 'Snappy' },
];

export function ReframeSection({ clip }: { clip: Clip }) {
  const canvas = useEditor((s) => s.project.canvas);
  const current = aspectOf(canvas);
  const [aspect, setAspect] = useState(() => (current === '9:16' ? '16:9' : '9:16'));
  const [follow, setFollow] = useState<Follow>('normal');
  const [zoom, setZoom] = useState(100);
  const [scope, setScope] = useState<'clip' | 'all'>('clip');
  const running = useReframeState((s) => s.running);
  const label = useReframeState((s) => s.label);
  const progress = useReframeState((s) => s.progress);
  const pct = Math.round(progress * 100);
  const run = () => {
    const p = editor.get().project;
    const ids = scope === 'all' ? p.clips.filter((c) => (c.kind === 'video' || c.kind === 'image') && c.media).map((c) => c.id) : [clip.id];
    autoReframe({ aspect, follow, zoom, clips: ids });
  };
  return (
    <Section id="clip-reframe" title={<span className="vision-title"><Frame size={13} /> Auto reframe</span>} defaultOpen={false}>
      <p className="hint">Changes the video's shape and moves the picture to keep the subject in frame. You can fine-tune the result with the position keyframes.</p>
      <div className="vision-aspects">
        {REFRAME_ASPECTS.map((a) => {
          const [w, h] = a.split(':').map(Number);
          const hint = ASPECT_PRESETS.find((x) => x.value === a)?.hint;
          return (
            <button key={a} className={aspect === a ? 'on' : ''} onClick={() => setAspect(a)} title={hint} disabled={running}>
              <i className="ratio-box" style={{ width: w >= h ? 16 : (16 * w) / h, height: w >= h ? (16 * h) / w : 16 }} />
              <span>{a}</span>
            </button>
          );
        })}
      </div>
      <div className="field-row"><span>Follow</span><Segmented value={follow} options={FOLLOWS} onChange={setFollow} /></div>
      <Slider label="Zoom" value={zoom} min={100} max={200} defaultValue={100} onChange={setZoom} format={(v) => `${Math.round(v)}%`} />
      <div className="field-row"><span>Apply to</span><Segmented value={scope} options={[{ value: 'clip', label: 'This clip' }, { value: 'all', label: 'All clips' }]} onChange={setScope} /></div>
      {running ? (
        <div className="stab-status">
          <div className="row space"><span><Loader2 size={12} className="spin" /> {label}</span><span className="num">{pct}%</span></div>
          <div className="bar"><div style={{ width: `${pct}%` }} /></div>
          <button className="btn sm ghost" onClick={cancelReframe}><X size={13} /> Cancel</button>
        </div>
      ) : (
        <button className="btn primary sm vision-go" onClick={run} disabled={clip.kind !== 'video' && clip.kind !== 'image'}>
          <Sparkles size={13} /> Reframe to {aspect}
        </button>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- motion tracking

export function TrackSection({ clip }: { clip: Clip }) {
  useEditor((s) => s.project.clips); // targets change with the edit
  const media = useEditor((s) => s.media);
  const targets = trackTargets(clip);
  const [pick, setPick] = useState<string | null>(null);
  const [scale, setScale] = useState(false);
  const target = targets.find((t) => t.id === pick) ?? targets[0];
  const running = useTrackState((s) => s.clip === clip.id);
  const progress = useTrackState((s) => s.progress);
  const tracked = !!(clip.kf?.x?.length && clip.kf.x.length > 2);
  const clear = () => { const kf = { ...clip.kf }; delete kf.x; delete kf.y; delete kf.scale; updateClip(clip.id, { kf }); };
  const name = (c: Clip) => media.find((m) => m.name === c.media)?.name ?? c.media ?? 'Video';
  return (
    <Section id="clip-track" title={<span className="vision-title"><Crosshair size={13} /> Track motion</span>} defaultOpen={false}>
      {!targets.length ? (
        <p className="hint">Place this clip over a video (overlapping in time) to make it follow something that moves in the video.</p>
      ) : (
        <>
          <p className="hint">Makes this clip follow something in the video: draw a box around it on the player. Speed changes and trims are taken into account.</p>
          {targets.length > 1 && (
            <div className="field-row">
              <span>Video</span>
              <select className="select" value={target.id} onChange={(e) => setPick(e.target.value)}>
                {targets.map((t) => <option key={t.id} value={t.id}>{name(t)} · {t.start.toFixed(1)}–{clipEnd(t).toFixed(1)} s</option>)}
              </select>
            </div>
          )}
          <label className="switch-row">
            <span>Follow size<span className="dim small sub">Grow and shrink as the object gets closer or farther</span></span>
            <Switch checked={scale} onChange={setScale} label="Follow size" />
          </label>
          {running ? (
            <div className="stab-status">
              <div className="row space"><span><Loader2 size={12} className="spin" /> Tracking…</span><span className="num">{Math.round(progress * 100)}%</span></div>
              <div className="bar"><div style={{ width: `${Math.round(progress * 100)}%` }} /></div>
              <button className="btn sm ghost" onClick={cancelTracking}><X size={13} /> Cancel</button>
            </div>
          ) : (
            <div className="row vision-row">
              <button className="btn primary sm" onClick={() => startTrackPick(clip.id, target.id, scale)}><Crosshair size={13} /> Select what to follow</button>
              {tracked && <button className="btn ghost sm" onClick={clear} title="Remove the position keyframes"><RotateCcw size={13} /> Remove</button>}
            </div>
          )}
        </>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- object cutout

export function ObjectCutoutSection({ clip }: { clip: Clip }) {
  const cut = clip.cutout;
  const on = !!cut?.on;
  const pickingThis = useStore(picking, (s) => s.clip === clip.id);
  const job = useCutoutJob(clip.id);
  const clicks = cut?.points.length ?? 0;
  const toggle = (v: boolean) => {
    if (v && !clicks) { setCutout(clip.id, { on: true, points: [] }); startPicking(clip.id); return; }
    if (!v && pickingThis) stopPicking();
    setCutout(clip.id, { ...(cut ?? { points: [] }), on: v });
  };
  const pct = Math.round((job?.progress ?? 0) * 100);
  return (
    <Section id="cutout-object" title="Cut out an object" right={<Switch checked={on} onChange={toggle} label="Cut out an object" />}>
      <div className="row ai-note">
        <MousePointerClick size={18} />
        <p className="hint">Click any object in the player (a person, a pet, a car, a cup…) to keep only it. Add or remove parts with more clicks. The cutout follows the object as it moves. Runs on {thisComputer}.</p>
      </div>
      {on && (
        <>
          {pickingThis ? (
            <div className="stab-status"><span className="dim small">Click on the player · Enter when done</span><button className="btn sm primary" onClick={stopPicking}>Done</button></div>
          ) : (
            <div className="row vision-row">
              <button className="btn sm" onClick={() => startPicking(clip.id)}><MousePointerClick size={13} /> {clicks ? 'Edit selection' : 'Pick object'}</button>
              {clicks > 0 && <span className="dim small num">{clicks} click{clicks > 1 ? 's' : ''}</span>}
            </div>
          )}
          {job && !job.error && !pickingThis && (
            <div className="stab-status">
              <div className="row space"><span><Loader2 size={12} className="spin" /> {job.phase === 'model' ? 'Loading the AI model…' : job.phase === 'track' ? 'Following the object…' : 'Cutting out frames…'}</span><span className="num">{pct}%</span></div>
              <div className="bar"><div style={{ width: `${pct}%` }} /></div>
              <span className="dim small">The player shows a quick preview meanwhile. You can keep editing.</span>
            </div>
          )}
          {job?.error && (
            <div className="stab-status">
              <p className="error">{job.error}</p>
              <button className="btn sm" onClick={() => retryCutout(clip.id)}>Try again</button>
            </div>
          )}
          {!job && !pickingThis && clicks > 0 && cut?.trackKey === cutoutKey(clip) && <div className="stab-status ok">✓ Ready. The player and the export use the same cutout.</div>}
        </>
      )}
    </Section>
  );
}
