// How loud each clip is at every moment, in one place for the preview and the
// export: volume (keyframes), clip gain, loudness normalization, ducking under
// dialogue, pan / balance, track faders, solo / mute and the master fader.
// The preview evaluates these live; the export samples the same functions into
// gain envelopes for server/audio.js.

import { editor } from '../editor';
import { Clip, Project, Track, avgSpeed, clipDur, clipEnd, fadeAt, soundless } from '../project';
import { keyframeValue, localTimeOf } from '../anim';
import { audioOf, roleOf } from './fx';
import { loudness, speech } from './analysis';
import { ensureFx, sourceWindow } from '../audiofx';

export const dbToGain = (db: number) => Math.pow(10, db / 20);
export const gainToDb = (g: number) => (g > 0 ? 20 * Math.log10(g) : -Infinity);
const durOf = (c: Clip) => editor.get().media.find((m) => m.name === c.media)?.duration ?? 0;

// ---------------------------------------------------------------- tracks, solo, mute

export const soloActive = (p: Project) => p.tracks.some((t) => t.solo);

/** Does a track reach the mix (not muted, and soloed when anything is)? */
export function trackAudible(p: Project, t: Track | undefined): boolean {
  if (!t || t.muted) return false;
  return !soloActive(p) || !!t.solo;
}

/** Fader dB to gain; the bottom of the fader (-60) is silence. */
const fader = (db: number) => (db <= -60 ? 0 : dbToGain(db));
export const trackGain = (t: Track | undefined) => fader(t?.volume ?? 0);
export const masterGain = (p: Project) => fader(p.masterVolume ?? 0);

/** Can this clip make sound at all? */
export function hasSound(c: Clip): boolean {
  if (!c.media || soundless(c)) return false;
  if (c.kind === 'audio') return true;
  return c.kind === 'video' && !!editor.get().media.find((m) => m.name === c.media)?.hasAudio;
}

export function clipAudible(p: Project, c: Clip): boolean {
  return hasSound(c) && !audioOf(c).mute && trackAudible(p, p.tracks.find((t) => t.id === c.track));
}

// ---------------------------------------------------------------- loudness normalization

/** Gain (dB) that brings the clip to its loudness or peak target, or 0. `limited` when peaks held it back. */
export function normGain(c: Clip, m: { lufs: number; peak: number; truePeak: number } | null = loudness.get(c)): { db: number; limited: boolean; ready: boolean } {
  const a = audioOf(c);
  if (!a.normalize) return { db: 0, limited: false, ready: true };
  if (!m || m.lufs <= -69) return { db: 0, limited: false, ready: !!m };
  if (a.normMode === 'peak') return { db: +(a.peak - m.peak).toFixed(2), limited: false, ready: true };
  const want = a.lufs - m.lufs;
  // Never push true peaks over -1 dBTP: add a limiter to go louder.
  const room = -1 - m.truePeak;
  const db = Math.min(want, room);
  return { db: +db.toFixed(2), limited: want - db > 0.25, ready: true };
}

// ---------------------------------------------------------------- ducking

interface Span { t0: number; t1: number }

/** Speech on the timeline for one dialogue clip (null while it is being analyzed). */
function speechSpans(c: Clip, exact?: { ranges: Span[] } | null): Span[] | null {
  const sp = exact !== undefined ? exact : speech.get(c);
  if (!sp) return null;
  const d = durOf(c) || c.out;
  const end = clipEnd(c);
  const out: Span[] = [];
  for (const r of sp.ranges) {
    // Window coordinates -> source time -> timeline.
    const s0 = c.reverse ? d - r.t1 : r.t0, s1 = c.reverse ? d - r.t0 : r.t1;
    const lo = Math.max(c.in, Math.min(s0, s1)), hi = Math.min(c.out, Math.max(s0, s1));
    if (hi <= lo) continue;
    const a = c.start + localTimeOf(c, c.reverse ? hi : lo), b = c.start + localTimeOf(c, c.reverse ? lo : hi);
    const t0 = Math.max(c.start, Math.min(a, b)), t1 = Math.min(end, Math.max(a, b));
    if (t1 > t0) out.push({ t0, t1 });
  }
  return out;
}

const HIT = 0.12; // s of a hit that hold the music down; the release brings it back

/** What a clip ducks under: speech, hits (sound effects), or both. */
const under = (m: Clip, what: 'dialogue' | 'sfx') => { const u = audioOf(m).duck?.under ?? 'dialogue'; return u === 'both' || u === what; };

/** The clips whose start a music / ambience clip ducks under. */
export function hitsFor(p: Project, m: Clip): Clip[] {
  if (!under(m, 'sfx')) return [];
  return p.clips.filter((c) => c.id !== m.id && roleOf(c) === 'sfx' && clipAudible(p, c) && c.start < clipEnd(m) && clipEnd(c) > m.start);
}

