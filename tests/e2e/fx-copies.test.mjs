// Finished cutouts (worked out once, kept, read by effects), echo copies, one player for many copies of a video,
// and the preview's size. The AI model isn't run: a stand-in makes masks whose right edge moves with the frame.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FFMPEG } from '../../server/bin.js';
import { NO_GRAPHICS, SLOW, settled } from './app.mjs';
import { start } from './features-app.mjs';

const W = 320, H = 180;
let a;
before(async () => {
  a = await start({ make: { 'ramp.mp4': ['-f', 'lavfi', '-i', 'color=black:s=320x180:r=30:d=2', '-vf', "geq=lum='16+N*3.4':cb=128:cr=128", '-c:v', 'libx264', '-qp', '4', '-g', '15', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_range', 'tv'],
    'patch.mp4': ['-f', 'lavfi', '-i', 'color=0x808080:s=320x180:r=30:d=2', '-f', 'lavfi', '-i', 'mandelbrot=s=320x240:r=30,trim=end_frame=1,loop=59:1,crop=80:80:60:60,scale=40:40', '-filter_complex', "[0][1]overlay=x='40+n*2':y=70", '-frames:v', '60', '-c:v', 'libx264', '-qp', '8', '-pix_fmt', 'yuv420p'] } });
  await a.page.evaluate(({ W, H }) => {
    const q = window.__qveDebug, P = q.project, bake = window.__qveAi.bake;
    window.made = 0;
    const make = async (_c, job) => {
      window.made++;
      const w = 64, h = 36;
      for (const run of job.runs) for (let i = run.from; i < run.from + run.count; i++) {
        const data = new Uint8Array(w * h);
        for (let k = 0; k < data.length; k++) data[k] = (k % w) < Math.round(((i + 1) / 60) * w) ? 255 : 0;
        await job.put(i, { data, w, h });
      }
    };
    bake.setMakers({ person: { kind: () => 'test', make }, object: { kind: () => 'test-object', make } });
    window.F = {
      set(clips, { shaders = [], ...more } = {}) {
        const tracks = ['effect', 'media', 'media', 'media'].map((type, i) => ({ ...P.newTrack(type, P.EMPTY_PROJECT), id: 'T' + i }));
        const p = P.normalizeProject({ ...P.EMPTY_PROJECT, canvas: { ...P.DEFAULT_CANVAS, auto: false, w: W, h: H, fps: 30, background: '#0000ff' }, tracks,
          clips: clips.map(([kind, at, dur, x = {}, track = 3], i) => P.newClip(kind, 'T' + track, at, dur, { id: 'c' + i, graded: false, ...x })),
          shaders: Object.fromEntries(shaders.map((s) => ['sh:' + s.id, { name: s.id, params: [], ...s, id: 'sh:' + s.id }])), ...more });
        q.engine.pause();
        q.editor.set({ project: p, past: [], future: [], selection: [], time: 0 });
      },
      kf: (...k) => k.map(([t, v]) => ({ t, v, ease: 'linear' })),
      async still(t, spots) {
        const b = await createImageBitmap(await q.snapshot.renderFrame({ t })), c = new OffscreenCanvas(b.width, b.height), g = c.getContext('2d'); g.drawImage(b, 0, 0);
        return spots.map(([x, y]) => [...g.getImageData(Math.floor(x * b.width), Math.floor(y * b.height), 1, 1).data].slice(0, 3));
      },
      shown(spots) {
        const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(document.querySelector('.viewer canvas, canvas.stage, .stage canvas'), 0, 0, W, H);
        return spots.map(([x, y]) => [...g.getImageData(Math.floor(x * W), Math.floor(y * H), 1, 1).data].slice(0, 3));
      },
    };
  }, { W, H });
});
after(() => a?.close());

const run = (fn, arg) => a.page.evaluate(fn, arg);
const near = (got, want, tol, what = '') => assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= tol), `${what} got ${got}, expected ${want}`);
const still = (t, spots) => run(({ t, spots }) => F.still(t, spots), { t, spots });
const gray = (src) => { const v = (Math.min(59, Math.round(src * 30)) * 3.4 * 255) / 219; return [v, v, v]; };
const BLUE = [0, 0, 255];
const pixels = (f, t) => execFileSync(FFMPEG, ['-v', 'error', '-ss', String(Math.max(0, t - 0.01)), '-i', f, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 });
const pixel = (b, [x, y]) => { const i = (Math.floor(y * H) * W + Math.floor(x * W)) * 3; return [b[i], b[i + 1], b[i + 2]]; };
/** What the paused preview shows, once it is as wanted or time is up. */
async function shown(t, spots, want, tol) {
  await run((t) => window.__qveDebug.actions.seek(t), t);
  await settled(a.page);
  let got;
  for (const t0 = Date.now(); Date.now() - t0 < 10_000 * SLOW; await a.page.waitForTimeout(100)) { got = await run((s) => F.shown(s), spots); if (got.every((g, i) => g.every((v, k) => Math.abs(v - want[i][k]) <= tol))) break; }
  return got;
}
const ready = () => a.page.waitForFunction(() => { const b = window.__qveAi.bake; return b.allClips(window.__qveDebug.editor.get().project).filter((c) => c.kind === 'video' && c.removeBg).every((c) => b.baked(c)); }, null, { timeout: 20_000 * SLOW });

