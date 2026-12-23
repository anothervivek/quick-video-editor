// Playback + compositing for the preview.
//
// A wall-clock master drives the timeline. Every video/audio clip gets its own
// hidden media element that is kept in sync with the clock (seeked when it
// drifts), and its sound runs through Web Audio so volume can exceed 100%.
// Each animation frame the visible layers are uploaded and composited by the
// Renderer.

import { api } from './api';
import { editor, toast, captureThumbSource, getLut } from './editor';
import { Clip, Project, clipEnd, fadeAt, hasSource, projectDuration, transitionPads, visibleAt } from './project';
import type { Renderer } from './renderer';
import { stabUrl } from './stabilize';
import { revUrl } from './reverse';
import { fxUrl } from './audiofx';
import { smoothSource } from './ai/smooth';
import { proxyUrlFor } from './proxy';
import { applyKeyframes, sourceTimeAt, speedAt } from './anim';
import { SourceProvider, composeFrame } from './compose';

let PREVIEW_MAX = 1920; // longest preview side, device px

/** Preview quality: the longest side of the preview render, device px. */
export function setPreviewMax(px: number) {
  PREVIEW_MAX = Math.max(160, Math.round(px));
  dirty = true;
}
export function previewMax() {
  return PREVIEW_MAX;
}

/** Optional view-only change to the project before it is drawn (e.g. crop mode shows the uncropped clip). */
let previewOverride: ((p: Project) => Project) | null = null;
export function setPreviewOverride(fn: ((p: Project) => Project) | null) {
  previewOverride = fn;
  dirty = true;
}

interface Slot {
  clip: string;
  src: string; // what the element plays: the media file, its stabilized or reversed copy
  reversed: boolean; // element plays the reversed copy (its time = duration - source time)
  offset: number; // source time of the element's time 0 (smooth slow motion copies cover part of the source)
  el: HTMLMediaElement;
  gain: GainNode | null;
  /** Processed sound (noise reduction / voice effect) played instead of the element's own. */
  snd: { src: string; el: HTMLAudioElement; gain: GainNode | null } | null;
}

/** Segmentation mattes for "remove background" (set by the AI module). */
let matteProvider: SourceProvider['matte'] | undefined;
export function setMatteProvider(fn: SourceProvider['matte']) {
  matteProvider = fn;
  dirty = true;
}
export function getMatteProvider() {
  return matteProvider;
}

let renderer: Renderer | null = null;
const slots = new Map<string, Slot>();
const urls = new Map<string, string | Promise<string | null>>();
const images = new Map<string, HTMLImageElement>();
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
// Assets that load in the background (SVG stickers) need a redraw when they arrive.
window.addEventListener('qve:asset-loaded', () => { dirty = true; });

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
  for (const slot of slots.values()) { slot.el.pause(); slot.snd?.el.pause(); }
  editor.set({ playing: false });
}

/** Called after the store's time was changed by a seek. */
export function seeked(t: number) {
  if (clock.playing) Object.assign(clock, { base: t, t0: performance.now() });
  dirty = true;
}

let hoverTime: number | null = null;
/** Show time `t` in the preview without moving the playhead (hover scrub); null goes back to the playhead. */
export function previewAt(t: number | null) {
  if (t === hoverTime) return;
  hoverTime = t;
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
    for (const slot of slots.values()) { connect(slot); if (slot.snd) connect(slot.snd); }
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
}

function connect(slot: { el: HTMLMediaElement; gain: GainNode | null }) {
  if (!audioCtx || slot.gain) return;
  const gain = audioCtx.createGain();
  audioCtx.createMediaElementSource(slot.el).connect(gain).connect(audioCtx.destination);
  slot.gain = gain;
}