/** The clips whose speech a music / ambience clip ducks under. */
export function dialogueFor(p: Project, m: Clip): Clip[] {
  if (!under(m, 'dialogue')) return [];
  const s = m.start, e = clipEnd(m);
  return p.clips.filter((c) => c.id !== m.id && roleOf(c) === 'dialogue' && clipAudible(p, c) && c.start < e && clipEnd(c) > s);
}

export interface Envelope { pts: { t: number; v: number }[] } // timeline time, linear gain

/** Merge speech spans that are closer than `gap`. */
function merge(spans: Span[], gap: number): Span[] {
  const sorted = [...spans].sort((a, b) => a.t0 - b.t0);
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.t0 - last.t1 < gap) last.t1 = Math.max(last.t1, s.t1);
    else out.push({ ...s });
  }
  return out;
}

/**
 * Ducking envelope of a clip: full level, dipping by `amount` dB under speech
 * (reaching the dip as the speech starts, recovering after it). null = no ducking.
 */
export function duckEnvelope(p: Project, m: Clip, spansOf: (c: Clip) => Span[] | null = (c) => speechSpans(c)): Envelope | null {
  const d = audioOf(m).duck;
  if (!d?.on || d.amount <= 0 || !hasSound(m)) return null;
  const role = roleOf(m);
  if (role === 'dialogue') return null;
  const spans: Span[] = [];
  for (const c of dialogueFor(p, m)) spans.push(...(spansOf(c) ?? []));
  for (const c of hitsFor(p, m)) spans.push({ t0: c.start, t1: Math.min(clipEnd(c), c.start + HIT) });
  if (!spans.length) return null;
  const atk = Math.max(under(m, 'sfx') ? 0.005 : 0.02, d.attack), rel = Math.max(0.02, d.release);
  const low = dbToGain(-d.amount);
  const pts: { t: number; v: number }[] = [];
  for (const s of merge(spans, atk + rel)) {
    pts.push({ t: s.t0 - atk, v: 1 }, { t: s.t0, v: low }, { t: s.t1, v: low }, { t: s.t1 + rel, v: 1 });
  }
  return { pts };
}

const envCache = new WeakMap<Project, Map<string, { v: number; env: Envelope | null }>>();

/** Ducking gain of clip `m` at timeline time t (cached per project version). */
export function duckAt(p: Project, m: Clip, t: number): number {
  if (!audioOf(m).duck?.on) return 1;
  let map = envCache.get(p);
  if (!map) { map = new Map(); envCache.set(p, map); }
  const ver = speech.version();
  let hit = map.get(m.id);
  if (!hit || hit.v !== ver) { hit = { v: ver, env: duckEnvelope(p, m) }; map.set(m.id, hit); }
  return hit.env ? envelopeAt(hit.env, t) : 1;
}

export function envelopeAt(env: Envelope, t: number): number {
  const pts = env.pts;
  if (!pts.length || t <= pts[0].t) return pts[0]?.v ?? 1;
  for (let i = 1; i < pts.length; i++) {
    if (t <= pts[i].t) {
      const a = pts[i - 1], b = pts[i];
      return b.t > a.t ? a.v + (b.v - a.v) * ((t - a.t) / (b.t - a.t)) : b.v;
    }
  }
  return pts[pts.length - 1].v;
}

/** How many dialogue clips and speech passages a clip ducks under (for the Audio tab). */
export function duckSummary(p: Project, m: Clip): { clips: number; passages: number; hits: number; analyzing: boolean } {
  const ds = dialogueFor(p, m);
  let passages = 0, analyzing = false;
  for (const c of ds) {
    const sp = speechSpans(c);
    if (sp === null) analyzing = true;
    else passages += sp.length;
  }
  return { clips: ds.length, passages, hits: hitsFor(p, m).length, analyzing };
}

// ---------------------------------------------------------------- per clip

/** Linear gain of a clip at clip-local time (volume keyframes, gain, loudness, ducking); no fades, track or master. */
export function clipGainAt(p: Project, c: Clip, local: number, norm = normGain(c).db): number {
  const a = audioOf(c);
  const vol = c.kf?.volume?.length ? keyframeValue(c.kf.volume, local) : c.volume;
  return Math.max(0, vol / 100) * dbToGain(a.gain + norm) * duckAt(p, c, c.start + local);
}

/** Pan of a clip at clip-local time, -1..1 (keyframes win). */
export function panAt(c: Clip, local: number): number {
  const keys = c.kf?.['audio.pan'];
  const v = keys?.length ? keyframeValue(keys, local) : audioOf(c).pan;
  return Math.max(-1, Math.min(1, (v || 0) / 100));
}