test('a cutout is worked out once and shows the same in the preview, a still and the export', { skip: NO_GRAPHICS }, async () => {
  await run(() => {
    // The same video twice: by itself, and slower, starting later, inside a compound clip.
    F.set([['video', 0, 1.5, { media: 'ramp.mp4', in: 0, out: 1.5, removeBg: true, scale: 50, y: 0.25 }], ['compound', 0, 2, { nest: 'n', scale: 50, y: 0.75 }, 2]],
      { compounds: { n: { name: 'n', canvas: undefined, tracks: [{ ...window.__qveDebug.project.newTrack('media', window.__qveDebug.project.EMPTY_PROJECT), id: 'N' }], clips: [window.__qveDebug.project.newClip('video', 'N', 0, 2, { id: 'in', graded: false, media: 'ramp.mp4', in: 1, out: 2, speed: 0.5, removeBg: true })] } } });
  });
  await ready();
  assert.equal(await run(() => window.made), 1);
  const file = await a.exportFile({ name: 'cut', quality: 'high' });
  for (const t of [0.5, 1.2]) {
    // The box is the middle half of the picture; the mask's edge is at (frame + 1) / 60 of it.
    const inner = 1 + t / 2, x = (at) => 0.25 + at * 0.5;
    const spots = [[x(t / 2 - 0.12), 0.25], [x(t / 2 + 0.14), 0.25], [x(inner / 2 - 0.12), 0.75], [x(inner / 2 + 0.14), 0.75]], want = [gray(t), BLUE, gray(inner), BLUE];
    const s = await still(t, spots), out = pixels(file, t), live = await shown(t, spots, want, 8);
    want.forEach((w, i) => { near(s[i], w, 6, `still at ${t}, ${i}:`); near(pixel(out, spots[i]), w, 8, `export at ${t}, ${i}:`); near(live[i], w, 8, `preview at ${t}, ${i}:`); });
  }
  fs.rmSync(file, { force: true });
  assert.equal(await run(() => window.made), 1, 'nothing was worked out again');
  assert.ok(fs.readdirSync(path.join(a.data, '.cache', 'matte')).length >= 2);
  const kept = await run(async () => (await (await fetch('/api/media/ramp.mp4/matte?kind=test')).json()).have);
  assert.deepEqual(kept, [0, 1]);
});

test('effects only: the picture stays, its own effects and other clips read the cutout', { skip: NO_GRAPHICS }, async () => {
  await run(() => {
    const own = { id: 'own', kind: 'effect', inputs: [{ key: 'm', label: 'M', from: 'matte' }], glsl: 'vec4 effect(vec2 uv) { return vec4(tex(m, uv).r, src(uv).g, has_m, 1.0); }' };
    const other = { id: 'other', kind: 'generator', inputs: [{ key: 'pic', label: 'P', from: 'clip' }], glsl: 'vec4 generate(vec2 uv) { vec4 p = tex(pic, uv); return vec4(p.rgb * p.a, 1.0); }' };
    const clip = { media: 'ramp.mp4', in: 0, out: 2, removeBg: true, matte: { use: 'effects' } };
    F.set([['video', 0, 2, { ...clip, scale: 50, y: 0.25 }, 3], ['video', 0, 2, { ...clip, scale: 50, y: 0.25, x: 0.75, effects: [{ id: 'sh:own', params: {} }] }, 2],
      ['shader', 0, 2, { effect: { id: 'sh:other', params: {}, inputs: { pic: { clip: 'c0', part: 'cutout' } } }, scale: 50, y: 0.75 }, 1]], { shaders: [own, other] });
  });
  await ready();
  const s = await still(1, [[0.3, 0.05], [0.49, 0.3], [0.6, 0.25], [0.95, 0.25], [0.44, 0.62], [0.6, 0.62]]);
  near(s[0], gray(1), 6, 'whole picture, left'); near(s[1], gray(1), 6, 'whole picture, right');
  near(s[2], [255, gray(1)[0], 255], 8, 'own effect inside'); near(s[3], [0, gray(1)[0], 255], 8, 'own effect outside');
  near(s[4], [255, 255, 255], 8, 'read by another clip, inside'); near(s[5], [0, 0, 0], 8, 'read by another clip, outside');
});

