// Reversed copies of media for reversed clips (rendered by server/reverse.js).
// Same pattern as stabilize.ts: start the render when a clip needs it, poll
// its progress into editor.rev, and give the engine the file once it's ready.

import { api, StabStatus } from './api';
import { editor, toast } from './editor';
import { Clip } from './project';

const polling = new Set<string>();

function setStatus(media: string, status: StabStatus) {
  editor.set((s) => ({ rev: { ...s.rev, [media]: status } }));
}

async function poll(media: string) {
  if (polling.has(media)) return;
  polling.add(media);
  try {
    let status = await api.revStart(media);
    setStatus(media, status);
    while (status.state === 'running') {
      await new Promise((r) => setTimeout(r, 700));
      status = await api.revStatus(media);
      setStatus(media, status);
    }
    if (status.state === 'error') toast(`Couldn't reverse ${media}`);
  } catch (err) {
    setStatus(media, { state: 'error', progress: 0, error: (err as Error).message });
  } finally {
    polling.delete(media);
  }
}

export function ensureReverse(c: Clip) {
  if (!c.reverse || !c.media || (c.kind !== 'video' && c.kind !== 'audio')) return;
  const st = editor.get().rev[c.media];
  if (st?.state === 'done' || st?.state === 'error') return;
  poll(c.media);
}

export function revOf(c: Clip, rev: Record<string, StabStatus>): StabStatus | null {
  if (!c.reverse || !c.media) return null;
  return rev[c.media] ?? { state: 'running', progress: 0 };
}

export function revUrl(c: Clip): string | null {
  const st = revOf(c, editor.get().rev);
  return st?.state === 'done' && st.url ? st.url : null;
}

export function pendingReverse(clips: Clip[], rev: Record<string, StabStatus>): Clip[] {
  return clips.filter((c) => { const st = revOf(c, rev); return st !== null && st.state !== 'done'; });
}

let lastClips: Clip[] | null = null;
editor.subscribe(() => {
  const clips = editor.get().project.clips;
  if (clips === lastClips) return;
  lastClips = clips;
  for (const c of clips) ensureReverse(c);
});
