// A CapCut timeline as one of ours: every clip where it was, playing what it played.

import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from './timeline-load.mjs';
import { capcutDraft } from '../capcut-draft.mjs';

const { capcut: C, project: P } = await load();
const media = (p) => p.split('/').pop();
const known = new Set(['landscape.mp4', 'photo.jpg', 'tone.wav']);
const convert = (d = capcutDraft((f) => '/x/' + f)) => C.convertDraft(d, 'My edit', { media, known, font: (f) => (f === 'Montserrat' ? '"Montserrat", sans-serif' : null) });
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-3, `${what}: ${a}, expected ${b}`);

test('clips, layers and timing', () => {
  const { project: p } = convert();
  assert.deepEqual([p.canvas.w, p.canvas.h, p.canvas.fps, p.canvas.bgMode, p.canvas.bgBlur], [1080, 1920, 30, 'blur', 37.5]);
  assert.deepEqual(p.tracks.map((t) => [t.type, t.muted]), [['text', false], ['media', false], ['media', false], ['audio', true]]); // top layer first
  const main = P.clipsOn(p, p.tracks[2].id);
  assert.deepEqual(main.map((c) => [c.start, Number(P.clipEnd(c).toFixed(4))]), [[0, 2], [2, 4], [4, 6], [6, 8], [9, 11]]);
  assert.deepEqual([main[0].in, main[0].out, main[1].in, main[1].out, main[1].speed], [1, 3, 4, 8, 2]);
  assert.deepEqual(main[1].transition, { id: 'dissolve', dur: 0.5 });
  near(P.clipDur(main[3]), 2, 'speed curve length'); near(main[3].out - main[3].in, 3, 'speed curve source');
  assert.deepEqual(p.offline.map((c) => [c.media, c.start]), [['gone.mp4', 8]]);
  const nest = p.compounds[main[4].nest];
  assert.deepEqual([main[4].kind, nest.name, nest.clips.length, nest.clips[0].media], ['compound', 'Intro', 1, 'photo.jpg']);
});

test('place, crop, mask, color, keyframes', () => {
  const { project: p } = convert();
  const c = P.clipsOn(p, p.tracks[2].id)[2];
  assert.deepEqual([c.x, c.y, c.scale, c.rotation, c.opacity, c.flipH, c.flipV], [0.75, 0.25, 50, 15, 80, true, false]);
  assert.deepEqual(c.crop, { l: 0.25, t: 0, r: 0, b: 0 });
  assert.deepEqual([c.mask.shape, c.mask.w, c.mask.h, c.mask.cx, c.mask.cy, c.mask.feather], ['circle', 0.5, 0.28, 0.6, 0.3, 10]);
  assert.equal(c.adjust.brightness, 20);
  const photo = P.clipsOn(p, p.tracks[1].id)[0];
  assert.deepEqual(photo.kf.scale.map((k) => [k.t, k.v]), [[0, 100], [1, 150]]);
  assert.deepEqual(photo.kf.x.map((k) => k.v), [0.5, 0.75]);
  assert.deepEqual(photo.kf.scale[0].bez.map((v) => Number(v.toFixed(2))), [0.3, 0, 0.7, 1]);
});

test('text, sound, and what is left out', () => {
  const { project: p, left, check } = convert();
  const t = p.clips.find((c) => c.kind === 'text');
  assert.deepEqual([t.text.content, t.text.color, t.text.font, t.text.bold, t.start, P.clipDur(t)], ['Hello there', '#ff8000', '"Montserrat", sans-serif', true, 0.5, 2]);
  near(t.y, 0.8, 'text height'); near(t.text.stroke, 5.4, 'outline');
  const a = p.clips.find((c) => c.kind === 'audio');
  assert.deepEqual([a.media, a.volume, a.fadeIn, a.fadeOut, P.clipDur(a)], ['tone.wav', 50, 1, 0.5, 4]);
  assert.deepEqual(left, ['1 sticker (Star)', '1 effect (VHS Horror)']);
  assert.ok(check.some((x) => /Text sizes/.test(x)));
});

test('an odd or empty project is no crash', () => {
  for (const d of [{ tracks: [], materials: {} }, { tracks: [{ type: 'video', segments: [{ material_id: 'nope' }, null] }], materials: { videos: null } }, { tracks: [{ type: 'text', segments: [{ material_id: 'a', target_timerange: { start: 0, duration: 1e6 } }] }], materials: { texts: [{ id: 'a', content: '<size=10>[Old]</size>' }] } }]) convert(d);
  assert.equal(convert({ tracks: [{ type: 'text', segments: [{ material_id: 'a', target_timerange: { start: 0, duration: 1e6 } }] }], materials: { texts: [{ id: 'a', content: '<size=10>[Old]</size>' }] } }).project.clips[0].text.content, 'Old');
});
