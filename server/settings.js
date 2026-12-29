// App settings (<data>/settings.json) and small desktop helpers.
//
//   GET  /api/settings                -> the settings, defaults filled in
//   PUT  /api/settings                -> merge the body into the settings; answers the result
//   POST /api/settings/choose-folder  -> the system's folder picker; answers { path } (null when canceled)
//   POST /api/open                    -> { folder: 'exports', file } opens the file in its default app
//
// The export folder is applied by pointing DIRS.exports at it, so every route
// that writes or reveals exports follows it.

import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { EventEmitter } from 'node:events';
import { DATA, DIRS, safeJoin } from './paths.js';
import { writeAtomic } from './files.js';
import { openPath, pickFolder } from './native.js';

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
  autoUpdate: true, // look for a new version twice a day (update.js); nothing is downloaded unasked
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

export function registerSettings(app, h) {
  applyExportFolder(readSettings());

  app.get('/api/settings', h((req, res) => res.json(readSettings())));

  app.put('/api/settings', express.json({ limit: '1mb' }), h(async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const prev = readSettings();
    const next = { ...prev };
    for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in body) next[k] = body[k];
    if (next.exportFolder && !(path.isAbsolute(String(next.exportFolder)) && fs.existsSync(String(next.exportFolder)))) {
      return res.status(400).json({ error: 'That export folder does not exist' });
    }
    await writeAtomic(SETTINGS_FILE, JSON.stringify(next, null, 2));
    applyExportFolder(next);
    settingsEvents.emit('change', next, prev);
    res.json(next);
  }));

  app.post('/api/settings/choose-folder', h(async (req, res) => {
    res.json({ path: await pickFolder({ title: 'Choose where exports are saved', defaultPath: DIRS.exports }) });
  }));

  app.post('/api/open', express.json(), h((req, res) => {
    const { folder, file } = req.body || {};
    if (folder !== 'exports' || !file) return res.status(400).json({ error: 'Unknown file' });
    const target = safeJoin(DIRS.exports, path.basename(String(file)));
    if (!fs.existsSync(target)) return res.status(404).json({ error: 'The file is gone' });
    openPath(target);
    res.json({ ok: true });
  }));

}
