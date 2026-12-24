// Opens every tab, menu and dialog in the real app, at the smallest window,
// a scaled Windows laptop and a big screen, and checks each by measuring (see `audit` in ui-states.mjs):
// nothing outside the window or cut off, every control named, text readable.

import assert from 'node:assert/strict';
import test from 'node:test';
import { launch, settled, SLOW } from './app.mjs';
import { asPlatform, audit, fakeCapture, fillProject, reset, states } from './ui-states.mjs';

const EMPTY_TABS = ['media', 'audio', 'text', 'stickers', 'effects', 'transitions', 'filters', 'captions', 'transcript', 'multicam', 'script', 'review'];

for (const [width, height] of [[1024, 680], [1280, 672], [1920, 1080]]) {
  test(`every screen at ${width}x${height}`, { timeout: 170_000 * SLOW }, async () => {
    const { page, errors, close } = await launch({ media: ['landscape.mp4', 'vertical.mp4', 'silent.mp4', 'photo.jpg', 'beeps.wav'] });
    page.setDefaultTimeout(5000 * SLOW);
    const found = new Map(); // problem -> the screens that have it
    const look = async (name) => { await page.waitForTimeout(180); for (const p of await audit(page)) found.set(p, [...(found.get(p) ?? []), name]); };
    try {
      await page.setViewportSize({ width, height });
      await asPlatform(page);
      await fakeCapture(page);
      await look('first home');
      await page.evaluate(() => window.__qveDebug.appState.app.set({ homeOpen: false }));
      for (const t of EMPTY_TABS) { await page.evaluate((leftTab) => window.__qveDebug.editor.set({ leftTab }), t); await look('empty ' + t); }

      const ids = await fillProject(page);
      await settled(page);
      for (const s of states(ids)) {
        await reset(page);
        await s.go(page).catch((e) => { throw new Error(`${s.name}: ${e.message}`); });
        await look(s.name);
      }
      assert.deepEqual([...found].map(([p, on]) => `${p}  (${on.slice(0, 3).join(', ')}${on.length > 3 ? ` and ${on.length - 3} more` : ''})`), []);
      assert.deepEqual(errors, []);
    } finally { await close(); }
  });
}

test('the timeline toolbar fits at every width, and what does not fit is in its menu', { timeout: 120_000 * SLOW }, async () => {
  const { page, close } = await launch({ media: ['landscape.mp4', 'vertical.mp4', 'silent.mp4', 'photo.jpg', 'beeps.wav'] });
  try {
    await asPlatform(page);
    const ids = await fillProject(page);
    const names = () => page.evaluate(() => [...document.querySelectorAll('.tlx-bar .tlx-tool, .tlx-bar .menu button')].map((b) => (b.getAttribute('aria-label') ?? b.querySelector('span').textContent).split(/[:(]/)[0].trim()));
    let all;
    for (const width of [1920, 1600, 1500, 1440, 1400, 1366, 1320, 1280, 1240, 1200, 1150, 1100, 1060, 1024]) {
      await page.setViewportSize({ width, height: 700 });
      for (const selection of [[], [ids.video], [ids.audio], [ids.video, ids.video2, ids.text]]) {
        await page.evaluate((selection) => window.__qveDebug.editor.set({ selection, selectedTransition: null }), selection);
        await page.waitForTimeout(60);
        const at = `${width}px with ${selection.length} selected`;
        assert.deepEqual((await audit(page)).filter((p) => /bar|on top|page scrolls/.test(p)), [], at);
        for (const n of ['Split at the playhead', 'Snapping', 'Zoom in', 'Zoom out', 'Zoom to fit']) assert.ok(await page.locator(`.tlx-bar .tlx-tool[aria-label="${n}"]`).isVisible(), `${n} at ${at}`);
        assert.ok(await page.locator('.tlx-bar .tlx-tool[aria-label^="Delete"]').first().isVisible(), at);
        assert.ok(await page.locator('.topbar [title^="Undo"]').isVisible(), at);
      }
      await page.evaluate((id) => window.__qveDebug.editor.set({ selection: [id] }), ids.video);
      const more = page.locator('.tlx-bar [aria-label="More tools"]');
      if (await more.count()) await more.click();
      const here = (await names()).filter((n) => n !== 'More tools').sort();
      all ??= here;
      assert.deepEqual(here, all, `nothing is lost at ${width}px`);
      await page.keyboard.press('Escape');
    }
    // Picked in the menu, a tool does what its button does.
    await page.evaluate((id) => window.__qveDebug.editor.set({ selection: [id] }), ids.video);
    await page.locator('.tlx-bar [aria-label="More tools"]').click();
    const clips = () => page.evaluate(() => window.__qveDebug.editor.get().project.clips.length);
    await page.locator('.tlx-bar .menu button', { hasText: 'Make compound clip' }).click();
    assert.equal(await page.locator('.tlx-bar .menu').count(), 0);
    assert.ok(await page.evaluate(() => Object.keys(window.__qveDebug.editor.get().project.compounds ?? {}).length === 1), `${await clips()} clips`);
  } finally { await close(); }
});
