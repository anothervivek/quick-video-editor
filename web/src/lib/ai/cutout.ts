// AI object cutout: click on any object in the player to keep only it.
//
// The model is MediaPipe's Magic Touch v2 interactive segmenter (Apache-2.0):
// positive clicks add to the object, negative clicks remove from it. It takes
// about a second per frame, so a clip is analyzed once ("follow" pass):
//   1. track the object through every source frame (template matching on the
//      box around its mask, lib/ai/match.ts): center + scale per frame, saved
//      in the clip as cutout.track (source time -> [cx, cy, s]);
//   2. segment sample frames (about 5 per second) with the clicks moved along
//      that track, keeping the masks in memory.
// The matte for any moment is the two nearest sample masks, each moved along
// the track to that moment, blended and sharpened. Preview and export use the
// same function of source time, so they match; the renderer refines the edge
// against the full-size picture (joint bilateral, renderer.ts refinedMatte).
// Until the analysis is ready, the paused preview segments the shown frame live.

import type { InteractiveSegmenter } from '@mediapipe/tasks-vision';
import { createStore, useStore } from '../store';
import { editor, toast, updateProject } from '../editor';
import type { Clip, CutoutPoint, ObjectCutout } from '../project';
import type { Renderer } from '../renderer';
import { sourceTimeAt } from '../anim';
import { elementFor, invalidate, isPlaying } from '../engine';
import { api } from '../api';
import { updateClip } from '../actions';
import { stabUrl } from '../stabilize';
import { cutoutOn } from '../matte';
import { loadInteractiveSegmenter, pixelCanvas } from './vision';
import { analysisSize, readFrames, toGray } from './frames';
import { BoxTracker, resample } from './match';

/** Longest side of frames given to the segmenter, of stored masks, of tracking frames. */
const SEG_SIDE = 512;
const MASK_SIDE = 320;
const TRACK_SIDE = 384;
/** Segmented sample frames per second of source. */
const SAMPLE_FPS = 5;

// ---------------------------------------------------------------- status

export interface CutoutJob { phase: 'model' | 'track' | 'segment'; progress: number; error?: string }
const jobs = createStore<{ map: Record<string, CutoutJob | undefined> }>({ map: {} });
const setJob = (id: string, j: CutoutJob | undefined) => jobs.set((s) => ({ map: { ...s.map, [id]: j } }));
export const useCutoutJob = (id: string) => useStore(jobs, (s) => s.map[id]);
export const cutoutJobs = jobs;

/** Clip being picked on the player (live mask shown as a highlight, analysis held back). */
export const picking = createStore<{ clip: string | null; mode: 'add' | 'remove'; busy: boolean; mask: { data: Uint8Array; w: number; h: number } | null }>({ clip: null, mode: 'add', busy: false, mask: null });

// ---------------------------------------------------------------- model

let seg: InteractiveSegmenter | null = null;
let segFailed = false;
async function model(): Promise<InteractiveSegmenter | null> {
  if (seg) return seg;
  try {
    seg = await loadInteractiveSegmenter();
  } catch (err) {
    segFailed = true;
    toast(`Object cutout is unavailable: ${(err as Error).message}`);
  }
  return seg;
}

const input = pixelCanvas();
let imageStamp = '';

/** A click as a tiny stroke (the model ignores single-point strokes). */
function stroke(p: { x: number; y: number; add: boolean }) {
  const d = 0.004;
  return { brushMode: p.add ? 1 : 2, point: [{ x: p.x - d, y: p.y }, { x: p.x, y: p.y }, { x: p.x + d, y: p.y }], isCompleted: true };
}

/**
 * Segment the picture in the input canvas with the given clicks (source
 * coords) and return a single-channel mask at MASK_SIDE.
 */
function segmentInput(s: InteractiveSegmenter, pts: { x: number; y: number; add: boolean }[], stamp: string) {
  const inside = pts.filter((p) => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1);
  if (!inside.some((p) => p.add)) return null;
  if (stamp !== imageStamp) { s.setImage(input.cv); imageStamp = stamp; }
  const m = s.segment(inside.map(stroke) as never);
  try {
    const f = m.getAsFloat32Array();
    const k = Math.min(1, MASK_SIDE / Math.max(m.width, m.height));
    const g = resample(f, m.width, m.height, k);
    const out = new Uint8Array(g.w * g.h);
    for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(g.d[i] * 255)));
    return { data: out, w: g.w, h: g.h };
  } finally {
    m.close();
  }
}

