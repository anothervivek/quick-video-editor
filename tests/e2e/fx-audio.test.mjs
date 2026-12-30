// Sound that moves: keyframed effects, muffles, songs that stop and come back in
// time, hundreds of hits, and the player's own output against the exported file.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FFMPEG } from '../../server/bin.js';
import { RATE, level, start, tone } from './features-app.mjs';
import { MEDIA } from './media.mjs';
import { SLOW } from './app.mjs';

const src = (e, d) => ['-f', 'lavfi', '-i', `aevalsrc='${e}':s=48000:d=${d}`];
const HITS = 40;
let a;
before(async () => {
  a = await start({
    make: {
      'bands.wav': src('0.15*(sin(2*PI*100*t)+sin(2*PI*1000*t)+sin(2*PI*6000*t))', 8),
      // Noise that never repeats: any moment of it can be found again to the sample.
      'song.wav': src('0.2*(random(0)*2-1)', 24),
      'kick.wav': src('0.8*exp(-30*mod(t,0.5))*sin(2*PI*70*t)', 16),
      'soft.wav': src('0.5*sin(2*PI*440*t)', 3),
    },
    seed: (data) => {
      execFileSync(FFMPEG, ['-y', '-v', 'error', '-i', path.join(data, 'media', 'song.wav'), '-c:a', 'libmp3lame', '-q:a', '2', path.join(data, 'media', 'tune.mp3')]);
      for (let i = 0; i < HITS; i++) {
        const file = path.join(MEDIA, `fx-hit${i}.wav`);
        if (!fs.existsSync(file)) execFileSync(FFMPEG, ['-y', '-v', 'error', ...src(`0.12*exp(-9*t)*sin(2*PI*${120 + 61 * i}*t)+0.05*exp(-60*t)*(random(${i})*2-1)`, 0.4 + (i % 7) * 0.1), file]);
        fs.copyFileSync(file, path.join(data, 'media', `hit${i}.wav`));
      }
    },
  });
  await a.page.waitForFunction((n) => window.__qveDebug.editor.get().media.length >= n, 5 + HITS);
  // The player's sound goes nowhere while testing, but is made all the same.
  await a.page.evaluate(async () => {
    const q = window.__qveDebug;
    q.actions.addMedia(q.editor.get().media.find((m) => m.name === 'soft.wav'));
    q.engine.play();
    for (let i = 0; i < 200 && !q.engine.audioOut(); i++) await new Promise((r) => setTimeout(r, 50));
    q.engine.pause();
    await q.engine.audioOut().ctx.setSinkId({ type: 'none' });
  });
});
after(() => a?.close());
const near = (got, want, by, what) => assert.ok(Math.abs(got - want) <= by, `${what}: ${got.toFixed(3)}, expected ${want} ± ${by}`);
const one = async (name, x = {}) => { await a.reset(); return a.add(name, { start: 0, ...x }); };
const clip = async (id) => (await a.project()).clips.find((c) => c.id === id);

