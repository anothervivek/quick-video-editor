// One-click split screen and picture-in-picture. A layout is a set of cells on
// the canvas; applying it moves, scales and crops each clip so its picture fills
// (or fits in) its cell, and rounds the corners with the clip's rect mask. The
// result is ordinary clip settings, so the preview and the export agree and the
// user can keep editing each clip afterwards.

import type { MediaItem } from './api';
import { editor, setProject, toast } from './editor';
import { Canvas, Clip, DEFAULT_MASK, Mask, Project, clipEnd, visibleAt } from './project';
import { rawSourceSize } from './layout';
import { setValuesPatch, localTime } from '../components/inspector/keyframes';

export interface Cell { x: number; y: number; w: number; h: number } // canvas px, top-left
export type LayoutGroup = 'split' | 'grid' | 'pip';

export interface LayoutDef {
  id: string;
  name: string;
  group: LayoutGroup;
  /** Number of clips the layout shows. */
  n: number;
  cells: (W: number, H: number, o: LayoutOptions) => Cell[];
}

export interface LayoutOptions {
  /** Space between cells and around the edge, px on a 1080 short side. */
  gap: number;
  /** Corner radius, px on a 1080 short side. */
  radius: number;
  /** Size of the small picture in picture-in-picture, % of the canvas' short side. */
  pipSize: number;
  /** 'fill' crops each clip to fill its cell; 'fit' shows the whole picture inside it. */
  fit: 'fill' | 'fit';
  /** Color behind the gaps (the canvas background). */
  color: string;
}

export const DEFAULT_LAYOUT_OPTIONS: LayoutOptions = { gap: 0, radius: 0, pipSize: 34, fit: 'fill', color: '#000000' };

const unitOf = (W: number, H: number) => Math.min(W, H) / 1080;

/** Split a span [a, a + len) into n parts with `g` between them. */
function split(a: number, len: number, n: number, g: number, weights?: number[]): [number, number][] {
  const ws = weights ?? Array(n).fill(1);
  const total = ws.reduce((s, w) => s + w, 0);
  const free = len - g * (n - 1);
  const out: [number, number][] = [];
  let p = a;
  for (const w of ws) { const l = (free * w) / total; out.push([p, l]); p += l + g; }
  return out;
}

const cols = (n: number, weights?: number[]) => (W: number, H: number, o: LayoutOptions): Cell[] => {
  const g = o.gap * unitOf(W, H);
  return split(g, W - 2 * g, n, g, weights).map(([x, w]) => ({ x, y: g, w, h: H - 2 * g }));
};
const rows = (n: number, weights?: number[]) => (W: number, H: number, o: LayoutOptions): Cell[] => {
  const g = o.gap * unitOf(W, H);
  return split(g, H - 2 * g, n, g, weights).map(([y, h]) => ({ x: g, y, w: W - 2 * g, h }));
};

function grid4(W: number, H: number, o: LayoutOptions): Cell[] {
  const g = o.gap * unitOf(W, H);
  const xs = split(g, W - 2 * g, 2, g), ys = split(g, H - 2 * g, 2, g);
  return ys.flatMap(([y, h]) => xs.map(([x, w]) => ({ x, y, w, h })));
}

/** One big picture and two small ones: beside it on wide canvases, under it on tall ones. */
function bigPlusTwo(W: number, H: number, o: LayoutOptions): Cell[] {
  const g = o.gap * unitOf(W, H);
  if (W >= H) {
    const [[x0, w0], [x1, w1]] = split(g, W - 2 * g, 2, g, [2, 1]);
    const ys = split(g, H - 2 * g, 2, g);
    return [{ x: x0, y: g, w: w0, h: H - 2 * g }, ...ys.map(([y, h]) => ({ x: x1, y, w: w1, h }))];
  }
  const [[y0, h0], [y1, h1]] = split(g, H - 2 * g, 2, g, [2, 1]);
  const xs = split(g, W - 2 * g, 2, g);
  return [{ x: g, y: y0, w: W - 2 * g, h: h0 }, ...xs.map(([x, w]) => ({ x, y: y1, w, h: h1 }))];
}

