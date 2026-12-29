// Auto captions for the whole edit, plus SRT import/export and filler-word
// cleanup. Speech is recognized on the Mac (server/captions.js, Whisper);
// results come back in source-media time and are mapped onto the timeline
// through each clip's in point and speed.
//
// Captions live as text clips on one text track named "Captions", one clip
// per phrase. With "highlight words" on, each clip gets
// `text.highlight = {color, words: [{t0, t1}]}`: one entry per word of the
// clip's content (split on whitespace), times in seconds from the clip start.

import { editor, setProject, toast } from '../editor';
import { select } from '../actions';
import { Clip, DEFAULT_TEXT, HighlightMode, Project, TextStyle, clipDur, clipEnd, insertTrack, newClip, newTrack, soundless } from '../project';
import { fontByLabel, textLayout } from '../layout';
import { loadFonts } from '../fonts';
import { localTimeOf } from '../anim';
import { CaptionJob, Word, transcribe } from './api';

export const CAPTION_TRACK = 'Captions';

export const LANGUAGES: { value: string; label: string }[] = [
  { value: 'auto', label: 'Detect automatically' },
  { value: 'en', label: 'English' }, { value: 'hi', label: 'Hindi' }, { value: 'es', label: 'Spanish' },
  { value: 'fr', label: 'French' }, { value: 'de', label: 'German' }, { value: 'it', label: 'Italian' },
  { value: 'pt', label: 'Portuguese' }, { value: 'nl', label: 'Dutch' }, { value: 'ru', label: 'Russian' },
  { value: 'uk', label: 'Ukrainian' }, { value: 'pl', label: 'Polish' }, { value: 'tr', label: 'Turkish' },
  { value: 'ar', label: 'Arabic' }, { value: 'ur', label: 'Urdu' }, { value: 'bn', label: 'Bengali' },
  { value: 'ta', label: 'Tamil' }, { value: 'te', label: 'Telugu' }, { value: 'mr', label: 'Marathi' },
  { value: 'ja', label: 'Japanese' }, { value: 'ko', label: 'Korean' }, { value: 'zh', label: 'Chinese' },
  { value: 'id', label: 'Indonesian' }, { value: 'vi', label: 'Vietnamese' }, { value: 'th', label: 'Thai' },
  { value: 'sv', label: 'Swedish' },
];

export interface CaptionStyle {
  id: string;
  label: string;
  text: Partial<TextStyle>;
  y: number;
  /** Color of the spoken word (box mode: the box) when word highlighting is on. */
  highlight: string;
  mode?: HighlightMode;
  /** Box mode: text color of the spoken word. */
  hlText?: string;
}

const F = (label: string) => fontByLabel(label);
const NOSH = { shadow: false };

