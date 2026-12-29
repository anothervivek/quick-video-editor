// The project at time t -> a FrameDesc for the Renderer. Shared by the preview
// (engine.ts) and the export (exporter.ts); only where source pictures come
// from differs (a SourceProvider).

import type { MediaItem } from './api';
import { DEFAULT_PARAMS, GradeParams, bakeGrade } from './grade';
import { Lut3D } from './lut';
import {
  Box, Clip, ClipAdjust, DEFAULT_ADJUST, EffectRef, Project, clipDur, clipEnd, fadeAt, fpsOf, isFilter, layerBox, transitionSpan,
} from './project';
import { animOffset, applyKeyframes, sourceTimeAt } from './anim';
import { fontStore } from './fonts';
import { activeWordAt, clipBox, rawSourceSize, renderTextCanvas } from './layout';
import { effectDef, generatorDef, transitionDef } from './shader-defs';
import { ShaderDef, shaderDefaults } from './shaders';
import type { InputRef } from './shaders';
import { fileClip, finder, holdAt, holdOf, inputsOf, matteClip } from './inputs';
import { sourceOf } from './sources';
import type { AnimOffset } from './animations';
import type { EffectPass, FrameBackground, FrameDesc, FrameItem, LayerDesc, Renderer, ShaderPass } from './renderer';
import { stickerCanvas } from './stickers';
import { cutoutOn, needsMatte } from './matte';
import { compoundView, playable } from './compound';

export interface SourceProvider {
  /** Upload the video frame for source time `src` (original media time) and return its texture key, or null if not ready. */
  video(c: Clip, src: number, r: Renderer): string | null;
  /** Upload an image file and return its texture key, or null. */
  image(name: string, r: Renderer): string | null;
  /** Optional segmentation matte for clips with removeBg (texture key, red = keep). */
  matte?(c: Clip, sourceKey: string, r: Renderer): string | null;
}

export interface ComposeState {
  project: Project;
  media: MediaItem[];
  getLut: (id: string | null) => Lut3D | null;
  /** Only find out which sources this frame needs: the provider is asked for all of them, nothing is drawn. */
  dry?: boolean;
  /** Frames that may be missing between two draws before an echo starts over: 1 (default) while frames are drawn in order, more while playing live. */
  gap?: number;
  /** Set by composeFrame. */
  scope?: Scope;
}

/** What the clips of one frame share while it is put together. */
interface Scope {
  now: number; // timeline time of the whole frame
  root: Project;
  find: (id: string) => Clip | undefined; // clips an InputRef can name
  path: string[]; // clips being read right now: one that reads itself gets nothing
  made: Map<string, string | null>; // inputs already drawn for this frame
}

// ---------------------------------------------------------------- clip LUTs (per-clip adjust)

const isDefaultAdjust = (a: ClipAdjust) => JSON.stringify(a) === JSON.stringify(DEFAULT_ADJUST);
const lutCache = new Map<string, Lut3D>();

export function adjustParams(a: ClipAdjust): GradeParams {
  const d = DEFAULT_PARAMS;
  return {
    ...d,
    lut: { id: a.lut.id, intensity: a.lut.intensity, order: 'before' },
    light: { ...d.light, exposure: a.exposure, brightness: a.brightness, contrast: a.contrast, highlights: a.highlights, shadows: a.shadows, whites: a.whites ?? 0, blacks: a.blacks ?? 0 },
    color: { ...d.color, temperature: a.temperature, tint: a.tint, vibrance: a.vibrance, saturation: a.saturation, hue: a.hue },
    wheels: { ...d.wheels, ...a.wheels },
    curves: { ...d.curves, ...a.curves },
    hsl: { ...d.hsl, ...a.hsl },
    finish: { ...d.finish, fade: a.fade },
  };
}

