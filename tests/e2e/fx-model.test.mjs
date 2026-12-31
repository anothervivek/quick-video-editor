// 3D clips in the real app: a .glb comes in, makes a clip, turns, breaks apart
// and changes material; clear around the model; preview, stills and export agree.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FFMPEG } from '../../server/bin.js';
import { ROOT, settled } from './app.mjs';
import { start } from './features-app.mjs';
import { cubeGlb } from '../unit/fx-model-glb.mjs';

const W = 320, H = 180;
let a, id;
before(async () => {
  a = await start({ seed: (d) => fs.copyFileSync(path.join(ROOT, 'web/public/samples/lake.jpg'), path.join(d, 'media', 'lake.jpg')) });
  await a.page.evaluate(([W, H]) => {
    const q = window.__qveDebug; let r = null, lake = null;
    /** The edit at t as pixels, drawn like an export does. */
    window.shot = async (t) => {
      const cv = document.createElement('canvas'); r ??= new q.renderer.Renderer(cv);
      if (!lake) { lake = new Image(); lake.src = '/media/lake.jpg'; await lake.decode(); }
      const s = q.editor.get(), p = s.project;
      await q.model3d.prepareModels(p.clips);
      r.setOutput(p.canvas.w, p.canvas.h, W, H, p.canvas.background);
      r.draw(q.compose.composeFrame(t, { project: p, media: s.media, getLut: () => null }, r, { video: () => null, image: (n, rr) => { if (!rr.hasTexture('l')) rr.upload('l', lake, lake.naturalWidth, lake.naturalHeight); return 'l'; } }), false);
      const px = r.readPixels(), e = r.gl.getError();
      if (e) throw new Error('graphics error ' + e);
      return Array.from(px);
    };
  }, [W, H]);
});
after(() => a?.close());

const shot = (t = 1) => a.page.evaluate((t) => window.shot(t), t);
const at = (px, x, y) => px.slice((y * W + x) * 4, (y * W + x) * 4 + 3);
const mid = (px) => at(px, W / 2, H / 2);
/** Which colors are on (1) or off (0). */
const hue = (c) => c.map((v) => (v > 0.45 * Math.max(...c) ? 1 : 0)).join('');
const diff = (x, y) => { let n = 0; for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) > 12) n++; return (100 * n) / (W * H); };
const set = (model) => a.tool('set_clip_properties', { clip_ids: [id], properties: { model } });
const model = async () => (await a.project()).clips.find((c) => c.id === id).model;

test('a .glb comes in through the import button and makes a clip', async () => {
  const { page } = a;
  await page.locator('input[type=file][accept*=".glb"]').first().setInputFiles({ name: 'cube.glb', mimeType: '', buffer: cubeGlb() });
  await page.waitForFunction(() => window.__qveDebug.editor.get().media.some((m) => m.name === 'cube.glb'));
  const item = await page.evaluate(() => window.__qveDebug.editor.get().media.find((m) => m.name === 'cube.glb'));
  assert.equal(item.kind, 'model'); assert.equal(item.triangles, 12); assert.ok(!item.error);
  assert.equal((await a.project()).clips[0]?.kind, 'model', 'the first file of a project goes on the timeline');
  await a.reset();
  await a.tool('set_canvas', { width: 1280, height: 720, background: '#204060' });
  id = await a.add('cube.glb');
  const p = await a.project(), c = p.clips[0];
  assert.equal(c.kind, 'model'); assert.equal(c.out - c.in, 5);
  assert.equal(p.tracks.find((t) => t.id === c.track).type, 'media');
  assert.deepEqual([p.canvas.w, p.canvas.h], [1280, 720], 'a model has no size to give the canvas');
  // The card gets a picture the page drew, and the server keeps it.
  await page.waitForFunction(() => { const i = document.querySelector('.media-thumb.model img'); return i?.complete && i.naturalWidth === 320; });
  const r = await page.evaluate(async () => { const r = await fetch('/api/media/cube.glb/thumb'); return [r.status, r.headers.get('content-type')]; });
  assert.deepEqual(r, [200, 'image/jpeg']);
});