/** Our caption looks. `highlight` is the color of the spoken word when word highlighting is on. */
export const CAPTION_STYLES: CaptionStyle[] = [
  { id: 'clean', label: 'Clean', y: 0.84, highlight: '#ffd60a', text: { size: 58, bold: true, color: '#ffffff', shadow: true, shadowBlur: 18, shadowDist: 3, background: false, stroke: 0 } },
  { id: 'boxed', label: 'Boxed', y: 0.85, highlight: '#20d0da', text: { size: 50, bold: true, color: '#ffffff', shadow: false, background: true, bgColor: '#000000', bgOpacity: 68, bgRadius: 18, bgPad: 30, stroke: 0 } },
  { id: 'punch', label: 'Punch', y: 0.72, highlight: '#ffd60a', text: { size: 78, bold: true, color: '#ffffff', caps: 'upper', stroke: 7, strokeColor: '#000000', shadow: true, shadowBlur: 6, shadowDist: 6, font: 'Impact, "Arial Black", sans-serif', background: false } },
  { id: 'story', label: 'Story', y: 0.84, highlight: '#ffb4a2', text: { size: 60, bold: false, italic: true, color: '#fff8ec', font: 'Georgia, serif', shadow: true, shadowBlur: 20, shadowDist: 2, background: false, stroke: 0 } },
  { id: 'glow', label: 'Glow', y: 0.82, highlight: '#ffffff', text: { size: 60, bold: true, color: '#d9fbff', glow: 60, glowColor: '#20d0da', shadow: false, background: false, stroke: 0 } },
  // Word-highlight looks
  { id: 'marker', label: 'Marker', y: 0.8, highlight: '#ffd60a', hlText: '#111111', mode: 'box', text: { size: 62, bold: true, color: '#ffffff', font: F('SF Pro'), shadow: true, shadowBlur: 16, shadowDist: 3, shadowColor: '#000000b3' } },
  { id: 'hype', label: 'Hype', y: 0.7, highlight: '#5cff8d', mode: 'pop', text: { size: 80, bold: false, color: '#ffffff', caps: 'upper', font: F('Arial Black'), stroke: 8, strokeColor: '#000000', ...NOSH } },
  { id: 'singalong', label: 'Sing-along', y: 0.8, highlight: '#20d0da', mode: 'fill', text: { size: 62, bold: true, color: '#ffffff', font: F('Avenir Next'), stroke: 5, strokeColor: '#0b1f24', ...NOSH } },
  { id: 'spotlight', label: 'Spotlight', y: 0.8, highlight: '#ffffff', mode: 'dim', text: { size: 64, bold: true, color: '#ffffff', font: F('SF Pro Rounded'), shadow: true, shadowBlur: 22, shadowDist: 2, shadowColor: '#000000cc' } },
  { id: 'bubble', label: 'Bubble', y: 0.82, highlight: '#ff5fa2', hlText: '#ffffff', mode: 'box', text: { size: 54, bold: true, color: '#1d1d1f', font: F('SF Pro Rounded'), background: true, bgColor: '#ffffff', bgOpacity: 96, bgRadius: 40, bgPad: 34, ...NOSH } },
  { id: 'hype-yellow', label: 'Loud', y: 0.68, highlight: '#ffffff', mode: 'pop', text: { size: 84, bold: false, color: '#ffd60a', caps: 'upper', font: F('Impact'), stroke: 7, strokeColor: '#111111', shadow: true, shadowBlur: 0, shadowDist: 7, shadowColor: '#111111ff' } },
  { id: 'mono', label: 'Terminal', y: 0.84, highlight: '#32d74b', mode: 'fill', text: { size: 46, bold: true, color: '#e6e6e6', font: F('SF Mono'), background: true, bgColor: '#0c0f0c', bgOpacity: 88, bgRadius: 8, bgPad: 30, ...NOSH } },
  { id: 'classic', label: 'Classic', y: 0.86, highlight: '#f5d27a', mode: 'color', text: { size: 56, bold: false, color: '#ffffff', font: F('New York'), shadow: true, shadowBlur: 14, shadowDist: 2, shadowColor: '#000000cc' } },
  { id: 'neon', label: 'Neon', y: 0.8, highlight: '#ffffff', mode: 'pop', text: { size: 64, bold: true, color: '#ffd1f4', font: F('Avenir Next'), glow: 70, glowColor: '#ff2bd6', ...NOSH } },
  { id: 'subtle', label: 'Subtle', y: 0.88, highlight: '#ffffff', mode: 'dim', text: { size: 44, bold: true, color: '#ffffff', font: F('SF Pro'), background: true, bgColor: '#000000', bgOpacity: 45, bgRadius: 12, bgPad: 26, ...NOSH } },
  { id: 'comic', label: 'Comic', y: 0.74, highlight: '#ff453a', hlText: '#ffffff', mode: 'box', text: { size: 64, bold: true, color: '#111111', caps: 'upper', font: F('Chalkboard'), stroke: 6, strokeColor: '#ffffff', ...NOSH } },
];

/** Where the captions sit. 'style' keeps each look's own place. */
export type CaptionPosition = 'style' | 'top' | 'middle' | 'lower' | 'bottom';
export const CAPTION_POSITIONS: { value: CaptionPosition; label: string }[] = [
  { value: 'style', label: 'Auto' }, { value: 'top', label: 'Top' }, { value: 'middle', label: 'Middle' }, { value: 'lower', label: 'Lower' }, { value: 'bottom', label: 'Bottom' },
];

