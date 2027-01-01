// What runs by itself goes on over a cut, and compound clips play on in their transitions: pictures drawn before and
// after the cut are the same, in a still, in the preview and in the export.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FFMPEG } from '../../server/bin.js';
import { start } from './features-app.mjs';

const W = 320, H = 180;
let a;
before(async () => {
  a = await start({ make: {
    // Frame n carries n as 8 bars.
    'bars.mp4': ['-f', 'lavfi', '-i', 'color=black:s=320x180:r=30:d=6', '-vf', "geq=lum='if(bitand(N,pow(2,floor(X*8/W))),235,16)':cb=128:cr=128", '-c:v', 'libx264', '-qp', '6', '-pix_fmt', 'yuv420p'],
    // A white block that moves over black.
    'move.mp4': ['-f', 'lavfi', '-i', 'color=black:s=320x180:r=30:d=4', '-vf', "geq=lum='if(between(X-N*2,40,100),235,16)':cb=128:cr=128", '-c:v', 'libx264', '-qp', '6', '-pix_fmt', 'yuv420p'],
  } });
  await a.page.evaluate(({ W, H }) => {
    const q = window.__qveDebug, P = q.project;
    window.C = {
      sh: {
        gen: { id: 'gen', kind: 'generator', glsl: 'vec4 generate(vec2 uv) { return vec4(fract(uTime * 0.7 + uv.x), uProgress, fract(uSeed * 7.0 + uv.y), 1.0); }' },
        fx: { id: 'fx', kind: 'effect', glsl: 'vec4 effect(vec2 uv) { vec4 c = src(uv); return vec4(mix(c.rgb, vec3(fract(uTime * 0.7 + uv.x), uProgress, fract(uSeed * 7.0)), 0.7), 1.0); }' },
        echo: { id: 'echo', kind: 'effect', inputs: [{ key: 'last', label: 'L', from: 'previous' }], runup: 20, glsl: 'vec4 effect(vec2 uv) { vec4 c = src(uv); return vec4(mix(c.rgb, tex(last, uv).rgb, 0.8 * has_last), 1.0); }' },
        to: { id: 'to', kind: 'transition', glsl: 'vec4 transition(vec2 uv) { return to(uv); }' },
        from: { id: 'from', kind: 'transition', glsl: 'vec4 transition(vec2 uv) { return from(uv); }' },
      },
      set(clips, nest) {
        const tracks = ['effect', 'media', 'media'].map((type, i) => ({ ...P.newTrack(type, P.EMPTY_PROJECT), id: 'T' + i }));
        const make = (list, pre) => list.map(([kind, start, dur, x = {}], i) => P.newClip(kind, 'T' + (kind === 'effect' ? 0 : 2), start, dur, { id: pre + i, graded: false, ...x }));
        const p = P.normalizeProject({ ...P.EMPTY_PROJECT, canvas: { ...P.DEFAULT_CANVAS, auto: false, w: W, h: H, fps: 30 }, tracks, clips: make(clips, 'c'),
          compounds: nest ? { n1: { id: 'n1', name: 'N', tracks, clips: make(nest, 'n') } } : {}, shaders: Object.fromEntries(Object.values(C.sh).map((s) => ['sh:' + s.id, { name: s.id, params: [], ...s, id: 'sh:' + s.id }])) });
        q.engine.pause();
        q.editor.set({ project: p, past: [], future: [], selection: [], time: 0 });
      },
      async still(t) {
        const b = await createImageBitmap(await q.renderFrame({ t })), g = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true });
        g.drawImage(b, 0, 0, W, H);
        return [...g.getImageData(0, 0, W, H).data].filter((_, i) => i % 4 !== 3 && Math.floor(i / 4) % 7 === 0);
      },
      /** The number the bars of a picture say. */
      bars(img) {
        const g = new OffscreenCanvas(W, H).getContext('2d'); g.drawImage(img, 0, 0, W, H);
        let v = 0; for (let b = 0; b < 8; b++) if (g.getImageData(b * 40 + 20, 90, 1, 1).data[0] > 128) v += 2 ** b;
        return v;
      },
      cut: (id, t) => q.setProject((p) => q.timeline.splitClipsAt(p, new Set([id]), t).p),
      async export(name, format = 'h264') { return (await (await q.exporter.runExport({ name, format, resolution: 'source', quality: 'high', mute: true }, () => {})).done).fileName; },
    };
  }, { W, H });
});
after(() => a?.close());