/** What the player really puts out from `from` on, for `secs`: { l, r, stats }. */
async function played(from, secs) {
  for (let i = 0; ; i++) {
    const p = await playOnce(from, secs);
    // A virtual machine may not keep up with sound in real time: heard again, and in the end not compared.
    const slow = p.clock.wall - p.clock.sound > 0.1 || p.l.length < (secs - 0.1) * RATE;
    if (SLOW > 1) console.log(`# played ${secs} s from ${from}: the sound clock went ${p.clock.sound.toFixed(2)} s in ${p.clock.wall.toFixed(2)} s, ${(p.l.length / RATE).toFixed(2)} s heard, first sound after ${(p.l.findIndex((v) => Math.abs(v) > 1e-4) / RATE).toFixed(2)} s`);
    if (!slow || SLOW === 1) return p;
    if (i === 2) { console.log('# this machine does not play sound in real time: the player is not compared'); return null; }
  }
}
async function playOnce(from, secs) {
  const r = await a.page.evaluate(async ([from, secs]) => {
    const q = window.__qveDebug, { ctx, master } = q.engine.audioOut();
    q.actions.seek(from);
    // Samples and processed copies are there before the player starts, as after a moment of editing.
    const v = window.__qveAudio.voices, t0 = performance.now();
    await new Promise((r) => setTimeout(r, 700));
    while (performance.now() - t0 < 30000 && (v.voiceStats().loading || q.editor.get().project.clips.some((c) => ['waiting', 'running'].includes(window.__qveAudio.copies.fxProgress(c).state)))) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 200));
    if (!window.__tap) {
      const code = 'registerProcessor("tap", class extends AudioWorkletProcessor { process(i) { const x = i[0]; if (x.length) this.port.postMessage([x[0].slice(), (x[1] ?? x[0]).slice()]); return true; } })';
      await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
      window.__tap = new AudioWorkletNode(ctx, 'tap', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
      const m = ctx.createChannelMerger(2);
      master[0].connect(m, 0, 0); master[1].connect(m, 0, 1);
      m.connect(window.__tap);
    }
    const got = [];
    window.__tap.port.onmessage = (e) => got.push(e.data);
    const gaps = []; let last = 0, on = true;
    const f = (t) => { if (last) gaps.push(t - last); last = t; if (on) requestAnimationFrame(f); };
    requestAnimationFrame(f);
    const c0 = ctx.currentTime, w0 = performance.now();
    q.engine.play();
    await new Promise((r) => setTimeout(r, secs * 1000 + 150));
    const clock = { sound: ctx.currentTime - c0, wall: (performance.now() - w0) / 1000 };
    const stats = v.voiceStats();
    q.engine.pause();
    on = false;
    window.__tap.port.onmessage = null;
    const both = [0, 1].map((c) => {
      const x = new Float32Array(got.length * 128);
      got.forEach((b, i) => x.set(b[c], i * 128));
      let s = ''; const u = new Uint8Array(x.buffer);
      for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
      return btoa(s);
    });
    gaps.sort((x, y) => x - y);
    return { both, stats, clock, frames: { p95: gaps[Math.floor(gaps.length * 0.95)], worst: gaps.at(-1) } };
  }, [from, secs]);
  const [l, r2] = r.both.map((s) => { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); });
  return { l, r: r2, stats: r.stats, frames: r.frames, clock: r.clock };
}

/** Samples by which `b` is later than `x`, looked for in 0..max, comparing [at, at + n) of x. */
function lag(x, b, at, n = 4800, max = RATE) {
  let best = -Infinity, k = 0;
  for (let d = 0; d < max && at + n + d < b.length; d++) {
    let s = 0;
    for (let i = 0; i < n; i += 3) s += x[at + i] * b[at + d + i];
    if (s > best) { best = s; k = d; }
  }
  return k;
}
/** Level (dBFS) of what differs between x and b moved by d samples, from sample i0 to i1. */
function differs(x, b, d, i0, i1) {
  let e = 0;
  for (let i = i0; i < i1; i++) e += (x[i] - b[i + d]) ** 2;
  return 10 * Math.log10(e / (i1 - i0) + 1e-14);
}

