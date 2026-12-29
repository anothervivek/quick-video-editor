// Time keyframes (docs/FX.md): the map, turning them on and off, splitting, trimming, slipping and tidying.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fresh, load } from './timeline-load.mjs';
import { problems, random } from './timeline-invariants.mjs';

const { anim: A, project: P, remap: R, frames: F, trim, timeline: TL, compound } = await load();
const near = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} is not ${b}`);
const KEYS = [{ t: 0, v: 2, ease: 'linear' }, { t: 1, v: 4, ease: 'hold' }, { t: 1.5, v: 5, ease: 'inout' }, { t: 3, v: 1, ease: 'custom', bez: [0.34, 1.2, 0.64, 1] }, { t: 4, v: 3, ease: 'in' }];
const clip = (keys = KEYS, extra = {}) => P.newClip('video', 'M', 1, 4, { id: 'c', media: 'a.mp4', kf: { time: keys }, ...extra });
/** Same picture at the same timeline time in both edits, over [t0, t1). */
function same(before, after, t0, t1, what, eps = 1e-5) {
  const at = (list, t) => { const c = list.find((x) => t >= x.start - 1e-9 && t < P.clipEnd(x) - 1e-9); return c && A.sourceTimeAt(c, t - c.start); };
  for (let t = t0; t < t1 - 1e-6; t += 1 / 60) near(at(after, t) ?? -1, at(before, t) ?? -1, eps, `${what} at ${t.toFixed(3)}`);
}

test('keys give the source time; speed, curve, reverse and freeze do not count', () => {
  const c = clip(KEYS, { speed: 3, reverse: true, freeze: true, curve: [{ x: 0, y: 1 }, { x: 1, y: 5 }], in: 6, out: 10 });
  assert.equal(P.clipDur(c), 4);
  for (const [t, v] of [[0, 2], [0.5, 3], [1.2, 4], [1.5, 5], [2.25, 3], [3, 1], [4, 3]]) near(A.sourceTimeAt(c, t), v, 1e-9, `at ${t}`);
  near(A.speedAt(c, 0.5), 2, 1e-6, 'speed');
  near(A.speedAt(c, 1.2), 0, 1e-9, 'held');
  assert.ok(A.speedAt(c, 2.2) < -2);
  assert.equal(A.applyKeyframes(c, 1).time, undefined);
  assert.equal(P.avgSpeed(c), 1);
  assert.equal(P.srcSpan(c, 2), 2);
  assert.ok(P.soundless(c));
  assert.ok(!P.remapped({ ...c, kind: 'audio' }));
});

test('outside the clip it goes on at the speed of its edge, inside it holds past the keys', () => {
  const run = clip([{ t: 0, v: 2, ease: 'linear' }, { t: 4, v: 10, ease: 'linear' }]);
  near(A.sourceTimeAt(run, -0.5), 1, 1e-6, 'before');
  near(A.sourceTimeAt(run, 4.5), 11, 1e-6, 'after');
  assert.equal(A.sourceTimeAt(run, -5), 0);
  const short = clip([{ t: 1, v: 2, ease: 'linear' }, { t: 3, v: 6, ease: 'linear' }]);
  assert.equal(A.sourceTimeAt(short, 0), 2);
  assert.equal(A.sourceTimeAt(short, 3.9), 6);
  assert.equal(A.sourceTimeAt(short, 4.2), 6);
});

test('turning it on keeps the picture and the length, whatever the clip did before', () => {
  const curve = [{ x: 0, y: 0.5 }, { x: 0.4, y: 3 }, { x: 1, y: 0.7 }];
  const spike = [{ x: 0, y: 1 }, { x: 0.45, y: 8 }, { x: 0.55, y: 0.2 }, { x: 1, y: 1 }];
  for (const extra of [{}, { speed: 0.4 }, { speed: 2, reverse: true }, { freeze: true }, { curve }, { curve, reverse: true }, { curve: spike }]) {
    const c = P.newClip('video', 'M', 1, 4, { media: 'a.mp4', in: 2, out: 7, ...extra }), on = R.remapOn(c), what = JSON.stringify(extra);
    near(P.clipDur(on), P.clipDur(c), 1e-9, what);
    assert.equal(on.in, 0);
    for (let t = 0; t <= P.clipDur(c); t += 0.01) near(A.sourceTimeAt(on, t), A.sourceTimeAt(c, t), 0.004, `${what} at ${t}`);
    assert.ok(on.kf.time.length <= 40, `${what}: ${on.kf.time.length} keys`);
    if (!extra.curve) {
      const off = R.remapOff(on);
      near(P.clipDur(off), P.clipDur(c), 1e-9, `${what} off`);
      for (let t = 0; t <= P.clipDur(c); t += 0.1) near(A.sourceTimeAt(off, t), A.sourceTimeAt(c, t), 1e-6, `${what} off at ${t}`);
      assert.ok(!off.kf.time);
    }
  }
});

test('a key added on the way changes nothing', () => {
  for (const ease of ['linear', 'in', 'out', 'inout', 'hold', 'custom']) for (const at of [0.2, 1, 1.7]) {
    const keys = [{ t: 0, v: 1, ease, ...(ease === 'custom' ? { bez: [0.2, 0.9, 0.7, -0.2] } : {}) }, { t: 2, v: 5, ease: 'linear' }];
    const more = R.insertKey(keys, at);
    assert.ok(more.some((k) => k.t === at));
    for (let t = 0; t <= 2; t += 0.013) near(A.keyframeValue(more, t), A.keyframeValue(keys, t), 1e-4, `${ease} cut at ${at}, t ${t}`);
  }
});

test('hold and play from the playhead', () => {
  const c = clip();
  const hold = R.playFrom(c, 0.5, 0);
  same([c], [hold], 1, 1.5, 'before the hold');
  assert.equal(A.sourceTimeAt(hold, 3), 3);
  const back = R.playFrom(c, 0.5, -1, 20);
  near(A.sourceTimeAt(back, 1.5), 2, 1e-9, 'backwards');
  const start = R.playFrom(R.remapOn(P.newClip('video', 'M', 0, 4, { media: 'a.mp4', in: 1, out: 5 })), 1, -1, 20);
  near(A.sourceTimeAt(start, 2.5), 0.5, 1e-9, 'towards the first frame');
  assert.equal(A.sourceTimeAt(start, 3.5), 0); // reached it: holds
  assert.equal(A.sourceTimeAt(R.playFrom(c, 1, 8, 6), 3), 6);
});

test('both halves of a split show what the whole showed', () => {
  for (const at of [0.3, 1.2, 1.5, 2.1, 3.4]) {
    const c = clip(), [l, r] = A.splitClip(c, at, 'r');
    near(P.clipDur(l) + P.clipDur(r), 4, 1e-9, 'length');
    assert.equal(l.in, 0); assert.equal(r.in, 0);
    same([c], [l, r], 1, 5, `cut at ${at}`);
  }
});

test('trimming either edge leaves the picture where it is, with no end of the source in the way', async () => {
  const t = await fresh();
  const c = clip();
  t.put(c);
  const p = t.get().project;
  same([c], [TL.trimClip(c, 'l', 2.2)], 2.2, 5, 'left in');
  same([c], [TL.trimClip(c, 'l', 0.2)], 1, 5, 'left out');
  same([c], [TL.trimClip(c, 'r', 3)], 1, 3, 'right in');
  same([c], [TL.trimClip(c, 'r', 9)], 1, 5, 'right out');
  assert.equal(TL.trimRange(p, c, 'r').hi, Infinity);
  assert.equal(TL.trimRange(p, c, 'l').lo, 0);
  // Ripple: the start stays, so the picture moves with what was cut off.
  const r = TL.rippleTrim(p, c, 'l', 2).clips[0];
  assert.equal(r.start, 1);
  near(A.sourceTimeAt(r, 0.5), A.sourceTimeAt(c, 1.5), 1e-9, 'ripple');
});

test('slip, roll and slide', async () => {
  const t = await fresh();
  const c = clip(), next = t.video('n', 5, 3, 6);
  t.put(c, next);
  const p = t.get().project, { from, to } = A.sourceSpan(c);
  assert.deepEqual(trim.slipRange(c), { lo: -from, hi: 20 - to });
  const s = trim.slipEdit(p, c, 1.5).clips[0];
  near(A.sourceTimeAt(s, 2.2), A.sourceTimeAt(c, 2.2) + 1.5, 1e-9, 'slip');
  assert.equal(P.clipDur(s), 4);
  const rolled = trim.rollEdit(p, c, next, 4);
  assert.equal(P.clipDur(rolled.clips[0]), 3);
  same([c], [rolled.clips[0]], 1, 4, 'roll');
  const slid = trim.slideEdit(p, next, 1);
  assert.equal(P.clipDur(slid.clips[0]), 5);
  same([c], [slid.clips[0]], 1, 5, 'slide');
});

test('text over a clip stays on its picture when the head is cut off', async () => {
  const t = await fresh();
  const c = clip();
  t.put(c, t.text('T1', 4, 1));
  const p = TL.trimClips(t.get().project, new Set(['c']), 'l', 2, true);
  assert.equal(p.clips.find((x) => x.id === 'T1').start, 3);
});

test('files: put in one form, kept, and none on other clips', () => {
  const raw = { canvas: { fps: 30 }, tracks: [{ id: 'M', type: 'media' }, { id: 'A', type: 'audio' }], clips: [clip(KEYS, { in: 6, out: 10, speed: 2, reverse: true })] };
  const p = P.normalizeProject(structuredClone(raw)), c = p.clips[0];
  assert.deepEqual([c.in, c.out, c.speed, c.reverse], [0, 4, 1, false]);
  assert.deepEqual(P.normalizeProject(structuredClone(p)).clips, p.clips);
  assert.equal(P.tidyProject(p), p);
});

test('inside a compound clip it is cut like any other', () => {
  const c = clip(KEYS, { start: 0 });
  const box = P.newClip('compound', 'M', 2, 2, { id: 'b', nest: 'n', in: 1, out: 3 });
  const p = { ...P.EMPTY_PROJECT, tracks: [{ id: 'M', type: 'media' }], clips: [box], compounds: { n: { id: 'n', name: 'n', tracks: [{ id: 'M', type: 'media' }], clips: [c] } } };
  const [v] = compound.flattenProject(p).clips;
  assert.equal(P.clipDur(v), 2);
  for (let t = 0; t < 2; t += 0.05) near(A.sourceTimeAt(v, t), A.sourceTimeAt(c, t + 1), 1e-9, `at ${t}`);
});

test('localTimeOf finds a moment again', () => {
  const c = clip();
  for (const src of [2.5, 3.9, 1.2]) near(A.sourceTimeAt(c, A.localTimeOf(c, src)), src, 0.02, `source ${src}`);
});

test('random edits keep the edit whole and the picture in place', async () => {
  const r = random(11);
  for (let n = 0; n < 60; n++) {
    const t = await fresh();
    let at = 0;
    const clips = Array.from({ length: 4 }, (_, i) => {
      const dur = (20 + r.int(60)) / 30, keys = Array.from({ length: 2 + r.int(4) }, (_, k) => ({ t: (k * dur) / 3, v: r.between(0, 20), ease: r.pick(['linear', 'in', 'inout', 'hold']) }));
      const c = P.newClip('video', 'M', at, dur, { id: 'k' + i, media: 'a.mp4', kf: { time: keys } });
      at += dur;
      return c;
    });
    t.put(...clips);
    for (let i = 0; i < 12; i++) {
      const before = t.clips(), c = r.pick(before), cut = Math.round(r.between(c.start, P.clipEnd(c)) * 30) / 30;
      const what = r.pick(['split', 'trim', 'roll', 'slip', 'copy']);
      t.set({ selection: [c.id], time: cut });
      if (what === 'split') { t.editor.setProject((p) => TL.splitClipsAt(p, new Set([c.id]), cut).p); same(before, t.clips(), 0, Math.max(...before.map(P.clipEnd)), 'split'); }
      else if (what === 'trim') t.editor.setProject((p) => { const side = r.pick(['l', 'r']), g = TL.trimRange(p, c, side); return TL.trimClips(p, new Set([c.id]), side, Math.max(g.lo, Math.min(g.hi, cut))); });
      else if (what === 'roll') t.trim.rollCutBy(c.id, 'r', r.int(9) / 30);
      else if (what === 'slip') t.trim.slipBy(c.id, r.between(-3, 3));
      else t.actions.duplicateClips([c.id]);
      assert.deepEqual(problems(t), [], `${what} (run ${n}, step ${i})`);
    }
  }
});

test('frames in any order: every wanted one is in its run, memory stays bounded', () => {
  const r = random(3);
  const back = Array.from({ length: 200 }, (_, i) => 300 - i), hold = Array(50).fill(7);
  const wild = Array.from({ length: 300 }, () => r.int(400)), up = Array.from({ length: 400 }, (_, i) => i * 4);
  for (const want of [back, hold, wild, up, [...up, ...back, ...hold, ...wild], [5]]) {
    const runs = F.planRuns(want, 25);
    let i = 0;
    for (const run of runs) {
      assert.equal(run.a, i);
      for (; i <= run.b; i++) {
        assert.ok(want[i] >= run.lo && want[i] <= run.hi);
        if (run.keep) assert.ok(run.keep.has(want[i])); else assert.ok(i === run.a || want[i] >= want[i - 1]);
      }
      assert.ok(!run.keep || run.keep.size <= 25);
    }
    assert.equal(i, want.length);
  }
  assert.equal(F.planRuns(up, 25).length, 1); // forwards is one read
  assert.equal(F.planRuns(back, 25).length, 8);
});
