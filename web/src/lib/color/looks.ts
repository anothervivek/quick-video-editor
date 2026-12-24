// Built-in color looks: named combinations of the clip's own Color settings
// (sliders, wheels, curves, HSL). No image files and no extra shaders: a look
// is a few numbers, baked into the clip's LUT like any manual grade, so it
// previews and exports exactly and costs nothing to ship.
//
// A look sits on top of the clip's own corrections: applying one adds its
// values (scaled by Amount) to the clip's settings, and switching or removing
// it takes the previous look's share back out first. Curves are the exception:
// a look that uses a curve channel replaces it.

import { editor, labelNext, setProject } from '../editor';
import { Clip, ClipAdjust, DEFAULT_ADJUST } from '../project';
import { adjustParams } from '../compose';
import { bakeGrade, DEFAULT_PARAMS, HslBand, HslShift, HSL_BANDS, Wheel } from '../grade';
import { sampleLut } from '../lut';
import { IDENTITY_CURVE, Pt } from '../curves';
import { createStore } from '../store';

const SCALARS = ['exposure', 'brightness', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temperature', 'tint', 'vibrance', 'saturation', 'hue', 'fade', 'vignette', 'sharpen'] as const;
type Scalar = (typeof SCALARS)[number];
type WheelKey = 'shadows' | 'midtones' | 'highlights';
type CurveKey = 'rgb' | 'r' | 'g' | 'b';
const WHEELS: WheelKey[] = ['shadows', 'midtones', 'highlights'];
const CURVES: CurveKey[] = ['rgb', 'r', 'g', 'b'];

export interface LookParams extends Partial<Record<Scalar, number>> {
  wheels?: Partial<Record<WheelKey, Wheel>>;
  curves?: Partial<Record<CurveKey, Pt[]>>;
  hsl?: Partial<Record<HslBand, Partial<HslShift>>>;
}
/** What a clip remembers about its look, so it can be changed or taken off again. */
export interface AppliedLook { id: string; name: string; amount: number; p: LookParams }

export const LOOK_GROUPS = ['Cinematic', 'Film', 'Vintage', 'Moody', 'Portrait', 'Vivid', 'B&W'] as const;
export type LookGroup = (typeof LOOK_GROUPS)[number];
export interface LookDef { id: string; name: string; group: LookGroup; p: LookParams }

/** A wheel push: hue in degrees (0 red, 60 yellow, 180 teal, 240 blue), amount 0..1, luminance -100..100. */
const w = (hue: number, amt: number, l = 0): Wheel => ({ x: +(Math.sin((hue * Math.PI) / 180) * amt).toFixed(3), y: +(-Math.cos((hue * Math.PI) / 180) * amt).toFixed(3), l });
/** S-curve of strength k (0.03 gentle .. 0.08 strong). */
const S = (k: number): Pt[] => [[0, 0], [0.25, 0.25 - k], [0.75, 0.75 + k], [1, 1]];
/** Lifted blacks / lowered whites (a matte print). */
const matte = (lo: number, hi = 1): Pt[] => [[0, lo], [0.5, 0.5 + lo / 4], [1, hi]];
/** A single channel bent through mid gray: lo at black, mid at 0.5, hi at white. */
const tone = (lo: number, mid: number, hi: number): Pt[] => [[0, lo], [0.5, mid], [1, hi]];

const L = (id: string, name: string, group: LookGroup, p: LookParams): LookDef => ({ id, name, group, p });

export const LOOKS: LookDef[] = [
  // ---- Cinematic
  L('teal-orange', 'Teal & orange', 'Cinematic', { contrast: 15, saturation: 5, wheels: { shadows: w(195, 0.35), highlights: w(32, 0.25) }, hsl: { orange: { s: 10 } } }),
  L('blockbuster', 'Blockbuster', 'Cinematic', { contrast: 25, vibrance: 15, blacks: -10, wheels: { shadows: w(190, 0.45), highlights: w(36, 0.3) } }),
  L('desert', 'Desert', 'Cinematic', { temperature: 25, tint: 5, contrast: 10, highlights: -15, fade: 10, saturation: -10, hsl: { blue: { s: -40 }, aqua: { s: -30 } } }),
  L('neo-city', 'Neo city', 'Cinematic', { temperature: -20, tint: 10, contrast: 20, wheels: { shadows: w(225, 0.35) }, hsl: { purple: { s: 20 }, magenta: { s: 20 } } }),
  L('arctic', 'Arctic', 'Cinematic', { temperature: -30, saturation: -20, exposure: 5, highlights: -10, fade: 10 }),
  L('golden-hour', 'Golden hour', 'Cinematic', { temperature: 30, tint: 6, shadows: 10, vibrance: 15, wheels: { highlights: w(42, 0.3) } }),
  L('bleach', 'Bleach bypass', 'Cinematic', { saturation: -45, contrast: 35, blacks: -10, whites: 10, fade: 5 }),

  // ---- Film
  L('soft-400', 'Soft 400', 'Film', { temperature: 8, saturation: -10, contrast: -5, fade: 15, wheels: { shadows: w(200, 0.15) }, hsl: { orange: { s: -5, l: 5 }, green: { h: 15, s: -20 } } }),
  L('slide-100', 'Slide 100', 'Film', { saturation: 30, contrast: 20, vibrance: 10, blacks: -10, hsl: { green: { s: 15 }, blue: { s: 15 } } }),
  L('tungsten', 'Tungsten 500', 'Film', { temperature: -15, tint: -3, contrast: 10, fade: 8, wheels: { shadows: w(200, 0.3), highlights: w(28, 0.2) } }),
  L('expired', 'Expired', 'Film', { temperature: 12, tint: 15, fade: 25, saturation: -15, vignette: 25, curves: { b: tone(0.12, 0.5, 0.9) } }),
  L('cross', 'Cross process', 'Film', { saturation: 15, contrast: 10, curves: { r: [[0, 0], [0.25, 0.18], [0.75, 0.85], [1, 1]], g: [[0, 0], [0.25, 0.22], [0.75, 0.8], [1, 1]], b: tone(0.15, 0.5, 0.85) } }),
  L('green-film', 'Green film', 'Film', { tint: -12, saturation: 5, fade: 10, wheels: { shadows: w(150, 0.2) } }),
  L('matte', 'Matte', 'Film', { contrast: -10, saturation: -10, fade: 20, curves: { rgb: matte(0.08, 0.95) } }),
  L('portrait-160', 'Portrait 160', 'Film', { temperature: 6, contrast: -8, saturation: -8, fade: 8, wheels: { shadows: w(170, 0.08), highlights: w(40, 0.1) }, hsl: { orange: { s: -4, l: 8 }, green: { h: 10, s: -15 } } }),
  L('portrait-800', 'Portrait 800', 'Film', { temperature: 12, contrast: 8, fade: 12, wheels: { shadows: w(20, 0.1), midtones: w(30, 0.06) }, hsl: { red: { s: 8 }, blue: { s: -15 } } }),
  L('golden-200', 'Golden 200', 'Film', { temperature: 20, saturation: 10, contrast: 8, wheels: { shadows: w(30, 0.1), highlights: w(48, 0.2) }, hsl: { yellow: { h: -5, s: 15 }, green: { h: -10, s: -5 } } }),
  L('cool-400', 'Cool 400', 'Film', { temperature: -6, tint: -8, contrast: 10, saturation: 8, wheels: { shadows: w(140, 0.15), highlights: w(330, 0.06) }, hsl: { green: { h: 8, s: 12 } } }),
  L('holiday-100', 'Holiday 100', 'Film', { temperature: 10, saturation: 18, contrast: 12, highlights: -8, hsl: { blue: { h: -8, s: 10 }, red: { s: 8 } } }),
  L('chrome-64', 'Chrome 64', 'Film', { contrast: 24, saturation: 10, blacks: -8, hsl: { red: { s: 20, l: -6 }, yellow: { s: 8 }, blue: { h: 5, s: 12, l: -12 } }, curves: { r: [[0, 0], [0.25, 0.22], [0.75, 0.8], [1, 1]] } }),
  L('slide-50', 'Vivid slide 50', 'Film', { contrast: 26, saturation: 35, blacks: -12, hsl: { green: { h: 6, s: 20, l: -8 }, blue: { s: 20, l: -10 }, magenta: { s: 10 } } }),
  L('soft-chrome', 'Soft chrome', 'Film', { saturation: -22, contrast: 12, highlights: -8, hsl: { blue: { h: -8, s: -20, l: -8 }, red: { s: -10 }, green: { s: -18 } } }),
  L('cinema-250', 'Cinema 250', 'Film', { contrast: -6, saturation: -6, fade: 10, wheels: { shadows: w(190, 0.12), highlights: w(38, 0.1) } }),
  L('cinema-800', 'Night cinema 800', 'Film', { temperature: -18, contrast: 12, fade: 10, wheels: { shadows: w(205, 0.3), highlights: w(15, 0.18) }, hsl: { red: { s: 18 }, aqua: { s: 12 } } }),
  L('print-film', 'Print film', 'Film', { saturation: 6, wheels: { shadows: w(185, 0.14), highlights: w(45, 0.12) }, curves: { rgb: [[0, 0.02], [0.2, 0.14], [0.5, 0.5], [0.8, 0.87], [1, 0.97]] } }),
  L('toy-camera', 'Toy camera', 'Film', { saturation: 25, contrast: 25, vignette: 50, curves: { r: [[0, 0], [0.25, 0.2], [0.75, 0.83], [1, 1]], b: tone(0.1, 0.5, 0.88) } }),

  // ---- Vintage
  L('seventies', '70s', 'Vintage', { temperature: 25, tint: 8, fade: 25, saturation: -20, vignette: 20, curves: { b: tone(0.1, 0.48, 0.85) } }),
  L('instant', 'Instant', 'Vintage', { temperature: 10, fade: 20, contrast: -10, saturation: -10, wheels: { shadows: w(190, 0.2), highlights: w(60, 0.2) } }),
  L('faded', 'Faded memory', 'Vintage', { fade: 35, saturation: -30, exposure: 5, temperature: 10, vignette: 15 }),
  L('retro-warm', 'Retro warm', 'Vintage', { temperature: 20, contrast: 10, fade: 12, hsl: { red: { h: 10 }, orange: { s: 15 }, green: { h: -15, s: -20 } } }),
  L('sunny-print', 'Sunny print', 'Vintage', { temperature: 15, saturation: 15, contrast: 10, highlights: -10, fade: 8, hsl: { yellow: { s: 20 } } }),
  L('postcard', 'Postcard', 'Vintage', { saturation: -35, temperature: 15, fade: 20, vignette: 30, curves: { g: tone(0.03, 0.5, 0.95) } }),
  L('dusty', 'Dusty', 'Vintage', { saturation: -25, temperature: 18, contrast: -8, fade: 22, curves: { r: tone(0.06, 0.52, 0.97), b: tone(0.04, 0.46, 0.88) } }),
  L('eighties', '80s album', 'Vintage', { temperature: 6, tint: 14, fade: 18, saturation: -8, contrast: 5, curves: { g: tone(0.02, 0.47, 0.96) } }),
  L('sun-bleached', 'Sun bleached', 'Vintage', { exposure: 12, contrast: -15, saturation: -30, temperature: 14, fade: 28 }),
  L('amber', 'Amber glow', 'Vintage', { temperature: 35, contrast: 8, fade: 14, vignette: 20, wheels: { midtones: w(38, 0.12), highlights: w(45, 0.25) } }),

  // ---- Moody
  L('dark-moody', 'Dark & moody', 'Moody', { exposure: -15, contrast: 20, saturation: -25, shadows: -10, highlights: -20, vignette: 25, wheels: { shadows: w(200, 0.25) } }),
  L('forest', 'Forest', 'Moody', { tint: -10, temperature: -5, exposure: -5, contrast: 15, hsl: { green: { h: 20, s: -30, l: -20 }, yellow: { h: 10, s: -20 } } }),
  L('rainy', 'Rainy day', 'Moody', { temperature: -20, saturation: -35, contrast: 5, fade: 15, highlights: -15 }),
  L('midnight', 'Midnight', 'Moody', { exposure: -25, temperature: -35, tint: 10, contrast: 15, saturation: -20, vignette: 30 }),
  L('earthy', 'Earthy', 'Moody', { temperature: 12, saturation: -20, contrast: 10, fade: 10, hsl: { green: { h: 15, s: -35 }, blue: { s: -40 }, orange: { s: 5 } } }),
  L('muted', 'Muted', 'Moody', { saturation: -40, contrast: -5, fade: 15 }),
  L('ember', 'Ember', 'Moody', { temperature: 30, tint: 10, contrast: 20, exposure: -10, vignette: 20, wheels: { shadows: w(10, 0.25), highlights: w(40, 0.25) } }),

  // ---- Portrait (kind to skin: oranges are protected or lifted, never pushed hard)
  L('natural-skin', 'Natural skin', 'Portrait', { vibrance: 10, contrast: 5, highlights: -5, hsl: { orange: { s: -8, l: 8 }, red: { s: -5 } } }),
  L('porcelain', 'Porcelain', 'Portrait', { exposure: 8, saturation: -10, contrast: -8, fade: 8, hsl: { orange: { s: -10, l: 12 } } }),
  L('warm-portrait', 'Warm portrait', 'Portrait', { temperature: 12, tint: 4, highlights: -10, shadows: 8, vibrance: 5, hsl: { orange: { l: 5 } } }),
  L('bronze', 'Bronze', 'Portrait', { temperature: 18, contrast: 15, vibrance: 8, wheels: { highlights: w(35, 0.2) }, hsl: { orange: { s: 10, l: -5 } } }),
  L('bright', 'Clean & bright', 'Portrait', { exposure: 12, shadows: 15, highlights: -10, vibrance: 12, contrast: 5, whites: 8 }),
  L('pastel', 'Pastel', 'Portrait', { fade: 18, saturation: -15, exposure: 10, contrast: -15, tint: 4, hsl: { blue: { l: 10 } } }),
  L('rosy', 'Rosy', 'Portrait', { tint: 10, temperature: 5, fade: 6, wheels: { highlights: w(340, 0.15) }, hsl: { red: { s: -5 }, magenta: { s: 10 } } }),

  // ---- Vivid
  L('pop', 'Pop', 'Vivid', { saturation: 25, vibrance: 20, contrast: 15 }),
  L('punchy', 'Punchy', 'Vivid', { contrast: 30, vibrance: 15, blacks: -10, whites: 10, sharpen: 20 }),
  L('tropical', 'Tropical', 'Vivid', { vibrance: 25, temperature: 5, hsl: { aqua: { h: -10, s: 30 }, blue: { s: 20 }, green: { s: 15 } } }),
  L('summer', 'Summer', 'Vivid', { temperature: 15, exposure: 8, vibrance: 20, hsl: { yellow: { s: 15 }, blue: { s: 10 } } }),
  L('neon', 'Neon', 'Vivid', { saturation: 35, contrast: 25, tint: 10, hsl: { magenta: { s: 30 }, purple: { s: 30 }, aqua: { s: 30 } } }),
  L('food', 'Food', 'Vivid', { temperature: 10, vibrance: 20, contrast: 10, hsl: { red: { s: 15 }, orange: { s: 15, l: 5 }, yellow: { s: 10 } } }),
  L('sky', 'Sky boost', 'Vivid', { highlights: -15, vibrance: 8, hsl: { blue: { s: 35, l: -15 }, aqua: { s: 20 } } }),

  // ---- Black & white (toned with curves, which come after saturation)
  L('mono', 'Mono', 'B&W', { saturation: -100 }),
  L('mono-hard', 'Hard mono', 'B&W', { saturation: -100, contrast: 40, blacks: -15, whites: 15 }),
  L('mono-soft', 'Soft mono', 'B&W', { saturation: -100, contrast: -10, fade: 20 }),
  L('noir', 'Noir', 'B&W', { saturation: -100, contrast: 45, exposure: -10, vignette: 40, blacks: -20 }),
  L('silver', 'Silver', 'B&W', { saturation: -100, contrast: 15, curves: { r: tone(0, 0.48, 0.98), b: tone(0.03, 0.53, 1) } }),
  L('sepia-tone', 'Sepia', 'B&W', { saturation: -100, curves: { r: tone(0.06, 0.57, 1), g: tone(0.03, 0.5, 0.96), b: tone(0, 0.4, 0.86) } }),
  L('selenium', 'Selenium', 'B&W', { saturation: -100, contrast: 10, curves: { r: tone(0.04, 0.5, 0.98), g: tone(0, 0.47, 0.97), b: tone(0.05, 0.52, 1) } }),
  L('mono-matte', 'Matte mono', 'B&W', { saturation: -100, contrast: 8, curves: { rgb: matte(0.12, 0.92) } }),
  L('cyanotype', 'Cyanotype', 'B&W', { saturation: -100, contrast: 10, curves: { r: tone(0.02, 0.3, 0.92), g: tone(0.09, 0.47, 0.97), b: tone(0.24, 0.63, 0.98) } }),
  L('platinum', 'Platinum', 'B&W', { saturation: -100, contrast: -8, curves: { r: tone(0.06, 0.53, 0.98), g: tone(0.05, 0.51, 0.96), b: tone(0.05, 0.47, 0.91) } }),
  L('copper', 'Copper', 'B&W', { saturation: -100, contrast: 12, curves: { r: tone(0.05, 0.6, 1), g: tone(0.01, 0.46, 0.94), b: tone(0, 0.38, 0.86) } }),
];

export const lookById = (id: string) => LOOKS.find((l) => l.id === id);

// ---------------------------------------------------------------- math

const clamp = (x: number, lo = -100, hi = 100) => Math.min(hi, Math.max(lo, x));
const W0: Wheel = { x: 0, y: 0, l: 0 };

/** Add (sign 1) or take out (sign -1) a look's share k (0..1) of its params. */
function shift(a: ClipAdjust, p: LookParams, k: number, sign: 1 | -1): ClipAdjust {
  const out: ClipAdjust = { ...a };
  for (const s of SCALARS) if (p[s]) out[s] = clamp((out[s] ?? 0) + sign * k * p[s]!, s === 'vignette' || s === 'sharpen' ? 0 : -100);
  if (p.wheels) {
    const wh = { ...DEFAULT_PARAMS.wheels, ...a.wheels };
    for (const key of WHEELS) {
      const d = p.wheels[key];
      if (!d) continue;
      const cur = wh[key] ?? W0;
      let x = cur.x + sign * k * d.x, y = cur.y + sign * k * d.y;
      const r = Math.hypot(x, y);
      if (r > 1) { x /= r; y /= r; }
      wh[key] = { x: +x.toFixed(4), y: +y.toFixed(4), l: clamp(cur.l + sign * k * d.l) };
    }
    out.wheels = wh;
  }
  if (p.hsl) {
    const h = { ...DEFAULT_PARAMS.hsl, ...a.hsl };
    for (const b of HSL_BANDS) {
      const d = p.hsl[b.id];
      if (!d) continue;
      const cur = h[b.id];
      h[b.id] = { h: clamp(cur.h + sign * k * (d.h ?? 0)), s: clamp(cur.s + sign * k * (d.s ?? 0)), l: clamp(cur.l + sign * k * (d.l ?? 0)) };
    }
    out.hsl = h;
  }
  if (p.curves) {
    const c = { ...DEFAULT_PARAMS.curves, ...a.curves };
    for (const key of CURVES) {
      const pts = p.curves[key];
      if (!pts) continue;
      c[key] = sign > 0 ? pts.map(([x, y]) => [x, +(x + (y - x) * k).toFixed(4)] as Pt) : IDENTITY_CURVE;
    }
    out.curves = c;
  }
  return out;
}

/** The clip's adjust with `look` (or none) at `amount` (0..100) instead of whatever look it had. */
export function withLook(a: ClipAdjust, look: { id: string; name: string; p: LookParams } | null, amount = 100): ClipAdjust {
  const prev = (a as ClipAdjust & { look?: AppliedLook }).look;
  let out = prev ? shift(a, prev.p, prev.amount / 100, -1) : { ...a };
  delete (out as { look?: AppliedLook }).look;
  if (look && amount > 0) {
    out = shift(out, look.p, amount / 100, 1);
    (out as ClipAdjust & { look?: AppliedLook }).look = { id: look.id, name: look.name, amount: Math.round(amount), p: look.p };
  }
  return out;
}

export const lookOf = (c: Clip | undefined): AppliedLook | undefined => (c?.adjust as (ClipAdjust & { look?: AppliedLook }) | undefined)?.look;

// ---------------------------------------------------------------- applying

const gradable = (c: Clip) => (c.kind === 'video' || c.kind === 'image') && !!c.media;

/** The clips a look goes on: the selected photos/videos, or every one when none is selected. */
export function lookTargets(ids: string[] = editor.get().selection): { clips: Clip[]; all: boolean } {
  const clips = editor.get().project.clips;
  const picked = clips.filter((c) => ids.includes(c.id) && gradable(c));
  return picked.length ? { clips: picked, all: false } : { clips: clips.filter(gradable), all: true };
}

function write(ids: Set<string>, f: (a: ClipAdjust) => ClipAdjust, label: string, key?: string) {
  labelNext(label);
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (ids.has(c.id) ? { ...c, adjust: f({ ...DEFAULT_ADJUST, ...c.adjust }) } : c)) }), key);
}

