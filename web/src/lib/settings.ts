// App settings: kept server-side in <data>/settings.json (server/settings.js)
// so they survive reinstalls of the app and are shared by every window.

import { createStore, useStore } from './store';

export type ProxyPolicy = 'auto' | 'always' | 'off';
export type PreviewQuality = 'full' | 'half' | 'quarter';

export interface Settings {
  proxies: ProxyPolicy;
  defaultAspect: string; // '16:9' | '9:16' | '1:1' | '4:5'
  defaultFps: number;
  autosaveMinutes: number; // also save the open project file every N minutes (0 = off)
  exportFolder: string; // '' = <data>/exports
  accent: string; // ACCENTS id
  keymap: Record<string, string[]>; // only the changed actions
  autoUpdate: boolean; // look for a new version now and then
  tourDone: boolean;
  /** AI assistants see a short core tool list plus find_tools / run_tool. */
  mcpLean: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  proxies: 'auto',
  defaultAspect: '16:9',
  defaultFps: 30,
  autosaveMinutes: 0,
  exportFolder: '',
  accent: 'teal',
  keymap: {},
  autoUpdate: true,
  tourDone: false,
  mcpLean: true,
};

/** Theme accents: [accent, ink on accent, hover]. */
export const ACCENTS: { id: string; label: string; color: string; ink: string; hover: string }[] = [
  { id: 'teal', label: 'Teal', color: '#20d0da', ink: '#00282b', hover: '#4fe0e8' },
  { id: 'blue', label: 'Blue', color: '#4c9bff', ink: '#03182f', hover: '#78b4ff' },
  { id: 'violet', label: 'Violet', color: '#a98bff', ink: '#1a0e3a', hover: '#c0a9ff' },
  { id: 'pink', label: 'Pink', color: '#ff6fae', ink: '#3a0620', hover: '#ff94c3' },
  { id: 'orange', label: 'Orange', color: '#ff9f43', ink: '#331a00', hover: '#ffb76e' },
  { id: 'green', label: 'Green', color: '#3ddc84', ink: '#002d14', hover: '#6ae8a2' },
];

export const settings = createStore<Settings & { loaded: boolean }>({ ...DEFAULT_SETTINGS, loaded: false });
export const useSettings = <U>(sel: (s: Settings & { loaded: boolean }) => U) => useStore(settings, sel);

function applyAccent(id: string) {
  const a = ACCENTS.find((x) => x.id === id) ?? ACCENTS[0];
  const root = document.documentElement.style;
  if (a.id === 'teal') {
    for (const k of ['--accent', '--accent-ink', '--accent-soft', '--accent-hover']) root.removeProperty(k);
    return;
  }
  const hex = a.color.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  root.setProperty('--accent', a.color);
  root.setProperty('--accent-ink', a.ink);
  root.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.14)`);
  root.setProperty('--accent-hover', a.hover);
}

export async function loadSettings() {
  try {
    const res = await fetch('/api/settings');
    const s = (await res.json()) as Partial<Settings>;
    settings.set({ ...DEFAULT_SETTINGS, ...s, loaded: true });
  } catch {
    settings.set({ loaded: true });
  }
  applyAccent(settings.get().accent);
}

let timer = 0;
let pending: Partial<Settings> = {};

/** Change settings; written to disk shortly after (coalesced). */
export function updateSettings(patch: Partial<Settings>) {
  settings.set(patch);
  if ('accent' in patch) applyAccent(settings.get().accent);
  pending = { ...pending, ...patch };
  clearTimeout(timer);
  timer = window.setTimeout(flushSettings, 250);
}

export async function flushSettings(): Promise<string | null> {
  clearTimeout(timer);
  const body = pending;
  pending = {};
  if (!Object.keys(body).length) return null;
  const res = await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  if (!res?.ok) {
    const err = await res?.json().catch(() => ({})) as { error?: string } | undefined;
    return err?.error || 'Could not save the settings';
  }
  return null;
}
