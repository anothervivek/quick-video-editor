// Names, safe writes, the cache limit and the small per-system helpers.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const box = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-unit-'));
process.env.QVE_DATA = path.join(box, 'data');
test.after(() => fs.rmSync(box, { recursive: true, force: true, maxRetries: 5 }));

const { fileBase, uniquePath, safeJoin, ensureDirs, DIRS } = await import('../../server/paths.js');
const { writeAtomic, receiveFile, plainError } = await import('../../server/files.js');
const { trimCache } = await import('../../server/cache.js');
const { exifOrientation, unfinished } = await import('../../server/media.js');
const { sapiRate, parseSapiVoices } = await import('../../server/tts.js');
const { windowSize } = await import('../../electron/fit.mjs');
const { hardwareArgs } = await import('../../server/encoders.js');
ensureDirs();

test('file names every system accepts', () => {
  assert.equal(fileBase('My: edit?'), 'My- edit-');
  assert.equal(fileBase('Ends with dots. . .'), 'Ends with dots');
  assert.equal(fileBase('con'), '_con');
  assert.equal(fileBase('NUL.backup'), '_NUL.backup');
  assert.equal(fileBase('Console'), 'Console');
  assert.equal(fileBase('../../etc'), '-..-etc');
  assert.equal(fileBase('...'), 'export');
  assert.equal(fileBase('line\nbreak'), 'line-break');
  assert.ok(Buffer.byteLength(fileBase('長'.repeat(300))) <= 200);
  fs.writeFileSync(path.join(DIRS.exports, 'Edit.mp4'), '');
  assert.equal(path.basename(uniquePath(DIRS.exports, 'Edit', '.mp4')), 'Edit (2).mp4');
});

test('safeJoin keeps to its folder', () => {
  assert.throws(() => safeJoin(DIRS.exports, '..'), { status: 400 });
  assert.throws(() => safeJoin(DIRS.exports, '../media/x'), { status: 400 });
  assert.equal(safeJoin(DIRS.exports, 'a.mp4'), path.join(DIRS.exports, 'a.mp4'));
});

test('writes to one file never overlap and the last one wins', async () => {
  const file = path.join(box, 'state.json');
  await Promise.all(Array.from({ length: 20 }, (_, i) => writeAtomic(file, JSON.stringify({ i, pad: 'x'.repeat(50_000) }))));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).i, 19);
  await assert.rejects(writeAtomic(path.join(box, 'nowhere', 'a.json'), '1'));
  assert.deepEqual(fs.readdirSync(box).filter((f) => f.endsWith('.uploading')), []);
});

test('an interrupted upload leaves nothing behind', async () => {
  const dir = path.join(box, 'up');
  fs.mkdirSync(dir);
  const broken = Readable.from((async function* () { yield Buffer.alloc(1000); throw Object.assign(new Error('gone'), { code: 'ECONNRESET' }); })());
  await assert.rejects(receiveFile(broken, dir, path.join(dir, 'a.mp4')), { status: 400 });
  assert.deepEqual(fs.readdirSync(dir), []);
  const both = await Promise.all([1, 2].map((n) => receiveFile(Readable.from([Buffer.from(String(n))]), dir, () => uniquePath(dir, 'same', '.txt'))));
  assert.deepEqual(both.map((f) => path.basename(f)).sort(), ['same (2).txt', 'same.txt']);
});

test('a full disk is explained in plain words', () => {
  assert.match(plainError(Object.assign(new Error('ENOSPC: write'), { code: 'ENOSPC' })), /disk is full/);
});

test('the cache drops the longest unused copies first and nothing else', async () => {
  const dir = path.join(DIRS.cache, 'proxy');
  const day = 86_400_000, now = Date.now();
  const make = (name, age, where = dir) => { const f = path.join(where, name); fs.writeFileSync(f, Buffer.alloc(1000)); const t = new Date(now - age * day); fs.utimesSync(f, t, t); return f; };
  const old = make('old.mp4', 30), older = make('older.mp4', 60), fresh = make('fresh.mp4', 0.1), part = make('x.part.mp4', 3);
  const model = path.join(DIRS.cache, 'models'); fs.mkdirSync(model, { recursive: true });
  const kept = [make('whisper.onnx', 400, model), make('clip.mp4', 400, DIRS.media)];
  const r = await trimCache({ max: 2000 });
  assert.equal(r.removed, 1);
  assert.ok(!fs.existsSync(older) && !fs.existsSync(part));
  assert.ok(fs.existsSync(old) && fs.existsSync(fresh));
  await trimCache({ max: 0 });
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(fresh), 'something used today stays even over the limit');
  for (const f of kept) assert.ok(fs.existsSync(f));
  fs.rmSync(kept[1]);
});

