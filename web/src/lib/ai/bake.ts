// Finished cutouts. "Remove background" and the object cutout run once over the part of a video that is used; the masks
// are kept in the cache (server/mattes.js) and both the player and the export read them from there. All clips of the
// same video share them, at whatever moment each one is, and none of them needs a video player for its mask.
//
// A mask is a small gray picture (the model sees 256 px): the renderer refines its edge against the full-size picture.

import { createStore, useStore } from '../store';
import { editor } from '../editor';
import { Clip, Project } from '../project';
import { TIE, sourceSpan, sourceTimeAt } from '../anim';
import { readRate } from '../frame-stream';
import { invalidate, isPlaying, pictureTime } from '../engine';
import { needsMatte, cutoutOn } from '../matte';
import { stabUrl } from '../stabilize';
import { smoothSource } from './smooth';
import { startTask } from '../busy';
import { paint } from './brush';
import type { Renderer } from '../renderer';

export const BLOCK = 32; // frames in a block
const KEEP_BYTES = 128 << 20; // unpacked masks kept in memory

export interface Mask { data: Uint8Array; w: number; h: number }
interface Block extends Mask { count: number; used: number }
interface Store { id: string; media: string; kind: string; stab: string; fps: number; last: number; have: Set<number>; blocks: Map<number, Block>; loading: Map<number, Promise<Block | null>> }
interface Status { state: 'waiting' | 'running' | 'done' | 'error'; progress: number; error?: string }

const stores = new Map<string, Store | Promise<Store | null>>();
/** How far the cutout of a video is, by keyOf(). */
export const bakes = createStore<{ map: Record<string, Status> }>({ map: {} });
const setStatus = (key: string, st: Status) => bakes.set((s) => ({ map: { ...s.map, [key]: st } }));

/** Which model, and for an object cutout which clicks. Set by the modules that make them. */
type Maker = { kind: (c: Clip) => string; make: (c: Clip, job: BakeJob) => Promise<void> };
let makers: { person: Maker; object: Maker } | null = null;
export const setMakers = (m: typeof makers) => { makers = m; };
const makerOf = (c: Clip) => (cutoutOn(c) ? makers?.object : makers?.person);

/** What a maker gets: the frames that are missing, and where to put them. */
export interface BakeJob {
  media: string; stab: string | null; fps: number;
  runs: { from: number; count: number }[]; // frame numbers, whole blocks
  /** Frame `i` as a gray picture; null: nothing found in it. */
  put(i: number, m: Mask | null): Promise<void>;
  progress(p: number): void;
  /** Throws when nobody wants it any more; waits while the preview plays. */
  check(): Promise<void>;
  /** For one that works elsewhere: should it rest now? null: nobody wants it any more. */
  resting(): boolean | null;
  /** That one wrote block n itself. */
  stored(n: number): void;
}

const stabOf = (c: Clip) => (c.kind === 'video' && c.stabilize !== 'off' && stabUrl(c) ? c.stabilize : 'off');
export const keyOf = (c: Clip) => `${c.media}|${stabOf(c)}|${makerOf(c)?.kind(c) ?? ''}`;

