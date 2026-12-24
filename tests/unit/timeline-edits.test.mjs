// The edits the timeline offers, one behaviour at a time.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fresh } from './timeline-load.mjs';
import { problems } from './timeline-invariants.mjs';

const near = (a, b, what = '') => assert.ok(Math.abs(a - b) < 1e-6, `${what} ${a} should be ${b}`);
const ends = (t, id) => { const c = t.clip(id); return [c.start, t.P.clipEnd(c)]; };

test('split keeps both halves on the source, linked to the right half', async () => {
  const t = await fresh();
  t.put(t.video('v', 0, 2, 8, { fadeIn: 1, fadeOut: 1 }), t.text('early', 1, 1, { linkedTo: 'v' }), t.text('late', 4, 1, { linkedTo: 'v' }));
  t.actions.seek(3);
  t.actions.select(['v']);
  t.actions.splitAtPlayhead();
  const [l, r] = t.on('M');
  assert.deepEqual([l.in, l.out, r.in, r.out, r.start], [2, 5, 5, 8, 3]);
  assert.deepEqual([l.fadeIn, l.fadeOut, r.fadeIn, r.fadeOut], [1, 0, 0, 1]);
  assert.equal(t.clip('early').linkedTo, l.id);
  assert.equal(t.clip('late').linkedTo, r.id);
  assert.deepEqual(t.get().selection, [r.id]);
});

test('split respects locked tracks and does nothing at an edge', async () => {
  const t = await fresh();
  t.put(t.video('v', 0, 0, 4), t.text('x', 0, 4));
  t.tracks.setTrackLocked('T', true);
  t.actions.seek(2);
  t.timeline.splitAll();
  assert.equal(t.on('M').length, 2);
  assert.equal(t.on('T').length, 1);
  const p = t.get().project;
  t.actions.splitAtPlayhead(); // on the new cut
  assert.equal(t.get().project, p);
});

test('split halves of a speed curve are as long as the whole, forwards and reversed', async () => {
  for (const reverse of [false, true]) {
    const t = await fresh();
    t.put(t.video('v', 0, 1, 11, { reverse, curve: [{ x: 0, y: 0.5 }, { x: 0.4, y: 4 }, { x: 1, y: 1 }] }));
    const [, end] = ends(t, 'v');
    const at = 3;
    const src = t.anim.sourceTimeAt(t.clip('v'), at);
    t.actions.seek(at);
    t.actions.splitAtPlayhead();
    const [l, r] = t.on('M');
    near(t.P.clipEnd(l), at, 'left half');
    assert.ok(Math.abs(t.P.clipEnd(r) - end) < 1e-3, `right half ends at ${t.P.clipEnd(r)}, was ${end}`);
    assert.ok(Math.abs((reverse ? l.in : l.out) - src) < 0.02, 'cut on the frame that was showing');
  }
});

test('trims stop at the media, the neighbours and one frame', async () => {
  const t = await fresh();
  t.put(t.video('a', 0, 0, 2), t.video('b', 3, 1, 4), t.video('c', 8, 18, 20));
  const p = t.get().project;
  const range = (id, side) => { const { lo, hi } = t.timeline.trimRange(p, t.clip(id), side); return [lo, hi].map((x) => Math.round(x * 1000) / 1000); };
  assert.deepEqual(range('b', 'l'), [2, 5.967]);
  assert.deepEqual(range('b', 'r'), [3.033, 8]);
  assert.deepEqual(range('c', 'r'), [8.033, 10]); // end of the file
  assert.deepEqual(range('a', 'l'), [0, 1.967]);
});

test('a trim range is never upside down, even past the end of the media or under a frame', async () => {
  const t = await fresh();
  t.put(t.video('over', 0, 19, 25), t.video('tiny', 10, 1, 1.01));
  for (const id of ['over', 'tiny']) for (const side of ['l', 'r']) {
    const { lo, hi } = t.timeline.trimRange(t.get().project, t.clip(id), side);
    assert.ok(lo <= hi, `${id} ${side}: ${lo}..${hi}`);
  }
});

test('ripple trim moves what follows; roll, slip and slide keep the length', async () => {
  const t = await fresh();
  t.put(t.video('a', 0, 2, 6), t.video('b', 4, 2, 6), t.video('c', 8, 2, 6));
  const p0 = t.get().project;
  const total = () => t.P.projectDuration(t.get().project);
  t.trim.rippleTrimBy('b', 'r', -1);
  assert.deepEqual(ends(t, 'c'), [7, 11]);
  t.editor.undo();
  t.trim.rippleTrimBy('b', 'l', 1);
  assert.deepEqual([t.clip('b').start, t.clip('b').in, t.clip('c').start], [4, 3, 7]);
  t.editor.undo();
  assert.equal(t.get().project, p0);
  t.trim.rollCutBy('b', 'l', 1);
  assert.deepEqual([ends(t, 'a')[1], t.clip('b').start, t.clip('b').in, total()], [5, 5, 3, 12]);
  t.editor.undo();
  t.trim.slipBy('b', 1);
  assert.deepEqual([t.clip('b').in, t.clip('b').out, t.clip('b').start], [3, 7, 4]);
  t.editor.undo();
  t.trim.slideBy('b', 1);
  assert.deepEqual([ends(t, 'a')[1], ...ends(t, 'b'), t.clip('c').start, total()], [5, 5, 9, 9, 12]);
  assert.deepEqual(problems(t), []);
});

