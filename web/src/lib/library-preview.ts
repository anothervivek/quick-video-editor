// Small previews for the Effects and Transitions libraries. One hidden WebGL
// renderer (the real compositor, so previews match the edit) draws a sample
// picture through an effect or a transition, and the result is copied into
// each card's own 2D canvas.

import { Renderer, FrameItem, LayerDesc } from './renderer';
import { effectById } from './effects';
import { activeVideo } from './engine';
import { allSamples, sampleFor } from './samples';

// Rendered at about 2x the card's CSS size so thumbnails stay crisp on Retina screens.
export const PW = 352;
export const PH = 198;

let renderer: Renderer | null = null;
let failed = false;
let sourceVersion = 0;
const listeners = new Set<() => void>();

function get(): Renderer | null {
  if (renderer || failed) return renderer;
  try {
    const c = document.createElement('canvas');
    renderer = new Renderer(c);
    renderer.setCanvas(PW, PH, PW, '#000000');
    uploadSamples(renderer);
  } catch (err) {
    console.error('Library preview renderer unavailable', err);
    failed = true;
  }
  return renderer;
}

// ---------------------------------------------------------------- sample pictures

function canvas2d(w = PW * 2, h = PH * 2) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')!] as const;
}

/** The current preview frame (cover-fit to the preview size), if a video is showing. */
function frameSample(): HTMLCanvasElement | null {
  const v = activeVideo();
  if (!v || v.readyState < 2 || !v.videoWidth) return null;
  const [c, g] = canvas2d();
  const k = Math.max(c.width / v.videoWidth, c.height / v.videoHeight);
  const w = v.videoWidth * k, h = v.videoHeight * k;
  try {
    g.drawImage(v, (c.width - w) / 2, (c.height - h) / 2, w, h);
    return c;
  } catch {
    return null;
  }
}

let useFrame = false;

const changed = () => { sourceVersion++; for (const fn of listeners) fn(); };

function uploadSamples(r: Renderer) {
  allSamples().then((list) => { for (const [id, img] of list) r.upload('pv:' + id, img, img.naturalWidth, img.naturalHeight); changed(); }).catch(() => {});
}

/** Texture for a card: a photo that suits it, or the current frame. */
const picture = (key: string, category?: string) => (useFrame ? 'pv:frame' : 'pv:' + sampleFor(key, category));

/**
 * Use the current preview frame as the effect sample (falls back to the
 * built-in picture). Thumbnails re-render.
 */
export function previewOnFrame(on: boolean) {
  const r = get();
  if (!r) return;
  const frame = on ? frameSample() : null;
  if (frame) r.upload('pv:frame', frame, frame.width, frame.height);
  useFrame = !!frame;
  changed();
}

export function onSourceChange(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export const previewSourceVersion = () => sourceVersion;

// ---------------------------------------------------------------- drawing

const layer = (key: string): LayerDesc => ({
  key, box: { cx: PW / 2, cy: PH / 2, w: PW, h: PH, rot: 0 }, opacity: 1, blend: 'normal', graded: false, flipH: false, flipV: false,
});

function blit(r: Renderer, items: FrameItem[], out: HTMLCanvasElement) {
  r.draw({ items }, true);
  const g = out.getContext('2d');
  if (!g) return;
  if (out.width !== PW || out.height !== PH) { out.width = PW; out.height = PH; }
  g.drawImage(r.canvas as HTMLCanvasElement, 0, 0, PW, PH);
}

/** Draw `effectId` over the sample at time `t` (s) into `out`. Loops every `loop` s. */
export function drawEffect(effectId: string, t: number, out: HTMLCanvasElement, loop = 3) {
  const r = get();
  const def = effectById(effectId);
  if (!r || !def) return;
  const time = t % loop;
  blit(r, [
    { type: 'layer', layer: layer(picture(effectId, def.category)) },
    { type: 'effect', pass: { id: effectId, params: def.params.map((p) => def.thumbParams?.[p.key] ?? p.def), time, progress: time / loop, intensity: 1 } },
  ], out);
}

/** Draw transition `id` between the two samples at `progress` (0..1) into `out`. */
export function drawTransition(id: string, progress: number, out: HTMLCanvasElement) {
  const r = get();
  if (!r) return;
  blit(r, [{ type: 'transition', id, progress: Math.min(1, Math.max(0, progress)), params: [], from: layer(useFrame ? 'pv:frame' : 'pv:sunset'), to: layer('pv:lake') }], out);
}

/** Transition preview timeline for a looping hover: hold A, transition, hold B. */
export function transitionProgress(t: number, period = 2.2) {
  const x = (t % period) / period;
  const p = Math.min(1, Math.max(0, (x - 0.2) / 0.55));
  return p * p * (3 - 2 * p);
}

// ---------------------------------------------------------------- render queue for static thumbnails

const queue: (() => void)[] = [];
let scheduled = false;

function pump() {
  scheduled = false;
  const t0 = performance.now();
  while (queue.length && performance.now() - t0 < 8) queue.shift()!();
  if (queue.length) schedule();
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(pump);
}

/** Render a static thumbnail soon, a few per frame so the panel opens instantly. */
export function queueThumb(fn: () => void) {
  queue.push(fn);
  schedule();
  return () => { const i = queue.indexOf(fn); if (i >= 0) queue.splice(i, 1); };
}

/** Animate while `active()` returns true. */
export function animate(draw: (t: number) => void) {
  let raf = 0;
  const t0 = performance.now();
  const tick = () => { draw((performance.now() - t0) / 1000); raf = requestAnimationFrame(tick); };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}
