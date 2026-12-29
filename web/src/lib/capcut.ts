// Bring in a CapCut project: its files are copied into the media folder and the
// timeline becomes a new saved project (capcut-convert.ts). CapCut's own
// folder is only read, and the open edit isn't touched.

import { refreshMedia } from './editor';
import { withTask } from './busy';
import { convertDraft } from './capcut-convert';
import { BUNDLED, fontValue, isInstalled } from './fonts';
import { DEFAULT_PARAMS } from './grade';
import { saveNewProject } from './new-project';

export interface CapcutProject { folder: string; app: string; name: string; duration: number; modified: number; locked: boolean }
export interface CapcutResult { project: string; clips: number; missing: string[]; left: string[]; check: string[] }
interface Draft { name: string; draft: unknown; files: { path: string; name: string; size: number; missing: boolean }[] }

async function call<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `Request failed (${res.status})`);
  return out as T;
}

export const capcutProjects = () => call<CapcutProject[]>('/api/capcut');

const bundled = new Map(BUNDLED.map((f) => [f.name.toLowerCase(), f.name]));
const font = (family: string) => { const own = bundled.get(family.toLowerCase()); return own ? fontValue(own) : isInstalled(family) ? fontValue(family) : null; };

/** Copy the files and save the project. Null when `stopped` says so between two files. */
export function importCapcut(folder: string, report: (p: number, label: string) => void = () => {}, stopped: () => boolean = () => false): Promise<CapcutResult | null> {
  return withTask('Importing from CapCut', async (progress) => {
    const { name, draft, files } = await call<Draft>('/api/capcut/read', { folder });
    const total = files.reduce((a, f) => a + f.size, 0) || 1, names = new Map<string, string>(), missing: string[] = [];
    let done = 0;
    for (const f of files) {
      if (stopped()) return null;
      report(done / total, f.name); progress(done / total);
      try {
        if (f.missing) throw new Error('missing');
        names.set(f.path, (await call<{ name: string }>('/api/capcut/file', { folder, path: f.path })).name);
      } catch (e) {
        if (!f.missing && /disk|space/i.test((e as Error).message)) throw e;
        missing.push(f.name);
      }
      done += f.size;
    }
    if (stopped()) return null;
    report(1, 'Building the timeline');
    const have = new Set((await refreshMedia()).map((m) => m.name)); // a damaged file isn't listed
    const known = new Set([...names.values()].filter((n) => have.has(n)));
    const lost = new Map(files.map((f) => [f.path, f.name]));
    const { project, left, check } = convertDraft(draft, name, { media: (p) => names.get(p) ?? lost.get(p) ?? p.split(/[\\/]/).pop()!, known, font });
    if (!project.clips.length && !project.offline?.length) throw new Error('This CapCut project has nothing on its timeline that can be brought in');
    const saved = await saveNewProject(name, project, DEFAULT_PARAMS);
    return { project: saved.name, clips: project.clips.length, missing, left, check };
  });
}
