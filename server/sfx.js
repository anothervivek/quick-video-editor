// Built-in sound effects (assets/sfx, made by scripts/make-sfx.mjs). Using one
// copies it into the media folder so the edit only ever refers to media files.

import fs from 'node:fs';
import path from 'node:path';
import { ROOT, DIRS } from './paths.js';
import { probe } from './media.js';
import { FFMPEG } from './bin.js';

export const SFX_DIR = path.join(ROOT, 'assets', 'sfx');
const INDEX = path.join(SFX_DIR, 'index.json');

let cache = null;

/** The sound list. Running from source, missing sounds are generated on first use. */
export async function listSfx() {
  if (cache) return cache;
  if (!fs.existsSync(INDEX)) {
    try {
      const { ensureSfx } = await import('../scripts/make-sfx.mjs');
      ensureSfx({ ffmpeg: FFMPEG });
    } catch (err) {
      console.error('Could not generate sound effects:', err.message);
      return [];
    }
  }
  try {
    cache = JSON.parse(fs.readFileSync(INDEX, 'utf8')).filter((s) => fs.existsSync(path.join(SFX_DIR, s.file)));
  } catch {
    cache = [];
  }
  return cache;
}

/** A media-list entry for a file in the media folder. */
export async function mediaItem(name) {
  const full = path.join(DIRS.media, name);
  return { name, ...(await probe(full)), mtime: fs.statSync(full).mtimeMs };
}

/** Copy a sound effect into media/ (once) and return its media item. */
export async function useSfx(id) {
  const s = (await listSfx()).find((x) => x.id === id);
  if (!s) throw Object.assign(new Error('Unknown sound effect'), { status: 404 });
  const src = path.join(SFX_DIR, s.file);
  const size = fs.statSync(src).size;
  // Reuse an identical copy from an earlier use.
  let name = `${s.name} (SFX).m4a`;
  for (let i = 2; ; i++) {
    const dest = path.join(DIRS.media, name);
    if (!fs.existsSync(dest)) { fs.copyFileSync(src, dest); break; }
    if (fs.statSync(dest).size === size) break;
    name = `${s.name} (SFX ${i}).m4a`;
  }
  return mediaItem(name);
}
