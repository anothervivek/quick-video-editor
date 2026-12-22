import { useEffect, useRef, useState } from 'react';
import { Ban } from 'lucide-react';
import { editor } from '../../lib/editor';
import { updateClip, seek } from '../../lib/actions';
import * as engine from '../../lib/engine';
import { AnimKind, AnimationDef, NO_OFFSET, animationsFor } from '../../lib/animations';
import { Clip, ClipAnim, clipDur } from '../../lib/project';
import { Section, Slider } from '../Controls';

const KIND_TABS: { value: AnimKind; label: string; hint: string }[] = [
  { value: 'in', label: 'In', hint: 'How the clip arrives' },
  { value: 'out', label: 'Out', hint: 'How the clip leaves' },
  { value: 'loop', label: 'Loop', hint: 'Repeats for the whole clip' },
];
const DEFAULT_DUR = 0.5;
const SUB_KEY = 'qve.anim.kind';

/** Play a span of the timeline once, to preview an animation in the player. */
let previewTimer = 0;
export function previewSpan(t0: number, t1: number) {
  clearTimeout(previewTimer);
  engine.pause();
  seek(t0);
  engine.play();
  previewTimer = window.setTimeout(() => { if (editor.get().playing) engine.pause(); seek(t1); }, Math.max(0.2, t1 - t0) * 1000 + 120);
}

export function AnimationTab({ clip }: { clip: Clip }) {
  const [kind, setKindState] = useState<AnimKind>(() => (localStorage.getItem(SUB_KEY) as AnimKind) || 'in');
  const setKind = (k: AnimKind) => { setKindState(k); localStorage.setItem(SUB_KEY, k); };
  const anim = clip.anim ?? {};
  const dur = clipDur(clip);
  const defs = animationsFor(kind, clip.kind === 'text');
  const current = kind === 'loop' ? anim.loop?.id : anim[kind]?.id;
  const set = (a: ClipAnim) => updateClip(clip.id, { anim: a });

  const pick = (id: string | null) => {
    if (!id) {
      const a = { ...anim };
      delete a[kind];
      return set(a);
    }
    if (kind === 'loop') return set({ ...anim, loop: { id, speed: anim.loop?.speed ?? 1 } });
    const other = kind === 'in' ? anim.out?.dur ?? 0 : anim.in?.dur ?? 0;
    const d = Math.max(0.1, Math.min(anim[kind]?.dur ?? DEFAULT_DUR, dur - other, dur));
    set({ ...anim, [kind]: { id, dur: d } });
    // Show it in the player.
    if (kind === 'in') previewSpan(clip.start, clip.start + d);
    else previewSpan(Math.max(clip.start, clip.start + dur - d - 0.15), clip.start + dur - 0.02);
  };

  const room = (k: 'in' | 'out') => Math.max(0.1, Math.min(5, dur - (k === 'in' ? anim.out?.dur ?? 0 : anim.in?.dur ?? 0)));

  return (
    <>
      <div className="anim-kinds">
        {KIND_TABS.map((k) => {
          const isSet = k.value === 'loop' ? !!anim.loop : !!anim[k.value];
          return (
            <button key={k.value} className={kind === k.value ? 'on' : ''} onClick={() => setKind(k.value)} title={k.hint}>
              {k.label}{isSet && <i className="tab-dot" />}
            </button>
          );
        })}
      </div>
      <div className="anim-grid">
        <button className={'anim-card' + (!current ? ' on' : '')} onClick={() => pick(null)}>
          <span className="anim-stage"><Ban size={16} className="dim" /></span>
          <span>None</span>
        </button>
        {defs.map((d) => <AnimCard key={d.id} def={d} kind={kind} on={current === d.id} onPick={() => pick(d.id)} />)}
      </div>
      {kind !== 'loop' && anim[kind] && (
        <Slider
          label={kind === 'in' ? 'In duration' : 'Out duration'}
          value={anim[kind]!.dur}
          min={0.1}
          max={room(kind)}
          step={0.05}
          defaultValue={DEFAULT_DUR}
          onChange={(v) => set({ ...anim, [kind]: { ...anim[kind]!, dur: v } })}
          format={(v) => `${v.toFixed(2)} s`}
        />
      )}
      {kind === 'loop' && anim.loop && (
        <Slider label="Loop speed" value={anim.loop.speed} min={0.1} max={4} step={0.05} defaultValue={1} onChange={(v) => set({ ...anim, loop: { ...anim.loop!, speed: v } })} format={(v) => `${v.toFixed(2)} / s`} />
      )}
      <FadeSection clip={clip} />
    </>
  );
}

