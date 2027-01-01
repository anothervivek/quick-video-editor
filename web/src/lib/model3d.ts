// 3D clips: loads .glb files (in a worker, once per file), and draws a clip's
// model into a texture of the Renderer. Parsing is in model/glb.ts, the pieces
// in model/chunks.ts, the graphics in model/draw.ts.

import type { Canvas, Clip, ModelLook } from './project';
import { DEFAULT_MODEL } from './project';
import { keyframeValue, setPath } from './anim';
import type { Renderer } from './renderer';
import { registerSource } from './sources';
import type { CutHow, ModelCut } from './model/chunks';
import { ModelPainter, type Model } from './model/draw';

// ---------------------------------------------------------------- files

interface Entry { job: Promise<Model>; model: Model | null; error: string | null; cuts: Map<string, ModelCut>; cutting: Map<string, Promise<ModelCut>>; failed: Set<string>; used: number }
const files = new Map<string, Entry>();
const KEEP_BYTES = 800e6; // of models kept in memory; past it the longest unused one goes
const KEEP_CUTS = 12; // cuts kept per model
let clock = 0;

const listeners = new Set<(name: string, error: string | null) => void>();
/** Hear when a model (or its pieces) is ready to draw, or can't be read. */
export function onModels(fn: (name: string, error: string | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function work<T>(msg: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./model/model.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e) => { w.terminate(); if (e.data.error) reject(new Error(e.data.error)); else resolve(e.data as T); };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'The model can’t be read')); };
    w.postMessage(msg);
  });
}

const bytesOf = () => {
  let n = 0;
  for (const { model: m } of files.values()) if (m) n += m.positions.byteLength * 2 + m.uvs.byteLength + m.indices.byteLength + m.bitmaps.reduce((s, b) => s + (b ? b.width * b.height * 4 : 0), 0);
  return n;
};

function entryOf(name: string): Entry {
  let e = files.get(name);
  if (!e) {
    const n: Entry = {
      model: null, error: null, cuts: new Map(), cutting: new Map(), failed: new Set(), used: 0,
      job: work<{ model: Model }>({ type: 'load', url: new URL('/media/' + encodeURIComponent(name), location.href).href }).then((r) => {
        n.model = r.model;
        listeners.forEach((l) => l(name, null));
        return r.model;
      }, (err: Error) => {
        n.error = err.message;
        listeners.forEach((l) => l(name, err.message));
        throw err;
      }),
    };
    n.job.catch(() => {}); // reported above
    files.set(name, e = n);
  }
  e.used = ++clock;
  if (bytesOf() > KEEP_BYTES) {
    const old = [...files].filter(([, x]) => x.model && x !== e).sort((a, b) => a[1].used - b[1].used)[0];
    if (old) files.delete(old[0]);
  }
  return e;
}

const texts = new WeakMap<object, string>();
/** What tells one way to cut from another: the seed, the part that bends, the list of pieces. */
function cutKey(seed: number, how: CutHow): string {
  const text = (o?: object) => { if (!o) return ''; let t = texts.get(o); if (t === undefined) texts.set(o, t = JSON.stringify(o)); return t; };
  return [seed, text(how.part), text(how.pieces)].join('|');
}
const howOf = (l: Partial<ModelLook> = {}): CutHow => ({ part: l.part, pieces: l.pieces });

function cutOf(name: string, e: Entry, seed: number, how: CutHow): Promise<ModelCut> {
  const key = cutKey(seed, how), have = e.cuts.get(key);
  if (have) return Promise.resolve(have);
  let job = e.cutting.get(key);
  if (!job) {
    job = e.job.then((m) => work<{ cut: ModelCut }>({ type: 'cut', positions: m.positions, normals: m.normals, indices: m.indices, parts: m.parts, center: m.center, scale: m.scale, seed, how })).then(({ cut }) => {
      e.cutting.delete(key);
      if (e.cuts.size >= KEEP_CUTS) e.cuts.delete(e.cuts.keys().next().value!);
      e.cuts.set(key, cut);
      listeners.forEach((l) => l(name, null));
      return cut;
    });
    job.catch(() => { e.cutting.delete(key); e.failed.add(key); });
    e.cutting.set(key, job);
  }
  return job;
}

