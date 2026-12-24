// Version history, crash recovery and relinking missing media (web/src/lib/versions/*).
//
// Versions: <data>/versions/<project key>/<id>.json (+ <id>.jpg thumbnail)
//   GET    /api/versions?project=key        -> [{ id, at, reason, label, clips, duration, w, h, thumb }] newest first
//   POST   /api/versions                    {project: key, reason, label?, data: {project, params}, meta} -> { id }
//   PUT    /api/versions/:key/:id/thumb     body: JPEG
//   GET    /api/versions/:key/:id           -> the saved version
//   GET    /api/versions/:key/:id/thumb
//   DELETE /api/versions/:key/:id
//
// Crash recovery: a marker file says the app is running; it is removed when the
// process exits normally. If it is still there at the next start (and its process
// is gone), the last run ended unexpectedly.
//   GET  /api/recovery          -> { unclean, startedAt, session: { savedAt, clips, duration, name } | null }
//   POST /api/recovery/dismiss
//
// Relink:
//   POST /api/relink/scan   {names: [{name, minDur}], folder?} -> [{ name, candidates: [{ file, path?, media?, duration, size, score, why }] }]
//   POST /api/relink/pick-folder  -> { folder } | { canceled } (desktop app: native folder dialog)
//   POST /api/relink/link   {path, as}  -> { name } copies (or hard-links) a scanned file into media/

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { DATA, DIRS, SESSION_FILE, reservedName, safeJoin } from './paths.js';
import { MEDIA_EXT, probe } from './media.js';
import { receiveFile, writeAtomic } from './files.js';
import { pickFolder } from './native.js';