// ---------------------------------------------------------------- track + clicks over time

type Track = NonNullable<ObjectCutout['track']>;

/** Object center (source coords) and scale at source time t, from the track (holds at the ends). */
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

/** Where a click lands at source time t (moved with the object). */
export function pointAt(cut: ObjectCutout, p: CutoutPoint, t: number): { x: number; y: number; add: boolean } {
  const a = trackAt(cut.track, p.t), b = trackAt(cut.track, t);
  if (!a || !b) return { x: p.x, y: p.y, add: p.add };
  const k = b.s / Math.max(1e-6, a.s);
  return { x: b.cx + (p.x - a.cx) * k, y: b.cy + (p.y - a.cy) * k, add: p.add };
}

export const pointsAt = (cut: ObjectCutout, t: number) => cut.points.map((p) => pointAt(cut, p, t));

/** Source span the analysis covers (whole half-seconds around the clip). */
function spanOf(c: Clip, dur: number) {
  const a = Math.min(c.in, c.out), b = Math.max(c.in, c.out);
  return { from: Math.max(0, Math.floor((a - 0.1) * 2) / 2), to: Math.min(dur || b + 0.5, Math.ceil((b + 0.1) * 2) / 2) };
}

/** Identity of the analysis a clip needs: clicks, span and source copy. */
export function cutoutKey(c: Clip): string {
  const s = editor.get();
  const item = s.media.find((m) => m.name === c.media);
  const span = c.kind === 'video' ? spanOf(c, item?.duration ?? 0) : { from: 0, to: 0 };
  const stab = c.kind === 'video' && c.stabilize !== 'off' && stabUrl(c) ? c.stabilize : 'off';
  return JSON.stringify([c.media, c.kind, span.from, span.to, stab, (c.cutout?.points ?? []).map((p) => [+p.x.toFixed(4), +p.y.toFixed(4), +p.t.toFixed(3), p.add])]);
}

// ---------------------------------------------------------------- sample masks

interface Samples { times: number[]; masks: (Uint8Array | null)[]; w: number; h: number }
const sampleCache = new Map<string, Samples>(); // cutoutKey -> masks
const running = new Map<string, Promise<boolean>>(); // clip id -> analysis

const ready = (c: Clip) => c.cutout?.trackKey === cutoutKey(c) && sampleCache.has(c.cutout.trackKey!);

function bilinear(m: Uint8Array, w: number, h: number, x: number, y: number): number {
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return 0;
  const xi = Math.min(w - 2, Math.floor(x)), yi = Math.min(h - 2, Math.floor(y));
  const fx = x - xi, fy = y - yi, i = yi * w + xi;
  const a = m[i], b = m[i + 1], c = m[i + w], d = m[i + w + 1];
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

/** Sharpen a blended mask: 0.3..0.7 -> 0..1 smoothstep. */
const EDGE = new Uint8Array(256).map((_, i) => {
  const x = Math.min(1, Math.max(0, (i / 255 - 0.3) / 0.4));
  return Math.round(x * x * (3 - 2 * x) * 255);
});

/** The matte at source time t from the analysis (RGBA, red = keep), or null. */
function maskFromSamples(c: Clip, t: number): { mask: Uint8Array; w: number; h: number } | null {
  const S = sampleCache.get(c.cutout?.trackKey ?? '');
  const cut = c.cutout;
  if (!S || !cut || !S.times.length) return null;
  const { w, h, times } = S;
  let i = 0;
  while (i < times.length - 1 && times[i + 1] <= t) i++;
  const j = Math.min(times.length - 1, i + 1);
  const a = times[i], b = times[j];
  const k = j === i || t <= a ? 0 : Math.min(1, (t - a) / (b - a));
  const now = trackAt(cut.track, t);
  const warp = (idx: number) => {
    const m = S.masks[idx];
    if (!m) return null;
    const at = trackAt(cut.track, times[idx]);
    return { m, at };
  };
  const A = warp(i), B = k > 0 ? warp(j) : null;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w, v = (y + 0.5) / h;
      let va = 0, vb = 0;
      if (A) {
        let su = u, sv = v;
        if (now && A.at) { const r = A.at.s / Math.max(1e-6, now.s); su = A.at.cx + (u - now.cx) * r; sv = A.at.cy + (v - now.cy) * r; }
        va = bilinear(A.m, w, h, su * w - 0.5, sv * h - 0.5);
      }
      if (B) {
        let su = u, sv = v;
        if (now && B.at) { const r = B.at.s / Math.max(1e-6, now.s); su = B.at.cx + (u - now.cx) * r; sv = B.at.cy + (v - now.cy) * r; }
        vb = bilinear(B.m, w, h, su * w - 0.5, sv * h - 0.5);
      }
      const val = EDGE[Math.round(B ? va * (1 - k) + vb * k : va)];
      const o = (y * w + x) * 4;
      out[o] = val; out[o + 1] = val; out[o + 2] = val; out[o + 3] = 255;
    }
  }
  return { mask: out, w, h };
}