test('a muffle: closed inside, untouched outside, the same in the player', async () => {
  const id = await one('bands.wav');
  const plain = await a.wav();
  await a.tool('muffle_audio', { clip_id: id, from: 2, to: 4, cutoff: 260, fade: 0.1 });
  const c = await clip(id);
  assert.deepEqual(c.audio.fx.map((e) => e.id), ['filter']);
  assert.deepEqual(c.kf['audio.fx.0.params.cutoff'].map((k) => [k.t, k.v]), [[2, 20000], [2.1, 260], [3.9, 260], [4, 20000]]);
  const s = await a.wav();
  for (const [f, down] of [[100, 0.1], [1000, 46.9], [6000, 109]]) {
    const at = (x, t0, t1) => tone(x.l, f, t0, t1);
    near(at(s, 0.5, 1.9), at(plain, 0.5, 1.9), 0.1, `${f} Hz before`);
    near(at(s, 4.1, 7), at(plain, 4.1, 7), 0.1, `${f} Hz after`);
    const cut = at(plain, 2.5, 3.5) - at(s, 2.5, 3.5);
    if (down < 60) near(cut, down, 0.6, `${f} Hz taken away`); else assert.ok(cut > 60, `${f} Hz gone (${cut.toFixed(1)} dB)`);
  }
  const p = await played(0, 6);
  if (!p) return;
  // Steady tones look the same every 10 ms: lined up by where the sound begins.
  const first = (x) => x.findIndex((v) => Math.abs(v) > 1e-3), d = first(p.l) - first(s.l);
  for (const f of [100, 1000, 6000]) for (const [t0, t1] of [[0.5, 1.9], [2.2, 3.8], [4.1, 5.5]]) {
    const e = tone(s.l, f, t0, t1), g = tone(p.l, f, t0 + d / RATE, t1 + d / RATE);
    if (e > -75) near(g, e, 0.3, `${f} Hz at ${t0} s, played`); else assert.ok(g < -70, `${f} Hz at ${t0} s, played: ${g}`);
  }
  assert.equal(p.stats.elements, 0);
});

test('keyframes move every kind of effect, and follow it around the rack', async () => {
  const id = await one('bands.wav');
  const key = (property, ...ks) => a.tool('set_keyframes', { clip_id: id, property, keyframes: ks.map(([time, value]) => ({ time, value, ease: 'linear' })) });
  const plain = await a.wav();
  const drop = (s, f, t0, t1) => tone(s.l, f, t0, t1) - tone(plain.l, f, t0, t1);
  // Half way between two cutoffs on the log scale: 250 .. 4000 passes 1000.
  await a.tool('add_audio_effect', { clip_ids: [id], effect_id: 'cut', params: { hp: 0, lp: 0, slope: 12 } });
  await key('audio.fx.0.params.lp', [0, 250], [8, 4000]);
  let s = await a.wav();
  near(drop(s, 1000, 3.9, 4.1), -3, 0.3, 'cutoff at 1 kHz half way');
  // From "off" to 1 kHz and back to off.
  await key('audio.fx.0.params.lp', [0, 0], [2, 0], [2.2, 1000], [5, 1000], [5.2, 0]);
  s = await a.wav();
  near(drop(s, 6000, 0.5, 1.8), 0, 0.1, 'off'); near(drop(s, 1000, 3, 4.8), -3, 0.2, 'closed'); near(drop(s, 6000, 5.4, 7), 0, 0.1, 'off again');
  await key('audio.fx.0.params.hp', [0, 0], [3, 0], [3.5, 400], [8, 400]);
  s = await a.wav();
  assert.ok(drop(s, 100, 4.2, 4.8) < -22, 'lows taken away');
  await a.tool('remove_audio_effects', { clip_ids: [id] });
  assert.deepEqual((await clip(id)).kf, {}, 'keyframes go with their effect');

  await a.tool('add_audio_effect', { clip_ids: [id], effect_id: 'eq' });
  await key('audio.fx.0.params.g3', [0, 0], [2, 0], [3, -12], [8, -12]);
  await a.tool('add_audio_effect', { clip_ids: [id], effect_id: 'drive', params: { drive: 0, mix: 0 } });
  await key('audio.fx.1.params.level', [0, 0], [5, 0], [5.1, -6], [8, -6]);
  s = await a.wav();
  near(drop(s, 1000, 0.5, 1.5), 0, 0.1, 'flat'); near(drop(s, 1000, 3.2, 4.8), -12, 0.1, 'bell'); near(drop(s, 1000, 5.5, 7), -18, 0.1, 'bell and level');
  // The other way around in the rack: the same sound, keyframes with their effects.
  await a.page.evaluate((id) => window.__qveAudio.fx.moveFx(id, 0, 1), id);
  assert.deepEqual(Object.keys((await clip(id)).kf).sort(), ['audio.fx.0.params.level', 'audio.fx.1.params.g3']);
  s = await a.wav();
  near(drop(s, 1000, 5.5, 7), -18, 0.1, 'reordered');
  await a.page.evaluate((id) => window.__qveAudio.fx.removeFx(id, 0), id);
  assert.deepEqual(Object.keys((await clip(id)).kf), ['audio.fx.0.params.g3']);
  assert.ok((await a.call('set_keyframes', { clip_id: id, property: 'audio.fx.3.params.g3', keyframes: [{ time: 0, value: 1 }] })).err, 'no such effect');
  assert.ok((await a.call('set_keyframes', { clip_id: id, property: 'audio.fx.0.params.g3', keyframes: [{ time: 0, value: 90 }] })).err, 'out of range');
});

