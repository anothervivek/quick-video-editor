// AI enlargement of a clip: the server makes a file twice as large
// (server/upscale.js), and the clip then plays that one. One undo step.

import type { MediaItem } from '../api';
import { addToProject, editor, refreshMedia, setProject, toast } from '../editor';
import { Clip, remapped } from '../project';
import { sourceSpan } from '../anim';
import { slipTime } from '../time-remap';
import { startTask } from '../busy';
import { createStore, useStore } from '../store';

interface Job { id: string; state: 'running' | 'done' | 'error' | 'canceled'; progress: number; left: number | null; offset: number; item?: MediaItem; error?: string | null }
export const upscaling = createStore<{ clip: string | null; job: Job | null }>({ clip: null, job: null });
export const useUpscaling = () => useStore(upscaling, (s) => s);

const LONGEST = 2048; // as the server has it
/** Why a clip can't be enlarged, or null. */
export function upscaleIssue(c: Clip): string | null {
  const m = editor.get().media.find((x) => x.name === c.media);
  if (!m || (c.kind !== 'video' && c.kind !== 'image')) return 'Only videos and photos can be enlarged';
  if (c.mc) return 'Multicam clips can\'t be enlarged';
  if (m.hdr) return 'HDR videos can\'t be enlarged yet';
  if (Math.max(m.width, m.height) > LONGEST) return `${m.width}×${m.height} is large enough already`;
  return null;
}

async function call(url: string, init?: RequestInit): Promise<Job> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

export function cancelUpscale() {
  const { job } = upscaling.get();
  if (job?.state === 'running') fetch(`/api/upscale/${job.id}`, { method: 'DELETE' }).catch(() => {});
  upscaling.set({ clip: null, job: null });
}

/** Enlarge a clip's picture and put it in its place. Resolves with the new file, or null when canceled. */
export async function upscaleClip(id: string, report: (p: number, left: number | null) => void = () => {}): Promise<MediaItem | null> {
  const c = editor.get().project.clips.find((x) => x.id === id);
  if (!c?.media) throw new Error('Choose a video or photo first');
  const issue = upscaleIssue(c);
  if (issue) throw new Error(issue);
  const ids = new Set(editor.get().project.clips.map((x) => x.id));
  const task = startTask('Enlarging with AI', 0);
  try {
    let job = await call(`/api/media/${encodeURIComponent(c.media)}/upscale`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ in: sourceSpan(c).from, out: sourceSpan(c).to }) });
    upscaling.set({ clip: id, job });
    while (job.state === 'running') {
      await new Promise((r) => setTimeout(r, 500));
      if (upscaling.get().job?.id !== job.id) return null; // canceled
      job = await call(`/api/upscale/${job.id}`);
      if (upscaling.get().job?.id !== job.id) return null;
      upscaling.set({ job });
      task.update(job.progress);
      report(job.progress, job.left);
    }
    if (job.state !== 'done' || !job.item) throw new Error(job.error || 'The clip could not be enlarged');
    const item = (await refreshMedia()).find((m) => m.name === job.item!.name) ?? job.item;
    // The clip may have been cut or trimmed meanwhile: its pieces follow, as far as the new file reaches.
    const end = job.offset + (item.duration || 0), near = 1 / (item.fps || 30);
    const fits = (x: Clip) => x.media === c.media && (x.id === id || !ids.has(x.id)) && (x.kind === 'image' || (sourceSpan(x).from >= job.offset - 1e-3 && sourceSpan(x).to <= end + near));
    const n = editor.get().project.clips.filter(fits).length;
    if (n) {
      setProject((p) => ({ ...p, clips: p.clips.map((x) => (!fits(x) ? x : x.kind === 'image' ? { ...x, media: item.name } : remapped(x) ? { ...slipTime(x, -job.offset), media: item.name } : { ...x, media: item.name, in: Math.max(0, x.in - job.offset), out: Math.min(item.duration || Infinity, x.out - job.offset) })) }));
    }
    addToProject([item.name]);
    toast(n ? `Enlarged to ${item.width}×${item.height}` : `${item.name} is in your media; the clip was changed meanwhile`);
    return item;
  } finally {
    task.done();
    if (upscaling.get().clip === id) upscaling.set({ clip: null, job: null });
  }
}
