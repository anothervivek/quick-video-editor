// Audio clips in the preview: played from memory, on time to the sample.
//
// A media element starts some 10-50 ms late, differently every time, and its
// level follows the screen's frames. So the sound of audio clips is read as
// samples (the very ones the export mixes, GET /api/media/:name/sound) and
// scheduled ahead on the audio clock with its level curve. Hits keep their
// attack, land where they belong and a song comes back in time after a gap.
//
// The engine still plays these with elements: the sound of videos, reversed and
// speed-curved clips, clips retimed with their pitch kept, very long sources,
// and anything whose samples are not loaded yet when it has to start.

import { api } from '../api';
import { editor } from '../editor';
import { Clip, Project, clipEnd } from '../project';
import { fxUrl } from '../audiofx';
import { previewKeys } from './mix';

const RATE = 48000;
const AHEAD = 1.5; // s a clip is scheduled before it starts: a busy page must not make hits late
const LEVELS = 4; // s of level curve scheduled at a time
const WHOLE = 60; // s, files up to this long are loaded whole
const STEP = 10; // s, the grid parts of longer files are loaded on
const LONGEST = 600; // s of source one clip may keep in memory
const BUDGET = 400 << 20; // bytes of samples kept
const SOON = 30; // s ahead of the playhead that sounds are loaded
const LOADS = 4; // at once
const LATE = 0.06; // s the audio clock may drift from the player's before it is lined up again
const SOFT = 0.004; // s of ramp when a sound starts or stops in the middle

export interface Out { ctx: AudioContext; bus(track: string): AudioNode | null }

interface Part { key: string; media: string; copy?: string; a: number; b: number; shift: number } // `shift`: source time of the file's start
interface Loaded { buffer: AudioBuffer | null; bytes: number; used: number; stop: AbortController | null; failed: number }
interface Voice {
  sig: string; src: AudioBufferSourceNode; gain: GainNode; l: GainNode; r: GainNode; out: AudioNode; track: string;
  upto: number; // timeline time the level is scheduled to
  project: Project; // the edit the level was made from
}

const sounds = new Map<string, Loaded>();
const voices = new Map<string, Voice>();
/** Clips that started on an element because their samples were late: they stay there until the player stops or jumps. */
const onElement = new Set<string>();
let anchor: number | null = null; // audio clock minus timeline time, in whole samples: sounds keep the export's sample grid
let drift = 0;
let clockUse = 0;
let stale = false; // measurements arrived: levels are made again
let wake = () => {};
/** Called when samples have arrived. */
export const onLoaded = (fn: () => void) => { wake = fn; };
if (typeof window !== 'undefined') window.addEventListener('qve:audio-analysis', () => { stale = true; });

const rateOf = (c: Clip) => (c.speed > 0 ? c.speed : 1);
const suits = (c: Clip) => c.kind === 'audio' && !!c.media && !c.reverse && !c.freeze && !c.kf?.time?.length && !(c.curve && c.curve.length >= 2)
  && (rateOf(c) === 1 || !c.preservePitch) && c.out - c.in <= LONGEST;

const lengths = new Map<string, number>();
let lengthsOf: unknown = null;
function mediaDur(name: string): number {
  const media = editor.get().media;
  if (lengthsOf !== media) { lengthsOf = media; lengths.clear(); for (const m of media) lengths.set(m.name, m.duration); }
  return lengths.get(name) ?? 0;
}

/** The samples a clip needs: its file (or processed copy) and which part. null while its first processed copy is made. */
function partOf(c: Clip): Part | null {
  const copy = fxUrl(c, false);
  const shift = copy?.from ?? 0, len = copy?.len ?? mediaDur(c.media!);
  if (!(len > 0)) return null;
  const name = copy ? copy.url.slice(copy.url.lastIndexOf('/') + 1) : undefined;
  let a = 0, b = len;
  if (len > WHOLE) { a = Math.max(0, Math.floor((c.in - shift) / STEP) * STEP); b = Math.min(len, Math.ceil((c.out - shift) / STEP) * STEP); }
  return { key: `${name ?? c.media}|${a}|${b}`, media: c.media!, copy: name, a, b, shift };
}

async function load(p: Part, e: Loaded) {
  e.stop = new AbortController();
  try {
    const frames = Math.max(1, Math.ceil((p.b - p.a) * RATE));
    const buffer = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate: RATE });
    const l = buffer.getChannelData(0), r = buffer.getChannelData(1);
    const res = await api.sound(p.media, p.a, p.b, p.copy, e.stop.signal);
    if (!res.ok || !res.body) throw new Error(`Sound of ${p.media}: ${res.status}`);
    // Left and right are taken apart as they stream in, so a long song never holds up the page.
    const reader = res.body.getReader();
    let i = 0, rest = new Uint8Array(0);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let bytes = value;
      if (rest.length) { bytes = new Uint8Array(rest.length + value.length); bytes.set(rest); bytes.set(value, rest.length); }
      const n = bytes.length >> 3;
      const f = bytes.byteOffset % 4 ? new Float32Array(bytes.slice(0, n * 8).buffer) : new Float32Array(bytes.buffer, bytes.byteOffset, n * 2);
      for (let k = 0; k < n && i < frames; k++, i++) { l[i] = f[2 * k]; r[i] = f[2 * k + 1]; }
      rest = bytes.slice(n * 8);
    }
    if (!i) throw new Error(`No sound in ${p.media}`);
    e.buffer = buffer;
    e.bytes = frames * 8;
  } catch (err) {
    if ((err as Error).name === 'AbortError') { if (sounds.get(p.key) === e) sounds.delete(p.key); }
    else { e.failed = performance.now(); console.warn((err as Error).message); }
  } finally {
    e.stop = null;
    wake();
  }
}

