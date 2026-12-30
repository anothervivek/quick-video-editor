// Playback + compositing for the preview.
//
// A wall-clock master drives the timeline. Every video/audio clip gets its own
// hidden media element that is kept in sync with the clock (seeked when it
// drifts), and its sound runs through Web Audio so volume can exceed 100%.
// The visible layers are uploaded and composited by the Renderer when the time
// or the edit changes or a new picture arrives; a paused, untouched editor does
// nothing. Media elements exist only for clips at (or lately at) the playhead.

import { Lowering, measuring, playStats, record, startRun, weighs } from './playstats';
import { api, MediaItem } from './api';
import { editor, toast, getLut } from './editor';
import { Clip, Project, hasSource, projectDuration, remapped } from './project';
import type { Renderer } from './renderer';
import { stabUrl } from './stabilize';
import { revUrl } from './reverse';
import { fxUrl, onFxProgress, FxCopy } from './audiofx';
import { masterGain, previewLevels, trackGain } from './audio/mix';
import { forgetSound, lag, onLoaded, stopVoices, syncVoices } from './audio/voices';
import { masterClip } from './audio/master';
import './audio';
import { ensureSmooth, smoothSource, smoothStore, wantNow } from './ai/smooth';
import { FramePool, FrameSource, PoolFrame, lastFrame as endFrame, readRate } from './frame-stream';
import { proxyUrlFor } from './proxy';
import { TIE, sourceTimeAt, speedAt } from './anim';
import { ComposeState, SourceProvider, composeFrame, runupTimes, timing } from './compose';
import { decodeList, holdAt } from './inputs';
import { Sharer, shareOut } from './sharing';
import { Run, giveUp, openFrom, runAt, runsOf } from './prerender';
import { matteReady, needsMatte } from './matte';
import { effectDef, generatorDef, transitionDef } from './shader-defs';
import type { ShaderDef } from './shaders';
import type { Timed } from './timing';
import { settings } from './settings';
import { flattenProject } from './compound';
import { forgetModel, hurryModels, modelLoading, onModels } from './model3d';

let PREVIEW_MAX = 1920; // longest preview side, device px
let mayLower = false;
const lowering = new Lowering((k) => { playStats.set({ lowered: k }); invalidate(); });

/** Preview quality: the longest side of the preview render, device px. `lower`: smaller while playing if it can't keep up. */
export function setPreviewMax(px: number, lower = false) {
  px = Math.max(160, Math.round(px));
  if (px === PREVIEW_MAX && lower === mayLower) return;
  if (!lower) lowering.reset();
  PREVIEW_MAX = px;
  mayLower = lower;
  invalidate();
}
export function previewMax() {
  return PREVIEW_MAX;
}

/** Optional view-only change to the project before it is drawn (e.g. crop mode shows the uncropped clip). */
let previewOverride: ((p: Project) => Project) | null = null;
export function setPreviewOverride(fn: ((p: Project) => Project) | null) {
  previewOverride = fn;
  invalidate();
}

/** A media element's way into the mix: gain -> balance (left/right gains) -> its track's bus. */
interface Chain {
  el: HTMLMediaElement;
  gain: GainNode | null;
  l: GainNode | null;
  r: GainNode | null;
  out: AudioNode | null;
  bus: string | null; // track id it is routed to
  aim: number; // where a paused element was last sent
  asked: number; // when it was sent somewhere while playing (0: it has arrived)
  late: number; // s the last such jump took
}

interface Slot {
  o: Chain;
  clip: string;
  src: string; // what the element plays: the media file, its stabilized or reversed copy
  reversed: boolean; // element plays the reversed copy (its time = duration - source time)
  offset: number; // source time of the element's time 0 (smooth slow motion copies cover part of the source)
  fps: number; // frame rate of such a copy, 0 = the media's own
  /** Processed sound (effects) played instead of the element's own; it starts at `from` s of the source window. */
  snd: { o: Chain; src: string; from: number; len: number } | null;
  used: number; // the last sync() that needed it
}

/** A track's (or the master's) fader with a stereo meter tap. */
interface Bus { input: GainNode; meters: [AnalyserNode, AnalyserNode] }

/** Segmentation mattes for "remove background" (set by the AI module). */
let matteProvider: SourceProvider['matte'] | undefined;
export function setMatteProvider(fn: SourceProvider['matte']) {
  matteProvider = fn;
  invalidate();
}
export function getMatteProvider() {
  return matteProvider;
}

let renderer: Renderer | null = null;
const slots = new Map<string, Slot>();
const urls = new Map<string, string | Promise<string | null>>();
const images = new Map<string, HTMLImageElement>();
let audioCtx: AudioContext | null = null;
let master: Bus | null = null;
let softClip: ((p: Project) => void) | null = null;
const buses = new Map<string, Bus>();
// A 3D model arrived: draw it. One that can't be read says why.
onModels((name, error) => { if (error) toast(`${name}: ${error}`); invalidate(); });

let raf = 0;
let dirty = true; // something changed since the last picture
let used = 0; // counts sync() runs, for the least recently used elements

const PREROLL = 1.5; // s before a clip starts that its element is made and parked
const KEEP = 6; // elements kept after the playhead left their clip (stepping back is instant)
const KEEP_TEXTURES = 96 << 20; // bytes of textures kept after their last use
const HOLD_MS = 1000; // how long the last picture stays while the next clip's first one loads
const clock = { playing: false, base: 0, t0: 0, wait: 0, was: 0 }; // `wait`: when play was pressed, while the sound card starts

const host = document.createElement('div');
host.className = 'media-host';
document.body.appendChild(host);

// ---------------------------------------------------------------- lifecycle

export function attach(r: Renderer) {
  renderer = r;
  hurryModels(r, isPlaying);
  r.onRestored = () => { readyFor = ''; invalidate(); }; // the graphics card was reset: everything is uploaded again
  readyFor = '';
  invalidate();
}

export function detach() {
  cancelAnimationFrame(raf);
  raf = 0;
  if (renderer) renderer.onRestored = null;
  renderer = null;
}

// ---------------------------------------------------------------- ready before they are needed

