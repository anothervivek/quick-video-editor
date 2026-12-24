// The beat of music clips, shown on the timeline without asking: ticks on the
// music, on-beat marks at cuts, and beats as snap points. Each music file is
// analyzed once (in the background, ~11 kHz mono) and its beats are kept in
// source time, so moving, trimming or retiming a clip never re-analyzes it.

import { useEffect } from 'react';
import { createStore, useStore } from '../store';
import { Clip, Project, clipEnd } from '../project';
import { localTimeOf } from '../anim';
import { aiApi } from '../ai/api';
import { estimateTempo, onsetEnvelope, trackBeats } from '../ai/smart';
import { roleOf } from './fx';

const RATE = 11025;
/** Shorter music isn't worth a beat grid. */
const MIN_SECONDS = 3;

interface Grid { bpm: number; src: number[] }
const grids = createStore<{ byMedia: Record<string, Grid | null> }>({ byMedia: {} });
const pending = new Set<string>();

/** Should this clip show a beat grid? Music clips (by role) that are long enough. */
export const wantsBeats = (c: Clip) => c.kind === 'audio' && !!c.media && !c.freeze && roleOf(c) === 'music' && c.out - c.in >= MIN_SECONDS;

async function analyze(media: string, duration: number) {
  if (pending.has(media) || media in grids.get().byMedia) return;
  pending.add(media);
  try {
    const pcm = await aiApi.pcm(media, 0, duration, RATE);
    if (pcm.length < RATE * MIN_SECONDS) throw new Error('short');
    const { env, fps, offset } = onsetEnvelope(pcm, RATE);
    const bpm = estimateTempo(env, fps);
    const src = trackBeats(env, fps, bpm).map((f) => offset + f / fps);
    grids.set((s) => ({ byMedia: { ...s.byMedia, [media]: { bpm, src } } }));
  } catch {
    grids.set((s) => ({ byMedia: { ...s.byMedia, [media]: null } }));
  } finally {
    pending.delete(media);
  }
}

/** Beat times of a clip on the timeline (empty until analyzed). */
export function clipBeats(c: Clip, byMedia = grids.get().byMedia): { bpm: number; times: number[] } {
  const g = c.media ? byMedia[c.media] : null;
  if (!g) return { bpm: 0, times: [] };
  const times = g.src.filter((t) => t >= c.in && t <= c.out).map((t) => c.start + localTimeOf(c, t));
  return { bpm: g.bpm, times: times.sort((a, b) => a - b) };
}

/** Beat times (timeline) of a clip, analyzing its music in the background the first time. */
export function useClipBeats(c: Clip, mediaDuration: number) {
  const on = wantsBeats(c);
  const byMedia = useStore(grids, (s) => s.byMedia);
  useEffect(() => { if (on && c.media) analyze(c.media, mediaDuration); }, [on, c.media, mediaDuration]);
  return on ? clipBeats(c, byMedia) : { bpm: 0, times: [] };
}

/** Every known beat on the timeline (from music clips), sorted. */
export function timelineBeats(p: Project, byMedia = grids.get().byMedia): number[] {
  const out: number[] = [];
  for (const c of p.clips) if (wantsBeats(c)) out.push(...clipBeats(c, byMedia).times);
  return out.sort((a, b) => a - b);
}

export const useTimelineBeats = (p: Project) => {
  const byMedia = useStore(grids, (s) => s.byMedia);
  return timelineBeats(p, byMedia);
};

/**
 * How a cut at time t sits against the music: 'on' within a frame of a beat,
 * 'off' otherwise, or null when no music with a known beat plays there.
 */
export function cutOnBeat(t: number, p: Project, beats: number[]): 'on' | 'off' | null {
  const playing = p.clips.some((c) => wantsBeats(c) && c.start <= t && clipEnd(c) >= t);
  if (!playing || !beats.length) return null;
  let lo = 0, hi = beats.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (beats[mid] < t) lo = mid + 1; else hi = mid; }
  const d = Math.min(Math.abs(beats[lo] - t), lo > 0 ? Math.abs(beats[lo - 1] - t) : Infinity);
  return d <= 1 / (p.canvas.fps || 30) + 1e-3 ? 'on' : 'off';
}