const rgbaOf = (m: { data: Uint8Array; w: number; h: number }) => {
  const out = new Uint8Array(m.w * m.h * 4);
  for (let i = 0; i < m.data.length; i++) { const v = EDGE[m.data[i]]; out[i * 4] = v; out[i * 4 + 1] = v; out[i * 4 + 2] = v; out[i * 4 + 3] = 255; }
  return out;
};

// ---------------------------------------------------------------- analysis

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Analyze a clip for its cutout (track + sample masks). Resolves true when the
 * masks are ready. Runs once per clip at a time.
 */
export function analyzeCutout(clipId: string): Promise<boolean> {
  const got = running.get(clipId);
  if (got) return got;
  const p = analyze(clipId).finally(() => running.delete(clipId));
  running.set(clipId, p);
  return p;
}

const latest = (id: string) => editor.get().project.clips.find((x) => x.id === id);

async function analyze(clipId: string): Promise<boolean> {
  let c = latest(clipId);
  if (!c || !cutoutOn(c) || !c.media) return false;
  const key = cutoutKey(c);
  const item = editor.get().media.find((m) => m.name === c!.media);
  if (!item) return false;
  setJob(clipId, { phase: 'model', progress: 0 });
  try {
    const s = await model();
    if (!s) throw new Error('The cutout model could not be loaded');
    const stale = () => { const n = latest(clipId); return !n || !cutoutOn(n) || cutoutKey(n) !== key; };

    if (c.kind === 'image') {
      // A photo: one mask, no tracking.
      const img = await loadImage(c.media!);
      const { w, h } = analysisSize(img.naturalWidth, img.naturalHeight, SEG_SIDE);
      input.draw(img, w, h);
      const m = segmentInput(s, c.cutout!.points, 'analyze:' + key);
      if (stale()) return false;
      sampleCache.set(key, { times: [0], masks: [m?.data ?? null], w: m?.w ?? 1, h: m?.h ?? 1 });
      commitTrack(clipId, key, []);
      return true;
    }

    const stab = c.stabilize !== 'off' && stabUrl(c) ? c.stabilize : null;
    const span = spanOf(c, item.duration);
    const fps = Math.min(60, Math.max(1, Math.round(item.fps || 30)));
    const anchor = c.cutout!.points.find((p) => p.add)!;
    const anchorT = Math.max(span.from, Math.min(span.to - 1 / fps, anchor.t));

    // 1. The object at the anchor frame: its mask's box is what we track.
    setJob(clipId, { phase: 'track', progress: 0 });
    const seg0 = analysisSize(item.width, item.height, SEG_SIDE);
    let anchorMask: { data: Uint8Array; w: number; h: number } | null = null;
    await readFrames({ media: c.media!, from: anchorT, dur: 1 / fps, fps, w: seg0.w, h: seg0.h, stab }, (_i, rgba) => {
      input.put(rgba, seg0.w, seg0.h);
      anchorMask = segmentInput(s, c!.cutout!.points.filter((p) => Math.abs(p.t - anchor.t) < 1.5 / fps), `anchor:${key}`);
    });
    // Track a patch of the object around the first click: whole-object boxes can be as big as the
    // frame (no room to search) and are mostly background around thin parts.
    const mb = maskBox(anchorMask);
    const bw = Math.min(mb.w, 0.28), bh = Math.min(mb.h, 0.28);
    const box = {
      cx: Math.max(bw / 2, Math.min(1 - bw / 2, Math.max(mb.cx - mb.w / 2 + bw / 2, Math.min(mb.cx + mb.w / 2 - bw / 2, anchor.x)))),
      cy: Math.max(bh / 2, Math.min(1 - bh / 2, Math.max(mb.cy - mb.h / 2 + bh / 2, Math.min(mb.cy + mb.h / 2 - bh / 2, anchor.y)))),
      w: bw, h: bh,
    };

    // 2. Track that box through every frame of the span (gray frames at TRACK_SIDE).
    const tr = analysisSize(item.width, item.height, TRACK_SIDE);
    const frames: Uint8Array[] = [];
    const total = Math.max(1, Math.round((span.to - span.from) * fps));
    await readFrames({ media: c.media!, from: span.from, dur: span.to - span.from, fps, w: tr.w, h: tr.h, stab }, async (i, rgba) => {
      frames.push(toGray(rgba, tr.w, tr.h));
      if (i % 15 === 0) { setJob(clipId, { phase: 'track', progress: 0.5 * (i / total) }); await sleep(0); }
    });
    if (stale()) return false;
    const n = frames.length;
    const a = Math.max(0, Math.min(n - 1, Math.round((anchorT - span.from) * fps)));
    const pts: [number, number, number][] = new Array(n);
    const bx = { cx: box.cx * tr.w, cy: box.cy * tr.h, w: Math.max(16, box.w * tr.w), h: Math.max(16, box.h * tr.h) };
    pts[a] = [bx.cx, bx.cy, 1];
    for (const dir of [1, -1]) {
      const tracker = new BoxTracker({ w: tr.w, h: tr.h, d: Float32Array.from(frames[a]) }, bx, true);
      for (let f = a + dir, step = 0; f >= 0 && f < n; f += dir, step++) {
        const r = tracker.step({ w: tr.w, h: tr.h, d: Float32Array.from(frames[f]) });
        pts[f] = [r.cx, r.cy, r.s];
        if (step % 10 === 0) { setJob(clipId, { phase: 'track', progress: 0.5 + 0.5 * (Math.abs(f - a) / n) }); await sleep(0); }
      }
    }
    frames.length = 0;
    const track: Track = pts.map((q, f) => ({ t: span.from + f / fps, p: [q[0] / tr.w, q[1] / tr.h, q[2]] }));
    smoothTrack(track);
    // Keep the clicks themselves exact: shift the track so it passes through the anchor box center.
    if (stale()) return false;

    // 3. Segment sample frames with the clicks moved along the track.
    const cut: ObjectCutout = { ...c.cutout!, track };
    // Read every source frame and segment every `step`-th: the server's fps filter would pick
    // frames up to half a sample late at a low rate, and the masks must match their moment exactly.
    const step = Math.max(1, Math.round(fps / SAMPLE_FPS));
    const times: number[] = [];
    const masks: (Uint8Array | null)[] = [];
    let mw = 1, mh = 1;
    const count = Math.max(1, Math.ceil(((span.to - span.from) * fps) / step));
    setJob(clipId, { phase: 'segment', progress: 0 });
    await readFrames({ media: c.media!, from: span.from, dur: span.to - span.from, fps, w: seg0.w, h: seg0.h, stab }, async (i, rgba) => {
      if (stale()) throw new Error('stale');
      if (i % step) return;
      const t = span.from + i / fps;
      input.put(rgba, seg0.w, seg0.h);
      const m = segmentInput(s, pointsAt(cut, t), `sample:${key}:${i}`);
      times.push(t);
      masks.push(m?.data ?? null);
      if (m) { mw = m.w; mh = m.h; }
      setJob(clipId, { phase: 'segment', progress: Math.min(1, times.length / count) });
      await sleep(0); // let the UI breathe between the (slow) model runs
    });
    if (stale()) return false;
    sampleCache.set(key, { times, masks, w: mw, h: mh });
    commitTrack(clipId, key, track);
    return true;
  } catch (err) {
    if ((err as Error).message === 'stale') return false;
    console.error('Cutout analysis failed', err);
    setJob(clipId, { phase: 'segment', progress: 0, error: (err as Error).message });
    return false;
  } finally {
    const j = jobs.get().map[clipId];
    if (j && !j.error) setJob(clipId, undefined);
    invalidate();
  }
}

