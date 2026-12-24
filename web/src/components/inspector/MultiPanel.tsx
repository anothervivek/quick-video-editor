import { FlipHorizontal2, FlipVertical2 } from 'lucide-react';
import { editor, setProject, useEditor } from '../../lib/editor';
import { BlendMode, Clip, ClipAudio, DEFAULT_CLIP_AUDIO } from '../../lib/project';
import { Section, Slider, Switch } from '../Controls';
import { BlendPicker } from './BasicTab';
import { localTime, setValuesPatch, valueAt } from './keyframes';
import { LayoutSection } from './LayoutPanel';
import { updateText } from '../../lib/actions';

/** Apply a change to every selected clip that `accepts` it, as one undo step. */
function applyAll(ids: string[], fn: (c: Clip) => Partial<Clip> | null, key: string) {
  setProject((p) => ({ ...p, clips: p.clips.map((c) => { if (!ids.includes(c.id)) return c; const patch = fn(c); return patch ? { ...c, ...patch } : c; }) }), key);
}

/** Set a (keyframe-aware) number on every selected clip at the playhead. */
function setNum(ids: string[], path: string, v: number, ok: (c: Clip) => boolean) {
  const s = editor.get();
  const fps = s.project.canvas.fps || 30;
  applyAll(ids, (c) => (ok(c) ? setValuesPatch(c, { [path]: v }, localTime(c, s.time), fps) : null), `multi:${path}`);
}

const isVisual = (c: Clip) => c.kind !== 'audio' && c.kind !== 'effect';
const hasSound = (c: Clip) => c.kind === 'audio' || c.kind === 'video';

/** Settings shared by every selected clip. */
export function MultiPanel({ clips }: { clips: Clip[] }) {
  const time = useEditor((s) => (clips.some((c) => Object.keys(c.kf ?? {}).length) ? s.time : 0));
  // The selection can briefly point at clips that are gone (a whole project replaced).
  if (!clips.length) return null;
  const ids = clips.map((c) => c.id);
  const visual = clips.filter(isVisual);
  const sound = clips.filter(hasSound);
  const v0 = visual[0], s0 = sound[0];
  const at = (c: Clip, p: string) => valueAt(c, p, localTime(c, time));
  const mixed = (list: Clip[], p: string) => list.some((c) => Math.abs(at(c, p) - at(list[0], p)) > 1e-6);
  const audio = (c: Clip) => c.audio ?? DEFAULT_CLIP_AUDIO;
  const setAudio = (patch: Partial<ClipAudio>) => applyAll(ids, (c) => (hasSound(c) ? { audio: { ...audio(c), ...patch } } : null), 'multi:audio');
  const label = (l: string, list: Clip[], p: string) => (mixed(list, p) ? `${l} · mixed` : l);

  return (
    <>
      <div className="layer-title">
        <b>{clips.length} clips selected</b>
        <span className="dim small">Changes here apply to all of them. Select a single clip for every setting.</span>
      </div>
      {visual.filter((c) => c.kind === 'video' || c.kind === 'image').length >= 2 && <LayoutSection />}
      {clips.some((c) => c.kind === 'text') && <GroupTexts clips={clips} />}
      {v0 && (
        <Section id="multi-basic" title={`Picture · ${visual.length} clip${visual.length > 1 ? 's' : ''}`}>
          <Slider label={label('Scale', visual, 'scale')} value={at(v0, 'scale')} min={5} max={400} defaultValue={100} onChange={(v) => setNum(ids, 'scale', v, isVisual)} format={(v) => `${Math.round(v)}%`} />
          <Slider label={label('Rotation', visual, 'rotation')} value={at(v0, 'rotation')} min={-180} max={180} defaultValue={0} onChange={(v) => setNum(ids, 'rotation', v, isVisual)} format={(v) => `${Math.round(v)}°`} />
          <Slider label={label('Opacity', visual, 'opacity')} value={at(v0, 'opacity')} min={0} max={100} defaultValue={100} onChange={(v) => setNum(ids, 'opacity', v, isVisual)} format={(v) => `${Math.round(v)}%`} />
          <BlendPicker value={v0.blend} onChange={(blend: BlendMode) => applyAll(ids, (c) => (isVisual(c) ? { blend } : null), 'multi:blend')} />
          <div className="tool-row two">
            <button className="tool-btn" onClick={() => applyAll(ids, (c) => (isVisual(c) ? { flipH: !v0.flipH } : null), 'multi:flip')}><FlipHorizontal2 size={15} /><span>Flip H</span></button>
            <button className="tool-btn" onClick={() => applyAll(ids, (c) => (isVisual(c) ? { flipV: !v0.flipV } : null), 'multi:flip')}><FlipVertical2 size={15} /><span>Flip V</span></button>
          </div>
        </Section>
      )}
      <Section id="multi-fade" title="Fade">
        <Slider label="Fade in" value={clips[0].fadeIn} min={0} max={5} step={0.05} defaultValue={0} onChange={(fadeIn) => applyAll(ids, () => ({ fadeIn }), 'multi:fade')} format={(v) => `${v.toFixed(2)} s`} />
        <Slider label="Fade out" value={clips[0].fadeOut} min={0} max={5} step={0.05} defaultValue={0} onChange={(fadeOut) => applyAll(ids, () => ({ fadeOut }), 'multi:fade')} format={(v) => `${v.toFixed(2)} s`} />
      </Section>
      {s0 && (
        <Section id="multi-audio" title={`Sound · ${sound.length} clip${sound.length > 1 ? 's' : ''}`}>
          <Slider label={label('Volume', sound, 'volume')} value={at(s0, 'volume')} min={0} max={200} defaultValue={100} onChange={(v) => setNum(ids, 'volume', v, hasSound)} format={(v) => `${Math.round(v)}%`} />
          <label className="switch-row">
            <span>Reduce noise</span>
            <Switch checked={audio(s0).denoise} onChange={(denoise) => setAudio({ denoise })} label="Reduce noise" />
          </label>
          <label className="switch-row">
            <span>Even out loudness</span>
            <Switch checked={audio(s0).normalize} onChange={(normalize) => setAudio({ normalize })} label="Even out loudness" />
          </label>
        </Section>
      )}
    </>
  );
}

/** Every text of the selection (a template, say) in one place, top to bottom. */
function GroupTexts({ clips }: { clips: Clip[] }) {
  const texts = clips.filter((c) => c.kind === 'text' && c.text).sort((a, b) => a.y - b.y || a.x - b.x);
  return (
    <Section id="multi-words" title={`Words · ${texts.length} text${texts.length > 1 ? 's' : ''}`}>
      {texts.map((c) => (
        <textarea
          key={c.id}
          className="group-text"
          rows={Math.min(4, Math.max(1, c.text!.content.split('\n').length))}
          value={c.text!.content}
          onChange={(e) => updateText(c.id, { content: e.target.value })}
          spellCheck={false}
        />
      ))}
    </Section>
  );
}
