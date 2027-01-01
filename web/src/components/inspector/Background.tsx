import { useProjectMedia, useEditor, setProject } from '../../lib/editor';
import { api } from '../../lib/api';
import { Canvas } from '../../lib/project';
import { ColorField, Section, Segmented, Slider, Switch } from '../Controls';
import { ImageOff } from 'lucide-react';

const MODES: { value: Canvas['bgMode']; label: string }[] = [
  { value: 'color', label: 'Color' },
  { value: 'blur', label: 'Blur' },
  { value: 'image', label: 'Image' },
  { value: 'transparent', label: 'None' },
];

/** What fills the canvas where no layer covers it (for the whole project). */
export function BackgroundControls() {
  const canvas = useEditor((s) => s.project.canvas);
  const media = useProjectMedia();
  const photos = media.filter((m) => m.kind === 'image' && !m.error);
  const set = (patch: Partial<Canvas>) => setProject((p) => ({ ...p, canvas: { ...p.canvas, ...patch } }), 'canvas-bg');
  const mode = canvas.bgMode ?? 'color';
  return (
    <>
      <Segmented value={mode} onChange={(bgMode) => set({ bgMode })} options={MODES} />
      {mode === 'color' && <ColorField label="Shows wherever no layer covers the canvas" value={canvas.background} onChange={(background) => set({ background })} />}
      {mode === 'blur' && (
        <>
          <Slider label="Blur" value={canvas.bgBlur} min={0} max={100} defaultValue={50} onChange={(bgBlur) => set({ bgBlur })} format={(v) => `${Math.round(v)}`} />
          <p className="hint">A blurred, enlarged copy of the video under the playhead fills the empty space. Great for vertical clips on a wide canvas.</p>
        </>
      )}
      {mode === 'transparent' && (
        <p className="hint">Transparent: nothing fills the empty space (shown as a checkerboard). Export as ProRes 4444, WebM or a PNG sequence to keep it, for overlays, lower thirds and titles. Other formats put it on black.</p>
      )}
      {mode === 'image' && (
        photos.length ? (
          <div className="bg-images">
            {photos.map((m) => (
              <button key={m.name} className={'bg-image' + (canvas.bgImage === m.name ? ' on' : '')} onClick={() => set({ bgImage: m.name })} title={m.name}>
                <img src={api.thumbUrl(m.name)} alt="" loading="lazy" draggable={false} />
              </button>
            ))}
          </div>
        ) : (
          <p className="hint row"><ImageOff size={14} /> Import a photo to use it as the background.</p>
        )
      )}
      <div className="row space" title="Colors brighter than white are kept while layers and effects are put together, and cut only in the finished picture. For glows and light effects.">
        <span>Keep bright light</span>
        <Switch label="Keep bright light" checked={!!canvas.hdr} onChange={(hdr) => set({ hdr })} />
      </div>
    </>
  );
}

export function BackgroundSection({ id = 'canvas-bg', defaultOpen = true }: { id?: string; defaultOpen?: boolean }) {
  const mode = useEditor((s) => s.project.canvas.bgMode);
  return (
    <Section id={id} defaultOpen={defaultOpen} title="Canvas background" right={<span className="dim small">Whole edit · {mode === 'blur' ? 'Blur' : mode === 'image' ? 'Image' : mode === 'transparent' ? 'Transparent' : 'Color'}</span>}>
      <BackgroundControls />
    </Section>
  );
}
