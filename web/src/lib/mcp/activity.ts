// What AI assistants are doing right now, for the "Claude is editing…" chip and
// the Settings → AI assistants log.

import { createStore, useStore } from '../store';

export interface ActivityEntry { at: number; client: string; tool: string; label: string; ok: boolean | null }

export interface Activity {
  /** The bridge to the MCP server is up. */
  linked: boolean;
  /** Edits running now (tool calls and background jobs). */
  busy: number;
  client: string;
  /** The latest edit, shown on the chip. */
  last: ActivityEntry | null;
  /** Progress of the current long task (0..1) or null. */
  progress: number | null;
  log: ActivityEntry[];
}

export const activity = createStore<Activity>({ linked: false, busy: 0, client: '', last: null, progress: null, log: [] });
export const useActivity = <U>(sel: (s: Activity) => U) => useStore(activity, sel);

/** An edit started; returns a function that marks it finished. */
export function beginEdit(client: string, tool: string, label: string): (ok: boolean) => void {
  const entry: ActivityEntry = { at: Date.now(), client, tool, label, ok: null };
  activity.set((s) => ({ busy: s.busy + 1, client, last: entry, progress: null, log: [entry, ...s.log].slice(0, 30) }));
  let done = false;
  return (ok) => {
    if (done) return;
    done = true;
    entry.ok = ok;
    activity.set((s) => ({ busy: Math.max(0, s.busy - 1), progress: s.busy <= 1 ? null : s.progress, last: s.last === entry ? { ...entry } : s.last, log: [...s.log] }));
  };
}

export const setProgress = (p: number | null) => activity.set({ progress: p });