test('EXIF orientation, both byte orders', () => {
  const jpeg = (le, value) => {
    const tiff = Buffer.alloc(26);
    tiff.write(le ? 'II' : 'MM', 0);
    const w16 = (v, o) => (le ? tiff.writeUInt16LE(v, o) : tiff.writeUInt16BE(v, o));
    const w32 = (v, o) => (le ? tiff.writeUInt32LE(v, o) : tiff.writeUInt32BE(v, o));
    w16(42, 2); w32(8, 4); w16(1, 8); w16(0x112, 10); w16(3, 12); w32(1, 14); w16(value, 18);
    const app0 = Buffer.from([0xff, 0xe0, 0, 4, 0, 0]);
    const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
    const f = path.join(box, `o${le}${value}.jpg`);
    fs.writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xd8]), app0, Buffer.from([0xff, 0xe1, 0, body.length + 2]), body, Buffer.from([0xff, 0xda, 0, 2])]));
    return f;
  };
  assert.equal(exifOrientation(jpeg(true, 6)), 6);
  assert.equal(exifOrientation(jpeg(false, 8)), 8);
  assert.equal(exifOrientation(jpeg(false, 99)), 1);
  fs.writeFileSync(path.join(box, 'no.jpg'), 'not a picture');
  assert.equal(exifOrientation(path.join(box, 'no.jpg')), 1);
});

test('only our own unfinished files are hidden', () => {
  assert.ok(unfinished('Voiceover.m4a.part.m4a'));
  assert.ok(!unfinished('Interview.part2.mp4'));
  assert.ok(!unfinished('talk.part.mp4'));
});

test('Windows voices and speaking rate', () => {
  assert.deepEqual(parseSapiVoices('\ufeffMicrosoft David Desktop\ten-US\r\nMicrosoft Hedda Desktop\tde-DE\r\n\r\n').filter(Boolean), [
    { id: 'Microsoft David Desktop', name: 'David', lang: 'en_US' }, { id: 'Microsoft Hedda Desktop', name: 'Hedda', lang: 'de_DE' }]);
  assert.equal(sapiRate(180), 0);
  assert.equal(sapiRate(500), 9);
  assert.equal(sapiRate(60), -10);
});

test('every hardware encoder gets its own options', () => {
  assert.deepEqual(hardwareArgs('h264_videotoolbox', 5e6), ['-c:v', 'h264_videotoolbox', '-profile:v', 'high', '-b:v', '5000000', '-allow_sw', '1']);
  assert.ok(hardwareArgs('hevc_nvenc', 5e6, { peak: true }).join(' ').includes('-tag:v hvc1 -b:v 5000000 -maxrate 7500000 -bufsize 10000000 -preset p5'));
  assert.ok(hardwareArgs('h264_mf', 5e6).includes('-hw_encoding'));
});

test('the window fits small and scaled screens', () => {
  const size = (width, height) => { const { fills, ...s } = windowSize({ x: 0, y: 0, width, height }); return [s.width, s.height, s.minWidth, s.minHeight, fills]; };
  assert.deepEqual(size(1920, 1032), [1480, 920, 1100, 680, false]);
  assert.deepEqual(size(1536, 816), [1480, 816, 1100, 680, true], '1920x1080 at 125%');
  assert.deepEqual(size(1366, 720), [1366, 720, 1100, 680, true]);
  assert.deepEqual(size(1280, 672), [1280, 672, 1100, 672, true], '1920x1080 at 150%');
  assert.deepEqual(size(1024, 720), [1024, 720, 1024, 680, true]);
});

test('shortcuts in Windows words', async () => {
  const out = path.join(box, 'platform.mjs');
  await build({ entryPoints: [fileURLToPath(new URL('../../web/src/lib/platform.ts', import.meta.url))], outfile: out, format: 'esm', bundle: true, logLevel: 'silent' });
  const { keys } = await import(pathToFileURL(out));
  const win = (s) => keys(s, false);
  assert.equal(win('⇧⌘S'), 'Ctrl+Shift+S');
  assert.equal(win('⌘B · S'), 'Ctrl+B · S');
  assert.equal(win('Undo with ⌘Z.'), 'Undo with Ctrl+Z.');
  assert.equal(win('⌘-click clips'), 'Ctrl-click clips');
  assert.equal(win('Hold ⌘ while dragging'), 'Hold Ctrl while dragging');
  assert.equal(win('⌥⌫'), 'Alt+Backspace');
  assert.equal(win('⌘+'), 'Ctrl++');
  assert.equal(keys('⇧⌘S', true), '⇧⌘S');
});
