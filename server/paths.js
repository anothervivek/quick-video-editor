import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Where the user's files live. Running from source (npm start) keeps them in
 * the project folder; the desktop app sets QVE_DATA to ~/Documents/Quick Video Editor.
 */
export const DATA = process.env.QVE_DATA ? path.resolve(process.env.QVE_DATA) : ROOT;

export const DIRS = {
  luts: path.join(DATA, 'luts'),
  media: path.join(DATA, 'media'),
  exports: path.join(DATA, 'exports'),
  presets: path.join(DATA, 'presets'),
  cache: path.join(DATA, '.cache'),
};

export const SESSION_FILE = path.join(DATA, '.session.json');
/** The user's own color looks (saved and installed packs), one small JSON array. */
export const LOOKS_FILE = path.join(DATA, 'looks.json');

export function ensureDirs() {
  const fresh = !fs.existsSync(DIRS.luts);
  for (const dir of Object.values(DIRS)) fs.mkdirSync(dir, { recursive: true });
  for (const sub of ['thumbs', 'strips', 'proxy', 'waves', 'stab', 'rev']) fs.mkdirSync(path.join(DIRS.cache, sub), { recursive: true });
  // First launch of the app: start the LUT library with the bundled examples.
  const seed = process.env.QVE_SEED_LUTS;
  if (fresh && seed && fs.existsSync(seed)) fs.cpSync(seed, path.join(DIRS.luts, 'Examples'), { recursive: true });
}

/** Resolve `rel` inside `base`, refusing anything that escapes it. */
export function safeJoin(base, rel) {
  const full = path.resolve(base, rel);
  if (full !== base && !full.startsWith(base + path.sep)) throw new Error('Invalid path');
  return full;
}

/** Pick a file name in `dir` that does not exist yet: "name.ext", "name (2).ext", ... */
export function uniquePath(dir, base, ext) {
  const clean = base.replace(/[/\\:*?"<>|]+/g, '-').trim() || 'export';
  let candidate = path.join(dir, clean + ext);
  for (let i = 2; fs.existsSync(candidate); i++) candidate = path.join(dir, `${clean} (${i})${ext}`);
  return candidate;
}
