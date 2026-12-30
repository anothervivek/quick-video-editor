// Long edits keep few media elements, a paused editor rests, and a graphics reset heals.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { launch, build, settled, SLOW } from './app.mjs';

let a, page;
before(async () => {
  a = await launch({ media: ['landscape.mp4', 'vertical.mp4', 'photo.jpg'] });
  page = a.page;
  await build(page, ['landscape.mp4']);
  await settled(page, 1500);
  // Average brightness of the player's picture.
  await page.evaluate(() => {
    window.__light = () => {
      const c = document.createElement('canvas'); c.width = 32; c.height = 18;
      const x = c.getContext('2d'); x.drawImage(document.querySelector('.viewer canvas, .stage canvas, canvas'), 0, 0, 32, 18);
      const d = x.getImageData(0, 0, 32, 18).data; let s = 0;
      for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2];
      return s / (d.length / 4) / 3;
    };
    const R = __qveDebug.renderer.Renderer.prototype, draw = R.draw;
    window.__draws = 0;
    R.draw = function (...x) { window.__draws++; return draw.apply(this, x); };
  });
});
after(() => a?.close());

test('a paused editor draws nothing, and wakes up for a change', async () => {
  await page.evaluate(() => { __qveDebug.actions.seek(2); });
  await page.waitForTimeout(1200);
  const idle = await page.evaluate(async () => { window.__draws = 0; await new Promise((r) => setTimeout(r, 1000)); return window.__draws; });
  assert.equal(idle, 0);
  const after = await page.evaluate(async () => {
    const id = __qveDebug.editor.get().project.clips[0].id;
    __qveDebug.actions.updateClip(id, { scale: 90 });
    await new Promise((r) => setTimeout(r, 200));
    return window.__draws;
  });
  assert.ok(after > 0);
});

test('200 cuts: few players, a picture at every stop, going back works', async () => {
  const r = await page.evaluate(async () => {
    const q = __qveDebug, P = q.project, tr = q.editor.get().project.tracks.find((t) => t.type === 'media');
    const names = ['landscape.mp4', 'vertical.mp4'];
    const clips = Array.from({ length: 200 }, (_, i) => P.newClip('video', tr.id, i, 1, { media: names[i % 2], in: i % 5, out: (i % 5) + 1 }));
    q.setProject((p) => ({ ...p, clips }));
    let most = 0, dark = 0;
    const stop = async (i) => {
      q.actions.seek(i + 0.5);
      for (let k = 0; k < 60; k++) {
        await new Promise((x) => setTimeout(x, 25));
        const el = q.engine.elementFor(clips[i].id);
        if (el?.readyState >= 2 && !el.seeking) break;
      }
      await new Promise((x) => requestAnimationFrame(() => requestAnimationFrame(x)));
      if (__light() < 20) dark++;
      most = Math.max(most, document.querySelectorAll('.media-host video').length);
    };
    for (let i = 0; i < 200; i += 5) await stop(i);
    for (let i = 195; i > 150; i -= 5) await stop(i);
    return { most, dark };
  });
  assert.ok(r.most <= 8, `${r.most} players`);
  assert.equal(r.dark, 0);
});

test('playing across cuts keeps a picture up and the next clip ready', async () => {
  const r = await page.evaluate(async () => {
    const q = __qveDebug;
    q.actions.seek(10.2);
    await new Promise((x) => setTimeout(x, 800));
    q.engine.play();
    let dark = 0, most = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < 4000) {
      await new Promise((x) => setTimeout(x, 30));
      if (__light() < 20) dark++;
      most = Math.max(most, document.querySelectorAll('.media-host video').length);
    }
    q.engine.pause();
    return { dark, most, t: q.editor.get().time };
  });
  assert.ok(r.dark <= (SLOW > 1 ? 3 : 0), `${r.dark} dark`);
  assert.ok(r.most <= 11, `${r.most} players`);
  assert.ok(Math.abs(r.t - 14.2) < 0.4, `at ${r.t}`);
});

