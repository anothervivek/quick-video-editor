// 3D clips: loads .glb files (in a worker, once per file), and draws a clip's
// model into a texture of the Renderer. Parsing is in model/glb.ts, the pieces
// in model/chunks.ts, the graphics in model/draw.ts.

import type { Canvas, Clip, ModelLook } from './project';
import { DEFAULT_MODEL } from './project';
import { hasKeyframes, keyframeValue } from './anim';
import type { Renderer } from './renderer';
import { registerSource } from './sources';
import type { ModelCut } from './model/chunks';
import { ModelPainter, type Model } from './model/draw';

// ---------------------------------------------------------------- files

interface Entry { job: Promise<Model>; model: Model | null; error: string | null; cuts: Map<number, ModelCut>; cutting: Map<number, Promise<ModelCut>>; used: number }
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
      model: null, error: null, cuts: new Map(), cutting: new Map(), used: 0,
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

function cutOf(name: string, e: Entry, seed: number): Promise<ModelCut> {
  const have = e.cuts.get(seed);
  if (have) return Promise.resolve(have);
  let job = e.cutting.get(seed);
  if (!job) {
    job = e.job.then((m) => work<{ cut: ModelCut }>({ type: 'cut', positions: m.positions, normals: m.normals, indices: m.indices, seed })).then(({ cut }) => {
      e.cutting.delete(seed);
      if (e.cuts.size >= KEEP_CUTS) e.cuts.delete(e.cuts.keys().next().value!);
      e.cuts.set(seed, cut);
      listeners.forEach((l) => l(name, null));
      return cut;
    });
    job.catch(() => {});
    e.cutting.set(seed, job);
  }
  return job;
}

/** Forget a file's model (it was removed). */
export function forgetModel(name: string) {
  files.delete(name);
}

const seedOf = (v: number) => Math.round(v) || 0;
/** Does the clip ever come apart, or need the lines of the wire look? */
const needsCut = (c: Clip) => !!c.kf?.['model.break']?.length || (c.model?.break ?? 0) > 0 || c.model?.material === 'wire';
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
      if (needsCut(c)) for (const s of seedsOf(c)) await cutOf(c.media!, e, s);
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
  const look = { ...DEFAULT_MODEL, ...clip.model }, seed = seedOf(look.seed);
  let cut = e.cuts.get(seed) ?? null;
  if (!cut) {
    void cutOf(clip.media!, e, seed); // ready before somebody drags "Break apart"
    cut = [...e.cuts.values()].pop() ?? null;
  }
  const painter = painterOf(r), key = o.key ?? 'model:' + clip.id;
  // The texture has the clip's size on the canvas, in steps so an animated scale doesn't make a new one each frame.
  const size = Math.min(2, Math.max(0.25, Math.ceil(clip.scale / 25) / 4)), most = 4096 / Math.max(r.canvas.width, r.canvas.height);
  const k = Math.min(size, Math.max(1, most));
  const w = Math.max(2, Math.round(r.canvas.width * k)), h = Math.max(2, Math.round(r.canvas.height * k));
  const env = look.material === 'chrome' && o.env && r.hasTexture(o.env) ? o.env : null;
  const poses = posesOf(look, o.original ?? clip, local, o.canvas.fps || 30, hurried.get(r)?.() ? 5 : MOST_POSES);
  const same = JSON.stringify([clip.media, poses, w, h, r.isHdr, env, cut?.seed]);
  if (painter.drawn.get(key) === same && r.hasTexture(key) && (!env || o.envStill)) return key;
  painter.draw(key, e.model, cut, { poses, w, h, env });
  painter.drawn.set(key, same);
  return key;
}

const ANIMATED: (keyof ModelLook)[] = ['yaw', 'pitch', 'roll', 'dist', 'fov', 'break', 'spin', 'light'];
const MOST_POSES = 24;

/** The moments one frame shows: several while the shutter is open and the model moves, more for a bigger move. */
export function posesOf(look: ModelLook, c: Clip, local: number, fps: number, most = MOST_POSES): ModelLook[] {
  const open = Math.max(0, c.shutter ?? 0) / fps;
  if (!open || !ANIMATED.some((p) => hasKeyframes(c, 'model.' + p))) return [look];
  const at = (t: number): ModelLook => {
    const l = { ...look };
    for (const p of ANIMATED) if (c.kf['model.' + p]?.length) (l as unknown as Record<string, number>)[p] = keyframeValue(c.kf['model.' + p], t);
    return l;
  };
  // How far the surface travels, in model radii.
  const ts = [-0.5, -0.25, 0, 0.25, 0.5].map((q) => at(local + q * open)), rad = Math.PI / 180;
  let way = 0;
  for (let i = 1; i < ts.length; i++) {
    const a = ts[i - 1], b = ts[i];
    way += Math.abs(a.yaw - b.yaw) * rad + Math.abs(a.pitch - b.pitch) * rad + Math.abs(a.roll - b.roll) * rad
      + Math.abs(a.break - b.break) * (3 + 3 * Math.abs(look.spin)) + Math.abs(a.dist - b.dist) / Math.max(0.5, look.dist) + Math.abs(a.fov - b.fov) * rad * 1.5;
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
