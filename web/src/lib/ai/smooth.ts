// Smooth slow motion (client side of server/smooth.js).
//
// A clip slowed below 1x with smooth = 'blend' | 'flow' needs a copy of its
// source span with in-between frames at `mult` times the source frame rate, so
// every output frame of the edit gets its own picture. This module works out
// the copy a clip needs, starts its render, polls its progress, and tells the
// engine (preview) and the exporter which file to read.

import { createStore, useStore } from '../store';
import { editor, toast } from '../editor';
import type { Clip } from '../project';
import { stabUrl } from '../stabilize';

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

/** Slowest speed the clip plays at. */
export function minSpeed(c: Clip): number {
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

/** The copy a clip needs, or null if it needs none (off, not slowed, reversed...). */
export function smoothNeed(c: Clip): SmoothNeed | null {
  if (!c.smooth || c.smooth === 'off' || !canSmooth(c)) return null;
  const s = editor.get();
  const item = s.media.find((m) => m.name === c.media);
  if (!item) return null;
  const srcFps = Math.min(120, item.fps || 30);
  const outFps = s.project.canvas.fps || 30;
  const mult = Math.max(2, Math.min(8, Math.ceil(outFps / (minSpeed(c) * srcFps) - 1e-3)));
  // Whole half-seconds around the used span, so small trims reuse the same copy.
  const a = Math.min(c.in, c.out), b = Math.max(c.in, c.out);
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

export const useSmoothMap = () => useStore(store, (s) => s.map);
export const smoothStore = store;

// Keep every clip's copy going when the edit changes (new speed, undo, restored session, stab finished).
let lastClips: Clip[] | null = null;
let lastStab: unknown = null;
let lastMedia: unknown = null;
editor.subscribe(() => {
  const s = editor.get();
  if (s.project.clips === lastClips && s.stab === lastStab && s.media === lastMedia) return;
  lastClips = s.project.clips;
  lastStab = s.stab;
  lastMedia = s.media;
  for (const c of s.project.clips) if (c.smooth && c.smooth !== 'off') ensureSmooth(c);
});
