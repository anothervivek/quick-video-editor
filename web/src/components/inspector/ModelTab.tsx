import { useEffect, useState } from 'react';
import { FileUp, RotateCcw } from 'lucide-react';
import { useProjectMedia } from '../../lib/editor';
import { updateClip } from '../../lib/actions';
import { toast } from '../../lib/editor';
import { Clip, DEFAULT_MODEL, MODEL_MORE, ModelLook, PartBox } from '../../lib/project';
import { modelNames, onModels } from '../../lib/model3d';
import { readPieces } from '../../lib/model/chunks';
import { ALT_KEY } from '../../lib/keymap';
import { ColorField, Section, Segmented, Slider } from '../Controls';
import { KfSlider, KeyframeStrip } from './keyframes';

const VIEW: (keyof ModelLook)[] = ['yaw', 'pitch', 'roll', 'dist', 'fov', 'shiftX', 'shiftY'];
const BREAK: (keyof ModelLook)[] = ['break', 'spin', 'seed'];
const GLOW: (keyof ModelLook)[] = ['cracks', 'crackWidth', 'crackColor', 'inner', 'innerColor', 'innerAt'];
const BEND: (keyof ModelLook)[] = ['bend', 'part', 'bendAt', 'bendAxis'];
const MATERIAL: (keyof ModelLook)[] = ['material', 'light', 'env', 'studio', 'envTurn', 'clayColor', 'key', 'keyColor', 'keyAt'];
const PLAIN: Partial<ModelLook> = DEFAULT_MODEL, MORE: Partial<ModelLook> = MODEL_MORE;
const SIDES: { from: keyof PartBox; to: keyof PartBox; label: [string, string] }[] = [
  { from: 'x0', to: 'x1', label: ['Left', 'Right'] }, { from: 'y0', to: 'y1', label: ['Bottom', 'Top'] }, { from: 'z0', to: 'z1', label: ['Back', 'Front'] },
];

const MATERIALS: { value: ModelLook['material']; label: string }[] = [
  { value: 'original', label: 'Original' }, { value: 'chrome', label: 'Chrome' }, { value: 'xray', label: 'X-ray' }, { value: 'clay', label: 'Clay' }, { value: 'wire', label: 'Wire' },
];
const deg = (v: number) => `${Math.round(v)}°`, two = (v: number) => v.toFixed(2), percent = (v: number) => `${Math.round(v * 100)}%`;

