import { RotateCcw } from 'lucide-react';
import { useProjectMedia } from '../../lib/editor';
import { updateClip } from '../../lib/actions';
import { Clip, DEFAULT_MODEL, ModelLook } from '../../lib/project';
import { ALT_KEY } from '../../lib/keymap';
import { Section, Segmented } from '../Controls';
import { KfSlider, KeyframeStrip } from './keyframes';

const VIEW: (keyof ModelLook)[] = ['yaw', 'pitch', 'roll', 'dist', 'fov'];
const BREAK: (keyof ModelLook)[] = ['break', 'spin', 'seed'];
export const MODEL_PATHS = ['yaw', 'pitch', 'roll', 'dist', 'fov', 'break', 'spin', 'light'].map((k) => 'model.' + k);

const MATERIALS: { value: ModelLook['material']; label: string }[] = [
  { value: 'original', label: 'Original' }, { value: 'chrome', label: 'Chrome' }, { value: 'xray', label: 'X-ray' }, { value: 'clay', label: 'Clay' }, { value: 'wire', label: 'Wire' },
];
const deg = (v: number) => `${Math.round(v)}°`;

/** A 3D clip: how it's turned, what it's made of, and how it breaks apart. */
export function ModelTab({ clip }: { clip: Clip }) {
  const m = { ...DEFAULT_MODEL, ...clip.model };
  const photos = useProjectMedia().filter((x) => x.kind === 'image' && !x.error);
  const set = (patch: Partial<ModelLook>) => updateClip(clip.id, { model: { ...m, ...patch } });
  const dirty = (keys: (keyof ModelLook)[]) => keys.some((k) => m[k] !== DEFAULT_MODEL[k] || clip.kf?.['model.' + k]?.length);
  const reset = (keys: (keyof ModelLook)[]) => {
    const kf = { ...clip.kf };
    for (const k of keys) delete kf['model.' + k];
    updateClip(clip.id, { kf, model: { ...m, ...Object.fromEntries(keys.map((k) => [k, DEFAULT_MODEL[k]])) } });
  };
  const slider = (k: keyof ModelLook, label: string, min: number, max: number, step: number, format: (v: number) => string) =>
    <KfSlider clip={clip} path={'model.' + k} label={label} min={min} max={max} step={step} defaultValue={DEFAULT_MODEL[k] as number} format={format} />;
  return (
    <>
      <KeyframeStrip clip={clip} paths={MODEL_PATHS} />
      <Section id="clip-model-view" title="View" dirty={dirty(VIEW)} onReset={() => reset(VIEW)}>
        {slider('yaw', 'Turn', -360, 360, 1, deg)}
        {slider('pitch', 'Tilt', -180, 180, 1, deg)}
        {slider('roll', 'Roll', -180, 180, 1, deg)}
        {slider('dist', 'Distance', 1.2, 12, 0.05, (v) => v.toFixed(2))}
        {slider('fov', 'Lens', 10, 100, 1, deg)}
        <button className="btn ghost sm" onClick={() => reset(VIEW)} title="Back to the front view, without keyframes"><RotateCcw size={13} /> Reset view</button>
        <p className="hint inline">Drag the model in the player to turn it. Hold {ALT_KEY} to move it.</p>
      </Section>
      <Section id="clip-model-material" title="Material" dirty={dirty(['material', 'light']) || !!m.env} onReset={() => { const kf = { ...clip.kf }; delete kf['model.light']; const { env: _e, ...rest } = m; updateClip(clip.id, { kf, model: { ...rest, material: 'original', light: 100 } }); }}>
        <Segmented value={m.material} options={MATERIALS} onChange={(material) => set({ material })} label="Material" />
        {m.material === 'chrome' && (
          <div className="field-row">
            <span>Reflects</span>
            <select className="select" value={m.env?.media ?? (m.env ? '*' : '')} onChange={(e) => { const v = e.target.value; const { env: _e, ...rest } = m; updateClip(clip.id, { model: v ? { ...rest, env: { media: v } } : rest }); }} title="The picture seen in the metal">
              <option value="">Studio lights</option>
              {m.env && !photos.some((x) => x.name === m.env?.media) && <option value={m.env.media ?? '*'} disabled>{m.env.media ?? 'A clip'}</option>}
              {photos.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
            </select>
          </div>
        )}
        {slider('light', 'Light', 0, 200, 1, (v) => `${Math.round(v)}%`)}
      </Section>
      <Section id="clip-model-break" title="Break apart" dirty={dirty(BREAK)} onReset={() => reset(BREAK)}>
        {slider('break', 'Break', 0, 1, 0.005, (v) => `${Math.round(v * 100)}%`)}
        {slider('spin', 'Spin', -3, 3, 0.05, (v) => v.toFixed(2))}
        {slider('seed', 'Pieces', 1, 50, 1, (v) => `#${Math.round(v)}`)}
      </Section>
    </>
  );
}
