// Auto reframe: change the edit's aspect ratio (16:9 -> 9:16, 1:1, 4:5...)
// and keep the subject in the picture.
//
// For each video clip, small frames are read a few times per second and the
// subject is found on the Mac (MediaPipe face detector + object detector,
// Apache-2.0 models): a face if there is one, else a person, else the largest
// object, sticking with the same subject from frame to frame. The camera path
// then follows it like a camera operator would: it holds while the subject
// stays inside a dead zone, moves when it leaves, re-centers slowly when it
// settles, and is smoothed both ways in time (no jitter, eased starts and
// stops). The result is written as x / y / scale keyframes on the clip (fit =
// fill), so the user can still adjust the framing.

import { createStore, useStore } from '../store';
import { editor, setProject, toast } from '../editor';
import { Canvas, Clip, DEFAULT_CROP, Keyframe, Project, canvasFor, clipDur, remapped } from '../project';
import { localTimeOf, sourceSpan, sourceTimeAt } from '../anim';
import { stabUrl } from '../stabilize';
import { api } from '../api';
import { loadFaceDetector, loadObjectDetector, pixelCanvas } from './vision';
import { analysisSize, readFrames } from './frames';
import { simplify, smoothSamples, toKeyframes, Sample } from './path';

export type Follow = 'calm' | 'normal' | 'fast';
export interface ReframeOptions {
  aspect: string; // '9:16'
  follow: Follow;
  zoom: number; // % (100 = just fill the canvas)
  clips: string[]; // clip ids to reframe
}

export interface ReframeState { running: boolean; label: string; progress: number }
export const reframeState = createStore<ReframeState>({ running: false, label: '', progress: 0 });
export const useReframeState = <U>(sel: (s: ReframeState) => U) => useStore(reframeState, sel);

let cancelFlag = false;
let abort: AbortController | null = null;
export function cancelReframe() {
  cancelFlag = true;
  abort?.abort();
}

const FOLLOW: Record<Follow, { dead: number; tau: number }> = {
  calm: { dead: 0.14, tau: 0.6 },
  normal: { dead: 0.08, tau: 0.3 },
  fast: { dead: 0.03, tau: 0.12 },
};

/** Samples per second of source for detection. */
const DETECT_FPS = 6;
const DETECT_SIDE = 512;

interface Subject { x: number; y: number; w: number; h: number; kind: 'face' | 'person' | 'object' } // source coords 0..1

const det = pixelCanvas();

/** Find candidate subjects in a frame (source coords). */
async function detect(src: HTMLCanvasElement, w: number, h: number): Promise<Subject[]> {
  const out: Subject[] = [];
  const [fd, od] = await Promise.all([loadFaceDetector(), loadObjectDetector()]);
  for (const d of fd.detect(src).detections) {
    const b = d.boundingBox;
    if (!b || (d.categories[0]?.score ?? 0) < 0.5) continue;
    out.push({ x: (b.originX + b.width / 2) / w, y: (b.originY + b.height / 2) / h, w: b.width / w, h: b.height / h, kind: 'face' });
  }
  for (const d of od.detect(src).detections) {
    const b = d.boundingBox;
    const cat = d.categories[0];
    if (!b || !cat || cat.score < 0.4) continue;
    out.push({ x: (b.originX + b.width / 2) / w, y: (b.originY + b.height / 2) / h, w: b.width / w, h: b.height / h, kind: cat.categoryName === 'person' ? 'person' : 'object' });
  }
  return out;
}

/** Where the subject wants the picture's center (source coords): faces with headroom, people by their upper body. */
function aimOf(s: Subject): { x: number; y: number } {
  if (s.kind === 'face') return { x: s.x, y: s.y + s.h * 0.35 };
  if (s.kind === 'person') return { x: s.x, y: s.y - s.h * 0.2 };
  return { x: s.x, y: s.y };
}