const run = (fn, arg) => a.page.evaluate(fn, arg);
const stills = (frames) => run(async (fr) => { const o = []; for (const f of fr) o.push(await C.still(f / 30)); return o; }, frames);
let n = 0;
async function exported(vf = 'null', fmt = 'gray') {
  const file = path.join(a.data, 'exports', await run((x) => C.export(x), 'clock' + n++));
  const px = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-vf', `${vf},format=${fmt}`, '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1 << 29 });
  fs.rmSync(file);
  return px;
}
/** Every frame of the export as it was drawn: a PNG sequence, with no video compression in between. */
async function drawn() {
  const dir = path.join(a.data, 'exports', await run((x) => C.export(x, 'png'), 'clock' + n++));
  const px = execFileSync(FFMPEG, ['-v', 'error', '-start_number', '0', '-i', path.join(dir, 'frame_%05d.png'), '-vf', 'format=rgb24', '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1 << 29 });
  fs.rmSync(dir, { recursive: true });
  return px;
}
const most = (p, q) => { assert.equal(p.length, q.length); let m = 0; for (let i = 0; i < p.length; i++) { const d = Math.abs(p[i] - q[i]); if (d > m) m = d; } return m; };
const G = { effect: { id: 'sh:gen', params: {} } };

for (const [what, clips, cuts, nest] of [
  ['a generator', [['shader', 0, 3, G]], [['c0', 1]]],
  ['a generator with an effect that remembers', [['shader', 0, 3, { ...G, effects: [{ id: 'sh:echo', params: {} }] }]], [['c0', 1.2]]],
  ['a video with effects', [['video', 0, 3, { media: 'move.mp4', effects: [{ id: 'sh:fx', params: {} }, { id: 'sh:echo', params: {} }] }]], [['c0', 1.5]]],
  ['an effect clip', [['shader', 0, 3, G], ['effect', 0, 3, { effect: { id: 'sh:fx', params: {} } }]], [['c1', 1]]],
  ['a compound clip', [['compound', 0, 3, { nest: 'n1', in: 0.5, out: 3.5 }]], [['c0', 1.3]], [['shader', 0, 5, { ...G, effects: [{ id: 'sh:echo', params: {} }] }]]],
]) test(`split ${what}: the same pictures as before`, async () => {
  await run(([c, n]) => C.set(c, n), [clips, nest]);
  const frames = [0, 20, 29, 30, 31, 36, 39, 40, 45, 46, 60, 89];
  const was = await stills(frames), out = await drawn();
  await run((cs) => { for (const [id, t] of cs) C.cut(id, t); }, cuts);
  assert.equal(await run(() => __qveDebug.editor.get().project.clips.length), clips.length + 1);
  const now = await stills(frames), out2 = await drawn();
  frames.forEach((f, i) => assert.ok(most(was[i], now[i]) <= 1, `frame ${f}: off by ${most(was[i], now[i])}`));
  assert.ok(most(was[0], was[4]) > 40, 'the picture moves');
  // Rounding may move a color by one, and the one column where the ramp starts over by more. A frame drawn for another moment is off nearly everywhere.
  const size = W * H * 3;
  assert.equal(out.length, 90 * size); assert.equal(out2.length, out.length);
  for (let f = 0; f < 90; f++) {
    let off = 0;
    for (let i = f * size; i < (f + 1) * size; i++) if (Math.abs(out[i] - out2[i]) > 1) off++;
    assert.ok(off < size * 0.005, `exported frame ${f}: ${((100 * off) / size).toFixed(2)}% is different`);
  }
});

test('a compound clip keeps playing in both its transitions', async () => {
  const tr = (id) => ({ transition: { id: 'sh:' + id, dur: 1, params: {} } });
  const black = { effect: { id: 'sh:gen', params: {} } };
  const bars = (px) => { const out = []; for (let o = 0; o < px.length; o += 64) { let v = 0; for (let b = 0; b < 8; b++) if (px[o + b * 8 + 4] > 128) v += 2 ** b; out.push(v); } return out; };
  // Window 2..4 of a 6 s video at timeline 2..4: material on both sides. Then the same without any left.
  for (const [what, nest] of [['handles', [['video', 0, 6, { media: 'bars.mp4', in: 0, out: 6 }]]], ['two clips', [['video', 0, 3, { media: 'bars.mp4', in: 0, out: 3 }], ['video', 3, 3, { media: 'bars.mp4', in: 3, out: 6 }]]]]) {
    await run(([c, n]) => C.set(c, n), [[['shader', 0, 2, black], ['compound', 2, 2, { nest: 'n1', in: 2, out: 4, ...tr('to') }], ['shader', 4, 2, { ...black, ...tr('from') }]], nest]);
    const got = bars(await exported('scale=64:1:flags=area')), want = Array.from({ length: 90 }, (_, i) => 45 + i);
    assert.deepEqual(got.slice(45, 135), want, what + ', export');
    const still = await run(async () => { const o = []; for (const f of [46, 58, 90, 121, 133]) o.push(C.bars(await createImageBitmap(await __qveDebug.renderFrame({ t: f / 30 })))); return o; });
    assert.deepEqual(still, [46, 58, 90, 121, 133], what + ', still');
    // Preview, paused.
    const seen = await run(async () => {
      const q = __qveDebug, wait = (ms) => new Promise((r) => setTimeout(r, ms)), out = [];
      await wait(800);
      for (const f of [46, 58, 90, 121, 133]) {
        q.actions.seek(f / 30);
        await wait(700);
        out.push(C.bars(document.querySelector('.viewer canvas')));
      }
      return out;
    });
    assert.deepEqual(seen, [46, 58, 90, 121, 133], what + ', preview');
  }
});

test('keys outside the clip move it during a transition', async () => {
  const K = (t, v) => ({ t, v, ease: 'linear' }), tr = { transition: { id: 'sh:to', dur: 1, params: {} } };
  await run((c) => C.set(c), [['shader', 0, 2, G], ['shader', 2, 2, { ...G, ...tr, kf: { opacity: [K(-0.5, 0), K(0, 100)] } }]]);
  const px = await stills([46, 52, 58]);
  const sum = px.map((p) => p.reduce((x, y) => x + y, 0));
  assert.ok(sum[0] < sum[1] * 0.4 && sum[1] < sum[2] * 0.7, `${sum}`);
});

test('the curve editor shows keys outside the clip dimmed, and moves them there', async () => {
  const K = (t, v) => ({ t, v, ease: 'linear' }), { page } = a;
  await run((c) => { C.set(c); __qveDebug.editor.set({ selection: ['c0'] }); }, [['video', 1, 2, { media: 'move.mp4', in: 0, out: 2, kf: { scale: [K(-0.5, 80), K(1, 100), K(2.5, 120)] } }]]);
  // Drawn where it stays from the first moment: a quick click must not miss a point.
  const places = await page.evaluate(async () => {
    const out = [], at = () => { const b = document.querySelector('.curve-key')?.getBoundingClientRect(); if (b) out.push([b.x, b.y]); };
    const seen = new MutationObserver(at);
    seen.observe(document.body, { childList: true, subtree: true, attributes: true });
    document.querySelector('.kf-curve-btn').click();
    for (let i = 0; i < 20; i++) { await new Promise((r) => requestAnimationFrame(r)); at(); }
    seen.disconnect();
    return out;
  });
  assert.ok(places.length && places.every(([x, y]) => Math.hypot(x - places.at(-1)[0], y - places.at(-1)[1]) < 0.5), `the first point moved: ${JSON.stringify([places[0], places.at(-1)])}`);
  await page.locator('.curve-modal').waitFor();
  assert.deepEqual(await page.locator('.curve-key').evaluateAll((l) => l.map((e) => e.classList.contains('outside'))), [true, false, true]);
  assert.equal(await page.locator('.curve-outside').count(), 2);
  if (process.env.QVE_SHOTS) await page.screenshot({ path: path.join(process.env.QVE_SHOTS, 'curve-outside.png') });
  const drag = async (i, dx) => { const b = await page.locator('.curve-key').nth(i).boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y, { steps: 5 }); await page.mouse.up(); };
  const times = () => run(() => __qveDebug.editor.get().project.clips[0].kf.scale.map((k) => k.t));
  await drag(0, 40);
  const t = await times();
  assert.ok(t[0] > -0.5 && t[0] < 0, `${t}`);
  await drag(2, -600);
  const u = await times();
  assert.ok(u[2] > 1 && u[2] < 1.1 && u[0] === t[0], `${u}`);
  await page.keyboard.press('Escape');
});

test('a matte follows smooth in-between frames the way the picture does', async () => {
  // The video is its own matte: with both in step only the white block shows, full, over the gray canvas.
  const v = (matte) => [['video', 0, 4, { media: 'move.mp4', in: 1, out: 2, speed: 0.25, smooth: 'flow', ...(matte ? { matteMedia: 'move.mp4', removeBg: true } : {}) }]];
  await run((c) => C.set(c), v(false));
  const plain = await exported();
  await run((c) => { C.set(c); const q = __qveDebug; q.setProject((p) => ({ ...p, canvas: { ...p.canvas, background: '#404040' } })); }, v(true));
  const cut = await exported(), size = W * H;
  let steps = 0, worst = 0;
  for (const f of [0, 41, 119]) { const y = f * size + 90 * W; assert.ok(cut[y + 5] > 45 && plain[y + 5] < 25, `the black around the block is cut away: ${cut[y + 5]}, ${plain[y + 5]}`); }
  const edge = (px, f) => { let s = 0; for (let x = 0; x < W; x++) s += px[f * size + 90 * W + x] > 128 ? x : 0; return s; };
  for (let f = 0; f < 120; f++) { worst = Math.max(worst, Math.abs(edge(plain, f) - edge(cut, f)) / 60); if (f && edge(cut, f) !== edge(cut, f - 1)) steps++; }
  console.log(`  ${steps} of 119 frames move; block at most ${worst.toFixed(2)} px apart`);
  assert.ok(steps > 50, `${steps} steps`); // 30 without in-between frames
  assert.ok(worst < 1, `${worst} px`);
  // A matte a step behind would eat into the block: every row of it is white from edge to edge, in a still too.
  for (const f of [1, 41, 42, 43, 118]) {
    const px = await run(async (t) => { const g = new OffscreenCanvas(320, 180).getContext('2d'); g.drawImage(await createImageBitmap(await __qveDebug.renderFrame({ t })), 0, 0, 320, 180); return [...g.getImageData(0, 90, 320, 1).data].filter((_, i) => i % 4 === 0); }, f / 30);
    const row = [...cut.subarray(f * size + 90 * W, f * size + 91 * W)], white = (r) => r.filter((v) => v > 128).length;
    assert.ok(Math.abs(white(px) - white(row)) <= 1 && white(row) >= 58, `frame ${f}: ${white(px)} in the still, ${white(row)} in the export`);
  }
});

test('no page errors', () => assert.deepEqual(a.errors, []));
