// The paused preview and the export show the same source frame, and the right one.
// Every source frame carries its own number as ten black or white bars.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FFMPEG } from '../../server/bin.js';
import { launch } from './app.mjs';

const RATES = { 'n23.mp4': '24000/1001', 'n29.mp4': '30000/1001', 'n30.mp4': '30', 'n60.mp4': '60' };
const BITS = 10;
let a, page;
before(async () => {
  a = await launch({
    seed: (data) => {
      for (const [name, rate] of Object.entries(RATES)) execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=black:size=640x360:rate=${rate}:duration=6`,
        '-vf', `geq=lum='if(bitand(N,pow(2,floor(X*${BITS}/W))),235,16)':cb=128:cr=128`, '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', path.join(data, 'media', name)]);
    },
  });
  page = a.page;
  await page.waitForFunction(() => __qveDebug.editor.get().media.length >= 4);
  await page.evaluate((BITS) => {
    __qveDebug.appState.app.set({ homeOpen: false, tourOpen: false });
    window.__number = () => {
      const c = document.createElement('canvas'); c.width = 640; c.height = 360;
      const x = c.getContext('2d'); x.drawImage(document.querySelector('.viewer canvas'), 0, 0, 640, 360);
      let n = 0;
      for (let b = 0; b < BITS; b++) if (x.getImageData(Math.floor((b + 0.5) * 640 / BITS), 180, 1, 1).data[0] > 128) n += 2 ** b;
      return n;
    };
  }, BITS);
});
after(() => a?.close());

/** Numbers of the source frames in an exported file, in order. */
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

async function compare(media, fps, { nest, ...clip }, truth) {
  const name = `f-${media}-${fps}-${JSON.stringify(clip).replace(/\W+/g, '_')}`;
  const r = await page.evaluate(async ([media, fps, clip, name, nest]) => {
    const q = __qveDebug, P = q.project, wait = (ms) => new Promise((x) => setTimeout(x, ms));
    const item = q.editor.get().media.find((m) => m.name === media);
    let p = { ...P.EMPTY_PROJECT, canvas: { ...P.DEFAULT_CANVAS, auto: false, w: 640, h: 360, fps: fps ?? item.fps } };
    const tr = P.newTrack('media', p); p = P.insertTrack(p, tr);
    const c = P.newClip('video', tr.id, 0, 4, { media, in: 0, out: 5, ...clip });
    // Nested: the clip sits in a compound clip that starts half a second into it.
    const box = nest && P.newClip('compound', tr.id, 0, P.clipDur(c) - 0.5, { nest: 'n1', in: 0.5, out: P.clipDur(c) });
    q.setProject(() => (nest ? { ...p, clips: [box], compounds: { n1: { id: 'n1', name: 'N', tracks: p.tracks, clips: [c] } } } : { ...p, clips: [c] }));
    const F = p.canvas.fps, total = Math.round(P.clipDur(box || c) * F), seen = [];
    await wait(600);
    for (let i = 0; i < 45; i++) {
      const f = (i * 37) % total;
      q.actions.seek(f / F);
      await new Promise((x) => requestAnimationFrame(() => requestAnimationFrame(x)));
      const el = q.engine.elementFor(box ? box.id + '>' + c.id : c.id);
      for (let k = 0; k < 200 && el.seeking; k++) await wait(5);
      await wait(40);
      seen.push([f, __number()]);
    }
    const run = await q.exporter.runExport({ name, format: 'h264', resolution: 'source', quality: 'high', mute: true }, () => {});
    return { seen, F, total, file: (await run.done).fileName };
  }, [media, fps, clip, name, nest]);
  const file = path.join(a.data, 'exports', r.file), wrote = numbers(file);
  fs.rmSync(file);
  assert.equal(wrote.length, r.total, 'frames written');
  const off = r.seen.filter(([f, n]) => n !== wrote[f]).map(([f, n]) => `frame ${f}: preview ${n}, export ${wrote[f]}`);
  const wrong = truth ? wrote.map((n, f) => [f, n]).filter(([f, n]) => n !== truth(f)).map(([f, n]) => `frame ${f}: export ${n}, should be ${truth(f)}`) : [];
  assert.deepEqual({ off: off.slice(0, 6), offCount: off.length, wrong: wrong.slice(0, 6), wrongCount: wrong.length }, { off: [], offCount: 0, wrong: [], wrongCount: 0 });
}

for (const media of Object.keys(RATES)) {
  test(`${media}: whole clip at its own frame rate`, () => compare(media, null, {}, (f) => f));
  test(`${media}: trimmed off the frame grid`, () => compare(media, null, { in: 1.2345, out: 4.5 }));
  test(`${media}: in a 24 fps and a 60 fps edit`, async () => { await compare(media, 24, {}); await compare(media, 60, {}); });
  test(`${media}: 2x and 0.4x speed`, async () => { await compare(media, null, { speed: 2 }, (f) => f * 2); await compare(media, null, { speed: 0.4, out: 2 }); });
}

test('halfway between two frames the later one shows, evenly', async () => {
  await compare('n30.mp4', null, { speed: 2.5, out: 5.5 }, (f) => Math.floor(f * 2.5 + 0.5));
  await compare('n30.mp4', null, { speed: 0.5, out: 2, in: 0.1 }, (f) => 3 + Math.floor(f * 0.5 + 0.5));
});

test('speed curves and compound clips', async () => {
  await compare('n30.mp4', null, { curve: [{ x: 0, y: 0.5 }, { x: 0.4, y: 3 }, { x: 1, y: 0.7 }] });
  await compare('n23.mp4', 30, { curve: [{ x: 0, y: 2 }, { x: 0.5, y: 0.3 }, { x: 1, y: 1.5 }] });
  await compare('n30.mp4', null, { nest: true }, (f) => f + 15);
  await compare('n60.mp4', 30, { nest: true, speed: 2, in: 0.5 });
});
