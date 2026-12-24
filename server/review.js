// Review helpers:
//   POST /api/check/black  {items: [{media, in, out}]} -> [{media, in, out, black: [[t0, t1], ...]}]  (source seconds)
//   GET  /api/nle/info     -> {mediaDir}  (absolute paths for editing-app timelines)
//   POST /api/nle/save     {name, ext, content} -> {file, path}  (written to the exports folder)
//   GET  /api/media/fingerprints?size=N -> [{name, fp}]  (media files of that byte size, for duplicate checks)

import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { FFMPEG, spawnTool } from './bin.js';
import { mediaPath, unfinished } from './media.js';
import { DIRS, uniquePath } from './paths.js';

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const fail = (status, message) => Object.assign(new Error(message), { status });

/** Stretches of (near) black picture in a source range, via ffmpeg blackdetect on a small copy. */
function blackRanges(file, from, to) {
  return new Promise((resolve) => {
    const args = ['-hide_banner', '-nostats', '-ss', from.toFixed(3), ...(to > from ? ['-t', (to - from).toFixed(3)] : []), '-i', file,
      '-an', '-vf', 'scale=160:-2,blackdetect=d=0.04:pix_th=0.08:pic_th=0.97', '-f', 'null', '-'];
    const proc = spawnTool(FFMPEG, args);
    let err = '';
    proc.stderr.on('data', (d) => { err += d; if (err.length > 2e6) err = err.slice(-1e6); });
    proc.on('error', () => resolve([]));
    proc.on('close', () => {
      const out = [];
      for (const m of err.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)/g)) out.push([from + Number(m[1]), from + Number(m[2])]);
      resolve(out);
    });
  });
}

/**
 * A cheap content fingerprint: size plus the first and last MiB. Must match
 * fingerprintFile() in web/src/lib/review/duplicates.ts.
 */
const CHUNK = 1 << 20;
const fpCache = new Map(); // path -> {size, mtime, fp}
async function fingerprint(file) {
  const st = await fs.promises.stat(file);
  const hit = fpCache.get(file);
  if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.fp;
  const fh = await fs.promises.open(file, 'r');
  try {
    const head = Buffer.alloc(Math.min(CHUNK, st.size));
    await fh.read(head, 0, head.length, 0);
    const tailLen = Math.min(CHUNK, Math.max(0, st.size - head.length));
    const tail = Buffer.alloc(tailLen);
    if (tailLen) await fh.read(tail, 0, tailLen, st.size - tailLen);
    const fp = crypto.createHash('sha1').update(String(st.size)).update(head).update(tail).digest('hex');
    fpCache.set(file, { size: st.size, mtime: st.mtimeMs, fp });
    return fp;
  } finally { await fh.close(); }
}

export function registerReview(app, h, express) {
  app.get('/api/media/fingerprints', h(async (req, res) => {
    const size = num(req.query.size, -1);
    const out = [];
    for (const name of fs.readdirSync(DIRS.media)) {
      if (name.startsWith('.') || unfinished(name)) continue;
      const full = path.join(DIRS.media, name);
      let st; try { st = fs.statSync(full); } catch { continue; }
      if (!st.isFile() || st.size !== size) continue;
      out.push({ name, fp: await fingerprint(full) });
    }
    res.json(out);
  }));

  app.post('/api/check/black', express.json({ limit: '1mb' }), h(async (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 200) : [];
    const out = [];
    for (const it of items) {
      let file;
      try { file = mediaPath(String(it.media || '')); } catch { continue; }
      const from = Math.max(0, num(it.in)), to = Math.max(from, num(it.out));
      out.push({ media: it.media, in: from, out: to, black: await blackRanges(file, from, to) });
    }
    res.json(out);
  }));

  app.get('/api/nle/info', (req, res) => res.json({
    // The page puts "file://" in front of this: on Windows C:\Users\me becomes /C:/Users/me.
    mediaDir: path.sep === '\\' ? '/' + DIRS.media.replaceAll('\\', '/') : DIRS.media,
  }));

  app.post('/api/nle/save', express.json({ limit: '32mb' }), h(async (req, res) => {
    const ext = String(req.body?.ext || '');
    if (!['.fcpxml', '.xml', '.edl', '.txt'].includes(ext)) throw fail(400, 'Unsupported file type');
    const content = String(req.body?.content || '');
    if (!content) throw fail(400, 'Nothing to save');
    const file = uniquePath(DIRS.exports, String(req.body?.name || 'Timeline'), ext);
    fs.writeFileSync(file, content);
    res.json({ file: path.basename(file), path: file });
  }));
}
