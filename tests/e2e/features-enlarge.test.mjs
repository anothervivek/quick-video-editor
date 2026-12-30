// AI enlargement from the inspector, with the clip still playing the same moment,
// and an AV1 export of the result.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { NO_GRAPHICS, SLOW, build, launch, settled } from './app.mjs';
import { FFMPEG, FFPROBE } from '../../server/bin.js';
import { MEDIA } from './media.mjs';

let a, ids;
before(async () => {
  a = await launch({ seed: (data) => execFileSync(FFMPEG, ['-v', 'error', '-y', '-t', '4', '-i', path.join(MEDIA, 'landscape.mp4'), '-vf', 'scale=160:90', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(data, 'media', 'small.mp4')]) });
  ids = await build(a.page, ['small.mp4']);
});
after(() => a?.close());

const clip = () => a.page.evaluate((id) => window.__qveDebug.editor.get().project.clips.find((c) => c.id === id), ids[0]);

test('a clip enlarged in place, and undone in one step', async (t) => {
  const { page } = a;
  let last = null;
  page.on('response', (r) => { if (/api\/upscale\//.test(r.url())) r.json().then((j) => { last = j; }, () => {}); });
  t.after(() => t.diagnostic(`last heard: ${JSON.stringify({ ...last, item: undefined })}`));
  await page.evaluate((id) => {
    const q = window.__qveDebug;
    q.editor.set((s) => ({ selection: [id], project: { ...s.project, clips: s.project.clips.map((c) => (c.id === id ? { ...c, in: 2, out: 3 } : c)) } }));
  }, ids[0]);
  await page.locator('.section-title', { hasText: 'Enlarge with AI' }).click({ timeout: 10_000 * SLOW });
  await page.getByRole('button', { name: '160×90 → 320×180' }).click();
  await page.waitForFunction((id) => window.__qveDebug.editor.get().project.clips.find((c) => c.id === id).media !== 'small.mp4', ids[0], { timeout: 60_000 * SLOW });
  const c = await clip();
  assert.equal(c.media, 'small (2x).mp4');
  assert.ok(Math.abs(c.in - 1) < 0.01 && Math.abs(c.out - 2) < 0.01, `${c.in} to ${c.out}`); // a second of room was kept before it
  const m = await page.evaluate(() => window.__qveDebug.editor.get().media.find((x) => x.name === 'small (2x).mp4'));
  assert.deepEqual([m.width, m.height, m.hasAudio], [320, 180, true]);
  // The same moment, only larger.
  const out = execFileSync(FFMPEG, ['-v', 'error', '-ss', '2', '-t', '1', '-i', path.join(a.data, 'media', 'small.mp4'), '-ss', '1', '-t', '1', '-i', path.join(a.data, 'media', 'small (2x).mp4'), '-lavfi', '[0:v]setpts=PTS-STARTPTS[x];[1:v]scale=160:90:flags=area,setpts=PTS-STARTPTS[y];[x][y]psnr=stats_file=-', '-an', '-f', 'null', '-'], { encoding: 'utf8' });
  const psnr = [...out.matchAll(/psnr_y:([\d.]+|inf)/g)].map((x) => (x[1] === 'inf' ? 99 : Number(x[1])));
  assert.ok(psnr.length >= 25 && Math.min(...psnr) > 20, `frames differ: ${Math.min(...psnr)} dB over ${psnr.length}`);
  await page.evaluate(() => window.__qve.undo());
  const back = await clip();
  assert.deepEqual([back.media, back.in, back.out], ['small.mp4', 2, 3]);
  assert.deepEqual(a.errors, []);
});

test('AV1: an MP4 this app can read again', { skip: NO_GRAPHICS }, async () => {
  const { page } = a;
  await settled(page);
  const r = await page.evaluate(() => window.__qveDebug.mcp.runTool('export', { format: 'av1', name: 'av1 test', wait_seconds: 200 }));
  assert.ok(!r.isError, JSON.stringify(r));
  const file = path.join(a.data, 'exports', 'av1 test.mp4');
  const v = JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type,color_space:format=duration', '-of', 'json', file], { encoding: 'utf8' }));
  assert.deepEqual(v.streams.map((s) => s.codec_name), ['av1', 'aac']);
  assert.equal(v.streams[0].color_space, 'bt709');
  const frames = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-map', '0:v', '-vf', 'scale=16:9,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1e8 }).length / 144;
  assert.ok(Math.abs(frames - 30) <= 1, `${frames} frames`);
  assert.ok(Math.abs(v.format.duration - 1) < 0.1, `${v.format.duration} s`);
  assert.deepEqual(a.errors, []);
});