/** Balance law: the far side fades out, the near side stays at full level. */
export function balance(pan: number): [number, number] {
  const k = Math.max(-1, Math.min(1, pan));
  return [k > 0 ? Math.cos((k * Math.PI) / 2) : 1, k < 0 ? Math.cos((-k * Math.PI) / 2) : 1];
}

/** Everything the preview needs for a clip at timeline time t. */
export function previewLevels(p: Project, c: Clip, t: number): { gain: number; l: number; r: number } {
  if (!clipAudible(p, c) || t < c.start || t >= clipEnd(c)) return { gain: 0, l: 1, r: 1 };
  const local = t - c.start;
  const [cl, cr] = balance(panAt(c, local));
  const tr = p.tracks.find((x) => x.id === c.track);
  const [tl, trr] = balance((tr?.pan ?? 0) / 100);
  return { gain: clipGainAt(p, c, local) * fadeAt(c, t), l: cl * tl, r: cr * trr };
}

// ---------------------------------------------------------------- master

/** The master's soft clip as [gain in, curve, gain out]: out = ceiling * tanh(drive * in / ceiling), as in server/audio.js. */
export function softClipOf(p: Project): { pre: number; post: number } | null {
  const m = p.softClip;
  if (!m?.on) return null;
  const c = dbToGain(Math.min(0, Math.max(-24, m.ceiling)));
  return { pre: dbToGain(Math.min(24, Math.max(0, m.drive))) / c, post: c };
}

// ---------------------------------------------------------------- export

interface Key { t: number; v: number }

/** Sample f over [0, dur] (every `step` s plus `extra` breakpoints) and drop points a straight line explains. */
function sample(f: (t: number) => number, dur: number, extra: number[], step = 1 / 25): Key[] {
  const ts = new Set<number>([0, dur]);
  for (let t = step; t < dur; t += step) ts.add(+t.toFixed(4));
  for (const t of extra) if (t > 0 && t < dur) { ts.add(+t.toFixed(4)); ts.add(+Math.max(0, t - 1e-3).toFixed(4)); }
  const all = [...ts].sort((a, b) => a - b).map((t) => ({ t, v: f(t) }));
  const out: Key[] = [all[0]];
  for (let i = 1; i < all.length - 1; i++) {
    const a = out[out.length - 1], b = all[i], n = all[i + 1];
    const lerp = a.v + (n.v - a.v) * ((b.t - a.t) / Math.max(1e-9, n.t - a.t));
    if (Math.abs(lerp - b.v) > 0.0015 + 0.003 * Math.abs(b.v)) out.push(b);
  }
  out.push(all[all.length - 1]);
  const flat = out.every((k) => Math.abs(k.v - out[0].v) < 1e-4);
  return (flat ? [out[0]] : out).map((k) => ({ t: +k.t.toFixed(4), v: +k.v.toFixed(5) }));
}

/** Moments (clip-local) where a clip's level or pan may bend: keyframes, ducking, fades. */
function bends(c: Clip, env: Envelope | null): number[] {
  const dur = clipDur(c);
  return [...(c.kf?.volume ?? []).map((k) => k.t), ...(c.kf?.['audio.pan'] ?? []).map((k) => k.t), ...(env?.pts ?? []).map((k) => k.t - c.start), c.fadeIn, dur - c.fadeOut];
}

/** What the preview schedules for a clip between two timeline moments: level and channel gains, t from `t0`. */
export function previewKeys(p: Project, c: Clip, t0: number, t1: number): { gain: Key[]; l: Key[]; r: Key[] } {
  // The clip's end belongs to it here (a fade ends there).
  const at = (t: number) => previewLevels(p, c, Math.min(t0 + t, clipEnd(c) - 1e-6));
  const env = audioOf(c).duck?.on ? duckEnvelope(p, c) : null;
  const breaks = bends(c, env).map((t) => t + c.start - t0);
  return { gain: sample((t) => at(t).gain, t1 - t0, breaks), l: sample((t) => at(t).l, t1 - t0, breaks), r: sample((t) => at(t).r, t1 - t0, breaks) };
}

/** Keys cut to [head, head + dur] and shifted to start at 0 (values at the cut points interpolated). */
function cutKeys(keys: Key[], head: number, dur: number): Key[] {
  if (keys.length < 2) return keys;
  const at = (t: number) => envelopeAt({ pts: keys }, t);
  const inside = keys.filter((k) => k.t > head + 1e-4 && k.t < head + dur - 1e-4).map((k) => ({ t: +(k.t - head).toFixed(4), v: k.v }));
  return [{ t: 0, v: +at(head).toFixed(5) }, ...inside, { t: +dur.toFixed(4), v: +at(head + dur).toFixed(5) }];
}

/**
 * Audio clips for the server's mixer (AudioClip in server/audio.js), with every
 * level baked into envelopes. `range` cuts the mix to part of the timeline
 * (shifted to start at 0).
 */
