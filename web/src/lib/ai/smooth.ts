// Smooth slow motion (client side of server/smooth.js).
//
// A clip slowed below 1x with smooth = 'blend' | 'flow' needs a copy of its
// source span with in-between frames at `mult` times the source frame rate, so
// every output frame of the edit gets its own picture. This module works out
// the copy a clip needs, starts its render, polls its progress, and tells the
// engine (preview) and the exporter which file to read.

import { createStore, useStore } from '../store';
import { editor, toast } from '../editor';
import { Clip, clipDur, remapped } from '../project';
import { ensureStab, stabKey, stabUrl } from '../stabilize';
import { pictures, shownAs } from '../inputs';
import { sourceSpan, speedAt, sourceTimeAt } from '../anim';

export interface SmoothStatus {
  state: 'none' | 'waiting' | 'running' | 'done' | 'error';
  progress: number;
  url?: string;
  offset?: number; // source time of the copy's time 0
  fps?: number; // copy frame rate
  error?: string | null;
}

export interface SmoothNeed {
  mode: 'blend' | 'flow';
  mult: number;
  from: number;
  to: number;
  stab: string | null;
  key: string; // status key
  query: string; // query string for the server
  frames: string; // `smooth` param for /api/frames: mode:mult:from:to
}

const store = createStore<{ map: Record<string, SmoothStatus> }>({ map: {} });

/** Slower than this counts as standing still: nothing to draw in between. */
const STILL = 0.02;

/** Slowest speed the clip plays at (while it moves). */
export function minSpeed(c: Clip): number {
  if (remapped(c)) {
    const dur = clipDur(c), n = Math.max(2, Math.ceil(dur * 60));
    let min = Infinity;
    for (let i = 0; i < n; i++) { const v = Math.abs(speedAt(c, (dur * i) / n)); if (v > STILL) min = Math.min(min, v); }
    return min;
  }
  if (c.curve && c.curve.length >= 2) return Math.max(0.01, Math.min(...c.curve.map((p) => p.y)));
  return Math.max(0.01, c.speed || 1);
}

/** Does the clip play slow enough that in-between frames help? (source frames per output frame < 1) */
export function canSmooth(c: Clip): boolean {
  if (c.kind !== 'video' || !c.media || c.freeze || c.reverse) return false;
  const s = editor.get();
  const item = s.media.find((m) => m.name === c.media);
  const srcFps = Math.min(120, item?.fps || 30);
  return minSpeed(c) * srcFps < (s.project.canvas.fps || 30) * 0.98;
}

/** The part of the source a clip shows, in its transitions too, and only what its compound clip shows of it. */
function shownSpan(c: Clip): { from: number; to: number } {
  const x = shownAs(editor.get().project, c);
  if (!x) return sourceSpan(c);
  const a = x.from - c.start, n = Math.max(2, Math.ceil((x.to - x.from) * (remapped(c) ? 60 : 4)));
  let from = Infinity, to = -Infinity;
  for (let i = 0; i <= n; i++) { const v = Math.max(0, sourceTimeAt(c, a + ((x.to - x.from) * i) / n)); from = Math.min(from, v); to = Math.max(to, v); }
  return { from, to };
}

/** The last answer for each clip: asked for several times a frame, and with time keyframes it walks the whole clip. */
const needs = new WeakMap<Clip, { project: unknown; media: unknown; need: SmoothNeed | null }>();

/** The copy a clip needs, or null if it needs none (off, not slowed, reversed...). */
export function smoothNeed(c: Clip): SmoothNeed | null {
  if (!c.smooth || c.smooth === 'off') return null;
  const { project, media } = editor.get(), had = needs.get(c);
  if (had && had.project === project && had.media === media) return had.need;
  const need = findNeed(c);
  needs.set(c, { project, media, need });
  return need;
}

function findNeed(c: Clip): SmoothNeed | null {
  if (!c.smooth || c.smooth === 'off' || !canSmooth(c)) return null;
  const s = editor.get();
  const item = s.media.find((m) => m.name === c.media);
  if (!item) return null;
  const srcFps = Math.min(120, item.fps || 30);
  const outFps = s.project.canvas.fps || 30;
  // Time keyframes ease to a stop: as many frames as can be read back (frame-stream.ts readRate).
  const most = remapped(c) ? Math.max(2, Math.min(10, Math.floor(240 / srcFps + 1e-3))) : 8;
  const mult = Math.max(2, Math.min(most, Math.ceil(outFps / (minSpeed(c) * srcFps) - 1e-3)));
  // Whole half-seconds around the used span, so small trims reuse the same copy.
  const { from: a, to: b } = shownSpan(c);
  const from = Math.max(0, Math.floor((a - 0.1) * 2) / 2);
  const to = Math.min(item.duration || b + 1, Math.ceil((b + 0.1) * 2) / 2);
  const stab = c.stabilize !== 'off' ? c.stabilize : null;
  const q = `mode=${c.smooth}&mult=${mult}&from=${from}&to=${to}${stab ? `&stab=${stab}` : ''}`;
  return { mode: c.smooth, mult, from, to, stab, key: `${c.media}|${q}`, query: q, frames: `${c.smooth}:${mult}:${from}:${to}` };
}

