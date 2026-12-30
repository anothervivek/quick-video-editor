// Launches the real desktop app for tests, fully apart from an installed copy:
// its own files folder, browser profile, port and MCP discovery file.

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { makeMedia, MEDIA } from './media.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** CI machines have no graphics card and slow disks: everything takes much longer there. */
export const SLOW = process.env.CI ? 4 : 1;
/** `skip` for tests that draw, on a machine that can't (see build.yml). */
export const NO_GRAPHICS = process.env.QVE_NO_GRAPHICS ? 'no graphics on this machine' : false;

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

/**
 * Start the app. `media`: test files copied into its media folder first.
 * `data`: reuse a files folder (to test relaunching). QVE_TEST_APP=/path/to/binary
 * tests a packaged build instead of the source tree.
 * Returns { app, page, data, errors, close }. `errors` collects page errors,
 * console errors and failed requests.
 */
export async function launch({ media = [], data, settings = {}, env = {}, seed } = {}) {
  makeMedia();
  const own = !data;
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-test-'));
  data ??= path.join(box, 'data');
  fs.mkdirSync(path.join(data, 'media'), { recursive: true });
  for (const m of media) fs.copyFileSync(path.join(MEDIA, m), path.join(data, 'media', m));
  const settingsFile = path.join(data, 'settings.json');
  if (!fs.existsSync(settingsFile)) fs.writeFileSync(settingsFile, JSON.stringify({ tourDone: true, ...settings }));
  seed?.(data);

  const packaged = process.env.QVE_TEST_APP;
  const started = performance.now();
  const app = await _electron.launch({
    timeout: 60_000 * SLOW,
    ...(packaged ? { executablePath: packaged } : { cwd: ROOT }),
    args: [...(packaged ? [] : [ROOT]), `--user-data-dir=${path.join(box, 'profile')}`],
    env: { ...process.env, QVE_DATA: data, PORT: String(await freePort()), QVE_MCP_DISCOVERY: path.join(box, 'mcp.json'), ...env },
  });
  const errors = [];
  const page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(`page error: ${e.stack || e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.request().method()} ${r.url()}`); });
  await page.waitForFunction(() => window.__qveDebug && document.querySelector('.app'), null, { timeout: 60_000 * SLOW });
  const readyMs = performance.now() - started;
  // Started completely: the session is back, and the home screen (which opens last) is up.
  await page.waitForFunction((n) => document.documentElement.dataset.ready && window.__qveDebug.editor.get().media.length >= n, media.length, { timeout: 60_000 * SLOW });
  const close = async () => {
    await app.close().catch(() => {});
    if (own) fs.rmSync(box, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  return { app, page, data, errors, readyMs, close };
}

/** Put media on the timeline and close the home screen. Returns the clip ids. */
export async function build(page, names) {
  return page.evaluate((names) => {
    const q = window.__qveDebug;
    q.appState.app.set({ homeOpen: false, tourOpen: false });
    for (const n of names) {
      const item = q.editor.get().media.find((m) => m.name === n);
      if (!item) throw new Error('No media ' + n);
      q.actions.addMedia(item);
    }
    return q.editor.get().project.clips.map((c) => c.id);
  }, names);
}

/** Wait until nothing is loading and the picture has settled. */
export async function settled(page, ms = 400) {
  await page.waitForFunction(() => window.__qveDebug.editor.get().preparing === 0, null, { timeout: 60_000 * SLOW });
  await page.waitForTimeout(ms);
}
