// The real server (no window): who may use it, media handling and every ffmpeg
// job that depends on the system's encoders. Runs on macOS and Windows.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// A folder with a space and a quote, like real ones.
const box = fs.mkdtempSync(path.join(os.tmpdir(), "qve it's here "));
const data = path.join(box, 'my data');
Object.assign(process.env, { QVE_DATA: data, QVE_MCP_DISCOVERY: path.join(box, 'mcp.json'), QVE_CLAUDE_DESKTOP_CONFIG: path.join(box, 'claude.json') });

// Left by a run that a power cut ended; its process number belongs to another program now.
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, '.qve-running.json'), JSON.stringify({ pid: process.ppid, startedAt: Date.now() - (os.uptime() + 3600) * 1000 }));

const { FFMPEG } = await import('../../server/bin.js');
const { startServer } = await import('../../server/index.js');
const { probe, mediaPath } = await import('../../server/media.js');
const { server } = await startServer({ port: 0, dev: false });
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const media = path.join(data, 'media');
const make = (name, ...args) => execFileSync(FFMPEG, ['-y', '-v', 'error', ...args, path.join(media, name)]);
make('photo one.jpg', '-f', 'lavfi', '-i', 'testsrc=size=1200x800', '-frames:v', '1');
make('wide.png', '-f', 'lavfi', '-i', 'testsrc=size=4000x10', '-frames:v', '1');
make('pic.webp', '-f', 'lavfi', '-i', 'testsrc=size=640x480', '-frames:v', '1');
make('moving.webp', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=5:duration=1', '-loop', '0');
const sound = ['-f', 'lavfi', '-i', 'sine=frequency=300:duration=2', '-c:a', 'aac', '-shortest'];
make('clip.mp4', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=2', ...sound, '-c:v', 'libx264', '-pix_fmt', 'yuv420p');
make('talk.part2.mov', '-f', 'lavfi', '-i', 'testsrc2=size=322x242:rate=25:duration=1', '-c:v', 'prores_ks');

test.after(() => {
  setTimeout(() => process.exit(), 300).unref();
  server.closeAllConnections(); server.close();
  fs.rmSync(box, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** A request with exactly these headers (fetch won't let us set Host or Sec-Fetch-*). */
const raw = (method, url, headers = {}, body) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString('utf8') }));
  });
  req.on('error', reject);
  req.end(body);
});
const json = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const finished = async (url, key = 'state') => {
  for (let i = 0; i < 600; i++) {
    const { body } = await json('GET', url);
    if (body[key] === 'done') return body;
    assert.notEqual(body[key], 'error', body.error);
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('took too long: ' + url);
};

test('other websites are refused', async () => {
  const st = async (...a) => (await raw(...a)).status;
  assert.equal(await st('GET', '/api/media'), 200, 'curl and other programs');
  assert.equal(await st('GET', '/api/media', { Host: `localhost:${port}` }), 200);
  assert.equal(await st('GET', '/api/media', { Host: `evil.example:${port}` }), 403, 'DNS rebinding');
  assert.equal(await st('GET', '/', { Host: 'evil.example' }), 403);
  assert.equal(await st('GET', '/api/mcp/status', { Host: `evil.example:${port}` }), 403, 'the page that holds the MCP token');
  assert.equal(await st('PUT', '/api/session', { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, '{}'), 403);
  assert.equal(await st('DELETE', '/api/media/clip.mp4', { Origin: 'null' }), 403);
  assert.equal(await st('POST', '/api/reveal', { Origin: 'http://localhost:3000' }), 403, 'another local page');
  assert.equal(await st('GET', '/media/clip.mp4', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'video' }), 403);
  assert.equal(await st('GET', '/', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' }), 403);
  assert.notEqual(await st('GET', '/', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }), 403, 'following a link');
  assert.equal(await st('GET', '/api/media', { Origin: `http://localhost:${port}`, Host: `localhost:${port}`, 'Sec-Fetch-Site': 'same-origin' }), 200, 'the editor itself');
  assert.equal(await st('POST', '/mcp', { 'Content-Type': 'application/json' }, '{}'), 401, 'MCP without its token');
});

test('MCP works with its token', async () => {
  const { token, url } = JSON.parse(fs.readFileSync(process.env.QVE_MCP_DISCOVERY, 'utf8'));
  assert.equal(url, `${base}/mcp`);
  const r = await fetch(url, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }),
  });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /quick-video-editor/);
});