/**
 * Put a built-in look (or a shared one) on clips at `amount` 0..100; null
 * takes the look off. Returns how many clips changed.
 */
export function applyLook(look: string | { id: string; name: string; p: LookParams } | null, amount = 100, ids?: string[]): number {
  const def = typeof look === 'string' ? lookById(look) : look;
  if (typeof look === 'string' && !def) throw new Error(`Unknown look "${look}". Looks: ${LOOKS.map((l) => l.id).join(', ')}`);
  const { clips } = lookTargets(ids);
  if (!clips.length) throw new Error('Add a video or photo first');
  write(new Set(clips.map((c) => c.id)), (a) => withLook(a, def ?? null, amount), def ? `Look: ${def.name}` : 'Remove look');
  return clips.length;
}

/** Change the Amount of the look each target clip already has. */
export function setLookAmount(amount: number, ids?: string[]): number {
  const { clips } = lookTargets(ids);
  const withOne = clips.filter((c) => lookOf(c));
  if (!withOne.length) return 0;
  write(new Set(withOne.map((c) => c.id)), (a) => { const l = (a as ClipAdjust & { look?: AppliedLook }).look!; return withLook(a, l, amount); }, 'Look amount', 'look-amount');
  return withOne.length;
}

// ---------------------------------------------------------------- sharing

