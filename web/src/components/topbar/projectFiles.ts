// Saved project files (<data>/projects/<name>.qve.json, see server/projects.js).
// The autosaved session is separate and keeps working as before.

import { useEffect } from 'react';
import { applySaved, editor, pushHistory, refreshMedia, rootProject, toast } from '../../lib/editor';
import { DEFAULT_PARAMS } from '../../lib/grade';
import { DEFAULT_CANVAS, EMPTY_PROJECT, Project, canvasFor, projectDuration } from '../../lib/project';
import { createStore, useStore } from '../../lib/store';
import { settings } from '../../lib/settings';
import { renderFrame } from '../viewer/snapshot';
import { hasPicture } from '../../lib/exporter';

export interface ProjectEntry {
  name: string;
  mtime: number;
  size: number;
  duration?: number;
  w?: number;
  h?: number;
  clips?: number;
  thumb?: number; // thumbnail mtime (0 = none)
  firstMedia?: string | null;
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body as T;
}

const url = (name: string) => `/api/projects/${encodeURIComponent(name)}`;
export const projectThumbUrl = (p: ProjectEntry) => `${url(p.name)}/thumb?v=${p.thumb}`;

/** The project object last written to (or read from) a file, to tell whether there are unsaved changes. */
export const files = createStore<{ saved: unknown; savedName: string | null }>({ saved: null, savedName: null });
export const useFiles = <U>(sel: (s: { saved: unknown; savedName: string | null }) => U) => useStore(files, sel);

export const listProjects = () => fetch('/api/projects').then((r) => json<ProjectEntry[]>(r));

/** A small JPEG of the frame under the playhead, as the project's thumbnail (best effort). */
async function saveThumbnail(name: string) {
  try {
    const p = editor.get().project;
    if (!p.clips.some((c) => c.kind !== 'audio') || !hasPicture(editor.get().time)) return;
    const png = await renderFrame();
    const bmp = await createImageBitmap(png);
    const k = Math.min(1, 480 / Math.max(bmp.width, bmp.height));
    const cv = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
    cv.getContext('2d')!.drawImage(bmp, 0, 0, cv.width, cv.height);
    const jpg = await cv.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
    await fetch(`${url(name)}/thumb`, { method: 'PUT', body: jpg });
  } catch { /* the home screen falls back to the first clip's picture */ }
}

export async function saveProjectAs(name: string, { quiet = false } = {}) {
  const clean = name.trim();
  if (!clean) return;
  const s = editor.get();
  if (s.project.name !== clean) editor.set({ project: { ...s.project, name: clean } });
  const project = { ...rootProject(s.project), name: clean };
  const meta = { duration: projectDuration(project), w: project.canvas.w, h: project.canvas.h, clips: project.clips.length };
  const res = await json<{ name: string }>(await fetch(url(clean), {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, params: s.params, meta }),
  }));
  files.set({ saved: editor.get().project, savedName: res.name });
  if (!quiet) toast(`Saved “${res.name}”`);
  saveThumbnail(res.name);
}

export async function openProject(name: string) {
  const saved = await json<{ project?: unknown; params?: unknown }>(await fetch(url(name)));
  // Files put in the media folder since the last look would count as missing.
  const media = await refreshMedia().catch(() => editor.get().media);
  pushHistory();
  editor.set({ selection: [], cropping: null, selectedTransition: null });
  applySaved({ ...(saved as object), project: { ...(saved.project as object), name }, time: 0 } as Parameters<typeof applySaved>[0], media);
  editor.set({ time: 0 });
  files.set({ saved: editor.get().project, savedName: name });
  toast(`Opened “${name}”`);
}

/** Moves the project file (and its thumbnail) to the Trash. */
export async function deleteProject(name: string) {
  await json(await fetch(url(name), { method: 'DELETE' }));
  if (files.get().savedName === name) files.set({ savedName: null, saved: null });
}

export async function renameProject(name: string, to: string) {
  const res = await json<{ name: string }>(await fetch(`${url(name)}/rename`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to }),
  }));
  // The open edit is this project: follow the new name.
  if (files.get().savedName === name) {
    editor.set((s) => ({ project: { ...s.project, name: res.name } }));
    files.set({ savedName: res.name, saved: editor.get().project });
  }
  return res.name;
}

export async function duplicateProject(name: string) {
  return (await json<{ name: string }>(await fetch(`${url(name)}/duplicate`, { method: 'POST' }))).name;
}

/** Canvas for a new project: the chosen aspect (fixed), or the default from Settings. */
function newCanvas(aspect?: string) {
  const s = settings.get();
  const a = aspect ?? s.defaultAspect;
  const size = canvasFor(a, 1080);
  // A 16:9 default follows the first clip's size, as before; any explicit choice stays.
  return { ...DEFAULT_CANVAS, ...size, fps: s.defaultFps || 30, auto: !aspect && a === '16:9' };
}

/** Start an empty edit (one undo step). */
export function newProject(aspect?: string) {
  pushHistory();
  const project: Project = { ...EMPTY_PROJECT, media: [], canvas: newCanvas(aspect) };
  editor.set({ project, params: DEFAULT_PARAMS, selection: [], time: 0, cropping: null, selectedTransition: null });
  files.set({ saved: editor.get().project, savedName: null });
}

/** Settings → "Also save the project file every N minutes" (only for projects saved under a name). */
export function useProjectAutosave() {
  useEffect(() => {
    let timer = 0;
    const arm = () => {
      clearInterval(timer);
      const min = settings.get().autosaveMinutes;
      if (!min) return;
      timer = window.setInterval(() => {
        const { savedName, saved } = files.get();
        const p = editor.get().project;
        if (savedName && saved !== p && p.name === savedName) saveProjectAs(savedName, { quiet: true }).catch(() => {});
      }, min * 60_000);
    };
    arm();
    let last = settings.get().autosaveMinutes;
    const unsub = settings.subscribe(() => { if (settings.get().autosaveMinutes !== last) { last = settings.get().autosaveMinutes; arm(); } });
    return () => { clearInterval(timer); unsub(); };
  }, []);
}
