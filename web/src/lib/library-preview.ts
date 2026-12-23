// Small previews for the Effects and Transitions libraries. One hidden WebGL
// renderer (the real compositor, so previews match the edit) draws a sample
// picture through an effect or a transition, and the result is copied into
// each card's own 2D canvas.

import { Renderer, FrameItem, LayerDesc } from './renderer';
import { effectById } from './effects';
import { activeVideo } from './engine';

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

/** Warm sunset: sky gradient, sun, layered hills (detail for blur, glitch, pixel effects). */
function sampleA(): HTMLCanvasElement {
  const [c, g] = canvas2d();
  const { width: w, height: h } = c;
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#2b1d5a');
  sky.addColorStop(0.45, '#e0617a');
  sky.addColorStop(0.75, '#ffb46b');
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  const sun = g.createRadialGradient(w * 0.62, h * 0.58, 4, w * 0.62, h * 0.58, h * 0.36);
  sun.addColorStop(0, '#fff6d8'); sun.addColorStop(0.35, '#ffd27a'); sun.addColorStop(1, 'rgba(255,190,110,0)');
  g.fillStyle = sun; g.fillRect(0, 0, w, h);
  g.fillStyle = '#fff3cf';
  g.beginPath(); g.arc(w * 0.62, h * 0.58, h * 0.12, 0, Math.PI * 2); g.fill();
  const hill = (y: number, amp: number, freq: number, color: string, ph: number) => {
    g.fillStyle = color;
    g.beginPath(); g.moveTo(0, h);
    for (let x = 0; x <= w; x += 4) g.lineTo(x, y + Math.sin(x / w * Math.PI * freq + ph) * amp + Math.sin(x / w * 17 + ph) * amp * 0.18);
    g.lineTo(w, h); g.fill();
  };
  hill(h * 0.68, h * 0.06, 2.2, '#8a3f63', 0.4);
  hill(h * 0.78, h * 0.05, 3.1, '#4e2550', 1.7);
  hill(h * 0.88, h * 0.04, 4.3, '#24122e', 2.9);
  g.fillStyle = 'rgba(255,255,255,0.8)';
  for (let i = 0; i < 26; i++) { const x = (i * 97) % w, y = (i * 53) % (h * 0.35); g.fillRect(x, y, 1.5, 1.5); }
  // Crisp detail so blurs, splits and glitches read at a glance: a palm, birds, a sail.
  g.fillStyle = '#1a0c22'; g.strokeStyle = '#1a0c22'; g.lineCap = 'round';
  const px = w * 0.2, py = h * 0.8;
  g.lineWidth = h * 0.022;
  g.beginPath(); g.moveTo(px, py); g.quadraticCurveTo(px + w * 0.02, py - h * 0.25, px - w * 0.01, py - h * 0.46); g.stroke();
  const top = [px - w * 0.01, py - h * 0.46];
  for (let i = 0; i < 7; i++) {
    const a = -Math.PI * 0.95 + (i / 6) * Math.PI * 0.95 + 0.1, len = h * (0.17 + 0.04 * Math.sin(i * 2.1));
    const ex = top[0] + Math.cos(a) * len * 1.3, ey = top[1] + Math.sin(a) * len * 0.55 + len * 0.35;
    g.lineWidth = h * 0.016;
    g.beginPath(); g.moveTo(top[0], top[1]); g.quadraticCurveTo(top[0] + Math.cos(a) * len * 0.7, top[1] + Math.sin(a) * len * 0.7 - h * 0.03, ex, ey); g.stroke();
  }
  g.strokeStyle = '#2a1430'; g.lineWidth = h * 0.007;
  for (const [bx, by, k] of [[0.42, 0.22, 1], [0.47, 0.18, 0.8], [0.51, 0.25, 0.7], [0.79, 0.14, 0.9]]) {
    const x = w * bx, y = h * by, s = h * 0.03 * k;
    g.beginPath(); g.moveTo(x - s, y - s * 0.4); g.quadraticCurveTo(x - s * 0.4, y - s * 0.6, x, y); g.quadraticCurveTo(x + s * 0.4, y - s * 0.6, x + s, y - s * 0.4); g.stroke();
  }
  g.fillStyle = '#fff6e6';
  g.beginPath(); g.moveTo(w * 0.83, h * 0.7); g.lineTo(w * 0.83, h * 0.5); g.lineTo(w * 0.9, h * 0.7); g.fill();
  g.fillStyle = '#24122e'; g.fillRect(w * 0.79, h * 0.7, w * 0.13, h * 0.025);
  return c;
}

