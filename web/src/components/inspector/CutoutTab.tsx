import { useEffect, useState } from 'react';
import { Pipette, UserRound } from 'lucide-react';
import { editor, updateProject, useProjectMedia } from '../../lib/editor';
import { updateClip } from '../../lib/actions';
import { Chroma, Clip, DEFAULT_CHROMA } from '../../lib/project';
import { Section, Slider, Switch, ColorField } from '../Controls';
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
      {drop.hover && (
        <div className="eyedropper-loupe" style={{ left: drop.hover.x + 14, top: drop.hover.y + 14 }}>
          <i style={{ background: drop.hover.color }} />
          <span className="num">{drop.hover.color.toUpperCase()}</span>
        </div>
      )}
    </>
  );
}
