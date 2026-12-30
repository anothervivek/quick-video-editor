// Beat sync: find the beat of a music clip (same tracker as the beat markers
// in lib/ai/smart.ts) and lay video clips out so every cut lands on a beat.

import { editor, setProject, toast } from '../editor';
import { Clip, Project, clipDur, clipEnd, collides, soundless } from '../project';
import { localTimeOf } from '../anim';
import { aiApi } from '../ai/api';
import { estimateTempo, onsetEnvelope, trackBeats } from '../ai/smart';
import { applyLinkage, clampTransitions, mainTrack } from '../timeline-actions';
import { roleOf } from './fx';

const RATE = 11025;
const beatCache = new Map<string, { bpm: number; times: number[] }>();

/** Beat times (timeline seconds) of a music clip. */
export async function beatsOf(m: Clip): Promise<{ bpm: number; times: number[] }> {
  const key = `${m.media}|${m.in}|${m.out}|${m.start}|${m.speed}|${m.reverse}`;
  const hit = beatCache.get(key);
  if (hit) return hit;
  const pcm = await aiApi.pcm(m.media!, m.in, m.out, RATE);
  if (pcm.length < RATE * 2) throw new Error('The music clip is too short to find a beat');
  const { env, fps, offset } = onsetEnvelope(pcm, RATE);
  const bpm = estimateTempo(env, fps);
  const src = trackBeats(env, fps, bpm).map((f) => m.in + offset + f / fps).filter((t) => t >= m.in && t <= m.out);
  const times = src.map((t) => m.start + localTimeOf(m, t)).sort((a, b) => a - b);
  const res = { bpm, times };
  beatCache.set(key, res);
  return res;
}

/** The music to cut to: a selected audio clip, else the music under the clips. */
export function musicFor(p: Project, sel: Clip[], span?: [number, number]): Clip | null {
  const picked = sel.find((c) => c.kind === 'audio' && c.media);
  if (picked) return picked;
  const audio = p.clips.filter((c) => c.kind === 'audio' && c.media && !c.freeze);
  const over = span ? audio.filter((c) => c.start < span[1] && clipEnd(c) > span[0]) : audio;
  const pool = over.length ? over : audio;
  return pool.sort((a, b) => (roleOf(b) === 'music' ? 1 : 0) - (roleOf(a) === 'music' ? 1 : 0) || clipDur(b) - clipDur(a))[0] ?? null;
}

/** Longest timeline duration a clip can have from its in point (source length permitting). */
function maxDur(c: Clip): number {
  if (c.kind === 'image' || c.kind === 'model' || c.kind === 'shader' || c.kind === 'sticker' || c.kind === 'text' || soundless(c)) return Infinity;
  const media = editor.get().media.find((m) => m.name === c.media);
  if (!media?.duration || c.reverse) return clipDur(c);
  return (media.duration - c.in) / Math.max(0.01, c.speed || 1);
}

/**
 * Lay out the selected video / photo clips (or the main track's clips under the
 * music) one after another, each lasting `every` beats, starting on the beat
 * nearest the first clip. Clips after them on their tracks move out of the way.
 */
export async function cutToBeats(every: 1 | 2 | 4): Promise<string> {
  const s = editor.get();
  const p0 = s.project;
  const sel = p0.clips.filter((c) => s.selection.includes(c.id));
  let clips = sel.filter((c) => c.kind === 'video' || c.kind === 'image');
  const music = musicFor(p0, sel, clips.length ? [Math.min(...clips.map((c) => c.start)), Math.max(...clips.map(clipEnd))] : undefined);
  if (!music) throw new Error('Add a music clip first: its beat sets the cuts');
  if (!clips.length) {
    const main = mainTrack(p0);
    clips = p0.clips.filter((c) => c.track === main?.id && c.start < clipEnd(music) && clipEnd(c) > music.start);
  }
  const locked = new Set(p0.tracks.filter((t) => t.locked).map((t) => t.id));
  clips = clips.filter((c) => !c.curve && !locked.has(c.track)).sort((a, b) => a.start - b.start);
  if (!clips.length) throw new Error('Select the video clips to cut to the beat');
  const { bpm, times } = await beatsOf(music);
  if (times.length < 2) throw new Error('No clear beat found in the music');
  const anchor = clips[0].start;
  let k = times.findIndex((t) => t >= anchor - 0.08);
  if (k < 0) throw new Error('The music ends before the clips start');

  const placed = new Map<string, { start: number; dur: number }>();
  // The first clip keeps its start (no gap before it); every cut after it lands on a beat.
  let t = anchor;
  let onBeat = 0;
  for (const c of clips) {
    const room = maxDur(c);
    const nextIdx = k + every;
    let dur: number;
    if (nextIdx < times.length && times[nextIdx] - t <= room) {
      dur = times[nextIdx] - t;
      k = nextIdx;
      onBeat++;
    } else if (nextIdx < times.length) {
      // Too short for the step: end on the last beat it still reaches.
      let j = k + 1;
      while (j + 1 < times.length && times[j + 1] - t <= room) j++;
      dur = times[j] - t <= room ? times[j] - t : room;
      if (times[j] - t <= room) { k = j; onBeat++; }
    } else {
      dur = clipDur(c); // past the last beat: keep its length
    }
    placed.set(c.id, { start: t, dur });
    t += dur;
  }

  const ids = new Set(placed.keys());
  const oldEnd = Math.max(...clips.map(clipEnd));
  const newEnd = t;
  setProject((p) => {
    let next: Project = {
      ...p,
      clips: p.clips.map((c) => {
        const pl = placed.get(c.id);
        if (!pl) return c;
        const span = c.kind === 'video' && !soundless(c) ? pl.dur * (c.speed || 1) : pl.dur;
        return { ...c, start: pl.start, out: c.in + span, fadeIn: Math.min(c.fadeIn, pl.dur / 2), fadeOut: Math.min(c.fadeOut, pl.dur / 2) };
      }),
    };
    // Clips that came after the cut clips on the same tracks keep their distance from the new end.
    const tracks = new Set(clips.map((c) => c.track));
    const shift = newEnd - oldEnd;
    next = {
      ...next,
      clips: next.clips.map((c) => (!ids.has(c.id) && tracks.has(c.track) && c.start >= oldEnd - 1e-3 ? { ...c, start: Math.max(0, c.start + shift) } : c)),
    };
    // Anything else in the way (rare): push it to the end of the track.
    for (const c of next.clips) {
      if (ids.has(c.id) || !tracks.has(c.track)) continue;
      if (collides(next, c.track, c.start, clipEnd(c), new Set([c.id]))) {
        const end = Math.max(...next.clips.filter((o) => o.track === c.track && o.id !== c.id).map(clipEnd));
        next = { ...next, clips: next.clips.map((o) => (o.id === c.id ? { ...o, start: end } : o)) };
      }
    }
    return clampTransitions(applyLinkage(p, next, ids));
  });
  const msg = `${clips.length} clip${clips.length > 1 ? 's' : ''} cut to the beat · ${Math.round(bpm)} BPM${onBeat < clips.length ? ` · ${clips.length - onBeat} too short to reach the next beat` : ''}`;
  toast(msg);
  return msg;
}
