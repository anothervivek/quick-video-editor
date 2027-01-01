// Smart tools: beat markers, silence removal, scene splitting and filler-word
// cuts. Analysis runs locally (server/smart.js with ffmpeg, beat tracking
// here); edits go through splitClip so speed, keyframes and effects carry over.

import { editor, setProject } from '../editor';
import { select } from '../actions';
import { Clip, Marker, Project, clipDur, clipEnd, fpsOf, toFrame, uid, remapped } from '../project';
import { localTimeOf, splitClip } from '../anim';
import { aiApi, transcribe } from './api';
import { isFiller } from './captions';

const MIN_PIECE = 0.08; // s; shorter leftovers are dropped

// ---------------------------------------------------------------- clip surgery

/** The selected clip that has a source (video/audio), or a helpful error. */
export function selectedSourceClip(kinds: Clip['kind'][] = ['video', 'audio']): Clip {
  const s = editor.get();
  const sel = s.project.clips.filter((c) => s.selection.includes(c.id));
  const c = sel.find((x) => kinds.includes(x.kind) && x.media);
  if (!c) throw new Error(`Select a ${kinds.join(' or ')} clip on the timeline first`);
  if (c.freeze) throw new Error('This clip is a freeze frame');
  if (remapped(c)) throw new Error('This clip has a time remap, and no sound of its own');
  return c;
}

/** Local (timeline seconds from clip start) time of a source time, clamped to the clip. */
function localOf(c: Clip, src: number) {
  return Math.max(0, Math.min(clipDur(c), localTimeOf(c, Math.max(c.in, Math.min(c.out, src)))));
}

/** The clip-local time of the whole timeline frame nearest to a clip-local time. */
const localFrame = (c: Clip, local: number, fps: number) => toFrame(c.start + local, fps) - c.start;

/** Split a clip at clip-local times, on whole frames. Returns the pieces, left to right (the first keeps the clip's id). */
export function splitAtLocal(c: Clip, locals: number[], fps: number): Clip[] {
  const cuts = [...new Set(locals.map((t) => localFrame(c, t, fps)))]
    .filter((t) => t > MIN_PIECE && t < clipDur(c) - MIN_PIECE)
    .sort((a, b) => a - b);
  const pieces: Clip[] = [];
  let rest = c;
  let offset = 0;
  for (const t of cuts) {
    const [left, right] = splitClip(rest, t - offset, uid('c'));
    pieces.push(left);
    rest = right;
    offset = t;
  }
  pieces.push(rest);
  return pieces;
}

/**
 * Remove source-time ranges from a clip and close the gaps: the remaining
 * pieces are packed together and later clips on the same track move left.
 * Cuts land on whole frames, so other clips can be placed right against them.
 * Returns the removed timeline duration.
 */
export function cutRanges(clipId: string, ranges: { t0: number; t1: number }[], key?: string): number {
  const c0 = editor.get().project.clips.find((x) => x.id === clipId);
  if (!c0) return 0;
  if (c0.reverse) throw new Error('Turn off Reverse on this clip first');
  const fps = fpsOf(editor.get().project);
  // Ranges -> merged clip-local intervals.
  const loc = ranges
    .map((r) => [localOf(c0, r.t0), localOf(c0, r.t1)] as [number, number])
    .filter(([a, b]) => b - a > 0.02)
    .map(([a, b]) => [localFrame(c0, a, fps), localFrame(c0, b, fps)] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of loc) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1] + 0.01) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  if (!merged.length) return 0;
  const dur = clipDur(c0);
  const pieces = splitAtLocal(c0, merged.flat(), fps);
  // Keep the pieces whose middle is outside every removed range.
  let at = 0;
  const kept: Clip[] = [];
  for (const piece of pieces) {
    const mid = piece.start - c0.start + clipDur(piece) / 2;
    const gone = merged.some(([a, b]) => mid > a && mid < b);
    if (!gone && clipDur(piece) >= MIN_PIECE) kept.push(piece);
  }
  const packed = kept.map((piece) => {
    const out = { ...piece, start: c0.start + at };
    at += clipDur(piece);
    return out;
  });
  if (packed.length && packed[0].id !== c0.id) packed[0] = { ...packed[0], id: c0.id };
  // The first kept piece leads in like the original clip did; the last one leads out.
  if (packed.length) {
    packed[0] = { ...packed[0], fadeIn: c0.fadeIn, transition: c0.transition, anim: { ...packed[0].anim, in: c0.anim.in } };
    const n = packed.length - 1;
    packed[n] = { ...packed[n], fadeOut: c0.fadeOut, anim: { ...packed[n].anim, out: c0.anim.out } };
  }
  const removed = dur - at;
  const oldEnd = clipEnd(c0);
  setProject((p) => ({
    ...p,
    clips: [
      ...p.clips.filter((x) => x.id !== c0.id).map((x) => (x.track === c0.track && x.start >= oldEnd - 1e-3 ? { ...x, start: Math.max(0, x.start - removed) } : x)),
      ...packed,
    ],
  }), key);
  select(packed.map((x) => x.id));
  return removed;
}