/** Texture key of the clip's own adjust LUT (baked on demand), or null. */
function clipLutKey(c: Clip, r: Renderer, getLut: ComposeState['getLut']): string | null {
  if (!c.adjust) return null;
  // Keyframed values change every frame: whole steps look the same and bake far fewer LUTs.
  const a = Object.fromEntries(Object.entries({ ...DEFAULT_ADJUST, ...c.adjust }).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v) : v])) as unknown as ClipAdjust;
  if (isDefaultAdjust({ ...a, sharpen: 0, vignette: 0 } as ClipAdjust) && !a.lut.id) return null;
  const { sharpen: _s, vignette: _v, ...rest } = a;
  let key = 'adj:' + JSON.stringify(rest);
  if (!r.hasClipLut(key)) {
    let lut = lutCache.get(key);
    if (!lut) {
      const creative = getLut(a.lut.id);
      // The filter is still loading: show the clip without it for now, under another key.
      if (a.lut.id && !creative) { key += ':loading'; if (r.hasClipLut(key)) return key; }
      lut = bakeGrade(adjustParams(a), creative, 33);
      lutCache.set(key, lut);
      if (lutCache.size > 64) lutCache.delete(lutCache.keys().next().value!);
    }
    r.setClipLut(key, lut);
  }
  return key;
}

// ---------------------------------------------------------------- text

const textHashes = new Map<string, string>();

/** Characters revealed by a typewriter animation. */
function revealText(content: string, reveal: number): string {
  if (reveal >= 1) return content;
  const chars = [...content];
  return chars.slice(0, Math.floor(chars.length * Math.max(0, reveal))).join('');
}

// ---------------------------------------------------------------- layers

/** A layer box moved by a preset animation's offset. */
function offsetBox(box: Box, off: AnimOffset, canvas: { w: number; h: number }): Box {
  return { cx: box.cx + off.dx * canvas.w, cy: box.cy + off.dy * canvas.h, w: box.w * off.scale, h: box.h * off.scale, rot: box.rot + off.rot };
}

/**
 * Where clip c is drawn at timeline time t (keyframes and preset animations
 * applied), in canvas px. The on-canvas handles use this so they follow the picture.
 */
export function resolvedBox(c: Clip, t: number, canvas: Project['canvas'], media: MediaItem[]): Box {
  const local = t - c.start;
  const rc = applyKeyframes(c, local);
  const off = animOffset(rc, Math.max(0, Math.min(clipDur(c), local)));
  return offsetBox(clipBox(rc, canvas, media), off, canvas);
}

interface Resolved { clip: Clip; local: number; layer: LayerDesc }

/** Frame number of the project showing at time t. */
const frameOf = (t: number, fps: number) => Math.floor(t * fps + 1e-3);

/** A steady number 0..1 from an id, so noise stays the same in the preview, the export and the next session. */
function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10007) / 10007;
}

/** Everything a custom shader gets besides the picture: params, inputs, tempo, its place in time. */
function shaderPass(def: ShaderDef, ref: Pick<EffectRef, 'params' | 'inputs'>, slot: string, c: Clip, t: number, span: { from: number; dur: number }, st: ComposeState, r: Renderer, src: SourceProvider): ShaderPass {
  const cv = st.project.canvas, fps = fpsOf(st.project), beat = cv.beat;
  const inputs: Record<string, string | null> = {};
  for (const i of def.inputs ?? []) if (i.from === 'clip') inputs[i.key] = resolveInput(ref.inputs?.[i.key], `${slot}.${i.key}`, c, t, st, r, src);
  const now = st.scope?.now ?? t;
  return {
    def, inputs, values: { ...shaderDefaults(def), ...ref.params },
    frame: frameOf(t, fps), fps, clipTime: t, beat: beat && beat.bpm > 0 ? ((t - beat.offset) * beat.bpm) / 60 : 0,
    seed: seedOf(c.id + slot), step: span.dur > 0 ? 1 / (span.dur * fps) : 0,
    key: `${c.id}:${slot}:${def.id}`, at: frameOf(now, fps), first: Math.ceil(span.from * fps - 1e-3), gap: st.gap ?? 1, version: st.scope?.root,
  };
}

/** When clip c is on screen, its transitions included. */
const showsFrom = (p: Project, c: Clip) => timing(p).all.find((x) => x.clip === c)?.from ?? c.start;

