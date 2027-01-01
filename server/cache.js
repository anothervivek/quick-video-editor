// Keeps .cache from growing for ever. Everything in the folders below is made
// from the user's media and is made again when needed, so the copies that went
// unused the longest are removed once the total passes the limit. Media,
// projects, versions, exports and the downloaded AI models are never touched.

import fs from 'node:fs';
import path from 'node:path';
import { DIRS } from './paths.js';

const DERIVED = ['thumbs', 'strips', 'proxy', 'proxy-lo', 'waves', 'stab', 'rev', 'smooth', 'afx', 'captions', 'matte', 'render'];
const GB = 1024 ** 3;
const MAX = 20 * GB;
const DAY = 86_400_000;
const KEEP = 2 * DAY; // used this recently: stays whatever the total (an open project may be playing it)
const UNFINISHED = /\.part(\.[a-z0-9]+)?$|\.parts$|\.tmp$/i;

const touched = new Map(); // file -> when its time was last set
/** Note that a cached file is being used. (Set here because systems often don't record reads.) */
export function touch(file) {
  const now = Date.now();
  if (now - (touched.get(file) ?? 0) < 3600_000) return;
  touched.set(file, now);
  fs.stat(file, (err, st) => { if (!err) fs.utimes(file, new Date(now), st.mtime, () => {}); });
}

/** Express middleware: files served from `dir` count as used. */
export const touchServed = (dir) => (req, res, next) => {
  const name = path.basename(decodeURIComponent(req.path));
  if (name) touch(path.join(dir, name));
  next();
};

/**
 * Remove the longest unused files until the total fits. `max` defaults to
 * 20 GB, or half of what the disk has left (at least 2 GB) when that is less.
 * Also removes what killed renders left behind. Answers { files, bytes, removed, freed }.
 */
export async function trimCache({ max, now = Date.now(), keep = KEEP } = {}) {
  const items = [];
  for (const sub of DERIVED) {
    const dir = path.join(DIRS.cache, sub);
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(dir, e.name);
      const st = await fs.promises.stat(file).catch(() => null);
      if (!st) continue;
      const used = Math.max(st.atimeMs, st.mtimeMs);
      if (UNFINISHED.test(e.name)) {
        if (now - st.mtimeMs > DAY) await fs.promises.rm(file, { recursive: true, force: true }).catch(() => {});
      } else if (e.isFile()) items.push({ file, size: st.size, used });
    }
  }
  // Raw recordings are deleted once converted; one that is days old belongs to a run that was killed.
  for (const name of await fs.promises.readdir(DIRS.cache).catch(() => [])) {
    if (!/^rec-[\w-]+\.bin$/.test(name)) continue;
    const file = path.join(DIRS.cache, name);
    const st = await fs.promises.stat(file).catch(() => null);
    if (st && now - st.mtimeMs > 7 * DAY) await fs.promises.rm(file, { force: true }).catch(() => {});
  }
  const bytes = items.reduce((n, f) => n + f.size, 0);
  if (max === undefined) {
    const disk = await fs.promises.statfs(DIRS.cache).catch(() => null);
    max = disk ? Math.min(MAX, Math.max(2 * GB, (disk.bavail * disk.bsize + bytes) / 2)) : MAX;
  }
  let total = bytes, removed = 0;
  for (const f of items.sort((a, b) => a.used - b.used)) {
    if (total <= max || now - f.used < keep) break;
    try { await fs.promises.rm(f.file); total -= f.size; removed++; } catch { /* in use */ }
  }
  return { files: items.length, bytes, removed, freed: bytes - total };
}

/** Trim a while after the start and then a few times a day. */
export function keepCacheSmall() {
  const go = () => trimCache().then((r) => { if (r.removed) console.log(`Cache: removed ${r.removed} unused files (${Math.round(r.freed / 1e6)} MB)`); }).catch((err) => console.error('Cache:', err.message));
  setTimeout(go, 60_000).unref();
  setInterval(go, 6 * 3600_000).unref();
}
