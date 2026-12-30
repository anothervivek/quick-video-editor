// Keyframes on audio effects: how they become the moving params of a processing
// spec, how they stay with their effect, and what muffle and pause write.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { load } from './features-load.mjs';
import { autoAt, chainGraph, normalizeSpec } from '../../shared/audiofx.js';
import { FFMPEG } from '../../server/bin.js';

const { auto, fx, moves, mix, anim, project } = await load(`
  export * as auto from './lib/audio/automation';
  export * as fx from './lib/audio/fx';
  export * as moves from './lib/audio/moves';
  export * as mix from './lib/audio/mix';
  export * as anim from './lib/anim';
  export * as project from './lib/project';
`);
const { EMPTY_PROJECT, newClip, newTrack } = project;
const song = (x = {}) => { const c = newClip('audio', 'a1', 10, 60, { media: 'song.mp3', in: 5, out: 65, ...x }); return { ...c, id: 'song' }; };
const rack = (c, list, kf = {}) => ({ ...c, kf, audio: { ...c.audio, fx: list.map(([id, params]) => fx.newFx(id, params)) } });
const near = (a, b, by = 1e-6) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);
const CUT = 'audio.fx.0.params.cutoff';

test('cutoffs move in octaves, other params straight', () => {
  const c = rack(song(), [['filter', {}], ['reverb', {}]]);
  const keys = [{ t: 0, v: 200, ease: 'linear' }, { t: 2, v: 20000, ease: 'linear' }];
  near(auto.keyedValue(c, CUT, keys, 1), 2000, 0.01);
  near(auto.keyedValue(c, 'audio.fx.1.params.mix', [{ t: 0, v: 0, ease: 'linear' }, { t: 2, v: 80, ease: 'linear' }], 1), 40);
  // "Off" on the high cut is its open end.
  const cut = rack(song(), [['cut', {}]]);
  near(auto.keyedValue(cut, 'audio.fx.0.params.lp', [{ t: 0, v: 200, ease: 'linear' }, { t: 2, v: 0, ease: 'linear' }], 1), 2000, 0.01);
});

test('a spec has the moving params in the time of the file', () => {
  const keys = [{ t: 1, v: 20000, ease: 'linear' }, { t: 2, v: 260, ease: 'hold' }, { t: 4, v: 1000, ease: 'inout' }, { t: 6, v: 20000, ease: 'linear' }];
  const at = (c, d = 100) => fx.clipSpec(c, d).fx[0].auto.cutoff;
  const pts = at(rack(song(), [['filter', {}]], { [CUT]: keys }));
  assert.deepEqual(pts.slice(0, 4), [[6, 20000], [7, 260], [9, 260], [9, 1000]]);
  assert.ok(pts.length < 40, `${pts.length} points`);
  // Eased stretches stay within half a percent.
  for (let t = 4.05; t < 6; t += 0.05) near(Math.log(autoAt(pts, t + 5, true) / auto.keyedValue(rack(song(), [['filter', {}]]), CUT, keys, t)), 0, 0.006);
  near(at(rack(song({ speed: 2 }), [['filter', {}]], { [CUT]: keys }))[1][0], 5 + 4);
  // Reversed: the copy that is played runs backwards.
  near(at(rack(song({ reverse: true }), [['filter', {}]], { [CUT]: keys }))[1][0], 100 - (65 - 2));
  // A param that never changes, and one that can't move, stay plain.
  const flat = fx.clipSpec(rack(song(), [['filter', {}]], { [CUT]: [{ t: 0, v: 500, ease: 'linear' }, { t: 3, v: 500, ease: 'linear' }], 'audio.fx.0.params.slope': keys }), 100);
  assert.deepEqual(flat.fx, [{ id: 'filter', params: { type: 0, cutoff: 500, q: 0.71, slope: 24 } }]);
});

