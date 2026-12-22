import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DIRS = {
  luts: path.join(ROOT, 'luts'),
  media: path.join(ROOT, 'media'),
  exports: path.join(ROOT, 'exports'),
  presets: path.join(ROOT, 'presets'),
  cache: path.join(ROOT, '.cache'),
};

export function ensureDirs() {
  for (const dir of Object.values(DIRS)) fs.mkdirSync(dir, { recursive: true });
  for (const sub of ['thumbs', 'strips', 'proxy', 'waves']) fs.mkdirSync(path.join(DIRS.cache, sub), { recursive: true });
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
