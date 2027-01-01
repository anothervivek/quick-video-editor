// My shaders: kept by the app (<data>/shaders.json), whatever project is open.
// Using one copies it into the project, so the project opens the same anywhere.

import { createStore } from '../store';
import { ShaderDef, normalizeShaders } from '../shaders';
import { mergeShaders } from './pack';

export const myShaders = createStore<{ map: Record<string, ShaderDef>; loaded: boolean }>({ map: {}, loaded: false });

let loading: Promise<void> | null = null;
export const loadMyShaders = () => (loading ??= fetch('/api/shaders').then((r) => (r.ok ? r.json() : Promise.reject(new Error('Could not read your shaders'))))
  .then((raw) => myShaders.set({ map: normalizeShaders(raw), loaded: true }), (e) => { loading = null; throw e; }));

/** The film looks that come with the app (looks.ts), by id. */
export const filmLooks = createStore<{ map: Record<string, ShaderDef> }>({ map: {} });
export const isLook = (id: string) => id.startsWith('sh:look-');
let looksLoading: Promise<void> | null = null;
export const loadLooks = () => (looksLoading ??= import('./looks').then((m) => filmLooks.set({ map: normalizeShaders(Object.fromEntries(m.LOOKS.map((d) => [d.id, d]))) }), (e) => { looksLoading = null; throw e; }));

let last = Promise.resolve();
async function store(map: Record<string, ShaderDef>) {
  myShaders.set({ map });
  last = last.catch(() => {}).then(async () => {
    const r = await fetch('/api/shaders', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(map) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not save your shaders');
  });
  return last;
}

/** Keep shaders; one with the same id is replaced. Returns the id each one got. */
export async function saveMyShaders(defs: ShaderDef[], replace = true): Promise<Record<string, string>> {
  await loadMyShaders();
  const { shaders, ids } = mergeShaders(myShaders.get().map, defs, replace);
  await store(shaders);
  return ids;
}

export async function deleteMyShader(id: string) {
  await loadMyShaders();
  const { [id]: _, ...map } = myShaders.get().map;
  await store(map);
}

/** Write text into the exports folder. */
export async function savePackFile(name: string, content: string): Promise<{ file: string; path: string }> {
  const r = await fetch('/api/shaders/pack', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, content }) });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || 'Could not save the pack');
  return body;
}

/** The text of a pack file on this computer (absolute path). */
export async function readPackFile(path: string): Promise<string> {
  const r = await fetch('/api/shaders/pack?path=' + encodeURIComponent(path));
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not read the pack');
  return r.text();
}
