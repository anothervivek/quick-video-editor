// Motion tracking: make a clip (text, sticker, photo, video overlay) follow
// something that moves in a video clip.
//
// The user draws a box on the player over the object (source coords of the
// target clip). A worker reads small frames of the part of the target that
// overlaps the follower and tracks the box through them (template matching,
// lib/ai/match.ts). Each tracked source frame is mapped to timeline time with
// the target's time map (speed, curves, reverse, trim: localTimeOf), the
// object's canvas position is worked out with the target's own transform at
// that moment, and the follower gets x/y (and optionally scale) keyframes that
// keep the offset it had when tracking started. The user can still edit them.

import { createStore, useStore } from '../store';
import { editor, toast } from '../editor';
import { updateClip } from '../actions';
import { Clip, clipEnd, remapped } from '../project';
import { applyKeyframes, localTimeOf, sourceSpan, sourceTimeAt } from '../anim';
import { stabUrl } from '../stabilize';
import { analysisSize, framesUrl } from './frames';
import { srcToCanvas, canvasScale } from './geometry';
import { mergeKeys, simplify, smoothSamples, toKeyframes, Sample } from './path';

export interface TrackRequest {
  follower: string; // clip id that will move
  target: string; // video clip id with the object
  box: { u: number; v: number; w: number; h: number }; // object box center/size, target source coords
  at: number; // timeline time the box was drawn at
  scale: boolean; // also follow the object's size
}

export interface TrackState { clip: string | null; phase: 'read' | 'track' | 'write' | null; progress: number; error: string | null }
export const trackState = createStore<TrackState>({ clip: null, phase: null, progress: 0, error: null });
export const useTrackState = <U>(sel: (s: TrackState) => U) => useStore(trackState, sel);

let worker: Worker | null = null;

export function cancelTracking() {
  worker?.terminate();
  worker = null;
  trackState.set({ clip: null, phase: null, progress: 0 });
}

/** Video clips under a follower that it could track (overlapping in time, below it), best first. */
export function trackTargets(follower: Clip): Clip[] {
  const p = editor.get().project;
  const order = new Map(p.tracks.map((t, i) => [t.id, i]));
  const fi = order.get(follower.track) ?? 0;
  return p.clips
    .filter((c) => c.id !== follower.id && c.kind === 'video' && !c.freeze && c.start < clipEnd(follower) - 1e-3 && clipEnd(c) > follower.start + 1e-3)
    .sort((a, b) => {
      const below = (c: Clip) => ((order.get(c.track) ?? 0) >= fi ? 0 : 1);
      const overlap = (c: Clip) => Math.min(clipEnd(c), clipEnd(follower)) - Math.max(c.start, follower.start);
      return below(a) - below(b) || overlap(b) - overlap(a);
    });
}