export async function exportAudioClips(snap?: { project: Project }, range?: { from: number; to: number }): Promise<unknown[]> {
  const p = snap?.project ?? editor.get().project;
  const all = await buildClips(p);
  if (!range) return all;
  const out: typeof all = [];
  for (const a of all) {
    const end = a.start + a.dur;
    if (end <= range.from + 1e-4 || a.start >= range.to - 1e-4) continue;
    const head = Math.max(0, range.from - a.start); // timeline seconds cut from the front
    const tail = Math.max(0, end - range.to); // and from the back
    const dur = a.dur - head - tail;
    out.push({
      ...a,
      in: a.in + head * a.speed,
      start: Math.max(0, a.start - range.from),
      dur,
      fadeIn: Math.max(0, a.fadeIn - head),
      fadeOut: Math.max(0, a.fadeOut - tail),
      gainKeys: cutKeys(a.gainKeys, head, dur),
      ...(a.panL ? { panL: cutKeys(a.panL, head, dur), panR: cutKeys(a.panR!, head, dur) } : {}),
    });
  }
  return out;
}

interface MixClip {
  media: string; in: number; start: number; dur: number; volume: number; fadeIn: number; fadeOut: number;
  speed: number; reverse: boolean; preservePitch: boolean; gainKeys: Key[]; panL?: Key[]; panR?: Key[];
  afx?: { spec: unknown; from: number; len: number }; stab?: string;
}

async function buildClips(p: Project): Promise<MixClip[]> {
  const clips = p.clips.filter((c) => clipAudible(p, c));
  const hasVol = (c: Clip) => c.volume > 0 || !!c.kf?.volume?.length;

  // Processed copies, loudness and speech analysis must be exact before mixing.
  const ducked = clips.filter((c) => audioOf(c).duck?.on);
  const speakers = new Set<Clip>();
  for (const m of ducked) for (const c of dialogueFor(p, m)) speakers.add(c);
  const reqs = new Map<string, Awaited<ReturnType<typeof ensureFx>>>();
  await Promise.all([...new Set([...clips, ...speakers])].map(async (c) => { reqs.set(c.id, await ensureFx(c)); }));
  const norms = new Map<string, number>();
  await Promise.all(clips.map(async (c) => { if (audioOf(c).normalize) norms.set(c.id, normGain(c, await loudness.exact(c)).db); }));
  const spans = new Map<string, Span[]>();
  await Promise.all([...speakers].map(async (c) => { spans.set(c.id, speechSpans(c, await speech.exact(c)) ?? []); }));
  const envs = new Map<string, Envelope | null>();
  for (const m of ducked) envs.set(m.id, duckEnvelope(p, m, (c) => spans.get(c.id) ?? []));

  return clips.filter(hasVol).map((c) => {
    const d = durOf(c);
    const dur = clipDur(c);
    const tr = p.tracks.find((t) => t.id === c.track);
    const fixed = trackGain(tr) * masterGain(p);
    const norm = norms.get(c.id) ?? 0;
    const env = envs.get(c.id) ?? null;
    const a = audioOf(c);
    const gainAt = (local: number) => {
      const vol = c.kf?.volume?.length ? keyframeValue(c.kf.volume, local) : c.volume;
      return Math.max(0, vol / 100) * dbToGain(a.gain + norm) * (env ? envelopeAt(env, c.start + local) : 1) * fixed;
    };
    const breaks = [...(c.kf?.volume ?? []).map((k) => k.t), ...(env?.pts ?? []).map((k) => k.t - c.start)];
    const gainKeys = sample(gainAt, dur, breaks);
    const trackPan = (tr?.pan ?? 0) / 100;
    const panned = trackPan !== 0 || a.pan !== 0 || !!c.kf?.['audio.pan']?.length;
    const panBreaks = (c.kf?.['audio.pan'] ?? []).map((k) => k.t);
    const req = reqs.get(c.id) ?? null;
    return {
      // Reversed clips: `in` is on the reversed copy's timeline (duration - source end).
      media: c.media!, in: sourceWindow(c, d)[0],
      start: c.start, dur,
      volume: 100, fadeIn: c.fadeIn, fadeOut: c.fadeOut,
      speed: avgSpeed(c), reverse: c.reverse, preservePitch: c.preservePitch,
      gainKeys,
      ...(panned ? {
        panL: sample((t) => balance(panAt(c, t))[0] * balance(trackPan)[0], dur, panBreaks),
        panR: sample((t) => balance(panAt(c, t))[1] * balance(trackPan)[1], dur, panBreaks),
      } : {}),
      ...(req ? { afx: { spec: req.spec, from: req.from, len: req.len } } : {}),
      stab: c.kind === 'video' && c.stabilize !== 'off' ? c.stabilize : undefined,
    };
  });
}
