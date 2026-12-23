// Scope preferences (which scopes, where they dock, the exposure overlay) and
// the live frame feed: while any scope is on screen, each preview frame is
// read back small and asynchronously (at most ~14 times a second).

import { createStore, useStore } from '../store';
import * as engine from '../engine';
import { Renderer } from '../renderer';
import type { Frame, ScopeKind, WaveformMode } from './scopes';
import { scopeSummary } from './scopes';

export type ExposureOverlay = 'none' | 'falsecolor' | 'zebra';
export type ScopeDock = 'viewer' | 'panel';

export interface ScopePrefs {
  /** Scopes shown beside the player. */
  open: boolean;
  dock: ScopeDock;
  /** One or two scopes at once. */
  kinds: ScopeKind[];
  waveMode: WaveformMode;
  vecZoom: 1 | 2;
  overlay: ExposureOverlay;
  zebra: number; // percent luma
}

const KEY = 'qve.scopes';
const DEFAULTS: ScopePrefs = { open: false, dock: 'viewer', kinds: ['waveform', 'vectorscope'], waveMode: 'luma', vecZoom: 1, overlay: 'none', zebra: 95 };
function load(): ScopePrefs {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}'), overlay: 'none' }; } catch { return DEFAULTS; }
}

export const scopePrefs = createStore<ScopePrefs>(load());
export const useScopePrefs = <U>(sel: (s: ScopePrefs) => U) => useStore(scopePrefs, sel);

export function setScopePrefs(patch: Partial<ScopePrefs>) {
  scopePrefs.set(patch);
  const { overlay: _o, ...keep } = scopePrefs.get();
  try { localStorage.setItem(KEY, JSON.stringify(keep)); } catch { /* full */ }
  applyOverlay();
}

/** Toggle a scope; at most two are shown (the oldest gives way). */
export function toggleScopeKind(k: ScopeKind) {
  const cur = scopePrefs.get().kinds;
  if (cur.includes(k)) { if (cur.length > 1) setScopePrefs({ kinds: cur.filter((x) => x !== k) }); }
  else setScopePrefs({ kinds: [...cur, k].slice(-2) });
}

export function toggleScopes(open = !scopePrefs.get().open) {
  setScopePrefs({ open });
}

/** False color / zebra on the player (never exported). */
export function setExposureOverlay(overlay: ExposureOverlay, zebra?: number) {
  setScopePrefs({ overlay, ...(zebra !== undefined ? { zebra } : {}) });
}

function applyOverlay() {
  const p = scopePrefs.get();
  const mode = p.overlay === 'falsecolor' ? 1 : p.overlay === 'zebra' ? 2 : 0;
  const zebra = p.zebra / 100;
  if (Renderer.overlay.mode !== mode || Renderer.overlay.zebra !== zebra) {
    Renderer.overlay = { mode, zebra };
    engine.invalidate();
  }
}

// ---------------------------------------------------------------- frame feed

let latest: Frame | null = null;
const listeners = new Set<(f: Frame) => void>();
let lastReq = 0;
let pending: Renderer | null = null;
let raf = 0;
let trailing = 0;
const INTERVAL = 70;
const LONG = 384;

function deliver(f: Frame) {
  latest = f;
  listeners.forEach((fn) => fn(f));
}

function poll() {
  raf = 0;
  if (!pending) return;
  const got = pending.pollScope();
  if (got) { pending = null; deliver(got); return; }
  raf = requestAnimationFrame(poll);
}

function onDraw(r: Renderer) {
  if (!listeners.size) return;
  if (pending) { const got = pending.pollScope(); if (got) { pending = null; deliver(got); } }
  const now = performance.now();
  if (now - lastReq < INTERVAL || pending) {
    // Make sure the last frame of a change (paused editing) is measured too.
    clearTimeout(trailing);
    trailing = window.setTimeout(() => engine.invalidate(), INTERVAL);
    return;
  }
  const W = r.canvas.width, H = r.canvas.height;
  const k = Math.min(1, LONG / Math.max(W, H));
  if (r.requestScope(W * k, H * k)) {
    lastReq = now;
    pending = r;
    if (!raf) raf = requestAnimationFrame(poll);
  }
}

/** Receive scope frames while subscribed (the read-back runs only while someone listens). */
export function subscribeScopeFrame(fn: (f: Frame) => void): () => void {
  listeners.add(fn);
  Renderer.afterScreenDraw = onDraw;
  if (latest) fn(latest);
  engine.invalidate();
  return () => {
    listeners.delete(fn);
    if (!listeners.size) Renderer.afterScreenDraw = null;
  };
}

/** The last scope frame (null until a scope has been shown). */
export function getScopeFrame(): Frame | null {
  return latest;
}

/**
 * Measure the current preview frame now (for tools): waits for the next
 * read-back, then returns the scope numbers (luma levels, clipping, channel means, saturation).
 */
export function measurePreview(timeoutMs = 2000): Promise<ReturnType<typeof scopeSummary>> {
  return new Promise((resolve, reject) => {
    let sync = true; // the immediate call with the cached frame doesn't count
    const timer = setTimeout(() => { off(); reject(new Error('The player did not draw a frame')); }, timeoutMs);
    const off = subscribeScopeFrame((f) => {
      if (sync) return;
      clearTimeout(timer);
      queueMicrotask(off);
      resolve(scopeSummary(f));
    });
    sync = false;
    lastReq = 0;
  });
}

applyOverlay();
