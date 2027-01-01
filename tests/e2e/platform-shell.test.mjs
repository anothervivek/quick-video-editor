// The desktop shell: what differs between macOS and Windows, quitting, and
// starting again after something went wrong.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import { launch, build, settled, ROOT, NO_GRAPHICS, SLOW } from './app.mjs';

/** With QVE_TEST_SHOTS=/folder, save what is on the screen: the window with the buttons Windows draws in it. */
function shot(name) {
  const dir = process.env.QVE_TEST_SHOTS;
  if (!dir || process.platform !== 'win32') return;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}${process.env.QVE_TEST_APP ? ' (packaged)' : ''}.png`);
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size); $i.Save($env:QVE_SHOT)'], { env: { ...process.env, QVE_SHOT: file }, timeout: 60_000, windowsHide: true });
  } catch (err) { console.warn('No screenshot:', err.message); }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('the page knows the computer it runs on', async () => {
  const a = await launch();
  try {
    const told = new URL(a.page.url()).searchParams.get('platform');
    assert.equal(told, { darwin: 'mac', win32: 'win' }[process.platform] ?? 'linux');
    const seen = await a.app.evaluate(({ BrowserWindow, Menu, screen }) => {
      const w = BrowserWindow.getAllWindows()[0];
      return { menu: Menu.getApplicationMenu().items.length, least: w.getMinimumSize(), at: w.getBounds(), area: screen.getDisplayMatching(w.getBounds()).workArea };
    });
    assert.ok(seen.menu >= 5);
    const { least, at, area } = seen;
    assert.ok(least[0] <= area.width && least[1] <= area.height, `smallest size ${least} on ${area.width}x${area.height}`);
    // A maximized window on Windows reaches a few pixels past the screen's edges with its invisible border.
    const edge = process.platform === 'win32' ? 12 : 0;
    assert.ok(at.x >= area.x - edge && at.y >= area.y - edge && at.x + at.width <= area.x + area.width + edge && at.y + at.height <= area.y + area.height + edge, `window ${JSON.stringify(at)} on ${JSON.stringify(area)}`);
    // The parts of the page that need WebGL2 have it (software drawing on machines without a graphics card).
    if (!NO_GRAPHICS) assert.ok(await a.page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')));
    await wait(1000);
    shot('home');
    await a.page.evaluate(() => __qveDebug.appState.app.set({ homeOpen: false, tourOpen: false }));
    await wait(500);
    shot('editor');
  } finally { await a.close(); }
});

// Electron's own input: Playwright's keys go straight to the page and skip the shell.
test('Alt opens the menu on Windows, Alt with something else does not', { skip: process.platform !== 'win32' }, async () => {
  const a = await launch();
  try {
    await a.page.evaluate(() => __qveDebug.appState.app.set({ homeOpen: false }));
    await a.app.evaluate(({ Menu }) => { globalThis.opened = 0; Menu.getApplicationMenu().popup = () => { globalThis.opened++; }; });
    const opened = async (...events) => {
      await a.app.evaluate(({ BrowserWindow }, list) => {
        globalThis.opened = 0;
        for (const e of list) BrowserWindow.getAllWindows()[0].webContents.sendInputEvent(e);
      }, events);
      await wait(300);
      return a.app.evaluate(() => globalThis.opened);
    };
    const down = (keyCode, ...modifiers) => ({ type: 'keyDown', keyCode, modifiers });
    const up = (keyCode, ...modifiers) => ({ type: 'keyUp', keyCode, modifiers });
    const click = (type) => ({ type, x: 300, y: 600, button: 'left', clickCount: 1, modifiers: ['alt'] });
    assert.equal(await opened(down('Alt', 'alt'), up('Alt')), 1, 'Alt');
    assert.equal(await opened(down('Alt', 'alt'), down('B', 'alt'), up('B', 'alt'), up('Alt')), 0, 'Alt+B');
    assert.equal(await opened(down('Alt', 'alt'), click('mouseDown'), click('mouseUp'), up('Alt')), 0, 'Alt-click');
    assert.equal(await opened(down('F10'), up('F10')), 1, 'F10');
  } finally { await a.close(); }
});

/** Press keys as the keyboard does, through Windows itself. They go to whatever window is in front, so only on CI. */
function realKeys(...codes) {
  const press = codes.map((c) => `$k::keybd_event(${c}, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60; $k::keybd_event(${c}, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60`).join('; ');
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `$k = Add-Type -PassThru -Name Keys -Namespace Qve -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);'; ${press}`], { timeout: 60_000, windowsHide: true });
}