// ---------------------------------------------------------------- silences

export interface SilenceOptions { noise: number; min: number; pad: number }
export const DEFAULT_SILENCE: SilenceOptions = { noise: -35, min: 0.6, pad: 0.12 };

/** Find quiet stretches of the clip (source time), shrunk by `pad` so speech isn't clipped. */
export async function findSilences(c: Clip, o: SilenceOptions) {
  const { ranges } = await aiApi.silences(c.media!, c.in, c.out, o.noise, o.min);
  return ranges
    .map((r) => ({ t0: r.t0 <= c.in + 0.01 ? r.t0 : r.t0 + o.pad, t1: r.t1 >= c.out - 0.01 ? r.t1 : r.t1 - o.pad }))
    .filter((r) => r.t1 - r.t0 > 0.05);
}

export async function removeSilences(o: SilenceOptions = DEFAULT_SILENCE): Promise<string> {
  const c = selectedSourceClip();
  const ranges = await findSilences(c, o);
  if (!ranges.length) return 'No silences found. Try a higher threshold or a shorter minimum length.';
  const removed = cutRanges(c.id, ranges);
  return `Removed ${ranges.length} silent part${ranges.length === 1 ? '' : 's'} (${removed.toFixed(1)} s)`;
}

// ---------------------------------------------------------------- scenes

export async function splitScenes(threshold = 0.3): Promise<string> {
  const c = selectedSourceClip(['video']);
  if (c.reverse) throw new Error('Turn off Reverse on this clip first');
  const { cuts } = await aiApi.scenes(c.media!, c.in, c.out, threshold);
  const locals = cuts.filter((t) => t > c.in + 0.05 && t < c.out - 0.05).map((t) => localOf(c, t));
  if (!locals.length) return 'No scene changes found. Try a lower sensitivity value.';
  const pieces = splitAtLocal(c, locals, fpsOf(editor.get().project));
  setProject((p) => ({ ...p, clips: [...p.clips.filter((x) => x.id !== c.id), ...pieces] }));
  select(pieces.map((x) => x.id));
  return `Split into ${pieces.length} scenes`;
}

// ---------------------------------------------------------------- filler words (cut from the clip)

export async function cutFillerWords(soft: boolean, language: string, onProgress?: (p: number, label: string) => void): Promise<string> {
  const c = selectedSourceClip();
  if (c.reverse) throw new Error('Turn off Reverse on this clip first');
  const job = await transcribe({ media: c.media!, in: c.in, out: c.out, language }, (j) => {
    onProgress?.(j.progress, j.state === 'download' ? 'Downloading the speech model (first time only)…' : 'Listening…');
  });
  const words = job.segments.flatMap((s) => s.words);
  const ranges = words
    .map((w, i) => (isFiller(words, i, soft) ? { t0: w.t0 - 0.03, t1: Math.min(w.t1 + 0.06, words[i + 1]?.t0 ?? Infinity) } : null))
    .filter((r): r is { t0: number; t1: number } => !!r && r.t1 > r.t0);
  if (!ranges.length) return 'No filler words found';
  cutRanges(c.id, ranges);
  return `Cut ${ranges.length} filler word${ranges.length === 1 ? '' : 's'}`;
}

// ---------------------------------------------------------------- beats

function fft(re: Float32Array, im: Float32Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/** Onset strength envelope: positive spectral flux of the log spectrum, local mean removed. */
export function onsetEnvelope(x: Float32Array, rate: number, hop = 128, size = 512): { env: Float32Array; fps: number; offset: number } {
  const frames = Math.max(0, Math.floor((x.length - size) / hop) + 1);
  const env = new Float32Array(frames);
  const win = new Float32Array(size).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const bins = size / 2;
  const maxBin = Math.min(bins, Math.round((8000 / rate) * size)); // ignore the top end
  let prev = new Float32Array(bins);
  const re = new Float32Array(size), im = new Float32Array(size);
  for (let f = 0; f < frames; f++) {
    const o = f * hop;
    for (let i = 0; i < size; i++) { re[i] = x[o + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const mag = new Float32Array(bins);
    let flux = 0;
    for (let k = 1; k < maxBin; k++) {
      mag[k] = Math.log1p(1000 * Math.hypot(re[k], im[k]));
      const d = mag[k] - prev[k];
      if (d > 0) flux += d;
    }
    env[f] = flux;
    prev = mag;
  }
  // Remove the slowly varying part (~0.5 s mean) and keep the peaks.
  const fps = rate / hop;
  const w = Math.max(1, Math.round(fps * 0.25));
  const out = new Float32Array(frames);
  let sum = 0;
  const pre = new Float64Array(frames + 1);
  for (let i = 0; i < frames; i++) { sum += env[i]; pre[i + 1] = sum; }
  let max = 0;
  for (let i = 0; i < frames; i++) {
    const a = Math.max(0, i - w), b = Math.min(frames, i + w + 1);
    out[i] = Math.max(0, env[i] - (pre[b] - pre[a]) / (b - a));
    max = Math.max(max, out[i]);
  }
  if (max > 0) for (let i = 0; i < frames; i++) out[i] /= max;
  // Frame f covers samples [f*hop, f*hop+size): report its center.
  return { env: out, fps, offset: size / 2 / rate };
}

/** Tempo (beats per minute) from the autocorrelation of the onset envelope, preferring ~120 BPM. */
export function estimateTempo(env: Float32Array, fps: number): number {
  const minLag = Math.max(2, Math.round((60 / 200) * fps)), maxLag = Math.round((60 / 55) * fps);
  const ac = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = lag; i < env.length; i++) s += env[i] * env[i - lag];
    ac[lag] = s / (env.length - lag || 1);
  }
  let best = 0, bestLag = Math.round((60 / 120) * fps);
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * fps) / lag;
    const weight = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    if (ac[lag] * weight > best) { best = ac[lag] * weight; bestLag = lag; }
  }
  // Refine the lag with a parabola through the peak and its neighbours.
  const a = ac[bestLag - 1], b = ac[bestLag], c = ac[bestLag + 1];
  const denom = a - 2 * b + c;
  const shift = denom < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0;
  return (60 * fps) / (bestLag + shift);
}

