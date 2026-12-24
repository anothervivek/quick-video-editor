// App settings (<data>/settings.json) and small desktop helpers.
//
//   GET  /api/settings                -> the settings, defaults filled in
//   PUT  /api/settings                -> merge the body into the settings; answers the result
//   POST /api/settings/choose-folder  -> macOS folder picker; answers { path } (null when canceled)
//   POST /api/open                    -> { folder: 'exports', file } opens the file in its default app
//   GET  /api/app-info                -> { version, data }
//   GET  /api/update-check            -> { configured, current, latest?, newer?, url, notes?, error? }
//        Compares the app version with the version file at settings.updateUrl:
//        JSON { version, url?, notes? } or plain text "1.2.3". No tokens involved.
//
// The export folder is applied by pointing DIRS.exports at it, so every route
// that writes or reveals exports follows it.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import express from 'express';
import { EventEmitter } from 'node:events';
import { DATA, DIRS, ROOT, safeJoin } from './paths.js';
import { run } from './media.js';

export const SETTINGS_FILE = path.join(DATA, 'settings.json');
export const RELEASES_URL = 'https://github.com/anothervivek/quick-video-editor/releases';
const DEFAULT_EXPORTS = DIRS.exports;

export const DEFAULT_SETTINGS = {
  proxies: 'auto', // auto | always | off
  defaultAspect: '16:9',
  defaultFps: 30,
  autosaveMinutes: 0, // also save the open project file every N minutes (0 = off)
  exportFolder: '', // '' = <data>/exports
  accent: 'teal',
  keymap: {}, // action id -> combos (only the ones changed from the defaults)
  updateUrl: '', // version file to compare with; '' = Check for Updates opens the releases page
  tourDone: false,
  mcpLean: true, // AI assistants see a short core tool list plus find_tools / run_tool (far fewer tokens)
};

/** Fires 'change' (next, previous) after the settings are saved. */
export const settingsEvents = new EventEmitter();

export function readSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function applyExportFolder(s) {
  const dir = String(s.exportFolder || '');
  DIRS.exports = dir && path.isAbsolute(dir) && fs.existsSync(dir) && fs.statSync(dir).isDirectory() ? dir : DEFAULT_EXPORTS;
}

/** -1, 0, 1 comparing dotted versions numerically ("0.10.0" > "0.9.3"). */
export function compareVersions(a, b) {
  const pa = String(a).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

export async function checkForUpdate() {
  const current = appVersion();
  const url = String(readSettings().updateUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) return { configured: false, current, url: RELEASES_URL };
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'Cache-Control': 'no-cache' } });
    if (!res.ok) throw new Error(`The version file answered ${res.status}`);
    const text = (await res.text()).trim();
    let info;
    try { info = JSON.parse(text); } catch { info = { version: text.split(/\s+/)[0] }; }
    const latest = String(info.version || info.tag_name || '').replace(/^v/i, '');
    if (!/^\d+(\.\d+)*/.test(latest)) throw new Error('The version file has no version number');
    const link = /^https?:\/\//i.test(String(info.url || '')) ? String(info.url) : RELEASES_URL;
    return { configured: true, current, latest, newer: compareVersions(latest, current) > 0, url: link, notes: info.notes ? String(info.notes).slice(0, 2000) : undefined };
  } catch (err) {
    return { configured: true, current, url: RELEASES_URL, error: err.message };
  }
}

const appVersion = () => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; }
};

export function registerSettings(app, h) {
  applyExportFolder(readSettings());

  app.get('/api/settings', h((req, res) => res.json(readSettings())));

  app.put('/api/settings', express.json({ limit: '1mb' }), h((req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const prev = readSettings();
    const next = { ...prev };
    for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in body) next[k] = body[k];
    if (next.exportFolder && !(path.isAbsolute(String(next.exportFolder)) && fs.existsSync(String(next.exportFolder)))) {
      return res.status(400).json({ error: 'That export folder does not exist' });
    }
    fs.writeFileSync(SETTINGS_FILE + '.tmp', JSON.stringify(next, null, 2));
    fs.renameSync(SETTINGS_FILE + '.tmp', SETTINGS_FILE);
    applyExportFolder(next);
    settingsEvents.emit('change', next, prev);
    res.json(next);
  }));

  app.post('/api/settings/choose-folder', h(async (req, res) => {
    try {
      const { stdout } = await run('osascript', ['-e', 'POSIX path of (choose folder with prompt "Choose where exports are saved")']);
      res.json({ path: stdout.trim().replace(/\/$/, '') || null });
    } catch {
      res.json({ path: null }); // canceled
    }
  }));

  app.post('/api/open', express.json(), h((req, res) => {
    const { folder, file } = req.body || {};
    if (folder !== 'exports' || !file) return res.status(400).json({ error: 'Unknown file' });
    const target = safeJoin(DIRS.exports, path.basename(String(file)));
    if (!fs.existsSync(target)) return res.status(404).json({ error: 'The file is gone' });
    spawn('open', [target]);
    res.json({ ok: true });
  }));

  app.get('/api/app-info', (req, res) => res.json({ version: appVersion(), data: DATA, releases: RELEASES_URL }));
  app.get('/api/update-check', h(async (req, res) => res.json(await checkForUpdate())));
}