/** Forget a file's model (it was removed). */
export function forgetModel(name: string) {
  files.delete(name);
}

const seedOf = (v: number) => Math.round(v) || 0;
/** Does the clip ever come apart, crack or bend, or need the lines of the wire look? */
const needsCut = (c: Clip) => c.model?.material === 'wire' || (['break', 'cracks', 'bend'] as const).some((k) => !!c.kf?.['model.' + k]?.length || !!c.model?.[k]);
/** Every seed a clip shows (a keyframed one runs through the whole numbers between its keys). */
function seedsOf(c: Clip): number[] {
  const keys = c.kf?.['model.seed'];
  if (!keys?.length) return [seedOf(c.model?.seed ?? DEFAULT_MODEL.seed)];
  const v = keys.map((k) => seedOf(k.v)), lo = Math.min(...v), hi = Math.max(...v);
  return hi - lo < KEEP_CUTS ? Array.from({ length: hi - lo + 1 }, (_, i) => lo + i) : [...new Set(v)].slice(0, KEEP_CUTS);
}

const isModel = (c: Clip) => c.kind === 'model' && !!c.media;

/** Wait until the models of these clips can be drawn. Fails with a message when a file can't be read. */
export async function prepareModels(clips: readonly Clip[]): Promise<void> {
  for (const c of clips) {
    if (!isModel(c)) continue;
    const e = entryOf(c.media!);
    try {
      await e.job;
      if (needsCut(c)) for (const s of seedsOf(c)) await cutOf(c.media!, e, s, howOf(c.model));
    } catch (err) {
      throw new Error(`“${c.media}” can’t be read: ${(err as Error).message}`);
    }
  }
}

/** Is the clip's model still loading? (Asking starts it.) */
export function modelLoading(c: Clip): boolean {
  if (!isModel(c)) return false;
  const e = entryOf(c.media!);
  return !e.error && (!e.model || (needsCut(c) && !e.cuts.size));
}

/** Names of the objects in a model's file, to pick the part that bends. Empty while it loads. */
export function modelNames(file: string): string[] {
  const m = files.get(file)?.model;
  return m ? [...new Set(m.parts.flatMap((p) => p.names))] : [];
}

// ---------------------------------------------------------------- drawing

const hurried = new WeakMap<Renderer, () => boolean>();
/** While `on` says so (the player is playing) motion blur of this renderer uses few moments, to keep up. */
export function hurryModels(r: Renderer, on: () => boolean) {
  hurried.set(r, on);
}

const painters = new WeakMap<Renderer, ModelPainter>();
function painterOf(r: Renderer): ModelPainter {
  let p = painters.get(r);
  if (!p) {
    painters.set(r, p = new ModelPainter(r));
    // After a graphics reset everything is made again.
    r.canvas.addEventListener('webglcontextrestored', () => painters.delete(r), { once: true });
  }
  return p;
}

export interface ModelOptions {
  /** The clip with its keyframes, for motion blur (`clip` is the one at this moment). */
  original?: Clip;
  canvas: Canvas;
  /** Texture key of the picture a chrome model reflects. */
  env?: string | null;
  /** The env picture is the same one every time (a photo). */
  envStill?: boolean;
  /** Texture key to draw into; default 'model:<clip id>'. */
  key?: string;
}

/**
 * Draw clip's model at `local` seconds into a texture of the renderer: the
 * size of the clip's box, premultiplied, clear around the model. `clip` has its
 * keyframes applied. Returns the texture's key, or null while the file loads.
 */
