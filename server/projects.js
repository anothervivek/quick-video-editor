// Saved project files: <data>/projects/<name>.qve.json
//
//   GET    /api/projects            -> [{ name, mtime, size }] newest first
//   GET    /api/projects/:name      -> the saved file ({ version, project, params })
//   PUT    /api/projects/:name      -> write it (body: { project, params }); answers { name, file }
//   DELETE /api/projects/:name      -> remove it
//   POST   /api/export-frame?name=  -> body is a PNG; written to exports/ and revealed in Finder

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import express from 'express';
import { DATA, DIRS, safeJoin, uniquePath } from './paths.js';

export const PROJECTS_DIR = path.join(DATA, 'projects');
const EXT = '.qve.json';

const cleanName = (name) => String(name || '').replace(/\.qve\.json$/i, '').replace(/[/\\:*?"<>|]+/g, '-').trim().slice(0, 120);

function projectFile(name) {
  const clean = cleanName(name);
  if (!clean) throw Object.assign(new Error('Give the project a name'), { status: 400 });
  return safeJoin(PROJECTS_DIR, clean + EXT);
}

export function registerProjects(app, h) {
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });

  app.get('/api/projects', h((req, res) => {
    fs.mkdirSync(PROJECTS_DIR, { recursive: true });
    const items = fs.readdirSync(PROJECTS_DIR)
      .filter((f) => f.endsWith(EXT))
      .map((f) => {
        try {
          const st = fs.statSync(path.join(PROJECTS_DIR, f));
          return { name: f.slice(0, -EXT.length), mtime: st.mtimeMs, size: st.size };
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

  app.put('/api/projects/:name', express.json({ limit: '64mb' }), h((req, res) => {
    const file = projectFile(req.params.name);
    fs.mkdirSync(PROJECTS_DIR, { recursive: true });
    const body = { version: 1, savedAt: new Date().toISOString(), project: req.body?.project, params: req.body?.params };
    fs.writeFileSync(file + '.tmp', JSON.stringify(body));
    fs.renameSync(file + '.tmp', file);
    res.json({ name: path.basename(file, EXT), file });
  }));

  app.delete('/api/projects/:name', h((req, res) => {
    fs.rmSync(projectFile(req.params.name), { force: true });
    res.json({ ok: true });
  }));

  // A still of the current frame (PNG) into the exports folder.
  app.post('/api/export-frame', h(async (req, res) => {
    const base = String(req.query.name || 'Frame').replace(/\.png$/i, '');
    const dest = uniquePath(DIRS.exports, base, '.png');
    await new Promise((resolve, reject) => {
      const tmp = dest + '.uploading';
      const out = fs.createWriteStream(tmp);
      req.pipe(out);
      out.on('finish', () => { fs.renameSync(tmp, dest); resolve(); });
      out.on('error', reject);
      req.on('error', reject);
    });
    if (req.query.reveal !== '0') spawn('open', ['-R', dest]);
    res.json({ fileName: path.basename(dest) });
  }));
}