test('both halves of a split play the same processed copy', () => {
  const c = rack(song(), [['filter', {}]], { [CUT]: [{ t: 20, v: 20000, ease: 'linear' }, { t: 30, v: 300, ease: 'linear' }] });
  const [l, r] = anim.splitClip(c, 25, 'r');
  assert.deepEqual(fx.clipSpec(l, 100), fx.clipSpec(c, 100));
  assert.deepEqual(fx.clipSpec(r, 100), fx.clipSpec(c, 100));
});

test('keyframes follow their effect when the rack changes', () => {
  const [a, b, c] = ['cut', 'filter', 'cut'].map((id) => fx.newFx(id));
  const kf = { volume: [1], 'audio.fx.0.params.lp': [2], 'audio.fx.1.params.cutoff': [3], 'audio.fx.2.params.hp': [4] };
  const paths = (next) => Object.fromEntries(Object.entries(auto.remapFxKeys(kf, [a, b, c], next)).map(([k, v]) => [v[0], k]));
  assert.deepEqual(paths([c, a, b]), { 1: 'volume', 2: 'audio.fx.1.params.lp', 3: 'audio.fx.2.params.cutoff', 4: 'audio.fx.0.params.hp' });
  assert.deepEqual(paths([a, c]), { 1: 'volume', 2: 'audio.fx.0.params.lp', 4: 'audio.fx.1.params.hp' });
  // One edited, with a new effect in front (as moving the old noise switch into the rack does).
  assert.deepEqual(paths([fx.newFx('denoise'), a, { ...b, on: false }, c]), { 1: 'volume', 2: 'audio.fx.1.params.lp', 3: 'audio.fx.2.params.cutoff', 4: 'audio.fx.3.params.hp' });
  assert.deepEqual(paths([]), { 1: 'volume' });
});

test('the inspector writes list paths as lists', () => {
  const c = rack(song(), [['cut', {}], ['filter', {}]]);
  const n = anim.setPath(c, 'audio.fx.1.params.cutoff', 777);
  assert.ok(Array.isArray(n.audio.fx));
  assert.equal(n.audio.fx[1].params.cutoff, 777);
  assert.equal(c.audio.fx[1].params.cutoff, 1000);
  assert.equal(anim.setPath(c, 'audio.fx.5.params.cutoff', 777).audio.fx.length, 2);
});

test('muffles add up on one filter', () => {
  let c = moves.muffled(song(), 12, 16, 260, 0.1);
  c = moves.muffled(c, 30, 32, 900, 0.5);
  assert.equal(c.audio.fx.length, 1);
  assert.deepEqual(c.kf[CUT].map((k) => [+k.t.toFixed(6), k.v]), [[2, 20000], [2.1, 260], [5.9, 260], [6, 20000], [20, 20000], [20.5, 900], [21.5, 900], [22, 20000]]);
  // Over the clip's start it begins closed; another low-pass at rest is not touched.
  const d = moves.muffled(rack(song(), [['filter', { cutoff: 3000 }]]), 0, 12, 300, 0.1);
  assert.equal(d.audio.fx.length, 2);
  assert.deepEqual(d.kf['audio.fx.1.params.cutoff'].map((k) => [+k.t.toFixed(6), k.v]), [[0, 300], [1.9, 300], [2, 20000]]);
});

test('a pause moves the rest of the track and nothing else', () => {
  const p0 = { ...EMPTY_PROJECT, tracks: [{ ...newTrack('audio', EMPTY_PROJECT), id: 'a1' }, { ...newTrack('audio', EMPTY_PROJECT), id: 'a2' }] };
  const p = { ...p0, clips: [song(), { ...newClip('audio', 'a1', 70, 5, { media: 'song.mp3' }), id: 'next' }, { ...newClip('audio', 'a2', 40, 5, { media: 'song.mp3' }), id: 'other' }] };
  const r = moves.paused(p, 'song', 33.3333, 2.80210158);
  const by = Object.fromEntries(r.p.clips.map((c) => [c.id, c]));
  near(project.clipEnd(by.song), 33.3333, 1e-9);
  near(by[r.right].start, 33.3333 + 2.80210158, 1e-9);
  near(by[r.right].in, by.song.out, 1e-9);
  near(by.next.start, 72.80210158, 1e-9);
  assert.equal(by.other.start, 40);
  assert.equal(moves.paused(p, 'song', 5, 1).right, null);
});