/** The processed-sound element for a slot (made, swapped or dropped to match `url`). */
function sndFor(slot: Slot, url: string | null) {
  if (slot.snd && slot.snd.src !== url) {
    disposeEl(slot.snd.el);
    slot.snd.gain?.disconnect();
    slot.snd = null;
  }
  if (!url || slot.snd) return slot.snd;
  const el = document.createElement('audio');
  el.preload = 'auto';
  el.crossOrigin = 'anonymous';
  el.src = url;
  host.appendChild(el);
  slot.snd = { src: url, el, gain: null };
  connect(slot.snd);
  return slot.snd;
}

function disposeEl(el: HTMLMediaElement) {
  el.pause();
  el.removeAttribute('src');
  el.load();
  el.remove();
}

function slotFor(c: Clip): Slot | null {
  // Reversed clips play their reversed copy; stabilized clips their steadied copy once rendered.
  // Smooth slow motion plays its copy with in-between frames once rendered.
  const rev = c.reverse ? revUrl(c) : null;
  const smooth = !rev && c.kind === 'video' ? smoothSource(c) : null;
  const steady = !rev && !smooth && c.kind === 'video' ? stabUrl(c) : null;
  // Big videos play a lighter preview proxy once it is made (lib/proxy.ts); exports use the original.
  const proxy = !rev && !smooth && !steady && c.kind === 'video' ? proxyUrlFor(c.media) : null;
  const src = rev ?? smooth?.url ?? steady ?? proxy ?? 'media:' + c.media;
  const existing = slots.get(c.id);
  if (existing && existing.src === src) return existing;
  const url = rev ?? smooth?.url ?? steady ?? proxy ?? mediaUrl(c.media!);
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
  const slot: Slot = { clip: c.id, src, reversed: !!rev, offset: smooth?.offset ?? 0, el, gain: null, snd: null };
  connect(slot);
  slots.set(c.id, slot);
  return slot;
}

function dispose(slot: Slot) {
  disposeEl(slot.el);
  slot.gain?.disconnect();
  if (slot.snd) { disposeEl(slot.snd.el); slot.snd.gain?.disconnect(); slot.snd = null; }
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
  } else if (hoverTime !== null) {
    t = hoverTime;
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
  const anyTransitions = p.clips.some((c) => c.transition);

  for (const c of p.clips) {
    if (!hasSource(c)) continue;
    live.add(c.id);
    const pad = anyTransitions ? transitionPads(p, c) : { before: 0, after: 0 };
    const end = clipEnd(c);
    const active = t >= c.start - pad.before && t < end + pad.after;
    const upcoming = !active && clock.playing && c.start - pad.before > t && c.start - pad.before - t < 1.5;
    const slot = slots.get(c.id);
    if (!active && !upcoming) {
      if (slot && !slot.el.paused) slot.el.pause();
      if (slot?.snd && !slot.snd.el.paused) slot.snd.el.pause();
      continue;
    }
    const sl = slotFor(c);
    if (!sl) continue;
    const el = sl.el;
    const mediaDur = s.media.find((m) => m.name === c.media)?.duration || el.duration || 0;
    const toEl = (src: number) => {
      const v = sl.reversed ? mediaDur - src : src - sl.offset;
      return Math.max(0, mediaDur ? Math.min(mediaDur - 0.5 / fps, v) : v);
    };
    // Reversed but the reversed copy isn't ready: step through the original frame by frame.
    const scrubOnly = c.freeze || (c.reverse && !sl.reversed);
    const local = active ? t - c.start : -pad.before;
    const target = toEl(sourceTimeAt(c, local));
    // Processed sound plays in step with the element and takes over its audio once loaded.
    const snd = scrubOnly ? sndFor(sl, null) : sndFor(sl, fxUrl(c, sl.reversed));
    const sndReady = !!snd && snd.el.readyState >= 2;
    const drive = (m: HTMLMediaElement, rate: number) => {
      if (Math.abs(m.playbackRate - rate) > 1e-3) m.playbackRate = rate;
      (m as HTMLMediaElement & { preservesPitch: boolean }).preservesPitch = c.preservePitch;
      if (clock.playing && !scrubOnly) {
        if (m.paused) {
          if (Math.abs(m.currentTime - target) > 0.05) m.currentTime = target;
          m.play().catch(() => {});
        } else if (Math.abs(m.currentTime - target) > 0.3 * Math.max(1, rate)) {
          m.currentTime = target;
        }
      } else {
        if (!m.paused) m.pause();
        // Half an output frame in the element's time (finer for slowed clips, so smooth slow motion steps frame by frame).
        if (!m.seeking && Math.abs(m.currentTime - target) > (0.5 / fps) * Math.min(1, rate)) m.currentTime = target;
      }
    };
    const park = (m: HTMLMediaElement) => {
      if (!m.paused) m.pause();
      if (!m.seeking && Math.abs(m.currentTime - target) > 0.05) m.currentTime = target;
    };
    const setGain = (o: { el: HTMLMediaElement; gain: GainNode | null }, g: number) => {
      if (o.gain) { o.gain.gain.value = g; o.el.volume = 1; }
      else o.el.volume = Math.min(1, g);
    };
    if (active) {
      const rate = Math.min(16, Math.max(0.0625, Math.abs(speedAt(c, local)) || 1));
      drive(el, rate);
      if (snd) drive(snd.el, rate);
      const track = trackOf.get(c.track);
      const inBody = t >= c.start && t < end;
      const vol = applyKeyframes(c, t - c.start).volume;
      const g = s.previewMuted || track?.muted || c.freeze || !inBody ? 0 : (vol / 100) * fadeAt(c, t);
      setGain(sl, sndReady ? 0 : g);
      if (snd) setGain(snd, sndReady ? g : 0);
    } else {
      // Pre-roll: park the next clip on its first frame so the cut is clean.
      park(el);
      if (snd) park(snd.el);
    }
  }
  for (const slot of [...slots.values()]) if (!live.has(slot.clip)) dispose(slot);
}

