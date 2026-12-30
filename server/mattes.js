// Finished cutouts: what the AI found in every frame of a video, kept as small gray pictures (white = keep), so
// playing and exporting read them instead of running the model again.
//
//   GET /api/media/:name/matte?kind=person&stab=...  -> { id, have: [block numbers] }
//   PUT /api/matte/:id/:n                            a block (made in the page: web/src/lib/ai/bake.ts)
//   GET /cache/matte/<id>-<n>.bin                    a block back
//
// `kind`: which model made them, or for an object cutout the clicks too. A block holds the frames n * 32 and on, gzipped
// behind a small header; the page reads and writes it, the server only keeps it. Blocks that nothing uses go with the
// rest of the cache (cache.js) and are made again.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { DIRS } from './paths.js';
import { mediaPath, probe } from './media.js';
import { writeAtomic } from './files.js';
import { touchServed } from './cache.js';

export const MATTE_DIR = path.join(DIRS.cache, 'matte');
const fail = (status, message) => Object.assign(new Error(message), { status });

/** The name the blocks of a video's cutout have. */
export async function matteId(name, kind, stab) {
  if (!/^[\w-]{1,48}$/.test(kind ?? '')) throw fail(400, 'Unknown kind of cutout');
  const info = await probe(mediaPath(name));
  return crypto.createHash('sha1').update(`${info.key}|${kind}|${stab && stab !== 'off' ? stab : ''}`).digest('hex').slice(0, 20);
}

export function matteBlocks(id) {
  let names = [];
  try { names = fs.readdirSync(MATTE_DIR); } catch { /* none yet */ }
  return names.filter((f) => f.startsWith(id + '-') && f.endsWith('.bin')).map((f) => Number(f.slice(id.length + 1, -4))).filter(Number.isInteger).sort((a, b) => a - b);
}

export async function saveMatteBlock(id, n, data) {
  fs.mkdirSync(MATTE_DIR, { recursive: true });
  await writeAtomic(path.join(MATTE_DIR, `${id}-${n}.bin`), data);
}

export function registerMattes(app, h) {
  app.get('/api/media/:name/matte', h(async (req, res) => {
    const id = await matteId(req.params.name, req.query.kind, req.query.stab);
    res.json({ id, have: matteBlocks(id) });
  }));
  app.put('/api/matte/:id/:n', express.raw({ type: () => true, limit: '16mb' }), h(async (req, res) => {
    const { id, n } = req.params;
    if (!/^[0-9a-f]{20}$/.test(id) || !/^\d{1,7}$/.test(n) || !req.body?.length) throw fail(400, 'Not a cutout');
    await saveMatteBlock(id, Number(n), req.body);
    res.json({ ok: true });
  }));
  app.use('/cache/matte', touchServed(MATTE_DIR), express.static(MATTE_DIR));
}
