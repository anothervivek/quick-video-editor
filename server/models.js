// On-device AI models. Everything is downloaded once into <data>/.cache/models
// and then used offline; media never leaves the Mac.
//
//   speech to text   Whisper base (OpenAI, MIT), ONNX export by onnx-community with
//                    word-level alignment heads. ~135 MB (fp32 encoder + int8 decoder).
//   person matte     MediaPipe selfie segmenter (Google, Apache-2.0). ~250 KB .tflite,
//                    run in the renderer with @mediapipe/tasks-vision (wasm served locally).

import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { createRequire } from 'node:module';
import { DIRS } from './paths.js';

const require = createRequire(import.meta.url);

export const MODELS_DIR = path.join(DIRS.cache, 'models');

export const WHISPER = {
  id: 'onnx-community/whisper-base_timestamped',
  dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
  files: ['onnx/encoder_model.onnx', 'onnx/decoder_model_merged_quantized.onnx'],
  approxBytes: 135e6,
  license: 'MIT',
};

export const SEGMENTER = {
  url: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite',
  file: 'selfie_segmenter.tflite',
  approxBytes: 250e3,
  license: 'Apache-2.0',
};

export function ensureModelsDir() {
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  return MODELS_DIR;
}

/** Is the speech model already on disk (all weight files present)? */
export function whisperReady() {
  const base = path.join(MODELS_DIR, ...WHISPER.id.split('/'));
  return WHISPER.files.every((f) => fs.existsSync(path.join(base, f)));
}

export function segmenterPath() {
  return path.join(MODELS_DIR, SEGMENTER.file);
}

export function modelStatus() {
  return {
    whisper: { ready: whisperReady(), bytes: WHISPER.approxBytes, name: 'Whisper base', license: WHISPER.license },
    segmenter: { ready: fs.existsSync(segmenterPath()), bytes: SEGMENTER.approxBytes, name: 'Selfie segmenter', license: SEGMENTER.license },
  };
}

/** Download `url` to `dest` (atomically), following redirects. */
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

let segmenterDownload = null;

/** Path of the segmentation model, downloading it the first time. */
export async function ensureSegmenter() {
  const dest = segmenterPath();
  if (fs.existsSync(dest)) return dest;
  ensureModelsDir();
  segmenterDownload ??= download(SEGMENTER.url, dest).finally(() => { segmenterDownload = null; });
  return segmenterDownload;
}

/** Folder with MediaPipe's wasm runtime (served at /ai/mediapipe/wasm, never from a CDN). */
export function mediapipeWasmDir() {
  try {
    // The package's exports map hides package.json; its main entry sits next to wasm/.
    const dir = path.join(path.dirname(require.resolve('@mediapipe/tasks-vision')), 'wasm');
    return fs.existsSync(dir) ? dir : null;
  } catch {
    return null;
  }
}
