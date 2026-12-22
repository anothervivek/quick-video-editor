// Playback + compositing for the preview.
//
// A wall-clock master drives the timeline. Every video/audio clip gets its own
// hidden media element that is kept in sync with the clock (seeked when it
// drifts), and its sound runs through Web Audio so volume can exceed 100%.
// Each animation frame the visible layers are uploaded and composited by the
// Renderer.

import { api } from './api';
import { editor, toast, captureThumbSource } from './editor';
import { Clip, clipEnd, fadeAt, hasSource, projectDuration, visibleAt } from './project';
import { clipBox, renderTextCanvas } from './layout';
import type { DrawLayer, Renderer } from './renderer';
import { stabUrl } from './stabilize';

const PREVIEW_MAX = 1920; // longest preview side, device px

interface Slot {
  clip: string;
  src: string; // what the element plays: the media file, or its stabilized copy
  el: HTMLMediaElement;
  gain: GainNode | null;
}

let renderer: Renderer | null = null;
const slots = new Map<string, Slot>();
const urls = new Map<string, string | Promise<string | null>>();
const images = new Map<string, HTMLImageElement>();
const textHashes = new Map<string, string>();
let audioCtx: AudioContext | null = null;
let raf = 0;
let dirty = true;
let thumbTaken = false;
const clock = { playing: false, base: 0, t0: 0 };

const host = document.createElement('div');
host.className = 'media-host';
document.body.appendChild(host);

// ---------------------------------------------------------------- lifecycle

export function attach(r: Renderer) {
  renderer = r;
  dirty = true;
  cancelAnimationFrame(raf);
  const loop = (now: number) => { tick(now); raf = requestAnimationFrame(loop); };
  raf = requestAnimationFrame(loop);
}

export function detach() {
  cancelAnimationFrame(raf);
  renderer = null;
}

/** Something changed that needs a redraw (grade, geometry, layers). */
export function invalidate() {
  dirty = true;
}

editor.subscribe(() => { dirty = true; });

// ---------------------------------------------------------------- transport

export function isPlaying() {
  return clock.playing;
}

export function play() {
  ensureAudio();
  const s = editor.get();
  const dur = projectDuration(s.project);
  if (dur <= 0) return;
  let t = s.time;
  if (t >= dur - 0.02) t = 0;
  Object.assign(clock, { playing: true, base: t, t0: performance.now() });
  editor.set({ playing: true, time: t });
}

export function pause() {
  clock.playing = false;
  for (const slot of slots.values()) slot.el.pause();
  editor.set({ playing: false });
}

/** Called after the store's time was changed by a seek. */
export function seeked(t: number) {
  if (clock.playing) Object.assign(clock, { base: t, t0: performance.now() });
  dirty = true;
}

/** The first video element under the playhead (for LUT thumbnails). */
export function activeVideo(): HTMLVideoElement | null {
  const s = editor.get();
  for (const c of visibleAt(s.project, s.time).reverse()) {
    const el = slots.get(c.id)?.el;
    if (el instanceof HTMLVideoElement && el.readyState >= 2) return el;
  }
  return null;
}

// ---------------------------------------------------------------- media

function mediaUrl(name: string): string | null {
  const cached = urls.get(name);
  if (typeof cached === 'string') return cached;
  if (!cached) {
    editor.set((s) => ({ preparing: s.preparing + 1 }));
    urls.set(name, api.prepare(name)
      .then(({ url }) => { urls.set(name, url); dirty = true; return url; })
      .catch((err) => { toast(`${name}: ${(err as Error).message}`); return null; })
      .finally(() => editor.set((s) => ({ preparing: Math.max(0, s.preparing - 1) }))));
  }
  return null;
}