/** A picture for a shader: another clip on a canvas of its own, or a file. Its texture key, or null when there is none (yet). */
function resolveInput(ref: InputRef | undefined, slot: string, c: Clip, t: number, st: ComposeState, r: Renderer, src: SourceProvider): string | null {
  if (!ref) return null;
  if (ref.media) {
    const m = st.media.find((x) => x.name === ref.media);
    if (m?.kind === 'image') { const key = src.image(ref.media, r); return key && !st.dry ? r.premultiplied(key) : key; }
    if (!m) return null;
    const f = fileClip(c, slot, ref);
    const last = m.duration ? Math.max(0, m.duration - 1 / (m.fps || 30)) : Infinity;
    return src.video(f, Math.max(0, Math.min(last, sourceTimeAt(f, t - f.start))), r);
  }
  const scope = st.scope, x = ref.clip ? scope?.find(ref.clip) : undefined;
  if (!scope || !x || x.kind === 'audio' || x.kind === 'effect' || scope.path.includes(x.id) || scope.path.length > 8) return null;
  const key = 'inp:' + x.id;
  if (scope.made.has(key)) return scope.made.get(key)!;
  // Before and after its own time the clip's first and last picture stand.
  scope.path.push(x.id);
  let ok: string | null = null;
  try {
    const res = resolveLayer(x, holdAt(t, holdOf(x)), st, r, src);
    if (res) {
      if (!st.dry) r.drawToTexture(key, { items: [{ type: 'layer', layer: { ...res.layer, blend: 'normal' } }] });
      ok = key;
    }
  } finally {
    scope.path.pop();
  }
  scope.made.set(key, ok);
  return ok;
}

/** An effect of a clip or an effect layer, ready for the renderer. */
function effectPass(e: EffectRef, slot: string, c: Clip, t: number, time: number, progress: number, intensity: number, st: ComposeState, r: Renderer, src: SourceProvider): EffectPass | null {
  const def = effectDef(st.project, e.id);
  if (!def) return null;
  const pass: EffectPass = { id: e.id, params: def.params.map((pp) => e.params?.[pp.key] ?? pp.def), time, progress, intensity };
  if (def.shader) pass.shader = shaderPass(def.shader, e, slot, c, t, { from: showsFrom(st.project, c), dur: clipDur(c) }, st, r, src);
  return pass;
}

const TRAIL_MIN = 8, TRAIL_MAX = 48;
/** The places a moving clip goes through while the shutter is open (enough of them that no steps show), or nothing when it stands still. */
function trail(c: Clip, local: number, dur: number, shutter: number, st: ComposeState): Box[] | undefined {
  const cv = st.project.canvas, open = Math.min(1, shutter) / fpsOf(st.project);
  if (!['x', 'y', 'scale', 'rotation'].some((k) => c.kf?.[k]?.length) && !c.anim?.in && !c.anim?.out && !c.anim?.loop) return undefined;
  const at = (l: number) => { const q = applyKeyframes(c, l); return offsetBox(clipBox(q, cv, st.media), animOffset(q, Math.max(0, Math.min(dur, l))), cv); };
  const a = at(local - open / 2), m = at(local), b = at(local + open / 2);
  const far = (p: Box, q: Box) => Math.hypot(p.cx - q.cx, p.cy - q.cy) + (Math.abs(p.w - q.w) + Math.abs(p.h - q.h)) / 2 + (Math.abs(p.rot - q.rot) * Math.PI / 180) * Math.hypot(q.w, q.h) / 2;
  const px = far(a, m) + far(m, b);
  if (px < 0.5) return undefined;
  const n = Math.round(Math.max(TRAIL_MIN, Math.min(TRAIL_MAX, px / 2)));
  return Array.from({ length: n }, (_, i) => at(local + ((i + 0.5) / n - 0.5) * open));
}

