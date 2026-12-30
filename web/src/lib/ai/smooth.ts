// Smooth slow motion (client side of server/smooth.js).
//
// A clip slowed below 1x with smooth = 'blend' | 'flow' needs a copy of its
// source span with in-between frames at `mult` times the source frame rate, so
// every output frame of the edit gets its own picture. This module works out
// the copy a clip needs, starts its render, polls its progress, and tells the
// engine (preview) and the exporter which file to read.

import { createStore, useStore } from '../store';
import { editor, rootProject, toast } from '../editor';
import { Clip, clipDur, remapped } from '../project';
import { stabUrl } from '../stabilize';
import { decodeList, shownAs } from '../inputs';
import { sourceSpan, speedAt, sourceTimeAt } from '../anim';

export interface SmoothStatus {
  state: 'none' | 'waiting' | 'running' | 'done' | 'error';
  progress: number;
  queued?: boolean; // running, but other copies are made first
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
const urlOf = (media: string, need: SmoothNeed) => `/api/media/${enc(media)}/smooth?${need.query}`;
/** Copies being made, to stop them once no clip needs them. */
const making = new Map<string, { media: string; need: SmoothNeed }>();
const dropped = new Set<string>();
/** Copies an export waits for, whatever happens to the edit. */
const held = new Map<string, number>();

/** Who needs a copy before the others: the playhead or an export (server/smooth.js). */
type Now = '' | '1' | 'export';

async function poll(media: string, need: SmoothNeed, now: Now) {
  if (polling.has(need.key)) return;
  polling.add(need.key);
  making.set(need.key, { media, need });
  const url = urlOf(media, need);
  const call = async (method: string, more = '') => {
    const res = await fetch(url + more, { method });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
    return body as SmoothStatus;
  };
  try {
    let st = await call('POST', now && `&now=${now}`);
    setStatus(need.key, st);
    while (st.state === 'running') {
      await new Promise((r) => setTimeout(r, 600));
      st = await call('GET');
      if (st.state === 'none' && !dropped.has(need.key)) st = await call('POST'); // stopped, and wanted again
      setStatus(need.key, st);
    }
    if (st.state === 'error') toast(`Couldn't make smooth slow motion for ${media}`);
  } catch (err) {
    setStatus(need.key, { state: 'error', progress: 0, error: (err as Error).message });
  } finally {
    polling.delete(need.key);
    making.delete(need.key);
  }
}

/** Start (or keep watching) the copy a clip needs. A stabilized clip waits for its steady copy first. */
export function ensureSmooth(c: Clip, now: Now = '') {
  const need = smoothNeed(c);
  if (!need || !c.media) return;
  dropped.delete(need.key);
  const st = store.get().map[need.key];
  if (st?.state === 'done' || st?.state === 'error' || st?.state === 'running') return;
  if (need.stab && !stabUrl(c)) { if (st?.state !== 'waiting') setStatus(need.key, { state: 'waiting', progress: 0 }); return; }
  poll(c.media, need, now);
}

/** Try a copy that failed again. */
export function retrySmooth(c: Clip) {
  const need = smoothNeed(c);
  if (!need) return;
  store.set((s) => { const map = { ...s.map }; delete map[need.key]; return { map }; });
  ensureSmooth(c);
}

let wanted = '';
/** The clips at the playhead: their copies are made before the others. */
export function wantNow(clips: Clip[]) {
  const open = clips.flatMap((c) => { const need = smoothNeed(c); return need && !['done', 'error'].includes(store.get().map[need.key]?.state ?? '') ? [{ c, need }] : []; });
  const key = open.map((x) => x.need.key).join();
  if (key === wanted) return;
  wanted = key;
  for (const { c, need } of open) first(c, need, '1');
}
function first(c: Clip, need: SmoothNeed, now: Now) {
  if (polling.has(need.key)) { dropped.delete(need.key); fetch(`${urlOf(c.media!, need)}&now=${now}`, { method: 'POST' }).catch(() => {}); } else ensureSmooth(c, now);
}

/** Stop making copies that no clip of the edit needs any more. */
function dropUnneeded() {
  const s = editor.get();
  if (!making.size || rootProject(s.project) !== s.project) return; // inside a compound clip the rest of the edit isn't seen
  const needed = new Set(held.keys());
  for (const { clip } of decodeList(s.project, s.media, true)) { const n = smoothNeed(clip); if (n) needed.add(n.key); }
  for (const [key, { media, need }] of making) {
    if (needed.has(key) || dropped.has(key)) continue;
    dropped.add(key);
    fetch(urlOf(media, need), { method: 'DELETE' }).catch(() => {});
  }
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

/** An export needs these copies: they go first and are not stopped when the edit changes. Returns how to let go. */
export function holdSmooth(clips: Clip[]): () => void {
  const needs = new Map<string, SmoothNeed>();
  for (const c of clips) {
    const need = smoothNeed(c);
    if (!need || needs.has(need.key)) continue;
    needs.set(need.key, need);
    held.set(need.key, (held.get(need.key) ?? 0) + 1);
    if (store.get().map[need.key]?.state !== 'done') first(c, need, 'export');
  }
  return () => { for (const k of needs.keys()) { const n = held.get(k)! - 1; if (n) held.set(k, n); else held.delete(k); } };
}

export const useSmoothMap = () => useStore(store, (s) => s.map);
export const smoothStore = store;

// Keep every clip's copy going when the edit changes (new speed, undo, restored session, stab finished).
let lastClips: Clip[] | null = null;
let lastStab: unknown = null;
let lastMedia: unknown = null;
let calm: ReturnType<typeof setTimeout> | undefined, tidy: ReturnType<typeof setTimeout> | undefined;
editor.subscribe(() => {
  const s = editor.get();
  if (s.project.clips === lastClips && s.stab === lastStab && s.media === lastMedia) return;
  lastClips = s.project.clips;
  lastStab = s.stab;
  lastMedia = s.media;
  clearTimeout(calm);
  clearTimeout(tidy);
  tidy = setTimeout(dropUnneeded, 1500);
  const slow = (list: Clip[]) => list.some((c) => c.smooth && c.smooth !== 'off');
  if (!slow(s.project.clips) && !Object.values(s.project.compounds ?? {}).some((q) => slow(q.clips))) return;
  // The clips that show and what shaders read: mattes and hidden sources too.
  const wants = () => { const e = editor.get(); return decodeList(e.project, e.media).map((x) => x.clip).filter((c) => c.smooth && c.smooth !== 'off'); };
  const clips = wants();
  for (const c of clips) if (!remapped(c)) ensureSmooth(c);
  // Time keys are dragged about: start when they have been left alone for a moment.
  if (clips.some(remapped)) calm = setTimeout(() => { for (const c of wants()) if (remapped(c)) ensureSmooth(c); }, 700);
});