test('hits are something to duck under', () => {
  const p0 = { ...EMPTY_PROJECT, tracks: [{ ...newTrack('audio', EMPTY_PROJECT), id: 'a1' }, { ...newTrack('audio', EMPTY_PROJECT), id: 'a2' }] };
  const m = song(); const music = { ...m, audio: { ...m.audio, role: 'music', duck: { on: true, amount: 12, attack: 0.01, release: 0.2, under: 'sfx' } } };
  const h = newClip('audio', 'a2', 20, 3, { media: 'song.mp3' }); const hit = { ...h, audio: { ...h.audio, role: 'sfx' } };
  const env = mix.duckEnvelope({ ...p0, clips: [music, hit] }, music);
  near(mix.envelopeAt(env, 20.05), 0.2512, 1e-3); near(mix.envelopeAt(env, 19.9), 1); near(mix.envelopeAt(env, 21), 1);
});

test('commands for ffmpeg: only where something moves, and nothing for plain specs', () => {
  const lists = [];
  const ctx = () => ({ from: 10, len: 20, commands: (t) => { lists.push(t); return '/x/' + lists.length; } });
  const spec = normalizeSpec({ fx: [{ id: 'filter', params: { slope: 12 }, auto: { cutoff: [[12, 20000], [12.1, 260]] } }] }, {});
  const g = chainGraph(spec, '[a]', '[b]', ctx()).join(';');
  assert.match(g, /asendcmd=f='\/x\/1',lowpass@m1=/);
  const times = lists[0].trim().split('\n').map((l) => parseFloat(l));
  assert.ok(times[0] >= 1.99 && times.at(-1) <= 2.11, `${times[0]}..${times.at(-1)}`);
  lists.length = 0;
  const plain = chainGraph(normalizeSpec({ fx: [{ id: 'cut', params: { hp: 80, lp: 0 } }] }, {}), '[a]', '[b]', ctx());
  assert.deepEqual(plain, ['[a]highpass=f=80:t=q:w=0.707,highpass=f=80:t=q:w=0.707,anull[b]']);
  assert.equal(lists.length, 0);
});

test('the ffmpeg of this system does what the commands say (its versions name filters differently)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-cmd-'));
  try {
    let n = 0;
    const ctx = { from: 0, len: 4, commands: (t) => { const f = path.join(dir, `${n++}.txt`); fs.writeFileSync(f, t); return f; } };
    const spec = normalizeSpec({ fx: [{ id: 'filter', params: { slope: 12 }, auto: { cutoff: [[1, 20000], [1.1, 260], [2.9, 260], [3, 20000]] } }, { id: 'eq', params: {}, auto: { g3: [[3.2, 0], [3.3, -12]] } }] }, {});
    const graph = ['aevalsrc=0.5*sin(2*PI*1000*t):s=48000:d=4,aformat=channel_layouts=stereo[a]', ...chainGraph(spec, '[a]', '[b]', ctx)].join(';');
    const out = execFileSync(FFMPEG, ['-v', 'error', '-filter_complex', graph, '-map', '[b]', '-ac', '1', '-f', 'f32le', '-'], { maxBuffer: 1 << 26 });
    const x = new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
    const db = (t0, t1) => { let e = 0; const a = t0 * 48000, b = t1 * 48000; for (let i = a; i < b; i++) e += x[i] ** 2; return 10 * Math.log10(e / (b - a)); };
    const open = db(0.2, 0.9);
    near(open, -9.03, 0.2);
    assert.ok(db(1.5, 2.5) < open - 20, `closed: ${db(1.5, 2.5).toFixed(1)} dB, open ${open.toFixed(1)} dB`);
    near(db(3.05, 3.15), open, 0.5);
    near(db(3.5, 3.9), open - 12, 0.5);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