test('the edge moves in and out', { skip: NO_GRAPHICS }, async () => {
  const edge = async (matte) => {
    await run((matte) => F.set([['video', 0, 2, { media: 'ramp.mp4', in: 0, out: 2, removeBg: true, matte }]]), matte);
    await ready();
    const row = await still(1, Array.from({ length: 80 }, (_, i) => [0.35 + i * 0.004, 0.5]));
    return row.findIndex((p) => p[2] - p[0] > 60);
  };
  const plain = await edge(undefined), tight = await edge({ shrink: 60 }), wide = await edge({ shrink: -60 });
  assert.ok(tight < plain && plain < wide, `${tight} < ${plain} < ${wide}`);
});

test('a brush stroke adds to a cutout or takes away, and follows what is under it', { skip: NO_GRAPHICS }, async () => {
  await run(() => F.set([['video', 0, 2, { media: 'patch.mp4', in: 0, out: 2, removeBg: true }]]));
  await ready();
  // The box is at 90 px at 0.5 s and at 150 px at 1.5 s; the stand-in keeps the left 77% there.
  const box = [150 / 320, 0.5], before = [90 / 320, 0.5], corner = [0.95, 0.9];
  assert.ok((await still(1.5, [box]))[0][2] !== 255 || (await still(1.5, [box]))[0][0] > 20, 'kept at first');
  const r = await a.call('fix_cutout', { clip_id: 'c0', time: 0.5, points: [[90 / 320, 0.5]], size: 0.14, add: false });
  assert.match(r.text, /1 stroke/);
  await a.call('fix_cutout', { clip_id: 'c0', time: 0.5, points: [[0.9, 0.9], [0.99, 0.9]], size: 0.1 });
  const [hole, old, added, none] = await still(1.5, [box, before, corner, [0.95, 0.3]]);
  near(hole, BLUE, 6, 'taken away where the box is now:');
  near(old, [128, 128, 128], 10, 'kept where it was:');
  near(added, [128, 128, 128], 10, 'added:');
  near(none, BLUE, 6, 'not added:');
  assert.deepEqual((await shown(1.5, [box, corner], [BLUE, [128, 128, 128]], 10)).map((p) => p[0] < 20), [true, false], 'the preview agrees');
  await run(() => window.__qve.undo());
  near((await still(1.5, [corner]))[0], BLUE, 6, 'undo takes the last stroke off:');
});

test('echo copies follow the clip, behind it, weaker and tinted', { skip: NO_GRAPHICS }, async () => {
  await run(() => F.set([['shader', 0, 2, { effect: { id: 'sh:white', params: {} }, scale: 10, kf: { x: F.kf([0, 0.1], [2, 0.9]) }, echo: { count: 2, delay: 0.5, fade: 50, color: '#ff0000' } }]],
    { shaders: [{ id: 'white', kind: 'generator', glsl: 'vec4 generate(vec2 uv) { return vec4(1.0); }' }] }));
  const at = (t) => 0.1 + 0.4 * t, s = await still(1.4, [[at(1.4), 0.5], [at(0.9), 0.5], [at(0.4), 0.5], [0.95, 0.5]]);
  near(s[0], [255, 255, 255], 3); near(s[1], [191, 0, 64], 5, 'first copy'); near(s[2], [128, 0, 128], 5, 'second copy'); near(s[3], BLUE, 3);
  near((await still(0.4, [[at(0.4), 0.5], [0.1, 0.5]]))[1], BLUE, 3, 'not there yet');
  const props = (properties) => a.call('set_clip_properties', { clip_ids: ['c0'], properties });
  assert.ok(!(await props({ echo: { count: 4, delay: 0.1, color: '' } })).err);
  assert.deepEqual((await a.project()).clips[0].echo, { count: 4, delay: 0.1, fade: 50 });
  await props({ echo: { count: 0 } });
  assert.equal((await a.project()).clips[0].echo, undefined);
  assert.ok((await props({ echo: { count: 40 } })).err);
});