/** Save the track in the clip (not an undo step: it's derived from the clicks). */
function commitTrack(clipId: string, key: string, track: Track) {
  updateProject((p) => ({
    ...p,
    clips: p.clips.map((x) => (x.id === clipId && x.cutout ? { ...x, cutout: { ...x.cutout, track: track.length ? track : undefined, trackKey: key } } : x)),
  }));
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

/** Box of a mask (0..1 coords), or a default box in the middle. */
function maskBox(m: { data: Uint8Array; w: number; h: number } | null) {
  if (!m) return { cx: 0.5, cy: 0.5, w: 0.3, h: 0.3 };
  let x0 = m.w, y0 = m.h, x1 = -1, y1 = -1;
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
    if (m.data[y * m.w + x] > 127) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return { cx: 0.5, cy: 0.5, w: 0.3, h: 0.3 };
  const pad = 0.08;
  const w = (x1 - x0 + 1) / m.w, h = (y1 - y0 + 1) / m.h;
  return { cx: (x0 + x1 + 1) / 2 / m.w, cy: (y0 + y1 + 1) / 2 / m.h, w: Math.min(1, w * (1 + pad)), h: Math.min(1, h * (1 + pad)) };
}

const images = new Map<string, Promise<HTMLImageElement>>();
function loadImage(name: string): Promise<HTMLImageElement> {
  let p = images.get(name);
  if (!p) {
    p = api.prepare(name).then(async ({ url }) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = url;
      await img.decode();
      return img;
    });
    images.set(name, p);
    p.catch(() => images.delete(name));
  }
  return p;
}