/** A 3D clip: how it's turned, what it's made of, and how it breaks apart. */
export function ModelTab({ clip }: { clip: Clip }) {
  const m = { ...DEFAULT_MODEL, ...clip.model }, file = clip.media ?? '';
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    const read = () => setNames(modelNames(file));
    read();
    return onModels(read);
  }, [file]);
  const photos = useProjectMedia().filter((x) => x.kind === 'image' && !x.error);
  const set = (patch: Partial<ModelLook>) => updateClip(clip.id, { model: { ...m, ...patch } });
  const keyed = (k: string) => Object.keys(clip.kf ?? {}).filter((p) => (p === 'model.' + k || p.startsWith(`model.${k}.`)) && clip.kf[p]?.length);
  const dirty = (keys: (keyof ModelLook)[]) => keys.some((k) => (m[k] !== undefined && JSON.stringify(m[k]) !== JSON.stringify(PLAIN[k] ?? MORE[k])) || keyed(k).length);
  const without = (keys: (keyof ModelLook)[]): ModelLook => ({ ...DEFAULT_MODEL, ...Object.fromEntries(Object.entries(m).filter(([k]) => !keys.includes(k as keyof ModelLook))) });
  const reset = (keys: (keyof ModelLook)[]) => {
    const kf = { ...clip.kf };
    for (const p of keys.flatMap(keyed)) delete kf[p];
    updateClip(clip.id, { kf, model: without(keys) });
  };
  const slider = (k: keyof ModelLook, label: string, min: number, max: number, step: number, format: (v: number) => string) =>
    <KfSlider clip={clip} path={'model.' + k} label={label} min={min} max={max} step={step} defaultValue={(PLAIN[k] ?? MORE[k]) as number} format={format} />;
  /** Three sliders for a place or a direction. */
  const place = (k: 'keyAt' | 'bendAt' | 'innerAt', labels: [string, string, string]) => (['x', 'y', 'z'] as const).map((x, i) =>
    <KfSlider key={k + x} clip={clip} path={`model.${k}.${x}`} label={labels[i]} min={-1} max={1} step={0.01} defaultValue={MODEL_MORE[k][x]} format={two} />);
  const box = m.part?.boxes?.[0] ?? {}, name = m.part?.names?.[0] ?? '', solid = m.material !== 'wire' && m.material !== 'xray', lamp = m.material === 'clay' || m.material === 'original';
  const setBox = (patch: PartBox) => set({ part: { ...m.part, boxes: [{ ...box, ...patch }, ...(m.part?.boxes?.slice(1) ?? [])] } });
  const axis = { ...MODEL_MORE.bendAxis, ...m.bendAxis }, axisOf = (['x', 'y', 'z'] as const).find((k) => axis[k] && !(['x', 'y', 'z'] as const).some((q) => q !== k && axis[q])) ?? '';
  const pickPieces = () => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = '.json,application/json';
    i.onchange = async () => {
      try { set({ pieces: readPieces(JSON.parse(await i.files![0].text())) }); } catch (e) { toast(e instanceof SyntaxError ? 'This file isn’t a list of pieces (.json)' : (e as Error).message); }
    };
    i.click();
  };
  return (
    <>
      <KeyframeStrip clip={clip} paths={Object.keys(clip.kf ?? {}).filter((p) => p.startsWith('model.'))} />
      <Section id="clip-model-view" title="View" dirty={dirty(VIEW)} onReset={() => reset(VIEW)}>
        {slider('yaw', 'Turn', -360, 360, 1, deg)}
        {slider('pitch', 'Tilt', -180, 180, 1, deg)}
        {slider('roll', 'Roll', -180, 180, 1, deg)}
        {slider('dist', 'Distance', 1.2, 12, 0.05, (v) => v.toFixed(2))}
        {slider('fov', 'Lens', 10, 100, 1, deg)}
        {slider('shiftX', 'Shift right', -1, 1, 0.005, percent)}
        {slider('shiftY', 'Shift down', -1, 1, 0.005, percent)}
        <button className="btn ghost sm" onClick={() => reset(VIEW)} title="Back to the front view, without keyframes"><RotateCcw size={13} /> Reset view</button>
        <p className="hint inline">Drag the model in the player to turn it. Hold {ALT_KEY} to move it.</p>
      </Section>
      <Section id="clip-model-material" title="Material" dirty={dirty(MATERIAL)} onReset={() => reset(MATERIAL)}>
        <Segmented value={m.material} options={MATERIALS} onChange={(material) => set({ material })} label="Material" />
        {m.material === 'chrome' && (
          <div className="field-row">
            <span>Reflects</span>
            <select className="select" value={m.env?.media ?? (m.env ? '*' : '')} onChange={(e) => { const v = e.target.value; updateClip(clip.id, { model: v ? { ...m, env: { media: v } } : without(['env']) }); }} title="The picture seen in the metal">
              <option value="">Studio lights</option>
              {m.env && !photos.some((x) => x.name === m.env?.media) && <option value={m.env.media ?? '*'} disabled>{m.env.media ?? 'A clip'}</option>}
              {photos.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
            </select>
          </div>
        )}
        {m.material !== 'wire' && (
          <div className="field-row">
            <span>Studio</span>
            <Segmented value={m.studio ?? 'soft'} options={[{ value: 'soft', label: 'Soft' }, { value: 'dark', label: 'Dark' }]} onChange={(studio) => set({ studio })} label="Studio" />
          </div>
        )}
        {slider('light', 'Light', 0, 1000, 1, (v) => `${Math.round(v)}%`)}
        {m.material === 'chrome' && slider('envTurn', 'Turn lights', -360, 360, 1, deg)}
        {m.material === 'clay' && <ColorField label="Clay" value={m.clayColor || '#ccbda3'} onChange={(clayColor) => set({ clayColor })} />}
        {lamp && slider('key', 'Color light', 0, 3, 0.01, percent)}
        {lamp && (m.key || keyed('key').length > 0) ? (
          <>
            <ColorField label="Its color" value={m.keyColor ?? MODEL_MORE.keyColor} onChange={(keyColor) => set({ keyColor })} />
            {place('keyAt', ['From right', 'From above', 'From front'])}
          </>
        ) : null}
      </Section>
      <Section id="clip-model-break" title="Break apart" dirty={dirty(BREAK)} onReset={() => reset(BREAK)}>
        {slider('break', 'Break', 0, 4, 0.005, percent)}
        {slider('spin', 'Spin', -3, 3, 0.05, (v) => v.toFixed(2))}
        {!m.pieces && slider('seed', 'Pieces', 1, 50, 1, (v) => `#${Math.round(v)}`)}
        {m.pieces
          ? <button className="btn ghost sm" onClick={() => updateClip(clip.id, { model: without(['pieces']) })} title="Cut by seed again"><RotateCcw size={13} /> Remove the list of {m.pieces.seeds.length} pieces</button>
          : <button className="btn ghost sm" onClick={pickPieces} title="A .json with “seeds”: a point [x, y, z] in the middle of every piece"><FileUp size={13} /> Pieces from a file…</button>}
      </Section>
      {solid && (
        <Section id="clip-model-glow" title="Cracks and inner light" dirty={dirty(GLOW)} onReset={() => reset(GLOW)} defaultOpen={dirty(GLOW)}>
          {slider('cracks', 'Cracks', 0, 1, 0.005, percent)}
          {slider('crackWidth', 'Crack width', 0, 5, 0.01, percent)}
          <ColorField label="Cracks" value={m.crackColor ?? MODEL_MORE.crackColor} onChange={(crackColor) => set({ crackColor })} />
          {slider('inner', 'Inner light', 0, 4, 0.01, percent)}
          <ColorField label="Inner light" value={m.innerColor ?? MODEL_MORE.innerColor} onChange={(innerColor) => set({ innerColor })} />
          {place('innerAt', ['Light right', 'Light up', 'Light front'])}
        </Section>
      )}
      <Section id="clip-model-bend" title="Bend a part" dirty={dirty(BEND)} onReset={() => reset(BEND)} defaultOpen={dirty(BEND)}>
        {slider('bend', 'Bend', -180, 180, 0.5, (v) => `${v.toFixed(1)}°`)}
        {names.length > 0 && (
          <div className="field-row">
            <span>Object</span>
            <select className="select" value={name} onChange={(e) => { const { names: _n, ...part } = m.part ?? {}; set({ part: e.target.value ? { ...part, names: [e.target.value] } : part }); }} title="An object of the file that bends">
              <option value="">None</option>
              {[...new Set([...names, ...(name ? [name] : [])])].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
        )}
        {m.part?.boxes?.length ? (
          <>
            {SIDES.map(({ from, to, label }) => [[from, label[0], -1], [to, label[1], 1]].map(([k, l, open]) =>
              <Slider key={k} label={`${l} edge`} min={-1} max={1} step={0.01} value={box[k as keyof PartBox] ?? (open as number)} defaultValue={open as number} format={two}
                onChange={(v) => setBox({ [k as keyof PartBox]: v })} />))}
            <button className="btn ghost sm" onClick={() => { const { boxes: _b, ...part } = m.part ?? {}; set({ part }); }}>Remove the box</button>
          </>
        ) : <button className="btn ghost sm" onClick={() => set({ part: { ...m.part, boxes: [{ y1: 0 }] } })} title="Everything inside the box bends">Pick with a box</button>}
        {place('bendAt', ['Hinge right', 'Hinge up', 'Hinge front'])}
        <div className="field-row">
          <span>Axis</span>
          <Segmented value={axisOf} options={[{ value: 'x', label: 'Across' }, { value: 'y', label: 'Up' }, { value: 'z', label: 'To you' }]} onChange={(k) => set({ bendAxis: { x: 0, y: 0, z: 0, [k as string]: 1 } })} label="Axis" />
        </div>
        {!m.part?.boxes?.length && !name && <p className="hint inline">Pick what bends first.</p>}
      </Section>
    </>
  );
}
