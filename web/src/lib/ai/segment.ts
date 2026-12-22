// Person segmentation ("remove background") with MediaPipe's selfie segmenter
// (Apache-2.0), on the Mac: the wasm runtime is served by our own server from
// node_modules and the model is downloaded once into the models folder.
//
// API
//   segmentFrame(rgba, w, h) -> Promise<Uint8Array | null>
//       Mask for one RGBA frame (w*h*4, top row first). Returns RGBA w*h*4 with
//       red = keep (person), ready for renderer.uploadRaw('matte:'+clipId, ...).
//       Used by the exporter through setExportSegmenter (lib/matte.ts).
//   installMatteProvider()
//       Registers the preview matte provider with the engine: for a clip with
//       removeBg it segments the clip's current video frame (at most once per
//       displayed frame) and uploads texture 'matte:'+clipId.
//
// Preview and export run the same steps (downscale to SEG_SIZE, segment,
// soften the edge), so they match.

import type { ImageSegmenter } from '@mediapipe/tasks-vision';
import type { Renderer } from '../renderer';
import type { Clip } from '../project';
import { elementFor, invalidate, setMatteProvider } from '../engine';
import { api } from '../api';
import { toast } from '../editor';
import { setExportSegmenter } from '../matte';
import { aiApi } from './api';

/** Longest side of the image the model sees (the model itself is 256x256). */
const SEG_SIZE = 256;

let segmenter: ImageSegmenter | null = null;
let loading: Promise<ImageSegmenter | null> | null = null;
let failed = false;

/** Load MediaPipe and the model (once). */
export function loadSegmenter(): Promise<ImageSegmenter | null> {
  if (segmenter) return Promise.resolve(segmenter);
  if (loading) return loading;
  loading = (async () => {
    const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision');
    const fileset = await FilesetResolver.forVisionTasks(aiApi.mediapipeWasm);
    const make = (delegate: 'GPU' | 'CPU') => ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: aiApi.segmenterModelUrl, delegate },
      runningMode: 'IMAGE',
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    });
    try {
      segmenter = await make('GPU');
    } catch (err) {
      console.warn('Segmenter: GPU delegate failed, using CPU', err);
      segmenter = await make('CPU');
    }
    return segmenter;
  })().catch((err) => {
    failed = true;
    loading = null;
    toast(`Background removal is unavailable: ${(err as Error).message}`);
    return null;
  });
  return loading;
}

export const segmenterReady = () => !!segmenter;

// ---------------------------------------------------------------- core

const small = document.createElement('canvas');
const smallCtx = small.getContext('2d', { willReadFrequently: true })!;

function fitSize(w: number, h: number) {
  const k = Math.min(1, SEG_SIZE / Math.max(w, h));
  return { sw: Math.max(1, Math.round(w * k)), sh: Math.max(1, Math.round(h * k)) };
}

/** Soft but clean edge: map confidence 0.25..0.75 to 0..1 with a smoothstep. */
const EDGE = new Uint8Array(256).map((_, i) => {
  const x = Math.min(1, Math.max(0, (i / 255 - 0.25) / 0.5));
  return Math.round(x * x * (3 - 2 * x) * 255);
});

/**
 * Segment whatever is drawn in the `small` canvas (sw x sh) and return the
 * person mask as RGBA (red = keep), sw x sh.
 */
function segmentSmall(seg: ImageSegmenter, sw: number, sh: number): Uint8Array | null {
  let out: Uint8Array | null = null;
  seg.segment(small, (result) => {
    const masks = result.confidenceMasks;
    if (!masks?.length) return;
    // One mask (person) for the selfie model; with two, the second is the person.
    const m = masks[masks.length > 1 ? 1 : 0];
    const f = m.getAsFloat32Array();
    const n = sw * sh;
    out = new Uint8Array(n * 4);
    for (let i = 0; i < n && i < f.length; i++) {
      const v = EDGE[Math.max(0, Math.min(255, Math.round(f[i] * 255)))];
      const o = i * 4;
      out[o] = v; out[o + 1] = v; out[o + 2] = v; out[o + 3] = 255;
    }
  });
  return out;
}

/** Draw a picture into the small canvas and segment it. */
function segmentSource(seg: ImageSegmenter, src: CanvasImageSource, w: number, h: number) {
  const { sw, sh } = fitSize(w, h);
  if (small.width !== sw || small.height !== sh) { small.width = sw; small.height = sh; }
  smallCtx.drawImage(src, 0, 0, sw, sh);
  const mask = segmentSmall(seg, sw, sh);
  return mask ? { mask, w: sw, h: sh } : null;
}

// ---------------------------------------------------------------- export