test('turning shows other sides; around the model nothing is drawn', async () => {
  let px = await shot();
  assert.equal(hue(mid(px)), '100', 'red in front');
  for (const [x, y] of [[3, 3], [W - 4, 3], [3, H - 4], [W - 4, H - 4]]) assert.deepEqual(at(px, x, y), [0x20, 0x40, 0x60]);
  await set({ yaw: 90 }); assert.equal(hue(mid(await shot())), '110', 'turned right: its left side, yellow');
  await set({ yaw: 0, pitch: 90 }); assert.equal(hue(mid(await shot())), '011', 'tipped forward: the top, cyan');
  // Over a photo: the photo is untouched next to the model.
  await set({ yaw: 30, pitch: 20 });
  const lake = await a.add('lake.jpg');
  await a.page.evaluate(([id, lake]) => {
    const q = window.__qveDebug;
    q.setProject((p) => { const m = p.clips.find((c) => c.id === id), t = p.tracks.find((x) => x.id === m.track), under = { ...t, id: 'under', name: 'Under' };
      return { ...p, tracks: [...p.tracks.flatMap((x) => (x === t ? [t, under] : [x]))], clips: p.clips.map((c) => (c.id === lake ? { ...c, track: 'under', start: 0, fit: 'cover' } : c)) }; });
  }, [id, lake]);
  px = await shot();
  await a.page.evaluate((id) => window.__qveDebug.setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, disabled: true } : c)) })), id);
  const bare = await shot();
  const d = diff(px, bare);
  assert.ok(d > 8 && d < 45, `the model covers ${d.toFixed(1)}%`);
  assert.deepEqual(at(px, 20, H / 2), at(bare, 20, H / 2));
  await a.page.evaluate(([id, lake]) => window.__qveDebug.setProject((p) => ({ ...p, clips: p.clips.filter((c) => c.id !== lake).map((c) => (c.id === id ? { ...c, disabled: false } : c)) })), [id, lake]);
});

test('breaking apart, seeds and materials', async () => {
  await set({ yaw: 30, pitch: 20, break: 0 });
  const whole = await shot();
  await set({ break: 0.0001 }); assert.ok(diff(whole, await shot()) < 1, 'no jump when it starts to break');
  await set({ break: 0.3 });
  const one = await shot();
  assert.ok(diff(whole, one) > 10, `${diff(whole, one)}`);
  await set({ seed: 2 }); const two = await shot();
  assert.ok(diff(one, two) > 5);
  await set({ seed: 1 }); assert.equal(diff(one, await shot()), 0, 'the same seed breaks the same way');
  await set({ break: 0 });
  assert.equal(diff(whole, await shot()), 0);
  const looks = [whole];
  for (const material of ['chrome', 'xray', 'clay', 'wire']) {
    await set({ material });
    const px = await shot();
    for (const o of looks) assert.ok(diff(px, o) > 5, material);
    assert.deepEqual(at(px, 3, 3), [0x20, 0x40, 0x60], material + ' is clear around the model');
    looks.push(px);
  }
  await set({ material: 'chrome', env: { media: 'lake.jpg' } });
  assert.ok(diff(looks[1], await shot()) > 10, 'chrome reflects the photo');
  // A clip as the reflection, one that shows nothing itself.
  const other = await a.add('lake.jpg');
  await a.page.evaluate((id) => window.__qveDebug.actions.updateClip(id, { disabled: true, start: 0, fit: 'cover' }), other);
  await set({ env: { clip: other } });
  const seen = await shot();
  assert.ok(diff(looks[1], seen) > 10, 'chrome reflects a clip');
  assert.deepEqual(at(seen, 3, 3), [0x20, 0x40, 0x60]);
  await a.tool('delete_clips', { clip_ids: [other] });
  await a.page.evaluate((id) => window.__qveDebug.actions.updateClip(id, { model: { ...window.__qveDebug.project.DEFAULT_MODEL, yaw: 30, pitch: 20 } }), id);
  await set({ light: 20 });
  assert.ok(mid(await shot())[0] < mid(whole)[0] - 40, 'less light');
  await set({ light: 100 });
});

