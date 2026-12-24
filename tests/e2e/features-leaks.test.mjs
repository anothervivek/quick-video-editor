// Using things over and over must not pile up memory, nodes, listeners, files
// kept in memory or graphics textures; and filters tapped in the library are layers.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './app.mjs';
import { start } from './features-app.mjs';

let a, cdp;
before(async () => {
  a = await start({ media: ['landscape.mp4', 'silent.mp4'], seed: (d) => fs.copyFileSync(path.join(ROOT, 'web/public/samples/lake.jpg'), path.join(d, 'media', 'lake.jpg')) });
  await a.page.waitForFunction(() => window.__qveDebug.editor.get().media.length >= 3);
  await a.page.evaluate(() => {
    const n = (window.__n = { blobs: 0, tex: 0 }), P = WebGL2RenderingContext.prototype, player = document.querySelector('.viewer canvas').getContext('webgl2');
    const wrap = (o, k, by) => { const f = o[k]; o[k] = function (...x) { by.call(this, x); return f.apply(this, x); }; };
    wrap(URL, 'createObjectURL', () => { n.blobs++; });
    wrap(URL, 'revokeObjectURL', () => { n.blobs--; });
    wrap(P, 'createTexture', function () { if (this === player) n.tex++; });
    wrap(P, 'deleteTexture', function ([t]) { if (t && this === player) n.tex--; });
  });
  cdp = await a.app.context().newCDPSession(a.page);
  await cdp.send('Performance.enable');
});
after(() => a?.close());

async function counts() {
  for (let i = 0; i < 4; i++) { await cdp.send('HeapProfiler.collectGarbage'); await a.page.waitForTimeout(150); }
  const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
  return { mb: m.JSHeapUsedSize / 1e6, listeners: m.JSEventListeners, nodes: m.Nodes, ...(await a.page.evaluate(() => window.__n)) };
}

/** Run `round` until caches fill, then six times more; returns counts before and after, and a note with both. */
async function grow(round) {
  const go = async () => { await a.reset(); await round(); await a.reset(); await a.page.waitForTimeout(300); };
  for (let i = 0; i < 3; i++) await go();
  const x = await counts();
  for (let i = 0; i < 6; i++) await go();
  const y = await counts();
  return { x, y, note: JSON.stringify([x, y]) };
}

test('adding and removing over and over leaves nothing behind', async () => {
  const { x, y, note } = await grow(async () => {
    await a.add('landscape.mp4'); await a.add('silent.mp4'); await a.add('lake.jpg');
    await a.page.evaluate(async () => {
      const q = window.__qveDebug, T = (n, x) => q.mcp.runTool(n, x), frame = () => new Promise((r) => requestAnimationFrame(r));
      for (const e of ['glow', 'vhs', 'glitch']) await T('apply_effect', { effect_id: e, start: 0, duration: 2 });
      for (const l of q.looks.LOOKS.slice(0, 8)) await T('apply_look', { look: l.id });
      for (const s of q.stickers.STICKERS.slice(0, 8)) await T('add_sticker', { sticker_id: s.id, start: 0 });
      for (let i = 0; i < 8; i++) await T('add_text', { text: 'Text ' + Math.random(), start: 0 });
      for (const t of [1, 13, 1]) { q.actions.seek(t); await frame(); await frame(); }
      await T('render_frame', { time: 1 });
    });
  });
  assert.ok(y.mb - x.mb < 4, 'memory ' + note);
  assert.ok(y.listeners - x.listeners < 12, 'listeners ' + note);
  assert.ok(y.nodes - x.nodes < 200, 'nodes ' + note);
  assert.ok(y.blobs <= x.blobs, 'files kept in memory ' + note);
  assert.ok(y.tex - x.tex <= 2, 'textures ' + note);
});

test('a filter tapped in the library is a layer; tapping another swaps it; None takes it off', async () => {
  await a.reset();
  await a.add('lake.jpg');
  const was = (await a.project()).clips, whole = () => a.page.evaluate(() => JSON.stringify(window.__qveDebug.editor.get().params));
  const params = await whole();
  await a.page.locator('.rail-btn[title="Filters"]').click();
  const cards = a.page.locator('.lut-card[role=button]');
  const layers = async () => (await a.project()).clips.filter((c) => c.kind === 'effect').map((c) => [c.effect.id, c.adjust.look.id, c.start]);
  await cards.nth(2).click();
  const first = await layers();
  assert.equal(first.length, 1); assert.equal(first[0][0], 'filter');
  await cards.nth(3).click();
  const second = await layers();
  assert.equal(second.length, 1); assert.notEqual(second[0][1], first[0][1]);
  assert.deepEqual((await a.project()).clips.filter((c) => c.kind !== 'effect'), was, 'the photo itself is untouched');
  assert.equal(await whole(), params, 'and so is the whole-edit look');
  await a.page.evaluate(() => { window.__qve.undo(); window.__qve.undo(); });
  assert.deepEqual((await a.project()).clips, was);
});

// Chromium never frees a media element that got an audio source node while its AudioContext
// lives, so engine.ts would have to reuse elements. Until it does this fails, without failing the run.
test('videos that were played are freed when removed', { todo: 'engine.ts makes a new element per clip' }, async () => {
  const { x, y, note } = await grow(async () => {
    await a.add('landscape.mp4');
    await a.page.evaluate(async () => { const q = window.__qveDebug; q.engine.play(); await new Promise((r) => setTimeout(r, 300)); q.engine.pause(); });
  });
  assert.ok(y.nodes - x.nodes < 200, 'nodes ' + note);
});
