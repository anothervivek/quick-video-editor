// Keyframes from tool arguments: which properties can be animated, and key
// times in clip seconds, timeline seconds or beats.

import { getPath } from '../anim';
import { fxPath } from '../audio/automation';
import { fitKeyframes } from '../fx/keyfit';
import { beatToTime } from '../fx/beats';
import { Clip, Ease, Keyframe, MODEL_MORE, Project, clipDur } from '../project';
import { mediaLength, remapOff, remapOn, withTimeKeys } from '../time-remap';
import { isShaderId, paramKeys } from '../shaders';
import { effectById } from '../effects';
import { Args, JsonSchema, arr, fail, num, obj, str } from './registry';

export const EASES = ['linear', 'in', 'out', 'inout', 'hold', 'custom'] as const;
export const UNITS = ['clip', 'timeline', 'beats'] as const;
export const MAX_KEYS = 2000;

/** What can be animated: how a clip looks and sounds, never where it sits. `time` is its source time. */
const KEYED = /^(x|y|scale|rotation|opacity|volume|time|audio\.pan|(adjust|mask|crop|chroma|text|model)\.[\w.]+|shake\.(strength|rotation)|(effects\.\d+|effect|transition|audio\.fx\.\d+)\.params\.\w+)$/;

/** Fail with a readable message unless this number of the clip can have keyframes. */
export function checkProperty(p: Project, c: Clip, path: string) {
  if (!KEYED.test(path)) fail(`"${path}" can't be animated. Use x, y, scale, rotation, opacity, volume, time, audio.pan, a field of adjust, mask, crop, chroma, text or model, shake.strength, shake.rotation, or effects.<n>.params.<key>, effect.params.<key>, transition.params.<key>, audio.fx.<n>.params.<key>`);
  if (path === 'time') { if (c.kind !== 'video') fail(`"time" (source seconds) only works on video clips; ${c.id} is ${c.kind}`); return; }
  if (path.startsWith('audio.fx.')) {
    if (!fxPath(c, path)) fail(`"${path}" does not move. This clip's rack: ${c.audio.fx.map((f, i) => `${i} ${f.id}`).join(', ') || 'empty (add_audio_effect first)'}. Params that can move are listed as "moves" by list_audio_effects`);
    return;
  }
  if (typeof getPath(c, path) === 'number' || (c.model && typeof getPath({ model: MODEL_MORE }, path) === 'number')) return;
  // A param that is still at its default may not be stored yet.
  const m = /^(effects\.(\d+)|effect|transition)\.params\.(\w+)$/.exec(path);
  if (m) {
    const ref = m[2] !== undefined ? c.effects[Number(m[2])] : m[1] === 'effect' ? c.effect : c.transition;
    if (!ref) fail(`${c.id} has no ${m[2] !== undefined ? `effect number ${m[2]} (it has ${c.effects.length}, counted from 0)` : m[1]}`);
    const def = isShaderId(ref!.id) ? p.shaders?.[ref!.id] : undefined;
    const keys = def ? def.params.flatMap(paramKeys) : effectById(ref!.id)?.params.map((x) => x.key) ?? [];
    if (keys.includes(m[3])) return;
    fail(`${ref!.id} has no param "${m[3]}" (it has: ${keys.join(', ') || 'none'})`);
  }
  fail(`"${path}" is not a numeric property of this ${c.kind} clip`);
}

export const KEY_ITEM: JsonSchema = obj({
  time: num('Time of the key'), value: num('Value in the property\'s units'), ease: str('Motion to the next key (default inout, linear for "time"; hold = stay, then jump)', EASES),
  bezier: arr({ type: 'number' }, 'For ease custom: [x1, y1, x2, y2] as in CSS', { min: 4, max: 4 }),
}, ['time', 'value']);

export const round = (v: number) => Math.round(v * 1e5) / 1e5;

/** Turns a time given in `unit` into seconds from the clip's start. */
export function clock(p: Project, c: Clip, unit: string = 'clip'): (t: number) => number {
  if (unit === 'timeline') return (t) => round(t - c.start);
  if (unit === 'beats') {
    const beat = p.canvas.beat;
    if (!beat) fail('Beat times need a tempo: call set_beat_grid first');
    return (t) => round(beatToTime(beat!, t) - c.start);
  }
  return round;
}

