// The everyday path in the real app: import, edit, undo, save, export, relaunch.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, build, settled, NO_GRAPHICS, SLOW } from './app.mjs';

test('starts clean with no errors', async () => {
  const a = await launch();
  try {
    await a.page.waitForTimeout(1500);
    assert.deepEqual(a.errors, []);
  } finally { await a.close(); }
});

test('import, edit, undo and redo', async () => {
  const a = await launch({ media: ['landscape.mp4', 'photo.jpg', 'beeps.wav'] });
  try {
    const { page } = a;
    const ids = await build(page, ['landscape.mp4', 'photo.jpg', 'beeps.wav']);
    assert.equal(ids.length, 3);
    await settled(page);
    const count = () => page.evaluate(() => __qveDebug.editor.get().project.clips.length);
    await page.evaluate((id) => { __qveDebug.actions.select([id]); __qveDebug.actions.seek(4); __qveDebug.actions.splitAtPlayhead(); }, ids[0]);
    assert.equal(await count(), 4);
    await page.evaluate(() => __qveDebug.mcp && window.__qve.undo());
    assert.equal(await count(), 3);
    await page.evaluate(() => window.__qve.redo());
    assert.equal(await count(), 4);
    await page.waitForTimeout(1200);
    assert.deepEqual(a.errors, []);
  } finally { await a.close(); }
});

test('exports a short range', { skip: NO_GRAPHICS }, async () => {
  const a = await launch({ media: ['landscape.mp4'] });
  try {
    await build(a.page, ['landscape.mp4']);
    await settled(a.page);
    const job = await a.page.evaluate(async () => {
      const run = await __qveDebug.exporter.runExport({ name: 'smoke', format: 'h264', resolution: 360, quality: 'standard', mute: false, range: { from: 1, to: 2 } }, () => {});
      return run.done;
    });
    assert.equal(job.status, 'done');
    assert.ok(fs.statSync(path.join(a.data, 'exports', job.fileName)).size > 5000);
  } finally { await a.close(); }
});

test('the edit is still there after a relaunch', async () => {
  const data = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'qve-relaunch-'));
  try {
    const a = await launch({ media: ['landscape.mp4'], data });
    await build(a.page, ['landscape.mp4']);
    await a.page.waitForTimeout(1200);
    await a.close();
    const b = await launch({ data });
    try {
      await b.page.waitForFunction(() => __qveDebug.editor.get().project.clips.length === 1, null, { timeout: 10_000 * SLOW });
    } finally { await b.close(); }
  } finally { fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
