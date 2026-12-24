// Everything the app is working on, in one list for the top bar's "Working"
// chip: tasks registered here (startTask / withTask / useBusyTask) plus the
// long jobs that already keep their own status (transcription, stabilizing,
// reversing, preview copies, smooth slow motion, audio processing, tracking,
// reframing, an assistant editing).

import { useEffect, useRef } from 'react';
import { createStore, useStore } from './store';
import { useEditor } from './editor';
import { transcriptStore } from './transcript/transcript';
import { trackState } from './ai/tracking';
import { reframeState } from './ai/reframe';
import { proxies } from './proxy';
import { smoothStore } from './ai/smooth';
import { activity } from './mcp/activity';
import { multicamStore } from './multicam/multicam';
import { picking } from './ai/cutout';
import { onFxProgress, runningFx } from './audiofx';

export interface Task { id: string; label: string; progress: number | null }

export const busy = createStore<{ tasks: Record<string, Task> }>({ tasks: {} });
let seq = 0;

/** Register work; call done() when it ends (also on errors). */
export function startTask(label: string, progress: number | null = null) {
  const id = 't' + ++seq;
  busy.set((s) => ({ tasks: { ...s.tasks, [id]: { id, label, progress } } }));
  return {
    update(p: number | null, l?: string) {
      busy.set((s) => (s.tasks[id] ? { tasks: { ...s.tasks, [id]: { id, label: l ?? s.tasks[id].label, progress: p } } } : s));
    },
    done() {
      busy.set((s) => { const tasks = { ...s.tasks }; delete tasks[id]; return { tasks }; });
    },
  };
}

/** Run fn as a task: it shows in the Working chip until it settles. */
export async function withTask<T>(label: string, fn: (progress: (p: number | null, label?: string) => void) => Promise<T>): Promise<T> {
  const t = startTask(label);
  try { return await fn((p, l) => t.update(p, l)); } finally { t.done(); }
}

/** Show a task while `label` is set (for components with their own busy state). */
export function useBusyTask(label: string | null | false | undefined, progress: number | null = null) {
  const ref = useRef<ReturnType<typeof startTask> | null>(null);
  useEffect(() => {
    if (!label) return;
    ref.current = startTask(label, progress);
    return () => { ref.current?.done(); ref.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [label]);
  useEffect(() => { ref.current?.update(progress); }, [progress]);
}

const fxTick = createStore<{ n: number }>({ n: 0 });
onFxProgress(() => fxTick.set((s) => ({ n: s.n + 1 })));

const short = (name: string) => (name.length > 22 ? name.slice(0, 20) + '…' : name);
const running = <T extends { state: string; progress: number }>(m: Record<string, T>) => Object.entries(m).filter(([, v]) => v.state === 'running');

/** All current work, newest registered tasks last. */
export function useWork(): Task[] {
  const tasks = useStore(busy, (s) => s.tasks);
  const tjob = useStore(transcriptStore, (s) => s.job);
  const track = useStore(trackState, (s) => s);
  const reframe = useStore(reframeState, (s) => s);
  const prox = useStore(proxies, (s) => s.status);
  const smooth = useStore(smoothStore, (s) => s.map);
  const ai = useStore(activity, (s) => s);
  const mc = useStore(multicamStore, (s) => s.busy);
  const pick = useStore(picking, (s) => s.busy);
  useStore(fxTick, (s) => s.n);
  const stab = useEditor((s) => s.stab);
  const rev = useEditor((s) => s.rev);
  const uploads = useEditor((s) => s.uploads);

  const out: Task[] = [];
  if (ai.busy > 0) out.push({ id: 'ai', label: `${ai.client || 'Assistant'} is editing`, progress: ai.progress });
  if (tjob) out.push({ id: 'tr', label: tjob.label?.includes(tjob.media) ? tjob.label : `${tjob.label || 'Transcribing'} · ${short(tjob.media)}`, progress: tjob.progress });
  if (track.phase && !track.error) out.push({ id: 'track', label: 'Tracking motion', progress: track.progress });
  if (reframe.running) out.push({ id: 'reframe', label: reframe.label || 'Reframing', progress: reframe.progress });
  for (const [k, v] of running(stab)) out.push({ id: 'stab' + k, label: `${v.phase === 'analyze' ? 'Analyzing shake' : 'Stabilizing'} · ${short(k.split('|')[0])}`, progress: v.progress });
  for (const [k, v] of running(rev)) out.push({ id: 'rev' + k, label: `Reversing · ${short(k)}`, progress: v.progress });
  for (const [k, v] of running(prox)) out.push({ id: 'px' + k, label: `Optimizing for playback · ${short(k)}`, progress: v.progress });
  for (const [k, v] of running(smooth)) out.push({ id: 'sm' + k, label: 'Smooth slow motion', progress: v.progress });
  for (const f of runningFx()) out.push({ id: 'fx' + f.key, label: `Processing audio · ${short(f.media)}`, progress: f.progress });
  for (const u of uploads) out.push({ id: 'up' + u.name, label: `Importing · ${short(u.name)}`, progress: u.progress });
  if (mc) out.push({ id: 'mc', label: 'Syncing angles', progress: null });
  if (pick) out.push({ id: 'pick', label: 'Finding the object', progress: null });
  out.push(...Object.values(tasks));
  return out;
}
