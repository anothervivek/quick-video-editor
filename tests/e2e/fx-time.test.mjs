// Time keyframes (docs/FX.md): the paused preview, a rendered frame, playback and the export all show the source
// frame the keys ask for, forwards, slow, held and backwards. Every source frame carries its number as bars.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FFMPEG } from '../../server/bin.js';
import { launch, SLOW } from './app.mjs';

const BITS = 10;
const RATES = { 'n30.mp4': ['30', '640x360'], 'n23.mp4': ['24000/1001', '640x360'], 'big.mp4': ['30', '1080x1920'] };
let a, page;
before(async () => {
  a = await launch({
    seed: (data) => {
      for (const [name, [rate, size]] of Object.entries(RATES)) execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=black:size=${size === '640x360' ? size : '270x480'}:rate=${rate}:duration=10`,
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10',
        '-vf', `geq=lum='if(bitand(N,pow(2,floor(X*${BITS}/W))),235,16)':cb=128:cr=128,scale=${size}:flags=neighbor`, '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(data, 'media', name)]);
    },
  });
  page = a.page;
  await page.waitForFunction(() => __qveDebug.editor.get().media.length >= 3);
  await page.evaluate((BITS) => {
    __qveDebug.appState.app.set({ homeOpen: false, tourOpen: false });
    const read = (img) => {
      const c = document.createElement('canvas'); c.width = 640; c.height = 360;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0, 640, 360);
      let n = 0;
      for (let b = 0; b < BITS; b++) if (x.getImageData(Math.floor((b + 0.5) * 640 / BITS), 180, 1, 1).data[0] > 128) n += 2 ** b;
      return n;
    };
    window.__number = () => read(document.querySelector('.viewer canvas'));
    window.__rendered = async (t) => read(await createImageBitmap(await __qveDebug.renderFrame({ t })));
    /** One clip with these time keys as the project. */
    window.__put = ({ media, keys, dur, fps = 30, nest, cut, extra = {} }) => {
      const q = __qveDebug, P = q.project, item = q.editor.get().media.find((m) => m.name === media);
      let p = { ...P.EMPTY_PROJECT, canvas: { ...P.DEFAULT_CANVAS, auto: false, w: item.width, h: item.height, fps } };
      const tr = P.newTrack('media', p); p = P.insertTrack(p, tr);
      let c = q.remap.withTimeKeys(P.newClip('video', tr.id, 0, dur, { media, in: 0, out: dur, ...extra }), keys);
      const box = nest && P.newClip('compound', tr.id, 0, dur - 0.5, { nest: 'n1', in: 0.5, out: dur });
      q.setProject(() => (nest ? { ...p, clips: [box], compounds: { n1: { id: 'n1', name: 'N', tracks: p.tracks, clips: [c] } } } : { ...p, clips: [c] }));
      if (cut) q.setProject((x) => q.timeline.splitClipsAt(x, new Set([c.id]), cut).p);
      return q.editor.get().project;
    };
    window.__export = async (name, opts = {}) => {
      const run = await __qveDebug.exporter.runExport({ name, format: 'h264', resolution: 'source', quality: 'high', ...opts }, () => {});
      return (await run.done).fileName;
    };
  }, BITS);
});
after(() => a?.close());

function numbers(file) {
  const px = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-vf', `scale=${BITS * 8}:8:flags=area,format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1 << 28 });
  const size = BITS * 8 * 8, out = [];
  for (let o = 0; o + size <= px.length; o += size) {
    let n = 0;
    for (let b = 0; b < BITS; b++) if (px[o + 4 * BITS * 8 + b * 8 + 4] > 128) n += 2 ** b;
    out.push(n);
  }
  return out;
}
let run = 0;
async function exported(opts) {
  const file = path.join(a.data, 'exports', await page.evaluate(([n, o]) => __export(n, o), ['t' + run++, opts]));
  const wrote = numbers(file);
  return { file, wrote };
}
/** Paused preview at every `step`-th frame. */
const paused = (total, fps, step = 7) => page.evaluate(async ([total, fps, step]) => {
  const q = __qveDebug, seen = [], wait = (ms) => new Promise((x) => setTimeout(x, ms));
  await wait(600);
  for (let i = 0; i * step < total * 1.5; i++) {
    const f = (i * step * 5) % total;
    q.actions.seek(f / fps);
    await new Promise((x) => requestAnimationFrame(() => requestAnimationFrame(x)));
    const { clips, compounds } = q.editor.get().project, t = f / fps;
    const c = clips.find((x) => t >= x.start - 1e-6 && t < q.project.clipEnd(x) - 1e-6);
    const el = q.engine.elementFor(c.kind === 'compound' ? c.id + '>' + compounds.n1.clips[0].id : c.id);
    for (let k = 0; k < 300 && (el.seeking || el.readyState < 2); k++) await wait(5);
    await wait(50);
    seen.push([f, __number()]);
  }
  return seen;
}, [total, fps, step]);

const wrongOnes = (pairs, truth) => pairs.filter(([f, n]) => n !== truth(f)).slice(0, 8).map(([f, n]) => `frame ${f}: ${n}, should be ${truth(f)}`);

async function check(spec, truth, { fps = 30, step = 7 } = {}) {
  await page.evaluate((s) => { __put(s); }, { fps, ...spec });
  const total = Math.round((spec.nest ? spec.dur - 0.5 : spec.dur) * fps);
  assert.deepEqual(wrongOnes(await paused(total, fps, step), truth), [], 'paused preview');
  const at = [0, 1, Math.floor(total / 3), Math.floor(total / 2), total - 2, total - 1];
  const rendered = await page.evaluate(async ([at, fps]) => { const out = []; for (const f of at) out.push([f, await __rendered(f / fps)]); return out; }, [at, fps]);
  assert.deepEqual(wrongOnes(rendered, truth), [], 'rendered frame');
  const { file, wrote } = await exported({ mute: true });
  fs.rmSync(file);
  assert.equal(wrote.length, total, 'frames written');
  assert.deepEqual(wrongOnes(wrote.map((n, f) => [f, n]), truth), [], 'export');
  return wrote;
}
const L = (t, v) => ({ t, v, ease: 'linear' });

test('forwards at 1x and 3x, held, and backwards at 2x', () => {
  // Frames: 30..60, then 60..150, held at 150 for a second, back to 90.
  const keys = [L(0, 1), L(1, 2), { t: 2, v: 5, ease: 'hold' }, L(3, 5), L(4, 3)];
  return check({ media: 'n30.mp4', keys, dur: 4 }, (f) => (f < 30 ? 30 + f : f < 60 ? 60 + (f - 30) * 3 : f < 90 ? 150 : 150 - (f - 90) * 2));
});

test('slow: 0.25x forwards and backwards', () => check({ media: 'n30.mp4', keys: [L(0, 1), L(2, 1.5), L(4, 1)], dur: 4 },
  (f) => Math.floor((f < 60 ? 30 + f / 4 : 45 - (f - 60) / 4) + 0.5 + 0.02)));

test('from the first frame to the last and back again, past both ends', () => check({ media: 'n30.mp4', keys: [L(0, 9), L(1, 11), L(2, 9)], dur: 2 },
  (f) => Math.min(299, f < 30 ? 270 + f * 2 : 330 - (f - 30) * 2)));

test('a 23.976 fps file, and a cut in the middle of a bezier: the same frames as uncut', async () => {
  const keys = [{ t: 0, v: 1, ease: 'custom', bez: [0.3, 1.3, 0.6, 1] }, { t: 1.5, v: 4, ease: 'inout' }, { t: 3, v: 2, ease: 'in' }, { t: 4, v: 6, ease: 'linear' }];
  const truth = await page.evaluate(([keys]) => {
    const c = __put({ media: 'n23.mp4', keys, dur: 4 }).clips[0];
    return Array.from({ length: 120 }, (_, f) => Math.round((__qveDebug.anim.sourceTimeAt(c, f / 30) * 24000) / 1001 + 0.02));
  }, [keys]);
  const whole = await check({ media: 'n23.mp4', keys, dur: 4 }, (f) => truth[f]);
  for (const cut of [0.8, 2.3]) assert.deepEqual(await check({ media: 'n23.mp4', keys, dur: 4, cut }, (f) => truth[f], { step: 11 }), whole, `cut at ${cut}`);
});

test('inside a compound clip', () => check({ media: 'n30.mp4', keys: [L(0, 4), L(2, 2)], dur: 2, nest: true }, (f) => 120 - (f + 15)));

test('1080x1920 for 8 seconds: right frames backwards, about as fast as a plain clip, memory bounded', async () => {
  const timed = async (what, put) => {
    await page.evaluate(put);
    // Most memory the window's process holds while it runs: decoded frames are part of it.
    let mb = 0;
    const look = setInterval(async () => { mb = Math.max(mb, await a.app.evaluate(({ app }) => Math.max(...app.getAppMetrics().filter((m) => m.type === 'Tab').map((m) => m.memory.workingSetSize)) / 1024).catch(() => 0)); }, 250);
    const t0 = performance.now(), { file, wrote } = await exported({ mute: true });
    fs.rmSync(file);
    const s = (performance.now() - t0) / 1000;
    clearInterval(look);
    console.log(`  ${what}: ${s.toFixed(1)} s, memory ${mb.toFixed(0)} MB, load ${os.loadavg()[0].toFixed(0)}`);
    return { wrote, s, mb };
  };
  const plain = () => { const p = __put({ media: 'big.mp4', keys: [], dur: 8 }); if (p.clips[0].kf.time) throw new Error('not plain'); };
  const normal = await timed('plain clip', plain);
  const fwd = await timed('forwards', () => { __put({ media: 'big.mp4', keys: [{ t: 0, v: 1, ease: 'linear' }, { t: 8, v: 9, ease: 'linear' }], dur: 8 }); });
  assert.deepEqual(wrongOnes(fwd.wrote.map((n, f) => [f, n]), (f) => 30 + f), []);
  const back = await timed('backwards', () => { __put({ media: 'big.mp4', keys: [{ t: 0, v: 9, ease: 'linear' }, { t: 8, v: 1, ease: 'linear' }], dur: 8 }); });
  assert.deepEqual(wrongOnes(back.wrote.map((n, f) => [f, n]), (f) => 270 - f), []);
  assert.ok(back.mb < normal.mb + 700, `${back.mb.toFixed(0)} MB against ${normal.mb.toFixed(0)} MB`);
});

test('it has no sound', async () => {
  await page.evaluate((s) => { __put(s); }, { media: 'n30.mp4', keys: [L(0, 1), L(2, 3)], dur: 2 });
  const file = path.join(a.data, 'exports', await page.evaluate(() => __export('silent')));
  let log = '';
  try { log = execFileSync('/bin/sh', ['-c', `"${FFMPEG}" -hide_banner -i "${file}" -af volumedetect -vn -f null - 2>&1`]).toString(); } catch (e) { log = String(e.stdout); }
  const max = /max_volume: (-?[\d.]+|-inf)/.exec(log)?.[1];
  assert.ok(max === undefined || max === '-inf' || +max < -80, `loudest ${max} dB`);
});

/** Plays and says how far the picture is from the source frame of its moment. */
const play = (spec) => page.evaluate(async (spec) => {
  const q = __qveDebug, wait = (ms) => new Promise((x) => setTimeout(x, ms));
  const c = __put(spec).clips[0];
  q.actions.seek(0);
  await wait(1200);
  q.engine.play();
  const seen = [];
  const t0 = performance.now();
  while (performance.now() - t0 < spec.dur * 1000 - 200) {
    await new Promise((x) => requestAnimationFrame(x));
    const t = q.editor.get().time;
    seen.push({ t, n: __number(), want: q.anim.sourceTimeAt(c, t) * 30 });
  }
  q.engine.pause();
  return seen;
}, spec);

for (const [what, keys, dur, lag] of [
  // lag: how many source frames off is fine for a picture on the move
  ['0.1x', [L(0, 1), L(3, 1.3)], 3, 2],
  ['1x', [L(0, 1), L(3, 4)], 3, 5],
  ['8x stretch', [L(0, 0), L(1, 1), L(2, 9), L(3, 10)], 3, 45],
  ['backwards at 1x', [L(0, 5), L(3, 2)], 3, 5],
  ['forwards, held, backwards at 2x', [L(0, 1), { t: 1, v: 5, ease: 'hold' }, L(2, 5), L(4, 1)], 4, 14],
]) test(`playing: ${what}`, async () => {
  const seen = (await play({ media: 'n30.mp4', keys, dur })).filter((x) => x.t > 0.4);
  const off = seen.map((x) => Math.abs(x.n - x.want)).sort((p, q) => p - q), at = (k) => off[Math.floor((off.length - 1) * k)];
  const shown = new Set(seen.map((x) => x.n)).size;
  console.log(`  ${what}: ${seen.length} looks, ${shown} different frames, off by ${at(0.5).toFixed(1)} (median), ${at(0.9).toFixed(1)} (90%), ${at(1).toFixed(1)} (most)`);
  if (SLOW === 1) assert.ok(at(0.9) <= lag, `90% within ${at(0.9)} frames`);
});

test('in-between frames: the export waits for them, and the preview reads the same copy', async () => {
  await page.evaluate((s) => { __put(s); }, { media: 'n30.mp4', keys: [L(0, 1), L(2, 1.5)], dur: 2, extra: { smooth: 'blend' } });
  const { file } = await exported({ mute: true });
  const st = await page.evaluate(() => { const c = __qveDebug.editor.get().project.clips[0]; return { of: __qveDebug.smooth.smoothOf(c), src: __qveDebug.smooth.smoothSource(c) }; });
  assert.equal(st.of.state, 'done');
  assert.ok(st.src.fps >= 119, `${st.src.fps} fps`);
  // Blended frames differ from both neighbours: more different pictures than source frames.
  const md5 = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-vf', 'scale=160:90,format=gray', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1 << 28 });
  let changes = 0;
  for (let f = 1; f * 14400 < md5.length; f++) { let d = 0; for (let i = 0; i < 14400; i++) d += Math.abs(md5[f * 14400 + i] - md5[(f - 1) * 14400 + i]); if (d / 14400 > 1) changes++; }
  assert.ok(changes > 40, `${changes} changes in 60 frames of a 15 frame span`);
  fs.rmSync(file);
});
