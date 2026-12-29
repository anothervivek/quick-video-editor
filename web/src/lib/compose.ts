// The project at time t -> a FrameDesc for the Renderer. Shared by the preview
// (engine.ts) and the export (exporter.ts); only where source pictures come
// from differs (a SourceProvider).

import type { MediaItem } from './api';
import { DEFAULT_PARAMS, GradeParams, bakeGrade } from './grade';
import { Lut3D } from './lut';
import {
  Box, Clip, ClipAdjust, DEFAULT_ADJUST, Project, clipDur, clipEnd, fadeAt, isFilter, layerBox,
} from './project';
import { animOffset, applyKeyframes, sourceTimeAt } from './anim';
import { fontStore } from './fonts';
import { activeWordAt, clipBox, rawSourceSize, renderTextCanvas } from './layout';
import { effectById } from './effects';
import type { AnimOffset } from './animations';
import type { EffectPass, FrameBackground, FrameDesc, FrameItem, LayerDesc, Renderer } from './renderer';
import { stickerCanvas } from './stickers';
import { needsMatte } from './matte';
import { compoundView, playable } from './compound';
import { drawModel } from './model3d';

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
  } else if (c.kind === 'model') {
    const env = rc.model?.env?.media;
    key = drawModel(r, rc, local, { original: c, canvas: p.canvas, env: env ? src.image(env, r) : null, envStill: true });
    box = clipBox(rc, p.canvas, st.media);
  } else {
    return null;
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
  const progress = dur > 0 ? Math.max(0, Math.min(1, local / dur)) : 0;
  for (const e of rc.effects ?? []) {
    const def = effectById(e.id);
    if (!def) continue;
    effects.push({ id: e.id, params: def.params.map((pp) => e.params?.[pp.key] ?? pp.def), time: local, progress, intensity: 1 });
  }
  if (rc.adjust?.vignette) effects.push({ id: 'vignette', params: [rc.adjust.vignette], time: local, progress, intensity: 1 });
  if (off.blur > 0.05) effects.push({ id: 'blur-px', params: [off.blur * 0.5], time: local, progress, intensity: 1 });

  const fade = fadeAt(c, Math.max(c.start, Math.min(clipEnd(c) - 1e-4, t)));
  const layer: LayerDesc = {
    key,
    box,
    opacity: Math.max(0, Math.min(1, (rc.opacity / 100) * fade * off.opacity)),
    blend: rc.blend ?? 'normal',
    graded: rc.graded && (c.kind === 'video' || c.kind === 'image'),
    premul: c.kind === 'compound' || c.kind === 'model',
    flipH: rc.flipH,
    flipV: rc.flipV,
    crop: c.kind === 'video' || c.kind === 'image' ? rc.crop : null,
    clipLut: c.kind === 'video' || c.kind === 'image' || c.kind === 'compound' || c.kind === 'model' ? clipLutKey(rc, r, st.getLut) : null,
    chroma: rc.chroma?.on ? rc.chroma : null,
    mask: rc.mask?.shape && rc.mask.shape !== 'none' ? rc.mask : null,
    matte: needsMatte(rc) && src.matte ? src.matte(c, key, r) : null,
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
    const frame = composeFrame(tn, { ...st, project: view }, r, src);
    r.drawToTexture('nest:' + c.id, frame);
  } finally {
    nestDepth--;
  }
  return 'nest:' + c.id;
}

// ---------------------------------------------------------------- timing

/** When a clip plays and shows, transition pads included. */
export interface Timed { clip: Clip; from: number; to: number; end: number; prev?: Clip }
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
      if (t.clip.transition && t.prev) t.from -= t.clip.transition.dur / 2;
      // Touching clips can overlap by a rounding error: at the cut only the new one shows.
      if (next && Math.abs(next.clip.start - t.end) < NEAR) t.to = tr ? t.end + tr.dur / 2 : Math.min(t.end, next.clip.start);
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

// ---------------------------------------------------------------- frame

/** Everything visible at timeline time t (disabled clips are skipped). */
export function composeFrame(t: number, st0: ComposeState, r: Renderer, src: SourceProvider): FrameDesc {
  const p = playable(st0.project);
  const st = p === st0.project ? st0 : { ...st0, project: p };
  const items: FrameItem[] = [];
  const visible = showingAt(p, t);

  // Clips in an active transition are drawn as a pair.
  const pairs = new Map<string, { from: Clip; to: Clip; progress: number }>(); // keyed by the incoming clip
  const paired = new Set<string>();
  for (const { clip: c, prev } of visible) {
    if (!c.transition || !prev) continue;
    const d = c.transition.dur;
    const t0 = c.start - d / 2;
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
      const e = c.effect;
      const def = e && effectById(e.id);
      if (!def) continue;
      const local = t - c.start, dur = clipDur(c);
      const fade = fadeAt(c, t);
      items.push({ type: 'effect', pass: { id: e.id, params: def.params.map((pp) => e.params?.[pp.key] ?? pp.def), time: local, progress: dur > 0 ? local / dur : 0, intensity: fade * (c.opacity / 100) } });
      continue;
    }
    const pair = pairs.get(c.id);
    if (pair) {
      const a = resolveLayer(pair.from, t, st, r, src);
      const b = resolveLayer(pair.to, t, st, r, src);
      if (!a && !b) continue;
      const tr = pair.to.transition!;
      // Each side's own opacity is applied inside the pair; the pair itself blends normally.
      const fromL = a ? { ...a.layer } : null;
      const toL = b ? { ...b.layer } : null;
      items.push({ type: 'transition', id: tr.id, progress: pair.progress, params: [], from: fromL && premulOpacity(fromL), to: toL && premulOpacity(toL), blend: 'normal', opacity: 1 });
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
