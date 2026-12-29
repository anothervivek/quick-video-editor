// Text-based editing. The edit's spoken words come from the on-device Whisper
// transcripts (server/captions.js, one per media file, cached on disk and in
// memory), mapped through each clip's in/out, speed and position, so the
// transcript always follows the timeline. Deleting words takes their time out
// of the whole edit (ripple.ts); words cut out between two pieces of the same
// recording show up struck through and can be put back.
//
// Every operation is a plain exported function so it can be driven from the
// panel, keyboard shortcuts or the MCP server.

import { editor, labelNext, setProject, toast } from '../editor';
import { seek } from '../actions';
import { localTimeOf } from '../anim';
import { createStore } from '../store';
import { Clip, Project, SpeakerTag, TranscriptMeta, clipDur, clipEnd, fpsOf, soundless } from '../project';
import { Word, transcribe } from '../ai/api';
import { isFiller, toPhrases } from '../ai/captions';
import { mainTrack } from '../timeline-actions';
import { roleOf } from '../audio/fx';
import { mergeRanges, removeTimeRanges, restoreSource, timebase, rate } from './ripple';

function pruneSelection() {
  editor.set((s) => ({ selection: s.selection.filter((id) => s.project.clips.some((c) => c.id === id)) }));
}

/** Handle kept around a cut so it doesn't clip a syllable (s). */
export const HANDLE = 0.06;

// ---------------------------------------------------------------- per-media transcripts

export interface MediaTranscript { media: string; language: string; words: Word[]; filler: boolean[] }
export interface TranscriptJob { media: string; progress: number; label: string }

export interface TranscriptState {
  byMedia: Record<string, MediaTranscript>;
  job: TranscriptJob | null;
  error: string | null;
  /** Track the transcript follows (null = pick automatically). */
  track: string | null;
  language: string;
}

const LANG_KEY = 'qve.transcript.language';
const savedLanguage = () => { try { return localStorage.getItem(LANG_KEY) || 'auto'; } catch { return 'auto'; } };
export const transcriptStore = createStore<TranscriptState>({ byMedia: {}, job: null, error: null, track: null, language: savedLanguage() });
transcriptStore.subscribe(() => { try { localStorage.setItem(LANG_KEY, transcriptStore.get().language); } catch { /* private mode */ } });

const pending = new Map<string, Promise<MediaTranscript>>();

