import { useEffect, useState } from 'react';
import { Brush, Loader2, Pipette, UserRound } from 'lucide-react';
import { editor, updateProject, useProjectMedia } from '../../lib/editor';
import { baked, retryBake, useBake } from '../../lib/ai/bake';
import { brushing } from '../../lib/ai/brush';
import * as engine from '../../lib/engine';
import { cutoutOn, needsMatte } from '../../lib/matte';
import { updateClip } from '../../lib/actions';
import { Chroma, Clip, DEFAULT_CHROMA, MatteOpts } from '../../lib/project';
import { Section, Segmented, Slider, Switch, ColorField } from '../Controls';
import { ObjectCutoutSection } from './VisionSections';
import { thisComputer } from '../../lib/platform';

const hex = (r: number, g: number, b: number) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

/** Average color of a 3×3 patch of the preview canvas at a client point, or null if outside it. */
export function samplePreview(clientX: number, clientY: number): string | null {
  const cv = document.querySelector<HTMLCanvasElement>('.viewer canvas');
  if (!cv) return null;
  const r = cv.getBoundingClientRect();
  if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return null;
  const x = Math.floor(((clientX - r.left) / r.width) * cv.width);
  const y = Math.floor(((clientY - r.top) / r.height) * cv.height);
  const tmp = document.createElement('canvas');
  tmp.width = 3; tmp.height = 3;
  const ctx = tmp.getContext('2d', { willReadFrequently: true })!;
  // The renderer keeps its drawing buffer, so the WebGL canvas can be copied.
  ctx.drawImage(cv, Math.max(0, x - 1), Math.max(0, y - 1), 3, 3, 0, 0, 3, 3);
  const d = ctx.getImageData(0, 0, 3, 3).data;
  let R = 0, G = 0, B = 0;
  for (let i = 0; i < d.length; i += 4) { R += d[i]; G += d[i + 1]; B += d[i + 2]; }
  return hex(R / 9, G / 9, B / 9);
}

/**
 * Pick a color from the player. The clip's key is paused meanwhile (without an
 * undo step) so the original colors show.
 */
function useEyedropper(clip: Clip, onPick: (color: string) => void) {
  const [active, setActive] = useState(false);
  const [hover, setHover] = useState<{ x: number; y: number; color: string } | null>(null);
  useEffect(() => {
    if (!active) return;
    const id = clip.id;
    const was = clip.chroma?.on ?? false;
    const setOn = (on: boolean) => updateProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, chroma: { ...c.chroma, on } } : c)) }));
    if (was) setOn(false);
    document.body.classList.add('eyedropper');
    let done = false;
    const finish = (color: string | null) => {
      if (done) return;
      done = true;
      if (was) setOn(true);
      setActive(false);
      setHover(null);
      if (color) onPick(color);
    };
    const move = (e: PointerEvent) => {
      const color = samplePreview(e.clientX, e.clientY);
      setHover(color ? { x: e.clientX, y: e.clientY, color } : null);
    };
    const down = (e: PointerEvent) => {
      const color = samplePreview(e.clientX, e.clientY);
      if ((e.target as HTMLElement).closest?.('.eyedropper-btn')) return;
      e.preventDefault();
      e.stopPropagation();
      finish(color);
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); finish(null); } };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
      document.body.classList.remove('eyedropper');
      if (!done && was) setOn(true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  return { active, start: () => setActive(true), cancel: () => setActive(false), hover };
}