const known = (key: string) => { const s = stores.get(key); return s && !(s instanceof Promise) ? s : null; };
function open(c: Clip): Store | Promise<Store | null> {
  const key = keyOf(c), had = stores.get(key);
  if (had) return had;
  const kind = makerOf(c)?.kind(c), item = editor.get().media.find((m) => m.name === c.media), stab = stabOf(c), media = c.media;
  if (!kind || !item || !media) return Promise.resolve(null);
  const fps = readRate(item);
  const p = fetch(`/api/media/${encodeURIComponent(media)}/matte?${new URLSearchParams({ kind, stab })}`).then(async (r) => {
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Request failed (${r.status})`);
    const { id, have } = await r.json() as { id: string; have: number[] };
    const s: Store = { id, media, kind, stab, fps, last: Math.max(0, Math.round((item.duration || 0) * fps) - 1), have: new Set(have), blocks: new Map(), loading: new Map() };
    stores.set(key, s);
    invalidate();
    return s;
  }).catch(() => { stores.delete(key); return null; });
  stores.set(key, p);
  return p;
}

let padFor: { project: Project | null; s: number } = { project: null, s: 0 };
/** In a transition a clip shows more than its own span: as much as the longest one here. */
function padOf(): number {
  const { project } = editor.get();
  if (padFor.project !== project) padFor = { project, s: Math.min(3, allClips(project).reduce((n, c) => Math.max(n, c.transition?.dur ?? 0), 0)) };
  return padFor.s;
}
/** The blocks a clip needs. */
function blocksOf(c: Clip, s: Store): number[] {
  const span = sourceSpan(c), out: number[] = [], pad = padOf() * Math.max(1, c.speed || 1), from = span.from - pad, to = span.to + pad;
  const a = Math.floor(Math.max(0, Math.min(s.last, from * s.fps)) / BLOCK), b = Math.floor(Math.max(0, Math.min(s.last, to * s.fps)) / BLOCK);
  for (let n = a; n <= b; n++) out.push(n);
  return out;
}
const bakeable = (c: Clip) => c.kind === 'video' && !!c.media && needsMatte(c);
/** All of the clip's cutout is there. */
export function baked(c: Clip): boolean {
  if (!bakeable(c)) return false;
  const s = known(keyOf(c));
  return !!s && blocksOf(c, s).every((n) => s.have.has(n));
}

// ---------------------------------------------------------------- blocks

const gz = (data: BlobPart, how: CompressionStream | DecompressionStream) => new Response(new Blob([data]).stream().pipeThrough(how as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)).arrayBuffer();
let clock = 0;

function load(s: Store, n: number): Promise<Block | null> {
  const on = s.loading.get(n);
  if (on) return on;
  const p = fetch(`/cache/matte/${s.id}-${n}.bin`).then(async (r) => {
    if (!r.ok) throw new Error('gone');
    const buf = await gz(await r.arrayBuffer(), new DecompressionStream('gzip')), head = new Uint16Array(buf, 0, 4);
    return keep(s, n, { data: new Uint8Array(buf, 8), w: head[0], h: head[1], count: head[2], used: ++clock });
  }).catch(() => { s.have.delete(n); return null; }).finally(() => { s.loading.delete(n); invalidate(); });
  s.loading.set(n, p);
  return p;
}

function keep(s: Store, n: number, b: Block) {
  s.blocks.set(n, b);
  const all = [...stores.values()].flatMap((x) => (x instanceof Promise ? [] : [...x.blocks].map(([k, v]) => ({ x, k, v }))));
  let bytes = all.reduce((sum, e) => sum + e.v.data.length, 0);
  for (const e of all.sort((a, c) => a.v.used - c.v.used)) { if (bytes <= KEEP_BYTES || e.v === b) break; e.x.blocks.delete(e.k); bytes -= e.v.data.length; }
  return b;
}

const flat = (b: Block, i: number): Mask => { const n = Math.min(b.count - 1, i), size = b.w * b.h; return { data: b.data.subarray(n * size, (n + 1) * size), w: b.w, h: b.h }; };

/** Mask of frame i, or null while it is loading. The next block is read ahead. */
function frame(s: Store, i: number): Mask | null {
  i = Math.max(0, Math.min(s.last, i));
  const n = Math.floor(i / BLOCK), b = s.blocks.get(n);
  if (i % BLOCK > BLOCK / 2 && s.have.has(n + 1) && !s.blocks.has(n + 1)) load(s, n + 1);
  if (!b) { if (s.have.has(n)) load(s, n); return null; }
  b.used = ++clock;
  return flat(b, i % BLOCK);
}

// ---------------------------------------------------------------- the mask at a moment

/** Confidence 0.25..0.75 becomes 0..1: soft but clean. */
export const EDGE = new Uint8Array(256).map((_, i) => { const x = Math.min(1, Math.max(0, (i / 255 - 0.25) / 0.5)); return Math.round(x * x * (3 - 2 * x) * 255); });

/** The frames that make up the mask at source time t, with their shares: one, its neighbours too when it is steadied, two between frames of a slowed copy. */
function parts(c: Clip, s: Store, t: number): [number, number][] {
  const copy = c.reverse ? null : smoothSource(c), x = t * s.fps, i = Math.floor(x + TIE), out: [number, number][] = [];
  const f = copy ? Math.max(0, Math.min(1, (Math.floor((t - copy.offset) * copy.fps + TIE) / copy.fps + copy.offset) * s.fps - i)) : 0;
  const reach = Math.round(((c.matte?.steady ?? 0) / 100) * 4);
  if (!reach) return f > 0.02 ? [[i, 1 - f], [i + 1, f]] : [[i, 1]];
  let sum = 0;
  for (let k = -reach; k <= reach + 1; k++) { const w = Math.max(0, 1 - Math.abs(k - f) / (reach + 1)); if (w > 0) { out.push([i + k, w]); sum += w; } }
  return out.map(([k, w]) => [k, w / sum]);
}

/** One gray picture of them, with what was painted by hand. */
function mix(list: { m: Mask; k: number }[], c: Clip, t: number): Mask {
  const { w, h } = list[0].m, strokes = c.matte?.strokes;
  if (list.length === 1 && !strokes?.length) return list[0].m;
  const out = new Uint8Array(w * h);
  if (list.length === 1) out.set(list[0].m.data);
  else for (let i = 0; i < out.length; i++) { let v = 0; for (const { m, k } of list) v += m.data[i] * k; out[i] = Math.round(v); }
  const m = { data: out, w, h };
  if (strokes?.length) paint(m, strokes, t);
  return m;
}
/** RGBA for the renderer (red = keep). */
function rgba({ data, w, h }: Mask): Mask {
  const out = new Uint8Array(w * h * 4);
  for (let i = 0, o = 0; i < w * h; i++, o += 4) { out[o] = out[o + 1] = out[o + 2] = EDGE[data[i]]; out[o + 3] = 255; }
  return { data: out, w, h };
}
const strokeIds = new WeakMap<object, number>();
let strokeId = 0;
/** Strokes and the moment they are drawn at, for `shown`. */
const painted = (c: Clip, t: number) => { const s = c.matte?.strokes; if (!s?.length) return ''; if (!strokeIds.has(s)) strokeIds.set(s, ++strokeId); return `|${strokeIds.get(s)}@${t.toFixed(4)}`; };

const shown = new Map<string, string>(); // clip id -> the mask its texture holds

/** The finished cutout of what the player shows of clip c: a texture key, or undefined when there is none (yet). */
export function bakedMatte(c: Clip, r: Renderer): string | null | undefined {
  if (!bakeable(c)) return undefined;
  const s = open(c);
  if (s instanceof Promise) return undefined;
  const t = pictureTime(c);
  if (t === null) return undefined;
  const list = parts(c, s, t);
  if (!list.every(([i]) => s.have.has(Math.floor(Math.max(0, Math.min(s.last, i)) / BLOCK)))) return undefined;
  const key = 'matte:' + c.id, stamp = `${s.id}|${list}${painted(c, t)}`;
  if (shown.get(c.id) === stamp && r.hasTexture(key)) return key;
  const got = list.map(([i, k]) => ({ m: frame(s, i), k }));
  if (got.some((g) => !g.m)) return r.hasTexture(key) ? key : null; // it is being read
  const m = rgba(mix(got as { m: Mask; k: number }[], c, t));
  r.uploadRaw(key, m.data, m.w, m.h);
  shown.set(c.id, stamp);
  return key;
}

/** The finished mask at clip time `local` (gray, white = keep); null when it isn't there. */
export async function grayAt(c: Clip, local: number): Promise<Mask | null> {
  if (!bakeable(c)) return null;
  const s = await open(c);
  if (!s) return null;
  const got: { m: Mask; k: number }[] = [], t = sourceTimeAt(c, local);
  for (const [j, k] of parts(c, s, t)) {
    const i = Math.max(0, Math.min(s.last, j)), n = Math.floor(i / BLOCK);
    if (!s.have.has(n)) return null;
    const b = s.blocks.get(n) ?? await load(s, n);
    if (!b) return null;
    b.used = ++clock;
    got.push({ m: flat(b, i % BLOCK), k });
  }
  return mix(got, c, t);
}
/** The same for an exported frame. */
export async function bakedMask(c: Clip, local: number): Promise<{ mask: Uint8Array; w: number; h: number } | null> {
  const g = await grayAt(c, local), m = g && rgba(g);
  return m && { mask: m.data, w: m.w, h: m.h };
}

// ---------------------------------------------------------------- making them

export const allClips = (p: Project): Clip[] => [...p.clips, ...Object.values(p.compounds ?? {}).flatMap((s) => s.clips)];
const wanted = new Set<string>(); // keys an export waits for
const running = new Set<string>();
let queue: Promise<unknown> = Promise.resolve();

/** Makes what is missing of a clip's cutout, one video after the other. */
export function ensureBaked(c: Clip) {
  if (!bakeable(c) || !makerOf(c)?.kind(c)) return;
  const key = keyOf(c);
  const state = bakes.get().map[key]?.state;
  if (baked(c)) { if (state !== 'done' && !running.has(key)) setStatus(key, { state: 'done', progress: 1 }); return; }
  if (running.has(key) || state === 'error') return;
  running.add(key);
  queue = queue.then(() => bake(key)).catch((err) => { if ((err as Error).message !== 'unwanted') { console.error('Cutout', err); setStatus(key, { state: 'error', progress: 0, error: (err as Error).message }); } })
    .finally(() => { running.delete(key); invalidate(); });
}
export const retryBake = (c: Clip) => { const key = keyOf(c); bakes.set((s) => { const map = { ...s.map }; delete map[key]; return { map }; }); ensureBaked(c); };

const users = (key: string) => allClips(editor.get().project).filter((c) => bakeable(c) && keyOf(c) === key);

async function bake(key: string) {
  const first = users(key)[0];
  if (!first) return;
  const s = await open(first), maker = makerOf(first)!;
  if (!s) throw new Error('The video can’t be read');
  const missing = [...new Set(users(key).flatMap((c) => blocksOf(c, s)))].filter((n) => !s.have.has(n)).sort((a, b) => a - b);
  if (!missing.length) { setStatus(key, { state: 'done', progress: 1 }); return; }
  const runs: BakeJob['runs'] = [];
  for (const n of missing) {
    const from = n * BLOCK, count = Math.min(BLOCK, s.last + 1 - from), last = runs[runs.length - 1];
    if (last && last.from + last.count === from) last.count += count; else runs.push({ from, count });
  }
  const task = startTask(`Cutting out · ${s.media.length > 22 ? s.media.slice(0, 20) + '…' : s.media}`, 0);
  const total = runs.reduce((n, r) => n + r.count, 0);
  let done = 0, block = -1, frames: (Mask | null)[] = [], size: { w: number; h: number } | null = null;
  const progress = (p: number) => { task.update(p); setStatus(key, { state: 'running', progress: p }); };
  const flush = async () => {
    if (block < 0 || !frames.length) return;
    const { w, h } = size ?? { w: 2, h: 2 }, raw = new Uint8Array(8 + w * h * frames.length);
    new Uint16Array(raw.buffer, 0, 4).set([w, h, frames.length, 0]);
    frames.forEach((m, i) => { if (m && m.w === w && m.h === h) raw.set(m.data, 8 + i * w * h); });
    const res = await fetch(`/api/matte/${s.id}/${block}`, { method: 'PUT', body: await gz(raw, new CompressionStream('gzip')), headers: { 'Content-Type': 'application/octet-stream' } });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'The cutout could not be saved');
    s.have.add(block);
    keep(s, block, { data: raw.subarray(8), w, h, count: frames.length, used: ++clock });
    invalidate();
  };
  progress(0);
  try {
    await maker.make(first, {
      media: s.media, stab: s.stab === 'off' ? null : s.stab, fps: s.fps, runs, progress,
      async put(i, m) {
        const n = Math.floor(i / BLOCK);
        if (n !== block) { await flush(); block = n; frames = []; }
        if (m) size = { w: m.w, h: m.h };
        frames[i - n * BLOCK] = m && { ...m, data: m.data.slice() };
        for (let k = 0; k < frames.length; k++) frames[k] ??= null;
        done++;
        if (done % 8 === 0) progress(Math.min(0.99, done / total));
      },
      async check() {
        while (isPlaying() && !wanted.has(key)) await new Promise((r) => setTimeout(r, 300)); // playing goes first
        if (!users(key).length && !wanted.has(key)) throw new Error('unwanted');
      },
      resting: () => (wanted.has(key) ? false : users(key).length ? isPlaying() : null),
      stored(n) { s.have.add(n); invalidate(); },
    });
    await flush();
    // A file can hold fewer frames than its length says: its last picture stands for the rest.
    const end = frames.length ? frames[frames.length - 1] : null;
    for (const n of missing) if (!s.have.has(n)) { block = n; frames = [end]; await flush(); }
    setStatus(key, { state: 'done', progress: 1 });
  } finally { task.done(); }
}

/** For the export's list of things to wait for (lib/copies.ts). */
export function matteCopy(c: Clip): Status | null {
  if (!bakeable(c) || !makerOf(c)) return null;
  return baked(c) ? { state: 'done', progress: 1 } : bakes.get().map[keyOf(c)] ?? { state: 'waiting', progress: 0 };
}
export function holdBakes(clips: Clip[]) {
  const keys = clips.filter(bakeable).map(keyOf);
  for (const k of keys) wanted.add(k);
  return () => { for (const k of keys) wanted.delete(k); };
}
/** Look up what is there already (a clip can't tell `baked` before). */
export const lookUp = (clips: Clip[]) => Promise.all(clips.filter((c) => bakeable(c) && makerOf(c)).map((c) => open(c)));
export const useBake = (c: Clip) => useStore(bakes, (s) => s.map[keyOf(c)]);

let seen: { project: unknown; media: unknown; stab: unknown } = { project: null, media: null, stab: null };
let settle = 0;
function look() {
  const { project, media, stab } = editor.get();
  if (seen.project === project && seen.media === media && seen.stab === stab) return;
  seen = { project, media, stab };
  clearTimeout(settle); // not at every step of a trim
  settle = window.setTimeout(async () => {
    const clips = allClips(editor.get().project).filter((c) => bakeable(c));
    await lookUp(clips);
    for (const c of clips) ensureBaked(c);
  }, 700);
}
editor.subscribe(look);
export const lookAgain = () => { seen.project = null; look(); };
