// Keyboard and focus: dialogs, menus, tabs and sliders; and that playing an
// edit doesn't redraw the panels.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { build, launch, settled, SLOW } from './app.mjs';
import { asPlatform, fakeCapture, reset } from './ui-states.mjs';

let a, page;
before(async () => {
  a = await launch({ media: ['landscape.mp4', 'vertical.mp4', 'beeps.wav'] });
  page = a.page;
  await asPlatform(page);
  page.setDefaultTimeout(5000 * SLOW);
  await fakeCapture(page);
  await build(page, ['landscape.mp4', 'vertical.mp4']);
  await settled(page);
});
after(() => a?.close());

const state = (fn, arg) => page.evaluate(fn, arg);
const select = (i) => state((i) => { const q = window.__qveDebug; q.actions.select([q.editor.get().project.clips[i].id]); q.editor.set({ rightTab: 'clip' }); }, i);

const DIALOGS = {
  export: () => window.__qveDebug.editor.set({ exportOpen: true }),
  settings: () => window.__qveDebug.appState.openSettings('general'),
  versions: () => window.__qveFile.versions(),
  relink: () => window.__qveFile.relink(),
  record: () => window.__qveFile.record(),
  'save as': () => window.__qveFile.saveAs(),
  open: () => window.__qveFile.open(),
  'new project': () => window.__qveFile.newProject(),
  shortcuts: () => window.__qveDebug.editor.set({ helpOpen: true }),
  'command palette': () => window.__qveDebug.keymap.runAction('palette'),
};

for (const [name, open] of Object.entries(DIALOGS)) {
  test(`dialog keys: ${name}`, async () => {
    await reset(page);
    await page.locator('.topbar [data-tour="export"]').focus();
    await state(open);
    await page.waitForSelector('[aria-modal="true"]');
    const inside = () => state(() => !!document.activeElement.closest('[aria-modal="true"]'));
    assert.ok(await inside(), 'the focus moves in');
    for (let i = 0; i < 40; i++) { await page.keyboard.press(i % 7 === 6 ? 'Shift+Tab' : 'Tab'); assert.ok(await inside(), 'the focus stays in'); }
    await page.keyboard.press('Escape');
    await page.waitForSelector('[aria-modal="true"]', { state: 'detached' });
    assert.ok(await state(() => document.activeElement.matches('[data-tour="export"]')), 'the focus goes back');
  });
}

test('menus: arrows move, Escape closes and returns, they stay in the window', async () => {
  await reset(page);
  for (const sel of ['.file-menu .icon-btn', '.transport .ratio-menu > button', '.view-menu > button']) {
    await page.locator(sel).first().click();
    const box = await page.locator('.menu').boundingBox();
    const win = await state(() => [innerWidth, innerHeight]);
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= win[0] && box.y + box.height <= win[1], sel);
    await page.keyboard.press('ArrowDown');
    assert.ok(await state(() => !!document.activeElement.closest('.menu')), sel);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.menu').count(), 0, sel);
    assert.ok(await state((s) => document.activeElement.matches(s), sel), sel);
  }
});

test('tabs: arrows move along the rail', async () => {
  await reset(page);
  await state(() => window.__qveDebug.editor.set({ leftTab: 'media' }));
  await page.locator('.panel.left .btn.primary').focus();
  await page.keyboard.press('Tab');
  await page.locator('.rail-btn.on').focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await state(() => window.__qveDebug.editor.get().leftTab), 'audio');
});

test('sliders: arrow keys after Tab, typed values are limited, double-click resets', async () => {
  await reset(page);
  await select(0);
  const slider = page.locator('.slider', { hasText: 'Scale' }).first();
  const scale = () => state(() => window.__qveDebug.editor.get().project.clips[0].scale);
  const time = () => state(() => window.__qveDebug.editor.get().time);
  const range = slider.locator('input[type=range]');

  await page.keyboard.press('Tab');
  await range.focus();
  const t = await time();
  await page.keyboard.press('ArrowRight');
  assert.equal(await scale(), 101);
  assert.equal(await time(), t, 'the playhead stays');

  await slider.locator('.slider-num').click();
  await slider.locator('.slider-input').fill('9999');
  await page.keyboard.press('Enter');
  assert.equal(await scale(), 400);

  await range.dblclick();
  assert.equal(await scale(), 100);

  // After a click the arrow keys still step frames, as before.
  await page.locator('.stage').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ArrowRight');
  assert.notEqual(await time(), t);
});