/** Pick the subject: same one as before when possible, faces over people over objects, bigger and more central first. */
function choose(cands: Subject[], prev: Subject | null): Subject | null {
  if (!cands.length) return null;
  const rank = { face: 3, person: 2, object: 1 };
  let best: Subject | null = null, score = -Infinity;
  for (const c of cands) {
    let s = rank[c.kind] * 2 + Math.sqrt(c.w * c.h) * 4 - Math.hypot(c.x - 0.5, c.y - 0.5) * 0.5;
    if (prev) {
      const d = Math.hypot(c.x - prev.x, c.y - prev.y);
      s += (c.kind === prev.kind ? 3 : 0) - d * 12; // stick with the same subject
    }
    if (s > score) { score = s; best = c; }
  }
  return best;
}

/** The part of the (cropped) source that the new canvas shows: fraction of its width/height. */
function window(canvas: { w: number; h: number }, sw: number, sh: number, zoom: number) {
  const k = Math.max(canvas.w / sw, canvas.h / sh) * (zoom / 100);
  return { fw: Math.min(1, canvas.w / (k * sw)), fh: Math.min(1, canvas.h / (k * sh)), k };
}

/**
 * A camera-operator path: hold still while the subject stays inside a dead
 * zone, follow it (no lag) once it leaves, settle again when it stops; then
 * zero-phase smoothing, which turns starts and stops into gentle eases.
 */
export function cameraPath(aim: { t: number; x: number; y: number }[], fw: number, fh: number, follow: Follow): { t: number; x: number; y: number }[] {
  if (!aim.length) return [];
  const f = FOLLOW[follow];
  const dzx = f.dead * fw, dzy = f.dead * fh;
  const settle = 0.5; // s the subject must stay put before the camera holds again
  const out: { t: number; x: number; y: number }[] = [];
  let holding = true;
  let ax = aim[0].x, ay = aim[0].y;
  for (let i = 0; i < aim.length; i++) {
    const p = aim[i];
    if (holding && (Math.abs(p.x - ax) > dzx || Math.abs(p.y - ay) > dzy)) holding = false;
    if (!holding) {
      // Still if it hasn't moved more than half the dead zone over the last `settle` seconds.
      let j = i;
      while (j > 0 && p.t - aim[j - 1].t <= settle) j--;
      const span = p.t - aim[j].t;
      let still = span >= settle * 0.8;
      for (let k = j; k <= i && still; k++) if (Math.abs(aim[k].x - p.x) > dzx / 2 || Math.abs(aim[k].y - p.y) > dzy / 2) still = false;
      if (still) { holding = true; ax = p.x; ay = p.y; }
    }
    out.push(holding ? { t: p.t, x: ax, y: ay } : { t: p.t, x: p.x, y: p.y });
  }
  // Zero-phase smoothing with time constant tau.
  const dt = aim.length > 1 ? (aim[aim.length - 1].t - aim[0].t) / (aim.length - 1) : 1;
  const k = 1 - Math.exp(-Math.max(1e-3, Math.abs(dt)) / f.tau);
  const sm = smoothSamples(out.map((p) => ({ t: p.t, v: [p.x, p.y] })), k);
  return sm.map((s) => ({ t: s.t, x: Math.max(fw / 2, Math.min(1 - fw / 2, s.v[0])), y: Math.max(fh / 2, Math.min(1 - fh / 2, s.v[1])) }));
}

/** Layer position (canvas fraction) that puts cropped-source point (u, v) at the canvas center. */
function layerPos(u: number, v: number, c: Clip, boxW: number, boxH: number, canvas: { w: number; h: number }) {
  const lx = c.flipH ? 1 - u : u, ly = c.flipV ? 1 - v : v;
  return { x: (canvas.w / 2 - (lx - 0.5) * boxW) / canvas.w, y: (canvas.h / 2 - (ly - 0.5) * boxH) / canvas.h };
}