test('reverb and distortion amounts move', async () => {
  const id = await one('soft.wav');
  await a.tool('add_audio_effect', { clip_ids: [id], effect_id: 'drive', params: { drive: 20 } });
  await a.tool('set_keyframes', { clip_id: id, property: 'audio.fx.0.params.mix', keyframes: [{ time: 0, value: 0, ease: 'linear' }, { time: 1.4, value: 0, ease: 'linear' }, { time: 1.5, value: 100, ease: 'linear' }] });
  const s = await a.wav();
  assert.ok(tone(s.l, 1320, 0.2, 1.2) < -75, 'clean first');
  near(tone(s.l, 1320, 1.8, 2.8) - tone(s.l, 440, 1.8, 2.8), -10.3, 1, 'third harmonic of a clipped sine');
  const kick = await one('kick.wav');
  const dry = await a.wav();
  await a.tool('add_audio_effect', { clip_ids: [kick], effect_id: 'reverb', params: { size: 2, mix: 0 } });
  await a.tool('set_keyframes', { clip_id: kick, property: 'audio.fx.0.params.mix', keyframes: [{ time: 0, value: 0, ease: 'linear' }, { time: 7.9, value: 0, ease: 'linear' }, { time: 8, value: 60, ease: 'linear' }] });
  const w = await a.wav();
  near(level(w.l, 1, 7.8), level(dry.l, 1, 7.8), 0.1, 'dry first');
  assert.ok(level(w.l, 10.4, 10.48) > level(dry.l, 10.4, 10.48) + 15, 'a room between the hits');
});