test('bending a part, cracks, inner light, studio and a list of pieces', async () => {
  const reset = () => a.page.evaluate((id) => window.__qveDebug.actions.updateClip(id, { kf: {}, model: { ...window.__qveDebug.project.DEFAULT_MODEL, yaw: 30, pitch: 20 } }), id);
  const near = (x, y) => Math.max(...x.map((v, i) => Math.abs(v - y[i])));
  await reset();
  const whole = await shot();
  await set({ studio: 'soft', envTurn: 0, bend: 0, cracks: 0, inner: 0, key: 0, shiftX: 0 });
  assert.equal(diff(whole, await shot()), 0, 'the defaults change nothing');
  // The top half folds back; the bottom stays.
  await set({ part: { boxes: [{ y0: 0 }] }, bend: -60 });
  const bent = await shot();
  assert.ok(diff(whole, bent) > 4, `${diff(whole, bent)}`);
  const low = (px) => px.slice(Math.round(H * 0.68) * W * 4);
  // The folded half meets the other in the same plane: which of the two shows on that line is up to the graphics driver.
  assert.ok(diff(low(bent), low(whole)) < 0.05, `the bottom changed: ${diff(low(bent), low(whole))}%`);
  await set({ bend: 0 }); assert.ok(diff(whole, await shot()) < 1);
  await set({ part: {} }); assert.equal((await model()).part, undefined);
  // Cracks are lines of their color, more of them later.
  await set({ cracks: 0.1, crackColor: '#ff00ff' }); const some = diff(whole, await shot());
  await set({ cracks: 1 }); const all = diff(whole, await shot());
  assert.ok(some > 0.1 && all > 2 * some, `${some} ${all}`);
  await set({ cracks: 0, break: 0.15, inner: 0 }); const cold = await shot();
  await set({ inner: 1.5 }); assert.ok(diff(cold, await shot()) > 5, 'light between the pieces');
  await reset(); await set({ material: 'chrome' });
  const soft = await shot(); await set({ envTurn: 90 }); assert.ok(diff(soft, await shot()) > 10, 'reflections turn');
  await set({ envTurn: 0, studio: 'dark' }); assert.ok(diff(soft, await shot()) > 10);
  await set({ material: 'clay' }); const clay = await shot();
  await set({ key: 1, keyColor: '#00ff00', keyAt: { x: 1 } }); const lit = await shot();
  assert.ok(diff(clay, lit) > 3); assert.deepEqual((await model()).keyAt, { x: 1, y: 0, z: 0 });
  // Moving the picture inside the frame.
  await reset(); await set({ shiftX: 0.25 });
  assert.ok(near(mid(whole), at(await shot(), W * 0.75, H / 2)) < 3);
  // Two halves, one flies up.
  await reset(); await set({ yaw: 0, pitch: 0, break: 0.3, pieces: { seeds: [[-0.5, 0, 0], [0.5, 0, 0]], pieces: [{ seed: 1, rand: [0, 0.5, 0], dir: [0, 1, 0] }] } });
  const half = await shot();
  await a.page.evaluate((id) => { const q = window.__qveDebug, c = q.editor.get().project.clips.find((c) => c.id === id); if (c.model.pieces.seeds.length !== 2) throw new Error('no list'); }, id);
  assert.ok(diff(whole, half) > 5);
  await assert.rejects(set({ pieces: { seeds: [[1, 2]] } }));
  await assert.rejects(set({ light: 5000 }));
  await reset();
  // A field that isn't stored yet can be keyframed; changing it takes the keyframes away.
  await set({ part: { boxes: [{ y0: 0 }] } });
  await a.tool('set_keyframes', { clip_id: id, property: 'model.bend', keyframes: [{ time: 0, value: 0 }, { time: 2, value: 90 }] });
  await a.tool('set_keyframes', { clip_id: id, property: 'model.bendAt.y', keyframes: [{ time: 0, value: 0 }, { time: 2, value: 0.4 }] });
  assert.ok(diff(await shot(0.1), await shot(1.9)) > 4);
  await set({ bendAt: { y: 0.1 } });
  assert.deepEqual(Object.keys((await a.project()).clips.find((c) => c.id === id).kf).filter((k) => k.startsWith('model.')), ['model.bend']);
  await reset(); await set({ yaw: 0, pitch: 0 });
});

