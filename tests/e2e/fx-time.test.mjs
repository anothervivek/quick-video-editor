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
    const el = q.engine.elementFor(c.id);
    seen.push({ t, n: __number(), want: q.anim.sourceTimeAt(c, t) * 30, el: el && `${(el.currentTime * 30).toFixed(1)}${el.seeking ? ' seeking' : ''}${el.paused ? ' paused' : ''} x${el.playbackRate.toFixed(2)}` });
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
  if (SLOW === 1) assert.ok(at(0.9) <= lag, `90% within ${at(0.9)} frames: ${seen.filter((x) => Math.abs(x.n - x.want) > lag).filter((_, i) => i % 5 === 0).slice(0, 12).map((x) => `${x.t.toFixed(2)} s ${x.n} for ${x.want.toFixed(1)}, video ${x.el}`).join('; ')}`);
});

test('paused where it runs backwards: the frames before are read once the playhead rests', async () => {
  const r = await page.evaluate(async (s) => {
    const q = __qveDebug, wait = (ms) => new Promise((x) => setTimeout(x, ms));
    const real = window.fetch; let n = 0;
    window.fetch = (u, o) => { if (String(u).includes('/api/frames')) n++; return real(u, o); };
    __put(s);
    // Moving: nothing is read ahead.
    for (let i = 0; i < 10; i++) { q.actions.seek(1.5 + i / 30); await wait(60); }
    const moving = n;
    await wait(2500);
    const rested = n;
    await wait(1000);
    const later = n;
    q.actions.seek(0.5); await wait(2500); // forwards there
    window.fetch = real;
    return { moving, rested, later, forwards: n };
  }, { media: 'n30.mp4', keys: [L(0, 5), L(1, 7), L(4, 1)], dur: 4 });
  assert.equal(r.moving, 0);
  assert.ok(r.rested > 0 && r.rested <= 4, `${r.rested} reads`);
  assert.deepEqual([r.later, r.forwards], [r.rested, r.rested], 'read once, and only where it runs backwards');
});

for (const mode of ['blend', 'flow']) test(`in-between frames (${mode}): the export waits for them; paused, rendered and exported pictures match`, async () => {
  // 0.25x forwards, then 0.25x backwards.
  await page.evaluate((s) => { __put(s); }, { media: 'n30.mp4', keys: [L(0, 1), L(1, 1.25), L(2, 1)], dur: 2, extra: { smooth: mode } });
  const { file } = await exported({ mute: true });
  const st = await page.evaluate(() => { const c = __qveDebug.editor.get().project.clips[0]; return { of: __qveDebug.smooth.smoothOf(c), src: __qveDebug.smooth.smoothSource(c) }; });
  assert.equal(st.of.state, 'done');
  assert.ok(st.src.fps >= 119, `${st.src.fps} fps`);
  const S = 32, H = 18, size = S * H;
  const px = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-vf', `scale=${S}:${H}:flags=area,format=rgb24`, '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1 << 28 });
  fs.rmSync(file);
  assert.equal(px.length, size * 3 * 60);
  const seen = await page.evaluate(async ([S, H]) => {
    const q = __qveDebug, wait = (ms) => new Promise((x) => setTimeout(x, ms)), out = [];
    const small = (img) => {
      const a = new OffscreenCanvas(640, 360), x = a.getContext('2d'); x.drawImage(img, 0, 0, 640, 360);
      const d = x.getImageData(0, 0, 640, 360).data, r = new Array(S * H).fill(0);
      for (let i = 0; i < 640 * 360; i++) r[Math.floor(Math.floor(i / 640) / 20) * S + Math.floor((i % 640) / 20)] += d[i * 4 + 1] / 400;
      return r;
    };
    await wait(800);
    for (let f = 0; f < 60; f += 3) {
      q.actions.seek(f / 30);
      await new Promise((x) => requestAnimationFrame(() => requestAnimationFrame(x)));
      const el = q.engine.elementFor(q.editor.get().project.clips[0].id);
      for (let k = 0; k < 300 && (el.seeking || el.readyState < 2); k++) await wait(5);
      await wait(60);
      out.push({ f, paused: small(document.querySelector('.viewer canvas')), still: small(await createImageBitmap(await q.renderFrame({ t: f / 30 }))) });
    }
    return out;
  }, [S, H]);
  const far = (p, f) => p.reduce((n, v, i) => n + Math.abs(v - px[(f * size + i) * 3 + 1]), 0) / size;
  const worst = { paused: 0, still: 0 }, next = [];
  for (const x of seen) { for (const k of ['paused', 'still']) worst[k] = Math.max(worst[k], far(x[k], x.f)); next.push(far(x.still, x.f + 1)); }
  let changes = 0;
  for (let f = 1; f < 60; f++) { let d = 0; for (let i = 0; i < size * 3; i++) d += Math.abs(px[f * size * 3 + i] - px[(f - 1) * size * 3 + i]); if (d / size / 3 > 1) changes++; }
  console.log(`  ${mode}: ${st.src.fps} fps copy, furthest from the export: paused ${worst.paused.toFixed(1)}, still ${worst.still.toFixed(1)} of 255 (a frame later: up to ${Math.max(...next).toFixed(1)}); ${changes} of 59 frames change`);
  assert.ok(worst.paused < 4 && worst.still < 4, JSON.stringify(worst));
  if (mode === 'blend') assert.ok(changes > 40, `${changes} changes`); // plain frames would change 14 times
});

