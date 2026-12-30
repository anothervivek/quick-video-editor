// Custom shader tools without a window: fitting keyframes, packs, checks, beats, picture numbers.

import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from './features-load.mjs';

const m = await load(`
  export * from './lib/fx/keyfit'; export * from './lib/fx/beats'; export * from './lib/fx/check'; export * from './lib/fx/pack';
  export * from './lib/fx/values'; export * from './lib/fx/ops'; export * from './lib/fx/compare'; export * from './lib/fx/templates';
  export { keyframeValue } from './lib/anim'; export { normalizeShaders } from './lib/shaders'; export * as P from './lib/project';
`);

const FPS = 60;
const curve = (f, sec = 4) => Array.from({ length: sec * FPS + 1 }, (_, i) => ({ t: i / FPS, v: f(i / FPS) }));
const pulse = (t, at, k) => (t < at - 1e-9 ? 0 : Math.exp(-(t - at) * k));

test('a sampled curve becomes few keyframes within the error asked for', () => {
  const cases = [
    ['still', () => 7, 0.01, 1], ['decay', (t) => Math.exp(-3 * t), 0.005, 3], ['big decay', (t) => 1080 * Math.exp(-5 * t), 1, 4],
    ['smoothstep', (t) => { const x = Math.min(1, t / 2); return x * x * (3 - 2 * x); }, 0.005, 3],
    ['expo out', (t) => 1 - 2 ** (-10 * Math.min(1, t / 1.5)), 0.003, 3], ['ramp', (t) => Math.min(100, Math.max(0, (t - 1) * 100)), 0.1, 3],
    ['sine', (t) => Math.sin(t * 4), 0.01, 9], ['steps', (t) => (t < 1 ? 0 : t < 2 ? 5 : 2), 0.01, 3],
    ['kicks', (t) => pulse((t + 1e-9) % 0.5, 0, 9), 0.01, 18], ['pulses', (t) => pulse(t, 0.5, 6) + 0.7 * pulse(t, 1.2, 4) + 0.5 * pulse(t, 2, 10), 0.01, 10],
    ['one frame', (t) => (Math.abs(t - 1) < 1e-3 ? 9 : 0), 0.01, 3], ['noise', (t) => Math.sin(t * 1e5), 0.01, 241],
  ];
  for (const [name, f, tol, most] of cases) {
    const s = curve(f), keys = m.fitKeyframes(s, tol);
    assert.ok(m.fitError(keys, s) <= tol + 1e-9, `${name}: ${m.fitError(keys, s)} off, ${tol} allowed`);
    assert.ok(keys.length <= most, `${name}: ${keys.length} keys, ${most} are enough`);
    assert.ok(keys.every((k, i) => !i || k.t > keys[i - 1].t), `${name}: keys in order`);
    for (const k of keys) if (k.bez) assert.ok(k.bez[0] >= 0 && k.bez[0] <= 1 && k.bez[2] >= 0 && k.bez[2] <= 1, `${name}: handles inside the segment`);
  }
});

test('a jump stays on its frame, also just before and after it', () => {
  const keys = m.fitKeyframes(curve((t) => (t < 1 - 1e-9 ? 2 : 8)), 0.01);
  assert.equal(m.keyframeValue(keys, 1 - 1 / FPS), 2);
  assert.equal(m.keyframeValue(keys, 1 - 0.2 / FPS), 2); // inside the frame before: still held
  assert.equal(m.keyframeValue(keys, 1), 8);
});

test('odd samples: none, one, out of order, twice the same time, not numbers', () => {
  assert.deepEqual(m.fitKeyframes([], 1), []);
  assert.deepEqual(m.fitKeyframes([{ t: 1, v: 3 }], 1), [{ t: 1, v: 3, ease: 'linear' }]);
  const keys = m.fitKeyframes([{ t: 2, v: 2 }, { t: 0, v: 0 }, { t: 1, v: 9 }, { t: 1, v: 1 }, { t: 3, v: NaN }], 0.01);
  assert.deepEqual(keys.map((k) => [k.t, k.v]), [[0, 0], [2, 2]]);
});

test('simplifying dense keyframes keeps the motion', () => {
  const dense = curve((t) => 100 + 50 * Math.exp(-4 * t), 2).map((x) => ({ ...x, ease: 'linear' }));
  const few = m.simplifyKeyframes(dense, 0.2, FPS);
  assert.ok(few.length <= 4, `${few.length}`);
  for (const k of dense) assert.ok(Math.abs(m.keyframeValue(few, k.t) - k.v) <= 0.2 + 1e-9);
  const own = [{ t: 0, v: 0, ease: 'inout' }, { t: 1, v: 5, ease: 'out' }, { t: 2, v: 1, ease: 'linear' }];
  assert.deepEqual(m.simplifyKeyframes(own, 0.001, FPS), own);
});