/** One clip at timeline time t as a renderer layer, or null if its picture isn't ready. */
export function resolveLayer(c: Clip, t: number, st: ComposeState, r: Renderer, src: SourceProvider): Resolved | null {
  const p = st.project;
  const local = t - c.start;
  const dur = clipDur(c);
  const rc = applyKeyframes(c, local);
  const off = animOffset(rc, Math.max(0, Math.min(dur, local)));
  const typing = off.reveal < 1 && (off.revealStyle ?? 'chars') === 'chars';

  let key: string | null = null;
  let box: Box;
  let gen: ShaderPass | undefined;
  const progress = dur > 0 ? Math.max(0, Math.min(1, local / dur)) : 0;
  if (c.kind === 'video') {
    key = src.video(c, sourceTimeAt(c, local), r);
    box = clipBox(rc, p.canvas, st.media);
  } else if (c.kind === 'image') {
    key = c.media ? src.image(c.media, r) : null;
    box = clipBox(rc, p.canvas, st.media);
  } else if (c.kind === 'sticker') {
    key = 'stk:' + c.sticker;
    if (!r.hasTexture(key)) {
      const cv = c.sticker ? stickerCanvas(c.sticker) : null;
      if (cv) r.upload(key, cv, cv.width, cv.height); else key = null;
    }
    box = clipBox(rc, p.canvas, st.media);
  } else if (c.kind === 'text' && rc.text) {
    // Typewriter cuts the text; other reveal styles draw the full block with letters/words faded in.
    const style = typing ? { ...rc.text, content: revealText(rc.text.content, off.reveal) } : rc.text;
    const opts = { activeWord: activeWordAt(rc.text, local), reveal: typing ? 1 : off.reveal, revealStyle: off.revealStyle };
    key = 'txt:' + c.id;
    const hash = JSON.stringify([style, p.canvas.w, p.canvas.h, r.scale, opts.activeWord, opts.reveal < 1 ? opts.reveal : 1, opts.revealStyle, fontStore.get().epoch]);
    if (textHashes.get(key + r.canvas.width) !== hash || !r.hasTexture(key)) {
      const cv = renderTextCanvas(style, p.canvas, r.scale, opts);
      r.upload(key, cv, cv.width, cv.height);
      textHashes.set(key + r.canvas.width, hash);
    }
    // Box from the full text so the block doesn't shift while typing.
    box = clipBox(rc, p.canvas, st.media);
  } else if (c.kind === 'compound') {
    key = nestedPicture(c, t, st, r, src);
    box = clipBox(rc, p.canvas, st.media);
  } else if (c.kind === 'shader') {
    const def = generatorDef(p, rc.effect?.id)?.shader;
    if (!def) return null;
    gen = shaderPass(def, rc.effect!, 'e', c, t, { from: showsFrom(p, c), dur }, st, r, src);
    key = 'gen:' + c.id;
    box = clipBox(rc, p.canvas, st.media);
  } else {
    const draw = sourceOf(c.kind);
    if (!draw) return null;
    key = draw(rc, c, local, { t, state: st, project: p, renderer: r, provider: src, resolveInput: (ref, slot) => resolveInput(ref, slot, c, t, st, r, src) });
    box = clipBox(rc, p.canvas, st.media);
  }
  if (!key) return null;

  box = offsetBox(box, off, p.canvas);
  // While typing, the texture is narrower than the full block: keep it left/center/right aligned like the text.
  if (c.kind === 'text' && typing && rc.text) {
    const full = rawSourceSize(rc, p.canvas, st.media);
    const ts = r.textureSize(key);
    if (ts && full.w > 0) {
      const k = (rc.scale / 100) * off.scale;
      const nw = (ts.w / r.scale) * k;
      const dx = rc.text.align === 'left' ? -(box.w - nw) / 2 : rc.text.align === 'right' ? (box.w - nw) / 2 : 0;
      const a = (box.rot * Math.PI) / 180;
      box = { ...box, cx: box.cx + dx * Math.cos(a), cy: box.cy + dx * Math.sin(a), w: nw };
    }
  }

  const effects: EffectPass[] = [];
  (rc.effects ?? []).forEach((e, i) => {
    const pass = effectPass(e, 'e' + i, c, t, local, progress, 1, st, r, src);
    if (pass) effects.push(pass);
  });
  if (rc.adjust?.vignette) effects.push({ id: 'vignette', params: [rc.adjust.vignette], time: local, progress, intensity: 1 });
  if (off.blur > 0.05) effects.push({ id: 'blur-px', params: [off.blur * 0.5], time: local, progress, intensity: 1 });

  // A ready-made matte is read at the clip's own source time; else the AI one.
  let matte: string | null = null;
  if (rc.matteMedia) {
    const m = st.media.find((x) => x.name === rc.matteMedia);
    if (m?.kind === 'image') matte = src.image(m.name, r);
    else if (m) { const mc = matteClip(c); matte = src.video(mc, sourceTimeAt(mc, local), r); }
  } else if (needsMatte(rc) && src.matte) matte = src.matte(c, key, r);
  const own = c.kind === 'compound' || c.kind === 'shader' || !!sourceOf(c.kind); // drawn by us: premultiplied, no crop

  const fade = fadeAt(c, Math.max(c.start, Math.min(clipEnd(c) - 1e-4, t)));
  const layer: LayerDesc = {
    key,
    box,
    opacity: Math.max(0, Math.min(1, (rc.opacity / 100) * fade * off.opacity)),
    blend: rc.blend ?? 'normal',
    graded: rc.graded && (c.kind === 'video' || c.kind === 'image'),
    premul: own,
    gen, progress, time: local,
    flipH: rc.flipH,
    flipV: rc.flipV,
    crop: c.kind === 'video' || c.kind === 'image' ? rc.crop : null,
    clipLut: c.kind === 'video' || c.kind === 'image' || own ? clipLutKey(rc, r, st.getLut) : null,
    chroma: rc.chroma?.on ? rc.chroma : null,
    mask: rc.mask?.shape && rc.mask.shape !== 'none' ? rc.mask : null,
    matte: rc.matteMedia && !rc.removeBg && !cutoutOn(rc) ? null : matte,
    matteIn: matte,
    matteRaw: !!rc.matteMedia,
    trail: rc.shutter ? trail(c, local, dur, rc.shutter, st) : undefined,
    wipe: off.wipe,
    effects,
  };
  return { clip: c, local, layer };
}

