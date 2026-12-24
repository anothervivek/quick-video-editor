// Random editing sessions (fixed seeds): nothing the timeline can do may break the edit,
// and undoing everything gives back every earlier state exactly.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fresh } from './timeline-load.mjs';
import { problems, random } from './timeline-invariants.mjs';

const RATES = [23.976, 25, 29.97, 30, 60];
const SESSIONS = Number(process.env.QVE_RANDOM_SESSIONS) || 60;
const STEPS = 60;

/** Everything a session can do. Each takes the loaded modules and the random source. */
function operations(t, r) {
  const { P, actions, timeline, trim, groups, tracks, compound, editor } = t;
  const fps = () => t.get().project.canvas.fps;
  const any = () => r.pick(t.clips());
  const some = () => { const n = 1 + r.int(4); return [...new Set(Array.from({ length: n }, () => any()?.id).filter(Boolean))]; };
  const end = () => P.projectDuration(t.get().project);
  const selectSome = () => actions.select(groups.withGroups(t.get().project, groups_unlocked(some())));
  const groups_unlocked = (ids) => tracks.unlockedIds(t.get().project, ids);
  const gesture = (fn) => { const p0 = t.get().project; const p = fn(p0); if (!p || p === p0) return; editor.pushHistory(); editor.updateProject(() => p); };
  const edgeOf = (c, side) => (side === 'l' ? c.start : P.clipEnd(c));
  const free = () => { const c = any(); return c && !tracks.isLocked(t.get().project, c) ? c : null; };
  return {
    seek: () => actions.seek(r.between(0, end())),
    seekToCut: () => actions.seek(r.pick(timeline.cutPoints(t.get().project))),
    select: selectSome,
    split: () => { if (r.chance(0.5)) selectSome(); actions.splitAtPlayhead(); },
    splitAll: () => timeline.splitAll(),
    trimStart: () => actions.trimToPlayhead('start'),
    trimEnd: () => actions.trimToPlayhead('end'),
    trim: () => gesture((p) => {
      const c = free(), side = r.pick(['l', 'r']);
      if (!c) return null;
      const ids = groups.trimTargets(p, c, side, t.get().selection), magnet = t.get().ripple && timeline.mainTrack(p)?.id === c.track && ids.length === 1;
      let { lo, hi } = timeline.trimRange(p, c, side, magnet);
      for (const o of ids) { const g = timeline.trimRange(p, o, side, false); if (!magnet) { lo = Math.max(lo, g.lo); hi = Math.min(hi, g.hi); } }
      const edge = Math.min(Math.max(P.toFrame(edgeOf(c, side) + r.between(-3, 3), fps()), lo), hi);
      return P.tidyProject(timeline.trimClips(p, new Set(ids.map((x) => x.id)), side, edge, magnet));
    }),
    ripple: () => { const c = free(); if (c) trim.rippleTrimBy(c.id, r.pick(['l', 'r']), r.between(-2, 2)); },
    roll: () => { const c = free(); if (c) trim.rollCutBy(c.id, r.pick(['l', 'r']), r.between(-2, 2)); },
    slip: () => { const c = free(); if (c) trim.slipBy(c.id, r.between(-3, 3)); },
    slide: () => { const c = free(); if (c) trim.slideBy(c.id, r.between(-2, 2)); },
    move: () => gesture((p) => {
      const c = free();
      if (!c) return null;
      const ids = new Set(r.chance(0.6) ? [c.id] : groups.withGroups(p, [c.id, ...groups_unlocked(some())]));
      const to = ids.size > 1 || r.chance(0.5) ? null : r.chance(0.2) ? 'new' : r.pick(p.tracks.filter((x) => P.trackAccepts(x, c.kind) && !x.locked))?.id ?? null;
      const first = Math.min(...p.clips.filter((x) => ids.has(x.id)).map((x) => x.start));
      return timeline.dropClips(p, ids, Math.max(-first, P.toFrame(c.start + r.between(-8, 8), fps()) - c.start), to);
    }),
    nudge: () => { selectSome(); timeline.nudge(r.pick([-10, -1, 1, 10])); },
    remove: () => { selectSome(); if (t.get().selection.length < t.clips().length) timeline.removeClips(); },
    rippleDelete: () => { selectSome(); if (t.get().selection.length < t.clips().length) timeline.removeClips(undefined, true); },
    duplicate: () => { selectSome(); actions.duplicateClips(); },
    copyPaste: () => { selectSome(); if (timeline.copyClips()) timeline.pasteClips(r.chance(0.5) ? undefined : r.between(0, end())); },
    cutPaste: () => { selectSome(); if (t.get().selection.length < t.clips().length) { timeline.cutClips(); timeline.pasteClips(); } },
    speed: () => { selectSome(); timeline.setSpeed(r.pick([0.25, 0.5, 0.8, 1, 1.5, 2, 4])); },
    reverse: () => { selectSome(); timeline.toggleReverse(); },
    freeze: () => timeline.freezeFrame(),
    transition: () => { const cuts = t.get().project.tracks.filter((x) => x.type === 'media').flatMap((x) => timeline.cutsOn(t.get().project, x.id)); if (cuts.length) timeline.setTransition(r.pick(cuts).to.id, 'dissolve', r.between(0.1, 2)); },
    fade: () => { const c = any(); if (c) actions.updateClip(c.id, { fadeIn: r.between(0, P.clipDur(c)), fadeOut: r.between(0, P.clipDur(c)) }); },
    group: () => groups.groupClips(some()),
    ungroup: () => groups.ungroupClips(some()),
    lock: () => { const x = r.pick(t.get().project.tracks); tracks.setTrackLocked(x.id, !x.locked); },
    unlockAll: () => { for (const x of t.get().project.tracks) if (x.locked) tracks.setTrackLocked(x.id, false); },
    closeGaps: () => actions.closeGaps(r.pick(t.get().project.tracks).id),
    moveTrack: () => actions.moveTrack(r.pick(t.get().project.tracks).id, r.pick([-1, 1])),
    addMedia: () => actions.addMedia(r.pick(t.get().media), r.chance(0.5) ? undefined : { track: r.pick([null, 'new', 'M', 'O', 'A']), start: r.between(0, 40) }),
    addText: () => actions.addText('title', r.chance(0.5) ? undefined : { track: r.pick([null, 'new', 'T']), start: r.between(0, 40) }),
    marker: () => timeline.addMarker(r.between(0, end())),
    magnet: () => t.set({ ripple: !t.get().ripple }),
    linkage: () => t.set({ linkage: !t.get().linkage }),
    undo: () => editor.undo(),
    redo: () => editor.redo(),
  };
}