/** Full-frame main picture plus a small one in a corner. */
const pip = (corner: 'tl' | 'tr' | 'bl' | 'br') => (W: number, H: number, o: LayoutOptions): Cell[] => {
  const u = unitOf(W, H);
  const short = Math.min(W, H);
  // The small picture keeps the canvas' shape, sized by the short side.
  const s = (short * Math.max(10, Math.min(60, o.pipSize))) / 100;
  const w = W >= H ? s * (W / H) : s, h = W >= H ? s : s * (H / W);
  const m = Math.max(36, o.gap * 1.5) * u;
  const x = corner.endsWith('l') ? m : W - m - w;
  const y = corner.startsWith('t') ? m : H - m - h;
  return [{ x: 0, y: 0, w: W, h: H }, { x, y, w, h }];
};

export const LAYOUTS: LayoutDef[] = [
  { id: 'side', name: 'Side by side', group: 'split', n: 2, cells: cols(2) },
  { id: 'stack', name: 'Top and bottom', group: 'split', n: 2, cells: rows(2) },
  { id: 'cols3', name: 'Three columns', group: 'split', n: 3, cells: cols(3) },
  { id: 'rows3', name: 'Three rows', group: 'split', n: 3, cells: rows(3) },
  { id: 'big2', name: 'One big, two small', group: 'grid', n: 3, cells: bigPlusTwo },
  { id: 'grid4', name: 'Grid of four', group: 'grid', n: 4, cells: grid4 },
  { id: 'focus', name: 'Focus and side', group: 'grid', n: 2, cells: (W, H, o) => (W >= H ? cols(2, [2, 1]) : rows(2, [2, 1]))(W, H, o) },
  { id: 'pip-br', name: 'Inset bottom right', group: 'pip', n: 2, cells: pip('br') },
  { id: 'pip-bl', name: 'Inset bottom left', group: 'pip', n: 2, cells: pip('bl') },
  { id: 'pip-tr', name: 'Inset top right', group: 'pip', n: 2, cells: pip('tr') },
  { id: 'pip-tl', name: 'Inset top left', group: 'pip', n: 2, cells: pip('tl') },
];

export const layoutById = (id: string) => LAYOUTS.find((l) => l.id === id);

const canFrame = (c: Clip) => c.kind === 'video' || c.kind === 'image';

/** Clips a layout applies to: the selected pictures, or the pictures under the playhead. Lowest track first. */
export function layoutTargets(p: Project, selection: string[], time: number): Clip[] {
  const order = new Map(p.tracks.map((t, i) => [t.id, i]));
  const sel = p.clips.filter((c) => selection.includes(c.id) && canFrame(c));
  const list = sel.length >= 2 ? sel : visibleAt(p, time).filter((c) => canFrame(c) && time >= c.start - 1e-6);
  // One clip per track (the one under the playhead if several are selected on a track).
  const byTrack = new Map<string, Clip>();
  for (const c of list) {
    const cur = byTrack.get(c.track);
    if (!cur) byTrack.set(c.track, c);
    else {
      const inside = (x: Clip) => time >= x.start && time < clipEnd(x);
      if (!inside(cur) && inside(c)) byTrack.set(c.track, c);
    }
  }
  return [...byTrack.values()].sort((a, b) => (order.get(b.track) ?? 0) - (order.get(a.track) ?? 0));
}