const CODE_PREFIX = 'QVE-LOOK1:';

/** A short text code for a look (built-in or the clip's whole grade) that anyone can paste into their copy. */
export function lookCode(name: string, p: LookParams): string {
  const json = JSON.stringify({ n: name.slice(0, 40), p });
  return CODE_PREFIX + btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A clip's own grade (its sliders, wheels, curves and HSL) as look params, so it can be shared. */
export function gradeAsLook(a: ClipAdjust): LookParams {
  const p: LookParams = {};
  for (const s of SCALARS) if (a[s]) p[s] = Math.round(a[s]!);
  const wh = Object.fromEntries(WHEELS.filter((k) => { const v = a.wheels?.[k]; return v && (v.x || v.y || v.l); }).map((k) => [k, a.wheels![k]]));
  if (Object.keys(wh).length) p.wheels = wh;
  const cv = Object.fromEntries(CURVES.filter((k) => { const v = a.curves?.[k]; return v && JSON.stringify(v) !== JSON.stringify(IDENTITY_CURVE); }).map((k) => [k, a.curves![k]]));
  if (Object.keys(cv).length) p.curves = cv;
  const hs = Object.fromEntries(HSL_BANDS.filter((b) => { const v = a.hsl?.[b.id]; return v && (v.h || v.s || v.l); }).map((b) => [b.id, a.hsl![b.id]]));
  if (Object.keys(hs).length) p.hsl = hs;
  return p;
}

const num = (x: unknown, lo: number, hi: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : undefined);

/** Only known settings with sane values get through (look codes and packs come from anywhere). */
export function cleanLook(src: Record<string, unknown>): LookParams {
  const p: LookParams = {};
  for (const s of SCALARS) { const v = num(src[s], -100, 100); if (v) p[s] = v; }
  const wheels = src.wheels as Record<string, Partial<Wheel>> | undefined;
  if (wheels && typeof wheels === 'object') {
    p.wheels = {};
    for (const k of WHEELS) { const v = wheels[k]; if (v) p.wheels[k] = { x: num(v.x, -1, 1) ?? 0, y: num(v.y, -1, 1) ?? 0, l: num(v.l, -100, 100) ?? 0 }; }
  }
  const curves = src.curves as Record<string, unknown> | undefined;
  if (curves && typeof curves === 'object') {
    p.curves = {};
    for (const k of CURVES) {
      const v = curves[k];
      if (Array.isArray(v) && v.length >= 2 && v.length <= 16) p.curves[k] = v.map((q) => [num((q as number[])[0], 0, 1) ?? 0, num((q as number[])[1], 0, 1) ?? 0] as Pt).sort((a, b) => a[0] - b[0]);
    }
  }
  const hsl = src.hsl as Record<string, Partial<HslShift>> | undefined;
  if (hsl && typeof hsl === 'object') {
    p.hsl = {};
    for (const b of HSL_BANDS) { const v = hsl[b.id]; if (v) p.hsl[b.id] = { h: num(v.h, -100, 100) ?? 0, s: num(v.s, -100, 100) ?? 0, l: num(v.l, -100, 100) ?? 0 }; }
  }
  return p;
}

const cleanName = (n: unknown, fallback = 'Shared look') => (typeof n === 'string' && n.trim() ? n.trim().slice(0, 40) : fallback);

/** Read a look code (it may sit inside other text). */
export function parseLookCode(code: string): { name: string; p: LookParams } {
  const raw = code.trim();
  const i = raw.indexOf(CODE_PREFIX);
  if (i < 0) throw new Error('That isn\'t a look code (they start with QVE-LOOK1:)');
  let data: { n?: unknown; p?: Record<string, unknown> };
  try {
    const b64 = raw.slice(i + CODE_PREFIX.length).split(/\s/)[0].replace(/-/g, '+').replace(/_/g, '/');
    data = JSON.parse(decodeURIComponent(escape(atob(b64))));
  } catch { throw new Error('The look code is damaged. Copy it again, all of it'); }
  return { name: cleanName(data.n), p: cleanLook(data.p ?? {}) };
}

// ---------------------------------------------------------------- my looks and packs

export interface MyLook { id: string; name: string; p: LookParams }
export const myLooks = createStore<{ list: MyLook[]; loaded: boolean }>({ list: [], loaded: false });

export async function loadMyLooks() {
  const raw = await fetch('/api/looks').then((r) => r.json()).catch(() => []);
  const list = (Array.isArray(raw) ? raw : []).filter((l) => l && typeof l === 'object').map((l) => ({ id: String(l.id || 'my-' + Math.random().toString(36).slice(2, 9)), name: cleanName(l.name, 'My look'), p: cleanLook(l.p ?? {}) }));
  myLooks.set({ list, loaded: true });
}

async function storeMyLooks(list: MyLook[]) {
  myLooks.set({ list, loaded: true });
  const r = await fetch('/api/looks', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(list) });
  if (!r.ok) throw new Error('Couldn\'t save your looks');
}