function ensureAudio() {
  if (!audioCtx) {
    try {
      audioCtx = new AudioContext();
    } catch {
      return;
    }
    for (const slot of slots.values()) connect(slot);
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
}

function connect(slot: Slot) {
  if (!audioCtx || slot.gain) return;
  const gain = audioCtx.createGain();
  audioCtx.createMediaElementSource(slot.el).connect(gain).connect(audioCtx.destination);
  slot.gain = gain;
}

function slotFor(c: Clip): Slot | null {
  // Stabilized clips play their steadied copy once it's rendered, the original until then.
  const steady = c.kind === 'video' ? stabUrl(c) : null;
  const src = steady ?? 'media:' + c.media;
  const existing = slots.get(c.id);
  if (existing && existing.src === src) return existing;
  const url = steady ?? mediaUrl(c.media!);
  if (!url) return existing ?? null;
  if (existing) dispose(existing);
  const el = document.createElement(c.kind === 'video' ? 'video' : 'audio');
  el.preload = 'auto';
  el.crossOrigin = 'anonymous';
  if (el instanceof HTMLVideoElement) el.playsInline = true;
  el.src = url;
  el.addEventListener('seeked', () => { dirty = true; });
  el.addEventListener('loadeddata', () => { dirty = true; });
  host.appendChild(el);
  const slot: Slot = { clip: c.id, src, el, gain: null };
  connect(slot);
  slots.set(c.id, slot);
  return slot;
}

function dispose(slot: Slot) {
  slot.el.pause();
  slot.el.removeAttribute('src');
  slot.el.load();
  slot.el.remove();
  slot.gain?.disconnect();
  slots.delete(slot.clip);
  renderer?.dropTexture(slot.clip);
}

function imageFor(name: string): HTMLImageElement | null {
  let img = images.get(name);
  if (!img) {
    const url = mediaUrl(name);
    if (!url) return null;
    img = new Image();
    img.onload = () => { dirty = true; };
    img.src = url;
    images.set(name, img);
  }
  return img.complete && img.naturalWidth ? img : null;
}

// ---------------------------------------------------------------- frame loop

function tick(now: number) {
  const s = editor.get();
  const p = s.project;
  let t = s.time;

  if (clock.playing) {
    const dur = projectDuration(p);
    t = clock.base + (now - clock.t0) / 1000;
    if (t >= dur) {
      if (s.loop && dur > 0) { t = 0; Object.assign(clock, { base: 0, t0: now }); }
      else { t = dur; pause(); }
    }
    editor.set({ time: t });
  }

  sync(t);
  if ((clock.playing || dirty) && renderer) {
    dirty = false;
    render(t);
  }
}

/** Keep every media element where the timeline says it should be. */
function sync(t: number) {
  const s = editor.get();
  const p = s.project;
  const fps = p.canvas.fps || 30;
  const live = new Set<string>();
  const trackOf = new Map(p.tracks.map((tr) => [tr.id, tr]));

  for (const c of p.clips) {
    if (!hasSource(c) || !c.media) continue;
    live.add(c.id);
    const end = clipEnd(c);
    const active = t >= c.start && t < end;
    const upcoming = !active && clock.playing && c.start > t && c.start - t < 1.5;
    const slot = slots.get(c.id);
    if (!active && !upcoming) {
      if (slot && !slot.el.paused) slot.el.pause();
      continue;
    }
    const sl = slotFor(c);
    if (!sl) continue;
    const el = sl.el;
    if (active) {
      const target = c.in + (t - c.start);
      if (clock.playing) {
        if (el.paused) {
          if (Math.abs(el.currentTime - target) > 0.05) el.currentTime = target;
          el.play().catch(() => {});
        } else if (Math.abs(el.currentTime - target) > 0.3) {
          el.currentTime = target;
        }
      } else {
        if (!el.paused) el.pause();
        if (!el.seeking && Math.abs(el.currentTime - target) > 0.5 / fps) el.currentTime = target;
      }
      const track = trackOf.get(c.track);
      const g = s.previewMuted || track?.muted ? 0 : (c.volume / 100) * fadeAt(c, t);
      if (sl.gain) { sl.gain.gain.value = g; el.volume = 1; }
      else el.volume = Math.min(1, g);
    } else {
      // Pre-roll: park the next clip on its first frame so the cut is clean.
      if (!el.paused) el.pause();
      if (!el.seeking && Math.abs(el.currentTime - c.in) > 0.05) el.currentTime = c.in;
    }
  }
  for (const slot of [...slots.values()]) if (!live.has(slot.clip)) dispose(slot);
}

function render(t: number) {
  const r = renderer!;
  const s = editor.get();
  const p = s.project;
  r.setCanvas(p.canvas.w, p.canvas.h, PREVIEW_MAX, p.canvas.background);
  const layers: DrawLayer[] = [];
  const usedText = new Set<string>();

  for (const c of visibleAt(p, t)) {
    let key: string;
    if (c.kind === 'video') {
      const el = slots.get(c.id)?.el as HTMLVideoElement | undefined;
      if (el && el.readyState >= 2 && el.videoWidth) {
        r.upload(c.id, el, el.videoWidth, el.videoHeight);
        if (!thumbTaken) { thumbTaken = true; captureThumbSource(el); }
      }
      if (!r.hasTexture(c.id)) continue;
      key = c.id;
    } else if (c.kind === 'image') {
      key = 'img:' + c.media;
      if (!r.hasTexture(key)) {
        const img = imageFor(c.media!);
        if (!img) continue;
        r.upload(key, img, img.naturalWidth, img.naturalHeight);
      }
    } else {
      key = 'txt:' + c.id;
      usedText.add(key);
      const hash = JSON.stringify([c.text, p.canvas.w, p.canvas.h, r.scale]);
      if (textHashes.get(key) !== hash) {
        const cv = renderTextCanvas(c.text!, p.canvas, r.scale);
        r.upload(key, cv, cv.width, cv.height);
        textHashes.set(key, hash);
      }
    }
    layers.push({
      key,
      box: clipBox(c, p.canvas, s.media),
      opacity: (c.opacity / 100) * fadeAt(c, t),
      graded: c.graded,
      flipH: c.flipH,
      flipV: c.flipV,
    });
  }
  // Free text textures for clips that no longer exist.
  for (const key of r.textureKeys())
    if (key.startsWith('txt:') && !usedText.has(key) && !p.clips.some((c) => 'txt:' + c.id === key)) {
      r.dropTexture(key);
      textHashes.delete(key);
    }
  r.draw(layers);
}

/** Forget a media file's cached preview (after it was removed). */
export function forgetMedia(name: string) {
  urls.delete(name);
  images.delete(name);
  renderer?.dropTexture('img:' + name);
}
