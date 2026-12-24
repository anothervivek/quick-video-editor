import fs from 'node:fs';
import path from 'node:path';
import { DIRS } from './paths.js';

export const LUT_EXT = new Set(['.png', '.cube', '.jpg', '.jpeg']);

/** Recursively list LUT files. Sub-folders become categories. */
export function listLuts() {
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; } // removed meanwhile
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      const ext = path.extname(entry.name).toLowerCase();
      if (!LUT_EXT.has(ext)) continue;
      const rel = path.relative(DIRS.luts, full).split(path.sep).join('/');
      const stat = fs.statSync(full, { throwIfNoEntry: false }); // a broken link
      if (!stat) continue;
      out.push({
        id: rel,
        name: path.basename(entry.name, path.extname(entry.name)),
        category: path.dirname(rel) === '.' ? '' : path.dirname(rel),
        ext: ext.slice(1),
        mtime: stat.mtimeMs,
      });
    }
  };
  walk(DIRS.luts);
  return out.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
}

/** Calls `onChange` (debounced) whenever something in luts/ changes. */
export function watchLuts(onChange) {
  let timer = null;
  try {
    fs.watch(DIRS.luts, { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(onChange, 300);
    }).on('error', (err) => console.warn('LUT folder watch stopped:', err.message));
  } catch (err) {
    console.warn('LUT folder watch unavailable:', err.message);
  }
}
