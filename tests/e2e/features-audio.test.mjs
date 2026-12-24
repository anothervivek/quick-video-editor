// Sound, measured in exported WAV files: levels, pan, fades, keyframes, loudness,
// ducking, noise reduction, voices, speed, silences, beats, stems.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { level, samples, start, tone } from './features-app.mjs';

const src = (e, d) => ['-f', 'lavfi', '-i', `aevalsrc='${e}':s=48000:d=${d}`];
let a;
before(async () => {
  a = await start({
    media: ['landscape.mp4', 'beeps.wav'],
    make: {
      'tone.wav': src('0.25*sin(2*PI*440*t)', 8),
      'music.wav': src('0.2*sin(2*PI*330*t)', 14),
      // Syllable-like bursts at 2-5 s and 8-11 s: what the speech detector looks for.
      'talk.wav': src('0.3*(between(t,2,5)+between(t,8,11))*(0.55+0.45*sin(2*PI*4*t))*(sin(2*PI*160*t)+0.6*sin(2*PI*480*t)+0.5*sin(2*PI*1200*t)+0.3*sin(2*PI*2600*t))/1.6', 13),
      'hiss.wav': src('0.02*(random(0)*2-1)+0.25*sin(2*PI*440*t)*between(t,3,6)', 9),
      'kick.wav': src('0.8*exp(-30*mod(t,0.5))*sin(2*PI*70*t)', 16),
    },
  });
});
after(() => a?.close());
const near = (got, want, by, what) => assert.ok(Math.abs(got - want) <= by, `${what}: ${got.toFixed(2)}, expected ${want} ± ${by}`);
/** An edit with one sound; returns the clip id. */
const one = async (name) => { await a.reset(); return a.add(name, { start: 0 }); };
const TONE = -15.05; // RMS of a 0.25 sine

test('volume, gain and pan', async () => {
  const id = await one('tone.wav');
  near(level((await a.wav()).l, 1, 7), TONE, 0.2, 'as recorded');
  await a.tool('set_clip_audio', { clip_ids: [id], volume: 50 });
  await a.tool('audio_gain', { clip_ids: [id], db: 3 });
  near(level((await a.wav()).l, 1, 7), TONE - 3.02, 0.2, '50 % and +3 dB');
  await a.tool('set_clip_audio', { clip_ids: [id], pan: -100 });
  const p = await a.wav();
  near(level(p.l, 1, 7), TONE - 3.02, 0.2, 'left');
  assert.ok(level(p.r, 1, 7) < -90, 'right is silent');
});

test('fades and volume keyframes', async () => {
  const id = await one('tone.wav');
  await a.tool('set_clip_audio', { clip_ids: [id], fade_in: 2, fade_out: 50 }); // no longer than half the clip
  assert.equal((await a.project()).clips[0].fadeOut, 4);
  let s = await a.wav();
  near(level(s.l, 0.95, 1.05), TONE - 6, 0.5, 'half way into the fade');
  near(level(s.l, 5.95, 6.05), TONE - 6, 0.5, 'half way out');
  await a.tool('set_clip_audio', { clip_ids: [id], fade_in: 0, fade_out: 0 });
  await a.tool('set_keyframes', { clip_id: id, property: 'volume', keyframes: [{ time: 0, value: 100, ease: 'linear' }, { time: 4, value: 0, ease: 'hold' }, { time: 6, value: 50 }] });
  s = await a.wav();
  near(level(s.l, 1.95, 2.05), TONE - 6, 0.5, 'half way down');
  assert.ok(level(s.l, 4.5, 5.5) < -90, 'held at silence');
  near(level(s.l, 6.5, 7.5), TONE - 6, 0.3, 'back to 50 %');
});

test('leveling and ducking', async () => {
  const talk = await one('talk.wav');
  await a.tool('normalize_audio', { clip_ids: [talk], mode: 'peak', target: -3 });
  const s = await a.wav();
  near(20 * Math.log10(s.l.reduce((m, v) => Math.max(m, Math.abs(v)), 0)), -3, 0.3, 'peak');
  const music = await a.add('music.wav', { start: 0 });
  await a.tool('set_audio_role', { clip_ids: [talk], role: 'dialogue' });
  await a.tool('set_ducking', { clip_ids: [music], amount: 12 });
  const d = await a.wav(), at = (t) => tone(d.l, 330, t - 0.4, t + 0.4);
  for (const t of [1, 6.5, 12.5]) near(at(t), -14, 0.5, `music alone at ${t} s`);
  for (const t of [3.5, 9.5]) near(at(t), -26, 0.7, `music under speech at ${t} s`);
});

test('noise reduction, voices, speed and reverse', async () => {
  let id = await one('hiss.wav');
  const x = await a.wav();
  await a.tool('set_clip_audio', { clip_ids: [id], denoise: true });
  const y = await a.wav();
  assert.ok(level(y.l, 1, 2.5) < level(x.l, 1, 2.5) - 6, 'less hiss');
  near(tone(y.l, 440, 3.5, 5.5), tone(x.l, 440, 3.5, 5.5), 1, 'same tone');
  id = await one('tone.wav');
  await a.tool('set_clip_audio', { clip_ids: [id], voice: 'chipmunk' });
  const c = await a.wav();
  assert.ok(tone(c.l, 660, 2, 3) > tone(c.l, 440, 2, 3) + 20, 'a fifth up');
  near(c.dur, 8, 0.05, 'same length');
  id = await one('talk.wav');
  await a.tool('set_clip_properties', { clip_ids: [id], properties: { speed: 2 } });
  const f = await a.wav();
  near(f.dur, 6.5, 0.05, 'half as long');
  assert.ok(tone(f.l, 480, 1.1, 2.4) < -50, 'without keeping the pitch, 480 Hz is gone from the first burst');
});

test('silences, beats and stems', async () => {
  let id = await one('beeps.wav');
  await a.tool('remove_silences', { clip_ids: [id] });
  const p = await a.project();
  assert.equal(p.clips.length, 20);
  const s = await a.wav();
  assert.ok(s.dur > 7 && s.dur < 13, `${s.dur} s left of 20`);
  id = await one('kick.wav');
  await a.tool('beat_markers', { clip_id: id });
  const m = (await a.project()).markers.map((k) => k.t);
  assert.ok(m.length > 28, `${m.length} beats`);
  for (const t of m) assert.ok(Math.abs(t - Math.round(t * 2) / 2) < 0.03, `beat at ${t}`);
  await a.reset();
  await a.add('landscape.mp4'); await a.add('music.wav', { start: 0 });
  const { data } = await a.tool('export', { format: 'wav', stems: true, name: 'stem' });
  const levels = [];
  for (const j of data.job_ids) {
    const st = await a.tool('get_export_status', { job_id: j, wait_seconds: 60 });
    const w = samples(path.join(a.data, 'exports', path.basename(JSON.parse(st.text.slice(st.text.indexOf('{'))).file)));
    levels.push([tone(w.l, 440, 1, 7) > -30, tone(w.l, 330, 1, 7) > -30]);
  }
  assert.deepEqual(levels, [[true, false], [false, true]]);
});