async function session(seed, fps, skip = []) {
  const t = await fresh(fps);
  const r = random(seed);
  const f = (s) => t.P.toFrame(s, fps);
  t.put(
    t.video('v1', 0, 1, 1 + f(4)), t.video('v2', f(4), 3, 3 + f(5)), t.video('v3', f(4) + f(5), 0, f(6), { media: 'b.mp4' }),
    t.text('t1', f(1), f(2)), t.text('t2', f(1) + f(2), f(2)), t.P.newClip('image', 'O', f(6), f(3), { id: 'p1', media: 'p.jpg' }),
    t.P.newClip('audio', 'A', 0, 1, { id: 's1', media: 's.wav', in: 0, out: f(15) }),
    t.P.newClip('audio', 'A', f(15), 1, { id: 's2', media: 's.wav', in: 5, out: 5 + f(4), linkedTo: 'v3' }),
  );
  assert.deepEqual(problems(t), [], 'the starting edit is fine');
  const ops = operations(t, r);
  const names = Object.keys(ops).filter((n) => !skip.includes(n));
  const log = [];
  for (let i = 0; i < STEPS; i++) {
    const before = t.get();
    const name = r.pick(names);
    log.push(name);
    const past = before.past;
    ops[name]();
    const now = t.get();
    const bad = problems(t);
    assert.deepEqual(bad, [], `seed ${seed} at ${fps} fps, step ${i}: ${log.slice(-6).join(' > ')}`);
    // One action is one undo step at most (cut and paste are two), and undoing it gives the earlier edit itself.
    const steps = now.past.length - past.length;
    if (name !== 'undo' && name !== 'redo' && steps > 0 && past.length + steps < 100) {
      for (let k = 0; k < steps; k++) t.editor.undo();
      assert.equal(t.get().project, before.project, `seed ${seed}: undo of ${name}`);
      for (let k = 0; k < steps; k++) t.editor.redo();
      assert.equal(t.get().project, now.project, `seed ${seed}: redo of ${name}`);
    } else if (now.project !== before.project && name !== 'undo' && name !== 'redo') {
      assert.ok(past.length >= 99 || steps > 0 || ['nudge', 'fade', 'speed', 'transition'].includes(name), `seed ${seed}: ${name} changed the edit without an undo step`);
    }
  }
}

for (const fps of RATES) {
  test(`random editing sessions at ${fps} fps`, async () => {
    for (let i = 0; i < SESSIONS; i++) await session(1000 * RATES.indexOf(fps) + i, fps);
  });
}

test('an undo step never changes after it was recorded', async () => {
  const t = await fresh(30);
  const r = random(7);
  t.put(t.video('v1', 0, 0, 5), t.video('v2', 5, 5, 10), t.text('t1', 1, 2));
  const ops = operations(t, r);
  const seen = new Map();
  for (let i = 0; i < 120; i++) {
    r.pick([ops.split, ops.trim, ops.move, ops.speed, ops.duplicate, ops.rippleDelete, ops.transition, ops.freeze, ops.copyPaste, ops.seek])();
    for (const s of t.get().past) if (!seen.has(s.project)) seen.set(s.project, JSON.stringify(s.project));
  }
  for (const [p, was] of seen) assert.equal(JSON.stringify(p), was);
});
