// The queue of the background copies: how many run at once, which comes first, and taking them out again.

import test from 'node:test';
import assert from 'node:assert/strict';
import { LIMIT, dropWork, nextRank, work } from '../../server/work.js';

const tick = () => new Promise((r) => setTimeout(r, 2));
/** Fill every place; returns how to give them back. */
const busy = async () => { const ends = []; for (let i = 0; i < LIMIT; i++) work(() => new Promise((r) => ends.push(r))); await tick(); return () => ends.forEach((e) => e()); };

test('never more than the limit at once, and all get their turn', async () => {
  let now = 0, most = 0;
  const done = await Promise.all(Array.from({ length: LIMIT * 5 }, (_, i) => work(async () => { most = Math.max(most, ++now); await tick(); now--; return i; })));
  assert.equal(most, LIMIT);
  assert.deepEqual(done, Array.from({ length: LIMIT * 5 }, (_, i) => i));
});

test('a job that fails gives its place back', async () => {
  await Promise.all(Array.from({ length: LIMIT * 2 }, () => assert.rejects(work(async () => { throw new Error('no'); }), /no/)));
  assert.equal(await work(async () => 'ok'), 'ok');
});

test('the latest wish first, even for a job already waiting; what was begun first is finished first', async () => {
  const end = await busy(), order = [];
  const jobs = Object.fromEntries(['a', 'b', 'c', 'd'].map((k) => [k, { rank: 0 }]));
  const all = ['a', 'b', 'c', 'd', 'a'].map((k) => work(async () => { order.push(k); }, jobs[k])); // a has a second piece
  jobs.c.rank = nextRank();
  jobs.d.rank = nextRank();
  end();
  await Promise.all(all);
  assert.equal(order.join(''), 'dcaab');
});

test('dropping a job takes out what has not started, and nothing else', async () => {
  const end = await busy(), gone = {}, ran = [];
  const out = [1, 2].map((i) => assert.rejects(work(async () => { ran.push('gone' + i); }, gone), /canceled/));
  const kept = work(async () => { ran.push('kept'); }, {});
  dropWork(gone);
  await Promise.all(out);
  end();
  await kept;
  assert.deepEqual(ran, ['kept']);
});
