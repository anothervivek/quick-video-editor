// Working with takes and versions: multicam sync, transcript cuts, rough cut from
// a script, the edit check, versions, relinking lost files, crash recovery.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FFMPEG } from '../../server/bin.js';
import { launch, SLOW } from './app.mjs';
import { MEDIA } from './media.mjs';
import { start } from './features-app.mjs';

let a;
before(async () => {
  // One event, heard by two cameras and a recorder that started at different moments.
  fs.mkdirSync(MEDIA, { recursive: true });
  const event = path.join(MEDIA, 'features-event.wav');
  if (!fs.existsSync(event)) execFileSync(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'anoisesrc=d=40:c=pink:r=48000:seed=7:a=0.5', '-af', "volume='0.05+0.95*gt(sin(2*PI*0.71*t)*sin(2*PI*0.29*t+1),0)':eval=frame", event]);
  const cam = (from, color) => ['-f', 'lavfi', '-i', `color=${color}:s=640x360:r=30:d=20`, '-ss', String(from), '-t', '20', '-i', event, '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'];
  a = await start({ media: ['landscape.mp4', 'vertical.mp4'], make: { 'camA.mp4': cam(2, 'red'), 'camB.mp4': cam(5.4, 'blue'), 'mic.wav': ['-ss', '3.25', '-t', '22', '-i', event] } });
});
after(() => a?.close());

/** Give a file a transcript without a speech model: words 0.4 s apart. */
const say = (media, text, t0 = 0.5) => a.page.evaluate(([media, text, t0]) => {
  const words = text.split(' ').map((x, i) => ({ t0: t0 + i * 0.4, t1: t0 + i * 0.4 + 0.34, text: x }));
  const s = window.__qveDebug.transcript.transcriptStore;
  s.set({ byMedia: { ...s.get().byMedia, [media]: { media, language: 'en', words, filler: words.map((w) => /^(um|uh)$/i.test(w.text)) } } });
}, [media, text, t0]);

test('multicam: synced by sound to within a frame, then cut between angles', async () => {
  await a.reset();
  const ids = [await a.add('camA.mp4'), await a.add('camB.mp4', { start: 0, track: 'new' }), await a.add('mic.wav', { start: 0 })];
  await a.tool('sync_by_audio', { clip_ids: ids });
  const zero = Object.fromEntries((await a.project()).clips.map((c) => [c.media, c.start - c.in]));
  assert.ok(Math.abs(zero['camB.mp4'] - zero['camA.mp4'] - 3.4) < 0.02, JSON.stringify(zero));
  assert.ok(Math.abs(zero['mic.wav'] - zero['camA.mp4'] - 1.25) < 0.02, JSON.stringify(zero));
  await a.tool('create_multicam', { clip_ids: ids });
  await a.tool('switch_angle', { angle: 2, at: 10 });
  const cams = (await a.project()).clips.filter((c) => c.kind === 'video').sort((x, y) => x.start - y.start);
  assert.deepEqual(cams.map((c) => c.media), ['camA.mp4', 'camB.mp4']);
  assert.ok(Math.abs(cams[0].start - cams[0].in - (cams[1].start - cams[1].in) + 3.4) < 0.02, 'still in sync after the cut');
  assert.ok(cams.every((c) => c.audio.mute), 'only the recorder is heard');
  // The panel's angles follow the playhead, and nothing is drawn while the edit sits still.
  const { off, frames } = await a.page.evaluate(async () => {
    const q = window.__qveDebug, wait = (ms) => new Promise((r) => setTimeout(r, ms));
    q.editor.set({ leftTab: 'multicam' });
    for (let i = 0; i < 100 && !([...document.querySelectorAll('.mc-tile video')].length === 2 && [...document.querySelectorAll('.mc-tile video')].every((v) => v.readyState >= 2)); i++) await wait(100);
    q.actions.seek(7);
    await wait(1500);
    const p = q.editor.get().project, c = p.clips.find((x) => x.media === 'camA.mp4');
    const off = Math.abs(document.querySelector('.mc-tile video').currentTime - (7 - c.start + c.in));
    const raf = window.requestAnimationFrame;
    let frames = 0;
    window.requestAnimationFrame = (fn) => { frames++; return raf(fn); };
    await wait(1000);
    window.requestAnimationFrame = raf;
    q.editor.set({ leftTab: 'media' });
    return { off, frames };
  });
  assert.ok(off < 0.05, `the first angle is ${off} s off the playhead`);
  assert.equal(frames, 0, 'drawing while paused');
});

test('transcript: fillers come out of the video, and back with undo', async () => {
  await a.reset();
  await say('landscape.mp4', 'Hello there um this is the first line uh of our nice little test today');
  await a.add('landscape.mp4');
  await a.tool('remove_fillers_from_transcript');
  const p = await a.project();
  assert.equal(p.clips.length, 3);
  assert.ok(p.clips.reduce((s, c) => s + c.out - c.in, 0) < 11.6);
  assert.match((await a.tool('export_transcript', { format: 'srt' })).text, /^1\n00:00:00,\d{3} --> [\s\S]*Hello there this is the first line/);
  await a.tool('undo');
  assert.equal((await a.project()).clips.length, 1);
});

