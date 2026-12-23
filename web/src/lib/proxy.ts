// Preview proxies: lighter copies of big videos (server/media.js, /api/media/:name/proxy)
// that only the preview player uses. Exports always decode the original files.
//
// Size follows the preview quality (Full 1920, Half 960, Quarter 640 px on the long side).
// Policy (Settings): 'auto' = videos bigger than 1440p, 'always' = any video bigger than
// the proxy, 'off' = never.

import type { MediaItem, StabStatus } from './api';
import { editor } from './editor';
import { settings } from './settings';
import { createStore, useStore } from './store';

export type ProxyQuality = 'full' | 'half' | 'quarter';
export const PROXY_SIZE: Record<ProxyQuality, number> = { full: 1920, half: 960, quarter: 640 };

let quality: ProxyQuality = 'full';

/** status by `${media}|${size}` */
export const proxies = createStore<{ status: Record<string, StabStatus> }>({ status: {} });
export const useProxies = <U>(sel: (s: { status: Record<string, StabStatus> }) => U) => useStore(proxies, sel);

/** Called by the viewer when its preview quality changes. */
export function setProxyQuality(q: ProxyQuality) {
  quality = q;
  editor.set({}); // redraw: the engine picks the proxy for the new size
}

/** The proxy size a media file should use now, or null for the original. */
export function proxySizeFor(item: MediaItem | undefined): number | null {
  const policy = settings.get().proxies;
  if (!item || policy === 'off' || item.kind !== 'video' || !item.width || item.error) return null;
  const long = Math.max(item.width, item.height);
  const size = PROXY_SIZE[quality];
  if (policy === 'auto' && long <= 2560) return null;
  if (long <= size * 1.2) return null; // a proxy would hardly be lighter
  return size;
}

const polling = new Set<string>();

async function poll(name: string, size: number) {
  const key = `${name}|${size}`;
  if (polling.has(key)) return;
  polling.add(key);
  const set = (st: StabStatus) => proxies.set((s) => ({ status: { ...s.status, [key]: st } }));
  const q = (method: 'GET' | 'POST') => fetch(`/api/media/${encodeURIComponent(name)}/proxy?size=${size}`, { method }).then((r) => r.json() as Promise<StabStatus>);
  try {
    let st = await q('POST');
    set(st);
    while (st.state === 'running') {
      await new Promise((r) => setTimeout(r, 600));
      st = await q('GET');
      set(st);
    }
    if (st.state === 'done') editor.set({}); // redraw with the proxy
  } catch (err) {
    set({ state: 'error', progress: 0, error: (err as Error).message });
  } finally {
    polling.delete(key);
  }
}

/** The proxy to play for a media file, or null (original). Starts making it when needed. */
export function proxyUrlFor(name: string | undefined): string | null {
  if (!name) return null;
  const item = editor.get().media.find((m) => m.name === name);
  const size = proxySizeFor(item);
  if (!size) return null;
  const st = proxies.get().status[`${name}|${size}`];
  if (st?.state === 'done' && st.url) return st.url;
  if (!st || st.state === 'none') poll(name, size);
  return null;
}

/** Proxies being made right now (for the progress indicator). */
export function runningProxies(status: Record<string, StabStatus>) {
  return Object.entries(status).filter(([, st]) => st.state === 'running').map(([key, st]) => ({ name: key.split('|')[0], progress: st.progress }));
}

// Make proxies for clips on the timeline ahead of playback.
let lastClips: unknown = null;
let lastPolicy = '';
function prefetch() {
  const s = editor.get();
  const key = settings.get().proxies + quality;
  if (s.project.clips === lastClips && key === lastPolicy) return;
  lastClips = s.project.clips;
  lastPolicy = key;
  for (const c of s.project.clips) if (c.kind === 'video' && c.media) proxyUrlFor(c.media);
}
editor.subscribe(prefetch);
settings.subscribe(prefetch);