test('the Alt key really opens the menu, and it stays open until Escape', { skip: process.platform !== 'win32' || !process.env.CI }, async () => {
  const a = await launch();
  try {
    await a.page.evaluate(() => __qveDebug.appState.app.set({ homeOpen: false, tourOpen: false }));
    await a.app.evaluate(({ BrowserWindow, Menu }) => {
      globalThis.menuLog = [];
      const menu = Menu.getApplicationMenu();
      menu.on('menu-will-show', () => menuLog.push('open'));
      menu.on('menu-will-close', () => menuLog.push('close'));
      BrowserWindow.getAllWindows()[0].focus();
    });
    await wait(500);
    assert.ok(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused()), 'the window is in front');
    const log = () => a.app.evaluate(() => menuLog.join(' '));
    realKeys(0x12); // Alt
    await wait(700);
    shot('alt menu');
    assert.equal(await log(), 'open');
    realKeys(0x1b); // Escape
    await wait(700);
    assert.equal(await log(), 'open close');
  } finally { await a.close(); }
});

/** This shell's environment without its own Node options: they aren't there when the app is started normally. */
const plainEnv = () => { const { NODE_OPTIONS: _o, NODE_USE_SYSTEM_CA: _c, ...env } = process.env; return env; };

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
  const out = execFileSync(exe, ['-e', load, res], { env: { ...plainEnv(), ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 60_000 });
  assert.match(out, /ffmpeg ffprobe/);
  if (process.platform === 'win32') {
    const [dir] = fs.globSync('app.asar.unpacked/node_modules/onnxruntime-node/bin/*/win32/x64', { cwd: res });
    assert.ok(fs.existsSync(path.join(res, dir, 'msvcp140.dll')), 'the C++ runtime a fresh Windows lacks');
  }
});

// The way Claude Desktop starts it: the app's own program running the bridge as plain Node.
test('the MCP bridge finds the running app, answers for a closed one and opens it only for a tool', async () => {
  const a = await launch();
  const bridges = [];
  let again = 0;
  try {
    const setup = await a.page.evaluate(() => fetch('/api/mcp/status').then((r) => r.json()));
    const { command, args, env } = setup.launch;
    const discovery = env.QVE_MCP_DISCOVERY, about = discovery.replace(/\.json$/, '-about.json');
    const running = () => { try { return JSON.parse(fs.readFileSync(discovery, 'utf8')).pid; } catch { return 0; } };
    const exe = process.env.QVE_TEST_APP || createRequire(import.meta.url)('electron');
    const open = [exe, ...(process.env.QVE_TEST_APP ? [] : [ROOT]), `--user-data-dir=${path.join(path.dirname(discovery), 'profile')}`].map((x) => `"${x}"`).join(' ');
    const chat = async () => {
      const bridge = spawn(command, args, { env: { ...plainEnv(), QVE_DATA: a.data, PORT: '0', QVE_MCP_LAUNCH: open, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
      bridges.push(bridge);
      const waiting = new Map();
      let buf = '', n = 0;
      bridge.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { const m = JSON.parse(buf.slice(0, i)); waiting.get(m.id)?.(m.result ?? m.error); } });
      const ask = (method, params = {}) => Promise.race([
        new Promise((r) => { waiting.set(++n, r); bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); }),
        wait(60_000 * SLOW).then(() => `no answer to ${method}`),
      ]);
      const hello = await ask('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
      bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      return { ask, told: [hello, await ask('tools/list'), await ask('prompts/list'), await ask('resources/list')] };
    };
    const { told } = await chat();
    assert.equal(told[0].serverInfo.name, 'quick-video-editor');
    assert.ok(told[1].tools.length > 15, `${told[1].tools.length} tools`);
    assert.ok(fs.existsSync(about));

    await a.app.close();
    for (const t0 = Date.now(); process.platform !== 'win32' && running() && Date.now() - t0 < 10_000;) await wait(100);
    const before = running();
    const closed = await chat();
    assert.deepEqual(closed.told, told, 'the same answers with the app closed');
    await wait(3000);
    assert.equal(running(), before, 'still closed');

    const seen = await closed.ask('tools/call', { name: 'describe_timeline', arguments: {} });
    again = running();
    assert.ok(again && again !== before, 'a tool opens it');
    assert.ok(seen.content?.[0].text && !seen.isError, JSON.stringify(seen));
  } finally {
    for (const b of bridges) b.stdin.end();
    await Promise.all(bridges.map((b) => b.exitCode === null && new Promise((r) => b.once('exit', r))));
    if (again) { process.kill(again); await wait(1500); }
    await a.close();
  }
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