test('no route leaves its folder', async () => {
  fs.writeFileSync(path.join(data, 'secret.txt'), 'secret');
  for (const url of ['/media/..%2fsecret.txt', '/media/%2e%2e/secret.txt', '/luts/..%5csecret.txt', '/cache/proxy/..%2f..%2f..%2fsecret.txt', '/api/media/%2e%2e%2fsecret.txt/thumb', '/api/projects/..%2fsecret.txt', '/api/versions/..%2f..%2f/secret']) {
    const r = await raw('GET', url);
    assert.ok(!r.text.includes('secret\n') && r.text !== 'secret', url);
  }
  assert.equal((await raw('DELETE', '/api/media/%2e%2e')).status, 404, 'must not trash the whole data folder');
  assert.ok(fs.existsSync(media));
  assert.throws(() => mediaPath('..'), { status: 404 });
  assert.equal((await json('POST', '/api/open', { folder: 'exports', file: '..' })).status, 400);
});

test('bad requests answer with an error and the server goes on', async () => {
  assert.equal((await raw('PUT', '/api/session', { 'Content-Type': 'application/json' }, '{"half')).status, 400);
  assert.equal((await json('GET', '/api/nothing-here')).status, 404);
  assert.equal((await json('PUT', '/api/projects/Empty', {})).status, 400, 'an empty save must not replace a project');
  fs.writeFileSync(path.join(data, '.session.json'), '{"project": {"cl');
  assert.equal((await json('GET', '/api/session')).body, null);
  assert.ok(fs.readdirSync(data).some((f) => f.startsWith('.session.json.damaged-')), 'the damaged edit is kept');
});

test('an upload cut off half way leaves no file', async () => {
  await new Promise((done) => {
    const s = net.connect(port, '127.0.0.1', () => {
      s.write(`POST /api/media/upload?name=cut.mp4 HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Length: 1000000\r\n\r\n${'x'.repeat(5000)}`);
      setTimeout(() => { s.destroy(); setTimeout(done, 400); }, 200);
    });
  });
  assert.deepEqual(fs.readdirSync(media).filter((f) => /cut|uploading/.test(f)), []);
});