/** Caption height for a position. Tall canvases keep clear of the app buttons at the bottom of phone screens. */
export function captionY(pos: CaptionPosition, style: CaptionStyle, canvas: { w: number; h: number }): number {
  const tall = canvas.h > canvas.w * 1.2;
  switch (pos) {
    case 'top': return tall ? 0.18 : 0.13;
    case 'middle': return 0.5;
    case 'lower': return tall ? 0.66 : 0.72;
    case 'bottom': return tall ? 0.78 : 0.87;
    default: return tall ? Math.min(style.y, 0.78) : style.y;
  }
}

export interface CaptionOptions {
  language: string;
  style: string;
  highlight: boolean;
  maxWords: number;
  dropFillers: boolean;
  /** Captions in English, whatever language is spoken (Whisper translation). */
  translate: boolean;
  position: CaptionPosition;
  /** Text size, % of the look's size. */
  size: number;
}

export const DEFAULT_CAPTION_OPTIONS: CaptionOptions = { language: 'auto', style: 'clean', highlight: true, maxWords: 6, dropFillers: false, translate: false, position: 'style', size: 100 };

/** The caption text and placement for a look and the options. */
export function captionText(style: CaptionStyle, opts: Pick<CaptionOptions, 'size'>, content: string): TextStyle {
  const base = { ...DEFAULT_TEXT, ...style.text };
  return { ...base, size: Math.round(base.size * (opts.size || 100)) / 100, content, preset: 'caption:' + style.id };
}

/** Break a caption into 2 or 3 balanced lines when one line would run past the canvas edges. */
export function fitCaption(text: TextStyle, canvas: { w: number; h: number }): TextStyle {
  const words = text.content.split(/\s+/).filter(Boolean);
  const one = { ...text, content: words.join(' ') };
  const maxW = canvas.w * (canvas.h > canvas.w ? 0.84 : 0.9); // on a phone, clear of the edges and of the buttons
  if (words.length < 2 || textLayout(one, canvas).w <= maxW) return one;
  // Try every way to cut into 2 (then 3) lines and keep the one whose widest line is narrowest.
  let best = one, bestW = Infinity;
  const tryCuts = (cuts: number[]) => {
    const edges = [0, ...cuts, words.length];
    const t = { ...text, content: edges.slice(1).map((e, k) => words.slice(edges[k], e).join(' ')).join('\n') };
    const w = textLayout(t, canvas).w;
    if (w < bestW) { best = t; bestW = w; }
  };
  for (let a = 1; a < words.length; a++) tryCuts([a]);
  if (bestW <= maxW || words.length < 3) return best;
  for (let a = 1; a < words.length - 1; a++) for (let b = a + 1; b < words.length; b++) tryCuts([a, b]);
  return best;
}

function highlightOf(style: CaptionStyle, words: { t0: number; t1: number }[] | undefined): TextStyle['highlight'] {
  return { color: style.highlight, words, ...(style.mode && style.mode !== 'color' ? { mode: style.mode } : {}), ...(style.hlText ? { textColor: style.hlText } : {}) };
}

// ---------------------------------------------------------------- filler words

const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'er', 'ah', 'eh', 'hmm', 'hm', 'mm', 'mhm']);
const SOFT_FILLERS = new Set(['like']);
const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

/** Is this word a filler ("um", "uh"...; with `soft`, also "like" and "you know")? */
export function isFiller(words: { text: string }[], i: number, soft = false): boolean {
  const w = norm(words[i].text);
  if (FILLERS.has(w)) return true;
  if (!soft) return false;
  if (SOFT_FILLERS.has(w)) return /[,]$/.test(words[i].text) || (i > 0 && /[,]$/.test(words[i - 1].text));
  if (w === 'you' && words[i + 1] && norm(words[i + 1].text) === 'know') return true;
  if (w === 'know' && i > 0 && norm(words[i - 1].text) === 'you') return true;
  return false;
}