/** Fade in / out (picture and sound). */
export function FadeSection({ clip, sound }: { clip: Clip; sound?: boolean }) {
  const dur = clipDur(clip);
  const visual = clip.kind !== 'audio';
  return (
    <Section id={sound ? 'clip-fade-audio' : 'clip-fade'} title="Fade" dirty={clip.fadeIn > 0 || clip.fadeOut > 0} onReset={() => updateClip(clip.id, { fadeIn: 0, fadeOut: 0 })}>
      <Slider label="Fade in" value={clip.fadeIn} min={0} max={Math.max(0.05, Math.min(5, dur))} step={0.05} defaultValue={0} onChange={(v) => updateClip(clip.id, { fadeIn: v })} format={(v) => `${v.toFixed(2)} s`} />
      <Slider label="Fade out" value={clip.fadeOut} min={0} max={Math.max(0.05, Math.min(5, dur))} step={0.05} defaultValue={0} onChange={(v) => updateClip(clip.id, { fadeOut: v })} format={(v) => `${v.toFixed(2)} s`} />
      <p className="hint inline">{visual ? (clip.kind === 'video' ? 'Fades the picture and its sound together.' : 'Fades the picture to whatever is below it.') : 'Fades the sound.'}</p>
    </Section>
  );
}

// ---------------------------------------------------------------- cards with a live preview

const STAGE_W = 84, STAGE_H = 44;

function keyframesFor(def: AnimationDef, kind: AnimKind): Keyframe[] {
  const N = 24;
  const frames: Keyframe[] = [];
  const motion = kind === 'loop' ? 1 : 0.62; // in/out: animate, then hold
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    const p = kind === 'in' ? u : kind === 'out' ? 1 - u : u;
    const o = { ...NO_OFFSET, ...def.at(p, kind) };
    const clip = o.wipe !== null ? `inset(0 ${(1 - o.wipe) * 100}% 0 0)` : o.reveal < 1 ? `inset(0 ${(1 - o.reveal) * 100}% 0 0)` : 'inset(0 0 0 0)';
    frames.push({
      offset: u * motion,
      transform: `translate(${o.dx * STAGE_W * 1.4}px, ${o.dy * STAGE_H * 1.4}px) scale(${o.scale}) rotate(${o.rot}deg)`,
      opacity: Math.max(0, Math.min(1, o.opacity)),
      filter: `blur(${(o.blur / 40) * 3}px)`,
      clipPath: clip,
    });
  }
  if (motion < 1) frames.push({ ...frames[frames.length - 1], offset: 1 });
  return frames;
}

function AnimCard({ def, kind, on, onPick }: { def: AnimationDef; kind: AnimKind; on: boolean; onPick: () => void }) {
  const box = useRef<HTMLElement>(null);
  const run = useRef<Animation | null>(null);
  const start = () => {
    run.current?.cancel();
    run.current = box.current?.animate(keyframesFor(def, kind), { duration: kind === 'loop' ? 1400 : 1300, iterations: Infinity, easing: 'linear' }) ?? null;
  };
  const stop = () => { run.current?.cancel(); run.current = null; };
  useEffect(() => stop, []);
  return (
    <button className={'anim-card' + (on ? ' on' : '')} onClick={onPick} onMouseEnter={start} onMouseLeave={stop} title={def.name}>
      <span className="anim-stage">
        <i ref={box} className={'anim-sq' + (def.textOnly ? ' text' : '')}>{def.textOnly ? 'Abc' : null}</i>
      </span>
      <span>{def.name}</span>
    </button>
  );
}