test('copies of a video share one player while it plays, each at its own moment', { skip: NO_GRAPHICS }, async () => {
  const rows = await run(async () => {
    F.set([['video', 0, 2, { media: 'ramp.mp4', in: 0, out: 2, scale: 4, kf: { x: F.kf([0, 0.05], [2, 0.95]) }, echo: { count: 5, delay: 0.1, fade: 0 } }]]);
    const q = window.__qveDebug, rows = [];
    q.actions.seek(0.6); await new Promise((r) => setTimeout(r, 700)); q.engine.play();
    for (;;) {
      await new Promise((r) => requestAnimationFrame(r));
      const t = q.editor.get().time;
      if (t > 1.85 || !q.engine.isPlaying()) break;
      if (t < 1.1) continue;
      const x = (at) => 0.05 + 0.45 * at;
      rows.push({ players: [...document.querySelectorAll('.media-host video')].filter((v) => v.src && !v.paused).length, px: F.shown([0, 1, 2, 3, 4, 5].map((k) => [x(t - k * 0.1), 0.5])).map((p) => p[0]) });
    }
    q.engine.pause();
    return rows;
  });
  assert.ok(rows.length > 10);
  assert.equal(Math.max(...rows.map((r) => r.players)), 1);
  const mid = (l) => l.sort((x, y) => x - y)[l.length >> 1];
  // 0.1 s is 3 frames of 4 gray levels.
  for (let k = 1; k <= 5; k++) { const d = mid(rows.map((r) => r.px[0] - r.px[k])); assert.ok(Math.abs(d - k * 11.9) < 5, `copy ${k} is ${d} levels behind, expected ${k * 11.9}`); }
  const want = [0, 1, 2, 3, 4, 5].map((k) => gray(1.5 - k * 0.1)), spots = want.map((_, k) => [0.05 + 0.45 * (1.5 - k * 0.1), 0.5]);
  (await shown(1.5, spots, want, 7)).forEach((p, k) => near(p, want[k], 7, `paused, copy ${k}:`));
});

test('render preview: plays the file, an edit clears only its part, undo brings it back', { skip: NO_GRAPHICS }, async () => {
  const runs = () => run(() => window.__qveDebug.prerender.runsOf(window.__qveDebug.editor.get()).map((r) => [r.from, r.to]));
  await run(() => F.set([['video', 0, 2, { media: 'ramp.mp4', in: 0, out: 2 }], ['shader', 1.5, 1.5, { effect: { id: 'sh:red', params: {} }, scale: 20 }, 1]], { shaders: [{ id: 'red', kind: 'generator', glsl: 'vec4 generate(vec2 uv) { return vec4(1.0, 0.0, 0.0, 1.0); }' }] }));
  assert.deepEqual(await runs(), []);
  await a.tool('render_preview', { from: 0, to: 3 });
  assert.deepEqual(await runs(), [[0, 3]]);
  assert.match((await a.tool('render_preview', {})).text, /ready already/);
  assert.equal(fs.readdirSync(path.join(a.data, 'exports')).filter((n) => /preview/.test(n)).length, 0, 'not among the exports');
  // Sound and labels don't matter; a change of the second clip only touches its time.
  await a.call('set_clip_properties', { clip_ids: ['c0'], properties: { volume: 50 } });
  assert.deepEqual(await runs(), [[0, 3]]);
  await a.call('set_clip_properties', { clip_ids: ['c1'], properties: { x: 0.3 } });
  assert.deepEqual(await runs(), [[0, 1.5]]);
  await run(() => window.__qve.undo());
  assert.deepEqual(await runs(), [[0, 3]]);
  await run(() => window.__qveDebug.prerender.loadRendered()); // as after a restart
  assert.deepEqual(await runs(), [[0, 3]]);
  const rows = await run(async () => {
    const q = window.__qveDebug, rows = [], cuts = [];
    q.actions.seek(0.5); await new Promise((r) => setTimeout(r, 500)); q.engine.play();
    for (;;) {
      await new Promise((r) => requestAnimationFrame(r));
      const t = q.editor.get().time;
      if (t > 1.9 || !q.engine.isPlaying()) break;
      if (t > 0.9) rows.push({ t, from: [...document.querySelectorAll('.media-host video')].filter((v) => v.src && !v.paused).map((v) => /render/.test(v.src)), px: F.shown([[0.1, 0.5], [0.5, 0.5]]).map((p) => p[0]) });
    }
    q.engine.pause();
    return rows;
  });
  assert.ok(rows.length > 10 && rows.every((r) => r.from.length === 1 && r.from[0]), 'only the finished file plays');
  for (const r of rows) assert.ok(Math.abs(r.px[0] - gray(r.t)[0]) < 22, `at ${r.t}: ${r.px[0]}, expected about ${gray(r.t)[0]}`);
  assert.ok(rows.at(-1).px[1] > 240, 'the second clip is in it');
});