export const VERSIONS_DIR = path.join(DATA, 'versions');
const MARKER = path.join(DATA, '.qve-running.json');
const KEEP_AUTO = 40; // automatic versions kept per project
const KEEP_ALL = 120;
const fail = (status, message) => Object.assign(new Error(message), { status });
const cleanKey = (k) => String(k || '').replace(/[/\\:*?"<>|.]+/g, '-').trim().slice(0, 120) || '_session';
const keyDir = (key) => safeJoin(VERSIONS_DIR, (process.platform === 'win32' && reservedName(cleanKey(key)) ? '_' : '') + cleanKey(key));
const cleanId = (id) => { const s = String(id || ''); if (!/^[a-z0-9-]+$/i.test(s)) throw fail(400, 'Bad version id'); return s; };

// ---------------------------------------------------------------- versions

// Versions never change once saved, and each holds a whole edit: read them once.
const entries = new Map(); // file -> { id, at, reason, label, ...meta }

export function listVersions(key) {
  const dir = keyDir(key);
  if (!fs.existsSync(dir)) return [];
  const names = new Set(fs.readdirSync(dir));
  return [...names].filter((f) => f.endsWith('.json')).map((f) => {
    const file = path.join(dir, f);
    const id = f.slice(0, -5);
    if (!entries.has(file)) try {
      const body = JSON.parse(fs.readFileSync(file, 'utf8'));
      entries.set(file, { id, at: body.at, reason: body.reason, label: body.label ?? null, ...body.meta });
    } catch { return null; }
    return { ...entries.get(file), thumb: names.has(id + '.jpg') };
  }).filter(Boolean).sort((a, b) => b.at - a.at);
}

export async function saveVersion(body) {
  const key = cleanKey(body?.project);
  const data = body?.data;
  if (!data || typeof data !== 'object' || !data.project) throw fail(400, 'Nothing to save');
  const dir = keyDir(key);
  fs.mkdirSync(dir, { recursive: true });
  const at = Date.now();
  const id = `${at.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const reason = String(body.reason || 'auto').slice(0, 40);
  const file = path.join(dir, id + '.json');
  await writeAtomic(file, JSON.stringify({ id, at, reason, label: body.label ? String(body.label).slice(0, 200) : null, meta: body.meta || {}, data }));
  prune(dir, key);
  return { id, key, at };
}

/** Keep the newest KEEP_AUTO automatic versions and at most KEEP_ALL in total. */
function prune(dir, key) {
  const all = listVersions(key);
  const auto = all.filter((v) => v.reason === 'auto');
  const drop = new Set([...auto.slice(KEEP_AUTO), ...all.slice(KEEP_ALL)].map((v) => v.id));
  for (const id of drop) {
    fs.rmSync(path.join(dir, id + '.json'), { force: true });
    fs.rmSync(path.join(dir, id + '.jpg'), { force: true });
  }
}

// ---------------------------------------------------------------- crash recovery

let previousRun = null; // the marker left by a run that did not exit normally

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** Write the running marker; remember an unclean previous run. Called once at server start. */
export function markRunning() {
  try {
    const prev = JSON.parse(fs.readFileSync(MARKER, 'utf8'));
    // After a power cut the old process number can belong to anything, even to this run.
    const beforeRestart = prev?.startedAt < Date.now() - os.uptime() * 1000 - 5000;
    if (prev?.pid && (beforeRestart || (prev.pid !== process.pid && !alive(prev.pid)))) previousRun = prev;
  } catch { /* no marker: the last run exited normally (or this is the first) */ }
  try { fs.writeFileSync(MARKER, JSON.stringify({ pid: process.pid, startedAt: Date.now() })); } catch { /* read-only data dir */ }
  process.on('exit', markCleanExit);
}

/** The app is quitting normally. */
export function markCleanExit() {
  try {
    const cur = JSON.parse(fs.readFileSync(MARKER, 'utf8'));
    if (cur?.pid === process.pid) fs.rmSync(MARKER, { force: true });
  } catch { /* already gone */ }
}

function sessionSummary() {
  try {
    const stat = fs.statSync(SESSION_FILE);
    const body = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    const clips = Array.isArray(body?.project?.clips) ? body.project.clips : [];
    const duration = clips.reduce((m, c) => {
      const speed = Number(c.speed) > 0 ? Number(c.speed) : 1;
      const len = c.kind === 'video' || c.kind === 'audio' ? (c.out - c.in) / speed : c.out - c.in;
      return Math.max(m, (Number(c.start) || 0) + (Number.isFinite(len) ? len : 0));
    }, 0);
    return { savedAt: stat.mtimeMs, clips: clips.length, duration, name: body?.project?.name ?? null };
  } catch { return null; }
}

// ---------------------------------------------------------------- relink

const scanned = new Set(); // absolute paths a scan returned: the only ones /link copies

function walk(dir, depth, out, limit) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (out.length >= limit) return;
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0 && e.name !== 'node_modules') walk(full, depth - 1, out, limit); }
    else if (e.isFile() && MEDIA_EXT.has(path.extname(e.name).toLowerCase())) out.push(full);
  }
}

const stem = (n) => path.parse(n).name.toLowerCase().replace(/\s*\(\d+\)$/, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** How alike two file names are, 0..1 (shared words, same extension). */
function nameScore(a, b) {
  if (a.toLowerCase() === b.toLowerCase()) return 1;
  const sa = stem(a), sb = stem(b);
  if (sa && sa === sb) return 0.9;
  const wa = new Set(sa.split(' ').filter(Boolean)), wb = new Set(sb.split(' ').filter(Boolean));
  const shared = [...wa].filter((w) => wb.has(w)).length;
  const words = shared / Math.max(1, Math.max(wa.size, wb.size));
  const ext = path.extname(a).toLowerCase() === path.extname(b).toLowerCase() ? 0.1 : 0;
  return Math.min(0.85, words * 0.75 + ext);
}

/**
 * Candidates for each missing file: same name first, then files at least as long
 * as the clips need with a similar name. `folder` defaults to the media folder.
 */
export async function scanForMissing(names, folder) {
  const inMedia = !folder;
  const root = folder ? path.resolve(String(folder)) : DIRS.media;
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw fail(400, 'That folder does not exist');
  const files = [];
  walk(root, inMedia ? 0 : 4, files, 6000);
  const wanted = (Array.isArray(names) ? names : []).map((n) => ({ name: path.basename(String(n.name || '')), minDur: Number(n.minDur) || 0 })).filter((n) => n.name);
  const probed = new Map();
  const info = async (f) => {
    if (!probed.has(f)) probed.set(f, probe(f).then((i) => ({ duration: i.duration || 0, kind: i.kind })).catch(() => null));
    return probed.get(f);
  };
  const out = [];
  for (const w of wanted) {
    // Rank by name first, probe only the plausible ones (probing is the slow part).
    const ranked = files.map((f) => ({ f, s: nameScore(w.name, path.basename(f)) }))
      .filter((x) => !(inMedia && path.basename(x.f) === w.name))
      .sort((a, b) => b.s - a.s);
    const kind = MEDIA_EXT.has(path.extname(w.name).toLowerCase()) ? path.extname(w.name).toLowerCase() : '';
    const pool = [...ranked.slice(0, 40), ...ranked.slice(40).filter((x) => path.extname(x.f).toLowerCase() === kind).slice(0, 60)];
    const candidates = [];
    for (const { f, s } of pool) {
      const i = await info(f);
      if (!i) continue;
      const longEnough = !w.minDur || i.duration + 0.05 >= w.minDur || i.kind === 'image';
      if (!longEnough) continue;
      // Same name, or a duration that fits the clips closely, counts as a match.
      const durFit = w.minDur && i.kind !== 'image' ? Math.max(0, 1 - Math.abs(i.duration - w.minDur) / Math.max(1, w.minDur)) : 0;
      const score = s * 0.7 + durFit * 0.3;
      if (s < 0.2 && durFit < 0.6) continue;
      const why = s >= 1 ? 'Same name' : s >= 0.9 ? 'Same name, other copy' : durFit > 0.9 ? 'Length matches' : 'Similar name';
      const st = fs.statSync(f);
      if (!inMedia) scanned.add(f);
      candidates.push({ file: path.basename(f), ...(inMedia ? { media: path.basename(f) } : { path: f }), duration: i.duration, size: st.size, score: +score.toFixed(3), why });
    }
    candidates.sort((a, b) => b.score - a.score);
    out.push({ name: w.name, candidates: candidates.slice(0, 8) });
  }
  return out;
}

/** Bring a scanned file into media/ (hard link when possible, else copy), named like the missing file. */
export function linkIntoMedia(src, as) {
  const from = path.resolve(String(src || ''));
  if (!scanned.has(from) || !fs.existsSync(from)) throw fail(400, 'Scan the folder first');
  const want = path.basename(String(as || path.basename(from)));
  if (!MEDIA_EXT.has((path.extname(want) || path.extname(from)).toLowerCase())) throw fail(400, 'Not a media file');
  const ext = path.extname(want) || path.extname(from);
  let dest = path.join(DIRS.media, path.basename(want, path.extname(want)) + ext);
  for (let i = 2; fs.existsSync(dest); i++) dest = path.join(DIRS.media, `${path.basename(want, path.extname(want))} (${i})${ext}`);
  try { fs.linkSync(from, dest); } catch { fs.copyFileSync(from, dest); }
  return { name: path.basename(dest) };
}

// ---------------------------------------------------------------- routes

export function registerVersions(app, h) {
  markRunning();

  app.get('/api/versions', h((req, res) => res.json(listVersions(req.query.project))));
  app.post('/api/versions', express.json({ limit: '64mb' }), h(async (req, res) => res.json(await saveVersion(req.body))));
  app.put('/api/versions/:key/:id/thumb', h(async (req, res) => {
    const file = path.join(keyDir(req.params.key), cleanId(req.params.id) + '.jpg');
    if (!fs.existsSync(file.replace(/\.jpg$/, '.json'))) throw fail(404, 'No such version');
    await receiveFile(req, path.dirname(file), file);
    res.json({ ok: true });
  }));
  app.get('/api/versions/:key/:id', h((req, res) => {
    const file = path.join(keyDir(req.params.key), cleanId(req.params.id) + '.json');
    if (!fs.existsSync(file)) throw fail(404, 'No such version');
    res.type('json').send(fs.readFileSync(file, 'utf8'));
  }));
  app.get('/api/versions/:key/:id/thumb', h((req, res) => {
    const file = path.join(keyDir(req.params.key), cleanId(req.params.id) + '.jpg');
    if (!fs.existsSync(file)) throw fail(404, 'No thumbnail');
    res.sendFile(file, { maxAge: '1d' });
  }));
  app.delete('/api/versions/:key/:id', h((req, res) => {
    const base = path.join(keyDir(req.params.key), cleanId(req.params.id));
    fs.rmSync(base + '.json', { force: true });
    fs.rmSync(base + '.jpg', { force: true });
    res.json({ ok: true });
  }));

  app.get('/api/recovery', (req, res) => res.json({
    unclean: !!previousRun, startedAt: previousRun?.startedAt ?? null, session: previousRun ? sessionSummary() : null,
  }));
  app.post('/api/recovery/dismiss', (req, res) => { previousRun = null; res.json({ ok: true }); });

  app.post('/api/relink/scan', express.json(), h(async (req, res) => res.json(await scanForMissing(req.body?.names, req.body?.folder))));
  app.post('/api/relink/pick-folder', h(async (req, res) => {
    const folder = await pickFolder({ title: 'Find missing media', defaultPath: os.homedir() });
    res.json(folder ? { folder } : { canceled: true });
  }));
  app.post('/api/relink/link', express.json(), h((req, res) => res.json(linkIntoMedia(req.body?.path, req.body?.as))));
}