// ---------------------------------------------------------------- preview matte

const liveCache = new Map<string, { stamp: string }>();
let liveTimer = 0;

/** Source picture of a clip in the preview right now, with a stamp for its frame. */
function previewSource(c: Clip): { src: CanvasImageSource; w: number; h: number; stamp: string; t: number } | null {
  if (c.kind === 'video') {
    const el = elementFor(c.id);
    if (!(el instanceof HTMLVideoElement) || el.readyState < 2 || !el.videoWidth) return null;
    const t = sourceTimeAt(c, editor.get().time - c.start);
    return { src: el, w: el.videoWidth, h: el.videoHeight, stamp: `${el.currentSrc}|${el.currentTime.toFixed(3)}`, t };
  }
  if (c.kind === 'image' && c.media) {
    const img = stillImage(c.media);
    return img ? { src: img, w: img.naturalWidth, h: img.naturalHeight, stamp: 'img:' + c.media, t: 0 } : null;
  }
  return null;
}

const stills = new Map<string, HTMLImageElement | 'loading'>();
function stillImage(name: string): HTMLImageElement | null {
  const got = stills.get(name);
  if (got && got !== 'loading') return got;
  if (!got) {
    stills.set(name, 'loading');
    loadImage(name).then((img) => { stills.set(name, img); invalidate(); }).catch(() => stills.delete(name));
  }
  return null;
}

/** Segment the shown frame now (slow: ~1 s), for the paused preview and while picking. */
export async function liveMask(c: Clip): Promise<{ data: Uint8Array; w: number; h: number } | null> {
  const s = await model();
  const src = previewSource(c);
  if (!s || !src || !c.cutout) return null;
  const { w, h } = analysisSize(src.w, src.h, SEG_SIDE);
  input.draw(src.src, w, h);
  return segmentInput(s, pointsAt(c.cutout, src.t), 'live:' + src.stamp);
}

/**
 * Matte provider for clips with an object cutout (engine.setMatteProvider via
 * ai/index.ts). Uses the analysis when ready; otherwise segments the paused
 * frame live (debounced) and keeps the last mask while playing.
 */
export function previewObjectMatte(c: Clip, _sourceKey: string, r: Renderer): string | null {
  const key = 'matte:' + c.id;
  const have = r.hasTexture(key) ? key : null;
  if (segFailed) return have;
  const src = previewSource(c);
  if (!src) return have;
  const prev = liveCache.get(c.id);
  const stamp = `${src.stamp}|${c.cutout?.trackKey}|${ready(c) ? 1 : 0}|${cutoutKey(c)}`;
  if (have && prev?.stamp === stamp) return key;
  if (ready(c)) {
    const m = maskFromSamples(c, src.t);
    if (m) { r.uploadRaw(key, m.mask, m.w, m.h); liveCache.set(c.id, { stamp }); return key; }
  }
  // No analysis yet: a live mask of the paused frame, once the picture has settled.
  if (isPlaying() || picking.get().clip === c.id) return have;
  clearTimeout(liveTimer);
  liveTimer = window.setTimeout(async () => {
    const now = latest(c.id);
    if (!now || !cutoutOn(now) || isPlaying()) return;
    const m = await liveMask(now);
    if (!m) return;
    r.uploadRaw(key, rgbaOf(m), m.w, m.h);
    liveCache.set(c.id, { stamp });
    invalidate();
  }, 250);
  return have;
}

