// Geometry for the on-canvas tools: where layers, masks and crops are drawn at
// the playhead, and how a gesture turns into clip values (keyframe-aware).

import type { MediaItem } from '../../lib/api';
import { applyKeyframes, hasKeyframes, withKeyframe } from '../../lib/anim';
import { resolvedBox } from '../../lib/compose';
import { rawSourceSize } from '../../lib/layout';
import { Box, Canvas, Clip, Crop, DEFAULT_CROP, DEFAULT_MODEL, Project, clipEnd, layerBox, visibleAt } from '../../lib/project';

export type Pt = { x: number; y: number };

export const rotate = (x: number, y: number, deg: number): Pt => {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return { x: x * c - y * s, y: x * s + y * c };
};

/** Canvas point -> layer-local coords (0..1 of the box, v down, center 0.5). */
export function toLocal(b: Box, p: Pt): Pt {
  const d = rotate(p.x - b.cx, p.y - b.cy, -b.rot);
  return { x: d.x / Math.max(1e-6, b.w) + 0.5, y: d.y / Math.max(1e-6, b.h) + 0.5 };
}

/** Layer-local coords -> canvas point. */
export function fromLocal(b: Box, q: Pt): Pt {
  const d = rotate((q.x - 0.5) * b.w, (q.y - 0.5) * b.h, b.rot);
  return { x: b.cx + d.x, y: b.cy + d.y };
}

/** Axis-aligned bounds of a rotated box. */
export function bounds(b: Box) {
  const a = (b.rot * Math.PI) / 180;
  const hw = (Math.abs(Math.cos(a)) * b.w + Math.abs(Math.sin(a)) * b.h) / 2;
  const hh = (Math.abs(Math.sin(a)) * b.w + Math.abs(Math.cos(a)) * b.h) / 2;
  return { l: b.cx - hw, r: b.cx + hw, t: b.cy - hh, b: b.cy + hh, cx: b.cx, cy: b.cy };
}

/** Can this clip be picked and transformed on the canvas? */
export const isLayer = (c: Clip) => c.kind === 'video' || c.kind === 'image' || c.kind === 'text' || c.kind === 'sticker' || c.kind === 'model';

/** Layers under the playhead (inside their own time span), bottom first. */
export function layersAt(p: Project, t: number): Clip[] {
  return visibleAt(p, t).filter((c) => isLayer(c) && t >= c.start && t < clipEnd(c));
}

export const boxAt = (c: Clip, t: number, canvas: Canvas, media: MediaItem[]) => resolvedBox(c, t, canvas, media);

/** The clip's values at the playhead (keyframes applied). */
export const valuesAt = (c: Clip, t: number) => applyKeyframes(c, t - c.start);

function setPath<T>(obj: T, path: string, v: number): T {
  const [head, ...rest] = path.split('.');
  const o = obj as Record<string, unknown>;
  if (!rest.length) return { ...o, [head]: v } as T;
  return { ...o, [head]: setPath((o[head] ?? {}) as object, rest.join('.'), v) } as T;
}

/**
 * Write numeric clip properties from a canvas gesture. A property that has
 * keyframes gets a keyframe at the playhead; the others change the clip itself.
 */
export function writeProps(c: Clip, t: number, fps: number, values: Record<string, number>): Clip {
  let out = c;
  let kf = c.kf;
  const local = t - c.start;
  for (const [path, v] of Object.entries(values)) {
    if (hasKeyframes(c, path)) kf = withKeyframe({ ...c, kf }, path, local, v, fps);
    else out = setPath(out, path, v);
  }
  return kf === c.kf ? out : { ...out, kf };
}

/** Where a layer can be grabbed: its box, but for a 3D model only the part around the model, not the empty canvas. */
export function grabBoxAt(c: Clip, t: number, canvas: Canvas, media: MediaItem[]): Box {
  const b = boxAt(c, t, canvas, media);
  if (c.kind !== 'model') return b;
  const m = { ...DEFAULT_MODEL, ...valuesAt(c, t).model };
  const r = m.dist > 1.05 ? 1 / Math.tan((Math.min(170, Math.max(1, m.fov)) * Math.PI) / 360) / Math.sqrt(m.dist * m.dist - 1) : Infinity; // of half the shorter side
  const size = Math.min(b.w, b.h) * r;
  return { ...b, w: Math.min(b.w, size), h: Math.min(b.h, size) };
}