/** Analyze one clip and return its new framing (keyframes or a fixed position). */
async function reframeClip(c: Clip, canvas: { w: number; h: number }, opts: ReframeOptions, report: (p: number) => void) {
  const s = editor.get();
  const item = s.media.find((m) => m.name === c.media);
  if (!item || !c.media) return null;
  const cr = c.crop ?? DEFAULT_CROP;
  const sw = Math.max(1, item.width * (1 - cr.l - cr.r)), sh = Math.max(1, item.height * (1 - cr.t - cr.b));
  const win = window(canvas, sw, sh, opts.zoom);
  const boxW = sw * win.k, boxH = sh * win.k;
  const toCropped = (x: number, y: number) => ({ x: (x - cr.l) / Math.max(1e-6, 1 - cr.l - cr.r), y: (y - cr.t) / Math.max(1e-6, 1 - cr.t - cr.b) });
  const { w, h } = analysisSize(item.width, item.height, DETECT_SIDE);

  const aims: { t: number; x: number; y: number }[] = [];
  let prev: Subject | null = null;
  let lostFor = 0;
  const handle = async (local: number, rgba: Uint8Array) => {
    const cv = det.put(rgba, w, h);
    const cands = (await detect(cv, w, h)).map((d) => {
      const p = toCropped(d.x, d.y);
      return { ...d, x: p.x, y: p.y, w: d.w / (1 - cr.l - cr.r), h: d.h / (1 - cr.t - cr.b) };
    }).filter((d) => d.x > -0.05 && d.x < 1.05 && d.y > -0.05 && d.y < 1.05);
    // Stay with the current subject through short misses (~1 s).
    const pick = choose(cands, prev);
    if (pick && (!prev || lostFor > DETECT_FPS || Math.hypot(pick.x - prev.x, pick.y - prev.y) < 0.35 || pick.kind === prev.kind)) {
      prev = pick; lostFor = 0;
      const a = aimOf(pick);
      aims.push({ t: local, x: a.x, y: a.y });
    } else {
      lostFor++;
    }
  };

  if (c.kind === 'image') {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = (await api.prepare(c.media)).url;
    await img.decode();
    det.draw(img, w, h);
    await handle(0, new Uint8Array(det.ctx.getImageData(0, 0, w, h).data.buffer));
  } else {
    const stab = c.stabilize !== 'off' && stabUrl(c) ? c.stabilize : null;
    const { from: a, to: b } = sourceSpan(c);
    const srcFps = Math.min(60, item.fps || 30);
    // Every `step`-th source frame (reading at the source rate keeps each frame's time exact).
    const fps = Math.round(srcFps);
    const step = c.freeze ? 1 : Math.max(1, Math.round(fps / (DETECT_FPS * Math.max(1, Math.min(4, c.speed || 1)))));
    const total = Math.max(1, Math.ceil(((b - a) * fps) / step));
    abort = new AbortController();
    await readFrames({ media: c.media, from: a, dur: c.freeze ? 1 / fps : b - a, fps, w, h, stab }, async (i, rgba) => {
      if (cancelFlag) throw new Error('canceled');
      if (i % step) return;
      const src = a + i / fps;
      await handle(c.freeze ? 0 : remapped(c) ? src : localTimeOf(c, src), rgba);
      report(Math.min(1, (i / step + 1) / total));
      if ((i / step) % 3 === 0) await new Promise((r) => setTimeout(r, 0));
    }, abort.signal);
  }
  aims.sort((p, q) => p.t - q.t);
  if (remapped(c) && aims.length) {
    // Time keyframes show a moment of the source once, twice or never: what was found, along the clip.
    const seen = aims.splice(0);
    for (let t = 0, dur = clipDur(c); t <= dur; t += 1 / DETECT_FPS) {
      const src = sourceTimeAt(c, t);
      const near = seen.reduce((m, x) => (Math.abs(x.t - src) < Math.abs(m.t - src) ? x : m));
      aims.push({ ...near, t });
    }
  }
  const center = { x: 0.5, y: 0.5 };
  if (!aims.length) aims.push({ t: 0, ...center });
  const path = cameraPath(aims, win.fw, win.fh, opts.follow);
  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  const samples: Sample[] = path.map((p) => { const L = layerPos(p.x, p.y, c, boxW, boxH, canvas); return { t: p.t, v: [L.x, L.y] }; });
  const keys = simplify(samples, [0.6 / canvas.w, 0.6 / canvas.h]);
  const moving = keys.length > 1 && keys.some((k) => Math.abs(k.v[0] - keys[0].v[0]) > 0.5 / canvas.w || Math.abs(k.v[1] - keys[0].v[1]) > 0.5 / canvas.h);
  return { x: r4(samples[0].v[0]), y: r4(samples[0].v[1]), keys: moving ? keys : null, found: aims.length };
}