test('render scale: a shader drawn small and enlarged looks nearly the same', { skip: NO_GRAPHICS }, async () => {
  const soft = { id: 'soft', kind: 'generator', glsl: 'vec4 generate(vec2 uv) { float d = length((uv - 0.5) * vec2(uRes.x / uRes.y, 1.0)); return vec4(smoothstep(0.45, 0.2, d), uv.x, 0.0, 1.0); }' };
  const at = async (res) => { await run(({ soft, res }) => F.set([['shader', 0, 2, { effect: { id: 'sh:soft', params: {}, res } }]], { shaders: [soft] }), { soft, res }); return still(1, Array.from({ length: 40 }, (_, i) => [0.02 + i * 0.024, 0.3 + (i % 5) * 0.1])); };
  const full = await at(undefined);
  for (const res of [0.5, 0.25]) (await at(res)).forEach((p, i) => near(p, full[i], 8, `${res}, ${i}:`));
  assert.ok(!(await a.call('set_shader_inputs', { clip_id: 'c0', render_scale: 1 })).err);
  assert.equal((await a.project()).clips[0].effect.res, undefined);
});

test('mirrored edges fill the canvas around a small, turned clip, with effects and masks too', { skip: NO_GRAPHICS }, async () => {
  const halves = { id: 'halves', kind: 'generator', glsl: 'vec4 generate(vec2 uv) { return vec4(uv.x < 0.5 ? 1.0 : 0.0, uv.y < 0.5 ? 1.0 : 0.0, 0.0, 1.0); }' };
  const at = async (x) => { await run(({ halves, x }) => F.set([['shader', 0, 2, { effect: { id: 'sh:halves', params: {} }, scale: 50, ...x }]], { shaders: [halves] }), { halves, x }); return still(1, [[0.3, 0.3], [0.2, 0.3], [0.02, 0.5], [0.8, 0.9], [0.98, 0.02]]); };
  near((await at({}))[2], BLUE, 4, 'without:');
  const got = await at({ mirrorEdges: true });
  [[255, 255, 0], [255, 255, 0], [0, 255, 0], [0, 0, 0], [0, 255, 0]].forEach((w, i) => { if (i !== 2) near(got[i], w, 6, `spot ${i}`); });
  assert.ok(got[2][2] < 10, 'no background left');
  const none = (list, what) => list.forEach((p, i) => assert.ok(p[2] - p[0] < 60 && p[2] - p[1] < 60, `${what}, spot ${i} shows the background: ${p}`));
  none(await at({ mirrorEdges: true, rotation: 30, x: 0.3 }), 'turned');
  none(await at({ mirrorEdges: true, rotation: 30, effects: [{ id: 'bw', params: { intensity: 100 } }] }), 'with an effect');
  near((await at({ mirrorEdges: true, mask: { shape: 'rect', cx: 0.5, cy: 0.5, w: 1, h: 1, rot: 0, feather: 0, round: 0, invert: false } }))[2], BLUE, 6, 'a mask still cuts:');
});

