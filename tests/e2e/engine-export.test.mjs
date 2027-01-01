// Export: colors through the GPU path, stopping at any stage, and clear errors.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { launch, build, settled } from './app.mjs';

let a, page, exportsDir;
before(async () => {
  a = await launch({ media: ['landscape.mp4', 'silent.mp4'] });
  page = a.page;
  exportsDir = path.join(a.data, 'exports');
  await build(page, ['landscape.mp4']);
  await settled(page, 1000);
});
after(() => a?.close());

const files = () => (fs.existsSync(exportsDir) ? fs.readdirSync(exportsDir) : []);
/** ffmpeg processes this app started. */
const encoders = () => {
  const pid = a.app.process().pid;
  if (process.platform === 'win32') return [];
  return execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n')
    .filter((l) => Number(l.trim().split(/\s+/)[1]) === pid && /ffmpeg/.test(l) && /rawvideo/.test(l));
};
const gone = async () => {
  for (let i = 0; i < 40 && (encoders().length || files().length); i++) await page.waitForTimeout(100);
  assert.deepEqual(encoders(), [], 'ffmpeg still running');
  assert.deepEqual(files(), [], 'files left behind');
};

test('frames converted on the GPU match the ones ffmpeg converts', async () => {
  const worst = await page.evaluate(async () => {
    const { Renderer } = __qveDebug.renderer;
    const out = {};
    for (const [media, w, h] of [['landscape.mp4', 1920, 1080], ['landscape.mp4', 960, 540], ['silent.mp4', 1280, 720]]) {
      const get = async (yuv) => { const r = await fetch(`/api/frames?media=${media}&from=1&dur=0.03&fps=30&w=${w}&h=${h}${yuv ? '&yuv=1' : ''}`); return { r, d: new Uint8Array(await r.arrayBuffer()) }; };
      const A = await get(false), B = await get(true);
      const [matrix, range] = B.r.headers.get('X-Color').split(' ');
      const r = new Renderer(new OffscreenCanvas(w, h));
      r.setOutput(w, h, w, h, '#000000');
      const shot = () => { r.draw({ items: [{ type: 'layer', layer: { key: 'k', box: { cx: w / 2, cy: h / 2, w, h, rot: 0 }, opacity: 1, blend: 'normal', graded: false, flipH: false, flipV: false } }] }, false); return r.readPixels(); };
      r.uploadRaw('k', A.d, w, h); const x = shot();
      r.uploadYuv('k', B.d, w, h, { format: B.r.headers.get('X-Pixel-Format'), matrix, full: range === 'pc' }); const y = shot();
      let far = 0;
      for (let i = 0; i < x.length; i++) if (Math.abs(x[i] - y[i]) > 2) far++;
      r.dispose();
      out[`${media} ${w}`] = [B.r.headers.get('X-Pixel-Format'), far / x.length];
    }
    return out;
  });
  assert.equal(worst['landscape.mp4 1920'][0], 'yuv420p');
  assert.equal(worst['landscape.mp4 960'][0], 'yuv444p');
  for (const [k, [, share]] of Object.entries(worst)) assert.ok(share < 1e-3, `${k}: ${share}`);
});

test('canceling leaves nothing behind at any stage', async () => {
  for (const when of ['before the job', 'at the start', 'while rendering', 'while finishing']) {
    const status = await page.evaluate(async (when) => {
      const q = __qveDebug, stop = new AbortController();
      const opts = { name: 'cancel', format: 'h264', resolution: 'source', quality: 'standard', mute: false, range: { from: 0, to: 4 } };
      if (when === 'before the job') stop.abort();
      if (when === 'while finishing') Object.assign(opts, { resolution: 240, range: { from: 0, to: 0.5 } });
      try {
        const run = await q.exporter.runExport(opts, (p, l) => { if ((when === 'while rendering' && p > 0.2) || (when === 'while finishing' && l === 'Finishing')) stop.abort(); }, undefined, stop.signal);
        if (when === 'at the start') stop.abort();
        return (await run.done).status;
      } catch (e) { return e.message; }
    }, when);
    // The encoder may win the race at the very end; then there is a finished file.
    if (when === 'while finishing' && status === 'done') { for (const f of files()) fs.rmSync(path.join(exportsDir, f)); continue; }
    assert.equal(status, 'canceled', when);
    await gone();
  }
});

test('the queue reports a cancel and goes on with the next export', async () => {
  const r = await page.evaluate(async () => {
    const Q = __qveDebug.exportQueue;
    const o = { format: 'h264', resolution: 240, quality: 'standard', mute: true };
    const one = Q.enqueueExport({ ...o, name: 'one', resolution: 'source' }, ''), two = Q.enqueueExport({ ...o, name: 'two', range: { from: 0, to: 0.5 } }, '');
    await new Promise((x) => setTimeout(x, 700));
    Q.cancelExport(one);
    const of = (id) => Q.queue.get().items.find((i) => i.id === id);
    for (let i = 0; i < 200 && !['done', 'error'].includes(of(two).status); i++) await new Promise((x) => setTimeout(x, 100));
    return [of(one).status, of(two).status];
  }).catch((e) => String(e));
  assert.deepEqual(r, ['canceled', 'done']);
  assert.deepEqual(files(), ['two.mp4']);
  fs.rmSync(path.join(exportsDir, 'two.mp4'));
});

test('errors say what is wrong', async () => {
  const run = (opts, edit = '') => page.evaluate(async ([opts, edit]) => {
    const q = __qveDebug, snap = structuredClone(q.exporter.snapshotEdit());
    if (edit === 'unknown') snap.project.clips[0].media = 'gone.mp4';
    try {
      const run = await q.exporter.runExport({ name: 'bad', format: 'h264', resolution: 360, quality: 'standard', mute: true, ...opts }, () => {}, snap);
      const j = await run.done;
      return `${j.status} ${j.error ?? ''}`;
    } catch (e) { return e.message; }
  }, [opts, edit]);
  assert.match(await run({ range: { from: 2, to: 2 } }), /range to export is empty/);
  assert.match(await run({}, 'unknown'), /gone\.mp4.*can’t be read/);
  // The file disappears from the media folder while the app is open.
  const file = path.join(a.data, 'media', 'landscape.mp4');
  fs.renameSync(file, file + '.away');
  try { assert.match(await run({ range: { from: 0, to: 1 } }), /landscape\.mp4/); } finally { fs.renameSync(file + '.away', file); }
  // The encoder can't write (full or read-only disk): its own words, not "Upload interrupted".
  if (process.platform !== 'win32') {
    await gone(); // the export before this one still deletes its half file
    fs.chmodSync(exportsDir, 0o555);
    try { assert.match(await run({ range: { from: 0, to: 1 } }), /Permission denied/); } finally { fs.chmodSync(exportsDir, 0o755); }
  }
  await gone();
});