// ---------------------------------------------------------------- compound clips

let nestDepth = 0;

/**
 * Draw the timeline inside compound clip c at time t into its own texture
 * (lib/compound.ts compoundView places the nested clips at timeline time) and
 * return the texture key. Nests inside nests recurse, up to 6 deep.
 */
function nestedPicture(c: Clip, t: number, st: ComposeState, r: Renderer, src: SourceProvider): string | null {
  if (nestDepth >= 6 || !c.nest || !st.project.compounds?.[c.nest]) return null;
  const view = compoundView(st.project, c);
  // A transition shows the compound's first / last frame in its pads.
  const tn = Math.max(c.start, Math.min(clipEnd(c) - 1e-4, t));
  nestDepth++;
  try {
    // The clips inside read each other; what they read belongs to this compound clip.
    const scope = st.scope && { ...st.scope, find: finder(st.project, c), made: new Map() };
    const frame = composeFrame(tn, { ...st, project: view, scope }, r, src);
    if (!st.dry) r.drawToTexture('nest:' + c.id, frame);
  } finally {
    nestDepth--;
  }
  return 'nest:' + c.id;
}

// ---------------------------------------------------------------- timing

/** When a clip plays and shows, transition pads included. */
export interface Timed {
  clip: Clip; from: number; to: number; end: number; prev?: Clip;
  /** Only read by a shader (lib/inputs.ts): not shown by itself, never heard. */
  input?: boolean;
  /** Its picture stands still outside this time. */
  hold?: readonly [number, number];
}
interface Timing { all: Timed[]; shown: Timed[] }

const timings = new WeakMap<Project, Timing>();
const NEAR = 1 / 120; // clips closer than this are adjacent (as in project.ts)

/**
 * When every clip of a project plays, worked out once per project version
 * (projects are never changed in place). `shown` holds the visual clips in
 * drawing order, bottom track first: the same clips as project.ts visibleAt.
 */
export function timing(p: Project): Timing {
  let hit = timings.get(p);
  if (hit) return hit;
  const byTrack = new Map<string, Timed[]>();
  const all = p.clips.map((clip): Timed => {
    const end = clipEnd(clip), t: Timed = { clip, from: clip.start, to: end, end };
    const row = byTrack.get(clip.track);
    if (row) row.push(t); else byTrack.set(clip.track, [t]);
    return t;
  });
  for (const row of byTrack.values()) {
    row.sort((a, b) => a.clip.start - b.clip.start);
    row.forEach((t, i) => {
      const prev = row[i - 1], next = row[i + 1], tr = next?.clip.transition;
      if (prev && Math.abs(prev.end - t.clip.start) < NEAR) t.prev = prev.clip;
      if (t.clip.transition && t.prev) t.from -= transitionSpan(t.clip.transition).before;
      // Touching clips can overlap by a rounding error: at the cut only the new one shows.
      if (next && Math.abs(next.clip.start - t.end) < NEAR) t.to = tr ? t.end + transitionSpan(tr).after : Math.min(t.end, next.clip.start);
    });
  }
  const shown: Timed[] = [];
  for (let i = p.tracks.length - 1; i >= 0; i--) {
    const tr = p.tracks[i];
    if (tr.type !== 'audio' && !tr.hidden) shown.push(...(byTrack.get(tr.id) ?? []));
  }
  hit = { all, shown };
  timings.set(p, hit);
  return hit;
}