/** Load what plays soon, nearest first, and let go of what was not needed for the longest time. */
function prepare(list: { c: Clip; part: Part; away: number }[]) {
  clockUse++;
  for (const { part } of list) { const e = sounds.get(part.key); if (e) e.used = clockUse; }
  let loading = 0, bytes = 0;
  for (const e of sounds.values()) { if (e.stop) loading++; bytes += e.bytes; }
  if (bytes > BUDGET) {
    for (const [key, e] of [...sounds].sort((x, y) => x[1].used - y[1].used)) {
      if (bytes <= BUDGET || e.used === clockUse) break;
      if (!e.stop) { sounds.delete(key); bytes -= e.bytes; }
    }
  }
  for (const { part } of list.sort((x, y) => x.away - y.away)) {
    if (loading >= LOADS || bytes > BUDGET) break;
    const e = sounds.get(part.key);
    if (e && (e.buffer || e.stop || performance.now() - e.failed < 5000)) continue;
    const fresh: Loaded = { buffer: null, bytes: 0, used: clockUse, stop: null, failed: 0 };
    sounds.set(part.key, fresh);
    loading++;
    load(part, fresh);
  }
}

function silence(v: Voice, ctx: AudioContext, now = false) {
  const t = ctx.currentTime;
  v.gain.gain.cancelAndHoldAtTime(t);
  v.gain.gain.linearRampToValueAtTime(0, t + SOFT);
  try { v.src.stop(now ? 0 : t + SOFT * 2); } catch { /* it ended */ }
}

/** Stop everything (pause, jump); the next sync starts what should be heard. */
export function stopVoices(ctx: AudioContext | null) {
  if (ctx) for (const v of voices.values()) silence(v, ctx);
  voices.clear();
  onElement.clear();
  anchor = null;
}

const clockAt = (t: number) => anchor! + t;
const onSample = (t: number) => Math.round(t * RATE) / RATE;

/** Schedule a clip's level from where it is known to a few seconds on. */
function levels(v: Voice, p: Project, c: Clip, t: number, afresh: boolean, ctx: AudioContext) {
  const end = clipEnd(c);
  if (!afresh && (v.upto >= end - 1e-6 || v.upto - t > LEVELS / 2)) return;
  const from = afresh ? Math.max(c.start, t) : v.upto;
  const to = Math.min(end, from + LEVELS);
  if (to <= from) return;
  const keys = previewKeys(p, c, from, to);
  const now = ctx.currentTime;
  for (const [param, ks] of [[v.gain.gain, keys.gain], [v.l.gain, keys.l], [v.r.gain, keys.r]] as const) {
    // An edit while it sounds: glide over to the new curve.
    const glide = afresh && from > c.start + 1e-6;
    if (afresh) param.cancelAndHoldAtTime(now);
    for (const [i, k] of ks.entries()) {
      const at = clockAt(from + k.t);
      if (i === 0 && !afresh) { if (ks.length === 1) param.setValueAtTime(k.v, Math.max(now, at)); continue; }
      if (i === 0) {
        if (glide) param.linearRampToValueAtTime(k.v, Math.max(now, at) + SOFT);
        // A hair early, so the very first sample is heard too.
        else param.setValueAtTime(k.v, Math.max(now, at - 0.5 / RATE));
      } else if (at > now + (glide ? SOFT : 0)) param.linearRampToValueAtTime(k.v, at);
    }
    // A flat stretch gets an end point, so a later ramp starts there and not here.
    if (ks.length === 1) param.setValueAtTime(ks[0].v, Math.max(now + (glide ? SOFT : 0), clockAt(to)));
  }
  v.upto = to;
}

