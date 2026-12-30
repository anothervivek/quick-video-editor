// Keyframing for inspector controls, shared by every clip panel (and the text
// inspector). A property is addressed by its path on the clip ('x', 'opacity',
// 'mask.feather', ...), the same paths anim.ts resolves at render time.
//
// CapCut-style behavior: while a property has no keyframes a control edits the
// clip's base value. Once it has keyframes, the control shows the value at the
// playhead and editing it creates (or updates) a keyframe there.

import { useEditor, editor } from '../../lib/editor';
import { updateClip, seek } from '../../lib/actions';
import { getPath, setPath, withKeyframe, withoutKeyframe } from '../../lib/anim';
import { keyedValue } from '../../lib/audio/automation';
import { Clip, Ease, Keyframe, clipDur, transitionSpan } from '../../lib/project';

export { KeyframeButton, KfSlider, KeyframeStrip } from './KeyframeButton';

/** Half a frame: keyframes closer than this to the playhead count as "at the playhead". */
const near = (a: number, b: number, fps: number) => Math.abs(a - b) < 0.5 / fps;

/** A patch that sets a (possibly nested) numeric clip property. */
export function patchPath(c: Clip, path: string, v: number): Partial<Clip> {
  const head = path.split('.')[0] as keyof Clip;
  return { [head]: setPath(c, path, v)[head] } as Partial<Clip>;
}

/** Where keyframes of a property can start: with the clip, or for its transition as soon as that begins. */
const firstTime = (c: Clip, path?: string) => (path?.startsWith('transition.') ? -transitionSpan(c.transition).before : 0);

/** Clip-local playhead time, clamped into the clip (for a transition's settings: into its window too). */
export function localTime(c: Clip, time: number, path?: string) {
  return Math.max(firstTime(c, path), Math.min(clipDur(c), time - c.start));
}

/** Value of a property at clip-local time `local` (keyframes win over the base value). */
export function valueAt(c: Clip, path: string, local: number, base = 0): number {
  const keys = c.kf?.[path];
  if (keys?.length) return keyedValue(c, path, keys, local);
  return getPath(c, path) ?? base;
}

/**
 * The patch that sets `path` to `v` the way the inspector does: a keyframe at
 * `local` when the property is keyframed, otherwise the base value.
 */
export function setValuePatch(c: Clip, path: string, v: number, local: number, fps: number): Partial<Clip> {
  if (c.kf?.[path]?.length) return { kf: withKeyframe(c, path, local, v, fps) };
  return patchPath(c, path, v);
}

export interface Keyed {
  /** Value at the playhead (or the base value without keyframes). */
  value: number;
  /** The property has keyframes. */
  keyed: boolean;
  /** A keyframe sits at the playhead. */
  onKey: boolean;
  /** The playhead is over the clip. */
  inside: boolean;
  /** Clip-local playhead time (clamped into the clip). */
  local: number;
  /** Easing of the keyframe at the playhead (to the next one). */
  ease: Ease | null;
  /** Timeline time of the previous / next keyframe, if any. */
  prev: number | null;
  next: number | null;
  set(v: number): void;
  /** Add a keyframe at the playhead, or remove the one that's there. */
  toggle(): void;
  setEase(e: Ease): void;
  /** Remove every keyframe of this property, keeping the value at the playhead. */
  clear(): void;
}

/** Keyframe state and setters for one property of a clip, at the playhead. `base`: its value while the clip doesn't store one. */
export function useKeyframed(clip: Clip, path: string, base = 0): Keyed {
  const first = firstTime(clip, path);
  const keys: Keyframe[] = clip.kf?.[path] ?? [];
  // Without keyframes only "is the playhead on the clip" matters, so playback doesn't redraw every slider on every frame.
  const time = useEditor((s) => (keys.length ? s.time : s.time >= clip.start + first - 1e-6 && s.time <= clip.start + clipDur(clip) + 1e-6 ? clip.start : -1));
  const fps = useEditor((s) => s.project.canvas.fps) || 30;
  const local = localTime(clip, time, path);
  const inside = time >= clip.start + first - 1e-6 && time <= clip.start + clipDur(clip) + 1e-6;
  const value = valueAt(clip, path, local, base);
  const at = keys.find((k) => near(k.t, local, fps));
  const prevKey = [...keys].reverse().find((k) => k.t < local - 0.5 / fps);
  const nextKey = keys.find((k) => k.t > local + 0.5 / fps);
  const key = `kf:${clip.id}:${path}`;

  // Always act on the latest clip (several setters can run in one event).
  const latest = () => editor.get().project.clips.find((c) => c.id === clip.id) ?? clip;

  return {
    value,
    keyed: keys.length > 0,
    onKey: !!at,
    inside,
    local,
    ease: at?.ease ?? null,
    prev: prevKey ? clip.start + prevKey.t : null,
    next: nextKey ? clip.start + nextKey.t : null,
    set(v) {
      const c = latest();
      updateClip(c.id, setValuePatch(c, path, v, localTime(c, editor.get().time, path), fps), key);
    },
    toggle() {
      const c = latest();
      const l = localTime(c, editor.get().time, path);
      const ks = c.kf?.[path] ?? [];
      if (ks.some((k) => near(k.t, l, fps))) {
        const v = valueAt(c, path, l, base);
        const kf = withoutKeyframe(c, path, l, fps);
        // The last keyframe gone: keep the value it had as the base value.
        updateClip(c.id, kf[path]?.length ? { kf } : { kf, ...patchPath(c, path, v) });
      } else {
        updateClip(c.id, { kf: withKeyframe(c, path, l, valueAt(c, path, l, base), fps) });
      }
    },
    setEase(e) {
      const c = latest();
      const l = localTime(c, editor.get().time, path);
      const ks = (c.kf?.[path] ?? []).map((k) => { if (!near(k.t, l, fps)) return k; const { bez: _b, ...rest } = k; return { ...rest, ease: e }; });
      updateClip(c.id, { kf: { ...c.kf, [path]: ks } });
    },
    clear() {
      const c = latest();
      const v = valueAt(c, path, localTime(c, editor.get().time, path), base);
      const kf = { ...c.kf };
      delete kf[path];
      updateClip(c.id, { kf, ...patchPath(c, path, v) });
    },
  };
}

/** Jump the playhead to a keyframe. */
export const seekTo = (t: number | null) => { if (t !== null) seek(t); };

/** Set several properties at once (keyframed ones get a keyframe at `local`). Returns one combined patch. */
export function setValuesPatch(c: Clip, values: Record<string, number>, local: number, fps: number): Partial<Clip> {
  let cur = c;
  let patch: Partial<Clip> = {};
  for (const [path, v] of Object.entries(values)) {
    const p = setValuePatch(cur, path, v, local, fps);
    cur = { ...cur, ...p };
    patch = { ...patch, ...p };
  }
  return patch;
}

/** Apply values to a clip at the playhead, keyframe-aware. */
export function setValuesNow(clipId: string, values: Record<string, number>, key?: string) {
  const s = editor.get();
  const c = s.project.clips.find((x) => x.id === clipId);
  if (!c) return;
  updateClip(c.id, setValuesPatch(c, values, localTime(c, s.time), s.project.canvas.fps || 30), key);
}
