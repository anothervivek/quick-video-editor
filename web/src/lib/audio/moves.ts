// Moves a song makes in an edit: muffled for a few beats, or stopped and picked
// up again in time. Both write ordinary keyframes and clips, so everything stays editable.

import { editor, setProject } from '../editor';
import { Clip, Keyframe, Project, clipDur, clipEnd } from '../project';
import { splitClipsAt } from '../timeline-actions';
import { beatsOf } from './beats';
import { audioOf, newFx } from './fx';
import { keyedValue } from './automation';

const EPS = 1e-4;
const OPEN = 20000; // Hz: the filter lets everything through

/** The low-pass the muffles of a clip share: one that rests open. Its place in the rack, or -1. */
const mufflerOf = (c: Clip) => audioOf(c).fx.findIndex((e, i) => e.id === 'filter' && e.on && (e.params.type ?? 0) === 0
  && ((e.params.cutoff ?? 0) >= OPEN || !!c.kf?.[`audio.fx.${i}.params.cutoff`]?.length));

/**
 * The clip sounding muffled between `from` and `to` (timeline seconds): a low-pass closes to
 * `cutoff` Hz in `fade` s after `from` and is open again exactly at `to`. More muffles add up
 * on the same filter. At the clip's own edges it starts or ends closed.
 */
export function muffled(c: Clip, from: number, to: number, cutoff: number, fade: number): Clip {
  const dur = clipDur(c);
  const a = Math.max(0, from - c.start), b = Math.min(dur, to - c.start);
  if (!(b - a > 1e-3)) return c;
  const audio = audioOf(c);
  let fx = audio.fx, i = mufflerOf(c);
  if (i < 0) { i = fx.length; fx = [...fx, newFx('filter', { type: 0, cutoff: OPEN })]; }
  const path = `audio.fx.${i}.params.cutoff`;
  const next = { ...c, audio: { ...audio, fx } };
  const old = c.kf?.[path] ?? [];
  const at = (t: number) => (old.length ? keyedValue(next, path, old, t) : fx[i].params.cutoff ?? OPEN);
  const f = Math.min(Math.max(0.005, fade), (b - a) / 2);
  const key = (t: number, v: number): Keyframe => ({ t, v, ease: 'linear' });
  const keys: Keyframe[] = [
    ...old.filter((k) => k.t < a - 1e-6),
    ...(from <= c.start + EPS ? [key(a, cutoff)] : [key(a, at(a)), key(a + f, cutoff)]),
    ...(to >= clipEnd(c) - EPS ? [key(b, cutoff)] : [key(b - f, cutoff), key(b, at(b))]),
    ...old.filter((k) => k.t > b + 1e-6),
  ];
  return { ...next, kf: { ...c.kf, [path]: keys } };
}

export function muffle(id: string, from: number, to: number, cutoff = 400, fade = 0.12) {
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? muffled(c, from, to, cutoff, fade) : c)) }));
}

/**
 * Stop a clip at `at` for `gap` seconds; it goes on where it stopped. What follows on its track moves
 * along. `fade`: a short fade on both edges against clicks. Answers the new project and the second half's id.
 */
export function paused(p: Project, id: string, at: number, gap: number, fade = 0.004): { p: Project; right: string | null } {
  const cut = splitClipsAt(p, new Set([id]), at);
  const right = cut.right.get(id) ?? null;
  const track = p.clips.find((c) => c.id === id)?.track;
  if (!right) return { p, right };
  const clips = cut.p.clips.map((c) => {
    if (c.id === id) return { ...c, fadeOut: fade };
    if (c.id === right) return { ...c, start: at + gap, fadeIn: fade };
    return c.track === track && c.start >= at - EPS ? { ...c, start: c.start + gap } : c;
  });
  return { p: { ...cut.p, clips }, right };
}

/** Seconds per beat at timeline time t: the project's tempo, else measured from the clip's own beats around t. */
export async function beatLength(c: Clip, t: number): Promise<number> {
  const set = editor.get().project.canvas.beat?.bpm;
  if (set) return 60 / set;
  const { times } = await beatsOf(c);
  let near = times.filter((x) => Math.abs(x - t) < 16);
  if (near.length < 8) near = times;
  if (near.length < 4) throw new Error('No clear beat found in this clip: give the length in seconds, or set the tempo of the project');
  // A line through the beats: steadier than any two of them.
  const n = near.length, mi = (n - 1) / 2, mt = near.reduce((s, x) => s + x, 0) / n;
  let up = 0, down = 0;
  near.forEach((x, i) => { up += (i - mi) * (x - mt); down += (i - mi) ** 2; });
  return up / down;
}

/**
 * Stop a song for a while. `inTime`: the gap is a whole number of beats, so the beat goes on
 * through the silence and the song returns on it. Answers what was done.
 */
export async function pauseSong(id: string, at: number, length: { beats?: number; seconds?: number }, inTime = true): Promise<{ gap: number; beats: number | null; left: string; right: string }> {
  const c = editor.get().project.clips.find((x) => x.id === id);
  if (!c) throw new Error('That clip is gone');
  const beat = length.beats !== undefined || inTime ? await beatLength(c, at) : null;
  let gap = length.seconds ?? length.beats! * beat!;
  if (inTime && beat) gap = Math.max(1, Math.round(gap / beat)) * beat;
  let right: string | null = null;
  setProject((p) => { const r = paused(p, id, at, gap); right = r.right; return r.p; });
  if (!right) throw new Error('The song can only stop inside its clip');
  return { gap, beats: beat ? +(gap / beat).toFixed(3) : null, left: id, right };
}