test('keyframes, motion blur, trim and undo', async () => {
  await a.tool('set_keyframes', { clip_id: id, property: 'model.yaw', keyframes: [{ time: 0, value: 0, ease: 'linear' }, { time: 2, value: 1440, ease: 'linear' }] });
  await set({ pitch: 0 });
  assert.equal(hue(mid(await shot(0.125))), '110', '90° after an eighth of a second');
  const sharp = await shot(0.55);
  await a.page.evaluate((id) => window.__qveDebug.actions.updateClip(id, { shutter: 1 }), id);
  const soft = await shot(0.55);
  assert.ok(diff(sharp, soft) > 3, `motion blur ${diff(sharp, soft)}`);
  assert.deepEqual(at(soft, 3, 3), [0x20, 0x40, 0x60]);
  // HDR projects draw into a half float texture, where highlights may pass white.
  await set({ material: 'chrome', light: 200 });
  const most = await a.page.evaluate(async () => {
    const q = window.__qveDebug, s = q.editor.get(), r = new q.renderer.Renderer(document.createElement('canvas')), c = s.project.clips[0], gl = r.gl;
    r.setOutput(1280, 720, 320, 180, '#000000'); r.setHdr(true);
    const key = q.model3d.drawModel(r, { ...c, kf: {} }, 1, { canvas: { ...s.project.canvas, hdr: true } }), t = r.textureOf(key), f = gl.createFramebuffer(), px = new Float32Array(t.w * t.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.FLOAT, px);
    const e = gl.getError(); r.dispose();
    return e ? -e : px.reduce((a, b) => Math.max(a, b), 0);
  });
  assert.ok(most > 1.2, `brightest ${most}`);
  await a.page.evaluate((id) => { const q = window.__qveDebug; q.actions.updateClip(id, { shutter: 0, kf: {}, model: { ...q.project.DEFAULT_MODEL } }); }, id);
  await set({ yaw: 10 }); await set({ yaw: 70, material: 'clay' });
  assert.deepEqual([(await model()).yaw, (await model()).material], [70, 'clay']);
  await a.tool('undo');
  assert.deepEqual([(await model()).yaw, (await model()).material], [10, 'original']);
  await a.tool('undo'); await a.tool('redo');
  assert.equal((await model()).yaw, 10);
});