/** Run a tracking job. Resolves true when keyframes were written. */
export async function trackMotion(req: TrackRequest): Promise<boolean> {
  cancelTracking();
  const s = editor.get();
  const p = s.project;
  const F = p.clips.find((c) => c.id === req.follower);
  const T = p.clips.find((c) => c.id === req.target);
  const item = T && s.media.find((m) => m.name === T.media);
  if (!F || !T || !item || !T.media) { toast('Pick a video to track'); return false; }

  // Timeline span both clips share, and the source span of the target it shows.
  const t0 = Math.max(F.start, T.start), t1 = Math.min(clipEnd(F), clipEnd(T));
  if (t1 - t0 < 0.05) { toast('The clip and the video need to overlap on the timeline'); return false; }
  const whole = remapped(T) ? sourceSpan(T) : null;
  const sa = whole?.from ?? sourceTimeAt(T, t0 - T.start), sb = whole?.to ?? sourceTimeAt(T, t1 - T.start);
  const fps = Math.min(60, Math.max(1, Math.round(item.fps || 30)));
  const from = Math.max(0, Math.min(sa, sb) - 1 / fps);
  const to = Math.min(item.duration || Infinity, Math.max(sa, sb) + 1 / fps);
  const total = Math.max(1, Math.ceil((to - from) * fps));
  // Analysis size: the box should be at least ~24 px, memory at most ~200 MB of gray frames.
  let side = 480;
  const boxPx = Math.max(req.box.w * item.width, req.box.h * item.height) * (side / Math.max(item.width, item.height));
  if (boxPx < 24) side = Math.min(960, side * (24 / Math.max(1, boxPx)));
  const aspect = Math.max(item.width, item.height) / Math.max(1, Math.min(item.width, item.height));
  side = Math.min(side, Math.sqrt((200e6 / total) * aspect));
  const { w, h } = analysisSize(item.width, item.height, side);
  const stab = T.stabilize !== 'off' && stabUrl(T) ? T.stabilize : null;
  const url = framesUrl({ media: T.media, from, dur: to - from, fps, w, h, stab });
  const anchorSrc = sourceTimeAt(T, req.at - T.start);
  const anchor = Math.round((anchorSrc - from) * fps);

  trackState.set({ clip: F.id, phase: 'read', progress: 0, error: null });
  const steps = await new Promise<number[][] | null>((resolve) => {
    const wk = new Worker(new URL('./track.worker.ts', import.meta.url), { type: 'module' });
    worker = wk;
    wk.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') trackState.set({ phase: m.phase, progress: m.phase === 'read' ? m.p * 0.4 : 0.4 + m.p * 0.6 });
      else if (m.type === 'done') { wk.terminate(); resolve(m.steps); }
      else if (m.type === 'error') { wk.terminate(); trackState.set({ error: m.message }); resolve(null); }
    };
    wk.onerror = (e) => { wk.terminate(); trackState.set({ error: e.message || 'Tracking failed' }); resolve(null); };
    // Resolve null if canceled (terminated without a message).
    const check = setInterval(() => { if (worker !== wk) { clearInterval(check); resolve(null); } }, 200);
    wk.postMessage({ url, w, h, total, anchor, box: { cx: req.box.u * w, cy: req.box.v * h, w: req.box.w * w, h: req.box.h * h }, scale: req.scale });
  });
  worker = null;
  if (!steps) {
    const err = trackState.get().error;
    trackState.set({ clip: null, phase: null, progress: 0 });
    if (err) toast(`Tracking failed: ${err}`);
    return false;
  }
  trackState.set({ phase: 'write', progress: 1 });

  // Object in canvas px per frame, on the follower's clock.
  const now = editor.get();
  const F2 = now.project.clips.find((c) => c.id === F.id) ?? F;
  const T2 = now.project.clips.find((c) => c.id === T.id) ?? T;
  const canvas = now.project.canvas;
  const media = now.media;
  const samples: Sample[] = [];
  let ref: { x: number; y: number; size: number } | null = null;
  const objAt = (i: number, at?: number) => {
    const st = steps[i];
    if (!st) return null;
    const src = from + i / fps;
    const tl = at ?? T2.start + localTimeOf(T2, src);
    if (tl < t0 - 1e-3 || tl > t1 + 1e-3) return null;
    const pt = srcToCanvas(T2, tl, st[0] / w, st[1] / h, canvas, media);
    const size = st[2] * canvasScale(T2, tl, canvas, media);
    return { tl, x: pt.x, y: pt.y, size };
  };
  const a = objAt(Math.max(0, Math.min(steps.length - 1, anchor)), remapped(T2) ? req.at : undefined);
  if (a) ref = { x: a.x, y: a.y, size: a.size };
  if (!ref) { trackState.set({ clip: null, phase: null, progress: 0 }); toast('Tracking failed: the box is outside the clip'); return false; }
  // Follower values at the moment tracking started (keyframes applied).
  const f0 = applyKeyframes(F2, req.at - F2.start);
  const off = { x: f0.x * canvas.w - ref.x, y: f0.y * canvas.h - ref.y };
  // With time keyframes a source frame can show several times: go along the timeline instead.
  const along: [number, number?][] = [];
  if (remapped(T2)) for (let t = t0; t <= t1; t += 1 / (canvas.fps || 30)) along.push([Math.round((sourceTimeAt(T2, t - T2.start) - from) * fps), t]);
  else for (let i = 0; i < steps.length; i++) along.push([i]);
  for (const [i, at] of along) {
    const o = objAt(i, at);
    if (!o) continue;
    const k = req.scale ? o.size / ref.size : 1;
    samples.push({ t: o.tl - F2.start, v: [(o.x + off.x * k) / canvas.w, (o.y + off.y * k) / canvas.h, f0.scale * k] });
  }
  samples.sort((x, y) => x.t - y.t);
  if (samples.length < 2) { trackState.set({ clip: null, phase: null, progress: 0 }); toast('Tracking failed: nothing to follow'); return false; }

  // Light smoothing (keeps sharp turns), then as few keys as stay within ~1 px.
  const smooth = smoothSamples(samples, 0.6);
  const keys = simplify(smooth, [0.8 / canvas.w, 0.8 / canvas.h, 0.4]);
  const lo = samples[0].t, hi = samples[samples.length - 1].t;
  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  const kf = { ...F2.kf };
  kf.x = mergeKeys(kf.x, toKeyframes(keys, 0, r4), lo, hi);
  kf.y = mergeKeys(kf.y, toKeyframes(keys, 1, r4), lo, hi);
  if (req.scale) kf.scale = mergeKeys(kf.scale, toKeyframes(keys, 2, (v) => Math.round(v * 100) / 100), lo, hi);
  updateClip(F2.id, { kf });
  trackState.set({ clip: null, phase: null, progress: 0 });
  toast(`Tracked ${samples.length} frames · ${kf.x.length} keyframes`);
  return true;
}
