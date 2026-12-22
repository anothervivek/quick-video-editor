// Stabilization jobs. Every video clip with stabilize on needs a steadied copy
// of its media, rendered by the server (server/stabilize.js). This module
// starts those renders, polls their progress into editor.stab, and tells the
// engine which file to play.

import { api, StabStatus } from './api';
import { editor, toast } from './editor';
import { Clip, StabLevel } from './project';

export const stabKey = (media: string, level: StabLevel) => `${media}|${level}`;

const polling = new Set<string>();

function setStatus(key: string, status: StabStatus) {
  editor.set((s) => ({ stab: { ...s.stab, [key]: status } }));
}

async function poll(media: string, level: StabLevel) {
  const key = stabKey(media, level);
  if (polling.has(key)) return;
  polling.add(key);
  try {
    let status = await api.stabStart(media, level);
    setStatus(key, status);
    while (status.state === 'running') {
      await new Promise((r) => setTimeout(r, 700));
      status = await api.stabStatus(media, level);
      setStatus(key, status);
    }
    if (status.state === 'error') toast(`Couldn't stabilize ${media}`);
  } catch (err) {
    setStatus(key, { state: 'error', progress: 0, error: (err as Error).message });
  } finally {
    polling.delete(key);
  }
}

/** Start (or resume watching) the render a clip needs. */
export function ensureStab(c: Clip) {
  if (c.kind !== 'video' || !c.media || c.stabilize === 'off') return;
  const key = stabKey(c.media, c.stabilize);
  const st = editor.get().stab[key];
  if (st?.state === 'done' || st?.state === 'error') return;
  poll(c.media, c.stabilize);
}

/** Try a failed render again. */
export function retryStab(c: Clip) {
  if (!c.media || c.stabilize === 'off') return;
  editor.set((s) => {
    const stab = { ...s.stab };
    delete stab[stabKey(c.media!, c.stabilize)];
    return { stab };
  });
  ensureStab(c);
}

/** Status of the clip's stabilization, or null when it is off. */
export function stabOf(c: Clip, stab: Record<string, StabStatus>): StabStatus | null {
  if (c.kind !== 'video' || !c.media || c.stabilize === 'off') return null;
  return stab[stabKey(c.media, c.stabilize)] ?? { state: 'running', progress: 0 };
}

/** URL of the steadied copy to play, or null to play the original. */
export function stabUrl(c: Clip): string | null {
  const st = stabOf(c, editor.get().stab);
  return st?.state === 'done' && st.url ? st.url : null;
}

/** Clips whose stabilization hasn't finished (export must wait for them). */
export function pendingStab(clips: Clip[], stab: Record<string, StabStatus>): Clip[] {
  return clips.filter((c) => { const st = stabOf(c, stab); return st !== null && st.state !== 'done'; });
}

// Whenever the edit changes (new setting, undo, a restored session), make sure
// every stabilized clip has its render going.
let lastClips: Clip[] | null = null;
editor.subscribe(() => {
  const clips = editor.get().project.clips;
  if (clips === lastClips) return;
  lastClips = clips;
  for (const c of clips) ensureStab(c);
});