/** A black and white file that says what stays (white) of the clip, instead of the AI. Shaders can read it too. */
function MatteFile({ clip }: { clip: Clip }) {
  const files = useProjectMedia().filter((m) => (m.kind === 'video' || m.kind === 'image') && !m.error && m.name !== clip.media);
  if (!files.length && !clip.matteMedia) return null;
  return (
    <div className="field-row">
      <span>Matte</span>
      <select className="select" aria-label="Matte file" title="A black and white video or picture: white stays, black goes. It runs in step with the clip's own source." value={clip.matteMedia ?? ''}
        onChange={(e) => updateClip(clip.id, e.target.value ? { matteMedia: e.target.value, removeBg: true } : { matteMedia: undefined, removeBg: false })}>
        <option value="">Found by AI</option>
        {clip.matteMedia && !files.some((m) => m.name === clip.matteMedia) && <option value={clip.matteMedia}>Missing: {clip.matteMedia}</option>}
        {files.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
      </select>
    </div>
  );
}

/** What a cutout is for, and how its edge looks: the same for people, picked objects and matte files. */
function CutoutFinish({ clip }: { clip: Clip }) {
  const job = useBake(clip), done = baked(clip), m = clip.matte ?? {};
  if (!needsMatte(clip) && !(clip.matteMedia && clip.removeBg)) return null;
  const set = (patch: MatteOpts, drag?: string) => updateClip(clip.id, { matte: { ...m, ...patch } }, drag && `matte:${clip.id}:${drag}`);
  const slider = (key: 'shrink' | 'soften' | 'steady', label: string, min: number, hint: string) => (
    <div title={hint}><Slider label={label} value={m[key] ?? 0} min={min} max={100} defaultValue={0} onChange={(v) => set({ [key]: v || undefined }, key)} format={(v) => `${Math.round(v)}`} /></div>
  );
  return (
    <Section id="cutout-finish" title="Cutout">
      <div className="field-row">
        <span>Use it to</span>
        <Segmented value={m.use ?? 'hide'} onChange={(v) => set({ use: v === 'effects' ? 'effects' : undefined })}
          options={[{ value: 'hide', label: 'Hide background' }, { value: 'effects', label: 'Effects only' }]} />
      </div>
      {m.use === 'effects' && <p className="hint inline">The whole picture stays. Effects on this clip, and effects that read it, know where the subject is.</p>}
      {clip.kind === 'video' && !clip.matteMedia && !cutoutOn(clip) && (
        <div className="field-row" title="A slower model with cleaner arms, hands and hair. It loads once (88 MB), then takes about a quarter of a second per frame on a fast computer.">
          <span>Best quality</span><Switch checked={!!m.best} onChange={(on) => set({ best: on || undefined })} label="Best quality" />
        </div>
      )}
      {slider('shrink', 'Shrink', -100, 'Moves the edge in (or out, below 0)')}
      {slider('soften', 'Soften', 0, 'A softer edge')}
      {clip.kind === 'video' && !clip.matteMedia && slider('steady', 'Steady', 0, 'Calms an edge that flickers. Too much smears fast movement.')}
      {!clip.matteMedia && clip.kind === 'video' && (job?.state === 'error' ? (
        <div className="stab-status"><p className="error">{job.error}</p><button className="btn sm" onClick={() => retryBake(clip)}>Try again</button></div>
      ) : done ? (
        <>
          <div className="row vision-row">
            <button className="btn sm" onClick={() => { engine.pause(); brushing.set({ clip: clip.id, add: true }); }}><Brush size={13} /> Fix by hand</button>
            {!!m.strokes?.length && <span className="dim small num">{m.strokes.length} stroke{m.strokes.length > 1 ? 's' : ''}</span>}
          </div>
          <div className="stab-status ok">✓ Ready. Plays and exports without running the AI again.</div>
        </>
      ) : (
        <div className="stab-status">
          <div className="row space"><span><Loader2 size={12} className="spin" /> {job?.state === 'running' ? 'Cutting out every frame…' : 'Waiting to start…'}</span><span className="num">{Math.round((job?.progress ?? 0) * 100)}%</span></div>
          <div className="bar"><div style={{ width: `${(job?.progress ?? 0) * 100}%` }} /></div>
          <span className="dim small">Done once and kept. You can keep editing; it pauses while you play.</span>
        </div>
      ))}
    </Section>
  );
}

export function CutoutTab({ clip }: { clip: Clip }) {
  const ch = clip.chroma ?? DEFAULT_CHROMA;
  const set = (patch: Partial<Chroma>) => updateClip(clip.id, { chroma: { ...ch, ...patch } }, `chroma:${clip.id}`);
  const drop = useEyedropper(clip, (color) => {
    const c = editor.get().project.clips.find((x) => x.id === clip.id);
    updateClip(clip.id, { chroma: { ...(c?.chroma ?? ch), color, on: true } });
  });
  return (
    <>
      <Section id="cutout-chroma" title="Chroma key" right={<Switch checked={ch.on} onChange={(on) => set({ on })} label="Chroma key" />}>
        <p className="hint inline">Makes one color see-through, like a green screen.</p>
        <div className="key-color">
          <span className="key-swatch" style={{ background: ch.color }} />
          <span className="grow"><b className="num">{ch.color.toUpperCase()}</b><span className="dim small">Color to remove</span></span>
          <button className={'btn sm eyedropper-btn' + (drop.active ? ' primary' : '')} onClick={() => (drop.active ? drop.cancel() : drop.start())} title="Click a spot in the player to pick its color">
            <Pipette size={13} /> {drop.active ? 'Click the player…' : 'Pick from player'}
          </button>
        </div>
        <ColorField label="Or choose" value={ch.color} onChange={(color) => set({ color, on: true })} />
        <Slider label="Strength" value={ch.strength} min={0} max={100} defaultValue={DEFAULT_CHROMA.strength} onChange={(strength) => set({ strength })} format={(v) => `${Math.round(v)}`} />
        <Slider label="Edge softness" value={ch.shadow} min={0} max={100} defaultValue={DEFAULT_CHROMA.shadow} onChange={(shadow) => set({ shadow })} format={(v) => `${Math.round(v)}`} />
      </Section>
      <Section id="cutout-removebg" title="Remove background" right={<Switch checked={clip.removeBg} onChange={(removeBg) => updateClip(clip.id, { removeBg })} label="Remove background" />}>
        <div className="row ai-note">
          <UserRound size={18} />
          <p className="hint">Finds the people in the shot and hides everything behind them. Runs with on-device AI, so your video never leaves {thisComputer}. Works best on people.</p>
        </div>
        <MatteFile clip={clip} />
      </Section>
      <ObjectCutoutSection clip={clip} />
      <CutoutFinish clip={clip} />
      {drop.hover && (
        <div className="eyedropper-loupe" style={{ left: drop.hover.x + 14, top: drop.hover.y + 14 }}>
          <i style={{ background: drop.hover.color }} />
          <span className="num">{drop.hover.color.toUpperCase()}</span>
        </div>
      )}
    </>
  );
}