test('curve editor: takes the focus, Escape closes it and nothing else', async () => {
  await reset(page);
  await select(0);
  await state(() => {
    const q = window.__qveDebug;
    q.setProject((p) => ({ ...p, clips: p.clips.map((c, i) => (i ? c : { ...c, kf: { scale: [{ t: 0, v: 100, ease: 'inout' }, { t: 2, v: 140, ease: 'linear' }] } })) }));
  });
  await page.locator('.kf-curve-btn').click();
  assert.ok(await state(() => !!document.activeElement.closest('.curve-modal')));
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.curve-modal').count(), 0);
  assert.equal(await state(() => window.__qveDebug.editor.get().selection.length), 1, 'the clip stays selected');
  assert.ok(await state(() => document.activeElement.matches('.kf-curve-btn')));
  await state(() => window.__qve.undo());
});

test('playing does not redraw the panels', async () => {
  await reset(page);
  await select(0);
  await state(() => {
    window.__qveDebug.actions.seek(0);
    window.changes = 0;
    const seen = new MutationObserver((l) => { window.changes += l.length; });
    for (const el of document.querySelectorAll('.panel, .rail, .topbar')) seen.observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
    window.__qveDebug.actions.togglePlay();
  });
  await page.waitForTimeout(1500);
  const n = await state(() => { window.__qveDebug.actions.togglePlay(); return window.changes; });
  assert.ok(n < 10, `${n} changes`);
});

test('nothing keeps drawing once paused, with the mixer open', async () => {
  await reset(page);
  await state(async () => {
    const q = window.__qveDebug;
    q.library.addAudioAt(q.editor.get().media.find((m) => m.name === 'beeps.wav'), 0);
    q.audioActions.toggleMixer();
    q.actions.seek(0);
    q.actions.togglePlay();
    window.frames = 0;
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = (fn) => { window.frames++; return raf(fn); };
  });
  const lit = () => state(() => { const c = [...document.querySelectorAll('.ax-meter')].at(-1); const d = c.getContext('2d').getImageData(3, c.height - 4, 1, 1).data; return d[1] > 100 && d[3] > 200; });
  await page.waitForFunction(() => { const c = [...document.querySelectorAll('.ax-meter')].at(-1); const d = c.getContext('2d').getImageData(3, c.height - 4, 1, 1).data; return d[1] > 100 && d[3] > 200; });
  await state(() => window.__qveDebug.actions.togglePlay());
  await page.waitForTimeout(6000); // the levels fall 24 dB a second
  await state(() => { window.frames = 0; });
  await page.waitForTimeout(1000);
  assert.equal(await state(() => window.frames), 0);
  assert.notEqual(await lit(), true, 'the meter is empty');
  await state(() => { window.__qveDebug.actions.seek(0); window.__qveDebug.actions.togglePlay(); });
  await page.waitForTimeout(500);
  assert.ok(await state(() => window.frames) > 20 / SLOW, 'it runs again on play');
  await state(() => { window.__qveDebug.actions.togglePlay(); window.__qveDebug.audioActions.toggleMixer(); });
});

test('opening a project finds media that was just put in the folder', async () => {
  await reset(page);
  const name = 'late.mp4';
  fs.copyFileSync(path.join(a.data, 'media', 'landscape.mp4'), path.join(a.data, 'media', name));
  await state(async (name) => {
    const p = JSON.parse(JSON.stringify(window.__qveDebug.editor.get().project).replaceAll('landscape.mp4', name));
    await fetch('/api/projects/Late', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: { ...p, name: 'Late' } }) });
    window.__qveFile.open();
  }, name);
  await page.locator('.modal').getByText('Late', { exact: true }).first().dblclick();
  await page.waitForFunction(() => window.__qveDebug.editor.get().project.name === 'Late');
  const p = await state(() => { const { project } = window.__qveDebug.editor.get(); return { offline: project.offline?.length ?? 0, used: project.clips.filter((c) => c.media === 'late.mp4').length }; });
  assert.deepEqual(p, { offline: 0, used: 1 });
});

test('a picture that fails to load is never shown broken', async () => {
  await page.route('**/api/media/*/thumb*', (r) => r.fulfill({ status: 404, body: '' }));
  await reset(page);
  await state(() => window.__qveDebug.editor.set({ leftTab: 'text' }));
  await state(() => window.__qveDebug.editor.set({ leftTab: 'media' }));
  await page.waitForTimeout(400 * SLOW);
  const shown = () => state(() => [...document.querySelectorAll('.media-card img')].filter((i) => i.complete && !i.naturalWidth && getComputedStyle(i).visibility !== 'hidden').length);
  for (let i = 0; i < 20 && await shown(); i++) await page.waitForTimeout(100 * SLOW); // a busy computer hides it a moment later
  assert.equal(await shown(), 0);
  assert.equal(await page.locator('.media-card .kind-icon svg').count(), await page.locator('.media-card').count());
});