export function drawModel(r: Renderer, clip: Clip, local: number, o: ModelOptions): string | null {
  if (!isModel(clip) || r.lost) return null;
  const e = entryOf(clip.media!);
  if (!e.model) return null;
  // The list of pieces is only for the cut.
  const { part, pieces, ...rest } = { ...DEFAULT_MODEL, ...clip.model }, look: ModelLook = rest, seed = seedOf(look.seed), want = cutKey(seed, { part, pieces });
  let cut = e.cuts.get(want) ?? null;
  if (!cut) {
    // Ready before somebody drags "Break apart". One at a time: dragging a side of the part asks for many.
    if (!e.cutting.size && !e.failed.has(want)) cutOf(clip.media!, e, seed, { part, pieces }).catch(() => {});
    cut = [...e.cuts.values()].pop() ?? null;
  }
  const painter = painterOf(r), key = o.key ?? 'model:' + clip.id;
  // The texture has the clip's size on the canvas, in steps so an animated scale doesn't make a new one each frame.
  const size = Math.min(2, Math.max(0.25, Math.ceil(clip.scale / 25) / 4)), most = 4096 / Math.max(r.canvas.width, r.canvas.height);
  const k = Math.min(size, Math.max(1, most));
  const w = Math.max(2, Math.round(r.canvas.width * k)), h = Math.max(2, Math.round(r.canvas.height * k));
  const env = look.material === 'chrome' && o.env && r.hasTexture(o.env) ? o.env : null;
  const poses = posesOf(look, o.original ?? clip, local, o.canvas.fps || 30, hurried.get(r)?.() ? 5 : MOST_POSES);
  const same = JSON.stringify([clip.media, poses, w, h, r.isHdr, env, cut && numberOf(cut)]);
  if (painter.drawn.get(key) === same && r.hasTexture(key) && (!env || o.envStill)) return key;
  painter.draw(key, e.model, cut, { poses, w, h, env });
  painter.drawn.set(key, same);
  return key;
}

const numbers = new WeakMap<ModelCut, number>();
let cutsSeen = 0;
const numberOf = (c: ModelCut) => { let n = numbers.get(c); if (!n) numbers.set(c, n = ++cutsSeen); return n; };

const MOST_POSES = 24;

/** The moments one frame shows: several while the shutter is open and the model moves, more for a bigger move. */
export function posesOf(look: ModelLook, c: Clip, local: number, fps: number, most = MOST_POSES): ModelLook[] {
  const open = Math.max(0, c.shutter ?? 0) / fps;
  const moving = open ? Object.keys(c.kf ?? {}).filter((p) => p.startsWith('model.') && p !== 'model.seed' && c.kf[p].length) : [];
  if (!moving.length) return [look];
  const at = (t: number): ModelLook => moving.reduce((l, p) => setPath(l, p.slice(6), keyframeValue(c.kf[p], t)), look);
  // How far the surface travels, in model radii.
  const ts = [-0.5, -0.25, 0, 0.25, 0.5].map((q) => at(local + q * open)), rad = Math.PI / 180;
  let way = 0;
  for (let i = 1; i < ts.length; i++) {
    const a = ts[i - 1], b = ts[i];
    way += Math.abs(a.yaw - b.yaw) * rad + Math.abs(a.pitch - b.pitch) * rad + Math.abs(a.roll - b.roll) * rad
      + Math.abs(a.break - b.break) * (3 + 3 * Math.abs(look.spin)) + Math.abs(a.dist - b.dist) / Math.max(0.5, look.dist) + Math.abs(a.fov - b.fov) * rad * 1.5
      + Math.abs((a.bend ?? 0) - (b.bend ?? 0)) * rad;
  }
  const n = Math.min(most, Math.ceil(way / 0.012));
  if (n < 2) return [look];
  return Array.from({ length: n }, (_, i) => at(local + ((i + 0.5) / n - 0.5) * open));
}


// How compose.ts gets the picture of a 3D clip.
registerSource('model', (clip, original, local, ctx) => {
  const ref = clip.model?.env, env = ref ? ctx.resolveInput(ref, 'env') : null;
  // Read by another clip (its input) it may show another moment: a texture of its own.
  const path = ctx.state.scope?.path ?? [], key = ['model:' + clip.id, ...path].join('>');
  if (ctx.state.dry) return key;
  const envStill = !!ref?.media && ctx.state.media.find((m) => m.name === ref.media)?.kind === 'image';
  return drawModel(ctx.renderer, clip, local, { original, canvas: ctx.project.canvas, env, envStill, key });
}, { prepare: prepareModels });
