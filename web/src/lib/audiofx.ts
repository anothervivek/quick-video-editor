// Processed sound for the preview (rendered by server/audiofx.js): a clip with
// noise reduction or a voice effect plays a copy of its audio with the same
// filters the export uses. Until the copy is ready the original sound plays.

import { api, StabStatus } from './api';
import { editor } from './editor';
import { Clip } from './project';

const status = new Map<string, StabStatus>();
const polling = new Set<string>();

/** The query naming the processed copy a clip needs, or null if it plays its own sound. */
function queryFor(c: Clip, reversed: boolean): string | null {
  if (!c.media || (c.kind !== 'video' && c.kind !== 'audio')) return null;
  const a = c.audio;
  const voice = a?.voice && a.voice !== 'none' ? a.voice : '';
  if (!a?.denoise && !voice) return null;
  return `denoise=${a.denoise ? 1 : 0}&voice=${encodeURIComponent(voice || 'none')}&reverse=${reversed ? 1 : 0}`;
}

async function poll(media: string, q: string) {
  const key = media + '?' + q;
  if (polling.has(key)) return;
  polling.add(key);
  try {
    let st = await api.afxStart(media, q);
    status.set(key, st);
    while (st.state === 'running') {
      await new Promise((r) => setTimeout(r, 700));
      st = await api.afxStatus(media, q);
      status.set(key, st);
    }
  } catch (err) {
    status.set(key, { state: 'error', progress: 0, error: (err as Error).message });
  } finally {
    polling.delete(key);
  }
}

/**
 * The processed sound for a clip whose element plays the reversed copy or not,
 * or null when the clip has no sound effects or the copy isn't ready yet
 * (asking for it starts the render).
 */
export function fxUrl(c: Clip, reversed: boolean): string | null {
  const q = queryFor(c, reversed);
  if (!q) return null;
  const st = status.get(c.media + '?' + q);
  if (st?.state === 'done' && st.url) return st.url;
  if (!st || st.state === 'none') poll(c.media!, q);
  return null;
}

let lastClips: Clip[] | null = null;
editor.subscribe(() => {
  const clips = editor.get().project.clips;
  if (clips === lastClips) return;
  lastClips = clips;
  // Start early so the sound is ready by the time the clip plays (reversed clips wait for their copy).
  for (const c of clips) if (!c.reverse) fxUrl(c, false);
});