const setStatus = (key: string, st: SmoothStatus) => store.set((s) => ({ map: { ...s.map, [key]: st } }));
const polling = new Set<string>();
const enc = encodeURIComponent;

async function poll(media: string, need: SmoothNeed) {
  if (polling.has(need.key)) return;
  polling.add(need.key);
  const url = `/api/media/${enc(media)}/smooth?${need.query}`;
  const call = async (method: string) => {
    const res = await fetch(url, { method });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
    return body as SmoothStatus;
  };
  try {
    let st = await call('POST');
    setStatus(need.key, st);
    while (st.state === 'running') {
      await new Promise((r) => setTimeout(r, 600));
      st = await call('GET');
      setStatus(need.key, st);
    }
    if (st.state === 'error') toast(`Couldn't make smooth slow motion for ${media}`);
  } catch (err) {
    setStatus(need.key, { state: 'error', progress: 0, error: (err as Error).message });
  } finally {
    polling.delete(need.key);
  }
}

/** Start (or keep watching) the copy a clip needs. A stabilized clip waits for its steady copy first. */
export function ensureSmooth(c: Clip) {
  const need = smoothNeed(c);
  if (!need || !c.media) return;
  const st = store.get().map[need.key];
  if (st?.state === 'done' || st?.state === 'error' || st?.state === 'running') return;
  if (need.stab && !stabUrl(c)) { if (st?.state !== 'waiting') setStatus(need.key, { state: 'waiting', progress: 0 }); return; }
  poll(c.media, need);
}

/** Status of a clip's smooth copy, or null if it needs none. */
export function smoothOf(c: Clip, map = store.get().map): SmoothStatus | null {
  const need = smoothNeed(c);
  if (!need) return null;
  return map[need.key] ?? { state: 'none', progress: 0 };
}

/** The finished copy for a clip (url, offset, fps and the frames param), or null to use the normal source. */
export function smoothSource(c: Clip): { url: string; offset: number; fps: number; frames: string; stab: string | null } | null {
  const need = smoothNeed(c);
  if (!need) return null;
  const st = store.get().map[need.key];
  if (st?.state !== 'done' || !st.url) return null;
  return { url: st.url, offset: st.offset ?? need.from, fps: st.fps ?? 30, frames: need.frames, stab: need.stab };
}

/** Clips whose smooth copy isn't ready (the export waits for them). */
export function pendingSmooth(clips: Clip[]): Clip[] {
  return clips.filter((c) => { const st = smoothOf(c); return st !== null && st.state !== 'done' && st.state !== 'error'; });
}

/**
 * Resolves when every clip that wants in-between frames has them (making them if needed), and fails
 * when they can't be made: an export must not quietly show the plain frames.
 */
export async function smoothReady(clips: Clip[], report: (p: number) => void = () => {}, signal?: AbortSignal) {
  const want = clips.filter((c) => smoothNeed(c));
  for (;;) {
    if (signal?.aborted) throw new Error('canceled');
    for (const c of want) { ensureStab(c); ensureSmooth(c); }
    const all = want.map((c) => smoothOf(c)!);
    const i = all.findIndex((st) => st.state === 'error');
    const unsteady = want.find((c) => c.stabilize !== 'off' && editor.get().stab[stabKey(c.media!, c.stabilize)]?.state === 'error');
    if (i >= 0 || unsteady) throw new Error(`The in-between frames of “${(unsteady ?? want[i]).media}” could not be made. Try again, or turn smooth slow motion off, in the clip's Speed tab.`);
    if (all.every((st) => st.state === 'done')) return;
    report(all.reduce((n, st) => n + (st.state === 'done' ? 1 : st.progress), 0) / all.length);
    await new Promise((r) => setTimeout(r, 200));
  }
}

export const useSmoothMap = () => useStore(store, (s) => s.map);
export const smoothStore = store;

// Keep every clip's copy going when the edit changes (new speed, undo, restored session, stab finished).
let lastClips: Clip[] | null = null;
let lastStab: unknown = null;
let lastMedia: unknown = null;
let calm: ReturnType<typeof setTimeout> | undefined;
editor.subscribe(() => {
  const s = editor.get();
  if (s.project.clips === lastClips && s.stab === lastStab && s.media === lastMedia) return;
  lastClips = s.project.clips;
  lastStab = s.stab;
  lastMedia = s.media;
  clearTimeout(calm);
  const slow = (list: Clip[]) => list.some((c) => c.smooth && c.smooth !== 'off');
  if (!slow(s.project.clips) && !Object.values(s.project.compounds ?? {}).some((q) => slow(q.clips))) return;
  const clips = pictures(s.project).map((x) => x.clip);
  for (const c of clips) if (c.smooth && c.smooth !== 'off' && !remapped(c)) ensureSmooth(c);
  // Time keys are dragged about: start when they have been left alone for a moment.
  if (clips.some((c) => c.smooth && c.smooth !== 'off' && remapped(c))) calm = setTimeout(() => { for (const { clip: c } of pictures(editor.get().project)) if (remapped(c)) ensureSmooth(c); }, 700);
});
