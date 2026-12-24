// "Send to your editing app": the timeline files must keep every clip, in the
// right place, with the right sound, whatever the cuts and file names are.

import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './features-load.mjs';

const { toFcpxml, toXmeml, project } = await load(`
  export { toFcpxml, toXmeml } from './lib/nle';
  export * as project from './lib/project';
`);
const { EMPTY_PROJECT, newClip, newTrack } = project;

const FILES = [
  { name: 'shot.mp4', kind: 'video', duration: 20, width: 1920, height: 1080, hasAudio: true },
  { name: 'pic.jpg', kind: 'image', duration: 0, width: 800, height: 600, hasAudio: false },
  { name: 'Tom & "Jerry" <1> #2 100%?.wav', kind: 'audio', duration: 30, width: 0, height: 0, hasAudio: true },
];
const SONG = FILES[2].name;

/** clips: [kind, media, start, length, extra], main track first, then overlay ("up") and audio. */
function edit(clips, fps = 30) {
  const p = { ...EMPTY_PROJECT, canvas: { ...EMPTY_PROJECT.canvas, fps } };
  const up = { ...newTrack('media', p), id: 'up' }, main = { ...newTrack('media', p), id: 'main' }, snd = { ...newTrack('audio', p), id: 'snd' };
  return { ...p, tracks: [up, main, snd], clips: clips.map(([kind, media, start, dur, x = {}], i) => ({ ...newClip(kind, x.track ?? (kind === 'audio' ? 'snd' : 'main'), start, dur, { media }), id: 'c' + i, ...x })) };
}

/** A strict little XML reader: throws on anything not well formed. */
function parse(xml) {
  const root = { tag: '#', at: {}, kids: [], text: '' }, open = [root];
  const src = xml.replace(/^<\?xml[^>]*\?>\s*/, '').replace(/^<!DOCTYPE \w+>\s*/, '');
  const ent = (s) => { assert.ok(!/&(?!(amp|lt|gt|quot|apos);)/.test(s), `bare & in ${s}`); return s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e]); };
  let i = 0;
  while (i < src.length) {
    if (src[i] !== '<') { const j = src.indexOf('<', i); const end = j < 0 ? src.length : j; open.at(-1).text += ent(src.slice(i, end)); i = end; continue; }
    const m = /^<(\/?)([\w-]+)((?:\s+[\w-]+="[^"<]*")*)\s*(\/?)>/.exec(src.slice(i));
    assert.ok(m, 'not well formed: ' + src.slice(i, i + 80));
    i += m[0].length;
    if (m[1]) { assert.equal(open.pop().tag, m[2]); continue; }
    const node = { tag: m[2], at: Object.fromEntries([...m[3].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], ent(a[2])])), kids: [], text: '' };
    open.at(-1).kids.push(node);
    if (!m[4]) open.push(node);
  }
  assert.equal(open.length, 1, 'unclosed tags');
  return root.kids[0];
}
const all = (n, tag) => n.kids.flatMap((k) => [...(k.tag === tag ? [k] : []), ...all(k, tag)]);
const one = (n, tag) => n.kids.find((k) => k.tag === tag);
const sec = (s) => { const [a, b = '1'] = s.replace('s', '').split('/'); return a / b; };
/** Every clip of an FCPXML with its absolute time in frames, following the connections. */
function fcpClips(root, fps) {
  const out = [];
  const walk = (n, base) => { for (const k of n.kids) if (k.at.offset !== undefined) {
    const at = base + sec(k.at.offset);
    if (k.tag !== 'gap') out.push({ name: k.at.name, at: Math.round(at * fps), d: Math.round(sec(k.at.duration) * fps), start: Math.round(sec(k.at.start) * fps), n: k });
    walk(k, at - sec(k.at.start));
  } };
  walk(all(root, 'spine')[0], 0);
  return out;
}

test('cuts that fall between frames keep every clip, back to back', () => {
  // 10.5 frames each: rounding start and length on their own overlaps them by a frame.
  const d = 10.5 / 30;
  const p = edit(Array.from({ length: 9 }, (_, i) => ['video', 'shot.mp4', i * d, d, { in: i, out: i + d }]));
  const f = fcpClips(parse(toFcpxml(p, FILES, '/m', 'x').xml), 30);
  assert.equal(f.length, 9);
  f.forEach((c, i) => { if (i) assert.equal(c.at, f[i - 1].at + f[i - 1].d); });
  const items = all(all(parse(toXmeml(p, FILES, '/m', 'x').xml), 'video')[0], 'clipitem');
  assert.equal(items.length, 9);
  items.forEach((c, i) => { if (i) assert.equal(one(c, 'start').text, one(items[i - 1], 'end').text); });
});

