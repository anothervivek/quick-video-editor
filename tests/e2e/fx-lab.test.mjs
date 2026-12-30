// Custom shaders, the Shader Lab, the beat grid and the assistant's FX tools in the real app.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { start } from './features-app.mjs';
import { cubeGlb } from '../unit/fx-model-glb.mjs';

let a;
before(async () => { a = await start({
  media: ['landscape.mp4', 'photo.jpg'],
  // A click every half second, the first at 0.3 s: 120 bpm.
  make: { 'clicks.wav': ['-f', 'lavfi', '-i', "aevalsrc='if(gte(t,0.3),sin(2*PI*180*t)*exp(-mod(t-0.3,0.5)*30),0)':s=44100:d=20"] },
}); });
after(() => a?.close());

const RED = { name: 'Red', kind: 'effect', params: [{ key: 'amount', min: 0, max: 1, def: 1 }], glsl: 'vec4 effect(vec2 uv) {\n  return mix(src(uv), vec4(1.0, 0.0, 0.0, 1.0), u_amount);\n}' };
const FILL = { name: 'Fill', kind: 'generator', params: [{ key: 'tint', type: 'color', def: [0, 1, 0] }], glsl: 'vec4 generate(vec2 uv) { return vec4(u_tint, 1.0); }' };
const steps = () => a.page.evaluate(() => window.__qveDebug.editor.get().past.length);
const clip = async (id) => (await a.project()).clips.find((c) => c.id === id);
const undo = () => a.page.evaluate(() => window.__qve.undo());

/** Average color of the edit at t, as it would export. */
const color = (t) => a.page.evaluate(async (t) => {
  const r = await window.__qveDebug.mcp.runTool('render_frame', { time: t });
  const im = r.content.find((c) => c.type === 'image');
  const b = await createImageBitmap(await (await fetch(`data:${im.mimeType};base64,${im.data}`)).blob());
  const c = new OffscreenCanvas(1, 1), g = c.getContext('2d');
  g.drawImage(b, b.width * 0.4, b.height * 0.4, b.width * 0.2, b.height * 0.2, 0, 0, 1, 1);
  return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
}, t);
const near = (got, want, msg) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) < 12), `${msg ?? ''} got ${got}, want ${want}`);

test('a shader made by an assistant draws, and a broken one says where', async () => {
  await a.reset();
  const V = await a.add('landscape.mp4'), n = await steps();
  const bad = await a.call('create_shader', { ...RED, glsl: 'vec4 effect(vec2 uv) {\n  float x = 1.0;\n  return nope(uv);\n}' });
  assert.ok(bad.err);
  assert.match(bad.text, /main, line 3: .*nope/);
  assert.deepEqual((await a.project()).shaders ?? {}, {});
  const inBuffer = await a.call('create_shader', { ...RED, buffers: [{ name: 'half1', glsl: '\nvec4 buffer(vec2 uv) { return vec4(oops); }' }] });
  assert.match(inBuffer.text, /half1, line 2/);
  assert.equal(await steps(), n);
  const { data } = await a.tool('create_shader', RED);
  assert.equal(data.id, 'sh:red');
  await a.tool('apply_effect', { effect_id: 'sh:red', clip_ids: [V] });
  assert.equal(await steps(), n + 2);
  near(await color(1), [255, 0, 0]);
  // Its param moves with keyframes, also the ones set as beats.
  await a.tool('set_shader_inputs', { clip_id: V, params: { amount: 0 } });
  const plain = await color(1);
  assert.ok(plain[1] > 40 || plain[2] > 40, `the picture is back: ${plain}`);
  await a.tool('set_beat_grid', { bpm: 120, offset: 0.5 });
  await a.tool('set_keyframes_batch', { time_unit: 'beats', tracks: [{ clip_id: V, property: 'effects.0.params.amount', keyframes: [{ time: 1, value: 0, ease: 'hold' }, { time: 5, value: 1 }] }] });
  assert.deepEqual((await clip(V)).kf['effects.0.params.amount'].map((k) => k.t), [1, 3]);
  near(await color(3.5), [255, 0, 0]);
  near(await color(2), plain, 'held');
});

