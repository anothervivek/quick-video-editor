// Saves a project made by the app (a short, an imported one) as its own file,
// without touching the edit that is open.

import type { GradeParams } from './grade';
import { type Project, projectDuration } from './project';

const clean = (s: string) => s.replace(/[/\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.+$/, '').slice(0, 80);

/** Under this name, or the next free one ("Name 2"). Returns the saved project. */
export async function saveNewProject(base: string, p: Project, params: GradeParams): Promise<Project & { name: string }> {
  const have = new Set(((await fetch('/api/projects').then((r) => r.json())) as { name: string }[]).map((x) => x.name.toLowerCase()));
  const want = clean(base) || 'Project';
  let name = want;
  for (let i = 2; have.has(name.toLowerCase()); i++) name = `${want} ${i}`;
  const project = { ...p, name }, duration = projectDuration(project);
  const meta = { duration, w: project.canvas.w, h: project.canvas.h, clips: project.clips.length };
  const url = `/api/projects/${encodeURIComponent(name)}`;
  const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, params, meta }) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Could not save the project');
  // Its picture on the home screen (the first clip's stands in if this fails).
  if (project.clips.some((c) => c.kind !== 'audio')) import('../components/viewer/snapshot').then(async ({ renderFrame }) => fetch(`${url}/thumb`, { method: 'PUT', body: await renderFrame({ project, t: Math.min(1, duration / 2), maxSide: 480, type: 'image/jpeg', quality: 0.82 }) })).catch(() => {});
  return project;
}
