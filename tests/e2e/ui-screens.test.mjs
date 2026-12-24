// Opens every tab, menu and dialog in the real app, at the smallest window,
// a scaled Windows laptop and a big screen, and checks each by measuring (see `audit` in ui-states.mjs):
// nothing outside the window or cut off, every control named, text readable.

import assert from 'node:assert/strict';
import test from 'node:test';
import { launch, settled } from './app.mjs';
import { audit, fakeCapture, fillProject, reset, states } from './ui-states.mjs';

const EMPTY_TABS = ['media', 'audio', 'text', 'stickers', 'effects', 'transitions', 'filters', 'captions', 'transcript', 'multicam', 'script', 'review'];

for (const [width, height] of [[1024, 680], [1280, 672], [1920, 1080]]) {
  test(`every screen at ${width}x${height}`, { timeout: 170_000 }, async () => {
    const { page, errors, close } = await launch({ media: ['landscape.mp4', 'vertical.mp4', 'silent.mp4', 'photo.jpg', 'beeps.wav'] });
    page.setDefaultTimeout(5000);
    const found = new Map(); // problem -> the screens that have it
    const look = async (name) => { await page.waitForTimeout(180); for (const p of await audit(page)) found.set(p, [...(found.get(p) ?? []), name]); };
    try {
      await page.setViewportSize({ width, height });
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