/** Remove fillers and tidy the punctuation they leave behind ("Hello, um, world" -> "Hello, world"). */
function withoutFillers<T extends { text: string }>(words: T[], soft = false): T[] {
  const out: T[] = [];
  words.forEach((w, i) => {
    if (isFiller(words, i, soft)) {
      // Keep a sentence end that was attached to the filler.
      const end = w.text.match(/[.!?]$/);
      const last = out[out.length - 1];
      // "going to, uh, test" -> "going to test"; a sentence end on the filler moves to the word before.
      if (last) out[out.length - 1] = { ...last, text: end ? last.text.replace(/[,;:]?$/, end[0]) : last.text.replace(/,$/, '') };
      if (last && (w as { end?: boolean }).end) out[out.length - 1] = { ...out[out.length - 1], end: true };
      return;
    }
    out.push(w);
  });
  // Capitalize the first word of a sentence when its filler started the sentence.
  return out.map((w, i) => (i === 0 || /[.!?]$/.test(out[i - 1].text) ? { ...w, text: w.text.charAt(0).toUpperCase() + w.text.slice(1) } : w));
}

// ---------------------------------------------------------------- sources

export interface SpeechSource { clip: Clip; media: string }

/** Clips whose sound can be captioned: videos with audio and audio clips, on unmuted tracks. Reversed clips are skipped. */
export function speechSources(p: Project = editor.get().project): { sources: SpeechSource[]; skipped: number } {
  const media = editor.get().media;
  const muted = new Set(p.tracks.filter((t) => t.muted).map((t) => t.id));
  const sources: SpeechSource[] = [];
  let skipped = 0;
  for (const c of p.clips) {
    if (!c.media || muted.has(c.track) || soundless(c)) continue;
    const ok = c.kind === 'audio' || (c.kind === 'video' && media.find((m) => m.name === c.media)?.hasAudio);
    if (!ok) continue;
    if (c.reverse) { skipped++; continue; }
    sources.push({ clip: c, media: c.media });
  }
  return { sources, skipped };
}

/** A word on the timeline (seconds), with whether it ends a phrase in the transcript. */
interface TimedWord { t0: number; t1: number; text: string; end: boolean }

/** Map a clip's transcript words (source time) onto the timeline. */
function wordsOnTimeline(c: Clip, segments: CaptionJob['segments']): TimedWord[] {
  const out: TimedWord[] = [];
  const dur = clipDur(c);
  for (const seg of segments) {
    seg.words.forEach((w, i) => {
      const mid = (w.t0 + w.t1) / 2;
      if (mid < c.in || mid > c.out) return;
      const a = Math.max(0, Math.min(dur, localTimeOf(c, Math.max(c.in, w.t0))));
      const b = Math.max(a, Math.min(dur, localTimeOf(c, Math.min(c.out, w.t1))));
      out.push({ t0: c.start + a, t1: c.start + b, text: w.text, end: i === seg.words.length - 1 });
    });
  }
  return out;
}

/** Transcribe every speech clip (one request per media file, covering all its clips). */
export async function transcribeEdit(
  language: string,
  onProgress: (p: number, label: string) => void,
  signal?: { canceled: boolean },
  task: 'transcribe' | 'translate' = 'transcribe',
): Promise<{ words: TimedWord[]; byClip: Map<string, Word[]>; language: string | null }> {
  const { sources, skipped } = speechSources();
  if (!sources.length) throw new Error(skipped ? 'Only reversed clips have sound; captions skip reversed clips' : 'Add a video with sound or an audio clip first');
  const groups = new Map<string, SpeechSource[]>();
  for (const s of sources) groups.set(s.media, [...(groups.get(s.media) ?? []), s]);
  const spans = [...groups.entries()].map(([media, list]) => ({
    media, list,
    in: Math.max(0, Math.min(...list.map((s) => s.clip.in)) - 0.25),
    out: Math.max(...list.map((s) => s.clip.out)) + 0.25,
  }));
  const total = spans.reduce((a, s) => a + (s.out - s.in), 0) || 1;
  let done = 0;
  const words: TimedWord[] = [];
  const byClip = new Map<string, Word[]>();
  let language_: string | null = null;
  for (const s of spans) {
    const job = await transcribe({ media: s.media, in: s.in, out: s.out, language, task }, (j) => {
      if (j.state === 'download') {
        const mb = j.download ? ` ${Math.round(j.download.loaded / 1e6)} of ${Math.round(j.download.total / 1e6)} MB` : '';
        onProgress(j.progress, `Downloading the speech model (first time only)…${mb}`);
      } else {
        onProgress((done + j.progress * (s.out - s.in)) / total, j.state === 'queued' ? 'Waiting…' : task === 'translate' ? `Translating ${s.media}…` : `Listening to ${s.media}…`);
      }
    }, signal);
    language_ ??= job.language;
    for (const src of s.list) {
      words.push(...wordsOnTimeline(src.clip, job.segments));
      byClip.set(src.clip.id, job.segments.flatMap((seg) => seg.words).filter((w) => (w.t0 + w.t1) / 2 >= src.clip.in && (w.t0 + w.t1) / 2 <= src.clip.out));
    }
    done += s.out - s.in;
  }
  words.sort((a, b) => a.t0 - b.t0);
  return { words, byClip, language: language_ };
}

