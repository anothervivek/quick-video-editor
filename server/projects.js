// Saved project files: <data>/projects/<name>.qve.json
//
//   GET    /api/projects            -> [{ name, mtime, size, duration, w, h, clips, thumb }] newest first
//   GET    /api/projects/:name      -> the saved file ({ version, project, params, meta })
//   PUT    /api/projects/:name      -> write it (body: { project, params, meta }); answers { name, file }
//   DELETE /api/projects/:name      -> move it (and its thumbnail) to the Trash
//   PUT    /api/projects/:name/thumb       -> body is a JPEG: the project's thumbnail (<name>.qve.jpg)
//   GET    /api/projects/:name/thumb
//   POST   /api/projects/:name/rename      -> { to }; answers { name }
//   POST   /api/projects/:name/duplicate   -> answers { name } ("<name> copy", "<name> copy 2", ...)
//   POST   /api/export-frame?name=  -> body is a PNG; written to exports/ and shown in Finder / Explorer
//   POST   /api/export-text?name=   -> body is text; written to exports/ as <name> (.txt)

import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { DATA, DIRS, reservedName, safeJoin, uniquePath } from './paths.js';
import { receiveFile, rename, writeAtomic } from './files.js';
import { trashFile, reveal } from './native.js';

export const PROJECTS_DIR = path.join(DATA, 'projects');
const EXT = '.qve.json';

