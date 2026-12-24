// The timeline with a real mouse and keyboard, in the real app.

import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, settled, SLOW } from './app.mjs';

const HEAD = 176, RULER = 26, PPS = 60;
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

test('timeline: mouse and keyboard', async (suite) => {
  const a = await launch({ media: ['landscape.mp4', 'photo.jpg', 'beeps.wav'] });
  const { page } = a;
  const { mouse, keyboard } = page;
  try {
    await page.evaluate(() => window.__qveDebug.appState.app.set({ homeOpen: false, tourOpen: false }));

    /** Two frames of the page later: everything asked for so far is on screen. */
    const drawn = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    /** A known edit: text, overlay, main and audio tracks at 60 px a second. `spec`: [id, kind, track, start, length, more]. */
    const reset = async (spec, state = {}) => {
      await page.evaluate(({ spec, state, PPS }) => {
        const q = window.__qveDebug, P = q.project;
        const media = { video: 'landscape.mp4', image: 'photo.jpg', audio: 'beeps.wav' };
        const tracks = [['text', 'T'], ['media', 'O'], ['media', 'M'], ['audio', 'A']].map(([type, id]) => ({ id, type, name: id, hidden: false, muted: false, volume: 0, pan: 0, solo: false }));
        const clips = spec.map(([id, kind, track, start, dur, more = {}]) => {
          const c = P.newClip(kind, track, start, dur, { id, media: media[kind], ...(kind === 'text' ? { text: { ...P.DEFAULT_TEXT, content: id } } : {}), ...more });
          return kind === 'video' || kind === 'audio' ? { ...c, in: more.in ?? 1, out: (more.in ?? 1) + dur } : c;
        });
        q.editor.set({
          project: { ...P.EMPTY_PROJECT, media: Object.values(media), canvas: { ...P.DEFAULT_CANVAS, auto: false }, tracks, clips }, past: [], future: [],
          selection: [], selectedTransition: null, time: 0, pps: PPS, ripple: false, linkage: true, snapping: false, playing: false, timelineHeight: 330, ...state,
        });
        document.querySelector('.tl-scroll').scrollTo(0, 0);
        document.activeElement?.blur();
      }, { spec, state, PPS });
      await page.waitForTimeout(80);
      await drawn();
    };
    const get = () => page.evaluate(() => {
      const s = window.__qveDebug.editor.get(), P = window.__qveDebug.project;
      const by = Object.fromEntries(s.project.clips.map((c) => [c.id, { track: c.track, start: +c.start.toFixed(4), end: +P.clipEnd(c).toFixed(4), in: +c.in.toFixed(4), sel: s.selection.includes(c.id) }]));
      return { ...by, _: { n: s.project.clips.length, tracks: s.project.tracks.map((t) => t.id), past: s.past.length, future: s.future.length, sel: s.selection, time: s.time, pps: s.pps, markers: s.project.markers.map((m) => m.t) } };
    });
    await reset([]); // sets the timeline's height
    let box;
    for (let same = 0, was = ''; same < 5; ) { // a slow computer is still laying things out
      await page.waitForTimeout(60);
      box = await page.locator('.tl-scroll').boundingBox();
      same = JSON.stringify(box) === was ? same + 1 : 0;
      was = JSON.stringify(box);
    }
    const scroll = () => page.evaluate(() => document.querySelector('.tl-scroll').scrollLeft);
    const ROWS = { T: 34, O: 58, M: 58, A: 46, new: 40 };
    /** Screen position of time t on a track. */
    const at = async (t, track) => {
      let y = box.y + RULER;
      for (const [id, h] of Object.entries(ROWS)) { if (id === track) { y += h / 2; break; } y += h; }
      if (track === 'ruler') y = box.y + 18;
      return [box.x + HEAD + t * PPS - (await scroll()), y - await page.evaluate(() => document.querySelector('.tl-scroll').scrollTop)];
    };
    const press = async (p) => { await mouse.move(...p); await mouse.down(); };
    const to = async (p, steps = 8) => { await mouse.move(...p, { steps }); await page.waitForTimeout(40); await drawn(); };
    const release = async () => { await mouse.up(); await page.waitForTimeout(50); await drawn(); };
    const dragTo = async (p, q, steps) => { await press(p); await to(q, steps); await release(); };
    const step = (name, fn) => suite.test(name, fn);
    const EDIT = [['v1', 'video', 'M', 0, 3], ['v2', 'video', 'M', 3, 3], ['v3', 'video', 'M', 8, 2], ['p', 'image', 'O', 1, 2], ['x', 'text', 'T', 1, 2], ['s', 'audio', 'A', 0, 5]];

    await step('click selects, click on nothing seeks and deselects', async () => {
      await reset(EDIT);
      await mouse.click(...await at(1.5, 'M'));
      assert.deepEqual((await get())._.sel, ['v1']);
      await mouse.click(...await at(4, 'T'));
      const s = await get();
      assert.deepEqual([s._.sel, s._.time, s._.past], [[], 4, 0]);
      await keyboard.down('Shift');
      await mouse.click(...await at(1.5, 'M'));
      await mouse.click(...await at(4, 'M'));
      await keyboard.up('Shift');
      assert.deepEqual((await get())._.sel, ['v1', 'v2']);
      await mouse.click(...await at(4, 'M')); // one of several: just that one
      assert.deepEqual((await get())._.sel, ['v2']);
    });

    await step('drag along a track and to another track', async () => {
      await reset(EDIT);
      await dragTo(await at(9, 'M'), await at(11.5, 'M'));
      assert.deepEqual([(await get()).v3.start, (await get())._.past], [10.5, 1]);
      await dragTo(await at(11, 'M'), await at(7, 'O'));
      const s = await get();
      assert.deepEqual([s.v3.track, s.v3.start, s._.past], ['O', 6.5, 2]);
      await dragTo(await at(7, 'O'), await at(7, 'A')); // a video can't go on an audio track: it stays on its own
      assert.equal((await get()).v3.track, 'O');
      await dragTo(await at(7, 'O'), await at(7, 'new'));
      const n = await get();
      assert.equal(n._.tracks.length, 5);
      assert.ok(!['O', 'M'].includes(n.v3.track));
    });

    await step('a drop on another clip lands next to it', async () => {
      await reset(EDIT);
      await dragTo(await at(9, 'M'), await at(5.8, 'M'));
      const s = await get();
      assert.equal(s.v3.start, 6);
      assert.equal(s.v2.start, 3);
    });

    await step('Escape cancels a drag and a trim, and redo survives', async () => {
      await reset(EDIT);
      await dragTo(await at(9, 'M'), await at(10, 'M'));
      await keyboard.press(`${MOD}+z`);
      const before = await get();
      assert.deepEqual([before.v3.start, before._.future], [8, 1]);
      await press(await at(9, 'M'));
      await to(await at(14, 'O'));
      assert.equal((await get()).v3.track, 'O', 'moves live');
      await keyboard.press('Escape');
      assert.deepEqual(await get(), { ...before, _: { ...before._, sel: ['v3'] }, v3: { ...before.v3, sel: true } });
      await to(await at(15, 'O'));
      await release();
      assert.equal((await get()).v3.start, 8, 'nothing follows the pointer any more');
      const [x, y] = await at(10, 'M');
      await press([x - 3, y]);
      await to([x - 60, y]);
      await keyboard.press('Escape');
      await release();
      assert.deepEqual([(await get()).v3.end, (await get())._.future], [10, 1]);
    });

    await step('trim handles, on whole frames, up to the neighbour and the media', async () => {
      await reset(EDIT);
      const [x, y] = await at(10, 'M');
      await dragTo([x - 3, y], [x + 34, y]);
      let s = await get();
      assert.ok(Math.abs(s.v3.end * 30 - Math.round(s.v3.end * 30)) < 0.01 && s.v3.end > 10.5, `ends at ${s.v3.end}`);
      const [lx, ly] = await at(8, 'M');
      await dragTo([lx + 3, ly], [lx - 300, ly]);
      s = await get();
      assert.deepEqual([s.v3.start, s.v3.in], [7, 0]); // one second of media before it
      const [rx, ry] = await at(6, 'M');
      await dragTo([rx - 3, ry], [rx + 200, ry]);
      assert.equal((await get()).v2.end, 7);
      assert.equal((await get())._.past, 3);
    });

    await step('snapping, and moving freely with ⌘ held', async () => {
      await reset(EDIT, { snapping: true });
      const p = await at(9, 'M');
      await press(p);
      await to([p[0] - 2 * PPS + 5, p[1]]);
      assert.equal((await get()).v3.start, 6);
      assert.equal(await page.locator('.tl-snap').count(), 1);
      await keyboard.down(MOD);
      await to([p[0] - 2 * PPS + 6, p[1]]);
      assert.ok((await get()).v3.start > 6.05, 'free with the key held');
      await keyboard.up(MOD);
      await release();
      assert.equal(await page.locator('.tl-snap').count(), 0);
    });

    await step('box select, with the edge scrolling the view', async () => {
      await reset([...EDIT, ['far', 'video', 'M', 40, 3]]);
      await press(await at(7, 'O'));
      await to(await at(8.5, 'M'));
      assert.deepEqual((await get())._.sel, ['v3']);
      await to([box.x + box.width - 4, (await at(0, 'M'))[1]]);
      await page.waitForFunction(() => window.__qveDebug.editor.get().selection.includes('far'), null, { timeout: 8000 * SLOW });
      assert.ok(await scroll() > 200);
      await release();
      assert.equal(await page.locator('.tlx-marquee').count(), 0);
      assert.deepEqual((await get())._.sel.sort(), ['far', 'v3']);
    });

    await step('a clip held at the edge keeps going, and stays under the pointer', async () => {
      await reset(EDIT);
      await press(await at(9, 'M'));
      await to([box.x + box.width - 6, (await at(0, 'M'))[1]]);
      await page.waitForFunction(() => document.querySelector('.tl-scroll').scrollLeft > 600, null, { timeout: 8000 * SLOW });
      const s = await get();
      const under = (box.width - 6 - HEAD + await scroll()) / PPS;
      assert.ok(Math.abs(s.v3.start + 1 - under) < 1.5, `clip at ${s.v3.start}, pointer at ${under}`);
      await keyboard.press('Escape');
      await release();
      assert.equal((await get()).v3.start, 8);
    });

    await step('letting go outside the window ends the drag', async () => {
      await reset(EDIT);
      const p = await at(9, 'M');
      await press(p);
      await to([p[0] + 60, p[1]]);
      // The release went elsewhere: the next thing we hear is a move with no button held.
      await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, buttons: 0, clientX: 400, clientY: 700 })));
      await page.waitForTimeout(40);
      await to([p[0] + 200, p[1]]);
      assert.deepEqual([(await get()).v3.start, (await get())._.past], [9, 1]);
      await release();
      assert.equal((await get()).v3.start, 9);
    });

    await step('shortcuts wait while dragging', async () => {
      await reset(EDIT);
      await press(await at(9, 'M'));
      await to(await at(10, 'M'));
      await keyboard.press('Delete');
      await keyboard.press(`${MOD}+z`);
      await release();
      assert.deepEqual([(await get()).v3?.start, (await get())._.past], [9, 1]);
      await keyboard.press(`${MOD}+z`);
      assert.equal((await get()).v3.start, 8);
    });

    await step('keyboard editing', async () => {
      await reset(EDIT);
      await mouse.click(...await at(4, 'M'));
      for (let i = 0; i < 3; i++) await keyboard.press('ArrowRight');
      await keyboard.press('Shift+ArrowRight');
      await keyboard.press('ArrowDown'); // next cut
      let s = await get();
      const cut = s._.time;
      assert.ok([1, 3, 5, 6, 8, 10].includes(cut), `at a cut: ${cut}`);
      await page.evaluate(() => window.__qveDebug.actions.seek(4));
      await keyboard.press('s');
      s = await get();
      assert.deepEqual([s._.n, s.v2.end], [7, 4]);
      await keyboard.press('Backspace');
      assert.equal((await get())._.n, 6);
      await keyboard.press(`${MOD}+z`);
      await keyboard.press(`${MOD}+z`);
      assert.deepEqual([(await get())._.n, (await get()).v2.end], [6, 6]);
      await keyboard.press(`${MOD}+a`);
      assert.equal((await get())._.sel.length, 6);
      await keyboard.press('Escape');
      assert.equal((await get())._.sel.length, 0);
    });

    await step('shortcuts stay out of text fields', async () => {
      await reset(EDIT);
      await mouse.click(...await at(4, 'M'));
      await page.locator('.tl-name').first().click();
      await keyboard.type('s w');
      await keyboard.press('Backspace');
      const s = await get();
      assert.equal(s._.n, 6);
      assert.equal(await page.evaluate(() => window.__qveDebug.editor.get().project.tracks[0].name.includes('s ')), true);
      await keyboard.press('Enter');
      await keyboard.press('Backspace');
      assert.equal((await get())._.n, 5, 'and work again after it');
    });

    await step('the volume line: up and down changes the level, sideways moves the clip', async () => {
      await reset(EDIT);
      await mouse.click(...await at(4, 'M'));
      const volume = () => page.evaluate(() => window.__qveDebug.editor.get().project.clips.find((c) => c.id === 'v2').volume);
      const p = await at(4, 'M');
      await dragTo(p, [p[0] + 2, p[1] + 14]);
      assert.ok(await volume() < 80, `volume ${await volume()}`);
      await keyboard.press(`${MOD}+z`);
      assert.equal(await volume(), 100);
      await dragTo(await at(4.5, 'M'), await at(5, 'M'));
      assert.deepEqual([(await get()).v2.start, await volume()], [3.5, 100]);
    });

    await step('right-click opens the menu for the clip under the pointer', async () => {
      await reset(EDIT);
      await mouse.click(...await at(4, 'M'), { button: 'right' });
      assert.deepEqual((await get())._.sel, ['v2']);
      assert.equal(await page.locator('.tlx-menu').count(), 1);
      const r = await page.locator('.tlx-menu').boundingBox();
      const win = await page.evaluate(() => [innerWidth, innerHeight]);
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= win[0] && r.y + r.height <= win[1], 'inside the window');
      await keyboard.press('Escape');
      await page.waitForTimeout(60);
      assert.equal(await page.locator('.tlx-menu').count(), 0);
    });

    await step('one-frame clips can be picked, moved and removed', async () => {
      await reset([['v1', 'video', 'M', 0, 1 / 30], ['v2', 'video', 'M', 2, 0.2]]);
      const y = (await at(0, 'M'))[1];
      await mouse.click((await at(0, 'M'))[0] + 1, y);
      assert.deepEqual((await get())._.sel, ['v1']);
      await dragTo([(await at(0, 'M'))[0] + 1, y], [(await at(1, 'M'))[0] + 1, y]);
      assert.equal((await get()).v1.start, 1);
      await dragTo(await at(2.1, 'M'), await at(3.1, 'M')); // 12 px wide: the middle still moves it
      assert.deepEqual([(await get()).v2.start, (await get()).v2.end], [3, 3.2]);
    });

    await step('markers drag to whole frames and undo', async () => {
      await reset(EDIT);
      await page.evaluate(() => window.__qveDebug.timeline.addMarker(5));
      const m = await page.locator('.tlx-marker').boundingBox();
      await dragTo([m.x + m.width / 2, m.y + 5], [m.x + m.width / 2 + 100, m.y + 5]);
      const [t] = (await get())._.markers;
      assert.ok(t > 6 && Math.abs(t * 30 - Math.round(t * 30)) < 1e-6, `marker at ${t}`);
      await keyboard.press(`${MOD}+z`);
      assert.deepEqual((await get())._.markers, [5]);
    });

    await step('zoom stays under the pointer', async () => {
      await reset([['v1', 'video', 'M', 0, 3], ['p', 'image', 'O', 0, 400]]);
      await page.evaluate(() => { document.querySelector('.tl-scroll').scrollLeft = 3000; });
      await page.waitForTimeout(60);
      const x = box.x + 700;
      const time = async () => page.evaluate((x) => (x - document.querySelector('.tl-ruler').getBoundingClientRect().left) / window.__qveDebug.editor.get().pps, x);
      const t0 = await time();
      await mouse.move(x, box.y + 80);
      await keyboard.down(MOD);
      for (const dy of [-40, -40, -40, 60, 60, -100, -100]) { await mouse.wheel(0, dy); await page.waitForTimeout(30); assert.ok(Math.abs(await time() - t0) < 0.03, `${await time()} was ${t0}`); }
      await keyboard.up(MOD);
      assert.notEqual((await get())._.pps, PPS);
    });

    await step('an empty timeline takes clicks, zoom and keys', async () => {
      await page.evaluate(() => window.__qveDebug.editor.set({ project: { ...window.__qveDebug.project.EMPTY_PROJECT, media: [] }, past: [], future: [], selection: [], pps: null, time: 0 }));
      await mouse.click(box.x + 500, box.y + 60);
      await mouse.move(box.x + 300, box.y + 60);
      await keyboard.down(MOD); await mouse.wheel(0, -50); await keyboard.up(MOD);
      for (const k of ['s', 'Delete', 'q', 'w', 'ArrowRight', 'End', 'Home', `${MOD}+a`, `${MOD}+d`, 'ArrowDown', '0', `${MOD}+z`]) await keyboard.press(k);
      const s = await get();
      assert.deepEqual([s._.n, s._.past, s._.time], [0, 0, 0]);
    });

    await step('a two-hour edit scrolls, zooms and plays at its end', async () => {
      await reset([['p', 'image', 'O', 0, 7200], ['v', 'video', 'M', 7190, 8], ['s', 'audio', 'A', 7100, 5]], { pps: 600 });
      await page.evaluate(() => window.__qveDebug.actions.seek(7195));
      await page.waitForTimeout(300);
      const s = await page.evaluate(() => {
        const r = (e) => e.getBoundingClientRect(), v = document.querySelector('[data-clip=v]');
        return { clip: !!v, tiles: v?.querySelectorAll('.tl-strip i').length, head: r(document.querySelector('.tl-playhead')).left, at: v && r(v).left + 5 * 600, nodes: document.querySelectorAll('.tl-grid *').length };
      });
      assert.ok(s.clip, 'the view followed the playhead');
      assert.ok(s.tiles > 5 && s.tiles < 60, `${s.tiles} tiles`);
      assert.ok(Math.abs(s.head - s.at) < 1.5, `playhead ${s.head}, frame ${s.at}`);
      assert.ok(s.nodes < 900, `${s.nodes} elements`);
      await page.evaluate(() => window.__qveDebug.engine.play());
      await page.waitForTimeout(500);
      await page.evaluate(() => window.__qveDebug.engine.pause());
      assert.ok((await get())._.time > 7195);
    });

    await settled(page);
    const left = a.errors.filter((e) => !/photo\.jpg\/thumb|status of 500/.test(e)); // the thumbnail is the server's
    assert.deepEqual(left, []);
  } finally { await a.close(); }
});