test('ripple delete closes the gap and brings overlays along', async () => {
  const t = await fresh();
  t.put(t.video('a', 0, 0, 2), t.video('b', 2, 0, 3), t.video('c', 5, 0, 2), t.text('x1', 5, 1), t.text('x2', 6, 1));
  t.timeline.removeClips(['b'], true);
  assert.equal(t.clip('c').start, 2);
  // Captions side by side move together: neither blocks the other.
  assert.deepEqual([t.clip('x1').start, t.clip('x2').start], [2, 3]);
});

test('sound detached from a clip stays in sync when the clip moves or is trimmed', async () => {
  const t = await fresh();
  t.put(t.video('v', 0, 2, 8), t.P.newClip('audio', 'A', 0, 1, { id: 's', media: 'a.mp4', in: 2, out: 8, linkedTo: 'v' }));
  const p0 = t.get().project;
  t.editor.setProject((p) => t.timeline.dropClips(p, new Set(['v']), 3));
  assert.equal(t.clip('s').start, 3);
  t.editor.undo();
  t.editor.setProject((p) => t.timeline.trimClips(p, new Set(['v']), 'l', 1));
  assert.deepEqual([t.clip('s').start, t.clip('s').in, t.clip('s').out], [1, 3, 8]);
  t.editor.undo();
  assert.equal(t.get().project, p0);
  t.set({ linkage: false });
  t.editor.setProject((p) => t.timeline.dropClips(p, new Set(['v']), 3));
  assert.equal(t.clip('s').start, 0);
});

test('deleting a clip clears links to it and transitions that lost their cut', async () => {
  const t = await fresh();
  t.put(t.video('a', 0, 0, 2), t.video('b', 2, 0, 2, { transition: { id: 'dissolve', dur: 1 } }), t.text('x', 0, 1, { linkedTo: 'a' }));
  t.timeline.removeClips(['a']);
  assert.equal(t.clip('b').transition, null);
  assert.equal(t.clip('x').linkedTo, undefined);
});

test('transitions shrink with their clips', async () => {
  const t = await fresh();
  t.put(t.video('a', 0, 0, 3), t.video('b', 3, 0, 3));
  t.timeline.setTransition('b', 'dissolve', 2);
  t.actions.select(['b']);
  t.timeline.setSpeed(4);
  assert.ok(t.clip('b').transition.dur <= t.P.clipDur(t.clip('b')) + 1e-6);
});

test('trim to the playhead closes up only with the magnet on, and leaves locked tracks', async () => {
  const t = await fresh();
  t.put(t.video('a', 0, 0, 4), t.video('b', 4, 0, 4));
  t.actions.seek(1);
  t.actions.trimToPlayhead('start');
  assert.deepEqual([...ends(t, 'a'), t.clip('a').in, t.clip('b').start], [1, 4, 1, 4]);
  t.editor.undo();
  t.set({ ripple: true });
  t.actions.trimToPlayhead('start');
  assert.deepEqual([...ends(t, 'a'), t.clip('a').in, t.clip('b').start], [0, 3, 1, 3]);
  t.editor.undo();
  t.tracks.setTrackLocked('M', true);
  const p = t.get().project;
  t.actions.trimToPlayhead('end');
  assert.equal(t.get().project, p);
});

test('a freeze frame goes in at the playhead and overlays after it move along', async () => {
  const t = await fresh();
  t.put(t.video('a', 0, 0, 2), t.video('b', 2, 5, 9, { transition: { id: 'dissolve', dur: 0.5 } }), t.text('x', 5, 1));
  t.set({ ripple: true });
  t.actions.seek(4);
  t.timeline.freezeFrame();
  const list = t.on('M');
  assert.deepEqual(list.map((c) => [c.start, t.P.clipEnd(c), !!c.freeze]), [[0, 2, false], [2, 4, false], [4, 7, true], [7, 9, false]]);
  near(list[2].in, 7, 'frame');
  assert.equal(t.clip('x').start, 8);
  t.editor.undo();
  t.actions.seek(2);
  t.timeline.freezeFrame();
  const at = t.on('M');
  assert.ok(at[1].freeze && at[1].transition && !at[2].transition, 'the still takes over the cut');
  assert.deepEqual(problems(t), []);
});

test('copies are their own group and are not linked to the original', async () => {
  const t = await fresh();
  t.put(t.video('v', 0, 0, 2, { group: 'g1' }), t.text('x', 0, 2, { group: 'g1', linkedTo: 'v' }));
  t.actions.duplicateClips(['v', 'x']);
  const copies = t.clips().filter((c) => !['v', 'x'].includes(c.id));
  assert.equal(copies.length, 2);
  assert.equal(copies[0].group, copies[1].group);
  assert.notEqual(copies[0].group, 'g1');
  assert.equal(copies.find((c) => c.kind === 'text').linkedTo, copies.find((c) => c.kind === 'video').id);
});

