// Opening projects: a healthy one stays as it was, a damaged or old one opens repaired.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fresh } from './timeline-load.mjs';
import { problems, random } from './timeline-invariants.mjs';

const plain = (v) => JSON.parse(JSON.stringify(v));

test('a healthy project comes back the same', async () => {
  const t = await fresh(29.97);
  const f = (n) => n / 29.97;
  t.put(t.video('a', 0, 0, f(60)), t.video('b', f(60), 1, 1 + f(60), { transition: { id: 'dissolve', dur: f(20) }, curve: [{ x: 0, y: 1 }, { x: 1, y: 3 }] }), t.text('x', 0, f(30)));
  t.timeline.addMarker(1);
  const saved = plain(t.get().project);
  const once = t.P.normalizeProject(saved);
  assert.deepEqual(plain([once.clips, once.markers, once.canvas]), [saved.clips, saved.markers, saved.canvas]);
  assert.deepEqual(once.media, ['a.mp4']);
  assert.deepEqual(plain(t.P.normalizeProject(plain(once))), plain(once));
});

test('speed curves from older files keep the clip length', async () => {
  const t = await fresh();
  const pts = [{ x: 0, y: 0.5 }, { x: 0.5, y: 5 }, { x: 1, y: 1 }];
  let inv = 0;
  for (let i = 1; i < pts.length; i++) inv += (pts[i].x - pts[i - 1].x) * (1 / pts[i - 1].y + 1 / pts[i].y) / 2;
  t.put(t.video('a', 0, 0, 10, { curve: pts }));
  const old = plain(t.get().project);
  delete old.timing;
  const p = t.P.normalizeProject(old);
  assert.ok(Math.abs(t.P.clipDur(p.clips[0]) - 10 * inv) < 1e-6);
  assert.deepEqual(plain(t.P.normalizeProject(plain(p)).clips), plain(p.clips), 'converted once');
});

test('nonsense opens as an empty edit', async () => {
  const t = await fresh();
  for (const raw of [undefined, null, 5, 'x', [], {}, { clips: null, tracks: 'no' }, { clips: [null, 1, {}], tracks: [null, {}, { id: 'a' }] }]) {
    const p = t.P.normalizeProject(raw);
    assert.deepEqual([p.clips.length, p.canvas.fps > 0, p.markers.length], [0, true, 0]);
  }
});

test('overlapping clips keep their time: the later one gets a track above', async () => {
  const t = await fresh();
  t.put(t.video('a', 0, 0, 5), t.video('b', 3, 0, 5), t.video('c', 9, 0, 1));
  const p = t.P.normalizeProject(plain(t.get().project));
  const by = Object.fromEntries(p.clips.map((c) => [c.id, c]));
  assert.deepEqual([by.a.track, by.c.track, by.b.start], ['M', 'M', 3]);
  assert.notEqual(by.b.track, 'M');
  assert.equal(p.tracks.findIndex((x) => x.id === by.b.track), p.tracks.findIndex((x) => x.id === 'M') - 1);
});

test('randomly damaged projects open, and hold together', async () => {
  const bad = [null, undefined, NaN, Infinity, -1, 0, 1e9, 'x', {}, [], '', true];
  for (let seed = 0; seed < 1500; seed++) {
    const t = await fresh(30);
    const r = random(seed);
    t.put(t.video('a', 0, 0, 4), t.video('b', 4, 1, 5, { transition: { id: 'dissolve', dur: 1 }, kf: { opacity: [{ t: 0, v: 0 }, { t: 1, v: 100 }] } }), t.text('x', 1, 2), t.text('y', 3, 2, { linkedTo: 'a' }),
      t.P.newClip('audio', 'A', 0, 1, { id: 's', media: 's.wav', in: 0, out: 9, curve: [{ x: 0, y: 1 }, { x: 1, y: 2 }] }));
    t.timeline.addMarker(2);
    const raw = structuredClone(t.get().project);
    for (let k = 0; k < 1 + r.int(4); k++) {
      // Walk to a random place in the file and break it.
      let at = raw;
      for (;;) {
        const key = r.pick(Object.keys(at));
        if (key === undefined) break;
        if (at[key] && typeof at[key] === 'object' && r.chance(0.8)) { at = at[key]; continue; }
        if (r.chance(0.2)) delete at[key]; else at[key] = r.pick(bad);
        break;
      }
    }
    let p;
    assert.doesNotThrow(() => { p = t.P.normalizeProject(raw); t.P.visibleAt(p, 1); t.P.projectDuration(p); }, `seed ${seed}`);
    t.set({ project: p });
    // Clips may sit between frames or past the media (the file may have been replaced), but the edit must be sound.
    const left = problems(t, { frames: false }).filter((x) => !/source ends|wrong kind/.test(x));
    assert.deepEqual(left, [], `seed ${seed}`);
  }
});
