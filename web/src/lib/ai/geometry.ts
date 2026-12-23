// Source picture coordinates <-> canvas coordinates for a clip at a moment.
// Source coords are 0..1 of the whole decoded frame (uncropped, unflipped),
// the space the AI tools work in; canvas coords are canvas px.

import type { MediaItem } from '../api';
import { applyKeyframes } from '../anim';
import { resolvedBox } from '../compose';
import { Box, Canvas, Clip, DEFAULT_CROP } from '../project';

const rot = (x: number, y: number, deg: number) => {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return { x: x * c - y * s, y: x * s + y * c };
};

function cropOf(c: Clip) {
  return c.kind === 'video' || c.kind === 'image' ? c.crop ?? DEFAULT_CROP : DEFAULT_CROP;
}

/** Canvas point of source point (u, v) of clip c at timeline time t. */
export function srcToCanvas(c: Clip, t: number, u: number, v: number, canvas: Canvas, media: MediaItem[], box?: Box) {
  const b = box ?? resolvedBox(c, t, canvas, media);
  const rc = applyKeyframes(c, t - c.start);
  const cr = cropOf(rc);
  let lx = (u - cr.l) / Math.max(1e-6, 1 - cr.l - cr.r), ly = (v - cr.t) / Math.max(1e-6, 1 - cr.t - cr.b);
  if (rc.flipH) lx = 1 - lx;
  if (rc.flipV) ly = 1 - ly;
  const d = rot((lx - 0.5) * b.w, (ly - 0.5) * b.h, b.rot);
  return { x: b.cx + d.x, y: b.cy + d.y };
}

/** Source point of canvas point (x, y) over clip c at timeline time t. */
export function canvasToSrc(c: Clip, t: number, x: number, y: number, canvas: Canvas, media: MediaItem[]) {
  const b = resolvedBox(c, t, canvas, media);
  const rc = applyKeyframes(c, t - c.start);
  const cr = cropOf(rc);
  const d = rot(x - b.cx, y - b.cy, -b.rot);
  let lx = d.x / Math.max(1e-6, b.w) + 0.5, ly = d.y / Math.max(1e-6, b.h) + 0.5;
  if (rc.flipH) lx = 1 - lx;
  if (rc.flipV) ly = 1 - ly;
  return { u: cr.l + lx * (1 - cr.l - cr.r), v: cr.t + ly * (1 - cr.t - cr.b) };
}

/** Canvas px per source unit (along x) of clip c at time t (its on-canvas picture width / crop). */
export function canvasScale(c: Clip, t: number, canvas: Canvas, media: MediaItem[]) {
  const b = resolvedBox(c, t, canvas, media);
  const cr = cropOf(applyKeyframes(c, t - c.start));
  return b.w / Math.max(1e-6, 1 - cr.l - cr.r);
}
