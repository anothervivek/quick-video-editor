// Export queue: exports run one after another in the background while you keep
// editing. Each item renders the edit as it was when it was queued (a snapshot),
// with its own offscreen Renderer, so the preview keeps working.

import { api } from './api';
import { toast } from './editor';
import { createStore, useStore } from './store';
import { AudioFormat, ExportRun, ExportSnapshot, OutputOptions, audioClips, runExport, snapshotEdit } from './exporter';

export type QueueStatus = 'queued' | 'running' | 'done' | 'error' | 'canceled';

export interface QueueItem {
  id: string;
  name: string;
  /** Preset or format label, e.g. "Vertical 9:16 · 1080×1920". */
  detail: string;
  opts: OutputOptions;
  snap: ExportSnapshot;
  status: QueueStatus;
  progress: number;
  label: string;
  fileName?: string;
  error?: string;
  /** YouTube chapters text, written next to the video when it is done. */
  chapters?: string;
  chaptersFile?: string;
  queuedAt: number;
}

export const queue = createStore<{ items: QueueItem[] }>({ items: [] });
export const useQueue = <U>(sel: (s: { items: QueueItem[] }) => U) => useStore(queue, sel);

let current: { id: string; run: ExportRun | null; stop: AbortController } | null = null;

function patch(id: string, p: Partial<QueueItem>) {
  queue.set((s) => ({ items: s.items.map((it) => (it.id === id ? { ...it, ...p } : it)) }));
}

/** Add an export to the queue (the edit is captured now). Returns its id. */
export function enqueueExport(opts: OutputOptions, detail: string, extra: { chapters?: string; snap?: ExportSnapshot } = {}): string {
  const id = Math.random().toString(36).slice(2, 10);
  const item: QueueItem = {
    id, name: opts.name, detail, opts, snap: extra.snap ?? snapshotEdit(), status: 'queued', progress: 0, label: 'Waiting', queuedAt: Date.now(),
    ...(extra.chapters ? { chapters: extra.chapters } : {}),
  };
  queue.set((s) => ({ items: [...s.items, item] }));
  pump();
  return id;
}

/**
 * Audio stems: one audio file per track that has sound ("Name - Dialogue.wav",
 * "Name - Music.wav" ...), each with that track's clips only, for mixing elsewhere.
 * Returns the track names queued.
 */
export async function enqueueStems(o: { name: string; format: AudioFormat; range?: { from: number; to: number } }): Promise<string[]> {
  const snap = snapshotEdit();
  const queued: string[] = [];
  for (const t of snap.project.tracks) {
    if (t.type === 'text') continue;
    const part: ExportSnapshot = { ...snap, project: { ...snap.project, clips: snap.project.clips.filter((c) => c.track === t.id) } };
    if (!(await audioClips(part, o.range)).length) continue;
    const name = `${o.name} - ${t.name}`;
    enqueueExport({ name, format: o.format, resolution: 'source', quality: 'high', mute: false, range: o.range }, `Stem · ${t.name} · ${o.format.toUpperCase()}`, { snap: part });
    queued.push(t.name);
  }
  return queued;
}

async function pump() {
  if (current) return;
  const next = queue.get().items.find((it) => it.status === 'queued');
  if (!next) return;
  current = { id: next.id, run: null, stop: new AbortController() };
  patch(next.id, { status: 'running', label: 'Starting', progress: 0 });
  try {
    let last = 0;
    const run = await runExport(next.opts, (p, label) => {
      const now = performance.now();
      if (now - last < 150 && p < 1) return; // keep store updates light while editing
      last = now;
      patch(next.id, { progress: p, label });
    }, next.snap, current.stop.signal);
    current.run = run;
    patch(next.id, { fileName: run.job.fileName });
    const job = await run.done;
    if (job.status === 'done') {
      let chaptersFile: string | undefined;
      if (next.chapters) {
        const base = job.fileName.replace(/\.[^.]+$/, '') + ' chapters';
        chaptersFile = await fetch(`/api/export-text?name=${encodeURIComponent(base)}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: next.chapters })
          .then((r) => r.json()).then((j) => j.fileName as string).catch(() => undefined);
      }
      patch(next.id, { status: 'done', progress: 1, label: 'Done', fileName: job.fileName, chaptersFile });
      toast(`Exported “${job.fileName}”`);
    } else {
      patch(next.id, { status: job.status === 'canceled' ? 'canceled' : 'error', error: job.error ?? undefined, label: job.status === 'canceled' ? 'Canceled' : 'Failed' });
      if (job.status === 'error') toast(`Export failed: ${job.error ?? 'unknown error'}`);
    }
  } catch (err) {
    const canceled = current?.stop.signal.aborted;
    patch(next.id, { status: canceled ? 'canceled' : 'error', error: canceled ? undefined : (err as Error).message, label: canceled ? 'Canceled' : 'Failed' });
    if (!canceled) toast(`Export failed: ${(err as Error).message}`);
  } finally {
    // Free the snapshot of a finished item (it can hold a large project).
    queue.set((s) => ({ items: s.items.map((it) => (it.id === next.id ? { ...it, snap: { ...it.snap, media: [] } } : it)) }));
    current = null;
    pump();
  }
}

export function cancelExport(id: string) {
  const it = queue.get().items.find((x) => x.id === id);
  if (!it) return;
  if (it.status === 'queued') { patch(id, { status: 'canceled', label: 'Canceled' }); return; }
  if (it.status === 'running' && current?.id === id) {
    current.stop.abort();
    patch(id, { label: 'Canceling' });
  }
}

// Closing or reloading the page stops the export it was drawing (and removes the half-written file).
window.addEventListener('pagehide', () => {
  if (current?.run) navigator.sendBeacon(`/api/export/${current.run.job.id}/cancel`);
});

export function clearFinished() {
  queue.set((s) => ({ items: s.items.filter((it) => it.status === 'queued' || it.status === 'running') }));
}

export function removeItem(id: string) {
  queue.set((s) => ({ items: s.items.filter((it) => it.id !== id || it.status === 'running' || it.status === 'queued') }));
}

export const revealExport = (file: string) => api.reveal('exports', file);
export const openExport = (file: string) => fetch('/api/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: 'exports', file }) });
