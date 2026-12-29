// Custom shaders kept by the app (web/src/lib/fx) and shader packs:
//   GET  /api/shaders            -> { 'sh:...': shader } ("My shaders", every project sees them)
//   PUT  /api/shaders            -> replace them
//   POST /api/shaders/pack       { name, content } -> { file, path } (written to the exports folder as .qvfx)
//   GET  /api/shaders/pack?path= -> the text of a .qvfx file

import fs from 'node:fs';
import path from 'node:path';
import { DATA, DIRS, uniquePath } from './paths.js';
import { writeAtomic } from './files.js';

const FILE = path.join(DATA, 'shaders.json');
const MAX = 8_000_000;
const fail = (status, message) => Object.assign(new Error(message), { status });

export function registerShaders(app, h, express) {
  app.get('/api/shaders', h((req, res) => {
    let map = {};
    try { map = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw fail(500, 'Your shader library could not be read (shaders.json)'); }
    res.json(map && typeof map === 'object' && !Array.isArray(map) ? map : {});
  }));
  app.put('/api/shaders', express.json({ limit: MAX }), h(async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw fail(400, 'Expected shaders by id');
    await writeAtomic(FILE, JSON.stringify(req.body));
    res.json({ ok: true });
  }));
  app.post('/api/shaders/pack', express.json({ limit: MAX }), h(async (req, res) => {
    const content = String(req.body?.content || '');
    if (!content) throw fail(400, 'Nothing to save');
    const file = uniquePath(DIRS.exports, String(req.body?.name || 'Shaders').replace(/\.qvfx$/i, ''), '.qvfx');
    await writeAtomic(file, content);
    res.json({ file: path.basename(file), path: file });
  }));
  app.get('/api/shaders/pack', h(async (req, res) => {
    const file = String(req.query.path || '');
    if (!path.isAbsolute(file) || !/\.qvfx$/i.test(file)) throw fail(400, 'Give the full path of a .qvfx file');
    const st = await fs.promises.stat(file).catch(() => null);
    if (!st?.isFile()) throw fail(404, 'There is no such file');
    if (st.size > MAX) throw fail(413, 'This pack is too big');
    res.type('text/plain').send(await fs.promises.readFile(file, 'utf8'));
  }));
}
