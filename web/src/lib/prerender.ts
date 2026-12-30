// Render preview: heavy parts of the timeline played from a finished file (server: .cache/render/<id>.mp4).
//
// A file is noted in pieces of half a second, each with a fingerprint of everything that shows in it. A piece counts
// for as long as the edit has the same fingerprint there: a change makes only the pieces it touches go, undo brings
// them back, and it all still holds after a restart. Sound stays live. Paused, the real picture shows.

import type { MediaItem } from './api';
import { editor, rootProject, toast } from './editor';
import type { GradeParams } from './grade';
import { Clip, Project, fpsOf, newClip, projectDuration } from './project';
import { playable } from './compound';
import { finder, inputsOf } from './inputs';
import { timing } from './timing';
import { createStore, useStore } from './store';
import { useEditor } from './editor';
import { startTask } from './busy';
import type { Timed } from './timing';

interface Piece { from: number; to: number; hash: string } // frames
export interface Rendered { id: string; from: number; fps: number; w: number; h: number; pieces: Piece[] }
/** A stretch of the timeline (s) that plays from a file. */
export interface Run { from: number; to: number; x: Timed }

export const rendered = createStore<{ files: Rendered[]; progress: number | null }>({ files: [], progress: null });
let version = 0;
const setFiles = (files: Rendered[]) => { version++; rendered.set({ files }); };

export async function loadRendered() {
  const r = await fetch('/api/previews').catch(() => null);
  if (r?.ok) setFiles(await r.json());
}

// ---------------------------------------------------------------- fingerprints