const showingAt = (p: Project, t: number) => timing(p).shown.filter((x) => t >= x.from && t < x.to);

// ---------------------------------------------------------------- effects that remember

const RUNUP = 12;

/**
 * How many earlier frames have to be drawn, in order, before the one at time t,
 * so effects that read their own last picture (echo, trails) look the same after
 * a jump as when everything up to here was played. 0 for most frames.
 */
export function runupFrames(p0: Project, t: number): number {
  if (!Object.values(p0.shaders ?? {}).some((d) => d.inputs?.some((i) => i.from === 'previous'))) return 0;
  const fps = fpsOf(p0), n = frameOf(t, fps);
  let most = 0;
  const look = (def: ShaderDef | undefined, from: number) => {
    if (def?.inputs?.some((i) => i.from === 'previous')) most = Math.max(most, Math.min(def.runup ?? RUNUP, n - Math.ceil(from * fps - 1e-3)));
  };
  const clip = (c: Clip, from: number, at: number, p: Project, find: (id: string) => Clip | undefined, path: string[]) => {
    if (path.includes(c.id) || path.length > 8) return;
    const s = transitionSpan(c.transition), on = at >= c.start - s.before && at < c.start + s.after;
    for (const e of c.effects ?? []) look(effectDef(p, e.id)?.shader, from);
    look(effectDef(p, c.effect?.id)?.shader ?? generatorDef(p, c.effect?.id)?.shader, from);
    if (on) look(transitionDef(p, c.transition?.id)?.shader, c.start - s.before);
    for (const i of inputsOf(c)) { const x = i.ref.clip && (!i.transition || on) ? find(i.ref.clip) : undefined; if (x) clip(x, x.start, holdAt(at, holdOf(x)), p, find, [...path, c.id]); }
    if (c.kind === 'compound' && c.nest && p.compounds?.[c.nest]) all(compoundView(p, c), at, finder(p, c), [...path, c.id]);
  };
  const all = (p: Project, at: number, find: (id: string) => Clip | undefined, path: string[]) => { for (const x of showingAt(p, at)) clip(x.clip, x.from, at, p, find, path); };
  all(playable(p0), t, finder(p0), []);
  return Math.max(0, most);
}

/** The times of those frames, in order. */
export function runupTimes(p: Project, t: number): number[] {
  const k = runupFrames(p, t), fps = fpsOf(p), n = frameOf(t, fps);
  return Array.from({ length: k }, (_, i) => (n - k + i) / fps);
}

// ---------------------------------------------------------------- frame

