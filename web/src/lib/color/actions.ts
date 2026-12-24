// One-click color for clips: Auto color, Match color, Copy / Paste color.
// Plain exported functions (the UI and the MCP tools call the same ones).

import { editor, ensureLuts, getLut, labelNext, setProject, toast } from '../editor';
import { Clip, ClipAdjust, DEFAULT_ADJUST, clipDur } from '../project';
import { applyKeyframes, sourceTimeAt } from '../anim';
import { adjustParams } from '../compose';
import { bakeGrade } from '../grade';
import { sampleLut } from '../lut';
import { analysisSize, readFrames } from '../ai/frames';
import { Samples, colorStats, joinSamples, mapSamples, samplesFromRGBA, ColorStats } from './analyze';
import { AutoColorResult, MatchColorResult, SOLVED_KEYS, solveAutoColor, solveMatchColor } from './autocolor';

const gradable = (c: Clip | undefined): c is Clip => !!c && (c.kind === 'video' || c.kind === 'image') && !!c.media;
const clipById = (id: string) => editor.get().project.clips.find((c) => c.id === id);

/** Source pixels of a clip at clip-local times (decoded like the export decodes them). */
export async function clipSamples(c: Clip, locals: number[], long = 192): Promise<Samples> {
  const m = editor.get().media.find((x) => x.name === c.media);
  if (!m) throw new Error(`${c.media} is not in the media library`);
  const { w, h } = analysisSize(m.width || 1920, m.height || 1080, long);
  const fps = editor.get().project.canvas.fps || 30;
  const list: Samples[] = [];
  const times = c.kind === 'image' ? [0] : locals;
  for (const local of times) {
    const src = c.kind === 'image' ? 0 : Math.max(0, sourceTimeAt(c, Math.max(0, Math.min(clipDur(c) - 1e-3, local))));
    await readFrames({ media: c.media!, from: src, dur: 1 / fps, fps, w, h }, (_i, rgba) => { list.push(samplesFromRGBA(rgba, w, h, 6000)); });
  }
  if (!list.length) throw new Error(`Couldn't read a frame of ${c.media}`);
  return joinSamples(list);
}

/** A clip's filter LUT (applied before its adjustments) as a per-pixel function, or null. */
function filterFn(a: ClipAdjust) {
  const lut = a.lut?.id ? getLut(a.lut.id) : null;
  if (!lut) return null;
  const k = (a.lut.intensity ?? 100) / 100;
  const l = new Float32Array(3);
  return (r: number, g: number, b: number, o: Float32Array) => {
    sampleLut(lut, r, g, b, l);
    o[0] = r + (l[0] - r) * k; o[1] = g + (l[1] - g) * k; o[2] = b + (l[2] - b) * k;
  };
}

/** The clip's whole own grade (filter + adjustments) baked like compose.ts bakes it, as a per-pixel function. */
function clipGradeFn(a: ClipAdjust) {
  const lut = bakeGrade(adjustParams({ ...DEFAULT_ADJUST, ...a }), a.lut?.id ? getLut(a.lut.id) : null, 33);
  return (r: number, g: number, b: number, o: Float32Array) => sampleLut(lut, r, g, b, o);
}

/** Analysis frames: three moments across the clip (or one for photos). */
const spread = (c: Clip) => { const d = clipDur(c); return [d * 0.2, d * 0.5, d * 0.8]; };

/** Write solved adjustments into clips (one undo step); keyframes on the solved fields are dropped. */
function writeAdjust(updates: Map<string, ClipAdjust>, label: string) {
  labelNext(label);
  setProject((p) => ({
    ...p,
    clips: p.clips.map((c) => {
      const a = updates.get(c.id);
      if (!a) return c;
      const kf = { ...c.kf };
      for (const k of SOLVED_KEYS) delete kf['adjust.' + k];
      return { ...c, adjust: a, kf };
    }),
  }));
}

/** Turn on the before / after split so the change can be judged. */
function showCompare() {
  if (editor.get().split === null) editor.set({ split: 0.5 });
}

/**
 * Auto color for clips: white balance, exposure / contrast and a gentle
 * saturation fix, written into each clip's Adjust settings.
 */
export async function autoColor(ids: string[] = editor.get().selection, opts: { strength?: number; compare?: boolean } = {}): Promise<{ id: string; result: AutoColorResult }[]> {
  await ensureLuts();
  const clips = ids.map(clipById).filter(gradable);
  if (!clips.length) throw new Error('Select a video or photo clip first');
  const out: { id: string; result: AutoColorResult }[] = [];
  const updates = new Map<string, ClipAdjust>();
  for (const c of clips) {
    const a = { ...DEFAULT_ADJUST, ...c.adjust };
    let s = await clipSamples(c, spread(c));
    const f = filterFn(a);
    if (f) s = mapSamples(s, f);
    const result = solveAutoColor(s, a, opts);
    updates.set(c.id, result.adjust);
    out.push({ id: c.id, result });
  }
  writeAdjust(updates, clips.length > 1 ? `Auto color (${clips.length} clips)` : 'Auto color');
  if (opts.compare !== false) showCompare();
  return out;
}

