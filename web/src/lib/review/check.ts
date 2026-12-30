// Edit check: a rough-cut checklist run over the timeline. Finds what slips
// through when cutting fast: black screens and black frames, flash frames, cuts
// that clip a word, words repeated across a cut, the same shot used twice and
// missing media. Each issue has a time so the panel (and MCP) can jump to it.

import { editor, rootProject } from '../editor';
import { closeGaps } from '../actions';
import { localTimeOf, sourceSpan } from '../anim';
import { Clip, Project, clipDur, clipEnd } from '../project';
import { loadCachedTranscripts, loadMediaTranscript, transcriptStore } from '../transcript/transcript';
import { mainTrack } from '../timeline-actions';

export type IssueKind = 'offline' | 'gap' | 'black' | 'flash' | 'midword' | 'repeat' | 'duplicate';
export interface EditIssue {
  id: string;
  kind: IssueKind;
  severity: 'error' | 'warn';
  /** Timeline time to jump to (and the end, for a range). */
  t: number;
  t1?: number;
  title: string;
  detail: string;
  clips: string[];
  /** Can be fixed in one click (fixIssue). */
  fixable?: boolean;
  /** For gap fixes: the track to close up. */
  track?: string;
}

export const ISSUE_LABEL: Record<IssueKind, string> = {
  offline: 'Missing media', gap: 'Black screen', black: 'Black frames', flash: 'Flash frame',
  midword: 'Clipped word', repeat: 'Repeated word', duplicate: 'Shot used twice',
};

const picture = (c: Clip) => (c.kind === 'video' || c.kind === 'image' || c.kind === 'compound' || c.kind === 'model' || c.kind === 'shader') && !c.disabled;
const speaking = (c: Clip) => (c.kind === 'video' || c.kind === 'audio') && !!c.media && !c.disabled;
const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
const fmt = (t: number) => {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
};

/** Where the picture is empty (nothing visual under it) between 0 and the end. */
function pictureGaps(p: Project, frame: number): { t0: number; t1: number }[] {
  const hidden = new Set(p.tracks.filter((t) => t.hidden || t.type === 'audio').map((t) => t.id));
  const spans = p.clips.filter((c) => picture(c) && !hidden.has(c.track)).map((c) => [c.start, clipEnd(c)] as const).sort((a, b) => a[0] - b[0]);
  const end = Math.max(0, ...p.clips.filter((c) => !c.disabled).map(clipEnd));
  const gaps: { t0: number; t1: number }[] = [];
  let at = 0;
  for (const [s, e] of spans) {
    if (s - at > frame * 1.5) gaps.push({ t0: at, t1: s });
    at = Math.max(at, e);
  }
  if (spans.length && end - at > frame * 1.5) gaps.push({ t0: at, t1: end });
  return gaps;
}

export interface CheckOptions {
  /** Transcribe speaking clips that have no transcript yet (slower the first time). Default: only use transcripts already made. */
  transcribe?: boolean;
  /** Look for black frames inside clips (reads the footage). Default true. */
  blackFrames?: boolean;
  onProgress?: (p: number, label: string) => void;
}