test('generators, transitions with align, and shaders in use', async () => {
  await a.reset();
  const V = await a.add('landscape.mp4'), I = await a.add('photo.jpg');
  await a.tool('create_shader', FILL);
  const G = (await a.tool('add_generator', { shader_id: 'sh:fill', start: 0, duration: 2, track: 'new', params: { tint: '#0000ff' } })).data;
  assert.equal(G.kind, 'shader');
  near(await color(1), [0, 0, 255]);
  await a.tool('create_shader', { name: 'Cut to green', kind: 'transition', glsl: 'vec4 transition(vec2 uv) { return vec4(0.0, 1.0, 0.0, 1.0); }' });
  await a.tool('apply_transition', { transition_id: 'sh:cut-to-green', clip_id: I, duration: 1, align: 1 });
  const cut = (await clip(I)).start;
  near(await color(cut - 0.8), [0, 255, 0], 'before the cut');
  assert.ok((await color(cut + 0.2))[1] < 240, 'after the cut it is over');
  assert.match((await a.call('delete_shader', { shader_id: 'sh:fill' })).text, /used by 1/);
  await a.tool('delete_shader', { shader_id: 'sh:fill', force: true });
  assert.equal(await clip(G.id), undefined);
  assert.ok(await clip(V));
});

test('several calls as one step: all of them or none', async () => {
  await a.reset();
  const was = await a.project();
  const r = await a.tool('apply_edit', { label: 'Build the opening', steps: [
    { tool: 'create_shader', args: FILL, as: 'fill' },
    { tool: 'add_generator', args: { shader_id: '$fill.id', start: 0, duration: 3 } },
    { tool: 'add_text', args: { text: 'Costs $5.99', start: 0 }, as: 'title' },
    { tool: 'set_keyframes', args: { clip_id: '$2.id', property: 'opacity', keyframes: [{ time: 0, value: 0 }, { time: 1, value: 100 }] } },
    { tool: 'set_clip_properties', args: { clip_ids: ['$title[0].id'], properties: { opacity: 50 } } },
  ] });
  assert.equal(r.data.length, 5);
  const p = await a.project();
  assert.equal(p.clips.length, 2);
  assert.equal(p.clips.find((c) => c.kind === 'text').opacity, 50);
  assert.equal(p.clips.find((c) => c.kind === 'text').text.content, 'Costs $5.99');
  assert.equal(await steps(), 1);
  // More steps than history keeps are still one.
  await a.tool('apply_edit', { steps: Array.from({ length: 130 }, (_, i) => ({ tool: 'add_marker', args: { time: i / 10 } })) });
  assert.equal(await steps(), 2);
  await undo(); assert.equal((await a.project()).markers.length, 0);
  await undo(); assert.deepEqual((await a.project()).clips, was.clips);
  // An error takes everything back.
  await a.tool('add_marker', { time: 1 });
  const before = await a.project(), n = await steps();
  for (const last of [{ tool: 'split_clip', args: { clip_id: 'nope', time: 1 } }, { tool: 'undo' }, { tool: 'nope' }, { tool: 'add_marker', args: { time: '$9.t' } }, { tool: 'apply_edit', args: { steps: [] } }]) {
    const e = await a.call('apply_edit', { steps: [{ tool: 'add_text', args: { text: 'x' } }, { tool: 'add_marker', args: { time: 2 } }, last] });
    assert.ok(e.err);
    assert.match(e.text, /^Step 3 \(.*\nNothing was changed/s);
    assert.deepEqual(await a.project(), before);
    assert.equal(await steps(), n);
  }
});

test('sampled curves become few keys, and dense keys can be simplified', async () => {
  await a.reset();
  const V = await a.add('landscape.mp4');
  const values = Array.from({ length: 121 }, (_, i) => 100 + 80 * Math.exp((-i / 60) * 4));
  await a.tool('set_keyframes_batch', { tracks: [{ clip_id: V, property: 'scale', samples: { values, fps: 60 } }] });
  const keys = (await clip(V)).kf.scale;
  assert.ok(keys.length <= 5, `${keys.length} keys`);
  await a.tool('set_keyframes', { clip_id: V, property: 'x', keyframes: values.map((v, i) => ({ time: i / 60, value: v / 200, ease: 'linear' })) });
  await a.tool('simplify_keyframes', { clip_ids: [V], property: 'x' });
  assert.ok((await clip(V)).kf.x.length <= 5);
  assert.ok((await a.call('set_keyframes', { clip_id: V, property: 'effects.0.params.amount', keyframes: [{ time: 0, value: 1 }] })).err);
});

test('a pack goes to a file and into another project', async () => {
  await a.reset();
  await a.tool('create_shader', RED);
  await a.tool('create_shader', FILL);
  const was = (await a.project()).shaders;
  const f = (await a.tool('export_fx_pack', { name: 'Film looks' })).data;
  assert.ok(fs.existsSync(f.path), f.path);
  await a.reset();
  const r = (await a.tool('import_fx_pack', { path: f.path })).data;
  assert.deepEqual(Object.values(r.ids).sort(), ['sh:fill', 'sh:red']);
  assert.deepEqual((await a.project()).shaders, was);
  assert.ok((await a.call('import_fx_pack', { path: '/etc/hosts' })).err);
  assert.ok((await a.call('import_fx_pack', { pack: '{}' })).err);
  // Kept in the person's library, a shader can be used in a new project by its id.
  await a.tool('import_fx_pack', { path: f.path, to: 'library' });
  await a.reset();
  assert.equal((await a.tool('list_shaders')).data.library.length, 2);
  await a.tool('add_generator', { shader_id: 'sh:fill', start: 0 });
  assert.deepEqual(Object.keys((await a.project()).shaders), ['sh:fill']);
  assert.equal(await steps(), 1);
});

test('comparing with a reference: the same frames are the same, a change shows', async () => {
  await a.reset();
  const V = await a.add('landscape.mp4');
  const same = (await a.tool('compare_frames', { reference: 'landscape.mp4', times: [0.5, 2, 4] })).data;
  assert.ok(same.mean.mad < 1.5 && same.mean.ssim > 0.985, JSON.stringify(same));
  const shifted = (await a.tool('compare_frames', { reference: 'landscape.mp4', times: [2], offset: 1, image: false })).data;
  assert.ok(shifted.mean.mad > same.mean.mad * 2, JSON.stringify([shifted.mean, same.mean]));
  await a.tool('set_clip_properties', { clip_ids: [V], properties: { opacity: 50 } });
  assert.ok((await a.tool('compare_frames', { reference: 'landscape.mp4', times: [2] })).data.mean.mad > 20);
});

test('the Lab: a new effect, an error under its line, sliders, and the edit changes', async () => {
  await a.reset();
  await a.add('landscape.mp4');
  const { page } = a;
  await page.evaluate(() => window.__qve.shaderLab());
  await page.locator('.lab-starts .lab-start').first().click();
  const code = page.locator('.code textarea');
  await code.waitFor();
  const middle = () => page.evaluate(() => {
    const c = document.querySelector('[data-testid=lab-canvas]'), g = new OffscreenCanvas(1, 1).getContext('2d');
    return new Promise((done) => requestAnimationFrame(() => { g.drawImage(c, c.width / 2, c.height / 2, 1, 1, 0, 0, 1, 1); done([...g.getImageData(0, 0, 1, 1).data].slice(0, 3)); }));
  });
  await code.fill('vec4 effect(vec2 uv) {\n  return vec4(u_amount, 0.0, 0.0, 1.0);\n}');
  await page.waitForFunction(() => /u_amount, 0.0/.test(Object.values(window.__qveDebug.editor.get().project.shaders)[0].glsl));
  await page.getByText('Compiles.').waitFor();
  await page.waitForTimeout(300);
  near(await middle(), [102, 0, 0], 'the preview');
  // The slider moves the picture without touching the shader.
  await page.locator('.lab-param input[type=range]').first().fill('1');
  await page.waitForTimeout(200);
  near(await middle(), [255, 0, 0], 'the slider');
  // Broken: the message sits on line 2 and the project keeps what worked.
  await code.fill('vec4 effect(vec2 uv) {\n  return broken;\n}');
  await page.locator('.code-bad').waitFor();
  assert.match(await page.locator('.code-bad').innerText(), /broken/);
  assert.equal(await page.locator('.code-nums .bad').innerText(), '2');
  assert.match(Object.values((await a.project()).shaders)[0].glsl, /u_amount, 0.0/);
  // Closed and opened again, the draft is still there.
  await page.keyboard.press('Escape');
  await page.getByTestId('shader-lab').waitFor({ state: 'detached' });
  await page.evaluate(() => window.__qve.shaderLab());
  assert.match(await code.inputValue(), /broken/);
  await code.fill('vec4 effect(vec2 uv) {\n  return vec4(0.0, 0.0, u_amount, 1.0);\n}');
  await page.getByText('Compiles.').waitFor();
  await page.getByRole('button', { name: 'Add as a layer' }).click();
  await page.getByTestId('shader-lab').waitFor({ state: 'detached' });
  const layer = (await a.project()).clips.find((c) => c.kind === 'effect');
  assert.equal(layer.effect.params.amount, 1);
  near(await color(1), [0, 0, 255], 'the edit');
  // It is under Mine in the library.
  await page.evaluate(() => window.__qveDebug.editor.set({ leftTab: 'effects' }));
  await page.locator('.lib-group', { hasText: 'Mine' }).getByText('New effect').waitFor();
});

test('the code field: indents, closes brackets, and its own undo', async () => {
  await a.reset();
  const { page } = a;
  await a.tool('create_shader', FILL);
  await page.evaluate(() => window.__qve.shaderLab());
  const code = page.locator('.code textarea');
  await code.click();
  await code.press('ControlOrMeta+a');
  await page.keyboard.type('vec4 generate(vec2 uv) {');
  await page.keyboard.press('Enter');
  await page.keyboard.type('return vec4(1.0);');
  assert.equal(await code.inputValue(), 'vec4 generate(vec2 uv) {\n  return vec4(1.0);\n}');
  await page.keyboard.press('Tab');
  assert.match(await code.inputValue(), /\(1\.0\);  \n/);
  await page.keyboard.press('Shift+Tab');
  assert.match(await code.inputValue(), /\n {0}return/);
  await page.keyboard.press('Escape');
});

test('clips catch the beat, unless beat snapping is off', async () => {
  await a.reset();
  const { page } = a;
  const V = await a.add('landscape.mp4');
  await a.tool('trim_clip', { clip_id: V, end: 3 });
  await a.tool('set_beat_grid', { bpm: 60, offset: 0.4 });
  await page.evaluate(() => window.__qveDebug.editor.set({ pps: 60, ripple: false }));
  assert.ok(await page.locator('.bt-lines i').count() > 3);
  assert.equal(await page.locator('.bt-lines b').first().innerText(), '1');
  const drag = async (dx) => {
    await page.waitForTimeout(150);
    const b = await page.locator('.tl-clip').first().boundingBox();
    await page.mouse.move(b.x + 90, b.y + 12);
    await page.mouse.down();
    await page.mouse.move(b.x + 90 + dx / 2, b.y + 12, { steps: 4 });
    await page.mouse.move(b.x + 90 + dx, b.y + 12, { steps: 4 });
    await page.mouse.up();
    return (await clip(V)).start;
  };
  assert.ok(Math.abs(await drag(86) - 1.4) < 0.02, 'on beat 2'); // 86 px = 1.43 s
  await page.locator('.bt-btn').click();
  await page.getByRole('switch', { name: 'Snap to beats' }).click();
  await page.keyboard.press('Escape');
  await undo();
  assert.ok(Math.abs(await drag(86) - 1.4333) < 0.02, 'free');
  await page.evaluate(() => localStorage.removeItem('qve.beatSnap'));
});

test('the tempo comes from the song', async () => {
  await a.reset();
  assert.ok((await a.call('set_beat_grid', { from_song: true })).err, 'no music yet');
  await a.add('clicks.wav', { start: 0 });
  const { bpm, offset } = (await a.tool('set_beat_grid', { from_song: true })).data;
  assert.ok(Math.abs(bpm - 120) < 0.3, `${bpm} bpm`);
  assert.ok(Math.abs(offset - 0.3) < 0.04, `first beat at ${offset}`);
  await a.tool('set_beat_grid', { off: true });
  assert.equal((await a.project()).canvas.beat, undefined);
});

test('cards of my shaders: dropped on the timeline, the Lab from the palette, and what assistants are told', async () => {
  await a.reset();
  const { page } = a;
  const V = await a.add('landscape.mp4');
  await a.tool('create_shader', RED);
  await page.evaluate(() => window.__qveDebug.editor.set({ leftTab: 'effects' }));
  const card = page.locator('.lib-card', { hasText: 'Red' }).first();
  await card.waitFor();
  const n = await steps();
  const lane = await page.locator('.tl-new').boundingBox();
  await card.dragTo(page.locator('.tl-new'), { targetPosition: { x: 400, y: lane.height / 2 } });
  const layer = (await a.project()).clips.find((c) => c.kind === 'effect');
  assert.equal(layer?.effect.id, 'sh:red');
  assert.equal(await steps(), n + 1);
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder(/Search commands/).fill('shader lab');
  await page.keyboard.press('Enter');
  await page.getByTestId('shader-lab').waitFor();
  await page.keyboard.press('Escape');
  const r = await a.tool('shader_guide');
  assert.match(r.text, /uProgress/);
  assert.match(r.text, /Helpers that are always there: .*luma/);
  assert.match(r.text, /vec4 transition\(vec2 uv\)/);
  // Transition params may be keyed before the cut.
  const I = await a.add('photo.jpg');
  await a.tool('create_shader', { name: 'Mix', kind: 'transition', params: [{ key: 'k', def: 0.5 }], glsl: 'vec4 transition(vec2 uv) { return mix(from(uv), to(uv), u_k); }' });
  await a.tool('apply_transition', { transition_id: 'sh:mix', clip_id: I, duration: 1 });
  await a.tool('set_keyframes', { clip_id: I, property: 'transition.params.k', keyframes: [{ time: -0.5, value: 0 }, { time: 0.5, value: 1, ease: 'custom', bezier: [0.2, 0, 0.1, 1] }] });
  assert.deepEqual((await clip(I)).kf['transition.params.k'].map((k) => k.t), [-0.5, 0.5]);
  // Before the clip: seen in its transition. Not for source time, which starts with the clip.
  await a.tool('set_keyframes', { clip_id: V, property: 'x', keyframes: [{ time: -0.5, value: 0 }, { time: 1, value: 0.5 }] });
  assert.deepEqual((await clip(V)).kf.x.map((k) => k.t), [-0.5, 1]);
  assert.ok((await a.call('set_keyframes', { clip_id: V, property: 'time', keyframes: [{ time: -0.5, value: 0 }] })).err);
});

test('a 3D model over MCP: placed, animated on the beat, and checked', async () => {
  await a.reset();
  await a.page.evaluate(() => window.__qveDebug.editor.set({ leftTab: 'media' }));
  await a.page.locator('input[type=file][accept*=".glb"]').first().setInputFiles({ name: 'cube.glb', mimeType: '', buffer: cubeGlb() });
  await a.page.waitForFunction(() => window.__qveDebug.editor.get().media.some((m) => m.name === 'cube.glb'));
  const { id } = (await a.tool('add_model', { media: 'cube.glb', start: 0, duration: 4, look: { material: 'clay', yaw: 30 } })).data;
  assert.deepEqual([(await clip(id)).kind, (await clip(id)).model.material, (await clip(id)).model.yaw], ['model', 'clay', 30]);
  await a.tool('set_beat_grid', { bpm: 120, offset: 0 });
  await a.tool('set_keyframes_batch', { time_unit: 'beats', tracks: [{ clip_id: id, property: 'model.yaw', keyframes: [{ time: 0, value: 0 }, { time: 4, value: 90 }] }] });
  assert.deepEqual((await clip(id)).kf['model.yaw'].map((k) => [k.t, k.v]), [[0, 0], [2, 90]]);
  assert.ok((await a.call('set_keyframes', { clip_id: id, property: 'model.material', keyframes: [{ time: 0, value: 1 }] })).err);
  assert.ok((await a.call('add_model', { media: 'cube.glb', look: { material: 'gold' } })).err);
});

test('time keys in a batch take over from the speed, like set_keyframes', async () => {
  await a.reset();
  const V = await a.add('landscape.mp4', { start: 0, source_in: 1, duration: 4 });
  await a.tool('set_clip_properties', { clip_ids: [V], properties: { speed: 2 } });
  const keys = [{ time: 0, value: 3 }, { time: 1, value: 1 }, { time: 2, value: 1.5 }];
  await a.tool('set_keyframes_batch', { tracks: [{ clip_id: V, property: 'time', keyframes: keys }, { clip_id: V, property: 'scale', keyframes: [{ time: 0, value: 100 }, { time: 2, value: 120 }] }] });
  const one = await clip(V);
  assert.deepEqual([one.speed, one.in, one.out], [1, 0, 2]);
  assert.deepEqual(one.kf.time.map((k) => [k.t, k.v, k.ease]), [[0, 3, 'linear'], [1, 1, 'linear'], [2, 1.5, 'linear']]);
  assert.equal(one.kf.scale.length, 2);
  await undo();
  await a.tool('set_keyframes', { clip_id: V, property: 'time', keyframes: keys });
  assert.deepEqual((await clip(V)).kf.time, one.kf.time);
  assert.ok((await a.call('set_keyframes_batch', { tracks: [{ clip_id: V, property: 'time', keyframes: [{ time: 0, value: 900 }] }] })).err);
  await a.tool('set_keyframes_batch', { tracks: [{ clip_id: V, property: 'time', mode: 'clear' }] });
  assert.equal((await clip(V)).kf.time, undefined);
});

test('a batch moves the sound filter, within its range', async () => {
  await a.reset();
  const M = await a.add('clicks.wav', { start: 0 });
  const fx = await a.page.evaluate(async (id) => {
    const q = window.__qveDebug, r = await q.mcp.runTool('list_audio_effects', {});
    return JSON.parse(r.content[0].text.slice(r.content[0].text.search(/[\[{]/)));
  }, M).catch(() => null);
  const list = Array.isArray(fx) ? fx : fx?.effects;
  const e = list.find((x) => x.params.some((q) => q.moves)), key = e.params.find((q) => q.moves).key;
  await a.tool('add_audio_effect', { clip_ids: [M], effect_id: e.id });
  const v = (await clip(M)).audio.fx[0].params[key], property = `audio.fx.0.params.${key}`;
  await a.tool('set_keyframes_batch', { tracks: [{ clip_id: M, property, keyframes: [{ time: 0, value: v }, { time: 1, value: v }] }] });
  assert.equal((await clip(M)).kf[property].length, 2);
  assert.match((await a.call('set_keyframes_batch', { tracks: [{ clip_id: M, property, keyframes: [{ time: 0, value: 80000 }] }] })).text, /goes from/);
  assert.match((await a.call('set_keyframes_batch', { tracks: [{ clip_id: M, property: 'audio.fx.7.params.x', keyframes: [{ time: 0, value: 1 }] }] })).text, /does not move/);
});
