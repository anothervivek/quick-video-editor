// Vision tools: on-device models for auto reframe, object cutout and motion
// tracking (all run in the renderer with @mediapipe/tasks-vision), plus the
// smooth slow-motion renders (server/smooth.js).
//
// Models are Apache-2.0 MediaPipe models, downloaded once into
// <data>/.cache/models on first use and then served locally:
//   face       BlazeFace short range (~230 KB)   auto reframe: faces
//   object     EfficientDet-Lite0 (~7 MB)        auto reframe: people and objects
//   magic      Magic Touch v2 interactive segmenter (~30 MB)   object cutout

import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import express from 'express';
import { DIRS } from './paths.js';
import { MODELS_DIR, ensureModelsDir } from './models.js';
import { smoothStatus, startSmooth } from './smooth.js';

const BASE = 'https://storage.googleapis.com/mediapipe-models/';

export const VISION_MODELS = {
  face: { url: BASE + 'face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite', file: 'blaze_face_short_range.tflite', license: 'Apache-2.0' },
  object: { url: BASE + 'object_detector/efficientdet_lite0/float16/latest/efficientdet_lite0.tflite', file: 'efficientdet_lite0.tflite', license: 'Apache-2.0' },
  magic: { url: BASE + 'interactive_segmenter_v2/magic_touch/int8/1/interactive_segmentation.task', file: 'interactive_segmentation_v2.task', license: 'Apache-2.0' },
};

function download(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        resolve(download(new URL(res.headers.location, url).toString(), dest, redirects - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Model download failed (HTTP ${res.statusCode})`));
        return;
      }
      const tmp = dest + '.part';
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on('finish', () => { fs.renameSync(tmp, dest); resolve(dest); });
      out.on('error', reject);
      res.on('error', reject);
    }).on('error', (err) => reject(new Error(`Model download failed: ${err.message}`)));
  });
}

const downloads = new Map();

/** Path of a vision model, downloading it the first time. */
export async function ensureVisionModel(id) {
  const m = VISION_MODELS[id];
  if (!m) throw Object.assign(new Error('Unknown model'), { status: 404 });
  const dest = path.join(MODELS_DIR, m.file);
  if (fs.existsSync(dest)) return dest;
  ensureModelsDir();
  if (!downloads.has(id)) downloads.set(id, download(m.url, dest).finally(() => downloads.delete(id)));
  return downloads.get(id);
}

/** Routes for the vision tools. `h` wraps async handlers (errors become JSON). */
export function registerVision(app, h) {
  app.get('/api/ai/model/:id', h(async (req, res) => res.sendFile(await ensureVisionModel(req.params.id), { maxAge: '1y' })));
  app.get('/api/media/:name/smooth', h(async (req, res) => res.json(await smoothStatus(req.params.name, req.query))));
  app.post('/api/media/:name/smooth', h(async (req, res) => res.json(await startSmooth(req.params.name, req.query))));
  app.use('/cache/smooth', express.static(path.join(DIRS.cache, 'smooth')));
}