function start(p: Project, c: Clip, part: Part, buffer: AudioBuffer, sig: string, t: number, o: Out): Voice | null {
  const bus = o.bus(c.track);
  if (!bus) return null;
  const { ctx } = o;
  const rate = rateOf(c);
  // Its first sample; joined in the middle when the player starts or jumps inside it.
  const soonest = onSample(ctx.currentTime + 0.003);
  let when = clockAt(onSample(c.start)), offset = c.in - part.shift - part.a;
  const joined = when < soonest;
  if (joined) { offset += (soonest - when) * rate; when = soonest; }
  const left = c.out - part.shift - part.a - offset;
  if (left <= 0) return null;
  const src = new AudioBufferSourceNode(ctx, { buffer, playbackRate: rate });
  const gain = ctx.createGain(), split = ctx.createChannelSplitter(2), l = ctx.createGain(), r = ctx.createGain(), out = ctx.createChannelMerger(2);
  src.connect(gain).connect(split);
  split.connect(l, 0); split.connect(r, 1);
  l.connect(out, 0, 0); r.connect(out, 0, 1);
  out.connect(bus);
  gain.gain.value = 0;
  // Whole samples, as the export cuts them.
  src.start(onSample(when), Math.max(0, onSample(offset)), left);
  src.onended = () => { out.disconnect(); src.disconnect(); };
  const v: Voice = { sig, src, gain, l, r, out, track: c.track, upto: c.start, project: p };
  if (joined) gain.gain.setValueAtTime(0, soonest);
  levels(v, p, c, t, true, ctx);
  return v;
}

/**
 * Keep the sounds of the edit going at timeline time t (`clock`: the player's own time, which runs
 * a little before t while the first sound is on its way). Answers which clips it plays, so the
 * engine leaves those alone. `p` is the flattened project.
 */
export function syncVoices(p: Project, t: number, clock: number, playing: boolean, jumped: boolean, loopEnd: number, o: Out | null): (c: Clip) => boolean {
  if (jumped || !playing) { if (voices.size || anchor !== null || onElement.size) stopVoices(o?.ctx ?? null); }
  const near: { c: Clip; part: Part; away: number }[] = [];
  const parts = new Map<string, Part>();
  for (const c of p.clips) {
    if (!suits(c)) continue;
    const end = clipEnd(c);
    const away = t < c.start ? c.start - t : t >= end ? (loopEnd < Infinity ? c.start + loopEnd - t : Infinity) : 0;
    if (away > SOON) continue;
    const part = partOf(c);
    if (!part) continue;
    parts.set(c.id, part);
    near.push({ c, part, away });
  }
  prepare(near);
  const ready = (c: Clip) => { const part = parts.get(c.id); return (part && sounds.get(part.key)?.buffer) || null; };
  if (!playing || !o || o.ctx.state !== 'running') return (c) => !onElement.has(c.id) && !!ready(c);

  // Line the timeline up with the audio clock; what is heard comes out `latency` later.
  const { ctx } = o;
  const latency = lag(ctx);
  const expected = ctx.currentTime + (t - clock) - latency;
  if (anchor !== null) {
    // The audio clock moves in little jumps: only a lasting difference counts.
    drift = drift * 0.95 + (clockAt(t) - expected) * 0.05;
    if (Math.abs(drift) > LATE) { const keep = [...onElement]; stopVoices(ctx); keep.forEach((id) => onElement.add(id)); }
  }
  if (anchor === null) { anchor = onSample(expected - t); drift = 0; }

  const live = new Set<string>();
  for (const { c, part } of near) {
    const end = clipEnd(c);
    if (t >= end || c.start - t > AHEAD) continue;
    if (onElement.has(c.id)) continue;
    live.add(c.id);
    const old = voices.get(c.id);
    const buffer = sounds.get(part.key)?.buffer;
    if (!buffer) {
      // A new processed copy is on its way: the old one plays on. Else it starts on an element.
      if (!old && t >= c.start) { onElement.add(c.id); live.delete(c.id); }
      else if (old) levels(old, p, c, t, old.project !== p || stale, ctx);
      continue;
    }
    const sig = `${part.key}|${c.in}|${c.out}|${c.start}|${rateOf(c)}|${c.track}`;
    if (old && old.sig === sig) {
      levels(old, p, c, t, old.project !== p || stale, ctx);
      old.project = p;
      continue;
    }
    if (old) silence(old, ctx);
    const v = start(p, c, part, buffer, sig, t, o);
    if (v) voices.set(c.id, v); else voices.delete(c.id);
  }
  stale = false;
  for (const [id, v] of voices) {
    if (live.has(id)) continue;
    // Past its end it has stopped by itself; deleted or moved away it is stopped.
    const c = p.clips.find((x) => x.id === id);
    if (!c || t < clipEnd(c)) silence(v, ctx);
    voices.delete(id);
  }
  return (c) => !onElement.has(c.id) && (voices.has(c.id) || !!ready(c));
}

/** Forget the samples of a media file (it was removed; another may take its name). */
export function forgetSound(media: string) {
  for (const key of sounds.keys()) if (key.startsWith(media + '|')) { sounds.get(key)!.stop?.abort(); sounds.delete(key); }
}

/** Seconds from the audio clock to the speaker. */
export const lag = (ctx: AudioContext) => Math.min(0.3, ctx.outputLatency || ctx.baseLatency || 0);

/** For the performance checks: what is loaded and playing. */
export const voiceStats = () => ({
  playing: voices.size, elements: onElement.size, loading: [...sounds.values()].filter((e) => e.stop).length,
  loaded: [...sounds.values()].filter((e) => e.buffer).length, bytes: [...sounds.values()].reduce((s, e) => s + e.bytes, 0),
});