/** The settings that put clip c into cell `cell`. */
export function framePatch(c: Clip, cell: Cell, canvas: Canvas, media: MediaItem[], o: LayoutOptions, local: number, fps: number): Partial<Clip> {
  const W = canvas.w, H = canvas.h;
  const raw = rawSourceSize({ ...c, crop: { l: 0, t: 0, r: 0, b: 0 } }, canvas, media);
  const sw0 = Math.max(1, raw.w), sh0 = Math.max(1, raw.h);
  let crop = { l: 0, t: 0, r: 0, b: 0 };
  let scale: number;
  if (o.fit === 'fill') {
    const cellA = cell.w / cell.h, srcA = sw0 / sh0;
    if (srcA > cellA) { const f = cellA / srcA; crop = { l: (1 - f) / 2, r: (1 - f) / 2, t: 0, b: 0 }; }
    else { const f = srcA / cellA; crop = { l: 0, r: 0, t: (1 - f) / 2, b: (1 - f) / 2 }; }
    const sw = sw0 * (1 - crop.l - crop.r), sh = sh0 * (1 - crop.t - crop.b);
    const base = Math.min(W / sw, H / sh);
    scale = ((cell.w / sw) / base) * 100;
  } else {
    const base = Math.min(W / sw0, H / sh0);
    scale = (Math.min(cell.w / sw0, cell.h / sh0) / base) * 100;
  }
  const r = (v: number, d = 5) => Math.round(v * 10 ** d) / 10 ** d;
  crop = { l: r(crop.l), t: r(crop.t), r: r(crop.r), b: r(crop.b) };

  // Picture box after the fit (for corner rounding).
  const box = o.fit === 'fill' ? cell : (() => {
    const k = Math.min(cell.w / sw0, cell.h / sh0);
    return { x: 0, y: 0, w: sw0 * k, h: sh0 * k };
  })();
  const R = o.radius * unitOf(W, H);
  const round = Math.min(100, (R / Math.max(1, Math.min(box.w, box.h) / 2)) * 100);
  const isLayoutMask = (m: Mask) => m.shape === 'rect' && m.cx === 0.5 && m.cy === 0.5 && m.w === 1 && m.h === 1 && !m.invert;
  let mask = c.mask ?? DEFAULT_MASK;
  if (round > 0.01) mask = { ...DEFAULT_MASK, shape: 'rect', w: 1, h: 1, round: r(round, 2), feather: 0 };
  else if (isLayoutMask(mask)) mask = DEFAULT_MASK;

  // Keyframed transforms get a keyframe at the playhead; mask and crop keyframes would fight the layout.
  const values = { x: r((cell.x + cell.w / 2) / W), y: r((cell.y + cell.h / 2) / H), scale: r(scale, 3), rotation: 0 };
  const moved = setValuesPatch(c, values, local, fps);
  const kf = { ...(moved.kf ?? c.kf) };
  for (const k of Object.keys(kf)) if (k.startsWith('mask.') || k.startsWith('crop.')) delete kf[k];
  return { ...moved, kf, fit: 'contain', crop, mask };
}

/**
 * Apply a layout to clips (lowest track first = cell 1). `shift` rotates which
 * clip goes in which cell. Returns how many clips were placed.
 */
export function applyLayout(id: string, clips: Clip[], o: LayoutOptions, shift = 0, key?: string): number {
  const def = layoutById(id);
  if (!def) return 0;
  if (clips.length < 2) { toast('Select two or more videos or photos on different tracks, or put them under the playhead'); return 0; }
  const s = editor.get();
  const { canvas } = s.project;
  const fps = canvas.fps || 30;
  const cells = def.cells(canvas.w, canvas.h, o);
  const n = Math.min(cells.length, clips.length);
  const k = ((shift % clips.length) + clips.length) % clips.length;
  const ordered = [...clips.slice(k), ...clips.slice(0, k)].slice(0, n);
  const patches = new Map<string, Partial<Clip>>();
  ordered.forEach((c, i) => {
    // The full-frame picture under an inset keeps square corners.
    const oc: LayoutOptions = def.group === 'pip' && i === 0 ? { ...o, radius: 0, fit: 'fill' } : o;
    patches.set(c.id, framePatch(c, cells[i], canvas, s.media, oc, localTime(c, s.time), fps));
  });
  setProject((p) => ({
    ...p,
    canvas: o.gap > 0 && def.group !== 'pip' ? { ...p.canvas, background: o.color, bgMode: 'color' } : p.canvas,
    clips: p.clips.map((c) => (patches.has(c.id) ? { ...c, ...patches.get(c.id)! } : c)),
  }), key);
  return n;
}
