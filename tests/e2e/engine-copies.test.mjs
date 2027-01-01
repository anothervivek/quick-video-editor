// Many videos at once, and the copies an export waits for (reversed, steadied, in-between frames): an export starts
// by itself, says when a copy can't be made, and never needs more ffmpeg processes than the computer can take.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { _electron } from 'playwright-core';
import { FFMPEG } from '../../server/bin.js';
import { LIMIT } from '../../server/work.js';
import { ROOT, SLOW } from './app.mjs';
import { start } from './features-app.mjs';

const N = 10; // videos on screen at once
const SECS = SLOW > 1 ? 1 : 3; // without a graphics card a frame of them takes seconds
/** One file per place: video i is a gray that says which one it is, too long to be read ahead whole. */
const gray = (i) => 40 + i * 20;
const make = {
  ...Object.fromEntries(Array.from({ length: N }, (_, i) => [`v${i}.mp4`, ['-f', 'lavfi', '-i', `color=0x${gray(i).toString(16).repeat(3)}:s=1280x720:r=30:d=12`, '-vf', 'noise=alls=12:allf=t', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '12M', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_range', 'tv']])),
  'tone.wav': ['-f', 'lavfi', '-i', 'sine=frequency=300:duration=2'],
  'slow.mp4': ['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=12', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'],
};

let a;
before(async () => { a = await start({ make }); });
after(() => a?.close());

/** N videos side by side on N tracks. Runs in the page. */
const wall = (page) => page.evaluate(([N, SECS]) => {
  const q = window.__qveDebug, P = q.project;
  const tracks = Array.from({ length: N }, (_, i) => ({ ...P.newTrack('media', P.EMPTY_PROJECT), id: 'T' + i }));
  const clips = tracks.map((t, i) => P.newClip('video', t.id, 0, SECS, { id: 'c' + i, media: `v${i}.mp4`, graded: false, scale: 100 / N, x: (i + 0.5) / N }));
  q.editor.set({ project: P.normalizeProject({ ...P.EMPTY_PROJECT, canvas: { ...P.DEFAULT_CANVAS, auto: false, w: 1280, h: 720, fps: 30 }, tracks, clips }), time: SECS / 3, selection: [], past: [], future: [] });
}, [N, SECS]);
const checkWall = (file) => {
  const px = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-vf', `crop=iw:4,scale=${N}:1:flags=area,format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1']);
  assert.equal(px.length, N * SECS * 30, 'all frames');
  for (const f of [0, SECS * 15, SECS * 30 - 1]) for (let i = 0; i < N; i++) assert.ok(Math.abs(px[f * N + i] - gray(i)) < 8, `frame ${f}, video ${i}: ${px[f * N + i]}, not ${gray(i)}`);
};
const run = (page, name, ms) => page.evaluate(([name, ms]) => Promise.race([
  window.__qveDebug.exporter.runExport({ name, format: 'h264', resolution: 'source', quality: 'high', mute: true }, (_, l) => { window.__said = l; }).then((r) => r.done).then((j) => j.fileName ?? j.error),
  new Promise((r) => setTimeout(() => r('stuck at: ' + window.__said), ms)),
]), [name, ms]);

test(`${N} videos on screen at once: the export goes through`, async () => {
  await wall(a.page);
  await a.page.waitForTimeout(1500); // the player opens all of them too
  const name = await run(a.page, 'wall', 60_000 * SLOW);
  assert.match(name, /\.mp4$/, name);
  checkWall(path.join(a.data, 'exports', name));
});

test('the same in a plain browser, which opens six connections to an address', async () => {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-browser-')), data = path.join(box, 'data');
  fs.mkdirSync(data);
  fs.symlinkSync(path.join(a.data, 'media'), path.join(data, 'media'), 'junction');
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ tourDone: true }));
  // Electron without the app's own start: a browser window and nothing else.
  fs.writeFileSync(path.join(box, 'main.cjs'), "const { app, BrowserWindow } = require('electron'); app.whenReady().then(() => new BrowserWindow({ width: 1300, height: 850 }).loadURL(process.env.PAGE)); app.on('window-all-closed', () => app.quit());");
  const { QVE_BESIDE, ...env } = process.env;
  const server = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], { env: { ...env, QVE_DATA: data, QVE_STATIC: '1', NO_OPEN: '1', PORT: '0', QVE_MCP_DISCOVERY: path.join(box, 'mcp.json') }, stdio: ['ignore', 'pipe', 'inherit'] });
  let app;
  try {
    const url = await new Promise((r) => { let s = ''; server.stdout.on('data', (d) => { s += d; const m = /running at (http:\/\/\S+)/.exec(s); if (m) r(m[1]); }); });
    app = await _electron.launch({ args: [path.join(box, 'main.cjs'), `--user-data-dir=${path.join(box, 'profile')}`], env: { ...env, PAGE: url } });
    const page = await app.firstWindow();
    await page.waitForFunction((n) => window.__qveDebug && document.documentElement.dataset.ready && window.__qveDebug.editor.get().media.length >= n, N, { timeout: 60_000 * SLOW });
    await page.evaluate(() => window.__qveDebug.appState.app.set({ homeOpen: false, tourOpen: false }));
    await wall(page);
    await page.waitForTimeout(1500);
    const name = await run(page, 'browser', 60_000 * SLOW);
    assert.match(name, /\.mp4$/, name);
    checkWall(path.join(data, 'exports', name));
    // The extra ports are for the editor's page and for exports only.
    const { ports: [extra] } = await (await fetch(`${url}/api/lanes?n=1`)).json(), page0 = new URL(url).origin;
    const ask = (p, headers) => new Promise((r) => http.get({ host: '127.0.0.1', port: extra, path: p, headers: { Host: `localhost:${extra}`, ...headers } }, (x) => { x.resume(); r(x.statusCode); }));
    assert.equal(await ask('/api/export/none', { Origin: page0 }), 404);
    assert.equal(await ask('/api/media', { Origin: page0 }), 403);
    assert.equal(await ask('/api/export/none', { Origin: 'http://evil.example' }), 403);
    assert.equal(await ask('/api/export/none', {}), 403);
  } finally {
    await app?.close().catch(() => {});
    server.kill();
    fs.rmSync(path.join(data, 'media'), { force: true });
    fs.rmSync(box, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

/** ffmpeg processes making in-between frames now. */
const makers = async () => (process.platform === 'win32' ? 0 : (await promisify(execFile)('ps', ['-axo', 'command='], { encoding: 'utf8', maxBuffer: 1 << 26 })).stdout.split('\n').filter((l) => /minterpolate|framerate=fps/.test(l) && l.includes(a.data)).length);
/** `n` slowed clips in a row, each with its own part of the file (its own copy). `x`: more for the clips. */
const slowed = (n, x = {}) => a.page.evaluate(([n, x]) => {
  const q = window.__qveDebug, P = q.project, t = { ...P.newTrack('media', P.EMPTY_PROJECT), id: 'T' };
  const clips = Array.from({ length: n }, (_, i) => P.newClip('video', 'T', i, 1, { id: 'c' + i, media: 'slow.mp4', in: i * 0.5, out: i * 0.5 + 0.5, speed: 0.5, smooth: 'flow', graded: false, ...x }));
  q.editor.set({ project: P.normalizeProject({ ...P.EMPTY_PROJECT, canvas: { ...P.DEFAULT_CANVAS, auto: false, w: 640, h: 360, fps: 30 }, tracks: [t], clips }), time: 0, selection: [], past: [], future: [] });
}, [n, x]);
const states = () => a.page.evaluate(() => { const q = window.__qveDebug; return q.editor.get().project.clips.map((c) => q.smooth.smoothOf(c)); });
const until = async (what, ok, ms = 60_000 * SLOW) => { for (const t0 = Date.now(); !await ok(); await new Promise((r) => setTimeout(r, 60))) assert.ok(Date.now() - t0 < ms, 'waited for: ' + what); };

test('twelve slowed clips: few processes at once, the playhead first, an export right away', async () => {
  let most = 0, looking = true, look;
  try {
    await slowed(12);
    await a.page.evaluate(() => window.__qveDebug.actions.seek(10.5));
    // One look after the other, without holding this test up: `ps` may take longer than the pause between them.
    look = (async () => { while (looking) { most = Math.max(most, await makers()); await new Promise((r) => setTimeout(r, 60)); } })();
    // A video: queued at once, says what it does, and finishes by itself.
    const t0 = Date.now(), { data } = await a.tool('export', { name: 'slow' });
    const took = Date.now() - t0;
    assert.ok(took < 3000 * SLOW, `the tool answers at once, not after ${took} ms`);
    let early = '';
    await until('its first message', async () => /\d/.test(early = await a.page.evaluate((id) => window.__qveDebug.exportQueue.queue.get().items.find((x) => x.id === id).label, data.job_id)));
    // Sound only, meanwhile: nothing to wait for.
    const wav = await a.page.evaluate(async () => {
      const q = window.__qveDebug, said = [], open = () => q.editor.get().project.clips.filter((c) => q.smooth.smoothOf(c).state !== 'done').length, before = open();
      const run = await q.exporter.runExport({ name: 'sound', format: 'wav', resolution: 'source', quality: 'high' }, (_, l) => said.push(l));
      return { before, said, file: (await run.done).fileName };
    });
    assert.ok(wav.before && /\.wav$/.test(wav.file) && !wav.said.some((l) => /Preparing \d/.test(l)), JSON.stringify(wav));
    const labels = new Set([early]);
    await until('the export', async () => {
      const it = await a.page.evaluate((id) => window.__qveDebug.exportQueue.queue.get().items.find((x) => x.id === id), data.job_id);
      labels.add(it.label);
      assert.notEqual(it.status, 'error', it.error);
      return it.status === 'done';
    });
    assert.ok([...labels].some((l) => /^Preparing \d+ clips? \d+%$/.test(l)), [...labels].join(', '));
    const all = await states();
    assert.ok(all.every((s) => s.state === 'done'));
    // Which was finished when: the first ones had their places before the playhead went to the eleventh.
    const at = all.map((s) => fs.statSync(path.join(a.data, '.cache/smooth', path.basename(s.url))).mtimeMs), place = at.filter((t) => t < at[10]).length;
    assert.ok(place <= LIMIT, `the clip at the playhead was finished as number ${place + 1}`);
  } finally { looking = false; await look; }
  if (process.platform !== 'win32') assert.ok(most >= 1 && most <= LIMIT, `${most} processes at once, at most ${LIMIT}`);
});

test('copies nobody needs any more are stopped, the waiting ones too; coming back starts them again', async () => {
  await slowed(12, { speed: 0.4 });
  await until('a first process', async () => await makers() > 0 || process.platform === 'win32');
  await slowed(1, { speed: 0.3 });
  await until('only the one', async () => (await states())[0].state === 'done');
  await until('no process left', async () => await makers() === 0);
  await a.page.waitForTimeout(1500);
  assert.equal(await makers(), 0, 'nothing of the old edit comes after');
  await slowed(2, { speed: 0.4 });
  await until('made after all', async () => (await states()).every((s) => s.state === 'done'));
});

test('the export window: it starts by itself once the copies are there, and a copy that fails is said', async () => {
  await slowed(4, { speed: 0.35 });
  await a.page.evaluate(() => window.__qveDebug.editor.set({ exportOpen: true }));
  await a.page.getByTestId('export-waits').waitFor();
  await a.page.getByRole('button', { name: 'Export video' }).click();
  const last = () => a.page.evaluate(() => { const { snap, ...it } = window.__qveDebug.exportQueue.queue.get().items.at(-1); return it; });
  await until('the export', async () => (await last()).status !== 'running');
  assert.equal((await last()).status, 'done', (await last()).error);
  // The file goes away: its copies can't be made.
  const file = path.join(a.data, 'media', 'slow.mp4');
  fs.renameSync(file, file + '.away');
  try {
    await slowed(3, { speed: 0.25 });
    const { data } = await a.tool('export', { name: 'gone' });
    const r = await a.call('get_export_status', { job_id: data.job_id, wait_seconds: 30 });
    assert.ok(r.err, r.text);
    assert.match(r.text, /in-between frames of “slow\.mp4” could not be made.*turn smooth slow motion off/s);
  } finally { fs.renameSync(file + '.away', file); }
  // With the file back the next export tries again.
  const { data } = await a.tool('export', { name: 'back' });
  assert.match((await a.tool('get_export_status', { job_id: data.job_id, wait_seconds: 60 * SLOW })).text, /Export done/);
});

test('a reversed clip: its copy is made for the picture, not for sound the server turns around itself', async () => {
  await a.page.evaluate(() => {
    const q = window.__qveDebug, P = q.project, p = { ...P.EMPTY_PROJECT, canvas: { ...P.DEFAULT_CANVAS, auto: false, w: 640, h: 360, fps: 30 } }, v = P.newTrack('media', p), s = P.newTrack('audio', p);
    q.editor.set({ project: P.normalizeProject({ ...p, tracks: [v, s], clips: [P.newClip('video', v.id, 0, 1, { id: 'v', media: 'slow.mp4', in: 1, out: 2, reverse: true, graded: false }), P.newClip('audio', s.id, 0, 1, { id: 's', media: 'tone.wav', in: 0, out: 1, reverse: true })] }), time: 0, selection: [], past: [], future: [] });
  });
  for (const args of [{ name: 'r1', format: 'wav' }, { name: 'r2' }]) {
    const { data } = await a.tool('export', args);
    assert.match((await a.tool('get_export_status', { job_id: data.job_id, wait_seconds: 60 * SLOW })).text, /Export done/, args.name);
  }
});
