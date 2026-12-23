// Where short-video apps cover the picture with their own UI (fractions of a
// 9:16 frame; approximate, they change with app versions), and a helper that
// moves text clips out of those areas: titles and captions stay readable.

import { editor, labelNext, setProject } from '../editor';
import { Clip } from '../project';

export type SafePlatform = 'generic' | 'tiktok' | 'reels' | 'shorts';
export interface SafeZone { label: string; top: number; bottom: number; left: number; right: number; /** Right-side buttons span (from the top). */ buttons: [number, number] }

export const SAFE_ZONES: Record<SafePlatform, SafeZone> = {
  generic: { label: 'Any app', top: 0.13, bottom: 0.22, left: 0.06, right: 0.14, buttons: [0.13, 0.78] },
  tiktok: { label: 'TikTok', top: 0.09, bottom: 0.2, left: 0.05, right: 0.14, buttons: [0.36, 0.8] },
  reels: { label: 'Instagram Reels', top: 0.11, bottom: 0.21, left: 0.05, right: 0.12, buttons: [0.48, 0.79] },
  shorts: { label: 'YouTube Shorts', top: 0.09, bottom: 0.22, left: 0.05, right: 0.13, buttons: [0.4, 0.78] },
};

/** Rough half-height of a text clip as a fraction of the canvas height. */
function halfHeight(c: Clip, canvasW: number, canvasH: number): number {
  const t = c.text!;
  const lines = Math.max(1, (t.content || '').split('\n').length);
  // size is px on a 1080p canvas, scaled with the canvas' short side; lineHeight is % of size.
  const px = (t.size || 64) * (Math.min(canvasW, canvasH) / 1080) * ((t.lineHeight || 122) / 100) * lines * ((c.scale || 100) / 100);
  return Math.min(0.45, (px / canvasH) / 2 + 0.01);
}

/**
 * Move text clips (titles, captions) that sit under the app UI into the safe
 * area. One undo step. Returns how many moved. Only for vertical canvases.
 */
export function fitTextToSafeArea(platform: SafePlatform = 'generic', ids?: string[]): number {
  const p = editor.get().project;
  if (p.canvas.h < p.canvas.w * 1.2) throw new Error('Safe areas are for vertical (9:16) edits');
  const z = SAFE_ZONES[platform];
  const moved = new Map<string, number>();
  for (const c of p.clips) {
    if (c.kind !== 'text' || !c.text || (ids && !ids.includes(c.id)) || c.kf?.y?.length) continue;
    const hh = halfHeight(c, p.canvas.w, p.canvas.h);
    const lo = z.top + hh, hi = 1 - z.bottom - hh;
    const y = lo > hi ? (z.top + 1 - z.bottom) / 2 : Math.min(hi, Math.max(lo, c.y));
    if (Math.abs(y - c.y) > 0.002) moved.set(c.id, y);
  }
  if (!moved.size) return 0;
  labelNext(`Move text into the ${SAFE_ZONES[platform].label} safe area`);
  setProject((q) => ({ ...q, clips: q.clips.map((c) => (moved.has(c.id) ? { ...c, y: moved.get(c.id)! } : c)) }));
  return moved.size;
}
