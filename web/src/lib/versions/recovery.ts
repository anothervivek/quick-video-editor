// Crash recovery: if the last run ended without quitting normally (crash, force
// quit, power loss), offer the last autosave on launch. The autosaved session
// is already loaded by then; the dialog lets you keep it, look at earlier
// versions or start empty (the recovered edit stays in the version history).

import { editor } from '../editor';
import { projectDuration } from '../project';
import { createStore, useStore } from '../store';
import { snapshotNow, versions, listVersions } from './versions';
import { newProject } from '../../components/topbar/projectFiles';

export interface RecoveryInfo { unclean: boolean; startedAt: number | null; session: { savedAt: number; clips: number; duration: number; name: string | null } | null }

export const recovery = createStore<{ info: RecoveryInfo | null }>({ info: null });
export const useRecovery = <U>(sel: (s: { info: RecoveryInfo | null }) => U) => useStore(recovery, sel);

/** Ask the server whether the last run ended unexpectedly; opens the dialog if so. */
export async function checkRecovery(): Promise<RecoveryInfo | null> {
  const info = await fetch('/api/recovery').then((r) => r.json() as Promise<RecoveryInfo>).catch(() => null);
  if (info?.unclean) {
    // Fill in what is loaded now (the autosave the app restored).
    const p = editor.get().project;
    const session = info.session ?? { savedAt: Date.now(), clips: p.clips.length, duration: projectDuration(p), name: p.name ?? null };
    recovery.set({ info: { ...info, session } });
    // Keep it in the history whatever the user chooses.
    if (p.clips.length) snapshotNow('recovered', 'Recovered after the app quit unexpectedly').catch(() => {});
  }
  return info;
}

const dismiss = () => {
  recovery.set({ info: null });
  fetch('/api/recovery/dismiss', { method: 'POST' }).catch(() => {});
};

/** Keep the recovered edit. */
export const keepRecovered = () => dismiss();

/** Start an empty project instead (the recovered edit stays in Versions). */
export function startFresh() {
  dismiss();
  newProject();
}

/** Open the Versions panel to pick an earlier version. */
export function browseVersions() {
  dismiss();
  versions.set({ open: true });
  listVersions().catch(() => {});
}