/** Beat frames by dynamic programming (Ellis 2007): strong onsets about one period apart. */
export function trackBeats(env: Float32Array, fps: number, bpm: number, tightness = 100): number[] {
  const period = (60 * fps) / bpm;
  const n = env.length;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    let best = 0, from = -1;
    const lo = Math.max(0, Math.round(i - 2 * period)), hi = Math.min(i - 1, Math.round(i - period / 2));
    for (let j = lo; j <= hi; j++) {
      const v = score[j] - tightness * Math.pow(Math.log((i - j) / period), 2);
      if (from < 0 || v > best) { best = v; from = j; }
    }
    score[i] = env[i] + (from >= 0 ? Math.max(0, best) : 0);
    back[i] = from >= 0 && best > 0 ? from : -1;
  }
  // Start from the best score within the last period.
  let end = n - 1;
  for (let i = Math.max(0, Math.floor(n - period)); i < n; i++) if (score[i] > score[end]) end = i;
  const beats: number[] = [];
  for (let i = end; i >= 0; i = back[i]) { beats.push(i); if (back[i] < 0) break; }
  return beats.reverse();
}

export interface BeatOptions { every: 1 | 2 | 4; color: string }
export const BEAT_NOTE = 'Beat';

/** Detect beats in the selected clip's sound and put markers on them. */
export async function markBeats(o: BeatOptions = { every: 1, color: '#ffd60a' }): Promise<string> {
  const c = selectedSourceClip();
  if (c.kind === 'video' && !editor.get().media.find((m) => m.name === c.media)?.hasAudio) throw new Error('This clip has no sound');
  const rate = 11025;
  const pcm = await aiApi.pcm(c.media!, c.in, c.out, rate);
  if (pcm.length < rate) throw new Error('The clip is too short to find a beat');
  const { env, fps, offset } = onsetEnvelope(pcm, rate);
  const bpm = estimateTempo(env, fps);
  const frames = trackBeats(env, fps, bpm);
  const beats = frames.filter((_, i) => i % o.every === 0).map((f) => c.in + offset + f / fps);
  const times = beats.filter((t) => t >= c.in && t <= c.out).map((t) => c.start + localOf(c, t));
  const start = c.start, end = clipEnd(c);
  setProject((p) => {
    const keep = p.markers.filter((m) => !(m.note === BEAT_NOTE && m.t >= start - 1e-3 && m.t <= end + 1e-3));
    const added: Marker[] = times.map((t) => ({ id: uid('m'), t: +t.toFixed(3), color: o.color, note: BEAT_NOTE }));
    return { ...p, markers: [...keep, ...added].sort((a, b) => a.t - b.t) };
  });
  return `${Math.round(bpm)} BPM · ${times.length} marker${times.length === 1 ? '' : 's'} added`;
}

export function clearBeatMarkers() {
  setProject((p: Project) => ({ ...p, markers: p.markers.filter((m) => m.note !== BEAT_NOTE) }));
}

/** Toggle person cut-out (AI background removal) on the selected video/image clips. */
export function toggleRemoveBg(): string {
  const s = editor.get();
  const clips = s.project.clips.filter((c) => s.selection.includes(c.id) && (c.kind === 'video' || c.kind === 'image'));
  if (!clips.length) throw new Error('Select a video or image clip on the timeline first');
  const on = !clips.every((c) => c.removeBg);
  const ids = new Set(clips.map((c) => c.id));
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (ids.has(c.id) ? { ...c, removeBg: on } : c)) }));
  return on ? 'Background removed' : 'Background restored';
}

