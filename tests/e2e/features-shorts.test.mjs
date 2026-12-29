// Shorts from the panel: the moments listed, a project and a video made of one,
// and the open edit untouched. Set words stand in for speech recognition.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SLOW, launch } from './app.mjs';
import { FFPROBE } from '../../server/bin.js';

let a;
const words = [];
before(async () => {
  a = await launch({ media: ['landscape.mp4'], settings: {} });
  const say = (text, t) => { for (const w of text.split(' ')) { words.push({ text: w, t0: t, t1: t + 0.22 }); t += 0.25; } };
  say('We were just setting up the room.', 0.2);
  say('Why does nobody check the rope first?', 2.6);
  say('It broke at forty meters.', 6); // after a pause of about two seconds
  say('That is why I check it twice.', 7.4);
  await a.page.route('**/api/captions', (r) => r.fulfill({ json: { id: 'x', state: 'done', progress: 1, language: 'en', segments: [{ t0: 0, t1: 12, words }] } }));
});
after(() => a?.close());

test('a short: found, cut, captioned, framed and exported', async (t) => {
  const { page } = a;
  const before = await page.evaluate(() => {
    const q = window.__qveDebug;
    q.appState.app.set({ homeOpen: false });
    q.actions.addMedia(q.editor.get().media[0]);
    localStorage.setItem('qve.shorts', JSON.stringify({ follow: false }));
    q.editor.set({ leftTab: 'shorts' });
    return JSON.stringify(q.editor.get().project);
  });
  // The panel's own lengths start at 14 s: the assistant's tool takes any.
  const found = await page.evaluate(() => window.__qveDebug.mcp.runTool('find_shorts', { min: 5, max: 9, count: 1 }));
  assert.ok(!found.isError, JSON.stringify(found));
  await page.waitForSelector('.sh-item');
  assert.equal(await page.locator('.sh-title').inputValue(), 'Why does nobody check the rope first?');
  await page.getByRole('button', { name: 'Make 1 video' }).click();
  await page.waitForSelector('.sh-foot button[title^="Open"]', { timeout: 30_000 * SLOW });
  assert.equal(await page.evaluate(() => JSON.stringify(window.__qveDebug.editor.get().project)), before, 'the open edit changed');

  const name = 'Short - Why does nobody check the rope first';
  const { project: p } = JSON.parse(fs.readFileSync(path.join(a.data, 'projects', `${name}.qve.json`), 'utf8'));
  assert.deepEqual([p.canvas.w, p.canvas.h], [1080, 1920]);
  const videos = p.clips.filter((c) => c.kind === 'video').sort((x, y) => x.start - y.start);
  assert.equal(videos.length, 2, 'the long pause is cut out');
  const end = Math.max(...videos.map((c) => c.start + c.out - c.in));
  assert.ok(Math.abs(videos[0].in - 2.4) < 0.1, `starts at ${videos[0].in}`);
  assert.ok(end > 4.5 && end < 6.5, `${end} s long`);
  const captions = p.clips.filter((c) => c.track === p.tracks.find((t) => t.name === 'Captions').id);
  const broke = captions.find((c) => /It broke/i.test(c.text.content));
  assert.ok(broke && Math.abs(broke.start - videos[1].start - 0.18) < 0.1, `caption at ${broke?.start}, words from ${videos[1].start + 0.18}`);
  assert.ok(captions.every((c) => c.start >= 0 && c.start < end));
  assert.equal(p.clips.filter((c) => c.text?.content.startsWith('Why does nobody')).length >= 1, true);

  const file = path.join(a.data, 'exports', `${name}.mp4`);
  // Without a graphics card this takes minutes: it may be slow, but not stand still.
  let job, moved = Date.now();
  for (const t0 = Date.now(); ; await page.waitForTimeout(500)) {
    const [now] = await page.evaluate(() => window.__qveDebug.exportQueue.queue.get().items.map(({ status, progress, error }) => ({ status, progress, error })));
    if (now?.progress !== job?.progress) moved = Date.now();
    job = now;
    if (/done|error/.test(job?.status)) { t.diagnostic(`exported in ${((Date.now() - t0) / 1000).toFixed(0)} s`); break; }
    assert.ok(Date.now() - moved < 60_000 * SLOW, `stuck: ${JSON.stringify(job)}`);
  }
  assert.equal(job.status, 'done', job.error);
  const v = JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file], { encoding: 'utf8' }));
  const s = v.streams.find((x) => x.codec_type === 'video');
  assert.deepEqual([s.width, s.height], [1080, 1920]);
  assert.ok(v.streams.some((x) => x.codec_type === 'audio'));
  assert.ok(Math.abs(v.format.duration - end) < 0.15, `${v.format.duration} s, expected ${end}`);
  assert.deepEqual(a.errors, []);
});
