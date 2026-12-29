// Fonts for text clips. Three kinds: the free ones that come with the app
// (web/public/fonts, listed in font-list.json by scripts/get-fonts.mjs), the
// Mac's own that older looks use (FONTS in layout.ts) and whatever is installed
// on this computer.
//
// A font that comes with the app is loaded when something is first drawn with
// it. Until then the browser draws another font, so whatever renders in one go
// (export, snapshot, a preview card) waits for loadFonts first, and the player
// draws again when a font arrives.

import LIST from './font-list.json';
import { createStore } from './store';
import type { Clip, Project, TextStyle } from './project';

export type FontCategory = 'sans' | 'bold' | 'fun' | 'serif' | 'hand' | 'script' | 'retro' | 'mono';
interface Bundled { name: string; id: string; cat: FontCategory; weights: number[]; licence: string; ext?: boolean }

export const BUNDLED = LIST as Bundled[];
export const FONT_CATEGORIES: { id: FontCategory; name: string }[] = [
  { id: 'bold', name: 'Bold' }, { id: 'sans', name: 'Clean' }, { id: 'serif', name: 'Serif' }, { id: 'fun', name: 'Fun' },
  { id: 'hand', name: 'Handwritten' }, { id: 'script', name: 'Script' }, { id: 'retro', name: 'Retro' }, { id: 'mono', name: 'Typewriter' },
];

const byName = new Map(BUNDLED.map((f) => [f.name.toLowerCase(), f]));
const GENERIC: Record<FontCategory, string> = { sans: 'sans-serif', bold: 'sans-serif', fun: 'sans-serif', serif: 'serif', hand: 'cursive', script: 'cursive', retro: 'sans-serif', mono: 'monospace' };

const quote = (name: string) => `"${name.replace(/["\\]/g, '')}"`;
/** The value a text clip stores for a font: a CSS family with something to fall back on. */
export function fontValue(name: string): string {
  const f = byName.get(name.toLowerCase());
  return `${quote(f?.name ?? name)}, ${f ? GENERIC[f.cat] : 'sans-serif'}`;
}

/** 'Inter Black' from '"Inter Black", sans-serif'. */
export const firstFamily = (value: string) => value.split(',')[0].trim().replace(/^["']|["']$/g, '');

// ---------------------------------------------------------------- loading

// Fontsource's own ranges for the two subsets we take.
const LATIN = 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';
const LATIN_EXT = 'U+0100-0130, U+0132-0151, U+0154-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF';
const beyondLatin = /[\u0100-\u0130\u0132-\u0151\u0154-\u02ba\u1e00-\u1eff\u20a0-\u20ab\u20ad-\u20c0]/;

/** Goes up when a font has arrived; components that measure text subscribe to it. */
export const fontStore = createStore({ epoch: 0 });
const listeners = new Set<() => void>();
/** Called when a font has arrived, before anyone measures or draws again. */
export const onFont = (fn: () => void) => { listeners.add(fn); };

const loading = new Map<string, Promise<void>>();
const loaded = new Set<string>();

/** The files one style needs: the weight closest to regular or bold, and the extra letters only for text that has them. */
function filesFor(f: Bundled, bold: boolean, text: string) {
  const weight = bold ? f.weights[f.weights.length - 1] : f.weights[0];
  return (f.ext && beyondLatin.test(text) ? ['latin', 'latin-ext'] : ['latin']).map((sub) => ({ sub, weight, key: `${f.name}:${sub}:${weight}` }));
}

function load(f: Bundled, file: { sub: string; weight: number; key: string }): Promise<void> {
  let job = loading.get(file.key);
  if (!job) {
    // One weight serves every weight asked for, so the browser never fakes a bold on a display font.
    const only = f.weights.length === 1, heavy = file.weight === f.weights[f.weights.length - 1];
    const face = new FontFace(f.name, `url(/fonts/${f.id}-${file.sub}-${file.weight}.woff2) format("woff2")`, {
      weight: only ? '1 1000' : heavy ? '600 1000' : '1 599', unicodeRange: file.sub === 'latin' ? LATIN : LATIN_EXT,
    });
    job = face.load().then(() => {
      document.fonts.add(face);
      loaded.add(file.key);
      for (const fn of listeners) fn();
      fontStore.set((s) => ({ epoch: s.epoch + 1 }));
      window.dispatchEvent(new Event('qve:asset-loaded')); // the player draws again
    }).catch((err) => { loading.delete(file.key); throw err; });
    loading.set(file.key, job);
  }
  return job;
}

type Styled = Pick<TextStyle, 'font' | 'bold' | 'content'>;
const missing = (s: Styled): (() => Promise<void>)[] => {
  // The first family that comes with the app, unless one before it is installed.
  for (const part of s.font.split(',')) {
    const name = firstFamily(part), f = byName.get(name.toLowerCase());
    if (f) return filesFor(f, s.bold, s.content).filter((x) => !loaded.has(x.key)).map((x) => () => load(f, x));
    if (isInstalled(name)) return [];
  }
  return [];
};

/** Start loading what a text is drawn with. True once it is all there. */
export function needFont(s: Styled): boolean {
  const jobs = missing(s);
  for (const job of jobs) job().catch((e) => console.warn(`Font ${firstFamily(s.font)}:`, e));
  return !jobs.length;
}

/** Wait for the fonts of these texts. A font that can't be read is drawn with its fallback. */
export async function loadFonts(texts: Styled[]) {
  await Promise.all(texts.flatMap(missing).map((job) => job().catch((e) => console.warn('Font:', e))));
}

/** Wait for every font an edit uses, inside compound clips too. */
export function ensureFonts(p: Project) {
  const clips: Clip[] = [...p.clips, ...Object.values(p.compounds ?? {}).flatMap((q) => q.clips)];
  return loadFonts(clips.flatMap((c) => (c.kind === 'text' && c.text ? [c.text] : [])));
}

// ---------------------------------------------------------------- installed fonts

const GENERICS = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z]+|-apple-system)$/;
const seen = new Map<string, boolean>();
let ctx: CanvasRenderingContext2D | null = null;
/** Is a family on this computer? A missing one measures exactly like the fallback. */
export function isInstalled(name: string): boolean {
  if (GENERICS.test(name)) return true;
  let yes = seen.get(name);
  if (yes === undefined) {
    ctx ??= document.createElement('canvas').getContext('2d')!;
    const width = (font: string) => { ctx!.font = `72px ${font}`; return ctx!.measureText('mmmmMMMwwlli10').width; };
    yes = ['monospace', 'serif'].some((g) => width(`${quote(name)}, ${g}`) !== width(g));
    seen.set(name, yes);
  }
  return yes;
}

let installed: Promise<string[]> | null = null;
/** Every font family installed on this computer. */
export function installedFonts(): Promise<string[]> {
  installed ??= fetch('/api/fonts').then(async (r) => {
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? 'Could not read the installed fonts');
    return r.json() as Promise<string[]>;
  }).catch((e) => { installed = null; throw e; });
  return installed;
}
