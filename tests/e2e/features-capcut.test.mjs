// A CapCut project from the home screen: listed, imported, opened and drawn; the
// CapCut folder stays exactly as it was.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SLOW, launch, settled } from './app.mjs';
import { MEDIA } from './media.mjs';
import { capcutDraft } from '../capcut-draft.mjs';

let a, box, drafts, folder;
before(async () => {
  box = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-capcut-'));
  drafts = path.join(box, 'com.lveditor.draft');
  a = await launch({ env: { QVE_CAPCUT: drafts }, seed: () => {
    folder = path.join(drafts, '1218');
    fs.mkdirSync(path.join(folder, 'Resources'), { recursive: true });
    fs.copyFileSync(path.join(MEDIA, 'photo.jpg'), path.join(folder, 'Resources', 'photo.jpg'));
    // One file inside the project (by placeholder), the others where they were.
    const draft = capcutDraft((n) => (n === 'photo.jpg' ? '##_draftpath_placeholder_0E685133-18CE-45ED-8CB8-2904A212EC80_##/Resources/photo.jpg' : path.join(MEDIA, n === 'tone.wav' ? 'beeps.wav' : n)));
    fs.writeFileSync(path.join(folder, 'draft_info.json'), JSON.stringify(draft));
    fs.writeFileSync(path.join(drafts, 'root_meta_info.json'), JSON.stringify({ all_draft_store: [{ draft_fold_path: folder, draft_name: 'Beach day', tm_duration: 11e6 }] }));
    fs.mkdirSync(path.join(drafts, 'locked'));
    fs.writeFileSync(path.join(drafts, 'locked', 'draft_info.json'), 'kZ93hR8f0q2mV7xL');
  } });
});
after(async () => { await a?.close(); fs.rmSync(box, { recursive: true, force: true }); });

const snapshot = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort().map((f) => { const s = fs.statSync(path.join(dir, f)); return [f, s.size, s.mtimeMs]; });

test('listed, imported and opened', async () => {
  const { page } = a, was = snapshot(drafts);
  await page.evaluate(() => window.__qveDebug.appState.app.set({ homeOpen: true, tourOpen: false }));
  await page.getByRole('button', { name: 'From CapCut' }).click();
  const box = page.getByTestId('capcut-dialog');
  await box.getByRole('button', { name: /Beach day/ }).waitFor();
  assert.equal(await box.getByRole('button', { name: /Locked by CapCut/ }).isDisabled(), true);
  await box.getByRole('button', { name: /Beach day/ }).click();
  await box.getByRole('button', { name: 'Open project' }).waitFor({ timeout: 30_000 * SLOW });
  const said = await box.innerText();
  for (const x of ['is ready', 'gone.mp4', '1 sticker (Star)', '1 effect (VHS Horror)']) assert.ok(said.includes(x), `${x} missing in: ${said}`);
  if (process.env.QVE_SHOTS) await page.screenshot({ path: path.join(process.env.QVE_SHOTS, 'capcut-result.png') });
  await box.getByRole('button', { name: 'Open project' }).click();
  await page.waitForFunction(() => window.__qveDebug.editor.get().project.name?.startsWith('Beach day') || window.__qveDebug.editor.get().project.clips.length > 3);
  await settled(page);
  const p = await page.evaluate(() => window.__qveDebug.editor.get().project);
  assert.deepEqual([p.canvas.w, p.canvas.h, p.clips.length, p.offline.length], [1080, 1920, 8, 1]);
  assert.deepEqual([...new Set(p.clips.map((c) => c.media).filter(Boolean))].sort(), ['beeps.wav', 'landscape.mp4', 'photo.jpg']);
  assert.deepEqual(snapshot(drafts), was, 'the CapCut folder changed');
  if (process.env.QVE_SHOTS) for (const t of [1.5, 5, 9.5]) { await page.evaluate((t) => window.__qveDebug.mcp.runTool('seek', { time: t }), t); await settled(page, 700); await page.screenshot({ path: path.join(process.env.QVE_SHOTS, `capcut-${t}.png`) }); }
});

test('again: the same files, not copied twice', async () => {
  const { page } = a, media = path.join(a.data, 'media'), was = fs.readdirSync(media).sort();
  const r = await page.evaluate(() => window.__qveDebug.mcp.runTool('import_capcut_project', { name: 'beach day' }));
  assert.ok(!r.isError && /Beach day 2/.test(JSON.stringify(r)), JSON.stringify(r));
  assert.deepEqual(fs.readdirSync(media).sort(), was);
  // Only files the project uses can be asked for.
  const bad = await page.evaluate((folder) => fetch('/api/capcut/file', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder, path: '/etc/hosts' }) }).then((r) => r.status), folder);
  assert.equal(bad, 400);
  assert.deepEqual(a.errors.filter((e) => !/capcut\/file|status of 40/.test(e)), []);
});