// ---------------------------------------------------------------- export matte

const exportCanvas = pixelCanvas();

/**
 * Matte for one decoded export frame (RGBA, top row first) of a clip with an
 * object cutout, at clip-local time `local`. Waits for the analysis if needed.
 */
export async function exportObjectMatte(c: Clip, rgba: Uint8Array, w: number, h: number, local: number) {
  if (!ready(c)) await analyzeCutout(c.id);
  const now = latest(c.id) ?? c;
  if (ready(now)) return maskFromSamples(now, c.kind === 'image' ? 0 : sourceTimeAt(now, local));
  // Fallback: segment this frame directly.
  const s = await model();
  if (!s || !now.cutout) return null;
  const big = exportCanvas.put(rgba, w, h);
  const { w: sw, h: sh } = analysisSize(w, h, SEG_SIDE);
  input.draw(big, sw, sh);
  const m = segmentInput(s, pointsAt(now.cutout, sourceTimeAt(now, local)), `export:${now.id}:${local}`);
  return m ? { mask: rgbaOf(m), w: m.w, h: m.h } : null;
}

// ---------------------------------------------------------------- picking

/** Click on the player while picking: source coords of the click. */
export async function addPoint(clipId: string, x: number, y: number, add: boolean) {
  const c = latest(clipId);
  if (!c || (c.kind !== 'video' && c.kind !== 'image')) return;
  const t = c.kind === 'video' ? sourceTimeAt(c, editor.get().time - c.start) : 0;
  const cut: ObjectCutout = c.cutout ?? { on: true, points: [] };
  // A click at another moment of a tracked clip is stored where it lands at the first click's moment.
  const point: CutoutPoint = { x, y, t, add };
  const next: ObjectCutout = { ...cut, on: true, points: [...cut.points, point] };
  setCutout(clipId, next);
  await refreshPickMask(clipId);
}

export function setCutout(clipId: string, cut: ObjectCutout) {
  updateClipCutout(clipId, cut);
}

function updateClipCutout(clipId: string, cut: ObjectCutout) {
  // Undoable edit of the clicks.
  updateClip(clipId, { cutout: cut }, `cutout:${clipId}:${cut.points.length}`);
}

/** Recompute the highlight shown while picking. */
export async function refreshPickMask(clipId: string) {
  picking.set({ busy: true });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); // let "Finding…" paint
  await sleep(30);
  const c = latest(clipId);
  const m = c && c.cutout?.points.some((p) => p.add) ? await liveMask(c) : null;
  if (picking.get().clip === clipId) picking.set({ busy: false, mask: m });
}

export function startPicking(clipId: string) {
  picking.set({ clip: clipId, mask: null, busy: false, mode: 'add' });
  const c = latest(clipId);
  if (c?.cutout?.points.length) refreshPickMask(clipId);
}

export function stopPicking() {
  const id = picking.get().clip;
  picking.set({ clip: null, mask: null, busy: false });
  if (id) { const c = latest(id); if (c && cutoutOn(c)) analyzeCutout(id); }
  invalidate();
}

// Start (or redo) the analysis whenever a clip's clicks/span change, except while it is being picked.
let lastClips: unknown = null;
editor.subscribe(() => {
  const s = editor.get();
  if (s.project.clips === lastClips) return;
  lastClips = s.project.clips;
  for (const c of s.project.clips) {
    if (!cutoutOn(c) || picking.get().clip === c.id || running.has(c.id) || jobs.get().map[c.id]?.error) continue;
    if (!ready(c)) analyzeCutout(c.id);
  }
});

/** Forget a failed analysis so it can run again. */
export function retryCutout(clipId: string) {
  setJob(clipId, undefined);
  analyzeCutout(clipId);
}
