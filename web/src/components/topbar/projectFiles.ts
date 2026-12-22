// Saved project files (<data>/projects/<name>.qve.json, see server/projects.js).
// The autosaved session is separate and keeps working as before.

import { applySaved, editor, pushHistory, toast } from '../../lib/editor';
import { DEFAULT_PARAMS } from '../../lib/grade';
import { EMPTY_PROJECT } from '../../lib/project';
import { createStore, useStore } from '../../lib/store';

export interface ProjectEntry { name: string; mtime: number; size: number }

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body as T;
}

const url = (name: string) => `/api/projects/${encodeURIComponent(name)}`;

/** The project object last written to (or read from) a file, to tell whether there are unsaved changes. */
export const files = createStore<{ saved: unknown; savedName: string | null }>({ saved: null, savedName: null });
export const useFiles = <U>(sel: (s: { saved: unknown; savedName: string | null }) => U) => useStore(files, sel);

export const listProjects = () => fetch('/api/projects').then((r) => json<ProjectEntry[]>(r));

export async function saveProjectAs(name: string) {
  const clean = name.trim();
  if (!clean) return;
  const s = editor.get();
  const project = { ...s.project, name: clean };
  if (s.project.name !== clean) editor.set({ project });
  const res = await json<{ name: string }>(await fetch(url(clean), {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, params: s.params }),
  }));
  files.set({ saved: editor.get().project, savedName: res.name });
  toast(`Saved "${res.name}"`);
}

export async function openProject(name: string) {
  const saved = await json<{ project?: unknown; params?: unknown }>(await fetch(url(name)));
  pushHistory();
  editor.set({ selection: [], cropping: null, selectedTransition: null });
  applySaved({ ...(saved as object), project: { ...(saved.project as object), name }, time: 0 } as Parameters<typeof applySaved>[0], editor.get().media);
  editor.set({ time: 0 });
  files.set({ saved: editor.get().project, savedName: name });
  toast(`Opened "${name}"`);
}

export async function deleteProject(name: string) {
  await json(await fetch(url(name), { method: 'DELETE' }));
}

/** Start an empty edit (one undo step). */
export function newProject() {
  pushHistory();
  editor.set({ project: EMPTY_PROJECT, params: DEFAULT_PARAMS, selection: [], time: 0, cropping: null, selectedTransition: null });
  files.set({ saved: editor.get().project, savedName: null });
}