test('the picture comes back after the graphics context is lost', async () => {
  const r = await page.evaluate(async () => {
    const wait = (ms) => new Promise((x) => setTimeout(x, ms));
    const cv = document.querySelector('.viewer canvas, .stage canvas, canvas'), was = __light();
    const ext = cv.getContext('webgl2').getExtension('WEBGL_lose_context');
    ext.loseContext(); await wait(300);
    __qveDebug.actions.seek(20.5); await wait(300); // editing goes on meanwhile
    ext.restoreContext(); await wait(1200);
    return { was, now: __light(), lost: cv.getContext('webgl2').isContextLost() };
  });
  assert.equal(r.lost, false);
  assert.ok(r.now > 20, `brightness ${r.now}, was ${r.was}`);
});

test('a player used again starts clean: its own picture, speed and sound', async () => {
  const r = await page.evaluate(async (slow) => {
    const q = __qveDebug, P = q.project, wait = (ms) => new Promise((x) => setTimeout(x, ms));
    const show = async (media, patch) => {
      const tr = q.editor.get().project.tracks.find((t) => t.type === 'media');
      const c = P.newClip('video', tr.id, 0, 3, { media, in: 0, out: 3, ...patch });
      q.setProject((p) => ({ ...p, clips: [c] }));
      q.actions.seek(0.5);
      await wait(700);
      q.engine.play();
      let loud = 0;
      const seen = [];
      for (let i = 0; i < 16 * slow && q.editor.get().time < 2.5; i++) {
        await wait(50); loud = Math.max(loud, ...(q.engine.meterLevels('master') ?? [0]));
        if (i % 4 === 3) { const e = q.engine.elementFor(c.id); seen.push([q.editor.get().time.toFixed(2), e?.currentTime.toFixed(2), 'ready ' + e?.readyState, 'light ' + Math.round(__light()), __draws].join(' ')); }
      }
      const el = q.engine.elementFor(c.id), t = q.editor.get().time;
      const out = { el, src: el.currentSrc, w: el.videoWidth, rate: el.playbackRate, off: Math.abs(el.currentTime - t * (patch.speed ?? 1)), loud, seen };
      q.engine.pause();
      // Paused, it must land on the playhead however slow the computer is.
      // A jump that was under way ends first, then comes the one to the exact place.
      const away = () => Math.abs(el.currentTime - q.editor.get().time * (patch.speed ?? 1));
      for (let i = 0; i < 100 * slow && (i < 4 || el.seeking || away() >= 0.15); i++) await wait(50);
      out.still = away();
      return out;
    };
    // Into nothing: with speakers whose clock stands still (asleep, or the system's sound hangs) every element waits for it.
    q.engine.play(); q.engine.pause();
    await q.engine.audioOut()?.ctx.setSinkId({ type: 'none' });
    const none = async () => { q.setProject((p) => ({ ...p, clips: [] })); await wait(200); };
    await none();
    const x = await show('landscape.mp4', { speed: 2, out: 6, volume: 0 });
    await none();
    const y = await show('vertical.mp4', {});
    await none();
    const z = await show('landscape.mp4', {});
    const all = [x, y, z].map(({ el, src, ...o }) => ({ ...o, src: src.slice(-60) }));
    return { all, same: x.el === y.el && y.el === z.el, light: __light() };
  }, SLOW > 1 ? 2 : 1);
  const [x, y, z] = r.all, note = JSON.stringify(r);
  assert.ok(r.same, 'one element for all three ' + note);
  assert.deepEqual([x.w, y.w, z.w], [1920, 1080, 1920], note);
  assert.deepEqual([x.rate, y.rate, z.rate], [2, 1, 1], note);
  assert.ok([x, y, z].every((v) => v.still < 0.15), note);
  // In step while playing too, except where every frame is decoded and drawn without a graphics card.
  if (SLOW === 1) assert.ok(x.off < 0.3 && y.off < 0.15 && z.off < 0.15, note);
  assert.ok(x.loud < 0.01 && y.loud > 0.03 && z.loud > 0.03, note);
  assert.ok(r.light > 20, note);
});

test('the last frame stays up at the end of the edit', async () => {
  const r = await page.evaluate(async () => {
    const q = __qveDebug, wait = (ms) => new Promise((x) => setTimeout(x, ms));
    q.actions.seek(2); q.engine.play();
    for (let i = 0; i < 100 && q.editor.get().playing; i++) await wait(50);
    await wait(800);
    const played = __light();
    q.actions.seek(0); await wait(600); q.actions.seek(99); await wait(800);
    return { played, sought: __light(), time: q.editor.get().time, playing: q.editor.get().playing };
  });
  const note = JSON.stringify(r);
  assert.ok(!r.playing && r.time === 3 && r.played > 20 && r.sought > 20, note);
});