test('overlays keep their time over a trimmed video and a split photo', () => {
  const p = edit([
    ['video', 'shot.mp4', 0, 4, { in: 5, out: 9 }],
    ['image', 'pic.jpg', 4, 4, { in: 2, out: 6 }], // the right half of a photo that was split
    ['image', 'pic.jpg', 1, 2, { track: 'up' }], ['image', 'pic.jpg', 5, 2, { track: 'up' }], ['audio', SONG, 6, 10],
  ]);
  const got = fcpClips(parse(toFcpxml(p, FILES, '/m', 'x').xml), 30).map((c) => [c.name, c.at, c.d]);
  assert.deepEqual(got.sort((a, b) => a[1] - b[1]), [['shot.mp4', 0, 120], ['pic.jpg', 30, 60], ['pic.jpg', 120, 120], ['pic.jpg', 150, 60], [SONG, 180, 300]]);
});

test('muted sound stays muted, and gain and faders count', () => {
  const p = edit([
    ['video', 'shot.mp4', 0, 4, { in: 0, out: 4 }], ['video', 'shot.mp4', 4, 4, { in: 0, out: 4 }], ['audio', SONG, 0, 4], ['audio', SONG, 4, 4],
  ]);
  const quiet = (c, o) => { c.audio = { ...c.audio, ...o }; };
  quiet(p.clips[0], { mute: true }); quiet(p.clips[2], { mute: true }); quiet(p.clips[3], { gain: -6 });
  p.tracks[2].volume = -4;
  const f = fcpClips(parse(toFcpxml(p, FILES, '/m', 'x').xml), 30);
  const [v1, v2] = f.filter((c) => c.name === 'shot.mp4'), [a1, a2] = f.filter((c) => c.name === SONG);
  assert.equal(v1.n.at.srcEnable, 'video');
  assert.equal(v2.n.at.srcEnable, undefined);
  assert.equal(a1.n.at.enabled, '0');
  assert.equal(one(a2.n, 'adjust-volume').at.amount, '-10.0dB');
  const x = one(one(one(parse(toXmeml(p, FILES, '/m', 'x').xml), 'sequence'), 'media'), 'audio').kids.map((t) => all(t, 'clipitem'));
  assert.equal(x[0].length, 1); // the muted shot's sound is left out
  assert.deepEqual(x[1].map((c) => one(c, 'enabled').text), ['FALSE', 'TRUE']);
  p.tracks[2].muted = true;
  assert.ok(fcpClips(parse(toFcpxml(p, FILES, '/m', 'x').xml), 30).filter((c) => c.name === SONG).every((c) => c.n.at.enabled === '0'));
});

test('never asks for more of a file than there is', () => {
  // Half speed: 30 s on the timeline from 15 s of a 20 s file.
  const p = edit([['video', 'shot.mp4', 0, 15, { in: 5, out: 20, speed: 0.5 }]]);
  for (const c of fcpClips(parse(toFcpxml(p, FILES, '/m', 'x').xml), 30)) assert.ok(c.start + c.d <= 20 * 30, `${c.start}+${c.d}`);
  for (const c of all(parse(toXmeml(p, FILES, '/m', 'x').xml), 'clipitem')) assert.ok(+one(c, 'out').text <= 20 * 30);
});

test('file links work for odd names and Windows folders', () => {
  const p = edit([['audio', SONG, 0, 2]]);
  for (const [dir, want] of [['/Users/a b/media', '/Users/a b/media/'], ['C:\\Users\\A B\\media', '/C:/Users/A B/media/']]) {
    const src = all(parse(toFcpxml(p, FILES, dir, 'A & B <"x">').xml), 'media-rep')[0].at.src;
    const u = new URL(src);
    assert.equal(u.host, '');
    assert.equal(decodeURIComponent(u.pathname), want + SONG);
    const x = new URL(all(parse(toXmeml(p, FILES, dir, 'x').xml), 'pathurl')[0].text);
    assert.equal(decodeURIComponent(x.pathname), want + SONG);
  }
});

test('NTSC rates use exact fractions', () => {
  const p = edit([['video', 'shot.mp4', 0, 10, { in: 0, out: 10 }]], 29.97);
  const { xml } = toFcpxml(p, FILES, '/m', 'x');
  assert.ok(xml.includes('frameDuration="1001/30000s"'));
  assert.equal(all(parse(xml), 'asset-clip')[0].at.duration, `${300 * 1001}/30000s`);
  assert.ok(toXmeml(p, FILES, '/m', 'x').xml.includes('<timebase>30</timebase><ntsc>TRUE</ntsc>'));
});
