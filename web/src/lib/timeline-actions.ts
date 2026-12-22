// Adding library items (stickers, effect clips) to the timeline.

import { editor, setProject } from './editor';
import { select } from './actions';
import { Project, TrackType, collides, insertTrack, newClip, newTrack } from './project';
import { STICKER_PX } from './stickers';
import { defaultParams, effectById } from './effects';

export const STICKER_DURATION = 3;
export const EFFECT_DURATION = 3;

/**
 * Pick the track for a new clip of `type` over [start, start+dur): the given
 * track if it fits, a new one for 'new', otherwise the first free track of
 * that type (created when none is free).
 */
function placeClip(p0: Project, type: TrackType, at: { track: string | null; start: number } | undefined, dur: number) {
  let p = p0;
  const start = Math.max(0, at?.start ?? editor.get().time);
  if (at?.track === 'new') {
    const t = newTrack(type, p);
    return { p: insertTrack(p, t), track: t.id, start };
  }
  const target = at?.track ? p.tracks.find((t) => t.id === at.track && t.type === type) : undefined;
  if (target && !collides(p, target.id, start, start + dur, new Set())) return { p, track: target.id, start };
  const free = p.tracks.find((t) => t.type === type && !collides(p, t.id, start, start + dur, new Set()));
  if (free) return { p, track: free.id, start };
  const t = newTrack(type, p);
  p = insertTrack(p, t);
  return { p, track: t.id, start };
}

/** Add a built-in sticker at the playhead (or at a drop position), about a third of the frame tall. */
export function addSticker(id: string, at?: { track: string | null; start: number }) {
  let clipId = '';
  setProject((p0) => {
    const { p, track, start } = placeClip(p0, 'media', at, STICKER_DURATION);
    const short = Math.min(p.canvas.w, p.canvas.h);
    const scale = Math.round(((short * 0.32) / STICKER_PX) * 100);
    const clip = newClip('sticker', track, start, STICKER_DURATION, { sticker: id, scale, graded: false });
    clipId = clip.id;
    return { ...p, clips: [...p.clips, clip] };
  });
  if (clipId) select([clipId], true);
}

/** Add an effect clip (applies to everything below it) at the playhead or a drop position. */
export function addEffectClip(id: string, at?: { track: string | null; start: number }) {
  const def = effectById(id);
  if (!def) return;
  let clipId = '';
  setProject((p0) => {
    const { p, track, start } = placeClip(p0, 'effect', at, EFFECT_DURATION);
    const clip = newClip('effect', track, start, EFFECT_DURATION, { effect: { id, params: defaultParams(def) }, graded: false });
    clipId = clip.id;
    return { ...p, clips: [...p.clips, clip] };
  });
  if (clipId) select([clipId], true);
}