test('every picture format has a thumbnail, asked for at the same time or not', async () => {
  for (const name of ['photo one.jpg', 'wide.png', 'pic.webp', 'moving.webp', 'clip.mp4', 'talk.part2.mov']) {
    const all = await Promise.all([1, 2, 3].map(() => fetch(`${base}/api/media/${encodeURIComponent(name)}/thumb`)));
    for (const r of all) {
      assert.equal(r.status, 200, name);
      assert.match(r.headers.get('content-type'), /^image\//);
      assert.ok((await r.arrayBuffer()).byteLength > 200);
    }
  }
  const { body } = await json('GET', '/api/media');
  assert.deepEqual(body.items.filter((i) => i.error || !i.width).map((i) => i.name), []);
  assert.ok(body.items.some((i) => i.name === 'talk.part2.mov'));
});

test('projects: save, rename, duplicate', async () => {
  const project = { name: 'A', clips: [], canvas: { w: 100, h: 100 } };
  assert.equal((await json('PUT', '/api/projects/Trip%20%231', { project })).status, 200);
  assert.equal((await json('POST', '/api/projects/Trip%20%231/rename', { to: 'trip #1' })).body.name, 'trip #1');
  assert.equal((await json('POST', '/api/projects/trip%20%231/duplicate')).body.name, 'trip #1 copy');
  assert.deepEqual((await json('GET', '/api/projects')).body.map((p) => p.name).sort(), ['trip #1', 'trip #1 copy']);
  assert.equal((await json('GET', '/api/projects/trip%20%231')).body.project.name, 'trip #1');
  if (process.platform === 'win32') assert.equal((await json('PUT', '/api/projects/con', { project })).status, 400);
});

const info = async (sub, url) => probe(path.join(data, '.cache', sub, path.basename(url)));

test('proxy, reversed, steadied and slowed copies', { timeout: 300_000 }, async () => {
  const jobs = {
    'proxy-lo': 'proxy?size=640', rev: 'reverse', stab: 'stabilize?level=minimal',
    smooth: 'smooth?mode=blend&mult=2&from=0&to=1',
  };
  for (const [dir, what] of Object.entries(jobs)) {
    const url = `/api/media/clip.mp4/${what}`;
    await Promise.all([json('POST', url), json('POST', url)]); // twice at once: made once
    const done = await finished(url);
    const i = await info(dir, done.url);
    assert.equal(i.codec, 'h264', what);
    assert.deepEqual([i.width, i.height], [640, 360], what);
    assert.ok(Math.abs(i.duration - (dir === 'smooth' ? 1 : 2)) < 0.15, `${what}: ${i.duration}`);
  }
  const flow = '/api/media/clip.mp4/smooth?mode=flow&mult=2&from=0&to=1';
  await json('POST', flow);
  assert.ok((await finished(flow)).url);
  const { body } = await json('POST', '/api/media/talk.part2.mov/prepare');
  assert.equal((await info('proxy', body.url)).codec, 'h264');
});

test('smooth copies: queued ones say so, and canceling ends running and queued ones', { timeout: 120_000 }, async () => {
  const url = (i) => `/api/media/clip.mp4/smooth?mode=flow&mult=${2 + i}&from=0&to=2`;
  const all = [0, 1, 2, 3, 4, 5, 6, 7];
  const first = await Promise.all(all.map((i) => json('POST', url(i))));
  assert.ok(first.every((r) => r.body.state === 'running'), JSON.stringify(first));
  assert.equal((await json('GET', url(7))).body.queued, true);
  for (const i of all) assert.equal((await json('DELETE', url(i))).body.state, 'none');
  assert.equal((await json('POST', url(7))).body.state, 'running'); // wanted again while the old one still cleans up
  assert.ok((await finished(url(7))).url);
  for (const i of all.slice(0, 7)) assert.equal((await json('GET', url(i))).body.state, 'none');
  assert.deepEqual(fs.readdirSync(path.join(data, '.cache', 'smooth')).filter((f) => /part/i.test(f)), []);
});

test('exports: H.264, HEVC, GIF, PNG frames and sound', { timeout: 300_000 }, async () => {
  const canvas = { w: 320, h: 180, fps: 30 };
  const audio = [{ media: 'clip.mp4', in: 0, start: 0, dur: 1, volume: 100, denoise: true }];
  for (const format of ['h264', 'hevc', 'gif', 'png', 'wav']) {
    const { body: job } = await json('POST', '/api/render-export', { canvas, duration: 1, audio, output: { name: `Ex: ${format}`, format } });
    assert.ok(job.id, JSON.stringify(job));
    if (job.frame) {
      const r = await fetch(`${base}/api/render-export/${job.id}/frames`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.alloc(320 * 180 * 4 * 30, 128) });
      assert.equal(r.status, 200);
      await json('POST', `/api/render-export/${job.id}/finish`);
    }
    const done = await finished(`/api/export/${job.id}`, 'status');
    const out = path.join(data, 'exports', done.fileName);
    if (format === 'png') assert.equal(fs.readdirSync(out).filter((f) => f.endsWith('.png')).length, 30);
    else if (format === 'hevc' || format === 'h264') assert.equal((await probe(out)).codec, format);
    else assert.ok(fs.statSync(out).size > 100);
  }
});

test('a run ended by a power cut is noticed, even when its process number is in use again', async () => {
  assert.equal((await json('GET', '/api/recovery')).body.unclean, true);
  await json('POST', '/api/recovery/dismiss');
  assert.equal((await json('GET', '/api/recovery')).body.unclean, false);
});

test('text to speech with the system voices', { timeout: 180_000 }, async (t) => {
  const voices = await json('GET', '/api/tts/voices');
  if (process.platform === 'linux') return assert.equal(voices.status, 501);
  assert.equal(voices.status, 200, voices.body.error);
  if (!voices.body.length) return t.skip('no voices on this computer');
  const text = 'It\'s "quoted"; $env:PATH `n $(exit 3) & done | é';
  const voice = voices.body.find((v) => v.lang.startsWith('en'))?.id ?? voices.body[0].id;
  const made = await json('POST', '/api/tts', { text, voice, rate: 200 });
  assert.equal(made.status, 200, made.body.error);
  assert.ok(made.body.duration > 0.5);
  assert.equal((await json('POST', '/api/tts', { text, voice: 'x"; calc; "' })).status, 400);
  const preview = await fetch(`${base}/api/tts/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Hi', voice }) });
  assert.equal(preview.status, 200);
  assert.equal(Buffer.from(await preview.arrayBuffer()).toString('latin1', 0, 4), 'RIFF');
});