test('a song stops and returns in time, to the sample', async () => {
  const id = await one('song.wav');
  const whole = await a.wav();
  await a.page.evaluate(() => window.__qveDebug.setProject((p) => ({ ...p, canvas: { ...p.canvas, beat: { bpm: 171.3, offset: 0.1 } } })));
  const beat = 60 / 171.3;
  // A beat that is on no frame and no whole millisecond.
  const at = 0.1 + 20 * beat;
  const { data } = await a.tool('pause_song', { clip_id: id, at: 20, unit: 'beats', beats: 8 });
  assert.ok(Math.abs(data.gap - 8 * beat) < 1e-9);
  assert.equal(data.clips.length, 2);
  const s = await a.wav();
  const n = Math.round((at + 8 * beat) * RATE) - Math.round(at * RATE);
  const cut = Math.round(at * RATE);
  // Silent for exactly that long.
  const quiet = (i) => s.l[i] === 0;
  assert.ok(quiet(cut + 1) && quiet(cut + n - 1), 'silence');
  assert.ok(s.l.subarray(cut + 1, cut + n - 1).every((v) => v === 0));
  assert.ok(!s.l.subarray(cut + n + 10, cut + n + 60).every((v) => v === 0), 'back');
  // Everything after it is the song, 8 beats later. Within one sample (0.02 ms).
  const off = lag(whole.l, s.l, cut + RATE, 4800, n + RATE);
  assert.ok(Math.abs(off - n) <= 1, `comes back ${off - n} samples off`);
  assert.ok(differs(whole.l, s.l, off, cut + 2400, whole.l.length - RATE) < -80);
  // And the player does the same.
  const p = await played(at - 2, 2 + 8 * beat + 2);
  if (p) {
    const i0 = Math.round((at - 2) * RATE);
    const x = s.l.subarray(i0);
    const d = lag(x, p.l, 24000);
    const after = Math.round((2 + 8 * beat + 0.3) * RATE);
    assert.equal(lag(x, p.l, after), d, 'the gap is as long in the player');
    assert.ok(differs(x, p.l, d, 24000, after + RATE) < -70, `player against export: ${differs(x, p.l, d, 24000, after + RATE).toFixed(1)} dB`);
  }

  // Without a tempo in the project the beat is found in the song; a time in seconds goes to whole beats.
  const kick = await one('kick.wav');
  const r = await a.tool('pause_song', { clip_id: kick, at: 8, seconds: 1.9 });
  near(r.data.gap, 2, 0.01, 'four beats of 120 BPM');
  const e = await one('kick.wav');
  assert.equal((await a.tool('pause_song', { clip_id: e, at: 8, seconds: 1.9, resume_in_time: false })).data.gap, 1.9);
});

test('a muffled mp3 stops and goes on in time; many sounds one by one', async () => {
  const id = await one('tune.mp3');
  await a.tool('muffle_audio', { clip_id: id, from: 6, to: 12, cutoff: 900, fade: 0.2 });
  const whole = await a.wav();
  // Stopped in the middle of the muffle: the second half goes on muffled, and opens as late as the gap is long.
  await a.tool('pause_song', { clip_id: id, at: 9.0123, seconds: 2.8001, resume_in_time: false });
  const s = await a.wav();
  const n = Math.round((9.0123 + 2.8001) * RATE) - Math.round(9.0123 * RATE);
  for (const at of [10, 13]) near(lag(whole.l, s.l, at * RATE, 9600, n + 4800) - n, 0, 1, `offset at ${at} s, samples`);
  // Each half has its own AAC copy, so noise comes back with the codec's own error (28 dB under it), not bit for bit.
  const off = differs(whole.l, s.l, lag(whole.l, s.l, 13 * RATE, 9600, n + 4800), 10 * RATE, 11.9 * RATE);
  const after = differs(whole.l, s.l, lag(whole.l, s.l, 13 * RATE, 9600, n + 4800), 12.5 * RATE, 14 * RATE);
  console.log(`# mp3 after the gap: ${off.toFixed(1)} dB off while muffled, ${after.toFixed(1)} dB off when open`);
  assert.ok(off < -60 && after < -44, `the same sound: ${off.toFixed(1)}, ${after.toFixed(1)} dB`);

  await a.reset();
  const t0 = performance.now();
  for (let i = 0; i < 100; i++) await a.add(`hit${i % HITS}.wav`, { start: 0.1234 + i * 0.1 });
  const ms = (performance.now() - t0) / 100;
  const p = await a.project();
  assert.ok(p.clips.every((c, i) => Math.abs(c.start - (0.1234 + i * 0.1)) < 1e-9), 'sounds are not moved to a frame');
  console.log(`# add_to_timeline: ${ms.toFixed(1)} ms a call, ${p.tracks.filter((t) => t.type === 'audio').length} audio tracks`);
});

