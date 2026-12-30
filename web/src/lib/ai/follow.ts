// Follow a box through a stretch of a video, both ways from one moment: for object cutouts and brush strokes.

import type { ObjectCutout } from '../project';
import { analysisSize, readFrames, toGray } from './frames';
import { BoxTracker } from './match';

const TRACK_SIDE = 384; // longest side of the frames it looks at
export type Track = NonNullable<ObjectCutout['track']>;
interface Box { cx: number; cy: number; w: number; h: number }

/** Center (0..1) and scale of the box in every frame of the span, or null when `stale`. */
export async function follow(o: { media: string; width: number; height: number; stab: string | null; from: number; to: number; fps: number; at: number; box: Box; stale(): boolean; progress(p: number): void }): Promise<Track | null> {
  const { from, to, fps } = o, tr = analysisSize(o.width, o.height, TRACK_SIDE), frames: Uint8Array[] = [], total = Math.max(1, Math.round((to - from) * fps));
  const rest = () => new Promise((r) => setTimeout(r, 0));
  await readFrames({ media: o.media, from, dur: to - from, fps, w: tr.w, h: tr.h, stab: o.stab }, async (i, rgba) => {
    frames.push(toGray(rgba, tr.w, tr.h));
    if (i % 15 === 0) { o.progress(0.5 * (i / total)); await rest(); }
  });
  if (o.stale() || !frames.length) return null;
  const n = frames.length, a = Math.max(0, Math.min(n - 1, Math.round((o.at - from) * fps))), pts: [number, number, number][] = new Array(n);
  const box = { cx: o.box.cx * tr.w, cy: o.box.cy * tr.h, w: Math.max(16, o.box.w * tr.w), h: Math.max(16, o.box.h * tr.h) };
  pts[a] = [box.cx, box.cy, 1];
  for (const dir of [1, -1]) {
    const tracker = new BoxTracker({ w: tr.w, h: tr.h, d: Float32Array.from(frames[a]) }, box, true);
    for (let f = a + dir, step = 0; f >= 0 && f < n; f += dir, step++) {
      const r = tracker.step({ w: tr.w, h: tr.h, d: Float32Array.from(frames[f]) });
      pts[f] = [r.cx, r.cy, r.s];
      if (step % 10 === 0) { o.progress(0.5 + 0.5 * (Math.abs(f - a) / n)); await rest(); }
    }
  }
  const track: Track = pts.map((q, f) => ({ t: from + f / fps, p: [q[0] / tr.w, q[1] / tr.h, q[2]] }));
  smoothTrack(track);
  return track;
}

/** Zero-phase smoothing of the tracked center/scale (removes 1-frame jitter, keeps timing). */
function smoothTrack(track: Track) {
  for (let ch = 0; ch < 3; ch++) {
    const v = track.map((s) => s.p[ch]);
    const a = 0.5;
    for (let i = 1; i < v.length; i++) v[i] = v[i - 1] + (v[i] - v[i - 1]) * a;
    for (let i = v.length - 2; i >= 0; i--) v[i] = v[i + 1] + (v[i] - v[i + 1]) * a;
    track.forEach((s, i) => { s.p[ch] = v[i]; });
  }
}

/** Center and scale at source time t (holds at the ends). */
export function trackAt(track: Track | undefined, t: number): { cx: number; cy: number; s: number } | null {
  if (!track?.length) return null;
  if (t <= track[0].t) return { cx: track[0].p[0], cy: track[0].p[1], s: track[0].p[2] };
  const last = track[track.length - 1];
  if (t >= last.t) return { cx: last.p[0], cy: last.p[1], s: last.p[2] };
  let lo = 0, hi = track.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (track[mid].t <= t) lo = mid; else hi = mid; }
  const a = track[lo], b = track[hi];
  const k = (t - a.t) / Math.max(1e-6, b.t - a.t);
  return { cx: a.p[0] + (b.p[0] - a.p[0]) * k, cy: a.p[1] + (b.p[1] - a.p[1]) * k, s: a.p[2] + (b.p[2] - a.p[2]) * k };
}
