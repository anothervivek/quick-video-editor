// Long video to shorts. The moments are found in what is said (moments.ts), and
// each one becomes a project of its own: only its part of the edit, vertical,
// framed on whoever is talking, with captions and a title. The open edit is
// never changed, and every short can be opened and edited like any project.

import { saveNewProject } from '../new-project';
import { editor, rootProject } from '../editor';
import { Clip, Project, canvasFor, fpsOf, insertTrack, newClip, newTrack, normalizeProject, projectDuration, soundless } from '../project';
import { createStore, useStore } from '../store';
import { mainTrack } from '../timeline-actions';
import { splitAtLocal } from '../ai/smart';
import { localTimeOf } from '../anim';
import { aiApi } from '../ai/api';
import { CaptionOptions, DEFAULT_CAPTION_OPTIONS, captionFont, fitCaption, transcribeEdit, withCaptions } from '../ai/captions';
import { beginReframing, cancelReframe, reframeProject } from '../ai/reframe';
import { removeTimeRanges } from '../transcript/ripple';
import { lookById, lookStyle } from '../text-styles';
import { loadFonts } from '../fonts';
import { enqueueExport } from '../exportQueue';
import { Moment, MomentWord, findMoments } from './moments';

export interface ShortOptions {
  aspect: string;
  /** Follow the person (or subject) in the picture; off = the middle of the picture. */
  follow: boolean;
  captions: boolean;
  captionStyle: string;
  title: boolean;
  /** Take out pauses longer than this many seconds (0 = keep them). */
  pauses: number;
}
export const DEFAULT_SHORT_OPTIONS: ShortOptions = { aspect: '9:16', follow: true, captions: true, captionStyle: 'hype', title: true, pauses: 0.8 };
export const LENGTHS = [{ id: 'short', label: '15–30 s', min: 14, max: 30 }, { id: 'medium', label: '30–60 s', min: 28, max: 60 }, { id: 'long', label: '60–90 s', min: 55, max: 90 }] as const;

export interface Found extends Moment { id: string; on: boolean; /** Project it was saved as. */ project?: string }
interface State { found: Found[]; /** The edit the moments belong to. */ of: Project | null; busy: string | null; progress: number }
export const shortsStore = createStore<State>({ found: [], of: null, busy: null, progress: 0 });
export const useShorts = <U>(sel: (s: State) => U) => useStore(shortsStore, sel);

let words: MomentWord[] = [];
type Signal = { canceled: boolean };
type Report = (progress: number, label: string) => void;
const stopIf = (s?: Signal) => { if (s?.canceled) throw new Error('Canceled'); };

/** Listen to the open edit and find its best moments. */
export async function findShorts(o: { min: number; max: number; count: number; language?: string }, report: Report = () => {}, signal?: Signal): Promise<Found[]> {
  const of = editor.get().project;
  const heard = await transcribeEdit(o.language ?? 'auto', report, signal);
  stopIf(signal);
  words = heard.words;
  if (!words.length) throw new Error('No speech found in the edit');
  const found = findMoments(words, o).map((m, i) => ({ ...m, id: `s${Date.now().toString(36)}${i}`, on: true }));
  shortsStore.set({ found, of });
  return found;
}

/** The words said in a stretch of the open edit (after findShorts, or listening now). */
async function wordsOf(report: Report, signal?: Signal): Promise<MomentWord[]> {
  if (shortsStore.get().of !== editor.get().project || !words.length) {
    words = (await transcribeEdit('auto', report, signal)).words;
    shortsStore.set({ of: editor.get().project, found: [] }); // the moments listed were of an earlier edit
  }
  return words;
}

/** Cut video clips where the picture changes, so each shot is framed on its own instead of panning across a cut. */
async function splitShots(p: Project, ids: Set<string>): Promise<Project> {
  const fps = fpsOf(p);
  const clips: Clip[] = [];
  const ok = (c: Clip) => ids.has(c.id) && c.kind === 'video' && !soundless(c) && !c.reverse;
  // One look per file, over everything used of it.
  const span = new Map<string, [number, number]>();
  for (const c of p.clips) if (ok(c)) { const s = span.get(c.media!); span.set(c.media!, [Math.min(s?.[0] ?? c.in, c.in), Math.max(s?.[1] ?? c.out, c.out)]); }
  const found = new Map<string, number[]>();
  await Promise.all([...span].map(async ([m, [a, b]]) => { found.set(m, await aiApi.scenes(m, a, b, 0.3).then((r) => r.cuts, () => [])); }));
  for (const c of p.clips) {
    if (!ok(c)) { clips.push(c); continue; }
    const cuts = found.get(c.media!) ?? [];
    clips.push(...splitAtLocal(c, cuts.filter((t) => t > c.in + 0.3 && t < c.out - 0.3).map((t) => localTimeOf(c, t)), fps));
  }
  return { ...p, clips };
}

