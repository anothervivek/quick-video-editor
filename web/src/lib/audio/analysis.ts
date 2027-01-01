// Server-side measurements a clip's sound depends on, cached by what they
// measure: loudness / peaks (for normalizing) and speech activity (for ducking).
// The preview uses whatever is ready (re-measuring after edits once they rest);
// the export waits for exact values. Both use the same numbers.

import { editor } from '../editor';
import { Clip, soundless } from '../project';
import { fxRequest, sourceWindow } from '../audiofx';

export interface Loudness { lufs: number; peak: number; truePeak: number }
export interface Speech { ranges: { t0: number; t1: number }[]; level: number }

const durOf = (c: Clip) => editor.get().media.find((m) => m.name === c.media)?.duration ?? 0;

/** Query naming the exact audio a clip plays: processed copy (or source) plus its window. */
function windowQuery(c: Clip): { media: string; q: string } | null {
  if (!c.media || soundless(c) || (c.kind !== 'video' && c.kind !== 'audio')) return null;
  const d = durOf(c);
  const [a, b] = sourceWindow(c, d);
  const req = fxRequest(c, d);
  const base = req ? req.query : `reverse=${c.reverse ? 1 : 0}`;
  return { media: c.media, q: `${base}&a=${a.toFixed(3)}&b=${b.toFixed(3)}` };
}

type Entry<T> = { state: 'running' | 'done' | 'error'; value?: T; promise: Promise<T | null> };
const SETTLE = 600; // ms a clip's settings must rest before re-measuring

function makeCache<T>(path: string) {
  const cache = new Map<string, Entry<T>>();
  const latest = new Map<string, T>(); // clip id -> last value it had
  const wanted = new Map<string, { key: string; since: number }>();
  let version = 0;
  const fetchOne = (media: string, q: string): Entry<T> => {
    const key = media + '?' + q;
    let e = cache.get(key);
    if (e) return e;
    const entry: Entry<T> = { state: 'running', promise: Promise.resolve(null) };
    entry.promise = fetch(`/api/media/${encodeURIComponent(media)}/${path}?${q}`)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
        entry.state = 'done';
        entry.value = body as T;
        version++;
        window.dispatchEvent(new Event('qve:audio-analysis'));
        return entry.value;
      })
      .catch(() => { entry.state = 'error'; setTimeout(() => cache.delete(key), 5000); return null; });
    cache.set(key, entry);
    e = entry;
    return e;
  };
  return {
    version: () => version,
    /** Value for the clip's current settings if measured, else its last value (measuring starts after a rest). */
    get(c: Clip): T | null {
      const w = windowQuery(c);
      if (!w) return null;
      const key = w.media + '?' + w.q;
      const hit = cache.get(key);
      if (hit?.state === 'done') { latest.set(c.id, hit.value!); return hit.value!; }
      const now = performance.now();
      let want = wanted.get(c.id);
      if (!want || want.key !== key) { want = { key, since: now }; wanted.set(c.id, want); }
      const prev = latest.get(c.id) ?? null;
      if (!hit && (prev === null || now - want.since >= SETTLE)) fetchOne(w.media, w.q);
      return prev;
    },
    /** Exact value for the clip's current settings (the export waits for it). */
    async exact(c: Clip): Promise<T | null> {
      const w = windowQuery(c);
      if (!w) return null;
      return fetchOne(w.media, w.q).promise;
    },
    pending(c: Clip): boolean {
      const w = windowQuery(c);
      return !!w && cache.get(w.media + '?' + w.q)?.state !== 'done';
    },
    /** Re-check clips that waited for their settings to rest. */
    tick(clips: Clip[]) { for (const c of clips) if (wanted.has(c.id)) this.get(c); },
  };
}

export const loudness = makeCache<Loudness>('loudness');
export const speech = makeCache<Speech>('speech');

setInterval(() => {
  const clips = editor.get().project.clips;
  loudness.tick(clips);
  speech.tick(clips);
}, 300);
