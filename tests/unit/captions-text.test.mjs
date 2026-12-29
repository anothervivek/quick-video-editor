// Words from speech recognition: loops are noticed, real repetition is left alone.

import assert from 'node:assert/strict';
import test from 'node:test';
import { dropLoops, findLoop, joinEndings, joinsPrevious } from '../../server/captions-text.js';

const W = (s) => s.split(' ').map((text, i) => ({ text, t0: i, t1: i + 1 }));
const say = (ws) => ws.map((w) => w.text).join(' ');

test('a phrase Whisper repeats is a loop, a person repeating a word is not', () => {
  assert.deepEqual(findLoop(W('so then 4 ' + '.4 '.repeat(40) + 'we met')), { at: 2, size: 1, times: 41 });
  assert.equal(findLoop(W('thank you for watching '.repeat(6).trim())).size, 4);
  for (const s of ['no no no no no no', 'we cannot dedicate we cannot consecrate we cannot hallow this ground', 'of the people by the people for the people', '']) assert.equal(findLoop(W(s)), null, s);
});

test('what is left of a loop is two rounds', () => {
  assert.equal(say(dropLoops(W('start ' + 'la la la hey '.repeat(5) + 'end'))), 'start la la la hey la la la hey end');
});

test('only endings join the word before', () => {
  for (const s of ['.org', "'s", '."', '%', ',000']) assert.ok(joinsPrevious(s), s);
  for (const s of [' .4', ' we', 'の', '你好']) assert.ok(!joinsPrevious(s), s);
});

test('joined endings keep the time of the whole word', () => {
  const w = [{ t0: 0, t1: 1, text: 'visit' }, { t0: 1, t1: 2, text: 'example' }, { t0: 2, t1: 2.5, text: '.org', joins: true }];
  assert.deepEqual(joinEndings(w), [{ t0: 0, t1: 1, text: 'visit' }, { t0: 1, t1: 2.5, text: 'example.org' }]);
});