/** One moment of a project as a project of its own. */
export async function buildShort(source: Project, all: MomentWord[], m: { t0: number; t1: number; title: string }, o: ShortOptions, report: Report = () => {}, signal?: Signal): Promise<Project> {
  const said = all.filter((w) => w.t0 >= m.t0 - 0.01 && w.t1 <= m.t1 + 0.01);
  const before = all.filter((w) => w.t1 <= m.t0).pop(), after = all.find((w) => w.t0 >= m.t1);
  const total = projectDuration(source);
  // A breath before and after, but never half a word of somebody else.
  const from = Math.max(0, m.t0 - 0.2, Math.min(m.t0, before?.t1 ?? 0)), to = Math.min(total, m.t1 + 0.45, Math.max(m.t1, after?.t0 ?? total));
  const gone = [{ t0: 0, t1: from }, { t0: to, t1: total }];
  if (o.pauses > 0) {
    said.forEach((w, i) => {
      const next = said[i + 1];
      if (next && next.t0 - w.t1 > o.pauses) gone.push({ t0: w.t1 + 0.18, t1: next.t0 - 0.18 });
    });
  }
  const open: Project = { ...source, tracks: source.tracks.map((t) => ({ ...t, locked: false })) };
  let p = removeTimeRanges(open, gone).project;
  const cuts = gone.filter((r) => r.t1 > r.t0);
  const moved = (t: number) => t - cuts.reduce((a, r) => a + Math.max(0, Math.min(t, r.t1) - r.t0), 0);
  // The person in the picture: the main track. Logos and overlays keep their place.
  const main = mainTrack(p)?.id;
  let ids = p.clips.filter((c) => c.track === main && (c.kind === 'video' || c.kind === 'image') && c.media).map((c) => c.id);
  report(0.05, 'Looking for cuts…');
  if (o.follow) {
    p = await splitShots(p, new Set(ids));
    ids = p.clips.filter((c) => c.track === main && (c.kind === 'video' || c.kind === 'image') && c.media).map((c) => c.id);
  }
  stopIf(signal);
  // At least 1080 across, so captions stay sharp over a small video.
  p = { ...p, canvas: { ...p.canvas, ...canvasFor(o.aspect, Math.max(1080, Math.min(p.canvas.w, p.canvas.h))), auto: false } };
  const framed = await reframeProject(p, { aspect: o.aspect, follow: 'calm', zoom: 100, clips: o.follow ? ids : [] }, (v, label) => report(0.1 + v * 0.85, label));
  if (!framed) throw new Error('Canceled');
  p = framed.project;
  if (!o.follow) p = { ...p, clips: p.clips.map((c) => (ids.includes(c.id) ? { ...c, fit: 'cover' as const, x: 0.5, y: 0.5, scale: 100 } : c)) };
  if (o.captions) {
    const now = said.map((w) => ({ t0: moved(w.t0), t1: moved(w.t1), text: w.text, end: !!w.end }));
    await captionFont(o.captionStyle, now.map((w) => w.text).join(' '));
    const opts: CaptionOptions = { ...DEFAULT_CAPTION_OPTIONS, style: o.captionStyle, maxWords: p.canvas.h > p.canvas.w ? 3 : 5, position: 'lower' };
    p = withCaptions(p, now, opts);
  }
  if (o.title && m.title.trim()) {
    const style = { ...lookStyle(lookById('p-soft-story')!, m.title.trim()), size: 62 };
    await loadFonts([style]);
    const track = { ...newTrack('text', p), name: 'Title' };
    const dur = Math.min(4, projectDuration(p));
    p = insertTrack(p, track);
    p = { ...p, clips: [...p.clips, newClip('text', track.id, 0, dur, { text: fitCaption(style, p.canvas), x: 0.5, y: p.canvas.h > p.canvas.w ? 0.17 : 0.13, anim: { in: { id: 'pop', dur: 0.35 }, out: { id: 'fade', dur: 0.3 } } })] };
  }
  const end = projectDuration(p);
  return normalizeProject({ ...p, name: m.title.trim() || 'Short', media: [], markers: p.markers.filter((x) => x.t < end), comments: [], brief: undefined, offline: [], tracks: p.tracks.filter((t) => p.clips.some((c) => c.track === t.id)) });
}

/** Make shorts of these moments: a saved project each, and with `exportAs` a video each in the export queue. Returns the project names. */
export async function makeShorts(list: { id?: string; t0: number; t1: number; title: string }[], o: ShortOptions, exportAs: boolean, report: Report = () => {}, signal?: Signal): Promise<{ project: string; duration: number; job?: string }[]> {
  const s = editor.get();
  const all = await wordsOf(report, signal);
  const source = rootProject(s.project), params = s.params, media = s.media;
  const out: { project: string; duration: number; job?: string }[] = [];
  beginReframing();
  for (const [i, m] of list.entries()) {
    stopIf(signal);
    const p = await buildShort(source, all, m, o, (v, label) => report((i + v) / list.length, list.length > 1 ? `Short ${i + 1} of ${list.length}: ${label}` : label), signal);
    const project = await saveNewProject(`Short - ${m.title}`, p, params), { name } = project, duration = projectDuration(project);
    const { w, h, fps } = project.canvas;
    const job = exportAs ? enqueueExport({ name, format: 'h264', resolution: 'source', quality: 'high', bitrate: 'high', fps: Math.min(60, fps || 30), mute: false }, `Short · ${w}×${h}`, { snap: { project, params, media } }) : undefined;
    if (m.id) shortsStore.set((st) => ({ found: st.found.map((f) => (f.id === m.id ? { ...f, project: name } : f)) }));
    out.push({ project: name, duration, ...(job ? { job } : {}) });
  }
  return out;
}

export const cancelShorts = cancelReframe;