const newId = () => 'my-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** Save a look under a name (same name: replaced). */
export async function saveMyLook(name: string, p: LookParams): Promise<MyLook> {
  const n = cleanName(name, 'My look');
  const list = myLooks.get().list;
  const prev = list.find((l) => l.name.toLowerCase() === n.toLowerCase());
  const look = { id: prev?.id ?? newId(), name: n, p };
  await storeMyLooks(prev ? list.map((l) => (l === prev ? look : l)) : [look, ...list]);
  return look;
}

export async function deleteMyLook(id: string) {
  await storeMyLooks(myLooks.get().list.filter((l) => l.id !== id));
}

/**
 * Install a pack: a .qvelooks file ({"qveLooks": 1, "looks": [{name, p}]}) or
 * any text with look codes in it, one per line. Returns how many were added.
 */
export async function installPack(text: string): Promise<number> {
  const found: { name: string; p: LookParams }[] = [];
  let json: { looks?: unknown } | null = null;
  try { json = JSON.parse(text); } catch { /* not JSON: look for codes */ }
  if (json && Array.isArray(json.looks)) {
    for (const l of json.looks.slice(0, 500)) if (l && typeof l === 'object') found.push({ name: cleanName((l as MyLook).name, 'Look'), p: cleanLook(((l as MyLook).p ?? {}) as Record<string, unknown>) });
  } else {
    for (const m of text.match(/QVE-LOOK1:[A-Za-z0-9_-]+/g) ?? []) { try { found.push(parseLookCode(m)); } catch { /* skip a damaged one */ } }
  }
  const good = found.filter((l) => Object.keys(l.p).length);
  if (!good.length) throw new Error('No looks found in that file');
  const list = [...myLooks.get().list];
  for (const l of good) {
    const i = list.findIndex((x) => x.name.toLowerCase() === l.name.toLowerCase());
    if (i >= 0) list[i] = { ...list[i], p: l.p }; else list.push({ id: newId(), ...l });
  }
  await storeMyLooks(list.slice(0, 500));
  return good.length;
}

