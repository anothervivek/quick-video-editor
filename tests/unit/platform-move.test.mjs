// A data folder that is moved or copied keeps its finished copies (slow motion, proxies, waves): they are named
// after a key that must not change with the folder, nor with an update from 0.9.0 or older.

import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FFMPEG } from '../../server/bin.js';

const box = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-move-'));
test.after(() => fs.rmSync(box, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const media = new URL('../../server/media.js', import.meta.url).href;
/** The key of a file as an app with that data folder sees it (a new run each time), once its cache is written. */
const keyIn = (data, name = 'clip.mp4') => execFileSync(process.execPath, ['--input-type=module', '-e',
  `const m = await import(${JSON.stringify(media)}); const i = await m.probe(${JSON.stringify(path.join(data, 'media', name))}); await new Promise((r) => setTimeout(r, 1900)); console.log(i.key); process.exit(0);`],
{ env: { ...process.env, QVE_DATA: data }, encoding: 'utf8' }).trim().split('\n').at(-1);

test('a copied folder finds its copies again, a changed file does not', () => {
  const a = path.join(box, 'one'), b = path.join(box, 'two', 'moved here');
  fs.mkdirSync(path.join(a, 'media'), { recursive: true });
  const file = path.join(a, 'media', 'clip.mp4');
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x64:duration=1', '-pix_fmt', 'yuv420p', file]);
  // As 0.9.0 left it: keyed by the full path.
  const st = fs.statSync(file), old = crypto.createHash('sha1').update(`${file}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16);
  fs.mkdirSync(path.join(a, '.cache'), { recursive: true });
  fs.writeFileSync(path.join(a, '.cache', 'probe.json'), JSON.stringify({ version: 2, items: [{ key: old, kind: 'video', size: st.size, duration: 1, width: 64, height: 64, fps: 25, codec: 'h264' }] }));
  assert.equal(keyIn(a), old, 'copies made before the update');
  fs.cpSync(a, b, { recursive: true, preserveTimestamps: true });
  assert.equal(keyIn(b), old, 'copies in the copied folder');
  fs.utimesSync(path.join(b, 'media', 'clip.mp4'), new Date(), new Date(Date.now() - 60_000));
  assert.notEqual(keyIn(b), old, 'another file under the same name');
});