const cleanName = (name) => String(name || '').replace(/\.qve\.json$/i, '').replace(/[/\\:*?"<>|]+/g, '-').trim().slice(0, 120);

function projectFile(name) {
  const clean = cleanName(name);
  if (!clean) throw Object.assign(new Error('Give the project a name'), { status: 400 });
  if (process.platform === 'win32' && reservedName(clean)) throw Object.assign(new Error(`Windows doesn’t allow the name “${clean}”; pick another one`), { status: 400 });
  return safeJoin(PROJECTS_DIR, clean + EXT);
}
const thumbFile = (file) => file.slice(0, -EXT.length) + '.qve.jpg';

const summaries = new Map(); // file -> { stamp, summary }: reading every project again for each list is slow
function summary(file, st) {
  const stamp = `${st.mtimeMs} ${st.size}`;
  const hit = summaries.get(file);
  if (hit?.stamp === stamp) return hit.summary;
  const made = summarize(file);
  summaries.set(file, { stamp, summary: made });
  return made;
}

/** Duration, size and clip count of a saved project (from its meta, or worked out from the clips). */
function summarize(file) {
  try {
    const body = JSON.parse(fs.readFileSync(file, 'utf8'));
    const p = body.project || {};
    const clips = Array.isArray(p.clips) ? p.clips : [];
    const duration = Number(body.meta?.duration) || clips.reduce((m, c) => {
      const speed = Number(c.speed) > 0 ? Number(c.speed) : 1;
      const len = c.kind === 'video' || c.kind === 'audio' ? (Number(c.out) - Number(c.in)) / speed : Number(c.out) - Number(c.in);
      return Math.max(m, (Number(c.start) || 0) + (Number.isFinite(len) ? len : 0));
    }, 0);
    const first = clips.filter((c) => (c.kind === 'video' || c.kind === 'image') && c.media).sort((a, b) => a.start - b.start)[0];
    return { duration, w: Number(p.canvas?.w) || 0, h: Number(p.canvas?.h) || 0, clips: clips.length, firstMedia: first?.media ?? null };
  } catch {
    return { duration: 0, w: 0, h: 0, clips: 0, firstMedia: null };
  }
}

export function registerProjects(app, h) {
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });

  app.get('/api/projects', h((req, res) => {
    fs.mkdirSync(PROJECTS_DIR, { recursive: true });
    const items = fs.readdirSync(PROJECTS_DIR)
      .filter((f) => f.endsWith(EXT))
      .map((f) => {
        try {
          const file = path.join(PROJECTS_DIR, f);
          const st = fs.statSync(file);
          const thumb = fs.existsSync(thumbFile(file)) ? fs.statSync(thumbFile(file)).mtimeMs : 0;
          return { name: f.slice(0, -EXT.length), mtime: st.mtimeMs, size: st.size, ...summary(file, st), thumb };
        } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);
    res.json(items);
  }));

  app.get('/api/projects/:name', h((req, res) => {
    const file = projectFile(req.params.name);
    if (!fs.existsSync(file)) return res.status(404).json({ error: 'No such project' });
    res.type('json').send(fs.readFileSync(file, 'utf8'));
  }));

  app.put('/api/projects/:name', express.json({ limit: '64mb' }), h(async (req, res) => {
    const file = projectFile(req.params.name);
    fs.mkdirSync(PROJECTS_DIR, { recursive: true });
    const body = { version: 1, savedAt: new Date().toISOString(), project: req.body?.project, params: req.body?.params, meta: req.body?.meta };
    if (!body.project || typeof body.project !== 'object') return res.status(400).json({ error: 'There is no project to save' });
    await writeAtomic(file, JSON.stringify(body));
    res.json({ name: path.basename(file, EXT), file });
  }));

  app.delete('/api/projects/:name', h(async (req, res) => {
    const file = projectFile(req.params.name);
    await trashFile(file);
    await trashFile(thumbFile(file));
    res.json({ ok: true });
  }));

  app.put('/api/projects/:name/thumb', h(async (req, res) => {
    const file = projectFile(req.params.name);
    if (!fs.existsSync(file)) return res.status(404).json({ error: 'No such project' });
    await receiveFile(req, PROJECTS_DIR, thumbFile(file));
    res.json({ ok: true });
  }));

  app.get('/api/projects/:name/thumb', h((req, res) => {
    const thumb = thumbFile(projectFile(req.params.name));
    if (!fs.existsSync(thumb)) return res.status(404).json({ error: 'No thumbnail' });
    res.sendFile(thumb);
  }));

  app.post('/api/projects/:name/rename', express.json(), h(async (req, res) => {
    const from = projectFile(req.params.name);
    const to = projectFile(req.body?.to);
    if (!fs.existsSync(from)) return res.status(404).json({ error: 'No such project' });
    if (to.toLowerCase() !== from.toLowerCase() && fs.existsSync(to)) return res.status(409).json({ error: 'A project with that name already exists' });
    const body = JSON.parse(fs.readFileSync(from, 'utf8'));
    const name = path.basename(to, EXT);
    if (body.project) body.project.name = name;
    if (to !== from) await rename(from, to); // also when only the capitals change
    if (fs.existsSync(thumbFile(from)) && to !== from) await rename(thumbFile(from), thumbFile(to));
    await writeAtomic(to, JSON.stringify(body));
    res.json({ name });
  }));

  app.post('/api/projects/:name/duplicate', h(async (req, res) => {
    const from = projectFile(req.params.name);
    if (!fs.existsSync(from)) return res.status(404).json({ error: 'No such project' });
    const base = path.basename(from, EXT);
    let name = `${base} copy`;
    for (let i = 2; fs.existsSync(projectFile(name)); i++) name = `${base} copy ${i}`;
    const to = projectFile(name);
    const body = JSON.parse(fs.readFileSync(from, 'utf8'));
    if (body.project) body.project.name = name;
    await writeAtomic(to, JSON.stringify(body));
    if (fs.existsSync(thumbFile(from))) fs.copyFileSync(thumbFile(from), thumbFile(to));
    res.json({ name });
  }));

  // A text file into the exports folder (YouTube chapters next to a video).
  app.post('/api/export-text', express.text({ limit: '1mb', type: '*/*' }), h(async (req, res) => {
    const base = String(req.query.name || 'Chapters').replace(/\.txt$/i, '');
    const dest = uniquePath(DIRS.exports, base, '.txt');
    await writeAtomic(dest, typeof req.body === 'string' ? req.body : '');
    res.json({ fileName: path.basename(dest) });
  }));

  // A still of the current frame (PNG) into the exports folder.
  app.post('/api/export-frame', h(async (req, res) => {
    const base = String(req.query.name || 'Frame').replace(/\.png$/i, '');
    const dest = await receiveFile(req, DIRS.exports, () => uniquePath(DIRS.exports, base, '.png'));
    if (req.query.reveal !== '0') reveal(dest);
    res.json({ fileName: path.basename(dest) });
  }));
}