/** The reference picture for Match color: the clip as it looks in the edit (its own grade applied) at a moment. */
export async function referenceSamples(refId: string, time?: number): Promise<Samples> {
  await ensureLuts();
  const ref = clipById(refId);
  if (!gradable(ref)) throw new Error('The reference must be a video or photo clip');
  const t = time ?? editor.get().time;
  const inside = t >= ref.start && t < ref.start + clipDur(ref);
  const local = inside ? t - ref.start : clipDur(ref) / 2;
  const s = await clipSamples(ref, [local]);
  const rc = applyKeyframes(ref, local);
  return mapSamples(s, clipGradeFn({ ...DEFAULT_ADJUST, ...rc.adjust }));
}

/**
 * Match color: make the clips' color follow a reference clip (at `time` when
 * the playhead is over it, else its middle).
 */
export async function matchColor(ids: string[], refId: string, opts: { time?: number; compare?: boolean } = {}): Promise<{ id: string; result: MatchColorResult }[]> {
  await ensureLuts();
  const clips = ids.filter((id) => id !== refId).map(clipById).filter(gradable);
  if (!clips.length) throw new Error('Select the clips to fix (other than the reference)');
  const ref = await referenceSamples(refId, opts.time);
  const out: { id: string; result: MatchColorResult }[] = [];
  const updates = new Map<string, ClipAdjust>();
  for (const c of clips) {
    const a = { ...DEFAULT_ADJUST, ...c.adjust };
    let s = await clipSamples(c, spread(c));
    const f = filterFn(a);
    if (f) s = mapSamples(s, f);
    const result = solveMatchColor(s, ref, a);
    updates.set(c.id, result.adjust);
    out.push({ id: c.id, result });
  }
  writeAdjust(updates, clips.length > 1 ? `Match color (${clips.length} clips)` : 'Match color');
  if (opts.compare !== false) showCompare();
  return out;
}

/** Color statistics of a clip as it looks in the edit (for checks and AI tools). */
export async function clipColorStats(id: string, time?: number): Promise<ColorStats> {
  await ensureLuts();
  return colorStats(await referenceSamples(id, time));
}

// ---------------------------------------------------------------- copy / paste

interface Copied { adjust: ClipAdjust; kf: Record<string, NonNullable<Clip['kf']>[string]>; from: string }
let copied: Copied | null = null;
const listeners = new Set<() => void>();

export function copiedColor() { return copied; }
export function onCopiedColor(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }

/** Remember a clip's color settings (Adjust: filter, light, color, curves, wheels, HSL and their keyframes). */
export function copyColor(id: string = editor.get().selection[0]) {
  const c = clipById(id);
  if (!gradable(c)) throw new Error('Select a video or photo clip to copy its color');
  const kf = Object.fromEntries(Object.entries(c.kf ?? {}).filter(([k]) => k.startsWith('adjust.')));
  copied = { adjust: structuredClone({ ...DEFAULT_ADJUST, ...c.adjust }), kf: structuredClone(kf), from: c.id };
  listeners.forEach((f) => f());
  return copied;
}

/** Give clips the copied color settings (one undo step). Returns how many clips changed. */
export function pasteColor(ids: string[] = editor.get().selection): number {
  if (!copied) throw new Error('Copy a clip\'s color first');
  const src = copied;
  const targets = new Set(ids.map(clipById).filter(gradable).map((c) => c.id));
  if (!targets.size) throw new Error('Select the video or photo clips to paste onto');
  labelNext(targets.size > 1 ? `Paste color (${targets.size} clips)` : 'Paste color');
  setProject((p) => ({
    ...p,
    clips: p.clips.map((c) => {
      if (!targets.has(c.id)) return c;
      const kf = Object.fromEntries(Object.entries(c.kf ?? {}).filter(([k]) => !k.startsWith('adjust.')));
      return { ...c, adjust: structuredClone(src.adjust), kf: { ...kf, ...structuredClone(src.kf) } };
    }),
  }));
  return targets.size;
}

/** Reset a clip's color settings (Adjust) to neutral. */
export function resetColor(ids: string[] = editor.get().selection) {
  const set = new Set(ids);
  labelNext('Reset color');
  setProject((p) => ({
    ...p,
    clips: p.clips.map((c) => set.has(c.id) ? { ...c, adjust: DEFAULT_ADJUST, kf: Object.fromEntries(Object.entries(c.kf ?? {}).filter(([k]) => !k.startsWith('adjust.'))) } : c),
  }));
}

/** UI wrappers: run with a toast instead of throwing. */
export async function runAutoColor(ids?: string[]) {
  try {
    toast('Analyzing color…');
    const r = await autoColor(ids);
    const weak = r.some((x) => !x.result.report.whiteBalanced);
    toast(`Auto color applied to ${r.length} clip${r.length > 1 ? 's' : ''}${weak ? ' · no gray or white areas found, so white balance was left as shot' : ''} · fine-tune below`);
  } catch (e) { toast((e as Error).message); }
}

export async function runMatchColor(ids: string[], refId: string) {
  try {
    toast('Matching color…');
    const r = await matchColor(ids, refId);
    const avg = (k: 'before' | 'after') => r.reduce((s, x) => s + x.result[k], 0) / r.length;
    toast(`Matched ${r.length} clip${r.length > 1 ? 's' : ''} · difference ${avg('before').toFixed(1)} → ${avg('after').toFixed(1)}`);
  } catch (e) { toast((e as Error).message); }
}
