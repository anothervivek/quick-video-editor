// On-device vision models (MediaPipe tasks, Apache-2.0), loaded on first use.
// The models are downloaded once by the server (server/vision.js) and served
// from /api/ai/model/<id>; the wasm runtime comes from our own server too.

import type { FaceDetector, InteractiveSegmenter, ObjectDetector } from '@mediapipe/tasks-vision';
import { aiApi } from './api';

type Delegate = 'GPU' | 'CPU';
const modelUrl = (id: string) => `/api/ai/model/${id}`;

let fileset: Promise<unknown> | null = null;
export async function vision() {
  const mp = await import('@mediapipe/tasks-vision');
  fileset ??= mp.FilesetResolver.forVisionTasks(aiApi.mediapipeWasm);
  return { mp, fs: (await fileset) as Awaited<ReturnType<typeof mp.FilesetResolver.forVisionTasks>> };
}

/** Load a task with the GPU delegate, falling back to the CPU. */
function once<T>(make: (delegate: Delegate) => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => {
    p ??= make('GPU').catch((err) => {
      console.warn('Vision: GPU delegate failed, using CPU', err);
      return make('CPU');
    }).catch((err) => { p = null; throw err; });
    return p;
  };
}

export const loadFaceDetector = once<FaceDetector>(async (delegate) => {
  const { mp, fs } = await vision();
  return mp.FaceDetector.createFromOptions(fs, {
    baseOptions: { modelAssetPath: modelUrl('face'), delegate },
    runningMode: 'IMAGE',
    minDetectionConfidence: 0.5,
  });
});

export const loadObjectDetector = once<ObjectDetector>(async (delegate) => {
  const { mp, fs } = await vision();
  return mp.ObjectDetector.createFromOptions(fs, {
    baseOptions: { modelAssetPath: modelUrl('object'), delegate },
    runningMode: 'IMAGE',
    scoreThreshold: 0.35,
    maxResults: 8,
  });
});

export const loadInteractiveSegmenter = once<InteractiveSegmenter>(async (delegate) => {
  const { mp, fs } = await vision();
  return mp.InteractiveSegmenter.createFromOptions(fs, {
    baseOptions: { modelAssetPath: modelUrl('magic'), delegate },
  });
});

/** A reusable 2D canvas holding RGBA pixels, as MediaPipe input. */
export function pixelCanvas() {
  const cv = document.createElement('canvas');
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  return {
    cv,
    ctx,
    put(rgba: Uint8Array, w: number, h: number) {
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, w * h * 4), w, h), 0, 0);
      return cv;
    },
    draw(src: CanvasImageSource, w: number, h: number) {
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      ctx.drawImage(src, 0, 0, w, h);
      return cv;
    },
  };
}