export const anyKeyframed = (c: Clip, paths: string[]) => paths.some((p) => hasKeyframes(c, p));

// ---------------------------------------------------------------- crop

const cropOf = (c: Clip): Crop => (c.kind === 'video' || c.kind === 'image' ? c.crop ?? DEFAULT_CROP : DEFAULT_CROP);

/** Where the whole (uncropped) picture sits when the cropped part is drawn where it is now. */
export function uncroppedBox(c: Clip, t: number, canvas: Canvas, media: MediaItem[]): Box {
  const B = resolvedBox(c, t, canvas, media);
  const rc = valuesAt(c, t);
  const raw = rawSourceSize(rc, canvas, media);
  const cr = cropOf(rc);
  const cw = Math.max(1, raw.w * (1 - cr.l - cr.r)), ch = Math.max(1, raw.h * (1 - cr.t - cr.b));
  const W = raw.w * (B.w / cw), H = raw.h * (B.h / ch);
  const d = rotate(((cr.l - cr.r) / 2) * W, ((cr.t - cr.b) / 2) * H, B.rot);
  return { cx: B.cx - d.x, cy: B.cy - d.y, w: W, h: H, rot: B.rot };
}

/**
 * View-only project for crop mode: the clip drawn whole, unmasked and still,
 * at box U (canvas px).
 */
export function showUncropped(p: Project, id: string, U: Box, media: MediaItem[]): Project {
  return {
    ...p,
    clips: p.clips.map((c) => {
      if (c.id !== id) return c;
      const raw = rawSourceSize(c, p.canvas, media);
      const unit = layerBox({ ...c, scale: 100 }, p.canvas, raw.w, raw.h).w || 1;
      const kf = { ...c.kf };
      for (const k of ['x', 'y', 'scale', 'rotation', 'opacity']) delete kf[k];
      return {
        ...c, kf, anim: {}, transition: null, fadeIn: 0, fadeOut: 0, opacity: 100,
        crop: DEFAULT_CROP, mask: { ...c.mask, shape: 'none' },
        x: U.cx / p.canvas.w, y: U.cy / p.canvas.h, rotation: U.rot, scale: (U.w / unit) * 100,
      };
    }),
  };
}

// ---------------------------------------------------------------- snapping

export interface SnapResult { dx: number; dy: number; gx: number[]; gy: number[] }

/**
 * Nudge a moving box so its edges or center line up with a target line.
 * `xs`/`ys` are target lines in canvas px; `thr` is the reach in canvas px.
 */
export function snapBox(b: Box, xs: number[], ys: number[], thr: number): SnapResult {
  const r = bounds(b);
  const best = (vals: number[], targets: number[]) => {
    let d = Infinity;
    for (const v of vals) for (const t of targets) if (Math.abs(t - v) < Math.abs(d) && Math.abs(t - v) <= thr) d = t - v;
    return Number.isFinite(d) ? d : 0;
  };
  const dx = best([r.l, r.cx, r.r], xs);
  const dy = best([r.t, r.cy, r.b], ys);
  // Guides at every target line the snapped box now touches.
  const touching = (vals: number[], targets: number[], off: number) =>
    [...new Set(targets.filter((t) => vals.some((v) => Math.abs(v + off - t) < 0.5)))];
  return { dx, dy, gx: touching([r.l, r.cx, r.r], xs, dx), gy: touching([r.t, r.cy, r.b], ys, dy) };
}

/** Snap lines: canvas edges and center, plus the edges and centers of the other layers. */
export function snapTargets(p: Project, t: number, media: MediaItem[], except: Set<string>) {
  const { w, h } = p.canvas;
  const xs = [0, w / 2, w], ys = [0, h / 2, h];
  for (const c of layersAt(p, t)) {
    if (except.has(c.id)) continue;
    const r = bounds(resolvedBox(c, t, p.canvas, media));
    xs.push(r.l, r.cx, r.r);
    ys.push(r.t, r.cy, r.b);
  }
  return { xs, ys };
}