test('in-between frames that cannot be made stop the export with a reason', async () => {
  const r = await page.evaluate(async (s) => {
    const q = __qveDebug;
    const real = window.fetch;
    window.fetch = (u, o) => (/\/smooth\?/.test(u) ? Promise.resolve(Response.json({ state: 'error', progress: 0, error: 'test' })) : real(u, o));
    __put(s);
    try { const run = await q.exporter.runExport({ name: 'no', format: 'h264', resolution: 'source', quality: 'high', mute: true }, () => {}); await run.done; return 'exported'; } catch (e) { return e.message; } finally { window.fetch = real; }
  }, { media: 'n30.mp4', keys: [L(0, 6), L(2, 6.4)], dur: 2, extra: { smooth: 'blend' } });
  assert.match(r, /could not be made/);
});

test('Speed tab: on, drag a key, add, freeze, backwards, off; each one undo step', async () => {
  await page.evaluate(() => {
    const q = __qveDebug;
    const p = __put({ media: 'n30.mp4', keys: [], dur: 4, extra: { in: 2, out: 6 } });
    q.actions.select([p.clips[0].id]);
    q.actions.seek(1);
  });
  const clip = () => page.evaluate(() => __qveDebug.editor.get().project.clips[0]);
  const plain = await clip();
  await page.locator('.inspector, aside').getByRole('tab', { name: 'Speed' }).or(page.getByRole('button', { name: 'Speed', exact: true })).first().click();
  await page.getByText('Time remap', { exact: true }).first().click();
  await page.locator('.remap-tools').waitFor();
  const on = await clip();
  assert.deepEqual(on.kf.time.map((k) => [k.t, k.v]), [[0, 2], [4, 6]]);
  assert.equal(await page.locator('.speed-pt').count(), 2);
  const shot = process.env.QVE_SHOTS && ((n) => page.screenshot({ path: path.join(process.env.QVE_SHOTS, n + '.png') }));
  await page.getByRole('button', { name: 'Add key' }).click();
  assert.deepEqual((await clip()).kf.time.map((k) => k.t), [0, 1, 4]);
  // Drag the new key up: later in the source at the same moment.
  // In a small window the button has scrolled the graph under the tabs.
  await page.locator('.speed-pt').nth(1).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const pt = await page.locator('.speed-pt').nth(1).boundingBox();
  await page.mouse.move(pt.x + 6, pt.y + 6);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(pt.x + 6 + i, pt.y + 6 - i * 5);
  await page.mouse.up();
  const dragged = (await clip()).kf.time[1];
  assert.ok(dragged.v > 3.8 && dragged.t >= 1 && dragged.t < 1.4, JSON.stringify(dragged));
  await page.getByRole('button', { name: 'Smooth', exact: true }).last().click();
  assert.equal((await clip()).kf.time[1].ease, 'inout');
  await shot?.('remap');
  await page.evaluate(() => { __qveDebug.actions.seek(2); });
  await page.getByRole('button', { name: 'Freeze here' }).click();
  const frozen = (await clip()).kf.time;
  assert.equal(frozen.at(-1).v, frozen.at(-2).v);
  await page.getByRole('button', { name: 'Backwards from here' }).click();
  const back = (await clip()).kf.time;
  assert.ok(Math.abs(back.at(-2).v - back.at(-1).v - 2) < 1e-6);
  await page.getByRole('button', { name: 'Large graph' }).click();
  await page.locator('.curve-modal').waitFor();
  await shot?.('graph');
  await page.locator('.curve-modal button[title^="Close"]').click();
  // on, add, drag, ease, freeze, backwards
  for (let i = 0; i < 6; i++) await page.evaluate(() => __qveDebug.editing ? document.activeElement?.blur() : 0).then(() => page.keyboard.press('ControlOrMeta+z'));
  assert.deepEqual(await clip(), plain);
  await page.getByText('Time remap', { exact: true }).first().click();
  await page.getByText('Constant', { exact: true }).first().click();
  const off = await clip();
  assert.deepEqual([off.in, off.out, off.speed, off.kf.time], [2, 6, 1, undefined]);
});

test('tools: set_keyframes "time", describe_timeline, and speed refused', async () => {
  const r = await page.evaluate(async () => {
    const q = __qveDebug, id = __put({ media: 'n30.mp4', keys: [], dur: 4, extra: { in: 2, out: 6 } }).clips[0].id;
    const run = async (n, a) => { try { const x = await q.mcp.runTool(n, a); return { bad: !!x.isError, text: JSON.stringify(x) }; } catch (e) { return { bad: true, text: e.message }; } };
    const set = await run('set_keyframes', { clip_id: id, property: 'time', keyframes: [{ time: 0, value: 1 }, { time: 1, value: 3, bezier: [0.3, 0, 0.5, 1] }, { time: 4, value: 0 }] });
    const c = q.editor.get().project.clips[0];
    const say = await run('describe_timeline', {}), speed = await run('set_clip_properties', { clip_ids: [id], properties: { speed: 2 } });
    const past = await run('set_keyframes', { clip_id: id, property: 'time', keyframes: [{ time: 0, value: 40 }] });
    const clear = await run('set_keyframes', { clip_id: id, property: 'time', mode: 'clear' });
    return { set, c, say, speed, past, clear, after: q.editor.get().project.clips[0] };
  });
  assert.ok(!r.set.bad, r.set.text);
  assert.deepEqual(r.c.kf.time, [{ t: 0, v: 1, ease: 'linear' }, { t: 1, v: 3, ease: 'custom', bez: [0.3, 0, 0.5, 1] }, { t: 4, v: 0, ease: 'linear' }]);
  assert.equal(r.c.out - r.c.in, 4);
  assert.match(r.say.text, /time remap/);
  assert.ok(r.speed.bad && /time keyframes/.test(r.speed.text), r.speed.text);
  assert.ok(r.past.bad && /no second 40/.test(r.past.text), r.past.text);
  assert.ok(!r.clear.bad && !r.after.kf.time, r.clear.text);
});

test('no page errors', () => assert.deepEqual(a.errors, []));
