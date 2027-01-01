// Player-only view state: zoom, pan, preview quality, overlays, crop mode details.
// Not part of the edit, so it lives outside the editor store (no undo, no autosave).

import { createStore, useStore } from '../../lib/store';
import type { Box, Crop } from '../../lib/project';
import * as engine from '../../lib/engine';
import type { SafePlatform } from '../../lib/review/safezones';
import { setProxyQuality } from '../../lib/proxy';

export type Zoom = 'fit' | 0.5 | 1 | 2;
export type Quality = 'auto' | 'full' | 'half' | 'quarter';

export const QUALITY: { value: Quality; label: string; px: number; hint: string }[] = [
  { value: 'auto', label: 'Auto', px: 0, hint: 'As sharp as it shows on your screen, lower for a moment when a heavy part plays' },
  { value: 'full', label: 'Full', px: 1920, hint: 'Always the most detail' },
  { value: 'half', label: 'Half', px: 960, hint: 'Smoother playback' },
  { value: 'quarter', label: 'Quarter', px: 480, hint: 'Fastest' },
];

export const ZOOMS: { value: Zoom; label: string }[] = [
  { value: 'fit', label: 'Fit' },
  { value: 0.5, label: '50%' },
  { value: 1, label: '100%' },
  { value: 2, label: '200%' },
];

export interface ViewState {
  zoom: Zoom;
  pan: { x: number; y: number };
  quality: Quality;
  grid: boolean; // rule-of-thirds grid
  safe: boolean; // social safe zones
  safePlatform: SafePlatform;
  /** Crop mode: the whole picture's box at entry (canvas px), the crop before editing, the locked ratio. */
  cropBox: Box | null;
  cropBefore: Crop | null;
  cropRatio: number | null; // display w/h, null = free
}

const saved = (k: string) => localStorage.getItem('qve.viewer.' + k);
const savedQuality = (saved('quality') as Quality | null) ?? 'auto';

export const view = createStore<ViewState>({
  zoom: 'fit',
  pan: { x: 0, y: 0 },
  quality: QUALITY.some((q) => q.value === savedQuality) ? savedQuality : 'auto',
  grid: saved('grid') === '1',
  safe: saved('safe') === '1',
  safePlatform: ((saved('safePlatform') as SafePlatform | null) ?? 'generic'),
  cropBox: null,
  cropBefore: null,
  cropRatio: null,
});

export const useView = <U>(sel: (s: ViewState) => U) => useStore(view, sel);

export function setQuality(q: Quality) {
  view.set({ quality: q });
  localStorage.setItem('qve.viewer.quality', q);
  applySize();
  setProxyQuality(q === 'auto' ? 'full' : q);
}

let shown = 1920; // longest side of the picture on the screen, device px
let settle = 0;
/** The viewer has a new size or zoom: Auto draws as many pixels as it shows. */
export function setShownSize(px: number) {
  if (!(px > 0) || Math.ceil(px) === shown) return;
  shown = Math.ceil(px);
  clearTimeout(settle); // not at every step while a panel is dragged
  settle = window.setTimeout(applySize, 120);
}
function applySize() {
  const q = view.get().quality;
  engine.setPreviewMax(q === 'auto' ? shown : QUALITY.find((x) => x.value === q)!.px, q === 'auto');
}
applySize();
setProxyQuality(view.get().quality === 'auto' ? 'full' : view.get().quality as Exclude<Quality, 'auto'>);

export function setOverlay(k: 'grid' | 'safe', on: boolean) {
  view.set({ [k]: on } as Partial<ViewState>);
  localStorage.setItem('qve.viewer.' + k, on ? '1' : '0');
}

export function setSafePlatform(p: SafePlatform) {
  view.set({ safePlatform: p, safe: true });
  localStorage.setItem('qve.viewer.safePlatform', p);
  localStorage.setItem('qve.viewer.safe', '1');
}

export function setZoom(z: Zoom) {
  view.set({ zoom: z, pan: { x: 0, y: 0 } });
}