test('paste lands at the playhead and never on a locked track or another clip', async () => {
  const t = await fresh();
  t.put(t.text('x', 0, 2));
  t.actions.select(['x']);
  t.timeline.copyClips();
  t.actions.seek(1);
  t.timeline.pasteClips();
  assert.equal(t.clips().length, 2);
  assert.deepEqual(problems(t), []);
  t.tracks.setTrackLocked('T', true);
  t.timeline.pasteClips(10);
  assert.equal(t.on('T').length, 1);
  assert.equal(t.clips().length, 3);
});

test('a compound clip can’t be pasted into itself', async () => {
  const t = await fresh();
  t.put(t.video('v', 0, 0, 2), t.video('w', 2, 0, 2));
  const id = t.compound.makeCompound(['v', 'w'], 'C');
  t.actions.select([id]);
  t.timeline.copyClips();
  assert.ok(t.compound.openCompound(id));
  const n = t.clips().length;
  t.timeline.pasteClips(6);
  assert.equal(t.clips().length, n);
  t.compound.closeCompound();
  assert.deepEqual(problems(t), []);
});

test('a drop next to other clips takes the nearest free place', async () => {
  const t = await fresh();
  t.put(t.video('a', 0, 0, 2), t.video('b', 2, 0, 2), t.video('c', 10, 0, 2), t.text('x', 0, 1), t.text('y', 12, 1));
  t.editor.setProject((p) => t.timeline.dropClips(p, new Set(['c']), -7)); // onto b
  assert.equal(t.clip('c').start, 4);
  t.editor.undo();
  // Several clips: they keep their spacing and stop short of what is in the way.
  t.editor.setProject((p) => t.timeline.dropClips(p, new Set(['c', 'y']), -7.5));
  assert.deepEqual([t.clip('c').start, t.clip('y').start], [4, 6]);
  assert.deepEqual(problems(t), []);
});

test('undo: a change to nothing is not a step, and a gesture that changed nothing keeps redo', async () => {
  const t = await fresh();
  t.put(t.video('a', 0, 0, 2));
  t.actions.updateClip('a', { opacity: 50 });
  t.editor.undo();
  assert.equal(t.get().future.length, 1);
  t.editor.pushHistory();
  t.editor.dropHistory();
  assert.equal(t.get().future.length, 1);
  t.editor.setProject((p) => p);
  assert.equal(t.get().past.length, 0);
  assert.equal(t.get().future.length, 1);
  t.editor.redo();
  assert.equal(t.clip('a').opacity, 50);
});

test('undo: a slider drag is one step, another slider is a second one', async () => {
  const t = await fresh();
  t.put(t.video('a', 0, 0, 2));
  for (let i = 1; i < 20; i++) t.actions.updateClip('a', { opacity: 100 - i }, 'opacity');
  for (let i = 1; i < 20; i++) t.actions.updateClip('a', { scale: 100 + i }, 'scale');
  assert.equal(t.get().past.length, 2);
  t.editor.undo();
  assert.deepEqual([t.clip('a').scale, t.clip('a').opacity], [100, 81]);
});

test('the playhead stays on frames and steps don’t drift', async () => {
  for (const fps of [23.976, 25, 29.97, 30, 60]) {
    const t = await fresh(fps);
    t.put(t.P.newClip('image', 'M', 0, 7200, { id: 'p', media: 'p.jpg' }));
    t.actions.seek(3600.0123);
    const from = Math.round(t.get().time * fps);
    for (let i = 0; i < 1000; i++) t.actions.stepFrames(1);
    assert.equal(t.get().time, (from + 1000) / fps);
    for (let i = 0; i < 1000; i++) t.actions.stepFrames(-1);
    assert.equal(t.get().time, from / fps);
  }
});

test('visible clips: one at a cut, both during a transition, none on hidden tracks', async () => {
  const t = await fresh(29.97);
  const f = (n) => n / 29.97;
  t.put(t.video('a', 0, 0, f(31)), t.video('b', f(31), 0, f(47)), t.video('c', f(78), 0, f(50), { transition: { id: 'dissolve', dur: f(10) } }), t.text('x', 0, 1));
  const at = (n) => t.P.visibleAt(t.get().project, f(n)).map((c) => c.id).join();
  assert.equal(at(29), 'a,x');
  assert.equal(at(30), 'a');
  for (let n = 31; n < 72; n++) assert.equal(at(n), 'b');
  assert.equal(at(75), 'b,c');
  assert.equal(at(79), 'b,c');
  assert.equal(at(90), 'c');
  assert.equal(at(500), '');
  t.editor.updateProject((p) => ({ ...p, tracks: p.tracks.map((x) => (x.id === 'M' ? { ...x, hidden: true } : x)) }));
  assert.equal(at(10), 'x');
});