let readyFor = '', readyTimer = 0, readyOf: Project | null = null;
/** Every effect the project uses is compiled in the background: none makes the first frame it shows in wait. */
function getReady(p: Project) {
  if (readyOf === p && readyFor) return;
  readyOf = p;
  const custom = new Set<ShaderDef>(), own = new Map<string, { kind: 'fx' | 'tr' | 'sys'; id: string }>();
  const add = (kind: 'fx' | 'tr' | 'sys', id: string | undefined, sh?: ShaderDef) => { if (sh) custom.add(sh); else if (id) own.set(`${kind}:${id}`, { kind, id }); };
  for (const c of [...p.clips, ...Object.values(p.compounds ?? {}).flatMap((s) => s.clips)]) {
    for (const e of c.effects ?? []) add('fx', e.id, effectDef(p, e.id)?.shader);
    if (c.kind === 'effect') add('fx', c.effect?.id, effectDef(p, c.effect?.id)?.shader);
    else if (c.kind === 'shader') { const sh = generatorDef(p, c.effect?.id)?.shader; if (sh) custom.add(sh); }
    if (c.transition) add('tr', c.transition.id, transitionDef(p, c.transition.id)?.shader);
  }
  if (own.size || custom.size) for (const id of ['copy', 'down', 'gauss', 'up', 'premul', 'sub', 'matte', 'enlarge']) own.set('sys:' + id, { kind: 'sys', id });
  const key = [...own.keys(), ...[...custom].map((d) => d.id + (d.glsl?.length ?? 0) + d.glsl)].sort().join();
  if (key === readyFor) return;
  readyFor = key || ' ';
  renderer!.prepare([...custom], [...own.values()]);
  clearTimeout(readyTimer);
  const step = () => { if (renderer && !renderer.ready()) readyTimer = window.setTimeout(step, 30); };
  readyTimer = window.setTimeout(step, 0);
}
/** Photos that come up soon go to the graphics card before their cut, one per frame. */
function picturesAhead(p: Project, media: MediaItem[], t: number) {
  const r = renderer;
  if (!r || r.lost) return;
  for (const x of decodeList(p, media)) {
    const c = x.clip;
    if (c.kind !== 'image' || !c.media || x.from <= t || x.from - t > PREROLL || r.hasTexture('img:' + c.media)) continue;
    const img = imageFor(c.media);
    if (img) { r.upload('img:' + c.media, img, img.naturalWidth, img.naturalHeight); return; }
  }
}

/** The frame loop runs while playing or while something is left to draw, and stops in between. */
function loop(now: number) {
  raf = 0;
  tick(now);
  if (renderer && !raf && (clock.playing || dirty)) raf = requestAnimationFrame(loop);
}

/** Something changed that needs a redraw (grade, geometry, layers). */
export function invalidate() {
  dirty = true;
  if (renderer && !raf) raf = requestAnimationFrame(loop);
}

editor.subscribe(invalidate);
// Copies a clip plays instead of its file (smooth slow motion, sound effects) and the proxy setting.
smoothStore.subscribe(invalidate);
settings.subscribe(invalidate);
onFxProgress(invalidate);
onLoaded(invalidate);
// Assets that load in the background (SVG stickers) need a redraw when they arrive.
window.addEventListener('qve:asset-loaded', invalidate);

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
  const now = performance.now();
  Object.assign(clock, { playing: true, base: t, t0: now, wait: audioCtx ? now : 0, was: audioCtx?.currentTime ?? 0 });
  editor.set({ playing: true, time: t });
  lastTick = 0;
  startRun();
  setTimeout(checkOutput, SILENT_MS, audioCtx, audioCtx?.currentTime);
  retryOutput(audioCtx);
}

/**
 * A computer without speakers or a sound card: the audio clock stands still, and every
 * video waits for it. Then the sound plays into nothing until there is a device.
 */
type SilentContext = AudioContext & { sinkId?: unknown; setSinkId?(id: string | { type: 'none' }): Promise<void> };
const SILENT_MS = 250;
const STUCK_MS = 2500; // a device there is but that doesn't start (asleep, or the system's sound hangs): longer than a slow one takes
let stuck = false; // the sound plays into nothing because of that
async function checkOutput(ctx: SilentContext | null, was?: number, last = false) {
  if (!ctx?.setSinkId || typeof ctx.sinkId === 'object' || !clock.playing || ctx.currentTime !== was) return;
  const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => null);
  if (!last && (!devices || devices.some((d) => d.kind === 'audiooutput'))) { setTimeout(checkOutput, STUCK_MS - SILENT_MS, ctx, was, true); return; }
  stuck = last;
  await ctx.setSinkId({ type: 'none' }).catch(() => {});
  if (last) toast("The sound output doesn't respond. Playing without sound until it does.");
  if (clock.playing) ctx.resume().catch(() => {});
}

/** Back to the device once a clock of its own runs on it. */
async function retryOutput(ctx: SilentContext | null) {
  if (!stuck || !ctx) return;
  stuck = false; // one try at a time
  const probe = new AudioContext();
  await new Promise((r) => setTimeout(r, 1000));
  const runs = probe.currentTime > 0.1;
  probe.close().catch(() => {});
  if (runs) await ctx.setSinkId!('').catch(() => {}); else stuck = typeof ctx.sinkId === 'object';
}
navigator.mediaDevices?.addEventListener('devicechange', () => {
  const ctx = audioCtx as SilentContext | null;
  if (typeof ctx?.sinkId === 'object') ctx.setSinkId!('').catch(() => {});
});

export function pause() {
  clock.playing = false;
  stopVoices(audioCtx);
  for (const slot of slots.values()) { slot.o.el.pause(); slot.snd?.o.el.pause(); }
  editor.set({ playing: false });
  lowering.reset(); // sharp again
}

let jumped = false; // the playhead was moved while playing: everything follows at once
/** Called after the store's time was changed by a seek. */
export function seeked(t: number) {
  if (clock.playing) { Object.assign(clock, { base: t, t0: performance.now(), wait: 0 }); jumped = true; }
  invalidate();
}

let hoverTime: number | null = null;
/** Show time `t` in the preview without moving the playhead (hover scrub); null goes back to the playhead. */
export function previewAt(t: number | null) {
  if (t === hoverTime) return;
  hoverTime = t;
  invalidate();
}

/** The first video element under the playhead (for LUT thumbnails). */
export function activeVideo(): HTMLVideoElement | null {
  const s = editor.get();
  for (const { clip } of timing(s.project).shown.filter((x) => s.time >= x.from && s.time < x.to).reverse()) {
    const el = slots.get(clip.id)?.o.el;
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
      .then(({ url }) => { urls.set(name, url); invalidate(); return url; })
      .catch((err) => { toast(`${name}: ${(err as Error).message}`); return null; })
      .finally(() => editor.set((s) => ({ preparing: Math.max(0, s.preparing - 1) }))));
  }
  return null;
}

