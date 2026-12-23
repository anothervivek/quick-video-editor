// Inspector controls for template shapes (sticker clips with a 'qs:' id):
// colors, size, corners and outline. Changing them rewrites the clip's shape id.

import { updateClip } from '../../lib/actions';
import { Clip } from '../../lib/project';
import { SHAPE_NAMES, ShapeSpec, parseShape, shapeId } from '../../lib/shapes';
import { ColorField, Section, Slider, Switch } from '../Controls';

export function ShapePanel({ clip }: { clip: Clip }) {
  const s = parseShape(clip.sticker);
  if (!s) return null;
  const set = (patch: Partial<ShapeSpec>) => {
    const next = { ...s, ...patch };
    if (!next.fill2) delete next.fill2;
    updateClip(clip.id, { sticker: shapeId(next) }, `shape:${clip.id}`);
  };
  const corners = s.k === 'rect' || s.k === 'frame';
  const outline = s.k === 'frame' || s.k === 'ring';
  return (
    <Section id="shape" title={`Shape · ${SHAPE_NAMES[s.k] ?? 'Shape'}`}>
      <ColorField label={s.fill2 ? 'Color 1' : 'Color'} value={toHex(s.fill)} onChange={(fill) => set({ fill })} />
      <label className="switch-row">
        <span>Gradient</span>
        <Switch checked={!!s.fill2} onChange={(on) => set({ fill2: on ? '#7c5cff' : undefined })} label="Gradient" />
      </label>
      {s.fill2 && (
        <>
          <ColorField label="Color 2" value={toHex(s.fill2)} onChange={(fill2) => set({ fill2 })} />
          <Slider label="Gradient angle" value={s.angle ?? 0} min={0} max={360} defaultValue={0} onChange={(angle) => set({ angle: Math.round(angle) })} format={(v) => `${Math.round(v)}°`} />
        </>
      )}
      <Slider label="Width" value={s.w} min={4} max={2400} defaultValue={s.w} onChange={(w) => set({ w: Math.max(2, Math.round(w)) })} format={(v) => `${Math.round(v)} px`} />
      <Slider label="Height" value={s.h} min={2} max={1600} defaultValue={s.h} onChange={(h) => set({ h: Math.max(2, Math.round(h)) })} format={(v) => `${Math.round(v)} px`} />
      {corners && <Slider label="Corners" value={s.r ?? 0} min={0} max={Math.round(Math.min(s.w, s.h) / 2)} defaultValue={0} onChange={(r) => set({ r: Math.round(r) })} format={(v) => `${Math.round(v)} px`} />}
      {s.k === 'slant' && <Slider label="Slant" value={s.skew ?? 0} min={-Math.round(s.w / 2)} max={Math.round(s.w / 2)} defaultValue={0} onChange={(skew) => set({ skew: Math.round(skew) })} format={(v) => `${Math.round(v)} px`} />}
      {outline && <Slider label="Line width" value={s.sw ?? 8} min={1} max={60} defaultValue={8} onChange={(sw) => set({ sw: Math.round(sw) })} format={(v) => `${Math.round(v)} px`} />}
      <Slider label="Fill opacity" value={Math.round((s.op ?? 1) * 100)} min={0} max={100} defaultValue={100} onChange={(v) => set({ op: Math.round(v) / 100 })} format={(v) => `${Math.round(v)}%`} />
    </Section>
  );
}

/** '#rgb' / '#rrggbbaa' -> '#rrggbb' for the color input. */
function toHex(c: string): string {
  const h = c.replace('#', '');
  if (h.length === 3) return '#' + h.split('').map((x) => x + x).join('');
  return '#' + h.slice(0, 6);
}