/**
 * The project in a new shape, with the given clips following their subject.
 * Pure but for the analysis; null when it was canceled.
 */
export async function reframeProject(p: Project, opts: ReframeOptions, report: (progress: number, label: string) => void = () => {}): Promise<{ project: Project; found: number } | null> {
  const canvas: Canvas = { ...p.canvas, ...canvasFor(opts.aspect, Math.min(p.canvas.w, p.canvas.h)), auto: false };
  const clips = p.clips.filter((c) => opts.clips.includes(c.id) && (c.kind === 'video' || c.kind === 'image') && c.media);
  await Promise.all([loadFaceDetector(), loadObjectDetector()]);
  const results = new Map<string, Awaited<ReturnType<typeof reframeClip>>>();
  for (let i = 0; i < clips.length; i++) {
    const label = clips.length > 1 ? `Finding the subject · clip ${i + 1} of ${clips.length}` : 'Finding the subject…';
    report(i / clips.length, label);
    results.set(clips[i].id, await reframeClip(clips[i], canvas, opts, (q) => report((i + q) / clips.length, label)));
  }
  if (cancelFlag) return null;
  const project = {
    ...p,
    canvas,
    clips: p.clips.map((c) => {
      const r = results.get(c.id);
      if (!r) return c;
      const kf: Record<string, Keyframe[]> = { ...c.kf };
      delete kf.x; delete kf.y; delete kf.scale;
      if (r.keys) {
        kf.x = toKeyframes(r.keys, 0, (v) => Math.round(v * 10000) / 10000);
        kf.y = toKeyframes(r.keys, 1, (v) => Math.round(v * 10000) / 10000);
        if (kf.x.every((k) => k.v === kf.x[0].v)) delete kf.x;
        if (kf.y.every((k) => k.v === kf.y[0].v)) delete kf.y;
      }
      return { ...c, fit: 'cover' as const, scale: opts.zoom, rotation: 0, x: r.x, y: r.y, kf };
    }),
  };
  return { project, found: [...results.values()].filter((r) => r && r.found > 0).length };
}

/** Hold the subject finder for a job made of several reframes (the shorts maker). */
export function beginReframing() { cancelFlag = false; }

/** Run auto reframe: set the canvas aspect, then reframe the given clips. */
export async function autoReframe(opts: ReframeOptions): Promise<boolean> {
  if (reframeState.get().running) return false;
  cancelFlag = false;
  reframeState.set({ running: true, label: 'Loading the subject finder…', progress: 0 });
  try {
    const r = await reframeProject(editor.get().project, opts, (progress, label) => reframeState.set({ progress, label }));
    if (!r) return false;
    const framed = new Map(r.project.clips.filter((c) => opts.clips.includes(c.id)).map((c) => [c.id, c]));
    // One undo step: canvas + every clip's new framing.
    setProject((p) => ({
      ...p,
      canvas: r.project.canvas,
      clips: p.clips.map((c) => { const f = framed.get(c.id); return f ? { ...c, fit: f.fit, scale: f.scale, rotation: f.rotation, x: f.x, y: f.y, kf: f.kf } : c; }),
    }));
    toast(r.found ? `Reframed to ${opts.aspect}` : `Reframed to ${opts.aspect} (no subject found, centered)`);
    return true;
  } catch (err) {
    if ((err as Error).message !== 'canceled' && (err as Error).name !== 'AbortError') toast(`Auto reframe failed: ${(err as Error).message}`);
    return false;
  } finally {
    abort = null;
    reframeState.set({ running: false, label: '', progress: 0 });
  }
}