/** Cool lake: blue gradient, mountains, a boat-ish shape and reflections. */
function sampleB(): HTMLCanvasElement {
  const [c, g] = canvas2d();
  const { width: w, height: h } = c;
  const sky = g.createLinearGradient(0, 0, 0, h * 0.6);
  sky.addColorStop(0, '#7fd7e6'); sky.addColorStop(1, '#e7f6f2');
  g.fillStyle = sky; g.fillRect(0, 0, w, h * 0.6);
  g.fillStyle = '#2f6f86';
  g.beginPath(); g.moveTo(0, h * 0.6); g.lineTo(w * 0.18, h * 0.22); g.lineTo(w * 0.34, h * 0.48); g.lineTo(w * 0.52, h * 0.14); g.lineTo(w * 0.78, h * 0.5); g.lineTo(w * 0.9, h * 0.34); g.lineTo(w, h * 0.6); g.fill();
  g.fillStyle = '#f4fbfb';
  g.beginPath(); g.moveTo(w * 0.52, h * 0.14); g.lineTo(w * 0.47, h * 0.24); g.lineTo(w * 0.57, h * 0.23); g.fill();
  const water = g.createLinearGradient(0, h * 0.6, 0, h);
  water.addColorStop(0, '#1f8fa6'); water.addColorStop(1, '#0b3550');
  g.fillStyle = water; g.fillRect(0, h * 0.6, w, h * 0.4);
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 2;
  for (let i = 0; i < 9; i++) { const y = h * 0.64 + i * h * 0.04; g.beginPath(); g.moveTo(w * 0.1 + (i * 37) % 60, y); g.lineTo(w * 0.4 + (i * 53) % 90, y); g.stroke(); }
  g.fillStyle = '#ffcf4a';
  g.beginPath(); g.moveTo(w * 0.62, h * 0.7); g.lineTo(w * 0.8, h * 0.7); g.lineTo(w * 0.76, h * 0.76); g.lineTo(w * 0.66, h * 0.76); g.fill();
  g.fillStyle = '#ffffff';
  g.beginPath(); g.moveTo(w * 0.7, h * 0.69); g.lineTo(w * 0.7, h * 0.5); g.lineTo(w * 0.78, h * 0.69); g.fill();
  return c;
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

function uploadSamples(r: Renderer) {
  const a = (useFrame && frameSample()) || sampleA();
  const b = sampleB();
  r.upload('pv:a', a, a.width, a.height);
  r.upload('pv:b', b, b.width, b.height);
}

/**
 * Use the current preview frame as the effect sample (falls back to the
 * built-in picture). Thumbnails re-render.
 */
export function previewOnFrame(on: boolean) {
  useFrame = on;
  const r = get();
  if (!r) return;
  uploadSamples(r);
  sourceVersion++;
  for (const fn of listeners) fn();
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
    { type: 'layer', layer: layer('pv:a') },
    { type: 'effect', pass: { id: effectId, params: def.params.map((p) => def.thumbParams?.[p.key] ?? p.def), time, progress: time / loop, intensity: 1 } },
  ], out);
}

/** Draw transition `id` between the two samples at `progress` (0..1) into `out`. */
export function drawTransition(id: string, progress: number, out: HTMLCanvasElement) {
  const r = get();
  if (!r) return;
  blit(r, [{ type: 'transition', id, progress: Math.min(1, Math.max(0, progress)), params: [], from: layer('pv:a'), to: layer('pv:b') }], out);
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
