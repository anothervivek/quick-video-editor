// Relink missing media: when a project references files that are gone (moved,
// renamed, deleted), its clips are kept offline (project.offline, see sortOffline
// in project.ts). Here we find candidates (by name and duration) in the media
// library or in a folder the user picks, and bring the clips back.

import { MediaItem, uploadFile } from '../api';
import { editor, labelNext, refreshMedia, setProject, toast } from '../editor';
import { Clip, Project, Track, clipEnd, collides, insertTrack, newTrack, sortOffline, trackFor, remapped } from '../project';
import { createStore, useStore } from '../store';

export interface MissingMedia {
  name: string;
  clips: number;
  /** The file must be at least this long (s) for every clip's trim to fit. */
  minDur: number;
  kind: Clip['kind'];
}
export interface Candidate { file: string; media?: string; path?: string; duration: number; size: number; score: number; why: string }
export interface ScanResult { name: string; candidates: Candidate[] }

export const relinkUi = createStore<{ open: boolean }>({ open: false });
export const useRelinkUi = <U>(sel: (s: { open: boolean }) => U) => useStore(relinkUi, sel);
export const openRelink = () => relinkUi.set({ open: true });

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body as T;
}
const post = (url: string, body?: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });

/** The missing files of the open edit, with how many clips use each. */
export function missingMedia(p: Project = editor.get().project): MissingMedia[] {
  const by = new Map<string, MissingMedia>();
  for (const c of p.offline ?? []) {
    if (!c.media) continue;
    const m = by.get(c.media) ?? { name: c.media, clips: 0, minDur: 0, kind: c.kind };
    m.clips++;
    if (c.kind === 'video' || c.kind === 'audio') m.minDur = Math.max(m.minDur, c.out);
    by.set(c.media, m);
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The open edit after a fresh look at the media folder: a file can go missing (or
 * come back) while the app is open, and the list the app keeps would not show it.
 */
export async function recheckMedia(): Promise<Project> {
  const items = await refreshMedia();
  return sortOffline(editor.get().project, new Set(items.map((m) => m.name))).project;
}

/** Look for each missing file in `folder` (default: the media library). */
export async function scanMissing(folder?: string, missing = missingMedia()): Promise<ScanResult[]> {
  return json<ScanResult[]>(await post('/api/relink/scan', { names: missing.map((m) => ({ name: m.name, minDur: m.minDur })), folder }));
}

/** Native folder picker (desktop app). Null when canceled. */
export async function pickFolder(): Promise<string | null> {
  const r = await json<{ folder?: string; canceled?: boolean }>(await post('/api/relink/pick-folder'));
  return r.folder ?? null;
}

/**
 * Bring offline clips back, using `map` (missing file name -> media library name).
 * Clips return to their track (or a new one of the right type when it's gone or
 * the spot was taken since). One undo step. Returns how many clips came back.
 */
export function relinkMedia(map: Record<string, string>, items: MediaItem[] = editor.get().media): number {
  const p0 = editor.get().project;
  const want = (p0.offline ?? []).filter((c) => c.media && map[c.media]);
  if (!want.length) return 0;
  const byName = new Map(items.map((m) => [m.name, m]));
  let count = 0;
  labelNext(want.length > 1 ? `Relink ${Object.keys(map).length} media file${Object.keys(map).length > 1 ? 's' : ''}` : `Relink ${want[0].media}`);
  setProject((p) => {
    let proj: Project = p;
    const keep: Clip[] = [];
    const moved = new Map<string, string>(); // lost track id -> new track id
    for (const c of p.offline ?? []) {
      const to = c.media ? map[c.media] : undefined;
      const item = to ? byName.get(to) : undefined;
      if (!to || !item) { keep.push(c); continue; }
      let clip: Clip = { ...c, media: to };
      // A shorter file: trim the clip to what exists.
      if ((clip.kind === 'video' || clip.kind === 'audio') && !remapped(clip) && item.duration && clip.out > item.duration + 0.01) {
        clip = { ...clip, out: Math.max(clip.in + 0.05, item.duration) };
      }
      let track = proj.tracks.find((t) => t.id === clip.track) ? clip.track : moved.get(clip.track);
      if (!track || collides(proj, track, clip.start, clipEnd(clip), new Set())) {
        const type = trackFor(clip.kind);
        const free = proj.tracks.find((t) => t.type === type && !collides(proj, t.id, clip.start, clipEnd(clip), new Set()));
        if (free) track = free.id;
        else {
          const t: Track = newTrack(type, proj);
          proj = insertTrack(proj, t);
          track = t.id;
        }
        moved.set(c.track, track);
      }
      proj = { ...proj, clips: [...proj.clips, { ...clip, track }] };
      count++;
    }
    const { offline: _o, ...rest } = proj;
    return keep.length ? { ...rest, offline: keep } : rest;
  });
  if (count) toast(`Relinked ${count} clip${count > 1 ? 's' : ''}`);
  return count;
}

/** Use a file found by a folder scan for `missing`: it is linked into the media folder, then relinked. */
export async function relinkFromPath(missing: string, path: string): Promise<number> {
  const { name } = await json<{ name: string }>(await post('/api/relink/link', { path, as: missing }));
  const items = await refreshMedia();
  return relinkMedia({ [missing]: name }, items);
}

/** Use a file the user picked (any browser File) for `missing`: imported, then relinked. */
export async function relinkFromFile(missing: string, file: File): Promise<number> {
  const res = (await uploadFile(`/api/media/upload?name=${encodeURIComponent(file.name)}`, file, () => {})) as { name: string };
  const items = await refreshMedia();
  return relinkMedia({ [missing]: res.name }, items);
}

/**
 * Relink everything that has a confident match (same name, or a near-certain
 * name + length match) in `folder` or the library. Returns the clips relinked.
 */
export async function autoRelink(folder?: string): Promise<{ relinked: number; results: ScanResult[] }> {
  const results = await scanMissing(folder);
  const fromLib: Record<string, string> = {};
  let relinked = 0;
  for (const r of results) {
    const best = r.candidates[0];
    if (!best || best.score < 0.85) continue;
    if (best.media) fromLib[r.name] = best.media;
    else if (best.path) relinked += await relinkFromPath(r.name, best.path);
  }
  if (Object.keys(fromLib).length) relinked += relinkMedia(fromLib);
  return { relinked, results };
}