test('250 hits on many tracks: exact, the same in the player, and quick', async () => {
  await a.reset();
  const N = 250, beat = 60 / 171.3 / 2;
  const sounds = Array.from({ length: N }, (_, i) => ({ media: `hit${(i * 7) % HITS}.wav`, start: 0.2 + i * beat * 0.5, pan: (i % 5) * 40 - 80, volume: 60 + (i % 4) * 20 }));
  const t0 = performance.now();
  const { data } = await a.tool('add_sounds', { sounds });
  const added = performance.now() - t0;
  assert.equal(data.clip_ids.length, N);
  const p = await a.project();
  assert.ok(p.clips.every((c, i) => Math.abs(c.start - sounds[i].start) < 1e-9), 'every start is exact');
  const t1 = performance.now();
  const s = await a.wav();
  const mixed = performance.now() - t1;
  // Summed by hand from the files: the export adds nothing and loses nothing.
  const want = new Float32Array(s.l.length);
  const file = new Map();
  for (const h of sounds) {
    if (!file.has(h.media)) { const b = execFileSync(FFMPEG, ['-v', 'error', '-i', path.join(MEDIA, 'fx-' + h.media), '-f', 'f32le', '-ac', '1', '-']); file.set(h.media, new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))); }
    const x = file.get(h.media), g = (h.volume / 100) * (h.pan > 0 ? Math.cos((h.pan / 100) * (Math.PI / 2)) : 1), at = Math.round(h.start * RATE);
    for (let i = 0; i < x.length && at + i < want.length; i++) want[at + i] += x[i] * g;
  }
  assert.ok(differs(want, s.l, 0, 0, want.length) < -85, `export against the sum: ${differs(want, s.l, 0, 0, want.length).toFixed(1)} dB`);
  const from = 6, secs = 8;
  assert.ok(mixed < 12000 * SLOW, `${mixed} ms to export`);
  const g = await played(from, secs);
  if (!g) return;
  const x = s.l.subarray(from * RATE);
  const d = lag(x, g.l, 24000);
  // The very start may stutter on a machine without a graphics card.
  const miss = differs(x, g.l, d, SLOW > 1 ? RATE : 9600, (secs - 0.5) * RATE);
  console.log(`# 250 sounds on ${data.tracks.length} tracks: added in ${added.toFixed(0)} ms, exported in ${mixed.toFixed(0)} ms, player ${miss.toFixed(1)} dB off the export, frames p95 ${g.frames.p95.toFixed(1)} ms, worst ${g.frames.worst.toFixed(1)} ms`);
  if (miss >= -80) for (let t = 0.25; t < secs - 0.5; t += 0.25) console.log(`#   ${t} s: ${differs(x, g.l, d, t * RATE, (t + 0.25) * RATE).toFixed(1)} dB`);
  assert.ok(miss < -80, `the player is ${miss.toFixed(1)} dB off the export`);
  assert.equal(g.stats.elements, 0);
});

test('hits push the music down; the master rounds off its peaks', async () => {
  const id = await one('soft.wav');
  await a.tool('add_sounds', { sounds: [{ media: 'hit3.wav', start: 1, volume: 0.1 }] });
  await a.tool('set_ducking', { clip_ids: [id], under: 'sfx', amount: 12, attack: 0.01, release: 0.3 });
  const s = await a.wav();
  const alone = tone(s.l, 440, 0.2, 0.9);
  near(tone(s.l, 440, 1.02, 1.11), alone - 12, 0.5, 'under the hit');
  near(tone(s.l, 440, 1.6, 2.5), alone, 0.1, 'back up');
  const loud = await one('soft.wav');
  await a.tool('set_master_audio', { soft_clip: true, drive: 12, ceiling: -3 });
  assert.deepEqual((await a.project()).softClip, { on: true, drive: 12, ceiling: -3 });
  const c = await a.wav();
  const top = (x, a0, a1) => x.subarray(a0 * RATE, a1 * RATE).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const want = 0.7079 * Math.tanh((0.5 * 3.981) / 0.7079);
  near(top(c.l, 1, 2), want, 0.003, 'peak');
  const g = await played(0, 2);
  if (!g) return;
  near(top(g.l, 1, 1.8), want, 0.003, 'peak in the player');
  void loud;
});

test('no errors on the way', () => assert.deepEqual(a.errors, []));