/** Everything visible at timeline time t (disabled clips are skipped). */
export function composeFrame(t: number, st0: ComposeState, r: Renderer, src: SourceProvider): FrameDesc {
  const p = playable(st0.project);
  if (!st0.scope) r.setHdr(!!p.canvas.hdr);
  const st: ComposeState = { ...st0, project: p, scope: st0.scope ?? { now: t, root: st0.project, find: finder(st0.project), path: [], made: new Map() } };
  const items: FrameItem[] = [];
  const visible = showingAt(p, t);

  // Clips in an active transition are drawn as a pair.
  const pairs = new Map<string, { from: Clip; to: Clip; progress: number }>(); // keyed by the incoming clip
  const paired = new Set<string>();
  for (const { clip: c, prev } of visible) {
    if (!c.transition || !prev) continue;
    const d = c.transition.dur;
    const t0 = c.start - transitionSpan(c.transition).before;
    if (t < t0 || t >= t0 + d) continue;
    pairs.set(c.id, { from: prev, to: c, progress: (t - t0) / d });
    paired.add(prev.id);
  }

  for (const { clip: c } of visible) {
    if (paired.has(c.id) && !pairs.has(c.id)) continue; // drawn with its successor
    if (isFilter(c)) {
      const intensity = fadeAt(c, t) * (c.opacity / 100);
      const lut = clipLutKey(c, r, st.getLut);
      if (lut) items.push({ type: 'filter', lut, intensity });
      if (c.adjust.vignette) items.push({ type: 'effect', pass: { id: 'vignette', params: [c.adjust.vignette], time: 0, progress: 0, intensity } });
      continue;
    }
    if (c.kind === 'effect') {
      const local = t - c.start, dur = clipDur(c), rc = applyKeyframes(c, local);
      const pass = rc.effect && effectPass(rc.effect, 'e', c, t, local, dur > 0 ? local / dur : 0, fadeAt(c, t) * (rc.opacity / 100), st, r, src);
      if (pass) items.push({ type: 'effect', pass });
      continue;
    }
    const pair = pairs.get(c.id);
    if (pair) {
      const a = resolveLayer(pair.from, t, st, r, src);
      const b = resolveLayer(pair.to, t, st, r, src);
      if (!a && !b) continue;
      const tr = applyKeyframes(pair.to, t - pair.to.start).transition!;
      const def = transitionDef(p, tr.id);
      const shader = def?.shader && shaderPass(def.shader, { params: tr.params ?? {}, inputs: tr.inputs }, 't', pair.to, t, { from: pair.to.start - transitionSpan(tr).before, dur: tr.dur }, st, r, src);
      // Each side's own opacity is applied inside the pair; the pair itself blends normally.
      const fromL = a ? { ...a.layer } : null;
      const toL = b ? { ...b.layer } : null;
      items.push({ type: 'transition', id: tr.id, progress: pair.progress, time: pair.progress * tr.dur, params: (def?.params ?? []).map((pp) => tr.params?.[pp.key] ?? pp.def), shader, from: fromL && premulOpacity(fromL), to: toL && premulOpacity(toL), blend: 'normal', opacity: 1 });
      continue;
    }
    // Only visible because of a transition pad that isn't active.
    if (c.start > t || clipEnd(c) <= t) continue;
    const res = resolveLayer(c, t, st, r, src);
    if (res) items.push({ type: 'layer', layer: res.layer });
  }

  return { items, bg: background(t, st, r, src) };
}

/** Inside a transition the layer's opacity is baked into its texture (the pair blends at full opacity). */
function premulOpacity(l: LayerDesc): LayerDesc {
  if (l.opacity >= 0.999) return l;
  return { ...l, effects: [...(l.effects ?? []), { id: 'opacity', params: [l.opacity], time: 0, progress: 0, intensity: l.opacity }] };
}

function background(t: number, st: ComposeState, r: Renderer, src: SourceProvider): FrameBackground | undefined {
  const p = st.project;
  const cv = p.canvas;
  if (!cv.bgMode || cv.bgMode === 'color' || cv.bgMode === 'transparent') return undefined;
  if (cv.bgMode === 'image') {
    if (!cv.bgImage) return undefined;
    const key = src.image(cv.bgImage, r);
    const m = st.media.find((x) => x.name === cv.bgImage);
    if (!key || !m) return undefined;
    const box = coverBox(cv, m.width, m.height);
    return { mode: 'image', blur: 0, layer: { key, box, opacity: 1, blend: 'normal', graded: false, flipH: false, flipV: false } };
  }
  // Blur: the lowest video/photo under the playhead, cover-fitted and blurred.
  const base = showingAt(p, t).map((x) => x.clip).find((c) => (c.kind === 'video' || c.kind === 'image') && t >= c.start && t < clipEnd(c));
  if (!base) return undefined;
  const res = resolveLayer(base, t, st, r, src);
  if (!res) return undefined;
  const sz = rawSourceSize(base, cv, st.media);
  const box = coverBox(cv, sz.w, sz.h);
  return { mode: 'blur', blur: cv.bgBlur, layer: { ...res.layer, box, opacity: 1, blend: 'normal', mask: null, chroma: null, matte: null, wipe: null, effects: [], crop: null, flipH: base.flipH, flipV: base.flipV } };
}

function coverBox(cv: { w: number; h: number }, w: number, h: number): Box {
  const k = Math.max(cv.w / Math.max(1, w), cv.h / Math.max(1, h)) * 1.04;
  return { cx: cv.w / 2, cy: cv.h / 2, w: w * k, h: h * k, rot: 0 };
}

export { layerBox };
