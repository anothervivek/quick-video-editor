// New versions of the app, from its releases page on GitHub.
//
//   GET  /api/update            -> { current, latest, newer, notes, url, phase, progress, error }; looks at most twice a day
//   GET  /api/update?check=1    looks now
//   POST /api/update/download   fetches the installer and checks it against GitHub's SHA-256
//   POST /api/update/install    { ok } and the app restarts as the new version (electron/update.mjs),
//                               or { manual: true } with the download opened, where it can't replace itself
//
// The request says nothing about the user or their work. `autoUpdate` in the
// settings turns the automatic look off; nothing is ever downloaded unasked.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DATA, DIRS, ROOT } from './paths.js';
import { openPath } from './native.js';
import { RELEASES_URL, readSettings } from './settings.js';

const API = process.env.QVE_UPDATE_API || 'https://api.github.com/repos/anothervivek/quick-video-editor/releases/latest'; // changed by tests
const FILES = process.env.QVE_UPDATE_API ? new URL('.', API).href : `${RELEASES_URL}/download/`;
const EVERY = 12 * 3600_000;
const DIR = path.join(DIRS.cache, 'update');
const native = () => globalThis.__qveNative;
const fail = (status, message) => Object.assign(new Error(message), { status });

export const appVersion = () => { if (process.env.QVE_UPDATE_API && process.env.QVE_UPDATE_FROM) return process.env.QVE_UPDATE_FROM; try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } };

/** -1, 0, 1 comparing dotted versions numerically ("0.10.0" > "0.9.3"). */
export function compareVersions(a, b) {
  const parts = (v) => String(v).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pa = parts(a), pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** The installer for this computer. An Intel build running on Apple silicon moves to the right one. */
const wanted = () => (process.platform === 'win32' ? 'Quick-Video-Editor-windows-x64.exe' : process.platform === 'darwin' ? `Quick-Video-Editor-mac-${native()?.arch?.() ?? process.arch}.dmg` : null);

let found = null; // { latest, newer, notes, url, asset: { url, size, sha256 } | null }
let looked = 0, checking = null, checkError = null;
let job = { phase: 'idle', progress: 0, error: null, file: null };

async function look() {
  const res = await fetch(API, { signal: AbortSignal.timeout(10_000), headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Quick-Video-Editor' } });
  if (!res.ok) throw new Error(res.status === 403 || res.status === 429 ? 'GitHub is busy. Try again in a while' : `GitHub answered ${res.status}`);
  const r = await res.json(), latest = String(r.tag_name || '').replace(/^v/i, '');
  if (!/^\d+(\.\d+)+$/.test(latest)) throw new Error('The releases page has no version number');
  const a = (Array.isArray(r.assets) ? r.assets : []).find((x) => x.name === wanted()), sha256 = /^sha256:([0-9a-f]{64})$/i.exec(a?.digest ?? '')?.[1]?.toLowerCase();
  if (found && found.latest !== latest) job = { phase: 'idle', progress: 0, error: null, file: null };
  found = {
    latest, newer: compareVersions(latest, appVersion()) > 0, notes: String(r.body || '').slice(0, 6000), url: RELEASES_URL,
    asset: a && sha256 && String(a.browser_download_url).startsWith(FILES) ? { url: a.browser_download_url, size: Number(a.size) || 0, sha256 } : null,
  };
}

const state = () => ({ current: appVersion(), latest: found?.latest ?? null, newer: !!found?.newer, notes: found?.notes ?? '', url: RELEASES_URL, size: found?.asset?.size ?? 0, phase: job.phase, progress: job.progress, error: job.error ?? checkError });

async function status(now) {
  const auto = readSettings().autoUpdate !== false && ((native()?.packaged && !process.env.QVE_BESIDE) || process.env.QVE_UPDATE_API);
  if (now || (auto && Date.now() - looked > EVERY)) {
    looked = Date.now();
    checking ??= look().then(() => { checkError = null; }, (e) => { checkError = e.name === 'TimeoutError' || /fetch failed/.test(e.message) ? 'No answer from GitHub. Check the internet connection' : e.message; }).finally(() => { checking = null; });
    await checking;
  }
  // Nobody asked: a failed look isn't worth a message.
  return now ? state() : { ...state(), error: job.error };
}

async function download() {
  const a = found?.asset;
  if (!found?.newer) throw fail(409, 'This is the newest version');
  if (!a) { openPath(RELEASES_URL); throw fail(409, 'There is no download for this computer yet. The releases page has the details'); }
  if (job.phase === 'downloading' || job.phase === 'ready') return state();
  const mine = job = { phase: 'downloading', progress: 0, error: null, file: null };
  (async () => {
    fs.rmSync(DIR, { recursive: true, force: true });
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, `Quick Video Editor ${found.latest}${path.extname(wanted())}`), part = `${file}.part`;
    const res = await fetch(a.url, { signal: AbortSignal.timeout(60 * 60_000) });
    if (!res.ok) throw new Error(`The download answered ${res.status}`);
    const hash = crypto.createHash('sha256');
    let got = 0;
    await pipeline(Readable.fromWeb(res.body), async function* (chunks) {
      for await (const chunk of chunks) {
        hash.update(chunk); got += chunk.length;
        if (a.size && got > a.size) throw new Error('The download is not the right file');
        mine.progress = a.size ? Math.min(0.99, got / a.size) : 0;
        yield chunk;
      }
    }, fs.createWriteStream(part));
    if (hash.digest('hex') !== a.sha256) throw new Error('The download is damaged or not the right file. Nothing was installed');
    fs.renameSync(part, file);
    Object.assign(mine, { phase: 'ready', progress: 1, file });
  })().catch((e) => {
    fs.rmSync(DIR, { recursive: true, force: true });
    Object.assign(mine, { phase: 'idle', progress: 0, error: /fetch failed|terminated/.test(e.message) ? 'The download was interrupted. Try again' : e.message });
  });
  return state();
}

async function install() {
  if (job.phase !== 'ready' || !fs.existsSync(job.file)) throw fail(409, 'Download the update first');
  const by = native()?.installUpdate;
  if (!by) { openPath(job.file); return { manual: true }; }
  job.phase = 'installing';
  try { return await by(job.file, found.latest); }
  catch (e) {
    job.phase = 'ready';
    console.error('Update:', e.message);
    openPath(job.file);
    return { manual: true, why: e.message };
  }
}

export function registerUpdate(app, h) {
  // The last update's installer isn't needed any more (Windows may still be finishing with it).
  setTimeout(() => { if (job.phase === 'idle') try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* next time */ } }, 30_000).unref();
  app.get('/api/app-info', (req, res) => res.json({ version: appVersion(), data: DATA, releases: RELEASES_URL }));
  app.get('/api/update', h(async (req, res) => res.json(await status(req.query.check === '1'))));
  app.post('/api/update/download', h(async (req, res) => res.json(await download())));
  app.post('/api/update/install', h(async (req, res) => res.json(await install())));
}
