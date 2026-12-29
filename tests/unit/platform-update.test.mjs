// Updates against a made-up releases page: found, fetched, checked, and refused when anything is off.

import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const box = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-update-'));
const file = crypto.randomBytes(3_000_000);
const good = 'sha256:' + crypto.createHash('sha256').update(file).digest('hex');
const release = { tag: 'v99.0.0', digest: good, body: '## New\n- One', where: '' };
const NAME = process.platform === 'win32' ? 'Quick-Video-Editor-windows-x64.exe' : `Quick-Video-Editor-mac-${process.arch}.dmg`;
const page = http.createServer((req, res) => {
  if (req.url === '/file') return res.end(file);
  if (!release.tag) { res.statusCode = 403; return res.end(); }
  res.end(JSON.stringify({ tag_name: release.tag, body: release.body, assets: [{ name: NAME, size: file.length, digest: release.digest, browser_download_url: release.where || `http://127.0.0.1:${page.address().port}/file` }] }));
});
await new Promise((r) => page.listen(0, '127.0.0.1', r));
Object.assign(process.env, { QVE_DATA: path.join(box, 'data'), QVE_MCP_DISCOVERY: path.join(box, 'mcp.json'), QVE_CLAUDE_DESKTOP_CONFIG: path.join(box, 'claude.json'), QVE_UPDATE_API: `http://127.0.0.1:${page.address().port}/latest` });
const installed = [];
globalThis.__qveNative = { packaged: true, openPath: () => {}, installUpdate: async (f, v) => { installed.push([f, v]); return { ok: true }; } };
const { startServer } = await import('../../server/index.js');
const { compareVersions } = await import('../../server/update.js');
const { server } = await startServer({ port: 0, dev: false });
const call = async (url, method = 'GET') => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/update${url}`, { method }); return { status: r.status, ...(await r.json()) }; };
const settled = async () => { for (;;) { const s = await call(''); if (s.phase !== 'downloading') return s; await new Promise((r) => setTimeout(r, 30)); } };
test.after(() => { setTimeout(() => process.exit(), 300).unref(); for (const s of [server, page]) { s.closeAllConnections(); s.close(); } fs.rmSync(box, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

test('versions compare by number', () => {
  assert.deepEqual([['0.10.0', '0.9.3'], ['v0.8.1', '0.8.1'], ['0.8', '0.8.1']].map(([a, b]) => compareVersions(a, b)), [1, 0, -1]);
});

test('found, but nothing is fetched unasked', async () => {
  const s = await call('');
  assert.deepEqual([s.latest, s.newer, s.phase, s.size], ['99.0.0', true, 'idle', file.length]);
  assert.equal((await call('/install', 'POST')).status, 409);
});

test('a file that isn’t the one GitHub lists is thrown away', async () => {
  release.digest = 'sha256:' + '0'.repeat(64);
  await call('?check=1');
  await call('/download', 'POST');
  const s = await settled();
  assert.equal(s.phase, 'idle');
  assert.match(s.error, /not the right file/);
  assert.equal(fs.existsSync(path.join(box, 'data', '.cache', 'update')), false);
  for (const bad of [{ digest: null }, { digest: good, where: 'https://example.com/other.dmg' }]) {
    Object.assign(release, { where: '' }, bad);
    await call('?check=1');
    assert.equal((await call('/download', 'POST')).status, 409);
  }
  Object.assign(release, { digest: good, where: '' });
});

test('fetched, checked and handed over', async () => {
  await call('?check=1');
  await call('/download', 'POST');
  assert.equal((await settled()).phase, 'ready');
  assert.equal((await call('/install', 'POST')).ok, true);
  assert.equal(installed[0][1], '99.0.0');
  assert.ok(fs.readFileSync(installed[0][0]).equals(file));
});

test('up to date, or no answer', async () => {
  release.tag = 'v0.0.1';
  assert.equal((await call('?check=1')).newer, false);
  release.tag = null;
  assert.match((await call('?check=1')).error, /GitHub is busy/);
  assert.equal((await call('')).error, null, 'a failed look nobody asked for stays quiet');
});