test('beats: times, snapping, bars, and a grid from found beats', () => {
  const b = { bpm: 120, offset: 0.25 };
  assert.equal(m.beatToTime(b, 4), 2.25);
  assert.equal(m.timeToBeat(b, 2.25), 4);
  assert.equal(m.nearestBeat(b, 2.4), 2.25);
  assert.equal(m.nearestBeat(b, 2.4, 2), 2.5);
  assert.deepEqual(m.beatsIn(b, 0, 1.3).map((x) => x.t), [0.25, 0.75, 1.25]);
  assert.deepEqual(m.beatsIn(b, 1, 5, 4).map((x) => x.n), [4, 8]);
  assert.equal(m.beatStep(b, 100, 20), 1);
  assert.equal(m.beatStep(b, 5, 20), 8);
  assert.deepEqual([0, 3, 4, 9].map(m.beatName), ['1.1', '1.4', '2.1', '3.2']);
  // Found beats wobble and miss some; the grid doesn't.
  const found = Array.from({ length: 64 }, (_, i) => 0.31 + (i * 60) / 128 + Math.sin(i * 7) * 0.008).filter((_, i) => i % 9 !== 5);
  const g = m.gridFrom(found, 127);
  assert.equal(g.bpm, 128);
  assert.ok(Math.abs(g.offset - 0.31) < 0.006, String(g.offset));
  assert.equal(m.gridFrom([1, 2]), null);
});

const good = { name: 'Glow Pulse', kind: 'effect', glsl: 'vec4 effect(vec2 uv) { return src(uv); }' };