function hash(s: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
const plain = new WeakMap<object, string>();
const print = (o: object | undefined) => { if (!o) return ''; let h = plain.get(o); if (!h) plain.set(o, (h = hash(JSON.stringify(o)))); return h; };

/** What doesn't show: sound, labels, how clips hang together. */
const UNSEEN = { volume: 0, audio: 0, preservePitch: 0, group: 0, linkedTo: 0, color: 0, name: 0 };
const looks = new WeakMap<Clip, { p: Project; media: MediaItem[]; v: string }>();
/** Everything a clip's picture depends on. */
function lookOf(c: Clip, p: Project, media: MediaItem[], find: (id: string) => Clip | undefined, path: string[]): string {
  const had = looks.get(c);
  if (had && had.media === media && (had.p === p || (had.p.shaders === p.shaders && had.p.compounds === p.compounds && !inputsOf(c).length))) return had.v;
  const { volume: _v, ...kf } = c.kf ?? {};
  const out = [JSON.stringify({ ...c, ...UNSEEN, kf })];
  const file = (name: string | undefined) => { const m = name && media.find((x) => x.name === name); if (m) out.push(`${m.name}|${m.duration}|${m.width}x${m.height}|${m.size ?? ''}`); };
  file(c.media); file(c.matteMedia);
  for (const id of [...(c.effects ?? []).map((e) => e.id), c.effect?.id, c.transition?.id]) if (id && p.shaders?.[id]) out.push(print(p.shaders[id]));
  for (const { ref } of inputsOf(c)) { file(ref.media); const x = ref.clip && !path.includes(ref.clip) ? find(ref.clip) : undefined; if (x) out.push(lookOf(x, p, media, find, [...path, c.id])); }
  const seq = c.nest ? p.compounds?.[c.nest] : undefined;
  if (seq && path.length < 8) { out.push(JSON.stringify(seq.tracks)); for (const n of seq.clips) out.push(lookOf(n, p, media, (id) => seq.clips.find((y) => y.id === id), [...path, c.id])); }
  const v = hash(out.join('\n'));
  if (!path.length) looks.set(c, { p, media, v });
  return v;
}

export interface Edit { project: Project; params: GradeParams; media: MediaItem[] }
/** Fingerprints of the pieces of one version of the edit. */
function printer({ project, params, media }: Edit) {
  const p = playable(project), fps = fpsOf(p), shown = timing(p).shown, find = finder(project);
  const all = `${hash(JSON.stringify(p.canvas))}|${print(params)}`;
  const back = Math.max(0, ...Object.values(p.shaders ?? {}).filter((d) => d.inputs?.some((i) => i.from === 'previous')).map((d) => d.runup ?? 12)) / fps;
  const made = new Map<string, string>();
  return (from: number, to: number) => {
    const key = `${from}-${to}`;
    let h = made.get(key);
    if (!h) made.set(key, (h = hash(all + shown.filter((x) => x.from < to / fps - 1e-4 && x.to > from / fps - back + 1e-4).map((x) => `${lookOf(x.clip, p, media, find, [])}${x.clip.ghost ? x.clip.id : ''}`).join())));
    return h;
  };
}

// ---------------------------------------------------------------- what is ready

const broken = new Set<string>();
/** This file doesn't play: live again. */
export function giveUp(x: Timed) { broken.add(x.clip.media!); version++; }

let last: { edit: Edit; version: number; runs: Run[] } | null = null;
/** The parts of the edit that play from files. */
export function runsOf(edit: Edit): Run[] {
  const { files } = rendered.get();
  if (!files.length) return [];
  if (last && last.version === version && last.edit.project === edit.project && last.edit.params === edit.params && last.edit.media === edit.media) return last.runs;
  const at = printer(edit), { w, h } = edit.project.canvas, fps = fpsOf(edit.project), end = projectDuration(edit.project) * fps + 1;
  const taken = new Set<number>(), runs: Run[] = [];
  for (const f of files) {
    const url = `rendered:/cache/render/${f.id}.mp4`;
    if (f.fps !== fps || f.w !== w || f.h !== h || broken.has(url)) continue;
    let run: { from: number; to: number } | null = null;
    const close = () => {
      if (!run) return;
      const from = run.from / fps, to = run.to / fps, clip = newClip('video', '', from, to - from, { id: `rnd:${f.id}:${run.from}`, media: url, in: (run.from - f.from) / fps, out: (run.to - f.from) / fps });
      runs.push({ from, to, x: { clip, from, to, end: to, input: true } });
      run = null;
    };
    for (const q of f.pieces) {
      if (q.to > end + fps || taken.has(q.from) || at(q.from, q.to) !== q.hash) { close(); continue; }
      taken.add(q.from);
      if (run && (run as { to: number }).to === q.from) (run as { to: number }).to = q.to; else { close(); run = { from: q.from, to: q.to }; }
    }
    close();
  }
  runs.sort((a, b) => a.from - b.from);
  last = { edit: { ...edit }, version, runs };
  return runs;
}
export const runAt = (runs: Run[], t: number) => runs.find((r) => t >= r.from && t < r.to);
/** The first moment from t on that is drawn live. */
export function openFrom(runs: Run[], t: number): number {
  for (const r of runs) if (t >= r.from - 1e-4 && t < r.to) t = r.to;
  return t;
}
export function useRuns(): Run[] {
  const project = useEditor((s) => s.project), params = useEditor((s) => s.params), media = useEditor((s) => s.media);
  useStore(rendered, (s) => s.files);
  return runsOf({ project, params, media });
}

// ---------------------------------------------------------------- making them

let stop: AbortController | null = null;
export const stopRender = () => stop?.abort();

/** Finish the part from..to (s) of the edit: only what isn't ready yet. Without one: the selection, else everything. */
export async function renderPreview(range?: { from: number; to: number }): Promise<{ from: number; to: number; made: number }> {
  if (stop) throw new Error('A preview is being rendered already');
  const s = editor.get(), project = rootProject(s.project), edit: Edit = { project, params: s.params, media: s.media };
  const fps = fpsOf(project), step = Math.max(2, Math.round(fps / 2)), end = Math.round(projectDuration(project) * fps);
  if (!range) {
    const T = timing(project), sel = project === s.project ? project.clips.filter((c) => s.selection.includes(c.id)).map((c) => T.by.get(c)!) : [];
    range = sel.length ? { from: Math.min(...sel.map((x) => x.from)), to: Math.max(...sel.map((x) => x.to)) } : { from: 0, to: end / fps };
  }
  const at = printer(edit), have = new Set(rendered.get().files.filter((f) => !broken.has(`rendered:/cache/render/${f.id}.mp4`)).flatMap((f) => f.pieces.map((q) => `${f.w}x${f.h}@${f.fps}|${q.from}|${q.hash}`)));
  const { w, h } = project.canvas, jobs: Piece[][] = [];
  for (let a = Math.floor((range.from * fps) / step + 1e-3) * step; a < Math.min(end, range.to * fps - 1e-3); a += step) {
    const q = { from: a, to: Math.min(end, a + step), hash: at(a, Math.min(end, a + step)) };
    if (have.has(`${w}x${h}@${fps}|${q.from}|${q.hash}`)) continue;
    const row = jobs[jobs.length - 1];
    if (row && row[row.length - 1].to === a && row.length < 40) row.push(q); else jobs.push([q]);
  }
  const total = jobs.reduce((n, j) => n + j.length, 0);
  if (!total) return { ...range, made: 0 };
  const mine = (stop = new AbortController()), task = startTask('Rendering the preview', 0);
  let done = 0;
  const progress = (p: number) => { task.update(p); rendered.set({ progress: p }); };
  progress(0);
  try {
    const { runExport } = await import('./exporter');
    for (const pieces of jobs) {
      if (mine.signal.aborted) break;
      const from = pieces[0].from, to = pieces[pieces.length - 1].to, id = hash(pieces.map((q) => q.hash).join()) + from.toString(36) + Date.now().toString(36);
      const file: Rendered = { id, from, fps, w, h, pieces };
      const run = await runExport({ name: 'preview', format: 'h264', resolution: Math.min(1080, w, h), quality: 'high', mute: true, range: { from: from / fps, to: to / fps }, preview: file },
        (p) => progress((done + p * pieces.length) / total), edit, mine.signal);
      const job = await run.done;
      if (job.status !== 'done') { if (job.status === 'error') throw new Error(job.error ?? 'The preview could not be rendered'); break; }
      done += pieces.length;
      setFiles([file, ...rendered.get().files]);
    }
  } catch (err) {
    if (!mine.signal.aborted) throw err;
  } finally {
    stop = null;
    task.done();
    rendered.set({ progress: null });
  }
  return { ...range, made: done };
}
/** From a menu. */
export function askRender() {
  if (stop) { stopRender(); return; }
  renderPreview().then((r) => { if (!r.made && !stop) toast('This part is ready already'); }).catch((err) => toast((err as Error).message));
}
loadRendered();