const preview: SourceProvider = {
  video(c, _src, r) {
    const el = slots.get(c.id)?.el as HTMLVideoElement | undefined;
    if (el && el.readyState >= 2 && el.videoWidth) {
      r.upload(c.id, el, el.videoWidth, el.videoHeight);
      if (!thumbTaken) { thumbTaken = true; captureThumbSource(el); }
    }
    return r.hasTexture(c.id) ? c.id : null;
  },
  image(name, r) {
    const key = 'img:' + name;
    if (!r.hasTexture(key)) {
      const img = imageFor(name);
      if (!img) return null;
      r.upload(key, img, img.naturalWidth, img.naturalHeight);
    }
    return key;
  },
  matte(c, key, r) {
    return matteProvider ? matteProvider(c, key, r) : null;
  },
};

/** The element showing a clip right now (for the AI matte module). */
export function elementFor(clipId: string): HTMLMediaElement | null {
  return slots.get(clipId)?.el ?? null;
}

function render(t: number) {
  const r = renderer!;
  const s = editor.get();
  const p = previewOverride ? previewOverride(s.project) : s.project;
  r.setCanvas(p.canvas.w, p.canvas.h, PREVIEW_MAX, p.canvas.background);
  const frame = composeFrame(t, { project: p, media: s.media, getLut }, r, preview);
  // Free textures of clips that no longer exist.
  const ids = new Set(p.clips.map((c) => c.id));
  for (const key of r.textureKeys()) {
    const id = key.startsWith('txt:') ? key.slice(4) : key.startsWith('matte:') ? key.slice(6) : null;
    if (id && !ids.has(id)) r.dropTexture(key);
  }
  r.draw(frame);
}

/** Forget a media file's cached preview (after it was removed). */
export function forgetMedia(name: string) {
  urls.delete(name);
  images.delete(name);
  renderer?.dropTexture('img:' + name);
}
