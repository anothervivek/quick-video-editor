// Which parts of a talk are picked for shorts.

import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from './timeline-load.mjs';

const { moments: M } = await load();

/** Words of sentences, 2.5 a second, with a pause (s) after each sentence. */
function talk(...parts) {
  const out = []; let t = 0;
  for (const [text, gap = 0.2] of parts) {
    for (const w of text.split(' ')) { out.push({ text: w, t0: t, t1: t + 0.36 }); t += 0.4; }
    t += gap;
  }
  return out;
}
const filler = 'We put the tools back on the shelf and then walked slowly to the other room.';
const story = [
  ['Why did nobody tell me the rope would break?', 0.2],
  ['I was hanging forty meters above the river with one hand.', 0.2],
  ['The rope had been cut by the rock the whole time.', 0.2],
  ['So that is why I check every rope twice now.', 1],
];
const talked = talk(['Welcome back to the channel, my name is Sam.', 0.6], [filler], [filler], [filler, 0.8], ...story, [filler], ['And it was fine and they said so to him.'], [filler], [filler], [filler]);

test('the story with a question in front and a lesson at the end wins', () => {
  const [m] = M.findMoments(talked, { min: 12, max: 22, count: 3 });
  assert.ok(m.text.startsWith('Why did nobody'), m.text);
  assert.ok(m.text.endsWith('twice now.'), m.text);
  assert.equal(m.title, 'Why did nobody tell me the rope would break?');
  assert.ok(m.reasons.includes('Opens with a question'));
});

test('moments keep to the length, start and end on sentences, and never overlap', () => {
  const list = M.findMoments(talked, { min: 10, max: 20, count: 10 });
  assert.ok(list.length >= 2);
  for (const m of list) {
    assert.ok(m.t1 - m.t0 >= 10 && m.t1 - m.t0 <= 20, `${m.t1 - m.t0}`);
    assert.match(m.text, /[.?]$/);
    assert.ok(m.score >= 0 && m.score <= 100);
    for (const o of list) if (o !== m) assert.ok(m.t0 >= o.t1 || m.t1 <= o.t0, 'overlap');
    assert.doesNotMatch(m.text, /^Welcome/);
  }
  assert.deepEqual(list.map((m) => m.score), list.map((m) => m.score).sort((a, b) => b - a));
});

test('speech without any punctuation is still split at its pauses', () => {
  const ws = talk(['this has no marks at all in it', 1.5], ['and neither does this one here', 1.5]);
  assert.equal(M.sentences(ws).length, 2);
});

test('nothing to find is an empty list', () => {
  assert.deepEqual(M.findMoments([], { min: 10, max: 20, count: 5 }), []);
  assert.deepEqual(M.findMoments(talk(['Too short.']), { min: 10, max: 20, count: 5 }), []);
});
