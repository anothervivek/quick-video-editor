// Cutting silences, filler words, scenes and transcript words: speech never starts on
// a frame, but the cuts must, or the next clip can't be placed against them.

import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './timeline-load.mjs';

const { smart, ripple, project, editor: store } = await load();
const { EMPTY_PROJECT, newClip, newTrack, clipDur, clipEnd } = project;

const RANGES = [{ t0: 3.19, t1: 4.9655 }, { t0: 7.894, t1: 9.6894 }, { t0: 10.001, t1: 10.0912 }];
const CASES = [24, 25, 30000 / 1001, 30, 60].flatMap((fps) => [1, 2, 1.37].map((speed) => ({ fps, speed })));

/** A 12 s talking clip starting on frame 7, and a photo right after it. */
function edit({ fps, speed }) {
  const p = { ...EMPTY_PROJECT, canvas: { ...EMPTY_PROJECT.canvas, fps } };
  const main = { ...newTrack('media', p), id: 'main' }, start = 7 / fps, dur = Math.round(12 * fps / speed) / fps;
  const talk = { ...newClip('video', 'main', start, dur * speed, { media: 'talk.mp4' }), id: 'talk', speed };
  return { ...p, tracks: [main], clips: [talk, { ...newClip('image', 'main', clipEnd(talk), Math.round(5 * fps) / fps, { media: 'pic.jpg' }), id: 'pic' }] };
}
/** Everything on whole frames, and packed with no gaps or overlaps. */
function whole(p, fps, what) {
  const clips = [...p.clips].sort((a, b) => a.start - b.start);
  for (const c of clips) for (const t of [c.start, clipEnd(c)]) assert.ok(Math.abs(t * fps - Math.round(t * fps)) < 1e-3, `${what}: edge on frame ${t * fps}`);
  clips.slice(1).forEach((c, i) => assert.ok(Math.abs(c.start - clipEnd(clips[i])) < 1e-4, `${what}: gap or overlap at ${c.start}`));
}
const total = (p) => p.clips.reduce((s, c) => s + clipDur(c), 0);

test('silence and filler cuts land on whole frames', () => {
  for (const k of CASES) {
    const what = `${k.fps.toFixed(2)} fps, speed ${k.speed}`, before = edit(k);
    store.setProject(() => before);
    const removed = smart.cutRanges('talk', RANGES);
    const p = store.editor.get().project;
    assert.equal(p.clips.length, 5, what);
    whole(p, k.fps, what);
    assert.ok(Math.abs(total(before) - total(p) - removed) < 1e-3, `${what}: says ${removed} s`);
    const want = RANGES.reduce((s, r) => s + r.t1 - r.t0, 0) / k.speed;
    assert.ok(Math.abs(removed - want) <= RANGES.length / k.fps + 1e-6, `${what}: took out ${removed} s, not ${want}`);
  }
});

test('scene cuts land on whole frames', () => {
  for (const k of CASES) {
    const p = edit(k);
    const pieces = smart.splitAtLocal(p.clips[0], [1.2345, 3.3333, 5.0101], k.fps);
    assert.equal(pieces.length, 4);
    whole({ ...p, clips: [...pieces, p.clips[1]] }, k.fps, `${k.fps.toFixed(2)} fps, speed ${k.speed}`);
  }
});

test('words and pauses cut from the transcript land on whole frames', () => {
  for (const k of CASES) {
    const what = `${k.fps.toFixed(2)} fps, speed ${k.speed}`, before = edit(k);
    const { project: p, removed } = ripple.removeTimeRanges(before, RANGES.map((r) => ({ t0: r.t0 / k.speed, t1: r.t1 / k.speed })));
    whole(p, k.fps, what);
    assert.ok(Math.abs(total(before) - total(p) - removed) < 1e-3, `${what}: says ${removed} s`);
  }
});