/** Key list from arguments: sorted, one per moment (the later one counts). Keys may lie before the clip and after its end: they count in its transitions. Not for source time, which starts with the clip. */
export function readKeys(c: Clip, path: string, list: Args[], at: (t: number) => number, limit = true): Keyframe[] {
  const dur = clipDur(c), own = path === 'time';
  const keys = list.map((k) => {
    const t = at(k.time);
    if (own && t < -1e-3) fail(`${path}: the key at ${k.time} lies before the clip starts`);
    if ((k.ease === 'custom') !== !!k.bezier && k.bezier) k = { ...k, ease: 'custom' };
    if (k.ease === 'custom' && !k.bezier) fail(`${path}: ease "custom" needs bezier [x1, y1, x2, y2]`);
    if (k.bezier && (k.bezier[0] < 0 || k.bezier[0] > 1 || k.bezier[2] < 0 || k.bezier[2] > 1)) fail(`${path}: bezier x1 and x2 must be 0..1`);
    return { t: limit && own ? Math.min(dur, t) : t, v: k.value, ease: (k.ease ?? (path === 'time' ? 'linear' : 'inout')) as Ease, ...(k.bezier ? { bez: k.bezier } : {}) } as Keyframe;
  });
  return [...new Map(keys.map((k) => [Math.round(k.t * 1e4), k])).values()].sort((a, b) => a.t - b.t);
}

/** A curve given as one value per frame, turned into few keyframes. */
export function readSamples(s: { values: number[]; start?: number; fps?: number; tolerance?: number }, at: (t: number) => number, fps: number): Keyframe[] {
  const t0 = at(s.start ?? 0), rate = s.fps ?? fps, vals = s.values;
  const span = vals.reduce((m, v) => Math.max(m, v), -Infinity) - vals.reduce((m, v) => Math.min(m, v), Infinity);
  return fitKeyframes(vals.map((v, i) => ({ t: round(t0 + i / rate), v })), s.tolerance ?? span * 0.003);
}

/** The clip's keyframes with `keys` put on one property. */
export function withKeys(kf: Clip['kf'], path: string, keys: Keyframe[], mode: string = 'replace'): Clip['kf'] {
  const out = { ...kf };
  if (mode === 'clear' || (!keys.length && mode !== 'merge')) { delete out[path]; return out; }
  const old = mode === 'merge' ? (kf[path] ?? []).filter((o) => !keys.some((k) => Math.abs(k.t - o.t) < 1e-3)) : [];
  out[path] = [...old, ...keys].sort((a, b) => a.t - b.t);
  return out;
}

/** The clip with `keys` on one property. "time" (docs/FX.md) also takes over from speed, curve, reverse and freeze. */
export function keyClip(c: Clip, path: string, keys: Keyframe[], mode: string = 'replace'): Clip {
  const sound = path.startsWith('audio.fx.') ? fxPath(c, path)?.param : null;
  if (sound && keys.some((k) => k.v < sound.min || k.v > sound.max)) fail(`${sound.label} goes from ${sound.min} to ${sound.max}`);
  if (path !== 'time') return { ...c, kf: withKeys(c.kf, path, keys, mode) };
  const max = mediaLength(c), dur = clipDur(c);
  if (mode === 'clear') return remapOff(c, max);
  const past = keys.find((k) => k.v < 0 || k.v > max + 0.05);
  if (past) fail(`The source has no second ${past.v}: ${c.media} is ${round(max)} s long`);
  const fresh = [...new Map(keys.map((k) => { const t = Math.min(dur, k.t); return [t, { ...k, t, v: Math.min(max, k.v) }]; })).values()];
  // Merged into a clip without time keys: its present speed is written as keys first.
  const kf = mode === 'merge' ? withKeys(remapOn(c).kf, 'time', fresh, 'merge') : { time: fresh };
  return withTimeKeys(c, kf.time);
}
