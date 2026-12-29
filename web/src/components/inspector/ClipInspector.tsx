import { ReactNode, useLayoutEffect, useState } from 'react';
import { Aperture, AudioLines, Box, Gauge, Move, Orbit, Scissors, Shapes, SlidersHorizontal, Sparkles, Type } from 'lucide-react';
import { createStore, useStore } from '../../lib/store';
import { useEditor } from '../../lib/editor';
import { Clip, DEFAULT_ADJUST, DEFAULT_MODEL, clipDur, clipEnd, isFilter } from '../../lib/project';
import { effectName } from '../../lib/timeline-actions';
import { fmtTime } from '../Controls';
import { tabKeys } from '../focus';
import { TextInspector } from './TextInspector';
import { BasicTab } from './BasicTab';
import { SpeedTab } from './SpeedTab';
import { AnimationTab } from './AnimationTab';
import { AdjustTab } from './AdjustTab';
import { MaskTab } from './MaskTab';
import { CutoutTab } from './CutoutTab';
import { EffectsTab, EffectClipPanel, GeneratorPanel } from './EffectsTab';
import { AudioTab } from './AudioTab';
import { ModelTab } from './ModelTab';
import { ShapePanel } from './ShapePanel';
import { audioChanged } from '../../lib/audio/fx';
import { compoundName } from '../../lib/compound';
import './inspector.css';

export type SubTab = 'shader' | 'model' | 'text' | 'basic' | 'speed' | 'animation' | 'adjust' | 'mask' | 'cutout' | 'effects' | 'audio';

const SUBTABS: Record<SubTab, { label: string; icon: ReactNode }> = {
  shader: { label: 'Shader', icon: <Aperture size={15} /> },
  model: { label: '3D', icon: <Box size={15} /> },
  text: { label: 'Text', icon: <Type size={15} /> },
  basic: { label: 'Basic', icon: <Move size={15} /> },
  speed: { label: 'Speed', icon: <Gauge size={15} /> },
  animation: { label: 'Animate', icon: <Orbit size={15} /> },
  adjust: { label: 'Adjust', icon: <SlidersHorizontal size={15} /> },
  mask: { label: 'Mask', icon: <Shapes size={15} /> },
  cutout: { label: 'Cutout', icon: <Scissors size={15} /> },
  effects: { label: 'Effects', icon: <Sparkles size={15} /> },
  audio: { label: 'Audio', icon: <AudioLines size={15} /> },
};

/** Which sub-tabs a clip gets. */
export function subTabsFor(c: Clip, hasAudio: boolean): SubTab[] {
  switch (c.kind) {
    case 'video': return ['basic', 'speed', 'animation', 'adjust', 'mask', 'cutout', 'effects', ...(hasAudio ? ['audio' as const] : [])];
    case 'image': return ['basic', 'animation', 'adjust', 'mask', 'cutout', 'effects'];
    case 'sticker': return ['basic', 'animation', 'effects'];
    case 'text': return ['text', 'basic', 'animation', 'effects'];
    case 'audio': return ['audio', 'speed'];
    case 'compound': return ['basic', 'animation', 'adjust', 'mask', 'effects'];
    case 'shader': return ['shader', 'basic', 'animation', 'adjust', 'mask', 'effects'];
    case 'model': return ['model', 'basic', 'animation', 'adjust', 'mask', 'effects'];
    default: return [];
  }
}

/** Does a sub-tab hold any change (shown as a dot)? */
function changed(c: Clip, t: SubTab): boolean {
  const kf = (pred: (p: string) => boolean) => Object.keys(c.kf ?? {}).some(pred);
  switch (t) {
    case 'shader': return Object.keys(c.kf ?? {}).some((p) => p.startsWith('effect.'));
    case 'model': return kf((p) => p.startsWith('model.')) || (Object.keys(c.model ?? {}) as (keyof typeof DEFAULT_MODEL)[]).some((k) => c.model![k] !== DEFAULT_MODEL[k]);
    case 'basic': return c.x !== 0.5 || c.y !== 0.5 || c.scale !== 100 || c.rotation !== 0 || c.opacity !== 100 || c.flipH || c.flipV || c.blend !== 'normal'
      || (c.crop && c.crop.l + c.crop.t + c.crop.r + c.crop.b > 0) || c.stabilize !== 'off' || kf((p) => !p.includes('.') && p !== 'volume' && p !== 'time');
    case 'speed': return c.speed !== 1 || !!c.curve || c.reverse || c.freeze || !!c.kf?.time?.length;
    case 'animation': return !!(c.anim?.in || c.anim?.out || c.anim?.loop) || c.fadeIn > 0 || c.fadeOut > 0;
    case 'adjust': return !!c.adjust && JSON.stringify(c.adjust) !== JSON.stringify(DEFAULT_ADJUST);
    case 'mask': return !!c.mask && c.mask.shape !== 'none';
    case 'cutout': return !!c.chroma?.on || c.removeBg || !!c.cutout?.on;
    case 'effects': return (c.effects?.length ?? 0) > 0;
    case 'audio': return audioChanged(c);
    default: return false;
  }
}