test('transcript: cut words and only some of them put back stay on whole frames', async () => {
  const off = () => a.page.evaluate(() => {
    const q = window.__qveDebug, p = q.editor.get().project;
    return p.clips.flatMap((c) => [c.start, q.project.clipEnd(c)]).filter((t) => Math.abs(t * p.canvas.fps - Math.round(t * p.canvas.fps)) > 1e-3);
  });
  for (const speed of [1, 1.37]) {
    await a.reset();
    await say('landscape.mp4', 'Hello there um this is the first line uh of our nice little test today', 0.313);
    const id = await a.add('landscape.mp4');
    await a.tool('set_clip_properties', { clip_ids: [id], properties: { speed } });
    await a.tool('trim_clip', { clip_id: id, end: 8 });
    await a.tool('cut_words', { phrase: 'is the first line' });
    assert.deepEqual(await off(), [], `cut at speed ${speed}`);
    for (const phrase of ['the first', 'is', 'line']) {
      await a.tool('restore_words', { phrase });
      assert.deepEqual(await off(), [], `"${phrase}" back at speed ${speed}`);
    }
    assert.equal((await a.project()).clips.length, 1, 'all back in one piece');
  }
});

test('rough cut: lines in script order, missing ones reported', async () => {
  await a.reset();
  await say('landscape.mp4', 'Hello there um this is the first line uh of our nice little test today');
  await say('vertical.mp4', 'welcome to the show everyone it is great', 0.3);
  for (const m of ['camA.mp4', 'camB.mp4', 'mic.wav']) await say(m, 'nothing here');
  const { data } = await a.tool('rough_cut_from_script', { script: '# Intro\nWelcome to the show everyone\n[smiles]\nThis is the first line of our nice test\nA line nobody ever said at all' });
  assert.deepEqual(data.map((l) => l.found), [true, true, false]);
  const c = (await a.project()).clips;
  assert.deepEqual(c.map((x) => x.media), ['vertical.mp4', 'landscape.mp4']);
  assert.ok(Math.abs(c[1].start - (c[0].out - c[0].in)) < 1e-6, 'back to back');
});

test('edit check finds a gap and closes it', async () => {
  await a.reset();
  await a.add('landscape.mp4', { duration: 3 });
  const track = (await a.project()).clips[0].track;
  await a.add('vertical.mp4', { start: 5, track });
  const gap = (await a.tool('check_edit')).data.find((i) => i.kind === 'gap');
  assert.deepEqual([gap.time, gap.end, gap.fixable], [3, 5, true]);
  await a.tool('fix_edit_issue', { issue_id: gap.id });
  assert.ok(!(await a.tool('check_edit')).data.some((i) => i.kind === 'gap'));
});

test('versions: restore brings the edit back, as one undo step', async () => {
  await a.reset();
  await a.add('landscape.mp4');
  await a.tool('save_version', { label: 'one clip' });
  await a.add('vertical.mp4');
  const two = (await a.project()).clips;
  const v = (await a.tool('list_versions')).data.find((x) => x.label === 'one clip');
  await a.tool('restore_version', { version_id: v.id });
  assert.equal((await a.project()).clips.length, 1);
  await a.tool('undo');
  assert.deepEqual((await a.project()).clips, two);
});

test('a file that disappears while the app is open is reported and relinked', async () => {
  await a.reset();
  await a.add('landscape.mp4'); await a.add('vertical.mp4');
  const was = (await a.project()).clips;
  const away = path.join(a.data, '..', 'elsewhere');
  fs.mkdirSync(away, { recursive: true });
  fs.renameSync(path.join(a.data, 'media', 'vertical.mp4'), path.join(away, 'vertical.mp4'));
  assert.deepEqual((await a.tool('list_missing_media')).data.map((m) => m.name), ['vertical.mp4']);
  await a.tool('relink_media', { folder: away });
  const p = await a.project();
  assert.equal(p.offline?.length ?? 0, 0);
  assert.deepEqual(p.clips.map((c) => [c.media, c.start, c.in, c.out]), was.map((c) => [c.media, c.start, c.in, c.out]));
});

test('after a crash the edit is still there, and the app says so once', async () => {
  await a.reset();
  await a.add('landscape.mp4'); await a.add('landscape.mp4');
  await a.page.waitForTimeout(2500); // autosave
  // The app's own process: on Windows Playwright starts it through a command shell.
  process.kill(await a.app.evaluate(() => process.pid), 'SIGKILL');
  await new Promise((r) => setTimeout(r, 1500));
  const look = async () => {
    const b = await launch({ data: a.data });
    await b.page.waitForFunction(() => window.__qveDebug.editor.get().project.clips.length === 2, null, { timeout: 15_000 * SLOW });
    await b.page.waitForTimeout(800 * SLOW);
    const unclean = await b.page.evaluate(() => { const v = window.__qveDebug.versions, u = !!v.recovery.get().info?.unclean; if (u) v.keepRecovered(); return u; });
    await b.close();
    return unclean;
  };
  assert.equal(await look(), true);
  assert.equal(await look(), false);
});