test('without a sound device the videos and the meters go on', async () => {
  const r = await page.evaluate(async () => {
    const q = __qveDebug, wait = (ms) => new Promise((x) => setTimeout(x, ms));
    const time = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'currentTime');
    const list = navigator.mediaDevices.enumerateDevices, sinks = [], set = AudioContext.prototype.setSinkId;
    const really = (await list.call(navigator.mediaDevices)).filter((d) => d.kind === 'audiooutput').length;
    let ctx;
    if (!really) { // nothing to pretend: this computer has no sound device
      q.actions.seek(0); q.engine.play();
      let loud = 0;
      for (let i = 0; i < 40; i++) { await wait(50); loud = Math.max(loud, ...(q.engine.meterLevels('master') ?? [0])); }
      const id = q.editor.get().project.clips[0].id, el = q.engine.elementFor(id), off = Math.abs(el.currentTime - q.editor.get().time);
      q.engine.pause();
      return { really, loud, off };
    }
    const was = q.engine.audioOut()?.ctx; // back on the device after the test above
    if (typeof was?.sinkId === 'object') { was.setSinkId(''); await wait(300); }
    AudioContext.prototype.setSinkId = function (s) { ctx = this; sinks.push(s?.type ?? s); return set.call(this, s); };
    Object.defineProperty(BaseAudioContext.prototype, 'currentTime', { configurable: true, get: () => 1 });
    navigator.mediaDevices.enumerateDevices = async () => [];
    q.actions.seek(0); q.engine.play();
    await wait(1200);
    Object.defineProperty(BaseAudioContext.prototype, 'currentTime', time);
    let loud = 0;
    for (let i = 0; i < 16; i++) { await wait(50); loud = Math.max(loud, ...(q.engine.meterLevels('master') ?? [0])); }
    q.engine.pause();
    const at = ctx?.currentTime; await wait(300);
    const runs = ctx?.currentTime > at;
    delete navigator.mediaDevices.enumerateDevices;
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    await wait(300);
    AudioContext.prototype.setSinkId = set;
    return { really, sinks, loud, runs, sink: ctx?.sinkId };
  });
  const note = JSON.stringify(r);
  console.log('sound outputs here:', note);
  if (!r.really) return assert.ok(r.loud > 0.03 && r.off < 0.5, note);
  assert.deepEqual(r.sinks.slice(-2), ['none', ''], note);
  assert.ok(r.loud > 0.03 && r.runs, note);
});

test('speakers that do not respond: the sound goes nowhere instead of holding the videos up', async (t) => {
  const r = await page.evaluate(async () => {
    const q = __qveDebug, wait = (ms) => new Promise((x) => setTimeout(x, ms));
    const { ctx } = q.engine.audioOut();
    if (!(await navigator.mediaDevices.enumerateDevices()).some((d) => d.kind === 'audiooutput')) return null;
    if (typeof ctx.sinkId === 'object') { ctx.setSinkId(''); await wait(300); } // may hang where the speakers really don't respond
    const real = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'currentTime').get;
    Object.defineProperty(ctx, 'currentTime', { configurable: true, get() { return typeof this.sinkId === 'object' ? real.call(this) : 0.006; } });
    q.actions.seek(0); await wait(300);
    q.engine.play();
    const before = typeof ctx.sinkId;
    for (let i = 0; i < 100 && typeof ctx.sinkId !== 'object'; i++) { await wait(100); if (q.editor.get().time > 2) q.actions.seek(0); }
    q.engine.pause();
    const after = typeof ctx.sinkId;
    delete ctx.currentTime;
    return { before, after };
  });
  if (!r) return t.skip('this computer has no sound device to stand still');
  assert.deepEqual(r, { before: 'string', after: 'object' });
});

test('no errors along the way', () => {
  assert.deepEqual(a.errors.filter((e) => !/photo\.jpg\/thumb|status of 500|CONTEXT_LOST|context lost/i.test(e)), []);
});
