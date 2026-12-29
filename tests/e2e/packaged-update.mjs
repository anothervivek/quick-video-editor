// The packaged app updates itself for real, from a made-up releases page.
//
//   node tests/e2e/packaged-update.mjs <the installed app's program> <installer> <version in it>
//
// The app is replaced: on a Mac give it a copy. On Windows the installer starts
// the new version itself, so this is for test machines only.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { SLOW, launch } from './app.mjs';

const [exe, installer, version] = process.argv.slice(2);
const mac = process.platform === 'darwin';
const digest = await new Promise((r) => { const h = crypto.createHash('sha256'); fs.createReadStream(installer).on('data', (d) => h.update(d)).on('end', () => r(h.digest('hex'))); });
const page = http.createServer((req, res) => {
  if (req.url === '/file') return fs.createReadStream(installer).pipe(res);
  res.end(JSON.stringify({ tag_name: `v${version}`, body: '## What’s new\n- A **test** version', assets: [{ name: mac ? `Quick-Video-Editor-mac-${process.env.QVE_ARCH || process.arch}.dmg` : 'Quick-Video-Editor-windows-x64.exe', size: fs.statSync(installer).size, digest: `sha256:${digest}`, browser_download_url: `http://127.0.0.1:${page.address().port}/file` }] }));
});
await new Promise((r) => page.listen(0, '127.0.0.1', r));

process.env.QVE_TEST_APP = exe;
const was = fs.statSync(exe);
const a = await launch({ env: { QVE_UPDATE_API: `http://127.0.0.1:${page.address().port}/latest`, QVE_UPDATE_FROM: '0.0.1', QVE_UPDATE_STAY_CLOSED: '1' } });
// From the home screen, which covers the top bar.
await a.page.locator('.home-screen').getByTestId('update-chip').click({ timeout: 20_000 * SLOW });
const box = a.page.getByTestId('update-dialog');
await box.getByText(`Version ${version} is out`).waitFor();
if (process.env.QVE_SHOTS) await a.page.screenshot({ path: path.join(process.env.QVE_SHOTS, 'update.png') });
await box.getByRole('button', { name: /^Download/ }).click();
const closed = a.app.waitForEvent('close', { timeout: 120_000 * SLOW });
await box.getByRole('button', { name: 'Restart and update' }).click({ timeout: 60_000 * SLOW });
await closed;
console.log('closed itself');
page.closeAllConnections(); page.close();

const changed = () => { const s = fs.statSync(exe, { throwIfNoEntry: false }); return s && (s.ino !== was.ino || s.mtimeMs !== was.mtimeMs || s.birthtimeMs !== was.birthtimeMs); };
for (const t0 = Date.now(); !changed();) { assert.ok(Date.now() - t0 < 120_000, 'the app was not replaced'); await new Promise((r) => setTimeout(r, 500)); }
if (mac) {
  await new Promise((r) => setTimeout(r, 1500));
  const dir = path.resolve(exe, '..', '..', '..', '..');
  assert.deepEqual(fs.readdirSync(dir).filter((f) => /^\.(old|new)-/.test(f)), [], 'nothing is left behind');
  const b = await launch({});
  assert.equal((await b.page.evaluate(() => fetch('/api/app-info').then((r) => r.json()))).version, version);
  await b.close();
}
await a.close();
console.log(`updated to ${version}`);
process.exit(0);
