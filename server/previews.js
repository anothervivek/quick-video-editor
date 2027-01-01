// Rendered previews: heavy parts of a timeline as finished files, so they play smoothly (web/src/lib/prerender.ts).
// They come in through the export (render-export.js, output.preview) and are kept in .cache/render as <id>.mp4 with
// a <id>.json that says which pieces of an edit it shows. They go with the rest of the cache (cache.js).

import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { DIRS } from './paths.js';
import { rename, writeAtomic } from './files.js';
import { touchServed } from './cache.js';

export const RENDER_DIR = path.join(DIRS.cache, 'render');
const MOST = 200; // files looked at, the newest first

/** Where a preview is written while it is made, and what makes it count. */
export function previewOutput(preview) {
  const { id, pieces } = preview;
  if (!/^[a-z0-9]{6,60}$/.test(id ?? '') || !Array.isArray(pieces) || !pieces.length) throw Object.assign(new Error('Not a preview'), { status: 400 });
  fs.mkdirSync(RENDER_DIR, { recursive: true });
  const part = path.join(RENDER_DIR, `${id}.part.mp4`);
  return { part, async done() { await rename(part, path.join(RENDER_DIR, `${id}.mp4`)); await writeAtomic(path.join(RENDER_DIR, `${id}.json`), JSON.stringify(preview)); } };
}

export async function listPreviews() {
  const names = new Set(await fs.promises.readdir(RENDER_DIR).catch(() => []));
  const all = await Promise.all([...names].filter((n) => n.endsWith('.json')).map(async (n) => {
    const file = path.join(RENDER_DIR, n);
    if (!names.has(n.replace(/json$/, 'mp4'))) { await fs.promises.rm(file, { force: true }); return null; }
    try { return { at: (await fs.promises.stat(file)).mtimeMs, v: JSON.parse(await fs.promises.readFile(file, 'utf8')) }; } catch { return null; }
  }));
  return all.filter(Boolean).sort((a, b) => b.at - a.at).slice(0, MOST).map((x) => x.v);
}

export function registerPreviews(app, h) {
  app.get('/api/previews', h(async (_req, res) => res.json(await listPreviews())));
  app.use('/cache/render', touchServed(RENDER_DIR), express.static(RENDER_DIR));
}