test('the 3D tab and turning by dragging in the player', async () => {
  const { page } = a;
  await page.evaluate((id) => { const q = window.__qveDebug; q.actions.seek(1); q.actions.select([id]); }, id);
  await set({ yaw: 0, pitch: 0 });
  await page.getByRole('tab', { name: '3D', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Clay' }).click();
  assert.equal((await model()).material, 'clay');
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  assert.equal((await model()).studio, 'dark');
  const bend = page.locator('.section').filter({ hasText: 'Bend a part' });
  await bend.locator('button').first().click();
  await bend.getByRole('button', { name: 'Pick with a box' }).click();
  assert.deepEqual((await model()).part, { boxes: [{ y1: 0 }] });
  await bend.getByRole('button', { name: 'Up', exact: true }).click();
  assert.deepEqual((await model()).bendAxis, { x: 0, y: 1, z: 0 });
  await page.evaluate((id) => { const q = window.__qveDebug; q.actions.updateClip(id, { model: { ...q.project.DEFAULT_MODEL } }); }, id);
  await page.getByRole('button', { name: 'Original', exact: true }).click();
  const b = await page.locator('.viewer canvas').first().boundingBox(), cx = b.x + b.width / 2, cy = b.y + b.height / 2;
  const past = await page.evaluate(() => window.__qveDebug.editor.get().past.length);
  await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + b.height / 4, cy, { steps: 5 }); await page.mouse.move(cx + b.height / 2, cy, { steps: 5 }); await page.mouse.up();
  const m = await model();
  assert.ok(Math.abs(m.yaw - 90) < 4 && Math.abs(m.pitch) < 2, `turned ${m.yaw} ${m.pitch}`);
  assert.equal(await page.evaluate(() => window.__qveDebug.editor.get().past.length), past + 1, 'one undo step');
  await page.getByRole('button', { name: 'Reset view' }).click();
  assert.equal((await model()).yaw, 0);
});

test('preview, still and export show the same picture, also inside a compound clip', async () => {
  const { page } = a;
  await set({ yaw: 30, pitch: 20, break: 0.1 });
  const rgb = (args) => execFileSync(FFMPEG, ['-v', 'error', ...args, '-frames:v', '1', '-vf', `scale=${W}:${H}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 24 });
  const off = (x, y) => { let s = 0; for (let i = 0; i < x.length; i++) s += Math.abs(x[i] - y[i]); return s / x.length; };
  const png = async (url) => { const f = path.join(a.data, 'shot.png'); fs.writeFileSync(f, Buffer.from(url.split(',')[1], 'base64')); return rgb(['-i', f]); };
  const check = async () => {
    const file = await a.exportFile({ name: 'model', quality: 'high', to: 1.5 }), out = rgb(['-ss', '1', '-i', file]);
    fs.rmSync(file);
    await page.evaluate(() => window.__qveDebug.actions.seek(1)); await settled(page, 500);
    const seen = await png(await page.evaluate(() => new Promise((done) => {
      window.__qveDebug.engine.invalidate();
      const cv = document.querySelector('.viewer canvas');
      requestAnimationFrame(() => requestAnimationFrame(() => { window.__qveDebug.engine.invalidate(); const o = document.createElement('canvas'); o.width = 640; o.height = 360; const tick = () => { o.getContext('2d').drawImage(cv, 0, 0, 640, 360); done(o.toDataURL()); }; requestAnimationFrame(tick); }));
    })));
    const px = await shot(1), own = Buffer.from(px.filter((_, i) => i % 4 < 3));
    assert.ok(off(seen, out) < 5, `preview is ${off(seen, out).toFixed(1)} off the export`);
    assert.ok(off(own, out) < 5, `still is ${off(own, out).toFixed(1)} off the export`);
    const blank = Buffer.alloc(out.length); for (let i = 0; i < blank.length; i += 3) { blank[i] = 0x20; blank[i + 1] = 0x40; blank[i + 2] = 0x60; }
    assert.ok(off(out, blank) > 8, 'the model is in the export');
  };
  const before = await a.project();
  try {
    await check();
    await page.evaluate((id) => { const q = window.__qveDebug; q.setProject((p) => ({ ...p, compounds: { c1: { id: 'c1', name: 'In', tracks: p.tracks, clips: p.clips } }, tracks: p.tracks, clips: [{ ...q.project.newClip('compound', p.clips[0].track, 0, 5, { nest: 'c1' }) }] })); }, id);
    await check();
  } finally { await page.evaluate((p) => window.__qveDebug.editor.set({ project: p }), before); }
});

test('inside a compound clip the model keeps turning through both transitions', async () => {
  const { page } = a;
  // The same turning model: on its own, and inside a compound clip cut to 2..4 s with a transition on both sides.
  const put = (nested) => page.evaluate(([id, nested]) => {
    const q = window.__qveDebug, P = q.project, K = (t, v) => ({ t, v, ease: 'linear' });
    const sh = (which) => ({ id: 'sh:' + which, name: which, kind: 'transition', params: [], glsl: `vec4 transition(vec2 uv) { return ${which}(uv); }` });
    const tr = (which) => ({ transition: { id: 'sh:' + which, dur: 1, params: {} } });
    window.__before ??= q.editor.get().project;
    const p = window.__before, one = p.clips.find((c) => c.id === id), track = one.track;
    const model = { ...one, start: 0, in: 0, out: 6, kf: { 'model.yaw': [K(0, 0), K(6, 540)] }, model: { ...P.DEFAULT_MODEL, pitch: 20 } };
    const black = (start) => P.newClip('text', track, start, 2, { text: '' });
    q.engine.pause();
    q.editor.set({ time: 0, selection: [], project: P.normalizeProject({ ...p, shaders: { 'sh:to': sh('to'), 'sh:from': sh('from') }, compounds: nested ? { n1: { id: 'n1', name: 'N', tracks: p.tracks, clips: [model] } } : {},
      clips: nested ? [black(0), P.newClip('compound', track, 2, 2, { nest: 'n1', in: 2, out: 4, ...tr('to') }), { ...black(4), ...tr('from') }] : [model] }) });
  }, [id, nested]);
  const small = 'scale=64:36:flags=area';
  const times = [1.6, 1.9, 2.3, 3, 3.8, 4.2, 4.4];
  const look = async () => {
    const out = [];
    const file = await a.exportFile({ name: 'turn', quality: 'high', to: 4.6 });
    for (const t of times) {
      const exported = execFileSync(FFMPEG, ['-v', 'error', '-ss', String(t - 0.01), '-i', file, '-frames:v', '1', '-vf', small, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
      await page.evaluate((t) => window.__qveDebug.actions.seek(t), t); await settled(page, 300);
      const seen = await page.evaluate(async (t) => {
        const px = (img) => { const c = new OffscreenCanvas(1280, 720), g = c.getContext('2d'); g.drawImage(img, 0, 0, 1280, 720); const s = new OffscreenCanvas(64, 36), h = s.getContext('2d'); h.imageSmoothingQuality = 'high'; h.drawImage(c, 0, 0, 64, 36); return [...h.getImageData(0, 0, 64, 36).data].filter((_, i) => i % 4 < 3); };
        return { still: px(await createImageBitmap(await window.__qveDebug.renderFrame({ t }))), shown: px(document.querySelector('.viewer canvas')) };
      }, t);
      out.push({ exported, ...seen });
    }
    fs.rmSync(file);
    return out;
  };
  const off = (x, y) => { let s = 0; for (let i = 0; i < x.length; i++) s += Math.abs(x[i] - y[i]); return s / x.length; };
  try {
    await put(false); const want = await look();
    await put(true); const got = await look();
    assert.ok(off(want[0].exported, want[2].exported) > 8, 'the model turns');
    times.forEach((t, i) => { for (const how of ['exported', 'still', 'shown']) assert.ok(off(got[i][how], want[i][how]) < 2, `${how} at ${t} s is ${off(got[i][how], want[i][how]).toFixed(1)} off the model on its own`); });
  } finally { await page.evaluate(() => window.__qveDebug.editor.set({ project: window.__before })); }
});

test('after a graphics reset the model is there again', async () => {
  const { page } = a;
  const seen = () => page.evaluate(() => new Promise((done) => { const cv = document.querySelector('.viewer canvas'), o = document.createElement('canvas'); o.width = 32; o.height = 18; window.__qveDebug.engine.invalidate(); let n = 0; const f = () => { if (++n < 3) return requestAnimationFrame(f); o.getContext('2d').drawImage(cv, 0, 0, 32, 18); done([...o.getContext('2d').getImageData(16, 9, 1, 1).data]); }; requestAnimationFrame(f); }));
  await page.evaluate((id) => window.__qveDebug.setProject((p) => ({ ...p, clips: p.clips.map((c) => ({ ...c, model: { ...c.model, yaw: 0, pitch: 0, break: 0 } })) })), id);
  await settled(page, 300);
  assert.equal(hue((await seen()).slice(0, 3)), '100');
  await page.evaluate(async () => { const gl = document.querySelector('.viewer canvas').getContext('webgl2'), e = gl.getExtension('WEBGL_lose_context'); e.loseContext(); await new Promise((r) => setTimeout(r, 300)); e.restoreContext(); await new Promise((r) => setTimeout(r, 700)); });
  assert.equal(hue((await seen()).slice(0, 3)), '100');
});

test('a packed model says why it can’t be used; nothing failed on the way', async () => {
  assert.deepEqual(a.errors.filter((e) => !/webgl|context/i.test(e)), []);
  const r = await a.page.evaluate(async (b64) => {
    const body = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const q = window.__qveDebug; await q.actions.importFiles([new File([body], 'packed.glb')], 'media'); await new Promise((r) => setTimeout(r, 1500));
    return q.editor.get().media.find((m) => m.name === 'packed.glb')?.error ?? document.body.innerText.match(/.*Draco.*/)?.[0];
  }, cubeGlb({ edit: (g) => { g.extensionsRequired = ['KHR_draco_mesh_compression']; } }).toString('base64'));
  assert.match(r ?? '', /Draco/);
});