/** All of my looks as a pack file anyone can install. */
export function packText(list: MyLook[] = myLooks.get().list): string {
  return JSON.stringify({ qveLooks: 1, looks: list.map(({ name, p }) => ({ name, p })) }, null, 1);
}

// ---------------------------------------------------------------- thumbnails

/** The look applied to a small picture (CPU, a 17³ bake: about a millisecond per look). */
export function lookThumb(src: ImageData, p: LookParams): ImageData {
  const a = withLook(DEFAULT_ADJUST, { id: '', name: '', p }, 100);
  const lut = bakeGrade(adjustParams(a), null, 17);
  const out = new ImageData(src.width, src.height);
  const px = new Float32Array(3);
  const v = (a.vignette ?? 0) / 100;
  const cx = src.width / 2, cy = src.height / 2, rr = Math.hypot(cx, cy);
  for (let y = 0, i = 0; y < src.height; y++)
    for (let x = 0; x < src.width; x++, i += 4) {
      sampleLut(lut, src.data[i] / 255, src.data[i + 1] / 255, src.data[i + 2] / 255, px);
      let f = 1;
      if (v) { const d = Math.hypot(x - cx, y - cy) / rr; const t = Math.min(1, Math.max(0, (d - 0.35) / 0.65)); f = 1 - v * 0.85 * t * t * (3 - 2 * t); }
      out.data[i] = px[0] * 255 * f; out.data[i + 1] = px[1] * 255 * f; out.data[i + 2] = px[2] * 255 * f; out.data[i + 3] = 255;
    }
  return out;
}