// ---------------------------------------------------------------- phrases -> clips

export interface Phrase { t0: number; t1: number; words: { t0: number; t1: number; text: string }[] }

/** Group words into caption lines: at most `maxWords`, breaking at sentence ends and pauses, with balanced line lengths. */
export function toPhrases(words: TimedWord[], maxWords: number): Phrase[] {
  // 1. Runs of speech: break at sentence ends, phrase ends and pauses.
  const runs: TimedWord[][] = [];
  let run: TimedWord[] = [];
  for (const w of words) {
    const last = run[run.length - 1];
    if (last && (w.t0 - last.t1 > 0.6 || w.t0 < last.t1 - 0.5)) { runs.push(run); run = []; }
    run.push(w);
    if (w.end || /[.!?]["')\]]?$/.test(w.text)) { runs.push(run); run = []; }
  }
  if (run.length) runs.push(run);
  // 2. Split each run into ceil(n / max) lines of about equal length, nudging cuts to just after a comma.
  const out: Phrase[] = [];
  for (const r of runs) {
    const k = Math.ceil(r.length / maxWords);
    let from = 0;
    for (let line = 1; line <= k; line++) {
      let to = line === k ? r.length : Math.round((r.length * line) / k);
      if (line < k) {
        for (const d of [0, 1, -1]) {
          const cut = to + d;
          if (cut > from && cut < r.length && cut - from <= maxWords && /[,;:]$/.test(r[cut - 1].text)) { to = cut; break; }
        }
      }
      const ws = r.slice(from, to);
      if (ws.length) out.push({ t0: ws[0].t0, t1: Math.max(...ws.map((w) => w.t1)), words: ws.map(({ t0, t1, text }) => ({ t0, t1, text })) });
      from = to;
    }
  }
  // Give each line a readable minimum time and hold it until the next one (no overlaps, no flicker).
  for (let i = 0; i < out.length; i++) {
    const next = out[i + 1];
    let end = Math.max(out[i].t1 + 0.2, out[i].t0 + 0.6);
    if (next) {
      if (next.t0 - end < 0.35) end = next.t0;
      end = Math.min(end, next.t0);
    }
    out[i].t1 = Math.max(out[i].t0 + 0.1, end);
  }
  return out;
}

function captionTrack(p: Project): { p: Project; track: string } {
  const existing = p.tracks.find((t) => t.type === 'text' && t.name === CAPTION_TRACK);
  if (existing) return { p, track: existing.id };
  const t = { ...newTrack('text', p), name: CAPTION_TRACK };
  return { p: insertTrack(p, t), track: t.id };
}

export function captionStyle(id: string): CaptionStyle {
  return CAPTION_STYLES.find((s) => s.id === id) ?? CAPTION_STYLES[0];
}

/** The project with captions for these words (timeline times), replacing the ones it had. Load the look's font first (captionFont). */
export function withCaptions(p0: Project, words: TimedWord[], opts: CaptionOptions): Project {
  const style = captionStyle(opts.style);
  const { p, track } = captionTrack(p0);
  const clips = toPhrases(words, Math.max(1, opts.maxWords)).map((ph) => phraseClip(ph, track, style, opts, p.canvas));
  return { ...p, clips: [...p.clips.filter((c) => c.track !== track), ...clips] };
}
export const captionFont = (style: string, content: string) => loadFonts([captionText(captionStyle(style), { size: 100 }, content)]);

function phraseClip(ph: Phrase, track: string, style: CaptionStyle, opts: Pick<CaptionOptions, 'highlight' | 'size' | 'position'>, canvas: { w: number; h: number }): Clip {
  const content = ph.words.map((w) => w.text).join(' ');
  const text = fitCaption(captionText(style, opts, content), canvas);
  if (opts.highlight) text.highlight = highlightOf(style, ph.words.map((w) => ({ t0: +(w.t0 - ph.t0).toFixed(3), t1: +(w.t1 - ph.t0).toFixed(3) })));
  return newClip('text', track, ph.t0, ph.t1 - ph.t0, { text, x: 0.5, y: captionY(opts.position ?? 'style', style, canvas) });
}

type LookOptions = Pick<CaptionOptions, 'style' | 'highlight'> & Partial<Pick<CaptionOptions, 'size' | 'position'>>;
const withDefaults = (o: LookOptions) => ({ ...o, size: o.size ?? 100, position: o.position ?? ('style' as CaptionPosition) });

/** Replace the Captions track's clips with these phrases. */
export function placeCaptions(phrases: Phrase[], o: LookOptions) {
  const opts = withDefaults(o);
  const style = captionStyle(opts.style);
  setProject((p0) => {
    const { p, track } = captionTrack(p0);
    const clips = phrases.map((ph) => phraseClip(ph, track, style, opts, p.canvas));
    return { ...p, clips: [...p.clips.filter((c) => c.track !== track), ...clips] };
  });
}

/** Transcribe and lay out captions for the whole edit. Returns the number of caption clips. */
export async function generateCaptions(opts: CaptionOptions, onProgress: (p: number, label: string) => void, signal?: { canceled: boolean }) {
  const { words, language } = await transcribeEdit(opts.language, onProgress, signal, opts.translate ? 'translate' : 'transcribe');
  const kept = opts.dropFillers ? withoutFillers(words) : words;
  const phrases = toPhrases(kept, Math.max(1, opts.maxWords));
  if (!phrases.length) throw new Error('No speech found in the edit');
  const style = captionStyle(opts.style);
  await loadFonts(phrases.map((ph) => captionText(style, opts, ph.words.map((w) => w.text).join(' ')))); // lines are broken by width
  placeCaptions(phrases, opts);
  return { count: phrases.length, language };
}

export function captionClips(p: Project = editor.get().project): Clip[] {
  const ids = new Set(p.tracks.filter((t) => t.type === 'text' && t.name === CAPTION_TRACK).map((t) => t.id));
  return p.clips.filter((c) => ids.has(c.track)).sort((a, b) => a.start - b.start);
}

/** Change the look of every caption (keeps words and timing). */
export async function restyleCaptions(o: LookOptions) {
  const opts = withDefaults(o);
  const style = captionStyle(opts.style);
  await loadFonts(captionClips().map((c) => captionText(style, opts, c.text!.content))); // lines are broken by width
  const ids = new Set(captionClips().map((c) => c.id));
  if (!ids.size) return;
  setProject((p) => ({
    ...p,
    clips: p.clips.map((c) => {
      if (!ids.has(c.id) || !c.text) return c;
      const words = c.text.highlight?.words ?? evenWords(c);
      const text = fitCaption(captionText(style, opts, c.text.content), p.canvas);
      if (opts.highlight) text.highlight = highlightOf(style, words);
      return { ...c, y: captionY(opts.position, style, p.canvas), text };
    }),
  }), 'captions:look');
}

/** Word timings spread evenly over the clip (for captions that came from an SRT file). */
function evenWords(c: Clip): { t0: number; t1: number }[] {
  const n = c.text!.content.split(/\s+/).filter(Boolean).length;
  const d = clipDur(c);
  return Array.from({ length: n }, (_, i) => ({ t0: +((d * i) / n).toFixed(3), t1: +((d * (i + 1)) / n).toFixed(3) }));
}

export function clearCaptions() {
  setProject((p) => {
    const ids = new Set(p.tracks.filter((t) => t.type === 'text' && t.name === CAPTION_TRACK).map((t) => t.id));
    return { ...p, tracks: p.tracks.filter((t) => !ids.has(t.id)), clips: p.clips.filter((c) => !ids.has(c.track)) };
  });
  editor.set((s) => ({ selection: s.selection.filter((id) => s.project.clips.some((c) => c.id === id)) }));
}

/** Remove filler words from the caption text (and their highlight timings). Returns how many were removed. */
export function removeFillerWordsFromCaptions(soft = false): number {
  let removed = 0;
  setProject((p) => {
    const ids = new Set(captionClips(p).map((c) => c.id));
    const clips: Clip[] = [];
    for (const c of p.clips) {
      if (!ids.has(c.id) || !c.text) { clips.push(c); continue; }
      const tokens = c.text.content.split(/\s+/).filter(Boolean);
      const hw = c.text.highlight?.words;
      const words = tokens.map((text, i) => ({ text, i }));
      const kept = withoutFillers(words, soft);
      removed += tokens.length - kept.length;
      if (!kept.length) continue; // the whole line was filler
      const text: TextStyle = fitCaption({ ...c.text, content: kept.map((w) => w.text).join(' ') }, p.canvas);
      if (c.text.highlight) text.highlight = { ...c.text.highlight, words: hw && hw.length === tokens.length ? kept.map((w) => hw[w.i]) : undefined };
      clips.push({ ...c, text });
    }
    return { ...p, clips };
  });
  return removed;
}

// ---------------------------------------------------------------- SRT

const srtTime = (t: number) => {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
};

export function captionsToSrt(clips = captionClips()): string {
  return clips.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(clipEnd(c))}\n${c.text?.content ?? ''}\n`).join('\n');
}

const parseTime = (s: string) => {
  const m = s.trim().match(/(?:(\d+):)?(\d+):(\d+)[,.](\d+)/);
  if (!m) return NaN;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0').slice(0, 3)) / 1000;
};

/** Parse SRT (or WebVTT) cues. */
export function parseSrt(src: string): { t0: number; t1: number; text: string }[] {
  const cues: { t0: number; t1: number; text: string }[] = [];
  for (const block of src.replace(/\r/g, '').replace(/^\uFEFF/, '').split(/\n{2,}/)) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const [a, b] = lines[at].split('-->');
    const t0 = parseTime(a), t1 = parseTime(b);
    const text = lines.slice(at + 1).join('\n').replace(/<[^>]+>/g, '').trim();
    if (Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0 && text) cues.push({ t0, t1, text });
  }
  return cues;
}

export async function importSrt(src: string, o: LookOptions): Promise<number> {
  const cues = parseSrt(src);
  if (!cues.length) throw new Error('No captions found in that file');
  const opts = withDefaults(o);
  const style = captionStyle(opts.style);
  await loadFonts(cues.map((c) => captionText(style, opts, c.text)));
  setProject((p0) => {
    const { p, track } = captionTrack(p0);
    const clips = cues.map((cue, i) => {
      const end = Math.min(cue.t1, cues[i + 1]?.t0 ?? Infinity);
      const c = newClip('text', track, cue.t0, Math.max(0.1, end - cue.t0), {
        text: fitCaption(captionText(style, opts, cue.text), p.canvas), x: 0.5, y: captionY(opts.position, style, p.canvas),
      });
      if (opts.highlight) c.text!.highlight = highlightOf(style, evenWords(c));
      return c;
    });
    return { ...p, clips: [...p.clips.filter((c) => c.track !== track), ...clips] };
  });
  return cues.length;
}

export function downloadSrt(name = 'captions') {
  const clips = captionClips();
  if (!clips.length) return toast('There are no captions to export yet');
  const blob = new Blob([captionsToSrt(clips)], { type: 'application/x-subrip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}.srt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Select every caption clip (so the inspector edits them). */
export function selectCaptions() {
  select(captionClips().map((c) => c.id));
}