export async function checkEdit(o: CheckOptions = {}): Promise<EditIssue[]> {
  const p = rootProject(editor.get().project);
  const fps = p.canvas.fps || 30;
  const frame = 1 / fps;
  const issues: EditIssue[] = [];
  let n = 0;
  const add = (i: Omit<EditIssue, 'id'>) => issues.push({ ...i, id: `${i.kind}-${n++}` });
  const main = mainTrack(p);

  // Missing media.
  const offline = new Map<string, number>();
  for (const c of p.offline ?? []) if (c.media) offline.set(c.media, (offline.get(c.media) ?? 0) + 1);
  for (const [m, k] of offline) add({ kind: 'offline', severity: 'error', t: 0, title: `${m} is missing`, detail: `${k} clip${k > 1 ? 's are' : ' is'} offline until the file is relinked.`, clips: [] });

  // Empty picture.
  for (const g of pictureGaps(p, frame)) {
    const onMain = main && !p.clips.some((c) => c.track !== main.id && picture(c) && c.start < g.t1 && clipEnd(c) > g.t0);
    add({
      kind: 'gap', severity: 'error', t: g.t0, t1: g.t1, title: `Black screen for ${(g.t1 - g.t0).toFixed(2)} s`,
      detail: `Nothing is under the picture from ${fmt(g.t0)} to ${fmt(g.t1)}.`, clips: [], fixable: !!onMain, track: main?.id,
    });
  }

  // Flash frames: visual clips only a frame or two long.
  for (const c of p.clips) {
    if (!picture(c) || c.kind === 'compound') continue;
    const d = clipDur(c);
    if (d < frame * 2.5) add({ kind: 'flash', severity: 'warn', t: c.start, t1: clipEnd(c), title: `Flash frame (${Math.max(1, Math.round(d * fps))} frame${Math.round(d * fps) > 1 ? 's' : ''})`, detail: `${c.media ?? c.kind} shows for ${d.toFixed(3)} s.`, clips: [c.id] });
  }

  // The same footage used twice.
  const vids = p.clips.filter((c) => c.kind === 'video' && c.media && !c.disabled);
  for (let i = 0; i < vids.length; i++) {
    for (let j = i + 1; j < vids.length; j++) {
      const a = vids[i], b = vids[j];
      if (a.media !== b.media || a.mc || b.mc) continue;
      const x = sourceSpan(a), y = sourceSpan(b), from = Math.max(x.from, y.from), to = Math.min(x.to, y.to), ov = to - from;
      if (ov >= 0.5 && ov >= 0.5 * Math.min(x.to - x.from, y.to - y.from)) {
        add({ kind: 'duplicate', severity: 'warn', t: b.start, title: 'Same shot used twice', detail: `${a.media} ${fmt(from)}–${fmt(to)} plays at ${fmt(a.start)} and again at ${fmt(b.start)}.`, clips: [a.id, b.id] });
      }
    }
  }

  // Black frames inside clips (the footage itself).
  if (o.blackFrames !== false) {
    const visible = p.clips.filter((c) => c.kind === 'video' && c.media && !c.disabled && !p.tracks.find((t) => t.id === c.track)?.hidden);
    if (visible.length) {
      o.onProgress?.(0.1, 'Looking for black frames');
      const res = await fetch('/api/check/black', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: visible.map((c) => ({ media: c.media, in: c.in, out: c.out })) }),
      }).then((r) => r.json() as Promise<{ media: string; in: number; out: number; black: [number, number][] }[]>).catch(() => []);
      for (const c of visible) {
        const r = res.find((x) => x.media === c.media && Math.abs(x.in - c.in) < 1e-3 && Math.abs(x.out - c.out) < 1e-3);
        for (const [s0, s1] of r?.black ?? []) {
          const t0 = c.start + localTimeOf(c, Math.max(c.in, s0)), t1 = c.start + localTimeOf(c, Math.min(c.out, s1));
          if (t1 - t0 < frame * 1.5) continue;
          // Covered by another full picture on top? Leave it.
          add({ kind: 'black', severity: 'warn', t: t0, t1, title: `Black frames (${(t1 - t0).toFixed(2)} s)`, detail: `${c.media} is black from ${fmt(t0)} to ${fmt(t1)}.`, clips: [c.id] });
        }
      }
    }
  }

  // Words: clipped at a cut, or repeated across one.
  const talk = p.clips.filter(speaking);
  const mediaNames = [...new Set(talk.map((c) => c.media!))];
  if (mediaNames.length) {
    o.onProgress?.(0.5, 'Reading transcripts');
    await loadCachedTranscripts(mediaNames).catch(() => 0);
    if (o.transcribe) {
      for (const [k, m] of mediaNames.entries()) {
        if (transcriptStore.get().byMedia[m]) continue;
        o.onProgress?.(0.5 + 0.4 * (k / mediaNames.length), `Transcribing ${m}`);
        await loadMediaTranscript(m).catch(() => null);
      }
    }
    const by = transcriptStore.get().byMedia;
    const dur = (m: string) => editor.get().media.find((x) => x.name === m)?.duration ?? Infinity;
    for (const c of talk) {
      const tr = by[c.media!];
      if (!tr) continue;
      // Cut into a word at the start / the end.
      if (c.in > 0.05) {
        const w = tr.words.find((x) => x.t0 < c.in - 0.03 && x.t1 > c.in + 0.05);
        if (w) add({ kind: 'midword', severity: 'warn', t: c.start, title: `Cut clips “${w.text.trim()}”`, detail: `The clip starts in the middle of a word (${c.media}).`, clips: [c.id] });
      }
      if (c.out < dur(c.media!) - 0.05) {
        const w = tr.words.find((x) => x.t0 < c.out - 0.05 && x.t1 > c.out + 0.03);
        if (w) add({ kind: 'midword', severity: 'warn', t: clipEnd(c) - 0.01, title: `Cut clips “${w.text.trim()}”`, detail: `The clip ends in the middle of a word (${c.media}).`, clips: [c.id] });
      }
    }
    // Repeated word across a cut (adjacent clips on a track).
    for (const a of talk) {
      const b = talk.find((x) => x.track === a.track && x.id !== a.id && Math.abs(x.start - clipEnd(a)) < frame * 1.5);
      if (!b) continue;
      const ta = by[a.media!], tb = by[b.media!];
      if (!ta || !tb) continue;
      const last = [...ta.words].reverse().find((x) => x.t1 <= a.out + 0.08 && x.t0 >= a.in - 0.05);
      const first = tb.words.find((x) => x.t0 >= b.in - 0.08 && x.t1 <= b.out + 0.05);
      if (last && first && norm(last.text) && norm(last.text) === norm(first.text)) {
        add({ kind: 'repeat', severity: 'warn', t: b.start, title: `“${first.text.trim()}” twice across the cut`, detail: 'The same word ends one clip and starts the next.', clips: [a.id, b.id] });
      }
    }
  }
  o.onProgress?.(1, 'Done');
  return issues.sort((x, y) => (x.severity === y.severity ? x.t - y.t : x.severity === 'error' ? -1 : 1));
}

/** One-click fixes: close a black gap on the main track. Returns whether something changed. */
export function fixIssue(i: EditIssue): boolean {
  if (i.kind === 'gap' && i.fixable && i.track) { closeGaps(i.track); return true; }
  return false;
}