const full = document.createElement('canvas');
const fullCtx = full.getContext('2d', { willReadFrequently: true })!;
const maskCanvas = document.createElement('canvas');
const maskCtx = maskCanvas.getContext('2d', { willReadFrequently: true })!;

/**
 * Person mask for one RGBA frame (top row first). Returns RGBA w*h*4, red =
 * keep, or null if segmentation is unavailable.
 */
export async function segmentFrame(rgba: Uint8Array, w: number, h: number): Promise<Uint8Array | null> {
  const seg = await loadSegmenter();
  if (!seg) return null;
  if (full.width !== w || full.height !== h) { full.width = w; full.height = h; }
  fullCtx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, w * h * 4), w, h), 0, 0);
  const res = segmentSource(seg, full, w, h);
  if (!res) return null;
  // Scale the small mask up to the frame size (bilinear, like the preview's texture filtering).
  if (maskCanvas.width !== res.w || maskCanvas.height !== res.h) { maskCanvas.width = res.w; maskCanvas.height = res.h; }
  maskCtx.putImageData(new ImageData(new Uint8ClampedArray(res.mask.buffer as ArrayBuffer), res.w, res.h), 0, 0);
  fullCtx.imageSmoothingEnabled = true;
  fullCtx.imageSmoothingQuality = 'high';
  fullCtx.clearRect(0, 0, w, h);
  fullCtx.drawImage(maskCanvas, 0, 0, w, h);
  const big = fullCtx.getImageData(0, 0, w, h).data;
  return new Uint8Array(big.buffer, big.byteOffset, big.byteLength);
}

// ---------------------------------------------------------------- preview

interface Cached { stamp: string; key: string }
const cache = new Map<string, Cached>(); // clip id -> last segmented frame
const frameTimes = new WeakMap<HTMLVideoElement, number>(); // last presented frame's media time
const watched = new WeakSet<HTMLVideoElement>();
const stillImages = new Map<string, HTMLImageElement | 'loading'>();

/** Track the media time of each presented frame, so playback segments once per video frame (not per screen refresh). */
function watch(el: HTMLVideoElement) {
  if (watched.has(el) || !('requestVideoFrameCallback' in el)) return;
  watched.add(el);
  const onFrame = (_now: number, meta: { mediaTime: number }) => {
    frameTimes.set(el, meta.mediaTime);
    if (el.isConnected) el.requestVideoFrameCallback(onFrame);
  };
  el.requestVideoFrameCallback(onFrame);
}

function stillFor(name: string): HTMLImageElement | null {
  const got = stillImages.get(name);
  if (got && got !== 'loading') return got.complete && got.naturalWidth ? got : null;
  if (!got) {
    stillImages.set(name, 'loading');
    api.prepare(name).then(({ url }) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => invalidate();
      img.src = url;
      stillImages.set(name, img);
    }).catch(() => stillImages.delete(name));
  }
  return null;
}

/** Stats for checks: segmentations run and the time they took. */
export const matteStats = { runs: 0, ms: 0 };

function previewMatte(c: Clip, _sourceKey: string, r: Renderer): string | null {
  const key = 'matte:' + c.id;
  const have = r.hasTexture(key) ? key : null;
  if (!segmenter) {
    if (!failed) loadSegmenter().then((s) => { if (s) invalidate(); });
    return have;
  }
  let src: CanvasImageSource | null = null;
  let w = 0, h = 0, stamp = '';
  if (c.kind === 'video') {
    const el = elementFor(c.id);
    if (!(el instanceof HTMLVideoElement) || el.readyState < 2 || !el.videoWidth) return have;
    watch(el);
    const t = el.paused || el.seeking ? el.currentTime : frameTimes.get(el) ?? el.currentTime;
    src = el; w = el.videoWidth; h = el.videoHeight;
    stamp = `${el.currentSrc}|${t.toFixed(4)}`;
  } else if (c.kind === 'image' && c.media) {
    const img = stillFor(c.media);
    if (!img) return have;
    src = img; w = img.naturalWidth; h = img.naturalHeight;
    stamp = 'img:' + c.media;
  } else {
    return null;
  }
  const prev = cache.get(c.id);
  if (have && prev && prev.stamp === stamp) return key;
  const t0 = performance.now();
  const res = segmentSource(segmenter, src, w, h);
  matteStats.runs++;
  matteStats.ms += performance.now() - t0;
  if (!res) return have;
  r.uploadRaw(key, res.mask, res.w, res.h);
  cache.set(c.id, { stamp, key });
  return key;
}

let installed = false;
export function installMatteProvider() {
  if (installed) return;
  installed = true;
  setMatteProvider(previewMatte);
  setExportSegmenter(segmentFrame);
}
