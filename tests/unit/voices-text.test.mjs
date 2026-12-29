// Text cut into pieces the voices read well, with nothing lost.

import assert from 'node:assert/strict';
import test from 'node:test';
import { speechParts } from '../../server/voices.js';

const words = (s) => s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

test('every word is said once, in order, in pieces of a fair length', () => {
  const text = 'One. Two! Is this three? ' + 'This sentence goes on and on, with commas here and there, '.repeat(12) + 'until it ends.\n\nA new line without an end\n“Quoted.” ' + 'x'.repeat(500);
  const parts = speechParts(text);
  assert.equal(words(parts.join(' ')).replace(/ /g, ''), words(text).replace(/ /g, ''));
  for (const p of parts) { assert.ok(p.length <= 221, `${p.length}`); assert.match(p, /[.!?…,;:]["'”’)]?$/); }
});

test('short sentences stay together, long ones stand alone', () => {
  assert.deepEqual(speechParts('Yes. No. Maybe.'), ['Yes. No. Maybe.']);
  const long = 'This is a sentence that is easily long enough to be read on its own.';
  assert.deepEqual(speechParts(`${long} ${long}`), [long, long]);
});

test('nothing to say is nothing', () => {
  for (const t of ['', '  \n ', '...', '🎉 — !']) assert.deepEqual(speechParts(t), [], JSON.stringify(t));
});