function ensureAudio() {
  if (!audioCtx) {
    try {
      audioCtx = new AudioContext({ sampleRate: 48000 }); // the rate everything is mixed at
    } catch {
      return;
    }
    for (const slot of slots.values()) {
      const tr = editor.get().project.clips.find((c) => c.id === slot.clip)?.track ?? null;
      connect(slot.o, tr);
      if (slot.snd) connect(slot.snd.o, tr);
    }
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
}

function makeBus(ctx: AudioContext, dest: AudioNode): Bus {
  const input = ctx.createGain();
  const split = ctx.createChannelSplitter(2);
  const meters: [AnalyserNode, AnalyserNode] = [ctx.createAnalyser(), ctx.createAnalyser()];
  for (const m of meters) { m.fftSize = 1024; m.smoothingTimeConstant = 0; }
  input.connect(dest);
  input.connect(split);
  split.connect(meters[0], 0);
  split.connect(meters[1], 1);
  return { input, meters };
}

function masterBus(): Bus | null {
  if (!audioCtx) return null;
  if (!master) {
    // The meters show what comes out after the soft clip.
    const out = makeBus(audioCtx, audioCtx.destination);
    const input = audioCtx.createGain();
    softClip = masterClip(audioCtx, input, out.input);
    master = { input, meters: out.meters };
  }
  return master;
}

function busFor(track: string | null): Bus | null {
  const m = masterBus();
  if (!audioCtx || !m) return null;
  if (!track) return m;
  let b = buses.get(track);
  if (!b) { b = makeBus(audioCtx, m.input); buses.set(track, b); }
  return b;
}

/** Where the preview's sound goes (for recording it in tests). */
export const audioOut = () => (audioCtx && master ? { ctx: audioCtx, master: master.meters } : null);

/** Route an element into the mix (once), or move it to another track's bus. */
function connect(o: Chain, track: string | null) {
  if (!audioCtx) return;
  if (!o.gain) {
    const gain = audioCtx.createGain();
    // Mono sources are spread to both sides before the balance stage.
    const up = audioCtx.createGain();
    up.channelCount = 2;
    up.channelCountMode = 'explicit';
    up.channelInterpretation = 'speakers';
    const split = audioCtx.createChannelSplitter(2);
    const l = audioCtx.createGain(), r = audioCtx.createGain();
    const merge = audioCtx.createChannelMerger(2);
    audioCtx.createMediaElementSource(o.el).connect(gain).connect(up).connect(split);
    split.connect(l, 0);
    split.connect(r, 1);
    l.connect(merge, 0, 0);
    r.connect(merge, 0, 1);
    Object.assign(o, { gain, l, r, out: merge, bus: null });
  }
  if (o.bus !== track || !o.bus) {
    const bus = busFor(track);
    if (!bus || !o.out) return;
    o.out.disconnect();
    o.out.connect(bus.input);
    o.bus = track;
  }
}

/** Peak levels (linear, left and right) of the master or a track's bus right now, or null before sound started. */
const meterBuf = new Float32Array(1024);
const meterClock = { at: -1, since: 0 };
export function meterLevels(id: 'master' | string): [number, number] | null {
  const b = id === 'master' ? master : buses.get(id);
  if (!b || !audioCtx) return null;
  const out: [number, number] = [0, 0];
  // A clock that stands still (speakers that don't respond) leaves the last samples there: that is no sound.
  const now = performance.now();
  if (audioCtx.currentTime !== meterClock.at) Object.assign(meterClock, { at: audioCtx.currentTime, since: now });
  else if (now - meterClock.since > 300) return out;
  b.meters.forEach((m, i) => {
    m.getFloatTimeDomainData(meterBuf);
    let peak = 0;
    for (let k = 0; k < meterBuf.length; k++) { const v = Math.abs(meterBuf[k]); if (v > peak) peak = v; }
    out[i] = peak;
  });
  return out;
}

/**
 * Elements no clip uses now. Once an element was routed into the mix Chromium keeps it
 * for as long as the app runs, so they are used again (with their gains), never replaced.
 */
const spare: Record<'video' | 'audio', Chain[]> = { video: [], audio: [] };

/** An element playing `url`: a spare one, or a new one when all are in use. */
function take(kind: 'video' | 'audio', url: string, track: string | null): Chain {
  let o = spare[kind].pop();
  if (!o) {
    const el = document.createElement(kind);
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    el.addEventListener('loadeddata', invalidate);
    if (el instanceof HTMLVideoElement) { el.playsInline = true; watchFrames(el); }
    host.appendChild(el);
    const made: Chain = o = { el, gain: null, l: null, r: null, out: null, bus: null, aim: NaN, asked: 0, late: 0 };
    el.addEventListener('seeked', () => {
      if (made.asked) { made.late = Math.min(1.5, (performance.now() - made.asked) / 1000); made.asked = 0; }
      invalidate();
    });
  }
  o.el.src = url;
  connect(o, track);
  return o;
}

/** Stop an element, free its file and decoder, and keep the empty element for the next clip. */
function release(o: Chain) {
  const { el } = o;
  el.pause();
  el.removeAttribute('src');
  el.load(); // forgets the picture and position too
  el.playbackRate = 1;
  el.muted = false;
  Object.assign(o, { aim: NaN, asked: 0, late: 0 });
  if (o.gain) o.gain.gain.value = 0;
  o.out?.disconnect();
  o.bus = null;
  spare[el instanceof HTMLVideoElement ? 'video' : 'audio'].push(o);
}

/** The processed sound for a slot (made, swapped or dropped to match `copy`). */
function sndFor(slot: Slot, copy: FxCopy | null, track: string | null) {
  if (slot.snd && slot.snd.src !== copy?.url) { release(slot.snd.o); slot.snd = null; }
  if (slot.snd) connect(slot.snd.o, track);
  else if (copy) slot.snd = { o: take('audio', copy.url, track), src: copy.url, from: copy.from, len: copy.len };
  return slot.snd;
}

/** What a clip's element plays: `src` names it, `url` is missing while that isn't known yet. */
function playsFrom(c: Clip) {
  if (c.media?.startsWith('rendered:')) return { src: c.media, copy: c.media.slice(9), reversed: false, offset: 0, fps: 0 };
  // Reversed clips play their reversed copy; stabilized clips their steadied copy once rendered.
  // Smooth slow motion plays its copy with in-between frames once rendered.
  const rev = c.reverse ? revUrl(c) : null;
  const smooth = !rev && c.kind === 'video' ? smoothSource(c) : null;
  const steady = !rev && !smooth && c.kind === 'video' ? stabUrl(c) : null;
  // Big videos play a lighter preview proxy once it is made (lib/proxy.ts); exports use the original.
  const proxy = !rev && !smooth && !steady && c.kind === 'video' ? proxyUrlFor(c.media) : null;
  const copy = rev ?? smooth?.url ?? steady ?? proxy;
  return { src: copy ?? 'media:' + c.media, copy, reversed: !!rev, offset: smooth?.offset ?? 0, fps: smooth?.fps ?? 0 };
}

function slotFor(c: Clip): Slot | null {
  const { src, copy, ...how } = playsFrom(c);
  const existing = slots.get(c.id);
  if (existing && existing.src === src) return existing;
  const url = copy ?? mediaUrl(c.media!);
  if (!url) return existing ?? null;
  if (existing) dispose(existing);
  const slot: Slot = {
    o: take(c.kind === 'video' ? 'video' : 'audio', url, c.track),
    clip: c.id, src, ...how, snd: null, used,
  };
  slots.set(c.id, slot);
  return slot;
}

/** Draw when a playing video shows a new frame (between the project's own frames too). */
let fresh = false;
const frameTimes = new WeakMap<HTMLMediaElement, number>(); // where the picture on an element is from
const frameCounts = new WeakMap<HTMLMediaElement, number>(); // how many it has shown
function watchFrames(el: HTMLVideoElement) {
  const next = (_now: number, meta: { mediaTime: number }) => {
    fresh = true;
    frameTimes.set(el, meta.mediaTime);
    frameCounts.set(el, (frameCounts.get(el) ?? 0) + 1);
    if (!clock.playing) invalidate(); // the picture a seek landed on
    el.requestVideoFrameCallback(next);
  };
  el.requestVideoFrameCallback?.(next);
}

function dispose(slot: Slot) {
  release(slot.o);
  if (slot.snd) { release(slot.snd.o); slot.snd = null; }
  slots.delete(slot.clip);
  pooled.delete(slot.clip);
  aims.delete(slot.clip);
  held.delete(slot.clip);
  if (!follows.has(slot.clip)) renderer?.dropTexture(slot.clip);
}

function imageFor(name: string): HTMLImageElement | null {
  let img = images.get(name);
  if (!img) {
    const url = mediaUrl(name);
    if (!url) return null;
    if (images.size >= 40) images.delete(images.keys().next().value!); // the oldest: loaded again when it shows
    img = new Image();
    img.onload = invalidate;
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
    if (clock.wait) {
      // The sound card needs a moment to start. The clock waits for it, and for the way
      // to the speaker, so the very first sound is heard whole and in step with the picture.
      if (audioCtx && now - clock.wait < 300 && (audioCtx.state !== 'running' || audioCtx.currentTime === clock.was)) clock.t0 = now;
      else { clock.wait = 0; clock.t0 = now + (audioCtx ? lag(audioCtx) * 1000 + 10 : 0); }
    }
    t = Math.max(clock.base, clock.base + (now - clock.t0) / 1000);
    if (t >= dur) {
      if (s.loop && dur > 0) { t = 0; Object.assign(clock, { base: 0, t0: now, wait: 0 }); jumped = true; }
      else { t = dur; pause(); }
    }
    const was = dirty;
    editor.set({ time: t });
    dirty = was; // the clock moving is no change: see `frame` below
  } else if (hoverTime !== null) {
    t = hoverTime;
  }

  if (clock.playing) keepUp(t, now, p.canvas.fps || 30);
  if (!clock.playing && !dirty) return;
  // At the very end no clip shows any more: keep the last picture up, not an empty canvas.
  const end = projectDuration(p), one = 1 / (p.canvas.fps || 30);
  if (end > 0 && t >= end && t < end + one) t = Math.max(0, end - one);
  sync(t);
  jumped = false;
  if (!renderer || renderer.lost) return;
  getReady(p);
  if (clock.playing) picturesAhead(p, s.media, t);
  // While playing: once per project frame (what the export shows) and whenever a video has a new picture.
  const frame = Math.floor(t * (p.canvas.fps || 30) + 1e-6);
  if (!dirty && !fresh && frame === lastFrame) return;
  if (runs.length && drawRun(t, now)) { if (runSince) return; lastFrame = frame; dirty = false; fresh = false; return; }
  if (stillLoading(t, now)) { dirty = true; return; }
  wasRun = false;
  dirty = false;
  fresh = false;
  lastFrame = frame;
  render(t);
}
let lastFrame = -1;

let lastTick = 0;
/** Once per screen refresh while playing: is it smooth? */
function keepUp(t: number, now: number, fps: number) {
  if (lastTick && !clock.wait && mayLower && now - lastTick < 1000) lowering.frame(now - lastTick, fps);
  lastTick = now;
  const r = renderer;
  if (!r || clock.wait || !measuring()) return;
  let videos = 0, waiting = false;
  for (const sl of slots.values()) {
    const el = sl.o.el;
    if (sl.used !== used || !(el instanceof HTMLVideoElement) || el.paused) continue;
    videos++;
    if (el.seeking || el.readyState < 3) waiting = true;
  }
  record(t, now, fps, videos, waiting, `${r.canvas.width}×${r.canvas.height}`);
}

/** What plays from finished files now (lib/prerender.ts), and since when one of them has no picture yet. */
let runs: Run[] = [];
let runSince = 0, wasRun = false;
/** Show the finished file's picture at t. False: nothing there, draw live. */
function drawRun(t: number, now: number): boolean {
  const run = clock.playing ? runAt(runs, t) : undefined, r = renderer!;
  if (!run) { runSince = 0; return false; }
  const c = run.x.clip, el = slots.get(c.id)?.o.el as HTMLVideoElement | undefined, there = !!el && el.readyState >= 2 && !el.seeking;
  if (there) {
    preview.video(c, 0, r);
    const p = editor.get().project;
    r.setCanvas(p.canvas.w, p.canvas.h, Math.max(160, PREVIEW_MAX), p.canvas.background, PREVIEW_MAX);
    r.draw({ items: [{ type: 'layer', layer: { key: c.id, box: { cx: p.canvas.w / 2, cy: p.canvas.h / 2, w: p.canvas.w, h: p.canvas.h, rot: 0 }, opacity: 1, blend: 'normal', graded: false, flipH: false, flipV: false } }] }, true, true);
    runSince = 0;
  } else {
    // It is just starting: the last picture stays up a moment.
    runSince ||= now;
    dirty = true;
    if (el?.error || now - runSince > 1500) { giveUp(run.x); return false; }
  }
  return wasRun = true;
}

/** A picture at the playhead is about to arrive: keep the last frame a moment instead of flashing the background. */
let holdSince = 0;
function stillLoading(t: number, now: number): boolean {
  const r = renderer!;
  const missing = r.hasDrawn && decodeList(editor.get().project, editor.get().media).some(({ clip: c, from, to }) => {
    // After a finished file the clips' own pictures are from before it: wait for new ones.
    if (t < from || t >= to || !c.media) return false;
    if (c.kind === 'model') return !r.hasTexture('model:' + c.id) && modelLoading(c);
    if (c.kind === 'image') return !r.hasTexture('img:' + c.media) && !imageFor(c.media) && images.has(c.media);
    const el = slots.get(c.id)?.o.el;
    return c.kind === 'video' && !!el && !el.error && (wasRun ? el.readyState < 2 || el.seeking : !r.hasTexture(c.id) && el.readyState < 2);
  });
  if (!missing) { holdSince = 0; return false; }
  holdSince ||= now;
  return now - holdSince < HOLD_MS;
}

/** Ids of every clip of the project (inside compounds too), to drop what belonged to deleted ones. */
let idsOf: Project | null = null;
let ids = new Set<string>();

const flatById = new WeakMap<Project, Map<string, Clip>>();
function heardAs(flat: Project, c: Clip): Clip | undefined {
  let m = flatById.get(flat);
  if (!m) flatById.set(flat, (m = new Map(flat.clips.map((x) => [x.id, x]))));
  return m.get(c.id);
}

/** Keep every media element where the timeline says it should be. */
function sync(t: number) {
  const s = editor.get();
  // Clips inside compound clips play too (at timeline time); disabled clips don't.
  const p = flattenProject(s.project);
  const fps = p.canvas.fps || 30;
  used++;
  if (idsOf !== s.project) {
    idsOf = s.project;
    const read = decodeList(s.project, s.media, true).map((x) => x.clip.id); // clips only shaders read too
    ids = new Set([...s.project.clips.map((c) => c.id), ...p.clips.map((c) => c.id), ...read]);
    const plays = new Set([...p.clips.map((c) => c.id), ...read]);
    for (const slot of [...slots.values()]) if (!plays.has(slot.clip) && !slot.clip.startsWith('rnd:')) dispose(slot);
  }
  // Near the end of a looping edit the first clips get ready again.
  const wrap = clock.playing && s.loop ? projectDuration(p) - t : Infinity;
  // Audio clips play from memory where they can (lib/audio/voices.ts); elements play the rest.
  const sounding = clock.playing && !clock.wait;
  const voiced = syncVoices(p, t, sounding ? clock.base + (performance.now() - clock.t0) / 1000 : t, sounding, jumped, s.loop ? projectDuration(p) : Infinity,
    audioCtx ? { ctx: audioCtx, bus: (track) => busFor(track)?.input ?? null } : null);

  const share = sharing(s.project, s.media, p, t, wrap);
  runs = clock.playing && !previewOverride && renderer && renderer.split < 0 && !renderer.bypass ? runsOf(s) : [];
  const backwards: Parameters<typeof readAhead>[0] = [], here: Clip[] = [];
  for (const x of runs.length ? [...decodeList(s.project, s.media, true), ...runs.map((r) => r.x)] : decodeList(s.project, s.media, true)) {
    const c = x.clip;
    const heard = heardAs(p, c); // its sound: inside a compound clip cut to what that shows, at its volume
    // Where a finished file plays, a silent clip needs nothing until that ends.
    let from = x.from;
    if (runs.length && c.kind === 'video' && !c.id.startsWith('rnd:') && t < x.to && silent(c, x, heard, s.media)) {
      from = openFrom(runs, Math.max(t, x.from));
      if (from >= x.to - 1e-3) continue;
      if (from <= t) from = x.from;
    }
    let active = t >= from && t < x.to;
    const upcoming = !active && clock.playing && ((from > t && from - t < PREROLL) || wrap + from < PREROLL);
    if ((!active && !upcoming) || !hasSource(c) || voiced(c)) continue;
    if (active && c.smooth && c.smooth !== 'off') here.push(c);
    ensureSmooth(c); // in-between frames, should nothing have asked for them yet
    // It shows what another clip's player showed a moment ago, until that one goes.
    if (share) {
      const lead = share.at(active ? t : from).get(c.id);
      if (lead) {
        const local = holdAt(active ? t : from, x.hold) - c.start, lag = Math.max(0, lead.at(active ? t : from) - sourceTimeAt(c, local));
        if (active) follows.set(c.id, { lead: lead.c, local, lag });
        lags.set(lead.id, Math.max(lags.get(lead.id) ?? 0, lag));
        const alone = active && lead.to < x.to - 0.02 && lead.to - t < PREROLL && !share.at(lead.to + 1e-4).has(c.id);
        // What the player can't have shown before it started comes from the server.
        if (!active && lag > 0.02) poolFrame(c, s.media.find((m) => m.name === c.media), local, true);
        if (!alone) continue;
        active = false;
        from = lead.to + 1e-4;
      }
    }
    const sl = slotFor(c);
    if (!sl) continue;
    sl.used = used;
    const el = sl.o.el;
    const item = s.media.find((m) => m.name === c.media);
    const mediaDur = item?.duration || el.duration || 0;
    // A paused video aims half a source frame in: the nearest frame, as the export picks it.
    // On the edge between two frames it would mostly show the one before.
    const half = c.kind === 'video' ? (0.5 + TIE) / (sl.fps || item?.fps || fps) : 0;
    const toEl = (src: number) => {
      const v = sl.reversed ? mediaDur - src : src - sl.offset;
      return Math.max(0, mediaDur ? Math.min(mediaDur - (half || 0.5 / fps), v) : v);
    };
    const still = (at: number) => (mediaDur ? Math.min(mediaDur - half, at + half) : at + half);
    // Reversed but the reversed copy isn't ready: step through the original frame by frame.
    const at = holdAt(active ? t : from, x.hold); // read outside its own time: its first or last picture
    const scrubOnly = c.freeze || (c.reverse && !sl.reversed) || (active && at !== t);
    const local = at - c.start;
    const target = toEl(sourceTimeAt(c, local));
    connect(sl.o, c.track);
    // Processed sound plays in step with the element and takes over its audio once loaded.
    const snd = scrubOnly ? sndFor(sl, null, c.track) : sndFor(sl, fxUrl(heard ?? c, sl.reversed), c.track);
    const sndTarget = snd ? target + (sl.reversed ? 0 : sl.offset) - snd.from : 0; // fx copies run on source time, not the smooth copy's
    const sndReady = !!snd && snd.o.el.readyState >= 2 && sndTarget >= 0 && sndTarget < snd.len - 0.05;
    const drive = (o: Chain, rate: number, target: number, still: number) => {
      const m = o.el;
      if (Math.abs(m.playbackRate - rate) > 1e-3) m.playbackRate = rate;
      (m as HTMLMediaElement & { preservesPitch: boolean }).preservesPitch = c.preservePitch;
      if (clock.playing && !scrubOnly) {
        o.aim = NaN;
        if (m.paused) {
          if (Math.abs(m.currentTime - target) > 0.05) { m.currentTime = target; o.asked = performance.now(); }
          m.play().catch(() => {});
        } else if ((!m.seeking || jumped) && Math.abs(m.currentTime - target) > 0.3 * Math.max(1, rate)) {
          // One jump at a time, and as far ahead as the last one took: with a heavy file or a slow
          // computer the clock is somewhere else by the time the picture arrives.
          const ahead = target + o.late * rate;
          m.currentTime = jumped || !(ahead < m.duration - 0.1) ? target : ahead;
          o.asked = performance.now();
        }
      } else {
        if (!m.paused) m.pause();
        // Asked for once: a file that ends early never gets all the way there.
        if (!m.seeking && !(Math.abs(o.aim - still) < 1e-4)) { m.currentTime = still; o.aim = still; }
      }
    };
    const park = (o: Chain, target: number) => {
      const m = o.el;
      o.aim = NaN;
      if (!m.paused) m.pause();
      if (!m.seeking && Math.abs(m.currentTime - target) > 0.05) m.currentTime = target;
    };
    const setGain = (o: Chain, g: number, l: number, r: number) => {
      if (o.gain && o.l && o.r) { o.gain.gain.value = g; o.l.gain.value = l; o.r.gain.value = r; o.el.volume = 1; }
      else o.el.volume = Math.min(1, g * Math.max(l, r));
    };
    if (active && remapped(c)) {
      const speed = at === t ? speedAt(c, local) : 0;
      driveRemap(c, sl, local, speed, target, still(target), item);
      if (!clock.playing && speed < 0) backwards.push({ c, item, local });
      setGain(sl.o, 0, 1, 1); // time keyframes play without sound
    } else if (active) {
      const rate = Math.min(16, Math.max(0.0625, Math.abs(speedAt(c, local)) || 1));
      if (sl.o.el.muted) sl.o.el.muted = false; // it had time keyframes before
      drive(sl.o, rate, target, still(target));
      if (snd) {
        if (sndTarget >= 0 && sndTarget < snd.len) drive(snd.o, rate, sndTarget, sndTarget);
        else park(snd.o, 0);
      }
      const lv = c.freeze || x.input || !heard ? { gain: 0, l: 1, r: 1 } : previewLevels(p, heard, t);
      setGain(sl.o, sndReady ? 0 : lv.gain, lv.l, lv.r);
      if (snd) setGain(snd.o, sndReady ? lv.gain : 0, lv.l, lv.r);
    } else {
      // Pre-roll: park the next clip on its first frame so the cut is clean.
      park(sl.o, target);
      if (remapped(c) && !forward(speedAt(c, 0))) poolFrame(c, item, local, true);
      if (snd) park(snd.o, Math.max(0, sndTarget));
    }
  }
  readAhead(backwards);
  wantNow(here);
  trimLast();
  // Elements the playhead left: quiet, and only the latest few stay (each holds a decoder and its frames).
  const idle = [...slots.values()].filter((sl) => sl.used !== used);
  for (const sl of idle) {
    if (!sl.o.el.paused) sl.o.el.pause();
    if (sl.snd && !sl.snd.o.el.paused) sl.snd.o.el.pause();
  }
  if (idle.length > KEEP) idle.sort((a, b) => b.used - a.used).slice(KEEP).forEach(dispose);
  // Faders: tracks (mute / solo are applied per clip) and the master.
  for (const [id, bus] of buses) bus.input.gain.value = trackGain(p.tracks.find((tr) => tr.id === id));
  if (master) master.input.gain.value = s.previewMuted ? 0 : masterGain(p);
  softClip?.(p);
}

// ---------------------------------------------------------------- one player for many copies
//
// While playing, clips of the same video that run a little behind another one (lib/sharing.ts) have no element:
// they show the pictures of that one's from the graphics card. Paused, every clip shows its own exact frame.

interface Copyist extends Sharer { c: Clip }
const follows = new Map<string, { lead: Clip; local: number; lag: number }>();
const lags = new Map<string, number>(); // clips others follow, and how far behind the last of them is
interface Last { src: string; at: number; key: string }
let lasts: Last[] = []; // pictures shown a moment ago, by what they are from
const freeLasts: string[] = [];
let lastKeys = 0;
const LAST_SIDE = 960, LAST_MOST = 48;
/** Source time of a picture that a clip shows without an element of its own. */
const held = new Map<string, number>();

/** Nothing of a video clip is heard: its element only makes pictures. */
const silent = (c: Clip, x: Timed, heard: Clip | undefined, media: MediaItem[]) => remapped(c) || !!x.input || !heard || (!heard.volume && !heard.kf?.volume) || media.find((m) => m.name === c.media)?.hasAudio === false;

function sharing(project: Project, media: MediaItem[], flat: Project, t: number, wrap: number) {
  follows.clear();
  lags.clear();
  if (!clock.playing) return null;
  const groups = new Map<string, { x: Timed; s: Copyist }[]>();
  for (const x of decodeList(project, media, true)) {
    const c = x.clip;
    if (c.kind !== 'video' || !c.media || c.freeze || c.reverse) continue;
    if (!(t < x.to && x.from - t < 2 * PREROLL) && !(wrap + x.from < 2 * PREROLL)) continue;
    const { src, offset } = playsFrom(c), key = `${src}|${offset}`, heard = heardAs(flat, c);
    const one: Copyist = { id: c.id, c, to: x.to, at: (at) => sourceTimeAt(c, holdAt(at, x.hold) - c.start), can: silent(c, x, heard, media) && (!needsMatte(c) || matteReady(c)) };
    groups.set(key, [...(groups.get(key) ?? []), { x, s: one }]);
  }
  for (const [k, g] of groups) if (g.length < 2) groups.delete(k);
  if (!groups.size) return null;
  const made = new Map<number, Map<string, Copyist>>();
  /** Who follows whom at time `at`. */
  return { at(at: number) {
    let m = made.get(at);
    if (!m) {
      made.set(at, (m = new Map()));
      for (const g of groups.values()) for (const [id, lead] of shareOut(g.filter(({ x }) => at >= x.from && at < x.to).map((e) => e.s), at)) m.set(id, lead);
    }
    return m;
  } };
}

/** The leading clip's new picture is up: keep it for those behind. */
function keepLast(c: Clip, r: Renderer) {
  const lag = lags.get(c.id), at = pictureTime(c);
  if (!lag || lag < 0.02 || at === null) return;
  const { src } = playsFrom(c);
  if (lasts.some((l) => l.src === src && Math.abs(l.at - at) < 1e-3)) return;
  if (lasts.length >= LAST_MOST) freeLasts.push(lasts.shift()!.key);
  const key = freeLasts.pop() ?? 'last:' + lastKeys++;
  r.copyTexture(c.id, key, LAST_SIDE);
  lasts.push({ src, at, key });
}
/** Let go of what nobody will show any more. */
function trimLast() {
  if (!lasts.length && !freeLasts.length) return;
  if (!lags.size) { for (const k of [...lasts.map((l) => l.key), ...freeLasts]) renderer?.dropTexture(k); lasts = []; freeLasts.length = 0; return; }
  const now = new Map<string, [number, number][]>();
  for (const [id, lag] of lags) {
    const c = [...follows.values()].find((f) => f.lead.id === id)?.lead, at = c && pictureTime(c);
    if (!c || at === null || at === undefined) return; // not started yet
    const { src } = playsFrom(c);
    now.set(src, [...(now.get(src) ?? []), [at - lag - 0.2, at + 0.05]]);
  }
  lasts = lasts.filter((l) => { const keep = now.get(l.src)?.some(([a, b]) => l.at >= a && l.at <= b); if (!keep) freeLasts.push(l.key); return keep; });
}

function followPicture(c: Clip, f: { lead: Clip; local: number; lag: number }, r: Renderer): string | null {
  const item = editor.get().media.find((m) => m.name === c.media), one = 1 / (item?.fps || 30);
  const lead = preview.video(f.lead, 0, r), at = pictureTime(f.lead);
  // Behind the picture that is up, not behind the clock: a player is often a few frames off, and the distance has to be right.
  const own = at !== null ? at - f.lag : sourceTimeAt(c, f.local);
  if (lead && at !== null && f.lag <= 0.6 * one) { held.set(c.id, at); return lead; }
  const { src } = playsFrom(c);
  let best: Last | null = null;
  for (const l of lasts) if (l.src === src && r.hasTexture(l.key) && (!best || Math.abs(l.at - own) < Math.abs(best.at - own))) best = l;
  const show = (l: Last) => { held.set(c.id, l.at); return l.key; };
  if (best && Math.abs(best.at - own) < 1.6 * one * Math.max(1, speedAt(f.lead, f.local))) return show(best);
  const g = poolFrame(c, item, f.local, true);
  if (g) {
    if (pooled.get(c.id)?.f !== g || !r.hasTexture(c.id)) {
      if (g.yuv) r.uploadYuv(c.id, g.data, g.w, g.h, g.yuv); else r.uploadRaw(c.id, g.data, g.w, g.h);
      pooled.set(c.id, { f: g, at: own });
    }
    held.set(c.id, pooled.get(c.id)!.at);
    return c.id;
  }
  if (r.hasTexture(c.id)) return c.id;
  return best ? show(best) : lead;
}

/** The element's picture as the clip's texture; only when it is a new one. */
const uploads = new Map<string, { el: HTMLVideoElement; n: number }>();
function uploadVideo(c: Clip, el: HTMLVideoElement, r: Renderer) {
  const n = frameCounts.get(el) ?? 0, was = uploads.get(c.id);
  if (clock.playing && n && was?.el === el && was.n === n && r.hasTexture(c.id)) return;
  r.upload(c.id, el, el.videoWidth, el.videoHeight);
  uploads.set(c.id, { el, n });
  if (clock.playing) keepLast(c, r);
}

// ---------------------------------------------------------------- time keyframes
//
// Forward stretches play in the <video> element at the speed the keys ask for, nudged so it stays on the
// clock. It can't run backwards or crawl: there (and at a turn) the frames come decoded from the server
// (FramePool). Paused, the element shows the exact frame, as for every clip.

const pool = new FramePool(() => { fresh = true; if (!clock.playing && !readingAhead) invalidate(); });
// Paused where a clip runs backwards: once the playhead rests there its frames are read, so playing starts at once.
const REST_MS = 250;
let resting = '', restTimer = 0, readingAhead = false;
function readAhead(clips: { c: Clip; item: MediaItem | undefined; local: number }[]) {
  const key = clips.map((x) => `${x.c.id}@${x.local}`).join();
  if (key === resting) return;
  resting = key;
  clearTimeout(restTimer);
  readingAhead = false;
  if (key) restTimer = window.setTimeout(() => { readingAhead = true; for (const x of clips) poolFrame(x.c, x.item, x.local, true); }, REST_MS);
}
/** What was last uploaded for a clip from the pool, and where its element should be now. */
const pooled = new Map<string, { f: PoolFrame; at: number }>();
const aims = new Map<string, { at: number; tol: number; local: number; speed: number }>();
/** Where a playing element's clock last was, and since when. */
const clocks = new WeakMap<HTMLMediaElement, { at: number; since: number }>();
const POOL_SIDE = 960; // longest side of pool frames: they only show while playing

const forward = (speed: number) => speed >= 0.06 && speed <= 16;

function driveRemap(c: Clip, sl: Slot, local: number, speed: number, target: number, still: number, item: MediaItem | undefined) {
  const { o } = sl, m = o.el;
  if (!m.muted) m.muted = true; // silent: its clock needn't wait for the sound card
  const one = 1 / (sl.fps || item?.fps || 30);
  if (!clock.playing) {
    if (!m.paused) m.pause();
    if (!m.seeking && !(Math.abs(o.aim - still) < 1e-4)) { m.currentTime = still; o.aim = still; }
    aims.set(c.id, { at: still, tol: one / 2, local, speed: 0 });
    return;
  }
  if (forward(speed)) {
    o.aim = NaN;
    const off = target - m.currentTime;
    aims.set(c.id, { at: target, tol: Math.max(0.1, 0.12 * speed), local, speed });
    // Just started, an element's clock can stand still while its picture runs: nothing to steer by until it moves.
    const was = clocks.get(m), t = performance.now();
    if (!was || was.at !== m.currentTime || m.paused) clocks.set(m, { at: m.currentTime, since: t });
    const stuck = !!was && was.at === m.currentTime && t - was.since > 60;
    // The speed may change with every frame: a little faster or slower brings it back without a jump.
    const rate = Math.min(16, Math.max(0.0625, stuck ? speed : speed + Math.max(-speed / 2, Math.min(speed / 2 + 0.25, off * 3))));
    if (Math.abs(m.playbackRate - rate) > 0.01) m.playbackRate = rate;
    if (m.paused) {
      if (Math.abs(off) > one) { m.currentTime = target; o.asked = performance.now(); }
      m.play().catch(() => {});
    } else if ((!m.seeking || jumped) && Math.abs(off) > 0.25 * Math.max(1, speed)) {
      const ahead = target + o.late * speed;
      m.currentTime = jumped || !(ahead < m.duration - 0.1) ? target : ahead;
      o.asked = performance.now();
    }
    return;
  }
  // Backwards or still: the element waits where it plays on next, or on this frame.
  aims.set(c.id, { at: still, tol: one / 2, local, speed });
  if (!m.paused) m.pause();
  let next = still;
  if (Math.abs(speed) >= 0.02) for (let a = 0.05; a <= 1; a += 0.05) if (forward(speedAt(c, local + a))) { next = still + sourceTimeAt(c, local + a) - sourceTimeAt(c, local); break; }
  if (!m.seeking && !(Math.abs(o.aim - next) < 0.1 && next !== still) && !(Math.abs(o.aim - next) < one / 2)) { m.currentTime = Math.max(0, next); o.aim = next; }
}

/** The clip's frame at local time `local` from the pool; `read`: fetch it and the ones after it. */
function poolFrame(c: Clip, item: MediaItem | undefined, local: number, read: boolean): PoolFrame | null {
  if (!item?.width) return null;
  const copy = smoothSource(c), fps = readRate(item, copy), zero = copy?.offset ?? 0;
  const k = Math.min(1, POOL_SIDE / Math.max(item.width, item.height)), even = (n: number) => Math.max(2, Math.round((n * k) / 2) * 2);
  const query: FrameSource['query'] = { media: c.media!, yuv: 1 };
  if (copy) { query.smooth = copy.frames; if (copy.stab) query.stab = copy.stab; } else if (stabUrl(c)) query.stab = c.stabilize;
  return pool.get({ query, zero, fps, last: endFrame(item.duration, zero, fps), w: even(item.width), h: even(item.height) }, sourceTimeAt(c, local), speedAt(c, local), read);
}

function remapPicture(c: Clip, r: Renderer): string | null {
  const el = slots.get(c.id)?.o.el as HTMLVideoElement | undefined, aim = aims.get(c.id);
  if (el && aim && el.readyState >= 2 && el.videoWidth && !el.seeking && Math.abs(el.currentTime - Math.min(aim.at, el.duration)) <= aim.tol) {
    pooled.delete(c.id);
    uploadVideo(c, el, r);
  } else if (aim) {
    const f = poolFrame(c, editor.get().media.find((m) => m.name === c.media), aim.local, clock.playing);
    if (f && (pooled.get(c.id)?.f !== f || !r.hasTexture(c.id))) {
      if (f.yuv) r.uploadYuv(c.id, f.data, f.w, f.h, f.yuv); else r.uploadRaw(c.id, f.data, f.w, f.h);
      pooled.set(c.id, { f, at: sourceTimeAt(c, aim.local) });
    }
  }
  // Not there yet: the last picture stays up.
  return r.hasTexture(c.id) ? c.id : null;
}

const preview: SourceProvider = {
  video(c, _src, r) {
    const f = follows.get(c.id);
    if (f) return followPicture(c, f, r);
    held.delete(c.id);
    if (remapped(c)) return remapPicture(c, r);
    const el = slots.get(c.id)?.o.el as HTMLVideoElement | undefined;
    if (el && el.readyState >= 2 && el.videoWidth) {
      uploadVideo(c, el, r);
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

/** Source time of the picture that is up for a clip (for its cutout), or null when none is. */
export function pictureTime(c: Clip): number | null {
  const other = held.get(c.id);
  if (other !== undefined) return other;
  const read = pooled.get(c.id);
  if (read) return read.at;
  const sl = slots.get(c.id), el = sl?.o.el;
  if (!sl || !(el instanceof HTMLVideoElement) || el.readyState < 2) return null;
  const t = el.paused || el.seeking ? el.currentTime : frameTimes.get(el) ?? el.currentTime;
  if (!sl.reversed) return t + sl.offset;
  const item = editor.get().media.find((m) => m.name === c.media);
  return (item?.duration || el.duration) - (el.paused || el.seeking ? t : t + 0.5 / (item?.fps || 30));
}

/** The element showing a clip right now (for the AI matte module). */
export function elementFor(clipId: string): HTMLMediaElement | null {
  return slots.get(clipId)?.o.el ?? null;
}

let texturesOf: Project | null = null; // the project version the textures were last checked against

// ---------------------------------------------------------------- echoes while paused
//
// An effect that reads its own last picture needs the frames before this one. While playing they just were
// drawn; after a jump they are drawn first (runupTimes), with the exact video frames once those are read.

type Raw = { data: Uint8Array; w: number; h: number };
const wantKey = (c: Clip, src: number) => `${c.id}@${src.toFixed(4)}`;
/** The run-up drawn last: the memories of the renderer belong to this frame. `exact`: with its own video frames. */
let echo: { project: Project; frame: number; exact: boolean; frames?: Map<string, Raw> } | null = null;
let echoRead = 0; // the latest request

function drawEarlier(times: number[], t: number, p: Project, st: ComposeState, r: Renderer) {
  const frame = Math.floor(t * (p.canvas.fps || 30) + 1e-3);
  const have = echo?.project === p && echo.frame === frame ? echo.frames : undefined;
  if (echo?.project === p && !have) {
    if (echo.frame === frame) return; // the same picture again
    if (echo.frame === frame - 1 && echo.exact) { echo = { project: p, frame, exact: true }; return; } // one step on
  }
  const want = new Map<string, { clip: Clip; src: number }>();
  if (!have) {
    const dry = { ...st, dry: true };
    for (const at of times) composeFrame(at, dry, r, { video: (c, src) => { want.set(wantKey(c, src), { clip: c, src }); return 'dry'; }, image: () => 'dry' });
  }
  r.forgetFrames();
  const seen = new Map<string, string>();
  const provider: SourceProvider = {
    ...preview,
    video(c, src, rr) {
      const id = wantKey(c, src), f = have?.get(id), key = 'echo:' + c.id;
      if (!f) return preview.video(c, src, rr);
      if (seen.get(key) !== id) { rr.uploadRaw(key, f.data, f.w, f.h); seen.set(key, id); }
      return key;
    },
  };
  for (const at of times) r.draw(composeFrame(at, st, r, provider), false);
  for (const key of seen.keys()) r.dropTexture(key);
  echo = { project: p, frame, exact: !want.size };
  if (!want.size) return;
  const ask = ++echoRead;
  setTimeout(async () => {
    if (ask !== echoRead || clock.playing) return;
    const { fetchFrames } = await import('../components/viewer/snapshot');
    const frames = await fetchFrames(want, PREVIEW_MAX, () => ask === echoRead && !clock.playing).catch(() => null);
    if (!frames || ask !== echoRead || clock.playing || echo?.project !== p || echo.frame !== frame) return;
    echo.frames = frames;
    invalidate();
  }, 120);
}

function render(t: number) {
  const r = renderer!;
  const s = editor.get();
  const p = previewOverride ? previewOverride(s.project) : s.project;
  r.setCanvas(p.canvas.w, p.canvas.h, Math.max(160, PREVIEW_MAX * lowering.k), p.canvas.background, PREVIEW_MAX);
  r.setTransparent(p.canvas.bgMode === 'transparent'); // shown over a checkerboard (Viewer.css)
  const st: ComposeState = { project: p, media: s.media, getLut, gap: clock.playing ? 8 : 1 };
  const before = clock.playing ? [] : runupTimes(p, t);
  if (before.length) drawEarlier(before, t, p, st, r); else { echo = null; echoRead++; }
  const m = weighs(r.gl, clock.playing);
  r.meter = m;
  m?.start();
  r.draw(composeFrame(t, st, r, preview));
  m?.end();
  r.meter = null;
  // Free textures of clips that no longer exist (clips inside compounds included).
  if (texturesOf !== idsOf) {
    texturesOf = idsOf;
    for (const key of r.textureKeys()) {
      const id = key.startsWith('txt:') ? key.slice(4) : key.startsWith('matte:') ? key.slice(6) : key.startsWith('nest:') ? key.slice(5).split('>')[0] : key.startsWith('inp:') || key.startsWith('cut:') ? key.slice(4).split('>')[0] : key.startsWith('model:') ? key.slice(6).split('>')[0] : null;
      if (id && !ids.has(id)) r.dropTexture(key);
    }
  }
  r.trimTextures(KEEP_TEXTURES);
}

/** Forget a media file's cached preview (after it was removed). */
export function forgetMedia(name: string) {
  urls.delete(name);
  images.delete(name);
  forgetModel(name);
  forgetSound(name);
  renderer?.dropTexture('img:' + name);
}
