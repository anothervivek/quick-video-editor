// Processed sound for the preview (rendered by server/audiofx.js): a clip with
// effects plays a copy of its audio run through the same filter chain the
// export uses (the export cuts the very same file). Only the window of the
// source the clip uses is processed, rounded out to 5 s steps.
//
// After an edit the new copy is rendered once the settings rest for a moment;
// until it is ready the previous copy keeps playing (or the original sound).

import { api, StabStatus } from './api';
import { editor } from './editor';
import { Clip, soundless } from './project';
import { clipSpec, Spec } from './audio/fx';

export interface FxCopy { url: string; from: number; len: number }
export interface FxRequest { media: string; spec: Spec; from: number; len: number; reverse: boolean; query: string; key: string }
type Status = StabStatus & { from?: number; len?: number };

const STEP = 5; // s
const DEBOUNCE = 450; // ms the settings must rest before a re-render
const status = new Map<string, Status>();
const polling = new Set<string>();
const listeners = new Set<() => void>();
const notify = () => { for (const fn of listeners) fn(); };

/** Subscribe to progress changes (for the Audio tab's status line). */
export function onFxProgress(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

const b64url = (s: string) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A clip's source window in the coordinates of the file it plays (the reversed copy runs backwards). */
export function sourceWindow(c: Clip, mediaDur: number): [number, number] {
  if (!c.reverse) return [c.in, c.out];
  const d = mediaDur || c.out;
  return [Math.max(0, d - c.out), Math.max(0, d - c.in)];
}

const memo = new WeakMap<Clip, { d: number; req: FxRequest | null }>();

/** What to process for a clip (spec + window), or null when it plays its own sound. */
export function fxRequest(c: Clip, mediaDur: number): FxRequest | null {
  const hit = memo.get(c);
  if (hit && hit.d === mediaDur) return hit.req;
  let req: FxRequest | null = null;
  const spec = soundless(c) ? null : clipSpec(c, mediaDur);
  if (spec && c.media) {
    const [a, b] = sourceWindow(c, mediaDur);
    const from = Math.max(0, Math.floor((a - 1) / STEP) * STEP);
    let to = Math.ceil((b + 1) / STEP) * STEP;
    if (mediaDur > 0) to = Math.min(to, Math.max(mediaDur, b));
    const len = +(Math.max(0.05, to - from)).toFixed(3);
    const query = `spec=${b64url(JSON.stringify(spec))}&from=${from}&len=${len}&reverse=${c.reverse ? 1 : 0}`;
    req = { media: c.media, spec, from, len, reverse: c.reverse, query, key: c.media + '?' + query };
  }
  memo.set(c, { d: mediaDur, req });
  return req;
}

async function poll(media: string, q: string) {
  const key = media + '?' + q;
  if (polling.has(key)) return;
  polling.add(key);
  try {
    let st: Status = await api.afxStart(media, q);
    status.set(key, st);
    notify();
    while (st.state === 'running') {
      await new Promise((r) => setTimeout(r, 300));
      st = await api.afxStatus(media, q);
      status.set(key, st);
      notify();
    }
  } catch (err) {
    status.set(key, { state: 'error', progress: 0, error: (err as Error).message });
    notify();
  } finally {
    polling.delete(key);
  }
}

const durOf = (c: Clip) => editor.get().media.find((m) => m.name === c.media)?.duration ?? 0;
const wanted = new Map<string, { key: string; since: number }>(); // clip id -> settings it waits for
const lastReady = new Map<string, FxCopy & { media: string; reverse: boolean }>(); // clip id -> copy it last played

/**
 * The processed sound for a clip whose element plays the reversed copy or not:
 * the copy for its current settings once ready, else the last copy it played,
 * else null (the clip's own sound). Asking starts the render after a short rest.
 */
export function fxUrl(c: Clip, reversed: boolean): FxCopy | null {
  if (c.reverse && !reversed) return null; // the reversed copy isn't ready: nothing to line up with
  const req = fxRequest(c, durOf(c));
  if (!req) { wanted.delete(c.id); return null; }
  const st = status.get(req.key);
  if (st?.state === 'done' && st.url) {
    const copy = { url: st.url, from: st.from ?? req.from, len: st.len ?? req.len };
    lastReady.set(c.id, { ...copy, media: req.media, reverse: req.reverse });
    return copy;
  }
  const now = performance.now();
  let w = wanted.get(c.id);
  if (!w || w.key !== req.key) { w = { key: req.key, since: now }; wanted.set(c.id, w); }
  const prev = lastReady.get(c.id);
  const stale = prev && prev.media === req.media && prev.reverse === req.reverse ? prev : null;
  // A clip that has nothing to play yet starts at once; edits wait until the settings rest.
  if ((!st || st.state === 'none') && (!stale || now - w.since >= DEBOUNCE)) poll(req.media, req.query);
  return stale;
}

/** Render state of a clip's processed sound (for the UI). */
export function fxProgress(c: Clip): { state: 'none' | 'running' | 'done' | 'error' | 'waiting'; progress: number; error?: string | null } {
  const req = fxRequest(c, durOf(c));
  if (!req) return { state: 'none', progress: 0 };
  const st = status.get(req.key);
  if (!st || st.state === 'none') return { state: 'waiting', progress: 0 };
  return { state: st.state, progress: st.progress, error: st.error };
}

/** Wait until a clip's processed copy exists (the export cuts from it). */
export async function ensureFx(c: Clip): Promise<FxRequest | null> {
  const req = fxRequest(c, durOf(c));
  if (!req) return null;
  for (;;) {
    // POST starts the render if needed and reports its state either way.
    const st: Status = await api.afxStart(req.media, req.query);
    status.set(req.key, st);
    notify();
    if (st.state === 'done') return req;
    if (st.state === 'error') throw new Error(`Audio effects on ${req.media}: ${st.error}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

let lastClips: Clip[] | null = null;
editor.subscribe(() => {
  const clips = editor.get().project.clips;
  if (clips === lastClips) return;
  lastClips = clips;
  // Start early so the sound is ready by the time the clip plays (reversed clips wait for their copy).
  for (const c of clips) if (!c.reverse) fxUrl(c, false);
});
// Settings that rested long enough get their render on the next check.
setInterval(() => {
  const clips = editor.get().project.clips;
  for (const c of clips) if (wanted.has(c.id) && !c.reverse) fxUrl(c, false);
}, 250);

/** Processed copies being rendered right now (for the Working chip). */
export function runningFx(): { key: string; media: string; progress: number }[] {
  return [...status].filter(([, st]) => st.state === 'running').map(([key, st]) => ({ key, media: key.slice(0, key.indexOf('?')), progress: st.progress }));
}