// Other parts of the app can open a sub-tab (e.g. "Open audio tools" in the timeline menu),
// often in the same step that selects the clip, before this panel is on screen.
const wanted = createStore<{ tab: SubTab | null }>({ tab: null });
window.addEventListener('qve:inspector-sub', (e) => wanted.set({ tab: (e as CustomEvent<SubTab>).detail }));

const SUB_KEY = 'qve.inspector.sub.';
const KIND_LABEL: Record<Clip['kind'], string> = { video: 'Video', image: 'Photo', text: 'Text', audio: 'Audio', sticker: 'Sticker', effect: 'Effect', compound: 'Compound clip', shader: 'Shader', model: '3D model' };

/** Everything about one selected clip, split into sub-tabs. */
export function ClipInspector({ clip }: { clip: Clip }) {
  const hasAudio = useEditor((s) => !!s.media.find((m) => m.name === clip.media)?.hasAudio);
  const project = useEditor((s) => s.project);
  const tabs = subTabsFor(clip, hasAudio);
  const [pick, setPick] = useState<SubTab | null>(() => localStorage.getItem(SUB_KEY + clip.kind) as SubTab | null);
  const sub: SubTab | undefined = pick && tabs.includes(pick) ? pick : tabs[0];
  const choose = (t: SubTab) => { setPick(t); localStorage.setItem(SUB_KEY + clip.kind, t); };
  const asked = useStore(wanted, (s) => s.tab);
  useLayoutEffect(() => { if (asked) { setPick(asked); wanted.set({ tab: null }); } }, [asked]);
  const dur = clipDur(clip);
  const title = clip.kind === 'text' ? clip.text?.content.split('\n')[0] || 'Text' : clip.kind === 'sticker' ? (clip.sticker?.startsWith('qs:') ? 'Shape' : 'Sticker') : clip.kind === 'effect' || clip.kind === 'shader' ? effectName(clip, project) : clip.kind === 'compound' ? compoundName(project, clip) : clip.media;

  return (
    <>
      <div className="layer-title">
        <b>{title}</b>
        <span className="dim small num">{isFilter(clip) ? 'Filter' : KIND_LABEL[clip.kind]} · {fmtTime(clip.start)} → {fmtTime(clipEnd(clip))} · {dur.toFixed(2)} s</span>
      </div>
      {tabs.length > 1 && (
        <nav className={'subtabs n' + Math.min(tabs.length, 5)} role="tablist" onKeyDown={tabKeys}>
          {tabs.map((t) => (
            <button key={t} role="tab" aria-selected={sub === t} tabIndex={sub === t ? 0 : -1} className={sub === t ? 'on' : ''} onClick={() => choose(t)} title={SUBTABS[t].label}>
              {SUBTABS[t].icon}
              <span>{SUBTABS[t].label}</span>
              {changed(clip, t) && <i className="subtab-dot" />}
            </button>
          ))}
        </nav>
      )}
      <div className="subtab-body" key={sub}>
        {clip.kind === 'effect' && <EffectClipPanel clip={clip} />}
        {sub === 'shader' && <GeneratorPanel clip={clip} />}
        {sub === 'model' && <ModelTab clip={clip} />}
        {sub === 'text' && clip.text && <TextInspector clip={clip} />}
        {sub === 'basic' && clip.sticker?.startsWith('qs:') && <ShapePanel clip={clip} />}
        {sub === 'basic' && <BasicTab clip={clip} />}
        {sub === 'speed' && <SpeedTab clip={clip} hasAudio={hasAudio} />}
        {sub === 'animation' && <AnimationTab clip={clip} />}
        {sub === 'adjust' && <AdjustTab clip={clip} />}
        {sub === 'mask' && <MaskTab clip={clip} />}
        {sub === 'cutout' && <CutoutTab clip={clip} />}
        {sub === 'effects' && <EffectsTab clip={clip} />}
        {sub === 'audio' && <AudioTab clip={clip} />}
      </div>
    </>
  );
}
