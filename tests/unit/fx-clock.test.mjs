// What runs by itself goes on over a cut (docs/FX.md): the clock of a split or trimmed clip, when the clips inside a
// compound clip show, and keyframes outside a clip.

import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './features-load.mjs';

const L = await load(`export * as project from './lib/project'; export * as timing from './lib/timing'; export * as inputs from './lib/inputs'; export * as compound from './lib/compound'; export * as anim from './lib/anim'; export * as actions from './lib/timeline-actions';`);
const { newClip, newTrack, EMPTY_PROJECT, clipDur, clipEnd, clockAt, normalizeProject } = L.project;
const splitClip = (...x) => { const [left, right] = L.anim.splitClip(...x); return { left, right }; }, { trimClip, splitClipsAt } = L.actions;
const T = [newTrack('effect', EMPTY_PROJECT), newTrack('media', EMPTY_PROJECT)].map((t, i) => ({ ...t, id: 't' + i }));
const clip = (kind, start, dur, x = {}) => newClip(kind, kind === 'effect' ? 't0' : 't1', start, dur, x);
const proj = (clips, more = {}) => ({ ...EMPTY_PROJECT, tracks: T, clips, ...more });
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a}, expected ${b}`);
const gen = (start, dur, x) => clip('shader', start, dur, { effect: { id: 'sh:a', params: {} }, ...x });

/** The piece says the same as the whole clip at every moment it covers. */
function same(whole, piece, what) {
  for (let i = 0; i <= 10; i++) {
    const t = piece.start + (clipDur(piece) * i) / 10, a = clockAt(whole, t - whole.start), b = clockAt(piece, t - piece.start);
    near(b.time, a.time, what + ' time'); near(b.progress, a.progress, what + ' progress'); near(b.span, a.span, what + ' span');
  }
}

test('pieces of a clip keep its time, progress and noise', () => {
  const kinds = [gen(1, 6), clip('effect', 1, 6, { effect: { id: 'shake', params: {} } }), clip('image', 1, 6, { media: 'p.png', effects: [{ id: 'shake', params: {} }] }), clip('image', 1, 6, { media: 'p.png', anim: { loop: { id: 'x' } } })];
  for (const c of kinds) {
    const { left, right } = splitClip(c, 2, 'r'), two = splitClip(right, 1.5, 'r2');
    for (const [p, n] of [[left, 'left'], [right, 'right'], [two.left, 'middle'], [two.right, 'end']]) { same(c, p, `${c.kind} ${n}`); assert.equal(p.clock.id, c.id); }
    same(c, trimClip(c, 'l', 3), c.kind + ' head cut off');
    same(c, trimClip(right, 'l', 2), c.kind + ' head pulled out');
    same(c, trimClip(left, 'r', 2), c.kind + ' end cut off');
    same(c, trimClip(left, 'r', 5), c.kind + ' end pulled out');
  }
  // The end of a whole clip is the end of its look, as it always was.
  assert.equal(trimClip(kinds[0], 'r', 3).clock, undefined);
});

test('clips where nothing runs by itself have no clock, and files keep it', () => {
  const { left, right } = splitClip(clip('image', 0, 4, { media: 'p.png' }), 1, 'r');
  assert.deepEqual([left.clock, right.clock], [undefined, undefined]);
  const g = splitClip(gen(0, 4), 1, 'r').right;
  const back = normalizeProject(JSON.parse(JSON.stringify(proj([g, gen(9, 1, { id: 'plain' })]))));
  assert.deepEqual(back.clips.find((c) => c.id === 'r').clock, g.clock);
  assert.ok(!('clock' in back.clips.find((c) => c.id === 'plain')));
  assert.deepEqual(normalizeProject(proj([{ ...g, clock: { at: -3, after: 'x' } }])).clips[0].clock, { at: 0, after: 0, id: 'r' });
});

const nest = (clips) => ({ n1: { id: 'n1', name: 'N', tracks: T, clips } });
const box = (start, from, to, x = {}) => clip('compound', start, to - from, { nest: 'n1', in: from, out: to, ...x });

test('a compound clip shows its clips whole, also the ones its window cuts', () => {
  const inner = gen(0, 10, { id: 'g' });
  const p = proj([box(0, 4, 8, { id: 'b' })], { compounds: nest([inner]) });
  const [x] = L.inputs.pictures(p);
  assert.deepEqual([x.clip.id, x.from, x.to, x.clip.start], ['b>g', 0, 4, -4]);
  same({ ...inner, start: -4 }, L.compound.expandCompound(p, p.clips[0])[0], 'cut by the window');
  // The compound clip itself cut: the same noise inside.
  const { p: cut } = splitClipsAt(p, new Set(['b']), 2);
  const ids = cut.clips.map((c) => L.compound.compoundView(cut, c).clips[0]).map((c) => c.clock?.id ?? c.id);
  assert.deepEqual(ids, ['b>g', 'b>g']);
});

test('a compound clip plays on in its transitions, and stands only where nothing is', () => {
  const tr = { transition: { id: 'fade', dur: 2 } };
  const shows = (from, to, clips) => {
    const p = proj([clip('image', 0, 4, { media: 'p.png' }), box(4, from, to, { id: 'b', ...tr }), clip('image', 4 + to - from, 4, { media: 'p.png', ...tr })], { compounds: nest(clips) });
    return L.inputs.pictures(p).filter((x) => x.clip.id.startsWith('b>')).map((x) => [x.clip.id.slice(2), x.from, x.to]).sort((a, b) => a[1] - b[1]);
  };
  const g = (id, s, d) => gen(s, d, { id });
  assert.deepEqual(shows(2, 6, [g('a', 0, 10)]), [['a', 3, 9]], 'material on both sides');
  assert.deepEqual(shows(2, 6, [g('a', 0, 2), g('b', 2, 4), g('c', 6, 4)]), [['a', 3, 4], ['b', 4, 8], ['c', 8, 9]], 'other clips there');
  assert.deepEqual(shows(0, 4, [g('a', 0, 4)]), [['a', 3, 9]], 'nothing there: the clip goes on');
  assert.deepEqual(shows(0.5, 4, [g('a', 0, 2), g('b', 2, 2)]).map((x) => x[0]), ['a', 'b']);
});

test('keyframes outside a clip stay through every edit', () => {
  const key = (t, v) => ({ t, v, ease: 'linear' });
  const c = clip('image', 2, 4, { id: 'c', media: 'p.png', kf: { x: [key(-1, 0), key(5, 6)] } });
  const at = (k, t) => L.anim.applyKeyframes(k, t - k.start).x;
  const { left, right } = splitClip(c, 1, 'r');
  for (const k of [left, right, trimClip(c, 'l', 4), trimClip(c, 'r', 3), normalizeProject(proj([c])).clips[0]]) {
    assert.equal(k.kf.x.length, 2);
    for (const t of [1, 1.5, 3, 5, 6.5, 7]) near(at(k, t), t - 1, `at ${t}`);
  }
  const p = proj([box(0, 1, 3, { id: 'b' })], { compounds: nest([{ ...c, start: 0 }]) });
  for (const k of [L.compound.expandCompound(p, p.clips[0])[0], L.compound.compoundView(p, p.clips[0]).clips[0]]) near(at(k, 1), 3, 'inside a compound');
});