/** Transcribe a whole media file once (server cache by file; memory cache here). */
export function loadMediaTranscript(media: string, language = transcriptStore.get().language, onProgress?: (p: number, label: string) => void, signal?: { canceled: boolean }): Promise<MediaTranscript> {
  const have = transcriptStore.get().byMedia[media];
  if (have) return Promise.resolve(have);
  const key = media + '|' + language;
  const running = pending.get(key);
  if (running) return running;
  const job = (async () => {
    const res = await transcribe({ media, in: 0, out: 0, language }, (j) => {
      const label = j.state === 'download'
        ? `Downloading the speech model (first time only)…${j.download ? ` ${Math.round(j.download.loaded / 1e6)} of ${Math.round(j.download.total / 1e6)} MB` : ''}`
        : j.state === 'queued' ? 'Waiting…' : `Listening to ${media}…`;
      onProgress?.(j.progress, label);
      transcriptStore.set({ job: { media, progress: j.progress, label } });
    }, signal);
    return storeTranscript(media, res.language ?? language, res.segments);
  })().finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

function storeTranscript(media: string, language: string, segments: { words: Word[] }[]): MediaTranscript {
  const words = segments.flatMap((s) => s.words).filter((w) => w.text.trim()).sort((a, b) => a.t0 - b.t0);
  const tr: MediaTranscript = { media, language, words, filler: words.map((_, i) => isFiller(words, i, true)) };
  transcriptStore.set((s) => ({ byMedia: { ...s.byMedia, [media]: tr } }));
  return tr;
}

/** Load the transcripts that are already on disk (instant; never starts recognition). Returns how many were found. */
export async function loadCachedTranscripts(media = transcriptMedia(), language = transcriptStore.get().language): Promise<number> {
  let found = 0;
  for (const m of media) {
    if (transcriptStore.get().byMedia[m]) { found++; continue; }
    // The language picked now, or 'detect automatically' (the default).
    for (const lang of [...new Set([language, 'auto'])]) {
      try {
        const res = await fetch('/api/captions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ media: m, in: 0, out: 0, language: lang, cachedOnly: true }) });
        const j = await res.json();
        if (res.ok && j.state === 'done') { storeTranscript(m, j.language ?? lang, j.segments ?? []); found++; break; }
      } catch { /* offline: nothing cached */ }
    }
  }
  return found;
}

/** Forget cached transcripts (all, or one file) so they are made again. */
export function forgetTranscripts(media?: string) {
  transcriptStore.set((s) => {
    if (!media) return { byMedia: {} };
    const byMedia = { ...s.byMedia };
    delete byMedia[media];
    return { byMedia };
  });
}

// ---------------------------------------------------------------- which clips speak

function hasAudio(c: Clip): boolean {
  if (c.kind === 'audio') return true;
  return c.kind === 'video' && !!editor.get().media.find((m) => m.name === c.media)?.hasAudio;
}

/** A clip whose words belong in the transcript: video with sound or audio, audible, not reversed / frozen / disabled. */
export function speaks(p: Project, c: Clip): boolean {
  if (!c.media || soundless(c) || c.reverse || c.disabled || c.audio?.mute || c.volume <= 0) return false;
  const t = p.tracks.find((x) => x.id === c.track);
  if (!t || t.muted) return false;
  return hasAudio(c);
}

/** Tracks with speech, in timeline order. */
export function speechTracks(p: Project = editor.get().project): string[] {
  return p.tracks.filter((t) => p.clips.some((c) => c.track === t.id && speaks(p, c))).map((t) => t.id);
}

/** The track the transcript follows: the chosen one, a multicam's sound, the main track, or the first track with speech. */
export function transcriptTrack(p: Project = editor.get().project): string | null {
  const tracks = speechTracks(p);
  const chosen = transcriptStore.get().track;
  if (chosen && tracks.includes(chosen)) return chosen;
  const mc = p.clips.find((c) => c.mc && c.kind === 'audio' && speaks(p, c));
  if (mc) return mc.track;
  const main = mainTrack(p);
  if (main && tracks.includes(main.id)) return main.id;
  return tracks[0] ?? null;
}

/** Media files the transcript needs (on the transcript track). */
export function transcriptMedia(p: Project = editor.get().project, track = transcriptTrack(p)): string[] {
  return [...new Set(p.clips.filter((c) => c.track === track && speaks(p, c)).map((c) => c.media!))];
}

/** Transcribe everything the transcript needs (cached files are instant). */
export async function transcribeEdit(language?: string, signal?: { canceled: boolean }): Promise<number> {
  if (language) transcriptStore.set({ language });
  const media = transcriptMedia();
  if (!media.length) throw new Error('Add a video with sound or an audio clip first');
  transcriptStore.set({ error: null });
  try {
    for (const m of media) await loadMediaTranscript(m, language ?? transcriptStore.get().language, undefined, signal);
  } catch (err) {
    const msg = (err as Error).message;
    if (msg !== 'Canceled') transcriptStore.set({ error: msg });
    throw err;
  } finally {
    transcriptStore.set({ job: null });
  }
  return media.length;
}

// ---------------------------------------------------------------- the edit's transcript

/** Where removed words were cut: between clips `a` and `b` at timeline `at`, clock range [g0, g1). */
export interface Gap { id: string; at: number; a: string | null; b: string | null; g0: number; g1: number }

export interface TWord {
  /** Position in the transcript. */
  i: number;
  text: string;
  /** Timeline time (removed words: both at the cut). */
  t0: number;
  t1: number;
  /** Source time in `media`. */
  s0: number;
  s1: number;
  media: string;
  /** Index of the word in its media transcript. */
  w: number;
  clip: string | null;
  removed: boolean;
  filler: boolean;
  speaker: number | null;
  gap: Gap | null;
}

export interface Transcript { track: string | null; words: TWord[]; missing: string[] }

function speakerAt(tags: SpeakerTag[], media: string, s: number): number | null {
  for (let i = tags.length - 1; i >= 0; i--) { const t = tags[i]; if (t.media === media && s >= t.t0 && s < t.t1) return t.speaker; }
  return null;
}

/** The edit's words in timeline order, cut words included (struck through). */
export function buildTranscript(p: Project = editor.get().project, byMedia = transcriptStore.get().byMedia, track = transcriptTrack(p)): Transcript {
  const words: TWord[] = [];
  const missing: string[] = [];
  if (!track) return { track, words, missing };
  const clips = p.clips.filter((c) => c.track === track && speaks(p, c)).sort((a, b) => a.start - b.start);
  const tags = p.transcript?.speakers ?? [];
  const shownRemoved = new Set<string>();
  const covered = (media: string, s: number) => clips.some((c) => c.media === media && s >= c.in && s <= c.out);
  const push = (w: Omit<TWord, 'i' | 'speaker'>) => words.push({ ...w, i: words.length, speaker: speakerAt(tags, w.media, (w.s0 + w.s1) / 2) });

  const pushRemoved = (tr: MediaTranscript, c: Clip, gap: Gap, zero: number) => {
    tr.words.forEach((w, k) => {
      const g = (w.t0 + w.t1) / 2 + zero;
      if (g < gap.g0 || g >= gap.g1) return;
      const key = tr.media + ':' + k;
      if (shownRemoved.has(key) || covered(tr.media, (w.t0 + w.t1) / 2)) return;
      shownRemoved.add(key);
      push({ text: w.text, t0: gap.at, t1: gap.at, s0: w.t0, s1: w.t1, media: tr.media, w: k, clip: null, removed: true, filler: tr.filler[k], gap });
    });
  };

  clips.forEach((c, k) => {
    const tr = byMedia[c.media!];
    if (!tr) { if (!missing.includes(c.media!)) missing.push(c.media!); return; }
    const tb = timebase(p, c);
    const zero = tb?.zero ?? 0;
    const prev = clips[k - 1];
    const prevTb = prev && timebase(p, prev);
    const contiguous = !!prev && !!prevTb && !!tb && prevTb.key === tb.key && Math.abs(clipEnd(prev) - c.start) < 2e-3;
    const here = c.in + zero;
    if (contiguous) {
      const there = prev.out + prevTb!.zero;
      if (here > there + 0.02) pushRemoved(tr, c, { id: `g:${prev.id}:${c.id}`, at: c.start, a: prev.id, b: c.id, g0: there, g1: here }, zero);
    } else if (tb && c.in > 0.02) {
      // Head of the recording that isn't used here.
      pushRemoved(tr, c, { id: `h:${c.id}`, at: c.start, a: null, b: c.id, g0: zero, g1: here }, zero);
    }
    const dur = clipDur(c);
    tr.words.forEach((w, wi) => {
      const mid = (w.t0 + w.t1) / 2;
      if (mid < c.in || mid > c.out) return;
      const a = Math.max(0, Math.min(dur, localTimeOf(c, Math.max(c.in, w.t0))));
      const b = Math.max(a, Math.min(dur, localTimeOf(c, Math.min(c.out, w.t1))));
      push({ text: w.text, t0: c.start + a, t1: c.start + b, s0: w.t0, s1: w.t1, media: c.media!, w: wi, clip: c.id, removed: false, filler: tr.filler[wi], gap: null });
    });
    const next = clips[k + 1];
    const nextTb = next && timebase(p, next);
    const nextContiguous = !!next && !!nextTb && !!tb && nextTb.key === tb.key && Math.abs(clipEnd(c) - next.start) < 2e-3;
    if (!nextContiguous && tb) {
      const mediaDur = editor.get().media.find((m) => m.name === c.media)?.duration ?? Infinity;
      if (c.out < mediaDur - 0.02) pushRemoved(tr, c, { id: `t:${c.id}`, at: clipEnd(c), a: c.id, b: null, g0: c.out + zero, g1: (Number.isFinite(mediaDur) ? mediaDur : 1e9) + zero }, zero);
    }
  });
  return { track, words, missing };
}

let memo: { p: Project; by: Record<string, MediaTranscript>; track: string | null; media: unknown; meta: TranscriptMeta | undefined; t: Transcript } | null = null;
/** The current edit's transcript (memoized on the project and the loaded transcripts). */
export function currentTranscript(): Transcript {
  const p = editor.get().project;
  const by = transcriptStore.get().byMedia;
  const track = transcriptTrack(p);
  const media = editor.get().media;
  if (memo && memo.p === p && memo.by === by && memo.track === track && memo.media === media) return memo.t;
  const t = buildTranscript(p, by, track);
  memo = { p, by, track, media, meta: p.transcript, t };
  return t;
}

/** Plain text of the kept words. */
export function transcriptText(t = currentTranscript()): string {
  return paragraphs(t.words.filter((w) => !w.removed)).map((para) => para.map((w) => w.text).join(' ')).join('\n\n');
}

/** Index of the kept word being spoken at timeline time `time` (or -1). */
export function wordAt(words: TWord[], time: number): number {
  let lo = 0, hi = words.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].t0 <= time) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  // Step back over removed words (they sit at their cut) to the kept word before.
  while (best >= 0 && words[best].removed) best--;
  if (best < 0) return -1;
  const w = words[best];
  return time < w.t1 + 0.25 ? best : -1;
}

