// Who shares a video player with whom (lib/sharing.ts), and when the preview gets smaller (lib/playstats.ts).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = await build({
  stdin: { contents: "export { shareOut } from './web/src/lib/sharing'; export { Lowering } from './web/src/lib/playstats';", resolveDir: ROOT, loader: 'ts' },
  bundle: true, format: 'esm', write: false, logLevel: 'silent',
  plugins: [{ name: 'page-only', setup(b) {
    b.onResolve({ filter: /^\.\/(editor|history|gpu-meter|shader-defs|store)$/ }, (a) => ({ path: a.path, namespace: 'none' }));
    b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({ contents: 'module.exports = { createStore: () => ({ get: () => ({}), set() {} }) }', loader: 'js' }));
  } }],
});
const { shareOut, Lowering } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

const clip = (id, behind, x = {}) => ({ id, to: 10, can: true, at: (t) => t * (x.speed ?? 1) - behind, ...x });
const who = (list, t = 1) => Object.fromEntries([...shareOut(list, t)].map(([k, v]) => [k, v.id]));

test('copies a little behind follow the one furthest ahead', () => {
  assert.deepEqual(who([clip('c', 0.2), clip('a', 0), clip('b', 0.1)]), { b: 'a', c: 'a' });
  assert.deepEqual(who([clip('a', 0), clip('b', 0)]), { b: 'a' });
});
test('a clip that is heard keeps its player, and leads its equals', () => {
  assert.deepEqual(who([clip('a', 0), clip('b', 0, { can: false })]), { a: 'b' });
  assert.deepEqual(who([clip('a', 0), clip('b', 0.1, { can: false })]), {});
});
test('of equals the one that stays longest plays', () => assert.deepEqual(who([clip('a', 0, { to: 2 }), clip('b', 0)]), { a: 'b' }));
test('too far behind: it plays too, and those near it follow it', () => {
  assert.deepEqual(who([clip('a', 0), clip('b', 1.5), clip('c', 1.6)]), { c: 'b' });
});
test('drifting apart: not shared when it would be out of reach within a second', () => {
  assert.deepEqual(who([clip('a', 0, { speed: 3 }), clip('b', 0)], 0.1), {});
  assert.deepEqual(who([clip('a', 0, { speed: 1.2 }), clip('b', 0)], 0.1), { b: 'a' });
});
test('one that will overtake is not a follower', () => assert.deepEqual(who([clip('a', 0, { speed: 0.5 }), clip('b', 0.6)], 1), { }));

const lower = () => { const seen = [], l = new Lowering((k) => seen.push(k)); return { seen, run: (ms, n, fps = 30) => { for (let i = 0; i < n; i++) l.frame(ms, fps); return l.k; }, l }; };
test('quality drops after about 0.3 s of slow frames, a step at a time, and not for a single stop', () => {
  const a = lower();
  assert.equal(a.run(33, 200), 1);
  assert.equal(a.run(400, 1), 1); assert.equal(a.run(33, 60), 1);
  assert.equal(a.run(50, 2), 1); assert.equal(a.run(50, 6), 0.5);
  a.run(50, 40); assert.equal(a.l.k, 0.25);
  a.run(50, 40); assert.equal(a.l.k, 0.25);
  a.l.reset(); assert.deepEqual(a.seen, [0.5, 0.25, 1]);
});
