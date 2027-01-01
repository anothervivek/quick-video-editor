// The pure side of custom shaders: their text and error lines, what clips read
// and when it is decoded, transition windows off the middle of a cut.

import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './features-load.mjs';

const L = await load(`export * as source from './lib/shader-source'; export * as inputs from './lib/inputs'; export * as project from './lib/project'; export * as compose from './lib/compose'; export * as defs from './lib/shader-defs'; export * as anim from './lib/anim';`);
const { newClip, newTrack, EMPTY_PROJECT } = L.project;
const T = [newTrack('effect', EMPTY_PROJECT), newTrack('media', EMPTY_PROJECT), newTrack('media', EMPTY_PROJECT)].map((t, i) => ({ ...t, id: 't' + i }));
const def = (x) => ({ id: 'sh:a', name: 'A', kind: 'effect', params: [], glsl: 'vec4 effect(vec2 uv) { return src(uv); }', ...x });
const proj = (clips, shaders = []) => ({ ...EMPTY_PROJECT, tracks: T, clips, shaders: Object.fromEntries(shaders.map((s) => [s.id, s])) });
const clip = (kind, track, start, dur, x = {}) => newClip(kind, track, start, dur, x);
const media = [{ name: 'v.mp4', kind: 'video', duration: 10, fps: 30, width: 100, height: 100 }, { name: 'p.png', kind: 'image', width: 100, height: 100 }];

test('error lines count in the text the person wrote', () => {
  const d = def({ common: 'float a;\nfloat b;', buffers: [{ name: 'buf', glsl: 'vec4 buffer(vec2 uv) { return src(uv); }' }], glsl: '\n\nvec4 effect(vec2 uv) { return tex(buf, uv); }' });
  const parts = L.source.shaderParts(d);
  assert.deepEqual(parts.map((p) => p.name), ['buf', 'main']);
  const line = (p, text) => p.source.split('\n').findIndex((l) => l.includes(text)) + 1;
  const err = (p, at) => L.source.shaderErrors(p, 'effect', `ERROR: 0:${at}: 'x' : wrong`)[0];
  assert.deepEqual([err(parts[1], line(parts[1], 'float b;')).part, err(parts[1], line(parts[1], 'float b;')).line], ['common', 2]);
  assert.deepEqual([err(parts[1], line(parts[1], 'vec4 effect(vec2 uv) {')).part, err(parts[1], line(parts[1], 'vec4 effect(vec2 uv) {')).line], ['main', 3]);
  assert.match(parts[1].source, /tex\(in_buf, uv\)/);
});

test('names used twice and too many values are said before compiling', () => {
  const p = (key, type = 'float') => ({ key, label: key, type, def: 0 });
  assert.match(L.source.shaderSetupErrors(def({ params: [p('a'), p('a')] }))[0].message, /"a" is there twice/);
  assert.match(L.source.shaderSetupErrors(def({ params: Array.from({ length: 22 }, (_, i) => p('c' + i, 'color')) }))[0].message, /66 values/);
  assert.deepEqual(L.source.shaderSetupErrors(def({})), []);
});

test('one lookup for built-in effects and the project\'s own', () => {
  const p = proj([], [def({ params: [{ key: 'c', label: 'Color', type: 'color', def: [1, 0.5, 0] }, { key: 'n', label: 'N', type: 'choice', options: ['a', 'b', 'c'], def: 1 }] })]);
  assert.equal(L.defs.effectDef(p, 'blur').name, 'Blur');
  const mine = L.defs.effectDef(p, 'sh:a');
  assert.deepEqual([mine.name, mine.params.map((x) => [x.key, x.min, x.max, x.def])], ['A', [['c_r', 0, 1, 1], ['c_g', 0, 1, 0.5], ['c_b', 0, 1, 0], ['n', 0, 2, 1]]]);
  assert.equal(L.defs.transitionDef(p, 'sh:a'), undefined);
  assert.equal(L.defs.effectDef(p, 'sh:gone'), undefined);
});

test('videos only a shader reads are decoded while it reads them', () => {
  const v = clip('video', 't2', 2, 1, { media: 'v.mp4', disabled: true });
  const user = clip('image', 't1', 0, 5, { media: 'p.png', effects: [{ id: 'sh:a', params: {}, inputs: { pic: { clip: v.id }, file: { media: 'v.mp4', time: 1 } } }] });
  const p = proj([user, v], [def({ inputs: [{ key: 'pic', label: 'P', from: 'clip' }] })]);
  const list = L.inputs.decodeList(p, media).filter((x) => x.input);
  const read = list.find((x) => x.clip.id === v.id), file = list.find((x) => x.clip.id !== v.id);
  assert.deepEqual([read.from, read.to], [0, 5]);
  assert.deepEqual([0, 2.5, 4].map((t) => +L.inputs.holdAt(t, read.hold).toFixed(3)), [2, 2.5, 3]);
  assert.deepEqual([file.clip.media, file.clip.in, file.from, file.to, file.clip.volume], ['v.mp4', 1, 0, 5, 0]);
  // Shown by itself for a while: decoded once at any moment.
  const both = L.inputs.decodeList(proj([user, { ...v, disabled: false }]), media).filter((x) => x.clip.id === v.id).sort((a, b) => a.from - b.from);
  assert.deepEqual(both.map((x) => [x.from, x.to, !!x.input]), [[0, 2, true], [2, 3, false], [3, 5, true]]);
  // Nothing read: the very list there was.
  const plain = proj([clip('video', 't1', 0, 2, { media: 'v.mp4' })]);
  assert.equal(L.inputs.decodeList(plain, media), L.compose.timing(plain).shown);
});

