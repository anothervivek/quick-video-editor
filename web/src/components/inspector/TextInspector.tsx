import { updateText } from '../../lib/actions';
import { Clip, TextStyle } from '../../lib/project';
import { FONTS } from '../../lib/layout';
import { Slider, Section, Segmented, ColorField } from '../Controls';

/** Text settings for a selected text clip. */
export function TextInspector({ clip }: { clip: Clip }) {
  const t = clip.text!;
  const set = (patch: Partial<TextStyle>) => updateText(clip.id, patch);
  return (
    <Section title="Text">
      <textarea id="text-content" className="text-area" value={t.content} rows={Math.min(6, Math.max(2, t.content.split('\n').length))} onChange={(e) => set({ content: e.target.value })} />
      <div className="row">
        <select className="select" value={t.font} onChange={(e) => set({ font: e.target.value })}>
          {FONTS.map((f) => <option key={f.value} value={f.value} style={{ fontFamily: f.value }}>{f.label}</option>)}
          {!FONTS.some((f) => f.value === t.font) && <option value={t.font}>Custom</option>}
        </select>
        <button className={'icon-btn' + (t.bold ? ' on' : '')} onClick={() => set({ bold: !t.bold })} title="Bold"><b>B</b></button>
        <button className={'icon-btn' + (t.italic ? ' on' : '')} onClick={() => set({ italic: !t.italic })} title="Italic"><i style={{ fontFamily: 'Georgia, serif' }}>I</i></button>
      </div>
      <Segmented value={t.align} onChange={(align) => set({ align })} options={[{ value: 'left', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'right', label: 'Right' }]} />
      <Slider label="Size" value={t.size} min={8} max={400} defaultValue={72} onChange={(v) => set({ size: v })} format={(v) => `${Math.round(v)} px`} />
      <Slider label="Letter spacing" value={t.spacing} min={-10} max={60} defaultValue={0} onChange={(v) => set({ spacing: v })} format={(v) => `${Math.round(v)}%`} />
      <ColorField label="Color" value={t.color} onChange={(color) => set({ color })} />
      <Slider label="Outline" value={t.stroke} min={0} max={20} step={0.5} defaultValue={0} onChange={(v) => set({ stroke: v })} format={(v) => `${v.toFixed(1)} px`} />
      {t.stroke > 0 && <ColorField label="Outline color" value={t.strokeColor} onChange={(strokeColor) => set({ strokeColor })} />}
      <label className="check"><input type="checkbox" checked={t.shadow} onChange={(e) => set({ shadow: e.target.checked })} /><span>Drop shadow</span></label>
      <label className="check"><input type="checkbox" checked={t.background} onChange={(e) => set({ background: e.target.checked })} /><span>Background box</span></label>
      {t.background && (
        <>
          <ColorField label="Box color" value={t.bgColor} onChange={(bgColor) => set({ bgColor })} />
          <Slider label="Box opacity" value={t.bgOpacity} min={0} max={100} defaultValue={60} onChange={(v) => set({ bgOpacity: v })} format={(v) => `${Math.round(v)}%`} />
        </>
      )}
    </Section>
  );
}

