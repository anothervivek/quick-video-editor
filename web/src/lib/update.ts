// The app's own updates: what server/update.js found, and the steps to install it.

import { toast } from './editor';
import { queue } from './exportQueue';
import { createStore, useStore } from './store';

export interface UpdateState { current: string; latest: string | null; newer: boolean; notes: string; url: string; size: number; phase: 'idle' | 'downloading' | 'ready' | 'installing'; progress: number; error: string | null }
export const update = createStore<{ info: UpdateState | null; open: boolean; checking: boolean }>({ info: null, open: false, checking: false });
export const useUpdate = () => useStore(update, (s) => s);

async function call<T = UpdateState>(url: string, method = 'GET'): Promise<T> {
  const res = await fetch(url, { method });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body as T;
}

/** Look now, and show the result if there is a new version. */
export async function checkForUpdates(): Promise<UpdateState> {
  update.set({ checking: true });
  try {
    const info = await call('/api/update?check=1');
    update.set({ info, open: info.newer });
    return info;
  } finally { update.set({ checking: false }); }
}

/** From the app's menu: always answers. */
export async function checkFromMenu() {
  try {
    const i = await checkForUpdates();
    if (!i.newer) toast(i.error ? `Couldn’t check for updates: ${i.error}` : `You’re up to date (${i.current})`);
  } catch (e) { toast((e as Error).message); }
}

/** A quiet look shortly after the start, then twice a day (the server decides if it is time). */
export function watchForUpdates(): () => void {
  const quiet = () => { if (update.get().info?.phase === 'downloading') return; call('/api/update').then((info) => update.set({ info })).catch(() => {}); };
  const a = window.setTimeout(quiet, 6000), b = window.setInterval(quiet, 6 * 3600_000);
  return () => { clearTimeout(a); clearInterval(b); };
}

export async function downloadUpdate() {
  try {
    let info = await call('/api/update/download', 'POST');
    update.set({ info });
    while (info.phase === 'downloading') {
      await new Promise((r) => setTimeout(r, 400));
      info = await call('/api/update');
      update.set({ info });
    }
  } catch (e) { update.set((s) => ({ info: s.info && { ...s.info, error: (e as Error).message } })); }
}

export const exporting = () => queue.get().items.some((i) => i.status === 'queued' || i.status === 'running');

export async function installUpdate() {
  if (exporting()) return toast('An export is running. Install the update when it’s done');
  update.set((s) => ({ info: s.info && { ...s.info, phase: 'installing' } }));
  try {
    const r = await call<{ manual?: boolean }>('/api/update/install', 'POST');
    if (!r.manual) return;
    update.set({ open: false });
    toast('The new version is open: put it in Applications in place of this one');
    update.set((s) => ({ info: s.info && { ...s.info, phase: 'ready' } }));
  } catch (e) { update.set((s) => ({ info: s.info && { ...s.info, phase: 'ready', error: (e as Error).message } })); }
}
