// CapCut (and JianyingPro) projects on this computer, for lib/capcut.ts to
// convert. Nothing in CapCut's folders is ever written to.
//
//   GET  /api/capcut                       -> [{ folder, app, name, duration (s), modified (ms), locked }] newest first
//   POST /api/capcut/read {folder}         -> { name, draft, files: [{ path, name, size, missing }] }
//   POST /api/capcut/file {folder, path}   -> { name }: that file, copied into the media folder
//
// A project is a folder with draft_info.json (Mac) or draft_content.json (Windows).
// Newer versions can lock that file; then it isn't JSON and can't be read.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { DIRS, uniquePath } from './paths.js';
import { rename, tempName } from './files.js';
import { MEDIA_EXT } from './media.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const DRAFTS = path.join('User Data', 'Projects', 'com.lveditor.draft');
const PLACE = /^##_draftpath_placeholder_[^#]*##[\\/]*/;

function roots() {
  if (process.env.QVE_CAPCUT) return [['CapCut', process.env.QVE_CAPCUT]]; // tests
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local') : path.join(os.homedir(), 'Movies');
  return ['CapCut', 'JianyingPro'].map((app) => [app, path.join(base, app, DRAFTS)]);
}

const draftFile = (folder) => ['draft_info.json', 'draft_content.json'].map((f) => path.join(folder, f)).find((f) => fs.existsSync(f));
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const isLocked = (file) => { const fd = fs.openSync(file, 'r'); try { const b = Buffer.alloc(16); const n = fs.readSync(fd, b, 0, 16, 0); return !/^\uFEFF?\s*\{/.test(b.toString('utf8', 0, n)); } finally { fs.closeSync(fd); } };

function list() {
  const out = new Map();
  for (const [app, root] of roots()) {
    // Its own index knows the names, and projects kept in another folder.
    const known = readJson(path.join(root, 'root_meta_info.json'))?.all_draft_store ?? [];
    const meta = new Map(known.filter((d) => typeof d?.draft_fold_path === 'string').map((d) => [path.resolve(d.draft_fold_path), d]));
    let folders = [...meta.keys()];
    try { folders.push(...fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => path.join(root, d.name))); } catch { /* not installed */ }
    for (const folder of new Set(folders.map((f) => path.resolve(f)))) {
      try {
        const file = draftFile(folder);
        if (!file || out.has(folder)) continue;
        const m = meta.get(folder);
        out.set(folder, { folder, app, name: m?.draft_name || path.basename(folder), duration: (Number(m?.tm_duration) || 0) / 1e6, modified: fs.statSync(file).mtimeMs, locked: isLocked(file) });
      } catch { /* unreadable */ }
    }
  }
  return [...out.values()].sort((a, b) => b.modified - a.modified);
}

function read(folder) {
  folder = path.resolve(String(folder || ''));
  const file = draftFile(folder);
  if (!file) throw fail(400, 'That folder is not a CapCut project. Choose the folder that has draft_info.json or draft_content.json in it.');
  if (isLocked(file)) throw fail(422, 'CapCut saved this project in its locked format, which other apps can’t read');
  const draft = readJson(file);
  if (!Array.isArray(draft?.tracks) || !draft.materials) throw fail(422, 'This CapCut project can’t be read');
  return { folder, draft, name: list().find((p) => p.folder === folder)?.name ?? (readJson(path.join(folder, 'draft_meta_info.json'))?.draft_name || path.basename(folder)) };
}

/** Every media path a draft uses (the drafts inside compound clips too). */
function paths(draft, out = new Set()) {
  for (const kind of ['videos', 'audios']) for (const m of draft.materials?.[kind] ?? []) if (typeof m?.path === 'string' && m.path) out.add(m.path);
  for (const c of draft.materials?.canvases ?? []) if (typeof c?.image === 'string' && c.image) out.add(c.image);
  for (const d of draft.materials?.drafts ?? []) if (d?.draft) paths(d.draft, out);
  return out;
}

/** Where a path from the draft is on this computer, or null. */
function locate(folder, p) {
  const inside = PLACE.test(p), rel = p.replace(PLACE, '').replace(/\\/g, '/');
  const base = path.posix.basename(rel);
  for (const f of [inside ? path.join(folder, rel) : path.isAbsolute(rel) ? path.normalize(rel) : null, path.join(folder, 'Resources', base), path.join(folder, base)]) {
    if (f && MEDIA_EXT.has(path.extname(f).toLowerCase()) && fs.statSync(f, { throwIfNoEntry: false })?.isFile()) return f;
  }
  return null;
}

/** The start and end of both files are the same (whole files would take long). */
function same(a, b) {
  const size = fs.statSync(a).size;
  if (fs.statSync(b, { throwIfNoEntry: false })?.size !== size) return false;
  const ends = (f) => {
    const fd = fs.openSync(f, 'r'), h = crypto.createHash('sha1'), n = Math.min(size, 1 << 20), buf = Buffer.alloc(n);
    try { for (const at of [0, size - n]) { fs.readSync(fd, buf, 0, n, at); h.update(buf); } } finally { fs.closeSync(fd); }
    return h.digest('hex');
  };
  return ends(a) === ends(b);
}

async function bring(folder, p) {
  const d = read(folder);
  if (!paths(d.draft).has(p)) throw fail(400, 'This project doesn’t use that file');
  const from = locate(d.folder, p);
  if (!from) throw fail(404, `${path.posix.basename(p.replace(/\\/g, '/'))} was not found`);
  const { name, ext } = path.parse(from), e = ext.toLowerCase();
  // Imported before (this project again, or another one with the same file): used as it is.
  const had = path.join(DIRS.media, name + e);
  if (same(from, had)) return { name: path.basename(had) };
  const tmp = tempName(DIRS.media);
  try {
    await fs.promises.copyFile(from, tmp, fs.constants.COPYFILE_FICLONE);
    const dest = uniquePath(DIRS.media, name, e);
    await rename(tmp, dest);
    return { name: path.basename(dest) };
  } catch (err) { fs.rmSync(tmp, { force: true }); throw err; }
}

export function registerCapcut(app, h) {
  const json = express.json({ limit: '64kb' });
  app.get('/api/capcut', h(async (req, res) => res.json(list())));
  app.post('/api/capcut/read', json, h(async (req, res) => {
    const { folder, draft, name } = read(req.body?.folder);
    const files = [...paths(draft)].map((p) => { const f = locate(folder, p); return { path: p, name: path.posix.basename(p.replace(/\\/g, '/')), size: f ? fs.statSync(f).size : 0, missing: !f }; });
    res.json({ name, draft, files });
  }));
  app.post('/api/capcut/file', json, h(async (req, res) => res.json(await bring(req.body?.folder, String(req.body?.path || '')))));
}