test('clips that read each other, and themselves, end', () => {
  const a = clip('image', 't1', 0, 2, { media: 'p.png' }), b = clip('video', 't2', 0, 2, { media: 'v.mp4' });
  a.effects = [{ id: 'sh:a', params: {}, inputs: { x: { clip: b.id }, y: { clip: a.id } } }];
  b.effects = [{ id: 'sh:a', params: {}, inputs: { x: { clip: a.id } } }];
  assert.ok(L.inputs.decodeList(proj([a, b]), media).length < 10);
});

test('a matte file runs with the clip\'s own source', () => {
  const c = clip('video', 't1', 1, 2, { media: 'v.mp4', matteMedia: 'v.mp4', reverse: true });
  const m = L.inputs.matteClip(c);
  for (const t of [0, 0.7, 1.9]) assert.equal(L.anim.sourceTimeAt(m, t), L.anim.sourceTimeAt(c, t));
  assert.ok(L.inputs.decodeList(proj([c]), media).some((x) => x.clip === m && x.input));
});

test('the window of a transition by its align, the same everywhere', () => {
  const { transitionSpan, transitionPads, visibleAt, maxTransitionDur, tidyProject } = L.project;
  assert.deepEqual([undefined, 0, 1, 0.25].map((align) => transitionSpan({ dur: 1, align })), [{ before: 0.5, after: 0.5 }, { before: 0, after: 1 }, { before: 1, after: 0 }, { before: 0.25, after: 0.75 }]);
  for (const align of [undefined, 0, 0.25, 1]) {
    const a = clip('image', 't1', 0, 2), b = clip('image', 't1', 2, 2, { transition: { id: 'dissolve', dur: 1, align } });
    const p = proj([a, b]), all = L.compose.timing(p).all, s = transitionSpan({ dur: 1, align });
    assert.deepEqual([all.find((x) => x.clip.id === a.id).to, all.find((x) => x.clip.id === b.id).from], [2 + s.after, 2 - s.before]);
    assert.deepEqual([transitionPads(p, a).after, transitionPads(p, b).before], [s.after, s.before]);
    for (let t = 0.02; t < 4; t += 0.07) assert.equal(visibleAt(p, t).length, t >= 2 - s.before && t < 2 + s.after ? 2 : 1, `align ${align} at ${t}`);
  }
  // Off the middle it can't run past the clip it lies on.
  const p = proj([clip('image', 't1', 0, 0.5), clip('image', 't1', 0.5, 4, { transition: { id: 'dissolve', dur: 2, align: 1 } })]);
  assert.equal(maxTransitionDur(p, p.clips[1]), 0.5);
  assert.equal(tidyProject(p).clips[1].transition.dur, 0.5);
});

test('keyframes reach into lists and stay with their effect', () => {
  const { setPath, withEffects, dropKeyframes } = L.anim;
  const c = clip('image', 't1', 0, 2, { effects: [{ id: 'a', params: { k: 1 } }, { id: 'b', params: {} }], transition: null });
  const next = setPath(c, 'effects.1.params.k', 3);
  assert.deepEqual([Array.isArray(next.effects), next.effects[1].params.k, next.effects[0] === c.effects[0], c.effects[1].params.k], [true, 3, true, undefined]);
  assert.deepEqual(setPath(c, 'effects.5.params.k', 3), c, 'no effect there: nothing changes');
  assert.equal(setPath(c, 'transition.params.k', 3).transition, null);
  const key = [{ t: 0, v: 1, ease: 'linear' }], kf = { 'effects.0.params.k': key, 'effects.1.params.k': [], opacity: key };
  assert.deepEqual(withEffects({ ...c, kf }, [1, { id: 'n', params: {} }, 0]), { effects: [c.effects[1], { id: 'n', params: {} }, c.effects[0]], kf: { opacity: key, 'effects.0.params.k': [], 'effects.2.params.k': key } });
  assert.deepEqual(withEffects({ ...c, kf }, [1]).kf, { opacity: key, 'effects.0.params.k': [] });
  assert.deepEqual(Object.keys(dropKeyframes(kf, 'effects.1')), ['effects.0.params.k', 'opacity']);
});

test('an echo asks for the frames before it, never from before its clip', () => {
  const echo = def({ inputs: [{ key: 'last', label: 'L', from: 'previous' }], runup: 5 });
  const c = clip('image', 't1', 1, 2, { effects: [{ id: 'sh:a', params: {} }] }), p = proj([c], [echo]), n = (t) => L.compose.runupFrames(p, t);
  assert.deepEqual([0.5, 1, 1 + 2 / 30, 2, 3.5].map(n), [0, 0, 2, 5, 0]);
  assert.deepEqual(L.compose.runupTimes(p, 1 + 2 / 30).map((t) => Math.round(t * 30)), [30, 31]);
  assert.equal(L.compose.runupFrames(proj([c], [def({})]), 2), 0);
});