test('camera shake: moves, comes back the same, fades, takes keyframes, goes on over a cut', { skip: NO_GRAPHICS }, async () => {
  const boxes = (times, i = 0) => run(({ times, i }) => { const q = window.__qveDebug, s = q.editor.get(), c = s.project.clips[i]; return times.map((t) => { const o = q.anim.animOffset(q.anim.applyKeyframes(c, t - c.start), t - c.start); return [o.dx, o.dy, o.rot]; }); }, { times, i });
  await run(() => F.set([['video', 0, 2, { media: 'ramp.mp4', in: 0, out: 2 }]]));
  assert.ok(!(await a.call('set_clip_properties', { clip_ids: ['c0'], properties: { shake: { strength: 100, speed: 10, rotation: 50, fade: 100 } } })).err);
  const times = Array.from({ length: 60 }, (_, i) => i / 30), one = await boxes(times), size = (l) => Math.max(...l.map((v) => Math.hypot(v[0], v[1])));
  assert.deepEqual(one, await boxes(times));
  assert.ok(size(one.slice(0, 15)) > 0.03, 'it moves');
  assert.ok(size(one.slice(-6)) < 0.006, 'it has calmed down');
  await run(() => { const q = window.__qveDebug; q.actions.seek(1); q.editor.set({ selection: ['c0'] }); });
  await a.tool('split_clip', { clip_ids: ['c0'], time: 1 });
  const second = await boxes([1.1, 1.3], 1);
  second.forEach((v, i) => v.forEach((x, k) => assert.ok(Math.abs(x - one[[33, 39][i]][k]) < 1e-6, 'goes on after a cut')));
  assert.ok(!(await a.call('set_keyframes', { clip_id: 'c0', property: 'shake.strength', keyframes: [{ time: 0, value: 0 }, { time: 1, value: 100 }] })).err, 'keyframes');
});

test('the film looks: each one compiles, draws something, and lands in the project', { skip: NO_GRAPHICS }, async () => {
  const got = (await a.tool('list_shaders', {})).data.film_looks.map((d) => d.id);
  assert.equal(got.length, 7);
  for (const id of got) {
    await run(() => F.set([['video', 0, 1.5, { media: 'patch.mp4', in: 0, out: 1.5 }], ['video', 1.5, 0.5, { media: 'ramp.mp4', in: 0.4, out: 0.9 }]]));
    const spots = Array.from({ length: 60 }, (_, i) => [((i * 37) % 60) / 60, i / 60]), t = 0.25, before = await still(t, spots), cut = await still(1.4, spots);
    const def = (await a.tool('get_shader', { shader_id: id })).data;
    assert.ok(!def.errors, `${id}: ${def.errors}`);
    const r = def.kind === 'effect' ? await a.call('apply_effect', { effect_id: id, start: 0, duration: 1.5 }) : def.kind === 'generator' ? await a.call('add_generator', { shader_id: id, start: 0, duration: 1 }) : await a.call('apply_transition', { transition_id: id, clip_id: 'c1', duration: 0.6 });
    assert.ok(!r.err, `${id}: ${r.text}`);
    const now = await still(def.kind === 'transition' ? 1.4 : t, spots), was = def.kind === 'transition' ? cut : before;
    assert.ok(now.filter((p, i) => p.some((v, k) => Math.abs(v - was[i][k]) > 6)).length > 3, `${id} changes the picture`);
    assert.ok((await a.project()).shaders[id], `${id} is in the project`);
  }
});

test('Auto draws what fits the viewer, looks like Full there, and playback is measured', { skip: NO_GRAPHICS }, async () => {
  const look = async (quality) => {
    await run((quality) => { F.set([['video', 0, 2, { media: 'ramp.mp4', in: 0, out: 2, scale: 60, rotation: 20 }]]); const q = window.__qveDebug; q.setProject((p) => ({ ...p, canvas: { ...p.canvas, w: 3840, h: 2160 } })); window.__qveViewer.setQuality(quality); q.actions.seek(1.5); }, quality);
    await a.page.waitForTimeout(600); await settled(a.page);
    return run(() => { const c = document.querySelector('.stage canvas, .viewer canvas'), d = document.createElement('canvas'); d.width = 160; d.height = 90; const g = d.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, 160, 90); return { w: c.width, need: Math.round(c.clientWidth * devicePixelRatio), px: [...g.getImageData(0, 0, 160, 90).data] }; });
  };
  const full = await look('full'), auto = await look('auto');
  assert.ok(auto.w < full.w && auto.w >= auto.need * 0.98 && auto.w <= auto.need * 1.1, `auto ${auto.w}, full ${full.w}, shown ${auto.need}`);
  const diff = auto.px.reduce((n, v, i) => n + Math.abs(v - full.px[i]), 0) / auto.px.length;
  assert.ok(diff < 1.5, `differs by ${diff}`);
  const r = await a.tool('measure_playback', { from: 0, to: 1 });
  assert.match(r.text, /lost/i);
});
