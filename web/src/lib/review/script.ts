// Script to rough cut: paste a script (or keep a brief with the project), and
// each line is found in the footage by its words (on-device transcripts,
// fuzzy local alignment), then laid out in script order on the timeline. Lines
// that weren't said are reported. Works for interviews, talking heads,
// podcasts and voiceover takes.

import { editor, labelNext, rootProject, setProject } from '../editor';
import { adoptCanvas } from '../actions';
import { MediaItem } from '../api';
import { Clip, Project, newClip, newTrack, insertTrack, clipEnd } from '../project';
import { mainTrack } from '../timeline-actions';
import { loadCachedTranscripts, loadMediaTranscript, transcriptStore } from '../transcript/transcript';

export interface ScriptLine { i: number; text: string; tokens: string[] }
export interface LineMatch {
  line: ScriptLine;
  media: string | null;
  /** Source range in `media`. */
  s0: number;
  s1: number;
  /** 0..1: how much of the line was found, in order. */
  score: number;
  /** What was actually said there. */
  said: string;
  /** How many good takes of the line exist. */
  takes: number;
}

const norm = (w: string) => w.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}']/gu, '').replace(/'/g, '');

/** Split a script into lines worth finding: paragraphs, then sentences. Skips headings, [directions] and (notes). */
export function scriptLines(text: string): ScriptLine[] {
  const out: ScriptLine[] = [];
  for (const raw of text.split(/\n+/)) {
    let para = raw.trim();
    if (!para || /^#/.test(para) || /^\[.*\]$/.test(para) || /^\(.*\)$/.test(para) || /^(INT|EXT)\./.test(para)) continue;
    para = para.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/^[A-Z][A-Z .'-]{1,30}:\s*/, '').replace(/^[-*•]\s+/, '').trim();
    const sentences = para.match(/[^.!?…]+[.!?…]*["”’)]*/g) ?? [para];
    for (const s of sentences) {
      const tokens = s.split(/\s+/).map(norm).filter(Boolean);
      if (tokens.length) out.push({ i: out.length, text: s.trim(), tokens });
    }
  }
  return out;
}

const same = (a: string, b: string) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** Smith-Waterman local alignment of a line against a transcript: all non-overlapping hits, best first. */
function align(L: string[], W: string[]): { score: number; a: number; b: number }[] {
  const n = L.length, m = W.length;
  if (!n || !m) return [];
  const MATCH = 2, MISS = -1, GAP = -1;
  let prev = new Float32Array(m + 1), cur = new Float32Array(m + 1);
  let ps = new Int32Array(m + 1), cs = new Int32Array(m + 1);
  // Best score ending at each transcript word (any line position) and where it starts.
  const endBest = new Float32Array(m + 1), endStart = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    cur[0] = 0;
    for (let j = 1; j <= m; j++) {
      const d = prev[j - 1] + (same(L[i - 1], W[j - 1]) ? MATCH : MISS);
      const u = prev[j] + GAP, l = cur[j - 1] + GAP;
      let h = 0, s = j - 1;
      if (d > h) { h = d; s = prev[j - 1] > 0 ? ps[j - 1] : j - 1; }
      if (u > h) { h = u; s = ps[j]; }
      if (l > h) { h = l; s = cs[j - 1]; }
      cur[j] = h; cs[j] = s;
      if (h > endBest[j]) { endBest[j] = h; endStart[j] = s; }
    }
    [prev, cur] = [cur, prev];
    [ps, cs] = [cs, ps];
  }
  const hits: { score: number; a: number; b: number }[] = [];
  for (let j = 1; j <= m; j++) if (endBest[j] > 0) hits.push({ score: endBest[j] / (MATCH * n), a: endStart[j], b: j - 1 });
  hits.sort((x, y) => y.score - x.score);
  const keep: typeof hits = [];
  for (const h of hits) {
    if (h.score < 0.35) break;
    if (keep.some((k) => h.a <= k.b && h.b >= k.a)) continue;
    keep.push(h);
    if (keep.length > 12) break;
  }
  return keep;
}

export interface MatchOptions {
  /** Footage to search (default: every video / audio file in the library). */
  media?: string[];
  /** Transcribe footage that has no transcript yet. Default true. */
  transcribe?: boolean;
  /** Several good takes: use the best one (default) or the last one recorded. */
  prefer?: 'best' | 'last';
  onProgress?: (p: number, label: string) => void;
  signal?: { canceled: boolean };
}

export async function matchScript(text: string, o: MatchOptions = {}): Promise<LineMatch[]> {
  const lines = scriptLines(text);
  if (!lines.length) throw new Error('The script has no lines to find');
  const lib = editor.get().media.filter((m) => (m.kind === 'video' || m.kind === 'audio') && (!o.media || o.media.includes(m.name)));
  if (!lib.length) throw new Error('Import the footage first');
  await loadCachedTranscripts(lib.map((m) => m.name)).catch(() => 0);
  if (o.transcribe !== false) {
    const todo = lib.filter((m) => !transcriptStore.get().byMedia[m.name]);
    for (const [k, m] of todo.entries()) {
      if (o.signal?.canceled) throw new Error('canceled');
      o.onProgress?.(0.05 + 0.75 * (k / todo.length), `Transcribing ${m.name} (${k + 1} of ${todo.length})`);
      await loadMediaTranscript(m.name, undefined, (p, label) => o.onProgress?.(0.05 + 0.75 * ((k + p) / todo.length), label), o.signal).catch(() => null);
    }
  }
  o.onProgress?.(0.85, 'Finding the lines');
  const by = transcriptStore.get().byMedia;
  const sources = lib.filter((m) => by[m.name]?.words.length).map((m) => ({ item: m, words: by[m.name].words, tokens: by[m.name].words.map((w) => norm(w.text)) }));
  if (!sources.length) throw new Error('No speech found in the footage');
  return lines.map((line) => {
    const cands: { media: MediaItem; words: typeof sources[0]['words']; score: number; a: number; b: number; order: number }[] = [];
    for (const s of sources) for (const h of align(line.tokens, s.tokens)) cands.push({ media: s.item, words: s.words, ...h, order: (s.item.mtime ?? 0) * 1e6 + h.a });
    const best = cands.reduce((m, c) => (c.score > (m?.score ?? 0) ? c : m), null as typeof cands[0] | null);
    if (!best || best.score < 0.5) return { line, media: null, s0: 0, s1: 0, score: best?.score ?? 0, said: '', takes: 0 };
    const good = cands.filter((c) => c.score >= Math.max(0.5, best.score - 0.15));
    const pick = o.prefer === 'last' ? good.reduce((m, c) => (c.order > m.order ? c : m), good[0]) : best;
    const ws = pick.words, a = pick.a, b = pick.b;
    const dur = pick.media.duration || ws[ws.length - 1].t1 + 1;
    // A little air around the words, without cutting into the neighbors.
    const s0 = Math.max(0, ws[a].t0 - 0.12, a > 0 ? Math.min(ws[a - 1].t1 + 0.02, ws[a].t0) : 0);
    const s1 = Math.min(dur, ws[b].t1 + 0.18, b + 1 < ws.length ? Math.max(ws[b + 1].t0 - 0.02, ws[b].t1) : dur);
    return { line, media: pick.media.name, s0, s1, score: Math.min(1, pick.score), said: ws.slice(a, b + 1).map((w) => w.text.trim()).join(' '), takes: good.length };
  });
}

/**
 * Lay the found lines out in script order: video on the main track, audio on
 * an audio track. `replace` clears the main track first; otherwise the cut is
 * added after what's there. One undo step. Returns the clip ids.
 */
export function buildRoughCut(matches: LineMatch[], o: { replace?: boolean } = {}): string[] {
  const found = matches.filter((m) => m.media && m.s1 > m.s0 + 0.05);
  if (!found.length) throw new Error('None of the lines were found in the footage');
  const media = editor.get().media;
  const ids: string[] = [];
  labelNext('Rough cut from script');
  setProject((p0) => {
    let p: Project = p0;
    let main = mainTrack(p);
    if (!main) { main = newTrack('media', p); p = insertTrack(p, main); }
    const mainId = main.id;
    if (o.replace) p = { ...p, clips: p.clips.filter((c) => c.track !== mainId) };
    let audioTrack = p.tracks.find((t) => t.type === 'audio' && t.name === 'Script audio')?.id;
    let at = o.replace ? 0 : Math.max(0, ...p.clips.filter((c) => c.track === mainId).map(clipEnd));
    const add: Clip[] = [];
    const firstVideo = found.map((m) => media.find((x) => x.name === m.media)).find((x) => x?.kind === 'video');
    if (firstVideo) p = adoptCanvas(p, firstVideo); // an empty edit takes the footage's size
    for (const m of found) {
      const item = media.find((x) => x.name === m.media)!;
      let track = mainId;
      if (item.kind === 'audio') {
        if (!audioTrack) { const t = { ...newTrack('audio', p), name: 'Script audio' }; p = insertTrack(p, t); audioTrack = t.id; }
        track = audioTrack;
      }
      const c = newClip(item.kind === 'audio' ? 'audio' : 'video', track, at, m.s1 - m.s0, { media: item.name, in: m.s0, out: m.s1 });
      add.push(c);
      ids.push(c.id);
      at += m.s1 - m.s0;
    }
    return { ...p, clips: [...p.clips, ...add] };
  });
  return ids;
}

/** The brief / script kept with the project. */
export const getBrief = () => rootProject(editor.get().project).brief ?? '';
export function setBrief(text: string) {
  setProject((p) => {
    const { brief: _b, ...rest } = p;
    return text.trim() ? { ...rest, brief: text } : rest;
  }, 'brief');
}