test('a definition gets its defaults, or every problem named', () => {
  const { def } = m.checkDef({ ...good, params: [{ key: 'amount' }, { key: 'tint', type: 'color' }] }, { 'sh:glow-pulse': 1 });
  assert.equal(def.id, 'sh:glow-pulse-2');
  assert.deepEqual(def.params.map((p) => [p.label, p.type, p.def]), [['Amount', 'float', 0], ['Tint', 'color', [1, 1, 1]]]);
  for (const t of m.SHADER_TEMPLATES) assert.deepEqual(m.checkDef(t.def).errors, [], t.id);
  const wrong = [
    [{ name: '' }, /name is missing/], [{ kind: 'filter' }, /kind must be/], [{ glsl: 'vec4 main() {}' }, /needs a function "vec4 effect/], [{ id: 'glow' }, /id must look like/],
    [{ params: [{ key: 'A b' }] }, /key must be/], [{ params: [{ key: 'a' }, { key: 'a' }] }, /as "a"/], [{ params: [{ key: 'a', min: 2, max: 1 }] }, /min must be below/],
    [{ params: [{ key: 'a', type: 'color', def: 3 }] }, /3 numbers/], [{ params: [{ key: 'a', type: 'choice' }] }, /options/], [{ params: [{ key: 'a', type: 'color' }, { key: 'a_r' }] }, /"a_r"/],
    [{ inputs: [{ key: 'x', from: 'web' }] }, /from must be/], [{ inputs: [{ key: 'x', from: 'clip' }], buffers: [{ name: 'x', glsl: 'vec4 buffer(vec2 uv) { return vec4(0); }' }] }, /used twice/],
    [{ buffers: [{ name: 'b', glsl: '' }] }, /vec4 buffer/], [{ inputs: [{ key: 'src', from: 'clip' }] }, /uses itself/], [{ glow: 1 }, /not a known field/],
    [{ params: Array.from({ length: 30 }, (_, i) => ({ key: 'c' + i, type: 'color' })) }, /too many/],
  ];
  for (const [x, re] of wrong) assert.match(m.checkDef({ ...good, ...x }).errors.join('; '), re);
  assert.ok(m.checkDef(null).errors.length);
});

test('packs go out and come back the same, and bad ones say why', () => {
  const defs = m.SHADER_TEMPLATES.map((t) => m.checkDef(t.def).def);
  const { pack, problems } = m.readPack(m.writePack({ name: 'Film', author: 'V', shaders: defs, thumbs: { [defs[0].id]: 'data:image/png;base64,AAAA', [defs[1].id]: 'javascript:alert(1)' } }));
  assert.deepEqual(problems, []);
  assert.equal(pack.name, 'Film');
  pack.shaders.forEach((d, i) => assert.ok(m.sameShader(d, defs[i]), d.id));
  assert.deepEqual(Object.keys(pack.thumbs), [defs[0].id]);
  // What a saved project keeps is the same shader.
  assert.ok(m.sameShader(m.normalizeShaders({ [defs[1].id]: defs[1] })[defs[1].id], defs[1]));
  for (const [t, re] of [['nope', /not JSON/], ['{}', /not a shader pack/], ['null', /not a shader pack/], ['{"format":"qvfx","version":9,"shaders":[]}', /newer/]]) assert.throws(() => m.readPack(t), re);
  const half = m.readPack(JSON.stringify({ format: 'qvfx', version: 1, shaders: [good, { name: 'Bad', kind: 'effect' }, null] }));
  assert.equal(half.pack.shaders.length, 1);
  assert.equal(half.problems.length, 2);
});

test('adding shaders: the same one once, another with its id gets a new id', () => {
  const a = m.checkDef(good).def, b = { ...a, glsl: 'vec4 effect(vec2 uv) { return src(uv) * 0.5; }' };
  assert.deepEqual(Object.keys(m.mergeShaders({ [a.id]: a }, [a]).shaders), [a.id]);
  const r = m.mergeShaders({ [a.id]: a }, [b]);
  assert.deepEqual(r.ids, { [a.id]: a.id + '-2' });
  assert.equal(r.shaders[a.id + '-2'].id, a.id + '-2');
  assert.equal(m.mergeShaders({ [a.id]: a }, [b], true).shaders[a.id].glsl, b.glsl);
});

test('values: colors, choices, points; inputs', () => {
  const { def } = m.checkDef({ ...good, params: [{ key: 'tint', type: 'color' }, { key: 'at', type: 'point' }, { key: 'mode', type: 'choice', options: ['Soft', 'Hard'] }, { key: 'on', type: 'bool' }, { key: 'k', min: 0, max: 2 }], inputs: [{ key: 'logo', from: 'clip' }, { key: 'cut', from: 'matte' }] });
  const r = m.readParams(def, { tint: '#ff0080', at: [0.2, 0.3], mode: 'hard', on: true, k: 1.5 });
  assert.deepEqual(r, { values: { tint_r: 1, tint_g: 0, tint_b: 128 / 255, at_x: 0.2, at_y: 0.3, mode: 1, on: 1, k: 1.5 }, errors: [] });
  assert.equal(m.readParams(def, { tint: 'red', at: 1, mode: 'x', k: 9, zz: 1 }).errors.length, 5);
  const p = { clips: [{ id: 'c1' }] }, media = [{ name: 'a.mp4' }];
  assert.deepEqual(m.readInputs(p, media, def, { logo: { clip: 'c1' } }).inputs, { logo: { clip: 'c1' } });
  assert.deepEqual(m.readInputs(p, media, def, { logo: {} }).off, ['logo']);
  for (const bad of [{ logo: { clip: 'zz' } }, { logo: { media: 'zz' } }, { logo: { clip: 'c1', media: 'a.mp4' } }, { cut: { clip: 'c1' } }, { logo: 'c1' }]) assert.equal(m.readInputs(p, media, def, bad).errors.length, 1);
});

test('taking a shader out removes its uses and moves the other effects\' keyframes along', () => {
  const k = [{ t: 0, v: 1, ease: 'linear' }], { def } = m.checkDef(good), gone = { id: def.id, params: {} };
  const c = m.P.newClip('video', 't', 0, 4, { effects: [{ id: 'blur', params: {} }, gone, { id: 'glow', params: {} }], transition: { id: def.id, dur: 1 }, kf: { x: k, 'effects.0.params.a': k, 'effects.1.params.b': k, 'effects.2.params.c': k, 'transition.params.d': k } });
  const layer = m.P.newClip('effect', 'e', 0, 4, { effect: gone });
  const p = m.dropShader({ ...m.P.EMPTY_PROJECT, clips: [c, layer], shaders: { [def.id]: def } }, def.id);
  assert.deepEqual(p.shaders, {});
  assert.equal(p.clips.length, 1);
  assert.deepEqual(p.clips[0].effects.map((e) => e.id), ['blur', 'glow']);
  assert.equal(p.clips[0].transition, null);
  assert.deepEqual(Object.keys(p.clips[0].kf), ['x', 'effects.0.params.a', 'effects.1.params.c']);
});

test('picture numbers: the same is the same, noise and shifts are not', () => {
  const w = 64, h = 48, a = new Uint8ClampedArray(w * h * 4).map((_, i) => (i % 4 === 3 ? 255 : 128 + 100 * Math.sin(i / 37)));
  assert.deepEqual(m.likeness(a, a, w, h), { mad: 0, psnr: 99, ssim: 1 });
  const b = a.map((v, i) => (i % 4 === 3 ? 255 : v + 10)), r = m.likeness(a, b, w, h);
  assert.ok(Math.abs(r.mad - 10) < 0.2 && Math.abs(r.psnr - 28.1) < 0.2 && r.ssim > 0.9 && r.ssim < 1, JSON.stringify(r));
});
