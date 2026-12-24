// The desktop shell: what differs between macOS and Windows, quitting, and
// starting again after something went wrong.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { launch, build, settled, ROOT, SLOW } from './app.mjs';

/** With QVE_TEST_SHOTS=/folder, save what is on the screen: the window with the buttons Windows draws in it. */
function shot(name) {
  const dir = process.env.QVE_TEST_SHOTS;
  if (!dir || process.platform !== 'win32') return;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}${process.env.QVE_TEST_APP ? ' (packaged)' : ''}.png`);
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size); $i.Save($env:QVE_SHOT)'], { env: { ...process.env, QVE_SHOT: file }, timeout: 60_000 });
  } catch (err) { console.warn('No screenshot:', err.message); }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('the page knows the computer it runs on', async () => {
  const a = await launch();
  try {
    const told = new URL(a.page.url()).searchParams.get('platform');
    assert.equal(told, { darwin: 'mac', win32: 'win' }[process.platform] ?? 'linux');
    const seen = await a.app.evaluate(({ app, BrowserWindow, Menu }) => ({
      menu: Menu.getApplicationMenu().items.length, size: BrowserWindow.getAllWindows()[0].getMinimumSize(), name: app.getName(),
    }));
    assert.ok(seen.menu >= 5);
    assert.deepEqual(seen.size, [1100, 680]);
    // The parts of the page that need WebGL2 have it (software drawing on machines without a graphics card).
    assert.ok(await a.page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')));
    await wait(1000);
    shot('home');
    await a.page.evaluate(() => __qveDebug.appState.app.set({ homeOpen: false, tourOpen: false }));
    await wait(500);
    shot('editor');
  } finally { await a.close(); }
});

test('Alt opens the menu on Windows, Alt with something else does not', { skip: process.platform !== 'win32' }, async () => {
  const a = await launch();
  try {
    await a.page.evaluate(() => __qveDebug.appState.app.set({ homeOpen: false }));
    await a.app.evaluate(({ Menu }) => { globalThis.opened = 0; Menu.getApplicationMenu().popup = () => { globalThis.opened++; }; });
    const opened = () => a.app.evaluate(() => globalThis.opened);
    await a.page.keyboard.press('Alt');
    await wait(200);
    assert.equal(await opened(), 1);
    await a.page.keyboard.press('Alt+KeyB');
    await wait(200);
    assert.equal(await opened(), 1);
    await a.page.keyboard.press('F10');
    await wait(200);
    assert.equal(await opened(), 2);
  } finally { await a.close(); }
});

test('the packaged app has its programs and libraries', { skip: !process.env.QVE_TEST_APP }, () => {
  const exe = process.env.QVE_TEST_APP;
  const res = process.platform === 'darwin' ? path.join(path.dirname(exe), '..', 'Resources') : path.join(path.dirname(exe), 'resources');
  const load = `
    const { createRequire } = require('node:module');
    const { execFileSync } = require('node:child_process');
    const need = createRequire(process.argv[1] + '/app.asar/server/index.js');
    need('onnxruntime-node'); need('sharp');
    const ffmpeg = need('ffmpeg-static').replace('app.asar', 'app.asar.unpacked'), ffprobe = need('@ffprobe-installer/ffprobe').path.replace('app.asar', 'app.asar.unpacked');
    console.log(String(execFileSync(ffmpeg, ['-version'])).split(' ')[0], String(execFileSync(ffprobe, ['-version'])).split(' ')[0]);`;
  const out = execFileSync(exe, ['-e', load, res], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 60_000 });
  assert.match(out, /ffmpeg ffprobe/);
  if (process.platform === 'win32') {
    const [dir] = fs.globSync('app.asar.unpacked/node_modules/onnxruntime-node/bin/*/win32/x64', { cwd: res });
    assert.ok(fs.existsSync(path.join(res, dir, 'msvcp140.dll')), 'the C++ runtime a fresh Windows lacks');
  }
});

// The way Claude Desktop starts it: the app's own program running the bridge as plain Node.
test('the MCP bridge finds the running app', async () => {
  const a = await launch();
  try {
    const setup = await a.page.evaluate(() => fetch('/api/mcp/status').then((r) => r.json()));
    const { command, args, env } = setup.launch;
    // Without this shell's own Node options: an MCP client doesn't pass any.
    const { NODE_OPTIONS: _o, NODE_USE_SYSTEM_CA: _c, ...clean } = process.env;
    const bridge = spawn(command, args, { env: { ...clean, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    const answer = new Promise((r) => bridge.stdout.once('data', (d) => r(String(d))));
    bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }) + '\n');
    assert.match(await Promise.race([answer, wait(20_000 * SLOW).then(() => 'no answer')]), /quick-video-editor/);
    bridge.stdin.end();
    await new Promise((r) => bridge.once('exit', r));
  } finally { await a.close(); }
});

// Only on CI: at home this would put a test file in the owner's Trash.
test('deleting a clip moves it to the Trash', { skip: !process.env.CI }, async () => {
  const a = await launch({ media: ['photo.jpg'] });
  try {
    const status = await a.page.evaluate(() => fetch('/api/media/photo.jpg', { method: 'DELETE' }).then(async (r) => [r.status, await r.text()]));
    assert.equal(status[0], 200, status[1]);
    assert.ok(!fs.existsSync(path.join(a.data, 'media', 'photo.jpg')));
  } finally { await a.close(); }
});

test('quitting in the middle of an export leaves no half video and no ffmpeg', async () => {
  const a = await launch({ media: ['landscape.mp4'] });
  try {
    await build(a.page, ['landscape.mp4']);
    await settled(a.page);
    const pid = await a.page.evaluate(async () => {
      const r = await fetch('/api/render-export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ canvas: { w: 640, h: 360, fps: 30 }, duration: 10, audio: [], output: { name: 'half', format: 'h264' } }) });
      const job = await r.json();
      await fetch(`/api/render-export/${job.id}/frames`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(640 * 360 * 4 * 5) });
      return job.id;
    });
    assert.ok(pid);
    const out = path.join(a.data, 'exports');
    for (let i = 0; i < 50 && !fs.readdirSync(out).length; i++) await wait(100);
    const closed = new Promise((r) => a.app.process().once('exit', r));
    await a.app.evaluate(({ app }) => { setTimeout(() => app.quit(), 50); });
    await closed;
    await wait(500);
    assert.deepEqual(fs.readdirSync(out), []);
    assert.ok(!fs.existsSync(path.join(a.data, '.qve-running.json')), 'a clean exit');
  } finally { await a.close(); }
});

test('starts with a damaged session, settings and probe cache', async () => {
  const a = await launch({
    media: ['silent.mp4'],
    seed: (data) => {
      fs.writeFileSync(path.join(data, '.session.json'), '{"project":{"clips":[{');
      fs.writeFileSync(path.join(data, 'settings.json'), '\0\0\0\0');
      fs.mkdirSync(path.join(data, '.cache'), { recursive: true });
      fs.writeFileSync(path.join(data, '.cache', 'probe.json'), '[');
    },
  });
  try {
    assert.equal(await a.page.evaluate(() => __qveDebug.editor.get().project.clips.length), 0);
    assert.deepEqual(a.errors, []);
  } finally { await a.close(); }
});

test('a second start hands over to the running app', async () => {
  const a = await launch();
  try {
    const { file, args, marker } = await a.app.evaluate(({ app }) => ({ file: process.execPath, args: app.getPath('userData'), marker: process.pid }));
    const second = spawn(file, [...(process.env.QVE_TEST_APP ? [] : [ROOT]), `--user-data-dir=${args}`], { env: { ...process.env, QVE_DATA: a.data, PORT: '0', QVE_MCP_DISCOVERY: path.join(a.data, 'mcp2.json') }, stdio: 'ignore' });
    const left = await Promise.race([new Promise((r) => second.once('exit', () => r(true))), wait(20_000 * SLOW)]);
    if (!left) second.kill();
    assert.ok(left, 'the second one quits');
    assert.equal(JSON.parse(fs.readFileSync(path.join(a.data, '.qve-running.json'), 'utf8')).pid, marker);
    assert.ok(!fs.existsSync(path.join(a.data, 'mcp2.json')));
  } finally { await a.close(); }
});