// ---------------------------------------------------------------- paragraphs

/** Group words into paragraphs: at a new speaker, a long pause, or a sentence end after a while. */
export function paragraphs(words: TWord[]): TWord[][] {
  const out: TWord[][] = [];
  let cur: TWord[] = [];
  let lastKept: TWord | null = null;
  for (const w of words) {
    const prev = cur[cur.length - 1];
    let brk = false;
    if (prev) {
      if (w.speaker !== prev.speaker && w.speaker !== null) brk = true;
      else if (!w.removed && lastKept && w.t0 - lastKept.t1 > 1.6) brk = true;
      else if (/[.!?]["')\]]?$/.test(prev.text) && cur.length >= 45) brk = true;
    }
    if (brk) { out.push(cur); cur = []; }
    cur.push(w);
    if (!w.removed) lastKept = w;
  }
  if (cur.length) out.push(cur);
  return out;
}

// ---------------------------------------------------------------- deleting words

/** Timeline ranges that delete the given kept words (with handles), merged. */
export function cutRangesFor(t: Transcript, indices: number[]): { t0: number; t1: number }[] {
  const pick = new Set(indices);
  const kept = t.words.filter((w) => !w.removed);
  const p = editor.get().project;
  const clipOf = (w: TWord) => p.clips.find((c) => c.id === w.clip);
  const ranges: { t0: number; t1: number }[] = [];
  let k = 0;
  while (k < kept.length) {
    if (!pick.has(kept[k].i)) { k++; continue; }
    let e = k;
    while (e + 1 < kept.length && pick.has(kept[e + 1].i)) e++;
    const first = kept[k], last = kept[e];
    const prev = kept[k - 1], next = kept[e + 1];
    const fc = clipOf(first), lc = clipOf(last);
    const lo = prev ? prev.t1 : fc ? fc.start : 0;
    const t0 = first.t0 - Math.min(HANDLE, Math.max(0, first.t0 - lo) / 2);
    let t1: number;
    if (next) t1 = next.t0 - Math.min(HANDLE, Math.max(0, next.t0 - last.t1) / 2);
    else t1 = Math.min(lc ? clipEnd(lc) : last.t1 + HANDLE, last.t1 + HANDLE);
    if (t1 > t0 + 0.01) ranges.push({ t0, t1 });
    k = e + 1;
  }
  return mergeRanges(ranges);
}

/** Cut the given kept words out of the edit (ripple, every track). Returns the seconds removed. */
export function deleteWords(indices: number[], label?: string): number {
  const t = currentTranscript();
  const ranges = cutRangesFor(t, indices);
  if (!ranges.length) return 0;
  const n = t.words.filter((w) => indices.includes(w.i) && !w.removed).length;
  let removed = 0;
  labelNext(label ?? `Cut ${n} word${n === 1 ? '' : 's'} from the transcript`);
  setProject((p) => {
    const r = removeTimeRanges(p, ranges);
    removed = r.removed;
    return r.project;
  });
  pruneSelection();
  const time = editor.get().time;
  const shift = ranges.filter((r) => r.t1 <= time).reduce((a, r) => a + r.t1 - r.t0, 0);
  if (shift) seek(Math.max(0, time - shift));
  return removed;
}

/** Put cut words back (whole gaps when every word of a gap is picked; otherwise just those words, with handles). Returns how many words came back. */
export function restoreWords(indices: number[]): number {
  const t = currentTranscript();
  const pick = new Set(indices);
  const byGap = new Map<string, { gap: Gap; words: TWord[]; all: TWord[] }>();
  for (const w of t.words) {
    if (!w.removed || !w.gap) continue;
    const e = byGap.get(w.gap.id) ?? { gap: w.gap, words: [], all: [] };
    e.all.push(w);
    if (pick.has(w.i)) e.words.push(w);
    byGap.set(w.gap.id, e);
  }
  const p0 = editor.get().project;
  const zeroOf = (g: Gap) => {
    const c = p0.clips.find((x) => x.id === (g.a ?? g.b));
    return c ? timebase(p0, c)?.zero ?? 0 : 0;
  };
  const jobs: { gap: Gap; g0: number; g1: number }[] = [];
  let count = 0;
  for (const { gap, words, all } of byGap.values()) {
    if (!words.length) continue;
    count += words.length;
    const z = zeroOf(gap);
    const firstIdx = all.indexOf(words[0]), lastIdx = all.indexOf(words[words.length - 1]);
    const before = all[firstIdx - 1], after = all[lastIdx + 1];
    // Head gaps reach back to the recording start, tail gaps to its end: only bring back what's asked for.
    let g0 = firstIdx === 0 && gap.a ? gap.g0 : Math.max(gap.g0, words[0].s0 + z - HANDLE, before ? before.s1 + z : -Infinity);
    let g1 = lastIdx === all.length - 1 && gap.b ? gap.g1 : Math.min(gap.g1, words[words.length - 1].s1 + z + HANDLE, after ? after.s0 + z : Infinity);
    if (!before && gap.a === null) g0 = Math.max(gap.g0, words[0].s0 + z - HANDLE);
    if (!after && gap.b === null) g1 = Math.min(gap.g1, words[words.length - 1].s1 + z + HANDLE * 3);
    // Snap to the gap edges when close, so pieces join up again.
    if (g0 - gap.g0 < 0.25) g0 = gap.g0;
    if (gap.g1 - g1 < 0.25) g1 = gap.g1;
    // Part of a gap comes back as whole frames, and so does what is still missing, so every clip stays on its frame.
    const lead = p0.clips.find((c) => c.id === (gap.a ?? gap.b));
    if (lead && (g0 > gap.g0 || g1 < gap.g1)) {
      const frame = rate(lead) / fpsOf(p0), up = (d: number) => Math.ceil(d / frame - 1e-3) * frame;
      if (g1 === gap.g1) g0 = Math.max(gap.g0, g1 - up(g1 - g0));
      else {
        g0 = gap.g0 + Math.floor((g0 - gap.g0) / frame + 1e-3) * frame;
        g1 = Math.min(gap.g1, g0 + up(g1 - g0));
      }
    }
    if (g1 > g0 + 0.01) jobs.push({ gap, g0, g1 });
  }
  if (!jobs.length) return 0;
  jobs.sort((a, b) => b.gap.at - a.gap.at);
  labelNext(`Restore ${count} word${count === 1 ? '' : 's'}`);
  setProject((p) => jobs.reduce((acc, j) => restoreSource(acc, j.gap.at, j.gap.a, j.gap.b, j.g0, j.g1), p));
  pruneSelection();
  return count;
}

/** Delete the words if any picked word is kept; restore them if all are cut. */
export function toggleWords(indices: number[]): { deleted: number; restored: number } {
  const t = currentTranscript();
  const ws = t.words.filter((w) => indices.includes(w.i));
  if (ws.some((w) => !w.removed)) return { deleted: deleteWords(ws.filter((w) => !w.removed).map((w) => w.i)), restored: 0 };
  return { deleted: 0, restored: restoreWords(indices) };
}

// ---------------------------------------------------------------- fillers and pauses

export function fillerWords(t = currentTranscript()): TWord[] {
  return t.words.filter((w) => !w.removed && w.filler);
}

/** Cut every filler word ("um", "uh", "like," "you know"). Returns how many. */
export function removeAllFillers(): number {
  const f = fillerWords();
  if (!f.length) return 0;
  deleteWords(f.map((w) => w.i), `Remove ${f.length} filler word${f.length === 1 ? '' : 's'}`);
  return f.length;
}

export interface Pause { after: number; t0: number; t1: number }

/** Pauses between kept words longer than `min` seconds (timeline). */
export function longPauses(min: number, t = currentTranscript()): Pause[] {
  const kept = t.words.filter((w) => !w.removed);
  const out: Pause[] = [];
  for (let k = 1; k < kept.length; k++) {
    const a = kept[k - 1], b = kept[k];
    if (b.t0 - a.t1 > min) out.push({ after: a.i, t0: a.t1, t1: b.t0 });
  }
  return out;
}

/** Shorten every pause longer than `max` seconds to `max`. Returns [count, seconds removed]. */
export function shortenPauses(max: number): { count: number; removed: number } {
  const pauses = longPauses(max + 0.05);
  if (!pauses.length) return { count: 0, removed: 0 };
  const ranges = pauses.map((g) => ({ t0: g.t0 + max / 2, t1: g.t1 - max / 2 })).filter((r) => r.t1 - r.t0 > 0.02);
  let removed = 0;
  labelNext(`Shorten ${ranges.length} pause${ranges.length === 1 ? '' : 's'} to ${max} s`);
  // Short pauses come out of the speech, not the song: music beds play on and
  // captions/titles across a pause stay one piece (they just end a bit sooner).
  const spoken = new Set(Object.keys(transcriptStore.get().byMedia));
  setProject((p) => {
    const talk = transcriptTrack(p);
    const r = removeTimeRanges(p, ranges, (c) => c.kind === 'text' || c.kind === 'audio' && c.track !== talk && !spoken.has(c.media ?? '') && roleOf(c) === 'music');
    removed = r.removed;
    return r.project;
  });
  pruneSelection();
  return { count: ranges.length, removed };
}

/** How tight "Tighten speech" makes the gaps between words (seconds kept). */
export const TIGHTEN_LEVELS = [
  { value: 0.3, label: 'Natural' },
  { value: 0.15, label: 'Tight' },
  { value: 0.05, label: 'Jump cut' },
] as const;

/**
 * Trim the silent gaps between words across the edit's talking track:
 * transcribes what isn't yet (cached files are instant), then shortens every
 * gap longer than `gap` seconds to `gap`. One undo step.
 */
export async function tightenSpeech(gap = 0.15, onProgress?: (p: number, label: string) => void): Promise<string> {
  const off = onProgress ? transcriptStore.subscribe(() => { const j = transcriptStore.get().job; if (j) onProgress(j.progress, j.label); }) : null;
  try { await transcribeEdit(); } finally { off?.(); }
  const r = shortenPauses(gap);
  return r.count ? `Tightened ${r.count} gap${r.count === 1 ? '' : 's'} between words, ${r.removed.toFixed(1)} s shorter` : 'The speech is already tight';
}

// ---------------------------------------------------------------- search

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

/** Matches of a word or phrase: index ranges [first, last] of words (kept and cut). */
export function searchTranscript(query: string, t = currentTranscript()): [number, number][] {
  const q = query.split(/\s+/).map(norm).filter(Boolean);
  if (!q.length) return [];
  const ws = t.words.map((w) => norm(w.text));
  const out: [number, number][] = [];
  for (let i = 0; i + q.length <= ws.length; i++) {
    let ok = true;
    for (let j = 0; j < q.length && ok; j++) {
      const last = j === q.length - 1;
      ok = last ? ws[i + j].startsWith(q[j]) : ws[i + j] === q[j];
    }
    if (ok) out.push([i, i + q.length - 1]);
  }
  return out;
}

/** Move the playhead to a word. */
export function seekToWord(i: number) {
  const w = currentTranscript().words[i];
  if (w) seek(Math.max(0, w.t0 + 0.001));
}

// ---------------------------------------------------------------- speakers

export const speakerName = (n: number, meta: TranscriptMeta | undefined = editor.get().project.transcript) => meta?.names[n] || `Speaker ${n + 1}`;

/** Tag words (by transcript index) as spoken by `speaker` (null clears). */
export function setSpeaker(indices: number[], speaker: number | null) {
  const t = currentTranscript();
  const ws = t.words.filter((w) => indices.includes(w.i));
  if (!ws.length) return;
  labelNext(speaker === null ? 'Clear speaker' : `Tag ${speakerName(speaker)}`);
  setProject((p) => {
    const meta: TranscriptMeta = p.transcript ?? { speakers: [], names: [] };
    let tags = meta.speakers;
    // Source spans of the words, per media, merged.
    const byMedia = new Map<string, { t0: number; t1: number }[]>();
    for (const w of ws) byMedia.set(w.media, [...(byMedia.get(w.media) ?? []), { t0: w.s0 - 0.01, t1: w.s1 + 0.01 }]);
    for (const [media, spans] of byMedia) {
      for (const r of mergeRanges(spans, 1.5)) {
        // Carve the span out of existing tags, then add the new one.
        tags = tags.flatMap((tag) => {
          if (tag.media !== media || tag.t1 <= r.t0 || tag.t0 >= r.t1) return [tag];
          const parts: SpeakerTag[] = [];
          if (tag.t0 < r.t0) parts.push({ ...tag, t1: r.t0 });
          if (tag.t1 > r.t1) parts.push({ ...tag, t0: r.t1 });
          return parts;
        });
        if (speaker !== null) tags.push({ media, t0: r.t0, t1: r.t1, speaker });
      }
    }
    const names = [...meta.names];
    if (speaker !== null) while (names.length <= speaker) names.push(`Speaker ${names.length + 1}`);
    return { ...p, transcript: { speakers: tags, names } };
  });
}

export function renameSpeaker(n: number, name: string) {
  setProject((p) => {
    const meta: TranscriptMeta = p.transcript ?? { speakers: [], names: [] };
    const names = [...meta.names];
    while (names.length <= n) names.push(`Speaker ${names.length + 1}`);
    names[n] = name.trim() || `Speaker ${n + 1}`;
    return { ...p, transcript: { ...meta, names } };
  }, `speaker-name:${n}`);
}

// ---------------------------------------------------------------- export

export type TranscriptFormat = 'txt' | 'srt' | 'vtt' | 'md';
export const TRANSCRIPT_FORMATS: { value: TranscriptFormat; label: string; hint: string }[] = [
  { value: 'txt', label: 'Text', hint: '.txt, paragraphs' },
  { value: 'md', label: 'Markdown', hint: '.md, timestamps and speakers' },
  { value: 'srt', label: 'SRT', hint: '.srt subtitles' },
  { value: 'vtt', label: 'WebVTT', hint: '.vtt subtitles' },
];

const clock = (t: number, sep: ',' | '.') => {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${sep}${String(ms % 1000).padStart(3, '0')}`;
};
export const shortClock = (t: number) => {
  const s = Math.max(0, Math.floor(t));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + ':' + String(s % 60).padStart(2, '0');
};

/** The transcript of the edit (kept words, timeline times) as text in a format. */
export function exportTranscript(format: TranscriptFormat, t = currentTranscript()): string {
  const kept = t.words.filter((w) => !w.removed);
  const meta = editor.get().project.transcript;
  const anySpeaker = kept.some((w) => w.speaker !== null);
  if (format === 'srt' || format === 'vtt') {
    const timed = kept.map((w, k) => ({ t0: w.t0, t1: w.t1, text: w.text, end: !!kept[k + 1] && kept[k + 1].speaker !== w.speaker }));
    const lines = toPhrases(timed, 8);
    const cues = lines.map((l, k) => {
      const sep = format === 'srt' ? ',' : '.';
      return `${format === 'srt' ? `${k + 1}\n` : ''}${clock(l.t0, sep)} --> ${clock(l.t1, sep)}\n${l.words.map((w) => w.text).join(' ')}\n`;
    });
    return (format === 'vtt' ? 'WEBVTT\n\n' : '') + cues.join('\n');
  }
  const paras = paragraphs(kept);
  if (format === 'md') {
    const title = editor.get().project.name || 'Transcript';
    return `# ${title}\n\n` + paras.map((para) => {
      const who = para[0].speaker !== null ? `**${speakerName(para[0].speaker, meta)}** ` : '';
      return `${who}\`${shortClock(para[0].t0)}\`\n\n${para.map((w) => w.text).join(' ')}`;
    }).join('\n\n') + '\n';
  }
  return paras.map((para) => {
    const who = anySpeaker && para[0].speaker !== null ? `${speakerName(para[0].speaker, meta)}: ` : '';
    return who + para.map((w) => w.text).join(' ');
  }).join('\n\n') + '\n';
}

/** Save the transcript as a file (browser download). */
export function downloadTranscript(format: TranscriptFormat, name = editor.get().project.name || 'transcript') {
  const t = currentTranscript();
  if (!t.words.some((w) => !w.removed)) { toast('There is no transcript to export yet'); return; }
  const text = exportTranscript(format, t);
  const type = format === 'md' ? 'text/markdown' : format === 'vtt' ? 'text/vtt' : format === 'srt' ? 'application/x-subrip' : 'text/plain';
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
